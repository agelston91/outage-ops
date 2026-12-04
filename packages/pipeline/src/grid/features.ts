// The power-grid layer's features (docs/PLAN.md T5.5): which OpenStreetMap objects come through, and with what.
// Tiles carry only a kind and a voltage: no names, operators, refs or ids, and no towers, poles or generators. The grid
// is ODbL 1.0 and stays a database of its own, apart from the outages (CC BY-NC-SA 4.0): nothing here is ever written
// to an incident or a queue file.
import { createReadStream, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const GRID_KINDS = ["line", "minor_line", "cable", "substation", "plant"] as const;
export type GridKind = (typeof GRID_KINDS)[number];

/** The only hosts extracts may come from: OpenStreetMap data and nothing else (no utility, HIFLD, EIA or FERC file). */
export const OSM_HOSTS = ["download.geofabrik.de", "download.openstreetmap.fr"] as const;

/** Throws unless `url` is an https link to an .osm.pbf extract on one of OSM_HOSTS. */
export function checkExtractUrl(url: string): void {
  let parsed: URL | undefined;
  try {
    parsed = new URL(url);
  } catch {
    parsed = undefined;
  }
  const ok =
    parsed !== undefined &&
    parsed.protocol === "https:" &&
    (OSM_HOSTS as readonly string[]).includes(parsed.hostname) &&
    parsed.port === "" &&
    parsed.username === "" &&
    parsed.password === "" &&
    parsed.search === "" &&
    parsed.hash === "" &&
    parsed.pathname.endsWith(".osm.pbf");
  if (!ok) throw new Error(`only OpenStreetMap extracts (https, ${OSM_HOSTS.join(" or ")}, .osm.pbf): ${url}`);
}

const extractUrl = z.string().superRefine((url, ctx) => {
  try {
    checkExtractUrl(url);
  } catch (error) {
    ctx.addIssue({ code: "custom", message: (error as Error).message });
  }
});

export const GridConfigSchema = z.strictObject({
  /** Tried in order: every region comes from the first source whose downloads all pass. */
  sources: z
    .array(
      z.strictObject({
        name: z.string().min(1),
        regions: z.array(z.strictObject({ id: z.string().regex(/^[a-z0-9-]+$/), url: extractUrl })).min(1),
      }),
    )
    .min(1),
  maxzoom: z.number().int().min(6).max(15),
  /** The minzoom of minor lines, and of lines and cables under 10 kV or with no voltage. */
  lowMinzoom: z.number().int().min(0).max(15),
  kinds: z.array(z.enum(GRID_KINDS)).min(1),
  /** The PMTiles file's largest size: T5.3's 80% line less the site without the grid, rounded down to 10 MB. */
  maxBytes: z.number().int().positive(),
});
export type GridConfig = z.infer<typeof GridConfigSchema>;

export const GRID_CONFIG_PATH = fileURLToPath(new URL("../../../../config/grid.json", import.meta.url));

export function loadGridConfig(path = GRID_CONFIG_PATH): GridConfig {
  return GridConfigSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}

type Position = number[];
type Geometry =
  | { type: "Point"; coordinates: Position }
  | { type: "LineString"; coordinates: Position[] }
  | { type: "MultiLineString"; coordinates: Position[][] }
  | { type: "Polygon"; coordinates: Position[][] }
  | { type: "MultiPolygon"; coordinates: Position[][][] };

/** A GeoJSON feature as osmium exports it, with the object's tags as properties. */
export type OsmFeature = { type: "Feature"; geometry: Geometry; properties: Record<string, string> };

/** What the tiles get: the kind, the voltage when known, and the zoom it first shows at (tippecanoe reads it). */
export type GridFeature = {
  type: "Feature";
  geometry: Geometry;
  properties: { kind: GridKind; kv?: number };
  tippecanoe: { minzoom: number };
};

/** No power line carries more than 1,200 kV: a part over 1,200,000 V (1247000, a 12.47 kV line written wrong) is ignored. */
const MAX_VOLTS = 1_200_000;

/**
 * OSM's voltage in volts as kV, to one decimal; for a `;` list, the highest. Anything else (0, "115 kV", a negative
 * number, a part over 1,200,000 V) is ignored, and a voltage with no usable part is undefined.
 */
export function parseVoltage(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  let best: number | undefined;
  for (const part of raw.split(";")) {
    const text = part.trim();
    if (!/^\d+(\.\d+)?$/.test(text)) continue;
    const volts = Number(text);
    if (volts > 0 && volts <= MAX_VOLTS && (best === undefined || volts > best)) best = volts;
  }
  if (best === undefined) return undefined;
  const kv = Math.round(best / 100) / 10;
  return kv > 0 ? kv : undefined;
}

/**
 * The zoom a line or cable first shows at, by voltage. These steps follow Open Infrastructure Map's style
 * (https://github.com/openinframap/openinframap, BSD-3-Clause).
 */
function lineMinzoom(kv: number | undefined, lowMinzoom: number): number {
  if (kv === undefined || kv < 10) return lowMinzoom;
  if (kv >= 200) return 0;
  if (kv >= 100) return 4;
  if (kv >= 50) return 5;
  if (kv >= 25) return 6;
  return 9;
}

const LINE_KINDS = new Set<string>(["line", "minor_line", "cable"]);
const SITE_KINDS = new Set<string>(["substation", "plant"]);

/** The centre of the bounding box of every position in a geometry. */
function boxCentre(geometry: Geometry): Position | undefined {
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
  const visit = (value: unknown): void => {
    if (!Array.isArray(value)) return;
    if (typeof value[0] === "number" && typeof value[1] === "number") {
      const [x, y] = value as number[];
      minX = Math.min(minX, x!);
      maxX = Math.max(maxX, x!);
      minY = Math.min(minY, y!);
      maxY = Math.max(maxY, y!);
      return;
    }
    for (const item of value) visit(item);
  };
  visit(geometry.coordinates);
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return undefined;
  const round = (n: number) => Math.round(n * 1e7) / 1e7;
  return [round((minX + maxX) / 2), round((minY + maxY) / 2)];
}

/**
 * The tile feature for one exported OSM object, or undefined when it doesn't belong in the layer: a kind other
 * than the five (towers, poles, generators…), a kind left out of `cfg.kinds`, a busbar or bay, a line that isn't a
 * line or a substation or plant that isn't an area. An area becomes one point, the centre of its bounding box.
 */
export function toGridFeature(f: OsmFeature, cfg: Pick<GridConfig, "lowMinzoom" | "kinds">): GridFeature | undefined {
  const tags = f.properties ?? {};
  const kind = tags.power;
  if (kind === undefined || !(cfg.kinds as readonly string[]).includes(kind)) return undefined;
  const kv = parseVoltage(tags.voltage);
  const withKv = (k: GridKind) => (kv === undefined ? { kind: k } : { kind: k, kv });
  const type = f.geometry?.type;
  if (LINE_KINDS.has(kind)) {
    if (tags.line === "busbar" || tags.line === "bay") return undefined;
    if (type !== "LineString" && type !== "MultiLineString") return undefined;
    const minzoom = kind === "minor_line" ? cfg.lowMinzoom : lineMinzoom(kv, cfg.lowMinzoom);
    return { type: "Feature", geometry: f.geometry, properties: withKv(kind as GridKind), tippecanoe: { minzoom } };
  }
  if (SITE_KINDS.has(kind)) {
    if (type !== "Polygon" && type !== "MultiPolygon") return undefined;
    const centre = boxCentre(f.geometry);
    if (!centre) return undefined;
    const minzoom = kind === "plant" ? 6 : kv !== undefined && kv >= 200 ? 6 : 9;
    return { type: "Feature", geometry: { type: "Point", coordinates: centre }, properties: withKv(kind as GridKind), tippecanoe: { minzoom } };
  }
  return undefined;
}

/** Streams osmium's GeoJSON sequence, one feature a line; a leading record separator (RS, 0x1E) is stripped. */
export async function* readFeatures(file: string): AsyncIterable<OsmFeature> {
  const lines = createInterface({ input: createReadStream(file, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (const raw of lines) {
    const line = raw.startsWith("\u001e") ? raw.slice(1) : raw;
    if (line.trim() === "") continue;
    yield JSON.parse(line) as OsmFeature;
  }
}
