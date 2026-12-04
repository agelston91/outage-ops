// npm run leads:eaton -- --survey 100 | --status
// The Eaton backfill (docs/PLAN.md T5.6): leads to animal outages of 2008–2017 that the map lacks, from the links in
// the CS1 workbook's Eaton Import tab (Eaton's Blackout Tracker). The tab is read in place from data/raw/cs1/ and
// nothing of a row reaches git but its article's link, once a person has checked the article: never its Cause,
// Description, affected or Duration, its category, date or place, or the list of links. A lead's state is a line in
// data/leads/eaton.jsonl with its key (a hash of the link), a status, a time, a copy's timestamp and a reason.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { LeadLineSchema } from "@oo/schema";
import type { Cause, LeadLine, Reference } from "@oo/schema";
import { canonicalUrl, unwrapRedirect } from "../intake/canonical.ts";
import { appendJsonLines } from "../intake/screen.ts";
import { loadSeen } from "../intake/seen.ts";
import type { HttpGet } from "../intake/types.ts";
import { isMainModule } from "../main.ts";
import { readSheet } from "../xlsx.ts";

export const EATON_SHEET = "Eaton Import";
/** The state file's name in data/leads/, and the flag every item from these leads carries. */
export const LEAD_SOURCE = "eaton";
export const LEAD_FLAG = "lead:eaton";
/** intake's name for the source, in the run line. */
export const LEAD_SOURCE_NAME = "eaton-leads";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
export const REPO_ROOT = here("../../../../");
export const EATON_XLSX = join(REPO_ROOT, "data/raw/cs1/CyberSquirrel1.xlsx");
export const LEADS_CONFIG_PATH = join(REPO_ROOT, "config/leads.json");

// ---- the configuration ----

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const LeadsConfigSchema = z.strictObject({
  /**
   * The owner's decision on using Eaton's rows. Without it intake leaves the source out and the desk's L refuses;
   * removing it stops both. The survey and --status don't need it.
   */
  rights: z.strictObject({ decided: Day, note: z.string().min(1) }).optional(),
  /** Leads a UTC day brings to the desk at most, intake's and L's together. */
  dailyCap: z.number().int().min(0).default(5),
  /** While archive-only leads wait, the day's leads intake leaves for L. */
  archiveShare: z.number().int().min(0).default(2),
  /** No lead reaches the desk while this much open work waits. */
  maxOpenWork: z.number().int().min(0).default(20),
  /** Leads one intake run checks at most. */
  maxChecksPerRun: z.number().int().min(0).default(20),
});
export type LeadsConfig = z.infer<typeof LeadsConfigSchema>;

export function loadLeadsConfig(path = LEADS_CONFIG_PATH): LeadsConfig {
  return LeadsConfigSchema.parse(JSON.parse(readFileSync(path, "utf8")));
}

// ---- the tab ----

export type EatonRow = {
  row: number;
  date: string;
  cause: Cause;
  agent?: string;
  city?: string;
  region?: string;
  country?: string;
  url?: string;
};

/** Eaton's categories as DESIGN.md's causes. A blank category, and the shifted rows, are animal rows. */
const CATEGORY_CAUSE: Record<string, Cause> = {
  Animal: "animal",
  Squirrel: "animal",
  Bird: "animal",
  Raccoon: "animal",
  Marten: "animal",
  "Weather / Falling Trees": "weather",
  "Faulty Equipment / Human Error": "equipment",
  "Vehicle Accident": "vehicle",
  Planned: "planned",
  Overdemand: "demand",
  "Theft / Vandalism": "vandalism",
  Unknown: "unknown",
};
/** The slice the owner chose: animal rows only. The agent is the category's animal, else unidentified. */
const SLICE_AGENT: Record<string, string> = { Animal: "unidentified", Squirrel: "squirrel", Bird: "bird", Raccoon: "raccoon", Marten: "marten" };
/** Rows 84–120: every cell from Animal on sits one column to the left (the town is in Animal, the link in CountryAbbrev). */
const SHIFTED = { first: 84, last: 120 } as const;

const pad = (n: number) => String(n).padStart(2, "0");
const realDay = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : undefined;
};

/** An Eaton date: an Excel serial (1900 system, "39500.0"), "2017.10.31" or "16.7.1" (2016-07-01); else undefined. */
export function eatonDate(raw: string | undefined): string | undefined {
  const s = raw?.trim();
  if (!s) return undefined;
  if (/^\d{5}(\.0+)?$/.test(s)) {
    const t = new Date(Date.UTC(1899, 11, 30) + Number(s) * 86_400_000);
    return t.toISOString().slice(0, 10);
  }
  const dotted = /^(\d{2}|\d{4})\.(\d{1,2})\.(\d{1,2})$/.exec(s);
  if (dotted) {
    const y = Number(dotted[1]);
    return realDay(y < 100 ? 2000 + y : y, Number(dotted[2]), Number(dotted[3]));
  }
  return undefined;
}

/**
 * The link a URL cell holds, if any: trimmed and unquoted; its first http(s) link, or else its first host-and-path
 * token with http:// added; a Google redirect unwrapped; with a path or a query. Text, an empty cell and a bare
 * domain have none.
 */
export function usableLink(cell: string | undefined): string | undefined {
  let s = cell?.trim();
  if (!s) return undefined;
  s = s.replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").trim();
  let found: string | undefined;
  for (const token of s.split(/\s+/)) {
    const at = token.search(/https?:\/\//i);
    if (at !== -1) {
      found = token.slice(at);
      break;
    }
  }
  if (!found) {
    const token = s.split(/\s+/).find((t) => /^[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)+\/\S*/i.test(t));
    if (token) found = `http://${token}`;
  }
  if (!found) return undefined;
  found = unwrapRedirect(found.replace(/["'“”‘’]+$/, ""));
  let url: URL;
  try {
    url = new URL(found);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if ((url.pathname === "/" || url.pathname === "") && url.search === "") return undefined;
  return url.href;
}

/** A country cell as an ISO code, through countries.json; OCE is NZ for a .nz link, else AU. */
function countryOf(raw: string | undefined, url: string | undefined, ref: Reference): string | undefined {
  const s = raw?.trim();
  if (!s) return undefined;
  if (s.toUpperCase() === "OCE") {
    let host = "";
    try {
      host = url ? new URL(url).hostname : "";
    } catch {
      host = "";
    }
    return host.endsWith(".nz") ? "NZ" : "AU";
  }
  if (ref.countries[s.toUpperCase()]) return s.toUpperCase();
  const lower = s.toLowerCase();
  for (const [code, def] of Object.entries(ref.countries)) if (def.aliases.includes(lower) || def.name.toLowerCase() === lower) return code;
  return undefined;
}

/** A region cell, kept only when regions.json has it for the country (its code, or an alias of one). */
function regionOf(raw: string | undefined, country: string | undefined, ref: Reference): string | undefined {
  const s = raw?.trim().toUpperCase();
  const table = country ? ref.regions[country] : undefined;
  if (!s || !table) return undefined;
  if (table.codes[s] !== undefined) return s;
  const alias = table.aliases?.[s];
  return alias !== undefined && table.codes[alias] !== undefined ? alias : undefined;
}

/**
 * The Eaton Import tab's dated rows, read in place. Only Date, Animal (Eaton's category), City, StateAbbrev,
 * CountryAbbrev and URL are read; in the shifted rows those sit one column to the left. An absent field is left out.
 */
export function parseEatonRows(xlsxPath: string, ref: Reference): EatonRow[] {
  // Read once per process for a given file and reference lists: a run's source and the desk's L ask again and again.
  const st = statSync(xlsxPath);
  const stamp = `${xlsxPath}|${st.size}|${st.mtimeMs}`;
  const cached = parsed.get(ref);
  if (cached?.stamp === stamp) return cached.rows.map((r) => ({ ...r }));
  const rows: EatonRow[] = [];
  for (const { row, cells } of readSheet(readFileSync(xlsxPath), EATON_SHEET)) {
    if (row === 1) continue;
    const date = eatonDate(cells[0]);
    if (!date) continue;
    const shifted = row >= SHIFTED.first && row <= SHIFTED.last;
    const at = (i: number) => cells[shifted ? i - 1 : i]?.trim() || undefined;
    const category = shifted ? undefined : cells[2]?.trim() || undefined;
    const cause: Cause = category === undefined ? "animal" : (CATEGORY_CAUSE[category] ?? "unknown");
    const url = usableLink(at(6));
    const country = countryOf(at(5), url, ref);
    const region = regionOf(at(4), country, ref);
    const city = shifted ? cells[2]?.trim() || undefined : at(3);
    const inSlice = category === undefined || category in SLICE_AGENT;
    rows.push({
      row,
      date,
      cause,
      ...(inSlice ? { agent: category === undefined ? "unidentified" : SLICE_AGENT[category] } : {}),
      ...(city ? { city } : {}),
      ...(region ? { region } : {}),
      ...(country ? { country } : {}),
      ...(url ? { url } : {}),
    });
  }
  parsed.set(ref, { stamp, rows });
  return rows.map((r) => ({ ...r }));
}
const parsed = new WeakMap<Reference, { stamp: string; rows: EatonRow[] }>();

/** In the owner's slice: animal rows (the five categories, a blank one, and the shifted rows). */
export const inSlice = (r: EatonRow) => r.agent !== undefined;

// ---- known outages and leads ----

export type KnownIndex = { links: string[]; animal: { date: string; city: string; region?: string; country: string }[] };

/** A link as leads compare them: its canonical form without the scheme and a leading "www.". */
export function linkKey(url: string): string {
  return canonicalUrl(url).replace(/^https?:\/\//i, "").replace(/^www\./i, "");
}
/** A lead's key: the first 16 hex of the SHA-1 of its linkKey. */
export const leadKey = (url: string) => createHash("sha1").update(linkKey(url)).digest("hex").slice(0, 16);

/** A town's name for matching: lower case, without accents, spaces squeezed. */
export const townKey = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

/** Every link intake has met (loadSeen, as linkKeys) and the published animal incidents of 2008–2017. */
export async function knownIndex(dataDir: string): Promise<KnownIndex> {
  const links = [...new Set([...(await loadSeen(dataDir))].map((u) => u.replace(/^https?:\/\//i, "").replace(/^www\./i, "")))].sort();
  const animal: KnownIndex["animal"] = [];
  let files: string[] = [];
  try {
    files = readdirSync(join(dataDir, "incidents"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".json"));
  } catch {
    files = [];
  }
  for (const f of files.sort()) {
    const i = JSON.parse(await readFile(join(dataDir, "incidents", f), "utf8")) as {
      status?: string;
      cause?: string;
      date?: string;
      place?: { city?: string; region?: string; country?: string };
    };
    if (i.status !== "published" || i.cause !== "animal" || !i.date || !i.place?.city || !i.place.country) continue;
    if (i.date < "2008-01-01" || i.date > "2017-12-31") continue;
    animal.push({ date: i.date, city: i.place.city, ...(i.place.region ? { region: i.place.region } : {}), country: i.place.country });
  }
  animal.sort((a, b) => a.date.localeCompare(b.date) || a.city.localeCompare(b.city));
  return { links, animal };
}

export type Lead = { key: string; url: string; date: string; agent: string; place: { city?: string; region?: string; country?: string }; rows: number[] };
export type LeadCounts = { linked: number; byLink: number; byTown: number; reused: number };

const DAY_MS = 86_400_000;
const daysApart = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS;
/** A link cited on this many dates or more is a site's page, not one story's (the lynnnews.co.uk article, on 91). */
export const REUSED_DATES = 4;

/**
 * One lead per new link of the slice, newest first. Each linked slice row is exactly one of: known by link (intake
 * has met it), known by town (a published animal incident in its town within 2 days: the city without case or
 * accents, the same country, the same region when both have one), on a reused link (cited on 4 or more dates in the
 * tab), or a lead's. A lead's date, place and agent come from its earliest row.
 */
export function buildLeads(rows: EatonRow[], known: KnownIndex): { leads: Lead[]; counts: LeadCounts } {
  const links = new Set(known.links);
  const towns = new Map<string, KnownIndex["animal"]>();
  for (const a of known.animal) {
    const k = `${a.country}|${townKey(a.city)}`;
    towns.set(k, [...(towns.get(k) ?? []), a]);
  }
  const keyOf = new Map<string, string>();
  const linkOf = (url: string) => {
    let k = keyOf.get(url);
    if (k === undefined) {
      try {
        k = linkKey(url);
      } catch {
        k = url;
      }
      keyOf.set(url, k);
    }
    return k;
  };
  const dates = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!r.url) continue;
    const k = linkOf(r.url);
    dates.set(k, (dates.get(k) ?? new Set()).add(r.date));
  }
  const counts: LeadCounts = { linked: 0, byLink: 0, byTown: 0, reused: 0 };
  const groups = new Map<string, EatonRow[]>();
  for (const r of rows) {
    if (!inSlice(r) || !r.url) continue;
    counts.linked++;
    const k = linkOf(r.url);
    if (links.has(k)) {
      counts.byLink++;
      continue;
    }
    const near = r.city && r.country ? towns.get(`${r.country}|${townKey(r.city)}`) : undefined;
    if (near?.some((a) => daysApart(a.date, r.date) <= 2 && (!a.region || !r.region || a.region === r.region))) {
      counts.byTown++;
      continue;
    }
    if ((dates.get(k)?.size ?? 0) >= REUSED_DATES) {
      counts.reused++;
      continue;
    }
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const leads: Lead[] = [];
  for (const group of groups.values()) {
    const first = [...group].sort((a, b) => a.date.localeCompare(b.date) || a.row - b.row)[0] as EatonRow;
    leads.push({
      key: leadKey(first.url as string),
      url: first.url as string,
      date: first.date,
      agent: first.agent as string,
      place: { ...(first.city ? { city: first.city } : {}), ...(first.region ? { region: first.region } : {}), ...(first.country ? { country: first.country } : {}) },
      rows: group.map((r) => r.row).sort((a, b) => a - b),
    });
  }
  leads.sort((a, b) => b.date.localeCompare(a.date) || a.key.localeCompare(b.key));
  return { leads, counts };
}

// ---- the state ----

export const leadStateFile = (dataDir: string) => join(dataDir, "leads", `${LEAD_SOURCE}.jsonl`);
/** The desk's stubs of archive-only leads, on this machine only (git-ignored). */
export const leadStubDir = (dataDir: string) => join(dataDir, "leads", "local");

/** data/leads/eaton.jsonl's lines, checked, sorted by `at` (ties by the line's text). A cut-off last line is passed over. */
export async function readLeadLines(dataDir: string): Promise<LeadLine[]> {
  let text: string;
  try {
    text = await readFile(leadStateFile(dataDir), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const raw = text.split("\n");
  const lines: { line: LeadLine; text: string }[] = [];
  raw.forEach((t, i) => {
    if (!t.trim()) return;
    let value: unknown;
    try {
      value = JSON.parse(t);
    } catch (error) {
      if (i === raw.length - 1) return;
      throw new Error(`${leadStateFile(dataDir)}:${i + 1}: not valid JSON (${(error as Error).message})`);
    }
    lines.push({ line: LeadLineSchema.parse(value), text: t });
  });
  return lines.sort((a, b) => a.line.at.localeCompare(b.line.at) || a.text.localeCompare(b.text)).map((l) => l.line);
}

export type LeadState = { last: LeadLine; retries: number };
/** Each key's last line, and how many retries it has had. */
export function leadStates(lines: LeadLine[]): Map<string, LeadState> {
  const states = new Map<string, LeadState>();
  for (const line of lines) {
    const before = states.get(line.key);
    states.set(line.key, { last: line, retries: (before?.retries ?? 0) + (line.status === "retry" ? 1 : 0) });
  }
  return states;
}
/** Leads brought to the desk on the UTC day of `now`: its intake and released lines. */
export const broughtToday = (lines: LeadLine[], now: Date) => lines.filter((l) => (l.status === "intake" || l.status === "released") && l.at.slice(0, 10) === now.toISOString().slice(0, 10)).length;

export async function appendLeadLines(dataDir: string, lines: LeadLine[]): Promise<void> {
  if (lines.length === 0) return;
  for (const l of lines) LeadLineSchema.parse(l);
  await appendJsonLines(leadStateFile(dataDir), lines);
}

/** What leadSource and the desk need. `pages` reads articles and copies; `wayback` asks the availability API. */
export type LeadDeps = { config: LeadsConfig; ref: Reference; http: { pages: HttpGet; wayback: HttpGet } };

// ---- the command ----

/** A seeded PRNG (mulberry32), so the survey draws the same leads every time. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `n` leads drawn with a fixed seed, in a fixed order. */
export function sampleLeads(leads: Lead[], n: number, seed = 5_6_2026): Lead[] {
  const rand = seeded(seed);
  const pool = [...leads];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [pool[i], pool[j]] = [pool[j] as Lead, pool[i] as Lead];
  }
  return pool.slice(0, n);
}

const median = (xs: number[]) => {
  if (xs.length === 0) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : ((s[m - 1] as number) + (s[m] as number)) / 2;
};

/** --status: the state's counts, and the decisions on leads with their median seconds, read and archive-only apart. */
export async function leadStatus(dataDir: string, print: (line: string) => void): Promise<void> {
  const states = leadStates(await readLeadLines(dataDir));
  const by = new Map<string, number>();
  for (const s of states.values()) by.set(s.last.status, (by.get(s.last.status) ?? 0) + 1);
  print(`Leads with a state: ${states.size}${[...by].map(([k, v]) => `, ${k} ${v}`).join("")}.`);
  const groups = { read: [] as { decision: string; seconds?: number }[], archive: [] as { decision: string; seconds?: number }[] };
  let names: string[] = [];
  try {
    names = readdirSync(join(dataDir, "reviews")).filter((n) => n.endsWith(".jsonl")).sort();
  } catch {
    names = [];
  }
  for (const name of names) {
    for (const text of readFileSync(join(dataDir, "reviews", name), "utf8").split("\n")) {
      if (!text.trim()) continue;
      const l = JSON.parse(text) as { decision: string; seconds?: number; flags?: string[] };
      if (!l.flags?.includes(LEAD_FLAG)) continue;
      (l.flags.includes("lead_unread") ? groups.archive : groups.read).push({ decision: l.decision, ...(l.seconds === undefined ? {} : { seconds: l.seconds }) });
    }
  }
  for (const [label, list] of [["read by the model", groups.read], ["archive-only", groups.archive]] as const) {
    const decisions = new Map<string, number>();
    for (const d of list) decisions.set(d.decision, (decisions.get(d.decision) ?? 0) + 1);
    const m = median(list.flatMap((d) => (d.seconds === undefined ? [] : [d.seconds])));
    print(`Decisions on leads ${label}: ${list.length}${[...decisions].map(([k, v]) => `, ${k} ${v}`).join("")}${m === undefined ? "" : `; median ${m} s`}.`);
  }
}

/**
 * --survey <n>: writes nothing. The slice's counts, then `n` leads drawn with a fixed seed checked as a run would
 * (live, archived, dead, retry, and copies more than 30 days older than their row), then 3 of the copies opened from
 * this machine, 10 seconds apart, stopping at a 429.
 */
export async function leadSurvey(n: number, opts: { dataDir: string; xlsxPath: string; ref: Reference; http: LeadDeps["http"]; print: (line: string) => void; sleep?: (ms: number) => Promise<void> }): Promise<void> {
  const { checkLead } = await import("./check.ts");
  const { print } = opts;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const rows = parseEatonRows(opts.xlsxPath, opts.ref);
  const slice = rows.filter(inSlice);
  const { leads, counts } = buildLeads(rows, await knownIndex(opts.dataDir));
  print(`Eaton Import: ${rows.length} dated rows; ${slice.length} in the slice, ${counts.linked} with a usable link.`);
  print(`Known by link ${counts.byLink}, by town and date ${counts.byTown}, on a reused link ${counts.reused}: ${leads.length} leads.`);
  const tally = { live: 0, archived: 0, dead: 0, retry: 0, mismatch: 0 };
  const copies: { lead: Lead; url: string }[] = [];
  const drawn = sampleLeads(leads, n);
  for (const [i, lead] of drawn.entries()) {
    const c = await checkLead(lead, opts.http);
    tally[c.status]++;
    if (c.status === "archived") {
      const day = `${c.timestamp.slice(0, 4)}-${c.timestamp.slice(4, 6)}-${c.timestamp.slice(6, 8)}`;
      if ((Date.parse(`${lead.date}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / DAY_MS > 30) tally.mismatch++;
      copies.push({ lead, url: c.snapshotUrl.replace(/^http:/, "https:") });
    }
    if ((i + 1) % 10 === 0) print(`  checked ${i + 1} of ${drawn.length}`);
    if (c.status === "retry" && c.busy) {
      print("  the availability API answered 429: stopping the checks.");
      break;
    }
  }
  print(`Of ${drawn.length} drawn: live ${tally.live}, archived ${tally.archived} (${tally.mismatch} more than 30 days older than their row), dead ${tally.dead}, retry ${tally.retry}.`);
  for (const [i, copy] of copies.slice(0, 3).entries()) {
    if (i > 0) await sleep(10_000);
    let status: number | string;
    try {
      const res = await opts.http.pages(copy.url, { headers: { Accept: "text/html" } });
      status = res.status;
      await res.body?.cancel();
    } catch (error) {
      status = (error as Error).message;
    }
    print(`  copy ${i + 1}: ${status}`);
    if (status === 429) {
      print("  web.archive.org answered 429: stopping.");
      break;
    }
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const dataDir = join(REPO_ROOT, "data");
  if (args[0] === "--status" && args.length === 1) return leadStatus(dataDir, (l) => console.log(l));
  if (args[0] === "--survey" && args.length === 2 && /^\d+$/.test(args[1] as string)) {
    const { loadReference } = await import("@oo/schema");
    const { loadIntakeConfig } = await import("../intake/config.ts");
    const { userAgent } = await import("../intake/http.ts");
    const { leadHttp } = await import("./check.ts");
    return leadSurvey(Number(args[1]), {
      dataDir,
      xlsxPath: EATON_XLSX,
      ref: loadReference(join(dataDir, "reference")),
      http: leadHttp(userAgent(loadIntakeConfig().siteUrl)),
      print: (l) => console.log(l),
    });
  }
  throw new Error("Use npm run leads:eaton -- --survey <n> or -- --status; both write nothing. Intake checks leads, and the desk's L releases them.");
}

if (isMainModule(import.meta.url)) {
  main().catch((error: unknown) => {
    console.error((error as Error).message);
    process.exit(1);
  });
}
