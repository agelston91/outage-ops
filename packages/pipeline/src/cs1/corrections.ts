// data/overrides/corrections.csv: fixes to archive rows, found by checking a row against its source (the
// monthly spot-check in docs/runbook.md), and since T4.4 their retractions and merges, which the review desk writes
// too. The migration applies them on every run, so the generated incident files stay reproducible from the archive
// plus the reviewed lines here.
import { existsSync, readFileSync } from "node:fs";
import type { IncidentDraft, Reference } from "@oo/schema";
import { parseCsv } from "./parse.ts";

export const CORRECTIONS_HEADER = ["cs1_row", "field", "value", "source", "note", "time"] as const;
export const CORRECTABLE = ["date", "customers", "duration_min", "targets", "agent"] as const;
export type CorrectableField = (typeof CORRECTABLE)[number];
/** Lines that change a row's status rather than a fact (T4.4): a retraction, or a merge into the incident it repeats. */
export const STATUS_FIELDS = ["retract", "merge_into"] as const;
export type StatusField = (typeof STATUS_FIELDS)[number];
const FIELDS: readonly string[] = [...CORRECTABLE, ...STATUS_FIELDS];

/** `time` is when the line was written (a date, or a UTC time to the second): lines apply in time order. */
type Base = { row: number; source: string; note: string; time: string };
/**
 * One line of corrections.csv: the archive row, the field, its right value, the story that shows it, why, and when.
 * A retract line's value is the reason the incident's page shows; a merge_into line's is the id of the published
 * incident the row repeats. Those two need no source or note.
 */
export type Correction = Base &
  (
    | { field: "date"; value: string }
    | { field: "customers"; value: number | null }
    | { field: "duration_min"; value: number | null }
    | { field: "targets"; value: string[] }
    | { field: "agent"; value: string }
    | { field: "retract"; value: string }
    | { field: "merge_into"; value: string }
  );
export type AppliedCorrection = { field: CorrectableField | StatusField; from: unknown; to: unknown; source: string; note: string };

/**
 * A line's time: a date (YYYY-MM-DD) or a UTC time to the second (YYYY-MM-DDThh:mm:ssZ), as the desk writes, and no
 * other form, so times compare as text.
 */
const isTime = (s: string) => {
  const m = /^(\d{4}-\d{2}-\d{2})(T([01]\d|2[0-3]):[0-5]\d:[0-5]\dZ)?$/.exec(s);
  return m !== null && isDate(m[1] as string);
};
/** The order lines apply in: a bare date counts as the end of its day, so a hand fix dated today wins over a desk fix of today. */
const orderOf = (time: string) => (time.length === 10 ? `${time}T24:00:00Z` : time);
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
const isLink = (s: string) => /^https?:\/\//i.test(s) && URL.canParse(s);
const INCIDENT_ID = /^(cs1-\d{4}|\d{8}-[0-9a-f]{6})$/;
const isStatus = (c: Correction): c is Correction & { field: StatusField } => (STATUS_FIELDS as readonly string[]).includes(c.field);
/** A link's address for comparison: no scheme, no "www.", no trailing slash. */
const address = (url: string) => {
  const u = new URL(url);
  return `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}${u.search}`;
};

function typed(field: string, raw: string, ref: Reference, where: string, base: Base): Correction {
  switch (field) {
    case "date":
      if (!isDate(raw)) throw new Error(`${where}: "${raw}" is not a date (YYYY-MM-DD)`);
      return { ...base, field, value: raw };
    case "customers":
    case "duration_min":
      if (raw === "null") return { ...base, field, value: null };
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) {
        throw new Error(`${where}: ${field} must be a whole number or null (looked for, not reported), got "${raw}"`);
      }
      return { ...base, field, value: Number(raw) };
    case "targets": {
      const ids = raw
        .split(";")
        .map((t) => t.trim())
        .filter(Boolean);
      for (const t of ids) if (!ref.targets[t]) throw new Error(`${where}: unknown target "${t}" (see data/reference/targets.json)`);
      return { ...base, field, value: ids };
    }
    case "agent":
      if (!ref.agents[raw]) throw new Error(`${where}: unknown agent "${raw}" (see data/reference/agents.json)`);
      return { ...base, field, value: raw };
    case "retract":
      if (!raw) throw new Error(`${where}: a retract line's value is the reason, for the incident's page`);
      return { ...base, field, value: raw };
    case "merge_into":
      if (!INCIDENT_ID.test(raw) || raw === `cs1-${String(base.row).padStart(4, "0")}`) {
        throw new Error(`${where}: a merge_into line's value is the id of the published incident the row repeats, got "${raw}"`);
      }
      return { ...base, field, value: raw };
    default:
      throw new Error(`${where}: field must be one of ${FIELDS.join(", ")}, got "${field}"`);
  }
}

export function parseCorrections(text: string, ref: Reference): Correction[] {
  const [header, ...rows] = parseCsv(text);
  if (header?.map((h) => h.trim()).join(",") !== CORRECTIONS_HEADER.join(",")) {
    throw new Error(`corrections: the header must be ${CORRECTIONS_HEADER.join(",")}`);
  }
  const seen = new Set<string>();
  return rows.map((cells, i) => {
    const where = `corrections line ${i + 2}`;
    const [rowText = "", field = "", value = "", source = "", note = "", time = ""] = cells.map((c) => c.trim());
    if (!/^\d+$/.test(rowText) || Number(rowText) < 1) throw new Error(`${where}: cs1_row must be an archive row number, got "${rowText}"`);
    const row = Number(rowText);
    if (!FIELDS.includes(field)) throw new Error(`${where}: field must be one of ${FIELDS.join(", ")}, got "${field}"`);
    if (!isTime(time)) {
      throw new Error(`${where}: time must be when the line was written, a date (YYYY-MM-DD) or a UTC time (YYYY-MM-DDThh:mm:ssZ), got "${time}"`);
    }
    if (seen.has(`${row}|${field}|${time}`)) throw new Error(`${where}: row ${row} already has a ${field} line at ${time}`);
    seen.add(`${row}|${field}|${time}`);
    const status = (STATUS_FIELDS as readonly string[]).includes(field);
    if ((source || !status) && !isLink(source)) {
      throw new Error(`${where}: source must be an http(s) link to the story that shows the right value, got "${source}"`);
    }
    if (!note && !status) throw new Error(`${where}: note must say what the source shows, in our own words`);
    return typed(field, value, ref, where, { row, source, note, time });
  });
}

export function loadCorrections(path: string | undefined, ref: Reference): Correction[] {
  return path && existsSync(path) ? parseCorrections(readFileSync(path, "utf8"), ref) : [];
}

/**
 * Applies the lines for this draft's archive row in time order (a bare date as the end of its day; file order on a
 * tie), so a field's newest line wins.
 * An agent brings its own cause (each agent belongs to exactly one) and drops the species, which described the old
 * agent. Empty targets remove the field. The newest retract or merge_into line sets the status, with the reason or the
 * id it was merged into, and `updated` is the newest line's time. The notes gain "Corrected from the source: ..." with
 * each fact's note, so the incident page says what changed, and each line's story joins the sources (unless it's
 * already there), so every value can be traced to one.
 */
export function applyCorrections(
  draft: IncidentDraft,
  corrections: Correction[],
  ref: Reference,
): { draft: IncidentDraft; applied: AppliedCorrection[] } {
  const mine = corrections
    .map((c, i) => ({ c, i }))
    .filter(({ c }) => c.row === draft.cs1_row)
    .sort((a, b) => (orderOf(a.c.time) < orderOf(b.c.time) ? -1 : orderOf(a.c.time) > orderOf(b.c.time) ? 1 : a.i - b.i))
    .map(({ c }) => c);
  if (mine.length === 0) return { draft, applied: [] };
  let next: IncidentDraft = { ...draft };
  const applied: AppliedCorrection[] = [];
  for (const c of mine) {
    if (isStatus(c)) {
      const from = next.status;
      if (c.field === "retract") {
        next = { ...next, status: "retracted", retraction_reason: c.value };
        delete next.merged_into;
      } else {
        next = { ...next, status: "merged", merged_into: c.value };
        delete next.retraction_reason;
      }
      applied.push({ field: c.field, from, to: c.field === "retract" ? `retracted: ${c.value}` : `merged into ${c.value}`, source: c.source, note: c.note });
      continue;
    }
    const from = next[c.field];
    if (c.field === "date") next.date = c.value;
    else if (c.field === "customers") next.customers = c.value;
    else if (c.field === "duration_min") next.duration_min = c.value;
    else if (c.field === "targets") {
      if (c.value.length > 0) next.targets = c.value;
      else delete next.targets;
    } else {
      const agent = ref.agents[c.value];
      if (!agent) throw new Error(`corrections: unknown agent "${c.value}"`);
      next = { ...next, agent: c.value, cause: agent.cause };
      delete next.species;
    }
    applied.push({ field: c.field, from, to: next[c.field], source: c.source, note: c.note });
  }
  const facts = mine.filter((c) => !isStatus(c));
  if (facts.length > 0) next.notes = [draft.notes, `Corrected from the source: ${facts.map((c) => c.note).join("; ")}`].filter(Boolean).join("; ");
  next.updated = (mine.at(-1) as Correction).time;
  const cited = new Set(next.sources.flatMap((s) => (s.url ? [address(s.url)] : [])));
  for (const c of mine) {
    if (!c.source || cited.has(address(c.source))) continue;
    cited.add(address(c.source));
    next.sources = [...next.sources, { url: c.source, publisher: new URL(c.source).hostname.replace(/^www\./, "") }];
  }
  return { draft: next, applied };
}
