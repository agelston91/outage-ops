// Build time only: the power-grid layer the deploy saved in public/grid/ (docs/PLAN.md T5.5), if any.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { GridInfo } from "../map/config.ts";
import { formatDate } from "./format.ts";
import { href } from "./url.ts";

type Manifest = { file?: unknown; asOf?: unknown; bytes?: unknown; source?: unknown; lagging?: unknown };
const FILE = /^power-(\d{4}-\d{2}-\d{2})\.pmtiles$/;
/** A real day: 2026-02-30 is refused, so formatDate never meets an impossible date. */
const isDay = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/** A region's id (config/grid.json) as its name: yukon is Yukon, us-west US West, newfoundland-and-labrador Newfoundland and Labrador. */
export function regionName(id: string): string {
  return id
    .split("-")
    .map((w) => (w === "us" ? "US" : w === "and" ? w : `${w.charAt(0).toUpperCase()}${w.slice(1)}`))
    .join(" ");
}

/**
 * The manifest's lagging regions (the grid build's: a region Geofabrik made no file for on the others' day, taken at
 * its own newest), named; undefined when there are none; null when the list isn't in the build's form.
 */
function laggingOf(value: unknown): { name: string; asOf: string }[] | undefined | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) return null;
  const out: { name: string; asOf: string }[] = [];
  for (const v of value as { id?: unknown; asOf?: unknown }[]) {
    if (typeof v?.id !== "string" || !/^[a-z0-9-]{1,60}$/.test(v.id) || typeof v.asOf !== "string" || !isDay(v.asOf)) return null;
    out.push({ name: regionName(v.id), asOf: v.asOf });
  }
  return out;
}

/** The Data page's words after the grid's date: the lagging regions' own dates, or nothing. */
export function laggingNote(grid: GridInfo): string {
  const lagging = grid.lagging ?? [];
  if (lagging.length === 0) return "";
  const each = lagging.map((l) => `${l.name}${l.name.endsWith("s") ? "'" : "'s"} as of ${formatDate(l.asOf)}`);
  const list = each.length === 1 ? each[0] : `${each.slice(0, -1).join(", ")}, and ${each.at(-1)}`;
  return ` (${list}, Geofabrik's newest ${lagging.length === 1 ? "file for it" : "files for them"})`;
}

const size = (path: string) => {
  try {
    return statSync(path).size;
  } catch {
    return undefined;
  }
};

/**
 * The grid in `publicDir`/grid/: its manifest.json and the PMTiles file it names, in one of two forms. `<file>.gz` is how
 * the deploy saves it, because Pages gzips .pmtiles responses and applies a range to the gzipped bytes but sends .gz
 * files untouched; `<file>` is how local builds and the e2e fixture have it, because astro's preview and dev servers send
 * every .gz file as gzip-encoded. Undefined when the manifest or the file is missing, or the file's size isn't the
 * manifest's: then the site has no toggle.
 */
export function readGridInfo(publicDir: string, base?: string): GridInfo | undefined {
  const dir = join(publicDir, "grid");
  let manifest: Manifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as Manifest;
  } catch {
    return undefined;
  }
  const { file, asOf, bytes, source } = manifest;
  const lagging = laggingOf(manifest.lagging);
  if (lagging === null) return undefined;
  if (typeof file !== "string" || typeof asOf !== "string" || typeof bytes !== "number" || typeof source !== "string") return undefined;
  const date = FILE.exec(file)?.[1];
  if (!date || !isDay(date) || !isDay(asOf)) return undefined;
  const name = [`${file}.gz`, file].find((n) => size(join(dir, n)) === bytes);
  if (!name) return undefined;
  return { url: href(`grid/${name}`, base), asOf, tag: `grid-${date}`, source, ...(lagging ? { lagging } : {}) };
}
