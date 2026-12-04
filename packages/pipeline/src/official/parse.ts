// T5.4: reading one year of DOE's Form DOE-417 annual summary into events. Columns are matched by header name, dates
// and times are read from Excel's numbers or from text, and areas become state and territory codes. Linear scans
// only: DOE's text never makes the reader backtrack.
import { createHash } from "node:crypto";
import type { Oe417Event, Oe417Ref } from "@oo/schema";

/** The fields a header can map to. */
type Field = "month" | "began" | "began_time" | "restored" | "restored_time" | "area" | "nerc" | "alert" | "event_type" | "demand" | "customers";

/**
 * Header names (lower-cased, spaces collapsed, footnote marks dropped) → field, as read from every year's file on 4
 * December 2026: EIA's table for 2002–2010 (Date, Time, Area, Type of Disturbance, one Restoration column), DOE's for
 * 2011–2023 (with Month and Alert Criteria from 2015, Event Month in 2023), and 2024's new names (Date Began,
 * Customers Affected, no NERC Region).
 */
export const HEADERS: Record<string, Field> = {
  month: "month",
  "event month": "month",
  "date event began": "began",
  "date began": "began",
  date: "began",
  "time event began": "began_time",
  "time began": "began_time",
  time: "began_time",
  "date of restoration": "restored",
  "date restored": "restored",
  "restoration date": "restored",
  // EIA's one column, a day number with its time as the fraction (2002) or text with both (2003–2010).
  restoration: "restored",
  "restoration time": "restored",
  "time of restoration": "restored_time",
  "time restored": "restored_time",
  area: "area",
  "area affected": "area",
  "areas affected": "area",
  "nerc region": "nerc",
  "alert criteria": "alert",
  "event type": "event_type",
  "type of disturbance": "event_type",
  "demand loss (mw)": "demand",
  "loss (megawatts)": "demand",
  "number of customers affected": "customers",
  "customers affected": "customers",
};

const collapse = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
/** A header cell as a key: lower-case, spaces collapsed, a trailing footnote mark (1, 1[1], [1], *, †) dropped. */
export const headerKey = (s: string | undefined) =>
  collapse(s)
    .toLowerCase()
    .replace(/(\s*(\d+|\[\d+\]|[*†‡]))+$/u, "")
    .trim();

const NULLS = new Set(["", "unknown", "unk", "n/a", "na", "-", "--", "none reported", "not reported", "tbd", "ongoing"]);

/** Excel's 1900 date system: day 25569 is 1970-01-01 (Excel counts the fictional 29 February 1900). */
const fromSerial = (n: number) => new Date(Math.round((n - 25569) * 86_400_000));

/**
 * A date from an Excel day number or text (1/12/2019, 1/26/03, 2:00 a.m., 2019-01-12, January 12, 2019): YYYY-MM-DD,
 * or undefined. `year` reads EIA's restoration times that name only a month and day ("5:00 p.m. January 14").
 */
export function readDate(cell: string | undefined, year?: number): string | undefined {
  const s = collapse(cell).replace(/^(approx\.?|approximately|about|around|est\.?)\s+/i, "");
  if (NULLS.has(s.toLowerCase())) return undefined;
  if (/^\d+(\.\d+)?(e-?\d+)?$/i.test(s)) {
    const n = Number(s);
    if (n < 1 || n > 100_000) return undefined;
    return fromSerial(Math.floor(n)).toISOString().slice(0, 10);
  }
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})\b/.exec(s);
  if (m) {
    const y = m[3]?.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return valid(y, Number(m[1]), Number(m[2]));
  }
  m = /^(\d{4})-(\d{2})-(\d{2})\b/.exec(s);
  if (m) return valid(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^([A-Za-z]+)\.? (\d{1,2}),? (\d{4})$/.exec(s);
  if (m) {
    const month = MONTHS.indexOf((m[1] ?? "").slice(0, 3).toLowerCase()) + 1;
    if (month > 0) return valid(Number(m[3]), month, Number(m[2]));
  }
  // "5:00 p.m. January 14": a time, then a month and day of the file's year.
  m = /([A-Za-z]{3,})\.? (\d{1,2})$/.exec(s);
  if (m && year !== undefined) {
    const month = MONTHS.indexOf((m[1] ?? "").slice(0, 3).toLowerCase()) + 1;
    if (month > 0) return valid(year, month, Number(m[2]));
  }
  return undefined;
}
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
function valid(y: number, m: number, d: number): string | undefined {
  const iso = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const t = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === iso ? iso : undefined;
}

/** A time from an Excel day fraction (or a date-time number) or text (8:50 AM, 20:50, 0850 hours): HH:MM, or undefined. */
export function readTime(cell: string | undefined): string | undefined {
  const s = collapse(cell)
    .toLowerCase()
    .replace(/^(approx\.?|approximately|about|around|est\.?)\s+/, "")
    .replace(/\.{2,}$/, ".");
  if (NULLS.has(s)) return undefined;
  if (/^(12(:00)?\s*)?noon\b/.test(s)) return "12:00";
  if (/^(12(:00)?\s*)?midnight\b/.test(s)) return "00:00";
  if (/^\d*\.\d+(e-?\d+)?$|^0$|^\d(\.\d+)?e-\d+$/.test(s) || /^\d+\.\d+$/.test(s)) {
    const n = Number(s);
    const frac = n - Math.floor(n);
    const minutes = Math.round(frac * 1440) % 1440;
    return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
  }
  // A time first, as in "8:50 AM" or "2:00 p.m.", or in EIA's "5:00 p.m. January 14" and "1/26/03, 2:00 a.m." (whose
  // date is readDate's).
  const text = s.replace(/^\d{1,2}\/\d{1,2}\/\d{2,4},?\s*/, "");
  if (/^12(:00)?\s*noon\b/.test(text)) return "12:00";
  if (/^12(:00)?\s*midnight\b/.test(text)) return "00:00";
  const m = /^(\d{1,2}):?\s?(\d{2})(?::\d{2})?\s*(a\.?\s?m\.?|p\.?\s?m\.?)?(?:\s*(?:hours|hrs|[a-z]{1,4}t))?(?=$|\s+[a-z]{3,}\.? \d{1,2}$)/.exec(text);
  if (!m) return undefined;
  let h = Number(m[1]);
  const min = Number(m[2]);
  const half = m[3]?.[0];
  if (half) {
    if (h < 1 || h > 12) return undefined;
    h = (h % 12) + (half === "p" ? 12 : 0);
  }
  if (h > 23 || min > 59) return undefined;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/** A count as DOE gives it ("1,200", "Unknown", blank, "0"): a number, null for unknown, or undefined if unreadable. */
export function readCount(cell: string | undefined): number | null | undefined {
  const s = collapse(cell).toLowerCase();
  if (NULLS.has(s)) return null;
  // EIA's early tables write counts in words. One number with a plain qualifier is that number: "over 340,000" and
  // "more than 4,000" as CyberSquirrel1's columns are read, "500-600" its lower end, "1.5 million", "Est. 75",
  // "85,000 at peak", "102,842 (Georgia)". Anything else ("Under 50,000", two figures, a utility's name) isn't read.
  const plain = s
    .replace(/^(approx\.?|approximately|about|~|>|up to|over|more than|greater than|at least|nearly|almost|est\.?|estimated|peak)\s*/, "")
    .replace(/\s*(\((?![^()]*(utilit|compan|industrial|plant))[^()0-9]*\)|at peak,?|mw,?|customers?)\s*$/, "")
    .replace(/\+$/, "")
    .replace(/,/g, "")
    .replace(/^(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*\d+(?:\.\d+)?$/, "$1");
  const million = /^(\d+(?:\.\d+)?)\s*million$/.exec(plain);
  if (million) return Math.round(Number(million[1]) * 1_000_000);
  return /^\d+(\.\d+)?$/.test(plain) ? Number(plain) : undefined;
}

/** Whether a count cell is a plain number or DOE's Unknown, so nothing of DOE's wording is lost by reading it. */
const plainCount = (cell: string | undefined) => {
  const s = collapse(cell).toLowerCase();
  return NULLS.has(s) || /^\d{1,3}(,\d{3})*(\.\d+)?$|^\d+(\.\d+)?$/.test(s);
};

const LETTER = /[a-z]/;
const TERRITORIES = new Set(["PR", "GU", "VI", "AS", "MP"]);
/** The longest area name ending at `end` (exclusive) in the lower-cased text, as a whole word. */
function nameEndingAt(lower: string, end: number, names: string[]): string | undefined {
  for (const name of names) {
    const start = end - name.length;
    if (start < 0 || lower.slice(start, end) !== name) continue;
    if (start > 0 && LETTER.test(lower[start - 1] as string)) continue;
    return name;
  }
  return undefined;
}

/** "Washington" before County, Parish or D.C. names a county or the capital, not the state. */
const notTheState = (rest: string) => /^\s*(county|parish|d\.?\s?c\b)/.test(rest);

/**
 * The state and territory codes an Area Affected names, in order, each once. DOE's newer files write each as a name
 * and a colon ("Missouri: Jackson County; Kansas: Johnson County;"): then only names before a colon count, so county
 * names in the list are never read as states. Older free text is searched for names and aliases from
 * oe417-areas.json as whole words. Regions such as "WECC" give nothing.
 */
export function parseArea(area: string, ref: Pick<Oe417Ref, "areas"> & Partial<Pick<Oe417Ref, "exact">>): string[] {
  const lower = collapse(area).toLowerCase();
  // Areas whose county lists name states (PECO's "Bucks, Chester, Delaware, … Counties, Pennsylvania"), by hand.
  const exact = ref.exact?.[lower];
  if (exact) return [...exact];
  const names = Object.keys(ref.areas).sort((a, b) => b.length - a.length);
  const out: string[] = [];
  const add = (name: string) => {
    const code = ref.areas[name] as string;
    if (!out.includes(code)) out.push(code);
  };
  const colons: number[] = [];
  for (let i = lower.indexOf(":"); i !== -1; i = lower.indexOf(":", i + 1)) colons.push(i);
  const named = colons.flatMap((i) => {
    let end = i;
    while (end > 0 && lower[end - 1] === " ") end--;
    const name = nameEndingAt(lower, end, names);
    return name ? [{ at: end - name.length, name }] : [];
  });
  if (named.length > 0) {
    // A state written without its colon still counts when it stands as a whole segment, between ; : , or the ends:
    // 2017's "Alabama: Georgia", "Oklahoma: Arkansas", "Kansas, Missouri: Jackson, …".
    const segments = /([^;:,]*)([;:,]|$)/g;
    for (let m = segments.exec(lower); m && m[0] !== ""; m = segments.exec(lower)) {
      const text = (m[1] ?? "").trim();
      if (m[2] !== ":" && ref.areas[text] !== undefined) named.push({ at: m.index + (m[1] ?? "").indexOf(text), name: text });
    }
    for (const { name } of named.sort((a, b) => a.at - b.at)) add(name);
    return out;
  }
  // Free text: every name or alias as a whole word, earliest first, longest at each place, and a state's code written
  // after a comma, as in "Central Valley, CA" (never a territory's: Minnesota Power is "MP"). A name followed by
  // County, Parish or River is that county or river ("Mississippi County, Arkansas"), and so is one in a list before
  // Counties; what follows "Counties:" is a list of counties ("Oregon Counties: Multnomah, Clackamas, Washington").
  const codes = new Set(Object.values(ref.areas).filter((c) => !TERRITORIES.has(c)));
  const abbreviated = new Map<number, string>();
  for (const m of collapse(area).matchAll(/,\s*([A-Z]{2})\b(?![.'-]?[A-Za-z])/g)) if (codes.has(m[1] as string)) abbreviated.set(m.index ?? 0, m[1] as string);
  const text = lower.replace(/\b(counties|parishes)\s*:[^;]*/g, (m) => " ".repeat(m.length));
  for (let i = 0; i < text.length; i++) {
    const code = abbreviated.get(i);
    if (code && !out.includes(code)) out.push(code);
    if (i > 0 && LETTER.test(text[i - 1] as string)) continue;
    const name = names.find((n) => text.startsWith(n, i) && !LETTER.test(text[i + n.length] ?? " "));
    if (!name) continue;
    const rest = text.slice(i + name.length);
    // Before County, Parish or River a name is that county or river. Before Counties or Parishes only in a list
    // ("Montgomery and Delaware Counties"), not as the list's own state ("Florida counties of …", "Southern New
    // Jersey Counties").
    const inList = /^\s*(counties|parishes)\b/.test(rest) && /(,|\band)\s*$/.test(text.slice(0, i));
    if (/^\s*(county|parish|river)\b/.test(rest) || inList || (name === "washington" && notTheState(rest))) {
      i += name.length - 1;
      continue;
    }
    add(name);
    i += name.length - 1;
  }
  return out;
}

/**
 * An event's id: oe417-<YYYYMMDD> (0000 for month and day when there is no begin date) and the first 6 hex of the
 * SHA-1 of its begin date and time, area and event type as DOE wrote them (spaces collapsed). importOe417 adds -2,
 * -3 for a repeat within one file, in file order.
 */
export function oe417Id(e: Pick<Oe417Event, "began" | "began_time" | "area" | "event_type"> & { year?: number }): string {
  const day = e.began ? e.began.replaceAll("-", "") : `${e.year ?? 0}0000`;
  const hash = createHash("sha1")
    .update(`${e.began ?? ""} ${e.began_time ?? ""}\n${collapse(e.area)}\n${collapse(e.event_type)}`)
    .digest("hex")
    .slice(0, 6);
  return `oe417-${day}-${hash}`;
}

/**
 * Alert criteria that are an outage in themselves: a loss of service, an uncontrolled loss of load, load shedding.
 * EIA's early tables have no criteria: their outages are the rows with customers or demand lost.
 */
const OUTAGE_CRITERIA = /loss of (electric )?service|uncontrolled loss|load shed/i;

/** The event type as a key of oe417-types.json: lower-cased, spaces collapsed, trimmed. */
export const typeKey = (s: string) => collapse(s).toLowerCase();

export class Oe417Error extends Error {}

/**
 * One file's rows (each a row's cells as text, at index row − 1) into events. The header row is the first that names
 * an event type and an area; one with a header this reader doesn't know, or no header at all, fails, naming the file,
 * as does an event type not in oe417-types.json (naming the row). Rows with fewer than three cells are notes and
 * skipped. `issues` lists values that couldn't be read, which are left out.
 */
export function parseOe417Rows(rows: string[][], file: string, ref: Oe417Ref): { events: Oe417Event[]; issues: string[] } {
  const year = Number(/(\d{4})_Annual_Summary/i.exec(file)?.[1] ?? Number.NaN);
  if (!Number.isInteger(year)) throw new Oe417Error(`${file}: the name doesn't say the year (<YYYY>_Annual_Summary)`);
  const at = rows.findIndex((cells) => {
    const keys = cells.map(headerKey).map((k) => HEADERS[k]);
    return keys.includes("event_type") && keys.includes("area");
  });
  if (at === -1) throw new Oe417Error(`${file}: no header row with an event type and an area affected`);
  const header = rows[at] as string[];
  const columns = new Map<Field, number>();
  header.forEach((cell, i) => {
    const key = headerKey(cell);
    if (!key) return;
    const field = HEADERS[key];
    if (!field) throw new Oe417Error(`${file}: row ${at + 1}: unknown header "${collapse(cell)}"`);
    if (columns.has(field)) throw new Oe417Error(`${file}: row ${at + 1}: two columns for ${field}`);
    columns.set(field, i);
  });
  for (const need of ["began", "area", "event_type"] as const) if (!columns.has(need)) throw new Oe417Error(`${file}: row ${at + 1}: no ${need} column`);

  const events: Oe417Event[] = [];
  const issues: string[] = [];
  const seen = new Map<string, number>();
  const filled = (cells: string[]) => cells.filter((c) => collapse(c) !== "").length;
  const cellOf = (cells: string[], f: Field) => {
    const i = columns.get(f);
    return i === undefined ? "" : collapse(cells[i]);
  };
  // EIA's tables wrap a long area, event type or count onto the next row, which has no date, time or region of its
  // own: such a row is joined onto the record above it. A blank row, a month's heading or a note ends a record.
  const records: { row: number; cells: string[] }[] = [];
  let open: { row: number; cells: string[] } | undefined;
  for (let r = at + 1; r < rows.length; r++) {
    const cells = rows[r] ?? [];
    const n = filled(cells);
    if (n === 0) {
      open = undefined;
      continue;
    }
    const wraps = open !== undefined && !cellOf(cells, "began") && !cellOf(cells, "began_time") && !cellOf(cells, "nerc") && n <= 3;
    if (wraps && open) {
      cells.forEach((c, i) => {
        if (collapse(c) === "" || !open) return;
        open.cells[i] = collapse(open.cells[i]) ? `${collapse(open.cells[i])} ${collapse(c)}` : collapse(c);
      });
      continue;
    }
    if (n < 3) {
      open = undefined;
      continue;
    }
    open = { row: r, cells: [...cells] };
    records.push(open);
  }
  for (const { row: r, cells } of records) {
    const get = (f: Field) => {
      const i = columns.get(f);
      return i === undefined ? undefined : cells[i];
    };
    const where = `${file}: row ${r + 1}`;
    // A page's header again, in EIA's and DOE's printed layouts.
    if (HEADERS[headerKey(get("event_type"))] === "event_type") continue;
    const eventType = collapse(get("event_type"));
    if (!eventType) {
      issues.push(`${where}: no event type, left out`);
      continue;
    }
    const type = ref.types[typeKey(eventType)];
    if (!type) throw new Oe417Error(`${where}: unknown event type "${eventType}" (add it to data/reference/oe417-types.json)`);
    const area = collapse(get("area"));
    const began = readDate(get("began"), year);
    if (collapse(get("began")) && !began) issues.push(`${where}: date began "${collapse(get("began"))}" isn't a date`);
    const beganTime = readTime(get("began_time")) ?? readTime(fractionOf(get("began")));
    // EIA's "2:25 p.m. January 06" for an event that began on 30 December is in the next year.
    let restored = readDate(get("restored"), year);
    if (restored && began && restored < began && readDate(get("restored")) === undefined) restored = readDate(get("restored"), year + 1);
    if (restored && began && restored < began) issues.push(`${where}: restored ${restored}, before the event began on ${began}: kept as DOE gives it`);
    const restoredTime = readTime(get("restored_time")) ?? readTime(fractionOf(get("restored"))) ?? (columns.has("restored_time") ? undefined : readTime(get("restored")));
    // EIA's "12:00 midnight" on the day the event began is the end of that day: the next day at 00:00.
    if (restored && began && restored === began && restoredTime && beganTime && restoredTime < beganTime) {
      if (/midnight/i.test(`${get("restored_time") ?? ""} ${get("restored") ?? ""}`)) restored = nextDay(restored);
      else issues.push(`${where}: restored at ${restoredTime} on the day it began at ${beganTime}: kept as DOE gives it`);
    }
    const unread = (label: string, cell: string | undefined, read: string | undefined) => {
      // A whole day number in a time column gives the day only: no time, and nothing wrong.
      if (read === undefined && !NULLS.has(collapse(cell).toLowerCase()) && !/^\d+$/.test(collapse(cell))) issues.push(`${where}: ${label} "${collapse(cell)}" isn't read`);
    };
    unread("time began", get("began_time"), beganTime);
    unread("restoration", get("restored"), restored);
    if (columns.has("restored_time")) unread("time restored", get("restored_time"), restoredTime);
    /** A count, and DOE's words for it when they aren't a plain number (kept as written, shown with the figure). */
    const count = (f: Field, label: string): { value: number | null; text?: string } => {
      const raw = get(f);
      const v = readCount(raw);
      const text = plainCount(raw) ? undefined : collapse(raw);
      if (v === undefined) {
        issues.push(`${where}: ${label} "${collapse(raw)}" isn't one number, kept as DOE's text`);
        return { value: null, ...(text ? { text } : {}) };
      }
      return { value: v, ...(text ? { text } : {}) };
    };
    const demandRead = columns.has("demand") ? count("demand", "demand loss") : { value: null };
    const customersRead = columns.has("customers") ? count("customers", "customers") : { value: null };
    const demand = demandRead.value;
    const customers = customersRead.value === null ? null : Math.round(customersRead.value);
    const alert = collapse(get("alert")) || undefined;
    const nerc = collapse(get("nerc")) || undefined;
    // A figure kept as DOE's words ("Under 50,000", "93,000 at peak 133,000 cumulative") still says some were cut off.
    // "All" (EIA's 2004 island-wide outage in Puerto Rico) is an outage too.
    const someText = [demandRead.text, customersRead.text].some((t) => t !== undefined && (/[1-9]/.test(t) || /^all$/i.test(t)));
    const outage = (customers ?? 0) > 0 || (demand ?? 0) > 0 || someText || (alert !== undefined && OUTAGE_CRITERIA.test(alert));
    const base = { ...(began ? { began } : {}), ...(beganTime ? { began_time: beganTime } : {}), area, event_type: eventType };
    const id0 = oe417Id({ ...base, year });
    const n = (seen.get(id0) ?? 0) + 1;
    seen.set(id0, n);
    events.push({
      id: n === 1 ? id0 : `${id0}-${n}`,
      year,
      ...base,
      ...(restored ? { restored } : {}),
      ...(restoredTime ? { restored_time: restoredTime } : {}),
      // EIA writes Puerto Rico's own areas ("North Part of the Island") with PR as the region.
      states: ((st) => (st.length === 0 && nerc === "PR" ? ["PR"] : st))(parseArea(area, ref)),
      ...(nerc ? { nerc } : {}),
      ...(alert ? { alert } : {}),
      cause: type.cause,
      outage,
      demand_mw: demand,
      customers,
      ...(demandRead.text ? { demand_text: demandRead.text } : {}),
      ...(customersRead.text ? { customers_text: customersRead.text } : {}),
    });
  }
  return { events, issues };
}

/** The day after a YYYY-MM-DD date. */
const nextDay = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/** The time part of a date-time day number ("43477.368"), for files that keep both in one cell. */
function fractionOf(cell: string | undefined): string | undefined {
  const s = collapse(cell);
  return /^\d+\.\d+$/.test(s) && Number(s) > 1 ? String(Number(s) - Math.floor(Number(s))) : undefined;
}
