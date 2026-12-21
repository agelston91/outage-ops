import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { incidentPath } from "@oo/schema";
import type { Incident, Source } from "@oo/schema";
import { RETRY_AFTER_MS, applyArchiveLines, formatArchiveCsv, lineOf, parseArchiveCsv } from "../src/archive/overrides.ts";
import { CAPTURE_SPACING_MS, archiveCli, archivePending, isDue, parseArchiveArgs } from "../src/archive/run.ts";
import type { WaybackHttp } from "../src/archive/run.ts";
import { AvailabilityError, CaptureRefused, KeysRefused, WaybackBusy, checkAvailability, pollCapture, sameStory, submitCapture, toArchiveStatus } from "../src/archive/wayback.ts";
import { migrateCs1 } from "../src/cs1/migrate.ts";
import { stableJson } from "../src/json.ts";
import { listJsonFiles, validateIncidents } from "../src/validate.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const referenceDir = here("../../../data/reference/");
const KEYS = { access: "test-access", secret: "test-secret" };
const START = Date.parse("2026-12-03T10:00:00Z");
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A fake clock: sleeping moves it on at once. */
function clock(start = START) {
  let t = start;
  return { now: () => t, sleep: async (ms: number) => void (t += ms), iso: () => new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z") };
}

/** The availability API's answer when it has a copy. */
const found = (timestamp: string) => ({ archived_snapshots: { closest: { available: true, status: "200", timestamp, url: "x" } } });

type Call = { kind: "available" | "control" | "save" | "status"; url: string; at: number; init?: RequestInit };

/**
 * The Wayback Machine, faked: the availability API finds nothing unless `available` says otherwise, and the control's
 * copy (example.com, which a run looks up to see that lookups work) unless `control` does; each capture gets
 * a job id, and each job succeeds on its first poll with the capture's own time as its timestamp, unless `status`
 * says otherwise.
 */
function fakeWayback(
  c: ReturnType<typeof clock>,
  opts: {
    available?: (url: string) => unknown;
    control?: () => unknown;
    submit?: (url: string, n: number) => Response | undefined;
    status?: (jobId: string, poll: number) => unknown;
  } = {},
) {
  const calls: Call[] = [];
  const jobs = new Map<string, { url: string; at: number; polls: number }>();
  const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const availability = async (url: string, init?: RequestInit) => {
    const target = new URL(url).searchParams.get("url") as string;
    const control = target === "https://example.com/";
    calls.push({ kind: control ? "control" : "available", url, at: c.now(), ...(init ? { init } : {}) });
    const answer = control ? (opts.control ?? (() => found("20200101231047")))() : opts.available?.(target);
    return answer instanceof Response ? answer : json(answer ?? { archived_snapshots: {} });
  };
  const save = async (url: string, init?: RequestInit) => {
    if (url === "https://web.archive.org/save") {
      calls.push({ kind: "save", url, at: c.now(), ...(init ? { init } : {}) });
      const target = new URLSearchParams(String(init?.body)).get("url") as string;
      const n = calls.filter((x) => x.kind === "save").length;
      const reply = opts.submit?.(target, n);
      if (reply) return reply;
      const jobId = `job-${n}`;
      jobs.set(jobId, { url: target, at: c.now(), polls: 0 });
      return json({ url: target, job_id: jobId });
    }
    calls.push({ kind: "status", url, at: c.now(), ...(init ? { init } : {}) });
    const jobId = decodeURIComponent(url.slice("https://web.archive.org/save/status/".length));
    const job = jobs.get(jobId);
    if (!job) return json({ status: "error", status_ext: "error:not-found", message: "no such job" });
    job.polls++;
    const said = opts.status?.(jobId, job.polls);
    return said instanceof Response ? said : json(said ?? { status: "success", job_id: jobId, original_url: job.url, timestamp: stamp(job.at) });
  };
  const http: WaybackHttp = { availability, save };
  return { http, calls };
}

const geo = { lat: 41.25626, lon: -95.94043, precision: "city", source: "geonames" } as const;
function incident(id: string, date: string, sources: Source[], extra: Partial<Incident> = {}): Incident {
  const cs1 = id.startsWith("cs1-");
  return {
    id,
    status: "published",
    date,
    date_precision: "day",
    title: `Squirrel cuts power (${id})`,
    cause: "animal",
    agent: "squirrel",
    place: { city: "Omaha", region: "NE", country: "US" },
    geo,
    sources,
    origin: cs1 ? "cs1" : "intake",
    ...(cs1 ? { cs1_row: Number(id.slice(4)) } : { reviewed_by: "Test Reviewer", added: "2026-12-02T09:00:00Z", updated: "2026-12-02T09:00:00Z" }),
    ...extra,
  };
}
function dataDir(incidents: Incident[]): string {
  const dir = mkdtempSync(join(tmpdir(), "oo-archive-"));
  for (const i of incidents) {
    const file = join(dir, incidentPath(i));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, stableJson(i));
  }
  return dir;
}
const read = (dir: string, i: Pick<Incident, "id" | "date">): Incident => JSON.parse(readFileSync(join(dir, incidentPath(i)), "utf8"));
const files = (dir: string) => Object.fromEntries(listJsonFiles(join(dir, "incidents")).map((f) => [relative(dir, f), readFileSync(f, "utf8")]));
const withoutArchive = (i: Incident) => ({ ...i, sources: i.sources.map(({ archive: _, ...s }) => s) });

const A = "https://news.example.com/2026/12/02/squirrel-outage";
const B = "https://paper.example.org/local/squirrel-strikes-again";
const C = "https://tv.example.net/news/outage-omaha";

// The card's four tests.

test("success gives Y and the snapshot link, and nothing else in the file changes", async () => {
  const c = clock();
  const fresh = incident("20261202-a1b2c3", "2026-12-02", [{ url: A, title: "Squirrel knocks out power", publisher: "news.example.com", published: "2026-12-02T08:00:00Z" }]);
  const dir = dataDir([fresh]);
  const { http, calls } = fakeWayback(c);
  const report = await archivePending(dir, KEYS, { maxPerRun: 10, http, now: c.now, sleep: c.sleep });
  assert.deepEqual(report, { checked: 1, saved: 1, blocked: 0, excluded: 0, failed: 0, unanswered: 0, silent: 0, skipped: 0, stoppedEarly: false, due: 1 });
  const after = read(dir, fresh);
  assert.deepEqual(after.sources[0]?.archive, { status: "Y", url: `https://web.archive.org/web/20261203100000/${A}`, checked: "2026-12-03T10:00:05Z" });
  assert.deepEqual(withoutArchive(after), withoutArchive(fresh));
  assert.equal(after.updated, fresh.updated);
  assert.equal(after.added, fresh.added);
  // First the availability API (closest to the story's own date), then one capture and one poll.
  assert.deepEqual(
    calls.map((x) => x.kind),
    ["available", "save", "status"],
  );
  assert.equal(calls[0]?.url, `https://archive.org/wayback/available?url=${encodeURIComponent(A)}&timestamp=20261202`);
});

test("error:blocked gives B, with the time it was checked and no link", async () => {
  const c = clock();
  const blocked = incident("20261202-b1b2b3", "2026-12-02", [{ url: B }]);
  const dir = dataDir([blocked]);
  const { http } = fakeWayback(c, { status: () => ({ status: "error", status_ext: "error:blocked", message: "The target site is blocking us." }) });
  const report = await archivePending(dir, KEYS, { maxPerRun: 10, http, now: c.now, sleep: c.sleep });
  assert.deepEqual(report, { checked: 1, saved: 0, blocked: 1, excluded: 0, failed: 0, unanswered: 0, silent: 0, skipped: 0, stoppedEarly: false, due: 1 });
  assert.deepEqual(read(dir, blocked).sources[0]?.archive, { status: "B", checked: "2026-12-03T10:00:05Z" });
});

test("a 429 gives N and stops the run, leaving the sources due for the next run", async () => {
  const c = clock();
  const first = incident("20261202-c1c2c3", "2026-12-02", [{ url: A }]);
  const second = incident("20261201-d1d2d3", "2026-12-01", [{ url: B }]);
  const dir = dataDir([first, second]);
  const before = files(dir);
  const { http, calls } = fakeWayback(c, { submit: () => new Response("Too Many Requests", { status: 429 }) });
  const report = await archivePending(dir, KEYS, { maxPerRun: 10, http, now: c.now, sleep: c.sleep });
  assert.equal(report.stoppedEarly, true);
  assert.deepEqual({ checked: report.checked, saved: report.saved, blocked: report.blocked, failed: report.failed }, { checked: 1, saved: 0, blocked: 0, failed: 1 });
  assert.match(report.stopped ?? "", /429/);
  // Nothing more was asked, and a 429 says nothing about the page: both sources stay due.
  assert.deepEqual(
    calls.map((x) => x.kind),
    ["available", "save"],
  );
  assert.deepEqual(files(dir), before);
  assert.equal(toArchiveStatus({ status: "error", statusExt: "error:too-many-requests" }), "N");

});

test("a site that refuses Save Page Now gives that link N, its other links wait for the next run, and no other site's link is held up", async () => {
  const c = clock();
  const refusing = (n: number) => `https://x.example.com/status/${n}`;
  const first = incident("20261202-e1e2e3", "2026-12-02", [{ url: refusing(1) }]);
  const second = incident("20261202-e4e5e6", "2026-12-02", [{ url: refusing(2) }]);
  const other = incident("20261201-f1f2f3", "2026-12-01", [{ url: B }]);
  const dir = dataDir([first, second, other]);
  // SPN2's docs: error:too-many-requests is the page's own site sending Save Page Now a 429.
  const refuse = (url: string) => (url.startsWith("https://x.example.com/") ? json({ status: "error", status_ext: "error:too-many-requests", message: "The target host has received too many requests from SPN." }) : undefined);
  const run1 = fakeWayback(c, { submit: refuse });
  const report = await archivePending(dir, KEYS, { maxPerRun: 2, http: run1.http, now: c.now, sleep: c.sleep });
  assert.deepEqual(report, { checked: 2, saved: 1, blocked: 0, excluded: 0, failed: 1, unanswered: 0, silent: 0, skipped: 1, stoppedEarly: false, due: 3 }, "the skipped link doesn't use up maxPerRun");
  const refused = [read(dir, first), read(dir, second)].find((i) => i.sources[0]?.archive) as Incident;
  const waiting = [read(dir, first), read(dir, second)].find((i) => !i.sources[0]?.archive) as Incident;
  assert.equal(refused.sources[0]?.archive?.status, "N", "an answer about the page: tried again in a week");
  assert.ok(refused.sources[0]?.archive?.checked);
  assert.ok(waiting, "the site's other link is left due");
  assert.equal(read(dir, other).sources[0]?.archive?.status, "Y");
  // The next run reaches the waiting link, though its site may refuse again; the refused link's N waits its week.
  await c.sleep(6 * 3_600_000);
  const run2 = fakeWayback(c, { submit: refuse });
  const next = await archivePending(dir, KEYS, { maxPerRun: 2, http: run2.http, now: c.now, sleep: c.sleep });
  assert.deepEqual([next.checked, next.failed, next.skipped, next.due], [1, 1, 0, 1]);
  assert.equal(read(dir, waiting).sources[0]?.archive?.status, "N");
});

test("captures are at least 8.6 seconds apart: 7 a minute at most", async () => {
  const c = clock();
  const dir = dataDir([
    incident("20261202-e1e2e3", "2026-12-02", [{ url: A }]),
    incident("20261201-f1f2f3", "2026-12-01", [{ url: B }]),
    incident("20261130-a9a9a9", "2026-11-30", [{ url: C }]),
  ]);
  const { http, calls } = fakeWayback(c);
  const report = await archivePending(dir, KEYS, { maxPerRun: 10, http, now: c.now, sleep: c.sleep });
  assert.equal(report.saved, 3);
  const starts = calls.filter((x) => x.kind === "save").map((x) => x.at);
  assert.equal(starts.length, 3);
  for (let k = 1; k < starts.length; k++) assert.ok((starts[k] as number) - (starts[k - 1] as number) >= 8_600, `capture ${k + 1} came ${(starts[k] as number) - (starts[k - 1] as number)} ms after the one before`);
  assert.equal(CAPTURE_SPACING_MS, 8_600);
});

// The requests themselves, as archive.org's docs describe them (December 2026).

test("checkAvailability: only a status-200 capture counts as saved; an error, a 5xx or a timeout throws", async () => {
  const seen: string[] = [];
  const answer = (body: unknown, status = 200) => async (url: string) => {
    seen.push(url);
    return typeof body === "string" ? new Response(body, { status }) : json(body, status);
  };
  const closest = (status: string) => ({ archived_snapshots: { closest: { available: true, url: `http://web.archive.org/web/20160101000000/${A}`, timestamp: "20160101000000", status } } });

  assert.deepEqual(await checkAvailability(A, answer(closest("200"))), {
    archived: true,
    snapshotUrl: `https://web.archive.org/web/20160101000000/${A}`,
    status: "200",
    timestamp: "20160101000000",
  });
  assert.equal(seen[0], `https://archive.org/wayback/available?url=${encodeURIComponent(A)}`);
  await checkAvailability(`${A}?id=1&b=2`, answer(closest("200")), { timestamp: "20161021" });
  assert.equal(seen[1], `https://archive.org/wayback/available?url=${encodeURIComponent(`${A}?id=1&b=2`)}&timestamp=20161021`);

  // A capture of a 404 or a redirect is no copy of the story.
  assert.deepEqual(await checkAvailability(A, answer(closest("404"))), { archived: false, status: "404", timestamp: "20160101000000" });
  assert.deepEqual(await checkAvailability(A, answer(closest("302"))), { archived: false, status: "302", timestamp: "20160101000000" });
  assert.deepEqual(await checkAvailability(A, answer({ archived_snapshots: {} })), { archived: false });

  await assert.rejects(checkAvailability(A, answer({ error: "backend unavailable", archived_snapshots: {} })), /availability API.*backend unavailable/);
  // archive.org's own errors are an object (Archive #3 to #9, December 2026): its code and message are read and printed.
  const refused = { archived_snapshots: {}, error: { code: "upstream_error", message: "query failed with status_code=403" } };
  await assert.rejects(checkAvailability(A, answer(refused), { timestamp: "20240906" }), (error: unknown) => {
    assert.ok(error instanceof AvailabilityError);
    assert.equal(error.message, "availability API: upstream_error (query failed with status_code=403)");
    assert.deepEqual([error.code, error.refused], ["upstream_error", true]);
    return true;
  });
  const timeout = { archived_snapshots: {}, error: { code: "timeout", message: "client timeout at 5.0 seconds" } };
  await assert.rejects(checkAvailability(A, answer(timeout)), (error: unknown) => error instanceof AvailabilityError && !error.refused && error.message === "availability API: timeout (client timeout at 5.0 seconds)");
  const upstream500 = { archived_snapshots: {}, error: { code: "upstream_error", message: "query failed with status_code=500" } };
  await assert.rejects(checkAvailability(A, answer(upstream500)), (error: unknown) => error instanceof AvailabilityError && !error.refused, "only a 403 is a refusal");
  const hostile = { error: { code: "bad code\n::error::x", message: `line\u0000break ${"y".repeat(500)}` } };
  await assert.rejects(checkAvailability(A, answer(hostile)), (error: unknown) => {
    assert.ok(error instanceof AvailabilityError);
    assert.equal(error.code, "unknown");
    assert.match(error.message, /^availability API: unknown \(line break y+\)$/);
    assert.ok(error.message.length <= 240, `${error.message.length} characters`);
    return true;
  });
  await assert.rejects(checkAvailability(A, answer("Service Unavailable", 503)), /availability API: HTTP 503/);
  await assert.rejects(checkAvailability(A, answer("<html>busy</html>")), /availability API: not JSON/);
  await assert.rejects(checkAvailability(A, answer({ unexpected: true })), /availability API: no archived_snapshots/);
  await assert.rejects(checkAvailability(A, answer("Too Many Requests", 429)), WaybackBusy);
  await assert.rejects(
    checkAvailability(A, async () => {
      throw new Error("archive.org: The operation was aborted due to timeout (timed out) after 3 tries");
    }),
    /timed out/,
  );
  await assert.rejects(checkAvailability(A, answer(closest("200")), { timestamp: "2016-10-21" }), /timestamp/);
});

test("submitCapture POSTs the link to Save Page Now with the keys; pollCapture reads the job's status", async () => {
  const seen: { url: string; init: RequestInit | undefined }[] = [];
  const reply = (body: unknown, status = 200) => async (url: string, init?: RequestInit) => {
    seen.push({ url, init });
    return typeof body === "string" ? new Response(body, { status }) : json(body, status);
  };
  const link = "https://example.com/a?b=1&c=2,3";
  assert.deepEqual(await submitCapture(link, KEYS, reply({ url: link, job_id: "spn2-abc" })), { jobId: "spn2-abc" });
  const sent = seen[0];
  assert.equal(sent?.url, "https://web.archive.org/save");
  assert.equal(sent?.init?.method, "POST");
  const headers = new Headers(sent?.init?.headers);
  assert.equal(headers.get("authorization"), "LOW test-access:test-secret");
  assert.equal(headers.get("accept"), "application/json");
  assert.equal(headers.get("content-type"), "application/x-www-form-urlencoded");
  assert.equal(new URLSearchParams(String(sent?.init?.body)).get("url"), link);

  await assert.rejects(submitCapture(link, KEYS, reply("slow down", 429)), WaybackBusy);
  await assert.rejects(submitCapture(link, KEYS, reply({ message: "bad keys" }, 401)), KeysRefused);
  await assert.rejects(submitCapture(link, KEYS, reply("<html>502</html>", 502)), /Save Page Now: HTTP 502/);
  const refused = await submitCapture(link, KEYS, reply({ status: "error", status_ext: "error:user-session-limit", message: "You have already reached the limit of active sessions." })).catch((e: unknown) => e);
  assert.ok(refused instanceof CaptureRefused);
  assert.equal(refused.statusExt, "error:user-session-limit");
  await assert.rejects(submitCapture(link, KEYS, reply({ message: "hello" })), /no job id: hello/);

  assert.deepEqual(await pollCapture("spn2 abc", KEYS, reply({ status: "pending", job_id: "spn2 abc", resources: [] })), { status: "pending" });
  assert.equal(seen.at(-1)?.url, "https://web.archive.org/save/status/spn2%20abc");
  assert.equal(new Headers(seen.at(-1)?.init?.headers).get("authorization"), "LOW test-access:test-secret");
  assert.deepEqual(await pollCapture("j", KEYS, reply({ status: "success", job_id: "j", original_url: link, timestamp: "20261203101500", duration_sec: 6.2 })), {
    status: "success",
    timestamp: "20261203101500",
    finalUrl: link,
  });
  assert.deepEqual(await pollCapture("j", KEYS, reply({ status: "success", job_id: "j", original_url: 42, timestamp: "20261203101500" })), { status: "success", timestamp: "20261203101500" }, "no page named");
  assert.equal((await pollCapture("j", KEYS, reply({ status: "success", original_url: "https://a.example.com/x\u0007\n", timestamp: "20261203101500" }))).finalUrl, "https://a.example.com/x");
  assert.deepEqual(await pollCapture("j", KEYS, reply({ status: "error", status_ext: "error:not-found", message: "Live page is not available: 404", exception: "x" })), {
    status: "error",
    statusExt: "error:not-found",
    message: "Live page is not available: 404",
  });
  await assert.rejects(pollCapture("j", KEYS, reply("no", 429)), WaybackBusy);
  await assert.rejects(pollCapture("j", KEYS, reply({ status: "queued?" })), /unexpected status/);
});

test("toArchiveStatus: success is Y, a blocked site is B, anything else is N", () => {
  assert.equal(toArchiveStatus({ status: "success", timestamp: "20261203101500" }), "Y");
  assert.equal(toArchiveStatus({ status: "error", statusExt: "error:blocked" }), "B");
  assert.equal(toArchiveStatus({ status: "error", statusExt: "error:blocked-url" }), "B");
  for (const statusExt of ["error:not-found", "error:no-access", "error:invalid-url-syntax", "error:soft-time-limit-exceeded", "error:something-new"]) {
    assert.equal(toArchiveStatus({ status: "error", statusExt }), "N", statusExt);
  }
  assert.equal(toArchiveStatus({ status: "pending" }), "N");
  assert.equal(toArchiveStatus({ status: "success" }), "N", "a success without a timestamp has no copy to link to");
});

// The run.

test("a copy the Wayback Machine already has is used, with no capture", async () => {
  const c = clock();
  const old = incident("20240607-a0a0a0", "2024-06-07", [{ url: A }]);
  const dir = dataDir([old]);
  const { http, calls } = fakeWayback(c, {
    available: () => ({ archived_snapshots: { closest: { available: true, url: `http://web.archive.org/web/20240608010203/${A}`, timestamp: "20240608010203", status: "200" } } }),
  });
  const report = await archivePending(dir, KEYS, { maxPerRun: 10, http, now: c.now, sleep: c.sleep });
  assert.equal(report.saved, 1);
  assert.deepEqual(
    calls.map((x) => x.kind),
    ["available"],
  );
  assert.deepEqual(read(dir, old).sources[0]?.archive, { status: "Y", url: `https://web.archive.org/web/20240608010203/${A}`, checked: "2026-12-03T10:00:00Z" });
});

test("which sources are due: never tried first, new stories before CS1's; Y never again; B and E a month after their check, N a week", async () => {
  const now = START;
  const daysAgo = (n: number) => new Date(now - n * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  assert.equal(isDue(undefined, now), true);
  assert.equal(isDue({ status: "N" }, now), true, "CS1's N, never tried here");
  assert.equal(isDue({ status: "B" }, now), true, "CS1's B, never tried here");
  assert.equal(isDue({ status: "Y" }, now), false);
  assert.equal(isDue({ status: "Y", url: `https://web.archive.org/web/20260101000000/${A}`, checked: daysAgo(400) }, now), false);
  for (const status of ["B", "E"] as const) {
    assert.equal(isDue({ status, checked: daysAgo(29) }, now), false, `${status} checked 29 days ago`);
    assert.equal(isDue({ status, checked: daysAgo(30) }, now), true, `${status} checked 30 days ago`);
  }
  assert.equal(isDue({ status: "N", checked: daysAgo(6) }, now), false, "N checked 6 days ago");
  assert.equal(isDue({ status: "N", checked: daysAgo(7) }, now), true, "N checked 7 days ago");
  assert.equal(isDue({ status: "N", checked: "2026-11-01" }, now), true, "a bare date counts from midnight UTC");

  const c = clock();
  const incidents = [
    incident("cs1-0001", "2020-11-17", [{ url: "https://cs1.example.com/n", archive: { status: "N" } }]),
    incident("cs1-0002", "2019-05-01", [{ url: "https://cs1.example.com/y", archive: { status: "Y" } }, { url: "https://cs1.example.com/alt" }]),
    incident("cs1-0003", "2018-01-01", [{ url: "https://cs1.example.com/e", archive: { status: "E", checked: daysAgo(40) } }]),
    incident("cs1-0004", "2018-01-02", [{ url: "https://cs1.example.com/b", archive: { status: "B", checked: daysAgo(10) } }]),
    incident("20261130-b0b0b0", "2026-11-30", [{ url: "https://new.example.com/older" }]),
    incident("20261202-c0c0c0", "2026-12-02", [{ url: "https://new.example.com/newer" }, { title: "A headline without a link" }]),
    incident("20250101-d0d0d0", "2025-01-01", [{ url: "https://new.example.com/n", archive: { status: "N", checked: daysAgo(8) } }]),
    incident("cs1-0005", "2017-01-01", [{ url: "https://cs1.example.com/merged" }], { status: "merged", merged_into: "cs1-0001" }),
  ];
  const dir = dataDir(incidents);
  const { http, calls } = fakeWayback(c);
  const report = await archivePending(dir, KEYS, { maxPerRun: 5, http, now: c.now, sleep: c.sleep });
  assert.equal(report.due, 6);
  assert.equal(report.checked, 5);
  assert.deepEqual(
    calls.filter((x) => x.kind === "available").map((x) => new URL(x.url).searchParams.get("url")),
    ["https://new.example.com/newer", "https://new.example.com/older", "https://cs1.example.com/n", "https://cs1.example.com/alt", "https://cs1.example.com/e"],
  );
  // The sixth, N checked 8 days ago, waits for the next run; B checked 10 days ago and every Y aren't due.
  assert.deepEqual(read(dir, incidents[6] as Incident).sources[0]?.archive, { status: "N", checked: daysAgo(8) });
});

test("an answer about the page sets checked; no answer leaves the source as it was, and three in a row stop the run", async () => {
  const c = clock();
  const notFound = incident("20261202-a3a3a3", "2026-12-02", [{ url: A }]);
  const dir = dataDir([notFound]);
  const gone = fakeWayback(c, { status: () => ({ status: "error", status_ext: "error:not-found", message: "Live page is not available: 404" }) });
  const r1 = await archivePending(dir, KEYS, { maxPerRun: 10, http: gone.http, now: c.now, sleep: c.sleep });
  assert.deepEqual([r1.checked, r1.failed, r1.stoppedEarly], [1, 1, false]);
  assert.deepEqual(read(dir, notFound).sources[0]?.archive, { status: "N", checked: "2026-12-03T10:00:05Z" });

  // Four sites: a silent link holds off its own site's other links, so three in a row are three sites.
  const d = clock();
  const four = dataDir(["20261202-a4a4a4", "20261202-a5a5a5", "20261202-a6a6a6", "20261202-a7a7a7"].map((id, k) => incident(id, "2026-12-02", [{ url: `https://site${k}.example.com/outage` }])));
  const before = files(four);
  const down = fakeWayback(d, { submit: () => new Response("<html>Service Unavailable</html>", { status: 503 }) });
  const r2 = await archivePending(four, KEYS, { maxPerRun: 10, http: down.http, now: d.now, sleep: d.sleep });
  assert.deepEqual([r2.checked, r2.failed, r2.stoppedEarly], [3, 3, true]);
  assert.match(r2.stopped ?? "", /isn't answering/);
  assert.deepEqual(files(four), before);

  // A job still pending after three minutes, and SPN2's own trouble (error:no-browsers-available), aren't answers either.
  const e = clock();
  const slow = fakeWayback(e, { status: (jobId) => (jobId === "job-1" ? { status: "pending" } : { status: "error", status_ext: "error:no-browsers-available" }) });
  const two = dataDir([incident("20261202-a8a8a8", "2026-12-02", [{ url: A }]), incident("20261201-a9a9a9", "2026-12-01", [{ url: B }])]);
  const untouched = files(two);
  const r3 = await archivePending(two, KEYS, { maxPerRun: 10, http: slow.http, now: e.now, sleep: e.sleep });
  assert.deepEqual([r3.checked, r3.failed, r3.stoppedEarly], [2, 2, false]);
  assert.deepEqual(files(two), untouched);
  const polls = slow.calls.filter((x) => x.kind === "status" && x.url.endsWith("job-1"));
  assert.ok(polls.length >= 30 && polls.length <= 40, `${polls.length} polls of the pending job`);
});

test("refused keys stop the run at once", async () => {
  const c = clock();
  const dir = dataDir([incident("20261202-b4b4b4", "2026-12-02", [{ url: A }]), incident("20261201-b5b5b5", "2026-12-01", [{ url: B }])]);
  const { http, calls } = fakeWayback(c, { submit: () => json({ message: "Unauthorized" }, 401) });
  const report = await archivePending(dir, KEYS, { maxPerRun: 10, http, now: c.now, sleep: c.sleep });
  assert.equal(report.stoppedEarly, true);
  assert.equal(report.fatal, true);
  assert.equal(calls.filter((x) => x.kind === "save").length, 1);
});

test("a link several incidents cite is tried once, and each of them gets the answer", async () => {
  const c = clock();
  const one = incident("20261202-c4c4c4", "2026-12-02", [{ url: A }]);
  const two = incident("20261202-c5c5c5", "2026-12-02", [{ url: B }, { url: A }]);
  const dir = dataDir([one, two]);
  const { http, calls } = fakeWayback(c);
  const report = await archivePending(dir, KEYS, { maxPerRun: 1, http, now: c.now, sleep: c.sleep });
  assert.equal(calls.filter((x) => x.kind === "save").length, 1);
  assert.equal(report.checked, 2);
  assert.equal(report.saved, 2);
  assert.equal(read(dir, one).sources[0]?.archive?.status, "Y");
  assert.equal(read(dir, two).sources[1]?.archive?.status, "Y");
  assert.equal(read(dir, two).sources[0]?.archive, undefined, "maxPerRun 1: B waits for the next run");
});

test("archive rows' results go to data/overrides/archive.csv, so the migration rebuilds the same files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "oo-archive-cs1-"));
  const geocodes = join(dir, "geocode.csv");
  writeFileSync(geocodes, "city,region,country,lat,lon,precision,note\n");
  const migrate = () =>
    migrateCs1({
      csvPath: here("./fixtures/cs1-30.csv"),
      dataDir: dir,
      referenceDir,
      geonamesDir: here("./fixtures/geonames-cs1-30/"),
      overridesPath: geocodes,
      archivePath: join(dir, "overrides", "archive.csv"),
      reportPath: join(dir, "migration-report.md"),
    });
  await migrate();
  const c = clock();
  const { http } = fakeWayback(c, {
    status: (jobId) => (jobId === "job-2" ? { status: "error", status_ext: "error:blocked" } : jobId === "job-3" ? { status: "error", status_ext: "error:not-found" } : undefined),
  });
  const report = await archivePending(dir, KEYS, { maxPerRun: 4, http, now: c.now, sleep: c.sleep });
  assert.deepEqual([report.saved, report.blocked, report.failed], [2, 1, 1]);
  const lines = parseArchiveCsv(readFileSync(join(dir, "overrides", "archive.csv"), "utf8"));
  assert.equal(lines.length, 4);
  assert.deepEqual(
    lines.map((l) => l.status).sort(),
    ["B", "N", "Y", "Y"],
  );
  const after = files(dir);
  await migrate();
  assert.deepEqual(files(dir), after, "the migration applies archive.csv, so the run's results stay");
  assert.deepEqual(validateIncidents(dir, referenceDir).errors, []);
});

test("archive.csv: one form, quoted where a link needs it; a bad line is refused, naming its line", () => {
  const header = "cs1_row,url,status,timestamp,checked\n";
  const comma = "https://news.google.com/newspapers?nid=1356&pg=7101,1814800&hl=en";
  const text = `${header}12,https://b.example.com/x,N,,2026-12-03T10:00:05Z\n3,"${comma}",Y,20261203100000,2026-12-03T10:00:00Z\n`;
  const lines = parseArchiveCsv(text);
  assert.deepEqual(lines[1], { row: 3, url: comma, status: "Y", timestamp: "20261203100000", checked: "2026-12-03T10:00:00Z" });
  assert.equal(formatArchiveCsv(lines), `${header}3,"${comma}",Y,20261203100000,2026-12-03T10:00:00Z\n12,https://b.example.com/x,N,,2026-12-03T10:00:05Z\n`);
  assert.deepEqual(parseArchiveCsv(formatArchiveCsv(lines)), [lines[1], lines[0]]);
  assert.deepEqual(lineOf(3, comma, { status: "Y", url: `https://web.archive.org/web/20261203100000/${comma}`, checked: "2026-12-03T10:00:00Z" }), lines[1]);
  assert.throws(() => lineOf(3, comma, { status: "Y", url: "https://elsewhere.example.com/", checked: "2026-12-03T10:00:00Z" }), /snapshot link/);

  const bad = (line: string) => () => parseArchiveCsv(`${header}${line}\n`);
  assert.throws(() => parseArchiveCsv("cs1_row,url\n"), /header must be cs1_row,url,status,timestamp,checked/);
  assert.throws(bad("0,https://a.example.com/,N,,2026-12-03T10:00:00Z"), /line 2: cs1_row/);
  assert.throws(bad("1,javascript:alert(1),N,,2026-12-03T10:00:00Z"), /line 2: url/);
  assert.throws(bad("1,https://a.example.com/,R,,2026-12-03T10:00:00Z"), /line 2: status must be Y, B, E or N/);
  assert.throws(bad("1,https://a.example.com/,Y,,2026-12-03T10:00:00Z"), /line 2: timestamp/);
  assert.throws(bad("1,https://a.example.com/,N,20261203100000,2026-12-03T10:00:00Z"), /line 2: timestamp/);
  assert.throws(bad("1,https://a.example.com/,N,,2026-02-30T10:00:00Z"), /line 2: checked/);
  assert.throws(bad("1,https://a.example.com/,N,,2026-02-31T25:61:61Z"), /line 2: checked/, "named, not a RangeError from toISOString");
  assert.throws(bad("1,https://a.example.com/,N,,2026-12-03"), /line 2: checked/);
  assert.throws(bad("1,https://a.example.com/,N,"), /line 2: expected 5 columns/);
  assert.throws(() => parseArchiveCsv(`${header}1,https://a.example.com/,N,,2026-12-03T10:00:00Z\n1,https://a.example.com/,B,,2026-12-03T11:00:00Z\n`), /line 3: row 1 already has a line/);

  const draft = { cs1_row: 3, sources: [{ url: "https://a.example.com/", archive: { status: "N" as const } }] };
  assert.deepEqual(applyArchiveLines(draft, parseArchiveCsv(`${header}3,https://a.example.com/,B,,2026-12-03T10:00:00Z\n`)).sources[0]?.archive, { status: "B", checked: "2026-12-03T10:00:00Z" });
  assert.throws(() => applyArchiveLines(draft, parseArchiveCsv(`${header}3,https://gone.example.com/,B,,2026-12-03T10:00:00Z\n`)), /row 3 has no source https:\/\/gone\.example\.com\//);
});

test("npm run archive needs both keys, and fails when no source got an answer", async () => {
  const printed: string[] = [];
  const print = (line: string) => printed.push(line);
  const c = clock();
  const dir = dataDir([incident("20261202-d4d4d4", "2026-12-02", [{ url: A }])]);
  assert.equal(await archiveCli([], { dataDir: dir, env: { IA_ACCESS_KEY: "test-access" }, print, http: fakeWayback(c).http, now: c.now, sleep: c.sleep }), 1);
  assert.match(printed.join("\n"), /IA_ACCESS_KEY and IA_SECRET_KEY/);
  await assert.rejects(archiveCli(["--max", "0"], { dataDir: dir, env: { IA_ACCESS_KEY: "test-access", IA_SECRET_KEY: "test-secret" }, print, http: fakeWayback(c).http }), /--max/);

  printed.length = 0;
  const busy = fakeWayback(c, { submit: () => new Response("Too Many Requests", { status: 429 }) });
  assert.equal(await archiveCli(["--max", "5"], { dataDir: dir, env: { IA_ACCESS_KEY: "test-access", IA_SECRET_KEY: "test-secret" }, print, http: busy.http, now: c.now, sleep: c.sleep }), 1);
  assert.match(printed.join("\n"), /Stopped early: .*429/);
  assert.doesNotMatch(printed.join("\n"), /test-secret/, "the keys are never printed");

  printed.length = 0;
  assert.equal(await archiveCli(["--max", "5"], { dataDir: dir, env: { IA_ACCESS_KEY: "test-access", IA_SECRET_KEY: "test-secret" }, print, http: fakeWayback(c).http, now: c.now, sleep: c.sleep }), 0);
  assert.match(printed.join("\n"), /^Y 20261202-d4d4d4 /m);
  assert.match(printed.join("\n"), /1 saved, 0 blocked, 0 excluded, 0 not saved/);
});

// From the review of T4.3 (3 December): redirects, #! links, silent sites, SPN2's own errors, failed lookups, and
// new stories' retries.

test("a capture a redirect took elsewhere is a copy only when it is the story: the front page, a section or a page without the headline's words is N", async () => {
  // SPN2's docs: original_url "contains the final URL after following potential redirects".
  const squirrel = "Squirrel knocks out power in Landis";
  // The link itself, give or take its scheme, a leading www., m. or amp., trailing slashes, an amp segment or
  // parameter, tracking parameters, the order of its query and the case of its path.
  assert.equal(sameStory(A, `http://www.${A.slice("https://".length)}/`), true);
  assert.equal(sameStory("https://m.wsbtv.com/news/local/outage-123", "https://www.wsbtv.com/news/local/outage-123"), true, "the mobile site's own page");
  assert.equal(sameStory("https://www.wavy.com/news/local-news/squirrel-outage/amp/", "https://www.wavy.com/news/local-news/squirrel-outage/"), true, "an AMP page's canonical");
  assert.equal(sameStory("https://patch.com/amp/31234/landis/squirrel", "https://patch.com/31234/landis/squirrel"), true);
  assert.equal(sameStory("https://a.example.com/story?amp=1", "https://a.example.com/story"), true);
  assert.equal(sameStory("https://a.example.com/story?id=1&utm_source=x", "https://a.example.com/story?id=1"), true, "a tracking parameter dropped");
  assert.equal(sameStory("https://a.example.com/story?b=2&a=1", "https://a.example.com/story?a=1&b=2"), true, "the same query, in another order");
  assert.equal(sameStory("https://a.example.com/News/Story-1", "https://a.example.com/news/story-1"), true, "the case of its path");
  assert.equal(sameStory("https://www.ksl.com/article/50123", "https://www.ksl.com/article/50123/squirrel-causes-outage"), true, "the story's slug added");
  // Elsewhere, the story's own page only when its path carries the headline's words.
  assert.equal(sameStory("https://salisburypost.com/?p=598775", "https://www.salisburypost.com/2023/04/06/landis-experiences-power-outages/", "Landis experiences power outages"), true, "a WordPress short link's permalink");
  assert.equal(sameStory("https://www.mysuncoast.com/2021/03/18/story/", "https://www.wwsb.com/2021/03/18/squirrel-knocks-out-power-in-landis/", squirrel), true, "a site that moved, with the story");
  assert.equal(sameStory("https://www.abc6.com/?p=445505", "https://www.abc6.com/", squirrel), false, "a dead story sent to the front page");
  assert.equal(sameStory("https://www.ksl.com/news/2017/squirrel-landis", "https://www.ksl.com/news/", squirrel), false, "a section above the link");
  assert.equal(sameStory("https://www.ksl.com/article/50123", "https://www.ksl.com/article/501234"), false, "not at a segment boundary, and no headline words");
  assert.equal(sameStory("https://a.example.com/story?id=1", "https://a.example.com/story?id=2", squirrel), false, "another story's query");
  assert.equal(sameStory("https://a.example.com/story/123", "https://b.example.com/", squirrel), false, "another site's front page");
  assert.equal(sameStory("https://a.example.com/story/123", "https://b.example.com/other/9", squirrel), false, "another site, without the story's words");
  assert.equal(sameStory("https://news.yahoo.com/squirrel-landis-123.html", "https://consent.yahoo.com/v2/collectConsent?sessionId=3_cc", squirrel), false, "a consent page");
  assert.equal(sameStory("https://a.example.com/x?p=1", "https://a.example.com/news/landis/", squirrel), false, "one of the headline's words is a town page, not the story");
  assert.equal(sameStory("https://a.example.com/story", "not a link"), false);
  // Headline words count only inside a slug (three words or more): a section's, a town's, a tag's or a search's
  // segment mostly has one or two, though it may hold two of the headline's words; three-word ones follow below.
  const fortCollins = "http://www.coloradoan.com/story/news/local/fort-collins/2016/05/25/power-outage-southwest-fort-collins/84893838/";
  assert.equal(sameStory(fortCollins, "https://www.coloradoan.com/news/local/fort-collins/", "Hourslong power outage affects 1,500 in southwest Fort Collins"), false, "the town's section");
  assert.equal(sameStory("http://www.thestarpress.com/story/news/local/2016/02/01/outage/79635932/", "https://www.thestarpress.com/news/local/delaware-county/", "4,000-plus without power in Delaware Co."), false, "a county's section, for a one-word headline");
  // A town's or a tag's page can have a segment of three words: the incident's own place words (and county, city…)
  // can't make the match alone, and nor can a one-word headline's word; a slug most of whose words are the headline's can.
  const whiteRiver = "Squirrel kills power to downtown White River Junction";
  const vermont = ["White River Junction", "VT"];
  assert.equal(sameStory("https://dailyuv.com/news/881236", "https://dailyuv.com/towns/white-river-junction/", whiteRiver, vermont), false, "a three-word town's page");
  assert.equal(sameStory("https://dailyuv.com/news/881236", "https://dailyuv.com/news/squirrel-kills-power-downtown-white-river-junction/", whiteRiver, vermont), true, "the story's slug, the town in it");
  assert.equal(sameStory("https://www.abc6.com/?p=445505", "https://www.abc6.com/tag/east-providence-police/", "Goose Causes Power Outages In East Providence", ["East Providence", "RI"]), false, "a tag holding the town's name");
  assert.equal(sameStory("https://a.example.com/?p=1", "https://a.example.com/topics/san-luis-obispo-county/", "Outage hits San Luis Obispo County", ["San Luis Obispo", "CA"]), false, "a county's page");
  const delaware = "4,000-plus without power in Delaware Co.";
  const starPress = "http://www.thestarpress.com/story/news/local/2016/01/09/4000-plus-without-power-delaware-co/78554902/";
  assert.equal(sameStory(starPress, "https://www.thestarpress.com/news/delaware-county-government/", delaware, ["Muncie", "IN"]), false, "a one-word headline's word alone");
  assert.equal(sameStory(starPress, "https://www.thestarpress.com/story/news/local/2016/01/09/4000-plus-without-power-in-delaware-county/78554902/", delaware, ["Muncie", "IN"]), true, "its own slug, renamed: most of its words are the headline's");
  const eastProvidence = "An animal is to blame for citywide power outages in East Providence";
  assert.equal(sameStory("https://www.abc6.com/?p=2956621", "https://www.abc6.com/tag/east-providence/", eastProvidence), false, "a tag page");
  assert.equal(sameStory("https://a.example.com/?p=1", "https://a.example.com/news/east-providence/", "Goose causes power outages in East Providence"), false, "a two-word town's page");
  assert.equal(sameStory("https://a.example.com/?p=1", "https://a.example.com/search/squirrel%20landis/", squirrel), false, "a search page");
  assert.equal(sameStory("https://news.yahoo.com/squirrel-landis-123.html", "https://www.yahoo.com/news/squirrel-knocks-out-power-landis-123.html", squirrel), true, "a story moved within its site, slug and all");
  assert.equal(sameStory("https://www.nzherald.co.nz/story/123", "https://www.nzherald.co.nz/nz/squirrel-knocks-out-power-in-landis/ABCDEF123/", squirrel), true, "a slug before an id");
  // A site that moved host with the same address: twitter.com to x.com, mobile.abc.net.au to www.abc.net.au.
  assert.equal(sameStory("https://twitter.com/AEPOhio/status/871383725870809088", "https://x.com/AEPOhio/status/871383725870809088"), true);
  assert.equal(sameStory("https://twitter.com/AEPOhio/status/871383725870809088", "https://x.com/i/flow/login"), false, "a login page instead");
  assert.equal(sameStory("http://mobile.abc.net.au/news/2016-01-07/possum-blackout/7072624", "https://www.abc.net.au/news/2016-01-07/possum-blackout/7072624"), true);
  // A redirector link (Google's url?…&url=, a site's targetUrl=) is judged by its target.
  const target = "https://www.wsfa.com/story/30123456/squirrel-cuts-power-to-thousands/";
  assert.equal(sameStory(`https://www.google.com/url?sa=t&url=${encodeURIComponent(target)}&usg=AFQ`, target, "Squirrel cuts power to thousands"), true);
  assert.equal(sameStory(`http://m.wsfa.com/wsfa/site?targetUrl=${encodeURIComponent("http://www.wsfa.com/story/555/owl-outage")}`, "http://www.wsfa.com/story/555/owl-outage"), true);
  assert.equal(sameStory(`https://www.google.com/url?url=${encodeURIComponent(target)}`, "https://www.wsfa.com/"), false, "its target gone to the front page");

  const c = clock();
  const moved = incident("20261202-aa11aa", "2026-12-02", [{ url: "https://www.abc6.com/?p=445505", title: squirrel }]);
  const slug = incident("20261201-aa22aa", "2026-12-01", [{ url: "https://www.ksl.com/article/50123" }]);
  const short = incident("20261130-aa44aa", "2026-11-30", [{ url: "https://salisburypost.com/?p=598775", title: "Landis experiences power outages" }]);
  // The incident's place reaches the check: a story gone to its town's page, the town's name three words long.
  const town = incident("20261129-aa55aa", "2026-11-29", [{ url: "https://dailyuv.com/news/881236" }], {
    title: "Squirrel kills power to downtown White River Junction",
    place: { city: "White River Junction", region: "VT", country: "US" },
  });
  const dir = dataDir([moved, slug, short, town]);
  const finals: Record<string, string> = {
    "job-1": "https://www.abc6.com/",
    "job-2": "https://www.ksl.com/article/50123/squirrel-causes-outage",
    "job-3": "https://www.salisburypost.com/2023/04/06/landis-experiences-power-outages/",
    "job-4": "https://dailyuv.com/towns/white-river-junction/",
  };
  const { http } = fakeWayback(c, { status: (jobId) => ({ status: "success", job_id: jobId, original_url: finals[jobId], timestamp: "20261203100000" }) });
  const report = await archivePending(dir, KEYS, { maxPerRun: 10, http, now: c.now, sleep: c.sleep });
  assert.deepEqual([report.saved, report.failed, report.unanswered], [2, 2, 0]);
  assert.equal(read(dir, town).sources[0]?.archive?.status, "N", "its town's page");
  const n = read(dir, moved).sources[0]?.archive;
  assert.equal(n?.status, "N", "never a Y that opens the front page");
  assert.ok(n?.checked);
  assert.equal(read(dir, slug).sources[0]?.archive?.status, "Y");
  assert.equal(read(dir, short).sources[0]?.archive?.url, "https://web.archive.org/web/20261203100000/https://salisburypost.com/?p=598775", "the copy of the link, which replays its redirect to the story");

  // An answer that names no page can't be checked: no answer, and the source stays as it was.
  const d = clock();
  const unnamed = dataDir([incident("20261202-aa33aa", "2026-12-02", [{ url: A }])]);
  const before = files(unnamed);
  const quiet = fakeWayback(d, { status: (jobId) => ({ status: "success", job_id: jobId, timestamp: "20261203100000" }) });
  const r2 = await archivePending(unnamed, KEYS, { maxPerRun: 10, http: quiet.http, now: d.now, sleep: d.sleep });
  assert.deepEqual([r2.saved, r2.unanswered], [0, 1]);
  assert.deepEqual(files(unnamed), before);
});

test("a #! link is never tried: the Wayback Machine would copy the site's front page", async () => {
  const c = clock();
  const bang = incident("cs1-2066", "2014-03-01", [{ url: "http://m.nbc12.com/#!/newsDetail/24026577", archive: { status: "B" } }, { url: "https://www.nbc12.com/story/24026577/squirrel" }]);
  const dir = dataDir([bang]);
  const { http, calls } = fakeWayback(c);
  const report = await archivePending(dir, KEYS, { maxPerRun: 10, http, now: c.now, sleep: c.sleep });
  assert.equal(report.due, 1);
  assert.ok(calls.every((x) => !x.url.includes("newsDetail") && !String(x.init?.body ?? "").includes("newsDetail")));
  assert.deepEqual(read(dir, bang).sources[0]?.archive, { status: "B" }, "it keeps CS1's code");
  assert.equal(read(dir, bang).sources[1]?.archive?.status, "Y");
});

test("a link that gets no answer holds off its site's other links for the run: three silent links in a row are three sites", async () => {
  const c = clock();
  const twitter = (n: number) => incident(`20261202-bb${n}${n}bb`, "2026-12-02", [{ url: `https://twitter.example.com/status/${n}` }]);
  const other = incident("20261201-bb44bb", "2026-12-01", [{ url: B }]);
  const dir = dataDir([twitter(1), twitter(2), twitter(3), other]);
  // Save Page Now's limit on one site's bandwidth says nothing about these pages.
  const capped = (url: string) => (url.includes("twitter.example.com") ? json({ status: "error", status_ext: "error:max-daily-bandwidth-host", message: "Too much from this host today." }) : undefined);
  const { http, calls } = fakeWayback(c, { submit: capped });
  const report = await archivePending(dir, KEYS, { maxPerRun: 2, http, now: c.now, sleep: c.sleep });
  assert.deepEqual(report, { checked: 2, saved: 1, blocked: 0, excluded: 0, failed: 1, unanswered: 1, silent: 0, skipped: 2, stoppedEarly: false, due: 4 }, "the held-off links use up neither maxPerRun nor the silent count");
  assert.equal(calls.filter((x) => x.kind === "save").length, 2);
  assert.equal(read(dir, other).sources[0]?.archive?.status, "Y");
});

test("SPN2's own proxy error is no answer about the page; a page too slow for its browser is N", async () => {
  const c = clock();
  const proxied = incident("20261202-cc11cc", "2026-12-02", [{ url: A }]);
  const heavy = incident("20261201-cc22cc", "2026-12-01", [{ url: B }]);
  const dir = dataDir([proxied, heavy]);
  const { http } = fakeWayback(c, {
    status: (jobId) => (jobId === "job-1" ? { status: "error", status_ext: "error:proxy-error", message: "SPN back-end proxy error" } : { status: "error", status_ext: "error:browsing-timeout", message: "Headless browser timed out" }),
  });
  const report = await archivePending(dir, KEYS, { maxPerRun: 10, http, now: c.now, sleep: c.sleep });
  assert.deepEqual([report.unanswered, report.failed], [1, 2]);
  assert.equal(read(dir, proxied).sources[0]?.archive, undefined, "left as it was: tried on the next run");
  assert.equal(read(dir, heavy).sources[0]?.archive?.status, "N");
});

test("a failed availability lookup is no answer: no capture, the source left for the next run, its site held off", async () => {
  const c = clock();
  const dir = dataDir([incident("20261202-dd11dd", "2026-12-02", [{ url: A }]), incident("20261202-dd22dd", "2026-12-02", [{ url: `${A}-2` }]), incident("20261201-dd33dd", "2026-12-01", [{ url: B }])]);
  const { http, calls } = fakeWayback(c, { available: (url) => (url.startsWith("https://news.example.com/") ? new Response("Internal Server Error", { status: 500 }) : undefined) });
  const report = await archivePending(dir, KEYS, { maxPerRun: 10, http, now: c.now, sleep: c.sleep });
  assert.deepEqual([report.checked, report.unanswered, report.skipped, report.saved], [2, 1, 1, 1]);
  assert.deepEqual(
    calls.filter((x) => x.kind === "save").map((x) => new URLSearchParams(String(x.init?.body)).get("url")),
    [B],
    "no capture for the link whose lookup failed",
  );

  // The summary names both reasons a site is held off, not a refusal it never made.
  const d = clock();
  const printed: string[] = [];
  const again = dataDir([incident("20261202-dd44dd", "2026-12-02", [{ url: A }]), incident("20261202-dd55dd", "2026-12-02", [{ url: `${A}-2` }])]);
  const failing = fakeWayback(d, { available: () => new Response("Internal Server Error", { status: 500 }) });
  await archiveCli([], { dataDir: again, env: { IA_ACCESS_KEY: "test-access", IA_SECRET_KEY: "test-secret" }, print: (l) => printed.push(l), http: failing.http, now: d.now, sleep: d.sleep });
  assert.match(printed.findLast((l) => l.startsWith("Checked")) ?? "", /; 1 skipped after a refusal or no answer earlier in this run, tried again next run\.$/);
});

// Archive #3 to #9 (5 to 8 December 2026): the same three links led every run, the availability API answered each with
// {"code": "upstream_error", "message": "query failed with status_code=403"}, and three of those stopped the run.

const apiError = (code: string, message: string) => ({ archived_snapshots: {}, error: { code, message } });
const REFUSED = apiError("upstream_error", "query failed with status_code=403");
const TIMED_OUT = apiError("timeout", "client timeout at 5.0 seconds");
const BAD_GATEWAY = () => new Response("Bad Gateway", { status: 502 });
const ENV = { IA_ACCESS_KEY: "a", IA_SECRET_KEY: "s" };
/** The links looked up, in order, by their host's first word. */
const lookedUp = (calls: Call[]) => calls.filter((x) => x.kind === "available").map((x) => new URL(new URL(x.url).searchParams.get("url") as string).hostname.split(".")[0] as string);
const count = (calls: Call[], kind: Call["kind"]) => calls.filter((x) => x.kind === kind).length;
/** CS1 rows on sites of their own, newest first: host1, host2… */
const rows = (n: number) => Array.from({ length: n }, (_, k) => incident(`cs1-${String(k + 1).padStart(4, "0")}`, `${2020 - Math.floor(k / 12)}-${String(12 - (k % 12)).padStart(2, "0")}-01`, [{ url: `https://host${k + 1}.example.com/story` }]));
/** New stories on sites of their own, newest first: new1, new2… */
const stories = (n: number) => Array.from({ length: n }, (_, k) => incident(`202611${String(28 - k).padStart(2, "0")}-${String(k + 1).padStart(6, "a")}`, `2026-11-${String(28 - k).padStart(2, "0")}`, [{ url: `https://new${k + 1}.example.com/story` }]));

test("a link whose lookup archive.org refuses (upstream_error, 403) is E, with no capture, once the control lookup works", async () => {
  const c = clock();
  const excluded = [
    incident("cs1-0200", "2017-09-06", [{ url: "https://wbir.example.com/news/squirrel-outage", archive: { status: "E" } }]),
    incident("cs1-0210", "2016-08-06", [{ url: "https://tennessean.example.com/news/squirrel-outage", archive: { status: "N" } }]),
    incident("20260806-abcabc", "2026-08-06", [{ url: "https://wkyc.example.com/news/squirrel-outage" }]),
  ];
  const after = incident("cs1-0300", "2015-01-01", [{ url: "https://katu.example.com/news/squirrel-outage" }]);
  const dir = dataDir([...excluded, after]);
  const available = (url: string) => (/wbir|wkyc|tennessean/.test(url) ? REFUSED : found("20150102030405"));
  const first = fakeWayback(c, { available });
  const printed: string[] = [];
  const report = await archivePending(dir, KEYS, { maxPerRun: 10, http: first.http, now: c.now, sleep: c.sleep, print: (l) => printed.push(l) });
  assert.deepEqual([report.checked, report.saved, report.excluded, report.blocked, report.failed, report.stoppedEarly], [4, 1, 3, 0, 0, false], printed.join("\n"));
  assert.equal(count(first.calls, "save"), 0, "no capture: readers couldn't open its copy");
  assert.equal(count(first.calls, "control"), 3, "the control is asked before each E");
  assert.equal(count(first.calls, "available"), 3 * 3 + 1, "and the link twice more");
  assert.equal(new URL(first.calls.find((x) => x.kind === "control")?.url as string).search, "?url=https%3A%2F%2Fexample.com%2F&timestamp=20200101");
  for (const i of excluded) {
    const archive = read(dir, i).sources[0]?.archive;
    assert.deepEqual(Object.keys(archive ?? {}).sort(), ["checked", "status"], "no snapshot link");
    assert.equal(archive?.status, "E");
  }
  assert.match(printed.find((l) => l.includes("wbir")) ?? "", /^E cs1-0200 .* \(archive\.org refuses lookups of it: availability API: upstream_error \(query failed with status_code=403\)\)$/);
  // The archive rows' lines are in the overrides file, which reads back and gives a migration the same answer.
  const lines = parseArchiveCsv(readFileSync(join(dir, "overrides", "archive.csv"), "utf8"));
  assert.deepEqual(lines.filter((l) => l.status === "E").map((l) => l.row), [200, 210]);
  assert.deepEqual(applyArchiveLines({ cs1_row: 200, sources: [{ url: "https://wbir.example.com/news/squirrel-outage", archive: { status: "E" } }] }, lines).sources[0]?.archive, read(dir, excluded[0] as Incident).sources[0]?.archive);

  // A mistake corrects itself: due again a month later, and a lookup that then works is used.
  await c.sleep(29 * 86_400_000);
  assert.equal((await archivePending(dir, KEYS, { maxPerRun: 10, http: fakeWayback(c).http, now: c.now, sleep: c.sleep })).due, 0);
  await c.sleep(86_400_000);
  const again = await archivePending(dir, KEYS, { maxPerRun: 10, http: fakeWayback(c, { available: () => found("20170907000000") }).http, now: c.now, sleep: c.sleep });
  assert.deepEqual([again.due, again.saved], [3, 3]);
});

test("a refused lookup while the control fails too is archive.org down: nothing is written, the run stops and exits 1", async () => {
  // A general 403, archive.org's own timeouts, a 5xx, no capture of the control found, and the runner refused (HTTP 403).
  const controls = [() => REFUSED, () => TIMED_OUT, BAD_GATEWAY, () => ({ archived_snapshots: {} }), () => new Response("Forbidden", { status: 403 })];
  for (const control of controls) {
    const c = clock();
    const dir = dataDir([incident("cs1-0001", "2020-01-01", [{ url: "https://wbir.example.com/a", archive: { status: "N" } }]), ...stories(3)]);
    const before = files(dir);
    const { http, calls } = fakeWayback(c, { available: () => REFUSED, control });
    const printed: string[] = [];
    assert.equal(await archiveCli([], { dataDir: dir, env: ENV, print: (l) => printed.push(l), http, now: c.now, sleep: c.sleep }), 1, printed.join("\n"));
    assert.deepEqual([count(calls, "available"), count(calls, "control"), count(calls, "save")], [1, 3, 0], "one link, the control three times, no capture");
    assert.match(printed.join("\n"), /Stopped early: archive\.org's lookups aren't working: .*status_code=403.*; the control lookup of https:\/\/example\.com\/ failed 3 times/);
    assert.deepEqual(files(dir), before);
  }
  // The control timing out once or twice isn't an outage (example.com's did, on 9 December 2026); its 429 is a 429.
  const c = clock();
  const dir = dataDir([incident("cs1-0001", "2020-01-01", [{ url: "https://wbir.example.com/a" }])]);
  let asked = 0;
  const flaky = fakeWayback(c, { available: () => REFUSED, control: () => (++asked < 3 ? TIMED_OUT : found("20200101231047")) });
  assert.equal((await archivePending(dir, KEYS, { maxPerRun: 5, http: flaky.http, now: c.now, sleep: c.sleep })).excluded, 1);
  const busyDir = dataDir([incident("cs1-0001", "2020-01-01", [{ url: "https://wbir.example.com/a" }])]);
  const busy = fakeWayback(c, { available: () => REFUSED, control: () => new Response("slow down", { status: 429 }) });
  const stopped = await archivePending(busyDir, KEYS, { maxPerRun: 5, http: busy.http, now: c.now, sleep: c.sleep });
  assert.match(stopped.stopped ?? "", /429/);
  assert.equal(count(busy.calls, "control"), 1, "a 429 isn't asked again");
});

test("a link refused once isn't E: a copy found on another try is used, and one found without a copy waits for the next run", async () => {
  // archive.org's index refusing some lookups at random, the control's among them, would otherwise cost each link a month.
  const answers: [unknown[], string | undefined][] = [
    [[REFUSED, found("20200101000000")], "Y"],
    [[REFUSED, REFUSED, found("20200101000000")], "Y"],
    [[REFUSED, { archived_snapshots: {} }], undefined],
    [[REFUSED, REFUSED, TIMED_OUT], undefined],
    [[REFUSED, BAD_GATEWAY()], undefined],
    [[REFUSED, REFUSED, REFUSED], "E"],
  ];
  for (const [replies, status] of answers) {
    const c = clock();
    const row = rows(1);
    const dir = dataDir(row);
    const left = [...replies];
    const { http, calls } = fakeWayback(c, { available: () => left.shift() });
    const report = await archivePending(dir, KEYS, { maxPerRun: 5, http, now: c.now, sleep: c.sleep });
    assert.equal(read(dir, row[0] as Incident).sources[0]?.archive?.status, status, JSON.stringify(report));
    assert.deepEqual([count(calls, "available"), count(calls, "save")], [replies.length, 0]);
    assert.equal(report.unanswered, status ? 0 : 1);
  }
});

test("a link refused, then met with silence, isn't silence: archive.org had just answered, so three such links don't stop the run", async () => {
  const c = clock();
  const dir = dataDir(rows(4));
  const asked = new Map<string, number>();
  const { http } = fakeWayback(c, { available: (url) => (asked.set(url, (asked.get(url) ?? 0) + 1).get(url) === 1 ? REFUSED : BAD_GATEWAY()) });
  const report = await archivePending(dir, KEYS, { maxPerRun: 10, http, now: c.now, sleep: c.sleep });
  assert.deepEqual([report.checked, report.unanswered, report.silent, report.excluded, report.stoppedEarly], [4, 4, 0, 0, false]);
});

test("a refused link isn't looked up again once the run's time is up", async () => {
  const c = clock();
  const dir = dataDir(rows(1));
  // Each lookup takes 31 s; no link may start after 60 s.
  const { http, calls } = fakeWayback(c, { available: () => (void c.sleep(31_000), REFUSED) });
  const report = await archivePending(dir, KEYS, { maxPerRun: 5, http, now: c.now, sleep: c.sleep, deadline: c.now() + 60_000 });
  assert.deepEqual([count(calls, "available"), report.excluded, report.unanswered], [2, 0, 1]);
});

test("no control lookup starts once the run's time is up, and its tries stop there: no answer, not broken lookups", async () => {
  // The first lookup is refused only after the deadline: the control isn't asked at all.
  const c = clock();
  const late = fakeWayback(c, { available: () => (void c.sleep(31_000), REFUSED) });
  const first = await archivePending(dataDir(rows(1)), KEYS, { maxPerRun: 5, http: late.http, now: c.now, sleep: c.sleep, deadline: c.now() + 20_000 });
  assert.deepEqual([count(late.calls, "control"), first.unanswered, first.excluded, first.down], [0, 1, 0, undefined]);
  // The control's first try times out past the deadline: its other two aren't made, and nothing is taken as broken.
  const d = clock();
  const slow = fakeWayback(d, { available: () => REFUSED, control: () => (void d.sleep(31_000), TIMED_OUT) });
  const second = await archivePending(dataDir(rows(1)), KEYS, { maxPerRun: 5, http: slow.http, now: d.now, sleep: d.sleep, deadline: d.now() + 20_000 });
  assert.deepEqual([count(slow.calls, "control"), second.unanswered, second.down, second.stoppedEarly], [1, 1, undefined, false]);
});

test("a general refusal that starts partway through a run writes no E", async () => {
  const c = clock();
  const dir = dataDir(rows(4));
  // host1 is refused while lookups work; from host2 on, every lookup is, the control's too.
  let broken = false;
  const { http } = fakeWayback(c, { available: (url) => ((broken ||= url.includes("host2.")), REFUSED), control: () => (broken ? REFUSED : found("20200101231047")) });
  const report = await archivePending(dir, KEYS, { maxPerRun: 10, http, now: c.now, sleep: c.sleep });
  assert.deepEqual([report.checked, report.excluded, report.unanswered, report.down], [2, 1, 1, true]);
});

test("another error from the availability API is no answer about the page: the source waits, its site is held off, and it never counts as silence", async () => {
  const c = clock();
  const slow = [0, 1, 2, 3].map((k) => incident(`2026120${k + 1}-ee${k}0ee`, `2026-12-0${k + 1}`, [{ url: `https://slow${k}.example.com/outage` }]));
  const sameSite = incident("20261130-ee90ee", "2026-11-30", [{ url: "https://slow3.example.com/other-outage" }]);
  const fine = incident("20261129-ee99ee", "2026-11-29", [{ url: B }]);
  const dir = dataDir([...slow, sameSite, fine]);
  const before = files(dir);
  const { http, calls } = fakeWayback(c, { available: (url) => (url.includes("slow") ? TIMED_OUT : undefined) });
  const printed: string[] = [];
  assert.equal(await archiveCli([], { dataDir: dir, env: ENV, print: (l) => printed.push(l), http, now: c.now, sleep: c.sleep }), 0, "a source got an answer");
  assert.equal(printed.some((l) => l.startsWith("Stopped early")), false, printed.join("\n"));
  assert.equal(count(calls, "control"), 1, "asked at the run's first error only: nothing is written on these");
  assert.match(printed.join("\n"), /slow0\.example\.com\/outage: no answer \(the availability lookup failed \(availability API: timeout \(client timeout at 5\.0 seconds\)\)\); tried again next run/);
  assert.match(printed.join("\n"), /slow3\.example\.com\/other-outage: skipped, slow3\.example\.com got no answer earlier in this run/);
  assert.match(printed.findLast((l) => l.startsWith("Checked")) ?? "", /^Checked 5: 1 saved, 0 blocked, 0 excluded, 4 not saved \(4 without an answer, tried again next run\); 1 skipped/);
  assert.equal(read(dir, fine).sources[0]?.archive?.status, "Y");
  const left = files(dir);
  for (const i of [...slow, sameSite]) assert.equal(left[incidentPath(i).split("/").join(sep)], before[incidentPath(i).split("/").join(sep)]);
});

test("a run whose every lookup gets an error: red when it is an outage, or ten sources went unanswered; green when a link or two is stuck", async () => {
  const run = async (n: number, control?: () => unknown) => {
    const c = clock();
    const dir = dataDir(rows(n));
    const before = files(dir);
    const { http, calls } = fakeWayback(c, { available: () => TIMED_OUT, ...(control ? { control } : {}) });
    const code = await archiveCli([], { dataDir: dir, env: ENV, print: () => undefined, http, now: c.now, sleep: c.sleep });
    assert.deepEqual(files(dir), before);
    return [code, count(calls, "available")];
  };
  assert.deepEqual(await run(12, () => TIMED_OUT), [1, 1], "the control fails too: an outage that answers in JSON");
  assert.deepEqual(await run(12), [1, 12], "the control works, but twelve links got nothing");
  assert.deepEqual(await run(2), [0, 2], "two links whose lookup keeps timing out must not turn every run red");
});

test("a 429 inside the API's own error stops the run as an HTTP 429 does", async () => {
  const c = clock();
  const { http, calls } = fakeWayback(c, { available: () => apiError("upstream_error", "query failed with status_code=429") });
  const report = await archivePending(dataDir(rows(4)), KEYS, { maxPerRun: 10, http, now: c.now, sleep: c.sleep });
  assert.match(report.stopped ?? "", /429/);
  assert.equal(calls.length, 1, "no control lookup either: archive.org asked for fewer requests");
});

test("Save Page Now's own error, or a capture still pending, isn't silence: neither counts toward three in a row", async () => {
  const answers: { status?: (jobId: string, poll: number) => unknown; submit?: () => Response }[] = [
    { status: () => ({ status: "error", status_ext: "error:cannot-fetch", message: "Cannot fetch" }) },
    { status: () => ({ status: "error", message: "a reason without a code" }) },
    { status: () => ({ status: "pending" }) },
    { submit: () => json({ status: "error", status_ext: "error:job-failed", message: "no" }) },
    { submit: () => json({ message: "You can't do that" }, 400) },
  ];
  for (const answer of answers) {
    const c = clock();
    const dir = dataDir(rows(5));
    const before = files(dir);
    const { http } = fakeWayback(c, answer);
    const report = await archivePending(dir, KEYS, { maxPerRun: 10, http, now: c.now, sleep: c.sleep });
    assert.deepEqual([report.checked, report.unanswered, report.silent, report.stoppedEarly], [5, 5, 0, false], JSON.stringify(report));
    assert.deepEqual(files(dir), before);
  }
  // A job whose every look fails with a 5xx is silence.
  const c = clock();
  const { http } = fakeWayback(c, { status: BAD_GATEWAY });
  const report = await archivePending(dataDir(rows(5)), KEYS, { maxPerRun: 10, http, now: c.now, sleep: c.sleep });
  assert.deepEqual([report.checked, report.silent, report.stoppedEarly], [3, 3, true]);
});

test("real silence still stops the run: three links in a row without any answer, an error answer between them breaking the row", async () => {
  const c = clock();
  const { http, calls } = fakeWayback(c, { available: (url) => (url.includes("host2.") ? TIMED_OUT : BAD_GATEWAY()) });
  const report = await archivePending(dataDir(rows(7)), KEYS, { maxPerRun: 10, http, now: c.now, sleep: c.sleep });
  assert.equal(report.stoppedEarly, true);
  assert.match(report.stopped ?? "", /isn't answering: 3 links in a row/);
  assert.deepEqual(lookedUp(calls), ["host1", "host2", "host3", "host4", "host5"]);
});

test("three silent new stories can't keep a run from the backlog: the rest of the new stories wait, the backlog is tried", async () => {
  for (const turn of [undefined, 1, 2, 3, 4]) {
    const c = clock();
    const fresh = stories(3);
    const backlog = rows(4);
    const dir = dataDir([...fresh, ...backlog]);
    const { http } = fakeWayback(c, { submit: (url) => (url.includes("//new") ? new Response("down", { status: 503 }) : undefined) });
    const printed: string[] = [];
    assert.equal(await archiveCli(turn ? ["--turn", String(turn)] : [], { dataDir: dir, env: ENV, print: (l) => printed.push(l), http, now: c.now, sleep: c.sleep }), 0, printed.join("\n"));
    assert.deepEqual(backlog.map((i) => read(dir, i).sources[0]?.archive?.status), ["Y", "Y", "Y", "Y"], printed.join("\n"));
  }
  // With archive.org really down, the backlog's first three stop it; a fourth new story isn't tried.
  const c = clock();
  const { http, calls } = fakeWayback(c, { available: BAD_GATEWAY });
  const report = await archivePending(dataDir([...stories(4), ...rows(5)]), KEYS, { maxPerRun: 10, http, now: c.now, sleep: c.sleep });
  assert.deepEqual(lookedUp(calls), ["new1", "new2", "new3", "host1", "host2", "host3"]);
  assert.deepEqual([report.checked, report.skipped, report.stoppedEarly], [6, 1, true]);
});

test("the three in a row that end the new stories are any three with a new story among them, the last of them an older link", async () => {
  const c = clock();
  const dir = dataDir([...stories(4), ...rows(3)]);
  // new1 and new2 answer; new3, new4 and host1 get nothing; host2 and host3 answer.
  const { http } = fakeWayback(c, { available: (url) => (/new[34]\.|host1\./.test(url) ? BAD_GATEWAY() : found("20200101000000")) });
  const report = await archivePending(dir, KEYS, { maxPerRun: 10, http, now: c.now, sleep: c.sleep });
  assert.deepEqual([report.checked, report.saved, report.stoppedEarly], [7, 4, false]);
});

test("once the older links are all tried, three silent links with a new story among them stop the run, as the rule says", async () => {
  const c = clock();
  const dir = dataDir([...stories(10), ...rows(1)]);
  const { http } = fakeWayback(c, { available: (url) => (/new[567]\./.test(url) ? BAD_GATEWAY() : found("20200101000000")) });
  const report = await archivePending(dir, KEYS, { maxPerRun: 20, http, now: c.now, sleep: c.sleep });
  assert.deepEqual([report.checked, report.silent, report.skipped, report.stoppedEarly], [8, 3, 0, true]);
  assert.match(report.stopped ?? "", /isn't answering: 3 links in a row/);
});

test("a held-off site's older links don't cost the backlog its share: the next older link takes the slot", async () => {
  const c = clock();
  // Four older links on one site that refuses Save Page Now, then two on sites of their own.
  const refusing = [1, 2, 3, 4].map((k) => incident(`cs1-00${k}0`, `2020-0${9 - k}-01`, [{ url: `https://busy.example.com/story-${k}` }]));
  const others = rows(2).map((i, k) => ({ ...i, id: `cs1-01${k}0`, cs1_row: 100 + k * 10, date: `2019-0${2 - k}-01` }));
  const dir = dataDir([...stories(20), ...refusing, ...others]);
  const busy = (url: string) => (url.includes("busy.example.com") ? json({ status: "error", status_ext: "error:too-many-requests", message: "The site refuses" }) : undefined);
  const { http, calls } = fakeWayback(c, { submit: busy });
  await archivePending(dir, KEYS, { maxPerRun: 10, http, now: c.now, sleep: c.sleep });
  assert.deepEqual(lookedUp(calls).map((h) => h.slice(0, 1)).join(""), "nnnnbnnnnh", "the held-off site's other links skipped, host1 tried in their place");
});

test("three silent links at the head of a backlog that fits in one run don't stop every run before the rest", async () => {
  const c = clock();
  const backlog = rows(12);
  const dir = dataDir(backlog);
  const silent = (url: string) => /host[123]\./.test(url);
  const saved = () => backlog.filter((i) => read(dir, i).sources[0]?.archive?.status === "Y").length;
  // Without a turn, the order is the list's own, and the three stop the run at once.
  await archivePending(dir, KEYS, { maxPerRun: 50, http: fakeWayback(c, { available: (u) => (silent(u) ? BAD_GATEWAY() : found("20200101000000")) }).http, now: c.now, sleep: c.sleep });
  assert.equal(saved(), 0);
  for (let turn = 10; turn < 13; turn++) {
    const { http } = fakeWayback(c, { available: (u) => (silent(u) ? BAD_GATEWAY() : found("20200101000000")) });
    await archivePending(dir, KEYS, { maxPerRun: 50, http, now: c.now, sleep: c.sleep, turn });
  }
  assert.equal(saved(), 9, "every link but the three silent ones, within three runs");
});

test("--turn shuffles the list, new stories still first, and a fifth of a run stays the backlog's however many new stories wait", async () => {
  const c = clock();
  const looked = async (dir: string, maxPerRun: number, turn?: number) => {
    const { http, calls } = fakeWayback(c, { available: () => TIMED_OUT });
    await archivePending(dir, KEYS, { maxPerRun, http, now: c.now, sleep: c.sleep, ...(turn === undefined ? {} : { turn }) });
    return lookedUp(calls);
  };
  const dir = dataDir([...stories(2), ...rows(6)]);
  assert.deepEqual(await looked(dir, 4), ["new1", "new2", "host1", "host2"], "no turn: the list's own order");
  const turns = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map((turn) => looked(dir, 4, turn)));
  for (const t of turns) assert.deepEqual([t.length, t.slice(0, 2).sort()], [4, ["new1", "new2"]], "the new stories first, in any order");
  assert.equal(new Set(turns.map((t) => t[0])).size, 2, "the new stories change places too");
  assert.equal(new Set(turns.flatMap((t) => t.slice(2))).size, 6, "eight runs reach the whole backlog, though nothing in it ever answers");
  assert.deepEqual(await looked(dir, 4, 3), turns[2], "one turn, one order");

  const crowded = await looked(dataDir([...stories(20), ...rows(6)]), 10, 1);
  assert.deepEqual(crowded.map((h) => h.slice(0, 1)).join(""), "nnnnhnnnnh", "one older link after every four new ones, so a time limit can't cost the older links their share");

  const printed: string[] = [];
  await archiveCli(["--max", "3", "--turn", "1"], { dataDir: dir, env: ENV, print: (l) => printed.push(l), http: fakeWayback(c, { available: () => TIMED_OUT }).http, now: c.now, sleep: c.sleep });
  assert.equal(printed[0], "8 source(s) due (8 link(s)); this run tries at most 3, in turn 1's order.");
  assert.throws(() => parseArchiveArgs(["--turn", "x"]), /--turn needs a whole number/);
  assert.deepEqual(parseArchiveArgs(["--turn", "12"]), { max: 50, turn: 12 });
});

test("an N is tried again a week after its check, not before, a new story's too; B and E wait a month", async () => {
  const day = 86_400_000;
  const checked = "2026-12-03T10:00:05Z";
  const week = Date.parse(checked) + 7 * day;
  assert.deepEqual(RETRY_AFTER_MS, { B: 30 * day, E: 30 * day, N: 7 * day });
  assert.equal(isDue({ status: "N", checked }, Date.parse("2026-12-03T16:47:00Z")), false, "not on the next run");
  assert.equal(isDue({ status: "N", checked }, week - 1_000), false, "not a second before the week is up");
  assert.equal(isDue({ status: "N", checked }, week), true, "a week after its check");
  for (const status of ["B", "E"] as const) {
    assert.equal(isDue({ status, checked }, week), false, `${status}: not a week on`);
    assert.equal(isDue({ status, checked }, Date.parse(checked) + 30 * day), true, `${status}: a month after its check`);
  }

  // A story approved this morning whose page failed: the next run leaves its N, and the first run a week on tries it.
  const c = clock();
  const fresh = incident("20261203-ee11ee", "2026-12-03", [{ url: A }], { added: "2026-12-03T09:00:00Z" });
  const row = incident("cs1-0007", "2020-01-01", [{ url: "https://cs1.example.com/never" }]);
  const dir = dataDir([fresh, row]);
  const failing = fakeWayback(c, { status: () => ({ status: "error", status_ext: "error:service-unavailable", message: "The site answered 503" }) });
  await archivePending(dir, KEYS, { maxPerRun: 1, http: failing.http, now: c.now, sleep: c.sleep });
  const first = read(dir, fresh).sources[0]?.archive;
  assert.equal(first?.status, "N");
  await c.sleep(6 * 3_600_000);
  const next = await archivePending(dir, KEYS, { maxPerRun: 1, http: fakeWayback(c).http, now: c.now, sleep: c.sleep });
  assert.equal(next.due, 1, "the next run: only the archive row is due");
  assert.equal(read(dir, row).sources[0]?.archive?.status, "Y");
  assert.deepEqual(read(dir, fresh).sources[0]?.archive, first, "the new story's N waits its week");
  await c.sleep(Date.parse(first?.checked as string) + 7 * day - 60_000 - c.now());
  const early = await archivePending(dir, KEYS, { maxPerRun: 1, http: fakeWayback(c).http, now: c.now, sleep: c.sleep });
  assert.equal(early.due, 0, "a minute before the week is up");
  await c.sleep(60_000);
  const weekOn = await archivePending(dir, KEYS, { maxPerRun: 1, http: fakeWayback(c).http, now: c.now, sleep: c.sleep });
  assert.equal(weekOn.due, 1);
  assert.equal(read(dir, fresh).sources[0]?.archive?.status, "Y", "a week on, tried again and saved");
});

// From Archive #27 and #34 (18 and 21 December 2026): a run that met an archive.org outage, or a runner without a
// network, failed with nothing saved, and its public annotation couldn't say why. A run now waits and tries again
// within its time; an outage that outlasts that is a warning until archiving has had no answer for a day; and the
// run writes its cause, in fixed words, for the workflow's annotation.

const MINUTE = 60_000;
const HOUR = 3_600_000;
/** A Y checked `hoursAgo` before START: archiving's last answer. */
const answeredBefore = (hoursAgo: number) =>
  incident("cs1-0900", "2019-01-01", [{ url: "https://saved.example.com/story", archive: { status: "Y", url: "https://web.archive.org/web/20190101000000/https://saved.example.com/story", checked: new Date(START - hoursAgo * HOUR).toISOString().replace(/\.\d{3}Z$/, "Z") } }]);
/** archiveCli with a result file: its exit code, the result's one line and what it printed. */
async function cli(dir: string, http: WaybackHttp, c: ReturnType<typeof clock>, argv: string[] = ["--max-minutes", "40"], env: Record<string, string> = ENV) {
  const result = join(mkdtempSync(join(tmpdir(), "oo-archive-result-")), "result.txt");
  const printed: string[] = [];
  const code = await archiveCli([...argv, "--result", result], { dataDir: dir, env, print: (l) => printed.push(l), http, now: c.now, sleep: c.sleep });
  return { code, line: readFileSync(result, "utf8"), printed: printed.join("\n") };
}
const RESULT = /^cause=(ok|keys-missing|keys-refused|lookups-down|no-answer|busy) level=(ok|warning|error) tries=\d{1,3} checked=\d{1,6} answered=\d{1,6} captured=\d{1,6} unanswered=\d{1,6} busy=(yes|no) quiet_hours=(\d{1,6}|none)\n$/;

test("archive.org down, then up again within the run: the run waits, tries again and passes", async () => {
  const c = clock();
  const row = rows(1);
  const dir = dataDir([...row, answeredBefore(2)]);
  // Down for the first 4 minutes: every lookup and the control time out.
  const up = () => c.now() >= START + 4 * MINUTE;
  const { http, calls } = fakeWayback(c, { available: () => (up() ? found("20200101000000") : TIMED_OUT), control: () => (up() ? found("20200101231047") : TIMED_OUT) });
  const run = await cli(dir, http, c);
  assert.equal(run.code, 0, run.printed);
  assert.match(run.line, RESULT);
  assert.equal(run.line, "cause=ok level=ok tries=2 checked=1 answered=1 captured=0 unanswered=0 busy=no quiet_hours=none\n");
  assert.equal(read(dir, row[0] as Incident).sources[0]?.archive?.status, "Y");
  assert.deepEqual(calls.filter((x) => x.kind === "available").map((x) => (x.at - START) / MINUTE), [0, 5], "the second try five minutes on");
  assert.match(run.printed, /archive\.org's lookups weren't working; trying again in 5 minutes \(try 2\)/);
});

test("archive.org silent, then answering again within the run: the run passes", async () => {
  const c = clock();
  const dir = dataDir([...rows(3), answeredBefore(2)]);
  const up = () => c.now() >= START + 4 * MINUTE;
  const { http } = fakeWayback(c, { available: () => (up() ? found("20200101000000") : BAD_GATEWAY()) });
  const run = await cli(dir, http, c);
  assert.equal(run.code, 0, run.printed);
  assert.equal(run.line, "cause=ok level=ok tries=2 checked=3 answered=3 captured=0 unanswered=0 busy=no quiet_hours=none\n");
  assert.match(run.printed, /no source got an answer; trying again in 5 minutes \(try 2\)/);
});

test("down through every try, with an answer two hours ago: a warning, and the run passes", async () => {
  const c = clock();
  const dir = dataDir([...rows(1), answeredBefore(2)]);
  const before = files(dir);
  const { http, calls } = fakeWayback(c, { available: () => TIMED_OUT, control: () => TIMED_OUT });
  const run = await cli(dir, http, c);
  assert.equal(run.code, 0, run.printed);
  // Tries at 0, 5, 15 and 30 minutes; a fifth, 15 minutes on, wouldn't leave a minute before the 40.
  assert.equal(run.line, "cause=lookups-down level=warning tries=4 checked=1 answered=0 captured=0 unanswered=1 busy=no quiet_hours=2\n");
  assert.deepEqual(calls.filter((x) => x.kind === "available").map((x) => (x.at - START) / MINUTE), [0, 5, 15, 30]);
  assert.equal(count(calls, "control"), 4 * 3);
  assert.deepEqual(files(dir), before, "nothing written");
});

test("down through every try, with archiving's last answer over 24 hours old: the run fails", async () => {
  const c = clock();
  const dir = dataDir([...rows(1), answeredBefore(25)]);
  const run = await cli(dir, fakeWayback(c, { available: () => TIMED_OUT, control: () => TIMED_OUT }).http, c);
  assert.equal(run.code, 1);
  assert.equal(run.line, "cause=lookups-down level=error tries=4 checked=1 answered=0 captured=0 unanswered=1 busy=no quiet_hours=25\n");
  // 23 hours is still a warning.
  const d = clock();
  const early = await cli(dataDir([...rows(1), answeredBefore(23)]), fakeWayback(d, { available: () => TIMED_OUT, control: () => TIMED_OUT }).http, d);
  assert.deepEqual([early.code, /level=warning/.test(early.line)], [0, true]);
});

test("after a quiet spell with nothing due, a first outage counts from when its source became due, not from the last answer", async () => {
  // The last answer was five days ago; a story published an hour ago is the only source due.
  const c = clock();
  const fresh = incident("20261203-ff11ff", "2026-12-03", [{ url: A }], { added: new Date(START - HOUR).toISOString().replace(/\.\d{3}Z$/, "Z") });
  const run = await cli(dataDir([fresh, answeredBefore(5 * 24)]), fakeWayback(c, { available: () => TIMED_OUT, control: () => TIMED_OUT }).http, c);
  assert.equal(run.code, 0, run.printed);
  assert.match(run.line, /^cause=lookups-down level=warning .* quiet_hours=1\n$/);
  // An N that became due two hours ago (checked 7 days and 2 hours back) counts from then.
  const d = clock();
  const n = incident("cs1-0901", "2019-02-01", [{ url: "https://retry.example.com/story", archive: { status: "N", checked: new Date(START - 7 * 24 * HOUR - 2 * HOUR).toISOString().replace(/\.\d{3}Z$/, "Z") } }]);
  const retry = await cli(dataDir([n]), fakeWayback(d, { available: () => TIMED_OUT, control: () => TIMED_OUT }).http, d);
  assert.match(retry.line, /level=warning .* quiet_hours=2\n$/);
  // A backlog never tried has been due all along: the last answer, 30 hours ago, decides.
  const e = clock();
  const backlog = await cli(dataDir([...rows(1), answeredBefore(30)]), fakeWayback(e, { available: () => TIMED_OUT, control: () => TIMED_OUT }).http, e);
  assert.match(backlog.line, /level=error .* quiet_hours=30\n$/);
});

test("refused keys fail the run at once, with no second try; missing keys too", async () => {
  const c = clock();
  const dir = dataDir([...rows(1), answeredBefore(1)]);
  const { http, calls } = fakeWayback(c, { submit: () => new Response("Unauthorized", { status: 401 }) });
  const run = await cli(dir, http, c);
  assert.equal(run.code, 1);
  assert.equal(run.line, "cause=keys-refused level=error tries=1 checked=1 answered=0 captured=0 unanswered=1 busy=no quiet_hours=none\n");
  assert.equal(count(calls, "save"), 1);
  assert.ok(c.now() - START < MINUTE, "no wait");
  const missing = await cli(dir, http, c, ["--max-minutes", "40"], { IA_ACCESS_KEY: "a" });
  assert.equal(missing.code, 1);
  assert.equal(missing.line, "cause=keys-missing level=error tries=0 checked=0 answered=0 captured=0 unanswered=0 busy=no quiet_hours=none\n");
});

test("archive.org's 429 isn't tried again in the run: a warning while archiving answered within a day, then a failure", async () => {
  const c = clock();
  const busy = () => new Response("Too Many Requests", { status: 429 });
  const recent = fakeWayback(c, { available: busy });
  const run = await cli(dataDir([...rows(2), answeredBefore(3)]), recent.http, c);
  assert.equal(run.code, 0, run.printed);
  assert.equal(run.line, "cause=busy level=warning tries=1 checked=1 answered=0 captured=0 unanswered=1 busy=yes quiet_hours=3\n");
  assert.equal(count(recent.calls, "available"), 1, "asked once: archive.org wants fewer requests");
  const d = clock();
  const old = await cli(dataDir([...rows(2), answeredBefore(26)]), fakeWayback(d, { available: busy }).http, d);
  assert.equal(old.code, 1);
  assert.match(old.line, /^cause=busy level=error .* quiet_hours=26\n$/);
});

test("no wait or try runs past the deadline: each wait ends with a minute left, and no request starts after it", async () => {
  // Each lookup takes 7 minutes, the control's tries too: a try of one link is 28 minutes.
  const c = clock();
  const slow = () => (void c.sleep(7 * MINUTE), TIMED_OUT);
  const waits: [number, number][] = [];
  const sleep = async (ms: number) => {
    if (ms >= MINUTE) waits.push([c.now(), c.now() + ms]);
    await c.sleep(ms);
  };
  const { http, calls } = fakeWayback(c, { available: slow, control: slow });
  // Three links: the second try, cut at 40 minutes with two of them left, stops early, but its lookups-down stays.
  const dir = dataDir([...rows(3), answeredBefore(1)]);
  const result = join(mkdtempSync(join(tmpdir(), "oo-archive-result-")), "result.txt");
  await archiveCli(["--max-minutes", "40", "--result", result], { dataDir: dir, env: ENV, print: () => undefined, http, now: c.now, sleep });
  const deadline = START + 40 * MINUTE;
  for (const [, end] of waits) assert.ok(end + MINUTE <= deadline, `a wait ending ${(end - START) / MINUTE} minutes in`);
  for (const call of calls) assert.ok(call.at < deadline, `a request at ${(call.at - START) / MINUTE} minutes`);
  // The first try ends at 28 minutes; a 5-minute wait leaves 7, so a second try starts at 33.
  assert.deepEqual(waits.map(([start]) => (start - START) / MINUTE), [28]);
  assert.match(readFileSync(result, "utf8"), /^cause=lookups-down level=warning tries=2 /);
  // With 15 minutes, tries at 0 and 5: a third, after 10 more, would start with no minute left.
  const e = clock();
  const short = await cli(dataDir([...rows(1), answeredBefore(1)]), fakeWayback(e, { available: () => TIMED_OUT, control: () => TIMED_OUT }).http, e, ["--max-minutes", "15"]);
  assert.match(short.line, /^cause=lookups-down level=warning tries=2 /);
  // Without --max-minutes, no second try: a run by hand ends when its one try does.
  const d = clock();
  const once = await cli(dataDir([...rows(1), answeredBefore(1)]), fakeWayback(d, { available: () => TIMED_OUT, control: () => TIMED_OUT }).http, d, []);
  assert.match(once.line, /tries=1 /);
});

test("the result file holds only the fixed words and numbers, whatever archive.org says", async () => {
  const c = clock();
  const hostile = apiError("timeout", "::error::owned %0A ::add-mask:: \u001b[31m");
  const run = await cli(dataDir([...rows(12), answeredBefore(1)]), fakeWayback(c, { available: () => hostile }).http, c);
  assert.match(run.line, RESULT);
  assert.match(run.line, /^cause=no-answer level=warning /);
  assert.doesNotMatch(run.line, /owned|::|%0A/);
  // A link or two that archive.org keeps answering with an error is still no failure, and no warning.
  const d = clock();
  const stuck = await cli(dataDir([...rows(2), answeredBefore(30)]), fakeWayback(d, { available: () => TIMED_OUT }).http, d);
  assert.equal(stuck.code, 0);
  assert.equal(stuck.line, "cause=ok level=ok tries=1 checked=2 answered=0 captured=0 unanswered=2 busy=no quiet_hours=none\n");
});

// From the review of card A (21 December 2026).

test("a blip in one try doesn't turn a later try's stuck links into an outage: only a try the deadline cut keeps the earlier cause", async () => {
  // Both links keep timing out, and the last answer is 30 hours old: as one try, a link or two stuck, ok.
  const c = clock();
  let controls = 0;
  const { http } = fakeWayback(c, { available: () => TIMED_OUT, control: () => (++controls <= 3 ? TIMED_OUT : found("20200101231047")) });
  const run = await cli(dataDir([...rows(2), answeredBefore(30)]), http, c);
  assert.equal(run.code, 0, run.printed);
  assert.equal(run.line, "cause=ok level=ok tries=2 checked=2 answered=0 captured=0 unanswered=2 busy=no quiet_hours=none\n");
  // After a silent first try (#27), the same.
  const d = clock();
  let first = true;
  const silentFirst = fakeWayback(d, { available: () => (d.now() < START + MINUTE ? BAD_GATEWAY() : ((first = false), TIMED_OUT)) });
  const again = await cli(dataDir([...rows(3), answeredBefore(30)]), silentFirst.http, d);
  assert.equal(first, false);
  assert.match(again.line, /^cause=ok level=ok tries=2 /);
});

test("a source merged into an old incident became due when the merge updated it, not when the incident was added", async () => {
  const c = clock();
  const old = incident("20261001-ab12cd", "2026-10-01", [
    { url: "https://first.example.com/story", archive: { status: "Y", url: "https://web.archive.org/web/20261001000000/https://first.example.com/story", checked: "2026-10-01T12:00:00Z" } },
    { url: "https://merged.example.com/story" },
  ], { added: "2026-10-01T09:00:00Z", updated: new Date(START - HOUR).toISOString().replace(/\.\d{3}Z$/, "Z") });
  const run = await cli(dataDir([old, answeredBefore(30)]), fakeWayback(c, { available: () => TIMED_OUT, control: () => TIMED_OUT }).http, c);
  assert.equal(run.code, 0, run.printed);
  assert.match(run.line, /^cause=lookups-down level=warning .* quiet_hours=1\n$/);
});

test("the counts are sources, once each: one saved by a capture, one found; a 429 after an answer is ok, and said", async () => {
  const c = clock();
  const capture = await cli(dataDir([...rows(1), answeredBefore(1)]), fakeWayback(c).http, c);
  assert.equal(capture.line, "cause=ok level=ok tries=1 checked=1 answered=1 captured=1 unanswered=0 busy=no quiet_hours=none\n");
  const d = clock();
  let n = 0;
  const busyAfter = fakeWayback(d, { available: () => (++n === 1 ? found("20190101000000") : new Response("Too Many Requests", { status: 429 })) });
  const run = await cli(dataDir([...rows(2), answeredBefore(1)]), busyAfter.http, d);
  assert.equal(run.line, "cause=ok level=ok tries=1 checked=2 answered=1 captured=0 unanswered=1 busy=yes quiet_hours=none\n");
});

// From the delta check of card A's fixes (21 December 2026): what says a try ran out of time.

test("a try whose only link the deadline cuts keeps the earlier try's outage, and fails past 24 hours", async () => {
  // Each lookup and control try takes 7 minutes: try 1 is lookups-down at 28; try 2 starts at 33, and its one lookup
  // ends at 40, when no control may follow (enough): no answer, and the try didn't stop early.
  const c = clock();
  const slow = () => (void c.sleep(7 * MINUTE), TIMED_OUT);
  const run = await cli(dataDir([...rows(1), answeredBefore(30)]), fakeWayback(c, { available: slow, control: slow }).http, c);
  assert.equal(run.code, 1, run.printed);
  assert.match(run.line, /^cause=lookups-down level=error tries=2 checked=1 answered=0 /);
});

test("a later try whose lookups worked isn't the deadline's, though its capture ran to it: the earlier outage isn't kept", async () => {
  // Try 1: each lookup and control try takes 8 minutes, so lookups-down at 32. Try 2 at 37: the lookup answers at once
  // (no copy: lookups work), and the capture stays pending its 3 minutes, to 40.
  const c = clock();
  const early = () => c.now() < START + 33 * MINUTE;
  const { http } = fakeWayback(c, {
    available: () => (early() ? (void c.sleep(8 * MINUTE), TIMED_OUT) : { archived_snapshots: {} }),
    control: () => (early() ? (void c.sleep(8 * MINUTE), TIMED_OUT) : found("20200101231047")),
    status: () => ({ status: "pending" }),
  });
  const run = await cli(dataDir([...rows(1), answeredBefore(30)]), http, c);
  assert.ok(c.now() >= START + 40 * MINUTE, "the capture ran to the deadline");
  assert.equal(run.code, 0, run.printed);
  assert.match(run.line, /^cause=ok level=ok tries=2 /);
});
