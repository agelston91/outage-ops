// npm run validate — checks every incident file against the schema and the reference lists.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { incidentPath, loadReference, makeIncidentSchema } from "@oo/schema";
import type { Incident } from "@oo/schema";
import { isMainModule } from "./main.ts";

export type ValidationResult = { count: number; errors: string[] };

export function listJsonFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}

export function validateIncidents(dataDir: string, refDir: string): ValidationResult {
  const schema = makeIncidentSchema(loadReference(refDir));
  const files = listJsonFiles(join(dataDir, "incidents"));
  const errors: string[] = [];
  const byId = new Map<string, Incident>();

  for (const file of files) {
    const rel = relative(dataDir, file).split(sep).join("/");
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, "utf8"));
    } catch (error) {
      errors.push(`${rel}: not valid JSON (${(error as Error).message})`);
      continue;
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) errors.push(`${rel}: ${issue.path.join(".") || "(file)"}: ${issue.message}`);
      continue;
    }
    const incident = parsed.data;
    if (incidentPath(incident) !== rel) errors.push(`${rel}: should be at ${incidentPath(incident)}`);
    if (byId.has(incident.id)) errors.push(`${rel}: duplicate id ${incident.id}`);
    byId.set(incident.id, incident);
  }

  for (const incident of byId.values()) {
    if (!incident.merged_into) continue;
    const target = byId.get(incident.merged_into);
    if (!target) errors.push(`${incident.id}: merged_into ${incident.merged_into} does not exist`);
    else if (target.status !== "published") errors.push(`${incident.id}: merged_into ${incident.merged_into} is ${target.status}, not published`);
  }
  return { count: files.length, errors };
}

if (isMainModule(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const { count, errors } = validateIncidents(join(root, "data"), join(root, "data", "reference"));
  if (errors.length > 0) {
    for (const line of errors.slice(0, 100)) console.error(line);
    if (errors.length > 100) console.error(`… and ${errors.length - 100} more`);
    console.error(`${errors.length} problem(s) in ${count} incident file(s).`);
    process.exit(1);
  }
  console.log(`${count} incident file(s) valid.`);
}
