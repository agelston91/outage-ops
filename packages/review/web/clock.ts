// How long a card has been seen: only while it is the card on screen and the tab is visible, up to 10 minutes.
// Pure code, tested in Node.

/** The most one card can log (the server caps it too). */
export const MAX_SECONDS = 600;

/** The card on screen (qid:version), the time it has been seen so far, and since when it is visible, if it is. */
export type Clock = { key: string; seenMs: number; since: number | undefined };

/** A card just shown: it starts counting at once if the tab is visible, else when it becomes visible. */
export const startClock = (key: string, now: number, visible: boolean): Clock => ({ key, seenMs: 0, since: visible ? now : undefined });

/** The tab went out of sight: what was seen so far is kept, and nothing more counts. */
export const pauseClock = (c: Clock, now: number): Clock => (c.since === undefined ? c : { ...c, seenMs: c.seenMs + (now - c.since), since: undefined });

/** The tab is in sight again. */
export const resumeClock = (c: Clock, now: number): Clock => (c.since !== undefined ? c : { ...c, since: now });

/** The seconds the card `key` has been seen, at most MAX_SECONDS; 0 for any other card. */
export const clockSeconds = (c: Clock, key: string, now: number): number =>
  c.key !== key ? 0 : Math.min(MAX_SECONDS, (c.seenMs + (c.since === undefined ? 0 : now - c.since)) / 1000);

/** How long a card must have been in sight before A approves or X marks it: a doubled key can't act on the card that slides in. */
export const MIN_SHOWN_MS = 400;

/** True once the card `key` is the one the clock is on and has been in sight for MIN_SHOWN_MS. */
export const shownLongEnough = (c: Clock, key: string, now: number): boolean => c.key === key && clockSeconds(c, key, now) * 1000 >= MIN_SHOWN_MS;
