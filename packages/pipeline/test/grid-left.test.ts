// grid.yml's passes: which regions still have no file after a pass (src/grid/left.ts), and how the workflow uses it.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PASSES, leftRegions, report } from "../src/grid/left.ts";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const plan = '["us-west","us-northeast","canada"]';

const PLANNED = "2027-01-03T09:50:00Z";
/** left.ts's input: a "name<TAB>created_at" line for each artifact, the plan's first unless `names` has one. */
const files = (names: (string | [string, string])[], planned: string | null = PLANNED) =>
  [...(planned ? [["grid-plan", planned]] : []), ...names.map((n) => (typeof n === "string" ? [n, "2027-01-03T10:20:00Z"] : n))].map((f) => `${f.join("\t")}\n`).join("");

test("leftRegions: the plan's regions with no grid-region-<id> artifact, in the plan's order", () => {
  assert.deepEqual(leftRegions(plan, files(["grid-region-us-west"])), ["us-northeast", "canada"]);
  assert.deepEqual(leftRegions(plan, files([])), ["us-west", "us-northeast", "canada"]);
  assert.deepEqual(leftRegions(plan, files(["grid-region-canada", "grid-region-us-northeast", "grid-region-us-west", "grid-1"]).replace(/\n/g, "\r\n")), []);
});

test("leftRegions counts only files made since the plan: an earlier attempt's, from before a new plan, are left to build", () => {
  const old: [string, string] = ["grid-region-us-west", "2027-01-02T23:59:59Z"];
  assert.deepEqual(leftRegions(plan, files([old, "grid-region-canada"])), ["us-west", "us-northeast"], "older than the plan");
  assert.deepEqual(leftRegions(plan, files([["grid-region-us-west", PLANNED]])), ["us-northeast", "canada"], "made with it");
  assert.deepEqual(leftRegions(plan, files([old, "grid-region-us-west"])), ["us-northeast", "canada"], "built again since");
  // "Re-run all jobs" planned again: the newest plan counts, wherever it is in the list.
  const again: [string, string] = ["grid-plan", "2027-01-04T08:00:00Z"];
  assert.deepEqual(leftRegions(plan, files(["grid-region-us-west", again, ["grid-region-canada", "2027-01-04T08:30:00Z"]])), ["us-west", "us-northeast"]);
  assert.deepEqual(leftRegions(plan, files(["grid-region-us-west", ["grid-plan", PLANNED]], "2027-01-04T08:00:00Z")), ["us-west", "us-northeast", "canada"]);
});

test("leftRegions fails without a plan's file or on a line it can't read: no list isn't an empty list", () => {
  assert.throws(() => leftRegions(plan, files(["grid-region-us-west"], null)), /no grid-plan/);
  assert.throws(() => leftRegions(plan, ""), /no grid-plan/);
  for (const bad of ["grid-region-us-west\n", "grid-region-us-west\tyesterday\n", "grid-region-us-west\t\n"]) assert.throws(() => leftRegions(plan, files([]) + bad), /can't be read/, bad);
});

test("leftRegions takes whole names only, and nothing from an artifact's name reaches the list", () => {
  assert.deepEqual(leftRegions(plan, files(["grid-region-us", "grid-region-us-west-2", "xgrid-region-canada", "grid-region-us-northeast", "grid-region-mexico", "::error::owned", "grid-region-us-west\\t"])), ["us-west", "canada"]);
});

test("leftRegions refuses a plan's list that isn't distinct region ids", () => {
  for (const bad of ["", "null", "{}", "[]", '["us west"]', '["a","a"]', "[1]", '["a\\n::error::x"]', '["-a"]']) {
    assert.throws(() => leftRegions(bad, ""), /the plan's regions/, bad);
  }
});

test("report names the regions the next pass tries, or says every region is there", () => {
  assert.equal(PASSES, 4);
  assert.equal(report(1, ["us-west", "canada"], 19), "::warning title=Grid::Pass 1 of 4 left 2 of 19 regions with no file: us-west, canada. Pass 2 tries them again, each on a new runner.");
  assert.equal(report(2, ["canada"], 19), "::warning title=Grid::Pass 2 of 4 left 1 of 19 regions with no file: canada. Pass 3 tries it again, on a new runner.");
  assert.equal(report(1, [], 19), "::notice title=Grid::All 19 regions have their files after pass 1 of 4.");
  for (const pass of [0, 4, 1.5, Number.NaN]) assert.throws(() => report(pass, [], 19), /--pass/);
});

// ---- grid.yml ----

const workflow = readFileSync(join(repo, ".github/workflows/grid.yml"), "utf8").replace(/\r\n/g, "\n");
/** Each job's own lines, by its id. */
const jobs = new Map<string, string>();
for (const part of workflow.slice(workflow.indexOf("\njobs:\n") + 7).split(/^(?=  [a-z][a-z0-9-]*:$)/m)) {
  const id = /^  ([a-z][a-z0-9-]*):$/m.exec(part)?.[1];
  if (id && part.startsWith("  ")) jobs.set(id, part.replace(/^\s*#.*\n/gm, ""));
}
const job = (id: string) => jobs.get(id) ?? assert.fail(`grid.yml has no job ${id}`);
const regionPasses = [...jobs.keys()].filter((id) => /^region(-\d)?$/.test(id));

/** bash: Git for Windows' own on Windows (the bash.exe in System32 is WSL's), the system's elsewhere. */
function findBash(): string | undefined {
  if (process.platform !== "win32") return "bash";
  const bash = join(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "..", "..", "..", "bin", "bash.exe");
  return existsSync(bash) ? bash : undefined;
}
const bash = findBash();
const needsBash = { skip: bash ? false : "no bash here" };
/** The run block of a job's step with this name, unindented. */
function stepScript(id: string, name: string): string {
  const lines = job(id).split("\n");
  const at = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  assert.ok(at >= 0, `${id} has the step ${name}`);
  const run = lines.findIndex((l, i) => i > at && l.trim() === "run: |");
  const indent = lines[run + 1]!.search(/\S/);
  const body: string[] = [];
  for (const l of lines.slice(run + 1)) {
    if (l.trim() !== "" && l.search(/\S/) < indent) break;
    body.push(l.slice(indent));
  }
  return body.join("\n");
}

/** Each pass after the first: the job that lists what is left, and the pass that builds it. */
const later = [["left", "region", "region-2"], ["left-2", "region-2", "region-3"], ["left-3", "region-3", "region-4"]] as const;

test("grid.yml has PASSES region passes, one download at a time, the same steps, each on what the one before left", () => {
  assert.deepEqual(regionPasses, ["region", "region-2", "region-3", "region-4"]);
  assert.equal(regionPasses.length, PASSES);
  for (const id of regionPasses) {
    assert.match(job(id), /^      max-parallel: 1$/m, id);
    assert.match(job(id), /^      fail-fast: false$/m, id);
    assert.match(job(id), /^    permissions:\n      contents: read\n    [a-z]/m, `${id} runs npm code: a read-only token`);
    assert.match(job(id), id === "region" ? /^    steps: &region-steps$/m : /^    steps: \*region-steps$/m, id);
    // A region a later pass can still build doesn't fail the run; the last pass's does.
    assert.equal(/^    continue-on-error: true$/m.test(job(id)), id !== "region-4", id);
  }
  assert.ok(job("region").includes("region: ${{ fromJSON(needs.planned.outputs.regions) }}"));
  for (const [left, , pass] of later) {
    assert.ok(job(pass).includes(`\n    needs: [planned, ${left}]\n`), pass);
    assert.ok(job(pass).includes(`region: \${{ fromJSON(needs.${left}.outputs.regions) }}`), pass);
    // An empty matrix is an error: a pass with nothing to do is skipped. Never after a cancel.
    assert.ok(job(pass).includes(`\n    if: \${{ !cancelled() && needs.${left}.result == 'success' && needs.${left}.outputs.regions != '[]' }}\n`), pass);
  }
});

test("grid.yml plans on up to 3 runners, each only while there is no plan, and the last one's failure fails the run", () => {
  const conditions = {
    plan: "",
    "plan-2": "    needs: plan\n    if: ${{ !cancelled() && needs.plan.outputs.regions == '' }}\n",
    "plan-3": "    needs: [plan, plan-2]\n    if: ${{ !cancelled() && needs.plan.outputs.regions == '' && needs.plan-2.outputs.regions == '' }}\n",
  };
  for (const [id, condition] of Object.entries(conditions)) {
    assert.ok(job(id).includes(`${condition}    runs-on: ubuntu-26.04\n`), id);
    assert.match(job(id), /^    permissions:\n      contents: read\n    [a-z]/m, id);
    assert.ok(job(id).includes(`\n      LAST_PLAN: "${id === "plan-3" ? "yes" : "no"}"\n    steps: ${id === "plan" ? "&" : "*"}plan-steps\n`), id);
    assert.ok(job(id).includes("\n      regions: ${{ steps.regions.outputs.regions }}\n"), id);
  }
  const steps = job("plan");
  // Every step, the setup's too: the job stays green, so a re-run of the failed jobs keeps the plan.
  const each = steps.slice(steps.indexOf("    steps: &plan-steps\n")).split(/^      - /m).slice(1);
  assert.equal(each.length, 6);
  for (const step of each) assert.ok(step.includes("        continue-on-error: ${{ env.LAST_PLAN != 'yes' }}\n"), step);
  // The regions are the plan's word that it is there: written last, once its file is uploaded.
  assert.ok(steps.indexOf("name: grid-plan") < steps.indexOf("id: regions"));
  // Each only after the one before it passed: a failed step doesn't stop the job any more.
  assert.ok(each[4]!.includes("        id: upload\n        if: ${{ steps.resolve.outcome == 'success' }}\n"));
  assert.ok(each[5]!.includes("        id: regions\n        if: ${{ steps.upload.outcome == 'success' }}\n"));
  const planned = job("planned");
  assert.ok(planned.includes("    needs: [plan, plan-2, plan-3]\n    if: ${{ !cancelled() && (needs.plan.outputs.regions || needs.plan-2.outputs.regions || needs.plan-3.outputs.regions) != '' }}\n"));
  assert.ok(planned.includes("      regions: ${{ needs.plan.outputs.regions || needs.plan-2.outputs.regions || needs.plan-3.outputs.regions }}\n"));
  assert.ok(planned.includes("    permissions: {}\n"));
  // A skipped plan-2 would skip it with the default condition.
  assert.ok(job("region").includes("\n    needs: planned\n    if: ${{ !cancelled() && needs.planned.result == 'success' }}\n"));
});

test("grid.yml's left jobs only read, install nothing, and run only when there is a plan", () => {
  assert.doesNotMatch(job("left"), /npm ci|cache: npm/);
  assert.ok(job("left").includes("REGIONS: ${{ needs.planned.outputs.regions }}"));
  for (const [k, [left, after]] of later.entries()) {
    assert.match(job(left), /^    permissions:\n      contents: read\n      actions: read\n    [a-z]/m, left);
    assert.ok(job(left).includes(`\n    needs: [planned, ${after}]\n    if: \${{ !cancelled() && needs.planned.result == 'success' }}\n`), left);
    assert.ok(job(left).includes(`\n      PASS: ${k + 1}\n    steps: ${k === 0 ? "&" : "*"}left-steps\n`), left);
  }
});

test("build runs only when every region is there: after the last pass passed, or was skipped with nothing left", () => {
  assert.ok(job("build").includes("\n    needs: [planned, left-3, region-4]\n"));
  assert.ok(
    job("build").includes(
      "\n    if: ${{ !cancelled() && needs.left-3.result == 'success' && (needs.region-4.result == 'success' || (needs.region-4.result == 'skipped' && needs.left-3.outputs.regions == '[]')) }}\n",
    ),
  );
  // The default condition would skip it after a skipped pass, further up the chain.
  assert.ok(job("release").includes("\n    if: ${{ !cancelled() && needs.build.result == 'success' && github.ref == 'refs/heads/main' }}\n"));
});

/** A step's script as GitHub runs it (bash -e), after `before` (fake commands), in a folder of its own. */
function runStep(script: string, before: string, env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "oo-grid-yml-"));
  writeFileSync(join(dir, "output"), "");
  const r = spawnSync(bash as string, ["-e", "-c", `${before}\n${script}`], { cwd: repo, encoding: "utf8", env: { ...process.env, GITHUB_OUTPUT: join(dir, "output"), RUNNER_TEMP: dir, ...env } });
  return { code: r.status, out: r.stdout, err: r.stderr, output: readFileSync(join(dir, "output"), "utf8") };
}

const jq = spawnSync("jq", ["--version"]).status === 0;
const needsJq = { skip: bash && jq ? false : "no jq or bash here (CI has both)" };
const leftScript = () => stepScript("left", "The regions with no file yet");
const leftEnv = { REGIONS: plan, GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "7", PASS: "1" };
/** gh, answering what `does` prints; a sleep that only says so. */
const fakeGh = (does: string) => `gh() { echo "gh $*" >&2; ${does}; }\nsleep() { echo "sleep $1" >&2; }`;

test("the left step, run as written: the run's artifacts in, the regions still missing out", needsBash, () => {
  const lines = (...names: string[]) => fakeGh(`printf '%s\\t%s\\n' ${["grid-plan", ...names].map((n) => `${n} 2027-01-03T09:50:00Z`).join(" ")}`);
  const some = runStep(leftScript(), lines("grid-region-canada"), leftEnv);
  assert.equal(some.code, 0, some.err);
  assert.equal(some.output, 'regions=["us-west","us-northeast"]\n');
  assert.match(some.out, /^::warning title=Grid::Pass 1 of 4 left 2 of 3 regions with no file: us-west, us-northeast\./);
  assert.match(some.err, /gh api --paginate repos\/o\/r\/actions\/runs\/7\/artifacts\?per_page=100 /);
  const none = runStep(leftScript(), lines("grid-region-canada", "grid-region-us-west", "grid-region-us-northeast"), leftEnv);
  assert.deepEqual([none.code, none.output, /sleep/.test(none.err)], [0, "regions=[]\n", false]);
});

test("the left step asks 3 times, 20 s apart, starting its list again each time; then it fails, with no list", needsBash, () => {
  // The first answer breaks off after a line that would count us-west as built.
  const late = runStep(leftScript(), `n=0\n${fakeGh("n=$((n+1)); if [ $n -lt 3 ]; then printf 'grid-region-us-west\\t2027-01-03T10:00:00Z\\n'; return 1; fi; printf 'grid-plan\\t2027-01-03T09:50:00Z\\n'")}`, leftEnv);
  assert.deepEqual([late.code, late.output], [0, 'regions=["us-west","us-northeast","canada"]\n'], late.err);
  assert.equal(late.err.split("sleep 20").length - 1, 2);
  const down = runStep(leftScript(), fakeGh("return 1"), leftEnv);
  assert.notEqual(down.code, 0);
  assert.equal(down.output, "", "no list is not an empty list");
  assert.deepEqual([down.err.split("gh api").length - 1, down.err.split("sleep 20").length - 1], [3, 2]);
  assert.match(down.out, /^::error title=Grid::/m);
});

test("the left step's own --jq reads GitHub's answer: no expired artifact, whole names, the time each was made", needsJq, () => {
  const dir = mkdtempSync(join(tmpdir(), "oo-grid-api-"));
  const item = (name: string, created_at: string, expired = false) => ({ id: 1, name, size_in_bytes: 5, expired, created_at, expires_at: "2027-01-10T00:00:00Z", workflow_run: { id: 7 } });
  const page = {
    total_count: 5,
    artifacts: [
      item("grid-region-us-west", "2027-01-03T10:00:00Z", true),
      item("grid-region-us-northeast", "2027-01-02T10:00:00Z"),
      item("grid-region-canada-2", "2027-01-03T10:00:00Z"),
      item("grid-region-canada", "2027-01-03T10:00:00Z"),
      item("grid-plan", "2027-01-03T09:50:00Z"),
    ],
  };
  writeFileSync(join(dir, "page.json"), JSON.stringify(page));
  const r = runStep(leftScript(), fakeGh('while [ "$1" != --jq ]; do shift; done; jq -r "$2" "$PAGE"'), { ...leftEnv, PAGE: join(dir, "page.json") });
  assert.deepEqual([r.code, r.output], [0, 'regions=["us-west","us-northeast"]\n'], r.err);
});

test("a job of its own starts the deploy after a release, from main, and only warns when it can't", needsBash, () => {
  const deploy = job("deploy");
  assert.ok(deploy.includes("\n    needs: release\n    if: ${{ !cancelled() && needs.release.result == 'success' }}\n"));
  assert.match(deploy, /^    permissions:\n      actions: write\n    [a-z]/m);
  assert.doesNotMatch(deploy, /uses:/, "nothing but the request");
  assert.match(job("release"), /^    permissions:\n      contents: write\n    [a-z]/m);
  for (const [id, text] of jobs) if (id !== "release" && id !== "deploy") assert.doesNotMatch(text, /: write$/m, id);
  const script = stepScript("deploy", "Deploy the site with the new grid");
  const env = { GITHUB_REPOSITORY: "o/r", GITHUB_REF_NAME: "other" };
  const ok = runStep(script, 'gh() { echo "gh $*"; }', env);
  assert.deepEqual([ok.code, ok.out], [0, "gh workflow run deploy.yml --repo o/r --ref main\n"]);
  const failed = runStep(script, "gh() { return 1; }", env);
  assert.equal(failed.code, 0, "the release is out: the run doesn't fail");
  assert.match(failed.out, /^::warning title=Grid::The release is published, but the deploy couldn't be started/);
});

test("the release checks that the manifest lists every region of config/grid.json, once each", { skip: jq ? false : "no jq here (CI has it)" }, () => {
  const filter = /jq -e --slurpfile m "\$manifest" '(\(\[\.regions.*?)' "\$config"/.exec(stepScript("release", "Check the files"))?.[1];
  assert.ok(filter, "the check is in the step");
  const dir = mkdtempSync(join(tmpdir(), "oo-grid-jq-"));
  const config = join(repo, "config/grid.json");
  const ids = (JSON.parse(readFileSync(config, "utf8")) as { regions: { id: string }[] }).regions.map((r) => r.id);
  const status = (extracts: string[]) => {
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ extracts: extracts.map((id) => ({ id })) }));
    return spawnSync("jq", ["-e", "--slurpfile", "m", join(dir, "manifest.json"), filter, config]).status;
  };
  assert.equal(status([...ids].reverse()), 0);
  for (const wrong of [ids.slice(1), [...ids, ids[0]!], [...ids.slice(1), "mexico"], []]) assert.equal(status(wrong), 1, String(wrong.length));
});
