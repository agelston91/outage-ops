import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readGridInfo } from "./grid.ts";

const FILE = "power-2026-12-04.pmtiles";
function publicDir(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "oo-site-grid-"));
  mkdirSync(join(dir, "grid"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, "grid", name), text);
  return dir;
}
const manifest = (extra: object = {}) => JSON.stringify({ file: FILE, asOf: "2026-12-01", bytes: 10, source: "Geofabrik", ...extra });

test("readGridInfo gives the file, its date, its release and its source", () => {
  const dir = publicDir({ "manifest.json": manifest(), [FILE]: "0123456789" });
  assert.deepEqual(readGridInfo(dir, "/oo-test/"), { url: `/oo-test/grid/${FILE}`, asOf: "2026-12-01", tag: "grid-2026-12-04", source: "Geofabrik" });
});

test("readGridInfo prefers the deployed <file>.gz to <file>", () => {
  const dir = publicDir({ "manifest.json": manifest(), [FILE]: "0123456789", [`${FILE}.gz`]: "0123456789" });
  assert.equal(readGridInfo(dir, "/")?.url, `/grid/${FILE}.gz`);
});

test("readGridInfo gives undefined for a missing manifest, a missing file or a wrong size", () => {
  assert.equal(readGridInfo(publicDir({ [FILE]: "0123456789" }), "/"), undefined);
  assert.equal(readGridInfo(publicDir({ "manifest.json": manifest() }), "/"), undefined);
  assert.equal(readGridInfo(publicDir({ "manifest.json": manifest(), [FILE]: "012345678" }), "/"), undefined);
  assert.equal(readGridInfo(publicDir({ "manifest.json": manifest(), [`${FILE}.gz`]: "01234567890" }), "/"), undefined);
  assert.equal(readGridInfo(mkdtempSync(join(tmpdir(), "oo-site-nogrid-")), "/"), undefined);
});

test("readGridInfo gives undefined for a manifest naming another file or no date", () => {
  assert.equal(readGridInfo(publicDir({ "manifest.json": manifest({ file: "../secret.pmtiles" }), [FILE]: "0123456789" }), "/"), undefined);
  assert.equal(readGridInfo(publicDir({ "manifest.json": manifest({ asOf: "soon" }), [FILE]: "0123456789" }), "/"), undefined);
  assert.equal(readGridInfo(publicDir({ "manifest.json": manifest({ asOf: "2026-02-30" }), [FILE]: "0123456789" }), "/"), undefined);
  const impossible = "power-2026-13-01.pmtiles";
  assert.equal(readGridInfo(publicDir({ "manifest.json": manifest({ file: impossible }), [impossible]: "0123456789" }), "/"), undefined);
});
