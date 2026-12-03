// What a card says about where it was placed and what is near it. Pure code, tested in Node (QueueCard.tsx draws it).
import type { QueueItem } from "@oo/schema";

type Geocode = QueueItem["geocode"];
type Candidate = Geocode["candidates"][number];

/** A place as the card lists it: name, region and country, then its point, so two places of one name can be told apart. */
const where = (c: Candidate) => `${[c.name, c.region, c.country].filter(Boolean).join(", ")} (${c.lat.toFixed(4)}, ${c.lon.toFixed(4)})`;

export type PlaceNotes = { pin: string; others?: { label: string; places: string[] } };

/**
 * What the pin is. For a high or medium geocode it is the first candidate (medium: the most populous of the places of
 * that name in the region, or in the country when no region narrowed it). For a low one no town was placed, so the pin stands for the region or the country, and
 * every candidate is a place of that name elsewhere (packages/pipeline/src/geo/geocode.ts).
 */
export function placeNotes(g: Geocode): PlaceNotes {
  const elsewhere = g.candidates.length ? { others: { label: "Same name elsewhere, none of them the pin", places: g.candidates.map(where) } } : {};
  if (!g.geo) return { pin: "Not placed: the gazetteer knows no town, region or country for it.", ...elsewhere };
  if (g.confidence === "low") {
    const stands =
      g.geo.precision === "country"
        ? "No town or region placed, so the pin stands for the whole country, at its capital."
        : "No town placed, so the pin stands for the whole region, at its most populous place (or a place named like the region).";
    return { pin: stands, ...elsewhere };
  }
  const [first, ...rest] = g.candidates;
  // The geocoder narrows to the story's region only when it knows it; otherwise its candidates span the country.
  const within = g.candidates.every((c) => c.region === first?.region) ? "in the region" : "in the country";
  if (!first) return { pin: `The pin is the point from ${g.geo.source === "override" ? "a reviewed override (data/overrides/geocode.csv)" : g.geo.source}.` };
  return {
    pin: `The pin is ${where(first)}${g.confidence === "medium" ? `, the most populous of the places with that name ${within}` : ""}.`,
    ...(rest.length ? { others: { label: `Also with that name ${within}`, places: rest.map(where) } } : {}),
  };
}

/**
 * The Check section's line for what is near the card (published incidents and open queue items of any cause within
 * 50 km and 2 days, as its review line will record them) that intake's possible duplicates don't already list.
 */
export function nearNotes(near: string[] | undefined, listed: string[]): string | undefined {
  const rest = (near ?? []).filter((id) => !listed.includes(id));
  if (rest.length === 0) return undefined;
  return `Near it, within 50 km and 2 days and of any cause: ${rest.map((id) => `${id} (${id.startsWith("q-") ? "in the queue" : "published"})`).join(", ")}.`;
}
