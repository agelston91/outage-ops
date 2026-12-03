// The review desk's files: the queue it reads, and what a decision writes. Approve writes a published incident and
// removes the queue file; reject logs each article in data/rejected/ (never queued again) and removes it. Every
// decision also appends a line to data/reviews/<YYYY-MM>.jsonl for T5.2's gate.
//
// Every write goes to a temp file, then a rename, so no reader ever sees half a file. Operations run one at a time,
// so two decisions never interleave and a listing never meets a half-made decision. Each decision checks everything
// it will write before it writes anything, and one retried after a failure partway (a file locked on Windows, Ctrl+C)
// finishes the job without writing any line twice.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { IncidentInputSchema, QueueItemSchema, REJECT_REASONS, ReviewLineSchema, incidentId, incidentPath, loadReference, makeIncidentSchema } from "@oo/schema";
import type { Incident, IncidentInput, QueueItem, RejectReason, ReviewLine } from "@oo/schema";
import { stableJson } from "@oo/pipeline/json";
import { removeFile, writeAtomic } from "@oo/pipeline/intake/queue";
import type { RejectedLine } from "@oo/pipeline/intake/types";
import { changedFields, queueOrder } from "../shared/input.ts";
import type { QueueEntry, ViaGroup } from "../shared/input.ts";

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
  /** The queue in the desk's order (queueOrder), all of it or one kind, each item with its version. */
  list(only?: ViaGroup): Promise<QueueEntry[]>;
  get(qid: string): Promise<QueueEntry | undefined>;
  /** Writes the published incident and returns its id. */
  approve(qid: string, input: IncidentInput, reviewer: string, opts?: DecisionOptions): Promise<string>;
  reject(qid: string, reason: RejectReason, reviewer: string, opts?: DecisionOptions): Promise<void>;
  /** Rejects every card with one reason, each with its own lines; nothing at all when one of them is gone or changed. */
  rejectMany(cards: BulkCard[], reason: RejectReason, reviewer: string, opts?: { now?: Date }): Promise<void>;
};

/** A queue file's version: the first 16 hex digits of the SHA-256 of its text. */
export const versionOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

const QID = /^q-[0-9a-f]{10}$/;
const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
const issuesOf = (issues: { path: PropertyKey[]; message: string }[]) => issues.map((i) => `${i.path.map(String).join(".") || "(incident)"}: ${i.message}`);
/** A 400 whose message lists what is wrong, field by field. */
const invalid = (issues: string[]) => new StoreError(400, `the incident isn't valid: ${issues.join("; ")}`, issues);
const domainOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};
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
const rejectedKey = (v: unknown) => {
  const l = v as Partial<RejectedLine>;
  return l.qid === undefined ? undefined : `${l.qid} ${l.canonical}`;
};

/** The same incident, whenever it was written: every field but `updated` equal. */
function sameIncident(text: string, incident: Incident): boolean {
  try {
    const written = JSON.parse(text) as Record<string, unknown>;
    return stableJson({ ...written, updated: "" }) === stableJson({ ...incident, updated: "" });
  } catch {
    return false;
  }
}

export function makeStore(dataDir: string, referenceDir = join(dataDir, "reference")): Store {
  const ref = loadReference(referenceDir);
  const incidentSchema = makeIncidentSchema(ref);
  const queueDir = join(dataDir, "queue");
  const queueFile = (qid: string) => join(queueDir, `${qid}.json`);
  const reviewLog = (at: string) => join(dataDir, "reviews", `${at.slice(0, 7)}.jsonl`);
  const rejectedLog = (at: string) => join(dataDir, "rejected", `${at.slice(0, 7)}.jsonl`);

  let chain: Promise<unknown> = Promise.resolve();
  /** One operation at a time, in the order they arrive. */
  function serial<T>(op: () => Promise<T>): Promise<T> {
    const run = chain.then(op, op);
    chain = run.catch(() => undefined);
    return run;
  }

  /** A queue file with its version; undefined when it isn't there (decided meanwhile, or removed by a git pull). */
  async function readEntry(name: string): Promise<QueueEntry | undefined> {
    let text: string;
    try {
      text = await readFile(join(queueDir, name), "utf8");
    } catch (error) {
      if (missingFile(error)) return undefined;
      throw error;
    }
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

  /** What every review line says about the item, besides the decision itself. */
  const about = (q: QueueItem) => ({
    qid: q.qid,
    ...(q.articles[0] ? { via: q.articles[0].via } : {}),
    ...(q.extractor ? { extractor: q.extractor } : {}),
    confidence: q.extraction.confidence,
    geocode: q.geocode.confidence,
    domains: new Set(q.articles.map((a) => domainOf(a.url))).size,
    possible_duplicates: q.possible_duplicates.length,
    flags: q.flags,
  });

  function checkReason(reason: string): asserts reason is RejectReason {
    if (!(REJECT_REASONS as readonly string[]).includes(reason)) throw new StoreError(400, `a reason is one of ${REJECT_REASONS.join(", ")}`);
  }

  async function rejectItems(cards: { item: QueueItem; seconds?: number }[], reason: RejectReason, reviewer: string, now?: Date): Promise<void> {
    const at = iso(now ?? new Date());
    const rejected: RejectedLine[] = cards.flatMap(({ item }) => item.articles.map((a) => ({ canonical: a.canonical, url: a.url, title: a.title, reason, at, by: reviewer, qid: item.qid })));
    // Every line is checked before the first is written.
    const reviews = cards.map(({ item, seconds }) => ReviewLineSchema.parse({ at, reviewer, decision: "reject", reason, ...(seconds === undefined ? {} : { seconds }), ...about(item) }));
    await appendLines(rejectedLog(at), rejected, rejectedKey);
    await appendLines(reviewLog(at), reviews, reviewKey);
    for (const { item } of cards) await removeFile(queueFile(item.qid));
  }

  return {
    list(only) {
      return serial(async () => {
        if (!existsSync(queueDir)) return [];
        const names = (await readdir(queueDir)).filter((n) => n.endsWith(".json")).sort();
        const entries: QueueEntry[] = [];
        for (const name of names) {
          const entry = await readEntry(name);
          if (entry) entries.push(entry);
        }
        return queueOrder(entries, only);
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
        const candidate = { ...fields, id, status: "published", origin: via === "tip" ? "tip" : via === "lead" ? "lead" : "intake", reviewed_by: reviewer, updated: at };
        const checked = incidentSchema.safeParse(candidate);
        if (!checked.success) throw invalid(issuesOf(checked.error.issues));
        const incident: Incident = checked.data;
        // Checked before the first write: a line that can't be logged must not leave a published incident behind.
        const line = ReviewLineSchema.parse({ at, reviewer, decision: "approve", id, ...(opts.seconds === undefined ? {} : { seconds: opts.seconds }), ...about(q), changed: changedFields(q, fields) });
        const file = join(dataDir, incidentPath(incident));
        let wrote = false;
        if (existsSync(file)) {
          // The queue file is still here, so this approve never finished. If the incident written is this very one,
          // the earlier try failed after writing it: finish the job. Otherwise it is another story on the same day.
          if (!sameIncident(await readFile(file, "utf8"), incident)) throw new StoreError(409, `incident ${id} already exists: the same story on the same day`);
        } else {
          await mkdir(dirname(file), { recursive: true });
          await writeAtomic(file, stableJson(incident));
          wrote = true;
        }
        try {
          await appendLines(reviewLog(at), [line], reviewKey);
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
  };
}
