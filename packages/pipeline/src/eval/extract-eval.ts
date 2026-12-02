// npm run eval:extract [-- --gold <csv>] [--texts <dir>] [--model <id>] [--concurrency 4] [--failures]
//                         [--rescore <answers.jsonl>]
// Reads every article of the evaluation set (data/eval/gold.csv) with the extractor and scores the answers against
// the labels (docs/PLAN.md T3.4). Article texts come from data/cache/article-text/<id>.txt; a missing one is fetched
// and kept there. The answers, which hold evidence quotes, go to data/cache/eval-extract/ (git-ignored), and
// --rescore scores a saved file again without calling the model. Exits 1 when a gate of T3.4's card is missed.
//
// Needs ANTHROPIC_API_KEY in this process's environment only (docs/runbook.md).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadReference } from "@oo/schema";
import type { Extraction } from "@oo/schema";
import { loadGazetteer } from "../geo/gazetteer.ts";
import { geocode, loadOverrides } from "../geo/geocode.ts";
import { isMainModule } from "../main.ts";
import { loadIntakeConfig } from "../intake/config.ts";
import { ExtractionError, extractIncident } from "../intake/extract.ts";
import { fetchArticleText } from "../intake/fetch-text.ts";
import { AnthropicLlm } from "../intake/llm.ts";
import { failures, gateResults, readGold, scoreAnswers, scoreTable } from "./gold.ts";
import type { EvalAnswer, Gold } from "./gold.ts";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

type Args = { gold: string; texts: string; model?: string; concurrency: number; failures: boolean; rescore?: string };

export function parseEvalArgs(argv: string[]): Args {
  const args: Args = { gold: join(root, "data/eval/gold.csv"), texts: join(root, "data/cache/article-text"), concurrency: 4, failures: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value`);
      return v;
    };
    if (flag === "--gold") args.gold = value();
    else if (flag === "--texts") args.texts = value();
    else if (flag === "--model") args.model = value();
    else if (flag === "--rescore") args.rescore = value();
    else if (flag === "--concurrency") args.concurrency = Math.max(1, Number(value()) || 1);
    else if (flag === "--failures") args.failures = true;
    else throw new Error(`unknown argument "${flag}"; use --gold, --texts, --model, --concurrency, --failures or --rescore`);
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
        answers.push({ id: g.id, ok: true, extraction: r.extraction, flags: r.flags, attempts: r.attempts, usage: r.usage, model: r.model, hadText: r.hadText, ms: Date.now() - started });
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

async function main(): Promise<void> {
  const args = parseEvalArgs(process.argv.slice(2));
  const model = args.model ?? loadIntakeConfig().extraction.model;
  const gold = readGold(args.gold);
  let answers: EvalAnswer[];
  if (args.rescore) {
    answers = readFileSync(args.rescore, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as EvalAnswer);
  } else {
    answers = await readAll(args, model);
    const dir = join(root, "data/cache/eval-extract");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}-${model}.jsonl`);
    writeFileSync(file, answers.map((a) => JSON.stringify(a)).join("\n") + "\n");
    console.log(`Answers kept in ${file} (git-ignored: they hold evidence quotes).`);
  }
  const s = scoreAnswers(gold, answers, model);
  const real = gold.filter((g) => g.is_power_outage).length;
  console.log(`\n${gold.length} gold articles: ${real} power outages, ${gold.length - real} not. Fields are scored on the ${s.both} both call an outage.\n`);
  console.log(scoreTable(`${model}, extract-v1`, s));
  console.log(`\nTokens: ${s.usage.input} in (${s.usage.cacheRead} read from the cache, ${s.usage.cacheWrite} written to it), ${s.usage.output} out; $${s.cost.toFixed(2)} in all.`);
  const gates = gateResults(s);
  console.log("");
  for (const g of gates) console.log(`${g.ok ? "pass" : "FAIL"}  ${g.name}: ${g.value.toFixed(2)} (at least ${g.min.toFixed(2)})`);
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
