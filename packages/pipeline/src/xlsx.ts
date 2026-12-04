// A small .xlsx reader, shared by T5.4 and T5.6: one sheet's cells as text. No dependency: the zip is read with
// readZipEntry (T1.2) and the XML with linear scans (indexOf, no backtracking patterns), as the feed reader does, so a
// hostile workbook can't make it backtrack.
import { readZipEntry } from "./geo/download.ts";

export type SheetRow = { row: number; cells: (string | undefined)[] };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Decodes XML's five named entities and numeric character references; anything else is left as it is. */
export function decodeXml(s: string): string {
  if (!s.includes("&")) return s;
  let out = "";
  let i = 0;
  while (i < s.length) {
    const amp = s.indexOf("&", i);
    if (amp === -1) {
      out += s.slice(i);
      break;
    }
    out += s.slice(i, amp);
    const semi = s.indexOf(";", amp);
    const name = semi === -1 || semi - amp > 12 ? undefined : s.slice(amp + 1, semi);
    let char: string | undefined;
    if (name && name in ENTITIES) char = ENTITIES[name];
    else if (name?.startsWith("#x") && /^#x[0-9a-f]{1,6}$/i.test(name)) char = safeChar(parseInt(name.slice(2), 16));
    else if (name?.startsWith("#") && /^#\d{1,7}$/.test(name)) char = safeChar(parseInt(name.slice(1), 10));
    if (char === undefined) {
      out += "&";
      i = amp + 1;
    } else {
      out += char;
      i = (semi as number) + 1;
    }
  }
  return out;
}

const safeChar = (code: number) => (code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : undefined);

/** The attributes of one start tag's text (`<sheet name="x" r:id="rId1"/>`), by name. */
function attributes(tag: string): Map<string, string> {
  const attrs = new Map<string, string>();
  let i = tag.indexOf(" ");
  while (i !== -1 && i < tag.length) {
    const eq = tag.indexOf("=", i);
    if (eq === -1) break;
    const name = tag.slice(i, eq).trim();
    const quote = tag[eq + 1];
    if (quote !== '"' && quote !== "'") break;
    const close = tag.indexOf(quote, eq + 2);
    if (close === -1) break;
    attrs.set(name, decodeXml(tag.slice(eq + 2, close)));
    i = close + 1;
  }
  return attrs;
}

/** Every start tag `<name ...>` or `<name .../>` in `xml`, as its text, in order. */
function* startTags(xml: string, name: string, from = 0, to = xml.length): Generator<{ tag: string; start: number; end: number; selfClosing: boolean }> {
  const open = `<${name}`;
  let i = from;
  while (i < to) {
    const at = xml.indexOf(open, i);
    if (at === -1 || at >= to) return;
    const next = xml[at + open.length];
    if (next !== " " && next !== ">" && next !== "/" && next !== "\t" && next !== "\n" && next !== "\r") {
      i = at + open.length;
      continue;
    }
    const gt = xml.indexOf(">", at);
    if (gt === -1) return;
    yield { tag: xml.slice(at, gt + 1), start: at, end: gt + 1, selfClosing: xml[gt - 1] === "/" };
    i = gt + 1;
  }
}

/**
 * The text of every `<t>` inside `whole[from, to)`, joined, leaving out phonetic runs (`<rPh>`). It scans a copy of
 * that span only: a search that ran on into the rest of the file would make reading every string quadratic.
 */
function textOf(whole: string, from: number, to: number): string {
  const xml = whole.slice(from, to);
  return textIn(xml, 0, xml.length);
}

function textIn(xml: string, from: number, to: number): string {
  let out = "";
  let i = from;
  while (i < to) {
    const rph = xml.indexOf("<rPh", i);
    const t = xml.indexOf("<t", i);
    if (t === -1 || t >= to) break;
    if (rph !== -1 && rph < t) {
      const close = xml.indexOf("</rPh>", rph);
      i = close === -1 ? to : close + 6;
      continue;
    }
    const after = xml[t + 2];
    if (after !== ">" && after !== " " && after !== "/") {
      i = t + 2;
      continue;
    }
    const gt = xml.indexOf(">", t);
    if (gt === -1 || gt >= to) break;
    if (xml[gt - 1] === "/") {
      i = gt + 1;
      continue;
    }
    const close = xml.indexOf("</t>", gt);
    if (close === -1 || close > to) break;
    out += decodeXml(xml.slice(gt + 1, close));
    i = close + 4;
  }
  return out;
}

/** Column letters to a 0-based index: A → 0, Z → 25, AA → 26. */
function columnIndex(ref: string): number {
  let n = 0;
  for (const ch of ref) {
    const c = ch.charCodeAt(0);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
}

function sharedStrings(zip: Buffer): string[] {
  let xml: string;
  try {
    xml = readZipEntry(zip, "xl/sharedStrings.xml").toString("utf8");
  } catch (error) {
    if (/is not in the zip archive/.test((error as Error).message)) return [];
    throw error;
  }
  const out: string[] = [];
  let i = 0;
  for (;;) {
    const si = xml.indexOf("<si", i);
    if (si === -1) break;
    const gt = xml.indexOf(">", si);
    if (gt === -1) break;
    if (xml[gt - 1] === "/") {
      out.push("");
      i = gt + 1;
      continue;
    }
    const close = xml.indexOf("</si>", gt);
    if (close === -1) break;
    out.push(textOf(xml, gt + 1, close));
    i = close + 5;
  }
  return out;
}

/** The worksheet's path in the zip for a sheet name (the first sheet when none is named). */
function sheetPath(zip: Buffer, sheet: string | undefined): string {
  const workbook = readZipEntry(zip, "xl/workbook.xml").toString("utf8");
  for (const { tag } of startTags(workbook, "workbookPr")) {
    const d = attributes(tag).get("date1904");
    if (d === "1" || d === "true") throw new Error("this workbook uses the 1904 date system, which isn't supported");
  }
  const sheets = [...startTags(workbook, "sheet")].map(({ tag }) => attributes(tag));
  const chosen = sheet === undefined ? sheets[0] : sheets.find((a) => a.get("name") === sheet);
  if (!chosen) throw new Error(sheet === undefined ? "the workbook has no sheet" : `the workbook has no sheet named "${sheet}"`);
  const id = chosen.get("r:id");
  const rels = readZipEntry(zip, "xl/_rels/workbook.xml.rels").toString("utf8");
  const rel = [...startTags(rels, "Relationship")].map(({ tag }) => attributes(tag)).find((a) => a.get("Id") === id);
  const target = rel?.get("Target");
  if (!target) throw new Error(`no worksheet for sheet "${chosen.get("name")}"`);
  return target.startsWith("/") ? target.slice(1) : `xl/${target}`;
}

/**
 * One sheet's rows, each with its 1-based number and its cells as text: shared strings resolved, inline strings
 * read, numbers and booleans as stored ("39500.0"), and a missing or empty cell undefined. The first sheet when none
 * is named. A workbook on the 1904 date system is refused, since its date serials mean other days.
 */
export function readSheet(xlsx: Buffer, sheet?: string): SheetRow[] {
  const path = sheetPath(xlsx, sheet);
  const strings = sharedStrings(xlsx);
  const xml = readZipEntry(xlsx, path).toString("utf8");
  const dataStart = xml.indexOf("<sheetData");
  const dataEnd = xml.indexOf("</sheetData>");
  if (dataStart === -1 || dataEnd === -1) return [];
  const rows: SheetRow[] = [];
  let i = dataStart;
  for (;;) {
    const r = xml.indexOf("<row", i);
    if (r === -1 || r >= dataEnd) break;
    const gt = xml.indexOf(">", r);
    if (gt === -1) break;
    const row = Number(attributes(xml.slice(r, gt + 1)).get("r") ?? rows.length + 1);
    if (xml[gt - 1] === "/") {
      rows.push({ row, cells: [] });
      i = gt + 1;
      continue;
    }
    const end = xml.indexOf("</row>", gt);
    if (end === -1) break;
    const cells: (string | undefined)[] = [];
    let next = 0;
    for (const c of startTags(xml, "c", gt + 1, end)) {
      const a = attributes(c.tag);
      const ref = a.get("r");
      const col = ref ? columnIndex(ref) : next;
      next = col + 1;
      if (c.selfClosing) continue;
      const close = xml.indexOf("</c>", c.end);
      if (close === -1 || close > end) break;
      const type = a.get("t");
      let value: string | undefined;
      if (type === "inlineStr") value = textOf(xml, c.end, close);
      else {
        // Inside this cell only: a search that ran on into later cells would make a sheet of empty cells quadratic.
        const cell = xml.slice(c.end, close);
        const v = cell.indexOf("<v>");
        const vEnd = v === -1 ? -1 : cell.indexOf("</v>", v);
        if (v !== -1 && vEnd !== -1) {
          const raw = decodeXml(cell.slice(v + 3, vEnd));
          value = type === "s" ? strings[Number(raw)] : raw;
        }
      }
      if (value !== undefined && value !== "") cells[col] = value;
    }
    // Holes (cells left out) become undefined, so the array has no empty slots.
    rows.push({ row, cells: Array.from(cells) });
    i = end + 6;
  }
  return rows;
}
