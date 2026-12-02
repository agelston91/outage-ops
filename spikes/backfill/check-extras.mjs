// Checks the runners-up files (work/extras/<YYYY>.json, EXTRAS_BRIEF.md) and, with --merge, writes
// them into work/extras.json for build-queue.mjs.
//
//   node spikes/backfill/check-extras.mjs <YYYY> [more…] | --all [--merge]
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalUrl, isoWeek, weekRange } from "./lib.mjs";
import { checkPick } from "./pick-rules.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const work = join(here, "work");
const dir = join(work, "extras");

// Links already used by a weekly pick, and each week's pick, to catch repeats.
const used = new Map();
const pickOf = new Map();
for (const f of readdirSync(join(work, "picks")).filter((x) => x.endsWith(".json"))) {
  for (const [wk, e] of Object.entries(JSON.parse(readFileSync(join(work, "picks", f), "utf8")).weeks)) {
    if (!e.pick) continue;
    pickOf.set(wk, e.pick);
    for (const a of e.pick.articles) used.set(canonicalUrl(a.url), wk);
  }
}

const args = process.argv.slice(2);
let years = args.filter((a) => /^\d{4}$/.test(a));
if (args.includes("--all")) years = existsSync(dir) ? readdirSync(dir).filter((f) => /^\d{4}\.json$/.test(f)).map((f) => f.slice(0, 4)).sort() : [];
if (!years.length) {
  console.error("usage: node spikes/backfill/check-extras.mjs <YYYY> [more…] | --all [--merge]");
  process.exit(1);
}

let bad = 0;
const merged = [];
const urls = new Map();
for (const y of years) {
  const errors = [];
  const warn = [];
  const path = join(dir, `${y}.json`);
  let file;
  try {
    file = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    console.log(`${y} ERROR: ${existsSync(path) ? `not JSON (${e.message})` : `missing ${path}`}`);
    bad++;
    continue;
  }
  if (file.year !== y) errors.push(`year is ${file.year}, expected ${y}`);
  if (!Array.isArray(file.extras)) errors.push("extras must be an array");
  for (const [i, e] of (file.extras ?? []).entries()) {
    const p = e.pick ?? {};
    const at = `extras[${i}]`;
    const week = /^\d{4}-\d{2}-\d{2}$/.test(p.date ?? "") ? isoWeek(p.date) : null;
    if (!week) {
      errors.push(`${at}: pick.date must be YYYY-MM-DD`);
      continue;
    }
    if (!p.date.startsWith(y)) errors.push(`${at}: date ${p.date} is not in ${y}`);
    if (e.unit !== p.date.slice(0, 7)) errors.push(`${at}: unit must be ${p.date.slice(0, 7)}, the month of the outage's date`);
    if (typeof e.reason !== "string" || !e.reason.trim()) errors.push(`${at}: reason is required`);
    if (p.runners_up !== undefined) errors.push(`${at}: leave runners_up out of an extra`);
    const { monday: from, sunday: to } = weekRange(week);
    checkPick(p, at, `extra ${y}#${i}`, from, to, urls, errors, warn);
    for (const a of p.articles ?? []) {
      const wk = used.get(canonicalUrl(a.url));
      if (wk) errors.push(`${at}: ${a.url} is already in the ${wk} pick`);
    }
    const wp = pickOf.get(week);
    if (wp && wp.place?.city && wp.place.city === p.place?.city && Math.abs(new Date(wp.date) - new Date(p.date)) <= 2 * 86_400_000) {
      warn.push(`${at}: same town as the ${week} pick within 2 days; make sure it's a different outage`);
    }
    merged.push({ unit: e.unit, reason: e.reason, pick: p });
  }
  for (const w of warn) console.log(`${y} warning: ${w}`);
  for (const e of errors) console.log(`${y} ERROR: ${e}`);
  if (errors.length) bad++;
  console.log(`${y}: ${errors.length ? `${errors.length} error(s)` : "OK"}, ${(file.extras ?? []).length} extra(s) of ${file.needed ?? "?"} needed`);
}
if (args.includes("--merge")) {
  if (bad) {
    console.error("errors: extras.json not written");
    process.exit(1);
  }
  merged.sort((a, b) => a.pick.date.localeCompare(b.pick.date));
  writeFileSync(join(work, "extras.json"), `${JSON.stringify({ extras: merged }, null, 1)}\n`);
  console.log(`work/extras.json: ${merged.length} extra(s)`);
}
process.exit(bad ? 1 : 0);
