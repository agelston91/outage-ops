// The desk's DOE view (T5.4): DOE's report of a major power disturbance beside a published incident it may be. Y
// links them (the news outage was the DOE event or part of it), N dismisses the pair, and F switches between the
// candidates and the linked pairs, where N unlinks. Every DOE string reaches the page as React text only.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { OfficialCard } from "../shared/official.ts";
import { ApiError, decideOfficial, getOfficial } from "./api.ts";
import { clockSeconds, pauseClock, resumeClock, shownLongEnough, startClock, totalMs } from "./clock.ts";
import type { Clock } from "./clock.ts";
import { useKeys } from "./useKeys.ts";

type Which = "candidates" | "linked";
const keyOf = (c: OfficialCard | undefined) => (c ? `${c.event.id} ${c.incident.id}` : "");
/** A card's clock is the list's and the pair's: an unlink counts only the time seen as linked. */
const clockKey = (which: Which, c: OfficialCard | undefined) => (c ? `${which} ${keyOf(c)}` : "");
const safeHref = (url: string | undefined) => (url && /^https?:\/\//i.test(url) ? url : undefined);
const doe = (n: number | null, unit: string, text?: string) =>
  n === null ? (text ? `DOE wrote: ${text}` : "Unknown (DOE)") : `${n.toLocaleString("en-GB")} ${unit} (DOE's figure${text ? `; DOE wrote: ${text}` : ""})`;
const ours = (n: number | null | undefined, unit: string) => (n === undefined ? "not checked" : n === null ? "not reported" : `${n.toLocaleString("en-GB")} ${unit}`);
const when = (date?: string, time?: string) => (date ? `${date}${time ? ` ${time}` : ""}` : "no date");
const apart = (days: number) => (days === 0 ? "the same day" : `${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} ${days > 0 ? "after" : "before"} DOE's report began`);

/** `active`: the view is on screen and its keys are live. `onDecided`: after each decision, to refresh the open work. */
export function OfficialView({ active, onStatus, onDecided }: { active: boolean; onStatus: (s: string) => void; onDecided: () => void }) {
  const [which, setWhich] = useState<Which>("candidates");
  const [items, setItems] = useState<OfficialCard[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  /** Each load's number: a slower answer for the list shown before F was pressed is dropped. */
  const loads = useRef(0);
  const whichNow = useRef<Which>(which);
  whichNow.current = which;
  const clock = useRef<Clock>(startClock("", 0, false));
  const seenBefore = useRef(new Map<string, number>());

  const load = useCallback(async (w: Which, keep?: string) => {
    const seq = ++loads.current;
    const list = await getOfficial(w);
    if (seq !== loads.current || w !== whichNow.current) return;
    setItems(list);
    setLoaded(true);
    const kept = keep === undefined ? -1 : list.findIndex((c) => keyOf(c) === keep);
    setIndex((i) => (kept >= 0 ? kept : Math.min(i, Math.max(0, list.length - 1))));
  }, []);
  // Loaded afresh whenever the view is opened (V) or the list switched (F): decisions at the queue, a merge or a git
  // pull may have changed it.
  useEffect(() => {
    if (!active) return;
    setItems([]);
    setLoaded(false);
    setIndex(0);
    load(which).catch((error: unknown) => onStatus(`Couldn't load the DOE list: ${(error as Error).message}`));
  }, [active, which, load, onStatus]);

  const current = items[index];
  const currentKey = active ? clockKey(which, current) : "";
  useLayoutEffect(() => {
    const now = performance.now();
    const left = clock.current;
    if (left.key) seenBefore.current.set(left.key, totalMs(left, now));
    clock.current = startClock(currentKey, now, document.visibilityState === "visible", seenBefore.current.get(currentKey) ?? 0);
  }, [currentKey]);
  useEffect(() => {
    const onVisibility = () => {
      const now = performance.now();
      clock.current = document.visibilityState === "visible" ? resumeClock(clock.current, now) : pauseClock(clock.current, now);
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  const move = (step: number) => setIndex((i) => Math.max(0, Math.min(items.length - 1, i + step)));
  const decide = async (decision: "link" | "dismiss") => {
    const card = current;
    if (!card || sending.current) return;
    // As A: nothing in a card's first 400 ms on screen, so a doubled key can't act on the card that slides in.
    if (!shownLongEnough(clock.current, clockKey(which, card), performance.now())) return;
    sending.current = true;
    setBusy(true);
    const seconds = clockSeconds(clock.current, clockKey(which, card), performance.now());
    try {
      await decideOfficial(card.event.id, card.incident.id, decision, seconds);
      onStatus(decision === "link" ? `Linked ${card.event.id} to ${card.incident.id}.` : which === "linked" ? `Unlinked ${card.event.id} from ${card.incident.id}.` : `Dismissed ${card.event.id} and ${card.incident.id}.`);
      onDecided();
    } catch (error) {
      onStatus(error instanceof ApiError ? error.message : `Not saved: ${(error as Error).message}`);
    } finally {
      sending.current = false;
      setBusy(false);
      await load(which).catch((error: unknown) => onStatus(`Couldn't reload the DOE list: ${(error as Error).message}`));
    }
  };

  useKeys(
    !active
      ? {}
      : {
          j: () => move(1),
          ArrowDown: () => move(1),
          k: () => move(-1),
          ArrowUp: () => move(-1),
          ...(which === "candidates" ? { y: () => void decide("link") } : {}),
          n: () => void decide("dismiss"),
          o: () => {
            const url = safeHref(current?.incident.url);
            if (url) window.open(url, "_blank", "noopener,noreferrer");
          },
          // Not while a decision is on its way: its reload belongs to the list it was made in.
          f: () => {
            if (!sending.current) setWhich((w) => (w === "candidates" ? "linked" : "candidates"));
          },
        },
  );

  if (!active) return null;
  const e = current?.event;
  const i = current?.incident;
  return (
    <main className="body official" aria-busy={busy}>
      <nav className="list" aria-label="DOE reports">
        <p className="meta">
          {which === "candidates" ? "Candidates" : "Linked"}: {loaded ? items.length : "…"} · F shows the {which === "candidates" ? "linked pairs" : "candidates"}
        </p>
        <ol>
          {items.map((c, n) => (
            <li key={keyOf(c)}>
              <button type="button" aria-current={n === index ? "true" : undefined} className={n === index ? "current" : ""} onClick={() => setIndex(n)}>
                <span className="row-title">
                  {c.event.began ?? "?"} {c.event.states.join(", ")} · {c.incident.title_en ?? c.incident.title}
                </span>
              </button>
            </li>
          ))}
        </ol>
      </nav>
      {current && e && i ? (
        <article className="card doe-card" aria-labelledby="doe-title" data-testid="doe-card">
          <header>
            <p className="kind">
              {which === "candidates" ? "Is this news outage DOE's event, or part of it?" : "Linked"} · {apart(current.days)}
            </p>
            <h2 id="doe-title">{e.event_type}</h2>
          </header>
          <div className="doe-pair">
            <section aria-label="DOE's report">
              <h3>DOE's report</h3>
              <dl className="facts">
                <dt>Began</dt>
                <dd>{when(e.began, e.began_time)}</dd>
                <dt>Restored</dt>
                <dd>{when(e.restored, e.restored_time)}</dd>
                <dt>Area</dt>
                <dd>{e.area || "not given"}</dd>
                <dt>States</dt>
                <dd>{e.states.join(", ") || "none read"}</dd>
                <dt>Event type</dt>
                <dd>
                  {e.event_type} (ours: {e.cause})
                </dd>
                {e.alert ? (
                  <>
                    <dt>Alert criteria</dt>
                    <dd>{e.alert}</dd>
                  </>
                ) : null}
                {e.nerc ? (
                  <>
                    <dt>NERC region</dt>
                    <dd>{e.nerc}</dd>
                  </>
                ) : null}
                <dt>Demand loss</dt>
                <dd>{doe(e.demand_mw, "MW", e.demand_text)}</dd>
                <dt>Customers</dt>
                <dd>{doe(e.customers, "customers, everyone affected during the event", e.customers_text)}</dd>
              </dl>
              <p className="meta">{e.id}</p>
            </section>
            <section aria-label="The published incident">
              <h3>Our incident</h3>
              <p>
                <strong>{i.title_en ?? i.title}</strong>
                {i.title_en ? <span className="meta"> (machine translation of: {i.title})</span> : null}
              </p>
              <dl className="facts">
                <dt>Date</dt>
                <dd>{i.date}</dd>
                <dt>Place</dt>
                <dd>{i.place}</dd>
                <dt>Cause</dt>
                <dd>
                  {i.cause}
                  {i.agent ? `: ${i.agent}` : ""}
                </dd>
                <dt>Customers</dt>
                <dd>{ours(i.customers, "customers")}</dd>
              </dl>
              <p className="meta">
                {i.id}
                {safeHref(i.url) ? " · O opens its first source" : ""}
              </p>
            </section>
          </div>
          <p className="meta">{which === "candidates" ? "Y links them, N dismisses the pair, J / K move." : "N unlinks them, J / K move."}</p>
        </article>
      ) : (
        <p className="empty">{loaded ? (which === "candidates" ? "No DOE candidates to decide. F shows the linked pairs." : "Nothing linked yet. F shows the candidates.") : "Loading the DOE list…"}</p>
      )}
    </main>
  );
}
