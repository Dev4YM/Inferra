import { useEffect, useState } from "react";

import { formatAbsoluteTime, formatRelativeTime } from "@/lib/time";
import { cn } from "@/lib/utils";

/**
 * Subtle "updated Xs ago" freshness indicator for page headers, fed by
 * react-query's `dataUpdatedAt`. Re-renders every few seconds so the label
 * stays honest between refetches.
 */
export function UpdatedIndicator({
  updatedAt,
  isFetching = false,
  className,
}: {
  /** Epoch ms of the last successful fetch; falsy hides the indicator. */
  updatedAt?: number | null;
  isFetching?: boolean;
  className?: string;
}) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(id);
  }, []);

  if (!updatedAt) return null;

  return (
    <span
      className={cn("inline-flex items-center gap-1.5 font-data text-xs text-muted-foreground", className)}
      title={`Last updated ${formatAbsoluteTime(updatedAt)}`}
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full",
          isFetching ? "animate-pulse bg-accent" : "bg-success",
        )}
      />
      {isFetching ? "updating…" : `updated ${formatRelativeTime(updatedAt, now)}`}
    </span>
  );
}
