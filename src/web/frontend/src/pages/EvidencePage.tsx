import { AlertTriangle, Filter, Pause, RadioTower, RefreshCcw, Search, Waypoints } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useVirtualizer } from "@tanstack/react-virtual";

import type { AnomalyStatus, EventDetailResponse, EventRow, LogsV2Response } from "@/api";
import { apiLogsV2Path } from "@/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { JsonInspector } from "@/components/ui/json-inspector";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { PageHeader } from "@/components/layout/page-header";
import { EmptyState, ErrorState, TableSkeleton } from "@/components/feedback/states";
import { UpdatedIndicator } from "@/components/feedback/updated-indicator";
import type { Mode } from "@/lib/experience";
import {
  type EvidenceFilters,
  TIME_RANGE_PRESETS,
  emptyEvidenceFilters,
  filtersFromSearchParams,
  filtersToSearchParams,
  normalizedTraceIdOrEmpty,
  parseEvidenceLimit,
  resolveTimeBounds,
} from "@/lib/evidence-filters";
import { formatDisplayValue, formatRiskTone, formatSeverity, formatSeverityLabel, summarizeEvent } from "@/lib/format";
import { formatAbsoluteTime, formatRelativeTime } from "@/lib/time";
import { buildTracePath, hasValidTraceId, normalizeTraceId, shortTraceId } from "@/lib/observability";
import { useApiQuery } from "@/lib/query";
import { cn } from "@/lib/utils";
import { SeverityDistribution } from "@/components/inferra/charts";
import { RuntimeStatusCard } from "@/components/inferra/health";

const TABLE_GRID =
  "grid grid-cols-[6.5rem_5.5rem_minmax(8rem,0.8fr)_minmax(6.5rem,0.6fr)_9.5rem_minmax(14rem,1.6fr)] items-center gap-x-3";

export function EvidencePage({ mode }: { mode: Mode }) {
  const [searchParams, setSearchParams] = useSearchParams();
  // The URL is the source of truth for applied filters; `filters` is the draft
  // being edited before "Apply filters" writes it back.
  const applied = useMemo(() => filtersFromSearchParams(searchParams), [searchParams]);
  const [filters, setFilters] = useState<EvidenceFilters>(applied);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [selectedEventPreview, setSelectedEventPreview] = useState<EventRow | null>(null);

  // Keep the draft in sync when the URL changes externally (Back/Forward, shared links).
  useEffect(() => {
    setFilters(applied);
  }, [applied]);

  const appliedKey = useMemo(() => filtersToSearchParams(applied).toString(), [applied]);
  // Anchor relative time-range presets at apply/navigation time so the query
  // key stays stable between polls (only the lower bound is anchored, so live
  // tailing still surfaces new rows).
  const [anchorMs, setAnchorMs] = useState(() => Date.now());
  useEffect(() => {
    setAnchorMs(Date.now());
  }, [appliedKey]);

  const path = useMemo(() => {
    const bounds = resolveTimeBounds(applied, anchorMs);
    return apiLogsV2Path({
      service: applied.service.trim() || undefined,
      severity: applied.severity || undefined,
      source_type: applied.sourceType.trim() || undefined,
      q: applied.query.trim() || undefined,
      trace_id: normalizedTraceIdOrEmpty(applied.traceId),
      limit: parseEvidenceLimit(applied.limit),
      start: bounds.start,
      end: bounds.end,
      cursor_timestamp: applied.cursorTimestamp || undefined,
      cursor_event_id: applied.cursorEventId || undefined,
    });
  }, [applied, anchorMs]);

  // Live tail only applies while pinned to the newest page.
  const liveActive = applied.live && !applied.cursorTimestamp;
  const logs = useApiQuery<LogsV2Response>(path, {
    deps: [path],
    refetchInterval: liveActive ? 5_000 : false,
  });
  const selectedEvent = useApiQuery<EventDetailResponse>(
    selectedEventId ? `/api/events/${encodeURIComponent(selectedEventId)}` : null,
    { deps: [selectedEventId] },
  );
  const rows = logs.data?.items ?? [];
  const selectedDetails = selectedEvent.data?.event ?? selectedEventPreview;
  const anomalyService = applied.service.trim() || selectedDetails?.service_id || "";
  const anomaly = useApiQuery<AnomalyStatus>(
    anomalyService ? `/api/anomaly/${encodeURIComponent(anomalyService)}/status` : null,
    { deps: [anomalyService] },
  );
  const severityCounts = rows.reduce<Record<string, number>>((acc, event) => {
    const key = formatSeverity(event.severity);
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});
  const servicesSeen = new Set(rows.map((event) => event.service_id).filter(Boolean)).size;
  const traceLinked = rows.filter((event) => hasValidTraceId(event.trace_id)).length;
  const selectedTraceId = hasValidTraceId(selectedDetails?.trace_id) ? normalizeTraceId(selectedDetails?.trace_id) : "";

  useEffect(() => {
    if (!rows.length) {
      setSelectedEventId(null);
      setSelectedEventPreview(null);
      return;
    }
    if (selectedEventId && rows.some((event) => event.event_id === selectedEventId)) return;
    setSelectedEventPreview(rows[0]);
    setSelectedEventId(rows[0].event_id ?? null);
  }, [rows, selectedEventId]);

  /** Write a filter set to the URL. `push` records a history entry so Back works. */
  const commit = (next: EvidenceFilters, options?: { push?: boolean }) => {
    setSearchParams(filtersToSearchParams(next), { replace: !options?.push });
  };

  const applyFilters = () => {
    const next: EvidenceFilters = {
      ...filters,
      traceId: normalizedTraceIdOrEmpty(filters.traceId) ?? "",
      cursorTimestamp: "",
      cursorEventId: "",
    };
    commit(next, { push: true });
  };

  const clearFilters = () => {
    commit(emptyEvidenceFilters(), { push: true });
  };

  const toggleLive = () => {
    // Enabling live pins the newest page (drops any pagination cursor).
    commit({ ...applied, live: !applied.live, cursorTimestamp: "", cursorEventId: "" });
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Evidence"
        subtitle="Trace-aware normalized log explorer with server-side filters, keyset paging, and direct jumps into trace timelines."
        mode={mode}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <UpdatedIndicator updatedAt={logs.dataUpdatedAt} isFetching={logs.isFetching} />
            <Button
              variant={liveActive ? "default" : "outline"}
              size="sm"
              aria-pressed={liveActive}
              onClick={toggleLive}
              title={liveActive ? "Stop polling for new rows" : "Poll for new rows every 5 seconds"}
            >
              {liveActive ? <Pause className="size-4" /> : <RadioTower className="size-4" />}
              {liveActive ? "Live · 5s" : "Live"}
            </Button>
            <Button variant="outline" size="sm" onClick={clearFilters}>
              Clear filters
            </Button>
            <Button variant="outline" size="sm" onClick={() => void logs.reload({ silent: true })}>
              <RefreshCcw className={`size-4 ${logs.isRefreshing ? "animate-spin" : ""}`} />
              Refresh
            </Button>
          </div>
        }
      />

      <div className="dashboard-grid">
        <RuntimeStatusCard
          icon={RadioTower}
          label="Loaded rows"
          value={String(rows.length)}
          tone="info"
          detail={
            logs.isLoading && !logs.data
              ? "Loading retention policy…"
              : `Retention ${logs.data?.retention_hours ?? "—"}h · page size ${logs.data?.limit ?? parseEvidenceLimit(applied.limit)}`
          }
        />
        <RuntimeStatusCard
          icon={AlertTriangle}
          label="Errors"
          value={String((severityCounts.error ?? 0) + (severityCounts.critical ?? 0))}
          tone={(severityCounts.error ?? 0) + (severityCounts.critical ?? 0) ? "warning" : "success"}
          detail="Rows at error severity or above in the current page."
        />
        <RuntimeStatusCard icon={Search} label="Services seen" value={String(servicesSeen)} tone="info" detail="Unique services represented by the current filters." />
        <RuntimeStatusCard
          icon={Waypoints}
          label="Trace-linked"
          value={String(traceLinked)}
          tone={traceLinked ? "success" : "secondary"}
          detail={selectedTraceId ? `Selected trace ${shortTraceId(selectedTraceId)}` : "Rows carrying a W3C trace id."}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Filter className="size-4" />
            Filter logs
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">{applied.cursorTimestamp ? "Older page" : "Newest page"}</Badge>
            {liveActive ? <Badge variant="success">Live · polling every 5s</Badge> : null}
            {applied.traceId ? <Badge variant="info">Trace {shortTraceId(applied.traceId)}</Badge> : null}
            {applied.range !== "any" ? (
              <Badge variant="outline">
                {TIME_RANGE_PRESETS.find((preset) => preset.value === applied.range)?.label ?? applied.range}
              </Badge>
            ) : null}
            {logs.data?.next_cursor ? <Badge variant="outline">More rows available</Badge> : null}
          </div>

          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <Input
              aria-label="Filter logs by service id"
              placeholder="service id"
              value={filters.service}
              onChange={(event) => setFilters((current) => ({ ...current, service: event.target.value }))}
            />
            <Input
              aria-label="Filter logs by source type"
              placeholder="source type"
              value={filters.sourceType}
              onChange={(event) => setFilters((current) => ({ ...current, sourceType: event.target.value }))}
            />
            <Input
              aria-label="Filter logs by trace id"
              placeholder="trace id or traceparent"
              value={filters.traceId}
              onChange={(event) => setFilters((current) => ({ ...current, traceId: event.target.value }))}
            />
            <Select
              aria-label="Filter logs by severity"
              value={filters.severity}
              onChange={(event) => setFilters((current) => ({ ...current, severity: event.target.value }))}
            >
              <option value="">any severity</option>
              <option value="1">info+</option>
              <option value="2">warn+</option>
              <option value="3">error+</option>
              <option value="4">critical</option>
            </Select>
            <Input
              aria-label="Filter logs by text"
              placeholder="message / text search"
              value={filters.query}
              onChange={(event) => setFilters((current) => ({ ...current, query: event.target.value }))}
            />
            <Select
              aria-label="Filter logs time range"
              value={filters.range}
              onChange={(event) =>
                setFilters((current) => ({
                  ...current,
                  range: event.target.value as EvidenceFilters["range"],
                }))
              }
            >
              {TIME_RANGE_PRESETS.map((preset) => (
                <option key={preset.value} value={preset.value}>
                  {preset.label}
                </option>
              ))}
            </Select>
            <Input
              aria-label="Filter logs page size"
              type="number"
              min={1}
              max={2000}
              value={filters.limit}
              onChange={(event) => setFilters((current) => ({ ...current, limit: event.target.value }))}
            />
          </div>

          {filters.range === "custom" ? (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
              <Input
                aria-label="Filter logs start time"
                type="datetime-local"
                value={filters.start}
                onChange={(event) => setFilters((current) => ({ ...current, start: event.target.value }))}
              />
              <Input
                aria-label="Filter logs end time"
                type="datetime-local"
                value={filters.end}
                onChange={(event) => setFilters((current) => ({ ...current, end: event.target.value }))}
              />
            </div>
          ) : null}

          <div className="flex flex-wrap gap-2">
            <Button
              variant={applied.sourceType === "windows_service" ? "default" : "outline"}
              size="sm"
              onClick={() => {
                const next = {
                  ...filters,
                  sourceType: applied.sourceType === "windows_service" ? "" : "windows_service",
                  cursorTimestamp: "",
                  cursorEventId: "",
                };
                commit(next);
              }}
            >
              windows_service
            </Button>
            <Button
              variant={applied.severity === "3" ? "default" : "outline"}
              size="sm"
              onClick={() => {
                const next = {
                  ...filters,
                  severity: applied.severity === "3" ? "" : "3",
                  cursorTimestamp: "",
                  cursorEventId: "",
                };
                commit(next);
              }}
            >
              error+
            </Button>
            <Button onClick={applyFilters}>Apply filters</Button>
            {logs.data?.next_cursor ? (
              <Button
                variant="outline"
                onClick={() =>
                  commit(
                    {
                      ...applied,
                      cursorTimestamp: logs.data?.next_cursor?.cursor_timestamp ?? "",
                      cursorEventId: logs.data?.next_cursor?.cursor_event_id ?? "",
                    },
                    { push: true },
                  )
                }
              >
                Load older page
              </Button>
            ) : null}
            {applied.cursorTimestamp ? (
              <Button
                variant="outline"
                onClick={() => commit({ ...applied, cursorTimestamp: "", cursorEventId: "" }, { push: true })}
              >
                Back to newest
              </Button>
            ) : null}
          </div>

          {filters.traceId && !hasValidTraceId(filters.traceId) ? (
            <p className="text-xs text-muted-foreground">
              Trace input accepts either a 32-hex W3C trace id or a full `traceparent` header.
            </p>
          ) : null}
          {logs.data && !logs.data.log_fts_enabled && applied.query.trim() ? (
            <p className="text-xs text-muted-foreground">
              Text search on this host matches whole substrings, not ranked full-text results.
            </p>
          ) : null}
        </CardContent>
      </Card>

      {logs.isLoading && !logs.data ? <TableSkeleton rows={10} cols={6} /> : null}
      {logs.errorMessage && !logs.data ? <ErrorState description={logs.errorMessage} onRetry={() => void logs.reload()} /> : null}

      {logs.data ? (
        rows.length ? (
          <div className="grid gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(320px,0.9fr)]">
            <EvidenceTable
              rows={rows}
              selectedEventId={selectedEventId}
              onSelect={(event) => {
                setSelectedEventPreview(event);
                setSelectedEventId(event.event_id ?? null);
              }}
            />

            <div className="space-y-4">
              <Card>
                <CardHeader>
                  <CardTitle>Current severity mix</CardTitle>
                </CardHeader>
                <CardContent>
                  <SeverityDistribution counts={severityCounts} />
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>Selected event</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                  {selectedDetails ? (
                    <>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={formatRiskTone(formatSeverity(selectedDetails.severity))}>
                          {formatSeverityLabel(selectedDetails.severity)}
                        </Badge>
                        <span className="text-muted-foreground" title={formatAbsoluteTime(selectedDetails.timestamp)}>
                          {formatRelativeTime(selectedDetails.timestamp)}
                        </span>
                        {selectedDetails.service_id ? <Badge variant="outline">{selectedDetails.service_id}</Badge> : null}
                        {selectedTraceId ? <Badge variant="info">{shortTraceId(selectedTraceId)}</Badge> : null}
                      </div>
                      <p className="font-medium">{summarizeEvent(selectedDetails)}</p>
                      <div className="flex flex-wrap gap-2">
                        {selectedTraceId ? (
                          <Button variant="outline" size="sm" asChild>
                            <Link to={buildTracePath(selectedTraceId, { from: "evidence" })}>
                              <Waypoints className="size-4" />
                              Open trace
                            </Link>
                          </Button>
                        ) : null}
                        {selectedDetails.service_id ? (
                          <Button variant="outline" size="sm" asChild>
                            <Link to={`/systems/${encodeURIComponent(selectedDetails.service_id)}`}>Open service</Link>
                          </Button>
                        ) : null}
                      </div>
                      {selectedDetails.tags?.length ? (
                        <div className="flex flex-wrap gap-2">
                          {selectedDetails.tags.map((tag) => (
                            <Badge key={tag} variant="outline">
                              {tag}
                            </Badge>
                          ))}
                        </div>
                      ) : null}
                      <JsonInspector data={selectedDetails} title="Event payload" />
                    </>
                  ) : (
                    <p className="text-muted-foreground">Select an event row to inspect the full payload.</p>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>Service anomaly status</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                  {anomaly.data ? (
                    <>
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant={formatRiskTone(anomaly.data.status)}>{formatDisplayValue(anomaly.data.status)}</Badge>
                        <span className="text-muted-foreground">{anomaly.data.service_id}</span>
                      </div>
                      <p className="text-muted-foreground">
                        {anomaly.data.error_count} errors across {anomaly.data.event_count} events in the last {anomaly.data.window_hours}h.
                      </p>
                    </>
                  ) : anomaly.errorMessage ? (
                    <p className="text-destructive">{anomaly.errorMessage}</p>
                  ) : (
                    <p className="text-muted-foreground">Filter to a service or select an event to inspect anomaly status.</p>
                  )}
                </CardContent>
              </Card>
            </div>
          </div>
        ) : (
          <EmptyState
            title="No matching events"
            description="Try widening the filters, clearing the trace id, or returning to the newest page."
          />
        )
      ) : null}
    </div>
  );
}

/**
 * Virtualized evidence table: page sizes can reach 2000 rows, so only the
 * visible window is rendered. Header stays sticky inside the scroll container.
 */
function EvidenceTable({
  rows,
  selectedEventId,
  onSelect,
}: {
  rows: EventRow[];
  selectedEventId: string | null;
  onSelect: (event: EventRow) => void;
}) {
  const parentRef = useRef<HTMLDivElement | null>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 44,
    overscan: 12,
  });

  return (
    <div className="surface flex max-h-[640px] flex-col overflow-hidden">
      <div ref={parentRef} className="min-h-0 flex-1 overflow-auto">
        <div className="min-w-[860px]">
          <div
            className={cn(
              TABLE_GRID,
              "sticky top-0 z-10 border-b border-border bg-panel-inset px-3 py-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground",
            )}
          >
            <span>Timestamp</span>
            <span>Severity</span>
            <span>Service</span>
            <span>Source</span>
            <span>Trace</span>
            <span>Message</span>
          </div>
          <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const event = rows[virtualRow.index];
              if (!event) return null;
              const selected = Boolean(event.event_id && event.event_id === selectedEventId);
              return (
                // Row is a div (not a button) because the trace cell nests a Link.
                <div
                  key={virtualRow.key}
                  role="button"
                  tabIndex={0}
                  aria-pressed={selected}
                  data-index={virtualRow.index}
                  onClick={() => onSelect(event)}
                  onKeyDown={(keyEvent) => {
                    if (keyEvent.key === "Enter" || keyEvent.key === " ") {
                      keyEvent.preventDefault();
                      onSelect(event);
                    }
                  }}
                  className={cn(
                    TABLE_GRID,
                    "absolute left-0 top-0 w-full cursor-pointer border-b border-border px-3 text-left text-sm transition-colors",
                    selected ? "bg-panel-inset" : "hover:bg-secondary/50",
                  )}
                  style={{ height: `${virtualRow.size}px`, transform: `translateY(${virtualRow.start}px)` }}
                >
                  <span
                    className="truncate font-data text-xs text-muted-foreground"
                    title={formatAbsoluteTime(event.timestamp)}
                  >
                    {formatRelativeTime(event.timestamp)}
                  </span>
                  <span>
                    <Badge variant={formatRiskTone(formatSeverity(event.severity))}>{formatSeverityLabel(event.severity)}</Badge>
                  </span>
                  <span className="truncate" title={event.service_id ?? "unknown"}>
                    {event.service_id ?? "unknown"}
                  </span>
                  <span className="truncate text-muted-foreground" title={event.source_ref?.source_type ?? "unknown"}>
                    {formatDisplayValue(event.source_ref?.source_type ?? "unknown")}
                  </span>
                  <span>
                    {hasValidTraceId(event.trace_id) ? (
                      <Link
                        to={buildTracePath(event.trace_id ?? "", { from: "evidence" })}
                        onClick={(traceEvent) => traceEvent.stopPropagation()}
                        className="inline-flex items-center gap-1 font-data text-xs text-accent no-underline hover:underline"
                      >
                        <Waypoints className="size-3.5" />
                        {shortTraceId(event.trace_id)}
                      </Link>
                    ) : (
                      <span className="text-muted-foreground">-</span>
                    )}
                  </span>
                  <span className="truncate" title={summarizeEvent(event)}>
                    {summarizeEvent(event)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="border-t border-border px-3 py-1.5 text-right font-data text-[11px] text-muted-foreground">
        {rows.length} rows
      </div>
    </div>
  );
}
