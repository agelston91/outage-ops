import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { QueueItem } from "@oo/schema";
import { stableJson } from "@oo/pipeline/json";
import { qidFor } from "@oo/pipeline/intake/queue";
import { busyPortLines, checkoutOf, dataDirOf, deskArgs, makeApp, probeDesk, reviewerName, sameFolder, startupLines } from "../server/index.ts";
import { makeStore, versionOf } from "../server/store.ts";
import { draftIncident } from "../shared/input.ts";

const refDir = fileURLToPath(new URL("../../../data/reference/", import.meta.url));
const item = (n: number): QueueItem => {
  const canonical = `https://news${n}.example/story-${n}`;
  return {
    qid: qidFor(canonical),
    created: "2026-12-02T06:23:00Z",
    articles: [{ url: canonical, canonical, title: `Squirrel knocks out power in Omaha (${n})`, publisher: `news${n}.example`, via: "gdelt" }],
    extraction: {
      is_power_outage: true,
      cause: "animal",
      agent: "squirrel",
      date: "2026-12-01",
      date_basis: "text",
      place: { city: "Omaha", region: "NE", country: "US" },
      targets: [],
      fire: false,
      confidence: 0.9,
      evidence: [],
    },
    geocode: { confidence: "high", geo: { lat: 41.25626, lon: -95.94043, precision: "city", source: "geonames", geonames_id: 5074472 }, candidates: [] },
    possible_duplicates: [],
    flags: [],
  };
};
function app(...items: QueueItem[]) {
  const dir = mkdtempSync(join(tmpdir(), "oo-desk-http-"));
  mkdirSync(join(dir, "reference"));
  for (const name of ["agents", "targets", "countries", "regions"]) writeFileSync(join(dir, "reference", `${name}.json`), readFileSync(join(refDir, `${name}.json`)));
  mkdirSync(join(dir, "queue"));
  for (const q of items) writeFileSync(join(dir, "queue", `${q.qid}.json`), stableJson(q));
  const web = mkdtempSync(join(tmpdir(), "oo-desk-web-"));
  writeFileSync(join(web, "index.html"), "<!doctype html><title>Review desk</title>");
  return { dir, app: makeApp(makeStore(dir), { reviewer: "Ann", webDir: web, port: 4322 }) };
}
const local = { Host: "127.0.0.1:4322" };
/** The version the queue lists a card with: the hash of its file. */
const v = (q: QueueItem) => versionOf(stableJson(q));
const post = (body: unknown, headers: Record<string, string> = {}) => ({
  method: "POST",
  headers: { ...local, "Content-Type": "application/json", ...headers },
  body: JSON.stringify(body),
});

test("the queue comes back as JSON with each card's version, one item by its qid, and an unknown qid is 404", async () => {
  const [a, b] = [item(1), item(2)];
  const { app: desk } = app(a, b);
  const list = await desk.request("/api/queue", { headers: local });
  assert.equal(list.status, 200);
  const entries = (await list.json()) as (QueueItem & { version: string })[];
  assert.deepEqual(entries.map((q) => q.qid).sort(), [a.qid, b.qid].sort());
  assert.equal(entries.find((q) => q.qid === a.qid)?.version, v(a));
  const one = await desk.request(`/api/queue/${a.qid}`, { headers: local });
  assert.equal(((await one.json()) as QueueItem).qid, a.qid);
  assert.equal((await desk.request("/api/queue/q-0000000000", { headers: local })).status, 404);
  const page = await desk.request("/", { headers: local });
  assert.match(await page.text(), /Review desk/);
});

test("approve answers { id }, 400 with the errors for an invalid incident, and 409 the second time", async () => {
  const q = item(3);
  const { dir, app: desk } = app(q);
  const bad = await desk.request(`/api/queue/${q.qid}/approve`, post({ incident: { ...draftIncident(q), cause: "squirrel" }, seconds: 4, version: v(q) }));
  assert.equal(bad.status, 400);
  assert.match(JSON.stringify(await bad.json()), /cause/);
  // Every decision names the version of the card it was made on.
  assert.equal((await desk.request(`/api/queue/${q.qid}/approve`, post({ incident: draftIncident(q), seconds: 4 }))).status, 400);
  assert.equal((await desk.request(`/api/queue/${q.qid}/approve`, post({ incident: draftIncident(q), seconds: 4, version: "0123456789abcdef" }))).status, 409);
  const ok = await desk.request(`/api/queue/${q.qid}/approve`, post({ incident: draftIncident(q), seconds: 4, version: v(q) }));
  assert.equal(ok.status, 200);
  const { id } = (await ok.json()) as { id: string };
  assert.ok(existsSync(join(dir, "incidents", "2026", "12", `${id}.json`)));
  assert.equal((await desk.request(`/api/queue/${q.qid}/approve`, post({ incident: draftIncident(q), seconds: 1, version: v(q) }))).status, 409);
});

test("reject answers 204, one card or many, and 400 for a reason not on the list", async () => {
  const [a, b, c] = [item(4), item(5), item(6)];
  const { app: desk } = app(a, b, c);
  assert.equal((await desk.request(`/api/queue/${a.qid}/reject`, post({ reason: "nope", seconds: 1, version: v(a) }))).status, 400);
  assert.equal((await desk.request(`/api/queue/${a.qid}/reject`, post({ reason: "not_outage", seconds: 1, version: v(a) }))).status, 204);
  assert.equal((await desk.request("/api/queue/reject", post({ items: [{ qid: b.qid, version: v(b) }], reason: "duplicate" }))).status, 400, "every card's seconds");
  assert.equal((await desk.request("/api/queue/reject", post({ items: [{ qid: b.qid, version: v(b), seconds: 2 }, { qid: c.qid, version: v(c), seconds: 3 }], reason: "duplicate" }))).status, 204);
  assert.deepEqual(await (await desk.request("/api/queue", { headers: local })).json(), []);
});

test("a write needs JSON, a local Host and no other site's Origin, so no web page can drive the desk", async () => {
  const q = item(7);
  const { app: desk } = app(q);
  const body = { reason: "other", seconds: 1, version: v(q) };
  const form = await desk.request(`/api/queue/${q.qid}/reject`, { method: "POST", headers: { ...local, "Content-Type": "text/plain" }, body: JSON.stringify(body) });
  assert.equal(form.status, 415);
  const rebound = await desk.request(`/api/queue/${q.qid}/reject`, post(body, { Host: "evil.example:4322" }));
  assert.equal(rebound.status, 403);
  const crossSite = await desk.request(`/api/queue/${q.qid}/reject`, post(body, { Origin: "https://evil.example" }));
  assert.equal(crossSite.status, 403);
  assert.equal((await desk.request("/api/queue", { headers: { Host: "evil.example:4322" } })).status, 403, "reads too: the queue holds evidence quotes");
  const same = await desk.request(`/api/queue/${q.qid}/reject`, post(body, { Origin: "http://127.0.0.1:4322" }));
  assert.equal(same.status, 204);
});

test("--data-dir points the desk at another data folder, from where the command was typed; nothing else is taken", () => {
  const root = resolve("/repo");
  assert.equal(dataDirOf([], root, resolve("/elsewhere")), join(root, "data"));
  assert.equal(dataDirOf(["--data-dir", "copy"], root, resolve("/work")), resolve("/work/copy"));
  assert.equal(dataDirOf(["--data-dir=copy"], root, resolve("/work")), resolve("/work/copy"));
  assert.equal(dataDirOf(["--data-dir", resolve("/abs/data")], root, resolve("/work")), resolve("/abs/data"));
  assert.throws(() => dataDirOf(["--data-dir"], root, root), /needs a folder/);
  assert.throws(() => dataDirOf(["--data-dir", "--port"], root, root), /needs a folder/);
  assert.throws(() => dataDirOf(["--data-dir="], root, root), /needs a folder/);
  // A typo, or npm eating --data-dir when the -- is left out, must not open the real data.
  assert.throws(() => dataDirOf(["--datadir", "copy"], root, root), /Unknown argument "--datadir"/);
  assert.throws(() => dataDirOf(["copy"], root, root), /Unknown argument "copy"/);
  // npm keeps --data-dir=<folder> for itself when the -- is left out, and passes the desk nothing.
  assert.throws(() => dataDirOf([], root, root, { npm_config_data_dir: "copy" }), /put -- before --data-dir/);
});

test("seconds must be a number of seconds; a body that isn't JSON is 400, a broken queue file 500 naming it", async () => {
  const q = item(8);
  const { dir, app: desk } = app(q);
  for (const seconds of [-1, "3", 1e308]) {
    assert.equal((await desk.request(`/api/queue/${q.qid}/reject`, post({ reason: "other", seconds, version: v(q) }))).status, 400, String(seconds));
  }
  const notJson = await desk.request(`/api/queue/${q.qid}/reject`, { method: "POST", headers: { ...local, "Content-Type": "application/json" }, body: "{ nope" });
  assert.equal(notJson.status, 400);
  assert.match(((await notJson.json()) as { error: string }).error, /isn't valid JSON/);
  writeFileSync(join(dir, "queue", "q-0123456789.json"), "{ broken");
  const broken = await desk.request("/api/queue", { headers: local });
  assert.equal(broken.status, 500);
  assert.match(((await broken.json()) as { error: string }).error, /queue\/q-0123456789\.json/);
});

test("time on a card is capped at 10 minutes, so a card left open over lunch doesn't skew the log", async () => {
  const q = item(9);
  const { dir, app: desk } = app(q);
  assert.equal((await desk.request(`/api/queue/${q.qid}/reject`, post({ reason: "other", seconds: 3600, version: v(q) }))).status, 204);
  // The server logs under this month, whichever it is: read the one log it wrote.
  const [log, ...more] = readdirSync(join(dir, "reviews"));
  assert.deepEqual(more, []);
  const line = JSON.parse(readFileSync(join(dir, "reviews", log ?? ""), "utf8").trim().split("\n").at(-1) ?? "{}");
  assert.equal(line.seconds, 600);
});

test("the reviewer is a person: an empty name or auto, kept for records published without review, stops the desk", () => {
  assert.equal(reviewerName("  Ann Reviewer \n"), "Ann Reviewer");
  assert.throws(() => reviewerName(""), /git config user.name/);
  assert.throws(() => reviewerName("auto"), /auto/);
  assert.throws(() => reviewerName(" Auto "), /auto/);
});

/** A published squirrel outage in Omaha, for the near and merge routes. */
function withIncident(dir: string, id: string, over: Record<string, unknown> = {}) {
  const incident = {
    id,
    status: "published",
    date: "2026-12-01",
    date_precision: "day",
    title: "Squirrel outage in Omaha",
    cause: "animal",
    agent: "squirrel",
    place: { city: "Omaha", region: "NE", country: "US" },
    geo: { lat: 41.25626, lon: -95.94043, precision: "city", source: "geonames" },
    targets: [],
    fire: false,
    sources: [{ url: "https://old.example/omaha", title: "Squirrel outage in Omaha" }],
    origin: "intake",
    added: "2026-12-02T10:00:00Z",
    updated: "2026-12-02T10:00:00Z",
    ...over,
  };
  mkdirSync(join(dir, "incidents", "2026", "12"), { recursive: true });
  writeFileSync(join(dir, "incidents", "2026", "12", `${id}.json`), stableJson(incident));
}

test("the form's lists come from the reference data: causes, agents with their cause, targets, countries and the region codes of every country regions.json lists", async () => {
  const { app: desk } = app();
  const ref = (await (await desk.request("/api/reference", { headers: local })).json()) as {
    causes: string[];
    agents: Record<string, { label: string; cause: string }>;
    targets: Record<string, string>;
    countries: Record<string, string>;
    regions: Record<string, string[]>;
  };
  assert.ok(ref.causes.includes("animal"));
  assert.deepEqual(ref.agents.squirrel, { label: "Squirrel", cause: "animal" });
  assert.equal(ref.targets.school, "School");
  assert.equal(ref.countries.US, "United States");
  assert.deepEqual([ref.countries.VI, ref.countries.AS, ref.countries.MP], ["U.S. Virgin Islands", "American Samoa", "Northern Mariana Islands"], "US territories that aren't US regions, as PR and GU");
  assert.ok(ref.regions.US?.includes("NE"));
  assert.equal(ref.regions.US?.includes("PR"), false);
});

test("near answers the published incidents around a point and date, and 400 for a bad question", async () => {
  const { dir, app: desk } = app();
  withIncident(dir, "20261201-aaaaaa");
  const near = (await (await desk.request("/api/incidents/near?lat=41.26&lon=-95.94&date=2026-12-02", { headers: local })).json()) as { id: string; km: number }[];
  assert.deepEqual(
    near.map((n) => n.id),
    ["20261201-aaaaaa"],
  );
  for (const bad of ["lat=x&lon=-95.94&date=2026-12-02", "lat=41&lon=-95.94&date=2 Dec", "lat=41&lon=-95.94&date=2026-12-02&cause=squirrel", "lat=95&lon=0&date=2026-12-02"]) {
    assert.equal((await desk.request(`/api/incidents/near?${bad}`, { headers: local })).status, 400, bad);
  }
});

test("published incidents are searched, read, corrected (PUT) and retracted through the API (T4.4)", async () => {
  const { dir, app: desk } = app();
  withIncident(dir, "20261201-cccccc");
  const hits = (await (await desk.request("/api/incidents/search?q=squirrel%20omaha", { headers: local })).json()) as { id: string; place: string }[];
  assert.deepEqual(hits, [{ id: "20261201-cccccc", date: "2026-12-01", title: "Squirrel outage in Omaha", place: "Omaha, NE, US", cause: "animal" }]);
  const one = await desk.request("/api/incidents/20261201-cccccc", { headers: local });
  const { incident, version } = (await one.json()) as { incident: Record<string, unknown>; version: string };
  assert.equal(incident.title, "Squirrel outage in Omaha");
  assert.match(version, /^[0-9a-f]{16}$/);
  assert.equal((await desk.request("/api/incidents/20261201-ffffff", { headers: local })).status, 404);

  const { id: _id, status: _s, origin: _o, added: _a, updated: _u, ...input } = incident;
  const put = (body: unknown) => ({ ...post(body), method: "PUT" });
  assert.equal((await desk.request("/api/incidents/20261201-cccccc", put({ input: { ...input, customers: 900 }, seconds: 5 }))).status, 400, "no version");
  const fixed = await desk.request("/api/incidents/20261201-cccccc", put({ input: { ...input, customers: 900 }, seconds: 5, version }));
  assert.equal(fixed.status, 200);
  assert.deepEqual(await fixed.json(), { changed: ["customers"] });
  assert.equal((await desk.request("/api/incidents/20261201-cccccc", put({ input: { ...input, customers: 950 }, seconds: 5, version }))).status, 409, "the file changed since it was opened");
  const now = ((await (await desk.request("/api/incidents/20261201-cccccc", { headers: local })).json()) as { version: string }).version;
  assert.equal((await desk.request("/api/incidents/20261201-cccccc", put({ input: { ...input, customers: 900 }, seconds: 5, version: now }))).status, 400, "nothing to correct");
  assert.equal((await desk.request("/api/incidents/20261201-cccccc", put({ seconds: 5, version: now }))).status, 400, "no input");

  assert.equal((await desk.request("/api/incidents/20261201-cccccc/retract", post({ seconds: 2, version: now }))).status, 400, "no reason");
  assert.equal((await desk.request("/api/incidents/20261201-cccccc/retract", post({ reason: "Not an outage report.", seconds: 2, version: now }))).status, 204);
  const after = ((await (await desk.request("/api/incidents/20261201-cccccc", { headers: local })).json()) as { version: string }).version;
  assert.equal((await desk.request("/api/incidents/20261201-cccccc/retract", post({ reason: "Again.", seconds: 2, version: after }))).status, 409);
  assert.equal((await desk.request("/api/incidents/20261201-ffffff/retract", post({ reason: "x", version: after }))).status, 404);
  const lines = readFileSync(join(dir, "reviews", `${new Date().toISOString().slice(0, 7)}.jsonl`), "utf8").trim().split("\n");
  assert.deepEqual(
    lines.map((l) => (JSON.parse(l) as { decision: string }).decision),
    ["correct", "retract"],
  );
});

test("merge answers { id }, needs the card's version, and refuses an archive row with a pointer to the overrides", async () => {
  const q = item(10);
  const { dir, app: desk } = app(q);
  withIncident(dir, "20261201-bbbbbb");
  withIncident(dir, "cs1-0042", { origin: "cs1", cs1_row: 43 });
  assert.equal((await desk.request(`/api/queue/${q.qid}/merge`, post({ into: "20261201-bbbbbb", seconds: 3 }))).status, 400, "no version");
  const cs1 = await desk.request(`/api/queue/${q.qid}/merge`, post({ into: "cs1-0042", seconds: 3, version: v(q) }));
  assert.equal(cs1.status, 409);
  assert.match(((await cs1.json()) as { error: string }).error, /data\/overrides/);
  const ok = await desk.request(`/api/queue/${q.qid}/merge`, post({ into: "20261201-bbbbbb", seconds: 3, version: v(q) }));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { id: "20261201-bbbbbb" });
  assert.equal(existsSync(join(dir, "queue", `${q.qid}.json`)), false);
});

test("--port runs the desk on another port, and the page may load the map's style from its own host only", async () => {
  const root = resolve("/repo");
  assert.deepEqual(deskArgs(["--data-dir", "copy", "--port", "4399"], root, resolve("/work")), { dataDir: resolve("/work/copy"), port: 4399 });
  assert.deepEqual(deskArgs([], root, root), { dataDir: join(root, "data"), port: 4322 });
  assert.throws(() => deskArgs(["--port", "80"], root, root), /port/);
  assert.throws(() => deskArgs(["--port"], root, root), /port/);
  // A second desk on the same data folder would race the first one's writes: it runs on a copy.
  assert.throws(() => deskArgs(["--port", "4399"], root, root), /second desk runs on a copy: add --data-dir/);
  assert.deepEqual(deskArgs(["--port", "4399", "--data-dir", "data"], root, root), { dataDir: join(root, "data"), port: 4399 }, "said outright, the repo's own data is allowed");
  const { app: desk } = app();
  const csp = (await desk.request("/api/meta", { headers: local })).headers.get("content-security-policy") ?? "";
  assert.match(csp, /connect-src 'self' https:\/\/tiles\.openfreemap\.org/);
  assert.match(csp, /worker-src 'self';/, "MapLibre's worker is the build's own file: no blob: workers");
  const offline = makeApp(makeStore(mkdtempSync(join(tmpdir(), "oo-desk-offline-")), refDir), { reviewer: "Ann", port: 4322, mapStyle: "offline" });
  assert.doesNotMatch((await offline.request("/api/meta", { headers: local })).headers.get("content-security-policy") ?? "", /openfreemap/);
  assert.equal(((await (await offline.request("/api/meta", { headers: local })).json()) as { mapStyle: string }).mapStyle, "offline");
});

test("the page's files are served with their types, MapLibre's module worker included", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oo-desk-web-"));
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "index.html"), "<!doctype html><title>Review desk</title>");
  writeFileSync(join(dir, "assets", "maplibre-gl-worker-x.mjs"), "export {};");
  const desk = makeApp(makeStore(mkdtempSync(join(tmpdir(), "oo-desk-types-")), refDir), { reviewer: "Ann", webDir: dir, port: 4322 });
  const worker = await desk.request("/assets/maplibre-gl-worker-x.mjs", { headers: local });
  assert.equal(worker.headers.get("content-type"), "text/javascript; charset=utf-8");
  assert.equal((await desk.request("/", { headers: local })).headers.get("content-type"), "text/html; charset=utf-8");
});

test("the desk's first line names the branch and commit of the repo's data, and warns when that isn't main", () => {
  const base = { url: "http://127.0.0.1:4322/", reviewer: "Ann", dataDir: "C:/repo/data" };
  assert.deepEqual(startupLines({ ...base, checkout: { branch: "main", commit: "abc1234" } }), ["Review desk: http://127.0.0.1:4322/ (reviewing as Ann, data in C:/repo/data, main at abc1234). Ctrl+C stops it."]);
  const off = startupLines({ ...base, checkout: { branch: "phase-4/desk", commit: "abc1234" } });
  assert.equal(off.length, 2);
  assert.match(off[1] ?? "", /^Warning: this checkout is on phase-4\/desk, not main.*git switch main.*git pull --rebase -X no-renames/);
  assert.deepEqual(startupLines(base), ["Review desk: http://127.0.0.1:4322/ (reviewing as Ann, data in C:/repo/data). Ctrl+C stops it."], "a copy of the data names no branch");
  assert.match(checkoutOf(fileURLToPath(new URL("../../../", import.meta.url)))?.commit ?? "", /^[0-9a-f]{7,}$/, "this repo's own checkout");
  assert.equal(checkoutOf(tmpdir()), undefined, "not a clone");
});

test("a taken port is named: the desk asks what holds it, and a desk there names the folder it reviews", async () => {
  const { createServer } = await import("node:http");
  const listen = (answer: (path: string) => { status: number; body: string }) =>
    new Promise<{ port: number; close: () => void }>((done) => {
      const s = createServer((req, res) => {
        const a = answer(req.url ?? "");
        res.writeHead(a.status, { "content-type": "application/json" });
        res.end(a.body);
      });
      s.listen(0, "127.0.0.1", () => done({ port: (s.address() as { port: number }).port, close: () => s.close() }));
    });
  const trial = await listen((path) => (path === "/api/meta" ? { status: 200, body: JSON.stringify({ reviewer: "Ann", reasons: ["not_outage"], mapStyle: "offline", data: { dir: "C:/trial", copy: true } }) } : { status: 404, body: "{}" }));
  const older = await listen(() => ({ status: 200, body: JSON.stringify({ reviewer: "Ann", reasons: ["not_outage"] }) }));
  const other = await listen(() => ({ status: 404, body: "not a desk" }));
  try {
    assert.deepEqual(await probeDesk(trial.port), { dataDir: "C:/trial", copy: true });
    assert.deepEqual(await probeDesk(older.port), { copy: false }, "a desk from before the meta named its folder");
    assert.equal(await probeDesk(other.port), undefined);
  } finally {
    trial.close();
    older.close();
    other.close();
  }
  const desk = busyPortLines(4322, { dataDir: "C:/trial", copy: true }).join("\n");
  assert.match(desk, /^Port 4322 is taken by another review desk, which reviews C:\/trial, a copy of the data\./);
  assert.match(desk, /The page at http:\/\/127\.0\.0\.1:4322\/ is that desk's, not this one's/);
  assert.match(desk, /npm run review -- --port 4323 --data-dir <copy>/);
  assert.match(busyPortLines(4322, { copy: false }).join("\n"), /another review desk, started before desks named their folder/);
  assert.match(busyPortLines(4322, undefined).join("\n"), /^Port 4322 is taken by another program, not a review desk\./);
});

test("the meta names the data folder and whether it is a copy, and a copy's desk says so as it starts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oo-desk-copy-"));
  const desk = makeApp(makeStore(dir, refDir), { reviewer: "Ann", port: 4322, mapStyle: "offline", data: { dir, copy: true } });
  const meta = (await (await desk.request("/api/meta", { headers: local })).json()) as { data?: { dir: string; copy: boolean } };
  assert.deepEqual(meta.data, { dir, copy: true });
  const lines = startupLines({ url: "http://127.0.0.1:4322/", reviewer: "Ann", dataDir: "C:/trial", copy: true });
  assert.equal(lines.length, 2);
  assert.match(lines[1] ?? "", /^This desk reviews a copy of the data, in C:\/trial: its decisions never reach the site\./);
});

test("a tab opened on another desk, since stopped, is refused: the desk's id comes with the meta and goes with every call", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oo-desk-id-"));
  const desk = makeApp(makeStore(dir, refDir), { reviewer: "Ann", port: 4322, mapStyle: "offline" });
  const meta = (await (await desk.request("/api/meta", { headers: local })).json()) as { desk?: string };
  assert.match(meta.desk ?? "", /^[0-9a-f-]{36}$/);
  assert.equal((await desk.request("/api/queue", { headers: { ...local, "X-Desk": meta.desk ?? "" } })).status, 200);
  assert.equal((await desk.request("/api/queue", { headers: local })).status, 200, "a call without the id (a test, a tool) is let through");
  const stale = await desk.request("/api/queue", { headers: { ...local, "X-Desk": "a-desk-that-has-stopped" } });
  assert.equal(stale.status, 409);
  const body = (await stale.json()) as { error: string; stale?: boolean };
  assert.equal(body.stale, true);
  assert.match(body.error, /^This tab was opened on a desk that has since stopped, and another desk holds its port now: reload the page/);
});

test("a desk that holds the port but doesn't answer in time is named as perhaps a busy desk, never as 'not a desk'", async () => {
  const { createServer } = await import("node:http");
  const slow = await new Promise<{ port: number; close: () => void }>((done) => {
    const s = createServer((_req, res) => setTimeout(() => res.end("{}"), 1_000));
    s.listen(0, "127.0.0.1", () => done({ port: (s.address() as { port: number }).port, close: () => s.close() }));
  });
  try {
    assert.equal(await probeDesk(slow.port, 200), "busy");
  } finally {
    slow.close();
  }
  const lines = busyPortLines(4322, "busy").join("\n");
  assert.match(lines, /^Port 4322 is taken, and what holds it didn't answer in time: it may be a review desk busy with a long listing\./);
  assert.doesNotMatch(lines, /--data-dir data/, "a second desk on the same data would overwrite the first one's lines");
});

test("the repo's own data is told from a copy by its real folder, not by how its path is spelled", () => {
  const dir = mkdtempSync(join(tmpdir(), "oo-same-"));
  assert.equal(sameFolder(dir, dir), true);
  assert.equal(sameFolder(dir, join(dir, ".")), true);
  assert.equal(sameFolder(dir, dir.toUpperCase()), process.platform === "win32", "Windows paths are not case-sensitive");
  assert.equal(sameFolder(dir, join(dir, "other")), false);
});

test("L: POST /api/leads/release answers the released card with its version, or 409 saying why it was held; the meta has openWork", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oo-desk-leads-"));
  mkdirSync(join(dir, "reference"));
  for (const name of ["agents", "targets", "countries", "regions"]) writeFileSync(join(dir, "reference", `${name}.json`), readFileSync(join(refDir, `${name}.json`)));
  const q = { ...item(7), flags: ["lead:eaton", "lead_archive_only", "lead_unread", "title_from_link"] };
  let held: string | undefined;
  const leads = {
    release: async () => {
      if (held) return { held };
      mkdirSync(join(dir, "leads", "local"), { recursive: true });
      writeFileSync(join(dir, "leads", "local", `${q.qid}.json`), stableJson(q));
      return q;
    },
    openWork: async () => ({ total: 3, lists: { queue: 2, leads: 1 } }),
  };
  const desk = makeApp(makeStore(dir), { reviewer: "Ann", port: 4322, leads });
  const ok = await desk.request("/api/leads/release", post({}));
  assert.equal(ok.status, 200);
  const card = (await ok.json()) as QueueItem & { version: string };
  assert.equal(card.qid, q.qid);
  assert.equal(card.version, v(q));
  held = "today's 5 leads are in: try tomorrow";
  const no = await desk.request("/api/leads/release", post({}));
  assert.equal(no.status, 409);
  assert.deepEqual(await no.json(), { error: held, issues: [] });
  assert.equal(((await (await desk.request("/api/meta", { headers: local })).json()) as { openWork?: number }).openWork, 3);
  const plain = app().app;
  assert.equal((await plain.request("/api/leads/release", post({}))).status, 409, "a desk without leads set up");
});
