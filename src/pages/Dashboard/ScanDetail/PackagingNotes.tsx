import type { ReleaseCheck, ReleaseChecks } from "../../../../server/lib/release-checks";
import { SectionLabel } from "../../../components/Typography";

const PATH_ACTION =
  "p-0 border-0 bg-transparent font-mono text-[12px] text-accent hover:underline cursor-pointer text-left break-all";

/**
 * Packaging notes sit above the diff, beside the decision they inform: a
 * declared type file that is not in the tarball is something to fix before
 * approving. They are advisory and carry no risk, so there is no badge or
 * severity colour. A clean release renders nothing; a reassurance line would
 * only compete with the decision.
 */
export function PackagingNotes({
  releaseChecks,
  diffPaths,
  onInspect,
}: {
  releaseChecks: ReleaseChecks;
  diffPaths: ReadonlySet<string>;
  onInspect: (path: string) => void;
}) {
  if (!releaseChecks.checks.length) return null;
  const aside = releaseChecks.baselineCompared ? null : "no previous version to compare";
  return (
    <section class="flex flex-col gap-2 min-w-0" aria-label="Packaging notes">
      <SectionLabel as="h3" aside={aside}>
        Packaging
      </SectionLabel>
      <ul class="list-none p-0 m-0 flex flex-col gap-1.5">
        {releaseChecks.checks.map((check, index) => (
          <li key={`${check.id}:${check.path}:${index}`} class="flex flex-col gap-0.5 text-[13px]">
            <PackagingPath check={check} diffPaths={diffPaths} onInspect={onInspect} />
            <span class="text-ink-muted min-w-0 break-words">{check.detail}</span>
          </li>
        ))}
      </ul>
      {releaseChecks.omitted ? (
        <p class="m-0 text-[12px] text-ink-subtle">
          {releaseChecks.omitted} more {releaseChecks.omitted === 1 ? "note was" : "notes were"} not
          recorded.
        </p>
      ) : null}
    </section>
  );
}

function PackagingPath({
  check,
  diffPaths,
  onInspect,
}: {
  check: ReleaseCheck;
  diffPaths: ReadonlySet<string>;
  onInspect: (path: string) => void;
}) {
  // Only a path the diff can open is a link; a missing file or a directory is
  // plain text.
  if (diffPaths.has(check.path)) {
    return (
      <button type="button" class={PATH_ACTION} onClick={() => onInspect(check.path)}>
        {check.path}
      </button>
    );
  }
  return <code class="font-mono text-[12px] text-ink break-all">{check.path}</code>;
}
