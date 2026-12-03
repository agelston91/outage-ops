import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { QueueItem } from "@oo/schema";
import { stableJson } from "@oo/pipeline/json";
import { qidFor } from "@oo/pipeline/intake/queue";
import { dataDirOf, makeApp, reviewerName } from "../server/index.ts";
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
