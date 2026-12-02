import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isMainModule } from "../src/main.ts";

// Already a file URL; going through URL.pathname would give file:///C:/C:/… on Windows.
const helper = new URL("../src/main.ts", import.meta.url).href;

test("isMainModule is true for the script node runs, even through a symlinked folder", () => {
  const real = mkdtempSync(join(tmpdir(), "oo-main-"));
  writeFileSync(
    join(real, "script.ts"),
    `import { isMainModule } from ${JSON.stringify(helper)};\nconsole.log(String(isMainModule(import.meta.url)));\n`,
  );
  const linked = join(mkdtempSync(join(tmpdir(), "oo-main-link-")), "linked");
  // A directory symlink needs admin rights or Developer Mode on Windows; a junction needs neither and is resolved the same way.
  symlinkSync(real, linked, process.platform === "win32" ? "junction" : "dir");
  assert.equal(execFileSync(process.execPath, [join(real, "script.ts")], { encoding: "utf8" }).trim(), "true");
  assert.equal(execFileSync(process.execPath, [join(linked, "script.ts")], { encoding: "utf8" }).trim(), "true");
});

test("isMainModule is false for an imported module", () => {
  assert.equal(isMainModule(helper), false);
});
