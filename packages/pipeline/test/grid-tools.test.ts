// The grid build with the real osmium and tippecanoe (docs/PLAN.md T5.5). Runs only with OO_GRID_TOOLS=1: CI's grid
// job installs the tools from apt, runs it and uploads what it wrote (OO_GRID_OUT), which is the site's e2e fixture
// (packages/site/tests/fixtures/grid/). Neither tool installs on Windows.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildGrid, defaultExec } from "../src/grid/build.ts";
import { GRID_KINDS, readFeatures } from "../src/grid/features.ts";
import type { GridConfig } from "../src/grid/features.ts";

const fixtures = fileURLToPath(new URL("./fixtures/grid/", import.meta.url));
const enabled = process.env.OO_GRID_TOOLS === "1";

/** The fixture as one region of one source; its URL is never fetched (from). */
const CONFIG: GridConfig = {
  sources: [{ name: "Test fixture (region.osm)", regions: [{ id: "region", url: "https://download.geofabrik.de/test/region.osm.pbf" }] }],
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
