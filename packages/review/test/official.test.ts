// T5.4 at the desk: DOE candidates, link and dismiss lines in the review log, and the open work.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ReviewLineSchema } from "@oo/schema";
import type { Oe417Event } from "@oo/schema";
import { openWork } from "@oo/pipeline/workload";
import { makeApp } from "../server/index.ts";
import { StoreError, makeStore } from "../server/store.ts";

const refDir = fileURLToPath(new URL("../../../data/reference/", import.meta.url));
const valid = JSON.parse(readFileSync(new URL("../../schema/test/fixtures/incident-valid.json", import.meta.url), "utf8"));
const EVENT = "oe417-20190116-aaaaaa";
const event: Oe417Event = {
  id: EVENT,
  year: 2019,
  began: "2019-01-16",
  began_time: "08:50",
  area: "Maine: Penobscot County;",
  states: ["ME"],
  event_type: "Transmission Interruption",
  cause: "equipment",
  outage: true,
  demand_mw: null,
  customers: 1400,
};

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "oo-desk-doe-"));
  mkdirSync(join(dir, "reference"));
  for (const name of ["agents", "targets", "countries", "regions", "oe417-types", "oe417-areas", "us-anchors"]) writeFileSync(join(dir, "reference", `${name}.json`), readFileSync(join(refDir, `${name}.json`)));
  mkdirSync(join(dir, "queue"));
  mkdirSync(join(dir, "incidents/2019/01"), { recursive: true });
  writeFileSync(join(dir, "incidents/2019/01/cs1-0018.json"), `${JSON.stringify(valid, null, 2)}\n`);
  mkdirSync(join(dir, "official/oe417"), { recursive: true });
  writeFileSync(join(dir, "official/oe417/2019.json"), `${JSON.stringify({ year: 2019, source: { file: "2019_Annual_Summary.xls", sha256: "a".repeat(64) }, events: [event] }, null, 2)}\n`);
  return dir;
}
const logLines = (dir: string) =>
  readFileSync(join(dir, "reviews/2026-12.jsonl"), "utf8")
    .trimEnd()
    .split("\n")
    .map((l) => ReviewLineSchema.parse(JSON.parse(l)));

test("a decision appends a review line with the reviewer, event, id and seconds; the same again is a 409; N on a linked pair unlinks it", async () => {
  const dir = folder();
  const store = makeStore(dir);
  const candidates = await store.official("candidates");
  assert.deepEqual(candidates.map((c) => [c.event.id, c.incident.id, c.days]), [[EVENT, "cs1-0018", 0]]);
  assert.equal(candidates[0]?.incident.title, "Squirrel cuts power to 1,400 in downtown Bangor");
  assert.equal(candidates[0]?.incident.url, valid.sources[0].url);
  assert.deepEqual(await openWork(dir), { total: 1, lists: { queue: 0, leads: 0, official: 1 } });

  await store.decideOfficial(EVENT, "cs1-0018", "link", "Ann", { seconds: 4.2, now: new Date("2026-12-04T10:00:00Z") });
  assert.deepEqual(logLines(dir), [{ at: "2026-12-04T10:00:00Z", reviewer: "Ann", decision: "link", event: EVENT, id: "cs1-0018", seconds: 4.2 }]);
  assert.deepEqual(await store.official("candidates"), []);
  assert.deepEqual((await store.official("linked")).map((c) => c.incident.id), ["cs1-0018"]);
  assert.deepEqual(await openWork(dir), { total: 0, lists: { queue: 0, leads: 0, official: 0 } });
  await assert.rejects(store.decideOfficial(EVENT, "cs1-0018", "link", "Ann"), (e: StoreError) => e.status === 409);
  assert.equal(readFileSync(join(dir, "incidents/2019/01/cs1-0018.json"), "utf8"), `${JSON.stringify(valid, null, 2)}\n`, "nothing is written to incident files");

  await store.decideOfficial(EVENT, "cs1-0018", "dismiss", "Ann", { seconds: 2, now: new Date("2026-12-04T10:05:00Z") });
  assert.equal(logLines(dir).length, 2);
  assert.deepEqual(await store.official("linked"), []);
  assert.deepEqual(await store.official("candidates"), [], "a dismissed pair isn't proposed again");
  await assert.rejects(store.decideOfficial(EVENT, "cs1-0018", "dismiss", "Ann"), (e: StoreError) => e.status === 409);
  await assert.rejects(store.decideOfficial("oe417-20190116-bbbbbb", "cs1-0018", "link", "Ann"), (e: StoreError) => e.status === 409);
});

test("the server: the DOE lists, a decision as 204, bad requests as 400, a decided pair as 409, and the open work in the meta", async () => {
  const dir = folder();
  const store = makeStore(dir);
  const web = mkdtempSync(join(tmpdir(), "oo-desk-web-"));
  writeFileSync(join(web, "index.html"), "<!doctype html><title>Review desk</title>");
  const desk = makeApp(store, { reviewer: "Ann", webDir: web, port: 4331, leads: { release: async () => ({ held: "none" }), openWork: () => openWork(dir) } });
  const local = { Host: "127.0.0.1:4331" };
  const post = (body: unknown) => ({ method: "POST", headers: { ...local, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const list = (await (await desk.request("/api/official/candidates", { headers: local })).json()) as { event: { id: string } }[];
  assert.deepEqual(list.map((c) => c.event.id), [EVENT]);
  assert.equal(((await (await desk.request("/api/meta", { headers: local })).json()) as { openWork: number }).openWork, 1);
  assert.equal((await desk.request("/api/official/decide", post({ event: "nope", id: "cs1-0018", decision: "link" }))).status, 400);
  assert.equal((await desk.request("/api/official/decide", post({ event: EVENT, id: "cs1-0018", decision: "approve" }))).status, 400);
  assert.equal((await desk.request("/api/official/decide", post({ event: EVENT, id: "cs1-0018", decision: "link", seconds: 3 }))).status, 204);
  assert.equal((await desk.request("/api/official/decide", post({ event: EVENT, id: "cs1-0018", decision: "link", seconds: 3 }))).status, 409);
  const linked = (await (await desk.request("/api/official/linked", { headers: local })).json()) as { incident: { id: string } }[];
  assert.deepEqual(linked.map((c) => c.incident.id), ["cs1-0018"]);
  assert.equal(((await (await desk.request("/api/meta", { headers: local })).json()) as { openWork: number }).openWork, 0);
});
