import { DISCOVERY_GUIDE_PATHS, INCIDENT_CASE_PATHS } from "./public-content-routes.ts";

const HYDRATED_PRERENDER_ROUTES = [
  "/",
  "/docs",
  "/agents",
  "/privacy",
  "/diff",
  "/reports",
  "/benchmarks/shai-hulud-nx",
  ...DISCOVERY_GUIDE_PATHS,
  ...INCIDENT_CASE_PATHS,
] as const;

// Auth links depend on the validated returnTo query. A static form exposes
// bare links before the client loads, and hydration retains those hrefs.
export const AUTH_SHELL_ROUTES = ["/login", "/register"] as const;

const APP_SHELL_ROUTES = [
  ...AUTH_SHELL_ROUTES,
  "/dashboard",
  "/dashboard/account",
  "/dashboard/invite",
  "/dashboard/settings",
  "/dashboard/settings/github-app/callback",
] as const;

export const ADDITIONAL_PRERENDER_ROUTES = [
  "/docs",
  "/agents",
  "/privacy",
  "/diff",
  // Shell for /reports/:token. Without it the SPA fallback serves the
  // prerendered landing page, so a shared report link unfurls with the
  // marketing card and flashes marketing copy before client routing.
  "/reports",
  "/benchmarks/shai-hulud-nx",
  ...DISCOVERY_GUIDE_PATHS,
  ...INCIDENT_CASE_PATHS,
  ...APP_SHELL_ROUTES,
] as const;

export function isHydratedPrerenderRoute(pathname: string) {
  return routeIncludes(HYDRATED_PRERENDER_ROUTES, pathname);
}

export function isAppShellRoute(pathname: string) {
  return routeIncludes(APP_SHELL_ROUTES, pathname);
}

export function isGeneratedIndexRoute(pathname: string) {
  return isHydratedPrerenderRoute(pathname) || isAppShellRoute(pathname);
}

function routeIncludes(routes: readonly string[], pathname: string) {
  return routes.includes(canonicalizeRoutePath(pathname));
}

function canonicalizeRoutePath(pathname: string) {
  return pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}
