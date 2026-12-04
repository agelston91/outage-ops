import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CAUSES } from "@oo/schema";
import { countField, csvField } from "../src/build/csv.ts";
import { usFederalHoliday } from "../src/build/holidays.ts";
import { measureMapData } from "../src/build/scale.ts";
import { buildSiteData } from "../src/build/site-data.ts";
import type { BuildOptions } from "../src/build/site-data.ts";
import { listJsonFiles } from "../src/validate.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const fixture = here("./fixtures/incidents-small/");
const referenceDir = here("../../../data/reference/");
const now = new Date("2026-12-01T05:41:00Z");

const tempDir = (name: string) => mkdtempSync(join(tmpdir(), `oo-${name}-`));
async function build(opts: Partial<BuildOptions> = {}) {
  const outDir = opts.outDir ?? tempDir("site-data");
  const summary = await buildSiteData({ dataDir: fixture, outDir, now, referenceDir, ...opts });
  return { summary, outDir };
}
const readJson = (dir: string, rel: string) => JSON.parse(readFileSync(join(dir, rel), "utf8"));
const snapshot = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name))
      .sort()
      .map((f) => [relative(dir, f).split(sep).join("/"), readFileSync(f)]),
  );
const zeroCauses = Object.fromEntries(CAUSES.map((c) => [c, 0]));

/** RFC 4180: quoted fields may hold commas, doubled quotes and newlines. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length > 0) rows.push([...row, field]);
  return rows;
}

test("the fixture gives index.json a total of 4 across two years; merged and retracted are left out", async () => {
  const { summary, outDir } = await build();
  assert.deepEqual(summary, { total: 4, years: 2, warnings: [], scale: measureMapData(outDir) });
  assert.deepEqual(readJson(outDir, "index.json"), {
    asOf: "2026-12-01T05:41:00Z",
    total: 4,
    years: [
      { year: 2018, count: 2, file: "years/2018.geojson" },
      { year: 2019, count: 2, file: "years/2019.geojson" },
    ],
  });
  // retracted.json lists the retracted one (next test); nothing else names it, or the merged one.
  const everything = Object.entries(snapshot(outDir))
    .filter(([file]) => file !== "retracted.json")
    .map(([, bytes]) => String(bytes))
    .join("\n");
  for (const left of ["cs1-0020", "20180704-6e0aee", "TV blackout"]) assert.ok(!everything.includes(left), `${left} is not published`);
});

test("a retracted incident is missing from the year files and listed in retracted.json with its reason; a merged one is in neither", async () => {
  const { outDir } = await build();
  const years = readdirSync(join(outDir, "years"))
    .map((f) => readFileSync(join(outDir, "years", f), "utf8"))
    .join("\n");
  assert.ok(!years.includes("20180704-6e0aee"));
  assert.deepEqual(readJson(outDir, "retracted.json"), [
    {
      id: "20180704-6e0aee",
      date: "2018-07-04",
      title: "Squirrel blamed for TV blackout",
      place: "Columbia, SC, US",
      cause: "animal",
      retraction_reason: "Not a power outage: the story was about a TV blackout.",
    },
  ]);
});

test("year files hold their year's points, sorted by date then id, with absent and null kept apart", async () => {
  const { outDir } = await build();
  const y2018 = readJson(outDir, "years/2018.geojson");
  const y2019 = readJson(outDir, "years/2019.geojson");
  assert.equal(y2018.type, "FeatureCollection");
  assert.deepEqual(y2018.features.map((f: { properties: { id: string } }) => f.properties.id), ["cs1-0166", "20181122-e63fb2"]);
  assert.deepEqual(y2019.features.map((f: { properties: { id: string } }) => f.properties.id), ["cs1-0018", "cs1-0017"]);
  assert.deepEqual(y2019.features[0], {
    type: "Feature",
    geometry: { type: "Point", coordinates: [-68.77265, 44.79884] },
    properties: {
      id: "cs1-0018",
      date: "2019-01-16",
      cause: "animal",
      agent: "squirrel",
      title: "Squirrel cuts power to 1,400 in downtown Bangor",
      place: "Bangor, ME, US",
      country: "US",
      region: "ME",
      customers: 1400,
      duration_min: 60,
      targets: [],
      fire: false,
      precision: "city",
    },
  });
  const norfolk = y2019.features[1].properties;
  assert.equal(norfolk.customers, null);
  assert.equal(norfolk.duration_min, null);
  const knoxville = y2018.features[0].properties;
  assert.ok(!("customers" in knoxville) && !("duration_min" in knoxville), "absent stays absent");
  assert.deepEqual(y2018.features[1].properties.targets, ["traffic_signals"]);
  assert.equal(y2018.features[1].properties.fire, true);
});

test("outages.geojson carries every field of each published incident", async () => {
  const { outDir } = await build();
  const all = readJson(outDir, "outages.geojson");
  assert.deepEqual(
    all.features.map((f: { properties: { id: string } }) => f.properties.id),
    ["cs1-0166", "20181122-e63fb2", "cs1-0018", "cs1-0017"],
  );
  const bangor = all.features[2];
  assert.deepEqual(bangor.properties, readJson(fixture, "incidents/2019/01/cs1-0018.json"));
  assert.deepEqual(bangor.geometry, { type: "Point", coordinates: [-68.77265, 44.79884] });
});

test("stats.json counts by cause, agent, year, country, US state and facility", async () => {
  const { outDir } = await build();
  assert.deepEqual(readJson(outDir, "stats.json"), {
    asOf: "2026-12-01T05:41:00Z",
    total: 4,
    byCause: { ...zeroCauses, animal: 4 },
    byAgent: [
      { agent: "squirrel", label: "Squirrel", count: 3 },
      { agent: "snake", label: "Snake", count: 1 },
    ],
    byYear: [
      { year: 2018, total: 2, byCause: { ...zeroCauses, animal: 2 } },
      { year: 2019, total: 2, byCause: { ...zeroCauses, animal: 2 } },
    ],
    byMonth: [
      { month: "2018-05", total: 1, byCause: { ...zeroCauses, animal: 1 }, squirrels: 0, countries: 1 },
      { month: "2018-11", total: 1, byCause: { ...zeroCauses, animal: 1 }, squirrels: 1, countries: 1 },
      { month: "2019-01", total: 2, byCause: { ...zeroCauses, animal: 2 }, squirrels: 2, countries: 1 },
    ],
    byCountry: [{ country: "US", count: 4 }],
    byUsRegion: [
      { region: "KS", count: 1 },
      { region: "ME", count: 1 },
      { region: "TN", count: 1 },
      { region: "VA", count: 1 },
    ],
    targets: [{ target: "traffic_signals", label: "Traffic signals", count: 1 }],
    fires: 1,
    deaths: 0,
    customersTotal: 4400,
    // Memorial Day (cs1-0166, 2018-05-28) and Thanksgiving (the Topeka fixture, 2018-11-22).
    usFederalHolidays: 2,
  });
});

test("outages.csv: null customers is '-', absent is blank, and a title with a comma and quotes is quoted", async () => {
  const { outDir } = await build();
  const text = readFileSync(join(outDir, "outages.csv"), "utf8");
  const [header = [], ...rows] = parseCsv(text);
  assert.deepEqual(header, [
    "id", "date", "title", "cause", "agent", "species", "city", "region", "country", "lat", "lon", "precision",
    "customers", "duration_min", "targets", "fire", "deaths", "notes", "sources",
  ]);
  assert.ok(rows.every((r) => r.length === header.length));
  const byId = Object.fromEntries(rows.map((r) => [r[0], Object.fromEntries(header.map((h, k) => [h, r[k]]))]));
  assert.deepEqual(Object.keys(byId), ["cs1-0166", "20181122-e63fb2", "cs1-0018", "cs1-0017"]);
  assert.equal(byId["cs1-0017"]?.customers, "-");
  assert.equal(byId["cs1-0017"]?.duration_min, "-");
  assert.equal(byId["cs1-0166"]?.customers, "");
  assert.equal(byId["cs1-0166"]?.duration_min, "");
  assert.equal(byId["cs1-0018"]?.customers, "1400");
  const topeka = byId["20181122-e63fb2"];
  assert.equal(topeka?.title, 'Squirrel "hits" a substation, 3,000 lose power on Thanksgiving');
  assert.ok(text.includes('"Squirrel ""hits"" a substation, 3,000 lose power on Thanksgiving"'));
  assert.equal(topeka?.targets, "traffic_signals");
  assert.equal(topeka?.fire, "true");
  assert.equal(byId["cs1-0018"]?.fire, "");
  assert.equal(byId["cs1-0018"]?.notes, "transformer explosion");
  assert.equal(
    byId["cs1-0018"]?.sources,
    "https://bangordailynews.com/2019/01/16/news/bangor/more-than-1100-customers-in-downtown-bangor-lose-power/",
  );
  assert.deepEqual([byId["cs1-0018"]?.lat, byId["cs1-0018"]?.lon, byId["cs1-0018"]?.precision], ["44.79884", "-68.77265", "city"]);
});

test("csvField quotes only when it must; countField keeps blank and '-' apart", () => {
  assert.equal(csvField("plain"), "plain");
  assert.equal(csvField("a, b"), '"a, b"');
  assert.equal(csvField('say "hi"'), '"say ""hi"""');
  assert.equal(csvField("two\nlines"), '"two\nlines"');
  assert.equal(countField(undefined), "");
  assert.equal(countField(null), "-");
  assert.equal(countField(0), "0");
  assert.equal(countField(1400), "1400");
});

test("usFederalHoliday names federal holidays and their observed days", () => {
  assert.match(usFederalHoliday("2015-07-03") ?? "", /Independence Day/);
  assert.match(usFederalHoliday("2018-11-22") ?? "", /Thanksgiving/);
  assert.match(usFederalHoliday("2019-01-21") ?? "", /Martin Luther King/);
  assert.equal(usFederalHoliday("2018-11-23"), undefined);
  assert.match(usFederalHoliday("2018-11-12") ?? "", /Veterans Day/, "observed on the Monday");
  assert.equal(usFederalHoliday("1985-01-21"), undefined, "Martin Luther King Jr. Day was first observed in 1986");
  assert.equal(usFederalHoliday("2018-12-24"), undefined, "Christmas Eve is not a federal holiday");
});

test("two runs write identical bytes, and a re-run drops year files that no longer have incidents", async () => {
  const outDir = tempDir("site-data");
  mkdirSync(join(outDir, "years"), { recursive: true });
  writeFileSync(join(outDir, "years", "1999.geojson"), "stale");
  await build({ outDir });
  const first = snapshot(outDir);
  assert.ok(!("years/1999.geojson" in first));
  await build({ outDir });
  assert.deepEqual(snapshot(outDir), first);
  assert.deepEqual(Object.keys(first), [
    "index.json",
    "outages.csv",
    "outages.geojson",
    "retracted.json",
    "stats.json",
    "years/2018.geojson",
    "years/2019.geojson",
  ]);
});

test("index.json gives the time of the last intake run from data/runs/, and leaves it out when there is none", async () => {
  const dataDir = tempDir("runs-data");
  cpSync(fixture, dataDir, { recursive: true });
  mkdirSync(join(dataDir, "runs"));
  const line = (at: string) => `${JSON.stringify({ at, since: at, until: at, sources: [] })}\n`;
  writeFileSync(join(dataDir, "runs", "2026-11.jsonl"), line("2026-11-30T23:23:05Z"));
  // A line an interrupted run left cut off is passed over.
  writeFileSync(join(dataDir, "runs", "2026-12.jsonl"), `${line("2026-12-01T05:23:04Z")}${line("2026-12-01T11:23:09Z")}{"at":"2026-12-01T17:2`);
  const { outDir } = await build({ dataDir });
  assert.equal(readJson(outDir, "index.json").lastIntakeRun, "2026-12-01T11:23:09Z");
  const { outDir: none } = await build();
  assert.equal("lastIntakeRun" in readJson(none, "index.json"), false);
});

test("an incident file placed at 0,0 makes buildSiteData throw, naming the file", async () => {
  const dataDir = tempDir("bad-data");
  cpSync(fixture, dataDir, { recursive: true });
  const bad = readJson(fixture, "incidents/2019/01/cs1-0018.json");
  bad.id = "cs1-0999";
  bad.cs1_row = 999;
  bad.geo = { lat: 0, lon: 0, precision: "city", source: "manual" };
  writeFileSync(join(dataDir, "incidents/2019/01/cs1-0999.json"), `${JSON.stringify(bad, null, 2)}\n`);
  await assert.rejects(build({ dataDir }), /incidents\/2019\/01\/cs1-0999\.json/);
});

test("a year file over the size limit gives a warning naming it", async () => {
  const { summary } = await build({ maxYearBytes: 100 });
  assert.equal(summary.warnings.length, 2);
  assert.match(summary.warnings[0] ?? "", /years\/2018\.geojson/);
});

test("on the real data, the stats count every published incident, and the archive's own fires and deaths stay 154 and 8", async () => {
  const dataDir = here("../../../data/");
  // Counted from the files, so outages approved at the desk never break the test; only the archive's figures are fixed.
  const published = listJsonFiles(join(dataDir, "incidents"))
    .map((f) => JSON.parse(readFileSync(f, "utf8")) as { status: string; origin: string; fire?: boolean; deaths?: number })
    .filter((i) => i.status === "published");
  const archive = published.filter((i) => i.origin === "cs1");
  const deaths = (list: typeof published) => list.reduce((n, i) => n + (i.deaths ?? 0), 0);
  const { summary, outDir } = await build({ dataDir, referenceDir: join(dataDir, "reference") });
  const stats = readJson(outDir, "stats.json");
  assert.equal(stats.total, published.length);
  assert.equal(summary.total, published.length);
  assert.equal(stats.fires, published.filter((i) => i.fire === true).length);
  assert.equal(stats.deaths, deaths(published));
  assert.equal(archive.filter((i) => i.fire === true).length, 154, "the archive's fires");
  assert.equal(deaths(archive), 8, "the archive's deaths");
  assert.ok(existsSync(join(outDir, "years/1937.geojson")));
  // Size only warns (T5.3), so the archive's growth never fails this test.
  assert.equal(summary.scale.incidents, published.length);
});
