// @vitest-environment jsdom
import { test } from "vitest";
import scenario from "./dialog.bombadil.js";

test("dialog · oneCloseCallPerOpen", async () => {
  await scenario.replay(["open", "dismiss"], { property: "oneCloseCallPerOpen" });
});
