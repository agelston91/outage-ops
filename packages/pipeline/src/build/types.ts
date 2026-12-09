// Shapes of the files in packages/site/public/data/ (docs/PLAN.md T2.1). Types only, so the site can import them.
import type { Cause, Geo, Incident, Precision } from "@oo/schema";

/** A published incident, checked to have a place on the map. */
export type Published = Incident & { status: "published"; geo: Geo };

/** Properties of a point in years/<YYYY>.geojson: what the map's popups, filters and list need. */
export type IncidentProps = {
  id: string;
  date: string;
  cause: Cause;
  agent?: string;
  title: string;
  /** "Columbia, SC, US": city, region and country code, leaving out the parts that aren't known. */
  place: string;
  /** For the country and region filters (T2.4): place can't be split back reliably ("Lisbon, PT" vs "SC, US"). */
  country: string;
  region?: string;
  /** Absent: not checked. null: looked for, not reported. */
  customers?: number | null;
  duration_min?: number | null;
  targets: string[];
  fire: boolean;
  precision: Precision;
};

export type PointFeature<P> = {
  type: "Feature";
  geometry: { type: "Point"; coordinates: [lon: number, lat: number] };
  properties: P;
};
/** One line of /data/retracted.json (T4.4): an incident taken down, off the map, with why. */
export type RetractedEntry = { id: string; date: string; title: string; title_en?: string; place: string; cause: string; retraction_reason: string; updated?: string };

export type PointCollection<P> = { type: "FeatureCollection"; features: PointFeature<P>[] };

/** index.json */
export type SiteIndex = {
  /** When the files were built (ISO 8601, UTC). */
  asOf: string;
  total: number;
  years: { year: number; count: number; file: string }[];
  /** When news intake last ran (ISO 8601, UTC), from data/runs/; absent before the first run (T3.6). */
  lastIntakeRun?: string;
  /** DOE's reports (T5.4), when data/official/oe417/ exists: never part of `total`. */
  official?: { file: string; events: number; linked: number };
};

/** One month's numbers (T5.1): by outage date, `month` as YYYY-MM. */
export type MonthStats = { month: string; total: number; byCause: Record<Cause, number>; squirrels: number; countries: number };

/** stats.json: everything the scoreboard shows, counted over published incidents. */
export type SiteStats = {
  asOf: string;
  total: number;
  /** Every cause, in CAUSES order, zero included. */
  byCause: Record<Cause, number>;
  byAgent: { agent: string; label: string; count: number }[];
  byYear: { year: number; total: number; byCause: Record<Cause, number> }[];
  /** Every month with an outage, oldest first, by outage date; an incident known only to its year counts in byYear alone. */
  byMonth: MonthStats[];
  byCountry: { country: string; count: number }[];
  byUsRegion: { region: string; count: number }[];
  /** Facilities hit. */
  targets: { target: string; label: string; count: number }[];
  fires: number;
  deaths: number;
  /** Sum of the customer counts that were reported. */
  customersTotal: number;
  /** Outages in the United States on a federal holiday or its observed day. */
  usFederalHolidays: number;
};
