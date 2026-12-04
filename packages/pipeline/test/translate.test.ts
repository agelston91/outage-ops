// npm run translate:queue (T4.1b): the English of what is waiting, filled in where it is unchecked.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { QueueItemSchema } from "@oo/schema";
import type { Extraction, QueueItem } from "@oo/schema";
import { lastIntakeRun } from "../src/build/site-data.ts";
import { FakeLlm, LlmError } from "../src/intake/llm.ts";
import type { LlmClient } from "../src/intake/llm.ts";
import { tokensInMonth } from "../src/intake/run.ts";
import { appendRunLine } from "../src/intake/screen.ts";
import { qidFor, writeQueueItem } from "../src/intake/queue.ts";
import { TRANSLATE_PROMPT_SHA256, parseTranslateArgs, translateQueue, translateRunLine, triedBefore, uncheckedOf } from "../src/intake/translate.ts";
import { stableJson } from "../src/json.ts";

const extraction = (over: Partial<Extraction> = {}): Extraction => ({
  is_power_outage: true,
  cause: "animal",
  agent: "iguana",
  date: "2026-12-01",
  date_basis: "text",
  place: { city: "Corozal", country: "PR" },
  customers: 4000,
  targets: [],
  fire: false,
  confidence: 0.8,
  evidence: ["la iguana se metió en el equipo"],
  ...over,
});
const LEAD_URL = "https://archivo.example/iguana-corozal";
/** A backfill lead: read before extract-v2, so nothing about it is checked. */
const lead: QueueItem = {
  qid: qidFor(LEAD_URL),
  created: "2026-12-01T00:00:00Z",
  articles: [{ url: LEAD_URL, canonical: LEAD_URL, title: "Iguana causa apagón en Corozal", via: "lead" }],
  extraction: extraction(),
  geocode: { confidence: "none", candidates: [] },
  possible_duplicates: [],
  flags: [],
};
const opts = { model: "claude-sonnet-5-5", effort: "low" };
function queueDir(...items: QueueItem[]): string {
  const dir = mkdtempSync(join(tmpdir(), "oo-translate-"));
  mkdirSync(join(dir, "queue"));
  for (const q of items) writeFileSync(join(dir, "queue", `${q.qid}.json`), stableJson(q));
  return dir;
}
const read = (dir: string, qid: string): QueueItem => QueueItemSchema.parse(JSON.parse(readFileSync(join(dir, "queue", `${qid}.json`), "utf8")));

test("a lead joined by a Spanish extract-v2 story keeps its own quotes unchecked, and translate:queue fills them; its next run asks nothing", async () => {
  const dir = queueDir(lead);
  const story = "https://elvocero.example/iguana";
  const v2 = {
    ...lead,
    qid: qidFor(story),
    created: "2026-12-02T10:00:00Z",
    articles: [{ url: story, canonical: story, title: "LUMA: iguana dejó sin luz a Corozal", title_en: "LUMA: iguana left Corozal without power", via: "rss" as const }],
    extraction: extraction({ confidence: 0.9, evidence: ["una iguana dejó sin luz a 4,000 clientes"], evidence_en: { "una iguana dejó sin luz a 4,000 clientes": "an iguana left 4,000 customers without power" } }),
    extractors: [{ model: "claude-sonnet-5-5", effort: "low", prompt: "extract-v2", prompt_sha256: "0".repeat(64) }],
  };
  assert.equal(await writeQueueItem(v2, dir), "updated", "the same outage: the story joins the lead");
  const joined = read(dir, lead.qid);
  assert.deepEqual(joined.extraction.evidence, ["una iguana dejó sin luz a 4,000 clientes", "la iguana se metió en el equipo"]);
  assert.deepEqual(joined.extraction.evidence_en, { "una iguana dejó sin luz a 4,000 clientes": "an iguana left 4,000 customers without power" }, "the lead's quote has no key");
  assert.deepEqual(uncheckedOf(joined), { titles: ["Iguana causa apagón en Corozal"], quotes: ["la iguana se metió en el equipo"] });

  const llm = new FakeLlm([
    {
      titles: [{ title: "Iguana causa apagón en Corozal", en: "Iguana causes blackout in Corozal" }],
      quotes: [{ quote: "la iguana se metió en el equipo", en: "the iguana got into the equipment" }],
    },
  ]);
  const report = await translateQueue(dir, llm, opts);
  assert.deepEqual([report.asked, report.changed, report.errors], [1, 1, []]);
  assert.equal(llm.calls[0]?.user, "Headlines:\n- Iguana causa apagón en Corozal\n\nQuotes:\n- la iguana se metió en el equipo", "headlines and quotes only, never an article's text");
  const filled = read(dir, lead.qid);
  assert.deepEqual(
    filled.articles.map((a) => a.title_en),
    ["Iguana causes blackout in Corozal", "LUMA: iguana left Corozal without power"],
  );
  assert.equal(filled.extraction.evidence_en?.["la iguana se metió en el equipo"], "the iguana got into the equipment");
  assert.deepEqual(filled.extractors, [...(v2.extractors ?? []), { ...opts, prompt: "translate-v1", prompt_sha256: TRANSLATE_PROMPT_SHA256 }], "its own setup, so T5.2 never counts the item");
  assert.equal(readFileSync(join(dir, "queue", `${lead.qid}.json`), "utf8"), stableJson(filled), "the repo's format");

  const again = new FakeLlm([]);
  assert.deepEqual((await translateQueue(dir, again, opts)).asked, 0);
  assert.equal(again.calls.length, 0, "nothing unchecked: no model call");
});

test("translate:queue: an English line is null, one the answer leaves out stays unchecked, at most `limit` items a run, and a bad key stops it", async () => {
  const second = { ...lead, qid: qidFor("https://b.example/2"), articles: [{ url: "https://b.example/2", canonical: "https://b.example/2", title: "Squirrel cuts power in Topeka", via: "rss" as const }] };
  const dir = queueDir(lead, second);
  const partial = new FakeLlm([{ titles: [{ title: "Iguana causa apagón en Corozal", en: "  " }], quotes: [] }]);
  const r1 = await translateQueue(dir, partial, { ...opts, limit: 1 });
  assert.deepEqual([r1.asked, r1.changed], [1, 1]);
  const first = [lead, second].map((q) => read(dir, q.qid)).find((q) => q.articles[0]?.title_en !== undefined) as QueueItem;
  assert.equal(first.articles[0]?.title_en, null, "a blank English: nothing to add");
  assert.deepEqual(uncheckedOf(first).quotes, ["la iguana se metió en el equipo"], "the quote the answer left out stays unchecked");

  const refused = new FakeLlm([new LlmError("Claude API 401: invalid x-api-key", { fatal: true })]);
  const r2 = await translateQueue(dir, refused, opts);
  assert.match(r2.stopped ?? "", /401/);
  assert.equal(r2.changed, 0);

  const dry = new FakeLlm([{ titles: [], quotes: [{ quote: "la iguana se metió en el equipo", en: "the iguana got into the equipment" }] }], { repeat: true });
  const before = readFileSync(join(dir, "queue", `${first.qid}.json`), "utf8");
  await translateQueue(dir, dry, { ...opts, dryRun: true });
  assert.equal(readFileSync(join(dir, "queue", `${first.qid}.json`), "utf8"), before, "a dry run writes nothing");

  assert.deepEqual(parseTranslateArgs(["--data-dir", "x", "--limit", "5", "--dry-run"]), { dataDir: "x", limit: 5, dryRun: true });
  assert.throws(() => parseTranslateArgs(["--limit", "0"]), /unknown argument --limit/);
});

/** A model that, while it answers, does what a reviewer or intake does to the item's file meanwhile. */
const meanwhile = (act: () => void, answer: unknown): LlmClient => ({
  async extract() {
    act();
    return { json: answer, usage: { input: 500, output: 50, cacheRead: 0, cacheWrite: 0 }, model: "claude-sonnet-5-5" };
  },
});
const leadAnswer = { titles: [{ title: "Iguana causa apagón en Corozal", en: "Iguana causes blackout in Corozal" }], quotes: [] };

test("an item decided or changed while its English was asked for is left alone: a decision is never undone", async () => {
  const decided = queueDir(lead);
  const file = join(decided, "queue", `${lead.qid}.json`);
  const r1 = await translateQueue(decided, meanwhile(() => rmSync(file), leadAnswer), opts);
  assert.deepEqual([r1.asked, r1.changed, r1.skipped, existsSync(file)], [1, 0, 1, false], "the reviewer's delete stands");

  const changed = queueDir(lead);
  const intake = stableJson({ ...lead, articles: [...lead.articles, { url: "https://c.example/3", canonical: "https://c.example/3", title: "Otra iguana en Corozal", via: "rss" }] });
  const r2 = await translateQueue(changed, meanwhile(() => writeFileSync(join(changed, "queue", `${lead.qid}.json`), intake), leadAnswer), opts);
  assert.deepEqual([r2.changed, r2.skipped], [0, 1]);
  assert.equal(readFileSync(join(changed, "queue", `${lead.qid}.json`), "utf8"), intake, "intake's change stands; the next run asks again");
});

test("translateQueue never throws and never starts an item past its deadline; items earlier runs got no English for wait behind the rest", async () => {
  const other = { ...lead, qid: qidFor("https://b.example/9"), articles: [{ url: "https://b.example/9", canonical: "https://b.example/9", title: "Ardilla deja sin luz a Ponce", via: "rss" as const }] };
  const dir = queueDir(lead, other);
  const late = await translateQueue(dir, new FakeLlm([]), { ...opts, deadline: Date.now() - 1 });
  assert.deepEqual([late.asked, late.timedOut], [0, true]);

  // The first by name was tried before: with a cap of one, the other is asked.
  const [firstName, secondName] = [lead.qid, other.qid].sort() as [string, string];
  const asked: string[] = [];
  const llm: LlmClient = {
    async extract(args) {
      asked.push(args.user);
      return { json: { titles: [], quotes: [] }, usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, model: "m" };
    },
  };
  const r = await translateQueue(dir, llm, { ...opts, limit: 1, tried: new Set([firstName]) });
  const secondTitle = read(dir, secondName).articles[0]?.title as string;
  assert.ok(asked[0]?.includes(secondTitle), "the untried item first");
  assert.deepEqual(r.untranslated, [secondName], "an answer that fills nothing is recorded, for later runs");

  // A queue file that doesn't parse is that item's error; the rest go on and the usage comes back.
  writeFileSync(join(dir, "queue", `${firstName}.json`), "{ broken");
  const r3 = await translateQueue(dir, new FakeLlm([leadAnswer], { repeat: true }), opts);
  assert.match(r3.errors[0]?.message ?? "", /couldn't read queue/);
  assert.equal(r3.asked, 1);
  assert.ok(r3.usage.input > 0);
});

test("translate:queue by hand logs a run line the budget counts, which intake's checks and the site's last run pass over", async () => {
  const dir = queueDir(lead);
  const r = await translateQueue(dir, new FakeLlm([{ titles: [], quotes: [] }]), opts);
  const now = new Date("2026-12-03T12:00:00Z");
  const line = translateRunLine(r, now, "claude-sonnet-5-5");
  assert.deepEqual([line.translate, line.sources, line.untranslated, line.tokens?.input], [true, [], [lead.qid], 1000]);
  await appendRunLine(dir, line);
  assert.equal(await tokensInMonth(dir, "2026-12"), 1100, "the month's budget counts it");
  assert.deepEqual([...(await triedBefore(dir, now))], [lead.qid]);
  assert.equal(lastIntakeRun(dir), undefined, "not an intake run");
});
