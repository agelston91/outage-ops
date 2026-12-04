// T5.4: the U.S. Department of Energy's reports of major power disturbances (Form DOE-417 annual summaries), as read
// from DOE's files, and the three reference lists that read them. Public domain, credited to DOE; never counted in
// our totals.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { CAUSES } from "./causes.ts";
import { IsoDate } from "./incident.ts";

/** oe417-<YYYYMMDD or YYYY0000>-<6 hex>, with -2, -3… for a repeat within one file. */
export const OE417_ID_PATTERN = /^oe417-\d{8}-[0-9a-f]{6}(-\d+)?$/;
const Code = z.string().regex(/^[A-Z]{2}$/, "a two-letter state or territory code");
const Time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "a 24-hour HH:MM time");

export const Oe417EventSchema = z.strictObject({
  id: z.string().regex(OE417_ID_PATTERN, "expected oe417-YYYYMMDD-xxxxxx"),
  /** The file's year. */
  year: z.number().int().min(2000).max(2100),
  /** As DOE gives them: a local date and time, without a time zone. */
  began: IsoDate.optional(),
  began_time: Time.optional(),
  restored: IsoDate.optional(),
  restored_time: Time.optional(),
  /** Area Affected, as DOE wrote it (spaces collapsed). */
  area: z.string(),
  /** The states and territories read from the area, in order; empty when none could be read (unplaced). */
  states: z.array(Code),
  nerc: z.string().min(1).optional(),
  alert: z.string().min(1).optional(),
  /** Event Type, as DOE wrote it (spaces collapsed). */
  event_type: z.string().min(1),
  /** Our cause for the event type (oe417-types.json). */
  cause: z.enum(CAUSES),
  /** Customers or demand above 0, or a loss-of-service, uncontrolled-loss-of-load or load-shedding criterion. */
  outage: z.boolean(),
  /** DOE's figures: null where DOE writes Unknown or leaves it blank. Customers are everyone affected, not the peak. */
  demand_mw: z.number().nonnegative().nullable(),
  customers: z.number().int().nonnegative().nullable(),
  /** DOE's words for a figure that isn't a plain number ("93,000 at peak 133,000 cumulative"), kept as written. */
  demand_text: z.string().min(1).optional(),
  customers_text: z.string().min(1).optional(),
});
export type Oe417Event = z.infer<typeof Oe417EventSchema>;

/** data/official/oe417/<YYYY>.json: one year's events, from the newest file DOE posted for it. */
export const Oe417YearFileSchema = z.strictObject({
  year: z.number().int().min(2000).max(2100),
  /** The file under data/raw/oe417/ the events were read from, and its SHA-256. */
  /** When it was downloaded (VERSION), for the credit's "retrieved <date>". */
  source: z.strictObject({ file: z.string().min(1), sha256: z.string().regex(/^[0-9a-f]{64}$/), retrieved: IsoDate.optional() }),
  events: z.array(Oe417EventSchema),
});
export type Oe417YearFile = z.infer<typeof Oe417YearFileSchema>;

/** data/reference/oe417-types.json: an event type (lower-cased, trimmed) → our cause and the causes it may match. */
export const Oe417TypesSchema = z.record(
  z.string().refine((s) => s === s.toLowerCase().trim() && s.length > 0, "keys are lower-case and trimmed"),
  z.strictObject({ cause: z.enum(CAUSES), match: z.array(z.enum(CAUSES)).min(1) }),
);
/** data/reference/oe417-areas.json: a state or territory name or alias (lower-case) → its code. */
export const Oe417AreasSchema = z.record(
  z.string().refine((s) => s === s.toLowerCase().trim() && s.length > 0, "keys are lower-case and trimmed"),
  Code,
);
export const AnchorSchema = z.strictObject({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  name: z.string().min(1),
  geonames_id: z.number().int().positive(),
});
export type Anchor = z.infer<typeof AnchorSchema>;
/** data/reference/us-anchors.json: where each state's and territory's badge sits, checked by a person. */
export const UsAnchorsSchema = z.record(Code, AnchorSchema);

/** data/reference/oe417-area-exact.json: whole areas (lower-case, spaces collapsed) read by hand, as their codes. */
export const Oe417AreaExactSchema = z.record(
  z.string().refine((s) => s === s.toLowerCase().trim() && s.length > 0, "keys are lower-case and trimmed"),
  z.array(Code).min(1),
);
export type Oe417Ref = {
  types: Record<string, { cause: (typeof CAUSES)[number]; match: (typeof CAUSES)[number][] }>;
  areas: Record<string, string>;
  exact?: Record<string, string[]>;
};

/** Reads and checks data/reference/oe417-types.json and oe417-areas.json. */
export function loadOe417Ref(dir: string): Oe417Ref {
  const read = (name: string): unknown => JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8"));
  const exactFile = join(dir, "oe417-area-exact.json");
  return {
    types: Oe417TypesSchema.parse(read("oe417-types")),
    areas: Oe417AreasSchema.parse(read("oe417-areas")),
    ...(existsSync(exactFile) ? { exact: Oe417AreaExactSchema.parse(read("oe417-area-exact")) } : {}),
  };
}

/** Reads and checks data/reference/us-anchors.json. */
export function loadUsAnchors(dir: string): Record<string, Anchor> {
  return UsAnchorsSchema.parse(JSON.parse(readFileSync(join(dir, "us-anchors.json"), "utf8")));
}
