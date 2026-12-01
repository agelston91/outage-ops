import assert from "node:assert/strict";
import { test } from "node:test";
import { loadYears } from "./data.ts";

const year = (y: number) => ({
  type: "FeatureCollection",
  features: [{ type: "Feature", geometry: { type: "Point", coordinates: [0, 1] }, properties: { id: `cs1-${y}` } }],
});

test("loadYears fetches each year once, in the order given, under the site's base", async () => {
  const fetched: string[] = [];
  globalThis.fetch = (async (url: string) => {
    fetched.push(url);
    const y = Number(/(\d{4})\.geojson$/.exec(url)?.[1]);
    return new Response(JSON.stringify(year(y)), { status: 200 });
  }) as typeof fetch;

  const first = await loadYears([2016, 2017], "/oo/");
  assert.deepEqual(first.features.map((f) => f.properties.id), ["cs1-2016", "cs1-2017"]);
  const second = await loadYears([2017, 2018], "/oo/");
  assert.deepEqual(second.features.map((f) => f.properties.id), ["cs1-2017", "cs1-2018"]);
  assert.deepEqual(fetched, ["/oo/data/years/2016.geojson", "/oo/data/years/2017.geojson", "/oo/data/years/2018.geojson"]);
});

test("a year that fails to load is fetched again next time", async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls++;
    return calls === 1 ? new Response("", { status: 503 }) : new Response(JSON.stringify(year(1999)), { status: 200 });
  }) as typeof fetch;
  await assert.rejects(loadYears([1999], "/x/"), /HTTP 503/);
  assert.equal((await loadYears([1999], "/x/")).features.length, 1);
  assert.equal(calls, 2);
});
