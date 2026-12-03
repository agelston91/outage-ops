import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  CAUSES,
  ExtractionSchema,
  QueueItemSchema,
  cs1Id,
  incidentId,
  incidentPath,
  loadReference,
  makeIncidentSchema,
} from "../src/index.ts";

const ref = loadReference(fileURLToPath(new URL("../../../data/reference/", import.meta.url)));
const schema = makeIncidentSchema(ref);
const valid = JSON.parse(readFileSync(new URL("./fixtures/incident-valid.json", import.meta.url), "utf8"));
const changed = (changes: Record<string, unknown>) => ({ ...structuredClone(valid), ...changes });
const without = (key: string) => {
  const copy = structuredClone(valid);
  delete copy[key];
  return copy;
};
const rejects = (value: unknown, pattern: RegExp) => {
  const result = schema.safeParse(value);
  assert.equal(result.success, false, "expected the schema to reject this incident");
  assert.match(JSON.stringify(result.error?.issues), pattern);
};

test("incident-valid.json parses", () => {
  const result = schema.safeParse(valid);
  assert.equal(result.success, true, JSON.stringify(result.error?.issues));
});

test("cause 'squirrel' is rejected: it is an agent, not a cause", () => {
  rejects(changed({ cause: "squirrel" }), /cause/);
});

test("agent squirrel under cause weather is rejected", () => {
  rejects(changed({ cause: "weather" }), /squirrel.*animal/);
});

test("an unknown agent or target is rejected", () => {
  rejects(changed({ agent: "dragon" }), /dragon/);
  rejects(changed({ targets: ["moon base"] }), /moon base/);
});

test("customers absent stays absent and null stays null through a JSON round trip", () => {
  const absent = schema.parse(without("customers"));
  assert.equal("customers" in absent, false);
  assert.equal("customers" in schema.parse(JSON.parse(JSON.stringify(absent))), false);

  const nulled = schema.parse(changed({ customers: null }));
  assert.equal(nulled.customers, null);
  assert.equal(schema.parse(JSON.parse(JSON.stringify(nulled))).customers, null);
});

test("geo at 0,0 is rejected", () => {
  rejects(changed({ geo: { ...valid.geo, lat: 0, lon: 0 } }), /0,0/);
});

test("merged needs merged_into and retracted needs retraction_reason", () => {
  rejects(changed({ status: "merged" }), /merged_into/);
  assert.equal(schema.safeParse(changed({ status: "merged", merged_into: "cs1-0017" })).success, true);
  rejects(changed({ status: "retracted" }), /retraction_reason/);
  assert.equal(schema.safeParse(changed({ status: "retracted", retraction_reason: "not an outage" })).success, true);
  rejects(changed({ merged_into: "cs1-0017" }), /merged_into/);
});

test("at least one source, each with a url or a title, and a title of at most 300 characters", () => {
  rejects(changed({ sources: [] }), /sources/);
  rejects(changed({ sources: [{ archive: { status: "Y" } }] }), /url or a title/);
  assert.equal(schema.safeParse(changed({ sources: [{ title: "Headline only" }] })).success, true);
  rejects(changed({ title: "x".repeat(301) }), /title/);
  assert.equal(schema.safeParse(changed({ title: "x".repeat(300) })).success, true);
});

test("a source link is checked as written: it must parse and start with http:// or https://", () => {
  rejects(changed({ sources: [{ url: "https://exa mple.com/a" }] }), /"url"/);
  rejects(changed({ sources: [{ url: "ftp://example.com/a" }] }), /http\(s\) link/);
  // zod 4's own URL check trims the value before later checks see it; these must still fail.
  rejects(changed({ sources: [{ url: " https://example.com/a" }] }), /http\(s\) link/);
  rejects(changed({ sources: [{ url: "\nhttps://example.com/a" }] }), /http\(s\) link/);
});

test("unknown fields and bad dates are rejected", () => {
  rejects(changed({ custmers: 5 }), /custmers/);
  rejects(changed({ date: "2019-02-30" }), /date/);
});

test("unknown fields are rejected inside place, geo, a source and its archive copy too", () => {
  rejects(changed({ place: { ...valid.place, zip: "04401" } }), /zip/);
  rejects(changed({ geo: { ...valid.geo, alt: 30 } }), /alt/);
  rejects(changed({ sources: [{ ...valid.sources[0], via: "rss" }] }), /via/);
  rejects(changed({ sources: [{ ...valid.sources[0], archive: { status: "Y", note: "x" } }] }), /note/);
});

test("added is the date-time a record was first published: never a bare date", () => {
  assert.equal(schema.safeParse(changed({ added: "2026-12-03T10:00:00Z", updated: "2026-12-03T10:00:00Z" })).success, true);
  rejects(changed({ added: "2026-12-03" }), /added/);
});

test("a US incident's region is a state code from regions.json; absent is allowed, other countries aren't held to it", () => {
  const at = (place: object) => changed({ place });
  assert.equal(schema.safeParse(at({ city: "Bangor", region: "ME", country: "US" })).success, true);
  assert.equal(schema.safeParse(at({ city: "Bangor", country: "US" })).success, true);
  rejects(at({ city: "Bangor", region: "Maine", country: "US" }), /region.*state code/);
  rejects(at({ city: "San Juan", region: "PR", country: "US" }), /region.*state code/);
  assert.equal(schema.safeParse(at({ city: "Glasgow", region: "SCT", country: "GB" })).success, true);
});

test("cs1Id, incidentId and incidentPath", () => {
  assert.equal(cs1Id(18), "cs1-0018");
  assert.equal(cs1Id(2578), "cs1-2578");
  const id = incidentId("2026-12-01", "https://example.com/a");
  assert.match(id, /^20261201-[0-9a-f]{6}$/);
  assert.equal(incidentId("2026-12-01", "https://example.com/a"), id);
  assert.notEqual(incidentId("2026-12-01", "https://example.com/b"), id);
  assert.equal(incidentPath({ id: "cs1-0018", date: "2019-01-16" }), "incidents/2019/01/cs1-0018.json");
});

test("every alias in agents, targets and countries belongs to exactly one key", () => {
  const tables: [string, Record<string, { aliases: string[]; species_aliases?: string[]; region_names?: Record<string, string> }>][] = [
    ["agents", ref.agents],
    ["targets", ref.targets],
    ["countries", ref.countries],
  ];
  for (const [name, table] of tables) {
    const owner = new Map<string, string>();
    for (const [key, entry] of Object.entries(table)) {
      const names = [...entry.aliases, ...(entry.species_aliases ?? []), ...Object.keys(entry.region_names ?? {})];
      for (const alias of names) {
        assert.equal(alias, alias.toLowerCase().trim(), `${name}.${key}: alias "${alias}" must be lower-case`);
        assert.equal(owner.get(alias) ?? key, key, `${name}: "${alias}" is under both ${owner.get(alias)} and ${key}`);
        owner.set(alias, key);
      }
    }
  }
});

test("reference data covers every cause and maps Ontario to CA.08", () => {
  assert.deepEqual([...CAUSES].sort(), [...new Set(Object.values(ref.agents).map((a) => a.cause)), "unknown"].sort());
  assert.equal(ref.regions.CA?.codes.ON, "08");
  assert.equal(ref.regions.US?.codes.SC, "SC");
});

test("an extraction keeps confidence within 0..1 and at most 3 evidence quotes", () => {
  const extraction = {
    is_power_outage: true,
    cause: "animal",
    agent: "squirrel",
    date_basis: "text",
    place: { city: "Bangor", region: "ME", country: "US" },
    targets: [],
    fire: false,
    confidence: 0.9,
    evidence: ["a squirrel got into a transformer"],
  };
  assert.equal(ExtractionSchema.safeParse(extraction).success, true);
  assert.equal(ExtractionSchema.safeParse({ ...extraction, confidence: 1.2 }).success, false);
  assert.equal(ExtractionSchema.safeParse({ ...extraction, evidence: ["a", "b", "c", "d"] }).success, false);
});

test("a queue item's English: a headline's is 1 to 300 characters or null, a quote's is keyed by one of its quotes and under 15 words", () => {
  const quote = "una ardilla dañó un transformador";
  const item = {
    qid: "q-0123456789",
    created: "2026-12-03T10:00:00Z",
    articles: [{ url: "https://a.example.com/1", canonical: "https://a.example.com/1", title: "Ardilla deja sin luz a Bangor", via: "rss", title_en: "Squirrel leaves Bangor without power" }],
    extraction: {
      is_power_outage: true,
      cause: "animal",
      agent: "squirrel",
      date_basis: "text",
      place: { city: "Bangor", region: "ME", country: "US" },
      targets: [],
      fire: false,
      confidence: 0.9,
      evidence: [quote],
      evidence_en: { [quote]: "a squirrel damaged a transformer" },
    },
    geocode: { confidence: "none", candidates: [] },
    possible_duplicates: [],
    flags: [],
  };
  const withArticle = (over: Record<string, unknown>) => ({ ...item, articles: [{ ...item.articles[0], ...over }] });
  const withEnglish = (evidence_en: Record<string, unknown>) => ({ ...item, extraction: { ...item.extraction, evidence_en } });
  assert.equal(QueueItemSchema.safeParse(item).success, true);
  assert.equal(QueueItemSchema.safeParse(withArticle({ title_en: null })).success, true, "null: checked, English already");
  assert.equal(QueueItemSchema.safeParse(withEnglish({ [quote]: null })).success, true);
  assert.equal(QueueItemSchema.safeParse(withEnglish({})).success, true, "no key: not checked");
  assert.equal(QueueItemSchema.safeParse(withArticle({ title_en: "" })).success, false);
  assert.equal(QueueItemSchema.safeParse(withArticle({ title_en: "x".repeat(301) })).success, false);
  const stray = QueueItemSchema.safeParse(withEnglish({ "another quote": "another" }));
  assert.equal(stray.success, false, "a key that isn't one of the quotes");
  assert.match(JSON.stringify(stray.error?.issues), /isn't one of the evidence quotes/);
  const long = QueueItemSchema.safeParse(withEnglish({ [quote]: "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen" }));
  assert.equal(long.success, false, "an English quote of 15 words");
  assert.match(JSON.stringify(long.error?.issues), /15 words or more/);
});
