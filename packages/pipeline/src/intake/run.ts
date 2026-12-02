// npm run intake -- --since 6h [--until <time>] [--dry-run] [--sources-only]
// Finds new outage stories. T3.1 builds the first step, the news sources; the pre-filter, extraction, placing and
// the queue follow in T3.2 to T3.5 (docs/PLAN.md).
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../main.ts";
import { loadIntakeConfig } from "./config.ts";
import type { IntakeConfig } from "./config.ts";
import { makeHttp, userAgent } from "./http.ts";
import { loadSeen } from "./seen.ts";
import { fetchGdelt } from "./sources/gdelt.ts";
import { fetchFeed } from "./sources/rss.ts";
import type { Article, HttpGet } from "./types.ts";

export type IntakeArgs = { since: Date; until: Date; dryRun: boolean; sourcesOnly: boolean };

const UNITS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
const FLAGS = new Set(["--since", "--until", "--dry-run", "--sources-only"]);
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
    if (!FLAGS.has(arg)) throw new Error(`unknown argument "${arg}"; use --since, --until, --dry-run or --sources-only`);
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
  return { since, until, dryRun: argv.includes("--dry-run"), sourcesOnly: argv.includes("--sources-only") };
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

async function main(): Promise<void> {
  const args = parseIntakeArgs(process.argv.slice(2));
  if (!args.sourcesOnly) {
    console.error("Only --sources-only works so far; the rest of intake arrives with T3.2 to T3.5 (docs/PLAN.md).");
    process.exitCode = 2;
    return;
  }
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const config = loadIntakeConfig();
  const agent = userAgent(config.siteUrl);
  const http = {
    gdelt: makeHttp({
      userAgent: agent,
      minIntervalMs: config.gdelt.minIntervalSeconds * 1000,
      retryAfterMs: config.gdelt.retryAfterSeconds * 1000,
      retries: 4,
    }),
    feeds: makeHttp({ userAgent: agent }),
  };
  const results = await fetchSources(config, args.since, args.until, http);
  const seen = await loadSeen(join(root, "data"));
  console.log(`News sources, ${iso(args.since)} to ${iso(args.until)}${args.dryRun ? " (dry run)" : ""}:`);
  for (const r of results) {
    console.log(`  ${r.name}: ${r.error ? `failed: ${r.error}` : `${r.articles.length} article(s)`}`);
    for (const w of r.warnings ?? []) console.log(`    ${w}`);
  }
  if (config.feeds.length === 0) console.log("  feeds: none configured (Google Alerts feed links go in config/intake.json)");
  const links = new Set(results.flatMap((r) => r.articles.map((a) => a.canonical)));
  const fresh = [...links].filter((c) => !seen.has(c)).length;
  console.log(`  total: ${links.size} link(s), ${links.size - fresh} already seen, ${fresh} new`);
  if (results.some((r) => r.error)) process.exitCode = 1;
}

if (isMainModule(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error((error as Error).message);
    process.exit(1);
  });
}
