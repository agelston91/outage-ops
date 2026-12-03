// Throwaway git repositories for tests: a bare "origin" and clones of it in a temp folder, with no global or system
// git config, so a test never sees the person's own settings, hooks or signing, and never touches a real remote.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { GitResult } from "../src/publish.ts";

export type Sandbox = {
  root: string;
  /** git in `cwd`; a failure throws, with git's message. */
  git: (cwd: string, ...args: string[]) => string;
  /** git in `cwd`, whatever its outcome. */
  run: (cwd: string, args: string[], env?: Record<string, string>) => GitResult;
  /** A clone of origin.git named `name`, its user set; its origin is "../origin.git", so a copy of the folder works. */
  clone: (name: string) => string;
  write: (dir: string, path: string, text: string) => void;
  /** A new sandbox holding a copy of this one's repositories: cheaper than building them again. */
  copy: () => Sandbox;
};

export function sandbox(from?: string): Sandbox {
  const root = mkdtempSync(join(tmpdir(), "oo-git-"));
  if (from) cpSync(from, root, { recursive: true });
  const config = join(root, "gitconfig");
  writeFileSync(config, "[core]\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n");
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  const env = { ...base, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
  const run = (cwd: string, args: string[], extra?: Record<string, string>): GitResult => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", env: extra ? { ...env, ...extra } : env });
    return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? r.error?.message ?? "" };
  };
  const git = (cwd: string, ...args: string[]) => {
    const r = run(cwd, args);
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr || r.stdout}`);
    return r.stdout;
  };
  if (!from) git(root, "init", "--quiet", "--bare", "-b", "main", "origin.git");
  const clone = (name: string) => {
    git(root, "-c", "core.autocrlf=false", "clone", "--quiet", "origin.git", name);
    const dir = join(root, name);
    git(dir, "config", "remote.origin.url", "../origin.git");
    git(dir, "config", "user.name", `Test ${name}`);
    git(dir, "config", "user.email", `${name}@example.com`);
    return dir;
  };
  const write = (dir: string, path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  return { root, git, run, clone, write, copy: () => sandbox(root) };
}
