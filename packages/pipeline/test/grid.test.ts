// The power-grid layer's build (docs/PLAN.md T5.5), with a fake Exec: no network and no osmium or tippecanoe.
// grid-tools.test.ts runs the real tools (OO_GRID_TOOLS=1, CI's grid job).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { DOWNLOAD_TRIES, ExecError, MAX_LAGGING, MAX_LAG_DAYS, MD5_TRIES, PLAN_RETRY_MINUTES, PLAN_TRIES, assembleGrid, buildGrid, buildRegion, checkOutDir, parsePlan, planGrid, runMain } from "../src/grid/build.ts";
import type { Exec, GridManifest, GridPlan } from "../src/grid/build.ts";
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
  assert.equal(parseVoltage("115 kV"), undefined);
  assert.equal(parseVoltage("-345000"), undefined);
  assert.equal(parseVoltage("9".repeat(400)), undefined, "Infinity, written as null");
  assert.equal(parseVoltage("1247000"), undefined, "1,247 kV: a 12.47 kV line written wrong");
  assert.equal(parseVoltage("1200001"), undefined);
  assert.equal(parseVoltage("1200000"), 1200);
  assert.equal(parseVoltage("99999999;500000"), 500, "an impossible part is ignored, not the list");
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

test("checkExtractUrl allows only https .osm.pbf links on Geofabrik's host: OpenStreetMap France is no longer a source", () => {
  checkExtractUrl("https://download.geofabrik.de/north-america/canada/canada-latest.osm.pbf");
  assert.throws(() => checkExtractUrl("https://download.openstreetmap.fr/extracts/north-america/canada.osm.pbf"), /only OpenStreetMap extracts/);
  assert.throws(() => checkExtractUrl("https://example.com/us.osm.pbf"), /only OpenStreetMap extracts/);
  assert.throws(() => checkExtractUrl("http://download.geofabrik.de/north-america/canada/canada-latest.osm.pbf"), /only OpenStreetMap extracts/);
  assert.throws(() => checkExtractUrl("https://download.geofabrik.de.example.com/x.osm.pbf"), /only OpenStreetMap extracts/);
  assert.throws(() => checkExtractUrl("https://download.geofabrik.de/north-america/canada/canada-latest.osm.pbf.md5"), /only OpenStreetMap extracts/);
});

/** Canada's 13 provinces and territories, as Geofabrik names them (21 December 2026). */
const PROVINCES = ["alberta", "british-columbia", "manitoba", "new-brunswick", "newfoundland-and-labrador", "northwest-territories", "nova-scotia", "nunavut", "ontario", "prince-edward-island", "quebec", "saskatchewan", "yukon"];
test("config/grid.json loads: one source, Geofabrik, and its 19 regions, Canada as its provinces and territories", () => {
  const config = loadGridConfig();
  assert.equal(config.source, "Geofabrik");
  assert.deepEqual(config.regions.map((r) => r.id), ["us-midwest", "us-northeast", "us-pacific", "us-south", "us-west", "puerto-rico", ...PROVINCES]);
  // Each in its own folder: the address without it answers 301 (21 December 2026).
  for (const id of PROVINCES) assert.equal(config.regions.find((r) => r.id === id)?.url, `https://download.geofabrik.de/north-america/canada/${id}/${id}-latest.osm.pbf`);
  assert.equal(config.maxzoom, 13);
  assert.equal(config.lowMinzoom, 10);
  assert.deepEqual(config.kinds, [...GRID_KINDS]);
  assert.ok(config.maxBytes > 0 && config.maxBytes <= 800_000_000 && config.maxBytes % 10_000_000 === 0);
});

// ---- buildGrid, with a fake Exec ----

const TEST_CONFIG: GridConfig = {
  source: "Geofabrik",
  regions: [
    { id: "us-west", url: "https://download.geofabrik.de/north-america/us-west/us-west-latest.osm.pbf" },
    { id: "canada", url: "https://download.geofabrik.de/north-america/canada/canada-latest.osm.pbf" },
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
type FakeOptions = {
  workDir: string;
  /** The .md5 request for this extract fails. */
  badMd5?: (url: string) => boolean;
  /** The .md5 for this extract names another checksum. */
  wrongSum?: (url: string) => boolean;
  /** The .md5 for this extract holds no checksum. */
  emptySum?: (url: string) => boolean;
  /** Where Geofabrik's -latest link redirects (default: its dated file, over http, on the same host). */
  redirect?: (url: string) => string;
  /** curl's whole output (headers, then -w's line) for a HEAD request of this URL, instead of the default. */
  head?: (url: string) => string | undefined;
  /** The extract download fails with this curl exit code. */
  downloadExit?: number;
  /** osmium tags-filter fails. */
  filterFails?: boolean;
  tilesBytes?: number;
  /** The extracts' replication timestamp, or one for each file osmium fileinfo reads. */
  timestamp?: string | ((file: string) => string);
  /** Each extract download and tippecanoe last until this settles; a download writes part of its file first. */
  slow?: (step: "download" | "tippecanoe") => Promise<void>;
  /** This try of this extract's download breaks off (curl exit 18), after a few more bytes. */
  drops?: (url: string, n: number) => boolean;
  /** This try of this extract's download fails with this curl exit and message, after `bytes` more bytes (3 by default). */
  curlFails?: (url: string, n: number) => { exit: number; say: string; bytes?: number } | undefined;
  /** This try of this extract's .md5 fails with this curl exit and message; `pin` is the address curl was held to. */
  md5Fails?: (url: string, n: number, pin?: string) => { exit: number; say: string } | undefined;
  /** What getent ahosts prints for a host, or an error; HOSTS by default. */
  ahosts?: string | Error;
  /** The connect test to this address: the HTTP status it answers, or curl's failure (by default refused). */
  connects?: (ip: string) => number | { exit: number; say: string };
  /** This try of a HEAD request of this URL fails with this curl exit and message. */
  headFails?: (url: string, n: number) => { exit: number; say: string } | undefined;
  /** What tippecanoe writes to stderr, line by line. */
  tippecanoeSays?: string[];
};
/** The address curl is held to by --resolve <host>:443:<ip>, if any. */
const pinOf = (args: string[]) => (args.includes("--resolve") ? /^download\.geofabrik\.de:443:(.+)$/.exec(args[args.indexOf("--resolve") + 1]!)?.[1] : undefined);
/** getent ahosts' form: a line for each address and socket type. */
const HOSTS = ["2001:db8::1", "192.0.2.1", "192.0.2.2"].flatMap((ip) => ["STREAM download.geofabrik.de", "DGRAM", "RAW"].map((kind) => `${ip.padEnd(15)} ${kind}\n`)).join("");
/** The -w value the build gives a HEAD request: the final status and redirect address on a line after the headers. */
const HEAD_FORMAT = "\\n%{http_code} %{redirect_url}";
/** Geofabrik's -latest links answer 307 with an http Location for the dated file; its dated files and OSM France's answer 200. */
const dated = (url: string) => url.replace("-latest.osm.pbf", "-261203.osm.pbf").replace("https://", "http://");
function fakeTools(opts: FakeOptions): Fake {
  const calls: [string, string[]][] = [];
  const events: string[] = [];
  const downloads = new Map<string, number>();
  const tries = new Map<string, number>();
  const nth = (key: string) => tries.set(key, (tries.get(key) ?? 0) + 1).get(key) as number;
  const exec: Exec = async (cmd, args, options) => {
    calls.push([cmd, args]);
    const url = args.at(-1)!;
    if (args[0] === "--version") return cmd === "osmium" ? { stdout: "osmium version 1.19.0\nlibosmium version 2.22.0\n", stderr: "" } : { stdout: "", stderr: "tippecanoe v2.53.0\n" };
    if (cmd === "getent") {
      events.push(`getent ${args.join(" ")}`);
      if (opts.ahosts instanceof Error) throw opts.ahosts;
      return { stdout: opts.ahosts ?? HOSTS, stderr: "" };
    }
    if (cmd === "curl" && args.includes("-I") && args.includes("--resolve")) {
      const ip = pinOf(args)!;
      events.push(`connect ${ip}`);
      const answer = opts.connects?.(ip) ?? { exit: 7, say: `Failed to connect to download.geofabrik.de port 443` };
      if (typeof answer !== "number") throw new ExecError(`curl -sS failed: curl: (${answer.exit}) ${answer.say}`, answer.exit);
      return { stdout: `HTTP/1.1 ${answer} X\r\n\r\n\n${answer}`, stderr: "" };
    }
    if (cmd === "curl" && args.includes("-I")) {
      // The status line exists only because of -w: a fake that printed it anyway would test nothing.
      if (args[args.indexOf("-w") + 1] !== HEAD_FORMAT) throw new Error(`a HEAD request without -w ${HEAD_FORMAT}`);
      events.push(`head ${url}`);
      const headFails = opts.headFails?.(url, nth(`head ${url}`));
      if (headFails) throw new ExecError(`curl -sS failed: curl: (${headFails.exit}) ${headFails.say}`, headFails.exit);
      const scripted = opts.head?.(url);
      if (scripted !== undefined) return { stdout: scripted, stderr: "" };
      if (url.endsWith("-latest.osm.pbf")) {
        const location = (opts.redirect ?? dated)(url);
        return { stdout: `HTTP/1.1 307 Temporary Redirect\r\nLocation: ${location}\r\nContent-Length: 273\r\n\r\n\n307 ${location}`, stderr: "" };
      }
      return { stdout: "HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\n\n200 ", stderr: "" };
    }
    if (cmd === "curl" && url.endsWith(".md5")) {
      const file = url.slice(0, -4);
      const md5Fails = opts.md5Fails?.(file, nth(`md5 ${file}`), pinOf(args));
      if (md5Fails) throw new ExecError(`curl -fsSL failed: curl: (${md5Fails.exit}) ${md5Fails.say}`, md5Fails.exit);
      if (opts.badMd5?.(file)) throw new ExecError("curl -fsSL failed: curl: (22) The requested URL returned error: 404", 22);
      if (opts.emptySum?.(file)) return { stdout: "<html>Not a checksum</html>\n", stderr: "" };
      const body = opts.wrongSum?.(file) ? "something else" : `extract of ${file}`;
      return { stdout: `${md5(body)}  file.osm.pbf\n`, stderr: "" };
    }
    if (cmd === "curl") {
      const others = existsSync(opts.workDir) ? readdirSync(opts.workDir).filter((f) => f.endsWith("-extract.osm.pbf")) : [];
      events.push(`download ${url} with ${others.length} other extracts on disk`);
      if (opts.slow) {
        writeFileSync(out(args), "half");
        await opts.slow("download");
      }
      const n = (downloads.get(url) ?? 0) + 1;
      downloads.set(url, n);
      const body = `extract of ${url}`;
      const fails: { exit: number; say: string; bytes?: number } | undefined = opts.curlFails?.(url, n) ?? (opts.drops?.(url, n) ? { exit: 18, say: "transfer closed with outstanding read data remaining" } : undefined);
      if (fails) {
        // curl -C - goes on from what is there; without it, a try starts again.
        const have = args.includes("-C") && existsSync(out(args)) ? readFileSync(out(args), "utf8").length : 0;
        writeFileSync(out(args), body.slice(0, have + (fails.bytes ?? 3)));
        throw new ExecError(`curl -fsSL failed: curl: (${fails.exit}) ${fails.say}`, fails.exit);
      }
      writeFileSync(out(args), body);
      if (opts.downloadExit !== undefined) throw new ExecError("curl -fsSL failed: curl: (23) Failure writing output to destination", opts.downloadExit);
      return { stdout: "", stderr: "" };
    }
    if (cmd === "osmium" && args[0] === "fileinfo") return { stdout: `${typeof opts.timestamp === "function" ? opts.timestamp(url) : (opts.timestamp ?? "2026-12-03T21:21:02Z")}\n`, stderr: "" };
    if (cmd === "osmium" && args[0] === "tags-filter") {
      if (opts.filterFails) throw new Error("osmium tags-filter failed: No space left on device");
      events.push(`filter ${out(args)}`);
      writeFileSync(out(args), "filtered");
      return { stdout: "", stderr: "" };
    }
    if (cmd === "osmium" && args[0] === "merge") {
      events.push(`merge ${args.slice(args.indexOf("-o") + 2).map((p) => p.split(/[\\/]/).at(-1)).join(" ")}`);
      writeFileSync(out(args), "merged power data");
      return { stdout: "", stderr: "" };
    }
    if (cmd === "osmium" && args[0] === "removeid") {
      const name = (p: string) => p.split(/[\\/]/).at(-1);
      events.push(`removeid ${name(args[args.indexOf("-I") + 1]!)}'s objects from ${name(url)}`);
      writeFileSync(out(args), "trimmed");
      return { stdout: "", stderr: "" };
    }
    if (cmd === "osmium" && args[0] === "export") {
      copyFileSync(join(fixtures, "features.geojsonseq"), out(args));
      return { stdout: "", stderr: "" };
    }
    if (cmd === "tippecanoe") {
      for (const line of opts.tippecanoeSays ?? []) options?.onStderrLine?.(line);
      if (opts.slow) await opts.slow("tippecanoe");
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
/** A sleep that only notes how long it was asked for, and a clock that moves only by those sleeps. */
const naps = () => {
  const asked: number[] = [];
  return { asked, sleep: async (ms: number) => void asked.push(ms), clock: () => asked.reduce((a, b) => a + b, 0) };
};

const GF = "https://download.geofabrik.de/north-america";
test("buildGrid resolves every region's dated file first, then takes the regions one at a time over https", async () => {
  const dirs = setup();
  const fake = fakeTools({ workDir: dirs.workDir });
  const manifest = await buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "OutageOps/test" });
  assert.deepEqual(fake.events, [
    `head ${GF}/us-west/us-west-latest.osm.pbf`,
    `head ${GF}/us-west/us-west-261203.osm.pbf`,
    `head ${GF}/canada/canada-latest.osm.pbf`,
    `head ${GF}/canada/canada-261203.osm.pbf`,
    `download ${GF}/us-west/us-west-261203.osm.pbf with 0 other extracts on disk`,
    `filter ${join(dirs.workDir, "filtered", "us-west.osm.pbf")}`,
    `download ${GF}/canada/canada-261203.osm.pbf with 0 other extracts on disk`,
    `filter ${join(dirs.workDir, "filtered", "canada.osm.pbf")}`,
    "merge us-west.osm.pbf canada.osm.pbf",
  ]);
  assert.deepEqual(readdirSync(dirs.workDir).filter((f) => f.endsWith("-extract.osm.pbf")), []);
  assert.equal(manifest.source, "Geofabrik");
  assert.deepEqual(manifest.extracts.map((e) => e.url), [`${GF}/us-west/us-west-261203.osm.pbf`, `${GF}/canada/canada-261203.osm.pbf`]);
  const md5s = fake.calls.filter(([c, a]) => c === "curl" && a.at(-1)!.endsWith(".md5")).map(([, a]) => a.at(-1));
  assert.deepEqual(md5s, [`${GF}/us-west/us-west-261203.osm.pbf.md5`, `${GF}/canada/canada-261203.osm.pbf.md5`]);
  for (const [, args] of fake.calls.filter(([c]) => c === "curl")) {
    assert.deepEqual(args.slice(args.indexOf("-A"), args.indexOf("-A") + 2), ["-A", "OutageOps/test"]);
    assert.equal(args[args.indexOf("--proto") + 1], "=https");
    assert.ok(args.at(-1)!.startsWith("https://"), args.at(-1));
    if (args.includes("-I")) assert.equal(args.includes("-L"), false, "a HEAD request never follows a redirect itself");
    else assert.equal(args[args.indexOf("--proto-redir") + 1], "=https");
  }
  const filter = fake.calls.find(([c, a]) => c === "osmium" && a[0] === "tags-filter")![1];
  assert.ok(filter.includes("-t"));
  assert.equal(filter.at(-1), "nwr/power=line,minor_line,cable,substation,plant");
});

test("a redirect to another host stops the build before anything is downloaded", async () => {
  const dirs = setup();
  const elsewhere = (url: string) => dated(url).replace("download.geofabrik.de", "download.openstreetmap.fr");
  const fake = fakeTools({ workDir: dirs.workDir, redirect: elsewhere });
  await assert.rejects(buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" }), /redirects to another host \(download\.openstreetmap\.fr\)/);
  assert.equal(fake.events.some((e) => e.startsWith("download")), false);
});

const head = (status: string, headers: string[]) => `HTTP/1.1 ${status}\r\n${headers.map((h) => `${h}\r\n`).join("")}\r\n`;

test("a HEAD request answered 503 is made again after 30 s, without curl's own --retry, and reads the size from the answer that worked", async () => {
  const dirs = setup();
  const { asked, sleep } = naps();
  let busy = 0;
  const once = (url: string) => (url.endsWith("us-west-261203.osm.pbf") && busy++ === 0 ? `${head("503 Service Unavailable", ["Content-Length: 299"])}\n503 ` : undefined);
  const fake = fakeTools({ workDir: dirs.workDir, head: once });
  const { lines, log } = logger();
  const plan = await planGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", sleep, log });
  assert.deepEqual(plan.regions.map((r) => r.size), [1000, 1000]);
  assert.deepEqual(asked, [30_000]);
  assert.equal(fake.events.filter((e) => e === `head ${GF}/us-west/us-west-261203.osm.pbf`).length, 2);
  assert.ok(stages(lines).includes(`the HEAD request of ${GF}/us-west/us-west-261203.osm.pbf failed (HTTP 503, try 1 of 5); trying again in N s`), stages(lines).join("\n"));
  for (const [cmd, args] of fake.calls) if (cmd === "curl" && args.includes("-I")) assert.equal(args.includes("--retry"), false, args.join(" "));
});

test("a relative Location is followed on the same host, over https", async () => {
  const dirs = setup();
  const relative = (url: string) =>
    url.endsWith("-latest.osm.pbf") ? `${head("302 Found", [`Location: ${new URL(dated(url)).pathname}`])}\n302 ${dated(url)}` : undefined;
  const fake = fakeTools({ workDir: dirs.workDir, head: relative });
  const manifest = await buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" });
  assert.equal(manifest.source, "Geofabrik");
  assert.equal(manifest.extracts[0]!.url, `${GF}/us-west/us-west-261203.osm.pbf`);
});

test("a redirect with no Location, a redirect loop and a 404 each stop the build at the plan, with no second source to try", async () => {
  const cases: [string, (url: string) => string | undefined, number, RegExp][] = [
    ["no Location", () => `${head("307 Temporary Redirect", [])}\n307 `, 1, /answered 307/],
    ["a loop", (url) => `${head("302 Found", [`Location: ${url}`])}\n302 ${url}`, 4, /too many redirects/],
    ["a 404", () => `${head("404 Not Found", ["Content-Length: 9"])}\n404 `, 1, /answered 404/],
  ];
  for (const [what, script, heads, message] of cases) {
    const dirs = setup();
    const fake = fakeTools({ workDir: dirs.workDir, head: script });
    await assert.rejects(buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" }), message);
    assert.equal(fake.events.filter((e) => e.startsWith("head ")).length, heads, what);
    assert.equal(fake.events.some((e) => e.startsWith("download")), false, what);
  }
});

test("regions whose -latest is a day ahead use the newest day every region has, Geofabrik keeping a week of them", async () => {
  const dirs = setup();
  // Geofabrik is part way through 4 December's: us-west has moved on, canada hasn't.
  const fake = fakeTools({ workDir: dirs.workDir, redirect: (url) => dated(url).replace(url.includes("us-west") ? "261203" : "@", "261204") });
  const { lines, log } = logger();
  const plan = await planGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", log });
  assert.deepEqual([plan.date, plan.regions.map((r) => r.url)], ["261203", [`${GF}/us-west/us-west-261203.osm.pbf`, `${GF}/canada/canada-261203.osm.pbf`]]);
  assert.ok(stages(lines).includes("us-west: 261204's file is newer than another region's; using 261203's, the newest day every region has"), stages(lines).join("\n"));
});

test("the plan fails when no day is common to every region, or a -latest link names no day", async () => {
  const gone = setup();
  const head404 = (url: string) => (url.endsWith("us-west-261203.osm.pbf") ? `${head("404 Not Found", ["Content-Length: 9"])}\n404 ` : undefined);
  let fake = fakeTools({ workDir: gone.workDir, redirect: (url) => dated(url).replace(url.includes("us-west") ? "261203" : "@", "261204"), head: head404 });
  await assert.rejects(planGrid({ config: TEST_CONFIG, ...gone, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" }), /no day every region has: us-west has no file for 261203 \(the HEAD request answered 404\)/);
  const undated = setup();
  fake = fakeTools({ workDir: undated.workDir, head: (url) => (url.endsWith("canada-latest.osm.pbf") ? "HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\n\n200 " : undefined) });
  await assert.rejects(planGrid({ config: TEST_CONFIG, ...undated, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" }), /canada's link answered with a file, not a redirect to a dated one, so its day isn't known/);
});

test("a disk that fills during the download (curl exit 23) stops the build", async () => {
  const dirs = setup();
  const fake = fakeTools({ workDir: dirs.workDir, downloadExit: 23 });
  await assert.rejects(buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" }), /disk filled/);
  assert.deepEqual(readdirSync(dirs.workDir).filter((f) => f.endsWith("-extract.osm.pbf")), [], "the partial file is deleted");
});

test("a checksum that doesn't match deletes the extract and downloads it again from the start; twice stops the build", async () => {
  const dirs = setup();
  const fake = fakeTools({ workDir: dirs.workDir, wrongSum: (url) => url.includes("us-west") });
  await assert.rejects(buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" }), /us-west: checksum/);
  assert.equal(fake.events.filter((e) => e.startsWith(`download ${GF}/us-west/`)).length, 2);
  assert.equal(fake.events.some((e) => e.startsWith("filter")), false, "nothing filtered from the bad download");
  assert.deepEqual(readdirSync(dirs.workDir).filter((f) => f.endsWith("-extract.osm.pbf")), []);
});

test("a .md5 with no checksum in it stops the build before the download", async () => {
  const dirs = setup();
  const fake = fakeTools({ workDir: dirs.workDir, emptySum: () => true });
  await assert.rejects(buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" }), /us-west: the \.md5 file has no checksum/);
  assert.equal(fake.events.some((e) => e.startsWith("download")), false);
});

test("a download that breaks off is resumed where it stopped, with curl -C -, the same dated address and a stall limit", async () => {
  const dirs = setup();
  const fake = fakeTools({ workDir: dirs.workDir, drops: (url, n) => url.includes("us-west") && n <= 2 });
  const { lines, log } = logger();
  const { asked, sleep } = naps();
  const manifest = await buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", log, sleep });
  assert.deepEqual(asked, [30_000, 60_000], "a wait before each new try");
  const tries = fake.calls.filter(([c, a]) => c === "curl" && a.includes("-o") && a.at(-1)!.includes("us-west"));
  assert.equal(tries.length, 3);
  for (const [, a] of tries) {
    assert.deepEqual(a.slice(a.indexOf("-C"), a.indexOf("-C") + 2), ["-C", "-"]);
    assert.ok(a.includes("--speed-limit") && a.includes("--speed-time"));
    assert.equal(a.includes("--retry"), false, "the loop retries, so a broken transfer is resumed, never started again");
    assert.equal(a.at(-1), `${GF}/us-west/us-west-261203.osm.pbf`);
  }
  assert.equal(manifest.extracts[0]!.md5, md5(`extract of ${GF}/us-west/us-west-261203.osm.pbf`), "the resumed file is whole");
  assert.ok(stages(lines).includes("us-west: the download broke off at 6 of 1,000 bytes (curl exit 18, try 2 of 5); resuming in N s"), stages(lines).join("\n"));
});

test("a download is tried at most DOWNLOAD_TRIES times, waiting longer each time; a 404 or 416 isn't tried again", { timeout: 20_000 }, async () => {
  const always = setup();
  let fake = fakeTools({ workDir: always.workDir, drops: (url) => url.includes("us-west") });
  const { asked, sleep } = naps();
  await assert.rejects(buildGrid({ config: TEST_CONFIG, ...always, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", sleep }), /the extract: curl -fsSL failed: curl: \(18\)/);
  assert.equal(fake.events.filter((e) => e.startsWith(`download ${GF}/us-west/`)).length, DOWNLOAD_TRIES);
  assert.equal(DOWNLOAD_TRIES, 5);
  assert.deepEqual(asked, [30_000, 60_000, 120_000, 240_000]);
  assert.deepEqual(readdirSync(always.workDir).filter((f) => f.endsWith("-extract.osm.pbf")), [], "no partial file left");
  for (const status of ["404 Not Found", "416 Range Not Satisfiable"]) {
    const dirs = setup();
    fake = fakeTools({ workDir: dirs.workDir, curlFails: () => ({ exit: 22, say: `The requested URL returned error: ${status.slice(0, 3)}` }) });
    await assert.rejects(buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", sleep: naps().sleep }), /the extract/);
    assert.equal(fake.events.filter((e) => e.startsWith("download")).length, 1, status);
  }
});

test("a connection reset (exit 56), a refused connection, a dropped DNS lookup and a 429, 503 or 408 are resumed; a server ignoring Range starts again", async () => {
  const cases: [number, string][] = [
    [56, "Recv failure: Connection reset by peer"],
    [7, "Failed to connect to download.geofabrik.de port 443"],
    [6, "Could not resolve host: download.geofabrik.de"],
    [35, "TLS connect error"],
    [92, "HTTP/2 stream 1 was not closed cleanly"],
    [22, "The requested URL returned error: 429"],
    [22, "The requested URL returned error: 503"],
    [22, "The requested URL returned error: 408"],
  ];
  for (const [exit, say] of cases) {
    const dirs = setup();
    const fake = fakeTools({ workDir: dirs.workDir, curlFails: (url, n) => (url.includes("us-west") && n === 1 ? { exit, say } : undefined) });
    const manifest = await buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", sleep: naps().sleep });
    assert.equal(manifest.extracts[0]!.md5, md5(`extract of ${GF}/us-west/us-west-261203.osm.pbf`), say);
    assert.equal(fake.events.filter((e) => e.startsWith(`download ${GF}/us-west/`)).length, 2, say);
  }
  // Exit 33: the server ignored the range, so what is there can't be added to; it is deleted, and the next try starts at 0.
  const dirs = setup();
  const fake = fakeTools({ workDir: dirs.workDir, curlFails: (url, n) => (url.includes("us-west") && n === 1 ? { exit: 33, say: "HTTP server doesn't seem to support byte ranges. Cannot resume." } : undefined) });
  const manifest = await buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", sleep: naps().sleep });
  assert.equal(manifest.extracts[0]!.md5, md5(`extract of ${GF}/us-west/us-west-261203.osm.pbf`));
});

test("an osmium failure after a good download stops the build", async () => {
  const dirs = setup();
  const fake = fakeTools({ workDir: dirs.workDir, filterFails: true });
  await assert.rejects(buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" }), /tags-filter failed/);
  assert.equal(fake.events.filter((e) => e.startsWith("download")).length, 1, "not downloaded again");
  assert.deepEqual(readdirSync(dirs.workDir).filter((f) => f.endsWith("-extract.osm.pbf")), [], "the extract is deleted all the same");
});

test("--out is refused when emptying it would take the repository, the work folder or the --from files with it", async () => {
  const root = mkdtempSync(join(tmpdir(), "oo-grid-out-"));
  const repo = fileURLToPath(new URL("../../../", import.meta.url));
  assert.throws(() => checkOutDir(repo, join(root, "work")), /repository/);
  assert.throws(() => checkOutDir(join(repo, ".."), join(root, "work")), /repository/);
  assert.throws(() => checkOutDir(root, join(root, "work")), /work folder/);
  assert.throws(() => checkOutDir(join(root, "work"), join(root, "work")), /work folder/);
  assert.throws(() => checkOutDir(join(root, "in"), join(root, "work"), join(root, "in", "extracts")), /--from/);
  assert.throws(() => checkOutDir(root, join(root, "..cache")), /work folder/, 'a folder named "..cache" is inside it');
  checkOutDir(join(root, "work-out"), join(root, "work"));
  assert.throws(() => checkOutDir(resolve("/"), join(root, "work")), /root/);
  checkOutDir(join(root, "work", "out"), join(root, "work"));
  const fake = fakeTools({ workDir: join(root, "work") });
  await assert.rejects(buildGrid({ config: TEST_CONFIG, workDir: join(root, "work"), outDir: root, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" }), /work folder/);
  assert.deepEqual(fake.calls, [], "refused before anything runs");
});

test("too little free disk stops the build before any download", async () => {
  const dirs = setup();
  const fake = fakeTools({ workDir: dirs.workDir });
  await assert.rejects(
    buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: async () => 1000 + 1024 ** 3 - 1, userAgent: "x" }),
    /Not enough disk for us-west/,
  );
  assert.deepEqual(fake.events.filter((e) => !e.startsWith("head ")), [], "only the HEAD requests that give the size");
});

test("a .md5 that fails stops the build, naming the region", async () => {
  const dirs = setup();
  const fake = fakeTools({ workDir: dirs.workDir, badMd5: (url) => url.includes("canada") });
  await assert.rejects(buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" }), /the \.md5: curl -fsSL failed: curl: \(22\) The requested URL returned error: 404/);
  assert.equal(fake.calls.filter(([c, a]) => c === "curl" && a.at(-1)!.endsWith("canada-261203.osm.pbf.md5")).length, 1, "a 404 isn't tried again: the missing file is named");
});

// ---- grid.yml's jobs: the plan, one job for each region, then the assembly ----

test("the plan, a job for each region and the assembly make the same grid as the whole build", async () => {
  const fake = fakeTools({ workDir: setup().workDir });
  const base = { config: TEST_CONFIG, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" };
  const planDirs = setup();
  const plan = await planGrid({ ...base, ...planDirs });
  assert.deepEqual(plan, {
    source: "Geofabrik",
    date: "261203",
    regions: [
      { id: "us-west", url: `${GF}/us-west/us-west-261203.osm.pbf`, size: 1000 },
      { id: "canada", url: `${GF}/canada/canada-261203.osm.pbf`, size: 1000 },
    ],
  });
  assert.deepEqual(parsePlan(JSON.stringify(plan), TEST_CONFIG), plan);
  const regionsDir = mkdtempSync(join(tmpdir(), "oo-grid-regions-"));
  for (const id of ["canada", "us-west"]) {
    const dirs = setup();
    const result = await buildRegion({ ...base, ...dirs, id, plan });
    assert.deepEqual(readdirSync(dirs.outDir).sort(), [`${id}.json`, `${id}.osm.pbf`]);
    assert.deepEqual(JSON.parse(readFileSync(join(dirs.outDir, `${id}.json`), "utf8")), result);
    assert.deepEqual([result.source, result.date], ["Geofabrik", "261203"]);
    for (const f of readdirSync(dirs.outDir)) copyFileSync(join(dirs.outDir, f), join(regionsDir, f));
  }
  assert.equal(fake.events.filter((e) => e.startsWith("head ")).length, 4, "the region jobs resolve nothing: the plan's addresses");
  const assembled = await assembleGrid({ ...base, ...setup(), plan, regionsDir });
  const whole = await buildGrid({ ...base, ...setup() });
  assert.deepEqual(assembled.extracts, whole.extracts, "in the config's order, whichever job ran first");
  assert.deepEqual([assembled.source, assembled.counts], [whole.source, whole.counts]);
});

test("the assembly refuses a missing region, and a region from another day, source or address", async () => {
  const fake = fakeTools({ workDir: setup().workDir });
  const base = { config: TEST_CONFIG, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" };
  const plan = await planGrid({ ...base, ...setup() });
  const regionsDir = mkdtempSync(join(tmpdir(), "oo-grid-regions-"));
  const dirs = setup();
  await buildRegion({ ...base, ...dirs, id: "us-west", plan });
  for (const f of readdirSync(dirs.outDir)) copyFileSync(join(dirs.outDir, f), join(regionsDir, f));
  await assert.rejects(assembleGrid({ ...base, ...setup(), plan, regionsDir }), /no result for canada: their jobs failed or didn't run/);
  const result = JSON.parse(readFileSync(join(regionsDir, "us-west.json"), "utf8"));
  writeFileSync(join(regionsDir, "canada.osm.pbf"), "filtered");
  for (const wrong of [{ date: "261202" }, { source: "OpenStreetMap France" }, { url: `${GF}/canada/canada-261202.osm.pbf` }, { md5: "not-a-checksum" }, { timestamp: "2026-12-03" }]) {
    writeFileSync(join(regionsDir, "canada.json"), JSON.stringify({ ...result, id: "canada", url: plan.regions[1]!.url, ...wrong }));
    await assert.rejects(assembleGrid({ ...base, ...setup(), plan, regionsDir }), /canada: not from the plan's Geofabrik extracts of 261203/, JSON.stringify(wrong));
  }
  await assert.rejects(buildRegion({ ...base, ...setup(), id: "mexico", plan }), /the plan has no region mexico/);
  const work = setup();
  await assert.rejects(assembleGrid({ ...base, ...work, outDir: regionsDir, plan, regionsDir }), /can't hold the regions' files/);
  assert.ok(existsSync(join(regionsDir, "us-west.json")), "nothing emptied");
});

test("parsePlan refuses a plan that isn't the config's, or mixes days", () => {
  const plan: GridPlan = { source: "Geofabrik", date: "261203", regions: TEST_CONFIG.regions.map((r) => ({ id: r.id, url: r.url.replace("-latest", "-261203"), size: 1000 })) };
  assert.deepEqual(parsePlan(JSON.stringify(plan), TEST_CONFIG), plan);
  assert.throws(() => parsePlan(JSON.stringify({ ...plan, source: "OpenStreetMap France" }), TEST_CONFIG), /isn't Geofabrik's/);
  assert.throws(() => parsePlan(JSON.stringify({ ...plan, regions: plan.regions.slice(1) }), TEST_CONFIG), /doesn't list/);
  assert.throws(() => parsePlan(JSON.stringify({ ...plan, date: "261204" }), TEST_CONFIG), /from another day/);
  assert.throws(() => parsePlan(JSON.stringify({ ...plan, regions: plan.regions.map((r) => ({ ...r, url: "https://example.com/x-261203.osm.pbf" })) }), TEST_CONFIG), /only OpenStreetMap extracts/);
  const swapped = plan.regions.map((r, k) => ({ ...r, url: plan.regions[1 - k]!.url }));
  assert.throws(() => parsePlan(JSON.stringify({ ...plan, regions: swapped }), TEST_CONFIG), /us-west's address isn't its region's/);
  assert.throws(() => parsePlan(JSON.stringify({ ...plan, regions: plan.regions.map((r) => ({ ...r, size: 0 })) }), TEST_CONFIG), /no size for us-west/);
});

test("the command's grid.yml steps: --make-plan writes the plan; --region and --assemble read it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oo-grid-cli-"));
  const planFile = join(dir, "plan", "plan.json");
  const plan: GridPlan = { source: "Geofabrik", date: "261209", regions: loadGridConfig().regions.map((r) => ({ id: r.id, url: r.url.replace("-latest", "-261209"), size: 1 })) };
  const steps: string[] = [];
  const written: string[] = [];
  const deps = (args: string[]) => ({
    args,
    github: false,
    write: (l: string) => written.push(l),
    onSignal: () => undefined,
    exit: () => undefined,
    every: () => () => undefined,
    build: async ({ step, outDir }: { step: { kind: string; id?: string; plan?: GridPlan }; outDir: string }) => {
      steps.push(`${step.kind}${step.id ? ` ${step.id}` : ""}${step.plan ? ` ${step.plan.date}` : ""}`);
      mkdirSync(outDir, { recursive: true });
      if (step.kind === "plan") return plan;
      if (step.kind === "region") return { id: step.id as string, url: "u", md5: "m", timestamp: "t", source: "Geofabrik", date: "261209" };
      return { file: "power.pmtiles", bytes: 1, asOf: "2026-12-09", source: "Geofabrik", counts: { line: 0, minor_line: 0, cable: 0, substation: 0, plant: 0 } } as unknown as GridManifest;
    },
  });
  assert.equal(await runMain(deps(["--make-plan", planFile])), 0);
  assert.deepEqual(JSON.parse(readFileSync(planFile, "utf8")), plan);
  assert.equal(await runMain(deps(["--region", "canada", "--plan", planFile, "--out", join(dir, "canada")])), 0);
  assert.equal(await runMain(deps(["--assemble", join(dir, "regions"), "--plan", planFile, "--out", join(dir, "out")])), 0);
  assert.deepEqual(steps, ["plan", "region canada 261209", "assemble 261209"]);
  assert.equal(await runMain(deps(["--region", "canada", "--out", join(dir, "x")])), 1, "a region needs the plan");
  assert.match(written.join("\n"), /Plan: 19 regions from Geofabrik's extracts of 261209/);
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
  const config: GridConfig = { ...TEST_CONFIG, source: "Test fixture", regions: [{ id: "region", url: TEST_CONFIG.regions[0]!.url }] };
  const manifest = await buildGrid({ config, ...dirs, now: NOW, from: fixtures, exec: fake.exec, freeBytes: plenty, userAgent: "x" });
  assert.equal(fake.calls.some(([c]) => c === "curl"), false);
  assert.ok(existsSync(join(fixtures, "region.osm")));
  assert.equal(manifest.source, "Test fixture");
  assert.equal(manifest.asOf, "2026-12-04");
  assert.deepEqual(manifest.extracts, [{ id: "region", url: config.regions[0]!.url, md5: md5(readFileSync(join(fixtures, "region.osm"))), timestamp: "2026-12-04T00:00:00Z" }]);
});

// ---- where the time goes (Grid #1 ran out its 3 hours without saying) ----

type Logged = { line: string; kind: string };
const logger = () => {
  const lines: Logged[] = [];
  return { lines, log: (line: string, kind: string) => lines.push({ line, kind }) };
};
/** The stage lines, with every duration and rate as N. */
const stages = (lines: Logged[]) => lines.filter((l) => l.kind === "stage").map((l) => l.line.replace(/\d+(\.\d+)? (s|MB\/s)\b/g, "N $2"));

test("buildGrid logs each stage: each region's address and size, then its download, md5 and filter, then merge, export, the counts and tippecanoe", async () => {
  const dirs = setup();
  const fake = fakeTools({ workDir: dirs.workDir, tippecanoeSays: ["Read 0.00 million features", "  12.5%  5/3/4  ", "::error::forged by a tile"] });
  const { lines, log } = logger();
  await buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", log });
  assert.deepEqual(stages(lines), [
    "tools: osmium 1.19.0, tippecanoe 2.53.0",
    `us-west: 1,000 bytes at ${GF}/us-west/us-west-261203.osm.pbf (found in N s)`,
    `canada: 1,000 bytes at ${GF}/canada/canada-261203.osm.pbf (found in N s)`,
    "us-west: downloaded in N s (N MB/s), its .md5 in N s",
    "us-west: md5 matched in N s",
    "us-west: filtered in N s, its date read in N s",
    "canada: downloaded in N s (N MB/s), its .md5 in N s",
    "canada: md5 matched in N s",
    "canada: filtered in N s, its date read in N s",
    "Geofabrik: every region in N s",
    "merged in N s",
    "exported in N s",
    "features: line 1, minor_line 1, cable 1, substation 1, plant 1 in N s",
    "tippecanoe: started",
    "tippecanoe: finished in N s, 2,048 bytes",
  ]);
  const said = lines.filter((l) => l.line.startsWith("tippecanoe: ") && l.kind === "detail").map((l) => l.line);
  assert.deepEqual(said, ["tippecanoe: Read 0.00 million features", "tippecanoe:   12.5%  5/3/4", "tippecanoe: ::error::forged by a tile"], "its lines, each after a prefix");
  const args = fake.calls.find(([c, a]) => c === "tippecanoe" && a[0] !== "--version")![1];
  assert.ok(args.includes("--progress-interval=60"), "progress at most once a minute");
});

test("a long stage says how far it has got: the bytes downloaded so far, and tippecanoe's latest line", async () => {
  const dirs = setup();
  const { lines, log } = logger();
  // Each slow step lasts until its heartbeat has been logged (5 s at most), however busy the test runner is.
  const until = (pattern: RegExp) => {
    const started = Date.now();
    return new Promise<void>((done) => {
      const look = () => (lines.some((l) => pattern.test(l.line)) || Date.now() - started > 5000 ? done() : setTimeout(look, 5));
      look();
    });
  };
  const slow = (step: "download" | "tippecanoe") => until(step === "download" ? /^still downloading us-west / : /^still running tippecanoe /);
  const fake = fakeTools({ workDir: dirs.workDir, slow, tippecanoeSays: ["  45.3%  11/350/800  "] });
  await buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", log, heartbeatMs: 20 });
  const progress = lines.filter((l) => l.kind === "progress").map((l) => l.line);
  assert.ok(progress.some((l) => /^still downloading us-west after \d+ s: 4 of 1,000 bytes$/.test(l)), progress.join("\n"));
  assert.ok(progress.some((l) => /^still running tippecanoe after \d+ s: 45\.3%  11\/350\/800$/.test(l)), progress.join("\n"));
});

test("a stage's start is a progress line, so a notice names a stage that has just begun; the .md5 has a time limit", async () => {
  const dirs = setup();
  const fake = fakeTools({ workDir: dirs.workDir });
  const { lines, log } = logger();
  await buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", log });
  const progress = lines.filter((l) => l.kind === "progress").map((l) => l.line);
  for (const start of ["resolving us-west", "fetching us-west's md5", "downloading us-west", "checking us-west's md5", "reading us-west's timestamp", "filtering us-west", "merging", "exporting", "reading the features", "running tippecanoe"]) {
    assert.ok(progress.includes(start), `${start}: ${progress.join(" | ")}`);
  }
  const md5 = fake.calls.find(([c, a]) => c === "curl" && a.at(-1)!.endsWith(".md5"))![1];
  assert.deepEqual(md5.slice(md5.indexOf("--max-time"), md5.indexOf("--max-time") + 2), ["--max-time", "120"]);
});

test("tippecanoe's tiles over the size limit are never quiet: the first three as stage lines, and a count at the end", async () => {
  const dirs = setup();
  const over = (tile: string, detail: number) => `tile ${tile} size is 620000 with detail ${detail}, >500000    `;
  const says = [over("10/200/300", 12), over("10/200/300", 11), "  50.0%  10/200/300  ", over("11/1/2", 12), over("11/1/3", 12), over("11/1/4", 12)];
  const fake = fakeTools({ workDir: dirs.workDir, tippecanoeSays: says });
  const { lines, log } = logger();
  await buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", log });
  const tiles = stages(lines).filter((l) => l.startsWith("tippecanoe: "));
  assert.deepEqual(tiles, [
    "tippecanoe: started",
    "tippecanoe: tile 10/200/300 size is 620000 with detail 12, >500000 (1 tile over the size limit so far)",
    "tippecanoe: tile 11/1/2 size is 620000 with detail 12, >500000 (2 tiles over the size limit so far)",
    "tippecanoe: tile 11/1/3 size is 620000 with detail 12, >500000 (3 tiles over the size limit so far)",
    "tippecanoe: finished in N s, 2,048 bytes; 4 tiles over the size limit were written at a lower detail",
  ]);
  assert.ok(lines.some((l) => l.kind === "detail" && l.line === "tippecanoe: tile 11/1/4 size is 620000 with detail 12, >500000"), "the fourth is still printed");
});


// ---- Canada as its provinces, and a region Geofabrik has stopped updating (21 December 2026) ----
// Yukon's -latest led to yukon-261201 while every other region had 261220: its daily files stopped after 1 December.
// Taking the oldest day for all would have built the whole grid from 1 December, quietly.

const LAG_CONFIG: GridConfig = {
  ...TEST_CONFIG,
  regions: [
    { id: "us-west", url: `${GF}/us-west/us-west-latest.osm.pbf` },
    { id: "alberta", url: `${GF}/canada/alberta/alberta-latest.osm.pbf` },
    { id: "yukon", url: `${GF}/canada/yukon/yukon-latest.osm.pbf` },
  ],
};
/** Each -latest's dated file: yukon's from `yukon`, alberta's from 261221 (Geofabrik part way through its night), the rest 261220. */
const lagging = (yukon: string) => (url: string) => dated(url).replace("261203", url.includes("yukon") ? yukon : url.includes("alberta") ? "261221" : "261220");
const lagTimestamps = (file: string) => (/yukon/.test(file) ? "2026-12-01T21:20:00Z" : "2026-12-20T21:21:02Z");

test("a region Geofabrik has stopped updating doesn't drag the others back: it keeps its own newest file, named in the plan", async () => {
  const dirs = setup();
  const fake = fakeTools({ workDir: dirs.workDir, redirect: lagging("261201") });
  const { lines, log } = logger();
  const plan = await planGrid({ config: LAG_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", log });
  assert.deepEqual(plan, {
    source: "Geofabrik",
    date: "261220",
    regions: [
      { id: "us-west", url: `${GF}/us-west/us-west-261220.osm.pbf`, size: 1000 },
      { id: "alberta", url: `${GF}/canada/alberta/alberta-261220.osm.pbf`, size: 1000 },
      { id: "yukon", url: `${GF}/canada/yukon/yukon-261201.osm.pbf`, size: 1000, day: "261201" },
    ],
  });
  assert.deepEqual(parsePlan(JSON.stringify(plan), LAG_CONFIG), plan);
  const said = stages(lines);
  assert.ok(said.includes("alberta: 261221's file is newer than another region's; using 261220's, the newest day every region has"), said.join("\n"));
  assert.ok(said.includes("yukon: its newest file is 261201's, 19 days behind the others' 261220: it is used as it is, named in the plan and the manifest"), said.join("\n"));
});

test("a region more than MAX_LAG_DAYS behind fails the plan, naming it; at the limit it is used", async () => {
  assert.equal(MAX_LAG_DAYS, 45);
  const late = fakeTools({ workDir: setup().workDir, redirect: lagging("261104") });
  await assert.rejects(
    planGrid({ config: LAG_CONFIG, ...setup(), now: NOW, exec: late.exec, freeBytes: plenty, userAgent: "x" }),
    /yukon's newest file is 261104's, 46 days behind the others' 261220: more than 45, so Geofabrik may have stopped making it \(docs\/runbook\.md, "Power grid"\)/,
  );
  const limit = fakeTools({ workDir: setup().workDir, redirect: lagging("261105") });
  const plan = await planGrid({ config: LAG_CONFIG, ...setup(), now: NOW, exec: limit.exec, freeBytes: plenty, userAgent: "x" });
  assert.equal(plan.regions.find((r) => r.id === "yukon")?.day, "261105");
});

test("parsePlan accepts exactly the planned lagging regions: an older day only where the plan says so, within the limit", () => {
  const regions = LAG_CONFIG.regions.map((r) => ({ id: r.id, url: r.url.replace("-latest", r.id === "yukon" ? "-261201" : "-261220"), size: 1000, ...(r.id === "yukon" ? { day: "261201" } : {}) }));
  const plan: GridPlan = { source: "Geofabrik", date: "261220", regions };
  assert.deepEqual(parsePlan(JSON.stringify(plan), LAG_CONFIG), plan);
  const yukon = (over: object) => ({ ...plan, regions: plan.regions.map((r) => (r.id === "yukon" ? { ...r, ...over } : r)) });
  assert.throws(() => parsePlan(JSON.stringify(yukon({ day: undefined })), LAG_CONFIG), /has yukon from another day/);
  assert.throws(() => parsePlan(JSON.stringify(yukon({ day: "261202" })), LAG_CONFIG), /has yukon from another day/, "the day must be its file's");
  assert.throws(() => parsePlan(JSON.stringify(yukon({ day: "261220", url: `${GF}/canada/yukon/yukon-261220.osm.pbf` })), LAG_CONFIG), /yukon is named as behind, but isn't/);
  assert.throws(() => parsePlan(JSON.stringify(yukon({ day: "261221", url: `${GF}/canada/yukon/yukon-261221.osm.pbf` })), LAG_CONFIG), /yukon is named as behind, but isn't/);
  assert.throws(() => parsePlan(JSON.stringify(yukon({ day: "261104", url: `${GF}/canada/yukon/yukon-261104.osm.pbf` })), LAG_CONFIG), /yukon is more than 45 days behind/);
  assert.throws(() => parsePlan(JSON.stringify(yukon({ day: "261301", url: `${GF}/canada/yukon/yukon-261301.osm.pbf` })), LAG_CONFIG), /yukon's day isn't a day/);
  const alberta = { ...plan, regions: plan.regions.map((r) => (r.id === "alberta" ? { ...r, url: `${GF}/canada/alberta/alberta-261201.osm.pbf` } : r)) };
  assert.throws(() => parsePlan(JSON.stringify(alberta), LAG_CONFIG), /has alberta from another day/, "only the planned exception");
});

test("the assembly takes a lagging region at its own day, the others' copies of shared objects winning; asOf is the others'", async () => {
  const fake = fakeTools({ workDir: setup().workDir, redirect: lagging("261201"), timestamp: lagTimestamps });
  const base = { config: LAG_CONFIG, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" };
  const plan = await planGrid({ ...base, ...setup() });
  const regionsDir = mkdtempSync(join(tmpdir(), "oo-grid-regions-"));
  for (const id of ["us-west", "alberta", "yukon"]) {
    const dirs = setup();
    const result = await buildRegion({ ...base, ...dirs, id, plan });
    assert.equal(result.date, id === "yukon" ? "261201" : "261220");
    for (const f of readdirSync(dirs.outDir)) copyFileSync(join(dirs.outDir, f), join(regionsDir, f));
  }
  fake.events.length = 0;
  const { lines, log } = logger();
  const manifest = await assembleGrid({ ...base, ...setup(), plan, regionsDir, log });
  // The current regions merged; then every object they have taken out of yukon's file (Geofabrik cuts with whole ways,
  // so a border line is in both, and two days can give two versions of it: osmium merge would keep both); then the two.
  assert.deepEqual(fake.events, ["merge us-west.osm.pbf alberta.osm.pbf", "removeid current.osm.pbf's objects from yukon.osm.pbf", "merge current.osm.pbf yukon-trimmed.osm.pbf"]);
  assert.equal(manifest.asOf, "2026-12-20");
  assert.deepEqual(manifest.lagging, [{ id: "yukon", asOf: "2026-12-01" }]);
  assert.deepEqual(manifest.extracts.map((e) => e.id), ["us-west", "alberta", "yukon"]);
  assert.ok(stages(lines).includes("regions: all 3, from Geofabrik's extracts of 261220, yukon's of 261201"), stages(lines).join("\n"));
  // Without a lagging region, one merge as before, and no lagging list.
  const plain = fakeTools({ workDir: setup().workDir });
  const whole = await buildGrid({ ...base, config: TEST_CONFIG, ...setup(), exec: plain.exec });
  assert.deepEqual(plain.events.filter((e) => /^(merge|removeid)/.test(e)), ["merge us-west.osm.pbf canada.osm.pbf"]);
  assert.equal("lagging" in whole, false);
});

test("two lagging regions: the fresher one's copies win over the older one's", async () => {
  const config: GridConfig = { ...LAG_CONFIG, regions: [...LAG_CONFIG.regions, { id: "nunavut", url: `${GF}/canada/nunavut/nunavut-latest.osm.pbf` }] };
  const stamps = (file: string) => (/nunavut/.test(file) ? "2026-12-10T21:20:00Z" : lagTimestamps(file));
  const fake = fakeTools({ workDir: setup().workDir, redirect: (url) => (url.includes("nunavut") ? dated(url).replace("261203", "261210") : lagging("261201")(url)), timestamp: stamps });
  const base = { config, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" };
  fake.events.length = 0;
  const manifest = await buildGrid({ ...base, ...setup() });
  assert.deepEqual(fake.events.filter((e) => /^(merge|removeid)/.test(e)), [
    "merge us-west.osm.pbf alberta.osm.pbf",
    "removeid current.osm.pbf's objects from nunavut.osm.pbf",
    "merge current.osm.pbf nunavut-trimmed.osm.pbf",
    "removeid current-nunavut.osm.pbf's objects from yukon.osm.pbf",
    "merge current-nunavut.osm.pbf yukon-trimmed.osm.pbf",
  ]);
  assert.deepEqual(manifest.lagging?.map((l) => l.id), ["yukon", "nunavut"], "in the config's order");
});

test("the assembly accepts a region from another day only where the plan names it", async () => {
  const fake = fakeTools({ workDir: setup().workDir, redirect: lagging("261201"), timestamp: lagTimestamps });
  const base = { config: LAG_CONFIG, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" };
  const plan = await planGrid({ ...base, ...setup() });
  const regionsDir = mkdtempSync(join(tmpdir(), "oo-grid-regions-"));
  for (const id of ["us-west", "alberta", "yukon"]) {
    const dirs = setup();
    await buildRegion({ ...base, ...dirs, id, plan });
    for (const f of readdirSync(dirs.outDir)) copyFileSync(join(dirs.outDir, f), join(regionsDir, f));
  }
  const edit = (id: string, over: object) => {
    const file = join(regionsDir, `${id}.json`);
    const was = readFileSync(file, "utf8");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(was), ...over }));
    return () => writeFileSync(file, was);
  };
  let undo = edit("yukon", { date: "261220" });
  await assert.rejects(assembleGrid({ ...base, ...setup(), plan, regionsDir }), /yukon: not from the plan's Geofabrik extracts of 261220 \(yukon's of 261201\)/);
  undo();
  undo = edit("alberta", { date: "261201", url: `${GF}/canada/alberta/alberta-261201.osm.pbf` });
  await assert.rejects(assembleGrid({ ...base, ...setup(), plan, regionsDir }), /alberta: not from the plan's Geofabrik extracts of 261220/);
  undo();
  await assembleGrid({ ...base, ...setup(), plan, regionsDir });
});

// From the review of card B (21 December 2026).

/** Each -latest's dated file: `day(url)`'s, from the dated fake's 261203. */
const days = (day: (url: string) => string) => (url: string) => dated(url).replace("261203", day(url));
const planned = async (config: GridConfig, day: (url: string) => string) => {
  const fake = fakeTools({ workDir: setup().workDir, redirect: days(day) });
  return planGrid({ config, ...setup(), now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" });
};

test("across the year's end: 261201 is 32 days behind 270102; 261117 is 46; a nightly window from 261231 to 270101", async () => {
  const yukonAt = (y: string) => (url: string) => (url.includes("yukon") ? y : "270102");
  const plan = await planned(LAG_CONFIG, yukonAt("261201"));
  assert.deepEqual([plan.date, plan.regions.find((r) => r.id === "yukon")?.day], ["270102", "261201"]);
  await assert.rejects(planned(LAG_CONFIG, yukonAt("261117")), /yukon's newest file is 261117's, 46 days behind the others' 270102/);
  const night = await planned(LAG_CONFIG, (url) => (url.includes("alberta") ? "270101" : "261231"));
  assert.equal(night.date, "261231");
  assert.deepEqual(night.regions.map((r) => [r.id, r.url.match(/-(\d{6})\.osm\.pbf$/)?.[1], r.day]), [["us-west", "261231", undefined], ["alberta", "261231", undefined], ["yukon", "261231", undefined]]);
});

test("one region two days ahead of the rest takes the rest's day: the reference is the newest day half the regions have", async () => {
  const plan = await planned(LAG_CONFIG, (url) => (url.includes("us-west") ? "261222" : "261220"));
  assert.equal(plan.date, "261220");
  assert.deepEqual(plan.regions.map((r) => r.day), [undefined, undefined, undefined], "nobody lags");
  assert.equal(plan.regions[0]?.url, `${GF}/us-west/us-west-261220.osm.pbf`);
});

test("more than MAX_LAGGING regions behind fails the plan: Geofabrik's extracts out of step", async () => {
  assert.equal(MAX_LAGGING, 3);
  const ids = ["alberta", "manitoba", "ontario", "quebec", "nunavut", "yukon", "new-brunswick", "nova-scotia"];
  const config: GridConfig = { ...TEST_CONFIG, regions: ids.map((id) => ({ id, url: `${GF}/canada/${id}/${id}-latest.osm.pbf` })) };
  const behind = new Set(["nunavut", "yukon", "new-brunswick", "nova-scotia"]);
  await assert.rejects(planned(config, (url) => ([...behind].some((b) => url.includes(`/${b}/`)) ? "261201" : "261220")), /^Error: 4 regions are behind the others' 261220 \(nunavut 261201, yukon 261201, new-brunswick 261201, nova-scotia 261201\): more than 3/);
  behind.delete("nova-scotia");
  const three = await planned(config, (url) => ([...behind].some((b) => url.includes(`/${b}/`)) ? "261201" : "261220"));
  assert.equal(three.regions.filter((r) => r.day).length, 3);
});

test("parsePlan refuses a plan with no region at its own day, or more than MAX_LAGGING behind", () => {
  const regions = LAG_CONFIG.regions.map((r) => ({ id: r.id, url: r.url.replace("-latest", "-261201"), size: 1000, day: "261201" }));
  assert.throws(() => parsePlan(JSON.stringify({ source: "Geofabrik", date: "261220", regions }), LAG_CONFIG), /has no region from its own day/);
  const ids = ["alberta", "manitoba", "ontario", "quebec", "yukon"];
  const config: GridConfig = { ...TEST_CONFIG, regions: ids.map((id) => ({ id, url: `${GF}/canada/${id}/${id}-latest.osm.pbf` })) };
  const four = config.regions.map((r, k) => ({ id: r.id, url: r.url.replace("-latest", k === 0 ? "-261220" : "-261201"), size: 1000, ...(k === 0 ? {} : { day: "261201" }) }));
  assert.throws(() => parsePlan(JSON.stringify({ source: "Geofabrik", date: "261220", regions: four }), config), /names more than 3 regions as behind/);
});

test("a lagging region whose file isn't older than the others' (or has no date, so the build's day) stops the assembly", async () => {
  const fake = fakeTools({ workDir: setup().workDir, redirect: lagging("261201"), timestamp: () => "2026-12-20T21:21:02Z" });
  await assert.rejects(buildGrid({ config: LAG_CONFIG, ...setup(), now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x" }), /yukon's extract is dated 2026-12-20, not older than the others' 2026-12-20/);
});

// Grids #4 and #5 (27 December 2026) had 9 of 42 region jobs refused on their .md5 (curl exit 7), and a job on another
// runner connected within 10 to 60 s each time: the refusal is the runner's, so a region hands over to a new one soon.

const REFUSED = { exit: 7, say: "Failed to connect to download.geofabrik.de port 443 after 1216 ms: Could not connect to server" };
const md5Calls = (fake: Fake, region: string) => fake.calls.filter(([c, a]) => c === "curl" && !a.includes("-I") && a.at(-1)!.endsWith(`${region}-261203.osm.pbf.md5`)).length;

test("a .md5 whose connection is refused once is asked again after 30 s", async () => {
  const dirs = setup();
  const { asked, sleep } = naps();
  const { lines, log } = logger();
  const fake = fakeTools({ workDir: dirs.workDir, md5Fails: (url, n) => (url.includes("us-west") && n === 1 ? REFUSED : undefined) });
  await buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", sleep, log });
  assert.equal(md5Calls(fake, "us-west"), 2);
  assert.deepEqual(asked, [30_000]);
  assert.ok(stages(lines).includes("us-west: the .md5 failed (curl exit 7, try 1 of 3); trying again in N s"), stages(lines).join("\n"));
  // No curl --retry of its own on the .md5: the loop is the retry.
  const args = fake.calls.find(([c, a]) => c === "curl" && a.at(-1)!.endsWith(".md5"))?.[1] ?? [];
  assert.equal(args.includes("--retry"), false);
});

test("a .md5 refused every time: 3 tries, waiting 30 and 60 s, then each address is tried; none connects, so the region fails", async () => {
  assert.equal(MD5_TRIES, 3);
  const dirs = setup();
  const { asked, sleep } = naps();
  const { lines, log } = logger();
  const connects = (ip: string) => (ip === "192.0.2.2" ? { exit: 28, say: "Connection timed out after 5001 milliseconds" } : { exit: 7, say: "Failed to connect" });
  const fake = fakeTools({ workDir: dirs.workDir, md5Fails: (url) => (url.includes("us-west") ? REFUSED : undefined), connects });
  await assert.rejects(
    buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", sleep, log }),
    /^Error: the \.md5: curl -fsSL failed: curl: \(7\) Failed to connect to download\.geofabrik\.de port 443.*; none of the host's 2 IPv4 addresses answered this machine, so another one has to try$/,
  );
  assert.deepEqual([md5Calls(fake, "us-west"), asked], [3, [30_000, 60_000]]);
  assert.deepEqual(fake.events.filter((e) => /^(getent|connect|download)/.test(e)), ["getent ahosts download.geofabrik.de", "connect 192.0.2.1", "connect 192.0.2.2"]);
  assert.ok(stages(lines).includes("us-west: no connection for the .md5; download.geofabrik.de is 2001:db8::1, 192.0.2.1, 192.0.2.2"), stages(lines).join("\n"));
  assert.ok(stages(lines).includes("us-west: connect test: 192.0.2.1 failed (curl exit 7), 192.0.2.2 failed (curl exit 28)"), stages(lines).join("\n"));
  const test1 = fake.calls.find(([c, a]) => c === "curl" && a.includes("--resolve"))![1];
  assert.equal(test1[test1.indexOf("--connect-timeout") + 1], "5");
  assert.equal(test1[test1.indexOf("--max-time") + 1], "10");
  assert.equal(test1[test1.indexOf("--proto") + 1], "=https");
});

test("when addresses connect, curl is held to the first with a 2xx or 3xx, not an earlier 503, for the .md5 and the download", async () => {
  const dirs = setup();
  const { asked, sleep } = naps();
  const { lines, log } = logger();
  const fake = fakeTools({ workDir: dirs.workDir, md5Fails: (_url, _n, pin) => (pin === "192.0.2.3" ? undefined : REFUSED), ahosts: `${HOSTS}192.0.2.3 STREAM\n192.0.2.4 STREAM\n`, connects: (ip) => (ip === "192.0.2.1" ? { exit: 7, say: "refused" } : ip === "192.0.2.2" ? 503 : 200) });
  const manifest = await buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", sleep, log });
  assert.equal(manifest.extracts.length, 2);
  assert.deepEqual([md5Calls(fake, "us-west"), asked], [4, [30_000, 60_000]]);
  assert.ok(stages(lines).includes("us-west: connect test: 192.0.2.1 failed (curl exit 7), 192.0.2.2 answered (HTTP 503), 192.0.2.3 answered (HTTP 200), 192.0.2.4 answered (HTTP 200)"), stages(lines).join("\n"));
  assert.ok(stages(lines).includes("us-west: using 192.0.2.3 for download.geofabrik.de from here on"), stages(lines).join("\n"));
  const gets = fake.calls.filter(([c, a]) => c === "curl" && !a.includes("-I")).slice(3);
  assert.deepEqual(gets.map(([, a]) => pinOf(a)), ["192.0.2.3", "192.0.2.3", "192.0.2.3", "192.0.2.3"], "both regions' .md5 and download, in the whole build's one process");
  assert.equal(fake.events.filter((e) => e.startsWith("getent")).length, 1);
});

test("with only error answers, curl is held to the first of them", async () => {
  const fake = fakeTools({ workDir: setup().workDir, md5Fails: (_url, _n, pin) => (pin === "192.0.2.1" ? undefined : REFUSED), connects: (ip) => (ip === "192.0.2.1" ? 503 : 404) });
  await buildGrid({ config: TEST_CONFIG, ...setup(), now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", sleep: naps().sleep });
});

/** The address each .md5 or download try of this file was held to. */
const pins = (fake: Fake, end: string) => fake.calls.filter(([c, a]) => c === "curl" && !a.includes("-I") && a.at(-1)!.endsWith(end)).map(([, a]) => pinOf(a));

test("a held address that isn't reached any more is let go: the next try is free to use any", async () => {
  const { lines, log } = logger();
  const once = fakeTools({
    workDir: setup().workDir,
    md5Fails: (url, _n, pin) => (url.includes("us-west") && !pin ? REFUSED : undefined),
    connects: () => 200,
    curlFails: (url, n) => (url.includes("us-west") && n === 1 ? REFUSED : undefined),
  });
  await buildGrid({ config: TEST_CONFIG, ...setup(), now: NOW, exec: once.exec, freeBytes: plenty, userAgent: "x", sleep: naps().sleep, log });
  assert.deepEqual(pins(once, "us-west-261203.osm.pbf"), ["192.0.2.1", undefined]);
  assert.deepEqual(pins(once, "canada-261203.osm.pbf"), [undefined]);
  assert.ok(stages(lines).includes("us-west: 192.0.2.1 isn't reached any more; any address may be used again"), stages(lines).join("\n"));
  // A transfer that breaks off was reached: it is resumed at the same address.
  const broken = fakeTools({ workDir: setup().workDir, md5Fails: (_url, _n, pin) => (pin ? undefined : REFUSED), connects: () => 200, drops: (url, n) => url.includes("us-west") && n === 1 });
  await buildGrid({ config: TEST_CONFIG, ...setup(), now: NOW, exec: broken.exec, freeBytes: plenty, userAgent: "x", sleep: naps().sleep });
  assert.deepEqual(pins(broken, "us-west-261203.osm.pbf"), ["192.0.2.1", "192.0.2.1"]);
});

test("a held download that stalls (exit 28) is resumed at its address if that try got bytes, and lets it go if it got none", async () => {
  const stalled = async (bytes: (n: number) => number | undefined) => {
    const fake = fakeTools({
      workDir: setup().workDir,
      md5Fails: (_url, _n, pin) => (pin ? undefined : REFUSED),
      connects: () => 200,
      curlFails: (url, n) => (url.includes("us-west") && bytes(n) !== undefined ? { exit: 28, say: "Operation too slow", bytes: bytes(n)! } : undefined),
    });
    // canada's .md5 is refused without an address, so it probes again after a let go.
    await buildGrid({ config: TEST_CONFIG, ...setup(), now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", sleep: naps().sleep });
    return pins(fake, "us-west-261203.osm.pbf");
  };
  assert.deepEqual(await stalled((n) => [5][n - 1]), ["192.0.2.1", "192.0.2.1"]);
  assert.deepEqual(await stalled((n) => [0][n - 1]), ["192.0.2.1", undefined]);
  // What counts is this try's bytes, not an earlier one's still in the file.
  assert.deepEqual(await stalled((n) => [5, 0][n - 1]), ["192.0.2.1", "192.0.2.1", undefined]);
});

test("in a whole build, a later region that the held address refuses looks for one again, and its download is held to that", async () => {
  const { lines, log } = logger();
  let first = 0;
  const fake = fakeTools({
    workDir: setup().workDir,
    md5Fails: (url, _n, pin) => (pin === (url.includes("us-west") ? "192.0.2.1" : "192.0.2.2") ? undefined : REFUSED),
    connects: (ip) => (ip === "192.0.2.1" && ++first > 1 ? { exit: 7, say: "refused" } : 200),
  });
  await buildGrid({ config: TEST_CONFIG, ...setup(), now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", sleep: naps().sleep, log });
  assert.equal(fake.events.filter((e) => e.startsWith("getent")).length, 2);
  assert.deepEqual(pins(fake, "us-west-261203.osm.pbf"), ["192.0.2.1"]);
  assert.deepEqual(pins(fake, "canada-261203.osm.pbf.md5"), ["192.0.2.1", undefined, undefined, "192.0.2.2"]);
  assert.deepEqual(pins(fake, "canada-261203.osm.pbf"), ["192.0.2.2"]);
  assert.ok(stages(lines).includes("canada: using 192.0.2.2 for download.geofabrik.de from here on"), stages(lines).join("\n"));
});

test("one region probes once: an address that connects but then refuses the .md5 is let go, and the region fails", async () => {
  const fake = fakeTools({ workDir: setup().workDir, md5Fails: () => REFUSED, connects: () => 200 });
  await assert.rejects(buildGrid({ config: TEST_CONFIG, ...setup(), now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", sleep: naps().sleep }), /the \.md5: curl -fsSL failed: curl: \(7\)/);
  assert.deepEqual(pins(fake, "us-west-261203.osm.pbf.md5"), [undefined, undefined, undefined, "192.0.2.1", undefined, undefined]);
  assert.equal(fake.events.filter((e) => e.startsWith("getent")).length, 1);
});

test("the addresses are tried after each exit that got no answer, in its own words; not after a failed name lookup", async () => {
  const cases: [number, string | undefined][] = [
    [6, undefined],
    [7, "no connection"],
    [28, "no answer in time"],
    [35, "no TLS connection"],
    [52, "an empty answer"],
    [56, "a broken connection"],
  ];
  for (const [exit, words] of cases) {
    const { lines, log } = logger();
    const fake = fakeTools({ workDir: setup().workDir, md5Fails: () => ({ exit, say: "x" }) });
    await assert.rejects(buildGrid({ config: TEST_CONFIG, ...setup(), now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", sleep: naps().sleep, log }), new RegExp(`curl: \\(${exit}\\) x`));
    assert.equal(fake.events.filter((e) => e.startsWith("getent")).length, words ? 1 : 0, String(exit));
    assert.equal(stages(lines).some((l) => l.startsWith(`us-west: ${words} for the .md5; download.geofabrik.de is `)), words !== undefined, String(exit));
  }
});

test("a failed address lookup keeps curl's reason", async () => {
  for (const ahosts of [new Error("spawn getent ENOENT"), "", "not-an-address STREAM x\n192.0.2.1:443:evil RAW\n"]) {
    const none = fakeTools({ workDir: setup().workDir, md5Fails: () => REFUSED, connects: () => 200, ahosts });
    await assert.rejects(buildGrid({ config: TEST_CONFIG, ...setup(), now: NOW, exec: none.exec, freeBytes: plenty, userAgent: "x", sleep: naps().sleep }), /the \.md5: curl -fsSL failed: curl: \(7\) Failed to connect.*; no IPv4 address was found for the host/);
    assert.equal(none.events.some((e) => e.startsWith("connect")), false);
  }
});

test("a .md5's 503 is asked again after 30 s; one that lasts, or a 404, is an answer, so no address is tried", async () => {
  const later = naps();
  const say = (status: number) => ({ exit: 22, say: `The requested URL returned error: ${status}` });
  const busy = fakeTools({ workDir: setup().workDir, md5Fails: (url, n) => (url.includes("us-west") && n === 1 ? say(503) : undefined) });
  await buildGrid({ config: TEST_CONFIG, ...setup(), now: NOW, exec: busy.exec, freeBytes: plenty, userAgent: "x", sleep: later.sleep });
  assert.deepEqual([md5Calls(busy, "us-west"), later.asked], [2, [30_000]]);
  for (const [status, calls] of [[503, 3], [404, 1]] as const) {
    const lasting = fakeTools({ workDir: setup().workDir, md5Fails: () => say(status) });
    await assert.rejects(buildGrid({ config: TEST_CONFIG, ...setup(), now: NOW, exec: lasting.exec, freeBytes: plenty, userAgent: "x", sleep: naps().sleep }), new RegExp(`the \\.md5: .*returned error: ${status}$`));
    assert.deepEqual([md5Calls(lasting, "us-west"), lasting.events.some((e) => e.startsWith("getent"))], [calls, false], String(status));
  }
});

test("a HEAD request whose connection is refused once is made again after 30 s; the plan goes on", async () => {
  const { asked, sleep } = naps();
  const fake = fakeTools({ workDir: setup().workDir, headFails: (url, n) => (url.endsWith("us-west-latest.osm.pbf") && n === 1 ? REFUSED : undefined) });
  const plan = await planGrid({ config: TEST_CONFIG, ...setup(), now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", sleep });
  assert.equal(plan.date, "261203");
  assert.equal(fake.events.filter((e) => e === `head ${GF}/us-west/us-west-latest.osm.pbf`).length, 2);
  assert.deepEqual(asked, [30_000]);
});

test("a HEAD request refused every time fails the plan after 5 tries, with curl's reason", async () => {
  assert.equal(PLAN_TRIES, 5);
  const { asked, sleep, clock } = naps();
  const fake = fakeTools({ workDir: setup().workDir, headFails: (url) => (url.endsWith("us-west-latest.osm.pbf") ? REFUSED : undefined) });
  await assert.rejects(planGrid({ config: TEST_CONFIG, ...setup(), now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", sleep, clock }), /the HEAD request: curl -sS failed: curl: \(7\) Failed to connect/);
  assert.deepEqual(asked, [30_000, 60_000, 120_000, 240_000]);
});

test("the plan tries again for at most PLAN_RETRY_MINUTES in all: a long refusal ends as a named failure, inside the job's 15 minutes", async () => {
  assert.equal(PLAN_RETRY_MINUTES, 10);
  const { asked, sleep, clock } = naps();
  // Every HEAD request is refused 4 times, then answered: us-west's -latest waits 450 s, its dated file 30 and 60 s
  // more; the next wait, 120 s, would end past 600 s, so the plan stops there.
  const fake = fakeTools({ workDir: setup().workDir, headFails: (_url, n) => (n <= 4 ? REFUSED : undefined) });
  const { lines, log } = logger();
  await assert.rejects(
    planGrid({ config: TEST_CONFIG, ...setup(), now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", sleep, clock, log }),
    new RegExp(`the HEAD request of ${GF}/us-west/us-west-261203\\.osm\\.pbf failed \\(curl exit 7, try 3 of 5\\); the plan's 10 minutes of trying again are used up: curl -sS failed: curl: \\(7\\)`),
  );
  assert.deepEqual(asked, [30_000, 60_000, 120_000, 240_000, 30_000, 60_000]);
  assert.equal(fake.events.some((e) => e.includes("canada")), false);
  assert.equal(lines.some((l) => l.line.includes("us-west-261203.osm.pbf failed (curl exit 7, try 3 of 5); trying again")), false);
  assert.ok(lines.some((l) => l.line.includes("us-west-latest.osm.pbf failed (curl exit 7, try 4 of 5); trying again")));
  // A region's .md5 has no such limit: its job has 330 minutes.
  const dirs = setup();
  const region = naps();
  const md5Late = fakeTools({ workDir: dirs.workDir, md5Fails: (url, n) => (url.includes("us-west") && n <= 2 ? REFUSED : undefined) });
  await buildGrid({ config: TEST_CONFIG, ...dirs, now: NOW, exec: md5Late.exec, freeBytes: plenty, userAgent: "x", sleep: region.sleep, clock: () => 3_600_000 + region.clock() });
  assert.equal(md5Calls(md5Late, "us-west"), 3);
});

test("a day-ahead region's file for the others' day that can't be checked isn't called missing; only a 404 is", async () => {
  // us-west is a day ahead, so its 261203 file is looked for: refused, then answered 503, every time; then each again
  // with the plan's minutes used up. A new runner can help when no answer came, not when Geofabrik is busy.
  const ahead = { redirect: (url: string) => dated(url).replace(url.includes("us-west") ? "261203" : "@", "261204") };
  const older = (url: string) => url.endsWith("us-west-261203.osm.pbf");
  const refused = fakeTools({ workDir: setup().workDir, ...ahead, headFails: (url) => (older(url) ? REFUSED : undefined) });
  const busy = fakeTools({ workDir: setup().workDir, ...ahead, head: (url) => (older(url) ? `${head("503 Service Unavailable", [])}\n503 ` : undefined) });
  const runner = "a new runner may reach it: the next plan job, or Re-run failed jobs";
  const later = "run Grid again in a few hours";
  const cases = [
    [refused, "curl: \\(7\\)", runner, 1],
    [busy, "answered 503", later, 1],
    [refused, "10 minutes of trying again are used up: .*curl: \\(7\\)", runner, 5],
    [busy, "10 minutes of trying again are used up: .*answered 503", later, 5],
  ] as const;
  for (const [fake, why, advice, slower] of cases) {
    const { sleep, clock } = naps();
    const message = await planGrid({ config: TEST_CONFIG, ...setup(), now: NOW, exec: fake.exec, freeBytes: plenty, userAgent: "x", sleep, clock: () => clock() * slower }).then(() => "", (e: Error) => e.message);
    assert.match(message, new RegExp(`^couldn't check us-west's file for 261203, the newest day every region has \\(.*${why}.*\\); ${advice}$`));
    assert.doesNotMatch(message, /no file|no day/);
  }
});
