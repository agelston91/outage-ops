// The desk's open work, in one count across every list (docs/PLAN.md T5.6; T5.2b and T5.4 add their lists): the
// leads' cap and the desk's header read it.
import { readdir } from "node:fs/promises";
import { join } from "node:path";

async function jsonFiles(dir: string): Promise<number> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isFile() && e.name.endsWith(".json")).length;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw error;
  }
}

/** The open items in every desk list: the queue files, and this machine's stubs of archive-only leads. */
export async function openWork(dataDir: string): Promise<{ total: number; lists: Record<string, number> }> {
  const lists = { queue: await jsonFiles(join(dataDir, "queue")), leads: await jsonFiles(join(dataDir, "leads", "local")) };
  return { total: Object.values(lists).reduce((a, b) => a + b, 0), lists };
}
