// Dates and numbers in words, the same in the build and in the browser.

const longDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** "2026-12-01" or "2026-12-01T05:41:00Z" → "1 December 2026". Dates are local to the outage, so no time zone shift. */
export function formatDate(iso: string): string {
  const day = iso.length === 10 ? `${iso}T00:00:00Z` : iso;
  const date = new Date(day);
  if (Number.isNaN(date.getTime())) throw new Error(`Not an ISO 8601 date: "${iso}"`);
  return longDate.format(date);
}

const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" });

/** "2026-12-02T19:23:05Z" → "2 December 2026, 19:23 UTC": when something ran, rather than where an outage was. */
export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (!/^\d{4}-\d{2}-\d{2}T/.test(iso) || Number.isNaN(date.getTime())) throw new Error(`Not an ISO 8601 time: "${iso}"`);
  return `${longDate.format(date)}, ${clock.format(date)} UTC`;
}

const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** "2019-01-16" → "16 Jan 2019", for tables. */
export function formatShortDate(iso: string): string {
  return shortDate.format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
}

const integer = new Intl.NumberFormat("en-GB");

/** 6330352 → "6,330,352" */
export const formatCount = (n: number) => integer.format(n);

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** Minutes in words: 90 → "1 hour 30 minutes", 3000 → "2 days 2 hours". */
export function formatDuration(minutes: number): string {
  if (minutes < 1) return "under a minute";
  const total = Math.round(minutes);
  const days = Math.floor(total / 1440);
  const hours = Math.floor((total % 1440) / 60);
  const mins = total % 60;
  if (days > 0) return [plural(days, "day"), hours > 0 ? plural(hours, "hour") : ""].filter(Boolean).join(" ");
  if (hours > 0) return [plural(hours, "hour"), mins > 0 ? plural(mins, "minute") : ""].filter(Boolean).join(" ");
  return plural(mins, "minute");
}

const monthYear = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

/** A date as precise as it is known: "16 January 2019", "December 2015" or "1937". */
export function formatDatePrecision(iso: string, precision: "day" | "month" | "year"): string {
  if (precision === "year") return iso.slice(0, 4);
  if (precision === "month") return monthYear.format(new Date(`${iso.slice(0, 7)}-01T00:00:00Z`));
  return formatDate(iso);
}
