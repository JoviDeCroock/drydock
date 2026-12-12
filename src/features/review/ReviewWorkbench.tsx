import type { ComponentChildren } from "preact";
import { Show } from "@preact/signals/utils";
import { useId, useRef } from "preact/hooks";
import { useComputed, useSignal, type ReadonlySignal, type Signal } from "@preact/signals";
import type { DiffEntry } from "../../../server/lib/review";
import { cn } from "../../components/cn";
import { Button } from "../../components/Button";
import { Card } from "../../components/Card";
import { FileTree } from "../../components/FileTree";
import { Input } from "../../components/Input";
import { IndeterminateBar } from "../../components/Loading";
import { EmptyLine, SectionLabel } from "../../components/Typography";
import { filterDiffEntries, type FindingCount } from "./diff-entries";

/**
 * Stands in for the tree while its entries are not the comparison on screen.
 * Only the state: the surface names the version, the reason, and the retry
 * once, beside its version picker.
 */
export type TreeNotice = "loading" | "unavailable";

/**
 * The release tree and the file diff, side by side — the pair every review
 * surface leads with (docs/design.md: the diff is the headline).
 *
 * Filter state arrives as signals and is read here rather than in the page
 * body, so typing in the filter box re-renders the tree alone. On the scan
 * detail the page body also renders the per-finding risk index, where a
 * keystroke-rate rerender costs seconds of main thread.
 */
export function ReviewWorkbench({
  entries,
  fileFilter,
  changedFilesOnly,
  selectedPath,
  findingCounts,
  treeNotice,
  onSelect,
  children,
  diffAside,
  id,
}: {
  id?: string;
  entries: ReadonlySignal<DiffEntry[]>;
  fileFilter: Signal<string>;
  changedFilesOnly: Signal<boolean>;
  selectedPath: ReadonlySignal<string | null>;
  findingCounts: ReadonlySignal<Map<string, FindingCount>>;
  // Replaces the tree (and its count) when the surface has no entries for the
  // comparison it shows yet, rather than rendering an empty or stale tree.
  treeNotice?: ReadonlySignal<TreeNotice | null>;
  onSelect: (path: string) => void;
  // The diff panel for the selected file. Owned by the surface, because what a
  // "previous side" is differs: the scan detail refetches it through the org's
  // npm credentials, and a public report has none to spend.
  children: ComponentChildren;
  // A standing caveat about every diff this surface can show, said once on the
  // panel label instead of above each file. Omitted, the label keeps its plain
  // trailing rule.
  diffAside?: ComponentChildren;
}) {
  const treeId = useId();
  const treeToggle = useRef<HTMLButtonElement>(null);
  const expanded = useSignal(false);
  const treeClass = useComputed(() =>
    cn("flex-col gap-3 px-5 pt-3 pb-5 min-h-0", expanded.value ? "flex" : "hidden lg:flex"),
  );
  const visibleEntries = useComputed(() =>
    filterDiffEntries(entries.value, fileFilter.value, changedFilesOnly.value),
  );
  const notice = treeNotice?.value ?? null;

  // Keep the tree mounted so closing it on a phone preserves the filter,
  // folder expansion and scroll position across file selections.
  const selectFile = (path: string) => {
    onSelect(path);
    if (expanded.peek() && treeToggle.current?.getClientRects().length) {
      expanded.value = false;
      treeToggle.current.focus();
    }
  };
  return (
    <section
      id={id}
      tabIndex={id ? -1 : undefined}
      class="grid grid-cols-1 lg:grid-cols-[300px_minmax(0,1fr)] gap-4"
    >
      <Card
        as="aside"
        padding="none"
        class="flex flex-col max-h-[360px] lg:max-h-[720px] overflow-hidden"
      >
        <div class="flex items-center justify-between gap-2 px-4 py-1 lg:px-5 lg:pt-5 lg:pb-0">
          <SectionLabel as="h2" class="flex-1">
            Release tree
          </SectionLabel>
          <Button
            ref={treeToggle}
            size="sm"
            variant="ghost"
            class="lg:hidden"
            aria-expanded={expanded}
            aria-controls={treeId}
            onClick={() => (expanded.value = !expanded.peek())}
          >
            <Show when={expanded} fallback="Browse files">
              Hide files
            </Show>
          </Button>
        </div>
        <div id={treeId} class={treeClass}>
          <Input
            type="search"
            value={fileFilter.value}
            placeholder="Filter files"
            aria-label="Filter files"
            onInput={(e) => (fileFilter.value = (e.target as HTMLInputElement).value)}
            autoComplete="off"
            spellcheck={false}
          />
          <div class="flex flex-wrap items-center justify-between gap-2">
            <label class="flex items-center gap-2 text-[13px] text-ink-muted">
              <input
                type="checkbox"
                checked={changedFilesOnly.value}
                onChange={(e) => (changedFilesOnly.value = (e.target as HTMLInputElement).checked)}
              />
              Changed files only
            </label>
            {notice ? null : (
              <span class="font-mono text-[11px] text-ink-subtle">
                {visibleEntries.value.length} / {entries.value.length}
              </span>
            )}
          </div>
          <div class="flex flex-col overflow-y-auto flex-1 min-h-0 border-t border-border pt-2">
            {notice === "loading" ? (
              <IndeterminateBar class="my-1" />
            ) : notice === "unavailable" ? (
              <EmptyLine class="my-1">No files to list.</EmptyLine>
            ) : (
              <FileTree
                entries={visibleEntries.value}
                selectedPath={selectedPath.value}
                onSelect={selectFile}
                findingCounts={findingCounts.value}
              />
            )}
          </div>
        </div>
      </Card>

      <Card padding="compact" class="flex flex-col gap-3 min-w-0">
        <SectionLabel as="h2" aside={diffAside}>
          File diff
        </SectionLabel>
        {children}
      </Card>
    </section>
  );
}
