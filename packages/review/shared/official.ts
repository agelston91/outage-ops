// T5.4: a DOE card at the desk: DOE's report beside the published incident it may be. Shared by the server and the page.
import type { Incident, Oe417Event } from "@oo/schema";

export type OfficialIncident = {
  id: string;
  date: string;
  title: string;
  title_en?: string;
  place: string;
  cause: string;
  agent?: string;
  customers?: number | null;
  /** The first source's link, which O opens. */
  url?: string;
};
export type OfficialCard = { event: Oe417Event; incident: OfficialIncident; days: number };
export type OfficialDecision = "link" | "dismiss";

/** The incident as the card shows it. */
export function officialIncident(i: Incident): OfficialIncident {
  const url = i.sources.find((s) => s.url)?.url;
  return {
    id: i.id,
    date: i.date,
    title: i.title,
    ...(i.title_en ? { title_en: i.title_en } : {}),
    place: [i.place.city, i.place.region, i.place.country].filter(Boolean).join(", "),
    cause: i.cause,
    ...(i.agent ? { agent: i.agent } : {}),
    ...(i.customers === undefined ? {} : { customers: i.customers }),
    ...(url ? { url } : {}),
  };
}
