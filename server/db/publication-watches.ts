import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNull,
  lte,
  ne,
  or,
  sql,
  type SQLWrapper,
} from "drizzle-orm";
import {
  blockingClaimRegistry,
  npmPackageClaimMatches,
  npmPackageManagementAllowed,
  preClaimRegistryMatches,
} from "./package-claims";
import { PUBLICATION_WATCH_LIMIT } from "./publication-watch-limit";
import type { AppDb } from "./client";
import {
  npmPackageClaims,
  publicationAlerts,
  publicationObservations,
  publicationWatchCandidates,
  publicationWatches,
  scans,
} from "./schema";

export type PublicationWatch = typeof publicationWatches.$inferSelect;
export { PUBLICATION_WATCH_LIMIT };
export type PublicationObservation = typeof publicationObservations.$inferSelect;
export class PublicationWatchLimitError extends Error {}
export class PublicationWatchOwnershipError extends Error {}
export class PublicationWatchManagementError extends Error {}

/**
 * A personal workspace's provisional claim pauses its watch until the owner
 * keeps or moves it. A shared organization's provisional claim (made by
 * automatic discovery) does not: anyone may watch a package they do not own,
 * so only the badge and automatic enrollment wait for its choice.
 */
function publicationWatchManagementPending(
  registryUrl: string,
  packageName: string | SQLWrapper,
  organizationId: string | SQLWrapper,
) {
  return sql<boolean>`(${npmPackageClaimMatches(registryUrl, packageName, organizationId)}
    and not ${npmPackageManagementAllowed(registryUrl, packageName, organizationId)}
    and ${organizationId} glob 'personal:*')`.mapWith(Boolean);
}

export function publicationWatchBlocked(
  registryUrl: string,
  packageName: string | SQLWrapper,
  organizationId: string | SQLWrapper,
) {
  return sql<boolean>`(${publicationWatchOwnershipConflict(registryUrl, packageName, organizationId)}
    or ${publicationWatchManagementPending(registryUrl, packageName, organizationId)})`.mapWith(
    Boolean,
  );
}

export async function getPublicationManagementPending(
  db: AppDb,
  organizationId: string,
  packageName: string,
  registryUrl = PUBLIC_NPM,
): Promise<boolean> {
  const [result] = await db.all<{ pending: number }>(
    sql`select ${publicationWatchManagementPending(registryUrl, packageName, organizationId)} as pending`,
  );
  return Boolean(result?.pending);
}

export async function getPublicationWatchBlocked(
  db: AppDb,
  organizationId: string,
  packageName: string,
  registryUrl = PUBLIC_NPM,
): Promise<boolean> {
  const [result] = await db.all<{ blocked: number }>(
    sql`select ${publicationWatchBlocked(registryUrl, packageName, organizationId)} as blocked`,
  );
  return Boolean(result?.blocked);
}

const PUBLIC_NPM = "https://registry.npmjs.org";

/**
 * Monitoring a public release needs no ownership, so a claim only silences an
 * organization that competed for or handed over management: one holding its
 * own staged reviews of the package. Anyone else keeps observing it, so the
 * first claimant (possibly holding a stolen read token) cannot switch off
 * every other organization's alerts for the release it is about to publish.
 */
export function publicationWatchOwnershipConflict(
  registryUrl: string,
  packageName: string | SQLWrapper,
  organizationId: string | SQLWrapper,
) {
  return sql<boolean>`((exists (select 1 from ${npmPackageClaims} claim
    where claim.registry_url = ${registryUrl} and claim.ecosystem = 'npm'
      and claim.package_name = ${packageName}
      and (claim.organization_id is null or claim.organization_id != ${organizationId}))
    or (exists (select 1 from ${npmPackageClaims} reserved
      where ${blockingClaimRegistry(sql`reserved.registry_url`, registryUrl)}
        and reserved.registry_url = '*' and reserved.ecosystem = 'npm'
        and reserved.package_name = ${packageName})
      and not ${npmPackageClaimMatches(registryUrl, packageName, organizationId)}))
    and exists (select 1 from scans staged_history
      where staged_history.organization_id = ${organizationId}
        and staged_history.source in ('manual', 'auto_discovery')
        and coalesce(staged_history.registry_package_name, staged_history.package_name) = ${packageName}
        and ${preClaimRegistryMatches(sql`staged_history.registry_url`, registryUrl)}))`.mapWith(
    Boolean,
  );
}

/**
 * Watches holding a slot. A watch deactivated by another organization's claim
 * can no longer poll, so it holds no slot.
 */
function publicationWatchSlotsUsed(registryUrl: string, organizationId: string | SQLWrapper) {
  return sql<number>`(select count(*) from publication_watches counted
    where counted.organization_id = ${organizationId}
      and not ${publicationWatchOwnershipConflict(registryUrl, sql`counted.package_name`, organizationId)})`;
}

/** Whether an organization has a free watch slot. */
export function publicationWatchCapacityAvailable(
  registryUrl: string,
  organizationId: string | SQLWrapper,
) {
  return sql<boolean>`(${publicationWatchSlotsUsed(registryUrl, organizationId)}
    < ${PUBLICATION_WATCH_LIMIT})`.mapWith(Boolean);
}

export async function getPublicationWatchSlotsFree(
  db: AppDb,
  organizationId: string,
  registryUrl = PUBLIC_NPM,
): Promise<number> {
  const [result] = await db.all<{ used: number }>(
    sql`select ${publicationWatchSlotsUsed(registryUrl, organizationId)} as used`,
  );
  return Math.max(0, PUBLICATION_WATCH_LIMIT - (result?.used ?? 0));
}

export async function getPublicationOwnershipConflict(
  db: AppDb,
  organizationId: string,
  packageName: string,
  registryUrl = PUBLIC_NPM,
): Promise<boolean> {
  const [result] = await db.all<{ conflict: number }>(
    sql`select ${publicationWatchOwnershipConflict(registryUrl, packageName, organizationId)} as conflict`,
  );
  return Boolean(result?.conflict);
}

/**
 * Whether a publication alert is settled by its post-release review: approved,
 * and the reviewed bytes are the published ones. Anything else (a decline,
 * no decision yet, or approving bytes that differ or were never compared)
 * leaves it open: only a decision on the published bytes speaks for them.
 * `alias` names the `publication_alerts` row in the enclosing query.
 */
export function publicationAlertSettled(alias: "a" | "publication_alerts") {
  return sql.raw(
    `(coalesce(${alias}.resolution, '') = 'approved_after_release' and coalesce(${alias}.reviewed_bytes, '') = 'match')`,
  );
}

const unresolvedAlertCount = sql<number>`(select count(*) from publication_alerts a where a.organization_id = publication_watches.organization_id and a.package_name = publication_watches.package_name and a.acknowledged_at is null and not ${publicationAlertSettled("a")} and exists(select 1 from publication_observations o where o.watch_id = publication_watches.id and o.organization_id = a.organization_id and o.version = a.version))`;

/**
 * How long a problem must last before it counts as a coverage gap: shorter
 * outages resolve on their own and are shown only as the watch's last problem.
 */
const COVERAGE_GAP_AFTER_MS = 60 * 60 * 1000;

/**
 * Why a published release can stay unverified: its bytes could not be hashed
 * or located, so at best npm's own declared shasum was compared. Those outlast
 * a transient failure once they persist past `COVERAGE_GAP_AFTER_MS`, and the
 * organization is told once.
 */
const RELEASE_COVERAGE_GAP_REASONS = [
  "artifact_too_large",
  "artifact_timeout",
  "artifact_unavailable",
  "artifact_identity_invalid",
] as const;

function releaseCoverageGap(now: Date) {
  return and(
    eq(publicationObservations.status, "unknown"),
    inArray(publicationObservations.reason, [...RELEASE_COVERAGE_GAP_REASONS]),
    lte(publicationObservations.firstSeenAt, new Date(now.getTime() - COVERAGE_GAP_AFTER_MS)),
  );
}

// Correlated form of `releaseCoverageGap` for the watch listings.
const unverifiedReleaseCount = () =>
  sql<number>`(select count(*) from publication_observations o where o.watch_id = publication_watches.id and o.organization_id = publication_watches.organization_id and o.status = 'unknown' and o.reason in ${sql.raw(`(${RELEASE_COVERAGE_GAP_REASONS.map((reason) => `'${reason}'`).join(", ")})`)} and o.first_seen_at <= ${Date.now() - COVERAGE_GAP_AFTER_MS})`;

const releaseCount = sql<number>`(select count(*) from publication_observations o where o.watch_id = publication_watches.id and o.organization_id = publication_watches.organization_id)`;

const watchColumns = (registryUrl: string) => ({
  ...getTableColumns(publicationWatches),
  unresolvedAlertCount,
  releaseCount,
  unverifiedReleaseCount: unverifiedReleaseCount(),
  managementPending: publicationWatchManagementPending(
    registryUrl,
    sql`publication_watches.package_name`,
    sql`publication_watches.organization_id`,
  ),
  ownershipConflict: publicationWatchOwnershipConflict(
    registryUrl,
    sql`publication_watches.package_name`,
    sql`publication_watches.organization_id`,
  ),
});

/**
 * Watches that need attention first, so the dashboard's first page never hides
 * one: unacknowledged alerts, then a "not verified" badge or a coverage gap
 * the row shows (the client applies the same threshold).
 */
const attentionRank = () =>
  sql<number>`case when ${unresolvedAlertCount} > 0 then 0
    when ${unverifiedReleaseCount()} > 0
      or (publication_watches.coverage_gap is not null
        and publication_watches.coverage_gap_since <= ${Date.now() - COVERAGE_GAP_AFTER_MS}) then 1
    else 2 end`;

/** Newest first within each attention rank, so a watch just added stays near the top. */
export function listPublicationWatches(
  db: AppDb,
  organizationId: string,
  registryUrl = PUBLIC_NPM,
) {
  return db
    .select(watchColumns(registryUrl))
    .from(publicationWatches)
    .where(eq(publicationWatches.organizationId, organizationId))
    .orderBy(attentionRank(), desc(publicationWatches.createdAt), desc(publicationWatches.id));
}
export async function getPublicationWatchByPackage(
  db: AppDb,
  organizationId: string,
  packageName: string,
  registryUrl = PUBLIC_NPM,
) {
  const [watch] = await db
    .select(watchColumns(registryUrl))
    .from(publicationWatches)
    .where(
      and(
        eq(publicationWatches.organizationId, organizationId),
        eq(publicationWatches.packageName, packageName),
      ),
    )
    .limit(1);
  return watch ?? null;
}

/**
 * Why a package is or is not watched, from the organization's own enrollment
 * evidence. `pending` enrolls at the next reconciliation; `deferred` waits for
 * a free slot under the watch limit; `suggested` is a workflow-gate package
 * whose public visibility nothing has confirmed; `stopped` is a persisted
 * opt-out; `not_enrolled` means no public release was seen here at all.
 */
export type PublicationEnrollment =
  | { state: "watched" }
  | { state: "stopped"; stoppedAt: Date }
  | { state: "suggested" }
  | { state: "pending" }
  | { state: "deferred" }
  | { state: "not_enrolled" };

export async function getPublicationEnrollment(
  db: AppDb,
  organizationId: string,
  packageName: string,
  registryUrl = PUBLIC_NPM,
): Promise<PublicationEnrollment> {
  const [candidate] = await db
    .select({
      source: publicationWatchCandidates.source,
      stoppedAt: publicationWatchCandidates.stoppedAt,
    })
    .from(publicationWatchCandidates)
    .where(
      and(
        eq(publicationWatchCandidates.organizationId, organizationId),
        eq(publicationWatchCandidates.packageName, packageName),
      ),
    )
    .limit(1);
  if (!candidate) return { state: "not_enrolled" };
  if (candidate.stoppedAt) return { state: "stopped", stoppedAt: candidate.stoppedAt };
  if (candidate.source === "workflow_gate") return { state: "suggested" };
  if (candidate.source !== "manual") {
    // Auto-enrollment only enrolls packages this organization manages, so a
    // candidate awaiting audit, a management choice, or held elsewhere never
    // enrolls on its own.
    const [managed] = await db.all<{ allowed: number }>(
      sql`select ${npmPackageManagementAllowed(registryUrl, packageName, organizationId)} as allowed`,
    );
    if (!managed?.allowed) return { state: "not_enrolled" };
  }
  const [capacity] = await db.all<{ available: number }>(
    sql`select ${publicationWatchCapacityAvailable(registryUrl, organizationId)} as available`,
  );
  return { state: capacity?.available ? "pending" : "deferred" };
}

export async function getPublicationWatch(
  db: AppDb,
  organizationId: string,
  id: string,
  registryUrl = PUBLIC_NPM,
) {
  const [watch] = await db
    .select(watchColumns(registryUrl))
    .from(publicationWatches)
    .where(
      and(eq(publicationWatches.organizationId, organizationId), eq(publicationWatches.id, id)),
    )
    .limit(1);
  return watch ?? null;
}
/** `packageName` is validated against the registry's name grammar by the caller. */
export async function createPublicationWatch(
  db: AppDb,
  organizationId: string,
  packageName: string,
  registryUrl = PUBLIC_NPM,
) {
  const id = crypto.randomUUID();
  const now = new Date();
  // Clear stop intent only when the cap allows a watch (or one already exists).
  await db.batch([
    db
      .insert(publicationWatches)
      .select(
        sql`select ${id}, ${organizationId}, ${packageName}, 'manual', ${now.getTime()}, null, null, null, null, null, null where ${publicationWatchCapacityAvailable(registryUrl, organizationId)} and not ${publicationWatchBlocked(registryUrl, packageName, organizationId)}`,
      )
      .onConflictDoNothing({
        target: [publicationWatches.organizationId, publicationWatches.packageName],
      }),
    db
      .insert(publicationWatchCandidates)
      .select(
        sql`select ${crypto.randomUUID()}, ${organizationId}, ${packageName}, 'manual', ${now.getTime()}, null where exists(select 1 from publication_watches where organization_id = ${organizationId} and package_name = ${packageName}) and not ${publicationWatchBlocked(registryUrl, packageName, organizationId)}`,
      )
      .onConflictDoUpdate({
        target: [publicationWatchCandidates.organizationId, publicationWatchCandidates.packageName],
        set: { stoppedAt: null },
      }),
  ]);
  const [watch] = await db
    .select(watchColumns(registryUrl))
    .from(publicationWatches)
    .where(
      and(
        eq(publicationWatches.organizationId, organizationId),
        eq(publicationWatches.packageName, packageName),
      ),
    )
    .limit(1);
  if (
    watch?.managementPending ||
    (!watch &&
      (await getPublicationManagementPending(db, organizationId, packageName, registryUrl)))
  )
    throw new PublicationWatchManagementError(
      "Choose an organization for this package before enabling monitoring.",
    );
  if (
    watch?.ownershipConflict ||
    (!watch &&
      (await getPublicationOwnershipConflict(db, organizationId, packageName, registryUrl)))
  )
    throw new PublicationWatchOwnershipError(
      "This package is already assigned to another organization.",
    );
  if (!watch)
    throw new PublicationWatchLimitError(
      `At most ${PUBLICATION_WATCH_LIMIT} packages can be monitored per organization`,
    );
  return watch;
}
export async function deletePublicationWatch(db: AppDb, organizationId: string, id: string) {
  const now = new Date();
  // Suppression and deletion commit together; a stale discovery cannot recreate
  // a removed watch, and explicit re-enrollment gets a fresh identity.
  const [, rows] = await db.batch([
    db
      .insert(publicationWatchCandidates)
      .select(
        sql`select ${crypto.randomUUID()}, organization_id, package_name, 'manual', ${now.getTime()}, ${now.getTime()} from publication_watches where organization_id = ${organizationId} and id = ${id}`,
      )
      .onConflictDoUpdate({
        target: [publicationWatchCandidates.organizationId, publicationWatchCandidates.packageName],
        set: { stoppedAt: now },
      }),
    db
      .delete(publicationWatches)
      .where(
        and(eq(publicationWatches.organizationId, organizationId), eq(publicationWatches.id, id)),
      )
      .returning({ id: publicationWatches.id }),
  ]);
  return rows.length > 0;
}
export function listPublicationObservations(db: AppDb, organizationId: string, watchId: string) {
  return db
    .select({
      ...getTableColumns(publicationObservations),
      acknowledgedAt: publicationAlerts.acknowledgedAt,
      coverageGap: sql<boolean>`coalesce(${releaseCoverageGap(new Date())}, 0)`.mapWith(Boolean),
      // The post-release review started from this release's alert, and what
      // the organization decided on it. `status` above stays the verdict.
      reviewScanId: publicationAlerts.reviewScanId,
      reviewStatus: scans.status,
      reviewDecision: scans.decision,
      resolution: publicationAlerts.resolution,
      resolvedAt: publicationAlerts.resolvedAt,
      resolutionBadge: publicationAlerts.resolutionBadge,
      reviewedBytes: publicationAlerts.reviewedBytes,
    })
    .from(publicationObservations)
    .innerJoin(publicationWatches, eq(publicationWatches.id, publicationObservations.watchId))
    .leftJoin(
      publicationAlerts,
      and(
        eq(publicationAlerts.organizationId, publicationObservations.organizationId),
        eq(publicationAlerts.packageName, publicationWatches.packageName),
        eq(publicationAlerts.version, publicationObservations.version),
      ),
    )
    .leftJoin(
      scans,
      and(
        eq(scans.id, publicationAlerts.reviewScanId),
        eq(scans.organizationId, publicationObservations.organizationId),
      ),
    )
    .where(
      and(
        eq(publicationObservations.organizationId, organizationId),
        eq(publicationObservations.watchId, watchId),
      ),
    )
    .orderBy(
      // Open alerts first, a release the AI reviewer flagged ahead of the rest.
      sql`case when ${publicationAlerts.id} is not null and ${publicationAlerts.acknowledgedAt} is null and not ${publicationAlertSettled("publication_alerts")} then (case when ${publicationObservations.reason} = 'ai_flagged_without_decision' then 0 else 1 end) else 2 end`,
      desc(publicationObservations.firstSeenAt),
      desc(publicationObservations.id),
    )
    .limit(100);
}

type WatchKey = { id: string; organizationId: string };

function watchKey(watch: WatchKey) {
  return and(
    eq(publicationWatches.id, watch.id),
    eq(publicationWatches.organizationId, watch.organizationId),
  );
}

/**
 * Record the package-wide reason no release can be verified right now, keeping
 * when it began while it persists, or clear it after a check got past it.
 */
export async function recordWatchCoverageGap(
  db: AppDb,
  watch: WatchKey,
  reason: string | null,
  now: Date,
  options: { weak?: boolean } = {},
) {
  if (reason === null) {
    await db
      .update(publicationWatches)
      .set({ coverageGap: null, coverageGapSince: null, coverageGapNotifiedAt: null })
      .where(and(watchKey(watch), sql`${publicationWatches.coverageGap} is not null`));
    return;
  }
  // A weak reason (a failed read) never replaces a recorded gap or restarts it.
  await db
    .update(publicationWatches)
    .set({ coverageGap: reason, coverageGapSince: now, coverageGapNotifiedAt: null })
    .where(
      and(
        watchKey(watch),
        options.weak
          ? isNull(publicationWatches.coverageGap)
          : or(isNull(publicationWatches.coverageGap), ne(publicationWatches.coverageGap, reason)),
      ),
    );
}

/**
 * Take the one notice for the watch's package-wide gap once it has lasted past
 * `COVERAGE_GAP_AFTER_MS`. Returns the gap's reason when this caller must send it.
 */
export async function claimWatchCoverageNotice(db: AppDb, watch: WatchKey, now: Date) {
  const [claimed] = await db
    .update(publicationWatches)
    .set({ coverageGapNotifiedAt: now })
    .where(
      and(
        watchKey(watch),
        isNull(publicationWatches.coverageGapNotifiedAt),
        lte(publicationWatches.coverageGapSince, new Date(now.getTime() - COVERAGE_GAP_AFTER_MS)),
      ),
    )
    .returning({ reason: publicationWatches.coverageGap });
  return claimed?.reason ?? null;
}

/** Give back a notice claim whose delivery failed, so a later check sends it. */
export async function releaseWatchCoverageNotice(db: AppDb, watch: WatchKey, claimedAt: Date) {
  await db
    .update(publicationWatches)
    .set({ coverageGapNotifiedAt: null })
    .where(and(watchKey(watch), eq(publicationWatches.coverageGapNotifiedAt, claimedAt)));
}

/** Releases of this watch that are coverage gaps nobody has been told about, oldest first. */
export function listUnnotifiedReleaseCoverageGaps(db: AppDb, watch: WatchKey, now: Date) {
  return db
    .select({
      id: publicationObservations.id,
      version: publicationObservations.version,
      reason: publicationObservations.reason,
    })
    .from(publicationObservations)
    .where(
      and(
        eq(publicationObservations.watchId, watch.id),
        eq(publicationObservations.organizationId, watch.organizationId),
        isNull(publicationObservations.coverageNotifiedAt),
        releaseCoverageGap(now),
      ),
    )
    .orderBy(asc(publicationObservations.firstSeenAt), asc(publicationObservations.id))
    .limit(5);
}

/** Take the one notice for a release coverage gap; false when another check holds it. */
export async function claimReleaseCoverageNotice(
  db: AppDb,
  input: { organizationId: string; observationId: string },
  now: Date,
) {
  const claimed = await db
    .update(publicationObservations)
    .set({ coverageNotifiedAt: now })
    .where(
      and(
        eq(publicationObservations.id, input.observationId),
        eq(publicationObservations.organizationId, input.organizationId),
        isNull(publicationObservations.coverageNotifiedAt),
        releaseCoverageGap(now),
      ),
    )
    .returning({ id: publicationObservations.id });
  return claimed.length > 0;
}

export async function releaseReleaseCoverageNotice(
  db: AppDb,
  input: { organizationId: string; observationId: string },
  claimedAt: Date,
) {
  await db
    .update(publicationObservations)
    .set({ coverageNotifiedAt: null })
    .where(
      and(
        eq(publicationObservations.id, input.observationId),
        eq(publicationObservations.organizationId, input.organizationId),
        eq(publicationObservations.coverageNotifiedAt, claimedAt),
      ),
    );
}

/**
 * Hand a quiet release back to the monitor once someone decides a review of
 * its version. `undecided_low_risk` settles like any verdict, so without this
 * a rejection recorded after publication would never become the alert (and
 * the post-release decline) it is for. Marked unknown, the next check
 * re-reads it from its stored digests; observations of any other status are
 * never touched.
 */
export async function reopenQuietPublicationObservations(
  db: AppDb,
  organizationId: string,
  scanIds: readonly string[],
) {
  if (!scanIds.length) return;
  // Qualified by hand: the subquery's tables share column names with the
  // updated one.
  await db
    .update(publicationObservations)
    .set({ status: "unknown", reason: "decided_after_observation" })
    .where(
      and(
        eq(publicationObservations.organizationId, organizationId),
        eq(publicationObservations.status, "undecided_low_risk"),
        sql`exists (select 1 from publication_watches w join scans s on s.organization_id = w.organization_id and s.package_name = w.package_name where w.id = publication_observations.watch_id and w.organization_id = publication_observations.organization_id and s.staged_version = publication_observations.version and s.id in (${sql.join(
          scanIds.map((id) => sql`${id}`),
          sql`, `,
        )}))`,
      ),
    );
}
