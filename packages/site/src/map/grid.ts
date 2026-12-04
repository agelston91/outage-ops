// The power-grid layer in the browser (docs/PLAN.md T5.5). app.ts imports this module the first time a reader turns
// the layer on, so neither it, PMTiles' reader nor the tiles load before that.
import { addProtocol } from "maplibre-gl";
import type { Map as MapLibreMap } from "maplibre-gl";
import { Protocol } from "pmtiles";
import type { GridInfo } from "./config.ts";
import { GRID_COLOURS, GRID_LAYER_IDS, GRID_SOURCE, GRID_SQUARE_ICON, gridAttribution, gridLayers } from "./grid-style.ts";
import { LAYERS, SOURCE_ID } from "./layers.ts";

let registered = false;

/** A small grey square with a white edge, drawn at twice its size: substations and plants, never circles like outages. */
function squareIcon(): { width: number; height: number; data: Uint8Array } {
  const size = 14;
  const data = new Uint8Array(size * size * 4);
  const fill = [1, 3, 5].map((i) => parseInt(GRID_COLOURS.site.slice(i, i + 2), 16));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const edge = x < 2 || y < 2 || x >= size - 2 || y >= size - 2;
      const [r, g, b] = edge ? [255, 255, 255] : fill;
      data.set([r!, g!, b!, 255], (y * size + x) * 4);
    }
  }
  return { width: size, height: size, data };
}

/**
 * Where the grid goes: below the basemap's first symbol layer (its labels), or, in a basemap without labels, below
 * the lowest data layer, so the outage dots (and T5.4's badges) always draw over it.
 */
function beforeLayer(map: MapLibreMap): string | undefined {
  const layers = map.getStyle().layers ?? [];
  const ours = new Set<string>([SOURCE_ID, GRID_SOURCE]);
  const label = layers.find((l) => l.type === "symbol" && !("source" in l && typeof l.source === "string" && ours.has(l.source)));
  if (label) return label.id;
  return layers.find((l) => l.id === LAYERS.clusters)?.id;
}

/** Adds the grid's source and layers once, with its credit in the map's attribution. */
export async function addGrid(map: MapLibreMap, grid: GridInfo): Promise<void> {
  if (!registered) {
    addProtocol("pmtiles", new Protocol().tile);
    registered = true;
  }
  if (map.getSource(GRID_SOURCE)) return;
  const url = new URL(grid.url, document.baseURI).href;
  map.addSource(GRID_SOURCE, { type: "vector", url: `pmtiles://${url}`, attribution: gridAttribution(grid.asOf) });
  if (!map.hasImage(GRID_SQUARE_ICON)) map.addImage(GRID_SQUARE_ICON, squareIcon(), { pixelRatio: 2 });
  const before = beforeLayer(map);
  for (const layer of gridLayers()) map.addLayer(layer, before);
}

/**
 * Shows or hides the grid's layers. The attribution follows: it lists only sources with a visible layer, and when it
 * has nothing left to list (the offline test style) MapLibre hides it whole.
 */
export function setGridVisible(map: MapLibreMap, on: boolean): void {
  for (const id of Object.values(GRID_LAYER_IDS)) {
    if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
  }
}
