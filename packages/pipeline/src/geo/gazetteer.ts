import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Reference } from "@oo/schema";
import { normalizeName, normalizeRegionName } from "./names.ts";

export type GazPlace = {
  id: number;
  name: string;
  lat: number;
  lon: number;
  country: string;
  admin1: string;
  population: number;
  feature: string;
  /** The IANA time zone GeoNames gives the place ("America/Chicago"), or "" when it gives none. */
  timeZone: string;
};

/** Built by loadGazetteer; callers pass it to geocode() and don't look inside. */
export type Gazetteer = {
  primary: Map<string, GazPlace[]>;
  alternate: Map<string, GazPlace[]>;
  admin1ByName: Map<string, string>;
  admin1Names: Map<string, string>;
  topByRegion: Map<string, GazPlace>;
  capitals: Map<string, GazPlace>;
  countries: Set<string>;
  regions: Reference["regions"];
};

/** Most populous first; ties broken by GeoNames id so results never depend on file order. */
export const byPopulation = (a: GazPlace, b: GazPlace) => b.population - a.population || a.id - b.id;

const push = (map: Map<string, GazPlace[]>, key: string, place: GazPlace) => {
  const list = map.get(key);
  if (list) list.push(place);
  else map.set(key, [place]);
};
const keepTop = (map: Map<string, GazPlace>, key: string, place: GazPlace) => {
  const current = map.get(key);
  if (!current || byPopulation(place, current) < 0) map.set(key, place);
};

function* lines(text: string): Generator<string[]> {
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    const line = text.slice(start, end).replace(/\r$/, "");
    start = end + 1;
    if (line && !line.startsWith("#")) yield line.split("\t");
  }
}

/** Loads cities500.txt, admin1CodesASCII.txt and countryInfo.txt from a GeoNames directory. */
export function loadGazetteer(dir: string, regions: Reference["regions"]): Gazetteer {
  const primary = new Map<string, GazPlace[]>();
  const alternate = new Map<string, GazPlace[]>();
  const topByRegion = new Map<string, GazPlace>();
  const topByCountry = new Map<string, GazPlace>();
  const pplc = new Map<string, GazPlace>();
  // A few hundred zones shared by every place: one string each.
  const zones = new Map<string, string>();
  const zone = (z: string) => {
    const kept = zones.get(z);
    if (kept !== undefined) return kept;
    zones.set(z, z);
    return z;
  };

  for (const f of lines(readFileSync(join(dir, "cities500.txt"), "utf8"))) {
    const lat = Number(f[4]);
    const lon = Number(f[5]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) continue;
    const place: GazPlace = {
      id: Number(f[0]),
      name: f[1] ?? "",
      lat,
      lon,
      country: f[8] ?? "",
      admin1: f[10] ?? "",
      population: Number(f[14]) || 0,
      feature: f[7] ?? "",
      timeZone: zone(f[17] ?? ""),
    };
    const keys = new Set([normalizeName(place.name), normalizeName(f[2] ?? "")].filter(Boolean));
    for (const key of keys) push(primary, key, place);
    for (const alt of (f[3] ?? "").split(",")) {
      const key = normalizeName(alt);
      if (key && !keys.has(key) && /^[a-z0-9 ]+$/.test(key)) {
        keys.add(key);
        push(alternate, key, place);
      }
    }
    keepTop(topByRegion, `${place.country}.${place.admin1}`, place);
    keepTop(topByCountry, place.country, place);
    if (place.feature === "PPLC") keepTop(pplc, place.country, place);
  }

  const admin1ByName = new Map<string, string>();
  const admin1Names = new Map<string, string>();
  for (const [code = "", name = "", ascii = ""] of lines(readFileSync(join(dir, "admin1CodesASCII.txt"), "utf8"))) {
    const [country, admin1 = ""] = code.split(".");
    admin1Names.set(code, name);
    for (const label of [name, ascii]) admin1ByName.set(`${country}|${normalizeRegionName(label)}`, admin1);
  }

  const countries = new Set<string>();
  const capitals = new Map<string, GazPlace>();
  for (const f of lines(readFileSync(join(dir, "countryInfo.txt"), "utf8"))) {
    const iso = f[0] ?? "";
    countries.add(iso);
    const byName = (primary.get(normalizeName(f[5] ?? "")) ?? []).filter((p) => p.country === iso).sort(byPopulation)[0];
    const capital = pplc.get(iso) ?? byName ?? topByCountry.get(iso);
    if (capital) capitals.set(iso, capital);
  }

  return { primary, alternate, admin1ByName, admin1Names, topByRegion, capitals, countries, regions };
}
