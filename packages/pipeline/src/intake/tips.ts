// Readers' tips (T4.4): GitHub issues filed through .github/ISSUE_TEMPLATE/outage-tip.yml, labelled `tip`. Each one's
// link becomes an Article with via "tip", which joins the run like another source: the pre-filter leaves it alone, it
// is read before the news, and it is queued even when the model doesn't read an outage in it (flagged
// tip_not_outage), so "queued for review" is true and a person decides.
//
// Reading and answering are apart, because the intake job runs third-party code with a token that can only read. The
// run reads the open tips (readTips) and works out each one's answer (tipActions): issue numbers and fixed kinds,
// which it writes to a file. The workflow's commit job, which runs no npm code, answers them with gh only once its
// push has landed (TIP_REPLIES gives the words, here and there). applyTipActions does the same for a run by hand.
import { canonicalUrl } from "./canonical.ts";
import { clip, squeeze } from "./text.ts";
import type { Article, HttpGet } from "./types.ts";

/** An open issue as the tips need it: who filed it, and when it last changed (ISO 8601), when known. */
export type Issue = { number: number; title: string; body: string; labels: string[]; author?: string; updated?: string };

/** The four calls tips make, backed by GitHub's REST API (makeGitHubApi); tests pass a fake. */
export type GitHubApi = {
  openIssues(label: string): Promise<Issue[]>;
  comment(n: number, body: string): Promise<void>;
  addLabel(n: number, label: string): Promise<void>;
  close(n: number): Promise<void>;
};

export const TIP_LABEL = "tip";
/** An issue asked for its link once: it isn't asked again, and once edited with a link it is read. */
export const NEEDS_LINK_LABEL = "needs-link";
export const QUEUED_LABEL = "queued";
/** A tip whose story the model declined to read: left open for a person, and not read again. */
export const NEEDS_PERSON_LABEL = "needs-person";
/** A tip asked for its link this long ago, and not edited since, is closed. */
export const STALE_AFTER_DAYS = 14;
/** Tips read in one run, and from one filer, at most: the rest wait for later runs, so tips can't crowd out the news. */
export const TIPS_PER_RUN = 10;
export const TIPS_PER_FILER = 3;
/** A tip whose story failed to read on this many runs (without a decline) is left for a person. */
export const TIP_MAX_FAILURES = 3;
/** Open tip issues listed at most (five pages of 100). */
export const MAX_TIP_ISSUES = 500;

/**
 * What a tip gets: queued for review; a link already in our data (an incident or a waiting card); a story the model
 * declined to read, left for a person; asked for its link; or closed after two weeks without one.
 */
export type TipKind = "queued" | "known" | "declined" | "needs_link" | "stale";
export type TipAction = { issue: number; kind: TipKind };

/** The replies, word for word as the workflow's commit job posts them (intake-workflow.test.ts checks they match). */
export const TIP_REPLIES: Record<TipKind, string> = {
  queued: "Thanks, queued for review.",
  known: "Thanks: we have this story already (published, waiting for review, or looked at before), so there is nothing more to do.",
  declined: "Thanks. Our automatic reader couldn't read this story, so a person will look at it here.",
  needs_link: "Thanks! We need a link to a news story or a utility's report of the outage: please edit the issue and add it under Source link.",
  stale: "Closing this tip: it has had no link for two weeks. Please file it again with a link to the story.",
};

/** The issue form's fields, by their headings in outage-tip.yml. */
const FIELDS = { link: "Source link", what: "What happened", date: "Date", place: "Place" } as const;
export type Tip = { link?: string; what?: string; date?: string; place?: string };

/**
 * A host a news story can live on: a dotted name, not an IP address, localhost or a name for the local network. A
 * reader picks a tip's link, and the intake job fetches it, so a link to the runner's own network counts as no link.
 */
function publicHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (h.startsWith("[") || /^[\d.]+$/.test(h) || /^0x/i.test(h)) return false;
  if (!h.includes(".") || /(^|\.)(localhost|local|internal|intranet|lan|home|corp|arpa)$/.test(h)) return false;
  return true;
}

/**
 * An issue form's body: each field under its "### " heading. A field left empty ("_No response_") is absent. The link
 * is the first http(s) address in its field that parses; anything else there is ignored.
 */
export function parseTip(body: string): Tip {
  const sections = new Map<string, string>();
  let heading: string | undefined;
  let lines: string[] = [];
  const keep = () => {
    if (heading !== undefined) sections.set(heading, lines.join("\n").trim());
  };
  for (const line of body.replace(/\r\n?/g, "\n").split("\n")) {
    if (line.startsWith("### ")) {
      keep();
      heading = line.slice(4).trim().toLowerCase();
      lines = [];
    } else lines.push(line);
  }
  keep();
  const field = (name: string) => {
    const text = sections.get(name.toLowerCase());
    return text && text !== "_No response_" ? text : undefined;
  };
  const tip: Tip = {};
  const linkText = field(FIELDS.link);
  const link = linkText?.split(/[\s<>()[\]]+/).find((w) => /^https?:\/\//i.test(w) && URL.canParse(w) && publicHost(new URL(w).hostname));
  if (link) tip.link = link;
  for (const key of ["what", "date", "place"] as const) {
    const text = field(FIELDS[key]);
    if (text) tip[key] = clip(squeeze(text), 500);
  }
  return tip;
}

/**
 * An issue's tip as an Article: its link, and for a headline the issue's title without the form's "Tip:" (the model
 * reads the story's own page; the reader's words go no further than the issue). None without a link.
 */
export function tipArticle(issue: Issue): Article | undefined {
  const tip = parseTip(issue.body);
  if (!tip.link) return undefined;
  let canonical: string;
  try {
    canonical = canonicalUrl(tip.link);
  } catch {
    return undefined;
  }
  // The form's "Tip: " (or "[Tip]"), and only as a word of its own: "Tipperary blackout" keeps its first word.
  const title = clip(squeeze(issue.title).replace(/^(?:\[tip\]|tip\s*[:\-–—])\s*/i, ""), 300) || clip(tip.what ?? "", 300) || "A reader's tip";
  return { url: tip.link, canonical, title, domain: new URL(tip.link).hostname.replace(/^www\./, ""), via: "tip" };
}

/**
 * The open tips this run reads: an Article for each with a link, the issues of each link, the issues to ask for one,
 * those asked two weeks ago and never given one, and how many wait for later runs (over TIPS_PER_RUN, or a filer's
 * TIPS_PER_FILER).
 */
export type Tips = { articles: Article[]; issuesOf: Map<string, number[]>; needLink: number[]; stale: number[]; waiting: number };

export async function readTips(gh: GitHubApi, now: Date = new Date()): Promise<Tips> {
  const tips: Tips = { articles: [], issuesOf: new Map(), needLink: [], stale: [], waiting: 0 };
  const byFiler = new Map<string, number>();
  const staleBefore = now.getTime() - STALE_AFTER_DAYS * 86_400_000;
  // Oldest first, so each tip gets its turn.
  for (const issue of [...(await gh.openIssues(TIP_LABEL))].sort((a, b) => a.number - b.number)) {
    if (issue.labels.includes(NEEDS_PERSON_LABEL)) continue;
    const article = tipArticle(issue);
    if (!article) {
      if (!issue.labels.includes(NEEDS_LINK_LABEL)) tips.needLink.push(issue.number);
      else if (issue.updated && Date.parse(issue.updated) < staleBefore) tips.stale.push(issue.number);
      continue;
    }
    const known = tips.issuesOf.get(article.canonical);
    if (known) {
      known.push(issue.number);
      continue;
    }
    const filer = issue.author ?? "";
    if (tips.articles.length >= TIPS_PER_RUN || (filer && (byFiler.get(filer) ?? 0) >= TIPS_PER_FILER)) {
      tips.waiting++;
      continue;
    }
    if (filer) byFiler.set(filer, (byFiler.get(filer) ?? 0) + 1);
    tips.issuesOf.set(article.canonical, [issue.number]);
    tips.articles.push(article);
  }
  return tips;
}

/**
 * Each tip's answer after a run: queued when its link reached the queue; declined when the model declined to read
 * its story; known when the run had met the link before (it is in no story group: seen links are left out before
 * grouping, except a tip's that only a model had ruled out, and a tip is never pre-filtered); none for a tip not read
 * this time (an error, or the run's cap), which a later run reads, until its reading has failed on TIP_MAX_FAILURES
 * runs (`failures`, from the run lines): then it is declined too, so it stops taking a place every run. `grouped` is
 * every link the run grouped.
 */
export function tipActions(tips: Tips, grouped: Set<string>, queued: Set<string>, declined: Set<string> = new Set(), failures: Map<string, number> = new Map()): TipAction[] {
  const actions: TipAction[] = [...tips.needLink.map((issue) => ({ issue, kind: "needs_link" as const })), ...tips.stale.map((issue) => ({ issue, kind: "stale" as const }))];
  for (const [canonical, issues] of tips.issuesOf) {
    const failedOut = (failures.get(canonical) ?? 0) >= TIP_MAX_FAILURES;
    const kind: TipKind | undefined = queued.has(canonical) ? "queued" : declined.has(canonical) || failedOut ? "declined" : grouped.has(canonical) ? undefined : "known";
    if (kind) for (const issue of issues) actions.push({ issue, kind });
  }
  return actions.sort((a, b) => a.issue - b.issue);
}

/**
 * Answers the tips as the workflow's commit job does: queued, known and stale are closed; needs_link and declined
 * are labelled and stay open.
 */
export async function applyTipActions(actions: TipAction[], gh: GitHubApi): Promise<void> {
  for (const { issue, kind } of actions) {
    await gh.comment(issue, TIP_REPLIES[kind]);
    if (kind === "needs_link") await gh.addLabel(issue, NEEDS_LINK_LABEL);
    else if (kind === "declined") await gh.addLabel(issue, NEEDS_PERSON_LABEL);
    else {
      if (kind === "queued") await gh.addLabel(issue, QUEUED_LABEL);
      await gh.close(issue);
    }
  }
}

/** GitHub's REST API for one repository ("owner/name"), with a token; every request goes through makeHttp's `http`. */
export function makeGitHubApi(repo: string, token: string, http: HttpGet): GitHubApi {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`"${repo}" is not a repository (owner/name)`);
  const base = `https://api.github.com/repos/${repo}`;
  const call = async (path: string, method = "GET", body?: unknown): Promise<unknown> => {
    const res = await http(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) throw new Error(`GitHub ${method} ${path}: HTTP ${res.status}`);
    return res.status === 204 ? undefined : res.json();
  };
  return {
    async openIssues(label) {
      type Raw = { number: number; title?: string; body?: string | null; labels?: ({ name?: string } | string)[]; pull_request?: unknown; user?: { login?: string } | null; updated_at?: string };
      const found: Raw[] = [];
      // Oldest first, a page at a time, up to MAX_TIP_ISSUES.
      for (let page = 1; found.length < MAX_TIP_ISSUES; page++) {
        const batch = (await call(`/issues?state=open&labels=${encodeURIComponent(label)}&sort=created&direction=asc&per_page=100&page=${page}`)) as Raw[];
        found.push(...batch);
        if (batch.length < 100) break;
      }
      // The issues list has pull requests too.
      return found
        .filter((i) => i.pull_request === undefined)
        .map((i) => ({
          number: i.number,
          title: i.title ?? "",
          body: i.body ?? "",
          labels: (i.labels ?? []).flatMap((l) => (typeof l === "string" ? [l] : l.name ? [l.name] : [])),
          ...(i.user?.login ? { author: i.user.login } : {}),
          ...(i.updated_at ? { updated: i.updated_at } : {}),
        }));
    },
    async comment(n, body) {
      await call(`/issues/${n}/comments`, "POST", { body });
    },
    async addLabel(n, label) {
      await call(`/issues/${n}/labels`, "POST", { labels: [label] });
    },
    async close(n) {
      await call(`/issues/${n}`, "PATCH", { state: "closed", state_reason: "completed" });
    },
  };
}
