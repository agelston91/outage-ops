// npm run review: the review desk at http://127.0.0.1:4322/ (docs/PLAN.md, Phase 4). It listens on this machine only
// and answers only this machine's own pages: the queue holds evidence quotes, and its writes publish incidents.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { Context } from "hono";
import { CAUSES, ID_PATTERN, OE417_ID_PATTERN, REJECT_REASONS } from "@oo/schema";
import { loadReference } from "@oo/schema";
import type { IncidentInput, QueueItem, RejectReason } from "@oo/schema";
import { loadGazetteer } from "@oo/pipeline/geo/gazetteer";
import { loadOverrides } from "@oo/pipeline/geo/geocode";
import { loadIntakeConfig } from "@oo/pipeline/intake/config";
import { userAgent } from "@oo/pipeline/intake/http";
import { leadHttp } from "@oo/pipeline/leads/check";
import { loadLeadsConfig } from "@oo/pipeline/leads/eaton";
import { releaseArchived, sessionRelease } from "@oo/pipeline/leads/release";
import { isMainModule } from "@oo/pipeline/main";
import { openWork } from "@oo/pipeline/workload";
import { StoreError, makeStore } from "./store.ts";
import type { Store } from "./store.ts";

export const HOST = "127.0.0.1";
export const PORT = 4322;
/** The most time one card can log. */
export const MAX_SECONDS = 600;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  // MapLibre's worker is a module file: with nosniff, a module worker needs a JavaScript type.
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".map": "application/json",
  ".woff2": "font/woff2",
};

/** A file of the built page, or index.html for any other path; never a file outside webDir. */
async function staticFile(webDir: string, path: string): Promise<{ body: Buffer; type: string } | undefined> {
  const root = await realpath(webDir).catch(() => undefined);
  if (!root) return undefined;
  const wanted = resolve(root, `.${decodeURIComponent(path)}`);
  const inside = wanted === root || wanted.startsWith(root + sep);
  for (const file of inside && extname(wanted) ? [wanted, join(root, "index.html")] : [join(root, "index.html")]) {
    try {
      const real = await realpath(file);
      if (real !== root && !real.startsWith(root + sep)) continue;
      return { body: await readFile(real), type: TYPES[extname(real)] ?? "application/octet-stream" };
    } catch {
      // not there: try the page itself
    }
  }
  return undefined;
}

/** OpenFreeMap's Positron, as the site uses; "offline" gives a plain background (the browser tests). */
export const DEFAULT_MAP_STYLE = "https://tiles.openfreemap.org/styles/positron";

/** `mapStyle`: the pin map's style URL, or "offline". The page may fetch from that style's own host only. */
/**
 * `data`: the folder the desk reviews, and whether it is a copy (not the repo's own data/), which the page shows, so a
 * tab on a trial desk can't be taken for the real one.
 */
/**
 * `leads` (T5.6): L's release of an archive-only lead, and the open work in every desk list, which the header shows.
 */
export type AppOptions = {
  reviewer: string;
  webDir?: string;
  port?: number;
  mapStyle?: string;
  data?: { dir: string; copy: boolean };
  leads?: { release: () => Promise<QueueItem | { held: string }>; openWork: () => Promise<{ total: number; lists: Record<string, number> }> };
};

export function makeApp(store: Store, opts: AppOptions): Hono {
  const port = opts.port ?? PORT;
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
  const mapStyle = opts.mapStyle ?? DEFAULT_MAP_STYLE;
  const deskId = randomUUID();
  // MapLibre fetches the style, its tiles, fonts and sprites from the style's host. Its worker is a module file the build
  // serves from this origin, which MapLibre starts directly (it makes a blob only for a worker on another origin).
  const mapHost = mapStyle === "offline" ? "" : ` ${new URL(mapStyle).origin}`;
  const csp = `default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'${mapHost}; worker-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`;
  const app = new Hono();

  // A Host check stops DNS rebinding, an Origin check stops other sites' pages, and since writes take JSON only, a
  // plain HTML form can't send one either.
  app.use("*", async (c, next) => {
    if (!hosts.has(c.req.header("host") ?? "")) return c.text("Forbidden: the review desk answers only http://127.0.0.1", 403);
    const origin = c.req.header("origin");
    if (origin !== undefined && !origins.has(origin)) return c.text("Forbidden: another site's page", 403);
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && !/^application\/json\b/i.test(c.req.header("content-type") ?? "")) {
      return c.text("Writes take JSON", 415);
    }
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("X-Frame-Options", "DENY");
    c.header("Content-Security-Policy", csp);
    await next();
  });

  // Each desk has its own id, which the page reads with the meta and sends with every call. A tab left open from a
  // desk that has stopped would otherwise send its decisions to whatever desk holds the port now, under the old
  // desk's banner; it is told to reload instead. A call without the id (a test, a tool) is let through.
  app.use("/api/*", async (c, next) => {
    const sent = c.req.header("x-desk");
    if (sent !== undefined && sent !== deskId) {
      return c.json({ error: "This tab was opened on a desk that has since stopped, and another desk holds its port now: reload the page to see this desk's data before deciding anything.", stale: true }, 409);
    }
    await next();
  });

  // A broken data file (a queue file left half-merged by git) is the desk's problem, not the request's: a 500 that
  // names the file.
  app.onError((error, c) => {
    if (error instanceof StoreError) return c.json({ error: error.message, issues: error.issues }, error.status);
    console.error(error);
    return c.json({ error: (error as Error).message }, 500);
  });

  /**
   * Seconds on the card, to a tenth: left out, or a number of seconds, 0 or more, capped at 10 minutes (the page caps
   * them too), so a card left open over lunch doesn't skew the log.
   */
  const secondsOf = (value: unknown): { seconds?: number } => {
    if (value === undefined) return {};
    const seconds = typeof value === "number" ? Math.round(value * 10) / 10 : Number.NaN;
    if (!Number.isFinite(seconds) || seconds < 0) throw new StoreError(400, "seconds is the time on the card, a number of seconds, 0 or more");
    return { seconds: Math.min(seconds, MAX_SECONDS) };
  };
  /** The card's version as the queue listed it: every decision names the version it was made on. */
  const versionOf = (value: unknown): string => {
    if (typeof value !== "string" || !/^[0-9a-f]{16}$/.test(value)) throw new StoreError(400, "version is the card's version, as the queue listed it");
    return value;
  };
  const reasonOf = (body: { reason?: unknown }): RejectReason => {
    if (typeof body.reason !== "string" || !(REJECT_REASONS as readonly string[]).includes(body.reason)) {
      throw new StoreError(400, `a reason is one of ${REJECT_REASONS.join(", ")}`);
    }
    return body.reason as RejectReason;
  };
  const bodyOf = async (c: Context) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      throw new StoreError(400, "the request isn't valid JSON");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new StoreError(400, "the request needs a JSON object");
    return body as Record<string, unknown>;
  };

  app.get("/api/meta", async (c) => {
    const work = opts.leads ? await opts.leads.openWork() : undefined;
    return c.json({ reviewer: opts.reviewer, reasons: REJECT_REASONS, mapStyle, desk: deskId, ...(opts.data ? { data: opts.data } : {}), ...(work ? { openWork: work.total } : {}) });
  });

  // L (T5.6): the newest archive-only lead waiting, released as a card, or a 409 saying why it was held.
  app.post("/api/leads/release", async (c) => {
    await bodyOf(c);
    const leads = opts.leads;
    if (!leads) throw new StoreError(409, "this desk has no leads set up");
    const out = await store.inTurn(() => leads.release());
    if ("held" in out) throw new StoreError(409, out.held);
    return c.json((await store.get(out.qid)) ?? out);
  });

  // The edit form's lists (T4.2).
  app.get("/api/reference", (c) => c.json(store.reference()));

  // Published incidents around a point and date, for the merge list (T4.2).
  app.get("/api/incidents/near", async (c) => {
    const number = (name: string, max: number) => {
      const raw = c.req.query(name) ?? "";
      const n = raw.trim() === "" ? Number.NaN : Number(raw);
      if (!Number.isFinite(n) || Math.abs(n) > max) throw new StoreError(400, `${name} is a number from -${max} to ${max}`);
      return n;
    };
    const lat = number("lat", 90);
    const lon = number("lon", 180);
    const date = c.req.query("date") ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) throw new StoreError(400, "date is a day, as YYYY-MM-DD");
    const cause = c.req.query("cause");
    if (cause !== undefined && !(CAUSES as readonly string[]).includes(cause)) throw new StoreError(400, `cause is one of ${CAUSES.join(", ")}`);
    return c.json(await store.near(lat, lon, date, cause));
  });

  // Corrections and retractions of published incidents (T4.4): find one, read it, correct it, retract it.
  app.get("/api/incidents/search", async (c) => c.json(await store.search(c.req.query("q") ?? "")));

  app.get("/api/incidents/:id", async (c) => {
    const found = await store.incident(c.req.param("id"));
    return found ? c.json(found) : c.json({ error: "no such incident" }, 404);
  });

  /** An optional text field of a request: a string when sent. */
  const textOf = (body: Record<string, unknown>, name: string): { [k: string]: string } => {
    const value = body[name];
    if (value === undefined) return {};
    if (typeof value !== "string") throw new StoreError(400, `${name} is text`);
    return { [name]: value };
  };

  app.put("/api/incidents/:id", async (c) => {
    const body = await bodyOf(c);
    if (!body.input || typeof body.input !== "object") throw new StoreError(400, "input is the incident's fields, as the edit form has them");
    const changed = await store.correct(c.req.param("id"), body.input as IncidentInput, opts.reviewer, { version: versionOf(body.version), ...secondsOf(body.seconds), ...textOf(body, "source"), ...textOf(body, "note") });
    return c.json({ changed });
  });

  app.post("/api/incidents/:id/retract", async (c) => {
    const body = await bodyOf(c);
    if (typeof body.reason !== "string") throw new StoreError(400, "reason is why the incident is retracted, which the Data page shows");
    await store.retract(c.req.param("id"), body.reason, opts.reviewer, { version: versionOf(body.version), ...secondsOf(body.seconds), ...textOf(body, "source") });
    return c.body(null, 204);
  });

  // The whole queue in the desk's order; the page shows one view of it at a time.
  app.get("/api/queue", async (c) => c.json(await store.list()));

  // DOE's reports (T5.4): candidates and linked pairs, and a reviewer's link or dismiss.
  app.get("/api/official/candidates", async (c) => c.json(await store.official("candidates")));
  app.get("/api/official/linked", async (c) => c.json(await store.official("linked")));
  app.post("/api/official/decide", async (c) => {
    const body = await bodyOf(c);
    if (typeof body.event !== "string" || !OE417_ID_PATTERN.test(body.event)) throw new StoreError(400, "event is a DOE report's id (oe417-YYYYMMDD-xxxxxx)");
    if (typeof body.id !== "string" || !ID_PATTERN.test(body.id)) throw new StoreError(400, "id is a published incident's id");
    if (body.decision !== "link" && body.decision !== "dismiss") throw new StoreError(400, "decision is link or dismiss");
    await store.decideOfficial(body.event, body.id, body.decision, opts.reviewer, secondsOf(body.seconds));
    return c.body(null, 204);
  });

  app.post("/api/queue/reject", async (c) => {
    const body = await bodyOf(c);
    const reason = reasonOf(body);
    if (!Array.isArray(body.items) || body.items.length === 0) throw new StoreError(400, "items lists the cards to reject: { qid, version, seconds }");
    const cards = body.items.map((card: unknown) => {
      const { qid, version, seconds } = (card ?? {}) as Record<string, unknown>;
      if (typeof qid !== "string") throw new StoreError(400, "each card needs its qid");
      if (seconds === undefined) throw new StoreError(400, "each card needs its seconds");
      return { qid, version: versionOf(version), ...secondsOf(seconds) };
    });
    await store.rejectMany(cards, reason, opts.reviewer);
    return c.body(null, 204);
  });

  app.get("/api/queue/:qid", async (c) => {
    const item = await store.get(c.req.param("qid"));
    return item ? c.json(item) : c.json({ error: "no such queue item" }, 404);
  });

  app.post("/api/queue/:qid/approve", async (c) => {
    const body = await bodyOf(c);
    const id = await store.approve(c.req.param("qid"), body.incident as IncidentInput, opts.reviewer, { version: versionOf(body.version), ...secondsOf(body.seconds) });
    return c.json({ id });
  });

  app.post("/api/queue/:qid/reject", async (c) => {
    const body = await bodyOf(c);
    await store.reject(c.req.param("qid"), reasonOf(body), opts.reviewer, { version: versionOf(body.version), ...secondsOf(body.seconds) });
    return c.body(null, 204);
  });

  app.post("/api/queue/:qid/merge", async (c) => {
    const body = await bodyOf(c);
    if (typeof body.into !== "string") throw new StoreError(400, "into is the id of the published incident to merge into");
    if (body.title !== undefined && typeof body.title !== "string") throw new StoreError(400, "title is the article's headline, typed from its copy");
    const id = await store.merge(c.req.param("qid"), body.into, opts.reviewer, { version: versionOf(body.version), ...secondsOf(body.seconds), ...(typeof body.title === "string" ? { title: body.title } : {}) });
    return c.json({ id });
  });

  app.all("/api/*", (c) => c.json({ error: "no such endpoint" }, 404));

  app.get("*", async (c) => {
    const file = opts.webDir ? await staticFile(opts.webDir, c.req.path) : undefined;
    if (!file) return c.text("The page isn't built: run npm run review", 404);
    return c.body(new Uint8Array(file.body), 200, { "Content-Type": file.type });
  });

  return app;
}

/**
 * The reviewer as the log and reviewed_by record them: a person's name. Empty won't do, and neither will "auto",
 * which is kept for records published without review (T5.2).
 */
export function reviewerName(raw: string): string {
  const name = raw.trim();
  if (!name) throw new Error('Set the name the review log records first: git config user.name "Your Name"');
  if (name.toLowerCase() === "auto") throw new Error('"auto" is kept for records published without review: set your own name with git config user.name "Your Name"');
  return name;
}

/** The reviewer: git config user.name, checked by reviewerName. */
/** The branch and commit a checkout is on; undefined where git can't say (not a clone, or no commit yet). */
export function checkoutOf(cwd: string): { branch: string; commit: string } | undefined {
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  try {
    const branch = git("rev-parse", "--abbrev-ref", "HEAD");
    const commit = git("rev-parse", "--short", "HEAD");
    return branch && commit ? { branch, commit } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What the desk prints when it starts. For the repo's own data it names the branch and commit, and warns off main:
 * decisions reach the site only from main, and an old checkout shows cards as they were (docs/runbook.md).
 */
export function startupLines(o: { url: string; reviewer: string; dataDir: string; checkout?: { branch: string; commit: string }; copy?: boolean }): string[] {
  const at = o.checkout ? `, ${o.checkout.branch} at ${o.checkout.commit}` : "";
  const lines = [`Review desk: ${o.url} (reviewing as ${o.reviewer}, data in ${o.dataDir}${at}). Ctrl+C stops it.`];
  if (o.copy) lines.push(`This desk reviews a copy of the data, in ${o.dataDir}: its decisions never reach the site. Stop it when you're done trying it, before you review for real.`);
  if (o.checkout && o.checkout.branch !== "main") {
    lines.push(`Warning: this checkout is on ${o.checkout.branch}, not main, and the site is built from main. Stop the desk (Ctrl+C), then git switch main and git pull --rebase -X no-renames, and start it again.`);
  }
  return lines;
}

/**
 * What holds a desk's port, when another program does: a desk (it answers /api/meta with the reasons list) names the
 * folder it reviews, or says nothing of it when it is older than that; anything else is undefined.
 */
export async function probeDesk(port: number, timeoutMs = 2_000): Promise<{ dataDir?: string; copy: boolean } | "busy" | undefined> {
  try {
    const res = await fetch(`http://${HOST}:${port}/api/meta`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return undefined;
    const meta = (await res.json()) as { reasons?: unknown; data?: { dir?: unknown; copy?: unknown } };
    if (!Array.isArray(meta.reasons)) return undefined;
    const dir = typeof meta.data?.dir === "string" ? meta.data.dir : undefined;
    return { ...(dir ? { dataDir: dir } : {}), copy: meta.data?.copy === true };
  } catch (error) {
    // No answer in time is not "not a desk": a desk can be busy (a long listing on an older desk took 30 s).
    const name = (error as Error).name;
    return name === "TimeoutError" || name === "AbortError" ? "busy" : undefined;
  }
}

/** Whether two folders are the same one on disk: real paths, and on Windows whatever their letters' case. */
export function sameFolder(a: string, b: string): boolean {
  const real = (p: string) => {
    try {
      return realpathSync.native(p);
    } catch {
      return resolve(p);
    }
  };
  const [x, y] = [real(a), real(b)];
  return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/**
 * What the desk says when its port is taken. A desk left running there (a trial on a copy, say) is the likely holder,
 * and its open tab would take the decisions meant for this one.
 */
export function busyPortLines(port: number, other: { dataDir?: string; copy: boolean } | "busy" | undefined): string[] {
  const beside = `npm run review -- --port ${port + 1} --data-dir <copy>`;
  if (other === "busy") {
    // Never a second desk on the repo's data here: if the holder is a desk on it, the two would overwrite each other's lines.
    return [
      `Port ${port} is taken, and what holds it didn't answer in time: it may be a review desk busy with a long listing.`,
      `Look for a desk's window and stop it (Ctrl+C), then start this one again; or run this one beside it on a copy: ${beside}.`,
    ];
  }
  if (!other) {
    return [`Port ${port} is taken by another program, not a review desk.`, `Stop it, or start the desk on another port: npm run review -- --port ${port + 1} --data-dir data (or a copy's folder).`];
  }
  const what = other.dataDir ? `another review desk, which reviews ${other.dataDir}${other.copy ? ", a copy of the data" : ""}.` : "another review desk, started before desks named their folder.";
  return [
    `Port ${port} is taken by ${what}`,
    `The page at http://${HOST}:${port}/ is that desk's, not this one's: decisions made there go to its folder. Stop it first (Ctrl+C in its window), then start this one again, or run a second desk beside it on a copy: ${beside}.`,
  ];
}

export function gitUserName(cwd: string): string {
  let name = "";
  try {
    name = execFileSync("git", ["config", "user.name"], { cwd, encoding: "utf8" });
  } catch {
    // not set
  }
  return reviewerName(name);
}

/**
 * The desk's options: the data folder, the repo's data/ or the one given by --data-dir <folder> (or
 * --data-dir=<folder>), from the folder the command was typed in: a copy, to try the desk without touching the real
 * queue; and --port <n> (4322 by default), to run a second desk, which needs a --data-dir of its own. Any other argument is refused, so a typo can't
 * quietly open the real data. Nor can a missing --: npm then keeps --data-dir <folder> for itself (it reaches the desk
 * only as the npm_config_data_dir variable, or leaves the bare folder as an argument).
 */
export function deskArgs(args: string[], root: string, cwd: string, env: Record<string, string | undefined> = {}): { dataDir: string; port: number } {
  if (env.npm_config_data_dir !== undefined) throw new Error("npm took --data-dir for itself: put -- before --data-dir (npm run review -- --data-dir <folder>)");
  let dir: string | undefined;
  let port = PORT;
  let portGiven = false;
  const valueOf = (arg: string, name: string, next: () => string | undefined) => {
    const value = arg === name ? next() : arg.slice(name.length + 1);
    if (value === undefined || value === "" || value.startsWith("-")) throw new Error(`${name} needs a ${name === "--port" ? "port" : "folder"}`);
    return value;
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === "--data-dir" || arg.startsWith("--data-dir=")) {
      dir = valueOf(arg, "--data-dir", () => args[++i]);
    } else if (arg === "--port" || arg.startsWith("--port=")) {
      const value = valueOf(arg, "--port", () => args[++i]);
      port = /^\d+$/.test(value) ? Number(value) : Number.NaN;
      portGiven = true;
      if (!(port >= 1024 && port <= 65535)) throw new Error("--port needs a port from 1024 to 65535");
    } else {
      throw new Error(`Unknown argument "${arg}". The desk takes --data-dir <folder> and --port <n>, after a --: npm run review -- --data-dir <folder>`);
    }
  }
  // Two desks on one folder would overwrite each other's lines: each makes its own writes one at a time, not the other's.
  if (portGiven && dir === undefined) {
    throw new Error(`a second desk runs on a copy: add --data-dir <folder> (npm run review -- --port ${port} --data-dir <copy>). Name the repo's own data (--data-dir data) only when no other desk uses it`);
  }
  return { dataDir: dir === undefined ? join(root, "data") : resolve(cwd, dir), port };
}

/** The data folder deskArgs names. */
export const dataDirOf = (args: string[], root: string, cwd: string, env: Record<string, string | undefined> = {}): string => deskArgs(args, root, cwd, env).dataDir;

if (isMainModule(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  try {
    const reviewer = gitUserName(root);
    // npm runs scripts from the repo's root; INIT_CWD is where the command was typed.
    const { dataDir, port } = deskArgs(process.argv.slice(2), root, process.env.INIT_CWD ?? process.cwd(), process.env);
    // By the real folder, not the path's spelling: on Windows c:\ and C:\ are one folder, and so is a junction to it.
    const copy = !sameFolder(dataDir, join(root, "data"));
    // On a copy, the store's messages name the copy's files, never the repo's data/.
    const store = makeStore(dataDir, undefined, { copy });
    store.prepare();
    // L's leads (T5.6): the copy is opened from this machine, and the stub placed with this machine's GeoNames.
    const ref = loadReference(join(dataDir, "reference"));
    let gazetteer: ReturnType<typeof loadGazetteer> | undefined;
    const leads = {
      release: sessionRelease((skip) =>
        releaseArchived(
          { dataDir, now: new Date(), skip },
          {
            config: loadLeadsConfig(join(root, "config/leads.json")),
            ref,
            http: leadHttp(userAgent(loadIntakeConfig().siteUrl)),
            gazetteer: () => (gazetteer ??= loadGazetteer(join(root, "data/reference/geonames"), ref.regions)),
            overrides: loadOverrides(join(root, "data/overrides/geocode.csv")),
          },
        ),
      ),
      openWork: () => openWork(dataDir),
    };
    // OO_DESK_MAP_STYLE: another style URL, or "offline" (the browser tests).
    const app = makeApp(store, { reviewer, webDir: join(root, "packages/review/dist"), port, mapStyle: process.env.OO_DESK_MAP_STYLE || DEFAULT_MAP_STYLE, data: { dir: dataDir, copy }, leads });
    // The branch only for the repo's own data: a copy given with --data-dir is no checkout's.
    const checkout = copy ? undefined : checkoutOf(root);
    const server = serve({ fetch: app.fetch, hostname: HOST, port }, (info) => {
      for (const line of startupLines({ url: `http://${HOST}:${info.port}/`, reviewer, dataDir, copy, ...(checkout ? { checkout } : {}) })) console.log(line);
    });
    server.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EADDRINUSE") {
        console.error(error.message);
        process.exit(1);
      }
      void probeDesk(port).then((other) => {
        for (const line of busyPortLines(port, other)) console.error(line);
        process.exit(1);
      });
    });
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
