// The grid build with the real osmium and tippecanoe (docs/PLAN.md T5.5). Runs only with OO_GRID_TOOLS=1: CI's grid
// job installs the tools from apt, runs it and uploads what it wrote (OO_GRID_OUT), which is the site's e2e fixture
// (packages/site/tests/fixtures/grid/). Neither tool installs on Windows.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildGrid, defaultExec, mergeExtracts } from "../src/grid/build.ts";
import { GRID_KINDS, readFeatures } from "../src/grid/features.ts";
import type { GridConfig } from "../src/grid/features.ts";

const fixtures = fileURLToPath(new URL("./fixtures/grid/", import.meta.url));
const enabled = process.env.OO_GRID_TOOLS === "1";

/** The fixture as the one region; its URL is never fetched (from). */
const CONFIG: GridConfig = {
  source: "Test fixture (region.osm)",
  regions: [{ id: "region", url: "https://download.geofabrik.de/test/region.osm.pbf" }],
  maxzoom: 13,
  lowMinzoom: 10,
  kinds: [...GRID_KINDS],
  maxBytes: 1_000_000,
};

test("the real tools turn region.osm into a manifest with one of each kind and a PMTiles version 3 file", { skip: !enabled && "needs OO_GRID_TOOLS=1 (osmium and tippecanoe)" }, async () => {
  const outDir = process.env.OO_GRID_OUT ? resolve(process.env.OO_GRID_OUT) : join(mkdtempSync(join(tmpdir(), "oo-grid-tools-")), "out");
  const workDir = mkdtempSync(join(tmpdir(), "oo-grid-work-"));
  const manifest = await buildGrid({ config: CONFIG, workDir, outDir, now: new Date(), from: fixtures, userAgent: "OutageOps/test" });
  assert.deepEqual(manifest.counts, { line: 1, minor_line: 1, cable: 1, substation: 1, plant: 1 });
  const head = readFileSync(join(outDir, manifest.file)).subarray(0, 8);
  assert.equal(head.subarray(0, 7).toString("latin1"), "PMTiles");
  assert.equal(head[7], 3);
  assert.match(manifest.tools.osmium, /^1\.\d+/);
  assert.match(manifest.tools.tippecanoe, /^2\.\d+/);
});

test("features.geojsonseq is osmium's own export of region.osm", { skip: !enabled && "needs OO_GRID_TOOLS=1 (osmium)" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "oo-grid-export-"));
  const actual = join(dir, "features.geojsonseq");
  await defaultExec("osmium", ["export", "-O", "-f", "geojsonseq", "-o", actual, join(fixtures, "region.osm")]);
  if (process.env.OO_GRID_OUT) writeFileSync(join(resolve(process.env.OO_GRID_OUT), "..", "features.geojsonseq"), readFileSync(actual));
  const read = async (file: string) => {
    const lines: string[] = [];
    for await (const f of readFeatures(file)) lines.push(JSON.stringify(f));
    return lines.sort();
  };
  assert.deepEqual(await read(join(fixtures, "features.geojsonseq")), await read(actual));
});

test("border objects in regions from two days: osmium merge keeps both versions, and mergeExtracts keeps the current ones and nothing less", { skip: !enabled && "needs OO_GRID_TOOLS=1 (osmium)" }, async () => {
  // Geofabrik cuts with whole ways, so w100 is in both regions' files: version 2 in the current one, version 1 in the
  // one Geofabrik stopped updating (Yukon, December 2026); the substation n40 too. r500, a plant across the border, is
  // in both, its member w501 only in the lagging region. border-lagging2.osm is older still.
  const dir = mkdtempSync(join(tmpdir(), "oo-grid-border-"));
  const current = join(fixtures, "border-current.osm");
  const lagging = join(fixtures, "border-lagging.osm");
  const older = join(fixtures, "border-lagging2.osm");
  const opl = async (file: string) =>
    (await defaultExec("osmium", ["cat", "-f", "opl", file])).stdout
      .split("\n")
      .filter(Boolean)
      .map((l) => l.split(" ").slice(0, 2).join(" "));
  // What a plain merge does (its manual: "all versions will appear in the output"): both versions of w100 and n40.
  const plain = join(dir, "plain.osm.pbf");
  await defaultExec("osmium", ["merge", "-O", "-o", plain, current, lagging]);
  const both = await opl(plain);
  assert.deepEqual(both.filter((l) => /^(w100|n40) /.test(l)), ["n40 v1", "n40 v2", "w100 v1", "w100 v2"]);
  // mergeExtracts, the two-lagging chain: each object once, the freshest copy, and nothing lost (w501, the plant's
  // member only the lagging region has, stays: removeid -I takes each object's own id, not those it refers to).
  const out = join(dir, "merged.osm.pbf");
  await mergeExtracts(defaultExec, [current], [{ id: "lagging", path: lagging }, { id: "lagging2", path: older }], dir, out);
  assert.deepEqual(await opl(out), [
    ...["n1 v1", "n2 v1", "n3 v1", "n10 v1", "n11 v1", "n12 v1", "n20 v1", "n21 v1", "n30 v1", "n31 v1", "n32 v1", "n33 v1", "n40 v2", "n60 v1", "n61 v1", "n70 v1", "n71 v1"],
    ...["w100 v2", "w200 v1", "w201 v1", "w300 v1", "w501 v1", "w502 v1", "w600 v2", "w700 v1"],
    "r500 v1",
  ]);
  const exported = join(dir, "merged.geojsonseq");
  await defaultExec("osmium", ["export", "-O", "-f", "geojsonseq", "-o", exported, out]);
  const features: { type: string; coordinates: unknown }[] = [];
  for await (const f of readFeatures(exported)) features.push(f.geometry);
  assert.deepEqual(features.map((f) => f.type).sort(), ["LineString", "LineString", "LineString", "LineString", "LineString", "LineString", "MultiPolygon", "Point"], "six lines, w100 and w600 once each; the plant whole; the substation once");
  const lines = features.filter((f) => f.type === "LineString").map((f) => f.coordinates as number[][]);
  assert.ok(lines.some((c) => c.length === 3 && c[2]?.[0] === -119.8), "w100 as the current region has it, on to n3");
  assert.deepEqual(features.find((f) => f.type === "Point")?.coordinates, [-123.1, 62], "n40 where the current region has it");
});
