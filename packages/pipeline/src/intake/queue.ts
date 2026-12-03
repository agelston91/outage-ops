// The review queue: one file per candidate outage in data/queue/, waiting for a person (Phase 4's desk).
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { QueueItemSchema } from "@oo/schema";
import type { Extractor, QueueItem } from "@oo/schema";
import { stableJson } from "../json.ts";
import { mergeExtractions, placeKey, withinADay } from "./cluster.ts";

/** "q-" and the first 10 hex digits of the SHA-1 of the item's first canonical link. */
export const qidFor = (canonical: string) => `q-${createHash("sha1").update(canonical).digest("hex").slice(0, 10)}`;

/**
 * Windows refuses a rename or a delete for a moment while another program holds the file (an indexer, antivirus,
 * another rename onto the same name). Such an error is tried again, waiting a little longer each time, for about 1.5
 * seconds in all; elsewhere those codes mean no permission, which waiting doesn't change.
 */
async function waitOutLocks<T>(op: () => Promise<T>): Promise<T> {
  for (let wait = 25; ; wait *= 2) {
    try {
      return await op();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (process.platform !== "win32" || !["EPERM", "EBUSY", "EACCES"].includes(code) || wait > 800) throw error;
      await new Promise((done) => setTimeout(done, wait));
    }
  }
}

let temps = 0;

/** Through a temp file and a rename, so no reader ever sees half a file. The temp file never outlives a failure. */
export async function writeAtomic(path: string, text: string): Promise<void> {
  // Two writes in the same millisecond still get two temp files.
  const temp = `${path}.${process.pid}.${Date.now()}.${++temps}.tmp`;
  try {
    await writeFile(temp, text);
    await waitOutLocks(() => rename(temp, path));
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Deletes a file, waiting out a moment's lock on Windows. A file already gone is fine. */
export async function removeFile(path: string): Promise<void> {
  await waitOutLocks(() => rm(path, { force: true }));
}

/** Each setup once, in the order first seen (a queue item lists every setup that read one of its stories). */
export function distinctExtractors(list: (Extractor | undefined)[]): Extractor[] {
  const seen = new Map<string, Extractor>();
  for (const e of list) if (e) seen.set(stableJson(e), e);
  return [...seen.values()];
}

const CONFIDENCE_RANK = { high: 3, medium: 2, low: 1, none: 0 } as const;
const geoResultOf = (q: QueueItem) => ({ ...(q.geocode.geo ? { geo: q.geocode.geo } : {}), confidence: q.geocode.confidence, candidates: q.geocode.candidates, reason: "" });

/** The same outage: a link in common, or the same cause and place with dates within a day. */
export function sameOutage(a: QueueItem, b: QueueItem): boolean {
  if (a.articles.some((x) => b.articles.some((y) => y.canonical === x.canonical))) return true;
  return (
    a.extraction.cause === b.extraction.cause &&
    placeKey(a.extraction, geoResultOf(a)) === placeKey(b.extraction, geoResultOf(b)) &&
    withinADay(a.extraction.date, b.extraction.date)
  );
}

/** The open item with the new item's articles added: its qid and creation time stay, the reading is re-merged. */
function merge(open: QueueItem, incoming: QueueItem): QueueItem | undefined {
  const added = incoming.articles.filter((a) => !open.articles.some((b) => b.canonical === a.canonical));
  if (added.length === 0) return undefined;
  const better = CONFIDENCE_RANK[incoming.geocode.confidence] > CONFIDENCE_RANK[open.geocode.confidence];
  const extractors = distinctExtractors([...(open.extractors ?? []), ...(incoming.extractors ?? [])]);
  return {
    ...open,
    ...(extractors.length ? { extractors } : {}),
    articles: [...open.articles, ...added],
    extraction: mergeExtractions([open.extraction, incoming.extraction]),
    geocode: better ? incoming.geocode : open.geocode,
    possible_duplicates: [...new Set([...open.possible_duplicates, ...incoming.possible_duplicates])],
    flags: [...new Set([...open.flags, ...incoming.flags])],
  };
}

/** Every item in <dataDir>/queue, by file name. A file that doesn't parse is an error, not something to skip. */
export async function readQueue(dataDir: string): Promise<QueueItem[]> {
  const dir = join(dataDir, "queue");
  if (!existsSync(dir)) return [];
  const names = (await readdir(dir)).filter((n) => n.endsWith(".json")).sort();
  const items: QueueItem[] = [];
  for (const name of names) {
    const parsed = QueueItemSchema.safeParse(JSON.parse(await readFile(join(dir, name), "utf8")));
    if (!parsed.success) throw new Error(`queue/${name}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    items.push(parsed.data);
  }
  return items;
}

/**
 * Writes a candidate to <dataDir>/queue/<qid>.json. When an open item holds the same outage (sameOutage), the new
 * articles join it instead ("updated"); when they are all there already, nothing changes ("exists"). With
 * `dryRun`, says what it would do and writes nothing.
 */
export async function writeQueueItem(item: QueueItem, dataDir: string, opts: { dryRun?: boolean } = {}): Promise<"written" | "updated" | "exists"> {
  const dir = join(dataDir, "queue");
  const queue = await readQueue(dataDir);
  const open = queue.find((q) => q.qid === item.qid) ?? queue.find((q) => sameOutage(q, item));
  if (open) {
    const merged = merge(open, item);
    if (!merged) return "exists";
    const text = stableJson(QueueItemSchema.parse(merged));
    if (!opts.dryRun) await writeAtomic(join(dir, `${open.qid}.json`), text);
    return "updated";
  }
  const text = stableJson(QueueItemSchema.parse(item));
  if (!opts.dryRun) {
    await mkdir(dir, { recursive: true });
    await writeAtomic(join(dir, `${item.qid}.json`), text);
  }
  return "written";
}
