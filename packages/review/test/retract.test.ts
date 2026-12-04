// T4.4: corrections and retractions of published incidents at the desk. An intake incident's file is edited; an
// archive row changes only through data/overrides/corrections.csv, with the migration run by the desk itself.
import assert from "node:assert/strict";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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
  return { dir, migrate, store: makeStore(dir, join(dir, "reference"), { migrate }) };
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

test("a correction counts any move of the pin, however short, and is refused once the file changed since the page opened it", async () => {
  const id = "20261201-0b0b0b";
  const dir = dataDir([incident(id)]);
  const store = makeStore(dir);
  const opened = await store.incident(id);
  assert.ok(opened);
  // 4 km north, to the substation: under the approve gate's 10 km, but a correction all the same.
  const moved = { ...inputOf(opened.incident), geo: { ...OMAHA, lat: OMAHA.lat + 0.036, precision: "point" as const, source: "manual" as const } };
  assert.deepEqual(await store.correct(id, moved, "Bea", { now, version: opened.version }), ["geo"]);
  await assert.rejects(store.correct(id, { ...moved, customers: 9 }, "Bea", { now, version: opened.version }), refused(409, /changed since the page opened it/));
  await assert.rejects(store.retract(id, "No.", "Bea", { now, version: opened.version }), refused(409, /changed since/));
});

const rowFiles = (dir: string) =>
  Object.fromEntries(
    readdirSync(join(dir, "incidents"), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && e.name.startsWith("cs1-"))
      .map((e) => [e.name, readFileSync(join(e.parentPath, e.name), "utf8")]),
  );

test("an archive fix that would change other rows, or whose migration fails partway, puts every row and corrections.csv back byte for byte", async () => {
  const { dir, migrate } = await archiveData();
  const before = rowFiles(dir);
  const fix = { now, source: "https://example.com/columbia-outage", note: "the utility counted 1,500" };
  const row1 = read(join(dir, "incidents", "2020", "11", "cs1-0001.json"));

  // The migration also changes another row (another GeoNames, say): refused, nothing changed.
  const drifting = makeStore(dir, join(dir, "reference"), {
    migrate: async () => {
      await migrate();
      const other = join(dir, "incidents", "2019", "01", "cs1-0018.json");
      writeFileSync(other, readFileSync(other, "utf8").replace('"date_precision": "day"', '"date_precision": "month"'));
    },
  });
  await assert.rejects(drifting.correct("cs1-0001", { ...inputOf(row1), customers: 1500 }, "Bea", fix), refused(409, /also change 1 other archive row\(s\) \(cs1-0018\)/));
  assert.deepEqual(rowFiles(dir), before);
  assert.equal(existsSync(join(dir, "overrides", "corrections.csv")), false);

  // The migration deletes the rows, then fails (a full disk, a locked file): every row comes back.
  const failing = makeStore(dir, join(dir, "reference"), {
    migrate: async () => {
      rmSync(join(dir, "incidents", "2020"), { recursive: true });
      throw new Error("ENOSPC: no space left on device");
    },
  });
  await assert.rejects(failing.retract("cs1-0001", "A drill.", "Bea", { now }), /ENOSPC/);
  assert.deepEqual(rowFiles(dir), before);
  assert.equal(existsSync(join(dir, "reviews")), false, "no review line");
});

test("an archive row whose desk fix stopped before its review line is refused, saying how to keep it or take it back", async () => {
  const { dir, store } = await archiveData();
  writeFileSync(join(dir, "overrides", "corrections.csv"), "cs1_row,field,value,source,note,time\n1,retract,A drill.,,,2026-12-03T09:00:00Z\n");
  const row1 = read(join(dir, "incidents", "2020", "11", "cs1-0001.json"));
  await assert.rejects(store.correct("cs1-0001", { ...inputOf(row1), customers: 5 }, "Bea", { now, source: "https://e.example/a", note: "n" }), refused(409, /written at 2026-12-03T09:00:00Z with no review line/));
  // With its review line added by hand, it counts as logged, and the desk goes on.
  mkdirSync(join(dir, "reviews"));
  writeFileSync(join(dir, "reviews", "2026-12.jsonl"), `${JSON.stringify({ at: "2026-12-03T09:00:00Z", reviewer: "Bea", decision: "retract", id: "cs1-0001", reason: "A drill." })}\n`);
  await store.retract("cs1-0001", "Not an outage report.", "Bea", { now });
  assert.equal(read(join(dir, "incidents", "2020", "11", "cs1-0001.json")).retraction_reason, "Not an outage report.", "the newest line wins");
});

test("retracting an incident a merge_into line points at retracts that archive row too; one merged into it by hand is refused", async () => {
  const { dir, migrate } = await archiveData();
  const target = "20261201-7a7a7a";
  mkdirSync(join(dir, "incidents", "2026", "12"), { recursive: true });
  writeFileSync(join(dir, "incidents", "2026", "12", `${target}.json`), stableJson(incident(target)));
  writeFileSync(join(dir, "overrides", "corrections.csv"), "cs1_row,field,value,source,note,time\n1,merge_into,20261201-7a7a7a,,,2026-12-02\n");
  await migrate();
  assert.equal(read(join(dir, "incidents", "2020", "11", "cs1-0001.json")).merged_into, target);
  const store = makeStore(dir, join(dir, "reference"), { migrate });
  await store.retract(target, "Not an outage report.", "Bea", { now });
  const row = read(join(dir, "incidents", "2020", "11", "cs1-0001.json"));
  assert.deepEqual([row.status, row.retraction_reason, "merged_into" in row], ["retracted", "Not an outage report.", false]);

  const other = "20261201-8b8b8b";
  writeFileSync(join(dir, "incidents", "2026", "12", `${other}.json`), stableJson(incident(other)));
  writeFileSync(join(dir, "incidents", "2026", "12", "20261201-9c9c9c.json"), stableJson(incident("20261201-9c9c9c", { status: "merged", merged_into: other })));
  await assert.rejects(store.retract(other, "No.", "Bea", { now }), refused(409, /20261201-9c9c9c is merged into 20261201-8b8b8b/));
});

test("the desk's own migration of an archive row writes no report: docs/ is left alone", async () => {
  const dir = dataDir([]);
  mkdirSync(join(dir, "overrides"));
  writeFileSync(join(dir, "overrides", "geocode.csv"), "city,region,country,lat,lon,precision,note\n");
  mkdirSync(join(dir, "raw", "cs1"), { recursive: true });
  copyFileSync(join(fixtures, "cs1-30.csv"), join(dir, "raw", "cs1", "CyberSquirrel-map_data.csv"));
  cpSync(join(fixtures, "geonames-cs1-30"), join(dir, "reference", "geonames"), { recursive: true });
  const store = makeStore(dir);
  await assert.rejects(store.retract("cs1-0001", "x", "Bea", { now }), refused(404, /not an incident/), "nothing migrated yet");
  await migrateCs1({
    csvPath: join(dir, "raw", "cs1", "CyberSquirrel-map_data.csv"),
    dataDir: dir,
    referenceDir: join(dir, "reference"),
    geonamesDir: join(dir, "reference", "geonames"),
    overridesPath: join(dir, "overrides", "geocode.csv"),
    reportPath: join(mkdtempSync(join(tmpdir(), "oo-report-")), "r.md"),
  });
  await store.retract("cs1-0001", "A drill.", "Bea", { now });
  assert.equal(read(join(dir, "incidents", "2020", "11", "cs1-0001.json")).status, "retracted");
  assert.deepEqual(readdirSync(dir).filter((n) => n.endsWith(".md")), []);
  assert.equal(existsSync(join(dir, "..", "docs", "migration-report.md")), false);
});

test("an archive row an incident was merged into by hand isn't retracted until that incident points elsewhere", async () => {
  const { dir, store } = await archiveData();
  mkdirSync(join(dir, "incidents", "2026", "12"), { recursive: true });
  writeFileSync(join(dir, "incidents", "2026", "12", "20261201-5d5d5d.json"), stableJson(incident("20261201-5d5d5d", { status: "merged", merged_into: "cs1-0001" })));
  await assert.rejects(store.retract("cs1-0001", "A drill.", "Bea", { now }), refused(409, /20261201-5d5d5d is merged into cs1-0001/));
  assert.equal(existsSync(join(dir, "overrides", "corrections.csv")), false, "nothing written");
});
