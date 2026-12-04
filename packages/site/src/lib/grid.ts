// Build time only: the power-grid layer the deploy saved in public/grid/ (docs/PLAN.md T5.5), if any.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { GridInfo } from "../map/config.ts";
import { href } from "./url.ts";

type Manifest = { file?: unknown; asOf?: unknown; bytes?: unknown; source?: unknown };
const FILE = /^power-(\d{4}-\d{2}-\d{2})\.pmtiles$/;
/** A real day: 2026-02-30 is refused, so formatDate never meets an impossible date. */
const isDay = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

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
  if (typeof file !== "string" || typeof asOf !== "string" || typeof bytes !== "number" || typeof source !== "string") return undefined;
  const date = FILE.exec(file)?.[1];
  if (!date || !isDay(date) || !isDay(asOf)) return undefined;
  const name = [`${file}.gz`, file].find((n) => size(join(dir, n)) === bytes);
  if (!name) return undefined;
  return { url: href(`grid/${name}`, base), asOf, tag: `grid-${date}`, source };
}
