import type { IncidentDraft } from "@oo/schema";
import { normalizeName } from "../geo/names.ts";

export type DuplicateGroup = { keep: string; merge: string[]; reason: string };
/** Rows that share something but are not merged automatically; a person decides. */
export type SharedGroup = { label: string; ids: string[] };

const filledFields = (d: IncidentDraft) =>
  Object.values(d).filter((v) => v !== undefined).length + Object.keys(d.place).length;
const rowOf = (d: IncidentDraft) => d.cs1_row ?? Number.MAX_SAFE_INTEGER;

function groupBy(drafts: IncidentDraft[], keyOf: (d: IncidentDraft) => string | undefined): Map<string, IncidentDraft[]> {
  const groups = new Map<string, IncidentDraft[]>();
  for (const d of drafts) {
    const key = keyOf(d);
    if (key === undefined) continue;
    const list = groups.get(key);
    if (list) list.push(d);
    else groups.set(key, [d]);
  }
  return groups;
}

/** Same link, date, agent and city: the same outage entered twice. Keeps the fuller row, or the lower row on a tie. */
export function findDuplicateGroups(drafts: IncidentDraft[]): DuplicateGroup[] {
  const groups = groupBy(drafts, (d) => {
    const url = d.sources[0]?.url;
    return url && d.place.city && d.agent ? [url, d.date, d.agent, normalizeName(d.place.city)].join("\u0000") : undefined;
  });
  const out: DuplicateGroup[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const [keep, ...rest] = [...members].sort((a, b) => filledFields(b) - filledFields(a) || rowOf(a) - rowOf(b));
    if (keep) out.push({ keep: keep.id, merge: rest.map((d) => d.id).sort(), reason: "same link, date, animal and city" });
  }
  return out.sort((a, b) => a.keep.localeCompare(b.keep));
}

function shared(groups: Map<string, IncidentDraft[]>, merged: DuplicateGroup[], label: (d: IncidentDraft) => string): SharedGroup[] {
  const mergedSets = new Set(merged.map((g) => [g.keep, ...g.merge].sort().join(",")));
  return [...groups.values()]
    .filter((members) => members.length > 1)
    .map((members) => ({ label: label(members[0] as IncidentDraft), ids: members.map((d) => d.id).sort() }))
    .filter((g) => !mergedSets.has(g.ids.join(",")))
    .sort((a, b) => (a.ids[0] ?? "").localeCompare(b.ids[0] ?? ""));
}

/** Links cited by more than one row that were not merged automatically. */
export function sharedLinks(drafts: IncidentDraft[], merged: DuplicateGroup[]): SharedGroup[] {
  return shared(groupBy(drafts, (d) => d.sources[0]?.url), merged, (d) => d.sources[0]?.url ?? "");
}

/** The same date, city and animal on more than one row (not merged automatically). */
export function repeatedEvents(drafts: IncidentDraft[], merged: DuplicateGroup[]): SharedGroup[] {
  const groups = groupBy(drafts, (d) =>
    d.place.city && d.agent ? [d.date, normalizeName(d.place.city), d.agent].join("\u0000") : undefined,
  );
  return shared(groups, merged, (d) => `${d.date} · ${d.place.city} · ${d.agent}`);
}
