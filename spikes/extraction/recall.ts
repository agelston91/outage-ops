// Throwaway (T3.3). How much does GDELT find? The Phase 3 handoff saw only 2–7 US articles per six hours, so this
// compares window lengths, single words, the query without sourcecountry, and two outage stories we know of.
// Runs on a GitHub runner (GDELT refuses this machine) and prints Markdown: counts, headlines and links only.
//   node spikes/extraction/recall.ts
import { canonicalUrl } from "../../packages/pipeline/src/intake/canonical.ts";
import { loadIntakeConfig } from "../../packages/pipeline/src/intake/config.ts";
import { makeHttp, userAgent } from "../../packages/pipeline/src/intake/http.ts";
import { fetchGdelt } from "../../packages/pipeline/src/intake/sources/gdelt.ts";
import type { Article } from "../../packages/pipeline/src/intake/types.ts";

const config = loadIntakeConfig();
const http = makeHttp({ userAgent: userAgent(config.siteUrl), minIntervalMs: 6_000, retryAfterMs: 20_000, retries: 3 });
const HOUR = 3_600_000;
const now = new Date(Math.floor(Date.now() / HOUR) * HOUR);
const WORDS = '("power outage" OR blackout OR "without power" OR "power cut" OR "lost power")';
// Printed as it goes, so a run cut short keeps what it found.
const out = { push: (...lines: (string | number)[]) => { for (const line of lines) console.log(line); } };
out.push(`# GDELT recall checks`, ``, `Run at ${new Date().toISOString()}; windows end at ${now.toISOString()}.`, ``);

async function ask(query: string, from: Date, to: Date): Promise<{ articles: Article[]; note: string }> {
  const warnings: string[] = [];
  try {
    const articles = await fetchGdelt(query, from, to, http, (m) => warnings.push(m));
    return { articles, note: warnings.length ? warnings.join("; ") : "" };
  } catch (error) {
    return { articles: [], note: `failed: ${(error as Error).message}` };
  }
}
const ago = (hours: number) => new Date(now.getTime() - hours * HOUR);
const row = (cells: (string | number)[]) => `| ${cells.join(" | ")} |`;
const cell = (s: string) => s.replace(/\|/g, "/").replace(/\s+/g, " ").slice(0, 110);

// 1. Window lengths: is the last six hours thin because GDELT indexes late?
out.push(`## Window lengths`, ``, row(["Query", "Window", "Articles", "Per 6 hours", "Note"]), row(["---", "---", "---", "---", "---"]));
for (const q of config.gdelt.queries) {
  for (const hours of [6, 24, 72, 168]) {
    const r = await ask(q.query, ago(hours), now);
    out.push(row([q.name, `${hours}h`, r.articles.length, (r.articles.length / (hours / 6)).toFixed(1), cell(r.note)]));
  }
}

// 2. Each word alone, US, last 24 hours: does the OR query lose any?
out.push(``, `## Single words, sourcecountry:US, last 24 hours`, ``, row(["Query", "Articles", "Note"]), row(["---", "---", "---"]));
const union = new Set<string>();
for (const w of ['"power outage"', "blackout", '"without power"', '"power cut"', '"lost power"']) {
  const r = await ask(`${w} sourcecountry:US`, ago(24), now);
  for (const a of r.articles) union.add(a.canonical);
  out.push(row([w, r.articles.length, cell(r.note)]));
}
out.push(row(["union of the five phrases", union.size, ""]));

// 3. Without sourcecountry, last 2 hours: how many of the world's articles are US or Canadian, and does the
//    sourcecountry query find them all?
const bare = await ask(WORDS, ago(2), now);
const byCountry = new Map<string, number>();
for (const a of bare.articles) byCountry.set(a.sourceCountry ?? "(none)", (byCountry.get(a.sourceCountry ?? "(none)") ?? 0) + 1);
const us2h = await ask(config.gdelt.queries[0]?.query ?? WORDS, ago(2), now);
const usLinks = new Set(us2h.articles.map((a) => a.canonical));
const bareUs = bare.articles.filter((a) => /united states/i.test(a.sourceCountry ?? ""));
out.push(
  ``,
  `## Without sourcecountry, last 2 hours`,
  ``,
  `${bare.articles.length} articles${bare.note ? ` (${cell(bare.note)})` : ""}. By source country: ${[...byCountry.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([c, n]) => `${c} ${n}`)
    .join(", ")}.`,
  ``,
  `US-sourced in that list: ${bareUs.length}; found by the sourcecountry:US query for the same 2 hours: ${us2h.articles.length}; of the list's US articles, the US query has ${bareUs.filter((a) => usLinks.has(a.canonical)).length}.`,
);

// 4. Two animal outages from the backfill queue (data/queue): does GDELT have them?
const known = [
  {
    story: "Pend Oreille PUD, WA: a turkey at the Box Canyon substation, 28 Nov 2026",
    from: "2026-11-28T00:00:00Z",
    to: "2026-12-01T00:00:00Z",
    queries: [`turkey ${WORDS}`, `"Pend Oreille"`, `turkey outage sourcecountry:US`],
    links: [
      "https://www.yahoo.com/news/articles/pend-oreille-power-outage-caused-035942849.html",
      "https://hyperlocalloop.com/pend-oreille-pud-restores-power-after-turkey-disrupts-box-canyon-substation",
    ],
  },
  {
    story: "Beaufort Middle School, SC: a squirrel, 20 Nov 2026",
    from: "2026-11-20T00:00:00Z",
    to: "2026-11-25T00:00:00Z",
    queries: [`squirrel ${WORDS}`, `Beaufort squirrel`, `squirrel outage sourcecountry:US`],
    links: [
      "https://www.yahoo.com/news/articles/squirrel-causes-power-outage-beaufort-053505852.html",
      "https://parade.com/news/a-south-carolina-middle-school-lost-power-after-a-squirrel-chewed-through-a-line",
    ],
  },
];
out.push(``, `## Known stories`);
for (const k of known) {
  const wanted = new Set(k.links.map((l) => canonicalUrl(l)));
  out.push(``, `### ${k.story}`, ``, `Known links: ${k.links.join(", ")}`, ``);
  for (const q of k.queries) {
    const r = await ask(q, new Date(k.from), new Date(k.to));
    const hits = r.articles.filter((a) => wanted.has(a.canonical));
    out.push(`- \`${q}\`, ${k.from.slice(0, 10)} to ${k.to.slice(0, 10)}: ${r.articles.length} articles, ${hits.length} of the known links${r.note ? ` (${cell(r.note)})` : ""}`);
    for (const a of r.articles.slice(0, 15)) out.push(`  - ${a.published?.slice(0, 16) ?? "?"} ${a.domain} (${a.sourceCountry ?? "?"}): ${cell(a.title)}`);
  }
}
