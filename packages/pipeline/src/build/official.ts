// T5.4: the DOE-417 events as the site reads them: /data/official/oe417.json (OfficialData) and oe417.csv, with each
// event's linked incidents from the review log (after merged_into; retracted ones left out). Run by buildSiteData
// when data/official/oe417/ exists. The events never count in our totals.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Oe417YearFileSchema, loadUsAnchors } from "@oo/schema";
import type { Anchor, Incident, Oe417Event, Oe417YearFile } from "@oo/schema";
import { linkedPairs } from "../official/decisions.ts";
import { csvField, countField } from "./csv.ts";

/** An event as the site needs it, with the published incidents linked to it. */
export type Oe417Props = Oe417Event & { incidents: string[] };
/** `retrieved`: the newest download date of the files read, for the credit. */
export type OfficialData = { years: number[]; anchors: Record<string, Anchor>; events: Oe417Props[]; retrieved?: string };

export const OFFICIAL_FILE = "official/oe417.json";
export const OFFICIAL_CSV = "official/oe417.csv";

/** Every event in data/official/oe417/<YYYY>.json, oldest year first, each file's order kept. */
export function readOe417(dataDir: string): Oe417Event[] {
  return readOe417Files(dataDir).flatMap((f) => f.events);
}
export function readOe417Files(dataDir: string): Oe417YearFile[] {
  const dir = join(dataDir, "official/oe417");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => /^\d{4}\.json$/.test(n))
    .sort()
    .map((n) => Oe417YearFileSchema.parse(JSON.parse(readFileSync(join(dir, n), "utf8"))));
}

/** The published incident an id stands for now: itself, or the one it was merged into (down the chain); else none. */
export function keptId(id: string, byId: Map<string, Incident>): string | undefined {
  const seen = new Set<string>();
  for (let cur = byId.get(id); cur; cur = cur.merged_into ? byId.get(cur.merged_into) : undefined) {
    if (seen.has(cur.id)) return undefined;
    seen.add(cur.id);
    if (cur.status === "published") return cur.id;
    if (cur.status !== "merged") return undefined;
  }
  return undefined;
}

export const OE417_CSV_COLUMNS = ["id", "year", "began", "began_time", "restored", "restored_time", "area", "states", "nerc", "alert", "event_type", "cause", "outage", "demand_mw", "customers", "incidents"] as const;

/** Every row, with our states, cause and outage, and the linked incidents joined with ";". A null is DOE's Unknown. */
export function oe417Csv(events: Oe417Props[]): string {
  const unknown = (v: number | null) => (v === null ? "Unknown" : countField(v));
  const lines = events.map((e) =>
    [
      e.id,
      String(e.year),
      e.began ?? "",
      e.began_time ?? "",
      e.restored ?? "",
      e.restored_time ?? "",
      csvField(e.area),
      e.states.join(";"),
      csvField(e.nerc ?? ""),
      csvField(e.alert ?? ""),
      csvField(e.event_type),
      e.cause,
      String(e.outage),
      unknown(e.demand_mw),
      unknown(e.customers),
      e.incidents.join(";"),
    ].join(","),
  );
  return `${[OE417_CSV_COLUMNS.join(","), ...lines].join("\n")}\n`;
}

/**
 * Writes oe417.json and oe417.csv under outDir/official/. A link whose event the import no longer produces, or whose
 * incident is gone or retracted, is left out; the first with a warning.
 */
export function buildOfficialData(opts: { dataDir: string; referenceDir: string; outDir: string; incidents: Incident[] }): { events: number; linked: number; warnings: string[] } {
  const files = readOe417Files(opts.dataDir);
  const events = files.flatMap((f) => f.events);
  const retrieved = files.map((f) => f.source.retrieved ?? "").sort().at(-1) || undefined;
  const anchors = loadUsAnchors(opts.referenceDir);
  const byId = new Map(opts.incidents.map((i) => [i.id, i]));
  const ids = new Set(events.map((e) => e.id));
  const links = new Map<string, Set<string>>();
  const warnings: string[] = [];
  for (const p of linkedPairs(opts.dataDir)) {
    if (!ids.has(p.event)) {
      warnings.push(`the link ${p.event} → ${p.id} names an event the import no longer produces: left out, and ${p.id} is proposed again`);
      continue;
    }
    const kept = keptId(p.id, byId);
    if (!kept) continue;
    links.set(p.event, (links.get(p.event) ?? new Set()).add(kept));
  }
  const props: Oe417Props[] = events.map((e) => ({ ...e, incidents: [...(links.get(e.id) ?? [])].sort() }));
  const data: OfficialData = { years: files.map((f) => f.year), anchors, events: props, ...(retrieved ? { retrieved } : {}) };
  mkdirSync(join(opts.outDir, "official"), { recursive: true });
  writeFileSync(join(opts.outDir, OFFICIAL_FILE), JSON.stringify(data));
  writeFileSync(join(opts.outDir, OFFICIAL_CSV), oe417Csv(props));
  return { events: events.length, linked: props.reduce((n, e) => n + e.incidents.length, 0), warnings };
}
