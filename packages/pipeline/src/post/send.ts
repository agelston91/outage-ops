// node packages/pipeline/src/post/send.ts <plan.json> [--label]
// T5.1b: post.yml's send job. The plan comes from the plan job, which ran the dependencies' code, so it is checked
// whole before anything is posted. This file imports only node: modules and bluesky.ts (itself node: only), so the job
// runs it without npm ci; it has the account's secrets, BLUESKY_HANDLE and BLUESKY_APP_PASSWORD.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BlueskyAuthError, BlueskyClient, BlueskyHttpError, BlueskyRateLimited } from "./bluesky.ts";
import type { Facet, PostClient, PostRecord, RecentPost } from "./bluesky.ts";

/** What the plan job hands over: plan.ts's PlannedPost, written here again so this file imports nothing of the build. */
type Planned = { key: string; text: string; facets: Facet[]; embed?: { $type: string; external: { uri: string; title: string; description: string } }; replyTo?: string };
export type SendReport = { posted: string[]; skipped: { key: string; why: string }[]; stoppedEarly: boolean };

/** The plan broke a rule: nothing of it is posted. */
export class PlanRefused extends Error {}

const DAY_MS = 86_400_000;
/** What has been posted is read from the account's posts of this long. */
const LOOK_BACK_MS = 30 * DAY_MS;
const MAX_GRAPHEMES = 300;
const KEY = /^(?:reply:)?incident\/[a-z0-9][a-z0-9-]{0,60}\/$|^monthly\/\d{4}-(?:0[1-9]|1[0-2])\/$/;
const PLANNED_FIELDS = new Set(["key", "text", "facets", "embed", "replyTo"]);
const RECORD_FIELDS = new Set(["text", "facets", "embed", "reply", "createdAt"]);
const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
const graphemes = (s: string) => [...segmenter.segment(s)].length;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const onlyFields = (v: Record<string, unknown>, allowed: Set<string>) => Object.keys(v).every((k) => allowed.has(k));

/** The page path a link names, on any host: incident/<id>/ or monthly/<YYYY-MM>/; undefined for any other link. */
export function pathOf(link: string): string | undefined {
  const m = /\/(incident\/[a-z0-9][a-z0-9-]{0,60}\/|monthly\/\d{4}-\d{2}\/)(?:[?#].*)?$/.exec(link);
  return m?.[1];
}

/**
 * Throws PlanRefused unless every entry keeps the rules: its fields are only key, text, facets, embed and replyTo; its
 * key names one of our pages; its text is at most 300 graphemes and every link in it is a facet, exactly; every facet
 * and card links our own site (`siteUrl`), the facet's bytes being its link; a post but a reply carries one link and a
 * card, both to its own page; a reply has no card and answers its own incident.
 */
export function checkPlan(plan: unknown, siteUrl: string): Planned[] {
  if (!Array.isArray(plan)) throw new PlanRefused("the plan isn't a list");
  const site = new URL(siteUrl).href;
  const ours = (uri: string) => {
    try {
      return new URL(uri).href === uri && uri.startsWith(site);
    } catch {
      return false;
    }
  };
  const keys = new Set<string>();
  plan.forEach((entry: unknown, n) => {
    const refuse = (why: string): never => {
      throw new PlanRefused(`entry ${n + 1}: ${why}`);
    };
    if (!isObject(entry) || !onlyFields(entry, PLANNED_FIELDS)) refuse("it holds a field a post can't have");
    const e = entry as Record<string, unknown>;
    if (typeof e.key !== "string" || !KEY.test(e.key)) refuse("its key names none of our pages");
    const key = e.key as string;
    if (keys.has(key)) refuse("its key is planned twice");
    keys.add(key);
    if (typeof e.text !== "string" || e.text.trim() === "" || graphemes(e.text) > MAX_GRAPHEMES) refuse(`its text is empty or over ${MAX_GRAPHEMES} graphemes`);
    const text = e.text as string;
    if (/[\u0000-\u0009\u000b-\u001f\u007f]/.test(text)) refuse("its text holds a control character");
    if (!Array.isArray(e.facets)) refuse("it has no facets list");
    const bytes = Buffer.from(text, "utf8");
    const facets = e.facets as unknown[];
    const covered: [number, number][] = [];
    for (const f of facets) {
      if (!isObject(f) || !onlyFields(f, new Set(["index", "features"])) || !isObject(f.index) || !Array.isArray(f.features) || f.features.length !== 1) refuse("a facet isn't one link");
      const { byteStart, byteEnd } = (f as { index: Record<string, unknown> }).index;
      const feature = (f as { features: unknown[] }).features[0];
      if (!Number.isSafeInteger(byteStart) || !Number.isSafeInteger(byteEnd) || (byteStart as number) < 0 || (byteEnd as number) <= (byteStart as number) || (byteEnd as number) > bytes.length) refuse("a facet's offsets are outside its text");
      if (!isObject(feature) || !onlyFields(feature, new Set(["$type", "uri"])) || feature.$type !== "app.bsky.richtext.facet#link" || typeof feature.uri !== "string") refuse("a facet isn't a link");
      const uri = (feature as { uri: string }).uri;
      if (!ours(uri)) refuse("a facet links another site");
      if (bytes.subarray(byteStart as number, byteEnd as number).toString("utf8") !== uri) refuse("a facet misses its link");
      covered.push([byteStart as number, byteEnd as number]);
    }
    // Every link in the text is a facet: a bare one could lead anywhere.
    // A link runs to the next space, less the punctuation that ends a sentence (text.ts's linkSpans, written again here).
    for (const m of text.matchAll(/https?:\/\/[^\s]+/gi)) {
      const url = m[0].replace(/[.,;:!?)\]}'"]+$/, "");
      const start = Buffer.byteLength(text.slice(0, m.index), "utf8");
      const end = start + Buffer.byteLength(url, "utf8");
      if (!covered.some(([s, t]) => s === start && t === end)) refuse("a link in its text isn't one of its facets");
    }
    const page = key.startsWith("reply:") ? undefined : new URL(key, site).href;
    if (key.startsWith("reply:")) {
      if (e.embed !== undefined) refuse("a reply has a card");
      if (e.replyTo !== key.slice("reply:".length)) refuse("a reply doesn't answer its own incident");
    } else {
      if (e.replyTo !== undefined) refuse("only a retraction is a reply");
      const links = facets.map((f) => ((f as { features: { uri: string }[] }).features[0] as { uri: string }).uri);
      if (links.length !== 1 || links[0] !== page) refuse("its link isn't its own page");
      const embed = e.embed;
      if (!isObject(embed) || !onlyFields(embed, new Set(["$type", "external"])) || embed.$type !== "app.bsky.embed.external" || !isObject(embed.external)) refuse("it has no card for its page");
      const external = (embed as { external: Record<string, unknown> }).external;
      if (!onlyFields(external, new Set(["uri", "title", "description"])) || typeof external.title !== "string" || typeof external.description !== "string" || external.title.length > 300 || external.description.length > 1000) refuse("its card holds more than a link, a title and a description");
      if (external.uri !== page) refuse("its card isn't for its own page");
    }
  });
  return plan as Planned[];
}

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * Checks the plan (checkPlan), skips what the account has posted in the last 30 days (an entry whose page a post
 * already links; a reply the post of its incident already has) and posts the rest in order, at most `dailyCap` in a
 * UTC day counting the day's earlier posts and replies. A 401 throws (nothing more is posted, the job fails); a 429
 * ends the run; any other error skips that post until the next run.
 */
export async function sendPlan(plan: unknown, client: PostClient, opts: { now: Date; dailyCap: number; siteUrl: string }): Promise<SendReport> {
  const checked = checkPlan(plan, opts.siteUrl);
  const now = opts.now.getTime();
  let recent: RecentPost[];
  try {
    recent = await client.recent(new Date(now - LOOK_BACK_MS));
  } catch (error) {
    // Bluesky's 429 while the posts are read: nothing is tried, and the run passes, as a 429 later in it does.
    if (!(error instanceof BlueskyRateLimited)) throw error;
    return { posted: [], skipped: checked.map((e) => ({ key: e.key, why: "not tried: Bluesky asked for fewer requests (HTTP 429)" })), stoppedEarly: true };
  }
  /** Each page the posts (not replies) link, with those posts, oldest first. */
  const posts = new Map<string, RecentPost[]>();
  for (const p of [...recent].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))) {
    if (p.replyTo !== undefined) continue;
    for (const link of new Set(p.links.map(pathOf))) if (link) posts.set(link, [...(posts.get(link) ?? []), p]);
  }
  // Only a reply that says "Retracted:" is one: the owner's own replies under a post ("power is back") aren't.
  const answered = new Set(recent.filter((p) => p.retraction === true).map((p) => p.replyTo).filter((u): u is string => u !== undefined));
  let today = recent.filter((p) => utcDay(Date.parse(p.createdAt)) === utcDay(now)).length;
  const report: SendReport = { posted: [], skipped: [], stoppedEarly: false };
  for (const entry of checked) {
    let reply: PostRecord["reply"];
    if (entry.replyTo !== undefined) {
      // Under the oldest post that links the incident; once, whichever of those posts a reply is already under.
      const linking = posts.get(entry.replyTo) ?? [];
      const target = linking[0];
      if (!target) {
        report.skipped.push({ key: entry.key, why: "its incident was never posted" });
        continue;
      }
      if (linking.some((p) => answered.has(p.uri))) {
        report.skipped.push({ key: entry.key, why: "already posted" });
        continue;
      }
      reply = { root: { uri: target.uri, cid: target.cid }, parent: { uri: target.uri, cid: target.cid } };
    } else if (posts.has(entry.key)) {
      report.skipped.push({ key: entry.key, why: "already posted" });
      continue;
    }
    if (today >= opts.dailyCap) {
      report.skipped.push({ key: entry.key, why: `${opts.dailyCap} posts today already` });
      continue;
    }
    const record: PostRecord = { text: entry.text, facets: entry.facets, ...(entry.embed ? { embed: entry.embed as PostRecord["embed"] } : {}), ...(reply ? { reply } : {}), createdAt: new Date(now).toISOString().replace(/\.\d{3}Z$/, "Z") };
    if (!onlyFields(record, RECORD_FIELDS)) throw new PlanRefused(`${entry.key}: the record holds a field a post can't have`);
    try {
      const made = await client.post(record);
      report.posted.push(entry.key);
      today++;
      if (reply) answered.add(reply.parent.uri);
      else posts.set(entry.key, [{ ...made, createdAt: record.createdAt, links: [] }]);
    } catch (error) {
      if (error instanceof BlueskyAuthError) throw error;
      if (error instanceof BlueskyRateLimited) {
        report.skipped.push({ key: entry.key, why: "Bluesky asked for fewer requests (HTTP 429): the run stops here" });
        report.stoppedEarly = true;
        break;
      }
      const why = error instanceof BlueskyHttpError ? `HTTP ${error.status}` : (error as Error).message.slice(0, 200);
      report.skipped.push({ key: entry.key, why: `not posted (${why}); tried again next run` });
      // A 5xx, a timeout or a dropped connection may come after Bluesky saved the post: it counts toward the day's cap,
      // so the day can't go over it. A 4xx was refused, and doesn't.
      if (!(error instanceof BlueskyHttpError && error.status >= 400 && error.status < 500)) today++;
    }
  }
  return report;
}

export type PostingConfig = { enabled: boolean; dailyCap: number; siteUrl: string; handle: string };
export const POSTING_CONFIG_PATH = fileURLToPath(new URL("../../../../config/posting.json", import.meta.url));

/**
 * config/posting.json: whether posting is on (off until the owner turns it on in a pull request), the daily cap, the
 * site posts link to (intake's siteUrl: a test checks the two agree) and the account's handle, "" until it exists (the
 * About and Data pages link the account once it is set).
 */
export function loadPostingConfig(path = POSTING_CONFIG_PATH): PostingConfig {
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const bad = (why: string) => new Error(`config/posting.json: ${why}`);
  if (!isObject(raw) || !onlyFields(raw, new Set(["enabled", "dailyCap", "siteUrl", "handle"]))) throw bad("only enabled, dailyCap, siteUrl and handle");
  if (typeof raw.enabled !== "boolean") throw bad("enabled is true or false");
  if (!Number.isSafeInteger(raw.dailyCap) || (raw.dailyCap as number) < 1 || (raw.dailyCap as number) > 20) throw bad("dailyCap is a whole number from 1 to 20");
  if (typeof raw.siteUrl !== "string" || !/^https:\/\/[^\s]+\/$/.test(raw.siteUrl) || new URL(raw.siteUrl).href !== raw.siteUrl) throw bad("siteUrl is the site's https address, ending in /");
  if (typeof raw.handle !== "string" || (raw.handle !== "" && !/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)+$/i.test(raw.handle))) throw bad('handle is "" or a Bluesky handle such as glonzo.bsky.social');
  return { enabled: raw.enabled, dailyCap: raw.dailyCap as number, siteUrl: raw.siteUrl, handle: raw.handle };
}

export type SendDeps = { configPath?: string; env: Record<string, string | undefined>; print?: (line: string) => void; now?: () => Date; client?: (handle: string, appPassword: string) => PostClient & { labelBot?: () => Promise<void> } };

/**
 * The send job: the plan file, or --label to add the bot self-label to the profile. Posting off, or a secret missing,
 * says so and exits 0. Exits 1 on a refused plan, a refused handle or password (401), or any other failure of the run.
 */
export async function sendCli(args: string[], deps: SendDeps): Promise<number> {
  const print = deps.print ?? ((line: string) => console.log(line));
  const config = loadPostingConfig(deps.configPath);
  const handle = deps.env.BLUESKY_HANDLE?.trim();
  const password = deps.env.BLUESKY_APP_PASSWORD?.trim();
  const label = args.includes("--label");
  if (!label && !config.enabled) {
    print('Posting is off (config/posting.json "enabled": false): nothing was sent.');
    return 0;
  }
  if (!handle || !password) {
    print(`BLUESKY_HANDLE and BLUESKY_APP_PASSWORD aren't both set: nothing was sent (docs/runbook.md, "Posting").`);
    return 0;
  }
  const client = deps.client ? deps.client(handle, password) : new BlueskyClient({ handle, appPassword: password });
  try {
    if (label) {
      if (!client.labelBot) throw new Error("this client can't label the account");
      await client.labelBot();
      print("The account's profile has the bot self-label.");
      return 0;
    }
    const file = args.find((a) => !a.startsWith("--"));
    if (!file) throw new Error("the plan file is missing: send.ts <plan.json>");
    const report = await sendPlan(JSON.parse(readFileSync(file, "utf8")), client, { now: (deps.now ?? (() => new Date()))(), dailyCap: config.dailyCap, siteUrl: config.siteUrl });
    for (const key of report.posted) print(`posted ${key}`);
    for (const s of report.skipped) print(`skipped ${s.key}: ${s.why}`);
    print(`${report.posted.length} posted, ${report.skipped.length} skipped${report.stoppedEarly ? "; stopped early" : ""}.`);
    return 0;
  } catch (error) {
    if (error instanceof PlanRefused) print(`The plan was refused, and nothing was posted: ${error.message}`);
    else if (error instanceof BlueskyAuthError) print(`Bluesky refused the account: ${error.message}. Check the BLUESKY_HANDLE and BLUESKY_APP_PASSWORD secrets (docs/runbook.md, "Posting").`);
    else print(`The run failed: ${(error as Error).message}`);
    return 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  sendCli(process.argv.slice(2), { env: process.env }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      console.error((error as Error).message);
      process.exitCode = 1;
    },
  );
}
