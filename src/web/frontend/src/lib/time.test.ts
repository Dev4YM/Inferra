import { describe, expect, it } from "vitest";

import { formatAbsoluteTime, formatRelativeTime } from "@/lib/time";

const NOW = Date.parse("2026-07-18T12:00:00.000Z");

describe("formatRelativeTime", () => {
  it("renders very recent timestamps as 'just now'", () => {
    expect(formatRelativeTime(new Date(NOW - 2_000), NOW)).toBe("just now");
    expect(formatRelativeTime(new Date(NOW), NOW)).toBe("just now");
  });

  it("renders seconds, minutes, hours, and days", () => {
    expect(formatRelativeTime(new Date(NOW - 42_000), NOW)).toBe("42s ago");
    expect(formatRelativeTime(new Date(NOW - 5 * 60_000), NOW)).toBe("5m ago");
    expect(formatRelativeTime(new Date(NOW - 3 * 3_600_000), NOW)).toBe("3h ago");
    expect(formatRelativeTime(new Date(NOW - 2 * 86_400_000), NOW)).toBe("2d ago");
  });

  it("uses unit boundaries correctly", () => {
    expect(formatRelativeTime(new Date(NOW - 59_000), NOW)).toBe("59s ago");
    expect(formatRelativeTime(new Date(NOW - 60_000), NOW)).toBe("1m ago");
    expect(formatRelativeTime(new Date(NOW - 3_599_000), NOW)).toBe("59m ago");
    expect(formatRelativeTime(new Date(NOW - 3_600_000), NOW)).toBe("1h ago");
    expect(formatRelativeTime(new Date(NOW - 86_400_000), NOW)).toBe("1d ago");
  });

  it("renders future timestamps with an 'in' prefix", () => {
    expect(formatRelativeTime(new Date(NOW + 42_000), NOW)).toBe("in 42s");
    expect(formatRelativeTime(new Date(NOW + 10 * 60_000), NOW)).toBe("in 10m");
  });

  it("accepts ISO strings and epoch numbers", () => {
    expect(formatRelativeTime(new Date(NOW - 30_000).toISOString(), NOW)).toBe("30s ago");
    expect(formatRelativeTime(NOW - 30_000, NOW)).toBe("30s ago");
  });

  it("falls back to an absolute date beyond thirty days", () => {
    const old = new Date(NOW - 45 * 86_400_000);
    expect(formatRelativeTime(old, NOW)).toBe(old.toLocaleString());
  });

  it("renders invalid or missing input as 'unknown'", () => {
    expect(formatRelativeTime(null, NOW)).toBe("unknown");
    expect(formatRelativeTime(undefined, NOW)).toBe("unknown");
    expect(formatRelativeTime("", NOW)).toBe("unknown");
    expect(formatRelativeTime("not-a-date", NOW)).toBe("unknown");
  });
});

describe("formatAbsoluteTime", () => {
  it("renders a locale timestamp for valid input", () => {
    const date = new Date(NOW);
    expect(formatAbsoluteTime(date)).toBe(date.toLocaleString());
    expect(formatAbsoluteTime(date.toISOString())).toBe(date.toLocaleString());
  });

  it("renders invalid input as 'unknown'", () => {
    expect(formatAbsoluteTime("garbage")).toBe("unknown");
    expect(formatAbsoluteTime(null)).toBe("unknown");
  });
});
