import { expect, test } from "@playwright/test";

test("OrgSwitcher trigger updates after organizations load", async ({ page }) => {
  const organizationsGate: { release: (() => void) | null } = { release: null };

  await page.route("**/api/auth/get-session", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        user: {
          id: "user-org-switcher",
          name: "Org Switcher Tester",
          email: "org-switcher@example.test",
          twoFactorEnabled: false,
        },
      }),
    });
  });

  await page.route("**/api/v1/organizations", async (route) => {
    await new Promise<void>((resolve) => {
      organizationsGate.release = resolve;
    });
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        organizations: [
          {
            id: "org-acme",
            name: "Acme Widgets",
            ownerUserId: "user-org-switcher",
            role: "owner",
            isPersonal: false,
            npmConnectionConfigured: true,
            requireTwoFactorForReleaseDecisions: false,
            createdAt: "2026-06-15T12:00:00.000Z",
            updatedAt: "2026-06-15T12:00:00.000Z",
          },
        ],
      }),
    });
  });

  await page.route("**/api/v1/scans**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        scans: [
          {
            id: "scan-high-menu",
            stageId: "stage-high-menu",
            source: "manual",
            organizationId: "org-acme",
            packageName: "@acme/high-release",
            stagedVersion: "1.1.0",
            previousVersion: "1.0.0",
            risk: "critical",
            riskSummary: {
              releaseRisk: "low",
              artifactRisk: "critical",
              contextRisk: "critical",
              releaseFindingCount: 0,
              contextFindingCount: 1,
              unknownFindingCount: 0,
            },
            status: "complete",
            decision: null,
            createdAt: "2026-06-15T12:00:00.000Z",
            completedAt: "2026-06-15T12:01:00.000Z",
          },
          {
            id: "scan-failed-menu",
            stageId: "stage-failed-menu",
            source: "npm",
            organizationId: "org-acme",
            ownerUserId: "user-org-switcher",
            packageName: "@acme/failed-release",
            stagedVersion: "2.0.0",
            previousVersion: "1.0.0",
            risk: "unknown",
            status: "failed",
            decision: null,
            createdAt: "2026-06-15T12:00:00.000Z",
            updatedAt: "2026-06-15T12:00:00.000Z",
          },
        ],
        nextCursor: null,
        filter: "undecided",
        limit: 50,
      }),
    });
  });

  // Register the literal route after the broad scan-list matcher so
  // Playwright gives it precedence. The overview model expects its aggregate
  // shape; returning the list fixture here would crash the dashboard render.
  await page.route("**/api/v1/scans/overview", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        totalScans: 1,
        windowDays: 30,
        waiting: { count: 0, oldestCompletedAt: null },
        validating: { count: 0, reviewReady: 0 },
        publishedWithoutDecision: { count: 0 },
        decided: { count: 0, approved: 0, rejected: 0, medianDecisionMs: null },
      }),
    });
  });

  await page.route("**/api/v1/npm-connection", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        connection: {
          id: "npm-connection-org-acme",
          organizationId: "org-acme",
          registryUrl: "https://registry.npmjs.org",
          label: "npm registry",
          tokenFingerprint: "sha256:abc123",
          tokenLast4: "1234",
          validationStatus: "valid",
          capabilitiesJson: {
            registryAuth: true,
            stagedTarballAccess: true,
            whoami: "org-switcher@example.test",
            registryUrl: "https://registry.npmjs.org",
          },
          validatedAt: "2026-06-15T12:00:00.000Z",
          lastUsedAt: null,
          createdByUserId: "user-org-switcher",
          createdAt: "2026-06-15T12:00:00.000Z",
          updatedAt: "2026-06-15T12:00:00.000Z",
        },
      }),
    });
  });

  await page.goto("/dashboard");

  const switcher = page.getByRole("button", { name: "Switch organization" });
  await expect(switcher).toBeVisible();
  await expect(switcher).toContainText("no organizations");

  organizationsGate.release?.();

  await expect(switcher).toContainText("Acme Widgets");
  await switcher.click();

  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute("popover", "manual");
  expect(await menu.evaluate((node) => node.matches(":popover-open"))).toBe(true);

  const box = await menu.boundingBox();
  const viewport = page.viewportSize();
  expect(box).not.toBeNull();
  expect(viewport).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(8);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width - 8);
  expect(box!.y).toBeGreaterThanOrEqual(8);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height - 8);

  await page.keyboard.press("Escape");
  const account = page.getByRole("button", { name: /Account menu/ });
  await account.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Account settings" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Sign out" })).toBeFocused();
  await page.keyboard.press("Escape");

  await page.setViewportSize({ width: 320, height: 680 });
  await account.click();
  await expect(page.getByRole("menuitem", { name: "Feedback" })).toHaveAttribute(
    "href",
    /^mailto:/,
  );
  await page.keyboard.press("Escape");
  const highActions = page.getByRole("button", { name: "More actions for @acme/high-release" });
  await highActions.click();
  await expect(page.getByRole("menuitem", { name: "Release history" })).toHaveAttribute(
    "href",
    "/dashboard/packages/@acme/high-release?org=org-acme",
  );
  await page.getByRole("menuitem", { name: "Record decision" }).click();
  const quick = page.getByRole("dialog", { name: "Review decision" });
  await expect(quick.getByText("low release risk")).toBeVisible();
  await expect(quick.getByText("critical artifact risk")).toBeVisible();
  const approve = quick.getByRole("button", { name: "Record approval" });
  const reject = quick.getByRole("button", { name: "Record rejection" });
  await expect(approve).toBeInViewport();
  await expect(reject).toBeInViewport();
  expect(await approve.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
    await reject.evaluate((el) => getComputedStyle(el).backgroundColor),
  );
  await page.keyboard.press("Escape");
  await expect(quick).not.toBeVisible();
  await page.setViewportSize({ width: 480, height: 360 });

  const actions = page.getByRole("button", { name: "More actions for @acme/failed-release" });
  await actions.evaluate((node) => node.scrollIntoView({ block: "end" }));
  const triggerBox = await actions.boundingBox();
  await actions.click();

  const actionsMenu = page.getByRole("menu");
  await expect(actionsMenu).toBeVisible();
  await expect(actionsMenu.getByRole("menuitem", { name: "Delete review" })).toBeVisible();
  const actionsBox = await actionsMenu.boundingBox();
  expect(triggerBox).not.toBeNull();
  expect(actionsBox).not.toBeNull();
  expect(actionsBox!.y + actionsBox!.height).toBeLessThanOrEqual(triggerBox!.y);
});
