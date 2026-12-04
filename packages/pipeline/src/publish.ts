// npm run publish [-- --message "<subject>"]
// Publishes what the review desk decided (docs/runbook.md, "Review desk"): npm run validate first, then npm run
// build:data (its output and warnings shown; only an error stops), then the whole data/ folder committed and pushed to
// the branch's upstream. Intake's bot pushes every six hours, so the commit is rebased onto a fresh fetch before the
// push, and again if the bot got in between. A rebase that stops only on queue files the reviewer decided, and so
// deleted, while intake added articles to them keeps the decisions, as intake.yml's commit job does, and lists the
// articles intake had added; any other conflict stops, with nothing pushed. The rebase runs without rename detection,
// as intake.yml's does: an incident approved from an item with many articles repeats most of its lines, and taken for
// a rename of the queue file, intake's new articles would be merged into the published incident. It publishes data
// only, from the branch its upstream is named for: it stops on a branch that tracks another (a card branch made from
// origin/main tracks main), on commits that change anything outside data/, and before committing a deleted incident
// file or any change to data/raw/cs1/, the archive as released.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "./main.ts";

export type GitResult = { status: number; stdout: string; stderr: string };

export type PublishDeps = {
  /** The checkout to publish. */
  cwd: string;
  /** git, run in cwd, with extra environment variables when given. */
  git: (args: string[], env?: Record<string, string>) => GitResult;
  /** Runs one of the root package.json's scripts, its output shown as it goes, and gives its exit status. */
  npm: (script: string) => number;
  print: (line: string) => void;
  now?: Date;
};

/** A queue file as the desk deletes it when a reviewer decides it. */
const QUEUE_FILE = /^data\/queue\/q-[0-9a-f]{10}\.json$/;
const UNMERGED = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);
const PUSH_TRIES = 3;

class Stop extends Error {}

export function parsePublishArgs(argv: string[]): { message?: string } {
  if (argv.length === 0) return {};
  const [flag, message, ...rest] = argv;
  if (flag !== "--message" || !message?.trim() || message.startsWith("--") || rest.length > 0) {
    throw new Error('usage: npm run publish [-- --message "<the commit\'s subject>"]');
  }
  return { message: message.trim() };
}

/** "Publish: 3 December 2026", then a line of what changed in each folder of data/. */
export function publishMessage(nameStatus: string, now: Date): string {
  const counts = new Map<string, { A: number; M: number; D: number }>();
  for (const line of nameStatus.split("\n")) {
    const [status, path] = line.split("\t");
    if (!status || !path) continue;
    const folder = path.split("/")[1] ?? path;
    const c = counts.get(folder) ?? { A: 0, M: 0, D: 0 };
    const key = status[0] === "A" ? "A" : status[0] === "D" ? "D" : "M";
    c[key]++;
    counts.set(folder, c);
  }
  const words = [...counts].map(([folder, c]) => {
    const parts = [c.A ? `${c.A} added` : "", c.M ? `${c.M} changed` : "", c.D ? `${c.D} removed` : ""].filter(Boolean);
    return `${folder}: ${parts.join(", ")}`;
  });
  const day = now.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  return `Publish: ${day}\n\n${words.join("; ")}.`;
}

const firstLine = (text: string) => text.trim().split("\n")[0] ?? "";
/**
 * git's reason, from its stderr: its own error lines (" ! [rejected]…", "error:", "fatal:") and the tab-indented
 * names it lists under them, not the "To <url>" line a refused push prints first; the first line when it has none.
 */
const gitError = (text: string) => {
  const lines = text.split("\n").filter((l) => /^( ! |error:|fatal:|\t)/.test(l));
  return (lines.length > 0 ? lines.map((l) => l.trim().replace(/\s+/g, " ")).join("; ") : firstLine(text)).slice(0, 600);
};

/**
 * What to do about files left unmerged outside a rebase, in commands that work on an unmerged path (git checkout --
 * refuses one, and a fixed file stays unmerged until it is restored or added). git keeps a clean copy of the work it
 * couldn't put back in its stash. A queue file the reviewer decided (deleted) while intake changed it is git rm'd:
 * either of the other two ways would keep intake's copy, and the card would be back on the desk.
 */
export function unresolved(files: { code: string; path: string }[]): string {
  const decided = files.filter((f) => QUEUE_FILE.test(f.path) && (f.code === "UD" || f.code === "DU")).map((f) => f.path);
  const others = files.filter((f) => !decided.includes(f.path)).map((f) => f.path);
  const parts: string[] = [];
  if (decided.length > 0) {
    parts.push(
      `${decided.join(", ")} ${decided.length === 1 ? "is a card" : "are cards"} you decided that intake changed meanwhile: git rm ${decided.join(" ")} (your decision stands)` +
        (others.length === 0 ? ", then git stash drop (the stash keeps a copy of your uncommitted work, which is in place now)." : "."),
    );
  }
  if (others.length > 0) {
    const list = others.join(" ");
    parts.push(
      `${others.join(", ")} ${others.length === 1 ? "is" : "are"} unmerged: your uncommitted work there conflicted with the branch when a rebase put it back, and git keeps a clean copy in its stash (git stash list). ` +
        `To keep your version: fix the conflict markers, then git restore --staged ${list}, then git stash drop. To set it aside for now: git checkout HEAD -- ${list}, and keep the stash (git stash pop brings it back).`,
    );
  }
  return parts.join(" ");
}

/**
 * The CLI. Returns the exit code: 0 once the commit is on the upstream branch (or nothing needed publishing), 1 when a
 * check failed, a conflict needs a person, or the push kept failing. Nothing is pushed unless every step passed.
 */
export async function publish(argv: string[], deps: PublishDeps): Promise<number> {
  const { message } = parsePublishArgs(argv);
  const { git, print } = deps;
  const must = (args: string[], env?: Record<string, string>) => {
    const r = git(args, env);
    if (r.status !== 0) throw new Stop(`git ${args[0]} failed: ${gitError(r.stderr) || firstLine(r.stdout)}`);
    return r.stdout;
  };
  /** Whether git's state file `name` (rebase-merge, MERGE_HEAD…) exists in this checkout. */
  const gitState = (name: string) => {
    const path = must(["rev-parse", "--git-path", name]).trim();
    return path !== "" && existsSync(resolve(deps.cwd, path));
  };
  /** The operation git has in progress here, with its own commands to finish or abort it; undefined when none. */
  const inProgress = (): { what: string; command: string } | undefined => {
    if (gitState("rebase-apply/applying")) return { what: "a git am", command: "git am" };
    if (gitState("rebase-merge") || gitState("rebase-apply")) return { what: "a rebase", command: "git rebase" };
    if (gitState("MERGE_HEAD")) return { what: "a merge", command: "git merge" };
    if (gitState("CHERRY_PICK_HEAD")) return { what: "a cherry-pick", command: "git cherry-pick" };
    if (gitState("REVERT_HEAD")) return { what: "a revert", command: "git revert" };
    return undefined;
  };
  const rebasing = () => gitState("rebase-merge") || gitState("rebase-apply");
  const unmerged = () =>
    must(["status", "--porcelain=v1", "--untracked-files=no", "-z"])
      .split("\0")
      .filter((entry) => UNMERGED.has(entry.slice(0, 2)))
      .map((entry) => ({ code: entry.slice(0, 2), path: entry.slice(3) }));
  const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  /** The incident files in the index, by name: an incident's file name is its id, so one id is one file. */
  const incidentNames = () =>
    must(["ls-files", "--", "data/incidents"])
      .split("\n")
      .filter(Boolean)
      .map((p) => ({ path: p, name: fileName(p) }));
  const articleUrls = (rev: string, path: string): string[] => {
    const r = git(["show", `${rev}:${path}`]);
    if (r.status !== 0) return [];
    try {
      const item = JSON.parse(r.stdout) as { articles?: { url?: unknown }[] };
      return (item.articles ?? []).flatMap((a) => (typeof a.url === "string" ? [a.url.replace(/[\u0000-\u001f\u007f-\u009f]/g, "")] : []));
    } catch {
      return [];
    }
  };

  try {
    // First: a rebase in progress detaches HEAD, so the branch check below would give the wrong advice.
    const busy = inProgress();
    if (busy) throw new Stop(`${busy.what} is in progress here: finish it (${busy.command} --continue) or abort it (${busy.command} --abort) first.`);
    // A file left unmerged (by an earlier publish's autostash, say) would stop the rebase from stashing it.
    const left = unmerged();
    if (left.length > 0) throw new Stop(`${unresolved(left)} Then run npm run publish again; nothing was committed.`);
    const head = git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if (head.status !== 0) throw new Stop("HEAD isn't on a branch: check out main first.");
    const branch = head.stdout.trim();
    const remote = git(["config", `branch.${branch}.remote`]).stdout.trim();
    const merge = git(["config", `branch.${branch}.merge`]).stdout.trim();
    if (!remote || remote === "." || !merge.startsWith("refs/heads/")) throw new Stop(`${branch} has no upstream branch to publish to (git branch --set-upstream-to origin/${branch}).`);
    const target = merge.slice("refs/heads/".length);
    const upstream = `refs/remotes/${remote}/${target}`;
    // The push below names its target, so git's own same-name check never runs: a card branch made with git worktree
    // add -b <card> <path> origin/main tracks main, and publishing there would put the card's commits on main unreviewed.
    if (target !== branch) throw new Stop(`${branch} tracks ${remote}/${target}, so publishing here would push this branch's own commits to ${target}: switch to ${target} (git switch ${target}) and publish from there.`);
    /** Commits here that change anything outside data/: code reaches the upstream branch through a pull request only. */
    const refuseCode = (then: string) => {
      const files = must(["diff", "--name-only", `${upstream}...HEAD`, "--", ".", ":(exclude)data"]).split("\n").filter(Boolean);
      if (files.length === 0) return;
      const list = `${files.slice(0, 5).join(", ")}${files.length > 5 ? `, and ${files.length - 5} more` : ""}`;
      throw new Stop(`${branch} has commits that change files outside data/ (${list}), which reach ${remote}/${target} only through a pull request: publish pushes data only. ${then}`);
    };
    // Before anything is committed, against what was last fetched (the loop checks again after each fetch).
    if (git(["rev-parse", "--verify", "--quiet", upstream]).status === 0) refuseCode("Nothing was committed.");

    print("npm run validate");
    if (deps.npm("validate") !== 0) throw new Stop("npm run validate failed, so nothing was committed. Fix what it names, then run npm run publish again.");
    print("npm run build:data");
    if (deps.npm("build:data") !== 0) throw new Stop("npm run build:data failed, so nothing was committed.");

    must(["add", "--all", "--", "data"]);
    const staged = must(["diff", "--cached", "--no-renames", "--name-status", "--", "data"]).trim();
    // Never published: a deleted incident file (incidents are merged or retracted, never deleted; a migration that
    // stopped partway leaves files missing), unless the same file is still there in another folder (its date
    // corrected, in this commit or an earlier one), and any change to the archive as released (data/raw/cs1/: a
    // spreadsheet saving it again, say).
    const rows = staged ? staged.split("\n").map((line) => line.split("\t") as [string, string]) : [];
    const kept = new Set(incidentNames().map((f) => f.name));
    const never = rows.filter(([s, p]) => (s.startsWith("D") && p.startsWith("data/incidents/") && !kept.has(fileName(p))) || p.startsWith("data/raw/cs1/"));
    if (never.length > 0) {
      must(["restore", "--staged", "--", "data"]);
      // An interrupted migration deletes thousands: the counts first, then five of them, so the first words stay on screen.
      const gone = never.filter(([, p]) => p.startsWith("data/incidents/")).length;
      const raw = never.length - gone;
      const kinds = [gone ? `${gone} deleted incident file${gone === 1 ? "" : "s"}` : "", raw ? `${raw} change${raw === 1 ? "" : "s"} under data/raw/cs1/` : ""].filter(Boolean).join(" and ");
      const some = `${never.slice(0, 5).map(([s, p]) => `${s} ${p}`).join(", ")}${never.length > 5 ? `, and ${never.length - 5} more` : ""}`;
      throw new Stop(
        `some changes under data/ are never published, so nothing was committed (data/ is unstaged again): ${kinds} (${some}). ` +
          "Incident files are never deleted: merge or retract them, and if npm run migrate:cs1 stopped partway, run it again. " +
          "data/raw/cs1/ is the archive as released: git checkout -- data/raw/cs1 puts back a changed file, and a file added there is removed by hand.",
      );
    }
    if (staged) {
      // Only data/: anything else here stays out of this commit (a rebase's autostash may give staged work back unstaged).
      must(["commit", "--quiet", "-m", message ?? publishMessage(staged, deps.now ?? new Date()), "--", "data"]);
      print(`Committed ${staged.split("\n").length} file(s) under data/.`);
    }

    /** Files the autostash couldn't put back cleanly: the publish still pushes, then says so and returns 1. */
    let leftInStash: { code: string; path: string }[] = [];
    for (let attempt = 1; attempt <= PUSH_TRIES; attempt++) {
      const fetched = git(["fetch", "--quiet", remote]);
      if (fetched.status !== 0) {
        throw new Stop(`git fetch ${remote} failed (${gitError(fetched.stderr)}), so nothing was pushed; anything committed is still on ${branch}, and npm run publish pushes it once ${remote} answers.`);
      }
      refuseCode(`Nothing was pushed; your commits are still on ${branch}.`);
      if (Number(must(["rev-list", "--count", `${upstream}..HEAD`]).trim()) === 0) {
        print(`Nothing to publish: data/ is as it is on ${remote}/${target}.`);
        return 0;
      }
      if (Number(must(["rev-list", "--count", `HEAD..${upstream}`]).trim()) > 0) {
        const base = must(["merge-base", "HEAD", upstream]).trim();
        const decided: string[] = [];
        let step = git(["rebase", "--quiet", "--autostash", "-X", "no-renames", upstream]);
        while (step.status !== 0) {
          // A rebase that never started (it couldn't stash, say) is no conflict with the branch, and has nothing to abort.
          if (!rebasing()) throw new Stop(`the rebase onto ${remote}/${target} couldn't start (${gitError(step.stderr)}), so nothing was pushed; your commit is still on ${branch}.`);
          const conflicts = unmerged();
          // During a rebase "us" is the fetched branch: UD is a file intake changed there and this commit deletes.
          const isDecided = (c: { code: string; path: string }) => c.code === "UD" && QUEUE_FILE.test(c.path);
          if (conflicts.length === 0 || !conflicts.every(isDecided)) {
            // An incident this commit moved (deleted here, its file still in the index at another path) that main
            // changed meanwhile: its old path is git rm'd too, as git add would keep a second copy of the incident.
            const indexed = incidentNames();
            const movedTo = (c: { code: string; path: string }) =>
              c.code === "UD" && c.path.startsWith("data/incidents/") ? indexed.find((f) => f.path !== c.path && f.name === fileName(c.path))?.path : undefined;
            git(["rebase", "--abort"]);
            const where = conflicts.length ? conflicts.map((c) => `${c.code} ${c.path}`).join(", ") : gitError(step.stderr);
            // A decided queue file is git rm'd (git add would keep intake's copy, and the card back on the desk): this
            // stop's, those an earlier commit of this branch decided, which this rebase got past already, and those a
            // later one decided, which it never reached. That is every queue file these commits delete that intake
            // changed meanwhile, as the rebase by hand stops on each. Without rename detection, as in the rebase: a big
            // decided item's incident would look like a rename of its queue file.
            const queuePaths = (args: string[]) => must(["diff", "--name-only", "--no-renames", ...args, "--", "data/queue"]).split("\n").filter(Boolean);
            const changedThere = new Set(queuePaths([base, upstream]));
            const later = queuePaths(["--diff-filter=D", base, "HEAD"]).filter((p) => QUEUE_FILE.test(p) && changedThere.has(p));
            const decidedHere = [...new Set([...decided, ...conflicts.filter(isDecided).map((c) => c.path), ...later])];
            const moved = conflicts.flatMap((c) => {
              const to = movedTo(c);
              return to ? [{ from: c.path, to }] : [];
            });
            const others = conflicts.filter((c) => !isDecided(c) && !movedTo(c)).map((c) => c.path);
            const removals = [
              ...(decidedHere.length ? [`git rm ${decidedHere.length === 1 ? decidedHere[0] : `each of ${decidedHere.join(" ")}`} when the rebase stops on it (your decisions stand)`] : []),
              ...moved.map((m) => `git rm ${m.from} (it moved to ${m.to}, and the move stands; git log -p ${remote}/${target} -- ${m.from} shows what main changed in it: an archive result comes back with the next archive run, anything else make in ${m.to} too)`),
            ];
            const steps =
              conflicts.length === 0
                ? "git pull --rebase --autostash -X no-renames, then npm run publish again"
                : `git pull --rebase --autostash -X no-renames, then ${[...removals, ...(others.length ? [`fix ${others.join(" ")} and git add ${others.length === 1 ? "it" : "them"}`] : [])].join(", ")}, git rebase --continue, then npm run publish again`;
            throw new Stop(`the rebase onto ${remote}/${target} stopped (${where}), so nothing was pushed; your commit is still on ${branch}. Resolve it by hand: ${steps}.`);
          }
          for (const c of conflicts) {
            must(["rm", "--quiet", "--", c.path]);
            decided.push(c.path);
          }
          step = git(["rebase", "--continue"], { GIT_EDITOR: "true" });
        }
        // The rebase went through, so anything unmerged now is the autostash: work outside data/ that conflicted with
        // the fetched branch when the rebase put it back. git keeps a clean copy in the stash; the commit is fine.
        const stashed = unmerged();
        if (stashed.length > 0) {
          leftInStash = stashed;
          print(`warning: ${unresolved(stashed)}`);
        }
        if (decided.length > 0) {
          print(`warning: intake changed ${decided.length} queue item(s) after you decided them, adding an article or only filling in its English. Your decisions stand. Under each are the articles intake added, now in no incident, queue file or rejected log (a later intake run that meets one queues it anew); an item with none listed only had its English filled in, and nothing is lost:`);
          for (const path of decided) {
            const before = new Set(articleUrls(base, path));
            print(`  ${path}`);
            for (const url of articleUrls(upstream, path).filter((u) => !before.has(u))) print(`    ${url}`);
          }
        }
        print(`npm run validate (after the rebase onto ${remote}/${target})`);
        if (deps.npm("validate") !== 0) throw new Stop(`after the rebase onto ${remote}/${target}, npm run validate fails, so nothing was pushed; your commit is rebased and still on ${branch}.`);
      }
      const push = git(["push", "--quiet", remote, `HEAD:refs/heads/${target}`]);
      if (push.status === 0) {
        const sha = must(["rev-parse", "--short", "HEAD"]).trim();
        print(`Published: ${sha} is on ${remote}/${target}.${target === "main" ? " The deploy puts it on the site in a few minutes." : ` (The site deploys from main, not ${target}.)`}`);
        if (leftInStash.length > 0) {
          print(`publish: published, but ${leftInStash.map((f) => f.path).join(", ")} still need you (see the warning above).`);
          return 1;
        }
        return 0;
      }
      if (leftInStash.length > 0) {
        // The next rebase couldn't stash those files: stop here rather than report it as a conflict with the branch.
        throw new Stop(`the push failed (${gitError(push.stderr)}), and the next try can't rebase while files are unmerged; your commit is still on ${branch}. ${unresolved(leftInStash)} Then run npm run publish again.`);
      }
      print(`Push ${attempt} of ${PUSH_TRIES} failed (${gitError(push.stderr)})${attempt < PUSH_TRIES ? "; fetching and trying again" : ""}.`);
    }
    throw new Stop(`the push failed ${PUSH_TRIES} times; your commit is still on ${branch}. Run npm run publish again.`);
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    print(`publish: ${error.message}`);
    return 1;
  }
}

/** git and npm in this checkout, as the person running it: their own git config, hooks and signing apply. */
export function realDeps(cwd: string): PublishDeps {
  return {
    cwd,
    git: (args, env) => {
      const r = spawnSync("git", args, { cwd, encoding: "utf8", env: env ? { ...process.env, ...env } : process.env, maxBuffer: 64 * 1024 * 1024 });
      return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? r.error?.message ?? "" };
    },
    npm: (script) => {
      // Under npm run, npm_execpath is npm's own script: run it with this Node, which works on every platform.
      const cli = process.env.npm_execpath;
      const r = cli
        ? spawnSync(process.execPath, [cli, "run", "--silent", script], { cwd, stdio: "inherit" })
        : spawnSync("npm", ["run", "--silent", script], { cwd, stdio: "inherit", shell: process.platform === "win32" });
      return r.status ?? 1;
    },
    print: (line) => console.log(line),
  };
}

if (isMainModule(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  publish(process.argv.slice(2), realDeps(root))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error((error as Error).message);
      process.exit(1);
    });
}
