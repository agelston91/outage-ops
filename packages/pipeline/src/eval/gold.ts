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
    const shown: Record<Field, [string, string]> = {
      cause: [g.cause, e.cause],
      agent: [g.agent, e.agent ?? ""],
      date: [g.date, `${e.date ?? ""} (${e.date_basis})`],
      city: [g.city, e.place.city ?? ""],
      region: [g.region, e.place.region ?? ""],
      country: [g.country, e.place.country ?? ""],
      place: ["", ""],
      customers: [g.customers, String(e.customers)],
      duration: [g.duration_min, String(e.duration_min)],
    };
    const wrong = FIELDS.filter((f) => f !== "place" && !c[f]).map((f) => `${f} gold "${shown[f][0]}", model "${shown[f][1]}"`);
    if (wrong.length) out.push(`${head}: ${wrong.join("; ")}${a.flags?.length ? ` [${a.flags.join(", ")}]` : ""}`);
  }
  return out;
}
