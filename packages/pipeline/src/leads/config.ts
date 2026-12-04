// config/leads.json (docs/PLAN.md T5.6): the owner's rights entry and the leads' limits. A module of its own, with no
// heavy imports, so npm run validate (and the site's build, which runs it) can check the file.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const LEADS_CONFIG_PATH = join(fileURLToPath(new URL("../../../../", import.meta.url)), "config/leads.json");

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const LeadsConfigSchema = z.strictObject({
  /**
   * The owner's decision on using Eaton's rows. Without it intake leaves the source out and the desk's L refuses;
   * removing it stops both. The survey and --status don't need it.
   */
  rights: z.strictObject({ decided: Day, note: z.string().min(1) }).optional(),
  /** Leads a UTC day brings to the desk at most, intake's and L's together. */
  dailyCap: z.number().int().min(0).default(5),
  /** While archive-only leads wait, the day's leads intake leaves for L. */
  archiveShare: z.number().int().min(0).default(2),
  /** No lead reaches the desk while this much open work waits. */
  maxOpenWork: z.number().int().min(0).default(20),
  /** Leads one intake run checks at most. */
  maxChecksPerRun: z.number().int().min(0).default(20),
});
export type LeadsConfig = z.infer<typeof LeadsConfigSchema>;

/**
 * config/leads.json, checked. No file means the defaults with no rights entry: leads off. A file that can't be read,
 * isn't JSON or doesn't fit the schema throws, naming the file.
 */
export function loadLeadsConfig(path = LEADS_CONFIG_PATH): LeadsConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return LeadsConfigSchema.parse({});
    throw new Error(`${path}: ${(error as Error).message}`, { cause: error });
  }
  try {
    return LeadsConfigSchema.parse(JSON.parse(text));
  } catch (error) {
    const issues = error instanceof z.ZodError ? error.issues.map((i) => `${i.path.join(".") || "(file)"}: ${i.message}`).join("; ") : (error as Error).message;
    throw new Error(`${path}: ${issues}`, { cause: error });
  }
}
