// npm run geo:download [-- --from <dir>]
// Fetches the GeoNames gazetteer into data/reference/geonames/ (git-ignored) and records what was installed in VERSION.
// With --from, copies cities500.zip, admin1CodesASCII.txt and countryInfo.txt from a folder instead of the network.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, inflateRawSync } from "node:zlib";
import { isMainModule } from "../main.ts";

export const GEONAMES_URL = "https://download.geonames.org/export/dump/";
export const GEONAMES_FILES = ["cities500.zip", "admin1CodesASCII.txt", "countryInfo.txt"] as const;
type GeoNamesFile = (typeof GEONAMES_FILES)[number];

type FetchLike = (url: string) => Promise<{
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

/** The largest entry readZipEntry unpacks: cities500.txt is about 40 MB, the CS1 workbook's largest sheet 17 MB. */
export const MAX_ENTRY_BYTES = 64 * 1024 * 1024;

/** Reads one file out of a zip archive (stored or deflated, no zip64), checking its size and CRC. */
export function readZipEntry(zip: Buffer, name: string): Buffer {
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("not a zip archive (no end-of-directory record)");
  let p = zip.readUInt32LE(end + 16);
  for (let k = zip.readUInt16LE(end + 10); k > 0; k--) {
    if (zip.readUInt32LE(p) !== 0x02014b50) throw new Error("corrupt zip central directory");
    const method = zip.readUInt16LE(p + 10);
    const crc = zip.readUInt32LE(p + 16);
    const size = zip.readUInt32LE(p + 20);
    const unpacked = zip.readUInt32LE(p + 24);
    const nameLength = zip.readUInt16LE(p + 28);
    const local = zip.readUInt32LE(p + 42);
    const entry = zip.toString("utf8", p + 46, p + 46 + nameLength);
    if (entry === name) {
      if (zip.readUInt32LE(local) !== 0x04034b50) throw new Error("corrupt zip local header");
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const packed = zip.subarray(start, start + size);
      if (method !== 0 && method !== 8) throw new Error(`zip method ${method} is not supported`);
      // The size the directory gives is checked before inflating, and inflating stops there: a zip bomb can't fill memory.
      if (unpacked > MAX_ENTRY_BYTES) throw new Error(`${name}: ${unpacked} bytes unpacked, over the ${MAX_ENTRY_BYTES} this reader takes`);
      const data = method === 0 ? Buffer.from(packed) : inflateRawSync(packed, { maxOutputLength: Math.max(1, unpacked) });
      if (data.length !== unpacked || crc32(data) !== crc) throw new Error(`${name}: size or CRC mismatch in zip`);
      return data;
    }
    p += 46 + nameLength + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
  }
  throw new Error(`${name} is not in the zip archive`);
}

function install(
  files: Record<GeoNamesFile, Buffer>,
  outDir: string,
  date: string,
  source: string,
  lastModified: Partial<Record<GeoNamesFile, string>> = {},
): void {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "cities500.txt"), readZipEntry(files["cities500.zip"], "cities500.txt"));
  writeFileSync(join(outDir, "admin1CodesASCII.txt"), files["admin1CodesASCII.txt"]);
  writeFileSync(join(outDir, "countryInfo.txt"), files["countryInfo.txt"]);
  const rows = GEONAMES_FILES.map(
    (f) => `${f}  ${createHash("sha256").update(files[f]).digest("hex")}  ${lastModified[f] ?? "-"}`,
  );
  const version = [
    "GeoNames gazetteer (CC BY 4.0, https://www.geonames.org/)",
    `installed: ${date}`,
    `source: ${source}`,
    "file  sha256  last-modified",
    ...rows,
    "",
  ];
  writeFileSync(join(outDir, "VERSION"), version.join("\n"));
}

export function installFrom(fromDir: string, outDir: string, date: string): void {
  const files = Object.fromEntries(GEONAMES_FILES.map((f) => [f, readFileSync(join(fromDir, f))])) as Record<GeoNamesFile, Buffer>;
  install(files, outDir, date, `local copy of ${GEONAMES_URL}`);
}

export async function download(outDir: string, date: string, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<void> {
  const files = {} as Record<GeoNamesFile, Buffer>;
  const lastModified: Partial<Record<GeoNamesFile, string>> = {};
  for (const f of GEONAMES_FILES) {
    const res = await fetchImpl(`${GEONAMES_URL}${f}`);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${GEONAMES_URL}${f}`);
    files[f] = Buffer.from(await res.arrayBuffer());
    const modified = res.headers.get("last-modified");
    if (modified) lastModified[f] = modified;
  }
  install(files, outDir, date, GEONAMES_URL, lastModified);
}

if (isMainModule(import.meta.url)) {
  const outDir = fileURLToPath(new URL("../../../../data/reference/geonames/", import.meta.url));
  const date = new Date().toISOString().slice(0, 10);
  const from = process.argv.indexOf("--from");
  if (from > 0) {
    const dir = process.argv[from + 1];
    if (!dir) throw new Error("--from needs a folder");
    installFrom(dir, outDir, date);
  } else await download(outDir, date);
  console.log(`GeoNames gazetteer installed in ${outDir}`);
}
