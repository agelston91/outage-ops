// Checks a theme agent's pool file.   node spikes/backfill/check-pool.mjs <theme> [more…] | --all
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PERIOD_END, PERIOD_START } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, "work", "pool");
const isDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const isUrl = (s) => typeof s === "string" && /^https?:\/\//.test(s) && URL.canParse(s);

let list = process.argv.slice(2);
if (list.includes("--all")) list = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)) : [];
if (list.length === 0) {
  console.error("usage: node spikes/backfill/check-pool.mjs <theme> [more…] | --all");
  process.exit(1);
}
let bad = 0;
for (const theme of list) {
  const errors = [];
  let pool;
  try {
    pool = JSON.parse(readFileSync(join(dir, `${theme}.json`), "utf8"));
  } catch (e) {
    console.log(`${theme} ERROR: ${e.message}`);
    bad++;
    continue;
  }
  if (pool.theme !== theme) errors.push(`theme is ${pool.theme}, expected ${theme}`);
  const entries = Array.isArray(pool.entries) ? pool.entries : (errors.push("entries must be an array"), []);
  entries.forEach((e, i) => {
    const at = `entries[${i}]`;
    if (!isDate(e.date)) errors.push(`${at}: date "${e.date}" is not YYYY-MM-DD`);
    else if (e.date < PERIOD_START || e.date > PERIOD_END) errors.push(`${at}: date ${e.date} is outside ${PERIOD_START}..${PERIOD_END}`);
    if (!["text", "published", "link"].includes(e.date_basis)) errors.push(`${at}: date_basis must be text, published or link`);
    if (typeof e.place !== "string" || !e.place.trim()) errors.push(`${at}: place is required`);
    if (!/^[A-Z]{2}$/.test(e.country ?? "")) errors.push(`${at}: country must be an ISO alpha-2 code`);
    if (typeof e.animal !== "string" || !e.animal.trim()) errors.push(`${at}: animal is required`);
    if (!(e.customers === null || (Number.isInteger(e.customers) && e.customers >= 0))) errors.push(`${at}: customers must be a whole number or null`);
    if (typeof e.title !== "string" || !e.title.trim()) errors.push(`${at}: title is required`);
    if (!isUrl(e.url)) errors.push(`${at}: url must be an http(s) link`);
    if (!["snippet", "meta", "read"].includes(e.checked)) errors.push(`${at}: checked must be snippet, meta or read`);
    if (e.also !== undefined && (!Array.isArray(e.also) || !e.also.every(isUrl))) errors.push(`${at}: also must be a list of links`);
  });
  for (const e of errors.slice(0, 50)) console.log(`${theme} ERROR: ${e}`);
  if (errors.length) bad++;
  console.log(`${theme}: ${errors.length ? `${errors.length} error(s)` : "OK"}, ${entries.length} entries, ${entries.filter((e) => Number.isInteger(e.customers)).length} with a count`);
}
process.exit(bad ? 1 : 0);
