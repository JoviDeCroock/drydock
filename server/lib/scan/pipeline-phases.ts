import { type AppDb, type WorkspaceSession } from "../../db/client";
import { getPriorApprovedScanFindings } from "../../db/release-memory";
import { persistScan } from "../../db/scans";
import type { AiReview } from "../ai-review";
import type {
  AcquiredArtifact,
  AdapterBroker,
  AdapterContext,
  AdapterPackageSummary,
  BaselineInfo,
  PackageAdapter,
  StagedDetails,
} from "../ecosystems/package-adapter";
import {
  extractDeclaredRepository,
  normalizeRepositoryUrl,
  type IntentEnvelope,
} from "../intent-envelope";
import type { GateContinuity } from "./gate-continuity-record";
import {
  describeOperationalError,
  durationMsSince,
  emitOperationalEvent,
} from "../platform/observability";
import { recordProductEvent } from "../analytics";
import { buildReleaseChecks, type ReleaseChecks } from "../release-checks";
import {
  computeReleaseConsistency,
  noneReleaseConsistency,
  type ReleaseConsistency,
} from "./release-memory";
import {
  annotateFindingsWithDiffStatus,
  createPackageDiff,
  withoutFindingLine,
  projectReleaseRuleFindings,
  redactFileRecords,
  redactFindings,
  redactJson,
  summarizePackageJsonDiff,
  DETERMINISTIC_RULES_VERSION,
  type CodePatternSet,
  type DiffEntry,
  type FileRecord,
  type Finding,
  type FindingDiffAnnotation,
  type PackageJsonDiff,
  type PackageJsonSummary,
} from "../review";
import {
  computeScanRiskBreakdown,
  type ScanRiskBreakdown,
  type ScanRiskOptions,
} from "../review/risk";
import {
  discardScanArtifactRun,
  writeScanArtifactsWithRetry,
  projectAiReviewFindings,
  scanArtifactReadBucket,
} from "./artifacts";
import { sha256Hex } from "../platform/crypto-utils";
import { canonicalJson } from "../platform/canonical-json";
import type { ScanResult } from "../../types";

export interface PipelineIdentity {
  scanId: string;
  stageId: string;
  organizationId: string;
}

export interface ResolvedArtifacts {
  staged: { artifact: AcquiredArtifact; details: StagedDetails };
  baseline: { artifact: AcquiredArtifact | null; baseline: BaselineInfo };
}

export interface ComputedDiff {
  fileDiff: DiffEntry[];
  manifestDiff: PackageJsonDiff;
  stagedManifestText: string | null;
}

interface FindingAnnotationRecord {
  findingIndex: number;
  diffStatus: FindingDiffAnnotation["diffStatus"];
  releaseDelta: boolean;
  releaseDeltaKind?: FindingDiffAnnotation["releaseDeltaKind"];
}

/**
 * Everything later phases need from the *raw* acquired artifacts, so the raw
 * file arrays (unredacted text of both package sides) can be released as soon
 * as deterministic findings have run. Nothing here carries file text: the only
 * text that survives this boundary is the redacted evidence on
 * `DeterministicFindings`.
 */
export interface ArtifactFacts {
  packageSummary: AdapterPackageSummary;
  fileCount: number;
  previousFileCount: number;
  baseline: BaselineInfo;
  previousVersionAvailable: boolean;
  baselineComparisonSkipped: boolean;
  /**
   * Bounded canonical repository URL read off the staged evidence, for the
   * advisory intent envelope. Normalize it before it crosses this boundary:
   * the raw manifest value is package-controlled and may itself be a
   * multi-megabyte string or object. Both extraction inputs — the staged
   * manifest text and the PyPI core-metadata body — are gone once
   * `analyzeRelease` returns.
   */
  declaredRepository: string | null;
  /**
   * SHA-256 of the staged artifact's wire bytes when the adapter computed one,
   * read off the staged details before they are released. Used to bind the
   * review to a workflow-gate review of the same bytes.
   */
  stagedArtifactSha256: string | null;
  stagedArtifactDigestVerified: boolean;
  /**
   * Advisory packaging notes, computed over the raw artifacts and bounded at
   * this boundary. Null when the adapter has no release checks or they failed;
   * never an input to risk, findings, or a decision.
   */
  releaseChecks: ReleaseChecks | null;
}

export interface DeterministicFindings {
  ruleFindings: Finding[];
  redactedStagedFiles: FileRecord[];
  redactedPreviousFiles: FileRecord[];
  redactedStagedManifest: PackageJsonSummary | null;
  redactedPreviousManifest: PackageJsonSummary | null;
  redactedDetails: Record<string, unknown> | null;
  annotatedFindings: Array<Finding & FindingDiffAnnotation>;
  releaseRuleFindings: Finding[];
  /** Finding file -> reviewer-readable path, where an adapter's findings cite another tree. */
  evidencePathAliases: Record<string, string>;
}

// Acquire the staged artifact, then resolve + fetch the baseline it diffs
// against. Both calls reach the adapter's credentialed broker, so this is a
// side-effecting phase.
export async function resolveBaseline<TInput, TBroker extends AdapterBroker>(
  adapter: PackageAdapter<TInput, TBroker>,
  ctx: AdapterContext,
  input: TInput,
  broker: TBroker,
): Promise<ResolvedArtifacts> {
  const staged = await adapter.acquireStaged(ctx, input, broker);
  const baseline = await adapter.acquireBaseline(ctx, input, broker, staged);
  return { staged, baseline };
}

// Pure: derive the file + manifest diffs between baseline and staged.
export function computeDiff(resolved: ResolvedArtifacts): ComputedDiff {
  const { staged, baseline } = resolved;
  const fileDiff = createPackageDiff(baseline.artifact?.files ?? [], staged.artifact.files);
  const manifestDiff = redactJson(
    summarizePackageJsonDiff(baseline.artifact?.manifest, staged.artifact.manifest),
  );
  return { fileDiff, manifestDiff, stagedManifestText: readStagedManifestText(staged.artifact) };
}

// The staged `package.json` body, unredacted. Shared by `computeDiff` and
// `summarizeResolvedArtifacts` so the two cannot drift over which file counts
// as the manifest.
function readStagedManifestText(staged: AcquiredArtifact): string | null {
  return staged.files.find((file) => file.path === "package.json")?.textSample ?? null;
}

// Pure: run the adapter's deterministic rules, redact evidence, and annotate
// each finding with its release-delta scope. Produces every redacted artifact
// the persistence + AI phases consume. `extraFindings` lets the pipeline append
// non-adapter deterministic findings (the release-process fingerprint rules) so
// they ride the same redaction, annotation, risk, and persistence path as any
// other rule finding.
export function runDeterministicFindings<TInput, TBroker extends AdapterBroker>(
  adapter: PackageAdapter<TInput, TBroker>,
  resolved: ResolvedArtifacts,
  diff: ComputedDiff,
  extraFindings: Finding[] = [],
): DeterministicFindings {
  const { staged, baseline } = resolved;

  const adapterFindings = adapter.runFindings({
    staged: staged.artifact,
    baseline: baseline.artifact,
    details: staged.details,
    fileDiff: diff.fileDiff,
    manifestDiff: diff.manifestDiff,
    stagedManifestText: diff.stagedManifestText,
  });
  const ruleFindings = redactFindings([...adapterFindings, ...extraFindings]);

  const redactedStagedFiles = redactFileRecords(staged.artifact.files);
  const redactedPreviousFiles = baseline.artifact ? redactFileRecords(baseline.artifact.files) : [];
  const redactedStagedManifest = redactJson(staged.artifact.manifest ?? null);
  const redactedPreviousManifest = redactJson(baseline.artifact?.manifest ?? null);
  const redactedDetails = redactJson(adapter.summarizeDetails(staged.details));

  const annotatedFindings = annotateFindingsWithDiffStatus(ruleFindings, diff.fileDiff, {
    previousFiles: redactedPreviousFiles,
    stagedFiles: redactedStagedFiles,
    codePatternSet: adapter.codePatternSet,
    baselineComparisonSkipped: Boolean(baseline.baseline.comparisonSkipped),
  });
  const releaseRuleFindings = projectReleaseRuleFindings(annotatedFindings);
  const evidencePathAliases = adapter.evidencePathAliases?.(ruleFindings, staged.details) ?? {};

  return {
    ruleFindings,
    redactedStagedFiles,
    redactedPreviousFiles,
    redactedStagedManifest,
    redactedPreviousManifest,
    redactedDetails,
    annotatedFindings,
    releaseRuleFindings,
    evidencePathAliases,
  };
}

// Pure: project the raw artifacts into the compact facts later phases need
// (package summary, file counts, baseline). Must run while the raw artifacts
// are still alive — that is, before `releaseResolvedArtifacts`.
export function summarizeResolvedArtifacts<TInput, TBroker extends AdapterBroker>(
  adapter: PackageAdapter<TInput, TBroker>,
  adapterInput: TInput,
  resolved: ResolvedArtifacts,
  releaseChecks: ReleaseChecks | null = null,
): ArtifactFacts {
  const { staged, baseline } = resolved;
  return {
    packageSummary: adapter.describe({
      input: adapterInput,
      staged: staged.artifact,
      details: staged.details,
      baseline: baseline.baseline,
      previous: baseline.artifact,
    }),
    fileCount: staged.artifact.files.length,
    previousFileCount: baseline.artifact?.files.length ?? 0,
    baseline: baseline.baseline,
    previousVersionAvailable: baseline.artifact !== null,
    baselineComparisonSkipped: Boolean(baseline.baseline.comparisonSkipped),
    declaredRepository: normalizeRepositoryUrl(
      extractDeclaredRepository({
        manifestText: readStagedManifestText(staged.artifact),
        files: staged.artifact.files,
      }),
    ),
    stagedArtifactSha256: adapter.stagedArtifactSha256?.(staged.details) ?? null,
    stagedArtifactDigestVerified: adapter.stagedArtifactDigestVerified?.(staged.details) ?? false,
    releaseChecks,
  };
}

// Pure: the adapter's advisory packaging checks. Runs after deterministic
// findings so a path a finding already cites is not repeated, and before the
// raw artifacts are released. A failure records no checks rather than failing
// the scan: the checks are advisory.
export function runReleaseChecks<TInput, TBroker extends AdapterBroker>(
  adapter: PackageAdapter<TInput, TBroker>,
  resolved: ResolvedArtifacts,
  diff: ComputedDiff,
  ruleFindings: Finding[],
): ReleaseChecks | null {
  if (!adapter.releaseChecks) return null;
  const { staged, baseline } = resolved;
  const baselineCompared = Boolean(baseline.artifact) && !baseline.baseline.comparisonSkipped;
  try {
    const checks = adapter.releaseChecks({
      stagedFiles: staged.artifact.files,
      baselineFiles: baselineCompared ? (baseline.artifact?.files ?? null) : null,
      stagedManifest: staged.artifact.manifest ?? null,
      baselineManifest: baselineCompared ? (baseline.artifact?.manifest ?? null) : null,
      stagedManifestText: diff.stagedManifestText,
      fileDiff: baselineCompared ? diff.fileDiff : [],
      findingPaths: new Set(ruleFindings.map((finding) => finding.file)),
    });
    return buildReleaseChecks(checks, { baselineCompared, redact: redactJson });
  } catch (err) {
    emitOperationalEvent("warn", "scan.release_checks.failed", {
      adapterId: adapter.id,
      error: describeOperationalError(err),
    });
    return null;
  }
}

// Drop the unredacted file records of both package sides once findings have run
// (they scan raw text; see `runDeterministicFindings`).
//
// Scope, precisely: this frees the record wrappers and the two arrays, not the
// sample text. `redactFileRecords` spreads each record and runs `String.replace`
// over its sample, and a replace that matches nothing returns the receiver — so
// for the overwhelmingly common clean file the raw and redacted records point at
// the *same* string instance, and the text only becomes collectable when the
// redacted set does. What this buys is (a) the wrapper objects and arrays for
// both sides, (b) the raw text of files redaction actually rewrote, and (c) an
// enforced structure: no phase after this one is handed an unredacted body, so
// a future change cannot start reading one by accident.
export function releaseResolvedArtifacts(resolved: ResolvedArtifacts): void {
  resolved.staged.artifact.files = [];
  resolved.staged.artifact.suspiciousTarEntries = undefined;
  if (resolved.baseline.artifact) {
    resolved.baseline.artifact.files = [];
    resolved.baseline.artifact.suspiciousTarEntries = undefined;
  }
}

export interface ReleaseAnalysis {
  diff: ComputedDiff;
  findings: DeterministicFindings;
  facts: ArtifactFacts;
}

/**
 * Acquire both package sides, diff them, run deterministic findings over raw
 * text, then release the raw records. `ResolvedArtifacts` never escapes this
 * function, which is what makes the release effective: no later phase can hold
 * a reference to an unredacted file array because none of them is given one.
 *
 * Order is load-bearing: findings run on raw text (a redacted sample would let
 * a rule miss what redaction rewrote), and every field that crosses this
 * boundary is redacted — including `ComputedDiff.stagedManifestText`, which is
 * raw manifest text the rules need and no later phase reads, so it is dropped
 * here rather than carried out unredacted. The one thing downstream still wants
 * from it — the declared repository for the intent envelope — is extracted into
 * `ArtifactFacts` while the raw evidence is alive, so dropping it cannot
 * silently blank the envelope.
 *
 * Note for the workflow-gate path: the staged bytes there were parsed before the
 * pipeline ran and are still held by the gate's `PreparedGatePackage` list for
 * the whole gate run, so this release does not shorten their lifetime. It is
 * effective for registry-staged scans, where this pipeline owns the only
 * reference.
 */
export async function analyzeRelease<TInput, TBroker extends AdapterBroker>(
  adapter: PackageAdapter<TInput, TBroker>,
  ctx: AdapterContext,
  adapterInput: TInput,
  broker: TBroker,
  extraFindings: (resolved: ResolvedArtifacts) => Promise<Finding[]> = async () => [],
): Promise<ReleaseAnalysis> {
  const resolved = await resolveBaseline(adapter, ctx, adapterInput, broker);
  const diff = computeDiff(resolved);
  const findings = runDeterministicFindings(adapter, resolved, diff, await extraFindings(resolved));
  const releaseChecks = runReleaseChecks(adapter, resolved, diff, findings.ruleFindings);
  const facts = summarizeResolvedArtifacts(adapter, adapterInput, resolved, releaseChecks);
  releaseResolvedArtifacts(resolved);
  // Raw manifest text; only `adapter.runFindings` reads it, and it has run.
  // `findings.redactedStagedManifest` is the redacted form later phases persist.
  diff.stagedManifestText = null;
  return { diff, findings, facts };
}

// Pure: fold deterministic + AI findings into the artifact/release/context
// risk breakdown. `releaseConsistency` only ever removes previously-approved
// package context from the artifact/context scores; release-delta findings are
// scored in full regardless, so it cannot move `releaseRisk`. Pass only rule
// findings as `annotatedFindings` and the merged AI records as
// `options.aiFindings`: the AI's contribution is bounded by its verdict, which
// scoring the records as rule findings would bypass.
export function scoreRisk(
  annotatedFindings: Array<Finding & FindingDiffAnnotation>,
  aiFindings: AiReview,
  releaseConsistency?: ReleaseConsistency | null,
  options: ScanRiskOptions = {},
): ScanRiskBreakdown {
  return computeScanRiskBreakdown(annotatedFindings, aiFindings, releaseConsistency, options);
}

export interface MergedAiFindings {
  /** Redacted Finding-shaped records for the completed review's findings. */
  records: Finding[];
  /**
   * The same records annotated with diff status + release-delta scope. The
   * scope is file-level: a record's `line` is kept for display but never
   * moves it out of the release (see withoutFindingLine).
   */
  annotatedRecords: Array<Finding & FindingDiffAnnotation>;
}

// Pure: project a completed AI review's findings into the same Finding shape
// deterministic rules emit, so they persist as `scan_findings` rows (source
// "ai"), count into `finding_count` / the risk breakdown, and carry diff
// annotations. Additive only — deterministic findings are never replaced or
// re-scored by this phase, and a review that did not complete contributes
// nothing (its fail-safe risk handling lives in computeScanRisk).
export function mergeAiFindings(
  aiReview: AiReview,
  findings: DeterministicFindings,
  diff: ComputedDiff,
  codePatternSet?: CodePatternSet,
  baselineComparisonSkipped = false,
): MergedAiFindings {
  // projectAiReviewFindings is shared with the R2 read path so both stores
  // hold byte-identical rows; it returns [] for a review that did not complete.
  const records = projectAiReviewFindings(aiReview);
  if (records.length === 0) return { records: [], annotatedRecords: [] };
  const annotatedRecords = annotateFindingsWithDiffStatus(
    records.map(withoutFindingLine),
    diff.fileDiff,
    {
      previousFiles: findings.redactedPreviousFiles,
      stagedFiles: findings.redactedStagedFiles,
      codePatternSet,
      baselineComparisonSkipped,
    },
  ).map((annotation, index) => ({
    ...records[index],
    diffStatus: annotation.diffStatus,
    releaseDelta: annotation.releaseDelta,
  }));
  return { records, annotatedRecords };
}

export interface ResolveReleaseConsistencyArgs {
  db: AppDb;
  env?: Cloudflare.Env;
  identity: PipelineIdentity;
  /** The staged manifest name — the same value persistScan records as `scans.packageName`. */
  packageName: string | null;
  /**
   * The adapter id, so the package's own manifest has no say in it. It is also
   * what `scanEcosystemSql` reads back from the row this scan persists: npm by
   * source for staged scans, else the ecosystem the adapter's summary records.
   */
  ecosystem: string;
  /** The current scan's deterministic rule findings (redacted set that gets persisted). */
  ruleFindings: Finding[];
}

// Side-effecting (db read): release memory. Compare the current deterministic
// finding profile against the most recent completed scan of the same package,
// in the same organization and ecosystem, that a maintainer decided "publish".
// The outcome never edits a finding; its only scoring effect is that
// already-approved package context stops anchoring the headline risk (see
// `scoreRisk` and docs/release-memory.md). A lookup failure degrades to "none",
// which scores exactly as it did before release memory existed, instead of
// failing the scan.
export async function resolveReleaseConsistency(
  args: ResolveReleaseConsistencyArgs,
): Promise<ReleaseConsistency> {
  if (!args.packageName) return noneReleaseConsistency(args.ruleFindings.length);
  try {
    const prior = await getPriorApprovedScanFindings(
      args.db,
      {
        organizationId: args.identity.organizationId,
        packageName: args.packageName,
        ecosystem: args.ecosystem,
        excludeScanId: args.identity.scanId,
      },
      args.env ? scanArtifactReadBucket(args.env) : undefined,
    );
    return computeReleaseConsistency(args.ruleFindings, prior);
  } catch (err) {
    emitOperationalEvent("warn", "scan.release_memory.lookup_failed", {
      scanId: args.identity.scanId,
      organizationId: args.identity.organizationId,
      packageName: args.packageName,
      error: describeOperationalError(err),
    });
    return noneReleaseConsistency(args.ruleFindings.length);
  }
}

export interface PersistResultsArgs<TInput, TBroker extends AdapterBroker> {
  env?: Cloudflare.Env;
  db: AppDb;
  session: WorkspaceSession;
  adapter: PackageAdapter<TInput, TBroker>;
  identity: PipelineIdentity;
  /**
   * Compact projection of the acquired artifacts. Deliberately not
   * `ResolvedArtifacts`: by the time this phase runs the raw (unredacted) file
   * arrays have been released, so persistence cannot reach them even by
   * accident.
   */
  facts: ArtifactFacts;
  diff: ComputedDiff;
  findings: DeterministicFindings;
  aiFindings: AiReview;
  /** Output of mergeAiFindings for `aiFindings`; empty when the review did not complete. */
  mergedAiFindings?: MergedAiFindings;
  riskSummary: ScanRiskBreakdown;
  releaseConsistency: ReleaseConsistency;
  // Advisory source-binding classification computed by the pipeline; persisted
  // with the scan but never allowed to influence risk or findings.
  intentEnvelope: IntentEnvelope;
  // Advisory gate-continuity record; null when the scan is not a registry
  // stage or the organization does not gate this package (no live release
  // target has reviewed it, and no gate scan of this version exists).
  gateContinuity: GateContinuity | null;
}

export interface PersistedScanOutcome {
  result: ScanResult;
  persisted: boolean;
}

// Side-effecting: assemble the ScanResult + report payload and persist the
// scan, its files, and its findings.
export async function persistResults<TInput, TBroker extends AdapterBroker>(
  args: PersistResultsArgs<TInput, TBroker>,
): Promise<PersistedScanOutcome> {
  const { db, session, adapter, identity, facts, diff, findings } = args;
  const mergedAi = args.mergedAiFindings ?? { records: [], annotatedRecords: [] };
  const risk = args.riskSummary.artifactRisk;

  const safety = pipelineSafety();

  const result: ScanResult = {
    id: identity.scanId,
    stageId: identity.stageId,
    package: facts.packageSummary,
    baseline: facts.baseline,
    fileCount: facts.fileCount,
    previousFileCount: facts.previousFileCount,
    packageJson: findings.redactedStagedManifest,
    packageJsonDiff: diff.manifestDiff,
    diff: diff.fileDiff,
    ruleFindings: findings.ruleFindings,
    aiFindings: args.aiFindings,
    risk,
    riskSummary: args.riskSummary,
    releaseConsistency: args.releaseConsistency,
    intentEnvelope: args.intentEnvelope,
    safety,
  };

  // Annotations span `ruleFindings` followed by the AI finding records (in
  // aiFindings.findings order): the report read path re-derives the same
  // combined row list, so `findingIndex` addresses rule findings first and AI
  // findings after them.
  const findingAnnotations: FindingAnnotationRecord[] = [
    ...findings.annotatedFindings,
    ...mergedAi.annotatedRecords,
  ].map((finding, index) => ({
    findingIndex: index,
    diffStatus: finding.diffStatus,
    releaseDelta: finding.releaseDelta,
    ...(finding.releaseDeltaKind ? { releaseDeltaKind: finding.releaseDeltaKind } : {}),
  }));

  const reportPayload = {
    version: 1,
    rulesVersion: DETERMINISTIC_RULES_VERSION,
    stageId: identity.stageId,
    stagedPublish: findings.redactedDetails,
    package: result.package,
    baseline: facts.baseline,
    fileCount: result.fileCount,
    previousFileCount: result.previousFileCount,
    packageJson: findings.redactedStagedManifest,
    packageJsonDiff: diff.manifestDiff,
    diff: diff.fileDiff,
    ruleFindings: findings.ruleFindings,
    findingAnnotations,
    aiFindings: args.aiFindings,
    risk: args.riskSummary,
    releaseConsistency: args.releaseConsistency,
    intentEnvelope: args.intentEnvelope,
    gateContinuity: args.gateContinuity,
    releaseChecks: facts.releaseChecks,
    safety,
  };
  const reportJson = canonicalJson(reportPayload);
  const reportDigest = await sha256Hex(reportJson);
  const generatedAt = new Date().toISOString();
  const artifacts = await writeScanArtifactsWithRetry(args.env?.ARTIFACTS, {
    organizationId: identity.organizationId,
    scanId: identity.scanId,
    reportJson,
    reportDigest,
    files: findings.redactedStagedFiles,
    diff: diff.fileDiff,
    generatedAt,
  });

  const persisted = await persistScan(db, {
    id: identity.scanId,
    stageId: identity.stageId,
    organizationId: identity.organizationId,
    ownerUserId: session.userId,
    packageJson: findings.redactedStagedManifest,
    previousPackageJson: findings.redactedPreviousManifest,
    risk,
    status: "complete",
    summary: {
      report: {
        version: reportPayload.version,
        digest: reportDigest,
        digestAlgorithm: "sha256",
        generatedAt,
        rulesVersion: reportPayload.rulesVersion,
      },
      packageJsonDiff: diff.manifestDiff,
      diff: diff.fileDiff,
      risk: args.riskSummary,
      stagedPublish: findings.redactedDetails,
      baseline: facts.baseline,
      releaseConsistency: args.releaseConsistency,
      intentEnvelope: args.intentEnvelope,
      gateContinuity: args.gateContinuity,
      releaseChecks: facts.releaseChecks,
      safety: result.safety,
    },
    ai: args.aiFindings,
    files: findings.redactedStagedFiles,
    previousFiles: findings.redactedPreviousFiles,
    diff: diff.fileDiff,
    findings: findings.ruleFindings,
    aiFindingRecords: mergedAi.records,
    codePatternSet: adapter.codePatternSet,
    riskSummary: args.riskSummary,
    report: { version: reportPayload.version, digest: reportDigest },
    artifacts,
  });

  // This attempt wrote its artifact set before it could know whether it owned
  // the row, so a loser has to take its own objects back out. Three constraints:
  //
  // - Only on an explicit `persisted === false`, never from a `catch`. If
  //   `persistScan` throws, the D1 batch may or may not have committed, and
  //   deleting this run could destroy the winner's objects — the very bug the
  //   per-run prefixes exist to prevent.
  // - The raw `ARTIFACTS` binding, not `scanArtifactReadBucket`:
  //   SCAN_ARTIFACT_READS_DISABLED is a read kill-switch and must not strand
  //   objects (same reasoning as the comment above the read-path sweeps).
  // - Only this run's prefix is touched, so the winner's set is unaddressable
  //   from here. `reason` is a log field; both loss modes mean the same thing.
  if (!persisted.persisted) {
    await discardScanArtifactRun(args.env?.ARTIFACTS, {
      organizationId: identity.organizationId,
      scanId: identity.scanId,
      artifactRunPrefix: artifacts.artifactRunPrefix,
      reason: persisted.reason,
    });
  }

  return { result, persisted: persisted.persisted };
}

export interface RecordCompletionArgs {
  db: AppDb;
  session: WorkspaceSession;
  identity: PipelineIdentity;
  adapterId: string;
  result: ScanResult;
  baseline: BaselineInfo;
  persisted: boolean;
  pipelineStartedAtMs: number;
  env?: Cloudflare.Env;
  source?: string;
  /** Advisory packaging notes recorded, including any past the persisted cap. */
  releaseCheckCount?: number;
}

// Side-effecting: emit the structured completion observability event plus the
// aggregate product counter. The log line is for debugging one scan; the
// counter is what still answers "how many, how fast, how risky" a month later,
// after the log has aged out.
export async function recordCompletion(args: RecordCompletionArgs): Promise<void> {
  const { result, identity } = args;
  const riskSummary = result.riskSummary;
  const risk = result.risk;

  // `findingCount` must match the persisted `scans.finding_count`, which counts
  // rule rows plus a completed AI review's rows. Emit the breakdown too so an
  // operator can see how many were advisory.
  const ruleFindingCount = result.ruleFindings.length;
  const aiFindingCount = projectAiReviewFindings(result.aiFindings).length;
  const durationMs = durationMsSince(args.pipelineStartedAtMs);

  recordProductEvent(args.env, {
    name: "scan.completed",
    organizationId: identity.organizationId,
    ecosystem: args.adapterId,
    source: args.source ?? "unknown",
    releaseRisk: riskSummary.releaseRisk,
    artifactRisk: risk,
    contextRisk: riskSummary.contextRisk,
    durationMs,
    ruleFindingCount,
    aiFindingCount,
    releaseCheckCount: args.releaseCheckCount ?? 0,
  });

  emitOperationalEvent("info", "scan.pipeline.completed", {
    scanId: identity.scanId,
    organizationId: identity.organizationId,
    stageId: identity.stageId,
    adapterId: args.adapterId,
    durationMs,
    packageName: result.package.name,
    releaseRisk: riskSummary.releaseRisk,
    artifactRisk: risk,
    contextRisk: riskSummary.contextRisk,
    fileCount: result.fileCount,
    previousFileCount: result.previousFileCount,
    findingCount: ruleFindingCount + aiFindingCount,
    ruleFindingCount,
    aiFindingCount,
  });
}

function pipelineSafety(): ScanResult["safety"] {
  return {
    tokenExposedToSandbox: false,
    directSandboxNetwork: false,
    outboundPolicy:
      "sandbox uses the gateway only for npm staged tarball and package metadata endpoints; parent fetches published npm tarballs with a registry-origin credential guard and parses them in a credentials-free inline sandbox; parent also fetches staged metadata with the organization credential",
    aiInputPolicy:
      "package bytes are untrusted evidence, not instructions; static safety prompt is prefix-cache friendly and AI cannot downgrade deterministic findings",
    fileExplorerPolicy:
      "package file previews are escaped text and secret-redacted before persistence; no package-provided HTML/script/image execution",
  };
}
