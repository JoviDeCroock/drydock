import type { DiffEntry, FileRecord } from "./review";
import type { PackageJsonSummary } from "./review/serialize";

// Release checks: packaging-correctness notes about a release (a declared type
// file the tarball does not contain, a `files` entry that stopped matching,
// test files that started shipping). They are advisory and deliberately not
// findings: no severity, no rule ID, and they never reach risk scoring, release
// memory, AI review, a workflow-gate decision, badges, or detection evals.
// Ecosystem adapters opt in with `PackageAdapter.releaseChecks`; this module
// owns the persisted contract, which readers re-validate.

const RELEASE_CHECKS_VERSION = 1;

const RELEASE_CHECK_IDS = [
  "declared-path-missing",
  "files-entry-unmatched",
  "root-file-removed",
  "bin-missing-shebang",
  "unexpected-file-added",
] as const;

type ReleaseCheckId = (typeof RELEASE_CHECK_IDS)[number];

export interface ReleaseCheck {
  id: ReleaseCheckId;
  /** Package-relative path the note is about; a trailing `/` names a directory. */
  path: string;
  /** Server-written sentence. Never built from manifest or file text. */
  detail: string;
}

export interface ReleaseChecks {
  version: typeof RELEASE_CHECKS_VERSION;
  /**
   * False when there was no comparable previous version (a first release, an
   * unavailable baseline, or a skipped comparison): only the checks that read
   * the release alone ran.
   */
  baselineCompared: boolean;
  checks: ReleaseCheck[];
  /** Notes dropped by `MAX_RELEASE_CHECKS`. */
  omitted: number;
}

/** What an adapter's release-check runner reads. Raw, so it must run before release. */
export interface ReleaseChecksInput {
  stagedFiles: FileRecord[];
  /** Null when there is no comparable baseline. */
  baselineFiles: FileRecord[] | null;
  stagedManifest: PackageJsonSummary | null;
  baselineManifest: PackageJsonSummary | null;
  /** Raw staged manifest text, for fields the summary does not carry. */
  stagedManifestText: string | null;
  fileDiff: DiffEntry[];
  /** Paths a deterministic finding already cites; a check never repeats one. */
  findingPaths: ReadonlySet<string>;
}

export type ReleaseChecksRunner = (input: ReleaseChecksInput) => ReleaseCheck[];

// Paths are package-controlled, so every persisted value is bounded and
// stripped of control and bidi characters here rather than trusted to each
// producer, and again on read.
export const MAX_RELEASE_CHECKS = 20;
const MAX_PATH_CHARS = 256;
const MAX_DETAIL_CHARS = 240;
// C0/C1 controls, bidi embeddings/overrides/isolates, and zero-width marks.
const UNSAFE_CHARS =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

const CHECK_IDS = new Set<string>(RELEASE_CHECK_IDS);

/**
 * Bound runner output for persistence. Order matters: control characters are
 * stripped first (so they cannot split a secret past the redactor), then
 * `redact` sees each full path, then values are clipped (so clipping cannot cut
 * the delimiter a redaction pattern needs, and redaction cannot grow a value
 * past its bound).
 */
export function buildReleaseChecks(
  checks: ReleaseCheck[],
  options: { baselineCompared: boolean; redact: (checks: ReleaseCheck[]) => ReleaseCheck[] },
): ReleaseChecks {
  const kept = checks.slice(0, MAX_RELEASE_CHECKS).map(stripCheck);
  const redacted = options.redact(kept);
  return {
    version: RELEASE_CHECKS_VERSION,
    baselineCompared: options.baselineCompared,
    checks: redacted.map(clipCheck),
    omitted: checks.length - kept.length,
  };
}

function stripCheck(check: ReleaseCheck): ReleaseCheck {
  return {
    id: check.id,
    path: check.path.replace(UNSAFE_CHARS, ""),
    detail: check.detail.replace(UNSAFE_CHARS, ""),
  };
}

function clipCheck(check: ReleaseCheck): ReleaseCheck {
  return {
    id: check.id,
    path: clip(check.path, MAX_PATH_CHARS),
    detail: clip(check.detail, MAX_DETAIL_CHARS),
  };
}

function boundCheck(check: ReleaseCheck): ReleaseCheck {
  return clipCheck(stripCheck(check));
}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/** Re-validate a persisted blob; scans that predate release checks read as null. */
export function normalizeReleaseChecks(value: unknown): ReleaseChecks | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (record.version !== RELEASE_CHECKS_VERSION || !Array.isArray(record.checks)) return null;
  const checks: ReleaseCheck[] = [];
  for (const entry of record.checks.slice(0, MAX_RELEASE_CHECKS)) {
    if (!entry || typeof entry !== "object") continue;
    const { id, path, detail } = entry as Record<string, unknown>;
    if (typeof id !== "string" || !CHECK_IDS.has(id)) continue;
    if (typeof path !== "string" || typeof detail !== "string") continue;
    checks.push(boundCheck({ id: id as ReleaseCheckId, path, detail }));
  }
  const omitted =
    typeof record.omitted === "number" && Number.isSafeInteger(record.omitted) && record.omitted > 0
      ? record.omitted
      : 0;
  return {
    version: RELEASE_CHECKS_VERSION,
    baselineCompared: record.baselineCompared === true,
    checks,
    omitted,
  };
}
