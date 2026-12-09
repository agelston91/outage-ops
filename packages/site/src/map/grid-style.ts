// The power-grid layer's look (docs/PLAN.md T5.5). Pure: no MapLibre at run time, so it can be unit-tested, and the
// page's build-time code can write the credit into the key.
import type { LayerSpecification } from "maplibre-gl";
import { formatDate } from "../lib/format.ts";
import { escapeHtml } from "./escape.ts";
import { LAYERS, OFFICIAL_LAYER_IDS, OFFICIAL_SOURCE, SOURCE_ID } from "./layers.ts";

export const GRID_SOURCE = "grid";
/** tippecanoe's layer name (-l power). */
export const GRID_SOURCE_LAYER = "power";
export const GRID_SQUARE_ICON = "oo-grid-square";
export const GRID_LAYER_IDS = { lines: "grid-lines", cables: "grid-cables", sites: "grid-sites" } as const;

/**
 * Greys by voltage class. None is a cause colour (three causes are greys: #000000, #666666 and #999999), and each has
 * at least 3:1 contrast against Positron's land and water (grid-style.test.ts).
 */
export const GRID_COLOURS = { high: "#3b3b3b", mid: "#4d4d4d", low: "#5e5e5e", site: "#3b3b3b", siteEdge: "#ffffff" } as const;
/** OpenFreeMap Positron's background (land) and water fills, which the greys are checked against. */
export const POSITRON = { land: "#f2f3f0", water: "#c2c8ca" } as const;

const kv = ["coalesce", ["get", "kv"], 0] as const;
/** The voltage class of a line: under 50 kV, 50 to 200, and 200 and up. */
const byClass = <T>(low: T, mid: T, high: T) => ["step", kv, low, 50, mid, 200, high];

/** Lines (minor lines too) and dashed cables, wider by voltage class, then substations and plants as small squares. */
export function gridLayers(): LayerSpecification[] {
  const colour = byClass(GRID_COLOURS.low, GRID_COLOURS.mid, GRID_COLOURS.high);
  const width = ["interpolate", ["linear"], ["zoom"], 3, byClass(0.4, 0.6, 1), 8, byClass(0.8, 1.2, 1.8), 13, byClass(1.2, 2, 3)];
  const base = { source: GRID_SOURCE, "source-layer": GRID_SOURCE_LAYER } as const;
  return [
    {
      id: GRID_LAYER_IDS.lines,
      type: "line",
      ...base,
      filter: ["in", ["get", "kind"], ["literal", ["line", "minor_line"]]],
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": colour, "line-width": width },
    },
    {
      id: GRID_LAYER_IDS.cables,
      type: "line",
      ...base,
      filter: ["==", ["get", "kind"], "cable"],
      paint: { "line-color": colour, "line-width": width, "line-dasharray": ["literal", [2, 1.5]] },
    },
    {
      id: GRID_LAYER_IDS.sites,
      type: "symbol",
      ...base,
      filter: ["in", ["get", "kind"], ["literal", ["substation", "plant"]]],
      layout: {
        "icon-image": GRID_SQUARE_ICON,
        "icon-size": ["interpolate", ["linear"], ["zoom"], 6, 0.7, 13, 1.2],
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
    },
  ] as LayerSpecification[];
}

/**
 * The layer the grid's layers go below: the basemap's first symbol layer (its labels), so the grid draws over roads,
 * railways and boundaries and under every label; in a basemap without labels, the lowest data layer, the incident
 * clusters (T5.4's badges go above the grid too). Symbol layers of our own sources never count as the basemap's.
 */
export function gridBeforeLayer(layers: readonly { id: string; type: string; source?: unknown }[]): string | undefined {
  const ours = new Set<unknown>([SOURCE_ID, GRID_SOURCE, OFFICIAL_SOURCE]);
  const label = layers.find((l) => l.type === "symbol" && !ours.has(l.source));
  if (label) return label.id;
  // Below DOE's badges when they are on the map already, so they draw above the grid whichever came first.
  return layers.find((l) => l.id === OFFICIAL_LAYER_IDS.badges)?.id ?? layers.find((l) => l.id === LAYERS.clusters)?.id;
}

/** The ODbL credit the attribution and the key show while the layer is on, with the grid's date. Markup is escaped. */
export function gridAttribution(asOf: string): string {
  let date: string;
  try {
    date = /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? formatDate(asOf) : asOf;
  } catch {
    date = asOf;
  }
  return `<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a> (ODbL), power grid as of ${escapeHtml(date)}`;
}

/** The WCAG relative luminance of a #rrggbb colour. */
export function luminance(hex: string): number {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) throw new Error(`Not a #rrggbb colour: ${hex}`);
  const [r, g, b] = m.slice(1).map((h) => {
    const c = parseInt(h, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** WCAG contrast ratio between two #rrggbb colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}
