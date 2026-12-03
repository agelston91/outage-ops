import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { canonicalUrl } from "../src/intake/canonical.ts";
import { loadIntakeConfig } from "../src/intake/config.ts";
import type { IntakeConfig } from "../src/intake/config.ts";
import { makeHttp, userAgent } from "../src/intake/http.ts";
import { fetchSources, parseIntakeArgs } from "../src/intake/run.ts";
import { loadSeen } from "../src/intake/seen.ts";
import { fetchGdelt } from "../src/intake/sources/gdelt.ts";
import { feedTime, fetchFeed, parseFeed } from "../src/intake/sources/rss.ts";
import { tidyTitle } from "../src/intake/text.ts";
import type { HttpGet } from "../src/intake/types.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
const rows = (prefix: string, n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => ({
    url: `https://news.example/${prefix}${from + i}`,
    title: `Story ${prefix}${from + i}`,
    seendate: "20261201T120000Z",
    domain: "news.example",
    language: "English",
    sourcecountry: "United States",
  }));

test("canonicalUrl unwraps Google's redirect, drops tracking, the fragment and a trailing slash, and lower-cases scheme and host", () => {
  assert.equal(
    canonicalUrl("https://www.google.com/url?rct=j&sa=t&url=http://www.wtvq.com/2016/11/01/x/&ct=ga"),
    "http://www.wtvq.com/2016/11/01/x",
  );
  assert.equal(canonicalUrl("https://example.com/story?utm_source=a&id=7"), "https://example.com/story?id=7");
  assert.equal(
    canonicalUrl("HTTPS://WWW.Example.COM/A/Story/?fbclid=1&gclid=2&ocid=3&utm_medium=x#comments"),
    "https://www.example.com/A/Story",
  );
  assert.equal(canonicalUrl("  https://example.com/  "), "https://example.com");
  assert.equal(canonicalUrl("https://example.com/a?b=1%202&c=d"), "https://example.com/a?b=1%202&c=d");
  assert.throws(() => canonicalUrl("ftp://example.com/a"), /not an http\(s\) link/);
  assert.throws(() => canonicalUrl("not a link"), /not an http\(s\) link/);
});

test("fetchGdelt splits a window that returns 250, and the halves' 120 and 130 come back de-duplicated after 3 calls", async () => {
  const calls: URL[] = [];
  const parent = [...rows("b", 120), ...rows("b", 130, 110)];
  const replies = [json({ articles: parent }), json({ articles: rows("b", 120) }), json({ articles: rows("b", 130, 110) })];
  const http: HttpGet = async (url) => {
    calls.push(new URL(url));
    return replies.shift() ?? json({});
  };
  const articles = await fetchGdelt(
    '("power outage" OR blackout) sourcecountry:US',
    new Date("2026-12-01T00:00:00Z"),
    new Date("2026-12-01T06:00:00Z"),
    http,
  );
  assert.equal(calls.length, 3);
  assert.equal(articles.length, 240);
  const params = (k: number) => calls[k]?.searchParams;
  assert.equal(params(0)?.get("query"), '("power outage" OR blackout) sourcecountry:US');
  assert.equal(params(0)?.get("mode"), "ArtList");
  assert.equal(params(0)?.get("format"), "json");
  assert.equal(params(0)?.get("maxrecords"), "250");
  assert.deepEqual([params(0)?.get("startdatetime"), params(0)?.get("enddatetime")], ["20261201000000", "20261201060000"]);
  assert.deepEqual([params(1)?.get("startdatetime"), params(1)?.get("enddatetime")], ["20261201000000", "20261201030000"]);
  assert.deepEqual([params(2)?.get("startdatetime"), params(2)?.get("enddatetime")], ["20261201030000", "20261201060000"]);
});

test("fetchGdelt stops splitting at 15 minutes, reads an empty reply as none, and throws on GDELT's text errors", async () => {
  let calls = 0;
  const full: HttpGet = async () => {
    calls++;
    return json({ articles: rows("c", 250) });
  };
  const warnings: string[] = [];
  const quarter = await fetchGdelt("q", new Date("2026-12-01T00:00:00Z"), new Date("2026-12-01T00:15:00Z"), full, (m) => warnings.push(m));
  assert.equal(calls, 1);
  assert.equal(quarter.length, 250);
  assert.deepEqual(warnings, ["GDELT: 20261201000000–20261201001500 still returned 250 articles; some may be missing"]);
  assert.deepEqual(await fetchGdelt("q", new Date(0), new Date(3_600_000), async () => json({})), []);
  await assert.rejects(
    fetchGdelt("q", new Date(0), new Date(3_600_000), async () => new Response("Your search contained a phrase that was too short.")),
    /GDELT: Your search contained a phrase that was too short/,
  );
  await assert.rejects(
    fetchGdelt("q", new Date(0), new Date(3_600_000), async () => new Response("Please limit requests to one every 5 seconds", { status: 429 })),
    /GDELT: HTTP 429: Please limit requests/,
  );
});

test("fetchGdelt maps a real response: seendate, language and country, with GDELT's spacing in titles tidied", async () => {
  const articles = await fetchGdelt("q", new Date(0), new Date(3_600_000), async () => new Response(fixture("gdelt-artlist.json")));
  assert.equal(articles.length, 7);
  assert.deepEqual(articles[0], {
    url: "https://dailybruin.com/2026/12/01/flooding-hits-pritzker-hall-bruin-plaza-amid-high-risk-storm",
    canonical: "https://dailybruin.com/2026/12/01/flooding-hits-pritzker-hall-bruin-plaza-amid-high-risk-storm",
    title: "Flooding hits Pritzker Hall, Bruin Plaza amid high - risk storm",
    published: "2026-12-01T22:30:00Z",
    domain: "dailybruin.com",
    language: "English",
    sourceCountry: "United States",
    via: "gdelt",
  });
  assert.equal(articles[1]?.title, "Los Angeles hit by monster storm. Flash floods, rockslides, evacuations. One person missing.");
  assert.ok(articles.some((a) => a.language === "Spanish"));
});

test("fetchFeed reads a Google Alerts feed: links unwrapped, <b> tags removed, entities decoded", async () => {
  const articles = await fetchFeed("https://www.google.com/alerts/feeds/0/0", async () => new Response(fixture("google-alert.xml")));
  assert.equal(articles.length, 3);
  assert.deepEqual(articles[0], {
    url: "https://www.wibw.com/2026/12/01/squirrel-knocks-out-power/?utm_source=google&utm_medium=alert",
    canonical: "https://www.wibw.com/2026/12/01/squirrel-knocks-out-power",
    title: "Squirrel knocks out power to 3,000 in Topeka",
    published: "2026-12-01T10:00:00Z",
    domain: "wibw.com",
    snippet: "A squirrel got into equipment and cut power to about 3,000 Evergy customers & two schools ...",
    via: "rss",
  });
  assert.equal(articles[1]?.title, "Storm's winds leave 40,000 without power in Maine");
  assert.equal(articles[1]?.snippet, "Central Maine Power said crews were working through the night …");
  assert.equal(articles[2]?.title, "Apagón deja sin luz a 500.000 usuarios");
});

test("fetchFeed reads a real Google Alerts capture the same way (one of the owner's alerts, 2 December 2026)", async () => {
  const articles = await fetchFeed("https://www.google.com/alerts/feeds/13195271030761917268/15467997094797055409", async () => new Response(fixture("google-alert-real.xml")));
  assert.deepEqual(articles, [
    {
      url: "https://kmph.com/news/local/copper-wire-theft-leaves-assemblymember-david-tangipas-office-without-power",
      canonical: "https://kmph.com/news/local/copper-wire-theft-leaves-assemblymember-david-tangipas-office-without-power",
      title: "Copper wire theft leaves Assemblymember David Tangipa's office without power - KMPH",
      published: "2026-12-02T13:09:45Z",
      domain: "kmph.com",
      snippet: "Snippet replaced for this fixture: no article text is kept in the repository.",
      via: "rss",
    },
  ]);
});

test("a link with a line break or other control character in it is cleaned before anything prints it", async () => {
  // A raw line break in a printed link would start a new line in the Actions log, where "::" commands run.
  const rows = [{ url: "https://news.example/storm\n::warning title=x::injected", title: "Storm cuts power to 5,000 homes", seendate: "20261201T100000Z", domain: "news.example" }];
  const [fromGdelt] = await fetchGdelt("q", new Date(0), new Date(3_600_000), async () => new Response(JSON.stringify({ articles: rows })));
  assert.ok(fromGdelt);
  assert.doesNotMatch(fromGdelt.url, /[\u0000-\u001f\u007f]/);
  const alert = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Storm cuts power</title><link href="https://www.google.com/url?rct=j&amp;url=https://news.example/storm%0A::warning%20title%3Dx::injected&amp;ct=ga"/></entry></feed>`;
  const [fromFeed] = await fetchFeed("https://www.google.com/alerts/feeds/0/0", async () => new Response(alert));
  assert.ok(fromFeed);
  assert.doesNotMatch(fromFeed.url, /[\u0000-\u001f\u007f]/);
  assert.doesNotMatch(fromFeed.canonical, /[\u0000-\u001f\u007f]/);
});

test("the intake config lists the owner's Google Alerts feeds, each once and by a name of its own", () => {
  const { feeds } = loadIntakeConfig();
  assert.ok(feeds.length >= 20, `${feeds.length} feeds`);
  for (const f of feeds) assert.match(f.url, /^https:\/\/www\.google\.com\/alerts\/feeds\/\d+\/\d+$/, f.name);
  assert.equal(new Set(feeds.map((f) => f.name)).size, feeds.length, "names are unique");
  assert.equal(new Set(feeds.map((f) => f.url)).size, feeds.length, "links are unique");
});

test("fetchFeed reads plain RSS too: CDATA, a pubDate and a description", async () => {
  const rss = `<?xml version="1.0"?><rss version="2.0"><channel><title>News</title>
    <item><title><![CDATA[Crews restore power &amp; traffic lights]]></title><link>https://news.example/a/?utm_source=rss</link>
    <pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate><description>&lt;p&gt;About &lt;em&gt;2,000&lt;/em&gt; homes&lt;/p&gt;</description></item>
    <item><title>No link here</title></item></channel></rss>`;
  const articles = await fetchFeed("https://news.example/feed", async () => new Response(rss));
  assert.deepEqual(articles, [
    {
      url: "https://news.example/a/?utm_source=rss",
      canonical: "https://news.example/a",
      title: "Crews restore power & traffic lights",
      published: "2026-12-01T10:00:00Z",
      domain: "news.example",
      snippet: "About 2,000 homes",
      via: "rss",
    },
  ]);
});

test("loadSeen finds canonical links in incidents' sources, queue items and rejected logs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oo-seen-"));
  mkdirSync(join(dir, "incidents", "2026", "12"), { recursive: true });
  writeFileSync(
    join(dir, "incidents", "2026", "12", "20261201-abcdef.json"),
    JSON.stringify({ id: "20261201-abcdef", sources: [{ url: "https://Example.com/a/?utm_source=x" }, { title: "headline only" }] }),
  );
  mkdirSync(join(dir, "queue"));
  writeFileSync(join(dir, "queue", "q-0123456789.json"), JSON.stringify({ qid: "q-0123456789", articles: [{ url: "https://b.example/x/", canonical: "https://b.example/x" }] }));
  mkdirSync(join(dir, "rejected"));
  writeFileSync(
    join(dir, "rejected", "2026-12.jsonl"),
    `${JSON.stringify({ canonical: "https://c.example/y", url: "https://c.example/y/", reason: "model:not_outage", at: "2026-12-01T00:00:00Z" })}\n`,
  );
  assert.deepEqual([...(await loadSeen(dir))].sort(), ["https://b.example/x", "https://c.example/y", "https://example.com/a"]);
  assert.deepEqual([...(await loadSeen(join(dir, "nothing-here")))], []);
});

test("makeHttp sends the User-Agent, keeps requests apart and waits out a 429", async () => {
  let clock = 0;
  const sent: { url: string; agent: string | null; at: number }[] = [];
  const sleeps: number[] = [];
  const replies = [new Response("slow down", { status: 429 }), new Response("one"), new Response("two")];
  const http = makeHttp({
    userAgent: userAgent("https://agelston91.github.io/outage-ops/"),
    minIntervalMs: 5_000,
    retryAfterMs: 10_000,
    fetchImpl: async (url, init) => {
      sent.push({ url: String(url), agent: new Headers(init?.headers).get("user-agent"), at: clock });
      return replies.shift() ?? new Response("none");
    },
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    now: () => clock,
  });
  assert.equal(await (await http("https://api.example/1")).text(), "one");
  assert.equal(await (await http("https://api.example/2")).text(), "two");
  assert.deepEqual(
    sent.map((s) => [s.url, s.at]),
    [
      ["https://api.example/1", 0],
      ["https://api.example/1", 10_000],
      ["https://api.example/2", 15_000],
    ],
  );
  assert.ok(sent.every((s) => s.agent === "OutageOps/0.1 (+https://agelston91.github.io/outage-ops/about/)"));
  assert.deepEqual(sleeps, [10_000, 5_000]);
});

test("makeHttp retries a network failure, and when it keeps failing says which host and why", async () => {
  const sleeps: number[] = [];
  const failing = (code: string) => Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("socket"), { code }) });
  let calls = 0;
  const flaky = makeHttp({
    userAgent: "test",
    retryAfterMs: 1_000,
    retries: 2,
    fetchImpl: async () => {
      calls++;
      if (calls === 1) throw failing("ECONNRESET");
      return new Response("ok");
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  assert.equal(await (await flaky("https://api.example/x")).text(), "ok");
  assert.deepEqual(sleeps, [1_000]);

  const down = makeHttp({
    userAgent: "test",
    retryAfterMs: 1_000,
    retries: 2,
    fetchImpl: async () => {
      throw failing("UND_ERR_CONNECT_TIMEOUT");
    },
    sleep: async () => {},
  });
  await assert.rejects(down("https://api.example/x?q=1"), /api\.example: fetch failed \(UND_ERR_CONNECT_TIMEOUT\) after 3 tries/);
});

test("the intake config names a GDELT query for the US and one for Canada, and the CLI reads its window", () => {
  const config = loadIntakeConfig();
  assert.deepEqual(
    config.gdelt.queries.map((q) => q.query.match(/sourcecountry:(\w+)/)?.[1]),
    ["US", "CA"],
  );
  // T3.3's choice (spikes/extraction/REPORT.md), and a cap on what one run may spend.
  assert.equal(config.extraction.model, "claude-sonnet-5-5");
  assert.equal(config.extraction.effort, "low");
  assert.ok(config.extraction.maxArticlesPerRun >= 1);
  const now = new Date("2026-12-02T12:00:00Z");
  assert.deepEqual(parseIntakeArgs(["--since", "6h", "--dry-run", "--sources-only"], now), {
    since: new Date("2026-12-02T06:00:00Z"),
    until: now,
    dryRun: true,
    sourcesOnly: true,
    list: false,
    catchUp: false,
  });
  assert.equal(parseIntakeArgs(["--since", "6h", "--list"], now).list, true);
  assert.equal(parseIntakeArgs(["--since", "7h", "--catch-up"], now).catchUp, true);
  assert.equal(parseIntakeArgs(["--since", "2026-12-01T00:00:00Z", "--until", "90m"], now).until.toISOString(), "2026-12-02T10:30:00.000Z");
  assert.throws(() => parseIntakeArgs([], now), /--since is required/);
  assert.throws(() => parseIntakeArgs(["--since", "yesterday"], now), /--since: "yesterday"/);
  assert.throws(() => parseIntakeArgs(["--since", "1h", "--until", "2h"], now), /--since must be before --until/);
});

test("a link gets one canonical with or without tracking: the rest of the query is kept byte for byte", () => {
  const pairs = [
    "http://www.mailtribune.com/apps/pbcs.dll/article?AID=/20090918/NEWS07/909189996/-1/NEWSMAP",
    "https://n.example/index.php?option=com_content&view=article&id=123:power-outage&catid=8:news",
    "https://n.example/search?q=a%20b&pg=2049,2184583",
    "https://n.example/story?amp",
  ];
  for (const clean of pairs) {
    assert.equal(canonicalUrl(`${clean}&utm_source=x`), canonicalUrl(clean), clean);
    assert.equal(canonicalUrl(`${clean}&fbclid=1&gclid=2`), canonicalUrl(clean), clean);
    assert.equal(canonicalUrl(canonicalUrl(clean)), canonicalUrl(clean), `idempotent: ${clean}`);
  }
  assert.equal(canonicalUrl(pairs[0] as string), pairs[0]);
  assert.equal(canonicalUrl("https://n.example/story?amp&fbclid=1"), "https://n.example/story?amp");
  assert.equal(canonicalUrl("https://n.example/a?utm_source=x&&b=2&"), "https://n.example/a?b=2");
});

test("control characters never survive into a title or a snippet, spelled as references or raw", () => {
  assert.equal(tidyTitle("NFL ends TV blackout rule &#27;[2K&#x1b;[1A"), "NFL ends TV blackout rule &#27;[2K&#x1b;[1A");
  assert.equal(tidyTitle("Storm\u001b]52;c;eA==\u0007 leaves 3,000 without power"), "Storm]52;c;eA== leaves 3,000 without power");
  assert.equal(tidyTitle("Line one\nline two\ttabbed"), "Line one line two tabbed");
  assert.equal(tidyTitle("Caf&#233; &#8212; d&#xE9;j&#xE0; vu"), "Café — déjà vu");
});

test("tidyTitle takes out the space before punctuation and never joins numbers", () => {
  assert.equal(tidyTitle("In 2025 , 300 outages were caused by squirrels"), "In 2025, 300 outages were caused by squirrels");
  assert.equal(tidyTitle("On Nov . 30 , 500 homes lost power"), "On Nov. 30, 500 homes lost power");
  assert.equal(tidyTitle("Storm leaves 26,000 without power ( update )"), "Storm leaves 26,000 without power (update)");
});

test("fetchGdelt's 15-minute floor holds two levels down, depth first, with a warning for each full window", async () => {
  const windows: string[] = [];
  const full: HttpGet = async (url) => {
    const p = new URL(url).searchParams;
    windows.push(`${p.get("startdatetime")?.slice(8, 12)}-${p.get("enddatetime")?.slice(8, 12)}`);
    if (windows.length > 10) throw new Error("the floor did not hold");
    return json({ articles: rows("c", 250) });
  };
  const warnings: string[] = [];
  const articles = await fetchGdelt("q", new Date("2026-12-01T00:00:00Z"), new Date("2026-12-01T01:00:00Z"), full, (m) => warnings.push(m));
  assert.deepEqual(windows, ["0000-0100", "0000-0030", "0000-0015", "0015-0030", "0030-0100", "0030-0045", "0045-0100"]);
  assert.equal(warnings.length, 4);
  assert.match(warnings[0] as string, /^GDELT: 20261201000000–20261201001500 still returned 250/);
  assert.equal(articles.length, 250);
});

test("a failed part of a GDELT window is reported and the rest kept; only total failure is an error", async () => {
  const replies = [
    () => json({ articles: rows("p", 250) }),
    () => new Response("Service Unavailable", { status: 503 }),
    () => json({ articles: rows("q", 40) }),
  ];
  const warnings: string[] = [];
  const http: HttpGet = async () => (replies.shift() as () => Response)();
  const articles = await fetchGdelt("q", new Date("2026-12-01T00:00:00Z"), new Date("2026-12-01T06:00:00Z"), http, (m) => warnings.push(m));
  assert.equal(articles.length, 290);
  assert.deepEqual(warnings, ["GDELT: 20261201000000–20261201030000 failed: GDELT: HTTP 503: Service Unavailable"]);
  await assert.rejects(
    fetchGdelt("q", new Date(0), new Date(3_600_000), async () => new Response("Bad Gateway", { status: 502 }), () => {}),
    /GDELT: HTTP 502: Bad Gateway/,
  );
});

/** A fake clock for makeHttp: sleeps advance it, and a run that sleeps too often fails instead of hanging. */
function clock() {
  let now = 0;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => now,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      if (sleeps.length > 8) throw new Error("too many waits");
      now += ms;
    },
  };
}

test("makeHttp gives up on 429s after four retries, doubling its wait, and honours a short Retry-After", async () => {
  const c = clock();
  let fetches = 0;
  const always429 = makeHttp({
    userAgent: "test",
    minIntervalMs: 5_000,
    retryAfterMs: 20_000,
    retries: 4,
    fetchImpl: async () => {
      fetches++;
      return new Response("Please limit requests to one every 5 seconds", { status: 429 });
    },
    sleep: c.sleep,
    now: c.now,
  });
  const res = await always429("https://api.example/x");
  assert.equal(res.status, 429);
  assert.equal(fetches, 5);
  assert.deepEqual(c.sleeps, [20_000, 40_000, 80_000, 160_000]);

  const d = clock();
  const replies = [new Response("wait", { status: 429, headers: { "retry-after": "7" } }), new Response("ok")];
  const polite = makeHttp({ userAgent: "test", fetchImpl: async () => replies.shift() as Response, sleep: d.sleep, now: d.now });
  assert.equal(await (await polite("https://api.example/x")).text(), "ok");
  assert.deepEqual(d.sleeps, [7_000]);
});

test("makeHttp returns a 429 at once when Retry-After asks for more than its cap, and retries 502 to 504", async () => {
  const c = clock();
  let fetches = 0;
  const slow = makeHttp({
    userAgent: "test",
    fetchImpl: async () => {
      fetches++;
      return new Response("later", { status: 429, headers: { "retry-after": "3600" } });
    },
    sleep: c.sleep,
    now: c.now,
  });
  assert.equal((await slow("https://api.example/x")).status, 429);
  assert.equal(fetches, 1);
  assert.deepEqual(c.sleeps, []);

  const d = clock();
  const replies = [new Response("busy", { status: 503 }), new Response("gateway", { status: 504 }), new Response("ok")];
  const busy = makeHttp({ userAgent: "test", retryAfterMs: 1_000, fetchImpl: async () => replies.shift() as Response, sleep: d.sleep, now: d.now });
  assert.equal(await (await busy("https://api.example/x")).text(), "ok");
  assert.deepEqual(d.sleeps, [1_000, 2_000]);
});

test("makeHttp retries a connection that drops mid-body, refuses an oversized body without retrying, and honours the caller's cancel", async () => {
  const c = clock();
  let fetches = 0;
  const dropping = makeHttp({
    userAgent: "test",
    retryAfterMs: 1_000,
    fetchImpl: async () => {
      fetches++;
      if (fetches > 1) return new Response("whole");
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("part"));
          controller.error(Object.assign(new TypeError("terminated"), { cause: { code: "UND_ERR_SOCKET" } }));
        },
      });
      return new Response(body);
    },
    sleep: c.sleep,
    now: c.now,
  });
  assert.equal(await (await dropping("https://api.example/x")).text(), "whole");
  assert.equal(fetches, 2);

  let bigFetches = 0;
  const capped = makeHttp({
    userAgent: "test",
    maxBytes: 10,
    fetchImpl: async () => {
      bigFetches++;
      return new Response("x".repeat(100));
    },
    sleep: async () => {},
  });
  await assert.rejects(capped("https://big.example/x"), /big\.example: larger than 10 bytes/);
  assert.equal(bigFetches, 1);

  const controller = new AbortController();
  const cancelled = makeHttp({
    userAgent: "test",
    fetchImpl: async () => new Response("busy", { status: 503 }),
    sleep: () => new Promise<void>(() => controller.abort(new Error("stop now"))),
  });
  await assert.rejects(cancelled("https://api.example/x", { signal: controller.signal }), /stop now/);
});

const config = (feeds: IntakeConfig["feeds"] = []): IntakeConfig => ({
  siteUrl: "https://example.org/",
  windowOverlapHours: 1,
  gdelt: { minIntervalSeconds: 5, retryAfterSeconds: 20, queries: [{ name: "gdelt-us", query: "q" }] },
  feeds,
  extraction: { model: "claude-sonnet-5-5", effort: "low", maxArticlesPerRun: 50, monthlyTokenBudget: 20_000_000 },
});
const atomEntry = (n: string, published?: string) =>
  `<entry><title>Story ${n}</title><link href="https://feeds.example/${n}"/>${published ? `<published>${published}</published>` : ""}</entry>`;

test("fetchSources keeps feed items from three days before the window to its end, undated ones too, and one failing source does not stop the rest", async () => {
  const feed = `<feed xmlns="http://www.w3.org/2005/Atom">${[
    atomEntry("at-since", "2026-12-01T10:00:00Z"),
    atomEntry("at-until", "2026-12-01T16:00:00Z"),
    atomEntry("late-listed", "2026-11-30T05:00:00Z"),
    atomEntry("too-old", "2026-11-28T09:59:59Z"),
    atomEntry("future", "2026-12-01T16:00:01Z"),
    atomEntry("undated"),
  ].join("")}</feed>`;
  const failure = "api.gdeltproject.org: fetch failed (UND_ERR_CONNECT_TIMEOUT) after 5 tries";
  const results = await fetchSources(
    config([{ name: "alerts", url: "https://feeds.example/alerts" }]),
    new Date("2026-12-01T10:00:00Z"),
    new Date("2026-12-01T16:00:00Z"),
    {
      gdelt: async () => {
        throw new Error(failure);
      },
      feeds: async () => new Response(feed),
    },
  );
  assert.deepEqual(results[0], {
    name: "gdelt-us",
    articles: [],
    warnings: [`GDELT: 20261201100000–20261201160000 failed: ${failure}`],
    error: failure,
  });
  assert.deepEqual(
    results[1]?.articles.map((a) => a.title),
    ["Story at-since", "Story at-until", "Story late-listed", "Story undated"],
  );
});

test("feeds: relative and protocol-relative links resolve, a permalink guid stands in, and Latin-1 decodes", async () => {
  const atom = `<feed xmlns="http://www.w3.org/2005/Atom" xml:base="https://utility.example/">
    <entry><title>Substation fire</title><link rel="alternate" href="/news/2026/12/01/substation-fire"/></entry></feed>`;
  assert.deepEqual(
    parseFeed(atom, "https://utility.example/feed.xml").map((a) => a.canonical),
    ["https://utility.example/news/2026/12/01/substation-fire"],
  );
  const rss = `<rss version="2.0"><channel>
    <item><title>Storm</title><link>//news.example/2026/12/01/storm</link></item>
    <item><title>Squirrel</title><link>/local/squirrel-outage</link></item>
    <item><title>Guid only</title><guid isPermaLink="true">https://news.example/2026/12/01/guid</guid></item>
    <item><title>Not a link</title><guid isPermaLink="false">tag:news.example,2026:1</guid></item></channel></rss>`;
  assert.deepEqual(
    parseFeed(rss, "https://news.example/rss").map((a) => a.canonical),
    ["https://news.example/2026/12/01/storm", "https://news.example/local/squirrel-outage", "https://news.example/2026/12/01/guid"],
  );
  const latin1 = Buffer.from(
    '<?xml version="1.0" encoding="ISO-8859-1"?><rss><channel><item><title>Apagón en Peñalolén</title><link>https://cl.example/a</link></item></channel></rss>',
    "latin1",
  );
  const articles = await fetchFeed("https://cl.example/rss", async () =>
    new Response(latin1, { headers: { "content-type": "application/rss+xml; charset=ISO-8859-1" } }),
  );
  assert.equal(articles[0]?.title, "Apagón en Peñalolén");
});

test("feed dates: RFC 822 and ISO 8601 only, a zoneless time read as UTC, anything else undated", () => {
  assert.equal(feedTime("Tue, 01 Dec 2026 10:00:00 GMT"), "2026-12-01T10:00:00Z");
  assert.equal(feedTime("Tue, 01 Dec 2026 05:00:00 EST"), "2026-12-01T10:00:00Z");
  assert.equal(feedTime("Tue, 01 Dec 2026 11:00:00 +0100"), "2026-12-01T10:00:00Z");
  assert.equal(feedTime("2026-12-01T10:00:00"), "2026-12-01T10:00:00Z");
  assert.equal(feedTime("2026-12-01T11:00:00+01:00"), "2026-12-01T10:00:00Z");
  assert.equal(feedTime("2026-12-01"), "2026-12-01T00:00:00Z");
  for (const junk of ["01.12.2026 10:00", "01/12/2026", "Update 2", "Tue, 01 Dec 2026 10:00:00 CET", ""]) {
    assert.equal(feedTime(junk), undefined, junk);
  }
});

test("hostile feeds parse in linear time: unclosed tags, a lone '<item ' and endless '<link '", () => {
  const hostile = ["<item>".repeat(200_000), `<rss>${"<item ".repeat(100_000)}`, `<item><title>x</title>${"<link ".repeat(100_000)}</item>`];
  for (const xml of hostile) {
    const started = performance.now();
    parseFeed(xml, "https://feeds.example/");
    const took = performance.now() - started;
    assert.ok(took < 1_500, `${xml.slice(0, 12)}… took ${Math.round(took)} ms`);
  }
});

test("the CLI refuses impossible dates and spans that overflow", () => {
  const now = new Date("2026-12-02T12:00:00Z");
  assert.throws(() => parseIntakeArgs(["--since", "2026-11-31"], now), /--since: "2026-11-31" is not a time/);
  assert.throws(() => parseIntakeArgs(["--since", "2026-02-29"], now), /is not a time/);
  assert.throws(() => parseIntakeArgs(["--since", "99999999999d"], now), /--since: "99999999999d" is not a time/);
  assert.equal(parseIntakeArgs(["--since", "2024-02-29"], now).since.toISOString(), "2024-02-29T00:00:00.000Z");
});
