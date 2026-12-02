// Copies of one story (wire copies, syndicated reprints) grouped by headline before any model call, so a story is
// read once. Different headlines about one outage stay apart here; T3.5 clusters them after extraction. A wrong
// join costs more than a missed one (a follow-up with a new count would never be read), so joining is strict.
import type { Article } from "./types.ts";

const SIMILAR = 0.8;
const WINDOW_MS = 48 * 3_600_000;
/** Shorter headlines ("Live updates: Winter storm") can't tell a copy from a different story, so they never group. */
const MIN_WORDS = 5;
const MAX_OUTLET_WORDS = 6;

const letters = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const isDomain = (s: string) => /^[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|ca|us|news|tv|info|co\.uk|com\.au)$/i.test(s.trim());

/** A trailing segment that names the article's site: "KSNT" on ksnt.com, "The Denver Post" on denverpost.com. */
function namesSite(tail: string, domain: string): boolean {
  const site = letters(domain.split(".")[0] ?? "");
  const t = letters(tail);
  return site.length >= 3 && t.length >= 3 && (site.includes(t) || t.includes(site));
}

/**
 * The headline without trailing outlet names, tags and sections: " | KAKE", " – NBC 5 Dallas-Fort Worth",
 * " | Local News | nwitimes.com", " (AP)". GDELT writes hyphens with spaces ("high - risk"), so after a spaced
 * hyphen only a tail that names the site, or is a domain, counts as the outlet.
 */
export function withoutOutlet(title: string, domain: string): string {
  let t = title.trim();
  for (let round = 0; round < 4; round++) {
    const tag = /\s*[([](?:ap|reuters|afp|cp|upi|video|watch|photos?|updated?)[)\]]$/iu.exec(t);
    if (tag) {
      t = t.slice(0, tag.index).trim();
      continue;
    }
    const seps = [...t.matchAll(/\s([|–—-])\s/gu)];
    let cut = -1;
    for (let i = seps.length - 1; i >= 0; i--) {
      const m = seps[i] as RegExpExecArray;
      const tail = t.slice(m.index + m[0].length).trim();
      const words = tail.split(/\s+/).length;
      const outlet =
        m[1] === "-"
          ? !/\s[|–—-]\s/u.test(tail) && (namesSite(tail, domain) || isDomain(tail))
          : (/^[\p{Lu}\p{N}]/u.test(tail) && words <= MAX_OUTLET_WORDS) || isDomain(tail) || namesSite(tail, domain);
      if (outlet) {
        cut = m.index;
        break;
      }
    }
    if (cut < 0) break;
    t = t.slice(0, cut).trim();
  }
  return t;
}

/**
 * A headline's words for comparison: without the outlet, lower-cased, without punctuation, with thousands
 * separators joined (GDELT's "40 , 000" as 40000). The headline itself is never changed.
 */
export function titleWords(a: Article): Set<string> {
  const title = withoutOutlet(a.title.normalize("NFKC"), a.domain).replace(/(\d)[,.] ?(\d{3})\b/g, "$1$2");
  return new Set(
    title
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean),
  );
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  const all = a.size + b.size - shared;
  return all === 0 ? 0 : shared / all;
}

type Item = { a: Article; index: number; words: Set<string>; numbers: string[]; time: number };

/** Two headlines that each have a number the other lacks (4,000 against 6,500) are different reports. */
const conflict = (x: Item, y: Item) => x.numbers.some((n) => !y.words.has(n)) && y.numbers.some((n) => !x.words.has(n));

const earlier = (x: Item, y: Item) => {
  if (Number.isNaN(x.time) !== Number.isNaN(y.time)) return Number.isNaN(x.time) ? 1 : -1;
  return (Number.isNaN(x.time) ? 0 : x.time - y.time) || x.index - y.index;
};

/**
 * Groups copies of one headline. Articles are taken earliest first, undated ones last. One joins a group when its
 * headline shares at least 80% of its words (Jaccard) with every member, it has no number a member lacks while
 * the member has one it lacks, and it is within 48 hours of the group's first dated article. Groups come out
 * earliest first.
 */
export function preclusterByTitle(articles: Article[]): Article[][] {
  const items: Item[] = articles.map((a, index) => {
    const words = titleWords(a);
    return { a, index, words, numbers: [...words].filter((w) => /^\d/.test(w)), time: a.published ? Date.parse(a.published) : Number.NaN };
  });
  const groups: { members: Item[]; first: number }[] = [];
  for (const item of [...items].sort(earlier)) {
    let best: (typeof groups)[number] | undefined;
    let bestScore = 0;
    if (item.words.size >= MIN_WORDS) {
      for (const group of groups) {
        if (!Number.isNaN(item.time) && !Number.isNaN(group.first) && item.time - group.first > WINDOW_MS) continue;
        let score = 1;
        for (const member of group.members) {
          score = member.words.size < MIN_WORDS || conflict(item, member) ? 0 : Math.min(score, jaccard(item.words, member.words));
          if (score < SIMILAR) break;
        }
        if (score >= SIMILAR && score > bestScore) {
          best = group;
          bestScore = score;
        }
      }
    }
    if (best) {
      best.members.push(item);
      if (Number.isNaN(best.first)) best.first = item.time;
    } else groups.push({ members: [item], first: item.time });
  }
  return groups.map((g) => g.members.map((m) => m.a));
}
