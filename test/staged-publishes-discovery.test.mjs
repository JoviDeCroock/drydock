import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({
  WorkerEntrypoint: class {},
}));

const dbMock = vi.hoisted(() => ({
  createScanJob: vi.fn(),
  deletePendingScanJob: vi.fn(),
  listExistingScanStageIds: vi.fn(),
  markNpmConnectionUsedIfStale: vi.fn(),
  readNpmPackageClaimAvailability: vi.fn(),
  recordScanEvent: vi.fn(),
  updateNpmConnectionValidation: vi.fn(),
}));
const npmConnectionMock = vi.hoisted(() => ({
  decryptNpmToken: vi.fn(),
  validateNpmCredential: vi.fn(),
}));
const stagedPublishesMock = vi.hoisted(() => ({
  checkStagedPublishAccess: vi.fn(),
  listStagedPublishes: vi.fn(),
  StagedPublishesFetchError: class StagedPublishesFetchError extends Error {},
}));
const scanJobMock = vi.hoisted(() => ({ executeScanJob: vi.fn() }));
const releaseOutcomeMock = vi.hoisted(() => ({ resolveNpmReleaseOutcomes: vi.fn() }));
const enrollmentMock = vi.hoisted(() => ({ enrollStagedReleases: vi.fn(async () => undefined) }));
const exclusionsMock = vi.hoisted(() => ({ listNpmPackageExclusions: vi.fn() }));

vi.mock("../server/db/events.ts", () => dbMock);
vi.mock("../server/db/npm-connections.ts", () => dbMock);
vi.mock("../server/db/scans.ts", () => dbMock);
vi.mock("../server/db/scan-jobs.ts", () => dbMock);
vi.mock("../server/db/package-claims.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  ...exclusionsMock,
}));
vi.mock("../server/lib/ecosystems/npm/connection.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  ...npmConnectionMock,
}));
vi.mock("../server/lib/ecosystems/npm/staged-publishes.ts", () => stagedPublishesMock);
vi.mock("../server/lib/scan/job.ts", () => scanJobMock);
vi.mock("../server/lib/ecosystems/npm/publication-auto-enrollment.ts", () => enrollmentMock);
vi.mock("../server/lib/ecosystems/npm/release-outcome.ts", () => releaseOutcomeMock);

const {
  createStageStartCoordinator,
  ensureUsableNpmConnection,
  discoverAndQueueStagedPublishes,
  InvalidNpmConnectionError,
  isNpmConnectionAuthFailure,
  isTransientSweepFailure,
} = await import("../server/lib/ecosystems/npm/staged-publishes-discovery.ts");

const env = { DB: {}, SCAN_QUEUE: { send: vi.fn() } };
const ctx = { waitUntil: vi.fn() };
const db = {};

beforeEach(() => {
  exclusionsMock.listNpmPackageExclusions.mockResolvedValue(new Set());
  dbMock.readNpmPackageClaimAvailability.mockResolvedValue("claimable");
  stagedPublishesMock.checkStagedPublishAccess.mockResolvedValue({
    allowed: true,
    status: 206,
    detail: null,
  });
  npmConnectionMock.decryptNpmToken.mockResolvedValue("npm_secret_token");
  npmConnectionMock.validateNpmCredential.mockResolvedValue({
    ok: true,
    status: "valid",
    capabilities: { registryAuth: true, stagedListAccess: true, registryUrl: "" },
  });
  releaseOutcomeMock.resolveNpmReleaseOutcomes.mockResolvedValue({
    checked: 0,
    resolved: 0,
    statuses: {},
    reminded: 0,
  });
});

afterEach(() => {
  for (const fn of [
    ...Object.values(dbMock),
    ...Object.values(npmConnectionMock),
    ...Object.values(stagedPublishesMock),
    ...Object.values(scanJobMock),
    ...Object.values(releaseOutcomeMock),
    ...Object.values(enrollmentMock),
    ...Object.values(exclusionsMock),
  ]) {
    if (typeof fn?.mockReset === "function") fn.mockReset();
  }
  env.SCAN_QUEUE.send.mockReset();
  ctx.waitUntil.mockReset();
});

describe("ensureUsableNpmConnection token state branching", () => {
  test("returns the decrypted token without revalidating a valid connection", async () => {
    const lastUsedAt = new Date(1_800_000_000_000);
    const result = await ensureUsableNpmConnection({
      db,
      env,
      connection: {
        organizationId: "org_a",
        registryUrl: "https://registry.npmjs.org",
        validationStatus: "valid",
        tokenCiphertext: "x",
        tokenNonce: "y",
        lastUsedAt,
      },
      actorUserId: "user_a",
    });

    expect(result).toEqual({
      token: "npm_secret_token",
      registryUrl: "https://registry.npmjs.org",
      lastUsedAt,
    });
    expect(npmConnectionMock.validateNpmCredential).not.toHaveBeenCalled();
    expect(dbMock.updateNpmConnectionValidation).not.toHaveBeenCalled();
  });

  test("rejects invalid connections without contacting the registry", async () => {
    await expect(
      ensureUsableNpmConnection({
        db,
        env,
        connection: {
          organizationId: "org_a",
          registryUrl: "https://registry.npmjs.org",
          validationStatus: "invalid",
          tokenCiphertext: "x",
          tokenNonce: "y",
        },
        actorUserId: "user_a",
      }),
    ).rejects.toBeInstanceOf(InvalidNpmConnectionError);

    expect(npmConnectionMock.validateNpmCredential).not.toHaveBeenCalled();
  });

  test("validates an unvalidated connection and persists the result on success", async () => {
    const result = await ensureUsableNpmConnection({
      db,
      env,
      connection: {
        organizationId: "org_a",
        registryUrl: "https://registry.npmjs.org",
        validationStatus: "unvalidated",
        tokenCiphertext: "x",
        tokenNonce: "y",
      },
      actorUserId: "user_a",
    });

    expect(result.token).toBe("npm_secret_token");
    expect(npmConnectionMock.validateNpmCredential).toHaveBeenCalledTimes(1);
    expect(dbMock.updateNpmConnectionValidation).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ organizationId: "org_a", validationStatus: "valid" }),
    );
  });

  test("marks unvalidated connections as invalid when validation fails with an auth status", async () => {
    npmConnectionMock.validateNpmCredential.mockResolvedValueOnce({
      ok: false,
      status: "invalid",
      capabilities: {
        registryAuth: false,
        stagedListAccess: false,
        registryUrl: "",
        status: 401,
      },
    });

    const failure = await ensureUsableNpmConnection({
      db,
      env,
      connection: {
        organizationId: "org_a",
        registryUrl: "https://registry.npmjs.org",
        validationStatus: "unvalidated",
        tokenCiphertext: "x",
        tokenNonce: "y",
      },
      actorUserId: "user_a",
    }).catch((err) => err);

    expect(failure).toBeInstanceOf(InvalidNpmConnectionError);
    expect(isNpmConnectionAuthFailure(failure)).toBe(true);
    expect(dbMock.updateNpmConnectionValidation).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ organizationId: "org_a", validationStatus: "invalid" }),
    );
  });

  test("keeps unvalidated connections retryable when validation fails without auth status", async () => {
    npmConnectionMock.validateNpmCredential.mockResolvedValueOnce({
      ok: false,
      status: "invalid",
      capabilities: {
        registryAuth: false,
        stagedListAccess: false,
        registryUrl: "",
        status: 500,
        stagedListStatus: 500,
      },
    });

    const failure = await ensureUsableNpmConnection({
      db,
      env,
      connection: {
        organizationId: "org_a",
        registryUrl: "https://registry.npmjs.org",
        validationStatus: "unvalidated",
        tokenCiphertext: "x",
        tokenNonce: "y",
      },
      actorUserId: "user_a",
    }).catch((err) => err);

    expect(failure).toBeInstanceOf(InvalidNpmConnectionError);
    expect(isNpmConnectionAuthFailure(failure)).toBe(false);
    expect(dbMock.updateNpmConnectionValidation).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ organizationId: "org_a", validationStatus: "unvalidated" }),
    );
  });

  test("keeps unvalidated connections retryable when validation has no status", async () => {
    npmConnectionMock.validateNpmCredential.mockResolvedValueOnce({
      ok: false,
      status: "invalid",
      capabilities: {
        registryAuth: false,
        stagedListAccess: false,
        registryUrl: "",
        detail: "fetch failed",
      },
    });

    await expect(
      ensureUsableNpmConnection({
        db,
        env,
        connection: {
          organizationId: "org_a",
          registryUrl: "https://registry.npmjs.org",
          validationStatus: "unvalidated",
          tokenCiphertext: "x",
          tokenNonce: "y",
        },
        actorUserId: "user_a",
      }),
    ).rejects.toBeInstanceOf(InvalidNpmConnectionError);

    const failure = dbMock.updateNpmConnectionValidation.mock.calls[0];
    expect(failure).toBeDefined();
    expect(dbMock.updateNpmConnectionValidation).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ organizationId: "org_a", validationStatus: "unvalidated" }),
    );
  });
});

describe("discoverAndQueueStagedPublishes", () => {
  test("awaits a bounded release-outcome slice during cron discovery", async () => {
    stagedPublishesMock.listStagedPublishes.mockResolvedValue({ items: [] });
    dbMock.listExistingScanStageIds.mockResolvedValue(new Set());
    let finishOutcome;
    releaseOutcomeMock.resolveNpmReleaseOutcomes.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOutcome = resolve;
        }),
    );

    let settled = false;
    const discovery = discoverAndQueueStagedPublishes(
      {
        db,
        env,
        executionCtx: ctx,
        organizationId: "org_a",
        actorUserId: "user_a",
        source: "auto_discovery",
        eventSource: "staged_publishes.cron",
        awaitReleaseOutcomes: true,
      },
      { token: "npm_secret_token", registryUrl: "https://registry.npmjs.org" },
    ).then((result) => {
      settled = true;
      return result;
    });
    await flushPromises();

    expect(settled).toBe(false);
    expect(ctx.waitUntil).not.toHaveBeenCalled();
    expect(releaseOutcomeMock.resolveNpmReleaseOutcomes).toHaveBeenCalledWith(
      expect.objectContaining({ lookupLimit: 8, lookupConcurrency: 1 }),
    );

    finishOutcome({ checked: 0, resolved: 0, statuses: {}, reminded: 0 });
    await expect(discovery).resolves.toEqual(
      expect.objectContaining({ found: 0, created: 0, skipped: 0 }),
    );
  });

  test("queues new stages with the auto_discovery source and skips already-known ones", async () => {
    stagedPublishesMock.listStagedPublishes.mockResolvedValue({
      items: [
        {
          id: "stage-new-1",
          packageName: "pkg-a",
          version: "1.0.0",
          tag: "latest",
          access: "public",
          actor: "octocat",
          createdAt: "2026-05-26T00:00:00.000Z",
        },
        {
          id: "stage-existing",
          packageName: "pkg-b",
          version: "2.0.0",
          tag: null,
          access: null,
          actor: null,
          createdAt: null,
        },
      ],
    });
    dbMock.listExistingScanStageIds.mockResolvedValue(new Set(["stage-existing"]));
    dbMock.createScanJob.mockResolvedValue({ id: "scan-new-1" });

    const result = await discoverAndQueueStagedPublishes(
      {
        db,
        env,
        executionCtx: ctx,
        organizationId: "org_a",
        actorUserId: "user_a",
        source: "auto_discovery",
        eventSource: "staged_publishes.cron",
      },
      { token: "npm_secret_token", registryUrl: "https://registry.npmjs.org" },
    );

    expect(result).toEqual(
      expect.objectContaining({ found: 2, created: 1, skipped: 1, queued: true }),
    );
    expect(result.scans).toHaveLength(1);
    expect(result.scans[0]).toEqual(
      expect.objectContaining({ stageId: "stage-new-1", packageName: "pkg-a" }),
    );

    expect(dbMock.createScanJob).toHaveBeenCalledTimes(1);
    expect(dbMock.createScanJob).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        source: "auto_discovery",
        stageId: "stage-new-1",
        registryUrl: "https://registry.npmjs.org",
      }),
    );

    expect(env.SCAN_QUEUE.send).toHaveBeenCalledTimes(1);
    expect(env.SCAN_QUEUE.send).toHaveBeenCalledWith(
      expect.objectContaining({ source: "auto_discovery", stageId: "stage-new-1" }),
    );
    expect(dbMock.markNpmConnectionUsedIfStale).toHaveBeenCalledWith(
      db,
      "org_a",
      expect.any(Date),
      expect.any(Date),
    );
  });

  test("filters stage ids the organization token cannot access before creating scans", async () => {
    stagedPublishesMock.listStagedPublishes.mockResolvedValue({
      items: [
        { id: "stage-allowed", packageName: "@org/allowed", version: "1.0.0" },
        { id: "stage-denied", packageName: "@other/denied", version: "1.0.0" },
      ],
    });
    stagedPublishesMock.checkStagedPublishAccess
      .mockResolvedValueOnce({ allowed: true, status: 206, detail: null })
      .mockResolvedValueOnce({ allowed: false, status: 403, detail: "Forbidden" });
    dbMock.listExistingScanStageIds.mockResolvedValue(new Set());
    dbMock.createScanJob.mockResolvedValue({ id: "scan-allowed" });

    const result = await discoverAndQueueStagedPublishes(
      {
        db,
        env,
        executionCtx: ctx,
        organizationId: "org_a",
        actorUserId: "user_a",
        source: "auto_discovery",
        eventSource: "staged_publishes.cron",
      },
      { token: "npm_secret_token", registryUrl: "https://registry.npmjs.org" },
    );

    expect(result).toEqual(
      expect.objectContaining({ found: 2, created: 1, skipped: 1, queued: true }),
    );
    expect(stagedPublishesMock.checkStagedPublishAccess).toHaveBeenCalledTimes(2);
    expect(dbMock.createScanJob).toHaveBeenCalledTimes(1);
    expect(dbMock.createScanJob).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ stageId: "stage-allowed" }),
    );
    expect(env.SCAN_QUEUE.send).toHaveBeenCalledTimes(1);
    expect(env.SCAN_QUEUE.send).toHaveBeenCalledWith(
      expect.objectContaining({ stageId: "stage-allowed" }),
    );
  });

  test("fetches additional staged publish pages before deduping", async () => {
    stagedPublishesMock.listStagedPublishes
      .mockResolvedValueOnce({
        items: [
          { id: "stage-page-1", packageName: "pkg-a", version: "1.0.0" },
          { id: "stage-page-2", packageName: "pkg-b", version: "1.0.0" },
        ],
        total: 3,
        perPage: 2,
        page: 1,
      })
      .mockResolvedValueOnce({
        items: [
          { id: "stage-page-3", packageName: "pkg-c", version: "1.0.0" },
          { id: "stage-page-2", packageName: "pkg-b", version: "1.0.0" },
        ],
        total: 3,
        perPage: 2,
        page: 2,
      });
    dbMock.listExistingScanStageIds.mockResolvedValue(new Set());
    dbMock.createScanJob.mockResolvedValue({ id: "scan-new" });

    const result = await discoverAndQueueStagedPublishes(
      {
        db,
        env,
        executionCtx: ctx,
        organizationId: "org_a",
        actorUserId: "user_a",
        source: "auto_discovery",
        eventSource: "staged_publishes.cron",
      },
      { token: "npm_secret_token", registryUrl: "https://registry.npmjs.org" },
    );

    expect(stagedPublishesMock.listStagedPublishes).toHaveBeenCalledTimes(2);
    expect(stagedPublishesMock.listStagedPublishes.mock.calls[0]?.[2]).toEqual(
      expect.objectContaining({ perPage: 50 }),
    );
    expect(stagedPublishesMock.listStagedPublishes.mock.calls[1]?.[2]).toEqual(
      expect.objectContaining({ perPage: 50, page: 2 }),
    );
    expect(dbMock.listExistingScanStageIds).toHaveBeenCalledWith(db, "org_a", [
      "stage-page-1",
      "stage-page-2",
      "stage-page-3",
    ]);
    expect(result).toEqual(
      expect.objectContaining({ found: 3, created: 3, skipped: 0, queued: true }),
    );
    expect(stagedPublishesMock.checkStagedPublishAccess).toHaveBeenCalledTimes(3);
    expect(
      stagedPublishesMock.checkStagedPublishAccess.mock.calls.filter(
        (call) => call[2] === "stage-page-2",
      ),
    ).toHaveLength(1);
  });

  test("starts queued scans with bounded concurrency", async () => {
    stagedPublishesMock.listStagedPublishes.mockResolvedValue({
      items: Array.from({ length: 6 }, (_, index) => ({
        id: `stage-${index}`,
        packageName: `pkg-${index}`,
        version: "1.0.0",
      })),
    });
    dbMock.listExistingScanStageIds.mockResolvedValue(new Set());
    dbMock.createScanJob.mockResolvedValue({ id: "scan-new" });

    let activeAccessChecks = 0;
    let maxActiveAccessChecks = 0;
    const releases = [];
    stagedPublishesMock.checkStagedPublishAccess.mockImplementation(async () => {
      activeAccessChecks++;
      maxActiveAccessChecks = Math.max(maxActiveAccessChecks, activeAccessChecks);
      await new Promise((resolve) => releases.push(resolve));
      activeAccessChecks--;
      return { allowed: true, status: 206, detail: null };
    });

    const pending = discoverAndQueueStagedPublishes(
      {
        db,
        env,
        executionCtx: ctx,
        organizationId: "org_a",
        actorUserId: "user_a",
        source: "auto_discovery",
        eventSource: "staged_publishes.cron",
      },
      { token: "npm_secret_token", registryUrl: "https://registry.npmjs.org" },
    );
    await flushPromises();

    expect(stagedPublishesMock.checkStagedPublishAccess).toHaveBeenCalledTimes(5);
    expect(maxActiveAccessChecks).toBe(5);

    releases.shift()?.();
    await flushPromises();
    expect(stagedPublishesMock.checkStagedPublishAccess).toHaveBeenCalledTimes(6);
    expect(maxActiveAccessChecks).toBe(5);

    for (const release of releases) release();
    const result = await pending;

    expect(result).toEqual(
      expect.objectContaining({ found: 6, created: 6, skipped: 0, queued: true }),
    );
    expect(env.SCAN_QUEUE.send).toHaveBeenCalledTimes(6);
  });

  test("serializes duplicate stage starts across organizations", async () => {
    stagedPublishesMock.listStagedPublishes.mockResolvedValue({
      items: [{ id: "stage-shared", packageName: "pkg-a", version: "1.0.0" }],
    });
    dbMock.listExistingScanStageIds.mockResolvedValue(new Set());
    dbMock.createScanJob.mockResolvedValue({ id: "scan-new" });

    let activeAccessChecks = 0;
    let maxActiveAccessChecks = 0;
    const releases = [];
    stagedPublishesMock.checkStagedPublishAccess.mockImplementation(async () => {
      activeAccessChecks++;
      maxActiveAccessChecks = Math.max(maxActiveAccessChecks, activeAccessChecks);
      await new Promise((resolve) => releases.push(resolve));
      activeAccessChecks--;
      return { allowed: true, status: 206, detail: null };
    });

    const stageStartCoordinator = createStageStartCoordinator();
    const first = discoverAndQueueStagedPublishes(
      {
        db,
        env,
        executionCtx: ctx,
        organizationId: "org_a",
        actorUserId: "user_a",
        source: "auto_discovery",
        eventSource: "staged_publishes.cron",
        stageStartCoordinator,
      },
      { token: "npm_secret_token_a", registryUrl: "https://registry.npmjs.org" },
    );
    const second = discoverAndQueueStagedPublishes(
      {
        db,
        env,
        executionCtx: ctx,
        organizationId: "org_b",
        actorUserId: "user_b",
        source: "auto_discovery",
        eventSource: "staged_publishes.cron",
        stageStartCoordinator,
      },
      { token: "npm_secret_token_b", registryUrl: "https://registry.npmjs.org" },
    );
    await flushPromises();

    expect(stagedPublishesMock.checkStagedPublishAccess).toHaveBeenCalledTimes(1);
    expect(maxActiveAccessChecks).toBe(1);

    releases.shift()?.();
    await flushPromises();
    expect(stagedPublishesMock.checkStagedPublishAccess).toHaveBeenCalledTimes(2);
    expect(maxActiveAccessChecks).toBe(1);

    for (const release of releases) release();
    const results = await Promise.all([first, second]);

    expect(results).toEqual([
      expect.objectContaining({ created: 1, skipped: 0 }),
      expect.objectContaining({ created: 1, skipped: 0 }),
    ]);
    expect(dbMock.createScanJob).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ organizationId: "org_a", stageId: "stage-shared" }),
    );
    expect(dbMock.createScanJob).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ organizationId: "org_b", stageId: "stage-shared" }),
    );
    expect(env.SCAN_QUEUE.send).toHaveBeenCalledTimes(2);
  });

  test("removes the pending scan when queue dispatch fails", async () => {
    const queueError = new Error("queue unavailable");
    stagedPublishesMock.listStagedPublishes.mockResolvedValue({
      items: [{ id: "stage-queue-fail", packageName: "pkg-a", version: "1.0.0" }],
    });
    dbMock.listExistingScanStageIds.mockResolvedValue(new Set());
    dbMock.createScanJob.mockResolvedValue({ id: "scan-new-1" });
    env.SCAN_QUEUE.send.mockRejectedValueOnce(queueError);

    await expect(
      discoverAndQueueStagedPublishes(
        {
          db,
          env,
          executionCtx: ctx,
          organizationId: "org_a",
          actorUserId: "user_a",
          source: "auto_discovery",
          eventSource: "staged_publishes.cron",
        },
        { token: "npm_secret_token", registryUrl: "https://registry.npmjs.org" },
      ),
    ).rejects.toThrow("queue unavailable");

    const createdScanId = dbMock.createScanJob.mock.calls[0]?.[1]?.id;
    expect(dbMock.deletePendingScanJob).toHaveBeenCalledWith(db, createdScanId, "org_a");
  });

  test("reconciles publication enrollment even when npm lists no stages", async () => {
    stagedPublishesMock.listStagedPublishes.mockResolvedValue({ items: [] });
    dbMock.listExistingScanStageIds.mockResolvedValue(new Set());

    await discoverAndQueueStagedPublishes(
      {
        db,
        env,
        executionCtx: ctx,
        organizationId: "org_a",
        actorUserId: "user_a",
        source: "auto_discovery",
        eventSource: "staged_publishes.cron",
      },
      { token: "npm_secret_token", registryUrl: "https://registry.npmjs.org" },
    );

    expect(enrollmentMock.enrollStagedReleases).toHaveBeenCalledWith(db, env, {
      organizationId: "org_a",
      registryUrl: "https://registry.npmjs.org",
      releases: [],
    });
  });

  test("starts nothing when every discovered stage is already known", async () => {
    stagedPublishesMock.listStagedPublishes.mockResolvedValue({
      items: [{ id: "stage-known", packageName: "pkg-a", version: "1.0.0" }],
    });
    dbMock.listExistingScanStageIds.mockResolvedValue(new Set(["stage-known"]));

    const result = await discoverAndQueueStagedPublishes(
      {
        db,
        env,
        executionCtx: ctx,
        organizationId: "org_a",
        actorUserId: "user_a",
        source: "auto_discovery",
        eventSource: "staged_publishes.cron",
      },
      { token: "npm_secret_token", registryUrl: "https://registry.npmjs.org" },
    );

    expect(result).toEqual(expect.objectContaining({ found: 1, created: 0, skipped: 1 }));
    expect(dbMock.createScanJob).not.toHaveBeenCalled();
    expect(env.SCAN_QUEUE.send).not.toHaveBeenCalled();
  });

  test("starts a scan for each newly discovered stage", async () => {
    stagedPublishesMock.listStagedPublishes.mockResolvedValue({
      items: [{ id: "stage-new", packageName: "pkg-a", version: "1.0.0" }],
    });
    dbMock.listExistingScanStageIds.mockResolvedValue(new Set());
    dbMock.createScanJob.mockResolvedValue({ id: "scan-new" });

    const result = await discoverAndQueueStagedPublishes(
      {
        db,
        env,
        executionCtx: ctx,
        organizationId: "org_a",
        actorUserId: "user_a",
        source: "auto_discovery",
        eventSource: "staged_publishes.cron",
      },
      { token: "npm_secret_token", registryUrl: "https://registry.npmjs.org" },
    );

    expect(result).toEqual(
      expect.objectContaining({ found: 1, created: 1, skipped: 0, queued: true }),
    );
    expect(result.scans).toHaveLength(1);
    expect(dbMock.createScanJob).toHaveBeenCalledTimes(1);
    expect(dbMock.createScanJob).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ stageId: "stage-new" }),
    );
    expect(env.SCAN_QUEUE.send).toHaveBeenCalledTimes(1);
    expect(env.SCAN_QUEUE.send).toHaveBeenCalledWith(
      expect.objectContaining({ stageId: "stage-new" }),
    );
  });

  test("marks its reviews as discovered and skips packages the organization said are not its own", async () => {
    stagedPublishesMock.listStagedPublishes.mockResolvedValue({
      items: [
        { id: "stage-ours", packageName: "pkg-ours", version: "1.0.0" },
        { id: "stage-personal", packageName: "pkg-personal", version: "1.0.0" },
      ],
    });
    dbMock.listExistingScanStageIds.mockResolvedValue(new Set());
    dbMock.createScanJob.mockResolvedValue({ id: "scan-ours" });
    exclusionsMock.listNpmPackageExclusions.mockResolvedValue(new Set(["pkg-personal"]));

    const result = await discoverAndQueueStagedPublishes(
      {
        db,
        env,
        executionCtx: ctx,
        organizationId: "org_a",
        actorUserId: "user_a",
        source: "manual",
        eventSource: "staged_publishes.discovery",
      },
      { token: "npm_secret_token", registryUrl: "https://registry.npmjs.org" },
    );

    expect(result).toEqual(expect.objectContaining({ found: 2, created: 1, skipped: 1 }));
    expect(exclusionsMock.listNpmPackageExclusions).toHaveBeenCalledWith(
      db,
      "org_a",
      "https://registry.npmjs.org",
    );
    expect(dbMock.createScanJob).toHaveBeenCalledTimes(1);
    expect(dbMock.createScanJob).toHaveBeenCalledWith(
      db,
      expect.objectContaining({ stageId: "stage-ours", discovered: true }),
    );
    // Skipped before any credentialed request for the stage.
    expect(stagedPublishesMock.checkStagedPublishAccess).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "stage-personal",
      expect.anything(),
    );
  });
});

describe("isTransientSweepFailure", () => {
  function fetchError(status) {
    const err = new stagedPublishesMock.StagedPublishesFetchError();
    err.status = status;
    return err;
  }

  test("classifies transport and registry-side failures as transient", () => {
    // 0 is the reliableFetch abort (timeout/DNS/TLS); the rest are the registry
    // declining to serve after retries.
    for (const status of [0, 408, 429, 500, 502, 503, 504]) {
      expect(isTransientSweepFailure(fetchError(status))).toBe(true);
    }
  });

  test("keeps auth and client-side statuses actionable", () => {
    // 401/403 never reach the generic failure log (they take the expired-token
    // path), but classification must not quietly downgrade them if they do.
    for (const status of [400, 401, 403, 404, 410, 422]) {
      expect(isTransientSweepFailure(fetchError(status))).toBe(false);
    }
  });

  test("treats non-fetch failures as actionable", () => {
    // A D1 error or a bug in the sweep is ours to fix, not upstream weather.
    expect(isTransientSweepFailure(new Error("D1_ERROR"))).toBe(false);
    expect(isTransientSweepFailure(new InvalidNpmConnectionError("org_a"))).toBe(false);
    expect(isTransientSweepFailure(null)).toBe(false);
  });
});

async function flushPromises() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}
