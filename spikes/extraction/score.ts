// Throwaway (T3.3). Scores every set-up's answers against the gold labels and prints Markdown.
//   node spikes/extraction/score.ts --gold data/eval/gold.csv --results <results-dir> [--failures <set-up>]
//
// Fields are compared on the articles that both the gold labels and the answer call a power outage; whether it is
// an outage at all is scored on every article. A blank gold cell means "the article doesn't say" (the answer must
// leave the field out too) and "-" means "looked for, not reported" (the answer's null or absence matches it).
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCsv } from "../../packages/pipeline/src/cs1/parse.ts";
import { isMainModule } from "../../packages/pipeline/src/main.ts";
import { ExtractionSchema } from "../../packages/schema/src/index.ts";
import type { Extraction } from "../../packages/schema/src/index.ts";
import type { Answer } from "./run.ts";
import { PRICES } from "./run.ts";

export type Gold = {
  id: string;
  url: string;
  title: string;
  published: string;
  language: string;
  is_power_outage: boolean;
  cause: string;
  agent: string;
  date: string;
  city: string;
  region: string;
  country: string;
  customers: string;
  duration_min: string;
  notes: string;
};

export const GOLD_COLUMNS = ["id", "url", "title", "published", "language", "is_power_outage", "cause", "agent", "date", "city", "region", "country", "customers", "duration_min", "notes"] as const;

export function readGold(file: string): Gold[] {
  const [header, ...rows] = parseCsv(readFileSync(file, "utf8")).filter((r) => r.some((c) => c.trim()));
  if (!header || GOLD_COLUMNS.some((c, i) => header[i] !== c)) throw new Error(`${file}: the header must be ${GOLD_COLUMNS.join(",")}`);
  return rows.map((r) => {
    const get = (name: (typeof GOLD_COLUMNS)[number]) => (r[GOLD_COLUMNS.indexOf(name)] ?? "").trim();
    return {
      id: get("id"),
      url: get("url"),
      title: get("title"),
      published: get("published"),
      language: get("language"),
      is_power_outage: get("is_power_outage") === "true",
      cause: get("cause"),
      agent: get("agent"),
      date: get("date"),
      city: get("city"),
      region: get("region"),
      country: get("country"),
      customers: get("customers"),
      duration_min: get("duration_min"),
      notes: get("notes"),
    };
  });
}

const agents = JSON.parse(readFileSync(new URL("../../data/reference/agents.json", import.meta.url), "utf8")) as Record<
  string,
  { cause: string; aliases?: string[]; species_aliases?: string[] }
>;

/** The agent as T3.4 will store it: a key, an alias of one, `unidentified` for another animal, or nothing. */
export function storedAgent(agent: string | undefined, cause: string): string {
  if (!agent) return "";
  const word = agent.trim().toLowerCase();
  if (agents[word]?.cause === cause) return word;
  for (const [key, def] of Object.entries(agents)) {
    if (def.cause === cause && [...(def.aliases ?? []), ...(def.species_aliases ?? [])].includes(word)) return key;
  }
  return cause === "animal" ? "unidentified" : "";
}

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\bsaint\b/g, "st")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** "-" and a missing number agree; otherwise the numbers must be equal. */
function sameCount(gold: string, got: number | null | undefined): boolean {
  if (gold === "-" || gold === "") return got === null || got === undefined;
  return got !== null && got !== undefined && Number(gold) === got;
}

export type FieldName = "cause" | "agent" | "date" | "city" | "region" | "country" | "place" | "customers" | "duration";

export function compare(g: Gold, e: Extraction): Record<FieldName, boolean> {
  const city = fold(g.city) === fold(e.place.city ?? "");
  const country = g.country.toUpperCase() === (e.place.country ?? "").toUpperCase();
  return {
    cause: g.cause === e.cause,
    agent: g.agent === storedAgent(e.agent, e.cause),
    date: g.date === (e.date ?? ""),
    city,
    region: g.region.toUpperCase() === (e.place.region ?? "").toUpperCase(),
    country,
    place: city && country,
    customers: sameCount(g.customers, e.customers),
    duration: sameCount(g.duration_min, e.duration_min),
  };
}

const FIELDS: FieldName[] = ["cause", "agent", "date", "city", "region", "country", "place", "customers", "duration"];

export type Score = {
  setup: string;
  n: number;
  validFirst: number;
  valid: number;
  tp: number;
  fp: number;
  fn: number;
  tn: number;
  both: number;
  right: Record<FieldName, number>;
  input: number;
  output: number;
  ms: number;
  costPer100: number;
};

/**
 * An invalid answer as T3.4 will clean it: structured outputs can't carry "at least one character", so a model may
 * send "" for a field it means to leave out. Dropping those and re-checking recovers the answer; anything else stays
 * invalid.
 */
export function cleaned(a: Answer): Answer {
  if (a.ok || !a.extraction || typeof a.extraction !== "object") return a;
  const e = structuredClone(a.extraction) as Record<string, unknown> & { place?: Record<string, unknown> };
  for (const k of ["agent", "date"]) if (e[k] === "") delete e[k];
  if (e.place) for (const k of ["city", "region", "country"]) if (e.place[k] === "") delete e.place[k];
  const parsed = ExtractionSchema.safeParse(e);
  return parsed.success ? { ...a, ok: true, extraction: parsed.data } : a;
}

export function score(setup: string, gold: Gold[], raw: Answer[]): Score {
  const answers = raw.map(cleaned);
  const model = `claude-${setup.split("-").slice(1, -1).join("-")}`;
  const price = PRICES[model] ?? { input: 0, output: 0 };
  const byId = new Map(answers.map((a) => [a.id, a]));
  const s: Score = { setup, n: 0, validFirst: 0, valid: 0, tp: 0, fp: 0, fn: 0, tn: 0, both: 0, right: Object.fromEntries(FIELDS.map((f) => [f, 0])) as Record<FieldName, number>, input: 0, output: 0, ms: 0, costPer100: 0 };
  for (const g of gold) {
    const a = byId.get(g.id);
    if (!a) continue;
    s.n++;
    s.input += a.usage.input;
    s.output += a.usage.output;
    s.ms += a.ms;
    if (a.ok && a.attempts === 1) s.validFirst++;
    if (!a.ok) {
      // No answer: a real outage is missed, a non-outage is (rightly) not queued.
      if (g.is_power_outage) s.fn++;
      else s.tn++;
      continue;
    }
    s.valid++;
    const e = a.extraction as Extraction;
    if (g.is_power_outage && e.is_power_outage) s.tp++;
    else if (!g.is_power_outage && e.is_power_outage) s.fp++;
    else if (g.is_power_outage) s.fn++;
    else s.tn++;
    if (g.is_power_outage && e.is_power_outage) {
      s.both++;
      const c = compare(g, e);
      for (const f of FIELDS) if (c[f]) s.right[f]++;
    }
  }
  s.costPer100 = s.n ? ((s.input * price.input + s.output * price.output) / 1e6 / s.n) * 100 : 0;
  return s;
}

const pct = (k: number, n: number) => (n ? (k / n).toFixed(2) : "–");

export function table(scores: Score[]): string {
  const head = ["Set-up", "n", "valid 1st try", "outage precision", "outage recall", ...FIELDS.map((f) => (f === "place" ? "city+country" : f)), "tokens in / out per article", "$ per 100", "s per article"];
  const lines = [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`];
  for (const s of scores) {
    lines.push(
      `| ${[
        s.setup,
        s.n,
        pct(s.validFirst, s.n),
        pct(s.tp, s.tp + s.fp),
        pct(s.tp, s.tp + s.fn),
        ...FIELDS.map((f) => pct(s.right[f], s.both)),
        `${Math.round(s.input / Math.max(1, s.n))} / ${Math.round(s.output / Math.max(1, s.n))}`,
        s.costPer100.toFixed(2),
        (s.ms / Math.max(1, s.n) / 1000).toFixed(1),
      ].join(" | ")} |`,
    );
  }
  return lines.join("\n");
}

/** Every wrong field of one set-up, for picking the report's failure examples. */
export function failures(gold: Gold[], raw: Answer[]): string[] {
  const byId = new Map(raw.map(cleaned).map((a) => [a.id, a]));
  const out: string[] = [];
  for (const g of gold) {
    const a = byId.get(g.id);
    if (!a) continue;
    const head = `${g.id} "${g.title.slice(0, 80)}"`;
    if (!a.ok) {
      out.push(`${head}: no valid answer (${a.error ?? a.issues?.join("; ") ?? "?"})`);
      continue;
    }
    const e = a.extraction as Extraction;
    if (g.is_power_outage !== e.is_power_outage) {
      out.push(`${head}: is_power_outage gold ${g.is_power_outage}, model ${e.is_power_outage} (cause ${e.cause}, confidence ${e.confidence})`);
      continue;
    }
    if (!g.is_power_outage) continue;
    const c = compare(g, e);
    const shown: Record<FieldName, [string, string]> = {
      cause: [g.cause, e.cause],
      agent: [g.agent, `${e.agent ?? ""} → ${storedAgent(e.agent, e.cause)}`],
      date: [g.date, `${e.date ?? ""} (${e.date_basis})`],
      city: [g.city, e.place.city ?? ""],
      region: [g.region, e.place.region ?? ""],
      country: [g.country, e.place.country ?? ""],
      place: ["", ""],
      customers: [g.customers, String(e.customers)],
      duration: [g.duration_min, String(e.duration_min)],
    };
    const wrong = FIELDS.filter((f) => f !== "place" && !c[f]).map((f) => `${f} gold "${shown[f][0]}", model "${shown[f][1]}"`);
    if (wrong.length) out.push(`${head}: ${wrong.join("; ")}`);
  }
  return out;
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  const option = (name: string) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const gold = readGold(option("--gold") ?? new URL("../../data/eval/gold.csv", import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1"));
  const dir = option("--results");
  if (!dir) throw new Error("--results <dir> is required");
  const setups = readdirSync(dir)
    .filter((f) => f.endsWith(".jsonl"))
    .sort();
  const load = (f: string) =>
    readFileSync(join(dir, f), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Answer);
  const scores = setups.map((f) => score(f.replace(/\.jsonl$/, ""), gold, load(f)));
  const real = gold.filter((g) => g.is_power_outage).length;
  console.log(`${gold.length} gold articles: ${real} power outages, ${gold.length - real} not. Fields are scored on the articles both call an outage.\n`);
  console.log(table(scores));
  const which = option("--failures");
  if (which) {
    console.log(`\n## Wrong answers: ${which}\n`);
    for (const line of failures(gold, load(`${which}.jsonl`))) console.log(`- ${line}`);
  }
}
