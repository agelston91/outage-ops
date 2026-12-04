// npm run official:download [-- --check] — DOE's Form DOE-417 annual summaries into data/raw/oe417/ (T5.4).
// For each year from 2002 to this year it asks for <YYYY>_Annual_Summary.xlsx, then .xls, one request at a time
// through makeHttp. A reply that doesn't open with a spreadsheet's bytes means the year isn't posted: the site answers
// a missing file with its HTML page. A new file is saved with a line in SHA256SUMS and in VERSION; a file that differs
// from the one saved goes beside it, dated, never over it. --check writes nothing and exits 1 when DOE has a year we
// lack or a changed file.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadIntakeConfig } from "../intake/config.ts";
import { makeHttp, userAgent } from "../intake/http.ts";
import type { HttpGet } from "../intake/types.ts";
import { isMainModule } from "../main.ts";

export const FIRST_YEAR = 2002;
export const SUMMARY_URL = (year: number, ext: string) => `https://doe417.pnnl.gov/summaries/${year}_Annual_Summary.${ext}`;
const EXTENSIONS = ["xlsx", "xls"] as const;

/** A zip (an .xlsx) or an OLE2 compound file (an .xls), by its first bytes. */
export function isSpreadsheet(body: Uint8Array): boolean {
  const zip = body.length >= 4 && body[0] === 0x50 && body[1] === 0x4b && body[2] === 0x03 && body[3] === 0x04;
  const ole = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((b, i) => body[i] === b);
  return zip || ole;
}

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** The year's files already saved, oldest first: the plain name, then its dated copies (<YYYY>_Annual_Summary.<date>.<ext>). */
export function savedFiles(rawDir: string, year: number): string[] {
  if (!existsSync(rawDir)) return [];
  const re = new RegExp(`^${year}_Annual_Summary(\\.(\\d{4}-\\d{2}-\\d{2}))?\\.(xlsx|xls)$`);
  return readdirSync(rawDir)
    .filter((n) => re.test(n))
    .sort((a, b) => (re.exec(a)?.[2] ?? "").localeCompare(re.exec(b)?.[2] ?? "") || a.localeCompare(b));
}

/**
 * `gone`: years we keep that DOE no longer posts (a change, for --check). `failed`: what couldn't be asked (an HTTP
 * error other than 404, or no answer), reported apart from added or changed files.
 */
export type DownloadResult = { added: string[]; changed: string[]; unchanged: string[]; notPosted: number[]; gone: number[]; failed: string[] };

/**
 * One pass over the years. `check` writes nothing; otherwise new and changed files are saved. `changed` names the
 * years whose newest saved file differs from DOE's now (saved, when not checking, under a dated name).
 */
export async function downloadOe417(opts: { rawDir: string; http: HttpGet; years: number[]; check: boolean; now: Date }): Promise<DownloadResult> {
  const result: DownloadResult = { added: [], changed: [], unchanged: [], notPosted: [], gone: [], failed: [] };
  const today = opts.now.toISOString().slice(0, 10);
  for (const year of opts.years) {
    let got: { ext: string; url: string; body: Uint8Array; lastModified: string } | undefined;
    let failed = false;
    for (const ext of EXTENSIONS) {
      const url = SUMMARY_URL(year, ext);
      let res: Response;
      try {
        res = await opts.http(url);
      } catch (error) {
        result.failed.push(`${url}: ${(error as Error).message}`);
        failed = true;
        break;
      }
      const body = new Uint8Array(await res.arrayBuffer());
      if (res.status === 200 && isSpreadsheet(body)) {
        got = { ext, url, body, lastModified: res.headers.get("last-modified") ?? "" };
        break;
      }
      if (res.status !== 200 && res.status !== 404) {
        result.failed.push(`${url}: HTTP ${res.status}`);
        failed = true;
        break;
      }
    }
    if (failed) continue;
    if (!got) {
      (savedFiles(opts.rawDir, year).length > 0 ? result.gone : result.notPosted).push(year);
      continue;
    }
    const saved = savedFiles(opts.rawDir, year);
    const newest = saved.at(-1);
    const hash = sha256(got.body);
    if (newest && sha256(readFileSync(join(opts.rawDir, newest))) === hash) {
      result.unchanged.push(newest);
      continue;
    }
    const name = newest ? `${year}_Annual_Summary.${today}.${got.ext}` : `${year}_Annual_Summary.${got.ext}`;
    (newest ? result.changed : result.added).push(name);
    if (opts.check) continue;
    mkdirSync(opts.rawDir, { recursive: true });
    if (existsSync(join(opts.rawDir, name))) throw new Error(`${name} exists already with other bytes: look at it before trying again`);
    writeFileSync(join(opts.rawDir, name), got.body);
    appendFileSync(join(opts.rawDir, "SHA256SUMS"), `${hash}  ${name}\n`);
    appendFileSync(join(opts.rawDir, "VERSION"), `${name}\t${got.url}\t${today}\t${got.lastModified || "no Last-Modified"}\n`);
  }
  return result;
}

if (isMainModule(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const check = process.argv.includes("--check");
  const unknown = process.argv.slice(2).filter((a) => a !== "--check");
  if (unknown.length) {
    console.error(`unknown argument "${unknown[0]}"; use --check`);
    process.exit(1);
  }
  const now = new Date();
  const years = Array.from({ length: now.getUTCFullYear() - FIRST_YEAR + 1 }, (_, i) => FIRST_YEAR + i);
  const http = makeHttp({ userAgent: userAgent(loadIntakeConfig().siteUrl), minIntervalMs: 1_000, retries: 2, timeoutMs: 60_000, maxBytes: 20_000_000 });
  try {
    const r = await downloadOe417({ rawDir: join(root, "data/raw/oe417"), http, years, check, now });
    const verb = check ? "DOE has" : "Saved";
    for (const f of r.added) console.log(`${verb} a year we lack: ${f}`);
    for (const f of r.changed) console.log(`${check ? "Changed at DOE" : "Changed, saved beside the old one"}: ${f}`);
    for (const y of r.gone) console.log(`DOE no longer posts ${y}, which we keep: look at its site before changing anything`);
    for (const f of r.failed) console.log(`Couldn't ask DOE: ${f}`);
    console.log(`${r.unchanged.length} file(s) as saved; not posted: ${r.notPosted.join(", ") || "none"}.`);
    if (!check && (r.added.length || r.changed.length)) console.log("Convert any new .xls to .xlsx (docs/runbook.md, \"DOE reports, once a year\"), then npm run official:import.");
    process.exitCode = r.failed.length || (check && (r.added.length || r.changed.length || r.gone.length)) ? 1 : 0;
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
