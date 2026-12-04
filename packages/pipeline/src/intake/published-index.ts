// Published incidents by date: the ones a new candidate may repeat (intake), and the review desk's "near" list.
import { readdirSync, readFileSync } from "node:fs";
import type { Dirent } from "node:fs";
import { join } from "node:path";
import { publishedIncidents, readIncidents } from "../build/site-data.ts";

/** A published incident as the near lists need it, with its headline and place for the desk's search (T4.4). */
export type Indexed = { id: string; date: string; cause: string; geo: { lat: number; lon: number }; title?: string; title_en?: string; placeText?: string };

export type PublishedIndex = {
  /** Published incidents within 50 km and 2 days of a point and date, of the given cause or any, nearest first. */
  near(lat: number, lon: number, date: string, cause?: string): string[];
  /** The same, each with its distance in kilometres and its date (which names the folder its file is in). */
  nearby(lat: number, lon: number, date: string, cause?: string): { id: string; km: number; date: string }[];
  /** Takes an incident published since the index was built (the desk's own approvals). */
  add(incident: Indexed): void;
};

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

/** Whole days between two YYYY-MM-DD dates, either way round. */
export const daysApart = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS;

export function indexIncidents(incidents: Indexed[]): PublishedIndex {
  const byDate = new Map<string, Indexed[]>();
  const ids = new Set<string>();
  /** Each incident once, whoever adds it. */
  const add = (i: Indexed) => {
    if (ids.has(i.id)) return;
    ids.add(i.id);
    byDate.set(i.date, [...(byDate.get(i.date) ?? []), i]);
  };
  for (const i of incidents) add(i);
  const nearby = (lat: number, lon: number, date: string, cause?: string) => {
    const found: { id: string; km: number; date: string }[] = [];
    for (let d = -NEAR_DAYS; d <= NEAR_DAYS; d++) {
      for (const i of byDate.get(shift(date, d)) ?? []) {
        if (cause !== undefined && i.cause !== cause) continue;
        const km = distanceKm(lat, lon, i.geo.lat, i.geo.lon);
        if (km <= NEAR_KM) found.push({ id: i.id, km, date: i.date });
      }
    }
    return found.sort((a, b) => a.km - b.km || a.id.localeCompare(b.id));
  };
  return {
    near: (lat, lon, date, cause) => nearby(lat, lon, date, cause).map((f) => f.id),
    nearby,
    add,
  };
}

/** The published incidents under <dataDir>/incidents, checked as npm run validate checks them (intake). */
export function buildPublishedIndex(dataDir: string, referenceDir = join(dataDir, "reference")): PublishedIndex {
  return indexIncidents(publishedIncidents(readIncidents(dataDir, referenceDir)));
}

/**
 * The same, read without validating each file (a tenth of the time: the desk builds it when it starts, and npm run
 * validate checks the files). A file that isn't a published incident with a date, cause and point is left out.
 */
export function indexPublishedFiles(dataDir: string): PublishedIndex {
  const found: Indexed[] = [];
  let entries: Dirent[] = [];
  try {
    entries = readdirSync(join(dataDir, "incidents"), { recursive: true, withFileTypes: true });
  } catch {
    // no incidents yet
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const i = indexedFile(join(entry.parentPath, entry.name));
    if (i) found.push(i);
  }
  return indexIncidents(found);
}

/** As much of an incident file as the index needs; undefined unless it is a published incident with a date, cause and point. */
export function indexedFile(path: string): Indexed | undefined {
  let i: (Partial<Omit<Indexed, "placeText">> & { status?: string; place?: Record<string, unknown> }) | null;
  try {
    i = JSON.parse(readFileSync(path, "utf8")) as typeof i;
  } catch {
    return undefined;
  }
  if (!i || i.status !== "published" || typeof i.id !== "string" || typeof i.date !== "string" || typeof i.cause !== "string") return undefined;
  if (typeof i.geo?.lat !== "number" || typeof i.geo.lon !== "number") return undefined;
  const place = [i.place?.city, i.place?.region, i.place?.country].filter((p): p is string => typeof p === "string").join(", ");
  return {
    id: i.id,
    date: i.date.slice(0, 10),
    cause: i.cause,
    geo: { lat: i.geo.lat, lon: i.geo.lon },
    ...(typeof i.title === "string" ? { title: i.title } : {}),
    ...(typeof i.title_en === "string" ? { title_en: i.title_en } : {}),
    ...(place ? { placeText: place } : {}),
  };
}
