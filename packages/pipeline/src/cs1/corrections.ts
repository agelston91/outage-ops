// data/overrides/corrections.csv: fixes to archive rows, found by checking a row against its source (the
// monthly spot-check in docs/runbook.md). The migration applies them on every run, so the generated incident
// files stay reproducible from the archive plus the reviewed lines here.
import { existsSync, readFileSync } from "node:fs";
import type { IncidentDraft, Reference } from "@oo/schema";
import { parseCsv } from "./parse.ts";

export const CORRECTIONS_HEADER = ["cs1_row", "field", "value", "source", "note"] as const;
export const CORRECTABLE = ["date", "customers", "duration_min", "targets", "agent"] as const;
export type CorrectableField = (typeof CORRECTABLE)[number];

type Base = { row: number; source: string; note: string };
/** One line of corrections.csv: the archive row, the field, its right value, the story that shows it, and why. */
export type Correction = Base &
  (
    | { field: "date"; value: string }
    | { field: "customers"; value: number | null }
    | { field: "duration_min"; value: number | null }
    | { field: "targets"; value: string[] }
    | { field: "agent"; value: string }
  );
export type AppliedCorrection = { field: CorrectableField; from: unknown; to: unknown; source: string; note: string };

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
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
    default:
      throw new Error(`${where}: field must be one of ${CORRECTABLE.join(", ")}, got "${field}"`);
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
    const [rowText = "", field = "", value = "", source = "", note = ""] = cells.map((c) => c.trim());
    if (!/^\d+$/.test(rowText) || Number(rowText) < 1) throw new Error(`${where}: cs1_row must be an archive row number, got "${rowText}"`);
    const row = Number(rowText);
    if (!(CORRECTABLE as readonly string[]).includes(field)) {
      throw new Error(`${where}: field must be one of ${CORRECTABLE.join(", ")}, got "${field}"`);
    }
    if (seen.has(`${row}|${field}`)) throw new Error(`${where}: row ${row} already has a ${field} correction`);
    seen.add(`${row}|${field}`);
    if (!/^https?:\/\//i.test(source) || !URL.canParse(source)) {
      throw new Error(`${where}: source must be an http(s) link to the story that shows the right value, got "${source}"`);
    }
    if (!note) throw new Error(`${where}: note must say what the source shows, in our own words`);
    return typed(field, value, ref, where, { row, source, note });
  });
}

export function loadCorrections(path: string | undefined, ref: Reference): Correction[] {
  return path && existsSync(path) ? parseCorrections(readFileSync(path, "utf8"), ref) : [];
}

/**
 * Applies the corrections for this draft's archive row, in file order. An agent brings its own cause (each agent
 * belongs to exactly one) and drops the species, which described the old agent. Empty targets remove the field.
 * The notes gain "Corrected from the source: ..." with each line's note, so the incident page says what changed,
 * and each line's story joins the sources (unless it's already there), so every value can be traced to one.
 */
export function applyCorrections(
  draft: IncidentDraft,
  corrections: Correction[],
  ref: Reference,
): { draft: IncidentDraft; applied: AppliedCorrection[] } {
  const mine = corrections.filter((c) => c.row === draft.cs1_row);
  if (mine.length === 0) return { draft, applied: [] };
  let next: IncidentDraft = { ...draft };
  const applied: AppliedCorrection[] = [];
  for (const c of mine) {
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
  next.notes = [draft.notes, `Corrected from the source: ${mine.map((c) => c.note).join("; ")}`].filter(Boolean).join("; ");
  const cited = new Set(next.sources.flatMap((s) => (s.url ? [address(s.url)] : [])));
  for (const c of mine) {
    if (cited.has(address(c.source))) continue;
    cited.add(address(c.source));
    next.sources = [...next.sources, { url: c.source, publisher: new URL(c.source).hostname.replace(/^www\./, "") }];
  }
  return { draft: next, applied };
}
