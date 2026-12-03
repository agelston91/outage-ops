import assert from "node:assert/strict";
import { test } from "node:test";
import type { IncidentInput } from "@oo/schema";
import { agentsFor, draggedTo, formFrom, inputFrom, pointErrors, pointFrom, regionsFor, splitPair, withCountry } from "../web/form.ts";
import type { FormReference } from "../web/form.ts";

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
  targets: ["school"],
  fire: false,
  sources: [{ url: "https://news.example/a", title: "Squirrel knocks out power in Omaha", publisher: "news.example", published: "2026-12-01T12:00:00Z" }],
};

const ref: FormReference = {
  causes: ["animal", "weather", "unknown"],
  agents: { squirrel: { label: "Squirrel", cause: "animal" }, bird: { label: "Bird", cause: "animal" }, wind: { label: "Wind", cause: "weather" } },
  targets: { school: "School", hospital: "Hospital" },
  countries: { US: "United States", CA: "Canada", FR: "France", PR: "Puerto Rico" },
  regions: { US: ["NE", "KS"], CA: ["ON", "QC"] },
};

test("a draft comes back unchanged through the form", () => {
  assert.deepEqual(inputFrom(formFrom(draft)), { input: draft, errors: [] });
  const sparse: IncidentInput = { date: "2026-12-01", date_precision: "month", title: "Outage", cause: "unknown", place: { country: "FR" }, sources: [{ url: "https://x.example/b" }] };
  assert.deepEqual(inputFrom(formFrom(sparse)), { input: sparse, errors: [] }, "absent fields stay absent");
});

test("not reported saves null, not checked saves no field, and a number saves the number", () => {
  const form = formFrom(draft);
  const reported = inputFrom({ ...form, customers: { choice: "null", value: "4000" } }).input;
  assert.equal(reported.customers, null);
  const unchecked = inputFrom({ ...form, customers: { choice: "absent", value: "4000" } }).input;
  assert.equal("customers" in unchecked, false);
  assert.equal(inputFrom({ ...form, duration_min: { choice: "number", value: " 90 " } }).input.duration_min, 90);
  assert.equal(formFrom(draft).duration_min.choice, "null", "the draft's not reported shows as such");
  const none = { ...draft };
  delete none.customers;
  assert.equal(formFrom(none).customers.choice, "absent");
});

test("what a reviewer types wrong is named, and nothing is sent", () => {
  const form = formFrom(draft);
  assert.match(inputFrom({ ...form, customers: { choice: "number", value: "4,000.5" } }).errors.join(" "), /customers/);
  assert.match(inputFrom({ ...form, deaths: "-1" }).errors.join(" "), /deaths/);
  assert.match(inputFrom({ ...form, date: "" }).errors.join(" "), /date/);
  assert.match(inputFrom({ ...form, country: "" }).errors.join(" "), /country/);
  assert.match(inputFrom({ ...form, title: " " }).errors.join(" "), /headline/);
  assert.equal(inputFrom({ ...form, customers: { choice: "number", value: "4,000" } }).input.customers, 4000, "thousands separators are fine");
});

test("the headline, its translation and each source's title, outlet and date can be edited; blank ones are left out", () => {
  const form = formFrom(draft);
  const { input } = inputFrom({
    ...form,
    title: "Squirrel cuts power to 4,000 in Omaha",
    title_en: "  ",
    notes: "Back within the hour.",
    sources: [{ ...(form.sources[0] as (typeof form.sources)[number]), title: "A better title", publisher: "", published: "2026-12-01" }],
  });
  assert.equal(input.title, "Squirrel cuts power to 4,000 in Omaha");
  assert.equal("title_en" in input, false);
  assert.equal(input.notes, "Back within the hour.");
  assert.deepEqual(input.sources, [{ url: "https://news.example/a", title: "A better title", published: "2026-12-01" }]);
});

test("the agents follow the cause, and a region is picked from regions.json's codes for the countries it lists; elsewhere it is typed", () => {
  assert.deepEqual(
    agentsFor(ref, "animal").map((a) => a.key),
    ["bird", "squirrel"],
  );
  assert.deepEqual(regionsFor(ref, "US"), ["KS", "NE"]);
  assert.deepEqual(regionsFor(ref, "CA"), ["ON", "QC"], "not only the US: every country regions.json lists");
  assert.equal(regionsFor(ref, "FR"), undefined);
  assert.equal(regionsFor(ref, "PR"), undefined, "Puerto Rico is a country, with no US region");
  // An agent of another cause is dropped when the cause changes.
  const { input } = inputFrom({ ...formFrom(draft), cause: "weather" }, ref);
  assert.equal("agent" in input, false);
});

test("dragging the pin makes a manual point there; it never changes the region", () => {
  assert.deepEqual(draggedTo(41.1371234, -95.9145678), { lat: 41.13712, lon: -95.91457, precision: "point", source: "manual" });
  const form = { ...formFrom(draft), geo: draggedTo(41.1371234, -95.9145678) };
  const { input } = inputFrom(form);
  assert.deepEqual(input.place, { city: "Omaha", region: "NE", country: "US" });
  assert.deepEqual(input.geo, { lat: 41.13712, lon: -95.91457, precision: "point", source: "manual" });
});

test("picking another country clears a region that was the old country's code or isn't one of the new country's", () => {
  const form = formFrom(draft);
  assert.equal(withCountry(ref, form, "FR").region, "", "a US state code doesn't follow a Paris, TX card to France");
  assert.equal(withCountry(ref, form, "CA").region, "", "nor to Canada, whose codes don't have it");
  assert.equal(withCountry(ref, form, "FR").country, "FR");
  const typed = { ...formFrom({ ...draft, place: { city: "Rennes", region: "Bretagne", country: "FR" } }) };
  assert.equal(withCountry(ref, typed, "PR").region, "Bretagne", "a typed region stays typed, for the reviewer to check");
  assert.equal(withCountry(ref, typed, "US").region, "", "but isn't a US state code");
  assert.equal(withCountry(ref, form, "US"), form, "the same country changes nothing");
});

test("a typed point is plain decimal degrees, in range and not 0,0; a pair pasted into one field fills both", () => {
  assert.deepEqual(pointFrom({ lat: " 40.1 ", lon: "-89.9" }), { lat: 40.1, lon: -89.9 });
  assert.deepEqual(pointFrom({ lat: "40.", lon: "−89.9" }), { lat: 40, lon: -89.9 }, "a trailing point and a typographic minus are fine");
  for (const [lat, lon] of [["40.1", "-89,9"], ["40.1", ""], ["", ""], ["40.1, -89.9", ""], ["1e1", "5"], ["0", "0"], ["91", "5"], ["5", "-181"], ["-", "5"]]) {
    assert.equal(pointFrom({ lat: lat as string, lon: lon as string }), undefined, `${lat} / ${lon}`);
  }
  assert.deepEqual(splitPair("39.80172, -89.64371"), { lat: "39.80172", lon: "-89.64371" }, "as map sites copy a point");
  assert.deepEqual(splitPair("39.80172,-89.64371"), { lat: "39.80172", lon: "-89.64371" });
  assert.deepEqual(splitPair(" 39.80172 -89.64371 "), { lat: "39.80172", lon: "-89.64371" });
  assert.equal(splitPair("-89,9"), undefined, "a decimal comma isn't a pair");
  assert.equal(splitPair("39.80172"), undefined);
});

test("approving with a typed point that doesn't parse, or doesn't match the pin, is refused with a reason", () => {
  const geo = draft.geo;
  assert.deepEqual(pointErrors({ lat: "41.25626", lon: "-95.94043" }, geo), [], "the draft's own point");
  assert.deepEqual(pointErrors({ lat: "40.1", lon: "-89.9" }, draggedTo(40.1, -89.9)), []);
  assert.deepEqual(pointErrors({ lat: "40.1234567", lon: "-89.9" }, draggedTo(40.1234567, -89.9)), [], "rounded to 5 places, it is still the typed point");
  assert.match(pointErrors({ lat: "40.1", lon: "-89,9" }, draggedTo(40.1, -89)).join(" "), /latitude and longitude: two numbers/, "the half-typed point isn't published");
  assert.match(pointErrors({ lat: "40.1, -89.9", lon: "-95.94043" }, geo).join(" "), /latitude and longitude: two numbers/);
  assert.match(pointErrors({ lat: "40.1", lon: "-89.9" }, geo).join(" "), /don't match the pin/);
  assert.match(pointErrors({ lat: "", lon: "" }, undefined).join(" "), /drag the pin, or type/);
});
