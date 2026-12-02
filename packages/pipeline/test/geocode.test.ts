import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadReference } from "@oo/schema";
import type { Geo } from "@oo/schema";
import { download, installFrom, readZipEntry } from "../src/geo/download.ts";
import { loadGazetteer } from "../src/geo/gazetteer.ts";
import { geocode, parseOverrides } from "../src/geo/geocode.ts";
import { normalizeName } from "../src/geo/names.ts";

const fixture = fileURLToPath(new URL("./fixtures/geonames-mini/", import.meta.url));
const ref = loadReference(fileURLToPath(new URL("../../../data/reference/", import.meta.url)));
const gz = loadGazetteer(fixture, ref.regions);
const HEADER = "city,region,country,lat,lon,precision,note\n";

function near(geo: Geo | undefined, lat: number, lon: number) {
  assert.ok(geo, "expected a point");
  assert.ok(Math.abs(geo.lat - lat) <= 0.05 && Math.abs(geo.lon - lon) <= 0.05, `${geo.lat},${geo.lon} is not near ${lat},${lon}`);
}

test("names compare without accents or case, with Saint/Fort/Mount and no trailing County/Township/Twp", () => {
  assert.equal(normalizeName("Saint-Jérôme"), "saint jerome");
  assert.equal(normalizeName("St. Petersburg"), "saint petersburg");
  assert.equal(normalizeName("St Petersburg"), normalizeName("Saint Petersburg"));
  assert.equal(normalizeName("Ft Myers"), "fort myers");
  assert.equal(normalizeName("Mt. Pleasant"), "mount pleasant");
  assert.equal(normalizeName("Champaign County"), "champaign");
  assert.equal(normalizeName("Lower Merion Twp"), "lower merion");
  assert.equal(normalizeName("Groß-Umstadt"), "gross umstadt");
});

test("Columbia, SC, US → 34.00, -81.03, city precision, high", () => {
  const r = geocode({ city: "Columbia", region: "SC", country: "US" }, gz, []);
  near(r.geo, 34.0, -81.03);
  assert.equal(r.geo?.precision, "city");
  assert.equal(r.geo?.source, "geonames");
  assert.equal(r.geo?.geonames_id, 4575352);
  assert.equal(r.confidence, "high");
});

test("a place comes with its time zone, for the local date of a story about it", () => {
  assert.equal(geocode({ city: "Omaha", region: "NE", country: "US" }, gz, []).timeZone, "America/Chicago");
  assert.equal(geocode({ region: "ON", country: "CA" }, gz, []).timeZone, "America/Toronto", "a region gives its largest place's zone");
  assert.equal(geocode({ country: "US" }, gz, []).timeZone, "America/New_York", "a country gives its capital's zone");
  assert.equal(geocode({ city: "Nowhere", country: "ZZ" }, gz, []).timeZone, undefined);
});

test("Omaha, NE, US → 41.26, -95.94", () => {
  near(geocode({ city: "Omaha", region: "NE", country: "US" }, gz, []).geo, 41.26, -95.94);
});

test("St Petersburg, FL, US → Saint Petersburg, 27.77, -82.68", () => {
  const r = geocode({ city: "St Petersburg", region: "FL", country: "US" }, gz, []);
  near(r.geo, 27.77, -82.68);
  assert.equal(r.candidates[0]?.name, "St. Petersburg");
});

test("Toronto, ON, CA → 43.70, -79.42, by postal code or by name", () => {
  near(geocode({ city: "Toronto", region: "ON", country: "CA" }, gz, []).geo, 43.7, -79.42);
  near(geocode({ city: "Toronto", region: "Ontario", country: "CA" }, gz, []).geo, 43.7, -79.42);
});

test("GeoNames alternate names count", () => {
  const line = readFileSync(join(fixture, "cities500.txt"), "utf8").split("\n").find((l) => l.startsWith("5074472\t"));
  const alternate = line
    ?.split("\t")[3]
    ?.split(",")
    .find((a) => /^[A-Za-z ]+$/.test(a) && normalizeName(a) !== "omaha");
  assert.ok(alternate, "the fixture's Omaha line has a Latin alternate name");
  assert.equal(geocode({ city: alternate, region: "NE", country: "US" }, gz, []).geo?.geonames_id, 5074472);
});

test("Bewer, ME, US (a typo for Brewer) → the region, low, 'city not found'", () => {
  const r = geocode({ city: "Bewer", region: "ME", country: "US" }, gz, []);
  assert.equal(r.geo?.precision, "region");
  assert.equal(r.confidence, "low");
  assert.match(r.reason, /city not found/);
  near(r.geo, 43.66, -70.26);
});

test("Springfield, MO and Springfield, IL are different points; with no region, the most populous, medium", () => {
  const mo = geocode({ city: "Springfield", region: "MO", country: "US" }, gz, []);
  const il = geocode({ city: "Springfield", region: "IL", country: "US" }, gz, []);
  assert.notDeepEqual(mo.geo, il.geo);
  near(mo.geo, 37.22, -93.3);
  near(il.geo, 39.8, -89.64);
  const either = geocode({ city: "Springfield", country: "US" }, gz, []);
  assert.equal(either.confidence, "medium");
  assert.equal(either.geo?.geonames_id, 4409896);
  assert.equal(either.candidates.length, 2);
});

test("no city and no region → the capital, country precision, low", () => {
  const r = geocode({ country: "US" }, gz, []);
  near(r.geo, 38.9, -77.04);
  assert.equal(r.geo?.precision, "country");
  assert.equal(r.confidence, "low");
});

test("an unknown country → confidence none and no point", () => {
  const r = geocode({ city: "Columbia", country: "XX" }, gz, []);
  assert.equal(r.confidence, "none");
  assert.equal(r.geo, undefined);
});

test("an overrides row for Bewer, ME, US always wins, high", () => {
  const overrides = parseOverrides(`${HEADER}bewer,me,us,44.79674,-68.76142,city,typo for Brewer\n`);
  const r = geocode({ city: "Bewer", region: "ME", country: "US" }, gz, overrides);
  assert.deepEqual(r.geo, { lat: 44.79674, lon: -68.76142, precision: "city", source: "override" });
  assert.equal(r.confidence, "high");
  assert.match(r.reason, /typo for Brewer/);
});

test("the overrides file rejects 0,0, a bad precision and a bad header", () => {
  assert.throws(() => parseOverrides(`${HEADER}Nowhere,,US,0,0,city,\n`), /0,0/);
  assert.throws(() => parseOverrides(`${HEADER}Nowhere,,US,1,2,street,\n`), /precision/);
  assert.throws(() => parseOverrides("place,lat,lon\n"), /header/);
  assert.deepEqual(parseOverrides(HEADER), []);
});

test("geo:download unzips cities500 and records a VERSION, from local files or the network", async () => {
  const fromLocal = mkdtempSync(join(tmpdir(), "oo-geonames-"));
  installFrom(fixture, fromLocal, "2026-12-01");
  const expected = readFileSync(join(fixture, "cities500.txt"), "utf8");
  assert.equal(readFileSync(join(fromLocal, "cities500.txt"), "utf8"), expected);
  assert.ok(existsSync(join(fromLocal, "admin1CodesASCII.txt")) && existsSync(join(fromLocal, "countryInfo.txt")));
  assert.match(readFileSync(join(fromLocal, "VERSION"), "utf8"), /installed: 2026-12-01/);

  const fromNetwork = mkdtempSync(join(tmpdir(), "oo-geonames-"));
  const requested: string[] = [];
  const fakeFetch = async (url: string) => {
    requested.push(url);
    const body = readFileSync(join(fixture, url.split("/").pop() as string));
    return {
      ok: true,
      status: 200,
      headers: { get: (h: string) => (h.toLowerCase() === "last-modified" ? "Tue, 01 Dec 2026 03:00:00 GMT" : null) },
      arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
    };
  };
  await download(fromNetwork, "2026-12-01", fakeFetch);
  assert.deepEqual(requested.sort(), [
    "https://download.geonames.org/export/dump/admin1CodesASCII.txt",
    "https://download.geonames.org/export/dump/cities500.zip",
    "https://download.geonames.org/export/dump/countryInfo.txt",
  ]);
  assert.equal(readFileSync(join(fromNetwork, "cities500.txt"), "utf8"), expected);
  assert.match(readFileSync(join(fromNetwork, "VERSION"), "utf8"), /cities500\.zip\s+[0-9a-f]{64}\s+Tue, 01 Dec 2026/);
  assert.throws(() => readZipEntry(Buffer.from("not a zip"), "cities500.txt"), /zip/);
});
