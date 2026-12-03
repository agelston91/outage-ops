// How long a card has been seen: only while it is the card on screen and the tab is visible, up to 10 minutes.
// Pure code, tested in Node.

/** The most one card can log (the server caps it too). */
export const MAX_SECONDS = 600;

/**
 * The card on screen (qid:version), the time it was seen on earlier visits, the time seen on this visit so far, and
 * since when it is visible, if it is.
 */
export type Clock = { key: string; priorMs: number; seenMs: number; since: number | undefined };

/**
 * A card just shown: it starts counting at once if the tab is visible, else when it becomes visible. `priorMs` is the
 * time it was seen on earlier visits, which its seconds add up (a changed card is another key, so it starts again).
 */
export const startClock = (key: string, now: number, visible: boolean, priorMs = 0): Clock => ({ key, priorMs, seenMs: 0, since: visible ? now : undefined });

/** The tab went out of sight: what was seen so far is kept, and nothing more counts. */
export const pauseClock = (c: Clock, now: number): Clock => (c.since === undefined ? c : { ...c, seenMs: c.seenMs + (now - c.since), since: undefined });

/** The tab is in sight again. */
export const resumeClock = (c: Clock, now: number): Clock => (c.since !== undefined ? c : { ...c, since: now });

/** This visit's time in sight so far. */
const visitMs = (c: Clock, now: number): number => c.seenMs + (c.since === undefined ? 0 : now - c.since);

/** All the time the card has been in sight, over every visit, in milliseconds. */
export const totalMs = (c: Clock, now: number): number => c.priorMs + visitMs(c, now);

/** The seconds the card `key` has been seen, over every visit, at most MAX_SECONDS; 0 for any other card. */
export const clockSeconds = (c: Clock, key: string, now: number): number => (c.key !== key ? 0 : Math.min(MAX_SECONDS, totalMs(c, now) / 1000));

/** How long a card must have been in sight before A approves or X marks it: a doubled key can't act on the card that slides in. */
export const MIN_SHOWN_MS = 400;

/**
 * True once the card `key` is the one the clock is on and has been in sight for MIN_SHOWN_MS on this visit: time from
 * an earlier visit doesn't count, or a doubled key could act on a card seen before as it slides in.
 */
export const shownLongEnough = (c: Clock, key: string, now: number): boolean => c.key === key && visitMs(c, now) >= MIN_SHOWN_MS;
