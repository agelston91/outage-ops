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

/** An open issue as the tips need it. */
export type Issue = { number: number; title: string; body: string; labels: string[] };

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

/** What a tip gets: queued for review; a link already in our data; or asked for its link. */
export type TipKind = "queued" | "known" | "needs_link";
export type TipAction = { issue: number; kind: TipKind };

/** The replies, word for word as the workflow's commit job posts them (intake-workflow.test.ts checks they match). */
export const TIP_REPLIES: Record<TipKind, string> = {
  queued: "Thanks, queued for review.",
  known: "Thanks: we have this story already (published, waiting for review, or looked at before), so there is nothing more to do.",
  needs_link: "Thanks! We need a link to a news story or a utility's report of the outage: please edit the issue and add it under Source link.",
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
  const title = clip(squeeze(issue.title).replace(/^\[?tip\]?\s*[:\-–]?\s*/i, ""), 300) || clip(tip.what ?? "", 300) || "A reader's tip";
  return { url: tip.link, canonical, title, domain: new URL(tip.link).hostname.replace(/^www\./, ""), via: "tip" };
}

/** The open tips: an Article for each with a link, the issues of each link, and the issues to ask for one. */
export type Tips = { articles: Article[]; issuesOf: Map<string, number[]>; needLink: number[] };

export async function readTips(gh: GitHubApi): Promise<Tips> {
  const articles: Article[] = [];
  const issuesOf = new Map<string, number[]>();
  const needLink: number[] = [];
  for (const issue of await gh.openIssues(TIP_LABEL)) {
    const article = tipArticle(issue);
    if (!article) {
      if (!issue.labels.includes(NEEDS_LINK_LABEL)) needLink.push(issue.number);
      continue;
    }
    const known = issuesOf.get(article.canonical);
    if (known) known.push(issue.number);
    else {
      issuesOf.set(article.canonical, [issue.number]);
      articles.push(article);
    }
  }
  return { articles, issuesOf, needLink };
}

/**
 * Each tip's answer after a run: queued when its link reached the queue; known when the run had met the link before
 * (it is in no story group: seen links are left out before grouping, and a tip is never pre-filtered); none for a tip
 * not read this time (an error, or the run's cap), which a later run reads. `grouped` is every link the run grouped.
 */
export function tipActions(tips: Tips, grouped: Set<string>, queued: Set<string>): TipAction[] {
  const actions: TipAction[] = tips.needLink.map((issue) => ({ issue, kind: "needs_link" }));
  for (const [canonical, issues] of tips.issuesOf) {
    const kind: TipKind | undefined = queued.has(canonical) ? "queued" : grouped.has(canonical) ? undefined : "known";
    if (kind) for (const issue of issues) actions.push({ issue, kind });
  }
  return actions.sort((a, b) => a.issue - b.issue);
}

/** Answers the tips as the workflow's commit job does: queued and known are closed, needs_link is labelled and stays open. */
export async function applyTipActions(actions: TipAction[], gh: GitHubApi): Promise<void> {
  for (const { issue, kind } of actions) {
    await gh.comment(issue, TIP_REPLIES[kind]);
    if (kind === "needs_link") await gh.addLabel(issue, NEEDS_LINK_LABEL);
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
      const found = (await call(`/issues?state=open&labels=${encodeURIComponent(label)}&per_page=100`)) as {
        number: number;
        title?: string;
        body?: string | null;
        labels?: ({ name?: string } | string)[];
        pull_request?: unknown;
      }[];
      // The issues list has pull requests too.
      return found
        .filter((i) => i.pull_request === undefined)
        .map((i) => ({
          number: i.number,
          title: i.title ?? "",
          body: i.body ?? "",
          labels: (i.labels ?? []).flatMap((l) => (typeof l === "string" ? [l] : l.name ? [l.name] : [])),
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
