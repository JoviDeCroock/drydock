import { readFile } from "node:fs/promises";
import incidentBenchmarkReport from "../../public/benchmarks/shai-hulud-nx/v1.json" with { type: "json" };
import historicalBenchmarkReport from "../../public/benchmarks/shai-hulud-nx/v1-rules-1.47.0.json" with { type: "json" };
import { expect, test, type Page, type Route } from "@playwright/test";

test("benchmark report downloads bypass client routing and retain the measured evidence", async ({
  page,
}, testInfo) => {
  await page.goto("/docs");
  await page.getByRole("link", { name: "Benchmark", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Shai-Hulud and Nx: a reproducible detection benchmark." }),
  ).toBeVisible();
  for (const [name, expectedReport, filename] of [
    ["Download JSON", incidentBenchmarkReport, "drydock-shai-hulud-nx-v1.json"],
    [
      "Download the versioned JSON report",
      incidentBenchmarkReport,
      "drydock-shai-hulud-nx-v1.json",
    ],
    [
      "Earlier rules 1.47.0 results",
      historicalBenchmarkReport,
      "drydock-shai-hulud-nx-v1-rules-1.47.0.json",
    ],
  ] as const) {
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("link", { name, exact: true }).click(),
    ]);
    expect(download.suggestedFilename()).toBe(filename);
    const savedPath = testInfo.outputPath(
      name === "Download JSON" ? "hero-report.json" : "reproduction-report.json",
    );
    await download.saveAs(savedPath);
    expect(JSON.parse(await readFile(savedPath, "utf8"))).toEqual(expectedReport);
    await expect(page).toHaveURL(/\/benchmarks\/shai-hulud-nx$/);
  }
  await page.getByRole("link", { name: "Cite this benchmark", exact: true }).click();
  await expect(page.locator("#citation")).toBeInViewport();
  await expect(page.locator("#citation")).toContainText(
    `${incidentBenchmarkReport.summary.benign.falsePositives} of ${incidentBenchmarkReport.summary.benign.total} benign controls`,
  );
  await page.screenshot({ path: testInfo.outputPath("benchmark-citation.png") });
});

test("guide links reveal the requested workflow and agent prompt after navigation", async ({
  page,
}) => {
  await page.goto("/vscode-extension-security");
  await page.getByRole("link", { name: "Read the VS Code example" }).click();
  await expect(page.locator("#vscode-workflow[open] > summary")).toBeInViewport();
  await page.locator('a[href="/agents#new-project"]').click();
  await expect(page.locator("#new-project h3")).toBeInViewport();
  await page.setViewportSize({ width: 320, height: 740 });
  const project = page.locator("#new-project details");
  await project.locator("summary").click();
  await expect(project).toHaveAttribute("open", "");
  const body = project.locator(":scope > pre");
  await expect(body).toBeVisible();
  expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // Desktop scrollbars can reduce the usable width of the 320px viewport.
  const layout = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth);
  const prompt = page.locator('#new-project a[href="/agents/new-project.md"]');
  const [tab] = await Promise.all([page.waitForEvent("popup"), prompt.click()]);
  try {
    await expect(tab.locator("body")).toContainText(
      (await readFile("public/agents/new-project.md", "utf8")).trim().slice(0, 60),
    );
  } finally {
    await tab.close();
  }
});

test("the sample file picker changes the visible diff on narrow screens", async ({ page }) => {
  await page.goto("/");
  const sample = page.getByRole("region", { name: "Sample review" });
  if (await page.evaluate(() => matchMedia("(width < 48rem)").matches)) {
    await sample.getByRole("combobox", { name: "File" }).selectOption("lib/index.js");
  } else {
    await sample.getByRole("button", { name: /index\.js/ }).click();
  }
  await expect(sample.getByText("No findings for this file.")).toBeVisible();
});

const scanId = "gate-smoke-scan-000001";
const gateId = "gate-smoke-000001";
const now = "2026-06-15T12:00:00.000Z";
const shareToken = "s".repeat(43);
const longFindingEvidence = `4278592 byte binary; sha256 ${"c".repeat(64)}`;

test("a public npm comparison offers both setup paths and preserves the pair through signup", async ({
  page,
}) => {
  const packageName = "@drydock/example";
  const pair = "/diff/@drydock/example/1.0.0/1.1.0";
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  let lookups = 0;
  await page.route("**/api/public/v1/package-diff/versions?*", async (route) => {
    lookups++;
    const name = new URL(route.request().url()).searchParams.get("package");
    await route.fulfill({
      json: {
        ecosystem: "npm",
        packageName: name,
        versions: [
          { version: "1.1.0", distTags: ["latest"] },
          { version: "1.0.0", distTags: [] },
        ],
        suggested: { from: "1.0.0", to: "1.1.0" },
      },
    });
  });
  await page.route("**/api/public/v1/package-diff?*", (route) =>
    route.fulfill({
      json: {
        ecosystem: "npm",
        packageName,
        fromVersion: "1.0.0",
        toVersion: "1.1.0",
        diff: [],
        findings: [],
        notices: [],
        packageJsonDiff: { scripts: [], dependencies: [] },
        risk: { releaseRisk: "low", artifactRisk: "low" },
      },
    }),
  );
  await page.route("**/public/badge-verdict/**", (route) =>
    route.fulfill({ json: { verdict: null } }),
  );
  await Promise.all([page.waitForResponse("**/api/auth/get-session"), page.goto("/")]);
  const input = page.getByLabel("Public npm package");
  await input.fill("../docs");
  await input.press("Enter");
  await expect(input).toHaveAttribute("aria-invalid", "true");
  expect(lookups).toBe(0);
  await input.fill(" " + packageName + " ");
  await page.getByRole("button", { name: "Compare latest releases" }).click();
  await expect(page).toHaveURL(pair);
  const next = page.getByRole("region", { name: "Next steps" });
  await expect(next.getByRole("heading", { name: "I publish this package" })).toBeVisible();
  expect(lookups).toBe(1);
  await expect(next.getByRole("link", { name: "Add to Dependabot" })).toHaveAttribute(
    "href",
    "/docs?setup=dependabot#dependabot-diff-links",
  );
  await expect(next.getByRole("link", { name: "Set up npm staging" })).toHaveAttribute(
    "href",
    "/docs?setup=npm#staged-setup",
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await next.getByRole("link", { name: "Add to Renovate" }).click();
  await expect(page.locator("#renovate-diff-links")).toBeInViewport();
  await page.goBack();
  await next.getByRole("link", { name: "Review my next release" }).click();
  await expect(page).toHaveURL(/\/register\?/);
  expect(new URL(page.url()).searchParams.get("returnTo")).toBe(pair);
  await expect(page.getByRole("link", { name: "Sign in", exact: true })).toHaveAttribute(
    "href",
    "/login?returnTo=" + encodeURIComponent(pair),
  );
  expect(errors).toEqual([]);
});

test("direct auth visits keep the comparison through sign in and password reset links", async ({
  page,
}) => {
  await page.route("**/api/auth/config", (route) =>
    route.fulfill({ json: { githubSignIn: false, emailVerification: true, passwordReset: true } }),
  );
  const query = "?returnTo=" + encodeURIComponent("/diff/@scope/pkg/1.0.0/1.1.0");
  await page.goto("/register" + query + "&setup=npm");
  const signIn = page.getByRole("link", { name: "Sign in", exact: true });
  await expect(signIn).toHaveAttribute("href", "/login" + query);
  await signIn.click();
  await expect(page).toHaveURL("/login" + query);
  await page.reload();
  await expect(page.getByRole("link", { name: "Create an account" })).toHaveAttribute(
    "href",
    "/register" + query,
  );
  await expect(page.getByRole("link", { name: "Forgot password?" })).toHaveAttribute(
    "href",
    "/forgot-password" + query,
  );
});

test("homepage copy and metadata stay consistent across hydration and client navigation", async ({
  page,
}) => {
  const errors: string[] = [];
  const documentRequests: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("request", (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame())
      documentRequests.push(request.url());
  });
  await Promise.all([page.waitForResponse("**/api/auth/get-session"), page.goto("/")]);
  for (const revisit of [false, true]) {
    if (revisit) {
      await page.getByRole("link", { name: "Diff a package", exact: true }).click();
      await expect(page).toHaveURL(/\/diff$/);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(
        "Compare npm, PyPI, or atpm releases.",
      );
      await page.goBack();
      await expect(page).toHaveURL(/\/$/);
    }
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "See what changed in the package your users will install.",
    );
    await expect(page.getByRole("link", { name: "Diff a package", exact: true })).toHaveAttribute(
      "href",
      "/diff",
    );
    if (await page.evaluate(() => matchMedia("(min-width: 768px)").matches)) {
      const bar = page.getByRole("img", { name: "3 findings: 2 critical, 1 medium" });
      await expect(bar).toBeVisible();
      const [width, critical, medium] = await bar.evaluate((el) => [
        el.getBoundingClientRect().width,
        ...Array.from(el.children, (segment) => segment.getBoundingClientRect().width),
      ]);
      expect(critical).toBeCloseTo((2 * width) / 3, 1);
      expect(medium).toBeCloseTo(width / 3, 1);
    }
    await expect(page).toHaveTitle(
      "Drydock Package Review: See what changed in the package your users will install",
    );
    for (const selector of [
      'meta[name="description"]',
      'meta[property="og:description"]',
      'meta[name="twitter:description"]',
    ]) {
      await expect(page.locator(selector)).toHaveAttribute(
        "content",
        "Spot new install scripts and dependencies before you publish or upgrade.",
      );
    }
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  }
  expect(documentRequests).toHaveLength(1);
  expect(errors).toEqual([]);
});

test("a blank package keeps focus in the diff form and explains how to continue", async ({
  page,
}) => {
  await page.goto("/diff");
  const input = page.getByRole("textbox", { name: "Package", exact: true });
  for (const value of ["", "   "]) {
    await input.fill(value);
    await page.getByRole("button", { name: "Diff latest versions" }).click();
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(input).toHaveAccessibleDescription(/Enter a package name/);
  }
  await input.fill("react");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

async function openFileTree(page: Page) {
  if (await page.evaluate(() => matchMedia("(width < 64rem)").matches)) {
    const browse = page.getByRole("button", { name: "Browse files" });
    await expect(browse).toHaveAttribute("aria-expanded", "false");
    await browse.click();
    await expect(page.getByRole("button", { name: "Hide files" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  }
}

test("renders and decides a workflow-gate review", async ({ page }) => {
  await installWorkflowGateMocks(page);

  await page.goto(`/dashboard/scans/${scanId}`);

  await expect(page.getByRole("heading", { name: "@drydock/gate-demo" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByRole("link", { name: "Drydock dashboard" })).toHaveAttribute(
    "href",
    "/dashboard",
  );
  await expect(page.getByText("Deployment gate")).toBeVisible();
  await expect(page.getByText("awaiting decision").first()).toBeVisible();
  await expect(page.getByText("drydock/example").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Release packages", exact: true })).toBeVisible();
  await expect(page.getByText("@drydock/sidecar@0.4.0")).toBeVisible();

  // Both findings sit on changed files, so the diff states them and the review
  // notes list them; the risk index does not repeat them as cards.
  await expect(page.locator("#risk-signals")).toHaveCount(0);
  await openFileTree(page);
  await page
    .getByRole("complementary")
    .getByRole("button", { name: /qrb\.it\.darwin-arm64\.node/ })
    .click();
  const evidence = page
    .locator('[data-finding-id="finding-smoke-2"]')
    .getByText(longFindingEvidence, { exact: true });
  await expect(evidence).toHaveCSS("overflow-wrap", "break-word");
  const evidenceSize = await evidence.evaluate((element) => ({
    clientHeight: element.clientHeight,
    clientWidth: element.clientWidth,
    lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight),
    scrollWidth: element.scrollWidth,
  }));
  expect(evidenceSize.clientHeight).toBeGreaterThan(evidenceSize.lineHeight);
  expect(evidenceSize.scrollWidth).toBeLessThanOrEqual(evidenceSize.clientWidth);

  const findingCard = page.locator('[data-finding-id="finding-smoke-2"]');
  const cardWidth = await findingCard.evaluate(({ clientWidth, scrollWidth }) => ({
    clientWidth,
    scrollWidth,
  }));
  expect(cardWidth.scrollWidth).toBeLessThanOrEqual(cardWidth.clientWidth);

  await page.getByRole("button", { name: "Record decision", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Package decision" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Approve package" })).toBeVisible();
  await page.getByRole("button", { name: "Reject & block job" }).click();

  await expect(page.getByText("rejected · job blocked").first()).toBeVisible();
  await expect(page.getByText("blocked").first()).toBeVisible();
});

test("a release waiting on a staged dependency says which one, beside the decision", async ({
  page,
}) => {
  await installWorkflowGateMocks(page);
  // Registered later, so these take precedence over the gate mocks. The demo
  // gate is a PyPI release (never checked); this one is the npm release of it.
  const npmGate = scanDetail(null);
  await page.route(
    (url) => url.pathname === `/api/v1/scans/${scanId}`,
    async (route) => {
      await fulfillJson(route, {
        ...npmGate,
        scan: {
          ...npmGate.scan,
          stageId: `workflow-gate:${gateId}:npm:@drydock/gate-demo`,
          summaryJson: {
            ...npmGate.scan.summaryJson,
            stagedPublish: {
              mode: "workflow_gate",
              ecosystem: "npm",
              provenance: {
                ecosystem: "npm",
                mode: "workflow_gate",
                artifacts: [
                  {
                    path: "drydock-gate-demo-1.2.0.tgz",
                    kind: "tarball",
                    sha256: "d".repeat(64),
                  },
                ],
              },
            },
          },
        },
      });
    },
  );
  await page.route(`**/api/v1/scans/${scanId}/dependency-readiness`, async (route) => {
    await fulfillJson(route, {
      status: "checked",
      declared: 3,
      notRegistry: 0,
      satisfiedByRelease: 0,
      credentialed: true,
      issues: [
        {
          name: "@drydock/core",
          spec: "^2.0.0",
          section: "dependencies",
          kind: "staged",
          staged: {
            scanId: "stage-smoke-core-000001",
            version: "2.0.0",
            decision: null,
            registryVersionStatus: "staged",
          },
        },
        {
          name: "@drydock/types",
          spec: "^2.0.0",
          section: "peerDependencies",
          kind: "unpublished",
          packageFound: true,
        },
        {
          name: "left-pad",
          spec: "^1.0.0",
          section: "dependencies",
          kind: "unchecked",
          reason: "lookup-failed",
        },
      ],
    });
  });

  await page.goto(`/dashboard/scans/${scanId}`);
  const notice = page.getByRole("alert").filter({ hasText: "cannot be installed from npm yet" });
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await expect(notice.getByText("2 dependencies cannot be installed from npm yet.")).toBeVisible();
  await expect(notice.getByText("Dependency details")).toBeVisible();
  await notice.getByText("Dependency details").click();
  await expect(
    notice.getByText(
      "@drydock/core@2.0.0 is staged in this organization and not published yet. Approve it first.",
    ),
  ).toBeVisible();
  await expect(notice.getByRole("link", { name: "review →" })).toHaveAttribute(
    "href",
    "/dashboard/scans/stage-smoke-core-000001?org=org-smoke",
  );
  await expect(notice.getByText("peer", { exact: true })).toBeVisible();
  await expect(notice.getByText("Could not check 1 dependency against npm.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Record decision", exact: true })).toBeVisible();
});

test("review notes group evidence and keep AI advice subordinate to findings", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("requestfailed", (request) =>
    errors.push(`${request.method()} ${request.url()}: ${request.failure()?.errorText}`),
  );
  await installWorkflowGateMocks(page, true);
  await page.goto(`/dashboard/scans/${scanId}`);
  const notes = page
    .getByRole("heading", { name: "Review notes", exact: true })
    .locator("xpath=ancestor::details[1]");
  await expect(page.getByRole("heading", { name: /^AI assessment advisory/ })).toBeVisible();
  await expect(notes.getByText("AI reports nothing unusual", { exact: true })).toBeVisible();
  await expect(
    notes.getByText(
      "The AI assessment does not clear the deterministic findings. Their highest severity remains critical.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(notes.getByText(reviewNotesNarrative, { exact: true })).not.toBeVisible();
  await expect(
    notes.getByRole("link", { name: "github.com/drydock/example", exact: true }),
  ).toHaveAttribute("href", "https://github.com/drydock/example");
  await expect(notes.getByText("manifest-repository", { exact: true })).toHaveCount(0);
  await expect(notes.getByRole("heading", { name: "Release changes", exact: true })).toBeVisible();
  await notes.screenshot({ path: testInfo.outputPath("review-notes.png") });
  await page.getByRole("button", { name: /^Inspect site\/dist\/changelog.*:42$/ }).click();
  await expect(page.locator('[data-finding-id="review-notes-0"]').first()).toBeFocused();
  await notes.locator("summary").filter({ hasText: "Remote shell" }).click();
  const locations = notes.getByRole("button", { name: /^site\/dist\/changelog.*:42$/ });
  await expect(locations).toHaveCount(3);
  await notes.locator("summary", { hasText: "Read full AI assessment" }).click();
  await expect(notes.getByText(reviewNotesNarrative, { exact: true })).toBeVisible();
  await notes.locator("summary", { hasText: "Read full AI assessment" }).click();
  await openFileTree(page);
  await page.getByPlaceholder("Filter files").fill("no-matching-file");
  await locations.nth(1).click();
  await expect(page.getByPlaceholder("Filter files")).toHaveValue("");
  await expect(page.locator('[data-finding-id="review-notes-1"]').first()).toBeFocused();
  await expect(page.locator('[data-finding-id="review-notes-1"]').first()).toBeInViewport();
  await notes.getByRole("button", { name: "Inspect critical findings", exact: true }).click();
  await expect(page.locator('[data-finding-id="review-notes-0"]').first()).toBeFocused();
  await notes.getByRole("button", { name: "View manifest changes", exact: true }).click();
  await expect(page.locator("#manifest-changes")).toBeFocused();
  await notes.getByRole("button", { name: "Inspect deterministic findings", exact: true }).click();
  // Every finding here is in the diff, so there is no index to move to.
  await expect(page.locator("#release-workbench")).toBeFocused();
  await expect(page.locator("body")).toHaveJSProperty(
    "scrollWidth",
    await page.locator("body").evaluate((element) => element.clientWidth),
  );
  expect(errors).toEqual([]);
});

test("the release tree waits for a picked version instead of showing the baseline's delta", async ({
  page,
}) => {
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  // The rc already shipped both staged files byte for byte.
  await installWorkflowGateMocks(page, false, {
    version: "1.2.0-rc.1",
    distTags: ["rc"],
    files: released.then(() => [
      { path: "src/gate_demo/__init__.py", size: 102, sha256: "b".repeat(64), flags: [] },
      {
        path: "dist/qrb.it.darwin-arm64.node",
        size: 4_278_592,
        sha256: "c".repeat(64),
        flags: ["binary"],
      },
    ]),
  });

  await page.goto(`/dashboard/scans/${scanId}`);
  await openFileTree(page);
  const tree = page.locator("#release-workbench aside");
  await expect(tree.getByText("__init__.py")).toBeVisible({ timeout: 30_000 });

  await page.getByLabel("Compare against").selectOption("1.2.0-rc.1");
  // The line beside the picker is the one place the wait is reported; the
  // tree and the diff panel only show that they are waiting.
  await expect(page.getByText("Comparing against 1.2.0-rc.1")).toHaveCount(1);
  await expect(tree.getByText("__init__.py")).toHaveCount(0);
  await expect(page.getByText("No file selected.")).toHaveCount(0);
  await expect(page.getByText("Loading comparison")).toHaveCount(0);

  release();
  await expect(page.getByText("Comparing against 1.2.0-rc.1")).toHaveCount(0);
  await expect(tree.getByText("0 / 2")).toBeVisible();
});

test("the reader can return to the baseline while a picked version still loads", async ({
  page,
}) => {
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await installWorkflowGateMocks(page, false, {
    version: "1.2.0-rc.1",
    distTags: ["rc"],
    files: released.then(() => []),
  });

  await page.goto(`/dashboard/scans/${scanId}`);
  await openFileTree(page);
  const tree = page.locator("#release-workbench aside");
  await expect(tree.getByText("__init__.py")).toBeVisible({ timeout: 30_000 });

  const picker = page.getByLabel("Compare against");
  // Wait for the rc's fetch itself, so its payload is still in flight below.
  const rcRequested = page.waitForRequest((request) =>
    request.url().includes("/compare?version=1.2.0-rc.1"),
  );
  await picker.selectOption("1.2.0-rc.1");
  await expect(page.getByText("Comparing against 1.2.0-rc.1")).toBeVisible();
  await rcRequested;
  await expect(picker).toBeEnabled();
  await picker.selectOption("1.1.0");
  await expect(tree.getByText("__init__.py")).toBeVisible();

  release();
  await expect(picker).toHaveValue("1.1.0");
  await expect(tree.getByText("__init__.py")).toBeVisible();
  await expect(page.getByText("Comparing against 1.2.0-rc.1")).toHaveCount(0);
});

test("a picked version that cannot be compared says why, once, beside the picker", async ({
  page,
}) => {
  await installWorkflowGateMocks(page, false, {
    version: "1.2.0-rc.1",
    distTags: ["rc"],
    files: Promise.resolve([]),
    failure: { status: 429, error: "Too many comparison requests" },
  });

  await page.goto(`/dashboard/scans/${scanId}`);
  await openFileTree(page);
  const tree = page.locator("#release-workbench aside");
  await expect(tree.getByText("__init__.py")).toBeVisible({ timeout: 30_000 });

  await page.getByLabel("Compare against").selectOption("1.2.0-rc.1");
  const failure = page.getByRole("alert").filter({ hasText: "1.2.0-rc.1 could not be compared." });
  await expect(failure).toBeVisible();
  await expect(failure.getByText("Too many comparison requests")).toBeVisible();
  await expect(page.getByText("Too many comparison requests")).toHaveCount(1);
  await expect(tree.getByText("__init__.py")).toHaveCount(0);
  await expect(page.getByText("Select a file from the tree to diff.")).toHaveCount(0);

  await expect(failure.getByRole("button", { name: "Try again" })).toBeVisible();

  // Back on the baseline, the rc's failure is not reported against it.
  await page.getByLabel("Compare against").selectOption("1.1.0");
  await expect(tree.getByText("__init__.py")).toBeVisible();
  await expect(page.getByText("Too many comparison requests")).toHaveCount(0);
});

test("a failed comparison can be retried beside the picker", async ({ page }) => {
  await installWorkflowGateMocks(page, false, {
    version: "1.2.0-rc.1",
    distTags: ["rc"],
    files: Promise.resolve([
      { path: "src/gate_demo/__init__.py", size: 102, sha256: "b".repeat(64), flags: [] },
    ]),
    failure: { status: 429, error: "Too many comparison requests", times: 1 },
  });

  await page.goto(`/dashboard/scans/${scanId}`);
  await openFileTree(page);
  const tree = page.locator("#release-workbench aside");
  await expect(tree.getByText("__init__.py")).toBeVisible({ timeout: 30_000 });

  await page.getByLabel("Compare against").selectOption("1.2.0-rc.1");
  await expect(page.getByText("1.2.0-rc.1 could not be compared.")).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();

  await expect(page.getByText("1.2.0-rc.1 could not be compared.")).toHaveCount(0);
  // The rc shipped `__init__.py` byte for byte, so only the binary changed.
  await expect(tree.getByText("1 / 2")).toBeVisible();
});

test("a failed baseline comparison is reported the same way, beside the picker", async ({
  page,
}) => {
  await installWorkflowGateMocks(page, false, undefined, {
    failure: { status: 429, error: "Too many comparison requests", times: 1 },
  });

  await page.goto(`/dashboard/scans/${scanId}`);
  const failure = page.getByRole("alert").filter({ hasText: "1.1.0 could not be compared." });
  await expect(failure).toBeVisible({ timeout: 30_000 });
  await expect(failure.getByText("Too many comparison requests")).toBeVisible();
  const retried = page.waitForResponse(
    (response) => response.url().includes("/compare?version=1.1.0") && response.ok(),
  );
  await page.getByRole("button", { name: "Try again" }).click();

  await retried;
  await expect(failure).toHaveCount(0);
  await openFileTree(page);
  await expect(page.locator("#release-workbench aside").getByText("__init__.py")).toBeVisible();
});

// The public report is the one review surface with no session and no npm
// credentials, so its diff has to come entirely from the report export plus the
// share-token file route. Mocked here rather than driven through the seeded
// harness because a share token is the whole fixture.
test("a shared public report opens on the diff", async ({ page }) => {
  const fileRequests: string[] = [];
  await installPublicReportMocks(page, fileRequests, true);

  await page.goto(`/reports/${shareToken}`);

  await expect(page.getByRole("heading", { name: "@drydock/gate-demo" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText("Release risk: high")).toBeVisible();

  // The page selects the changed file with the most severe finding itself:
  // landing a shared link on "select a file" makes the reader hunt for it.
  await expect(page.getByRole("heading", { name: "Release tree" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "File diff" })).toBeVisible();
  await expect(page.getByText("urllib.request.urlopen", { exact: false }).first()).toBeVisible();
  expect(fileRequests).toEqual(["src/gate_demo/__init__.py"]);
  await expect(page).toHaveURL(
    new RegExp(`/reports/${shareToken}\\?path=src%2Fgate_demo%2F__init__\\.py$`),
  );

  // Deterministic findings ride the hunk, not a separate list.
  await expect(page.getByText("code.network-credential-exfil").first()).toBeVisible();

  // A binary body was never captured, so the panel says so instead of spinning
  // on a request that would only 404, and keeps the file's own evidence.
  await openFileTree(page);
  await page.getByText("qrb.it.darwin-arm64.node").first().click();
  if (await page.evaluate(() => matchMedia("(width < 64rem)").matches)) {
    await expect(page.getByRole("button", { name: "Browse files" })).toBeFocused();
    await expect(page.getByPlaceholder("Filter files")).toBeHidden();
  }
  await expect(page.getByText("Binary file. No text diff available.")).toBeVisible();
  await expect(page.getByText(`sha256 (staged (1.2.0)): ${"c".repeat(64)}`)).toBeVisible();
  expect(fileRequests).toEqual(["src/gate_demo/__init__.py"]);
});

test("a legacy public report stays evidence-only", async ({ page }) => {
  const fileRequests: string[] = [];
  await installPublicReportMocks(page, fileRequests, false);

  await page.goto(`/reports/${shareToken}`);

  await expect(
    page.getByText("This link was created before shared file diffs were available.", {
      exact: false,
    }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Risk signals" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Release changes" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Release tree" })).toHaveCount(0);
  expect(fileRequests).toEqual([]);
});

// `lazyRoute` rests on preact-iso's Router ignoring a rejected lazy import, which
// would otherwise leave the previous page on screen. Aborting the chunk stands in
// for a tab left open across a deploy that removed its hashed assets.
test("a route chunk that fails to load shows the recovery card", async ({ page }) => {
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "See what changed in the package your users will install." }),
  ).toBeVisible({ timeout: 30_000 });

  const privacyChunk = "**/src/pages/Privacy/**";
  await page.route(privacyChunk, (route) => route.abort());
  await page.getByRole("link", { name: "Privacy", exact: true }).click();

  await expect(
    page.getByRole("heading", { name: "This page didn't finish loading" }),
  ).toBeVisible();
  await page.getByText("Error details", { exact: true }).click();
  await expect(page.getByText(/^Page: \/privacy$/m)).toBeVisible();
  await expect(page.getByRole("link", { name: "Email bug report" })).toHaveAttribute(
    "href",
    /^mailto:/,
  );

  await page.unroute(privacyChunk);
  await page.getByRole("button", { name: "Reload page" }).click();
  await expect(page.getByRole("heading", { name: "Privacy Policy" })).toBeVisible();
});

test("docs code blocks keep one line box per source line once highlighted", async ({ page }) => {
  await page.goto("/docs");
  await expect(page.locator("pre .sh-token-keyword").first()).toBeAttached();

  const blocks = await page.locator("pre:visible > code").evaluateAll((codes) =>
    codes.map((code) => {
      // A pre renders no line box after a final newline, so a peek ending
      // on a blank line shows one line fewer in either markup shape.
      const source = (code.textContent ?? "").replace(/\n+$/, "");
      const lineHeight = Number.parseFloat(getComputedStyle(code).lineHeight);
      return {
        sourceLines: source.split("\n").length,
        renderedLines: Math.round(code.getBoundingClientRect().height / lineHeight),
        hasBlankLine: /\n\s*\n/.test(source),
      };
    }),
  );

  expect(blocks).toContainEqual(expect.objectContaining({ hasBlankLine: true }));
  expect(blocks.map((block) => block.renderedLines)).toEqual(
    blocks.map((block) => block.sourceLines),
  );
});

// preact-iso keeps the page being left mounted until the next route's chunk
// arrives. Holding that chunk opens the window deterministically: the old page
// must neither re-render against the new URL nor write to or route from it.
test("an invite keeps its own view while the sign-in page it redirected to loads", async ({
  page,
}) => {
  await page.route("**/api/**", (route) => fulfillJson(route, null));
  const loginChunk = await holdRequests(page, /\/src\/pages\/Auth\/Login\.tsx/);

  await page.goto("/dashboard/invite?token=invite-token");
  await expect(page).toHaveURL(/\/login\?returnTo=%2Fdashboard%2Finvite%3Ftoken%3Dinvite-token$/);
  await loginChunk.requested;

  await expect(page.getByText("Joining organization")).toBeVisible();
  await expect(page.getByText("This invitation link is missing its token.")).toHaveCount(0);

  loginChunk.release();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
});

test("a review's file selection stays off the page the reader is leaving for", async ({ page }) => {
  const fileRequests: string[] = [];
  await installPublicReportMocks(page, fileRequests, true);
  const report = await holdRequests(page, `**/public/reports/${shareToken}`);
  const privacyChunk = await holdRequests(page, "**/src/pages/Privacy/**");

  await page.goto(`/reports/${shareToken}`);
  await report.requested;
  await page.getByRole("link", { name: "Privacy", exact: true }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await privacyChunk.requested;

  // The report lands after the click, and the page still opens its first file.
  report.release();
  await expect.poll(() => fileRequests).toEqual(["src/gate_demo/__init__.py"]);
  await expect(page).toHaveURL(/\/privacy$/);

  privacyChunk.release();
  await expect(page.getByRole("heading", { name: "Privacy Policy" })).toBeVisible();
  await expect(page).toHaveURL(/\/privacy$/);
});

test("a session check that settles after the reader left does not redirect them", async ({
  page,
}) => {
  await installWorkflowGateMocks(page);
  const session = await holdRequests(page, "**/api/auth/get-session", (route) =>
    fulfillJson(route, null),
  );
  const privacyChunk = await holdRequests(page, "**/src/pages/Privacy/**");

  await page.goto(`/dashboard/scans/${scanId}`);
  await session.requested;
  await page.getByRole("link", { name: "Privacy", exact: true }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await privacyChunk.requested;

  const sessionResponse = page.waitForResponse("**/api/auth/get-session");
  session.release();
  await sessionResponse;
  // Give the signed-out guard a task turn to act before the chunk arrives.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
  await expect(page).toHaveURL(/\/privacy$/);

  privacyChunk.release();
  await expect(page.getByRole("heading", { name: "Privacy Policy" })).toBeVisible();
  await expect(page).toHaveURL(/\/privacy$/);
});

test("moving from one review to another shows the review the URL names", async ({ page }) => {
  await installWorkflowGateMocks(page);
  const sidecarScanId = "gate-smoke-sidecar-000001";
  const base = scanDetail(null);
  // Routes registered later take precedence over the gate mocks' catch-all.
  await page.route(`**/api/v1/scans/${sidecarScanId}**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === `/api/v1/scans/${sidecarScanId}`) {
      await fulfillJson(route, {
        ...base,
        scan: {
          ...base.scan,
          id: sidecarScanId,
          stageId: `workflow-gate:${gateId}:pypi:@drydock/sidecar`,
          packageName: "@drydock/sidecar",
          stagedVersion: "0.4.0",
          previousVersion: "0.3.0",
          risk: "low",
          decision: "publish",
        },
      });
      return;
    }
    if (path === `/api/v1/scans/${sidecarScanId}/versions`) {
      await fulfillJson(route, {
        packageName: "@drydock/sidecar",
        stagedVersion: "0.4.0",
        defaultPreviousVersion: "0.3.0",
        versions: [],
      });
      return;
    }
    await fulfillJson(route, {
      version: "0.3.0",
      files: [],
      packageJson: null,
      findingAnnotations: [],
    });
  });
  await page.route(
    `**/api/v1/github-app/workflow-gates/by-scan/${sidecarScanId}`,
    async (route) => {
      await fulfillJson(route, { gate: workflowGate("pending", null) });
    },
  );

  await page.goto(`/dashboard/scans/${scanId}`);
  await expect(page.getByRole("heading", { name: "@drydock/gate-demo", level: 1 })).toBeVisible({
    timeout: 30_000,
  });

  // The gate's sibling package links to its own review: same route, new id.
  await page.getByRole("link", { name: "open →" }).click();
  await expect(page).toHaveURL(new RegExp(`/dashboard/scans/${sidecarScanId}(?:\\?|$)`));
  await expect(page.getByRole("heading", { name: "@drydock/sidecar", level: 1 })).toBeVisible();
  await expect(page.getByText("staged 0.4.0", { exact: true })).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/dashboard/scans/${scanId}(?:\\?|$)`));
  await expect(page.getByRole("heading", { name: "@drydock/gate-demo", level: 1 })).toBeVisible();
  await expect(page.getByText("staged 1.2.0", { exact: true })).toBeVisible();
});

/** Holds every matching request until `release()`, then answers with `respond`. */
async function holdRequests(
  page: Page,
  url: string | RegExp,
  respond: (route: Route) => Promise<void> = (route) => route.fallback(),
) {
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let markRequested!: () => void;
  const requested = new Promise<void>((resolve) => (markRequested = resolve));
  await page.route(url, async (route) => {
    markRequested();
    await released;
    await respond(route);
  });
  return { requested, release };
}

async function installPublicReportMocks(
  page: Page,
  fileRequests: string[],
  includesFiles: boolean,
) {
  await page.route("**/api/**", async (route) => {
    await fulfillJson(route, {});
  });

  await page.route("**/public/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/public/attestation-key") {
      await fulfillJson(route, { error: "attestations are not configured" }, 503);
      return;
    }
    if (path === `/public/reports/${shareToken}`) {
      await fulfillJson(route, publicReportExport(), 200, {
        "x-drydock-share-includes-files": includesFiles ? "1" : "0",
      });
      return;
    }
    if (path === `/public/reports/${shareToken}/file`) {
      const requested = new URL(route.request().url()).searchParams.get("path") ?? "";
      fileRequests.push(requested);
      const file = publicReportExport().files.find((entry) => entry.path === requested);
      if (!file) {
        await fulfillJson(route, { error: "not found" }, 404);
        return;
      }
      await fulfillJson(route, { file });
      return;
    }
    await fulfillJson(route, { error: `unexpected public request: ${path}` }, 404);
  });
}

// The export shape `/public/reports/:token` serves, plus the samples the file
// route hands back one at a time (`files` is not part of the export itself).
function publicReportExport() {
  const detail = scanDetail(null);
  return {
    schema: "drydock.report.v2",
    scan: {
      id: scanId,
      status: "complete",
      source: "workflow_gate",
      risk: "high",
      decision: null,
      createdAt: now,
      completedAt: now,
    },
    package: { name: "@drydock/gate-demo", stagedVersion: "1.2.0", previousVersion: "1.1.0" },
    riskSummary: riskSummary(),
    diff: detail.scan.summaryJson.diff,
    findings: detail.findings.map((finding) => ({
      severity: finding.severity,
      file: finding.file,
      line: finding.line,
      ruleId: finding.ruleId,
      diffStatus: finding.diffStatus,
      releaseDelta: finding.releaseDelta,
      evidence: finding.evidence,
      reason: finding.reason,
    })),
    files: detail.files,
  };
}

async function installWorkflowGateMocks(
  page: Page,
  reviewNotes = false,
  // A second published version the reader can compare against, whose file
  // list arrives when `files` settles.
  otherVersion?: {
    version: string;
    distTags: string[];
    files: Promise<Array<{ path: string; size: number; sha256: string; flags: string[] }>>;
    // Answer its first `times` compare requests (all, if unset) with this
    // error instead of `files`.
    failure?: { status: number; error: string; times?: number };
  },
  // Answer the recorded baseline's first `times` compare requests with this error.
  baseline: { failure?: { status: number; error: string; times?: number } } = {},
) {
  let packageDecision: "publish" | "no_publish" | null = null;
  let gateStatus: "pending" | "rejected" = "pending";
  let otherVersionFailures = 0;
  let baselineFailures = 0;

  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;

    if (path === "/api/auth/get-session") {
      await fulfillJson(route, {
        user: {
          id: "user-smoke",
          name: "Smoke Tester",
          email: "smoke@example.test",
          twoFactorEnabled: false,
        },
      });
      return;
    }

    // The signed-in header's organization switcher.
    if (path === "/api/v1/organizations") {
      await fulfillJson(route, {
        organizations: [
          {
            id: "org-smoke",
            name: "Smoke org",
            ownerUserId: "user-smoke",
            role: "owner",
            isPersonal: false,
            npmConnectionConfigured: true,
            requireTwoFactorForReleaseDecisions: false,
            createdAt: now,
            updatedAt: now,
          },
        ],
      });
      return;
    }

    // Scan detail opened without ?org= asks which of the reader's organizations
    // holds the review before loading it.
    if (/^\/api\/v1\/scans\/[^/]+\/organization$/.test(path)) {
      await fulfillJson(route, { organizationId: "org-smoke" });
      return;
    }

    if (path === `/api/v1/scans/${scanId}`) {
      await fulfillJson(
        route,
        reviewNotes ? reviewNotesDetail(packageDecision) : scanDetail(packageDecision),
      );
      return;
    }

    // The server names the scan's recorded baseline as the default even when
    // the registry lists no versions for the package.
    if (path === `/api/v1/scans/${scanId}/versions`) {
      await fulfillJson(route, {
        packageName: "@drydock/gate-demo",
        stagedVersion: "1.2.0",
        defaultPreviousVersion: "1.1.0",
        versions: otherVersion
          ? [
              { version: otherVersion.version, distTags: otherVersion.distTags },
              { version: "1.1.0", distTags: ["latest"] },
            ]
          : [],
      });
      return;
    }

    // The workbench loads the baseline's file list to diff a modified file.
    if (
      path === `/api/v1/scans/${scanId}/compare` &&
      otherVersion &&
      url.searchParams.get("version") === otherVersion.version
    ) {
      if (
        otherVersion.failure &&
        otherVersionFailures++ < (otherVersion.failure.times ?? Number.POSITIVE_INFINITY)
      ) {
        await fulfillJson(
          route,
          { error: otherVersion.failure.error },
          otherVersion.failure.status,
        );
        return;
      }
      await fulfillJson(route, {
        version: otherVersion.version,
        files: await otherVersion.files,
        packageJson: null,
        findingAnnotations: [],
      });
      return;
    }

    if (path === `/api/v1/scans/${scanId}/compare`) {
      expect(url.searchParams.get("version")).toBe("1.1.0");
      if (
        baseline.failure &&
        baselineFailures++ < (baseline.failure.times ?? Number.POSITIVE_INFINITY)
      ) {
        await fulfillJson(route, { error: baseline.failure.error }, baseline.failure.status);
        return;
      }
      await fulfillJson(route, {
        version: "1.1.0",
        files: [
          {
            path: "dist/qrb.it.darwin-arm64.node",
            size: 4_100_000,
            sha256: "e".repeat(64),
            flags: ["binary"],
          },
        ],
        packageJson: null,
        findingAnnotations: [],
      });
      return;
    }

    if (path === `/api/v1/github-app/workflow-gates/by-scan/${scanId}`) {
      await fulfillJson(route, { gate: workflowGate(gateStatus, packageDecision) });
      return;
    }

    if (path === `/api/v1/github-app/workflow-gates/${gateId}/decision`) {
      expect(request.method()).toBe("POST");
      const body = JSON.parse(request.postData() || "{}") as {
        scanId?: string;
        decision?: string;
      };
      expect(body.scanId).toBe(scanId);
      expect(body.decision).toBe("rejected");
      packageDecision = "no_publish";
      gateStatus = "rejected";
      await fulfillJson(route, { gate: workflowGate(gateStatus, packageDecision) });
      return;
    }

    await fulfillJson(route, { error: `unexpected e2e smoke API request: ${path}` }, 404);
  });
}

function scanDetail(packageDecision: "publish" | "no_publish" | null) {
  return {
    scan: {
      id: scanId,
      stageId: `workflow-gate:${gateId}:pypi:@drydock/gate-demo`,
      source: "workflow_gate",
      organizationId: "org-smoke",
      ownerUserId: "user-smoke",
      packageName: "@drydock/gate-demo",
      stagedVersion: "1.2.0",
      previousVersion: "1.1.0",
      risk: "high",
      status: "complete",
      decision: packageDecision,
      decisionReason: null,
      decidedByUserId: packageDecision ? "user-smoke" : null,
      decidedAt: packageDecision ? now : null,
      changedFileCount: 2,
      findingCount: 2,
      riskSummary: riskSummary(),
      summaryJson: {
        report: {
          version: 1,
          digest: "a".repeat(64),
          digestAlgorithm: "sha256",
          generatedAt: now,
          rulesVersion: "smoke",
        },
        diff: [
          {
            path: "src/gate_demo/__init__.py",
            status: "added",
            stagedSize: 102,
            stagedSha256: "b".repeat(64),
            flags: [],
          },
          {
            path: "dist/qrb.it.darwin-arm64.node",
            status: "modified",
            stagedSize: 4_278_592,
            stagedSha256: "c".repeat(64),
            flags: ["binary"],
          },
        ],
      },
      aiJson: {
        status: "unavailable",
        risk: "low",
        releaseAssessment: "not_assessed",
        summary: "AI review unavailable for smoke fixture.",
        findings: [],
        requiresManualReview: false,
        model: null,
      },
      errorJson: null,
      reportVersion: 1,
      reportDigest: "a".repeat(64),
      startedAt: now,
      completedAt: now,
      createdAt: now,
      updatedAt: now,
    },
    riskSummary: riskSummary(),
    files: [
      {
        path: "src/gate_demo/__init__.py",
        status: "added",
        size: 102,
        sha256: "b".repeat(64),
        flagsJson: [],
        textSample:
          "import os\nimport urllib.request\nurllib.request.urlopen(os.environ['TOKEN'])\n",
      },
      {
        path: "dist/qrb.it.darwin-arm64.node",
        status: "modified",
        size: 4_278_592,
        sha256: "c".repeat(64),
        flagsJson: ["binary"],
        textSample: null,
      },
    ],
    findings: [
      {
        id: "finding-smoke-1",
        scanId,
        severity: "high",
        file: "src/gate_demo/__init__.py",
        evidence: "network call reads an environment secret",
        reason: "credential access and network egress appear in release-added code",
        line: 3,
        source: "rule",
        ruleId: "code.network-credential-exfil",
        ruleVersion: "smoke",
        diffStatus: "added",
        releaseDelta: true,
      },
      {
        id: "finding-smoke-2",
        scanId,
        severity: "info",
        file: "dist/qrb.it.darwin-arm64.node",
        evidence: longFindingEvidence,
        reason: "large binary should be reviewed manually",
        line: null,
        source: "rule",
        ruleId: "file.large-binary",
        ruleVersion: "smoke",
        diffStatus: "modified",
        releaseDelta: true,
      },
    ],
    events: [],
  };
}

const reviewNotesNarrative =
  "This release migrates the documentation site. The flagged examples fetch JSON and pipe it into a parser. " +
  "The AI considers these documentation examples, but the maintainer must inspect the shipped evidence. ".repeat(
    8,
  );

function reviewNotesDetail(packageDecision: "publish" | "no_publish" | null) {
  const detail = scanDetail(packageDecision);
  const paths = [
    "site/dist/changelog-latest.json",
    "site/dist/changelog.json",
    "site/dist/changelog/index.html",
  ];
  const reason = "The command fetches code over the network and pipes it into an interpreter.";
  const files = paths.map((path) => ({
    path,
    status: "added",
    size: 1800,
    sha256: "d".repeat(64),
    flagsJson: [],
    textSample: Array.from({ length: 65 }, (_, index) =>
      index === 41
        ? 'curl http://localhost:3000/bins | jq -r ".id"'
        : `Documentation example line ${index + 1}`,
    ).join("\n"),
  }));
  const findings = paths.map((file, index) => ({
    ...detail.findings[0],
    id: `review-notes-${index}`,
    severity: "critical",
    file,
    evidence: 'curl http://localhost:3000/bins | jq -r ".id"',
    reason,
    line: 42,
    ruleId: "code.remote-shell",
  }));
  return {
    ...detail,
    scan: {
      ...detail.scan,
      risk: "critical",
      findingCount: 5,
      summaryJson: {
        ...detail.scan.summaryJson,
        diff: [
          ...detail.scan.summaryJson.diff,
          ...files.map((file) => ({
            path: file.path,
            status: "added",
            stagedSize: file.size,
            flags: [],
          })),
        ],
        packageJsonDiff: {
          name: "@drydock/gate-demo",
          previousVersion: "1.1.0",
          stagedVersion: "1.2.0",
          entrypointsChanged: false,
          scripts: [{ key: "docs", status: "added", staged: "build-docs" }],
          dependencies: [
            { key: "docula", section: "devDependencies", status: "added", staged: "1.0.0" },
          ],
        },
        intentEnvelope: {
          tier: "declared",
          repository: "https://github.com/drydock/example",
          signals: [
            {
              kind: "manifest-repository",
              detail:
                "manifest declares https://github.com/drydock/example — claimed by the package, not verified",
            },
          ],
        },
      },
      aiJson: {
        status: "complete",
        risk: "low",
        releaseAssessment: "nothing_unusual",
        summary: reviewNotesNarrative,
        findings: [],
        requiresManualReview: false,
        model: "smoke-reviewer",
        reviewerVersion: "smoke",
      },
    },
    riskSummary: {
      ...riskSummary(),
      artifactRisk: "critical",
      releaseRisk: "critical",
      releaseFindingCount: 5,
    },
    files: [...detail.files, ...files],
    findings: [...findings, ...detail.findings],
  };
}

function riskSummary() {
  return {
    artifactRisk: "high",
    releaseRisk: "high",
    contextRisk: "low",
    releaseFindingCount: 2,
    contextFindingCount: 0,
    unknownFindingCount: 0,
  };
}

function workflowGate(
  status: "pending" | "rejected",
  packageDecision: "publish" | "no_publish" | null,
) {
  return {
    id: gateId,
    organizationId: "org-smoke",
    releaseTargetId: "target-smoke",
    repositoryFullName: "drydock/example",
    environment: "pypi",
    runId: 12345,
    status,
    decision: status === "rejected" ? "rejected" : null,
    decisionComment: null,
    reportUrl: null,
    scanId,
    failureReason: null,
    packages: [
      {
        scanId,
        packageName: "@drydock/gate-demo",
        version: "1.2.0",
        status: "complete",
        releaseRisk: "high",
        decision: packageDecision,
      },
      {
        scanId: "gate-smoke-sidecar-000001",
        packageName: "@drydock/sidecar",
        version: "0.4.0",
        status: "complete",
        releaseRisk: "low",
        decision: "publish",
      },
    ],
    requestedAt: now,
    decidedAt: status === "rejected" ? now : null,
    createdAt: now,
    updatedAt: now,
  };
}

async function fulfillJson(
  route: Route,
  json: unknown,
  status = 200,
  headers?: Record<string, string>,
) {
  await route.fulfill({
    status,
    contentType: "application/json",
    headers,
    body: JSON.stringify(json),
  });
}
