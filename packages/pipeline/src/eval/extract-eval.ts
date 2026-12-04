// npm run eval:extract [-- --gold <csv>] [--texts <dir>] [--model <id>] [--concurrency 4] [--failures]
//                         [--rescore <answers.jsonl>] [--against <answers.jsonl>]
// Reads every article of the evaluation set (data/eval/gold.csv) with the extractor and scores the answers against
// the labels (docs/PLAN.md T3.4). Article texts come from data/cache/article-text/<id>.txt; a missing one is fetched
// and kept there. The answers, which hold evidence quotes and their English, go to data/cache/eval-extract/
// (git-ignored), named by the prompt, and --rescore scores a saved file again without calling the model. --against
// compares with an earlier run, article by article (T4.1b: a new prompt is accepted when no score drops by more than
// one article and every new failure is explained). Exits 1 when a gate of T3.4's card is missed. A run on the whole
// default gold.csv also appends one line to data/eval/scores.jsonl (T5.2: the setup, gold.csv's SHA-256 and the
// counts, never an answer or a quote), which the auto-publish gate reads; --rescore and --gold runs append nothing.
//
// Needs ANTHROPIC_API_KEY in this process's environment only (docs/runbook.md).
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ScoreLineSchema, loadReference } from "@oo/schema";
import type { Extraction, Extractor, ScoreLine } from "@oo/schema";
import { loadGazetteer } from "../geo/gazetteer.ts";
import { geocode, loadOverrides } from "../geo/geocode.ts";
import { isMainModule } from "../main.ts";
import { loadIntakeConfig } from "../intake/config.ts";
import { ExtractionError, PROMPT_VERSION, currentExtractor, extractIncident } from "../intake/extract.ts";
import { fetchArticleText } from "../intake/fetch-text.ts";
import { AnthropicLlm } from "../intake/llm.ts";
import { FIELDS, changes, englishCounts, failures, gateResults, readGold, scoreAnswers, scoreTable } from "./gold.ts";
import type { EvalAnswer, EvalScore, Gold } from "./gold.ts";

const root = fileURLToPath(new URL("../../../../", import.meta.url));
export const DEFAULT_GOLD = join(root, "data/eval/gold.csv");
export const DEFAULT_TEXTS = join(root, "data/cache/article-text");
export const SCORES_FILE = join(root, "data/eval/scores.jsonl");

/** One scores line: the setup, the gold set's SHA-256 and the counts, with how many readings were valid, at `now`. */
export function scoreLineFor(setup: Extractor, goldFile: string, counts: { n: number; valid: number; tp: number; fp: number; fn: number; tn: number }, now = new Date()): ScoreLine {
  return ScoreLineSchema.parse({
    at: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    extractor: setup,
    gold_sha256: createHash("sha256").update(readFileSync(goldFile)).digest("hex"),
    n: counts.n,
    valid: counts.valid,
    tp: counts.tp,
    fp: counts.fp,
    fn: counts.fn,
    tn: counts.tn,
  });
}

/**
 * Whether a run earns a line in data/eval/scores.jsonl, and the line. Only a run that read the whole default gold.csv
 * with the model, from the default texts, with a valid reading of every article, every one answered by the setup's
 * own model. A failed reading counts as no outage, so it can only raise precision; and an answer from the API's
 * fallback model isn't the setup's (intake makes such a reading ineligible too).
 */
export function scoreToRecord(
  args: Pick<Args, "gold" | "goldGiven" | "texts" | "rescore">,
  run: { gold: Gold[]; answers: EvalAnswer[]; score: Pick<EvalScore, "n" | "valid" | "tp" | "fp" | "fn" | "tn">; setup: Extractor; now?: Date },
  defaults: { gold: string; texts: string } = { gold: DEFAULT_GOLD, texts: DEFAULT_TEXTS },
): { line: ScoreLine } | { why: string } {
  if (args.rescore !== undefined) return { why: "a --rescore run is never recorded" };
  if (args.goldGiven || resolve(args.gold) !== resolve(defaults.gold)) return { why: "a --gold run is never recorded" };
  if (resolve(args.texts) !== resolve(defaults.texts)) return { why: "a --texts run is never recorded" };
  const n = run.gold.length;
  if (run.score.n !== n || run.score.valid !== n) return { why: `${n - Math.min(run.score.valid, n)} of ${n} articles had no reading` };
  const others = run.answers.filter((a) => a.model !== run.setup.model);
  if (others.length > 0) return { why: `${others.length} of ${n} answers came from another model (${[...new Set(others.map((a) => a.model))].sort().join(", ")})` };
  return { line: scoreLineFor(run.setup, args.gold, run.score, run.now) };
}

/** Appends a line to data/eval/scores.jsonl. */
export function recordScore(line: ScoreLine, file = SCORES_FILE): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(line)}\n`);
}

type Args = { gold: string; goldGiven: boolean; texts: string; model?: string; concurrency: number; failures: boolean; rescore?: string; against?: string };

export function parseEvalArgs(argv: string[]): Args {
  const args: Args = { gold: DEFAULT_GOLD, goldGiven: false, texts: DEFAULT_TEXTS, concurrency: 4, failures: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value`);
      return v;
    };
    if (flag === "--gold") {
      args.gold = value();
      args.goldGiven = true;
    } else if (flag === "--texts") args.texts = value();
    else if (flag === "--model") args.model = value();
    else if (flag === "--rescore") args.rescore = value();
    else if (flag === "--against") args.against = value();
    else if (flag === "--concurrency") args.concurrency = Math.max(1, Number(value()) || 1);
    else if (flag === "--failures") args.failures = true;
    else throw new Error(`unknown argument "${flag}"; use --gold, --texts, --model, --concurrency, --failures, --rescore or --against`);
  }
  return args;
}

const hostOf = (url: string) => new URL(url).hostname.replace(/^www\./, "");

/** The article's cached text, or the page fetched now (and cached) when there is none yet. */
async function textFor(g: Gold, dir: string): Promise<{ text?: string; fetched: boolean }> {
  const file = join(dir, `${g.id}.txt`);
  if (existsSync(file)) return { text: readFileSync(file, "utf8"), fetched: false };
  const text = await fetchArticleText(g.url);
  if (text !== undefined) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, text);
  }
  return { ...(text !== undefined ? { text } : {}), fetched: true };
}

async function readAll(args: Args, model: string): Promise<EvalAnswer[]> {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set in this process's environment (docs/runbook.md says how to pass it)");
  const config = loadIntakeConfig();
  const ref = loadReference(join(root, "data/reference"));
  const geonames = join(root, "data/reference/geonames");
  const gz = existsSync(join(geonames, "cities500.txt")) ? loadGazetteer(geonames, ref.regions) : undefined;
  if (!gz) console.log("GeoNames isn't downloaded (npm run geo:download): local dates fall back to the outlet's clock or UTC.");
  const overrides = loadOverrides(join(root, "data/overrides/geocode.csv"));
  const timeZoneOf = (p: Extraction["place"]) => (gz && p.country ? geocode({ ...p, country: p.country }, gz, overrides).timeZone : undefined);
  const gold = readGold(args.gold);

  const texts = new Map<string, string | undefined>();
  let fetched = 0;
  let found = 0;
  for (const g of gold) {
    const t = await textFor(g, args.texts);
    texts.set(g.id, t.text);
    if (t.fetched) {
      fetched++;
      if (t.text !== undefined) found++;
    }
  }
  if (fetched) console.log(`Fetched ${found} of ${fetched} texts that weren't cached.`);

  const llm = new AnthropicLlm({ effort: config.extraction.effort });
  const queue = [...gold];
  const answers: EvalAnswer[] = [];
  let stop: Error | undefined;
  async function worker(): Promise<void> {
    for (let g = queue.shift(); g && !stop; g = queue.shift()) {
      const started = Date.now();
      const text = texts.get(g.id);
      try {
        const r = await extractIncident({ url: g.url, title: g.title, ...(text !== undefined ? { text } : {}), ...(g.published ? { published: g.published } : {}), domain: hostOf(g.url) }, llm, ref, { model, timeZoneOf });
        answers.push({ id: g.id, ok: true, extraction: r.extraction, ...(r.titleEn !== undefined ? { titleEn: r.titleEn } : {}), flags: r.flags, attempts: r.attempts, usage: r.usage, model: r.model, hadText: r.hadText, ms: Date.now() - started });
        process.stdout.write(".");
      } catch (error) {
        if (!(error instanceof ExtractionError)) throw error;
        if (error.fatal) stop = error;
        answers.push({ id: g.id, ok: false, error: error.message, attempts: 2, usage: error.usage, model, hadText: text !== undefined, ms: Date.now() - started });
        process.stdout.write("x");
      }
    }
  }
  await Promise.all(Array.from({ length: args.concurrency }, worker));
  process.stdout.write("\n");
  if (stop) throw stop;
  return answers;
}

/** A saved run's answers, one JSON line each. */
const readAnswers = (file: string): EvalAnswer[] =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as EvalAnswer);

/** Each score in articles, then and now: precision and recall over every article, fields over those both call an outage. */
const deltas = (a: EvalScore, b: EvalScore) =>
  [`outage precision ${a.tp}/${a.tp + a.fp} → ${b.tp}/${b.tp + b.fp}`, `recall ${a.tp}/${a.tp + a.fn} → ${b.tp}/${b.tp + b.fn}`, ...FIELDS.map((f) => `${f} ${a.right[f]}/${a.both} → ${b.right[f]}/${b.both}`)].join("; ");

async function main(): Promise<void> {
  const args = parseEvalArgs(process.argv.slice(2));
  const model = args.model ?? loadIntakeConfig().extraction.model;
  const gold = readGold(args.gold);
  let answers: EvalAnswer[];
  if (args.rescore) answers = readAnswers(args.rescore);
  else {
    answers = await readAll(args, model);
    const dir = join(root, "data/cache/eval-extract");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}-${model}-${PROMPT_VERSION}.jsonl`);
    writeFileSync(file, answers.map((a) => JSON.stringify(a)).join("\n") + "\n");
    console.log(`Answers kept in ${file} (git-ignored: they hold evidence quotes and their English).`);
  }
  const s = scoreAnswers(gold, answers, model);
  const real = gold.filter((g) => g.is_power_outage).length;
  console.log(`\n${gold.length} gold articles: ${real} power outages, ${gold.length - real} not. Fields are scored on the ${s.both} both call an outage.\n`);
  console.log(scoreTable(`${model}, ${args.rescore ? `rescored ${args.rescore.split(/[\\/]/).at(-1)}` : PROMPT_VERSION}`, s));
  console.log(`\nTokens: ${s.usage.input} in (${s.usage.cacheRead} read from the cache, ${s.usage.cacheWrite} written to it), ${s.usage.output} out; $${s.cost.toFixed(2)} in all.`);
  const en = englishCounts(gold, answers);
  console.log(
    `English (T4.1b): of the ${en.foreign} non-English outages, ${en.titled} have a title_en and ${en.quoted} every quote's English (${en.unquoted} have no quotes); of the ${en.english} English articles, ${en.englishTitled} have a title_en and ${en.englishQuoted} a quote's English (both should be 0).`,
  );
  const gates = gateResults(s);
  const setup = { ...currentExtractor(loadIntakeConfig(), loadReference(join(root, "data/reference"))), model };
  const record = scoreToRecord(args, { gold, answers, score: s, setup });
  if ("line" in record) {
    recordScore(record.line);
    console.log(`\nScores line added to ${SCORES_FILE} (commit it: the auto-publish gate reads it).`);
  } else console.log(`\nScores line not recorded: ${record.why}.`);
  console.log("");
  for (const g of gates) console.log(`${g.ok ? "pass" : "FAIL"}  ${g.name}: ${g.value.toFixed(2)} (at least ${g.min.toFixed(2)})`);
  if (args.against) {
    const before = readAnswers(args.against);
    const then = scoreAnswers(gold, before, model);
    const c = changes(gold, before, answers);
    console.log(`\nAgainst ${args.against}:\n${scoreTable("then", then)}\nIn articles: ${deltas(then, s)}.`);
    console.log(`\nWrong now, not then (${c.worse.length}; each must be explained):`);
    for (const line of c.worse) console.log(`- ${line}`);
    console.log(`\nWrong then, not now (${c.better.length}):`);
    for (const line of c.better) console.log(`- ${line}`);
  }
  if (args.failures) {
    console.log("\nWrong answers:");
    for (const line of failures(gold, answers)) console.log(`- ${line}`);
  }
  process.exitCode = gates.every((g) => g.ok) ? 0 : 1;
}

if (isMainModule(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error((error as Error).message);
    process.exit(1);
  });
}
