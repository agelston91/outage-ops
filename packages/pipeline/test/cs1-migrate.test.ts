import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { incidentPath } from "@oo/schema";
import { stableJson } from "../src/json.ts";
import type { IncidentDraft } from "@oo/schema";
import { findDuplicateGroups } from "../src/cs1/dedupe.ts";
import { migrateCs1 } from "../src/cs1/migrate.ts";
import { listJsonFiles, validateIncidents } from "../src/validate.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const referenceDir = here("../../../data/reference/");

const OVERRIDES_HEADER = "city,region,country,lat,lon,precision,note\n";
function overridesFile(body = ""): string {
  const path = join(mkdtempSync(join(tmpdir(), "oo-overrides-")), "geocode.csv");
  writeFileSync(path, OVERRIDES_HEADER + body);
  return path;
}

const CORRECTIONS_HEADER = "cs1_row,field,value,source,note,time\n";
function correctionsFile(body: string): string {
  const path = join(mkdtempSync(join(tmpdir(), "oo-corrections-")), "corrections.csv");
  writeFileSync(path, CORRECTIONS_HEADER + body);
  return path;
}

async function run(dataDir: string, overridesPath = overridesFile(), correctionsPath?: string) {
  return migrateCs1({
    csvPath: here("./fixtures/cs1-30.csv"),
    dataDir,
    referenceDir,
    geonamesDir: here("./fixtures/geonames-cs1-30/"),
    overridesPath,
    ...(correctionsPath ? { correctionsPath } : {}),
    reportPath: join(dataDir, "migration-report.md"),
  });
}
const snapshot = (dataDir: string) =>
  Object.fromEntries(
    [...listJsonFiles(join(dataDir, "incidents")), join(dataDir, "migration-report.md")].map((f) => [
      relative(dataDir, f),
      readFileSync(f, "utf8"),
    ]),
  );
const read = (dataDir: string, rel: string) => JSON.parse(readFileSync(join(dataDir, rel), "utf8"));

test("migrating 30 real rows: one file each, merged Bangor, fixed regions, valid output", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oo-migrate-"));
  const summary = await run(dataDir);

  assert.equal(summary.rows, 30);
  assert.equal(summary.published + summary.merged, 30);
  assert.equal(summary.merged, 1);
  assert.equal(summary.unplaced, 0);
  assert.equal(summary.byPrecision.city + summary.byPrecision.region + summary.byPrecision.country, summary.published);
  assert.equal(listJsonFiles(join(dataDir, "incidents")).length, 30);

  const bangor = read(dataDir, "incidents/2019/01/cs1-0020.json");
  assert.equal(bangor.status, "merged");
  assert.equal(bangor.merged_into, "cs1-0018");
  assert.equal(read(dataDir, "incidents/2019/01/cs1-0018.json").status, "published");

  assert.deepEqual(read(dataDir, "incidents/2014/10/cs1-1735.json").place, { city: "Fredericton", region: "NB", country: "CA" });
  assert.deepEqual(read(dataDir, "incidents/2018/06/cs1-0144.json").place, { city: "Falls City", region: "NE", country: "US" });
  assert.deepEqual(read(dataDir, "incidents/2017/10/cs1-0329.json").place, { city: "Hobart", region: "TAS", country: "AU" });
  assert.equal(read(dataDir, "incidents/2014/10/cs1-1735.json").geo.precision, "city");

  assert.deepEqual(validateIncidents(dataDir, referenceDir).errors, []);
  const report = readFileSync(join(dataDir, "migration-report.md"), "utf8");
  assert.match(report, /cs1-0020 → cs1-0018/);
  assert.match(report, /cs1-1735.*US\/NB → CA\/NB/);
});

test("a second run leaves every file byte-identical", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oo-migrate-"));
  await run(dataDir);
  const first = snapshot(dataDir);
  await run(dataDir);
  assert.deepEqual(snapshot(dataDir), first);
  const file = Object.keys(first).find((f) => f.endsWith("cs1-0001.json")) as string;
  const text = first[file] as string;
  assert.ok(text.endsWith("}\n") && text.includes('\n  "agent": "squirrel",\n'));
  const keys = Object.keys(JSON.parse(text));
  assert.deepEqual(keys, [...keys].sort());
});

test("an overrides row moves a low-confidence place to city precision", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oo-migrate-"));
  const before = await run(dataDir);
  const files = listJsonFiles(join(dataDir, "incidents")).map((f) => JSON.parse(readFileSync(f, "utf8")));
  const coarse = files.find((i) => i.status === "published" && i.place.city && i.geo.precision !== "city");
  assert.ok(coarse, "the fixture has a place the gazetteer can't find");
  const { city, region = "", country } = coarse.place;
  const after = await run(dataDir, overridesFile(`${city},${region},${country},45.5,-73.5,city,test\n`));
  assert.equal(after.byPrecision.city, before.byPrecision.city + 1);
  assert.deepEqual(read(dataDir, incidentPath(coarse)).geo, { lat: 45.5, lon: -73.5, precision: "city", source: "override" });
});

test("a corrections line fixes an archive row from its source, and the notes and the report say so", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oo-migrate-"));
  const story = "https://example.com/columbia-outage";
  await run(
    dataDir,
    overridesFile(),
    correctionsFile(
      `1,date,2020-11-18,${story},the story says the outage began on 18 November,2026-12-02\n` +
        `1,customers,1500,${story},the utility counted 1500 customers,2026-12-02\n`,
    ),
  );
  const fixed = read(dataDir, "incidents/2020/11/cs1-0001.json");
  assert.equal(fixed.date, "2020-11-18");
  assert.equal(fixed.updated, "2026-12-02");
  assert.equal(fixed.customers, 1500);
  assert.match(fixed.notes, /Corrected from the source: the story says the outage began on 18 November; the utility counted 1500 customers$/);
  assert.deepEqual(fixed.sources.at(-1), { url: story, publisher: "example.com" });
  assert.deepEqual(validateIncidents(dataDir, referenceDir).errors, []);
  const report = readFileSync(join(dataDir, "migration-report.md"), "utf8");
  assert.match(report, /\| Corrected from their sources \(data\/overrides\/corrections\.csv\) \| 1 \|/);
  assert.match(report, /- cs1-0001: date 2020-11-17 → 2020-11-18; customers .+ → 1500 \(https:\/\/example\.com\/columbia-outage\)/);
});

test("a correction for a row the archive doesn't have stops the migration", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oo-migrate-"));
  await assert.rejects(
    run(dataDir, overridesFile(), correctionsFile("2999,date,2020-11-18,https://example.com/a,the story says so,2026-12-02\n")),
    /corrections: row 2999 is not in the archive/,
  );
});

test("a retract line takes an archive row off the map, its duplicate with it; a merge_into line merges one; a second run is byte-identical", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oo-migrate-"));
  const lines = correctionsFile(
    // cs1-0018 is the Bangor row its duplicate cs1-0020 merges into: retracted, and the duplicate, the same story, too.
    "18,retract,Not an outage report: the story was about a drill.,,,2026-12-04T09:00:00Z\n" + "1,merge_into,cs1-0002,,,2026-12-04T10:00:00Z\n",
  );
  const summary = await run(dataDir, overridesFile(), lines);
  const retracted = read(dataDir, "incidents/2019/01/cs1-0018.json");
  assert.deepEqual([retracted.status, retracted.retraction_reason, retracted.updated], ["retracted", "Not an outage report: the story was about a drill.", "2026-12-04T09:00:00Z"]);
  const duplicate = read(dataDir, "incidents/2019/01/cs1-0020.json");
  assert.deepEqual([duplicate.status, duplicate.retraction_reason, "merged_into" in duplicate, duplicate.updated], ["retracted", "Not an outage report: the story was about a drill.", false, "2026-12-04T09:00:00Z"], "never merged into a retracted row; its retraction has its row's time");
  const merged = read(dataDir, "incidents/2020/11/cs1-0001.json");
  assert.deepEqual([merged.status, merged.merged_into], ["merged", "cs1-0002"]);
  assert.deepEqual([summary.merged, summary.retracted], [1, 2]);
  const report = readFileSync(join(dataDir, "migration-report.md"), "utf8");
  assert.match(report, /\| Retracted \| 2 \|/);
  assert.match(report, /- cs1-0020 → cs1-0018 \(that row retracted, and its duplicates with it\)/);
  assert.doesNotMatch(report, /\(\)/, "a status line without a source lists none");
  assert.deepEqual(validateIncidents(dataDir, referenceDir).errors, []);
  const first = snapshot(dataDir);
  await run(dataDir, overridesFile(), lines);
  assert.deepEqual(snapshot(dataDir), first, "byte-identical on a second run");
});

const draft = (row: number, extra: Partial<IncidentDraft> = {}): IncidentDraft => ({
  id: `cs1-${String(row).padStart(4, "0")}`,
  status: "published",
  date: "2019-01-16",
  date_precision: "day",
  title: "Squirrel cuts power",
  cause: "animal",
  agent: "squirrel",
  place: { city: "Bangor", region: "ME", country: "US" },
  sources: [{ url: "https://example.com/a" }],
  origin: "cs1",
  cs1_row: row,
  ...extra,
});

test("findDuplicateGroups merges only same link, date, agent and city, keeping the fuller row", () => {
  const groups = findDuplicateGroups([
    draft(18),
    draft(20, { notes: "more" }),
    draft(21, { date: "2019-01-17" }),
    draft(22, { agent: "bird" }),
    draft(23, { place: { city: "Brewer", region: "ME", country: "US" } }),
  ]);
  assert.deepEqual(groups, [{ keep: "cs1-0020", merge: ["cs1-0018"], reason: "same link, date, animal and city" }]);
  assert.deepEqual(findDuplicateGroups([draft(18), draft(20)])[0]?.keep, "cs1-0018");
});

test("duplicate groups come from the rows as released: a corrected kept row keeps its duplicate merged, and a fuller duplicate stays merged", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oo-migrate-"));
  const story = "https://example.com/bangor";
  await run(
    dataDir,
    overridesFile(),
    correctionsFile(
      // The kept row's date and animal corrected, and the duplicate given a count it lacked: the group holds.
      `18,date,2019-01-17,${story},the story says the 17th,2026-12-04\n18,agent,bird,${story},it was a bird,2026-12-04\n20,customers,900,${story},900 customers,2026-12-04\n`,
    ),
  );
  const duplicate = read(dataDir, "incidents/2019/01/cs1-0020.json");
  assert.deepEqual([duplicate.status, duplicate.merged_into], ["merged", "cs1-0018"]);
  assert.equal(read(dataDir, "incidents/2019/01/cs1-0018.json").status, "published");
  assert.deepEqual(validateIncidents(dataDir, referenceDir).errors, []);
});

test("a merge_into line on a kept row takes its duplicate with it; a row merged into one retracted later is retracted, with that time", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oo-migrate-"));
  await run(
    dataDir,
    overridesFile(),
    correctionsFile("18,merge_into,cs1-0001,,,2026-12-04T09:00:00Z\n" + "2,merge_into,cs1-0003,,,2026-12-04T09:00:00Z\n" + "3,retract,Not an outage report.,,,2026-12-05T10:00:00Z\n"),
  );
  const followed = read(dataDir, "incidents/2019/01/cs1-0020.json");
  assert.deepEqual([followed.status, followed.merged_into], ["merged", "cs1-0001"], "where its kept row went");
  const withRetracted = Object.values(snapshot(dataDir))
    .filter((t) => t.trimStart().startsWith("{"))
    .map((t) => JSON.parse(t) as { id: string; status: string; retraction_reason?: string; updated?: string; merged_into?: string })
    .find((i) => i.id === "cs1-0002");
  assert.deepEqual(
    [withRetracted?.status, withRetracted?.retraction_reason, withRetracted?.updated, withRetracted?.merged_into],
    ["retracted", "Not an outage report.", "2026-12-05T10:00:00Z", undefined],
    "never left merged into a retracted incident",
  );
  assert.deepEqual(validateIncidents(dataDir, referenceDir).errors, []);
});

test("a merge_into line may name an incident outside the archive: retracted there, the row is retracted; a loop or a missing incident stops the migration", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oo-migrate-"));
  await run(dataDir);
  const outside = read(dataDir, "incidents/2020/11/cs1-0001.json");
  mkdirSync(join(dataDir, "incidents", "2026", "12"), { recursive: true });
  writeFileSync(
    join(dataDir, "incidents", "2026", "12", "20261201-abcdef.json"),
    stableJson({ ...outside, id: "20261201-abcdef", origin: "intake", cs1_row: undefined, date: "2026-12-01", status: "retracted", retraction_reason: "A drill.", updated: "2026-12-06T08:00:00Z" }),
  );
  await run(dataDir, overridesFile(), correctionsFile("1,merge_into,20261201-abcdef,,,2026-12-04T09:00:00Z\n"));
  const row = read(dataDir, "incidents/2020/11/cs1-0001.json");
  assert.deepEqual([row.status, row.retraction_reason, row.updated], ["retracted", "A drill.", "2026-12-06T08:00:00Z"]);
  await assert.rejects(run(dataDir, overridesFile(), correctionsFile("1,merge_into,20261201-ffffff,,,2026-12-04T09:00:00Z\n")), /cs1-0001 is merged into 20261201-ffffff, which is not an incident/);
  await assert.rejects(
    run(dataDir, overridesFile(), correctionsFile("1,merge_into,cs1-0002,,,2026-12-04T09:00:00Z\n2,merge_into,cs1-0001,,,2026-12-04T09:00:00Z\n")),
    /loop/,
  );
});

test("a merge_into line naming its own group's duplicate swaps which row is kept; an incident a correction moved to another month is still found", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oo-migrate-"));
  await run(dataDir, overridesFile(), correctionsFile("18,merge_into,cs1-0020,,,2026-12-04T09:00:00Z\n"));
  const [kept, swapped] = [read(dataDir, "incidents/2019/01/cs1-0020.json"), read(dataDir, "incidents/2019/01/cs1-0018.json")];
  assert.deepEqual([kept.status, swapped.status, swapped.merged_into], ["published", "merged", "cs1-0020"]);
  assert.deepEqual(validateIncidents(dataDir, referenceDir).errors, []);

  // An intake incident named 20261201-…, whose date a desk correction moved into November.
  const row1 = read(dataDir, "incidents/2020/11/cs1-0001.json");
  mkdirSync(join(dataDir, "incidents", "2026", "11"), { recursive: true });
  writeFileSync(
    join(dataDir, "incidents", "2026", "11", "20261201-abcdef.json"),
    stableJson({ ...row1, id: "20261201-abcdef", origin: "intake", cs1_row: undefined, date: "2026-11-30", status: "retracted", retraction_reason: "A drill.", updated: "2026-12-06T08:00:00Z" }),
  );
  await run(dataDir, overridesFile(), correctionsFile("1,merge_into,20261201-abcdef,,,2026-12-04T09:00:00Z\n"));
  assert.equal(read(dataDir, "incidents/2020/11/cs1-0001.json").status, "retracted");
});
