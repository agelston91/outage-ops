// npm run docs:schema: writes the data dictionary on the site's Data page from the zod schemas' descriptions,
// into packages/site/src/content/generated/data-dictionary.md. The file is committed; a test checks it's current.
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { IncidentObject } from "../src/incident.ts";

export const DICTIONARY_PATH = fileURLToPath(new URL("../../site/src/content/generated/data-dictionary.md", import.meta.url));

type Row = { field: string; type: string; present: string; description: string };
type Schema = z.core.$ZodType;

/** zod 4 keeps the .describe() texts in its global registry rather than on the schema. */
const descriptionOf = (s: Schema) => z.globalRegistry.get(s)?.description;

/** Peels the optional and nullable wrappers, keeping the first description met. (Refinements aren't wrappers in zod 4.) */
function unwrap(schema: Schema): { inner: Schema; optional: boolean; nullable: boolean; description: string } {
  let s = schema;
  let optional = false;
  let nullable = false;
  let description = descriptionOf(schema);
  for (;;) {
    if (s instanceof z.ZodOptional) {
      optional = true;
      s = s.unwrap();
    } else if (s instanceof z.ZodNullable) {
      nullable = true;
      s = s.unwrap();
    } else break;
    description ??= descriptionOf(s);
  }
  return { inner: s, optional, nullable, description: description ?? "" };
}

function typeName(s: Schema): string {
  if (s instanceof z.ZodString) return "text";
  if (s instanceof z.ZodNumber) return s.format?.includes("int") ? "whole number" : "number";
  if (s instanceof z.ZodBoolean) return "true or false";
  if (s instanceof z.ZodEnum) return `one of ${s.options.map((o) => `\`${o}\``).join(", ")}`;
  if (s instanceof z.ZodObject) return "object";
  if (s instanceof z.ZodArray) {
    const element = unwrap(s.element).inner;
    return element instanceof z.ZodObject ? "list of objects" : `list of ${typeName(element)}`;
  }
  return "value";
}

function rows(shape: z.core.$ZodShape, prefix = ""): Row[] {
  return Object.entries(shape).flatMap(([key, schema]) => {
    const { inner, optional, nullable, description } = unwrap(schema);
    const field = `${prefix}${key}`;
    const present = `${optional ? "optional" : "always"}${nullable ? "; may be null" : ""}`;
    const row: Row = { field, type: typeName(inner), present, description };
    if (inner instanceof z.ZodObject) return [row, ...rows(inner.shape, `${field}.`)];
    if (inner instanceof z.ZodArray) {
      const element = unwrap(inner.element).inner;
      if (element instanceof z.ZodObject) return [row, ...rows(element.shape, `${field}[].`)];
    }
    return [row];
  });
}

const cell = (s: string) => s.replaceAll("|", "\\|").replaceAll("\n", " ");

export function renderDataDictionary(): string {
  return [
    "<!-- Written by npm run docs:schema from packages/schema/src/incident.ts. Don't edit by hand. -->",
    "",
    "| Field | Type | Present | What it holds |",
    "| --- | --- | --- | --- |",
    ...rows(IncidentObject.shape).map((r) => `| \`${r.field}\` | ${cell(r.type)} | ${r.present} | ${cell(r.description)} |`),
    "",
  ].join("\n");
}

const entry = process.argv[1];
const isMain = (() => {
  if (!entry) return false;
  try {
    const main = realpathSync(entry);
    const self = fileURLToPath(import.meta.url);
    return process.platform === "win32" ? main.toLowerCase() === self.toLowerCase() : main === self;
  } catch {
    return false;
  }
})();

if (isMain) {
  mkdirSync(dirname(DICTIONARY_PATH), { recursive: true });
  writeFileSync(DICTIONARY_PATH, renderDataDictionary());
  console.log(`Data dictionary written to ${DICTIONARY_PATH}`);
}
