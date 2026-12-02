// Throwaway (T3.3). The gold labels: two labellers each write labels/<name>.json on their own; this compares them,
// lists the disagreements for a third labeller, and builds gold.csv from what they agreed and what the third decided.
//
//   node spikes/extraction/labels.ts batches <ids-file> <texts-dir> [size] [candidates] [first]   writes labels/batch-<n>.json
//   node spikes/extraction/labels.ts check <labels.json>            is every row complete and well formed?
//   node spikes/extraction/labels.ts compare <a.json> <b.json>      writes labels/disputes.json, prints a summary
//   node spikes/extraction/labels.ts build <a.json> <b.json> <decided.json>   writes gold.csv
//
// A row: { id, is_power_outage, cause, agent, date, city, region, country, customers, duration_min, notes }, all
// strings but is_power_outage, as LABELING.md says ("" = the article doesn't say, "-" = looked for, not reported).
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { csvField } from "../../packages/pipeline/src/build/csv.ts";
import { isMainModule } from "../../packages/pipeline/src/main.ts";
import { CAUSES } from "../../packages/schema/src/index.ts";
import type { Candidates } from "./collect.ts";
import { GOLD_COLUMNS } from "./score.ts";

export type Label = {
  id: string;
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
const FIELDS = ["is_power_outage", "cause", "agent", "date", "city", "region", "country", "customers", "duration_min"] as const;

const here = fileURLToPath(new URL(".", import.meta.url));
const agents = JSON.parse(readFileSync(join(here, "../../data/reference/agents.json"), "utf8")) as Record<string, { cause: string }>;
const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Label[];
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const same = (field: (typeof FIELDS)[number], a: Label, b: Label) => {
  if (field === "is_power_outage") return a.is_power_outage === b.is_power_outage;
  if (field === "city") return fold(a.city) === fold(b.city);
  if (field === "region" || field === "country") return a[field].toUpperCase() === b[field].toUpperCase();
  return a[field].trim() === b[field].trim();
};

/** What is wrong with one row, if anything. */
export function problems(l: Label): string[] {
  const out: string[] = [];
  if (typeof l.is_power_outage !== "boolean") out.push("is_power_outage must be true or false");
  for (const f of FIELDS.slice(1)) if (typeof l[f] !== "string") out.push(`${f} must be a string`);
  if (out.length) return out;
  if (!l.is_power_outage) return l.cause ? ["a non-outage has no cause"] : [];
  if (!(CAUSES as readonly string[]).includes(l.cause)) out.push(`cause "${l.cause}" is not one of ${CAUSES.join(", ")}`);
  if (l.agent && agents[l.agent]?.cause !== l.cause) out.push(`agent "${l.agent}" is not a key of agents.json for ${l.cause}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(l.date)) out.push(`date "${l.date}" is not YYYY-MM-DD`);
  if (l.country && !/^[A-Z]{2}$/.test(l.country)) out.push(`country "${l.country}" is not an ISO code`);
  if (l.customers !== "-" && !/^\d+$/.test(l.customers)) out.push(`customers "${l.customers}" is neither a whole number nor "-"`);
  if (l.duration_min !== "-" && !/^\d+(\.\d+)?$/.test(l.duration_min)) out.push(`duration_min "${l.duration_min}" is neither a number of minutes nor "-"`);
  return out;
}

function check(file: string): number {
  let bad = 0;
  for (const l of read(file)) {
    const p = problems(l);
    if (p.length) {
      bad++;
      console.log(`${l.id}: ${p.join("; ")}`);
    }
  }
  return bad;
}

type Dispute = { id: string; fields: string[]; a: Label; b: Label };

export function disputes(a: Label[], b: Label[]): Dispute[] {
  const byId = new Map(b.map((l) => [l.id, l]));
  const out: Dispute[] = [];
  for (const la of a) {
    const lb = byId.get(la.id);
    if (!lb) throw new Error(`${la.id} is missing from the second labeller's file`);
    // A non-outage's other fields don't count.
    const fields = FIELDS.filter((f) => !same(f, la, lb) && (f === "is_power_outage" || la.is_power_outage));
    if (fields.length) out.push({ id: la.id, fields, a: la, b: lb });
  }
  return out;
}

function build(aFile: string, bFile: string, decidedFile: string, candidatesFile: string): void {
  const a = read(aFile);
  const b = new Map(read(bFile).map((l) => [l.id, l]));
  const decided = new Map(read(decidedFile).map((l) => [l.id, l]));
  const meta = new Map((JSON.parse(readFileSync(candidatesFile, "utf8")) as Candidates).candidates.map((c) => [c.id, c]));
  const lines = [GOLD_COLUMNS.join(",")];
  for (const la of a) {
    const lb = b.get(la.id) as Label;
    const disputed = disputes([la], [lb]).length > 0;
    // A decision wins: it settles a dispute, or corrects a row both labellers agreed on after an audit flagged it.
    const final = decided.get(la.id) ?? (disputed ? undefined : { ...la, notes: [la.notes, lb.notes].filter(Boolean).join(" / ") });
    if (!final) throw new Error(`${la.id}: the labellers disagree and there is no decision`);
    const p = problems(final);
    if (p.length) throw new Error(`${la.id}: ${p.join("; ")}`);
    const c = meta.get(la.id);
    if (!c) throw new Error(`${la.id} is not in the candidates`);
    const row: Record<(typeof GOLD_COLUMNS)[number], string> = {
      id: c.id,
      url: c.url,
      title: c.title,
      published: c.published ?? "",
      language: c.language ?? "",
      is_power_outage: String(final.is_power_outage),
      cause: final.cause,
      agent: final.agent,
      date: final.date,
      city: final.city,
      region: final.region.toUpperCase(),
      country: final.country.toUpperCase(),
      customers: final.customers,
      duration_min: final.duration_min,
      notes: final.notes,
    };
    lines.push(GOLD_COLUMNS.map((col) => csvField(row[col])).join(","));
  }
  writeFileSync(join(here, "../../data/eval/gold.csv"), `${lines.join("\n")}\n`);
  console.log(`gold.csv: ${a.length} rows, ${[...decided.keys()].length} settled by the third labeller`);
}

/** labels/batch-<n>.json for the labellers: the chosen articles, `size` to a batch, each with its text file. */
function batches(idsFile: string, textsDir: string, size: number, candidatesFile: string, first = 1): void {
  const ids = readFileSync(idsFile, "utf8").split(/\s+/).filter(Boolean);
  const meta = new Map((JSON.parse(readFileSync(candidatesFile, "utf8")) as Candidates).candidates.map((c) => [c.id, c]));
  const rows = ids.map((id) => {
    const c = meta.get(id);
    if (!c) throw new Error(`${id} is not in the candidates`);
    const text = join(textsDir, `${id}.txt`);
    return { id, title: c.title, published: c.published ?? null, domain: c.domain, language: c.language ?? null, url: c.url, text: existsSync(text) ? text.replace(/\\/g, "/") : null };
  });
  for (let i = 0; i * size < rows.length; i++) {
    writeFileSync(join(here, "labels", `batch-${i + first}.json`), `${JSON.stringify(rows.slice(i * size, (i + 1) * size), null, 2)}\n`);
  }
  console.log(`${rows.length} articles in ${Math.ceil(rows.length / size)} batches, ${rows.filter((r) => r.text).length} with text`);
}

if (isMainModule(import.meta.url)) {
  const [command, ...files] = process.argv.slice(2);
  if (command === "batches" && files[0] && files[1]) batches(files[0], files[1], Number(files[2] ?? "30"), files[3] ?? join(here, "candidates.json"), Number(files[4] ?? "1"));
  else if (command === "check" && files[0]) process.exitCode = check(files[0]) ? 1 : 0;
  else if (command === "compare" && files[0] && files[1]) {
    const list = disputes(read(files[0]), read(files[1]));
    writeFileSync(join(here, "labels", "disputes.json"), `${JSON.stringify(list, null, 2)}\n`);
    const count = new Map<string, number>();
    for (const d of list) for (const f of d.fields) count.set(f, (count.get(f) ?? 0) + 1);
    console.log(`${list.length} articles disputed; by field: ${[...count.entries()].map(([f, n]) => `${f} ${n}`).join(", ")}`);
  } else if (command === "build" && files[0] && files[1] && files[2]) build(files[0], files[1], files[2], files[3] ?? join(here, "candidates.json"));
  else throw new Error("usage: labels.ts check <file> | compare <a> <b> | build <a> <b> <decided> [candidates]");
}
