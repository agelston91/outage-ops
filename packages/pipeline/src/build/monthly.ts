// The monthly line (T5.1), CyberSquirrel1's habit: "Nov '26: 312 outages; weather 140, equipment 61, animals 48
// (squirrels 20); 23 countries". Pure, so the site and T5.1b's posts write the same words.
import { CAUSES } from "@oo/schema";
import type { Cause } from "@oo/schema";
import type { MonthStats } from "./types.ts";

/**
 * The day news intake began collecting every cause: the date of the first line in data/runs/ on main (T3.6's first
 * run, 2026-12-03T19:14:33Z). Before it, the map held only CyberSquirrel1's animals and the confirmed cyberattacks.
 */
export const ALL_CAUSES_FROM = "2026-12-03";

/** A fixed list, so September is "Sep" (en-GB's short form is "Sept"). */
export const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
export const MONTH_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;

/** Each cause in the line's words. */
export const CAUSE_WORDS: Record<Cause, string> = {
  animal: "animals",
  weather: "weather",
  equipment: "equipment",
  vehicle: "vehicles",
  planned: "planned",
  demand: "demand",
  vandalism: "vandalism",
  cyber: "cyberattacks",
  other: "other causes",
  unknown: "cause unknown",
};

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;

/** "2017-07" → "Jul '17". */
export function shortMonth(month: string): string {
  const [y = "", m = "1"] = month.split("-");
  return `${MONTH_SHORT[Number(m) - 1]} '${y.slice(2)}`;
}

/** "2017-07" → "July 2017". */
export function longMonth(month: string): string {
  const [y = "", m = "1"] = month.split("-");
  return `${MONTH_LONG[Number(m) - 1]} ${y}`;
}

/**
 * The month's line: its outages; the three causes with the most (ties in CAUSES order), then animals and cyberattacks
 * when they have outages and aren't among the three, never a zero; "(squirrels N)" after animals when N > 0; then
 * the countries.
 */
export function monthLine(m: MonthStats): string {
  const ranked = CAUSES.map((cause, order) => ({ cause, order, count: m.byCause[cause] ?? 0 }))
    .filter((c) => c.count > 0)
    .sort((a, b) => b.count - a.count || a.order - b.order);
  const shown = ranked.slice(0, 3).map((c) => c.cause);
  for (const extra of ["animal", "cyber"] as const) if ((m.byCause[extra] ?? 0) > 0 && !shown.includes(extra)) shown.push(extra);
  const causes = shown.map((c) => `${CAUSE_WORDS[c]} ${m.byCause[c].toLocaleString("en-GB")}${c === "animal" && m.squirrels > 0 ? ` (squirrels ${m.squirrels.toLocaleString("en-GB")})` : ""}`);
  return `${shortMonth(m.month)}: ${plural(m.total, "outage", "outages")}; ${causes.join(", ")}; ${plural(m.countries, "country", "countries")}`;
}
