// T5.4: DOE's reports on the map, as one square badge per state or territory with its code and the number of its
// placed outages that pass the date, place and cause filters. app.ts imports this module the first time a reader
// turns the layer on. The badges never count in our totals, and every DOE string reaches the popup escaped.
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import type { OfficialData, Oe417Props } from "@oo/pipeline/build/official";
import { formatCount } from "../lib/format.ts";
import { href } from "../lib/url.ts";
import { escapeHtml } from "./escape.ts";
import type { FilterState } from "./filters.ts";
import { INCIDENT_LAYERS, LAYERS, OFFICIAL_LAYER_IDS, OFFICIAL_SOURCE } from "./layers.ts";

/** The places DOE's reports cover: a country filter set to anything else shows no badges. */
export const DOE_COUNTRIES = ["US", "PR", "GU", "VI", "AS", "MP"] as const;
export const OFFICIAL_NOTE = "US only. Placed at the state, not where the outage was.";

export type BadgeProps = { code: string; count: number; label: string };
export type BadgeCollection = { type: "FeatureCollection"; features: { type: "Feature"; geometry: { type: "Point"; coordinates: [number, number] }; properties: BadgeProps }[] };

/** The states a filter keeps: a US region, a territory chosen as the country, or every one. */
function statesKept(s: FilterState): ((code: string) => boolean) | undefined {
  if (!s.country) return () => true;
  if (!(DOE_COUNTRIES as readonly string[]).includes(s.country)) return undefined;
  if (s.country !== "US") return (code) => code === s.country;
  return s.region ? (code) => code === s.region : (code) => !(DOE_COUNTRIES as readonly string[]).includes(code) || code === "US";
}

/** Whether a placed outage passes the date and cause filters (the cause is the event type's; other filters don't apply). */
function passes(e: Oe417Props, s: FilterState): boolean {
  if (!e.outage || !e.began || e.states.length === 0) return false;
  if (s.from && e.began < s.from) return false;
  if (s.to && e.began > s.to) return false;
  return s.causes.length === 0 || s.causes.includes(e.cause);
}

/** The events a state's badge counts, newest first. */
export function officialEventsFor(data: OfficialData, s: FilterState, code: string): Oe417Props[] {
  const kept = statesKept(s);
  if (!kept || !kept(code)) return [];
  return data.events.filter((e) => passes(e, s) && e.states.includes(code)).sort((a, b) => (b.began ?? "").localeCompare(a.began ?? "") || a.id.localeCompare(b.id));
}

/**
 * One point per state or territory at its anchor, with `code` and `count`: a two-state event counts in both. A
 * country filter outside DOE's states and territories gives no badges and a note saying why.
 */
export function officialBadges(data: OfficialData, s: FilterState): { badges: BadgeCollection; note?: string } {
  const empty: BadgeCollection = { type: "FeatureCollection", features: [] };
  const kept = statesKept(s);
  if (!kept) return { badges: empty, note: "DOE's reports cover only the United States and its territories, so this country has no badges." };
  const counts = new Map<string, number>();
  for (const e of data.events) {
    if (!passes(e, s)) continue;
    for (const code of e.states) if (kept(code)) counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  // DOE's event types never name an animal: an outage an animal caused is in DOE's equipment types.
  const animalsOnly = counts.size === 0 && s.causes.length > 0 && s.causes.every((c) => c === "animal" || c === "vehicle" || c === "planned" || c === "other");
  const features = [...counts]
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([code, count]) => {
      const a = data.anchors[code];
      return a ? [{ type: "Feature" as const, geometry: { type: "Point" as const, coordinates: [a.lon, a.lat] as [number, number] }, properties: { code, count, label: `${code} ${formatCount(count)}` } }] : [];
    });
  return {
    badges: { type: "FeatureCollection", features },
    ...(animalsOnly ? { note: "DOE's reports name no animals or vehicles: an outage one caused is among DOE's equipment types. Choose Equipment, or no cause, to see them." } : {}),
  };
}

const MAX_LISTED = 8;
const doeCount = (n: number | null, text?: string) => (n === null ? (text ?? "Unknown") : `${formatCount(n)}${text ? ` (DOE: ${text})` : ""}`);

/** The popup of a state's badge: its events (date, type, DOE's customers), each linked to its row, and the linked incidents. */
export function officialPopupHtml(code: string, events: Oe417Props[], base?: string): string {
  const e = escapeHtml;
  const items = events.slice(0, MAX_LISTED).map((ev) => {
    const row = href(`official/${ev.year}/#${ev.id}`, base);
    const linked = ev.incidents.map((id) => `<a href="${e(href(`incident/${id}/`, base))}">${e(id)}</a>`).join(", ");
    return `<li><a href="${e(row)}">${e(ev.began ?? "")} · ${e(ev.event_type)}</a> · ${e(ev.area)} · customers ${e(doeCount(ev.customers, ev.customers_text))}${linked ? ` · our ${ev.incidents.length === 1 ? "incident" : "incidents"}: ${linked}` : ""}</li>`;
  });
  const more = events.length > MAX_LISTED ? `<p>And ${formatCount(events.length - MAX_LISTED)} more on <a href="${e(href("official/", base))}">the DOE reports pages</a>.</p>` : "";
  return `<div class="oo-popup oo-doe"><h3>${e(code)}: ${formatCount(events.length)} DOE ${events.length === 1 ? "report" : "reports"}</h3><ul>${items.join("")}</ul>${more}<p class="oo-doe-credit">U.S. Department of Energy, Form DOE-417. ${e(OFFICIAL_NOTE)} Customers are DOE's figure, everyone affected during the event.</p></div>`;
}

/** A square with a dark edge, stretched behind each badge's text. */
function squareImage(): { width: number; height: number; data: Uint8Array } {
  const size = 16;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const edge = x < 2 || y < 2 || x >= size - 2 || y >= size - 2;
      data.set(edge ? [31, 41, 55, 255] : [255, 255, 255, 240], (y * size + x) * 4);
    }
  }
  return { width: size, height: size, data };
}
const BADGE_IMAGE = "oe417-square";

/**
 * Adds the badges once, below the news dots (and so above the grid, whose layers go below them). `onClick` gets a
 * badge's code and where it is.
 */
export function addOfficialLayer(map: MapLibreMap, badges: BadgeCollection, opts: { font?: string[]; onClick?: (code: string, lngLat: [number, number]) => void } = {}): void {
  if (map.getSource(OFFICIAL_SOURCE)) {
    setOfficialBadges(map, badges);
    return;
  }
  map.addSource(OFFICIAL_SOURCE, { type: "geojson", data: badges, attribution: "DOE reports: U.S. Department of Energy" });
  if (!map.hasImage(BADGE_IMAGE)) map.addImage(BADGE_IMAGE, squareImage(), { stretchX: [[3, 13]], stretchY: [[3, 13]], content: [3, 3, 13, 13] });
  const before = map.getLayer(LAYERS.clusters) ? LAYERS.clusters : undefined;
  map.addLayer(
    {
      id: OFFICIAL_LAYER_IDS.badges,
      type: "symbol",
      source: OFFICIAL_SOURCE,
      layout: {
        "text-field": ["get", "label"],
        "text-font": opts.font ?? ["Noto Sans Bold"],
        "text-size": 12,
        "icon-image": BADGE_IMAGE,
        "icon-text-fit": "both",
        "icon-text-fit-padding": [3, 5, 3, 5],
        "icon-allow-overlap": true,
        "text-allow-overlap": true,
      },
      paint: { "text-color": "#1f2937" },
    },
    before,
  );
  map.on("click", OFFICIAL_LAYER_IDS.badges, (e) => {
    // A news dot or cluster drawn over the badge is what the reader clicked: its own popup or zoom opens.
    const news = [LAYERS.clusters, ...INCIDENT_LAYERS].filter((id) => map.getLayer(id));
    if (news.length > 0 && map.queryRenderedFeatures(e.point, { layers: news }).length > 0) return;
    const f = e.features?.[0];
    const code = f?.properties?.code;
    if (typeof code === "string") opts.onClick?.(code, [e.lngLat.lng, e.lngLat.lat]);
  });
  map.on("mouseenter", OFFICIAL_LAYER_IDS.badges, () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", OFFICIAL_LAYER_IDS.badges, () => (map.getCanvas().style.cursor = ""));
}

export function setOfficialBadges(map: MapLibreMap, badges: BadgeCollection): void {
  (map.getSource(OFFICIAL_SOURCE) as GeoJSONSource | undefined)?.setData(badges);
}

export function setOfficialVisible(map: MapLibreMap, on: boolean): void {
  if (map.getLayer(OFFICIAL_LAYER_IDS.badges)) map.setLayoutProperty(OFFICIAL_LAYER_IDS.badges, "visibility", on ? "visible" : "none");
}
