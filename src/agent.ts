import { execFileSync } from "node:child_process";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { AssistantEntry, createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { digest } from "./core.js";

export async function answer(content: string, path?: string) {
  const modelId = process.env.SHIPPED_MODEL || "gpt-6.3-astra";
  let token: string | undefined;
  const models = createModels(
    process.env.OPENAI_API_KEY
      ? {}
      : {
          credentials: {
            async list() {
              return [{ providerId: "openai", type: "oauth" }];
            },
            async read() {
              const access = (token ??= execFileSync(
                "pi",
                ["auth", "print-bearer-token", "--provider", "openai", "--min-expiry", "15m"],
                { encoding: "utf8", timeout: 30000 },
              ).trim());
              return { type: "oauth", access, expires: Date.now() + 900000, refresh: "" };
            },
            async delete() {
              throw Error("Read-only");
            },
            async modify() {
              throw Error("Refresh credentials via pi auth");
            },
          },
        },
  );
  models.setProvider(openaiProvider());
  const storage = path ? await openNodeSqliteStorage(path) : new MemoryStorage();
  const harness = await Harness.open(storage, { models, registry: createRegistry() }, ctx);
  try {
    const conversation = await harness.root(ctx, {
      agent: { model: { provider: "openai", modelId } },
    });
    const job = await conversation.submit(
      { type: "input", content, requestId: digest(content) },
      ctx,
    );
    const result = await job.wait(ctx);
    if (result.status !== "done" || result.type !== "input")
      throw Error(
        `Pi Durable: ${result.reason} ${JSON.stringify(result.detail)
          ?.replace(/[A-Za-z0-9_.-]{40,}/g, "[redacted]")
          .slice(0, 250)}`,
      );
    const entry = await conversation.commit((tx) => tx.entry(AssistantEntry, result.answer), ctx);
    const message = entry?.model?.[0];
    if (message?.role !== "assistant") throw Error("Missing assistant message");
    return message.content
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("")
      .trim();
  } finally {
    await harness.close(ctx);
  }
}
