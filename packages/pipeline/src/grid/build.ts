// npm run grid:build [-- --from <dir>] [--out <dir>]
// Builds the power-grid layer (docs/PLAN.md T5.5) in data/cache/grid/: the US and Canada's power lines, cables,
// substations and plants from OpenStreetMap extracts, as one PMTiles file, the filtered .osm.pbf it was made from and
// a manifest. .github/workflows/grid.yml runs it every quarter and publishes the three files as a `grid-<date>`
// release, the ODbL offer that goes with the method in this repository. Needs osmium-tool and tippecanoe (from apt
// on Ubuntu; neither installs on Windows) and curl.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, readdirSync } from "node:fs";
import { mkdir, rm, stat, statfs, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { loadIntakeConfig } from "../intake/config.ts";
import { userAgent } from "../intake/http.ts";
import { stableJson } from "../json.ts";
import { isMainModule } from "../main.ts";
import { GRID_KINDS, checkExtractUrl, loadGridConfig, readFeatures, toGridFeature } from "./features.ts";
import type { GridConfig, GridKind } from "./features.ts";
import { createTimingLog } from "./timing.ts";
import type { TimingLogger } from "./timing.ts";

export type ExecOptions = {
  /** Called with each line the program writes to stderr, as it comes; a "\r" ends a line too (progress meters). */
  onStderrLine?: (line: string) => void;
};
/**
 * Runs a program without a shell; the tests fake it. Rejects when the program exits non-zero. stdout comes back
 * whole; stderr only its last 64 KB, so a program that writes a lot there is never stopped for it.
 */
export type Exec = (cmd: string, args: string[], options?: ExecOptions) => Promise<{ stdout: string; stderr: string }>;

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
  /** Where the time goes: each stage's line (nothing by default; the command prints them with the time). */
  log?: TimingLogger;
  /** How often a long stage says how far it has got (5 minutes by default). */
  heartbeatMs?: number;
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

/** tippecanoe 2.53.0's line for a tile over its size limit, which it then encodes again at a lower detail. */
const TILE_OVER = /^tile (\d+\/\d+\/\d+) size is \d+ with detail \d+/;

/** A download or checksum that failed twice: the build moves every region to the next source. */
class DownloadFailed extends Error {}

/** stdout's limit (execFile's maxBuffer, before); stderr keeps only its tail. */
const STDOUT_MAX = 64 * 1024 * 1024;
const STDERR_TAIL = 64 * 1024;
const LINE_END = /\r\n|\r|\n/;
/** Whether cutting `text` at `at` would split a character JavaScript stores as two halves (an emoji). */
const splits = (text: string, at: number) => /^[\ud800-\udbff][\udc00-\udfff]$/.test(text.slice(at - 1, at + 1));
export const defaultExec: Exec = (cmd, args, options = {}) =>
  new Promise((resolvePromise, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const out: Buffer[] = [];
    let outBytes = 0;
    let tail = "";
    let partial = "";
    let settled = false;
    const fail = (detail: string, exitCode: number | undefined, cause?: unknown) => {
      if (settled) return;
      settled = true;
      reject(new ExecError(`${cmd} ${args[0] ?? ""} failed: ${detail}`, exitCode, cause));
    };
    const hand = (lines: string[]) => {
      for (const line of lines) if (line.trim() !== "") options.onStderrLine?.(line);
    };
    child.stdout.on("data", (chunk: Buffer) => {
      outBytes += chunk.length;
      if (outBytes <= STDOUT_MAX) out.push(chunk);
      else {
        child.kill();
        fail(`its output passed ${STDOUT_MAX} bytes`, undefined);
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (text: string) => {
      tail += text;
      const from = Math.max(0, tail.length - STDERR_TAIL);
      tail = tail.slice(splits(tail, from) ? from + 1 : from);
      if (!options.onStderrLine) return;
      const lines = (partial + text).split(LINE_END);
      partial = lines.pop() ?? "";
      // A run with no line break is handed over in pieces, so it is never held whole.
      while (partial.length > STDERR_TAIL) {
        const at = splits(partial, STDERR_TAIL) ? STDERR_TAIL - 1 : STDERR_TAIL;
        lines.push(partial.slice(0, at));
        partial = partial.slice(at);
      }
      hand(lines);
    });
    child.on("error", (error) => fail(error.message, undefined, error));
    child.on("close", (code, signal) => {
      hand([partial]);
      partial = "";
      if (code !== 0) {
        const last = tail.split(LINE_END).map((l) => l.trim()).filter(Boolean).slice(-5).join(" / ");
        const how = signal ? `stopped by ${signal}` : `exit ${code}`;
        fail(last ? (signal ? `${last} (${how})` : last) : how, code ?? undefined);
      } else if (!settled) {
        settled = true;
        resolvePromise({ stdout: Buffer.concat(out).toString("utf8"), stderr: tail });
      }
    });
  });

/** A program that failed, with its exit code when it ran at all. */
export class ExecError extends Error {
  readonly exitCode: number | undefined;
  constructor(message: string, exitCode: number | undefined, cause?: unknown) {
    super(message, { cause });
    this.exitCode = exitCode;
  }
}

const count = (n: number) => n.toLocaleString("en-US");
const seconds = (ms: number) => count(Math.round(ms / 1000));

/** curl's exit code for a failed write: the disk filled during the download, which no other source can fix. */
const CURL_WRITE_ERROR = 23;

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

/**
 * The Content-Length of the final response, from a HEAD request's headers. curl prints a block of headers for every
 * response it gets, a retried 503 included, so only the last block counts; undefined when it has none, or two.
 */
function contentLength(headers: string): number | undefined {
  const blocks = headers.split(/\r?\n\r?\n/).map((b) => b.trim()).filter(Boolean);
  const lengths = [...(blocks.at(-1) ?? "").matchAll(/^content-length:\s*(\d+)\s*$/gim)].map((m) => Number(m[1]));
  return lengths.length === 1 ? lengths[0] : undefined;
}

/** True when `child` is `parent` or inside it (a folder named "..cache" inside it counts). */
function isWithin(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** The repository's root, which --out must never empty. */
const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

/**
 * Throws unless emptying `outDir` is safe: never the repository or a folder holding it, the filesystem's root, the
 * work folder or a folder holding it, or a folder holding the --from files.
 */
export function checkOutDir(outDir: string, workDir: string, from?: string): void {
  const out = resolve(outDir);
  const refuse = (why: string) => {
    throw new Error(`--out ${out} is emptied before the build, so it can't be ${why}`);
  };
  if (dirname(out) === out) refuse("the filesystem's root");
  if (isWithin(resolve(REPO_ROOT), out)) refuse("the repository or a folder holding it");
  if (isWithin(resolve(workDir), out)) refuse("the work folder or a folder holding it");
  if (from && isWithin(resolve(from), out)) refuse("the --from folder or a folder holding it");
}

export async function buildGrid(opts: BuildGridOptions): Promise<GridManifest> {
  const { config, now } = opts;
  const exec = opts.exec ?? defaultExec;
  const freeBytes = opts.freeBytes ?? diskFree;
  const agent = opts.userAgent ?? userAgent(loadIntakeConfig().siteUrl);
  const log: TimingLogger = opts.log ?? (() => undefined);
  const heartbeatMs = opts.heartbeatMs ?? 5 * 60 * 1000;
  /**
   * Runs one stage, timed. While it runs it says, every heartbeatMs, how long it has taken and, from `progress`, how
   * far it has got: a run cut off by its timeout still shows where it was.
   */
  const timed = async <T>(what: string, step: () => Promise<T>, progress?: () => Promise<string | undefined>): Promise<{ value: T; ms: number }> => {
    const started = Date.now();
    let running = true;
    // A progress line: until a heartbeat or the stage's own line replaces it, a notice names the stage that began.
    log(what, "progress");
    const timer = setInterval(() => {
      void (async () => {
        const detail = await progress?.().catch(() => undefined);
        if (running) log(`still ${what} after ${seconds(Date.now() - started)} s${detail ? `: ${detail}` : ""}`, "progress");
      })();
    }, heartbeatMs);
    try {
      return { value: await step(), ms: Date.now() - started };
    } finally {
      running = false;
      clearInterval(timer);
    }
  };
  for (const source of config.sources) for (const region of source.regions) checkExtractUrl(region.url);
  const workDir = resolve(opts.workDir);
  const outDir = resolve(opts.outDir);
  const date = now.toISOString().slice(0, 10);
  const filteredDir = join(workDir, "filtered");
  checkOutDir(outDir, workDir, opts.from);
  await mkdir(workDir, { recursive: true });
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  const tools = { osmium: await toolVersion(exec, "osmium"), tippecanoe: await toolVersion(exec, "tippecanoe") };
  log(`tools: osmium ${tools.osmium}, tippecanoe ${tools.tippecanoe}`, "stage");
  // https only, redirects included: curl never lets --proto-redir allow what --proto denies. Geofabrik's -latest links
  // redirect to their dated file with an http Location on the same host, so resolveExtract follows that one hop
  // itself, over https.
  const curl = ["-fsSL", "--proto", "=https", "--proto-redir", "=https", "--max-redirs", "3", "--retry", "2", "-A", agent];
  const curlHead = ["-sS", "-I", "--proto", "=https", "--max-time", "60", "--retry", "2", "-A", agent, "-w", "\\n%{http_code} %{redirect_url}"];

  const timestampOf = async (id: string, file: string) => {
    const read = () => exec("osmium", ["fileinfo", "-g", "header.option.osmosis_replication_timestamp", file]);
    const { value: { stdout }, ms } = await timed(`reading ${id}'s timestamp`, read);
    const value = stdout.trim();
    return { timestamp: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value) ? value : `${date}T00:00:00Z`, ms };
  };
  const filter = async (id: string, input: string) => {
    const output = join(filteredDir, `${id}.osm.pbf`);
    await exec("osmium", ["tags-filter", "-t", "-O", "-o", output, input, POWER_FILTER]);
    return output;
  };
  /** Reads the extract's date and filters it, with the time each took: its timestamp. */
  const filterTimed = async (id: string, input: string) => {
    const read = await timestampOf(id, input);
    const { ms } = await timed(`filtering ${id}`, () => filter(id, input));
    log(`${id}: filtered in ${seconds(ms)} s, its date read in ${seconds(read.ms)} s`, "stage");
    return read.timestamp;
  };

  /** Runs a download step; its failure is a DownloadFailed, which a second try or the next source may get past. */
  const fetching = async <T>(what: string, step: () => Promise<T>): Promise<T> => {
    try {
      return await step();
    } catch (error) {
      if (error instanceof DownloadFailed) throw error;
      if (error instanceof ExecError && error.exitCode === CURL_WRITE_ERROR) {
        throw new Error(`${what}: the disk filled during the download (curl exit 23): ${error.message}`, { cause: error });
      }
      throw new DownloadFailed(`${what}: ${(error as Error).message}`);
    }
  };

  /**
   * The extract's address and size, from HEAD requests made over https only and without -L. A redirect (Geofabrik's
   * -latest links answer 307 with an http Location for the dated file) is followed by hand: on the same host only,
   * moved to https, and checked like any extract link. Any other host, status or a missing size is a DownloadFailed.
   */
  const resolveExtract = async (url: string): Promise<{ url: string; size: number }> => {
    const host = new URL(url).hostname;
    let current = url;
    for (let hop = 0; hop <= 3; hop++) {
      const { stdout } = await fetching("the HEAD request", () => exec("curl", [...curlHead, current]));
      // The headers, then -w's line: the final response's status and redirect address.
      const text = stdout.trimEnd();
      const cut = text.lastIndexOf("\n");
      const status = /^(\d{3}) ?(\S*)$/.exec(text.slice(cut + 1).trim());
      if (!status) throw new DownloadFailed("the HEAD request gave no status");
      const code = Number(status[1]);
      if (code === 200) {
        const size = contentLength(cut === -1 ? "" : text.slice(0, cut));
        if (size === undefined) throw new DownloadFailed("the HEAD request gave no size");
        return { url: current, size };
      }
      if (code < 300 || code > 399 || !status[2]) throw new DownloadFailed(`the HEAD request answered ${code}`);
      const next = new URL(status[2], current);
      if (next.hostname !== host) throw new DownloadFailed(`it redirects to another host (${next.hostname})`);
      next.protocol = "https:";
      try {
        checkExtractUrl(next.href);
      } catch (error) {
        throw new DownloadFailed((error as Error).message);
      }
      current = next.href;
    }
    throw new DownloadFailed("too many redirects");
  };

  /**
   * One region: its address and size, the free disk, the checksum (the resolved file's own .md5) and the extract,
   * each checked, then read, filtered and deleted. A failed or mismatched download is tried once more, resolving the
   * address again; osmium's errors and a full disk stop the build.
   */
  const fetchRegion = async (region: { id: string; url: string }) => {
    const path = join(workDir, `${region.id}-extract.osm.pbf`);
    let problem = "";
    let verified: { url: string; md5: string } | undefined;
    for (let attempt = 1; attempt <= 2 && !verified; attempt++) {
      try {
        const { value: target, ms: found } = await timed(`resolving ${region.id}`, () => resolveExtract(region.url));
        log(`${region.id}: ${count(target.size)} bytes at ${target.url} (found in ${seconds(found)} s)`, "stage");
        const free = await freeBytes(workDir);
        if (free < target.size + SPARE_BYTES) {
          throw new Error(`Not enough disk for ${region.id}: ${free} bytes free, ${target.size + SPARE_BYTES} needed (the extract and 1 GB)`);
        }
        // A time limit of its own: the extract's download has none, but a checksum file takes seconds.
        const getSum = () => fetching("the .md5", () => exec("curl", [...curl, "--max-time", "120", `${target.url}.md5`]));
        const { value: sum, ms: sumMs } = await timed(`fetching ${region.id}'s md5`, getSum);
        const md5 = /^([0-9a-f]{32})\b/i.exec(sum.stdout.trim())?.[1]?.toLowerCase();
        if (!md5) throw new DownloadFailed("the .md5 file has no checksum");
        const sofar = async () => `${count((await stat(path)).size)} of ${count(target.size)} bytes`;
        const download = await timed(`downloading ${region.id}`, () => fetching("the extract", () => exec("curl", [...curl, "-o", path, target.url])), sofar);
        log(`${region.id}: downloaded in ${seconds(download.ms)} s (${(target.size / Math.max(download.ms, 1) / 1000).toFixed(1)} MB/s), its .md5 in ${seconds(sumMs)} s`, "stage");
        const { value: got, ms } = await timed(`checking ${region.id}'s md5`, () => hashFile(path, "md5"));
        log(`${region.id}: md5 ${got === md5 ? "matched" : "didn't match"} in ${seconds(ms)} s`, "stage");
        if (got === md5) verified = { url: target.url, md5 };
        else problem = `checksum ${got}, expected ${md5}`;
      } catch (error) {
        await rm(path, { force: true });
        if (!(error instanceof DownloadFailed)) throw error;
        problem = error.message;
      }
      if (!verified) await rm(path, { force: true });
    }
    if (!verified) throw new DownloadFailed(`${region.id}: ${problem}`);
    try {
      const timestamp = await filterTimed(region.id, path);
      return { id: region.id, url: verified.url, md5: verified.md5, timestamp };
    } finally {
      // Gone before the next download, whether osmium read it or failed on it.
      await rm(path, { force: true });
    }
  };

  let source: string | undefined;
  let extracts: GridManifest["extracts"] = [];
  if (opts.from) {
    const first = config.sources[0]!;
    await rm(filteredDir, { recursive: true, force: true });
    await mkdir(filteredDir, { recursive: true });
    const started = Date.now();
    for (const region of first.regions) {
      const input = [".osm.pbf", ".osm"].map((ext) => join(opts.from!, `${region.id}${ext}`)).find((p) => existsSync(p));
      if (!input) throw new Error(`${opts.from} has no ${region.id}.osm.pbf or ${region.id}.osm`);
      const { value: md5, ms } = await timed(`checking ${region.id}'s md5`, () => hashFile(input, "md5"));
      log(`${region.id}: md5 read in ${seconds(ms)} s`, "stage");
      const timestamp = await filterTimed(region.id, input);
      extracts.push({ id: region.id, url: region.url, md5, timestamp });
    }
    source = first.name;
    log(`${source}: every region in ${seconds(Date.now() - started)} s`, "stage");
  } else {
    const failures: string[] = [];
    for (const candidate of config.sources) {
      await rm(filteredDir, { recursive: true, force: true });
      await mkdir(filteredDir, { recursive: true });
      const started = Date.now();
      try {
        const got: GridManifest["extracts"] = [];
        for (const region of candidate.regions) got.push(await fetchRegion(region));
        extracts = got;
        source = candidate.name;
        log(`${source}: every region in ${seconds(Date.now() - started)} s`, "stage");
        break;
      } catch (error) {
        if (!(error instanceof DownloadFailed)) throw error;
        failures.push(`${candidate.name}: ${error.message}`);
        log(`${candidate.name} failed after ${seconds(Date.now() - started)} s (${error.message}); trying the next source`, "stage");
      }
    }
    if (source === undefined) throw new Error(`No source gave every region: ${failures.join("; ")}`);
  }

  const pbfName = `power-${date}.osm.pbf`;
  const pbf = join(outDir, pbfName);
  const filtered = extracts.map((e) => join(filteredDir, `${e.id}.osm.pbf`));
  const merged = await timed("merging", () => exec("osmium", ["merge", "-O", "-o", pbf, ...filtered]));
  log(`merged in ${seconds(merged.ms)} s`, "stage");

  const exportConfig = join(workDir, "export-config.json");
  await writeFile(exportConfig, `${JSON.stringify(EXPORT_CONFIG, null, 2)}\n`);
  const exported = join(workDir, "power.geojsonseq");
  const exporting = await timed("exporting", () => exec("osmium", ["export", "-O", "-c", exportConfig, "-f", "geojsonseq", "-o", exported, pbf]));
  log(`exported in ${seconds(exporting.ms)} s`, "stage");

  const counts = Object.fromEntries(GRID_KINDS.map((k) => [k, 0])) as Record<GridKind, number>;
  const features = join(workDir, "grid.geojsonseq");
  const reading = await timed("reading the features", async () => {
    const out = createWriteStream(features, { encoding: "utf8" });
    for await (const f of readFeatures(exported)) {
      const g = toGridFeature(f, config);
      if (!g) continue;
      counts[g.properties.kind]++;
      if (!out.write(`${JSON.stringify(g)}\n`)) await once(out, "drain");
    }
    out.end();
    await once(out, "finish");
  }, async () => GRID_KINDS.map((k) => `${k} ${count(counts[k])}`).join(", "));
  log(`features: ${GRID_KINDS.map((k) => `${k} ${count(counts[k])}`).join(", ")} in ${seconds(reading.ms)} s`, "stage");

  const file = `power-${date}.pmtiles`;
  const tiles = join(outDir, file);
  // tippecanoe's own lines are passed on as they come, after a prefix (a line from it never starts the log line),
  // and the latest one goes into the heartbeat. --progress-interval keeps its progress to one line a minute.
  // No -as, -pd, -pf or -pk, so nothing is dropped to fit tippecanoe's limits, but only its 200,000-feature limit fails
  // the build at once. A tile over its 500 KB limit is encoded again at a lower detail (11 down to 7), which leaves out
  // of that tile the lines too short to show at it, and tippecanoe goes on to exit 0; only a tile still too big at
  // detail 7 fails it. So such a tile is never quiet: the first three get a stage line, the heartbeat and the finish
  // line count them.
  let said: string | undefined;
  const reduced = new Set<string>();
  const tilesOver = () => `${count(reduced.size)} tile${reduced.size === 1 ? "" : "s"} over the size limit`;
  const onStderrLine = (line: string) => {
    said = line.trim();
    const tile = TILE_OVER.exec(said)?.[1];
    if (tile !== undefined && !reduced.has(tile) && reduced.add(tile).size <= 3) log(`tippecanoe: ${said} (${tilesOver()} so far)`, "stage");
    else log(`tippecanoe: ${line.trimEnd()}`, "detail");
  };
  log("tippecanoe: started", "stage");
  const tiling = await timed(
    "running tippecanoe",
    () => exec("tippecanoe", ["-o", tiles, `-z${config.maxzoom}`, "-r1", "-l", "power", "--attribution", GRID_TILE_ATTRIBUTION, "--progress-interval=60", "--force", features], { onStderrLine }),
    async () => (said === undefined ? undefined : `${said}${reduced.size ? ` (${tilesOver()} so far)` : ""}`),
  );
  const bytes = (await stat(tiles)).size;
  const lowered = reduced.size ? `; ${tilesOver()} ${reduced.size === 1 ? "was" : "were"} written at a lower detail` : "";
  log(`tippecanoe: finished in ${seconds(tiling.ms)} s, ${count(bytes)} bytes${lowered}`, "stage");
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

export type MainDeps = {
  args: string[];
  /** On GitHub Actions: post "Grid timing" notices. */
  github: boolean;
  write: (line: string) => void;
  /** process.once in the command. */
  onSignal: (signal: "SIGINT" | "SIGTERM", handler: () => void) => void;
  /** process.exit in the command: a stop signal ends the run at once. */
  exit: (code: number) => void;
  /** Calls `fn` every `ms`, without keeping the process alive; returns what stops it. */
  every?: (fn: () => void, ms: number) => () => void;
  /** buildGrid with config/grid.json and the time now, by default. */
  build?: (opts: { workDir: string; outDir: string; from?: string; log: TimingLogger }) => Promise<GridManifest>;
};

/** A "Grid timing" notice every 40 minutes: 8 at most, by 320 minutes, inside the build step's 330 (grid.yml). */
const NOTICE_EVERY_MS = 40 * 60 * 1000;

const unrefInterval = (fn: () => void, ms: number) => {
  const timer = setInterval(fn, ms);
  timer.unref();
  return () => clearInterval(timer);
};

/**
 * The command: every stage's line with the time and, on GitHub Actions, the notices, the last one however the build
 * ends. SIGINT and SIGTERM (a cancel or the step's timeout; grid.yml execs node so that they reach it) post it, then
 * exit 130 and 143. Returns the exit code otherwise.
 */
export async function runMain(deps: MainDeps): Promise<number> {
  const started = Date.now();
  const timing = createTimingLog({ write: deps.write, github: deps.github });
  const stop = (deps.every ?? unrefInterval)(() => timing.notice(), NOTICE_EVERY_MS);
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
    deps.onSignal(signal, () => {
      timing.finish(`stopped by ${signal} after ${seconds(Date.now() - started)} s`);
      deps.exit(code);
    });
  }
  const build = deps.build ?? ((opts) => buildGrid({ config: loadGridConfig(), now: new Date(), ...opts }));
  try {
    const workDir = join(REPO_ROOT, "data/cache/grid");
    const from = argValue(deps.args, "--from");
    const outDir = argValue(deps.args, "--out") ?? join(workDir, "out");
    const manifest = await build({ workDir, outDir, log: timing.log, ...(from ? { from: resolve(from) } : {}) });
    const listed = readdirSync(outDir).sort().join(", ");
    deps.write(`Grid ${manifest.file}: ${manifest.bytes} bytes, as of ${manifest.asOf}, from ${manifest.source}`);
    deps.write(`Counts: ${GRID_KINDS.map((k) => `${k} ${manifest.counts[k]}`).join(", ")}`);
    deps.write(`In ${outDir}: ${listed}`);
    timing.finish(`finished in ${seconds(Date.now() - started)} s`);
    return 0;
  } catch (error) {
    // Through the timing line, like every other: an error can quote a program's or a download's words.
    timing.finish(`failed after ${seconds(Date.now() - started)} s: ${(error as Error).message}`);
    return 1;
  } finally {
    stop();
  }
}

if (isMainModule(import.meta.url)) {
  process.exitCode = await runMain({
    args: process.argv.slice(2),
    github: process.env.GITHUB_ACTIONS === "true",
    write: (line) => console.log(line),
    onSignal: (signal, handler) => process.once(signal, handler),
    exit: (code) => process.exit(code),
  });
}
