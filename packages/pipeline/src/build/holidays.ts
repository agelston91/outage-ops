// US federal holidays, for the scoreboard's "outages on US federal holidays".
import Holidays from "date-holidays";

const calendar = new Holidays("US");
const byYear = new Map<number, Map<string, string>>();

/** date-holidays applies today's rules to every year; these holidays began later. */
const FIRST_OBSERVED: Record<string, number> = { "Martin Luther King Jr. Day": 1986 };

function federalHolidays(year: number): Map<string, string> {
  const cached = byYear.get(year);
  if (cached) return cached;
  const days = new Map<string, string>();
  for (const h of calendar.getHolidays(year, "en")) {
    // A holiday on a weekend is observed on the Friday before or the Monday after, and that day is the
    // federal holiday. date-holidays files Veterans Day's observed day as a bank holiday, not a public one.
    if (h.type !== "public" && !(h.substitute === true && h.type === "bank")) continue;
    const base = h.name.replace(/ \(substitute day\)$/, "");
    if (year < (FIRST_OBSERVED[base] ?? 0)) continue;
    const name = h.substitute ? `${base} (observed)` : base;
    const day = h.date.slice(0, 10);
    const already = days.get(day);
    days.set(day, already && already !== name ? `${already} and ${name}` : name);
  }
  byYear.set(year, days);
  return days;
}

/** The US federal holiday on a YYYY-MM-DD date ("Thanksgiving Day", "Independence Day (observed)"), or undefined. */
export function usFederalHoliday(date: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Expected YYYY-MM-DD, got "${date}"`);
  return federalHolidays(Number(date.slice(0, 4))).get(date);
}
