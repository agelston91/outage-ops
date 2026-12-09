import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const rawDir = fileURLToPath(new URL("../../../data/raw/cs1/", import.meta.url));

test("raw archive is untouched", () => {
  const lines = readFileSync(join(rawDir, "SHA256SUMS"), "utf8").trim().split("\n");
  assert.equal(lines.length, 5);
  for (const line of lines) {
    const match = /^([0-9a-f]{64}) {2}(.+)$/.exec(line);
    assert.ok(match, `bad SHA256SUMS line: ${line}`);
    const [, expected, name] = match;
    const actual = createHash("sha256")
      .update(readFileSync(join(rawDir, name as string)))
      .digest("hex");
    assert.equal(actual, expected, name);
  }
});

test("DOE's summaries are as downloaded (T5.4): every file in SHA256SUMS, with its sum, and nothing else", () => {
  const dir = fileURLToPath(new URL("../../../data/raw/oe417/", import.meta.url));
  const lines = readFileSync(join(dir, "SHA256SUMS"), "utf8").trim().split("\n");
  assert.ok(lines.length >= 24, "2002 to 2025 at least");
  const listed = new Set<string>();
  for (const line of lines) {
    const match = /^([0-9a-f]{64}) {2}(\d{4}_Annual_Summary(\.\d{4}-\d{2}-\d{2})?\.xlsx?)$/.exec(line);
    assert.ok(match, `bad SHA256SUMS line: ${line}`);
    const [, expected, name] = match;
    listed.add(name as string);
    assert.equal(createHash("sha256").update(readFileSync(join(dir, name as string))).digest("hex"), expected, name);
  }
  const files = readdirSync(dir).filter((n) => n !== "SHA256SUMS" && n !== "VERSION");
  assert.deepEqual(files.sort(), [...listed].sort());
});
