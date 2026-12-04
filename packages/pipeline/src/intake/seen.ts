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
  return (await loadSeenParts(dataDir)).seen;
}

/**
 * The links met (loadSeen), and of them the ones only a model ruled out: in no incident or queue item, and rejected
 * only by a model's verdict (model:not_outage, model:declined), never by a person. A reader's tip with such a link
 * is read again (T4.4), so a person, not the model alone, decides it.
 */
export async function loadSeenParts(dataDir: string): Promise<{ seen: Set<string>; modelOnly: Set<string> }> {
  const seen = new Set<string>();
  const byPerson = new Set<string>();
  const byModel = new Set<string>();
  const canonical = (url: unknown) => {
    if (typeof url !== "string") return undefined;
    try {
      return canonicalUrl(url);
    } catch {
      return undefined; // a headline-only source, or a broken link in the archive
    }
  };
  const add = (url: unknown, into: Set<string> = byPerson) => {
    const c = canonical(url);
    if (c === undefined) return;
    seen.add(c);
    into.add(c);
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
      const rejected = parse(`${file}:${i + 1}`, line) as { canonical?: unknown; url?: unknown; reason?: unknown };
      const into = typeof rejected.reason === "string" && rejected.reason.startsWith("model:") ? byModel : byPerson;
      add(rejected.canonical, into);
      add(rejected.url, into);
    });
  }
  return { seen, modelOnly: new Set([...byModel].filter((c) => !byPerson.has(c))) };
}
