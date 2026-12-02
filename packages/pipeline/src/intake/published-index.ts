// Published incidents by date, to find the ones a new candidate may repeat (and, in T4.2, the desk's "near" list).
import { join } from "node:path";
import { publishedIncidents, readIncidents } from "../build/site-data.ts";
import type { Published } from "../build/types.ts";

/** Published incidents with the given cause within 50 km and 2 days of a point and date, nearest first. */
export type PublishedIndex = { near(lat: number, lon: number, date: string, cause: string): string[] };

export const NEAR_KM = 50;
export const NEAR_DAYS = 2;
const DAY_MS = 86_400_000;
const EARTH_KM = 6371.0088;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** Great-circle distance in kilometres (haversine). */
export function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

export function indexIncidents(incidents: Published[]): PublishedIndex {
  const byDate = new Map<string, Published[]>();
  for (const i of incidents) byDate.set(i.date, [...(byDate.get(i.date) ?? []), i]);
  return {
    near(lat, lon, date, cause) {
      const found: { id: string; km: number }[] = [];
      for (let d = -NEAR_DAYS; d <= NEAR_DAYS; d++) {
        for (const i of byDate.get(shift(date, d)) ?? []) {
          if (i.cause !== cause) continue;
          const km = distanceKm(lat, lon, i.geo.lat, i.geo.lon);
          if (km <= NEAR_KM) found.push({ id: i.id, km });
        }
      }
      return found.sort((a, b) => a.km - b.km || a.id.localeCompare(b.id)).map((f) => f.id);
    },
  };
}

/** The published incidents under <dataDir>/incidents, checked as npm run validate checks them. */
export function buildPublishedIndex(dataDir: string, referenceDir = join(dataDir, "reference")): PublishedIndex {
  return indexIncidents(publishedIncidents(readIncidents(dataDir, referenceDir)));
}
