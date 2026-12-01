import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { saveCs1Map } from "../../../scripts/save-cs1-map.mjs";

test("save-cs1-map pages through the endpoint until an empty page", async () => {
  const calls: { url: string; header: string | null }[] = [];
  const sleeps: number[] = [];
  const sizes = [100, 100, 50, 0];
  const fakeFetch = async (url: string, init: { headers: Record<string, string> }) => {
    calls.push({ url, header: init.headers["X-Requested-With"] ?? null });
    const n = sizes[calls.length - 1] ?? 0;
    const page = Array.from({ length: n }, (_, i) => ({ id: calls.length * 1000 + i }));
    return { ok: true, status: 200, json: async () => page };
  };
  const outPath = join(mkdtempSync(join(tmpdir(), "cs1map-")), "original-map.json");

  const count = await saveCs1Map({ fetchImpl: fakeFetch, sleep: async (ms: number) => void sleeps.push(ms), outPath });

  assert.equal(count, 250);
  assert.deepEqual(
    calls.map((c) => new URL(c.url).searchParams.get("offset")),
    ["0", "100", "200", "300"],
  );
  assert.ok(calls.every((c) => c.url.startsWith("https://cybersquirrel1.com/open_street_maps.php?ajax=true&")));
  assert.ok(calls.every((c) => c.header === "XMLHttpRequest"));
  assert.deepEqual(sleeps, [1000, 1000, 1000]);
  assert.equal(JSON.parse(readFileSync(outPath, "utf8")).length, 250);
});

test("save-cs1-map stops on an HTTP error instead of writing a partial file", async () => {
  const outPath = join(mkdtempSync(join(tmpdir(), "cs1map-")), "original-map.json");
  const fakeFetch = async () => ({ ok: false, status: 503, json: async () => [] });
  await assert.rejects(saveCs1Map({ fetchImpl: fakeFetch, sleep: async () => {}, outPath }), /HTTP 503/);
});
