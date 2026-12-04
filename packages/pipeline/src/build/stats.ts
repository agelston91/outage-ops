// stats.json: the scoreboard's numbers.
import { CAUSES } from "@oo/schema";
import type { Cause, Reference } from "@oo/schema";
import { usFederalHoliday } from "./holidays.ts";
import type { MonthStats, Published, SiteStats } from "./types.ts";

const zeroByCause = () => Object.fromEntries(CAUSES.map((c) => [c, 0])) as Record<Cause, number>;
const bump = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
/** Most first; ties in key order, so the output never depends on file order. */
const ranked = (counts: Map<string, number>) =>
  [...counts].sort(([a, m], [b, n]) => n - m || (a < b ? -1 : a > b ? 1 : 0));

export function buildStats(incidents: Published[], ref: Reference, asOf: string): SiteStats {
  const byCause = zeroByCause();
  const years = new Map<number, SiteStats["byYear"][number]>();
  const months = new Map<string, MonthStats & { countrySet: Set<string> }>();
  const agents = new Map<string, number>();
  const countries = new Map<string, number>();
  const usRegions = new Map<string, number>();
  const targets = new Map<string, number>();
  let fires = 0;
  let deaths = 0;
  let customersTotal = 0;
  let usFederalHolidays = 0;

  for (const i of incidents) {
    byCause[i.cause]++;
    const year = Number(i.date.slice(0, 4));
    const y = years.get(year) ?? { year, total: 0, byCause: zeroByCause() };
    y.total++;
    y.byCause[i.cause]++;
    years.set(year, y);
    if (i.date_precision !== "year") {
      const month = i.date.slice(0, 7);
      const m = months.get(month) ?? { month, total: 0, byCause: zeroByCause(), squirrels: 0, countries: 0, countrySet: new Set<string>() };
      m.total++;
      m.byCause[i.cause]++;
      if (i.agent === "squirrel") m.squirrels++;
      m.countrySet.add(i.place.country);
      months.set(month, m);
    }
    if (i.agent) bump(agents, i.agent);
    bump(countries, i.place.country);
    if (i.place.country === "US" && i.place.region) bump(usRegions, i.place.region);
    for (const t of new Set(i.targets ?? [])) bump(targets, t);
    if (i.fire) fires++;
    deaths += i.deaths ?? 0;
    if (typeof i.customers === "number") customersTotal += i.customers;
    if (i.place.country === "US" && i.date_precision === "day" && usFederalHoliday(i.date)) usFederalHolidays++;
  }

  return {
    asOf,
    total: incidents.length,
    byCause,
    byAgent: ranked(agents).map(([agent, count]) => ({ agent, label: ref.agents[agent]?.label ?? agent, count })),
    byYear: [...years.values()].sort((a, b) => a.year - b.year),
    byMonth: [...months.values()]
      .sort((a, b) => (a.month < b.month ? -1 : 1))
      .map(({ countrySet, ...m }) => ({ ...m, countries: countrySet.size })),
    byCountry: ranked(countries).map(([country, count]) => ({ country, count })),
    byUsRegion: ranked(usRegions).map(([region, count]) => ({ region, count })),
    targets: ranked(targets).map(([target, count]) => ({ target, label: ref.targets[target]?.label ?? target, count })),
    fires,
    deaths,
    customersTotal,
    usFederalHolidays,
  };
}
