import { env, createExecutionContext, waitOnExecutionContext } from "cloudflare:test";
import { and, eq, sql } from "drizzle-orm";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  updateNpmConnectionValidation,
  upsertNpmConnection,
} from "../../server/db/npm-connections";
import { createOrganization } from "../../server/db/organizations";
import {
  manageNpmPackageClaim,
  npmPackageManagementAllowed,
  PackageManagementAuthorizationError,
  PackageClaimConflictError,
  PackageManagementConflictError,
  readNpmPackageManagement,
  releaseNpmPackageClaim,
} from "../../server/db/package-claims";
import {
  createPublicationWatch,
  listPublicationWatches,
} from "../../server/db/publication-watches";
import { listScansAwaitingRegistryStatus } from "../../server/db/scan-registry-status";
import { createScanJob, deletePendingScanJob } from "../../server/db/scan-jobs";
import * as schema from "../../server/db/schema";
import { ACTIVE_ORG_HEADER } from "../../server/lib/auth/active-organization";
import { encryptNpmToken } from "../../server/lib/ecosystems/npm/connection";
import { npmPackageClaimRoutes } from "../../server/routes/npm-package-claims";
import { stagedPublishesRoutes } from "../../server/routes/staged-publishes";
import type { Bindings } from "../../server/types";
import { buildTestApp } from "./helpers/app";
import { seedUser, type SeededUser } from "./helpers/seed";

const registryUrl = "https://registry.npmjs.org";

async function teamOf(owner: SeededUser, name = "Package team") {
  return {
    ...owner,
    organizationId: await createOrganization(owner.db, { ownerUserId: owner.userId, name }),
  };
}

async function addMember(team: SeededUser, role: "admin" | "member") {
  const member = await seedUser();
  await team.db.insert(schema.organizationMembers).values({
    id: crypto.randomUUID(),
    organizationId: team.organizationId,
    userId: member.userId,
    role,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  return { ...member, organizationId: team.organizationId };
}

async function stage(
  owner: SeededUser,
  packageName: string,
  options: { discovered?: boolean; version?: string } = {},
) {
  const id = crypto.randomUUID();
  return createScanJob(owner.db, {
    id,
    stageId: `stage-${id}`,
    organizationId: owner.organizationId,
    ownerUserId: owner.userId,
    packageName,
    stagedVersion: options.version ?? "1.0.0",
    registryUrl,
    stageAccessStatus: 206,
    discovered: options.discovered,
  });
}

async function claimOf(owner: SeededUser, packageName: string) {
  const [claim] = await owner.db
    .select()
    .from(schema.npmPackageClaims)
    .where(eq(schema.npmPackageClaims.packageName, packageName));
  return claim ?? null;
}

async function managementAllowed(owner: SeededUser, packageName: string) {
  const [row] = await owner.db.all<{ allowed: number }>(
    sql`select ${npmPackageManagementAllowed(registryUrl, packageName, owner.organizationId)} as allowed`,
  );
  return row?.allowed === 1;
}

function claimInput(owner: SeededUser, packageName: string) {
  return {
    registryUrl,
    packageName,
    organizationId: owner.organizationId,
    userId: owner.userId,
  };
}

function eventsOf(owner: SeededUser, type: string) {
  return owner.db
    .select({ metadata: schema.scanEvents.metadataJson })
    .from(schema.scanEvents)
    .where(
      and(
        eq(schema.scanEvents.organizationId, owner.organizationId),
        eq(schema.scanEvents.type, type),
      ),
    );
}

describe("claims made by automatic discovery", () => {
  test("are provisional in a shared organization: reviewed, but not monitored or badged until kept", async () => {
    const team = await teamOf(await seedUser());
    const packageName = `discovered-${crypto.randomUUID()}`;
    expect(await stage(team, packageName, { discovered: true })).toBeTruthy();

    expect((await claimOf(team, packageName))?.managementConfirmedAt).toBeNull();
    expect(await managementAllowed(team, packageName)).toBe(false);
    expect(await readNpmPackageManagement(team.db, claimInput(team, packageName))).toEqual({
      claim: { kind: "organization", managementConfirmed: false, canManage: true },
      destinations: [],
    });
    // A later discovered stage of its own package is still reviewed here.
    expect(await stage(team, packageName, { discovered: true, version: "1.0.1" })).toBeTruthy();
  });

  test("an explicit review in a shared organization still claims immediately", async () => {
    const team = await teamOf(await seedUser());
    const packageName = `explicit-${crypto.randomUUID()}`;
    await stage(team, packageName);
    expect((await claimOf(team, packageName))?.managementConfirmedAt).not.toBeNull();
    expect(await managementAllowed(team, packageName)).toBe(true);
  });

  test("owners and admins keep a provisional claim; plain members cannot decide it", async () => {
    const team = await teamOf(await seedUser());
    const packageName = `keep-${crypto.randomUUID()}`;
    await stage(team, packageName, { discovered: true });
    const member = await addMember(team, "member");
    const admin = await addMember(team, "admin");

    expect(
      (await readNpmPackageManagement(team.db, claimInput(member, packageName))).claim?.canManage,
    ).toBe(false);
    await expect(
      manageNpmPackageClaim(team.db, {
        ...claimInput(member, packageName),
        targetOrganizationId: team.organizationId,
      }),
    ).rejects.toBeInstanceOf(PackageManagementAuthorizationError);
    await expect(
      releaseNpmPackageClaim(team.db, claimInput(member, packageName)),
    ).rejects.toBeInstanceOf(PackageManagementAuthorizationError);

    await manageNpmPackageClaim(team.db, {
      ...claimInput(admin, packageName),
      targetOrganizationId: team.organizationId,
    });
    expect(await managementAllowed(team, packageName)).toBe(true);
    expect(await eventsOf(team, "npm_package.management_confirmed")).toHaveLength(1);
    expect(await listPublicationWatches(team.db, team.organizationId)).toMatchObject([
      { packageName },
    ]);
    // A shared organization cannot move its claim anywhere, kept or not.
    const elsewhere = await teamOf(admin, "Elsewhere");
    await expect(
      manageNpmPackageClaim(team.db, {
        ...claimInput(admin, packageName),
        targetOrganizationId: elsewhere.organizationId,
      }),
    ).rejects.toBeInstanceOf(PackageManagementAuthorizationError);
  });

  test("not ours drops the claim, keeps a member's watch, and frees the package for its real owner", async () => {
    const personal = await seedUser();
    const team = await teamOf(personal);
    const packageName = `not-ours-${crypto.randomUUID()}`;
    await stage(team, packageName, { discovered: true });
    // A member's watch of a package the team does not own (a dependency) is its own choice.
    await team.db.insert(schema.publicationWatches).values({
      id: crypto.randomUUID(),
      organizationId: team.organizationId,
      packageName,
      source: "manual",
      createdAt: new Date(),
    });

    const realOwner = await seedUser();
    // The claim, and the team's review history, block the real owner.
    await expect(stage(realOwner, packageName)).rejects.toThrow();

    await releaseNpmPackageClaim(team.db, claimInput(team, packageName));
    expect(await claimOf(team, packageName)).toBeNull();
    expect(await eventsOf(team, "npm_package.management_released")).toEqual([
      { metadata: { packageName, registryUrl } },
    ]);
    expect(await listPublicationWatches(team.db, team.organizationId)).toMatchObject([
      { packageName, managementPending: false },
    ]);

    // The team's existing review stays, but no longer stands in the way.
    expect(await stage(realOwner, packageName)).toBeTruthy();
    expect((await claimOf(realOwner, packageName))?.organizationId).toBe(realOwner.organizationId);
  });

  test("deleting the history of a package an organization said is not its own reserves nothing", async () => {
    const team = await teamOf(await seedUser());
    const packageName = `unreserved-${crypto.randomUUID()}`;
    const scan = await stage(team, packageName, { discovered: true });
    await releaseNpmPackageClaim(team.db, claimInput(team, packageName));
    await deletePendingScanJob(team.db, scan!.scan.id, team.organizationId);
    expect(await claimOf(team, packageName)).toBeNull();
    const realOwner = await seedUser();
    expect(await stage(realOwner, packageName)).toBeTruthy();
  });

  test("only a provisional claim can be released", async () => {
    const team = await teamOf(await seedUser());
    const packageName = `confirmed-${crypto.randomUUID()}`;
    await stage(team, packageName);
    await expect(
      releaseNpmPackageClaim(team.db, claimInput(team, packageName)),
    ).rejects.toBeInstanceOf(PackageManagementConflictError);
    expect(await claimOf(team, packageName)).not.toBeNull();
    expect(await eventsOf(team, "npm_package.management_released")).toEqual([]);
  });

  test("a personal workspace can say a discovered package is not its owner's", async () => {
    const personal = await seedUser();
    const packageName = `not-mine-${crypto.randomUUID()}`;
    await stage(personal, packageName, { discovered: true });
    // The provisional claim pauses a personal watch, so the watch goes with it.
    await personal.db.insert(schema.publicationWatches).values({
      id: crypto.randomUUID(),
      organizationId: personal.organizationId,
      packageName,
      source: "manual",
      createdAt: new Date(),
    });
    await releaseNpmPackageClaim(personal.db, claimInput(personal, packageName));
    expect(await claimOf(personal, packageName)).toBeNull();
    expect(await listPublicationWatches(personal.db, personal.organizationId)).toEqual([]);
    const [candidate] = await personal.db
      .select({ stoppedAt: schema.publicationWatchCandidates.stoppedAt })
      .from(schema.publicationWatchCandidates)
      .where(eq(schema.publicationWatchCandidates.packageName, packageName));
    expect(candidate?.stoppedAt).not.toBeNull();
  });

  test("after not ours, a member's explicit review only claims provisionally; keeping takes it back", async () => {
    const team = await teamOf(await seedUser());
    const packageName = `changed-mind-${crypto.randomUUID()}`;
    await stage(team, packageName, { discovered: true });
    await releaseNpmPackageClaim(team.db, claimInput(team, packageName));
    const exclusions = () =>
      team.db
        .select()
        .from(schema.npmPackageExclusions)
        .where(eq(schema.npmPackageExclusions.packageName, packageName));

    const member = await addMember(team, "member");
    expect(await stage(member, packageName, { version: "1.0.1" })).toBeTruthy();
    expect((await claimOf(team, packageName))?.managementConfirmedAt).toBeNull();
    expect(await exclusions()).toHaveLength(1);

    await manageNpmPackageClaim(team.db, {
      ...claimInput(team, packageName),
      targetOrganizationId: team.organizationId,
    });
    expect(await managementAllowed(team, packageName)).toBe(true);
    expect(await exclusions()).toEqual([]);
  });

  test("discovery never claims a package the organization said is not its own", async () => {
    const team = await teamOf(await seedUser());
    const packageName = `raced-${crypto.randomUUID()}`;
    await stage(team, packageName, { discovered: true });
    await releaseNpmPackageClaim(team.db, claimInput(team, packageName));
    // A discovery run that read the exclusions before the release committed.
    await expect(
      stage(team, packageName, { discovered: true, version: "1.0.1" }),
    ).rejects.toBeInstanceOf(PackageClaimConflictError);
    expect(await claimOf(team, packageName)).toBeNull();
  });

  test("a watch is no evidence of ownership: it neither confirms discovery's claim nor pauses", async () => {
    const team = await teamOf(await seedUser());
    const packageName = `watched-${crypto.randomUUID()}`;
    // Any member may watch a package the organization does not own, a dependency say.
    await createPublicationWatch(team.db, team.organizationId, packageName);
    await stage(team, packageName, { discovered: true });
    expect(await managementAllowed(team, packageName)).toBe(false);
    expect(await listPublicationWatches(team.db, team.organizationId)).toMatchObject([
      { packageName, managementPending: false },
    ]);
    // Not ours stays available, so the real owner is never locked out.
    await releaseNpmPackageClaim(team.db, claimInput(team, packageName));
    expect(await claimOf(team, packageName)).toBeNull();
  });

  test("not ours stops registry status lookups, and their mail, for the organization's reviews", async () => {
    const team = await teamOf(await seedUser());
    const packageName = `status-${crypto.randomUUID()}`;
    const detail = await stage(team, packageName, { discovered: true });
    await team.db
      .update(schema.scans)
      .set({ status: "complete" })
      .where(eq(schema.scans.id, detail!.scan.id));
    const due = () =>
      listScansAwaitingRegistryStatus(team.db, team.organizationId, {
        limit: 10,
        registryUrl,
        createdAfter: new Date(0),
        rules: [{ status: null, recheckBefore: new Date(Date.now() + 60_000) }],
      });
    expect((await due()).map((row) => row.packageName)).toEqual([packageName]);
    await releaseNpmPackageClaim(team.db, claimInput(team, packageName));
    expect(await due()).toEqual([]);

    // A review made by hand claims it here again, so its releases are tracked.
    const again = await stage(team, packageName, { version: "1.0.1" });
    await team.db
      .update(schema.scans)
      .set({ status: "complete" })
      .where(eq(schema.scans.id, again!.scan.id));
    expect((await due()).map((row) => row.stagedVersion).sort()).toEqual(["1.0.0", "1.0.1"]);
  });
});

describe("discovery and the not-ours route", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("discovery stops reviewing a package the organization said is not its own", async () => {
    const team = await teamOf(await seedUser());
    await upsertNpmConnection(team.db, {
      organizationId: team.organizationId,
      registryUrl,
      label: "npm registry",
      createdByUserId: team.userId,
      ...(await encryptNpmToken(env, "npm_test_token_0123456789")),
    });
    await updateNpmConnectionValidation(team.db, {
      organizationId: team.organizationId,
      validationStatus: "valid",
      validatedAt: new Date(),
    });
    const packageName = `personal-${crypto.randomUUID()}`;
    let stages = [{ id: "stage-personal-1", version: "1.0.0" }];
    const requested: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) => {
        requested.push(String(url));
        if (String(url).endsWith("/tarball")) return new Response("", { status: 206 });
        return Response.json({
          items: stages.map((item) => ({ ...item, packageName, access: "public" })),
          total: stages.length,
          perPage: 50,
          page: 1,
        });
      }),
    );
    const app = buildTestApp((app) => {
      app.route("/api/v1/staged-publishes", stagedPublishesRoutes);
      app.route("/api/v1/npm-package-claims", npmPackageClaimRoutes);
    }, team);
    const call = async (path: string, method: string) => {
      const ctx = createExecutionContext();
      const res = await app.fetch(
        new Request(`http://test.local${path}`, {
          method,
          headers: { [ACTIVE_ORG_HEADER]: team.organizationId },
        }),
        { ...env, SCAN_QUEUE: { send: vi.fn(async () => undefined) } } as unknown as Bindings,
        ctx,
      );
      await waitOnExecutionContext(ctx);
      return res;
    };

    expect(await (await call("/api/v1/staged-publishes/scan", "POST")).json()).toMatchObject({
      created: 1,
    });
    expect(await listPublicationWatches(team.db, team.organizationId)).toEqual([]);
    expect((await claimOf(team, packageName))?.managementConfirmedAt).toBeNull();

    const released = await call(`/api/v1/npm-package-claims/${packageName}`, "DELETE");
    expect(released.status).toBe(200);
    expect(await call(`/api/v1/npm-package-claims/${packageName}`, "DELETE")).toHaveProperty(
      "status",
      409,
    );

    stages = [...stages, { id: "stage-personal-2", version: "1.0.1" }];
    requested.length = 0;
    expect(await (await call("/api/v1/staged-publishes/scan", "POST")).json()).toMatchObject({
      created: 0,
    });
    // Skipped before any credentialed request for the stage itself.
    expect(requested.some((url) => url.includes("stage-personal-2"))).toBe(false);
    expect(await claimOf(team, packageName)).toBeNull();
  });
});
