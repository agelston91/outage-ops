// /feed.xml (T5.1): an Atom feed of the latest new or changed outages. Build-time code, pure, so its tests can reach it.
// Ids never come from SITE_URL: a new domain (DESIGN.md, open decision 1) changes the links, never the ids.
import type { Incident } from "@oo/schema";
import { formatDate } from "./format.ts";
import { incidentView } from "./incident.ts";
import type { Labels } from "./incident.ts";
import { SITE_NAME } from "./site.ts";
import { CAUSE_LABELS } from "./causes.ts";
import { href } from "./url.ts";

/** Set once, never changed: the site's host when the feed first shipped, and that month (RFC 4151 tag URIs). */
export const FEED_TAG = "agelston91.github.io,2026-12";
/** DATA_LICENSE.md's credit line. */
export const FEED_RIGHTS = "This data by Space Rogue and Cyber Squirrel 1 is licensed under CC BY-NC-SA 4.0. Headlines belong to their publishers.";

export const entryId = (id: string) => `tag:${FEED_TAG}:incident/${id}`;
export const FEED_ID = `tag:${FEED_TAG}:feed`;

/** A character XML 1.0 allows (its Char production): tab, LF, CR, and the rest from U+0020, less surrogates and U+FFFE/U+FFFF. */
const allowed = (cp: number) => cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);
const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };

/** Text for an element or an attribute: & < > " ' escaped, and every character XML 1.0 can't hold dropped. */
export function xmlText(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    let cp = code;
    let width = 1;
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        width = 2;
      } else continue; // an unpaired high surrogate
    } else if (code >= 0xdc00 && code <= 0xdfff) continue; // an unpaired low surrogate
    if (allowed(cp)) {
      const ch = s.slice(i, i + width);
      out += ESCAPES[ch] ?? ch;
    }
    i += width - 1;
  }
  return out;
}

/** An incident's time in UTC to the second: a bare date counts as 00:00 UTC. */
export function feedTime(value: string): string {
  const t = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : Date.parse(value);
  return new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Published and retracted incidents that have `updated`, newest first, then by id; merged ones never. */
export function feedEntries(incidents: Incident[], limit = 100): Incident[] {
  return incidents
    .filter((i) => (i.status === "published" || i.status === "retracted") && i.updated !== undefined)
    .map((i) => ({ i, t: feedTime(i.updated as string) }))
    .sort((a, b) => (a.t < b.t ? 1 : a.t > b.t ? -1 : a.i.id < b.i.id ? -1 : a.i.id > b.i.id ? 1 : 0))
    .slice(0, limit)
    .map(({ i }) => i);
}

/** The incident page's facts in its words, as plain text. */
function summaryOf(i: Incident, labels: Labels): string {
  const v = incidentView(i, labels);
  const parts = [`Date: ${v.dateText}.`, `Place: ${v.placeText}.`, `Cause: ${v.causeText}.`, `Customers: ${v.customersText}.`, `Duration: ${v.durationText}.`];
  if (v.fire) parts.push("Fire: yes.");
  if (v.deaths !== undefined) parts.push(`Deaths: ${v.deaths}.`);
  const publisher = v.sources[0]?.publisher;
  if (publisher) parts.push(`Source: ${publisher}.`);
  // As the incident page says it: the English headline is the model's, not the publisher's.
  if (v.titleEn) parts.push(`In English (machine translation): ${v.titleEn}`);
  return parts.join(" ");
}

/**
 * The feed. `site` is the public origin (Astro's site): links are absolute from it and `base`; a local build without
 * it writes root-relative links. `updated` is the newest entry's, never the build's time, so two builds write the same
 * bytes. Nothing of a record but its facts: no reviewer, notes or coordinates.
 */
export function atomFeed(entries: Incident[], opts: { site?: string; base: string; labels: Labels }): string {
  const link = (path: string) => (opts.site ? new URL(href(path, opts.base), opts.site).href : href(path, opts.base));
  const updated = entries[0]?.updated ? feedTime(entries[0].updated) : "1970-01-01T00:00:00Z";
  const lines = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <id>${xmlText(FEED_ID)}</id>`,
    `  <title>${xmlText(`${SITE_NAME}: new and changed outages`)}</title>`,
    `  <updated>${updated}</updated>`,
    `  <author><name>${xmlText(SITE_NAME)}</name></author>`,
    `  <link rel="self" type="application/atom+xml" href="${xmlText(link("feed.xml"))}"/>`,
    `  <link rel="alternate" type="text/html" href="${xmlText(link(""))}"/>`,
    `  <rights>${xmlText(FEED_RIGHTS)}</rights>`,
  ];
  for (const i of entries) {
    const retracted = i.status === "retracted";
    const first = i.sources[0];
    lines.push(
      "  <entry>",
      `    <id>${xmlText(entryId(i.id))}</id>`,
      `    <title type="text">${xmlText(retracted ? `Retracted: ${i.title}` : i.title)}</title>`,
      `    <updated>${feedTime(i.updated as string)}</updated>`,
      ...(i.added ? [`    <published>${feedTime(i.added)}</published>`] : []),
      `    <link rel="alternate" type="text/html" href="${xmlText(link(`incident/${i.id}/`))}"/>`,
      // A retraction links no source, as its page, retracted.json and the Data page don't: it may be a hoax's.
      ...(!retracted && first?.url ? [`    <link rel="related" href="${xmlText(first.url)}"/>`] : []),
      `    <category term="${xmlText(i.cause)}" label="${xmlText(CAUSE_LABELS[i.cause])}"/>`,
      `    <summary type="text">${xmlText(retracted ? `Retracted ${formatDate(i.updated as string)}: ${i.retraction_reason ?? ""}` : summaryOf(i, opts.labels))}</summary>`,
      "  </entry>",
    );
  }
  lines.push("</feed>", "");
  return lines.join("\n");
}
