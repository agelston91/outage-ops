// npm run archive [-- --max 50] [--max-minutes 40]
// A Wayback Machine copy for every published incident's sources (docs/PLAN.md T4.3, DESIGN.md "Link rot"). Each
// source due is looked up with the availability API (a copy of the page as it was when the story ran, if one exists)
// and otherwise captured with Save Page Now, at most 7 captures a minute; a 429 stops the run. A link archive.org
// refuses to look up is excluded (E). A capture counts as a
// copy only when it is of the story (sameStory): one that a redirect took to the front page, a section or any page
// without the headline's words is no copy, and #! links, whose story is in the fragment, are never tried. Results go in the
// incident files' sources[].archive, and for archive rows in data/overrides/archive.csv too, which `npm run migrate:cs1`
// applies. The rest of each file, `updated` and `added` included, is left as it was. Needs IA_ACCESS_KEY and
// IA_SECRET_KEY (the owner's archive.org keys, archive.org/account/s3.php).
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { IncidentSchema } from "@oo/schema";
import type { Incident } from "@oo/schema";
import { loadIntakeConfig } from "../intake/config.ts";
import { makeHttp, userAgent } from "../intake/http.ts";
import { writeAtomic } from "../intake/queue.ts";
import type { HttpGet } from "../intake/types.ts";
import { stableJson } from "../json.ts";
import { isMainModule } from "../main.ts";
import { listJsonFiles } from "../validate.ts";
import { RETRY_AFTER_MS, formatArchiveCsv, isDue, lineOf, loadArchiveLines, snapshotUrl, upsertLine } from "./overrides.ts";
import type { Archive, RunStatus } from "./overrides.ts";
import { AnsweredError, CaptureRefused, HOST_REFUSES, KeysRefused, NOT_ABOUT_THE_PAGE, STOPS_THE_RUN, TimeUp, WaybackBusy, lookUp, pollCapture, sameStory, submitCapture, toArchiveStatus } from "./wayback.ts";
import type { CaptureStatus, IaKeys, LookupState } from "./wayback.ts";

/** At most 7 captures a minute (60 / 7 = 8.57 seconds apart). */
export const CAPTURE_SPACING_MS = 8_600;
/** How often a capture job is looked at: SPN2's docs poll every 5 seconds. */
export const POLL_INTERVAL_MS = 5_000;
/** How long a job may stay pending before the run moves on: SPN2 gives a capture 2 minutes at most. */
export const CAPTURE_WAIT_MS = 180_000;
/**
 * An N is tried again a week after its check, a B or E a month after (RETRY_AFTER_MS; DESIGN.md, Link rot; the owner's
 * decisions of 3 December 2026). In overrides.ts, which the commit job's check shares.
 */
export { RETRY_AFTER_MS, isDue };
/**
 * Links in a row that archive.org gave no answer for (a network error, our timeout, a 5xx) before the run takes the
 * Wayback Machine to be down, and stops.
 */
export const SILENT_IN_A_ROW = 3;
/** Sources tried, none with an answer about its page, that make a failed run though archive.org did answer. */
export const UNANSWERED_FAILS = 10;
/**
 * The waits before each further try of a run that got no answer because archive.org's lookups were down or nothing
 * answered (Archive #27 and #34, December 2026: a runner without a network, or archive.org away for minutes). Five
 * minutes outlasts a blip like #27's; longer waits after it give a longer outage a later look without asking
 * archive.org often (a try of a down archive.org is a lookup and three of the control). With --max-minutes 40 a run
 * gets at most three more tries; a wait is made only when a minute is left after it (MIN_TRY_MS).
 */
export const RETRY_WAITS_MS: readonly number[] = [5 * 60_000, 10 * 60_000, 15 * 60_000];
/** The time a further try needs left before the deadline, after its wait. */
export const MIN_TRY_MS = 60_000;
/**
 * How long archiving may go without an answer, while sources are due, before a run that met an outage fails: a day, about
 * four runs. Shorter, it is a warning.
 */
export const QUIET_FAILS_MS = 24 * 3_600_000;
/** New stories tried before each older link while both wait, so a crowd of them leaves the older links a fifth of a run. */
const NEW_PER_OLDER = 4;

export type Tally = { tried: Set<string>; answered: Set<string>; captured: Set<string> };

/** One client for the availability API (archive.org) and one for Save Page Now (web.archive.org). */
export type WaybackHttp = { availability: HttpGet; save: HttpGet };

export type ArchiveReport = {
  /** Sources tried; a link several incidents cite is tried once and counts once for each. */
  checked: number;
  /** Y: a copy of the page, new or found. */
  saved: number;
  /** B: the site blocks archiving. */
  blocked: number;
  /** E: archive.org refuses to look the link up, so readers could open no copy of it. */
  excluded: number;
  /** Not saved: SPN2's N, or no answer this run (`unanswered`). */
  failed: number;
  /** Of `failed`, tried without an answer about the page (a 429, a 5xx, a timeout, archive.org's own error): left as they were. */
  unanswered: number;
  /** Of `unanswered`, those archive.org gave no answer at all for. */
  silent: number;
  /** Sources not tried because their site, or three links in a row, got a refusal or no answer earlier in this run: left due for the next run. */
  skipped: number;
  stoppedEarly: boolean;
  /** Why the run stopped early. */
  stopped?: string;
  /** archive.org refused the keys. */
  fatal?: boolean;
  /** archive.org's lookups aren't working: the control lookup failed too. */
  down?: boolean;
  /** archive.org asked for fewer requests: a 429, or Save Page Now's limits on us. */
  busy?: boolean;
  /** The try ran into its deadline: a link's lookups were stopped by it (TimeUp), or a link wasn't started. */
  timeUp?: boolean;
  /** Sources due this run, before maxPerRun. */
  due: number;
};

export type ArchiveOptions = {
  /** Links tried at most. */
  maxPerRun: number;
  http?: WaybackHttp;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** No link is started after this time (milliseconds since 1970). */
  deadline?: number;
  print?: (line: string) => void;
  /** The order's seed (inTurn): the workflow's run number. Without one, the list's own order. */
  turn?: number;
  /** Filled with the sources tried, answered, and captured by Save Page Now (not found), as "<file>#<index>": archiveCli's counts, once each across tries. */
  tally?: Tally;
};

// isDue (overrides.ts): not checked, or never tried here (CS1's B, E and N): now. Y: never again. N once `checked` is
// a week old, B and E once it is a month old. `checked` is when the Wayback Machine last answered about the page, so a
// run that got no answer (a 429 from archive.org, a 5xx, a capture still pending) leaves it, and the source is tried on
// the next run.

/**
 * A source due, with what the run needs: its headline (or the incident's) and its incident's city and region, to tell
 * its story from where a redirect lands (the place's own page among them).
 */
type Due = { file: string; id: string; row?: number; index: number; url: string; title: string; place: string[]; archive?: Archive; date: string; published?: string };
/** `none` is no answer about the page; `silent` when archive.org gave no answer at all. */
type Outcome =
  | { kind: "answer"; status: RunStatus; timestamp?: string; reason?: string; hostRefused?: boolean; captured?: boolean }
  | { kind: "none"; reason: string; silent: boolean; timeUp?: boolean }
  | { kind: "stop"; reason: string; fatal?: boolean; down?: boolean; busy?: boolean };
/** No answer from a request that threw: silence, unless archive.org answered it. */
const noAnswer = (error: unknown, reason = (error as Error).message): Outcome => ({ kind: "none", reason, silent: !(error instanceof AnsweredError), ...(error instanceof TimeUp ? { timeUp: true } : {}) });

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
/** A link's site, as a refusal is counted: its host, without "www.". */
const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};
const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** Never tried: new stories (0) before CS1's (1); then the retries (2). */
const rank = (d: Due) => (d.archive?.checked ? 2 : d.row === undefined ? 0 : 1);

/** Every published incident's sources that are due, in the order to try them. */
function dueSources(dataDir: string, now: number): Due[] {
  const due: Due[] = [];
  for (const file of listJsonFiles(join(dataDir, "incidents"))) {
    const parsed = IncidentSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
    if (!parsed.success) throw new Error(`${relative(dataDir, file).split(sep).join("/")} is not a valid incident: run npm run validate`);
    const i: Incident = parsed.data;
    if (i.status !== "published") continue;
    i.sources.forEach((s, index) => {
      // A #! link's story is in its fragment, which the browser keeps: the Wayback Machine would copy the site's front
      // page, and a Y would link to it for good. The source keeps the code it has.
      if (s.url === undefined || s.url.includes("#!") || !isDue(s.archive, now)) return;
      due.push({
        file,
        id: i.id,
        ...(i.cs1_row !== undefined && i.origin === "cs1" ? { row: i.cs1_row } : {}),
        index,
        url: s.url,
        title: s.title ?? i.title,
        place: [i.place.city, i.place.region].filter((p): p is string => p !== undefined),
        ...(s.archive ? { archive: s.archive } : {}),
        date: i.date,
        ...(s.published ? { published: s.published } : {}),
      });
    });
  }
  // A story published today is saved on the next run whatever CS1's backlog; CS1's newest first, as more of them are
  // still online; then the retries, the longest waiting first.
  return due.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (rank(a) === 2 ? Date.parse(a.archive?.checked as string) - Date.parse(b.archive?.checked as string) : order(b.date, a.date)) ||
      order(a.id, b.id) ||
      a.index - b.index,
  );
}

type Link = [url: string, entries: Due[]];
/** A new story, never tried: the rest (CS1's links, and the retries) are the backlog. */
const isNew = ([, entries]: Link) => rank(entries[0] as Due) === 0;
/**
 * The new stories and the backlog, each in the order this run tries them. A turn shuffles each, the same way for the
 * same turn. A link that gets no answer stays due, and three silent ones in a row stop the run, so in a fixed order the
 * same few could end every run before the links behind them, even when the whole list fits in one run; starting the
 * list elsewhere each time would still leave them side by side. archivePending takes one backlog link after every
 * NEW_PER_OLDER new stories tried, the next one whose site isn't held off, so the backlog gets its share even of a
 * run the time limit ends early.
 */
function inTurn(links: Link[], turn: number | undefined): { fresh: Link[]; backlog: Link[] } {
  const shuffled = (list: Link[]) => {
    if (turn === undefined) return list;
    const key = new Map(list.map(([url]) => [url, createHash("sha256").update(`${turn} ${url}`).digest("hex")]));
    return [...list].sort((a, b) => order(key.get(a[0]) as string, key.get(b[0]) as string));
  };
  return { fresh: shuffled(links.filter(isNew)), backlog: shuffled(links.filter((l) => !isNew(l))) };
}

/**
 * What a capture of `url`, the story `title` names at `place`, comes to. SPN2's own trouble isn't an answer about the
 * page; some reasons stop the run. A success is a Y only when it captured the story (sameStory): one that a redirect
 * took to the front page, a section, the place's page or any page without the story's words is an N.
 */
function outcomeOf(r: CaptureStatus, url: string, title: string, place: string[]): Outcome {
  const reason = `${r.statusExt ?? r.status}${r.message ? `: ${r.message}` : ""}`;
  if (r.status === "error" && r.statusExt === HOST_REFUSES) return { kind: "answer", status: "N", reason, hostRefused: true };
  if (r.status === "error" && STOPS_THE_RUN.has(r.statusExt ?? "")) return { kind: "stop", reason, busy: true };
  if (r.status === "error" && NOT_ABOUT_THE_PAGE.has(r.statusExt ?? "error:unknown")) return { kind: "none", reason, silent: false };
  if (r.status === "success" && r.timestamp !== undefined) {
    if (r.finalUrl === undefined) return { kind: "none", reason: "Save Page Now's answer didn't say which page it captured", silent: false };
    if (!sameStory(url, r.finalUrl, title, place)) return { kind: "answer", status: "N", reason: `the link leads to another page (${r.finalUrl}): the story is gone or has moved` };
  }
  const status = toArchiveStatus(r);
  if (status === "Y") return { kind: "answer", status, timestamp: r.timestamp as string, captured: true };
  if (r.status !== "error") return { kind: "none", reason: r.status === "success" ? "a capture without a timestamp" : "still pending", silent: false };
  return { kind: "answer", status, reason };
}

/**
 * Tries the sources due (dueSources), at most `maxPerRun` links, each link once for every source that cites it, in
 * inTurn's order. A copy the availability API finds, closest to the story's date, is used as it is; otherwise the page
 * is captured, captures at least 8.6 seconds apart. An answer about the page sets each source's archive (Y with the
 * snapshot link, B, E or N, with `checked`); no answer (a failed lookup included) leaves the source as it was.
 *
 * A link archive.org refuses to look up (lookUp: three times, with the control lookup working) is E, and never
 * captured: a capture could succeed and give readers a Y, final, whose copy they can't open. When the control fails,
 * lookups are broken for everyone, and the run stops (`down`).
 *
 * A site that refuses Save Page Now (error:too-many-requests) gives that link N; it, or a link without an answer, holds
 * off its site's other links until the next run, without counting toward maxPerRun or the silent links. The run stops
 * on archive.org's 429, SPN2's limits on us, refused keys, the deadline, and three silent links in a row (so three
 * sites): no answer at all, which an error of archive.org's own or a capture still pending isn't. The first three in a
 * row with a new story among them only end the new stories, so silent ones can't keep every run from the backlog.
 */
export async function archivePending(dataDir: string, keys: IaKeys, opts: ArchiveOptions): Promise<ArchiveReport> {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const print = opts.print ?? (() => undefined);
  const http = opts.http ?? realHttp();
  const csvPath = join(dataDir, "overrides", "archive.csv");
  let lines = loadArchiveLines(csvPath);
  const due = dueSources(dataDir, now());
  const groups = new Map<string, Due[]>();
  for (const d of due) groups.set(d.url, [...(groups.get(d.url) ?? []), d]);
  const report: ArchiveReport = { checked: 0, saved: 0, blocked: 0, excluded: 0, failed: 0, unanswered: 0, silent: 0, skipped: 0, stoppedEarly: false, due: due.length };
  const { fresh, backlog } = inTurn([...groups], opts.turn);
  print(`${due.length} source(s) due (${groups.size} link(s)); this run tries at most ${opts.maxPerRun}${opts.turn === undefined ? "" : `, in turn ${opts.turn}'s order`}.`);
  let lastCapture = Number.NEGATIVE_INFINITY;

  const lookups: LookupState = {};

  const tryLink = async (url: string, timestamp: string, title: string, place: string[]): Promise<Outcome> => {
    try {
      const enough = () => opts.deadline !== undefined && now() >= opts.deadline;
      const found = await lookUp(url, http.availability, { timestamp, enough }, lookups);
      if ("down" in found) return { kind: "stop", reason: `archive.org's lookups aren't working: ${found.down}`, down: true };
      if ("refused" in found) return { kind: "answer", status: "E", reason: `archive.org refuses lookups of it: ${found.refused}` };
      if (found.archived && found.timestamp) return { kind: "answer", status: "Y", timestamp: found.timestamp };
    } catch (error) {
      if (error instanceof WaybackBusy) return { kind: "stop", reason: error.message, busy: true };
      // A failed lookup says nothing either way, and a capture now could miss the copy from the story's own date (and
      // a capture's answer stands for a week or a month, a Y's for good): the source waits for the next run.
      return noAnswer(error, `the availability lookup failed (${(error as Error).message})`);
    }
    const wait = lastCapture + CAPTURE_SPACING_MS - now();
    if (wait > 0) await sleep(wait);
    lastCapture = now();
    let jobId: string;
    try {
      ({ jobId } = await submitCapture(url, keys, http.save));
    } catch (error) {
      if (error instanceof WaybackBusy) return { kind: "stop", reason: error.message, busy: true };
      if (error instanceof KeysRefused) return { kind: "stop", reason: error.message, fatal: true };
      if (error instanceof CaptureRefused) return outcomeOf({ status: "error", statusExt: error.statusExt, message: error.message }, url, title, place);
      return noAnswer(error);
    }
    const until = now() + CAPTURE_WAIT_MS;
    let last = "still pending";
    let silent = true;
    while (now() < until) {
      await sleep(POLL_INTERVAL_MS);
      try {
        const r = await pollCapture(jobId, keys, http.save);
        if (r.status !== "pending") return outcomeOf(r, url, title, place);
        last = "still pending";
        silent = false;
      } catch (error) {
        if (error instanceof WaybackBusy) return { kind: "stop", reason: error.message, busy: true };
        last = (error as Error).message;
        if (error instanceof AnsweredError) silent = false;
      }
    }
    return { kind: "none", reason: `no result after ${CAPTURE_WAIT_MS / 60_000} minutes (${last})`, silent };
  };

  /** Writes the answer into each source, re-reading its file first: the desk may have changed it meanwhile. */
  const record = async (entries: Due[], archive: Archive) => {
    for (const e of entries) {
      const fresh = JSON.parse(readFileSync(e.file, "utf8")) as Incident;
      const k = fresh.sources[e.index]?.url === e.url ? e.index : fresh.sources.findIndex((s) => s.url === e.url);
      if (k < 0) continue;
      if (e.row !== undefined) {
        // The overrides file first: a migration from here on keeps the answer even if the incident write fails.
        lines = upsertLine(lines, lineOf(e.row, e.url, archive));
        await mkdir(dirname(csvPath), { recursive: true });
        await writeAtomic(csvPath, formatArchiveCsv(lines));
      }
      await writeAtomic(e.file, stableJson({ ...fresh, sources: fresh.sources.map((s, j) => (j === k ? { ...s, archive } : s)) }));
    }
  };

  let tried = 0;
  /**
   * Sites held off for the rest of this run: one that refused Save Page Now (error:too-many-requests), or whose link
   * got no answer. Their other links wait for the next run without counting toward maxPerRun or the silent links, so
   * one site that keeps failing can't stop every run before the rest of the backlog.
   */
  const heldOff = new Map<string, string>();
  /** Three links in a row, a new story among them, got no answer: the other new stories wait for the next run. */
  let newOnesWait = false;
  let silent = 0;
  let newInRow = false;
  /** New stories tried since the last backlog link. */
  let sinceOlder = 0;
  for (;;) {
    if (tried >= opts.maxPerRun) break;
    const link = (sinceOlder >= NEW_PER_OLDER || fresh.length === 0 ? backlog.shift() : undefined) ?? fresh.shift() ?? backlog.shift();
    if (!link) break;
    const [url, entries] = link;
    const ids = entries.map((e) => e.id).join(", ");
    if (newOnesWait && isNew(link)) {
      report.skipped += entries.length;
      print(`- ${ids} ${url}: skipped, ${SILENT_IN_A_ROW} links in a row got no answer earlier in this run; tried again next run`);
      continue;
    }
    const host = hostOf(url);
    const why = heldOff.get(host);
    if (why) {
      report.skipped += entries.length;
      print(`- ${ids} ${url}: skipped, ${host} ${why} earlier in this run; tried again next run`);
      continue;
    }
    if (opts.deadline !== undefined && now() >= opts.deadline) {
      report.stoppedEarly = true;
      report.timeUp = true;
      report.stopped = `time limit: no link started after ${iso(opts.deadline)} (--max-minutes)`;
      break;
    }
    tried++;
    sinceOlder = isNew(link) ? sinceOlder + 1 : 0;
    const first = entries[0] as Due;
    const outcome = await tryLink(url, (first.published ?? first.date).slice(0, 10).replaceAll("-", ""), first.title, first.place);
    report.checked += entries.length;
    const keys = entries.map((e) => `${e.file}#${e.index}`);
    for (const k of keys) opts.tally?.tried.add(k);
    // A lookup the deadline stopped (enough): its no answer is the clock's, not archive.org's. Not a capture that ran
    // past the deadline: its lookup had worked.
    if (outcome.kind === "none" && outcome.timeUp) report.timeUp = true;
    if (outcome.kind !== "none" || !outcome.silent) {
      silent = 0;
      newInRow = false;
    }
    if (outcome.kind === "answer") {
      if (outcome.hostRefused) heldOff.set(host, "refused Save Page Now");
      const archive: Archive = { status: outcome.status, checked: iso(now()), ...(outcome.status === "Y" ? { url: snapshotUrl(outcome.timestamp as string, url) } : {}) };
      await record(entries, archive);
      for (const k of keys) {
        opts.tally?.answered.add(k);
        if (outcome.captured) opts.tally?.captured.add(k);
      }
      if (outcome.status === "Y") report.saved += entries.length;
      else if (outcome.status === "B") report.blocked += entries.length;
      else if (outcome.status === "E") report.excluded += entries.length;
      else report.failed += entries.length;
      print(`${outcome.status} ${ids} ${url}${archive.url ? ` -> ${archive.url}` : ` (${outcome.reason ?? "not saved"})`}`);
      continue;
    }
    report.failed += entries.length;
    report.unanswered += entries.length;
    heldOff.set(host, "got no answer");
    print(`- ${ids} ${url}: no answer (${outcome.reason}); tried again next run`);
    if (outcome.kind === "stop") {
      report.stoppedEarly = true;
      report.stopped = outcome.reason;
      if (outcome.fatal) report.fatal = true;
      if (outcome.down) report.down = true;
      if (outcome.busy) report.busy = true;
      break;
    }
    if (!outcome.silent) continue;
    report.silent += entries.length;
    newInRow ||= isNew(link);
    if (++silent < SILENT_IN_A_ROW) continue;
    // Only while older links are left to try: once they are, three silent in a row stop the run like any three.
    if (newInRow && !newOnesWait && backlog.length > 0) {
      newOnesWait = true;
      silent = 0;
      newInRow = false;
      continue;
    }
    report.stoppedEarly = true;
    report.stopped = `the Wayback Machine isn't answering: ${SILENT_IN_A_ROW} links in a row without an answer (${outcome.reason})`;
    break;
  }
  return report;
}

/** The real clients: lookups at most one every 2 seconds and a little patience; captures tried once (a 429 stops). */
export function realHttp(): WaybackHttp {
  const agent = userAgent(loadIntakeConfig().siteUrl);
  return {
    availability: makeHttp({ userAgent: agent, minIntervalMs: 2_000, retries: 2, retryAfterMs: 10_000, timeoutMs: 30_000 }),
    save: makeHttp({ userAgent: agent, retries: 0, timeoutMs: 60_000 }),
  };
}

export type ArchiveArgs = { max: number; maxMinutes?: number; turn?: number; result?: string };
const whole = (flag: string, value: string | undefined) => {
  if (value === undefined || !/^\d+$/.test(value) || Number(value) < 1) throw new Error(`${flag} needs a whole number above 0, e.g. ${flag} 50`);
  return Number(value);
};

export function parseArchiveArgs(argv: string[]): ArchiveArgs {
  const args: ArchiveArgs = { max: 50 };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--max") args.max = whole(flag, argv[++i]);
    else if (flag === "--max-minutes") args.maxMinutes = whole(flag, argv[++i]);
    else if (flag === "--turn") args.turn = whole(flag, argv[++i]);
    else if (flag === "--result") {
      const file = argv[++i];
      if (!file || file.startsWith("--")) throw new Error("--result needs a file, e.g. --result archive-result.txt");
      args.result = file;
    } else throw new Error(`unknown argument "${flag}"; use --max, --max-minutes, --turn or --result`);
  }
  return args;
}

export type ArchiveCliDeps = {
  dataDir: string;
  env: Record<string, string | undefined>;
  print?: (line: string) => void;
  http?: WaybackHttp;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

/**
 * Why a run ended as it did, in fixed words: `ok` (answers, nothing due, or a link or two archive.org keeps answering
 * with an error), `keys-missing`, `keys-refused`, `lookups-down` (the control lookup failed too), `no-answer`
 * (silence, or errors for every source tried: the run stopped early, archive.org was silent for one, or
 * UNANSWERED_FAILS or more were tried) and `busy` (archive.org's 429, or Save Page Now's limits on us, with nothing
 * answered).
 */
export const CAUSES = ["ok", "keys-missing", "keys-refused", "lookups-down", "no-answer", "busy"] as const;
export type Cause = (typeof CAUSES)[number];

/** A try's cause (archiveCli). */
export function causeOf(report: ArchiveReport): Cause {
  if (report.fatal) return "keys-refused";
  if (report.down) return "lookups-down";
  const nothing = report.checked > 0 && report.unanswered === report.checked;
  if (!nothing || !(report.stoppedEarly || report.silent > 0 || report.checked >= UNANSWERED_FAILS)) return "ok";
  return report.busy ? "busy" : "no-answer";
}

/**
 * How long archiving has gone without an answer while sources were due, in milliseconds: from the later of its last
 * answer (the newest `checked` of any source) and the time the longest-waiting source due became due (a source never
 * tried, when its incident was added or last updated, as a merge adds sources; an N a week after its check, a B or E a
 * month after; a CS1 source never tried here, its incident having neither, has been due all along). So a first outage
 * after days with nothing due counts from when something was. Undefined when nothing is due.
 */
export function quietFor(dataDir: string, now: number): number | undefined {
  let last = Number.NEGATIVE_INFINITY;
  let firstDue = Number.POSITIVE_INFINITY;
  for (const file of listJsonFiles(join(dataDir, "incidents"))) {
    const i = JSON.parse(readFileSync(file, "utf8")) as Incident;
    if (i.status !== "published") continue;
    for (const s of i.sources) {
      const checked = s.archive?.checked ? Date.parse(s.archive.checked) : Number.NaN;
      if (Number.isFinite(checked)) last = Math.max(last, checked);
      if (s.url === undefined || s.url.includes("#!") || !isDue(s.archive, now)) continue;
      // A source never tried became due when it reached the incident: when the incident was added, or later, when a
      // reviewer merged a story into it (only `updated` says when). Any desk edit or correction sets `updated` too, so
      // an edit restarts the clock of its never-tried sources: accepted, as a lasting outage still fails a day after.
      const reached = Math.max(i.added ? Date.parse(i.added) : 0, i.updated ? Date.parse(i.updated) : 0);
      const since = s.archive?.checked && s.archive.status !== "Y" ? checked + RETRY_AFTER_MS[s.archive.status] : reached;
      firstDue = Math.min(firstDue, Number.isFinite(since) ? since : 0);
    }
  }
  if (firstDue === Number.POSITIVE_INFINITY) return undefined;
  return Math.max(0, now - Math.max(last, firstDue));
}

const RETRIED: ReadonlySet<Cause> = new Set(["lookups-down", "no-answer"]);
const OUTAGES: ReadonlySet<Cause> = new Set(["lookups-down", "no-answer", "busy"]);
const SAYS: Record<Exclude<Cause, "ok" | "keys-missing">, string> = {
  "keys-refused": "archive.org refused the keys",
  "lookups-down": "archive.org's lookups weren't working",
  "no-answer": "no source got an answer",
  busy: "archive.org asked for fewer requests",
};

/**
 * The CLI: the keys from IA_ACCESS_KEY and IA_SECRET_KEY, then archivePending, a line per link and a summary. A try
 * that ends `lookups-down` or `no-answer` is made again after RETRY_WAITS_MS, while --max-minutes leaves room
 * (MIN_TRY_MS); refused keys and archive.org's 429 aren't, the 429 because archive.org asked for fewer requests. An
 * outage (lookups-down, no-answer, busy) after the last try is a warning while archiving had an answer within
 * QUIET_FAILS_MS (quietFor), and fails the run after that; missing or refused keys always fail it. Exits 1 on a failure,
 * else 0. With --result, writes the cause in one line of fixed words and numbers, for the workflow's annotation: never
 * archive.org's text. Its counts are sources, each once however many tries met it: tried, answered in any try,
 * captured by Save Page Now in any try, and without an answer; and whether a try stopped on archive.org's 429.
 */
export async function archiveCli(argv: string[], deps: ArchiveCliDeps): Promise<number> {
  const args = parseArchiveArgs(argv);
  const print = deps.print ?? ((line: string) => console.log(line));
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  // Sources, each counted once however many tries met it: tried, answered (in any try), captured by Save Page Now.
  const tally: Tally = { tried: new Set(), answered: new Set(), captured: new Set() };
  const { tried, answered, captured } = tally;
  let tries = 0;
  let busy = false;
  const finish = (cause: Cause, level: "ok" | "warning" | "error", quiet?: number) => {
    const line = `cause=${cause} level=${level} tries=${tries} checked=${tried.size} answered=${answered.size} captured=${captured.size} unanswered=${tried.size - answered.size} busy=${busy ? "yes" : "no"} quiet_hours=${quiet === undefined ? "none" : Math.floor(quiet / 3_600_000)}\n`;
    if (args.result) writeFileSync(args.result, line);
    print(`Result: ${line.trim()}`);
    return level === "error" ? 1 : 0;
  };
  const access = deps.env.IA_ACCESS_KEY?.trim();
  const secret = deps.env.IA_SECRET_KEY?.trim();
  if (!access || !secret) {
    print("IA_ACCESS_KEY and IA_SECRET_KEY must both be set: the owner's archive.org keys (docs/runbook.md, Archiving sources).");
    return finish("keys-missing", "error");
  }
  const deadline = args.maxMinutes ? now() + args.maxMinutes * 60_000 : undefined;
  let cause: Cause;
  /** The latest try's outage: kept when a later try, cut by the deadline, answered nothing (that try proves nothing). */
  let outage: Cause | undefined;
  for (;;) {
    const report = await archivePending(deps.dataDir, { access, secret }, {
      maxPerRun: args.max,
      ...(deps.http ? { http: deps.http } : {}),
      now,
      sleep,
      print,
      ...(deadline !== undefined ? { deadline } : {}),
      ...(args.turn ? { turn: args.turn } : {}),
      tally,
    });
    tries++;
    busy ||= report.busy === true;
    if (report.stoppedEarly) print(`Stopped early: ${report.stopped}`);
    print(
      `Checked ${report.checked}: ${report.saved} saved, ${report.blocked} blocked, ${report.excluded} excluded, ${report.failed} not saved (${report.unanswered} without an answer, tried again next run)${report.skipped ? `; ${report.skipped} skipped after a refusal or no answer earlier in this run, tried again next run` : ""}.`,
    );
    cause = causeOf(report);
    if (report.timeUp && outage && report.unanswered === report.checked && cause !== "keys-refused") cause = outage;
    if (OUTAGES.has(cause)) outage = cause;
    if (!RETRIED.has(cause)) break;
    const wait = RETRY_WAITS_MS[tries - 1];
    if (wait === undefined || deadline === undefined || now() + wait + MIN_TRY_MS > deadline) break;
    print(`${SAYS[cause as "lookups-down" | "no-answer"]}; trying again in ${wait / 60_000} minutes (try ${tries + 1}).`);
    await sleep(wait);
  }
  if (cause === "keys-refused") return finish(cause, "error");
  if (!OUTAGES.has(cause)) return finish(cause, "ok");
  const quiet = quietFor(deps.dataDir, now());
  return finish(cause, quiet !== undefined && quiet >= QUIET_FAILS_MS ? "error" : "warning", quiet);
}

if (isMainModule(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  archiveCli(process.argv.slice(2), { dataDir: join(root, "data"), env: process.env })
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error((error as Error).message);
      process.exit(1);
    });
}
