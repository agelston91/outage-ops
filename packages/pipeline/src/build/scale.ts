// node packages/pipeline/src/build/scale.ts --dist <dir> [--build-seconds <n>]
// The size of the map data and of the site, against the scale-up trigger and GitHub Pages' limits (docs/PLAN.md T5.3,
// docs/runbook.md "Deploy"). `npm run build:data` prints scaleLine and adds the warnings to its own. The command, the
// deploy's last step before the upload, prints the table, appends it to the job summary ($GITHUB_STEP_SUMMARY) and
// prints each warning, as a `::warning` workflow command inside GitHub Actions. Size never fails a test, a build or a
// deploy: the command exits 0 whatever the sizes, and 1 only when it can't read <dist>/data/index.json or a year file
// that index lists.
import { appendFileSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { isMainModule } from "../main.ts";
import type { SiteIndex } from "./types.ts";

export type ScaleLimits = {
  /** Published outages: with startGzip, the scale-up trigger. */
  readonly incidents: number;
  /** The year files loaded at start, gzipped: with incidents, the scale-up trigger. */
  readonly startGzip: number;
  /** Our own budget for `npm run build`; Pages sets no limit on the build. */
  readonly buildSeconds: number;
  /** Pages' limit on a site, 1 GB. */
  readonly distBytes: number;
  /** A measure warns from this share of its limit. */
  readonly warnAt: number;
};

export const SCALE_LIMITS = { incidents: 50_000, startGzip: 2 * 1024 * 1024, buildSeconds: 600, distBytes: 1_000_000_000, warnAt: 0.8 } as const;

/** The map data the home page loads when it opens. */
export type MapDataSize = {
  incidents: number;
  startFiles: number;
  startBytes: number;
  startGzip: number;
  /** The year file with the most bytes gzipped, as index.json names it (years/2017.geojson). */
  largestYear?: { file: string; gzip: number };
};
/** The built site. distBytes includes the grid. */
export type SiteSize = { distBytes: number; gridBytes: number; buildSeconds?: number };

/**
 * The year files the home page fetches when it opens, from the built index.json in `dataOutDir`, each gzipped with
 * node:zlib at its default level (Pages serves gzip, not brotli). Today that is every year in index.json: index.astro
 * passes them all to startExplorer, whose first step is loadYears. The page, its scripts and the basemap don't count.
 * A card that changes what loads at start changes this too. Throws when index.json or a year file it lists can't be read.
 */
export function measureMapData(dataOutDir: string): MapDataSize {
  const path = join(dataOutDir, "index.json");
  const index = JSON.parse(readFileSync(path, "utf8")) as Partial<SiteIndex>;
  if (typeof index.total !== "number" || !Array.isArray(index.years)) throw new Error(`${path} has no total or no years`);
  let startBytes = 0;
  let startGzip = 0;
  let largestYear: MapDataSize["largestYear"];
  for (const { file } of index.years) {
    const bytes = readFileSync(join(dataOutDir, file));
    const gzip = gzipSync(bytes).length;
    startBytes += bytes.length;
    startGzip += gzip;
    if (!largestYear || gzip > largestYear.gzip) largestYear = { file, gzip };
  }
  return { incidents: index.total, startFiles: index.years.length, startBytes, startGzip, ...(largestYear ? { largestYear } : {}) };
}

/** A file of the power-grid layer (T5.5). */
const GRID_FILE = /^power-\d{4}-\d{2}-\d{2}\.pmtiles\.gz$/;

/** The bytes of every file under `dist`, and of the grid files among them (power-<YYYY-MM-DD>.pmtiles.gz, T5.5). */
export function measureSite(dist: string): { distBytes: number; gridBytes: number } {
  let distBytes = 0;
  let gridBytes = 0;
  for (const entry of readdirSync(dist, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const { size } = statSync(join(entry.parentPath, entry.name));
    distBytes += size;
    if (GRID_FILE.test(entry.name)) gridBytes += size;
  }
  return { distBytes, gridBytes };
}

const integer = new Intl.NumberFormat("en-GB");
const count = (n: number) => integer.format(n);
const plural = (n: number, word: string) => `${count(n)} ${n === 1 ? word : `${word}s`}`;
const bytes = (n: number) => plural(n, "byte");
const seconds = (n: number) => `${count(n)} s`;
/**
 * `value` as a whole percent of `limit`, rounded, but never up to a line it hasn't reached: under `line` (a share of the
 * limit, such as warnAt) and under the limit itself it shows at most one less than that line's percent. So 478 of 600 s
 * reads 79%, not 80%, while it doesn't warn, and 99.6% of a limit reads 99% until it gets there.
 */
const share = (value: number, limit: number, line = 1) => {
  const ratio = value / limit;
  const under = (mark: number) => (ratio < mark ? Math.max(0, Math.round(100 * mark) - 1) : Infinity);
  return `${Math.min(Math.round((100 * value) / limit), under(line), under(1))}%`;
};
const yearOf = (file: string) => posix.basename(file, ".geojson");
const oneDecimal = (n: number) => n.toFixed(1).replace(/\.0$/, "");

/** 413 bytes, 156 KB, 1.6 MB, 2 MB: in units of 1,024 bytes, as the map data's sizes are given. */
export function formatBytes(n: number): string {
  if (n < 1024) return bytes(n);
  if (n < 1024 ** 2) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${oneDecimal(n / 1024 ** 2)} MB`;
  return `${oneDecimal(n / 1024 ** 3)} GB`;
}

const SEE = "(T5.3; docs/runbook.md, Deploy)";

/** One warning for each measure at or over `warnAt` of its limit. The site's measures are checked when `site` is given. */
export function scaleWarnings(map: MapDataSize, site?: SiteSize, limits: ScaleLimits = SCALE_LIMITS): string[] {
  const reached = (value: number, limit: number) => value / limit >= limits.warnAt;
  const warnings: string[] = [];
  if (reached(map.incidents, limits.incidents)) {
    warnings.push(`Outages on the map: ${count(map.incidents)}, ${share(map.incidents, limits.incidents, limits.warnAt)} of ${count(limits.incidents)}, the scale-up trigger ${SEE}`);
  }
  if (reached(map.startGzip, limits.startGzip)) {
    warnings.push(
      `Year files loaded at start: ${formatBytes(map.startGzip)} gzipped, ${share(map.startGzip, limits.startGzip, limits.warnAt)} of ${formatBytes(limits.startGzip)}, the scale-up trigger ${SEE}`,
    );
  }
  if (site?.buildSeconds !== undefined && reached(site.buildSeconds, limits.buildSeconds)) {
    warnings.push(
      `npm run build: ${seconds(site.buildSeconds)}, ${share(site.buildSeconds, limits.buildSeconds, limits.warnAt)} of ${seconds(limits.buildSeconds)}, our budget for it ${SEE}`,
    );
  }
  if (site && reached(site.distBytes, limits.distBytes)) {
    warnings.push(`The whole site: ${bytes(site.distBytes)}, ${share(site.distBytes, limits.distBytes, limits.warnAt)} of ${bytes(limits.distBytes)}, GitHub Pages' limit ${SEE}`);
  }
  return warnings;
}

/** "Map data: 2,573 outages (5% of 50,000); 36 year files loaded at start, 156 KB gzipped (8% of 2 MB); largest 2017, 33 KB" */
export function scaleLine(map: MapDataSize, limits: ScaleLimits = SCALE_LIMITS): string {
  const largest = map.largestYear ? `; largest ${yearOf(map.largestYear.file)}, ${formatBytes(map.largestYear.gzip)}` : "";
  return (
    `Map data: ${plural(map.incidents, "outage")} (${share(map.incidents, limits.incidents, limits.warnAt)} of ${count(limits.incidents)}); ` +
    `${plural(map.startFiles, "year file")} loaded at start, ${formatBytes(map.startGzip)} gzipped ` +
    `(${share(map.startGzip, limits.startGzip, limits.warnAt)} of ${formatBytes(limits.startGzip)})${largest}`
  );
}

/**
 * The table for the deploy's job summary: a row each for the outages, the year files loaded at start, the largest year
 * file, `npm run build`'s time, the site without the grid, the grid file with its budget (the site's 80% line less the
 * rest of the site: T5.5's file limit) and the whole site, each with its limit and share where it has one. The site's
 * rows are in bytes, as Pages' limit and T5.5's budget are.
 */
export function scaleMarkdown(map: MapDataSize, site: SiteSize, limits: ScaleLimits = SCALE_LIMITS): string {
  const rest = site.distBytes - site.gridBytes;
  const siteLine = Math.floor(limits.warnAt * limits.distBytes);
  const budget = Math.max(0, siteLine - rest);
  const build = site.buildSeconds;
  const rows: string[][] = [
    ["Outages on the map", count(map.incidents), count(limits.incidents), share(map.incidents, limits.incidents, limits.warnAt)],
    [
      `Year files loaded at start (${count(map.startFiles)}), gzipped`,
      `${formatBytes(map.startGzip)} (raw: ${formatBytes(map.startBytes)})`,
      formatBytes(limits.startGzip),
      share(map.startGzip, limits.startGzip, limits.warnAt),
    ],
    ["Largest year file, gzipped", map.largestYear ? `${yearOf(map.largestYear.file)}: ${formatBytes(map.largestYear.gzip)}` : "none", "", ""],
    ["`npm run build`", build === undefined ? "not timed" : seconds(build), seconds(limits.buildSeconds), build === undefined ? "" : share(build, limits.buildSeconds, limits.warnAt)],
    ["Site without the grid", bytes(rest), "", ""],
    [`Grid file (budget: ${bytes(siteLine)} less the rest of the site)`, bytes(site.gridBytes), bytes(budget), budget > 0 ? share(site.gridBytes, budget) : ""],
    ["Whole site", bytes(site.distBytes), `${bytes(limits.distBytes)} (Pages)`, share(site.distBytes, limits.distBytes, limits.warnAt)],
  ];
  return [
    "### Size of the map data and the site",
    "",
    "| Measure | Now | Limit | Share |",
    "| --- | ---: | ---: | ---: |",
    ...rows.map((cells) => `| ${cells.join(" | ")} |`),
    "",
    "The outages, the year files loaded at start, `npm run build` and the whole site each warn from " +
      `${share(limits.warnAt, 1)} of their limit, ` +
      "and a warning does nothing else. The grid has no warning of its own: its budget is the room left under the whole site's " +
      `${share(limits.warnAt, 1)} line, so it reaches its budget just as the whole site warns. ` +
      "The outages and the year files loaded at start are the scale-up trigger; `npm run build`'s limit is our own budget; the whole site's is " +
      "GitHub Pages' 1 GB. A share is rounded to a whole percent, but never up to a line it hasn't reached: the warning line, " +
      "or its limit. KB and MB are 1,024 and 1,048,576 bytes. At the first warning, see docs/runbook.md, Deploy (T5.3).",
  ].join("\n");
}

/** A workflow command's message, escaped as GitHub's runner requires: %, CR and LF. */
const commandData = (text: string) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");

const USAGE = "usage: node packages/pipeline/src/build/scale.ts --dist <dir> [--build-seconds <n>]";

/** --dist <dir> [--build-seconds <whole seconds>]; throws on anything else. */
function parseScaleArgs(argv: string[]): { dist: string; buildSeconds?: number } {
  let dist: string | undefined;
  let buildSeconds: number | undefined;
  for (let i = 0; i < argv.length; i += 2) {
    const [arg, value] = [argv[i], argv[i + 1]];
    if (arg !== "--dist" && arg !== "--build-seconds") throw new Error(`unknown argument "${arg}"`);
    if (value === undefined || value === "" || value.startsWith("--")) throw new Error(`${arg} needs a value`);
    if (arg === "--dist") dist = resolve(value);
    else if (/^\d+$/.test(value)) buildSeconds = Number(value);
    else throw new Error(`--build-seconds needs a whole number of seconds, not "${value}"`);
  }
  if (dist === undefined) throw new Error("--dist is required");
  return { dist, ...(buildSeconds !== undefined ? { buildSeconds } : {}) };
}

if (isMainModule(import.meta.url)) {
  let args: { dist: string; buildSeconds?: number };
  try {
    args = parseScaleArgs(process.argv.slice(2));
  } catch (error) {
    console.error(`${(error as Error).message}\n${USAGE}`);
    process.exit(2);
  }
  let map: MapDataSize;
  try {
    map = measureMapData(join(args.dist, "data"));
  } catch (error) {
    console.error(`Can't read the map data: ${(error as Error).message}`);
    process.exit(1);
  }
  const site: SiteSize = { ...measureSite(args.dist), ...(args.buildSeconds !== undefined ? { buildSeconds: args.buildSeconds } : {}) };
  const table = scaleMarkdown(map, site);
  console.log(table);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, `${table}\n`);
  for (const warning of scaleWarnings(map, site)) {
    if (process.env.GITHUB_ACTIONS) console.log(`::warning title=Size::${commandData(warning)}`);
    else console.warn(`warning: ${warning}`);
  }
}
