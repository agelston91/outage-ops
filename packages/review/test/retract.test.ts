// T4.4: corrections and retractions of published incidents at the desk. An intake incident's file is edited; an
// archive row changes only through data/overrides/corrections.csv, with the migration run by the desk itself.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { IncidentInput } from "@oo/schema";
import { buildSiteData } from "@oo/pipeline/build/site-data";
import { migrateCs1 } from "@oo/pipeline/cs1/migrate";
import { stableJson } from "@oo/pipeline/json";
import { StoreError, makeStore } from "../server/store.ts";

const refDir = fileURLToPath(new URL("../../../data/reference/", import.meta.url));
const fixtures = fileURLToPath(new URL("../../pipeline/test/fixtures/", import.meta.url));
const now = new Date("2026-12-03T10:00:00Z");
const OMAHA = { lat: 41.25626, lon: -95.94043 };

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
  sources: [{ url: "https://old.example/omaha?id=7", title: "Squirrel outage in Omaha" }],
  origin: "intake",
  reviewed_by: "Ann",
  added: "2026-12-02T10:00:00Z",
  updated: "2026-12-02T10:00:00Z",
  ...over,
});
/** The fields the desk edits: an incident without what only the desk or the migration sets. */
const inputOf = (i: Record<string, unknown>): IncidentInput => {
  const { id: _id, status: _s, origin: _o, added: _a, updated: _u, reviewed_by: _r, merged_into: _m, retraction_reason: _rr, cs1_row: _c, ...rest } = i;
  return rest as IncidentInput;
};
function dataDir(incidents: Record<string, unknown>[]): string {
  const dir = mkdtempSync(join(tmpdir(), "oo-fix-"));
  mkdirSync(join(dir, "reference"));
  for (const name of ["agents", "targets", "countries", "regions"]) writeFileSync(join(dir, "reference", `${name}.json`), readFileSync(join(refDir, `${name}.json`)));
  for (const i of incidents) {
    const [y = "", m = ""] = String(i.date).split("-");
    mkdirSync(join(dir, "incidents", y, m), { recursive: true });
    writeFileSync(join(dir, "incidents", y, m, `${String(i.id)}.json`), stableJson(i));
  }
  return dir;
}
const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const reviewLines = (dir: string) =>
  readFileSync(join(dir, "reviews", "2026-12.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
const refused = (status: number, pattern: RegExp) => (e: unknown) => e instanceof StoreError && e.status === status && pattern.test(e.message);

test("retract takes an intake incident off the map: the build lists it in retracted.json, and a retract line is logged", async () => {
  const id = "20261201-a1b2c3";
  const dir = dataDir([incident(id)]);
  const store = makeStore(dir);
  const reason = "Not an outage report: the story was about a TV blackout.";
  await store.retract(id, reason, "Bea", { now, seconds: 12 });
  const file = read(join(dir, "incidents", "2026", "12", `${id}.json`));
  assert.deepEqual([file.status, file.retraction_reason, file.updated, file.added], ["retracted", reason, "2026-12-03T10:00:00Z", "2026-12-02T10:00:00Z"]);
  assert.deepEqual(reviewLines(dir), [{ at: "2026-12-03T10:00:00Z", reviewer: "Bea", decision: "retract", id, reason, seconds: 12 }]);

  const out = mkdtempSync(join(tmpdir(), "oo-fix-site-"));
  await buildSiteData({ dataDir: dir, outDir: out, now, referenceDir: join(dir, "reference") });
  const years = readdirSync(join(out, "years"))
    .map((f) => readFileSync(join(out, "years", f), "utf8"))
    .join("\n");
  assert.ok(!years.includes(id), "off the map");
  assert.deepEqual(
    (JSON.parse(readFileSync(join(out, "retracted.json"), "utf8")) as { id: string }[]).map((r) => r.id),
    [id],
  );

  await assert.rejects(store.retract(id, "again", "Bea", { now }), refused(409, /is retracted/));
  await assert.rejects(store.retract("20261201-ffffff", "x", "Bea", { now }), refused(404, /not an incident/));
  await assert.rejects(store.retract(id, "  ", "Bea", { now }), refused(400, /a reason/));
});

test("correct changes an intake incident's fields, keeps its id and added, sets updated, logs a correct line, and a date in another month moves its file", async () => {
  const id = "20261201-c0ffee";
  const dir = dataDir([incident(id)]);
  const store = makeStore(dir);
  const december = join(dir, "incidents", "2026", "12", `${id}.json`);
  assert.deepEqual(await store.correct(id, { ...inputOf(incident(id)), customers: 5000 }, "Bea", { now }), ["customers"]);
  const fixed = read(december);
  assert.deepEqual([fixed.customers, fixed.updated, fixed.id, fixed.added, fixed.reviewed_by], [5000, "2026-12-03T10:00:00Z", id, "2026-12-02T10:00:00Z", "Ann"]);
  assert.deepEqual(reviewLines(dir).at(-1), { at: "2026-12-03T10:00:00Z", reviewer: "Bea", decision: "correct", id, changed: ["customers"] });
  await assert.rejects(store.correct(id, inputOf(fixed), "Bea", { now }), refused(400, /nothing to correct/));
  await assert.rejects(store.correct(id, { ...inputOf(fixed), cause: "squirrel" } as unknown as IncidentInput, "Bea", { now }), refused(400, /isn't valid/));

  await store.correct(id, { ...inputOf(fixed), date: "2026-11-30" }, "Bea", { now: new Date("2026-12-03T11:00:00Z") });
  assert.equal(existsSync(december), false, "the file follows its date");
  assert.equal(read(join(dir, "incidents", "2026", "11", `${id}.json`)).date, "2026-11-30");
  assert.deepEqual(
    (await store.search(id)).map((h) => h.id),
    [id],
  );
});

test("search finds published incidents by id or by every word of the headline, newest first", async () => {
  const dir = dataDir([
    incident("20261201-aaaa01", { title: "Squirrel outage in Omaha" }),
    incident("20261130-aaaa02", { date: "2026-11-30", title: "Another squirrel cuts power to Omaha" }),
    incident("20261129-aaaa03", { date: "2026-11-29", title: "Storm in Lincoln", status: "retracted", retraction_reason: "no" }),
  ]);
  const store = makeStore(dir);
  assert.deepEqual(
    (await store.search("squirrel omaha")).map((h) => h.id),
    ["20261201-aaaa01", "20261130-aaaa02"],
  );
  assert.deepEqual(
    (await store.search("lincoln")).map((h) => h.id),
    [],
    "a retracted incident isn't offered",
  );
  assert.deepEqual(
    (await store.search("20261130-aaaa02")).map((h) => h.title),
    ["Another squirrel cuts power to Omaha"],
  );
});

/** Thirty real archive rows, migrated as npm run migrate:cs1 does, and a desk that runs the same migration. */
async function archiveData() {
  const dir = dataDir([]);
  mkdirSync(join(dir, "overrides"));
  writeFileSync(join(dir, "overrides", "geocode.csv"), "city,region,country,lat,lon,precision,note\n");
  const migrate = async () => {
    await migrateCs1({
      csvPath: join(fixtures, "cs1-30.csv"),
      dataDir: dir,
      referenceDir: join(dir, "reference"),
      geonamesDir: join(fixtures, "geonames-cs1-30"),
      overridesPath: join(dir, "overrides", "geocode.csv"),
      correctionsPath: join(dir, "overrides", "corrections.csv"),
      archivePath: join(dir, "overrides", "archive.csv"),
      reportPath: join(dir, "migration-report.md"),
    });
  };
  await migrate();
  return { dir, store: makeStore(dir, join(dir, "reference"), { migrate }) };
}

test("an archive row is corrected and retracted only through corrections.csv, with the migration run by the desk", async () => {
  const { dir, store } = await archiveData();
  const row1 = join(dir, "incidents", "2020", "11", "cs1-0001.json");
  const story = "https://example.com/columbia-outage";
  const note = "the utility counted 1,500 customers";
  assert.deepEqual(await store.correct("cs1-0001", { ...inputOf(read(row1)), customers: 1500 }, "Bea", { now, source: story, note }), ["customers"]);
  assert.equal(readFileSync(join(dir, "overrides", "corrections.csv"), "utf8"), `cs1_row,field,value,source,note,time\n1,customers,1500,${story},"${note}",2026-12-03T10:00:00Z\n`);
  const fixed = read(row1);
  assert.deepEqual([fixed.customers, fixed.updated], [1500, "2026-12-03T10:00:00Z"]);
  assert.match(fixed.notes, /Corrected from the source: the utility counted 1,500 customers$/);
  assert.deepEqual(reviewLines(dir).at(-1), { at: "2026-12-03T10:00:00Z", reviewer: "Bea", decision: "correct", id: "cs1-0001", changed: ["customers"] });

  // Only the facts an override line takes, each with the story that shows it.
  await assert.rejects(store.correct("cs1-0001", { ...inputOf(fixed), title: "Another headline" }, "Bea", { now, source: story, note }), refused(400, /title/));
  await assert.rejects(store.correct("cs1-0001", { ...inputOf(fixed), customers: 1600 }, "Bea", { now }), refused(400, /source/));

  // The Bangor row its duplicate merged into: retracted, and the duplicate, the same story, with it.
  await store.retract("cs1-0018", "Not an outage report: a drill.", "Bea", { now });
  assert.match(readFileSync(join(dir, "overrides", "corrections.csv"), "utf8"), /\n18,retract,Not an outage report: a drill\.,,,2026-12-03T10:00:00Z\n$/);
  const bangor = read(join(dir, "incidents", "2019", "01", "cs1-0018.json"));
  assert.deepEqual([bangor.status, bangor.retraction_reason], ["retracted", "Not an outage report: a drill."]);
  const duplicate = read(join(dir, "incidents", "2019", "01", "cs1-0020.json"));
  assert.deepEqual([duplicate.status, duplicate.retraction_reason], ["retracted", "Not an outage report: a drill."]);
  assert.deepEqual(reviewLines(dir).at(-1), { at: "2026-12-03T10:00:00Z", reviewer: "Bea", decision: "retract", id: "cs1-0018", reason: "Not an outage report: a drill." });
});
