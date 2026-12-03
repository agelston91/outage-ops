import assert from "node:assert/strict";
import { test } from "node:test";
import type { IncidentInput } from "@oo/schema";
import { diffIncident } from "../shared/input.ts";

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
