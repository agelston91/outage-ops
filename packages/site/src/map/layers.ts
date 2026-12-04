// The incident source and its layers: cluster bubbles with counts, dots coloured by cause, acorns for squirrels,
// and hollow dots where only the region or country is known.
import type { ExpressionSpecification, GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import { CAUSES, CAUSE_COLOURS } from "../lib/causes.ts";
import type { IncidentCollection } from "./data.ts";

export const SOURCE_ID = "incidents";
export const LAYERS = {
  clusters: "incident-clusters",
  clusterCounts: "incident-cluster-counts",
  points: "incident-points",
  acorns: "incident-acorns",
} as const;
/** Layers whose features are single incidents. */
export const INCIDENT_LAYERS = [LAYERS.points, LAYERS.acorns];
/** T5.4's DOE badges: below the news dots, above T5.5's grid. */
export const OFFICIAL_SOURCE = "oe417-badges";
export const OFFICIAL_LAYER_IDS = { badges: "oe417-badges" } as const;
export const ACORN_ICON = "oo-acorn";
/**
 * Clusters hold together up to the map's last zoom, so incidents that share a town's coordinates never stack
 * into one dot: a cluster that can't split any further opens as a list instead.
 */
export const MAX_ZOOM = 16;

const INK = "#17231b";
const FRAME = "#33493b";

// ["match", ["get", "cause"], "animal", "#D55E00", …, fallback]. MapLibre's tuple type can't follow the spread.
const causeColour = ["match", ["get", "cause"], ...CAUSES.flatMap((c) => [c, CAUSE_COLOURS[c]]), "#999999"] as unknown as ExpressionSpecification;
const approximate: ExpressionSpecification = ["in", ["get", "precision"], ["literal", ["region", "country"]]];
const isCluster: ExpressionSpecification = ["has", "point_count"];
/** Squirrels get the acorn, unless the dot has to be hollow. */
const isAcorn: ExpressionSpecification = ["all", ["==", ["get", "agent"], "squirrel"], ["!", approximate]];

export function addIncidentLayers(map: MapLibreMap, data: IncidentCollection, opts: { font?: string[] } = {}): void {
  map.addSource(SOURCE_ID, { type: "geojson", data, cluster: true, clusterRadius: 40, clusterMaxZoom: MAX_ZOOM });
  map.addLayer({
    id: LAYERS.clusters,
    type: "circle",
    source: SOURCE_ID,
    filter: isCluster,
    paint: {
      "circle-color": FRAME,
      "circle-opacity": 0.9,
      "circle-radius": ["step", ["get", "point_count"], 13, 10, 16, 100, 21, 1000, 27],
      "circle-stroke-width": 2,
      "circle-stroke-color": "#ffffff",
    },
  });
  map.addLayer({
    id: LAYERS.clusterCounts,
    type: "symbol",
    source: SOURCE_ID,
    filter: isCluster,
    layout: {
      "text-field": ["get", "point_count_abbreviated"],
      "text-font": opts.font ?? ["Noto Sans Bold"],
      "text-size": 12,
      "text-allow-overlap": true,
      "text-ignore-placement": true,
    },
    paint: { "text-color": "#ffffff" },
  });
  map.addLayer({
    id: LAYERS.points,
    type: "circle",
    source: SOURCE_ID,
    filter: ["all", ["!", isCluster], ["!", isAcorn]],
    paint: {
      "circle-radius": 6,
      "circle-color": ["case", approximate, "rgba(255, 255, 255, 0.85)", causeColour],
      "circle-stroke-color": ["case", approximate, causeColour, INK],
      "circle-stroke-width": ["case", approximate, 2.5, 1.25],
    },
  });
  map.addLayer({
    id: LAYERS.acorns,
    type: "symbol",
    source: SOURCE_ID,
    filter: ["all", ["!", isCluster], isAcorn],
    layout: { "icon-image": ACORN_ICON, "icon-allow-overlap": true, "icon-ignore-placement": true },
  });
}

/** Replaces the points on the map, so cluster counts follow (filters, T2.4). */
export function setIncidents(map: MapLibreMap, data: IncidentCollection): Promise<void> {
  return (map.getSource(SOURCE_ID) as GeoJSONSource).setData(data);
}

/**
 * A label font the style already uses (a bold one if it has one), so the cluster counts render with a style
 * other than Positron: the glyph server only has the fonts its styles name.
 */
export function styleFont(map: MapLibreMap): string[] | undefined {
  const fonts: string[][] = [];
  for (const layer of map.getStyle().layers ?? []) {
    const font = layer.type === "symbol" ? layer.layout?.["text-font"] : undefined;
    if (Array.isArray(font) && font.length > 0 && font.every((f) => typeof f === "string")) fonts.push(font as string[]);
  }
  return fonts.find((font) => font.some((f) => /bold/i.test(f))) ?? fonts[0];
}

/** Draws an SVG icon at twice its size and adds it to the map, so it stays sharp on high-density screens. */
export async function addSvgIcon(map: MapLibreMap, id: string, url: string, size: number): Promise<void> {
  const img = new Image(size, size);
  img.src = url;
  await img.decode();
  const ratio = 2;
  const canvas = document.createElement("canvas");
  canvas.width = size * ratio;
  canvas.height = size * ratio;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("No 2D canvas to draw map icons");
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  if (!map.hasImage(id)) map.addImage(id, ctx.getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: ratio });
}
