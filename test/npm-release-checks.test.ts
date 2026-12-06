import { describe, expect, test } from "vitest";
import { npmReleaseChecks } from "../server/lib/ecosystems/npm/release-checks";
import type { ReleaseChecksInput } from "../server/lib/release-checks";
import { createPackageDiff, type FileRecord } from "../server/lib/review";
import type { PackageJsonSummary } from "../server/lib/review/serialize";
import { exportsTypeTargetPaths } from "../server/lib/review/rules/entrypoints";

function file(path: string, textSample?: string): FileRecord {
  return {
    path,
    size: 10,
    sha256: `sha-${path}`,
    flags: [],
    ...(textSample !== undefined ? { textSample } : {}),
  };
}

interface Side {
  manifest: PackageJsonSummary & Record<string, unknown>;
  files: Array<string | FileRecord>;
}

function records(files: Side["files"], manifest: Side["manifest"]): FileRecord[] {
  const list = files.map((entry) => (typeof entry === "string" ? file(entry) : entry));
  return [file("package.json", JSON.stringify(manifest)), ...list];
}

function run(staged: Side, baseline: Side | null, findingPaths: string[] = []) {
  const stagedFiles = records(staged.files, staged.manifest);
  const baselineFiles = baseline ? records(baseline.files, baseline.manifest) : null;
  const input: ReleaseChecksInput = {
    stagedFiles,
    baselineFiles,
    stagedManifest: staged.manifest,
    baselineManifest: baseline?.manifest ?? null,
    stagedManifestText: JSON.stringify(staged.manifest),
    fileDiff: baselineFiles ? createPackageDiff(baselineFiles, stagedFiles) : [],
    findingPaths: new Set(findingPaths),
  };
  return npmReleaseChecks(input);
}

const pkg = (extra: Record<string, unknown> = {}) => ({
  name: "example-lib",
  version: "1.1.0",
  main: "dist/index.js",
  ...extra,
});

describe("declared-path-missing", () => {
  test("reports a types file the previous version shipped and this one dropped", () => {
    const manifest = pkg({ types: "dist/index.d.ts" });
    const checks = run(
      { manifest, files: ["dist/index.js"] },
      { manifest, files: ["dist/index.js", "dist/index.d.ts"] },
    );
    expect(checks).toEqual([
      {
        id: "declared-path-missing",
        path: "dist/index.d.ts",
        detail:
          "package.json types points here, but the tarball does not contain it. The previous version shipped it.",
      },
    ]);
  });

  test("resolves types like TypeScript: extensionless and directory index", () => {
    const manifest = pkg({ types: "dist/index", typings: "./types" });
    const checks = run(
      { manifest, files: ["dist/index.js", "dist/index.d.ts", "types/index.d.ts"] },
      null,
    );
    expect(checks).toEqual([]);
  });

  test("reads typings from the raw manifest and exports type conditions", () => {
    const manifest = pkg({
      typings: "lib/main.d.ts",
      exports: {
        ".": {
          types: "./dist/index.d.mts",
          import: "./dist/index.mjs",
          require: "./dist/index.js",
        },
        "./extra": { typings: "./dist/extra.d.ts", default: "./dist/extra.js" },
      },
    });
    const checks = run(
      { manifest, files: ["dist/index.js", "dist/index.mjs", "dist/extra.js"] },
      null,
    );
    expect(checks.map((check) => check.path)).toEqual([
      "lib/main.d.ts",
      "dist/index.d.mts",
      "dist/extra.d.ts",
    ]);
  });

  test("accepts a JavaScript type target that has a sibling declaration file", () => {
    const manifest = pkg({
      exports: {
        ".": { types: "./dist/types.mjs", default: "./dist/index.mjs" },
        "./src": { types: "./dist/src.mjs", default: "./dist/src.js" },
      },
    });
    // The runtime target is entrypoint-missing's; only the declaration lookup is checked here.
    expect(
      run(
        { manifest, files: ["dist/index.mjs", "dist/types.d.mts", "dist/src.js", "dist/src.mts"] },
        null,
      ),
    ).toEqual([]);
  });

  test("leaves a file the runtime entrypoint rule already reports", () => {
    const manifest = pkg({
      exports: { ".": { types: "./dist/index.js", default: "./dist/index.js" } },
    });
    expect(run({ manifest, files: [] }, null)).toEqual([]);
  });

  test("skips type paths when typesVersions remaps them", () => {
    const manifest = pkg({ types: "dist/index.d.ts", typesVersions: { "*": { "*": ["ts4/*"] } } });
    expect(run({ manifest, files: ["dist/index.js", "ts4/index.d.ts"] }, null)).toEqual([]);
  });

  test("reports a module field and an exports pattern directory with no files", () => {
    const manifest = pkg({
      module: "dist/esm/index.mjs",
      exports: { "./utils/*": "./dist/utils/*.js" },
    });
    const checks = run({ manifest, files: ["dist/index.js"] }, null);
    expect(checks.map((check) => check.path)).toEqual(["dist/esm/index.mjs", "dist/utils/"]);
  });

  test("a pattern whose directory has files stays quiet, hashed chunk names included", () => {
    const manifest = pkg({ exports: { "./chunks/*": "./dist/chunk-*.js" } });
    expect(run({ manifest, files: ["dist/index.js", "dist/chunk-9f2a1c.js"] }, null)).toEqual([]);
  });

  test("stays quiet without package.json in the tarball", () => {
    const input: ReleaseChecksInput = {
      stagedFiles: [file("dist/index.js")],
      baselineFiles: null,
      stagedManifest: pkg({ types: "missing.d.ts" }),
      baselineManifest: null,
      stagedManifestText: null,
      fileDiff: [],
      findingPaths: new Set(),
    };
    expect(npmReleaseChecks(input)).toEqual([]);
  });
});

describe("review regressions", () => {
  test("no check repeats a path a deterministic finding cites", () => {
    const manifest = pkg({ bin: { tool: "bin/tool.js" } });
    const staged = { manifest, files: [file("dist/index.js"), file("bin/tool.js", "run()")] };
    expect(run(staged, null).map((check) => check.id)).toEqual(["bin-missing-shebang"]);
    expect(run(staged, null, ["bin/tool.js"])).toEqual([]);
  });

  test("a types directory redirected by its own package.json is not guessed at", () => {
    const manifest = pkg({ types: "./types" });
    expect(
      run({ manifest, files: ["dist/index.js", "types/package.json", "types/main.d.ts"] }, null),
    ).toEqual([]);
  });

  test("export pattern branches shadowed by default are unreachable", () => {
    const manifest = pkg({
      exports: {
        "./*": { default: "./dist/*.js", browser: "./browser/*.js" },
        "./legacy/*": ["./lib/*.js", "./old/*.js"],
      },
    });
    expect(run({ manifest, files: ["dist/index.js", "lib/a.js"] }, null)).toEqual([]);
  });

  test("anchored files entries and declared entrypoints are intent, not cruft", () => {
    expect(
      run(
        { manifest: pkg({ files: ["/dist", "/test"] }), files: ["dist/index.js", "test/a.js"] },
        { manifest: pkg({ files: ["/dist"] }), files: ["dist/index.js"] },
      ),
    ).toEqual([]);
    expect(
      run(
        {
          manifest: pkg({ bin: "test/cli.js" }),
          files: ["dist/index.js", file("test/cli.js", "#!/usr/bin/env node\n")],
        },
        { manifest: pkg(), files: ["dist/index.js"] },
      ),
    ).toEqual([]);
  });

  test("a binary-flagged bin record's display text is not read as its prefix", () => {
    const manifest = pkg({ bin: "bin/tool" });
    const native = { ...file("bin/tool", "\ufffdELF"), flags: ["binary", "control-bytes"] };
    expect(run({ manifest, files: [file("dist/index.js"), native] }, null)).toEqual([]);
  });
});

// Shapes found by replaying real release pairs (`pnpm run eval:npm-sweep`).
describe("real-package sweep regressions", () => {
  test("custom export conditions pointing at unpublished source are ignored (nx)", () => {
    const manifest = pkg({
      exports: {
        "./presets/*": { "@nx/nx-source": "./presets/*.json", default: "./dist/presets/*.json" },
        "./src/*": { development: "./src/*.ts", default: "./dist/src/*.js" },
      },
    });
    expect(
      run({ manifest, files: ["dist/index.js", "dist/presets/a.json", "dist/src/a.js"] }, null),
    ).toEqual([]);
  });

  test("a stale typings path is noted when it breaks, not on every later release (monaco-editor)", () => {
    const before = pkg({
      typings: "./esm/editor.main.d.ts",
      exports: { ".": { types: "./esm/editor.main.d.ts", default: "./esm/editor.main.js" } },
    });
    const after = pkg({
      typings: "./esm/editor.main.d.ts",
      exports: { ".": { types: "./esm/index.d.ts", default: "./esm/index.js" } },
    });
    const broken = run(
      { manifest: after, files: ["dist/index.js", "esm/index.js", "esm/index.d.ts"] },
      { manifest: before, files: ["dist/index.js", "esm/editor.main.js", "esm/editor.main.d.ts"] },
    );
    expect(broken.map((check) => [check.id, check.path])).toEqual([
      ["declared-path-missing", "esm/editor.main.d.ts"],
    ]);
    const next = { manifest: after, files: ["dist/index.js", "esm/index.js", "esm/index.d.ts"] };
    expect(run(next, next)).toEqual([]);
  });

  test("an export pattern into a directory that has not shipped for years stays quiet (three, ramda)", () => {
    const manifest = pkg({ exports: { "./dist/*": "./dist/*.js", "./fonts/*": "./fonts/*" } });
    const release = { manifest, files: ["dist/index.js"] };
    expect(run({ manifest, files: ["src/index.js"] }, release).map((c) => c.path)).toEqual([
      "dist/",
    ]);
    expect(run(release, release)).toEqual([]);
  });

  test("an extensionless shell placeholder bin is not a missing shebang (pnpm)", () => {
    const manifest = pkg({ bin: { pnpm: "pnpm", tool: "bin/tool" } });
    const checks = run(
      {
        manifest,
        files: [
          file("dist/index.js"),
          file(
            "pnpm",
            "# pnpm's native binary replaces this file during installation\nexec node x",
          ),
          file("bin/tool", "'use strict';\nrequire('../dist');"),
        ],
      },
      null,
    );
    expect(checks.map((check) => [check.id, check.path])).toEqual([
      ["bin-missing-shebang", "bin/tool"],
    ]);
  });
});

describe("re-review regressions", () => {
  test("a path that moves from a broken module to a broken types declaration is new", () => {
    const before = pkg({ module: "dist/entry.js" });
    const after = pkg({ types: "dist/entry.js" });
    const checks = run(
      { manifest: after, files: ["dist/index.js"] },
      { manifest: before, files: ["dist/index.js", "dist/entry.d.ts"] },
    );
    expect(checks.map((check) => [check.id, check.path])).toEqual([
      ["declared-path-missing", "dist/entry.js"],
    ]);
  });

  test("a default that resolves nothing falls through, and invalid fallbacks are skipped", () => {
    const manifest = pkg({
      exports: {
        "./*": { default: { require: "./cjs/*.cjs" }, import: "./esm/*.mjs" },
        "./x/*": ["./../invalid/*.js", "./lib/*.js"],
      },
    });
    expect(
      run({ manifest, files: ["dist/index.js", "cjs/a.cjs"] }, null).map((c) => c.path),
    ).toEqual(["esm/", "lib/"]);
  });

  test("files a finding cites are left out of a group before it is counted", () => {
    const manifest = pkg();
    const checks = run(
      { manifest, files: ["dist/index.js", "test/a.js", "test/b.js"] },
      { manifest, files: ["dist/index.js"] },
      ["test/a.js"],
    );
    expect(checks.map((check) => check.path)).toEqual(["test/b.js"]);
  });

  test("a type-only export target is not cruft", () => {
    const manifest = pkg({
      exports: { ".": { types: "./test/index.d.ts", default: "./dist/index.js" } },
    });
    expect(
      run(
        { manifest, files: ["dist/index.js", "test/index.d.ts"] },
        { manifest: pkg(), files: ["dist/index.js"] },
      ),
    ).toEqual([]);
  });
});

describe("exportsTypeTargetPaths", () => {
  test("collects only targets reached through a type condition", () => {
    expect(
      exportsTypeTargetPaths({
        ".": [{ types: "./a.d.ts", default: "./a.js" }, "./fallback.js"],
        "./b": { node: { typings: "./b.d.ts", default: "./b.js" }, default: "./b.js" },
        "./c": "./c.js",
      }),
    ).toEqual(["a.d.ts", "b.d.ts"]);
  });
});

describe("files-entry-unmatched", () => {
  test("reports a literal entry that matched files before and matches nothing now", () => {
    const manifest = pkg({ files: ["dist", "types/", "dist/**/*.map", "!dist/test"] });
    const checks = run(
      { manifest, files: ["dist/index.js"] },
      { manifest, files: ["dist/index.js", "types/index.d.ts"] },
    );
    expect(checks).toEqual([
      {
        id: "files-entry-unmatched",
        path: "types",
        detail:
          "Listed in package.json files and matched files in the previous version; nothing in this tarball matches it.",
      },
    ]);
  });

  test("a stale entry the previous version also left empty is not re-reported", () => {
    const manifest = pkg({ files: ["dist", "legacy"] });
    expect(
      run({ manifest, files: ["dist/index.js"] }, { manifest, files: ["dist/index.js"] }),
    ).toEqual([]);
  });
});

describe("root-file-removed", () => {
  test("reports a license that disappeared from the package root", () => {
    const manifest = pkg();
    const checks = run(
      { manifest, files: ["dist/index.js", "README.md"] },
      { manifest, files: ["dist/index.js", "README.md", "LICENSE"] },
    );
    expect(checks).toEqual([
      {
        id: "root-file-removed",
        path: "LICENSE",
        detail:
          "The previous version shipped a license file at the package root; this release has none.",
      },
    ]);
  });

  test("a renamed license file is still a license", () => {
    const manifest = pkg();
    expect(
      run(
        { manifest, files: ["dist/index.js", "LICENSE.md"] },
        { manifest, files: ["dist/index.js", "LICENSE"] },
      ),
    ).toEqual([]);
  });
});

describe("bin-missing-shebang", () => {
  test("reports a text bin target without a #! line", () => {
    const manifest = pkg({ bin: { tool: "bin/tool.js", ok: "./bin/ok.js", win: "bin/tool.cmd" } });
    const checks = run(
      {
        manifest,
        files: [
          file("dist/index.js"),
          file("bin/tool.js", "require('../dist/index.js')"),
          file("bin/ok.js", "#!/usr/bin/env node\nrequire('../dist')"),
          file("bin/tool.cmd", "@node %~dp0\\tool.js"),
        ],
      },
      null,
    );
    expect(checks.map((check) => [check.id, check.path])).toEqual([
      ["bin-missing-shebang", "bin/tool.js"],
    ]);
  });

  test("a binary bin target without a text sample is not read", () => {
    const manifest = pkg({ bin: "bin/native" });
    expect(run({ manifest, files: [file("dist/index.js"), file("bin/native")] }, null)).toEqual([]);
  });
});

describe("unexpected-file-added", () => {
  test("collapses newly shipped test and coverage files to one note per directory", () => {
    const manifest = pkg();
    const checks = run(
      {
        manifest,
        files: [
          "dist/index.js",
          "dist/index.test.js",
          "dist/util.test.js",
          "coverage/lcov.info",
          "coverage/index.html",
          ".DS_Store",
          "tsconfig.tsbuildinfo",
        ],
      },
      { manifest, files: ["dist/index.js"] },
    );
    expect(checks).toEqual([
      {
        id: "unexpected-file-added",
        path: ".DS_Store",
        detail:
          "Operating-system metadata newly shipped in this release; usually excluded from the package.",
      },
      {
        id: "unexpected-file-added",
        path: "coverage/",
        detail:
          "Coverage output (2 files) newly shipped in this release; usually excluded from the package.",
      },
      {
        id: "unexpected-file-added",
        path: "dist/",
        detail:
          "Test files (2 files) newly shipped in this release; usually excluded from the package.",
      },
      {
        id: "unexpected-file-added",
        path: "tsconfig.tsbuildinfo",
        detail:
          "A build cache file newly shipped in this release; usually excluded from the package.",
      },
    ]);
  });

  test("more files in a test directory the previous version already shipped are not re-reported", () => {
    const manifest = pkg();
    expect(
      run(
        { manifest, files: ["dist/index.js", "test/index.js", "test/other.js"] },
        { manifest, files: ["dist/index.js", "test/index.js"] },
      ),
    ).toEqual([]);
  });

  test("stays quiet for bundled dependencies, declared files entries, and test tooling", () => {
    expect(
      run(
        {
          manifest: pkg({ files: ["dist", "test"] }),
          files: ["dist/index.js", "test/index.js", "node_modules/dep/test/a.test.js"],
        },
        { manifest: pkg({ files: ["dist"] }), files: ["dist/index.js"] },
      ),
    ).toEqual([]);
    expect(
      run(
        { manifest: pkg({ name: "vitest-helpers" }), files: ["dist/index.js", "__tests__/a.js"] },
        { manifest: pkg({ name: "vitest-helpers" }), files: ["dist/index.js"] },
      ),
    ).toEqual([]);
  });

  test("a path a deterministic finding already cites is not repeated", () => {
    const manifest = pkg();
    expect(
      run(
        { manifest, files: ["dist/index.js", ".github/workflows/x.yml"] },
        { manifest, files: ["dist/index.js"] },
        [".github/workflows/x.yml"],
      ),
    ).toEqual([]);
  });

  test("a first release notes cruft without calling it new", () => {
    const checks = run({ manifest: pkg(), files: ["dist/index.js", "._index.js"] }, null);
    expect(checks).toEqual([
      {
        id: "unexpected-file-added",
        path: "._index.js",
        detail: "Operating-system metadata in the package; usually excluded from it.",
      },
    ]);
  });
});

describe("ordinary releases", () => {
  test("a dual-build release with hashed chunks, maps, and a restructure is clean", () => {
    const manifest = pkg({
      types: "./dist/index.d.ts",
      module: "./dist/index.mjs",
      exports: {
        ".": {
          types: "./dist/index.d.ts",
          import: "./dist/index.mjs",
          require: "./dist/index.js",
        },
        "./package.json": "./package.json",
      },
      files: ["dist"],
      bin: { lib: "dist/cli.js" },
    });
    const checks = run(
      {
        manifest,
        files: [
          "README.md",
          "LICENSE",
          "dist/index.js",
          "dist/index.mjs",
          "dist/index.d.ts",
          "dist/chunk-a1b2c3.mjs",
          "dist/index.js.map",
          file("dist/cli.js", "#!/usr/bin/env node\n"),
        ],
      },
      {
        manifest: pkg({ files: ["lib"], main: "lib/index.js" }),
        files: ["README.md", "LICENSE", "lib/index.js", "lib/util.js", "lib/chunk-9z8y7x.mjs"],
      },
    );
    expect(checks).toEqual([]);
  });
});
