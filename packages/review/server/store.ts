// The review desk's files: the queue it reads, and what a decision writes. Approve writes a published incident and
// removes the queue file; reject logs each article in data/rejected/ (never queued again) and removes it. Every
// decision also appends a line to data/reviews/<YYYY-MM>.jsonl for T5.2's gate.
//
// Every write goes to a temp file, then a rename, so no reader ever sees half a file. Operations run one at a time,
// so two decisions never interleave and a listing never meets a half-made decision. Each decision checks everything
// it will write before it writes anything, and one retried after a failure partway (a file locked on Windows, Ctrl+C)
// finishes the job without writing any line twice.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import type { Dirent } from "node:fs";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { CAUSES, ID_PATTERN, IncidentInputSchema, QueueItemSchema, REJECT_REASONS, ReviewLineSchema, incidentId, incidentPath, loadReference, makeIncidentSchema } from "@oo/schema";
import type { Incident, IncidentInput, QueueItem, RejectReason, ReviewLine } from "@oo/schema";
import { canonicalUrl } from "@oo/pipeline/intake/canonical";
import { stableJson } from "@oo/pipeline/json";
import { NEAR_DAYS, NEAR_KM, daysApart, distanceKm, indexIncidents, indexedFile } from "@oo/pipeline/intake/published-index";
import type { Indexed, PublishedIndex } from "@oo/pipeline/intake/published-index";
import { removeFile, writeAtomic } from "@oo/pipeline/intake/queue";
import type { RejectedLine } from "@oo/pipeline/intake/types";
import { diffIncident, draftIncident, queueOrder } from "../shared/input.ts";
import type { QueueEntry } from "../shared/input.ts";

/** A request the desk refuses: 400 for what the reviewer sent, 409 for an item already decided, changed or never there. */
export class StoreError extends Error {
  override name = "StoreError";
  readonly status: 400 | 409;
  readonly issues: string[];
  constructor(status: 400 | 409, message: string, issues: string[] = []) {
    super(message);
    this.status = status;
    this.issues = issues;
  }
}

/**
 * `version` is the card's version as the page listed it: a decision on a card whose file has changed since is
 * refused with 409. Left out (as in tests), it isn't checked.
 */
export type DecisionOptions = { seconds?: number; now?: Date; version?: string };
/** One card of a bulk reject, with its version and the seconds spent on it. */
export type BulkCard = { qid: string; version?: string; seconds?: number };

export type Store = {
  /**
   * Reads the published incidents for the "near" lists (a third of a second for the archive), so the first decision
   * doesn't wait for it. Later approvals join the index; incidents a git pull brings meanwhile join at the next start.
   */
  prepare(): void;
  /** The whole queue in the desk's order (queueOrder), each item with its version. */
  list(): Promise<QueueEntry[]>;
  get(qid: string): Promise<QueueEntry | undefined>;
  /** Writes the published incident and returns its id. */
  approve(qid: string, input: IncidentInput, reviewer: string, opts?: DecisionOptions): Promise<string>;
  reject(qid: string, reason: RejectReason, reviewer: string, opts?: DecisionOptions): Promise<void>;
  /** Rejects every card with one reason, each with its own lines; nothing at all when one of them is gone or changed. */
  rejectMany(cards: BulkCard[], reason: RejectReason, reviewer: string, opts?: { now?: Date }): Promise<void>;
  /**
   * Merges a card into a published incident (T4.2): its new articles become sources, the larger counts are kept,
   * `updated` is set and the queue file goes. Returns the incident's id. Never into an archive row (cs1-*).
   */
  merge(qid: string, into: string, reviewer: string, opts?: DecisionOptions): Promise<string>;
  /** Published incidents within 50 km and 2 days of a point and date, of one cause or any, nearest first. */
  near(lat: number, lon: number, date: string, cause?: string): Promise<NearIncident[]>;
  /** The lists the edit form picks from. */
  reference(): DeskReference;
  /** Runs an operation in turn with the decisions, so a lead's release (T5.6) never interleaves with one. */
  inTurn<T>(op: () => Promise<T>): Promise<T>;
};

/** A published incident as the desk's merge list shows it. */
export type NearIncident = { id: string; km: number; date: string; title: string; cause: string; agent?: string; place: string; customers?: number | null; sources: number };
/** The edit form's lists: causes, agents with their cause, targets, countries, and the region codes of the countries regions.json lists. */
export type DeskReference = {
  causes: string[];
  agents: Record<string, { label: string; cause: string }>;
  targets: Record<string, string>;
  countries: Record<string, string>;
  regions: Record<string, string[]>;
};

/** The larger of two counts: a number beats not reported (null), which beats not checked (absent). */
function larger(a: number | null | undefined, b: number | null | undefined): number | null | undefined {
  if (typeof a === "number" && typeof b === "number") return Math.max(a, b);
  if (typeof a === "number") return a;
  if (typeof b === "number") return b;
  return a === null || b === null ? null : undefined;
}

/** A link as intake recognises it; a link that doesn't parse is compared as written. */
function canonicalOf(url: string): string {
  try {
    return canonicalUrl(url);
  } catch {
    return url;
  }
}

/** A queue file's version: the first 16 hex digits of the SHA-256 of its text. */
export const versionOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

const QID = /^q-[0-9a-f]{10}$/;
const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
const issuesOf = (issues: { path: PropertyKey[]; message: string }[]) => issues.map((i) => `${i.path.map(String).join(".") || "(incident)"}: ${i.message}`);
/** A 400 whose message lists what is wrong, field by field. */
const invalid = (issues: string[]) => new StoreError(400, `the incident isn't valid: ${issues.join("; ")}`, issues);
const missingFile = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

/**
 * Appends lines to a .jsonl file by writing the whole file anew to a temp file, then renaming it into place. A line
 * whose key (`keyOf`) matches a line already in the file is left out: a decision retried after a failure partway
 * doesn't log anything twice.
 */
async function appendLines<T>(file: string, values: T[], keyOf: (value: unknown) => string | undefined): Promise<void> {
  let before = "";
  try {
    before = await readFile(file, "utf8");
  } catch (error) {
    if (!missingFile(error)) throw error;
  }
  const present = new Set<string>();
  for (const line of before.split("\n")) {
    if (!line.trim()) continue;
    try {
      const key = keyOf(JSON.parse(line));
      if (key !== undefined) present.add(key);
    } catch {
      // a line that doesn't parse can't be one of ours; npm run validate reports it
    }
  }
  const fresh = values.filter((v) => !present.has(keyOf(v) ?? ""));
  if (fresh.length === 0) return;
  await mkdir(dirname(file), { recursive: true });
  const lead = before === "" || before.endsWith("\n") ? "" : "\n";
  await writeAtomic(file, `${before}${lead}${fresh.map((v) => JSON.stringify(v)).join("\n")}\n`);
}

/** A review line is one decision on one queue item; a rejected line, one article of one rejected item. */
const reviewKey = (v: unknown) => {
  const l = v as Partial<ReviewLine>;
  return l.qid === undefined ? undefined : `${l.qid} ${l.decision} ${l.id ?? ""}`;
};
/**
 * The key a decision's review line is written under: reviewKey when the call finishes a decision already logged (its
 * line is there, so it isn't written twice), none otherwise. A decision made after one undone by hand gets its own
 * line, and as the later line it wins.
 */
const reviewKeyWhen = (finishing: (qid: string) => boolean) => (v: unknown) => {
  const qid = (v as Partial<ReviewLine>).qid;
  return typeof qid === "string" && finishing(qid) ? reviewKey(v) : undefined;
};
const rejectedKey = (v: unknown) => {
  const l = v as Partial<RejectedLine>;
  return l.qid === undefined ? undefined : `${l.qid} ${l.canonical}`;
};

/** The origins an approve at the desk writes (from the first article's `via`). */
const DESK_ORIGINS = new Set(["intake", "lead", "tip"]);
/**
 * Whether an incident's file is this card's own approval: written by the desk, and citing the card's first link,
 * which with its date gives the incident's id. Another card can't share that link (a card's qid comes from it), so
 * an incident under that id that isn't one is the same story added another way, by hand or from the archive.
 */
function cardsApproval(text: string, q: QueueItem): boolean {
  const first = q.articles[0];
  if (!first) return false;
  try {
    const i = JSON.parse(text) as { origin?: unknown; sources?: { url?: unknown }[] };
    if (typeof i.origin !== "string" || !DESK_ORIGINS.has(i.origin)) return false;
    const key = canonicalOf(first.url);
    return (i.sources ?? []).some((s) => typeof s.url === "string" && canonicalOf(s.url) === key);
  } catch {
    return false;
  }
}

/** The same incident, whenever it was written: every field but `added` and `updated` equal. */
function sameIncident(text: string, incident: Incident): boolean {
  try {
    const written = JSON.parse(text) as Record<string, unknown>;
    return stableJson({ ...written, added: "", updated: "" }) === stableJson({ ...incident, added: "", updated: "" });
  } catch {
    return false;
  }
}

/**
 * `copy`: the folder is a copy of the repo's data (`npm run review -- --data-dir <copy>`), so the desk's messages name
 * its files in full, never the repo's data/ (where the same qids are real cards), and call nothing published.
 */
export function makeStore(dataDir: string, referenceDir = join(dataDir, "reference"), opts: { copy?: boolean } = {}): Store {
  const ref = loadReference(referenceDir);
  const incidentSchema = makeIncidentSchema(ref);
  const queueDir = join(dataDir, "queue");
  /** This machine's stubs of archive-only leads (T5.6, git-ignored): read and decided as queue files are. */
  const stubDir = join(dataDir, "leads", "local");
  /** Where a card's file is: the queue, or the stubs. */
  const queueFile = (qid: string) => {
    const queued = join(queueDir, `${qid}.json`);
    const stub = join(stubDir, `${qid}.json`);
    return !existsSync(queued) && existsSync(stub) ? stub : queued;
  };
  const reviewLog = (at: string) => join(dataDir, "reviews", `${at.slice(0, 7)}.jsonl`);
  const rejectedLog = (at: string) => join(dataDir, "rejected", `${at.slice(0, 7)}.jsonl`);
  const copy = opts.copy === true;
  /** A file of the data folder as messages name it: under data/ from the repo's root, or in full for a copy. */
  const shown = (...parts: string[]) => (copy ? join(dataDir, ...parts) : ["data", ...parts].join("/"));
  const shownFile = (file: string) => shown(...relative(dataDir, file).split(sep));

  let chain: Promise<unknown> = Promise.resolve();
  /** One operation at a time, in the order they arrive. */
  function serial<T>(op: () => Promise<T>): Promise<T> {
    const run = chain.then(op, op);
    chain = run.catch(() => undefined);
    return run;
  }

  /** A queue file with its version; undefined when it isn't there (decided meanwhile, or removed by a git pull). */
  async function readEntry(name: string): Promise<QueueEntry | undefined> {
    let text: string | undefined;
    for (const dir of [queueDir, stubDir]) {
      try {
        text = await readFile(join(dir, name), "utf8");
        break;
      } catch (error) {
        if (!missingFile(error)) throw error;
      }
    }
    if (text === undefined) return undefined;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      throw new Error(`queue/${name} isn't valid JSON (${(error as Error).message}): fix or restore that file`);
    }
    const parsed = QueueItemSchema.safeParse(raw);
    if (!parsed.success) throw new Error(`queue/${name}: ${issuesOf(parsed.error.issues).join("; ")}`);
    return { ...parsed.data, version: versionOf(text) };
  }

  async function itemOf(qid: string, version?: string): Promise<QueueEntry> {
    if (!QID.test(qid)) throw new StoreError(400, `"${qid}" is not a queue item id`);
    const entry = await readEntry(`${qid}.json`);
    if (!entry) throw new StoreError(409, `${qid} is no longer in the queue: decided already, or never there`);
    if (version !== undefined && version !== entry.version) {
      throw new StoreError(409, `${qid} has changed since the page showed it (intake added to the outage): look at it again`);
    }
    return entry;
  }

  // The published incidents, kept in step with the files at each use: a git pull can bring or take incidents while the
  // desk runs, and a review line may only name incidents that are files (npm run validate checks). A file is read
  // again only when its size or time changed.
  let published: PublishedIndex | undefined;
  let indexedFiles = new Map<string, { mtimeMs: number; size: number; indexed: Indexed | undefined }>();
  function publishedIndex(): PublishedIndex {
    let entries: Dirent[] = [];
    try {
      entries = readdirSync(join(dataDir, "incidents"), { recursive: true, withFileTypes: true });
    } catch {
      // no incidents yet
    }
    const now = new Map<string, { mtimeMs: number; size: number; indexed: Indexed | undefined }>();
    let changed = false;
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const path = join(entry.parentPath, entry.name);
      let st: { mtimeMs: number; size: number };
      try {
        st = statSync(path);
      } catch {
        continue;
      }
      const known = indexedFiles.get(path);
      if (known && known.mtimeMs === st.mtimeMs && known.size === st.size) {
        now.set(path, known);
        continue;
      }
      now.set(path, { mtimeMs: st.mtimeMs, size: st.size, indexed: indexedFile(path) });
      changed = true;
    }
    if (now.size !== indexedFiles.size) changed = true;
    indexedFiles = now;
    if (changed || !published) published = indexIncidents([...now.values()].flatMap((f) => (f.indexed ? [f.indexed] : [])));
    return published;
  }

  /** A decision as its review line has it; `urls` are the card's links when it was made (about()'s articles). */
  type Decided = { decision: "approve" | "reject" | "merge"; at: string; id?: string; reason?: string; urls?: string[] };
  const reviewLogs = new Map<string, { mtimeMs: number; size: number; byQid: Map<string, Decided> }>();
  /** The last decision the review logs hold for a queue item, if any. Each month's log is read again only when it changed. */
  function decidedBefore(qid: string): Decided | undefined {
    const dir = join(dataDir, "reviews");
    let names: string[] = [];
    try {
      names = readdirSync(dir).filter((n) => n.endsWith(".jsonl")).sort();
    } catch {
      return undefined;
    }
    let last: Decided | undefined;
    for (const name of names) {
      const path = join(dir, name);
      let st: { mtimeMs: number; size: number; isFile(): boolean };
      try {
        st = statSync(path);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      let log = reviewLogs.get(path);
      if (!log || log.mtimeMs !== st.mtimeMs || log.size !== st.size) {
        let content: string;
        try {
          content = readFileSync(path, "utf8");
        } catch {
          continue; // a log that can't be read now fails the decision's own write, which says why
        }
        const byQid = new Map<string, Decided>();
        for (const text of content.split("\n")) {
          if (!text.trim()) continue;
          let l: Partial<ReviewLine>;
          try {
            l = JSON.parse(text) as Partial<ReviewLine>;
          } catch {
            continue; // npm run validate names a broken line
          }
          if (typeof l.qid !== "string" || typeof l.at !== "string" || (l.decision !== "approve" && l.decision !== "reject" && l.decision !== "merge")) continue;
          const urls = Array.isArray(l.articles) ? l.articles.flatMap((a) => (typeof a?.url === "string" ? [a.url] : [])) : undefined;
          byQid.set(l.qid, { decision: l.decision, at: l.at, ...(l.id ? { id: l.id } : {}), ...(l.reason ? { reason: l.reason } : {}), ...(urls?.length ? { urls } : {}) });
        }
        log = { mtimeMs: st.mtimeMs, size: st.size, byQid };
        reviewLogs.set(path, log);
      }
      last = log.byQid.get(qid) ?? last;
    }
    return last;
  }

  /**
   * Whether incident `id` holds every link among its sources: a merge of them that is still in place. The links are
   * the ones the merge's review line logged, not the card's as it is now: intake can add a later story to an open card.
   */
  async function holdsArticles(id: string, urls: string[]): Promise<boolean> {
    const file = await incidentFileOf(id);
    if (!file) return false;
    let sources: { url?: string }[];
    try {
      sources = (JSON.parse(await readFile(file, "utf8")) as { sources?: { url?: string }[] }).sources ?? [];
    } catch {
      return false;
    }
    const have = new Set(sources.flatMap((s) => (s.url ? [canonicalOf(s.url)] : [])));
    return urls.every((u) => have.has(canonicalOf(u)));
  }

  /** Whether the rejected log of the month a reject was made still has lines for the card: a reject still in place. */
  async function rejectedLinesFor(qid: string, at: string): Promise<boolean> {
    let text: string;
    try {
      text = await readFile(rejectedLog(at), "utf8");
    } catch {
      return false;
    }
    return text.split("\n").some((l) => {
      if (!l.includes(qid)) return false;
      try {
        return (JSON.parse(l) as { qid?: string }).qid === qid;
      } catch {
        return false;
      }
    });
  }

  /** The index and the incident files it was built from: one walk of them (a listing and a stat each) per decision. */
  function incidentsNow(): { index: PublishedIndex; files: string[] } {
    const index = publishedIndex();
    return { index, files: [...indexedFiles.keys()] };
  }

  /**
   * An approve of this card that stopped after writing its incident and before its review line (the desk stopped
   * just then): an incident that is the card's approval (cardsApproval). An id is a date and a hash of the first
   * link, and the desk can't change a card's links, so that file is named <some date>-<the hash>.json whatever date
   * the approve gave it: the card's own, one edited, or the one a card without a date got. `files` is the listing
   * incidentsNow took for this decision, so a bulk reject walks the incidents once, not once per card.
   */
  async function stoppedApprove(q: QueueItem, files: string[]): Promise<Decided | undefined> {
    const first = q.articles[0];
    if (!first) return undefined;
    const tail = `-${incidentId("2000-01-01", first.url).slice("20000101-".length)}.json`;
    for (const file of files) {
      if (!file.endsWith(tail)) continue;
      let text: string;
      try {
        text = await readFile(file, "utf8");
      } catch {
        continue;
      }
      if (!cardsApproval(text, q)) continue;
      const added = (JSON.parse(text) as { added?: unknown }).added;
      return { decision: "approve", at: typeof added === "string" ? added : "earlier", id: basename(file, ".json") };
    }
    return undefined;
  }

  /**
   * A queue item with a decision still in place although its queue file is still here: that decision didn't finish
   * (the file couldn't be removed, or the desk stopped). Its review line names it; or, when an approve stopped before
   * writing its line, its incident does (stoppedApprove). Only the same decision may finish it, since another would
   * contradict what was written: a published incident, links in the rejected log. Returns true when this call is
   * that decision, finishing it. A decision undone by hand no longer counts: a merge whose incident was put back
   * without the card's articles, a reject whose rejected lines were taken out (its review line stays, as the log only
   * gains lines, and the next decision's line wins), an approve whose incident is gone. The 409 never says to delete
   * an incident: incident files are never deleted (review lines, queue items and the site may name them), and a
   * wrong approval is retracted instead.
   */
  async function onlyToFinish(q: QueueItem, decision: Decided["decision"], id: string | undefined, files: string[]): Promise<boolean> {
    const qid = q.qid;
    const logged = decidedBefore(qid);
    const inPlace = async (d: Decided) =>
      d.decision === "approve"
        ? Boolean(d.id && (await incidentFileOf(d.id)))
        : d.decision === "merge"
          ? Boolean(d.id && (await holdsArticles(d.id, d.urls ?? q.articles.map((a) => a.url))))
          : rejectedLinesFor(qid, d.at);
    const before = logged && (await inPlace(logged)) ? logged : await stoppedApprove(q, files);
    if (!before) return false;
    const incidentFile = before.id ? await incidentFileOf(before.id) : undefined;
    const links = before.urls ?? q.articles.map((a) => a.url);
    if (before.decision === decision && (decision === "reject" || before.id === id)) return true;
    const month = before.at.slice(0, 7);
    const stopped = (what: string) => `${qid} was already ${what} (${before.at}), but its queue file is still here, so that decision didn't finish.`;
    const lineWins = "Its review line can stay: the next decision's line wins.";
    if (before.decision === "approve") {
      throw new StoreError(
        409,
        `${stopped(`approved as ${before.id}`)} To keep it, delete ${shown("queue", `${qid}.json`)} (its incident is ${copy ? "written in this copy" : "published"}). ` +
          "An approval isn't undone by deleting its incident: incident files are never deleted, as other review lines, queue items and the site may name them. A wrong approval is retracted instead (docs/runbook.md, Review desk).",
      );
    }
    if (before.decision === "merge") {
      const listed = links.length <= 3 ? links.join(", ") : `${links.slice(0, 3).join(", ")} and ${links.length - 3} more, in its line in ${shown("reviews", `${month}.jsonl`)}`;
      throw new StoreError(
        409,
        `${stopped(`merged into ${before.id}`)} To keep it, press M and pick ${before.id} to finish it. ` +
          `To undo it instead, put ${incidentFile ? shownFile(incidentFile) : `${before.id}'s file`} back as it was before this merge: take out the sources it added (among the card's links: ${listed}), and if the merge raised its customers or duration_min, put them back. ${lineWins}`,
      );
    }
    throw new StoreError(
      409,
      `${stopped(`rejected as ${before.reason}`)} To keep it, reject it again with the same reason to finish it. To undo it instead, take the lines for ${qid} out of ${shown("rejected", `${month}.jsonl`)}. ${lineWins}`,
    );
  }

  /** Every open queue item, for the near lists (a file gone meanwhile is skipped). */
  async function openItems(): Promise<QueueEntry[]> {
    const names = [...new Set([queueDir, stubDir].flatMap((dir) => (existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".json")) : [])))].sort();
    const entries: QueueEntry[] = [];
    for (const name of names) {
      const entry = await readEntry(name);
      if (entry) entries.push(entry);
    }
    return entries;
  }

  /**
   * Published incidents and open queue items, of any cause, within 50 km and 2 days of the item, nearest first: facts
   * T5.2 can weigh itself. None for an item without a point or a date.
   */
  function nearOf(q: QueueItem, open: QueueItem[], index: PublishedIndex = publishedIndex()): string[] {
    const g = q.geocode.geo;
    const date = q.extraction.date;
    if (!g || !date) return [];
    const found = index.nearby(g.lat, g.lon, date);
    for (const o of open) {
      const og = o.geocode.geo;
      if (o.qid === q.qid || !og || !o.extraction.date || daysApart(o.extraction.date, date) > NEAR_DAYS) continue;
      const km = distanceKm(g.lat, g.lon, og.lat, og.lon);
      if (km <= NEAR_KM) found.push({ id: o.qid, km, date: o.extraction.date });
    }
    return found.sort((a, b) => a.km - b.km || a.id.localeCompare(b.id)).map((f) => f.id);
  }

  /**
   * What every review line says about the item, besides the decision itself. No evidence quotes. An archive-only
   * lead's stub leaves out near and geocode: they come from its row, which never reaches git (T5.6).
   */
  const about = (q: QueueItem, near: string[]) => {
    const fromRow = q.flags.includes("lead_archive_only");
    return {
      qid: q.qid,
      ...(q.articles[0] ? { via: q.articles[0].via } : {}),
      ...(q.extractors?.length ? { extractors: q.extractors } : {}),
      confidence: q.extraction.confidence,
      ...(fromRow ? {} : { geocode: q.geocode.confidence }),
      articles: q.articles.map((a) => ({ url: a.url, title: a.title, ...(a.published ? { published: a.published } : {}), via: a.via })),
      ...(fromRow ? {} : { near }),
      flags: q.flags,
    };
  };

  /** An incident's file: in its date's folder (a new incident's id starts with its date), else wherever it is. */
  async function incidentFileOf(id: string): Promise<string | undefined> {
    const named = /^(\d{4})(\d{2})\d{2}-/.exec(id);
    if (named) {
      const guess = join(dataDir, "incidents", named[1] as string, named[2] as string, `${id}.json`);
      if (existsSync(guess)) return guess;
    }
    const dir = join(dataDir, "incidents");
    if (!existsSync(dir)) return undefined;
    for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) {
      if (e.isFile() && e.name === `${id}.json`) return join(e.parentPath, e.name);
    }
    return undefined;
  }

  function checkReason(reason: string): asserts reason is RejectReason {
    if (!(REJECT_REASONS as readonly string[]).includes(reason)) throw new StoreError(400, `a reason is one of ${REJECT_REASONS.join(", ")}`);
  }

  async function rejectItems(cards: { item: QueueItem; seconds?: number }[], reason: RejectReason, reviewer: string, now?: Date): Promise<void> {
    const at = iso(now ?? new Date());
    const rejected: RejectedLine[] = cards.flatMap(({ item }) => item.articles.map((a) => ({ canonical: a.canonical, url: a.url, title: a.title, reason, at, by: reviewer, qid: item.qid })));
    // One walk of the incident files for every card (each walk lists and stats them all).
    const { index, files } = incidentsNow();
    const finishing = new Set<string>();
    for (const { item } of cards) if (await onlyToFinish(item, "reject", undefined, files)) finishing.add(item.qid);
    const open = await openItems();
    // Every line is checked before the first is written.
    const reviews = cards.map(({ item, seconds }) => ReviewLineSchema.parse({ at, reviewer, decision: "reject", reason, ...(seconds === undefined ? {} : { seconds }), ...about(item, nearOf(item, open, index)) }));
    const rejectedFile = rejectedLog(at);
    let rejectedBefore: string | undefined;
    try {
      rejectedBefore = await readFile(rejectedFile, "utf8");
    } catch (error) {
      if (!missingFile(error)) throw error;
    }
    await appendLines(rejectedFile, rejected, rejectedKey);
    try {
      await appendLines(reviewLog(at), reviews, reviewKeyWhen((qid) => finishing.has(qid)));
    } catch (error) {
      // No rejected lines without their review line, or nothing would hold the card to them: put the log back as it was.
      await (rejectedBefore === undefined ? removeFile(rejectedFile) : writeAtomic(rejectedFile, rejectedBefore)).catch(() => undefined);
      throw error;
    }
    for (const { item } of cards) await removeFile(queueFile(item.qid));
  }

  return {
    prepare() {
      publishedIndex();
    },

    list() {
      return serial(async () => {
        const open = await openItems();
        // What is near each card, as its decision's review line will record it: published incidents and open queue items.
        const index = publishedIndex();
        return queueOrder(open).map((q) => ({ ...q, near: nearOf(q, open, index) }));
      });
    },

    get(qid) {
      return serial(async () => {
        try {
          return await itemOf(qid);
        } catch (error) {
          if (error instanceof StoreError) return undefined;
          throw error;
        }
      });
    },

    approve(qid, input, reviewer, opts = {}) {
      return serial(async () => {
        const q = await itemOf(qid, opts.version);
        const parsed = IncidentInputSchema.safeParse(input);
        if (!parsed.success) throw invalid(issuesOf(parsed.error.issues));
        const fields = parsed.data;
        const at = iso(opts.now ?? new Date());
        const firstUrl = fields.sources[0]?.url;
        if (!firstUrl) throw invalid(["sources.0.url: the first source needs a link, for the incident's id"]);
        if (!fields.geo) throw invalid(["geo: a published incident needs its place on the map"]);
        const via = q.articles[0]?.via;
        let id: string;
        try {
          id = incidentId(fields.date, firstUrl);
        } catch (error) {
          throw invalid([`date: ${(error as Error).message}`]);
        }
        const { index, files } = incidentsNow();
        const finishing = await onlyToFinish(q, "approve", id, files);
        // First published now: added is set once and never changes; later merges and fixes move only updated.
        const candidate = { ...fields, id, status: "published", origin: via === "tip" ? "tip" : via === "lead" ? "lead" : "intake", reviewed_by: reviewer, added: at, updated: at };
        const checked = incidentSchema.safeParse(candidate);
        if (!checked.success) throw invalid(issuesOf(checked.error.issues));
        const incident: Incident = checked.data;
        // Checked before the first write: a line that can't be logged must not leave a published incident behind.
        // Not itself: a retry after a restart finds the first try's incident already published.
        const near = nearOf(q, await openItems(), index).filter((n) => n !== id);
        const changed = diffIncident(draftIncident(q), fields);
        const line = ReviewLineSchema.parse({ at, reviewer, decision: "approve", id, ...(opts.seconds === undefined ? {} : { seconds: opts.seconds }), ...about(q, near), changed });
        const file = join(dataDir, incidentPath(incident));
        let wrote = false;
        if (existsSync(file)) {
          // The queue file is still here, so this approve never finished. If the incident written is this very one,
          // the earlier try failed after writing it: finish the job. If it is this card's approval with other fields
          // (edited the first time, or now), that approval stands. Otherwise the same story was added another way.
          const text = await readFile(file, "utf8");
          if (!sameIncident(text, incident)) {
            if (cardsApproval(text, q)) {
              throw new StoreError(
                409,
                `${qid} was already approved as ${id}, with other fields than these (an edit, the first time or now): to keep that approval, delete ${shown("queue", `${qid}.json`)}. A wrong approval is retracted instead (docs/runbook.md, Review desk).`,
              );
            }
            throw new StoreError(409, `incident ${id} already exists, with this card's date and first link: the same story, so reject this card as a duplicate (or merge it into ${id}, for its other links)`);
          }
        } else {
          await mkdir(dirname(file), { recursive: true });
          await writeAtomic(file, stableJson(incident));
          wrote = true;
        }
        try {
          await appendLines(reviewLog(at), [line], reviewKeyWhen(() => finishing));
        } catch (error) {
          // No incident without its review line: take back the one this try wrote, so the card is as it was.
          if (wrote) await removeFile(file).catch(() => undefined);
          throw error;
        }
        await removeFile(queueFile(qid));
        return id;
      });
    },

    reject(qid, reason, reviewer, opts = {}) {
      return serial(async () => {
        checkReason(reason);
        const item = await itemOf(qid, opts.version);
        await rejectItems([{ item, ...(opts.seconds === undefined ? {} : { seconds: opts.seconds }) }], reason, reviewer, opts.now);
      });
    },

    rejectMany(cards, reason, reviewer, opts = {}) {
      return serial(async () => {
        checkReason(reason);
        if (cards.length === 0) throw new StoreError(400, "no cards to reject");
        const found: { item: QueueItem; seconds?: number }[] = [];
        const seen = new Set<string>();
        for (const card of cards) {
          if (seen.has(card.qid)) continue;
          seen.add(card.qid);
          found.push({ item: await itemOf(card.qid, card.version), ...(card.seconds === undefined ? {} : { seconds: card.seconds }) });
        }
        await rejectItems(found, reason, reviewer, opts.now);
      });
    },

    merge(qid, into, reviewer, opts = {}) {
      return serial(async () => {
        if (!ID_PATTERN.test(into)) throw new StoreError(400, `"${into}" is not an incident id`);
        if (into.startsWith("cs1-")) {
          throw new StoreError(
            409,
            `${into} is an archive row, which npm run migrate:cs1 rebuilds, so a merged source would vanish: add its sources through data/overrides/ (data/overrides/README.md), and reject this card as a duplicate`,
          );
        }
        const q = await itemOf(qid, opts.version);
        const file = await incidentFileOf(into);
        if (!file) throw new StoreError(409, `${into} is not an incident`);
        const before = await readFile(file, "utf8");
        const target = incidentSchema.parse(JSON.parse(before));
        if (target.status !== "published") {
          throw new StoreError(409, `${into} is ${target.status}${target.merged_into ? ` into ${target.merged_into}` : ""}: merge into a published incident`);
        }
        const { index, files } = incidentsNow();
        const finishing = await onlyToFinish(q, "merge", into, files);
        const at = iso(opts.now ?? new Date());
        // Each story once: an article whose link (as intake recognises links) is a source already isn't added again.
        const have = new Set(target.sources.flatMap((s) => (s.url ? [canonicalOf(s.url)] : [])));
        const added = q.articles.filter((a) => {
          const key = a.canonical || canonicalOf(a.url);
          if (have.has(key) || have.has(canonicalOf(a.url))) return false;
          have.add(key);
          return true;
        });
        const customers = larger(target.customers, q.extraction.customers);
        const duration = larger(target.duration_min, q.extraction.duration_min);
        const changes = added.length > 0 || customers !== target.customers || duration !== target.duration_min;
        // Checked before the first write, as for approve.
        const line = ReviewLineSchema.parse({ at, reviewer, decision: "merge", id: into, ...(opts.seconds === undefined ? {} : { seconds: opts.seconds }), ...about(q, nearOf(q, await openItems(), index)) });
        let wrote = false;
        if (changes) {
          const merged: Record<string, unknown> = {
            ...target,
            sources: [...target.sources, ...added.map((a) => ({ url: a.url, title: a.title, ...(a.publisher ? { publisher: a.publisher } : {}), ...(a.published ? { published: a.published } : {}), ...(a.archive ? { archive: a.archive } : {}) }))],
            updated: at,
          };
          if (customers !== undefined) merged.customers = customers;
          if (duration !== undefined) merged.duration_min = duration;
          const checked = incidentSchema.safeParse(merged);
          if (!checked.success) throw invalid(issuesOf(checked.error.issues));
          await writeAtomic(file, stableJson(checked.data));
          wrote = true;
        }
        try {
          await appendLines(reviewLog(at), [line], reviewKeyWhen(() => finishing));
        } catch (error) {
          // No merge without its review line: put the incident back as it was.
          if (wrote) await writeAtomic(file, before).catch(() => undefined);
          throw error;
        }
        await removeFile(queueFile(qid));
        return into;
      });
    },

    near(lat, lon, date, cause) {
      return serial(async () => {
        const found: NearIncident[] = [];
        for (const n of publishedIndex().nearby(lat, lon, date, cause)) {
          let i: Incident;
          try {
            i = JSON.parse(await readFile(join(dataDir, incidentPath(n)), "utf8")) as Incident;
          } catch {
            continue;
          }
          found.push({
            id: i.id,
            km: Math.round(n.km * 10) / 10,
            date: i.date,
            title: i.title,
            cause: i.cause,
            ...(i.agent ? { agent: i.agent } : {}),
            place: [i.place.city, i.place.region, i.place.country].filter(Boolean).join(", "),
            ...(i.customers === undefined ? {} : { customers: i.customers }),
            sources: i.sources.length,
          });
        }
        return found;
      });
    },

    inTurn(op) {
      return serial(op);
    },

    reference() {
      return {
        causes: [...CAUSES],
        agents: Object.fromEntries(Object.entries(ref.agents).map(([key, a]) => [key, { label: a.label, cause: a.cause }])),
        targets: Object.fromEntries(Object.entries(ref.targets).map(([key, t]) => [key, t.label])),
        countries: Object.fromEntries(Object.entries(ref.countries).map(([key, c]) => [key, c.name])),
        regions: Object.fromEntries(Object.entries(ref.regions).map(([country, def]) => [country, Object.keys(def.codes)])),
      };
    },
  };
}
