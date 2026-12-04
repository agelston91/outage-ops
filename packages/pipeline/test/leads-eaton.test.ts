// The Eaton backfill's rows and leads (docs/PLAN.md T5.6), on the real workbook in data/raw/cs1/ and a frozen KnownIndex.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { crc32 } from "node:zlib";
import { loadReference } from "@oo/schema";
import { EATON_XLSX, buildLeads, eatonDate, inSlice, knownIndex, leadKey, linkKey, parseEatonRows, usableLink } from "../src/leads/eaton.ts";
import type { EatonRow, KnownIndex } from "../src/leads/eaton.ts";
import { readSheet } from "../src/xlsx.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const ref = loadReference(here("../../../data/reference/"));
const rows = parseEatonRows(EATON_XLSX, ref);
const row = (n: number) => rows.find((r) => r.row === n) as EatonRow;
const known = JSON.parse(readFileSync(here("./fixtures/leads/known.json"), "utf8")) as KnownIndex;

test("the Eaton Import tab: 32,397 dated rows from 2008-02-19 to 2017-12-24, in its three date forms", () => {
  assert.equal(rows.length, 32_397);
  assert.equal(rows.reduce((m, r) => (r.date < m ? r.date : m), "9999"), "2008-02-19");
  assert.equal(rows.reduce((m, r) => (r.date > m ? r.date : m), "0000"), "2017-12-24");
  assert.equal(row(2).date, "2008-02-22", "serial 39500");
  assert.equal(row(38).date, "2017-10-31", "2017.10.31");
  assert.equal(row(312).date, "2016-07-01", "16.7.1");
});

test("the shifted rows read one column to the left; causes come from the categories; the slice is 2,130 rows", () => {
  assert.deepEqual(row(84), {
    row: 84,
    date: "2017-07-31",
    cause: "animal",
    agent: "unidentified",
    city: "Auburn",
    region: "KY",
    country: "US",
    url: "http://www.wbko.com/content/news/Monday-morning-power-outage-caused-by-birds-in-an-Auburn-substation-437761553.html",
  });
  assert.equal(rows.filter((r) => r.cause === "equipment").length, 10_056);
  assert.equal(rows.filter((r) => r.cause === "weather").length, 9_492);
  assert.equal(rows.filter(inSlice).length, 2_130);
});

test("usable links: a Google redirect unwrapped, quotes and a missing scheme handled, text and bare domains refused", () => {
  assert.match(row(27).url ?? "", /^http:\/\/www\.ketv\.com\/article\//);
  assert.equal(row(1291).url, "http://www.keloland.com/NewsDetail6162.cfm?Id=0,71841");
  assert.match(row(2128).url ?? "", /^http:\/\/www\.leprogres\.fr\/haute-loire\/2015\/07\/15\//);
  assert.equal(row(222).url, undefined, "text");
  assert.equal(row(2644).url, undefined, "http://www.powerware.com, a bare domain");
  assert.equal(usableLink(""), undefined);
  assert.equal(usableLink("  \"https://example.com/a-story\"  "), "https://example.com/a-story");
  assert.equal(usableLink("see example.com/path/to/story for more"), "http://example.com/path/to/story");
  assert.equal(usableLink("https://example.com/?id=3"), "https://example.com/?id=3", "a query counts");
});

test("dates: serials, dotted and two-digit years, and nothing else", () => {
  assert.equal(eatonDate("39500.0"), "2008-02-22");
  assert.equal(eatonDate("2017.2.30"), undefined, "no 30 February");
  assert.equal(eatonDate("Unknown"), undefined);
  assert.equal(eatonDate(undefined), undefined);
});

test("no row holds a key its type lacks, nor a key without a value", () => {
  const allowed = new Set(["row", "date", "cause", "agent", "city", "region", "country", "url"]);
  for (const r of rows) {
    for (const [k, v] of Object.entries(r)) {
      assert.ok(allowed.has(k), `row ${r.row}: ${k}`);
      assert.notEqual(v, undefined, `row ${r.row}: ${k} is undefined`);
    }
  }
});

test("buildLeads on the frozen KnownIndex: 1,163 leads from 2,115 linked slice rows (653 known by link, 271 by town, 20 reused)", () => {
  const { leads, counts } = buildLeads(rows, known);
  assert.deepEqual(counts, { linked: 2_115, byLink: 653, byTown: 271, reused: 20 });
  assert.equal(leads.length, 1_163);
  assert.equal(leads.some((l) => l.url.includes("lynnnews.co.uk")), false, "the lynnnews.co.uk link, cited on 91 dates, isn't a lead");
  assert.equal(rows.filter((r) => r.url?.includes("lynnnews.co.uk")).length >= 116, true);
  assert.deepEqual(
    leads.map((l) => l.date),
    leads.map((l) => l.date).sort().reverse(),
    "newest first",
  );
  for (const l of leads) {
    assert.equal(l.key, leadKey(l.url));
    assert.match(l.key, /^[0-9a-f]{16}$/);
  }
  assert.equal(new Set(leads.map((l) => l.key)).size, leads.length, "one lead per link");
});

test("on today's data, every linked slice row is exactly one of: known by link, known by town, on a reused link, or a lead's", async () => {
  const { leads, counts } = buildLeads(rows, await knownIndex(here("../../../data/")));
  const leadRows = leads.flatMap((l) => l.rows);
  assert.equal(new Set(leadRows).size, leadRows.length, "each row in one lead");
  assert.equal(counts.byLink + counts.byTown + counts.reused + leadRows.length, counts.linked);
  assert.equal(counts.linked, rows.filter((r) => inSlice(r) && r.url).length);
});

test("linkKey drops the scheme and www., so http and https copies of a link are one lead", () => {
  assert.equal(linkKey("https://www.example.com/a/b?x=1"), "example.com/a/b?x=1");
  assert.equal(leadKey("http://example.com/a/b?x=1"), leadKey("https://www.example.com/a/b?x=1"));
});

// ---- readSheet on a hand-made workbook ----

/** A zip of stored (uncompressed) entries, enough for readSheet. */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, "utf8");
    const n = Buffer.from(name, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    centrals.push(central, n);
    offset += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}
const workbook = (date1904 = false) =>
  zip({
    "xl/workbook.xml": `<?xml version="1.0"?><workbook xmlns:r="r"><workbookPr${date1904 ? ' date1904="1"' : ""}/><sheets><sheet name="First" sheetId="1" r:id="rId1"/><sheet name="Data" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>`,
    "xl/sharedStrings.xml": `<sst><si><t>Date</t></si><si><t xml:space="preserve">Fish &amp; chips</t></si><si><r><t>Two </t></r><r><t>runs</t></r><rPh><t>phonetic</t></rPh></si></sst>`,
    "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>`,
    "xl/worksheets/sheet2.xml": `<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>inline &lt;b&gt;</t></is></c></row><row r="2"><c r="A2"><v>39500.0</v></c><c r="B2" t="s"><v>1</v></c></row><row r="3"><c r="B3" t="s"><v>2</v></c><c r="D3"/></row></sheetData></worksheet>`,
  });

test("readSheet reads a named sheet's three rows, shared and inline strings resolved, numbers as stored", () => {
  assert.deepEqual(readSheet(workbook(), "Data"), [
    { row: 1, cells: ["Date", undefined, "inline <b>"] },
    { row: 2, cells: ["39500.0", "Fish & chips"] },
    { row: 3, cells: [undefined, "Two runs"] },
  ]);
  assert.deepEqual(readSheet(workbook()), [{ row: 1, cells: ["Date"] }], "the first sheet when none is named");
  assert.throws(() => readSheet(workbook(), "Nope"), /no sheet named "Nope"/);
});

test("readSheet refuses a workbook on the 1904 date system", () => {
  assert.throws(() => readSheet(workbook(true), "Data"), /1904 date system/);
});

test("a lead line needs its copy's timestamp when archived or released, and has none otherwise", async () => {
  const { LeadLineSchema } = await import("@oo/schema");
  const line = (status: string, timestamp?: string) => LeadLineSchema.safeParse({ at: "2026-12-04T00:00:00Z", key: "0123456789abcdef", status, ...(timestamp ? { timestamp } : {}) }).success;
  assert.equal(line("archived", "20100101000000"), true);
  assert.equal(line("archived"), false);
  assert.equal(line("released"), false);
  assert.equal(line("dead", "20100101000000"), false);
  assert.equal(line("intake"), true);
});

test("readZipEntry refuses an entry that inflates past its stated size", async () => {
  const { deflateRawSync } = await import("node:zlib");
  const { readZipEntry } = await import("../src/geo/download.ts");
  const big = Buffer.alloc(100_000, 65);
  const packed = deflateRawSync(big);
  // A stored-size header that lies: 10 bytes unpacked.
  const good = zip({ "a.txt": "x" });
  const name = Buffer.from("a.txt");
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(packed.length, 18);
  local.writeUInt32LE(10, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(packed.length, 20);
  central.writeUInt32LE(10, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + name.length, 12);
  end.writeUInt32LE(30 + name.length + packed.length, 16);
  const bomb = Buffer.concat([local, name, packed, central, name, end]);
  assert.throws(() => readZipEntry(bomb, "a.txt"));
  assert.equal(readZipEntry(good, "a.txt").toString(), "x");
});
