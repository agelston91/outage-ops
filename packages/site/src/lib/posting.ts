// T5.1b: the site's Bluesky account, as config/posting.json names it. Its handle is "" until the owner creates the
// account (docs/runbook.md, "Posting"); the About and Data pages link it only once it is set.

export type BlueskyAccount = { handle: string; url: string };

/** A Bluesky handle: a domain name, such as glonzo.bsky.social. */
const HANDLE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)+$/i;

/** The account's profile link from config/posting.json's contents, or undefined while it has no handle (or a bad one). */
export function blueskyAccount(config: unknown): BlueskyAccount | undefined {
  const handle = (config as { handle?: unknown } | null)?.handle;
  if (typeof handle !== "string" || !HANDLE.test(handle)) return undefined;
  return { handle, url: `https://bsky.app/profile/${handle}` };
}
