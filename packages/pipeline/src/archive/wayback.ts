// The Wayback Machine, two ways (docs/PLAN.md T4.3): the availability API, to find a copy it already has, and Save Page
// Now 2 (SPN2), to make one with the owner's archive.org keys. Both as archive.org documents them (read 3 December
// 2026): the availability API at https://archive.org/help/wayback_api.php, SPN2 in its public API docs (linked from
// archive.org's help pages): POST https://web.archive.org/save with "Authorization: LOW <access>:<secret>" and
// "Accept: application/json" gives a job id; GET https://web.archive.org/save/status/<job id> says pending, success
// (with the capture's timestamp) or error (with status_ext). At most 7 captures a minute with keys; the run keeps to it.
import { loadIntakeConfig } from "../intake/config.ts";
import { distinctiveWords } from "../intake/extract.ts";
import { makeHttp, userAgent } from "../intake/http.ts";
import type { HttpGet } from "../intake/types.ts";
import { TIMESTAMP, snapshotUrl } from "./overrides.ts";

export type IaKeys = { access: string; secret: string };

export const AVAILABILITY_API = "https://archive.org/wayback/available";
export const SAVE_API = "https://web.archive.org/save";
export const STATUS_API = "https://web.archive.org/save/status/";

/** A 429 from archive.org: it wants fewer requests, so the run stops. Also SPN2's error:too-many-requests. */
export class WaybackBusy extends Error {}
/** archive.org refused the keys (HTTP 401 or 403 on a capture): every capture would fail the same way. */
export class KeysRefused extends Error {}
/**
 * archive.org answered, but said nothing about the page: an error of its own in JSON, or an HTTP 4xx. Any other
 * failure (a network error, our timeout, a 5xx, a body that isn't the API's JSON) is silence: archive.org may be down.
 */
export class AnsweredError extends Error {}
/**
 * A lookup the run's time stopped (`enough`): what archive.org said before it, or the control's first try, proves nothing
 * either way. The run counts it as a try cut by its deadline (archiveCli keeps an earlier try's outage then).
 */
export class TimeUp extends AnsweredError {}
/** SPN2 refused a capture at once, with its reason (status_ext). */
export class CaptureRefused extends AnsweredError {
  readonly statusExt: string;
  constructor(statusExt: string, message: string) {
    super(message);
    this.statusExt = statusExt;
  }
}

/**
 * The availability API answered a lookup with an error. Its `code` and message are archive.org's: `timeout` ("client
 * timeout at 5.0 seconds", its own limit, which passes) or `upstream_error` ("query failed with status_code=403").
 * That 403 is `refused`: archive.org won't look the link up. Every lookup of wbir.com, wkyc.com and tennessean.com got
 * it in December 2026, and CyberSquirrel1 had coded 8 of its 9 sources there E, excluded. It says so of a link only
 * while other lookups work (controlLookup).
 */
export class AvailabilityError extends AnsweredError {
  readonly code: string;
  readonly refused: boolean;
  constructor(code: string, detail = "") {
    super(`availability API: ${code}${detail ? ` (${detail})` : ""}`);
    this.code = code;
    this.refused = code === "upstream_error" && /\bstatus_code=403\b/.test(detail);
  }
}

/** An HTTP failure: a 4xx is archive.org answering, a 5xx isn't. */
const httpError = (what: string, status: number) => (status < 500 ? new AnsweredError(`${what}: HTTP ${status}`) : new Error(`${what}: HTTP ${status}`));

let shared: HttpGet | undefined;
/** For callers that pass no http: one polite client, with the User-Agent every intake request sends. */
function defaultHttp(): HttpGet {
  shared ??= makeHttp({ userAgent: userAgent(loadIntakeConfig().siteUrl), minIntervalMs: 2_000, retries: 0, timeoutMs: 60_000 });
  return shared;
}

/** Text from archive.org, made safe to print: no control characters, and short. */
const clean = (value: unknown) =>
  typeof value === "string"
    ? value
        .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
        .trim()
        .slice(0, 300)
    : undefined;
/** SPN2's reason, when it looks like one ("error:not-found"); anything else is "error:unknown". */
const statusExtOf = (value: unknown) => (typeof value === "string" && /^error:[a-z0-9-]{1,60}$/.test(value) ? value : "error:unknown");

async function jsonOf(res: Response, what: string): Promise<Record<string, unknown>> {
  const text = await res.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`${what}: not JSON (HTTP ${res.status})`);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error(`${what}: not a JSON object`);
  return body as Record<string, unknown>;
}

/**
 * The API's `error`, an object ({code, message}) or a string: a code that looks like one, and the message cleaned and
 * short. Its backend's 429 is archive.org asking for fewer requests, whatever the HTTP status says.
 */
function availabilityError(error: unknown): Error {
  if (typeof error === "string") return new AvailabilityError("error", clean(error)?.slice(0, 200));
  const e = (typeof error === "object" ? error : {}) as { code?: unknown; message?: unknown };
  const code = typeof e.code === "string" && /^[a-z0-9_.-]{1,60}$/i.test(e.code) ? e.code : "unknown";
  const detail = clean(e.message)?.slice(0, 200);
  if (code === "upstream_error" && /\bstatus_code=429\b/.test(detail ?? "")) return new WaybackBusy(`availability API: ${code} (${detail})`);
  return new AvailabilityError(code, detail);
}

export type Availability = {
  /** True only for a capture of the page itself (status 200), not of a 404 or a redirect. */
  archived: boolean;
  snapshotUrl?: string;
  /** The closest capture's HTTP status and Wayback timestamp, saved or not. */
  status?: string;
  timestamp?: string;
};

/**
 * The capture closest to `timestamp` (1 to 14 digits of YYYYMMDDhhmmss; the latest when absent). Only a capture with
 * status 200 counts as saved. An error field or a 4xx (AvailabilityError), a 5xx, a body that isn't the API's JSON or a
 * timeout throws, so the caller doesn't read a failed lookup as "never saved".
 */
export async function checkAvailability(url: string, http: HttpGet = defaultHttp(), opts: { timestamp?: string } = {}): Promise<Availability> {
  if (opts.timestamp !== undefined && !/^\d{1,14}$/.test(opts.timestamp)) throw new Error(`availability API: timestamp must be 1 to 14 digits (YYYYMMDDhhmmss), got "${opts.timestamp}"`);
  const query = `url=${encodeURIComponent(url)}${opts.timestamp ? `&timestamp=${opts.timestamp}` : ""}`;
  const res = await http(`${AVAILABILITY_API}?${query}`, { headers: { Accept: "application/json" } });
  if (res.status === 429) {
    await res.body?.cancel();
    throw new WaybackBusy("availability API: HTTP 429 (too many requests)");
  }
  if (!res.ok) {
    await res.body?.cancel();
    if (res.status < 500) throw new AvailabilityError(`HTTP ${res.status}`);
    throw new Error(`availability API: HTTP ${res.status}`);
  }
  const body = await jsonOf(res, "availability API");
  if (body.error !== undefined && body.error !== null) throw availabilityError(body.error);
  const snapshots = body.archived_snapshots;
  if (!snapshots || typeof snapshots !== "object") throw new Error("availability API: no archived_snapshots in the answer");
  const closest = (snapshots as { closest?: Record<string, unknown> }).closest;
  if (!closest || typeof closest !== "object") return { archived: false };
  const status = typeof closest.status === "string" && /^[0-9-]{1,3}$/.test(closest.status) ? closest.status : undefined;
  const timestamp = typeof closest.timestamp === "string" && TIMESTAMP.test(closest.timestamp) ? closest.timestamp : undefined;
  const archived = closest.available === true && status === "200" && timestamp !== undefined;
  return {
    archived,
    ...(archived ? { snapshotUrl: snapshotUrl(timestamp as string, url) } : {}),
    ...(status ? { status } : {}),
    ...(timestamp ? { timestamp } : {}),
  };
}

/** A page the Wayback Machine surely has, looked up near a date it has a copy from. */
export const CONTROL = { url: "https://example.com/", timestamp: "20200101" };
/**
 * Tries of the control before lookups are taken to be broken: archive.org's 5-second timeout hits a working lookup now
 * and then (example.com's own, on 9 December 2026). The client spaces them, as any lookups.
 */
export const CONTROL_TRIES = 3;

/**
 * Whether lookups work at all, asked after one got an error: undefined when the control's copy is found, or why not.
 * Without it an outage that answers in JSON, or an index refusing everyone, would read as each link's own refusal. A
 * 429 throws WaybackBusy.
 */
export async function controlLookup(http: HttpGet = defaultHttp(), enough?: () => boolean): Promise<string | undefined> {
  let why = "";
  for (let i = 0; i < CONTROL_TRIES; i++) {
    // Past the run's time, a failed try proves nothing about archive.org: no answer, not broken lookups.
    if (i > 0 && enough?.()) throw new TimeUp(`the control lookup of ${CONTROL.url} failed once (${why}) and the run's time is up`);
    try {
      if ((await checkAvailability(CONTROL.url, http, { timestamp: CONTROL.timestamp })).archived) return undefined;
      why = "availability API: no copy found";
    } catch (error) {
      if (error instanceof WaybackBusy) throw error;
      why = (error as Error).message;
    }
  }
  return `the control lookup of ${CONTROL.url} failed ${CONTROL_TRIES} times (${why})`;
}

/** Times a link's lookup must be refused, in all, before archive.org is taken to refuse the link. */
const REFUSED_TRIES = 3;

/** What a run knows of archive.org's lookups: `works` once its control lookup has. One object a run. */
export type LookupState = { works?: boolean };

/**
 * A link's lookup as a run needs it: the API's answer; `refused`, when archive.org won't look this link up; or
 * `down`, when its lookups are broken for everyone. Each of the two says why. Anything else throws, as
 * checkAvailability does.
 *
 * The run's first error answer asks the control first, and so does the first refusal of each link. Then a refused
 * link is looked up twice more: an index refusing only some lookups lets the control through, and its one refusal
 * would otherwise cost an ordinary link a month as E. A copy found on a later try counts; any other answer after a
 * refusal (no copy, archive.org's silence, our timeout) is no answer, and not silence either, since archive.org has
 * just answered. When `enough` says the run's time is up, no further lookup is made: no answer.
 */
export async function lookUp(
  url: string,
  http: HttpGet,
  opts: { timestamp?: string; enough?: () => boolean },
  state: LookupState,
): Promise<Availability | { refused: string } | { down: string }> {
  let refusal: AvailabilityError | undefined;
  for (let i = 0; i < REFUSED_TRIES; i++) {
    if (refusal && opts.enough?.()) throw new TimeUp(`${refusal.message}; no time left to look it up again`);
    try {
      const found = await checkAvailability(url, http, { ...(opts.timestamp ? { timestamp: opts.timestamp } : {}) });
      if (refusal && !found.archived) throw new AnsweredError(`${refusal.message}, then no copy`);
      return found;
    } catch (error) {
      if (refusal && !(error instanceof WaybackBusy) && !(error instanceof AnsweredError)) throw new AnsweredError(`${refusal.message}, then ${(error as Error).message}`);
      if (!(error instanceof AvailabilityError)) throw error;
      if (!refusal && (error.refused || !state.works)) {
        if (opts.enough?.()) throw new TimeUp(`${error.message}; no time left for the control lookup`);
        const broken = await controlLookup(http, opts.enough);
        if (broken) return { down: `${error.message}; ${broken}` };
        state.works = true;
      }
      if (!error.refused) throw error;
      refusal = error;
    }
  }
  return { refused: refusal?.message ?? "" };
}

const authorized = (keys: IaKeys) => ({ Accept: "application/json", Authorization: `LOW ${keys.access}:${keys.secret}` });

/**
 * Asks SPN2 to capture the page: its job id, to poll. A 429 throws WaybackBusy, refused keys KeysRefused, and an answer
 * without a job AnsweredError (CaptureRefused when it gives a reason).
 */
export async function submitCapture(url: string, keys: IaKeys, http: HttpGet = defaultHttp()): Promise<{ jobId: string }> {
  const res = await http(SAVE_API, {
    method: "POST",
    headers: { ...authorized(keys), "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ url }).toString(),
  });
  if (res.status === 429) {
    await res.body?.cancel();
    throw new WaybackBusy("Save Page Now: HTTP 429 (too many requests)");
  }
  if (res.status === 401 || res.status === 403) {
    await res.body?.cancel();
    throw new KeysRefused(`Save Page Now refused the request (HTTP ${res.status}): are the IA_ACCESS_KEY and IA_SECRET_KEY secrets right?`);
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw httpError("Save Page Now", res.status);
  }
  const body = await jsonOf(res, "Save Page Now");
  if (typeof body.job_id === "string" && body.job_id.length > 0 && body.job_id.length <= 200) return { jobId: body.job_id };
  const message = clean(body.message);
  if (body.status === "error") throw new CaptureRefused(statusExtOf(body.status_ext), `Save Page Now refused the capture: ${message ?? statusExtOf(body.status_ext)}`);
  throw new AnsweredError(`Save Page Now gave no job id${message ? `: ${message}` : ""}`);
}

export type CaptureStatus = {
  status: "success" | "pending" | "error";
  /** The capture's Wayback timestamp, on success. */
  timestamp?: string;
  /**
   * The page the capture is of, on success: SPN2's original_url, which "contains the final URL after following
   * potential redirects" (SPN2's docs), so a link that redirects names where it led.
   */
  finalUrl?: string;
  /** SPN2's reason, on error: error:not-found, error:blocked and so on. */
  statusExt?: string;
  message?: string;
};

/** One look at a capture job. A 429 throws WaybackBusy; any other failure throws, and the caller looks again. */
export async function pollCapture(jobId: string, keys: IaKeys, http: HttpGet = defaultHttp()): Promise<CaptureStatus> {
  const res = await http(`${STATUS_API}${encodeURIComponent(jobId)}`, { headers: authorized(keys) });
  if (res.status === 429) {
    await res.body?.cancel();
    throw new WaybackBusy("Save Page Now status: HTTP 429 (too many requests)");
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw httpError("Save Page Now status", res.status);
  }
  const body = await jsonOf(res, "Save Page Now status");
  if (body.status === "pending") return { status: "pending" };
  if (body.status === "success") {
    const timestamp = typeof body.timestamp === "string" && TIMESTAMP.test(body.timestamp) ? body.timestamp : undefined;
    // Not cut to clean()'s 300 characters: a link can be longer, and sameStory compares the whole of it.
    const finalUrl = typeof body.original_url === "string" && body.original_url.length <= 2_000 ? body.original_url.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim() : "";
    return { status: "success", ...(timestamp ? { timestamp } : {}), ...(finalUrl ? { finalUrl } : {}) };
  }
  if (body.status === "error") {
    const message = clean(body.message);
    return { status: "error", statusExt: statusExtOf(body.status_ext), ...(message ? { message } : {}) };
  }
  throw new AnsweredError(`Save Page Now status: unexpected status ${JSON.stringify(clean(String(body.status)))}`);
}

/** Query pairs that never tell two stories apart: tracking parameters, and the AMP switch. */
const NOT_THE_STORY = /^(utm_.+|fbclid|gclid|ocid|mc_cid|mc_eid|cmpid|amp)$/i;
const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const decoded = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/**
 * A link as two are compared: the host without a leading www., m., mobile. or amp.; the path decoded and lower-cased,
 * without trailing slashes or an amp segment (/amp/... or .../amp); the query without NOT_THE_STORY pairs, in order.
 */
function linkParts(s: string) {
  if (!URL.canParse(s)) return undefined;
  const u = new URL(s);
  if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
  const path = decoded(u.pathname).toLowerCase().replace(/\/+$/, "").replace(/\/amp$/, "").replace(/^\/amp(?=\/)/, "");
  const query = u.search
    .slice(1)
    .split("&")
    .filter((pair) => pair !== "" && !NOT_THE_STORY.test(decoded(pair.split("=", 1)[0] ?? "")) && pair.toLowerCase() !== "outputtype=amp")
    .sort()
    .join("&");
  return { host: u.hostname.replace(/^(www|m|mobile|amp)\./, ""), port: u.port, path, query };
}

/** Query keys a redirector link (Google's /url?…&url=<target>, a site's ?targetUrl=<target>) puts its target under. */
const TARGET_KEY = /^(url|u|q|target|targeturl|dest|destination|redirect)$/i;
/** The http(s) link a redirector link points to, or undefined for an ordinary link. */
function redirectTarget(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined;
  for (const [key, value] of new URL(url).searchParams) {
    if (TARGET_KEY.test(key) && /^https?:\/\//i.test(value) && URL.canParse(value)) return value;
  }
  return undefined;
}

/** Words for a kind of place: a page about a county or a township is the place's page, not a story's. */
const PLACE_KINDS = new Set("county counties city town township village borough parish district province state region".split(" "));
const wordsOf = (s: string) => fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/**
 * Whether a capture of `final`, where SPN2 landed after following the link `url`'s redirects, is a copy of the story
 * the headline `title` names, `place` being its incident's city and region. It is when `final` is the link itself
 * (linkParts: its scheme, the host's www., m., mobile. or amp., trailing slashes, an amp segment, tracking parameters,
 * the order of its query and the case of its path aside), that page with a slug added (/article/50123 to
 * /article/50123/squirrel-causes-outage), or the same address on another host (twitter.com to x.com: a site that
 * moved). A redirector link is judged by its target. Elsewhere, it is when a slug in its path, a segment of three words
 * or more, carries the story: two of the headline's distinctive words (distinctiveWords), not all of them the place's
 * (its city's and region's words, or a word such as county), or else a segment of four words or more, most of them the
 * headline's and not the place's, one of them distinctive (a one-word headline's slug, renamed). That is a WordPress
 * /?p=<id> link's permalink, a renamed slug, a story moved within its site. A town's or a tag's page can have a segment
 * of three words (/west-palm-beach/, /tag/east-providence-police/), but its words are the place's, and a one-word
 * headline's one word proves nothing alone. So such a page never counts, nor does a section, the site's front page or
 * a section above the link, where a redirect sends a story that is gone: the snapshot link would replay that redirect,
 * so a run gives it N, never a Y. One limit stays: a WordPress site that guesses a missing post's address (/slug/ to
 * /slug-2/) can't be told from a renamed slug.
 */
export function sameStory(url: string, final: string, title = "", place: readonly string[] = []): boolean {
  const target = redirectTarget(url);
  if (target && target !== url && sameStory(target, final, title, place)) return true;
  const a = linkParts(url);
  const b = linkParts(final);
  if (!a || !b) return false;
  const site = a.host === b.host && a.port === b.port;
  if (site && a.query === b.query && (a.path === b.path || (a.path !== "" && b.path.startsWith(`${a.path}/`)))) return true;
  if (b.path === "" || (site && a.path.startsWith(`${b.path}/`))) return false;
  if (!site && a.path === b.path && a.query === b.query) return true;
  const words = distinctiveWords(title, a.host);
  if (words.length === 0) return false;
  // A region's two-letter code (IN, ME) reads as a common word: only longer words name the place.
  const placeWords = new Set([...place.flatMap(wordsOf).filter((w) => w.length > 2), ...PLACE_KINDS]);
  const slugs = b.path
    .split("/")
    .map(wordsOf)
    .filter((segment) => segment.length >= 3);
  const found = words.filter((w) => slugs.some((segment) => segment.includes(w)));
  if (found.length >= 2 && found.some((w) => !placeWords.has(w))) return true;
  const headline = new Set(wordsOf(title));
  return slugs.some((segment) => {
    const shared = segment.filter((w) => headline.has(w) && !placeWords.has(w));
    return segment.length >= 4 && 2 * shared.length > segment.length && shared.some((w) => words.includes(w));
  });
}

/** A capture's outcome as the source's Wayback code: success is Y, a site that blocks archiving B, anything else N. */
export function toArchiveStatus(r: CaptureStatus): "Y" | "B" | "N" {
  if (r.status === "success" && r.timestamp !== undefined && TIMESTAMP.test(r.timestamp)) return "Y";
  if (r.status === "error" && (r.statusExt === "error:blocked" || r.statusExt === "error:blocked-url")) return "B";
  return "N";
}

/**
 * SPN2's reason when the page's own site sends Save Page Now a 429 (SPN2's docs): about that host, not about us. The
 * link gets N with the time it was checked, like any page not saved (tried again a week later), and the host's other
 * links wait for the next run. Stopping the run on it held the whole backlog behind one refusing site (twitter.com);
 * leaving the link due would have every run ask that site again.
 */
export const HOST_REFUSES = "error:too-many-requests";

/** SPN2 reasons that stop the run: too many captures of ours at once, or our day's bandwidth used. */
export const STOPS_THE_RUN = new Set(["error:user-session-limit", "error:max-daily-bandwidth", "error:max-daily-bandwidth-from-ip"]);

/**
 * SPN2 reasons that say nothing about the page: SPN2's own trouble, or limits that pass (the link's captures for the
 * day, the host's bandwidth). The source stays as it was and is tried on the next run, and the run holds off the
 * link's site until then. Every other reason is an answer about the page, error:browsing-timeout too: like
 * error:soft-time-limit-exceeded, it is most often a page too heavy for SPN2's browser, and as no answer it would be
 * tried, for minutes, on every run.
 */
export const NOT_ABOUT_THE_PAGE = new Set([
  ...STOPS_THE_RUN,
  "error:too-many-daily-captures",
  "error:max-daily-bandwidth-host",
  "error:no-browsers-available",
  "error:celery",
  "error:internal-server-error",
  "error:job-failed",
  "error:capture-location-error",
  "error:cannot-fetch",
  "error:proxy-error",
  "error:blocked-client-ip",
  "error:unknown",
]);
