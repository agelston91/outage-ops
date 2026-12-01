import assert from "node:assert/strict";
import { test } from "node:test";
import { CAUSES } from "./causes.ts";
import type { Cause } from "./causes.ts";
import { columnTitle, layoutYearBars, niceStep, yearColumns } from "./year-bars.ts";

const counts = (c: Partial<Record<Cause, number>>) => ({ ...Object.fromEntries(CAUSES.map((k) => [k, 0])), ...c }) as Record<Cause, number>;
const year = (y: number, c: Partial<Record<Cause, number>>) => ({
  year: y,
  total: Object.values(c).reduce((n, v) => n + (v ?? 0), 0),
  byCause: counts(c),
});
const archive = [year(1937, { animal: 1 }), year(1999, { animal: 4 }), year(2015, { animal: 432, cyber: 1 }), year(2017, { animal: 548 })];

test("early years share one column; from 2000 every year has one, empty years included", () => {
  const cols = yearColumns(archive);
  assert.deepEqual(cols.map((c) => c.key), ["earlier", ...Array.from({ length: 18 }, (_, k) => String(2000 + k))]);
  assert.deepEqual(cols[0]?.label, ["Before", "2000"]);
  assert.equal(cols[0]?.name, "1937 to 1999");
  assert.equal(cols[0]?.total, 5);
  assert.equal(cols.find((c) => c.key === "2001")?.total, 0);
  assert.deepEqual(yearColumns([year(2010, { animal: 2 }), year(2012, { animal: 1 })]).map((c) => c.key), ["2010", "2011", "2012"]);
  assert.deepEqual(yearColumns([]), []);
});

test("the value axis steps by 1, 2 or 5 times a power of ten", () => {
  assert.deepEqual([3, 9, 40, 548, 2000].map(niceStep), [1, 5, 10, 200, 500]);
});

test("columns stack causes from the baseline with a 2px gap, round only the top, and stay inside the plot", () => {
  const chart = layoutYearBars(archive);
  const y2015 = chart.bars.find((b) => b.key === "2015");
  assert.ok(y2015);
  assert.deepEqual(y2015.segments.map((s) => s.cause), ["animal", "cyber"]);
  assert.ok(!y2015.segments[0]?.d.includes("Q"), "the lower segment is square");
  assert.ok(y2015.segments[1]?.d.includes("Q"), "the top segment has rounded corners");
  assert.ok(chart.barWidth <= 24);
  assert.deepEqual(chart.causes, ["animal", "cyber"]);
  assert.equal(chart.peak?.key, "2017");
  assert.equal(chart.ticks[0]?.value, 0);
  assert.ok((chart.ticks.at(-1)?.value ?? 0) >= 548);
  for (const bar of chart.bars) assert.ok(bar.top >= chart.plot.top && bar.x >= chart.plot.left && bar.x + chart.barWidth <= chart.plot.right);
});

test("a column's hover text names the year, the total and each cause when there are several", () => {
  const cols = yearColumns(archive);
  const y2015 = cols.find((c) => c.key === "2015");
  assert.ok(y2015);
  assert.equal(columnTitle(y2015, ["animal", "cyber"]), "2015: 433 outages. Animals 432, Confirmed cyberattacks 1.");
  const y2017 = cols.find((c) => c.key === "2017");
  assert.ok(y2017);
  assert.equal(columnTitle(y2017, ["animal"]), "2017: 548 outages.");
});
