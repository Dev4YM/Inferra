import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Search } from "lucide-react";

import { cn } from "@/lib/utils";

export type PaletteCommand = {
  id: string;
  label: string;
  /** Right-aligned hint such as a route path or "Action". */
  hint?: string;
  /** Extra text matched by the filter but not displayed. */
  keywords?: string;
  group?: string;
  run: () => void;
};

/** True when `needle` appears in `haystack` as an in-order character subsequence. */
function fuzzyMatches(haystack: string, needle: string): boolean {
  let index = 0;
  for (const char of haystack) {
    if (char === needle[index]) index += 1;
    if (index >= needle.length) return true;
  }
  return needle.length === 0;
}

/**
 * Filter + rank commands: exact substring matches on the label first, then
 * substring matches on keywords, then loose subsequence ("fuzzy-ish") matches.
 */
export function filterCommands(commands: PaletteCommand[], query: string): PaletteCommand[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return commands;
  const scored = commands
    .map((command) => {
      const label = command.label.toLowerCase();
      const keywords = `${command.keywords ?? ""} ${command.hint ?? ""}`.toLowerCase();
      let score: number | null = null;
      if (label.startsWith(needle)) score = 0;
      else if (label.includes(needle)) score = 1;
      else if (keywords.includes(needle)) score = 2;
      else if (fuzzyMatches(label, needle)) score = 3;
      return score === null ? null : { command, score };
    })
    .filter((entry): entry is { command: PaletteCommand; score: number } => entry !== null);
  scored.sort((a, b) => a.score - b.score);
  return scored.map((entry) => entry.command);
}

export function CommandPalette({
  open,
  onClose,
  commands,
}: {
  open: boolean;
  onClose: () => void;
  commands: PaletteCommand[];
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const filtered = useMemo(() => filterCommands(commands, query), [commands, query]);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActiveIndex(0);
    // Focus after the portal renders.
    const id = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(id);
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const active = listRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    // Optional call: jsdom does not implement scrollIntoView.
    active?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, open]);

  if (!open || typeof document === "undefined") return null;

  const runCommand = (command: PaletteCommand | undefined) => {
    if (!command) return;
    onClose();
    command.run();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => Math.min(index + 1, Math.max(0, filtered.length - 1)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => Math.max(index - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      runCommand(filtered[activeIndex]);
    } else if (event.key === "Tab") {
      // Keep focus trapped on the input: the palette is a single-field dialog.
      event.preventDefault();
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-start justify-center px-4 pt-[12vh]">
      <button
        type="button"
        aria-label="Close command palette"
        tabIndex={-1}
        className="absolute inset-0 bg-black/60"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="relative w-full max-w-lg overflow-hidden rounded-md border border-border bg-popover shadow-2xl"
      >
        <div className="flex items-center gap-2.5 border-b border-border px-3.5 py-3">
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            role="combobox"
            aria-expanded="true"
            aria-controls="command-palette-list"
            aria-activedescendant={filtered[activeIndex] ? `palette-option-${filtered[activeIndex].id}` : undefined}
            aria-label="Search commands"
            className="w-full bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
            placeholder="Go to page, toggle theme, refresh…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <kbd className="rounded-sm border border-border bg-panel-inset px-1.5 py-0.5 font-data text-[10px] text-muted-foreground">
            esc
          </kbd>
        </div>
        <div ref={listRef} id="command-palette-list" role="listbox" className="max-h-[50vh] overflow-y-auto p-1.5">
          {filtered.length ? (
            filtered.map((command, index) => {
              const showGroup = command.group && command.group !== filtered[index - 1]?.group;
              return (
                <div key={command.id}>
                  {showGroup ? (
                    <p className="px-2.5 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
                      {command.group}
                    </p>
                  ) : null}
                  <button
                    id={`palette-option-${command.id}`}
                    type="button"
                    role="option"
                    aria-selected={index === activeIndex}
                    data-active={index === activeIndex ? "true" : undefined}
                    className={cn(
                      "flex w-full items-center justify-between gap-3 rounded-sm px-2.5 py-2 text-left text-sm transition-colors",
                      index === activeIndex
                        ? "bg-panel-inset text-foreground"
                        : "text-muted-foreground hover:bg-panel-inset/60 hover:text-foreground",
                    )}
                    onMouseMove={() => setActiveIndex(index)}
                    onClick={() => runCommand(command)}
                  >
                    <span className="truncate">{command.label}</span>
                    {command.hint ? (
                      <span className="shrink-0 font-data text-[11px] text-muted-foreground">{command.hint}</span>
                    ) : null}
                  </button>
                </div>
              );
            })
          ) : (
            <p className="px-2.5 py-6 text-center text-sm text-muted-foreground">No matching commands.</p>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
