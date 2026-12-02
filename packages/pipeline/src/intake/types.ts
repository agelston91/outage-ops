// Shapes shared by news intake (docs/PLAN.md, Phase 3).

/** How an article reached intake. */
export type Via = "gdelt" | "rss" | "tip" | "lead";

/** One news article, before anything has read it. `canonical` is the link used to recognise it again. */
export type Article = {
  url: string;
  canonical: string;
  title: string;
  /** ISO 8601 time, when known: GDELT's first-seen time or the feed's date. */
  published?: string;
  /** The site's host name, without "www.". */
  domain: string;
  language?: string;
  sourceCountry?: string;
  snippet?: string;
  via: Via;
};

/** fetch's shape, so tests can pass a fake. Real ones come from makeHttp, which sends the User-Agent. */
export type HttpGet = (url: string, init?: RequestInit) => Promise<Response>;

/** One line of data/rejected/<YYYY-MM>.jsonl: an article ruled out, by the model or a person, never queued again. */
export type RejectedLine = {
  canonical: string;
  url: string;
  title?: string;
  reason: string;
  /** ISO 8601 time of the decision. */
  at: string;
  by?: string;
  qid?: string;
};
