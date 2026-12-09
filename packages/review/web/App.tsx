// The review desk: the queue down the side, the current card beside it, and the keyboard to decide. Every decision
// sends the seconds the card was on screen, for the review log (T5.2's gate), and the version of the card it was made
// on, so a card that changed meanwhile is shown again instead of being decided unseen.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { IncidentInput } from "@oo/schema";
import { UNREAD_LEAD_APPROVE, UNREAD_LEAD_MERGE, VIEWS, typedHeadline, draftIncident, inView, translateTarget, translatorUrl } from "../shared/input.ts";
import type { QueueEntry, View } from "../shared/input.ts";
import { ApiError, DESK_STALE, approve, getMeta, getNear, getQueue, getReference, merge, reject, rejectMany, releaseLead } from "./api.ts";
import type { NearIncident } from "./api.ts";
import { Duplicates, mergeTargets } from "./Duplicates.tsx";
import { EditForm } from "./EditForm.tsx";
import { EditPublished } from "./EditPublished.tsx";
import { OfficialView } from "./OfficialView.tsx";
import type { FormReference } from "./form.ts";
import { openTarget, unread } from "./leads.ts";
import { QueueCard, missing } from "./QueueCard.tsx";
import { QueueList } from "./QueueList.tsx";
import { clockSeconds, pauseClock, resumeClock, shownLongEnough, startClock, totalMs } from "./clock.ts";
import type { Clock } from "./clock.ts";
import { bulkTimes, nextAfter, pruneMarks, unmark } from "./marks.ts";
import type { Marks } from "./marks.ts";
import { useKeys } from "./useKeys.ts";

type Filter = View;
const FILTERS = VIEWS;
const LABELS: Record<Filter, string> = { news: "News and tips", leads: "Leads", all: "All" };
const REASONS: [string, string][] = [
  ["not_outage", "not an outage report"],
  ["duplicate", "a duplicate"],
  ["not_enough_info", "not enough to go on"],
  ["out_of_scope", "out of scope"],
  ["other", "other"],
  ["source_gone", "the source is gone: neither the article nor a copy reads"],
];

const KEYS: [string, string][] = [
  ["J / K", "next / previous card (or ↓ / ↑)"],
  ["A", "approve the card as it stands"],
  ["E", "edit the card, then approve it (Ctrl+Enter)"],
  ["M, then 1–9", "merge the card into a published incident near it (R switches to the reasons)"],
  ["R, then 1–6", "reject the card, or every marked card, with a reason (M switches to the merge list)"],
  ["X", "mark or unmark the card and go to the next, to reject several at once"],
  ["P", "correct or retract a published incident, found by its id or headline words (Esc goes back)"],
  ["O", "open the first article (a lead nobody has read: its Wayback copy)"],
  ["T", "open the first article in another language (or the first article, while its English isn't checked yet) through Google Translate, in a new tab: it sends the article's link to Google from this browser, so with your Google sign-in (O, or the browser's own Translate, does without; Firefox translates on the device)"],
  ["L", "release the newest lead that has only a Wayback copy, as a card (at most 5 leads a day)"],
  ["F", "show news and tips, the leads, or all (in DOE reports: the candidates or the linked pairs)"],
  ["V", "switch between the queue and DOE reports: Y links DOE's report to the incident, N dismisses the pair (or unlinks a linked one), O opens the incident's first source"],
  ["Space", "scroll a long card (Shift+Space back)"],
  ["?", "show or hide these keys"],
  ["Esc", "cancel"],
];

/** For a card a reviewer can't read, in the help and the reject dialog (T4.1b). */
const CANT_READ = "Can't read a card? J skips it; it stays in the queue. Don't reject it or mark it with X: a reject drops the outage and its links for good, and the desk can't undo it.";

/**
 * What a reject acts on, fixed when R is pressed: the marked cards, or the card shown (`key`: the card on screen
 * then, which must still be the one on screen when the reason is picked).
 */
type Rejecting = { qids: string[]; bulk: boolean; key: string };
/** The card to show after a decision: `ok` when it worked, `failed` when it didn't (the queue reloads either way). */
type Keep = { ok?: string; failed?: string };
/** The merge list for the card `key` (its incidents arrive after M is pressed). */
/** `title`: an unread lead's headline, typed from its copy before the list opens (T5.6). */
type Merging = { key: string; near?: NearIncident[]; title?: string };
/** A card as shown: its qid and version. A changed card is a different card to look at. */
const cardKey = (q: QueueEntry | undefined) => (q ? `${q.qid}:${q.version}` : "");

export function App() {
  const [filter, setFilter] = useState<Filter>("news");
  const filterNow = useRef<Filter>(filter);
  filterNow.current = filter;
  const [items, setItems] = useState<QueueEntry[]>([]);
  /** False until the shown filter's list has arrived, so an empty page never claims an empty queue. */
  const [loaded, setLoaded] = useState(false);
  const [index, setIndex] = useState(0);
  /** The marked cards, each with the version on screen when it was marked and its seconds until then. */
  const [marked, setMarked] = useState<Marks>(new Map());
  const markedNow = useRef<Marks>(marked);
  markedNow.current = marked;
  const [rejecting, setRejecting] = useState<Rejecting | null>(null);
  /** E: the card is open in the edit form. M: the merge list is open. */
  const [editing, setEditing] = useState(false);
  const [merging, setMerging] = useState<Merging | null>(null);
  /** P: correcting or retracting a published incident, in place of the queue (T4.4). */
  const [fixing, setFixing] = useState(false);
  const [help, setHelp] = useState(false);
  /** V: the queue, or DOE's reports beside the incidents they may be (T5.4). */
  const [view, setView] = useState<"queue" | "doe">("queue");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [reviewer, setReviewer] = useState("");
  const [mapStyle, setMapStyle] = useState("offline");
  /** The folder of a copy the desk reviews, which the page names so a trial desk's tab can't pass for the real one. */
  const [copyDir, setCopyDir] = useState<string>();
  /** The open work in every desk list (T5.6), from the meta, refreshed after each decision. */
  const [openWork, setOpenWork] = useState<number>();
  /** This tab's desk has stopped and another holds the port: nothing more is sent until the page is reloaded. */
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const onStale = () => setStale(true);
    window.addEventListener(DESK_STALE, onStale);
    return () => window.removeEventListener(DESK_STALE, onStale);
  }, []);
  const [reference, setReference] = useState<FormReference | undefined>(undefined);
  /**
   * Which card is on screen and how long it has been seen, set as the page commits it (a layout effect, before any
   * key can land). It counts only while the tab is visible, up to 10 minutes.
   */
  const clock = useRef<Clock>(startClock("", 0, false));
  /** Each card's time in sight on earlier visits (by qid:version), so its seconds add up when the reviewer comes back. */
  const seenBefore = useRef(new Map<string, number>());
  /** The time spent choosing a bulk reject's reason, counted the same way: only while the tab is visible. */
  const choosing = useRef<Clock>(startClock("", 0, false));
  // A ref as well as state: a second key press must not send a second decision before the page re-renders.
  const sending = useRef(false);
  const loads = useRef(0);

  /**
   * Reloads the queue for a filter. Only the latest load counts, so a slower answer for another filter can't replace
   * it. The card `keep` stays shown while it is still there; otherwise the card that took the old one's place. A mark
   * stays only on a card still listed at the version it was marked at; the cards whose marks were dropped because
   * they changed are returned, to be told.
   */
  const load = useCallback(async (f: Filter, keep?: string): Promise<string[]> => {
    const seq = ++loads.current;
    const list = (await getQueue()).filter((q) => inView(q, f));
    if (seq !== loads.current) return [];
    setItems(list);
    setLoaded(true);
    const kept = keep === undefined ? -1 : list.findIndex((q) => q.qid === keep);
    setIndex((i) => (kept >= 0 ? kept : Math.min(i, Math.max(0, list.length - 1))));
    const { still, changed } = pruneMarks(markedNow.current, list);
    if (still !== markedNow.current) {
      markedNow.current = still;
      setMarked(still);
    }
    return changed;
  }, []);

  useEffect(() => {
    getMeta()
      .then((m) => {
        setReviewer(m.reviewer);
        setMapStyle(m.mapStyle);
        setOpenWork(m.openWork);
        if (m.data?.copy) {
          setCopyDir(m.data.dir);
          document.title = "Review desk: a copy of the data";
        }
      })
      .catch(() => setReviewer(""));
    getReference()
      .then(setReference)
      .catch((error: unknown) => setStatus(`Couldn't load the form's lists: ${(error as Error).message}`));
  }, []);
  useEffect(() => {
    // The old filter's cards go at once: none of them can be decided under "Loading…".
    setItems([]);
    setLoaded(false);
    setIndex(0);
    markedNow.current = new Map();
    setMarked(markedNow.current);
    setRejecting(null);
    load(filter).catch((error: unknown) => setStatus(`Couldn't load the queue: ${(error as Error).message}`));
  }, [filter, load]);

  const current = items[index];
  // Only while the queue is on screen: the DOE view (V) pauses the card's clock.
  const currentKey = view === "queue" ? cardKey(current) : "";
  useLayoutEffect(() => {
    const now = performance.now();
    const left = clock.current;
    if (left.key) seenBefore.current.set(left.key, totalMs(left, now));
    clock.current = startClock(currentKey, now, document.visibilityState === "visible", seenBefore.current.get(currentKey) ?? 0);
    // The form and the merge list belong to the card they were opened on.
    setEditing(false);
    setMerging(null);
  }, [currentKey]);
  useEffect(() => {
    const onVisibility = () => {
      const now = performance.now();
      const visible = document.visibilityState === "visible";
      clock.current = visible ? resumeClock(clock.current, now) : pauseClock(clock.current, now);
      choosing.current = visible ? resumeClock(choosing.current, now) : pauseClock(choosing.current, now);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);
  /** Seconds the card has been seen; 0 for a card not yet committed to the screen. */
  const secondsOn = (q: QueueEntry) => clockSeconds(clock.current, cardKey(q), performance.now());

  /** Runs a decision, then reloads the queue (the decision changed it; intake or a git pull may have too). */
  const decide = async (what: () => Promise<string>, keep: Keep) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setRejecting(null);
    setMerging(null);
    let message: string;
    let ok = false;
    try {
      message = await what();
      ok = true;
    } catch (error) {
      // A 400's message already lists what is wrong, field by field.
      message = error instanceof ApiError && error.status === 409 ? `${error.message}. The queue is reloaded.` : (error as Error).message;
    }
    try {
      const changed = await load(filterNow.current, ok ? keep.ok : keep.failed);
      if (changed.length) message += ` Unmarked ${changed.join(", ")}: changed since you marked ${changed.length === 1 ? "it" : "them"}, so look again.`;
    } catch (error) {
      message += ` (Couldn't reload the queue: ${(error as Error).message})`;
    }
    setStatus(message);
    sending.current = false;
    setBusy(false);
    getMeta()
      .then((m) => setOpenWork(m.openWork))
      .catch(() => undefined);
  };

  /** L: the newest archive-only lead, released as a card in the leads' view; a held one says why. */
  const doRelease = () => {
    if (sending.current) return;
    // The card on screen stays shown, unless the release worked: then the released card is.
    const keep: Keep = { ...(current ? { failed: current.qid } : {}) };
    void decide(
      async () => {
        const card = await releaseLead();
        keep.ok = card.qid;
        if (filterNow.current === "news") {
          filterNow.current = "leads";
          setFilter("leads");
        }
        return `Released a lead with only a Wayback copy: ${card.qid}, in the leads. Check every field against the copy (O).`;
      },
      keep,
    );
  };

  // Moving and marking wait while a decision is saving: the reload that follows decides which card is shown.
  const move = (by: number) => {
    if (!sending.current) setIndex((i) => Math.max(0, Math.min(items.length - 1, i + by)));
  };
  const pick = (i: number) => {
    if (sending.current) return;
    setRejecting(null);
    setMerging(null);
    setIndex(i);
  };
  const choose = (f: Filter) => {
    setRejecting(null);
    setMerging(null);
    setEditing(false);
    setFilter(f);
  };

  /** E: the card in the edit form, its fields as the draft has them. */
  const startEdit = () => {
    if (!current || sending.current || !reference) return;
    setHelp(false);
    setEditing(true);
  };
  /** The form's incident, approved with whatever the reviewer changed (the server works out `changed`). */
  const approveEdited = (input: IncidentInput) => {
    if (!current || sending.current) return;
    const card = current;
    void decide(async () => `Approved as ${(await approve(card, input, secondsOn(card))).id}.`, { failed: card.qid });
  };

  /** P: the published incidents, to correct or retract one; the queue comes back with Esc. */
  const startFix = () => {
    if (sending.current || !reference) return;
    setHelp(false);
    setRejecting(null);
    setMerging(null);
    setEditing(false);
    setFixing(true);
  };

  /** M: the merge list, the published incidents near the card. */
  const startMerge = () => {
    if (!current || sending.current) return;
    // As for A: a chord typed again while the last decision saved mustn't act on the card that slid in.
    if (!shownLongEnough(clock.current, cardKey(current), performance.now())) {
      setStatus("That card has only just appeared: read it, then press M again.");
      return;
    }
    const g = current.geocode.geo;
    const date = current.extraction.date;
    if (!g || !date) {
      // The list is found from the card as queued, so the edit form can't help here: it only approves.
      setStatus("This card can't be merged: it has no point on the map or no date. If it repeats a published outage, reject it as a duplicate (R, then 2).");
      return;
    }
    // An unread lead's article has only its link's words for a headline: the merged source needs the real one.
    let title: string | undefined;
    if (unread(current)) {
      const typed = window.prompt("A lead nobody has read: type the article's headline from its copy (O opens it)") ?? "";
      if (!typedHeadline(current, typed)) {
        setStatus(UNREAD_LEAD_MERGE);
        return;
      }
      title = typed.trim();
    }
    setHelp(false);
    const key = cardKey(current);
    setMerging({ key, ...(title ? { title } : {}) });
    getNear(g.lat, g.lon, date)
      .then((near) => setMerging((m) => (m && m.key === key ? { ...m, near } : m)))
      .catch((error: unknown) => {
        setMerging(null);
        setStatus(`Couldn't load the merge list: ${(error as Error).message}`);
      });
  };
  const doMerge = (n: number) => {
    if (!current || !merging?.near || merging.key !== cardKey(current)) return;
    const target = mergeTargets(current, merging.near)[n - 1];
    if (!target) return;
    const card = current;
    const title = merging.title;
    void decide(async () => `Merged into ${(await merge(card, target.id, secondsOn(card), title)).id}.`, { failed: card.qid });
  };

  const doApprove = () => {
    if (!current || sending.current) return;
    // The card must be the one committed to the screen, and for long enough.
    if (!shownLongEnough(clock.current, cardKey(current), performance.now())) {
      setStatus("That card has only just appeared: read it, then press A again.");
      return;
    }
    if (unread(current)) {
      setStatus(UNREAD_LEAD_APPROVE);
      return;
    }
    const lacks = missing(current);
    if (lacks.length) {
      setStatus(`Can't approve as it stands: it needs ${lacks.join(", ")}.`);
      return;
    }
    const card = current;
    void decide(async () => `Approved as ${(await approve(card, draftIncident(card), secondsOn(card))).id}.`, { failed: card.qid });
  };

  const startReject = () => {
    if (!current || sending.current) return;
    const bulk = marked.size > 0;
    // The card on screen only: a bulk reject acts on the marked cards, each marked after the same wait.
    if (!bulk && !shownLongEnough(clock.current, cardKey(current), performance.now())) {
      setStatus("That card has only just appeared: read it, then press R again.");
      return;
    }
    setHelp(false);
    choosing.current = startClock("choosing", performance.now(), document.visibilityState === "visible");
    setRejecting({ qids: bulk ? [...marked.keys()] : [current.qid], bulk, key: cardKey(current) });
  };

  const doReject = (n: number) => {
    const entry = REASONS[n - 1];
    if (!entry || !rejecting) return;
    const [reason, label] = entry;
    const showing = current?.qid;
    if (rejecting.bulk) {
      // Each card goes with the version it was marked at, so one that changed since is refused (409), not rejected
      // unseen.
      const targets = rejecting.qids;
      const cards = bulkTimes(markedNow.current, targets, clockSeconds(choosing.current, "choosing", performance.now()));
      void decide(
        async () => {
          await rejectMany(cards, reason);
          markedNow.current = unmark(markedNow.current, targets);
          setMarked(markedNow.current);
          return `Rejected ${cards.length} cards: ${label}.`;
        },
        { ok: nextAfter(items, index, targets), failed: showing },
      );
    } else {
      // The card on screen, as long as it is still the one R was pressed on (same card, same version).
      const card = current;
      if (!card || cardKey(card) !== rejecting.key) {
        setRejecting(null);
        setStatus("The card on screen changed: press R again.");
        return;
      }
      void decide(
        async () => {
          await reject(card, reason, secondsOn(card));
          return `Rejected: ${label}.`;
        },
        { failed: card.qid },
      );
    }
  };

  const toggleMark = () => {
    if (!current || sending.current) return;
    const { qid, version } = current;
    const next = new Map(markedNow.current);
    if (next.has(qid)) next.delete(qid);
    else {
      // As for A: a doubled X mustn't mark the card that slides in, which a bulk reject would then reject unseen.
      if (!shownLongEnough(clock.current, cardKey(current), performance.now())) {
        setStatus("That card has only just appeared: read it, then press X again.");
        return;
      }
      next.set(qid, { version, seconds: secondsOn(current) });
    }
    markedNow.current = next;
    setMarked(next);
    move(1);
  };

  const digits = (act: (n: number) => void) => Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [String(n), () => act(n)]));
  // While a reason is being picked, only 1–6, Esc and M (to the merge list instead) do anything, and the cards it will
  // reject were fixed when R was pressed; while the merge list is open, only 1–9, Esc and R (to the reasons instead).
  // While the edit form is open, or the tab's desk has stopped, the desk's keys rest: the form takes Esc and
  // Ctrl+Enter itself. A held key acts once (keyAction): only J, K and the arrows repeat.
  const refreshWork = useCallback(() => {
    getMeta()
      .then((m) => setOpenWork(m.openWork))
      .catch(() => undefined);
  }, []);
  useKeys(
    stale
      ? {}
      : view === "doe"
      ? { v: () => setView("queue"), "?": () => setHelp((h) => !h), Escape: () => setHelp(false) }
      : editing || fixing
      ? {}
      : merging
        ? {
            ...digits(doMerge),
            // R and M switch between the two lists, so the digit that follows goes where the reviewer chose.
            r: () => {
              setMerging(null);
              startReject();
            },
            Escape: () => setMerging(null),
          }
        : rejecting
      ? {
          "1": () => doReject(1),
          "2": () => doReject(2),
          "3": () => doReject(3),
          "4": () => doReject(4),
          "5": () => doReject(5),
          "6": () => doReject(6),
          m: () => {
            setRejecting(null);
            startMerge();
          },
          Escape: () => setRejecting(null),
        }
      : {
          j: () => move(1),
          ArrowDown: () => move(1),
          k: () => move(-1),
          ArrowUp: () => move(-1),
          a: doApprove,
          e: startEdit,
          m: startMerge,
          p: startFix,
          r: startReject,
          x: toggleMark,
          o: () => {
            const url = openTarget(current);
            if (url) window.open(url, "_blank", "noopener,noreferrer");
          },
          t: () => {
            // The first article in another language, or the first article while its English is still unchecked.
            // An unread lead's link is dead: its copy is what to translate.
            const url = current ? (unread(current) ? openTarget(current) : translateTarget(current.articles)) : undefined;
            if (url && /^https?:\/\//i.test(url)) window.open(translatorUrl(url), "_blank", "noopener,noreferrer");
            else if (current) setStatus("Every headline of this card is in English: O opens the first article.");
          },
          l: doRelease,
          v: () => setView("doe"),
          f: () => choose(FILTERS[(FILTERS.indexOf(filter) + 1) % FILTERS.length] ?? "news"),
          "?": () => setHelp((h) => !h),
          Escape: () => setHelp(false),
        },
  );

  return (
    <div className="desk">
      <header className="top">
        <h1>Review desk</h1>
        <div className="filters" role="group" aria-label="View">
          {/* Not while a form, a correction, the reasons or the merge list is open: switching would drop it. */}
          <button type="button" aria-pressed={view === "queue"} disabled={editing || fixing || rejecting !== null || merging !== null} onClick={() => setView("queue")}>
            Queue
          </button>
          <button type="button" aria-pressed={view === "doe"} disabled={editing || fixing || rejecting !== null || merging !== null} onClick={() => setView("doe")}>
            DOE reports
          </button>
        </div>
        {view === "queue" ? (
          <div className="filters" role="group" aria-label="Show">
            {FILTERS.map((f) => (
              <button key={f} type="button" aria-pressed={filter === f} onClick={() => choose(f)}>
                {LABELS[f]}
              </button>
            ))}
          </div>
        ) : null}
        <p className="who">
          {view === "doe" ? "DOE reports" : loaded ? `${items.length} in ${LABELS[filter].toLowerCase()}` : "Loading…"}
          {marked.size ? ` · ${marked.size} marked` : ""}
          {openWork !== undefined ? ` · ${openWork} open in all lists` : ""}
          {reviewer ? ` · reviewing as ${reviewer}` : ""} · <kbd>?</kbd> keys
        </p>
      </header>
      {stale ? (
        <p className="copy" role="alert">
          This tab was opened on a desk that has since stopped, and another desk holds its port now. Reload the page (F5) to see that desk's data; the keys rest until then.
        </p>
      ) : null}
      {copyDir ? (
        <p className="copy" role="note">
          A copy of the data: decisions made here stay in {copyDir} and never reach the site.
        </p>
      ) : null}
      <p className="status" role="status" aria-live="polite">
        {busy ? "Saving…" : status}
      </p>
      {rejecting ? (
        <div className="reasons" role="dialog" aria-label="Reject with a reason">
          <p>{rejecting.bulk ? `Reject the ${rejecting.qids.length} marked cards:` : "Reject this card:"}</p>
          <ol>
            {REASONS.map(([key, label]) => (
              <li key={key}>{label}</li>
            ))}
          </ol>
          <p className="meta">Press 1–6, or Esc to cancel.</p>
          <p className="meta">{CANT_READ}</p>
        </div>
      ) : null}
      {merging && current ? <Duplicates card={current} near={merging.near} /> : null}
      {help ? (
        <div className="help" role="dialog" aria-label="Keys">
          <dl>
            {KEYS.map(([k, what]) => (
              <div key={k}>
                <dt>
                  <kbd>{k}</kbd>
                </dt>
                <dd>{what}</dd>
              </div>
            ))}
          </dl>
          <p className="meta">{CANT_READ}</p>
        </div>
      ) : null}
      <OfficialView active={view === "doe" && !stale} onStatus={setStatus} onDecided={refreshWork} />
      {view === "doe" ? null : fixing && reference ? (
        <EditPublished reference={reference} mapStyle={mapStyle} onStatus={setStatus} onClose={() => setFixing(false)} />
      ) : (
        <main className="body">
        <QueueList items={items} index={index} marked={marked} onPick={pick} />
        {current ? (
          // Keyed by card and version: a new card starts at its top, and takes the focus so Space scrolls it.
          <QueueCard key={`${current.qid}:${current.version}`} item={current} marked={marked.has(current.qid)}>
            {editing && reference ? (
              <EditForm draft={draftIncident(current)} reference={reference} mapStyle={mapStyle} busy={busy} onApprove={approveEdited} onCancel={() => setEditing(false)} />
            ) : null}
          </QueueCard>
        ) : (
          <p className="empty">{loaded ? `Nothing in ${LABELS[filter].toLowerCase()}. Press F for the others.` : "Loading the queue…"}</p>
        )}
        </main>
      )}
    </div>
  );
}
