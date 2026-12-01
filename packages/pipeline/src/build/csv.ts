// outages.csv: one row per published incident.
import type { Source } from "@oo/schema";
import type { Published } from "./types.ts";

export const CSV_COLUMNS = [
  "id",
  "date",
  "title",
  "cause",
  "agent",
  "species",
  "city",
  "region",
  "country",
  "lat",
  "lon",
  "precision",
  "customers",
  "duration_min",
  "targets",
  "fire",
  "deaths",
  "notes",
  "sources",
] as const;

/** RFC 4180: a field holding a comma, a quote or a line break is quoted, with its quotes doubled. */
export function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** As in CS1's sheet: blank means not checked (absent), "-" means looked for but not reported (null). */
export function countField(value: number | null | undefined): string {
  if (value === undefined) return "";
  return value === null ? "-" : String(value);
}

const optional = (value: string | number | boolean | undefined) => (value === undefined ? "" : String(value));
/** A source is its link, or its headline for the few archive rows that lost the link. */
const sourceText = (s: Source) => s.url ?? s.title ?? "";

export function incidentsCsv(incidents: Published[]): string {
  const rows = incidents.map((i) => [
    i.id,
    i.date,
    i.title,
    i.cause,
    optional(i.agent),
    optional(i.species),
    optional(i.place.city),
    optional(i.place.region),
    i.place.country,
    String(i.geo.lat),
    String(i.geo.lon),
    i.geo.precision,
    countField(i.customers),
    countField(i.duration_min),
    (i.targets ?? []).join(";"),
    optional(i.fire),
    optional(i.deaths),
    optional(i.notes),
    i.sources.map(sourceText).join(" | "),
  ]);
  return `${[CSV_COLUMNS, ...rows].map((row) => row.map(csvField).join(",")).join("\n")}\n`;
}
