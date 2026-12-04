// A lead's check, and intake's eaton-leads source (docs/PLAN.md T5.6), with fake pages and a fake availability API.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadReference } from "@oo/schema";
import type { Extraction, LeadLine, QueueItem } from "@oo/schema";
import { loadGazetteer } from "../src/geo/gazetteer.ts";
import type { IntakeConfig } from "../src/intake/config.ts";
import { makeHttp } from "../src/intake/http.ts";
import { FakeLlm } from "../src/intake/llm.ts";
import { loadIntakeRules } from "../src/intake/prefilter.ts";
import { runIntakeDetailed } from "../src/intake/run.ts";
import type { RunDeps } from "../src/intake/run.ts";
import type { HttpGet } from "../src/intake/types.ts";
import { stableJson } from "../src/json.ts";
import { checkLead, leadHttp, slugWords } from "../src/leads/check.ts";
import { EATON_XLSX, LEAD_FLAG, buildLeads, leadStateFile, parseEatonRows, readLeadLines } from "../src/leads/eaton.ts";
import type { Lead, LeadsConfig } from "../src/leads/eaton.ts";
import { readSheet } from "../src/xlsx.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const reference = loadReference(here("../../../data/reference/"));

const LEAD: Lead = {
  key: "0123456789abcdef",
  url: "https://news.example/2016/07/01/bear-causes-power-outage-in-castle-rock",
  date: "2016-07-01",
  agent: "unidentified",
  place: { city: "Castle Rock", region: "CO", country: "US" },
  rows: [312],
};
const page = (html: string, url: string, init: ResponseInit = {}) => {
  const res = new Response(html, { headers: { "content-type": "text/html; charset=utf-8" }, ...init });
  Object.defineProperty(res, "url", { value: url });
  return res;
};
const story = (title: string, extra = "") => `<html><head><title>${title}</title>${extra}</head><body>…</body></html>`;
const noCopy = () => new Response(JSON.stringify({ archived_snapshots: {} }));
const copy = (status: string, timestamp = "20160705120000") => new Response(JSON.stringify({ archived_snapshots: { closest: { available: true, status, timestamp, url: "x" } } }));

/** Fake clients that record every address asked. */
function fakes(pages: (url: string) => Response | Promise<Response>, wayback: (url: string) => Response | Promise<Response> = noCopy) {
  const asked: string[] = [];
  const http = {
    pages: (async (url) => {
      asked.push(url);
      return pages(url);
    }) as HttpGet,
    wayback: (async (url) => {
      asked.push(url);
      return wayback(url);
    }) as HttpGet,
  };
  return { http, asked };
}

test("a 200 page whose title shares a word of the link's slug is live, at its final URL, with its published time", async () => {
  const { http, asked } = fakes((url) => page(story("Bear blamed for Castle Rock outage", '<meta property="article:published_time" content="2016-07-01T15:20:00-06:00">'), `${url}?ref=moved`));
  assert.deepEqual(await checkLead(LEAD, http), { status: "live", url: `${LEAD.url}?ref=moved`, title: "Bear blamed for Castle Rock outage", published: "2016-07-01T21:20:00Z" });
  assert.deepEqual(asked, [LEAD.url], "only the link is asked");
});

test("a redirect to the site's root, or a title sharing no word, goes on to the availability API", async () => {
  for (const pages of [() => page(story("News 9 home"), "https://news.example/"), () => page(story("Weather forecast for the week"), LEAD.url)]) {
    const { http, asked } = fakes(pages);
    const check = await checkLead(LEAD, http);
    assert.equal(check.status, "dead");
    assert.equal(asked.length, 2);
    assert.match(asked[1] ?? "", /^https:\/\/archive\.org\/wayback\/available\?url=.*&timestamp=20160701$/);
  }
});

test("a 404 with no copy is dead; a status-200 capture is archived; a 404 capture isn't", async () => {
  const gone = () => page("not here", LEAD.url, { status: 404 });
  assert.deepEqual(await checkLead(LEAD, fakes(gone).http), { status: "dead", reason: "HTTP 404, and no copy" });
  assert.deepEqual(await checkLead(LEAD, fakes(gone, () => copy("200")).http), {
    status: "archived",
    snapshotUrl: `https://web.archive.org/web/20160705120000/${LEAD.url}`,
    timestamp: "20160705120000",
  });
  assert.equal((await checkLead(LEAD, fakes(gone, () => copy("404")).http)).status, "dead");
});

test("a 403 page without a copy, or a lookup that answers an error, is retry; a 429 lookup says busy", async () => {
  assert.equal((await checkLead(LEAD, fakes(() => page("no", LEAD.url, { status: 403 })).http)).status, "retry");
  const errored = await checkLead(LEAD, fakes(() => page("gone", LEAD.url, { status: 404 }), () => new Response(JSON.stringify({ error: "upstream_error" }))).http);
  assert.equal(errored.status, "retry");
  const busy = await checkLead(LEAD, fakes(() => page("gone", LEAD.url, { status: 404 }), () => new Response("slow down", { status: 429 })).http);
  assert.deepEqual(busy.status === "retry" && busy.busy, true);
});

test("an unknown host with no copy is dead; a dropped connection is retry", async () => {
  const fail = (code: string) => () => {
    throw new Error(`news.example: fetch failed (${code}) after 1 tries`);
  };
  assert.equal((await checkLead(LEAD, fakes(fail("ENOTFOUND")).http)).status, "dead");
  assert.equal((await checkLead(LEAD, fakes(fail("ECONNRESET")).http)).status, "retry");
});

test("makeHttp keeps the final URL after a redirect", async () => {
  const http = makeHttp({
    userAgent: "test",
    retries: 0,
    fetchImpl: async () => {
      const res = new Response("<html></html>", { headers: { "content-type": "text/html" } });
      Object.defineProperty(res, "url", { value: "https://news.example/after-the-redirect" });
      return res;
    },
  });
  assert.equal((await http("https://news.example/before")).url, "https://news.example/after-the-redirect");
});

test("slugWords: the last segment's words of 3 letters or more, without its extension", () => {
  assert.deepEqual(slugWords("http://www.wbko.com/content/news/Monday-morning-power-outage-caused-by-birds.html"), ["monday", "morning", "power", "outage", "caused", "birds"]);
  assert.deepEqual(slugWords("https://example.com/NewsDetail6162.cfm?Id=0"), ["newsdetail"]);
});

// ---- intake with the source ----

const leads = buildLeads(parseEatonRows(EATON_XLSX, reference), { links: [], animal: [] }).leads;
const config = (over: Partial<LeadsConfig> = {}): LeadsConfig => ({
  rights: { decided: "2026-12-03", note: "test" },
  dailyCap: 5,
  archiveShare: 2,
  maxOpenWork: 20,
  maxChecksPerRun: 20,
  ...over,
});
const runConfig = (maxArticlesPerRun = 50): IntakeConfig => ({
  siteUrl: "https://example.org/",
  windowOverlapHours: 1,
  gdelt: { minIntervalSeconds: 5, retryAfterSeconds: 20, queries: [{ name: "gdelt-us", query: "q-us" }] },
  feeds: [],
  extraction: { model: "claude-sonnet-5-5", effort: "low", maxArticlesPerRun, monthlyTokenBudget: 20_000_000 },
});
const NEWS = [{ url: "https://news1.example/story-1", title: "Squirrel knocks out power to 4,000 in Omaha", seendate: "20261204T100000Z", domain: "news1.example", language: "English", sourcecountry: "United States" }];
/** The model's reading: an animal outage with no date (a lead's page may give none), not placed. */
const reading: Extraction = { is_power_outage: true, cause: "animal", agent: "squirrel", date_basis: "none", place: {}, targets: [], fire: false, confidence: 0.8, evidence: [] };
const NOW = new Date("2026-12-04T12:00:00Z");
const window = { since: new Date("2026-12-04T06:00:00Z"), until: new Date("2026-12-04T12:00:00Z"), now: NOW };

/** Every lead's page reads as its story. */
const livePages = () => fakes((url) => page(story(slugWords(url).join(" ") || "Power outage"), url));

function dataDir(openItems = 0): string {
  const dir = mkdtempSync(join(tmpdir(), "oo-leads-"));
  mkdirSync(join(dir, "reference"), { recursive: true });
  for (const name of ["agents", "targets", "countries", "regions"]) writeFileSync(join(dir, "reference", `${name}.json`), readFileSync(here(`../../../data/reference/${name}.json`)));
  mkdirSync(join(dir, "queue"), { recursive: true });
  for (let i = 0; i < openItems; i++) {
    const item: QueueItem = {
      qid: `q-${String(i).padStart(10, "0")}`,
      created: "2026-12-03T00:00:00Z",
      articles: [{ url: `https://open${i}.example/a-story`, canonical: `https://open${i}.example/a-story`, title: `An open card ${i}`, via: "gdelt" }],
      extraction: { ...reading, place: { city: `Town ${i}`, country: "US" } },
      geocode: { confidence: "none", candidates: [] },
      possible_duplicates: [],
      flags: [],
    };
    writeFileSync(join(dir, "queue", `${item.qid}.json`), stableJson(item));
  }
  return dir;
}

function deps(http: ReturnType<typeof fakes>["http"], over: { leads?: Partial<LeadsConfig>; max?: number } = {}): RunDeps & { llm: FakeLlm } {
  return {
    config: runConfig(over.max),
    rules: loadIntakeRules(),
    http: { gdelt: async () => new Response(JSON.stringify({ articles: NEWS })), feeds: async () => new Response("") },
    // The news story is Omaha's; every lead's reading has no date and no place.
    llm: new FakeLlm([{ ...reading, place: { city: "Omaha", region: "NE", country: "US" } }, reading], { repeat: true }),
    ref: reference,
    gazetteer: () => loadGazetteer(here("./fixtures/geonames-mini/"), reference.regions),
    overrides: [],
    fetchText: async () => undefined,
    leads: { deps: { config: config(over.leads), ref: reference, http } },
  };
}
const queueItems = (dir: string): QueueItem[] => readdirSync(join(dir, "queue")).map((f) => JSON.parse(readFileSync(join(dir, "queue", f), "utf8")) as QueueItem);
const linesOf = async (dir: string): Promise<LeadLine[]> => readLeadLines(dir);

test("with 6 open items and nothing waiting, intake reads 5 live leads after the news, flagged lead:eaton, with 5 intake lines", async () => {
  const dir = dataDir(6);
  const { http } = livePages();
  const d = deps(http);
  const { line, report } = await runIntakeDetailed({ ...window, dataDir: dir }, d);
  const lines = await linesOf(dir);
  // The newest 5 leads; lines of one run share their time and sort by their text.
  assert.deepEqual(lines.map((l) => `${l.key} ${l.status}`).sort(), leads.slice(0, 5).map((l) => `${l.key} intake`).sort());
  assert.equal(report.extracted, 6);
  assert.match(d.llm.calls[0]?.user ?? "", /Omaha/, "the news first");
  const leadItems = queueItems(dir).filter((q) => q.articles.some((a) => a.via === "lead"));
  assert.ok(leadItems.length > 0);
  for (const q of leadItems) {
    assert.ok(q.flags.includes(LEAD_FLAG));
    assert.equal(q.extraction.date, undefined, "a reading without a date stays without one");
  }
  assert.deepEqual(line.sources.at(-1), { name: "eaton-leads", articles: 5 });
  assert.deepEqual(line.leads, { checked: 5, live: 5, archived: 0, dead: 0, retry: 0 });

  // A second run that day hands over none: the day's 5 are in.
  const again = await runIntakeDetailed({ ...window, dataDir: dir, now: new Date("2026-12-04T18:00:00Z") }, deps(livePages().http));
  assert.equal(again.line.leads?.checked, 0);
  assert.equal((await linesOf(dir)).length, 5);
});

test("with an archive-only lead waiting, intake leaves 2 of the day's 5 for L: 3 live leads", async () => {
  const dir = dataDir(0);
  const waiting = leads[40] as Lead;
  mkdirSync(join(dir, "leads"), { recursive: true });
  writeFileSync(leadStateFile(dir), `${JSON.stringify({ at: "2026-12-03T00:00:00Z", key: waiting.key, status: "archived", timestamp: "20100101000000" })}\n`);
  await runIntakeDetailed({ ...window, dataDir: dir }, deps(livePages().http));
  assert.equal((await linesOf(dir)).filter((l) => l.status === "intake").length, 3);
});

test("with 20 open items, or no rights entry, no lead is checked; without the entry the run line doesn't list the source", async () => {
  const busy = dataDir(20);
  const { http, asked } = livePages();
  const full = await runIntakeDetailed({ ...window, dataDir: busy }, deps(http));
  assert.deepEqual(asked, []);
  assert.equal(full.line.leads?.checked, 0);
  assert.equal(existsSync(leadStateFile(busy)), false);

  const off = dataDir(0);
  const none = livePages();
  const d = deps(none.http);
  const noRights = { ...d, leads: { deps: { ...d.leads!.deps, config: { ...config(), rights: undefined } } } };
  const run = await runIntakeDetailed({ ...window, dataDir: off }, noRights);
  assert.deepEqual(none.asked, []);
  assert.equal(run.line.sources.some((s) => s.name === "eaton-leads"), false);
  assert.equal(run.line.leads, undefined);
});

test("a lead left unread by maxArticlesPerRun gets no line, and the next run checks it again", async () => {
  const dir = dataDir(0);
  const first = livePages();
  await runIntakeDetailed({ ...window, dataDir: dir }, deps(first.http, { max: 1, leads: { dailyCap: 1 } }));
  assert.deepEqual(await linesOf(dir), [], "the news took the run's one reading");
  const second = livePages();
  await runIntakeDetailed({ ...window, dataDir: dir, now: new Date("2026-12-04T13:00:00Z") }, deps(second.http, { leads: { dailyCap: 1 } }));
  assert.deepEqual(second.asked, [leads[0]?.url], "checked again");
  assert.deepEqual((await linesOf(dir)).map((l) => l.status), ["intake"]);
});

test("archived, dead and retried leads get their lines; a third retry is the end; a --dry-run writes none", async () => {
  const dir = dataDir(0);
  const gone = fakes((url) => page("gone", url, { status: 404 }), (u) => (u.includes(encodeURIComponent(leads[0]!.url)) ? copy("200") : noCopy()));
  await runIntakeDetailed({ ...window, dataDir: dir }, deps(gone.http, { leads: { maxChecksPerRun: 3 } }));
  const states = new Map((await linesOf(dir)).map((l) => [l.key, l.status]));
  assert.deepEqual(leads.slice(0, 3).map((l) => states.get(l.key)), ["archived", "dead", "dead"]);

  const retried = dataDir(0);
  for (const hour of ["13", "14", "15"]) {
    await runIntakeDetailed({ ...window, dataDir: retried, now: new Date(`2026-12-04T${hour}:00:00Z`) }, deps(fakes((url) => page("no", url, { status: 503 })).http, { leads: { maxChecksPerRun: 1 } }));
  }
  assert.deepEqual((await linesOf(retried)).map((l) => l.status), ["retry", "retry", "dead"]);

  const dry = dataDir(0);
  await runIntakeDetailed({ ...window, dataDir: dry, dryRun: true }, deps(livePages().http));
  assert.equal(existsSync(leadStateFile(dry)), false);
});

test("no file the run writes holds the rows' Cause or Description", async () => {
  const dir = dataDir(0);
  await runIntakeDetailed({ ...window, dataDir: dir }, deps(livePages().http));
  const handed = new Set(leads.slice(0, 5).flatMap((l) => l.rows));
  const texts = readSheet(readFileSync(EATON_XLSX), "Eaton Import")
    .filter((r) => handed.has(r.row))
    .flatMap((r) => [r.cells[1], r.cells[9]])
    .filter((t): t is string => typeof t === "string" && t.length >= 12);
  assert.ok(texts.length > 0);
  const written = ["queue", "rejected", "runs", "leads"].flatMap((sub) =>
    existsSync(join(dir, sub)) ? readdirSync(join(dir, sub), { recursive: true, encoding: "utf8" }).filter((f) => /\.jsonl?$/.test(f)).map((f) => readFileSync(join(dir, sub, f), "utf8")) : [],
  );
  for (const t of texts) for (const w of written) assert.equal(w.includes(t), false, `"${t.slice(0, 40)}…" was written`);
});

test("leadHttp fetches through T4.4b's guard: a link resolving to a private address is refused, never fetched, and dead", async () => {
  let hits = 0;
  const server = createServer((req, res) => {
    hits++;
    if (req.url === "/old") {
      res.writeHead(301, { location: "/2016/07/01/bear-causes-power-outage-in-castle-rock" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(story("Bear causes Castle Rock power outage"));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
  const port = (server.address() as AddressInfo).port;
  try {
    const lead = { ...LEAD, url: `http://news.example:${port}/2016/07/01/bear-causes-power-outage-in-castle-rock` };
    const lookups: string[] = [];
    const wayback: HttpGet = async (url) => {
      lookups.push(url);
      return noCopy();
    };
    const toLoopback = { resolve: async () => [{ address: "127.0.0.1", family: 4 }] };
    const refused = await checkLead(lead, { pages: leadHttp("test", toLoopback).pages, wayback });
    assert.equal(refused.status, "dead");
    assert.match(refused.status === "dead" ? refused.reason : "", /refused: news\.example resolves to 127\.0\.0\.1, which isn't a public address/);
    assert.equal(hits, 0, "never fetched");
    assert.deepEqual(lookups, [], "nor looked up");
    const written = await checkLead({ ...lead, url: `http://127.0.0.1:${port}/2016/07/01/bear-causes-power-outage-in-castle-rock` }, { pages: leadHttp("test").pages, wayback });
    assert.equal(written.status, "dead", "an address written in the link");
    assert.equal(hits, 0);

    // The same server allowed (a test's resolver and rule): the guard follows the redirect and keeps the final URL.
    const allowed = leadHttp("test", { ...toLoopback, allowed: () => true });
    const live = await checkLead({ ...lead, url: `http://news.example:${port}/old` }, { pages: allowed.pages, wayback });
    assert.deepEqual(live, { status: "live", url: `http://news.example:${port}/2016/07/01/bear-causes-power-outage-in-castle-rock`, title: "Bear causes Castle Rock power outage" });
    assert.equal(hits, 2);
  } finally {
    server.close();
  }
});
