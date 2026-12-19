// @vitest-environment jsdom
import { test } from "vitest";
import scenario from "./dialog-guarded.bombadil.js";

test("dialog-guarded · a dialog the page keeps open comes back after the browser closes it", async () => {
  await scenario.replay(["enroll", "browserCloses"], { property: "dialogFollowsPageState" });
});
// preact-bombadil 2b3f4f1690cc35d9 a67a629feb2e1e6c
