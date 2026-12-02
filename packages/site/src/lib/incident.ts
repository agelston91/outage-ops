// What an incident page says, worked out from the incident file (src/pages/incident/[id].astro shows it).
import type { Incident, Source } from "@oo/schema";
import { fromKey } from "../map/popup.ts";
import { CAUSE_LABELS } from "./causes.ts";
import { formatCount, formatDate, formatDatePrecision, formatDuration } from "./format.ts";
import { href } from "./url.ts";
import { usStateName } from "./us-states.ts";

export type Labels = { agents: Record<string, string>; targets: Record<string, string>; countries: Record<string, string> };

export type SourceView = {
  /** The link, when the archive kept one. */
  href?: string;
  /** Headline, or the site's name for a link without one. */
  text: string;
  publisher?: string;
  published?: string;
  wayback: { label: string; href?: string };
};

export type IncidentView = {
  id: string;
  title: string;
  titleEn?: string;
  dateText: string;
  placeText: string;
  precisionText: string;
  causeText: string;
  customersText: string;
  durationText: string;
  facilities: string[];
  fire: boolean;
  deaths?: number;
  notes?: string;
  sources: SourceView[];
  mapHref: string;
  /** For OpenGraph and the meta description. */
  description: string;
  cs1Row?: number;
  updatedText?: string;
};

/** CS1's Wayback codes, in words. A source without one was never checked. */
export const WAYBACK: Record<"Y" | "B" | "E" | "N", string> = {
  Y: "Saved",
  B: "Site blocks archiving",
  E: "Excluded",
  N: "Not yet saved",
};

const PRECISION: Record<NonNullable<Incident["geo"]>["precision"], string> = {
  point: "Exact point",
  city: "Placed at the town",
  region: "Approximate location: placed in the region, not the town",
  country: "Approximate location: placed in the country, not the town",
};

const COORDINATES: Record<NonNullable<Incident["geo"]>["source"], string> = {
  geonames: "coordinates from GeoNames",
  override: "coordinates from a reviewed correction",
  manual: "placed by hand",
};

/** A number, "Not reported" (looked for, not found: null) or "Not checked" (absent). Never blank. */
export function inWords(value: number | null | undefined, format: (n: number) => string): string {
  if (value === undefined) return "Not checked";
  return value === null ? "Not reported" : format(value);
}

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

export function sourceView(s: Source): SourceView {
  const status = s.archive?.status;
  const snapshot = status === "Y" ? (s.archive?.url ?? (s.url ? `https://web.archive.org/web/${s.url}` : undefined)) : undefined;
  return {
    ...(s.url ? { href: s.url } : {}),
    text: s.title ?? (s.url ? hostOf(s.url) : "Untitled source"),
    ...(s.publisher ? { publisher: s.publisher } : {}),
    ...(s.published ? { published: formatDate(s.published) } : {}),
    wayback: { label: status ? WAYBACK[status] : "Not checked", ...(snapshot ? { href: snapshot } : {}) },
  };
}

export function placeText(place: Incident["place"], countries: Record<string, string>): string {
  const region = place.region && place.country === "US" ? usStateName(place.region) : place.region;
  return [place.city, region, countries[place.country] ?? place.country].filter(Boolean).join(", ");
}

export function incidentView(i: Incident, labels: Labels, base?: string): IncidentView {
  const agent = i.agent ? (labels.agents[i.agent] ?? fromKey(i.agent)) : undefined;
  const cause = CAUSE_LABELS[i.cause];
  const causeText = [agent ? `${cause}: ${agent}` : cause, i.species && i.species !== agent ? `(${i.species})` : ""]
    .filter(Boolean)
    .join(" ");
  const dateText = formatDatePrecision(i.date, i.date_precision);
  const place = placeText(i.place, labels.countries);
  const geo = i.geo;
  return {
    id: i.id,
    title: i.title,
    ...(i.title_en ? { titleEn: i.title_en } : {}),
    dateText,
    placeText: place,
    precisionText: geo ? `${PRECISION[geo.precision]}, ${COORDINATES[geo.source]}` : "Not placed on the map",
    causeText,
    customersText: inWords(i.customers, (n) => `${formatCount(n)} ${n === 1 ? "customer" : "customers"}`),
    durationText: inWords(i.duration_min, formatDuration),
    facilities: (i.targets ?? []).map((t) => labels.targets[t] ?? fromKey(t)),
    fire: i.fire === true,
    ...(i.deaths !== undefined ? { deaths: i.deaths } : {}),
    ...(i.notes ? { notes: i.notes } : {}),
    sources: i.sources.map(sourceView),
    mapHref: href(`?focus=${i.id}`, base),
    description: `Power outage on ${dateText} in ${place}. Cause: ${causeText}.`,
    ...(i.cs1_row !== undefined ? { cs1Row: i.cs1_row } : {}),
    ...(i.updated ? { updatedText: formatDate(i.updated) } : {}),
  };
}
