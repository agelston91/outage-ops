// A lead's check and intake's `eaton-leads` source (docs/PLAN.md T5.6). A lead is live when its page still reads as
// the story; otherwise the Wayback Machine's availability API is asked for a copy near its date. Only the link and
// archive.org/wayback/available are asked: a scheduled check never opens a web.archive.org page.
import { checkAvailability, WaybackBusy } from "../archive/wayback.ts";
import { canonicalUrl, domainOf } from "../intake/canonical.ts";
import { BlockedAddress, makeGuardedFetch } from "../intake/guard.ts";
import type { GuardOptions } from "../intake/guard.ts";
import { makeHttp } from "../intake/http.ts";
import type { Article, HttpGet } from "../intake/types.ts";
import { openWork } from "../workload.ts";
import {
  EATON_XLSX,
  broughtToday,
  buildLeads,
  knownIndex,
  leadStates,
  parseEatonRows,
  readLeadLines,
} from "./eaton.ts";
import type { Lead, LeadDeps, LeadState } from "./eaton.ts";
import type { LeadLine } from "@oo/schema";

export type LeadCheck =
  | { status: "live"; url: string; title: string; published?: string }
  | { status: "archived"; snapshotUrl: string; timestamp: string }
  | { status: "dead" | "retry"; reason: string; busy?: true };

export type LeadReport = { checked: number; live: number; archived: number; dead: number; retry: number; stopped?: string };

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", nbsp: " " };
const decode = (s: string) => s.replace(/&(#?\w+);/g, (m, e: string) => ENTITY[e] ?? (/^#\d+$/.test(e) ? String.fromCodePoint(Number(e.slice(1))) : m));
const clean = (s: string) => decode(s).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();

/** A meta tag's content (property or name), found with linear scans: a page is someone else's text. */
function metaContent(html: string, key: string): string | undefined {
  const lower = html.toLowerCase();
  let i = 0;
  for (;;) {
    const at = lower.indexOf("<meta", i);
    if (at === -1) return undefined;
    const end = lower.indexOf(">", at);
    if (end === -1) return undefined;
    const tag = html.slice(at, end + 1);
    const t = tag.toLowerCase();
    if (t.includes(`property="${key}"`) || t.includes(`name="${key}"`) || t.includes(`property='${key}'`) || t.includes(`name='${key}'`)) {
      const c = /content\s*=\s*("([^"]*)"|'([^']*)')/i.exec(tag);
      const value = c ? clean(c[2] ?? c[3] ?? "") : "";
      if (value) return value;
    }
    i = end + 1;
  }
}

/** The page's og:title, else its <title>. */
export function pageTitle(html: string): string | undefined {
  const og = metaContent(html, "og:title");
  if (og) return og;
  const lower = html.toLowerCase();
  const open = lower.indexOf("<title");
  if (open === -1) return undefined;
  const gt = lower.indexOf(">", open);
  const close = lower.indexOf("</title>", gt);
  if (gt === -1 || close === -1) return undefined;
  return clean(html.slice(gt + 1, close)) || undefined;
}

/** The words of a link's last path segment that a title should share: 3 or more letters, lower case. */
export function slugWords(url: string): string[] {
  let path = "";
  try {
    path = new URL(url).pathname;
  } catch {
    return [];
  }
  const segment = path.split("/").filter(Boolean).pop() ?? "";
  let text = segment;
  try {
    text = decodeURIComponent(segment);
  } catch {
    text = segment;
  }
  text = text.replace(/\.[a-z0-9]{2,5}$/i, "");
  return [...new Set(text.toLowerCase().split(/[^\p{L}]+/u).filter((w) => w.length >= 3))];
}

/** The link's own day as the availability API takes it (YYYYMMDD). */
const stampOf = (date: string) => date.replaceAll("-", "");

const BUSY = (status: number) => status === 403 || status === 429 || status >= 500;

/**
 * A lead's check. Live: a 200 HTML page whose final URL isn't its site's root and, when the link's last segment has 3
 * or more words of 3 or more letters, whose title shares one of them. Otherwise the availability API is asked for a
 * copy near the lead's date: a status-200 capture is archived. With none, a 404, a 410, an unknown host or a page that
 * isn't the story (a soft 404) is dead, while a 403, 429 or 5xx page, or a lookup that throws, is retry (busy when the
 * API itself said 429, which ends the run's checks).
 */
export async function checkLead(lead: Lead, http: LeadDeps["http"]): Promise<LeadCheck> {
  let why: string;
  let busy = false;
  try {
    const res = await http.pages(lead.url, { headers: { Accept: "text/html,application/xhtml+xml" } });
    const finalUrl = res.url || lead.url;
    const type = res.headers.get("content-type") ?? "";
    if (res.status === 200 && /html/i.test(type)) {
      const html = await res.text();
      const title = pageTitle(html);
      let root = false;
      try {
        const u = new URL(finalUrl);
        root = (u.pathname === "/" || u.pathname === "") && u.search === "";
      } catch {
        root = true;
      }
      const words = slugWords(lead.url);
      const shares = words.length < 3 || (title !== undefined && words.some((w) => title.toLowerCase().includes(w)));
      if (title && !root && shares) {
        const published = metaContent(html, "article:published_time");
        const day = published && !Number.isNaN(Date.parse(published)) ? new Date(published).toISOString().replace(/\.\d{3}Z$/, "Z") : undefined;
        return { status: "live", url: finalUrl, title: title.slice(0, 300), ...(day ? { published: day } : {}) };
      }
      why = root ? "the link now leads to its site's front page" : !title ? "the page has no title" : "the page isn't the story (its title shares no word of the link)";
    } else {
      await res.body?.cancel();
      busy = BUSY(res.status);
      why = res.status === 200 ? "the link isn't a page" : `HTTP ${res.status}`;
    }
  } catch (error) {
    const message = (error as Error).message;
    // A link that is, or resolves to, an address that isn't public (T4.4b's guard) is never fetched, nor looked up.
    if (error instanceof BlockedAddress || (error as Error).name === "BlockedAddress") return { status: "dead", reason: `refused: ${message}`.slice(0, 300) };
    if (/ENOTFOUND/.test(message)) why = "unknown host";
    else {
      busy = true;
      why = message;
    }
  }
  try {
    const copy = await checkAvailability(lead.url, http.wayback, { timestamp: stampOf(lead.date) });
    if (copy.archived && copy.snapshotUrl && copy.timestamp) return { status: "archived", snapshotUrl: copy.snapshotUrl, timestamp: copy.timestamp };
  } catch (error) {
    const reason = `availability API: ${(error as Error).message.replace(/^availability API: /, "")}`;
    return error instanceof WaybackBusy ? { status: "retry", reason, busy: true } : { status: "retry", reason };
  }
  return busy ? { status: "retry", reason: `${why}, and no copy` } : { status: "dead", reason: `${why}, and no copy` };
}

/** A retry that would be a lead's third is its end. */
export const MAX_RETRIES = 3;

/**
 * Intake's `eaton-leads` source: checks waiting leads, newest first, and hands the live ones over as articles (via
 * 'lead'). A UTC day brings at most `dailyCap` leads to the desk (its intake and released lines), none while open work
 * is at `maxOpenWork`, and a run no more than `maxOpenWork` minus the open work; while archive-only leads wait,
 * `archiveShare` of the day's leads are left for the desk's L. At most `maxChecksPerRun` checks, stopping when the
 * room is used or the availability API says 429. The lines (archived, dead, retry) are for the caller to write with
 * the run's other files; a live lead's `intake` line waits until intake has read it, dropped it or found it seen.
 */
export async function leadSource(
  opts: { dataDir: string; xlsxPath?: string; now: Date },
  deps: LeadDeps,
): Promise<{ articles: { key: string; article: Article }[]; lines: LeadLine[]; report: LeadReport }> {
  const report: LeadReport = { checked: 0, live: 0, archived: 0, dead: 0, retry: 0 };
  const at = opts.now.toISOString().replace(/\.\d{3}Z$/, "Z");
  const { config } = deps;
  if (!config.rights) return { articles: [], lines: [], report: { ...report, stopped: "no rights entry in config/leads.json" } };
  const lines = await readLeadLines(opts.dataDir);
  const states = leadStates(lines);
  const { leads } = buildLeads(parseEatonRows(opts.xlsxPath ?? EATON_XLSX, deps.ref), await knownIndex(opts.dataDir));
  const waiting = leads.some((l) => states.get(l.key)?.last.status === "archived");
  const open = (await openWork(opts.dataDir)).total;
  const room = Math.max(0, Math.min((waiting ? config.dailyCap - config.archiveShare : config.dailyCap) - broughtToday(lines, opts.now), config.maxOpenWork - open));
  const articles: { key: string; article: Article }[] = [];
  const out: LeadLine[] = [];
  if (room === 0) return { articles, lines: out, report: { ...report, stopped: open >= config.maxOpenWork ? `open work is ${open} of ${config.maxOpenWork}` : "the day's leads are in" } };
  /** Not checked yet, or due another try. */
  const checkable = (s: LeadState | undefined) => !s || s.last.status === "retry";
  for (const lead of leads) {
    if (articles.length >= room) break;
    if (report.checked >= config.maxChecksPerRun) {
      report.stopped = `maxChecksPerRun (${config.maxChecksPerRun})`;
      break;
    }
    const state = states.get(lead.key);
    if (!checkable(state)) continue;
    const check = await checkLead(lead, deps.http);
    report.checked++;
    if (check.status === "live") {
      report.live++;
      let canonical: string;
      try {
        canonical = canonicalUrl(check.url);
      } catch {
        canonical = check.url;
      }
      articles.push({
        key: lead.key,
        article: { url: check.url, canonical, title: check.title, ...(check.published ? { published: check.published } : {}), domain: domainOf(check.url), via: "lead" },
      });
    } else if (check.status === "archived") {
      report.archived++;
      out.push({ at, key: lead.key, status: "archived", timestamp: check.timestamp });
    } else if (check.status === "dead") {
      report.dead++;
      out.push({ at, key: lead.key, status: "dead", reason: check.reason.slice(0, 300) });
    } else {
      const third = (state?.retries ?? 0) + 1 >= MAX_RETRIES;
      if (third) report.dead++;
      else report.retry++;
      out.push({ at, key: lead.key, status: third ? "dead" : "retry", reason: (third ? `third retry: ${check.reason}` : check.reason).slice(0, 300) });
      if (check.busy) {
        report.stopped = "the availability API answered 429";
        break;
      }
    }
  }
  return { articles, lines: out, report };
}


/**
 * The real clients: pages one at a time, 10 s and 2 MB each, no retries, through T4.4b's guard (a lead's link is
 * third-party data, so it never reaches the runner's or a reviewer's own network); the availability API one lookup
 * every 5 seconds. `guard` is for tests.
 */
export function leadHttp(userAgent: string, guard: GuardOptions = {}): LeadDeps["http"] {
  return {
    pages: makeHttp({ userAgent, timeoutMs: 10_000, maxBytes: 2_000_000, retries: 0, fetchImpl: makeGuardedFetch(guard) }),
    wayback: makeHttp({ userAgent, minIntervalMs: 5_000, timeoutMs: 30_000, retries: 0 }),
  };
}
