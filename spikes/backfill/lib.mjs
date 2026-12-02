// Shared helpers for the 2020–2026 animal-outage backfill (throwaway spike, not part of the pipeline).
import { createHash } from "node:crypto";

export const PERIOD_START = "2020-11-18"; // the day after CS1's last record (17 November 2020)
export const PERIOD_END = "2026-12-01";

const DAY = 86_400_000;
const utc = (iso) => new Date(`${iso}T00:00:00Z`);
const iso = (d) => d.toISOString().slice(0, 10);
export const addDays = (s, n) => iso(new Date(utc(s).getTime() + n * DAY));

/** ISO 8601 week of a YYYY-MM-DD date, as "YYYY-Www". */
export function isoWeek(s) {
  const d = utc(s);
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  const thursday = new Date(d.getTime() + (3 - dow) * DAY);
  const year = thursday.getUTCFullYear();
  const week = Math.floor((thursday.getTime() - Date.UTC(year, 0, 1)) / DAY / 7) + 1;
  return `${year}-W${String(week).padStart(2, "0")}`;
}

/** Monday and Sunday of an ISO week "YYYY-Www". */
export function weekRange(w) {
  const [y, n] = w.split("-W").map(Number);
  const jan4 = Date.UTC(y, 0, 4);
  const jan4dow = (new Date(jan4).getUTCDay() + 6) % 7;
  const monday = new Date(jan4 + ((n - 1) * 7 - jan4dow) * DAY);
  return { monday: iso(monday), sunday: addDays(iso(monday), 6) };
}

/**
 * Every ISO week of the period, grouped into month units by the week's Thursday (the ISO rule),
 * each week clipped to the period. The one December 2026 week (W49) joins November 2026.
 */
export function units() {
  const out = new Map();
  for (let monday = "2020-11-16"; monday <= PERIOD_END; monday = addDays(monday, 7)) {
    const week = isoWeek(monday);
    const thursday = addDays(monday, 3);
    let unit = thursday.slice(0, 7);
    if (unit === "2026-12") unit = "2026-11";
    const from = monday < PERIOD_START ? PERIOD_START : monday;
    const sunday = addDays(monday, 6);
    const to = sunday > PERIOD_END ? PERIOD_END : sunday;
    if (!out.has(unit)) out.set(unit, []);
    out.get(unit).push({ week, from, to });
  }
  return [...out].map(([unit, weeks]) => ({ unit, weeks }));
}

const DROP_PARAM = (k) => /^utm_/i.test(k) || ["fbclid", "gclid", "ocid"].includes(k.toLowerCase());

/**
 * Canonical link as docs/PLAN.md T3.1 defines it: unwrap Google redirect links, lower-case the
 * scheme and host, drop the fragment, utm_*, fbclid, gclid, ocid and a trailing slash.
 */
export function canonicalUrl(raw) {
  let u = new URL(raw.trim());
  if (/(^|\.)google\.[a-z.]+$/i.test(u.hostname) && u.pathname === "/url") {
    const inner = u.searchParams.get("url") ?? u.searchParams.get("q");
    if (inner) u = new URL(inner);
  }
  const query = u.search
    .replace(/^\?/, "")
    .split("&")
    .filter((pair) => pair !== "" && !DROP_PARAM(decodeURIComponent(pair.split("=")[0] ?? "")));
  let path = u.pathname;
  if (path.endsWith("/")) path = path.slice(0, -1);
  const auth = u.username ? `${u.username}${u.password ? `:${u.password}` : ""}@` : "";
  return `${u.protocol.toLowerCase()}//${auth}${u.host.toLowerCase()}${path}${query.length ? `?${query.join("&")}` : ""}`;
}

/** Queue id: "q-" plus the first 10 hex characters of sha1(canonical link of the first article). */
export const qidOf = (canonical) => `q-${createHash("sha1").update(canonical).digest("hex").slice(0, 10)}`;

const sortKeys = (value) => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sortKeys(value[k])]),
    );
  }
  return value;
};
/** Sorted keys, 2-space indent, trailing newline (the repo's file format). */
export const stableJson = (value) => `${JSON.stringify(sortKeys(value), null, 2)}\n`;

/** Great-circle distance in km. */
export function km(aLat, aLon, bLat, bLon) {
  const r = Math.PI / 180;
  const dLat = (bLat - aLat) * r;
  const dLon = (bLon - aLon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export const words = (s) => s.trim().split(/\s+/).filter(Boolean).length;
