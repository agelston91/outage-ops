// npm run validate — checks every incident file, queue item, review log line, lead line, eval scores line and DOE
// year file against the schemas and the reference lists.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { LeadLineSchema, Oe417AreaExactSchema, Oe417AreasSchema, Oe417TypesSchema, Oe417YearFileSchema, QueueItemSchema, ReviewLineSchema, ScoreLineSchema, UsAnchorsSchema, incidentPath, loadReference, makeIncidentSchema } from "@oo/schema";
import type { Incident } from "@oo/schema";
import { qidFor } from "./intake/queue.ts";
import { stableJson } from "./json.ts";
import { loadLeadsConfig } from "./leads/config.ts";
import { isMainModule } from "./main.ts";

export type ValidationResult = { count: number; errors: string[] };

export function listJsonFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}

export function validateIncidents(dataDir: string, refDir: string): ValidationResult {
  const schema = makeIncidentSchema(loadReference(refDir));
  const files = listJsonFiles(join(dataDir, "incidents"));
  const errors: string[] = [];
  const byId = new Map<string, Incident>();
  /** Where each id was first seen: a duplicate names both files, as one of them is the one to keep. */
  const firstAt = new Map<string, string>();

  for (const file of files) {
    const rel = relative(dataDir, file).split(sep).join("/");
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      errors.push(`${rel}: not valid JSON (${(error as Error).message})`);
      continue;
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) errors.push(`${rel}: ${issue.path.join(".") || "(file)"}: ${issue.message}`);
      continue;
    }
    const incident = parsed.data;
    if (incidentPath(incident) !== rel) errors.push(`${rel}: should be at ${incidentPath(incident)}`);
    const other = firstAt.get(incident.id);
    if (other !== undefined) {
      errors.push(`${rel}: duplicate id ${incident.id}, also in ${other}${incident.id.startsWith("cs1-") ? " (for an archive row, npm run migrate:cs1 keeps the right one)" : ""}`);
    } else firstAt.set(incident.id, rel);
    byId.set(incident.id, incident);
  }

  for (const incident of byId.values()) {
    if (!incident.merged_into) continue;
    const target = byId.get(incident.merged_into);
    if (!target) errors.push(`${incident.id}: merged_into ${incident.merged_into} does not exist`);
    else if (target.status !== "published") errors.push(`${incident.id}: merged_into ${incident.merged_into} is ${target.status}, not published`);
  }
  return { count: files.length, errors };
}

/**
 * Every queue item in <dataDir>/queue: the schema; its qid (from the first link) and file name; an agent of its
 * cause, known targets and country; evidence quotes under 15 words; possible duplicates that exist; the repo's JSON
 * format; and no article in two items.
 */
export function validateQueue(dataDir: string, refDir: string): ValidationResult {
  const ref = loadReference(refDir);
  const incidentIds = new Set(listJsonFiles(join(dataDir, "incidents")).map((f) => basename(f, ".json")));
  const files = listJsonFiles(join(dataDir, "queue"));
  const errors: string[] = [];
  const holder = new Map<string, string>();
  for (const file of files) {
    const rel = relative(dataDir, file).split(sep).join("/");
    const problem = (message: string) => errors.push(`${rel}: ${message}`);
    const text = readFileSync(file, "utf8");
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      problem(`not valid JSON (${(error as Error).message})`);
      continue;
    }
    if (text !== stableJson(raw)) problem("not in the repo's format (sorted keys, 2-space indent, trailing newline)");
    const parsed = QueueItemSchema.safeParse(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) problem(`${issue.path.join(".") || "(file)"}: ${issue.message}`);
      continue;
    }
    const q = parsed.data;
    const x = q.extraction;
    const expected = qidFor((q.articles[0] as { canonical: string }).canonical);
    if (q.qid !== expected) problem(`qid should be ${expected}`);
    if (basename(file) !== `${q.qid}.json`) problem(`file name should be ${q.qid}.json`);
    if (x.agent !== undefined && ref.agents[x.agent]?.cause !== x.cause) problem(`extraction.agent: "${x.agent}" is not an agent of cause "${x.cause}"`);
    for (const t of x.targets) if (!ref.targets[t]) problem(`extraction.targets: unknown target "${t}"`);
    if (x.place.country !== undefined && !ref.countries[x.place.country]) problem(`extraction.place.country: unknown country "${x.place.country}"`);
    if (x.evidence.some((quote) => quote.trim().split(/\s+/).length >= 15)) problem("extraction.evidence: a quote of 15 words or more");
    for (const id of q.possible_duplicates) if (!incidentIds.has(id)) problem(`possible_duplicates: ${id} is not an incident`);
    for (const a of q.articles) {
      const other = holder.get(a.canonical);
      if (other && other !== rel) problem(`${a.canonical} is also in ${other}`);
      else holder.set(a.canonical, rel);
    }
  }
  return { count: files.length, errors };
}

/**
 * Every line of data/reviews/*.jsonl (the review desk's log, T4.1): valid JSON, the ReviewLine schema with each
 * decision's own fields, and an incident that exists for every id it names. Counts lines, not files.
 */
export function validateReviews(dataDir: string): ValidationResult {
  const dir = join(dataDir, "reviews");
  if (!existsSync(dir)) return { count: 0, errors: [] };
  const incidentIds = new Set(listJsonFiles(join(dataDir, "incidents")).map((f) => basename(f, ".json")));
  const files = readdirSync(dir)
    .filter((n) => n.endsWith(".jsonl"))
    .sort();
  const errors: string[] = [];
  let count = 0;
  for (const name of files) {
    readFileSync(join(dir, name), "utf8")
      .split("\n")
      .forEach((text, i) => {
        if (!text.trim()) return;
        count++;
        const where = `reviews/${name}:${i + 1}`;
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch (error) {
          errors.push(`${where}: not valid JSON (${(error as Error).message})`);
          return;
        }
        const parsed = ReviewLineSchema.safeParse(raw);
        if (!parsed.success) {
          for (const issue of parsed.error.issues) errors.push(`${where}: ${issue.path.join(".") || "(line)"}: ${issue.message}`);
          return;
        }
        const id = parsed.data.id;
        if (id !== undefined && !incidentIds.has(id)) errors.push(`${where}: id: ${id} is not an incident`);
        // Queue items in near were open at the decision and may be gone since; incidents are never deleted.
        for (const n of parsed.data.near ?? []) if (!n.startsWith("q-") && !incidentIds.has(n)) errors.push(`${where}: near: ${n} is not an incident`);
      });
  }
  return { count, errors };
}

/**
 * Every line of data/leads/*.jsonl (the leads' state, T5.6): valid JSON and the LeadLine schema, which holds nothing
 * of a lead's row. The stubs in data/leads/local/ are this machine's own and aren't checked here.
 */
export function validateLeadLines(dataDir: string): ValidationResult {
  const dir = join(dataDir, "leads");
  if (!existsSync(dir)) return { count: 0, errors: [] };
  const errors: string[] = [];
  let count = 0;
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".jsonl")).sort()) {
    readFileSync(join(dir, name), "utf8")
      .split("\n")
      .forEach((text, i) => {
        if (!text.trim()) return;
        count++;
        const where = `leads/${name}:${i + 1}`;
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch (error) {
          errors.push(`${where}: not valid JSON (${(error as Error).message})`);
          return;
        }
        const parsed = LeadLineSchema.safeParse(raw);
        if (!parsed.success) for (const issue of parsed.error.issues) errors.push(`${where}: ${issue.path.join(".") || "(line)"}: ${issue.message}`);
      });
  }
  return { count, errors };
}

/** Every line of <dataDir>/eval/scores.jsonl (T5.2): valid JSON and the strict ScoreLine schema, counts adding up. */
export function validateScores(dataDir: string): ValidationResult {
  const file = join(dataDir, "eval", "scores.jsonl");
  if (!existsSync(file)) return { count: 0, errors: [] };
  const errors: string[] = [];
  let count = 0;
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((text, i) => {
      if (!text.trim()) return;
      count++;
      const where = `eval/scores.jsonl:${i + 1}`;
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch (error) {
        errors.push(`${where}: not valid JSON (${(error as Error).message})`);
        return;
      }
      const parsed = ScoreLineSchema.safeParse(raw);
      if (!parsed.success) for (const issue of parsed.error.issues) errors.push(`${where}: ${issue.path.join(".") || "(line)"}: ${issue.message}`);
    });
  return { count, errors };
}

/**
 * DOE's reports (T5.4): data/official/oe417/<YYYY>.json against the schema, each in its own year's file, ids unique
 * across the years, every event type in oe417-types.json; and the three reference files, when the import has run.
 */
export function validateOfficial(dataDir: string, refDir: string): ValidationResult {
  const dir = join(dataDir, "official", "oe417");
  const errors: string[] = [];
  const reference: [string, { safeParse: (v: unknown) => { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } } }][] = [
    ["oe417-types", Oe417TypesSchema],
    ["oe417-areas", Oe417AreasSchema],
    ["us-anchors", UsAnchorsSchema],
    ["oe417-area-exact", Oe417AreaExactSchema],
  ];
  const types: Record<string, { cause?: string }> = {};
  const anchors: Record<string, unknown> = {};
  for (const [name, schema] of reference) {
    const file = join(refDir, `${name}.json`);
    if (!existsSync(file)) {
      if (existsSync(dir) && name !== "oe417-area-exact") errors.push(`reference/${name}.json: missing, and data/official/oe417/ needs it`);
      continue;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      errors.push(`reference/${name}.json: not valid JSON (${(error as Error).message})`);
      continue;
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) for (const issue of parsed.error?.issues ?? []) errors.push(`reference/${name}.json: ${issue.path.map(String).join(".") || "(file)"}: ${issue.message}`);
    else if (name === "oe417-types") Object.assign(types, raw);
    else if (name === "us-anchors") Object.assign(anchors, raw);
  }
  if (!existsSync(dir)) return { count: 0, errors };
  const files = readdirSync(dir).filter((n) => n.endsWith(".json")).sort();
  const seen = new Map<string, string>();
  for (const name of files) {
    const where = `official/oe417/${name}`;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(join(dir, name), "utf8"));
    } catch (error) {
      errors.push(`${where}: not valid JSON (${(error as Error).message})`);
      continue;
    }
    const parsed = Oe417YearFileSchema.safeParse(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues.slice(0, 20)) errors.push(`${where}: ${issue.path.join(".") || "(file)"}: ${issue.message}`);
      continue;
    }
    if (name !== `${parsed.data.year}.json`) errors.push(`${where}: should be ${parsed.data.year}.json`);
    for (const e of parsed.data.events) {
      if (e.year !== parsed.data.year) errors.push(`${where}: ${e.id}: year ${e.year} in the ${parsed.data.year} file`);
      const other = seen.get(e.id);
      if (other) errors.push(`${where}: duplicate id ${e.id}, also in ${other}`);
      else seen.set(e.id, where);
      const type = types[e.event_type.replace(/\s+/g, " ").trim().toLowerCase()];
      if (!type) errors.push(`${where}: ${e.id}: event type "${e.event_type}" isn't in oe417-types.json`);
      else if (type.cause !== e.cause) errors.push(`${where}: ${e.id}: cause ${e.cause}, but oe417-types.json says ${type.cause}: re-run npm run official:import`);
      for (const code of e.states) if (!anchors[code]) errors.push(`${where}: ${e.id}: state ${code} has no anchor in us-anchors.json`);
    }
  }
  return { count: files.length, errors };
}

if (isMainModule(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const [dataDir, refDir] = [join(root, "data"), join(root, "data", "reference")];
  const incidents = validateIncidents(dataDir, refDir);
  const queue = validateQueue(dataDir, refDir);
  const reviews = validateReviews(dataDir);
  const leads = validateLeadLines(dataDir);
  const scores = validateScores(dataDir);
  const official = validateOfficial(dataDir, refDir);
  const config: string[] = [];
  try {
    loadLeadsConfig(join(root, "config", "leads.json"));
  } catch (error) {
    config.push((error as Error).message);
  }
  const errors = [...incidents.errors, ...queue.errors, ...reviews.errors, ...leads.errors, ...scores.errors, ...official.errors, ...config];
  if (errors.length > 0) {
    for (const line of errors.slice(0, 100)) console.error(line);
    if (errors.length > 100) console.error(`… and ${errors.length - 100} more`);
    console.error(`${errors.length} problem(s) in ${incidents.count} incident file(s), ${queue.count} queue item(s), ${reviews.count} review line(s), ${leads.count} lead line(s), ${scores.count} scores line(s) and ${official.count} DOE year file(s).`);
    process.exit(1);
  }
  console.log(`${incidents.count} incident file(s) valid.`);
  console.log(`${queue.count} queue item(s) valid.`);
  console.log(`${reviews.count} review line(s) valid.`);
  console.log(`${leads.count} lead line(s) valid.`);
  console.log(`${scores.count} scores line(s) valid.`);
  console.log(`${official.count} DOE year file(s) valid.`);
}
