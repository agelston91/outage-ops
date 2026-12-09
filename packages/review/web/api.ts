// The desk's server, from the page. Same origin only; writes send JSON, which the server insists on. Every decision
// names the version of the card it was made on, and the server refuses it (409) when the card has changed since.
import type { Incident, IncidentInput } from "@oo/schema";
import type { QueueEntry } from "../shared/input.ts";
import type { OfficialCard } from "../shared/official.ts";
import type { FormReference } from "./form.ts";

export class ApiError extends Error {
  readonly status: number;
  readonly issues: string[];
  constructor(status: number, message: string, issues: string[] = []) {
    super(message);
    this.status = status;
    this.issues = issues;
  }
}

/**
 * The id of the desk that served this page, from its meta, sent with every call. Another desk now on the port answers
 * a stale tab with a 409 marked `stale`, and the page tells the reviewer to reload (DESK_STALE).
 */
let deskId: string | undefined;
export const DESK_STALE = "oo-desk-stale";

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { ...(init?.body ? { "Content-Type": "application/json" } : {}), Accept: "application/json", ...(deskId ? { "X-Desk": deskId } : {}) } });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let body: { error?: string; issues?: string[]; stale?: boolean } = {};
  try {
    body = text ? (JSON.parse(text) as typeof body) : {};
  } catch {
    // a plain-text answer, such as the server's 403 or 415: its text is the message
    if (!res.ok) throw new ApiError(res.status, text.slice(0, 300) || `HTTP ${res.status}`);
    throw new ApiError(res.status, "the desk's server answered something that isn't JSON");
  }
  if (res.status === 409 && body.stale) window.dispatchEvent(new Event(DESK_STALE));
  if (!res.ok) throw new ApiError(res.status, body.error ?? `HTTP ${res.status}`, body.issues ?? []);
  return body as T;
}
const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

/** The desk's own facts; `data` names the folder it reviews, and whether that is a copy of the repo's data. */
export const getMeta = async () => {
  const meta = await call<{ reviewer: string; reasons: string[]; mapStyle: string; desk?: string; data?: { dir: string; copy: boolean }; openWork?: number }>("/api/meta");
  deskId = meta.desk;
  return meta;
};
export const getQueue = () => call<QueueEntry[]>("/api/queue");
/** L (T5.6): the newest archive-only lead, released as a card; a 409 says why it was held. */
export const releaseLead = () => call<QueueEntry>("/api/leads/release", post({}));
export const approve = (card: QueueEntry, incident: IncidentInput, seconds: number) =>
  call<{ id: string }>(`/api/queue/${card.qid}/approve`, post({ incident, seconds, version: card.version }));
export const reject = (card: QueueEntry, reason: string, seconds: number) => call<void>(`/api/queue/${card.qid}/reject`, post({ reason, seconds, version: card.version }));
export const rejectMany = (cards: { qid: string; version: string; seconds: number }[], reason: string) => call<void>("/api/queue/reject", post({ items: cards, reason }));

/** A published incident as the merge list shows it (GET /api/incidents/near). */
export type NearIncident = { id: string; km: number; date: string; title: string; title_en?: string; cause: string; agent?: string; place: string; customers?: number | null; sources: number };

export const getReference = () => call<FormReference>("/api/reference");
export const getNear = (lat: number, lon: number, date: string) => call<NearIncident[]>(`/api/incidents/near?lat=${lat}&lon=${lon}&date=${encodeURIComponent(date)}`);
/** `title`: an unread lead's headline, typed from its copy (T5.6). */
export const merge = (card: QueueEntry, into: string, seconds: number, title?: string) =>
  call<{ id: string }>(`/api/queue/${card.qid}/merge`, post({ into, seconds, version: card.version, ...(title === undefined ? {} : { title }) }));

/** A published incident as P's search lists it (GET /api/incidents/search, T4.4). */
export type SearchHit = { id: string; date: string; title: string; title_en?: string; place: string; cause: string };
export const searchIncidents = (q: string) => call<SearchHit[]>(`/api/incidents/search?q=${encodeURIComponent(q)}`);
/** An incident with its file's version, which a correction or retraction sends back (a file changed since is a 409). */
export const getIncident = (id: string) => call<{ incident: Incident; version: string }>(`/api/incidents/${encodeURIComponent(id)}`);
/** Corrects a published incident; an archive row's correction names its source and a note. Answers the fields changed. */
export const correctIncident = (id: string, input: IncidentInput, fix: { version: string; seconds: number; source?: string; note?: string }) =>
  call<{ changed: string[] }>(`/api/incidents/${encodeURIComponent(id)}`, { method: "PUT", body: JSON.stringify({ input, ...fix }) });
export const retractIncident = (id: string, reason: string, fix: { version: string; seconds: number; source?: string }) => call<void>(`/api/incidents/${encodeURIComponent(id)}/retract`, post({ reason, ...fix }));

/** DOE's reports (T5.4): the undecided candidates or the linked pairs. */
export const getOfficial = (which: "candidates" | "linked") => call<OfficialCard[]>(`/api/official/${which}`);
/** Links a DOE event to a published incident, or dismisses the pair (or unlinks a linked one). */
export const decideOfficial = (event: string, id: string, decision: "link" | "dismiss", seconds: number) => call<void>("/api/official/decide", post({ event, id, decision, seconds }));
