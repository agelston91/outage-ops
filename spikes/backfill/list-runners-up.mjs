// Lists the runners-up not already used in a pick, per year, biggest first, for choosing extras.
//
//   node spikes/backfill/list-runners-up.mjs [--json <out>] [--top <n>]
//
// Sources: each pick's runners_up and candidates with status runner_up or other. One line per story
// (by canonical link); weeks without a pick are marked with *.
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PERIOD_END, PERIOD_START, canonicalUrl, isoWeek } from "./lib.mjs";

const work = join(dirname(fileURLToPath(import.meta.url)), "work");
const args = process.argv.slice(2);
const top = args.includes("--top") ? Number(args[args.indexOf("--top") + 1]) : 30;
const read = (d) => readdirSync(join(work, d)).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(work, d, f), "utf8")));

const used = new Set();
const filled = new Set();
for (const u of read("picks")) {
  for (const [wk, e] of Object.entries(u.weeks)) {
    if (!e.pick) continue;
    filled.add(wk);
    for (const a of e.pick.articles) used.add(canonicalUrl(a.url));
  }
}
const seen = new Map();
const add = (r, src) => {
  if (!r.url || !/^\d{4}-\d{2}-\d{2}$/.test(r.date ?? "")) return;
  const c = canonicalUrl(r.url);
  if (used.has(c) || r.date < PERIOD_START || r.date > PERIOD_END) return;
  const prev = seen.get(c);
  if (!prev || (r.customers ?? 0) > (prev.customers ?? 0)) seen.set(c, { date: r.date, place: r.place, animal: r.animal, customers: r.customers ?? null, url: r.url, title: r.title, note: r.note, src, week: isoWeek(r.date) });
};
for (const u of read("picks")) for (const e of Object.values(u.weeks)) for (const r of e.pick?.runners_up ?? []) add(r, "runner_up");
for (const u of read("candidates")) for (const c of u.candidates) if (c.status === "runner_up" || c.status === "other") add(c, c.status);

const all = [...seen.values()].map((x) => ({ ...x, empty_week: !filled.has(x.week) }));
all.sort((a, b) => a.date.slice(0, 4).localeCompare(b.date.slice(0, 4)) || (b.customers ?? 0) - (a.customers ?? 0));
if (args.includes("--json")) writeFileSync(args[args.indexOf("--json") + 1], `${JSON.stringify(all, null, 1)}\n`);
const years = [...new Set(all.map((x) => x.date.slice(0, 4)))];
for (const y of years) {
  const xs = all.filter((x) => x.date.startsWith(y));
  console.log(`== ${y}: ${xs.length} unused (${xs.filter((x) => x.empty_week).length} in empty weeks)`);
  for (const x of xs.slice(0, top)) console.log(`${x.week}${x.empty_week ? "*" : " "} ${x.date} ${String(x.customers).padStart(6)} ${x.animal} | ${x.place} | ${x.url}`);
}
