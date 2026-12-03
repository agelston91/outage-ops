// Marked cards and bulk rejects: what each card logs, which marks survive a reload, and which card to show after.
// Pure code, tested in Node.

/** A marked card: the version that was on screen when it was marked, and its seconds on screen until then. */
export type Mark = { version: string; seconds: number };
export type Marks = ReadonlyMap<string, Mark>;

/**
 * Each card of a bulk reject, with the version it was marked at (the server refuses a card that has changed since)
 * and its seconds: its time on screen before it was marked, plus an even share of the time spent choosing the reason.
 * The server rounds them to a tenth.
 */
export function bulkTimes(marks: Marks, qids: readonly string[], choosingSeconds: number): { qid: string; version: string; seconds: number }[] {
  const share = qids.length > 0 ? choosingSeconds / qids.length : 0;
  return qids.map((qid) => {
    const mark = marks.get(qid);
    return { qid, version: mark?.version ?? "", seconds: (mark?.seconds ?? 0) + share };
  });
}

/**
 * The marks that survive a reload: on cards still listed at the version they were marked at. `changed` names the
 * cards whose mark was dropped because they changed (a card that's gone was decided). Unchanged marks keep the map.
 */
export function pruneMarks(marks: Marks, listed: readonly { qid: string; version: string }[]): { still: Marks; changed: string[] } {
  const versions = new Map(listed.map((q) => [q.qid, q.version]));
  const changed = [...marks].filter(([qid, mark]) => versions.has(qid) && versions.get(qid) !== mark.version).map(([qid]) => qid);
  const kept = [...marks].filter(([qid, mark]) => versions.get(qid) === mark.version);
  return { still: kept.length === marks.size ? marks : new Map(kept), changed };
}

/** The marks without the given cards (those a bulk reject took): a card marked meanwhile keeps its mark. */
export function unmark(marks: Marks, qids: readonly string[]): Marks {
  if (!qids.some((qid) => marks.has(qid))) return marks;
  return new Map([...marks].filter(([qid]) => !qids.includes(qid)));
}

/**
 * The card to show after a bulk reject: the card on screen when it isn't one of those rejected, else the first card
 * after it that stays, else the nearest one before it; undefined when none stays.
 */
export function nextAfter(items: readonly { qid: string }[], index: number, rejecting: readonly string[]): string | undefined {
  const stays = (q: { qid: string }) => !rejecting.includes(q.qid);
  const after = items.slice(index).find(stays);
  if (after) return after.qid;
  return items.slice(0, index).reverse().find(stays)?.qid;
}
