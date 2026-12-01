// Build time only (page frontmatter): the files from npm run build:data, read once per build.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SiteIndex, SiteStats } from "@oo/pipeline/build/types";

/** Absolute folders from site.config.mjs, put in by astro.config.mjs (vite.define). */
declare const __OO_PATHS__: { dataDir: string; referenceDir: string; publicDir: string; outDir: string };
export const paths = __OO_PATHS__;
const cache = new Map<string, unknown>();

function readBuilt<T>(name: string): T {
  const file = join(paths.publicDir, "data", name);
  if (!cache.has(file)) {
    if (!existsSync(file)) throw new Error(`${file} is missing: run npm run build:data first (npm run build does both)`);
    cache.set(file, JSON.parse(readFileSync(file, "utf8")));
  }
  return cache.get(file) as T;
}

export const siteIndex = () => readBuilt<SiteIndex>("index.json");
export const siteStats = () => readBuilt<SiteStats>("stats.json");

export type ReferenceLabels = {
  agents: Record<string, string>;
  targets: Record<string, string>;
  countries: Record<string, string>;
};
let labels: ReferenceLabels | undefined;

/** Display names from data/reference: agents.squirrel = "Squirrel", countries.US = "United States". */
export function referenceLabels(): ReferenceLabels {
  if (!labels) {
    const read = (name: string) =>
      JSON.parse(readFileSync(join(paths.referenceDir, `${name}.json`), "utf8")) as Record<string, { label?: string; name?: string }>;
    const pick = (defs: Record<string, { label?: string; name?: string }>) =>
      Object.fromEntries(Object.entries(defs).map(([key, def]) => [key, def.label ?? def.name ?? key]));
    labels = { agents: pick(read("agents")), targets: pick(read("targets")), countries: pick(read("countries")) };
  }
  return labels;
}
