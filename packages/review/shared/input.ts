// What the desk's server and its page share: the draft incident a queue item becomes, the fields a reviewer changed
// from it, the order the queue is shown in and its views. Pure code, no Node or browser APIs.
import type { Geo, Incident, IncidentInput, Place, QueueItem } from "@oo/schema";

/**
 * A queue item as the desk lists it, with its version: a hash of its file. Every decision names the version it was
 * made on, and the server refuses it when the file has changed since (intake added to the outage), so nobody
 * publishes a card they didn't see.
 */
/** A queue item as the desk lists it: its file's version, and (from the list) what is near it, as nearOf finds it. */
export type QueueEntry = QueueItem & { version: string; near?: string[] };

/** What the desk says when an unread lead (T5.6) is approved without its headline typed from the copy. */
export const UNREAD_LEAD_APPROVE =
  "A lead nobody has read: open its copy (O), press E, type the article's headline, and check the date, place and animal against the copy.";

/** What the desk says when an unread lead is merged without its headline typed from the copy. */
export const UNREAD_LEAD_MERGE =
  "A lead nobody has read: open its copy (O), then type the article's headline when M asks for it, before picking an incident.";

/** A headline as the gate compares them: letters and digits only, lower-cased, so a case or punctuation change isn't typing. */
const headlineKey = (s: string) => s.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * Whether `title` is a headline typed for an unread lead: not empty, and not the link's words its card was given
 * (by letters and digits, whatever the case or punctuation).
 */
export function typedHeadline(q: QueueItem, title: string | undefined): boolean {
  const typed = headlineKey(title ?? "");
  return typed.length > 0 && typed !== headlineKey(q.articles[0]?.title ?? "");
}

/** How a queue item reached intake, by its first article: news (GDELT, feeds), a reader's tip, or a lead. */
export type ViaGroup = "news" | "tips" | "leads";

export function viaGroup(q: QueueItem): ViaGroup {
  const via = q.articles[0]?.via;
  return via === "tip" ? "tips" : via === "lead" ? "leads" : "news";
}

/** The desk's views: news and tips together (the default), the leads, or everything. */
export type View = "news" | "leads" | "all";
export const VIEWS: readonly View[] = ["news", "leads", "all"];
export const inView = (q: QueueItem, view: View) => view === "all" || (view === "leads") === (viaGroup(q) === "leads");

/**
 * News and tips first, leads last (the backfill's 291 leads would otherwise bury each day's news); within each,
 * flagged items first, then the newest; then by qid, so the order never depends on file order.
 */
export function queueOrder<T extends QueueItem>(items: T[]): T[] {
  const rank = (q: T) => (viaGroup(q) === "leads" ? 1 : 0);
  return [...items].sort((a, b) => rank(a) - rank(b) || Number(b.flags.length > 0) - Number(a.flags.length > 0) || b.created.localeCompare(a.created) || a.qid.localeCompare(b.qid));
}

/**
 * The draft incident a queue item becomes: the IncidentInput the desk fills in, and the same draft auto-publishing
 * would publish. Its date, cause, place and counts, its geocode's point, its first headline as the title, and every
 * article as a source. Absent and null stay apart (not checked, not reported). A field the item lacks (no date, no
 * country, no point) is left out, and the server refuses the incident until a reviewer fills it.
 */
export function draftIncident(q: QueueItem): IncidentInput {
  const e = q.extraction;
  const first = q.articles[0];
  const place = { ...(e.place.city ? { city: e.place.city } : {}), ...(e.place.region ? { region: e.place.region } : {}), country: e.place.country ?? "" };
  return {
    date: e.date ?? "",
    date_precision: "day",
    title: first?.title ?? "",
    // The first headline's English (T4.1b), which the site shows labelled as a machine translation.
    ...(typeof first?.title_en === "string" ? { title_en: first.title_en } : {}),
    cause: e.cause,
    ...(e.agent ? { agent: e.agent } : {}),
    place,
    ...(q.geocode.geo ? { geo: q.geocode.geo } : {}),
    ...(e.customers !== undefined ? { customers: e.customers } : {}),
    ...(e.duration_min !== undefined ? { duration_min: e.duration_min } : {}),
    targets: [...e.targets],
    fire: e.fire,
    ...(e.deaths !== undefined ? { deaths: e.deaths } : {}),
    // A copy already known (an archive-only lead's) goes with its source, so T4.3 never asks Save Page Now for a gone page.
    sources: q.articles.map((a) => ({ url: a.url, title: a.title, ...(a.publisher ? { publisher: a.publisher } : {}), ...(a.published ? { published: a.published } : {}), ...(a.archive ? { archive: a.archive } : {}) })),
  };
}

/** The fields only the desk or the migration sets: a correction keeps them, and the edit form never shows them. */
export const BOOKKEEPING = ["id", "status", "origin", "added", "updated", "reviewed_by", "merged_into", "retraction_reason", "cs1_row"] as const;

/** A published incident's editable fields (T4.4): the IncidentInput the edit form starts a correction from. */
export function incidentInput(incident: Incident): IncidentInput {
  const rest: Record<string, unknown> = { ...incident };
  for (const k of BOOKKEEPING) delete rest[k];
  return rest as IncidentInput;
}

/** How far a pin may move before the gate counts the place as changed. */
export const PIN_MOVE_KM = 10;
const PRECISION_RANK: Record<Geo["precision"], number> = { point: 0, city: 1, region: 2, country: 3 };

/** Great-circle distance in kilometres (haversine); the pipeline's own is Node-side. The edit form uses it too. */
export function km(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Both absent, both null (not reported), or the same number. */
const sameCount = (a: unknown, b: unknown) => a === b;
const samePlace = (a: Place | undefined, b: Place | undefined) => (a?.city ?? "") === (b?.city ?? "") && (a?.region ?? "") === (b?.region ?? "") && (a?.country ?? "") === (b?.country ?? "");
const sameSet = (a: unknown, b: unknown) => {
  const x = new Set((a as string[] | undefined) ?? []);
  const y = new Set((b as string[] | undefined) ?? []);
  return x.size === y.size && [...x].every((t) => y.has(t));
};
/** The same place for the gate: moved 10 km or less, and no coarser than a city unless the draft already was. */
const sameGeo = (a: Geo | undefined, b: Geo | undefined) => {
  if (a === undefined || b === undefined) return a === b;
  const coarser = PRECISION_RANK[b.precision] > PRECISION_RANK.city && PRECISION_RANK[a.precision] <= PRECISION_RANK.city;
  return km(a, b) <= PIN_MOVE_KM && !coarser;
};
/** Key order doesn't matter; array order does (the first source names the incident). */
const canonical = (v: unknown): string =>
  v === undefined
    ? "undefined"
    : JSON.stringify(v, (_k, x: unknown) =>
        x && typeof x === "object" && !Array.isArray(x)
          ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([p], [q]) => p.localeCompare(q)))
          : x,
      );

const FIELD_ORDER = ["date", "date_precision", "title", "title_en", "cause", "agent", "place", "geo", "customers", "duration_min", "targets", "fire", "deaths", "holiday", "notes", "sources"];

/**
 * Every top-level field of the approved incident that differs from the draft: what T5.2 counts as "approved
 * unchanged" when empty. customers and duration_min: a number, null and absent all differ. targets compare as a set.
 * geo changes only when the pin moved more than 10 km or the place became coarser than a city; with `exact` (a
 * correction's changes), any change of the pin or the place counts.
 */
export function diffIncident(draft: IncidentInput, approved: IncidentInput, opts: { exact?: boolean } = {}): string[] {
  const d = draft as Record<string, unknown>;
  const a = approved as Record<string, unknown>;
  const keys = [...new Set([...FIELD_ORDER, ...Object.keys(d).sort(), ...Object.keys(a).sort()])];
  return keys.filter((k) => {
    if (k === "customers" || k === "duration_min") return !sameCount(d[k], a[k]);
    if (k === "targets") return !sameSet(d[k], a[k]);
    // A correction (T4.4) compares the pin and the place exactly: a pin moved 4 km to the substation is a change.
    if (k === "geo") return opts.exact ? canonical(d[k]) !== canonical(a[k]) : !sameGeo(draft.geo, approved.geo);
    if (k === "place") return opts.exact ? canonical(d[k]) !== canonical(a[k]) : !samePlace(draft.place, approved.place);
    return canonical(d[k]) !== canonical(a[k]);
  });
}

/**
 * T's address (T4.1b): an article through Google Translate's site proxy, into English. Opening it sends the article's
 * link to Google from the reviewer's own browser, so with their Google sign-in; O and the browser's own Translate are
 * the alternative.
 */
export const translatorUrl = (url: string) => `https://translate.google.com/translate?sl=auto&tl=en&u=${encodeURIComponent(url)}`;

/**
 * The article T opens: the first whose headline has an English (another language), else, while some headline is
 * unchecked (no English asked for yet: a card read before extract-v2, or a lead), the first article, since those are
 * the cards T is for. Undefined only when every headline is known to be English.
 */
export function translateTarget(articles: { url: string; title_en?: string | null }[]): string | undefined {
  const foreign = articles.find((a) => typeof a.title_en === "string");
  if (foreign) return foreign.url;
  return articles.some((a) => a.title_en === undefined) ? articles[0]?.url : undefined;
}
