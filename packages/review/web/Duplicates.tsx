// The merge list (T4.2): the published incidents within 50 km and 2 days of the card, the same cause first, then the
// nearest. M opens it, and 1 to 9 merges the card into that incident: a duplicate takes two keystrokes. Archive rows
// (cs1-…) are listed apart, unnumbered: npm run migrate:cs1 rebuilds them, so a card that repeats one is rejected as
// a duplicate instead. Every text here comes from the data, so it reaches the page only as React text.
import type { QueueEntry } from "../shared/input.ts";
import type { NearIncident } from "./api.ts";
import { MachineTranslated } from "./English.tsx";

const isArchiveRow = (n: NearIncident) => n.id.startsWith("cs1-");

/** The same cause first, then the nearest, then by id. */
function byLikeness(card: QueueEntry, near: NearIncident[]): NearIncident[] {
  const same = (n: NearIncident) => Number(n.cause === card.extraction.cause);
  return [...near].sort((a, b) => same(b) - same(a) || a.km - b.km || a.id.localeCompare(b.id));
}

/** What 1 to 9 merge into: the incidents a merge can change, in the list's order. */
export const mergeTargets = (card: QueueEntry, near: NearIncident[]) => byLikeness(card, near.filter((n) => !isArchiveRow(n))).slice(0, 9);

const count = (n: number | null | undefined) => (n === undefined ? "not checked" : n === null ? "not reported" : `${n.toLocaleString("en-GB")} customers`);

function Facts({ n }: { n: NearIncident }) {
  return (
    <>
      <strong>{n.title_en ?? n.title}</strong>
      {n.title_en ? (
        <>
          {" "}
          <MachineTranslated /> <span className="original">{n.title}</span>
        </>
      ) : null}
      <span className="meta">
        {" "}
        · {n.date} · {n.place} · {n.cause}
        {n.agent ? `: ${n.agent}` : ""} · {count(n.customers)} · {n.sources} source{n.sources === 1 ? "" : "s"} · {n.km} km · {n.id}
      </span>
    </>
  );
}

export function Duplicates({ card, near }: { card: QueueEntry; near: NearIncident[] | undefined }) {
  const targets = near ? mergeTargets(card, near) : [];
  const archive = near ? byLikeness(card, near.filter(isArchiveRow)) : [];
  return (
    <div className="merge" role="dialog" aria-label="Merge into a published incident">
      <p>Merge this card into a published incident:</p>
      {near === undefined ? (
        <p className="meta">Looking for incidents within 50 km and 2 days…</p>
      ) : targets.length === 0 ? (
        <p>No published incident it can merge into within 50 km and 2 days.</p>
      ) : (
        <ol>
          {targets.map((n) => (
            <li key={n.id}>
              <Facts n={n} />
            </li>
          ))}
        </ol>
      )}
      {archive.length ? (
        <>
          <p>Archive rows near it, which can't take a merge (if the card repeats one, press Esc, then R and 2, a duplicate):</p>
          <ul>
            {archive.slice(0, 5).map((n) => (
              <li key={n.id}>
                <Facts n={n} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <p className="meta">{targets.length ? "Press 1–9 to merge, or Esc to cancel." : "Press Esc."}</p>
    </div>
  );
}
