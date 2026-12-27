// npm run post -- --plan [--out <file>] [--now <ISO time>] [--data-dir <dir>]
// T5.1b: what to post to the site's Bluesky account, from the published data, as post.yml's plan job runs it (no
// secrets, no network). The send job (send.ts) checks the plan and posts it.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadReference } from "@oo/schema";
import type { Incident, Reference } from "@oo/schema";
import { longMonth, monthLine } from "../build/monthly.ts";
import { publishedIncidents, readIncidents } from "../build/site-data.ts";
import { buildStats } from "../build/stats.ts";
import type { Published } from "../build/types.ts";
import { isMainModule } from "../main.ts";
import type { External, Facet } from "./bluesky.ts";
import { NoRoomForHeadline, cleanText, clip, linkFacet, postHeader, postText, replyText } from "./text.ts";
import { PlanRefused, checkPlan, loadPostingConfig } from "./send.ts";

/**
 * One post to make. `key` names what is posted: `incident/<id>/`, `monthly/<YYYY-MM>/` or `reply:incident/<id>/`, a
 * reply's `replyTo` being its incident's path.
 */
export type PlannedPost = { key: string; text: string; facets: Facet[]; embed?: External; replyTo?: string };

const DAY_MS = 86_400_000;
/** A retraction is answered while it is this recent (by `updated`). */
const RETRACTED_WITHIN_MS = 30 * DAY_MS;
/** A new outage is posted while its `added` is this recent… */
const ADDED_WITHIN_MS = 3 * DAY_MS;
/** …and only when the outage itself was at most this long before `added`: not a backfill. */
const OUTAGE_BEFORE_ADDED_MS = 7 * DAY_MS;
/** The previous month's line goes out from this day of the month. */
const MONTH_LINE_FROM_DAY = 7;

const time = (s: string | undefined) => (s === undefined ? Number.NaN : Date.parse(s.length === 10 ? `${s}T00:00:00Z` : s));
const card = (uri: string, title: string, description: string): External => ({ $type: "app.bsky.embed.external", external: { uri, title, description } });

/**
 * The posts to make at `now`, in this order: a reply, "Retracted: <reason>", for each incident retracted in the last 30
 * days; the previous month's line with its page, from the 7th; and each published incident a person approved
 * (reviewed_by set and not "auto"), added in the last 3 days, whose outage was at most 7 days before it was added,
 * oldest added first. Whether each was posted already is send.ts's to find out.
 */
export function planPosts(incidents: Incident[], ref: Reference, opts: { now: Date; siteUrl: string; onDrop?: (key: string, why: string) => void }): PlannedPost[] {
  const now = opts.now.getTime();
  const page = (path: string) => new URL(path, opts.siteUrl).href;
  const out: PlannedPost[] = [];
  /**
   * An entry is kept only if it passes send.ts's own checks: one that wouldn't (a headline the cleaning can't save, a
   * place too long for any headline) is dropped alone, with why, so it can't have the whole plan refused for its days.
   */
  const add = (key: string, make: () => PlannedPost) => {
    try {
      const entry = make();
      checkPlan([entry], opts.siteUrl);
      out.push(entry);
    } catch (error) {
      // Only the known failures: anything else is a fault in this code, and fails the plan job.
      if (!(error instanceof PlanRefused || error instanceof NoRoomForHeadline)) throw error;
      opts.onDrop?.(key, error.message);
    }
  };

  const retracted = incidents
    .filter((i) => i.status === "retracted" && now - time(i.updated) <= RETRACTED_WITHIN_MS && time(i.updated) <= now)
    .sort((a, b) => time(a.updated) - time(b.updated) || (a.id < b.id ? -1 : 1));
  for (const i of retracted) {
    const key = `reply:incident/${i.id}/`;
    add(key, () => ({ key, ...replyText(i.retraction_reason ?? "", opts.siteUrl), replyTo: `incident/${i.id}/` }));
  }

  const published = publishedIncidents(incidents.map((incident) => ({ file: "", incident }))) as Published[];
  if (opts.now.getUTCDate() >= MONTH_LINE_FROM_DAY) {
    const previous = new Date(Date.UTC(opts.now.getUTCFullYear(), opts.now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
    const stats = buildStats(published, ref, opts.now.toISOString().slice(0, 10));
    const month = stats.byMonth.find((m) => m.month === previous);
    if (month && month.total > 0) {
      const line = monthLine(month);
      const url = page(`monthly/${previous}/`);
      const text = `${line}\n${url}`;
      add(`monthly/${previous}/`, () => ({ key: `monthly/${previous}/`, text, facets: [linkFacet(text, url)], embed: card(url, longMonth(previous), line) }));
    }
  }

  const fresh = published
    .filter((i) => {
      const added = time(i.added);
      return i.reviewed_by !== undefined && i.reviewed_by !== "auto" && added <= now && now - added <= ADDED_WITHIN_MS && added - time(i.date) <= OUTAGE_BEFORE_ADDED_MS;
    })
    .sort((a, b) => time(a.added) - time(b.added) || (a.id < b.id ? -1 : 1));
  for (const i of fresh) {
    const url = page(`incident/${i.id}/`);
    add(`incident/${i.id}/`, () => {
      const { text, facets } = postText(i, url, ref);
      return { key: `incident/${i.id}/`, text, facets, embed: card(url, clip(cleanText(i.title_en ?? i.title), 300), postHeader(i, ref)) };
    });
  }
  return out;
}

function argValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} needs a value`);
  return value;
}

/** The command: the plan for now (or --now), printed, and written to --out for the send job. */
export function planCli(args: string[], deps: { dataDir: string; print?: (line: string) => void }): number {
  const print = deps.print ?? ((line: string) => console.log(line));
  if (!args.includes("--plan")) {
    print("npm run post makes the plan only (--plan): post.yml's send job posts it (node packages/pipeline/src/post/send.ts <plan.json>).");
    return 1;
  }
  const nowArg = argValue(args, "--now");
  // A time without its zone would be read as this machine's local time.
  if (nowArg !== undefined && !/(?:Z|[+-]\d{2}:\d{2})$/i.test(nowArg)) throw new Error(`--now needs its time zone, e.g. ${nowArg}Z`);
  const now = nowArg ? new Date(nowArg) : new Date();
  if (Number.isNaN(now.getTime())) throw new Error(`--now isn't a time: ${nowArg}`);
  const dataDir = argValue(args, "--data-dir") ?? deps.dataDir;
  const config = loadPostingConfig();
  const ref = loadReference(join(dataDir, "reference"));
  const incidents = readIncidents(dataDir).map((f) => f.incident);
  const dropped: string[] = [];
  const plan = planPosts(incidents, ref, { now, siteUrl: config.siteUrl, onDrop: (key, why) => dropped.push(`- ${key}: dropped, ${why}`) });
  print(`Plan at ${now.toISOString()}: ${plan.length} post(s)${config.enabled ? "" : " (posting is off: config/posting.json)"}.`);
  for (const p of plan) print(`- ${p.key}: ${p.text.split("\n").join(" / ")}`);
  for (const d of dropped) print(d);
  const out = argValue(args, "--out");
  if (out) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify(plan, null, 2)}\n`);
  }
  return 0;
}

if (isMainModule(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  try {
    process.exitCode = planCli(process.argv.slice(2), { dataDir: join(root, "data") });
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
