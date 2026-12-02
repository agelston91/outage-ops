// "Download CSV" under the list: the incidents the filters leave, with the same blank and "-" rule as outages.csv.
import { countField, csvField } from "@oo/pipeline/build/csv";
import type { IncidentFeature } from "./data.ts";

export const LIST_CSV_COLUMNS = [
  "id",
  "date",
  "title",
  "cause",
  "agent",
  "place",
  "lat",
  "lon",
  "customers",
  "duration_min",
  "targets",
  "fire",
] as const;

export function toCsv(features: IncidentFeature[]): string {
  const rows = features.map(({ geometry, properties: p }) => {
    const [lon, lat] = geometry.coordinates;
    return [
      p.id,
      p.date,
      p.title,
      p.cause,
      p.agent ?? "",
      p.place,
      String(lat),
      String(lon),
      countField(p.customers),
      countField(p.duration_min),
      p.targets.join(";"),
      p.fire ? "true" : "",
    ];
  });
  return `${[LIST_CSV_COLUMNS, ...rows].map((row) => row.map(csvField).join(",")).join("\n")}\n`;
}
