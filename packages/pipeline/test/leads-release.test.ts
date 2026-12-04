// The desk's L (docs/PLAN.md T5.6): an archive-only lead released as a stub card, with a fake copy.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { QueueItemSchema, loadReference } from "@oo/schema";
import type { QueueItem } from "@oo/schema";
import { loadGazetteer } from "../src/geo/gazetteer.ts";
import type { HttpGet } from "../src/intake/types.ts";
import { EATON_XLSX, buildLeads, leadStateFile, leadStubDir, parseEatonRows, readLeadLines } from "../src/leads/eaton.ts";
import type { LeadsConfig } from "../src/leads/eaton.ts";
import { checkLead, leadHttp } from "../src/leads/check.ts";
import { COPY_FAULTS, releaseArchived, sessionRelease, titleFromLink } from "../src/leads/release.ts";
import type { ReleaseDeps } from "../src/leads/release.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const reference = loadReference(here("../../../data/reference/"));
const gazetteer = loadGazetteer(here("./fixtures/geonames-mini/"), reference.regions);
const leads = buildLeads(parseEatonRows(EATON_XLSX, reference), { links: [], animal: [] }).leads;
const NOW = new Date("2026-12-04T15:00:00Z");
const waiting = leads[0]!;

function dataDir(lines: object[]): string {
  const dir = mkdtempSync(join(tmpdir(), "oo-release-"));
  mkdirSync(join(dir, "reference"), { recursive: true });
  for (const name of ["agents", "targets", "countries", "regions"]) writeFileSync(join(dir, "reference", `${name}.json`), readFileSync(here(`../../../data/reference/${name}.json`)));
  mkdirSync(join(dir, "leads"), { recursive: true });
  writeFileSync(leadStateFile(dir), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  return dir;
}
const archived = (timestamp = "20100101000000") => ({ at: "2026-12-03T00:00:00Z", key: waiting.key, status: "archived", timestamp });
const config = (over: Partial<LeadsConfig> = {}): LeadsConfig => ({ rights: { decided: "2026-12-03", note: "test" }, dailyCap: 5, archiveShare: 2, maxOpenWork: 20, maxChecksPerRun: 20, ...over });
function deps(status: number, over: Partial<LeadsConfig> = {}): ReleaseDeps & { asked: string[] } {
  const asked: string[] = [];
  const pages: HttpGet = async (url) => {
    asked.push(url);
    return new Response("<html>the copy</html>", { status, headers: { "content-type": "text/html" } });
  };
  return { config: config(over), ref: reference, http: { pages, wayback: async () => assert.fail("no lookup") }, gazetteer: () => gazetteer, overrides: [], asked };
}

test("L with a waiting lead and a 200 copy writes a stub that passes QueueItemSchema, and a released line", async () => {
  const dir = dataDir([archived()]);
  const d = deps(200);
  const out = await releaseArchived({ dataDir: dir, now: NOW }, d);
  assert.ok(!("held" in out));
  const item = out as QueueItem;
  const copy = `https://web.archive.org/web/20100101000000/${waiting.url}`;
  assert.deepEqual(d.asked, [copy], "the copy, once, over https");
  const file = join(leadStubDir(dir), `${item.qid}.json`);
  assert.deepEqual(QueueItemSchema.parse(JSON.parse(readFileSync(file, "utf8"))), item);
  assert.deepEqual(item.articles, [
    { url: waiting.url, canonical: item.articles[0]!.canonical, title: titleFromLink(waiting.url), publisher: item.articles[0]!.publisher, via: "lead", archive: { status: "Y", url: copy, checked: "2026-12-04T15:00:00Z" } },
  ]);
  assert.equal(item.articles[0]?.published, undefined);
  for (const flag of ["lead:eaton", "lead_unread", "lead_archive_only", "title_from_link", "lead_date_mismatch"]) assert.ok(item.flags.includes(flag), flag);
  assert.deepEqual(
    { date: item.extraction.date, basis: item.extraction.date_basis, agent: item.extraction.agent, cause: item.extraction.cause, place: item.extraction.place, confidence: item.extraction.confidence },
    { date: waiting.date, basis: "none", agent: waiting.agent, cause: "animal", place: waiting.place, confidence: 0 },
  );
  assert.equal("customers" in item.extraction || "duration_min" in item.extraction, false, "no counts");
  assert.deepEqual(item.extraction.evidence, []);
  const lines = await readLeadLines(dir);
  assert.deepEqual(lines.at(-1), { at: "2026-12-04T15:00:00Z", key: waiting.key, status: "released", timestamp: "20100101000000" });
  // Nothing of the row in the state line: no date, place or agent.
  const state = readFileSync(leadStateFile(dir), "utf8");
  for (const fact of [waiting.date, waiting.place.city as string, waiting.url]) assert.equal(state.includes(fact), false, fact);
});

test("a copy within 30 days of the row isn't flagged as a mismatch", async () => {
  const day = waiting.date.replaceAll("-", "");
  const dir = dataDir([archived(`${day}120000`)]);
  const out = (await releaseArchived({ dataDir: dir, now: NOW }, deps(200))) as QueueItem;
  assert.equal(out.flags.includes("lead_date_mismatch"), false);
});

test("a 429 copy releases nothing and says why; a 404 copy marks the lead dead", async () => {
  const busy = dataDir([archived()]);
  assert.deepEqual(await releaseArchived({ dataDir: busy, now: NOW }, deps(429)), { held: "web.archive.org answered HTTP 429: this lead waits, and L takes the next", key: waiting.key });
  assert.equal(existsSync(leadStubDir(busy)), false);
  assert.equal((await readLeadLines(busy)).length, 1);

  const gone = dataDir([archived()]);
  assert.match(((await releaseArchived({ dataDir: gone, now: NOW }, deps(404))) as { held: string }).held, /gone \(HTTP 404\).*dead/);
  assert.equal((await readLeadLines(gone)).at(-1)?.status, "dead");
});

test("with the day's 5 leads in, or no rights entry, or nothing waiting, L refuses", async () => {
  const today = [0, 1, 2, 3, 4].map((i) => ({ at: `2026-12-04T0${i}:00:00Z`, key: leads[i + 1]!.key, status: "intake" }));
  const full = dataDir([archived(), ...today]);
  assert.match(((await releaseArchived({ dataDir: full, now: NOW }, deps(200))) as { held: string }).held, /today's 5 leads are in/);
  assert.match(((await releaseArchived({ dataDir: dataDir([archived()]), now: NOW }, deps(200, { rights: undefined }))) as { held: string }).held, /no rights entry/);
  assert.match(((await releaseArchived({ dataDir: dataDir([]), now: NOW }, deps(200))) as { held: string }).held, /no archive-only lead is waiting/);
  assert.equal(readdirSync(full).includes("queue"), false);
});

test("titleFromLink makes a headline from the link's words", () => {
  assert.equal(titleFromLink("http://www.wbko.com/content/news/Monday-morning-power-outage-caused-by-birds-437761553.html"), "Monday morning power outage caused by birds");
  assert.equal(titleFromLink("http://www.keloland.com/NewsDetail6162.cfm?Id=0,71841"), "keloland.com");
});

test("a copy that won't open is passed over for the session: with two waiting, the next press releases the second", async () => {
  const second = leads[1]!;
  const dir = dataDir([archived(), { at: "2026-12-03T00:00:00Z", key: second.key, status: "archived", timestamp: "20100101000000" }]);
  const opened: string[] = [];
  const d = deps(200);
  const pages: HttpGet = async (url) => {
    opened.push(url);
    return new Response("no", { status: url.includes(waiting.url) ? 403 : 200, headers: { "content-type": "text/html" } });
  };
  const press = sessionRelease((skip) => releaseArchived({ dataDir: dir, now: NOW, skip }, { ...d, http: { ...d.http, pages } }));
  assert.match(((await press()) as { held: string }).held, /HTTP 403: this lead waits, and L takes the next/);
  const out = (await press()) as QueueItem;
  assert.equal(out.articles[0]?.url, second.url);
  assert.equal(opened.length, 2, "each press opens one copy, once");
  assert.equal((await readLeadLines(dir)).some((l) => l.status === "dead"), false);
});

test("with every waiting copy held, L says so and marks no lead dead", async () => {
  const dir = dataDir([archived()]);
  const press = sessionRelease((skip) => releaseArchived({ dataDir: dir, now: NOW, skip }, deps(403)));
  await press();
  assert.deepEqual(await press(), { held: "every waiting copy (1) was held in this desk session: restart the desk to try them again" });
  assert.deepEqual((await readLeadLines(dir)).map((l) => l.status), ["archived"]);
});

test("a copy too large, or one that redirects too often, is a fault of the capture: the lead is dead, with a fixed reason", async () => {
  for (const [message, reason] of [
    ["web.archive.org: larger than 2000000 bytes", COPY_FAULTS.tooLarge],
    ["web.archive.org: more than 5 redirects", COPY_FAULTS.redirects],
  ] as const) {
    const dir = dataDir([archived()]);
    const d = deps(200);
    const pages: HttpGet = async () => {
      throw new Error(message);
    };
    await releaseArchived({ dataDir: dir, now: NOW }, { ...d, http: { ...d.http, pages } });
    assert.deepEqual((await readLeadLines(dir)).at(-1), { at: "2026-12-04T15:00:00Z", key: waiting.key, status: "dead", reason });
  }
});

test("through the real guarded clients: L follows the archive's redirects to a copy, a redirect loop marks the lead dead, and a lead's own redirect into the archive is still stopped", async () => {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url ?? "");
    const url = req.url ?? "";
    if (url.startsWith(`/web/20100101000000/${waiting.url}`)) {
      // The capture was made of another form of the link: the archive redirects to it.
      res.writeHead(302, { location: `/web/20100102000000/${waiting.url.replace("http://", "https://")}` });
      res.end();
    } else if (url.startsWith("/web/20100102000000/")) {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html>the copy</html>");
    } else if (url.startsWith("/web/loop")) {
      res.writeHead(302, { location: "/web/loop" });
      res.end();
    } else if (url === "/story") {
      res.writeHead(301, { location: `http://web.archive.org:${(server.address() as AddressInfo).port}/web/2016/http://news.example/story` });
      res.end();
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", () => done()));
  const port = (server.address() as AddressInfo).port;
  try {
    const real = leadHttp("test", { resolve: async () => [{ address: "127.0.0.1", family: 4 }], allowed: (a) => a === "127.0.0.1" });
    // The release builds https://web.archive.org/web/…: the local server speaks http on its own port.
    const local = (url: string) => url.replace("https://web.archive.org", `http://web.archive.org:${port}`);
    const viaServer = (rewrite: (url: string) => string): ReleaseDeps => ({ ...deps(200), http: { pages: real.pages, wayback: real.wayback, copies: (url, init) => real.copies(rewrite(url), init) } });

    const dir = dataDir([archived()]);
    const out = await releaseArchived({ dataDir: dir, now: NOW }, viaServer(local));
    assert.ok(!("held" in out), "released through the archive's redirect");
    assert.equal(hits.length, 2);

    const loop = dataDir([archived()]);
    await releaseArchived({ dataDir: loop, now: NOW }, viaServer(() => `http://web.archive.org:${port}/web/loop`));
    assert.deepEqual((await readLeadLines(loop)).at(-1), { at: "2026-12-04T15:00:00Z", key: waiting.key, status: "dead", reason: COPY_FAULTS.redirects });

    // N8 still holds for the check: a lead's link redirecting into the archive isn't followed.
    hits.length = 0;
    let lookups = 0;
    const check = await checkLead(
      { ...waiting, url: `http://news.example:${port}/story` },
      { pages: real.pages, wayback: async () => (lookups++, new Response(JSON.stringify({ archived_snapshots: {} }))) },
    );
    assert.deepEqual(check, { status: "dead", reason: "the link leads to the Wayback Machine, and no copy" });
    assert.deepEqual(hits, ["/story"], "the archive's page is never opened");
    assert.equal(lookups, 1);
  } finally {
    server.close();
  }
});
