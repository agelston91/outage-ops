// The monthly pages (T5.1): /monthly/ and /monthly/<YYYY-MM>/, worked out at build time from stats.json and the year
// files' points. Pure, so its tests can reach it.
import type { Incident } from "@oo/schema";
import type { IncidentProps, MonthStats, SiteStats } from "@oo/pipeline/build/types";
import { ALL_CAUSES_FROM, longMonth, monthLine } from "@oo/pipeline/build/monthly";
import { CAUSES, CAUSE_LABELS } from "./causes.ts";
import { formatCount, formatDate, formatDatePrecision, formatShortDate } from "./format.ts";
import { inWords } from "./incident.ts";
import type { Labels } from "./incident.ts";
import { href } from "./url.ts";

/** Months with fewer outages than this show no counts: a list says it all. */
export const MIN_FOR_COUNTS = 5;

/** The coverage note: before news intake, only animals and confirmed cyberattacks were collected. */
export const COVERAGE_NOTE = `Before ${formatDate(ALL_CAUSES_FROM)}, only animal outages and confirmed cyberattacks were collected; other causes here are incomplete.`;
/** Whether a month begins before every cause was collected: ALL_CAUSES_FROM's own month and every month before it. */
export const beforeAllCauses = (month: string) => month <= ALL_CAUSES_FROM.slice(0, 7);

export type MonthRow = { id: string; date: string; dateText: string; title: string; href: string; place: string; cause: string; customers: string };
export type MonthView = {
  month: string;
  heading: string;
  line: string;
  asOfText: string;
  coverageNote?: string;
  counts?: { causes: { label: string; count: number }[]; animals: { label: string; count: number }[]; countries: { label: string; count: number }[] };
  outages: MonthRow[];
  mapHref: string;
  prev?: { month: string; href: string; label: string };
  next?: { month: string; href: string; label: string };
};

const lastDay = (month: string) => {
  const [y = 0, m = 1] = month.split("-").map(Number);
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
};
/** Most first, ties by label, top `n`. */
const top = (counts: Map<string, number>, n: number) =>
  [...counts]
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .slice(0, n)
    .map(([label, count]) => ({ label, count }));
const link = (m: MonthStats | undefined, base?: string) => (m ? { month: m.month, href: href(`monthly/${m.month}/`, base), label: longMonth(m.month) } : undefined);

/** A year-file point with how precisely its date is known (the year files leave that out). */
export type MonthPoint = IncidentProps & { date_precision?: Incident["date_precision"] };

/**
 * The year files' points, each with its incident's date_precision, less those known only to their year: byMonth
 * leaves them out, so the month lists do too.
 */
export function monthPoints(points: IncidentProps[], incidents: Pick<Incident, "id" | "date_precision">[]): MonthPoint[] {
  const precision = new Map(incidents.map((i) => [i.id, i.date_precision]));
  return points.filter((p) => precision.get(p.id) !== "year").map((p) => ({ ...p, date_precision: precision.get(p.id) ?? "day" }));
}

/** Date order, an outage known only to its month after the dated ones: it isn't the 1st. */
const listKey = (p: MonthPoint) => (p.date_precision === "month" ? `${p.date.slice(0, 7)}-99` : p.date);

/** Everything a month's page shows, from its stats and its year-file points (through monthPoints). */
export function monthView(month: string, stats: SiteStats, points: MonthPoint[], labels: Labels, base?: string): MonthView {
  const at = stats.byMonth.findIndex((m) => m.month === month);
  const m = stats.byMonth[at];
  if (!m) throw new Error(`no outages in ${month}`);
  const own = points.filter((p) => p.date.startsWith(`${month}-`)).sort((a, b) => listKey(a).localeCompare(listKey(b)) || a.id.localeCompare(b.id));
  const asOf = formatDate(stats.asOf);
  let counts: MonthView["counts"];
  if (m.total >= MIN_FOR_COUNTS) {
    const animals = new Map<string, number>();
    const countries = new Map<string, number>();
    for (const p of own) {
      if (p.cause === "animal" && p.agent) animals.set(labels.agents[p.agent] ?? p.agent, (animals.get(labels.agents[p.agent] ?? p.agent) ?? 0) + 1);
      const name = labels.countries[p.country] ?? p.country;
      countries.set(name, (countries.get(name) ?? 0) + 1);
    }
    counts = {
      causes: CAUSES.map((c, order) => ({ label: CAUSE_LABELS[c], count: m.byCause[c], order }))
        .filter((c) => c.count > 0)
        .sort((a, b) => b.count - a.count || a.order - b.order)
        .map(({ label, count }) => ({ label, count })),
      animals: top(animals, 5),
      countries: top(countries, 5),
    };
  }
  const prev = link(stats.byMonth[at - 1], base);
  const next = link(stats.byMonth[at + 1], base);
  return {
    month,
    heading: longMonth(month),
    line: monthLine(m),
    asOfText: stats.asOf.slice(0, 7) === month ? `So far, as of ${asOf}` : `As of ${asOf}`,
    ...(beforeAllCauses(month) ? { coverageNote: COVERAGE_NOTE } : {}),
    ...(counts ? { counts } : {}),
    outages: own.map((p) => ({
      id: p.id,
      date: p.date,
      // As the incident page has it: "March 2020" for an outage known only to its month.
      dateText: p.date_precision === "month" ? formatDatePrecision(p.date, "month") : formatShortDate(p.date),
      title: p.title,
      href: href(`incident/${p.id}/`, base),
      place: p.place,
      cause: CAUSE_LABELS[p.cause],
      customers: inWords(p.customers, formatCount),
    })),
    mapHref: href(`?from=${month}-01&to=${lastDay(month)}`, base),
    ...(prev ? { prev } : {}),
    ...(next ? { next } : {}),
  };
}

/** /monthly/: every month's line, newest first, under year headings. */
export function monthIndex(stats: SiteStats, base?: string): { year: string; months: { month: string; href: string; line: string }[] }[] {
  const years = new Map<string, { month: string; href: string; line: string }[]>();
  for (const m of [...stats.byMonth].reverse()) {
    const y = m.month.slice(0, 4);
    years.set(y, [...(years.get(y) ?? []), { month: m.month, href: href(`monthly/${m.month}/`, base), line: monthLine(m) }]);
  }
  return [...years].map(([year, months]) => ({ year, months }));
}
