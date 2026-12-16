import assert from "node:assert/strict";
import { test } from "node:test";
import fc from "fast-check";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ledger } from "../src/ledger.js";
import { curate, digest } from "../src/core.js";

const item = (n: number, repo = "sample") => ({
  repo,
  date: `2026-12-${String(n).padStart(2, "0")}`,
  id: `https://github.com/user/${repo}/pull/${n}`,
  title: "Feature",
  evidence: "src/index.ts +5",
});
const entry = {
  sources: [0],
  what: "Built a preview",
  impact: "Showed the proposed changes before submission",
  skills: ["TypeScript"],
};
const proposal = (sources = [0]) =>
  JSON.stringify({ entries: [{ ...entry, sources }], skip: [], defer: [] });

test("dry run and failure roll back the entire batch, including previously generated repositories", async () => {
  const ledger = new Ledger();
  const items = [item(2), item(1, "other")];
  const text = await ledger.sweep(items, [], async () => proposal(), true);
  assert.match(text, /period_start: 2026-12-01\nperiod_end: 2026-12-02/);
  assert.equal(ledger.drafts().length, 0);
  assert.equal(ledger.seen().size, 0);
  let calls = 0;
  await assert.rejects(
    ledger.sweep(items, [], async () => (++calls === 1 ? proposal() : "invalid")),
  );
  assert.equal(ledger.seen().size, 0);
  ledger.db.close();
});

test("deferred evidence survives restart and joins only new work in the same project", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "shipped-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "ledger.sqlite");
  const first = new Ledger(file);
  await first.sweep([item(1), item(2)], [], async () =>
    JSON.stringify({ entries: [], defer: [0], skip: [1] }),
  );
  first.db.close();
  const next = new Ledger(file);
  const text = await next.sweep([item(3)], [], async () => proposal([0, 1]));
  assert.ok(text.includes(item(1).id) && text.includes(item(3).id) && !text.includes(item(2).id));
  assert.equal(next.drafts()[0].key, digest(text));
  assert.equal(
    await next.sweep([item(3)], [], async () => assert.fail("duplicate model call")),
    "",
  );
  next.db.close();
});

test("only a complete partition of sources is accepted", () => {
  fc.assert(
    fc.property(fc.array(fc.integer({ min: -1, max: 4 }), { maxLength: 6 }), (sources) => {
      const parse = () => curate([item(1), item(2)], proposal(sources));
      if ([...sources].sort().join(",") === "0,1") assert.doesNotThrow(parse);
      else assert.throws(parse);
    }),
  );
});

test("reject injected links, multiline Markdown and unrelated proof", () => {
  for (const what of [
    "Changed\n## injected",
    "[secret](url)",
    "http://invalid",
    "ABC-123",
    "email@example.org",
  ]) {
    assert.throws(() =>
      curate([item(1)], JSON.stringify({ entries: [{ ...entry, what }], skip: [], defer: [] })),
    );
  }
  assert.throws(() => curate([{ ...item(1), repo: "different" }], proposal()));
});
