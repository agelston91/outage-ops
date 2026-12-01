// Dates and numbers in words, the same in the build and in the browser.

const longDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** "2026-12-01" or "2026-12-01T05:41:00Z" → "1 December 2026". Dates are local to the outage, so no time zone shift. */
export function formatDate(iso: string): string {
  const day = iso.length === 10 ? `${iso}T00:00:00Z` : iso;
  const date = new Date(day);
  if (Number.isNaN(date.getTime())) throw new Error(`Not an ISO 8601 date: "${iso}"`);
  return longDate.format(date);
}

const shortDate = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** "2019-01-16" → "16 Jan 2019", for tables. */
export function formatShortDate(iso: string): string {
  return shortDate.format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
}

const integer = new Intl.NumberFormat("en-GB");

/** 6330352 → "6,330,352" */
export const formatCount = (n: number) => integer.format(n);
