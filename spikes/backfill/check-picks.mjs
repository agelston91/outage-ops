// Checks a month unit's picks and candidates files (the backfill agents' output) before they're
// turned into queue items.   node spikes/backfill/check-picks.mjs <unit YYYY-MM> [more units…] | --all
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { units, words } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const ref = (name) => JSON.parse(readFileSync(join(root, "data", "reference", `${name}.json`), "utf8"));
const agents = ref("agents");
const targets = ref("targets");
const regions = ref("regions");
const ANIMALS = new Set(Object.entries(agents).filter(([, a]) => a.cause === "animal").map(([k]) => k));
const byUnit = new Map(units().map((u) => [u.unit, u.weeks]));

const isDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const isDateOrTime = (s) =>
  typeof s === "string" && /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/.test(s);
const isUrl = (s) => typeof s === "string" && /^https?:\/\//.test(s) && URL.canParse(s);

function checkUnit(unit) {
  const errors = [];
  const warn = [];
  const weeks = byUnit.get(unit);
  if (!weeks) return { errors: [`unknown unit ${unit}`], warn };
  const picksPath = join(here, "work", "picks", `${unit}.json`);
  const candPath = join(here, "work", "candidates", `${unit}.json`);
  if (!existsSync(picksPath)) return { errors: [`missing ${picksPath}`], warn };
  let picks;
  try {
    picks = JSON.parse(readFileSync(picksPath, "utf8"));
  } catch (e) {
    return { errors: [`picks: not JSON (${e.message})`], warn };
  }
  if (picks.unit !== unit) errors.push(`picks.unit is ${picks.unit}, expected ${unit}`);
  const want = weeks.map((w) => w.week);
  const got = Object.keys(picks.weeks ?? {});
  for (const w of want) if (!got.includes(w)) errors.push(`week ${w} missing from picks.weeks`);
  for (const w of got) if (!want.includes(w)) errors.push(`week ${w} is not in unit ${unit}`);
  const urls = new Map();
  for (const { week, from, to } of weeks) {
    const entry = picks.weeks?.[week];
    if (!entry) continue;
    const p = entry.pick;
    const at = `${week}`;
    if (p === null || p === undefined) {
      if (!entry.why_empty) errors.push(`${at}: an empty week needs why_empty`);
      continue;
    }
    if (!isDate(p.date)) errors.push(`${at}: date "${p.date}" is not YYYY-MM-DD`);
    else if (p.date < from || p.date > to) errors.push(`${at}: date ${p.date} is outside the week (${from}..${to})`);
    if (!["text", "published"].includes(p.date_basis)) errors.push(`${at}: date_basis must be text or published`);
    if (!ANIMALS.has(p.agent)) errors.push(`${at}: agent "${p.agent}" is not an animal key of agents.json`);
    if (p.agent === "unidentified" && !p.animal_text) warn.push(`${at}: agent unidentified without animal_text`);
    if (typeof p.animal_text !== "string" || !p.animal_text.trim()) errors.push(`${at}: animal_text is required (the animal as the story names it)`);
    const pl = p.place ?? {};
    if (!/^[A-Z]{2}$/.test(pl.country ?? "")) errors.push(`${at}: place.country must be an ISO 3166-1 alpha-2 code`);
    for (const k of Object.keys(pl)) if (!["city", "region", "country"].includes(k)) errors.push(`${at}: place.${k} is not allowed`);
    for (const k of ["city", "region"]) if (k in pl && (typeof pl[k] !== "string" || !pl[k].trim())) errors.push(`${at}: place.${k} must be a non-empty string or left out`);
    if (pl.region && regions[pl.country] && !regions[pl.country].codes[pl.region.toUpperCase()]) {
      errors.push(`${at}: region "${pl.region}" should be one of ${Object.keys(regions[pl.country].codes).join(" ")} for ${pl.country}`);
    }
    if (p.geocode_city !== undefined && (typeof p.geocode_city !== "string" || !p.geocode_city.trim())) errors.push(`${at}: geocode_city must be a non-empty string or left out`);
    if (!(p.customers === null || (Number.isInteger(p.customers) && p.customers >= 0))) errors.push(`${at}: customers must be a whole number or null`);
    if (p.customers !== null && !["customers", "homes", "households", "properties", "meters", "accounts", "people", "residents", "businesses"].includes(p.customers_unit)) {
      errors.push(`${at}: customers_unit must say what was counted (customers, homes, households, properties, meters, accounts, people, residents, businesses)`);
    }
    if (p.customers_summed !== undefined && typeof p.customers_summed !== "boolean") errors.push(`${at}: customers_summed must be true, false or left out`);
    if (p.customers_summed && p.customers === null) errors.push(`${at}: customers_summed needs a number in customers`);
    if (!(p.duration_min === null || (typeof p.duration_min === "number" && p.duration_min >= 0))) errors.push(`${at}: duration_min must be a number of minutes or null`);
    if (!Array.isArray(p.targets)) errors.push(`${at}: targets must be an array (empty if none)`);
    else for (const t of p.targets) if (!targets[t]) errors.push(`${at}: target "${t}" is not in targets.json`);
    if (typeof p.fire !== "boolean") errors.push(`${at}: fire must be true or false`);
    if (p.deaths !== undefined && !(Number.isInteger(p.deaths) && p.deaths >= 0)) errors.push(`${at}: deaths must be a whole number or left out`);
    if (typeof p.cause_suspected !== "boolean") errors.push(`${at}: cause_suspected must be true or false`);
    if (!(typeof p.confidence === "number" && p.confidence >= 0 && p.confidence <= 1)) errors.push(`${at}: confidence must be 0..1`);
    if (!Array.isArray(p.evidence) || p.evidence.length < 1 || p.evidence.length > 3) errors.push(`${at}: evidence needs 1 to 3 quotes`);
    else
      p.evidence.forEach((q, i) => {
        if (typeof q !== "string" || !q.trim()) errors.push(`${at}: evidence[${i}] is empty`);
        else if (words(q) >= 15) errors.push(`${at}: evidence[${i}] has ${words(q)} words; keep each under 15`);
      });
    if (!Array.isArray(p.articles) || p.articles.length < 1) errors.push(`${at}: articles needs at least one article`);
    else {
      if (p.articles[0].read !== true) errors.push(`${at}: the first article must be one you read (read: true)`);
      p.articles.forEach((a, i) => {
        if (!isUrl(a.url)) errors.push(`${at}: articles[${i}].url is not an http(s) link`);
        if (typeof a.title !== "string" || !a.title.trim() || a.title.length > 300) errors.push(`${at}: articles[${i}].title must be the headline (1-300 chars)`);
        if (a.publisher !== undefined && (typeof a.publisher !== "string" || !a.publisher.trim())) errors.push(`${at}: articles[${i}].publisher must be text or left out`);
        if (a.published !== undefined && !isDateOrTime(a.published)) errors.push(`${at}: articles[${i}].published "${a.published}" must be YYYY-MM-DD or an ISO date-time with a zone`);
        if (typeof a.read !== "boolean") errors.push(`${at}: articles[${i}].read must be true or false`);
        const prev = urls.get(a.url);
        if (prev && prev !== week) errors.push(`${at}: ${a.url} is also used in ${prev}`);
        urls.set(a.url, week);
      });
    }
    if (typeof p.rank_note !== "string" || !p.rank_note.trim()) errors.push(`${at}: rank_note is required`);
    if (p.runners_up !== undefined && !Array.isArray(p.runners_up)) errors.push(`${at}: runners_up must be an array`);
    const allowed = new Set(["date", "date_basis", "agent", "animal_text", "place", "geocode_city", "customers", "customers_unit", "customers_summed", "duration_min", "targets", "fire", "deaths", "cause_suspected", "confidence", "evidence", "articles", "rank_note", "runners_up", "unreadable"]);
    for (const k of Object.keys(p)) if (!allowed.has(k)) errors.push(`${at}: field "${k}" is not part of the format`);
  }
  if (!existsSync(candPath)) errors.push(`missing ${candPath}`);
  else {
    try {
      const c = JSON.parse(readFileSync(candPath, "utf8"));
      if (c.unit !== unit) errors.push(`candidates.unit is ${c.unit}, expected ${unit}`);
      if (!Array.isArray(c.candidates)) errors.push("candidates.candidates must be an array");
      else if (c.candidates.length === 0) warn.push("no candidates listed");
    } catch (e) {
      errors.push(`candidates: not JSON (${e.message})`);
    }
  }
  const filled = want.filter((w) => picks.weeks?.[w]?.pick).length;
  return { errors, warn, filled, total: want.length };
}

let list = process.argv.slice(2);
if (list.includes("--all")) {
  const dir = join(here, "work", "picks");
  list = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort() : [];
}
if (list.length === 0) {
  console.error("usage: node spikes/backfill/check-picks.mjs <unit YYYY-MM> [more…] | --all");
  process.exit(1);
}
let bad = 0;
for (const unit of list) {
  const { errors, warn, filled, total } = checkUnit(unit);
  for (const w of warn) console.log(`${unit} warning: ${w}`);
  for (const e of errors) console.log(`${unit} ERROR: ${e}`);
  if (errors.length) bad++;
  console.log(`${unit}: ${errors.length ? `${errors.length} error(s)` : "OK"}${filled !== undefined ? `, ${filled}/${total} weeks filled` : ""}`);
}
process.exit(bad ? 1 : 0);
