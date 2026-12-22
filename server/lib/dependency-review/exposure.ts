import { isRecord } from "../platform/guards";
import type { LockfilePackage, LockfileSnapshot } from "./lockfiles";
import type { DependencyExposure, ExposurePackage, ExposureSide } from "./types";

// Names kept per side; the counts stay exact.
export const MAX_EXPOSURE_NAMES = 20;

type Tally = Map<string, ExposurePackage>;

/**
 * Which package names enter and leave the lockfiles a PR changes, taken
 * together: a package that moves from one changed lockfile to another is
 * neither. Information only; no policy reads it. A version change is not
 * here (it is a bump), nor is a lockfile the PR leaves alone.
 */
export class ExposureTally {
  private readonly before: Tally = new Map();
  private readonly after: Tally = new Map();

  /** Both snapshots must be complete: a missing entry would read as a removal. */
  addLockfile(base: LockfileSnapshot | null, head: LockfileSnapshot): void {
    if (base) record(this.before, base);
    record(this.after, head);
  }

  finish(): DependencyExposure | null {
    const added = side(this.after, this.before);
    const removed = side(this.before, this.after);
    return added.count > 0 || removed.count > 0 ? { added, removed } : null;
  }
}

function record(tally: Tally, snapshot: LockfileSnapshot): void {
  for (const [key, pkg] of snapshot.packages) {
    const installScript = scriptState(pkg, snapshot);
    const existing = tally.get(key);
    tally.set(key, {
      ecosystem: pkg.ecosystem,
      name: pkg.name,
      direct: pkg.direct || existing?.direct === true,
      installScript:
        installScript === "marked" || existing?.installScript === "marked"
          ? "marked"
          : installScript === "unknown" || existing?.installScript === "unknown"
            ? "unknown"
            : "unmarked",
    });
  }
}

function scriptState(
  pkg: LockfilePackage,
  snapshot: LockfileSnapshot,
): ExposurePackage["installScript"] {
  if (!snapshot.recordsInstallScripts) return "unknown";
  return pkg.installScript ? "marked" : "unmarked";
}

function side(from: Tally, without: Tally): ExposureSide {
  const packages = [...from].filter(([key]) => !without.has(key)).map(([, pkg]) => pkg);
  // Install scripts first, so the name cap never hides one behind the rest.
  packages.sort(
    (a, b) =>
      Number(b.installScript === "marked") - Number(a.installScript === "marked") ||
      Number(b.direct) - Number(a.direct) ||
      a.name.localeCompare(b.name),
  );
  return {
    count: packages.length,
    direct: packages.filter((pkg) => pkg.direct).length,
    installScripts: packages.filter((pkg) => pkg.installScript === "marked").length,
    installScriptsUnknown: packages.filter((pkg) => pkg.installScript === "unknown").length,
    packages: packages.slice(0, MAX_EXPOSURE_NAMES),
  };
}

/** Stored exposure, or null when the review predates it or it is malformed. */
export function normalizeExposure(value: unknown): DependencyExposure | null {
  if (!isRecord(value) || !isSide(value.added) || !isSide(value.removed)) return null;
  return { added: value.added, removed: value.removed };
}

function isSide(value: unknown): value is ExposureSide {
  return (
    isRecord(value) &&
    [value.count, value.direct, value.installScripts, value.installScriptsUnknown].every(
      (count) => typeof count === "number" && Number.isSafeInteger(count) && count >= 0,
    ) &&
    Array.isArray(value.packages) &&
    value.packages.every((pkg) => isRecord(pkg) && typeof pkg.name === "string")
  );
}
