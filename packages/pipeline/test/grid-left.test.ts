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

test("leftRegions: the plan's regions with no grid-region-<id> artifact, in the plan's order", () => {
  assert.deepEqual(leftRegions(plan, "grid-plan\ngrid-region-us-west\n"), ["us-northeast", "canada"]);
  assert.deepEqual(leftRegions(plan, ""), ["us-west", "us-northeast", "canada"]);
  assert.deepEqual(leftRegions(plan, "grid-region-canada\r\ngrid-region-us-northeast\r\ngrid-region-us-west\r\ngrid-1\n"), []);
});

test("leftRegions takes whole names only, and nothing from an artifact's name reaches the list", () => {
  const names = "grid-region-us\ngrid-region-us-west-2\nxgrid-region-canada\ngrid-region-us-northeast\ngrid-region-mexico\n::error::owned\n";
  assert.deepEqual(leftRegions(plan, names), ["us-west", "canada"]);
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
  assert.ok(job("region").includes("region: ${{ fromJSON(needs.plan.outputs.regions) }}"));
  for (const [left, , pass] of later) {
    assert.ok(job(pass).includes(`\n    needs: [plan, ${left}]\n`), pass);
    assert.ok(job(pass).includes(`region: \${{ fromJSON(needs.${left}.outputs.regions) }}`), pass);
    // An empty matrix is an error: a pass with nothing to do is skipped. Never after a cancel.
    assert.ok(job(pass).includes(`\n    if: \${{ !cancelled() && needs.${left}.result == 'success' && needs.${left}.outputs.regions != '[]' }}\n`), pass);
  }
});

test("grid.yml's left jobs only read, install nothing, and run only when the plan passed", () => {
  assert.doesNotMatch(job("left"), /npm ci|cache: npm/);
  assert.ok(job("left").includes("REGIONS: ${{ needs.plan.outputs.regions }}"));
  for (const [k, [left, after]] of later.entries()) {
    assert.match(job(left), /^    permissions:\n      contents: read\n      actions: read\n    [a-z]/m, left);
    assert.ok(job(left).includes(`\n    needs: [plan, ${after}]\n    if: \${{ !cancelled() && needs.plan.result == 'success' }}\n`), left);
    assert.ok(job(left).includes(`\n      PASS: ${k + 1}\n    steps: ${k === 0 ? "&" : "*"}left-steps\n`), left);
  }
});

test("build runs only when every region is there: after the last pass passed, or was skipped with nothing left", () => {
  assert.ok(job("build").includes("\n    needs: [plan, left-3, region-4]\n"));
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

test("the left step, run as written: the run's artifacts in, the regions still missing out; it fails when they can't be listed", needsBash, () => {
  const script = stepScript("left", "The regions with no file yet");
  const env = { REGIONS: plan, GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "7", PASS: "1" };
  const gh = (does: string) => `gh() { echo "gh $*" >&2; ${does}; }`;
  const some = runStep(script, gh("printf 'grid-plan\\ngrid-region-canada\\n'"), env);
  assert.equal(some.code, 0, some.err);
  assert.equal(some.output, 'regions=["us-west","us-northeast"]\n');
  assert.match(some.out, /^::warning title=Grid::Pass 1 of 4 left 2 of 3 regions with no file: us-west, us-northeast\./);
  assert.match(some.err, /gh api --paginate repos\/o\/r\/actions\/runs\/7\/artifacts\?per_page=100 /);
  const none = runStep(script, gh("printf 'grid-region-canada\\ngrid-region-us-west\\ngrid-region-us-northeast\\n'"), env);
  assert.deepEqual([none.code, none.output], [0, "regions=[]\n"]);
  const down = runStep(script, gh("return 1"), env);
  assert.notEqual(down.code, 0);
  assert.equal(down.output, "", "no list is not an empty list");
});

test("the release starts the deploy, and only warns when it can't", needsBash, () => {
  assert.match(job("release"), /^    permissions:\n      contents: write\n      actions: write\n    [a-z]/m);
  for (const [id, text] of jobs) if (id !== "release") assert.doesNotMatch(text, /: write$/m, id);
  const script = stepScript("release", "Deploy the site with the new grid");
  const env = { GITHUB_REPOSITORY: "o/r", GITHUB_REF_NAME: "main" };
  const ok = runStep(script, 'gh() { echo "gh $*"; }', env);
  assert.deepEqual([ok.code, ok.out], [0, "gh workflow run deploy.yml --repo o/r --ref main\n"]);
  const failed = runStep(script, "gh() { return 1; }", env);
  assert.equal(failed.code, 0, "the release is out: the run doesn't fail");
  assert.match(failed.out, /^::warning title=Grid::The release is published, but the deploy couldn't be started/);
  assert.ok(job("release").indexOf("gh release create") < job("release").indexOf("gh workflow run deploy.yml"));
});

const jq = spawnSync("jq", ["--version"]).status === 0;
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
