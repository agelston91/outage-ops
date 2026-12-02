// Harvests dated leads from Google News' public RSS search, which honours after:/before: dates
// (unlike web search). For each month unit it runs a few plain queries over the unit's dates plus 4
// days (stories often run a day or two after an outage) and keeps headlines that look like
// outages. Output: work/gnews/<unit>.json with date, headline, outlet and its site. Google's
// article links can't be turned into the outlet's link offline, so agents look the headline up.
//
//   node spikes/backfill/gnews.mjs [--gap <seconds>] [--core] [unit…]
//                                default: every unit without a work/gnews file, all 15 queries, 5 s apart
//
// Polite: one request every --gap seconds, a generic User-Agent, and it stops at the first refusal
// (an HTTP error or a page that isn't RSS) rather than retrying. Google refused (429) after about
// 80 requests at 5 s, so the run was resumed after a pause with --core (the 7 queries that found
// the most) and --gap 30.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { addDays, units } from "./lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "work", "gnews");
mkdirSync(outDir, { recursive: true });
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const argv = process.argv.slice(2);
const gapAt = argv.indexOf("--gap");
const GAP_MS = gapAt >= 0 ? Number(argv[gapAt + 1]) * 1000 : 5000;
const CORE = ["animal power outage", "bird power outage", "squirrel power outage", "snake power outage", "power cut animal", "power cut bird", "wildlife outage customers"];

const ALL_QUERIES = [
  "squirrel power outage",
  "bird power outage",
  "osprey power outage",
  "snake power outage",
  "raccoon power outage",
  "animal power outage",
  "animal caused outage",
  "possum power outage",
  "monkey power outage",
  "rat power outage",
  "iguana power outage",
  "wildlife outage customers",
  "power cut bird",
  "power cut animal",
  "jellyfish power plant",
];
const QUERIES = argv.includes("--core") ? CORE : ALL_QUERIES;
const OUTAGE = /outage|power|blackout|electric|lights out|substation|transformer|power cut|without power|in the dark/i;
const ANIMAL =
  /squirrel|bird|osprey|eagle|hawk|owl|crow|raven|goose|geese|swan|heron|stork|vulture|pelican|pigeon|gull|magpie|cockatoo|snake|python|cobra|raccoon|possum|opossum|\brats?\b|rodent|mouse|mice|\bcats?\b|monkey|baboon|iguana|lizard|beaver|\bbears?\b|otter|\bbats?\b|flying fox|jellyfish|\bfish\b|insect|\bbees?\b|wasp|\bants?\b|deer|moose|\belk\b|horse|\bcows?\b|goat|animal|wildlife|critter|creature|\bnest\b|marten|mongoose|gecko|varmint/i;

const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m)
    .trim();
const tag = (it, t) => it.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`))?.[1];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const wanted = argv.filter((a, i) => /^\d{4}-\d{2}$/.test(a) && argv[i - 1] !== "--gap");
const todo = units().filter((u) => (wanted.length ? wanted.includes(u.unit) : !existsSync(join(outDir, `${u.unit}.json`))));
console.log(`${todo.length} unit(s), ${QUERIES.length} queries each`);
for (const u of todo) {
  const after = addDays(u.weeks[0].from, -1);
  const before = addDays(u.weeks.at(-1).to, 5);
  const items = new Map();
  for (const q of QUERIES) {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(`${q} after:${after} before:${before}`)}&hl=en-US&gl=US&ceid=US:en`;
    let res;
    let text = "";
    try {
      res = await fetch(url, { headers: { "User-Agent": UA } });
      text = await res.text();
    } catch (e) {
      console.log(`STOP: ${u.unit} "${q}": ${e.message}`);
      process.exit(2);
    }
    if (!res.ok || !text.includes("<rss")) {
      console.log(`STOP: ${u.unit} "${q}": HTTP ${res.status}, ${text.slice(0, 120).replace(/\s+/g, " ")}`);
      process.exit(2);
    }
    for (const m of text.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
      const it = m[1];
      const full = decode(tag(it, "title") ?? "");
      const source = decode(tag(it, "source") ?? "");
      const site = it.match(/<source url="([^"]+)"/)?.[1] ?? "";
      const title = source && full.endsWith(` - ${source}`) ? full.slice(0, -(source.length + 3)) : full;
      const pub = new Date(decode(tag(it, "pubDate") ?? ""));
      if (!title || Number.isNaN(pub.getTime()) || !OUTAGE.test(title)) continue;
      const key = title.toLowerCase();
      const prev = items.get(key);
      if (prev) {
        if (!prev.queries.includes(q)) prev.queries.push(q);
        continue;
      }
      items.set(key, {
        published: pub.toISOString().slice(0, 10),
        title,
        outlet: source,
        site,
        animal_in_title: ANIMAL.test(title),
        link: decode(tag(it, "link") ?? ""),
        queries: [q],
      });
    }
    await sleep(GAP_MS);
  }
  const list = [...items.values()].sort((a, b) => a.published.localeCompare(b.published) || a.title.localeCompare(b.title));
  writeFileSync(join(outDir, `${u.unit}.json`), `${JSON.stringify({ unit: u.unit, after, before, queries: QUERIES, items: list }, null, 1)}\n`);
  console.log(`${u.unit}: ${list.length} lead(s), ${list.filter((x) => x.animal_in_title).length} naming an animal`);
}
console.log("done");
