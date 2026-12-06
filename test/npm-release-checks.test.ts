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
      exports: { ".": { types: "./dist/index.mjs", default: "./dist/index.mjs" } },
    });
    // The runtime target is entrypoint-missing's; only the declaration lookup is checked here.
    expect(run({ manifest, files: ["dist/index.mjs", "dist/index.d.mts"] }, null)).toEqual([]);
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
          file("bin/ok.js", "﻿#!/usr/bin/env node\nrequire('../dist')"),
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

  test("a test directory the previous version already shipped is not re-reported", () => {
    const manifest = pkg();
    expect(
      run(
        { manifest, files: ["dist/index.js", "test/index.js", "test/other.js"] },
        { manifest, files: ["dist/index.js", "test/index.js"] },
      ).filter((check) => check.id === "unexpected-file-added"),
    ).toEqual([
      {
        id: "unexpected-file-added",
        path: "test/other.js",
        detail: "A test file newly shipped in this release; usually excluded from the package.",
      },
    ]);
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
