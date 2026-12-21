import {
  type DecisionStatus,
  deleteScan,
  type DeleteStatus,
  listScans,
  type ScanDecision,
  type ScanDecisionFilter,
  type ScanListItem,
  scanMatchesDecisionFilter,
  setScanDecision,
} from "./scan-api";
/**
 * The dashboard scan list: fetching a page, filtering by decision, and the
 * per-row decide/delete actions.
 */
import { createModel, effect, signal } from "@preact/signals";
import { activeOrganizationId } from "./active-organization";
import { errorMessage } from "./api";

interface ScanListRefreshOptions {
  /** Keep every page the user has already loaded instead of returning to page one. */
  preserveLoaded?: boolean;
  /** Also reveal this many newly created rows without making the user paginate. */
  includeNewItems?: number;
}

const LIST_SCANS_REFRESH_LIMIT = 100;

export const ScanListModel = createModel(() => {
  const scans = signal<ScanListItem[]>([]);
  const loaded = signal(false);
  const refreshing = signal(false);
  const loadingMore = signal(false);
  const filter = signal<ScanDecisionFilter>("undecided");
  const nextCursor = signal<string | null>(null);
  const error = signal<string | null>(null);
  const decisionStatus = signal<DecisionStatus>("idle");
  const decisionError = signal<string | null>(null);
  const deleteStatus = signal<DeleteStatus>("idle");
  const deleteError = signal<string | null>(null);
  // Whether this organization has ever had a scan, independent of the active
  // filter. `null` means not yet determined. The list alone cannot answer this:
  // the default filter is "undecided", so a maintainer who has decided every
  // review looks identical to one who has never run a scan — and only the
  // second should be shown the getting-started panel.
  const hasAnyScan = signal<boolean | null>(null);
  // Whether the probe behind a null `hasAnyScan` gave up, as opposed to not
  // having answered yet: the dashboard falls back to its review form only in
  // the first case, so a fresh organization never sees it flash before the
  // onboarding panel opens.
  const hasAnyScanProbeFailed = signal(false);
  let onboardingOrganizationId = activeOrganizationId.peek();
  // `Check npm` resolves registry outcomes under Worker `waitUntil`, after the
  // discovery response returns. Incrementing this signal starts a bounded
  // refresh sequence; a later request or model disposal cancels the old one.
  const registryStatusRefreshRequest = signal(0);
  let refreshRequestId = 0;
  // Refresh and pagination replace or extend the same cursor snapshot. The
  // operation that starts later owns the next list mutation.
  let listMutationId = 0;
  // Counts organization switches. A decision or delete that spans one must not
  // touch the list, and comparing organization IDs alone misses A→B→A.
  let organizationGeneration = 0;
  // The organization and filter the rows on screen were listed for. They stay
  // visible while a refresh for another one runs; if that refresh fails they
  // must go, or they would sit under the new organization or filter, with
  // their row actions, beside the error.
  let shownFor: { organizationId: string | null; filter: ScanDecisionFilter } | null = null;

  async function refresh(options: ScanListRefreshOptions = {}): Promise<void> {
    const requestId = ++refreshRequestId;
    const mutationId = ++listMutationId;
    const organizationId = activeOrganizationId.peek();
    const currentFilter = filter.peek();
    const loadedCount = options.preserveLoaded ? scans.peek().length : 0;
    const requestedCount = loadedCount + Math.max(0, options.includeNewItems ?? 0);
    refreshing.value = true;
    try {
      const firstLimit =
        loadedCount > 0 ? Math.min(LIST_SCANS_REFRESH_LIMIT, requestedCount) : undefined;
      const firstPage = await listScans({ filter: currentFilter, limit: firstLimit });
      if (!isCurrentRefresh(requestId, mutationId, organizationId)) return;
      const refreshed = [...firstPage.scans];
      let cursor = firstPage.nextCursor;
      while (options.preserveLoaded && refreshed.length < requestedCount && cursor) {
        const page = await listScans({
          cursor,
          filter: currentFilter,
          limit: Math.min(LIST_SCANS_REFRESH_LIMIT, requestedCount - refreshed.length),
        });
        if (!isCurrentRefresh(requestId, mutationId, organizationId)) return;
        refreshed.push(...page.scans);
        cursor = page.nextCursor;
      }
      // A concurrent Load more completed while these pages were in flight.
      if (options.preserveLoaded && scans.peek().length > loadedCount) return;
      const data = { ...firstPage, scans: refreshed, nextCursor: cursor };
      scans.value = data.scans;
      nextCursor.value = data.nextCursor;
      shownFor = { organizationId, filter: currentFilter };
      error.value = null;
      // Resolved on every refresh rather than latched once, because `refresh`
      // is also what runs on an organization switch: a stale `true` carried
      // over from the previous organization would hide the getting-started
      // panel from a brand-new one.
      if (data.scans.length > 0) {
        // Any non-empty page settles it without another request.
        hasAnyScan.value = true;
      } else if (currentFilter === "all") {
        // An empty "all" page is the direct answer.
        hasAnyScan.value = false;
      } else {
        hasAnyScan.value = null;
        await resolveHasAnyScan(() => isCurrentRefresh(requestId, mutationId, organizationId));
      }
    } catch (err) {
      if (!isCurrentRefresh(requestId, mutationId, organizationId)) return;
      error.value = errorMessage(err);
      if (shownFor?.organizationId !== organizationId || shownFor.filter !== currentFilter) {
        scans.value = [];
        nextCursor.value = null;
        shownFor = null;
      }
    } finally {
      if (requestId === refreshRequestId) {
        if (activeOrganizationId.peek() === organizationId) loaded.value = true;
        refreshing.value = false;
      }
    }
  }

  function isCurrentRefresh(
    requestId: number,
    mutationId: number,
    organizationId: string | null,
  ): boolean {
    return (
      requestId === refreshRequestId &&
      mutationId === listMutationId &&
      activeOrganizationId.peek() === organizationId
    );
  }

  // One-row probe for the case the filtered list cannot answer: this filter is
  // empty, but the organization may still have decided reviews. Failure leaves
  // `hasAnyScan` null, which renders nothing — an onboarding panel is never
  // worth showing on a guess. `isCurrent` says whether the operation that
  // asked still owns the answer; once it does not, the answer is dropped.
  async function resolveHasAnyScan(isCurrent: () => boolean): Promise<void> {
    if (hasAnyScan.peek() !== null) return;
    hasAnyScanProbeFailed.value = false;
    try {
      const data = await listScans({ filter: "all", limit: 1 });
      if (!isCurrent()) return;
      hasAnyScan.value = data.scans.length > 0;
    } catch {
      // Leave unknown, and say so.
      if (!isCurrent()) return;
      hasAnyScanProbeFailed.value = true;
    }
  }

  // Re-fetch when the filter changes. The first load is driven externally
  // (after auth) so callers can sequence it with other startup work; this
  // effect only kicks in for filter changes that happen after that.
  effect(() => {
    void filter.value;
    // Once the first load is in flight, a filter change (back/forward over
    // `?filter=` is not disabled while refreshing) must supersede it: that
    // load still asks for the old filter.
    if (!loaded.peek() && !refreshing.peek()) return;
    void refresh();
  });

  effect(() => {
    const organizationId = activeOrganizationId.value;
    if (organizationId === onboardingOrganizationId) return;
    onboardingOrganizationId = organizationId;
    organizationGeneration += 1;
    hasAnyScan.value = null;
    hasAnyScanProbeFailed.value = false;
  });

  effect(() => {
    const request = registryStatusRefreshRequest.value;
    if (request === 0) return;

    const organizationId = activeOrganizationId.peek();
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const delays = [1_000, 4_000, 10_000, 25_000];
    const refreshNext = async (index: number) => {
      if (disposed || index >= delays.length) return;
      timer = setTimeout(async () => {
        if (disposed || activeOrganizationId.peek() !== organizationId) return;
        await refresh({ preserveLoaded: true });
        if (!disposed && activeOrganizationId.peek() === organizationId) {
          void refreshNext(index + 1);
        }
      }, delays[index]);
    };
    void refreshNext(0);

    return () => {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
    };
  });

  return {
    scans,
    loaded,
    refreshing,
    loadingMore,
    filter,
    nextCursor,
    error,
    decisionStatus,
    decisionError,
    deleteStatus,
    deleteError,
    hasAnyScan,
    hasAnyScanProbeFailed,
    refresh,

    async refreshAfterDiscovery(createdScanCount: number): Promise<void> {
      const activeFilter = filter.peek();
      const newlyMatchingItems =
        activeFilter === "undecided" || activeFilter === "all" ? createdScanCount : 0;
      await refresh({ preserveLoaded: true, includeNewItems: newlyMatchingItems });
    },

    scheduleRegistryStatusRefreshes(): void {
      registryStatusRefreshRequest.value += 1;
    },

    async loadMore(): Promise<void> {
      const cursor = this.nextCursor.value;
      if (!cursor || this.loadingMore.value || this.refreshing.value) return;
      const mutationId = ++listMutationId;
      const organizationId = activeOrganizationId.peek();
      const currentFilter = this.filter.peek();
      this.loadingMore.value = true;
      try {
        const data = await listScans({ cursor, filter: currentFilter });
        if (
          mutationId !== listMutationId ||
          activeOrganizationId.peek() !== organizationId ||
          this.filter.peek() !== currentFilter ||
          this.nextCursor.peek() !== cursor
        ) {
          return;
        }
        this.scans.value = [...this.scans.value, ...data.scans];
        this.nextCursor.value = data.nextCursor;
        this.error.value = null;
      } catch (err) {
        if (mutationId === listMutationId && activeOrganizationId.peek() === organizationId) {
          this.error.value = errorMessage(err);
        }
      } finally {
        this.loadingMore.value = false;
      }
    },

    async setDecision(id: string, decision: ScanDecision, reason: string | null): Promise<void> {
      this.decisionStatus.value = "saving";
      this.decisionError.value = null;
      const generation = organizationGeneration;
      try {
        const updated = await setScanDecision(id, decision, reason);
        // The list now belongs to another organization: the decided row is not
        // in it, and fencing would drop that organization's in-flight refresh.
        if (generation !== organizationGeneration) {
          this.decisionStatus.value = "idle";
          return;
        }
        // Fence out a refresh that started before this authoritative write.
        ++listMutationId;
        const activeFilter = this.filter.peek();
        this.scans.value = this.scans.value
          .map((scan) =>
            scan.id === id
              ? {
                  ...scan,
                  ...updated.scan,
                  riskSummary: updated.riskSummary ?? updated.scan.riskSummary ?? scan.riskSummary,
                }
              : scan,
          )
          .filter((scan) => scanMatchesDecisionFilter(scan, activeFilter));
        this.decisionStatus.value = "idle";
      } catch (err) {
        this.decisionError.value = errorMessage(err);
        this.decisionStatus.value = "error";
      }
    },

    async deleteFailed(id: string): Promise<boolean> {
      this.deleteStatus.value = "deleting";
      this.deleteError.value = null;
      const generation = organizationGeneration;
      try {
        await deleteScan(id);
        // As for a decision; the other organization's onboarding answer is not
        // this delete's to re-probe either.
        if (generation !== organizationGeneration) {
          this.deleteStatus.value = "idle";
          return true;
        }
        // Do not let an older list response resurrect the deleted row.
        ++listMutationId;
        this.scans.value = this.scans.value.filter((scan) => scan.id !== id);
        // Deleting the organization's only scan puts it back in the
        // never-scanned state, so the getting-started panel has to come back.
        // An emptied list is not enough on its own — the active filter may just
        // have nothing in it — so re-probe instead of assuming. One row, and it
        // leaves the list alone.
        if (this.scans.value.length === 0) {
          this.hasAnyScan.value = null;
          // A later refresh resolves the answer itself; a Load more, which
          // only a settled refresh allows, does not change it.
          const requestId = refreshRequestId;
          await resolveHasAnyScan(
            () => requestId === refreshRequestId && generation === organizationGeneration,
          );
        }
        this.deleteStatus.value = "idle";
        return true;
      } catch (err) {
        this.deleteError.value = errorMessage(err);
        this.deleteStatus.value = "error";
        return false;
      }
    },
  };
});
