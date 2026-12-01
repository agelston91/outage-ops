import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { isMainModule } from "../src/main.ts";

const helper = pathToFileURL(new URL("../src/main.ts", import.meta.url).pathname).href;

test("isMainModule is true for the script node runs, even through a symlinked folder", () => {
  const real = mkdtempSync(join(tmpdir(), "oo-main-"));
  writeFileSync(
    join(real, "script.ts"),
    `import { isMainModule } from ${JSON.stringify(helper)};\nconsole.log(String(isMainModule(import.meta.url)));\n`,
  );
  const linked = join(mkdtempSync(join(tmpdir(), "oo-main-link-")), "linked");
  symlinkSync(real, linked, "dir");
  assert.equal(execFileSync(process.execPath, [join(real, "script.ts")], { encoding: "utf8" }).trim(), "true");
  assert.equal(execFileSync(process.execPath, [join(linked, "script.ts")], { encoding: "utf8" }).trim(), "true");
});

test("isMainModule is false for an imported module", () => {
  assert.equal(isMainModule(helper), false);
});
