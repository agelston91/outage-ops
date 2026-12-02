// Throwaway (T3.3). Runs one extraction set-up over the gold set's articles and keeps every answer.
//
//   node spikes/extraction/run.ts --prompt v1|v2 --model claude-haiku-5-5|claude-sonnet-5-5 --input title|text
//        --texts <cache-dir> --out <results-dir> [--ids <file>] [--candidates <file>] [--concurrency 4]
//
// Needs ANTHROPIC_API_KEY in this process's environment only. The answers hold evidence quotes, which never go into
// git, so <results-dir> is outside the repository; score.ts reads them from there.
//
// API notes (Claude API reference, December 2026): structured outputs (output_config.format) instead of a forced
// tool, which returns a 400 on these models; no temperature (a 400 on Sonnet 5.5 and Haiku 5.5); effort "low".
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { CAUSES, ExtractionSchema } from "../../packages/schema/src/index.ts";
import { isMainModule } from "../../packages/pipeline/src/main.ts";
import type { Candidates } from "./collect.ts";

const here = fileURLToPath(new URL(".", import.meta.url));
const repo = join(here, "..", "..");
const args = process.argv.slice(2);
const option = (name: string, fallback?: string) => {
  const i = args.indexOf(name);
  const value = i >= 0 ? args[i + 1] : fallback;
  if (value === undefined) throw new Error(`${name} is required`);
  return value;
};

/** Per million tokens, December 2026. */
export const PRICES: Record<string, { input: number; output: number }> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
};
export const TEXT_LIMIT = 12_000;

export type Answer = {
  id: string;
  ok: boolean;
  extraction?: unknown;
  issues?: string[];
  raw?: string;
  attempts: number;
  stop_reason?: string | null;
  usage: { input: number; output: number };
  ms: number;
  hadText: boolean;
  error?: string;
  /** Why the first try was refused, when a retry was needed. */
  firstTry?: string;
};

/** The prompt with its lists filled in from data/reference. */
export function systemPrompt(version: string): string {
  const agents = JSON.parse(readFileSync(join(repo, "data/reference/agents.json"), "utf8")) as Record<string, { cause: string; aliases?: string[] }>;
  const targets = JSON.parse(readFileSync(join(repo, "data/reference/targets.json"), "utf8")) as Record<string, unknown>;
  const byCause = new Map<string, string[]>();
  const detailed = new Map<string, string[]>();
  for (const [key, def] of Object.entries(agents)) {
    byCause.set(def.cause, [...(byCause.get(def.cause) ?? []), key]);
    const words = (def.aliases ?? []).filter((w) => w !== key);
    detailed.set(def.cause, [...(detailed.get(def.cause) ?? []), words.length ? `${key} (${words.join(", ")})` : key]);
  }
  const agentList = [...byCause.entries()].map(([cause, keys]) => `  - ${cause}: ${keys.join(", ")}`).join("\n");
  const agentDetail = [...detailed.entries()].map(([cause, keys]) => `  - ${cause}: ${keys.join("; ")}`).join("\n");
  return readFileSync(join(here, "prompts", `${version}.md`), "utf8")
    .replaceAll("{{causes}}", CAUSES.join(", "))
    .replaceAll("{{targets}}", Object.keys(targets).join(", "))
    .replaceAll("{{agents}}", agentList)
    .replaceAll("{{agents_detail}}", agentDetail)
    .trim();
}

export function userMessage(c: { title: string; published?: string; domain: string }, text: string | undefined): string {
  const lines = [`Published: ${c.published ?? "not known"}`, `Outlet: ${c.domain}`, `Headline: ${c.title}`, ""];
  if (text === undefined) lines.push("Only the headline is available.");
  else lines.push("Article text:", text.slice(0, TEXT_LIMIT));
  return lines.join("\n");
}

async function main(): Promise<void> {
  const prompt = option("--prompt");
  const model = option("--model");
  const input = option("--input");
  if (!PRICES[model]) throw new Error(`unknown model ${model}`);
  if (input !== "title" && input !== "text") throw new Error("--input is title or text");
  const textsDir = option("--texts");
  const outDir = option("--out");
  const candidatesFile = option("--candidates", join(here, "candidates.json"));
  const concurrency = Number(option("--concurrency", "4"));
  const data = JSON.parse(readFileSync(candidatesFile, "utf8")) as Candidates;
  const idsFile = args.includes("--ids") ? option("--ids") : undefined;
  const ids = idsFile ? new Set(readFileSync(idsFile, "utf8").split(/\s+/).filter(Boolean)) : undefined;
  const todo = data.candidates.filter((c) => !ids || ids.has(c.id));

  mkdirSync(outDir, { recursive: true });
  const outFile = join(outDir, `${prompt}-${model.replace(/^claude-/, "")}-${input}.jsonl`);
  const done = new Set(
    existsSync(outFile)
      ? readFileSync(outFile, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((l) => (JSON.parse(l) as Answer).id)
      : [],
  );
  const system = systemPrompt(prompt);
  const format = zodOutputFormat(ExtractionSchema);
  const client = new Anthropic({ maxRetries: 4 });

  async function one(c: (typeof todo)[number]): Promise<Answer> {
    const textFile = join(textsDir, `${c.id}.txt`);
    const text = input === "text" && existsSync(textFile) ? readFileSync(textFile, "utf8") : undefined;
    const started = Date.now();
    const usage = { input: 0, output: 0 };
    let last: Partial<Answer> = {};
    let firstTry: string | undefined;
    // One retry on an answer that isn't valid, as T3.4 will do.
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const res = await client.messages.create({
          model,
          max_tokens: 8000,
          system,
          messages: [{ role: "user", content: userMessage(c, text) }],
          output_config: { effort: "low", format: { type: "json_schema", schema: format.schema } },
        });
        usage.input += res.usage.input_tokens + (res.usage.cache_read_input_tokens ?? 0) + (res.usage.cache_creation_input_tokens ?? 0);
        usage.output += res.usage.output_tokens;
        const raw = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
        let json: unknown;
        try {
          json = JSON.parse(raw);
        } catch {
          last = { ok: false, raw: raw.slice(0, 2000), issues: ["not JSON"], stop_reason: res.stop_reason };
          continue;
        }
        const parsed = ExtractionSchema.safeParse(json);
        if (parsed.success) {
          return { id: c.id, ok: true, extraction: parsed.data, attempts: attempt, stop_reason: res.stop_reason, usage, ms: Date.now() - started, hadText: text !== undefined, ...(firstTry ? { firstTry } : {}) };
        }
        last = { ok: false, extraction: json, issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`), stop_reason: res.stop_reason };
      } catch (error) {
        last = { ok: false, error: error instanceof Anthropic.APIError ? `${error.status}: ${error.message}` : (error as Error).message };
      }
      firstTry ??= (last.issues ?? [last.error ?? "failed"]).join("; ");
    }
    return { id: c.id, ok: false, attempts: 2, usage, ms: Date.now() - started, hadText: text !== undefined, ...last, ...(firstTry ? { firstTry } : {}) };
  }

  const queue = todo.filter((c) => !done.has(c.id));
  let finished = 0;
  async function worker(): Promise<void> {
    for (let c = queue.shift(); c; c = queue.shift()) {
      const answer = await one(c);
      appendFileSync(outFile, `${JSON.stringify(answer)}\n`);
      finished++;
      process.stdout.write(answer.ok ? "." : "x");
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  console.log(`\n${outFile}: ${finished} new answers (${done.size} already there)`);
}

if (isMainModule(import.meta.url)) await main();
