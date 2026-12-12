import {
  useComputed,
  useModel,
  useSignal,
  useSignalEffect,
  type ReadonlySignal,
} from "@preact/signals";
import { Show } from "@preact/signals/utils";
import { useId, useRef } from "preact/hooks";
import { PUBLICATION_WATCH_LIMIT } from "../../../server/db/publication-watch-limit";
import { useLocation } from "preact-iso";
import { isValidNpmPackageName } from "../../../server/lib/ecosystems/npm/registry";
import { Alert } from "../../components/Alert";
import { Badge } from "../../components/Badge";
import { Button, LoadMoreButton } from "../../components/Button";
import { Card } from "../../components/Card";
import { Input } from "../../components/Input";
import { Menu, MenuItem } from "../../components/Menu";
import { LoadingLine, SectionLabel } from "../../components/Typography";
import { pluralize } from "../../lib/format";
import { packageReleasesPath } from "../../lib/package-releases-path";
import { PackageManagementDialog } from "../package-claims/PackageManagement";
import { type AutoEnrollmentInfo, PublicationWatchesModel } from "../../models/publication-watches";
import { watchMetaLine, watchProblemMessage } from "./copy";
import { CoverageGap } from "./CoverageGap";
import { ObservationList } from "./ObservationList";
import { StopWatchingDialog } from "./StopWatchingDialog";
import { UnapprovedPublishLog } from "./UnapprovedPublishLog";

// Same header/row anatomy as the dashboard's Recent reviews card, so the two
// lists read as one surface rather than a second feature bolted underneath.
export function PublicationMonitor({
  reviews,
  canStop,
  personalWorkspace,
}: {
  reviews: ReadonlySignal<unknown>;
  /** Stopping deletes alert history, so only integration managers may. */
  canStop: boolean;
  personalWorkspace: ReadonlySignal<boolean>;
}) {
  const model = useModel(PublicationWatchesModel);
  const location = useLocation();
  const lastReviews = useSignal(reviews.peek());
  // Bumped whenever the reviews list changes: a post-release decision is a
  // review decision, and a decline leaves every watch field below unchanged.
  const reviewsChanged = useSignal(0);
  useSignalEffect(() => {
    const next = reviews.value;
    if (next === lastReviews.peek()) return;
    lastReviews.value = next;
    reviewsChanged.value = reviewsChanged.peek() + 1;
    void model.refresh();
  });
  // A pending personal claim needs its Keep or Move choice before a watch.
  const managing = useSignal<{ packageName: string; typed: boolean } | null>(null);
  const nameError = useSignal<string | null>(null);
  const nameInvalid = useComputed(() => nameError.value !== null);
  const nameErrorId = useId();
  // Only the row whose check is in flight relabels its button; the model's
  // single `busy` flag disables everything else.
  const checkingId = useSignal<string | null>(null);
  const stopTarget = useSignal<{ id: string; packageName: string } | null>(null);
  const stopPackageName = useComputed(() => stopTarget.value?.packageName ?? null);
  // A check, an acknowledgment, an enrollment, a stop or a post-release
  // decision may have changed the ledger, and each changes one of these. A
  // string, so expanding a row (which replaces the list with equal watches)
  // does not reload the log.
  const logRefreshKey = useComputed(() =>
    model.loaded.value
      ? `${reviewsChanged.value}|${model.watches.value
          .map((watch) => `${watch.id}:${watch.lastCheckedAt}:${watch.unresolvedAlertCount}`)
          .join(",")}`
      : undefined,
  );
  const confirmStop = async () => {
    const target = stopTarget.peek();
    if (!target) return;
    await model.remove(target.id);
    stopTarget.value = null;
  };

  const formRef = useRef<HTMLFormElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const shownWatchCount = useComputed(() => model.visibleWatches.value.length);
  const watchCount = useComputed(() => model.watches.value.length);

  async function startWatching(packageName: string, typed: boolean) {
    const outcome = await model.enroll(typed ? undefined : packageName, {
      confirmPersonalOrganization: personalWorkspace.peek(),
    });
    if (outcome === "management_required") managing.value = { packageName, typed };
  }

  // After Keep, the dialog unmounts and the suggestion that opened it may be
  // gone, so the watch follows the choice and focus lands on its row.
  async function watchAfterKeep(packageName: string, typed: boolean) {
    const outcome = await model.enroll(typed ? undefined : packageName, {
      confirmPersonalOrganization: personalWorkspace.peek(),
      wait: true,
    });
    // Keeping enrolls the watch on its own, so list it even if this failed.
    if (outcome !== "watched") void model.refresh();
    setTimeout(() => {
      const row = [
        ...(listRef.current?.querySelectorAll<HTMLElement>("[data-watch-package]") ?? []),
      ].find((link) => link.dataset.watchPackage === packageName);
      (row ?? formRef.current?.querySelector("input"))?.focus();
    }, 0);
  }

  // The alert is decided on its review page, diff first.
  async function review(watchId: string, observationId: string) {
    const scanId = await model.review(watchId, observationId);
    if (scanId) location.route(`/dashboard/scans/${encodeURIComponent(scanId)}`);
  }

  async function check(id: string) {
    checkingId.value = id;
    try {
      await model.show(id, true);
    } finally {
      checkingId.value = null;
    }
  }

  return (
    <Card as="section" padding="none" class="overflow-hidden">
      <div class="px-5 py-4 flex flex-col gap-3 md:flex-row md:items-center">
        <div class="flex-1 min-w-0 flex flex-col gap-1">
          <div class="flex items-center flex-wrap gap-x-3">
            <SectionLabel as="h2" class="after:hidden">
              Publication monitor
            </SectionLabel>
            <Show
              when={() =>
                model.loaded.value && !model.error.value && model.watches.value.length === 0
              }
            >
              <span class="text-[12px] text-ink-muted">No packages watched.</span>
            </Show>
          </div>
          <p class="m-0 text-[13px] text-ink-muted">
            Alerts you when npm publishes a release of a watched package that this organization did
            not approve. It counts releases from when you start watching and never blocks one.
          </p>
        </div>
        <form
          ref={formRef}
          class="flex items-center gap-2 shrink-0"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            const name = model.packageName.peek().trim();
            if (!isValidNpmPackageName(name)) {
              nameError.value = "Enter a valid public npm package name, such as @scope/package.";
              return;
            }
            nameError.value = null;
            void startWatching(name, true);
          }}
        >
          <Input
            class="flex-1 min-w-0 md:flex-none md:w-64"
            aria-label="Public npm package"
            aria-invalid={nameInvalid}
            aria-describedby={nameErrorId}
            value={model.packageName}
            onInput={(event) => {
              model.packageName.value = event.currentTarget.value;
              nameError.value = null;
            }}
            placeholder="@scope/package"
            required
            disabled={model.busy}
          />
          {/* Secondary: Review it above is the page's one primary action. */}
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            class="whitespace-nowrap"
            disabled={model.busy}
          >
            Watch package
          </Button>
        </form>
      </div>
      <div id={nameErrorId}>
        <Show when={nameError}>
          {(message) => (
            <div class="px-5 pb-4">
              <Alert tone="warn">{message}</Alert>
            </div>
          )}
        </Show>
      </div>
      <Show when={model.error}>
        {(message) => (
          <div class="px-5 pb-4">
            <Alert tone="critical">{message}</Alert>
          </div>
        )}
      </Show>
      <Show<AutoEnrollmentInfo | undefined>
        when={() => {
          const info = model.autoEnrollment.value;
          return info.pending || info.deferred ? info : undefined;
        }}
      >
        {({ pending, deferred }) => (
          // Remount when the tone changes: a live region whose role flips in
          // place is not reliably announced.
          <div key={deferred ? "warn" : "info"} class="px-5 pb-4">
            <Alert tone={deferred ? "warn" : "info"}>
              {pending > 0 &&
                `${pending} ${pluralize("package", pending)} queued for monitoring. Background enrollment adds packages in batches every 15 minutes. `}
              {deferred > 0 &&
                `${deferred} ${pending > 0 ? "more " : ""}${pluralize("package", deferred)} will be watched automatically once a slot frees under this organization's ${PUBLICATION_WATCH_LIMIT}-package monitoring limit.`}
            </Alert>
          </div>
        )}
      </Show>
      <Show<Array<{ packageName: string }> | null>
        when={() =>
          model.autoEnrollment.value.suggestions.length
            ? model.autoEnrollment.value.suggestions
            : null
        }
      >
        {(suggestions) => (
          <div class="border-t border-border px-5 py-3.5 flex flex-col gap-2">
            <p class="m-0 text-[13px] text-ink-muted">
              Your workflow gates review these packages, but Drydock cannot tell whether they are
              public on npm. Watch the public ones:
            </p>
            <div class="flex flex-wrap gap-2">
              {suggestions.map((suggestion) => (
                <Button
                  key={suggestion.packageName}
                  variant="secondary"
                  size="sm"
                  disabled={model.busy}
                  onClick={() => void startWatching(suggestion.packageName, false)}
                >
                  Watch {suggestion.packageName}
                </Button>
              ))}
            </div>
          </div>
        )}
      </Show>
      <div class="border-border has-[li]:border-t">
        <Show when={() => !model.loaded.value}>
          <div class="p-5">
            <LoadingLine>Loading watched packages</LoadingLine>
          </div>
        </Show>
        <ul ref={listRef} class="list-none p-0 m-0">
          {model.visibleWatches.value.map((watch) => {
            const detail = model.detail.value;
            const expanded = detail?.watch.id === watch.id ? detail : null;
            const checking = checkingId.value === watch.id;
            return (
              <li key={watch.id} class="border-b border-border last:border-b-0">
                <div class="px-5 py-3.5 flex flex-wrap items-start justify-between gap-x-4 gap-y-2 transition-colors duration-150 hover:bg-surface-2">
                  <div class="flex min-w-0 flex-col gap-1.5">
                    <a
                      data-watch-package={watch.packageName}
                      href={packageReleasesPath(watch.packageName, null, watch.organizationId)}
                      class="min-w-0 truncate text-[14px] font-medium text-ink"
                    >
                      {watch.packageName}
                    </a>
                    <p class="m-0 font-mono text-[11px] text-ink-subtle">{watchMetaLine(watch)}</p>
                    {watch.unresolvedAlertCount > 0 || watch.unverifiedReleaseCount > 0 ? (
                      <div class="flex flex-wrap gap-1.5">
                        {watch.unresolvedAlertCount > 0 ? (
                          <Badge tone="critical">
                            {watch.unresolvedAlertCount} unacknowledged{" "}
                            {watch.unresolvedAlertCount === 1 ? "alert" : "alerts"}
                          </Badge>
                        ) : null}
                        {watch.unverifiedReleaseCount > 0 ? (
                          <Badge tone="medium">{watch.unverifiedReleaseCount} not verified</Badge>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                  <div class="flex items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={watch.managementPending || watch.ownershipConflict || model.busy}
                      onClick={() => void check(watch.id)}
                      title="Ask npm for new releases now instead of waiting for the automatic check"
                    >
                      {checking ? "Checking…" : "Check now"}
                    </Button>
                    <Menu
                      align="end"
                      triggerAriaLabel={`More actions for ${watch.packageName}`}
                      triggerClass="inline-flex items-center justify-center h-7 w-7 rounded-md border border-transparent text-ink-muted hover:bg-surface-2 hover:text-ink transition-colors duration-150"
                      trigger={() => (
                        <span aria-hidden="true" class="text-[13px] leading-none">
                          ⋯
                        </span>
                      )}
                    >
                      <MenuItem
                        disabled={model.busy}
                        onSelect={() => {
                          if (expanded) model.detail.value = null;
                          else void model.show(watch.id);
                        }}
                      >
                        {expanded ? "Hide releases" : "Show releases"}
                      </MenuItem>
                      {canStop ? (
                        <MenuItem
                          tone="danger"
                          disabled={model.busy}
                          onSelect={() => {
                            stopTarget.value = { id: watch.id, packageName: watch.packageName };
                          }}
                        >
                          Stop watching
                        </MenuItem>
                      ) : null}
                    </Menu>
                  </div>
                </div>
                {watch.lastError ? (
                  <div class="px-5 pb-3.5">
                    <Alert tone="warn">{watchProblemMessage(watch.lastError)}</Alert>
                  </div>
                ) : null}
                <CoverageGap watch={watch} />
                {expanded ? (
                  <ObservationList
                    watch={watch}
                    observations={expanded.observations}
                    busy={model.busy}
                    acknowledge={(observationId) => void model.acknowledge(watch.id, observationId)}
                    review={(observationId) => void review(watch.id, observationId)}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
        <Show when={() => model.hiddenWatchCount.value > 0}>
          <div class="px-5 py-3.5 border-t border-border flex flex-wrap items-center justify-between gap-2">
            <span class="font-mono text-[11px] text-ink-subtle">
              Showing {shownWatchCount} of {watchCount} watched packages
            </span>
            <LoadMoreButton
              loading={false}
              label="Show more"
              onClick={() => model.showMoreWatches()}
            />
          </div>
        </Show>
      </div>
      <UnapprovedPublishLog refreshKey={logRefreshKey} />
      <Show when={managing}>
        {(target) => (
          <PackageManagementDialog
            key={target.packageName}
            packageName={target.packageName}
            onClose={() => {
              managing.value = null;
            }}
            onKept={() => {
              managing.value = null;
              void watchAfterKeep(target.packageName, target.typed);
            }}
            onMoved={() => void model.refresh()}
          />
        )}
      </Show>
      <StopWatchingDialog
        packageName={stopPackageName}
        busy={model.busy}
        onClose={() => {
          stopTarget.value = null;
        }}
        onConfirm={() => void confirmStop()}
      />
    </Card>
  );
}
