import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { DICTIONARY_PATH, renderDataDictionary } from "../scripts/data-dictionary.ts";
import { INCIDENT_FIELDS } from "../src/index.ts";

test("the data dictionary lists every Incident field, the nested ones too, each with a description", () => {
  const md = renderDataDictionary();
  for (const field of INCIDENT_FIELDS) assert.match(md, new RegExp(`^\\| \`${field}\` \\|`, "m"), field);
  for (const nested of ["place.country", "geo.precision", "sources[].url", "sources[].archive.status"]) {
    assert.ok(md.includes(`| \`${nested}\` |`), nested);
  }
  const rows = md.split("\n").filter((l) => l.startsWith("| `"));
  assert.ok(rows.every((r) => !r.endsWith("|  |")), "every row has a description");
  assert.match(md, /\| `customers` \| whole number \| optional; may be null \| .*Absent: not checked/);
});

test("the committed data dictionary is up to date (run npm run docs:schema)", () => {
  assert.ok(existsSync(DICTIONARY_PATH), "run npm run docs:schema");
  assert.equal(readFileSync(DICTIONARY_PATH, "utf8"), renderDataDictionary());
});
