import { describe, expect, test } from "vitest";
import {
  ExposureTally,
  MAX_EXPOSURE_NAMES,
  normalizeExposure,
} from "../server/lib/dependency-review/exposure";
import { parseLockfile } from "../server/lib/dependency-review/lockfiles";
import { renderDependencyReviewCheck } from "../server/lib/dependency-review/render";
import type { DependencyExposure } from "../server/lib/dependency-review/types";

interface Entry {
  version?: string;
  direct?: boolean;
  hasInstallScript?: unknown;
}

function npmLock(packages: Record<string, Entry>) {
  const direct = Object.keys(packages).filter((name) => packages[name].direct);
  return parseLockfile(
    "npm",
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "": { dependencies: Object.fromEntries(direct.map((name) => [name, "*"])) },
        ...Object.fromEntries(
          Object.entries(packages).map(([name, { version = "1.0.0", hasInstallScript }]) => [
            `node_modules/${name}`,
            { version, ...(hasInstallScript === undefined ? {} : { hasInstallScript }) },
          ]),
        ),
      },
    }),
  );
}

const requirements = (text: string) => parseLockfile("requirements", text);

function exposure(...lockfiles: Array<Parameters<ExposureTally["addLockfile"]>>) {
  const tally = new ExposureTally();
  for (const [base, head] of lockfiles) tally.addLockfile(base, head);
  return tally.finish();
}

function render(change: DependencyExposure | null, unreadLockfiles: string[] = []) {
  return renderDependencyReviewCheck({
    bumps: [],
    conclusion: "clear",
    approvedBy: null,
    unreadLockfiles,
    diffUrl: () => null,
    exposure: change,
  });
}

describe("ExposureTally", () => {
  test("counts packages entering and leaving, with their install-script marks", () => {
    const change = exposure([
      npmLock({ kept: {}, gone: { direct: true, hasInstallScript: true } }),
      npmLock({ kept: {}, fresh: { direct: true }, native: { hasInstallScript: true } }),
    ]);
    expect(change).toEqual({
      added: {
        count: 2,
        direct: 1,
        installScripts: 1,
        installScriptsUnknown: 0,
        packages: [
          { ecosystem: "npm", name: "native", direct: false, installScript: "marked" },
          { ecosystem: "npm", name: "fresh", direct: true, installScript: "unmarked" },
        ],
      },
      removed: {
        count: 1,
        direct: 1,
        installScripts: 1,
        installScriptsUnknown: 0,
        packages: [{ ecosystem: "npm", name: "gone", direct: true, installScript: "marked" }],
      },
    });
  });

  test("a version change alone is no exposure change", () => {
    expect(
      exposure([npmLock({ a: { version: "1.0.0" } }), npmLock({ a: { version: "2.0.0" } })]),
    ).toBeNull();
  });

  test("a package that moves between changed lockfiles is neither added nor removed", () => {
    expect(
      exposure([npmLock({ a: {} }), npmLock({})], [npmLock({}), npmLock({ a: {} })]),
    ).toBeNull();
  });

  test("a new lockfile adds everything in it", () => {
    expect(exposure([null, npmLock({ a: {}, b: {} })])?.added.count).toBe(2);
  });

  test("a format without marks reads as unknown, never as unmarked", () => {
    const change = exposure([requirements("a==1.0\n"), requirements("a==1.0\nb==2.0\n")]);
    expect(change?.added).toMatchObject({ installScripts: 0, installScriptsUnknown: 1 });
  });

  test("only a literal true is a mark", () => {
    const change = exposure([npmLock({}), npmLock({ a: { hasInstallScript: "true" } })]);
    expect(change?.added.installScripts).toBe(0);
  });

  test("the name cap keeps exact counts and never drops a marked package first", () => {
    const many = Object.fromEntries(
      Array.from({ length: MAX_EXPOSURE_NAMES + 5 }, (_, i) => [`a${i}`, { direct: true }]),
    );
    const added = exposure([null, npmLock({ ...many, zz: { hasInstallScript: true } })])!.added;
    expect(added.count).toBe(MAX_EXPOSURE_NAMES + 6);
    expect(added.packages).toHaveLength(MAX_EXPOSURE_NAMES);
    expect(added.packages[0].name).toBe("zz");
  });
});

describe("exposure in the check run", () => {
  test("a removal-only PR says what it removes", () => {
    const { title, summary } = render(
      exposure([npmLock({ gone: { direct: true, hasInstallScript: true } }), npmLock({})]),
    );
    expect(title).toBe("No npm or PyPI dependency updates");
    expect(summary).toContain("- Removes 1 package (1 direct): `gone`");
    expect(summary).toContain("1 marked in the lockfile as running install scripts: `gone`");
    expect(summary).not.toContain("- Adds");
  });

  test("names the added packages the lockfile marks", () => {
    const { summary } = render(
      exposure([npmLock({}), npmLock({ plain: {}, native: { hasInstallScript: true } })]),
    );
    expect(summary).toContain("- Adds 2 packages (0 direct)");
    expect(summary).toContain("1 marked in the lockfile as running install scripts: `native`");
    expect(summary).not.toContain("Install scripts are read only from npm lockfiles");
  });

  test("says when marks are unreadable and when lockfiles went unread", () => {
    const { summary } = render(exposure([null, requirements("b==2.0\n")]), ["bun.lock"]);
    expect(summary).toContain("Install scripts are read only from npm lockfiles");
    expect(summary).toContain("Counts cover only the lockfiles Drydock read.");
  });

  test("no change renders no section", () => {
    expect(render(null).summary).not.toContain("Packages added and removed");
  });
});

describe("normalizeExposure", () => {
  test("round-trips stored JSON and refuses anything malformed", () => {
    const change = exposure([null, npmLock({ a: {} })]);
    expect(normalizeExposure(JSON.parse(JSON.stringify(change)))).toEqual(change);
    for (const bad of [
      null,
      [],
      {},
      { added: change!.added },
      { ...change, removed: { count: 1 } },
    ]) {
      expect(normalizeExposure(bad)).toBeNull();
    }
  });
});
