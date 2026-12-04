// The evaluation set (data/eval/gold.csv, labelled as data/eval/LABELING.md says) and how the extractor is scored
// against it. Ported from T3.3's throwaway scorer (spikes/extraction/score.ts), so the numbers compare with the spike's.
// Whether an article is an outage is scored on every article; the other fields on the articles that both the gold
// set and the answer call an outage. A blank gold cell means "the article doesn't say" (the answer must leave the
// field out too) and "-" means "looked for, not reported" (the answer's null or absence matches it).
import { readFileSync } from "node:fs";
import type { Extraction } from "@oo/schema";
import { parseCsv } from "../cs1/parse.ts";
import { normalizeName, normalizeRegionName } from "../geo/names.ts";
import { NO_USAGE, addUsage, costOf } from "../intake/llm.ts";
import type { LlmUsage } from "../intake/llm.ts";

export const GOLD_COLUMNS = ["id", "url", "title", "published", "language", "is_power_outage", "cause", "agent", "date", "city", "region", "country", "customers", "duration_min", "notes"] as const;
type Column = (typeof GOLD_COLUMNS)[number];
export type Gold = Record<Exclude<Column, "is_power_outage">, string> & { is_power_outage: boolean };

export function readGold(file: string): Gold[] {
  const [header, ...rows] = parseCsv(readFileSync(file, "utf8")).filter((r) => r.some((c) => c.trim()));
  if (!header || header.length < GOLD_COLUMNS.length || GOLD_COLUMNS.some((c, i) => header[i]?.trim() !== c)) {
    throw new Error(`${file}: the header must be ${GOLD_COLUMNS.join(",")}`);
  }
  return rows.map((r) => {
    const get = (name: Column) => (r[GOLD_COLUMNS.indexOf(name)] ?? "").trim();
    const g = Object.fromEntries(GOLD_COLUMNS.map((c) => [c, get(c)])) as Record<Column, string>;
    return { ...g, is_power_outage: g.is_power_outage === "true" };
  });
}

/** One article's result in an eval run: the reading, or why there is none. Kept in data/cache/, never in git. */
export type EvalAnswer = {
  id: string;
  ok: boolean;
  extraction?: Extraction;
  /** The headline's English (extract-v2): null when the headline is English; absent from v1 runs. */
  titleEn?: string | null;
  flags?: string[];
  error?: string;
  attempts: number;
  usage: LlmUsage;
  model: string;
  hadText: boolean;
  ms: number;
};

export const FIELDS = ["cause", "agent", "date", "city", "region", "country", "place", "customers", "duration"] as const;
export type Field = (typeof FIELDS)[number];

/** "-" and a missing number agree; otherwise the numbers must match (to a hundredth, for fractions of a minute). */
function sameCount(gold: string, got: number | null | undefined): boolean {
  if (gold === "-" || gold === "") return got === null || got === undefined;
  return typeof got === "number" && Math.abs(Number(gold) - got) < 0.01;
}

export function compareFields(g: Gold, e: Extraction): Record<Field, boolean> {
  const city = normalizeName(g.city) === normalizeName(e.place.city ?? "");
  const country = g.country.toUpperCase() === (e.place.country ?? "").toUpperCase();
  return {
    cause: g.cause === e.cause,
    agent: g.agent === (e.agent ?? ""),
    date: g.date === (e.date ?? ""),
    city,
    region: normalizeRegionName(g.region) === normalizeRegionName(e.place.region ?? ""),
    country,
    place: city && country,
    customers: sameCount(g.customers, e.customers),
    duration: sameCount(g.duration_min, e.duration_min),
  };
}

export type EvalScore = {
  n: number;
  valid: number;
  validFirst: number;
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  /** Articles both the gold set and the answer call an outage: the fields are scored on these. */
  both: number;
  right: Record<Field, number>;
  usage: LlmUsage;
  cost: number;
  ms: number;
};

export function scoreAnswers(gold: Gold[], answers: EvalAnswer[], model: string): EvalScore {
  const byId = new Map(answers.map((a) => [a.id, a]));
  const s: EvalScore = { n: 0, valid: 0, validFirst: 0, tp: 0, fp: 0, fn: 0, tn: 0, both: 0, right: Object.fromEntries(FIELDS.map((f) => [f, 0])) as Record<Field, number>, usage: NO_USAGE, cost: 0, ms: 0 };
  for (const g of gold) {
    const a = byId.get(g.id);
    if (!a) continue;
    s.n++;
    s.usage = addUsage(s.usage, a.usage);
    s.ms += a.ms;
    if (!a.ok || !a.extraction) {
      // No reading: a real outage is missed, and a non-outage is (rightly) not queued.
      if (g.is_power_outage) s.fn++;
      else s.tn++;
      continue;
    }
    s.valid++;
    if (a.attempts === 1) s.validFirst++;
    const e = a.extraction;
    if (g.is_power_outage && e.is_power_outage) s.tp++;
    else if (!g.is_power_outage && e.is_power_outage) s.fp++;
    else if (g.is_power_outage) s.fn++;
    else s.tn++;
    if (g.is_power_outage && e.is_power_outage) {
      s.both++;
      const c = compareFields(g, e);
      for (const f of FIELDS) if (c[f]) s.right[f]++;
    }
  }
  s.cost = costOf(s.usage, model);
  return s;
}

const ratio = (k: number, n: number) => (n ? k / n : 0);

/** T3.4's bar (docs/PLAN.md): outage precision 0.95, cause 0.85 and city plus country 0.90 on real outages. */
export const GATES = [
  { name: "outage precision", min: 0.95, value: (s: EvalScore) => ratio(s.tp, s.tp + s.fp) },
  { name: "cause", min: 0.85, value: (s: EvalScore) => ratio(s.right.cause, s.both) },
  { name: "city + country", min: 0.9, value: (s: EvalScore) => ratio(s.right.place, s.both) },
] as const;

export function gateResults(s: EvalScore): { name: string; value: number; min: number; ok: boolean }[] {
  return GATES.map((g) => {
    const value = g.value(s);
    return { name: g.name, value, min: g.min, ok: value >= g.min };
  });
}

const two = (k: number, n: number) => (n ? (k / n).toFixed(2) : "–");

/** The scores as a Markdown table, in the spike report's columns. */
export function scoreTable(label: string, s: EvalScore): string {
  const head = ["Set-up", "n", "valid 1st try", "outage precision", "outage recall", ...FIELDS.map((f) => (f === "place" ? "city + country" : f)), "tokens in / out", "cached", "$ per 100"];
  const cells = [
    label,
    String(s.n),
    two(s.validFirst, s.n),
    two(s.tp, s.tp + s.fp),
    two(s.tp, s.tp + s.fn),
    ...FIELDS.map((f) => two(s.right[f], s.both)),
    `${Math.round(s.usage.input / Math.max(1, s.n))} / ${Math.round(s.usage.output / Math.max(1, s.n))}`,
    two(s.usage.cacheRead, s.usage.input),
    s.n ? ((s.cost / s.n) * 100).toFixed(2) : "–",
  ];
  return [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, `| ${cells.join(" | ")} |`].join("\n");
}

/** Each field as the label has it and as the answer gives it, for showing a wrong one. */
function shownOf(g: Gold, e: Extraction): Record<Field, [string, string]> {
  return {
    cause: [g.cause, e.cause],
    agent: [g.agent, e.agent ?? ""],
    date: [g.date, `${e.date ?? ""} (${e.date_basis})`],
    city: [g.city, e.place.city ?? ""],
    region: [g.region, e.place.region ?? ""],
    country: [g.country, e.place.country ?? ""],
    place: [`${g.city}, ${g.country}`, `${e.place.city ?? ""}, ${e.place.country ?? ""}`],
    customers: [g.customers, String(e.customers)],
    duration: [g.duration_min, String(e.duration_min)],
  };
}

/** Every wrong answer, for reading the failures. */
export function failures(gold: Gold[], answers: EvalAnswer[]): string[] {
  const byId = new Map(answers.map((a) => [a.id, a]));
  const out: string[] = [];
  for (const g of gold) {
    const a = byId.get(g.id);
    if (!a) continue;
    const head = `${g.id} "${g.title.slice(0, 80)}"`;
    if (!a.ok || !a.extraction) {
      out.push(`${head}: no reading (${a.error ?? "?"})`);
      continue;
    }
    const e = a.extraction;
    if (g.is_power_outage !== e.is_power_outage) {
      out.push(`${head}: is_power_outage gold ${g.is_power_outage}, model ${e.is_power_outage} (confidence ${e.confidence}${a.hadText ? "" : ", headline only"})`);
      continue;
    }
    if (!g.is_power_outage) continue;
    const c = compareFields(g, e);
    const shown = shownOf(g, e);
    const wrong = FIELDS.filter((f) => f !== "place" && !c[f]).map((f) => `${f} gold "${shown[f][0]}", model "${shown[f][1]}"`);
    if (wrong.length) out.push(`${head}: ${wrong.join("; ")}${a.flags?.length ? ` [${a.flags.join(", ")}]` : ""}`);
  }
  return out;
}

/**
 * The English an extract-v2 run gave (T4.1b): on the gold set's non-English outages, how many have a title_en, how
 * many have quotes and every quote's English (`quoted`), and how many have no quotes at all (`unquoted`), so an answer
 * without quotes isn't counted as translated; on the English rows, how many have either, which should be none.
 */
export function englishCounts(gold: Gold[], answers: EvalAnswer[]) {
  const byId = new Map(answers.map((a) => [a.id, a]));
  const c = { foreign: 0, titled: 0, quoted: 0, unquoted: 0, english: 0, englishTitled: 0, englishQuoted: 0 };
  for (const g of gold) {
    const a = byId.get(g.id);
    if (!a?.ok || !a.extraction) continue;
    const e = a.extraction;
    const english = (q: string) => typeof e.evidence_en?.[q] === "string";
    if (g.language === "English") {
      c.english++;
      if (typeof a.titleEn === "string") c.englishTitled++;
      if (e.evidence.some(english)) c.englishQuoted++;
    } else if (g.is_power_outage) {
      c.foreign++;
      if (typeof a.titleEn === "string") c.titled++;
      if (e.evidence.length === 0) c.unquoted++;
      else if (e.evidence.every(english)) c.quoted++;
    }
  }
  return c;
}

/**
 * Two runs compared article by article and field by field: `worse` holds what was right then and is wrong now (an
 * outage verdict, or a field of an article both runs and the label call an outage), `better` the other way round. An
 * article wrong in both runs, whatever its answer, is in neither. A new prompt is accepted only when each line in
 * `worse` is explained.
 */
export function changes(gold: Gold[], before: EvalAnswer[], after: EvalAnswer[]): { worse: string[]; better: string[] } {
  const then = new Map(before.map((a) => [a.id, a.extraction]));
  const now = new Map(after.map((a) => [a.id, a.extraction]));
  const worse: string[] = [];
  const better: string[] = [];
  for (const g of gold) {
    if (!then.has(g.id) || !now.has(g.id)) continue;
    const [a, b] = [then.get(g.id), now.get(g.id)];
    const head = `${g.id} "${g.title.slice(0, 80)}"`;
    const right = (e: Extraction | undefined) => e !== undefined && e.is_power_outage === g.is_power_outage;
    if (right(a) !== right(b)) (right(b) ? better : worse).push(`${head}: is_power_outage gold ${g.is_power_outage}, then ${a?.is_power_outage ?? "no reading"}, now ${b?.is_power_outage ?? "no reading"}`);
    if (!g.is_power_outage || !a?.is_power_outage || !b?.is_power_outage) continue;
    const [ca, cb, sa, sb] = [compareFields(g, a), compareFields(g, b), shownOf(g, a), shownOf(g, b)];
    for (const f of FIELDS) {
      if (ca[f] !== cb[f]) (cb[f] ? better : worse).push(`${head}: ${f} gold "${sa[f][0]}", then "${sa[f][1]}", now "${sb[f][1]}"`);
    }
  }
  return { worse, better };
}
