// npm run grid:build [-- --from <dir>] [--out <dir>]
// grid.yml's jobs: --make-plan <file>; --region <id> --plan <file> --out <dir>; --assemble <dir> --plan <file> --out <dir>
// Builds the power-grid layer (docs/PLAN.md T5.5) in data/cache/grid/: the US and Canada's power lines, cables,
// substations and plants from OpenStreetMap extracts, as one PMTiles file, the filtered .osm.pbf it was made from and
// a manifest. .github/workflows/grid.yml runs it every quarter, in jobs (the plan, one for each region, the assembly),
// and publishes the three files as a `grid-<date>` release, the ODbL offer that goes with the method in this repository. Needs osmium-tool and tippecanoe (from apt
// on Ubuntu; neither installs on Windows) and curl.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { mkdir, rm, stat, statfs, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { once } from "node:events";
import { isIP } from "node:net";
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
  /**
   * The oldest extract's date (YYYY-MM-DD), a lagging region's aside (`lagging`): the map shows the grid "as of" it.
   */
  asOf: string;
  /** Regions Geofabrik had made no file for on the others' day, each taken at its own newest one: their dates. */
  lagging?: { id: string; asOf: string }[];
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
  /** A folder with `<id>.osm` or `<id>.osm.pbf` for each region, read instead of downloading. */
  from?: string;
  exec?: Exec;
  freeBytes?: (dir: string) => Promise<number>;
  /** Sent with every download (the intake's, "OutageOps/0.1 (+<site URL>/about/)", by default). */
  userAgent?: string;
  /** Where the time goes: each stage's line (nothing by default; the command prints them with the time). */
  log?: TimingLogger;
  /** How often a long stage says how far it has got (5 minutes by default). */
  heartbeatMs?: number;
  /** The wait between a download's tries; the tests fake it. */
  sleep?: (ms: number) => Promise<void>;
  /** Milliseconds now, for the plan's limit on trying again (PLAN_RETRY_MINUTES); the tests move it with their sleep. */
  clock?: () => number;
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

/** A download or checksum that failed: the build stops, and no release is made that quarter. */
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

/** Which part of the build to run: the whole of it (the default), or one job of grid.yml's. */
export type BuildStep = { kind: "all" } | { kind: "plan" } | { kind: "region"; id: string; plan: GridPlan } | { kind: "assemble"; plan: GridPlan; regionsDir: string };

/**
 * Every region's dated extract, resolved once, so that every region job, re-runs included, downloads the same day's
 * files. Geofabrik makes them all once a day, so one date for all of them, `date`; a region whose newest file is older
 * (Yukon's daily files stopped after 1 December 2026) is taken at its own newest day, its `day`, at most MAX_LAG_DAYS
 * behind.
 */
export type GridPlan = { source: string; date: string; regions: { id: string; url: string; size: number; day?: string }[] };

/** What a region job hands on beside its filtered file, `<id>.osm.pbf`: what the manifest says of the region. */
export type RegionResult = { id: string; url: string; md5: string; timestamp: string; source: string; date: string };

/** The day in a dated extract's name: us-west-261209.osm.pbf is 9 December 2026's. */
const DATED = /-(\d{6})\.osm\.pbf$/;
/**
 * How far behind the others' day a region's newest file may be. Yukon's daily files stopped after 1 December 2026; its
 * folder keeps 1st-of-month files, which may only be the kept dailies of a stopped build rather than new monthly ones.
 * 45 days carries a stopped region through one quarterly run (yukon-261201 on 3 January is 32 days behind) and then
 * fails the plan, naming it (from about 16 January for 261201), so a person looks: rather than leave the region out, or
 * show months-old lines as current. A region that gets a new file each month would stay within it.
 */
export const MAX_LAG_DAYS = 45;
/**
 * Regions that may lag at once. One or two is a region Geofabrik stopped updating; more means its extracts are out of
 * step, and each lagging region costs the assembly a removeid and a merge of the whole grid: the plan fails instead.
 */
export const MAX_LAGGING = 3;
const DAY_MS = 86_400_000;
/** A YYMMDD day as milliseconds, or NaN when it isn't a real day. */
function dayMs(day: string): number {
  const m = /^(\d{2})(\d{2})(\d{2})$/.exec(day);
  if (!m) return Number.NaN;
  const ms = Date.UTC(2000 + Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const d = new Date(ms);
  return d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]) ? ms : Number.NaN;
}
/** Days from `older` to `newer`. */
const daysBehind = (older: string, newer: string) => Math.round((dayMs(newer) - dayMs(older)) / DAY_MS);

/** Tries of one download, a broken one resumed where it stopped, before the build gives up on it (Geofabrik asks for a limit). */
export const DOWNLOAD_TRIES = 5;
/**
 * curl's exits for a transfer that broke off, which a later try resumes: no DNS answer, no connection, a timeout or a
 * stall (--speed-limit), a TLS or HTTP/2 stream reset, a reply cut short, an empty reply, a failed send or receive.
 */
const RESUMABLE = new Set([6, 7, 16, 18, 28, 35, 52, 55, 56, 92]);
/** HTTP answers (curl's exit 22) that pass: a timeout, too many requests, the server's own trouble. A 404 or a 416 doesn't. */
const PASSING_STATUS = (status: number) => status === 408 || status === 429 || status >= 500;
/** curl's exit when the server ignored the range: what is there can't be added to, so it is deleted and the next try starts at 0. */
const RANGE_IGNORED = 33;
/** The waits before the 2nd to 5th tries of a download or a small request: about 7.5 minutes in all, of a region's 330. */
const TRY_WAITS_MS = [30_000, 60_000, 120_000, 240_000];
/**
 * Tries of each of the plan's HEAD requests after a passing failure, with the download's waits (TRY_WAITS_MS). A 404 or
 * another lasting answer fails at once, so a missing file is named.
 */
export const PLAN_TRIES = 5;
/**
 * Tries of a region's .md5, its first request, waiting 30 and 60 s. Grids #4 and #5 (27 December 2026) had 9 of 42
 * region jobs refused there (curl exit 7), about 1 in 5, while the next job, on another runner, connected within 10 to
 * 60 s; Grid #4's all passed on new runners. So the refusal belongs to the runner (its address, or its route), not to
 * the hour. Whether waiting on the same runner ever helps isn't known, so a short refusal gets 90 s, then the addresses are
 * tried one by one (findAddress), then the region fails and grid.yml's next pass runs it on a new runner.
 */
export const MD5_TRIES = 3;
/**
 * curl's exits when no HTTP answer came, as the log says them: the addresses are then tried one by one. curl itself goes
 * through a host's addresses only until one takes the connection, so after a 35, 52 or 56 the others are untried. A
 * failed name lookup (6) leaves no address to try, and an HTTP error is an answer.
 */
const NO_ANSWER = new Map([
  [7, "no connection"],
  [28, "no answer in time"],
  [35, "no TLS connection"],
  [52, "an empty answer"],
  [56, "a broken connection"],
]);
/** curl's exits when a held address isn't reached any more, so it is let go (letGo). */
const NOT_REACHED = new Set([7, 28]);
/**
 * The plan makes its HEAD requests one after another, two or more for each of its 19 regions, in a job of 15 minutes.
 * It tries again only while the next try would start within this many minutes of the plan's start, so a long refusal
 * ends as a named failure about 11 minutes in (the last try's 60 s on top), not as the job killed at its timeout.
 */
export const PLAN_RETRY_MINUTES = 10;

/** A HEAD request answered with an error, or a redirect to nowhere: curl, without -f, exits 0 on it. */
class HeadAnswered extends DownloadFailed {
  readonly status: number;
  constructor(status: number) {
    super(`the HEAD request answered ${status}`);
    this.status = status;
  }
}

/** Whether a HEAD request failed without any HTTP answer: curl's own failure, however it was wrapped on the way. */
function gotNoAnswer(error: unknown): boolean {
  return error instanceof ExecError || (error instanceof Error && error.cause !== undefined && gotNoAnswer(error.cause));
}

/** Why a curl failure passes (a broken or refused connection, a timeout, a 408, 429 or 5xx), or undefined when it doesn't. */
function passingFailure(error: unknown): string | undefined {
  if (error instanceof HeadAnswered) return PASSING_STATUS(error.status) ? `HTTP ${error.status}` : undefined;
  const exit = error instanceof ExecError ? error.exitCode : undefined;
  const status = exit === 22 ? Number(/returned error: (\d{3})/.exec((error as Error).message)?.[1]) : undefined;
  if (status !== undefined && PASSING_STATUS(status)) return `HTTP ${status}`;
  if (exit !== undefined && RESUMABLE.has(exit)) return `curl exit ${exit}`;
  return undefined;
}

/** A transfer slower than this for SPEED_TIME seconds is a stall: curl ends it, and the next try resumes it. */
const SPEED_LIMIT = "51200";
const SPEED_TIME = "300";

/**
 * Runs a part of the build (BuildStep). The plan resolves every region's dated extract; a region downloads its
 * extract, checks its md5, filters it and leaves the filtered file and its RegionResult in outDir; the assembly
 * checks that every region is there, from the plan's day, then merges them, makes the tiles and the manifest. The
 * whole build does the three in turn, or, with `from`, reads local files instead of the first two.
 */
async function runBuild(opts: BuildGridOptions, step: BuildStep): Promise<GridManifest | GridPlan | RegionResult> {
  const { config, now } = opts;
  const exec = opts.exec ?? defaultExec;
  const freeBytes = opts.freeBytes ?? diskFree;
  const agent = opts.userAgent ?? userAgent(loadIntakeConfig().siteUrl);
  const log: TimingLogger = opts.log ?? (() => undefined);
  const heartbeatMs = opts.heartbeatMs ?? 5 * 60 * 1000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const clock = opts.clock ?? Date.now;
  /**
   * Runs one stage, timed. While it runs it says, every heartbeatMs, how long it has taken and, from `progress`, how
   * far it has got: a run cut off by its timeout still shows where it was.
   */
  const timed = async <T>(what: string, run: () => Promise<T>, progress?: () => Promise<string | undefined>): Promise<{ value: T; ms: number }> => {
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
      return { value: await run(), ms: Date.now() - started };
    } finally {
      running = false;
      clearInterval(timer);
    }
  };
  for (const region of config.regions) checkExtractUrl(region.url);
  const workDir = resolve(opts.workDir);
  const outDir = resolve(opts.outDir);
  const date = now.toISOString().slice(0, 10);
  const filteredDir = step.kind === "region" ? outDir : step.kind === "assemble" ? resolve(step.regionsDir) : join(workDir, "filtered");
  if (step.kind !== "plan") {
    checkOutDir(outDir, workDir, opts.from);
    if (step.kind === "assemble" && isWithin(filteredDir, outDir)) throw new Error(`--out ${outDir} is emptied before the build, so it can't hold the regions' files`);
    await mkdir(workDir, { recursive: true });
    await rm(outDir, { recursive: true, force: true });
    await mkdir(outDir, { recursive: true });
  }

  // https only, redirects included: curl never lets --proto-redir allow what --proto denies. Geofabrik's -latest links
  // redirect to their dated file with an http Location on the same host, so resolveExtract follows that one hop
  // itself, over https.
  const curl = ["-fsSL", "--proto", "=https", "--proto-redir", "=https", "--max-redirs", "3", "-A", agent];
  // No curl --retry: tryAgain is the one retry, with its own waits and lines (curl's would multiply them).
  const curlHead = ["-sS", "-I", "--proto", "=https", "--max-time", "60", "-A", agent, "-w", "\\n%{http_code} %{redirect_url}"];

  /** The address findAddress found, which curl is held to (--resolve) until it isn't reached any more. */
  let held: { host: string; address: string } | undefined;
  const pin = () => (held ? ["--resolve", `${held.host}:443:${held.address}`] : []);
  /**
   * Runs a request of a region's, letting the held address go when it isn't reached, so the next try may use any.
   * `sending`: whether it sent anything this time. curl ends a stalled transfer with a 28 too, and the address that was
   * sending is the one to resume from.
   */
  const letGo = async <T>(id: string, run: () => Promise<T>, sending?: () => Promise<boolean>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      const exit = error instanceof ExecError ? error.exitCode : undefined;
      if (held && exit !== undefined && NOT_REACHED.has(exit) && !(exit === 28 && (await sending?.()))) {
        log(`${id}: ${held.address} isn't reached any more; any address may be used again`, "stage");
        held = undefined;
      }
      throw error;
    }
  };

  /**
   * After a region's .md5 got no answer (`why`): the host's addresses (getent ahosts), and a connect test of 5 s to
   * each IPv4 one, both logged, which tells one bad server from a runner that can't reach any (a runner has no IPv6).
   * The test is curl's own HEAD of the same file, so TLS and the server's answer count. Gives the first address that
   * answered with a 2xx or 3xx, else the first that answered at all, or why there is none.
   */
  const findAddress = async (id: string, why: string, url: string): Promise<{ address: string } | { none: string }> => {
    const host = new URL(url).hostname;
    let found: string[] = [];
    try {
      const { stdout } = await exec("getent", ["ahosts", host]);
      found = [...new Set(stdout.split("\n").map((line) => line.trim().split(/\s+/)[0] as string))].filter((a) => isIP(a) !== 0);
      log(`${id}: ${why} for the .md5; ${host} is ${found.join(", ") || "no address"}`, "stage");
    } catch (error) {
      log(`${id}: ${why} for the .md5, and ${host}'s addresses couldn't be looked up (${(error as Error).message})`, "stage");
    }
    const ipv4 = found.filter((a) => isIP(a) === 4);
    if (ipv4.length === 0) return { none: "no IPv4 address was found for the host" };
    let good: string | undefined;
    let answered: string | undefined;
    const results: string[] = [];
    for (const ip of ipv4) {
      try {
        const args = ["-sS", "-I", "--proto", "=https", "--connect-timeout", "5", "--max-time", "10", "-A", agent, "-w", "\\n%{http_code}", "--resolve", `${host}:443:${ip}`, url];
        const { stdout } = await exec("curl", args);
        const status = /(\d{3})\s*$/.exec(stdout)?.[1] ?? "?";
        results.push(`${ip} answered (HTTP ${status})`);
        answered ??= ip;
        if (/^[23]/.test(status)) good ??= ip;
      } catch (error) {
        results.push(`${ip} failed (curl exit ${error instanceof ExecError ? (error.exitCode ?? "none") : "none"})`);
      }
    }
    log(`${id}: connect test: ${results.join(", ")}`, "stage");
    const address = good ?? answered;
    return address === undefined ? { none: `none of the host's ${ipv4.length} IPv4 addresses answered this machine, so another one has to try` } : { address };
  };

  const timestampOf = async (id: string, file: string) => {
    const read = () => exec("osmium", ["fileinfo", "-g", "header.option.osmosis_replication_timestamp", file]);
    const { value: { stdout }, ms } = await timed(`reading ${id}'s timestamp`, read);
    const value = stdout.trim();
    return { timestamp: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value) ? value : `${date}T00:00:00Z`, ms };
  };
  /** Reads the extract's date and filters it into filteredDir, with the time each took: its timestamp. */
  const filterTimed = async (id: string, input: string) => {
    const read = await timestampOf(id, input);
    const output = join(filteredDir, `${id}.osm.pbf`);
    const { ms } = await timed(`filtering ${id}`, () => exec("osmium", ["tags-filter", "-t", "-O", "-o", output, input, POWER_FILTER]));
    log(`${id}: filtered in ${seconds(ms)} s, its date read in ${seconds(read.ms)} s`, "stage");
    return read.timestamp;
  };

  /**
   * Runs a small request, made up to `most` times while it fails in a passing way (passingFailure); with `until`, a
   * time from clock(), only while the next try would start by then.
   */
  const tryAgain = async <T>(what: string, most: number, run: () => Promise<T>, until?: number): Promise<T> => {
    for (let tries = 1; ; tries++) {
      try {
        return await run();
      } catch (error) {
        const why = passingFailure(error);
        if (why === undefined || tries >= most) throw error;
        const wait = TRY_WAITS_MS[tries - 1] ?? TRY_WAITS_MS.at(-1)!;
        if (until !== undefined && clock() + wait > until) {
          throw new DownloadFailed(`${what} failed (${why}, try ${tries} of ${most}); the plan's ${PLAN_RETRY_MINUTES} minutes of trying again are used up: ${(error as Error).message}`, { cause: error });
        }
        log(`${what} failed (${why}, try ${tries} of ${most}); trying again in ${seconds(wait)} s`, "stage");
        await sleep(wait);
      }
    }
  };

  /** Runs a download step; its failure is a DownloadFailed, unless the disk filled. */
  const fetching = async <T>(what: string, run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof DownloadFailed) throw error;
      if (error instanceof ExecError && error.exitCode === CURL_WRITE_ERROR) {
        throw new Error(`${what}: the disk filled during the download (curl exit 23): ${error.message}`, { cause: error });
      }
      throw new DownloadFailed(`${what}: ${(error as Error).message}`, { cause: error });
    }
  };

  /**
   * The extract's address and size, from HEAD requests made over https only and without -L. A redirect (Geofabrik's
   * -latest links answer 307 with an http Location for the dated file) is followed by hand: on the same host only,
   * moved to https, and checked like any extract link. A 408, 429 or 5xx is asked again (tryAgain); any other host,
   * status or a missing size is a DownloadFailed.
   */
  const resolveExtract = async (url: string, until: number): Promise<{ url: string; size: number }> => {
    const host = new URL(url).hostname;
    let current = url;
    for (let hop = 0; hop <= 3; hop++) {
      const at = current;
      const ask = async () => {
        const { stdout } = await exec("curl", [...curlHead, at]);
        // The headers, then -w's line: the final response's status and redirect address.
        const text = stdout.trimEnd();
        const cut = text.lastIndexOf("\n");
        const status = /^(\d{3}) ?(\S*)$/.exec(text.slice(cut + 1).trim());
        if (!status) throw new DownloadFailed("the HEAD request gave no status");
        const code = Number(status[1]);
        if (PASSING_STATUS(code)) throw new HeadAnswered(code);
        return { text, cut, status, code };
      };
      const { text, cut, status, code } = await fetching("the HEAD request", () => tryAgain(`the HEAD request of ${at}`, PLAN_TRIES, ask, until));
      if (code === 200) {
        const size = contentLength(cut === -1 ? "" : text.slice(0, cut));
        if (size === undefined) throw new DownloadFailed("the HEAD request gave no size");
        return { url: current, size };
      }
      if (code < 300 || code > 399 || !status[2]) throw new HeadAnswered(code);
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
   * Every region's dated extract, all of one day. Geofabrik makes them one region at a time, about 23:00 to 02:00 UTC,
   * so while it does, some regions' -latest are a day ahead: those take the newest day every region has, which
   * Geofabrik still keeps (about a week of them), by the same address with that day in it. A region whose newest file
   * is older still doesn't drag the others back: it is taken at its own day, named in the plan, at most MAX_LAG_DAYS
   * behind and MAX_LAGGING of them. Older is more than a day behind the reference: the newest day at least half the
   * regions have, so one region ahead of the rest can't make the rest lag.
   */
  const makePlan = async (): Promise<GridPlan> => {
    const until = clock() + PLAN_RETRY_MINUTES * 60_000;
    const latest: (GridPlan["regions"][number] & { day: string })[] = [];
    for (const region of config.regions) {
      const { value: target, ms } = await timed(`resolving ${region.id}`, () => resolveExtract(region.url, until));
      log(`${region.id}: ${count(target.size)} bytes at ${target.url} (found in ${seconds(ms)} s)`, "stage");
      const day = DATED.exec(target.url)?.[1];
      if (!day) throw new Error(`${region.id}'s link answered with a file, not a redirect to a dated one, so its day isn't known (${target.url})`);
      latest.push({ id: region.id, ...target, day });
    }
    const newestFirst = latest.map((r) => r.day).sort().reverse();
    const reference = newestFirst[Math.ceil(newestFirst.length / 2) - 1] as string;
    const common = latest.map((r) => r.day).filter((d) => daysBehind(d, reference) <= 1).sort()[0] as string;
    const behind = latest.filter((r) => r.day < common);
    if (behind.length > MAX_LAGGING) {
      throw new Error(`${behind.length} regions are behind the others' ${common} (${behind.map((r) => `${r.id} ${r.day}`).join(", ")}): more than ${MAX_LAGGING}, so Geofabrik's extracts are out of step; run Grid again later (docs/runbook.md, "Power grid")`);
    }
    const regions: GridPlan["regions"] = [];
    for (const r of latest) {
      if (r.day === common) {
        regions.push({ id: r.id, url: r.url, size: r.size });
        continue;
      }
      if (r.day < common) {
        const behind = daysBehind(r.day, common);
        if (behind > MAX_LAG_DAYS) {
          throw new Error(`${r.id}'s newest file is ${r.day}'s, ${behind} days behind the others' ${common}: more than ${MAX_LAG_DAYS}, so Geofabrik may have stopped making it (docs/runbook.md, "Power grid")`);
        }
        log(`${r.id}: its newest file is ${r.day}'s, ${behind} days behind the others' ${common}: it is used as it is, named in the plan and the manifest`, "stage");
        regions.push({ id: r.id, url: r.url, size: r.size, day: r.day });
        continue;
      }
      const older = r.url.replace(DATED, `-${common}.osm.pbf`);
      log(`${r.id}: ${r.day}'s file is newer than another region's; using ${common}'s, the newest day every region has`, "stage");
      try {
        const target = await resolveExtract(older, until);
        regions.push({ id: r.id, ...target });
      } catch (error) {
        // Only a 404 says the file isn't there: a refusal, or the plan's retries used up, says nothing about it.
        if (!(error instanceof HeadAnswered && error.status === 404)) {
          // Only a runner that got no answer is worth changing: a 429 or 5xx is Geofabrik being busy, for any runner.
          const advice = gotNoAnswer(error) ? "a new runner may reach it: the next plan job, or Re-run failed jobs" : "run Grid again in a few hours";
          throw new Error(`couldn't check ${r.id}'s file for ${common}, the newest day every region has (${(error as Error).message}); ${advice}`, { cause: error });
        }
        throw new Error(`${config.source}'s extracts have no day every region has: ${r.id} has no file for ${common} (${(error as Error).message}); run Grid again in a few hours`, { cause: error });
      }
    }
    return { source: config.source, date: common, regions };
  };

  /**
   * Downloads the extract to `path`, a broken transfer resumed where it stopped (curl -C -) up to DOWNLOAD_TRIES
   * tries in all. The address is the plan's dated file, which doesn't change under a resumed download.
   */
  const download = async (id: string, url: string, size: number, path: string) => {
    const bytes = () => stat(path).then((s) => s.size, () => 0);
    for (let tries = 1; ; tries++) {
      const before = await bytes();
      try {
        await letGo(id, () => exec("curl", [...curl, ...pin(), "-S", "-C", "-", "--speed-limit", SPEED_LIMIT, "--speed-time", SPEED_TIME, "-o", path, url]), async () => (await bytes()) > before);
        return;
      } catch (error) {
        const exit = error instanceof ExecError ? error.exitCode : undefined;
        const passing = passingFailure(error) ?? (exit === RANGE_IGNORED ? `curl exit ${exit}` : undefined);
        if (passing === undefined || tries >= DOWNLOAD_TRIES) throw error;
        if (exit === RANGE_IGNORED) await rm(path, { force: true });
        const got = await bytes();
        const wait = TRY_WAITS_MS[tries - 1] ?? TRY_WAITS_MS.at(-1)!;
        log(`${id}: the download broke off at ${count(got)} of ${count(size)} bytes (${passing}, try ${tries} of ${DOWNLOAD_TRIES}); resuming in ${seconds(wait)} s`, "stage");
        await sleep(wait);
      }
    }
  };

  /**
   * One region of the plan: the free disk, the checksum (the dated file's own .md5) and the extract, each checked,
   * then read, filtered and deleted. A download whose md5 doesn't match is deleted and made once more from the start;
   * a download that fails, osmium's errors and a full disk stop the build.
   */
  const fetchRegion = async (target: GridPlan["regions"][number], plan: GridPlan): Promise<RegionResult> => {
    const id = target.id;
    const path = join(workDir, `${id}-extract.osm.pbf`);
    const free = await freeBytes(workDir);
    if (free < target.size + SPARE_BYTES) {
      throw new Error(`Not enough disk for ${id}: ${free} bytes free, ${target.size + SPARE_BYTES} needed (the extract and 1 GB)`);
    }
    // A time limit of its own: the extract's download has none, but a checksum file takes seconds.
    const askSum = () => tryAgain(`${id}: the .md5`, MD5_TRIES, () => letGo(id, () => exec("curl", [...curl, ...pin(), "--max-time", "120", `${target.url}.md5`])));
    const getSum = () =>
      fetching("the .md5", async () => {
        try {
          return await askSum();
        } catch (error) {
          const why = error instanceof ExecError && error.exitCode !== undefined ? NO_ANSWER.get(error.exitCode) : undefined;
          if (why === undefined) throw error;
          const found = await findAddress(id, why, `${target.url}.md5`);
          if ("none" in found) throw new DownloadFailed(`the .md5: ${(error as Error).message}; ${found.none}`);
          const host = new URL(target.url).hostname;
          held = { host, address: found.address };
          log(`${id}: using ${found.address} for ${host} from here on`, "stage");
          return await askSum();
        }
      });
    const { value: sum, ms: sumMs } = await timed(`fetching ${id}'s md5`, getSum);
    const md5 = /^([0-9a-f]{32})\b/i.exec(sum.stdout.trim())?.[1]?.toLowerCase();
    if (!md5) throw new DownloadFailed(`${id}: the .md5 file has no checksum`);
    await rm(path, { force: true });
    let problem = "";
    for (let attempt = 1; attempt <= 2; attempt++) {
      const sofar = async () => `${count((await stat(path)).size)} of ${count(target.size)} bytes`;
      // A partial file is kept only between download's own tries: a download that gives up, or a full disk, leaves none.
      const got = await timed(`downloading ${id}`, () => fetching("the extract", () => download(id, target.url, target.size, path)), sofar).catch(async (error: unknown) => {
        await rm(path, { force: true });
        throw error;
      });
      log(`${id}: downloaded in ${seconds(got.ms)} s (${(target.size / Math.max(got.ms, 1) / 1000).toFixed(1)} MB/s), its .md5 in ${seconds(sumMs)} s`, "stage");
      const { value: hash, ms } = await timed(`checking ${id}'s md5`, () => hashFile(path, "md5"));
      log(`${id}: md5 ${hash === md5 ? "matched" : "didn't match"} in ${seconds(ms)} s`, "stage");
      // A bad file is deleted: curl -C - on a file already complete would leave it as it is.
      if (hash !== md5) {
        await rm(path, { force: true });
        problem = `checksum ${hash}, expected ${md5}`;
        continue;
      }
      try {
        const timestamp = await filterTimed(id, path);
        return { id, url: target.url, md5, timestamp, source: plan.source, date: target.day ?? plan.date };
      } finally {
        // Gone before the next download, whether osmium read it or failed on it.
        await rm(path, { force: true });
      }
    }
    throw new DownloadFailed(`${id}: ${problem}`);
  };

  if (step.kind === "plan") return makePlan();
  if (step.kind === "region") {
    const target = step.plan.regions.find((r) => r.id === step.id);
    if (!target) throw new Error(`the plan has no region ${step.id}`);
    checkExtractUrl(target.url);
    log(`tools: osmium ${await toolVersion(exec, "osmium")}`, "stage");
    const result = await fetchRegion(target, step.plan);
    await writeFile(join(outDir, `${step.id}.json`), stableJson(result));
    return result;
  }

  const tools = { osmium: await toolVersion(exec, "osmium"), tippecanoe: await toolVersion(exec, "tippecanoe") };
  log(`tools: osmium ${tools.osmium}, tippecanoe ${tools.tippecanoe}`, "stage");
  let extracts: GridManifest["extracts"] = [];
  /** The plan's lagging regions and their days. */
  let behind = new Map<string, string>();
  if (opts.from) {
    await rm(filteredDir, { recursive: true, force: true });
    await mkdir(filteredDir, { recursive: true });
    for (const region of config.regions) {
      const input = [".osm.pbf", ".osm"].map((ext) => join(opts.from!, `${region.id}${ext}`)).find((p) => existsSync(p));
      if (!input) throw new Error(`${opts.from} has no ${region.id}.osm.pbf or ${region.id}.osm`);
      const { value: md5, ms } = await timed(`checking ${region.id}'s md5`, () => hashFile(input, "md5"));
      log(`${region.id}: md5 read in ${seconds(ms)} s`, "stage");
      const timestamp = await filterTimed(region.id, input);
      extracts.push({ id: region.id, url: region.url, md5, timestamp });
    }
  } else if (step.kind === "all") {
    await rm(filteredDir, { recursive: true, force: true });
    await mkdir(filteredDir, { recursive: true });
    const plan = await makePlan();
    behind = laggingOf(plan);
    const started = Date.now();
    for (const target of plan.regions) {
      const { id, url, md5, timestamp } = await fetchRegion(target, plan);
      extracts.push({ id, url, md5, timestamp });
    }
    log(`${config.source}: every region in ${seconds(Date.now() - started)} s`, "stage");
  } else {
    extracts = readRegions(config, step.plan, filteredDir);
    behind = laggingOf(step.plan);
    log(`regions: all ${extracts.length}, from ${config.source}'s extracts of ${step.plan.date}${laggingNote(step.plan)}`, "stage");
  }

  const pbfName = `power-${date}.osm.pbf`;
  const pbf = join(outDir, pbfName);
  const filteredOf = (id: string) => join(filteredDir, `${id}.osm.pbf`);
  const current = extracts.filter((e) => !behind.has(e.id)).map((e) => filteredOf(e.id));
  const behindFiles = extracts
    .filter((e) => behind.has(e.id))
    .map((e) => ({ id: e.id, day: behind.get(e.id) as string, path: filteredOf(e.id) }))
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
  const merged = await timed("merging", () => mergeExtracts(exec, current, behindFiles, workDir, pbf));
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

  const asOf = extracts.filter((e) => !behind.has(e.id)).map((e) => e.timestamp.slice(0, 10)).sort()[0] ?? date;
  const lagging = extracts.filter((e) => behind.has(e.id)).map((e) => ({ id: e.id, asOf: e.timestamp.slice(0, 10) }));
  for (const l of lagging) {
    // Its file's own date (osmium fileinfo), which falls back to the build's day when the file has none.
    if (l.asOf >= asOf) throw new Error(`${l.id}'s extract is dated ${l.asOf}, not older than the others' ${asOf}: it isn't the plan's file of an older day, or it has no date`);
  }
  const manifest: GridManifest = {
    file,
    built: `${now.toISOString().slice(0, 19)}Z`,
    asOf,
    ...(lagging.length > 0 ? { lagging } : {}),
    bytes,
    sha256: await hashFile(tiles, "sha256"),
    pbf: { file: pbfName, bytes: (await stat(pbf)).size, sha256: await hashFile(pbf, "sha256") },
    source: config.source,
    extracts,
    tools,
    counts,
  };
  await writeFile(join(outDir, "manifest.json"), stableJson(manifest));
  return manifest;
}

/** The plan's lagging regions, with their days. */
const laggingOf = (plan: GridPlan) => new Map(plan.regions.filter((r) => r.day !== undefined).map((r) => [r.id, r.day as string]));
/** ", yukon's of 261201" for each lagging region, or "". */
const laggingNote = (plan: GridPlan) => [...laggingOf(plan)].map(([id, day]) => `, ${id}'s of ${day}`).join("");

/**
 * Merges the regions' filtered files into `out`. Geofabrik cuts its extracts with whole ways, so a line on a border is
 * in both neighbours' files; from one day the copies are the same object, which osmium merge writes once. From two days
 * they can be two versions, and osmium merge keeps every version it is given ("Do not use this command to merge
 * non-history files with data from different points in time", its manual), so osmium export would draw such a line
 * twice. So with lagging regions (`behind`, freshest first) the current regions are merged first, then each lagging
 * region's file loses every object the merged file has (osmium removeid -I, which reads each object's own id only, not
 * the nodes and members it refers to: osmium-tool's src/id_file.cpp), so the fresher copy wins, and is merged in. One
 * case is accepted: an object deleted from a current region since the lagging day, or retagged so the filter drops it,
 * isn't in the merged file, so the lagging region's old copy stays. For a border object over a month, that is rare.
 */
export async function mergeExtracts(exec: Exec, current: string[], behind: { id: string; path: string }[], workDir: string, out: string): Promise<void> {
  if (current.length === 0) throw new Error("no region is from the plan's own day: there is nothing current to merge the lagging regions into");
  if (behind.length === 0) {
    await exec("osmium", ["merge", "-O", "-o", out, ...current]);
    return;
  }
  let sofar = join(workDir, "current.osm.pbf");
  await exec("osmium", ["merge", "-O", "-o", sofar, ...current]);
  for (const [k, region] of behind.entries()) {
    const trimmed = join(workDir, `${region.id}-trimmed.osm.pbf`);
    await exec("osmium", ["removeid", "-O", "-I", sofar, "-o", trimmed, region.path]);
    const next = k === behind.length - 1 ? out : join(workDir, `${basename(sofar, ".osm.pbf")}-${region.id}.osm.pbf`);
    await exec("osmium", ["merge", "-O", "-o", next, sofar, trimmed]);
    sofar = next;
  }
}

/** The whole build: the plan, every region in turn, then the assembly; or, with `from`, local extracts. */
export async function buildGrid(opts: BuildGridOptions): Promise<GridManifest> {
  return (await runBuild(opts, { kind: "all" })) as GridManifest;
}

/** grid.yml's first job: every region's dated extract, from one day. Touches no folder. */
export async function planGrid(opts: BuildGridOptions): Promise<GridPlan> {
  return (await runBuild(opts, { kind: "plan" })) as GridPlan;
}

/** grid.yml's region job: outDir is emptied, then given `<id>.osm.pbf`, filtered, and `<id>.json`, its RegionResult. */
export async function buildRegion(opts: BuildGridOptions & { id: string; plan: GridPlan }): Promise<RegionResult> {
  return (await runBuild(opts, { kind: "region", id: opts.id, plan: opts.plan })) as RegionResult;
}

/** grid.yml's last job: the regions' files from regionsDir, checked against the plan, merged and tiled into outDir. */
export async function assembleGrid(opts: BuildGridOptions & { plan: GridPlan; regionsDir: string }): Promise<GridManifest> {
  return (await runBuild(opts, { kind: "assemble", plan: opts.plan, regionsDir: opts.regionsDir })) as GridManifest;
}

const TIMESTAMP_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** A plan read back from its file: the config's source and regions, each a dated extract of the plan's day. */
export function parsePlan(text: string, config: GridConfig): GridPlan {
  const plan = JSON.parse(text) as GridPlan;
  const bad = (why: string) => new Error(`the plan ${why}`);
  if (plan?.source !== config.source) throw bad(`isn't ${config.source}'s`);
  if (typeof plan.date !== "string" || !/^\d{6}$/.test(plan.date)) throw bad("has no day");
  if (!Array.isArray(plan.regions) || plan.regions.map((r) => r?.id).join(",") !== config.regions.map((r) => r.id).join(",")) throw bad("doesn't list config/grid.json's regions");
  if (Number.isNaN(dayMs(plan.date))) throw bad("has no day");
  if (!plan.regions.some((r) => r?.day === undefined)) throw bad("has no region from its own day");
  if (plan.regions.filter((r) => r?.day !== undefined).length > MAX_LAGGING) throw bad(`names more than ${MAX_LAGGING} regions as behind`);
  for (const r of plan.regions) {
    checkExtractUrl(r.url);
    // A lagging region (makePlan) is the one exception to the plan's day: its own day, older, within MAX_LAG_DAYS.
    if (r.day !== undefined) {
      if (typeof r.day !== "string" || Number.isNaN(dayMs(r.day))) throw bad(`'s ${r.id}'s day isn't a day`);
      if (DATED.exec(r.url)?.[1] !== r.day) throw bad(`has ${r.id} from another day`);
      if (r.day >= plan.date) throw bad(`: ${r.id} is named as behind, but isn't`);
      if (daysBehind(r.day, plan.date) > MAX_LAG_DAYS) throw bad(`: ${r.id} is more than ${MAX_LAG_DAYS} days behind`);
    } else if (DATED.exec(r.url)?.[1] !== plan.date) throw bad(`has ${r.id} from another day`);
    const own = config.regions.find((c) => c.id === r.id)?.url.replace("-latest.osm.pbf", `-${r.day ?? plan.date}.osm.pbf`);
    if (r.url !== own) throw bad(`'s ${r.id}'s address isn't its region's`);
    if (!Number.isSafeInteger(r.size) || r.size <= 0) throw bad(`has no size for ${r.id}`);
  }
  return plan;
}

/**
 * The regions' results in regionsDir, each checked: every region of the config there with its filtered file, each
 * from the plan's source, day and address. A region missing is one whose job failed or never ran.
 */
export function readRegions(config: GridConfig, plan: GridPlan, dir: string): GridManifest["extracts"] {
  const missing: string[] = [];
  const wrong: string[] = [];
  const extracts: GridManifest["extracts"] = [];
  for (const region of config.regions) {
    const json = join(dir, `${region.id}.json`);
    if (!existsSync(json) || !existsSync(join(dir, `${region.id}.osm.pbf`))) {
      missing.push(region.id);
      continue;
    }
    const r = JSON.parse(readFileSync(json, "utf8")) as RegionResult;
    const planned = plan.regions.find((p) => p.id === region.id);
    const ok = r.id === region.id && r.source === config.source && r.date === (planned?.day ?? plan.date) && r.url === planned?.url && /^[0-9a-f]{32}$/.test(r.md5) && TIMESTAMP_UTC.test(r.timestamp);
    if (ok) extracts.push({ id: r.id, url: r.url, md5: r.md5, timestamp: r.timestamp });
    else wrong.push(region.id);
  }
  if (missing.length > 0) throw new Error(`no result for ${missing.join(", ")}: their jobs failed or didn't run (Actions, the run, Re-run failed jobs)`);
  if (wrong.length > 0) throw new Error(`${wrong.join(", ")}: not from the plan's ${config.source} extracts of ${plan.date}${laggingNote(plan) ? ` (${laggingNote(plan).slice(2)})` : ""}`);
  return extracts;
}

function argValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} needs a value`);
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
  /** The build's step with config/grid.json and the time now, by default. */
  build?: (opts: { workDir: string; outDir: string; from?: string; log: TimingLogger; step: BuildStep }) => Promise<GridManifest | GridPlan | RegionResult>;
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
  const build = deps.build ?? (({ step, ...opts }) => runBuild({ config: loadGridConfig(), now: new Date(), ...opts }, step));
  try {
    const workDir = join(REPO_ROOT, "data/cache/grid");
    const from = argValue(deps.args, "--from");
    const planFile = argValue(deps.args, "--plan");
    const makePlan = argValue(deps.args, "--make-plan");
    const region = argValue(deps.args, "--region");
    const regionsDir = argValue(deps.args, "--assemble");
    const readPlan = () => {
      if (!planFile) throw new Error("--region and --assemble need --plan <file>");
      return parsePlan(readFileSync(planFile, "utf8"), loadGridConfig());
    };
    const step: BuildStep = makePlan ? { kind: "plan" } : region ? { kind: "region", id: region, plan: readPlan() } : regionsDir ? { kind: "assemble", plan: readPlan(), regionsDir: resolve(regionsDir) } : { kind: "all" };
    const outDir = argValue(deps.args, "--out") ?? join(workDir, "out");
    const done = await build({ workDir, outDir, log: timing.log, step, ...(from ? { from: resolve(from) } : {}) });
    if (step.kind === "plan" && makePlan) {
      const plan = done as GridPlan;
      mkdirSync(dirname(resolve(makePlan)), { recursive: true });
      writeFileSync(makePlan, stableJson(plan));
      deps.write(`Plan: ${plan.regions.length} regions from ${plan.source}'s extracts of ${plan.date}, in ${makePlan}`);
    } else if (step.kind === "region") {
      const r = done as RegionResult;
      deps.write(`Region ${r.id}: as of ${r.timestamp}, md5 ${r.md5}, in ${outDir}`);
    } else {
      const manifest = done as GridManifest;
      const listed = readdirSync(outDir).sort().join(", ");
      deps.write(`Grid ${manifest.file}: ${manifest.bytes} bytes, as of ${manifest.asOf}, from ${manifest.source}`);
      deps.write(`Counts: ${GRID_KINDS.map((k) => `${k} ${manifest.counts[k]}`).join(", ")}`);
      deps.write(`In ${outDir}: ${listed}`);
    }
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
