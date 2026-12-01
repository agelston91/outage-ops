// The popup for one map point. Every piece of text goes through escapeHtml.
import type { IncidentProps } from "@oo/pipeline/build/types";
import { CAUSE_LABELS } from "../lib/causes.ts";
import { formatCount, formatDate } from "../lib/format.ts";
import { href } from "../lib/url.ts";
import { escapeHtml } from "./escape.ts";

/** Labels from data/reference, keyed like the data: agents.squirrel = "Squirrel". */
export type Labels = { agents: Record<string, string>; targets: Record<string, string> };
export type PopupContext = { labels?: Partial<Labels>; base?: string };

/** "mountain_lion" → "Mountain lion", for a key without a label. */
const fromKey = (key: string) => {
  const words = key.replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** Minutes in words: 90 → "1 hour 30 minutes", 3000 → "2 days 2 hours". */
export function formatDuration(minutes: number): string {
  if (minutes < 1) return "under a minute";
  const total = Math.round(minutes);
  const days = Math.floor(total / 1440);
  const hours = Math.floor((total % 1440) / 60);
  const mins = total % 60;
  if (days > 0) return [plural(days, "day"), hours > 0 ? plural(hours, "hour") : ""].filter(Boolean).join(" ");
  if (hours > 0) return [plural(hours, "hour"), mins > 0 ? plural(mins, "minute") : ""].filter(Boolean).join(" ");
  return plural(mins, "minute");
}

const APPROXIMATE: Partial<Record<IncidentProps["precision"], string>> = {
  region: "Approximate location: placed in the region, not the town.",
  country: "Approximate location: placed in the country, not the town.",
};

/**
 * The popup for outages that share one spot (a cluster that can't split any further): newest first, each
 * linked to its page.
 */
export function clusterListHtml(items: IncidentProps[], ctx: PopupContext & { shown?: number } = {}): string {
  const e = escapeHtml;
  const shown = [...items].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).slice(0, ctx.shown ?? 10);
  const rows = shown
    .map(
      (p) =>
        `<li><a href="${e(href(`incident/${p.id}/`, ctx.base))}">${e(p.title)}</a><br>` +
        `<time datetime="${e(p.date)}">${e(formatDate(p.date))}</time>, ${e(p.place)}</li>`,
    )
    .join("");
  const more = items.length - shown.length;
  return [
    `<article class="oo-popup">`,
    // Places that share a point don't always share a name (a suburb placed at its city), so name none.
    `<h2 class="oo-popup-title">${e(formatCount(items.length))} outages placed here</h2>`,
    `<ul class="oo-popup-list">${rows}</ul>`,
    more > 0 ? `<p class="oo-popup-more">And ${e(formatCount(more))} more in the list below the map.</p>` : "",
    `</article>`,
  ].join("");
}

export function popupHtml(p: IncidentProps, ctx: PopupContext = {}): string {
  const agents = ctx.labels?.agents ?? {};
  const targets = ctx.labels?.targets ?? {};
  const facts: [term: string, value: string][] = [];
  const cause = CAUSE_LABELS[p.cause];
  facts.push(["Cause", p.agent ? `${cause}: ${agents[p.agent] ?? fromKey(p.agent)}` : cause]);
  // Absent means nobody checked, so there is no line; null means it was looked for and not reported.
  if (p.customers !== undefined) facts.push(["Customers", p.customers === null ? "Not reported" : formatCount(p.customers)]);
  if (p.duration_min !== undefined) {
    facts.push(["Duration", p.duration_min === null ? "Not reported" : formatDuration(p.duration_min)]);
  }
  if (p.targets.length > 0) facts.push(["Facilities", p.targets.map((t) => targets[t] ?? fromKey(t)).join(", ")]);
  if (p.fire) facts.push(["Fire", "Yes"]);
  const approximate = APPROXIMATE[p.precision];
  const e = escapeHtml;
  return [
    `<article class="oo-popup">`,
    `<h2 class="oo-popup-title">${e(p.title)}</h2>`,
    `<p class="oo-popup-when"><time datetime="${e(p.date)}">${e(formatDate(p.date))}</time><br>${e(p.place)}</p>`,
    `<dl class="oo-popup-facts">${facts.map(([term, value]) => `<dt>${e(term)}</dt><dd>${e(value)}</dd>`).join("")}</dl>`,
    approximate ? `<p class="oo-popup-approximate">${e(approximate)}</p>` : "",
    `<p class="oo-popup-more"><a href="${e(href(`incident/${p.id}/`, ctx.base))}">Details and sources</a></p>`,
    `</article>`,
  ].join("");
}
