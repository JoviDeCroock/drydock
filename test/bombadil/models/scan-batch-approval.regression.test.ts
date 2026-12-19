// @vitest-environment node
import { test } from "vitest";
import scenario from "./scan-batch-approval.bombadil.js";

test("scan-batch-approval · neverOffersApprovedReviews", async () => {
  await scenario.replay(
    [
      ["switchOrg", "org-b"],
      "refresh",
      ["respond", "list:org-b"],
      "refresh",
      ["approve", ["b1", "b2"]],
      ["switchOrg", "org-a"],
      ["respond", "approve:org-b"],
      ["switchOrg", "org-b"],
      ["respond", "list:org-b"],
    ],
    { property: "neverOffersApprovedReviews" },
  );
});
