import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadReference, makeIncidentSchema } from "@oo/schema";
import type { QueueItem } from "@oo/schema";
import { stableJson } from "@oo/pipeline/json";
import { canonicalUrl } from "@oo/pipeline/intake/canonical";
import { qidFor } from "@oo/pipeline/intake/queue";
import { draftIncident } from "../shared/input.ts";
import { StoreError, makeStore, versionOf } from "../server/store.ts";

const refDir = fileURLToPath(new URL("../../../data/reference/", import.meta.url));
const ref = loadReference(refDir);
const now = new Date("2026-12-03T10:00:00Z");
const OMAHA = { lat: 41.25626, lon: -95.94043 };

const item = (n: number, over: Partial<QueueItem> = {}): QueueItem => {
  const canonical = `https://news${n}.example/story-${n}`;
  return {
    qid: qidFor(canonical),
    created: "2026-12-02T06:23:00Z",
    articles: [
      { url: canonical, canonical, title: `Squirrel knocks out power in Omaha (${n})`, publisher: `news${n}.example`, published: "2026-12-01T12:00:00Z", via: "gdelt" },
      { url: `https://copy${n}.example/x`, canonical: `https://copy${n}.example/x`, title: `Squirrel knocks out power in Omaha (${n})`, via: "rss" },
    ],
    extraction: {
      is_power_outage: true,
      cause: "animal",
      agent: "squirrel",
      date: "2026-12-01",
      date_basis: "text",
      place: { city: "Omaha", region: "NE", country: "US" },
      customers: 4000,
      duration_min: null,
      targets: [],
      fire: false,
      confidence: 0.9,
      evidence: [],
    },
    geocode: { confidence: "high", geo: { ...OMAHA, precision: "city", source: "geonames", geonames_id: 5074472 }, candidates: [] },
    possible_duplicates: [],
    flags: [],
    ...over,
  };
};

/** A published incident near Omaha, its one source already saved in the Wayback Machine. */
const incident = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  status: "published",
  date: "2026-12-01",
  date_precision: "day",
  title: "Squirrel outage in Omaha",
  cause: "animal",
  agent: "squirrel",
  place: { city: "Omaha", region: "NE", country: "US" },
  geo: { ...OMAHA, precision: "city", source: "geonames" },
  customers: 3000,
  duration_min: 45,
  targets: [],
  fire: false,
  sources: [
    {
      url: "https://old.example/omaha?id=7",
      title: "Squirrel outage in Omaha",
      archive: { status: "Y", url: "https://web.archive.org/web/20261202000000/https://old.example/omaha?id=7", checked: "2026-12-02T00:00:00Z" },
    },
  ],
  origin: "intake",
  reviewed_by: "Ann",
  added: "2026-12-02T10:00:00Z",
  updated: "2026-12-02T10:00:00Z",
  ...over,
});

function dataDir(items: QueueItem[], incidents: Record<string, unknown>[]): string {
  const dir = mkdtempSync(join(tmpdir(), "oo-merge-"));
  mkdirSync(join(dir, "reference"));
  for (const name of ["agents", "targets", "countries", "regions"]) writeFileSync(join(dir, "reference", `${name}.json`), readFileSync(join(refDir, `${name}.json`)));
  mkdirSync(join(dir, "queue"));
  for (const q of items) writeFileSync(join(dir, "queue", `${q.qid}.json`), stableJson(q));
  for (const i of incidents) {
    const [y, m] = String(i.date).split("-");
    mkdirSync(join(dir, "incidents", y ?? "", m ?? ""), { recursive: true });
    writeFileSync(join(dir, "incidents", y ?? "", m ?? "", `${String(i.id)}.json`), stableJson(i));
  }
  return dir;
}
const incidentFile = (dir: string, id: string) => join(dir, "incidents", "2026", "12", `${id}.json`);
const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const jsonl = (file: string) =>
  readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));

test("a merge adds the item's new articles as sources, keeps the old sources' archive and the larger counts, and logs it", async () => {
  // Links with the canonical intake stores (canonicalUrl). The first article is the published story with a tracking
  // parameter, so it is the same link; the last is the story under www., which intake counts as another link.
  const link = (url: string) => ({ url, canonical: canonicalUrl(url) });
  const q = item(1, {
    articles: [
      { ...link("https://old.example/omaha?id=7&utm_source=x"), title: "Squirrel outage in Omaha", via: "rss" },
      { ...link("https://news1.example/story-1"), title: "Power back after Omaha squirrel outage", publisher: "news1.example", published: "2026-12-01T18:00:00Z", via: "gdelt" },
      { ...link("https://news2.example/b"), title: "Omaha outage: 4,000 lost power", via: "gdelt" },
      { ...link("https://www.old.example/omaha?id=7"), title: "Squirrel outage in Omaha", via: "rss" },
    ],
  });
  assert.equal(q.articles[0]?.canonical, "https://old.example/omaha?id=7");
  const dir = dataDir([q], [incident("20261201-aaaaaa")]);
  const store = makeStore(dir);
  assert.equal(await store.merge(q.qid, "20261201-aaaaaa", "Bea", { now, seconds: 7, version: versionOf(stableJson(q)) }), "20261201-aaaaaa");
  const merged = makeIncidentSchema(ref).parse(read(incidentFile(dir, "20261201-aaaaaa")));
  assert.deepEqual(
    merged.sources.map((s) => s.url),
    ["https://old.example/omaha?id=7", "https://news1.example/story-1", "https://news2.example/b", "https://www.old.example/omaha?id=7"],
    "the published link with a tracking parameter isn't added twice; the www. copy is another link to intake, so it is",
  );
  assert.equal(merged.sources[0]?.archive?.status, "Y", "the existing source keeps its Wayback copy");
  assert.deepEqual(merged.sources[1], { url: "https://news1.example/story-1", title: "Power back after Omaha squirrel outage", publisher: "news1.example", published: "2026-12-01T18:00:00Z" });
  assert.equal(merged.customers, 4000, "the larger count");
  assert.equal(merged.duration_min, 45, "a number beats not reported");
  assert.equal(merged.updated, "2026-12-03T10:00:00Z");
  assert.equal(merged.added, "2026-12-02T10:00:00Z", "added never moves");
  assert.equal(merged.reviewed_by, "Ann", "the approval stays the first reviewer's");
  assert.equal(readFileSync(incidentFile(dir, "20261201-aaaaaa"), "utf8"), stableJson(merged));
  assert.equal(existsSync(join(dir, "queue", `${q.qid}.json`)), false);
  const [line] = jsonl(join(dir, "reviews", "2026-12.jsonl"));
  assert.deepEqual([line.decision, line.id, line.qid, line.reviewer, line.seconds, line.near], ["merge", "20261201-aaaaaa", q.qid, "Bea", 7, ["20261201-aaaaaa"]]);
  assert.equal(line.articles.length, 4);
});

test("counts merge as the larger number; a number beats not reported, and not reported beats not checked", async () => {
  const cases: [unknown, unknown, unknown][] = [
    [3000, 2000, 3000],
    [null, 2000, 2000],
    [undefined, null, null],
    [undefined, undefined, undefined],
  ];
  for (const [was, item_, expected] of cases) {
    const base = incident("20261201-bbbbbb");
    const target: Record<string, unknown> = { ...base, customers: was };
    if (was === undefined) delete target.customers;
    const q = item(2);
    const extraction: Record<string, unknown> = { ...q.extraction, customers: item_ };
    if (item_ === undefined) delete extraction.customers;
    const dir = dataDir([{ ...q, extraction: extraction as QueueItem["extraction"] }], [target]);
    await makeStore(dir).merge(q.qid, "20261201-bbbbbb", "Bea", { now });
    assert.equal(read(incidentFile(dir, "20261201-bbbbbb")).customers, expected, `${String(was)} and ${String(item_)}`);
  }
});

test("a merge into an archive row is refused, pointing to the overrides; so is one into a merged, retracted or missing incident", async () => {
  const q = item(3);
  const cs1 = incident("cs1-0042", { origin: "cs1", cs1_row: 43 });
  delete (cs1 as Record<string, unknown>).reviewed_by;
  const dir = dataDir([q], [cs1, incident("20261201-cccccc", { status: "merged", merged_into: "cs1-0042" }), incident("20261201-dddddd", { status: "retracted", retraction_reason: "not an outage" })]);
  const store = makeStore(dir);
  await assert.rejects(store.merge(q.qid, "cs1-0042", "Bea", { now }), (e: unknown) => e instanceof StoreError && e.status === 409 && /data\/overrides/.test(e.message));
  await assert.rejects(store.merge(q.qid, "20261201-cccccc", "Bea", { now }), (e: unknown) => e instanceof StoreError && e.status === 409 && /merged/.test(e.message));
  await assert.rejects(store.merge(q.qid, "20261201-dddddd", "Bea", { now }), (e: unknown) => e instanceof StoreError && e.status === 409 && /retracted/.test(e.message));
  await assert.rejects(store.merge(q.qid, "20261201-eeeeee", "Bea", { now }), (e: unknown) => e instanceof StoreError && e.status === 409);
  await assert.rejects(store.merge(q.qid, "../../x", "Bea", { now }), (e: unknown) => e instanceof StoreError && e.status === 400);
  assert.equal(existsSync(join(dir, "queue", `${q.qid}.json`)), true, "nothing changes");
  assert.equal(existsSync(join(dir, "reviews")), false);
});

test("a merge checks the card's version, and one retried after a failure partway writes nothing twice", async () => {
  const q = item(4);
  const dir = dataDir([q], [incident("20261201-ffffff")]);
  const store = makeStore(dir);
  await assert.rejects(store.merge(q.qid, "20261201-ffffff", "Bea", { now, version: "0123456789abcdef" }), (e: unknown) => e instanceof StoreError && e.status === 409);
  await store.merge(q.qid, "20261201-ffffff", "Bea", { now });
  const after = readFileSync(incidentFile(dir, "20261201-ffffff"), "utf8");
  // As if the queue file's removal had failed, and then the log too.
  writeFileSync(join(dir, "queue", `${q.qid}.json`), stableJson(q));
  await store.merge(q.qid, "20261201-ffffff", "Bea", { now: new Date("2026-12-03T11:00:00Z") });
  rmSync(join(dir, "reviews"), { recursive: true });
  writeFileSync(join(dir, "queue", `${q.qid}.json`), stableJson(q));
  await store.merge(q.qid, "20261201-ffffff", "Bea", { now: new Date("2026-12-03T11:00:00Z") });
  assert.equal(readFileSync(incidentFile(dir, "20261201-ffffff"), "utf8"), after, "the incident isn't touched again");
  assert.equal(jsonl(join(dir, "reviews", "2026-12.jsonl")).length, 1);
  assert.equal(existsSync(join(dir, "queue", `${q.qid}.json`)), false);
});

test("near lists published incidents within 50 km and 2 days, nearest first, with what the desk shows of each", async () => {
  const at = (id: string, lat: number, date = "2026-12-01", over: Record<string, unknown> = {}) => incident(id, { geo: { lat, lon: OMAHA.lon, precision: "city", source: "geonames" }, date, ...over });
  const dir = dataDir(
    [],
    [
      at("20261201-000003", 41.6), // about 38 km north
      at("20261201-000001", OMAHA.lat), // here
      at("20261130-000002", 41.4, "2026-11-30", { cause: "weather", agent: "wind" }), // about 16 km, a day before, another cause
      at("20261201-000004", 42.0), // about 83 km: too far
      at("20261128-000005", OMAHA.lat, "2026-11-28"), // three days before: too early
      at("20261201-000006", OMAHA.lat, "2026-12-01", { status: "merged", merged_into: "20261201-000001" }),
    ],
  );
  const near = await makeStore(dir).near(OMAHA.lat, OMAHA.lon, "2026-12-01");
  assert.deepEqual(
    near.map((n) => n.id),
    ["20261201-000001", "20261130-000002", "20261201-000003"],
  );
  assert.deepEqual(near[0], { id: "20261201-000001", km: 0, date: "2026-12-01", title: "Squirrel outage in Omaha", cause: "animal", agent: "squirrel", place: "Omaha, NE, US", customers: 3000, sources: 1 });
  assert.equal(near[2]?.km, 38.2);
  assert.deepEqual(
    (await makeStore(dir).near(OMAHA.lat, OMAHA.lon, "2026-12-01", "animal")).map((n) => n.id),
    ["20261201-000001", "20261201-000003"],
    "narrowed to one cause",
  );
});

test("a merge that didn't finish (its queue file is still there) is finished by the same merge, and refuses any other decision", async () => {
  const q = item(9);
  const dir = dataDir([q], [incident("20261201-aaaaaa"), incident("20261201-bbbbbb")]);
  const store = makeStore(dir);
  const queueFile = join(dir, "queue", `${q.qid}.json`);
  const refused = (e: unknown) => e instanceof StoreError && e.status === 409 && /already merged into 20261201-aaaaaa.*press M and pick 20261201-aaaaaa/.test(e.message);
  await store.merge(q.qid, "20261201-aaaaaa", "Bea", { now });
  const merged = readFileSync(incidentFile(dir, "20261201-aaaaaa"), "utf8");
  writeFileSync(queueFile, stableJson(q));
  await assert.rejects(store.approve(q.qid, draftIncident(q), "Bea", { now }), refused, "its articles are already the incident's sources");
  await assert.rejects(store.reject(q.qid, "duplicate", "Bea", { now }), refused);
  await assert.rejects(store.merge(q.qid, "20261201-bbbbbb", "Bea", { now }), refused);
  assert.equal(readFileSync(incidentFile(dir, "20261201-bbbbbb"), "utf8"), stableJson(incident("20261201-bbbbbb")));
  assert.equal(await store.merge(q.qid, "20261201-aaaaaa", "Bea", { now }), "20261201-aaaaaa");
  assert.equal(readFileSync(incidentFile(dir, "20261201-aaaaaa"), "utf8"), merged, "nothing added twice");
  assert.equal(existsSync(queueFile), false);
  assert.equal(jsonl(join(dir, "reviews", "2026-12.jsonl")).length, 1);
});

test("a merge undone by hand, the incident put back without the card's articles, no longer counts", async () => {
  const q = item(12);
  const dir = dataDir([q], [incident("20261201-aaaaaa"), incident("20261201-bbbbbb")]);
  const store = makeStore(dir);
  const before = readFileSync(incidentFile(dir, "20261201-aaaaaa"), "utf8");
  await store.merge(q.qid, "20261201-aaaaaa", "Bea", { now });
  writeFileSync(incidentFile(dir, "20261201-aaaaaa"), before);
  writeFileSync(join(dir, "queue", `${q.qid}.json`), stableJson(q));
  assert.equal(await store.merge(q.qid, "20261201-bbbbbb", "Bea", { now }), "20261201-bbbbbb", "the reviewer's second thought goes through");
});

test("an unfinished merge still counts after intake adds a story to the card: only the same merge finishes it", async () => {
  const q = item(13);
  const dir = dataDir([q], [incident("20261201-aaaaaa"), incident("20261201-bbbbbb")]);
  const store = makeStore(dir);
  const queueFile = join(dir, "queue", `${q.qid}.json`);
  await store.merge(q.qid, "20261201-aaaaaa", "Bea", { now });
  // The queue file stayed (a lock, a stop), and the next intake run added a later story of the same outage to it.
  const grown = { ...q, articles: [...q.articles, { url: "https://late.example/follow-up", canonical: "https://late.example/follow-up", title: "Power back in Omaha", via: "rss" as const }] };
  writeFileSync(queueFile, stableJson(grown));
  const refused = (e: unknown) => e instanceof StoreError && e.status === 409 && /already merged into 20261201-aaaaaa/.test(e.message);
  await assert.rejects(store.approve(q.qid, draftIncident(grown), "Bea", { now }), refused, "a second incident would repeat the merged stories");
  await assert.rejects(store.reject(q.qid, "duplicate", "Bea", { now }), refused);
  await assert.rejects(store.merge(q.qid, "20261201-bbbbbb", "Bea", { now }), refused);
  assert.equal(await store.merge(q.qid, "20261201-aaaaaa", "Bea", { now }), "20261201-aaaaaa");
  const sources = (JSON.parse(readFileSync(incidentFile(dir, "20261201-aaaaaa"), "utf8")) as { sources: { url: string }[] }).sources.map((s) => s.url);
  assert.ok(sources.includes("https://late.example/follow-up"), "finishing the merge adds the later story too");
});

test("the 409 for an unfinished decision says how to finish it, never to delete an incident, and how to undo a merge or a reject", async () => {
  const [a, m, r] = [item(14), item(15), item(16)];
  const dir = dataDir([a, m, r], [incident("20261201-aaaaaa")]);
  const store = makeStore(dir);
  const again = (q: QueueItem) => writeFileSync(join(dir, "queue", `${q.qid}.json`), stableJson(q));
  const message = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      return (e as Error).message;
    }
    return "";
  };
  // An approval is kept, or retracted later: other review lines, queue items and the site may name its incident.
  const id = await store.approve(a.qid, draftIncident(a), "Bea", { now });
  again(a);
  const approved = await message(store.reject(a.qid, "duplicate", "Bea", { now }));
  assert.match(approved, new RegExp(`To keep it, delete data/queue/${a.qid}\\.json \\(its incident is published\\)\\. `));
  assert.doesNotMatch(approved, /approve it again/, "an edited approval can't be made again the same way");
  assert.match(approved, /incident files are never deleted.*A wrong approval is retracted instead/);
  assert.doesNotMatch(approved, new RegExp(`delete its incident|${id}\\.json`));
  // A merge is undone by taking out what it added, never by git restore, which would also take out other merges.
  await store.merge(m.qid, "20261201-aaaaaa", "Bea", { now });
  again(m);
  const merged = await message(store.approve(m.qid, draftIncident(m), "Bea", { now }));
  assert.ok(
    merged.endsWith(
      "To undo it instead, put data/incidents/2026/12/20261201-aaaaaa.json back as it was before this merge: take out the sources it added (among the card's links: https://news15.example/story-15, https://copy15.example/x), and if the merge raised its customers or duration_min, put them back. Its review line can stay: the next decision's line wins.",
    ),
    merged,
  );
  assert.doesNotMatch(merged, /git restore/);
  await store.reject(r.qid, "not_outage", "Bea", { now });
  again(r);
  assert.ok((await message(store.approve(r.qid, draftIncident(r), "Bea", { now }))).endsWith(`To undo it instead, take the lines for ${r.qid} out of data/rejected/2026-12.jsonl. Its review line can stay: the next decision's line wins.`));
});

test("a merge undone by hand and made again into the same incident logs a second line, which wins", async () => {
  const q = item(17);
  const dir = dataDir([q], [incident("20261201-aaaaaa")]);
  const store = makeStore(dir);
  const before = readFileSync(incidentFile(dir, "20261201-aaaaaa"), "utf8");
  await store.merge(q.qid, "20261201-aaaaaa", "Bea", { now, seconds: 4 });
  writeFileSync(incidentFile(dir, "20261201-aaaaaa"), before);
  writeFileSync(join(dir, "queue", `${q.qid}.json`), stableJson(q));
  await store.merge(q.qid, "20261201-aaaaaa", "Bea", { now: new Date("2026-12-03T11:00:00Z"), seconds: 6 });
  assert.deepEqual(
    jsonl(join(dir, "reviews", "2026-12.jsonl")).map((l) => [l.decision, l.id, l.seconds]),
    [
      ["merge", "20261201-aaaaaa", 4],
      ["merge", "20261201-aaaaaa", 6],
    ],
  );
});
