// The edit form's rules: a draft incident in, the form's fields out, and back. Pure code with no DOM or React, so
// Node's tests can check every rule (EditForm.tsx only draws it).
import type { Geo, IncidentInput, Source } from "@oo/schema";
import { km } from "../shared/input.ts";

/** The reference lists the form picks from, as GET /api/reference sends them. */
export type FormReference = {
  causes: string[];
  agents: Record<string, { label: string; cause: string }>;
  targets: Record<string, string>;
  countries: Record<string, string>;
  /** Countries whose region is picked from regions.json's codes (every country it lists: the US, Canada…); elsewhere it is typed. */
  regions: Record<string, string[]>;
};

/** A count's three answers: a number, "not reported" (null) or "not checked" (left out). */
export type CountChoice = "number" | "null" | "absent";
export type CountField = { choice: CountChoice; value: string };
export type FormSource = { url?: string; title: string; publisher: string; published: string; archive?: Source["archive"] };

export type FormState = {
  title: string;
  title_en: string;
  date: string;
  date_precision: IncidentInput["date_precision"];
  cause: string;
  /** "" for none. */
  agent: string;
  species: string;
  city: string;
  region: string;
  country: string;
  geo?: Geo;
  customers: CountField;
  duration_min: CountField;
  /** undefined: not checked (left out), as in some archive rows. */
  targets: string[] | undefined;
  fire: boolean | undefined;
  /** "" for not given. */
  deaths: string;
  holiday?: boolean;
  notes: string;
  sources: FormSource[];
};

const countField = (v: number | null | undefined): CountField =>
  v === undefined ? { choice: "absent", value: "" } : v === null ? { choice: "null", value: "" } : { choice: "number", value: String(v) };

/** The form for a draft (or an approved incident): every field as text, the counts as their three answers. */
export function formFrom(input: IncidentInput): FormState {
  return {
    title: input.title,
    title_en: input.title_en ?? "",
    date: input.date,
    date_precision: input.date_precision,
    cause: input.cause,
    agent: input.agent ?? "",
    species: input.species ?? "",
    city: input.place.city ?? "",
    region: input.place.region ?? "",
    country: input.place.country,
    ...(input.geo ? { geo: input.geo } : {}),
    customers: countField(input.customers),
    duration_min: countField(input.duration_min),
    targets: input.targets ? [...input.targets] : undefined,
    fire: input.fire,
    deaths: input.deaths === undefined ? "" : String(input.deaths),
    ...(input.holiday === undefined ? {} : { holiday: input.holiday }),
    notes: input.notes ?? "",
    sources: input.sources.map((s) => ({ ...(s.url ? { url: s.url } : {}), title: s.title ?? "", publisher: s.publisher ?? "", published: s.published ?? "", ...(s.archive ? { archive: s.archive } : {}) })),
  };
}

/** A whole number of 0 or more, thousands separators allowed ("4,000"); undefined for anything else. */
function wholeNumber(text: string): number | undefined {
  const t = text.trim().replace(/[,\s]/g, "");
  return /^\d+$/.test(t) ? Number(t) : undefined;
}

/**
 * Minutes, fractions allowed ("0.17" is ten seconds, as the prompt and the gold set have it), thousands separators
 * too ("1,440"); undefined for anything else. A decimal comma isn't one: "0,17" is refused, not read as 17.
 */
function minutes(text: string): number | undefined {
  const t = text.replace(/\s/g, "");
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) return Number(t.replace(/,/g, ""));
  return undefined;
}

/**
 * The incident the form holds, or what is wrong with it. Counts become a number, null or nothing; blank optional
 * texts are left out. With `ref`, an agent that doesn't belong to the chosen cause is dropped.
 */
export function inputFrom(form: FormState, ref?: FormReference): { input: IncidentInput; errors: string[] } {
  const errors: string[] = [];
  const count = (field: "customers" | "duration_min", label: string, parse: (text: string) => number | undefined, what: string): number | null | undefined => {
    const f = form[field];
    if (f.choice === "absent") return undefined;
    if (f.choice === "null") return null;
    const n = parse(f.value);
    if (n === undefined) errors.push(`${label}: ${what}, or "not reported" or "not checked"`);
    return n;
  };
  const customers = count("customers", "customers", wholeNumber, "a whole number");
  const duration = count("duration_min", "duration (minutes)", minutes, "a number of minutes (0.17 for ten seconds)");
  let deaths: number | undefined;
  if (form.deaths.trim() !== "") {
    deaths = wholeNumber(form.deaths);
    if (deaths === undefined) errors.push("deaths: a whole number, or leave it empty");
  }
  if (!form.title.trim()) errors.push("headline: it can't be empty");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) errors.push("date: pick the day of the outage");
  if (!form.country) errors.push("country: pick one");
  const agentFits = !ref || !form.agent || ref.agents[form.agent]?.cause === form.cause;
  const text = (s: string) => s.trim();
  const input: IncidentInput = {
    date: form.date,
    date_precision: form.date_precision,
    title: text(form.title),
    ...(text(form.title_en) ? { title_en: text(form.title_en) } : {}),
    cause: form.cause as IncidentInput["cause"],
    ...(form.agent && agentFits ? { agent: form.agent } : {}),
    ...(text(form.species) ? { species: text(form.species) } : {}),
    place: { ...(text(form.city) ? { city: text(form.city) } : {}), ...(text(form.region) ? { region: text(form.region) } : {}), country: form.country },
    ...(form.geo ? { geo: form.geo } : {}),
    ...(customers === undefined ? {} : { customers }),
    ...(duration === undefined ? {} : { duration_min: duration }),
    ...(form.targets === undefined ? {} : { targets: [...form.targets] }),
    ...(form.fire === undefined ? {} : { fire: form.fire }),
    ...(deaths === undefined ? {} : { deaths }),
    ...(form.holiday === undefined ? {} : { holiday: form.holiday }),
    ...(text(form.notes) ? { notes: text(form.notes) } : {}),
    sources: form.sources.map((s) => ({
      ...(s.url ? { url: s.url } : {}),
      ...(text(s.title) ? { title: text(s.title) } : {}),
      ...(text(s.publisher) ? { publisher: text(s.publisher) } : {}),
      ...(text(s.published) ? { published: text(s.published) } : {}),
      ...(s.archive ? { archive: s.archive } : {}),
    })),
  };
  return { input, errors };
}

/** The agents of a cause, by label. */
export function agentsFor(ref: FormReference, cause: string): { key: string; label: string }[] {
  return Object.entries(ref.agents)
    .filter(([, a]) => a.cause === cause)
    .map(([key, a]) => ({ key, label: a.label }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** The codes a region is picked from, or undefined where it is typed (no list in regions.json for that country). */
export function regionsFor(ref: FormReference, country: string): string[] | undefined {
  const codes = ref.regions[country];
  return codes ? [...codes].sort() : undefined;
}

/**
 * The country picked: a region that was one of the old country's codes, or isn't one of the new country's, is
 * cleared (a Paris, TX card moved to France doesn't keep "TX"). A typed region between two countries without codes stays.
 */
export function withCountry(ref: FormReference, form: FormState, country: string): FormState {
  if (country === form.country) return form;
  const was = regionsFor(ref, form.country);
  const now = regionsFor(ref, country);
  // Also a region that is the new country's own code: a US card with region VI moved to the Virgin Islands.
  const clear = form.region !== "" && (was?.includes(form.region) === true || now?.includes(form.region) === false || form.region.trim().toUpperCase() === country);
  return { ...form, country, region: clear ? "" : form.region };
}

/** Where a dragged pin lands: a manual point, to 5 decimal places (about a metre). The region never moves with it. */
export function draggedTo(lat: number, lon: number): Geo {
  const round = (x: number) => Math.round(x * 1e5) / 1e5;
  // MapLibre hands back an unwrapped longitude for a pin dropped across 180 from the map's centre.
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  return { lat: round(lat), lon: round(wrapped), precision: "point", source: "manual" };
}

/** A dragged or typed point, or the draft's own pin when it is back on it: the town's GeoNames point keeps its precision and id. */
export function pointOrDraft(lat: number, lon: number, draftGeo: Geo | undefined): Geo {
  const g = draggedTo(lat, lon);
  return draftGeo && Math.abs(g.lat - draftGeo.lat) <= 1e-5 && Math.abs(g.lon - draftGeo.lon) <= 1e-5 ? draftGeo : g;
}

/** The draft's pin, compared by value: the page rebuilds the draft, as a new object, whenever the queue reloads. */
export const isDraftPin = (geo: Geo | undefined, draftGeo: Geo | undefined): boolean =>
  Boolean(geo && draftGeo && geo.lat === draftGeo.lat && geo.lon === draftGeo.lon && geo.precision === draftGeo.precision && geo.source === draftGeo.source);

/** The place as the form compares it: the trimmed town and region, and the country. */
export const placeKey = (p: { city: string; region: string; country: string }): string => JSON.stringify([p.city.trim(), p.region.trim(), p.country]);

/**
 * How far a dragged pin must be from the draft's before it counts as placed anew. A pin can slip: a press that moves
 * 3 pixels drags it, and a focused pin moves a pixel for each arrow key, about 60 m at the map's zoom. Either makes
 * a manual point, which isn't a decision about where the outage was. A typed point never slips, so it always counts.
 */
export const PIN_SLIP_KM = 1;

/**
 * A town, region or country changed while the pin is still at the draft's point, or dragged less than PIN_SLIP_KM
 * from it, so the incident would be published at the old place (Springfield, Missouri's point under Springfield,
 * Illinois). Refused until the pin is dragged or typed to the new place (`typed`: the pin is a point typed into the
 * fields, which counts at any distance unless it is the draft's own point), or kept on purpose with the warning's own
 * "Keep the pin where it is" button, for a spelling fix (EditForm), which canKeepPin allows only within the same
 * country. A dragged pin that moved says how far, since a deliberate small move across a border can then be typed.
 */
export function placeErrors(form: FormState, draft: IncidentInput, opts: { typed?: boolean } = {}): string[] {
  if (!draft.geo) return [];
  const own = isDraftPin(form.geo, draft.geo);
  const moved = form.geo ? km(form.geo, draft.geo) : 0;
  if (moved >= PIN_SLIP_KM || (opts.typed === true && form.geo !== undefined && !own)) return [];
  if (placeKey(form) === placeKey({ city: draft.place.city ?? "", region: draft.place.region ?? "", country: draft.place.country })) return [];
  const slip = form.geo && !own ? ` (it moved ${Math.round(moved * 1000)} m, which counts as a slip; a typed point always counts)` : "";
  return canKeepPin(form, draft)
    ? [`the town or region changed but the pin is still at the old place${slip}: drag the pin to the new place, type its point, or keep it where it is (a spelling fix)`]
    : [`the country changed but the pin is still at the old place${slip}: drag the pin to the new place, or type its point`];
}

/**
 * Whether the draft's pin may be kept after a place change, by the form's own "Keep the pin where it is" button (a
 * retried approve never keeps it): only within the same country. The geocoder placed the pin in the draft's country,
 * so across a country change it is in the wrong one.
 */
export const canKeepPin = (form: FormState, draft: IncidentInput): boolean => form.country === draft.place.country;

/** The latitude and longitude fields, as typed. */
export type PointText = { lat: string; lon: string };

/** One coordinate as typed: plain decimal degrees ("39.8", "-89.64371", "40."), a typographic minus allowed. */
const degrees = (text: string): number | undefined => {
  const t = text.trim().replace(/^−/, "-");
  return /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(t) ? Number(t) : undefined;
};

/**
 * The latitudes a typed point may have. North, the pin map's own limit: MapLibre's Mercator view stops at about 85.05
 * degrees. South, 57 degrees S: Chile's Diego Ramirez Islands, at about 56.5 S, are as far south as a country in
 * countries.json goes, and no published incident is south of 45.5 S. A latitude beyond either is a pair pasted
 * longitude first: Kolkata as 88.4, 22.6, New York as -74.0, 40.7, or Buenos Aires as -58.4, -34.6.
 */
export const MAP_MAX_LAT = 85.05;
export const MIN_LAT = -57;

/** The point the two fields make, or undefined: both in decimal degrees, in range, and not 0,0 (never a real place here). */
export function pointFrom(t: PointText): { lat: number; lon: number } | undefined {
  const lat = degrees(t.lat);
  const lon = degrees(t.lon);
  if (lat === undefined || lon === undefined || lat > MAP_MAX_LAT || lat < MIN_LAT || Math.abs(lon) > 180 || (lat === 0 && lon === 0)) return undefined;
  return { lat, lon };
}

/**
 * A pair pasted longitude first that the bounds let through (Paris as 2.35, 48.86, off Somalia): the point is more
 * than 1,000 km from the draft's pin, and the other way round it lands within 50 km of the pin, in any country (a
 * Laufenburg DE pin, the card moved to Laufenburg AG: the mirror is 0.6 km away). While the country is still the
 * draft's (`sameCountry`), a mirror at least 5 times nearer the pin than the point gives it away too, which holds
 * when the pin is only the region's town or the capital (Bradford on Tone, pinned at London: the point is 6,800 km
 * away, its mirror 230 km). Across a border that rule would refuse real long moves (a Madrid pin moved to Nairobi),
 * so there only the 50 km mirror counts.
 */
function looksSwapped(p: { lat: number; lon: number }, draftGeo: Geo, sameCountry: boolean): boolean {
  const far = km(p, draftGeo);
  const mirror = km({ lat: p.lon, lon: p.lat }, draftGeo);
  return Math.abs(p.lon) <= 90 && far > 1000 && (mirror <= 50 || (sameCountry && 5 * mirror < far));
}

/** "39.80172, -89.64371" pasted into one field, as map sites copy a point: the two fields it fills. Both need decimals, so "-89,9" isn't a pair. */
export function splitPair(text: string): PointText | undefined {
  const m = /^\s*([-+−]?\d+\.\d+)\s*(?:,\s*|\s+)([-+−]?\d+\.\d+)\s*$/.exec(text);
  return m ? { lat: m[1] as string, lon: m[2] as string } : undefined;
}

/**
 * What is wrong with the typed point, against the pin the form will publish: fields that don't make a point, a
 * point the pin isn't at (the pin follows the fields only while they parse, so a half-typed point would be
 * published), or a pair pasted longitude first, by the bounds or, given the draft's pin, by looksSwapped
 * (`sameCountry`: whether the form's country is still the draft's; it is unless said otherwise).
 */
export function pointErrors(t: PointText, geo: Geo | undefined, draftGeo?: Geo, opts: { sameCountry?: boolean } = {}): string[] {
  const lat = degrees(t.lat);
  if (lat !== undefined && lat > MAP_MAX_LAT && lat <= 90) return ["latitude beyond 85° N: the map can't show it. Was the pair pasted longitude first?"];
  if (lat !== undefined && lat < MIN_LAT && lat >= -90) return ["latitude south of 57° S: no outage is placed there. Was the pair pasted longitude first?"];
  const p = pointFrom(t);
  if (!p) return [t.lat.trim() || t.lon.trim() ? "latitude and longitude: two numbers in degrees, such as 39.80 and -89.64" : "the point on the map: drag the pin, or type its latitude and longitude"];
  // Within the 5 places a dragged or typed point is rounded to.
  if (!geo || Math.abs(p.lat - geo.lat) > 1e-5 || Math.abs(p.lon - geo.lon) > 1e-5) return ["latitude and longitude don't match the pin: type them again, or drag the pin"];
  if (draftGeo && looksSwapped(p, draftGeo, opts.sameCountry !== false)) {
    return ["the point is far from the card's pin, and much nearer it the other way round: was the pair pasted longitude first? Type the latitude, then the longitude"];
  }
  return [];
}
