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
  // Notes describe this release. A manifest quirk the previous version already
  // had (a stale `typings`, an export pattern into a directory that has not
  // shipped for years) would otherwise repeat on every release, so the same
  // checks run over the baseline and anything it already had is dropped.
  const longStanding = baselineStateNotes(input);
  return (
    [
      ...declaredPathMissing(input.stagedManifest, manifestFields, staged, baseline),
      ...binMissingShebang(input.stagedManifest, input.stagedFiles),
    ]
      .filter((check) => !longStanding.has(noteKey(check)))
      .concat(
        filesEntryUnmatched(input.stagedManifest, staged, baseline),
        rootFileRemoved(staged, baseline),
        unexpectedFilesAdded(input),
      )
      // A path a deterministic finding already cites is the finding's to
      // explain, whichever check would note it.
      .filter((check) => !input.findingPaths.has(check.path))
  );
}

// The detail names the declaring field and whether the previous version
// shipped the file, so a note only matches the same failure: a path that moved
// from a broken `module` to a broken `types`, or that the baseline satisfied,
// is new.
function noteKey(check: ReleaseCheck): string {
  return `${check.id}\u0000${check.path}\u0000${check.detail}`;
}

// The state checks (declared paths, shebangs) evaluated against the baseline
// alone. Empty without a comparable baseline or a baseline manifest.
function baselineStateNotes(input: ReleaseChecksInput): Set<string> {
  const files = input.baselineFiles;
  const manifest = input.baselineManifest;
  if (!files || !manifest) return new Set();
  const paths = new Set(files.map((file) => file.path));
  if (!paths.has("package.json")) return new Set();
  const text = files.find((file) => file.path === "package.json")?.textSample;
  // Without the baseline manifest text, `typings`/`typesVersions` are unknown,
  // so nothing declared is treated as long-standing.
  return new Set(
    [
      ...(text === undefined
        ? []
        : declaredPathMissing(manifest, readExtraManifestFields(text), paths, null)),
      ...binMissingShebang(manifest, files),
    ].map(noteKey),
  );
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
      // A directory with its own package.json redirects the lookup; following
      // it is out of scope, so its presence is enough.
      if (path && !staged.has(`${path}/package.json`)) {
        report(field, path, typeFileCandidates(path, true));
      }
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
// TypeScript or declaration extension, or a directory index. Export type
// targets are exact, except that a JavaScript target is also looked up as its
// TypeScript source or declaration file (`.mjs` -> `.mts` / `.d.mts`).
function typeFileCandidates(path: string, field: boolean): string[] {
  const candidates = [path];
  const js = /\.(m|c)?js$/.exec(path);
  if (js) {
    const stem = path.slice(0, -js[0].length);
    const flavor = js[1] ?? "";
    candidates.push(`${stem}.${flavor}ts`, `${stem}.d.${flavor}ts`);
    if (!flavor) candidates.push(`${stem}.tsx`);
  }
  if (field) {
    for (const extension of [".ts", ".tsx", ".d.ts"]) candidates.push(`${path}${extension}`);
    for (const index of ["index.ts", "index.tsx", "index.d.ts"])
      candidates.push(`${path}/${index}`);
  }
  return candidates;
}

/**
 * A manifest path value as a package-relative file path, or null. `files`
 * entries may be anchored to the package root (`/dist`), which npm treats as
 * the same path; manifest path fields may not.
 */
function packagePath(value: unknown, options: { anchored?: boolean } = {}): string | null {
  if (typeof value !== "string") return null;
  let path = value.trim();
  if (!path || path.includes("*") || /^[a-z][a-z0-9+.-]*:/i.test(path)) return null;
  if (options.anchored) path = path.replace(/^\/+/, "");
  if (path.startsWith("/") || path.startsWith("#")) return null;
  while (path.startsWith("./")) path = path.slice(2);
  path = path.replace(/\/+$/, "");
  if (!path || path === "." || path.startsWith("../") || path.includes("/../")) return null;
  return path;
}

// Conditions Node, TypeScript, bundlers, and the major runtimes match without
// opt-in configuration.
const STANDARD_EXPORT_CONDITIONS = new Set([
  "default",
  "import",
  "require",
  "module-sync",
  "node",
  "node-addons",
  "module",
  "browser",
  "worker",
  "types",
  "typings",
  "deno",
  "bun",
  "react-native",
  "edge-light",
  "workerd",
  "electron",
  "production",
]);

// The fixed directory before the first `*` of every reachable exports pattern
// target (`./dist/*.js` -> `dist/`). Only directories are reported, so a
// pattern whose fixed part is a file-name prefix (`./dist/chunk-*`) is cut back
// to its directory. Reachability follows Node's resolver: conditions after
// `default` never match, and a fallback array stops at its first valid target.
function exportsPatternPrefixes(exports: unknown): string[] {
  const prefixes = new Set<string>();
  /** Returns whether this value is a valid target that ends a fallback array. */
  const visit = (value: unknown, depth: number, root: boolean): boolean => {
    if (depth > 8) return true;
    if (typeof value === "string") {
      // An invalid target (not package-relative, or escaping the package) is
      // skipped by a fallback array, so it does not end one.
      if (!value.startsWith("./") || /(^|\/)\.\.(\/|$)/.test(value.slice(2))) return false;
      const star = value.indexOf("*");
      if (star < 0) return true;
      const fixed = value.slice(2, star);
      const slash = fixed.lastIndexOf("/");
      if (slash > 0) prefixes.add(fixed.slice(0, slash + 1));
      return true;
    }
    if (Array.isArray(value)) {
      for (const entry of value) if (visit(entry, depth + 1, false)) return true;
      return false;
    }
    if (!value || typeof value !== "object") return false;
    const entries = Object.entries(value as Record<string, unknown>);
    if (root && entries.some(([key]) => key.startsWith("."))) {
      for (const [, target] of entries) visit(target, depth + 1, false);
      return false;
    }
    for (const [condition, target] of entries) {
      // A custom condition (`@nx/nx-source`, `development`) only matches for a
      // consumer that opts into it, typically a monorepo pointing at source it
      // never publishes; only conditions a stock resolver can match count.
      if (!STANDARD_EXPORT_CONDITIONS.has(condition) && !condition.startsWith("types@")) continue;
      const terminal = visit(target, depth + 1, false);
      // `default` always matches, but a nested object with no matching
      // condition resolves nothing and the resolver moves on to later keys.
      if (condition === "default" && terminal) return true;
    }
    return false;
  };
  visit(exports, 0, true);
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
    const path = packagePath(entry, { anchored: true });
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
    const record = byPath.get(path);
    // A missing target is `package-json.entrypoint-missing`'s. A `binary` body's
    // sample is a display fallback, not its byte prefix, so it is not read. The
    // parser drops a UTF-8 BOM while decoding, so a BOM-prefixed `#!` (which
    // npm would not treat as a shebang) passes rather than being guessed at.
    const sample = record?.textSample;
    if (!record || record.flags.includes("binary") || sample === undefined) continue;
    if (sample.startsWith("#!")) continue;
    // Only a JavaScript entrypoint is broken without a shebang. An extensionless
    // body that opens with a `#` comment is a shell script, which a shell runs
    // as intended (the package manager published as `pnpm` ships such
    // placeholders and swaps in a native binary at install).
    const javascript = /\.[cm]?js$/i.test(path);
    const extensionless = !/\.[^/]+$/.test(path);
    if (!javascript && !(extensionless && !sample.startsWith("#"))) continue;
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
  const declared = (manifest?.files ?? [])
    .map((entry) => packagePath(entry, { anchored: true }))
    .filter((p): p is string => !!p);
  // npm packs declared entrypoints whatever `files` says; shipping one is the
  // point, even under `test/`.
  const entrypoints = new Set(
    [
      ...(manifest ? npmRuntimeEntrypointPaths(manifest) : []),
      ...(manifest ? exportsTypeTargetPaths(manifest.exports) : []),
      packagePath(manifest?.module),
      packagePath(manifest?.types),
      packagePath(readExtraManifestFields(input.stagedManifestText).typings),
    ].filter((p): p is string => !!p),
  );

  // A directory of tests (or CI config) the previous version already shipped
  // was a packaging choice made before this release; more files in it are not.
  const shippedGroups = new Set(
    (input.baselineFiles ?? []).map((file) => cruftMatch(file.path)?.group).filter(Boolean),
  );

  const groups = new Map<string, { kind: CruftKind; paths: string[] }>();
  for (const path of added) {
    if (entrypoints.has(path) || input.findingPaths.has(path)) continue;
    const match = cruftMatch(path);
    if (!match || shippedGroups.has(match.group)) continue;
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
