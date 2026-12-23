import { parseArgs } from "node:util";
import { homedir } from "node:os";
import { rmSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { answer } from "./agent.js";
import { digest } from "./core.js";
import { discover } from "./github.js";
import { Ledger, context } from "./ledger.js";
import { artifactResolver, publish } from "./publish.js";

const usage = `pnpm shipped sweep [--days 7] [--repo portfolio] [--dry-run | --discover-only]
pnpm shipped pending | history | approve <key[,key...]> | reject <key[,key...]>
pnpm shipped edit <key> --what "..." --impact "..."`;
async function main() {
  const {
    positionals: [cmd, key, ...extra],
    values,
  } = parseArgs({
    allowPositionals: true,
    options: {
      days: { type: "string", default: "7" },
      repo: { type: "string" },
      what: { type: "string" },
      impact: { type: "string" },
      "dry-run": { type: "boolean" },
      "discover-only": { type: "boolean" },
    },
  });
  if (!cmd) {
    console.log(usage);
    return;
  }
  const state = resolve(process.env.SHIPPED_STATE || join(homedir(), ".local/state/pi-shipped"));
  const portfolio = resolve(
    process.env.SHIPPED_PORTFOLIO || fileURLToPath(new URL("../../../portfolio", import.meta.url)),
  );
  const path = join(state, "ledger.sqlite");
  const dry = values["dry-run"] || values["discover-only"];
  if (
    (cmd !== "edit" && (values.what !== undefined || values.impact !== undefined)) ||
    extra.length ||
    (cmd !== "sweep" && (dry || values.repo)) ||
    (cmd === "sweep" && key)
  )
    throw Error(usage);
  if (!dry) mkdirSync(state, { recursive: true, mode: 0o700 });
  const ledger = new Ledger(dry && !existsSync(path) ? undefined : path);
  try {
    if (!dry) ledger.migrate();
    const preview = cmd === "queue" || cmd === "pending" ? artifactResolver(portfolio) : String;
    if (cmd === "queue") {
      const drafts = ledger
        .drafts()
        .filter((row) => row.status === "pending")
        .map(({ key, markdown }) => ({ key, markdown: preview(String(markdown)) }));
      console.log(JSON.stringify({ seen: ledger.seen().size, drafts }));
      return;
    }
    if (cmd === "pending" || cmd === "history") {
      for (const row of ledger.drafts()) {
        if (cmd === "history") console.log(row.created, row.status, row.key);
        else if (row.status === "pending")
          console.log(row.key, "\n" + preview(String(row.markdown)));
      }
      return;
    }
    if (cmd === "approve" || cmd === "reject" || cmd === "edit") {
      if (!key) throw Error(usage);
      const id = ledger.review(key.split(","), cmd, {
        what: values.what,
        impact: values.impact,
        publish: (text, key) => publish(portfolio, text, key),
      });
      console.log(
        cmd === "approve"
          ? `Submitted pi-shipped/${id}`
          : cmd === "reject"
            ? "Rejected selection"
            : `Updated pending draft: ${id}`,
      );
      return;
    }
    const days = Number(values.days);
    if (cmd !== "sweep" || !Number.isInteger(days) || days < 1 || days > 90) throw Error(usage);
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const items = await discover(since, ledger.seen(), values.repo);
    console.log(`${items.length} new activities since ${since}`);
    if (values["discover-only"]) {
      for (const a of items) console.log(a.date, a.id);
      return;
    }
    if (!items.length) return;
    const directory = join(portfolio, "brag/entries");
    const prior = readdirSync(directory)
      .filter((f) => f.endsWith(".md"))
      .flatMap((f) => {
        const s = readFileSync(join(directory, f), "utf8");
        return /^status: curated$/m.test(s) ? [context(s)] : [];
      });
    const text = await ledger.sweep(
      items,
      prior,
      async (content, validate) => {
        if (dry) return answer(content);
        const file = join(state, `${digest(content)}.sqlite`);
        try {
          const response = await answer(content, file);
          try {
            validate(response);
          } catch (error) {
            rmSync(file, { force: true });
            throw error;
          }
          return response;
        } catch (error) {
          if (error instanceof Error && error.message.startsWith("Pi Durable:"))
            rmSync(file, { force: true });
          throw error;
        }
      },
      dry,
    );
    console.log(text ? artifactResolver(portfolio)(text) : "No draft. Nothing ready to ship.");
    if (text && !dry) console.log("Review individual drafts with pnpm shipped pending.");
  } finally {
    ledger.db.close();
  }
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Sweep failed");
  process.exitCode = 1;
});
