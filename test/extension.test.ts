import { test } from "node:test";
import assert from "node:assert/strict";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { review, unpack } from "../src/extension.js";

const draft = (key: string) => ({
  key,
  markdown: `## demo\n\n### Built ${key}\n\n- Date: 2026-12-01\n- Impact: Saved time\n- Proof: https://github.com/user/demo/pull/42 file:///tmp/a https://github.com.evil.dev`,
});

async function simulate(inputs: string[], confirmed: boolean) {
  const actions: string[][] = [];
  const ui = {
    async custom(factory: Parameters<ExtensionCommandContext["ui"]["custom"]>[0]) {
      let result: unknown;
      const component = await factory(
        { terminal: { rows: 30 }, requestRender() {} } as never,
        { fg: (_: string, s: string) => s, bold: (s: string) => s } as never,
        { matches: (data: string, name: string) => data === name } as never,
        (action) => {
          result = action;
        },
      );
      while (!result) {
        assert.ok(component.render(48).every((line) => visibleWidth(line) <= 48));
        const key = inputs.shift();
        assert.ok(key);
        component.handleInput!(key);
      }
      return result;
    },
    confirm: async () => confirmed,
    notify() {},
    setStatus() {},
    select: async () => "Headline",
    editor: async () => "New headline",
  };
  await review({ ui } as unknown as ExtensionCommandContext, async (...args) => {
    if (args[0] === "queue")
      return JSON.stringify({ seen: 5, drafts: [draft("one"), draft("two"), draft("three")] });
    actions.push(args);
    return "ok";
  });
  return actions;
}

test("marks select only the requested keys and publishing requires confirmation", async () => {
  assert.deepEqual(
    await simulate([" ", "tui.select.down", " ", "tui.select.down", "a", "q"], true),
    [["approve", "one,two"]],
  );
  assert.deepEqual(await simulate(["a", "r", "s", "q"], false), []);
});
test("editor uses highlighted draft and proof accepts only GitHub PR or commit URLs", async () => {
  assert.deepEqual(await simulate(["tui.select.down", "e", "q"], true), [
    ["edit", "two", "--what=New headline"],
  ]);
  assert.deepEqual(unpack(draft("one")).proof, ["https://github.com/user/demo/pull/42"]);
});
