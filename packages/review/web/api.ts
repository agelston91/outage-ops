// The desk's server, from the page. Same origin only; writes send JSON, which the server insists on. Every decision
// names the version of the card it was made on, and the server refuses it (409) when the card has changed since.
import type { IncidentInput } from "@oo/schema";
import type { QueueEntry, ViaGroup } from "../shared/input.ts";

export class ApiError extends Error {
  readonly status: number;
  readonly issues: string[];
  constructor(status: number, message: string, issues: string[] = []) {
    super(message);
    this.status = status;
    this.issues = issues;
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { ...(init?.body ? { "Content-Type": "application/json" } : {}), Accept: "application/json" } });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let body: { error?: string; issues?: string[] } = {};
  try {
    body = text ? (JSON.parse(text) as typeof body) : {};
  } catch {
    // a plain-text answer, such as the server's 403 or 415: its text is the message
    if (!res.ok) throw new ApiError(res.status, text.slice(0, 300) || `HTTP ${res.status}`);
    throw new ApiError(res.status, "the desk's server answered something that isn't JSON");
  }
  if (!res.ok) throw new ApiError(res.status, body.error ?? `HTTP ${res.status}`, body.issues ?? []);
  return body as T;
}
const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

export const getMeta = () => call<{ reviewer: string; reasons: string[] }>("/api/meta");
export const getQueue = (via?: ViaGroup) => call<QueueEntry[]>(via ? `/api/queue?via=${via}` : "/api/queue");
export const approve = (card: QueueEntry, incident: IncidentInput, seconds: number) =>
  call<{ id: string }>(`/api/queue/${card.qid}/approve`, post({ incident, seconds, version: card.version }));
export const reject = (card: QueueEntry, reason: string, seconds: number) => call<void>(`/api/queue/${card.qid}/reject`, post({ reason, seconds, version: card.version }));
export const rejectMany = (cards: { qid: string; version: string; seconds: number }[], reason: string) => call<void>("/api/queue/reject", post({ items: cards, reason }));
