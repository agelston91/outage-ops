// What the desk's server and its page share: the incident a queue item becomes when approved as it stands, which of
// its extracted fields a reviewer changed, and the order the queue is shown in. Pure code, no Node or browser APIs.
import type { Geo, IncidentInput, Place, QueueItem } from "@oo/schema";

/**
 * A queue item as the desk lists it, with its version: a hash of its file. Every decision names the version it was
 * made on, and the server refuses it when the file has changed since (intake added to the outage), so nobody
 * publishes a card they didn't see.
 */
export type QueueEntry = QueueItem & { version: string };

/** How a queue item reached intake, by its first article: news (GDELT, feeds), a reader's tip, or a lead. */
export type ViaGroup = "news" | "tips" | "leads";
export const VIA_GROUPS: readonly ViaGroup[] = ["news", "tips", "leads"];

export function viaGroup(q: QueueItem): ViaGroup {
  const via = q.articles[0]?.via;
  return via === "tip" ? "tips" : via === "lead" ? "leads" : "news";
}

/**
 * News before tips before leads (the backfill's 291 leads would otherwise bury each day's news); within each,
 * flagged items first, then the newest; then by qid, so the order never depends on file order.
 */
export function queueOrder<T extends QueueItem>(items: T[], only?: ViaGroup): T[] {
  const rank = (q: T) => VIA_GROUPS.indexOf(viaGroup(q));
  return items
    .filter((q) => only === undefined || viaGroup(q) === only)
    .sort((a, b) => rank(a) - rank(b) || Number(b.flags.length > 0) - Number(a.flags.length > 0) || b.created.localeCompare(a.created) || a.qid.localeCompare(b.qid));
}

/**
 * The incident a queue item becomes when approved as extracted: its date, cause, place and counts, its geocode's
 * point, and every article as a source. Absent and null stay apart (not checked, not reported). A field the item
 * lacks (no date, no country, no point) is left out, and the server refuses the incident until a reviewer fills it.
 */
export function inputFromItem(q: QueueItem): IncidentInput {
  const e = q.extraction;
  const first = q.articles[0];
  const place = { ...(e.place.city ? { city: e.place.city } : {}), ...(e.place.region ? { region: e.place.region } : {}), country: e.place.country ?? "" };
  return {
    date: e.date ?? "",
    date_precision: "day",
    title: first?.title ?? "",
    cause: e.cause,
    ...(e.agent ? { agent: e.agent } : {}),
    place,
    ...(q.geocode.geo ? { geo: q.geocode.geo } : {}),
    ...(e.customers !== undefined ? { customers: e.customers } : {}),
    ...(e.duration_min !== undefined ? { duration_min: e.duration_min } : {}),
    targets: [...e.targets],
    fire: e.fire,
    ...(e.deaths !== undefined ? { deaths: e.deaths } : {}),
    sources: q.articles.map((a) => ({ url: a.url, title: a.title, ...(a.publisher ? { publisher: a.publisher } : {}), ...(a.published ? { published: a.published } : {}) })),
  };
}

/** Both absent, both null (not reported), or the same number. */
const sameCount = (a: number | null | undefined, b: number | null | undefined) => (a === undefined ? b === undefined : a === null ? b === null : a === b);
const samePlace = (a: Place, b: QueueItem["extraction"]["place"]) => (a.city ?? "") === (b.city ?? "") && (a.region ?? "") === (b.region ?? "") && a.country === (b.country ?? "");
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
const sameGeo = (a: Geo | undefined, b: Geo | undefined) =>
  a === undefined || b === undefined ? a === b : a.lat === b.lat && a.lon === b.lon && a.precision === b.precision && a.source === b.source;

/**
 * The extracted fields a reviewer changed before approving: what T5.2 counts as "approved unchanged" when empty. A
 * moved pin is a change to geo; the headline, sources and notes aren't extracted, so they don't count.
 */
export function changedFields(q: QueueItem, input: IncidentInput): string[] {
  const e = q.extraction;
  const changed: string[] = [];
  if (input.cause !== e.cause) changed.push("cause");
  if ((input.agent ?? "") !== (e.agent ?? "")) changed.push("agent");
  if (input.date !== (e.date ?? "")) changed.push("date");
  if (!samePlace(input.place, e.place)) changed.push("place");
  if (!sameCount(input.customers, e.customers)) changed.push("customers");
  if (!sameCount(input.duration_min, e.duration_min)) changed.push("duration_min");
  if (!sameSet(input.targets ?? [], e.targets)) changed.push("targets");
  if ((input.fire ?? false) !== e.fire) changed.push("fire");
  if (input.deaths !== e.deaths) changed.push("deaths");
  if (!sameGeo(input.geo, q.geocode.geo)) changed.push("geo");
  return changed;
}
