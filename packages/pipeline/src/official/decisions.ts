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

/** The last link or dismiss line per pair (event, id), sorted by `at`, ties by the line's text. */
export function pairDecisions(dataDir: string): Map<string, PairDecision> {
  const dir = join(dataDir, "reviews");
  const last = new Map<string, PairDecision>();
  if (!existsSync(dir)) return last;
  const lines = readdirSync(dir)
    .filter((n) => n.endsWith(".jsonl"))
    .sort()
    .flatMap((n) =>
      readFileSync(join(dir, n), "utf8")
        .split("\n")
        .filter((t) => t.includes('"link"') || t.includes('"dismiss"'))
        .map((text) => ({ text, raw: JSON.parse(text) as { decision?: string } })),
    )
    .filter(({ raw }) => raw.decision === "link" || raw.decision === "dismiss")
    .map(({ text, raw }) => ({ text, line: ReviewLineSchema.parse(raw) }))
    .sort((a, b) => Date.parse(a.line.at) - Date.parse(b.line.at) || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
  for (const { line } of lines) {
    const event = line.event as string;
    const id = line.id as string;
    last.set(pairKey(event, id), { event, id, decision: line.decision as "link" | "dismiss", at: line.at });
  }
  return last;
}

/** The pairs whose last line is a link. */
export const linkedPairs = (dataDir: string) => [...pairDecisions(dataDir).values()].filter((p) => p.decision === "link");

/** Every incident file, read without the schema (validate checks them): for the desk's lists, which must be quick. */
function readAll(dataDir: string): Incident[] {
  return listJsonFiles(join(dataDir, "incidents")).map((f) => JSON.parse(readFileSync(f, "utf8")) as Incident);
}

/** Every DOE event in data/official/oe417/, without the schema (validate checks them). */
function readEvents(dataDir: string) {
  const dir = join(dataDir, "official/oe417");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => /^\d{4}\.json$/.test(n))
    .sort()
    .flatMap((n) => (JSON.parse(readFileSync(join(dir, n), "utf8")) as { events: Oe417Event[] }).events);
}

/** Whether this data folder has DOE's reports imported. */
export const hasOfficial = (dataDir: string) => existsSync(join(dataDir, "official/oe417"));

/** The desk's DOE lists: candidates (undecided pairs, best first) and linked pairs (newest decision first). */
export function officialLists(dataDir: string, refDir: string, incidents: Incident[] = readAll(dataDir)): { candidates: Oe417Candidate[]; linked: Oe417Candidate[] } {
  if (!hasOfficial(dataDir)) return { candidates: [], linked: [] };
  const ref = loadOe417Ref(refDir);
  const events = readEvents(dataDir);
  const decisions = pairDecisions(dataDir);
  const published = incidents.filter((i): i is Published => i.status === "published" && i.geo !== undefined);
  const candidates = findOe417Candidates(events, published, new Set(decisions.keys()), ref);
  const eventById = new Map(events.map((e) => [e.id, e]));
  const byId = new Map(incidents.map((i) => [i.id, i]));
  const linked = [...decisions.values()]
    .filter((p) => p.decision === "link")
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || pairKey(a.event, a.id).localeCompare(pairKey(b.event, b.id)))
    .flatMap((p) => {
      const event = eventById.get(p.event);
      const incident = byId.get(p.id);
      if (!event || !incident) return [];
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

