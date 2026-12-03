import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { qidFor } from "../src/intake/queue.ts";
import { stableJson } from "../src/json.ts";
import { validateIncidents, validateQueue, validateReviews } from "../src/validate.ts";

const refDir = fileURLToPath(new URL("../../../data/reference/", import.meta.url));
const valid = JSON.parse(
  readFileSync(new URL("../../schema/test/fixtures/incident-valid.json", import.meta.url), "utf8"),
);
const put = (dataDir: string, rel: string, value: unknown) => {
  const file = join(dataDir, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`);
};

test("an empty data directory is valid", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oo-validate-"));
  assert.deepEqual(validateIncidents(dataDir, refDir), { count: 0, errors: [] });
});

test("valid files pass and every kind of problem is reported with its file", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oo-validate-"));
  put(dataDir, "incidents/2019/01/cs1-0018.json", valid);
  assert.deepEqual(validateIncidents(dataDir, refDir), { count: 1, errors: [] });

  put(dataDir, "incidents/2019/02/cs1-0019.json", { ...valid, id: "cs1-0019" });
  put(dataDir, "incidents/2019/01/cs1-0020.json", { ...valid, id: "cs1-0020", status: "merged", merged_into: "cs1-0099" });
  put(dataDir, "incidents/2019/01/cs1-0021.json", { ...valid, id: "cs1-0021", cause: "weather" });
  put(dataDir, "incidents/2019/01/cs1-0022.json", "{ not json");
  const { count, errors } = validateIncidents(dataDir, refDir);
  assert.equal(count, 5);
  assert.equal(errors.length, 4, errors.join("\n"));
  assert.match(errors.join("\n"), /cs1-0019\.json: should be at incidents\/2019\/01\/cs1-0019\.json/);
  assert.match(errors.join("\n"), /cs1-0020: merged_into cs1-0099 does not exist/);
  assert.match(errors.join("\n"), /cs1-0021\.json: agent: agent "squirrel" belongs to cause "animal"/);
  assert.match(errors.join("\n"), /cs1-0022\.json: not valid JSON/);
});

const queueItem = (canonical: string, extraction: Record<string, unknown> = {}) => ({
  qid: qidFor(canonical),
  created: "2026-12-02T12:00:00Z",
  articles: [{ url: canonical, canonical, title: "Squirrel knocks out power in Topeka", via: "gdelt" }],
  extraction: {
    is_power_outage: true,
    cause: "animal",
    agent: "squirrel",
    date: "2026-12-01",
    date_basis: "text",
    place: { city: "Topeka", region: "KS", country: "US" },
    customers: 3000,
    targets: ["school"],
    fire: false,
    confidence: 0.9,
    evidence: ["a squirrel got into the substation"],
    ...extraction,
  },
  geocode: { confidence: "high", candidates: [] },
  possible_duplicates: [],
  flags: [],
});

test("queue files are checked too: valid ones pass, and each problem is reported with its file", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oo-validate-"));
  assert.deepEqual(validateQueue(dataDir, refDir), { count: 0, errors: [] });
  const ok = queueItem("https://news.example/squirrel");
  put(dataDir, `queue/${ok.qid}.json`, stableJson(ok));
  assert.deepEqual(validateQueue(dataDir, refDir), { count: 1, errors: [] });

  put(dataDir, "queue/q-0000000000.json", stableJson({ ...ok, qid: "q-0000000000" }));
  const bad = {
    ...queueItem("https://news.example/other", {
      agent: "wind",
      targets: ["moon"],
      evidence: ["one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen"],
    }),
    possible_duplicates: ["cs1-9999"],
  };
  put(dataDir, "queue/q-misnamed.json", JSON.stringify(bad));
  put(dataDir, "queue/q-broken.json", stableJson({ ...ok, qid: "q-broken", extraction: { cause: "animal" } }));
  const { count, errors } = validateQueue(dataDir, refDir);
  const all = errors.join("\n");
  assert.equal(count, 4);
  assert.match(all, /queue\/q-0000000000\.json: qid should be q-[0-9a-f]{10}/);
  assert.match(all, /queue\/q-[0-9a-f]{10}\.json: https:\/\/news\.example\/squirrel is also in queue\/q-[0-9a-f]{10}\.json/);
  assert.match(all, /queue\/q-misnamed\.json: file name should be q-[0-9a-f]{10}\.json/);
  assert.match(all, /queue\/q-misnamed\.json: not in the repo's format/);
  assert.match(all, /queue\/q-misnamed\.json: extraction\.agent: "wind" is not an agent of cause "animal"/);
  assert.match(all, /queue\/q-misnamed\.json: extraction\.targets: unknown target "moon"/);
  assert.match(all, /queue\/q-misnamed\.json: extraction\.evidence: a quote of 15 words or more/);
  assert.match(all, /queue\/q-misnamed\.json: possible_duplicates: cs1-9999 is not an incident/);
  assert.match(all, /queue\/q-broken\.json: extraction\.is_power_outage/);
});

test("review log lines are checked: the schema, each decision's own fields, and an incident that exists", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oo-validate-"));
  put(dataDir, "incidents/2026/12/20261201-aaaaaa.json", "{}");
  const ok = {
    at: "2026-12-03T10:00:00Z",
    reviewer: "Ann",
    qid: "q-0123456789",
    decision: "approve",
    id: "20261201-aaaaaa",
    seconds: 12,
    extractors: [{ model: "claude-sonnet-5-5", effort: "low", prompt: "extract-v1", prompt_sha256: "a".repeat(64) }],
    articles: [{ url: "https://news.example/a", title: "Squirrel outage", published: "2026-12-01T12:00:00Z", via: "rss" }],
    near: ["20261201-aaaaaa", "q-0123456781"],
    changed: [],
  };
  const rejected = { at: "2026-12-03T10:01:00Z", reviewer: "Ann", qid: "q-0123456780", decision: "reject", reason: "not_outage" };
  put(dataDir, "reviews/2026-12.jsonl", `${JSON.stringify(ok)}\n${JSON.stringify(rejected)}\n`);
  assert.deepEqual(validateReviews(dataDir), { count: 2, errors: [] });
  const bad = [
    { ...ok, id: "20261201-bbbbbb" },
    { ...rejected, reason: "boring" },
    { ...ok, changed: undefined },
    { ...ok, evidence: ["a quote"] },
    { ...ok, near: ["20261201-cccccc"] },
    { ...ok, domains: 2 },
  ];
  put(dataDir, "reviews/2026-11.jsonl", `${bad.map((l) => JSON.stringify(l)).join("\n")}\nnot json\n`);
  const { count, errors } = validateReviews(dataDir);
  const all = errors.join("\n");
  assert.equal(count, 9);
  assert.match(all, /reviews\/2026-11\.jsonl:1: id: 20261201-bbbbbb is not an incident/);
  assert.match(all, /reviews\/2026-11\.jsonl:2: reason: a reject's reason is one of/);
  assert.match(all, /reviews\/2026-11\.jsonl:3: changed: changed is required for a approve/);
  assert.match(all, /reviews\/2026-11\.jsonl:4: .*evidence/);
  assert.match(all, /reviews\/2026-11\.jsonl:5: near: 20261201-cccccc is not an incident/);
  assert.match(all, /reviews\/2026-11\.jsonl:6: .*domains/, "counts gave way to facts");
  assert.match(all, /reviews\/2026-11\.jsonl:7: not valid JSON/);
});

test("a duplicate id names both files, and the way to keep the right one for an archive row", () => {
  const dataDir = mkdtempSync(join(tmpdir(), "oo-validate-"));
  // An archive row's date corrected to another month, with the old copy left behind.
  put(dataDir, "incidents/2019/01/cs1-0018.json", valid);
  put(dataDir, "incidents/2019/02/cs1-0018.json", { ...valid, date: "2019-02-01" });
  const { errors } = validateIncidents(dataDir, refDir);
  assert.ok(errors.some((e) => e === "incidents/2019/02/cs1-0018.json: duplicate id cs1-0018, also in incidents/2019/01/cs1-0018.json (for an archive row, npm run migrate:cs1 keeps the right one)"), errors.join("\n"));
});
