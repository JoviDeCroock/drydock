import type { ReleaseCheck, ReleaseChecksInput } from "../../release-checks";
import type { FileRecord } from "../../review";
import { safeJson } from "../../review/rules";
import { exportsTypeTargetPaths, npmRuntimeEntrypointPaths } from "../../review/rules/entrypoints";
import type { PackageJsonSummary } from "../../review/serialize";

// npm packaging checks over paths, sizes, the manifest, and the first bytes of
// bin targets. Static only: nothing here loads, imports, or runs package code.
// Each check is tuned to stay quiet on an ordinary release; a long-standing
// quirk the previous version already shipped is not re-reported unless it
// breaks consumers (a declared type file that does not exist).
export function npmReleaseChecks(input: ReleaseChecksInput): ReleaseCheck[] {
  const staged = new Set(input.stagedFiles.map((file) => file.path));
  // Without the manifest in the tarball this is not a normal package layout
  // and every declared path would read as missing.
  if (!input.stagedManifest || !staged.has("package.json")) return [];
  const baseline = input.baselineFiles ? new Set(input.baselineFiles.map((f) => f.path)) : null;
  const manifestFields = readExtraManifestFields(input.stagedManifestText);
  return [
    ...declaredPathMissing(input.stagedManifest, manifestFields, staged, baseline),
    ...filesEntryUnmatched(input.stagedManifest, staged, baseline),
    ...rootFileRemoved(staged, baseline),
    ...binMissingShebang(input.stagedManifest, input.stagedFiles),
    ...unexpectedFilesAdded(input),
  ];
}

interface ExtraManifestFields {
  typings: unknown;
  hasTypesVersions: boolean;
}

// `typings` and `typesVersions` are not in the persisted manifest summary.
// Read them from the raw text only as values to compare against file paths.
function readExtraManifestFields(text: string | null): ExtraManifestFields {
  const parsed = text ? safeJson(text) : null;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { typings: undefined, hasTypesVersions: false };
  }
  const record = parsed as Record<string, unknown>;
  return { typings: record.typings, hasTypesVersions: record.typesVersions != null };
}

// --- declared-path-missing ------------------------------------------------

function declaredPathMissing(
  manifest: PackageJsonSummary,
  extra: ExtraManifestFields,
  staged: Set<string>,
  baseline: Set<string> | null,
): ReleaseCheck[] {
  // `package-json.entrypoint-missing` owns main/bin/runtime exports; a type
  // condition naming the same file as a runtime target is already reported.
  const runtime = new Set(npmRuntimeEntrypointPaths(manifest));
  const checks: ReleaseCheck[] = [];
  const seen = new Set<string>();
  const report = (field: string, path: string, candidates: string[]) => {
    if (seen.has(path) || runtime.has(path)) return;
    seen.add(path);
    if (candidates.some((candidate) => staged.has(candidate))) return;
    const shippedBefore = baseline ? candidates.some((c) => baseline.has(c)) : false;
    checks.push({
      id: "declared-path-missing",
      path,
      detail: shippedBefore
        ? `package.json ${field} points here, but the tarball does not contain it. The previous version shipped it.`
        : `package.json ${field} points here, but the tarball does not contain it.`,
    });
  };

  // `typesVersions` remaps type lookups, so a missing `types` target may be
  // intentional; type checks are skipped rather than guessed.
  if (!extra.hasTypesVersions) {
    for (const [field, value] of [
      ["types", manifest.types],
      ["typings", extra.typings],
    ] as const) {
      const path = packagePath(value);
      if (path) report(field, path, typeFileCandidates(path, true));
    }
    for (const path of exportsTypeTargetPaths(manifest.exports)) {
      report("exports type condition", path, typeFileCandidates(path, false));
    }
  }

  const modulePath = packagePath(manifest.module);
  if (modulePath) {
    report("module", modulePath, [
      modulePath,
      `${modulePath}.js`,
      `${modulePath}.mjs`,
      `${modulePath}/index.js`,
    ]);
  }

  for (const pattern of exportsPatternPrefixes(manifest.exports)) {
    if ([...staged].some((file) => file.startsWith(pattern))) continue;
    if (seen.has(pattern)) continue;
    seen.add(pattern);
    checks.push({
      id: "declared-path-missing",
      path: pattern,
      detail: "An exports pattern maps into this directory, but the tarball has no files in it.",
    });
  }
  return checks;
}

// TypeScript resolves a `types` field like `main`: the exact file, an added
// declaration extension, or a directory index. Export type targets are exact,
// except that a JavaScript target is looked up as its declaration file.
function typeFileCandidates(path: string, field: boolean): string[] {
  const candidates = [path];
  const js = /\.(m|c)?js$/.exec(path);
  if (js) candidates.push(`${path.slice(0, -js[0].length)}.d.${js[1] ?? ""}ts`);
  if (field) candidates.push(`${path}.d.ts`, `${path}/index.d.ts`);
  return candidates;
}

/** A manifest path value as a package-relative file path, or null. */
function packagePath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  let path = value.trim();
  if (!path || path.includes("*") || /^[a-z][a-z0-9+.-]*:/i.test(path)) return null;
  if (path.startsWith("/") || path.startsWith("#")) return null;
  while (path.startsWith("./")) path = path.slice(2);
  path = path.replace(/\/+$/, "");
  if (!path || path === "." || path.startsWith("../") || path.includes("/../")) return null;
  return path;
}

// The fixed directory before the first `*` of every exports pattern target
// (`./dist/*.js` -> `dist/`). Bounded walk; only directories are reported, so a
// pattern whose fixed part is a file-name prefix (`./dist/chunk-*`) is cut back
// to its directory.
function exportsPatternPrefixes(exports: unknown): string[] {
  const prefixes = new Set<string>();
  const visit = (value: unknown, depth: number) => {
    if (depth > 8) return;
    if (typeof value === "string") {
      const star = value.indexOf("*");
      if (star < 0 || !value.startsWith("./")) return;
      const fixed = value.slice(2, star);
      const slash = fixed.lastIndexOf("/");
      if (slash <= 0) return;
      const dir = fixed.slice(0, slash + 1);
      if (dir.startsWith("../") || dir.includes("/../")) return;
      prefixes.add(dir);
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, depth + 1);
      return;
    }
    if (value && typeof value === "object") {
      for (const entry of Object.values(value)) visit(entry, depth + 1);
    }
  };
  visit(exports, 0);
  return [...prefixes];
}

// --- files-entry-unmatched ------------------------------------------------

function filesEntryUnmatched(
  manifest: PackageJsonSummary,
  staged: Set<string>,
  baseline: Set<string> | null,
): ReleaseCheck[] {
  const checks: ReleaseCheck[] = [];
  for (const entry of manifest.files ?? []) {
    // Globs and negations need npm's own matcher; only literal entries are
    // checked.
    if (/[*?[\]{}!]/.test(entry)) continue;
    const path = packagePath(entry);
    if (!path) continue;
    if (matchesFilesEntry(staged, path)) continue;
    // A stale entry the previous version also left empty is harmless; one that
    // used to match files is a build that stopped producing them.
    if (baseline && !matchesFilesEntry(baseline, path)) continue;
    checks.push({
      id: "files-entry-unmatched",
      path,
      detail: baseline
        ? "Listed in package.json files and matched files in the previous version; nothing in this tarball matches it."
        : "Listed in package.json files, but nothing in the tarball matches it.",
    });
  }
  return checks;
}

function matchesFilesEntry(files: Set<string>, entry: string): boolean {
  if (files.has(entry)) return true;
  const dir = `${entry}/`;
  for (const file of files) if (file.startsWith(dir)) return true;
  return false;
}

// --- root-file-removed ----------------------------------------------------

const ROOT_FILE_FAMILIES = [
  { label: "license", pattern: /^(licen[cs]e|copying)(\.|-|$)/i },
  { label: "readme", pattern: /^readme(\.|$)/i },
] as const;

function rootFileRemoved(staged: Set<string>, baseline: Set<string> | null): ReleaseCheck[] {
  if (!baseline) return [];
  const checks: ReleaseCheck[] = [];
  for (const family of ROOT_FILE_FAMILIES) {
    const before = [...baseline].filter((path) => isRootFile(path, family.pattern));
    if (!before.length) continue;
    if ([...staged].some((path) => isRootFile(path, family.pattern))) continue;
    checks.push({
      id: "root-file-removed",
      path: before[0],
      detail: `The previous version shipped a ${family.label} file at the package root; this release has none.`,
    });
  }
  return checks;
}

function isRootFile(path: string, pattern: RegExp): boolean {
  return !path.includes("/") && pattern.test(path);
}

// --- bin-missing-shebang --------------------------------------------------

const WINDOWS_BIN_EXTENSIONS = /\.(cmd|bat|exe|ps1)$/i;

function binMissingShebang(manifest: PackageJsonSummary, files: FileRecord[]): ReleaseCheck[] {
  const byPath = new Map(files.map((file) => [file.path, file]));
  const targets = new Set<string>();
  const bin = manifest.bin;
  if (typeof bin === "string") targets.add(bin);
  else if (bin && typeof bin === "object") {
    for (const value of Object.values(bin)) if (typeof value === "string") targets.add(value);
  }
  const checks: ReleaseCheck[] = [];
  for (const target of targets) {
    const path = packagePath(target);
    if (!path || WINDOWS_BIN_EXTENSIONS.test(path)) continue;
    const sample = byPath.get(path)?.textSample;
    // A binary or unsampled target has no text to read; a missing one is
    // `package-json.entrypoint-missing`'s.
    if (sample === undefined || sample.replace(/^﻿/, "").startsWith("#!")) continue;
    checks.push({
      id: "bin-missing-shebang",
      path,
      detail:
        "A bin target without a #! line runs under the shell, not Node, when npm links it on macOS and Linux.",
    });
  }
  return checks;
}

// --- unexpected-file-added ------------------------------------------------

type CruftKind = "tests" | "coverage" | "tooling" | "os" | "build-cache" | "tarball" | "leftover";

const CRUFT_DIRECTORIES = new Map<string, CruftKind>([
  ["__tests__", "tests"],
  ["__mocks__", "tests"],
  ["__snapshots__", "tests"],
  ["coverage", "coverage"],
  [".nyc_output", "coverage"],
  [".github", "tooling"],
  [".circleci", "tooling"],
  [".vscode", "tooling"],
  [".idea", "tooling"],
]);
const ROOT_TEST_DIRECTORIES = new Set(["test", "tests"]);

const CRUFT_DETAIL: Record<CruftKind, { one: string; many: string }> = {
  tests: { one: "A test file", many: "Test files" },
  coverage: { one: "A coverage file", many: "Coverage output" },
  tooling: { one: "An editor or CI file", many: "Editor or CI configuration" },
  os: { one: "Operating-system metadata", many: "Operating-system metadata" },
  "build-cache": { one: "A build cache file", many: "Build cache files" },
  tarball: { one: "A nested package tarball", many: "Nested package tarballs" },
  leftover: { one: "A log or merge leftover", many: "Log or merge leftovers" },
};

interface CruftMatch {
  kind: CruftKind;
  /** Directory the match collapses into, or the file itself. */
  group: string;
}

function cruftMatch(path: string): CruftMatch | null {
  const segments = path.split("/");
  if (segments.includes("node_modules")) return null;
  for (let index = 0; index < segments.length - 1; index += 1) {
    const kind = CRUFT_DIRECTORIES.get(segments[index]);
    if (kind) return { kind, group: `${segments.slice(0, index + 1).join("/")}/` };
  }
  if (segments.length > 1 && ROOT_TEST_DIRECTORIES.has(segments[0])) {
    return { kind: "tests", group: `${segments[0]}/` };
  }
  const name = segments[segments.length - 1];
  const parent = segments.length > 1 ? `${segments.slice(0, -1).join("/")}/` : "";
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(name)) return { kind: "tests", group: `${parent}*test*` };
  if (name === ".DS_Store" || name.startsWith("._")) return { kind: "os", group: path };
  if (name.endsWith(".tsbuildinfo")) return { kind: "build-cache", group: path };
  if (name.endsWith(".tgz")) return { kind: "tarball", group: path };
  if (name === "npm-debug.log" || name.endsWith(".orig")) return { kind: "leftover", group: path };
  return null;
}

function unexpectedFilesAdded(input: ReleaseChecksInput): ReleaseCheck[] {
  const manifest = input.stagedManifest;
  const added = input.baselineFiles
    ? input.fileDiff
        .filter((entry) => entry.status === "added" && !entry.renamedFrom)
        .map((entry) => entry.path)
    : input.stagedFiles.map((file) => file.path);
  // A package about testing legitimately ships test-shaped files.
  const testTooling = /test|fixture|mock|jest|vitest|mocha/i.test(manifest?.name ?? "");
  const declared = (manifest?.files ?? []).map(packagePath).filter((p): p is string => !!p);

  const groups = new Map<string, { kind: CruftKind; paths: string[] }>();
  for (const path of added) {
    if (input.findingPaths.has(path)) continue;
    const match = cruftMatch(path);
    if (!match) continue;
    if (testTooling && match.kind === "tests") continue;
    // Listing the file or a directory holding it in `files` is a statement of
    // intent.
    if (declared.some((entry) => path === entry || path.startsWith(`${entry}/`))) continue;
    const group = groups.get(match.group) ?? { kind: match.kind, paths: [] };
    group.paths.push(path);
    groups.set(match.group, group);
  }

  const checks: ReleaseCheck[] = [];
  for (const [key, group] of groups) {
    const single = group.paths.length === 1;
    const path = single ? group.paths[0] : key.replace(/\*test\*$/, "") || "./";
    const what = single ? CRUFT_DETAIL[group.kind].one : CRUFT_DETAIL[group.kind].many;
    const count = single ? "" : ` (${group.paths.length} files)`;
    checks.push({
      id: "unexpected-file-added",
      path,
      detail: input.baselineFiles
        ? `${what}${count} newly shipped in this release; usually excluded from the package.`
        : `${what}${count} in the package; usually excluded from it.`,
    });
  }
  return checks;
}
