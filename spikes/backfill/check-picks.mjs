// Checks a month unit's picks and candidates files (the backfill agents' output) before they're
// turned into queue items.   node spikes/backfill/check-picks.mjs <unit YYYY-MM> [more units…] | --all
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { units } from "./lib.mjs";
import { checkPick } from "./pick-rules.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const byUnit = new Map(units().map((u) => [u.unit, u.weeks]));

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
    checkPick(p, at, week, from, to, urls, errors, warn);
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
