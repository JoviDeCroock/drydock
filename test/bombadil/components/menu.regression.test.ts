// @vitest-environment jsdom
import { test } from "vitest";
import scenario from "./menu.bombadil.js";

test("menu · disabledMenuIsClosed", async () => {
  await scenario.replay(["toggle", ["setDisabled", true]], { property: "disabledMenuIsClosed" });
});
