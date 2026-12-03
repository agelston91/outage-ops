import assert from "node:assert/strict";
import { test } from "node:test";
import type { Geo, IncidentInput } from "@oo/schema";
import { PIN_SLIP_KM, agentsFor, canKeepPin, draggedTo, formFrom, inputFrom, placeErrors, pointErrors, pointFrom, pointOrDraft, regionsFor, splitPair, withCountry } from "../web/form.ts";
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

test("a duration can be a fraction of a minute, as the schema, the prompt and the gold set have it", () => {
  for (const minutes of [0.17, 3.67, 90]) {
    const form = formFrom({ ...draft, duration_min: minutes });
    assert.deepEqual(inputFrom(form), { input: { ...draft, duration_min: minutes }, errors: [] }, `${minutes} round-trips`);
  }
  const form = formFrom(draft);
  assert.equal(inputFrom({ ...form, duration_min: { choice: "number", value: " 1,234.5 " } }).input.duration_min, 1234.5);
  assert.match(inputFrom({ ...form, duration_min: { choice: "number", value: "0,17" } }).errors.join(" "), /duration \(minutes\): a number of minutes/, "a decimal comma isn't read as 17");
  assert.match(inputFrom({ ...form, duration_min: { choice: "number", value: "-5" } }).errors.join(" "), /duration/);
  assert.match(inputFrom({ ...form, customers: { choice: "number", value: "4,000.5" } }).errors.join(" "), /customers/, "customers stay whole");
});

test("a changed town, region or country with the draft's pin still in place is refused until the pin moves or is kept", () => {
  // Springfield with no region: the geocoder took Missouri's; the story is about Illinois.
  const springfield: IncidentInput = { ...draft, place: { city: "Springfield", country: "US" }, geo: { lat: 37.21533, lon: -93.29824, precision: "city", source: "geonames", geonames_id: 4409896 } };
  const form = formFrom(springfield);
  assert.deepEqual(placeErrors(form, springfield), [], "nothing changed");
  const toIllinois = { ...form, region: "IL" };
  assert.match(placeErrors(toIllinois, springfield).join(" "), /^the town or region changed but the pin is still at the old place: drag the pin to the new place, type its point, or keep it where it is/);
  assert.equal(canKeepPin(toIllinois, springfield), true, "a spelling fix may keep the pin, by its own button");
  assert.deepEqual(placeErrors({ ...toIllinois, geo: draggedTo(39.80172, -89.64371) }, springfield), [], "moved to the new place");
  assert.match(placeErrors({ ...form, city: "Branson" }, springfield).join(" "), /changed but the pin is still at the old place/);
  assert.match(placeErrors({ ...form, country: "CA" }, springfield).join(" "), /^the country changed but the pin is still at the old place: drag the pin to the new place, or type its point$/, "no keeping: the pin would be in another country");
  assert.equal(canKeepPin({ ...form, country: "CA" }, springfield), false);
  assert.deepEqual(placeErrors({ ...form, city: " Springfield " }, springfield), [], "spaces aren't a change");
  const unplaced = { ...draft, geo: undefined };
  delete unplaced.geo;
  assert.deepEqual(placeErrors({ ...formFrom(unplaced), city: "Lincoln" }, unplaced), [], "no draft pin: the point check asks for one");
});

test("a pin that slipped, less than 1 km from the draft's, is still at the old place: a changed place is refused as if it hadn't moved", () => {
  const springfield: IncidentInput = { ...draft, place: { city: "Springfield", country: "US" }, geo: { lat: 37.21533, lon: -93.29824, precision: "city", source: "geonames", geonames_id: 4409896 } };
  const toIllinois = { ...formFrom(springfield), region: "IL" };
  // An arrow key on the focused pin, or a press that moved a few pixels: about 240 m at the map's zoom, and manual.
  const slipped = { ...toIllinois, geo: draggedTo(37.2175, -93.2982) };
  assert.equal(slipped.geo.source, "manual");
  assert.match(placeErrors(slipped, springfield).join(" "), /^the town or region changed but the pin is still at the old place/);
  assert.match(placeErrors({ ...slipped, region: "", country: "CA" }, springfield).join(" "), /^the country changed but the pin is still at the old place/);
  assert.equal(PIN_SLIP_KM, 1);
  assert.match(placeErrors({ ...toIllinois, geo: draggedTo(37.2243, -93.29824) }, springfield).join(" "), /still at the old place/, "1.0 km north, just under the line");
  assert.deepEqual(placeErrors({ ...toIllinois, geo: draggedTo(37.2253, -93.29824) }, springfield), [], "1.1 km: placed anew");
  assert.deepEqual(placeErrors({ ...formFrom(springfield), geo: draggedTo(37.2175, -93.2982) }, springfield), [], "a slip alone, the place unchanged, is no change of place");
  // The refusal says how far a dragged pin moved, so a deliberate small move isn't told it never happened.
  assert.match(placeErrors(slipped, springfield).join(" "), /still at the old place \(it moved 2\d\d m, which counts as a slip; a typed point always counts\): drag the pin/);
  assert.doesNotMatch(placeErrors(toIllinois, springfield).join(" "), /it moved/, "the draft's own pin didn't move");
});

test("a typed point is never a slip: one under 1 km away across a border is placed, but the draft's own point typed back isn't", () => {
  // Laufenburg, the German town, where the geocoder put the card; the story is Laufenburg AG, across the Rhine.
  const baden: IncidentInput = { ...draft, place: { city: "Laufenburg", country: "DE" }, geo: { lat: 47.5653, lon: 8.0647, precision: "city", source: "geonames" } };
  const toSwitzerland = { ...formFrom(baden), region: "AG", country: "CH" };
  const across = { ...toSwitzerland, geo: draggedTo(47.55985, 8.06225) };
  assert.match(placeErrors(across, baden).join(" "), /^the country changed but the pin is still at the old place \(it moved 6\d\d m, which counts as a slip; a typed point always counts\)/, "dragged there");
  assert.deepEqual(placeErrors(across, baden, { typed: true }), [], "typed there: placed");
  assert.match(placeErrors({ ...toSwitzerland, geo: pointOrDraft(47.5653, 8.0647, baden.geo) }, baden, { typed: true }).join(" "), /^the country changed but the pin is still at the old place: drag/, "the draft's own point, typed back");
});

test("a dragged pin's longitude is wrapped into -180 to 180, and a point back on the draft's is the draft's own", () => {
  assert.equal(draggedTo(-36.85, -185.2).lon, 174.8, "dropped across 180 from the map's centre");
  assert.equal(draggedTo(-16.8, 539.9).lon, 179.9);
  const geo = draft.geo as NonNullable<IncidentInput["geo"]>;
  assert.equal(pointOrDraft(41.25626, -95.94043, geo), geo, "the draft's point keeps its precision, source and GeoNames id");
  assert.equal(pointOrDraft(41.256264, -95.940432, geo), geo, "within the 5 places a point is rounded to");
  assert.deepEqual(pointOrDraft(41.3, -95.94043, geo), draggedTo(41.3, -95.94043));
  assert.deepEqual(pointOrDraft(41.3, -95.9, undefined), draggedTo(41.3, -95.9));
});

test("a latitude the map can't show (beyond 85 degrees N) is refused, as a pair pasted longitude first", () => {
  // Kolkata pasted longitude first.
  assert.match(pointErrors({ lat: "88.36304", lon: "22.56263" }, undefined).join(" "), /^latitude beyond 85° N: the map can't show it\. Was the pair pasted longitude first\?/);
  assert.equal(pointFrom({ lat: "88.36304", lon: "22.56263" }), undefined, "so the pin doesn't jump to a place the map can't show");
  assert.deepEqual(pointFrom({ lat: "85", lon: "39.8" }), { lat: 85, lon: 39.8 });
});

test("a pair pasted longitude first is refused: south of 57 degrees S, or far from the card's pin and much nearer it the other way round", () => {
  // New York pasted longitude first: blank ice in Queen Maud Land. Atlanta, Miami, Boston, San Juan and, now,
  // Buenos Aires do the same.
  for (const [lat, lon] of [["-74.00597", "40.71427"], ["-84.38798", "33.749"], ["-89.64371", "39.80172"], ["-58.38159", "-34.60372"]]) {
    assert.match(pointErrors({ lat: lat as string, lon: lon as string }, undefined).join(" "), /^latitude south of 57° S: no outage is placed there\. Was the pair pasted longitude first\?/, lat);
    assert.equal(pointFrom({ lat: lat as string, lon: lon as string }), undefined, `${lat}: so the pin doesn't jump to Antarctica`);
  }
  assert.deepEqual(pointFrom({ lat: "-54.80191", lon: "-68.30295" }), { lat: -54.80191, lon: -68.30295 }, "Ushuaia");
  assert.deepEqual(pointFrom({ lat: "-56.5", lon: "-68.7" }), { lat: -56.5, lon: -68.7 }, "Chile's Diego Ramirez Islands, as far south as a listed country goes");
  // Paris pasted longitude first lands off Somalia; the other way round, it is the card's place.
  const paris: Geo = { lat: 48.85341, lon: 2.3488, precision: "city", source: "geonames" };
  const reversed = draggedTo(2.35222, 48.85661);
  assert.match(pointErrors({ lat: "2.35222", lon: "48.85661" }, reversed, paris).join(" "), /^the point is far from the card's pin, and much nearer it the other way round: was the pair pasted longitude first\?/);
  assert.deepEqual(pointErrors({ lat: "48.85661", lon: "2.35222" }, draggedTo(48.85661, 2.35222), paris), [], "the right way round");
  assert.deepEqual(pointErrors({ lat: "2.35222", lon: "48.85661" }, reversed), [], "no draft pin to compare with: the bounds are the only check");
  // A pin that is only the region's town (Bradford on Tone and Harton, pinned at London) still gives the paste away:
  // the mirror is far nearer the pin than the point is.
  const london: Geo = { lat: 51.50853, lon: -0.12574, precision: "region", source: "geonames" };
  for (const [lat, lon] of [["-3.1667", "51.0"], ["-1.4256", "54.9848"]]) {
    assert.match(pointErrors({ lat: lat as string, lon: lon as string }, draggedTo(Number(lat), Number(lon)), london).join(" "), /pasted longitude first/, `${lat}, ${lon}`);
  }
  assert.deepEqual(pointErrors({ lat: "51.0", lon: "-3.1667" }, draggedTo(51, -3.1667), london), [], "Bradford on Tone, the right way round");
  // A long move is fine when the other way round isn't near the card's place: Windsor, Colorado to Windsor, Ontario.
  const colorado: Geo = { lat: 40.47748, lon: -104.90136, precision: "city", source: "geonames" };
  assert.deepEqual(pointErrors({ lat: "42.30008", lon: "-83.01654" }, draggedTo(42.30008, -83.01654), colorado), []);
  assert.deepEqual(pointErrors({ lat: "42.30008", lon: "-83.01654" }, draggedTo(42.30008, -83.01654), colorado, { sameCountry: false }), [], "across the border too");
});

test("across a border, a pair pasted longitude first is still refused when its mirror lands within 50 km of the pin", () => {
  // Laufenburg DE's pin, the card moved to Laufenburg AG in Switzerland, its point pasted longitude first: 5,755 km
  // away in the Horn of Africa, the mirror 0.6 km from the pin.
  const baden: Geo = { lat: 47.5653, lon: 8.0647, precision: "city", source: "geonames" };
  const across = { sameCountry: false };
  assert.match(pointErrors({ lat: "8.06225", lon: "47.55985" }, draggedTo(8.06225, 47.55985), baden, across).join(" "), /pasted longitude first/);
  assert.deepEqual(pointErrors({ lat: "47.55985", lon: "8.06225" }, draggedTo(47.55985, 8.06225), baden, across), [], "the right way round");
  // Strasbourg's pin, the story in Kehl across the Rhine: the same.
  const strasbourg: Geo = { lat: 48.58392, lon: 7.74553, precision: "city", source: "geonames" };
  assert.match(pointErrors({ lat: "7.81506", lon: "48.57005" }, draggedTo(7.81506, 48.57005), strasbourg, across).join(" "), /pasted longitude first/);
  // Only within the draft's country does the 5-times-nearer rule apply: a Madrid pin moved to Nairobi isn't a paste.
  const madrid: Geo = { lat: 40.4165, lon: -3.70256, precision: "city", source: "geonames" };
  assert.deepEqual(pointErrors({ lat: "-1.28333", lon: "36.81667" }, draggedTo(-1.28333, 36.81667), madrid, across), []);
});

test("a region that is the new country's own code is cleared: a US card with region VI moved to the Virgin Islands", () => {
  const withVi: FormReference = { ...ref, countries: { ...ref.countries, VI: "U.S. Virgin Islands" } };
  const vi = formFrom({ ...draft, place: { city: "Charlotte Amalie", region: "VI", country: "US" } });
  assert.equal(withCountry(withVi, vi, "VI").region, "");
});
