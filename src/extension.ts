import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { dirname, join } from "node:path";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { matchesKey, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

const exec = promisify(execFile);
type Queue = { seen: number; drafts: { key: string; markdown: string }[] };
type Action = "a" | "r" | "e" | "p" | "s" | "q";
type Runner = (...args: string[]) => Promise<string>;

export function unpack({ key, markdown }: Queue["drafts"][number]) {
  const lines = markdown.split("\n");
  const value = (prefix: string) =>
    lines.find((line) => line.startsWith(prefix))?.slice(prefix.length) ?? "";
  return {
    key,
    markdown,
    repo: value("## "),
    what: value("### "),
    impact: value("- Impact: "),
    date: value("- Date: "),
    skills: value("- Skills: "),
    proof: value("- Proof: ")
      .split(" ")
      .filter((url) =>
        /^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/(pull\/[1-9]\d*|commit\/[a-f0-9]{40})$/.test(url),
      ),
  };
}

export async function review(ctx: ExtensionCommandContext, run: Runner) {
  let cursor = 0;
  const marks = new Set<string>();
  let queue: Queue = JSON.parse(await run("queue"));
  while (true) {
    const drafts = queue.drafts.map(unpack).sort((a, b) => b.date.localeCompare(a.date));
    cursor = Math.max(0, Math.min(cursor, drafts.length - 1));
    const action = await ctx.ui.custom<Action>(
      (tui, theme, kb, done) => ({
        invalidate() {},
        render(width) {
          const active = drafts[cursor];
          const count = Math.max(1, Math.min(9, tui.terminal.rows - 15));
          const start = Math.max(
            0,
            Math.min(cursor - Math.floor(count / 2), drafts.length - count),
          );
          const lines = [
            theme.fg(
              "accent",
              theme.bold(
                ` SHIPPED  ·  ${drafts.length} pending  ·  ${queue.seen} activities  ·  ${marks.size} marked`,
              ),
            ),
            "",
          ];
          if (active) {
            drafts.slice(start, start + count).forEach((item, i) => {
              const selected = start + i === cursor;
              const label = `${selected ? "▸" : " "} ${marks.has(item.key) ? "[✓]" : "[ ]"} ${item.date.slice(5)}  ${item.repo.padEnd(16)} ${item.what}`;
              lines.push(
                theme.fg(selected ? "accent" : "muted", selected ? theme.bold(label) : label),
              );
            });
            const wrap = (s: string) => wrapTextWithAnsi(s, Math.max(1, width - 2));
            lines.push(
              "",
              ...wrap(active.what).map((s) => theme.bold(s)),
              ...wrap(active.impact),
              theme.fg("dim", `${active.skills}  ·  ${active.proof.length} sources`),
              "",
              theme.fg("accent", "↑↓ move   space mark   a approve   r reject   e edit   p proof"),
            );
          } else lines.push("No drafts waiting for review.", "");
          lines.push(
            theme.fg(
              "dim",
              `s sweep   q close${marks.size ? "   ·   Approve/reject applies to marked drafts only" : ""}`,
            ),
          );
          return lines.map((line) => truncateToWidth(line, width));
        },
        handleInput(data) {
          if (kb.matches(data, "tui.select.cancel") || matchesKey(data, "q")) return done("q");
          if (matchesKey(data, "s")) return done("s");
          if (!drafts.length) return;
          if (kb.matches(data, "tui.select.up"))
            cursor = (cursor + drafts.length - 1) % drafts.length;
          else if (kb.matches(data, "tui.select.down")) cursor = (cursor + 1) % drafts.length;
          else if (matchesKey(data, "space")) {
            const key = drafts[cursor].key;
            if (!marks.delete(key)) marks.add(key);
          } else
            for (const key of ["a", "r", "e", "p"] as const)
              if (matchesKey(data, key)) return done(key);
          tui.requestRender();
        },
      }),
      { blocked: { kind: "question", message: "Review shipped drafts" } },
    );
    if (action === "q") return;
    const current = drafts[cursor];
    const selected = marks.size ? drafts.filter((d) => marks.has(d.key)) : [current];
    try {
      if (action === "p") {
        const proof = await ctx.ui.select("Open public GitHub evidence", current.proof);
        if (proof && current.proof.includes(proof))
          await exec(process.platform === "darwin" ? "open" : "xdg-open", [proof]);
        continue;
      }
      if (action === "e") {
        const field = await ctx.ui.select("Edit highlighted draft", ["Headline", "Impact"]);
        if (!field) continue;
        const name = field === "Headline" ? "what" : "impact";
        const value = await ctx.ui.editor(field, current[name]);
        if (!value?.trim() || value.trim() === current[name]) continue;
        await run("edit", current.key, `--${name}=${value.trim()}`);
        marks.delete(current.key);
      } else if (action === "s") {
        if (
          !(await ctx.ui.confirm(
            "Run a seven-day sweep?",
            "Send new public activity to the configured model and save drafts. No publishing.",
          ))
        )
          continue;
        ctx.ui.setStatus("pi-shipped", "Collecting public activity…");
        const output = await run("sweep");
        ctx.ui.notify(output.split("\n")[0], "info");
      } else {
        const approve = action === "a";
        const question = approve
          ? "Push a branch and open a portfolio PR?"
          : "Reject these drafts and keep their sources processed?";
        if (!(await ctx.ui.confirm(question, selected.map((d) => d.markdown).join("\n")))) continue;
        ctx.ui.setStatus(
          "pi-shipped",
          approve ? "Checking portfolio and opening PR…" : "Rejecting drafts…",
        );
        const output = await run(
          approve ? "approve" : "reject",
          selected.map((d) => d.key).join(","),
        );
        ctx.ui.notify(output.trim(), "info");
        marks.clear();
      }
    } catch (error) {
      ctx.ui.notify(error instanceof Error ? error.message : "Review failed", "error");
    } finally {
      ctx.ui.setStatus("pi-shipped", undefined);
    }
    queue = JSON.parse(await run("queue"));
    for (const key of marks) if (!queue.drafts.some((d) => d.key === key)) marks.delete(key);
  }
}

export function register(pi: ExtensionAPI, root: string, node: string) {
  const run: Runner = async (...args) =>
    (
      await exec(node, [join(root, "dist/src/cli.js"), ...args], {
        cwd: root,
        env: { ...process.env, PATH: `${dirname(node)}:${process.env.PATH}` },
        maxBuffer: 8 * 1024 * 1024,
      })
    ).stdout;
  pi.registerCommand("shipped", {
    description: "Review, edit and approve portfolio drafts",
    handler: async (_, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("/shipped requires interactive Pi", "error");
        return;
      }
      try {
        await review(ctx, run);
      } catch (error) {
        ctx.ui.notify(error instanceof Error ? error.message : "Cannot load drafts", "error");
      }
    },
  });
}
