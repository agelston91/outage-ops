import assert from "node:assert/strict";
import { test } from "node:test";
import { CAUSES } from "@oo/schema";
import type { Cause } from "@oo/schema";
import { ALL_CAUSES_FROM } from "@oo/pipeline/build/monthly";
import type { IncidentProps, MonthStats, SiteStats } from "@oo/pipeline/build/types";
import { COVERAGE_NOTE, monthIndex, monthPoints, monthView } from "./monthly.ts";

const labels = { agents: { squirrel: "Squirrel", bird: "Bird" }, targets: {}, countries: { US: "United States", CA: "Canada" } };
const zero = () => Object.fromEntries(CAUSES.map((c) => [c, 0])) as Record<Cause, number>;
const month = (m: string, counts: Partial<Record<Cause, number>>): MonthStats => {
  const byCause = { ...zero(), ...counts };
  return { month: m, total: Object.values(byCause).reduce((a, b) => a + b, 0), byCause, squirrels: 0, countries: 1 };
};
const stats = (byMonth: MonthStats[], asOf = "2026-12-04") => ({ asOf, byMonth }) as SiteStats;
const point = (id: string, date: string, over: Partial<IncidentProps> = {}): IncidentProps => ({
  id,
  date,
  cause: "animal",
  agent: "squirrel",
  title: `Outage ${id}`,
  place: "Columbia, SC, US",
  country: "US",
  customers: 100,
  targets: [],
  fire: false,
  precision: "city",
  ...over,
});

const allCausesMonth = ALL_CAUSES_FROM.slice(0, 7);
const next = (m: string) => {
  const [y = 0, mm = 1] = m.split("-").map(Number);
  return mm === 12 ? `${y + 1}-01` : `${y}-${String(mm + 1).padStart(2, "0")}`;
};

test("the coverage note: ALL_CAUSES_FROM in words, on its own month and every month before, never after", () => {
  assert.match(COVERAGE_NOTE, /^Before \d{1,2} [A-Z][a-z]+ \d{4}, only animal outages and confirmed cyberattacks were collected; other causes here are incomplete\.$/);
  const s = stats([month("2017-07", { animal: 1 }), month(allCausesMonth, { animal: 1 }), month(next(allCausesMonth), { weather: 1 })], "2027-03-01");
  const pts = [point("a", "2017-07-04"), point("b", `${allCausesMonth}-15`), point("c", `${next(allCausesMonth)}-02`, { cause: "weather" })];
  assert.equal(monthView("2017-07", s, pts, labels, "/").coverageNote, COVERAGE_NOTE);
  assert.equal(monthView(allCausesMonth, s, pts, labels, "/").coverageNote, COVERAGE_NOTE);
  assert.equal(monthView(next(allCausesMonth), s, pts, labels, "/").coverageNote, undefined);
});

test("4 outages give no counts, 5 do: causes most first, then the commonest animals and countries", () => {
  const four = [1, 2, 3, 4].map((d) => point(`f${d}`, `2018-05-0${d}`));
  assert.equal(monthView("2018-05", stats([month("2018-05", { animal: 4 })]), four, labels, "/").counts, undefined);
  const five = [
    ...four.map((p) => ({ ...p, date: p.date.replace("2018-05", "2018-06") })),
    point("w", "2018-06-09", { cause: "weather", agent: undefined, country: "CA" }),
  ];
  const view = monthView("2018-06", stats([month("2018-06", { animal: 4, weather: 1 })]), five, labels, "/");
  assert.deepEqual(view.counts, {
    causes: [
      { label: "Animals", count: 4 },
      { label: "Weather and falling trees", count: 1 },
    ],
    animals: [{ label: "Squirrel", count: 4 }],
    countries: [
      { label: "United States", count: 4 },
      { label: "Canada", count: 1 },
    ],
  });
});

test("previous and next skip months without outages; 'So far' only in asOf's month; outages in date order; the map link spans the month", () => {
  const s = stats([month("2016-02", { animal: 1 }), month("2016-07", { animal: 2 }), month("2017-01", { animal: 1 })], "2016-07-20");
  const pts = [point("z", "2016-07-30"), point("y", "2016-07-03"), point("x", "2016-02-29"), point("w", "2017-01-01")];
  const july = monthView("2016-07", s, pts, labels, "/oo/");
  assert.deepEqual(july.prev, { month: "2016-02", href: "/oo/monthly/2016-02/", label: "February 2016" });
  assert.deepEqual(july.next, { month: "2017-01", href: "/oo/monthly/2017-01/", label: "January 2017" });
  assert.equal(july.heading, "July 2016");
  assert.equal(july.asOfText, "So far, as of 20 July 2016");
  assert.deepEqual(july.outages.map((o) => [o.id, o.dateText, o.href]), [
    ["y", "3 Jul 2016", "/oo/incident/y/"],
    ["z", "30 Jul 2016", "/oo/incident/z/"],
  ]);
  assert.equal(july.mapHref, "/oo/?from=2016-07-01&to=2016-07-31");
  const feb = monthView("2016-02", s, pts, labels, "/oo/");
  assert.equal(feb.prev, undefined);
  assert.equal(feb.asOfText, "As of 20 July 2016");
  assert.equal(feb.mapHref, "/oo/?from=2016-02-01&to=2016-02-29");
  assert.equal(monthView("2017-01", s, pts, labels, "/oo/").next, undefined);
  assert.throws(() => monthView("2016-03", s, pts, labels, "/oo/"), /no outages in 2016-03/);
});

test("customers in words; year-only incidents are left out of the lists", () => {
  const s = stats([month("2019-01", { animal: 3 })]);
  const pts = [point("a", "2019-01-02", { customers: null }), point("b", "2019-01-03", { customers: undefined }), point("c", "2019-01-04", { customers: 1400 }), point("yr", "2019-01-01")];
  const kept = monthPoints(pts, [{ id: "yr", date_precision: "year" }, { id: "a", date_precision: "day" }]);
  assert.deepEqual(kept.map((p) => p.id), ["a", "b", "c"]);
  assert.deepEqual(monthView("2019-01", s, kept, labels, "/").outages.map((o) => o.customers), ["Not reported", "Not checked", "1,400"]);
  assert.deepEqual(kept.map((p) => p.date_precision), ["day", "day", "day"]);
});

test("an outage known only to its month reads as the month, as its page does, after the dated ones", () => {
  const s = stats([month("2020-03", { animal: 3 })]);
  const pts = monthPoints(
    [point("m", "2020-03-01"), point("d2", "2020-03-02"), point("d1", "2020-03-01")],
    [{ id: "m", date_precision: "month" }, { id: "d1", date_precision: "day" }, { id: "d2", date_precision: "day" }],
  );
  assert.deepEqual(monthView("2020-03", s, pts, labels, "/").outages.map((o) => [o.id, o.dateText]), [
    ["d1", "1 Mar 2020"],
    ["d2", "2 Mar 2020"],
    ["m", "March 2020"],
  ]);
});

test("/monthly/: newest first under year headings, each line linking to its page", () => {
  const index = monthIndex(stats([month("2016-02", { animal: 1 }), month("2016-07", { animal: 2 }), month("2017-01", { cyber: 1 })]), "/");
  assert.deepEqual(index, [
    { year: "2017", months: [{ month: "2017-01", href: "/monthly/2017-01/", line: "Jan '17: 1 outage; cyberattacks 1; 1 country" }] },
    {
      year: "2016",
      months: [
        { month: "2016-07", href: "/monthly/2016-07/", line: "Jul '16: 2 outages; animals 2; 1 country" },
        { month: "2016-02", href: "/monthly/2016-02/", line: "Feb '16: 1 outage; animals 1; 1 country" },
      ],
    },
  ]);
});
