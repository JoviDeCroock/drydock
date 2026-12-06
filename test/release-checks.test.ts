import { describe, expect, test } from "vitest";
import {
  buildReleaseChecks,
  MAX_RELEASE_CHECKS,
  normalizeReleaseChecks,
  type ReleaseCheck,
} from "../server/lib/release-checks";

const check = (path: string, detail = "note"): ReleaseCheck => ({
  id: "unexpected-file-added",
  path,
  detail,
});

describe("buildReleaseChecks", () => {
  test("caps the list and counts what it dropped", () => {
    const built = buildReleaseChecks(
      Array.from({ length: MAX_RELEASE_CHECKS + 3 }, (_, index) => check(`f${index}`)),
      { baselineCompared: true, redact: (checks) => checks },
    );
    expect(built.checks).toHaveLength(MAX_RELEASE_CHECKS);
    expect(built.omitted).toBe(3);
  });

  test("strips control and bidi characters and clips package-controlled paths", () => {
    const built = buildReleaseChecks([check(`a‮b\u0000c/${"x".repeat(400)}`)], {
      baselineCompared: false,
      redact: (checks) => checks,
    });
    const [only] = built.checks;
    expect(only.path.startsWith("abc/")).toBe(true);
    expect(only.path.length).toBeLessThanOrEqual(256);
    expect(only.path.endsWith("…")).toBe(true);
    expect(built.baselineCompared).toBe(false);
  });
});

describe("normalizeReleaseChecks", () => {
  test("round-trips a built value", () => {
    const built = buildReleaseChecks([check("coverage/")], {
      baselineCompared: true,
      redact: (checks) => checks,
    });
    expect(normalizeReleaseChecks(JSON.parse(JSON.stringify(built)))).toEqual(built);
  });

  test("drops unknown ids and malformed rows, and rejects other versions", () => {
    expect(
      normalizeReleaseChecks({
        version: 1,
        baselineCompared: "yes",
        omitted: -4,
        checks: [
          { id: "made-up", path: "a", detail: "b" },
          { id: "root-file-removed", path: 7, detail: "b" },
          null,
          { id: "root-file-removed", path: "LICENSE", detail: "gone" },
        ],
      }),
    ).toEqual({
      version: 1,
      baselineCompared: false,
      omitted: 0,
      checks: [{ id: "root-file-removed", path: "LICENSE", detail: "gone" }],
    });
    expect(normalizeReleaseChecks({ version: 2, checks: [] })).toBeNull();
    expect(normalizeReleaseChecks(undefined)).toBeNull();
  });
});
