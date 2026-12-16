import { render } from "./core.js";

function day(date: string) {
  const d = new Date(`${date}T00:00:00Z`);
  if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== date)
    throw Error("Invalid period_end or entry date");
  return d;
}

export function split(markdown: string) {
  const blocks = markdown.replaceAll("\r\n", "\n").split(/^## /m).slice(1);
  if (!blocks.length) throw Error("Missing repository");
  return blocks.map((block) => {
    const body = `## ${block.trimEnd()}`;
    const date = /^- Date: (\d{4}-\d\d-\d\d)$/m.exec(body)?.[1];
    if (!date || body.match(/^### /gm)?.length !== 1)
      throw Error("Expected one dated accomplishment per draft section");
    day(date);
    return { date, body };
  });
}

export function weeks(markdown: string) {
  const result = new Map<string, string>();
  const entries = split(markdown);
  const groups = new Map<string, typeof entries>();
  for (const draft of entries) {
    const end = day(draft.date);
    end.setUTCDate(end.getUTCDate() + ((12 - end.getUTCDay()) % 7));
    const friday = end.toISOString().slice(0, 10);
    const week = groups.get(friday) ?? [];
    week.push(draft);
    groups.set(friday, week);
  }
  for (const [end, week] of groups) {
    const start = day(end);
    start.setUTCDate(start.getUTCDate() - 6);
    result.set(
      end,
      render(week)
        .replace(/^period_start: .*$/m, `period_start: ${start.toISOString().slice(0, 10)}`)
        .replace(/^period_end: .*$/m, `period_end: ${end}`),
    );
  }
  return result;
}

export function mergeWeek(existing: string, addition: string) {
  if (existing === addition) return existing;
  const normalized = existing.replaceAll("\r\n", "\n");
  const header = addition.split("\n---\n")[0] + "\n---\n";
  if (!normalized.startsWith(header))
    throw Error("File already exists with incompatible period or status");
  let merged = existing;
  for (const { body } of split(addition)) {
    const current = merged.replaceAll("\r\n", "\n");
    if (
      current
        .split(/^## /m)
        .slice(1)
        .some((b) => `## ${b.trimEnd()}` === body)
    )
      continue;
    const title = body.match(/^### .+$/m)![0];
    const proofs = body.match(/^\- Proof: (.+)$/m)?.[1]?.split(/\s+/) ?? [];
    if (
      current.split("\n").includes(title) ||
      proofs.some((url) => current.split(/\s+/).includes(url))
    )
      throw Error(`Conflicting headline or proof: ${title}`);
    const newline = merged.includes("\r\n") ? "\r\n" : "\n";
    merged += (merged.endsWith("\n") ? "" : "\n") + "\n" + body + "\n";
    if (newline === "\r\n") merged = merged.replace(/(?<!\r)\n/g, newline);
  }
  return merged;
}
