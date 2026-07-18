//! Canonical timestamp formatting shared by every crate.
//!
//! Timestamps are stored as strings and compared **lexically** in SQL
//! (`ORDER BY observed_at`, retention-window `WHERE` bounds) and in the
//! reconcile engine (`.max()`/`.min()` over string timestamps). For lexical
//! order to match chronological order, every producer must emit the exact same
//! shape. Before this module the four crate-local `now_iso()` helpers diverged:
//! `inferra-core` formatted whole seconds (`...:45Z`) while the API, collectors,
//! and storage used the `time` crate's RFC3339 formatter, which emits a variable
//! number of sub-second digits (`...:45.123456789Z`, or none on a second
//! boundary). Because `.` (0x2E) sorts before `Z` (0x5A), a sub-second event
//! sorted *before* a whole-second event at the same instant — silently
//! corrupting "newest event", `first_seen`/`created_at`, and retention cutoffs
//! whenever rows from different producers mixed.
//!
//! The canonical form is fixed-width UTC with exactly three fractional
//! (millisecond) digits and a literal `Z`, e.g. `2026-07-19T01:23:45.123Z`.
//! Fixed width guarantees lexical order == chronological order, and it matches
//! JavaScript's `Date.prototype.toISOString()` so the browser and backend agree.

use time::format_description::well_known::Rfc3339;
use time::format_description::FormatItem;
use time::macros::format_description;
use time::OffsetDateTime;

/// Fixed-width canonical format: `YYYY-MM-DDTHH:MM:SS.mmmZ` (UTC, 3 fractional
/// digits, always `Z`). Every field is zero-padded to a constant width so byte
/// order equals time order.
const CANONICAL: &[FormatItem<'static>] =
    format_description!("[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z");

const EPOCH: &str = "1970-01-01T00:00:00.000Z";

/// Current UTC instant in the canonical format.
pub fn now_iso() -> String {
    format_iso(OffsetDateTime::now_utc())
}

/// Format an [`OffsetDateTime`] in the canonical format. The value is converted
/// to UTC first so a non-UTC offset can never leak into the string.
pub fn format_iso(value: OffsetDateTime) -> String {
    value
        .to_offset(time::UtcOffset::UTC)
        .format(CANONICAL)
        .unwrap_or_else(|_| EPOCH.to_string())
}

/// Parse any RFC3339 timestamp (with or without sub-second digits, any offset).
/// Returns `None` for input that is not valid RFC3339.
pub fn parse_rfc3339(raw: &str) -> Option<OffsetDateTime> {
    OffsetDateTime::parse(raw.trim(), &Rfc3339).ok()
}

/// Re-emit an arbitrary RFC3339 timestamp in the canonical format so
/// externally-supplied timestamps (e.g. Windows Event Log `TimeCreated`,
/// syslog dates) sort correctly against internally-generated ones. Input that
/// cannot be parsed as RFC3339 is returned unchanged — normalization must never
/// drop a timestamp we simply don't recognize.
pub fn normalize_iso(raw: &str) -> String {
    match parse_rfc3339(raw) {
        Some(dt) => format_iso(dt),
        None => raw.to_string(),
    }
}

/// Like [`normalize_iso`] but returns `None` (rather than the original string)
/// when the input is not RFC3339, for callers that want to distinguish.
pub fn try_normalize_iso(raw: &str) -> Option<String> {
    parse_rfc3339(raw).map(format_iso)
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::macros::datetime;

    #[test]
    fn now_iso_is_fixed_width_millisecond_utc() {
        let s = now_iso();
        // `YYYY-MM-DDTHH:MM:SS.mmmZ` is exactly 24 characters.
        assert_eq!(s.len(), 24, "unexpected shape: {s}");
        assert!(s.ends_with('Z'), "must end with Z: {s}");
        assert_eq!(&s[19..20], ".", "must have a fractional separator: {s}");
        assert!(
            parse_rfc3339(&s).is_some(),
            "canonical output must re-parse"
        );
    }

    #[test]
    fn canonical_lexical_order_matches_chronological_order() {
        // The exact regression: a whole-second instant and a sub-second instant
        // one millisecond later. In the old mixed formats the sub-second string
        // sorted first; canonical formatting must order them correctly.
        let whole = format_iso(datetime!(2026-07-19 01:23:45 UTC));
        let sub = format_iso(datetime!(2026-07-19 01:23:45.001 UTC));
        assert_eq!(whole, "2026-07-19T01:23:45.000Z");
        assert_eq!(sub, "2026-07-19T01:23:45.001Z");
        assert!(whole < sub, "{whole} should sort before {sub}");
    }

    #[test]
    fn normalize_canonicalizes_varied_precision_and_offset() {
        // Nanosecond precision truncates to milliseconds.
        assert_eq!(
            normalize_iso("2026-07-19T01:23:45.123456789Z"),
            "2026-07-19T01:23:45.123Z"
        );
        // Whole-second (the old core format) gains a fixed fraction.
        assert_eq!(
            normalize_iso("2026-07-19T01:23:45Z"),
            "2026-07-19T01:23:45.000Z"
        );
        // Non-UTC offset is converted to UTC.
        assert_eq!(
            normalize_iso("2026-07-19T04:23:45+03:00"),
            "2026-07-19T01:23:45.000Z"
        );
    }

    #[test]
    fn normalize_passes_through_unparseable_input() {
        assert_eq!(normalize_iso("not-a-timestamp"), "not-a-timestamp");
        assert_eq!(try_normalize_iso("not-a-timestamp"), None);
    }
}
