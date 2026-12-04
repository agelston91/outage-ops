// The desk's L (docs/PLAN.md T5.6): an archive-only lead, released as a stub card. Its Wayback copy is opened once from
// the reviewer's machine; the stub is written to data/leads/local/ (git-ignored), so the row's date, place and agent
// never reach git: only the incident the reviewer approves, with every fact taken from the copy, does.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { QueueItemSchema } from "@oo/schema";
import type { Extraction, QueueItem } from "@oo/schema";
import { snapshotUrl } from "../archive/overrides.ts";
import type { Gazetteer } from "../geo/gazetteer.ts";
import { geocode } from "../geo/geocode.ts";
import type { GeoResult, Override } from "../geo/geocode.ts";
import { canonicalUrl, domainOf } from "../intake/canonical.ts";
import { findPossibleDuplicates } from "../intake/duplicates.ts";
import { buildPublishedIndex } from "../intake/published-index.ts";
import { qidFor, writeAtomic } from "../intake/queue.ts";
import { stableJson } from "../json.ts";
import { openWork } from "../workload.ts";
import {
  EATON_XLSX,
  LEAD_FLAG,
  appendLeadLines,
  broughtToday,
  buildLeads,
  knownIndex,
  leadStates,
  leadStubDir,
  parseEatonRows,
  readLeadLines,
} from "./eaton.ts";
import type { Lead, LeadDeps } from "./eaton.ts";

/** A copy more than this much older than its row may be of another story, or Eaton's date is off. */
const MISMATCH_DAYS = 30;
const DAY_MS = 86_400_000;
const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

/** A headline made from the link's words, for a card nobody has read: its last meaningful path segment, else its host. */
export function titleFromLink(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url.slice(0, 300);
  }
  const segments = u.pathname.split("/").filter(Boolean).reverse();
  for (const segment of segments) {
    let text = segment;
    try {
      text = decodeURIComponent(segment);
    } catch {
      text = segment;
    }
    const words = text
      .replace(/\.[a-z0-9]{2,5}$/i, "")
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => /\p{L}/u.test(w));
    if (words.length >= 2) {
      const title = words.join(" ");
      return (title[0]?.toUpperCase() ?? "") + title.slice(1, 300);
    }
  }
  return domainOf(url);
}

/** The flags a geocode earns, as intake gives them. */
function geocodeFlags(g: GeoResult): string[] {
  if (g.confidence === "medium") return ["geocode_ambiguous"];
  if (g.confidence === "low") return ["geocode_low"];
  if (g.confidence === "none") return ["geocode_none"];
  return [];
}

export type ReleaseDeps = LeadDeps & { gazetteer: () => Gazetteer; overrides: Override[] };

/**
 * L: the newest archive-only lead waiting, released as a stub when the rights entry is there, the day's leads aren't
 * all in (dailyCap, counting intake's) and open work is under maxOpenWork. Its copy is opened once: a 404 or 410 marks
 * the lead dead; any other answer but 200 holds it and says why. Otherwise the stub goes to data/leads/local/<qid>.json
 * with a `released` line: the row's date (date_basis none), place and agent, cause animal, confidence 0, no counts or
 * evidence, placed with GeoNames and checked for duplicates, and its one article: the link, a title from its words,
 * no date, and the copy (archive Y, https).
 */
export async function releaseArchived(opts: { dataDir: string; xlsxPath?: string; now: Date }, deps: ReleaseDeps): Promise<QueueItem | { held: string }> {
  const { config } = deps;
  const at = iso(opts.now);
  if (!config.rights) return { held: "no rights entry in config/leads.json: leads are off" };
  const lines = await readLeadLines(opts.dataDir);
  if (broughtToday(lines, opts.now) >= config.dailyCap) return { held: `today's ${config.dailyCap} leads are in: try tomorrow` };
  const open = (await openWork(opts.dataDir)).total;
  if (open >= config.maxOpenWork) return { held: `open work is ${open}: no lead until it is under ${config.maxOpenWork}` };
  const states = leadStates(lines);
  const { leads } = buildLeads(parseEatonRows(opts.xlsxPath ?? EATON_XLSX, deps.ref), await knownIndex(opts.dataDir));
  const lead = leads.find((l) => states.get(l.key)?.last.status === "archived");
  const timestamp = lead ? states.get(lead.key)?.last.timestamp : undefined;
  if (!lead || !timestamp) return { held: "no archive-only lead is waiting" };
  const copy = snapshotUrl(timestamp, lead.url).replace(/^http:/, "https:");
  let status: number;
  try {
    const res = await deps.http.pages(copy, { headers: { Accept: "text/html" } });
    status = res.status;
    await res.body?.cancel();
  } catch (error) {
    return { held: `the copy couldn't be opened (${(error as Error).message}): try again later` };
  }
  if (status === 404 || status === 410) {
    await appendLeadLines(opts.dataDir, [{ at, key: lead.key, status: "dead", reason: `the copy answered HTTP ${status}` }]);
    return { held: `the copy is gone (HTTP ${status}): the lead is marked dead` };
  }
  if (status !== 200) return { held: `web.archive.org answered HTTP ${status}: the lead waits, try again later` };
  const item = stubOf(lead, copy, timestamp, at, opts.dataDir, deps);
  await mkdir(leadStubDir(opts.dataDir), { recursive: true });
  await writeAtomic(join(leadStubDir(opts.dataDir), `${item.qid}.json`), stableJson(item));
  await appendLeadLines(opts.dataDir, [{ at, key: lead.key, status: "released", timestamp }]);
  return item;
}

function stubOf(lead: Lead, copy: string, timestamp: string, at: string, dataDir: string, deps: ReleaseDeps): QueueItem {
  const canonical = canonicalUrl(lead.url);
  const extraction: Extraction = {
    is_power_outage: true,
    cause: "animal",
    agent: lead.agent,
    date: lead.date,
    date_basis: "none",
    place: lead.place,
    targets: [],
    fire: false,
    confidence: 0,
    evidence: [],
  };
  const geo: GeoResult = lead.place.country
    ? geocode({ ...lead.place, country: lead.place.country }, deps.gazetteer(), deps.overrides)
    : { confidence: "none", candidates: [], reason: "no country" };
  const article = {
    url: lead.url,
    canonical,
    title: titleFromLink(lead.url),
    publisher: domainOf(lead.url),
    via: "lead" as const,
    archive: { status: "Y" as const, url: copy, checked: at },
  };
  const copyDay = `${timestamp.slice(0, 4)}-${timestamp.slice(4, 6)}-${timestamp.slice(6, 8)}`;
  const older = (Date.parse(`${lead.date}T00:00:00Z`) - Date.parse(`${copyDay}T00:00:00Z`)) / DAY_MS > MISMATCH_DAYS;
  const flags = new Set([LEAD_FLAG, "lead_unread", "lead_archive_only", "title_from_link", ...geocodeFlags(geo), ...(older ? ["lead_date_mismatch"] : [])]);
  const placed = geo.geo !== undefined;
  const item: QueueItem = {
    qid: qidFor(canonical),
    created: at,
    articles: [article],
    extraction,
    geocode: { confidence: geo.confidence, ...(geo.geo ? { geo: geo.geo } : {}), candidates: geo.candidates },
    possible_duplicates: placed ? findPossibleDuplicates({ articles: [{ ...article, domain: article.publisher }], extraction, geo }, buildPublishedIndex(dataDir)) : [],
    flags: [...flags].sort(),
  };
  return QueueItemSchema.parse(item);
}
