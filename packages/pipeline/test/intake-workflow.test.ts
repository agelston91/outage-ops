// intake.yml's commit job, run as written: its shell functions are taken from the workflow and run with bash.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { stableJson } from "../src/json.ts";
import { TIP_REPLIES } from "../src/intake/tips.ts";
import { sandbox } from "./git-sandbox.ts";

const workflow = readFileSync(fileURLToPath(new URL("../../../.github/workflows/intake.yml", import.meta.url)), "utf8");

/** One of the commit job's shell functions, as the workflow has it, unindented. */
function shellFunction(name: string): string {
  const lines = workflow.split("\n");
  const start = lines.findIndex((l) => l.trim() === `${name}() {`);
  assert.ok(start >= 0, `${name} is in intake.yml`);
  const indent = (lines[start] as string).indexOf(name);
  const end = lines.findIndex((l, i) => i > start && l === `${" ".repeat(indent)}}`);
  return lines
    .slice(start, end + 1)
    .map((l) => l.slice(indent))
    .join("\n");
}

/** bash: Git for Windows' own on Windows (the bash.exe in System32 is WSL's), the system's elsewhere. */
function findBash(): string | undefined {
  if (process.platform !== "win32") return "bash";
  const exec = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();
  const bash = join(exec, "..", "..", "..", "bin", "bash.exe");
  return existsSync(bash) ? bash : undefined;
}
const bash = findBash();

const item = (qid: string, articles: Record<string, unknown>[]) => stableJson({ articles, qid });
const art = (n: number, over: Record<string, unknown> = {}) => ({ canonical: `https://news.example/${n}`, title: `Ardilla deja sin luz a Omaha (${n})`, url: `https://news.example/${n}`, via: "rss", ...over });

test("report_decided: a decided item this run only gave English is changed by this run, with no links; one it added an article to lists that article", { skip: bash ? false : "no bash here" }, () => {
  const s = sandbox();
  const dir = s.clone("bot");
  const english = "data/queue/q-0000000001.json";
  const added = "data/queue/q-0000000002.json";
  s.write(dir, english, item("q-0000000001", [art(1)]));
  s.write(dir, added, item("q-0000000002", [art(2)]));
  s.git(dir, "add", "--all");
  s.git(dir, "commit", "--quiet", "-m", "Base");
  // The run: English for the first item's headline, an article added to the second.
  s.write(dir, english, item("q-0000000001", [art(1, { title_en: "Squirrel leaves Omaha without power (1)" })]));
  s.write(dir, added, item("q-0000000002", [art(2), art(3)]));
  s.git(dir, "add", "--all");
  s.git(dir, "commit", "--quiet", "-m", "Intake: run 1");
  const intake = s.git(dir, "rev-parse", "HEAD").trim();
  const summary = join(s.root, "summary.md").replaceAll("\\", "/");
  const script = [shellFunction("report_decided"), `decided=(${english} ${added})`, `intake_commit=${intake}`, `GITHUB_STEP_SUMMARY='${summary}'`, "report_decided"].join("\n");
  const run = spawnSync(bash as string, ["-c", script], { cwd: dir, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^::warning::A reviewer decided 2 queue item\(s\) that this run changed meanwhile/);
  const text = readFileSync(summary, "utf8");
  assert.match(text, /\n {4}data\/queue\/q-0000000001\.json: changed by this run\n {4}data\/queue\/q-0000000002\.json: changed by this run\n {6}https:\/\/news\.example\/3\n/, text);
});

test("the commit job answers tips in TIP_REPLIES' words, only open issues labelled tip, each once; only it can write issues", { skip: bash ? false : "no bash here" }, () => {
  for (const [kind, words] of Object.entries(TIP_REPLIES)) {
    const run = spawnSync(bash as string, ["-c", `${shellFunction("reply")}\nreply ${kind}`], { encoding: "utf8" });
    assert.equal(run.stdout.trim(), words, kind);
  }
  // gh stands in for GitHub: each issue's facts (state, pull request, labelled tip, needs-link, needs-person), and
  // every call made.
  const fakeGh = [
    "gh() {",
    '  if [ "$1" = "api" ] && [ "$2" != "--silent" ] && [ "$2" != "-X" ]; then',
    '    case "$2" in */7) echo "open false true false false" ;; */8) echo "closed false true false false" ;; */9) echo "open false true true false" ;; */10) echo "open true true false false" ;; */12|*/13|*/14) echo "open false true false false" ;; */15) echo "open false true false true" ;; *) echo "open false false false false" ;; esac',
    "    return 0",
    "  fi",
    '  echo "gh $*" >> calls.txt',
    "}",
  ].join("\n");
  const s = sandbox();
  const answers = ["answer 7 queued", "answer 8 queued", "answer 9 needs_link", "answer 10 known", "answer 11 known", "answer '7/../x' known", "answer 7 bogus"];
  const more = ["answer 12 needs_link", "answer 13 declined", "answer 14 stale", "answer 15 declined"];
  const script = [fakeGh, "REPO=owner/repo", shellFunction("reply"), shellFunction("answer"), ...answers, ...more].join("\n");
  const run = spawnSync(bash as string, ["-c", script], { cwd: s.root, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(readFileSync(join(s.root, "calls.txt"), "utf8").trim().split("\n"), [
    `gh api --silent repos/owner/repo/issues/7/comments -f body=${TIP_REPLIES.queued}`,
    "gh api --silent repos/owner/repo/issues/7/labels -f labels[]=queued",
    "gh api --silent -X PATCH repos/owner/repo/issues/7 -f state=closed -f state_reason=completed",
    `gh api --silent repos/owner/repo/issues/12/comments -f body=${TIP_REPLIES.needs_link}`,
    "gh api --silent repos/owner/repo/issues/12/labels -f labels[]=needs-link",
    `gh api --silent repos/owner/repo/issues/13/comments -f body=${TIP_REPLIES.declined}`,
    "gh api --silent repos/owner/repo/issues/13/labels -f labels[]=needs-person",
    `gh api --silent repos/owner/repo/issues/14/comments -f body=${TIP_REPLIES.stale}`,
    "gh api --silent -X PATCH repos/owner/repo/issues/14 -f state=closed -f state_reason=completed",
  ]);
  assert.match(run.stdout, /#7: no answer for "bogus"; skipped/);
  // The intake job runs third-party code: it may read issues, never write them.
  const jobs = workflow.split(/\n  (?=intake:|commit:)/);
  assert.match(jobs[1] ?? "", /permissions:\n {6}contents: read\n(?: {6}#.*\n)? {6}issues: read\n/);
  assert.match(jobs[2] ?? "", /permissions:\n {6}contents: write\n(?: {6}#.*\n)? {6}issues: write\n/);
  assert.match(workflow, /--tips handoff\/tips\.json/);
});
