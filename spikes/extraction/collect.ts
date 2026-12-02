// Throwaway (T3.3). Collects recent articles that pass the pre-filter, for the extraction spike's gold set.
//   node spikes/extraction/collect.ts <cache-dir> [days]
// Writes spikes/extraction/candidates.json (links, headlines and what the text fetch found, never the text) and
// keeps each article's text in <cache-dir>/<id>.txt, outside the repository: no article text goes into git.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { loadIntakeConfig } from "../../packages/pipeline/src/intake/config.ts";
import { makeHttp, userAgent } from "../../packages/pipeline/src/intake/http.ts";
import { loadIntakeRules } from "../../packages/pipeline/src/intake/prefilter.ts";
import { screen } from "../../packages/pipeline/src/intake/screen.ts";
import { fetchGdelt } from "../../packages/pipeline/src/intake/sources/gdelt.ts";
import type { Article } from "../../packages/pipeline/src/intake/types.ts";

const [cacheDir, daysText = "7"] = process.argv.slice(2);
if (!cacheDir) throw new Error("usage: node spikes/extraction/collect.ts <cache-dir> [days]");
mkdirSync(cacheDir, { recursive: true });
const here = fileURLToPath(new URL(".", import.meta.url));
const config = loadIntakeConfig();
const agent = userAgent(config.siteUrl);
const gdelt = makeHttp({ userAgent: agent, minIntervalMs: 6_000, retryAfterMs: 20_000, retries: 4 });
const pages = makeHttp({ userAgent: agent, minIntervalMs: 1_000, retries: 1, timeoutMs: 15_000 });

const until = new Date();
const since = new Date(until.getTime() - Number(daysText) * 86_400_000);
const words = '("power outage" OR blackout OR "without power" OR "power cut" OR "lost power")';
const queries = [
  ...config.gdelt.queries,
  // The gold set needs titles in other languages; GDELT matches English words in translated articles too.
  { name: "gdelt-us-spanish", query: `${words} sourcecountry:US sourcelang:spanish` },
  { name: "gdelt-ca-french", query: `${words} sourcecountry:CA sourcelang:french` },
];

const found: Article[] = [];
for (const q of queries) {
  try {
    const articles = await fetchGdelt(q.query, since, until, gdelt);
    console.log(`${q.name}: ${articles.length}`);
    found.push(...articles);
  } catch (error) {
    console.log(`${q.name}: failed: ${(error as Error).message}`);
  }
}
const screened = screen(found, new Set(), loadIntakeRules());
console.log(`unique ${screened.articles}, dropped ${screened.drops.length}, groups ${screened.groups.length}`);

const id = (canonical: string) => createHash("sha1").update(canonical).digest("hex").slice(0, 12);
const MAX_HTML = 2_000_000;
async function text(article: Article): Promise<{ status: string; chars: number }> {
  const file = join(cacheDir, `${id(article.canonical)}.txt`);
  if (existsSync(file)) return { status: "cached", chars: readFileSync(file, "utf8").length };
  try {
    const res = await pages(article.url, { redirect: "follow" });
    if (!res.ok) return { status: `http ${res.status}`, chars: 0 };
    const html = (await res.text()).slice(0, MAX_HTML);
    const { document } = parseHTML(html);
    const parsed = new Readability(document as unknown as Document).parse();
    const body = (parsed?.textContent ?? "").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n\n").trim();
    if (body.length < 300) return { status: "too short", chars: body.length };
    writeFileSync(file, body);
    return { status: "ok", chars: body.length };
  } catch (error) {
    return { status: `failed: ${(error as Error).message.slice(0, 80)}`, chars: 0 };
  }
}

// One article per group, in a fixed order (by link hash) so a re-run picks the same ones.
const firsts = screened.groups.map((g) => g[0] as Article).sort((a, b) => id(a.canonical).localeCompare(id(b.canonical)));
const candidates = [];
for (const a of firsts.slice(0, 160)) {
  const fetched = await text(a);
  candidates.push({ id: id(a.canonical), url: a.url, canonical: a.canonical, title: a.title, published: a.published, domain: a.domain, language: a.language, text: fetched });
  process.stdout.write(fetched.status === "ok" || fetched.status === "cached" ? "." : "x");
}
writeFileSync(join(here, "candidates.json"), `${JSON.stringify({ since: since.toISOString(), until: until.toISOString(), candidates }, null, 2)}\n`);
console.log(`\n${candidates.length} candidates, ${candidates.filter((c) => c.text.chars > 0).length} with text`);
