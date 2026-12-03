// npm run translate:queue (T4.1b): the English of what is waiting, filled in where it is unchecked.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { QueueItemSchema } from "@oo/schema";
import type { Extraction, QueueItem } from "@oo/schema";
import { FakeLlm, LlmError } from "../src/intake/llm.ts";
import { qidFor, writeQueueItem } from "../src/intake/queue.ts";
import { TRANSLATE_PROMPT_SHA256, parseTranslateArgs, translateQueue, uncheckedOf } from "../src/intake/translate.ts";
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
