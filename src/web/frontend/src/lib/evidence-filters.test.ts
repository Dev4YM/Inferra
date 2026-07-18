import { describe, expect, it } from "vitest";

import {
  type EvidenceFilters,
  emptyEvidenceFilters,
  filtersFromSearchParams,
  filtersToSearchParams,
  parseEvidenceLimit,
  resolveTimeBounds,
} from "@/lib/evidence-filters";

describe("evidence filter URL serialization", () => {
  it("serializes default filters to an empty query string", () => {
    expect(filtersToSearchParams(emptyEvidenceFilters()).toString()).toBe("");
  });

  it("round-trips a fully populated filter set", () => {
    const filters: EvidenceFilters = {
      ...emptyEvidenceFilters(),
      service: "api-gateway",
      severity: "2",
      sourceType: "windows_service",
      query: "timeout",
      traceId: "0af7651916cd43dd8448eb211c80319c",
      limit: "500",
      range: "6h",
      live: true,
      cursorTimestamp: "2026-07-18T09:00:00.000Z",
      cursorEventId: "evt-123",
    };
    const roundTripped = filtersFromSearchParams(filtersToSearchParams(filters));
    expect(roundTripped).toEqual(filters);
  });

  it("round-trips the default severity by omitting it from the URL", () => {
    const filters = emptyEvidenceFilters();
    const sp = filtersToSearchParams(filters);
    expect(sp.has("severity")).toBe(false);
    expect(filtersFromSearchParams(sp).severity).toBe("3");
  });

  it("distinguishes 'any severity' from the default via an explicit empty param", () => {
    const filters: EvidenceFilters = { ...emptyEvidenceFilters(), severity: "" };
    const sp = filtersToSearchParams(filters);
    expect(sp.has("severity")).toBe(true);
    expect(filtersFromSearchParams(sp).severity).toBe("");
  });

  it("round-trips custom time bounds as ISO start/end params", () => {
    const filters: EvidenceFilters = {
      ...emptyEvidenceFilters(),
      range: "custom",
      start: "2026-07-18T08:30",
      end: "2026-07-18T10:45",
    };
    const sp = filtersToSearchParams(filters);
    expect(sp.get("start")).toBe(new Date("2026-07-18T08:30").toISOString());
    expect(sp.get("end")).toBe(new Date("2026-07-18T10:45").toISOString());
    const parsed = filtersFromSearchParams(sp);
    expect(parsed.range).toBe("custom");
    expect(parsed.start).toBe("2026-07-18T08:30");
    expect(parsed.end).toBe("2026-07-18T10:45");
  });

  it("infers a custom range when only start/end params are present", () => {
    const sp = new URLSearchParams({ start: "2026-07-18T08:30:00.000Z" });
    expect(filtersFromSearchParams(sp).range).toBe("custom");
  });

  it("normalizes traceparent input into a bare 32-hex trace id", () => {
    const sp = new URLSearchParams({
      trace_id: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
    });
    expect(filtersFromSearchParams(sp).traceId).toBe("0af7651916cd43dd8448eb211c80319c");
  });

  it("supports the legacy `search` query param as an alias for `q`", () => {
    const sp = new URLSearchParams({ search: "disk full" });
    expect(filtersFromSearchParams(sp).query).toBe("disk full");
  });
});

describe("resolveTimeBounds", () => {
  const anchor = Date.parse("2026-07-18T12:00:00.000Z");

  it("returns no bounds for 'any'", () => {
    expect(resolveTimeBounds({ range: "any", start: "", end: "" }, anchor)).toEqual({});
  });

  it("maps relative presets to an anchored start bound", () => {
    const bounds = resolveTimeBounds({ range: "1h", start: "", end: "" }, anchor);
    expect(bounds.start).toBe(new Date(anchor - 3_600_000).toISOString());
    expect(bounds.end).toBeUndefined();
  });

  it("maps custom ranges to explicit start/end", () => {
    const bounds = resolveTimeBounds(
      { range: "custom", start: "2026-07-18T08:30", end: "2026-07-18T10:45" },
      anchor,
    );
    expect(bounds.start).toBe(new Date("2026-07-18T08:30").toISOString());
    expect(bounds.end).toBe(new Date("2026-07-18T10:45").toISOString());
  });
});

describe("parseEvidenceLimit", () => {
  it("clamps and defaults the page size", () => {
    expect(parseEvidenceLimit("100")).toBe(100);
    expect(parseEvidenceLimit("999999")).toBe(2000);
    expect(parseEvidenceLimit("0")).toBe(1);
    expect(parseEvidenceLimit("not-a-number")).toBe(100);
  });
});
