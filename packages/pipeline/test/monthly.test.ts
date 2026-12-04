// T5.1: stats.json's byMonth and the monthly line.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CAUSES, loadReference } from "@oo/schema";
import type { Cause } from "@oo/schema";
import { ALL_CAUSES_FROM, longMonth, monthLine } from "../src/build/monthly.ts";
import { publishedIncidents, readIncidents } from "../src/build/site-data.ts";
import { buildStats } from "../src/build/stats.ts";
import type { MonthStats, Published } from "../src/build/types.ts";

const ref = loadReference(fileURLToPath(new URL("../../../data/reference/", import.meta.url)));
const zero = () => Object.fromEntries(CAUSES.map((c) => [c, 0])) as Record<Cause, number>;
const month = (m: string, counts: Partial<Record<Cause, number>>, squirrels = 0, countries = 1): MonthStats => {
  const byCause = { ...zero(), ...counts };
  return { month: m, total: Object.values(byCause).reduce((a, b) => a + b, 0), byCause, squirrels, countries };
};

test("monthLine: the card's example, singulars, a fourth-place animals, cyberattacks only when there are any, and Sep", () => {
  assert.equal(monthLine(month("2026-11", { weather: 140, equipment: 61, animal: 48, vehicle: 30, unknown: 33 }, 20, 23)), "Nov '26: 312 outages; weather 140, equipment 61, animals 48 (squirrels 20); 23 countries");
  assert.equal(monthLine(month("1937-05", { animal: 1 })), "May '37: 1 outage; animals 1; 1 country");
  assert.equal(monthLine(month("2027-01", { weather: 9, equipment: 8, vehicle: 7, animal: 3 }, 0, 2)), "Jan '27: 27 outages; weather 9, equipment 8, vehicles 7, animals 3; 2 countries");
  assert.equal(monthLine(month("2027-02", { weather: 9, equipment: 8, vehicle: 7, cyber: 1 }, 0, 2)), "Feb '27: 25 outages; weather 9, equipment 8, vehicles 7, cyberattacks 1; 2 countries");
  assert.doesNotMatch(monthLine(month("2027-03", { weather: 2, animal: 1 })), /cyberattacks/);
  assert.match(monthLine(month("2017-09", { animal: 2 }, 1)), /^Sep '17: 2 outages; animals 2 \(squirrels 1\); 1 country$/);
  // Ties go in CAUSES order: animal before weather before equipment.
  assert.equal(monthLine(month("2027-04", { equipment: 2, weather: 2, animal: 2, vehicle: 2 })), "Apr '27: 8 outages; animals 2, weather 2, equipment 2; 1 country");
});

test("longMonth and ALL_CAUSES_FROM", () => {
  assert.equal(longMonth("2017-07"), "July 2017");
  assert.match(ALL_CAUSES_FROM, /^\d{4}-\d{2}-\d{2}$/);
});

test("byMonth: each year's months add up to its byYear total; a year-precision incident is in no month, a month-precision one in its month", () => {
  const incidents = publishedIncidents(readIncidents(fileURLToPath(new URL("../../../data/", import.meta.url)))) as Published[];
  const stats = buildStats(incidents, ref, "2026-12-04");
  const years = new Map<number, number>();
  for (const m of stats.byMonth) years.set(Number(m.month.slice(0, 4)), (years.get(Number(m.month.slice(0, 4))) ?? 0) + m.total);
  const yearOnly = new Map<number, number>();
  for (const i of incidents) if (i.date_precision === "year") yearOnly.set(Number(i.date.slice(0, 4)), (yearOnly.get(Number(i.date.slice(0, 4))) ?? 0) + 1);
  for (const y of stats.byYear) assert.equal((years.get(y.year) ?? 0) + (yearOnly.get(y.year) ?? 0), y.total, String(y.year));
  assert.deepEqual(stats.byMonth.map((m) => m.month), [...stats.byMonth.map((m) => m.month)].sort());

  const base = incidents[0] as Published;
  const made = (id: string, date: string, precision: "day" | "month" | "year", agent?: string, country = "US") =>
    ({ ...base, id, date, date_precision: precision, cause: "animal", ...(agent ? { agent } : {}), place: { country } }) as Published;
  const small = buildStats([made("a", "2020-01-01", "year"), made("b", "2020-03-01", "month", "squirrel"), made("c", "2020-03-15", "day", "bird", "CA")], ref, "2026-12-04");
  assert.deepEqual(small.byYear.map((y) => [y.year, y.total]), [[2020, 3]]);
  assert.deepEqual(small.byMonth, [{ month: "2020-03", total: 2, byCause: { ...zero(), animal: 2 }, squirrels: 1, countries: 2 }]);
});
