// npm run migrate:cs1 — rebuilds data/incidents/**/cs1-*.json and docs/migration-report.md from the archive.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { incidentPath, loadReference } from "@oo/schema";
import type { Incident, IncidentDraft, Place } from "@oo/schema";
import { loadGazetteer } from "../geo/gazetteer.ts";
import type { Gazetteer } from "../geo/gazetteer.ts";
import { geocode, loadOverrides } from "../geo/geocode.ts";
import type { GeoResult, Override } from "../geo/geocode.ts";
import { listJsonFiles } from "../validate.ts";
import { applyArchiveLines, loadArchiveLines } from "../archive/overrides.ts";
import { applyCorrections, loadCorrections } from "./corrections.ts";
import type { AppliedCorrection } from "./corrections.ts";
import { findDuplicateGroups, repeatedEvents, sharedLinks } from "./dedupe.ts";
import { cs1RowToDraft } from "./normalize.ts";
import type { Issue, PlaceReading } from "./normalize.ts";
import { parseCs1Csv } from "./parse.ts";
import { renderReport } from "./report.ts";
import { stableJson } from "../json.ts";
import { isMainModule } from "../main.ts";

export type MigrationSummary = {
  rows: number;
  published: number;
  merged: number;
  /** Retracted by a line, or with their row (T4.4). */
  retracted: number;
  byPrecision: { city: number; region: number; country: number };
  unplaced: number;
  issues: number;
};

export type MigrationOptions = {
  csvPath: string;
  dataDir: string;
  geonamesDir: string;
  overridesPath: string;
  /** data/overrides/corrections.csv: fixes to archive rows from their sources. No path or no file: none. */
  correctionsPath?: string;
  /** data/overrides/archive.csv: what the Wayback Machine said about archive rows' sources (npm run archive). */
  archivePath?: string;
  reportPath: string;
  originalMapPath?: string;
  /** Defaults to <dataDir>/reference. */
  referenceDir?: string;
};

/** One incident with how it was placed and what was corrected, for the report. */
export type Placed = {
  incident: Incident;
  result: GeoResult;
  issues: Issue[];
  title: string;
  corrected: AppliedCorrection[];
  fix?: string;
};

export { stableJson };

const label = (p: Place) => `${p.country}/${p.region ?? "-"}`;
const isCity = (r: GeoResult) => r.geo?.precision === "city" || r.geo?.precision === "point";

/** Geocodes a draft; a misfiled row tries its other readings and keeps the first whose city exists. */
function locate(
  draft: IncidentDraft,
  alternatives: PlaceReading[],
  gz: Gazetteer,
  overrides: Override[],
): { place: Place; result: GeoResult; fix?: string } {
  if (alternatives.length === 0) return { place: draft.place, result: geocode(draft.place, gz, overrides) };
  const readings = alternatives.map(
    (r): Place => ({ ...(draft.place.city ? { city: draft.place.city } : {}), ...(r.region ? { region: r.region } : {}), country: r.country }),
  );
  for (const place of readings) {
    const result = geocode(place, gz, overrides);
    if (isCity(result)) return { place, result, fix: `${label(draft.place)} → ${label(place)}: city found` };
  }
  const place = readings[0] as Place;
  return {
    place,
    result: geocode(place, gz, overrides),
    fix: `${label(draft.place)} → ${label(place)}: city not found under any reading, kept the first`,
  };
}

function summarize(placed: Placed[]): MigrationSummary {
  const published = placed.filter((p) => p.incident.status === "published");
  const count = (precision: string[]) => published.filter((p) => precision.includes(p.incident.geo?.precision ?? "")).length;
  return {
    rows: placed.length,
    published: published.length,
    merged: placed.filter((p) => p.incident.status === "merged").length,
    retracted: placed.filter((p) => p.incident.status === "retracted").length,
    byPrecision: { city: count(["city", "point"]), region: count(["region"]), country: count(["country"]) },
    unplaced: placed.filter((p) => !p.incident.geo).length,
    issues: placed.reduce((n, p) => n + p.issues.length, 0),
  };
}

/** Where a row ends up: published, merged into a published incident, or retracted with a reason and its time. */
export type RowStatus = { status: "published" } | { status: "merged"; merged_into: string } | { status: "retracted"; retraction_reason: string; updated?: string };

/**
 * An incident that isn't an archive row (a merge_into line may name one), as its file has it; undefined when none.
 * Its file is in its id's month, unless a correction moved its date: then it is found by name (`elsewhere`).
 */
function outsideStatus(dataDir: string, id: string, elsewhere: () => Map<string, string>): RowStatus | undefined {
  const named = /^(\d{4})(\d{2})\d{2}-[0-9a-f]{6}$/.exec(id);
  if (!named) return undefined;
  const guess = join(dataDir, "incidents", named[1] as string, named[2] as string, `${id}.json`);
  const file = existsSync(guess) ? guess : elsewhere().get(id);
  if (!file) return undefined;
  const i = JSON.parse(readFileSync(file, "utf8")) as Partial<Incident>;
  if (i.status === "retracted") return { status: "retracted", retraction_reason: i.retraction_reason ?? "", ...(i.updated ? { updated: i.updated } : {}) };
  if (i.status === "merged" && i.merged_into) return { status: "merged", merged_into: i.merged_into };
  return { status: "published" };
}

/**
 * Each row's status (T4.4): its own newest retract or merge_into line first; else its duplicate group's kept row's.
 * A row follows where the row it is merged into went: into that row while it is published, on along a merge, and
 * retracted with it (the same story, so never left merged into a retracted incident), with the retracting row's
 * time. A loop of merge_into lines stops the migration.
 */
export function statusResolver(
  draftById: Map<string, IncidentDraft>,
  mergedInto: Map<string, string>,
  outside: (id: string) => RowStatus | undefined,
): (draft: IncidentDraft) => RowStatus {
  const memo = new Map<string, RowStatus>();
  const visiting = new Set<string>();
  const follow = (target: string, from: string): RowStatus => {
    const t = resolve(target, from);
    if (t.status === "retracted") return t;
    return { status: "merged", merged_into: t.status === "merged" ? t.merged_into : target };
  };
  const resolve = (id: string, from: string): RowStatus => {
    const known = memo.get(id);
    if (known) return known;
    const d = draftById.get(id);
    if (!d) {
      const o = outside(id);
      if (!o) throw new Error(`corrections: ${from} is merged into ${id}, which is not an incident`);
      return o;
    }
    if (visiting.has(id)) throw new Error(`corrections: the merge_into lines go round in a loop through ${id}`);
    visiting.add(id);
    let s: RowStatus;
    if (d.status === "retracted") s = { status: "retracted", retraction_reason: d.retraction_reason as string, ...(d.updated ? { updated: d.updated } : {}) };
    else if (d.status === "merged" && d.merged_into) s = follow(d.merged_into, id);
    else if (mergedInto.has(id)) s = follow(mergedInto.get(id) as string, id);
    else s = { status: "published" };
    visiting.delete(id);
    memo.set(id, s);
    return s;
  };
  return (draft) => resolve(draft.id, draft.id);
}

/** A row's fields for its status: the status, merged_into or retraction_reason, and a later retraction's time. */
function statusFields(draft: IncidentDraft, s: RowStatus): Partial<Incident> {
  if (s.status === "published") return { status: "published" };
  if (s.status === "merged") return { status: "merged", merged_into: s.merged_into };
  const later = s.updated && (!draft.updated || s.updated > draft.updated) ? { updated: s.updated } : {};
  return { status: "retracted", retraction_reason: s.retraction_reason, ...later };
}

export async function migrateCs1(opts: MigrationOptions): Promise<MigrationSummary> {
  const ref = loadReference(opts.referenceDir ?? join(opts.dataDir, "reference"));
  if (!existsSync(join(opts.geonamesDir, "cities500.txt"))) {
    throw new Error(`No gazetteer in ${opts.geonamesDir}: run npm run geo:download first`);
  }
  const rows = parseCs1Csv(readFileSync(opts.csvPath, "utf8"));
  const gz = loadGazetteer(opts.geonamesDir, ref.regions);
  const overrides = loadOverrides(opts.overridesPath);
  const corrections = loadCorrections(opts.correctionsPath, ref);
  const wayback = loadArchiveLines(opts.archivePath);
  const archiveRows = new Set(rows.map((r) => r.row));
  for (const c of corrections) if (!archiveRows.has(c.row)) throw new Error(`corrections: row ${c.row} is not in the archive`);
  for (const l of wayback) if (!archiveRows.has(l.row)) throw new Error(`archive.csv: row ${l.row} is not in the archive`);

  // Duplicate groups are found among the rows as the archive has them, before any line applies (T4.4): a correction
  // of the kept row's date or animal, or a line's notes and time, never splits a group or changes which row is kept.
  // The Wayback results apply after the corrections, as a correction can bring a source of its own.
  const converted = rows.map((row) => {
    const { draft, issues, alternatives } = cs1RowToDraft(row, ref);
    const { draft: corrected, applied } = applyCorrections(draft, corrections, ref);
    return { row, original: draft, draft: applyArchiveLines(corrected, wayback), issues, alternatives, applied };
  });
  const drafts = converted.map((c) => c.draft);
  const draftById = new Map(drafts.map((d) => [d.id, d]));
  // A merge_into line on a group's kept row that names one of its duplicates swaps them: that duplicate is kept.
  const merges = findDuplicateGroups(converted.map((c) => c.original)).map((g) => {
    const kept = draftById.get(g.keep);
    const swap = kept?.status === "merged" && kept.merged_into && g.merge.includes(kept.merged_into) ? kept.merged_into : undefined;
    return swap ? { ...g, keep: swap, merge: [...g.merge.filter((id) => id !== swap), g.keep].sort(), reason: `${g.reason}; kept by a merge_into line` } : g;
  });
  const mergedInto = new Map(merges.flatMap((g) => g.merge.map((id) => [id, g.keep] as const)));
  // The other incidents' files by id, read once and only when a merge_into line names one outside its month.
  let outsideFiles: Map<string, string> | undefined;
  const elsewhere = () =>
    (outsideFiles ??= new Map(
      listJsonFiles(join(opts.dataDir, "incidents"))
        .filter((f) => !/cs1-\d{4}\.json$/.test(f))
        .map((f) => [basename(f, ".json"), f]),
    ));
  const statusOf = statusResolver(draftById, mergedInto, (id) => outsideStatus(opts.dataDir, id, elsewhere));

  const placed: Placed[] = converted.map(({ row, draft, issues, alternatives, applied }) => {
    const { place, result, fix } = locate(draft, alternatives, gz, overrides);
    const { merged_into: _merged, retraction_reason: _reason, ...rest } = draft;
    const incident: Incident = {
      ...rest,
      place,
      ...(result.geo ? { geo: result.geo } : {}),
      ...statusFields(draft, statusOf(draft)),
    };
    return { incident, result, issues, title: row.title, corrected: applied, ...(fix ? { fix } : {}) };
  });

  const incidentsDir = join(opts.dataDir, "incidents");
  for (const file of listJsonFiles(incidentsDir)) if (/cs1-\d{4}\.json$/.test(file)) rmSync(file);
  for (const { incident } of placed) {
    const file = join(opts.dataDir, incidentPath(incident));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, stableJson(incident));
  }

  const summary = summarize(placed);
  const versionFile = join(opts.geonamesDir, "VERSION");
  const gazetteerVersion = existsSync(versionFile)
    ? (readFileSync(versionFile, "utf8").split("\n").find((l) => l.startsWith("cities500.zip")) ?? "").split(/\s+/)[1]
    : undefined;
  mkdirSync(dirname(opts.reportPath), { recursive: true });
  writeFileSync(
    opts.reportPath,
    renderReport({
      summary,
      placed,
      merges,
      sharedLinks: sharedLinks(drafts, merges),
      repeats: repeatedEvents(drafts, merges),
      ref,
      ...(gazetteerVersion ? { gazetteerVersion } : {}),
    }),
  );
  return summary;
}

if (isMainModule(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const summary = await migrateCs1({
    csvPath: join(root, "data/raw/cs1/CyberSquirrel-map_data.csv"),
    dataDir: join(root, "data"),
    geonamesDir: join(root, "data/reference/geonames"),
    overridesPath: join(root, "data/overrides/geocode.csv"),
    correctionsPath: join(root, "data/overrides/corrections.csv"),
    archivePath: join(root, "data/overrides/archive.csv"),
    reportPath: join(root, "docs/migration-report.md"),
  });
  const { byPrecision: p } = summary;
  const share = (n: number) => `${((100 * n) / summary.published).toFixed(1)}%`;
  console.log(`rows: ${summary.rows}`);
  console.log(`published: ${summary.published}, merged: ${summary.merged}${summary.retracted ? `, retracted: ${summary.retracted}` : ""}`);
  console.log(`city: ${p.city} (${share(p.city)}), region: ${p.region} (${share(p.region)}), country: ${p.country} (${share(p.country)})`);
  console.log(`unplaced: ${summary.unplaced}`);
  console.log(`issues: ${summary.issues} (see docs/migration-report.md)`);
}
