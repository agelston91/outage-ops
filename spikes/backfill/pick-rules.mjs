// The field rules for one pick, shared by check-picks.mjs (weekly picks) and check-extras.mjs (runners-up).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { words } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const ref = (name) => JSON.parse(readFileSync(join(root, "data", "reference", `${name}.json`), "utf8"));
const agents = ref("agents");
const targets = ref("targets");
const regions = ref("regions");
const ANIMALS = new Set(Object.entries(agents).filter(([, a]) => a.cause === "animal").map(([k]) => k));

const isDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const isDateOrTime = (s) =>
  typeof s === "string" && /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/.test(s);
const isUrl = (s) => typeof s === "string" && /^https?:\/\//.test(s) && URL.canParse(s);

/** Pushes problems with pick `p` (its ISO week runs from..to) onto errors/warn; `urls` maps each article link to the week that used it. */
export function checkPick(p, at, week, from, to, urls, errors, warn) {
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
