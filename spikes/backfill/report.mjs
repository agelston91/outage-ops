// Writes the data sections of docs/backfill-2020-2026.md from data/queue/ and the agents' work files.
// The method text lives in spikes/backfill/report-head.md and is copied in first.
//   node spikes/backfill/report.mjs
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isoWeek, units } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");
const work = join(here, "work");
const agents = JSON.parse(readFileSync(join(root, "data", "reference", "agents.json"), "utf8"));
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const listJson = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).sort() : []);

const queue = listJson(join(root, "data", "queue")).map((f) => read(join(root, "data", "queue", f)));
const picksByUnit = new Map(listJson(join(work, "picks")).map((f) => [f.slice(0, -5), read(join(work, "picks", f))]));
const candByUnit = new Map(listJson(join(work, "candidates")).map((f) => [f.slice(0, -5), read(join(work, "candidates", f))]));
const extras = existsSync(join(work, "extras.json")) ? read(join(work, "extras.json")).extras ?? [] : [];

// The pick behind each queue item, for animal_text and customers_unit (not part of the queue format).
const pickByUrl = new Map();
for (const u of picksByUnit.values()) for (const e of Object.values(u.weeks)) if (e.pick) pickByUrl.set(e.pick.articles[0].url.trim(), e.pick);
for (const e of extras) pickByUrl.set(e.pick.articles[0].url.trim(), e.pick);

const esc = (s) => String(s).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
const num = (n) => n.toLocaleString("en-US");
const placeText = (pl) => [pl.city, pl.region, pl.country].filter(Boolean).join(", ");
const linkText = (a) => a.publisher ?? new URL(a.url).hostname.replace(/^www\./, "");

const allWeeks = units().flatMap((u) => u.weeks.map((w) => ({ ...w, unit: u.unit })));
const items = queue
  .map((q) => ({ q, week: isoWeek(q.extraction.date), pick: pickByUrl.get(q.articles[0].url) }))
  .sort((a, b) => a.q.extraction.date.localeCompare(b.q.extraction.date) || a.q.qid.localeCompare(b.q.qid));
const weeksWithItem = new Set(items.filter((i) => !i.q.flags.includes("runner_up")).map((i) => i.week));

const out = [];
out.push(readFileSync(join(here, "report-head.md"), "utf8").trimEnd(), "");

// Counts per year.
out.push("## Counts per year", "");
out.push("Items are counted by the calendar year of the outage's date; weeks by their ISO week-year. 2020 starts on 18 November and 2026 ends on 1 December.", "");
out.push("| Year | Items | Of which runners-up | ISO weeks | Weeks with a pick | Empty weeks |", "| --- | ---: | ---: | ---: | ---: | ---: |");
const years = [...new Set(allWeeks.map((w) => w.week.slice(0, 4)))].sort();
let tot = { items: 0, extra: 0, weeks: 0, filled: 0, empty: 0 };
for (const y of years) {
  const yi = items.filter((i) => i.q.extraction.date.startsWith(y));
  const extra = yi.filter((i) => i.q.flags.includes("runner_up")).length;
  const yw = allWeeks.filter((w) => w.week.startsWith(y));
  const filled = yw.filter((w) => weeksWithItem.has(w.week)).length;
  out.push(`| ${y} | ${yi.length} | ${extra} | ${yw.length} | ${filled} | ${yw.length - filled} |`);
  tot = { items: tot.items + yi.length, extra: tot.extra + extra, weeks: tot.weeks + yw.length, filled: tot.filled + filled, empty: tot.empty + yw.length - filled };
}
out.push(`| **All** | **${tot.items}** | **${tot.extra}** | **${tot.weeks}** | **${tot.filled}** | **${tot.empty}** |`, "");

// Every pick.
out.push("## Every pick", "");
out.push("One row per queue item, in date order. Customers is the peak figure as stated (— where the stories give no number); a unit other than customers is named. The link is the lead article; the queue file lists every article found.", "");
out.push("| Week | Date | Place | Animal | Customers | Link | Queue file |", "| --- | --- | --- | --- | ---: | --- | --- |");
for (const { q, week, pick } of items) {
  const x = q.extraction;
  const label = agents[x.agent]?.label ?? x.agent;
  const animal = pick?.animal_text && pick.animal_text.toLowerCase() !== label.toLowerCase() ? `${label} (${pick.animal_text})` : label;
  const unit = pick?.customers_unit && pick.customers_unit !== "customers" ? ` ${pick.customers_unit}` : "";
  const cust = x.customers === null || x.customers === undefined ? "—" : `${num(x.customers)}${unit}`;
  const wk = q.flags.includes("runner_up") ? `${week} (runner-up)` : week;
  out.push(`| ${wk} | ${x.date} | ${esc(placeText(x.place))} | ${esc(animal)} | ${cust} | [${esc(linkText(q.articles[0]))}](${q.articles[0].url}) | \`${q.qid}\` |`);
}
out.push("");

// Empty weeks.
out.push("## Empty weeks", "");
const empty = allWeeks.filter((w) => !weeksWithItem.has(w.week));
if (empty.length === 0) out.push("None.", "");
else {
  out.push("| Week | Dates | Why |", "| --- | --- | --- |");
  for (const w of empty) {
    const why = picksByUnit.get(w.unit)?.weeks?.[w.week]?.why_empty ?? (picksByUnit.has(w.unit) ? "no pick" : "not searched");
    out.push(`| ${w.week} | ${w.from} to ${w.to} | ${esc(why)} |`);
  }
  out.push("");
}

// Flagged items.
out.push("## Flagged items", "");
out.push("Flags tell the reviewer what to look at first:", "");
out.push(
  "- `cause_suspected`: the utility called the animal a possible or likely cause, not a certain one.",
  "- `geocode_ambiguous`: more than one gazetteer place matches; the most populous was chosen.",
  "- `geocode_low`: the town isn't in the gazetteer (cities500), so the point is the region's largest place or the capital.",
  "- `geocode_from_named_town`: the story names a county or area; the point is a town the story also names.",
  "- `agent_unlisted:<animal>`: an animal that agents.json doesn't list, recorded as `unidentified`.",
  "- `customers_are_people`: the stories count people or residents, not customers.",
  "- `customers_summed`: the stories give separate counts for parts of the outage and no total; customers is their sum.",
  "- `low_confidence`: the agent's confidence was below 0.6.",
  "- `runner_up`: a second item in its week, added to keep a year at 48 or more.",
  "",
);
const flagged = items.filter((i) => i.q.flags.length);
if (flagged.length === 0) out.push("None.", "");
else {
  out.push("| Queue file | Date | Place | Flags |", "| --- | --- | --- | --- |");
  for (const { q } of flagged) out.push(`| \`${q.qid}\` | ${q.extraction.date} | ${esc(placeText(q.extraction.place))} | ${q.flags.map((f) => `\`${f}\``).join(", ")} |`);
  out.push("");
}

// Couldn't read.
out.push("## Stories that couldn't be read", "");
out.push("Links the article reader couldn't read (bot checks, paywalls, errors, script-only pages). None was got round; where an outage had another readable story, that one was used.", "");
const unread = [];
for (const [unit, u] of picksByUnit) {
  for (const [week, e] of Object.entries(u.weeks)) for (const r of e.pick?.unreadable ?? []) unread.push({ week, what: typeof r === "string" ? r : `${r.url} (${r.reason ?? "unreadable"})` });
  for (const c of candByUnit.get(unit)?.candidates ?? []) if (c.status === "unreadable") unread.push({ week: c.week ?? "", what: `${c.url}${c.note ? ` (${c.note})` : ""}` });
}
if (unread.length === 0) out.push("None.", "");
else {
  for (const r of unread) out.push(`- ${r.week}: ${esc(r.what)}`);
  out.push("");
}

writeFileSync(join(root, "docs", "backfill-2020-2026.md"), `${out.join("\n").trimEnd()}\n`);
console.log(`docs/backfill-2020-2026.md: ${items.length} items, ${empty.length} empty weeks, ${flagged.length} flagged, ${unread.length} unreadable links.`);
