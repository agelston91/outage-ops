// GDELT DOC 2.0 API, article lists (https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/). No key; GDELT asks
// for at most one request every 5 seconds, which the HttpGet from makeHttp keeps to.
import { canonicalUrl, cleanLink, domainOf } from "../canonical.ts";
import { tidyTitle } from "../text.ts";
import type { Article, HttpGet } from "../types.ts";

export const GDELT_DOC_API = "https://api.gdeltproject.org/api/v2/doc/doc";
/** The most articles one ArtList request returns. A window that fills it may hold more, so it is split. */
export const GDELT_MAX_RECORDS = 250;
const SMALLEST_WINDOW_MS = 15 * 60_000;

/** One article in an ArtList reply. Checked against a saved real reply (test/fixtures/gdelt-artlist.json). */
type Row = { url?: unknown; title?: unknown; seendate?: unknown; domain?: unknown; language?: unknown; sourcecountry?: unknown };

const stamp = (d: Date) => d.toISOString().replace(/[-:T]/g, "").slice(0, 14);
const short = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 200);
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** GDELT's "20261201T223000Z" as "2026-12-01T22:30:00Z". */
function seenAt(v: unknown): string | undefined {
  const m = typeof v === "string" ? /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(v) : null;
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : undefined;
}

function toArticle(row: Row): Article | undefined {
  const raw = text(row.url);
  const rawTitle = text(row.title);
  if (!raw || !rawTitle) return undefined;
  let url: string;
  let canonical: string;
  try {
    url = cleanLink(raw);
    canonical = canonicalUrl(url);
  } catch {
    return undefined;
  }
  const title = tidyTitle(rawTitle);
  if (!title) return undefined;
  const published = seenAt(row.seendate);
  const language = text(row.language);
  const sourceCountry = text(row.sourcecountry);
  return {
    url,
    canonical,
    title,
    ...(published ? { published } : {}),
    // GDELT's domain field, when it is a plain host name; otherwise the link's own.
    domain: /^[a-z0-9.-]+$/.test(text(row.domain)?.toLowerCase() ?? "") ? (text(row.domain) as string).toLowerCase().replace(/^www\./, "") : domainOf(canonical),
    ...(language ? { language } : {}),
    ...(sourceCountry ? { sourceCountry } : {}),
    via: "gdelt",
  };
}

async function fetchWindow(query: string, from: Date, to: Date, http: HttpGet): Promise<Row[]> {
  const params = new URLSearchParams({
    query,
    mode: "ArtList",
    format: "json",
    maxrecords: String(GDELT_MAX_RECORDS),
    startdatetime: stamp(from),
    enddatetime: stamp(to),
  });
  const res = await http(`${GDELT_DOC_API}?${params}`);
  const body = await res.text();
  if (!res.ok) throw new Error(`GDELT: HTTP ${res.status}: ${short(body)}`);
  if (!body.trim()) return [];
  let parsed: unknown;
  try {
    // GDELT's JSON sometimes carries raw control characters inside titles; as spaces they parse.
    parsed = JSON.parse(body.replace(/[\u0000-\u001f]/g, " "));
  } catch {
    // GDELT reports bad queries and limits as plain text, with status 200.
    throw new Error(`GDELT: ${short(body)}`);
  }
  const articles = (parsed as { articles?: unknown }).articles;
  return Array.isArray(articles) ? (articles as Row[]) : [];
}

/**
 * Articles matching `query` first seen between `start` and `end`, de-duplicated by canonical link. A window that
 * returns 250 is split in half until each part returns fewer or is 15 minutes long; a 15-minute window that is
 * still full keeps what it returned, and `warn` says so. A part that fails is reported through `warn` and the rest
 * is kept; only when every request failed and nothing came back is it an error.
 */
export async function fetchGdelt(
  query: string,
  start: Date,
  end: Date,
  http: HttpGet,
  warn: (message: string) => void = console.warn,
): Promise<Article[]> {
  const found = new Map<string, Article>();
  const windows: [Date, Date][] = [[start, end]];
  let failure: unknown;
  while (windows.length > 0) {
    const [from, to] = windows.shift() as [Date, Date];
    let rows: Row[];
    try {
      rows = await fetchWindow(query, from, to, http);
    } catch (error) {
      failure ??= error;
      warn(`GDELT: ${stamp(from)}–${stamp(to)} failed: ${(error as Error).message}`);
      continue;
    }
    // A full window's rows are kept too: its halves can only add to them.
    for (const row of rows) {
      const article = toArticle(row);
      if (article && !found.has(article.canonical)) found.set(article.canonical, article);
    }
    const span = to.getTime() - from.getTime();
    if (rows.length >= GDELT_MAX_RECORDS) {
      if (span > SMALLEST_WINDOW_MS) {
        const mid = new Date(from.getTime() + Math.floor(span / 2000) * 1000);
        windows.unshift([from, mid], [mid, to]);
        continue;
      }
      warn(`GDELT: ${stamp(from)}–${stamp(to)} still returned ${GDELT_MAX_RECORDS} articles; some may be missing`);
    }
  }
  if (found.size === 0 && failure !== undefined) throw failure;
  return [...found.values()];
}
