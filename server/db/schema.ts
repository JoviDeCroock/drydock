import { sql } from "drizzle-orm";
import type { OrganizationRole } from "../lib/auth/roles";
import type {
  ApiKeyAccess,
  DependencyReviewConclusionValue,
  DependencyReviewStatus,
  GithubAppInstallationStatus,
  InvitationStatus,
  NpmConnectionValidationStatus,
  ReportViewSurface,
  ScanDecision,
  ScanSource,
  ScanStatus,
  WorkflowGateDecision,
  WorkflowGateStatus,
} from "./enums";
import {
  sqliteTable,
  text,
  integer,
  index,
  uniqueIndex,
  primaryKey,
  type AnySQLiteColumn,
} from "drizzle-orm/sqlite-core";

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  twoFactorEnabled: integer("two_factor_enabled", { mode: "boolean" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const organizations = sqliteTable(
  "organizations",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    ownerUserId: text("owner_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    // When true, every member must prove a fresh second factor before deciding a
    // release gate — and a member who has not enrolled in 2FA cannot decide one
    // at all. Off by default so existing orgs keep today's per-user step-up
    // behavior (enrolled members step up; others decide without a code).
    requireTwoFactorForReleaseDecisions: integer("require_two_factor_for_release_decisions", {
      mode: "boolean",
    })
      .notNull()
      .default(false),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => ({
    ownerIdx: index("organizations_owner_idx").on(table.ownerUserId),
  }),
);

export const npmPackageClaims = sqliteTable(
  "npm_package_claims",
  {
    // '*' reserves a deleted legacy identity whose registry was never captured;
    // it is never an owning claim and cannot authorize a scan or public badge.
    registryUrl: text("registry_url").notNull(),
    ecosystem: text("ecosystem").$type<"npm">().notNull(),
    packageName: text("package_name").notNull(),
    // Organization deletion retains the reservation; reconnecting a token or
    // deleting a failed scan must never reopen a package for another claimant.
    organizationId: text("organization_id").references(() => organizations.id, {
      onDelete: "set null",
    }),
    firstStageId: text("first_stage_id").notNull(),
    claimedAt: integer("claimed_at", { mode: "timestamp_ms" }).notNull(),
    managementConfirmedAt: integer("management_confirmed_at", { mode: "timestamp_ms" }),
  },
  (table) => ({
    packagePk: primaryKey({ columns: [table.registryUrl, table.ecosystem, table.packageName] }),
    orgIdx: index("npm_package_claims_org_idx").on(table.organizationId),
  }),
);

/**
 * Packages an organization said are not its own after automatic discovery
 * claimed them provisionally. npm's stage listing can include packages a token
 * was not scoped to (a member's personal packages), so discovery skips these,
 * and the organization's own reviews of them stop counting as pre-claim
 * history, letting the real owner claim. A member's explicit review of the
 * package clears it.
 */
export const npmPackageExclusions = sqliteTable(
  "npm_package_exclusions",
  {
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    registryUrl: text("registry_url").notNull(),
    packageName: text("package_name").notNull(),
    excludedAt: integer("excluded_at", { mode: "timestamp_ms" }).notNull(),
    excludedBy: text("excluded_by").references(() => user.id, { onDelete: "set null" }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.organizationId, table.registryUrl, table.packageName] }),
    packageIdx: index("npm_package_exclusions_package_idx").on(
      table.registryUrl,
      table.packageName,
    ),
  }),
);

export const organizationMembers = sqliteTable(
  "organization_members",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    role: text("role").$type<OrganizationRole>().notNull().default("owner"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => ({
    userIdx: index("organization_members_user_idx").on(table.userId),
    memberUniqueIdx: uniqueIndex("organization_members_org_user_unique_idx").on(
      table.organizationId,
      table.userId,
    ),
  }),
);

export const organizationInvitations = sqliteTable(
  "organization_invitations",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    role: text("role").$type<OrganizationRole>().notNull().default("member"),
    tokenHash: text("token_hash").notNull(),
    status: text("status").$type<InvitationStatus>().notNull().default("pending"),
    invitedByUserId: text("invited_by_user_id").references(() => user.id, { onDelete: "set null" }),
    acceptedByUserId: text("accepted_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    acceptedAt: integer("accepted_at", { mode: "timestamp_ms" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => ({
    tokenHashUniqueIdx: uniqueIndex("organization_invitations_token_hash_unique_idx").on(
      table.tokenHash,
    ),
    orgStatusIdx: index("organization_invitations_org_status_idx").on(
      table.organizationId,
      table.status,
    ),
    orgEmailIdx: index("organization_invitations_org_email_idx").on(
      table.organizationId,
      table.email,
    ),
  }),
);

export const organizationNotificationRecipients = sqliteTable(
  "organization_notification_recipients",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    createdByUserId: text("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => ({
    orgEmailUniqueIdx: uniqueIndex("organization_notification_recipients_org_email_unique_idx").on(
      table.organizationId,
      table.email,
    ),
  }),
);

// Organization API keys (docs/api-keys.md). Only the SHA-256 of the
// secret is stored; `prefix` is the non-secret head shown in settings. A key
// authenticates only while its creator is a member of its organization
// (`findApiKeyByHash` joins the membership); removing the member or deleting
// the account also deletes the rows.
export const organizationApiKeys = sqliteTable(
  "organization_api_keys",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    prefix: text("prefix").notNull(),
    keyHash: text("key_hash").notNull(),
    access: text("access").$type<ApiKeyAccess>().notNull().default("read"),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    // The creator's step-up on a key decision (docs/api-keys.md): wrong codes in
    // a row, which revoke the key at the limit, and the last TOTP time step
    // accepted, so no code is accepted twice.
    failedTotpAttempts: integer("failed_totp_attempts").notNull().default(0),
    lastTotpStep: integer("last_totp_step"),
  },
  (table) => ({
    keyHashUniqueIdx: uniqueIndex("organization_api_keys_key_hash_unique_idx").on(table.keyHash),
    creatorIdx: index("organization_api_keys_creator_idx").on(
      table.organizationId,
      table.createdByUserId,
    ),
  }),
);

export const scans = sqliteTable(
  "scans",
  {
    id: text("id").primaryKey(),
    stageId: text("stage_id").notNull(),
    organizationId: text("organization_id").references(() => organizations.id, {
      onDelete: "cascade",
    }),
    ownerUserId: text("owner_user_id").references(() => user.id, { onDelete: "set null" }),
    // Workflow-gate reviews link each per-package scan back to its gate. A
    // monorepo release bundle produces several `workflow_gate` scans that share
    // one `gate_id`; the gate decision aggregates across them. Null for ordinary
    // (npm/manual) scans.
    gateId: text("gate_id").references((): AnySQLiteColumn => githubWorkflowGates.id, {
      onDelete: "set null",
    }),
    packageName: text("package_name"),
    stagedVersion: text("staged_version"),
    // When the registry says the staged artifact was created, captured while
    // the review row is written. The completed report carries the same stamp
    // inside its staged details, but a review that fails or is still queued
    // never writes one, and the release timeline still has to show when the
    // release reached the registry.
    stagedCreatedAt: integer("staged_created_at", { mode: "timestamp_ms" }),
    // The registry's own SHA-1 for the staged artifact, from the stage record
    // the scan was queued from. Persisted up front so a review still in flight
    // (no computed digest yet) can be matched against the published bytes.
    stagedDeclaredSha1: text("staged_declared_sha1"),
    // Registry base URL captured when this staged release was discovered. npm
    // package coordinates are registry-local, so later connection edits must
    // never make an old scan query a different registry for the same name and
    // version.
    registryUrl: text("registry_url"),
    // Immutable registry-control-plane coordinates captured alongside
    // `registryUrl`. `packageName` / `stagedVersion` are intentionally replaced
    // with the inspected tarball manifest after a successful scan, and hostile
    // bytes must never be allowed to retarget a credentialed registry lookup.
    registryPackageName: text("registry_package_name"),
    registryVersion: text("registry_version"),
    previousVersion: text("previous_version"),
    risk: text("risk").notNull().default("unknown"),
    status: text("status").$type<ScanStatus>().notNull().default("pending"),
    source: text("source").$type<ScanSource>().notNull().default("manual"),
    decision: text("decision").$type<ScanDecision>(),
    decisionReason: text("decision_reason"),
    decidedByUserId: text("decided_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
    summaryJson: text("summary_json", { mode: "json" }),
    aiJson: text("ai_json", { mode: "json" }),
    errorJson: text("error_json", { mode: "json" }),
    changedFileCount: integer("changed_file_count"),
    findingCount: integer("finding_count"),
    riskSummaryJson: text("risk_summary_json", { mode: "json" }),
    reportVersion: integer("report_version"),
    reportDigest: text("report_digest"),
    artifactStorageVersion: integer("artifact_storage_version"),
    artifactManifestKey: text("artifact_manifest_key"),
    artifactManifestDigest: text("artifact_manifest_digest"),
    artifactManifestSize: integer("artifact_manifest_size"),
    reportArtifactKey: text("report_artifact_key"),
    fileSamplesArtifactKey: text("file_samples_artifact_key"),
    diffArtifactKey: text("diff_artifact_key"),
    // Public share link. A non-null token makes the completed scan's canonical
    // report export readable (unauthenticated) at /public/reports/:token.
    // Revoking or superseding the registry stage sets the token back to null;
    // the token itself is the only capability — there is no separate "enabled"
    // flag to drift out of sync.
    publicShareToken: text("public_share_token"),
    publicSharedAt: integer("public_shared_at", { mode: "timestamp_ms" }),
    publicSharedByUserId: text("public_shared_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    // Existing share tokens predate file-sample disclosure. Default false keeps
    // those capabilities evidence-only until an owner/admin deliberately
    // re-shares; newly created shares opt in when their token is minted.
    publicShareIncludesFiles: integer("public_share_includes_files", { mode: "boolean" })
      .notNull()
      .default(false),
    // Public threat-feed listing is a second, separate opt-in on top of the
    // share link: a shared report is reachable by anyone holding the link,
    // but only feed-listed scans appear in the discoverable
    // /public/threat-feed.json index. Cleared whenever the share is revoked or
    // the registry stage is superseded.
    publicFeedListedAt: integer("public_feed_listed_at", { mode: "timestamp_ms" }),
    // Ecosystem-prefixed canonical package identity used by the public badge.
    // Populated only while feed-listed, so private shares stay unqueryable by
    // package name and PyPI/VS Code aliases resolve through one indexed key.
    publicPackageKey: text("public_package_key"),
    // The *release line* a scan belongs to (`badgeReleaseLineKey`), written for
    // every badge-eligible scan whether or not it is shared: npm's name for a
    // staged scan, even when the manifest disagrees with it, and the claimed
    // name for a gate scan. Not an authorization signal: a row answers only
    // through `public_package_key` + `public_feed_listed_at` or `badge_public`,
    // all of which require a public name. It answers one question the badge
    // cannot answer from its candidates alone — has this package released
    // again since the review the badge is quoting — so a green badge cannot
    // keep vouching for a superseded version. Null for sources that may never
    // occupy a badge.
    badgePackageKey: text("badge_package_key"),
    // Whether this review may answer the badge with no opt-in at all.
    //
    // A badge is a name-keyed anonymous surface, so "no opt-in" is only safe
    // where four things are provable at write time, and it fails closed if
    // any is not (`isDefaultBadgePublic`): the source is registry-verified and
    // the manifest agrees with npm's name for the stage (npm let the
    // organization's token read this exact stage, so this is its own review of
    // that package, not a manifest claim); the registry is the public npm
    // registry; and npm's own `access` for the stage is `public`, from the
    // stage record rather than the name shape or the tarball's `publishConfig`;
    // and the scan verified the bytes it read against npm's digest, so the
    // published tarball can later be compared with them.
    //
    // Encoded once here rather than re-derived by readers: a disclosure gate
    // should not be an inference three columns deep.
    badgePublic: integer("badge_public", { mode: "boolean" }).notNull().default(false),
    // npm's own lifecycle status for this exact package version, as reported by
    // `GET /-/package/{name}/version/{version}/status`. This is the registry's
    // view of the release, never Drydock's: `decision` records what the
    // organization decided, this records what npm did with it afterwards.
    // Null means "not known" — the lookup is best-effort and npm answers 404
    // for both an unknown version and an unauthorized one, so absence can never
    // be read as a negative signal.
    registryVersionStatus: text("registry_version_status"),
    // When npm last returned the status above. Kept separate from the attempt
    // clock so a transient failure never makes a known status look freshly
    // observed or erases it from the workbench/report export.
    registryVersionStatusAt: integer("registry_version_status_at", { mode: "timestamp_ms" }),
    // When the lookup last ran, whether or not it produced a status. This is
    // the throttle and overlap fence: an unresolvable scan costs one call per
    // interval, and an older in-flight sweep cannot overwrite a newer result.
    registryVersionStatusAttemptedAt: integer("registry_version_status_attempted_at", {
      mode: "timestamp_ms",
    }),
    // Durable release-target tombstone. Creating a newer review for the same
    // registry/package/version stamps every older scan, so deleting a failed
    // newer scan can never make historical stage ids eligible again.
    registryStatusSupersededAt: integer("registry_status_superseded_at", {
      mode: "timestamp_ms",
    }),
    // Send-once stamp for the "you approved this, npm is still waiting" nudge.
    // A separate column rather than an event lookup because the sweep decides
    // whether to send while holding only this row.
    registryPublishReminderAt: integer("registry_publish_reminder_at", { mode: "timestamp_ms" }),
    // Send-once stamp for the "npm finished validating, you can approve now"
    // notice. Claimed conditionally on the observation that triggered it, so
    // overlapping sweeps observing the same transition cannot both send.
    registryApprovableNotifiedAt: integer("registry_approvable_notified_at", {
      mode: "timestamp_ms",
    }),
    // npm's own publication time for this registry package version (the
    // packument's `time[version]`), stamped when this organization's
    // publication monitor observes the release. The version status above only
    // bounds publication ("published by the time we asked"); this is the exact
    // moment, and null whenever no watch saw the release.
    registryPublishedAt: integer("registry_published_at", { mode: "timestamp_ms" }),
    // Authenticated report loads by organization members (`GET /api/v1/scans/:id`
    // on a completed scan). Per scan, never per user: the question is whether
    // anyone opened the report, not who. A load is not a review.
    reportFirstViewedAt: integer("report_first_viewed_at", { mode: "timestamp_ms" }),
    reportLastViewedAt: integer("report_last_viewed_at", { mode: "timestamp_ms" }),
    // Null on rows created before view tracking existed, whose earlier loads
    // were never recorded; `createScanJob` writes 0. A null count therefore
    // means "the first recorded view may not be the first view", which keeps
    // "not opened" from being claimed for a review nobody was counting.
    reportViewCount: integer("report_view_count"),
    // How the first recorded load arrived: `web`, or `notification` for a
    // landing from an email or Slack link.
    reportFirstViewSurface: text("report_first_view_surface").$type<ReportViewSurface>(),
    startedAt: integer("started_at", { mode: "timestamp_ms" }),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => ({
    orgIdx: index("scans_org_idx").on(table.organizationId),
    ownerIdx: index("scans_owner_idx").on(table.ownerUserId),
    stageIdx: index("scans_stage_id_idx").on(table.stageId),
    packageIdx: index("scans_package_idx").on(table.packageName),
    // Serves the badge lookup, which filters on the canonical public key (not
    // package_name) and orders by completed_at. Keyed on the wrong column this
    // index covered nothing and taxed every write to the busiest table.
    publicPackageKeyCompletedIdx: index("scans_public_package_key_completed_idx").on(
      table.publicPackageKey,
      table.completedAt,
    ),
    // Serves the staleness probe: newest release on a line, listed or not.
    badgePackageKeyCompletedIdx: index("scans_badge_package_key_completed_idx").on(
      table.badgePackageKey,
      table.completedAt,
    ),
    gateIdx: index("scans_gate_org_idx").on(table.gateId, table.organizationId),
    artifactBackfillIdx: index("scans_artifact_backfill_idx").on(
      table.organizationId,
      table.status,
      table.artifactStorageVersion,
      table.id,
    ),
    orgDecisionCreatedIdx: index("scans_org_decision_created_idx").on(
      table.organizationId,
      table.decision,
      table.createdAt,
    ),
    orgCreatedIdx: index("scans_org_created_idx").on(
      table.organizationId,
      table.createdAt,
      table.id,
    ),
    // Serves the discovery sweep's "which reviewed releases still need a
    // registry status?" scan, which filters by organization and orders by the
    // last attempt. Without it that query walks every scan the org has ever
    // run, every 15 minutes.
    orgRegistryStatusIdx: index("scans_org_registry_status_idx").on(
      table.organizationId,
      table.registryUrl,
      table.registryStatusSupersededAt,
      table.registryVersionStatus,
      table.registryVersionStatusAttemptedAt,
    ),
    // Supports the correlated newest-incarnation guard in the registry-status
    // sweep. A package version can be rejected and staged again under a new
    // stage id, and duplicate manual reviews can also exist for one stage.
    orgRegistryReleaseIdx: index("scans_org_registry_release_idx").on(
      table.organizationId,
      table.registryUrl,
      table.registryPackageName,
      table.registryVersion,
      table.createdAt,
      table.id,
    ),
    // Account deletion nulls decided_by_user_id by user id, and D1 enforces the
    // user FK on delete; without this index both walk the whole table.
    decidedByIdx: index("scans_decided_by_idx").on(table.decidedByUserId),
    // Same reasoning for the share attribution column: account deletion nulls it
    // by user id, and the FK is checked on every user delete.
    publicSharedByIdx: index("scans_public_shared_by_idx").on(table.publicSharedByUserId),
    publicShareTokenUniqueIdx: uniqueIndex("scans_public_share_token_unique_idx").on(
      table.publicShareToken,
    ),
    publicFeedListedIdx: index("scans_public_feed_listed_idx").on(table.publicFeedListedAt),
    // Serves the publication cron's "which organizations have gate reviews not
    // yet recorded as suggestions?" branch, which otherwise walks every scan
    // every 15 minutes. Partial, so only gate reviews pay for it; the query must
    // repeat these exact terms for SQLite to choose it.
    workflowGateEnrollmentIdx: index("scans_workflow_gate_enrollment_idx")
      .on(table.organizationId, table.packageName)
      .where(sql`${table.source} = 'workflow_gate' and ${table.status} = 'complete'`),
    // No standalone public_package_key index: the composite above has it as a
    // leading column, so it already serves an equality lookup on the key alone.
  }),
);

export const scanEvents = sqliteTable(
  "scan_events",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    actorUserId: text("actor_user_id").references(() => user.id, { onDelete: "set null" }),
    scanId: text("scan_id").references(() => scans.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    metadataJson: text("metadata_json", { mode: "json" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => ({
    orgCreatedIdx: index("scan_events_org_created_idx").on(table.organizationId, table.createdAt),
    scanIdx: index("scan_events_scan_idx").on(table.scanId),
    // The retention sweep deletes by bare created_at; the (org, created_at)
    // index cannot serve that, so without this it scans the whole audit table.
    createdIdx: index("scan_events_created_idx").on(table.createdAt),
    // Account deletion nulls actor_user_id by user id, and D1 enforces the user
    // FK on delete; both need a direct index on the column.
    actorIdx: index("scan_events_actor_idx").on(table.actorUserId),
  }),
);

export const rateLimits = sqliteTable(
  "rate_limits",
  {
    key: text("key").primaryKey(),
    count: integer("count").notNull().default(0),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => ({
    expiresIdx: index("rate_limits_expires_idx").on(table.expiresAt),
  }),
);

export const npmConnections = sqliteTable(
  "npm_connections",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    registryUrl: text("registry_url").notNull(),
    label: text("label").notNull(),
    tokenCiphertext: text("token_ciphertext").notNull(),
    tokenNonce: text("token_nonce").notNull(),
    tokenFingerprint: text("token_fingerprint").notNull(),
    tokenLast4: text("token_last4"),
    validationStatus: text("validation_status")
      .$type<NpmConnectionValidationStatus>()
      .notNull()
      .default("unvalidated"),
    capabilitiesJson: text("capabilities_json", { mode: "json" }),
    validatedAt: integer("validated_at", { mode: "timestamp_ms" }),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    personalOrganizationConfirmedAt: integer("personal_organization_confirmed_at", {
      mode: "timestamp_ms",
    }),
    createdByUserId: text("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => ({
    orgUniqueIdx: uniqueIndex("npm_connections_org_unique_idx").on(table.organizationId),
    fingerprintIdx: index("npm_connections_fingerprint_idx").on(table.tokenFingerprint),
  }),
);

// One Slack workspace connection per organization, established through the
// "Add to Slack" OAuth flow. The bot token is encrypted at rest; only the single
// chosen public channel receives release alerts (channelId is null until the
// owner/admin picks one). `enabled` pauses delivery without dropping the token.
export const organizationSlackConnections = sqliteTable(
  "organization_slack_connections",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    teamId: text("team_id").notNull(),
    teamName: text("team_name"),
    botUserId: text("bot_user_id"),
    scope: text("scope"),
    botTokenCiphertext: text("bot_token_ciphertext").notNull(),
    botTokenNonce: text("bot_token_nonce").notNull(),
    channelId: text("channel_id"),
    channelName: text("channel_name"),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    createdByUserId: text("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => ({
    orgUniqueIdx: uniqueIndex("organization_slack_connections_org_unique_idx").on(
      table.organizationId,
    ),
  }),
);

export const githubAppInstallations = sqliteTable(
  "github_app_installations",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    installationId: text("installation_id").notNull(),
    accountLogin: text("account_login").notNull(),
    accountType: text("account_type").notNull(),
    targetType: text("target_type").notNull().default("Organization"),
    status: text("status").$type<GithubAppInstallationStatus>().notNull().default("active"),
    suspendedAt: integer("suspended_at", { mode: "timestamp_ms" }),
    uninstalledAt: integer("uninstalled_at", { mode: "timestamp_ms" }),
    createdByUserId: text("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    installedAt: integer("installed_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => ({
    installationUniqueIdx: uniqueIndex("github_app_installations_installation_unique_idx").on(
      table.installationId,
    ),
    orgIdx: index("github_app_installations_org_idx").on(table.organizationId),
  }),
);

export const githubReleaseTargets = sqliteTable(
  "github_release_targets",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    installationRowId: text("installation_row_id")
      .notNull()
      .references(() => githubAppInstallations.id, { onDelete: "cascade" }),
    // Null means "auto-detect the ecosystem from the uploaded artifacts" (one
    // gate covers every package a monorepo publishes from the environment). A
    // non-null value pins detection + the default artifact name to one ecosystem
    // (the legacy single-ecosystem behavior).
    ecosystem: text("ecosystem"),
    // Optional override for the GitHub Actions artifact the release bundle is
    // downloaded from. Null falls back to the ecosystem default.
    artifactName: text("artifact_name"),
    repositoryId: integer("repository_id").notNull(),
    repositoryFullName: text("repository_full_name").notNull(),
    environment: text("environment").notNull(),
    createdByUserId: text("created_by_user_id").references(() => user.id, { onDelete: "set null" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => ({
    orgRepoEnvUniqueIdx: uniqueIndex("github_release_targets_org_repo_env_unique_idx").on(
      table.organizationId,
      table.repositoryId,
      table.environment,
    ),
    installationIdx: index("github_release_targets_installation_idx").on(table.installationRowId),
  }),
);

export const githubWorkflowGates = sqliteTable(
  "github_workflow_gates",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    installationRowId: text("installation_row_id")
      .notNull()
      .references(() => githubAppInstallations.id, { onDelete: "cascade" }),
    releaseTargetId: text("release_target_id")
      .notNull()
      .references(() => githubReleaseTargets.id, { onDelete: "cascade" }),
    deliveryId: text("delivery_id").notNull(),
    repositoryId: integer("repository_id").notNull(),
    repositoryFullName: text("repository_full_name").notNull(),
    environment: text("environment").notNull(),
    runId: integer("run_id").notNull(),
    deploymentId: integer("deployment_id"),
    deploymentCallbackUrl: text("deployment_callback_url").notNull(),
    eventAction: text("event_action").notNull(),
    status: text("status").$type<WorkflowGateStatus>().notNull().default("pending"),
    decision: text("decision").$type<WorkflowGateDecision>(),
    decisionComment: text("decision_comment"),
    reportUrl: text("report_url"),
    // Representative (highest-risk) package scan for the gate. The full set of
    // per-package scans is found via `scans.gate_id = github_workflow_gates.id`.
    scanId: text("scan_id").references(() => scans.id, { onDelete: "set null" }),
    // CAS claim so concurrent webhook re-deliveries don't double-run the review
    // batch. Set once when a delivery starts reviewing; a later delivery retries
    // only when the batch is incomplete.
    reviewStartedAt: integer("review_started_at", { mode: "timestamp_ms" }),
    failureReason: text("failure_reason"),
    // What the review batch was bound to: the run attempt and the Actions
    // artifacts (ids, sizes, digests) it listed. An approval is delivered only
    // while GitHub still reports the same attempt and artifacts.
    runAttempt: integer("run_attempt"),
    reviewedArtifactsJson: text("reviewed_artifacts_json", { mode: "json" }),
    // Set once GitHub accepted the callback, so a later redelivery never
    // withdraws an approval GitHub already acted on.
    decisionDeliveredAt: integer("decision_delivered_at", { mode: "timestamp_ms" }),
    requestedAt: integer("requested_at", { mode: "timestamp_ms" }).notNull(),
    decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => ({
    deliveryUniqueIdx: uniqueIndex("github_workflow_gates_delivery_unique_idx").on(
      table.deliveryId,
    ),
    orgStatusIdx: index("github_workflow_gates_org_status_idx").on(
      table.organizationId,
      table.status,
    ),
    releaseTargetIdx: index("github_workflow_gates_release_target_idx").on(table.releaseTargetId),
    scanIdx: index("github_workflow_gates_scan_idx").on(table.scanId),
    // Natural key of one deployment request: dedupes replays and finds the
    // older pending gates a newer request supersedes.
    runKeyIdx: index("github_workflow_gates_run_key_idx").on(
      table.installationRowId,
      table.repositoryId,
      table.runId,
      table.environment,
    ),
    // One gate per deployment, so concurrent deliveries of one request cannot
    // both insert (and then supersede each other).
    deploymentUniqueIdx: uniqueIndex("github_workflow_gates_deployment_unique_idx")
      .on(
        table.installationRowId,
        table.repositoryId,
        table.runId,
        table.environment,
        table.deploymentId,
      )
      .where(sql`${table.deploymentId} is not null`),
  }),
);

// One row per organization that turned dependency review on. The policy is
// JSON parsed field-by-field with defaults (parseDependencyReviewPolicy), so a
// new policy field needs no migration.
export const dependencyReviewSettings = sqliteTable("dependency_review_settings", {
  organizationId: text("organization_id")
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
  policyJson: text("policy_json").notNull().default("{}"),
  // Logins besides dependabot[bot] and renovate[bot] whose PRs are reviewed,
  // for self-hosted Renovate.
  extraBotLoginsJson: text("extra_bot_logins_json").notNull().default("[]"),
  updatedByUserId: text("updated_by_user_id").references(() => user.id, { onDelete: "set null" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

// One review per (repository, head commit): a check run belongs to a commit,
// so a push to the PR starts a new review and supersedes the old one.
export const dependencyReviews = sqliteTable(
  "dependency_reviews",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    installationRowId: text("installation_row_id")
      .notNull()
      .references(() => githubAppInstallations.id, { onDelete: "cascade" }),
    repositoryId: integer("repository_id").notNull(),
    repositoryFullName: text("repository_full_name").notNull(),
    pullNumber: integer("pull_number").notNull(),
    headSha: text("head_sha").notNull(),
    authorLogin: text("author_login").notNull(),
    checkRunId: integer("check_run_id"),
    status: text("status").$type<DependencyReviewStatus>().notNull().default("queued"),
    conclusion: text("conclusion").$type<DependencyReviewConclusionValue>(),
    bumpCount: integer("bump_count").notNull().default(0),
    heldCount: integer("held_count").notNull().default(0),
    // Bounded ReviewedBump[] (names, versions, verdicts, evidence). Evidence is
    // already redacted by the public-diff pipeline.
    bumpsJson: text("bumps_json"),
    // What the review couldn't see, kept so an approval re-renders the same notices.
    unreadLockfilesJson: text("unread_lockfiles_json").notNull().default("[]"),
    listingComplete: integer("listing_complete", { mode: "boolean" }).notNull().default(true),
    // DependencyExposure (bounded names). Null when no package entered or left,
    // and on reviews completed before the column existed.
    exposureJson: text("exposure_json"),
    // Counts claims. Each pass's writes name the value its claim returned, so a
    // pass that lost its claim can't overwrite a newer pass's progress or result.
    attempt: integer("attempt").notNull().default(0),
    // Policy-independent per-bump outcomes while a review runs over several
    // queue invocations (`dependency-review/progress.ts`), bounded like
    // `bumps_json`. Cleared on completion and when a fresh attempt starts.
    progressJson: text("progress_json"),
    failureReason: text("failure_reason"),
    approvedByLogin: text("approved_by_login"),
    approvedAt: integer("approved_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    completedAt: integer("completed_at", { mode: "timestamp_ms" }),
  },
  (table) => ({
    repoHeadUniqueIdx: uniqueIndex("dependency_reviews_repo_head_unique_idx").on(
      table.installationRowId,
      table.repositoryId,
      table.headSha,
    ),
    orgCreatedIdx: index("dependency_reviews_org_created_idx").on(
      table.organizationId,
      table.createdAt,
    ),
    repoPullIdx: index("dependency_reviews_repo_pull_idx").on(
      table.installationRowId,
      table.repositoryId,
      table.pullNumber,
    ),
    // The retention sweep selects by bare updated_at every cron tick.
    updatedIdx: index("dependency_reviews_updated_idx").on(table.updatedAt),
  }),
);

// A human's approval of one exact version change in one repository. Keyed on
// the change, not the review, so a rebased or regrouped PR that merges the same
// change keeps its approval. `fromVersion` is "" for a package the PR adds.
export const dependencyReviewApprovals = sqliteTable(
  "dependency_review_approvals",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    repositoryId: integer("repository_id").notNull(),
    ecosystem: text("ecosystem").notNull(),
    packageName: text("package_name").notNull(),
    fromVersion: text("from_version").notNull(),
    toVersion: text("to_version").notNull(),
    // `changeSource` (server/lib/dependency-review/identity.ts): "public",
    // "private", "remote", or for a pin nobody proved public
    // "mirror:<sha256 of the pinned hashes>" / "pin:<sha256 of the pinned
    // hashes>". Approving a change from one source must not approve the same
    // versions from another, or re-pinned to other bytes.
    source: text("source").notNull().default("public"),
    approvedByLogin: text("approved_by_login").notNull(),
    approvedByGithubId: integer("approved_by_github_id").notNull(),
    reviewId: text("review_id").references(() => dependencyReviews.id, { onDelete: "set null" }),
    approvedAt: integer("approved_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => ({
    changeUniqueIdx: uniqueIndex("dependency_review_approvals_change_unique_idx").on(
      table.organizationId,
      table.repositoryId,
      table.ecosystem,
      table.packageName,
      table.fromVersion,
      table.toVersion,
      table.source,
    ),
    // Deleting a review nulls review_id here; without this each deleted
    // review scans the whole approvals table.
    reviewIdx: index("dependency_review_approvals_review_idx").on(table.reviewId),
  }),
);

export const session = sqliteTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => ({
    userIdx: index("session_user_idx").on(table.userId),
    expiresIdx: index("session_expires_idx").on(table.expiresAt),
  }),
);

export const account = sqliteTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: integer("access_token_expires_at", { mode: "timestamp_ms" }),
    refreshTokenExpiresAt: integer("refresh_token_expires_at", { mode: "timestamp_ms" }),
    scope: text("scope"),
    password: text("password"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => ({
    userIdx: index("account_user_idx").on(table.userId),
  }),
);

export const verification = sqliteTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }),
  },
  (table) => ({
    // Better Auth resolves verification values by identifier on every
    // email-verification / password-reset / step-up flow.
    identifierIdx: index("verification_identifier_idx").on(table.identifier),
    expiresIdx: index("verification_expires_idx").on(table.expiresAt),
  }),
);

export const twoFactor = sqliteTable(
  "two_factor",
  {
    id: text("id").primaryKey(),
    secret: text("secret").notNull(),
    backupCodes: text("backup_codes").notNull(),
    verified: integer("verified", { mode: "boolean" }),
    failedVerificationCount: integer("failed_verification_count").default(0),
    lockedUntil: integer("locked_until", { mode: "timestamp_ms" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => ({
    userIdx: index("two_factor_user_idx").on(table.userId),
  }),
);

export const publicationWatches = sqliteTable(
  "publication_watches",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    packageName: text("package_name").notNull(),
    source: text("source", { enum: ["manual", "staged_discovery", "published_history"] })
      .notNull()
      .default("manual"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    lastCheckedAt: integer("last_checked_at", { mode: "timestamp_ms" }),
    lastError: text("last_error"),
    // A package-wide reason no release can currently be verified (npm's
    // document too large to read, too many versions), when it began, and when
    // the organization was told. Cleared once a check gets past it.
    coverageGap: text("coverage_gap"),
    coverageGapSince: integer("coverage_gap_since", { mode: "timestamp_ms" }),
    coverageGapNotifiedAt: integer("coverage_gap_notified_at", { mode: "timestamp_ms" }),
    // When the observations' dist-tags were last read from npm, so a reader
    // can tell current tags from stale ones.
    distTagsCheckedAt: integer("dist_tags_checked_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("publication_watches_org_package").on(table.organizationId, table.packageName),
    index("publication_watches_due").on(table.lastCheckedAt),
  ],
);

export const publicationObservations = sqliteTable(
  "publication_observations",
  {
    id: text("id").primaryKey(),
    watchId: text("watch_id")
      .notNull()
      .references(() => publicationWatches.id, { onDelete: "cascade" }),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    version: text("version").notNull(),
    publishedAt: integer("published_at", { mode: "timestamp_ms" }),
    firstSeenAt: integer("first_seen_at", { mode: "timestamp_ms" }).notNull(),
    checkedAt: integer("checked_at", { mode: "timestamp_ms" }).notNull(),
    status: text("status", {
      enum: [
        "approved_match",
        "published_without_approval",
        "published_despite_rejection",
        "artifact_mismatch",
        // The published bytes match a completed review nobody decided, which
        // graded the release low risk: recorded, but never an alert.
        "undecided_low_risk",
        "unknown",
      ],
    }).notNull(),
    reason: text("reason"),
    sha256: text("sha256"),
    sha1: text("sha1"),
    scanId: text("scan_id").references(() => scans.id, { onDelete: "set null" }),
    // The published semver predecessor when the release was observed, so the
    // observation can open the release's public diff without refetching npm.
    previousVersion: text("previous_version"),
    // The dist-tags that pointed at this version at the latest check, sorted.
    // Refreshed on every check, settled observations included, so a consumer
    // can tell which release line a version is on. Null before it was recorded,
    // or when npm listed more tags than the monitor reads (unknown, not none).
    distTags: text("dist_tags", { mode: "json" }).$type<string[]>(),
    // When the organization was told this release could not be verified.
    coverageNotifiedAt: integer("coverage_notified_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("publication_observations_watch_version").on(table.watchId, table.version),
    index("publication_observations_org_watch").on(
      table.organizationId,
      table.watchId,
      table.firstSeenAt,
    ),
  ],
);

export const publicationWatchCandidates = sqliteTable(
  "publication_watch_candidates",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    packageName: text("package_name").notNull(),
    source: text("source", {
      enum: ["manual", "staged_discovery", "published_history", "workflow_gate"],
    }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    stoppedAt: integer("stopped_at", { mode: "timestamp_ms" }),
  },
  (table) => [
    uniqueIndex("publication_watch_candidates_org_package").on(
      table.organizationId,
      table.packageName,
    ),
    index("publication_watch_candidates_pending").on(
      table.stoppedAt,
      table.source,
      table.createdAt,
    ),
  ],
);

/**
 * A publisher's "public badge: off" for one package. While any row for the key
 * belongs to an organization that still has a registry-verified review of the
 * name (`registryVerifiedPublisherSql`), the badge is off for everyone — both
 * routes, every organization's reviews. A row whose organization has lost that
 * evidence is ignored, so rows may outlive it harmlessly.
 *
 * Consent is per (organization, package) because the badge is per package and
 * outlives any one release — `scans.badge_public` is the *evidence* a release
 * may be badged, written once and never edited. It is its own table, not a
 * column on the watch candidates, because a row there is an enrollment
 * decision the publication monitor acts on: "stop telling the world I
 * approved this" must never start, stop, or suppress a watch, and the reverse.
 *
 * Keyed by the badge's own key (`publicPackageLookupKey`), so the switch and
 * the badge route normalize a name identically — a legacy mixed-case npm name
 * such as `JSONStream` is the same key in both. The key leads the unique index
 * because the badge route asks by key alone.
 */
export const packageBadgeOptOuts = sqliteTable(
  "package_badge_opt_outs",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    packageKey: text("package_key").notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    createdByUserId: text("created_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
  },
  (table) => [
    uniqueIndex("package_badge_opt_outs_package_org").on(table.packageKey, table.organizationId),
  ],
);

export const publicationAlerts = sqliteTable(
  "publication_alerts",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    packageName: text("package_name").notNull(),
    version: text("version").notNull(),
    status: text("status", {
      enum: ["published_without_approval", "published_despite_rejection", "artifact_mismatch"],
    }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    acknowledgedAt: integer("acknowledged_at", { mode: "timestamp_ms" }),
    acknowledgedBy: text("acknowledged_by").references(() => user.id, { onDelete: "set null" }),
    /**
     * When the organization was actually told. The alert row is committed
     * before delivery is attempted, so without this a transport failure would
     * leave a durable alert nobody was ever notified about and no way to find
     * it again. Declared last so the column order matches the migration's
     * `ALTER TABLE ... ADD`, which the alert insert relies on positionally.
     */
    notifiedAt: integer("notified_at", { mode: "timestamp_ms" }),
    // Claimed by the check delivering it, so overlapping checks cannot send it
    // twice; a claim older than the delivery lease may be taken over.
    deliveryClaimedAt: integer("delivery_claimed_at", { mode: "timestamp_ms" }),
    /**
     * The post-release review of the published bytes (a published-pair scan)
     * started from this alert, and what the organization decided on it. The
     * observation's status stays the historical verdict — the release was
     * published without prior approval — and the decision is recorded here,
     * alongside it, never over it. On the alert rather than the observation
     * because the ledger outlives a stopped watch, and so must the decision.
     */
    reviewScanId: text("review_scan_id").references(() => scans.id, { onDelete: "set null" }),
    reviewRequestedAt: integer("review_requested_at", { mode: "timestamp_ms" }),
    reviewRequestedBy: text("review_requested_by").references(() => user.id, {
      onDelete: "set null",
    }),
    resolution: text("resolution", {
      enum: ["approved_after_release", "declined_after_release"],
    }),
    resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
    resolvedBy: text("resolved_by").references(() => user.id, { onDelete: "set null" }),
    /**
     * Whether the resolution may speak on the public badge (`applied`), or why
     * not. Decided when the review is decided: the organization must be a
     * registry-verified publisher of the name, and the reviewed tarball's
     * digest must equal the one the monitor recorded for the release. The
     * badge re-checks the publisher rule when it reads this.
     */
    resolutionBadge: text("resolution_badge", {
      enum: [
        "applied",
        "not_public_npm",
        "not_a_verified_publisher",
        "digests_unavailable",
        "digests_differ",
      ],
    }),
    /**
     * Whether the reviewed tarball's digests equal the ones the monitor
     * recorded for the release, compared whatever the badge decides. Only an
     * approval of a `match` settles the alert: approving other bytes, or bytes
     * that could not be compared, says nothing about what npm published.
     */
    reviewedBytes: text("reviewed_bytes", { enum: ["match", "differ", "unavailable"] }),
  },
  (table) => [
    uniqueIndex("publication_alerts_org_release").on(
      table.organizationId,
      table.packageName,
      table.version,
    ),
    index("publication_alerts_review_scan").on(table.reviewScanId),
    // The anonymous badge reads post-release decisions by package name alone.
    index("publication_alerts_package_badge").on(table.packageName, table.resolutionBadge),
    index("publication_alerts_review_requested_by").on(table.reviewRequestedBy),
    index("publication_alerts_resolved_by").on(table.resolvedBy),
  ],
);

// Workflow history carries only this job id. Private source, candidates, and
// judge evidence live under its organization-scoped R2 prefix until expiry.
export const publisherSetupJobs = sqliteTable(
  "publisher_setup_jobs",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    // Kept until the account-deletion hook removes the payload and row, rather
    // than cascading metadata first and orphaning the private R2 objects.
    createdByUserId: text("created_by_user_id").notNull(),
    installationRowId: text("installation_row_id").notNull(),
    requestJson: text("request_json", { mode: "json" })
      .$type<import("../lib/github-app/setup-types").PublisherSetupDraftRequest>()
      .notNull(),
    status: text("status")
      .$type<import("../lib/github-app/setup-types").PublisherSetupJobStatus>()
      .notNull()
      .default("queued"),
    stage: text("stage")
      .$type<import("../lib/github-app/setup-types").PublisherSetupJobStage>()
      .notNull()
      .default("queued"),
    failureJson: text("failure_json", { mode: "json" }).$type<{ code: string; message: string }>(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => ({
    ownerIdx: index("publisher_setup_jobs_owner_idx").on(
      table.organizationId,
      table.createdByUserId,
    ),
    expiryIdx: index("publisher_setup_jobs_expiry_idx").on(table.expiresAt),
  }),
);
