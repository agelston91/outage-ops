// npm run intake -- --since 6h [--until <time>] [--dry-run] [--sources-only] [--list] [--tips <file>]
// Finds new outage stories and queues them for review (docs/PLAN.md T3.1 to T3.5): the news sources, links already
// seen, the pre-filter and copies of one story; then each story's text, the model's reading, the place, the
// stories of one outage clustered, possible duplicates of published incidents, and the queue. Non-outages go to
// data/rejected/, and every run appends its line to data/runs/.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadReference } from "@oo/schema";
import type { Extraction, Extractor, LeadLine, QueueItem, Reference } from "@oo/schema";
import { loadGazetteer } from "../geo/gazetteer.ts";
import type { Gazetteer } from "../geo/gazetteer.ts";
import { geocode, loadOverrides } from "../geo/geocode.ts";
import type { GeoResult, Override } from "../geo/geocode.ts";
import { leadHttp, leadSource, slugWords } from "../leads/check.ts";
import type { LeadReport } from "../leads/check.ts";
import { LEAD_FLAG, LEAD_SOURCE_NAME, LeadsConfigSchema, appendLeadLines, loadLeadsConfig } from "../leads/eaton.ts";
import type { LeadDeps, LeadsConfig } from "../leads/eaton.ts";
import { isMainModule } from "../main.ts";
import { canonicalUrl } from "./canonical.ts";
import { clusterExtractions } from "./cluster.ts";
import type { Extracted } from "./cluster.ts";
import { loadIntakeConfig } from "./config.ts";
import type { IntakeConfig } from "./config.ts";
import { findPossibleDuplicates } from "./duplicates.ts";
import { ExtractionError, currentExtractor, extractIncident } from "./extract.ts";
import type { Reading } from "./extract.ts";
import { fetchArticleText } from "./fetch-text.ts";
import { makeHttp, userAgent } from "./http.ts";
import { AnthropicLlm, FakeLlm, NO_USAGE, addUsage } from "./llm.ts";
import type { LlmClient, LlmUsage } from "./llm.ts";
import { titleWords } from "./precluster.ts";
import { loadIntakeRules } from "./prefilter.ts";
import type { IntakeRules } from "./prefilter.ts";
import { buildPublishedIndex } from "./published-index.ts";
import type { PublishedIndex } from "./published-index.ts";
import { distinctExtractors, qidFor, readQueue, writeQueueItem } from "./queue.ts";
import { appendJsonLines, appendRunLine, readRunLines, screen } from "./screen.ts";
import type { RunLine, Screened } from "./screen.ts";
import { loadSeen, loadSeenParts } from "./seen.ts";
import { PER_RUN, translateQueue, triedBefore } from "./translate.ts";
import { fetchGdelt } from "./sources/gdelt.ts";
import { fetchFeed } from "./sources/rss.ts";
import { makeGitHubApi, readTips, tipActions } from "./tips.ts";
import type { GitHubApi, Tips } from "./tips.ts";
import type { Article, HttpGet, RejectedLine } from "./types.ts";

/** `tips`: the file the tips' answers go to (T4.4), which the workflow's commit job posts; without it, no tips are read. */
export type IntakeArgs = { since: Date; until: Date; dryRun: boolean; sourcesOnly: boolean; list: boolean; catchUp: boolean; maxMinutes?: number; tips?: string };

const UNITS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
const FLAGS = new Set(["--since", "--until", "--dry-run", "--sources-only", "--list", "--catch-up", "--max-minutes", "--tips"]);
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
    if (!FLAGS.has(arg)) throw new Error(`unknown argument "${arg}"; use --since, --until, --dry-run, --sources-only, --list, --catch-up, --max-minutes or --tips`);
    if (arg === "--since" || arg === "--until" || arg === "--max-minutes" || arg === "--tips") {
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
  const minutes = values.get("--max-minutes");
  if (minutes !== undefined && !(/^\d+$/.test(minutes) && Number(minutes) > 0)) throw new Error(`--max-minutes: "${minutes}" is not a whole number of minutes`);
  return {
    since,
    until,
    dryRun: argv.includes("--dry-run"),
    sourcesOnly: argv.includes("--sources-only"),
    list: argv.includes("--list"),
    catchUp: argv.includes("--catch-up"),
    ...(minutes !== undefined ? { maxMinutes: Number(minutes) } : {}),
    ...(values.has("--tips") ? { tips: values.get("--tips") as string } : {}),
  };
}

/**
 * A source's articles, its warnings (parts of the window that failed, windows still full), or why it failed. `since`
 * is where its window started, when that wasn't the run's own start (a GDELT query catching up).
 */
export type SourceResult = { name: string; articles: Article[]; since?: Date; warnings?: string[]; error?: string };

/** How far before the window a feed item may be dated: alerts often list a story a day or two after it ran. */
export const FEED_LOOKBACK_MS = 3 * 86_400_000;

/**
 * Every configured source for the window, one at a time. A failing source is reported, not fatal. Feeds hold their
 * latest items whatever the window, so an item is kept when it is undated or dated from three days before `since`
 * to `until`; repeats are loadSeen's job. `starts` gives a GDELT query an earlier start of its own (catchUpStarts).
 */
export async function fetchSources(
  config: IntakeConfig,
  since: Date,
  until: Date,
  http: { gdelt: HttpGet; feeds: HttpGet },
  starts: Map<string, Date> = new Map(),
): Promise<SourceResult[]> {
  const results: SourceResult[] = [];
  for (const q of config.gdelt.queries) {
    const warnings: string[] = [];
    const start = starts.get(q.name);
    const own = start && start < since ? { since: start } : {};
    try {
      const articles = await fetchGdelt(q.query, own.since ?? since, until, http.gdelt, (m) => warnings.push(m));
      results.push({ name: q.name, articles, ...own, ...(warnings.length ? { warnings } : {}) });
    } catch (error) {
      results.push({ name: q.name, articles: [], ...own, ...(warnings.length ? { warnings } : {}), error: (error as Error).message });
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
  /** Earlier starts for some GDELT queries (catchUpStarts). */
  starts?: Map<string, Date>;
  /** Readers' tips (T4.4, readTips): a source of their own, listed first, so a tip wins its link. */
  tips?: () => Promise<Article[]>;
};

/**
 * Every step before the model: the sources, links already seen, the pre-filter and copies of one story, and the
 * run's line with its drops and their reasons. Nothing is written: the caller appends the line once, at the end of
 * the run, so the later steps (T3.4, T3.5) can add what they did to it first.
 */
export async function screenSources(opts: ScreenOptions): Promise<{ results: SourceResult[]; screened: Screened; line: RunLine }> {
  const fetched = await fetchSources(opts.config, opts.since, opts.until, opts.http, opts.starts);
  const results = opts.tips ? [await tipSource(opts.tips), ...fetched] : fetched;
  const { seen, modelOnly } = await loadSeenParts(opts.dataDir);
  const screened = screen(
    results.flatMap((r) => r.articles),
    seen,
    opts.rules,
    modelOnly,
  );
  const line: RunLine = {
    at: iso(opts.now ?? new Date()),
    since: iso(opts.since),
    until: iso(opts.until),
    sources: results.map((r) => ({
      name: r.name,
      articles: r.articles.length,
      ...(r.since ? { since: iso(r.since) } : {}),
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

/** The tips as a source: their articles, or why they couldn't be read. */
async function tipSource(tips: () => Promise<Article[]>): Promise<SourceResult> {
  try {
    return { name: "tips", articles: await tips() };
  } catch (error) {
    return { name: "tips", articles: [], error: (error as Error).message };
  }
}
const hasTip = (group: Article[]) => group.some((a) => a.via === "tip");

/** What a run reports, and what its line in data/runs/ records. */
export type RunReport = {
  articles: number;
  fresh: number;
  prefiltered: number;
  groups: number;
  /** Stories the model read; of them, not outages. */
  extracted: number;
  notOutage: number;
  /** Stories the model declined to read: logged as rejected (model:declined), so no later run pays for them again. */
  declined: number;
  /** Queue items written new, and open ones that gained articles. */
  queued: number;
  updated: number;
  /**
   * Story groups left unread by maxArticlesPerRun or the monthly token budget. They are not marked seen, so a later
   * run that meets them reads them; with --catch-up, later runs ask GDELT for their window again.
   */
  capped: number;
  errors: { url: string; message: string }[];
  tokens: LlmUsage;
  /** Why reading stopped early: a bad key, no access, an unexpected error. */
  stopped?: string;
  /** Why reading was cut short without an error: the month's token budget was spent. */
  skipped?: string;
  /**
   * Queue items whose English this run filled in after reading (translate:queue, at most PER_RUN: items read before
   * extract-v2, leads and items that joined a lead), and the items it couldn't answer for. Neither fails the run.
   */
  translated?: number;
  translateErrors?: { qid: string; message: string }[];
  /** Items asked about that got no English: later runs ask them after the others (translateQueue's `tried`). */
  untranslated?: string[];
};

/** "2026-01" → "2025-12". */
const monthBefore = (month: string) => {
  const [y = 0, m = 1] = month.split("-").map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
};
const spentIn = (lines: RunLine[]) => lines.reduce((sum, l) => sum + (l.tokens?.input ?? 0) + (l.tokens?.output ?? 0), 0);
/** The tokens this month's earlier runs spent. */
const spent0 = (past: RunLine[], month: string) => spentIn(past.filter((l) => typeof l.at === "string" && l.at.startsWith(month)));

/** The tokens (input, cached or not, plus output) the runs logged in data/runs/<month>.jsonl spent. */
export async function tokensInMonth(dataDir: string, month: string): Promise<number> {
  return spentIn(await readRunLines(dataDir, [month]));
}

/** The farthest back a GDELT query catches up: three days, as far as feeds look back. */
export const CATCH_UP_MAX_MS = 3 * 86_400_000;
/** Runs in a row a source may fail before a run fails for it: two days of six-hourly runs. */
export const SOURCE_DOWN_RUNS = 8;

/** A run that read every story it found: none left by the cap, the budget or the time limit, none failed, none stopped. */
const readEverything = (l: RunLine) => !l.stopped && !l.skipped && !(l.capped ?? 0) && !(l.errors?.length);

/**
 * For --catch-up: where each GDELT query's window should start. A window is done once a run that read every story it
 * found had the query answer for it in full (no error, no warning). A query whose last done window ended before the
 * run's own start starts there instead, less windowOverlapHours, and never more than three days back. So a window
 * GDELT refused, a run that was late or never ran, and stories left unread by the cap or the budget are asked for
 * again; stories already met are skipped as usual.
 */
export function catchUpStarts(lines: RunLine[], config: IntakeConfig, now: Date, since: Date): Map<string, Date> {
  const floor = now.getTime() - CATCH_UP_MAX_MS;
  const overlap = config.windowOverlapHours * 3_600_000;
  const starts = new Map<string, Date>();
  for (const q of config.gdelt.queries) {
    const done = lines
      .filter((l) => readEverything(l) && l.sources.some((s) => s.name === q.name && !s.error && !s.warnings?.length))
      .map((l) => l.until)
      .sort()
      .pop();
    if (!done) continue;
    const start = Math.max(floor, Date.parse(done) - overlap);
    if (start < since.getTime()) starts.set(q.name, new Date(start));
  }
  return starts;
}

/** Sources that failed on each of their last SOURCE_DOWN_RUNS runs, this one included: down, not just unlucky. */
export function sourcesDown(past: RunLine[], current: RunLine, runs = SOURCE_DOWN_RUNS): string[] {
  const all = [...past, current];
  return current.sources
    .filter((s) => s.error)
    .map((s) => s.name)
    .filter((name) => {
      const own = all.filter((l) => l.sources.some((s) => s.name === name)).slice(-runs);
      return own.length >= runs && own.every((l) => l.sources.some((s) => s.name === name && s.error));
    });
}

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
  /**
   * The Eaton backfill's leads (T5.6): the source runs only while config/leads.json has its rights entry. `config` may
   * be a loader, called inside the run, so a broken file costs the leads (listed with its error), never the run.
   */
  leads?: { deps: Omit<LeadDeps, "config"> & { config: LeadsConfig | (() => LeadsConfig) }; xlsxPath?: string };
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

/**
 * The first copy of a story whose page reads, with its text; the first copy with none when no page does. A page that
 * throws while fetched or parsed counts as unreadable: it costs that story its text, not the run.
 */
async function readable(group: Article[], fetchText: RunDeps["fetchText"]): Promise<{ article: Article; text?: string }> {
  for (const article of group.slice(0, TEXT_TRIES)) {
    let text: string | undefined;
    try {
      text = await fetchText(article.url);
    } catch {
      text = undefined;
    }
    if (text !== undefined) return { article, text };
  }
  return { article: group[0] as Article };
}

/** Two headlines with the same words (titleWords). */
const sameWords = (x: Set<string>, y: Set<string>) => x.size === y.size && [...x].every((w) => y.has(w));

/** An article as the queue stores it, with its headline's English when the reading gave one (absent: not checked). */
const queueArticle = (a: Article, titleEn?: string | null): QueueItem["articles"][number] => ({
  url: a.url,
  canonical: a.canonical,
  title: a.title,
  ...(titleEn !== undefined ? { title_en: titleEn } : {}),
  publisher: a.domain,
  ...(a.published ? { published: a.published } : {}),
  via: a.via,
});

/** `deadline` (milliseconds since 1970): no story is started after it, so a run ends, and logs its line, in time. */
export type RunOptions = { since: Date; until: Date; dataDir: string; dryRun?: boolean; now?: Date; catchUp?: boolean; deadline?: number; tips?: () => Promise<Article[]> };

/**
 * runIntake's report, with the screening's details for the CLI to print, the month's tokens against its budget, and
 * the sources that have failed on each of their last SOURCE_DOWN_RUNS runs.
 */
export type RunDetails = {
  report: RunReport;
  line: RunLine;
  results: SourceResult[];
  screened: Screened;
  monthTokens: number;
  budget: number;
  down: string[];
  /** Every link of a queue item this run wrote or added to (none in a dry run): the tips it answers "queued". */
  queuedLinks: Set<string>;
  /** Tips whose story the model declined to read: left open for a person. */
  declinedTips: Set<string>;
};

/**
 * One intake run over a window: the screening (screenSources), then each story group read once (its first readable
 * copy; at most maxArticlesPerRun groups, and none once the month's token budget is spent), placed, clustered with
 * the other stories of its outage and checked against published incidents, then queued. Safe to re-run: every link
 * queued or rejected is seen next time. A story the model can't read is an error and stays unseen; one it declines is
 * rejected; a fatal error (a bad key) stops reading. Whatever happens after the screening, the run's line is logged
 * with the tokens spent before an unexpected error is passed on. --dry-run writes nothing.
 */
export async function runIntakeDetailed(opts: RunOptions, deps: RunDeps): Promise<RunDetails> {
  const now = opts.now ?? new Date();
  const at = iso(now);
  const month = at.slice(0, 7);
  const { config } = deps;
  const past = await readRunLines(opts.dataDir, [monthBefore(month), month]);
  const starts = opts.catchUp ? catchUpStarts(past, config, now, opts.since) : new Map<string, Date>();
  const { results, screened, line } = await screenSources({ config, rules: deps.rules, dataDir: opts.dataDir, since: opts.since, until: opts.until, http: deps.http, now, starts, ...(opts.tips ? { tips: opts.tips } : {}) });
  const budget = config.extraction.monthlyTokenBudget;
  const spentBefore = spent0(past, month);

  // The Eaton leads (T5.6), read after every news group. A lead gets an intake line once it has been read, dropped or
  // found seen; one left unread (the cap, the budget, the time limit, a read error) gets none and is checked again.
  const leadLines: LeadLine[] = [];
  const leadKeys = new Map<string, string[]>();
  const leadGroups: Article[][] = [];
  let leadReport: LeadReport | undefined;
  let leadError: string | undefined;
  let leadArticles = 0;
  let leadDeps: LeadDeps | undefined;
  if (deps.leads) {
    try {
      const c = deps.leads.deps.config;
      leadDeps = { ...deps.leads.deps, config: typeof c === "function" ? c() : c };
    } catch (error) {
      leadError = (error as Error).message;
    }
  }
  const leadsOn = Boolean(leadDeps?.config.rights);
  if (deps.leads && leadDeps?.config.rights) {
    if (spentBefore >= budget) leadReport = { checked: 0, live: 0, archived: 0, dead: 0, retry: 0, stopped: "the month's token budget is spent: no lead checked" };
    else {
      try {
        const found = await leadSource({ dataDir: opts.dataDir, now, ...(deps.leads.xlsxPath ? { xlsxPath: deps.leads.xlsxPath } : {}) }, leadDeps);
        leadReport = found.report;
        leadLines.push(...found.lines);
        leadArticles = found.articles.length;
        for (const { key, article } of found.articles) leadKeys.set(article.canonical, [...(leadKeys.get(article.canonical) ?? []), key]);
        const seen = await loadSeen(opts.dataDir);
        for (const group of screened.groups) for (const a of group) seen.add(a.canonical);
        const leads = screen(found.articles.map((f) => f.article), seen, deps.rules);
        const kept = new Set(leads.groups.flat().map((a) => a.canonical));
        const dropped = new Set(leads.drops.map((d) => d.canonical));
        for (const [canonical, keys] of leadKeys) {
          if (kept.has(canonical)) continue;
          for (const key of keys) leadLines.push({ at, key, status: "intake", reason: dropped.has(canonical) ? "dropped by the pre-filter" : "its link was seen already" });
        }
        leadGroups.push(...leads.groups);
      } catch (error) {
        leadError = (error as Error).message;
      }
    }
  }
  // Readers' tips first, so maxArticlesPerRun never leaves one waiting behind the news; the leads after every news group.
  const allGroups = [...screened.groups.filter(hasTip), ...screened.groups.filter((g) => !hasTip(g)), ...leadGroups];
  const toRead = allGroups.slice(0, config.extraction.maxArticlesPerRun);
  const queuedLinks = new Set<string>();
  const declinedTips = new Set<string>();
  const report: RunReport = {
    articles: line.articles,
    fresh: line.fresh,
    prefiltered: line.prefiltered,
    groups: line.groups,
    extracted: 0,
    notOutage: 0,
    declined: 0,
    queued: 0,
    updated: 0,
    capped: 0,
    errors: [],
    tokens: NO_USAGE,
  };
  const spent = () => spentBefore + report.tokens.input + report.tokens.output;
  /**
   * The intake lines of the leads in a group intake has read. They wait until the queue is written: a run that fails
   * in between writes none, so those leads are checked again.
   */
  const pendingLeadLines: LeadLine[] = [];
  const leadsRead = (group: Article[]) => {
    for (const a of group) for (const key of leadKeys.get(a.canonical) ?? []) pendingLeadLines.push({ at, key, status: "intake" });
  };

  let gz: Gazetteer | undefined;
  const placeOf = (p: Extraction["place"]): GeoResult =>
    p.country ? geocode({ ...p, country: p.country }, (gz ??= deps.gazetteer()), deps.overrides) : { confidence: "none", candidates: [], reason: "no country given" };
  const timeZoneOf = (p: Extraction["place"]) => (p.country ? placeOf(p).timeZone : undefined);

  const read: Extracted[] = [];
  const flagsOf = new Map<string, string[]>();
  /** Which setup read each article's story: the model that answered, the effort and the prompt as sent. */
  const readerOf = new Map<string, Extractor>();
  /** Each article's headline in English from its reading: null when English; no entry when the reading gave none. */
  const titleEnOf = new Map<string, string | null>();
  const rejected: RejectedLine[] = [];
  let attempted = 0;
  let failure: { error: unknown } | undefined;
  try {
    // A queue file that doesn't parse would stop the run at its first write, after the model calls: find out first.
    if (toRead.length > 0) await readQueue(opts.dataDir);
    for (const group of toRead) {
      if (spent() >= budget) {
        report.skipped = `monthly token budget: ${spent()} of ${budget} tokens used in ${month} (config/intake.json)`;
        break;
      }
      if (opts.deadline !== undefined && Date.now() >= opts.deadline) {
        report.skipped = `time limit: no story started after ${iso(new Date(opts.deadline))} (--max-minutes)`;
        break;
      }
      attempted++;
      const { article, text } = await readable(group, deps.fetchText);
      // A copy whose headline has the read one's words (titleWords: "3,000" and "3000", "high - school", title case
      // and curly quotes alike) gets the read one's English; each other distinct headline goes in the same call for
      // its own, so no headline of an item read here is left unchecked.
      const readWords = titleWords(article);
      const others: Article[] = [];
      for (const a of group) {
        const words = titleWords(a);
        if (!sameWords(words, readWords) && !others.some((o) => sameWords(titleWords(o), words))) others.push(a);
      }
      try {
        const input = {
          url: article.url,
          title: article.title,
          domain: article.domain,
          ...(text !== undefined ? { text } : {}),
          ...(article.published ? { published: article.published } : {}),
          otherTitles: others.map((o) => o.title),
        };
        const r = await extractIncident(input, deps.llm, deps.ref, { model: config.extraction.model, timeZoneOf });
        report.tokens = addUsage(report.tokens, r.usage);
        report.extracted++;
        leadsRead(group);
        // A tip is queued all the same, flagged, so its reader's "queued for review" is true and a person decides.
        const tipNotOutage = !r.extraction.is_power_outage && hasTip(group);
        if (!r.extraction.is_power_outage) {
          report.notOutage++;
          if (!tipNotOutage) {
            for (const a of group) rejected.push({ canonical: a.canonical, url: a.url, title: a.title, reason: "model:not_outage", at });
            continue;
          }
        }
        const geo = placeOf(r.extraction.place);
        for (const a of group) {
          const words = titleWords(a);
          const like = sameWords(words, readWords) ? undefined : others.find((o) => sameWords(titleWords(o), words));
          const en = like === undefined ? r.titleEn : r.titlesEn.get(like.title);
          if (en !== undefined) titleEnOf.set(a.canonical, en);
          read.push({ article: a, extraction: r.extraction, geo });
          // A tip read again because a model had ruled its link out before says so (T4.4).
          const again = hasTip(group) && group.some((g) => screened.rereadTips.has(g.canonical)) ? ["tip_rejected_before"] : [];
          flagsOf.set(a.canonical, [...r.flags, ...(tipNotOutage ? ["tip_not_outage"] : []), ...again, ...(a.via === "lead" && leadKeys.has(a.canonical) ? [LEAD_FLAG] : [])]);
          // The setup T5.2 counts by, with the model that answered (a fallback model's reading is never counted).
          readerOf.set(a.canonical, { ...currentExtractor(config, deps.ref), model: r.model });
        }
      } catch (error) {
        if (!(error instanceof ExtractionError)) throw error;
        report.tokens = addUsage(report.tokens, error.usage);
        if (error.declined) {
          // The model and its fallback refused this article; reading it again would cost the same and end the same.
          report.declined++;
          leadsRead(group);
          for (const a of group) rejected.push({ canonical: a.canonical, url: a.url, title: a.title, reason: "model:declined", at });
          // A tip can't be queued without a reading: its issue is left open for a person (tipActions: declined).
          for (const a of group) if (a.via === "tip") declinedTips.add(a.canonical);
          continue;
        }
        report.errors.push({ url: article.url, message: error.message });
        if (error.fatal) {
          report.stopped = error.message;
          break;
        }
      }
    }
    // Leads come after every news group: capped counts news only (GDELT's catch-up reads it), unread leads apart.
    const reached = report.skipped ? attempted : toRead.length;
    report.capped = Math.max(0, screened.groups.length - reached);
    if (leadReport) leadReport.unread = Math.max(0, leadGroups.length - Math.max(0, reached - screened.groups.length));

    let index: PublishedIndex | undefined;
    for (const c of clusterExtractions(read)) {
      const flags = new Set(geocodeFlags(c.geo));
      for (const a of c.articles) for (const f of flagsOf.get(a.canonical) ?? []) flags.add(f);
      if (c.extraction.confidence < LOW_CONFIDENCE) flags.add("low_confidence");
      const placed = c.geo.geo !== undefined && c.extraction.date !== undefined;
      const item: QueueItem = {
        qid: qidFor((c.articles[0] as Article).canonical),
        created: at,
        articles: c.articles.map((a) => queueArticle(a, titleEnOf.get(a.canonical))),
        extractors: distinctExtractors(c.articles.map((a) => readerOf.get(a.canonical))),
        extraction: c.extraction,
        geocode: { confidence: c.geo.confidence, ...(c.geo.geo ? { geo: c.geo.geo } : {}), candidates: c.geo.candidates },
        possible_duplicates: placed ? findPossibleDuplicates(c, (index ??= buildPublishedIndex(opts.dataDir))) : [],
        flags: [...flags].sort(),
      };
      const outcome = await writeQueueItem(item, opts.dataDir, { dryRun: opts.dryRun });
      if (outcome === "written") report.queued++;
      else if (outcome === "updated") report.updated++;
      if (!opts.dryRun && (outcome === "written" || outcome === "updated")) for (const a of item.articles) queuedLinks.add(a.canonical);
    }
    leadLines.push(...pendingLeadLines);
    // The English of what is still unchecked (items read before extract-v2, leads, items that joined a lead), at most
    // PER_RUN items a run, so the waiting queue fills on its own; items earlier runs got no English for go last. Not in
    // a dry run, after a bad key, once the month's budget is spent, or past the deadline (none is started after it).
    const timeUp = opts.deadline !== undefined && Date.now() >= opts.deadline;
    if (!opts.dryRun && report.stopped === undefined && spent() < budget && !timeUp) {
      const t = await translateQueue(opts.dataDir, deps.llm, {
        model: config.extraction.model,
        effort: config.extraction.effort,
        limit: PER_RUN,
        tried: await triedBefore(opts.dataDir, now),
        ...(opts.deadline !== undefined ? { deadline: opts.deadline } : {}),
      });
      report.tokens = addUsage(report.tokens, t.usage);
      if (t.changed) report.translated = t.changed;
      if (t.errors.length) report.translateErrors = t.errors;
      if (t.untranslated.length) report.untranslated = t.untranslated;
      if (t.stopped) report.stopped = `translate:queue: ${t.stopped}`;
    }
  } catch (error) {
    failure = { error };
    report.stopped ??= (error as Error).message ?? String(error);
  }

  const full: RunLine = {
    ...line,
    ...(leadsOn || leadError
      ? { sources: [...line.sources, { name: LEAD_SOURCE_NAME, articles: leadArticles, ...(leadError ? { error: leadError } : {}) }], ...(leadReport ? { leads: leadReport } : {}) }
      : {}),
    extracted: report.extracted,
    notOutage: report.notOutage,
    declined: report.declined,
    capped: report.capped,
    queued: report.queued,
    updated: report.updated,
    errors: report.errors,
    tokens: report.tokens,
    model: config.extraction.model,
    ...(report.stopped ? { stopped: report.stopped } : {}),
    ...(report.skipped ? { skipped: report.skipped } : {}),
    ...(report.translated ? { translated: report.translated } : {}),
    ...(report.untranslated ? { untranslated: report.untranslated } : {}),
  };
  if (!opts.dryRun) {
    await appendLeadLines(opts.dataDir, leadLines);
    await appendJsonLines(join(opts.dataDir, "rejected", `${month}.jsonl`), rejected);
    await appendRunLine(opts.dataDir, full);
  }
  if (failure) throw failure.error;
  return { report, line: full, results, screened, monthTokens: spent(), budget, down: sourcesDown(past, full), queuedLinks, declinedTips };
}

/** One intake run (runIntakeDetailed), reporting its counts. */
export async function runIntake(opts: RunOptions, deps: RunDeps): Promise<RunReport> {
  return (await runIntakeDetailed(opts, deps)).report;
}

/** What the CLI works with; tests pass fakes. */
export type IntakeDeps = RunDeps & {
  dataDir: string;
  /** The repository's issues, for --tips: from GITHUB_REPOSITORY and GITHUB_TOKEN in realDeps. */
  github?: () => GitHubApi;
  now?: Date;
  print?: (line: string) => void;
};

/**
 * The CLI: parses the arguments, runs intake, prints a report and returns the exit code: 0, or 1 when every source
 * failed, reading stopped (a bad key) or no story could be read. A source failing while others answer is printed
 * and logged, not a failure. A plain run appends its line to data/runs/ whatever happened; --dry-run writes
 * nothing, though it still asks the model.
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
    return allFailed(results) ? 1 : 0;
  }
  let tips: Tips | undefined;
  const readTipsNow = async () => {
    const gh = deps.github?.();
    if (!gh) throw new Error("--tips needs GITHUB_REPOSITORY (owner/name) and GITHUB_TOKEN, with permission to read issues");
    tips = await readTips(gh, now);
    return tips.articles;
  };
  const { report: r, line, results, screened, monthTokens, budget, down, queuedLinks, declinedTips } = await runIntakeDetailed(
    {
      since: args.since,
      until: args.until,
      dataDir,
      dryRun: args.dryRun,
      now,
      catchUp: args.catchUp,
      ...(args.maxMinutes ? { deadline: Date.now() + args.maxMinutes * 60_000 } : {}),
      ...(args.tips ? { tips: readTipsNow } : {}),
    },
    deps,
  );
  report(results);
  for (const s of results) if (s.since) print(`  ${s.name} caught up from ${iso(s.since)}`);
  print(`${r.articles} link(s), ${r.fresh} new; the pre-filter dropped ${r.prefiltered}, leaving ${r.groups} story group(s).`);
  for (const d of screened.drops) print(`  dropped: ${d.title} (${d.reason})`);
  for (const g of screened.groups) {
    const first = g[0] as Article;
    if (g.length > 1) print(`  ${g.length} copies: ${g.map((a) => a.domain).join(", ")}: ${first.title}`);
    else if (args.list) print(`  kept: ${first.title} (${first.domain}${first.language && first.language !== "English" ? `, ${first.language}` : ""})`);
  }
  print(`Read ${r.extracted} story group(s): ${r.extracted - r.notOutage} outage(s), ${r.notOutage} not; queued ${r.queued} new item(s), added to ${r.updated}.`);
  if (r.declined) print(`  ${r.declined} story group(s) the model declined to read, logged as rejected.`);
  const leads = line.leads;
  const leadSourceLine = line.sources.find((s) => s.name === LEAD_SOURCE_NAME);
  if (leads) {
    print(`Leads (${LEAD_SOURCE_NAME}): checked ${leads.checked}: ${leads.live} live, handed to intake; ${leads.archived} with only a copy, for the desk's L; ${leads.dead} dead; ${leads.retry} to try again${leads.unanswered ? `; ${leads.unanswered} without an answer from the availability API` : ""}.${leads.stopped ? ` Stopped: ${leads.stopped}.` : ""}`);
  }
  if (leadSourceLine?.error) print(`Leads failed: ${leadSourceLine.error}`);
  if (r.skipped) print(`  Reading stopped: ${r.skipped}. ${r.capped} story group(s) left unread for a later run.`);
  else if (r.capped) print(`  ${r.capped} story group(s) left unread: maxArticlesPerRun is ${config.extraction.maxArticlesPerRun} (config/intake.json).`);
  for (const e of r.errors) print(`  not read: ${e.message}`);
  if (r.translated) print(`Filled in the English of ${r.translated} queue item(s) that had none (translate:queue).`);
  for (const e of r.translateErrors ?? []) print(`  no English for ${e.qid}: ${e.message}`);
  if (r.stopped) print(`Stopped reading: ${r.stopped}`);
  const t = r.tokens;
  print(`Tokens: ${t.input} in (${t.cacheRead} from the cache), ${t.output} out; ${monthTokens} of this month's ${budget}.`);
  if (args.tips && tips) {
    // A tip whose story failed to read on TIP_MAX_FAILURES runs (this one included) is left for a person, like one declined.
    const failures = new Map<string, number>();
    const month = iso(now).slice(0, 7);
    for (const l of await readRunLines(dataDir, [monthBefore(month), month])) {
      for (const e of l.errors ?? []) {
        let c: string;
        try {
          c = canonicalUrl(e.url);
        } catch {
          continue;
        }
        if (tips.issuesOf.has(c)) failures.set(c, (failures.get(c) ?? 0) + 1);
      }
    }
    const actions = tipActions(tips, new Set(screened.groups.flat().map((a) => a.canonical)), queuedLinks, declinedTips, failures);
    const count = (kind: string) => actions.filter((a) => a.kind === kind).length;
    print(
      `Tips: ${tips.articles.length} with a link; ${count("queued")} queued, ${count("known")} already known, ${count("declined")} left for a person, ${count("needs_link")} to ask for a link, ${count("stale")} closed for want of one.` +
        (tips.waiting ? ` ${tips.waiting} more wait for later runs.` : ""),
    );
    // Issue numbers and fixed kinds only: the commit job posts the words.
    if (!args.dryRun) {
      mkdirSync(dirname(args.tips), { recursive: true });
      writeFileSync(args.tips, `${JSON.stringify(actions)}\n`);
    }
  }
  print(args.dryRun ? "Dry run: nothing written." : "Run logged in data/runs/.");
  for (const name of down) print(`${name} has failed on each of the last ${SOURCE_DOWN_RUNS} runs: is it down, or has it changed?`);
  const unread = r.errors.length > 0 && r.extracted === 0;
  return allFailed(results) || r.stopped !== undefined || unread || down.length > 0 ? 1 : 0;
}

/**
 * Every source failed, so the run found nothing at all. One source failing while others answer is logged in the
 * run line but isn't a failed run: GDELT refuses GitHub's runners part of the time (T3.6).
 */
const allFailed = (results: SourceResult[]) => results.length > 0 && results.every((s) => s.error !== undefined);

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
    github: () => {
      const repo = process.env.GITHUB_REPOSITORY;
      const token = process.env.GITHUB_TOKEN;
      // A reader picks a tip's link, and intake fetches it: from a home computer, that could reach the home network.
      if (process.env.GITHUB_ACTIONS !== "true") throw new Error("--tips runs only in the Intake workflow on GitHub: a reader's link fetched from your own computer could reach your local network");
      if (!repo || !token) throw new Error("--tips needs GITHUB_REPOSITORY (owner/name) and GITHUB_TOKEN, with permission to read issues");
      return makeGitHubApi(repo, token, makeHttp({ userAgent: agent }));
    },
    leads: { deps: { config: () => loadLeadsConfig(join(root, "config/leads.json")), ref, http: leadHttp(agent) } },
  };
}

/**
 * The leads' canned web for the fake run: of the leads checked, the first page reads as its story (its title is its
 * link's words), the second is gone but has a copy, the third is gone with none. A test rights entry turns them on.
 */
function fakeLeads(real: IntakeDeps): IntakeDeps["leads"] {
  let pages = 0;
  let lookups = 0;
  const config = { ...LeadsConfigSchema.parse({}), rights: { decided: "2026-12-03", note: "test entry for OO_FAKE_SOURCES" }, maxChecksPerRun: 3 };
  return {
    deps: {
      config,
      ref: real.ref,
      http: {
        pages: async (url) => {
          pages++;
          if (pages > 1) return new Response("gone", { status: 404, headers: { "content-type": "text/html" } });
          const res = new Response(`<html><head><title>${slugWords(url).join(" ")}</title></head><body></body></html>`, { headers: { "content-type": "text/html" } });
          Object.defineProperty(res, "url", { value: url });
          return res;
        },
        wayback: async () => {
          lookups++;
          const closest = lookups === 1 ? { closest: { available: true, status: "200", timestamp: "20090101000000", url: "x" } } : {};
          return new Response(JSON.stringify({ archived_snapshots: closest }), { headers: { "content-type": "application/json" } });
        },
      },
    },
  };
}

/** What the fake model says about every story: a squirrel outage in Omaha, placed with the mini gazetteer. */
const CANNED: Reading = {
  is_power_outage: true,
  cause: "animal",
  agent: "squirrel",
  date_basis: "published",
  place: { city: "Omaha", region: "NE", country: "US" },
  customers: null,
  duration_min: null,
  targets: [],
  fire: false,
  confidence: 0.9,
  title_en: null,
  titles_en: [],
  evidence: [],
};

/**
 * Recorded sources and a canned model, for CI (OO_FAKE_SOURCES=1): GDELT answers with test/fixtures/gdelt-artlist.json,
 * every feed with google-alert-real.xml, pages with nothing, the model with CANNED, and places come from the mini
 * gazetteer. No network and no key, and a fresh data folder in the system's temp folder: nothing in data/ is read
 * or written, with or without --dry-run.
 */
export function fakeDeps(root: string): IntakeDeps {
  const real = realDeps(root);
  const fixtures = join(root, "packages/pipeline/test/fixtures");
  const gdelt = readFileSync(join(fixtures, "gdelt-artlist.json"), "utf8");
  const feed = readFileSync(join(fixtures, "google-alert-real.xml"), "utf8");
  // A data folder of its own, so a fake run never writes to data/ and never counts this month's real budget.
  const dataDir = mkdtempSync(join(tmpdir(), "oo-fake-intake-"));
  mkdirSync(join(dataDir, "reference"));
  for (const name of ["agents", "targets", "countries", "regions"]) copyFileSync(join(root, "data/reference", `${name}.json`), join(dataDir, "reference", `${name}.json`));
  return {
    ...real,
    dataDir,
    http: { gdelt: async () => new Response(gdelt), feeds: async () => new Response(feed) },
    llm: new FakeLlm([CANNED], { repeat: true }),
    gazetteer: () => loadGazetteer(join(fixtures, "geonames-mini"), real.ref.regions),
    fetchText: async () => undefined,
    leads: fakeLeads(real),
  };
}

async function main(): Promise<void> {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const fake = process.env.OO_FAKE_SOURCES === "1";
  if (fake) console.log("OO_FAKE_SOURCES=1: recorded sources and a canned model, no network.");
  process.exitCode = await intake(process.argv.slice(2), fake ? fakeDeps(root) : realDeps(root));
}

if (isMainModule(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error((error as Error).message);
    process.exit(1);
  });
}
