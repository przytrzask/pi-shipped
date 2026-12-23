import childProcess from "node:child_process";
import { lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { mergeWeek, weeks } from "./weekly.js";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const repo = "github.com/przytrzask/portfolio";
const remote =
  /^(?:(?:https:\/\/|ssh:\/\/git@)github\.com\/|git@github\.com:)przytrzask\/portfolio(?:\.git)?$/;

function run(cwd: string, command: string, ...args: string[]) {
  try {
    return childProcess.execFileSync(command, args, {
      cwd,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: "pipe",
    });
  } catch (error) {
    if (command === "pnpm" && error instanceof Error && "stdout" in error && error.stdout) {
      throw new Error(`${error.message}\n${String(error.stdout).slice(-4000)}`, { cause: error });
    }
    throw error;
  }
}

export function artifactResolver(portfolio: string) {
  const record: { artifacts: { name: string }[] } = JSON.parse(
    readFileSync(join(portfolio, "portfolio.json"), "utf8"),
  );
  const names = new Set(record.artifacts.map((a) => a.name));
  return (markdown: string) =>
    markdown.replace(/^- Portfolio artifact: (.+)$/gm, (line, name: string) =>
      names.has(name) ? line : "- Portfolio artifact: new",
    );
}

export function publish(portfolio: string, markdown: string, key: string): void {
  if (!/^[a-f0-9]{16}$/i.test(key)) throw new Error("Invalid publishing key");
  const header = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(markdown)?.[1];
  const date = /^period_end: (\d{4}-\d{2}-\d{2})$/m.exec(header ?? "")?.[1];
  if (
    !date ||
    !Number.isFinite(Date.parse(date)) ||
    !new Date(date).toISOString().startsWith(date)
  ) {
    throw new Error("Invalid period_end");
  }
  const branch = `pi-shipped/${key}`;
  const subject = `pi-shipped: add entry for ${date}`;
  const git = (...args: string[]) => run(portfolio, "git", ...args).trim();
  for (const flags of [[], ["--push"]]) {
    if (!remote.test(git("remote", "get-url", ...flags, "--all", "origin"))) {
      throw new Error(`Expected origin to be ${repo}`);
    }
  }
  git("fetch", "origin", "refs/heads/main:refs/remotes/origin/main");
  const dir = mkdtempSync(join(tmpdir(), "pi-shipped-"));
  let attached = false;
  try {
    git("worktree", "add", "--detach", dir, "origin/main");
    attached = true;
    const additions = weeks(artifactResolver(dir)(markdown));
    const files = new Map<string, string>();
    for (const [end, addition] of additions) {
      const file = `brag/entries/${end}.md`;
      const path = join(dir, file);
      if (realpathSync(dirname(path)) !== join(realpathSync(dir), dirname(file)))
        throw Error("Unsafe entry directory");
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat && !stat.isFile()) throw Error("Unsafe entry file");
      const existing = stat ? readFileSync(path, "utf8") : undefined;
      const next = existing === undefined ? addition : mergeWeek(existing, addition);
      if (next !== existing) files.set(file, next);
    }
    const names = [...files.keys()].sort();
    if (!names.length) return;
    const pr = (...args: string[]) =>
      run(dir, "gh", "pr", ...args, "--repo", repo, "--head", branch, "--base", "main");
    const state = pr(
      "list",
      "--state",
      "all",
      "--json",
      "state",
      "--jq",
      ".[0].state // empty",
    ).trim();
    if (state === "CLOSED") throw new Error(`PR for ${branch} was closed`);
    if (state === "MERGED") return;
    const head = git("ls-remote", "--heads", "origin", `refs/heads/${branch}`).split("\t")[0];
    if (head) {
      git("fetch", "origin", `refs/heads/${branch}`);
      if (
        git("diff", "--name-only", `origin/main...${head}`) !== names.join("\n") ||
        names.some((file) => run(dir, "git", "show", `${head}:${file}`) !== files.get(file))
      ) {
        throw new Error(`Unexpected contents on ${branch}`);
      }
      if (state === "OPEN") return;
    } else {
      if (state) throw new Error(`Missing branch for ${state} PR`);
      for (const [file, text] of files) writeFileSync(join(dir, file), text);
      run(dir, "pnpm", "install", "--frozen-lockfile");
      run(dir, "pnpm", "check");
      run(dir, "pnpm", "test");
      run(dir, "git", "add", "--", ...names);
      run(dir, "git", "commit", "-m", subject, "--", ...names);
      run(dir, "git", "push", "origin", `HEAD:refs/heads/${branch}`);
    }
    pr("create", "--title", subject, "--body", `Update ${names.join(", ")}.`);
  } finally {
    if (attached) git("worktree", "remove", "--force", dir);
    else rmSync(dir, { recursive: true, force: true });
  }
}
