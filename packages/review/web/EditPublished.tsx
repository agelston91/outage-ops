// P: correct or retract a published incident (T4.4). Find it by its id or the words of its headline, then correct
// it in the approve form (Ctrl+Enter saves) or retract it with a reason, which the site's Data page lists. An archive
// row (cs1-…) changes only through data/overrides/corrections.csv: its date, counts, facilities and animal, each with
// the story that shows the right value and a note, and the desk runs the migration itself. Esc steps back: from the
// form or the retraction to the incident, from the incident to the search, and from the search to the queue. Every
// text here comes from the data, so it reaches the page only as React text.
import { useEffect, useRef, useState } from "react";
import type { Incident, IncidentInput } from "@oo/schema";
import { incidentInput } from "../shared/input.ts";
import {
  ApiError,
  correctIncident,
  getIncident,
  retractIncident,
  searchIncidents,
} from "./api.ts";
import type { SearchHit } from "./api.ts";
import { EditForm } from "./EditForm.tsx";
import type { FormWords } from "./EditForm.tsx";
import { MachineTranslated } from "./English.tsx";
import type { FormReference } from "./form.ts";

type Props = {
  reference: FormReference;
  mapStyle: string;
  onStatus: (message: string) => void;
  onClose: () => void;
};
type Mode = "view" | "edit" | "retract";

const SAVE: FormWords = {
  heading: "Correct, then save",
  button: "Save the correction",
  verb: "saves",
  refused: "Not saved",
};
/** The fields an archive row's correction may change (CORRECTABLE in the pipeline), as the page names them. */
const ARCHIVE_FIELDS = "the date, customers, duration, facilities and animal";

const isArchiveRow = (i: Incident) => i.origin === "cs1";
const messageOf = (error: unknown) =>
  error instanceof ApiError || error instanceof Error
    ? error.message
    : String(error);

export function EditPublished({
  reference,
  mapStyle,
  onStatus,
  onClose,
}: Props) {
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>();
  const [chosen, setChosen] = useState<Incident>();
  /** The file's version as opened: a fix of a file changed since (another tab, a merge, a pull) is refused. */
  const [version, setVersion] = useState("");
  const [mode, setMode] = useState<Mode>("view");
  const [reason, setReason] = useState("");
  const [source, setSource] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  /** When the incident was opened: its seconds go in the review line, as a card's do. */
  const opened = useRef(0);
  const search = useRef<HTMLInputElement | null>(null);
  /**
   * Moves the reviewer made (Esc, a search, an incident opened): a save's reload of its incident, answered after one,
   * is dropped, so a slow answer never takes the panel back to where the reviewer was (CI on 99e3832, 27 December 2026).
   */
  const moves = useRef(0);
  const seconds = () =>
    Math.min(600, Math.round((performance.now() - opened.current) / 100) / 10);

  useEffect(() => search.current?.focus(), []);
  // Esc steps back one level, wherever the focus is; the form handles its own Esc (back to the incident).
  const latest = useRef({ mode, chosen, onClose });
  latest.current = { mode, chosen, onClose };
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.repeat) return;
      const { mode: m, chosen: c, onClose: close } = latest.current;
      if (m === "edit") return;
      e.preventDefault();
      moves.current++;
      if (m === "retract") setMode("view");
      else if (c) {
        setChosen(undefined);
        search.current?.focus();
      } else close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** Searches made: only the latest one's answer is shown, however late an earlier one comes back. */
  const searches = useRef(0);
  const find = async () => {
    const seq = ++searches.current;
    moves.current++;
    // The field's own value: what was typed, even before a render caught up with it.
    const q = search.current?.value ?? query;
    try {
      const found = await searchIncidents(q);
      if (seq === searches.current) setHits(found);
    } catch (error) {
      if (seq === searches.current) onStatus(`Couldn't search: ${messageOf(error)}`);
    }
  };
  const open = async (id: string) => {
    // Its answer is dropped if the reviewer moved on before it came (another incident opened, a search, Esc).
    const at = ++moves.current;
    try {
      const found = await getIncident(id);
      if (moves.current !== at) return;
      setChosen(found.incident);
      setVersion(found.version);
      setMode("view");
      setReason("");
      setSource("");
      setNote("");
      opened.current = performance.now();
    } catch (error) {
      if (moves.current === at) onStatus(`Couldn't open ${id}: ${messageOf(error)}`);
    }
  };
  /** Runs a correction or retraction, then shows the incident as its file has it now. */
  const save = async (what: () => Promise<string>) => {
    if (busy || !chosen) return;
    const id = chosen.id;
    const at = moves.current;
    setBusy(true);
    try {
      onStatus(await what());
      // Saved: the panel is the incident's view at once, as the status says, so Esc goes back to the search even while
      // the reload below is on its way (it was still the form, whose Esc only went back to the incident).
      setMode("view");
      setHits(undefined);
      const found = await getIncident(id);
      if (moves.current !== at) return;
      setChosen(found.incident);
      setVersion(found.version);
    } catch (error) {
      onStatus(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  const correct = (input: IncidentInput) => {
    if (!chosen) return;
    const id = chosen.id;
    const fix = isArchiveRow(chosen) ? { source, note } : {};
    void save(
      async () =>
        `Corrected ${id}: ${(await correctIncident(id, input, { version, seconds: seconds(), ...fix })).changed.join(", ")}.`,
    );
  };
  const retract = () => {
    if (!chosen) return;
    const id = chosen.id;
    const fix = isArchiveRow(chosen) && source.trim() ? { source } : {};
    void save(async () => {
      await retractIncident(id, reason, { version, seconds: seconds(), ...fix });
      return `Retracted ${id}: it leaves the map with the next build, and the Data page lists it.`;
    });
  };

  return (
    <main className="body fix">
      <div
        className="card"
        role="region"
        aria-label="Correct or retract a published incident"
      >
        <h2>Correct or retract a published incident</h2>
        <form
          className="search"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            void find();
          }}
        >
          <label>
            Id or headline words{" "}
            <input
              ref={search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="20261201-a1b2c3, or squirrel omaha"
            />
          </label>{" "}
          <button type="submit">Find</button>{" "}
          <span className="meta">Esc goes back to the queue.</span>
        </form>
        {hits && !chosen ? (
          hits.length === 0 ? (
            <p>
              No published incident has that id or every one of those words in
              its headline.
            </p>
          ) : (
            <ol className="hits">
              {hits.map((h) => (
                <li key={h.id}>
                  <button type="button" onClick={() => void open(h.id)}>
                    <strong>{h.title_en ?? h.title}</strong>
                    {h.title_en ? (
                      <>
                        {" "}
                        <MachineTranslated />{" "}
                        <span className="original">{h.title}</span>
                      </>
                    ) : null}
                    <span className="meta">
                      {" "}
                      · {h.date} · {h.place} · {h.cause} · {h.id}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          )
        ) : null}

        {chosen ? (
          <section aria-label={chosen.id}>
            <h3>{chosen.title_en ?? chosen.title}</h3>
            <p className="meta">
              {chosen.id} · {chosen.status}
              {chosen.retraction_reason ? `: ${chosen.retraction_reason}` : ""}
              {chosen.merged_into ? ` into ${chosen.merged_into}` : ""} ·{" "}
              {chosen.date} ·{" "}
              {[chosen.place.city, chosen.place.region, chosen.place.country]
                .filter(Boolean)
                .join(", ")}{" "}
              · {chosen.cause}
              {chosen.agent ? `: ${chosen.agent}` : ""} ·{" "}
              {chosen.sources.length} source
              {chosen.sources.length === 1 ? "" : "s"}
              {chosen.updated ? ` · updated ${chosen.updated}` : ""}
            </p>
            {isArchiveRow(chosen) ? (
              <p className="note">
                An archive row: npm run migrate:cs1 rebuilds it from the
                archive, so only {ARCHIVE_FIELDS} can be corrected here, each
                with the story that shows the right value and a note in your own
                words. The desk writes them to data/overrides/corrections.csv
                and runs the migration. Esc goes back to the search.
              </p>
            ) : null}
            {chosen.status !== "published" ? (
              <p>Only a published incident is corrected or retracted.</p>
            ) : mode === "view" ? (
              <p className="actions">
                <button
                  type="button"
                  onClick={() => setMode("edit")}
                  disabled={busy}
                >
                  Correct
                </button>{" "}
                <button
                  type="button"
                  onClick={() => setMode("retract")}
                  disabled={busy}
                >
                  Retract
                </button>
              </p>
            ) : null}
            {mode === "edit" && chosen.status === "published" ? (
              <>
                {isArchiveRow(chosen) ? (
                  <fieldset className="fix-source">
                    <legend>What shows the right value</legend>
                    <label className="wide">
                      Source, the story's link{" "}
                      <input
                        value={source}
                        onChange={(e) => setSource(e.target.value)}
                        placeholder="https://…"
                      />
                    </label>
                    <label className="wide">
                      Note, what it shows in your own words{" "}
                      <input
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                      />
                    </label>
                  </fieldset>
                ) : null}
                <EditForm
                  draft={incidentInput(chosen)}
                  reference={reference}
                  mapStyle={mapStyle}
                  busy={busy}
                  onApprove={correct}
                  onCancel={() => setMode("view")}
                  words={SAVE}
                />
              </>
            ) : null}
            {mode === "retract" && chosen.status === "published" ? (
              <form
                className="retract"
                aria-label="Retract"
                onSubmit={(e) => {
                  e.preventDefault();
                  retract();
                }}
              >
                <label className="wide">
                  Why, as the Data page will say it{" "}
                  <textarea
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Not an outage report: the story was about a TV blackout."
                  />
                </label>
                {isArchiveRow(chosen) ? (
                  <label className="wide">
                    Source that shows it, if any{" "}
                    <input
                      value={source}
                      onChange={(e) => setSource(e.target.value)}
                      placeholder="https://…"
                    />
                  </label>
                ) : null}
                <p className="actions">
                  <button type="submit" disabled={busy || !reason.trim()}>
                    Retract it
                  </button>{" "}
                  <span className="meta">
                    It stays in the data, retracted: never deleted. Esc cancels.
                  </span>
                </p>
              </form>
            ) : null}
          </section>
        ) : null}
      </div>
    </main>
  );
}
