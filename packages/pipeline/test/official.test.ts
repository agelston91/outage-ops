// T5.4: DOE's Form DOE-417 summaries: reading, places, ids, the download, the import and the candidates.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ReviewLineSchema, loadOe417Ref } from "@oo/schema";
import type { Oe417Event } from "@oo/schema";
import type { Published } from "../src/build/types.ts";
import { downloadOe417, isSpreadsheet } from "../src/official/download.ts";
import { importOe417 } from "../src/official/import.ts";
import { findOe417Candidates, pairKey } from "../src/official/match.ts";
import { Oe417Error, oe417Id, parseArea, parseOe417Rows, readCount, readDate, readTime } from "../src/official/parse.ts";
import { readSheet } from "../src/xlsx.ts";
import { xlsxOf } from "./xlsx-make.ts";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const ref = loadOe417Ref(join(repo, "data/reference"));
const fixture = JSON.parse(readFileSync(new URL("./fixtures/oe417/2019-rows.json", import.meta.url), "utf8")) as { rows: string[][] };
const rows2019 = fixture.rows;
const FILE = "2019_Annual_Summary.xls";

test("parseOe417Rows on DOE's 2019 rows: places, unknowns as null, and which events are outages", () => {
  const { events, issues } = parseOe417Rows(rows2019, FILE, ref);
  assert.deepEqual(issues, []);
  assert.equal(events.length, 6, "the title and the blank row are skipped");
  const [waOps, waStorm, miOps, moks, ncsc, la] = events as Oe417Event[] as [Oe417Event, Oe417Event, Oe417Event, Oe417Event, Oe417Event, Oe417Event];
  assert.deepEqual(moks.states, ["MO", "KS"]);
  assert.equal(moks.began, "2019-01-12");
  assert.equal(moks.began_time, "11:30");
  assert.equal(moks.customers, 112_530);
  assert.equal(moks.demand_mw, null, "Unknown is null");
  assert.equal(moks.cause, "weather");
  assert.equal(ncsc.customers, null);
  assert.deepEqual(ncsc.states, ["NC", "SC"]);
  assert.equal(ncsc.outage, true, "a Severe Weather row with Unknown customers under the 50,000-customer criterion is an outage");
  assert.equal(miOps.event_type, "System Operations");
  assert.deepEqual([miOps.demand_mw, miOps.customers, miOps.outage], [0, 0, false], "0 MW, 0 customers and no loss-of-service criterion");
  assert.equal(waOps.outage, false);
  assert.deepEqual(waStorm.states, ["WA"]);
  assert.equal(waStorm.began_time, "01:00", "Excel's 4.1666666666666664E-2");
  assert.equal(waStorm.customers, 230_000);
  assert.deepEqual(la.states, ["LA"], "Washington Parish isn't the state");
  assert.equal(la.cause, "equipment");
  assert.equal(la.restored, "2019-01-29");
  assert.match(moks.id, /^oe417-20190112-[0-9a-f]{6}$/);
  assert.equal(moks.year, 2019);
});

test("parseArea: names before a colon, Washington the county or the capital, free text, regions give nothing", () => {
  const cases: [string, string[]][] = [
    ["Missouri: Jackson County; Kansas: Johnson County;", ["MO", "KS"]],
    ["Louisiana: Washington Parish;", ["LA"]],
    ["Maryland: Washington County;", ["MD"]],
    ["Washington: King County;", ["WA"]],
    ["North Carolina: South Carolina:", ["NC", "SC"]],
    ["Puerto Rico:", ["PR"]],
    ["WECC", []],
    ["Washington, D.C. and parts of Virginia", ["DC", "VA"]],
    ["Washington County, Maryland", ["MD"]],
    ["West Virginia and Arkansas", ["WV", "AR"]],
    ["Northern California, Nevada", ["CA", "NV"]],
    // 2024's form, spaces lost.
    ["PenningtonCounty, SouthDakota", ["SD"]],
    ["PuertoRico", ["PR"]],
    ["Mississippi; Louisiana; Texas", ["MS", "LA", "TX"]],
    ["WashingtonCounty, Arkansas", ["AR"]],
    // A state's code after a comma, and a city alias.
    ["Central Valley, CA (Bakersfield, CA)", ["CA"]],
    ["Island of Oahu", ["HI"]],
  ];
  for (const [area, want] of cases) assert.deepEqual(parseArea(area, ref), want, area);
});

test("dates and times: an Excel day number and the text give the same date; fractions and text give the same time", () => {
  assert.equal(readDate("43477"), "2019-01-12");
  assert.equal(readDate("1/12/2019"), "2019-01-12");
  assert.equal(readDate("43477.36805555"), "2019-01-12");
  assert.equal(readDate("Unknown"), undefined);
  assert.equal(readDate("2/30/2019"), undefined);
  assert.equal(readTime("0.36805555555"), "08:50");
  assert.equal(readTime("8:50 AM"), "08:50");
  assert.equal(readTime("12:05 AM"), "00:05");
  assert.equal(readTime("12:05 p.m."), "12:05");
  assert.equal(readTime("20:50"), "20:50");
  assert.equal(readTime("Ongoing"), undefined);
  assert.equal(readTime("4.1666666666666666E-3"), "00:06");
  assert.equal(readTime("2:00 p.m."), "14:00");
  // EIA's restoration column: a date and a time in one cell, or a time and a month and day of the file's year.
  assert.equal(readDate("1/26/03, 2:00 a.m."), "2003-01-26");
  assert.equal(readTime("1/26/03, 2:00 a.m."), "02:00");
  assert.equal(readDate("5:00 p.m. January 14", 2008), "2008-01-14");
  assert.equal(readTime("5:00 p.m. January 14"), "17:00");
  assert.equal(readCount("over 340,000"), 340_000);
  assert.equal(readCount("500-600"), 500);
  assert.equal(readCount("1.5 million"), 1_500_000);
  assert.equal(readCount("102,842 (Georgia)"), 102_842);
  assert.equal(readCount("Under 50,000"), undefined);
  assert.equal(readCount("93,000 at peak 133,000 cumulative"), undefined);
  const viaNumber = parseOe417Rows(rows2019.map((r, i) => (i === 5 ? r.map((c, j) => (j === 1 ? "43477" : c)) : r)), FILE, ref).events[3];
  const viaText = parseOe417Rows(rows2019, FILE, ref).events[3];
  assert.deepEqual(viaNumber, viaText, "same date, time and so the same id");
});

test("an unknown header or event type fails and names the file (and row); a repeat gets -2", () => {
  const badHeader = rows2019.map((r, i) => (i === 1 ? [...r, "Comments"] : r));
  assert.throws(() => parseOe417Rows(badHeader, FILE, ref), (e: Error) => e instanceof Oe417Error && /2019_Annual_Summary\.xls: row 2: unknown header "Comments"/.test(e.message));
  assert.throws(() => parseOe417Rows([["nothing here"]], FILE, ref), /2019_Annual_Summary\.xls: no header row/);
  const badType = rows2019.map((r, i) => (i === 4 ? r.map((c, j) => (j === 8 ? "Alien Landing" : c)) : r));
  assert.throws(() => parseOe417Rows(badType, FILE, ref), /2019_Annual_Summary\.xls: row 5: unknown event type "Alien Landing"/);
  const twice = [...rows2019.slice(0, 3), rows2019[2] as string[]];
  const ids = parseOe417Rows(twice, FILE, ref).events.map((e) => e.id);
  assert.equal(ids[1], `${ids[0]}-2`);
  // A page's header again is skipped; a row wrapped onto the next joins the record above it (EIA's tables).
  const again = [...rows2019.slice(0, 3), rows2019[1] as string[], rows2019[3] as string[]];
  assert.equal(parseOe417Rows(again, FILE, ref).events.length, 2);
  const wrapped = [rows2019[1] as string[], (rows2019[7] as string[]).map((c, j) => (j === 5 ? "Louisiana: Washington" : c)), ["", "", "", "", "", "Parish;"]];
  assert.equal(parseOe417Rows(wrapped, FILE, ref).events[0]?.area, "Louisiana: Washington Parish;");
  assert.equal(oe417Id({ area: "Texas:", event_type: "Other", year: 2004 }).slice(0, 15), "oe417-20040000-");
});

// ---------------------------------------------------------------------------------------------------------------
// Download, with a fake fetch

const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 1, 2, 3]);
const HTML = Buffer.from("<!doctype html><html><body>Not found</body></html>");
function fakeHttp(files: Record<string, Buffer>) {
  const asked: string[] = [];
  const http = async (url: string) => {
    asked.push(url);
    const name = url.split("/").at(-1) as string;
    const body = files[name] ?? HTML;
    return new Response(new Uint8Array(body), { status: 200, headers: files[name] ? { "last-modified": "Mon, 06 Jan 2020 10:00:00 GMT" } : { "content-type": "text/html" } });
  };
  return { http, asked };
}

test("download: an HTML reply is not posted; a new file is saved with its sums; a changed one goes beside it; --check writes nothing", async () => {
  assert.equal(isSpreadsheet(OLE), true);
  assert.equal(isSpreadsheet(xlsxOf([["x"]])), true);
  assert.equal(isSpreadsheet(HTML), false);
  const rawDir = join(mkdtempSync(join(tmpdir(), "oo-oe417-")), "raw/oe417");
  const now = new Date("2026-12-04T10:00:00Z");
  const first = fakeHttp({ "2019_Annual_Summary.xls": OLE, "2024_Annual_Summary.xlsx": xlsxOf([["x"]]) });
  const r1 = await downloadOe417({ rawDir, http: first.http, years: [2019, 2024, 2026], check: false, now });
  assert.deepEqual(r1.added, ["2019_Annual_Summary.xls", "2024_Annual_Summary.xlsx"]);
  assert.deepEqual(r1.notPosted, [2026]);
  assert.ok(first.asked.includes("https://doe417.pnnl.gov/summaries/2019_Annual_Summary.xlsx"), "the .xlsx first");
  const sums = readFileSync(join(rawDir, "SHA256SUMS"), "utf8").trim().split("\n");
  assert.deepEqual(sums, [`${createHash("sha256").update(OLE).digest("hex")}  2019_Annual_Summary.xls`, `${createHash("sha256").update(xlsxOf([["x"]])).digest("hex")}  2024_Annual_Summary.xlsx`]);
  assert.match(readFileSync(join(rawDir, "VERSION"), "utf8"), /^2019_Annual_Summary\.xls\thttps:\/\/doe417\.pnnl\.gov\/summaries\/2019_Annual_Summary\.xls\t2026-12-04\tMon, 06 Jan 2020 10:00:00 GMT$/m);

  // DOE changes 2019 and posts 2025: --check lists both and writes nothing.
  const OLE2 = Buffer.concat([OLE, Buffer.from([9])]);
  const second = fakeHttp({ "2019_Annual_Summary.xls": OLE2, "2024_Annual_Summary.xlsx": xlsxOf([["x"]]), "2025_Annual_Summary.xlsx": xlsxOf([["y"]]) });
  const before = readdirSync(rawDir).sort();
  const check = await downloadOe417({ rawDir, http: second.http, years: [2019, 2024, 2025], check: true, now: new Date("2027-02-01T00:00:00Z") });
  assert.deepEqual(check.changed, ["2019_Annual_Summary.2027-02-01.xls"]);
  assert.deepEqual(check.added, ["2025_Annual_Summary.xlsx"]);
  assert.deepEqual(readdirSync(rawDir).sort(), before);
  const saved = await downloadOe417({ rawDir, http: second.http, years: [2019, 2024, 2025], check: false, now: new Date("2027-02-01T00:00:00Z") });
  assert.deepEqual(saved.unchanged, ["2024_Annual_Summary.xlsx"]);
  assert.deepEqual(readFileSync(join(rawDir, "2019_Annual_Summary.xls")), OLE, "never over the saved file");
  assert.deepEqual(readFileSync(join(rawDir, "2019_Annual_Summary.2027-02-01.xls")), OLE2);
  const again = await downloadOe417({ rawDir, http: second.http, years: [2019], check: true, now: new Date("2027-03-01T00:00:00Z") });
  assert.deepEqual([again.added, again.changed], [[], []], "the dated copy is now the one compared");
});

// ---------------------------------------------------------------------------------------------------------------
// Import

function dataWith(files: Record<string, Buffer>, converted: Record<string, Buffer> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "oo-oe417-"));
  mkdirSync(join(dataDir, "raw/oe417"), { recursive: true });
  for (const [n, b] of Object.entries(files)) writeFileSync(join(dataDir, "raw/oe417", n), b);
  mkdirSync(join(dataDir, "official/oe417/converted"), { recursive: true });
  for (const [n, b] of Object.entries(converted)) writeFileSync(join(dataDir, "official/oe417/converted", n), b);
  return dataDir;
}

test("import: an .xls year reads its converted copy; two runs give the same bytes; links to a lost event are listed", async () => {
  const sheet = xlsxOf(rows2019);
  const dataDir = dataWith({ "2019_Annual_Summary.xls": OLE }, { "2019_Annual_Summary.xlsx": sheet });
  mkdirSync(join(dataDir, "reviews"));
  const lost = ReviewLineSchema.parse({ at: "2026-12-04T10:00:00Z", reviewer: "owner", decision: "link", event: "oe417-20190112-abcdef", id: "cs1-0018", seconds: 4 });
  writeFileSync(join(dataDir, "reviews/2026-12.jsonl"), `${JSON.stringify(lost)}\n`);
  const r = await importOe417({ dataDir, refDir: join(repo, "data/reference") });
  assert.equal(r.events, 6);
  assert.equal(r.outages, 3, "the three storms; the System Operations rows and the transmission interruption aren't");
  assert.deepEqual(r.unplaced, []);
  assert.deepEqual(r.lost, ["oe417-20190112-abcdef → cs1-0018"]);
  const file = join(dataDir, "official/oe417/2019.json");
  const bytes = readFileSync(file);
  const year = JSON.parse(bytes.toString("utf8"));
  assert.equal(year.source.file, "2019_Annual_Summary.xls");
  assert.equal(year.source.sha256, createHash("sha256").update(OLE).digest("hex"));
  assert.deepEqual(year.events.map((e: Oe417Event) => e.began), ["2019-01-05", "2019-01-06", "2019-01-07", "2019-01-12", "2019-01-13", "2019-01-29"]);
  await importOe417({ dataDir, refDir: join(repo, "data/reference") });
  assert.deepEqual(readFileSync(file), bytes);
  // An .xls without its converted copy fails, naming it.
  await assert.rejects(importOe417({ dataDir: dataWith({ "2018_Annual_Summary.xls": OLE }), refDir: join(repo, "data/reference") }), /2018_Annual_Summary\.xls has no \.xlsx copy/);
  // An .xlsx year is read as it is, and the newest dated file wins.
  const later = xlsxOf(rows2019.slice(0, 4));
  const two = dataWith({ "2019_Annual_Summary.xlsx": sheet, "2019_Annual_Summary.2027-02-01.xlsx": later });
  assert.equal((await importOe417({ dataDir: two, refDir: join(repo, "data/reference") })).events, 2);
  assert.equal(existsSync(join(two, "official/oe417/2019.json")), true);
});

test("readSheet reads the fixture workbook and refuses a 1904 one", () => {
  const rows = readSheet(xlsxOf(rows2019));
  assert.equal(rows.find((r) => r.row === 6)?.cells[5], "Missouri: Jackson County; Kansas: Johnson County;");
  assert.throws(() => readSheet(xlsxOf(rows2019, { date1904: true })), /1904 date system/);
});

// ---------------------------------------------------------------------------------------------------------------
// Candidates

const event = parseOe417Rows(rows2019, FILE, ref).events;
const storm = event[3] as Oe417Event;
// The Washington Parish transmission interruption, taken as an outage here (in DOE's row it has no customers or demand).
const line = { ...(event[5] as Oe417Event), outage: true };
const incident = (id: string, over: Partial<Published> & { region?: string; country?: string } = {}): Published => {
  const { region = "MO", country = "US", ...rest } = over;
  return {
    id,
    status: "published",
    origin: "intake",
    title: `Outage ${id}`,
    date: "2019-01-12",
    date_precision: "day",
    cause: "weather",
    place: { country, region, city: "Kansas City" },
    geo: { lat: 39.1, lon: -94.6, precision: "city", source: "geonames", geonames_id: 4393217 },
    sources: [{ url: `https://news.example/${id}` }],
    ...rest,
  } as Published;
};

test("findOe417Candidates: state, a day before to two after, the type's causes, undecided; best first", () => {
  const ids = (list: Published[], decided = new Set<string>()) => findOe417Candidates([storm, line], list, decided, ref).map((c) => `${c.event.id === storm.id ? "storm" : "line"}:${c.incident.id}:${c.days}`);
  assert.deepEqual(ids([incident("20190112-aaaaaa")]), ["storm:20190112-aaaaaa:0"]);
  assert.deepEqual(ids([incident("20190120-aaaaaa", { date: "2019-01-20" })]), [], "8 days later");
  assert.deepEqual(ids([incident("20190111-aaaaaa", { date: "2019-01-11" }), incident("20190115-aaaaaa", { date: "2019-01-15" })]), ["storm:20190111-aaaaaa:-1"], "a day before yes, three after no");
  assert.deepEqual(ids([incident("20190112-bbbbbb", { region: "IL" })]), [], "another state");
  assert.deepEqual(ids([incident("20190112-cccccc", { region: "KS" })]), ["storm:20190112-cccccc:0"], "the event's second state");
  // An animal matches a transmission interruption, not severe weather.
  const squirrel = incident("20190129-dddddd", { date: "2019-01-29", region: "LA", cause: "animal", agent: "squirrel" });
  assert.deepEqual(ids([squirrel, incident("20190112-eeeeee", { cause: "animal", agent: "squirrel" })]), ["line:20190129-dddddd:0"]);
  // A decided pair isn't proposed again.
  assert.deepEqual(ids([incident("20190112-aaaaaa")], new Set([pairKey(storm.id, "20190112-aaaaaa")])), []);
  // Best first: the same cause, then fewer days, then more customers.
  const order = ids([
    incident("20190113-ffffff", { date: "2019-01-13", customers: 9000 }),
    incident("20190112-111111", { cause: "other", customers: 100 }),
    incident("20190112-222222", { customers: 10 }),
    incident("20190112-333333", { customers: 500 }),
  ]);
  assert.deepEqual(order, ["storm:20190112-333333:0", "storm:20190112-222222:0", "storm:20190113-ffffff:1", "storm:20190112-111111:0"]);
  // Territories by country; a month-only incident never.
  const pr = { ...storm, id: "oe417-20190112-pppppp".replace("pppppp", "123456"), states: ["PR"] };
  assert.equal(findOe417Candidates([pr], [incident("20190112-444444", { country: "PR", region: undefined })], new Set(), ref).length, 1);
  assert.equal(findOe417Candidates([storm], [incident("20190112-555555", { date_precision: "month" })], new Set(), ref).length, 0);
});

// ---------------------------------------------------------------------------------------------------------------
// Decisions, the build, validate and the desk's lists, on a small data folder

const valid = JSON.parse(readFileSync(new URL("../../schema/test/fixtures/incident-valid.json", import.meta.url), "utf8"));
const meEvent = (id: string, over: Partial<Oe417Event> = {}): Oe417Event => ({
  id,
  year: 2019,
  began: "2019-01-16",
  area: "Maine: Penobscot County;",
  states: ["ME"],
  event_type: "Transmission Interruption",
  cause: "equipment",
  outage: true,
  demand_mw: null,
  customers: 1400,
  ...over,
});
function folder(lines: object[] = []) {
  const dataDir = mkdtempSync(join(tmpdir(), "oo-official-"));
  const put = (rel: string, text: string) => {
    mkdirSync(join(dataDir, rel, ".."), { recursive: true });
    writeFileSync(join(dataDir, rel), text);
  };
  put("incidents/2019/01/cs1-0018.json", `${JSON.stringify(valid, null, 2)}\n`);
  put("incidents/2019/01/cs1-0020.json", `${JSON.stringify({ ...valid, id: "cs1-0020", cs1_row: 20, status: "merged", merged_into: "cs1-0018" }, null, 2)}\n`);
  put("incidents/2019/01/cs1-0021.json", `${JSON.stringify({ ...valid, id: "cs1-0021", cs1_row: 21, status: "retracted", retraction_reason: "Not an outage." }, null, 2)}\n`);
  const events = [meEvent("oe417-20190116-aaaaaa"), meEvent("oe417-20190116-bbbbbb", { event_type: "Severe Weather", cause: "weather" })];
  put("official/oe417/2019.json", `${JSON.stringify({ year: 2019, source: { file: "2019_Annual_Summary.xls", sha256: "a".repeat(64) }, events }, null, 2)}\n`);
  put("reviews/2026-12.jsonl", lines.map((l) => JSON.stringify(ReviewLineSchema.parse(l))).join("\n") + (lines.length ? "\n" : ""));
  return dataDir;
}
const at = (m: number) => `2026-12-04T10:${String(m).padStart(2, "0")}:00Z`;
const decide = (m: number, decision: "link" | "dismiss", event: string, id: string) => ({ at: at(m), reviewer: "owner", decision, event, id, seconds: 3 });

test("build: a link then a dismiss publishes nothing; a merged incident's link goes to the kept one; a retracted one's leaves; a lost event warns", async () => {
  const { buildOfficialData } = await import("../src/build/official.ts");
  const { readIncidents } = await import("../src/build/site-data.ts");
  const dataDir = folder([
    decide(1, "link", "oe417-20190116-aaaaaa", "cs1-0018"),
    decide(2, "dismiss", "oe417-20190116-aaaaaa", "cs1-0018"),
    decide(3, "link", "oe417-20190116-bbbbbb", "cs1-0020"),
    decide(4, "link", "oe417-20190116-bbbbbb", "cs1-0021"),
    decide(5, "link", "oe417-20190116-cccccc", "cs1-0018"),
  ]);
  const outDir = join(dataDir, "out");
  const incidents = readIncidents(dataDir, join(repo, "data/reference")).map((f) => f.incident);
  const r = buildOfficialData({ dataDir, referenceDir: join(repo, "data/reference"), outDir, incidents });
  assert.equal(r.events, 2);
  assert.equal(r.linked, 1);
  assert.deepEqual(r.warnings, ["the link oe417-20190116-cccccc → cs1-0018 names an event the import no longer produces: left out, and cs1-0018 is proposed again"]);
  const data = JSON.parse(readFileSync(join(outDir, "official/oe417.json"), "utf8"));
  assert.deepEqual(data.events.map((e: { id: string; incidents: string[] }) => [e.id, e.incidents]), [
    ["oe417-20190116-aaaaaa", []],
    ["oe417-20190116-bbbbbb", ["cs1-0018"]],
  ]);
  assert.deepEqual(data.years, [2019]);
  assert.equal(data.anchors.ME.name.length > 0, true);
  const csv = readFileSync(join(outDir, "official/oe417.csv"), "utf8").trimEnd().split("\n");
  assert.equal(csv[0], "id,year,began,began_time,restored,restored_time,area,states,nerc,alert,event_type,cause,outage,demand_mw,customers,incidents,demand_as_written,customers_as_written");
  assert.equal(csv[2], "oe417-20190116-bbbbbb,2019,2019-01-16,,,,Maine: Penobscot County;,ME,,,Severe Weather,weather,true,Unknown,1400,cs1-0018,,");
});

test("the desk's lists: undecided candidates, linked pairs, which decisions are allowed, and openWork's official count", async () => {
  const { decisionAllowed, officialLists } = await import("../src/official/decisions.ts");
  const { openWork } = await import("../src/workload.ts");
  const refDir = join(repo, "data/reference");
  const fresh = folder();
  const lists = officialLists(fresh, refDir);
  // cs1-0018 is a squirrel in ME on 2019-01-16: the transmission interruption may match it, severe weather can't.
  assert.deepEqual(lists.candidates.map((c) => [c.event.id, c.incident.id]), [["oe417-20190116-aaaaaa", "cs1-0018"]]);
  assert.deepEqual(lists.linked, []);
  assert.equal(decisionAllowed(lists, "oe417-20190116-aaaaaa", "cs1-0018", "link"), true);
  assert.equal(decisionAllowed(lists, "oe417-20190116-bbbbbb", "cs1-0018", "link"), false);
  assert.deepEqual(await openWork(fresh, { refDir }), { total: 1, lists: { queue: 0, leads: 0, official: 1 } });
  const linked = folder([decide(1, "link", "oe417-20190116-aaaaaa", "cs1-0018")]);
  const after = officialLists(linked, refDir);
  assert.deepEqual(after.candidates, []);
  assert.deepEqual(after.linked.map((c) => [c.event.id, c.incident.id]), [["oe417-20190116-aaaaaa", "cs1-0018"]]);
  assert.equal(decisionAllowed(after, "oe417-20190116-aaaaaa", "cs1-0018", "link"), false, "linked already");
  assert.equal(decisionAllowed(after, "oe417-20190116-aaaaaa", "cs1-0018", "dismiss"), true, "N unlinks");
  assert.deepEqual(await openWork(linked, { refDir }), { total: 0, lists: { queue: 0, leads: 0, official: 0 } });
  // Without DOE's reports there is no official list at all.
  const none = mkdtempSync(join(tmpdir(), "oo-official-"));
  assert.deepEqual(await openWork(none), { total: 0, lists: { queue: 0, leads: 0 } });
});

test("validate: a link line without an event, an approve line with one, and a DOE year file out of place fail", async () => {
  const { validateOfficial } = await import("../src/validate.ts");
  const noEvent = ReviewLineSchema.safeParse({ at: at(1), reviewer: "owner", decision: "link", id: "cs1-0018", seconds: 3 });
  assert.equal(noEvent.success, false);
  assert.match(JSON.stringify(noEvent.error?.issues), /event is required for a link/);
  const approveWithEvent = ReviewLineSchema.safeParse({ at: at(1), reviewer: "owner", decision: "approve", qid: "q-0123456789", id: "cs1-0018", changed: [], event: "oe417-20190116-aaaaaa" });
  assert.equal(approveWithEvent.success, false);
  assert.match(JSON.stringify(approveWithEvent.error?.issues), /event is only for a link or dismiss/);
  const linkWithQid = ReviewLineSchema.safeParse({ ...decide(1, "link", "oe417-20190116-aaaaaa", "cs1-0018"), qid: "q-0123456789" });
  assert.equal(linkWithQid.success, false);
  const dataDir = folder();
  assert.deepEqual(validateOfficial(dataDir, join(repo, "data/reference")), { count: 1, errors: [] });
  writeFileSync(join(dataDir, "official/oe417/2018.json"), readFileSync(join(dataDir, "official/oe417/2019.json")));
  const r = validateOfficial(dataDir, join(repo, "data/reference"));
  assert.match(r.errors.join("\n"), /official\/oe417\/2018\.json: should be 2019\.json/);
  assert.match(r.errors.join("\n"), /duplicate id oe417-20190116-aaaaaa/);
});

// ---------------------------------------------------------------------------------------------------------------
// The other layouts, on real rows: EIA's 2003 and 2006 tables, DOE's 2012 columns and 2024's names

function realRows(year: number): string[][] {
  const fx = JSON.parse(readFileSync(new URL(`./fixtures/oe417/${year}-rows.json`, import.meta.url), "utf8")) as { rows: [number, string[]][] };
  const rows: string[][] = [];
  for (const [n, cells] of fx.rows) rows[n - 1] = cells;
  return Array.from(rows, (r) => r ?? []);
}

test("EIA's 2003 table: a page's title, '(Continued)' and header again are skipped; a wrapped count and restoration join their record", () => {
  const { events, issues } = parseOe417Rows(realRows(2003), "2003_Annual_Summary.xls", ref);
  assert.equal(events.length, 6);
  const blackout = events[3] as Oe417Event;
  assert.equal(blackout.began, "2003-08-14");
  assert.equal(blackout.began_time, "15:00", "Approximately 3:00 p.m.");
  assert.equal(blackout.restored, "2003-08-17", "Approximately, then 8/17/03, 5:00 p.m. on the next row");
  assert.equal(blackout.restored_time, "17:00");
  assert.deepEqual(blackout.states, ["MI", "OH"]);
  assert.equal(blackout.demand_mw, null);
  assert.equal(blackout.demand_text, "Approx. 18,500 MW, in MISO area: First Energy 7,500 Detroit Edison 9,200 Consumers Energy 1,800");
  assert.equal(blackout.outage, true);
  assert.deepEqual(issues, [`2003_Annual_Summary.xls: row 59: demand loss "${blackout.demand_text}" isn't one number, kept as DOE's text`]);
  const [claudette] = events as [Oe417Event];
  assert.deepEqual([claudette.demand_mw, claudette.demand_text, claudette.customers], [230, "230-300", 108_000]);
  assert.equal(claudette.restored, "2003-07-21");
  assert.equal(claudette.restored_time, "10:30");
});

test("EIA's 2006 table: a December storm restored in January is restored in the next year; county lists and Puerto Rico's region", () => {
  const { events } = parseOe417Rows(realRows(2006), "2006_Annual_Summary.xls", ref);
  assert.equal(events.length, 5);
  const [multnomah, yamhill, , island, nebraska] = events as [Oe417Event, Oe417Event, Oe417Event, Oe417Event, Oe417Event];
  assert.deepEqual(multnomah.states, ["OR"], "Washington in 'Oregon Counties: …' is a county");
  assert.deepEqual(yamhill.states, ["OR"]);
  assert.deepEqual(island.states, ["PR"], "North Part of the Island, region PR");
  assert.equal(nebraska.began, "2006-12-30");
  assert.equal(nebraska.restored, "2007-01-06", "2:25 p.m. January 06");
  assert.equal(nebraska.restored_time, "14:25");
});

test("DOE's 2012 columns: the header repeated mid-sheet is skipped; UNK and N/A are unknown", () => {
  const { events } = parseOe417Rows(realRows(2012), "2012_Annual_Summary.xls", ref);
  assert.deepEqual(events.map((e) => e.began), ["2012-01-04", "2012-01-05", "2012-02-28", "2012-02-28", "2012-03-02"]);
  assert.deepEqual(events.map((e) => e.outage), [false, false, true, false, true]);
  assert.deepEqual((events[4] as Oe417Event).states, ["AL", "TN"]);
  assert.equal((events[4] as Oe417Event).customers, null);
});

test("2024's names: 'End of report' and the totals are skipped; spaceless areas; a generator's failure is equipment", () => {
  const { events } = parseOe417Rows(realRows(2024), "2024_Annual_Summary.xlsx", ref);
  assert.equal(events.length, 5);
  assert.deepEqual(events.map((e) => e.states), [["AR"], ["PR"], ["MS", "LA", "TX"], ["AL", "GA"], ["AR"]], "Mississippi County, Arkansas is AR alone");
  assert.equal((events[1] as Oe417Event).cause, "equipment");
  assert.equal((events[0] as Oe417Event).began_time, "00:00");
  assert.equal((events[2] as Oe417Event).restored, undefined, "N/A");
  assert.equal(ref.types["generator loss or failure not due to fuel supply interruption or deficiency or transmission failure."]?.cause, "equipment");
  assert.equal(ref.types["wild land fire"]?.cause, "weather");
});

test("parseArea: a name before County, Counties, Parish or River isn't the state; PECO's lists; no territory from a code", () => {
  const cases: [string, string[]][] = [
    ["Bucks, Chester, Delaware, Montgomery, and Philadelphia Counties, Pennsylvania", ["PA"]],
    ["Washington, DC, Montgomery and Prince Georges Counties, Maryland", ["DC", "MD"]],
    ["Oregon Counties: Multnomah, Clackamas, Washington, Marion", ["OR"]],
    ["San Juan County, Utah", ["UT"]],
    ["San Juan County, New Mexico", ["NM"]],
    ["Mississippi County, Arkansas", ["AR"]],
    ["Miami County, Kansas", ["KS"]],
    ["Nevada County, California", ["CA"]],
    ["Lower Colorado River Authority", []],
    ["Manitoba, Minnesota, North Dakota. Midwest ISO's Market subregions: OTP, NSP, GRE, ALTW, MP", ["MN", "ND"]],
    ["Island Wide", []],
    ["LUMA Energy", ["PR"]],
    // A list's own state before Counties stays; a name in the list before Counties doesn't.
    ["Florida counties of Collier, Charlotte and Lee", ["FL"]],
    ["Southern New Jersey Counties", ["NJ"]],
    ["Sacramento County", ["CA"]],
    ["Montgomery and Delaware Counties, Pennsylvania", ["PA"]],
    ["Clackamas and Washington Counties, Oregon", ["OR"]],
    // In colon form, a state written without its colon still counts.
    ["Oklahoma: Arkansas", ["OK", "AR"]],
    ["Alabama: Georgia", ["AL", "GA"]],
    ["Massachusetts: Connecticut: Rhode Island: New Hampshire: Vermont: Maine", ["MA", "CT", "RI", "NH", "VT", "ME"]],
    ["Kansas, Missouri: Jackson County, Platte County, Clay County, Cass County", ["KS", "MO"]],
    ["Fort Washington, Maryland", ["MD"]],
  ];
  for (const [area, want] of cases) assert.deepEqual(parseArea(area, ref), want, area);
});

test("times and counts: noon, midnight, a space after the colon, two dots; '6 (utilities)' isn't six customers; All is an outage", () => {
  assert.equal(readTime("4/29/03, 12:00 noon"), "12:00");
  assert.equal(readTime("Midnight"), "00:00");
  assert.equal(readTime("12:00 midnight"), "00:00");
  assert.equal(readTime("9: 52 a.m."), "09:52");
  assert.equal(readTime("8:00 p.m.."), "20:00");
  assert.equal(readCount("6 (utilities)"), undefined);
  assert.equal(readCount("200,000 (Peak)"), 200_000);
  const header = rows2019[1] as string[];
  const all = ["October", "10/10/2004", "5:09 PM", "", "", "Island Wide", "PR", "", "Breaker Failure", "All", "All"];
  const e = parseOe417Rows([header, all], FILE, ref).events[0] as Oe417Event;
  assert.equal(e.outage, true);
  assert.deepEqual(e.states, ["PR"]);
  // "12:00 midnight" on the begin date is the end of that day; another time before the start is listed.
  const midnight = ["October", "10/10/2004", "5:09 PM", "10/10/2004", "12:00 midnight", "Texas:", "TRE", "", "Severe Weather", "0", "0"];
  const mid = parseOe417Rows([header, midnight], FILE, ref);
  assert.deepEqual([mid.events[0]?.restored, mid.events[0]?.restored_time], ["2004-10-11", "00:00"]);
  const early = ["October", "10/10/2004", "5:09 PM", "10/10/2004", "3:00 PM", "Texas:", "TRE", "", "Severe Weather", "0", "0"];
  assert.match(parseOe417Rows([header, early], FILE, ref).issues.join("\n"), /restored at 15:00 on the day it began at 17:09/);
  const odd = ["October", "10/10/2004", "Evening", "", "", "Texas:", "TRE", "", "Severe Weather", "0", "0"];
  assert.match(parseOe417Rows([header, odd], FILE, ref).issues.join("\n"), /row 2: time began "Evening" isn't read/);
});

test("download: an HTTP error is 'couldn't ask', apart from changes; a saved year DOE no longer posts is gone", async () => {
  const rawDir = join(mkdtempSync(join(tmpdir(), "oo-oe417-")), "raw/oe417");
  const now = new Date("2026-12-04T10:00:00Z");
  await downloadOe417({ rawDir, http: fakeHttp({ "2019_Annual_Summary.xls": OLE }).http, years: [2019], check: false, now });
  const down = async (url: string) => (url.includes("2018") ? new Response("busy", { status: 503 }) : new Response(new Uint8Array(HTML), { status: 200 }));
  const r = await downloadOe417({ rawDir, http: down, years: [2018, 2019], check: true, now });
  assert.deepEqual(r.failed, ["https://doe417.pnnl.gov/summaries/2018_Annual_Summary.xlsx: HTTP 503"]);
  assert.deepEqual(r.gone, [2019]);
  assert.deepEqual([r.added, r.changed, r.notPosted], [[], [], []]);
  const thrown = await downloadOe417({ rawDir, http: async () => Promise.reject(new Error("socket hang up")), years: [2020], check: true, now });
  assert.deepEqual(thrown.failed, ["https://doe417.pnnl.gov/summaries/2020_Annual_Summary.xlsx: socket hang up"]);
});

test("decisions: in one second the later line wins; a merged incident's link and the kept one's dismiss are one pair; a gone event's link can be dismissed; a bad line is skipped", async () => {
  const { decisionAllowed, officialLists, pairDecisions } = await import("../src/official/decisions.ts");
  const { buildOfficialData } = await import("../src/build/official.ts");
  const { readIncidents } = await import("../src/build/site-data.ts");
  const refDir = join(repo, "data/reference");
  const sameSecond = { at: "2026-12-04T10:00:00Z" };
  // A link, then a dismiss in the same second: "dismiss" sorts before "link", but the file's order decides.
  const a = folder([{ ...decide(1, "link", "oe417-20190116-aaaaaa", "cs1-0018"), ...sameSecond }, { ...decide(1, "dismiss", "oe417-20190116-aaaaaa", "cs1-0018"), ...sameSecond }]);
  assert.equal(pairDecisions(a).get("oe417-20190116-aaaaaa cs1-0018")?.decision, "dismiss");
  // A link to cs1-0020 (merged into cs1-0018), then N on the kept incident: unlinked, in the desk and the build.
  const b = folder([decide(1, "link", "oe417-20190116-aaaaaa", "cs1-0020"), decide(2, "dismiss", "oe417-20190116-aaaaaa", "cs1-0018")]);
  const lists = officialLists(b, refDir);
  assert.deepEqual(lists.linked, []);
  assert.deepEqual(lists.candidates, [], "decided, by the kept incident");
  const incidents = readIncidents(b, refDir).map((f) => f.incident);
  assert.equal(buildOfficialData({ dataDir: b, referenceDir: refDir, outDir: join(b, "out"), incidents }).linked, 0);
  // A link to an event the import no longer has is listed, and N may dismiss it.
  const c = folder([decide(1, "link", "oe417-20190116-cccccc", "cs1-0018")]);
  const gone = officialLists(c, refDir).linked;
  assert.deepEqual(gone.map((x) => [x.event.id, x.event.event_type, x.incident.id]), [["oe417-20190116-cccccc", "No longer in DOE's files", "cs1-0018"]]);
  assert.equal(decisionAllowed({ candidates: [], linked: gone }, "oe417-20190116-cccccc", "cs1-0018", "dismiss"), true);
  // A line that fails its schema is skipped (validate reports it), and the rest still count.
  const d = folder([decide(1, "link", "oe417-20190116-aaaaaa", "cs1-0018")]);
  appendFileSync(join(d, "reviews/2026-12.jsonl"), `${JSON.stringify({ at: at(2), decision: "dismiss", id: "cs1-0018" })}\nnot json "link"\n`);
  assert.equal(pairDecisions(d).get("oe417-20190116-aaaaaa cs1-0018")?.decision, "link");
});

test("validate: a stored cause that oe417-types.json no longer gives, and a state without an anchor, are errors", async () => {
  const { validateOfficial } = await import("../src/validate.ts");
  const dataDir = folder();
  const file = join(dataDir, "official/oe417/2019.json");
  const year = JSON.parse(readFileSync(file, "utf8"));
  year.events[0].cause = "weather";
  year.events[1].states = ["ZZ"];
  writeFileSync(file, `${JSON.stringify(year, null, 2)}\n`);
  const r = validateOfficial(dataDir, join(repo, "data/reference"));
  assert.match(r.errors.join("\n"), /oe417-20190116-aaaaaa: cause weather, but oe417-types\.json says equipment: re-run npm run official:import/);
  assert.match(r.errors.join("\n"), /oe417-20190116-bbbbbb: state ZZ has no anchor in us-anchors\.json/);
});

test("the CSV keeps DOE's words in their own columns, beside the number read from them", async () => {
  const { oe417Csv } = await import("../src/build/official.ts");
  const csv = oe417Csv([
    { ...meEvent("oe417-20190116-aaaaaa", { demand_mw: null, demand_text: "Approx. 18,500 MW, in MISO area:", customers: null }), incidents: [] },
    { ...meEvent("oe417-20190116-bbbbbb", { demand_mw: 500, demand_text: "500-1000" }), incidents: [] },
  ]).split("\n");
  assert.match(csv[0] as string, /,incidents,demand_as_written,customers_as_written$/);
  assert.match(csv[1] as string, /,Unknown,Unknown,,"Approx\. 18,500 MW, in MISO area:",$/);
  assert.match(csv[2] as string, /,500,1400,,500-1000,$/);
});
