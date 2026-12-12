import { computed, signal } from "@preact/signals";
import { activeOrganizationId } from "./active-organization";
import type { ScanOverview } from "./scan-overview";

// Legacy entries combine an explicit dismissal with automatic completion on
// any scan. Honor them both so a dismissed panel never reappears.
const STORAGE_KEY = "drydock:getting-started-done";

function readStored(): Record<string, true> {
  if (typeof localStorage === "undefined") return {};
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    return {};
  }
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const entries = Object.entries(parsed as Record<string, unknown>).filter(
      ([, value]) => value === true,
    );
    return Object.fromEntries(entries) as Record<string, true>;
  } catch {
    return {};
  }
}

// Organizations finished in this session. Writes go to both here and storage:
// this signal is what makes the computed below reactive (so the module needs no
// import-time read, and stays testable without module resets), and it is also
// the fallback when localStorage is blocked and the write silently does nothing.
const doneThisSession = signal<Record<string, true>>({});

// The active organization can be unknown — the organizations request failed,
// say. Dismissing still has to work, but there is no key to file it under and
// nothing worth persisting, so that case is tracked separately and for this
// session only.
const doneWithoutOrganization = signal(false);

export const gettingStartedDone = computed<boolean>(() => {
  const session = doneThisSession.value;
  const withoutOrganization = doneWithoutOrganization.value;
  const organizationId = activeOrganizationId.value;
  if (!organizationId) return withoutOrganization;
  return session[organizationId] === true || readStored()[organizationId] === true;
});

// A page of results cannot rule out an older staged or gated release.
export function publisherOnboarding(
  overview: Pick<ScanOverview, "totalScans" | "hasPrepublishScan" | "hasPublishedNpmReview"> | null,
  hasAnyScan: boolean | null,
  canManage: boolean,
  done: boolean,
): "first" | "next" | null {
  if (done || !canManage || !overview || overview.hasPrepublishScan !== false) return null;
  if (hasAnyScan === false && overview.totalScans === 0) return "first";
  if (hasAnyScan === true && overview.hasPublishedNpmReview) return "next";
  return null;
}

export function markGettingStartedDone(): void {
  const organizationId = activeOrganizationId.peek();
  if (!organizationId) {
    doneWithoutOrganization.value = true;
    return;
  }
  doneThisSession.value = { ...doneThisSession.peek(), [organizationId]: true };
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...readStored(), [organizationId]: true }));
  } catch {
    // Storage may be blocked; the in-session map above still holds for this tab.
  }
}
