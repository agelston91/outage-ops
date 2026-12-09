// Where the grid build's time goes (T5.5 follow-up): Grid #1 ran out its 3 hours without saying which stage took them.
// Every line is printed with the time. On GitHub Actions the stage lines also go into "Grid timing" notices: a run's
// annotations can be read without signing in (the check run's annotations in the REST API), and its log can't.

/** What a line is: a finished stage (kept for the notices), a long stage's start or latest progress (only the latest
 * is kept), or a detail (printed only: tippecanoe's own lines). */
export type TimingKind = "stage" | "progress" | "detail";
export type TimingLogger = (line: string, kind: TimingKind) => void;

/** Control characters, and the two Unicode line breaks, become spaces: a line stays one line. */
const BREAKS = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]", "g");

/**
 * The time (UTC, to the second), then the line, on one line. Starting with the time, it never starts with "::": a
 * line that does is a workflow command on GitHub Actions, and a line can carry text from a program or a download.
 * The runner's older form, "##[command]", counts anywhere in a line, so it is broken up.
 */
export function timingLine(at: Date, line: string): string {
  return `${at.toISOString().slice(0, 19)}Z ${line.replace(BREAKS, " ").replace(/##\[/g, "# #[")}`;
}

/** A notice's message as the runner reads it: % first, then the line breaks. */
const escapeMessage = (text: string) => text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");

/** One `::notice` workflow command. */
export function noticeCommand(lines: string[]): string {
  return `::notice title=Grid timing::${escapeMessage(lines.join("\n"))}`;
}

/** The runner keeps an annotation's first 4,096 characters (main's c9c0265), so a notice's message, escaped, stays under 4,000. */
export const NOTICE_MAX = 4000;
/** A line is cut to this in a notice (the log keeps it whole), so the newest three always fit. */
const NOTICE_LINE_MAX = 1000;
/** Room for "(N earlier lines in the log)" and its line break. */
const MARKER_ROOM = 48;

/** The line, cut with "…" when it is longer than `max` once escaped. */
function cut(line: string, max: number): string {
  if (escapeMessage(line).length <= max) return line;
  let kept = "";
  let size = 0;
  for (const ch of line) {
    const width = escapeMessage(ch).length;
    if (size + width > max - 1) break;
    kept += ch;
    size += width;
  }
  return `${kept}…`;
}

/**
 * What a notice can hold: every line if they fit, else the newest ones that do, after a line counting the ones left
 * out. The newest lines are the ones a notice is for: the stage that was running, how far it had got, and the outcome.
 */
export function fitNotice(lines: string[], max = NOTICE_MAX): string[] {
  const capped = lines.map((line) => cut(line, NOTICE_LINE_MAX));
  if (escapeMessage(capped.join("\n")).length <= max) return capped;
  let used = MARKER_ROOM;
  let first = capped.length;
  while (first > 0) {
    const width = escapeMessage(capped[first - 1]!).length + 3;
    if (used + width > max) break;
    used += width;
    first--;
  }
  return [`(${first.toLocaleString("en-US")} earlier line${first === 1 ? "" : "s"} in the log)`, ...capped.slice(first)];
}

export type TimingLog = {
  log: TimingLogger;
  /** A notice with the stage lines so far and the latest progress, while the timer's allowance lasts. */
  notice: () => void;
  /** Logs how far the running stage had got and how the build ended, then the last notice, which is always posted. Once only. */
  finish: (outcome: string) => void;
};

/**
 * GitHub keeps 10 notices a step, so the timer gets `periodic` (8 by default) and one is kept for `finish`. The
 * command calls `finish` however the build ends, a stop signal included (grid.yml execs node, so the runner's
 * SIGINT and SIGTERM reach it): a run cut off by its timeout still says which stage it was in and how far it had got.
 */
export function createTimingLog(opts: { write: (line: string) => void; now?: () => Date; github: boolean; periodic?: number }): TimingLog {
  const now = opts.now ?? (() => new Date());
  const kept: string[] = [];
  let latest: string | undefined;
  let left = opts.periodic ?? 8;
  let finished = false;
  const post = () => opts.write(noticeCommand(fitNotice(latest === undefined ? kept : [...kept, latest])));
  const log: TimingLogger = (line, kind) => {
    const stamped = timingLine(now(), line);
    opts.write(stamped);
    if (kind === "stage") {
      kept.push(stamped);
      latest = undefined;
    } else if (kind === "progress") latest = stamped;
  };
  return {
    log,
    notice() {
      if (!opts.github || finished || left <= 0) return;
      left--;
      post();
    },
    finish(outcome) {
      if (finished) return;
      if (latest !== undefined) kept.push(latest);
      log(outcome, "stage");
      finished = true;
      if (opts.github) post();
    },
  };
}
