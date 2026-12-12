import { type SeverityCounts, type SeverityKey } from "../lib/findings";
import { cn } from "./cn";

const ORDER: SeverityKey[] = ["critical", "high", "medium", "low", "info", "ok"];

const swatchClass: Record<SeverityKey, string> = {
  critical: "bg-danger",
  high: "bg-danger opacity-[0.78]",
  medium: "bg-warn",
  low: "bg-info",
  info: "bg-info opacity-50",
  ok: "bg-ok",
};

export function SeverityBar({
  counts,
  label = "findings by severity",
  emptyLabel = "no findings",
  class: className,
}: {
  counts: SeverityCounts;
  label?: string;
  emptyLabel?: string;
  class?: string;
}) {
  const total = ORDER.reduce((sum, key) => sum + (counts[key] ?? 0), 0);

  if (total === 0) {
    return (
      <div class={cn("flex flex-col gap-3", className)}>
        <div class="flex flex-wrap items-center gap-3">
          {/* 11px: this names the chart the user reads — the 10px allowance
              covers only the legend below. */}
          <span class="font-mono text-[11px] uppercase tracking-[0.1em] text-ink-subtle">
            {label}
          </span>
          <span class="font-mono text-[11px] text-ink-subtle">{emptyLabel}</span>
        </div>
        <div class="h-2 rounded bg-surface-2" aria-hidden />
      </div>
    );
  }

  const segments = ORDER.flatMap((key) => {
    const count = counts[key] ?? 0;
    return count > 0 ? [{ key, count, swatchClass: swatchClass[key] }] : [];
  });

  return (
    <div class={cn("flex flex-col gap-3", className)}>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <span class="font-mono text-[11px] uppercase tracking-[0.1em] text-ink-subtle">
          {label}
        </span>
        <span class="font-mono text-[11px] text-ink-subtle">{total} total</span>
      </div>
      {/* The document CSP blocks prerendered style attributes. Set a single
          CSSOM property on mount and let flex distribute the counts. */}
      <div
        class="h-2 w-full rounded overflow-hidden bg-surface-2 flex"
        role="img"
        aria-label={`${total} findings: ${segments.map((s) => `${s.count} ${s.key}`).join(", ")}`}
      >
        {segments.map((segment) => (
          <span
            key={segment.key}
            ref={(element) => {
              if (element) element.style.flexGrow = String(segment.count);
            }}
            class={cn("h-full basis-0", segment.swatchClass)}
            aria-hidden
          />
        ))}
      </div>
      <ul class="list-none p-0 m-0 flex flex-wrap gap-x-4 gap-y-1.5">
        {segments.map((segment) => (
          <li
            key={segment.key}
            class="font-mono text-[10px] uppercase tracking-[0.1em] text-ink-subtle flex items-center gap-1.5"
          >
            <span class={cn("inline-block w-2 h-2 shrink-0", segment.swatchClass)} aria-hidden />
            <span>
              {segment.key} · {segment.count}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
