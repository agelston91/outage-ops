#!/usr/bin/env node
// Saves the live CyberSquirrel1 map's data to data/raw/cs1/original-map.json (docs/PLAN.md, T0.1).
// The map page is all rights reserved: this file is for internal cross-checks of our own geocoding
// only. It is git-ignored and must never be published or copied into the dataset.
import { realpathSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const ENDPOINT = "https://cybersquirrel1.com/open_street_maps.php";
const MAX_PAGES = 200;

/**
 * @param {{
 *   outPath: string,
 *   fetchImpl?: (url: string, init: { headers: Record<string, string> }) => Promise<{ ok: boolean, status: number, json(): Promise<unknown> }>,
 *   sleep?: (ms: number) => Promise<void>,
 *   pageSize?: number,
 *   log?: (line: string) => void,
 * }} options
 * @returns {Promise<number>} number of entries written
 */
export async function saveCs1Map({
  outPath,
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
  pageSize = 100,
  log = () => {},
}) {
  const entries = [];
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) throw new Error(`Stopped after ${MAX_PAGES} pages; the endpoint never returned an empty page`);
    if (page > 0) await sleep(1000);
    const offset = page * pageSize;
    const url = `${ENDPOINT}?ajax=true&offset=${offset}&limit=${pageSize}`;
    const res = await fetchImpl(url, { headers: { "X-Requested-With": "XMLHttpRequest" } });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    const body = await res.json();
    if (!Array.isArray(body)) throw new Error(`Expected a JSON array from ${url}`);
    if (body.length === 0) break;
    entries.push(...body);
    log(`offset ${offset}: ${body.length} entries`);
  }
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, `${JSON.stringify(entries, null, 2)}\n`);
  return entries.length;
}

// Real paths: Node resolves symlinks in import.meta.url but not in process.argv[1].
const isMain = (() => {
  try {
    const a = realpathSync(process.argv[1] ?? "");
    const b = fileURLToPath(import.meta.url);
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
})();
if (isMain) {
  const outPath = fileURLToPath(new URL("../data/raw/cs1/original-map.json", import.meta.url));
  const count = await saveCs1Map({ outPath, log: (line) => console.log(line) });
  console.log(`Wrote ${count} entries to ${outPath} (expected about 1,760). Internal use only; never publish.`);
}
