import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { incidentPath } from "@oo/schema";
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
  assert.deepEqual([duplicate.status, duplicate.retraction_reason, "merged_into" in duplicate], ["retracted", "Not an outage report: the story was about a drill.", false], "never merged into a retracted row");
  const merged = read(dataDir, "incidents/2020/11/cs1-0001.json");
  assert.deepEqual([merged.status, merged.merged_into], ["merged", "cs1-0002"]);
  assert.equal(summary.merged, 1);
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
