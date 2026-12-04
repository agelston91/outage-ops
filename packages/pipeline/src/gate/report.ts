// npm run gate:auto [-- --data-dir <dir>] [--sample <n>] [--seed <n>]
// T5.2: whether machine-read items could skip a person. Reads the review log, the incident files, the eval's scores
// and the reference lists, and prints the four conditions (pass or FAIL) and the figures. Read-only: no writes, no
// network, no model. It covers decided items only, never an open queue item, so the desk stays blind (T4.1). Exits 0
// only when the gate is met.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ReviewLineSchema, ScoreLineSchema, loadReference, makeIncidentSchema } from "@oo/schema";
import type { Extractor, Incident, ReviewLine, ScoreLine } from "@oo/schema";
import { canonicalUrl } from "../intake/canonical.ts";
import { GATE_DEFAULTS, loadIntakeConfig } from "../intake/config.ts";
import type { GateBar, IntakeConfig } from "../intake/config.ts";
import { currentExtractor } from "../intake/extract.ts";
import { isMainModule } from "../main.ts";
import { listJsonFiles } from "../validate.ts";
import { COSMETIC, FIX_WINDOW_DAYS, MIN_CONFIDENCE, eligibility, hasLead, readByCurrent, sameExtractor, wilsonLower } from "./eligible.ts";
import type { GateFacts } from "./eligible.ts";
import { DEFAULT_REFERENCE_DIR, loadDomains, registrableDomain } from "./sources.ts";
import type { Domains } from "./sources.ts";

export type { GateBar } from "../intake/config.ts";

/** The four conditions, in the order the report prints them. */
export const CONDITIONS = ["eval", "days", "eligible", "unchanged"] as const;
export type Condition = (typeof CONDITIONS)[number];

type Count = { n: number; unchanged: number };
export type GateReport = {
  setup: Extractor;
  bar: GateBar;
  /** The first and last eligible decisions' times. */
  from?: string;
  to?: string;
  /** Days between them. */
  days: number;
  counted: number;
  /** Decisions in the log (the last per queue item), counted or not. */
  decisions: number;
  eligible: { n: number; unchanged: number; rate: number; lower95: number; last100?: number };
  byConfidence: Record<string, Count>;
  byReviewer: Record<string, Count & { under5s: number }>;
  changedFields: Record<string, number>;
  rejects: Record<string, number>;
  missedDuplicates: number;
  fixedLater: number;
  livePrecision?: number;
  evalPrecision?: number;
  /** The scores line the eval condition read. */
  evalAt?: string;
  seconds: { median: number; p90: number; eligibleMedian: number; eligibleP90: number };
  minutesPerDay: number;
  eligibleShare: number;
  eligibleMinutesPerDay: number;
  /** Eligible approvals that stood, oldest first: what --sample picks from. */
  eligibleUnchanged: { at: string; qid: string; id: string; url?: string }[];
  met: boolean;
  unmet: Condition[];
};

const DAY_MS = 86_400_000;
/** A bare date counts as midnight UTC. */
const timeOf = (at: string) => Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(at) ? `${at}T00:00:00Z` : at);
const rel = (dataDir: string, file: string) => relative(dataDir, file).split(sep).join("/");
const bump = (counts: Record<string, number>, key: string) => {
  counts[key] = (counts[key] ?? 0) + 1;
};

/** A sorted list's quantile, interpolating between neighbours: 0 for an empty list. */
function quantile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return (sorted[lo] as number) + ((sorted[hi] as number) - (sorted[lo] as number)) * (pos - lo);
}

type Logged = { line: ReviewLine; text: string; t: number };

/**
 * Every line of <dataDir>/reviews/*.jsonl, oldest first (ties by the line's text). T5.4's link and dismiss lines are
 * skipped; a line that fails the schema, or names an incident that doesn't exist, stops the report.
 */
function readLog(dataDir: string, ids: Set<string>): Logged[] {
  const dir = join(dataDir, "reviews");
  if (!existsSync(dir)) return [];
  const out: Logged[] = [];
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".jsonl")).sort()) {
    readFileSync(join(dir, name), "utf8")
      .split("\n")
      .forEach((text, i) => {
        if (!text.trim()) return;
        const where = `reviews/${name}:${i + 1}`;
        let raw: unknown;
        try {
          raw = JSON.parse(text);
        } catch (error) {
          throw new Error(`${where}: not valid JSON (${(error as Error).message})`);
        }
        const decision = (raw as { decision?: unknown } | null)?.decision;
        if (decision === "link" || decision === "dismiss") return;
        const parsed = ReviewLineSchema.safeParse(raw);
        if (!parsed.success) throw new Error(`${where}: ${parsed.error.issues.map((x) => `${x.path.join(".") || "(line)"}: ${x.message}`).join("; ")}`);
        if (parsed.data.id !== undefined && !ids.has(parsed.data.id)) throw new Error(`${where}: id: ${parsed.data.id} is not an incident`);
        out.push({ line: parsed.data, text, t: timeOf(parsed.data.at) });
      });
  }
  return out.sort((a, b) => a.t - b.t || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
}

/**
 * The newest line of <dataDir>/eval/scores.jsonl for this setup and the gold.csv beside it, among those where every
 * article got a valid reading: a failed reading counts as no outage, so a partial run can only flatter precision.
 */
function evalLine(dataDir: string, setup: Extractor): ScoreLine | undefined {
  const file = join(dataDir, "eval/scores.jsonl");
  const gold = join(dataDir, "eval/gold.csv");
  if (!existsSync(file) || !existsSync(gold)) return undefined;
  const goldSha = createHash("sha256").update(readFileSync(gold)).digest("hex");
  let best: ScoreLine | undefined;
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((text, i) => {
      if (!text.trim()) return;
      const parsed = ScoreLineSchema.safeParse(JSON.parse(text));
      if (!parsed.success) throw new Error(`eval/scores.jsonl:${i + 1}: ${parsed.error.issues.map((x) => `${x.path.join(".") || "(line)"}: ${x.message}`).join("; ")}`);
      const s = parsed.data;
      if (sameExtractor(s.extractor, setup) && s.gold_sha256 === goldSha && s.valid === s.n && (!best || timeOf(s.at) >= timeOf(best.at))) best = s;
    });
  return best;
}

/** The incident's date as precisely as it is known: "2026-11-01", "2026-11" or "2026". */
const knownDate = (i: Incident) => (i.date_precision === "day" ? i.date : i.date.slice(0, i.date_precision === "month" ? 7 : 4));

export async function gateReport(dataDir: string, config: IntakeConfig = loadIntakeConfig(), opts: { refDir?: string } = {}): Promise<GateReport> {
  const refDir = opts.refDir ?? (existsSync(join(dataDir, "reference", "agents.json")) ? join(dataDir, "reference") : DEFAULT_REFERENCE_DIR);
  const ref = loadReference(refDir);
  const domains: Domains = loadDomains(existsSync(join(refDir, "domains.json")) ? refDir : DEFAULT_REFERENCE_DIR);
  const setup = currentExtractor(config, ref);
  const bar = config.gate ?? GATE_DEFAULTS;

  const schema = makeIncidentSchema(ref);
  const incidents = new Map<string, Incident>();
  for (const file of listJsonFiles(join(dataDir, "incidents"))) {
    const parsed = schema.safeParse(JSON.parse(readFileSync(file, "utf8")));
    if (!parsed.success) throw new Error(`${rel(dataDir, file)}: not a valid incident (npm run validate says why)`);
    incidents.set(parsed.data.id, parsed.data);
  }
  const log = readLog(dataDir, new Set(incidents.keys()));

  // The last decision per queue item, and every correction and retraction by incident.
  const last = new Map<string, Logged>();
  const fixes = new Map<string, Logged[]>();
  for (const l of log) {
    if (l.line.qid !== undefined && (l.line.decision === "approve" || l.line.decision === "reject" || l.line.decision === "merge")) last.set(l.line.qid, l);
    else if ((l.line.decision === "correct" || l.line.decision === "retract") && l.line.id !== undefined) fixes.set(l.line.id, [...(fixes.get(l.line.id) ?? []), l]);
  }
  const decisions = [...last.values()].sort((a, b) => a.t - b.t || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));

  const fixesAfter = (d: Logged) => (d.line.id === undefined ? [] : (fixes.get(d.line.id) ?? []).filter((f) => f.t >= d.t));
  const within = (d: Logged) => fixesAfter(d).filter((f) => f.t - d.t <= FIX_WINDOW_DAYS * DAY_MS);

  /** The decision's facts: the line's, and for an approval the incident's four where nobody changed them. */
  function factsOf(d: Logged): GateFacts {
    const { extractors, articles, confidence, geocode, flags, near } = d.line;
    const f: GateFacts = {
      ...(extractors ? { extractors } : {}),
      ...(articles ? { articles } : {}),
      ...(confidence !== undefined ? { confidence } : {}),
      ...(geocode ? { geocode } : {}),
      ...(flags ? { flags } : {}),
      ...(near ? { near } : {}),
    };
    const incident = d.line.id !== undefined ? incidents.get(d.line.id) : undefined;
    if (d.line.decision !== "approve" || !incident) return f;
    const later = fixesAfter(d).flatMap((x) => x.line.changed ?? []);
    const touched = (...fields: string[]) => fields.some((x) => (d.line.changed ?? []).includes(x) || later.includes(x));
    return {
      ...f,
      ...(touched("cause") ? {} : { cause: incident.cause }),
      ...(touched("deaths") || incident.deaths === undefined ? {} : { deaths: incident.deaths }),
      ...(touched("date", "date_precision") ? {} : { date: knownDate(incident) }),
      ...(touched("geo") || !incident.geo ? {} : { precision: incident.geo.precision }),
    };
  }

  /** An approval that stood: only cosmetic changes, every non-platform link kept, no fix or retraction within 90 days. */
  function isUnchanged(d: Logged): boolean {
    if (d.line.decision !== "approve" || d.line.id === undefined) return false;
    const cosmetic = new Set<string>(COSMETIC);
    if ((d.line.changed ?? []).some((x) => !cosmetic.has(x))) return false;
    const incident = incidents.get(d.line.id);
    // Retracted (at any time) or merged away: it didn't stand.
    if (!incident || incident.status !== "published") return false;
    const kept = new Set(incident.sources.flatMap((s) => (s.url ? [canonicalUrl(s.url)] : [])));
    for (const a of d.line.articles ?? []) {
      if (domains.platforms.has(registrableDomain(a.url, domains.suffixes))) continue;
      if (!kept.has(canonicalUrl(a.url))) return false;
    }
    return !within(d).some((f) => f.line.decision === "retract" || (f.line.changed ?? []).some((x) => !cosmetic.has(x)));
  }

  const counted = decisions.filter((d) => readByCurrent(d.line.extractors, setup) && !hasLead(d.line.articles) && d.line.via !== "lead");
  const judged = counted.map((d) => ({ d, eligible: eligibility(factsOf(d), setup, domains).eligible, unchanged: isUnchanged(d) }));
  const eligible = judged.filter((j) => j.eligible);
  const unchanged = eligible.filter((j) => j.unchanged).length;

  const byConfidence: Record<string, Count> = { "0.90–0.94": { n: 0, unchanged: 0 }, "0.95–1.00": { n: 0, unchanged: 0 }, "all ≥ 0.90": { n: 0, unchanged: 0 } };
  const add = (key: string, u: boolean) => {
    const c = byConfidence[key] as Count;
    c.n++;
    if (u) c.unchanged++;
  };
  for (const j of eligible) add((j.d.line.confidence ?? 0) < 0.95 ? "0.90–0.94" : "0.95–1.00", j.unchanged);
  for (const j of judged) if ((j.d.line.confidence ?? 0) >= MIN_CONFIDENCE) add("all ≥ 0.90", j.unchanged);

  const byReviewer: GateReport["byReviewer"] = {};
  const changedFields: Record<string, number> = {};
  const rejects: Record<string, number> = {};
  let missedDuplicates = 0;
  let fixedLater = 0;
  for (const j of eligible) {
    const l = j.d.line;
    const r = (byReviewer[l.reviewer] ??= { n: 0, unchanged: 0, under5s: 0 });
    r.n++;
    if (j.unchanged) r.unchanged++;
    if (l.decision === "approve") {
      if (l.seconds !== undefined && l.seconds < 5) r.under5s++;
      const fixesWithin = within(j.d);
      for (const field of new Set([...(l.changed ?? []), ...fixesWithin.flatMap((f) => f.line.changed ?? [])])) bump(changedFields, field);
      if (fixesWithin.length > 0) fixedLater++;
    }
    if (l.decision === "reject" && l.reason) bump(rejects, l.reason);
    if (l.decision === "merge" || (l.decision === "reject" && l.reason === "duplicate")) missedDuplicates++;
  }

  const seconds = (list: Logged[]) => list.flatMap((d) => (d.line.seconds === undefined ? [] : [d.line.seconds]));
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  // Days with decisions, and their time: a day of corrections only isn't a review day.
  const decided = log.filter((l) => l.line.qid !== undefined);
  const days = new Set(decided.map((l) => l.line.at.slice(0, 10))).size;
  const n = eligible.length;
  const lastHundred = eligible.slice(-100);
  const evalScore = evalLine(dataDir, setup);
  const evalPrecision = evalScore ? (evalScore.tp + evalScore.fp > 0 ? evalScore.tp / (evalScore.tp + evalScore.fp) : 0) : undefined;
  const from = eligible[0]?.d.line.at;
  const to = eligible.at(-1)?.d.line.at;
  const span = from !== undefined && to !== undefined ? (timeOf(to) - timeOf(from)) / DAY_MS : 0;
  const rate = n > 0 ? unchanged / n : 0;
  const notOutage = eligible.filter((j) => j.d.line.decision === "reject" && j.d.line.reason === "not_outage").length;

  const ok: Record<Condition, boolean> = {
    eval: evalPrecision !== undefined && evalPrecision >= bar.minEvalPrecision,
    days: span >= bar.minDays,
    eligible: n >= bar.minEligible,
    unchanged: n > 0 && rate >= bar.minRate,
  };
  const unmet = CONDITIONS.filter((c) => !ok[c]);
  return {
    setup,
    bar,
    ...(from !== undefined ? { from } : {}),
    ...(to !== undefined ? { to } : {}),
    days: span,
    counted: counted.length,
    decisions: decisions.length,
    eligible: {
      n,
      unchanged,
      rate,
      lower95: wilsonLower(unchanged, n),
      ...(n >= 100 ? { last100: lastHundred.filter((j) => j.unchanged).length / lastHundred.length } : {}),
    },
    byConfidence,
    byReviewer,
    changedFields,
    rejects,
    missedDuplicates,
    fixedLater,
    ...(n > 0 ? { livePrecision: 1 - notOutage / n } : {}),
    ...(evalPrecision !== undefined ? { evalPrecision } : {}),
    ...(evalScore ? { evalAt: evalScore.at } : {}),
    seconds: {
      median: quantile(seconds(counted), 0.5),
      p90: quantile(seconds(counted), 0.9),
      eligibleMedian: quantile(seconds(eligible.map((j) => j.d)), 0.5),
      eligibleP90: quantile(seconds(eligible.map((j) => j.d)), 0.9),
    },
    minutesPerDay: days > 0 ? sum(seconds(decided)) / 60 / days : 0,
    eligibleShare: decisions.length > 0 ? n / decisions.length : 0,
    eligibleMinutesPerDay: days > 0 ? sum(seconds(eligible.map((j) => j.d))) / 60 / days : 0,
    eligibleUnchanged: eligible
      .filter((j) => j.unchanged)
      .map((j) => ({ at: j.d.line.at, qid: j.d.line.qid as string, id: j.d.line.id as string, ...(j.d.line.articles?.[0] ? { url: j.d.line.articles[0].url } : {}) })),
    met: unmet.length === 0,
    unmet,
  };
}

const pct = (x: number) => `${(100 * x).toFixed(1)}%`;
const two = (x: number) => x.toFixed(2);
const share = (c: Count) => (c.n > 0 ? `${c.unchanged} of ${c.n} unchanged (${pct(c.unchanged / c.n)})` : "none");
const listed = (counts: Record<string, number>) =>
  Object.entries(counts)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([k, v]) => `${k} ${v}`)
    .join(", ") || "none";

/** A small seeded generator (mulberry32): the same seed, the same sample. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** The sample's seed when none is given: from the eligible unchanged approvals' qids, so the same data gives the same sample. */
export const sampleSeed = (r: Pick<GateReport, "eligibleUnchanged">) =>
  Number.parseInt(
    createHash("sha256")
      .update(r.eligibleUnchanged.map((u) => u.qid).join("\n"))
      .digest("hex")
      .slice(0, 8),
    16,
  );

/** `n` items picked at random, without repeats. */
export function pick<T>(list: readonly T[], n: number, rand: () => number): T[] {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j] as T, copy[i] as T];
  }
  return copy.slice(0, n);
}

/** The report as Markdown: the four conditions, pass or FAIL, then the figures, then the sample when asked. */
export function formatReport(r: GateReport, opts: { sample?: number; seed?: number } = {}): string {
  const s = r.setup;
  const condition: Record<Condition, string> = {
    eval:
      r.evalPrecision === undefined
        ? "outage precision on the gold set: no score for this setup and gold.csv (run npm run eval:extract)"
        : `outage precision on the gold set: ${two(r.evalPrecision)} (at least ${two(r.bar.minEvalPrecision)}; scored ${r.evalAt})`,
    days: `days between the first and last eligible decisions: ${Math.floor(r.days)} (at least ${r.bar.minDays})`,
    eligible: `eligible decisions: ${r.eligible.n} (at least ${r.bar.minEligible})`,
    unchanged: `eligible decisions left unchanged (a reject or merge counts as changed): ${r.eligible.n > 0 ? pct(r.eligible.rate) : "none yet"} (at least ${pct(r.bar.minRate)})`,
  };
  const out = [
    "# Auto-publish gate",
    "",
    `Setup: ${s.model}, effort ${s.effort}, prompt ${s.prompt} (${s.prompt_sha256.slice(0, 12)}). ${r.counted} of ${r.decisions} decisions were read by it alone and counted${r.from ? `; eligible ones from ${r.from} to ${r.to}` : ""}.`,
    "",
    ...CONDITIONS.map((c) => `${r.unmet.includes(c) ? "FAIL" : "pass"}  ${condition[c]}`),
    "",
    r.met ? "The gate is met. Before anything changes, re-check a sample (--sample 20) against its sources: T5.2b's questions go to the owner then." : `The gate isn't met (${r.unmet.join(", ")}).`,
    "",
    "## Figures",
    "",
    `- Unchanged: ${share(r.eligible)}; 95% lower bound ${r.eligible.n > 0 ? pct(r.eligible.lower95) : "none"}${r.eligible.last100 !== undefined ? `; the last 100: ${pct(r.eligible.last100)}` : ""}.`,
    `- By confidence: ${Object.entries(r.byConfidence)
      .map(([k, c]) => `${k}: ${share(c)}`)
      .join("; ")}. The last is every counted decision at 0.90 or more, whatever the other rules.`,
    `- By reviewer: ${
      Object.entries(r.byReviewer)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, c]) => `${k}: ${share(c)}, ${c.under5s} approved in under 5 seconds`)
        .join("; ") || "none"
    }.`,
    `- Fields changed in eligible approvals (at approval or within ${FIX_WINDOW_DAYS} days): ${listed(r.changedFields)}.`,
    `- Eligible items rejected, by reason: ${listed(r.rejects)}.`,
    `- Duplicates the check missed (eligible merges and duplicate rejects): ${r.missedDuplicates}.`,
    `- Eligible approvals corrected or retracted within ${FIX_WINDOW_DAYS} days: ${r.fixedLater}.`,
    `- Live outage precision among eligible decisions: ${r.livePrecision !== undefined ? two(r.livePrecision) : "none yet"}; on the gold set: ${r.evalPrecision !== undefined ? two(r.evalPrecision) : "no score"}.`,
    `- Seconds per decision: median ${r.seconds.median.toFixed(1)}, 90th percentile ${r.seconds.p90.toFixed(1)} (counted); median ${r.seconds.eligibleMedian.toFixed(1)}, 90th percentile ${r.seconds.eligibleP90.toFixed(1)} (eligible).`,
    `- Review minutes per day with decisions (approve, reject and merge lines, every one): ${r.minutesPerDay.toFixed(1)}; eligible share of decisions ${pct(r.eligibleShare)}; eligible decisions' minutes per day ${r.eligibleMinutesPerDay.toFixed(1)}, the most auto-publishing could save.`,
  ];
  if (opts.sample !== undefined && opts.sample > 0) {
    const seed = opts.seed ?? sampleSeed(r);
    const chosen = pick(r.eligibleUnchanged, opts.sample, mulberry32(seed)).sort((a, b) => timeOf(a.at) - timeOf(b.at) || (a.qid < b.qid ? -1 : 1));
    out.push("", `## Re-check sample (${chosen.length} of ${r.eligibleUnchanged.length} eligible unchanged approvals, at random with seed ${seed}; --seed ${seed} picks them again)`, "");
    for (const u of chosen) out.push(`- ${u.at} ${u.qid} incident/${u.id}/${u.url ? ` ${u.url}` : ""}`);
  }
  return `${out.join("\n")}\n`;
}

export function parseGateArgs(argv: string[]): { dataDir: string; sample?: number; seed?: number } {
  const args: { dataDir: string; sample?: number; seed?: number } = { dataDir: fileURLToPath(new URL("../../../../data/", import.meta.url)) };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${flag} needs a value`);
      return v;
    };
    if (flag === "--data-dir") args.dataDir = value();
    else if (flag === "--sample") {
      const n = Number(value());
      if (!Number.isInteger(n) || n < 1) throw new Error("--sample needs a whole number of 1 or more");
      args.sample = n;
    } else if (flag === "--seed") {
      const n = Number(value());
      if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new Error("--seed needs a whole number from 0 to 4294967295");
      args.seed = n;
    } else throw new Error(`unknown argument "${flag}"; use --data-dir, --sample or --seed`);
  }
  return args;
}

if (isMainModule(import.meta.url)) {
  try {
    const args = parseGateArgs(process.argv.slice(2));
    const report = await gateReport(args.dataDir);
    process.stdout.write(formatReport(report, { ...(args.sample !== undefined ? { sample: args.sample } : {}), ...(args.seed !== undefined ? { seed: args.seed } : {}) }));
    process.exitCode = report.met ? 0 : 1;
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
