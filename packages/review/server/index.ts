// npm run review: the review desk at http://127.0.0.1:4322/ (docs/PLAN.md, Phase 4). It listens on this machine only
// and answers only this machine's own pages: the queue holds evidence quotes, and its writes publish incidents.
import { execFileSync } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { Context } from "hono";
import { REJECT_REASONS } from "@oo/schema";
import type { IncidentInput, RejectReason } from "@oo/schema";
import { isMainModule } from "@oo/pipeline/main";
import { StoreError, makeStore } from "./store.ts";
import type { Store } from "./store.ts";

export const HOST = "127.0.0.1";
export const PORT = 4322;
/** The most time one card can log. */
export const MAX_SECONDS = 600;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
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

export type AppOptions = { reviewer: string; webDir?: string; port?: number };

export function makeApp(store: Store, opts: AppOptions): Hono {
  const port = opts.port ?? PORT;
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const origins = new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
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
    c.header("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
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

  app.get("/api/meta", (c) => c.json({ reviewer: opts.reviewer, reasons: REJECT_REASONS }));

  // The whole queue in the desk's order; the page shows one view of it at a time.
  app.get("/api/queue", async (c) => c.json(await store.list()));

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
 * The data folder: the repo's data/, or the one given by --data-dir <folder> (or --data-dir=<folder>), from the
 * folder the command was typed in: a copy, to try the desk without touching the real queue. Any other argument is
 * refused, so a typo can't quietly open the real data. Nor can a missing --: npm then keeps --data-dir <folder> for
 * itself (it reaches the desk only as the npm_config_data_dir variable, or leaves the bare folder as an argument).
 */
export function dataDirOf(args: string[], root: string, cwd: string, env: Record<string, string | undefined> = {}): string {
  if (env.npm_config_data_dir !== undefined) throw new Error("npm took --data-dir for itself: put -- before --data-dir (npm run review -- --data-dir <folder>)");
  let dir: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] as string;
    if (arg === "--data-dir") {
      dir = args[++i];
      if (dir === undefined || dir.startsWith("-")) throw new Error("--data-dir needs a folder");
    } else if (arg.startsWith("--data-dir=")) {
      dir = arg.slice("--data-dir=".length);
      if (!dir) throw new Error("--data-dir needs a folder");
    } else {
      throw new Error(`Unknown argument "${arg}". The desk takes only --data-dir <folder>, after a --: npm run review -- --data-dir <folder>`);
    }
  }
  return dir === undefined ? join(root, "data") : resolve(cwd, dir);
}

if (isMainModule(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  try {
    const reviewer = gitUserName(root);
    // npm runs scripts from the repo's root; INIT_CWD is where the command was typed.
    const dataDir = dataDirOf(process.argv.slice(2), root, process.env.INIT_CWD ?? process.cwd(), process.env);
    const store = makeStore(dataDir);
    store.prepare();
    const app = makeApp(store, { reviewer, webDir: join(root, "packages/review/dist") });
    serve({ fetch: app.fetch, hostname: HOST, port: PORT }, (info) => {
      console.log(`Review desk: http://${HOST}:${info.port}/ (reviewing as ${reviewer}, data in ${dataDir}). Ctrl+C stops it.`);
    });
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
