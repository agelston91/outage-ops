// The year files built by npm run build:data, fetched once each.
import type { IncidentProps, PointCollection } from "@oo/pipeline/build/types";
import { basePath, href } from "../lib/url.ts";

export type IncidentCollection = PointCollection<IncidentProps>;
export type IncidentFeature = IncidentCollection["features"][number];

const cache = new Map<string, Promise<IncidentCollection>>();

function loadYear(year: number, base: string): Promise<IncidentCollection> {
  const url = href(`data/years/${year}.geojson`, base);
  let pending = cache.get(url);
  if (!pending) {
    pending = fetch(url).then(async (res) => {
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
      return (await res.json()) as IncidentCollection;
    });
    // A failed year can be tried again.
    pending.catch(() => cache.delete(url));
    cache.set(url, pending);
  }
  return pending;
}

/** Fetches data/years/<y>.geojson for each year, caching each, and returns one collection in the order given. */
export async function loadYears(years: number[], base = basePath()): Promise<IncidentCollection> {
  const parts = await Promise.all(years.map((year) => loadYear(year, base)));
  return { type: "FeatureCollection", features: parts.flatMap((part) => part.features) };
}
