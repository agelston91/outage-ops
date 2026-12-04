// The desk's server, from the page. Same origin only; writes send JSON, which the server insists on. Every decision
// names the version of the card it was made on, and the server refuses it (409) when the card has changed since.
import type { IncidentInput } from "@oo/schema";
import type { QueueEntry } from "../shared/input.ts";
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
export type NearIncident = { id: string; km: number; date: string; title: string; cause: string; agent?: string; place: string; customers?: number | null; sources: number };

export const getReference = () => call<FormReference>("/api/reference");
export const getNear = (lat: number, lon: number, date: string) => call<NearIncident[]>(`/api/incidents/near?lat=${lat}&lon=${lon}&date=${encodeURIComponent(date)}`);
export const merge = (card: QueueEntry, into: string, seconds: number) => call<{ id: string }>(`/api/queue/${card.qid}/merge`, post({ into, seconds, version: card.version }));
