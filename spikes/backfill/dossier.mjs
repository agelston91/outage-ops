// Merges every lead (theme agents' pools, Google News headlines, the month agents' candidates) into
// one ranked list per ISO week, written as work/dossiers/<unit>.md for the verifiers.
//   node spikes/backfill/dossier.mjs
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PERIOD_END, PERIOD_START, canonicalUrl, isoWeek, units } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const work = join(here, "work");
const read = (p) => JSON.parse(readFileSync(p, "utf8"));
const listJson = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")).sort() : []);
const canon = (u) => {
  try {
    return canonicalUrl(u).replace(/^https?:\/\/(www\.|m\.)?/, "").replace(/\/amp$/, "");
  } catch {
    return u;
  }
};
const norm = (s) =>
  String(s ?? "")
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const STOP = new Set("a an the of in on at to for and or by with after from as is are was were be its it this that power outage outages causes caused cause blamed knocks out".split(" "));
const tokens = (s) => new Set(norm(s).split(" ").filter((w) => w && !STOP.has(w)));
const jaccard = (a, b) => {
  const x = tokens(a);
  const y = tokens(b);
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / (x.size + y.size - n);
};
const DAY = 86_400_000;
const apart = (a, b) => Math.abs(new Date(`${a}T00:00:00Z`) - new Date(`${b}T00:00:00Z`)) / DAY;

/** A rough size from a headline, for ordering only ("15K customers", "4,000 without power", "thousands"). */
function sizeFromTitle(t) {
  const s = String(t);
  const k = s.match(/(\d+(?:\.\d+)?)\s?[kK]\b/);
  if (k) return Math.round(Number(k[1]) * 1000);
  const m = s.match(/(\d{1,3}(?:,\d{3})+|\d{3,})\s*(?:customers|homes|households|residents|people|properties|members|without|lose|lost|in the dark)/i);
  if (m) return Number(m[1].replace(/,/g, ""));
  if (/nationwide|island-?wide|country-?wide|entire (island|country)|whole (island|country)/i.test(s)) return 1000000;
  if (/entire (city|town)|whole (city|town)|city-?wide|town-?wide/i.test(s)) return 10000;
  if (/tens of thousands/i.test(s)) return 20000;
  if (/thousands/i.test(s)) return 2000;
  if (/hundreds/i.test(s)) return 200;
  return null;
}

const leads = [];
const add = (l) => {
  if (!l.date || l.date < PERIOD_START || l.date > PERIOD_END) return;
  leads.push({ ...l, urls: (l.urls ?? []).filter(Boolean), size: l.customers ?? sizeFromTitle(l.title) ?? null });
};

for (const f of listJson(join(work, "pool"))) {
  const pool = read(join(work, "pool", f));
  for (const e of pool.entries ?? []) {
    add({
      date: e.date,
      basis: e.date_basis,
      place: e.place,
      country: e.country,
      animal: e.animal,
      customers: Number.isInteger(e.customers) ? e.customers : null,
      title: e.title,
      publisher: e.publisher,
      urls: [e.url, ...(e.also ?? [])],
      checked: e.checked,
      note: e.note,
      src: `pool:${pool.theme}`,
    });
  }
}
for (const f of listJson(join(work, "candidates"))) {
  const c = read(join(work, "candidates", f));
  for (const e of c.candidates ?? []) {
    if (e.status === "rejected") continue;
    add({
      date: e.date,
      basis: "text",
      place: e.place,
      country: String(e.place ?? "").split(",").pop()?.trim(),
      animal: e.animal,
      customers: Number.isInteger(e.customers) ? e.customers : null,
      title: e.title,
      urls: [e.url],
      checked: e.status === "pick" ? "read" : "snippet",
      note: [e.status, e.note].filter(Boolean).join(": "),
      src: `month:${c.unit}`,
    });
  }
}
// Stricter than the harvest's filter: whole words only ("CrowdStrike" isn't a crow), and no games or theme parks.
const ANIMAL =
  /\b(squirrels?|birds?|ospreys?|eagles?|hawks?|owls?|crows?|ravens?|geese|goose|swans?|herons?|storks?|vultures?|pelicans?|pigeons?|gulls?|seagulls?|magpies?|cockatoos?|snakes?|pythons?|cobras?|raccoons?|possums?|opossums?|rats?|rodents?|mouse|mice|cats?|monkeys?|baboons?|iguanas?|lizards?|beavers?|bears?|otters?|bats?|flying fox(es)?|jellyfish|insects?|bees?|wasps?|ants|deer|moose|elk|horses?|cows?|goats?|animals?|wildlife|critters?|creatures?|nests?|martens?|mongooses?|geckos?|varmints?)\b/i;
const NOT_OUTAGE = /crowdstrike|animal crossing|animal kingdom|animal shelter|animal care|animal control|animal rescue|zoo|bear market|bull market|cyber|software|app outage|it outage|microsoft|internet outage|cloud/i;
for (const f of listJson(join(work, "gnews"))) {
  const g = read(join(work, "gnews", f));
  for (const it of g.items ?? []) {
    if (!ANIMAL.test(it.title) || NOT_OUTAGE.test(it.title)) continue;
    add({ date: it.published, basis: "published", place: "", country: "", animal: "", customers: null, title: it.title, publisher: it.outlet, site: it.site, urls: [], checked: "headline", note: "", src: "gnews" });
  }
}

// Group leads that are one outage: a shared link, the same town within 2 days, or near-identical headlines within 3 days.
const groups = [];
for (const l of leads.sort((a, b) => a.date.localeCompare(b.date))) {
  const links = new Set(l.urls.map(canon));
  const town = norm(String(l.place).split(",")[0]);
  const g = groups.find((x) => {
    if ([...links].some((u) => x.links.has(u))) return true;
    if (apart(x.date, l.date) > 3) return false;
    if (town && x.towns.has(town) && apart(x.date, l.date) <= 2) return true;
    return x.titles.some((t) => jaccard(t, l.title) >= 0.5);
  });
  if (g) {
    g.members.push(l);
    for (const u of links) g.links.add(u);
    if (town) g.towns.add(town);
    g.titles.push(l.title);
  } else groups.push({ date: l.date, members: [l], links, towns: new Set(town ? [town] : []), titles: [l.title] });
}

const merged = groups.map((g) => {
  const best = [...g.members].sort((a, b) => (b.customers ?? -1) - (a.customers ?? -1) || (a.basis === "text" ? -1 : 1))[0];
  const dated = g.members.find((m) => m.basis === "text") ?? best;
  const sizes = g.members.map((m) => m.size).filter((n) => n !== null);
  return {
    date: dated.date,
    week: isoWeek(dated.date),
    basis: dated.basis,
    place: g.members.find((m) => m.place)?.place ?? "",
    animal: g.members.find((m) => m.animal)?.animal ?? "",
    customers: g.members.map((m) => m.customers).filter((n) => n !== null).sort((a, b) => b - a)[0] ?? null,
    size: sizes.length ? Math.max(...sizes) : null,
    title: best.title,
    publisher: best.publisher ?? "",
    site: g.members.find((m) => m.site)?.site ?? "",
    urls: [...new Set(g.members.flatMap((m) => m.urls))],
    srcs: [...new Set(g.members.map((m) => m.src))],
    notes: [...new Set(g.members.map((m) => m.note).filter(Boolean))],
    checked: g.members.some((m) => m.checked === "read") ? "read" : g.members.some((m) => m.checked === "meta") ? "meta" : g.members[0].checked,
  };
});

const outDir = join(work, "dossiers");
mkdirSync(outDir, { recursive: true });
const num = (n) => n.toLocaleString("en-US");
let total = 0;
let weeksWith = 0;
for (const u of units()) {
  const lines = [`# ${u.unit}: candidates per ISO week`, "", "Merged from the theme agents' pools, Google News headlines and earlier month searches, biggest first. Sizes in [brackets] are guesses from headlines, for ordering only. Leads marked `gnews` are headlines only: find the story by searching the headline (quoted) with `allowed_domains` set to the outlet's site.", ""];
  for (const w of u.weeks) {
    const list = merged.filter((m) => m.week === w.week).sort((a, b) => (b.size ?? -1) - (a.size ?? -1) || b.srcs.length - a.srcs.length);
    total += list.length;
    if (list.length) weeksWith++;
    lines.push(`## ${w.week} (${w.from} to ${w.to}): ${list.length} lead(s)`, "");
    if (!list.length) lines.push("(none)", "");
    list.forEach((m, i) => {
      const size = m.customers !== null ? `${num(m.customers)} customers` : m.size !== null ? `[~${num(m.size)}]` : "no count";
      const where = m.place || "(place not known)";
      const what = m.animal || "(animal in headline)";
      lines.push(`${i + 1}. ${m.date} (${m.basis}) | ${where} | ${what} | ${size} | "${m.title}"${m.publisher ? ` (${m.publisher}${m.site ? `, ${m.site.replace(/^https?:\/\//, "")}` : ""})` : ""}`);
      for (const url of m.urls.slice(0, 4)) lines.push(`   - ${url}`);
      lines.push(`   - from: ${m.srcs.join(", ")}; checked: ${m.checked}${m.notes.length ? `; notes: ${m.notes.join(" / ").slice(0, 300)}` : ""}`);
    });
    if (list.length) lines.push("");
  }
  writeFileSync(join(outDir, `${u.unit}.md`), `${lines.join("\n").trimEnd()}\n`);
}
console.log(`${leads.length} lead(s) → ${merged.length} outage(s); ${weeksWith} of 316 weeks have at least one lead.`);
