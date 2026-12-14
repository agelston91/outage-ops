// data/overrides/archive.csv: the Wayback Machine results for archive rows' sources. `npm run migrate:cs1` rebuilds
// data/incidents/**/cs1-*.json from the archive on every run, so a capture written only to an incident file would be
// undone by the next migration; the migration applies these lines instead, and `npm run archive` writes both.
//
// This module, ../cs1/parse.ts and ../json.ts use Node's own modules only: the archive workflow's commit job runs
// patch-check.ts, which imports them, without installing anything.
import { existsSync, readFileSync } from "node:fs";
import type { IncidentDraft, Source } from "@oo/schema";
import { parseCsv } from "../cs1/parse.ts";

export const ARCHIVE_HEADER = ["cs1_row", "url", "status", "timestamp", "checked"] as const;
/** The statuses a run writes: saved, the site blocks archiving, excluded (archive.org refuses to look the link up), not saved. */
export const RUN_STATUSES = ["Y", "B", "E", "N"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/** One line: an archive row's source, by its link as stored, and what the Wayback Machine last said about it. */
export type ArchiveLine = {
  row: number;
  url: string;
  status: RunStatus;
  /** The capture's Wayback timestamp (YYYYMMDDhhmmss), for Y only. */
  timestamp?: string;
  /** When the Wayback Machine last answered about the page: UTC, to the second. */
  checked: string;
};

export type Archive = NonNullable<Source["archive"]>;

export const TIMESTAMP = /^\d{14}$/;
export const CHECKED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

const WAYBACK_WEB = "https://web.archive.org/web/";
/** The saved copy's address: https://web.archive.org/web/<timestamp>/<the source's own link>. */
export const snapshotUrl = (timestamp: string, url: string) => `${WAYBACK_WEB}${timestamp}/${url}`;
/** The timestamp of a snapshot link to this source, or undefined when the link is anything else. */
export function snapshotTimestamp(snapshot: string, url: string): string | undefined {
  const timestamp = snapshot.slice(WAYBACK_WEB.length, WAYBACK_WEB.length + 14);
  return TIMESTAMP.test(timestamp) && snapshot === snapshotUrl(timestamp, url) ? timestamp : undefined;
}

const isHttpUrl = (s: string) => /^https?:\/\//.test(s) && URL.canParse(s);
/** A real UTC time to the second: 2026-02-31T25:61:61Z matches CHECKED but isn't one (and toISOString would throw on it). */
export const isTime = (s: string) => {
  if (!CHECKED.test(s)) return false;
  const t = Date.parse(s);
  return Number.isFinite(t) && new Date(t).toISOString() === s.replace("Z", ".000Z");
};

/**
 * How long a source that wasn't saved waits after its `checked` before it is tried again (the owner's decisions of 3
 * December 2026, PLAN.md T4.3): an N (gone, refused, too slow) a week, whatever its story's age; a B (the site blocks
 * archiving) or an E (excluded, CS1's or a run's) a month. A Y is final.
 */
export const RETRY_AFTER_MS: Readonly<Record<"B" | "E" | "N", number>> = { B: 30 * 86_400_000, E: 30 * 86_400_000, N: 7 * 86_400_000 };

/**
 * Whether a source is due at `now`: never checked here, or not saved and checked at least RETRY_AFTER_MS ago (an N a
 * week, a B or E a month). A Y is never due. The run picks its sources by this; the commit job's check refuses a result
 * for a source that wasn't due when it says it was checked.
 */
export function isDue(archive: Archive | undefined, now: number): boolean {
  if (!archive) return true;
  if (archive.status === "Y") return false;
  if (!archive.checked) return true;
  const at = Date.parse(archive.checked);
  return !Number.isFinite(at) || now - at >= RETRY_AFTER_MS[archive.status];
}

/** The archive field a line gives its source. */
export function archiveOf(line: ArchiveLine): Archive {
  return { status: line.status, checked: line.checked, ...(line.status === "Y" ? { url: snapshotUrl(line.timestamp as string, line.url) } : {}) };
}

/** The line for an archive row's source after a run answered about it. */
export function lineOf(row: number, url: string, archive: Archive): ArchiveLine {
  const { status, checked } = archive;
  if (!checked || !isTime(checked)) throw new Error(`archive.csv: row ${row}: a run writes Y, B, E or N with the time it checked`);
  if (status !== "Y") return { row, url, status, checked };
  const timestamp = archive.url === undefined ? undefined : snapshotTimestamp(archive.url, url);
  if (!timestamp) throw new Error(`archive.csv: row ${row}: a Y needs a snapshot link to ${url}`);
  return { row, url, status, timestamp, checked };
}

/** Every line, checked: a bad line stops the migration and the archive run, naming its line. */
export function parseArchiveCsv(text: string): ArchiveLine[] {
  const [header, ...records] = parseCsv(text);
  if (header?.join(",") !== ARCHIVE_HEADER.join(",")) throw new Error(`archive.csv: the header must be ${ARCHIVE_HEADER.join(",")}`);
  const seen = new Set<string>();
  return records.map((cells, i) => {
    const where = `archive.csv line ${i + 2}`;
    if (cells.length !== ARCHIVE_HEADER.length) throw new Error(`${where}: expected ${ARCHIVE_HEADER.length} columns, got ${cells.length}`);
    const [rowText, url, status, timestamp, checked] = cells as [string, string, string, string, string];
    if (!/^[1-9]\d{0,3}$/.test(rowText)) throw new Error(`${where}: cs1_row must be an archive row number, got "${rowText}"`);
    if (!isHttpUrl(url)) throw new Error(`${where}: url must be the source's http(s) link, got "${url}"`);
    if (!(RUN_STATUSES as readonly string[]).includes(status)) throw new Error(`${where}: status must be Y, B, E or N, got "${status}"`);
    if (status === "Y" ? !TIMESTAMP.test(timestamp) : timestamp !== "") {
      throw new Error(`${where}: timestamp must be the capture's 14 digits for Y, and empty otherwise, got "${timestamp}"`);
    }
    if (!isTime(checked)) throw new Error(`${where}: checked must be a UTC time to the second (2026-12-03T10:15:00Z), got "${checked}"`);
    const key = `${rowText} ${url}`;
    if (seen.has(key)) throw new Error(`${where}: row ${rowText} already has a line for ${url}`);
    seen.add(key);
    return { row: Number(rowText), url, status: status as RunStatus, ...(timestamp ? { timestamp } : {}), checked };
  });
}

const cell = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);
const byRowThenUrl = (a: ArchiveLine, b: ArchiveLine) => a.row - b.row || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0);

/** The file's one form: sorted by row, then link; quoted only where a value needs it; LF line ends. */
export function formatArchiveCsv(lines: ArchiveLine[]): string {
  const body = [...lines].sort(byRowThenUrl).map((l) => [String(l.row), l.url, l.status, l.timestamp ?? "", l.checked].map(cell).join(","));
  return `${[ARCHIVE_HEADER.join(","), ...body].join("\n")}\n`;
}

/** No path or no file: no lines. */
export function loadArchiveLines(path: string | undefined): ArchiveLine[] {
  return path && existsSync(path) ? parseArchiveCsv(readFileSync(path, "utf8")) : [];
}

/** The lines with this one in place of the line for the same row and link, if there was one. */
export function upsertLine(lines: ArchiveLine[], line: ArchiveLine): ArchiveLine[] {
  return [...lines.filter((l) => l.row !== line.row || l.url !== line.url), line];
}

/**
 * Gives this archive row's sources their lines' archive fields. A line whose link the row's sources don't have stops
 * the migration: its source was changed or removed (data/overrides/corrections.csv), so the line is stale.
 */
export function applyArchiveLines<T extends Pick<IncidentDraft, "cs1_row" | "sources">>(draft: T, lines: ArchiveLine[]): T {
  const mine = lines.filter((l) => l.row === draft.cs1_row);
  if (mine.length === 0) return draft;
  const sources = draft.sources.map((s) => {
    const line = s.url === undefined ? undefined : mine.find((l) => l.url === s.url);
    return line ? { ...s, archive: archiveOf(line) } : s;
  });
  for (const l of mine) {
    if (!draft.sources.some((s) => s.url === l.url)) throw new Error(`archive.csv: row ${l.row} has no source ${l.url}`);
  }
  return { ...draft, sources };
}
