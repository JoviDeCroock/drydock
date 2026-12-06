/**
 * Scan job lifecycle.
 *
 * Creating, claiming, failing and discarding scan rows — everything that moves
 * a scan between pending/running/failed without writing results. Ownership is
 * organization-scoped on every statement; a scan is only ever claimed by the
 * organization that created it.
 */
import { and, desc, eq, getTableColumns, inArray, isNull, ne, sql } from "drizzle-orm";
import { deleteScanArtifacts } from "../lib/scan/artifacts";
import type { AppDb } from "./client";
import { chunkForD1 } from "./d1-chunk";
import { getScan } from "./scan-detail";
import type { ScanSource } from "./enums";
import type { PackageJsonSummary } from "../lib/review";
import { recordedPreviousVersion } from "./scan-persist";
import { NON_TERMINAL_STATUSES, registrySupersessionPatch } from "./scan-status";
import { npmPackageClaims, scans } from "./schema";
import {
  insertNpmPackageClaim,
  npmPackageClaimMatches,
  PackageClaimConflictError,
  blockingClaimRegistry,
  conflictingPreClaimHistory,
  preClaimRegistryMatches,
  reserveDeletedNpmPackages,
} from "./package-claims";

export interface CreateScanJobInput {
  id: string;
  stageId: string;
  organizationId: string;
  ownerUserId: string;
  source?: ScanSource;
  /** Links a workflow-gate review scan back to its gate. */
  gateId?: string | null;
  /**
   * Package identity known before the tarball is inspected (from the staged
   * publishes listing or the gate bundle). Lets failed scans — including ones
   * whose tarball never parsed — still carry a display label; the pipeline
   * overwrites both with tarball-derived values when it completes.
   */
  packageName?: string | null;
  stagedVersion?: string | null;
  /**
   * Registry-reported creation time of the staged artifact, when the caller
   * already has the stage record. Persisted up front so a review that fails
   * before it can write a report still knows when the release was staged.
   */
  stagedCreatedAt?: string | null;
  /**
   * The registry's SHA-1 for the staged artifact from that same stage record.
   * Anything but 40 hex characters is dropped rather than stored.
   */
  stagedDeclaredSha1?: string | null;
  /** Registry base URL whose namespace the package coordinates belong to. */
  registryUrl?: string | null;
  /**
   * Automatic discovery found the stage (the cron, "Check npm", or an API
   * key's discovery run) rather than someone choosing this package: a first
   * claim it makes is provisional, and it never claims a package the
   * organization said is not its own.
   */
  discovered?: boolean;
  /** Fresh authenticated stage-tarball response; only a positive response can claim a package. */
  stageAccessStatus?: number | null;
  /**
   * A published pair's baseline, already confirmed against the registry. It is
   * a request input rather than something the pipeline discovers, so the row
   * names it from creation and keeps it through a failure (see
   * `markScanFailed`): Review again restarts the same pair from it.
   */
  baselineVersion?: string | null;
}

// `published` is a manual review of an already-public release: no registry
// credential, no staged candidate, and deliberately outside the registry
// status/supersession machinery below, which only tracks staged npm releases.

/**
 * The registry declares this timestamp, so the only thing checked is that it
 * parses: a value that does not becomes null instead of an invalid date. What
 * it parses to is the registry's claim, and the timeline renders it as such.
 */
function registryTimestampOrNull(value: string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * The organization already has a review of this stage that has not failed, so
 * no second one was created. Carries that review's id. A failed review does not
 * count: "Review again" restarts a failed stage with a new row.
 */
export class StageReviewExistsError extends Error {
  constructor(readonly scanId: string) {
    super("This stage already has a review in this organization.");
    this.name = "StageReviewExistsError";
  }
}

const STAGED_SOURCES = ["manual", "auto_discovery"] as const;

function liveStageReview(organizationId: string, stageId: string) {
  return sql`exists (select 1 from ${scans}
    where ${scans.organizationId} = ${organizationId}
      and ${scans.stageId} = ${stageId}
      and ${inArray(scans.source, [...STAGED_SOURCES])}
      and ${scans.status} <> 'failed')`;
}

/** The newest review of a stage in this organization that has not failed, if any. */
export async function findLiveStageReviewId(
  db: AppDb,
  organizationId: string,
  stageId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ id: scans.id })
    .from(scans)
    .where(
      and(
        eq(scans.organizationId, organizationId),
        eq(scans.stageId, stageId),
        inArray(scans.source, [...STAGED_SOURCES]),
        ne(scans.status, "failed"),
      ),
    )
    .orderBy(desc(scans.createdAt))
    .limit(1);
  return row?.id ?? null;
}

function sha1OrNull(value: string | null | undefined): string | null {
  const digest = value?.trim().toLowerCase();
  return digest && /^[0-9a-f]{40}$/.test(digest) ? digest : null;
}

export async function createScanJob(db: AppDb, input: CreateScanJobInput) {
  const now = new Date();
  const source = input.source ?? "manual";
  const isStaged = source === "manual" || source === "auto_discovery";
  const identity = isStaged
    ? (await import("../lib/ecosystems")).getStagedAdapter("npm").stagedClaimIdentity?.({
        registryUrl: input.registryUrl,
        packageName: input.packageName,
        version: input.stagedVersion,
      })
    : null;
  if (
    isStaged &&
    (!identity ||
      !Number.isInteger(input.stageAccessStatus) ||
      input.stageAccessStatus! < 200 ||
      input.stageAccessStatus! >= 300)
  ) {
    throw new Error("A staged scan requires verified npm access and registry package identity");
  }
  const registryUrl = identity?.registryUrl ?? null;
  const values = {
    id: input.id,
    stageId: input.stageId,
    organizationId: input.organizationId,
    ownerUserId: input.ownerUserId,
    gateId: input.gateId ?? null,
    packageName: input.packageName ?? null,
    stagedVersion: input.stagedVersion ?? null,
    stagedCreatedAt: registryTimestampOrNull(input.stagedCreatedAt),
    stagedDeclaredSha1: sha1OrNull(input.stagedDeclaredSha1),
    previousVersion: source === "published" ? (input.baselineVersion ?? null) : null,
    registryUrl,
    registryPackageName: isStaged ? (input.packageName ?? null) : null,
    registryVersion: isStaged ? (input.stagedVersion ?? null) : null,
    risk: "unknown",
    status: "pending" as const,
    source,
    // Counted from creation. Rows from before view tracking stay null, so their
    // unrecorded loads are never read as "not opened".
    reportViewCount: 0,
    createdAt: now,
    updatedAt: now,
  };
  if (isStaged) {
    const claim = {
      registryUrl: registryUrl!,
      packageName: input.packageName!,
      organizationId: input.organizationId,
      stageId: input.stageId,
      now,
      provisional: input.discovered === true,
    };
    const ownsPackage = npmPackageClaimMatches(
      claim.registryUrl,
      claim.packageName,
      claim.organizationId,
    );
    // INSERT ... SELECT needs every column in schema order. Preserve the same
    // encoders/defaults as values(), including timestamp and JSON columns.
    const insertValues: Partial<typeof scans.$inferInsert> = values;
    const selectedValues = Object.entries(getTableColumns(scans)).map(([key, column]) =>
      sql.param(insertValues[key as keyof typeof insertValues] ?? column.default ?? null, column),
    );
    // One batch is one D1 transaction, so the existence check and the insert
    // cannot interleave with a concurrent start of the same stage: a re-run CI
    // job, the cron, and "Check npm" all land here, and only the first creates
    // a review. The supersession below runs only if this insert happened, so a
    // duplicate request never supersedes a review a person may have decided.
    const inserted = sql`exists (select 1 from ${scans} where ${scans.id} = ${input.id})`;
    const noLiveReview = sql`not ${liveStageReview(input.organizationId, input.stageId)}`;
    await db.batch([
      insertNpmPackageClaim(db, claim),
      db
        .insert(scans)
        .select(
          sql`select ${sql.join(selectedValues, sql`, `)} where ${ownsPackage} and ${noLiveReview}`,
        ),
      db
        .update(scans)
        .set(registrySupersessionPatch(now))
        .where(
          and(
            inserted,
            ownsPackage,
            eq(scans.organizationId, input.organizationId),
            // Legacy rows may carry the registry URL with a trailing slash.
            sql`rtrim(${scans.registryUrl}, '/') = ${claim.registryUrl}`,
            eq(scans.registryPackageName, claim.packageName),
            eq(scans.registryVersion, input.stagedVersion!),
            inArray(scans.source, [...STAGED_SOURCES]),
            isNull(scans.registryStatusSupersededAt),
            ne(scans.id, input.id),
          ),
        ),
    ]);
  } else {
    await db.insert(scans).values(values);
  }
  const detail = await getScan(db, input.id, input.organizationId);
  if (isStaged && !detail) {
    const existingId = await findLiveStageReviewId(db, input.organizationId, input.stageId);
    if (existingId) throw new StageReviewExistsError(existingId);
    throw new PackageClaimConflictError();
  }
  return detail;
}

export type NpmPackageClaimAvailability = "owned" | "claimable" | "own_history" | "unavailable";

/**
 * Read-only mirror of the admission rules in `insertNpmPackageClaim`. It lets
 * callers skip credentialed work and explain a refusal; the atomic batch in
 * `createScanJob` stays authoritative. `own_history` means the organization's
 * own pre-claim staged review of this exact registry/name is contested by
 * unrelated pre-claim history and awaits an audited owner decision; it is only
 * reported to an organization with its own competing history.
 */
export async function readNpmPackageClaimAvailability(
  db: AppDb,
  input: { registryUrl: string; packageName: string; organizationId: string },
): Promise<NpmPackageClaimAvailability> {
  const { registryUrl, packageName, organizationId } = input;
  // Ordered cheapest-first; CASE stops at the first match, so an owned or
  // claimed package never pays for the history scans.
  const history = sql`${scans.source} in ('manual', 'auto_discovery')
    and coalesce(${scans.registryPackageName}, ${scans.packageName}) = ${packageName}
    and ${preClaimRegistryMatches(scans.registryUrl, registryUrl)}`;
  const [row] = await db.all<{ state: NpmPackageClaimAvailability }>(sql`select case
    when ${npmPackageClaimMatches(registryUrl, packageName, organizationId)} then 'owned'
    when exists(select 1 from ${npmPackageClaims}
      where ${blockingClaimRegistry(npmPackageClaims.registryUrl, registryUrl)}
        and ${npmPackageClaims.ecosystem} = 'npm'
        and ${npmPackageClaims.packageName} = ${packageName}) then 'unavailable'
    when ${conflictingPreClaimHistory(registryUrl, packageName, organizationId)} then
      case when exists(select 1 from ${scans}
        where ${scans.organizationId} = ${organizationId} and ${history})
      then 'own_history' else 'unavailable' end
    else 'claimable' end as state`);
  return row?.state ?? "unavailable";
}

export async function deletePendingScanJob(db: AppDb, scanId: string, organizationId: string) {
  const condition = and(
    eq(scans.id, scanId),
    eq(scans.organizationId, organizationId),
    eq(scans.status, "pending"),
  );
  await db.batch([reserveDeletedNpmPackages(db, condition), db.delete(scans).where(condition)]);
}

export type DeleteFailedScanResult =
  | { outcome: "deleted"; source: string }
  | { outcome: "not_found" }
  | { outcome: "not_failed" };

/**
 * Delete one user-visible failed scan. The status predicate belongs on the
 * mutation itself so a stale client can never delete a scan that is still
 * running or has since completed.
 */
export async function deleteFailedScan(
  db: AppDb,
  scanId: string,
  organizationId: string,
): Promise<DeleteFailedScanResult> {
  const condition = and(
    eq(scans.id, scanId),
    eq(scans.organizationId, organizationId),
    eq(scans.status, "failed"),
  );
  const [, deleted] = await db.batch([
    reserveDeletedNpmPackages(db, condition),
    db.delete(scans).where(condition).returning({ source: scans.source }),
  ]);
  if (deleted[0]) return { outcome: "deleted", source: deleted[0].source };

  const [existing] = await db
    .select({ id: scans.id })
    .from(scans)
    .where(and(eq(scans.id, scanId), eq(scans.organizationId, organizationId)))
    .limit(1);
  return existing ? { outcome: "not_failed" } : { outcome: "not_found" };
}

export async function listExistingScanStageIds(
  db: AppDb,
  organizationId: string,
  stageIds: string[],
) {
  if (!stageIds.length) return new Set<string>();
  // Discovery passes every staged publish it saw, which is unbounded; each id
  // is one bound parameter, so chunk below D1's cap (reserving a slot for the
  // organizationId parameter) or the sweep throws "too many SQL variables"
  // once an org stages ~100 items.
  const known = new Set<string>();
  for (const chunk of chunkForD1([...new Set(stageIds)], 1, 1)) {
    const rows = await db
      .select({ stageId: scans.stageId })
      .from(scans)
      .where(and(inArray(scans.stageId, chunk), eq(scans.organizationId, organizationId)));
    for (const row of rows) known.add(row.stageId);
  }
  return known;
}

export async function claimScanForRun(db: AppDb, scanId: string, organizationId: string) {
  const now = new Date();
  const claimed = await db
    .update(scans)
    .set({ status: "running", startedAt: now, updatedAt: now })
    .where(
      and(
        eq(scans.id, scanId),
        eq(scans.organizationId, organizationId),
        inArray(scans.status, [...NON_TERMINAL_STATUSES]),
      ),
    )
    .returning({ id: scans.id, status: scans.status });
  return claimed.length > 0;
}

// Names the scan's baseline as soon as the pipeline has resolved it, so the
// scan page can fetch that version's file list while the review still runs.
// A retry overwrites it, final persist writes it again from the same manifest,
// and a terminal row is never touched. A published pair is skipped: its row
// already names the registry-confirmed baseline it was created with, and the
// baseline manifest is reviewed bytes that must not replace it.
export async function recordScanBaseline(
  db: AppDb,
  input: {
    scanId: string;
    organizationId: string;
    previousPackageJson: PackageJsonSummary | null;
  },
) {
  await db
    .update(scans)
    .set({ previousVersion: recordedPreviousVersion(input.previousPackageJson) })
    .where(
      and(
        eq(scans.id, input.scanId),
        eq(scans.organizationId, input.organizationId),
        inArray(scans.status, [...NON_TERMINAL_STATUSES]),
        ne(scans.source, "published"),
      ),
    );
}

export async function markScanFailed(
  db: AppDb,
  scanId: string,
  organizationId: string,
  error: { message: string; code?: string; detail?: string },
) {
  await db
    .update(scans)
    .set({
      status: "failed",
      risk: "unknown",
      // A failed scan has no report, so it names no baseline, whatever the
      // pipeline recorded before it failed. A published pair keeps the one it
      // was requested with: that is an input, not a pipeline result, and
      // Review again restarts the same pair from it.
      previousVersion: sql`case when ${scans.source} = 'published' then ${scans.previousVersion} else null end`,
      errorJson: error,
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(scans.id, scanId),
        eq(scans.organizationId, organizationId),
        inArray(scans.status, [...NON_TERMINAL_STATUSES]),
      ),
    );
}

export async function discardScanAttempt(db: AppDb, scanId: string, organizationId: string) {
  const condition = and(eq(scans.id, scanId), eq(scans.organizationId, organizationId));
  await db.batch([reserveDeletedNpmPackages(db, condition), db.delete(scans).where(condition)]);
}

/**
 * Remove every scan attached to a gate. Used to discard a partially-completed
 * review batch before it is re-run, so a retry does not leave orphaned
 * per-package scans behind (cascades to scan_files / scan_findings). Safe only
 * once the caller holds the gate's review claim and no representative scan is
 * attached. A prior attempt may have completed some packages and written their
 * R2 artifacts, so pass the ARTIFACTS bucket to tear those down too — the scan
 * ids are read before the D1 delete so the per-scan artifact prefixes are known.
 */
export async function discardGateScans(
  db: AppDb,
  gateId: string,
  organizationId: string,
  artifactBucket?: R2Bucket,
) {
  const condition = and(eq(scans.gateId, gateId), eq(scans.organizationId, organizationId));
  const discarded = artifactBucket
    ? await db.select({ id: scans.id }).from(scans).where(condition)
    : [];
  await db.batch([reserveDeletedNpmPackages(db, condition), db.delete(scans).where(condition)]);
  await Promise.all(
    discarded.map(({ id }) => deleteScanArtifacts(artifactBucket, organizationId, id)),
  );
}
