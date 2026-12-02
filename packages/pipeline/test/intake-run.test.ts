import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { QueueItemSchema, loadReference } from "@oo/schema";
import type { Extraction, QueueItem } from "@oo/schema";
import { loadGazetteer } from "../src/geo/gazetteer.ts";
import type { GeoResult } from "../src/geo/geocode.ts";
import { clusterExtractions } from "../src/intake/cluster.ts";
import type { Extracted } from "../src/intake/cluster.ts";
import type { IntakeConfig } from "../src/intake/config.ts";
import { findPossibleDuplicates } from "../src/intake/duplicates.ts";
import { FakeLlm, LlmError } from "../src/intake/llm.ts";
import type { LlmClient } from "../src/intake/llm.ts";
import { loadIntakeRules } from "../src/intake/prefilter.ts";
import { buildPublishedIndex, distanceKm } from "../src/intake/published-index.ts";
import { qidFor, writeQueueItem } from "../src/intake/queue.ts";
import { runIntake } from "../src/intake/run.ts";
import type { RunDeps } from "../src/intake/run.ts";
import { loadSeen } from "../src/intake/seen.ts";
import type { Article } from "../src/intake/types.ts";
import { stableJson } from "../src/json.ts";

const article = (n: number, over: Partial<Article> = {}): Article => ({
  url: `https://news${n}.example/story`,
  canonical: `https://news${n}.example/story`,
  title: `Squirrel knocks out power in Topeka (${n})`,
  published: `2026-12-01T1${n}:00:00Z`,
  domain: `news${n}.example`,
  via: "gdelt",
  ...over,
});
const extraction = (over: Partial<Extraction> = {}): Extraction => ({
  is_power_outage: true,
  cause: "animal",
  agent: "squirrel",
  date: "2026-12-01",
  date_basis: "text",
  place: { city: "Topeka", region: "KS", country: "US" },
  customers: 4000,
  duration_min: null,
  targets: [],
  fire: false,
  confidence: 0.9,
  evidence: ["a squirrel got into a substation"],
  ...over,
});
const TOPEKA = { lat: 39.04833, lon: -95.67804 };
const topeka: GeoResult = {
  geo: { ...TOPEKA, precision: "city", source: "geonames", geonames_id: 4280539 },
  confidence: "high",
  candidates: [],
  reason: "one match",
};
const item = (articles: Article[], ex: Extraction, geo: GeoResult = topeka): Extracted[] => articles.map((a) => ({ article: a, extraction: ex, geo }));

test("three copies and a follow-up of one outage become one cluster with every article and the peak count", () => {
  const copies = [1, 2, 3].map((n) => article(n));
  const followUp = article(4, { title: "Power back in Topeka after squirrel outage", published: "2026-12-02T09:00:00Z" });
  const clusters = clusterExtractions([...item(copies, extraction({ customers: 4000 })), ...item([followUp], extraction({ customers: 6500, date: "2026-12-01" }))]);
  assert.equal(clusters.length, 1);
  const [c] = clusters;
  assert.deepEqual(
    c?.articles.map((a) => a.canonical),
    [1, 2, 3, 4].map((n) => `https://news${n}.example/story`),
  );
  assert.equal(c?.extraction.customers, 6500);
  assert.equal(c?.geo.geo?.geonames_id, 4280539);
});

test("a different cause, a place elsewhere or dates two days apart stay separate clusters", () => {
  const wichita: GeoResult = { geo: { lat: 37.69224, lon: -97.33754, precision: "city", source: "geonames", geonames_id: 4281730 }, confidence: "high", candidates: [], reason: "" };
  const clusters = clusterExtractions([
    ...item([article(1)], extraction()),
    ...item([article(2)], extraction({ cause: "weather", agent: "wind" })),
    ...item([article(3)], extraction({ place: { city: "Wichita", region: "KS", country: "US" } }), wichita),
    ...item([article(4)], extraction({ date: "2026-12-03" })),
  ]);
  assert.equal(clusters.length, 4);
});

test("unplaced stories join on the same city and country, and a cluster's counts are the largest it was given", () => {
  const unplaced: GeoResult = { confidence: "none", candidates: [], reason: "no match" };
  const clusters = clusterExtractions([
    ...item([article(1)], extraction({ place: { city: "Smallville", country: "US" }, customers: null, duration_min: 90 }), unplaced),
    ...item([article(2)], extraction({ place: { city: "smallville", country: "US" }, customers: 120, duration_min: undefined }), unplaced),
    ...item([article(3)], extraction({ place: { city: "Smallville", country: "CA" } }), unplaced),
  ]);
  assert.equal(clusters.length, 2);
  const us = clusters.find((c) => c.extraction.place.country === "US");
  assert.equal(us?.extraction.customers, 120);
  assert.equal(us?.extraction.duration_min, 90);
});

test("a cluster with no count anywhere keeps null when one story looked and absent when none did", () => {
  const [looked] = clusterExtractions([...item([article(1)], extraction({ customers: undefined })), ...item([article(2)], extraction({ customers: null }))]);
  assert.equal(looked?.extraction.customers, null);
  const [unchecked] = clusterExtractions(item([article(1)], extraction({ customers: undefined })));
  assert.equal("customers" in (unchecked?.extraction ?? {}), false);
});

function dataDirWithIncident(): string {
  const dir = mkdtempSync(join(tmpdir(), "oo-intake-"));
  mkdirSync(join(dir, "reference"), { recursive: true });
  for (const name of ["agents", "targets", "countries", "regions"]) {
    writeFileSync(join(dir, "reference", `${name}.json`), readFileSync(new URL(`../../../data/reference/${name}.json`, import.meta.url)));
  }
  mkdirSync(join(dir, "incidents", "2026", "11"), { recursive: true });
  const incident = {
    id: "20261130-aaaaaa",
    status: "published",
    date: "2026-11-30",
    date_precision: "day",
    title: "Squirrel causes outage near Topeka",
    cause: "animal",
    agent: "squirrel",
    place: { city: "Silver Lake", region: "KS", country: "US" },
    // About 20 km west of Topeka.
    geo: { lat: 39.0989, lon: -95.8586, precision: "city", source: "geonames" },
    customers: 900,
    targets: [],
    fire: false,
    sources: [{ url: "https://old.example/squirrel", title: "Squirrel causes outage near Topeka", archive: { status: "N" } }],
    origin: "intake",
    updated: "2026-11-30T12:00:00Z",
  };
  writeFileSync(join(dir, "incidents", "2026", "11", "20261130-aaaaaa.json"), stableJson(incident));
  return dir;
}

test("distanceKm measures along the Earth's surface", () => {
  assert.ok(Math.abs(distanceKm(TOPEKA.lat, TOPEKA.lon, 39.0989, -95.8586) - 16.6) < 1.5);
  assert.equal(distanceKm(10, 20, 10, 20), 0);
});

test("a candidate 20 km and one day from a published squirrel outage lists it as a possible duplicate", () => {
  const index = buildPublishedIndex(dataDirWithIncident());
  const [c] = clusterExtractions(item([article(1)], extraction({ date: "2026-12-01" })));
  assert.ok(c);
  assert.deepEqual(findPossibleDuplicates(c, index), ["20261130-aaaaaa"]);
  assert.deepEqual(index.near(TOPEKA.lat, TOPEKA.lon, "2026-12-03", "animal"), [], "three days later is too far");
  assert.deepEqual(index.near(TOPEKA.lat, TOPEKA.lon, "2026-12-01", "weather"), [], "another cause is no duplicate");
  assert.deepEqual(index.near(40.0, -95.67804, "2026-12-01", "animal"), [], "100 km north is too far");
});

const queueItem = (articles: Article[], over: Partial<QueueItem> = {}): QueueItem => ({
  qid: qidFor(articles[0]?.canonical ?? ""),
  created: "2026-12-02T12:00:00Z",
  articles: articles.map((a) => ({ url: a.url, canonical: a.canonical, title: a.title, publisher: a.domain, ...(a.published ? { published: a.published } : {}), via: a.via })),
  extraction: extraction(),
  geocode: { confidence: "high", geo: topeka.geo, candidates: [] },
  possible_duplicates: [],
  flags: [],
  ...over,
});
const queueFiles = (dir: string) => readdirSync(join(dir, "queue")).sort();

test("qidFor is q- and the first 10 hex digits of the first link's SHA-1", () => {
  assert.match(qidFor("https://news1.example/story"), /^q-[0-9a-f]{10}$/);
  assert.equal(qidFor("https://news1.example/story"), qidFor("https://news1.example/story"));
  assert.notEqual(qidFor("https://news1.example/story"), qidFor("https://news2.example/story"));
});

test("writeQueueItem writes a valid file, then says exists for the same item and changes nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oo-queue-"));
  const q = queueItem([article(1), article(2)]);
  assert.equal(await writeQueueItem(q, dir), "written");
  const file = join(dir, "queue", `${q.qid}.json`);
  const first = readFileSync(file, "utf8");
  assert.equal(first, stableJson(q));
  QueueItemSchema.parse(JSON.parse(first));
  assert.equal(await writeQueueItem(q, dir), "exists");
  assert.equal(readFileSync(file, "utf8"), first);
  assert.deepEqual(queueFiles(dir), [`${q.qid}.json`]);
});

test("a later story of the same outage joins the open queue item, with its link and the higher count", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oo-queue-"));
  const first = queueItem([article(1)]);
  await writeQueueItem(first, dir);
  const later = queueItem([article(5, { published: "2026-12-02T08:00:00Z" })], { extraction: extraction({ customers: 6500 }) });
  assert.equal(await writeQueueItem(later, dir), "updated");
  assert.deepEqual(queueFiles(dir), [`${first.qid}.json`]);
  const merged = QueueItemSchema.parse(JSON.parse(readFileSync(join(dir, "queue", `${first.qid}.json`), "utf8")));
  assert.deepEqual(
    merged.articles.map((a) => a.canonical),
    ["https://news1.example/story", "https://news5.example/story"],
  );
  assert.equal(merged.extraction.customers, 6500);
  assert.equal(merged.created, first.created);
});

test("an outage elsewhere or of another cause gets its own queue item", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oo-queue-"));
  await writeQueueItem(queueItem([article(1)]), dir);
  assert.equal(await writeQueueItem(queueItem([article(2)], { extraction: extraction({ cause: "weather", agent: "wind" }) }), dir), "written");
  const wichita = { lat: 37.69224, lon: -97.33754, precision: "city" as const, source: "geonames" as const, geonames_id: 4281730 };
  const elsewhere = queueItem([article(3)], { extraction: extraction({ place: { city: "Wichita", region: "KS", country: "US" } }), geocode: { confidence: "high", geo: wichita, candidates: [] } });
  assert.equal(await writeQueueItem(elsewhere, dir), "written");
  assert.equal(queueFiles(dir).length, 3);
});

// ---- npm run intake end to end (T3.5): recorded GDELT rows, the fake model and the mini gazetteer ----

const reference = loadReference(fileURLToPath(new URL("../../../data/reference/", import.meta.url)));
const miniGazetteer = loadGazetteer(fileURLToPath(new URL("./fixtures/geonames-mini/", import.meta.url)), reference.regions);
const OMAHA_ID = 5074472;
const gdeltRow = (n: number, title: string, seendate: string) => ({
  url: `https://news${n}.example/story-${n}`,
  title,
  seendate,
  domain: `news${n}.example`,
  language: "English",
  sourcecountry: "United States",
});
const copies = [
  gdeltRow(1, "Squirrel knocks out power to 4,000 in Omaha", "20261201T100000Z"),
  gdeltRow(2, "Squirrel knocks out power to 4,000 in Omaha", "20261201T120000Z"),
  gdeltRow(3, "Squirrel knocks out power to 4,000 in Omaha", "20261201T140000Z"),
];
const followUp = gdeltRow(4, "Omaha power back after squirrel outage left 6,500 customers dark", "20261201T160000Z");
const answer = (over: Partial<Extraction> = {}): Extraction =>
  extraction({ place: { city: "Omaha", region: "NE", country: "US" }, duration_min: null, evidence: ["A squirrel got into a substation"], ...over });
const storyText = "A squirrel got into a substation in Omaha on Tuesday and knocked out power to thousands of customers; crews had it back by noon. ".repeat(3);

const runConfig = (maxArticlesPerRun = 50): IntakeConfig => ({
  siteUrl: "https://example.org/",
  windowOverlapHours: 1,
  gdelt: { minIntervalSeconds: 5, retryAfterSeconds: 20, queries: [{ name: "gdelt-us", query: "q-us" }] },
  feeds: [],
  extraction: { model: "claude-sonnet-5-5", effort: "low", maxArticlesPerRun },
});
const runWindow = { since: new Date("2026-12-01T06:00:00Z"), until: new Date("2026-12-01T18:00:00Z"), now: new Date("2026-12-01T18:00:05Z") };
function runDeps(rows: unknown[], llm: LlmClient, over: Partial<RunDeps> = {}): RunDeps {
  return {
    config: runConfig(),
    rules: loadIntakeRules(),
    http: { gdelt: async () => new Response(JSON.stringify({ articles: rows })), feeds: async () => new Response("") },
    llm,
    ref: reference,
    gazetteer: () => miniGazetteer,
    overrides: [],
    fetchText: async () => storyText,
    ...over,
  };
}
/** A data folder with the reference lists and, if given, published incidents. */
function dataDir(...incidents: Record<string, unknown>[]): string {
  const dir = mkdtempSync(join(tmpdir(), "oo-run-"));
  mkdirSync(join(dir, "reference"), { recursive: true });
  for (const name of ["agents", "targets", "countries", "regions"]) {
    writeFileSync(join(dir, "reference", `${name}.json`), readFileSync(new URL(`../../../data/reference/${name}.json`, import.meta.url)));
  }
  for (const i of incidents) {
    const [y = "", m = ""] = String(i.date).split("-");
    mkdirSync(join(dir, "incidents", y, m), { recursive: true });
    writeFileSync(join(dir, "incidents", y, m, `${String(i.id)}.json`), stableJson(i));
  }
  return dir;
}
/** Every queue and rejected file with its bytes. */
const snapshot = (dir: string) =>
  ["queue", "rejected"].flatMap((sub) =>
    existsSync(join(dir, sub))
      ? readdirSync(join(dir, sub))
          .sort()
          .map((f) => [`${sub}/${f}`, readFileSync(join(dir, sub, f), "utf8")])
      : [],
  );
const onlyQueueItem = (dir: string): QueueItem => {
  const names = readdirSync(join(dir, "queue"));
  assert.equal(names.length, 1, `one queue file, got ${names.join(", ")}`);
  return QueueItemSchema.parse(JSON.parse(readFileSync(join(dir, "queue", names[0] as string), "utf8")));
};

test("three syndicated copies plus a follow-up (4,000 then 6,500 customers) make one queue item with four articles and customers 6,500", async () => {
  const dir = dataDir();
  const llm = new FakeLlm([answer({ customers: 4000 }), answer({ customers: 6500 })]);
  const report = await runIntake({ ...runWindow, dataDir: dir }, runDeps([...copies, followUp], llm));
  const tokens = { input: 2000, output: 200, cacheRead: 0, cacheWrite: 0 };
  assert.deepEqual(
    { ...report, errors: report.errors.length },
    { articles: 4, fresh: 4, prefiltered: 0, groups: 2, extracted: 2, notOutage: 0, queued: 1, updated: 0, capped: 0, errors: 0, tokens },
  );
  assert.equal(llm.calls.length, 2, "the three copies are read once");
  const q = onlyQueueItem(dir);
  assert.equal(q.qid, qidFor("https://news1.example/story-1"));
  assert.deepEqual(
    q.articles.map((a) => a.canonical),
    [1, 2, 3, 4].map((n) => `https://news${n}.example/story-${n}`),
  );
  assert.equal(q.extraction.customers, 6500);
  assert.equal(q.geocode.confidence, "high");
  assert.equal(q.geocode.geo?.geonames_id, OMAHA_ID);
  assert.deepEqual(q.flags, []);
  assert.equal(q.created, "2026-12-01T18:00:05Z");
  const line = JSON.parse(readFileSync(join(dir, "runs", "2026-12.jsonl"), "utf8"));
  assert.deepEqual([line.extracted, line.queued, line.tokens, line.model], [2, 1, tokens, "claude-sonnet-5-5"]);
});

test("the same window run twice: the second run queues 0 and updates 0, and no file changes", async () => {
  const dir = dataDir();
  await runIntake({ ...runWindow, dataDir: dir }, runDeps([...copies, followUp], new FakeLlm([answer({ customers: 4000 }), answer({ customers: 6500 })])));
  const before = snapshot(dir);
  const again = new FakeLlm([]);
  const report = await runIntake({ ...runWindow, dataDir: dir, now: new Date("2026-12-01T18:30:00Z") }, runDeps([...copies, followUp], again));
  assert.deepEqual([report.fresh, report.extracted, report.queued, report.updated], [0, 0, 0, 0]);
  assert.equal(again.calls.length, 0);
  assert.deepEqual(snapshot(dir), before);
});

test("a non-outage writes a rejected line, and the next run skips it", async () => {
  const dir = dataDir();
  const rows = [gdeltRow(7, "Council weighs power outage plan for winter storms in Omaha", "20261201T110000Z")];
  const report = await runIntake({ ...runWindow, dataDir: dir }, runDeps(rows, new FakeLlm([answer({ is_power_outage: false })])));
  assert.deepEqual([report.notOutage, report.queued], [1, 0]);
  assert.equal(existsSync(join(dir, "queue")), false);
  const lines = readFileSync(join(dir, "rejected", "2026-12.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.deepEqual(lines, [
    { canonical: "https://news7.example/story-7", url: "https://news7.example/story-7", title: "Council weighs power outage plan for winter storms in Omaha", reason: "model:not_outage", at: "2026-12-01T18:00:05Z" },
  ]);
  const next = new FakeLlm([]);
  const second = await runIntake({ ...runWindow, dataDir: dir }, runDeps(rows, next));
  assert.equal(second.fresh, 0);
  assert.equal(next.calls.length, 0);
});

test("a candidate 20 km and one day from a published squirrel outage lists that incident in possible_duplicates", async () => {
  const published = {
    id: "20261130-bbbbbb",
    status: "published",
    date: "2026-11-30",
    date_precision: "day",
    title: "Squirrel outage south of Omaha",
    cause: "animal",
    agent: "squirrel",
    place: { city: "Papillion", region: "NE", country: "US" },
    geo: { lat: 41.08, lon: -95.94, precision: "city", source: "geonames" },
    targets: [],
    fire: false,
    sources: [{ url: "https://old.example/squirrel", title: "Squirrel outage south of Omaha", archive: { status: "N" } }],
    origin: "intake",
    updated: "2026-11-30T12:00:00Z",
  };
  const dir = dataDir(published);
  await runIntake({ ...runWindow, dataDir: dir }, runDeps(copies, new FakeLlm([answer()])));
  assert.deepEqual(onlyQueueItem(dir).possible_duplicates, ["20261130-bbbbbb"]);
});

test("an ambiguous place gets the flag geocode_ambiguous; a story read from its headline alone says so", async () => {
  const dir = dataDir();
  const deps = runDeps(copies, new FakeLlm([answer({ place: { city: "Springfield", country: "US" } })]), { fetchText: async () => undefined });
  await runIntake({ ...runWindow, dataDir: dir }, deps);
  const q = onlyQueueItem(dir);
  assert.equal(q.geocode.confidence, "medium");
  assert.equal(q.geocode.candidates.length, 2);
  assert.deepEqual(q.flags, ["geocode_ambiguous", "headline_only"]);
});

test("maxArticlesPerRun caps the stories read; the rest stay unseen for a later run, and the cap is counted", async () => {
  const dir = dataDir();
  const deps = { ...runDeps([...copies, followUp], new FakeLlm([answer()])), config: runConfig(1) };
  const report = await runIntake({ ...runWindow, dataDir: dir }, deps);
  assert.deepEqual([report.groups, report.extracted, report.capped], [2, 1, 1]);
  const seen = await loadSeen(dir);
  assert.equal(seen.has("https://news1.example/story-1"), true);
  assert.equal(seen.has("https://news4.example/story-4"), false);
});

test("a story the model can't read is an error with its url and stays unseen; a bad key stops the run", async () => {
  const dir = dataDir();
  const report = await runIntake({ ...runWindow, dataDir: dir }, runDeps([...copies, followUp], new FakeLlm([answer(), undefined, undefined])));
  assert.deepEqual(
    report.errors.map((e) => e.url),
    ["https://news4.example/story-4"],
  );
  assert.equal(report.queued, 1);
  assert.equal((await loadSeen(dir)).has("https://news4.example/story-4"), false);

  const other = dataDir();
  const badKey = new FakeLlm([new LlmError("Claude API 401: invalid x-api-key", { fatal: true }), answer()]);
  const stopped = await runIntake({ ...runWindow, dataDir: other }, runDeps([...copies, followUp], badKey));
  assert.equal(badKey.calls.length, 1);
  assert.match(stopped.stopped ?? "", /401/);
  assert.equal(existsSync(join(other, "queue")), false);
  assert.match(readFileSync(join(other, "runs", "2026-12.jsonl"), "utf8"), /"stopped":"[^"]*401/);
});

test("a dry run reads and reports but writes nothing", async () => {
  const dir = dataDir();
  const report = await runIntake({ ...runWindow, dataDir: dir, dryRun: true }, runDeps([...copies, followUp], new FakeLlm([answer(), answer({ customers: 6500 })])));
  assert.deepEqual([report.extracted, report.queued], [2, 1]);
  for (const sub of ["queue", "rejected", "runs"]) assert.equal(existsSync(join(dir, sub)), false, sub);
});

test("loadSeen counts a queue item's links as seen, its url as well as its canonical", async () => {
  const dir = dataDir();
  mkdirSync(join(dir, "queue"));
  const q = {
    qid: qidFor("https://old.example/a"),
    created: "2026-12-01T00:00:00Z",
    articles: [{ url: "https://old.example/a/?id=7", canonical: "https://old.example/a", title: "Old story", via: "lead" }],
    extraction: answer(),
    geocode: { confidence: "none", candidates: [] },
    possible_duplicates: [],
    flags: [],
  };
  writeFileSync(join(dir, "queue", `${q.qid}.json`), stableJson(q));
  const seen = await loadSeen(dir);
  assert.equal(seen.has("https://old.example/a"), true);
  assert.equal(seen.has("https://old.example/a?id=7"), true);
});
