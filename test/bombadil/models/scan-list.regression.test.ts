// @vitest-environment node
import { test } from "vitest";
import scenario from "./scan-list.bombadil.js";

test("scan-list · a failed refresh after an organization switch drops the previous organization's rows", async () => {
  await scenario.replay(
    [
      ["respond", "GET /scans"],
      ["switchOrg", "org-b"],
      ["fail", "GET /scans"],
    ],
    { property: "rowsBelongToActiveOrgOnceSettled" },
  );
});

test("scan-list · a failed refresh after a filter change drops the previous filter's rows", async () => {
  await scenario.replay(
    [
      ["respond", "GET /scans"],
      ["filter", "decided"],
      ["fail", "GET /scans"],
    ],
    { property: "rowsMatchFilterOnceSettled" },
  );
});

test("scan-list · a filter change during the first load supersedes it", async () => {
  await scenario.replay(
    [
      ["navigateFilter", "decided"],
      ["respond", "GET /scans"],
      // The superseding read for the new filter, then the one-row probe its
      // empty page starts: the check needs a settled list.
      ["respond", "GET /scans"],
      ["respond", "GET /scans"],
    ],
    { property: "rowsMatchFilterOnceSettled" },
  );
});
