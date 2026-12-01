import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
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
