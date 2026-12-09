// DOE's reports on the site's pages (T5.4): the credit, the years, a row's words, and an incident's reports. Pure, so
// its tests can reach it; the pages read the built oe417.json through lib/data.ts.
import type { OfficialData, Oe417Props } from "@oo/pipeline/build/official";
import { formatCount, formatDate, formatShortDate } from "./format.ts";

export const DOE_URL = "https://doe417.pnnl.gov/";
export const FOOTER_CREDIT = "Official reports: U.S. Department of Energy, Form DOE-417 summaries (public domain).";

/** "2002–2025", or one year. */
export const yearSpan = (years: number[]) => (years.length === 0 ? "" : years.length === 1 ? String(years[0]) : `${years[0]}–${years.at(-1)}`);

/** The credit every DOE page and every link to the CSV carries. */
export function officialCredit(data: Pick<OfficialData, "years" | "retrieved">): string {
  return `Source: U.S. Department of Energy (CESER), Electric Emergency Incident and Disturbance Report, Form DOE-417 (formerly OE-417), annual summaries ${yearSpan(data.years)}, doe417.pnnl.gov${data.retrieved ? `, retrieved ${formatDate(data.retrieved)}` : ""}. Public domain. Not endorsed by DOE; the links to news reports are ours.`;
}

export type YearSummary = { year: number; events: number; outages: number; linked: number };
export function yearSummaries(data: OfficialData): YearSummary[] {
  return data.years.map((year) => {
    const events = data.events.filter((e) => e.year === year);
    return { year, events: events.length, outages: events.filter((e) => e.outage).length, linked: events.filter((e) => e.incidents.length > 0).length };
  });
}

/**
 * DOE's figure in words: the number, with DOE's own words when it wrote more than a number ("500 MW (DOE: 500-1000)");
 * DOE's words alone where no number could be read ("Approx. 18,500 MW, in MISO area: …"); or "Unknown" where DOE
 * wrote that or left it blank.
 */
export const doeFigure = (n: number | null, unit: string, text?: string) =>
  n === null ? (text ?? "Unknown") : `${formatCount(n)}${unit ? ` ${unit}` : ""}${text ? ` (DOE: ${text})` : ""}`;

/** A row's date and time as DOE gives them, without a time zone. */
export const doeWhen = (date?: string, time?: string, short = false) => (date ? `${short ? formatShortDate(date) : formatDate(date)}${time ? `, ${time}` : ""}` : "No date given");

/** The events an incident is linked to, oldest first. */
export const reportsFor = (data: OfficialData | undefined, id: string): Oe417Props[] => (data ? data.events.filter((e) => e.incidents.includes(id)) : []);

/** Our words for an event's cause, outage and place. */
export function rowWords(e: Oe417Props, causeLabel: (c: string) => string): { cause: string; outage: string; states: string } {
  return { cause: causeLabel(e.cause), outage: e.outage ? "Yes" : "No", states: e.states.join(", ") || "Not placed" };
}
