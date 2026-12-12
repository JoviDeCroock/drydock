import { useEffect } from "preact/hooks";
import { useSignal, type ReadonlySignal } from "@preact/signals";
import { useLocation } from "preact-iso";
import { useCancellableEffect } from "../../lib/use-cancellable-effect";
import { rememberDashboardReturnUrl } from "../../lib/query-state";
import { sessionModel, type AuthSession } from "../../models/auth";

/** Where an unauthenticated visit to `url` is sent, so signing in returns there. */
export function loginRedirectPath(url: string, hash = ""): string {
  // preact-iso includes the fragment on a link click but omits it on a hard load.
  const target = url.includes("#") ? url : url + hash;
  return `/login?returnTo=${encodeURIComponent(target)}`;
}

/**
 * The session guard every authenticated dashboard page runs on mount: load the
 * session, bounce to `/login` (keeping the destination in `returnTo`) when
 * there is none, and only then run the page's own organization-scoped loads.
 *
 * `onReady` receives `isCancelled` because the page's loads usually chain
 * across several awaits; checking it between them keeps a route change from
 * writing a stale response into a model that is about to be disposed.
 * The guard runs once per mount; a detail page keys itself on its route param
 * so a new param remounts it with a fresh model and a fresh guard.
 */
export function useAuthedDashboardSession({
  onReady,
  rememberReturnUrl = true,
  returnHash,
}: {
  onReady?: (session: AuthSession, isCancelled: () => boolean) => void | Promise<void>;
  // The list surfaces remember themselves as the review's back link; a detail
  // page must not, or its own URL would become the place "back" leads.
  rememberReturnUrl?: boolean;
  returnHash?: string;
}): ReadonlySignal<boolean> {
  const location = useLocation();
  const sessionChecked = useSignal(false);

  useEffect(() => {
    if (rememberReturnUrl) rememberDashboardReturnUrl(location.url);
  }, [location.url, rememberReturnUrl]);

  useCancellableEffect((isCancelled) => {
    void (async () => {
      const session = await sessionModel.load();
      if (isCancelled()) return;
      if (!session) {
        location.route(loginRedirectPath(location.url, returnHash), true);
        return;
      }
      sessionChecked.value = true;
      await onReady?.(session, isCancelled);
    })();
  }, []);

  return sessionChecked;
}
