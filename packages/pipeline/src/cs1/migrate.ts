// npm run migrate:cs1 — rebuilds data/incidents/**/cs1-*.json and docs/migration-report.md from the archive.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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
    byPrecision: { city: count(["city", "point"]), region: count(["region"]), country: count(["country"]) },
    unplaced: placed.filter((p) => !p.incident.geo).length,
    issues: placed.reduce((n, p) => n + p.issues.length, 0),
  };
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

  // Corrections apply before duplicates are found, so a corrected date or animal is the one compared. The Wayback
  // results apply after them, as a correction can bring a source of its own.
  const converted = rows.map((row) => {
    const { draft, issues, alternatives } = cs1RowToDraft(row, ref);
    const { draft: corrected, applied } = applyCorrections(draft, corrections, ref);
    return { row, draft: applyArchiveLines(corrected, wayback), issues, alternatives, applied };
  });
  const drafts = converted.map((c) => c.draft);
  // A row a line merged (T4.4) stays merged where the line says, so duplicates are looked for among the others. A
  // retracted row is still compared: its duplicates are the same story, so they are retracted with it, never merged
  // into it, and a row a line retracted stays retracted.
  const merges = findDuplicateGroups(drafts.filter((d) => d.status !== "merged"));
  const mergedInto = new Map(merges.flatMap((g) => g.merge.map((id) => [id, g.keep] as const)));
  const draftById = new Map(drafts.map((d) => [d.id, d]));
  const statusOf = (draft: IncidentDraft): Partial<Incident> => {
    const keep = mergedInto.get(draft.id);
    if (!keep || draft.status !== "published") return {};
    const kept = draftById.get(keep);
    return kept?.status === "retracted" ? { status: "retracted", retraction_reason: kept.retraction_reason as string } : { status: "merged", merged_into: keep };
  };

  const placed: Placed[] = converted.map(({ row, draft, issues, alternatives, applied }) => {
    const { place, result, fix } = locate(draft, alternatives, gz, overrides);
    const incident: Incident = {
      ...draft,
      place,
      ...(result.geo ? { geo: result.geo } : {}),
      ...statusOf(draft),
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
  console.log(`published: ${summary.published}, merged: ${summary.merged}`);
  console.log(`city: ${p.city} (${share(p.city)}), region: ${p.region} (${share(p.region)}), country: ${p.country} (${share(p.country)})`);
  console.log(`unplaced: ${summary.unplaced}`);
  console.log(`issues: ${summary.issues} (see docs/migration-report.md)`);
}
