// Every link intake has already met, so nothing is read or queued twice.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { canonicalUrl } from "./canonical.ts";

async function filesIn(dir: string, ext: string): Promise<string[]> {
  try {
    return (await readdir(dir, { recursive: true, withFileTypes: true }))
      .filter((e) => e.isFile() && e.name.endsWith(ext))
      .map((e) => join(e.parentPath, e.name))
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function parse(file: string, text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${file}: not valid JSON (${(error as Error).message})`);
  }
}

/**
 * Canonical links from the incidents' sources, the queue items' articles and the rejected logs. A queue item's or
 * rejected line's own link counts as well as its stored canonical, so an item whose canonical was written by an
 * older rule (the backfill's leads) is still met again.
 */
export async function loadSeen(dataDir: string): Promise<Set<string>> {
  const seen = new Set<string>();
  const add = (url: unknown) => {
    if (typeof url !== "string") return;
    try {
      seen.add(canonicalUrl(url));
    } catch {
      // a headline-only source, or a broken link in the archive
    }
  };
  for (const file of await filesIn(join(dataDir, "incidents"), ".json")) {
    const incident = parse(file, await readFile(file, "utf8")) as { sources?: { url?: unknown }[] };
    for (const source of incident.sources ?? []) add(source.url);
  }
  for (const file of await filesIn(join(dataDir, "queue"), ".json")) {
    const item = parse(file, await readFile(file, "utf8")) as { articles?: { canonical?: unknown; url?: unknown }[] };
    for (const article of item.articles ?? []) {
      add(article.canonical);
      add(article.url);
    }
  }
  for (const file of await filesIn(join(dataDir, "rejected"), ".jsonl")) {
    const lines = (await readFile(file, "utf8")).split("\n");
    lines.forEach((line, i) => {
      if (!line.trim()) return;
      const rejected = parse(`${file}:${i + 1}`, line) as { canonical?: unknown; url?: unknown };
      add(rejected.canonical);
      add(rejected.url);
    });
  }
  return seen;
}
