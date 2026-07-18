//! Determinism regression test for the shipped Rust scoring/ranking engine.
//!
//! Inferra's marquee guarantee (see repo `README.md`) is that incident
//! scoring and hypothesis ranking are *deterministic*: identical evidence must
//! always produce byte-identical ranked output, regardless of the order in
//! which events arrive. This test locks that guarantee in against the real
//! engine so a regression is caught by `cargo test` in CI.
//!
//! Granularity: this drives the coarse-grained public entry point
//! `inferra_core::reconcile_new_events`, which is the highest-fidelity public
//! surface available (the finer-grained `build_hypotheses` / `analyze_domain_events`
//! / candidate ranking functions are private to the crate). It exercises the
//! full pipeline end-to-end: event ingestion -> domain analysis -> inference
//! graph -> candidate generation -> scoring -> tiebreak ranking -> persisted
//! hypotheses. We seed a fixed synthetic set of events into throwaway SQLite
//! databases, reconcile several times against *independent* fresh databases
//! (both re-running with the same input and with shuffled ingestion / argument
//! order), read the ranked hypotheses back through the public storage API,
//! canonicalize them (stripping only volatile identifiers), and assert the
//! canonical form + its hash is identical across every run.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use inferra_storage::{EventsStore, IncidentsStore, NewEventRecord};
use serde_json::Value;

static TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Create a unique throwaway directory under the system temp dir.
fn temp_root(tag: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock before epoch")
        .as_nanos();
    let unique = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "inferra-determinism-{}-{tag}-{nanos}-{unique}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

/// A fixed synthetic incident scenario spanning three services with a mix of
/// severities and cause-type keywords (dependency, resource, instability,
/// orchestration). Every event has a distinct timestamp so that the engine's
/// time-ordered reads are fully determined by content, not by ingestion order.
fn fixed_events() -> Vec<NewEventRecord> {
    let rows: &[(&str, &str, i64, &str, &str)] = &[
        (
            "evt-0001",
            "api",
            3,
            "database connection refused: upstream postgres request timeout",
            "app_log",
        ),
        (
            "evt-0002",
            "api",
            3,
            "request failed: dependency unavailable (redis) connection refused",
            "app_log",
        ),
        (
            "evt-0003",
            "db",
            3,
            "postgres connection pool exhausted, connection refused by upstream",
            "db_log",
        ),
        (
            "evt-0004",
            "db",
            2,
            "high memory pressure and disk saturation detected on host",
            "host_metrics",
        ),
        (
            "evt-0005",
            "worker",
            3,
            "worker crashed: panic during task, process restart triggered",
            "app_log",
        ),
        (
            "evt-0006",
            "worker",
            2,
            "container evicted, pod restart by kubernetes deployment controller",
            "orchestrator",
        ),
        (
            "evt-0007",
            "api",
            2,
            "cpu throttle: sustained resource pressure and saturation",
            "host_metrics",
        ),
        (
            "evt-0008",
            "db",
            3,
            "database dns resolution failed for upstream dependency",
            "db_log",
        ),
        (
            "evt-0009",
            "worker",
            3,
            "service degraded: repeated failed health checks, restart loop",
            "app_log",
        ),
        (
            "evt-0010",
            "api",
            2,
            "connection timeout to dependency service, upstream unavailable",
            "app_log",
        ),
    ];

    rows.iter()
        .enumerate()
        .map(
            |(idx, (event_id, service, severity, message, source_type))| {
                // Distinct, monotonically increasing RFC3339 timestamps.
                let ts = format!("2026-02-01T12:{:02}:{:02}Z", idx / 60, idx % 60);
                NewEventRecord::minimal(
                    *event_id,
                    ts.clone(),
                    *service,
                    *severity,
                    *message,
                    *source_type,
                    ts,
                )
            },
        )
        .collect()
}

/// Deterministic Fisher-Yates permutation driven by a small LCG. Given the same
/// seed it always yields the same permutation, so runs remain reproducible while
/// still varying input order between distinct seeds.
fn permute<T: Clone>(items: &[T], seed: u64) -> Vec<T> {
    let mut out = items.to_vec();
    let mut state = seed
        .wrapping_mul(6364136223846793005)
        .wrapping_add(1442695040888963407);
    for i in (1..out.len()).rev() {
        state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        let j = (state >> 33) as usize % (i + 1);
        out.swap(i, j);
    }
    out
}

/// FNV-1a 64-bit digest, rendered as hex. Used only to produce a compact,
/// human-readable fingerprint of the canonical ranked output.
fn fnv1a_hex(data: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in data.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

/// Run the real engine once against a fresh pair of databases, ingesting events
/// in `event_order` and reconciling with `event_ids` in `id_order`. Returns the
/// canonical, order-independent serialization of the ranked hypotheses for every
/// incident that was produced, plus the total number of hypotheses observed.
fn reconcile_and_canonicalize(
    tag: &str,
    config: &toml::Value,
    event_order: &[NewEventRecord],
    id_order: &[String],
) -> (String, usize) {
    let root = temp_root(tag);
    let events_db = root.join("events.db");
    let incidents_db = root.join("incidents.db");

    inferra_storage::initialize_databases(&events_db, &incidents_db).expect("initialize databases");

    {
        let mut events = EventsStore::open(&events_db)
            .expect("open events store")
            .expect("events store present after init");
        let inserted = events.insert_batch(event_order).expect("insert events");
        assert_eq!(
            inserted,
            event_order.len(),
            "all synthetic events should be ingested"
        );
    }

    let touched = inferra_core::reconcile_new_events(&events_db, &incidents_db, config, id_order)
        .expect("reconcile new events");
    assert!(
        !touched.is_empty(),
        "synthetic error/warn evidence must open at least one incident"
    );

    let canonical = canonicalize_hypotheses(&incidents_db, &touched);
    let count = count_hypotheses(&incidents_db, &touched);

    // Best-effort cleanup; failures here must never fail the determinism check.
    let _ = std::fs::remove_dir_all(&root);

    (canonical, count)
}

/// Read every incident's ranked hypotheses back through the public storage API
/// and build a canonical string. Volatile identifiers (`hypothesis_id`, which
/// embeds the wall-clock-derived incident id) are stripped; every scoring and
/// ranking field is retained. Incident sections are sorted so the result is
/// independent of incident discovery order.
fn canonicalize_hypotheses(incidents_db: &Path, touched: &[String]) -> String {
    let incidents = IncidentsStore::open(incidents_db)
        .expect("open incidents store")
        .expect("incidents store present");

    let mut sections: Vec<String> = Vec::new();
    for incident_id in touched {
        let mut records = incidents
            .hypothesis_records(incident_id)
            .expect("read hypothesis records");
        for record in &mut records {
            if let Value::Object(map) = record {
                // `hypothesis_id` is `<incident_id>-hyp-N`, and the incident id
                // embeds `unix_seconds()`, so it is the only wall-clock-volatile
                // field. Everything else (ranks, scores, breakdowns, evidence)
                // is derived purely from the fixed events.
                map.remove("hypothesis_id");
            }
        }
        sections.push(serde_json::to_string(&records).expect("serialize hypothesis records"));
    }
    sections.sort();
    sections.join("\n---\n")
}

fn count_hypotheses(incidents_db: &Path, touched: &[String]) -> usize {
    let incidents = IncidentsStore::open(incidents_db)
        .expect("open incidents store")
        .expect("incidents store present");
    touched
        .iter()
        .map(|incident_id| {
            incidents
                .hypothesis_records(incident_id)
                .expect("read hypothesis records")
                .len()
        })
        .sum()
}

#[test]
fn scoring_ranking_is_deterministic_across_runs_and_input_order() {
    // Empty config: the engine falls back to its documented default scoring
    // weights and tiebreak order, which is exactly the shipped behavior we want
    // to pin down.
    let config: toml::Value = "".parse().expect("empty toml parses to an empty table");

    let events = fixed_events();
    let ids: Vec<String> = events.iter().map(|event| event.event_id.clone()).collect();

    // Baseline: canonical ranked output for the unshuffled scenario.
    let (baseline, baseline_count) = reconcile_and_canonicalize("baseline", &config, &events, &ids);
    assert!(
        baseline_count > 0,
        "the engine must produce ranked hypotheses for the scenario"
    );
    let baseline_hash = fnv1a_hex(&baseline);
    println!(
        "determinism baseline: {} incident section(s), {baseline_count} hypotheses, hash={baseline_hash}",
        baseline.split("\n---\n").count()
    );

    // 1) Pure repeatability: an identical run against fresh databases must match.
    let (repeat, _) = reconcile_and_canonicalize("repeat", &config, &events, &ids);
    assert_eq!(
        fnv1a_hex(&repeat),
        baseline_hash,
        "re-running the engine on identical input produced a different ranking"
    );

    // 2) Order independence: shuffling both ingestion order and the reconcile
    //    event-id argument order must not change the ranked output.
    for seed in [7u64, 13, 29, 101, 977] {
        let shuffled_events = permute(&events, seed);
        let shuffled_ids = permute(&ids, seed.wrapping_add(1));
        let (shuffled, shuffled_count) = reconcile_and_canonicalize(
            &format!("shuffled-{seed}"),
            &config,
            &shuffled_events,
            &shuffled_ids,
        );
        assert_eq!(
            shuffled_count, baseline_count,
            "shuffled input (seed={seed}) changed the number of hypotheses"
        );
        assert_eq!(
            fnv1a_hex(&shuffled),
            baseline_hash,
            "shuffled input order (seed={seed}) changed the deterministic ranking; \
             expected hash {baseline_hash}"
        );
    }
}
