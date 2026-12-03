import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadReference } from "@oo/schema";
import { canonicalUrl, domainOf } from "../src/intake/canonical.ts";
import type { IntakeConfig } from "../src/intake/config.ts";
import { preclusterByTitle, titleWords } from "../src/intake/precluster.ts";
import { FakeLlm } from "../src/intake/llm.ts";
import { loadIntakeRules, parseIntakeRules, prefilter } from "../src/intake/prefilter.ts";
import { intake, screenSources } from "../src/intake/run.ts";
import type { IntakeDeps } from "../src/intake/run.ts";
import { appendRunLine, screen } from "../src/intake/screen.ts";
import { tidyTitle } from "../src/intake/text.ts";
import type { Article, HttpGet } from "../src/intake/types.ts";
import { listJsonFiles } from "../src/validate.ts";

const rules = loadIntakeRules();
const article = (title: string, extra: Partial<Article> = {}): Article => {
  const url = extra.url ?? `https://news.example/${encodeURIComponent(title.toLowerCase().replace(/\W+/g, "-"))}`;
  return { url, canonical: canonicalUrl(url), title, domain: domainOf(url), via: "gdelt", ...extra };
};
const verdict = (title: string, extra: Partial<Article> = {}) => prefilter(article(title, extra), rules);
/** A headline as GDELT writes it: spaces around hyphens and before punctuation, then tidied as T3.1 does. */
const gdeltStyle = (t: string) => tidyTitle(t.replace(/(\w)-(\w)/g, "$1 - $2").replace(/([,.:;!?])/g, " $1"));

test("the card's examples: outages kept, false friends dropped with a reason", () => {
  for (const title of ["Squirrel knocks out power to 3,000 in Topeka", "Storm leaves 40,000 without power in Maine"]) {
    assert.deepEqual(verdict(title), { keep: true }, title);
  }
  assert.deepEqual(verdict("Apagón deja sin luz a 500.000 usuarios", { language: "Spanish" }), { keep: true });
  for (const title of ["Squirrel Hill restaurant opens third location", "NFL ends TV blackout rule", "Team suffers offensive power outage in loss"]) {
    const v = verdict(title);
    assert.equal(v.keep, false, title);
    assert.ok(v.reason && v.reason.length > 5, title);
  }
});

test("every non-English title is kept for the model, whatever the rules say", () => {
  assert.deepEqual(verdict("Blackout curtains: les meilleurs rideaux occultants", { language: "French" }), { keep: true });
  assert.equal(verdict("Blackout curtains: the best ones", { language: "English" }).keep, false);
});

const corpus = JSON.parse(readFileSync(new URL("./fixtures/prefilter-headlines.json", import.meta.url), "utf8")) as {
  keep: string[];
  drop: string[];
  model: string[];
};

test("the review's headlines: no real outage is dropped, as written or as GDELT spaces it", () => {
  const lost = corpus.keep.flatMap((t) => [t, gdeltStyle(t)]).filter((t) => !verdict(t).keep);
  assert.deepEqual(lost, []);
});

test("the review's non-matches drop, as written and as GDELT spaces them; the ones left to the model are kept", () => {
  const kept = corpus.drop.flatMap((t) => [t, gdeltStyle(t)]).filter((t) => verdict(t).keep);
  assert.deepEqual(kept, []);
  assert.deepEqual(
    corpus.model.filter((t) => !verdict(t).keep),
    [],
  );
});

test("no published archive title is dropped: every one is a real outage", () => {
  const dropped = listJsonFiles(fileURLToPath(new URL("../../../data/incidents/", import.meta.url)))
    .map((f) => JSON.parse(readFileSync(f, "utf8")) as { status: string; title: string })
    .filter((i) => i.status === "published" && !verdict(i.title).keep)
    .map((i) => i.title);
  assert.deepEqual(dropped, []);
});

test("rules must compile, give a reason, and name word lists that exist", () => {
  assert.throws(() => parseIntakeRules({ drop: [{ pattern: "(unclosed", reason: "x" }] }), /drop\[0\]\.pattern/);
  assert.throws(() => parseIntakeRules({ drop: [{ pattern: "\\bx\\b", reason: "" }] }), /drop\[0\]\.reason/);
  assert.throws(() => parseIntakeRules({ keep: [] }), /drop/);
  assert.throws(() => parseIntakeRules({ words: { a: "x" }, drop: [{ pattern: "{{nope}}", reason: "r" }] }), /no word list "nope"/);
  assert.deepEqual(parseIntakeRules({ words: { pet: "cats?|dogs?" }, drop: [{ pattern: "\\b(?:{{pet}})\\b", reason: "r" }] }).drop[0]?.pattern, "\\b(?:cats?|dogs?)\\b");
});

test("three copies of one wire headline from three sites within 6 hours make one group of three, earliest first", () => {
  const groups = preclusterByTitle([
    article("Squirrel Knocks Out Power to 3,000 in Topeka | KAKE", { url: "https://www.kake.com/story/1", published: "2026-12-01T15:30:00Z" }),
    article("Squirrel knocks out power to 3,000 in Topeka", { url: "https://www.wibw.com/2026/12/01/squirrel", published: "2026-12-01T10:00:00Z" }),
    article("Squirrel knocks out power to 3,000 in Topeka - KSNT", { url: "https://www.ksnt.com/news/squirrel", published: "2026-12-01T12:00:00Z" }),
  ]);
  assert.equal(groups.length, 1);
  assert.deepEqual(
    groups[0]?.map((a) => a.domain),
    ["wibw.com", "ksnt.com", "kake.com"],
  );
});

test("two different headlines about one storm make two groups, and one headline three days apart makes two", () => {
  const storm = preclusterByTitle([
    article("Storm leaves 40,000 without power in Maine", { published: "2026-12-01T09:00:00Z" }),
    article("Crews work to restore power after Maine storm", { published: "2026-12-01T11:00:00Z" }),
  ]);
  assert.equal(storm.length, 2);
  const apart = preclusterByTitle([
    article("Squirrel knocks out power to 3,000 in Topeka", { url: "https://a.example/1", published: "2026-12-01T10:00:00Z" }),
    article("Squirrel knocks out power to 3,000 in Topeka", { url: "https://b.example/1", published: "2026-12-04T10:00:00Z" }),
  ]);
  assert.deepEqual(
    apart.map((g) => g.length),
    [1, 1],
  );
});

test("outlet names come off in every usual form, but GDELT's spaced hyphens and a site's place name stay", () => {
  const words = (title: string, domain: string) => [...titleWords(article(title, { url: `https://${domain}/a` }))];
  assert.deepEqual(words("Hyatt Opens Zhuhai Airport Hotel With a Five - Minute Walk to Terminal 2", "hotel.example"), [
    "hyatt",
    "opens",
    "zhuhai",
    "airport",
    "hotel",
    "with",
    "a",
    "five",
    "minute",
    "walk",
    "to",
    "terminal",
    "2",
  ]);
  assert.deepEqual(words("Thousands without power in Boston", "boston.com"), ["thousands", "without", "power", "in", "boston"]);
  assert.deepEqual(words("Storm leaves 26,000 without power - KSNT", "ksnt.com"), ["storm", "leaves", "26000", "without", "power"]);
  const pairs: [string, string, string, string][] = [
    ["Storm knocks out power to thousands across North Texas – NBC 5 Dallas-Fort Worth", "nbcdfw.com", "Storm knocks out power to thousands across North Texas - WFAA", "wfaa.com"],
    ["Crews restore power to downtown Gary after substation fire | Local News | nwitimes.com", "nwitimes.com", "Crews restore power to downtown Gary after substation fire (AP)", "apnews.com"],
    ["Tree falls on lines, cutting power to 900 in Marietta | News, Sports, Jobs - Marietta Times", "mariettatimes.com", "Tree falls on lines, cutting power to 900 in Marietta", "wtap.com"],
  ];
  for (const [a, da, b, db] of pairs) {
    const groups = preclusterByTitle([
      article(a, { url: `https://${da}/1`, published: "2026-12-01T10:00:00Z" }),
      article(b, { url: `https://${db}/1`, published: "2026-12-01T11:00:00Z" }),
    ]);
    assert.equal(groups.length, 1, `${a} / ${b}`);
  }
  const places = preclusterByTitle([
    article("Thousands without power in Boston", { url: "https://boston.com/1", published: "2026-12-01T10:00:00Z" }),
    article("Thousands without power in Manchester", { url: "https://wmur.com/1", published: "2026-12-01T12:00:00Z" }),
  ]);
  assert.equal(places.length, 2);
});

test("a follow-up with a new count stays apart, while GDELT's spaced thousands match a feed's", () => {
  const counts = preclusterByTitle([
    article("Squirrel knocks out power to 4,000 customers in Topeka", { url: "https://ksnt.com/1", published: "2026-12-01T10:00:00Z" }),
    article("Squirrel knocks out power to 6,500 customers in Topeka", { url: "https://wibw.com/1", published: "2026-12-01T12:00:00Z" }),
  ]);
  assert.equal(counts.length, 2);
  const spacing = preclusterByTitle([
    article(gdeltStyle("Storm leaves 40 , 000 without power in Maine"), { url: "https://a.example/1", published: "2026-12-01T10:00:00Z" }),
    article("Storm leaves 40,000 without power in Maine", { url: "https://b.example/1", published: "2026-12-01T11:00:00Z", via: "rss" }),
  ]);
  assert.equal(spacing.length, 1);
});

test("groups don't chain past 48 hours, an undated copy can't link two of them, and short headlines never group", () => {
  const title = "Power outage reported in downtown Topeka tonight";
  const chain = preclusterByTitle([
    article(title, { url: "https://a.example/mon", published: "2026-11-30T00:00:00Z" }),
    article(title, { url: "https://b.example/tue", published: "2026-12-01T16:00:00Z" }),
    article(title, { url: "https://c.example/thu", published: "2026-12-03T08:00:00Z" }),
  ]);
  assert.deepEqual(
    chain.map((g) => g.map((a) => a.url)),
    [["https://a.example/mon", "https://b.example/tue"], ["https://c.example/thu"]],
  );
  const undated = preclusterByTitle([
    article(title, { url: "https://a.example/mon", published: "2026-11-30T00:00:00Z" }),
    article(title, { url: "https://b.example/undated" }),
    article(title, { url: "https://c.example/fri", published: "2026-12-04T00:00:00Z" }),
  ]);
  assert.equal(undated.length, 2);
  const short = preclusterByTitle([
    article("Live updates: Winter storm", { url: "https://wmur.com/1", published: "2026-12-01T10:00:00Z" }),
    article("LIVE UPDATES: Winter Storm - KCCI", { url: "https://kcci.com/1", published: "2026-12-01T13:00:00Z" }),
  ]);
  assert.equal(short.length, 2);
});

test("groups come out earliest first, an undated article last, and a near-copy (one word changed) still joins", () => {
  const groups = preclusterByTitle([
    article("Power restored to 12,000 after transformer fire in Fresno", { url: "https://c.example/2", published: "2026-12-02T08:00:00Z" }),
    article("Undated story about a blackout in Halifax", { url: "https://d.example/3" }),
    article("Thousands lose power in Tulsa as ice storm hits Oklahoma", { url: "https://a.example/1", published: "2026-12-01T06:00:00Z" }),
    article("Thousands lose power in Tulsa as ice storm hits northeast Oklahoma", { url: "https://b.example/1", published: "2026-12-01T07:00:00Z" }),
  ]);
  assert.deepEqual(
    groups.map((g) => g.map((a) => a.url)),
    [["https://a.example/1", "https://b.example/1"], ["https://c.example/2"], ["https://d.example/3"]],
  );
});

test("screen keeps one article per link, skips links already seen (by canonical, before the rules), drops with the reason, and groups copies", () => {
  const copy = "Squirrel knocks out power to 3,000 in Topeka";
  const found = [
    article("Old story we already have", { url: "https://seen.example/a/?utm_source=x", published: "2026-12-01T08:00:00Z" }),
    article("Ravens game subject to local TV blackout", { url: "https://seen.example/tv", published: "2026-12-01T08:30:00Z" }),
    article("NFL ends TV blackout rule", { url: "https://sports.example/b", published: "2026-12-01T09:00:00Z" }),
    article(copy, { url: "https://www.wibw.com/c/?utm_source=x", published: "2026-12-01T10:00:00Z" }),
    article(copy, { url: "https://www.wibw.com/c", published: "2026-12-01T10:05:00Z", via: "rss" }),
    article(`${copy} - KSNT`, { url: "https://www.ksnt.com/d", published: "2026-12-01T12:00:00Z" }),
  ];
  const result = screen(found, new Set(["https://seen.example/a", "https://seen.example/tv"]), rules);
  assert.equal(result.articles, 5);
  assert.equal(result.fresh, 3);
  assert.deepEqual(
    result.drops.map((d) => [d.canonical, d.title]),
    [["https://sports.example/b", "NFL ends TV blackout rule"]],
  );
  assert.ok(result.drops[0]?.reason.includes("blackout"));
  assert.deepEqual(
    result.groups.map((g) => g.map((a) => a.canonical)),
    [["https://www.wibw.com/c", "https://www.ksnt.com/d"]],
  );
  assert.equal(result.groups[0]?.[0]?.via, "gdelt");
});

const runLine = {
  at: "2026-12-01T00:05:00Z",
  since: "2026-11-30T17:05:00Z",
  until: "2026-12-01T00:05:00Z",
  sources: [{ name: "gdelt-us", articles: 3 }],
  articles: 3,
  fresh: 2,
  prefiltered: 1,
  groups: 1,
  drops: [{ canonical: "https://sports.example/b", title: "NFL ends TV blackout rule", reason: "a TV blackout" }],
};

test("appendRunLine adds one JSON line per run to the month of the run's own time, and starts fresh after a cut-off line", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oo-runs-"));
  const file = await appendRunLine(dataDir, runLine);
  assert.equal(file, join(dataDir, "runs", "2026-12.jsonl"));
  writeFileSync(file, `${readFileSync(file, "utf8")}{"at":"2026-12-01T06:05:00Z","cut off`);
  await appendRunLine(dataDir, { ...runLine, at: "2026-12-01T12:05:00Z" });
  const lines = readFileSync(file, "utf8").split("\n");
  assert.equal(lines.length, 4);
  assert.deepEqual(JSON.parse(lines[0] as string), runLine);
  assert.throws(() => JSON.parse(lines[1] as string));
  assert.equal(JSON.parse(lines[2] as string).at, "2026-12-01T12:05:00Z");
  assert.equal(lines[3], "");
});

const gdeltRows = [
  { url: "https://seen.example/old", title: "Old story", seendate: "20261201T080000Z", domain: "seen.example", language: "English" },
  { url: "https://sports.example/b", title: "NFL ends TV blackout rule", seendate: "20261201T090000Z", domain: "sports.example", language: "English" },
  { url: "https://www.wibw.com/c", title: "Squirrel knocks out power to 3,000 in Topeka", seendate: "20261201T100000Z", domain: "wibw.com", language: "English" },
  { url: "https://www.ksnt.com/d", title: "Squirrel knocks out power to 3,000 in Topeka - KSNT", seendate: "20261201T120000Z", domain: "ksnt.com", language: "English" },
  { url: "https://la.example/e", title: "Apagón deja sin luz a 500.000 usuarios", seendate: "20261201T130000Z", domain: "la.example", language: "Spanish" },
];
const config: IntakeConfig = {
  siteUrl: "https://example.org/",
  windowOverlapHours: 1,
  gdelt: {
    minIntervalSeconds: 5,
    retryAfterSeconds: 20,
    queries: [
      { name: "gdelt-us", query: "q-us" },
      { name: "gdelt-ca", query: "q-ca" },
    ],
  },
  feeds: [],
  extraction: { model: "claude-sonnet-5-5", effort: "low", maxArticlesPerRun: 50, monthlyTokenBudget: 20_000_000 },
};
/** GDELT answers the US query with the rows above; the Canadian one fails, or answers with nothing. */
const fakeGdelt =
  (caFails: boolean): HttpGet =>
  async (url) => {
    if (new URL(url).searchParams.get("query") === "q-ca") return caFails ? new Response("Service Unavailable", { status: 503 }) : new Response(JSON.stringify({}));
    return new Response(JSON.stringify({ articles: gdeltRows }));
  };
function dataDirWithSeen(): string {
  const dataDir = mkdtempSync(join(tmpdir(), "oo-screen-"));
  mkdirSync(join(dataDir, "incidents", "2026", "12"), { recursive: true });
  writeFileSync(join(dataDir, "incidents", "2026", "12", "20261201-aaaaaa.json"), JSON.stringify({ sources: [{ url: "https://seen.example/old" }] }));
  return dataDir;
}

test("screenSources builds the run's line, failures and warnings included, and writes nothing", async () => {
  const dataDir = dataDirWithSeen();
  const { line } = await screenSources({
    config,
    rules,
    dataDir,
    since: new Date("2026-12-01T06:00:00Z"),
    until: new Date("2026-12-01T18:00:00Z"),
    now: new Date("2026-12-01T18:00:05Z"),
    http: { gdelt: fakeGdelt(true), feeds: async () => new Response("") },
  });
  assert.deepEqual(
    { ...line, drops: line.drops.map((d) => d.canonical) },
    {
      at: "2026-12-01T18:00:05Z",
      since: "2026-12-01T06:00:00Z",
      until: "2026-12-01T18:00:00Z",
      sources: [
        { name: "gdelt-us", articles: 5 },
        {
          name: "gdelt-ca",
          articles: 0,
          warnings: ["GDELT: 20261201060000–20261201180000 failed: GDELT: HTTP 503: Service Unavailable"],
          error: "GDELT: HTTP 503: Service Unavailable",
        },
      ],
      articles: 5,
      fresh: 4,
      prefiltered: 1,
      groups: 2,
      drops: ["https://sports.example/b"],
    },
  );
  assert.equal(existsSync(join(dataDir, "runs")), false);
});

/** The model's reading of a story that isn't an outage: the CLI test needs no place for it. */
const notAnOutage = {
  is_power_outage: false,
  cause: "unknown",
  date_basis: "none",
  place: {},
  targets: [],
  fire: false,
  confidence: 0.8,
  evidence: [],
};

test("the CLI: --dry-run writes nothing, a plain run logs one line, a failed source is logged, and only every source failing exits 1", async () => {
  const deps = (caFails: boolean, dataDir: string, printed: string[], gdelt: HttpGet = fakeGdelt(caFails)): IntakeDeps => ({
    dataDir,
    config,
    rules,
    now: new Date("2026-12-01T18:00:05Z"),
    print: (l: string) => printed.push(l),
    http: { gdelt, feeds: async () => new Response("") },
    // The two story groups (the Topeka copies, the Apagón headline), read as non-outages.
    llm: new FakeLlm([notAnOutage, notAnOutage]),
    ref: loadReference(fileURLToPath(new URL("../../../data/reference/", import.meta.url))),
    gazetteer: () => {
      throw new Error("no story here needs placing");
    },
    overrides: [],
    fetchText: async () => undefined,
  });
  const dry = dataDirWithSeen();
  const printed: string[] = [];
  assert.equal(await intake(["--since", "12h", "--dry-run", "--list"], deps(false, dry, printed)), 0);
  assert.equal(existsSync(join(dry, "runs")), false);
  assert.ok(printed.includes("  dropped: NFL ends TV blackout rule (a TV, sports, media or booking blackout, not a power cut)"));
  assert.ok(printed.some((l) => l.startsWith("  2 copies: wibw.com, ksnt.com: Squirrel knocks out power")));
  assert.ok(printed.includes("  kept: Apagón deja sin luz a 500.000 usuarios (la.example, Spanish)"));

  const real = dataDirWithSeen();
  assert.equal(await intake(["--since", "12h"], deps(false, real, [])), 0);
  assert.equal(readFileSync(join(real, "runs", "2026-12.jsonl"), "utf8").trim().split("\n").length, 1);

  // GDELT refuses runners part of the time (T3.6): one source failing while another answers is logged, not a failure.
  const failing = dataDirWithSeen();
  const warned: string[] = [];
  assert.equal(await intake(["--since", "12h"], deps(true, failing, warned)), 0);
  const logged = JSON.parse(readFileSync(join(failing, "runs", "2026-12.jsonl"), "utf8"));
  assert.equal(logged.sources[1].error, "GDELT: HTTP 503: Service Unavailable");
  assert.ok(warned.includes("  gdelt-ca: failed: GDELT: HTTP 503: Service Unavailable"));

  const down = dataDirWithSeen();
  const refused: HttpGet = async () => new Response("Service Unavailable", { status: 503 });
  assert.equal(await intake(["--since", "12h"], deps(true, down, [], refused)), 1, "every source failed");
  assert.equal(await intake(["--since", "12h", "--sources-only"], deps(true, down, [], refused)), 1);
  assert.equal(await intake(["--since", "12h", "--sources-only"], deps(true, down, [])), 0);
});
