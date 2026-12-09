// npm run archive [-- --max 50] [--max-minutes 40]
// A Wayback Machine copy for every published incident's sources (docs/PLAN.md T4.3, DESIGN.md "Link rot"). Each
// source due is looked up with the availability API (a copy of the page as it was when the story ran, if one exists)
// and otherwise captured with Save Page Now, at most 7 captures a minute; a 429 stops the run. A capture counts as a
// copy only when it is of the story (sameStory): one that a redirect took to the front page, a section or any page
// without the headline's words is no copy, and #! links, whose story is in the fragment, are never tried. Results go in the
// incident files' sources[].archive, and for archive rows in data/overrides/archive.csv too, which `npm run migrate:cs1`
// applies. The rest of each file, `updated` and `added` included, is left as it was. Needs IA_ACCESS_KEY and
// IA_SECRET_KEY (the owner's archive.org keys, archive.org/account/s3.php).
import { readFileSync } from "node:fs";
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
import { AvailabilityError, CaptureRefused, HOST_REFUSES, KeysRefused, NOT_ABOUT_THE_PAGE, STOPS_THE_RUN, WaybackBusy, checkAvailability, pollCapture, sameStory, submitCapture, toArchiveStatus } from "./wayback.ts";
import type { CaptureStatus, IaKeys } from "./wayback.ts";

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
/** Links in a row without an answer before the run takes the Wayback Machine to be down, and stops. */
export const SILENT_IN_A_ROW = 3;

/** One client for the availability API (archive.org) and one for Save Page Now (web.archive.org). */
export type WaybackHttp = { availability: HttpGet; save: HttpGet };

export type ArchiveReport = {
  /** Sources tried; a link several incidents cite is tried once and counts once for each. */
  checked: number;
  /** Y: a copy of the page, new or found. */
  saved: number;
  /** B: the site blocks archiving. */
  blocked: number;
  /** Not saved: SPN2's N, or no answer this run (`unanswered`). */
  failed: number;
  /** Of `failed`, tried without an answer about the page (a 429, a 5xx, a timeout): left as they were. */
  unanswered: number;
  /** Sources not tried because their site refused Save Page Now, or gave no answer, earlier in this run: left due for the next run. */
  skipped: number;
  stoppedEarly: boolean;
  /** Why the run stopped early. */
  stopped?: string;
  /** archive.org refused the keys. */
  fatal?: boolean;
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
  /** Where the backlog starts (rotation): the workflow's run number; 0, its own order, by default. */
  turn?: number;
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
/**
 * `none` is no answer about the page; `answered` when archive.org did answer, with an error (AvailabilityError), so it
 * isn't silence. `note` says how an answer was reached, when it matters (a refused lookup).
 */
type Outcome =
  | { kind: "answer"; status: RunStatus; timestamp?: string; reason?: string; hostRefused?: boolean; note?: string }
  | { kind: "none"; reason: string; answered?: true }
  | { kind: "stop"; reason: string; fatal?: boolean };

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

/**
 * The links in the order this run tries them. Never-tried new stories first, always; then the backlog (CS1's links
 * and the retries, in dueSources' order), which turn N starts at N times the run's room for it, going round. A run
 * tries at most maxPerRun links, so without it links that get no answer (they stay due) would lead every run: with
 * the workflow's run number as the turn, each run starts where the last one's room ended, and no state is kept.
 * `start` is undefined when the turn changes nothing: none given, or a backlog that fits in one run.
 */
function rotation(links: [string, Due[]][], turn: number, maxPerRun: number): { links: [string, Due[]][]; start?: number; backlog: number } {
  const fresh = links.filter(([, entries]) => rank(entries[0] as Due) === 0);
  const backlog = links.filter(([, entries]) => rank(entries[0] as Due) !== 0);
  const room = Math.max(1, maxPerRun - fresh.length);
  if (turn === 0 || backlog.length <= room) return { links: [...fresh, ...backlog], backlog: backlog.length };
  const start = (turn * room) % backlog.length;
  return { links: [...fresh, ...backlog.slice(start), ...backlog.slice(0, start)], start, backlog: backlog.length };
}

/**
 * What a capture of `url`, the story `title` names at `place`, comes to. SPN2's own trouble isn't an answer about the
 * page; some reasons stop the run. A success is a Y only when it captured the story (sameStory): one that a redirect
 * took to the front page, a section, the place's page or any page without the story's words is an N.
 */
function outcomeOf(r: CaptureStatus, url: string, title: string, place: string[]): Outcome {
  const reason = `${r.statusExt ?? r.status}${r.message ? `: ${r.message}` : ""}`;
  if (r.status === "error" && r.statusExt === HOST_REFUSES) return { kind: "answer", status: "N", reason, hostRefused: true };
  if (r.status === "error" && STOPS_THE_RUN.has(r.statusExt ?? "")) return { kind: "stop", reason };
  if (r.status === "error" && NOT_ABOUT_THE_PAGE.has(r.statusExt ?? "error:unknown")) return { kind: "none", reason };
  if (r.status === "success" && r.timestamp !== undefined) {
    if (r.finalUrl === undefined) return { kind: "none", reason: "Save Page Now's answer didn't say which page it captured" };
    if (!sameStory(url, r.finalUrl, title, place)) return { kind: "answer", status: "N", reason: `the link leads to another page (${r.finalUrl}): the story is gone or has moved` };
  }
  const status = toArchiveStatus(r);
  if (status === "Y") return { kind: "answer", status, timestamp: r.timestamp as string };
  if (r.status !== "error") return { kind: "none", reason: r.status === "success" ? "a capture without a timestamp" : "still pending" };
  return { kind: "answer", status, reason };
}

/**
 * Tries the sources due (dueSources), at most `maxPerRun` links, each link once for every source that cites it. A copy
 * the availability API finds, closest to the story's date, is used as it is; otherwise the page is captured, captures
 * at least 8.6 seconds apart. An answer about the page sets each source's archive (Y with the snapshot link, B or N,
 * with `checked`); no answer (a failed lookup included) leaves the source as it was. A site that refuses Save Page Now
 * (error:too-many-requests) gives that link N; it, or a link without an answer, holds off its site's other links until
 * the next run, without counting toward maxPerRun or the silent links. The run stops on archive.org's 429, SPN2's
 * limits on us, refused keys, three links in a row without an answer (so three sites), and the deadline.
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
  const report: ArchiveReport = { checked: 0, saved: 0, blocked: 0, failed: 0, unanswered: 0, skipped: 0, stoppedEarly: false, due: due.length };
  const { links, start, backlog } = rotation([...groups], opts.turn ?? 0, opts.maxPerRun);
  const from = start === undefined ? "" : `, starting the backlog at its link ${start + 1} of ${backlog} (turn ${opts.turn})`;
  print(`${due.length} source(s) due (${groups.size} link(s)); this run tries at most ${opts.maxPerRun}${from}.`);
  let lastCapture = Number.NEGATIVE_INFINITY;

  const tryLink = async (url: string, timestamp: string, title: string, place: string[]): Promise<Outcome> => {
    const capture = await lookUp(url, timestamp);
    if (capture.kind !== "capture") return capture;
    const outcome = await captureLink(url, title, place);
    return capture.note && outcome.kind === "answer" ? { ...outcome, note: capture.note } : outcome;
  };

  /** The availability lookup: a copy found, or go on to a capture, or no answer (the source waits). */
  const lookUp = async (url: string, timestamp: string): Promise<Outcome | { kind: "capture"; note?: string }> => {
    try {
      const found = await checkAvailability(url, http.availability, { timestamp });
      if (found.archived && found.timestamp) return { kind: "answer", status: "Y", timestamp: found.timestamp };
      return { kind: "capture" };
    } catch (error) {
      if (error instanceof WaybackBusy) return { kind: "stop", reason: error.message };
      // archive.org refuses lookups of this link (Archive #3 to #9, December 2026), and would on every run: no copy
      // can be found, so Save Page Now's answer decides (its error:blocked is a B, as for any link).
      if (error instanceof AvailabilityError && error.refused) return { kind: "capture", note: `the availability API refused the lookup: ${error.code} (${error.detail})` };
      // A failed lookup says nothing either way, and a capture now could miss the copy from the story's own date (and
      // a capture's answer stands for a week or a month, a Y's for good): the source waits for the next run.
      const reason = `the availability lookup failed (${(error as Error).message})`;
      return error instanceof AvailabilityError ? { kind: "none", reason, answered: true } : { kind: "none", reason };
    }
  };

  /** Save Page Now: a capture, at least 8.6 seconds after the one before, and its job polled until it ends. */
  const captureLink = async (url: string, title: string, place: string[]): Promise<Outcome> => {
    const wait = lastCapture + CAPTURE_SPACING_MS - now();
    if (wait > 0) await sleep(wait);
    lastCapture = now();
    let jobId: string;
    try {
      ({ jobId } = await submitCapture(url, keys, http.save));
    } catch (error) {
      if (error instanceof WaybackBusy) return { kind: "stop", reason: error.message };
      if (error instanceof KeysRefused) return { kind: "stop", reason: error.message, fatal: true };
      if (error instanceof CaptureRefused) return outcomeOf({ status: "error", statusExt: error.statusExt, message: error.message }, url, title, place);
      return { kind: "none", reason: (error as Error).message };
    }
    const until = now() + CAPTURE_WAIT_MS;
    let last = "still pending";
    while (now() < until) {
      await sleep(POLL_INTERVAL_MS);
      try {
        const r = await pollCapture(jobId, keys, http.save);
        if (r.status !== "pending") return outcomeOf(r, url, title, place);
        last = "still pending";
      } catch (error) {
        if (error instanceof WaybackBusy) return { kind: "stop", reason: error.message };
        last = (error as Error).message;
      }
    }
    return { kind: "none", reason: `no result after ${CAPTURE_WAIT_MS / 60_000} minutes (${last})` };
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

  let silent = 0;
  let tried = 0;
  /**
   * Sites held off for the rest of this run: one that refused Save Page Now (error:too-many-requests), or whose link
   * got no answer. Their other links wait for the next run without counting toward maxPerRun or the silent links, so
   * one site that keeps failing can't stop every run before the rest of the backlog.
   */
  const heldOff = new Map<string, string>();
  for (const [url, entries] of links) {
    if (tried >= opts.maxPerRun) break;
    const ids = entries.map((e) => e.id).join(", ");
    const host = hostOf(url);
    const why = heldOff.get(host);
    if (why) {
      report.skipped += entries.length;
      print(`- ${ids} ${url}: skipped, ${host} ${why} earlier in this run; tried again next run`);
      continue;
    }
    if (opts.deadline !== undefined && now() >= opts.deadline) {
      report.stoppedEarly = true;
      report.stopped = `time limit: no link started after ${iso(opts.deadline)} (--max-minutes)`;
      break;
    }
    tried++;
    const first = entries[0] as Due;
    const outcome = await tryLink(url, (first.published ?? first.date).slice(0, 10).replaceAll("-", ""), first.title, first.place);
    report.checked += entries.length;
    if (outcome.kind === "answer") {
      silent = 0;
      if (outcome.hostRefused) heldOff.set(host, "refused Save Page Now");
      const archive: Archive = { status: outcome.status, checked: iso(now()), ...(outcome.status === "Y" ? { url: snapshotUrl(outcome.timestamp as string, url) } : {}) };
      await record(entries, archive);
      if (outcome.status === "Y") report.saved += entries.length;
      else if (outcome.status === "B") report.blocked += entries.length;
      else report.failed += entries.length;
      const said = archive.url ? ` -> ${archive.url}${outcome.note ? ` (${outcome.note})` : ""}` : ` (${[outcome.reason ?? "not saved", outcome.note].filter(Boolean).join("; ")})`;
      print(`${outcome.status} ${ids} ${url}${said}`);
      continue;
    }
    report.failed += entries.length;
    report.unanswered += entries.length;
    const answered = outcome.kind === "none" && outcome.answered === true;
    heldOff.set(host, answered ? "got an error from the availability API" : "got no answer");
    print(`- ${ids} ${url}: no answer (${outcome.reason}); tried again next run`);
    if (outcome.kind === "stop") {
      report.stoppedEarly = true;
      report.stopped = outcome.reason;
      if (outcome.fatal) report.fatal = true;
      break;
    }
    // archive.org answered, with an error: not the silence that means the Wayback Machine is down.
    if (answered) {
      silent = 0;
      continue;
    }
    if (++silent >= SILENT_IN_A_ROW) {
      report.stoppedEarly = true;
      report.stopped = `the Wayback Machine isn't answering: ${SILENT_IN_A_ROW} links in a row without an answer (${outcome.reason})`;
      break;
    }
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

export type ArchiveArgs = { max: number; maxMinutes?: number; turn?: number };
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
    else throw new Error(`unknown argument "${flag}"; use --max, --max-minutes or --turn`);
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
 * The CLI: the keys from IA_ACCESS_KEY and IA_SECRET_KEY, then archivePending, a line per link and a summary. Exits 1
 * when a key is missing or refused, or when sources were tried and none got an answer (archive.org refusing the
 * runner, say), so a failing schedule shows; otherwise 0.
 */
export async function archiveCli(argv: string[], deps: ArchiveCliDeps): Promise<number> {
  const args = parseArchiveArgs(argv);
  const print = deps.print ?? ((line: string) => console.log(line));
  const access = deps.env.IA_ACCESS_KEY?.trim();
  const secret = deps.env.IA_SECRET_KEY?.trim();
  if (!access || !secret) {
    print("IA_ACCESS_KEY and IA_SECRET_KEY must both be set: the owner's archive.org keys (docs/runbook.md, Archiving sources).");
    return 1;
  }
  const now = deps.now ?? Date.now;
  const report = await archivePending(deps.dataDir, { access, secret }, {
    maxPerRun: args.max,
    ...(deps.http ? { http: deps.http } : {}),
    now,
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
    print,
    ...(args.maxMinutes ? { deadline: now() + args.maxMinutes * 60_000 } : {}),
    ...(args.turn ? { turn: args.turn } : {}),
  });
  if (report.stoppedEarly) print(`Stopped early: ${report.stopped}`);
  print(
    `Checked ${report.checked}: ${report.saved} saved, ${report.blocked} blocked, ${report.failed} not saved (${report.unanswered} without an answer, tried again next run)${report.skipped ? `; ${report.skipped} skipped, their site refused Save Page Now or got no answer earlier in this run; tried again next run` : ""}.`,
  );
  return report.fatal || (report.checked > 0 && report.unanswered === report.checked) ? 1 : 0;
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
