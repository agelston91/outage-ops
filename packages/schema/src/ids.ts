import { createHash } from "node:crypto";
import type { Incident } from "./incident.ts";

/** cs1-0001 … cs1-2578 for archive rows; YYYYMMDD-xxxxxx (date + sha1 of the first source) for new ones. */
export const ID_PATTERN = /^(cs1-\d{4}|\d{8}-[0-9a-f]{6})$/;

export function cs1Id(row: number): string {
  if (!Number.isInteger(row) || row < 1 || row > 9999) throw new RangeError(`CS1 row must be 1-9999, got ${row}`);
  return `cs1-${String(row).padStart(4, "0")}`;
}

export function incidentId(date: string, firstUrl: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Expected YYYY-MM-DD, got "${date}"`);
  const hash = createHash("sha1").update(firstUrl.trim()).digest("hex");
  return `${date.replaceAll("-", "")}-${hash.slice(0, 6)}`;
}

/** Path of an incident file relative to the data directory, e.g. incidents/2019/01/cs1-0018.json. */
export function incidentPath(incident: Pick<Incident, "id" | "date">): string {
  const [year, month] = incident.date.split("-");
  return `incidents/${year}/${month}/${incident.id}.json`;
}
