// What the home page hands its script. No MapLibre import here: the page's build-time code reads it.
import type { Cause } from "../lib/causes.ts";
import type { Labels } from "./popup.ts";

/** OpenFreeMap's Positron style; PUBLIC_MAP_STYLE replaces it. Only open-licensed map layers. */
export const DEFAULT_STYLE = "https://tiles.openfreemap.org/styles/positron";

/** The power-grid layer the build has (src/lib/grid.ts reads it from public/grid/; T5.5). */
export type GridInfo = {
  /** The PMTiles file's path on the site (with the base path): grid/power-<YYYY-MM-DD>.pmtiles.gz as deployed. */
  url: string;
  /** The oldest extract's date (YYYY-MM-DD), a lagging region's aside. */
  asOf: string;
  /** Regions taken at an older day than the rest (Geofabrik made no newer file for them), with their dates. */
  lagging?: { name: string; asOf: string }[];
  /** The release the file came from: grid-<YYYY-MM-DD>. */
  tag: string;
  /** The extracts' source in config/grid.json (Geofabrik). */
  source: string;
};

export type MapConfig = {
  styleUrl: string;
  /** Years with published incidents, oldest first (index.json). */
  years: number[];
  labels: Labels;
  /** Absent when the build has no power grid: then there is no toggle. */
  grid?: GridInfo;
  /** DOE's reports (T5.4): the file the layer loads the first time it is turned on; absent, no toggle. */
  official?: { url: string };
};

export type ExplorerConfig = MapConfig & {
  /** Which cause each agent belongs to, so the animal picker narrows only the animals. */
  agentCause: Record<string, Cause>;
  /** CS1's "Other animals": every animal agent except squirrel. */
  otherAnimals: string[];
};
