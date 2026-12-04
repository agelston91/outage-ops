// Where the grid build's time goes (T5.5 follow-up): Grid #1 ran out its 3 hours without saying which stage took them.
// Every line is printed with the time. On GitHub Actions the stage lines also go into "Grid timing" notices: a run's
// annotations can be read without signing in (the check run's annotations in the REST API), and its log can't.

/** What a line is: a finished stage (kept for the notices), a long stage's latest progress (only the latest is kept),
 * or a detail (printed only: a stage starting, tippecanoe's own lines). */
export type TimingKind = "stage" | "progress" | "detail";
export type TimingLogger = (line: string, kind: TimingKind) => void;

/** Control characters, and the two Unicode line breaks, become spaces: a line stays one line. */
const BREAKS = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]", "g");

/**
 * The time (UTC, to the second), then the line, on one line. Starting with the time, it never starts with "::": a
 * line that does is a workflow command on GitHub Actions, and a line can carry text from a program or a download.
 */
export function timingLine(at: Date, line: string): string {
  return `${at.toISOString().slice(0, 19)}Z ${line.replace(BREAKS, " ")}`;
}

/** One `::notice` workflow command, its message escaped as the runner reads it (% first, then the line breaks). */
export function noticeCommand(lines: string[]): string {
  const message = lines.join("\n").replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  return `::notice title=Grid timing::${message}`;
}

export type TimingLog = {
  log: TimingLogger;
  /** A notice with every stage line so far and the latest progress, while the timer's allowance lasts. */
  notice: () => void;
  /** Logs how the build ended, then the last notice, which is always posted. Once only. */
  finish: (outcome: string) => void;
};

/**
 * GitHub keeps 10 notices a step, so the timer gets `periodic` (8 by default) and the last one is kept for `finish`:
 * a run cut off by its timeout still says which stage it was in and how far that had got.
 */
export function createTimingLog(opts: { write: (line: string) => void; now?: () => Date; github: boolean; periodic?: number }): TimingLog {
  const now = opts.now ?? (() => new Date());
  const kept: string[] = [];
  let latest: string | undefined;
  let left = opts.periodic ?? 8;
  let finished = false;
  const post = () => opts.write(noticeCommand(latest === undefined ? kept : [...kept, latest]));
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
      log(outcome, "stage");
      finished = true;
      if (opts.github) post();
    },
  };
}
