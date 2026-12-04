// npm run grid:build [-- --from <dir>] [--out <dir>]
// Builds the power-grid layer (docs/PLAN.md T5.5) in data/cache/grid/: the US and Canada's power lines, cables,
// substations and plants from OpenStreetMap extracts, as one PMTiles file, the filtered .osm.pbf it was made from and
// a manifest. .github/workflows/grid.yml runs it every quarter and publishes the three files as a `grid-<date>`
// release, the ODbL offer that goes with the method in this repository. Needs osmium-tool and tippecanoe (from apt
// on Ubuntu; neither installs on Windows) and curl.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readdirSync } from "node:fs";
import { mkdir, rm, stat, statfs, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { loadIntakeConfig } from "../intake/config.ts";
import { userAgent } from "../intake/http.ts";
import { stableJson } from "../json.ts";
import { isMainModule } from "../main.ts";
import { GRID_KINDS, checkExtractUrl, loadGridConfig, readFeatures, toGridFeature } from "./features.ts";
import type { GridConfig, GridKind } from "./features.ts";

/** Runs a program without a shell; the tests fake it. Rejects when the program exits non-zero. */
export type Exec = (cmd: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;

export type GridManifest = {
  /** power-<YYYY-MM-DD>.pmtiles */
  file: string;
  /** When the build ran (UTC, to the second). */
  built: string;
  /** The oldest extract's date (YYYY-MM-DD): the map shows the grid "as of" it. */
  asOf: string;
  bytes: number;
  sha256: string;
  /** The filtered OSM data the tiles were made from, released beside them (ODbL 4.6). */
  pbf: { file: string; bytes: number; sha256: string };
  /** The name of the source in config/grid.json that every region came from. */
  source: string;
  extracts: { id: string; url: string; md5: string; timestamp: string }[];
  tools: { osmium: string; tippecanoe: string };
  counts: Record<GridKind, number>;
};

export type BuildGridOptions = {
  config: GridConfig;
  /** Downloads and intermediate files (data/cache/grid/). */
  workDir: string;
  /** Emptied, then given the PMTiles, the .osm.pbf and manifest.json. */
  outDir: string;
  now: Date;
  /** A folder with `<id>.osm` or `<id>.osm.pbf` for each region of the first source, read instead of downloading. */
  from?: string;
  exec?: Exec;
  freeBytes?: (dir: string) => Promise<number>;
  /** Sent with every download (the intake's, "OutageOps/0.1 (+<site URL>/about/)", by default). */
  userAgent?: string;
};

/** The ODbL credit the tiles carry (tippecanoe's --attribution). */
export const GRID_TILE_ATTRIBUTION = '<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap contributors</a> (ODbL)';
/** What tags-filter keeps: the five kinds, with towers and other referenced nodes left untagged (-t). */
export const POWER_FILTER = "nwr/power=line,minor_line,cable,substation,plant";
/** Room left on the disk beyond an extract's own size. */
const SPARE_BYTES = 1024 ** 3;

/** osmium export's config: substations and plants as areas only, lines and cables as linestrings only. */
export const EXPORT_CONFIG = {
  attributes: { type: false, id: false, version: false, changeset: false, timestamp: false, uid: false, user: false, way_nodes: false },
  format_options: { print_record_separator: false },
  linear_tags: ["power=line", "power=minor_line", "power=cable"],
  area_tags: ["power=substation", "power=plant"],
  exclude_tags: [],
  include_tags: ["power", "voltage", "line"],
};

/** A download or checksum that failed twice: the build moves every region to the next source. */
class DownloadFailed extends Error {}

const run = promisify(execFile);
export const defaultExec: Exec = async (cmd, args) => {
  try {
    const result = await run(cmd, args, { maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    return { stdout: String(result.stdout), stderr: String(result.stderr) };
  } catch (error) {
    const e = error as Error & { stderr?: unknown };
    const detail = String(e.stderr ?? "").trim().split("\n").slice(-5).join(" / ");
    throw new Error(`${cmd} ${args[0] ?? ""} failed: ${detail || e.message}`, { cause: error });
  }
};

export async function diskFree(dir: string): Promise<number> {
  const s = await statfs(dir);
  return Number(s.bavail) * Number(s.bsize);
}

async function hashFile(path: string, algorithm: "sha256" | "md5"): Promise<string> {
  const hash = createHash(algorithm);
  const stream = createReadStream(path);
  stream.on("data", (chunk) => hash.update(chunk));
  await once(stream, "end");
  return hash.digest("hex");
}

async function toolVersion(exec: Exec, tool: string): Promise<string> {
  const { stdout, stderr } = await exec(tool, ["--version"]);
  const match = /v?(\d+\.\d+(?:\.\d+)?)/.exec(`${stdout}\n${stderr}`);
  if (!match) throw new Error(`${tool} --version gave no version`);
  return match[1]!;
}

/** The size the last response of a HEAD request (after redirects) gives, or undefined. */
function lastContentLength(headers: string): number | undefined {
  const lengths = [...headers.matchAll(/^content-length:\s*(\d+)\s*$/gim)].map((m) => Number(m[1]));
  return lengths.at(-1);
}

export async function buildGrid(opts: BuildGridOptions): Promise<GridManifest> {
  const { config, now } = opts;
  const exec = opts.exec ?? defaultExec;
  const freeBytes = opts.freeBytes ?? diskFree;
  const agent = opts.userAgent ?? userAgent(loadIntakeConfig().siteUrl);
  for (const source of config.sources) for (const region of source.regions) checkExtractUrl(region.url);
  const workDir = resolve(opts.workDir);
  const outDir = resolve(opts.outDir);
  const date = now.toISOString().slice(0, 10);
  const filteredDir = join(workDir, "filtered");
  await mkdir(workDir, { recursive: true });
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  const tools = { osmium: await toolVersion(exec, "osmium"), tippecanoe: await toolVersion(exec, "tippecanoe") };
  const curl = ["-fsSL", "--proto", "=https", "--proto-redir", "=http,https", "--max-redirs", "5", "--retry", "2", "-A", agent];

  const timestampOf = async (file: string) => {
    const { stdout } = await exec("osmium", ["fileinfo", "-g", "header.option.osmosis_replication_timestamp", file]);
    const value = stdout.trim();
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value) ? value : `${date}T00:00:00Z`;
  };
  const filter = async (id: string, input: string) => {
    const output = join(filteredDir, `${id}.osm.pbf`);
    await exec("osmium", ["tags-filter", "-t", "-O", "-o", output, input, POWER_FILTER]);
    return output;
  };

  /** One region: the size, the free disk, the checksum and the extract, each checked, then filtered and deleted. */
  const fetchRegion = async (region: { id: string; url: string }) => {
    let size: number | undefined;
    try {
      size = lastContentLength((await exec("curl", [...curl, "-I", region.url])).stdout);
    } catch (error) {
      throw new DownloadFailed(`${region.id}: no answer to a HEAD request (${(error as Error).message})`);
    }
    if (size === undefined) throw new DownloadFailed(`${region.id}: the HEAD request gave no size`);
    const free = await freeBytes(workDir);
    if (free < size + SPARE_BYTES) {
      throw new Error(`Not enough disk for ${region.id}: ${free} bytes free, ${size + SPARE_BYTES} needed (the extract and 1 GB)`);
    }
    const path = join(workDir, `${region.id}-extract.osm.pbf`);
    let problem = "";
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const md5 = /^([0-9a-f]{32})\b/i.exec((await exec("curl", [...curl, `${region.url}.md5`])).stdout.trim())?.[1]?.toLowerCase();
        if (!md5) throw new Error("the .md5 file has no checksum");
        await exec("curl", [...curl, "-o", path, region.url]);
        const got = await hashFile(path, "md5");
        if (got === md5) {
          const timestamp = await timestampOf(path);
          await filter(region.id, path);
          await rm(path, { force: true });
          return { id: region.id, url: region.url, md5, timestamp };
        }
        problem = `checksum ${got}, expected ${md5}`;
      } catch (error) {
        problem = (error as Error).message;
      }
      await rm(path, { force: true });
    }
    throw new DownloadFailed(`${region.id}: ${problem}`);
  };

  let source: string | undefined;
  let extracts: GridManifest["extracts"] = [];
  if (opts.from) {
    const first = config.sources[0]!;
    await rm(filteredDir, { recursive: true, force: true });
    await mkdir(filteredDir, { recursive: true });
    for (const region of first.regions) {
      const input = [".osm.pbf", ".osm"].map((ext) => join(opts.from!, `${region.id}${ext}`)).find((p) => existsSync(p));
      if (!input) throw new Error(`${opts.from} has no ${region.id}.osm.pbf or ${region.id}.osm`);
      const md5 = await hashFile(input, "md5");
      const timestamp = await timestampOf(input);
      await filter(region.id, input);
      extracts.push({ id: region.id, url: region.url, md5, timestamp });
    }
    source = first.name;
  } else {
    const failures: string[] = [];
    for (const candidate of config.sources) {
      await rm(filteredDir, { recursive: true, force: true });
      await mkdir(filteredDir, { recursive: true });
      try {
        const got: GridManifest["extracts"] = [];
        for (const region of candidate.regions) got.push(await fetchRegion(region));
        extracts = got;
        source = candidate.name;
        break;
      } catch (error) {
        if (!(error instanceof DownloadFailed)) throw error;
        failures.push(`${candidate.name}: ${error.message}`);
        console.warn(`${candidate.name} failed (${error.message}); trying the next source`);
      }
    }
    if (source === undefined) throw new Error(`No source gave every region: ${failures.join("; ")}`);
  }

  const pbfName = `power-${date}.osm.pbf`;
  const pbf = join(outDir, pbfName);
  const filtered = extracts.map((e) => join(filteredDir, `${e.id}.osm.pbf`));
  await exec("osmium", ["merge", "-O", "-o", pbf, ...filtered]);

  const exportConfig = join(workDir, "export-config.json");
  await writeFile(exportConfig, `${JSON.stringify(EXPORT_CONFIG, null, 2)}\n`);
  const exported = join(workDir, "power.geojsonseq");
  await exec("osmium", ["export", "-O", "-c", exportConfig, "-f", "geojsonseq", "-o", exported, pbf]);

  const counts = Object.fromEntries(GRID_KINDS.map((k) => [k, 0])) as Record<GridKind, number>;
  const features = join(workDir, "grid.geojsonseq");
  const out = createWriteStream(features, { encoding: "utf8" });
  for await (const f of readFeatures(exported)) {
    const g = toGridFeature(f, config);
    if (!g) continue;
    counts[g.properties.kind]++;
    if (!out.write(`${JSON.stringify(g)}\n`)) await once(out, "drain");
  }
  out.end();
  await once(out, "finish");

  const file = `power-${date}.pmtiles`;
  const tiles = join(outDir, file);
  // No -as, -pd, -pf or -pk: a tile over tippecanoe's limits fails the build instead of losing features quietly.
  await exec("tippecanoe", ["-o", tiles, `-z${config.maxzoom}`, "-r1", "-l", "power", "--attribution", GRID_TILE_ATTRIBUTION, "--force", features]);
  const bytes = (await stat(tiles)).size;
  if (bytes > config.maxBytes) {
    throw new Error(
      `${file} is ${bytes} bytes, over maxBytes (${config.maxBytes}). Raise lowMinzoom in config/grid.json (10, then 12), then take minor_line out of kinds (docs/runbook.md, "Power grid").`,
    );
  }

  const asOf = extracts.map((e) => e.timestamp.slice(0, 10)).sort()[0] ?? date;
  const manifest: GridManifest = {
    file,
    built: `${now.toISOString().slice(0, 19)}Z`,
    asOf,
    bytes,
    sha256: await hashFile(tiles, "sha256"),
    pbf: { file: pbfName, bytes: (await stat(pbf)).size, sha256: await hashFile(pbf, "sha256") },
    source,
    extracts,
    tools,
    counts,
  };
  await writeFile(join(outDir, "manifest.json"), stableJson(manifest));
  return manifest;
}

function argValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} needs a folder`);
  return value;
}

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2);
  const repo = fileURLToPath(new URL("../../../../", import.meta.url));
  const workDir = join(repo, "data/cache/grid");
  const from = argValue(args, "--from");
  const outDir = argValue(args, "--out") ?? join(workDir, "out");
  const started = Date.now();
  try {
    const manifest = await buildGrid({ config: loadGridConfig(), workDir, outDir, now: new Date(), ...(from ? { from: resolve(from) } : {}) });
    const listed = readdirSync(outDir).sort().join(", ");
    console.log(`Grid ${manifest.file}: ${manifest.bytes} bytes, as of ${manifest.asOf}, from ${manifest.source}`);
    console.log(`Counts: ${GRID_KINDS.map((k) => `${k} ${manifest.counts[k]}`).join(", ")}`);
    console.log(`In ${outDir}: ${listed} (${Math.round((Date.now() - started) / 1000)} s)`);
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
