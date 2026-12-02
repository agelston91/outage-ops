// npm run intake -- --since 6h [--until <time>] [--dry-run] [--sources-only] [--list]
// Finds new outage stories and queues them for review (docs/PLAN.md T3.1 to T3.5): the news sources, links already
// seen, the pre-filter and copies of one story; then each story's text, the model's reading, the place, the
// stories of one outage clustered, possible duplicates of published incidents, and the queue. Non-outages go to
// data/rejected/, and every run appends its line to data/runs/.
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadReference } from "@oo/schema";
import type { Extraction, QueueItem, Reference } from "@oo/schema";
import { loadGazetteer } from "../geo/gazetteer.ts";
import type { Gazetteer } from "../geo/gazetteer.ts";
import { geocode, loadOverrides } from "../geo/geocode.ts";
import type { GeoResult, Override } from "../geo/geocode.ts";
import { isMainModule } from "../main.ts";
import { clusterExtractions } from "./cluster.ts";
import type { Extracted } from "./cluster.ts";
import { loadIntakeConfig } from "./config.ts";
import type { IntakeConfig } from "./config.ts";
import { findPossibleDuplicates } from "./duplicates.ts";
import { ExtractionError, extractIncident } from "./extract.ts";
import { fetchArticleText } from "./fetch-text.ts";
import { makeHttp, userAgent } from "./http.ts";
import { AnthropicLlm, NO_USAGE, addUsage } from "./llm.ts";
import type { LlmClient, LlmUsage } from "./llm.ts";
import { loadIntakeRules } from "./prefilter.ts";
import type { IntakeRules } from "./prefilter.ts";
import { buildPublishedIndex } from "./published-index.ts";
import type { PublishedIndex } from "./published-index.ts";
import { qidFor, writeQueueItem } from "./queue.ts";
import { appendJsonLines, appendRunLine, screen } from "./screen.ts";
import type { RunLine, Screened } from "./screen.ts";
import { loadSeen } from "./seen.ts";
import { fetchGdelt } from "./sources/gdelt.ts";
import { fetchFeed } from "./sources/rss.ts";
import type { Article, HttpGet, RejectedLine } from "./types.ts";

export type IntakeArgs = { since: Date; until: Date; dryRun: boolean; sourcesOnly: boolean; list: boolean };

const UNITS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
const FLAGS = new Set(["--since", "--until", "--dry-run", "--sources-only", "--list"]);
const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

/** "6h", "90m" or "2d" before `now`, or an ISO 8601 date or time. Impossible dates (2026-11-31) are refused. */
export function parseWhen(value: string, now: Date, flag: string): Date {
  const fail = () => new Error(`${flag}: "${value}" is not a time; use 6h, 90m, 2d or an ISO 8601 time`);
  const ago = /^(\d+)([mhd])$/.exec(value);
  let when: Date | undefined;
  if (ago) when = new Date(now.getTime() - Number(ago[1]) * UNITS[ago[2] as keyof typeof UNITS]);
  else {
    const iso = /^(\d{4})-(\d{2})-(\d{2})(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/.exec(value);
    if (iso) {
      const [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
      const day = new Date(Date.UTC(y, m - 1, d));
      if (day.getUTCFullYear() !== y || day.getUTCMonth() !== m - 1 || day.getUTCDate() !== d) throw fail();
      when = new Date(value);
    }
  }
  if (!when || !Number.isFinite(when.getTime())) throw fail();
  return when;
}

export function parseIntakeArgs(argv: string[], now = new Date()): IntakeArgs {
  const values = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    if (!FLAGS.has(arg)) throw new Error(`unknown argument "${arg}"; use --since, --until, --dry-run, --sources-only or --list`);
    if (arg === "--since" || arg === "--until") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error(`${arg} needs a value, e.g. ${arg} 6h`);
      values.set(arg, value);
    }
  }
  const sinceText = values.get("--since");
  if (!sinceText) throw new Error("--since is required, e.g. --since 6h");
  const since = parseWhen(sinceText, now, "--since");
  const untilText = values.get("--until");
  const until = untilText ? parseWhen(untilText, now, "--until") : now;
  if (since.getTime() >= until.getTime()) throw new Error("--since must be before --until");
  return { since, until, dryRun: argv.includes("--dry-run"), sourcesOnly: argv.includes("--sources-only"), list: argv.includes("--list") };
}

/** A source's articles, its warnings (parts of the window that failed, windows still full), or why it failed. */
export type SourceResult = { name: string; articles: Article[]; warnings?: string[]; error?: string };

/** How far before the window a feed item may be dated: alerts often list a story a day or two after it ran. */
export const FEED_LOOKBACK_MS = 3 * 86_400_000;

/**
 * Every configured source for the window, one at a time. A failing source is reported, not fatal. Feeds hold their
 * latest items whatever the window, so an item is kept when it is undated or dated from three days before `since`
 * to `until`; repeats are loadSeen's job.
 */
export async function fetchSources(
  config: IntakeConfig,
  since: Date,
  until: Date,
  http: { gdelt: HttpGet; feeds: HttpGet },
): Promise<SourceResult[]> {
  const results: SourceResult[] = [];
  for (const q of config.gdelt.queries) {
    const warnings: string[] = [];
    try {
      const articles = await fetchGdelt(q.query, since, until, http.gdelt, (m) => warnings.push(m));
      results.push({ name: q.name, articles, ...(warnings.length ? { warnings } : {}) });
    } catch (error) {
      results.push({ name: q.name, articles: [], ...(warnings.length ? { warnings } : {}), error: (error as Error).message });
    }
  }
  const [from, to] = [iso(new Date(since.getTime() - FEED_LOOKBACK_MS)), iso(until)];
  for (const feed of config.feeds) {
    try {
      const articles = (await fetchFeed(feed.url, http.feeds)).filter((a) => !a.published || (a.published >= from && a.published <= to));
      results.push({ name: feed.name, articles });
    } catch (error) {
      results.push({ name: feed.name, articles: [], error: (error as Error).message });
    }
  }
  return results;
}

export type ScreenOptions = {
  config: IntakeConfig;
  rules: IntakeRules;
  dataDir: string;
  since: Date;
  until: Date;
  http: { gdelt: HttpGet; feeds: HttpGet };
  now?: Date;
};

/**
 * Every step before the model: the sources, links already seen, the pre-filter and copies of one story, and the
 * run's line with its drops and their reasons. Nothing is written: the caller appends the line once, at the end of
 * the run, so the later steps (T3.4, T3.5) can add what they did to it first.
 */
export async function screenSources(opts: ScreenOptions): Promise<{ results: SourceResult[]; screened: Screened; line: RunLine }> {
  const results = await fetchSources(opts.config, opts.since, opts.until, opts.http);
  const screened = screen(
    results.flatMap((r) => r.articles),
    await loadSeen(opts.dataDir),
    opts.rules,
  );
  const line: RunLine = {
    at: iso(opts.now ?? new Date()),
    since: iso(opts.since),
    until: iso(opts.until),
    sources: results.map((r) => ({
      name: r.name,
      articles: r.articles.length,
      ...(r.warnings ? { warnings: r.warnings } : {}),
      ...(r.error ? { error: r.error } : {}),
    })),
    articles: screened.articles,
    fresh: screened.fresh,
    prefiltered: screened.drops.length,
    groups: screened.groups.length,
    drops: screened.drops,
  };
  return { results, screened, line };
}

/** What a run reports, and what its line in data/runs/ records. */
export type RunReport = {
  articles: number;
  fresh: number;
  prefiltered: number;
  groups: number;
  /** Stories the model read; of them, not outages. */
  extracted: number;
  notOutage: number;
  /** Queue items written new, and open ones that gained articles. */
  queued: number;
  updated: number;
  /** Story groups left unread by maxArticlesPerRun: not marked seen, so a later run that meets them reads them. */
  capped: number;
  errors: { url: string; message: string }[];
  tokens: LlmUsage;
  /** Why reading stopped early: a bad key, no access, a model that doesn't exist. */
  stopped?: string;
};

/** Everything a run uses; main() builds the real ones and tests pass fakes. */
export type RunDeps = {
  config: IntakeConfig;
  rules: IntakeRules;
  http: { gdelt: HttpGet; feeds: HttpGet };
  llm: LlmClient;
  ref: Reference;
  /** Loaded only when a story needs placing: the full gazetteer takes a few seconds. */
  gazetteer: () => Gazetteer;
  overrides: Override[];
  fetchText: (url: string) => Promise<string | undefined>;
};

/** Copies tried for readable text before a story is read from its headline alone. */
const TEXT_TRIES = 3;
/** Below this, the model wasn't sure of the outage or the place. */
const LOW_CONFIDENCE = 0.6;

/** The flags a geocode earns: several places with the name, only a region or capital, or no point at all. */
function geocodeFlags(g: GeoResult): string[] {
  if (g.confidence === "medium") return ["geocode_ambiguous"];
  if (g.confidence === "low") return ["geocode_low"];
  if (g.confidence === "none") return ["geocode_none"];
  return [];
}

/** The first copy of a story whose page reads, with its text; the first copy with none when no page does. */
async function readable(group: Article[], fetchText: RunDeps["fetchText"]): Promise<{ article: Article; text?: string }> {
  for (const article of group.slice(0, TEXT_TRIES)) {
    const text = await fetchText(article.url);
    if (text !== undefined) return { article, text };
  }
  return { article: group[0] as Article };
}

const queueArticle = (a: Article): QueueItem["articles"][number] => ({
  url: a.url,
  canonical: a.canonical,
  title: a.title,
  publisher: a.domain,
  ...(a.published ? { published: a.published } : {}),
  via: a.via,
});

/** runIntake's report, with the screening's details for the CLI to print. */
export type RunDetails = { report: RunReport; line: RunLine; results: SourceResult[]; screened: Screened };

/**
 * One intake run over a window: the screening (screenSources), then each story group read once (its first readable
 * copy; at most maxArticlesPerRun groups), placed, clustered with the other stories of its outage and checked
 * against published incidents, then queued. Safe to re-run: every link queued or rejected is seen next time. A
 * story the model can't read is an error and stays unseen; a fatal error (a bad key) stops reading. --dry-run
 * writes nothing.
 */
export async function runIntakeDetailed(opts: { since: Date; until: Date; dataDir: string; dryRun?: boolean; now?: Date }, deps: RunDeps): Promise<RunDetails> {
  const now = opts.now ?? new Date();
  const at = iso(now);
  const { config } = deps;
  const { results, screened, line } = await screenSources({ config, rules: deps.rules, dataDir: opts.dataDir, since: opts.since, until: opts.until, http: deps.http, now });
  const toRead = screened.groups.slice(0, config.extraction.maxArticlesPerRun);
  const report: RunReport = {
    articles: line.articles,
    fresh: line.fresh,
    prefiltered: line.prefiltered,
    groups: line.groups,
    extracted: 0,
    notOutage: 0,
    queued: 0,
    updated: 0,
    capped: screened.groups.length - toRead.length,
    errors: [],
    tokens: NO_USAGE,
  };

  let gz: Gazetteer | undefined;
  const placeOf = (p: Extraction["place"]): GeoResult =>
    p.country ? geocode({ ...p, country: p.country }, (gz ??= deps.gazetteer()), deps.overrides) : { confidence: "none", candidates: [], reason: "no country given" };
  const timeZoneOf = (p: Extraction["place"]) => (p.country ? placeOf(p).timeZone : undefined);

  const read: Extracted[] = [];
  const flagsOf = new Map<string, string[]>();
  const rejected: RejectedLine[] = [];
  for (const group of toRead) {
    const { article, text } = await readable(group, deps.fetchText);
    try {
      const input = { url: article.url, title: article.title, domain: article.domain, ...(text !== undefined ? { text } : {}), ...(article.published ? { published: article.published } : {}) };
      const r = await extractIncident(input, deps.llm, deps.ref, { model: config.extraction.model, timeZoneOf });
      report.tokens = addUsage(report.tokens, r.usage);
      report.extracted++;
      if (!r.extraction.is_power_outage) {
        report.notOutage++;
        for (const a of group) rejected.push({ canonical: a.canonical, url: a.url, title: a.title, reason: "model:not_outage", at });
        continue;
      }
      const geo = placeOf(r.extraction.place);
      for (const a of group) {
        read.push({ article: a, extraction: r.extraction, geo });
        flagsOf.set(a.canonical, r.flags);
      }
    } catch (error) {
      if (!(error instanceof ExtractionError)) throw error;
      report.tokens = addUsage(report.tokens, error.usage);
      report.errors.push({ url: article.url, message: error.message });
      if (error.fatal) {
        report.stopped = error.message;
        break;
      }
    }
  }

  let index: PublishedIndex | undefined;
  for (const c of clusterExtractions(read)) {
    const flags = new Set(geocodeFlags(c.geo));
    for (const a of c.articles) for (const f of flagsOf.get(a.canonical) ?? []) flags.add(f);
    if (c.extraction.confidence < LOW_CONFIDENCE) flags.add("low_confidence");
    const placed = c.geo.geo !== undefined && c.extraction.date !== undefined;
    const item: QueueItem = {
      qid: qidFor((c.articles[0] as Article).canonical),
      created: at,
      articles: c.articles.map(queueArticle),
      extraction: c.extraction,
      geocode: { confidence: c.geo.confidence, ...(c.geo.geo ? { geo: c.geo.geo } : {}), candidates: c.geo.candidates },
      possible_duplicates: placed ? findPossibleDuplicates(c, (index ??= buildPublishedIndex(opts.dataDir))) : [],
      flags: [...flags].sort(),
    };
    const outcome = await writeQueueItem(item, opts.dataDir, { dryRun: opts.dryRun });
    if (outcome === "written") report.queued++;
    else if (outcome === "updated") report.updated++;
  }

  const full: RunLine = {
    ...line,
    extracted: report.extracted,
    notOutage: report.notOutage,
    capped: report.capped,
    queued: report.queued,
    updated: report.updated,
    errors: report.errors,
    tokens: report.tokens,
    model: config.extraction.model,
    ...(report.stopped ? { stopped: report.stopped } : {}),
  };
  if (!opts.dryRun) {
    await appendJsonLines(join(opts.dataDir, "rejected", `${at.slice(0, 7)}.jsonl`), rejected);
    await appendRunLine(opts.dataDir, full);
  }
  return { report, line: full, results, screened };
}

/** One intake run (runIntakeDetailed), reporting its counts. */
export async function runIntake(opts: { since: Date; until: Date; dataDir: string; dryRun?: boolean; now?: Date }, deps: RunDeps): Promise<RunReport> {
  return (await runIntakeDetailed(opts, deps)).report;
}

/** What the CLI works with; tests pass fakes. */
export type IntakeDeps = RunDeps & {
  dataDir: string;
  now?: Date;
  print?: (line: string) => void;
};

/**
 * The CLI: parses the arguments, runs intake, prints a report and returns the exit code: 0, or 1 when a source
 * failed, reading stopped (a bad key) or no story could be read. A plain run appends its line to data/runs/ even
 * then; --dry-run writes nothing, though it still asks the model.
 */
export async function intake(argv: string[], deps: IntakeDeps): Promise<number> {
  const print = deps.print ?? ((line: string) => console.log(line));
  const now = deps.now ?? new Date();
  const args = parseIntakeArgs(argv, now);
  const { config, http, dataDir } = deps;
  const report = (results: SourceResult[]) => {
    for (const r of results) {
      print(`  ${r.name}: ${r.error ? `failed: ${r.error}` : `${r.articles.length} article(s)`}`);
      for (const w of r.warnings ?? []) print(`    ${w}`);
    }
    if (config.feeds.length === 0) print("  feeds: none configured (Google Alerts feed links go in config/intake.json)");
  };
  print(`News sources, ${iso(args.since)} to ${iso(args.until)}${args.dryRun ? " (dry run)" : ""}:`);
  if (args.sourcesOnly) {
    const results = await fetchSources(config, args.since, args.until, http);
    report(results);
    const seen = await loadSeen(dataDir);
    const links = new Set(results.flatMap((r) => r.articles.map((a) => a.canonical)));
    const fresh = [...links].filter((c) => !seen.has(c)).length;
    print(`  total: ${links.size} link(s), ${links.size - fresh} already seen, ${fresh} new`);
    return results.some((r) => r.error) ? 1 : 0;
  }
  const { report: r, results, screened } = await runIntakeDetailed({ since: args.since, until: args.until, dataDir, dryRun: args.dryRun, now }, deps);
  report(results);
  print(`${r.articles} link(s), ${r.fresh} new; the pre-filter dropped ${r.prefiltered}, leaving ${r.groups} story group(s).`);
  for (const d of screened.drops) print(`  dropped: ${d.title} (${d.reason})`);
  for (const g of screened.groups) {
    const first = g[0] as Article;
    if (g.length > 1) print(`  ${g.length} copies: ${g.map((a) => a.domain).join(", ")}: ${first.title}`);
    else if (args.list) print(`  kept: ${first.title} (${first.domain}${first.language && first.language !== "English" ? `, ${first.language}` : ""})`);
  }
  print(`Read ${r.extracted} story group(s): ${r.extracted - r.notOutage} outage(s), ${r.notOutage} not; queued ${r.queued} new item(s), added to ${r.updated}.`);
  if (r.capped) print(`  ${r.capped} story group(s) left unread: maxArticlesPerRun is ${config.extraction.maxArticlesPerRun} (config/intake.json).`);
  for (const e of r.errors) print(`  not read: ${e.message}`);
  if (r.stopped) print(`Stopped reading: ${r.stopped}`);
  const t = r.tokens;
  print(`Tokens: ${t.input} in (${t.cacheRead} from the cache), ${t.output} out.`);
  print(args.dryRun ? "Dry run: nothing written." : "Run logged in data/runs/.");
  const unread = r.errors.length > 0 && r.extracted === 0;
  return results.some((s) => s.error) || r.stopped !== undefined || unread ? 1 : 0;
}

/** The real dependencies. The model client is made at the first story, so --sources-only needs no key. */
export function realDeps(root: string): IntakeDeps {
  const config = loadIntakeConfig();
  const ref = loadReference(join(root, "data/reference"));
  const agent = userAgent(config.siteUrl);
  let llm: AnthropicLlm | undefined;
  return {
    dataDir: join(root, "data"),
    config,
    rules: loadIntakeRules(),
    http: {
      gdelt: makeHttp({
        userAgent: agent,
        minIntervalMs: config.gdelt.minIntervalSeconds * 1000,
        retryAfterMs: config.gdelt.retryAfterSeconds * 1000,
        retries: 4,
      }),
      feeds: makeHttp({ userAgent: agent }),
    },
    llm: { extract: (args) => (llm ??= new AnthropicLlm({ effort: config.extraction.effort })).extract(args) },
    ref,
    gazetteer: () => loadGazetteer(join(root, "data/reference/geonames"), ref.regions),
    overrides: loadOverrides(join(root, "data/overrides/geocode.csv")),
    fetchText: (url) => fetchArticleText(url),
  };
}

async function main(): Promise<void> {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  process.exitCode = await intake(process.argv.slice(2), realDeps(root));
}

if (isMainModule(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error((error as Error).message);
    process.exit(1);
  });
}
