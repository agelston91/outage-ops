// T5.1b: a post's text. Factual only: what, where, when and how many, the headline and our page's link. No jokes, no
// hashtags, and nothing of CyberSquirrel1's name or persona.
import type { Cause, Incident, Reference } from "@oo/schema";
import { MONTH_SHORT } from "../build/monthly.ts";
import type { Facet } from "./bluesky.ts";

/** Bluesky's limit on a post's text, in graphemes. */
export const MAX_GRAPHEMES = 300;

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
/** A text's length as Bluesky counts it: graphemes (an emoji family is one). */
export const graphemes = (s: string): number => [...segmenter.segment(s)].length;
/** The first `n` graphemes of `s`. */
const firstGraphemes = (s: string, n: number) =>
  [...segmenter.segment(s)]
    .slice(0, n)
    .map((g) => g.segment)
    .join("");

/** The links in a text, as send.ts finds them: from http(s):// to the next space, less the punctuation that ends a sentence. */
export function linkSpans(text: string): { index: number; url: string }[] {
  return [...text.matchAll(/https?:\/\/[^\s]+/gi)].map((m) => ({ index: m.index, url: m[0].replace(/[.,;:!?)\]}'"]+$/, "") }));
}
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;
/** Spaces collapsed, and the brackets a removed link leaves empty. */
const tidy = (s: string) =>
  s
    .replace(/\(\s*\)|\[\s*\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Text from the data (a headline, a place), as a post may carry it: links taken out (a post links only our pages, and a
 * link without its facet has send.ts refuse the whole plan), with any brackets they leave empty, and control characters.
 */
export function cleanText(s: string): string {
  let out = s.replace(CONTROL, " ");
  for (const { url } of linkSpans(out).reverse()) out = out.replace(url, " ");
  return tidy(out);
}

/** A planned post's text broke no rule, but there is no room for it: that entry is dropped (plan.ts). */
export class NoRoomForHeadline extends Error {}

/** Whether `uri` is a page of our site, as send.ts's checks have it. */
const isOurs = (uri: string, siteUrl: string) => {
  try {
    return new URL(uri).href === uri && uri.startsWith(new URL(siteUrl).href);
  } catch {
    return false;
  }
};

/**
 * A retraction's reply: "Retracted: <reason>", its links to our own pages kept, each with its facet, and any other link
 * shown as "(link removed)", so the reply still reads; control characters out; at most MAX_GRAPHEMES.
 */
export function replyText(reason: string, siteUrl: string): { text: string; facets: Facet[] } {
  let body = reason.replace(CONTROL, " ");
  for (const { index, url } of linkSpans(body).reverse()) {
    if (!isOurs(url, siteUrl)) body = `${body.slice(0, index)}(link removed)${body.slice(index + url.length)}`;
  }
  const text = clip(`Retracted: ${tidy(body)}`, MAX_GRAPHEMES);
  const facets: Facet[] = [];
  for (const { index, url } of linkSpans(text)) {
    if (!isOurs(url, siteUrl)) continue;
    const byteStart = Buffer.byteLength(text.slice(0, index), "utf8");
    facets.push({ index: { byteStart, byteEnd: byteStart + Buffer.byteLength(url, "utf8") }, features: [{ $type: "app.bsky.richtext.facet#link", uri: url }] });
  }
  return { text, facets };
}

/** `s` cut to at most `max` graphemes, ending in "…" when it was cut. */
export const clip = (s: string, max: number): string => (graphemes(s) <= max ? s : `${firstGraphemes(s, max - 1).trimEnd()}…`);

/** An outage's date as a post says it: "3 Dec 2026", "Dec 2026" or "2026", with monthLine's month names. */
export function postDate(i: Pick<Incident, "date" | "date_precision">): string {
  const [y, m, d] = i.date.split("-");
  const month = MONTH_SHORT[Number(m) - 1] ?? "";
  if (i.date_precision === "year") return y ?? "";
  if (i.date_precision === "month") return `${month} ${y}`;
  return `${Number(d)} ${month} ${y}`;
}

/** What a post names when the outage has no agent: its cause. */
const CAUSE_NAMES: Record<Cause, string> = {
  animal: "Animal",
  weather: "Weather",
  equipment: "Equipment",
  vehicle: "Vehicle",
  planned: "Planned",
  demand: "Demand",
  vandalism: "Vandalism",
  cyber: "Cyberattack",
  other: "Other cause",
  unknown: "Cause unknown",
};

/** "Squirrel · Topeka, KS, US · 3 Dec 2026 · 3,000 customers": the customers only when they are a number. */
export function postHeader(i: Incident, ref: Reference): string {
  const what = i.agent ? (ref.agents[i.agent]?.label ?? i.agent) : CAUSE_NAMES[i.cause];
  const where = [i.place.city, i.place.region, i.place.country].map((p) => (typeof p === "string" ? cleanText(p) : "")).filter((p) => p !== "").join(", ");
  const parts = [what, where, postDate(i)];
  if (typeof i.customers === "number") parts.push(`${i.customers.toLocaleString("en-US")} customers`);
  return parts.filter((p) => p !== "").join(" · ");
}

/** A link facet for `uri`, which must be in `text` once, at its end. */
export function linkFacet(text: string, uri: string): Facet {
  const at = text.lastIndexOf(uri);
  if (at < 0) throw new Error(`the text doesn't hold its link ${uri}`);
  const byteStart = Buffer.byteLength(text.slice(0, at), "utf8");
  return { index: { byteStart, byteEnd: byteStart + Buffer.byteLength(uri, "utf8") }, features: [{ $type: "app.bsky.richtext.facet#link", uri }] };
}

/**
 * The post for an incident: the header, then the headline (its English when there is one), then our page's link, one
 * to a line. At most MAX_GRAPHEMES: the headline is cut, with "…", never the link. The link's facet uses UTF-8 byte
 * offsets, as Bluesky's are.
 */
export function postText(i: Incident, pageUrl: string, ref: Reference): { text: string; facets: Facet[] } {
  const header = postHeader(i, ref);
  const headline = cleanText(i.title_en ?? i.title);
  const room = MAX_GRAPHEMES - graphemes(`${header}\n\n${pageUrl}`);
  if (room < 2) throw new NoRoomForHeadline(`no room for the headline of ${i.id}`);
  const cut = clip(headline, room);
  const text = `${header}\n${cut}\n${pageUrl}`;
  return { text, facets: [linkFacet(text, pageUrl)] };
}
