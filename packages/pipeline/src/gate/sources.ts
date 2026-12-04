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

/**
 * The item's independent sources. Articles are grouped as copies of one headline (preclusterByTitle, each with its
 * link's domain), and headlines with the same words share a group however short. Groups are taken in that order: a
 * group is one source when one of its domains hasn't been counted yet, and then all its domains count as seen.
 * Platforms' links and tips' links never count.
 */
export function independentSources(articles: NonNullable<ReviewLine["articles"]>, d: Domains): number {
  const items: Article[] = articles.map((a) => {
    const domain = registrableDomain(a.url, d.suffixes);
    return { url: a.url, canonical: a.url, title: a.title, domain, via: a.via, ...(a.published ? { published: a.published } : {}) };
  });
  // Copy groups, then any two whose headlines have the same words joined.
  const groups = preclusterByTitle(items).map((g) => ({ members: g, keys: new Set(g.map((a) => [...titleWords(a)].sort().join(" "))) }));
  const parent = groups.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i] as number)));
  const owner = new Map<string, number>();
  groups.forEach((g, i) => {
    for (const k of g.keys) {
      const o = owner.get(k);
      if (o === undefined) owner.set(k, i);
      else parent[find(i)] = find(o);
    }
  });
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
