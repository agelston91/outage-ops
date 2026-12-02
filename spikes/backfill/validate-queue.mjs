// Checks every file in data/queue/ against QueueItemSchema and the reference lists, because
// `npm run validate` doesn't read queue files yet.   node spikes/backfill/validate-queue.mjs
//
// Per file: the schema; file name = qid = "q-" + sha1(first canonical link)[0..10]; every canonical
// link recomputed from its url; via "lead"; an animal-caused power outage; the agent a key of
// agents.json whose cause is animal; targets known; the country in countries.json and in GeoNames;
// at most 3 evidence quotes, each under 15 words; a date in the backfill period; possible
// duplicates that exist; sorted keys, 2-space indent and a trailing newline. Across files: no
// article in two items, and at most one item per ISO week unless flagged runner_up.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { QueueItemSchema, loadReference } from "@oo/schema";
import { PERIOD_END, PERIOD_START, canonicalUrl, isoWeek, qidOf, stableJson, words } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const dataDir = join(root, "data");
const queueDir = join(dataDir, "queue");
const ref = loadReference(join(dataDir, "reference"));
const geonamesCountries = new Set(
  readFileSync(join(dataDir, "reference", "geonames", "countryInfo.txt"), "utf8")
    .split("\n")
    .filter((l) => l && !l.startsWith("#"))
    .map((l) => l.split("\t")[0]),
);

const incidentIds = new Set();
const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) walk(join(dir, e.name));
    else if (e.name.endsWith(".json")) incidentIds.add(e.name.slice(0, -5));
  }
};
walk(join(dataDir, "incidents"));

const errors = [];
const files = existsSync(queueDir) ? readdirSync(queueDir).filter((f) => f.endsWith(".json")).sort() : [];
const seenCanonical = new Map();
const byWeek = new Map();
for (const f of files) {
  const text = readFileSync(join(queueDir, f), "utf8");
  const err = (m) => errors.push(`${f}: ${m}`);
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    err(`not JSON (${e.message})`);
    continue;
  }
  const parsed = QueueItemSchema.safeParse(raw);
  if (!parsed.success) {
    for (const i of parsed.error.issues) err(`${i.path.join(".") || "(file)"}: ${i.message}`);
    continue;
  }
  const q = parsed.data;
  const x = q.extraction;
  if (text !== stableJson(raw)) err("not in the repo's format (sorted keys, 2-space indent, trailing newline)");
  if (f !== `${q.qid}.json`) err(`file name should be ${q.qid}.json`);
  if (q.qid !== qidOf(q.articles[0].canonical)) err(`qid should be ${qidOf(q.articles[0].canonical)}`);
  q.articles.forEach((a, i) => {
    if (a.canonical !== canonicalUrl(a.url)) err(`articles[${i}].canonical should be ${canonicalUrl(a.url)}`);
    if (a.via !== "lead") err(`articles[${i}].via should be lead`);
    const prev = seenCanonical.get(a.canonical);
    if (prev) err(`articles[${i}] is also in ${prev}`);
    else seenCanonical.set(a.canonical, f);
  });
  if (!x.is_power_outage) err("extraction.is_power_outage should be true");
  if (x.cause !== "animal") err(`extraction.cause is ${x.cause}, not animal`);
  if (!x.agent) err("extraction.agent is missing");
  else if (!ref.agents[x.agent]) err(`agent "${x.agent}" is not in agents.json`);
  else if (ref.agents[x.agent].cause !== "animal") err(`agent "${x.agent}" belongs to cause ${ref.agents[x.agent].cause}`);
  x.targets.forEach((t) => {
    if (!ref.targets[t]) err(`target "${t}" is not in targets.json`);
  });
  const country = x.place.country ?? "";
  if (!/^[A-Z]{2}$/.test(country)) err(`country "${country}" is not an ISO 3166-1 alpha-2 code`);
  else {
    if (!geonamesCountries.has(country)) err(`country "${country}" is not a GeoNames country`);
    if (!ref.countries[country]) err(`country "${country}" is not in countries.json`);
  }
  if (x.place.region && ref.regions[country] && !ref.regions[country].codes[x.place.region.toUpperCase()]) err(`region "${x.place.region}" is not a known code for ${country}`);
  if (x.evidence.length > 3) err("more than 3 evidence quotes");
  x.evidence.forEach((e, i) => {
    if (words(e) >= 15) err(`evidence[${i}] has ${words(e)} words (keep under 15)`);
  });
  if (!x.date) err("extraction.date is missing");
  else if (x.date < PERIOD_START || x.date > PERIOD_END) err(`date ${x.date} is outside ${PERIOD_START}..${PERIOD_END}`);
  if (x.customers === undefined) err("customers should be a number or null (checked)");
  if (x.duration_min === undefined) err("duration_min should be a number or null (checked)");
  if (q.geocode.confidence === "none" && q.geocode.geo) err("geocode confidence none with a geo");
  if (q.geocode.confidence !== "none" && !q.geocode.geo) err(`geocode confidence ${q.geocode.confidence} without a geo`);
  q.possible_duplicates.forEach((id) => {
    if (!incidentIds.has(id)) err(`possible duplicate ${id} is not an incident`);
  });
  if (x.date) {
    const w = isoWeek(x.date);
    const list = byWeek.get(w) ?? [];
    list.push({ f, runnerUp: q.flags.includes("runner_up") });
    byWeek.set(w, list);
  }
}
for (const [w, list] of byWeek) {
  const main = list.filter((l) => !l.runnerUp);
  if (main.length > 1) errors.push(`${w}: ${main.length} items (${main.map((l) => l.f).join(", ")}); only one per week unless flagged runner_up`);
}

if (errors.length) {
  for (const e of errors.slice(0, 200)) console.error(e);
  console.error(`${errors.length} problem(s) in ${files.length} queue file(s).`);
  process.exit(1);
}
console.log(`${files.length} queue file(s) valid; ${byWeek.size} ISO week(s) covered.`);
