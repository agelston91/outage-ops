// T5.1b: new outages and each month's line posted to the site's Bluesky account, with a FakeClient and a fake clock.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadReference } from "@oo/schema";
import type { Incident } from "@oo/schema";
import { BlueskyAuthError, BlueskyClient, FakeClient, linksOf } from "../src/post/bluesky.ts";
import type { PostRecord, RecentPost } from "../src/post/bluesky.ts";
import { planPosts } from "../src/post/plan.ts";
import { PlanRefused, loadPostingConfig, sendCli, sendPlan } from "../src/post/send.ts";
import { planCli } from "../src/post/plan.ts";
import { graphemes, linkFacet, postText } from "../src/post/text.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const ref = loadReference(here("../../../data/reference/"));
const SITE = "https://agelston91.github.io/outage-ops/";
const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");

/** A published incident a person approved: a squirrel in Topeka on 8 January 2027, added the next day. */
function incident(id: string, over: Partial<Incident> = {}): Incident {
  return {
    id,
    status: "published",
    date: "2027-01-08",
    date_precision: "day",
    title: `Squirrel knocks out power in Topeka (${id})`,
    cause: "animal",
    agent: "squirrel",
    place: { city: "Topeka", region: "KS", country: "US" },
    geo: { lat: 39.04833, lon: -95.67804, precision: "city", source: "geonames" },
    customers: 3000,
    sources: [{ url: `https://news.example/${id}`, title: "Squirrel knocks out power", publisher: "News Example" }],
    origin: "intake",
    reviewed_by: "Ada Reviewer",
    added: "2027-01-09T12:00:00Z",
    updated: "2027-01-09T12:00:00Z",
    ...over,
  } as Incident;
}
const id = (n: number) => `20270108-${String(n).padStart(6, "a")}`;
const plan = (incidents: Incident[], now: Date) => planPosts(incidents, ref, { now, siteUrl: SITE });
const send = (p: ReturnType<typeof plan>, client: FakeClient, now: Date, dailyCap = 5) => sendPlan(p, client, { now, dailyCap, siteUrl: SITE });

test("a fresh approval is posted once, with a card for its page, and the next run posts nothing", async () => {
  const now = new Date("2027-01-10T06:00:00Z");
  const i = incident(id(1));
  const p = plan([i], now);
  assert.deepEqual(p.map((e) => e.key), [`incident/${i.id}/`]);
  const client = new FakeClient();
  const first = await send(p, client, now);
  assert.deepEqual(first.posted, [`incident/${i.id}/`]);
  const record = client.records[0] as PostRecord;
  assert.equal(record.text, `Squirrel · Topeka, KS, US · 8 Jan 2027 · 3,000 customers\n${i.title}\n${SITE}incident/${i.id}/`);
  assert.deepEqual(record.embed, { $type: "app.bsky.embed.external", external: { uri: `${SITE}incident/${i.id}/`, title: i.title, description: "Squirrel · Topeka, KS, US · 8 Jan 2027 · 3,000 customers" } });
  assert.deepEqual(Object.keys(record).sort(), ["createdAt", "embed", "facets", "text"]);
  assert.equal(record.createdAt, iso(now));
  const later = new Date(now.getTime() + 3_600_000);
  const second = await send(plan([i], later), client, later);
  assert.deepEqual([second.posted, second.skipped], [[], [{ key: `incident/${i.id}/`, why: "already posted" }]]);
  assert.equal(client.records.length, 1);
});

test("backfill, changes to old incidents, auto-read incidents and archive rows are never posted", () => {
  const now = new Date("2027-01-10T06:00:00Z");
  const p = plan(
    [
      incident(id(1), { date: "2026-01-08" }), // backfill: the outage a year before added
      incident(id(2), { added: "2026-12-20T12:00:00Z", updated: "2027-01-09T12:00:00Z" }), // an old incident, changed
      incident(id(3), { reviewed_by: "auto" }), // read by the model, no person yet
      incident(id(4), { reviewed_by: undefined }),
      incident(id(5), { status: "retracted", retraction_reason: "Not an outage." } as Partial<Incident>),
      incident(id(6), { added: "2027-01-11T12:00:00Z" }), // added after now
      { ...incident("cs1-0007"), origin: "cs1", cs1_row: 7, added: undefined, updated: undefined, reviewed_by: undefined } as Incident,
    ],
    now,
  );
  // None as a new post (the retracted one gets only its reply, if it was posted).
  assert.deepEqual(p.map((e) => e.key).filter((k) => k.startsWith("incident/")), []);
  // At 3 days after added it is still posted; past that it isn't.
  assert.equal(plan([incident(id(8))], new Date("2027-01-12T12:00:00Z")).length, 1);
  assert.equal(plan([incident(id(8))], new Date("2027-01-12T12:00:01Z")).length, 0);
});

test("the sixth post of a UTC day waits for the next day; earlier posts of the day count", async () => {
  const now = new Date("2027-01-10T06:00:00Z");
  const incidents = [1, 2, 3, 4, 5, 6, 7].map((n) => incident(id(n), { added: `2027-01-09T1${n}:00:00Z` }));
  const client = new FakeClient();
  const first = await send(plan(incidents, now), client, now);
  assert.deepEqual(first.posted, [1, 2, 3, 4, 5].map((n) => `incident/${id(n)}/`), "oldest added first");
  assert.deepEqual(first.skipped.map((s) => s.why), ["5 posts today already", "5 posts today already"]);
  const sameDay = new Date("2027-01-10T23:00:00Z");
  assert.deepEqual((await send(plan(incidents, sameDay), client, sameDay)).posted, []);
  const nextDay = new Date("2027-01-11T00:30:00Z");
  assert.deepEqual((await send(plan(incidents, nextDay), client, nextDay)).posted, [6, 7].map((n) => `incident/${id(n)}/`));
});

test("a 400-grapheme headline is cut, the link stays whole, and the link's byte offsets are right after emoji", () => {
  const page = `${SITE}incident/${id(1)}/`;
  const long = `Белка 🐿️ оставила 👩‍👩‍👧 город ${"⚡ ".repeat(200)}`.slice(0, 600);
  const { text, facets } = postText(incident(id(1), { title: long, customers: null }), page, ref);
  assert.ok(graphemes(text) <= 300, String(graphemes(text)));
  assert.ok(text.endsWith(`…\n${page}`), text.slice(-80));
  assert.ok(text.startsWith("Squirrel · Topeka, KS, US · 8 Jan 2027\n"), "no customers when there's no number");
  assert.equal(facets.length, 1);
  const bytes = Buffer.from(text, "utf8");
  const facet = facets[0] as (typeof facets)[number];
  assert.equal(bytes.subarray(facet.index.byteStart, facet.index.byteEnd).toString("utf8"), page);
  assert.deepEqual(facet.features, [{ $type: "app.bsky.richtext.facet#link", uri: page }]);
  // The English headline when there is one; a month-precision outage reads its month.
  const en = postText(incident(id(2), { title: "Ardilla deja sin luz a Topeka", title_en: "Squirrel leaves Topeka without power", date: "2027-01-01", date_precision: "month" }), page, ref);
  assert.equal(en.text.split("\n")[0], "Squirrel · Topeka, KS, US · Jan 2027 · 3,000 customers");
  assert.equal(en.text.split("\n")[1], "Squirrel leaves Topeka without power");
});

test("a plan with a link or card on another host, a text over 300 graphemes, a facet off its link or a strange field is refused whole", async () => {
  const now = new Date("2027-01-10T06:00:00Z");
  const good = plan([incident(id(1)), incident(id(2))], now);
  const variants: [string, (p: typeof good) => void][] = [
    ["card", (p) => void ((p[1]?.embed as { external: { uri: string } }).external.uri = "https://elsewhere.example/incident/x/")],
    ["facet", (p) => void ((p[1]?.facets[0]?.features[0] as { uri: string }).uri = "https://elsewhere.example/")],
    ["long", (p) => void ((p[1] as { text: string }).text = `${"x".repeat(301)}`)],
    ["offsets", (p) => void ((p[1]?.facets[0] as { index: { byteStart: number } }).index.byteStart -= 1)],
    ["bare link", (p) => void ((p[1] as { text: string }).text += " https://elsewhere.example/")],
    ["field", (p) => void ((p[1] as Record<string, unknown>).labels = { values: [] })],
    ["key", (p) => void ((p[1] as { key: string }).key = "incident/../../x/")],
    ["card page", (p) => void ((p[1]?.embed as { external: { uri: string } }).external.uri = `${SITE}incident/${id(9)}/`)],
  ];
  for (const [name, change] of variants) {
    const p = structuredClone(good);
    change(p);
    const client = new FakeClient();
    await assert.rejects(send(p, client, now), PlanRefused, name);
    assert.equal(client.records.length, 0, `${name}: nothing posted, the first post included`);
  }
  // A reply may carry no card, but a link in it must still be ours: its facet exact, its site our own.
  const text = "Retracted: see https://elsewhere.example/x";
  const reply = { key: `reply:incident/${id(1)}/`, text, facets: [linkFacet(text, "https://elsewhere.example/x")], replyTo: `incident/${id(1)}/` };
  await assert.rejects(send([reply], new FakeClient(), now), /a facet links another site/);
});

test("a 401 posts nothing and fails the run; a 429 stops it; another error skips that post until the next run", async () => {
  const now = new Date("2027-01-10T06:00:00Z");
  const p = plan([1, 2, 3].map((n) => incident(id(n), { added: `2027-01-09T1${n}:00:00Z` })), now);
  const refused = new FakeClient({ status: () => 401 });
  await assert.rejects(send(p, refused, now), BlueskyAuthError);
  assert.equal(refused.records.length, 0);
  const busy = new FakeClient({ status: (n) => (n === 2 ? 429 : undefined) });
  const stopped = await send(p, busy, now);
  assert.deepEqual([stopped.posted, stopped.stoppedEarly], [[`incident/${id(1)}/`], true]);
  const flaky = new FakeClient({ status: (n) => (n === 1 ? 500 : undefined) });
  const skipped = await send(p, flaky, now);
  assert.deepEqual(skipped.posted, [`incident/${id(2)}/`, `incident/${id(3)}/`]);
  assert.match(skipped.skipped[0]?.why ?? "", /^not posted \(HTTP 500\); tried again next run$/);
});

test("a retracted, already-posted incident gets one reply under its post, and the next run adds none", async () => {
  const now = new Date("2027-01-10T06:00:00Z");
  const page = `${SITE}incident/${id(1)}/`;
  const posted: RecentPost = { uri: "at://did:plc:test/app.bsky.feed.post/1", cid: "cid-1", createdAt: "2027-01-09T13:00:00Z", links: [page] };
  const client = new FakeClient({ posts: [posted] });
  const retracted = incident(id(1), { status: "retracted", retraction_reason: "Not an outage report: the story was about a drill.", updated: "2027-01-09T18:00:00Z" } as Partial<Incident>);
  const p = plan([retracted], now);
  assert.deepEqual(p, [{ key: `reply:incident/${id(1)}/`, text: "Retracted: Not an outage report: the story was about a drill.", facets: [], replyTo: `incident/${id(1)}/` }]);
  const report = await send(p, client, now);
  assert.deepEqual(report.posted, [`reply:incident/${id(1)}/`]);
  assert.deepEqual(client.records[0]?.reply, { root: { uri: posted.uri, cid: posted.cid }, parent: { uri: posted.uri, cid: posted.cid } });
  const again = await send(plan([retracted], now), client, now);
  assert.deepEqual([again.posted, again.skipped], [[], [{ key: `reply:incident/${id(1)}/`, why: "already posted" }]]);
  // One never posted gets no reply; one retracted over 30 days ago isn't planned.
  assert.deepEqual((await send(plan([{ ...retracted, id: id(2) }], now), new FakeClient(), now)).skipped, [{ key: `reply:incident/${id(2)}/`, why: "its incident was never posted" }]);
  assert.equal(plan([{ ...retracted, updated: "2026-12-10T17:59:59Z" }], now).length, 0);
});

test("the month's line: nothing on the 6th, then posted once from the 7th, with its page's card", async () => {
  const december = [1, 2, 3].map((n) => incident(`2026121${n}-${String(n).padStart(6, "b")}`, { date: `2026-12-1${n}`, added: "2026-12-20T12:00:00Z", updated: "2026-12-20T12:00:00Z" }));
  assert.deepEqual(plan(december, new Date("2027-01-06T23:59:59Z")), []);
  const now = new Date("2027-01-07T06:00:00Z");
  const p = plan(december, now);
  const page = `${SITE}monthly/2026-12/`;
  assert.deepEqual(p.map((e) => e.key), ["monthly/2026-12/"]);
  assert.equal(p[0]?.text, `Dec '26: 3 outages; animals 3 (squirrels 3); 1 country\n${page}`);
  assert.deepEqual(p[0]?.embed, { $type: "app.bsky.embed.external", external: { uri: page, title: "December 2026", description: "Dec '26: 3 outages; animals 3 (squirrels 3); 1 country" } });
  const client = new FakeClient();
  assert.deepEqual((await send(p, client, now)).posted, ["monthly/2026-12/"]);
  const later = new Date("2027-01-08T06:00:00Z");
  assert.deepEqual((await send(plan(december, later), client, later)).posted, []);
  // A month with no outages has no line.
  assert.deepEqual(plan([], now), []);
});

test("what a post links, read back from its record: the card and the link facets", () => {
  const record: PostRecord = {
    text: "x",
    facets: [{ index: { byteStart: 0, byteEnd: 1 }, features: [{ $type: "app.bsky.richtext.facet#link", uri: `${SITE}incident/a/` }] }],
    embed: { $type: "app.bsky.embed.external", external: { uri: `${SITE}incident/a/`, title: "t", description: "d" } },
    createdAt: "2027-01-10T06:00:00Z",
  };
  assert.deepEqual(linksOf(record), [`${SITE}incident/a/`]);
});

test("BlueskyClient: one session, the records read back by their cursor, a post created; its 401 and 429 are told apart", async () => {
  const calls: { url: string; body?: unknown; auth?: string | null }[] = [];
  const pages = [
    { records: [{ uri: "at://d/app.bsky.feed.post/3", cid: "c3", value: { text: "a", createdAt: "2027-01-09T10:00:00Z", embed: { external: { uri: `${SITE}incident/a/` } } } }], cursor: "next" },
    { records: [{ uri: "at://d/app.bsky.feed.post/2", cid: "c2", value: { text: "b", createdAt: "2026-11-01T10:00:00Z" } }] },
  ];
  const fetcher = async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}), auth: new Headers(init?.headers).get("authorization") });
    if (u.endsWith("com.atproto.server.createSession")) return Response.json({ accessJwt: "jwt", did: "did:plc:test" });
    if (u.includes("com.atproto.repo.listRecords")) return Response.json(u.includes("cursor=next") ? pages[1] : pages[0]);
    if (u.endsWith("com.atproto.repo.createRecord")) return Response.json({ uri: "at://did:plc:test/app.bsky.feed.post/4", cid: "c4" });
    return new Response("no", { status: 404 });
  };
  const client = new BlueskyClient({ handle: "glonzo.test", appPassword: "app-pass", fetch: fetcher });
  const recent = await client.recent(new Date("2026-12-11T00:00:00Z"));
  assert.deepEqual(recent, [{ uri: "at://d/app.bsky.feed.post/3", cid: "c3", createdAt: "2027-01-09T10:00:00Z", links: [`${SITE}incident/a/`] }]);
  await client.post({ text: "hello", facets: [], createdAt: "2027-01-10T06:00:00Z" });
  assert.equal(calls.filter((c) => c.url.endsWith("createSession")).length, 1, "one session a run");
  assert.deepEqual(calls.at(-1)?.body, { repo: "did:plc:test", collection: "app.bsky.feed.post", record: { $type: "app.bsky.feed.post", text: "hello", facets: [], createdAt: "2027-01-10T06:00:00Z" } });
  assert.equal(calls.at(-1)?.auth, "Bearer jwt");
  assert.ok(calls[1]?.url.includes("collection=app.bsky.feed.post") && calls[1]?.url.includes("limit=100"));
  const refusing = new BlueskyClient({ handle: "h", appPassword: "p", fetch: async () => new Response('{"error":"AuthenticationRequired"}', { status: 401 }) });
  await assert.rejects(refusing.recent(new Date()), BlueskyAuthError);
});

test("labelBot adds the bot self-label to the profile record and keeps its other fields", async () => {
  let put: Record<string, unknown> | undefined;
  const fetcher = async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    if (u.endsWith("createSession")) return Response.json({ accessJwt: "jwt", did: "did:plc:test" });
    if (u.includes("com.atproto.repo.getRecord")) return Response.json({ uri: "at://did:plc:test/app.bsky.actor.profile/self", cid: "p1", value: { $type: "app.bsky.actor.profile", displayName: "Glonzo Tracker", description: "Automated.", labels: { $type: "com.atproto.label.defs#selfLabels", values: [{ val: "other" }] } } });
    if (u.endsWith("com.atproto.repo.putRecord")) {
      put = JSON.parse(String(init?.body));
      return Response.json({ uri: "u", cid: "p2" });
    }
    return new Response("no", { status: 404 });
  };
  await new BlueskyClient({ handle: "h", appPassword: "p", fetch: fetcher }).labelBot();
  assert.deepEqual(put, {
    repo: "did:plc:test",
    collection: "app.bsky.actor.profile",
    rkey: "self",
    swapRecord: "p1",
    record: { $type: "app.bsky.actor.profile", displayName: "Glonzo Tracker", description: "Automated.", labels: { $type: "com.atproto.label.defs#selfLabels", values: [{ val: "other" }, { val: "bot" }] } },
  });
});

test("the send command: posting off, or a secret missing, says so and exits 0; the config's site is intake's", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oo-post-"));
  const planFile = join(dir, "plan.json");
  writeFileSync(planFile, JSON.stringify(plan([incident(id(1))], new Date("2027-01-10T06:00:00Z"))));
  const config = join(dir, "posting.json");
  const lines: string[] = [];
  const run = (enabled: boolean, env: Record<string, string>) => {
    writeFileSync(config, JSON.stringify({ enabled, dailyCap: 5, siteUrl: SITE, handle: "" }));
    lines.length = 0;
    return sendCli([planFile], { configPath: config, env, print: (l) => lines.push(l), now: () => new Date("2027-01-10T06:00:00Z") });
  };
  assert.equal(await run(false, { BLUESKY_HANDLE: "h", BLUESKY_APP_PASSWORD: "p" }), 0);
  assert.match(lines.join("\n"), /^Posting is off \(config\/posting\.json "enabled": false\): nothing was sent\.$/m);
  assert.equal(await run(true, { BLUESKY_HANDLE: "h" }), 0);
  assert.match(lines.join("\n"), /BLUESKY_HANDLE and BLUESKY_APP_PASSWORD aren't both set: nothing was sent/);
  assert.doesNotMatch(lines.join("\n"), /\bp\b.*password/i);
  // The real config loads, in its shape, with intake's site. Its values are the owner's to change (on, the handle, the
  // cap) without a test failing: CI and every deploy run these tests.
  const real = loadPostingConfig();
  assert.deepEqual(Object.keys(real).sort(), ["dailyCap", "enabled", "handle", "siteUrl"]);
  assert.equal(real.siteUrl, JSON.parse(readFileSync(here("../../../config/intake.json"), "utf8")).siteUrl);
});

test("the send job's files import only node: modules and each other, so it runs without npm ci", () => {
  for (const file of ["send.ts", "bluesky.ts"]) {
    const source = readFileSync(here(`../src/post/${file}`), "utf8");
    const from = [...source.matchAll(/^import[^;]*?from\s+"([^"]+)";/gms)].map((m) => m[1]);
    assert.doesNotMatch(source, /\bimport\(|\brequire\(/, `${file}: no dynamic import`);
    for (const f of from) assert.match(f ?? "", /^(node:|\.\/bluesky\.ts$)/, `${file} imports ${f}`);
  }
});

// From the review of T5.1b (27 December 2026).

const NOW = new Date("2027-01-10T06:00:00Z");
const postedAt = (n: number, links: string[], createdAt = "2027-01-09T13:00:00Z", replyTo?: string): RecentPost => ({ uri: `at://did:plc:test/app.bsky.feed.post/${n}`, cid: `cid-${n}`, createdAt, links, ...(replyTo ? { replyTo } : {}) });

test("links and control characters are taken out of a retraction's reason, a headline and its card; an entry that would still break a rule is dropped alone", async () => {
  const page1 = `${SITE}incident/${id(1)}/`;
  const retracted = incident(id(1), { status: "retracted", retraction_reason: "A duplicate of https://example.com/story, see http://x.example/y", updated: "2027-01-09T18:00:00Z" } as Partial<Incident>);
  const fresh = incident(id(2), { title: "Squirrel\u0008 outage (https://news.example/a) in Topeka\u0001" });
  const p = plan([retracted, fresh], NOW);
  assert.deepEqual(p.map((e) => e.key), [`reply:incident/${id(1)}/`, `incident/${id(2)}/`]);
  assert.equal(p[0]?.text, "Retracted: A duplicate of (link removed), see (link removed)");
  const own = `${SITE}incident/${id(2)}/`;
  assert.equal(p[1]?.text.split("\n")[1], "Squirrel outage in Topeka");
  assert.doesNotMatch(p[1]?.text.replace(own, "") ?? "", /http|[\u0000-\u0009\u000b-\u001f]/i);
  assert.equal(p[1]?.embed?.external.title, "Squirrel outage in Topeka");
  const report = await send(p, new FakeClient({ posts: [postedAt(1, [page1])] }), NOW);
  assert.deepEqual(report.posted, [`reply:incident/${id(1)}/`, `incident/${id(2)}/`]);
  // A place too long to leave room for any headline: that entry is dropped, with why, and the rest go on.
  const drops: [string, string][] = [];
  const kept = planPosts([incident(id(3), { place: { city: "X".repeat(400), country: "US" } }), incident(id(4))], ref, { now: NOW, siteUrl: SITE, onDrop: (key, why) => drops.push([key, why]) });
  assert.deepEqual(kept.map((e) => e.key), [`incident/${id(4)}/`]);
  assert.deepEqual(drops.map(([k]) => k), [`incident/${id(3)}/`]);
  assert.match(drops[0]?.[1] ?? "", /no room for the headline/);
});

test("labelBot makes a profile only when the account has none (RecordNotFound), with swapRecord null; another 400 stops it", async () => {
  const run = async (getRecord: Response) => {
    let put: Record<string, unknown> | undefined;
    const fetcher = async (url: string | URL, init?: RequestInit) => {
      const u = String(url);
      if (u.endsWith("createSession")) return Response.json({ accessJwt: "jwt", did: "did:plc:test" });
      if (u.includes("com.atproto.repo.getRecord")) return getRecord;
      if (u.endsWith("com.atproto.repo.putRecord")) {
        put = JSON.parse(String(init?.body));
        return Response.json({ uri: "u", cid: "p2" });
      }
      return new Response("no", { status: 404 });
    };
    await new BlueskyClient({ handle: "h", appPassword: "p", fetch: fetcher }).labelBot();
    return put;
  };
  assert.deepEqual(await run(Response.json({ error: "RecordNotFound", message: "Could not locate record" }, { status: 400 })), {
    repo: "did:plc:test",
    collection: "app.bsky.actor.profile",
    rkey: "self",
    swapRecord: null,
    record: { $type: "app.bsky.actor.profile", labels: { $type: "com.atproto.label.defs#selfLabels", values: [{ val: "bot" }] } },
  });
  await assert.rejects(run(Response.json({ error: "InvalidRequest" }, { status: 400 })), /getRecord: HTTP 400/);
});

test("a post whose result is unknown (a 5xx, a network error) counts toward the day's cap; a 4xx doesn't", async () => {
  const p = plan([1, 2, 3].map((n) => incident(id(n), { added: `2027-01-09T1${n}:00:00Z` })), NOW);
  const unknown = await send(p, new FakeClient({ status: (n) => (n === 1 ? 503 : undefined) }), NOW, 2);
  assert.deepEqual(unknown.posted, [`incident/${id(2)}/`]);
  assert.deepEqual(unknown.skipped.map((s) => s.why), ["not posted (HTTP 503); tried again next run", "2 posts today already"]);
  const refused = await send(p, new FakeClient({ status: (n) => (n === 1 ? 400 : undefined) }), NOW, 2);
  assert.deepEqual(refused.posted, [`incident/${id(2)}/`, `incident/${id(3)}/`]);
});

test("a 429 while reading the account's posts stops the run and passes; a 401 there, or from a post after the first, fails it", async () => {
  const p = plan([1, 2].map((n) => incident(id(n), { added: `2027-01-09T1${n}:00:00Z` })), NOW);
  const busy = new FakeClient({ status: (n) => (n === 0 ? 429 : undefined) });
  const report = await send(p, busy, NOW);
  assert.deepEqual([report.posted, report.stoppedEarly, busy.records.length], [[], true, 0]);
  assert.deepEqual(report.skipped.map((s) => s.why), [0, 1].map(() => "not tried: Bluesky asked for fewer requests (HTTP 429)"));
  const second = new FakeClient({ status: (n) => (n === 2 ? 401 : undefined) });
  await assert.rejects(send(p, second, NOW), BlueskyAuthError);
  assert.deepEqual(second.records.map((r) => r.embed?.external.uri), [`${SITE}incident/${id(1)}/`]);
});

test("a retraction is answered once, under the oldest post that links its incident, whichever post an earlier reply is under", async () => {
  const page1 = `${SITE}incident/${id(1)}/`;
  const retracted = incident(id(1), { status: "retracted", retraction_reason: "Not an outage.", updated: "2027-01-09T18:00:00Z" } as Partial<Incident>);
  const older = postedAt(1, [page1], "2027-01-09T13:00:00Z");
  const handMade = postedAt(2, [`https://bsky.app/elsewhere`, page1], "2027-01-09T16:00:00Z");
  const fresh = new FakeClient({ posts: [handMade, older] });
  await send(plan([retracted], NOW), fresh, NOW);
  assert.deepEqual(fresh.records[0]?.reply?.parent, { uri: older.uri, cid: older.cid });
  const answered = new FakeClient({ posts: [older, handMade, { ...postedAt(3, [], "2027-01-09T19:00:00Z", handMade.uri), retraction: true }] });
  const report = await send(plan([retracted], NOW), answered, NOW);
  assert.deepEqual([report.posted, answered.records.length], [[], 0]);
});

test("the plan's order: replies, the month's line, then outages oldest added first, whatever their ids and dates", () => {
  const now = new Date("2027-01-07T06:00:00Z");
  const december = incident("20261215-cccccc", { date: "2026-12-15", added: "2026-12-20T12:00:00Z" });
  const late = incident("20270101-aaaaaa", { date: "2027-01-05", added: "2027-01-06T12:00:00Z" });
  const early = incident("20270106-bbbbbb", { date: "2027-01-06", added: "2027-01-05T09:00:00Z" });
  const retracted = incident("20270102-dddddd", { status: "retracted", retraction_reason: "No.", updated: "2027-01-06T00:00:00Z" } as Partial<Incident>);
  assert.deepEqual(plan([late, retracted, december, early], now).map((e) => e.key), ["reply:incident/20270102-dddddd/", "monthly/2026-12/", "incident/20270106-bbbbbb/", "incident/20270101-aaaaaa/"]);
  // A previous month with no outages has no line, though an older one has some.
  assert.deepEqual(plan([incident("20261115-eeeeee", { date: "2026-11-15", added: "2026-11-20T12:00:00Z" })], now).map((e) => e.key), []);
});

test("the edges: 7 days from outage to added, merged incidents, a cause-only header, the card's English title", () => {
  const at = (added: string) => plan([incident(id(1), { date: "2027-01-02", added })], new Date("2027-01-09T12:00:00Z")).length;
  assert.equal(at("2027-01-09T00:00:00Z"), 1, "7 days to the second");
  assert.equal(at("2027-01-09T00:00:01Z"), 0);
  assert.equal(plan([incident(id(2), { status: "merged", merged_into: id(3) } as Partial<Incident>)], NOW).length, 0);
  const weather = postText(incident(id(4), { agent: undefined, cause: "weather", place: { region: "ON", country: "CA" } } as Partial<Incident>), `${SITE}incident/${id(4)}/`, ref);
  assert.equal(weather.text.split("\n")[0], "Weather · ON, CA · 8 Jan 2027 · 3,000 customers");
  const en = plan([incident(id(5), { title: "Ardilla deja sin luz", title_en: "Squirrel cuts power" })], NOW)[0];
  assert.equal(en?.embed?.external.title, "Squirrel cuts power");
});

test("a post linking our page on another host still counts as posted", async () => {
  const p = plan([incident(id(1))], NOW);
  const client = new FakeClient({ posts: [postedAt(1, [`https://glonzo.example/incident/${id(1)}/`])] });
  assert.deepEqual((await send(p, client, NOW)).skipped, [{ key: `incident/${id(1)}/`, why: "already posted" }]);
});

test("a reply's facets get the same address checks: userinfo, another host, a case change, http, a port, an encoded ..", async () => {
  for (const uri of [`https://agelston91.github.io@evil.example/outage-ops/`, "https://agelston91.github.io/outage-ops.evil/", "https://AGELSTON91.github.io/outage-ops/", "http://agelston91.github.io/outage-ops/", "https://agelston91.github.io:444/outage-ops/", "https://agelston91.github.io/outage-ops/%2e%2e/x"]) {
    const text = `Retracted: see ${uri}`;
    const reply = { key: `reply:incident/${id(1)}/`, text, facets: [linkFacet(text, uri)], replyTo: `incident/${id(1)}/` };
    await assert.rejects(send([reply], new FakeClient(), NOW), PlanRefused, uri);
  }
});

test("listRecords stops at a page whose records are all older than the 30 days, though it has a cursor", async () => {
  let pages = 0;
  const fetcher = async (url: string | URL) => {
    const u = String(url);
    if (u.endsWith("createSession")) return Response.json({ accessJwt: "jwt", did: "did:plc:test" });
    pages++;
    return Response.json({ records: [{ uri: "at://d/app.bsky.feed.post/1", cid: "c1", value: { text: "old", createdAt: "2026-10-01T00:00:00Z" } }], cursor: "more" });
  };
  assert.deepEqual(await new BlueskyClient({ handle: "h", appPassword: "p", fetch: fetcher }).recent(new Date("2026-12-11T00:00:00Z")), []);
  assert.equal(pages, 1);
});

test("--now needs a time zone: a bare time would be the machine's local time", () => {
  assert.throws(() => planCli(["--plan", "--now", "2027-01-07T06:00:00"], { dataDir: here("../../../data/"), print: () => undefined }), /--now needs its time zone/);
});

// From the delta check of T5.1b's fixes (27 December 2026).

test("a reason's links to our own pages stay links, with facets; a place's tab or link is cleaned; only rule breaks and no room are dropped", async () => {
  const page1 = `${SITE}incident/${id(1)}/`;
  const dup = `${SITE}incident/${id(9)}/`;
  const retracted = incident(id(1), { status: "retracted", retraction_reason: `Duplicate of ${dup}.`, updated: "2027-01-09T18:00:00Z" } as Partial<Incident>);
  const p = plan([retracted], NOW);
  assert.equal(p[0]?.text, `Retracted: Duplicate of ${dup}.`);
  assert.deepEqual(p[0]?.facets, [linkFacet(p[0]?.text ?? "", dup)]);
  assert.deepEqual((await send(p, new FakeClient({ posts: [postedAt(1, [page1])] }), NOW)).posted, [`reply:incident/${id(1)}/`]);
  // A tab and a link in a place's name come out of the header; the post goes.
  const placed = plan([incident(id(2), { place: { city: "Topeka\tKS https://evil.example/", region: "KS", country: "US" } })], NOW);
  assert.equal(placed[0]?.text.split("\n")[0], "Squirrel · Topeka KS, KS, US · 8 Jan 2027 · 3,000 customers");
  // An entry that builds but fails send's checks (here a key send won't take) is dropped alone, with checkPlan's reason.
  const drops: [string, string][] = [];
  const kept = planPosts([incident("20270108-AAAAAA"), incident(id(4))], ref, { now: NOW, siteUrl: SITE, onDrop: (key, why) => drops.push([key, why]) });
  assert.deepEqual(kept.map((e) => e.key), [`incident/${id(4)}/`]);
  assert.deepEqual(drops, [["incident/20270108-AAAAAA/", "entry 1: its key names none of our pages"]]);
  // A programming error isn't a drop: the plan fails, so the job does.
  assert.throws(() => plan([{ ...incident(id(5)), place: undefined } as unknown as Incident], NOW), TypeError);
});

test("a hand-written reply under our post isn't the retraction: the retraction still goes, once", async () => {
  const page1 = `${SITE}incident/${id(1)}/`;
  const ours = postedAt(1, [page1]);
  const powerBack = { ...postedAt(2, [], "2027-01-09T15:00:00Z", ours.uri), retraction: false };
  const retracted = incident(id(1), { status: "retracted", retraction_reason: "Not an outage.", updated: "2027-01-09T18:00:00Z" } as Partial<Incident>);
  const client = new FakeClient({ posts: [ours, powerBack] });
  assert.deepEqual((await send(plan([retracted], NOW), client, NOW)).posted, [`reply:incident/${id(1)}/`]);
  assert.deepEqual((await send(plan([retracted], NOW), client, NOW)).posted, [], "and once: the reply posted counts");
  // Read back from a record, a reply is the retraction when its text says so.
  assert.equal(linksOf({}).length, 0);
});
