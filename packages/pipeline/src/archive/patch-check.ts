// node packages/pipeline/src/archive/patch-check.ts <from>
// The archive workflow's commit job runs this before it pushes (.github/workflows/archive.yml). The archive job that
// made the commit ran third-party code and read answers from the web, so its commit is checked here: every change from
// <from> to HEAD must be an archive result. That job installs nothing, so this file imports Node's own modules and
// files that do the same (./overrides.ts, ../cs1/parse.ts, ../json.ts, ../main.ts) only; and it runs only after the
// job's own git check has shown that the commit touches nothing but data/, so the code that runs is the branch's own.
import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";
import { stableJson } from "../json.ts";
import { isMainModule } from "../main.ts";
import { archiveOf, formatArchiveCsv, isDue, isTime, parseArchiveCsv, snapshotTimestamp, storySince } from "./overrides.ts";
import type { Archive, ArchiveLine } from "./overrides.ts";

/** How far ahead of the check's own clock a run's `checked` may be: the two jobs' clocks, a few minutes apart at most. */
const CLOCK_SLACK_MS = 10 * 60_000;

export const ARCHIVE_CSV = "data/overrides/archive.csv";
/** An incident file where incidentPath puts it: data/incidents/YYYY/MM/<id>.json. */
const INCIDENT_FILE = /^data\/incidents\/\d{4}\/\d{2}\/(cs1-\d{4}|\d{8}-[0-9a-f]{6})\.json$/;

type Git = (args: string[]) => string;
const realGit: Git = (args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const sourcesOf = (i: Json): Json[] => (Array.isArray(i.sources) ? i.sources.filter(isObject) : []);
const withoutArchives = (i: Json) => ({ ...i, sources: Array.isArray(i.sources) ? i.sources.map((s) => (isObject(s) ? Object.fromEntries(Object.entries(s).filter(([k]) => k !== "archive")) : s)) : i.sources });

/**
 * Why a source's new archive field isn't one a run writes, or undefined when it is. A run never tries a #! link, writes
 * only a source that is due (isDue, given storySince(incident): never a Y, a new story's N an hour after its check,
 * any other result a month after), and stamps `checked` with its own clock.
 */
function notOurs(source: Json, before: unknown, now: number, added: string | undefined): string | undefined {
  if (typeof source.url === "string" && source.url.includes("#!")) return "a run never tries a #! link: its copy would be of the site's front page";
  const a = source.archive;
  if (!isObject(a)) return "its archive field was removed or isn't an object";
  if (Object.keys(a).some((k) => !["status", "checked", "url"].includes(k))) return "its archive has a field a run doesn't write";
  if (a.status !== "Y" && a.status !== "B" && a.status !== "N") return "its archive status isn't Y, B or N";
  if (typeof a.checked !== "string" || !isTime(a.checked)) return "its archive's checked isn't a real UTC time to the second";
  const at = Date.parse(a.checked);
  if (at > now + CLOCK_SLACK_MS) return "its archive's checked is later than now";
  const old = isObject(before) ? (before as Archive) : undefined;
  if (old?.status === "Y") return "it replaces a saved copy (Y), which a run never tries again";
  if (!isDue(old, at, added)) return "it changes a result before a run tries it again (a new story's N an hour after its check, any other a month after)";
  if (a.status !== "Y") return "url" in a ? "only a Y has a snapshot link" : undefined;
  if (typeof a.url !== "string" || typeof source.url !== "string" || !snapshotTimestamp(a.url, source.url)) return "its snapshot link isn't https://web.archive.org/web/<timestamp>/<its own link>";
  return undefined;
}

/**
 * Every problem with the change from `from` to HEAD, or none. Allowed: plain files only (mode 100644), no renames or
 * deletions; existing incident files whose only change is in sources[].archive, each changed archive one a run
 * writes (Y with the snapshot link to that source, B or N, and the time checked), in the repo's JSON format; and
 * data/overrides/archive.csv in its one form, keeping every line it had, with a line for each archive row's source
 * that changed and each new or changed line matching its incident.
 */
export function checkArchivePatch(from: string, git: Git = realGit, now: number = Date.now()): string[] {
  const problems: string[] = [];
  const show = (rev: string, path: string) => git(["show", `${rev}:${path}`]);
  const fields = git(["diff", "--no-renames", "--raw", "-z", from, "HEAD"]).split("\0");
  const incidents: string[] = [];
  let csvChanged = false;
  for (let k = 0; k + 1 < fields.length; k += 2) {
    const [srcMode, dstMode, , , status] = (fields[k] as string).replace(/^:/, "").split(" ");
    const path = fields[k + 1] as string;
    const plain = dstMode === "100644" && (status === "A" ? srcMode === "000000" : srcMode === "100644");
    if (path === ARCHIVE_CSV && (status === "A" || status === "M") && plain) csvChanged = true;
    else if (INCIDENT_FILE.test(path) && status === "M" && plain) incidents.push(path);
    else problems.push(`${status} ${path}: only existing incident files and ${ARCHIVE_CSV} may change, as plain files`);
  }
  if (problems.length > 0) return problems;

  const readCsv = (rev: string): ArchiveLine[] | undefined => {
    try {
      return parseArchiveCsv(show(rev, ARCHIVE_CSV));
    } catch (error) {
      if (rev === "HEAD") problems.push((error as Error).message);
      return undefined;
    }
  };
  const hasCsv = (rev: string) => git(["ls-tree", "--name-only", rev, "--", ARCHIVE_CSV]).trim() === ARCHIVE_CSV;
  const lines = hasCsv("HEAD") ? (readCsv("HEAD") ?? []) : [];
  if (csvChanged) {
    const text = show("HEAD", ARCHIVE_CSV);
    if (problems.length === 0 && text !== formatArchiveCsv(lines)) problems.push(`${ARCHIVE_CSV}: not in its one form (sorted by row, then link; LF line ends)`);
    const before = hasCsv(from) ? (readCsv(from) ?? []) : [];
    for (const old of before) {
      if (!lines.some((l) => l.row === old.row && l.url === old.url)) problems.push(`${ARCHIVE_CSV}: the line for row ${old.row}, ${old.url}, was removed`);
    }
    const ids = new Map(
      git(["ls-tree", "-r", "--name-only", "HEAD", "--", "data/incidents"])
        .split("\n")
        .flatMap((p) => (/\/cs1-\d{4}\.json$/.test(p) ? [[p.slice(-13, -5), p] as const] : [])),
    );
    for (const line of lines.filter((l) => !before.some((b) => isDeepStrictEqual(b, l)))) {
      const path = ids.get(`cs1-${String(line.row).padStart(4, "0")}`);
      const sources = path ? sourcesOf(JSON.parse(show("HEAD", path)) as Json) : [];
      if (!sources.some((s) => s.url === line.url && isDeepStrictEqual(s.archive, archiveOf(line)))) {
        problems.push(`${ARCHIVE_CSV}: row ${line.row}'s line for ${line.url} doesn't match its incident's source`);
      }
    }
  }

  for (const path of incidents) {
    const text = show("HEAD", path);
    let before: Json;
    let after: Json;
    try {
      before = JSON.parse(show(from, path)) as Json;
      after = JSON.parse(text) as Json;
    } catch {
      problems.push(`${path}: not JSON`);
      continue;
    }
    if (!isObject(before) || !isObject(after)) {
      problems.push(`${path}: not an incident`);
      continue;
    }
    if (text !== stableJson(after)) problems.push(`${path}: not in the repo's format (sorted keys, 2-space indent, trailing newline)`);
    if (!isDeepStrictEqual(withoutArchives(before), withoutArchives(after))) {
      problems.push(`${path}: changes more than sources[].archive`);
      continue;
    }
    const cs1 = /\/cs1-(\d{4})\.json$/.exec(path);
    const old = sourcesOf(before);
    // As the run counts it: from the incident's approval or a later merge (an archive write moves neither).
    const added = storySince(after);
    sourcesOf(after).forEach((source, k) => {
      if (isDeepStrictEqual(source.archive, old[k]?.archive)) return;
      const why = notOurs(source, old[k]?.archive, now, added);
      if (why) problems.push(`${path}: source ${k + 1}: ${why}`);
      else if (cs1 && !lines.some((l) => l.row === Number(cs1[1]) && l.url === source.url && isDeepStrictEqual(archiveOf(l), source.archive))) {
        problems.push(`${path}: source ${k + 1}: an archive row's result needs its line in ${ARCHIVE_CSV}, or the next migration undoes it`);
      }
    });
  }
  return problems;
}

if (isMainModule(import.meta.url)) {
  const from = process.argv[2];
  if (!from || !/^[0-9a-f]{40}$/.test(from)) {
    console.error("usage: node packages/pipeline/src/archive/patch-check.ts <commit sha>");
    process.exit(2);
  }
  const problems = checkArchivePatch(from);
  for (const p of problems.slice(0, 50)) console.error(p.replace(/[\u0000-\u001f\u007f-\u009f]/g, "?"));
  if (problems.length > 50) console.error(`… and ${problems.length - 50} more`);
  process.exit(problems.length > 0 ? 1 : 0);
}
