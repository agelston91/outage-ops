import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { SCALE_LIMITS, measureMapData, measureSite, scaleLine, scaleMarkdown, scaleWarnings } from "../src/build/scale.ts";
import type { MapDataSize, SiteSize } from "../src/build/scale.ts";
import { buildSiteData } from "../src/build/site-data.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const fixture = here("./fixtures/incidents-small/");
const referenceDir = here("../../../data/reference/");
const script = here("../src/build/scale.ts");
const now = new Date("2026-12-01T05:41:00Z");

const tempDir = (name: string) => mkdtempSync(join(tmpdir(), `oo-${name}-`));
const count = (n: number) => n.toLocaleString("en-GB");
async function fixtureBuild(outDir = tempDir("scale-data"), opts: { maxYearBytes?: number } = {}) {
  const summary = await buildSiteData({ dataDir: fixture, outDir, now, referenceDir, ...opts });
  return { summary, outDir };
}
/** Every year file of a build, with its raw and gzipped sizes. */
function yearFiles(outDir: string) {
  return readdirSync(join(outDir, "years")).map((name) => {
    const bytes = readFileSync(join(outDir, "years", name));
    return { file: `years/${name}`, raw: bytes.length, gzip: gzipSync(bytes).length };
  });
}
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const map = (over: Partial<MapDataSize> = {}): MapDataSize => ({ incidents: 0, startFiles: 0, startBytes: 0, startGzip: 0, ...over });
const site = (over: Partial<SiteSize> = {}): SiteSize => ({ distBytes: 0, gridBytes: 0, ...over });

test("measureMapData on the fixture's build: 4 outages, 2 start files, their raw and gzipped sums, and the largest year", async () => {
  const { outDir } = await fixtureBuild();
  const years = yearFiles(outDir);
  assert.equal(years.length, 2);
  const largest = years.reduce((a, b) => (b.gzip > a.gzip ? b : a));
  assert.deepEqual(measureMapData(outDir), {
    incidents: 4,
    startFiles: 2,
    startBytes: sum(years.map((y) => y.raw)),
    startGzip: sum(years.map((y) => y.gzip)),
    largestYear: { file: largest.file, gzip: largest.gzip },
  });
});

test("measureMapData counts the year files index.json lists, and throws when one of them is missing", async () => {
  const { outDir } = await fixtureBuild();
  writeFileSync(join(outDir, "years", "1999.geojson"), "not listed, so not loaded at start");
  assert.equal(measureMapData(outDir).startFiles, 2);
  rmSync(join(outDir, "years", "2019.geojson"));
  assert.throws(() => measureMapData(outDir), /2019\.geojson/);
});

test("scaleWarnings warns from 80% of each limit, naming the measure, its value, the limit and T5.3", () => {
  assert.deepEqual(scaleWarnings(map({ incidents: 39_999 })), []);
  const outages = scaleWarnings(map({ incidents: 40_000 }));
  assert.equal(outages.length, 1);
  assert.match(outages[0] ?? "", /^Outages.*40,000.*50,000.*T5\.3/);

  assert.deepEqual(scaleWarnings(map({ startGzip: 1_677_721 })), []);
  const start = scaleWarnings(map({ startGzip: 1_677_722 }));
  assert.equal(start.length, 1);
  assert.match(start[0] ?? "", /^Year files loaded at start.*1\.6 MB.*\b2 MB\b.*T5\.3/);

  assert.deepEqual(scaleWarnings(map(), site({ buildSeconds: 479 })), []);
  const build = scaleWarnings(map(), site({ buildSeconds: 480 }));
  assert.equal(build.length, 1);
  assert.match(build[0] ?? "", /npm run build.*480 s.*600 s.*T5\.3/);

  assert.deepEqual(scaleWarnings(map(), site({ distBytes: 799_999_999 })), []);
  const dist = scaleWarnings(map(), site({ distBytes: 800_000_000 }));
  assert.equal(dist.length, 1);
  assert.match(dist[0] ?? "", /site.*800,000,000 bytes.*1,000,000,000 bytes.*T5\.3/);

  // Other limits can be passed in.
  assert.equal(scaleWarnings(map({ incidents: 8 }), undefined, { ...SCALE_LIMITS, incidents: 10 }).length, 1);
});

test("scaleLine reads like the card's example and starts 'Map data: 4 outages' on the fixture", async () => {
  const archive = map({ incidents: 2_573, startFiles: 36, startBytes: 946_421, startGzip: 159_802, largestYear: { file: "years/2017.geojson", gzip: 33_414 } });
  assert.equal(
    scaleLine(archive),
    "Map data: 2,573 outages (5% of 50,000); 36 year files loaded at start, 156 KB gzipped (8% of 2 MB); largest 2017, 33 KB",
  );
  const { outDir } = await fixtureBuild();
  assert.ok(scaleLine(measureMapData(outDir)).startsWith("Map data: 4 outages"));
});

test("buildSiteData's year-file warning compares gzipped bytes", async () => {
  const { outDir } = await fixtureBuild();
  const years = yearFiles(outDir);
  const between = Math.max(...years.map((y) => y.gzip));
  assert.ok(between < Math.min(...years.map((y) => y.raw)), "a limit between the gzipped and the raw sizes");
  assert.deepEqual((await fixtureBuild(undefined, { maxYearBytes: between })).summary.warnings, []);
  assert.equal((await fixtureBuild(undefined, { maxYearBytes: 100 })).summary.warnings.length, 2);
});

/** A dist folder like the deploy's: the fixture's build:data output under data/, a page and a grid file (T5.5). */
async function fixtureDist() {
  const dist = tempDir("scale-dist");
  await fixtureBuild(join(dist, "data"));
  writeFileSync(join(dist, "index.html"), "x".repeat(1000));
  mkdirSync(join(dist, "grid"));
  writeFileSync(join(dist, "grid", "power-2026-01-01.pmtiles.gz"), Buffer.alloc(5000));
  const dataBytes = sum(
    readdirSync(join(dist, "data"), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => statSync(join(e.parentPath, e.name)).size),
  );
  return { dist, dataBytes };
}

/** Runs the command with only the GitHub variables given, so a test run inside GitHub Actions never writes to its summary. */
function run(args: string[], env: Record<string, string> = {}) {
  const base: Record<string, string | undefined> = { ...process.env };
  delete base.GITHUB_STEP_SUMMARY;
  delete base.GITHUB_ACTIONS;
  const result = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: { ...base, ...env } });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}
const summaryFile = () => join(tempDir("scale-summary"), "summary.md");
const warningLines = (stdout: string) => stdout.split(/\r?\n/).filter((line) => line.startsWith("::warning"));

test("measureSite counts every file under dist, and the grid files among them", async () => {
  const { dist, dataBytes } = await fixtureDist();
  assert.deepEqual(measureSite(dist), { distBytes: dataBytes + 6000, gridBytes: 5000 });
});

test("the command appends the table to the job summary: the grid row shows its 5,000 bytes and the site row leaves them out", async () => {
  const { dist, dataBytes } = await fixtureDist();
  const summary = summaryFile();
  writeFileSync(summary, "### An earlier step\n");
  const result = run(["--dist", dist], { GITHUB_STEP_SUMMARY: summary, GITHUB_ACTIONS: "true" });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(warningLines(result.stdout), []);
  const text = readFileSync(summary, "utf8");
  assert.ok(text.startsWith("### An earlier step\n"), "appended, not replaced");
  const table = scaleMarkdown(measureMapData(join(dist, "data")), measureSite(dist));
  assert.ok(text.includes(table), "the table");
  assert.ok(result.stdout.includes(table), "printed too");
  const row = (start: string) => text.split("\n").find((line) => line.startsWith(`| ${start}`)) ?? "";
  assert.ok(row("Grid file").includes("| 5,000 bytes |"), row("Grid file"));
  assert.ok(row("Grid file").includes(`| ${count(800_000_000 - dataBytes - 1000)} bytes |`), "its budget: 800,000,000 bytes less the rest");
  assert.ok(row("Site without the grid").includes(`| ${count(dataBytes + 1000)} bytes |`), row("Site without the grid"));
  assert.ok(row("Whole site").includes(`| ${count(dataBytes + 6000)} bytes |`), row("Whole site"));
  for (const start of ["Outages on the map", "Year files loaded at start", "Largest year file", "`npm run build`"]) assert.notEqual(row(start), "", start);
});

test("with --build-seconds 9999 the command prints one escaped ::warning title=Size:: line and still exits 0", async () => {
  const { dist } = await fixtureDist();
  const summary = summaryFile();
  const result = run(["--dist", dist, "--build-seconds", "9999"], { GITHUB_STEP_SUMMARY: summary, GITHUB_ACTIONS: "true" });
  assert.equal(result.status, 0, result.stderr);
  const lines = warningLines(result.stdout);
  assert.equal(lines.length, 1);
  const [line = ""] = lines;
  assert.ok(line.startsWith("::warning title=Size::npm run build"), "the build time");
  // Workflow commands escape % (and line breaks): "1667%" reaches the runner as "1667%25".
  assert.ok(line.includes("%25") && !/%(?!25|0A|0D)/.test(line), "escaped");
  assert.ok(readFileSync(summary, "utf8").includes("| 9,999 s |"));
});

test("the command exits 1 when it can't read data/index.json or a year file the index lists", async () => {
  const { dist } = await fixtureDist();
  rmSync(join(dist, "data", "years", "2018.geojson"));
  assert.equal(run(["--dist", dist]).status, 1);
  rmSync(join(dist, "data", "index.json"));
  const result = run(["--dist", dist], { GITHUB_STEP_SUMMARY: summaryFile(), GITHUB_ACTIONS: "true" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /index\.json/);
});
