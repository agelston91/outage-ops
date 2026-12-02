import { existsSync, readFileSync } from "node:fs";
import { PRECISIONS } from "@oo/schema";
import type { Candidate, Confidence, Geo, Precision } from "@oo/schema";
import { parseCsv } from "../cs1/parse.ts";
import { byPopulation } from "./gazetteer.ts";
import type { GazPlace, Gazetteer } from "./gazetteer.ts";
import { normalizeName, normalizeRegionName } from "./names.ts";

export type PlaceQuery = { city?: string; region?: string; country: string };
/** `timeZone` is the IANA zone of the place the point was taken from, when GeoNames gives one. */
export type GeoResult = { geo?: Geo; confidence: Confidence; candidates: Candidate[]; reason: string; timeZone?: string };
/** One row of data/overrides/geocode.csv. */
export type Override = {
  city: string;
  region: string;
  country: string;
  lat: number;
  lon: number;
  precision: Precision;
  note?: string;
};

export const OVERRIDES_HEADER = ["city", "region", "country", "lat", "lon", "precision", "note"] as const;

export function parseOverrides(text: string): Override[] {
  const [header, ...rows] = parseCsv(text);
  if (header?.map((h) => h.trim()).join(",") !== OVERRIDES_HEADER.join(",")) {
    throw new Error(`geocode overrides: the header must be ${OVERRIDES_HEADER.join(",")}`);
  }
  return rows.map((cells, i) => {
    const [city = "", region = "", country = "", lat = "", lon = "", precision = "", note = ""] = cells.map((c) => c.trim());
    const where = `geocode overrides line ${i + 2}`;
    const y = Number(lat);
    const x = Number(lon);
    if (!lat || !lon || !Number.isFinite(y) || !Number.isFinite(x) || Math.abs(y) > 90 || Math.abs(x) > 180) {
      throw new Error(`${where}: lat/lon "${lat},${lon}" is not a coordinate`);
    }
    if (y === 0 && x === 0) throw new Error(`${where}: 0,0 is not a place`);
    if (!(PRECISIONS as readonly string[]).includes(precision)) {
      throw new Error(`${where}: precision must be one of ${PRECISIONS.join(", ")}, got "${precision}"`);
    }
    if (!/^[A-Za-z]{2}$/.test(country)) throw new Error(`${where}: country must be a 2-letter code, got "${country}"`);
    return { city, region, country, lat: y, lon: x, precision: precision as Precision, ...(note ? { note } : {}) };
  });
}

export function loadOverrides(path: string): Override[] {
  return existsSync(path) ? parseOverrides(readFileSync(path, "utf8")) : [];
}

const keyOf = (city: string | undefined, region: string | undefined, country: string) =>
  `${normalizeName(city ?? "")}|${(region ?? "").trim().toUpperCase()}|${country.trim().toUpperCase()}`;
const overrideIndex = new WeakMap<Override[], Map<string, Override>>();
function findOverride(overrides: Override[], q: PlaceQuery): Override | undefined {
  let index = overrideIndex.get(overrides);
  if (!index) {
    index = new Map(overrides.map((o) => [keyOf(o.city, o.region, o.country), o]));
    overrideIndex.set(overrides, index);
  }
  return index.get(keyOf(q.city, q.region, q.country));
}

/** A region as a postal code (through regions.json) or as a GeoNames admin1 name; undefined if neither. */
export function resolveRegion(gz: Gazetteer, country: string, region: string | undefined): string | undefined {
  if (!region?.trim()) return undefined;
  const upper = region.trim().toUpperCase();
  const table = gz.regions[country];
  if (table) {
    const code = table.codes[upper] ?? (table.aliases?.[upper] ? table.codes[table.aliases[upper]] : undefined);
    if (code) return code;
  }
  return gz.admin1ByName.get(`${country}|${normalizeRegionName(region)}`);
}

const zoneOf = (p: GazPlace) => (p.timeZone ? { timeZone: p.timeZone } : {});
const geoOf = (p: GazPlace, precision: Precision): Geo => ({
  lat: p.lat,
  lon: p.lon,
  precision,
  source: "geonames",
  geonames_id: p.id,
});

function candidate(gz: Gazetteer, p: GazPlace): Candidate {
  const region = gz.admin1Names.get(`${p.country}.${p.admin1}`);
  return {
    name: p.name,
    ...(region ? { region } : {}),
    country: p.country,
    lat: p.lat,
    lon: p.lon,
    geonames_id: p.id,
    population: p.population,
  };
}

/** Places with this name in the country: names first, alternate names only if no name matches. */
function named(gz: Gazetteer, name: string, country: string): GazPlace[] {
  const key = normalizeName(name);
  const inCountry = (list: GazPlace[] | undefined) => (list ?? []).filter((p) => p.country === country);
  const found = inCountry(gz.primary.get(key));
  return (found.length > 0 ? found : inCountry(gz.alternate.get(key))).sort(byPopulation);
}

export function geocode(q: PlaceQuery, gz: Gazetteer, overrides: Override[]): GeoResult {
  const country = q.country.trim().toUpperCase();
  const city = q.city?.trim() || undefined;
  const region = q.region?.trim() || undefined;

  const override = findOverride(overrides, { ...(city ? { city } : {}), ...(region ? { region } : {}), country });
  if (override) {
    return {
      geo: { lat: override.lat, lon: override.lon, precision: override.precision, source: "override" },
      confidence: "high",
      candidates: [],
      reason: override.note ? `override: ${override.note}` : "override",
    };
  }
  if (!gz.countries.has(country)) return { confidence: "none", candidates: [], reason: `unknown country "${q.country}"` };

  const admin1 = resolveRegion(gz, country, region);
  let elsewhere: Candidate[] = [];
  if (city) {
    const found = named(gz, city, country);
    const inRegion = admin1 ? found.filter((p) => p.admin1 === admin1) : found;
    const best = inRegion[0];
    if (best) {
      const many = inRegion.length > 1;
      return {
        geo: geoOf(best, "city"),
        confidence: many ? "medium" : "high",
        candidates: inRegion.slice(0, 5).map((p) => candidate(gz, p)),
        reason: many ? `${inRegion.length} places match; chose the most populous` : "one place matches",
        ...zoneOf(best),
      };
    }
    elsewhere = found.slice(0, 5).map((p) => candidate(gz, p));
  }

  const why = city ? "city not found" : "no city given";
  if (admin1) {
    const top = gz.topByRegion.get(`${country}.${admin1}`);
    if (top) {
      return {
        geo: geoOf(top, "region"),
        confidence: "low",
        candidates: elsewhere,
        reason: `${why}; placed at the region's most populous place, ${top.name}`,
        ...zoneOf(top),
      };
    }
  }
  if (region && !admin1) {
    // The region column sometimes holds a district or town ("Karlsruhe"); use it before giving up.
    const asPlace = named(gz, region, country)[0];
    if (asPlace) {
      return {
        geo: geoOf(asPlace, "region"),
        confidence: "low",
        candidates: elsewhere,
        reason: `${why}; placed at ${asPlace.name}, named in the region column`,
        ...zoneOf(asPlace),
      };
    }
  }
  const capital = gz.capitals.get(country);
  if (capital) {
    return {
      geo: geoOf(capital, "country"),
      confidence: "low",
      candidates: elsewhere,
      reason: `${why}; placed at the capital, ${capital.name}`,
      ...zoneOf(capital),
    };
  }
  return { confidence: "none", candidates: elsewhere, reason: `${why}; no place known in ${country}` };
}
