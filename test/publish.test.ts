import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { digest } from "../src/core.js";
import { publish } from "../src/publish.js";

const markdown =
  "---\ntype: brag-entry\nperiod_start: 2026-12-05\nperiod_end: 2026-12-11\nstatus: curated\n---\n\n## Project\n\n### Built a thing\n\n- Date: 2026-12-11\n";
const file = "brag/entries/2026-12-11.md";
const key = digest(markdown);
const send = () => publish("/portfolio", markdown, key);

function mockCommands(
  t: TestContext,
  options: {
    existing?: string;
    expected?: string;
    branch?: string;
    state?: string;
    fail?: string;
    pushUrl?: string;
  } = {},
) {
  const commands: string[] = [];
  t.mock.method(
    childProcess,
    "execFileSync",
    (program: string, args: string[], { cwd }: { cwd: string }) => {
      const cmd = [program, ...args].join(" ");
      commands.push(cmd);
      if (cmd === options.fail)
        throw Object.assign(new Error("failed"), { stdout: "AssertionError: unknown artifact" });
      if (cmd.includes("--push") && options.pushUrl) return options.pushUrl;
      if (cmd.startsWith("git remote")) return "https://github.com/przytrzask/portfolio.git\n";
      if (cmd.startsWith("git worktree add")) {
        const dir = args[3]!;
        t.after(() => rmSync(dir, { recursive: true, force: true }));
        mkdirSync(join(dir, "brag/entries"), { recursive: true });
        writeFileSync(
          join(dir, "portfolio.json"),
          JSON.stringify({ artifacts: [{ name: "tape-deck" }] }),
        );
        if (options.existing) writeFileSync(join(dir, file), options.existing);
      }
      if (cmd.startsWith("git commit")) {
        assert.notEqual(cwd, "/portfolio");
        assert.equal(readFileSync(join(cwd, file), "utf8"), options.expected ?? markdown);
      }
      if (cmd.startsWith("gh pr list")) return options.state ?? "";
      if (cmd.startsWith("git ls-remote") && options.branch)
        return `abc\trefs/heads/pi-shipped/${key}`;
      if (cmd.startsWith("git diff")) return file;
      if (cmd.startsWith("git show")) return options.branch;
      return "";
    },
  );
  return commands;
}

test("publishes the dated file from a detached worktree after checks", (t) => {
  const calls = mockCommands(t);
  send();
  assert.deepEqual(
    calls.filter((c) => /^(pnpm|git (add|commit|push))/.test(c)),
    [
      "pnpm install --frozen-lockfile",
      "pnpm check",
      "pnpm test",
      `git add -- ${file}`,
      `git commit -m pi-shipped: add entry for 2026-12-11 -- ${file}`,
      `git push origin HEAD:refs/heads/pi-shipped/${key}`,
    ],
  );
  assert.match(calls.at(-2)!, /^gh pr create --title pi-shipped:/);
  assert.match(calls.at(-1)!, /^git worktree remove/);
});

test("resolves saved repo names against the publishing worktree without changing the displayed project", (t) => {
  const input =
    markdown.replace("## Project", "## pi-shipped") +
    "- Portfolio artifact: pi-shipped\n\n## tape-deck\n\n### Added playback\n\n- Date: 2026-12-11\n- Portfolio artifact: tape-deck\n";
  mockCommands(t, { expected: input.replace("artifact: pi-shipped", "artifact: new") });
  publish("/portfolio", input, digest(input));
});

test("includes the underlying test assertion in publish errors", (t) => {
  mockCommands(t, { fail: "pnpm test" });
  assert.throws(send, /AssertionError: unknown artifact/);
});

test("cleans up without pushing on checks failure", (t) => {
  const calls = mockCommands(t, { fail: "pnpm check" });
  assert.throws(send, /failed/);
  assert.match(calls.at(-1)!, /^git worktree remove/);
  assert.ok(!calls.some((c) => c.startsWith("git push")));
});

test("existing identical entries are a no-op, conflicting entries fail", (t) => {
  const calls = mockCommands(t, { existing: markdown });
  send();
  assert.throws(() => publish("/portfolio", markdown + "extra", key), /Conflicting/);
  assert.ok(!calls.some((c) => /^(gh|pnpm|git push)/.test(c)));
});

for (const state of ["", "OPEN"]) {
  test(`retry after ${state ? "PR creation" : "push"} never pushes twice`, (t) => {
    const calls = mockCommands(t, { branch: markdown, state });
    send();
    assert.ok(!calls.some((c) => c.startsWith("git push")));
    assert.equal(
      calls.some((c) => c.startsWith("gh pr create")),
      !state,
    );
  });
}

test("rejects a different push destination before fetching", (t) => {
  const calls = mockCommands(t, { pushUrl: "git@github.com:someone/portfolio.git" });
  assert.throws(send, /Expected origin/);
  assert.ok(calls.every((c) => c.startsWith("git remote")));
});

test("rejects invalid dates and keys before invoking git", () => {
  assert.throws(() => publish("", markdown.replace("12-11", "02-30"), key), /period_end/);
  assert.throws(() => publish("", markdown, "../branch"), /key/);
});
