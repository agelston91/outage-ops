import assert from "node:assert/strict";
import { test } from "node:test";
import type { IncidentInput } from "@oo/schema";
import { diffIncident, draftIncident, translateTarget, translatorUrl } from "../shared/input.ts";

const draft: IncidentInput = {
  date: "2026-12-01",
  date_precision: "day",
  title: "Squirrel knocks out power in Omaha",
  cause: "animal",
  agent: "squirrel",
  place: { city: "Omaha", region: "NE", country: "US" },
  geo: { lat: 41.25626, lon: -95.94043, precision: "city", source: "geonames", geonames_id: 5074472 },
  customers: 4000,
  duration_min: null,
  targets: ["school", "traffic_signals"],
  fire: false,
  sources: [{ url: "https://news.example/a", title: "Squirrel knocks out power in Omaha", publisher: "news.example" }],
};
const edit = (over: Partial<IncidentInput>): IncidentInput => ({ ...structuredClone(draft), ...over });

test("for customers and duration, a number, null (not reported) and absent (not checked) all differ", () => {
  assert.deepEqual(diffIncident(draft, edit({ customers: 4001 })), ["customers"]);
  assert.deepEqual(diffIncident(draft, edit({ customers: null })), ["customers"]);
  const unchecked = edit({});
  delete unchecked.customers;
  assert.deepEqual(diffIncident(draft, unchecked), ["customers"]);
  assert.deepEqual(diffIncident(draft, edit({ duration_min: 90 })), ["duration_min"]);
});

test("targets compare as a set", () => {
  assert.deepEqual(diffIncident(draft, edit({ targets: ["traffic_signals", "school"] })), []);
  assert.deepEqual(diffIncident(draft, edit({ targets: ["school"] })), ["targets"]);
});

test("geo changes only when the pin moves more than 10 km, or the place becomes coarser than a city", () => {
  // About 3 km north, dragged by hand: the same place for the gate.
  assert.deepEqual(diffIncident(draft, edit({ geo: { lat: 41.283, lon: -95.94043, precision: "point", source: "manual" } })), []);
  // About 13 km south.
  assert.deepEqual(diffIncident(draft, edit({ geo: { lat: 41.137, lon: -95.914, precision: "point", source: "manual" } })), ["geo"]);
  // The same point, but only the state is known.
  assert.deepEqual(diffIncident(draft, edit({ geo: { lat: 41.25626, lon: -95.94043, precision: "region", source: "geonames" } })), ["geo"]);
  // A draft placed only at the region stays unchanged at the region.
  const regional = edit({ geo: { lat: 41.5, lon: -99.8, precision: "region", source: "geonames" } });
  assert.deepEqual(diffIncident(regional, structuredClone(regional)), []);
  const nowhere = edit({});
  delete nowhere.geo;
  assert.deepEqual(diffIncident(nowhere, draft), ["geo"], "a point added where there was none");
});

test("every other field that differs is named too: the headline, its translation, the sources and notes", () => {
  assert.deepEqual(diffIncident(draft, edit({ title: "Squirrel cuts power to 4,000 in Omaha" })), ["title"]);
  assert.deepEqual(diffIncident(draft, edit({ title_en: "Squirrel knocks out power in Omaha" })), ["title_en"]);
  assert.deepEqual(diffIncident(draft, edit({ notes: "Back within the hour." })), ["notes"]);
  assert.deepEqual(diffIncident(draft, edit({ sources: [{ url: "https://news.example/a", title: "A better title", publisher: "news.example" }] })), ["sources"]);
  assert.deepEqual(diffIncident(draft, edit({ cause: "weather", agent: "wind", date: "2026-11-30", date_precision: "month" })), ["date", "date_precision", "cause", "agent"]);
  assert.deepEqual(diffIncident(draft, edit({ place: { city: "Omaha", country: "US" } })), ["place"]);
});

test("draftIncident copies the first headline's English into title_en, and only a string: null is an English headline", () => {
  const item = (title_en?: string | null) => ({
    qid: "q-0123456789",
    created: "2026-12-03T10:00:00Z",
    articles: [
      { url: "https://a.example/1", canonical: "https://a.example/1", title: "Iguana provoca apagón en Corozal", via: "rss" as const, ...(title_en === undefined ? {} : { title_en }) },
      { url: "https://b.example/2", canonical: "https://b.example/2", title: "Iguana deja sin luz a Corozal", title_en: "Iguana leaves Corozal without power", via: "rss" as const },
    ],
    extraction: { is_power_outage: true, cause: "animal" as const, agent: "iguana", date: "2026-12-01", date_basis: "text" as const, place: { city: "Corozal", country: "PR" }, targets: [], fire: false, confidence: 0.9, evidence: [] },
    geocode: { confidence: "none" as const, candidates: [] },
    possible_duplicates: [],
    flags: [],
  });
  assert.equal(draftIncident(item("Iguana causes blackout in Corozal")).title_en, "Iguana causes blackout in Corozal");
  assert.equal("title_en" in draftIncident(item(null)), false, "an English headline has no translation");
  assert.equal("title_en" in draftIncident(item()), false, "not checked: nothing to copy");
});

test("translatorUrl: Google Translate's site proxy, to English, with the article's link encoded", () => {
  assert.equal(translatorUrl("https://elvocero.example/iguana?id=7&x=1"), "https://translate.google.com/translate?sl=auto&tl=en&u=https%3A%2F%2Felvocero.example%2Figuana%3Fid%3D7%26x%3D1");
});

test("translateTarget: T opens the first article in another language, else the first while any headline is unchecked, none when all are English", () => {
  const a = (url: string, title_en?: string | null) => ({ url, ...(title_en === undefined ? {} : { title_en }) });
  assert.equal(translateTarget([a("https://x.example/1", null), a("https://x.example/2", "Squirrel in Ponce")]), "https://x.example/2");
  assert.equal(translateTarget([a("https://x.example/1"), a("https://x.example/2", null)]), "https://x.example/1", "a card not checked yet is what T is for");
  assert.equal(translateTarget([a("https://x.example/1", null), a("https://x.example/2", null)]), undefined);
});
