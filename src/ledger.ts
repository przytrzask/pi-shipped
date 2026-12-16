import { DatabaseSync } from "node:sqlite";
import { clean, curate, digest, prompt, render, type Activity } from "./core.js";
import { split } from "./weekly.js";

export function context(markdown: string) {
  return markdown
    .split(/\r?\n/)
    .filter((line) => /^(?:#{2,3} |- (?:Impact|Skills|Date): )/.test(line))
    .join("\n");
}

export class Ledger {
  readonly db: DatabaseSync;
  constructor(path = ":memory:") {
    this.db = new DatabaseSync(path);
    this.db.exec(`CREATE TABLE IF NOT EXISTS activity(id TEXT PRIMARY KEY, item TEXT);
 CREATE TABLE IF NOT EXISTS drafts(key TEXT PRIMARY KEY, markdown TEXT NOT NULL, status TEXT DEFAULT 'pending', created TEXT DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE IF NOT EXISTS feedback(example TEXT NOT NULL);`);
  }
  migrate() {
    this.transaction(() => {
      for (const row of this.drafts()) {
        if (row.status !== "pending") continue;
        const entries = split(String(row.markdown));
        if (entries.length < 2) continue;
        for (const entry of entries) this.save(render([entry]));
        this.db.prepare("UPDATE drafts SET status='split' WHERE key=?").run(row.key);
      }
    });
  }
  private save(markdown: string) {
    this.db
      .prepare("INSERT OR IGNORE INTO drafts(key,markdown) VALUES (?,?)")
      .run(digest(markdown), markdown);
  }
  private transaction<T>(fn: () => T) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  seen() {
    return new Set(
      this.db
        .prepare("SELECT id FROM activity")
        .all()
        .map((row) => String(row.id)),
    );
  }
  drafts() {
    return this.db.prepare("SELECT * FROM drafts ORDER BY created,rowid").all();
  }
  review(
    keys: string[],
    action: "approve" | "reject" | "edit",
    options: {
      publish?: (markdown: string, key: string) => void;
      what?: string;
      impact?: string;
    } = {},
  ) {
    return this.transaction(() => {
      if (!keys.length || new Set(keys).size !== keys.length)
        throw Error("Select unique draft keys");
      const selected = keys.sort().map((key) => {
        const row = this.db
          .prepare("SELECT markdown FROM drafts WHERE key=? AND status='pending'")
          .get(key);
        if (!row || digest(String(row.markdown)) !== key)
          throw Error(`Not a pending draft: ${key}`);
        return String(row.markdown);
      });
      let markdown = render(selected.flatMap(split));
      if (action === "edit") {
        if (keys.length !== 1 || (!options.what && !options.impact))
          throw Error("Edit one draft with --what or --impact");
        if (options.what !== undefined)
          markdown = markdown.replace(/^### .+$/m, () => `### ${clean(options.what!, 115)}`);
        if (options.impact !== undefined)
          markdown = markdown.replace(
            /^- Impact: .+$/m,
            () => `- Impact: ${clean(options.impact!, 260)}`,
          );
        if (markdown === selected[0]) throw Error("No changes");
        const existing = this.db
          .prepare("SELECT status FROM drafts WHERE key=?")
          .get(digest(markdown));
        if (existing?.status === "edited")
          this.db.prepare("UPDATE drafts SET status='pending' WHERE key=?").run(digest(markdown));
        else if (existing) throw Error("Draft already exists");
        else this.save(markdown);
      }
      const key = digest(markdown);
      if (action === "approve") {
        if (!options.publish) throw Error("Missing publisher");
        options.publish(markdown, key);
      }
      for (const [i, old] of selected.entries()) {
        const status = { approve: "submitted", reject: "rejected", edit: "edited" }[action];
        this.db.prepare("UPDATE drafts SET status=? WHERE key=?").run(status, keys[i]);
        this.db
          .prepare("INSERT INTO feedback VALUES (?)")
          .run(
            `${status}: ${context(old)}${action === "edit" ? `\nRevised: ${context(markdown)}` : ""}`,
          );
      }
      return key;
    });
  }
  async sweep(
    fresh: Activity[],
    prior: string[],
    generate: (content: string, validate: (text: string) => void) => Promise<string>,
    dry = false,
  ) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const seen = this.seen();
      const incoming = fresh.filter((a) => !seen.has(a.id));
      const repos = new Set(incoming.map((a) => a.repo));
      const pending = this.db
        .prepare("SELECT item FROM activity WHERE item IS NOT NULL")
        .all()
        .map((row) => JSON.parse(String(row.item)) as Activity)
        .filter((a) => repos.has(a.repo));
      const result = [];
      const previous = this.drafts()
        .filter((d) => d.status === "pending" || d.status === "submitted")
        .map((d) => context(String(d.markdown)));
      const feedback = this.db
        .prepare("SELECT example FROM feedback ORDER BY rowid DESC LIMIT 20")
        .all()
        .map((row) => String(row.example));
      for (const repo of repos) {
        const items = [...pending, ...incoming]
          .filter((a) => a.repo === repo)
          .sort((a, b) => a.id.localeCompare(b.id));
        const history = [...new Set([...prior, ...previous])].filter((s) =>
          s.split("\n").includes(`## ${repo}`),
        );
        const content = prompt(items, history, feedback);
        if (content.length > 180000) throw Error(`Too much evidence for ${repo}; try fewer days`);
        const draft = curate(items, await generate(content, (response) => curate(items, response)));
        const save = this.db.prepare("INSERT OR REPLACE INTO activity VALUES (?,?)");
        for (const a of items) save.run(a.id, draft.seen.includes(a.id) ? null : JSON.stringify(a));
        for (const entry of draft.drafts) {
          const headline = entry.body.split("\n")[2];
          if (history.some((s) => s.split("\n").includes(headline))) continue;
          history.push(context(entry.body));
          this.save(render([entry]));
          result.push(entry);
        }
      }
      this.db.exec(dry ? "ROLLBACK" : "COMMIT");
      return render(result);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
