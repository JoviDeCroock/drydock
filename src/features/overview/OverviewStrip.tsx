/**
 * The dashboard overview strip: queue counts above Recent reviews.
 *
 * Every npm-status figure comes from the persisted registry status, and an
 * unknown status is counted only as "not settled" — it is never shown as a
 * verdict. The strip is absent for an organization with no scans, and a
 * refresh keeps the previous figures on screen so the layout never jumps.
 *
 * Each filterable count is a plain link to the dashboard with the matching `?filter=`;
 * the list's filter is two-way bound to that query parameter, so following
 * the link applies the filter without a second code path.
 */
import { useComputed, type ReadonlySignal } from "@preact/signals";
import { Show } from "@preact/signals/utils";
import { cn } from "../../components/cn";
import { useNow } from "../../lib/use-now";
import { LoadingLine, Muted } from "../../components/Typography";
import type { ScanOverview } from "../../models/scan-overview";
import { overviewTileHref, overviewTiles, type OverviewTile } from "./tiles";

export function OverviewStrip({
  overview,
  loaded,
  error,
}: {
  overview: ReadonlySignal<ScanOverview | null>;
  loaded: ReadonlySignal<boolean>;
  error: ReadonlySignal<string | null>;
}) {
  const now = useNow(60_000);

  const tiles = useComputed<OverviewTile[] | null>(() => {
    const data = overview.value;
    const at = now.value;
    if (!data || data.totalScans === 0) return null;
    return overviewTiles(data, at);
  });
  const pending = useComputed(() => !loaded.value && overview.value === null);
  const failed = useComputed(() => (overview.value === null ? error.value : null));

  return (
    <>
      <Show when={pending}>{() => <LoadingLine size="inline">Loading overview</LoadingLine>}</Show>
      <Show when={failed}>
        {(message) => (
          <Muted class="text-[12px] font-mono m-0">Overview could not load. {message}</Muted>
        )}
      </Show>
      <Show when={tiles}>
        {([waiting, ...activity]) => (
          <section
            aria-label="Review overview"
            class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2"
          >
            <OverviewCount tile={waiting} />
            {activity.map((tile) =>
              tile.value !== "0" ? <OverviewCount key={tile.id} tile={tile} /> : null,
            )}
          </section>
        )}
      </Show>
    </>
  );
}

function OverviewCount({ tile }: { tile: OverviewTile }) {
  const count = (
    <>
      <span
        class={cn(
          "font-semibold tabular-nums",
          tile.id === "waiting" ? "text-[24px] leading-tight" : "text-[17px]",
          tile.tone === "danger" && "text-danger-text",
        )}
      >
        {tile.value}
      </span>
      <span class={tile.id === "waiting" ? "text-[17px] font-semibold" : "font-medium"}>
        {tile.id === "waiting" ? "waiting on you" : tile.label}
      </span>
      {tile.detail ? <span class="text-ink-muted">· {tile.detail}</span> : null}
    </>
  );
  const layout = "inline-flex flex-wrap items-baseline gap-x-2 py-1 text-[13px] text-ink";
  // Registry validation has no dedicated decision filter. Linking this count
  // to the entire undecided list would imply the two sets were identical.
  if (tile.id === "validating") return <span class={layout}>{count}</span>;
  return (
    <a
      href={overviewTileHref(tile.filter)}
      data-overview-tile={tile.id}
      class={cn(layout, "hover:text-accent underline-offset-4 hover:underline")}
    >
      {count}
    </a>
  );
}
