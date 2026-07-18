use std::path::{Path, PathBuf};

use anyhow::{Context, Result};
use inferra_config::{load_merged_config, server_listen, Paths};
use serde_json::Value as JsonValue;
use toml::Value as TomlValue;
use tracing_subscriber::EnvFilter;

use crate::runtime_supervisor::runtime_unreachable_hint;
use crate::ui::TerminalUi;

#[derive(Clone, Debug)]
pub struct AppContext {
    pub config_override: Option<PathBuf>,
    pub ui_dist_override: Option<PathBuf>,
    pub ui: TerminalUi,
}

/// Bounded timeout for quick status/landing health probes against the local API.
///
/// `inferra` (no args), `inferra status`, and `inferra runtime status` probe the
/// configured instance and must return promptly with an offline/unavailable
/// status when it is unresponsive, instead of hanging for the full request
/// timeout. Long-running/streaming CLI commands keep the longer default timeout.
const STATUS_PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);

impl AppContext {
    pub fn new(
        config_override: Option<PathBuf>,
        ui_dist_override: Option<PathBuf>,
        json: bool,
    ) -> Self {
        Self {
            config_override,
            ui_dist_override,
            ui: TerminalUi::new(json),
        }
    }

    pub fn paths(&self) -> Result<Paths> {
        Paths::discover(self.config_override.clone())
    }

    pub fn resolve_ui_dist(&self) -> Result<PathBuf> {
        resolve_ui_dist(self.ui_dist_override.clone())
    }

    pub async fn api_request(
        &self,
        method: reqwest::Method,
        path: &str,
        payload: Option<JsonValue>,
    ) -> Result<JsonValue> {
        self.api_request_with_timeout(method, path, payload, std::time::Duration::from_secs(30))
            .await
    }

    /// Quick status/landing health probe: like [`api_request`](Self::api_request)
    /// but with a short bounded timeout ([`STATUS_PROBE_TIMEOUT`]) so the CLI
    /// returns promptly with an offline/unavailable status when the local
    /// instance is unresponsive. Use only for fast health/landing reads; never
    /// for long-running/streaming commands (AI generation, maintenance actions).
    pub async fn api_probe(
        &self,
        method: reqwest::Method,
        path: &str,
        payload: Option<JsonValue>,
    ) -> Result<JsonValue> {
        self.api_request_with_timeout(method, path, payload, STATUS_PROBE_TIMEOUT)
            .await
    }

    pub async fn api_request_with_timeout(
        &self,
        method: reqwest::Method,
        path: &str,
        payload: Option<JsonValue>,
        timeout: std::time::Duration,
    ) -> Result<JsonValue> {
        let paths = self.paths()?;
        let config = load_merged_config(&paths.config_path)?;
        let base_url = {
            let (host, port) = server_listen(&config)?;
            local_base_url(&host, port)
        };
        let url = format!("{base_url}{path}");
        let server = config.get("server").and_then(TomlValue::as_table);
        let client = reqwest::Client::builder()
            .timeout(timeout)
            .build()
            .context("build local API client")?;
        let mut request = client.request(method, &url);
        if let Some(token_env) = server
            .and_then(|table| table.get("auth_token_env"))
            .and_then(TomlValue::as_str)
            .filter(|value| !value.is_empty())
        {
            if let Ok(token) = std::env::var(token_env) {
                request = request.bearer_auth(token);
            }
        }
        if let Some(payload) = payload {
            request = request.json(&payload);
        }
        let response = request.send().await.with_context(|| {
            format!("request local API at {url}; {}", runtime_unreachable_hint())
        })?;
        let status = response.status();
        let text = response
            .text()
            .await
            .context("read local API response body")?;
        if !status.is_success() {
            anyhow::bail!("local API request failed ({status}): {text}");
        }
        serde_json::from_str(&text).with_context(|| format!("parse local API JSON from {url}"))
    }
}

pub fn init_tracing() {
    // Honor RUST_LOG when it is set and non-empty; otherwise default to a useful
    // level instead of silence. `EnvFilter::from_default_env()` returns an empty
    // (log-nothing) filter when RUST_LOG is unset rather than erroring, so we
    // check the variable explicitly to make request latency and collector
    // diagnostics visible out of the box.
    let filter = match std::env::var("RUST_LOG") {
        Ok(value) if !value.trim().is_empty() => EnvFilter::new(value),
        _ => EnvFilter::new("info,hyper=warn,tower=warn,tower_http=info,rustls=warn"),
    };
    let _ = tracing_subscriber::fmt()
        .with_env_filter(filter)
        .with_target(false)
        .try_init();
}

pub fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

pub fn local_base_url(host: &str, port: u16) -> String {
    let client_host = client_host(host);
    if client_host.contains(':') && !client_host.starts_with('[') {
        format!("http://[{client_host}]:{port}")
    } else {
        format!("http://{client_host}:{port}")
    }
}

pub fn client_host(host: &str) -> String {
    match host.trim() {
        "" | "0.0.0.0" => "127.0.0.1".to_string(),
        "::" | "[::]" => "::1".to_string(),
        other => other.to_string(),
    }
}

pub fn resolve_ui_dist(override_path: Option<PathBuf>) -> Result<PathBuf> {
    if let Some(path) = override_path {
        return Ok(path);
    }
    for key in ["INFERRA_UI_DIST", "INFERRA_UI_PATH"] {
        if let Ok(path) = std::env::var(key) {
            let trimmed = path.trim();
            if !trimmed.is_empty() {
                return Ok(PathBuf::from(trimmed));
            }
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        for candidate in ui_dist_candidates_from_executable(&exe) {
            if candidate.exists() {
                return Ok(candidate);
            }
        }
    }
    for candidate in ui_dist_candidates_from_working_dir()? {
        if candidate.exists() {
            return Ok(candidate);
        }
    }
    anyhow::bail!(
        "UI bundle not found. Install runtime-assets/ui_dist beside inferra, set INFERRA_UI_DIST, or pass --ui-dist."
    )
}

pub fn ui_dist_candidates_from_executable(exe: &Path) -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(parent) = exe.parent() {
        candidates.push(parent.join("runtime-assets").join("ui_dist"));
        if let Some(grandparent) = parent.parent() {
            candidates.push(grandparent.join("runtime-assets").join("ui_dist"));
        }
    }
    candidates
}

fn ui_dist_candidates_from_working_dir() -> Result<Vec<PathBuf>> {
    let cwd = std::env::current_dir().context("resolve current directory")?;
    Ok(vec![
        cwd.join("runtime-assets").join("ui_dist"),
        cwd.join("src").join("web").join("ui_dist"),
        cwd.join("web").join("ui_dist"),
    ])
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::{client_host, local_base_url, ui_dist_candidates_from_executable};

    #[test]
    fn wildcard_bind_host_maps_to_loopback_for_clients() {
        assert_eq!(client_host("0.0.0.0"), "127.0.0.1");
        assert_eq!(local_base_url("0.0.0.0", 7433), "http://127.0.0.1:7433");
    }

    #[test]
    fn ui_dist_candidates_cover_bin_and_sibling_layouts() {
        let exe = Path::new("opt").join("inferra").join("bin").join("inferra");
        let candidates = ui_dist_candidates_from_executable(&exe);
        assert_eq!(
            candidates[0],
            Path::new("opt")
                .join("inferra")
                .join("bin")
                .join("runtime-assets")
                .join("ui_dist")
        );
        assert_eq!(
            candidates[1],
            Path::new("opt")
                .join("inferra")
                .join("runtime-assets")
                .join("ui_dist")
        );
    }

    #[tokio::test]
    async fn api_probe_is_bounded_against_unresponsive_target() {
        use std::sync::atomic::{AtomicBool, Ordering};
        use std::sync::Arc;
        use std::time::{Duration, Instant};

        use super::AppContext;

        // Blackhole server: accepts TCP connections but never responds, so the
        // HTTP client must rely on its request timeout to give up.
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind blackhole");
        let port = listener.local_addr().unwrap().port();
        listener
            .set_nonblocking(true)
            .expect("nonblocking listener");
        let shutdown = Arc::new(AtomicBool::new(false));
        let shutdown_tx = shutdown.clone();
        let blackhole = std::thread::spawn(move || {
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

        // Isolated config pointing at the blackhole port.
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let cfg_dir = std::env::temp_dir().join(format!("inferra-probe-test-{stamp}"));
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

        let ctx = AppContext::new(Some(cfg_path.clone()), None, true);
        let start = Instant::now();
        let result = ctx
            .api_probe(reqwest::Method::GET, "/api/health", None)
            .await;
        let elapsed = start.elapsed();

        shutdown.store(true, Ordering::SeqCst);
        let _ = blackhole.join();
        std::fs::remove_dir_all(&cfg_dir).ok();

        assert!(
            result.is_err(),
            "probe should fail (offline) against an unresponsive target"
        );
        // Confirm it actually waited for the (short) probe timeout instead of
        // failing instantly for an unrelated reason.
        assert!(
            elapsed >= Duration::from_secs(1),
            "probe should wait for the timeout, not fail instantly; took {elapsed:?}"
        );
        // The whole point: bounded well under the 30s default request timeout.
        assert!(
            elapsed < Duration::from_secs(10),
            "probe should be bounded well under the 30s default; took {elapsed:?}"
        );
    }
}
