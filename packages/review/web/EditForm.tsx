// Fix a card before approving it (T4.2): every field of the draft the desk filled in, with the cause's agents, the
// targets, the countries and the region codes regions.json lists to pick from, three answers for each count, and the
// pin on a map. The rules live in form.ts; this only draws them. Esc cancels and Ctrl+Enter approves, wherever the
// focus is; a plain Enter in a field does nothing (only the button and Ctrl+Enter approve). The form itself takes the
// focus when it opens, not a field, so a held or doubled E has nothing to type into, and the card scrolls to its top,
// where the form is.
import { useEffect, useRef, useState } from "react";
import type { IncidentInput } from "@oo/schema";
import { agentsFor, canKeepPin, formFrom, inputFrom, isDraftPin, placeErrors, placeKey, pointErrors, pointFrom, pointOrDraft, regionsFor, splitPair, withCountry } from "./form.ts";
import type { CountChoice, CountField, FormReference, FormState, PointText } from "./form.ts";
import { PinMap } from "./PinMap.tsx";

/** What the form does, in its words: approve a card (the default), or save a correction of a published incident (T4.4). */
export type FormWords = { heading: string; button: string; verb: string; refused: string };
const APPROVE: FormWords = { heading: "Edit, then approve", button: "Approve with these changes", verb: "approves", refused: "Not approved" };

type Props = { draft: IncidentInput; reference: FormReference; mapStyle: string; busy: boolean; onApprove: (input: IncidentInput) => void; onCancel: () => void; words?: FormWords };

/**
 * After an approve refused by a click, clicks in the form do nothing for this long: a double click's second click,
 * or a quick click on whatever the warning's arrival moved under the pointer, never ticks a box or keeps the pin
 * unseen. After a refused Ctrl+Enter the pointer had no part in it, so clicks work at once.
 */
const CLICK_PAUSE_MS = 500;

const CHOICES: [CountChoice, string][] = [
  ["number", "a number"],
  ["null", "not reported"],
  ["absent", "not checked"],
];

function CountInput({ label, name, field, onChange }: { label: string; name: string; field: CountField; onChange: (f: CountField) => void }) {
  return (
    <fieldset className="count">
      <legend>{label}</legend>
      {CHOICES.map(([choice, text]) => (
        <label key={choice}>
          <input type="radio" name={name} checked={field.choice === choice} onChange={() => onChange({ ...field, choice })} /> {text}
        </label>
      ))}
      {/* The number is kept for switching back, but not shown while it isn't the answer. */}
      <input aria-label={`${label}: the number`} inputMode="decimal" value={field.choice === "number" ? field.value : ""} disabled={field.choice !== "number"} onChange={(e) => onChange({ choice: "number", value: e.target.value })} />
    </fieldset>
  );
}

export function EditForm({ draft, reference, mapStyle, busy, onApprove, onCancel, words = APPROVE }: Props) {
  const [form, setForm] = useState<FormState>(() => formFrom(draft));
  const [errors, setErrors] = useState<string[]>([]);
  const [point, setPoint] = useState<PointText>(() => ({ lat: draft.geo ? String(draft.geo.lat) : "", lon: draft.geo ? String(draft.geo.lon) : "" }));
  /**
   * The place the reviewer kept the draft's pin for, with the warning's own button. Only that button keeps it: a
   * retried approve, a double click or a doubled Ctrl+Enter never does, since the warning may be off screen.
   */
  const [keepPinFor, setKeepPinFor] = useState<string>();
  /** The place warning on screen, when the pin may be kept (the same country). */
  const [placeWarned, setPlaceWarned] = useState(false);
  /** The pin is a point typed into the fields: never a slip (placeErrors), unlike a drag or an arrow key. */
  const [typed, setTyped] = useState(false);
  const alert = useRef<HTMLDivElement | null>(null);
  const self = useRef<HTMLFormElement | null>(null);
  /** The last refused approve: when (performance.now()) and whether a key made it. */
  const refused = useRef({ at: -Infinity, byKey: false });
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));
  /** Kept with the warning's button, for this place, and still in the draft's country (never across a change of it). */
  const pinKept = keepPinFor === placeKey(form) && canKeepPin(form, draft);

  const submit = (byKey: boolean) => {
    const { input, errors: wrong } = inputFrom(form, reference);
    const moved = pinKept ? [] : placeErrors(form, draft, { typed });
    // A pasted pair whose mirror lands at the pin is refused in any country; the looser "much nearer the other way
    // round" rule only within the draft's country, as a long move across a border is normal.
    const all = [...wrong, ...pointErrors(point, form.geo, draft.geo, { sameCountry: form.country === draft.place.country }), ...moved];
    setErrors(all);
    setPlaceWarned(moved.length > 0 && canKeepPin(form, draft));
    if (all.length === 0) onApprove(input);
    else refused.current = { at: performance.now(), byKey };
  };
  const keepPin = () => {
    if (!canKeepPin(form, draft)) return;
    setKeepPinFor(placeKey(form));
    setPlaceWarned(false);
    setErrors((now) => now.filter((e) => !placeErrors(form, draft, { typed }).includes(e)));
  };
  // A refused Ctrl+Enter shows why where the reviewer is looking: the list sits at the top of a tall form. A refused
  // click doesn't scroll, so the second click of a double click lands where the first did; a note by the button says
  // where the reasons are.
  useEffect(() => {
    if (errors.length && refused.current.byKey) alert.current?.scrollIntoView({ block: "nearest" });
  }, [errors]);
  // The form takes the focus as it opens, without scrolling, and the card shows its top: E may be pressed far down a
  // long card, and the form opens just under the card's heading.
  useEffect(() => {
    self.current?.focus({ preventScroll: true });
    self.current?.closest(".card")?.scrollTo({ top: 0 });
  }, []);
  // On the window, not the form: a click on the card's text or a link moves the focus out of the form, and the two
  // keys the form promises must still work (the desk's other keys rest while it is open).
  const latest = useRef({ submit, onCancel });
  latest.current = { submit, onCancel };
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.repeat) return;
      if (e.key === "Escape") {
        e.preventDefault();
        latest.current.onCancel();
      } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        latest.current.submit(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  /** A point typed by hand is a manual point too, as a dragged one is; "lat, lon" pasted into either field fills both. */
  const typedPoint = (next: PointText) => {
    const texts = splitPair(next.lat) ?? splitPair(next.lon) ?? next;
    setPoint(texts);
    const p = pointFrom(texts);
    if (p) {
      set("geo", pointOrDraft(p.lat, p.lon, draft.geo));
      setTyped(true);
    }
  };
  const dragged = (lat: number, lon: number) => {
    const geo = pointOrDraft(lat, lon, draft.geo);
    set("geo", geo);
    setTyped(false);
    setPoint({ lat: String(geo.lat), lon: String(geo.lon) });
  };
  /** After a slip of the pin: the draft's own point, with its precision and GeoNames id. */
  const pinBack = () => {
    if (!draft.geo) return;
    set("geo", draft.geo);
    setTyped(false);
    setPoint({ lat: String(draft.geo.lat), lon: String(draft.geo.lon) });
  };

  const regions = regionsFor(reference, form.country);
  const agents = agentsFor(reference, form.cause);
  const countries = Object.entries(reference.countries).sort((a, b) => a[1].localeCompare(b[1]));

  return (
    // No submit button, so a plain Enter in a field never approves (the browser's implicit submission).
    <form
      className="edit"
      aria-label={words.heading}
      ref={self}
      tabIndex={-1}
      onSubmit={(e) => e.preventDefault()}
      onClickCapture={(e) => {
        if (!refused.current.byKey && performance.now() - refused.current.at < CLICK_PAUSE_MS) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <h3>{words.heading}</h3>
      {errors.length ? (
        <div className="warning" role="alert" ref={alert}>
          <ul>
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
          {placeWarned && canKeepPin(form, draft) ? (
            <button type="button" onClick={keepPin}>
              Keep the pin where it is
            </button>
          ) : null}
        </div>
      ) : pinKept ? (
        <p className="meta">The pin stays where it is. Ctrl+Enter {words.verb}.</p>
      ) : null}

      <label className="wide">
        Headline <input value={form.title} onChange={(e) => set("title", e.target.value)} />
      </label>
      <label className="wide">
        Headline in English, when it isn't <input value={form.title_en} onChange={(e) => set("title_en", e.target.value)} />
      </label>

      <div className="row">
        <label>
          Date <input type="date" value={form.date} onChange={(e) => set("date", e.target.value)} />
        </label>
        <label>
          Known to the{" "}
          <select value={form.date_precision} onChange={(e) => set("date_precision", e.target.value as FormState["date_precision"])}>
            <option value="day">day</option>
            <option value="month">month</option>
            <option value="year">year</option>
          </select>
        </label>
      </div>

      <div className="row">
        <label>
          Cause{" "}
          <select value={form.cause} onChange={(e) => setForm((f) => ({ ...f, cause: e.target.value, agent: reference.agents[f.agent]?.cause === e.target.value ? f.agent : "" }))}>
            {reference.causes.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label>
          Agent{" "}
          <select value={form.agent} onChange={(e) => set("agent", e.target.value)}>
            <option value="">none</option>
            {agents.map((a) => (
              <option key={a.key} value={a.key}>
                {a.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Species <input value={form.species} onChange={(e) => set("species", e.target.value)} placeholder="the kind of bird, say" />
        </label>
      </div>

      <div className="row">
        <label>
          Town or city <input value={form.city} onChange={(e) => set("city", e.target.value)} />
        </label>
        <label>
          Region{" "}
          {regions ? (
            <select value={form.region} onChange={(e) => set("region", e.target.value)}>
              <option value="">none</option>
              {form.region && !regions.includes(form.region) ? <option value={form.region}>{form.region} (not a code)</option> : null}
              {regions.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          ) : (
            <input value={form.region} onChange={(e) => set("region", e.target.value)} />
          )}
        </label>
        <label>
          Country{" "}
          <select value={form.country} onChange={(e) => setForm((f) => withCountry(reference, f, e.target.value))}>
            <option value="">choose</option>
            {countries.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <fieldset className="point">
        <legend>On the map: drag the pin, or type the point</legend>
        <PinMap {...(form.geo ? { geo: form.geo } : {})} mapStyle={mapStyle} onDrag={dragged} />
        <div className="row">
          <label>
            Latitude <input inputMode="decimal" value={point.lat} onChange={(e) => typedPoint({ ...point, lat: e.target.value })} />
          </label>
          <label>
            Longitude <input inputMode="decimal" value={point.lon} onChange={(e) => typedPoint({ ...point, lon: e.target.value })} />
          </label>
          <span className="meta">{form.geo ? `${form.geo.precision}, ${form.geo.source}` : "no point yet"}</span>
          {draft.geo && !isDraftPin(form.geo, draft.geo) ? (
            <button type="button" onClick={pinBack}>
              Put the pin back
            </button>
          ) : null}
        </div>
      </fieldset>

      <div className="row">
        <CountInput label="Customers" name="customers" field={form.customers} onChange={(f) => set("customers", f)} />
        <CountInput label="Duration (minutes)" name="duration" field={form.duration_min} onChange={(f) => set("duration_min", f)} />
      </div>

      <fieldset className="targets">
        <legend>Facilities that lost power</legend>
        {Object.entries(reference.targets).map(([key, label]) => (
          <label key={key}>
            <input
              type="checkbox"
              checked={form.targets?.includes(key) ?? false}
              onChange={(e) => set("targets", e.target.checked ? [...(form.targets ?? []), key] : (form.targets ?? []).filter((t) => t !== key))}
            />{" "}
            {label}
          </label>
        ))}
      </fieldset>

      <div className="row">
        <label>
          <input type="checkbox" checked={form.fire === true} onChange={(e) => set("fire", e.target.checked)} /> A fire was reported
        </label>
        <label>
          Deaths <input inputMode="numeric" value={form.deaths} onChange={(e) => set("deaths", e.target.value)} />
        </label>
      </div>

      <label className="wide">
        Notes, in our own words <textarea value={form.notes} onChange={(e) => set("notes", e.target.value)} />
      </label>

      <fieldset className="sources">
        <legend>Sources</legend>
        {form.sources.map((s, i) => (
          <div key={s.url ?? i} className="source">
            <p className="meta">{s.url ?? "no link"}</p>
            <div className="row">
              <label>
                Title <input value={s.title} onChange={(e) => set("sources", form.sources.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
              </label>
              <label>
                Outlet <input value={s.publisher} onChange={(e) => set("sources", form.sources.map((x, j) => (j === i ? { ...x, publisher: e.target.value } : x)))} />
              </label>
              <label>
                Published <input value={s.published} onChange={(e) => set("sources", form.sources.map((x, j) => (j === i ? { ...x, published: e.target.value } : x)))} placeholder="2026-12-01" />
              </label>
            </div>
          </div>
        ))}
      </fieldset>

      <p className="actions">
        <button type="button" onClick={() => submit(false)} disabled={busy}>
          {words.button}
        </button>{" "}
        <button type="button" onClick={onCancel}>
          Cancel
        </button>{" "}
        <span className="meta">Ctrl+Enter {words.verb}, Esc cancels.</span>
        {errors.length ? <span className="meta"> {words.refused}: the reasons are at the top of the form.</span> : null}
      </p>
    </form>
  );
}
