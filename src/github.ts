import childProcess from "node:child_process";
import type { Activity } from "./core.js";

type User = { login: string };
type Repo = {
  name: string;
  owner: User;
  private: boolean;
  visibility: string;
  fork: boolean;
  pushed_at: string | null;
  default_branch: string;
};
type Pull = {
  number: number;
  user: User | null;
  title: string;
  body: string | null;
  updated_at: string;
  merged_at: string | null;
  merge_commit_sha: string;
  head: { ref: string };
};
type Commit = {
  sha: string;
  author: User | null;
  commit: { message: string; committer: { date: string } };
};
type Contribution = {
  html_url: string;
  title: string;
  body: string | null;
  pull_request: { merged_at: string };
};
type File = { filename: string; additions: number; deletions: number };

async function get<T>(path: string): Promise<T> {
  const stdout = await new Promise<string>((resolve, reject) => {
    childProcess.execFile(
      "gh",
      ["api", "--hostname", "github.com", path],
      { maxBuffer: 16 * 1024 * 1024 },
      (error, output) => (error ? reject(error) : resolve(output)),
    );
  });
  return JSON.parse(stdout);
}

async function* list<T>(path: string) {
  for (let page = 1; ; page++) {
    const items = await get<T[]>(
      `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`,
    );
    yield* items;
    if (items.length < 100) return;
  }
}

function evidence(text: string, files: File[]) {
  return [
    text.slice(0, 1000),
    ...files.slice(0, 20).map((f) => `${f.filename.slice(0, 150)} +${f.additions} -${f.deletions}`),
  ]
    .join("\n")
    .trim()
    .slice(0, 3000);
}

export async function discover(
  since: string,
  seen: ReadonlySet<string>,
  only?: string,
): Promise<Activity[]> {
  const start = new Date(since).toISOString();
  const cutoff = Date.parse(start);
  const { login } = await get<User>("user");
  if (!login) throw new Error("Missing GitHub login");
  const result: Activity[] = [];
  for await (const r of list<Repo>(`users/${login}/repos?type=owner&sort=pushed&direction=desc`)) {
    const repo = r.name;
    if (
      r.owner.login !== login ||
      r.private !== false ||
      r.visibility !== "public" ||
      r.fork !== false ||
      (only !== undefined && repo !== only)
    )
      continue;
    if (!r.pushed_at || Date.parse(r.pushed_at) < cutoff) continue;
    const api = `repos/${login}/${repo}`;
    const url = `https://github.com/${login}/${repo}`;
    const generated = (text: string) => repo === "portfolio" && /^pi-shipped[:/]/i.test(text);
    const covered = new Set<string>();
    for await (const p of list<Pull>(`${api}/pulls?state=closed&sort=updated&direction=desc`)) {
      if (Date.parse(p.updated_at) < cutoff) break;
      if (!p.merged_at || p.user?.login !== login) continue;
      covered.add(p.merge_commit_sha);
      const id = `${url}/pull/${p.number}`;
      if (
        seen.has(id) ||
        Date.parse(p.merged_at) < cutoff ||
        generated(p.title) ||
        generated(p.head.ref)
      )
        continue;
      const files = await get<File[]>(`${api}/pulls/${p.number}/files?per_page=20`);
      result.push({
        id,
        repo,
        date: p.merged_at.slice(0, 10),
        title: p.title.slice(0, 200),
        evidence: evidence(p.body ?? "", files),
      });
    }
    const query = new URLSearchParams({ sha: r.default_branch, since: start });
    for await (const c of list<Commit>(`${api}/commits?${query}`)) {
      const id = `${url}/commit/${c.sha}`;
      const { message, committer } = c.commit;
      if (seen.has(id) || covered.has(c.sha) || c.author?.login !== login || generated(message))
        continue;
      const pulls = await get<Pull[]>(`${api}/commits/${c.sha}/pulls?per_page=100`);
      if (pulls.some((p) => p.merged_at && p.user?.login === login)) continue;
      const { files } = await get<{ files: File[] }>(`${api}/commits/${c.sha}`);
      result.push({
        id,
        repo,
        date: committer.date.slice(0, 10),
        title: message.split("\n", 1)[0].slice(0, 200),
        evidence: evidence(message, files),
      });
    }
  }
  const q = `is:pr is:merged is:public author:${login} -user:${login} merged:>=${start}`;
  const search = new URLSearchParams({ q, per_page: "100" });
  const found = await get<{
    total_count: number;
    incomplete_results: boolean;
    items: Contribution[];
  }>(`search/issues?${search}`);
  if (found.incomplete_results || found.total_count > found.items.length)
    throw new Error("Incomplete contribution search; retry or use fewer days");
  for (const p of found.items) {
    const [owner, repo, , number] = new URL(p.html_url).pathname.slice(1).split("/");
    if (seen.has(p.html_url) || (only !== undefined && repo !== only)) continue;
    const files = await get<File[]>(`repos/${owner}/${repo}/pulls/${number}/files?per_page=20`);
    result.push({
      id: p.html_url,
      repo,
      date: p.pull_request.merged_at.slice(0, 10),
      title: p.title.slice(0, 200),
      evidence: evidence(p.body ?? "", files),
    });
  }
  return result;
}
