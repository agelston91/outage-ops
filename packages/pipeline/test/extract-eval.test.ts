import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { Extraction } from "@oo/schema";
import { GOLD_COLUMNS, compareFields, gateResults, readGold, scoreAnswers } from "../src/eval/gold.ts";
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
