// Turns the backfill agents' checked picks (spikes/backfill/work/picks/*.json, plus work/extras.json
// for runners-up added to reach a year's minimum) into review-queue files in data/queue/.
//
//   node spikes/backfill/build-queue.mjs --created <ISO date-time> [--dry-run]
//
// Each pick becomes one QueueItemSchema item: canonical links and qid as docs/PLAN.md T3.1 and T3.5
// define them, offline geocoding with the repo's gazetteer, published incidents within 50 km and
// 2 days as possible duplicates, and flags for the reviewer. Files are written with sorted keys,
// 2-space indent and a trailing newline. Queue files this script wrote before and no longer
// produces are removed (listed in work/built.json); nothing else in data/queue/ is touched.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { QueueItemSchema, loadReference } from "@oo/schema";
import { loadGazetteer } from "../../packages/pipeline/src/geo/gazetteer.ts";
import { geocode, loadOverrides } from "../../packages/pipeline/src/geo/geocode.ts";
import { canonicalUrl, isoWeek, km, qidOf, stableJson } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const dataDir = join(root, "data");
const queueDir = join(dataDir, "queue");
const work = join(here, "work");

const args = process.argv.slice(2);
const created = args[args.indexOf("--created") + 1];
const dryRun = args.includes("--dry-run");
if (!args.includes("--created") || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/.test(created ?? "")) {
  console.error("usage: node spikes/backfill/build-queue.mjs --created <YYYY-MM-DDTHH:MMZ> [--dry-run]");
  process.exit(1);
}

const ref = loadReference(join(dataDir, "reference"));
const gz = loadGazetteer(join(dataDir, "reference", "geonames"), ref.regions);
const overrides = loadOverrides(join(dataDir, "overrides", "geocode.csv"));

/** Published incidents with a point, for the duplicate check. */
function publishedIndex() {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".json")) {
        const i = JSON.parse(readFileSync(p, "utf8"));
        if (i.status === "published" && i.geo) out.push({ id: i.id, cause: i.cause, date: i.date, lat: i.geo.lat, lon: i.geo.lon });
      }
    }
  };
  walk(join(dataDir, "incidents"));
  return out;
}
const DAY = 86_400_000;
const daysApart = (a, b) => Math.abs(new Date(`${a}T00:00:00Z`) - new Date(`${b}T00:00:00Z`)) / DAY;

// Wording that names no particular animal ("animal contact", "wild animal", "wildlife activity"): no agent_unlisted flag.
const GENERIC_ANIMAL = /\b(animals?|wildlife|critters?|creatures?)\b/i;
const PEOPLE = new Set(["people", "residents"]);

function picksFromFiles() {
  const out = [];
  const dir = join(work, "picks");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    const unit = JSON.parse(readFileSync(join(dir, f), "utf8"));
    for (const [week, entry] of Object.entries(unit.weeks)) if (entry.pick) out.push({ week, unit: unit.unit, pick: entry.pick, extra: false });
  }
  const extrasPath = join(work, "extras.json");
  if (existsSync(extrasPath)) {
    for (const e of JSON.parse(readFileSync(extrasPath, "utf8")).extras ?? []) out.push({ week: isoWeek(e.pick.date), unit: e.unit, pick: e.pick, extra: true, reason: e.reason });
  }
  return out;
}

function toItem({ pick: p, extra }, index) {
  const seen = new Set();
  const articles = [];
  for (const a of p.articles) {
    const canonical = canonicalUrl(a.url);
    if (seen.has(canonical)) continue;
    seen.add(canonical);
    articles.push({
      url: a.url.trim(),
      canonical,
      title: a.title.replace(/\s+/g, " ").trim(),
      ...(a.publisher?.trim() ? { publisher: a.publisher.trim() } : {}),
      ...(a.published ? { published: a.published } : {}),
      via: "lead",
    });
  }
  const place = {
    ...(p.place.city ? { city: p.place.city.trim() } : {}),
    ...(p.place.region ? { region: p.place.region.trim() } : {}),
    country: p.place.country.trim().toUpperCase(),
  };
  const query = { ...(p.geocode_city || place.city ? { city: (p.geocode_city ?? place.city).trim() } : {}), ...(place.region ? { region: place.region } : {}), country: place.country };
  const g = geocode(query, gz, overrides);

  const flags = new Set();
  if (p.cause_suspected) flags.add("cause_suspected");
  if (g.confidence === "medium") flags.add("geocode_ambiguous");
  if (g.confidence === "low") flags.add("geocode_low");
  if (g.confidence === "none") flags.add("geocode_none");
  if (p.geocode_city) flags.add("geocode_from_named_town");
  if (p.agent === "unidentified" && p.animal_text && !GENERIC_ANIMAL.test(p.animal_text.trim())) flags.add(`agent_unlisted:${p.animal_text.trim().toLowerCase()}`);
  if (p.customers !== null && PEOPLE.has(p.customers_unit)) flags.add("customers_are_people");
  if (p.customers_summed) flags.add("customers_summed");
  if (p.confidence < 0.6) flags.add("low_confidence");
  if (extra) flags.add("runner_up");

  const possible = g.geo
    ? index
        .filter((i) => i.cause === "animal" && daysApart(i.date, p.date) <= 2 && km(i.lat, i.lon, g.geo.lat, g.geo.lon) <= 50)
        .map((i) => i.id)
        .sort()
    : [];

  const item = {
    qid: qidOf(articles[0].canonical),
    created,
    articles,
    extraction: {
      is_power_outage: true,
      cause: "animal",
      agent: p.agent,
      date: p.date,
      date_basis: p.date_basis,
      place,
      customers: p.customers,
      duration_min: p.duration_min,
      targets: [...p.targets],
      fire: p.fire,
      ...(p.deaths !== undefined ? { deaths: p.deaths } : {}),
      confidence: p.confidence,
      evidence: p.evidence.map((q) => q.replace(/\s+/g, " ").trim()),
    },
    geocode: { confidence: g.confidence, ...(g.geo ? { geo: g.geo } : {}), candidates: g.candidates },
    possible_duplicates: possible,
    flags: [...flags].sort(),
  };
  return { item, reason: g.reason };
}

const index = publishedIndex();
const picks = picksFromFiles();
const items = [];
const problems = [];
for (const entry of picks) {
  const { item, reason } = toItem(entry, index);
  const parsed = QueueItemSchema.safeParse(item);
  if (!parsed.success) {
    problems.push(`${entry.week} ${item.qid}: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    continue;
  }
  items.push({ week: entry.week, item, reason });
}

// The same story in two items, or two items for what looks like one outage.
const byCanonical = new Map();
for (const { week, item } of items) {
  for (const a of item.articles) {
    if (byCanonical.has(a.canonical)) problems.push(`${a.canonical} is in ${byCanonical.get(a.canonical)} and ${item.qid} (${week})`);
    else byCanonical.set(a.canonical, item.qid);
  }
}
for (let i = 0; i < items.length; i++) {
  for (let j = i + 1; j < items.length; j++) {
    const a = items[i].item;
    const b = items[j].item;
    if (a.geocode.geo && b.geocode.geo && daysApart(a.extraction.date, b.extraction.date) <= 2 && km(a.geocode.geo.lat, a.geocode.geo.lon, b.geocode.geo.lat, b.geocode.geo.lon) <= 50) {
      console.log(`note: ${a.qid} (${a.extraction.date}) and ${b.qid} (${b.extraction.date}) are within 50 km and 2 days`);
    }
  }
}

if (problems.length) {
  for (const p of problems) console.error(`PROBLEM: ${p}`);
  console.error(`${problems.length} problem(s); nothing written.`);
  process.exit(1);
}

const builtPath = join(work, "built.json");
const before = existsSync(builtPath) ? JSON.parse(readFileSync(builtPath, "utf8")) : [];
const now = items.map((x) => x.item.qid).sort();
if (new Set(now).size !== now.length) {
  console.error("two items share a qid; nothing written.");
  process.exit(1);
}
const stale = before.filter((q) => !now.includes(q));
if (!dryRun) {
  mkdirSync(queueDir, { recursive: true });
  for (const q of stale) rmSync(join(queueDir, `${q}.json`), { force: true });
  for (const { item } of items) writeFileSync(join(queueDir, `${item.qid}.json`), stableJson(item));
  writeFileSync(builtPath, `${JSON.stringify(now, null, 1)}\n`);
}
const flagged = items.filter((x) => x.item.flags.length).length;
console.log(`${items.length} queue item(s) ${dryRun ? "would be " : ""}written (${flagged} flagged), ${stale.length} stale removed.`);
const counts = {};
for (const { item } of items) for (const f of item.flags) counts[f.split(":")[0]] = (counts[f.split(":")[0]] ?? 0) + 1;
console.log(`flags: ${JSON.stringify(counts)}`);
