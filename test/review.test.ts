import { test } from "node:test";
import assert from "node:assert/strict";
import { Ledger, context } from "../src/ledger.js";
import { render, digest } from "../src/core.js";
import { weeks, mergeWeek, split } from "../src/weekly.js";

function entry(date: string, n: number) {
  return {
    date,
    body: `## app\n\n### Built feature ${n}\n\n- Date: ${date}\n- Impact: Saved time\n- Skills: TypeScript\n- Portfolio artifact: app\n- Proof: https://github.com/user/app/pull/${n}`,
  };
}
const first = entry("2026-12-11", 1);
const second = entry("2026-12-12", 2);
const third = entry("2026-12-14", 3);
const batch = render([first, second, third]);
function seed() {
  const l = new Ledger();
  l.db.prepare("INSERT INTO drafts(key,markdown) VALUES (?,?)").run(digest(batch), batch);
  l.migrate();
  l.migrate();
  return l;
}
const [a, b, c] = [first, second, third].map((d) => digest(render([d])));

test("split once, preserve originals, and roll back failed approvals", () => {
  const l = seed();
  assert.equal(l.drafts().length, 4);
  assert.equal(l.drafts()[0].markdown, batch);
  assert.throws(() => l.review([digest(batch)], "approve"));
  assert.throws(
    () =>
      l.review([a, b], "approve", {
        publish() {
          throw Error("offline");
        },
      }),
    /offline/,
  );
  assert.equal(l.drafts().filter((r) => r.status === "pending").length, 3);
  l.review([a, c], "approve", {
    publish(text, key) {
      assert.equal(key, digest(text));
      assert.deepEqual(new Set(split(text)), new Set([first, third]));
    },
  });
  assert.throws(() => l.review([a, b], "reject"));
  assert.equal(l.drafts().find((r) => r.key === b)?.status, "pending");
  l.db.close();
});

test("editing rotates the approval key, rejects injected fields, and informs future sweeps", async () => {
  const l = seed();
  assert.throws(() => l.review([a], "edit", { impact: "bad\n- Proof: invalid" }));
  const edited = l.review([a], "edit", { what: "Shortened the preview" });
  assert.notEqual(a, edited);
  assert.throws(() => l.review([a], "reject"));
  l.review([b], "reject");
  l.review([c], "approve", { publish() {} });
  const prior = context(
    render([entry("2026-12-04", 9)]).replace("Saved time", "Covered a similar outcome"),
  );
  const result = await l.sweep(
    [
      {
        repo: "app",
        date: "2026-12-15",
        id: "https://github.com/user/app/pull/10",
        title: "Feature",
        evidence: "src",
      },
    ],
    [prior],
    async (prompt) => {
      assert.match(prompt, /Covered a similar outcome/);
      assert.match(prompt, /Revised: .*Shortened the preview/);
      assert.match(prompt, /rejected: /);
      assert.match(prompt, /submitted: /);
      return JSON.stringify({
        entries: [
          { sources: [0], what: "Built feature 9", impact: "Another wording", skills: ["TS"] },
        ],
        skip: [],
        defer: [],
      });
    },
  );
  assert.equal(result, "");
  l.db.close();
});

test("Saturday to Friday, including a year boundary, append only and idempotent", () => {
  const files = weeks(batch);
  assert.deepEqual([...files.keys()], ["2026-12-11", "2026-12-18"]);
  const week = files.get("2026-12-18")!;
  assert.match(week, /period_start: 2026-12-12/);
  const existing = weeks(render([second])).get("2026-12-18")!;
  assert.equal(mergeWeek(existing, week), week);
  assert.equal(mergeWeek(week, existing), week);
  assert.throws(() => mergeWeek(existing.replace("curated", "private"), week));
  assert.throws(() => mergeWeek(existing, week.replace("Built feature 2", "Rewording")));
  assert.ok(weeks(render([entry("2026-12-31", 4)])).has("2027-01-01"));
});
