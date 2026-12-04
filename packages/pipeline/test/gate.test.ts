// T5.2: the auto-publish gate report. Temporary data folders, no network, no model.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ScoreLineSchema, loadReference } from "@oo/schema";
import type { Extractor, ReviewLine, ScoreLine } from "@oo/schema";
import { DEFAULT_GOLD, DEFAULT_TEXTS, parseEvalArgs, recordScore, scoreToRecord } from "../src/eval/extract-eval.ts";
import type { EvalAnswer, Gold } from "../src/eval/gold.ts";
import { eligibility, wilsonLower } from "../src/gate/eligible.ts";
import type { GateFacts } from "../src/gate/eligible.ts";
import { formatReport, gateReport, sampleSeed } from "../src/gate/report.ts";
import { independentSources, loadDomains, registrableDomain } from "../src/gate/sources.ts";
import { loadIntakeConfig } from "../src/intake/config.ts";
import { currentExtractor } from "../src/intake/extract.ts";
import { stableJson } from "../src/json.ts";
import { validateScores } from "../src/validate.ts";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const ref = loadReference(join(repo, "data/reference"));
const config = loadIntakeConfig();
const setup = currentExtractor(config, ref);
const domains = loadDomains();
type Article = NonNullable<ReviewLine["articles"]>[number];
const art = (url: string, title: string, via: Article["via"] = "rss", published = "2026-11-01T10:00:00Z"): Article => ({ url, title, published, via });

// ---------------------------------------------------------------------------------------------------------------
// Independent sources

test("registrableDomain: the host without www., cut to two labels, or three under a two-part suffix", () => {
  assert.equal(registrableDomain("https://www.bbc.co.uk/news/x", domains.suffixes), "bbc.co.uk");
  assert.equal(registrableDomain("https://news.yahoo.com/x", domains.suffixes), "yahoo.com");
  assert.equal(registrableDomain("https://www.abc.net.au/news/x", domains.suffixes), "abc.net.au");
  assert.equal(registrableDomain("https://KSNT.com/x", domains.suffixes), "ksnt.com");
});

test("sources: wire copies are one, a platform never counts, two outlets' own headlines are two", () => {
  const wire = "Squirrel knocks out power to 4,000 customers in Topeka on Tuesday morning";
  assert.equal(
    independentSources([art("https://ksnt.com/a", wire), art("https://kake.com/b", wire), art("https://wibw.com/c", wire), art("https://www.youtube.com/watch?v=x", wire)], domains),
    1,
  );
  // The live Reno item: the station's story, its YouTube copy and a wisevoter.com rewrite.
  assert.equal(
    independentSources(
      [
        art("https://www.2news.com/news/local/power-outage-reno", "Power outage hits thousands in Reno after equipment failure"),
        art("https://www.youtube.com/watch?v=reno", "Power outage hits thousands in Reno after equipment failure"),
        art("https://wisevoter.com/news/reno-outage", "Thousands lose power in Reno as NV Energy equipment fails"),
      ],
      domains,
    ),
    1,
  );
  assert.equal(
    independentSources([art("https://ksnt.com/a", "Squirrel blamed for Topeka outage that hit 4,000"), art("https://wibw.com/c", "Evergy says animal caused Tuesday blackout in Topeka")], domains),
    2,
  );
  assert.equal(
    independentSources([art("https://ksnt.com/a", "Squirrel blamed for Topeka outage that hit 4,000"), art("https://www.ksnt.com/b", "Evergy says animal caused Tuesday blackout in Topeka")], domains),
    1,
  );
  // Four words never group in the copy grouping; the same words still share a group here.
  assert.equal(independentSources([art("https://ksnt.com/a", "Squirrel causes Topeka outage"), art("https://wibw.com/c", "Squirrel causes Topeka outage")], domains), 1);
  assert.equal(independentSources([art("https://news.ssbcrack.com/a", "Squirrel causes outage in Topeka for thousands")], domains), 0);
  assert.equal(
    independentSources([art("https://ksnt.com/a", "Squirrel blamed for Topeka outage that hit 4,000"), art("https://wibw.com/c", "Evergy says animal caused Tuesday blackout in Topeka", "tip")], domains),
    1,
  );
});

test("sources: rewrite and syndication sites seen in the real queue are platforms", () => {
  const story = art("https://www.wsoctv.com/news/local/squirrel-outage", "Squirrel knocks out power to thousands in Charlotte");
  for (const url of ["https://www.aol.com/news/x", "https://www.el-balad.com/x", "https://www.thecooldown.com/x", "https://youtu.be/x", "https://uk.news.yahoo.co.uk/x", "https://news.yahoo.co.jp/x"]) {
    assert.equal(independentSources([story, art(url, "Thousands lose power after squirrel gets into Charlotte substation")], domains), 1, url);
  }
});

test("sources: a copy whose headline gained a tail is the same source (q-614d727106)", () => {
  const nbc = art("https://www.nbc26.com/news/local-news/we-energies-reporting-thousands-of-power-outages", "Raccoon causes thousands of We Energies power outages");
  const tmj = art("https://www.tmj4.com/news/local-news/raccoon-causes-thousands-of-we-energies-power-outages-in-northeast-wisconsin", "Raccoon causes thousands of We Energies power outages in northeast Wisconsin");
  const wbay = art("https://www.wbay.com/2021/09/10/we-energies-reports-thousands-customers-without-power/", "Raccoon responsible for power outage in Outagamie County");
  assert.equal(independentSources([nbc, tmj], domains), 1);
  assert.equal(independentSources([nbc, tmj, wbay], domains), 2);
  // Under 5 words, only the same words join.
  assert.equal(independentSources([art("https://ksnt.com/a", "Topeka power outage"), art("https://wibw.com/c", "Topeka power outage update")], domains), 2);
});

// ---------------------------------------------------------------------------------------------------------------
// Eligibility

const twoSources = [art("https://ksnt.com/a", "Squirrel blamed for Topeka outage that hit 4,000"), art("https://wibw.com/c", "Evergy says animal caused Tuesday blackout in Topeka")];
const facts = (over: Partial<GateFacts> = {}): GateFacts => ({
  extractors: [setup],
  articles: twoSources,
  confidence: 0.95,
  geocode: "high",
  flags: [],
  near: [],
  cause: "animal",
  date: "2026-11-01",
  precision: "city",
  ...over,
});

test("eligibility: all rules pass, and each failing alone gives its reason", () => {
  assert.deepEqual(eligibility(facts(), setup, domains), { eligible: true, reasons: [] });
  const fallback: Extractor = { ...setup, model: "claude-opus-5-5" };
  const cases: [Partial<GateFacts>, string][] = [
    [{ confidence: 0.89 }, "confidence"],
    [{ geocode: "medium" }, "geocode"],
    [{ flags: ["headline_only"] }, "flags"],
    [{ near: ["20261101-aaaaaa"] }, "near"],
    [{ articles: [twoSources[0] as Article] }, "sources"],
    [{ cause: "cyber" }, "cause"],
    [{ cause: "vandalism" }, "cause"],
    [{ deaths: 1 }, "deaths"],
    [{ date: "2026-11" }, "date"],
    [{ precision: "region" }, "precision"],
    [{ articles: [...twoSources, art("https://ksnt.com/l", "An old lead", "lead")] }, "lead"],
    [{ extractors: [setup, fallback] }, "setup"],
    [{ extractors: [] }, "setup"],
  ];
  for (const [over, reason] of cases) assert.deepEqual(eligibility(facts(over), setup, domains), { eligible: false, reasons: [reason] }, reason);
  // A fact the line doesn't hold fails its rule.
  for (const field of ["confidence", "geocode", "flags", "near"] as const) {
    const { [field]: _gone, ...without } = facts();
    assert.deepEqual(eligibility(without, setup, domains), { eligible: false, reasons: [field] }, field);
  }
  // Left out, a fact from the incident counts as passing.
  const { cause: _c, date: _d, precision: _p, ...noIncident } = facts();
  assert.equal(eligibility(noIncident, setup, domains).eligible, true);
});

test("wilsonLower: the 95% lower bound", () => {
  assert.equal(Math.round(wilsonLower(95, 100) * 100) / 100, 0.89);
  assert.equal(wilsonLower(0, 0), 0);
  assert.ok(wilsonLower(100, 100) < 1);
});

// ---------------------------------------------------------------------------------------------------------------
// The report on a temporary data folder

const hex = (n: number, width: number) => createHash("sha1").update(String(n)).digest("hex").slice(0, width);
const day = (n: number) => new Date(Date.UTC(2026, 9, 1 + n, 12)).toISOString().replace(/\.\d{3}Z$/, "Z");

type Dec = {
  n: number;
  /** Days after 2 October 2026. */
  on?: number;
  decision?: "approve" | "reject" | "merge";
  changed?: string[];
  reason?: string;
  extractors?: Extractor[];
  confidence?: number;
  seconds?: number;
  reviewer?: string;
  cause?: string;
  agent?: string;
  deaths?: number;
  sources?: string[];
  articles?: Article[];
};

class Folder {
  dir = mkdtempSync(join(tmpdir(), "oo-gate-"));
  lines: string[] = [];
  constructor() {
    this.put("eval/gold.csv", "id,url\n1,https://a.example/\n");
  }
  put(rel: string, text: string) {
    const file = join(this.dir, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  get goldSha() {
    return createHash("sha256").update(readFileSync(join(this.dir, "eval/gold.csv"))).digest("hex");
  }
  idOf(n: number) {
    return `20261101-${hex(n, 6)}`;
  }
  incident(id: string, d: Dec) {
    const urls = d.sources ?? ["https://ksnt.com/a", "https://wibw.com/c"].map((u) => `${u}${d.n}`);
    const cause = d.cause ?? "animal";
    const agent = d.agent ?? (cause === "animal" ? "squirrel" : undefined);
    this.put(
      `incidents/2026/11/${id}.json`,
      stableJson({
        ...(agent ? { agent } : {}),
        cause,
        date: "2026-11-01",
        date_precision: "day",
        ...(d.deaths !== undefined ? { deaths: d.deaths } : {}),
        geo: { geonames_id: 4280539, lat: 39.04833, lon: -95.67804, precision: "city", source: "geonames" },
        id,
        origin: "intake",
        place: { city: "Topeka", country: "US", region: "KS" },
        sources: urls.map((url) => ({ publisher: "Example", title: "A headline", url })),
        status: "published",
        title: `Outage ${d.n}`,
      }),
    );
  }
  decide(d: Dec) {
    const decision = d.decision ?? "approve";
    const id = this.idOf(d.n);
    if (decision !== "reject") this.incident(id, d);
    const line: Record<string, unknown> = {
      at: day(d.on ?? 0),
      reviewer: d.reviewer ?? "owner",
      qid: `q-${hex(d.n, 10)}`,
      decision,
      ...(decision === "reject" ? { reason: d.reason ?? "not_outage" } : { id }),
      seconds: d.seconds ?? 20,
      via: "rss",
      extractors: d.extractors ?? [setup],
      confidence: d.confidence ?? 0.95,
      geocode: "high",
      articles: d.articles ?? [art(`https://ksnt.com/a${d.n}`, "Squirrel blamed for Topeka outage that hit 4,000"), art(`https://wibw.com/c${d.n}`, "Evergy says animal caused Tuesday blackout in Topeka")],
      near: [],
      flags: [],
      ...(decision === "approve" ? { changed: d.changed ?? [] } : {}),
    };
    this.lines.push(JSON.stringify(line));
    return id;
  }
  raw(line: Record<string, unknown>) {
    this.lines.push(JSON.stringify(line));
  }
  score(over: Partial<ScoreLine> = {}) {
    const line: ScoreLine = { at: "2026-12-04T10:00:00Z", extractor: setup, gold_sha256: this.goldSha, n: 72, valid: 72, tp: 29, fp: 1, fn: 0, tn: 42, ...over };
    mkdirSync(join(this.dir, "eval"), { recursive: true });
    appendFileSync(join(this.dir, "eval/scores.jsonl"), `${JSON.stringify(line)}\n`);
  }
  write(order: string[] = this.lines) {
    this.put("reviews/2026-11.jsonl", order.join("\n") + "\n");
    return this.dir;
  }
}

/** 100 eligible approvals over 30 days, `changed` of them with a changed field, and a passing eval line. */
function hundred(opts: { n?: number; days?: number; changed?: number } = {}): Folder {
  const f = new Folder();
  const n = opts.n ?? 100;
  for (let i = 0; i < n; i++) f.decide({ n: i, on: Math.round(((opts.days ?? 30) * i) / Math.max(1, n - 1)), ...(i < (opts.changed ?? 5) ? { changed: ["customers"] } : {}) });
  f.score();
  return f;
}

test("the gate: 100 eligible over 30 days, 95 unchanged and an eval precision of 0.97 is met", async () => {
  const r = await gateReport(hundred().write(), config);
  assert.equal(r.met, true, r.unmet.join(", "));
  assert.deepEqual(r.unmet, []);
  assert.equal(r.eligible.n, 100);
  assert.equal(r.eligible.unchanged, 95);
  assert.equal(r.eligible.rate, 0.95);
  assert.equal(Math.round(r.eligible.lower95 * 100) / 100, 0.89);
  assert.equal(r.eligible.last100, 0.95);
  assert.equal(Math.round((r.evalPrecision ?? 0) * 100) / 100, 0.97);
  assert.equal(r.from, day(0));
  assert.equal(r.to, day(30));
  assert.deepEqual(r.changedFields, { customers: 5 });
  const md = formatReport(r);
  for (const line of md.split("\n").filter((l) => /^(pass|FAIL) /.test(l))) assert.match(line, /^pass /);
  assert.equal(md.split("\n").filter((l) => /^(pass|FAIL) /.test(l)).length, 4);
});

test("the gate: one condition short gives FAIL on that one", async () => {
  const unmet = async (f: Folder) => (await gateReport(f.write(), config)).unmet;
  assert.deepEqual(await unmet(hundred({ n: 99, changed: 4 })), ["eligible"]);
  assert.deepEqual(await unmet(hundred({ days: 27 })), ["days"]);
  assert.deepEqual(await unmet(hundred({ changed: 6 })), ["unchanged"]);
  const otherSetup = new Folder();
  for (let i = 0; i < 100; i++) otherSetup.decide({ n: i, on: Math.round((30 * i) / 99), ...(i < 5 ? { changed: ["customers"] } : {}) });
  otherSetup.score({ extractor: { ...setup, effort: "high" } });
  assert.deepEqual(await unmet(otherSetup), ["eval"]);
  const oldGold = hundred();
  oldGold.put("eval/gold.csv", "id,url\n1,https://a.example/\n2,https://b.example/\n");
  assert.deepEqual(await unmet(oldGold), ["eval"]);
  const weak = new Folder();
  for (let i = 0; i < 100; i++) weak.decide({ n: i, on: Math.round((30 * i) / 99), ...(i < 5 ? { changed: ["customers"] } : {}) });
  weak.score({ tp: 28, fp: 2 });
  assert.deepEqual(await unmet(weak), ["eval"]);
  // The newest line for the setup counts: an older passing one doesn't save a newer failing one.
  weak.score({ at: "2026-11-01T10:00:00Z", tp: 30, fp: 0 });
  assert.deepEqual(await unmet(weak), ["eval"]);
  // A line where some article had no reading never counts, however good its precision.
  const partial = new Folder();
  for (let i = 0; i < 100; i++) partial.decide({ n: i, on: Math.round((30 * i) / 99), ...(i < 5 ? { changed: ["customers"] } : {}) });
  partial.score({ valid: 71, tp: 29, fp: 0, fn: 0, tn: 43 });
  assert.deepEqual(await unmet(partial), ["eval"]);
});

test("lines read by another model, or with another prompt hash, or with a lead, aren't counted", async () => {
  const f = new Folder();
  f.decide({ n: 1 });
  f.decide({ n: 2, extractors: [{ ...setup, model: "claude-opus-5-5" }] });
  f.decide({ n: 3, extractors: [{ ...setup, prompt_sha256: "0".repeat(64) }] });
  f.decide({ n: 4, extractors: [setup, { ...setup, prompt: "translate-v1" }] });
  f.decide({ n: 5, articles: [art("https://ksnt.com/l", "Squirrel blamed for Topeka outage that hit 4,000", "lead"), art("https://wibw.com/c", "Evergy says animal caused Tuesday blackout in Topeka")] });
  const r = await gateReport(f.write(), config);
  assert.equal(r.counted, 1);
  assert.equal(r.eligible.n, 1);
});

test("facts from the incident: a cause a later correction changed passes, and the approval is changed", async () => {
  const f = new Folder();
  const id = f.decide({ n: 1, on: 0, cause: "vandalism" });
  f.raw({ at: day(10), reviewer: "owner", decision: "correct", id, changed: ["cause"], seconds: 30 });
  const r = await gateReport(f.write(), config);
  assert.equal(r.eligible.n, 1);
  assert.equal(r.eligible.unchanged, 0);
  assert.deepEqual(r.changedFields, { cause: 1 });
});

test("unchanged: an approval whose incident was retracted later, after the 90 days, didn't stand", async () => {
  const f = new Folder();
  const id = f.decide({ n: 1, on: 0 });
  const file = join(f.dir, `incidents/2026/11/${id}.json`);
  const incident = JSON.parse(readFileSync(file, "utf8"));
  writeFileSync(file, stableJson({ ...incident, status: "retracted", retraction_reason: "Not an outage.", updated: "2027-03-01" }));
  f.raw({ at: "2027-03-01T12:00:00Z", reviewer: "owner", decision: "retract", id, reason: "Not an outage.", seconds: 5 });
  const r = await gateReport(f.write(), config);
  assert.equal(r.eligible.n, 1);
  assert.equal(r.eligible.unchanged, 0);
});

test("facts from the incident: unchanged vandalism isn't eligible; a cause the reviewer changed, or a reject, passes", async () => {
  const f = new Folder();
  f.decide({ n: 1, cause: "vandalism" });
  f.decide({ n: 2, cause: "vandalism", changed: ["cause"] });
  f.decide({ n: 3, decision: "reject", reason: "not_outage" });
  f.decide({ n: 4, deaths: 2 });
  f.decide({ n: 5, deaths: 2, changed: ["deaths"] });
  const r = await gateReport(f.write(), config);
  assert.equal(r.counted, 5);
  assert.equal(r.eligible.n, 3);
  assert.equal(r.eligible.unchanged, 0);
  assert.deepEqual(r.changedFields, { cause: 1, deaths: 1 });
  assert.deepEqual(r.rejects, { not_outage: 1 });
  assert.equal(r.livePrecision, 1 - 1 / 3);
});

test("unchanged: cosmetic fields and a tidied source are; a lost source, a count, a reject and a merge aren't", async () => {
  const f = new Folder();
  f.decide({ n: 1, changed: ["title"] });
  f.decide({ n: 2, changed: ["sources"] });
  f.decide({ n: 3, sources: ["https://ksnt.com/a3"] });
  f.decide({ n: 4, changed: ["customers"] });
  f.decide({ n: 5, decision: "reject", reason: "duplicate" });
  f.decide({ n: 6, decision: "merge" });
  // A platform's link the incident dropped doesn't make an approval changed.
  f.decide({ n: 7, articles: [art("https://ksnt.com/a7", "Squirrel blamed for Topeka outage that hit 4,000"), art("https://wibw.com/c7", "Evergy says animal caused Tuesday blackout in Topeka"), art("https://www.youtube.com/watch?v=7", "Squirrel blamed for Topeka outage that hit 4,000")] });
  const r = await gateReport(f.write(), config);
  assert.equal(r.eligible.n, 7);
  assert.equal(r.eligible.unchanged, 3);
  assert.equal(r.missedDuplicates, 2);
  const unchanged = r.eligibleUnchanged.map((u) => u.id).sort();
  assert.deepEqual(unchanged, [f.idOf(1), f.idOf(2), f.idOf(7)].sort());
});

test("unchanged: a correction within 90 days changes it, one after 120 days doesn't, a retraction within 90 days does", async () => {
  const f = new Folder();
  const a = f.decide({ n: 1, on: 0 });
  const b = f.decide({ n: 2, on: 0 });
  const c = f.decide({ n: 3, on: 0 });
  const d = f.decide({ n: 4, on: 0 });
  f.raw({ at: day(30), reviewer: "owner", decision: "correct", id: a, changed: ["cause", "agent"], seconds: 30 });
  f.raw({ at: day(120), reviewer: "owner", decision: "correct", id: b, changed: ["cause", "agent"], seconds: 30 });
  f.raw({ at: day(10), reviewer: "owner", decision: "retract", id: c, reason: "Not an outage.", seconds: 5 });
  f.raw({ at: day(5), reviewer: "owner", decision: "correct", id: d, changed: ["notes"], seconds: 5 });
  const r = await gateReport(f.write(), config);
  assert.equal(r.eligible.n, 4);
  assert.deepEqual(r.eligibleUnchanged.map((u) => u.id).sort(), [b, d].sort());
  assert.equal(r.fixedLater, 3);
});

test("only the last line per qid counts; shuffled lines give the same report; link and dismiss lines are skipped", async () => {
  const f = new Folder();
  for (let i = 0; i < 12; i++) f.decide({ n: i, on: i, ...(i % 4 === 0 ? { changed: ["date"] } : {}), confidence: 0.9 + (i % 10) / 100 });
  // A later decision on qid 0 (an approve after a reject that was undone by hand) replaces the first.
  f.decide({ n: 0, on: 20 });
  f.raw({ at: day(3), reviewer: "owner", decision: "link", doe: "x" });
  f.raw({ at: day(3), reviewer: "owner", decision: "dismiss", doe: "y" });
  const ordered = await gateReport(f.write(), config);
  assert.equal(ordered.counted, 12);
  assert.equal(ordered.eligible.unchanged, 10);
  const shuffled = [...f.lines].sort((x, y) => createHash("md5").update(x).digest("hex").localeCompare(createHash("md5").update(y).digest("hex")));
  assert.notDeepEqual(shuffled, f.lines);
  const again = await gateReport(f.write(shuffled), config);
  assert.deepEqual(again, ordered);
  assert.deepEqual(Object.keys(ordered.byConfidence).sort(), ["0.90–0.94", "0.95–1.00", "all ≥ 0.90"]);
});

test("a line that fails the schema, or names a missing incident, stops the report with file and line", async () => {
  const f = new Folder();
  f.decide({ n: 1 });
  f.raw({ at: day(1), reviewer: "owner", decision: "approve", qid: "q-0000000000" });
  await assert.rejects(gateReport(f.write(), config), /reviews\/2026-11\.jsonl:2: .*(id|changed)/);
  const g = new Folder();
  g.decide({ n: 1 });
  g.raw({ at: day(1), reviewer: "owner", decision: "correct", id: "20261101-ffffff", changed: ["cause"] });
  await assert.rejects(gateReport(g.write(), config), /reviews\/2026-11\.jsonl:2: .*20261101-ffffff/);
});

test("the figures: per reviewer, under 5 seconds, seconds per decision and minutes per day", async () => {
  const f = new Folder();
  f.decide({ n: 1, on: 0, reviewer: "a", seconds: 3 });
  f.decide({ n: 2, on: 0, reviewer: "a", seconds: 30, changed: ["customers"] });
  f.decide({ n: 3, on: 1, reviewer: "b", seconds: 60 });
  f.decide({ n: 4, on: 1, reviewer: "b", seconds: 120, confidence: 0.5 });
  // A day of corrections only isn't a review day, and its time isn't decisions' time.
  f.raw({ at: day(5), reviewer: "a", decision: "correct", id: f.idOf(3), changed: ["notes"], seconds: 50 });
  const r = await gateReport(f.write(), config);
  assert.deepEqual(r.byReviewer, { a: { n: 2, unchanged: 1, under5s: 1 }, b: { n: 1, unchanged: 1, under5s: 0 } });
  assert.equal(r.seconds.median, 45);
  assert.equal(r.seconds.eligibleMedian, 30);
  // 213 seconds over 2 days with decisions; 93 of them eligible.
  assert.equal(r.minutesPerDay, 213 / 60 / 2);
  assert.equal(r.eligibleMinutesPerDay, 93 / 60 / 2);
  assert.equal(r.eligibleShare, 3 / 4);
  assert.equal(r.byConfidence["all ≥ 0.90"]?.n, 3);
});

test("npm run gate:auto: every condition pass and exit 0, then one decision fewer gives FAIL and exit 1", () => {
  const cli = join(repo, "packages/pipeline/src/gate/report.ts");
  const f = hundred();
  const out = execFileSync(process.execPath, [cli, "--data-dir", f.write(), "--sample", "3"], { encoding: "utf8" });
  assert.equal(out.split("\n").filter((l) => /^pass /.test(l)).length, 4, out);
  assert.doesNotMatch(out, /^FAIL /m);
  assert.equal(out.match(/^- .*incident\//gm)?.length, 3, out);
  // The same data gives the same sample, by date; the seed is printed, and --seed picks another.
  assert.equal(execFileSync(process.execPath, [cli, "--data-dir", f.dir, "--sample", "3"], { encoding: "utf8" }), out);
  const listedAt = [...out.matchAll(/^- (\d{4}-\S+) q-/gm)].map((m) => m[1] as string);
  assert.equal(listedAt.length, 3);
  assert.deepEqual(listedAt, [...listedAt].sort());
  assert.match(out, /seed \d+; --seed \d+ picks them again/);
  const other = execFileSync(process.execPath, [cli, "--data-dir", f.dir, "--sample", "3", "--seed", "7"], { encoding: "utf8" });
  assert.match(other, /seed 7;/);
  const short = new Folder();
  for (let i = 0; i < 99; i++) short.decide({ n: i, on: Math.round((30 * i) / 98), ...(i < 4 ? { changed: ["customers"] } : {}) });
  short.score();
  let failed: { status: number; stdout: string } | undefined;
  try {
    execFileSync(process.execPath, [cli, "--data-dir", short.write()], { encoding: "utf8" });
  } catch (error) {
    failed = error as { status: number; stdout: string };
  }
  assert.equal(failed?.status, 1);
  assert.match(failed?.stdout ?? "", /^FAIL .*eligible decisions/m);
  assert.equal(failed?.stdout.split("\n").filter((l) => /^pass /.test(l)).length, 3);
});

// ---------------------------------------------------------------------------------------------------------------
// Scores

test("scoreToRecord: only a full run of the default gold.csv, every article read validly by the setup's own model", () => {
  const dir = mkdtempSync(join(tmpdir(), "oo-scores-"));
  const goldFile = join(dir, "gold.csv");
  writeFileSync(goldFile, "id,url\n1,https://a.example/\n");
  const defaults = { gold: goldFile, texts: join(dir, "texts") };
  const gold = ["a", "b", "c"].map((id, i) => ({ id, is_power_outage: i < 2 }) as Gold);
  const answer = (id: string, over: Partial<EvalAnswer> = {}): EvalAnswer =>
    ({ id, ok: true, attempts: 1, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, model: setup.model, hadText: true, ms: 1, ...over }) as EvalAnswer;
  const answers = gold.map((g) => answer(g.id));
  const full = { n: 3, valid: 3, tp: 2, fp: 0, fn: 0, tn: 1 };
  const args = { gold: goldFile, goldGiven: false, texts: defaults.texts };
  const now = new Date("2026-12-04T10:00:00.123Z");

  const ok = scoreToRecord(args, { gold, answers, score: full, setup, now }, defaults);
  assert.ok("line" in ok);
  assert.deepEqual(ok.line, { at: "2026-12-04T10:00:00Z", extractor: setup, gold_sha256: createHash("sha256").update(readFileSync(goldFile)).digest("hex"), ...full });

  // A failed reading counts as no outage, so it can only raise precision: such a run is never recorded.
  const failed = scoreToRecord(args, { gold, answers: [answer("a"), answer("b"), answer("c", { ok: false })], score: { ...full, valid: 2, fp: 0, tn: 1 }, setup, now }, defaults);
  assert.deepEqual(failed, { why: "1 of 3 articles had no reading" });
  assert.deepEqual(scoreToRecord(args, { gold, answers: answers.slice(0, 2), score: { n: 2, valid: 2, tp: 2, fp: 0, fn: 0, tn: 0 }, setup, now }, defaults), { why: "1 of 3 articles had no reading" });
  // An answer from the API's fallback model isn't the setup's.
  assert.deepEqual(scoreToRecord(args, { gold, answers: [answer("a"), answer("b", { model: "claude-opus-5-5" }), answer("c")], score: full, setup, now }, defaults), {
    why: "1 of 3 answers came from another model (claude-opus-5-5)",
  });
  // --model: the line names the model asked for, when every answer is that model's.
  const other = { ...setup, model: "claude-opus-5-5" };
  const byOther = scoreToRecord(args, { gold, answers: gold.map((g) => answer(g.id, { model: "claude-opus-5-5" })), score: full, setup: other, now }, defaults);
  assert.ok("line" in byOther);
  assert.equal(byOther.line.extractor.model, "claude-opus-5-5");
  // --rescore, --gold (even the default file) and --texts are never recorded.
  assert.deepEqual(scoreToRecord({ ...args, rescore: "x.jsonl" }, { gold, answers, score: full, setup, now }, defaults), { why: "a --rescore run is never recorded" });
  assert.deepEqual(scoreToRecord({ ...args, goldGiven: true }, { gold, answers, score: full, setup, now }, defaults), { why: "a --gold run is never recorded" });
  assert.deepEqual(scoreToRecord({ ...args, gold: join(dir, "other.csv") }, { gold, answers, score: full, setup, now }, defaults), { why: "a --gold run is never recorded" });
  assert.deepEqual(scoreToRecord({ ...args, texts: join(dir, "elsewhere") }, { gold, answers, score: full, setup, now }, defaults), { why: "a --texts run is never recorded" });
  assert.equal(parseEvalArgs(["--gold", DEFAULT_GOLD]).goldGiven, true);
  assert.equal(parseEvalArgs([]).goldGiven, false);
  assert.equal(parseEvalArgs([]).texts, DEFAULT_TEXTS);

  const scores = join(dir, "eval/scores.jsonl");
  recordScore(ok.line, scores);
  const lines = readFileSync(scores, "utf8").trimEnd().split("\n");
  assert.equal(lines.length, 1);
  assert.deepEqual(Object.keys(JSON.parse(lines[0] as string)).sort(), ["at", "extractor", "fn", "fp", "gold_sha256", "n", "tn", "tp", "valid"]);
  assert.ok(ScoreLineSchema.safeParse(JSON.parse(lines[0] as string)).success);
});

test("validate checks data/eval/scores.jsonl", () => {
  const dir = mkdtempSync(join(tmpdir(), "oo-scores-"));
  assert.deepEqual(validateScores(dir), { count: 0, errors: [] });
  mkdirSync(join(dir, "eval"));
  const good: ScoreLine = { at: "2026-12-04T10:00:00Z", extractor: setup, gold_sha256: "a".repeat(64), n: 72, valid: 72, tp: 29, fp: 1, fn: 0, tn: 42 };
  writeFileSync(join(dir, "eval/scores.jsonl"), `${JSON.stringify(good)}\n${JSON.stringify({ ...good, answers: [] })}\n${JSON.stringify({ ...good, n: 71, valid: 71 })}\nnope\n`);
  const r = validateScores(dir);
  assert.equal(r.count, 4);
  assert.equal(r.errors.length, 3, r.errors.join("\n"));
  assert.match(r.errors.join("\n"), /eval\/scores\.jsonl:2: .*answers/);
  assert.match(r.errors.join("\n"), /eval\/scores\.jsonl:3: .*add up/);
  assert.match(r.errors.join("\n"), /eval\/scores\.jsonl:4: not valid JSON/);
});

test("currentExtractor: the config's model and effort, the prompt's version and hash", () => {
  assert.equal(setup.model, config.extraction.model);
  assert.equal(setup.effort, config.extraction.effort);
  assert.match(setup.prompt, /^extract-v\d+$/);
  assert.match(setup.prompt_sha256, /^[0-9a-f]{64}$/);
});
