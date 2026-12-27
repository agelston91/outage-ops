// Build time only (page frontmatter): the files from npm run build:data, read once per build.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readIncidents } from "@oo/pipeline/build/site-data";
import type { OfficialData } from "@oo/pipeline/build/official";
import type { IncidentProps, PointCollection, SiteIndex, SiteStats } from "@oo/pipeline/build/types";
import type { Incident } from "@oo/schema";
import type { Cause } from "./causes.ts";
import { blueskyAccount } from "./posting.ts";
import type { BlueskyAccount } from "./posting.ts";

/** Absolute folders from site.config.mjs, put in by astro.config.mjs (vite.define). */
declare const __OO_PATHS__: { dataDir: string; referenceDir: string; publicDir: string; outDir: string; postingConfig: string };
export const paths = __OO_PATHS__;
const cache = new Map<string, unknown>();

function readBuilt<T>(name: string): T {
  const file = join(paths.publicDir, "data", name);
  // The dev server keeps modules loaded, so read again there: npm run build:data may have rewritten the file.
  if (import.meta.env.DEV) cache.delete(file);
  if (!cache.has(file)) {
    if (!existsSync(file)) throw new Error(`${file} is missing: run npm run build:data first (npm run build does both)`);
    cache.set(file, JSON.parse(readFileSync(file, "utf8")));
  }
  return cache.get(file) as T;
}

export const siteIndex = () => readBuilt<SiteIndex>("index.json");
export const siteStats = () => readBuilt<SiteStats>("stats.json");
/** DOE's reports (T5.4), when the build has them. */
export const officialData = (): OfficialData | undefined => {
  const official = siteIndex().official;
  return official ? readBuilt<OfficialData>(official.file) : undefined;
};

export type ReferenceLabels = {
  agents: Record<string, string>;
  targets: Record<string, string>;
  countries: Record<string, string>;
  /** Which cause each agent belongs to. */
  agentCause: Record<string, Cause>;
};
type Def = { label?: string; name?: string; cause?: Cause };
let labels: ReferenceLabels | undefined;

/** Display names from data/reference: agents.squirrel = "Squirrel", countries.US = "United States". */
export function referenceLabels(): ReferenceLabels {
  if (!labels || import.meta.env.DEV) {
    const read = (name: string) => JSON.parse(readFileSync(join(paths.referenceDir, `${name}.json`), "utf8")) as Record<string, Def>;
    const pick = (defs: Record<string, Def>) =>
      Object.fromEntries(Object.entries(defs).map(([key, def]) => [key, def.label ?? def.name ?? key]));
    const agents = read("agents");
    labels = {
      agents: pick(agents),
      targets: pick(read("targets")),
      countries: pick(read("countries")),
      agentCause: Object.fromEntries(Object.entries(agents).map(([key, def]) => [key, def.cause as Cause])),
    };
  }
  return labels;
}

let incidents: Incident[] | undefined;

/** Every incident file (published, merged and retracted), checked like npm run validate, read once per build. */
export function allIncidents(): Incident[] {
  if (!incidents || import.meta.env.DEV) incidents = readIncidents(paths.dataDir, paths.referenceDir).map((f) => f.incident);
  return incidents;
}

let props: IncidentProps[] | undefined;

/** Every point in the year files, as the map gets them (for the first page of the list, written into the HTML). */
export function allIncidentProps(): IncidentProps[] {
  if (!props || import.meta.env.DEV) {
    props = siteIndex().years.flatMap(
      ({ file }) => readBuilt<PointCollection<IncidentProps>>(file).features.map((f) => f.properties),
    );
  }
  return [...props];
}

/** The site's Bluesky account from config/posting.json, once it has a handle (T5.1b). */
export function postingAccount(): BlueskyAccount | undefined {
  return existsSync(paths.postingConfig) ? blueskyAccount(JSON.parse(readFileSync(paths.postingConfig, "utf8"))) : undefined;
}
