import { useEffect, useRef } from "preact/hooks";
import { useSignalEffect, type Signal } from "@preact/signals";
import { useLocation } from "preact-iso";

export type QueryUpdates = Record<string, string | null | undefined>;

const DASHBOARD_RETURN_URL_KEY = "staged-publish-review.dashboard-return-url";

export function buildQueryUrl(updates: QueryUpdates): string {
  const params = new URLSearchParams(window.location.search);
  for (const [key, value] of Object.entries(updates)) {
    if (value === null || value === undefined || value === "") {
      params.delete(key);
    } else {
      params.set(key, value);
    }
  }
  const search = params.toString();
  // Preserve the hash: query writes go through history.replaceState, and
  // rebuilding the URL without it silently drops #anchor deep links.
  return window.location.pathname + (search ? `?${search}` : "") + window.location.hash;
}

function currentLocationKey(): string {
  return window.location.pathname + window.location.search;
}

export function rememberDashboardReturnUrl(url = currentLocationKey()) {
  if (typeof window === "undefined") return;
  const normalized = normalizeDashboardReturnUrl(url);
  if (normalized) window.sessionStorage.setItem(DASHBOARD_RETURN_URL_KEY, normalized);
}

export function getDashboardReturnUrl(packageHref: string | null): string {
  if (typeof window === "undefined") return "/dashboard";
  const stored = window.sessionStorage.getItem(DASHBOARD_RETURN_URL_KEY);
  const href = normalizeDashboardReturnUrl(stored);
  if (!href || !isPackageReleasesPath(href)) return href ?? "/dashboard";

  // A review opened from Settings or a shared URL can follow an unrelated
  // package history in this tab. The asset layer may also spell @ as %40.
  if (!packageHref) return "/dashboard";
  const previous = new URL(href, window.location.origin);
  const current = new URL(packageHref, window.location.origin);
  try {
    if (
      decodeURIComponent(previous.pathname) === decodeURIComponent(current.pathname) &&
      previous.searchParams.get("org") === current.searchParams.get("org") &&
      (previous.searchParams.get("ecosystem") || "npm") ===
        (current.searchParams.get("ecosystem") || "npm")
    )
      return packageHref;
  } catch {
    // A malformed stored path cannot identify this package.
  }
  return "/dashboard";
}

/** What the back link should call the surface `getDashboardReturnUrl` leads to. */
export function dashboardReturnLabel(url: string): string {
  return isPackageReleasesPath(url) ? "Package releases" : "Reviews";
}

const PACKAGE_RELEASES_PREFIX = "/dashboard/packages/";

function isPackageReleasesPath(pathname: string): boolean {
  return (
    pathname.startsWith(PACKAGE_RELEASES_PREFIX) && pathname.length > PACKAGE_RELEASES_PREFIX.length
  );
}

// Only the two list surfaces a review is opened from may be returned to, so a
// stored value can never send the back link to an arbitrary page.
function normalizeDashboardReturnUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url, window.location.origin);
    if (parsed.origin !== window.location.origin) return null;
    if (parsed.pathname !== "/dashboard" && !isPackageReleasesPath(parsed.pathname)) return null;
    return parsed.pathname + parsed.search;
  } catch {
    return null;
  }
}

export interface QuerySignalOptions<T> {
  /** Query-param name in the URL. */
  name: string;
  /** Map the raw query-string value (undefined when absent) to T. */
  parse: (raw: string | undefined) => T;
  /** Map T back to a string; return null to omit the param. */
  serialize: (value: T) => string | null;
  /** Debounce URL writes by N ms. Useful for text inputs. */
  debounceMs?: number;
}

/**
 * Bridges a Signal<T> to a URL query param. Works with any signal —
 * component-local (`useSignal`) or model-owned (`model.someSignal`).
 *
 * On mount and on every URL change, the signal is set from the URL via
 * `parse`. After mount, signal writes are mirrored to the URL via
 * `serialize` + `replaceState`. The first signal→URL run is skipped so a
 * stale default value doesn't clobber the URL before the URL→signal
 * sync gets a chance to run.
 */
export function useQuerySignal<T>(signal: Signal<T>, options: QuerySignalOptions<T>) {
  const location = useLocation();
  const { name, parse, serialize, debounceMs } = options;
  const skipNextWrite = useRef(true);

  const urlRaw = location.query[name];
  useEffect(() => {
    const parsed = parse(urlRaw);
    if (parsed !== signal.peek()) {
      skipNextWrite.current = true;
      signal.value = parsed;
    }
  }, [urlRaw]);

  useSignalEffect(() => {
    const serialized = serialize(signal.value);
    if (skipNextWrite.current) {
      skipNextWrite.current = false;
      return;
    }
    const write = () => {
      const next = buildQueryUrl({ [name]: serialized });
      // Compare including the hash — buildQueryUrl carries it, so a
      // hash-free key would make every write with an anchor look dirty.
      if (next !== currentLocationKey() + window.location.hash) location.route(next, true);
    };
    if (!debounceMs) {
      write();
      return;
    }
    // Defense in depth beside ScopedRoute's route() guard: a write still
    // pending when the browser leaves this path, before the deferred unmount
    // cleanup clears the timer, never lands on another page's URL.
    const pathname = window.location.pathname;
    const timer = window.setTimeout(() => {
      if (window.location.pathname === pathname) write();
    }, debounceMs);
    return () => window.clearTimeout(timer);
  });
}
