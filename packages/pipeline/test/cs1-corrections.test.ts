import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { loadReference } from "@oo/schema";
import type { IncidentDraft } from "@oo/schema";
import { CORRECTIONS_HEADER, applyCorrections, parseCorrections } from "../src/cs1/corrections.ts";

const ref = loadReference(fileURLToPath(new URL("../../../data/reference/", import.meta.url)));
const HEADER = `${CORRECTIONS_HEADER.join(",")}\n`;
const STORY = "https://www.denverpost.com/2016/10/21/aurora-power-outage-raccoon-electrocuted/";

const raccoon = (extra: Partial<IncidentDraft> = {}): IncidentDraft => ({
  id: "cs1-0885",
  status: "published",
  date: "2016-10-20",
  date_precision: "day",
  title: "Power restored to nearly 27,000 Denver and Aurora residents after raccoon trips transformer",
  cause: "animal",
  agent: "raccoon",
  place: { city: "Denver", region: "CO", country: "US" },
  customers: 27000,
  duration_min: null,
  sources: [{ url: STORY }],
  origin: "cs1",
  cs1_row: 885,
  ...extra,
});

test("a corrections file gives one typed correction per line", () => {
  const corrections = parseCorrections(
    HEADER +
      `885,date,2016-10-21,${STORY},"the outage began early on 21 October 2016, not the 20th",2026-12-02\n` +
      `885,customers,26831,${STORY},the utility counted 26831 customers,2026-12-02\n` +
      `885,targets,hospital,${STORY},two hospitals ran on backup power,2026-12-02\n` +
      "\n" +
      "12,duration_min,null,https://example.com/a,the story gives no duration,2026-12-02\n" +
      "13,agent,bird,https://example.com/b,the story names a bird,2026-12-03T10:00:00Z\n",
    ref,
  );
  assert.deepEqual(
    corrections.map((c) => [c.row, c.field, c.value]),
    [
      [885, "date", "2016-10-21"],
      [885, "customers", 26831],
      [885, "targets", ["hospital"]],
      [12, "duration_min", null],
      [13, "agent", "bird"],
    ],
  );
  assert.equal(corrections[0]?.note, "the outage began early on 21 October 2016, not the 20th");
  assert.equal(corrections[0]?.source, STORY);
  assert.deepEqual(
    corrections.map((c) => c.time),
    ["2026-12-02", "2026-12-02", "2026-12-02", "2026-12-02", "2026-12-03T10:00:00Z"],
  );
});

test("a bad line is refused, naming its line", () => {
  const line = (text: string, time = "2026-12-02") => () => parseCorrections(`${HEADER}${text},${time}\n`, ref);
  assert.throws(() => parseCorrections("row,field\n", ref), /header must be cs1_row,field,value,source,note,time/);
  assert.throws(line(`0,date,2016-10-21,${STORY},n`), /line 2: cs1_row must be an archive row number/);
  assert.throws(line(`885,title,x,${STORY},n`), /line 2: field must be one of date, customers, duration_min, targets, agent, retract, merge_into/);
  assert.throws(line(`885,date,2016-02-30,${STORY},n`), /line 2: "2016-02-30" is not a date/);
  assert.throws(line(`885,customers,-5,${STORY},n`), /line 2: customers must be a whole number or null/);
  assert.throws(line(`885,customers,4000.5,${STORY},n`), /line 2: customers must be a whole number or null/);
  assert.throws(line(`885,targets,spaceport,${STORY},n`), /line 2: unknown target "spaceport"/);
  assert.throws(line(`885,agent,dragon,${STORY},n`), /line 2: unknown agent "dragon"/);
  assert.throws(line("885,date,2016-10-21,denverpost.com,n"), /line 2: source must be an http\(s\) link/);
  assert.throws(line(`885,date,2016-10-21,${STORY},`), /line 2: note must say what the source shows/);
  assert.throws(
    () => parseCorrections(`${HEADER}885,date,2016-10-21,${STORY},a,2026-12-02\n885,date,2016-10-22,${STORY},b,2026-12-02\n`, ref),
    /line 3: row 885 already has a date line at 2026-12-02/,
  );
  assert.throws(line(`885,date,2016-10-21,${STORY},n`, ""), /line 2: time must be when the line was written/);
  assert.throws(line(`885,date,2016-10-21,${STORY},n`, "3 December"), /line 2: time must be when the line was written/);
  // Only a date or a UTC time to the second, so times compare as text: no offset, no minutes alone, no impossible day.
  for (const bad of ["2026-12-03T10:00Z", "2026-12-03T10:00:00+01:00", "2026-12-03T10:00:00.5Z", "2026-02-30", "2026-12-03T24:00:00Z"]) {
    assert.throws(line(`885,date,2016-10-21,${STORY},n`, bad), /line 2: time must be when the line was written/, bad);
  }
  assert.throws(line("885,retract,,,"), /line 2: a retract line's value is the reason/);
  assert.throws(line("885,merge_into,Denver,,"), /line 2: a merge_into line's value is the id of the published incident/);
  assert.throws(line("885,merge_into,cs1-0885,,"), /line 2: a merge_into line's value is the id of the published incident/);
  assert.throws(line("885,retract,a drill,denverpost.com,"), /line 2: source must be an http\(s\) link/);
});

test("corrections change only their own row, and the notes say what changed", () => {
  const corrections = parseCorrections(
    HEADER +
      `885,date,2016-10-21,${STORY},the outage began early on 21 October 2016,2026-12-02\n` +
      `885,customers,26831,${STORY},the utility counted 26831 customers,2026-12-02\n` +
      `885,targets,hospital,${STORY},two hospitals ran on backup power,2026-12-02\n`,
    ref,
  );
  const { draft, applied } = applyCorrections(raccoon({ notes: "electrocuted" }), corrections, ref);
  assert.equal(draft.updated, "2026-12-02", "when its newest line was written");
  assert.equal(draft.date, "2016-10-21");
  assert.equal(draft.customers, 26831);
  assert.deepEqual(draft.targets, ["hospital"]);
  assert.equal(draft.duration_min, null);
  assert.equal(
    draft.notes,
    "electrocuted; Corrected from the source: the outage began early on 21 October 2016; the utility counted 26831 customers; two hospitals ran on backup power",
  );
  assert.deepEqual(
    applied.map((a) => [a.field, a.from, a.to]),
    [
      ["date", "2016-10-20", "2016-10-21"],
      ["customers", 27000, 26831],
      ["targets", undefined, ["hospital"]],
    ],
  );

  const other = raccoon({ id: "cs1-0012", cs1_row: 12 });
  assert.deepEqual(applyCorrections(other, corrections, ref), { draft: other, applied: [] });
});

test("a correction's story joins the sources unless it's already there, whatever its scheme, www or trailing slash", () => {
  const denver7 = "https://www.denver7.com/news/front-range/aurora/power-out-for-thousands-in-aurora";
  const corrections = parseCorrections(
    HEADER +
      `885,date,2016-10-21,${STORY.replace("https://www.", "https://")},the outage began early on 21 October 2016,2026-12-02\n` +
      `885,duration_min,185,${denver7},power was back for everyone by 7 a.m.,2026-12-02\n` +
      `885,customers,26831,${denver7}/,Xcel counted 26831 customers,2026-12-02\n`,
    ref,
  );
  const { draft } = applyCorrections(raccoon({ sources: [{ url: STORY.replace("https:", "http:"), archive: { status: "Y" } }] }), corrections, ref);
  assert.deepEqual(draft.sources, [
    { url: STORY.replace("https:", "http:"), archive: { status: "Y" } },
    { url: denver7, publisher: "denver7.com" },
  ]);
});

test("an agent correction brings the agent's own cause and drops the old species; empty targets remove them", () => {
  const corrections = parseCorrections(
    `${HEADER}885,agent,bird,${STORY},the story names a bird,2026-12-02\n885,targets,,${STORY},no facility lost power,2026-12-02\n`,
    ref,
  );
  const { draft } = applyCorrections(raccoon({ species: "Raccoon", targets: ["hospital"] }), corrections, ref);
  assert.equal(draft.agent, "bird");
  assert.equal(draft.cause, ref.agents.bird?.cause);
  assert.equal("species" in draft, false);
  assert.equal("targets" in draft, false);
});

test("lines apply in time order, so a field's newest line wins; the newest status line retracts or merges the row; updated is the newest time", () => {
  const corrections = parseCorrections(
    HEADER +
      `885,customers,26831,${STORY},Xcel's final count,2026-12-03T10:00:00Z\n` +
      `885,customers,26000,${STORY},the first count,2026-12-02\n` +
      "885,retract,Not an outage report: the story was about a drill.,,,2026-12-04T09:00:00Z\n",
    ref,
  );
  const { draft, applied } = applyCorrections(raccoon(), corrections, ref);
  assert.equal(draft.customers, 26831, "the newest of two customers lines");
  assert.equal(draft.status, "retracted");
  assert.equal(draft.retraction_reason, "Not an outage report: the story was about a drill.");
  assert.equal(draft.updated, "2026-12-04T09:00:00Z");
  assert.equal(draft.notes, "Corrected from the source: the first count; Xcel's final count", "status lines add no note");
  assert.deepEqual(applied.at(-1), { field: "retract", from: "published", to: "retracted: Not an outage report: the story was about a drill.", source: "", note: "" });

  const merged = applyCorrections(raccoon(), parseCorrections(`${HEADER}885,merge_into,cs1-0886,,the same raccoon,2026-12-04T09:00:00Z\n`, ref), ref).draft;
  assert.deepEqual([merged.status, merged.merged_into, merged.updated, "notes" in merged], ["merged", "cs1-0886", "2026-12-04T09:00:00Z", false]);
  // A retraction after a merge: the newest status line decides, and the merge's id goes.
  const both = applyCorrections(
    raccoon(),
    parseCorrections(`${HEADER}885,merge_into,cs1-0886,,,2026-12-04T09:00:00Z\n885,retract,a drill,,,2026-12-05T09:00:00Z\n`, ref),
    ref,
  ).draft;
  assert.deepEqual([both.status, both.retraction_reason, "merged_into" in both], ["retracted", "a drill", false]);
});

test("a line dated by day counts as the end of that day: a hand fix dated today wins over a desk fix of this morning", () => {
  const lines = parseCorrections(
    HEADER + `885,customers,26000,${STORY},the desk's reading,2026-12-05T14:00:00Z
` + `885,customers,26831,${STORY},the utility's count,2026-12-05
`,
    ref,
  );
  const { draft } = applyCorrections(raccoon(), lines, ref);
  assert.deepEqual([draft.customers, draft.updated], [26831, "2026-12-05"]);
});
