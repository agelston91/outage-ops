/** One row of CyberSquirrel-map_data.csv: trimmed strings, plus its 1-based data row number. */
export type Cs1Row = {
  row: number;
  date: string;
  title: string;
  agent: string;
  city: string;
  region: string;
  country: string;
  url: string;
  wb: string;
  affected: string;
  duration: string;
  infrastructure: string;
  holiday: string;
  notes: string;
  species: string;
  altUrl: string;
};

export const CS1_HEADER = [
  "Date",
  "Article Title",
  "Opperative",
  "City/Town",
  "State/Provence",
  "Country",
  "Reference",
  "WB?",
  "Affected",
  "Duration",
  "Infrastructure",
  "Holiday",
  "Fire / Death / Notes",
  "Species",
  "Alt URL",
] as const;

const FIELDS = [
  "date",
  "title",
  "agent",
  "city",
  "region",
  "country",
  "url",
  "wb",
  "affected",
  "duration",
  "infrastructure",
  "holiday",
  "notes",
  "species",
  "altUrl",
] as const;

/** RFC 4180 CSV: quoted fields may hold commas, doubled quotes and line breaks; CRLF or LF; optional BOM. */
export function parseCsv(text: string): string[][] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  const endRecord = () => {
    record.push(field);
    if (!(record.length === 1 && record[0] === "")) records.push(record);
    record = [];
    field = "";
  };
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      record.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endRecord();
    } else field += c;
  }
  if (field !== "" || record.length > 0) endRecord();
  return records;
}

/**
 * Parses the archive CSV. A subset of the archive may carry its original row numbers in an extra
 * first column named "Row"; otherwise rows are numbered by position.
 */
export function parseCs1Csv(text: string): Cs1Row[] {
  const [header, ...records] = parseCsv(text);
  const hasRow = header?.[0]?.trim() === "Row";
  const columns = (hasRow ? header?.slice(1) : header)?.map((h) => h.trim());
  if (!columns || columns.join("|") !== CS1_HEADER.join("|")) {
    throw new Error(`Unexpected CS1 header: ${JSON.stringify(header)}`);
  }
  return records.map((record, index) => {
    const values = hasRow ? record.slice(1) : record;
    if (values.length !== FIELDS.length) {
      throw new Error(`CS1 row ${index + 1} has ${values.length} columns, expected ${FIELDS.length}`);
    }
    const row = hasRow ? Number(record[0]) : index + 1;
    if (!Number.isInteger(row) || row < 1) throw new Error(`Bad Row value "${record[0]}" on line ${index + 2}`);
    const out = { row } as Cs1Row;
    FIELDS.forEach((name, k) => {
      out[name] = (values[k] ?? "").trim();
    });
    return out;
  });
}
