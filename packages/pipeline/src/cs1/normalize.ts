import { cs1Id } from "@oo/schema";
import type { IncidentDraft, Reference, Source } from "@oo/schema";
import type { Cs1Row } from "./parse.ts";

export type Issue = { row: number; field: string; message: string };
/** A country and region to try when geocoding. */
export type PlaceReading = { country: string; region?: string };

type Tables = {
  agents: Map<string, { agent: string; isSpecies: boolean }>;
  targets: Map<string, string>;
  targetWords: number;
  countries: Map<string, PlaceReading>;
};
const cache = new WeakMap<Reference, Tables>();
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

function tables(ref: Reference): Tables {
  const hit = cache.get(ref);
  if (hit) return hit;
  const agents = new Map<string, { agent: string; isSpecies: boolean }>();
  for (const [key, def] of Object.entries(ref.agents)) {
    agents.set(key.replaceAll("_", " "), { agent: key, isSpecies: false });
    for (const alias of def.aliases) agents.set(alias, { agent: key, isSpecies: false });
    for (const alias of def.species_aliases ?? []) agents.set(alias, { agent: key, isSpecies: true });
  }
  const targets = new Map<string, string>();
  for (const [key, def] of Object.entries(ref.targets)) for (const alias of def.aliases) targets.set(alias, key);
  const targetWords = Math.max(...[...targets.keys()].map((a) => a.split(" ").length));
  const countries = new Map<string, PlaceReading>();
  for (const [code, def] of Object.entries(ref.countries)) {
    countries.set(norm(def.name), { country: code });
    for (const alias of def.aliases) countries.set(alias, { country: code });
    for (const [name, region] of Object.entries(def.region_names ?? {})) countries.set(name, { country: code, region });
  }
  const built = { agents, targets, targetWords, countries };
  cache.set(ref, built);
  return built;
}

/** '' → undefined (not checked); '-' or '--' → null (looked for, not reported); '1,400' → 1400. */
export function parseCount(raw: string): number | null | undefined {
  const value = raw.trim();
  if (value === "") return undefined;
  if (/^-+$/.test(value)) return null;
  if (/^\d+$/.test(value) || /^\d{1,3}(,\d{3})+$/.test(value)) return Number(value.replaceAll(",", ""));
  throw new Error(`Can't read a count from "${raw}"`);
}

export function mapWaybackCode(raw: string): "Y" | "B" | "E" | "N" {
  const code = raw.trim().toUpperCase();
  return code === "Y" || code === "B" || code === "E" || code === "N" ? code : "N";
}

export function normalizeAgent(raw: string, ref: Reference): { agent: string; species?: string; note?: string } {
  const { agents } = tables(ref);
  const [first, ...rest] = raw.split(",").map((p) => p.trim()).filter(Boolean);
  const hit = first === undefined ? undefined : agents.get(norm(first));
  if (!first || !hit) throw new Error(`Unknown agent "${raw}": add it to data/reference/agents.json`);
  const result: { agent: string; species?: string; note?: string } = { agent: hit.agent };
  if (hit.isSpecies) result.species = first;
  if (rest.length > 0) result.note = `also: ${rest.map((p) => agents.get(norm(p))?.agent ?? norm(p)).join(", ")}`;
  return result;
}

function regionCode(country: string, upper: string, ref: Reference): string | undefined {
  const table = ref.regions[country];
  if (!table) return undefined;
  if (table.codes[upper] !== undefined) return upper;
  const alias = table.aliases?.[upper];
  return alias !== undefined && table.codes[alias] !== undefined ? alias : undefined;
}

/** Other countries and regions a misfiled row might mean, in the order to try them. */
export function regionAlternatives(country: string, region: string | undefined, ref: Reference): PlaceReading[] {
  if (!region) return [];
  const upper = region.toUpperCase();
  const suspect = ref.regions[country]?.suspect?.[upper];
  if (suspect) return suspect.map(([c, r]) => ({ country: c, region: r }));
  if (country === "US" && ref.regions.CA?.codes[upper] !== undefined) return [{ country: "CA", region: upper }];
  return [];
}

export function normalizeCountry(
  country: string,
  region: string,
  ref: Reference,
): { country: string; region?: string; issues: string[] } {
  const r = region.trim();
  const upper = r.toUpperCase();
  if (country.trim().toUpperCase() === "OCE") {
    const code = regionCode("AU", upper, ref);
    if (code) return { country: "AU", region: code, issues: [] };
    return {
      country: "AU",
      ...(r ? { region: r } : {}),
      issues: [`"OCE" (Oceania) is not a country; assumed Australia, but "${r}" is not an Australian state`],
    };
  }
  const hit = tables(ref).countries.get(norm(country));
  if (!hit) throw new Error(`Unknown country "${country}": add it to data/reference/countries.json`);
  if (hit.region) return { country: hit.country, region: hit.region, issues: [] };
  if (!r) return { country: hit.country, issues: [] };
  const table = ref.regions[hit.country];
  if (!table) return { country: hit.country, region: r, issues: [] };
  const territory = table.territories?.[upper];
  if (territory) return { country: territory, issues: [] };
  const code = regionCode(hit.country, upper, ref);
  if (code) return { country: hit.country, region: code, issues: [] };
  const readings = regionAlternatives(hit.country, r, ref);
  if (readings.length > 0) {
    const list = readings.map((p) => `${p.country}/${p.region}`).join(" or ");
    return { country: hit.country, region: r, issues: [`"${r}" is not a region of ${hit.country}; could be ${list}`] };
  }
  // British counties and towns in the region column are normal; elsewhere an unknown code is a problem.
  if (hit.country === "GB") return { country: "GB", region: r, issues: [] };
  return { country: hit.country, region: r, issues: [`"${r}" is not a known region of ${hit.country}`] };
}

export function normalizeTargets(raw: string, ref: Reference): { targets: string[]; leftovers: string[] } {
  const { targets: aliases, targetWords } = tables(ref);
  const targets: string[] = [];
  const leftovers: string[] = [];
  if (/^-*$/.test(raw.trim())) return { targets, leftovers };
  for (const part of raw.split(/[,;]/)) {
    const words = norm(part).replace(/^\d+ /, "").split(" ").filter(Boolean);
    if (words.length === 0) continue;
    // Longest alias first, left to right: "courthouse library city hall" → courthouse, library, government.
    const found: string[] = [];
    let i = 0;
    while (i < words.length) {
      let j = Math.min(words.length, i + targetWords);
      while (j > i && !aliases.has(words.slice(i, j).join(" "))) j--;
      if (j === i) break;
      found.push(aliases.get(words.slice(i, j).join(" ")) as string);
      i = j;
    }
    if (i === words.length) {
      for (const key of found) if (!targets.includes(key)) targets.push(key);
    } else leftovers.push(part.trim());
  }
  return { targets, leftovers };
}

const FIRE = /\bfires?\b/i;
const DEATH_WORD = /\b(dead|deaths?|killed)\b/i;
const DEATH_COUNT = /(\d+)\s+(?:[a-z-]+\s+)?(?:dead|deaths?|killed)\b/i;

export function parseNotes(notes: string, infrastructure: string): { fire: boolean; deaths?: number; notes?: string } {
  const text = notes.trim();
  const out: { fire: boolean; deaths?: number; notes?: string } = { fire: FIRE.test(text) || FIRE.test(infrastructure) };
  const count = DEATH_COUNT.exec(text);
  if (count) out.deaths = Number(count[1]);
  else if (DEATH_WORD.test(text)) out.deaths = 1;
  if (text) out.notes = text;
  return out;
}

function readLink(raw: string): { url?: string; title?: string; issue?: string } {
  if (!raw) return { issue: "no link in the archive" };
  let value = raw.trim();
  let issue: string | undefined;
  if (/^https?:\/[^/]/i.test(value)) {
    value = value.replace(/^(https?:)\//i, "$1//");
    issue = `repaired a malformed link "${raw}"`;
  }
  try {
    const url = new URL(value);
    if (url.protocol === "http:" || url.protocol === "https:") return issue ? { url: value, issue } : { url: value };
  } catch {
    // not a link; handled below
  }
  return { ...(/\s/.test(value) ? { title: value } : {}), issue: `the archive's link is not a link: "${raw}"` };
}

const publisher = (url: string) => new URL(url).hostname.replace(/^www\./, "");
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function cs1RowToDraft(
  row: Cs1Row,
  ref: Reference,
): { draft: IncidentDraft; issues: Issue[]; alternatives: PlaceReading[] } {
  const issues: Issue[] = [];
  const issue = (field: string, message: string) => issues.push({ row: row.row, field, message });

  const agent = normalizeAgent(row.agent, ref);
  const species =
    row.species && row.species.toLowerCase() !== "unspecified" ? capitalize(row.species) : agent.species;

  const where = normalizeCountry(row.country, row.region, ref);
  for (const message of where.issues) issue("region", message);
  const city = row.city.replace(/\s+/g, " ");
  if (!city) issue("city", "no city in the archive");
  const place = { ...(city ? { city } : {}), ...(where.region ? { region: where.region } : {}), country: where.country };

  const customers = parseCount(row.affected);
  const duration = parseCount(row.duration);
  const { targets, leftovers } = normalizeTargets(row.infrastructure, ref);
  const parsed = parseNotes(row.notes, row.infrastructure);
  const said = (parsed.notes ?? "").toLowerCase();
  const noteParts = [
    parsed.notes,
    ...leftovers.filter((l) => !said.includes(l.toLowerCase())),
    agent.note,
  ].filter((p): p is string => Boolean(p));

  const status = mapWaybackCode(row.wb);
  const main = readLink(row.url);
  if (main.issue) issue("url", main.issue);
  const sources: Source[] = [
    main.url
      ? { url: main.url, publisher: publisher(main.url), archive: { status } }
      : { title: main.title ?? row.title, archive: { status } },
  ];
  if (row.altUrl) {
    const alt = readLink(row.altUrl);
    if (alt.url && alt.url !== main.url) sources.push({ url: alt.url, publisher: publisher(alt.url) });
    else if (!alt.url) issue("altUrl", alt.issue ?? "unreadable alternative link");
  }

  const draft: IncidentDraft = {
    id: cs1Id(row.row),
    status: "published",
    date: row.date,
    date_precision: "day",
    title: row.title,
    cause: "animal",
    agent: agent.agent,
    ...(species ? { species } : {}),
    place,
    ...(customers !== undefined ? { customers } : {}),
    ...(duration !== undefined ? { duration_min: duration } : {}),
    ...(targets.length > 0 ? { targets } : {}),
    ...(parsed.fire ? { fire: true } : {}),
    ...(parsed.deaths ? { deaths: parsed.deaths } : {}),
    ...(row.holiday ? { holiday: true } : {}),
    ...(noteParts.length > 0 ? { notes: noteParts.join("; ") } : {}),
    sources,
    origin: "cs1",
    cs1_row: row.row,
  };
  return { draft, issues, alternatives: regionAlternatives(where.country, where.region, ref) };
}
