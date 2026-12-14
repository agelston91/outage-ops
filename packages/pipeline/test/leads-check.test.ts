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
import { intake, runIntakeDetailed } from "../src/intake/run.ts";
import type { RunDeps } from "../src/intake/run.ts";
import type { HttpGet } from "../src/intake/types.ts";
import { stableJson } from "../src/json.ts";
import { checkLead, leadHttp, slugWords } from "../src/leads/check.ts";
import { EATON_XLSX, LEAD_FLAG, buildLeads, leadStateFile, loadLeadsConfig, parseEatonRows, readLeadLines } from "../src/leads/eaton.ts";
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
/** archive.org's own errors, and the control lookup a refused one is checked with. */
const apiError = (code: string, message: string) => () => new Response(JSON.stringify({ archived_snapshots: {}, error: { code, message } }));
const refused = apiError("upstream_error", "query failed with status_code=403");
const timedOut = apiError("timeout", "client timeout at 5.0 seconds");
const isControl = (u: string) => u.includes(encodeURIComponent("https://example.com/"));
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

test("a 403 page without a copy is retry; a lookup that answers an error, a 5xx or a 429 is unanswered, the 429 busy", async () => {
  assert.deepEqual(await checkLead(LEAD, fakes(() => page("no", LEAD.url, { status: 403 })).http), { status: "retry", reason: "HTTP 403, and no copy" });
  const gone = () => page("gone", LEAD.url, { status: 404 });
  assert.deepEqual(await checkLead(LEAD, fakes(gone, () => new Response("down", { status: 503 })).http), { status: "unanswered", reason: "the availability API didn't answer" });
  // archive.org's own errors are answers from it, while the control lookup works: still nothing known of the page.
  for (const answer of [() => new Response(JSON.stringify({ error: "upstream_error" })), timedOut, () => new Response("bad request", { status: 400 })]) {
    assert.deepEqual(await checkLead(LEAD, fakes(gone, (u) => (isControl(u) ? copy("200") : answer())).http), { status: "unanswered", reason: "the availability API answered with an error", answered: true });
    assert.deepEqual(await checkLead(LEAD, fakes(gone, answer).http), { status: "unanswered", reason: "the availability API's lookups aren't working", down: true });
  }
  const busy = await checkLead(LEAD, fakes(gone, () => new Response("slow down", { status: 429 })).http);
  assert.deepEqual(busy, { status: "unanswered", reason: "the availability API answered 429", busy: true });
});

test("a refused lookup (upstream_error, 403) leaves the page to decide, once the control lookup works; with that failing too, nothing is known", async () => {
  const works = (u: string) => (isControl(u) ? copy("200", "20200101231047") : refused());
  const gone = fakes(() => page("gone", LEAD.url, { status: 404 }), works);
  // A refusal is never final on one run: it is a retry, and only a third makes the lead dead.
  assert.deepEqual(await checkLead(LEAD, gone.http), { status: "retry", reason: "HTTP 404, and the Wayback Machine excludes it" });
  assert.equal(gone.asked.filter(isControl).length, 1);
  assert.equal(gone.asked.filter((u) => u.includes("archive.org") && !isControl(u)).length, 3, "refused three times, not once");
  assert.deepEqual(await checkLead(LEAD, fakes(() => page("no", LEAD.url, { status: 403 }), works).http), { status: "retry", reason: "HTTP 403, and the Wayback Machine excludes it" });
  assert.equal((await checkLead(LEAD, fakes(() => page(story("Bear blamed for Castle Rock outage"), LEAD.url), works).http)).status, "live", "a live page is never looked up");
  // Refused, then met with silence: archive.org has answered, so it isn't silence.
  let tries = 0;
  const thenDown = (u: string) => (isControl(u) ? copy("200") : ++tries === 1 ? refused() : new Response("down", { status: 503 }));
  assert.deepEqual(await checkLead(LEAD, fakes(() => page("gone", LEAD.url, { status: 404 }), thenDown).http), { status: "unanswered", reason: "the availability API answered with an error", answered: true });
  // Refused once, then found: the copy counts.
  let asked = 0;
  const once = (u: string) => (isControl(u) || ++asked > 1 ? copy("200") : refused());
  assert.equal((await checkLead(LEAD, fakes(() => page("gone", LEAD.url, { status: 404 }), once).http)).status, "archived");
  // Dead is for good, so a general refusal must not say it.
  assert.deepEqual(await checkLead(LEAD, fakes(() => page("gone", LEAD.url, { status: 404 }), refused).http), { status: "unanswered", reason: "the availability API's lookups aren't working", down: true });
  const busy = (u: string) => (isControl(u) ? new Response("slow down", { status: 429 }) : refused());
  assert.equal((await checkLead(LEAD, fakes(() => page("gone", LEAD.url, { status: 404 }), busy).http) as { busy?: true }).busy, true);
});

test("page text: character references beyond Unicode don't throw, hex ones are read; a published time without a year is none", async () => {
  const title = "Bear causes power outage in Castle Rock &#x2014; &#99999999; &#55296;";
  const live = await checkLead(LEAD, fakes(() => page(story(title, '<meta property="article:published_time" content="July 1">'), LEAD.url)).http);
  assert.deepEqual(live, { status: "live", url: LEAD.url, title: "Bear causes power outage in Castle Rock — &#99999999; &#55296;" });
});

test("an unknown host with no copy is dead; a dropped connection is retry", async () => {
  const fail = (code: string) => () => {
    throw new Error(`news.example: fetch failed (${code}) after 1 tries`);
  };
  assert.equal((await checkLead(LEAD, fakes(fail("ENOTFOUND")).http)).status, "dead");
  assert.equal((await checkLead(LEAD, fakes(fail("ECONNRESET")).http)).status, "retry");
  // The reasons are fixed words: no host, no address, no library's message.
  assert.deepEqual(await checkLead(LEAD, fakes(fail("ECONNRESET")).http), { status: "retry", reason: "the page couldn't be fetched, and no copy" });
  assert.deepEqual(await checkLead(LEAD, fakes(fail("ENOTFOUND")).http), { status: "dead", reason: "unknown host, and no copy" });
});

test("a link that ends at the Wayback Machine isn't live: the lookup decides", async () => {
  const { http, asked } = fakes(() => page(story("Bear causes power outage in Castle Rock"), `https://web.archive.org/web/2016/${LEAD.url}`));
  assert.deepEqual(await checkLead(LEAD, http), { status: "dead", reason: "the link leads to the Wayback Machine, and no copy" });
  assert.equal(asked.length, 2);
  const direct = fakes(() => assert.fail("a Wayback link is never opened"));
  assert.equal((await checkLead({ ...LEAD, url: `http://web.archive.org/web/2016/${LEAD.url}` }, direct.http)).status, "dead");
  assert.equal(direct.asked.length, 1, "only the lookup");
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
  assert.deepEqual(line.leads, { checked: 5, live: 5, archived: 0, dead: 0, retry: 0, unanswered: 0, unread: 0 });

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

test("no file the run writes holds a checked lead's Cause, Description, affected or Duration; none outside the queue holds its link or host", async () => {
  const dir = dataDir(0);
  // Five live leads, then some dead and some with a copy: every kind of line.
  let n = 0;
  const mixed = fakes(
    (url) => (++n <= 5 ? page(story(slugWords(url).join(" ") || "Power outage"), url) : page("gone", url, { status: n % 2 ? 404 : 503 })),
    (u) => (u.length % 2 ? copy("200") : noCopy()),
  );
  await runIntakeDetailed({ ...window, dataDir: dir }, deps(mixed.http, { leads: { dailyCap: 5 } }));
  const lines = await linesOf(dir);
  const checked = new Set([...lines.map((l) => l.key), ...leads.slice(0, 5).map((l) => l.key)]);
  const theirs = leads.filter((l) => checked.has(l.key));
  const rows = new Set(theirs.flatMap((l) => l.rows));
  const cells = readSheet(readFileSync(EATON_XLSX), "Eaton Import").filter((r) => rows.has(r.row));
  const texts = cells.flatMap((r) => [r.cells[1], r.cells[9]]).filter((t): t is string => typeof t === "string" && t.length >= 12);
  const numbers = cells.flatMap((r) => [r.cells[7], r.cells[8]]).filter((t): t is string => typeof t === "string" && Number(t) >= 100);
  assert.ok(texts.length > 0 && numbers.length > 0);
  const files = (subs: string[]) =>
    subs.flatMap((sub) => (existsSync(join(dir, sub)) ? readdirSync(join(dir, sub), { recursive: true, encoding: "utf8" }).filter((f) => /\.jsonl?$/.test(f)).map((f) => readFileSync(join(dir, sub, f), "utf8")) : []));
  const written = files(["queue", "rejected", "runs", "leads"]);
  for (const t of texts) for (const w of written) assert.equal(w.includes(t), false, `"${t.slice(0, 40)}…" was written`);
  // affected and Duration as whole JSON values (customers or minutes).
  // (Not the run line: its token counts are numbers too.)
  for (const v of numbers) for (const w of files(["queue", "rejected", "leads"])) assert.equal(new RegExp(`[:\\[,]\\s*${Number(v)}[,\\]}\\s]`).test(w.replace(/"[^"]*"/g, '""')), false, `the value ${v} was written`);
  const notQueue = files(["rejected", "runs", "leads"]);
  for (const l of theirs.filter((x) => !leads.slice(0, 5).includes(x))) {
    const host = new URL(l.url).hostname.replace(/^www\./, "");
    for (const w of notQueue) assert.equal(w.includes(host), false, `${host} reached a file outside the queue`);
  }
});

test("a lookup the API doesn't answer (a 503, a timeout) writes no line and costs no strike: the lead is checked next run", async () => {
  for (const failing of [() => new Response("down", { status: 503 }), () => Promise.reject(new Error("archive.org: timed out after 1 tries"))]) {
    const dir = dataDir(0);
    const first = fakes((url) => page("gone", url, { status: 404 }), failing);
    const run = await runIntakeDetailed({ ...window, dataDir: dir }, deps(first.http, { leads: { maxChecksPerRun: 2 } }));
    assert.deepEqual(await linesOf(dir), [], "nothing known, nothing written");
    assert.equal(run.line.leads?.unanswered, 2);
    // The next runs check the others first (F4), and keep a quarter of their checks for coming back to these.
    const second = fakes((url) => page("gone", url, { status: 404 }));
    await runIntakeDetailed({ ...window, dataDir: dir, now: new Date("2026-12-04T13:00:00Z") }, deps(second.http, { leads: { maxChecksPerRun: 1 } }));
    assert.deepEqual(second.asked[0], leads[2]?.url);
    const third = fakes((url) => page("gone", url, { status: 404 }));
    await runIntakeDetailed({ ...window, dataDir: dir, now: new Date("2026-12-04T14:00:00Z") }, deps(third.http, { leads: { maxChecksPerRun: 4 } }));
    assert.deepEqual(third.asked.filter((u) => !u.includes("archive.org")), [...leads.slice(3, 6), leads[0]!].map((l) => l.url), "checked again, with no strike");
    const states = new Map((await linesOf(dir)).map((l) => [l.key, l.status]));
    assert.deepEqual([states.get(leads[0]!.key), states.get(leads[1]!.key), states.get(leads[2]!.key)], ["dead", undefined, "dead"]);
  }
});

test("3 unanswered lookups in a row end the checks; a 429 ends them at once; one lead that never gets an answer doesn't stop the rest", async () => {
  const three = dataDir(0);
  const down = fakes((url) => page("gone", url, { status: 404 }), () => new Response("down", { status: 502 }));
  const r1 = await runIntakeDetailed({ ...window, dataDir: three }, deps(down.http));
  assert.equal(r1.line.leads?.checked, 3);
  assert.match(r1.line.leads?.stopped ?? "", /didn't answer 3 lookups in a row/);

  const busy = dataDir(0);
  const slow = fakes((url) => page("gone", url, { status: 404 }), () => new Response("slow down", { status: 429 }));
  const r2 = await runIntakeDetailed({ ...window, dataDir: busy }, deps(slow.http));
  assert.equal(r2.line.leads?.checked, 1);
  assert.match(r2.line.leads?.stopped ?? "", /429/);
  assert.equal(existsSync(leadStateFile(busy)), false);

  const one = dataDir(0);
  const first = encodeURIComponent(leads[0]!.url);
  const odd = fakes((url) => page("gone", url, { status: 404 }), (u) => (u.includes(first) ? new Response("down", { status: 503 }) : noCopy()));
  await runIntakeDetailed({ ...window, dataDir: one }, deps(odd.http, { leads: { maxChecksPerRun: 4 } }));
  const states = new Map((await linesOf(one)).map((l) => [l.key, l.status]));
  assert.equal(states.has(leads[0]!.key), false);
  assert.deepEqual(leads.slice(1, 4).map((l) => states.get(l.key)), ["dead", "dead", "dead"]);
});

test("error answers never end the checks, and the summary counts them; lookups broken for everyone do", async () => {
  const gone = (url: string) => page("gone", url, { status: 404 });
  const slow = () => {
    const f = fakes(gone, (u) => (isControl(u) ? copy("200") : timedOut()));
    return { ...f, controls: () => f.asked.filter(isControl).length };
  };
  const dir = dataDir(0);
  const first = slow();
  const run = await runIntakeDetailed({ ...window, dataDir: dir }, deps(first.http, { leads: { maxChecksPerRun: 5 } }));
  assert.deepEqual([run.line.leads?.checked, run.line.leads?.unanswered, run.line.leads?.stopped], [5, 5, "maxChecksPerRun (5)"]);
  assert.equal(first.controls(), 1, "the control is asked at the run's first error only");
  assert.equal(existsSync(leadStateFile(dir)), false, "nothing is known, so nothing is written");

  const printed: string[] = [];
  await intake(["--since", "6h"], { ...deps(slow().http, { leads: { maxChecksPerRun: 5 } }), dataDir: dataDir(0), now: NOW, print: (l) => printed.push(l) });
  assert.match(printed.find((l) => l.startsWith("Leads (")) ?? "", /checked 5: .*; 0 to try again; 5 without an answer from the availability API\. Stopped: maxChecksPerRun \(5\)\.$/);

  // Refused leads are settled on their pages, with the control up; with it down, the first ends the checks.
  const up = dataDir(0);
  const settled = await runIntakeDetailed({ ...window, dataDir: up }, deps(fakes(gone, (u) => (isControl(u) ? copy("200") : refused())).http, { leads: { maxChecksPerRun: 5 } }));
  assert.deepEqual([settled.line.leads?.retry, settled.line.leads?.dead, settled.line.leads?.unanswered], [5, 0, 0]);
  for (const answer of [refused, timedOut, () => new Response("Forbidden", { status: 403 })]) {
    const down = dataDir(0);
    const broken = await runIntakeDetailed({ ...window, dataDir: down }, deps(fakes(gone, answer).http));
    assert.deepEqual([broken.line.leads?.checked, broken.line.leads?.stopped], [1, "the availability API's lookups aren't working"]);
    assert.equal(existsSync(leadStateFile(down)), false);
  }
});

test("leads that never get an answer can't fill every run, however many there are, nor after a run with no room", async () => {
  const dir = dataDir(0);
  const stuck = new Set(leads.slice(0, 24).map((l) => encodeURIComponent(l.url)));
  const http = () => fakes((url) => page("gone", url, { status: 404 }), (u) => ([...stuck].some((s) => u.includes(`url=${s}&`)) ? timedOut() : isControl(u) ? copy("200") : noCopy()));
  const run = async (hour: number, over: Partial<LeadsConfig> = {}) => {
    const { line } = await runIntakeDetailed({ ...window, dataDir: dir, now: new Date(`2026-12-04T${hour}:00:00Z`) }, deps(http().http, { leads: { maxChecksPerRun: 12, ...over } }));
    return [line.leads?.dead, line.leads?.unanswered];
  };
  assert.deepEqual(await run(12), [0, 12], "the newest twelve");
  assert.deepEqual(await run(13, { dailyCap: 0 }), [0, 0], "no room");
  assert.deepEqual(await run(14), [0, 12], "nine more, and three of the first again");
  assert.deepEqual(await run(15), [6, 6], "the last three, six others, and three again");
  assert.deepEqual(await run(16), [9, 3], "from here on nine others, and three of the stuck ones");
  assert.deepEqual(await run(17), [9, 3]);
});

test("L's releases today count toward the share kept for them: 2 released and a copy waiting leave 3", async () => {
  const dir = dataDir(0);
  mkdirSync(join(dir, "leads"), { recursive: true });
  const line = (i: number, status: string, at: string, timestamp?: string) => JSON.stringify({ at, key: leads[i]!.key, status, ...(timestamp ? { timestamp } : {}) });
  writeFileSync(
    leadStateFile(dir),
    [line(30, "released", "2026-12-04T08:00:00Z", "20100101000000"), line(31, "released", "2026-12-04T09:00:00Z", "20100101000000"), line(40, "archived", "2026-12-03T00:00:00Z", "20100101000000")].join("\n") + "\n",
  );
  await runIntakeDetailed({ ...window, dataDir: dir }, deps(livePages().http));
  assert.equal((await linesOf(dir)).filter((l) => l.status === "intake").length, 3);
});

test("a missing config/leads.json turns the leads off; a broken one costs the leads, listed with its error, never the run", async () => {
  const dir = dataDir(0);
  const { http, asked } = livePages();
  const base = deps(http);
  const missing = { ...base, leads: { deps: { ...base.leads!.deps, config: () => loadLeadsConfig(join(dir, "no-such.json")) } } };
  const off = await runIntakeDetailed({ ...window, dataDir: dir }, missing);
  assert.deepEqual(asked, []);
  assert.equal(off.line.sources.some((s) => s.name === "eaton-leads"), false);
  assert.equal(off.report.extracted, 1, "the news is read");

  const bad = join(dir, "leads-bad.json");
  writeFileSync(bad, JSON.stringify({ dailyCap: "five" }));
  const broken = { ...base, leads: { deps: { ...base.leads!.deps, config: () => loadLeadsConfig(bad) } } };
  const run = await runIntakeDetailed({ ...window, dataDir: dataDir(0) }, broken);
  const source = run.line.sources.find((s) => s.name === "eaton-leads");
  assert.match(source?.error ?? "", /leads-bad\.json: dailyCap: /);
  assert.equal(run.report.extracted, 1);
});

test("leadHttp fetches through T4.4b's guard: a refused address is never fetched, but the API is still asked", async () => {
  let hits = 0;
  const server = createServer((req, res) => {
    hits++;
    if (req.url === "/old") {
      res.writeHead(301, { location: "/2016/07/01/bear-causes-power-outage-in-castle-rock" });
      res.end();
      return;
    }
    if (req.url === "/to-private") {
      res.writeHead(302, { location: "http://10.0.0.1/2016/07/01/bear-causes-power-outage-in-castle-rock" });
      res.end();
      return;
    }
    if (req.url === "/to-wayback") {
      res.writeHead(302, { location: "https://web.archive.org/web/2016/http://news.example/bear" });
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
    let lookups = 0;
    const wayback = (answer: () => Response): HttpGet => async () => {
      lookups++;
      return answer();
    };
    const toLoopback = { resolve: async () => [{ address: "127.0.0.1", family: 4 }] };
    assert.deepEqual(await checkLead(lead, { pages: leadHttp("test", toLoopback).pages, wayback: wayback(noCopy) }), { status: "dead", reason: "refused address, and no copy" });
    assert.equal(hits, 0, "never fetched");
    assert.equal(lookups, 1, "the API is asked once");
    assert.equal((await checkLead(lead, { pages: leadHttp("test", toLoopback).pages, wayback: wayback(() => copy("200")) })).status, "archived", "a copy makes it archived");
    const written = await checkLead({ ...lead, url: `http://127.0.0.1:${port}/2016/07/01/bear-causes-power-outage-in-castle-rock` }, { pages: leadHttp("test").pages, wayback: wayback(noCopy) });
    assert.deepEqual(written, { status: "dead", reason: "refused address, and no copy" }, "an address written in the link");
    assert.equal(hits, 0);

    // The loopback server allowed (a test's rule), 10.0.0.1 not: a redirect there is refused at the redirect.
    const onlyLoopback = leadHttp("test", { ...toLoopback, allowed: (a) => a === "127.0.0.1" });
    assert.deepEqual(await checkLead({ ...lead, url: `http://news.example:${port}/to-private` }, { pages: onlyLoopback.pages, wayback: wayback(noCopy) }), { status: "dead", reason: "refused address, and no copy" });
    assert.equal(hits, 1, "only the redirect itself");
    // A redirect into the Wayback Machine isn't followed: the lookup decides.
    assert.deepEqual(await checkLead({ ...lead, url: `http://news.example:${port}/to-wayback` }, { pages: onlyLoopback.pages, wayback: wayback(noCopy) }), { status: "dead", reason: "the link leads to the Wayback Machine, and no copy" });
    assert.equal(hits, 2);
    // And followed through its own redirect to the story, the final URL kept.
    const live = await checkLead({ ...lead, url: `http://news.example:${port}/old` }, { pages: onlyLoopback.pages, wayback: wayback(noCopy) });
    assert.deepEqual(live, { status: "live", url: `http://news.example:${port}/2016/07/01/bear-causes-power-outage-in-castle-rock`, title: "Bear causes Castle Rock power outage" });
    assert.equal(hits, 4);
  } finally {
    server.close();
  }
});

test("leads whose lookup got no answer go last in the next run, so three that never get one can't stop every run's checks", async () => {
  const dir = dataDir(0);
  const stuck = new Set(leads.slice(0, 3).map((l) => encodeURIComponent(l.url)));
  const answer = (u: string) => ([...stuck].some((s) => u.includes(s)) ? new Response("down", { status: 503 }) : noCopy());
  const first = fakes((url) => page("gone", url, { status: 404 }), answer);
  const r1 = await runIntakeDetailed({ ...window, dataDir: dir }, deps(first.http, { leads: { maxChecksPerRun: 4 } }));
  assert.deepEqual(r1.line.leads?.unansweredKeys, leads.slice(0, 3).map((l) => l.key));
  assert.match(r1.line.leads?.stopped ?? "", /3 lookups in a row/);
  const second = fakes((url) => page("gone", url, { status: 404 }), answer);
  const r2 = await runIntakeDetailed({ ...window, dataDir: dir, now: new Date("2026-12-04T13:00:00Z") }, deps(second.http, { leads: { maxChecksPerRun: 4 } }));
  assert.deepEqual(second.asked.filter((u) => !u.includes("archive.org")), [...leads.slice(3, 6), leads[0]!].map((l) => l.url), "the others first, then a quarter of the checks for the unanswered");
  assert.equal(r2.line.leads?.dead, 3);
});
