/** Time formatting helpers shared by tables, headers, and the freshness indicator. */

type TimeInput = string | number | Date | null | undefined;

function toDate(value: TimeInput): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Compact relative time such as "just now", "42s ago", "5m ago", "3h ago", "2d ago".
 * Future timestamps render as "in 42s" and invalid input renders as "unknown".
 */
export function formatRelativeTime(value: TimeInput, nowMs: number = Date.now()): string {
  const date = toDate(value);
  if (!date) return "unknown";

  const deltaMs = nowMs - date.getTime();
  const future = deltaMs < 0;
  const seconds = Math.floor(Math.abs(deltaMs) / 1000);

  if (!future && seconds < 5) return "just now";

  let magnitude: string;
  if (seconds < 60) magnitude = `${seconds}s`;
  else if (seconds < 3600) magnitude = `${Math.floor(seconds / 60)}m`;
  else if (seconds < 86_400) magnitude = `${Math.floor(seconds / 3600)}h`;
  else if (seconds < 86_400 * 30) magnitude = `${Math.floor(seconds / 86_400)}d`;
  else return formatAbsoluteTime(date);

  return future ? `in ${magnitude}` : `${magnitude} ago`;
}

/** Full locale timestamp for tooltips and detail views; invalid input renders as "unknown". */
export function formatAbsoluteTime(value: TimeInput): string {
  const date = toDate(value);
  if (!date) return "unknown";
  return date.toLocaleString();
}
