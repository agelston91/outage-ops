// RSS 2.0 and Atom feeds, Google Alerts' included. A small reader for the few parts intake needs, rather than an
// XML library (T3.1 names no dependencies). Feeds are untrusted: every scan is linear (indexOf, never a regex that
// can backtrack across the document), sizes are capped, and everything taken from a feed stays text.
import { canonicalUrl, cleanLink, domainOf, unwrapRedirect } from "../canonical.ts";
import { clip, decodeXml, textFromHtml } from "../text.ts";
import type { Article, HttpGet } from "../types.ts";

const MAX_FEED_BYTES = 5_000_000;
const MAX_ITEMS = 500;
const MAX_SNIPPET = 300;

const isSpace = (c: string | undefined) => c === " " || c === "\t" || c === "\n" || c === "\r";

/** Index of the next `<name` start tag at or after `from` (exact case, as XML is), or -1. */
function openAt(xml: string, name: string, from: number): number {
  let i = from;
  for (;;) {
    i = xml.indexOf(`<${name}`, i);
    if (i < 0) return -1;
    const next = xml[i + name.length + 1];
    if (next === ">" || next === "/" || isSpace(next)) return i;
    i += name.length + 1;
  }
}

/** Index of the ">" ending the tag that starts at `start`, skipping quoted values; -1 when a "<" or the end comes first. */
function tagEnd(xml: string, start: number): number {
  let quote = "";
  for (let i = start + 1; i < xml.length; i++) {
    const c = xml[i];
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === ">") return i;
    else if (c === "<") return -1;
  }
  return -1;
}

type Element = { attrs: string; body: string; end: number };

/** The first `<name …>…</name>` at or after `from`: its attributes and content. A self-closing tag has an empty body. */
function elementAt(xml: string, name: string, from = 0): Element | undefined {
  for (let at = from; ; ) {
    const open = openAt(xml, name, at);
    if (open < 0) return undefined;
    const end = tagEnd(xml, open);
    if (end < 0) {
      at = open + name.length + 1;
      continue;
    }
    const attrs = xml.slice(open + name.length + 1, end);
    if (xml[end - 1] === "/") return { attrs: attrs.slice(0, -1), body: "", end: end + 1 };
    const close = xml.indexOf(`</${name}>`, end + 1);
    if (close < 0) return undefined;
    return { attrs, body: xml.slice(end + 1, close), end: close + name.length + 3 };
  }
}

/** An element's content as text: CDATA sections kept as written, the rest XML-decoded. */
function xmlText(inner: string): string {
  let out = "";
  for (let at = 0; at < inner.length; ) {
    const cdata = inner.indexOf("<![CDATA[", at);
    if (cdata < 0) {
      out += decodeXml(inner.slice(at));
      break;
    }
    out += decodeXml(inner.slice(at, cdata));
    const close = inner.indexOf("]]>", cdata + 9);
    if (close < 0) {
      out += inner.slice(cdata + 9);
      break;
    }
    out += inner.slice(cdata + 9, close);
    at = close + 3;
  }
  return out;
}

const text = (item: string, name: string) => {
  const el = elementAt(item, name);
  return el ? xmlText(el.body) : undefined;
};

/** An attribute's value from a tag's attribute text, XML-decoded. Linear: no nested quantifiers. */
function attr(attrs: string, name: string): string | undefined {
  const m = new RegExp(`(?:^|\\s)${name.replace(/[.:]/g, "\\$&")}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs);
  return m ? decodeXml(m[1] ?? m[2] ?? "") : undefined;
}

/** Atom's <link href="…"/>: the alternate link (a link with no rel is one), never self or enclosure. */
function atomLink(item: string): string | undefined {
  for (let at = 0; ; ) {
    const link = elementAt(item, "link", at);
    if (!link) return undefined;
    const href = attr(link.attrs, "href");
    if (href && (attr(link.attrs, "rel") ?? "alternate") === "alternate") return href;
    at = link.end;
  }
}

const RFC822 =
  /^(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s*)?\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{4}\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:[+-]\d{4}|ut|utc|gmt|z|[ecmp][sd]t))?$/i;
const ISO = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s*(Z|[+-]\d{2}:?\d{2})?)?$/i;

/**
 * A feed date as ISO 8601 UTC, or undefined for anything that isn't an RFC 822 or ISO 8601 date (such an item is
 * kept as undated rather than misread). An ISO time without an offset is read as UTC, not this machine's time.
 */
export function feedTime(value: string): string | undefined {
  const v = value.trim();
  let t = Number.NaN;
  const iso = ISO.exec(v);
  if (iso) {
    const offset = iso[3] ? (iso[3].toUpperCase() === "Z" ? "Z" : iso[3].replace(/^([+-]\d{2}):?(\d{2})$/, "$1:$2")) : "Z";
    t = Date.parse(iso[2] ? `${iso[1]}T${iso[2]}${offset}` : `${iso[1]}T00:00:00Z`);
  } else if (RFC822.test(v)) t = Date.parse(v);
  return Number.isNaN(t) ? undefined : new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Resolves a link against a base (xml:base or the feed's own address): relative and "//host/…" links count too. */
function resolve(link: string, base: string | undefined): string | undefined {
  try {
    return new URL(link, base).href;
  } catch {
    return undefined;
  }
}

function toArticle(item: Element, base: string | undefined): Article | undefined {
  const itemBase = resolve(attr(item.attrs, "xml:base") ?? "", base) ?? base;
  const guidEl = elementAt(item.body, "guid");
  const guid = guidEl && attr(guidEl.attrs, "isPermaLink") !== "false" ? xmlText(guidEl.body).trim() : undefined;
  const candidates = [atomLink(item.body), text(item.body, "link")?.trim(), guid].filter((l): l is string => Boolean(l));
  let url: string | undefined;
  let canonical: string | undefined;
  for (const link of candidates) {
    const absolute = resolve(link, itemBase);
    if (!absolute) continue;
    try {
      url = cleanLink(unwrapRedirect(absolute));
      canonical = canonicalUrl(url);
      break;
    } catch {
      url = undefined;
    }
  }
  if (!url || !canonical) return undefined;
  const title = textFromHtml(text(item.body, "title") ?? "");
  if (!title) return undefined;
  const when = text(item.body, "published") ?? text(item.body, "pubDate") ?? text(item.body, "updated") ?? text(item.body, "dc:date");
  const published = when ? feedTime(when) : undefined;
  const summary = text(item.body, "summary") ?? text(item.body, "description") ?? text(item.body, "content");
  const snippet = summary ? clip(textFromHtml(summary), MAX_SNIPPET) : "";
  return {
    url,
    canonical,
    title,
    ...(published ? { published } : {}),
    domain: domainOf(canonical),
    ...(snippet ? { snippet } : {}),
    via: "rss",
  };
}

/**
 * The articles in an RSS or Atom document, in feed order, de-duplicated by canonical link. Relative links are
 * resolved against xml:base, then `feedUrl`. Reading stops at the first item that never closes.
 */
export function parseFeed(xml: string, feedUrl?: string): Article[] {
  const atom = openAt(xml, "entry", 0) >= 0 && (openAt(xml, "item", 0) < 0 || openAt(xml, "entry", 0) < openAt(xml, "item", 0));
  const name = atom ? "entry" : "item";
  const root = elementAt(xml, atom ? "feed" : "rss") ?? elementAt(xml, "rdf:RDF");
  const base = resolve(attr(root?.attrs ?? "", "xml:base") ?? "", feedUrl) ?? feedUrl;
  const out: Article[] = [];
  const seen = new Set<string>();
  for (let at = 0, count = 0; count < MAX_ITEMS; count++) {
    const item = elementAt(xml, name, at);
    if (!item) break;
    at = item.end;
    const article = toArticle(item, base);
    if (article && !seen.has(article.canonical)) {
      seen.add(article.canonical);
      out.push(article);
    }
  }
  return out;
}

/** The encoding named by a byte-order mark, the Content-Type header or the XML declaration; UTF-8 otherwise. */
function decode(bytes: Uint8Array, contentType: string | null): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder("utf-8").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  const fromHeader = /charset\s*=\s*"?([\w.:-]+)/i.exec(contentType ?? "")?.[1];
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 200));
  const fromDeclaration = /^<\?xml[^>]*\bencoding\s*=\s*["']([\w.:-]+)["']/i.exec(head)?.[1];
  try {
    return new TextDecoder(fromHeader ?? fromDeclaration ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/** Reads an RSS or Atom feed, unwrapping Google Alerts' redirect links. */
export async function fetchFeed(url: string, http: HttpGet): Promise<Article[]> {
  const res = await http(url);
  if (!res.ok) throw new Error(`feed ${url}: HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > MAX_FEED_BYTES) throw new Error(`feed ${url}: larger than ${MAX_FEED_BYTES} bytes`);
  return parseFeed(decode(bytes, res.headers.get("content-type")), url);
}
