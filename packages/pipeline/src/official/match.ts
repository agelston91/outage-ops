// T5.4: which published incidents may be a DOE event, for a reviewer to link or dismiss at the desk.
import type { Oe417Event, Oe417Ref } from "@oo/schema";
import type { Published } from "../build/types.ts";
import { typeKey } from "./parse.ts";

export type Oe417Candidate = { event: Oe417Event; incident: Published; days: number };

/** The places DOE reports cover: the states (by region) and five territories (by country code). */
export const US_TERRITORIES = ["PR", "GU", "VI", "AS", "MP"] as const;

/** An incident's state or territory as DOE's events name them: a US incident's region, or the territory's code. */
export function stateOf(i: Pick<Published, "place">): string | undefined {
  if (i.place.country === "US") return i.place.region;
  return (US_TERRITORIES as readonly string[]).includes(i.place.country) ? i.place.country : undefined;
}

/** A decided pair's key, as the review log's link and dismiss lines name it. */
export const pairKey = (event: string, id: string) => `${event} ${id}`;

const DAY_MS = 86_400_000;
const dayNumber = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / DAY_MS;

/**
 * The undecided pairs: an outage event that is placed and dated, and a published incident known to the day in one of
 * its states, from 1 day before to 2 days after the event began, whose cause the event type may match. Best first:
 * the same cause, then fewer days apart, then more customers; ties by the event's date, its id and the incident's id.
 */
export function findOe417Candidates(events: Oe417Event[], incidents: Published[], decided: Set<string>, ref: Pick<Oe417Ref, "types">): Oe417Candidate[] {
  const byState = new Map<string, Published[]>();
  for (const i of incidents) {
    if (i.status !== "published" || i.date_precision !== "day") continue;
    const s = stateOf(i);
    if (s) byState.set(s, [...(byState.get(s) ?? []), i]);
  }
  const out: Oe417Candidate[] = [];
  for (const event of events) {
    if (!event.outage || !event.began || event.states.length === 0) continue;
    const match = ref.types[typeKey(event.event_type)]?.match ?? [];
    const began = dayNumber(event.began);
    const seen = new Set<string>();
    for (const state of event.states) {
      for (const incident of byState.get(state) ?? []) {
        if (seen.has(incident.id) || decided.has(pairKey(event.id, incident.id))) continue;
        const days = dayNumber(incident.date) - began;
        if (days < -1 || days > 2 || !match.includes(incident.cause)) continue;
        seen.add(incident.id);
        out.push({ event, incident, days });
      }
    }
  }
  return out.sort(
    (a, b) =>
      Number(b.incident.cause === b.event.cause) - Number(a.incident.cause === a.event.cause) ||
      Math.abs(a.days) - Math.abs(b.days) ||
      (b.incident.customers ?? 0) - (a.incident.customers ?? 0) ||
      (a.event.began ?? "").localeCompare(b.event.began ?? "") ||
      a.event.id.localeCompare(b.event.id) ||
      a.incident.id.localeCompare(b.incident.id),
  );
}
