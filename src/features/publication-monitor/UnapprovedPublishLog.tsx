import {
  useComputed,
  useModel,
  useSignal,
  useSignalEffect,
  type ReadonlySignal,
} from "@preact/signals";
import { Show } from "@preact/signals/utils";
import { useId } from "preact/hooks";
import { Alert } from "../../components/Alert";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { EmptyLine, LoadingLine } from "../../components/Typography";
import { packageReleasesPath } from "../../lib/package-releases-path";
import {
  PublicationAlertLogModel,
  type PublicationAlertLogEntry,
} from "../../models/publication-alert-log";
import { alertLogMetaLine, observationLabel, resolutionLabels, resolutionTone } from "./copy";

/**
 * Every release of a watched package that npm published without this
 * organization's approval, across packages and watch windows. `refreshKey`
 * changes whenever the watch list reloads (a check, an acknowledgment, a
 * stop), so the log follows what the rows above just did. Alerts of packages
 * no longer watched stay in the ledger but are collapsed behind a toggle, so
 * stopping a watch started by mistake clears it from view without erasing it.
 */
export function UnapprovedPublishLog({ refreshKey }: { refreshKey: ReadonlySignal<unknown> }) {
  const log = useModel(PublicationAlertLogModel);
  const showUnwatched = useSignal(false);
  const unwatchedListId = useId();
  useSignalEffect(() => {
    if (refreshKey.value === undefined) return;
    void log.refresh();
  });

  // The card's description already says what an unapproved publish is, so an
  // empty log is one line: the heading and its state.
  const emptyLine = useComputed(() => {
    if (!log.loaded.value || log.error.value || log.watchedAlerts.value.length > 0) return null;
    return log.unwatchedAlerts.value.length > 0 ? "None for watched packages." : "None so far.";
  });
  const unwatchedCount = useComputed(() => log.unwatchedAlerts.value.length);
  const toggleLabel = useComputed(
    () =>
      `${showUnwatched.value ? "Hide" : "Show"} ${unwatchedCount.value} from packages no longer watched`,
  );
  const listed = useComputed(() =>
    showUnwatched.value ? log.alerts.value.length : log.watchedAlerts.value.length,
  );
  return (
    <div class="border-t border-border px-5 py-3.5 flex flex-col gap-3">
      <div class="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <h3 class="m-0 text-[13px] font-medium text-ink">Unapproved publishes</h3>
        <Show when={emptyLine}>{(line) => <EmptyLine>{line}</EmptyLine>}</Show>
        <Show when={() => !log.loaded.value}>
          <LoadingLine size="inline">Loading</LoadingLine>
        </Show>
      </div>
      <Show when={() => listed.value > 0}>
        <p class="m-0 text-[13px] text-ink-muted">
          Review one from its package’s release list to decide it after the fact.
        </p>
      </Show>
      <Show when={log.error}>{(message) => <Alert tone="critical">{message}</Alert>}</Show>
      <AlertLogList entries={log.watchedAlerts.value} />
      <Show when={() => unwatchedCount.value > 0}>
        <div class="flex flex-col gap-2">
          <Button
            variant="ghost"
            size="sm"
            class="self-start -ml-2.5"
            aria-expanded={showUnwatched}
            aria-controls={unwatchedListId}
            onClick={() => {
              showUnwatched.value = !showUnwatched.value;
            }}
          >
            {toggleLabel}
          </Button>
          <Show when={showUnwatched}>
            <AlertLogList id={unwatchedListId} entries={log.unwatchedAlerts.value} />
          </Show>
        </div>
      </Show>
      <Show when={log.more}>
        <p class="m-0 text-[13px] text-ink-muted">
          Showing the latest {log.alerts.value.length}; older entries are kept but not listed here.
        </p>
      </Show>
    </div>
  );
}

function AlertLogList({ id, entries }: { id?: string; entries: PublicationAlertLogEntry[] }) {
  return (
    <ul id={id} class="list-none m-0 p-0 flex flex-col gap-2 empty:hidden">
      {entries.map((entry) => (
        <li
          key={`${entry.packageName}@${entry.version}`}
          class="flex flex-wrap items-center gap-x-3 gap-y-1"
        >
          <a
            href={packageReleasesPath(entry.packageName, "npm")}
            class="min-w-0 break-all font-mono text-[13px] font-medium text-ink"
          >
            {entry.packageName}@{entry.version}
          </a>
          <Badge tone="critical">{observationLabel(entry)}</Badge>
          {entry.resolution ? (
            <Badge tone={resolutionTone(entry)}>{resolutionLabels[entry.resolution]}</Badge>
          ) : null}
          <span class="font-mono text-[11px] text-ink-subtle">{alertLogMetaLine(entry)}</span>
        </li>
      ))}
    </ul>
  );
}
