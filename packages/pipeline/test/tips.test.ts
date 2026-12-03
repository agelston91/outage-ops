// T4.4: readers' tips, from GitHub issues filed through the tip form, into the normal intake.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { QueueItemSchema, loadReference } from "@oo/schema";
import { loadGazetteer } from "../src/geo/gazetteer.ts";
import type { IntakeConfig } from "../src/intake/config.ts";
import { FakeLlm, LlmError } from "../src/intake/llm.ts";
import { loadIntakeRules } from "../src/intake/prefilter.ts";
import { intake, runIntakeDetailed } from "../src/intake/run.ts";
import type { IntakeDeps } from "../src/intake/run.ts";
import { TIP_REPLIES, applyTipActions, makeGitHubApi, parseTip, readTips, tipActions } from "../src/intake/tips.ts";
import type { GitHubApi, Issue } from "../src/intake/tips.ts";

const reference = loadReference(fileURLToPath(new URL("../../../data/reference/", import.meta.url)));
const miniGazetteer = loadGazetteer(fileURLToPath(new URL("./fixtures/geonames-mini/", import.meta.url)), reference.regions);

/** An issue as the tip form files it. */
const formBody = (link: string, what = "A squirrel took out the substation on Dodge Street.") =>
  `### Source link\n\n${link}\n\n### What happened\n\n${what}\n\n### Date\n\n2026-12-01\n\n### Place\n\nOmaha, Nebraska\n`;
const issue = (number: number, link: string, over: Partial<Issue> = {}): Issue => ({ number, title: "Tip: Squirrel blacks out Omaha", body: formBody(link), labels: ["tip"], ...over });

/** A fake GitHub: the open issues, and every call made. */
function fakeGitHub(issues: Issue[]): GitHubApi & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    openIssues: async (label) => issues.filter((i) => i.labels.includes(label)),
    comment: async (n, body) => void calls.push(`comment ${n}: ${body}`),
    addLabel: async (n, label) => void calls.push(`label ${n}: ${label}`),
    close: async (n) => void calls.push(`close ${n}`),
  };
}

test("an issue body with a link gives one Article with that canonical link, via tip, its headline the issue's title", async () => {
  assert.deepEqual(parseTip(formBody("https://www.news.example/omaha-outage?utm_source=x&id=7")), {
    link: "https://www.news.example/omaha-outage?utm_source=x&id=7",
    what: "A squirrel took out the substation on Dodge Street.",
    date: "2026-12-01",
    place: "Omaha, Nebraska",
  });
  const tips = await readTips(fakeGitHub([issue(12, "https://www.news.example/omaha-outage?utm_source=x&id=7")]));
  assert.deepEqual(tips.articles, [
    { url: "https://www.news.example/omaha-outage?utm_source=x&id=7", canonical: "https://www.news.example/omaha-outage?id=7", title: "Squirrel blacks out Omaha", domain: "news.example", via: "tip" },
  ]);
  assert.deepEqual([...tips.issuesOf], [["https://www.news.example/omaha-outage?id=7", [12]]]);
  assert.deepEqual(tips.needLink, []);
});

test("an issue body without a link gives no Article and one comment; it stays open, and isn't asked twice", async () => {
  const noLink = issue(13, "_No response_", { body: `### Source link\n\nsaw it on the news\n\n### What happened\n\nLights out on our street\n` });
  const gh = fakeGitHub([noLink]);
  const tips = await readTips(gh);
  assert.deepEqual(tips.articles, []);
  const actions = tipActions(tips, new Set(), new Set());
  assert.deepEqual(actions, [{ issue: 13, kind: "needs_link" }]);
  await applyTipActions(actions, gh);
  assert.deepEqual(gh.calls, [`comment 13: ${TIP_REPLIES.needs_link}`, "label 13: needs-link"]);
  // A link to the runner's own network is no link: an IP address, localhost, a one-word or local name.
  for (const link of ["http://169.254.169.254/metadata", "http://[::1]/", "http://localhost:8080/", "http://intranet/", "https://router.local/x", "http://0x7f000001/"]) {
    assert.deepEqual(parseTip(formBody(link)).link, undefined, link);
  }
  // Labelled needs-link, it isn't asked again; edited with a link, it is read.
  assert.deepEqual((await readTips(fakeGitHub([{ ...noLink, labels: ["tip", "needs-link"] }]))).needLink, []);
  assert.equal((await readTips(fakeGitHub([{ ...noLink, body: formBody("https://news.example/later"), labels: ["tip", "needs-link"] }]))).articles.length, 1);
});

const config = (maxArticlesPerRun = 50): IntakeConfig => ({
  siteUrl: "https://example.org/",
  windowOverlapHours: 1,
  gdelt: { minIntervalSeconds: 5, retryAfterSeconds: 20, queries: [{ name: "gdelt-us", query: "q-us" }] },
  feeds: [],
  extraction: { model: "claude-sonnet-5-5", effort: "low", maxArticlesPerRun, monthlyTokenBudget: 20_000_000 },
});
/** The model's answer for a story in Omaha (extract-v2's shape). */
const answer = (over: Record<string, unknown> = {}) => ({
  is_power_outage: true,
  cause: "animal",
  agent: "squirrel",
  date: "2026-12-01",
  date_basis: "text",
  place: { city: "Omaha", region: "NE", country: "US" },
  customers: 4000,
  duration_min: null,
  targets: [],
  fire: false,
  confidence: 0.9,
  title_en: null,
  titles_en: [],
  evidence: [{ quote: "a squirrel got into a substation", en: null }],
  ...over,
});
function dataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "oo-tips-"));
  mkdirSync(join(dir, "reference"));
  for (const name of ["agents", "targets", "countries", "regions"]) writeFileSync(join(dir, "reference", `${name}.json`), readFileSync(new URL(`../../../data/reference/${name}.json`, import.meta.url)));
  return dir;
}
const window = { since: new Date("2026-12-01T06:00:00Z"), until: new Date("2026-12-01T18:00:00Z"), now: new Date("2026-12-01T18:00:05Z") };
const newsRow = { url: "https://news1.example/story-1", title: "Squirrel knocks out power to 4,000 in Omaha", seendate: "20261201T100000Z", domain: "news1.example", language: "English", sourcecountry: "United States" };
const deps = (llm: FakeLlm, gh: GitHubApi, maxArticlesPerRun = 50): IntakeDeps => ({
  dataDir: "",
  config: config(maxArticlesPerRun),
  rules: loadIntakeRules(),
  http: { gdelt: async () => new Response(JSON.stringify({ articles: [newsRow] })), feeds: async () => new Response("") },
  llm,
  ref: reference,
  gazetteer: () => miniGazetteer,
  overrides: [],
  fetchText: async () => "A squirrel got into a substation in Omaha on Tuesday and knocked out power to thousands of customers. ".repeat(3),
  github: () => gh,
});

test("a tip joins the run like a source: read before the news, never pre-filtered, and queued even when the model reads no outage", async () => {
  const dir = dataDir();
  // A headline the pre-filter would drop, and a cap of one story: the tip is still read, first.
  const tip = issue(20, "https://tv.example/blackout", { title: "Tip: TV blackout for the big game" });
  const gh = fakeGitHub([tip]);
  const llm = new FakeLlm([answer({ is_power_outage: false, confidence: 0.3 })]);
  const tips = await readTips(gh);
  const run = await runIntakeDetailed({ ...window, dataDir: dir, tips: async () => tips.articles }, deps(llm, gh, 1));
  assert.equal(llm.calls.length, 1);
  assert.equal(run.report.capped, 1, "the news story waits for a later run");
  assert.equal(run.line.sources[0]?.name, "tips");
  const [name] = readdirSync(join(dir, "queue"));
  const queued = QueueItemSchema.parse(JSON.parse(readFileSync(join(dir, "queue", name as string), "utf8")));
  assert.equal(queued.articles[0]?.via, "tip");
  assert.ok(queued.flags.includes("tip_not_outage"));
  assert.equal(existsSync(join(dir, "rejected")), false, "nothing rejected: a person decides a tip");
  assert.deepEqual(tipActions(tips, new Set(run.screened.groups.flat().map((a) => a.canonical)), run.queuedLinks), [{ issue: 20, kind: "queued" }]);
  await applyTipActions([{ issue: 20, kind: "queued" }], gh);
  assert.deepEqual(gh.calls, [`comment 20: ${TIP_REPLIES.queued}`, "label 20: queued", "close 20"]);
});

test("--tips writes each tip's answer, issue numbers and kinds only; a tip already in the data is known", async () => {
  const dir = dataDir();
  const out = join(dir, "handoff", "tips.json");
  const gh = fakeGitHub([issue(30, "https://news.example/omaha"), issue(31, "https://news.example/omaha"), issue(32, "nothing here")]);
  const printed: string[] = [];
  const run = (llm: FakeLlm) => intake(["--since", "12h", "--tips", out], { ...deps(llm, gh), dataDir: dir, now: window.now, print: (l) => printed.push(l) });
  assert.equal(await run(new FakeLlm([answer(), answer()])), 0);
  assert.deepEqual(JSON.parse(readFileSync(out, "utf8")), [
    { issue: 30, kind: "queued" },
    { issue: 31, kind: "queued" },
    { issue: 32, kind: "needs_link" },
  ]);
  assert.ok(printed.includes("Tips: 1 with a link; 2 queued, 0 already known, 0 left for a person, 1 to ask for a link, 0 closed for want of one."), printed.join("\n"));
  // The next run meets the same open issues (the commit job hadn't answered them): their link is known now.
  assert.equal(await run(new FakeLlm([])), 0);
  assert.deepEqual(
    (JSON.parse(readFileSync(out, "utf8")) as { kind: string }[]).map((a) => a.kind),
    ["known", "known", "needs_link"],
  );
  // Without GitHub's variables, --tips is a source that failed, named in the run line.
  const bare = await runIntakeDetailed(
    {
      ...window,
      dataDir: dataDir(),
      tips: async () => {
        throw new Error("--tips needs GITHUB_REPOSITORY");
      },
    },
    deps(new FakeLlm([answer()]), gh),
  );
  assert.match(bare.line.sources[0]?.error ?? "", /GITHUB_REPOSITORY/);
});

test("makeGitHubApi reads open issues with the token, leaves out pull requests, and comments, labels and closes", async () => {
  const sent: { url: string; method: string; auth: string | null; body?: unknown }[] = [];
  const http = async (url: string, init: RequestInit = {}) => {
    sent.push({ url, method: init.method ?? "GET", auth: new Headers(init.headers).get("authorization"), ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
    if (url.includes("/issues?")) {
      // A full first page, then the rest: every page is read.
      if (url.endsWith("page=1")) return new Response(JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ number: 100 + i, title: "Tip: x", labels: ["tip"], pull_request: {} }))));
      return new Response(JSON.stringify([{ number: 5, title: "Tip: a", body: null, labels: [{ name: "tip" }], user: { login: "reader1" }, updated_at: "2026-12-01T00:00:00Z" }, { number: 6, title: "A pull request", pull_request: {}, labels: [] }]));
    }
    return new Response(JSON.stringify({}), { status: 201 });
  };
  const gh = makeGitHubApi("owner/repo", "t0ken", http);
  assert.deepEqual(await gh.openIssues("tip"), [{ number: 5, title: "Tip: a", body: "", labels: ["tip"], author: "reader1", updated: "2026-12-01T00:00:00Z" }]);
  await gh.comment(5, "hi");
  await gh.addLabel(5, "queued");
  await gh.close(5);
  assert.deepEqual(
    sent.map((s) => [s.method, s.url.replace("https://api.github.com/repos/owner/repo", ""), s.body]),
    [
      ["GET", "/issues?state=open&labels=tip&sort=created&direction=asc&per_page=100&page=1", undefined],
      ["GET", "/issues?state=open&labels=tip&sort=created&direction=asc&per_page=100&page=2", undefined],
      ["POST", "/issues/5/comments", { body: "hi" }],
      ["POST", "/issues/5/labels", { labels: ["queued"] }],
      ["PATCH", "/issues/5", { state: "closed", state_reason: "completed" }],
    ],
  );
  assert.ok(sent.every((s) => s.auth === "Bearer t0ken"));
  assert.throws(() => makeGitHubApi("not a repo", "t", http), /owner\/name/);
});

test("a tip's link a model ruled out before is read again and queued, flagged; one a person rejected is known; a declined story is left for a person", async () => {
  const dir = dataDir();
  mkdirSync(join(dir, "rejected"));
  const line = (url: string, reason: string) => JSON.stringify({ canonical: url, url, title: "t", reason, at: "2026-11-30T00:00:00Z" });
  writeFileSync(
    join(dir, "rejected", "2026-11.jsonl"),
    [line("https://news.example/ruled-out", "model:not_outage"), line("https://news.example/by-person", "not_outage"), line("https://news.example/declined", "model:declined")].join("\n") + "\n",
  );
  const gh = fakeGitHub([issue(40, "https://news.example/ruled-out"), issue(41, "https://news.example/by-person"), issue(42, "https://news.example/declined")]);
  const declined = new LlmError("the model declined", { declined: true });
  const llm = new FakeLlm([answer({ is_power_outage: false }), declined, declined]);
  const tips = await readTips(gh, window.now);
  const run = await runIntakeDetailed({ ...window, dataDir: dir, tips: async () => tips.articles }, deps(llm, gh));
  const [name] = readdirSync(join(dir, "queue"));
  const queued = QueueItemSchema.parse(JSON.parse(readFileSync(join(dir, "queue", name as string), "utf8")));
  assert.deepEqual([queued.articles[0]?.url, queued.flags.filter((f) => f.startsWith("tip_"))], ["https://news.example/ruled-out", ["tip_not_outage", "tip_rejected_before"]]);
  const actions = tipActions(tips, new Set(run.screened.groups.flat().map((a) => a.canonical)), run.queuedLinks, run.declinedTips);
  assert.deepEqual(actions, [
    { issue: 40, kind: "queued" },
    { issue: 41, kind: "known" },
    { issue: 42, kind: "declined" },
  ]);
  await applyTipActions([{ issue: 42, kind: "declined" }], gh);
  assert.deepEqual(gh.calls, [`comment 42: ${TIP_REPLIES.declined}`, "label 42: needs-person"]);
  // Left for a person, it isn't read again.
  assert.deepEqual((await readTips(fakeGitHub([issue(42, "https://news.example/declined", { labels: ["tip", "needs-person"] })]))).articles, []);
});

test("a run reads at most 10 tips, 3 from any one filer, oldest first; the rest wait", async () => {
  const many = Array.from({ length: 14 }, (_, i) => issue(50 + i, `https://news.example/t${i}`, { author: i < 5 ? "busy" : `reader${i}` }));
  const tips = await readTips(fakeGitHub(many.reverse()), window.now);
  assert.equal(tips.articles.length, 10);
  assert.equal(tips.waiting, 4);
  assert.deepEqual(
    [...tips.issuesOf.values()].flat(),
    [50, 51, 52, 55, 56, 57, 58, 59, 60, 61],
    "the busy filer's 4th and 5th wait",
  );
});

test("the form's Tip: comes off the headline only as a word of its own, and a needs-link tip left two weeks is closed", async () => {
  assert.equal((await readTips(fakeGitHub([issue(60, "https://news.example/x", { title: "Tipperary blackout after storm" })]))).articles[0]?.title, "Tipperary blackout after storm");
  assert.equal((await readTips(fakeGitHub([issue(61, "https://news.example/y", { title: "[Tip] Squirrel in Cork" })]))).articles[0]?.title, "Squirrel in Cork");
  const noLink = (n: number, updated: string) => issue(n, "_No response_", { body: "### Source link\n\n_No response_\n", labels: ["tip", "needs-link"], updated });
  const tips = await readTips(fakeGitHub([noLink(62, "2026-11-10T00:00:00Z"), noLink(63, "2026-11-25T00:00:00Z")]), window.now);
  assert.deepEqual(tipActions(tips, new Set(), new Set()), [{ issue: 62, kind: "stale" }]);
  const gh = fakeGitHub([]);
  await applyTipActions([{ issue: 62, kind: "stale" }], gh);
  assert.deepEqual(gh.calls, [`comment 62: ${TIP_REPLIES.stale}`, "close 62"]);
});

test("a tip whose story failed to read on three runs is left for a person, so it stops taking a place every run", () => {
  const tips = { articles: [], issuesOf: new Map([["https://news.example/broken", [70]]]), needLink: [], stale: [], waiting: 0 };
  const grouped = new Set(["https://news.example/broken"]);
  assert.deepEqual(tipActions(tips, grouped, new Set(), new Set(), new Map([["https://news.example/broken", 2]])), []);
  assert.deepEqual(tipActions(tips, grouped, new Set(), new Set(), new Map([["https://news.example/broken", 3]])), [{ issue: 70, kind: "declined" }]);
});
