import { readFileSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { getDashboardReturnUrl, rememberDashboardReturnUrl } from "../src/lib/query-state";
import { loginRedirectPath } from "../src/features/account/useAuthedDashboardSession";

const AUTHED_PAGES = [
  "Dashboard/index.tsx",
  "Dashboard/Settings/index.tsx",
  "Dashboard/Account/index.tsx",
  "Dashboard/PackageReleases/index.tsx",
  "Dashboard/ScanDetail/index.tsx",
];

function pageSource(page: string): string {
  return readFileSync(new URL(`../src/pages/${page}`, import.meta.url), "utf8");
}

describe("authenticated dashboard session guard", () => {
  test("sends a signed-out visitor to login with the page to come back to", () => {
    expect(loginRedirectPath("/dashboard/scans/abc?path=lib%2Findex.js")).toBe(
      "/login?returnTo=%2Fdashboard%2Fscans%2Fabc%3Fpath%3Dlib%252Findex.js",
    );
  });

  test("keeps the settings section once on hard loads and client navigation", () => {
    const path = "/dashboard/settings?tab=integrations";
    const hash = "#github-app";
    const redirect = `/login?returnTo=${encodeURIComponent(path + hash)}`;
    expect(loginRedirectPath(path, hash)).toBe(redirect);
    expect(loginRedirectPath(path + hash, hash)).toBe(redirect);
  });

  test.each(AUTHED_PAGES)("%s runs the shared guard and never redirects on its own", (page) => {
    const source = pageSource(page);
    expect(source).toContain("useAuthedDashboardSession(");
    // The five pages used to disagree on whether `/login` kept the return
    // destination; the shared hook is now the only place that redirect lives.
    expect(source).not.toContain('route("/login');
    expect(source).not.toContain("route(`/login");
    expect(source).not.toContain("sessionModel.load()");
  });

  test("a review page does not overwrite the list surface it was opened from", () => {
    expect(pageSource("Dashboard/ScanDetail/index.tsx")).toContain("rememberReturnUrl: false");
  });
});

describe("review return navigation", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("only returns to the current package, registry and organization", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("window", {
      location: { origin: "https://drydock.test" },
      sessionStorage: {
        setItem: (key: string, value: string) => storage.set(key, value),
        getItem: (key: string) => storage.get(key),
      },
    });
    const path = "/dashboard/packages/@org/example?org=one";
    rememberDashboardReturnUrl("/dashboard/packages/%40org/example?org=one");
    expect(getDashboardReturnUrl(path)).toBe(path);
    expect(getDashboardReturnUrl(null)).toBe("/dashboard");
    expect(getDashboardReturnUrl("/dashboard/packages/@org/other?org=one")).toBe("/dashboard");
    expect(getDashboardReturnUrl("/dashboard/packages/@org/example?org=two")).toBe("/dashboard");
    expect(getDashboardReturnUrl(path + "&ecosystem=vscode")).toBe("/dashboard");
    rememberDashboardReturnUrl("/dashboard?filter=undecided");
    expect(getDashboardReturnUrl(path)).toBe("/dashboard?filter=undecided");
  });
});
