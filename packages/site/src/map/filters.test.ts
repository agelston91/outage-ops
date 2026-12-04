import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { incidentProps, publishedIncidents, readIncidents } from "@oo/pipeline/build/site-data";
import type { Cause } from "../lib/causes.ts";
import { toCsv } from "./csv.ts";
import type { IncidentCollection } from "./data.ts";
import { defaultFilters, filterCollection, matches } from "./filters.ts";
import type { FilterState } from "./filters.ts";
import { fromQuery, layersFromQuery, toQuery } from "./url.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const referenceDir = here("../../../../data/reference/");
// The site's test data, as the map sees it.
const published = publishedIncidents(readIncidents(here("../../tests/fixtures/data/"), referenceDir));
const fixture: IncidentCollection = {
  type: "FeatureCollection",
  features: published.map((i) => ({ type: "Feature", geometry: { type: "Point", coordinates: [i.geo.lon, i.geo.lat] }, properties: incidentProps(i) })),
};
const agents = JSON.parse(readFileSync(`${referenceDir}/agents.json`, "utf8")) as Record<string, { cause: Cause }>;
const scope = { agentCause: Object.fromEntries(Object.entries(agents).map(([k, v]) => [k, v.cause])) };

const ids = (s: Partial<FilterState>, withScope = true) =>
  filterCollection(fixture, { ...defaultFilters(), ...s }, withScope ? scope : {}).features.map((f) => f.properties.id);

test("the fixture is what these tests expect", () => {
  assert.equal(fixture.features.length, 16);
});

test("toQuery writes the card's example, and fromQuery reads it back", () => {
  const state: FilterState = { ...defaultFilters(), causes: ["animal"], agents: ["squirrel"], from: "2017-01-01", to: "2017-12-31" };
  const qs = toQuery(state);
  assert.equal(qs, "cause=animal&agent=squirrel&from=2017-01-01&to=2017-12-31");
  assert.deepEqual(fromQuery(qs), state);
  assert.deepEqual(fromQuery(`?${qs}`), state);
});

test("every filter survives a round trip through the URL", () => {
  const state: FilterState = {
    causes: ["animal", "weather"],
    agents: ["squirrel", "bird"],
    from: "2016-03-01",
    to: "2018-02-28",
    country: "US",
    region: "WA",
    minCustomers: 1000,
    targets: ["rail", "school"],
    q: "power cut ÄÖ",
    focus: "cs1-0018",
  };
  assert.deepEqual(fromQuery(toQuery(state)), state);
  assert.equal(toQuery(defaultFilters()), "");
  assert.deepEqual(fromQuery(""), defaultFilters());
});

test("fromQuery ignores unknown keys and drops values it can't use", () => {
  const state = fromQuery(
    "utm_source=x&cause=squirrel&cause=animal&cause=animal&agent=Bad Key&agent=bird&from=2017-02-30&to=yesterday" +
      "&country=usa&region=&min_customers=lots&target=rail&q=%20%20&focus=nope",
  );
  assert.deepEqual(state, { ...defaultFilters(), causes: ["animal"], agents: ["bird"], targets: ["rail"] });
  assert.deepEqual(fromQuery("min_customers=0&focus=20181122-e63fb2").minCustomers, 0);
  assert.deepEqual(fromQuery("focus=20181122-e63fb2").focus, "20181122-e63fb2");
});

test("matches: cause", () => {
  assert.deepEqual(ids({ causes: ["weather"] }), ["20170308-1c8ee8"]);
  assert.equal(ids({ causes: ["animal"] }).length, 12);
  assert.equal(ids({}).length, 16, "no causes chosen means every cause");
});

test("matches: animal, scoped to the animals' own cause", () => {
  const squirrels = ["cs1-2271", "cs1-1229", "cs1-0770", "cs1-0767", "cs1-0766", "cs1-0764", "cs1-0018", "cs1-0001"];
  assert.deepEqual(ids({ agents: ["squirrel"] }), squirrels);
  // Squirrels and the windstorm: the animal picker doesn't hide other causes.
  assert.deepEqual(ids({ causes: ["animal", "weather"], agents: ["squirrel"] }).sort(), [...squirrels, "20170308-1c8ee8"].sort());
  // Without the agent-to-cause table, an agent filter is strict.
  assert.deepEqual(ids({ causes: ["animal", "weather"], agents: ["squirrel"] }, false), squirrels);
  assert.deepEqual(ids({ agents: ["bird", "raccoon"] }), ["cs1-0772", "cs1-0711"]);
});

test("matches: from and to, inclusive", () => {
  // 20170101-5b9e2d is known only to its year (T5.1's fixture): the map files it under 1 January.
  assert.deepEqual(ids({ from: "2017-01-01", to: "2017-12-31" }), [
    "20170101-5b9e2d", "cs1-0772", "cs1-0770", "cs1-0767", "cs1-0766", "cs1-0764", "20170308-1c8ee8", "cs1-0711",
  ]);
  assert.deepEqual(ids({ from: "2019-06-21" }), ["cs1-0008", "cs1-0001"]);
  assert.deepEqual(ids({ to: "2009-12-14" }), ["cs1-2438"]);
});

test("the card's URL picks the 2017 squirrels", () => {
  const state = fromQuery("cause=animal&agent=squirrel&from=2017-01-01&to=2017-12-31");
  assert.deepEqual(ids(state), ["cs1-0770", "cs1-0767", "cs1-0766", "cs1-0764"]);
});

test("matches: country and region", () => {
  assert.deepEqual(ids({ country: "FI" }), ["cs1-2271"]);
  assert.deepEqual(ids({ country: "US", region: "WA" }), ["cs1-0764"]);
  assert.deepEqual(ids({ country: "NZ" }), ["20170308-1c8ee8"]);
});

test("matches: minimum customers leaves out the not reported and the not checked", () => {
  assert.deepEqual(ids({ minCustomers: 5000 }), ["cs1-2438", "cs1-0766", "cs1-0764", "20170308-1c8ee8", "cs1-0711"]);
  assert.equal(ids({ minCustomers: 0 }).length, 9, "every incident with a reported count");
});

test("matches: facilities, any of those chosen", () => {
  assert.deepEqual(ids({ targets: ["rail"] }), ["cs1-0008"]);
  assert.deepEqual(ids({ targets: ["library", "rail"] }), ["cs1-1229", "cs1-0008"]);
});

test("matches: text search over title and place, ignoring case and accents", () => {
  assert.deepEqual(ids({ q: "bangor" }), ["cs1-0018"]);
  assert.deepEqual(ids({ q: "suonen" }), ["cs1-2271"], "the place");
  assert.deepEqual(ids({ q: "білка" }), ["cs1-2271"], "Cyrillic, lower case");
  assert.deepEqual(ids({ q: "squirrelly   SITUATION" }), ["cs1-0001"], "every word must match");
  const first = fixture.features[0];
  assert.ok(first);
  assert.ok(matches({ ...first.properties, title: "Apagón en Medellín" }, { ...defaultFilters(), q: "apagon medellin" }));
});

test("focus picks an incident to show without filtering", () => {
  assert.equal(ids({ focus: "cs1-0018" }).length, 16);
});

test("toCsv quotes a title with a comma and quotes, and keeps blank and '-' apart", () => {
  const tricky = fixture.features.map((f) =>
    f.properties.id === "cs1-0018" ? { ...f, properties: { ...f.properties, title: 'Squirrel "hits" a substation, 3,000 lose power' } } : f,
  );
  const csv = toCsv(tricky);
  const [header, ...rows] = csv.trimEnd().split("\n");
  assert.equal(header, "id,date,title,cause,agent,place,lat,lon,customers,duration_min,targets,fire");
  assert.equal(rows.length, 16);
  assert.ok(csv.includes(`cs1-0018,2019-01-16,"Squirrel ""hits"" a substation, 3,000 lose power",animal,squirrel,"Bangor, ME, US",`));
  assert.ok(rows.some((r) => r.startsWith("cs1-2271,") && r.includes(",-,")), "null customers is -");
  assert.ok(csv.includes("traffic_signals"));
});

test("the optional layers: unknown ids and repeats are dropped, and layers goes last with a plain comma", () => {
  assert.deepEqual(layersFromQuery("layers=grid,nope,grid"), ["grid"]);
  assert.deepEqual(layersFromQuery("?cause=animal&layers=nope"), []);
  assert.deepEqual(layersFromQuery("layers=grid&layers=grid"), ["grid"]);
  const state: FilterState = { ...defaultFilters(), causes: ["animal"], agents: ["squirrel"] };
  const qs = toQuery(state, ["grid"]);
  assert.equal(qs, "cause=animal&agent=squirrel&layers=grid");
  assert.ok(qs.endsWith("layers=grid"));
  assert.deepEqual(fromQuery(qs), state);
  assert.deepEqual(layersFromQuery(qs), ["grid"]);
  assert.equal(toQuery(defaultFilters(), ["grid"]), "layers=grid");
  assert.equal(toQuery(state, []), "cause=animal&agent=squirrel");
});
