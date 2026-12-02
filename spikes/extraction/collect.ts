// Throwaway (T3.3). Collects recent articles that pass the pre-filter, for the extraction spike's gold set.
//
//   node spikes/extraction/collect.ts --links [--days 10] [--query <name>] [--window-days <n>] [--candidates <file>]
//     Asks GDELT (on a GitHub runner: GDELT refuses this machine) and writes spikes/extraction/candidates.json:
//     one article per copy group, with its copies, links and headlines only. Never any article text.
//   node spikes/extraction/collect.ts --texts <cache-dir> [--only <file of ids>]
//     Reads candidates.json, fetches each article (or, when that fails, one of its copies) and keeps the readable
//     text in <cache-dir>/<id>.txt, outside the repository: no article text goes into git. candidates.json records
//     only what the fetch found (status, length, which link).
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadIntakeConfig } from "../../packages/pipeline/src/intake/config.ts";
import { isMainModule } from "../../packages/pipeline/src/main.ts";
import { makeHttp, userAgent } from "../../packages/pipeline/src/intake/http.ts";
import { loadIntakeRules } from "../../packages/pipeline/src/intake/prefilter.ts";
import { screen } from "../../packages/pipeline/src/intake/screen.ts";
import { fetchGdelt } from "../../packages/pipeline/src/intake/sources/gdelt.ts";
import type { Article } from "../../packages/pipeline/src/intake/types.ts";

type Copy = { url: string; canonical: string; title: string; published?: string; domain: string };
type TextStatus = { status: string; chars: number; from?: string };
export type Candidate = Copy & {
  id: string;
  language?: string;
  sourceCountry?: string;
  queries: string[];
  copies: Copy[];
  text?: TextStatus;
};
export type Candidates = {
  since: string;
  until: string;
  counts: Record<string, number | string>;
  unique: number;
  dropped: { canonical: string; title: string; reason: string }[];
  candidates: Candidate[];
};

const here = fileURLToPath(new URL(".", import.meta.url));
export const CANDIDATES = join(here, "candidates.json");
export const articleId = (canonical: string) => createHash("sha1").update(canonical).digest("hex").slice(0, 12);

const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
/** --candidates <file> reads and writes another list (a trial run). */
const candidatesFile = option("--candidates") ?? CANDIDATES;
const config = loadIntakeConfig();
const agent = userAgent(config.siteUrl);
const copyOf = (a: Article): Copy => ({ url: a.url, canonical: a.canonical, title: a.title, ...(a.published ? { published: a.published } : {}), domain: a.domain });

async function links(days: number): Promise<void> {
  const gdelt = makeHttp({ userAgent: agent, minIntervalMs: 6_000, retryAfterMs: 20_000, retries: 4 });
  const until = new Date();
  const since = new Date(until.getTime() - days * 86_400_000);
  const words = '("power outage" OR blackout OR "without power" OR "power cut" OR "lost power")';
  const all = [
    ...config.gdelt.queries,
    // The gold set needs titles in other languages; GDELT matches English words in translated articles too.
    { name: "gdelt-us-spanish", query: `${words} sourcecountry:US sourcelang:spanish` },
    { name: "gdelt-ca-french", query: `${words} sourcecountry:CA sourcelang:french` },
  ];
  // --query <name> asks only that one; --window-days <n> asks n days at a time, so one failed request loses one window.
  const only = option("--query");
  const step = Number(option("--window-days") ?? days) * 86_400_000;
  const queries = all
    .filter((q) => !only || q.name === only)
    .flatMap((q) => {
      const parts = [];
      for (let from = since.getTime(); from < until.getTime(); from += step) {
        const to = Math.min(from + step, until.getTime());
        parts.push({ name: step < days * 86_400_000 ? `${q.name} ${new Date(from).toISOString().slice(0, 10)}` : q.name, query: q.query, from: new Date(from), to: new Date(to) });
      }
      return parts;
    });
  const found: Article[] = [];
  const foundBy = new Map<string, Set<string>>();
  const counts: Record<string, number | string> = {};
  // Written after every query, so a run cut short keeps what it found.
  const save = () => {
    const screened = screen(found, new Set(), loadIntakeRules());
    // One article per group (the earliest), in a fixed order (by link hash) so the selection doesn't follow GDELT's.
    const candidates: Candidate[] = screened.groups
      .map((group) => {
        const a = group[0] as Article;
        return {
          id: articleId(a.canonical),
          ...copyOf(a),
          ...(a.language ? { language: a.language } : {}),
          ...(a.sourceCountry ? { sourceCountry: a.sourceCountry } : {}),
          queries: [...(foundBy.get(a.canonical) ?? [])],
          copies: group.slice(1).map(copyOf),
        };
      })
      .sort((a, b) => a.id.localeCompare(b.id));
    const out: Candidates = { since: since.toISOString(), until: until.toISOString(), counts, unique: screened.articles, dropped: screened.drops, candidates };
    writeFileSync(candidatesFile, `${JSON.stringify(out, null, 2)}\n`);
    console.log(`unique ${screened.articles}, dropped ${screened.drops.length}, ${candidates.length} candidates written`);
  };
  for (const q of queries) {
    const started = Date.now();
    try {
      const articles = await fetchGdelt(q.query, q.from, q.to, gdelt, (m) => console.log(`${q.name}: ${m}`));
      counts[q.name] = articles.length;
      for (const a of articles) {
        found.push(a);
        const names = foundBy.get(a.canonical) ?? new Set<string>();
        names.add(q.name.split(" ")[0] as string);
        foundBy.set(a.canonical, names);
      }
    } catch (error) {
      counts[q.name] = `failed: ${(error as Error).message}`;
    }
    console.log(`${q.name}: ${counts[q.name]} in ${Math.round((Date.now() - started) / 1000)} s`);
    save();
  }
}

async function texts(cacheDir: string, only?: Set<string>): Promise<void> {
  // Loaded here so the runner's --links needs neither.
  const { Readability } = await import("@mozilla/readability");
  const { parseHTML } = await import("linkedom");
  mkdirSync(cacheDir, { recursive: true });
  const pages = makeHttp({ userAgent: agent, minIntervalMs: 1_000, retries: 1, timeoutMs: 15_000, maxBytes: 2_000_000 });
  const data = JSON.parse(readFileSync(candidatesFile, "utf8")) as Candidates;

  async function readable(url: string): Promise<{ status: string; body?: string }> {
    try {
      const res = await pages(url, { redirect: "follow" });
      if (!res.ok) return { status: `http ${res.status}` };
      const { document } = parseHTML(await res.text());
      const parsed = new Readability(document as unknown as ConstructorParameters<typeof Readability>[0]).parse();
      const body = (parsed?.textContent ?? "").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n\n").trim();
      return body.length < 300 ? { status: `too short (${body.length})` } : { status: "ok", body };
    } catch (error) {
      return { status: `failed: ${(error as Error).message.slice(0, 80)}` };
    }
  }

  for (const c of data.candidates) {
    if (only && !only.has(c.id)) continue;
    const file = join(cacheDir, `${c.id}.txt`);
    if (existsSync(file)) {
      c.text = { status: "ok", chars: readFileSync(file, "utf8").length, ...(c.text?.from ? { from: c.text.from } : {}) };
      process.stdout.write("=");
      continue;
    }
    let status = "not fetched";
    for (const link of [c, ...c.copies].slice(0, 4)) {
      const got = await readable(link.url);
      status = got.status;
      if (got.body) {
        writeFileSync(file, got.body);
        c.text = { status: "ok", chars: got.body.length, from: link.canonical };
        break;
      }
    }
    if (!existsSync(file)) c.text = { status, chars: 0 };
    process.stdout.write(c.text?.status === "ok" ? "." : "x");
  }
  writeFileSync(candidatesFile, `${JSON.stringify(data, null, 2)}\n`);
  const withText = data.candidates.filter((c) => c.text?.status === "ok").length;
  console.log(`\n${withText} of ${data.candidates.length} candidates have text`);
}

if (isMainModule(import.meta.url)) {
  if (args.includes("--links")) await links(Number(option("--days") ?? "10"));
  else if (option("--texts")) {
    const onlyFile = option("--only");
    const only = onlyFile ? new Set(readFileSync(onlyFile, "utf8").split(/\s+/).filter(Boolean)) : undefined;
    await texts(option("--texts") as string, only);
  } else throw new Error("usage: node spikes/extraction/collect.ts --links [--days 10] | --texts <cache-dir> [--only <file>]");
}
