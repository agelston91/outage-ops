// npm run publish, in throwaway repositories: a bare origin, the reviewer's clone and intake's bot's clone.
import assert from "node:assert/strict";
import { appendFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parsePublishArgs, publish, publishMessage } from "../src/publish.ts";
import type { PublishDeps } from "../src/publish.ts";
import { sandbox } from "./git-sandbox.ts";
import type { Sandbox } from "./git-sandbox.ts";

const queueItem = (qid: string, urls: string[]) => `${JSON.stringify({ articles: urls.map((url) => ({ url })), qid }, null, 2)}\n`;
const INCIDENT = "data/incidents/2026/12/20261202-aaaaaa.json";

let template: Sandbox | undefined;
/** origin with a little data on main, a clone for the reviewer and one for intake's bot: made once, copied per test. */
function built(): Sandbox {
  const s = sandbox();
  const seed = s.clone("seed");
  s.write(seed, ".gitattributes", "* text=auto eol=lf\ndata/rejected/*.jsonl merge=union\ndata/reviews/*.jsonl merge=union\n");
  s.write(seed, "README.md", "Outage data\n");
  s.write(seed, "data/queue/q-0000000001.json", queueItem("q-0000000001", ["https://a.example.com/1"]));
  s.write(seed, "data/queue/q-0000000002.json", queueItem("q-0000000002", ["https://b.example.com/2"]));
  s.write(seed, INCIDENT, '{\n  "title": "Squirrel cuts power"\n}\n');
  s.write(seed, "data/rejected/2026-12.jsonl", '{"url":"https://r.example.com/0"}\n');
  s.git(seed, "add", "--all");
  s.git(seed, "commit", "--quiet", "-m", "Seed");
  s.git(seed, "push", "--quiet", "origin", "main");
  s.clone("reviewer");
  s.clone("bot");
  return s;
}

function world() {
  template ??= built();
  const s = template.copy();
  const reviewer = join(s.root, "reviewer");
  const bot = join(s.root, "bot");
  /** intake's bot: a change on its own clone, committed and pushed to main. */
  const intake = (change: () => void, subject = "Intake: run 1") => {
    s.git(bot, "pull", "--quiet", "--rebase", "origin", "main");
    change();
    s.git(bot, "add", "--all");
    s.git(bot, "commit", "--quiet", "-m", subject);
    s.git(bot, "push", "--quiet", "origin", "main");
  };
  const origin = (...args: string[]) => s.git(join(s.root, "origin.git"), ...args);
  return { s, reviewer, bot, intake, origin };
}

/**
 * publish's dependencies on the reviewer's clone: real git, a fake npm (validate and build:data) and a fixed clock.
 * `beforePush` runs before each push, with the push's number from 0.
 */
function using(w: ReturnType<typeof world>, opts: { validate?: number[]; build?: number; beforePush?: (n: number) => void } = {}) {
  const printed: string[] = [];
  const scripts: string[] = [];
  const validate = [...(opts.validate ?? [])];
  let pushes = 0;
  const deps: PublishDeps = {
    cwd: w.reviewer,
    git: (args, env) => {
      if (args[0] === "push") opts.beforePush?.(pushes++);
      return w.s.run(w.reviewer, args, env);
    },
    npm: (script) => {
      scripts.push(script);
      if (script === "build:data") {
        printed.push("2 published incidents in 1 year files", "warning: years/2026.geojson is 2.1 MB, over the 2 MB a year file should stay under (see T5.3)");
        return opts.build ?? 0;
      }
      return validate.shift() ?? 0;
    },
    print: (line) => printed.push(line),
    now: new Date("2026-12-03T12:00:00Z"),
  };
  return { deps, printed, scripts };
}

const decide = (w: ReturnType<typeof world>, qid: string, rejected: string) => {
  rmSync(join(w.reviewer, `data/queue/${qid}.json`));
  appendFileSync(join(w.reviewer, "data/rejected/2026-12.jsonl"), `${rejected}\n`);
};
const onOrigin = (w: ReturnType<typeof world>, path: string) => {
  const r = w.s.run(join(w.s.root, "origin.git"), ["show", `main:${path}`]);
  return r.status === 0 ? r.stdout : undefined;
};

test("publish validates, builds, commits the whole data folder and pushes it; build:data's warning is shown, not fatal", async () => {
  const w = world();
  decide(w, "q-0000000001", '{"url":"https://a.example.com/1","reason":"not_outage"}');
  w.s.write(w.reviewer, "data/incidents/2026/12/20261203-bbbbbb.json", '{\n  "title": "Raccoon trips a transformer"\n}\n');
  w.s.write(w.reviewer, "data/reviews/2026-12.jsonl", '{"decision":"reject","qid":"q-0000000001"}\n');
  // Work outside data/ stays out of the commit, even when it was staged.
  w.s.write(w.reviewer, "README.md", "Outage data, edited\n");
  w.s.git(w.reviewer, "add", "README.md");

  const { deps, printed, scripts } = using(w);
  assert.equal(await publish([], deps), 0, printed.join("\n"));
  assert.deepEqual(scripts, ["validate", "build:data"]);
  assert.ok(printed.some((l) => l.startsWith("warning: years/2026.geojson")));
  assert.match(printed.at(-1) ?? "", /^Published: [0-9a-f]+ is on origin\/main\./);

  assert.equal(w.origin("log", "-1", "--format=%s", "main").trim(), "Publish: 3 December 2026");
  assert.equal(w.origin("log", "-1", "--format=%b", "main").trim(), "incidents: 1 added; queue: 1 removed; rejected: 1 changed; reviews: 1 added.");
  assert.deepEqual(w.origin("show", "--format=", "--name-only", "main").trim().split("\n").sort(), [
    "data/incidents/2026/12/20261203-bbbbbb.json",
    "data/queue/q-0000000001.json",
    "data/rejected/2026-12.jsonl",
    "data/reviews/2026-12.jsonl",
  ]);
  assert.equal(onOrigin(w, "data/queue/q-0000000001.json"), undefined);
  assert.equal(onOrigin(w, "README.md"), "Outage data\n");
  assert.equal(w.s.git(w.reviewer, "status", "--porcelain").trim(), "M  README.md");
});

test("when the bot pushed meanwhile, publish rebases onto it first, the logs keep both sides' lines, and validate runs again", async () => {
  const w = world();
  w.intake(() => {
    w.s.write(w.bot, "data/queue/q-0000000003.json", queueItem("q-0000000003", ["https://c.example.com/3"]));
    appendFileSync(join(w.bot, "data/rejected/2026-12.jsonl"), '{"url":"https://r.example.com/bot"}\n');
  });
  decide(w, "q-0000000002", '{"url":"https://b.example.com/2","reason":"duplicate"}');

  const { deps, printed, scripts } = using(w);
  assert.equal(await publish(["--message", "Review: 3 December 2026"], deps), 0, printed.join("\n"));
  assert.deepEqual(scripts, ["validate", "build:data", "validate"]);
  assert.deepEqual(w.origin("log", "--format=%s", "main").trim().split("\n"), ["Review: 3 December 2026", "Intake: run 1", "Seed"]);
  assert.ok(onOrigin(w, "data/queue/q-0000000003.json"));
  assert.equal(onOrigin(w, "data/queue/q-0000000002.json"), undefined);
  assert.equal(onOrigin(w, "data/rejected/2026-12.jsonl"), '{"url":"https://r.example.com/0"}\n{"url":"https://r.example.com/bot"}\n{"url":"https://b.example.com/2","reason":"duplicate"}\n');
});

test("a queue file the reviewer decided while intake added to it: the decision stands, and intake's new articles are listed", async () => {
  const w = world();
  w.intake(() => w.s.write(w.bot, "data/queue/q-0000000001.json", queueItem("q-0000000001", ["https://a.example.com/1", "https://a.example.com/late"])));
  decide(w, "q-0000000001", '{"url":"https://a.example.com/1","reason":"not_outage"}');

  const { deps, printed } = using(w);
  assert.equal(await publish([], deps), 0, printed.join("\n"));
  assert.equal(onOrigin(w, "data/queue/q-0000000001.json"), undefined);
  assert.match(onOrigin(w, "data/rejected/2026-12.jsonl") ?? "", /"reason":"not_outage"/);
  const warning = printed.findIndex((l) => l.startsWith("warning: intake changed 1 queue item(s) after you decided them"));
  assert.ok(warning >= 0, printed.join("\n"));
  assert.deepEqual(printed.slice(warning + 1, warning + 3), ["  data/queue/q-0000000001.json", "    https://a.example.com/late"]);
  assert.equal(w.s.git(w.reviewer, "status", "--porcelain").trim(), "");
});

test("any other conflict stops the rebase, with nothing pushed and the commit kept", async () => {
  const w = world();
  w.intake(() => w.s.write(w.bot, INCIDENT, '{\n  "title": "Squirrel cuts power to 900"\n}\n'), "Correction");
  w.s.write(w.reviewer, INCIDENT, '{\n  "title": "Squirrel cuts power to 1,200"\n}\n');

  const { deps, printed } = using(w);
  assert.equal(await publish([], deps), 1);
  assert.match(printed.at(-1) ?? "", /^publish: the rebase onto origin\/main stopped \(UU data\/incidents\/2026\/12\/20261202-aaaaaa\.json\), so nothing was pushed; your commit is still on main\./);
  assert.equal(w.origin("log", "-1", "--format=%s", "main").trim(), "Correction");
  // No rebase left half done; the reviewer's commit waits on main for a person to resolve.
  assert.equal(existsSync(join(w.reviewer, ".git", "rebase-merge")), false);
  assert.equal(w.s.git(w.reviewer, "log", "-1", "--format=%s").trim(), "Publish: 3 December 2026");
  assert.match(readFileSync(join(w.reviewer, INCIDENT), "utf8"), /1,200/);
});

test("when validate or build:data fails, nothing is committed", async () => {
  const w = world();
  decide(w, "q-0000000001", '{"url":"https://a.example.com/1","reason":"not_outage"}');
  const failing = using(w, { validate: [1] });
  assert.equal(await publish([], failing.deps), 1);
  assert.deepEqual(failing.scripts, ["validate"]);
  assert.match(failing.printed.at(-1) ?? "", /npm run validate failed, so nothing was committed/);
  const broken = using(w, { build: 1 });
  assert.equal(await publish([], broken.deps), 1);
  assert.match(broken.printed.at(-1) ?? "", /npm run build:data failed, so nothing was committed/);
  assert.equal(w.s.git(w.reviewer, "log", "-1", "--format=%s").trim(), "Seed");
  assert.equal(w.origin("log", "-1", "--format=%s", "main").trim(), "Seed");
});

test("a push the bot beat is fetched, rebased and tried again; with nothing new, publish says so", async () => {
  const w = world();
  decide(w, "q-0000000002", '{"url":"https://b.example.com/2","reason":"duplicate"}');
  const raced = using(w, { beforePush: (n) => n === 0 && w.intake(() => appendFileSync(join(w.bot, "data/rejected/2026-12.jsonl"), '{"url":"https://r.example.com/race"}\n'), "Intake: run 2") });
  assert.equal(await publish([], raced.deps), 0, raced.printed.join("\n"));
  // git's own reason, not the "To <url>" line it prints first.
  assert.ok(raced.printed.some((l) => /^Push 1 of 3 failed \(! \[rejected\].*\); fetching and trying again\.$/.test(l)), raced.printed.join("\n"));
  assert.deepEqual(w.origin("log", "--format=%s", "main").trim().split("\n"), ["Publish: 3 December 2026", "Intake: run 2", "Seed"]);
  assert.match(onOrigin(w, "data/rejected/2026-12.jsonl") ?? "", /race[\s\S]*duplicate|duplicate[\s\S]*race/);

  const again = using(w);
  assert.equal(await publish([], again.deps), 0);
  assert.match(again.printed.at(-1) ?? "", /^Nothing to publish: data\/ is as it is on origin\/main\./);
});

test("publish's arguments and message", () => {
  assert.deepEqual(parsePublishArgs([]), {});
  assert.deepEqual(parsePublishArgs(["--message", " Review: 3 December "]), { message: "Review: 3 December" });
  assert.throws(() => parsePublishArgs(["--message"]), /usage/);
  assert.throws(() => parsePublishArgs(["--force"]), /usage/);
  assert.equal(
    publishMessage("A\tdata/incidents/2026/12/a.json\nA\tdata/incidents/2026/12/b.json\nM\tdata/incidents/2016/01/c.json\nD\tdata/queue/q-1.json", new Date("2026-12-31T23:59:00Z")),
    "Publish: 31 December 2026\n\nincidents: 2 added, 1 changed; queue: 1 removed.",
  );
});

test("an approved item with many articles is a decided queue file, not a rename of it to its incident", async () => {
  // Thirty copies of one wire story: the incident repeats the item's lines, so git's rename detection pairs the two.
  const title = "Storm cuts power to thousands across the county";
  const urls = Array.from({ length: 30 }, (_, i) => `https://wire${i}.example.com/storm-cuts-power-to-thousands-across-the-county-${i}`);
  const path = "data/queue/q-0000000004.json";
  const big = (list: string[]) => `${JSON.stringify({ articles: list.map((url) => ({ title, url })), qid: "q-0000000004" }, null, 2)}\n`;
  const incidentPath = "data/incidents/2026/12/20261203-cccccc.json";
  const incident = `${JSON.stringify({ id: "20261203-cccccc", sources: urls.map((url) => ({ title, url })), status: "published" }, null, 2)}\n`;
  const w = world();
  w.intake(() => w.s.write(w.bot, path, big(urls)), "Intake: run 1");
  w.s.git(w.reviewer, "pull", "--quiet", "--rebase", "origin", "main");
  w.intake(() => w.s.write(w.bot, path, big([...urls, "https://late.example.com/storm"])), "Intake: run 2");
  rmSync(join(w.reviewer, path));
  w.s.write(w.reviewer, incidentPath, incident);
  w.s.git(w.reviewer, "add", "--all", "--", "data");
  assert.match(w.s.git(w.reviewer, "diff", "--cached", "-M", "--name-status"), /^R\d+\tdata\/queue\/q-0000000004\.json\tdata\/incidents\//m, "git takes them for a rename");

  const { deps, printed } = using(w);
  assert.equal(await publish([], deps), 0, printed.join("\n"));
  assert.equal(onOrigin(w, path), undefined);
  assert.equal(onOrigin(w, incidentPath), incident, "the incident as the reviewer wrote it, with nothing of intake's merged in");
  const warning = printed.findIndex((l) => l.startsWith("warning: intake changed 1 queue item(s) after you decided them"));
  assert.ok(warning >= 0, printed.join("\n"));
  assert.deepEqual(printed.slice(warning + 1, warning + 3), [`  ${path}`, "    https://late.example.com/storm"]);
});

test("a rebase already in progress here is named as one, not as a detached HEAD", async () => {
  const w = world();
  w.intake(() => w.s.write(w.bot, INCIDENT, '{\n  "title": "Squirrel cuts power to 900"\n}\n'), "Correction");
  w.s.write(w.reviewer, INCIDENT, '{\n  "title": "Squirrel cuts power to 1,200"\n}\n');
  w.s.git(w.reviewer, "commit", "--quiet", "-am", "My fix");
  w.s.git(w.reviewer, "fetch", "--quiet", "origin");
  assert.notEqual(w.s.run(w.reviewer, ["rebase", "origin/main"]).status, 0, "the rebase stops on the conflict, HEAD detached");
  const { deps, printed } = using(w);
  assert.equal(await publish([], deps), 1);
  assert.match(printed.at(-1) ?? "", /^publish: a rebase is in progress here: finish it \(git rebase --continue\) or abort it \(git rebase --abort\) first\.$/);
  // A merge stopped on the same conflict gets the merge's own commands.
  w.s.git(w.reviewer, "rebase", "--abort");
  assert.notEqual(w.s.run(w.reviewer, ["merge", "--no-edit", "origin/main"]).status, 0, "the merge stops on the conflict");
  const merging = using(w);
  assert.equal(await publish([], merging.deps), 1);
  assert.match(merging.printed.at(-1) ?? "", /^publish: a merge is in progress here: finish it \(git merge --continue\) or abort it \(git merge --abort\) first\.$/);
});

test("work outside data/ that conflicts as the rebase puts it back is reported, with the stash named, after a good push", async () => {
  const w = world();
  w.intake(() => w.s.write(w.bot, "README.md", "Outage data, changed on main\n"), "A merged change");
  decide(w, "q-0000000001", '{"url":"https://a.example.com/1","reason":"not_outage"}');
  w.s.write(w.reviewer, "README.md", "Outage data, my own edit\n");
  const { deps, printed } = using(w);
  assert.equal(await publish([], deps), 1, printed.join("\n"));
  assert.equal(onOrigin(w, "data/queue/q-0000000001.json"), undefined, "the decision is published");
  assert.equal(onOrigin(w, "README.md"), "Outage data, changed on main\n", "and nothing outside data/");
  assert.ok(printed.some((l) => /^warning: README\.md is unmerged: your uncommitted work there conflicted with the branch when a rebase put it back/.test(l)), printed.join("\n"));
  assert.match(printed.at(-1) ?? "", /^publish: published, but README\.md still need you/);
  assert.match(w.s.git(w.reviewer, "stash", "list"), /autostash/);

  // Until the file is resolved, a publish stops before anything, naming it: a rebase couldn't stash it.
  const stuck = using(w);
  assert.equal(await publish([], stuck.deps), 1);
  assert.deepEqual(stuck.scripts, [], "not even validate ran");
  assert.match(stuck.printed.at(-1) ?? "", /^publish: README\.md is unmerged: .*git restore --staged README\.md, then git stash drop\..*git checkout HEAD -- README\.md.* Then run npm run publish again; nothing was committed\.$/);

  // The advice works as written: keep the edit (markers fixed), restore it from the index, drop the stash.
  w.s.write(w.reviewer, "README.md", "Outage data, my own edit\n");
  w.s.git(w.reviewer, "restore", "--staged", "README.md");
  w.s.git(w.reviewer, "stash", "drop");
  assert.equal(w.s.git(w.reviewer, "status", "--porcelain").trim(), "M README.md");
  w.intake(() => appendFileSync(join(w.bot, "data/rejected/2026-12.jsonl"), '{"url":"https://r.example.com/later"}\n'), "Intake: run 2");
  decide(w, "q-0000000002", '{"url":"https://b.example.com/2","reason":"duplicate"}');
  const next = using(w);
  assert.equal(await publish([], next.deps), 0, next.printed.join("\n"));
  assert.equal(onOrigin(w, "data/queue/q-0000000002.json"), undefined);
  assert.equal(w.s.git(w.reviewer, "status", "--porcelain").trim(), "M README.md", "the edit kept, unstaged");
});

test("with a file left unmerged, a push that fails stops the run instead of a rebase that can't stash", async () => {
  const w = world();
  w.intake(() => w.s.write(w.bot, "README.md", "Outage data, changed on main\n"), "A merged change");
  decide(w, "q-0000000001", '{"url":"https://a.example.com/1","reason":"not_outage"}');
  w.s.write(w.reviewer, "README.md", "Outage data, my own edit\n");
  const raced = using(w, { beforePush: (n) => n === 0 && w.intake(() => appendFileSync(join(w.bot, "data/rejected/2026-12.jsonl"), '{"url":"https://r.example.com/race"}\n'), "Intake: run 2") });
  assert.equal(await publish([], raced.deps), 1);
  assert.match(raced.printed.at(-1) ?? "", /^publish: the push failed .*the next try can't rebase while files are unmerged; your commit is still on main\. README\.md is unmerged/);
  assert.ok(!raced.printed.some((l) => /the rebase onto origin\/main stopped/.test(l)), "no conflict with the branch is claimed");
});

// From the review of T4.3 (3 December).

test("publish stops on a branch that tracks another one: a card branch made from origin/main would push its own commits to main", async () => {
  const w = world();
  // As `git worktree add -b <card> <path> origin/main` makes it: the card branch tracks main.
  w.s.git(w.reviewer, "switch", "--quiet", "-c", "card", "--track", "origin/main");
  w.s.write(w.reviewer, "packages/x.ts", "export const x = 1;\n");
  w.s.git(w.reviewer, "add", "packages/x.ts");
  w.s.git(w.reviewer, "commit", "--quiet", "-m", "Card: code not yet reviewed");
  decide(w, "q-0000000001", '{"url":"https://a.example.com/1","reason":"not_outage"}');
  const { deps, printed, scripts } = using(w);
  assert.equal(await publish([], deps), 1);
  assert.equal(printed.at(-1), "publish: card tracks origin/main, so publishing here would push this branch's own commits to main: switch to main (git switch main) and publish from there.");
  assert.deepEqual(scripts, [], "it stops before validate: nothing committed");
  assert.equal(w.origin("log", "-1", "--format=%s", "main").trim(), "Seed");
});

test("publish pushes data only: commits on main that change anything outside data/ stop it before anything is committed", async () => {
  const w = world();
  w.s.write(w.reviewer, "README.md", "Outage data, edited and committed\n");
  w.s.git(w.reviewer, "commit", "--quiet", "-am", "A change on main");
  decide(w, "q-0000000001", '{"url":"https://a.example.com/1","reason":"not_outage"}');
  const { deps, printed, scripts } = using(w);
  assert.equal(await publish([], deps), 1);
  assert.equal(printed.at(-1), "publish: main has commits that change files outside data/ (README.md), which reach origin/main only through a pull request: publish pushes data only. Nothing was committed.");
  assert.deepEqual(scripts, []);
  assert.equal(w.origin("log", "-1", "--format=%s", "main").trim(), "Seed");
  assert.equal(w.s.git(w.reviewer, "log", "-1", "--format=%s").trim(), "A change on main");
});

test("publish never commits a deleted incident file or a change to the archive as released, and unstages data/ again", async () => {
  const w = world();
  rmSync(join(w.reviewer, INCIDENT));
  w.s.write(w.reviewer, "data/raw/cs1/CyberSquirrel-map_data.csv", "saved again by a spreadsheet\n");
  decide(w, "q-0000000001", '{"url":"https://a.example.com/1","reason":"not_outage"}');
  const { deps, printed } = using(w);
  assert.equal(await publish([], deps), 1);
  assert.match(
    printed.at(-1) ?? "",
    /^publish: some changes under data\/ are never published, so nothing was committed \(data\/ is unstaged again\): 1 deleted incident file and 1 change under data\/raw\/cs1\/ \(D data\/incidents\/2026\/12\/20261202-aaaaaa\.json, A data\/raw\/cs1\/CyberSquirrel-map_data\.csv\)\. Incident files are never deleted/,
  );
  assert.equal(w.s.git(w.reviewer, "diff", "--cached", "--name-only").trim(), "", "nothing left staged");
  assert.equal(w.s.git(w.reviewer, "log", "-1", "--format=%s").trim(), "Seed");
  assert.equal(w.origin("log", "-1", "--format=%s", "main").trim(), "Seed");

  // A file that moved folders (its date corrected) is no deletion: the same id is added.
  const m = world();
  m.s.write(m.reviewer, "data/incidents/2026/11/20261202-aaaaaa.json", readFileSync(join(m.reviewer, INCIDENT), "utf8"));
  rmSync(join(m.reviewer, INCIDENT));
  const moved = using(m);
  assert.equal(await publish([], moved.deps), 0, moved.printed.join("\n"));
  assert.ok(onOrigin(m, "data/incidents/2026/11/20261202-aaaaaa.json"));
});

test("when the rebase stops on decided queue files and something else, the advice says which to git rm and which to fix", async () => {
  const w = world();
  w.intake(() => {
    w.s.write(w.bot, "data/queue/q-0000000001.json", queueItem("q-0000000001", ["https://a.example.com/1", "https://a.example.com/late"]));
    w.s.write(w.bot, INCIDENT, '{\n  "title": "Squirrel cuts power to 900"\n}\n');
  });
  decide(w, "q-0000000001", '{"url":"https://a.example.com/1","reason":"not_outage"}');
  w.s.write(w.reviewer, INCIDENT, '{\n  "title": "Squirrel cuts power to 1,200"\n}\n');
  const { deps, printed } = using(w);
  assert.equal(await publish([], deps), 1);
  assert.match(
    printed.at(-1) ?? "",
    /Resolve it by hand: git pull --rebase --autostash -X no-renames, then git rm data\/queue\/q-0000000001\.json when the rebase stops on it \(your decisions stand\), fix data\/incidents\/2026\/12\/20261202-aaaaaa\.json and git add it, git rebase --continue, then npm run publish again\.$/,
  );
});

test("an incident moved while the bot changed it: the advice says to git rm its old path, and a stale copy committed beside the moved one can go", async () => {
  const w = world();
  const moved = "data/incidents/2026/11/20261202-aaaaaa.json";
  // The bot writes an archive result into the incident while the reviewer's date correction moves it a month back.
  w.intake(() => w.s.write(w.bot, INCIDENT, '{\n  "archive": "saved",\n  "title": "Squirrel cuts power"\n}\n'), "Archive: run 1");
  w.s.write(w.reviewer, moved, readFileSync(join(w.reviewer, INCIDENT), "utf8"));
  rmSync(join(w.reviewer, INCIDENT));
  const first = using(w);
  assert.equal(await publish([], first.deps), 1);
  const advice = first.printed.at(-1) ?? "";
  assert.ok(advice.includes(`(UD ${INCIDENT})`), advice);
  assert.ok(advice.includes(`git rm ${INCIDENT} (it moved to ${moved}, and the move stands; git log -p origin/main -- ${INCIDENT} shows what main changed in it:`), advice);
  assert.ok(!advice.includes(`fix ${INCIDENT}`), "it isn't a file to fix and git add");

  // Followed the old advice instead (git add kept main's copy): both paths are committed, and taking the stale one
  // out is a move the deletion check lets through, as the copy at the new path is in the index.
  assert.notEqual(w.s.run(w.reviewer, ["pull", "--rebase", "--autostash", "-X", "no-renames"]).status, 0);
  w.s.git(w.reviewer, "add", INCIDENT);
  w.s.run(w.reviewer, ["rebase", "--continue"], { GIT_EDITOR: "true" });
  assert.ok(existsSync(join(w.reviewer, INCIDENT)) && existsSync(join(w.reviewer, moved)), "both copies");
  rmSync(join(w.reviewer, INCIDENT));
  const second = using(w);
  assert.equal(await publish([], second.deps), 0, second.printed.join("\n"));
  assert.equal(onOrigin(w, INCIDENT), undefined);
  assert.ok(onOrigin(w, moved));
});

test("a push refused every time says so once, without promising another try", async () => {
  const w = world();
  decide(w, "q-0000000002", '{"url":"https://b.example.com/2","reason":"duplicate"}');
  const raced = using(w, { beforePush: (n) => w.intake(() => appendFileSync(join(w.bot, "data/rejected/2026-12.jsonl"), `{"url":"https://r.example.com/race-${n}"}\n`), `Intake: race ${n}`) });
  assert.equal(await publish([], raced.deps), 1);
  const fails = raced.printed.filter((l) => l.startsWith("Push "));
  assert.equal(fails.length, 3, raced.printed.join("\n"));
  assert.match(fails[2] ?? "", /^Push 3 of 3 failed \(! \[rejected\] HEAD -> main \(fetch first\); error: failed to push some refs to .*\)\.$/);
  assert.doesNotMatch(fails[2] ?? "", /trying again/, "the last one promises nothing");
  assert.equal(raced.printed.at(-1), "publish: the push failed 3 times; your commit is still on main. Run npm run publish again.");
});

test("a long list of refused changes is cut to five, with the count of each kind, so the first words stay on screen", async () => {
  const w = world();
  // As an interrupted npm run migrate:cs1 leaves them: incident files gone, committed earlier or not.
  for (let n = 1; n <= 6; n++) w.s.write(w.reviewer, `data/incidents/2026/12/2026120${n}-bbbbb${n}.json`, '{\n  "title": "x"\n}\n');
  w.s.git(w.reviewer, "add", "data");
  w.s.git(w.reviewer, "commit", "--quiet", "-m", "Six incidents");
  rmSync(join(w.reviewer, "data/incidents"), { recursive: true, force: true });
  w.s.write(w.reviewer, "data/raw/cs1/CyberSquirrel-map_data.csv", "saved again by a spreadsheet\n");
  const { deps, printed } = using(w);
  assert.equal(await publish([], deps), 1);
  const line = printed.at(-1) ?? "";
  assert.match(line, /^publish: some changes under data\/ are never published, so nothing was committed \(data\/ is unstaged again\): 7 deleted incident files and 1 change under data\/raw\/cs1\/ \(/);
  assert.match(line, /, and 3 more\)\./);
  assert.ok(line.length < 1200, `${line.length} characters`);
});

test("with two unpushed commits, the advice names a queue file the earlier one decided as well", async () => {
  const w = world();
  // An earlier publish's commit that never got pushed (its fetch failed), then the day's next one.
  decide(w, "q-0000000001", '{"url":"https://a.example.com/1","reason":"not_outage"}');
  w.s.git(w.reviewer, "add", "--all", "data");
  w.s.git(w.reviewer, "commit", "--quiet", "-m", "Publish: earlier");
  // Meanwhile intake added to that card, and changed the incident this publish changes too.
  w.intake(() => {
    w.s.write(w.bot, "data/queue/q-0000000001.json", queueItem("q-0000000001", ["https://a.example.com/1", "https://a.example.com/late"]));
    w.s.write(w.bot, INCIDENT, '{\n  "title": "Squirrel cuts power to 900"\n}\n');
  });
  w.s.write(w.reviewer, INCIDENT, '{\n  "title": "Squirrel cuts power to 1,200"\n}\n');
  const { deps, printed } = using(w);
  assert.equal(await publish([], deps), 1);
  const advice = printed.at(-1) ?? "";
  assert.ok(advice.includes("git rm data/queue/q-0000000001.json when the rebase stops on it (your decisions stand)"), advice);
  assert.ok(advice.includes(`fix ${INCIDENT} and git add it`), advice);
});

test("with two unpushed commits, the advice also names a queue file the later one decided, when the rebase stops in the earlier", async () => {
  const w = world();
  // An earlier publish's commit that never got pushed changed the incident; this publish decides a card.
  w.s.write(w.reviewer, INCIDENT, '{\n  "title": "Squirrel cuts power to 1,200"\n}\n');
  w.s.git(w.reviewer, "add", "--all", "data");
  w.s.git(w.reviewer, "commit", "--quiet", "-m", "Publish: earlier");
  // Meanwhile intake added to that card, and the incident changed on main too.
  w.intake(() => {
    w.s.write(w.bot, "data/queue/q-0000000001.json", queueItem("q-0000000001", ["https://a.example.com/1", "https://a.example.com/late"]));
    w.s.write(w.bot, INCIDENT, '{\n  "title": "Squirrel cuts power to 900"\n}\n');
  });
  decide(w, "q-0000000001", '{"url":"https://a.example.com/1","reason":"not_outage"}');
  const { deps, printed } = using(w);
  assert.equal(await publish([], deps), 1);
  const advice = printed.at(-1) ?? "";
  assert.ok(advice.includes(`fix ${INCIDENT} and git add it`), advice);
  assert.ok(advice.includes("git rm data/queue/q-0000000001.json when the rebase stops on it (your decisions stand)"), advice);
});

test("a decided queue file left unmerged by a pull's autostash is named with git rm, which keeps the decision", async () => {
  const w = world();
  decide(w, "q-0000000001", '{"url":"https://a.example.com/1","reason":"not_outage"}');
  w.intake(() => w.s.write(w.bot, "data/queue/q-0000000001.json", queueItem("q-0000000001", ["https://a.example.com/1", "https://a.example.com/late"])));
  // A pull with --autostash fast-forwards, then can't put the deletion back over intake's change.
  w.s.run(w.reviewer, ["pull", "--rebase", "--autostash", "-X", "no-renames"]);
  assert.match(w.s.git(w.reviewer, "status", "--porcelain"), /^(UD|DU) data\/queue\/q-0000000001\.json$/m);
  const { deps, printed } = using(w);
  assert.equal(await publish([], deps), 1);
  assert.match(printed.at(-1) ?? "", /git rm data\/queue\/q-0000000001\.json \(your decision stands\)/);
});
