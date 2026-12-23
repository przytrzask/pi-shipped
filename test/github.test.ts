import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { test, type TestContext } from "node:test";
import { discover } from "../src/github.js";

const user = { login: "me" };
const date = "2026-04-04T12:00:00Z";
const repo = {
  name: "portfolio",
  owner: user,
  private: false,
  visibility: "public",
  fork: false,
  default_branch: "trunk",
  pushed_at: date,
};
const pull = {
  user,
  number: 1,
  title: "Update docs",
  head: { ref: "docs" },
  updated_at: date,
  merged_at: date,
  merge_commit_sha: "merge",
};
const commit = (sha: string) => ({
  sha,
  author: user,
  commit: { message: sha, committer: { date } },
});
const file = { filename: "README.md", additions: 2, deletions: 1, patch: "not evidence" };
const url = "https://github.com/me/portfolio";

const contribution = (repo: string, number: number) => ({
  html_url: `https://github.com/them/${repo}/pull/${number}`,
  title: "Add a menu item",
  body: null,
  pull_request: { merged_at: date },
});
const found = (...items: ReturnType<typeof contribution>[]) => ({
  total_count: items.length,
  incomplete_results: false,
  items,
});

function mockGitHub(t: TestContext, responses: Record<string, unknown>) {
  const path = process.env.PATH;
  process.env.PATH = "";
  t.after(() => {
    process.env.PATH = path;
  });
  t.mock.method(
    childProcess,
    "execFile",
    (
      command: string,
      args: string[],
      _: unknown,
      done: (error: Error | null, output?: string) => void,
    ) => {
      assert.deepEqual([command, ...args.slice(0, 3)], ["gh", "api", "--hostname", "github.com"]);
      const { pathname, searchParams } = new URL(args[3], "https://api.github.com/");
      const key = pathname.replace(/^\/repos\/me\/portfolio\/|^\//, "");
      if (key === "commits") {
        assert.equal(searchParams.get("sha"), "trunk");
        assert.equal(searchParams.has("author"), false);
        assert.equal(searchParams.get("since"), "2026-04-01T00:00:00.000Z");
      }
      if (key === "search/issues")
        assert.equal(
          searchParams.get("q"),
          "is:pr is:merged is:public author:me -user:me merged:>=2026-04-01T00:00:00.000Z",
        );
      if (key === "user") return done(null, JSON.stringify(user));
      assert.ok(Object.hasOwn(responses, key), `unexpected request: ${args[3]}`);
      const value = responses[key];
      if (value instanceof Error) return done(value);
      done(null, JSON.stringify(value));
    },
  );
}

test("collects only public owned nonfork work, skipping seen, generated and PR-covered commits before details", async (t) => {
  mockGitHub(t, {
    "users/me/repos": [
      repo,
      { ...repo, name: "fork", fork: true },
      { ...repo, name: "private", visibility: "private" },
      { ...repo, name: "unknown", visibility: undefined },
      { ...repo, name: "other", owner: { login: "them" } },
    ],
    pulls: [
      pull,
      { ...pull, number: 2, merge_commit_sha: "seen-merge" },
      { ...pull, number: 3, head: { ref: "pi-shipped/key" } },
      { ...pull, merged_at: null, number: 4 },
      { ...pull, number: 5, user: null },
    ],
    "pulls/1/files": [file],
    commits: [
      ...["direct", "merge", "seen-merge", "seen", "part", "pi-shipped: add entry"].map(commit),
      { ...commit("other"), author: { login: "them" } },
      { ...commit("unknown"), author: null },
    ],
    "commits/part/pulls": [pull],
    "commits/direct/pulls": [],
    "commits/direct": { files: Array(200).fill(file) },
    "search/issues": found(),
  });
  const items = await discover("2026-04-01", new Set([`${url}/pull/2`, `${url}/commit/seen`]));
  assert.deepEqual(
    items.map(({ id, title }) => [id, title]),
    [
      [`${url}/pull/1`, "Update docs"],
      [`${url}/commit/direct`, "direct"],
    ],
  );
  for (const item of items) {
    assert.equal(item.repo, "portfolio");
    assert.equal(item.date, "2026-04-04");
    assert.match(item.evidence, /README.md \+2 -1/);
    assert.doesNotMatch(item.evidence, /not evidence/);
    assert.ok(item.evidence.length <= 3000);
  }
});

test("limits requests to the selected short name and propagates API failures", async (t) => {
  mockGitHub(t, {
    "users/me/repos": [{ ...repo, name: "skip" }, repo],
    pulls: [pull],
    "pulls/1/files": [file],
    commits: new Error("403"),
  });
  await assert.rejects(discover("2026-04-01", new Set(), "portfolio"), /403/);
});

test("collects merged pull requests to other people's public repos, skipping seen and unselected ones", async (t) => {
  mockGitHub(t, {
    "users/me/repos": [],
    "search/issues": found(
      contribution("bark", 71),
      contribution("bark", 72),
      contribution("other", 1),
    ),
    "repos/them/bark/pulls/71/files": [file],
  });
  const seen = new Set(["https://github.com/them/bark/pull/72"]);
  assert.deepEqual(await discover("2026-04-01", seen, "bark"), [
    {
      id: "https://github.com/them/bark/pull/71",
      repo: "bark",
      date: "2026-04-04",
      title: "Add a menu item",
      evidence: "README.md +2 -1",
    },
  ]);
});

test("rejects a truncated or incomplete contribution search", async (t) => {
  for (const partial of [{ total_count: 101 }, { incomplete_results: true }]) {
    mockGitHub(t, { "users/me/repos": [], "search/issues": { ...found(), ...partial } });
    await assert.rejects(discover("2026-04-01", new Set()), /Incomplete contribution search/);
    t.mock.restoreAll();
  }
});
