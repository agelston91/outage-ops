// The grid build's timing lines and notices (T5.5 follow-up), and defaultExec's streaming of a program's stderr.
// Grid #1 ran out its 3 hours without saying which stage took them: these lines say where the time went.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ExecError, defaultExec } from "../src/grid/build.ts";
import { createTimingLog, noticeCommand, timingLine } from "../src/grid/timing.ts";

const AT = new Date("2026-12-04T13:18:19.750Z");

test("timingLine starts with the time, to the second, and keeps whatever it's given on one line", () => {
  assert.equal(timingLine(AT, "us-west: downloaded in 312 s"), "2026-12-04T13:18:19Z us-west: downloaded in 312 s");
  const hostile = timingLine(AT, "tippecanoe: x\n::error::forged\r::add-mask::y" + String.fromCharCode(0x2028) + "::z\u0000");
  assert.equal(hostile.split(new RegExp("[\\n\\r\\u2028\\u2029]")).length, 1, "one line");
  assert.ok(hostile.startsWith("2026-12-04T13:18:19Z "), "no line starts with ::, the start of a workflow command");
  assert.equal(/[\u0000-\u001f\u007f]/.test(hostile), false);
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
  assert.equal(count, 71);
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
