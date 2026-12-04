// T5.2: how many independent outlets reported an item. Wire copies, reprints and platforms (YouTube, Yahoo, MSN…)
// are one source at most, and a platform or a reader's tip never counts.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReviewLine } from "@oo/schema";
import { z } from "zod";
import { preclusterByTitle, titleWords } from "../intake/precluster.ts";
import type { Article } from "../intake/types.ts";

export type Domains = { platforms: Set<string>; suffixes: Set<string> };

const DomainName = z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, "a lower-case domain name");
const DomainsSchema = z.strictObject({ platforms: z.array(DomainName), suffixes: z.array(DomainName) });

export const DEFAULT_REFERENCE_DIR = fileURLToPath(new URL("../../../../data/reference/", import.meta.url));

/** data/reference/domains.json: the platforms that never count as a source, and the two-part suffixes (co.uk…). */
export function loadDomains(refDir = DEFAULT_REFERENCE_DIR): Domains {
  const file = join(refDir, "domains.json");
  const parsed = DomainsSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
  if (!parsed.success) throw new Error(`${file}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(file)"}: ${i.message}`).join("; ")}`);
  return { platforms: new Set(parsed.data.platforms), suffixes: new Set(parsed.data.suffixes) };
}

/** The host without "www.", cut to its last two labels, or three under a two-part suffix: news.yahoo.com → yahoo.com. */
export function registrableDomain(url: string, suffixes: Set<string>): string {
  const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  if (/^[\d.]+$/.test(host) || host.startsWith("[")) return host;
  const labels = host.split(".");
  const keep = labels.length >= 3 && suffixes.has(labels.slice(-2).join(".")) ? 3 : 2;
  return labels.slice(-keep).join(".");
}

/** Headline words of one story's copies: the same words, or one's 5 words or more all in the other. */
const SUBSET_MIN_WORDS = 5;
function sameStory(x: Set<string>, y: Set<string>): boolean {
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  if (small.size === 0) return false;
  if (small.size < SUBSET_MIN_WORDS && small.size !== big.size) return false;
  for (const w of small) if (!big.has(w)) return false;
  return true;
}

/**
 * The item's independent sources. Articles are grouped as copies of one headline (preclusterByTitle, each with its
 * link's domain), and headlines with the same words share a group however short, as do a headline and a longer one
 * holding all its 5 words or more (a copy that gained a tail). Groups are taken in that order: a
 * group is one source when one of its domains hasn't been counted yet, and then all its domains count as seen.
 * Platforms' links and tips' links never count.
 */
export function independentSources(articles: NonNullable<ReviewLine["articles"]>, d: Domains): number {
  const items: Article[] = articles.map((a) => {
    const domain = registrableDomain(a.url, d.suffixes);
    return { url: a.url, canonical: a.url, title: a.title, domain, via: a.via, ...(a.published ? { published: a.published } : {}) };
  });
  // Copy groups, then any two joined where a headline of one has the same words as one of the other, or, with 5
  // words or more, only words of it: a copy that gained a tail ("… in northeast Wisconsin") is still the copy.
  const groups = preclusterByTitle(items).map((g) => ({ members: g, words: g.map((a) => titleWords(a)) }));
  const parent = groups.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i] as number)));
  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; j++) {
      const copies = (groups[i]?.words ?? []).some((x) => (groups[j]?.words ?? []).some((y) => sameStory(x, y)));
      if (copies) parent[find(j)] = find(i);
    }
  }
  // In the order of each joined group's first copy group.
  const joined = new Map<number, Article[]>();
  groups.forEach((g, i) => joined.set(find(i), [...(joined.get(find(i)) ?? []), ...g.members]));
  const seen = new Set<string>();
  let count = 0;
  for (const group of joined.values()) {
    const domains = new Set(group.filter((a) => a.via !== "tip" && !d.platforms.has(a.domain)).map((a) => a.domain));
    if ([...domains].some((x) => !seen.has(x))) count++;
    for (const x of domains) seen.add(x);
  }
  return count;
}
