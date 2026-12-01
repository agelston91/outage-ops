// What the page hands the map script (MapView.astro). No MapLibre import here: the page's build-time code reads it.
import type { Labels } from "./popup.ts";

/** OpenFreeMap's Positron style; PUBLIC_MAP_STYLE replaces it. Only open-licensed map layers. */
export const DEFAULT_STYLE = "https://tiles.openfreemap.org/styles/positron";

export type MapConfig = {
  styleUrl: string;
  /** Years with published incidents, oldest first (index.json). */
  years: number[];
  labels: Labels;
};
