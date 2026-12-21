// @vitest-environment node
import { test } from "vitest";
import scenario from "./api-keys.bombadil.js";

test("api-keys · a revoke that finishes after switching organizations away and back stays revoked", async () => {
  await scenario.replay(
    [
      ["respond", "GET /api-keys"],
      ["revoke", "a-k1"],
      ["switchOrg", "org-b"],
      ["switchOrg", "org-a"],
      ["respond", "DELETE /api-keys/:id"],
      ["respond", "GET /api-keys"],
      ["respond", "GET /api-keys"],
    ],
    { property: "noRevokedKeysOnceSettled" },
  );
});
