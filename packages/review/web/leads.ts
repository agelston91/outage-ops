// Archive-only leads on the desk's page (T5.6). Pure code, so the tests can reach it.
import type { QueueItem } from "@oo/schema";

/** A lead nobody has read: its card's fields come from the lead's row, unchecked. */
export const unread = (q: QueueItem) => q.flags.includes("lead_unread");

/** The Wayback copy of a card's first article, when it has one over https (an archive-only lead's). */
export const copyOf = (q: QueueItem): string | undefined => {
  const url = q.articles[0]?.archive?.url;
  return url && /^https:\/\//i.test(url) ? url : undefined;
};

/** What O opens: for an unread lead its copy (else its link), for any other card its first article. Never a non-http link. */
export const openTarget = (q: QueueItem | undefined): string | undefined => {
  if (!q) return undefined;
  const url = unread(q) ? (copyOf(q) ?? q.articles[0]?.url) : q.articles[0]?.url;
  return url && /^https?:\/\//i.test(url) ? url : undefined;
};
