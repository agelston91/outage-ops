// npm run official:import — the newest DOE-417 summary of each year into data/official/oe417/<YYYY>.json (T5.4).
// An .xls year is read from its .xlsx copy in data/official/oe417/converted/ (made once with Excel or LibreOffice,
// docs/runbook.md). Byte-identical on every run. Prints the counts, each unplaced event, and each link whose event it
// no longer produces.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Oe417YearFileSchema, loadOe417Ref } from "@oo/schema";
import type { Oe417Event, Oe417YearFile } from "@oo/schema";
import { stableJson } from "../json.ts";
import { isMainModule } from "../main.ts";
import { readSheet } from "../xlsx.ts";
import { savedFiles } from "./download.ts";
import { linkedPairs } from "./decisions.ts";
import { parseOe417Rows } from "./parse.ts";

/** The years with a file in data/raw/oe417/. */
export function rawYears(rawDir: string): number[] {
  if (!existsSync(rawDir)) return [];
  return [...new Set(readdirSync(rawDir).flatMap((n) => /^(\d{4})_Annual_Summary\./.exec(n)?.[1] ?? []).map(Number))].sort((a, b) => a - b);
}

/** Where a raw file is read from: itself for an .xlsx, its converted copy for an .xls. */
export function readableCopy(dataDir: string, raw: string): string {
  if (raw.endsWith(".xlsx")) return join(dataDir, "raw/oe417", raw);
  const copy = join(dataDir, "official/oe417/converted", raw.replace(/\.xls$/, ".xlsx"));
  if (!existsSync(copy)) throw new Error(`${raw} has no .xlsx copy in data/official/oe417/converted/: convert it first (docs/runbook.md, "DOE reports, once a year")`);
  return copy;
}

/** When each raw file was downloaded, from data/raw/oe417/VERSION (file, URL, date, Last-Modified). */
export function downloadedOn(rawDir: string): Map<string, string> {
  const file = join(rawDir, "VERSION");
  const out = new Map<string, string>();
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const [name, , date] = line.split("\t");
    if (name && date && /^\d{4}-\d{2}-\d{2}$/.test(date)) out.set(name, date);
  }
  return out;
}

const byDate = (a: Oe417Event, b: Oe417Event) => (a.began ?? "9999").localeCompare(b.began ?? "9999") || a.id.localeCompare(b.id);

export async function importOe417(opts: { dataDir: string; refDir: string }): Promise<{ events: number; outages: number; unplaced: string[]; lost: string[]; issues: string[] }> {
  const ref = loadOe417Ref(opts.refDir);
  const rawDir = join(opts.dataDir, "raw/oe417");
  const outDir = join(opts.dataDir, "official/oe417");
  const all: Oe417Event[] = [];
  const issues: string[] = [];
  const files: Oe417YearFile[] = [];
  for (const year of rawYears(rawDir)) {
    const raw = savedFiles(rawDir, year).at(-1) as string;
    const sheet = readSheet(readFileSync(readableCopy(opts.dataDir, raw)));
    const rows: string[][] = [];
    for (const r of sheet) rows[r.row - 1] = r.cells.map((c) => c ?? "");
    const parsed = parseOe417Rows(Array.from(rows, (r) => r ?? []), raw, ref);
    issues.push(...parsed.issues);
    const events = [...parsed.events].sort(byDate);
    const retrieved = downloadedOn(rawDir).get(raw);
    files.push(Oe417YearFileSchema.parse({ year, source: { file: raw, sha256: createHash("sha256").update(readFileSync(join(rawDir, raw))).digest("hex"), ...(retrieved ? { retrieved } : {}) }, events }));
    all.push(...events);
  }
  mkdirSync(outDir, { recursive: true });
  for (const f of files) writeFileSync(join(outDir, `${f.year}.json`), stableJson(f));
  const ids = new Set(all.map((e) => e.id));
  const lost = linkedPairs(opts.dataDir)
    .filter((p) => !ids.has(p.event))
    .map((p) => `${p.event} → ${p.id}`);
  const unplaced = all.filter((e) => e.outage && (e.states.length === 0 || !e.began)).map((e) => `${e.id}: ${e.area || "(no area)"}${e.began ? "" : " (no begin date)"}`);
  return { events: all.length, outages: all.filter((e) => e.outage).length, unplaced, lost, issues };
}

if (isMainModule(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  try {
    const r = await importOe417({ dataDir: join(root, "data"), refDir: join(root, "data/reference") });
    console.log(`${r.events} DOE events read, ${r.outages} of them outages.`);
    if (r.issues.length) console.log(`\nValues left out (${r.issues.length}):\n${r.issues.map((x) => `- ${x}`).join("\n")}`);
    console.log(`\nUnplaced outages (${r.unplaced.length}): listed, but neither mapped nor matched.`);
    for (const u of r.unplaced) console.log(`- ${u}`);
    if (r.lost.length) {
      console.log(`\nLinks whose event the import no longer produces (${r.lost.length}): left out of the site, their incidents proposed again.`);
      for (const l of r.lost) console.log(`- ${l}`);
    }
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
