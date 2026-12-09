// T5.4: the review log's DOE decisions (link and dismiss lines), and the desk's two lists made from them: the
// undecided candidates and the linked pairs.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ReviewLineSchema, loadOe417Ref } from "@oo/schema";
import type { Incident, Oe417Event } from "@oo/schema";
import type { Published } from "../build/types.ts";
import { listJsonFiles } from "../validate.ts";
import { findOe417Candidates, pairKey } from "./match.ts";
import type { Oe417Candidate } from "./match.ts";

export type PairDecision = { event: string; id: string; decision: "link" | "dismiss"; at: string };

/** The published incident an id stands for now: itself, or the one it was merged into (down the chain); else none. */
export function keptId(id: string, byId: Map<string, Incident>): string | undefined {
  const seen = new Set<string>();
  for (let cur = byId.get(id); cur; cur = cur.merged_into ? byId.get(cur.merged_into) : undefined) {
    if (seen.has(cur.id)) return undefined;
    seen.add(cur.id);
    if (cur.status === "published") return cur.id;
    if (cur.status !== "merged") return undefined;
  }
  return undefined;
}

/**
 * The last link or dismiss line per pair: lines in the order they were written (files by name, lines in order), then
 * a stable sort by `at`, so of two lines in one second the later one wins. With `byId`, each line's incident is the
 * one it stands for now (keptId): a link to an incident merged since and a dismiss of the kept one are one pair.
 * A line that fails its schema is skipped; npm run validate reports it.
 */
export function pairDecisions(dataDir: string, byId?: Map<string, Incident>): Map<string, PairDecision> {
  const dir = join(dataDir, "reviews");
  const last = new Map<string, PairDecision>();
  if (!existsSync(dir)) return last;
  const lines: PairDecision[] = [];
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".jsonl")).sort()) {
    for (const text of readFileSync(join(dir, name), "utf8").split("\n")) {
      if (!text.includes('"link"') && !text.includes('"dismiss"')) continue;
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        continue;
      }
      const parsed = ReviewLineSchema.safeParse(raw);
      if (!parsed.success) continue;
      const l = parsed.data;
      if ((l.decision !== "link" && l.decision !== "dismiss") || !l.event || !l.id) continue;
      lines.push({ event: l.event, id: (byId && keptId(l.id, byId)) || l.id, decision: l.decision, at: l.at });
    }
  }
  const timeOf = (at: string) => Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(at) ? `${at}T00:00:00Z` : at);
  lines.sort((a, b) => timeOf(a.at) - timeOf(b.at));
  for (const p of lines) last.set(pairKey(p.event, p.id), p);
  return last;
}

/** The pairs whose last line is a link (with `byId`, by the incidents they stand for now). */
export const linkedPairs = (dataDir: string, byId?: Map<string, Incident>) => [...pairDecisions(dataDir, byId).values()].filter((p) => p.decision === "link");

/** Every incident file, read without the schema (validate checks them): for the desk's lists, which must be quick. */
function readAll(dataDir: string): Incident[] {
  return listJsonFiles(join(dataDir, "incidents")).map((f) => JSON.parse(readFileSync(f, "utf8")) as Incident);
}

/** Every DOE event in data/official/oe417/, without the schema (validate checks them). */
function readEvents(dataDir: string): Oe417Event[] {
  const dir = join(dataDir, "official/oe417");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => /^\d{4}\.json$/.test(n))
    .sort()
    .flatMap((n) => (JSON.parse(readFileSync(join(dir, n), "utf8")) as { events: Oe417Event[] }).events);
}

/** Whether this data folder has DOE's reports imported. */
export const hasOfficial = (dataDir: string) => existsSync(join(dataDir, "official/oe417"));

/** A linked event the import no longer produces, as the desk shows it, so the link can still be dismissed. */
function goneEvent(id: string): Oe417Event {
  return { id, year: Number(id.slice(6, 10)) || 0, area: "", states: [], event_type: "No longer in DOE's files", cause: "unknown", outage: false, demand_mw: null, customers: null };
}

/**
 * The desk's DOE lists: candidates (undecided pairs, best first) and linked pairs (newest decision first), each by
 * the incident it stands for now. A link to an event the import no longer has is listed too, to be dismissed.
 */
export function officialLists(dataDir: string, refDir: string, incidents: Incident[] = readAll(dataDir)): { candidates: Oe417Candidate[]; linked: Oe417Candidate[] } {
  if (!hasOfficial(dataDir)) return { candidates: [], linked: [] };
  const ref = loadOe417Ref(refDir);
  const events = readEvents(dataDir);
  const byId = new Map(incidents.map((i) => [i.id, i]));
  const decisions = pairDecisions(dataDir, byId);
  const published = incidents.filter((i): i is Published => i.status === "published" && i.geo !== undefined);
  const candidates = findOe417Candidates(events, published, new Set(decisions.keys()), ref);
  const eventById = new Map(events.map((e) => [e.id, e]));
  const linked = [...decisions.values()]
    .filter((p) => p.decision === "link")
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || pairKey(a.event, a.id).localeCompare(pairKey(b.event, b.id)))
    .flatMap((p) => {
      const incident = byId.get(p.id);
      if (!incident || incident.status !== "published") return [];
      const event = eventById.get(p.event) ?? goneEvent(p.event);
      const days = event.began ? (Date.parse(`${incident.date}T00:00:00Z`) - Date.parse(`${event.began}T00:00:00Z`)) / 86_400_000 : 0;
      return [{ event, incident: incident as Published, days }];
    });
  return { candidates, linked };
}

/** Whether a decision is allowed: a link or dismiss of an undecided candidate, or a dismiss of a linked pair. */
export function decisionAllowed(lists: { candidates: Oe417Candidate[]; linked: Oe417Candidate[] }, event: string, id: string, decision: "link" | "dismiss"): boolean {
  const is = (c: Oe417Candidate) => c.event.id === event && c.incident.id === id;
  return lists.candidates.some(is) || (decision === "dismiss" && lists.linked.some(is));
}
