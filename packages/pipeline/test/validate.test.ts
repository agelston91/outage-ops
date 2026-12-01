import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { validateIncidents } from "../src/validate.ts";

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
