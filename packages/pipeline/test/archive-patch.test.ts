// The archive workflow's commit job: what checkArchivePatch lets through, in a throwaway repository.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { incidentPath } from "@oo/schema";
import type { Incident, Source } from "@oo/schema";
import { checkArchivePatch } from "../src/archive/patch-check.ts";
import { stableJson } from "../src/json.ts";
import { sandbox } from "./git-sandbox.ts";

const geo = { lat: 41.25626, lon: -95.94043, precision: "city", source: "geonames" } as const;
function incident(id: string, sources: Source[], extra: Partial<Incident> = {}): Incident {
  const cs1 = id.startsWith("cs1-");
  return {
    id,
    status: "published",
    date: cs1 ? "2020-11-17" : "2026-12-01",
    date_precision: "day",
    title: `Squirrel cuts power (${id})`,
    cause: "animal",
    agent: "squirrel",
    place: { city: "Omaha", region: "NE", country: "US" },
    geo,
    sources,
    origin: cs1 ? "cs1" : "intake",
    ...(cs1 ? { cs1_row: Number(id.slice(4)) } : { added: "2026-12-01T09:00:00Z", updated: "2026-12-01T09:00:00Z", reviewed_by: "Test" }),
    ...extra,
  };
}
const link = (n: number) => `https://news.example.com/story-${n}?id=${n},${n}`;
const snapshot = (url: string) => `https://web.archive.org/web/20261203100000/${url}`;
const CHECKED = "2026-12-03T10:00:05Z";
/** The check's clock in these tests: after every run they make. */
const NOW = Date.parse("2026-12-31T00:00:00Z");
const CSV = "data/overrides/archive.csv";
const HEADER = "cs1_row,url,status,timestamp,checked\n";

function repo() {
  const s = sandbox();
  const dir = join(s.root, "work");
  s.git(s.root, "init", "--quiet", "-b", "main", "work");
  s.git(dir, "config", "user.name", "Test");
  s.git(dir, "config", "user.email", "test@example.com");
  const incidents = new Map<string, Incident>();
  const put = (i: Incident, text = stableJson(i)) => {
    incidents.set(i.id, i);
    s.write(dir, `data/${incidentPath(i)}`, text);
  };
  const commit = (subject: string) => {
    s.git(dir, "add", "--all");
    s.git(dir, "commit", "--quiet", "--allow-empty", "-m", subject);
    return s.git(dir, "rev-parse", "HEAD").trim();
  };
  const check = (from: string, now = NOW) => checkArchivePatch(from, (args) => s.git(dir, ...args), now);
  return { s, dir, put, commit, check, incidents, path: (id: string) => `data/${incidentPath(incidents.get(id) as Incident)}` };
}

/** The base: seven new incidents, two archive rows and some code, before any archive run. */
function based() {
  const r = repo();
  for (let n = 1; n <= 7; n++) r.put(incident(`20261201-aaaaa${n}`, [{ url: link(n), title: `Story ${n}` }], n === 6 ? { sources: [{ url: link(6), archive: { status: "N", checked: "2026-10-01T00:00:00Z" } }] } : {}));
  r.put(incident("cs1-0001", [{ url: link(11), archive: { status: "N" } }, { url: link(12) }]));
  r.put(incident("cs1-0002", [{ url: link(21), archive: { status: "B" } }]));
  r.s.write(r.dir, "packages/pipeline/src/x.ts", "export const x = 1;\n");
  return { ...r, base: r.commit("Base") };
}

const withArchive = (i: Incident, k: number, archive: Source["archive"]): Incident => ({ ...i, sources: i.sources.map((s, j) => (j === k ? { ...s, archive } : s)) });

test("an archive run's commit passes: archive fields only, and archive rows' results in archive.csv", () => {
  const r = based();
  const a1 = r.incidents.get("20261201-aaaaa1") as Incident;
  const cs1 = r.incidents.get("cs1-0001") as Incident;
  r.put(withArchive(a1, 0, { status: "Y", url: snapshot(link(1)), checked: CHECKED }));
  r.put(withArchive(cs1, 0, { status: "B", checked: CHECKED }));
  r.s.write(r.dir, CSV, `${HEADER}1,"${link(11)}",B,,${CHECKED}\n`);
  const good = r.commit("Archive: run 1");
  assert.deepEqual(r.check(r.base), []);

  // The next run: a Y for the alternative link, its line joining the file.
  r.put(withArchive(r.incidents.get("cs1-0001") as Incident, 1, { status: "Y", url: snapshot(link(12)), checked: "2026-12-04T10:00:05Z" }));
  r.s.write(r.dir, CSV, `${HEADER}1,"${link(11)}",B,,${CHECKED}\n1,"${link(12)}",Y,20261203100000,2026-12-04T10:00:05Z\n`);
  r.commit("Archive: run 2");
  assert.deepEqual(r.check(good), []);

  // A line taken away, or a file out of its one form, is refused.
  r.s.write(r.dir, CSV, `${HEADER}1,"${link(12)}",Y,20261203100000,2026-12-04T10:00:05Z\n`);
  r.put(withArchive(r.incidents.get("cs1-0001") as Incident, 0, { status: "B", checked: CHECKED }));
  const dropped = r.commit("Archive: a line removed");
  assert.deepEqual(r.check(good), [`${CSV}: the line for row 1, ${link(11)}, was removed`]);
  r.s.write(r.dir, CSV, `${HEADER}1,"${link(12)}",Y,20261203100000,2026-12-04T10:00:05Z\r\n1,"${link(11)}",B,,${CHECKED}\r\n`);
  r.commit("Archive: out of order");
  assert.deepEqual(r.check(dropped), [`${CSV}: not in its one form (sorted by row, then link; LF line ends)`]);
});

test("anything but an archive result in an incident file is refused, file by file", () => {
  const r = based();
  const at = (id: string) => r.incidents.get(id) as Incident;
  r.put({ ...at("20261201-aaaaa1"), title: "Squirrel cuts power to the whole city" });
  r.put(withArchive({ ...at("20261201-aaaaa2"), updated: "2026-12-03T10:00:05Z" }, 0, { status: "N", checked: CHECKED }));
  r.put(withArchive(at("20261201-aaaaa3"), 0, { status: "Y", url: "https://elsewhere.example.com/copy", checked: CHECKED }));
  r.put(withArchive(at("20261201-aaaaa4"), 0, { status: "B", checked: CHECKED, note: "hello" } as unknown as Source["archive"]));
  r.put(withArchive(at("20261201-aaaaa5"), 0, { status: "R", checked: CHECKED } as unknown as Source["archive"]));
  const six = at("20261201-aaaaa6");
  r.put({ ...six, sources: six.sources.map(({ archive: _, ...s }) => s) });
  const seven = withArchive(at("20261201-aaaaa7"), 0, { status: "N", checked: CHECKED });
  r.put(seven, `${JSON.stringify(seven, null, 4)}\n`);
  r.put(withArchive(at("cs1-0002"), 0, { status: "Y", url: snapshot(link(21)), checked: CHECKED }));
  r.commit("Archive: and more");
  assert.deepEqual(r.check(r.base).sort(), [
    `${r.path("20261201-aaaaa1")}: changes more than sources[].archive`,
    `${r.path("20261201-aaaaa2")}: changes more than sources[].archive`,
    `${r.path("20261201-aaaaa3")}: source 1: its snapshot link isn't https://web.archive.org/web/<timestamp>/<its own link>`,
    `${r.path("20261201-aaaaa4")}: source 1: its archive has a field a run doesn't write`,
    `${r.path("20261201-aaaaa5")}: source 1: its archive status isn't Y, B, E or N`,
    `${r.path("20261201-aaaaa6")}: source 1: its archive field was removed or isn't an object`,
    `${r.path("20261201-aaaaa7")}: not in the repo's format (sorted keys, 2-space indent, trailing newline)`,
    `${r.path("cs1-0002")}: source 1: an archive row's result needs its line in ${CSV}, or the next migration undoes it`,
  ].sort());

  // A line archive.csv gains must match its incident.
  const r2 = based();
  r2.s.write(r2.dir, CSV, `${HEADER}2,"${link(21)}",Y,20261203100000,${CHECKED}\n`);
  r2.commit("Archive: a line alone");
  assert.deepEqual(r2.check(r2.base), [`${CSV}: row 2's line for ${link(21)} doesn't match its incident's source`]);
});

test("an E, a link archive.org refuses to look up, passes with its check and no link; a snapshot link, or a missing line, is refused", () => {
  const r = based();
  const at = (id: string) => r.incidents.get(id) as Incident;
  r.put(withArchive(at("20261201-aaaaa1"), 0, { status: "E", checked: CHECKED }));
  r.put(withArchive(at("cs1-0002"), 0, { status: "E", checked: CHECKED }));
  r.s.write(r.dir, CSV, `${HEADER}2,"${link(21)}",E,,${CHECKED}\n`);
  const good = r.commit("Archive: run 1");
  assert.deepEqual(r.check(r.base), []);
  r.put(withArchive(at("20261201-aaaaa2"), 0, { status: "E", url: snapshot(link(2)), checked: CHECKED }));
  r.put(withArchive(at("20261201-aaaaa3"), 0, { status: "E" }));
  r.put(withArchive(at("cs1-0001"), 0, { status: "E", checked: CHECKED }));
  // aaaaa1's E is a day old: no run would have tried it.
  r.put(withArchive(at("20261201-aaaaa1"), 0, { status: "N", checked: "2026-12-04T10:00:05Z" }));
  r.commit("Forged");
  assert.deepEqual(r.check(good).sort(), [
    `${r.path("20261201-aaaaa1")}: source 1: it changes a result before a run tries it again (an N a week after its check, a B or E a month after)`,
    `${r.path("20261201-aaaaa2")}: source 1: only a Y has a snapshot link`,
    `${r.path("20261201-aaaaa3")}: source 1: its archive's checked isn't a real UTC time to the second`,
    `${r.path("cs1-0001")}: source 1: an archive row's result needs its line in ${CSV}, or the next migration undoes it`,
  ].sort());
});

test("new, deleted or renamed files, code, and anything but a plain file are refused before anything is read", () => {
  const r = based();
  r.put(incident("20261202-bbbbbb", [{ url: link(30) }]));
  rmSync(join(r.dir, r.path("20261201-aaaaa2")));
  r.s.git(r.dir, "mv", r.path("20261201-aaaaa3"), "data/incidents/2026/12/20261201-ccccc3.json");
  r.s.write(r.dir, "packages/pipeline/src/x.ts", "export const x = 2;\n");
  r.s.git(r.dir, "add", "--all");
  r.s.git(r.dir, "update-index", "--chmod=+x", r.path("20261201-aaaaa4"));
  r.s.git(r.dir, "commit", "--quiet", "-m", "Archive: no");
  assert.deepEqual(r.check(r.base).sort(), [
    `A data/incidents/2026/12/20261201-ccccc3.json: only existing incident files and ${CSV} may change, as plain files`,
    `A data/incidents/2026/12/20261202-bbbbbb.json: only existing incident files and ${CSV} may change, as plain files`,
    `D ${r.path("20261201-aaaaa2")}: only existing incident files and ${CSV} may change, as plain files`,
    `D ${r.path("20261201-aaaaa3")}: only existing incident files and ${CSV} may change, as plain files`,
    `M ${r.path("20261201-aaaaa4")}: only existing incident files and ${CSV} may change, as plain files`,
    `M packages/pipeline/src/x.ts: only existing incident files and ${CSV} may change, as plain files`,
  ].sort());
});

test("results a run never writes are refused: a saved copy replaced, a future or impossible time, a result not yet due again", () => {
  const r = based();
  const get = (id: string) => r.incidents.get(id) as Incident;
  r.put(withArchive(get("20261201-aaaaa1"), 0, { status: "Y", url: snapshot(link(1)), checked: CHECKED }));
  const saved = r.commit("Archive: run 1");
  assert.deepEqual(r.check(r.base), []);
  // A saved copy is never tried again: a commit replacing it, with a check no run would retry, is no run's.
  r.put(withArchive(get("20261201-aaaaa1"), 0, { status: "N", checked: "2026-12-04T10:00:05Z" }));
  const forged = r.commit("Forged: Y replaced");
  assert.match(r.check(saved).join(" "), /replaces a saved copy \(Y\)/);
  r.put(withArchive(get("20261201-aaaaa2"), 0, { status: "N", checked: "2027-06-01T00:00:00Z" }));
  const future = r.commit("Forged: a check in the future");
  assert.match(r.check(forged).join(" "), /checked is later than now/);
  r.put(withArchive(get("20261201-aaaaa3"), 0, { status: "N", checked: "2026-02-31T25:61:61Z" }));
  const impossible = r.commit("Forged: no such time");
  assert.match(r.check(future).join(" "), /isn't a real UTC time/);
  // aaaaa6 was N, checked 2026-10-01: due again from 2026-10-08, not 5 days later.
  r.put(withArchive(get("20261201-aaaaa6"), 0, { status: "N", checked: "2026-10-06T00:00:00Z" }));
  r.commit("Forged: not due yet");
  assert.match(r.check(impossible).join(" "), /changes a result before a run tries it again/);
  r.put(withArchive(get("20261201-aaaaa6"), 0, { status: "B", checked: "2026-10-08T00:00:00Z" }));
  r.commit("Archive: a week on");
  assert.deepEqual(r.check(impossible), [], "a week after its check, a result for it is a run's");
});

test("an N may be tried again a week after its check, a new story's too, and a B a month after; a #! link's result is refused", () => {
  const r = based();
  const get = (id: string) => r.incidents.get(id) as Incident;
  // aaaaa1 went on the site at 2026-12-01T09:00:00Z, the fixture's added: its N waits a week, as any other does.
  r.put(withArchive(get("20261201-aaaaa1"), 0, { status: "N", checked: "2026-12-01T10:00:05Z" }));
  const first = r.commit("Archive: run 1");
  assert.deepEqual(r.check(r.base), []);
  r.put(withArchive(get("20261201-aaaaa1"), 0, { status: "N", checked: "2026-12-01T16:47:10Z" }));
  r.commit("Forged: the next run");
  assert.match(r.check(first).join(" "), /changes a result before a run tries it again \(an N a week after its check, a B or E a month after\)/);
  r.put(withArchive(get("20261201-aaaaa1"), 0, { status: "Y", url: snapshot(link(1)), checked: "2026-12-08T10:00:04Z" }));
  r.commit("Forged: a second early");
  assert.match(r.check(first).join(" "), /changes a result before a run tries it again/);
  r.put(withArchive(get("20261201-aaaaa1"), 0, { status: "Y", url: snapshot(link(1)), checked: "2026-12-08T10:00:05Z" }));
  r.commit("Archive: a week on");
  assert.deepEqual(r.check(first), [], "a week after its check");
  // A B waits a month: the site blocks archiving.
  r.put(withArchive(get("20261201-aaaaa2"), 0, { status: "B", checked: "2026-12-01T10:00:05Z" }));
  const blocked = r.commit("Archive: a B");
  r.put(withArchive(get("20261201-aaaaa2"), 0, { status: "N", checked: "2026-12-08T10:00:05Z" }));
  r.commit("Forged: a week on");
  assert.match(r.check(blocked).join(" "), /changes a result before a run tries it again/);
  r.put(withArchive(get("20261201-aaaaa2"), 0, { status: "B", checked: "2026-12-31T10:00:05Z" }));
  r.commit("Archive: a month on");
  assert.deepEqual(r.check(blocked, Date.parse("2026-12-31T10:05:00Z")), [], "a month after its check");

  const r2 = repo();
  const bang = incident("20261201-bbbbb1", [{ url: "http://m.nbc12.com/#!/newsDetail/24026577" }]);
  r2.put(bang);
  const base = r2.commit("Base");
  r2.put(withArchive(bang, 0, { status: "Y", url: snapshot("http://m.nbc12.com/#!/newsDetail/24026577"), checked: CHECKED }));
  r2.commit("Forged: a #! copy");
  assert.deepEqual(r2.check(base), [`${r2.path("20261201-bbbbb1")}: source 1: a run never tries a #! link: its copy would be of the site's front page`]);
});
