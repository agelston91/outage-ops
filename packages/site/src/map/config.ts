// What the home page hands its script. No MapLibre import here: the page's build-time code reads it.
import type { Cause } from "../lib/causes.ts";
import type { Labels } from "./popup.ts";

/** OpenFreeMap's Positron style; PUBLIC_MAP_STYLE replaces it. Only open-licensed map layers. */
export const DEFAULT_STYLE = "https://tiles.openfreemap.org/styles/positron";

export type MapConfig = {
  styleUrl: string;
  /** Years with published incidents, oldest first (index.json). */
  years: number[];
  labels: Labels;
};

export type ExplorerConfig = MapConfig & {
  /** Which cause each agent belongs to, so the animal picker narrows only the animals. */
  agentCause: Record<string, Cause>;
  /** CS1's "Other animals": every animal agent except squirrel. */
  otherAnimals: string[];
};
