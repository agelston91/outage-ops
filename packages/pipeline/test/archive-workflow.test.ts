// archive.yml's last step, run as written with bash: it reads npm run archive's result line and prints the run's cause
// in its own words, as the public annotation (Archive #34, 21 December 2026, said only "failed").
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CAUSES } from "../src/archive/run.ts";

const workflow = readFileSync(fileURLToPath(new URL("../../../.github/workflows/archive.yml", import.meta.url)), "utf8");

/** The run block of the step with this name, unindented; and its `if:`. */
function stepScript(name: string): string {
  const lines = workflow.split("\n");
  const at = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  assert.ok(at >= 0, `${name} is in archive.yml`);
  stepIf = lines.slice(at + 1, at + 4).find((l) => l.trim().startsWith("if: "))?.trim();
  const run = lines.findIndex((l, i) => i > at && l.trim() === "run: |");
  const indent = (lines[run + 1] as string).search(/\S/);
  const body: string[] = [];
  for (const l of lines.slice(run + 1)) {
    if (l.trim() !== "" && l.search(/\S/) < indent) break;
    body.push(l.slice(indent));
  }
  return body.join("\n");
}

/** bash: Git for Windows' own on Windows (the bash.exe in System32 is WSL's), the system's elsewhere. */
function findBash(): string | undefined {
  if (process.platform !== "win32") return "bash";
  const exec = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();
  const bash = join(exec, "..", "..", "..", "bin", "bash.exe");
  return existsSync(bash) ? bash : undefined;
}
const bash = findBash();
let stepIf: string | undefined;
const script = stepScript("Say why, and fail the run when archiving failed");

/** The step, with this result file (undefined: none) and the archive step's outcome. */
function say(result: string | undefined, outcome = "success") {
  const dir = mkdtempSync(join(tmpdir(), "oo-archive-yml-"));
  if (result !== undefined) writeFileSync(join(dir, "archive-result.txt"), result);
  // As GitHub runs a step: bash -e.
  const run = spawnSync(bash as string, ["-e", "-c", script], { cwd: dir, encoding: "utf8", env: { ...process.env, OUTCOME: outcome } });
  return { code: run.status, out: run.stdout, err: run.stderr };
}
const line = (cause: string, level: string, quiet = "none", busy = "no") => `cause=${cause} level=${level} tries=4 checked=4 answered=0 captured=0 unanswered=4 busy=${busy} quiet_hours=${quiet}\n`;

test("the last step runs after every archive step that ran, failed or not: a warning comes from a passing step", () => {
  assert.equal(stepIf, "if: ${{ !cancelled() && steps.archive.outcome != 'skipped' }}");
});

test("the last step: an ok run gets a notice with its counts; a warning names the cause and passes; an error names it and fails", { skip: bash ? false : "no bash here" }, () => {
  assert.deepEqual(say("cause=ok level=ok tries=1 checked=5 answered=5 captured=2 unanswered=0 busy=no quiet_hours=none\n"), {
    code: 0,
    out: "::notice::ok (tries: 1; sources checked: 5, answered: 5, captured: 2, without an answer: 0).\n",
    err: "",
  });
  assert.match(say("cause=ok level=ok tries=1 checked=2 answered=1 captured=0 unanswered=1 busy=yes quiet_hours=none\n").out, /^::notice::ok \(.*; a try stopped on archive\.org's 429 or Save Page Now's limits\)\.\n$/);
  const warned = say(line("lookups-down", "warning", "2"));
  assert.equal(warned.code, 0);
  assert.equal(
    warned.out,
    "::warning::lookups-down: archive.org's lookups weren't working, the control lookup of example.com included (tries: 4; sources checked: 4, answered: 0, captured: 0, without an answer: 4; hours without an answer while sources were due: 2). Not a failure until archiving has had no answer for 24 hours (docs/runbook.md, A failing run).\n",
  );
  const failed = say(line("busy", "error", "26"));
  assert.equal(failed.code, 1);
  assert.match(failed.out, /^::error::busy: archive\.org asked for fewer requests .*hours without an answer while sources were due: 26\)\. docs\/runbook\.md, A failing run, says what to do\.\n$/);
});

test("the last step names every cause the run can give, in its own words", { skip: bash ? false : "no bash here" }, () => {
  for (const cause of CAUSES.filter((c) => c !== "ok")) {
    const r = say(line(cause, "error"));
    assert.equal(r.code, 1, cause);
    assert.match(r.out, new RegExp(`^::error::${cause}: `), cause);
  }
});

test("the last step prints nothing of a result that isn't in the run's form, and fails on it or on none", { skip: bash ? false : "no bash here" }, () => {
  for (const bad of [undefined, "", "cause=ok level=ok tries=1 checked=1 answered=1 captured=0 unanswered=0 busy=no quiet_hours=none ::error::owned\n", "cause=owned level=ok tries=1 checked=1 answered=1 captured=0 unanswered=0 busy=no quiet_hours=none\n", "::error::owned\ncause=ok level=ok tries=1 checked=1 answered=1 captured=0 unanswered=0 busy=no quiet_hours=none\n", "cause=ok level=ok tries=1 checked=1 answered=1 unanswered=0 quiet_hours=none\n"]) {
    const r = say(bad);
    assert.equal(r.code, 1, String(bad));
    assert.equal(r.out, "::error::npm run archive left no result in its form: it crashed, ran out of time, or wrote something else (docs/runbook.md, A failing run).\n");
  }
  // A failed step whose result says ok still fails the run.
  const r = say(line("ok", "ok"), "failure");
  assert.match(r.out, /^::notice::ok /, "its counts first");
  assert.equal(r.code, 1);
  assert.match(r.out, /\n::error::npm run archive failed though its result says ok /);
});
