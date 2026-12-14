// A lead's check and intake's `eaton-leads` source (docs/PLAN.md T5.6). A lead is live when its page still reads as
// the story; otherwise the Wayback Machine's availability API is asked for a copy near its date. Only the link and
// archive.org/wayback/available are asked: a scheduled check never opens a web.archive.org page.
import { AnsweredError, lookUp, WaybackBusy } from "../archive/wayback.ts";
import type { LookupState } from "../archive/wayback.ts";
import { canonicalUrl, domainOf } from "../intake/canonical.ts";
import { BlockedAddress, makeGuardedFetch } from "../intake/guard.ts";
import type { GuardOptions } from "../intake/guard.ts";
import { makeHttp } from "../intake/http.ts";
import { feedTime } from "../intake/sources/rss.ts";
import type { Article } from "../intake/types.ts";
import { readRunLines } from "../intake/screen.ts";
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

/**
 * A lead's check. `unanswered`: the availability API didn't answer (a 5xx, a timeout, a bad body, a 429: `busy`), or
 * answered with an error of its own (`answered`), or its lookups are broken for everyone (`down`), so nothing is known
 * and nothing is written; the lead is checked again by a later run.
 */
export type LeadCheck =
  | { status: "live"; url: string; title: string; published?: string }
  | { status: "archived"; snapshotUrl: string; timestamp: string }
  | { status: "dead" | "retry"; reason: string }
  | { status: "unanswered"; reason: string; busy?: true; answered?: true; down?: true };

/** `unansweredKeys`: the leads whose lookup got no answer, which later runs check last (checkOrder). */
export type LeadReport = { checked: number; live: number; archived: number; dead: number; retry: number; unanswered?: number; unansweredKeys?: string[]; unread?: number; stopped?: string };

/**
 * The words a state line's reason is made of. Only these reach data/leads/: never a host, an address or a message
 * from a library, since a line is committed before any person has seen the lead.
 */
export const LEAD_REASONS = {
  unknownHost: "unknown host",
  refused: "refused address",
  unfetched: "the page couldn't be fetched",
  frontPage: "the link now leads to its site's front page",
  noTitle: "the page has no title",
  notStory: "the page isn't the story",
  notPage: "the link isn't a page",
  wayback: "the link leads to the Wayback Machine",
  noCopy: "and no copy",
  excluded: "and the Wayback Machine excludes it",
  thirdRetry: "third retry",
} as const;

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
/** A character reference's character, or the reference itself when it names no character Unicode has. */
const codePoint = (n: number, raw: string) => (Number.isInteger(n) && n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : raw);
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]{1,8}|#\d{1,8}|\w+);/gi, (m, e: string) => {
    if (e[0] === "#") return e[1] === "x" || e[1] === "X" ? codePoint(parseInt(e.slice(2), 16), m) : codePoint(Number(e.slice(1)), m);
    return ENTITY[e] ?? m;
  });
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
/** The Internet Archive's hosts: a scheduled check never opens their pages (a dead site may redirect there). */
export const isArchiveHost = (url: string) => {
  try {
    return /(^|\.)archive\.org$/i.test(new URL(url).hostname);
  } catch {
    return false;
  }
};

/** An error's own code or its cause's (fetch keeps the reason in `cause`). */
const codeOf = (error: unknown) => {
  const e = error as { code?: unknown; cause?: { code?: unknown } };
  return typeof e.code === "string" ? e.code : typeof e.cause?.code === "string" ? e.cause.code : undefined;
};

/**
 * A lead's check. Live: a 200 HTML page whose final URL isn't its site's root or the Wayback Machine and, when the
 * link's last segment has 3 or more words of 3 or more letters, whose title shares one of them. Otherwise the
 * availability API is asked for a copy near the lead's date: a status-200 capture is archived. With none, a 404, a 410,
 * an unknown host, a refused address or a page that isn't the story (a soft 404) is dead, and a 403, 429 or 5xx page
 * is retry. A link archive.org refuses to look up (lookUp: three times, with the control lookup working) has no copy
 * anyone could open, but a refusal is never final on one run: it is a retry, so the lead is dead only on a third retry,
 * refusals included. Any other lookup that throws is unanswered (busy for a 429), and so is every lead while lookups are broken
 * for everyone (`down`): nothing is known, so nothing is written. `lookups` is one object for a run's checks.
 */
export async function checkLead(lead: Lead, http: LeadDeps["http"], lookups: LookupState = {}): Promise<LeadCheck> {
  const R = LEAD_REASONS;
  let why: string;
  let busy = false;
  let copies: string = R.noCopy;
  if (isArchiveHost(lead.url)) why = R.wayback;
  else {
    try {
      const res = await http.pages(lead.url, { headers: { Accept: "text/html,application/xhtml+xml" } });
      const finalUrl = res.url || lead.url;
      const type = res.headers.get("content-type") ?? "";
      if (isArchiveHost(finalUrl)) {
        await res.body?.cancel();
        why = R.wayback;
      } else if (res.status === 200 && /html/i.test(type)) {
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
          const raw = metaContent(html, "article:published_time");
          const published = raw ? feedTime(raw) : undefined;
          return { status: "live", url: finalUrl, title: title.slice(0, 300), ...(published ? { published } : {}) };
        }
        why = root ? R.frontPage : !title ? R.noTitle : R.notStory;
      } else {
        await res.body?.cancel();
        busy = BUSY(res.status);
        why = res.status === 200 ? R.notPage : `HTTP ${res.status}`;
      }
    } catch (error) {
      // Fixed words only: the message names the host, and the line is committed before anyone has seen the lead.
      if (error instanceof BlockedAddress || (error as Error).name === "BlockedAddress") why = R.refused;
      else if (codeOf(error) === "ENOTFOUND" || /ENOTFOUND/.test((error as Error).message)) why = R.unknownHost;
      else {
        busy = true;
        why = R.unfetched;
      }
    }
  }
  try {
    const copy = await lookUp(lead.url, http.wayback, { timestamp: stampOf(lead.date) }, lookups);
    if ("down" in copy) return { status: "unanswered", reason: "the availability API's lookups aren't working", down: true };
    if ("refused" in copy) {
      copies = R.excluded;
      busy = true;
    }
    else if (copy.archived && copy.snapshotUrl && copy.timestamp) return { status: "archived", snapshotUrl: copy.snapshotUrl, timestamp: copy.timestamp };
  } catch (error) {
    if (error instanceof WaybackBusy) return { status: "unanswered", reason: "the availability API answered 429", busy: true };
    if (error instanceof AnsweredError) return { status: "unanswered", reason: "the availability API answered with an error", answered: true };
    return { status: "unanswered", reason: "the availability API didn't answer" };
  }
  return { status: busy ? "retry" : "dead", reason: `${why}, ${copies}` };
}

/** A retry that would be a lead's third is its end. */
export const MAX_RETRIES = 3;
/** Lookups failing in a row that end a run's checks: the availability API is down, not one lead. */
export const MAX_UNANSWERED = 3;

/**
 * The order a run checks leads in: those no lookup of which went unanswered in `lines` (this month's and last month's
 * run lines) first; then, for the last quarter of the run's `max` checks, those that did, the longest ago first; then
 * the rest of each. So leads that never get an answer take at most a quarter of a run while others wait, however many
 * they are, and one whose lookup failed once still comes round again.
 */
function checkOrder(leads: Lead[], lines: { leads?: { unansweredKeys?: string[] } }[], max: number): Lead[] {
  const last = new Map<string, number>();
  lines.forEach((l, i) => l.leads?.unansweredKeys?.forEach((key) => last.set(key, i)));
  const others = leads.filter((l) => !last.has(l.key));
  const before = leads.filter((l) => last.has(l.key)).sort((a, b) => (last.get(a.key) as number) - (last.get(b.key) as number));
  const again = Math.min(before.length, Math.floor(max / 4));
  return [...others.slice(0, max - again), ...before.slice(0, again), ...others.slice(max - again), ...before.slice(again)];
}

/**
 * Intake's `eaton-leads` source: checks waiting leads, newest first, and hands the live ones over as articles (via
 * 'lead'). A UTC day brings at most `dailyCap` leads to the desk (its intake and released lines), none while open work
 * is at `maxOpenWork`, and a run no more than `maxOpenWork` minus the open work; while archive-only leads wait,
 * `archiveShare` of the day's leads are kept for the desk's L (its releases today count toward that share). At most
 * `maxChecksPerRun` checks (checkOrder), stopping when the room is used, when the availability API says 429 or its
 * lookups are broken, or after 3 lookups in a row that got no answer at all (an error of its own breaks the row); an
 * unanswered lead gets no line and no strike. The lines (archived, dead, retry) are for the caller to write with the
 * run's other files; a live lead's `intake` line waits until intake has queued it, ruled it out or found it seen.
 */
export async function leadSource(
  opts: { dataDir: string; xlsxPath?: string; now: Date },
  deps: LeadDeps,
): Promise<{ articles: { key: string; article: Article }[]; lines: LeadLine[]; report: LeadReport }> {
  const report: LeadReport = { checked: 0, live: 0, archived: 0, dead: 0, retry: 0, unanswered: 0 };
  const at = opts.now.toISOString().replace(/\.\d{3}Z$/, "Z");
  const { config } = deps;
  if (!config.rights) return { articles: [], lines: [], report: { ...report, stopped: "no rights entry in config/leads.json" } };
  const lines = await readLeadLines(opts.dataDir);
  const states = leadStates(lines);
  const built = buildLeads(parseEatonRows(opts.xlsxPath ?? EATON_XLSX, deps.ref), await knownIndex(opts.dataDir)).leads;
  const month = opts.now.toISOString().slice(0, 7);
  const [y = 0, m = 1] = month.split("-").map(Number);
  const before = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  /** Not checked yet, or due another try. */
  const checkable = (s: LeadState | undefined) => !s || s.last.status === "retry";
  const leads = checkOrder(built.filter((l) => checkable(states.get(l.key))), await readRunLines(opts.dataDir, [before, month]), config.maxChecksPerRun);
  const waiting = built.some((l) => states.get(l.key)?.last.status === "archived");
  const open = (await openWork(opts.dataDir)).total;
  const today = opts.now.toISOString().slice(0, 10);
  const todays = (status: string) => lines.filter((l) => l.status === status && l.at.slice(0, 10) === today).length;
  const released = todays("released");
  const room = Math.max(0, Math.min(config.dailyCap - todays("intake") - (waiting ? Math.max(config.archiveShare, released) : released), config.maxOpenWork - open));
  const articles: { key: string; article: Article }[] = [];
  const out: LeadLine[] = [];
  if (room === 0) return { articles, lines: out, report: { ...report, stopped: open >= config.maxOpenWork ? `open work is ${open} of ${config.maxOpenWork}` : "the day's leads are in" } };
  let unansweredInRow = 0;
  const lookups: LookupState = {};
  for (const lead of leads) {
    if (articles.length >= room) break;
    if (report.checked >= config.maxChecksPerRun) {
      report.stopped = `maxChecksPerRun (${config.maxChecksPerRun})`;
      break;
    }
    const state = states.get(lead.key);
    const check = await checkLead(lead, deps.http, lookups);
    report.checked++;
    if (check.status === "unanswered") {
      report.unanswered = (report.unanswered ?? 0) + 1;
      report.unansweredKeys = [...(report.unansweredKeys ?? []), lead.key];
      // An error from archive.org is an answer, not the silence that means the API is down (Archive #3 to #9: three
      // refused lookups in a row stopped every run).
      unansweredInRow = check.answered ? 0 : unansweredInRow + 1;
      if (check.busy) {
        report.stopped = "the availability API answered 429";
        break;
      }
      if (check.down) {
        report.stopped = check.reason;
        break;
      }
      if (unansweredInRow >= MAX_UNANSWERED) {
        report.stopped = `the availability API didn't answer ${MAX_UNANSWERED} lookups in a row`;
        break;
      }
      continue;
    }
    unansweredInRow = 0;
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
      out.push({ at, key: lead.key, status: "dead", reason: check.reason });
    } else {
      const third = (state?.retries ?? 0) + 1 >= MAX_RETRIES;
      if (third) report.dead++;
      else report.retry++;
      out.push({ at, key: lead.key, status: third ? "dead" : "retry", reason: third ? `${LEAD_REASONS.thirdRetry}: ${check.reason}` : check.reason });
    }
  }
  return { articles, lines: out, report };
}

/**
 * The real clients: pages one at a time, 10 s and 2 MB each, no retries, through T4.4b's guard (a lead's link is
 * third-party data, so it never reaches the runner's or a reviewer's own network); the availability API one lookup
 * every 5 seconds. `guard` is for tests.
 */
export function leadHttp(userAgent: string, guard: GuardOptions = {}): Required<LeadDeps["http"]> {
  return {
    // A redirect into the Wayback Machine is the answer, not followed: the check then asks the availability API.
    pages: makeHttp({ userAgent, timeoutMs: 10_000, maxBytes: 2_000_000, retries: 0, fetchImpl: makeGuardedFetch({ follow: (u) => !isArchiveHost(u.href), ...guard }) }),
    // The desk's L and the survey open copies: inside the archive its redirects are followed, guarded, up to MAX_HOPS.
    copies: makeHttp({ userAgent, timeoutMs: 10_000, maxBytes: 2_000_000, retries: 0, fetchImpl: makeGuardedFetch(guard) }),
    wayback: makeHttp({ userAgent, minIntervalMs: 5_000, timeoutMs: 30_000, retries: 0 }),
  };
}
