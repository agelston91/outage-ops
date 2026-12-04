// One outage, many articles: the stories the model read are grouped into the outages they describe, so wire copies,
// updates and follow-ups end as one queue item with every source and the peak count (docs/PLAN.md, review focus 1).
import type { Extraction } from "@oo/schema";
import type { GeoResult } from "../geo/geocode.ts";
import { normalizeName } from "../geo/names.ts";
import type { Article } from "./types.ts";

/** One article, what the model read in it, and where that place is. */
export type Extracted = { article: Article; extraction: Extraction; geo: GeoResult };
/** The merged view of one outage: every article, one extraction, one place. */
export type Cluster = { articles: Article[]; extraction: Extraction; geo: GeoResult };

const DAY_MS = 86_400_000;
const CONFIDENCE_RANK = { high: 3, medium: 2, low: 1, none: 0 } as const;

/**
 * Where an outage is, for matching: the GeoNames place when the story was placed on a town or a point, otherwise the
 * city and country as written. A region-wide point stands for many towns, so it never makes two stories one.
 */
export function placeKey(extraction: Extraction, geo: GeoResult): string {
  const g = geo.geo;
  if (g?.geonames_id !== undefined && (g.precision === "city" || g.precision === "point")) return `geonames:${g.geonames_id}`;
  const { city, region, country } = extraction.place;
  return `as-written:${normalizeName(city ?? "")}|${normalizeName(region ?? "")}|${(country ?? "").toUpperCase()}`;
}

const dayOf = (date: string | undefined) => (date ? Date.parse(`${date}T00:00:00Z`) : undefined);
/** Two dates within a day of each other; a story without a date matches on place and cause alone. */
export function withinADay(a: string | undefined, b: string | undefined): boolean {
  const [x, y] = [dayOf(a), dayOf(b)];
  return x === undefined || y === undefined || Math.abs(x - y) <= DAY_MS;
}

/** The largest number; null when none is given but one story looked; absent when none looked. */
function peak(values: (number | null | undefined)[]): number | null | undefined {
  const numbers = values.filter((v): v is number => typeof v === "number");
  if (numbers.length > 0) return Math.max(...numbers);
  return values.some((v) => v === null) ? null : undefined;
}

/**
 * One extraction for an outage from all its stories: the most confident story's reading (the earliest on a tie),
 * the earliest date, the peak customers and duration, every facility hit, fire if any story says so, and the first
 * three evidence quotes, each with its English when a reading gave one (keyed by the quote, so it survives the
 * merge; a quote no reading checked keeps no key).
 */
export function mergeExtractions(all: Extraction[]): Extraction {
  const [first] = all;
  if (!first) throw new Error("mergeExtractions needs at least one extraction");
  const base = all.reduce((best, e) => (e.confidence > best.confidence ? e : best), first);
  const dated = all.filter((e) => e.date).sort((a, b) => (a.date as string).localeCompare(b.date as string))[0];
  const merged: Extraction = { ...base, targets: [...new Set(all.flatMap((e) => e.targets))], fire: all.some((e) => e.fire) };
  if (dated) {
    merged.date = dated.date as string;
    merged.date_basis = dated.date_basis;
  }
  merged.agent ??= all.find((e) => e.agent)?.agent;
  if (merged.agent === undefined) delete merged.agent;
  const customers = peak(all.map((e) => e.customers));
  const duration = peak(all.map((e) => e.duration_min));
  delete merged.customers;
  delete merged.duration_min;
  if (customers !== undefined) merged.customers = customers;
  if (duration !== undefined) merged.duration_min = duration;
  const deaths = all.map((e) => e.deaths).filter((d): d is number => d !== undefined);
  if (deaths.length > 0) merged.deaths = Math.max(...deaths);
  merged.evidence = [...new Set([base, ...all].flatMap((e) => e.evidence))].slice(0, 3);
  const english = new Map<string, string | null>();
  for (const e of all) {
    for (const [quote, en] of Object.entries(e.evidence_en ?? {})) if (!english.has(quote) || english.get(quote) === null) english.set(quote, en);
  }
  const kept = merged.evidence.filter((q) => english.has(q));
  delete merged.evidence_en;
  if (kept.length > 0) merged.evidence_en = Object.fromEntries(kept.map((q) => [q, english.get(q) ?? null]));
  merged.confidence = Math.max(...all.map((e) => e.confidence));
  return merged;
}

const byPublished = (a: Article, b: Article) => (a.published ?? "").localeCompare(b.published ?? "");

/**
 * Stories with the same cause, the same place (placeKey) and dates within a day are one outage. Each cluster keeps
 * every article, earliest first, and the best-placed of its stories' geocodes.
 */
export function clusterExtractions(items: Extracted[]): Cluster[] {
  const groups: { key: string; members: Extracted[] }[] = [];
  const ordered = [...items].sort((a, b) => (a.extraction.date ?? "").localeCompare(b.extraction.date ?? "") || byPublished(a.article, b.article));
  for (const it of ordered) {
    const key = `${it.extraction.cause}|${placeKey(it.extraction, it.geo)}`;
    const group = groups.find((g) => g.key === key && g.members.some((m) => withinADay(m.extraction.date, it.extraction.date)));
    if (group) group.members.push(it);
    else groups.push({ key, members: [it] });
  }
  return groups.map(({ members }) => {
    const articles: Article[] = [];
    for (const m of [...members].sort((a, b) => byPublished(a.article, b.article))) {
      if (!articles.some((a) => a.canonical === m.article.canonical)) articles.push(m.article);
    }
    const geo = members.map((m) => m.geo).reduce((best, g) => (CONFIDENCE_RANK[g.confidence] > CONFIDENCE_RANK[best.confidence] ? g : best));
    return { articles, extraction: mergeExtractions(members.map((m) => m.extraction)), geo };
  });
}
