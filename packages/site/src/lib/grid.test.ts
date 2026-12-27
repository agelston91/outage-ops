import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { laggingNote, readGridInfo, regionName } from "./grid.ts";

const FILE = "power-2026-12-04.pmtiles";
function publicDir(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "oo-site-grid-"));
  mkdirSync(join(dir, "grid"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, "grid", name), text);
  return dir;
}
const manifest = (extra: object = {}) => JSON.stringify({ file: FILE, asOf: "2026-12-01", bytes: 10, source: "Geofabrik", ...extra });

test("readGridInfo gives the file, its date, its release and its source", () => {
  const dir = publicDir({ "manifest.json": manifest(), [FILE]: "0123456789" });
  assert.deepEqual(readGridInfo(dir, "/oo-test/"), { url: `/oo-test/grid/${FILE}`, asOf: "2026-12-01", tag: "grid-2026-12-04", source: "Geofabrik" });
});

test("readGridInfo prefers the deployed <file>.gz to <file>", () => {
  const dir = publicDir({ "manifest.json": manifest(), [FILE]: "0123456789", [`${FILE}.gz`]: "0123456789" });
  assert.equal(readGridInfo(dir, "/")?.url, `/grid/${FILE}.gz`);
});

test("readGridInfo gives undefined for a missing manifest, a missing file or a wrong size", () => {
  assert.equal(readGridInfo(publicDir({ [FILE]: "0123456789" }), "/"), undefined);
  assert.equal(readGridInfo(publicDir({ "manifest.json": manifest() }), "/"), undefined);
  assert.equal(readGridInfo(publicDir({ "manifest.json": manifest(), [FILE]: "012345678" }), "/"), undefined);
  assert.equal(readGridInfo(publicDir({ "manifest.json": manifest(), [`${FILE}.gz`]: "01234567890" }), "/"), undefined);
  assert.equal(readGridInfo(mkdtempSync(join(tmpdir(), "oo-site-nogrid-")), "/"), undefined);
});

test("readGridInfo gives undefined for a manifest naming another file or no date", () => {
  assert.equal(readGridInfo(publicDir({ "manifest.json": manifest({ file: "../secret.pmtiles" }), [FILE]: "0123456789" }), "/"), undefined);
  assert.equal(readGridInfo(publicDir({ "manifest.json": manifest({ asOf: "soon" }), [FILE]: "0123456789" }), "/"), undefined);
  assert.equal(readGridInfo(publicDir({ "manifest.json": manifest({ asOf: "2026-02-30" }), [FILE]: "0123456789" }), "/"), undefined);
  const impossible = "power-2026-13-01.pmtiles";
  assert.equal(readGridInfo(publicDir({ "manifest.json": manifest({ file: impossible }), [impossible]: "0123456789" }), "/"), undefined);
});

// From 21 December 2026: Canada as its 13 provinces and territories (19 extracts), and a region Geofabrik stopped
// updating taken at its own day, listed in the manifest's lagging.
const PROVINCES = ["alberta", "british-columbia", "manitoba", "new-brunswick", "newfoundland-and-labrador", "northwest-territories", "nova-scotia", "nunavut", "ontario", "prince-edward-island", "quebec", "saskatchewan", "yukon"];
const extracts = ["us-midwest", "us-northeast", "us-pacific", "us-south", "us-west", "puerto-rico", ...PROVINCES].map((id) => ({ id, url: `https://download.geofabrik.de/north-america/${id}-261220.osm.pbf`, md5: "0".repeat(32), timestamp: "2026-12-20T21:21:02Z" }));

test("readGridInfo reads a manifest of 19 extracts with a lagging region, and names it", () => {
  const dir = publicDir({ "manifest.json": manifest({ asOf: "2026-12-20", extracts, lagging: [{ id: "yukon", asOf: "2026-12-01" }] }), [FILE]: "0123456789" });
  const grid = readGridInfo(dir, "/");
  assert.deepEqual(grid?.lagging, [{ name: "Yukon", asOf: "2026-12-01" }]);
  assert.equal(grid?.asOf, "2026-12-20");
  assert.equal(laggingNote(grid!), " (Yukon's as of 1 December 2026, Geofabrik's newest file for it)");
  const plain = readGridInfo(publicDir({ "manifest.json": manifest({ extracts }), [FILE]: "0123456789" }), "/");
  assert.equal("lagging" in (plain ?? {}), false);
  assert.equal(laggingNote(plain!), "");
});

test("two lagging regions are both named; a lagging list that isn't the build's form gives no grid", () => {
  const two = readGridInfo(publicDir({ "manifest.json": manifest({ lagging: [{ id: "yukon", asOf: "2026-12-01" }, { id: "northwest-territories", asOf: "2026-12-10" }] }), [FILE]: "0123456789" }), "/");
  assert.equal(laggingNote(two!), " (Yukon's as of 1 December 2026, and Northwest Territories' as of 10 December 2026, Geofabrik's newest files for them)");
  for (const lagging of [[{ id: "yukon", asOf: "soon" }], [{ id: "<b>", asOf: "2026-12-01" }], "yukon", []]) {
    assert.equal(readGridInfo(publicDir({ "manifest.json": manifest({ lagging }), [FILE]: "0123456789" }), "/"), undefined, JSON.stringify(lagging));
  }
});

test("regionName: a region's id as its name", () => {
  assert.deepEqual(
    ["yukon", "newfoundland-and-labrador", "prince-edward-island", "us-west", "puerto-rico"].map(regionName),
    ["Yukon", "Newfoundland and Labrador", "Prince Edward Island", "US West", "Puerto Rico"],
  );
});
