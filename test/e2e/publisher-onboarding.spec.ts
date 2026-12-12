import { expect, test } from "@playwright/test";

test("a saved npm comparison keeps owner setup available until dismissed or a release arrives", async ({
  page,
}) => {
  const org = {
    id: "org-preview",
    name: "Preview",
    role: "owner",
    isPersonal: false,
    npmConnectionConfigured: false,
  };
  const scan = {
    id: "preview",
    stageId: "published:npm:example@2.0.0",
    source: "published",
    organizationId: org.id,
    packageName: "example",
    stagedVersion: "2.0.0",
    previousVersion: "1.0.0",
    status: "complete",
    risk: "low",
    createdAt: "2026-11-10T00:00:00.000Z",
    updatedAt: "2026-11-10T00:00:00.000Z",
    summaryJson: { stagedPublish: { ecosystem: "npm" }, diff: [] },
  };
  const overview = {
    totalScans: 1,
    hasPrepublishScan: false,
    hasPublishedNpmReview: true,
    windowDays: 30,
    waiting: { count: 0, oldestCompletedAt: null },
    validating: { count: 0, reviewReady: 0 },
    publishedWithoutDecision: { count: 0 },
    decided: { count: 0, approved: 0, rejected: 0, medianDecisionMs: null },
  };
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses: Record<string, unknown> = {
      "/api/auth/get-session": {
        user: { id: "user", name: "Tester", email: "tester@example.test", emailVerified: true },
      },
      "/api/v1/organizations": { organizations: [org] },
      "/api/v1/scans": { scans: [scan], nextCursor: null },
      "/api/v1/scans/overview": overview,
      "/api/v1/scans/preview": { scan, files: [], findings: [], events: [] },
      "/api/v1/scans/preview/versions": {
        versions: [],
        defaultPreviousVersion: "1.0.0",
        stagedVersion: "2.0.0",
        packageName: "example",
      },
      "/api/v1/npm-connection": {
        connection: org.npmConnectionConfigured
          ? { id: "npm", validationStatus: "valid", organizationId: org.id }
          : null,
      },
    };
    if (path in responses) await route.fulfill({ json: responses[path] });
    else await route.fulfill({ status: 404, json: { error: "Unused in this test" } });
  });

  const prompt = page.getByRole("heading", { name: /Review your next npm release/i });
  const form = page.getByRole("heading", { name: /Review a published release/i });
  await page.goto("/dashboard/scans/preview?org=org-preview");
  await expect(prompt).toBeVisible();
  await expect(page.getByRole("link", { name: "Connect npm", exact: true })).toHaveAttribute(
    "href",
    "/dashboard/settings?tab=integrations#npm-access",
  );

  await page.goto("/dashboard");
  await expect(prompt).toBeVisible();
  await expect(form).toBeVisible();

  org.role = "member";
  await page.reload();
  await expect(form).toBeVisible();
  await expect(prompt).toHaveCount(0);

  org.role = "owner";
  org.npmConnectionConfigured = true;
  await page.reload();
  await expect(prompt).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy stage command" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Check npm for releases", exact: true }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(prompt).toHaveCount(0);
  await page.reload();
  await expect(form).toBeVisible();
  await expect(prompt).toHaveCount(0);

  // The staged scan is on an older page, outside the current filter.
  overview.totalScans = 2;
  overview.hasPrepublishScan = true;
  await page.evaluate(() => localStorage.removeItem("drydock:getting-started-done"));
  await page.reload();
  await expect(form).toBeVisible();
  await expect(prompt).toHaveCount(0);
});
