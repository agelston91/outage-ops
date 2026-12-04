// T5.2: which decided items a machine could have published without a person (T5.2b uses the same test on open
// items), and whether a person's approval left the reading as it was.
import type { Cause, Extractor, Precision, ReviewLine } from "@oo/schema";
import type { Domains } from "./sources.ts";
import { independentSources } from "./sources.ts";

/**
 * What a decision logged about its item, and four facts from its incident: cause, deaths, the date as precisely as it
 * is known, and the pin's precision. One of those four left out (a reject, a merge, a field a person changed) counts
 * as passing.
 */
export type GateFacts = Pick<ReviewLine, "extractors" | "articles" | "confidence" | "geocode" | "flags" | "near"> & {
  cause?: Cause;
  deaths?: number;
  date?: string;
  precision?: Precision;
};

/** The rules, in the order the report names them. */
export const RULES = ["setup", "lead", "confidence", "geocode", "flags", "near", "sources", "cause", "deaths", "date", "precision"] as const;
export type Rule = (typeof RULES)[number];

export const MIN_CONFIDENCE = 0.9;
export const MIN_SOURCES = 2;
/** Causes a machine never publishes alone: a cyberattack or vandalism claim needs a person (DESIGN.md). */
export const NEVER_ALONE: readonly Cause[] = ["cyber", "vandalism"];
/** The fields a person may change and still approve "unchanged": the outage itself is the same. */
export const COSMETIC = ["title", "title_en", "species", "holiday", "notes", "sources"] as const;
/** How long after an approval a correction or retraction still counts against it. */
export const FIX_WINDOW_DAYS = 90;

export const sameExtractor = (a: Extractor, b: Extractor) => a.model === b.model && a.effort === b.effort && a.prompt === b.prompt && a.prompt_sha256 === b.prompt_sha256;

/** Read only by the current setup: every entry, and at least one. */
export const readByCurrent = (extractors: Extractor[] | undefined, setup: Extractor) => (extractors?.length ?? 0) > 0 && (extractors ?? []).every((e) => sameExtractor(e, setup));

/** Any article that came as a lead (T5.6): a lead's item is never counted. */
export const hasLead = (articles: GateFacts["articles"]) => (articles ?? []).some((a) => a.via === "lead");

/**
 * Whether a machine could have published the item: read only by the current setup and not from a lead; confidence at
 * least 0.9, a high geocode, no flags and nothing near; at least 2 independent sources; and, from the incident, no
 * cyberattack or vandalism, no deaths, a full date and a pin at city or point precision. A fact the line doesn't
 * hold (confidence, geocode, flags, near) fails its rule.
 */
export function eligibility(f: GateFacts, setup: Extractor, d: Domains): { eligible: boolean; reasons: Rule[] } {
  const failed: Record<Rule, boolean> = {
    setup: !readByCurrent(f.extractors, setup),
    lead: hasLead(f.articles),
    confidence: !(f.confidence !== undefined && f.confidence >= MIN_CONFIDENCE),
    geocode: f.geocode !== "high",
    flags: f.flags === undefined || f.flags.length > 0,
    near: f.near === undefined || f.near.length > 0,
    sources: independentSources(f.articles ?? [], d) < MIN_SOURCES,
    cause: f.cause !== undefined && NEVER_ALONE.includes(f.cause),
    deaths: f.deaths !== undefined && f.deaths > 0,
    date: f.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(f.date),
    precision: f.precision !== undefined && f.precision !== "city" && f.precision !== "point",
  };
  const reasons = RULES.filter((r) => failed[r]);
  return { eligible: reasons.length === 0, reasons };
}

/** The 95% Wilson score interval's lower bound for k successes in n: 0 when n is 0. */
export function wilsonLower(k: number, n: number): number {
  if (n === 0) return 0;
  const z = 1.959963984540054;
  const p = k / n;
  const z2 = z * z;
  return (p + z2 / (2 * n) - z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / (1 + z2 / n);
}
