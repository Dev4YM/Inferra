import { normalizeTraceId } from "@/lib/observability";

/**
 * Evidence-explorer filter model plus URL (de)serialization so filtered views are
 * shareable links and browser Back/Forward restores previous filter states.
 */

export type TimeRangePreset = "any" | "15m" | "1h" | "6h" | "24h" | "72h" | "custom";

export type EvidenceFilters = {
  service: string;
  severity: string;
  sourceType: string;
  query: string;
  traceId: string;
  limit: string;
  range: TimeRangePreset;
  /** datetime-local string; only used when `range === "custom"`. */
  start: string;
  /** datetime-local string; only used when `range === "custom"`. */
  end: string;
  live: boolean;
  cursorTimestamp: string;
  cursorEventId: string;
};

export const TIME_RANGE_PRESETS: Array<{ value: TimeRangePreset; label: string; ms?: number }> = [
  { value: "any", label: "Any time" },
  { value: "15m", label: "Last 15m", ms: 15 * 60_000 },
  { value: "1h", label: "Last 1h", ms: 60 * 60_000 },
  { value: "6h", label: "Last 6h", ms: 6 * 60 * 60_000 },
  { value: "24h", label: "Last 24h", ms: 24 * 60 * 60_000 },
  { value: "72h", label: "Last 72h", ms: 72 * 60 * 60_000 },
  { value: "custom", label: "Custom range" },
];

const DEFAULT_SEVERITY = "3";
const DEFAULT_LIMIT = "100";

export function emptyEvidenceFilters(): EvidenceFilters {
  return {
    service: "",
    severity: DEFAULT_SEVERITY,
    sourceType: "",
    query: "",
    traceId: "",
    limit: DEFAULT_LIMIT,
    range: "any",
    start: "",
    end: "",
    live: false,
    cursorTimestamp: "",
    cursorEventId: "",
  };
}

function isRangePreset(value: string | null): value is TimeRangePreset {
  return TIME_RANGE_PRESETS.some((preset) => preset.value === value);
}

export function filtersFromSearchParams(searchParams: URLSearchParams): EvidenceFilters {
  const defaults = emptyEvidenceFilters();
  const start = toDateTimeLocal(searchParams.get("start"));
  const end = toDateTimeLocal(searchParams.get("end"));
  const rangeParam = searchParams.get("range");
  const range: TimeRangePreset = isRangePreset(rangeParam)
    ? rangeParam
    : start || end
      ? "custom"
      : defaults.range;
  return {
    service: searchParams.get("service") ?? defaults.service,
    severity: searchParams.has("severity") ? (searchParams.get("severity") ?? "") : DEFAULT_SEVERITY,
    sourceType: searchParams.get("source_type") ?? defaults.sourceType,
    query: searchParams.get("q") ?? searchParams.get("search") ?? defaults.query,
    traceId: normalizeTraceId(searchParams.get("trace_id") ?? defaults.traceId),
    limit: searchParams.get("limit") ?? defaults.limit,
    range,
    start: range === "custom" ? start : "",
    end: range === "custom" ? end : "",
    live: searchParams.get("live") === "1",
    cursorTimestamp: searchParams.get("cursor_timestamp") ?? defaults.cursorTimestamp,
    cursorEventId: searchParams.get("cursor_event_id") ?? defaults.cursorEventId,
  };
}

/** Serialize filters, omitting default values so shared URLs stay short. */
export function filtersToSearchParams(filters: EvidenceFilters): URLSearchParams {
  const sp = new URLSearchParams();
  if (filters.service.trim()) sp.set("service", filters.service.trim());
  // Severity defaults to error+; an explicit empty value means "any severity".
  if (filters.severity !== DEFAULT_SEVERITY) sp.set("severity", filters.severity);
  if (filters.sourceType.trim()) sp.set("source_type", filters.sourceType.trim());
  if (filters.query.trim()) sp.set("q", filters.query.trim());
  const traceId = normalizeTraceId(filters.traceId);
  if (traceId) sp.set("trace_id", traceId);
  if (filters.limit && filters.limit !== DEFAULT_LIMIT) sp.set("limit", filters.limit);
  if (filters.range !== "any" && filters.range !== "custom") sp.set("range", filters.range);
  if (filters.range === "custom") {
    const startIso = dateTimeLocalToIso(filters.start);
    const endIso = dateTimeLocalToIso(filters.end);
    if (startIso) sp.set("start", startIso);
    if (endIso) sp.set("end", endIso);
  }
  if (filters.live) sp.set("live", "1");
  if (filters.cursorTimestamp) sp.set("cursor_timestamp", filters.cursorTimestamp);
  if (filters.cursorEventId) sp.set("cursor_event_id", filters.cursorEventId);
  return sp;
}

/** Resolve the effective start/end ISO bounds for the API given the anchor time. */
export function resolveTimeBounds(
  filters: Pick<EvidenceFilters, "range" | "start" | "end">,
  anchorMs: number = Date.now(),
): { start?: string; end?: string } {
  if (filters.range === "any") return {};
  if (filters.range === "custom") {
    return {
      start: dateTimeLocalToIso(filters.start),
      end: dateTimeLocalToIso(filters.end),
    };
  }
  const preset = TIME_RANGE_PRESETS.find((entry) => entry.value === filters.range);
  if (!preset?.ms) return {};
  return { start: new Date(anchorMs - preset.ms).toISOString() };
}

export function parseEvidenceLimit(value: string): number {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return 100;
  return Math.max(1, Math.min(2000, parsed));
}

export function dateTimeLocalToIso(value: string): string | undefined {
  if (!value.trim()) return undefined;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toISOString();
}

export function toDateTimeLocal(value: string | null): string {
  if (!value) return "";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "";
  const year = parsed.getFullYear();
  const month = String(parsed.getMonth() + 1).padStart(2, "0");
  const day = String(parsed.getDate()).padStart(2, "0");
  const hours = String(parsed.getHours()).padStart(2, "0");
  const minutes = String(parsed.getMinutes()).padStart(2, "0");
  return `${year}-${month}-${day}T${hours}:${minutes}`;
}

export function normalizedTraceIdOrEmpty(value: string): string | undefined {
  const normalized = normalizeTraceId(value);
  return normalized.length === 32 ? normalized : undefined;
}
