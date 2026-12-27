// The grid build's timing lines and notices (T5.5 follow-up), and defaultExec's streaming of a program's stderr.
// Grid #1 ran out its 3 hours without saying which stage took them: these lines say where the time went.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ExecError, defaultExec, runMain } from "../src/grid/build.ts";
import type { GridManifest } from "../src/grid/build.ts";
import { createTimingLog, noticeCommand, timingLine } from "../src/grid/timing.ts";

const AT = new Date("2026-12-04T13:18:19.750Z");

test("timingLine starts with the time, to the second, and keeps whatever it's given on one line", () => {
  assert.equal(timingLine(AT, "us-west: downloaded in 312 s"), "2026-12-04T13:18:19Z us-west: downloaded in 312 s");
  const hostile = timingLine(AT, "tippecanoe: x\n::error::forged\r::add-mask::y" + String.fromCharCode(0x2028) + "::z\u0000 ##[error]old ##[add-mask]form");
  assert.equal(hostile.split(new RegExp("[\\n\\r\\u2028\\u2029]")).length, 1, "one line");
  assert.ok(hostile.startsWith("2026-12-04T13:18:19Z "), "no line starts with ::, the start of a workflow command");
  assert.equal(/[\u0000-\u001f\u007f]/.test(hostile), false);
  assert.equal(hostile.includes("##["), false, "the runner's older ##[command] form, which it finds anywhere in a line");
});

test("noticeCommand is one ::notice line, its message escaped as GitHub's runner reads it", () => {
  const line = noticeCommand(["a 100% line", "b\rc"]);
  assert.equal(line, "::notice title=Grid timing::a 100%25 line%0Ab%0Dc");
  assert.equal(line.includes("\n"), false);
});

test("the notices: stage lines kept, only the latest progress line, at most `periodic` on the timer, and always the last one", () => {
  const written: string[] = [];
  let clock = AT.getTime();
  const timing = createTimingLog({ write: (l) => written.push(l), now: () => new Date(clock), github: true, periodic: 2 });
  timing.log("us-west: 2,000 bytes at https://download.geofabrik.de/x.osm.pbf", "stage");
  timing.log("us-west: downloading", "detail");
  timing.log("still downloading us-west after 300 s: 1,000 of 2,000 bytes", "progress");
  clock += 1000;
  timing.log("still downloading us-west after 600 s: 1,500 of 2,000 bytes", "progress");
  timing.log("tippecanoe:   12.5%  5/3/4", "detail");
  assert.equal(written.length, 5, "every line is printed");
  assert.equal(written[4], "2026-12-04T13:18:20Z tippecanoe:   12.5%  5/3/4");
  timing.notice();
  const first = written.at(-1)!;
  assert.ok(first.startsWith("::notice title=Grid timing::"));
  const message = decodeURIComponent(first.slice("::notice title=Grid timing::".length));
  assert.deepEqual(message.split("\n"), [
    "2026-12-04T13:18:19Z us-west: 2,000 bytes at https://download.geofabrik.de/x.osm.pbf",
    "2026-12-04T13:18:20Z still downloading us-west after 600 s: 1,500 of 2,000 bytes",
  ]);
  timing.log("us-west: downloaded in 700 s (0.0 MB/s)", "stage");
  timing.notice();
  timing.notice();
  timing.notice();
  assert.equal(written.filter((l) => l.startsWith("::notice")).length, 2, "the timer's notices stop at `periodic`");
  const second = decodeURIComponent(written.filter((l) => l.startsWith("::notice"))[1]!.slice(28));
  assert.deepEqual(second.split("\n").map((l) => l.slice(21)), [
    "us-west: 2,000 bytes at https://download.geofabrik.de/x.osm.pbf",
    "us-west: downloaded in 700 s (0.0 MB/s)",
  ], "a finished stage ends its progress line");
  timing.finish("cancelled (SIGTERM) after 10,800 s");
  timing.finish("twice");
  const notices = written.filter((l) => l.startsWith("::notice"));
  assert.equal(notices.length, 3, "the last notice always, once");
  assert.match(decodeURIComponent(notices[2]!), /us-west: downloaded in 700 s[^\n]*\n[^\n]*cancelled \(SIGTERM\) after 10,800 s$/);
});

const PREFIX = "::notice title=Grid timing::";
const messageOf = (command: string) => decodeURIComponent(command.slice(PREFIX.length));

test("a notice stays under GitHub's 4,096 characters: the newest lines, after a line counting the ones left out", () => {
  const written: string[] = [];
  const timing = createTimingLog({ write: (l) => written.push(l), now: () => AT, github: true });
  for (let i = 1; i <= 60; i++) timing.log(`region-${i}: 1,234,567,890 bytes at https://download.geofabrik.de/north-america/us/region-${i}-261203.osm.pbf (100%)`, "stage");
  timing.log("still running tippecanoe after 600 s: 45.3%  11/350/800", "progress");
  timing.notice();
  const command = written.at(-1)!;
  assert.ok(command.length - PREFIX.length <= 4000, `${command.length - PREFIX.length} characters`);
  const lines = messageOf(command).split("\n");
  const left = Number(/^\((\d+) earlier lines in the log\)$/.exec(lines[0]!)?.[1]);
  assert.equal(left + lines.length - 1, 61, "every line is either in the notice or counted");
  assert.match(lines.at(-2)!, /region-60: /);
  assert.match(lines.at(-1)!, /still running tippecanoe after 600 s/, "the latest progress line is kept");
  timing.finish(`failed after 700 s: tippecanoe -o failed: ${"x".repeat(9000)}%`);
  const last = messageOf(written.at(-1)!).split("\n");
  assert.ok(written.at(-1)!.length - PREFIX.length <= 4000);
  assert.match(last.at(-2)!, /still running tippecanoe after 600 s/, "how far the running stage had got, before the outcome");
  assert.match(last.at(-1)!, /^2026-12-04T13:18:19Z failed after 700 s: tippecanoe -o failed: x+…$/, "a long outcome is cut, not lost");
});

test("a notice that fits is left whole", () => {
  const written: string[] = [];
  const timing = createTimingLog({ write: (l) => written.push(l), now: () => AT, github: true });
  timing.log("merged in 12 s", "stage");
  timing.finish("finished in 20 s");
  assert.deepEqual(messageOf(written.at(-1)!).split("\n"), ["2026-12-04T13:18:19Z merged in 12 s", "2026-12-04T13:18:19Z finished in 20 s"]);
});

test("off GitHub, no notices", () => {
  const written: string[] = [];
  const timing = createTimingLog({ write: (l) => written.push(l), now: () => AT, github: false });
  timing.log("merge: 12 s", "stage");
  timing.notice();
  timing.finish("finished in 20 s");
  assert.deepEqual(written, ["2026-12-04T13:18:19Z merge: 12 s", "2026-12-04T13:18:19Z finished in 20 s"]);
});

const node = process.execPath;

test("defaultExec hands each stderr line over as it comes, \\r or \\n, and returns stdout whole", async () => {
  const lines: string[] = [];
  const script = "process.stderr.write('Read 1.00 million features\\n  0.1%  0/0/0  \\r  0.2%  1/0/0  \\r');process.stdout.write('out');process.stderr.write('tail without newline')";
  const result = await defaultExec(node, ["-e", script], { onStderrLine: (l) => lines.push(l) });
  assert.deepEqual(lines, ["Read 1.00 million features", "  0.1%  0/0/0  ", "  0.2%  1/0/0  ", "tail without newline"]);
  assert.equal(result.stdout, "out");
  assert.match(result.stderr, /tail without newline$/);
});

test("defaultExec keeps only stderr's tail, so a program that writes 70 MB to it isn't killed (execFile's maxBuffer was 64 MB)", async () => {
  let count = 0;
  const script = "const s='x'.repeat(1<<20)+'\\n';for(let i=0;i<70;i++)process.stderr.write(s);process.stderr.write('done\\n')";
  const result = await defaultExec(node, ["-e", script], { onStderrLine: () => count++ });
  assert.equal(count, 70 * 16 + 1, "each 1 MB line in 64 KB pieces, then the last");
  assert.ok(result.stderr.length <= 64 * 1024, `${result.stderr.length} characters kept`);
  assert.match(result.stderr, /done\n$/);
});

test("defaultExec rejects a failed program with its exit code and stderr's last lines", async () => {
  const script = "for(let i=1;i<=9;i++)console.error('line '+i);process.exit(100)";
  await assert.rejects(defaultExec(node, ["-e", script]), (error: unknown) => {
    assert.ok(error instanceof ExecError);
    assert.equal(error.exitCode, 100);
    assert.match(error.message, /failed: line 5 \/ line 6 \/ line 7 \/ line 8 \/ line 9$/);
    return true;
  });
  await assert.rejects(defaultExec("oo-no-such-program", ["--version"]), (error: unknown) => error instanceof ExecError && error.exitCode === undefined);
});

test("defaultExec leaves blank lines out of a failure's last lines", async () => {
  const script = "console.error('first');console.error('');console.error('   ');console.error('last');process.exit(2)";
  await assert.rejects(defaultExec(node, ["-e", script]), /failed: first \/ last$/);
});

test(
  "defaultExec names the signal that stopped a program, even when it wrote to stderr",
  { skip: process.platform === "win32" ? "on Windows a program can't die by its own signal" : false },
  async () => {
    const script = "console.error('  45.3%  11/350/800');process.kill(process.pid,'SIGKILL')";
    await assert.rejects(defaultExec(node, ["-e", script]), /failed: 45\.3% {2}11\/350\/800 \(stopped by SIGKILL\)$/);
  },
);

test("defaultExec stops a program whose stdout passes 64 MB", { timeout: 60_000 }, async () => {
  // It writes 200 MB, then waits 20 s and ends by itself: a lost cap costs 200 MB and fails the test, never hangs it.
  const script = "process.stderr.write(process.pid+'\\n');const s='x'.repeat(1<<20);let n=0;setTimeout(()=>process.exit(0),20000);const w=()=>{while(n<200&&process.stdout.write(s))n++;if(n<200)process.stdout.once('drain',w)};process.stdout.on('error',()=>{});w()";
  let pid = 0;
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  try {
    await assert.rejects(defaultExec(node, ["-e", script], { onStderrLine: (l) => (pid ||= Number(l)) }), (error: unknown) => {
      assert.ok(error instanceof ExecError);
      assert.equal(error.exitCode, undefined);
      assert.match(error.message, /its output passed 67108864 bytes$/);
      return true;
    });
    assert.ok(pid > 0);
    for (let i = 0; i < 100 && alive(); i++) await new Promise((done) => setTimeout(done, 50));
    assert.equal(alive(), false, "the program is gone, not only its output refused");
  } finally {
    if (pid && alive()) process.kill(pid, "SIGKILL");
  }
});

test("defaultExec hands over a stderr line with no break in pieces of at most 64 KB", async () => {
  const lines: string[] = [];
  const script = "const s='y'.repeat(1<<16);for(let i=0;i<16;i++)process.stderr.write(s)";
  await defaultExec(node, ["-e", script], { onStderrLine: (l) => lines.push(l) });
  assert.ok(lines.every((l) => l.length <= 64 * 1024), lines.map((l) => l.length).join(", "));
  assert.equal(lines.join("").length, 16 * 65536);
});

test("defaultExec never cuts a character in two, in a 64 KB piece or in the tail", async () => {
  const lines: string[] = [];
  const script = "process.stderr.write('x'+String.fromCodePoint(0x1f600).repeat(100000)+'y')";
  const { stderr } = await defaultExec(node, ["-e", script], { onStderrLine: (l) => lines.push(l) });
  const whole = (s: string) => Buffer.from(s, "utf8").toString("utf8") === s;
  assert.ok(lines.length > 1 && lines.every(whole), "every piece is well-formed text");
  assert.equal(lines.join("").length, 200_002);
  assert.ok(whole(stderr) && stderr.length <= 64 * 1024 && stderr.length >= 64 * 1024 - 1);
});

// ---- the command itself: its notices, a stop signal and a failure ----

type Handlers = Partial<Record<"SIGINT" | "SIGTERM", () => void>>;
function mainDeps(build: () => Promise<GridManifest>) {
  const written: string[] = [];
  const handlers: Handlers = {};
  const exits: number[] = [];
  const timers: { ms: number; fn: () => void; stopped: boolean }[] = [];
  const outDir = mkdtempSync(join(tmpdir(), "oo-grid-main-"));
  const deps = {
    args: ["--out", outDir],
    github: true,
    write: (l: string) => written.push(l),
    onSignal: (signal: "SIGINT" | "SIGTERM", handler: () => void) => {
      handlers[signal] = handler;
    },
    exit: (code: number) => exits.push(code),
    every: (fn: () => void, ms: number) => {
      const timer = { ms, fn, stopped: false };
      timers.push(timer);
      return () => {
        timer.stopped = true;
      };
    },
    build,
  };
  const notices = () => written.filter((l) => l.startsWith(PREFIX));
  return { deps, written, handlers, exits, timers, notices };
}
const MANIFEST = { file: "power-2026-12-09.pmtiles", bytes: 2048, asOf: "2026-12-08", source: "Geofabrik", counts: { line: 1, minor_line: 0, cable: 0, substation: 0, plant: 0 } } as GridManifest;

test("runMain: a notice every 40 minutes, and the last one when the build ends", async () => {
  const m = mainDeps(async () => MANIFEST);
  assert.equal(await runMain(m.deps), 0);
  assert.equal(m.timers.length, 1);
  assert.equal(m.timers[0]!.ms, 40 * 60 * 1000);
  assert.equal(m.timers[0]!.stopped, true, "the timer stops with the build");
  assert.equal(m.notices().length, 1);
  assert.match(messageOf(m.notices()[0]!), /Z finished in \d+ s$/);
  m.timers[0]!.fn();
  assert.equal(m.notices().length, 1, "nothing after the end");
});

for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
  test(`runMain: ${signal} posts the last notice, once, and exits ${code}`, async () => {
    let fail: (error: Error) => void = () => undefined;
    const m = mainDeps(() => new Promise((_, reject) => (fail = reject)));
    const run = runMain(m.deps);
    m.timers[0]!.fn();
    assert.equal(m.notices().length, 1, "the timer's notice");
    m.handlers[signal]!();
    assert.deepEqual(m.exits, [code]);
    assert.equal(m.notices().length, 2);
    assert.match(messageOf(m.notices()[1]!), new RegExp(`Z stopped by ${signal} after \\d+ s$`));
    fail(new Error("killed"));
    await run;
    assert.equal(m.notices().length, 2, "a build that ends after the signal posts nothing more");
  });
}

test("runMain: a failure goes through the timing line, so a program's words never start a line", async () => {
  const m = mainDeps(async () => {
    throw new Error("curl -fsSL failed: (22)\n::error::forged");
  });
  assert.equal(await runMain(m.deps), 1);
  const failed = m.written.filter((l) => !l.startsWith(PREFIX)).at(-1)!;
  assert.match(failed, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ failed after \d+ s: curl -fsSL failed: \(22\) ::error::forged$/);
  assert.equal(m.notices().length, 1);
  assert.equal(m.written.some((l) => l.startsWith("::error")), false);
});
