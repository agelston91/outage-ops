import assert from "node:assert/strict";
import { test } from "node:test";
import type { OfficialData, Oe417Props } from "@oo/pipeline/build/official";
import { defaultFilters } from "./filters.ts";
import type { FilterState } from "./filters.ts";
import { addOfficialLayer, officialBadges, officialEventsFor, officialPopupHtml } from "./official.ts";
import { gridBeforeLayer } from "./grid-style.ts";
import { doeFigure } from "../lib/official.ts";
import { OPTIONAL_LAYERS, fromQuery, layersFromQuery, toQuery } from "./url.ts";

const ev = (id: string, over: Partial<Oe417Props>): Oe417Props => ({
  id,
  year: 2019,
  began: "2019-01-12",
  area: "Missouri: Jackson County; Kansas: Johnson County;",
  states: ["MO", "KS"],
  event_type: "Severe Weather",
  cause: "weather",
  outage: true,
  demand_mw: null,
  customers: null,
  incidents: [],
  ...over,
});
const anchor = (lat: number, lon: number) => ({ lat, lon, name: "Somewhere", geonames_id: 1 });
const data: OfficialData = {
  years: [2019],
  retrievedOn: { "2019": "2026-12-04" },
  anchors: { MO: anchor(38.5, -92.2), KS: anchor(38.4, -97.2), TX: anchor(30.9, -97.5), PR: anchor(18.2, -66.4) },
  events: [
    ev("oe417-20190112-aaaaaa", {}),
    ev("oe417-20190301-bbbbbb", { began: "2019-03-01", area: "Texas:", states: ["TX"], event_type: "Transmission Interruption", cause: "equipment" }),
    ev("oe417-20190401-cccccc", { began: "2019-04-01", area: "Texas:", states: ["TX"], outage: false }),
    ev("oe417-20190501-dddddd", { began: "2019-05-01", area: "Puerto Rico:", states: ["PR"] }),
    ev("oe417-20190601-eeeeee", { began: "2019-06-01", area: "WECC", states: [] }),
    ev("oe417-00000000-ffffff", { area: "Texas:", states: ["TX"], began: undefined }),
  ],
};
const counts = (s: Partial<FilterState>) => Object.fromEntries(officialBadges(data, { ...defaultFilters(), ...s }).badges.features.map((f) => [f.properties.code, f.properties.count]));

test("officialBadges: a two-state event in both badges; only placed, dated outages; at the anchor", () => {
  assert.deepEqual(counts({}), { KS: 1, MO: 1, PR: 1, TX: 1 });
  const f = officialBadges(data, defaultFilters()).badges.features.find((x) => x.properties.code === "MO");
  assert.deepEqual(f?.geometry.coordinates, [-92.2, 38.5]);
  assert.equal(f?.properties.label, "MO 1");
});

test("officialBadges follows the date, region and cause filters; a country outside DOE's gives no badges and says why", () => {
  assert.deepEqual(counts({ from: "2019-02-01" }), { PR: 1, TX: 1 });
  assert.deepEqual(counts({ to: "2019-01-31" }), { KS: 1, MO: 1 });
  assert.deepEqual(counts({ country: "US", region: "TX" }), { TX: 1 });
  assert.deepEqual(counts({ country: "US" }), { KS: 1, MO: 1, TX: 1 });
  assert.deepEqual(counts({ country: "PR" }), { PR: 1 });
  assert.deepEqual(counts({ causes: ["equipment"] }), { TX: 1 });
  assert.deepEqual(counts({ agents: ["squirrel"], minCustomers: 999999, q: "nothing" }), { KS: 1, MO: 1, PR: 1, TX: 1 }, "the other filters don't apply");
  const ca = officialBadges(data, { ...defaultFilters(), country: "CA" });
  assert.deepEqual(ca.badges.features, []);
  assert.match(ca.note ?? "", /only the United States and its territories/);
  assert.equal(officialBadges(data, defaultFilters()).note, undefined);
});

test("officialPopupHtml shows DOE's text as text, links each row and its incidents", () => {
  const hostile = ev("oe417-20190112-999999", { area: "<script>alert(1)</script>", event_type: `<img src=x onerror="alert(2)">`, customers: 52000, incidents: ["cs1-0018"] });
  const html = officialPopupHtml("MO", [hostile], "/oo/");
  assert.ok(!html.includes("<script>") && !html.includes("<img"));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(html.includes('href="/oo/official/2019/#oe417-20190112-999999"'));
  assert.ok(html.includes('href="/oo/incident/cs1-0018/"'));
  assert.ok(html.includes("customers 52,000"));
  assert.deepEqual(officialEventsFor(data, defaultFilters(), "TX").map((e) => e.id), ["oe417-20190301-bbbbbb"]);
});

test("the layers in the address: official before grid, unknown names dropped, and the filters unchanged", () => {
  assert.deepEqual([...OPTIONAL_LAYERS], ["official", "grid"]);
  const state: FilterState = { ...defaultFilters(), causes: ["animal"], from: "2019-01-01" };
  const qs = toQuery(state, ["official"]);
  assert.match(qs, /&layers=official$/);
  assert.deepEqual(layersFromQuery(qs), ["official"]);
  assert.deepEqual(layersFromQuery("layers=grid,official,nope"), ["official", "grid"]);
  assert.equal(toQuery(state, ["grid", "official"]).endsWith("layers=official,grid"), true);
  assert.deepEqual(fromQuery(qs), state);
});

test("DOE's words show where it gave a figure that isn't one number: pages and popup", () => {
  assert.equal(doeFigure(null, "MW", "Approx. 18,500 MW, in MISO area:"), "Approx. 18,500 MW, in MISO area:");
  assert.equal(doeFigure(null, "MW"), "Unknown");
  assert.equal(doeFigure(18500, "MW"), "18,500 MW");
  assert.equal(doeFigure(500, "MW", "500-1000"), "500 MW (DOE: 500-1000)");
  const html = officialPopupHtml("MI", [ev("oe417-20030814-aaaaaa", { states: ["MI"], customers: null, customers_text: "93,000 at peak <b>133,000</b> cumulative" })], "/");
  assert.ok(html.includes("customers 93,000 at peak &lt;b&gt;133,000&lt;/b&gt; cumulative"));
});

test("the Animals filter shows no badges and says why: DOE's types never name an animal", () => {
  const animals = officialBadges(data, { ...defaultFilters(), causes: ["animal"] });
  assert.deepEqual(animals.badges.features, []);
  assert.match(animals.note ?? "", /DOE's reports name no animals or vehicles/);
  assert.equal(officialBadges(data, { ...defaultFilters(), causes: ["animal", "weather"] }).note, undefined);
});

test("a click on a news dot or cluster over a badge stays the dot's; on a badge alone it opens the badge's popup", () => {
  const handlers = new Map<string, (e: unknown) => void>();
  let under: unknown[] = [];
  const map = {
    getSource: () => undefined,
    addSource: () => undefined,
    hasImage: () => true,
    addImage: () => undefined,
    getLayer: (id: string) => id !== "nope",
    addLayer: () => undefined,
    on: (type: string, layer: string, fn: (e: unknown) => void) => handlers.set(`${type} ${layer}`, fn),
    queryRenderedFeatures: () => under,
    getCanvas: () => ({ style: {} }),
  };
  const opened: string[] = [];
  addOfficialLayer(map as never, { type: "FeatureCollection", features: [] }, { onClick: (code) => opened.push(code) });
  const click = handlers.get("click oe417-badges") as (e: unknown) => void;
  const e = { point: { x: 1, y: 2 }, lngLat: { lng: -92, lat: 38 }, features: [{ properties: { code: "MO" } }] };
  under = [{ layer: { id: "incident-points" } }];
  click(e);
  assert.deepEqual(opened, []);
  under = [];
  click(e);
  assert.deepEqual(opened, ["MO"]);
});

test("gridBeforeLayer: the grid goes below DOE's badges, which are below the dots, whichever came first", () => {
  const layers = [
    { id: "background", type: "background" },
    { id: "oe417-badges", type: "symbol", source: "oe417-badges" },
    { id: "incident-clusters", type: "circle", source: "incidents" },
  ];
  assert.equal(gridBeforeLayer(layers), "oe417-badges");
  assert.equal(gridBeforeLayer(layers.filter((l) => l.id !== "oe417-badges")), "incident-clusters");
  assert.equal(gridBeforeLayer([{ id: "labels", type: "symbol", source: "openmaptiles" }, ...layers]), "labels", "the basemap's labels first");
});
