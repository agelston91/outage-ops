// One candidate outage, all a reviewer needs to decide: every headline with its outlet and date, what the model
// read, the quotes it read it from, where it was placed, its flags and the published incidents it may repeat.
// Everything here is third-party text, so it only ever reaches the page as React text, never as markup. What needs a
// second look (flags, possible duplicates) comes first, where a short screen still shows it.
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import type { QueueItem } from "@oo/schema";
import { viaGroup } from "../shared/input.ts";
import { English, MachineTranslated } from "./English.tsx";
import { copyOf, unread } from "./leads.ts";
import { nearNotes, placeNotes } from "./place.ts";

/** http(s) links only: a link from a feed could be javascript:. */
const safeHref = (url: string) => (/^https?:\/\//i.test(url) ? url : undefined);

const count = (n: number | null | undefined, unit: string) => (n === undefined ? "not checked" : n === null ? "not reported" : `${n.toLocaleString("en-GB")} ${unit}`);

/** What stops "approve as it stands": the incident needs a date, a country and a point on the map. */
export function missing(q: QueueItem): string[] {
  const e = q.extraction;
  return [!e.date && "a date", !e.place.country && "a country", !q.geocode.geo && "a point on the map"].filter((x): x is string => Boolean(x));
}

/**
 * One card. The desk mounts a new one for each card shown; it takes the focus, so Space and Page Down scroll it, and
 * takes it back when the edit form inside it (`children`) closes, whose field had the focus.
 */
export function QueueCard({ item, marked, children }: { item: QueueItem & { near?: string[] }; marked: boolean; children?: ReactNode }) {
  const e = item.extraction;
  const lacks = missing(item);
  const g = item.geocode;
  const nearLine = nearNotes(item.near, item.possible_duplicates);
  const pin = placeNotes(g);
  const self = useRef<HTMLElement | null>(null);
  const open = Boolean(children);
  useEffect(() => {
    if (!open) self.current?.focus({ preventScroll: true });
  }, [open]);
  return (
    <article className="card" aria-labelledby="card-title" tabIndex={-1} ref={self}>
      <header>
        <p className="kind">
          {viaGroup(item)} · queued {item.created.slice(0, 10)} · {item.qid}
          {marked ? <span className="badge marked">marked</span> : null}
        </p>
        <h2 id="card-title">
          <English en={item.articles[0]?.title_en} original={item.articles[0]?.title ?? ""} />
        </h2>
      </header>

      {unread(item) ? (
        <p className="warning lead-unread" role="note">
          Not read by the model: check every field against the copy{copyOf(item) ? " (O opens it)" : ""}, and take every fact from it.
        </p>
      ) : null}

      {lacks.length > 0 ? (
        <p className="warning" role="note">
          Can't be approved as it stands: it needs {lacks.join(", ")}. Press E to fix it, or reject it.
        </p>
      ) : null}

      {children}

      {item.flags.length || item.possible_duplicates.length || nearLine ? (
        <section aria-labelledby="h-check">
          <h3 id="h-check">Check</h3>
          {item.flags.length ? (
            <p>
              {item.flags.map((f) => (
                <span key={f} className="badge">
                  {f}
                </span>
              ))}
            </p>
          ) : null}
          {item.possible_duplicates.length ? <p>May repeat {item.possible_duplicates.join(", ")}, already published.</p> : null}
          {nearLine ? <p>{nearLine}</p> : null}
        </section>
      ) : null}

      <section aria-labelledby="h-articles">
        <h3 id="h-articles">{item.articles.length === 1 ? "Article" : `${item.articles.length} articles`}</h3>
        <ol className="articles">
          {item.articles.map((a) => (
            <li key={a.canonical}>
              {safeHref(a.url) ? (
                <a href={safeHref(a.url)} target="_blank" rel="noopener noreferrer">
                  {a.title_en ?? a.title}
                </a>
              ) : (
                (a.title_en ?? a.title)
              )}
              {typeof a.title_en === "string" ? (
                <>
                  {" "}
                  <MachineTranslated /> <span className="original">{a.title}</span>
                </>
              ) : null}
              <span className="meta">
                {" "}
                · {a.publisher ?? new URL(a.canonical).hostname} · {a.published ? a.published.slice(0, 16).replace("T", " ") : "undated"} · {a.via}
              </span>
              {a.archive?.url && /^https:\/\//i.test(a.archive.url) ? (
                <>
                  {" "}
                  <a href={a.archive.url} target="_blank" rel="noopener noreferrer">
                    Wayback copy
                  </a>
                </>
              ) : null}
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="h-read">
        <h3 id="h-read">{unread(item) ? "From the lead, unchecked" : "What the model read"}</h3>
        <dl className="facts">
          <dt>Outage report</dt>
          <dd>
            {e.is_power_outage ? "yes" : "no"} (confidence {e.confidence.toFixed(2)})
          </dd>
          <dt>Cause</dt>
          <dd>
            {e.cause}
            {e.agent ? `: ${e.agent}` : ""}
          </dd>
          <dt>Date</dt>
          <dd>{e.date ? `${e.date} (from the ${e.date_basis === "text" ? "text" : e.date_basis === "published" ? "publication date" : "nothing"})` : "none"}</dd>
          <dt>Place</dt>
          <dd>{[e.place.city, e.place.region, e.place.country].filter(Boolean).join(", ") || "none"}</dd>
          <dt>Customers</dt>
          <dd>{count(e.customers, "customers")}</dd>
          <dt>Duration</dt>
          <dd>{count(e.duration_min, "minutes")}</dd>
          <dt>Facilities</dt>
          <dd>{e.targets.length ? e.targets.join(", ") : "none named"}</dd>
          <dt>Fire, deaths</dt>
          <dd>
            {e.fire ? "fire" : "no fire"}, {e.deaths === undefined ? "no deaths reported" : `${e.deaths} died`}
          </dd>
          {item.extractors?.length ? (
            <>
              <dt>Read by</dt>
              <dd>{item.extractors.map((x) => `${x.model} (${x.effort} effort), ${x.prompt}`).join("; ")}</dd>
            </>
          ) : null}
        </dl>
        {e.evidence.length ? (
          <ul className="evidence" aria-label="Evidence quotes (never published)">
            {e.evidence.map((quote) => (
              <li key={quote}>
                <English en={e.evidence_en?.[quote]} original={quote} wrap={(text) => <q>{text}</q>} />
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section aria-labelledby="h-place">
        <h3 id="h-place">On the map</h3>
        <p>
          {g.geo ? `${g.geo.lat.toFixed(4)}, ${g.geo.lon.toFixed(4)}, ${g.geo.precision} precision (${g.geo.source})` : "not placed"} · geocode {g.confidence}
        </p>
        <p className="meta">{pin.pin}</p>
        {pin.others ? (
          <p className="meta">
            {pin.others.label}: {pin.others.places.join("; ")}
          </p>
        ) : null}
      </section>

    </article>
  );
}
