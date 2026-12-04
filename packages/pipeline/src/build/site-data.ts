// npm run build:data [-- --data-dir <dir>] [--reference-dir <dir>] [--out-dir <dir>]
// Builds the files the site reads (docs/DESIGN.md › Files the site reads) from data/incidents/
// into packages/site/public/data/ (git-ignored). Same incidents and same `now`: same bytes.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { loadReference } from "@oo/schema";
import type { Incident, Place } from "@oo/schema";
import { isMainModule } from "../main.ts";
import { listJsonFiles, validateIncidents } from "../validate.ts";
import { incidentsCsv } from "./csv.ts";
import { OFFICIAL_FILE, buildOfficialData } from "./official.ts";
import { formatBytes, measureMapData, scaleLine, scaleWarnings } from "./scale.ts";
import type { MapDataSize } from "./scale.ts";
import { buildStats } from "./stats.ts";
import type { IncidentProps, PointCollection, PointFeature, Published, RetractedEntry, SiteIndex } from "./types.ts";

/** `scale`: the map data the home page loads at start, measured from the files written (T5.3). */
export type BuildSummary = { total: number; years: number; warnings: string[]; scale: MapDataSize };
export type BuildOptions = {
  dataDir: string;
  outDir: string;
  now: Date;
  /** Defaults to <dataDir>/reference. */
  referenceDir?: string;
  /** A year file over this many bytes gzipped gives a warning: the map loads whole year files. */
  maxYearBytes?: number;
};

export const MAX_YEAR_BYTES = 2 * 1024 * 1024;

/**
 * When news intake last ran: the latest `at` among the lines of <dataDir>/runs/*.jsonl (not translate:queue's own,
 * marked `translate`), or undefined when there are none. A line an interrupted run left cut off is passed over.
 */
export function lastIntakeRun(dataDir: string): string | undefined {
  const dir = join(dataDir, "runs");
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => /^\d{4}-\d{2}\.jsonl$/.test(n));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  let last: string | undefined;
  for (const name of names) {
    for (const line of readFileSync(join(dir, name), "utf8").split("\n")) {
      if (!line.trim()) continue;
      let at: unknown;
      try {
        const parsed = JSON.parse(line) as { at?: unknown; translate?: unknown };
        // A translate:queue run by hand isn't an intake run.
        if (parsed.translate === true) continue;
        at = parsed.at;
      } catch {
        continue;
      }
      if (typeof at === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(at) && (last === undefined || at > last)) last = at;
    }
  }
  return last;
}

/** "Columbia, SC, US": the parts of a place that are known. */
export const placeLabel = (p: Place) => [p.city, p.region, p.country].filter(Boolean).join(", ");

/** Every incident under <dataDir>/incidents, after the same checks as npm run validate; throws naming the bad files. */
export function readIncidents(dataDir: string, referenceDir = join(dataDir, "reference")): { file: string; incident: Incident }[] {
  const { errors } = validateIncidents(dataDir, referenceDir);
  if (errors.length > 0) {
    const shown = errors.slice(0, 20).join("\n");
    throw new Error(`${errors.length} problem(s) in ${join(dataDir, "incidents")}:\n${shown}${errors.length > 20 ? "\n…" : ""}`);
  }
  return listJsonFiles(join(dataDir, "incidents")).map((path) => ({
    file: relative(dataDir, path).split(sep).join("/"),
    incident: JSON.parse(readFileSync(path, "utf8")) as Incident,
  }));
}

const byDateThenId = (a: Incident, b: Incident) =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** Published incidents in date then id order; one without a usable point fails the build. */
export function publishedIncidents(files: { file: string; incident: Incident }[]): Published[] {
  return files
    .filter(({ incident }) => incident.status === "published")
    .map(({ file, incident }) => {
      const { geo } = incident;
      if (!geo) throw new Error(`${file}: a published incident needs geo`);
      if (geo.lat === 0 && geo.lon === 0) throw new Error(`${file}: placed at 0,0, which is not a place`);
      return incident as Published;
    })
    .sort(byDateThenId);
}

/**
 * Retracted incidents (T4.4), for /data/retracted.json and the Data page: off the map and out of every count, listed
 * with their reasons, the latest retraction first.
 */
export function retractedIncidents(files: { file: string; incident: Incident }[]): RetractedEntry[] {
  return files
    .map(({ incident }) => incident)
    .filter((i) => i.status === "retracted")
    .map((i) => ({
      id: i.id,
      date: i.date,
      title: i.title,
      ...(i.title_en ? { title_en: i.title_en } : {}),
      place: placeLabel(i.place),
      cause: i.cause,
      retraction_reason: i.retraction_reason ?? "",
      ...(i.updated ? { updated: i.updated } : {}),
    }))
    .sort((a, b) => (b.updated ?? "").localeCompare(a.updated ?? "") || a.id.localeCompare(b.id));
}

export function incidentProps(i: Published): IncidentProps {
  return {
    id: i.id,
    date: i.date,
    cause: i.cause,
    ...(i.agent !== undefined ? { agent: i.agent } : {}),
    title: i.title,
    place: placeLabel(i.place),
    country: i.place.country,
    ...(i.place.region !== undefined ? { region: i.place.region } : {}),
    ...(i.customers !== undefined ? { customers: i.customers } : {}),
    ...(i.duration_min !== undefined ? { duration_min: i.duration_min } : {}),
    targets: i.targets ?? [],
    fire: i.fire ?? false,
    precision: i.geo.precision,
  };
}

const point = <P>(i: Published, properties: P): PointFeature<P> => ({
  type: "Feature",
  geometry: { type: "Point", coordinates: [i.geo.lon, i.geo.lat] },
  properties,
});
const collection = <P>(features: PointFeature<P>[]): PointCollection<P> => ({ type: "FeatureCollection", features });
const pretty = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const compact = (value: unknown) => `${JSON.stringify(value)}\n`;

export async function buildSiteData(opts: BuildOptions): Promise<BuildSummary> {
  const referenceDir = opts.referenceDir ?? join(opts.dataDir, "reference");
  const ref = loadReference(referenceDir);
  const files = readIncidents(opts.dataDir, referenceDir);
  const published = publishedIncidents(files);
  const asOf = opts.now.toISOString().replace(/\.\d{3}Z$/, "Z");
  const maxYearBytes = opts.maxYearBytes ?? MAX_YEAR_BYTES;
  const warnings: string[] = [];

  const yearsDir = join(opts.outDir, "years");
  mkdirSync(yearsDir, { recursive: true });
  for (const name of readdirSync(yearsDir)) if (/^\d{4}\.geojson$/.test(name)) rmSync(join(yearsDir, name));

  const byYear = new Map<number, Published[]>();
  for (const i of published) {
    const year = Number(i.date.slice(0, 4));
    const list = byYear.get(year);
    if (list) list.push(i);
    else byYear.set(year, [i]);
  }
  const years: SiteIndex["years"] = [];
  for (const [year, incidents] of [...byYear].sort(([a], [b]) => a - b)) {
    const file = `years/${year}.geojson`;
    const text = compact(collection(incidents.map((i) => point(i, incidentProps(i)))));
    writeFileSync(join(opts.outDir, file), text);
    // Gzipped, as Pages serves it (T5.3).
    const gzip = gzipSync(text).length;
    if (gzip > maxYearBytes) warnings.push(`${file} is ${formatBytes(gzip)} gzipped, over the ${formatBytes(maxYearBytes)} a year file should stay under (see T5.3)`);
    years.push({ year, count: incidents.length, file });
  }

  // DOE's reports (T5.4), when the import has run: their own files, loaded only when a reader turns their layer on.
  let official: SiteIndex["official"];
  if (existsSync(join(opts.dataDir, "official", "oe417"))) {
    const built = buildOfficialData({ dataDir: opts.dataDir, referenceDir, outDir: opts.outDir, incidents: files.map((f) => f.incident) });
    warnings.push(...built.warnings);
    official = { file: OFFICIAL_FILE, events: built.events, linked: built.linked };
  } else rmSync(join(opts.outDir, "official"), { recursive: true, force: true });

  const lastRun = lastIntakeRun(opts.dataDir);
  const index: SiteIndex = { asOf, total: published.length, years, ...(lastRun ? { lastIntakeRun: lastRun } : {}), ...(official ? { official } : {}) };
  writeFileSync(join(opts.outDir, "index.json"), pretty(index));
  writeFileSync(join(opts.outDir, "stats.json"), pretty(buildStats(published, ref, asOf)));
  writeFileSync(join(opts.outDir, "retracted.json"), pretty(retractedIncidents(files)));
  writeFileSync(join(opts.outDir, "outages.csv"), incidentsCsv(published));
  writeFileSync(join(opts.outDir, "outages.geojson"), compact(collection(published.map((i) => point(i, i)))));
  // Against the scale-up trigger: it warns, and never fails the build (T5.3).
  const scale = measureMapData(opts.outDir);
  warnings.push(...scaleWarnings(scale));
  return { total: published.length, years: years.length, warnings, scale };
}

if (isMainModule(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const flag = (name: string) => {
    const k = process.argv.indexOf(name);
    if (k < 0) return undefined;
    const value = process.argv[k + 1];
    if (!value || value.startsWith("--")) throw new Error(`${name} needs a folder`);
    return resolve(value);
  };
  const dataDir = flag("--data-dir") ?? join(root, "data");
  const outDir = flag("--out-dir") ?? join(root, "packages/site/public/data");
  // SOURCE_DATE_EPOCH (seconds) pins asOf, for reproducible builds.
  const epoch = process.env.SOURCE_DATE_EPOCH;
  const summary = await buildSiteData({
    dataDir,
    outDir,
    now: epoch ? new Date(Number(epoch) * 1000) : new Date(),
    ...(flag("--reference-dir") ? { referenceDir: flag("--reference-dir") as string } : {}),
  });
  console.log(`${summary.total} published incidents in ${summary.years} year files, written to ${outDir}`);
  console.log(scaleLine(summary.scale));
  for (const warning of summary.warnings) console.warn(`warning: ${warning}`);
}
