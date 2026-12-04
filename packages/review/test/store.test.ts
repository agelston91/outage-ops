import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ReviewLineSchema, loadReference, makeIncidentSchema } from "@oo/schema";
import type { QueueItem } from "@oo/schema";
import { stableJson } from "@oo/pipeline/json";
import { qidFor } from "@oo/pipeline/intake/queue";
import { diffIncident, draftIncident, inView, queueOrder } from "../shared/input.ts";
import { StoreError, makeStore, versionOf } from "../server/store.ts";

/** The extractor every test item was read by. */
const extractors = [{ model: "claude-sonnet-5-5", effort: "low", prompt: "extract-v1", prompt_sha256: "c".repeat(64) }];

const refDir = fileURLToPath(new URL("../../../data/reference/", import.meta.url));
const ref = loadReference(refDir);
const now = new Date("2026-12-03T10:00:00Z");

const item = (n: number, over: Partial<QueueItem> = {}): QueueItem => {
  const canonical = `https://news${n}.example/story-${n}`;
  return {
    qid: qidFor(canonical),
    created: `2026-12-0${(n % 3) + 1}T06:23:00Z`,
    articles: [
      { url: canonical, canonical, title: `Squirrel knocks out power in Omaha (${n})`, publisher: `news${n}.example`, published: "2026-12-01T12:00:00Z", via: "gdelt" },
      { url: `https://copy${n}.example/x`, canonical: `https://copy${n}.example/x`, title: `Squirrel knocks out power in Omaha (${n})`, publisher: `copy${n}.example`, via: "gdelt" },
    ],
    extractors,
    extraction: {
      is_power_outage: true,
      cause: "animal",
      agent: "squirrel",
      date: "2026-12-01",
      date_basis: "text",
      place: { city: "Omaha", region: "NE", country: "US" },
      customers: 4000,
      duration_min: null,
      targets: ["school"],
      fire: false,
      confidence: 0.9,
      evidence: ["A squirrel got into a substation"],
    },
    geocode: {
      confidence: "high",
      geo: { lat: 41.25626, lon: -95.94043, precision: "city", source: "geonames", geonames_id: 5074472 },
      candidates: [],
    },
    possible_duplicates: [],
    flags: [],
    ...over,
  };
};

function dataDir(...items: QueueItem[]): string {
  const dir = mkdtempSync(join(tmpdir(), "oo-desk-"));
  mkdirSync(join(dir, "reference"));
  for (const name of ["agents", "targets", "countries", "regions"]) writeFileSync(join(dir, "reference", `${name}.json`), readFileSync(join(refDir, `${name}.json`)));
  mkdirSync(join(dir, "queue"));
  for (const q of items) writeFileSync(join(dir, "queue", `${q.qid}.json`), stableJson(q));
  return dir;
}
const jsonl = (file: string) =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

test("approve writes a valid published incident, logs the decision and removes the queue file", async () => {
  const q = item(1);
  const dir = dataDir(q);
  const store = makeStore(dir);
  const id = await store.approve(q.qid, draftIncident(q), "Ann Reviewer", { seconds: 12.5, now });
  assert.match(id, /^20261201-[0-9a-f]{6}$/);
  const file = join(dir, "incidents", "2026", "12", `${id}.json`);
  const incident = makeIncidentSchema(ref).parse(JSON.parse(readFileSync(file, "utf8")));
  assert.equal(readFileSync(file, "utf8"), stableJson(incident));
  assert.equal(incident.status, "published");
  assert.equal(incident.origin, "intake");
  assert.equal(incident.reviewed_by, "Ann Reviewer");
  assert.equal(incident.updated, "2026-12-03T10:00:00Z");
  assert.equal(incident.added, "2026-12-03T10:00:00Z", "first published now, to the second");
  assert.equal(incident.customers, 4000);
  assert.equal(incident.duration_min, null);
  assert.deepEqual(
    incident.sources.map((s) => s.url),
    ["https://news1.example/story-1", "https://copy1.example/x"],
  );
  assert.equal(existsSync(join(dir, "queue", `${q.qid}.json`)), false);
  const [line] = jsonl(join(dir, "reviews", "2026-12.jsonl"));
  assert.deepEqual(ReviewLineSchema.parse(line), {
    at: "2026-12-03T10:00:00Z",
    reviewer: "Ann Reviewer",
    qid: q.qid,
    decision: "approve",
    id,
    seconds: 12.5,
    via: "gdelt",
    extractors,
    confidence: 0.9,
    geocode: "high",
    articles: [
      { url: "https://news1.example/story-1", title: "Squirrel knocks out power in Omaha (1)", published: "2026-12-01T12:00:00Z", via: "gdelt" },
      { url: "https://copy1.example/x", title: "Squirrel knocks out power in Omaha (1)", via: "gdelt" },
    ],
    near: [],
    flags: [],
    changed: [],
  });
  assert.doesNotMatch(readFileSync(join(dir, "reviews", "2026-12.jsonl"), "utf8"), /substation/, "no evidence quotes in the log");
});

test("approve records which extracted fields the reviewer changed", async () => {
  const q = item(2);
  const dir = dataDir(q);
  // Bellevue is about 13 km from Omaha's point: more than the 10 km a moved pin may go unremarked.
  const input = { ...draftIncident(q), customers: 6500, place: { city: "Bellevue", region: "NE", country: "US" }, geo: { lat: 41.137, lon: -95.914, precision: "point" as const, source: "manual" as const } };
  const id = await makeStore(dir).approve(q.qid, input, "Ann", { now });
  const [line] = jsonl(join(dir, "reviews", "2026-12.jsonl"));
  assert.deepEqual(line.changed, ["place", "geo", "customers"]);
  assert.equal(line.id, id);
});

test("approve with cause \"squirrel\" is refused with the schema's errors and leaves the queue file alone", async () => {
  const q = item(3);
  const dir = dataDir(q);
  const store = makeStore(dir);
  await assert.rejects(store.approve(q.qid, { ...draftIncident(q), cause: "squirrel" } as never, "Ann", { now }), (e: unknown) => {
    assert.ok(e instanceof StoreError);
    assert.equal(e.status, 400);
    assert.match(e.message, /cause/);
    return true;
  });
  assert.equal(existsSync(join(dir, "queue", `${q.qid}.json`)), true);
  assert.equal(existsSync(join(dir, "incidents")), false);
  assert.equal(existsSync(join(dir, "reviews")), false);
  // A published incident needs its place on the map.
  const nowhere = draftIncident(q);
  delete nowhere.geo;
  await assert.rejects(store.approve(q.qid, nowhere, "Ann", { now }), (e: unknown) => e instanceof StoreError && e.status === 400 && /geo/.test(e.message));
});

test("approving the same qid twice gives 409 the second time; so does a qid that never existed", async () => {
  const q = item(4);
  const dir = dataDir(q);
  const store = makeStore(dir);
  await store.approve(q.qid, draftIncident(q), "Ann", { now });
  await assert.rejects(store.approve(q.qid, draftIncident(q), "Ann", { now }), (e: unknown) => e instanceof StoreError && e.status === 409);
  await assert.rejects(store.reject("q-0000000000", "other", "Ann", { now }), (e: unknown) => e instanceof StoreError && e.status === 409);
  // A qid that isn't one is refused before it can name a path.
  await assert.rejects(store.reject("../../etc/passwd", "other", "Ann", { now }), (e: unknown) => e instanceof StoreError && e.status === 400);
});

test("reject writes one line per article with the reason and the reviewer, logs it and removes the queue file", async () => {
  const q = item(5);
  const dir = dataDir(q);
  await makeStore(dir).reject(q.qid, "not_outage", "Ann", { seconds: 3, now });
  assert.deepEqual(jsonl(join(dir, "rejected", "2026-12.jsonl")), [
    { canonical: "https://news5.example/story-5", url: "https://news5.example/story-5", title: "Squirrel knocks out power in Omaha (5)", reason: "not_outage", at: "2026-12-03T10:00:00Z", by: "Ann", qid: q.qid },
    { canonical: "https://copy5.example/x", url: "https://copy5.example/x", title: "Squirrel knocks out power in Omaha (5)", reason: "not_outage", at: "2026-12-03T10:00:00Z", by: "Ann", qid: q.qid },
  ]);
  const [line] = jsonl(join(dir, "reviews", "2026-12.jsonl"));
  assert.deepEqual([line.decision, line.reason, line.seconds, line.id], ["reject", "not_outage", 3, undefined]);
  assert.equal(existsSync(join(dir, "queue", `${q.qid}.json`)), false);
  await assert.rejects(makeStore(dataDir(item(6))).reject(item(6).qid, "boring" as never, "Ann", { now }), (e: unknown) => e instanceof StoreError && e.status === 400);
});

test("bulk reject gives each card its own rejected and review lines, each with its own time", async () => {
  const items = [item(7), item(8), item(9)];
  const dir = dataDir(...items);
  await makeStore(dir).rejectMany(
    items.map((q, i) => ({ qid: q.qid, version: versionOf(stableJson(q)), seconds: [4, 2.5, 6][i] })),
    "duplicate",
    "Ann",
    { now },
  );
  assert.equal(jsonl(join(dir, "rejected", "2026-12.jsonl")).length, 6);
  const lines = jsonl(join(dir, "reviews", "2026-12.jsonl"));
  assert.deepEqual(
    lines.map((l) => [l.qid, l.decision, l.reason, l.seconds]),
    items.map((q, i) => [q.qid, "reject", "duplicate", [4, 2.5, 6][i]]),
  );
  assert.deepEqual(readdirSync(join(dir, "queue")), []);
  // Nothing is rejected when one of the cards is already gone.
  const left = [item(10), item(11)];
  const other = dataDir(...left);
  await assert.rejects(makeStore(other).rejectMany([{ qid: left[0]?.qid ?? "" }, { qid: "q-0000000000" }], "other", "Ann", { now }), (e: unknown) => e instanceof StoreError && e.status === 409);
  assert.equal(readdirSync(join(other, "queue")).length, 2);
  assert.equal(existsSync(join(other, "rejected")), false);
});

test("a tip or a lead keeps its origin on approval", async () => {
  const tip = item(12);
  tip.articles = tip.articles.map((a) => ({ ...a, via: "tip" as const }));
  const dir = dataDir(tip);
  const id = await makeStore(dir).approve(tip.qid, draftIncident(tip), "Ann", { now });
  assert.equal(JSON.parse(readFileSync(join(dir, "incidents", "2026", "12", `${id}.json`), "utf8")).origin, "tip");
});

test("the list puts news and tips together before the leads, flagged first and then newest within each", async () => {
  const via = (q: QueueItem, how: "lead" | "tip") => ({ ...q, articles: q.articles.map((a) => ({ ...a, via: how })) });
  const lead = (n: number, flags: string[] = []) => via(item(n, { flags, created: `2026-12-0${n % 9}T00:00:00Z` }), "lead");
  const news = (n: number, flags: string[] = [], day = 1) => item(n, { flags, created: `2026-12-0${day}T00:00:00Z` });
  const tip = via(item(26, { created: "2026-12-03T00:00:00Z" }), "tip");
  const all = [lead(21, ["geocode_low"]), news(22, [], 1), lead(23), news(24, ["low_confidence"], 1), news(25, [], 2), tip];
  const [l21, n22, l23, n24, n25, t26] = all as [QueueItem, QueueItem, QueueItem, QueueItem, QueueItem, QueueItem];
  const expected = [n24, t26, n25, n22, l21, l23].map((q) => q.qid);
  assert.deepEqual(
    queueOrder(all).map((q) => q.qid),
    expected,
    "a tip sorts among the news by its time; leads come last",
  );
  assert.deepEqual(
    (await makeStore(dataDir(...all)).list()).map((q) => q.qid),
    expected,
  );
  assert.deepEqual(
    queueOrder(all)
      .filter((q) => inView(q, "news"))
      .map((q) => q.qid),
    [n24, t26, n25, n22].map((q) => q.qid),
    "the News and tips view",
  );
  assert.deepEqual(
    all.filter((q) => inView(q, "leads")).map((q) => q.qid),
    [l21, l23].map((q) => q.qid),
  );
  assert.equal(all.filter((q) => inView(q, "all")).length, 6);
});

test("near lists published incidents and open queue items of any cause within 50 km and 2 days, nearest first", async () => {
  const q = item(40);
  // An open queue item of another cause 5 km away the same day, one 300 km away, and one three days later.
  const at = (n: number, lat: number, lon: number, date: string) =>
    item(n, {
      extraction: { ...item(n).extraction, cause: "vehicle", agent: undefined, date },
      geocode: { confidence: "high", geo: { lat, lon, precision: "city", source: "geonames" }, candidates: [] },
    });
  const close = at(41, 41.3, -95.94, "2026-12-01");
  const far = at(42, 39.0, -96.0, "2026-12-01");
  const late = at(43, 41.25, -95.94, "2026-12-04");
  const dir = dataDir(q, close, far, late);
  // A published weather incident 1 km away the day before, and a merged one, which doesn't count.
  const incident = (id: string, status: string, lat: number) => ({ id, status, ...(status === "merged" ? { merged_into: "20261130-aaaaaa" } : {}), date: "2026-11-30", cause: "weather", geo: { lat, lon: -95.94, precision: "city", source: "geonames" } });
  mkdirSync(join(dir, "incidents", "2026", "11"), { recursive: true });
  writeFileSync(join(dir, "incidents", "2026", "11", "20261130-aaaaaa.json"), stableJson(incident("20261130-aaaaaa", "published", 41.265)));
  writeFileSync(join(dir, "incidents", "2026", "11", "20261130-bbbbbb.json"), stableJson(incident("20261130-bbbbbb", "merged", 41.256)));
  await makeStore(dir).reject(q.qid, "duplicate", "Ann", { now });
  const [line] = jsonl(join(dir, "reviews", "2026-12.jsonl"));
  assert.deepEqual(line.near, ["20261130-aaaaaa", close.qid]);
});

test("approve refuses a US region that isn't a state code, and keeps added when the same approve is retried", async () => {
  const q = item(44);
  const dir = dataDir(q);
  const store = makeStore(dir);
  await assert.rejects(store.approve(q.qid, { ...draftIncident(q), place: { city: "Omaha", region: "Nebraska", country: "US" } }, "Ann", { now }), (e: unknown) => e instanceof StoreError && e.status === 400 && /region/.test(e.message));
  const id = await store.approve(q.qid, draftIncident(q), "Ann", { now });
  writeFileSync(join(dir, "queue", `${q.qid}.json`), stableJson(q));
  await store.approve(q.qid, draftIncident(q), "Ann", { now: new Date("2026-12-03T11:00:00Z") });
  const incident = JSON.parse(readFileSync(join(dir, "incidents", "2026", "12", `${id}.json`), "utf8"));
  assert.deepEqual([incident.added, incident.updated], ["2026-12-03T10:00:00Z", "2026-12-03T10:00:00Z"], "a retry finishes the first approve; it doesn't publish again");
});

test("the draft's diff is what changed: unchanged as it stands, and a moved count or pin shows", () => {
  const q = item(45);
  assert.deepEqual(diffIncident(draftIncident(q), draftIncident(q)), []);
  // "Not checked" (absent) and "not reported" (null) are different answers.
  const unchecked = draftIncident(q);
  delete unchecked.duration_min;
  assert.deepEqual(diffIncident(draftIncident(q), unchecked), ["duration_min"]);
});

test("every card carries its file's version; a decision on a card that changed since it was shown is refused", async () => {
  const q = item(30);
  const dir = dataDir(q);
  const store = makeStore(dir);
  const [shown] = await store.list();
  assert.equal(shown?.version, versionOf(stableJson(q)));
  assert.match(shown?.version ?? "", /^[0-9a-f]{16}$/);
  // Intake adds a follow-up to the outage while the card is on screen.
  const updated = { ...q, articles: [...q.articles, { url: "https://later.example/y", canonical: "https://later.example/y", title: "Power back after squirrel outage", via: "gdelt" as const }] };
  writeFileSync(join(dir, "queue", `${q.qid}.json`), stableJson(updated));
  const stale = shown?.version;
  await assert.rejects(store.approve(q.qid, draftIncident(q), "Ann", { now, version: stale }), (e: unknown) => e instanceof StoreError && e.status === 409 && /changed/.test(e.message));
  await assert.rejects(store.reject(q.qid, "other", "Ann", { now, version: stale }), (e: unknown) => e instanceof StoreError && e.status === 409);
  await assert.rejects(store.rejectMany([{ qid: q.qid, version: stale }], "other", "Ann", { now }), (e: unknown) => e instanceof StoreError && e.status === 409);
  assert.equal(existsSync(join(dir, "incidents")), false);
  assert.equal(existsSync(join(dir, "rejected")), false);
  assert.equal(existsSync(join(dir, "reviews")), false);
  // The page reloads and shows the card as it is now; that version is accepted.
  const [now2] = await store.list();
  assert.notEqual(now2?.version, stale);
  const id = await store.approve(q.qid, draftIncident(updated), "Ann", { now, version: now2?.version });
  assert.equal(JSON.parse(readFileSync(join(dir, "incidents", "2026", "12", `${id}.json`), "utf8")).sources.length, 3);
});

test("an approve retried after a failure partway finishes the job without writing anything twice", async () => {
  const q = item(31);
  const dir = dataDir(q);
  const store = makeStore(dir);
  const queueFile = join(dir, "queue", `${q.qid}.json`);
  const log = join(dir, "reviews", "2026-12.jsonl");
  const id = await store.approve(q.qid, draftIncident(q), "Ann", { now });
  // As if the review line had failed: the incident is written, the queue file is still there, nothing is logged.
  rmSync(log);
  writeFileSync(queueFile, stableJson(q));
  assert.equal(await store.approve(q.qid, draftIncident(q), "Ann", { now: new Date("2026-12-03T10:05:00Z") }), id);
  assert.equal(jsonl(log).length, 1);
  assert.equal(existsSync(queueFile), false);
  // A desk started afresh reads the first try's incident as published; it isn't near itself.
  rmSync(log);
  writeFileSync(queueFile, stableJson(q));
  const restarted = makeStore(dir);
  restarted.prepare();
  await restarted.approve(q.qid, draftIncident(q), "Ann", { now });
  assert.deepEqual(jsonl(log)[0]?.near, []);
  // As if removing the queue file had failed: the incident and its review line are there.
  writeFileSync(queueFile, stableJson(q));
  assert.equal(await store.approve(q.qid, draftIncident(q), "Ann", { now }), id);
  assert.equal(jsonl(log).length, 1, "the approve is logged once");
  assert.equal(existsSync(queueFile), false);
  // The card approved again with other fields (an edit): its first approval stands, and the 409 says how to keep it.
  writeFileSync(queueFile, stableJson(q));
  await assert.rejects(
    store.approve(q.qid, { ...draftIncident(q), customers: 9999 }, "Ann", { now }),
    (e: unknown) => e instanceof StoreError && e.status === 409 && new RegExp(`${q.qid} was already approved as ${id}, with other fields.*delete data/queue/${q.qid}\\.json`).test(e.message),
  );
});

test("an edited approval that stopped before its review line is kept, never decided another way; the same edits finish it", async () => {
  const q = item(101);
  const dir = dataDir(q);
  const store = makeStore(dir);
  const queueFile = join(dir, "queue", `${q.qid}.json`);
  const log = join(dir, "reviews", "2026-12.jsonl");
  const edited = { ...draftIncident(q), title: "Squirrel knocks out power across Omaha", customers: 4200 };
  const id = await store.approve(q.qid, edited, "Ann", { now });
  // As if the desk stopped after writing the incident and before its review line.
  rmSync(log);
  writeFileSync(queueFile, stableJson(q));
  const refused = (pattern: RegExp) => (e: unknown) => e instanceof StoreError && e.status === 409 && pattern.test(e.message);
  // As it stands, the card gives other fields: it was approved already, and keeping that is the way out.
  await assert.rejects(store.approve(q.qid, draftIncident(q), "Ann", { now }), refused(new RegExp(`${q.qid} was already approved as ${id}, with other fields.*delete data/queue/${q.qid}\\.json`)));
  // A reject, or a merge into its own incident, would contradict the approval: refused as for a logged one.
  await assert.rejects(store.reject(q.qid, "duplicate", "Ann", { now }), refused(new RegExp(`already approved as ${id}.*didn't finish.*delete data/queue/${q.qid}\\.json`)));
  await assert.rejects(store.merge(q.qid, id, "Ann", { now }), refused(/already approved/));
  // And an approve under another id (its date edited now) would publish the story twice.
  await assert.rejects(store.approve(q.qid, { ...edited, date: "2026-11-30" }, "Ann", { now }), refused(/already approved/));
  assert.equal(existsSync(join(dir, "rejected")), false);
  assert.equal(existsSync(log), false, "nothing logged meanwhile");
  // The same edits finish it, with its line.
  assert.equal(await store.approve(q.qid, edited, "Ann", { now }), id);
  assert.deepEqual(jsonl(log).map((l) => [l.decision, l.id]), [["approve", id]]);
  assert.equal(existsSync(queueFile), false);
});

test("an approve that stopped before its review line is found whatever date it gave the card: an id ends in its first link's hash", async () => {
  const refused = (id: string) => (e: unknown) => e instanceof StoreError && e.status === 409 && new RegExp(`already approved as ${id}`).test(e.message);
  // The date corrected at the desk: the incident is 20261130-…, not the 20261201-… the card's own date gives.
  const q = item(103);
  const dir = dataDir(q);
  const store = makeStore(dir);
  const queueFile = join(dir, "queue", `${q.qid}.json`);
  const log = join(dir, "reviews", "2026-12.jsonl");
  const edited = { ...draftIncident(q), date: "2026-11-30", customers: 400 };
  const id = await store.approve(q.qid, edited, "Ann", { now });
  assert.match(id, /^20261130-/);
  rmSync(log);
  writeFileSync(queueFile, stableJson(q));
  await assert.rejects(store.approve(q.qid, draftIncident(q), "Ann", { now }), refused(id), "as it stands it would publish the story again, under 20261201-…");
  await assert.rejects(store.reject(q.qid, "duplicate", "Ann", { now }), refused(id));
  await assert.rejects(store.merge(q.qid, id, "Ann", { now }), refused(id));
  assert.equal(existsSync(log), false, "nothing logged meanwhile");
  assert.equal(await store.approve(q.qid, edited, "Ann", { now }), id, "the identical approve finishes it");
  assert.deepEqual(jsonl(log).map((l) => [l.decision, l.id]), [["approve", id]]);

  // A card that had no date: every approve of it gives one.
  const base = item(104);
  const undated: QueueItem = { ...base, extraction: { ...base.extraction } };
  delete (undated.extraction as { date?: string }).date;
  const dir2 = dataDir(undated);
  const store2 = makeStore(dir2);
  const dated = { ...draftIncident(undated), date: "2026-12-01" };
  const id2 = await store2.approve(undated.qid, dated, "Ann", { now });
  rmSync(join(dir2, "reviews", "2026-12.jsonl"));
  writeFileSync(join(dir2, "queue", `${undated.qid}.json`), stableJson(undated));
  await assert.rejects(store2.reject(undated.qid, "duplicate", "Ann", { now }), refused(id2));
  await assert.rejects(store2.merge(undated.qid, id2, "Ann", { now }), refused(id2));
  assert.equal(await store2.approve(undated.qid, dated, "Ann", { now }), id2);
});

test("an incident added by hand under the card's id is the same story: the approve says so, and a reject as a duplicate goes through", async () => {
  const q = item(102);
  const dir = dataDir(q);
  const store = makeStore(dir);
  const id = await store.approve(q.qid, draftIncident(q), "Ann", { now });
  // The owner had added the story by hand (same date, same first link): the card is a duplicate of it.
  const file = join(dir, "incidents", "2026", "12", `${id}.json`);
  writeFileSync(file, stableJson({ ...JSON.parse(readFileSync(file, "utf8")), origin: "manual", title: "Squirrel outage in Omaha, added by hand" }));
  rmSync(join(dir, "reviews", "2026-12.jsonl"));
  writeFileSync(join(dir, "queue", `${q.qid}.json`), stableJson(q));
  await assert.rejects(store.approve(q.qid, draftIncident(q), "Ann", { now }), (e: unknown) => e instanceof StoreError && e.status === 409 && new RegExp(`incident ${id} already exists.*reject this card as a duplicate`).test(e.message));
  await store.reject(q.qid, "duplicate", "Ann", { now });
  assert.equal(existsSync(join(dir, "queue", `${q.qid}.json`)), false);
});

test("a review line that can't be written stops an approve before it writes anything", async () => {
  const q = item(32);
  const dir = dataDir(q);
  await assert.rejects(makeStore(dir).approve(q.qid, draftIncident(q), "Ann", { now, seconds: Number.POSITIVE_INFINITY }));
  assert.equal(existsSync(join(dir, "incidents")), false);
  assert.equal(existsSync(join(dir, "queue", `${q.qid}.json`)), true);
});

test("an approve whose review line can't be written takes its incident back", async () => {
  const q = item(38);
  const dir = dataDir(q);
  // A folder where the month's log should be: reading it fails, as a locked file would.
  mkdirSync(join(dir, "reviews", "2026-12.jsonl"), { recursive: true });
  await assert.rejects(makeStore(dir).approve(q.qid, draftIncident(q), "Ann", { now }));
  assert.deepEqual(readdirSync(join(dir, "incidents", "2026", "12")), [], "no incident without its review line");
  assert.equal(existsSync(join(dir, "queue", `${q.qid}.json`)), true);
});

test("a reject retried after a failure partway writes no line twice", async () => {
  const q = item(33);
  const dir = dataDir(q);
  const store = makeStore(dir);
  await store.reject(q.qid, "not_outage", "Ann", { now, seconds: 2 });
  writeFileSync(join(dir, "queue", `${q.qid}.json`), stableJson(q));
  await store.reject(q.qid, "not_outage", "Ann", { now, seconds: 2 });
  assert.equal(jsonl(join(dir, "rejected", "2026-12.jsonl")).length, 2, "one line per article");
  assert.equal(jsonl(join(dir, "reviews", "2026-12.jsonl")).length, 1);
  assert.equal(existsSync(join(dir, "queue", `${q.qid}.json`)), false);
});

test("decisions sent at the same moment are made one at a time, and none loses a line", async () => {
  const items = [item(34), item(35), item(36)];
  const dir = dataDir(...items);
  const store = makeStore(dir);
  const [a, b, c] = items as [QueueItem, QueueItem, QueueItem];
  await Promise.all([store.reject(a.qid, "not_outage", "Ann", { now }), store.approve(b.qid, draftIncident(b), "Ann", { now }), store.reject(c.qid, "duplicate", "Ann", { now }), store.list()]);
  assert.equal(jsonl(join(dir, "rejected", "2026-12.jsonl")).length, 4);
  assert.deepEqual(jsonl(join(dir, "reviews", "2026-12.jsonl")).map((l) => l.decision).sort(), ["approve", "reject", "reject"]);
  assert.deepEqual(readdirSync(join(dir, "queue")), []);
  assert.deepEqual(readdirSync(join(dir, "reviews")), ["2026-12.jsonl"], "no temp file left behind");
});

test("a queue file that isn't valid JSON is named in the error", async () => {
  const q = item(37);
  const dir = dataDir(q);
  writeFileSync(join(dir, "queue", "q-0123456789.json"), "{ not json");
  await assert.rejects(makeStore(dir).list(), /queue\/q-0123456789\.json/);
});

test("near follows the incident files while the desk runs: one a git pull brings counts, one removed by hand doesn't", async () => {
  const [q, r, s] = [item(60), item(61), item(62)];
  const dir = dataDir(q, r, s);
  const store = makeStore(dir);
  store.prepare();
  const log = join(dir, "reviews", "2026-12.jsonl");
  const pulled = join(dir, "incidents", "2026", "11", "20261130-cccccc.json");
  mkdirSync(join(dir, "incidents", "2026", "11"), { recursive: true });
  writeFileSync(pulled, stableJson({ id: "20261130-cccccc", status: "published", date: "2026-11-30", cause: "weather", geo: { lat: 41.26, lon: -95.94, precision: "city", source: "geonames" } }));
  await store.reject(q.qid, "duplicate", "Ann", { now });
  assert.ok(jsonl(log)[0]?.near.includes("20261130-cccccc"), "an incident that arrived after the desk started");
  // An approve undone by hand: its incident deleted. npm run validate fails on a near id that isn't a file.
  const id = await store.approve(r.qid, draftIncident(r), "Ann", { now });
  rmSync(pulled);
  rmSync(join(dir, "incidents", "2026", "12", `${id}.json`));
  await store.reject(s.qid, "duplicate", "Ann", { now });
  assert.deepEqual(jsonl(log)[2]?.near, [], "neither the removed incident nor the deleted approval");
});

test("the list gives each card the incidents and queue items near it, of any cause", async () => {
  const q = item(63);
  const close = item(64, { extraction: { ...item(64).extraction, cause: "weather", agent: undefined } });
  const dir = dataDir(q, close);
  const listed = await makeStore(dir).list();
  assert.deepEqual(listed.find((e) => e.qid === q.qid)?.near, [close.qid]);
  assert.deepEqual(listed.find((e) => e.qid === close.qid)?.near, [q.qid]);
});

test("a decision that didn't finish (its queue file is still there) can be finished, not turned into another", async () => {
  const [a, b, u] = [item(65), item(66), item(67)];
  const dir = dataDir(a, b, u);
  const store = makeStore(dir);
  const queueFile = (q: QueueItem) => join(dir, "queue", `${q.qid}.json`);
  const refused = (pattern: RegExp) => (e: unknown) => e instanceof StoreError && e.status === 409 && pattern.test(e.message);
  // Approved, but the queue file couldn't be removed: a reject now would contradict the published incident.
  const id = await store.approve(a.qid, draftIncident(a), "Ann", { now });
  writeFileSync(queueFile(a), stableJson(a));
  await assert.rejects(store.reject(a.qid, "not_outage", "Ann", { now }), refused(new RegExp(`already approved as ${id}.*didn't finish`)));
  await assert.rejects(store.rejectMany([{ qid: a.qid, version: versionOf(stableJson(a)) }, { qid: b.qid, version: versionOf(stableJson(b)) }], "not_outage", "Ann", { now }), refused(/already approved/));
  assert.equal(existsSync(join(dir, "rejected")), false, "a bulk reject with one such card writes nothing");
  assert.equal(await store.approve(a.qid, draftIncident(a), "Ann", { now }), id, "the same approve finishes it");
  assert.equal(existsSync(queueFile(a)), false);
  // Approved under another id (its date edited the first time): a second incident would repeat it.
  writeFileSync(queueFile(a), stableJson(a));
  await assert.rejects(store.approve(a.qid, { ...draftIncident(a), date: "2026-11-30" }, "Ann", { now }), refused(new RegExp(`already approved as ${id}.*delete data/queue/${a.qid}\.json`)));
  assert.equal(existsSync(join(dir, "incidents", "2026", "11")), false);
  rmSync(queueFile(a));
  // Rejected, but the queue file stayed: an approve now would publish links the rejected log holds.
  await store.reject(b.qid, "not_outage", "Ann", { now });
  writeFileSync(queueFile(b), stableJson(b));
  await assert.rejects(store.approve(b.qid, draftIncident(b), "Ann", { now }), refused(/already rejected as not_outage.*didn't finish/));
  await store.reject(b.qid, "not_outage", "Ann", { now });
  assert.equal(existsSync(queueFile(b)), false, "the same reject finishes it");
  // An approve undone by hand, its incident deleted, no longer counts.
  const undone = await store.approve(u.qid, draftIncident(u), "Ann", { now });
  rmSync(join(dir, "incidents", "2026", "12", `${undone}.json`));
  writeFileSync(queueFile(u), stableJson(u));
  await store.reject(u.qid, "not_outage", "Ann", { now });
  assert.equal(existsSync(queueFile(u)), false);
});

test("a listing walks the incident files once, not once per card", async () => {
  const items = Array.from({ length: 12 }, (_, k) => item(70 + k));
  const dir = dataDir(...items);
  mkdirSync(join(dir, "incidents", "2026", "11"), { recursive: true });
  writeFileSync(join(dir, "incidents", "2026", "11", "20261130-dddddd.json"), stableJson({ id: "20261130-dddddd", status: "published", date: "2026-11-30", cause: "animal", geo: { lat: 41.26, lon: -95.94, precision: "city", source: "geonames" } }));
  const store = makeStore(dir);
  const fs = (await import("node:fs")).default;
  const { syncBuiltinESMExports } = await import("node:module");
  const real = fs.readdirSync;
  let walks = 0;
  fs.readdirSync = ((path: Parameters<typeof real>[0], options?: Parameters<typeof real>[1]) => {
    if (String(path).endsWith("incidents") && (options as { recursive?: boolean } | undefined)?.recursive) walks++;
    return real(path, options as never);
  }) as typeof real;
  syncBuiltinESMExports();
  try {
    const listed = await store.list();
    assert.equal(listed.length, 12);
    assert.ok(listed.every((e) => e.near?.includes("20261130-dddddd")));
    assert.equal(walks, 1, "one walk for the whole list: 291 cards at 2,600 files took 36 s walking once each");
    walks = 0;
    await store.rejectMany(items.slice(0, 5).map((q) => ({ qid: q.qid, version: versionOf(stableJson(q)) })), "not_outage", "Ann", { now });
    assert.equal(walks, 1, "and one for a bulk reject");
  } finally {
    fs.readdirSync = real;
    syncBuiltinESMExports();
  }
});

test("a reject undone by hand, its rejected lines taken out, no longer counts; the 409 says how to undo by hand", async () => {
  const [q, r] = [item(90), item(91)];
  const dir = dataDir(q, r);
  const store = makeStore(dir);
  const rejectedLog = join(dir, "rejected", "2026-12.jsonl");
  await store.reject(q.qid, "not_outage", "Ann", { now });
  writeFileSync(join(dir, "queue", `${q.qid}.json`), stableJson(q));
  await assert.rejects(
    store.approve(q.qid, draftIncident(q), "Ann", { now }),
    (e: unknown) => e instanceof StoreError && e.status === 409 && /To undo it instead, take the lines for q-[0-9a-f]{10} out of data\/rejected\/2026-12\.jsonl\. Its review line can stay: the next decision's line wins\.$/.test(e.message),
  );
  // Undone: the rejected lines go (the review line stays, as the log only gains lines).
  writeFileSync(rejectedLog, readFileSync(rejectedLog, "utf8").split("\n").filter((l) => !l.includes(q.qid)).join("\n"));
  assert.match(await store.approve(q.qid, draftIncident(q), "Ann", { now }), /^20261201-/);
  void r;
});

test("a decision made after one undone by hand writes its own review line, which wins", async () => {
  const [q, b] = [item(92), item(93)];
  const dir = dataDir(q, b);
  const store = makeStore(dir);
  const log = join(dir, "reviews", "2026-12.jsonl");
  const rejectedLog = join(dir, "rejected", "2026-12.jsonl");
  const undo = (x: QueueItem) => {
    // As the runbook says: the queue file back, and its lines out of the rejected log.
    writeFileSync(join(dir, "queue", `${x.qid}.json`), stableJson(x));
    writeFileSync(rejectedLog, readFileSync(rejectedLog, "utf8").split("\n").filter((l) => !l.includes(x.qid)).join("\n"));
  };
  await store.reject(q.qid, "not_enough_info", "Ann", { now, seconds: 5 });
  undo(q);
  await store.reject(q.qid, "not_outage", "Ann", { now: new Date("2026-12-03T11:00:00Z"), seconds: 9 });
  const mine = () => jsonl(log).filter((l) => l.qid === q.qid);
  assert.deepEqual(
    mine().map((l) => [l.reason, l.seconds]),
    [
      ["not_enough_info", 5],
      ["not_outage", 9],
    ],
    "the second reject is logged, and as the later line it wins",
  );
  assert.ok(jsonl(rejectedLog).filter((l) => l.qid === q.qid).every((l) => l.reason === "not_outage"));
  // A bulk reject after an undo, the same.
  undo(q);
  await store.rejectMany([{ qid: q.qid, version: versionOf(stableJson(q)), seconds: 3 }, { qid: b.qid, version: versionOf(stableJson(b)), seconds: 4 }], "duplicate", "Ann", { now: new Date("2026-12-03T12:00:00Z") });
  assert.deepEqual(mine().map((l) => l.reason), ["not_enough_info", "not_outage", "duplicate"]);
  assert.equal(jsonl(log).filter((l) => l.qid === b.qid).length, 1);
});

test("a reject whose review line can't be written takes its rejected lines back, alone or in bulk", async () => {
  const [q, r, s] = [item(94), item(95), item(96)];
  const dir = dataDir(q, r, s);
  // A folder where the month's log should be: reading it fails, as a locked file would.
  mkdirSync(join(dir, "reviews", "2026-12.jsonl"), { recursive: true });
  const rejectedLog = join(dir, "rejected", "2026-12.jsonl");
  await assert.rejects(makeStore(dir).reject(q.qid, "not_outage", "Ann", { now }));
  assert.equal(existsSync(rejectedLog), false, "no rejected lines without their review line");
  assert.equal(existsSync(join(dir, "queue", `${q.qid}.json`)), true);
  // A rejected log that was there already is put back as it was.
  mkdirSync(join(dir, "rejected"), { recursive: true });
  const earlier = '{"at":"2026-12-01T00:00:00Z","by":"Ann","canonical":"https://other.example/a","qid":"q-0000000001","reason":"not_outage","title":"Another story","url":"https://other.example/a"}\n';
  writeFileSync(rejectedLog, earlier);
  await assert.rejects(makeStore(dir).rejectMany([{ qid: r.qid }, { qid: s.qid }], "duplicate", "Ann", { now }));
  assert.equal(readFileSync(rejectedLog, "utf8"), earlier);
  assert.equal(existsSync(join(dir, "queue", `${r.qid}.json`)) && existsSync(join(dir, "queue", `${s.qid}.json`)), true);
});

test("on a desk run on a copy, the 409 names the copy's own files and calls nothing published", async () => {
  const [a, b] = [item(97), item(98)];
  const dir = dataDir(a, b);
  const store = makeStore(dir, undefined, { copy: true });
  const message = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      return (e as Error).message;
    }
    return "";
  };
  await store.approve(a.qid, draftIncident(a), "Ann", { now });
  writeFileSync(join(dir, "queue", `${a.qid}.json`), stableJson(a));
  const approved = await message(store.reject(a.qid, "not_outage", "Ann", { now }));
  assert.ok(approved.includes(`To keep it, delete ${join(dir, "queue", `${a.qid}.json`)}`), approved);
  assert.doesNotMatch(approved, /published|data\/queue/);
  await store.reject(b.qid, "not_outage", "Ann", { now });
  writeFileSync(join(dir, "queue", `${b.qid}.json`), stableJson(b));
  const rejected = await message(store.approve(b.qid, draftIncident(b), "Ann", { now }));
  assert.ok(rejected.includes(`out of ${join(dir, "rejected", "2026-12.jsonl")}`), rejected);
  assert.doesNotMatch(rejected, /data\/rejected/);
});

// ---- archive-only leads' stubs (T5.6) ----

/** A stub as the desk's L writes it: the lead's row (a date, a town and an animal nobody has checked) and its copy. */
const stub = (): QueueItem => {
  const url = "http://www.example-news.com/stories/2009/03/power-cut-blamed-on-an-animal";
  const canonical = "http://www.example-news.com/stories/2009/03/power-cut-blamed-on-an-animal";
  return {
    qid: qidFor(canonical),
    created: "2026-12-04T15:00:00Z",
    articles: [
      {
        url,
        canonical,
        title: "Power cut blamed on an animal",
        publisher: "example-news.com",
        via: "lead",
        archive: { status: "Y", url: `https://web.archive.org/web/20090320000000/${url}`, checked: "2026-12-04T15:00:00Z" },
      },
    ],
    extraction: { is_power_outage: true, cause: "animal", agent: "raccoon", date: "2009-03-14", date_basis: "none", place: { city: "Wellsboro", region: "PA", country: "US" }, targets: [], fire: false, confidence: 0, evidence: [] },
    geocode: { confidence: "high", geo: { lat: 41.74868, lon: -77.30053, precision: "city", source: "geonames", geonames_id: 5218802 }, candidates: [] },
    possible_duplicates: [],
    flags: ["lead:eaton", "lead_archive_only", "lead_unread", "title_from_link"],
  };
};
function withStub(q: QueueItem): string {
  const dir = dataDir();
  mkdirSync(join(dir, "leads", "local"), { recursive: true });
  writeFileSync(join(dir, "leads", "local", `${q.qid}.json`), stableJson(q));
  return dir;
}
/** Every file the desk wrote outside data/leads/local, as text. */
const writtenOutsideStubs = (dir: string) =>
  ["incidents", "reviews", "rejected", "queue"].flatMap((sub) =>
    existsSync(join(dir, sub)) ? readdirSync(join(dir, sub), { recursive: true, encoding: "utf8" }).filter((f) => /\.jsonl?$/.test(f)).map((f) => readFileSync(join(dir, sub, f), "utf8")) : [],
  );

test("a stub is listed like a queue file; approving it with its date, town and agent corrected keeps the copy and removes the stub", async () => {
  const q = stub();
  const dir = withStub(q);
  const store = makeStore(dir);
  assert.deepEqual((await store.list()).map((e) => e.qid), [q.qid]);
  const fixed = { ...draftIncident(q), date: "2009-02-01", agent: "squirrel", place: { city: "Mansfield", region: "PA", country: "US" }, title: "Squirrel cuts power in Mansfield", geo: { lat: 41.80730, lon: -77.07747, precision: "city" as const, source: "geonames" as const, geonames_id: 5200964 } };
  const id = await store.approve(q.qid, fixed, "Ann", { now });
  const incident = JSON.parse(readFileSync(join(dir, "incidents", "2009", "02", `${id}.json`), "utf8"));
  assert.deepEqual(incident.sources[0].archive, q.articles[0]?.archive, "the copy goes with the source, so T4.3 never asks Save Page Now for it");
  assert.equal(incident.origin, "lead");
  assert.equal(existsSync(join(dir, "leads", "local", `${q.qid}.json`)), false);
  const line = jsonl(join(dir, "reviews", "2026-12.jsonl"))[0];
  assert.equal("near" in line || "geocode" in line, false, "near and geocode come from the row");
  assert.ok(line.flags.includes("lead_unread"));
  for (const text of writtenOutsideStubs(dir)) for (const fact of ["2009-03-14", "Wellsboro", "raccoon"]) assert.equal(text.includes(fact), false, `${fact} reached a file`);
});

test("R then 6 rejects a stub with source_gone", async () => {
  const q = stub();
  const dir = withStub(q);
  await makeStore(dir).reject(q.qid, "source_gone", "Ann", { now });
  assert.equal(existsSync(join(dir, "leads", "local", `${q.qid}.json`)), false);
  const line = jsonl(join(dir, "reviews", "2026-12.jsonl"))[0];
  assert.equal(line.reason, "source_gone");
  assert.equal(ReviewLineSchema.safeParse(line).success, true);
  assert.equal(jsonl(join(dir, "rejected", "2026-12.jsonl"))[0].reason, "source_gone");
});

test("merging a stub's article copies its Wayback copy into the incident's source", async () => {
  const q = stub();
  const dir = withStub(q);
  const target = { ...draftIncident(item(1)), date: "2009-03-14" };
  const store = makeStore(dir);
  const host = item(1);
  writeFileSync(join(dir, "queue", `${host.qid}.json`), stableJson(host));
  const into = await store.approve(host.qid, target, "Ann", { now });
  await store.merge(q.qid, into, "Ann", { now, title: "Raccoon cuts power in Wellsboro" });
  const incident = JSON.parse(readFileSync(join(dir, "incidents", "2009", "03", `${into}.json`), "utf8"));
  assert.deepEqual(incident.sources.at(-1).archive, q.articles[0]?.archive);
  assert.equal(incident.sources.at(-1).title, "Raccoon cuts power in Wellsboro", "the typed headline, not the link's words");
});

test("an unread lead can't be approved as it stands: a 400, the stub stays, and nothing is written", async () => {
  const q = stub();
  const dir = withStub(q);
  const store = makeStore(dir);
  await assert.rejects(store.approve(q.qid, draftIncident(q), "Ann", { now }), (e: unknown) => e instanceof StoreError && e.status === 400 && /A lead nobody has read: open its copy \(O\), press E, type the article's headline/.test(e.message));
  assert.ok(existsSync(join(dir, "leads", "local", `${q.qid}.json`)));
  assert.equal(existsSync(join(dir, "incidents")), false);
  assert.equal(existsSync(join(dir, "reviews")), false);
  // Its date, place and animal edited but its headline not: still refused.
  await assert.rejects(store.approve(q.qid, { ...draftIncident(q), date: "2009-02-01" }, "Ann", { now }), (e: unknown) => e instanceof StoreError && e.status === 400);
});

test("with the headline typed, an unread lead is approved, and its source gets the typed headline instead of the link's words", async () => {
  const q = stub();
  const dir = withStub(q);
  const id = await makeStore(dir).approve(q.qid, { ...draftIncident(q), title: "Raccoon cuts power in Wellsboro" }, "Ann", { now });
  const incident = JSON.parse(readFileSync(join(dir, "incidents", "2009", "03", `${id}.json`), "utf8"));
  assert.equal(incident.sources[0].title, "Raccoon cuts power in Wellsboro");
  assert.deepEqual(jsonl(join(dir, "reviews", "2026-12.jsonl"))[0].changed, ["title"], "only what the reviewer changed, not the source the server fixed");
});

test("a stub's review line leaves out the flags that come from its row (geocode, date mismatch), and stubs are never near anything", async () => {
  const q = { ...stub(), flags: ["geocode_low", "lead:eaton", "lead_archive_only", "lead_date_mismatch", "lead_unread", "title_from_link"] };
  const open = item(3, { extraction: { ...item(3).extraction, date: "2009-03-14" }, geocode: { ...q.geocode } });
  const dir = withStub(q);
  writeFileSync(join(dir, "queue", `${open.qid}.json`), stableJson(open));
  const store = makeStore(dir);
  assert.deepEqual((await store.list()).find((e) => e.qid === open.qid)?.near, [], "the stub isn't near the open card");
  await store.reject(q.qid, "not_outage", "Ann", { now });
  assert.deepEqual(jsonl(join(dir, "reviews", "2026-12.jsonl"))[0].flags, ["lead:eaton", "lead_archive_only", "lead_unread", "title_from_link"]);
});

test("a headline changed only in case or punctuation isn't typed: an unread lead is still refused", async () => {
  const q = stub();
  const dir = withStub(q);
  const store = makeStore(dir);
  for (const title of ["POWER CUT BLAMED ON AN ANIMAL", "Power cut, blamed on an animal!", "   "]) {
    await assert.rejects(store.approve(q.qid, { ...draftIncident(q), title }, "Ann", { now }), (e: unknown) => e instanceof StoreError && e.status === 400, title);
  }
  assert.equal(existsSync(join(dir, "incidents")), false);
});

test("an unread lead merged without its headline typed is a 400 that writes nothing", async () => {
  const q = stub();
  const dir = withStub(q);
  const host = item(1);
  writeFileSync(join(dir, "queue", `${host.qid}.json`), stableJson(host));
  const store = makeStore(dir);
  const into = await store.approve(host.qid, { ...draftIncident(host), date: "2009-03-14" }, "Ann", { now });
  const file = join(dir, "incidents", "2009", "03", `${into}.json`);
  const before = readFileSync(file, "utf8");
  const lines = readFileSync(join(dir, "reviews", "2026-12.jsonl"), "utf8");
  for (const title of [undefined, "power cut blamed on an animal"]) {
    await assert.rejects(store.merge(q.qid, into, "Ann", { now, ...(title === undefined ? {} : { title }) }), (e: unknown) => e instanceof StoreError && e.status === 400 && /A lead nobody has read/.test(e.message));
  }
  assert.equal(readFileSync(file, "utf8"), before);
  assert.equal(readFileSync(join(dir, "reviews", "2026-12.jsonl"), "utf8"), lines);
  assert.ok(existsSync(join(dir, "leads", "local", `${q.qid}.json`)));
});
