import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadReference } from "@oo/schema";
import { parseCs1Csv } from "../src/cs1/parse.ts";
import {
  cs1RowToDraft,
  mapWaybackCode,
  normalizeAgent,
  normalizeCountry,
  normalizeTargets,
  parseCount,
  parseNotes,
} from "../src/cs1/normalize.ts";

const ref = loadReference(fileURLToPath(new URL("../../../data/reference/", import.meta.url)));
const csv = readFileSync(new URL("../../../data/raw/cs1/CyberSquirrel-map_data.csv", import.meta.url), "utf8");
const rows = parseCs1Csv(csv);

test("parseCs1Csv reads all 2,578 rows, numbered from 1", () => {
  assert.equal(rows.length, 2578);
  const first = rows[0];
  assert.equal(first?.row, 1);
  assert.equal(first?.date, "2020-11-17");
  assert.equal(first?.title, "Squirrelly situation: Critter causes South Carolina outages");
  assert.equal(first?.city, "Columbia");
  assert.equal(first?.region, "SC");
  assert.equal(rows[2577]?.row, 2578);
});

test("parseCs1Csv handles quoted commas, quotes and line breaks", () => {
  const header =
    "Date,Article Title,Opperative,City/Town,State/Provence,Country,Reference,WB?,Affected,Duration,Infrastructure,Holiday,Fire / Death / Notes,Species,Alt URL";
  const parsed = parseCs1Csv(`${header}\r\n2020-01-02,"A ""big"" one, really",Squirrel,Ames,IA,USA,https://x.test/a,Y,"1,400",-,,,"line one\nline two",,\r\n`);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]?.title, 'A "big" one, really');
  assert.equal(parsed[0]?.affected, "1,400");
  assert.equal(parsed[0]?.notes, "line one\nline two");
  assert.throws(() => parseCs1Csv("Date,Title\n2020-01-02,x\n"), /header/);
});

test("every agent maps, giving 41 animals: squirrel 1,261, bird 654, unidentified 198", () => {
  const counts = new Map<string, number>();
  for (const r of rows) {
    const { agent } = normalizeAgent(r.agent, ref);
    counts.set(agent, (counts.get(agent) ?? 0) + 1);
  }
  assert.equal(counts.size, 41);
  assert.equal(counts.get("squirrel"), 1261);
  assert.equal(counts.get("bird"), 654);
  assert.equal(counts.get("unidentified"), 198);
  for (const agent of counts.keys()) assert.equal(ref.agents[agent]?.cause, "animal", agent);
});

test("normalizeAgent: misspellings, bird words, two animals, and unmapped values", () => {
  assert.equal(normalizeAgent("unknwon", ref).agent, "unidentified");
  assert.equal(normalizeAgent("Animal", ref).agent, "unidentified");
  assert.deepEqual(normalizeAgent("Eagle", ref), { agent: "bird", species: "Eagle" });
  assert.deepEqual(normalizeAgent("BIRD", ref), { agent: "bird" });
  assert.deepEqual(normalizeAgent("Squirrel, Cat", ref), { agent: "squirrel", note: "also: cat" });
  assert.deepEqual(normalizeAgent("Martin", ref), { agent: "marten" });
  assert.deepEqual(normalizeAgent("Possom", ref), { agent: "possum" });
  assert.throws(() => normalizeAgent("Dragon", ref), /Dragon/);
});

test("normalizeCountry: spellings, UK nations, Oceania, and US rows from elsewhere", () => {
  const code = (country: string, region = "") => normalizeCountry(country, region, ref).country;
  assert.equal(code("Phillipines"), "PH");
  assert.equal(code("Tawain"), "TW");
  assert.equal(code("Tiawan"), "TW");
  assert.equal(code("Neatherlands"), "NL");
  assert.equal(code("Isreal"), "IL");
  assert.equal(code("Columbia"), "CO");
  assert.equal(code("USA"), "US");
  assert.equal(code("CAN"), "CA");
  assert.equal(code("FR"), "FR");
  assert.deepEqual(normalizeCountry("Scotland", "South Lanarkshire", ref), { country: "GB", region: "SCT", issues: [] });
  assert.deepEqual(normalizeCountry("Tasmania", "", ref), { country: "AU", region: "TAS", issues: [] });
  assert.deepEqual(normalizeCountry("OCE", "TM", ref), { country: "AU", region: "TAS", issues: [] });
  assert.deepEqual(normalizeCountry("OCE", "QL", ref), { country: "AU", region: "QLD", issues: [] });
  assert.deepEqual(normalizeCountry("United States", "Guam", ref), { country: "GU", issues: [] });
  assert.deepEqual(normalizeCountry("United States", "Gaum", ref), { country: "GU", issues: [] });
  assert.deepEqual(normalizeCountry("United States", "PR", ref), { country: "PR", issues: [] });
  assert.deepEqual(normalizeCountry("Canada", "PEI", ref), { country: "CA", region: "PE", issues: [] });
  assert.deepEqual(normalizeCountry("Australia", "QSL", ref), { country: "AU", region: "QLD", issues: [] });

  for (const region of ["SK", "BC", "ON", "NB", "MH", "PN", "IO"]) {
    const result = normalizeCountry("United States", region, ref);
    assert.equal(result.country, "US", region);
    assert.equal(result.region, region);
    assert.equal(result.issues.length, 1, region);
  }
  assert.throws(() => normalizeCountry("Atlantis", "", ref), /Atlantis/);
});

test("parseCount and mapWaybackCode", () => {
  assert.equal(parseCount(""), undefined);
  assert.equal(parseCount("-"), null);
  assert.equal(parseCount("--"), null);
  assert.equal(parseCount("1,400"), 1400);
  assert.equal(parseCount("60"), 60);
  assert.throws(() => parseCount("about 5"), /about 5/);
  assert.deepEqual(["Y", "B", "E", "N", "R", ""].map(mapWaybackCode), ["Y", "B", "E", "N", "N", "N"]);
});

test("normalizeTargets", () => {
  assert.deepEqual(normalizeTargets("traffic lights", ref), { targets: ["traffic_signals"], leftovers: [] });
  assert.deepEqual(normalizeTargets("3 schools", ref), { targets: ["school"], leftovers: [] });
  assert.deepEqual(normalizeTargets("courthouse library city hall", ref), {
    targets: ["courthouse", "library", "government"],
    leftovers: [],
  });
  assert.deepEqual(normalizeTargets("school, traffic lights, schools", ref), {
    targets: ["school", "traffic_signals"],
    leftovers: [],
  });
  assert.deepEqual(normalizeTargets("transformer explosion", ref), { targets: [], leftovers: ["transformer explosion"] });
  assert.deepEqual(normalizeTargets("-", ref), { targets: [], leftovers: [] });
});

test("parseNotes finds deaths and fire", () => {
  assert.equal(parseNotes("3 dead", "").deaths, 3);
  assert.deepEqual(parseNotes("2 deaths, fire", ""), { fire: true, deaths: 2, notes: "2 deaths, fire" });
  assert.equal(parseNotes("", "fire solar").fire, true);
  assert.equal(parseNotes("1 teenager dead", "").deaths, 1);
  assert.equal(parseNotes("death", "").deaths, 1);
  assert.deepEqual(parseNotes("", ""), { fire: false });
  assert.equal(parseNotes("firefighters on scene", "").fire, false);
});

test("across all rows: fire in 154 rows and 8 deaths", () => {
  const parsed = rows.map((r) => parseNotes(r.notes, r.infrastructure));
  assert.equal(parsed.filter((p) => p.fire).length, 154);
  assert.equal(parsed.reduce((sum, p) => sum + (p.deaths ?? 0), 0), 8);
});

test("cs1RowToDraft turns row 1 into a draft incident", () => {
  const { draft, issues } = cs1RowToDraft(rows[0]!, ref);
  assert.equal(draft.id, "cs1-0001");
  assert.equal(draft.status, "published");
  assert.equal(draft.cause, "animal");
  assert.equal(draft.agent, "squirrel");
  assert.deepEqual(draft.place, { city: "Columbia", region: "SC", country: "US" });
  assert.equal(draft.customers, 1800);
  assert.equal("duration_min" in draft, false);
  assert.equal(draft.sources.length, 1);
  assert.match(draft.sources[0]?.url ?? "", /^https:\/\/apnews\.com\//);
  assert.equal(draft.sources[0]?.archive?.status, "N");
  assert.equal(draft.origin, "cs1");
  assert.equal(draft.cs1_row, 1);
  assert.deepEqual(issues, []);
});

test("cs1RowToDraft keeps rows without a usable link, with an issue", () => {
  const byRow = (n: number) => cs1RowToDraft(rows[n - 1]!, ref);
  const noLink = byRow(167);
  assert.equal(noLink.draft.sources[0]?.url, undefined);
  assert.equal(noLink.draft.sources[0]?.title, noLink.draft.title);
  assert.ok(noLink.issues.some((i) => i.field === "url"));
  assert.equal(byRow(762).draft.sources[0]?.url, "https://twitter.com/matternst34/status/826192079554543618");
  const headline = byRow(827).draft.sources[0];
  assert.equal(headline?.url, undefined);
  assert.equal(headline?.title, "What was to blame for powercut to 18,000 properties in Winchester?");
});

test("cs1RowToDraft offers other readings for misfiled regions", () => {
  const fredericton = cs1RowToDraft(rows[1734]!, ref);
  assert.deepEqual(fredericton.draft.place, { city: "Fredericton", region: "NB", country: "US" });
  assert.deepEqual(fredericton.alternatives, [
    { country: "CA", region: "NB" },
    { country: "US", region: "NE" },
  ]);
  assert.ok(fredericton.issues.some((i) => i.field === "region"));
  assert.deepEqual(cs1RowToDraft(rows[0]!, ref).alternatives, []);
});
