// npm run translate:queue — the English of what is waiting in the queue (docs/PLAN.md, T4.1b). It fills only what is
// unchecked: each article without title_en and each quote without an evidence_en key. It sends the headlines and the
// quotes alone, never an article's text, and makes no model call for an item with nothing unchecked, so it can run at
// any time; each intake run calls it after reading, at most PER_RUN items. A reading by extract-v2 leaves nothing
// unchecked, so it only ever touches items read before v2, leads and items that joined a lead. An item it changes
// gets its own setup in `extractors` (translate-v1 and the prompt's hash), so T5.2 never counts it.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { QueueItemSchema } from "@oo/schema";
import type { Extractor, QueueItem } from "@oo/schema";
import { z } from "zod";
import { stableJson } from "../json.ts";
import { isMainModule } from "../main.ts";
import { loadIntakeConfig } from "./config.ts";
import { englishOf, plainText, shortQuote, shortTitle } from "./extract.ts";
import { AnthropicLlm, LlmError, NO_USAGE, addUsage } from "./llm.ts";
import type { LlmClient, LlmUsage } from "./llm.ts";
import { distinctExtractors, writeAtomic } from "./queue.ts";
import { appendRunLine, readRunLines } from "./screen.ts";
import type { RunLine } from "./screen.ts";

export const TRANSLATE_PROMPT_VERSION = "translate-v1";
const PROMPT = readFileSync(fileURLToPath(new URL(`./prompts/${TRANSLATE_PROMPT_VERSION}.md`, import.meta.url)), "utf8").trim();
/** The SHA-256 of the prompt as sent, recorded with the setup as extract's is. */
export const TRANSLATE_PROMPT_SHA256 = createHash("sha256").update(PROMPT).digest("hex");
/** Each line given back with its English, null when it is in English already. */
export const TranslationSchema = z.strictObject({
  titles: z.array(z.strictObject({ title: z.string(), en: z.string().nullable() })),
  quotes: z.array(z.strictObject({ quote: z.string(), en: z.string().nullable() })),
});
const TRANSLATION_JSON_SCHEMA: object = zodOutputFormat(TranslationSchema).schema;
/** The items an intake run fills at most, so a run's cost stays small; the rest wait for the next run. */
export const PER_RUN = 50;

/**
 * `deadline` (milliseconds since 1970): no item is started after it (an intake run's --max-minutes). `tried`: items an
 * earlier run asked about without getting any English, which wait behind the others so they can't hold the cap.
 */
export type TranslateOptions = { model: string; effort: string; limit?: number; dryRun?: boolean; deadline?: number; tried?: Set<string> };
export type TranslateReport = {
  /** Items asked about (one model call each). */
  asked: number;
  /** Items written with English added. */
  changed: number;
  /** Items decided or changed while their English was asked for: left alone, never written back. */
  skipped: number;
  /** Items asked about that got no English (an error, a decline, or no line answered): `tried` on later runs. */
  untranslated: string[];
  usage: LlmUsage;
  errors: { qid: string; message: string }[];
  /** Why it stopped early: a bad key or no access, which no other item fares better with, or the queue unreadable. */
  stopped?: string;
  /** Why it stopped starting items without an error: the deadline. */
  timedOut?: boolean;
};
type Todo = { titles: string[]; quotes: string[] };

/** What an item has unchecked: each distinct headline without title_en, each quote without an evidence_en key. */
export function uncheckedOf(q: QueueItem): Todo {
  const titles = [...new Set(q.articles.filter((a) => a.title_en === undefined).map((a) => a.title))];
  const quotes = q.extraction.evidence.filter((quote) => !Object.hasOwn(q.extraction.evidence_en ?? {}, quote));
  return { titles, quotes };
}

/** What the model is given: the unchecked headlines and quotes, nothing else. */
export function translateMessage(todo: Todo): string {
  const lines: string[] = [];
  if (todo.titles.length) lines.push("Headlines:", ...todo.titles.map((t) => `- ${t}`));
  if (todo.quotes.length) lines.push(...(lines.length ? [""] : []), "Quotes:", ...todo.quotes.map((q) => `- ${q}`));
  return lines.join("\n");
}

/** The answer's English for the lines asked about, matched to them as given; lines it leaves out stay unchecked. */
function answered(list: unknown, key: "title" | "quote", asked: string[], cut: (s: string) => string): Map<string, string | null> {
  const found = new Map<string, string | null>();
  for (const entry of Array.isArray(list) ? list : []) {
    if (!entry || typeof entry !== "object") continue;
    const line = (entry as Record<string, unknown>)[key];
    const given = typeof line === "string" ? asked.find((a) => plainText(a) === plainText(line)) : undefined;
    if (given === undefined || found.has(given)) continue;
    const en = englishOf((entry as Record<string, unknown>).en, given, cut);
    if (en !== undefined) found.set(given, en);
  }
  return found;
}

/** The item with the answer's English where it was unchecked, or undefined when the answer filled in nothing. */
export function withEnglish(q: QueueItem, todo: Todo, json: unknown): QueueItem | undefined {
  const a = json && typeof json === "object" && !Array.isArray(json) ? (json as Record<string, unknown>) : {};
  const titles = answered(a.titles, "title", todo.titles, shortTitle);
  const quotes = answered(a.quotes, "quote", todo.quotes, shortQuote);
  if (titles.size === 0 && quotes.size === 0) return undefined;
  return {
    ...q,
    articles: q.articles.map((art) => (art.title_en === undefined && titles.has(art.title) ? { ...art, title_en: titles.get(art.title) ?? null } : art)),
    extraction: quotes.size ? { ...q.extraction, evidence_en: { ...(q.extraction.evidence_en ?? {}), ...Object.fromEntries(quotes) } } : q.extraction,
  };
}

const hasTodo = (todo: Todo) => todo.titles.length > 0 || todo.quotes.length > 0;
/** A file's text, or undefined when it is gone. */
async function textOf(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Fills in the English of each item in <dataDir>/queue that has something unchecked, at most `limit` items asked, one
 * model call each, those in `tried` last. Each item is read just before it is asked about and again just before it is
 * written: one a reviewer decided (its file gone) or that changed meanwhile is left alone, so a decision is never
 * undone. Each changed item is checked with QueueItemSchema and written whole (stableJson, writeAtomic). An item the
 * model can't answer for stays as it was; a bad key stops it. Nothing in it throws: an unreadable file or a failed
 * write is that item's error, so the usage always comes back. With `dryRun`, writes nothing.
 */
export async function translateQueue(dataDir: string, llm: LlmClient, opts: TranslateOptions): Promise<TranslateReport> {
  const report: TranslateReport = { asked: 0, changed: 0, skipped: 0, untranslated: [], usage: NO_USAGE, errors: [] };
  const setup = (model: string): Extractor => ({ model, effort: opts.effort, prompt: TRANSLATE_PROMPT_VERSION, prompt_sha256: TRANSLATE_PROMPT_SHA256 });
  const dir = join(dataDir, "queue");
  let names: string[];
  try {
    names = existsSync(dir) ? (await readdir(dir)).filter((n) => /^q-[0-9a-f]{10}\.json$/.test(n)).sort() : [];
  } catch (error) {
    report.stopped = `couldn't list the queue: ${(error as Error).message}`;
    return report;
  }
  const tried = opts.tried ?? new Set<string>();
  const qidOf = (name: string) => name.slice(0, -".json".length);
  for (const name of [...names.filter((n) => !tried.has(qidOf(n))), ...names.filter((n) => tried.has(qidOf(n)))]) {
    if (opts.limit !== undefined && report.asked >= opts.limit) break;
    const qid = qidOf(name);
    const file = join(dir, name);
    let text: string | undefined;
    let q: QueueItem;
    try {
      text = await textOf(file);
      if (text === undefined) continue; // decided meanwhile
      q = QueueItemSchema.parse(JSON.parse(text));
    } catch (error) {
      report.errors.push({ qid, message: `couldn't read queue/${name}: ${(error as Error).message}` });
      continue;
    }
    const todo = uncheckedOf(q);
    if (!hasTodo(todo)) continue;
    if (opts.deadline !== undefined && Date.now() >= opts.deadline) {
      report.timedOut = true;
      break;
    }
    report.asked++;
    let answer;
    try {
      answer = await llm.extract({ system: PROMPT, user: translateMessage(todo), schema: TRANSLATION_JSON_SCHEMA, model: opts.model });
    } catch (error) {
      const failed = error instanceof LlmError ? error : undefined;
      if (failed?.usage) report.usage = addUsage(report.usage, failed.usage);
      report.errors.push({ qid, message: (error as Error).message });
      report.untranslated.push(qid);
      if (failed?.fatal) {
        report.stopped = failed.message;
        break;
      }
      continue;
    }
    report.usage = addUsage(report.usage, answer.usage);
    const filled = withEnglish(q, todo, answer.json);
    if (!filled) {
      report.untranslated.push(qid);
      continue;
    }
    try {
      const next = QueueItemSchema.parse({ ...filled, extractors: distinctExtractors([...(q.extractors ?? []), setup(answer.model ?? opts.model)]) });
      if (!opts.dryRun) {
        // The model call takes seconds: a reviewer may have decided the card, or intake added to it, meanwhile.
        if ((await textOf(file)) !== text) {
          report.skipped++;
          continue;
        }
        await writeAtomic(file, stableJson(next));
      }
      report.changed++;
    } catch (error) {
      report.errors.push({ qid, message: `couldn't write queue/${name}: ${(error as Error).message}` });
    }
  }
  return report;
}

export type TranslateArgs = { dataDir?: string; limit?: number; dryRun: boolean };

export function parseTranslateArgs(argv: string[]): TranslateArgs {
  const args: TranslateArgs = { dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") args.dryRun = true;
    else if (a === "--data-dir" && argv[i + 1]) args.dataDir = argv[++i];
    else if (a === "--limit" && /^[1-9]\d*$/.test(argv[i + 1] ?? "")) args.limit = Number(argv[++i]);
    else throw new Error(`translate:queue: unknown argument ${a} (use --data-dir <dir>, --limit <n> or --dry-run)`);
  }
  return args;
}

export const summaryOf = (r: TranslateReport) =>
  `English filled in for ${r.changed} of ${r.asked} queue item(s) asked about; ${r.usage.input} tokens in (${r.usage.cacheRead} from the cache), ${r.usage.output} out.` +
  (r.skipped ? ` ${r.skipped} item(s) decided or changed meanwhile were left alone.` : "") +
  (r.errors.length ? ` ${r.errors.length} error(s): ${r.errors.map((e) => `${e.qid}: ${e.message}`).join("; ")}` : "");

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
/** "2026-01" → "2025-12". */
const monthBefore = (month: string) => {
  const [y = 0, m = 1] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};

/** The items the runs of this month and the last asked about without getting any English (TranslateOptions.tried). */
export async function triedBefore(dataDir: string, now: Date): Promise<Set<string>> {
  const month = iso(now).slice(0, 7);
  return new Set((await readRunLines(dataDir, [monthBefore(month), month])).flatMap((l) => l.untranslated ?? []));
}

/**
 * The run line of a translate:queue run by hand, so the month's token budget counts its tokens: `translate: true`
 * and no sources, which intake's catch-up, its down-source check and the site's "last intake run" pass over.
 */
export function translateRunLine(r: TranslateReport, at: Date, model: string): RunLine {
  const time = iso(at);
  return {
    at: time,
    since: time,
    until: time,
    sources: [],
    articles: 0,
    fresh: 0,
    prefiltered: 0,
    groups: 0,
    drops: [],
    translate: true,
    translated: r.changed,
    ...(r.untranslated.length ? { untranslated: r.untranslated } : {}),
    errors: r.errors.map((e) => ({ url: `queue/${e.qid}.json`, message: e.message })),
    tokens: r.usage,
    model,
    ...(r.stopped ? { stopped: r.stopped } : {}),
  };
}

if (isMainModule(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  try {
    const args = parseTranslateArgs(process.argv.slice(2));
    const config = loadIntakeConfig();
    const llm = new AnthropicLlm({ effort: config.extraction.effort });
    const dataDir = args.dataDir ?? join(root, "data");
    const now = new Date();
    const report = await translateQueue(dataDir, llm, {
      model: config.extraction.model,
      effort: config.extraction.effort,
      ...(args.limit ? { limit: args.limit } : {}),
      dryRun: args.dryRun,
      tried: await triedBefore(dataDir, now),
    });
    console.log(summaryOf(report));
    // Its tokens count toward the month's budget, as an intake run's do.
    if (!args.dryRun && report.asked > 0) console.log(`Logged in ${await appendRunLine(dataDir, translateRunLine(report, now, config.extraction.model))}.`);
    if (report.stopped) {
      console.error(`Stopped: ${report.stopped}`);
      process.exitCode = 1;
    }
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
