// The power-grid layer's build (docs/PLAN.md T5.5), with a fake Exec: no network and no osmium or tippecanoe.
// grid-tools.test.ts runs the real tools (OO_GRID_TOOLS=1, CI's grid job).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildGrid } from "../src/grid/build.ts";
import type { Exec } from "../src/grid/build.ts";
import { GRID_KINDS, checkExtractUrl, loadGridConfig, parseVoltage, readFeatures, toGridFeature } from "../src/grid/features.ts";
import type { GridConfig, OsmFeature } from "../src/grid/features.ts";

const fixtures = fileURLToPath(new URL("./fixtures/grid/", import.meta.url));
const cfg = { lowMinzoom: 10, kinds: [...GRID_KINDS] };
const line = (props: Record<string, string>): OsmFeature => ({
  type: "Feature",
  geometry: { type: "LineString", coordinates: [[-97.8, 38.5], [-97.4, 38.5]] },
  properties: props,
});
const square: OsmFeature["geometry"] = {
  type: "MultiPolygon",
  coordinates: [[[[-97.455, 38.445], [-97.445, 38.445], [-97.445, 38.455], [-97.455, 38.455], [-97.455, 38.445]]]],
};

test("parseVoltage reads OSM's volts as kV, the highest of a list, and nothing else", () => {
  assert.equal(parseVoltage("345000"), 345);
  assert.equal(parseVoltage("230000;69000"), 230);
  assert.equal(parseVoltage("13800"), 13.8);
  assert.equal(parseVoltage("medium"), undefined);
  assert.equal(parseVoltage(""), undefined);
  assert.equal(parseVoltage("0"), undefined);
  assert.equal(parseVoltage(undefined), undefined);
});

test("a 345 kV line keeps only its kind and voltage, at zoom 0", () => {
  const f = toGridFeature(line({ power: "line", voltage: "345000", name: "Test 345 kV line", operator: "Test Power", ref: "L100" }), cfg);
  assert.deepEqual(f?.properties, { kind: "line", kv: 345 });
  assert.deepEqual(f?.tippecanoe, { minzoom: 0 });
  assert.equal(JSON.stringify(f).includes("Test"), false);
});

test("minzooms follow the voltage; a line without one and a minor line get lowMinzoom", () => {
  const z = (props: Record<string, string>) => toGridFeature(line(props), cfg)?.tippecanoe.minzoom;
  assert.equal(z({ power: "line", voltage: "200000" }), 0);
  assert.equal(z({ power: "cable", voltage: "138000" }), 4);
  assert.equal(z({ power: "line", voltage: "69000" }), 5);
  assert.equal(z({ power: "line", voltage: "34500" }), 6);
  assert.equal(z({ power: "line", voltage: "12470" }), 9);
  assert.equal(z({ power: "line", voltage: "4160" }), 10);
  assert.equal(z({ power: "line" }), 10);
  assert.equal(z({ power: "minor_line", voltage: "12470" }), 10);
  assert.equal(toGridFeature(line({ power: "minor_line" }), { ...cfg, lowMinzoom: 12 })?.tippecanoe.minzoom, 12);
});

test("a substation area becomes one point at the centre of its box; plants show from zoom 6", () => {
  const sub = toGridFeature({ type: "Feature", geometry: square, properties: { power: "substation", voltage: "345000;138000", name: "S" } }, cfg);
  assert.deepEqual(sub, { type: "Feature", geometry: { type: "Point", coordinates: [-97.45, 38.45] }, properties: { kind: "substation", kv: 345 }, tippecanoe: { minzoom: 6 } });
  const small = toGridFeature({ type: "Feature", geometry: square, properties: { power: "substation", voltage: "115000" } }, cfg);
  assert.equal(small?.tippecanoe.minzoom, 9);
  const plant = toGridFeature({ type: "Feature", geometry: square, properties: { power: "plant" } }, cfg);
  assert.deepEqual(plant?.properties, { kind: "plant" });
  assert.equal(plant?.tippecanoe.minzoom, 6);
});

test("towers, generators, busbars, bays, kinds left out and the wrong geometry give nothing", () => {
  const point: OsmFeature = { type: "Feature", geometry: { type: "Point", coordinates: [-97.6, 38.5] }, properties: { power: "tower" } };
  assert.equal(toGridFeature(point, cfg), undefined);
  assert.equal(toGridFeature({ ...point, properties: { power: "generator" } }, cfg), undefined);
  assert.equal(toGridFeature(line({ power: "line", line: "busbar", voltage: "345000" }), cfg), undefined);
  assert.equal(toGridFeature(line({ power: "line", line: "bay" }), cfg), undefined);
  assert.equal(toGridFeature(line({ power: "minor_line" }), { ...cfg, kinds: ["line", "cable", "substation", "plant"] }), undefined);
  assert.equal(toGridFeature({ ...point, properties: { power: "substation" } }, cfg), undefined, "a substation node, not an area");
  assert.equal(toGridFeature(line({ power: "substation" }), cfg), undefined, "a substation's outline as a line");
  assert.equal(toGridFeature({ type: "Feature", geometry: square, properties: { power: "line" } }, cfg), undefined);
});

test("readFeatures reads osmium's lines that start with RS; the fixture gives one of each kind and nothing named", async () => {
  const features: OsmFeature[] = [];
  for await (const f of readFeatures(join(fixtures, "features.geojsonseq"))) features.push(f);
  const lines = readFileSync(join(fixtures, "features.geojsonseq"), "utf8").split("\n").filter(Boolean);
  assert.ok(lines.every((l) => l.startsWith("\u001e")));
  assert.equal(features.length, lines.length);
  const kept = features.map((f) => toGridFeature(f, cfg)).filter((f) => f !== undefined);
  assert.deepEqual(kept.map((f) => f.properties.kind).sort(), ["cable", "line", "minor_line", "plant", "substation"]);
  assert.equal(JSON.stringify(kept).match(/Test|name|operator|ref/), null);
});

test("checkExtractUrl allows only https .osm.pbf links on the two OpenStreetMap hosts", () => {
  checkExtractUrl("https://download.geofabrik.de/north-america/canada/canada-latest.osm.pbf");
  checkExtractUrl("https://download.openstreetmap.fr/extracts/north-america/canada.osm.pbf");
  assert.throws(() => checkExtractUrl("https://example.com/us.osm.pbf"), /only OpenStreetMap extracts/);
  assert.throws(() => checkExtractUrl("http://download.geofabrik.de/north-america/canada/canada-latest.osm.pbf"), /only OpenStreetMap extracts/);
  assert.throws(() => checkExtractUrl("https://download.geofabrik.de.example.com/x.osm.pbf"), /only OpenStreetMap extracts/);
  assert.throws(() => checkExtractUrl("https://download.geofabrik.de/north-america/canada/canada-latest.osm.pbf.md5"), /only OpenStreetMap extracts/);
});

test("config/grid.json loads, with every extract on an OpenStreetMap host", () => {
  const config = loadGridConfig();
  assert.deepEqual(config.sources.map((s) => s.name), ["Geofabrik", "OpenStreetMap France"]);
  assert.equal(config.maxzoom, 13);
  assert.equal(config.lowMinzoom, 10);
  assert.deepEqual(config.kinds, [...GRID_KINDS]);
  assert.ok(config.maxBytes > 0 && config.maxBytes <= 800_000_000 && config.maxBytes % 10_000_000 === 0);
});

// ---- buildGrid, with a fake Exec ----

const TEST_CONFIG: GridConfig = {
  sources: [
    {
      name: "Geofabrik",
      regions: [
        { id: "us-west", url: "https://download.geofabrik.de/north-america/us-west/us-west-latest.osm.pbf" },
        { id: "canada", url: "https://download.geofabrik.de/north-america/canada/canada-latest.osm.pbf" },
      ],
    },
    {
      name: "OpenStreetMap France",
      regions: [
        { id: "us-west", url: "https://download.openstreetmap.fr/extracts/north-america/us-west.osm.pbf" },
        { id: "canada", url: "https://download.openstreetmap.fr/extracts/north-america/canada.osm.pbf" },
      ],
    },
  ],
  maxzoom: 13,
  lowMinzoom: 10,
  kinds: [...GRID_KINDS],
  maxBytes: 10_000,
};
const NOW = new Date("2026-12-04T09:15:30.250Z");
const md5 = (s: string | Buffer) => createHash("md5").update(s).digest("hex");
const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const out = (args: string[]) => args[args.indexOf("-o") + 1]!;

type Fake = { exec: Exec; calls: [string, string[]][]; events: string[] };
function fakeTools(opts: { workDir: string; badMd5?: (url: string) => boolean; tilesBytes?: number; timestamp?: string }): Fake {
  const calls: [string, string[]][] = [];
  const events: string[] = [];
  const exec: Exec = async (cmd, args) => {
    calls.push([cmd, args]);
    const url = args.at(-1)!;
    if (args[0] === "--version") return cmd === "osmium" ? { stdout: "osmium version 1.19.0\nlibosmium version 2.22.0\n", stderr: "" } : { stdout: "", stderr: "tippecanoe v2.53.0\n" };
    if (cmd === "curl" && args.includes("-I")) return { stdout: "HTTP/1.1 307 Temporary Redirect\r\nContent-Length: 273\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\n", stderr: "" };
    if (cmd === "curl" && url.endsWith(".md5")) {
      if (opts.badMd5?.(url)) throw new Error("curl: (22) The requested URL returned error: 404");
      return { stdout: `${md5(`extract of ${url.slice(0, -4)}`)}  file.osm.pbf\n`, stderr: "" };
    }
    if (cmd === "curl") {
      const others = readdirSync(opts.workDir).filter((f) => f.endsWith("-extract.osm.pbf"));
      events.push(`download ${url} with ${others.length} other extracts on disk`);
      writeFileSync(out(args), `extract of ${url}`);
      return { stdout: "", stderr: "" };
    }
    if (cmd === "osmium" && args[0] === "fileinfo") return { stdout: `${opts.timestamp ?? "2026-12-03T21:21:02Z"}\n`, stderr: "" };
    if (cmd === "osmium" && args[0] === "tags-filter") {
      events.push(`filter ${out(args)}`);
      writeFileSync(out(args), "filtered");
      return { stdout: "", stderr: "" };
    }
    if (cmd === "osmium" && args[0] === "merge") {
      writeFileSync(out(args), "merged power data");
      return { stdout: "", stderr: "" };
    }
    if (cmd === "osmium" && args[0] === "export") {
      copyFileSync(join(fixtures, "features.geojsonseq"), out(args));
      return { stdout: "", stderr: "" };
    }
    if (cmd === "tippecanoe") {
      const bytes = Buffer.alloc(opts.tilesBytes ?? 2048);
      Buffer.from("PMTiles\u0003").copy(bytes);
      writeFileSync(out(args), bytes);
      return { stdout: "", stderr: "" };
    }
    throw new Error(`unexpected ${cmd} ${args.join(" ")}`);
  };
  return { exec, calls, events };
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), "oo-grid-"));
  return { workDir: join(root, "work"), outDir: join(root, "out") };
}
const plenty = async () => 100 * 1024 ** 3;

test("buildGrid takes the regions one at a time, deleting each extract before the next download", async () => {
  const dirs = setup();
  const fake = fakeTools({ workDir: dirs.workDir });
  const manifest = await buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "OutageOps/test" });
  assert.deepEqual(fake.events, [
    "download https://download.geofabrik.de/north-america/us-west/us-west-latest.osm.pbf with 0 other extracts on disk",
    `filter ${join(dirs.workDir, "filtered", "us-west.osm.pbf")}`,
    "download https://download.geofabrik.de/north-america/canada/canada-latest.osm.pbf with 0 other extracts on disk",
    `filter ${join(dirs.workDir, "filtered", "canada.osm.pbf")}`,
  ]);
  assert.deepEqual(readdirSync(dirs.workDir).filter((f) => f.endsWith("-extract.osm.pbf")), []);
  assert.equal(manifest.source, "Geofabrik");
  for (const [cmd, args] of fake.calls.filter(([c]) => c === "curl")) {
    assert.equal(cmd, "curl");
    assert.deepEqual(args.slice(args.indexOf("-A"), args.indexOf("-A") + 2), ["-A", "OutageOps/test"]);
    assert.ok(args.includes("--proto") && args[args.indexOf("--proto") + 1] === "=https");
  }
  const filter = fake.calls.find(([c, a]) => c === "osmium" && a[0] === "tags-filter")![1];
  assert.ok(filter.includes("-t"));
  assert.equal(filter.at(-1), "nwr/power=line,minor_line,cable,substation,plant");
});

test("too little free disk stops the build before any download", async () => {
  const dirs = setup();
  const fake = fakeTools({ workDir: dirs.workDir });
  await assert.rejects(
    buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: async () => 1000 + 1024 ** 3 - 1, userAgent: "x" }),
    /Not enough disk for us-west/,
  );
  assert.deepEqual(fake.events, []);
});

test("a .md5 that fails twice moves every region to the second source, and the manifest names it", async () => {
  const dirs = setup();
  const fake = fakeTools({ workDir: dirs.workDir, badMd5: (url) => url.includes("geofabrik") && url.includes("canada") });
  const manifest = await buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" });
  assert.equal(manifest.source, "OpenStreetMap France");
  assert.deepEqual(manifest.extracts.map((e) => e.url), TEST_CONFIG.sources[1]!.regions.map((r) => r.url));
  const md5Calls = fake.calls.filter(([c, a]) => c === "curl" && a.at(-1)!.endsWith("canada-latest.osm.pbf.md5"));
  assert.equal(md5Calls.length, 2, "tried twice");
});

test("tippecanoe gets -r1 and the ODbL credit, and none of the options that drop features quietly", async () => {
  const dirs = setup();
  const fake = fakeTools({ workDir: dirs.workDir });
  await buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" });
  const args = fake.calls.find(([c, a]) => c === "tippecanoe" && a[0] !== "--version")![1];
  assert.ok(args.includes("-r1"));
  assert.ok(args.includes("-z13"));
  assert.deepEqual(args.slice(args.indexOf("-l"), args.indexOf("-l") + 2), ["-l", "power"]);
  assert.match(args[args.indexOf("--attribution") + 1]!, /openstreetmap\.org\/copyright.*ODbL/);
  for (const flag of ["-as", "-pd", "-pf", "-pk"]) assert.equal(args.some((a) => a.startsWith(flag)), false, flag);
  const exported = fake.calls.find(([c, a]) => c === "osmium" && a[0] === "export")![1];
  const exportConfig = JSON.parse(readFileSync(exported[exported.indexOf("-c") + 1]!, "utf8"));
  assert.equal(exportConfig.format_options.print_record_separator, false);
  assert.deepEqual(exportConfig.area_tags, ["power=substation", "power=plant"]);
  assert.deepEqual(exportConfig.include_tags, ["power", "voltage", "line"]);
});

test("a result over maxBytes throws", async () => {
  const dirs = setup();
  const fake = fakeTools({ workDir: dirs.workDir, tilesBytes: 10_001 });
  await assert.rejects(buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" }), /over maxBytes \(10000\)/);
});

test("the files carry the date, and the manifest's sizes and SHA-256s match them", async () => {
  const dirs = setup();
  const fake = fakeTools({ workDir: dirs.workDir });
  const manifest = await buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" });
  assert.deepEqual(readdirSync(dirs.outDir).sort(), ["manifest.json", "power-2026-12-04.osm.pbf", "power-2026-12-04.pmtiles"]);
  const tiles = readFileSync(join(dirs.outDir, manifest.file));
  const pbf = readFileSync(join(dirs.outDir, manifest.pbf.file));
  assert.equal(manifest.bytes, tiles.length);
  assert.equal(manifest.sha256, sha256(tiles));
  assert.deepEqual(manifest.pbf, { file: "power-2026-12-04.osm.pbf", bytes: pbf.length, sha256: sha256(pbf) });
  assert.equal(manifest.built, "2026-12-04T09:15:30Z");
  assert.equal(manifest.asOf, "2026-12-03");
  assert.deepEqual(manifest.tools, { osmium: "1.19.0", tippecanoe: "2.53.0" });
  assert.deepEqual(manifest.counts, { line: 1, minor_line: 1, cable: 1, substation: 1, plant: 1 });
  assert.deepEqual(JSON.parse(readFileSync(join(dirs.outDir, "manifest.json"), "utf8")), manifest);
});

test("with from, the build reads the local files: no request, nothing deleted, and the build's date when there's no timestamp", async () => {
  const dirs = setup();
  const fake = fakeTools({ workDir: dirs.workDir, timestamp: "" });
  const config: GridConfig = { ...TEST_CONFIG, sources: [{ name: "Test fixture", regions: [{ id: "region", url: TEST_CONFIG.sources[0]!.regions[0]!.url }] }] };
  const manifest = await buildGrid({ config, ...dirs, now: NOW, from: fixtures, exec: fake.exec, freeBytes: plenty, userAgent: "x" });
  assert.equal(fake.calls.some(([c]) => c === "curl"), false);
  assert.ok(existsSync(join(fixtures, "region.osm")));
  assert.equal(manifest.source, "Test fixture");
  assert.equal(manifest.asOf, "2026-12-04");
  assert.deepEqual(manifest.extracts, [{ id: "region", url: config.sources[0]!.regions[0]!.url, md5: md5(readFileSync(join(fixtures, "region.osm"))), timestamp: "2026-12-04T00:00:00Z" }]);
});
