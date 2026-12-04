import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Extraction } from "@oo/schema";
import { GOLD_COLUMNS, changes, compareFields, englishCounts, gateResults, readGold, scoreAnswers } from "../src/eval/gold.ts";
import type { EvalAnswer, Gold } from "../src/eval/gold.ts";

const row = (over: Partial<Gold>): Gold => ({
  id: "000000000000",
  url: "https://news.example/a",
  title: "Squirrel knocks out power in Topeka",
  published: "2026-12-02T15:00:00Z",
  language: "English",
  is_power_outage: true,
  cause: "animal",
  agent: "squirrel",
  date: "2026-12-01",
  city: "Topeka",
  region: "KS",
  country: "US",
  customers: "3000",
  duration_min: "-",
  notes: "",
  ...over,
});
const extraction = (over: Partial<Extraction> = {}): Extraction => ({
  is_power_outage: true,
  cause: "animal",
  agent: "squirrel",
  date: "2026-12-01",
  date_basis: "text",
  place: { city: "Topeka", region: "KS", country: "US" },
  customers: 3000,
  duration_min: null,
  targets: [],
  fire: false,
  confidence: 0.9,
  evidence: [],
  ...over,
});
const ok = (id: string, e: Extraction): EvalAnswer => ({
  id,
  ok: true,
  extraction: e,
  flags: [],
  attempts: 1,
  usage: { input: 1000, output: 100, cacheRead: 600, cacheWrite: 0 },
  model: "claude-sonnet-5-5",
  hadText: true,
  ms: 1500,
});

test("readGold reads data/eval/gold.csv and refuses a file with other columns", () => {
  const gold = readGold(fileURLToPath(new URL("../../../data/eval/gold.csv", import.meta.url)));
  assert.equal(gold.length, 72);
  assert.equal(gold.filter((g) => g.is_power_outage).length, 32);
  assert.ok(gold.every((g) => /^[0-9a-f]{12}$/.test(g.id)));
  const dir = mkdtempSync(join(tmpdir(), "oo-gold-"));
  writeFileSync(join(dir, "bad.csv"), "id,url\nx,https://a.example\n");
  assert.throws(() => readGold(join(dir, "bad.csv")), new RegExp(`header must be ${GOLD_COLUMNS.join(",")}`));
});

test("fields compare as the rulebook reads them: accents, Saint and St, '-' against null or absent", () => {
  const g = row({ city: "Bay Saint Lawrence", region: "NS", country: "CA", customers: "-", agent: "", duration_min: "3.67" });
  const c = compareFields(g, extraction({ agent: undefined, place: { city: "Bay St. Lawrence", region: "ns", country: "CA" }, customers: null, duration_min: 3.6667 }));
  assert.deepEqual(c, { cause: true, agent: true, date: true, city: true, region: true, country: true, place: true, customers: true, duration: true });
  const absent = extraction({ place: { city: "Gâtineau", country: "CA" } });
  delete absent.customers;
  const d = compareFields(row({ city: "Gatineau", region: "", country: "CA", customers: "-" }), absent);
  assert.equal(d.city && d.region && d.customers, true);
  const wrong = compareFields(row({}), extraction({ customers: 4000, place: { city: "Wichita", region: "KS", country: "US" }, date: "2026-11-30" }));
  assert.equal(wrong.customers || wrong.city || wrong.place || wrong.date, false);
});

test("scores: precision and recall over every article, fields over those both call an outage, and the card's gates", () => {
  const gold = [
    row({ id: "a" }),
    row({ id: "b", city: "Lawrence" }),
    row({ id: "c" }),
    row({ id: "d", is_power_outage: false }),
    row({ id: "e", is_power_outage: false }),
  ];
  const answers: EvalAnswer[] = [
    ok("a", extraction()),
    ok("b", extraction()),
    { id: "c", ok: false, error: "no valid answer", attempts: 2, usage: { input: 2000, output: 200, cacheRead: 0, cacheWrite: 0 }, model: "claude-sonnet-5-5", hadText: true, ms: 3000 },
    ok("d", extraction()),
    ok("e", extraction({ is_power_outage: false })),
  ];
  const s = scoreAnswers(gold, answers, "claude-sonnet-5-5");
  assert.deepEqual([s.tp, s.fp, s.fn, s.tn, s.both], [2, 1, 1, 1, 2]);
  assert.equal(s.right.cause, 2);
  assert.equal(s.right.city, 1, "b's city is wrong");
  assert.equal(s.right.place, 1);
  const gates = gateResults(s);
  assert.deepEqual(
    gates.map((g) => [g.name, g.value, g.ok]),
    [
      ["outage precision", 2 / 3, false],
      ["cause", 1, true],
      ["city + country", 0.5, false],
    ],
  );
  assert.equal(s.usage.input, 6000);
  assert.ok(s.cost > 0);
});

test("the English a run gave: on the non-English outages a title_en and every quote's English (an answer without quotes counted apart), on the English rows none", () => {
  const gold = [
    row({ id: "es1", language: "Spanish", title: "Iguana provoca apagón en Corozal" }),
    row({ id: "de1", language: "German", title: "Marder legt Strom in Ludwigsburg lahm" }),
    row({ id: "es2", language: "Spanish", is_power_outage: false }),
    row({ id: "fr1", language: "French", title: "Un écureuil coupe le courant à Lyon" }),
    row({ id: "en1" }),
  ];
  const quote = "Una iguana provocó un apagón";
  const answers = [
    { ...ok("es1", extraction({ evidence: [quote], evidence_en: { [quote]: "An iguana caused a blackout" } })), titleEn: "Iguana causes blackout in Corozal" },
    { ...ok("de1", extraction({ evidence: ["Ein Marder"], evidence_en: {} })), titleEn: "Marten shuts down power in Ludwigsburg" },
    { ...ok("es2", extraction({ is_power_outage: false })), titleEn: "Something else" },
    { ...ok("fr1", extraction({ evidence: [] })), titleEn: "A squirrel cuts the power in Lyon" },
    { ...ok("en1", extraction({ evidence: ["A squirrel"], evidence_en: { "A squirrel": null } })), titleEn: null },
  ];
  assert.deepEqual(englishCounts(gold, answers), { foreign: 3, titled: 3, quoted: 1, unquoted: 1, english: 1, englishTitled: 0, englishQuoted: 0 });
});

test("against an earlier run, field by field: what was right then and is wrong now, and the other way round; wrong both times is neither", () => {
  const gold = [row({ id: "a1" }), row({ id: "a2", city: "Wichita" }), row({ id: "a3" }), row({ id: "a4", city: "Salina" }), row({ id: "a5", is_power_outage: false })];
  const at = (city: string) => extraction({ place: { city, region: "KS", country: "US" } });
  const before = [ok("a1", at("Topeka")), ok("a2", at("Topeka")), ok("a3", at("Topeka")), ok("a4", at("Topeka")), ok("a5", extraction({ is_power_outage: false }))];
  const after = [ok("a1", at("Lawrence")), ok("a2", at("Wichita")), ok("a3", at("Topeka")), ok("a4", at("Lawrence")), ok("a5", extraction())];
  const c = changes(gold, before, after);
  assert.deepEqual(c.worse, [
    'a1 "Squirrel knocks out power in Topeka": city gold "Topeka", then "Topeka", now "Lawrence"',
    'a1 "Squirrel knocks out power in Topeka": place gold "Topeka, US", then "Topeka, US", now "Lawrence, US"',
    'a5 "Squirrel knocks out power in Topeka": is_power_outage gold false, then false, now true',
  ]);
  assert.deepEqual(
    c.better.map((line) => line.split(":")[0]),
    ['a2 "Squirrel knocks out power in Topeka"', 'a2 "Squirrel knocks out power in Topeka"'],
    "a4, wrong both times, is in neither",
  );
});
