// The steps before any model call: one article per link, skip links already met, the pre-filter, and copies of
// one story grouped. Then the run log, where every run's counts and drops are kept.
import { mkdir, open, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { preclusterByTitle } from "./precluster.ts";
import { prefilter } from "./prefilter.ts";
import type { IntakeRules } from "./prefilter.ts";
import type { Article } from "./types.ts";

/** An article the pre-filter dropped, and why. */
export type Drop = { canonical: string; title: string; reason: string };

export type Screened = {
  /** Articles from every source, one per canonical link. */
  articles: number;
  /** Of those, the links not met before. */
  fresh: number;
  /** Fresh articles the pre-filter dropped, each with its reason. */
  drops: Drop[];
  /** The articles kept, copies of one headline grouped together, earliest first. */
  groups: Article[][];
  /** Readers' tips whose link only a model had ruled out before, read again (T4.4). */
  rereadTips: Set<string>;
};

/**
 * The first source to report a link wins, so a GDELT article and its feed copy count once (tips come first). A
 * reader's tip (T4.4) is never pre-filtered: a person sent it, so a person decides it.
 */
export function screen(found: Article[], seen: Set<string>, rules: IntakeRules, modelOnly: Set<string> = new Set()): Screened {
  const unique = new Map<string, Article>();
  for (const a of found) if (!unique.has(a.canonical)) unique.set(a.canonical, a);
  // A tip whose link only a model ruled out is read again: a person sent it, so a person decides it.
  const rereadTips = new Set([...unique.values()].filter((a) => a.via === "tip" && modelOnly.has(a.canonical)).map((a) => a.canonical));
  const fresh = [...unique.values()].filter((a) => !seen.has(a.canonical) || rereadTips.has(a.canonical));
  const drops: Drop[] = [];
  const kept: Article[] = [];
  for (const a of fresh) {
    const verdict: { keep: boolean; reason?: string } = a.via === "tip" ? { keep: true } : prefilter(a, rules);
    if (verdict.keep) kept.push(a);
    else drops.push({ canonical: a.canonical, title: a.title, reason: verdict.reason ?? "pre-filter" });
  }
  return { articles: unique.size, fresh: fresh.length, drops, groups: preclusterByTitle(kept), rereadTips };
}

/** One line of data/runs/<YYYY-MM>.jsonl: the screening's counts and drops, then what reading and the queue did (T3.5). */
export type RunLine = {
  at: string;
  since: string;
  until: string;
  /** Each source's count; `since` when its window started before the run's (a GDELT query catching up). */
  sources: { name: string; articles: number; since?: string; warnings?: string[]; error?: string }[];
  articles: number;
  fresh: number;
  prefiltered: number;
  groups: number;
  drops: Drop[];
  /**
   * Stories the model read, of them not outages, stories it declined to read, and story groups left unread by
   * maxArticlesPerRun or the monthly token budget.
   */
  extracted?: number;
  notOutage?: number;
  declined?: number;
  capped?: number;
  /** Queue items written new, and open ones that gained articles. */
  queued?: number;
  updated?: number;
  errors?: { url: string; message: string }[];
  tokens?: { input: number; output: number; cacheRead: number; cacheWrite: number };
  model?: string;
  /** Why reading stopped early: a bad key, no access, an unexpected error. */
  stopped?: string;
  /** Why reading was cut short without an error: the month's token budget was spent. */
  skipped?: string;
  /** Queue items whose English the run filled in (translate:queue, T4.1b). */
  translated?: number;
  /** Queue items asked about that got no English: later runs ask them after the others. */
  untranslated?: string[];
  /** A line of npm run translate:queue run by hand: no sources, logged so the month's budget counts its tokens. */
  translate?: boolean;
  /** What the eaton-leads source checked (T5.6), when the run had it. */
  leads?: { checked: number; live: number; archived: number; dead: number; retry: number; unanswered?: number; unansweredKeys?: string[]; unread?: number; stopped?: string };
};

/**
 * The lines of data/runs/<month>.jsonl for each month given, oldest month first, in file order. A line an
 * interrupted run left cut off is passed over.
 */
export async function readRunLines(dataDir: string, months: string[]): Promise<RunLine[]> {
  const lines: RunLine[] = [];
  for (const month of months) {
    let text: string;
    try {
      text = await readFile(join(dataDir, "runs", `${month}.jsonl`), "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        lines.push(JSON.parse(line) as RunLine);
      } catch {
        // cut off
      }
    }
  }
  return lines;
}

/**
 * Appends values to a .jsonl file, one line each, creating the file and its folder. The lines are one write; after
 * a line an earlier run left cut off, they start on a line of their own.
 */
export async function appendJsonLines(file: string, values: unknown[]): Promise<void> {
  if (values.length === 0) return;
  await mkdir(dirname(file), { recursive: true });
  const handle = await open(file, "a+");
  try {
    const { size } = await handle.stat();
    let lead = "";
    if (size > 0) {
      const last = Buffer.alloc(1);
      await handle.read(last, 0, 1, size - 1);
      if (last[0] !== 0x0a) lead = "\n";
    }
    const bytes = Buffer.from(`${lead}${values.map((v) => JSON.stringify(v)).join("\n")}\n`);
    const { bytesWritten } = await handle.write(bytes, 0, bytes.length, null);
    if (bytesWritten !== bytes.length) throw new Error(`${file}: wrote ${bytesWritten} of ${bytes.length} bytes`);
  } finally {
    await handle.close();
  }
}

/** Appends the run's line to data/runs/<YYYY-MM>.jsonl (by the run's own time) and returns the file. */
export async function appendRunLine(dataDir: string, line: RunLine): Promise<string> {
  const file = join(dataDir, "runs", `${line.at.slice(0, 7)}.jsonl`);
  await appendJsonLines(file, [line]);
  return file;
}
