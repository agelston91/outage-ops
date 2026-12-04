// The one way intake talks to the web: a User-Agent that points at the site, polite spacing, patience with 429s
// and busy servers, a size cap, and the whole body read before a response counts as received.
import type { HttpGet } from "./types.ts";

/** "OutageOps/0.1 (+<site URL>/about/)", sent with every intake request. */
export function userAgent(siteUrl: string): string {
  return `OutageOps/0.1 (+${new URL("about/", siteUrl.endsWith("/") ? siteUrl : `${siteUrl}/`).href})`;
}

export type HttpOptions = {
  userAgent: string;
  /** Least time between the starts of two requests. GDELT asks for 5 seconds. */
  minIntervalMs?: number;
  /** Wait after a 429, 502, 503 or 504 that names no Retry-After, or after a network failure; doubles each try. */
  retryAfterMs?: number;
  /** The longest Retry-After honoured. A server asking for more gets its reply returned at once, to be reported. */
  maxRetryAfterMs?: number;
  /** Tries after the first failure. Then the last reply is returned, or the failure thrown. */
  retries?: number;
  /** For each try: connecting, waiting and reading the whole body. */
  timeoutMs?: number;
  /** Bodies larger than this are refused, without retrying. */
  maxBytes?: number;
  fetchImpl?: (url: string, init: RequestInit) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

const RETRYABLE = new Set([429, 502, 503, 504]);
const NO_BODY = new Set([101, 204, 205, 304]);

/** A body over the size cap: retrying won't help. */
class TooLarge extends Error {}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** "fetch failed (ECONNRESET)": fetch's message with the reason Node keeps in `cause`. */
function reason(error: unknown): string {
  const e = error as { message?: string; name?: string; cause?: { code?: string; name?: string } };
  const why = e.cause?.code ?? e.cause?.name ?? (e.name === "TimeoutError" ? "timed out" : undefined);
  return `${e.message ?? String(error)}${why ? ` (${why})` : ""}`;
}

async function readCapped(res: Response, max: number, url: string): Promise<Uint8Array> {
  const declared = Number(res.headers.get("content-length"));
  const tooLarge = () => new TooLarge(`${hostOf(url)}: larger than ${max} bytes`);
  if (Number.isFinite(declared) && declared > max) {
    await res.body?.cancel();
    throw tooLarge();
  }
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/** An HttpGet for one service. Requests through it are meant to be made one at a time. */
export function makeHttp(opts: HttpOptions): HttpGet {
  const { minIntervalMs = 0, retryAfterMs = 10_000, maxRetryAfterMs = 120_000, retries = 3, timeoutMs = 30_000, maxBytes = 10_000_000 } = opts;
  const fetchImpl = opts.fetchImpl ?? ((url, init) => fetch(url, init));
  const sleep = opts.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = opts.now ?? Date.now;
  let last = Number.NEGATIVE_INFINITY;

  /** A wait the caller can cut short with its signal. */
  const pause = async (ms: number, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    if (!signal) return sleep(ms);
    await new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      sleep(ms).then(
        () => {
          signal.removeEventListener("abort", onAbort);
          resolve();
        },
        (error: unknown) => {
          signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  };

  return async (url, init = {}) => {
    const caller = init.signal ?? undefined;
    for (let attempt = 0; ; attempt++) {
      const wait = last + minIntervalMs - now();
      if (wait > 0) await pause(wait, caller);
      last = now();
      const headers = new Headers(init.headers);
      headers.set("User-Agent", opts.userAgent);
      const signal = caller ? AbortSignal.any([caller, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
      let res: Response;
      try {
        const raw = await fetchImpl(url, { ...init, headers, signal });
        const body = NO_BODY.has(raw.status) ? null : await readCapped(raw, maxBytes, url);
        res = new Response(body, { status: raw.status, statusText: raw.statusText, headers: raw.headers });
        // A Response made from a body has no URL: keep the one fetch ended at, after any redirects (T5.6's leads).
        Object.defineProperty(res, "url", { value: raw.url || url, enumerable: true });
      } catch (error) {
        // The caller's own cancel is passed through as it is; a body over the cap won't shrink on retry.
        if (caller?.aborted) throw caller.reason;
        // A refused address (guard.ts) is refused again on every try.
        if (error instanceof TooLarge || (error as Error).name === "BlockedAddress") throw error;
        if (attempt >= retries) throw new Error(`${hostOf(url)}: ${reason(error)} after ${attempt + 1} tries`, { cause: error });
        await pause(retryAfterMs * 2 ** attempt, caller);
        continue;
      }
      if (!RETRYABLE.has(res.status) || attempt >= retries) return res;
      const header = res.headers.get("retry-after");
      const seconds = Number(header);
      const asked = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : header && !Number.isNaN(Date.parse(header)) ? Date.parse(header) - now() : undefined;
      if (asked !== undefined && asked > maxRetryAfterMs) return res;
      await pause(asked !== undefined && asked > 0 ? asked : retryAfterMs * 2 ** attempt, caller);
    }
  };
}
