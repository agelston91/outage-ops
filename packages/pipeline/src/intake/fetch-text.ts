// An article's readable text, for the model to read alongside the headline. Nothing is kept: the text goes into one
// extraction request and no further. Anything short of a plain, readable, free HTML page gives undefined, and the
// article is read from its headline alone.
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { loadIntakeConfig } from "./config.ts";
import { makeGuardedFetch } from "./guard.ts";
import { makeHttp, userAgent } from "./http.ts";
import type { HttpGet } from "./types.ts";

export const TEXT_TIMEOUT_MS = 10_000;
export const MAX_HTML_BYTES = 2_000_000;
/** Less readable text than this is a cookie wall, a teaser or a page built in the browser, not the story. */
export const MIN_TEXT_CHARS = 300;

let pagesHttp: HttpGet | undefined;
/**
 * News sites one at a time, a second apart, with the intake's User-Agent, through the address guard (T4.4b): a story's
 * link is someone else's choice, so nothing on a private network is ever fetched, redirects included.
 */
function defaultHttp(): HttpGet {
  pagesHttp ??= makeHttp({ userAgent: userAgent(loadIntakeConfig().siteUrl), minIntervalMs: 1_000, retries: 1, timeoutMs: TEXT_TIMEOUT_MS, maxBytes: MAX_HTML_BYTES, fetchImpl: makeGuardedFetch() });
  return pagesHttp;
}

/** The charset a page declares in its Content-Type header or, failing that, in a meta tag near its start. */
function decode(bytes: Uint8Array, contentType: string): string {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 4096));
  const label = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/** schema.org's subscription markup: a page that says it isn't free is behind a paywall, so it isn't read. */
const PAYWALLED = /"isAccessibleForFree"\s*:\s*"?false"?/i;

/** Deeper than this, a page isn't an article, and the parser's recursion could overflow the stack on it. */
export const MAX_DEPTH = 800;
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const isLetter = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isNameChar = (c: number) => isLetter(c) || (c >= 48 && c <= 57) || c === 45;

/**
 * How deeply a page's elements nest, roughly: one linear pass over its tags, passing over comments, scripts and
 * styles, with void and self-closing elements not counted.
 */
export function nestingDepth(html: string): number {
  const lower = html.toLowerCase();
  let depth = 0;
  let max = 0;
  for (let i = 0; i < html.length; ) {
    const lt = html.indexOf("<", i);
    if (lt < 0) break;
    if (html.startsWith("!--", lt + 1)) {
      const end = html.indexOf("-->", lt + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    const gt = html.indexOf(">", lt + 1);
    if (gt < 0) break;
    i = gt + 1;
    if (html.charCodeAt(lt + 1) === 47) {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (!isLetter(html.charCodeAt(lt + 1))) continue;
    let end = lt + 1;
    while (end < gt && isNameChar(html.charCodeAt(end))) end++;
    const name = lower.slice(lt + 1, end);
    if (name === "script" || name === "style") {
      const close = lower.indexOf(`</${name}`, gt + 1);
      i = close < 0 ? html.length : close;
      continue;
    }
    if (VOID.has(name) || html.charCodeAt(gt - 1) === 47) continue;
    depth++;
    if (depth > max) max = depth;
  }
  return max;
}

/**
 * The readable text of an HTML page, or undefined when there is too little of it, the page is paywalled, nests too
 * deeply, or can't be parsed.
 */
export function readableText(html: string): string | undefined {
  if (PAYWALLED.test(html) || nestingDepth(html) > MAX_DEPTH) return undefined;
  let parsed: ReturnType<Readability["parse"]>;
  try {
    const { document } = parseHTML(html);
    parsed = new Readability(document as unknown as ConstructorParameters<typeof Readability>[0]).parse();
  } catch {
    return undefined;
  }
  const text = (parsed?.textContent ?? "")
    .replace(/[ \t ]+/g, " ")
    .replace(/\s*\n\s*/g, "\n")
    .replace(/\n{2,}/g, "\n\n")
    .trim();
  return text.length >= MIN_TEXT_CHARS ? text : undefined;
}

/**
 * The article at `url` as readable text: a 10-second limit, at most 2 MB of HTML, and undefined on any failure, on
 * something that isn't an HTML page, on a paywall, or when the page holds too little text to be the story.
 */
export async function fetchArticleText(url: string, http: HttpGet = defaultHttp(), opts: { timeoutMs?: number } = {}): Promise<string | undefined> {
  let res: Response;
  try {
    res = await http(url, { redirect: "follow", headers: { Accept: "text/html,application/xhtml+xml" }, signal: AbortSignal.timeout(opts.timeoutMs ?? TEXT_TIMEOUT_MS) });
  } catch {
    return undefined;
  }
  if (!res.ok) return undefined;
  const type = res.headers.get("content-type") ?? "";
  if (type && !/\b(html|xhtml)\b/i.test(type)) return undefined;
  if (Number(res.headers.get("content-length")) > MAX_HTML_BYTES) return undefined;
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await res.arrayBuffer());
  } catch {
    return undefined;
  }
  if (bytes.byteLength > MAX_HTML_BYTES) return undefined;
  return readableText(decode(bytes, type));
}
