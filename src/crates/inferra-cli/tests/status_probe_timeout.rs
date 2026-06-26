//! The root/landing probe (`inferra` with no args) must return promptly with an
//! offline/unavailable status when the configured instance is unresponsive,
//! instead of hanging for the full per-request timeout (30s x 2 = 60s+).
//!
//! This spawns a "blackhole" TCP server that accepts connections but never
//! responds, points the CLI at it via an isolated config, and asserts the
//! landing payload comes back well under the old hang window with
//! `runtime.reachable == false`.
//!
//! stdout is captured to a file (not a pipe) so a lingering grandchild process
//! cannot hold the read pipe open and block the test on EOF.

use std::fs::File;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::Value as JsonValue;

/// Accept TCP connections on a loopback port but never respond, holding each
/// connection open until `shutdown` is set. Returns the chosen port.
fn spawn_blackhole(shutdown: &Arc<AtomicBool>) -> u16 {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind blackhole");
    let port = listener.local_addr().unwrap().port();
    listener
        .set_nonblocking(true)
        .expect("nonblocking listener");
    let shutdown_tx = shutdown.clone();
    std::thread::spawn(move || {
        let mut held: Vec<std::net::TcpStream> = Vec::new();
        while !shutdown_tx.load(Ordering::SeqCst) {
            match listener.accept() {
                Ok((stream, _)) => held.push(stream),
                Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(10));
                }
                Err(_) => break,
            }
        }
    });
    port
}

/// Write an isolated config (temp data dir) pointing the CLI at `port`.
fn write_isolated_config(port: u16) -> std::path::PathBuf {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("clock")
        .as_nanos();
    let cfg_dir = std::env::temp_dir().join(format!("inferra-probe-it-{stamp}"));
    let data_dir = cfg_dir.join("data");
    std::fs::create_dir_all(&data_dir).expect("create data dir");
    let cfg_path = cfg_dir.join("inferra.toml");
    std::fs::write(
        &cfg_path,
        format!(
            "[server]\nhost = \"127.0.0.1\"\nport = {port}\n\n[storage]\ndata_dir = '{}'\n",
            data_dir.display()
        ),
    )
    .expect("write config");
    cfg_path
}

#[test]
fn root_landing_returns_promptly_when_target_unresponsive() {
    let shutdown = Arc::new(AtomicBool::new(false));
    let port = spawn_blackhole(&shutdown);
    let cfg_path = write_isolated_config(port);
    let cfg_dir = cfg_path.parent().unwrap().to_path_buf();
    let out_path = cfg_dir.join("stdout.json");

    let start = Instant::now();
    let stdout = File::create(&out_path).expect("create stdout capture file");
    let mut child = Command::new(env!("CARGO_BIN_EXE_inferra"))
        .args(["--json", "--config"])
        .arg(&cfg_path)
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn inferra");

    // Kill deadline well under the old 60s+ hang, but comfortably above the
    // bounded probe so a healthy run never trips it.
    let deadline = start + Duration::from_secs(15);
    let status = loop {
        match child.try_wait().expect("poll child") {
            Some(status) => break status,
            None => {
                if Instant::now() > deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    shutdown.store(true, Ordering::SeqCst);
                    std::fs::remove_dir_all(&cfg_dir).ok();
                    panic!(
                        "inferra root command did not return within 15s (probe timeout not bounded); elapsed={:?}",
                        start.elapsed()
                    );
                }
                std::thread::sleep(Duration::from_millis(25));
            }
        }
    };
    let elapsed = start.elapsed();
    shutdown.store(true, Ordering::SeqCst);
    let out = std::fs::read_to_string(&out_path).expect("read stdout capture file");
    std::fs::remove_dir_all(&cfg_dir).ok();

    assert!(
        status.success(),
        "inferra root command should exit 0 (offline status), not error"
    );
    assert!(
        elapsed < Duration::from_secs(10),
        "inferra root command should return well under 10s when target is unresponsive; took {elapsed:?}"
    );
    let payload: JsonValue = serde_json::from_str(out.trim())
        .unwrap_or_else(|_| panic!("parse inferra root JSON output; stdout={out}"));
    assert_eq!(
        payload.get("name"),
        Some(&JsonValue::String("inferra".into()))
    );
    assert_eq!(
        payload
            .get("runtime")
            .and_then(|r| r.get("reachable"))
            .and_then(JsonValue::as_bool),
        Some(false),
        "runtime should be unreachable/offline when the probe times out; payload={payload}"
    );
}
