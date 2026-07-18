//! HTTP middleware: local security, CSP, and AI rate limits.

use crate::AppState;
use axum::{
    body::Body,
    extract::{ConnectInfo, State},
    http::{HeaderValue, Request, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::json;
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{LazyLock, Mutex};
use std::time::Instant;
use toml::Value as TomlValue;

pub const CSP_POLICY: &str =
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'";

/// Lazily-validated CSP header value. Parsing happens once at first use; the
/// request-time path only clones an already-valid `HeaderValue` and can never
/// panic on a malformed policy.
static CSP_HEADER: LazyLock<HeaderValue> = LazyLock::new(|| HeaderValue::from_static(CSP_POLICY));

/// Apply production HTTP middleware (security, CSP, rate limits) to a router.
pub fn apply_http_middleware(state: crate::AppState, router: axum::Router) -> axum::Router {
    router
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            rate_limit_middleware,
        ))
        .layer(axum::middleware::from_fn(csp_middleware))
        .layer(axum::middleware::from_fn_with_state(
            state,
            local_security_middleware,
        ))
        // Outermost so it times the whole request (including the layers above).
        .layer(axum::middleware::from_fn(request_timing_middleware))
}

/// Requests slower than this are logged at `warn` (with the path) so an
/// overloaded/slow handler is visible in the logs instead of only felt by the
/// user. Everything else logs at `debug`.
const SLOW_REQUEST_THRESHOLD_MS: u128 = 750;

/// Log every request's method, path, status, and wall-clock latency. Enabled by
/// the default `info` tracing filter (see `init_tracing`), so latency is
/// observable out of the box; slow requests are elevated to `warn`.
async fn request_timing_middleware(request: Request<Body>, next: Next) -> Response {
    let method = request.method().clone();
    let path = request.uri().path().to_string();
    let started = Instant::now();
    let response = next.run(request).await;
    let elapsed_ms = started.elapsed().as_millis();
    let status = response.status().as_u16();
    if elapsed_ms >= SLOW_REQUEST_THRESHOLD_MS {
        tracing::warn!(%method, path, status, elapsed_ms, "slow request");
    } else {
        tracing::debug!(%method, path, status, elapsed_ms, "request");
    }
    response
}

/// Static UI and root are exempt from loopback/auth checks (matches deprecated Python middleware).
fn is_security_exempt_path(path: &str) -> bool {
    path == "/"
        || path == "/healthz"
        || path == "/readyz"
        || path.starts_with("/assets/")
        || path.starts_with("/static/")
        || path == "/favicon.ico"
}

fn is_loopback_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback(),
        IpAddr::V6(v6) => v6.is_loopback(),
    }
}

fn is_loopback_client(peer: Option<SocketAddr>) -> bool {
    match peer {
        None => true,
        Some(addr) => is_loopback_ip(addr.ip()),
    }
}

fn server_require_loopback(config: &TomlValue) -> bool {
    config
        .get("server")
        .and_then(|s| s.get("require_loopback"))
        .and_then(|v| v.as_bool())
        .unwrap_or(true)
}

fn server_auth_token_env(config: &TomlValue) -> String {
    config
        .get("server")
        .and_then(|s| s.get("auth_token_env"))
        .and_then(|v| v.as_str())
        .unwrap_or_default()
        .trim()
        .to_string()
}

fn server_rate_limit_chat(config: &TomlValue) -> f64 {
    config
        .get("server")
        .and_then(|s| s.get("rate_limit_chat_tokens_per_minute"))
        .and_then(|v| v.as_float().or_else(|| v.as_integer().map(|i| i as f64)))
        .unwrap_or(30.0)
        .max(0.0)
}

fn server_rate_limit_explain(config: &TomlValue) -> f64 {
    config
        .get("server")
        .and_then(|s| s.get("rate_limit_explain_tokens_per_minute"))
        .and_then(|v| v.as_float().or_else(|| v.as_integer().map(|i| i as f64)))
        .unwrap_or(15.0)
        .max(0.0)
}

fn bearer_matches(request: &Request<Body>, expected: &str) -> bool {
    let header = request
        .headers()
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    let Some(token) = header
        .strip_prefix("Bearer ")
        .or_else(|| header.strip_prefix("bearer "))
    else {
        return false;
    };
    constant_time_eq(token.trim().as_bytes(), expected.as_bytes())
}

pub(crate) fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    let mut diff = left.len() ^ right.len();
    let max_len = left.len().max(right.len());
    for idx in 0..max_len {
        let a = left.get(idx).copied().unwrap_or(0);
        let b = right.get(idx).copied().unwrap_or(0);
        diff |= usize::from(a ^ b);
    }
    diff == 0
}

fn peer_addr(request: &Request<Body>) -> Option<SocketAddr> {
    request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|info| info.0)
}

/// Split a Host header value into `(host, optional port)`. Handles bracketed
/// IPv6 (`[::1]:7433`), plain `host:port`, and bare IPv6 literals (which
/// contain multiple colons and carry no port).
fn split_host_port(value: &str) -> Option<(&str, Option<&str>)> {
    if let Some(rest) = value.strip_prefix('[') {
        let (host, tail) = rest.split_once(']')?;
        return match tail {
            "" => Some((host, None)),
            _ => tail.strip_prefix(':').map(|port| (host, Some(port))),
        };
    }
    match value.matches(':').count() {
        0 => Some((value, None)),
        1 => value.split_once(':').map(|(host, port)| (host, Some(port))),
        // Multiple colons without brackets: a bare IPv6 literal, no port.
        _ => Some((value, None)),
    }
}

/// True when a Host header (or HTTP/2 `:authority`) names a loopback endpoint:
/// `localhost` or a loopback IP (`127.0.0.0/8`, `::1`), with or without a
/// port. DNS-rebinding defense: a hostile domain that resolves to 127.0.0.1
/// still arrives with the attacker's hostname in Host, so anything that is
/// not literally loopback must be rejected while `require_loopback` is on.
fn host_is_loopback(value: &str) -> bool {
    let value = value.trim();
    if value.is_empty() {
        return false;
    }
    let Some((host, port)) = split_host_port(value) else {
        return false;
    };
    if let Some(port) = port {
        if port.is_empty() || port.parse::<u16>().is_err() {
            return false;
        }
    }
    if host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    host.parse::<IpAddr>().map(is_loopback_ip).unwrap_or(false)
}

/// True when an Origin header value is an http(s) loopback origin. Absent
/// Origin headers are handled by the caller (allowed, for non-browser
/// clients); any Origin that is present must point back at loopback.
fn origin_is_loopback(value: &str) -> bool {
    let Some((scheme, rest)) = value.trim().split_once("://") else {
        // Covers opaque origins such as "null" (sandboxed iframes, file://).
        return false;
    };
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return false;
    }
    let authority = rest.split('/').next().unwrap_or_default();
    host_is_loopback(authority)
}

/// The advertised Host for a request: the Host header when present, falling
/// back to the URI authority (HTTP/2 carries `:authority` instead of Host).
/// `None` when the client sent neither (non-browser HTTP/1.0-style clients).
fn request_host(request: &Request<Body>) -> Option<Result<&str, ()>> {
    if let Some(value) = request.headers().get(axum::http::header::HOST) {
        // A Host header that is not valid visible ASCII is never loopback.
        return Some(value.to_str().map_err(|_| ()));
    }
    request
        .uri()
        .authority()
        .map(|authority| Ok(authority.as_str()))
}

pub async fn local_security_middleware(
    State(state): State<AppState>,
    request: Request<Body>,
    next: Next,
) -> Response {
    if request.method() == axum::http::Method::OPTIONS {
        return next.run(request).await;
    }
    let path = request.uri().path();
    if is_security_exempt_path(path) {
        return next.run(request).await;
    }

    let (require_loopback, auth_env) = {
        let cfg = state.config.read().await;
        (server_require_loopback(&cfg), server_auth_token_env(&cfg))
    };
    if require_loopback {
        if !is_loopback_client(peer_addr(&request)) {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({"detail": "local clients only"})),
            )
                .into_response();
        }
        // DNS-rebinding defense: a rebound browser request arrives over a
        // loopback TCP peer but still carries the attacker's hostname in
        // Host, so the advertised Host must itself be loopback. Requests
        // without any Host stay allowed for non-browser clients.
        if let Some(host) = request_host(&request) {
            if !host.is_ok_and(host_is_loopback) {
                return (
                    StatusCode::FORBIDDEN,
                    Json(json!({
                        "detail": "host is not loopback; local clients only (use 127.0.0.1, [::1], or localhost)"
                    })),
                )
                    .into_response();
            }
        }
        // Browsers attach Origin to cross-origin requests; anything that is
        // present and not a loopback origin is a cross-site request against
        // the local API. Absent Origin (curl, CLI) stays allowed.
        if let Some(origin) = request.headers().get(axum::http::header::ORIGIN) {
            let allowed = origin.to_str().is_ok_and(origin_is_loopback);
            if !allowed {
                return (
                    StatusCode::FORBIDDEN,
                    Json(json!({
                        "detail": "cross-origin requests are not allowed; only loopback origins may call this API"
                    })),
                )
                    .into_response();
            }
        }
    }

    if !auth_env.is_empty() {
        let expected = std::env::var(&auth_env)
            .ok()
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty());
        let Some(expected) = expected else {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({
                    "detail": format!(
                        "server auth_token_env {:?} is not set in the environment",
                        auth_env
                    )
                })),
            )
                .into_response();
        };
        if !bearer_matches(&request, &expected) {
            return (
                StatusCode::UNAUTHORIZED,
                Json(json!({"detail": "unauthorized"})),
            )
                .into_response();
        }
    }

    next.run(request).await
}

pub async fn csp_middleware(request: Request<Body>, next: Next) -> Response {
    let mut response = next.run(request).await;
    response.headers_mut().insert(
        axum::http::header::CONTENT_SECURITY_POLICY,
        CSP_HEADER.clone(),
    );
    response
}

#[derive(Debug)]
struct TokenBucket {
    capacity: f64,
    refill_per_second: f64,
    tokens: f64,
    last: Instant,
}

impl TokenBucket {
    fn new(capacity: f64, refill_per_second: f64) -> Self {
        Self {
            capacity,
            refill_per_second,
            tokens: capacity,
            last: Instant::now(),
        }
    }

    fn consume(&mut self, cost: f64) -> bool {
        let now = Instant::now();
        let elapsed = now.duration_since(self.last).as_secs_f64();
        self.last = now;
        self.tokens = (self.capacity).min(self.tokens + elapsed * self.refill_per_second);
        if self.tokens >= cost {
            self.tokens -= cost;
            true
        } else {
            false
        }
    }
}

#[derive(Debug)]
struct HostRateLimiter {
    refill_per_second: f64,
    capacity: f64,
    buckets: HashMap<String, TokenBucket>,
}

impl HostRateLimiter {
    fn new(tokens_per_minute: f64) -> Self {
        let refill_per_second = tokens_per_minute / 60.0;
        let capacity = (8.0_f64).max(refill_per_second * 3.0);
        Self {
            refill_per_second,
            capacity,
            buckets: HashMap::new(),
        }
    }

    fn consume(&mut self, key: &str) -> bool {
        let bucket = self
            .buckets
            .entry(key.to_string())
            .or_insert_with(|| TokenBucket::new(self.capacity, self.refill_per_second));
        bucket.consume(1.0)
    }
}

pub struct RateLimitState {
    inner: Mutex<RateLimitInner>,
}

struct RateLimitInner {
    chat: HostRateLimiter,
    explain: HostRateLimiter,
    chat_rate: f64,
    explain_rate: f64,
}

impl RateLimitState {
    pub fn new(chat_tokens_per_minute: f64, explain_tokens_per_minute: f64) -> Self {
        Self {
            inner: Mutex::new(RateLimitInner {
                chat: HostRateLimiter::new(chat_tokens_per_minute),
                explain: HostRateLimiter::new(explain_tokens_per_minute),
                chat_rate: chat_tokens_per_minute,
                explain_rate: explain_tokens_per_minute,
            }),
        }
    }

    fn sync_limits(&self, chat_rate: f64, explain_rate: f64) {
        let mut inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        if (inner.chat_rate - chat_rate).abs() > f64::EPSILON {
            inner.chat = HostRateLimiter::new(chat_rate);
            inner.chat_rate = chat_rate;
        }
        if (inner.explain_rate - explain_rate).abs() > f64::EPSILON {
            inner.explain = HostRateLimiter::new(explain_rate);
            inner.explain_rate = explain_rate;
        }
    }

    /// Charge one token against the named bucket (`"chat"` or `"explain"`) for
    /// the given key. Poison-tolerant: a prior panic on another thread cannot
    /// poison the mutex and 500 every subsequent request.
    fn consume(&self, bucket: &str, key: &str) -> bool {
        let mut inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        match bucket {
            "chat" => inner.chat.consume(key),
            _ => inner.explain.consume(key),
        }
    }
}

fn rate_limit_bucket(path: &str) -> Option<&'static str> {
    if path == "/api/ai/ask"
        || path == "/api/ai/investigate-stream"
        || path.starts_with("/api/investigate/")
    {
        return Some("chat");
    }
    if path == "/api/ai/doctor" || path.starts_with("/api/ai/report/") {
        return Some("explain");
    }
    None
}

/// Header the console sends to identify its session for rate-limit
/// bucketing. Optional; validated so arbitrary bytes never become map keys.
const CLIENT_SESSION_HEADER: &str = "x-inferra-session";

fn client_session_id(request: &Request<Body>) -> Option<String> {
    let value = request
        .headers()
        .get(CLIENT_SESSION_HEADER)?
        .to_str()
        .ok()?
        .trim();
    let valid = !value.is_empty()
        && value.len() <= 64
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    valid.then(|| value.to_string())
}

/// Rate-limit key: remote peers are keyed by IP. Loopback (and unknown)
/// peers are keyed by the UI-provided `X-Inferra-Session` header when
/// present, so one busy console session cannot starve the others, falling
/// back to a shared "loopback" bucket. The header only subdivides the
/// loopback bucket — a remote peer cannot use it to escape its per-IP key.
fn rate_limit_key(request: &Request<Body>) -> String {
    if let Some(addr) = peer_addr(request) {
        if !is_loopback_ip(addr.ip()) {
            return addr.ip().to_string();
        }
    }
    match client_session_id(request) {
        Some(session) => format!("session:{session}"),
        None => "loopback".to_string(),
    }
}

pub async fn rate_limit_middleware(
    State(state): State<AppState>,
    request: Request<Body>,
    next: Next,
) -> Response {
    let path = request.uri().path();
    let Some(bucket) = rate_limit_bucket(path) else {
        return next.run(request).await;
    };

    let (chat_rate, explain_rate) = {
        let cfg = state.config.read().await;
        (
            server_rate_limit_chat(&cfg),
            server_rate_limit_explain(&cfg),
        )
    };

    state.rate_limits.sync_limits(chat_rate, explain_rate);
    let key = rate_limit_key(&request);
    let allowed = state.rate_limits.consume(bucket, &key);
    if !allowed {
        let detail = if bucket == "chat" {
            "chat rate limit exceeded"
        } else {
            "explain rate limit exceeded"
        };
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({"detail": detail})),
        )
            .into_response();
    }
    next.run(request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    #[test]
    fn token_bucket_allows_burst_then_blocks() {
        let mut bucket = TokenBucket::new(2.0, 0.0);
        assert!(bucket.consume(1.0));
        assert!(bucket.consume(1.0));
        assert!(!bucket.consume(1.0));
    }

    #[test]
    fn host_rate_limiter_tracks_keys_independently() {
        let mut limiter = HostRateLimiter::new(600.0);
        assert!(limiter.consume("a"));
        assert!(limiter.consume("b"));
    }

    #[test]
    fn security_exempt_paths_skip_api_routes() {
        assert!(is_security_exempt_path("/"));
        assert!(is_security_exempt_path("/healthz"));
        assert!(is_security_exempt_path("/readyz"));
        assert!(is_security_exempt_path("/assets/app.js"));
        assert!(!is_security_exempt_path("/api/health"));
    }

    #[test]
    fn bearer_comparison_is_exact() {
        assert!(constant_time_eq(b"secret-token", b"secret-token"));
        assert!(!constant_time_eq(b"secret-token", b"secret-tokeo"));
        assert!(!constant_time_eq(b"secret-token", b"secret-token-extra"));
        assert!(!constant_time_eq(b"", b"secret-token"));
    }

    #[test]
    fn rate_limit_routes_classified() {
        assert_eq!(rate_limit_bucket("/api/ai/ask"), Some("chat"));
        assert_eq!(rate_limit_bucket("/api/investigate/now"), Some("chat"));
        assert_eq!(rate_limit_bucket("/api/ai/report/inc-1"), Some("explain"));
        assert_eq!(rate_limit_bucket("/api/overview"), None);
    }

    #[test]
    fn loopback_detection() {
        assert!(is_loopback_ip(IpAddr::V4(Ipv4Addr::LOCALHOST)));
        assert!(!is_loopback_ip(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 1))));
    }

    #[test]
    fn host_header_loopback_values_allowed() {
        for host in [
            "127.0.0.1",
            "127.0.0.1:7433",
            "127.0.0.2:9000",
            "localhost",
            "LOCALHOST",
            "localhost:7433",
            "[::1]",
            "[::1]:7433",
            "::1",
        ] {
            assert!(
                host_is_loopback(host),
                "{host:?} must be treated as loopback"
            );
        }
    }

    #[test]
    fn host_header_non_loopback_values_rejected() {
        for host in [
            "",
            "attacker.example.com",
            "attacker.example.com:7433",
            "192.168.1.10:7433",
            "10.0.0.1",
            "localhost.attacker.example.com",
            "127.0.0.1.attacker.example.com",
            "[::1",
            "localhost:notaport",
            "localhost:",
            "8.8.8.8:7433",
        ] {
            assert!(
                !host_is_loopback(host),
                "{host:?} must be rejected as non-loopback"
            );
        }
    }

    #[test]
    fn origin_loopback_values_allowed() {
        for origin in [
            "http://127.0.0.1:7433",
            "http://localhost:5173",
            "https://localhost",
            "http://[::1]:7433",
        ] {
            assert!(
                origin_is_loopback(origin),
                "{origin:?} must be treated as a loopback origin"
            );
        }
    }

    #[test]
    fn origin_non_loopback_values_rejected() {
        for origin in [
            "null",
            "",
            "http://attacker.example.com",
            "https://attacker.example.com:7433",
            "http://127.0.0.1.attacker.example.com",
            "ftp://127.0.0.1",
            "file:///etc/passwd",
        ] {
            assert!(
                !origin_is_loopback(origin),
                "{origin:?} must be rejected as a non-loopback origin"
            );
        }
    }

    fn request_with(peer: Option<SocketAddr>, session: Option<&str>) -> Request<Body> {
        let mut builder = Request::builder().uri("/api/ai/ask");
        if let Some(session) = session {
            builder = builder.header(CLIENT_SESSION_HEADER, session);
        }
        let mut request = builder.body(Body::empty()).expect("build request");
        if let Some(peer) = peer {
            request.extensions_mut().insert(ConnectInfo(peer));
        }
        request
    }

    #[test]
    fn rate_limit_key_uses_session_header_for_loopback_peers() {
        let loopback: SocketAddr = "127.0.0.1:50000".parse().expect("loopback addr");
        assert_eq!(
            rate_limit_key(&request_with(Some(loopback), None)),
            "loopback"
        );
        assert_eq!(
            rate_limit_key(&request_with(Some(loopback), Some("tab-42"))),
            "session:tab-42"
        );
        assert_eq!(rate_limit_key(&request_with(None, None)), "loopback");
    }

    #[test]
    fn rate_limit_key_ignores_session_header_for_remote_peers() {
        // A remote peer must stay pinned to its per-IP bucket; the header
        // must not let it mint fresh buckets to bypass the limiter.
        let remote: SocketAddr = "192.168.1.10:50000".parse().expect("remote addr");
        assert_eq!(
            rate_limit_key(&request_with(Some(remote), Some("tab-42"))),
            "192.168.1.10"
        );
    }

    #[test]
    fn rate_limit_key_rejects_malformed_session_values() {
        let loopback: SocketAddr = "127.0.0.1:50000".parse().expect("loopback addr");
        for bad in ["", "   ", "has space", "semi;colon", &"x".repeat(65)] {
            assert_eq!(
                rate_limit_key(&request_with(Some(loopback), Some(bad))),
                "loopback",
                "malformed session {bad:?} must fall back to the shared bucket"
            );
        }
    }

    #[test]
    fn rate_limit_state_survives_mutex_poison() {
        let state = RateLimitState::new(30.0, 15.0);
        // Poison the inner mutex by panicking while holding the guard.
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = state.inner.lock().unwrap();
            panic!("poison the rate-limit mutex");
        }));
        assert!(result.is_err(), "setup panic must occur");

        // After poisoning, sync_limits must not panic (poison-tolerant access).
        state.sync_limits(40.0, 20.0);

        // The consume path used by the middleware must also still work and
        // return a normal allowed/blocked decision instead of panicking.
        let allowed = state.consume("chat", "loopback");
        assert!(allowed, "first consume after poison should be allowed");
    }

    #[test]
    fn csp_header_value_parses_without_runtime_failure() {
        // The lazily-validated CSP header must be usable on the hot path
        // without any parse/expect that could panic at request time.
        let value = CSP_HEADER.as_bytes();
        assert!(!value.is_empty(), "CSP header value must be non-empty");
        assert_eq!(value, CSP_POLICY.as_bytes());
    }
}
