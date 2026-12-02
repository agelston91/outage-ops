// The home page in the browser: filters from the address bar, the count line, the list and the map, in step.
// The list doesn't wait for the map, and keeps working if the map can't start (no WebGL, tiles blocked).
import { IncidentList } from "../components/IncidentList.ts";
import { formatCount } from "../lib/format.ts";
import type { ExplorerConfig } from "./config.ts";
import { toCsv } from "./csv.ts";
import { loadYears } from "./data.ts";
import type { IncidentCollection } from "./data.ts";
import { defaultFilters, filterCollection, isFiltered } from "./filters.ts";
import type { FilterState } from "./filters.ts";
import { fillRegions, readForm, regionIndex, setAnimalPicker, syncDates, writeForm } from "./form.ts";
import type { MapHandle } from "./main.ts";
import { fromQuery, toQuery } from "./url.ts";

function element<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`The page has no #${id}`);
  return el as T;
}

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function startExplorer(config: ExplorerConfig): Promise<void> {
  const form = element<HTMLFormElement>("oo-filters");
  const count = element<HTMLElement>("oo-count");
  const total = element<HTMLElement>("oo-count-total");
  const mapEl = element<HTMLElement>("oo-map");
  const all = await loadYears(config.years);
  const scope = { agentCause: config.agentCause };
  const ctx = { otherAnimals: config.otherAnimals, regions: regionIndex(all) };
  const list = new IncidentList(element("incident-list"), config.labels);

  let state: FilterState = fromQuery(location.search);
  let visible: IncidentCollection = all;
  let map: MapHandle | undefined;
  writeForm(form, state, ctx);

  let first = true;
  const render = () => {
    visible = filterCollection(all, state, scope);
    const n = visible.features.length;
    count.textContent = `${formatCount(n)} ${n === 1 ? "outage" : "outages"}`;
    total.textContent = isFiltered(state) ? ` of ${formatCount(all.features.length)}` : "";
    // Unfiltered, the list's first page is already in the HTML: keep it rather than draw it again.
    if (first && !isFiltered(state)) list.adopt(visible.features);
    else list.show(visible.features);
    first = false;
    void map?.show(visible);
  };
  const remember = () => {
    const qs = toQuery(state);
    history.replaceState(history.state, "", `${location.pathname}${qs ? `?${qs}` : ""}${location.hash}`);
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  form.addEventListener("input", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    syncDates(form, target);
    if (target?.getAttribute("name") === "cause") setAnimalPicker(form, readForm(form, state, ctx).causes);
    if (target?.getAttribute("name") === "country") fillRegions(form, ctx, (target as HTMLSelectElement).value);
    clearTimeout(timer);
    // A change of filters is a new view: the incident in focus, if any, is let go.
    timer = setTimeout(() => {
      state = readForm(form, state, ctx);
      render();
      remember();
    }, 120);
  });
  form.addEventListener("submit", (event) => event.preventDefault());
  form.addEventListener("reset", (event) => {
    event.preventDefault();
    state = defaultFilters();
    writeForm(form, state, ctx);
    render();
    remember();
  });
  // The button is in the HTML from the start (disabled), so enabling it doesn't move the page.
  const csvButton = element<HTMLButtonElement>("oo-download-csv");
  csvButton.disabled = false;
  csvButton.addEventListener("click", () => download("outages-selection.csv", toCsv(visible.features)));

  // On a narrow screen the panel folds away behind a "Filters" button.
  const toggle = document.querySelector<HTMLButtonElement>(".filters-toggle");
  toggle?.addEventListener("click", () => {
    const open = form.toggleAttribute("data-collapsed") === false;
    toggle.setAttribute("aria-expanded", String(open));
  });

  render();
  document.body.dataset.explorer = "ready";

  try {
    // Let the browser paint the count and the list before the map's large script arrives.
    await new Promise<void>((resolve) =>
      "requestIdleCallback" in window ? window.requestIdleCallback(() => resolve(), { timeout: 1500 }) : setTimeout(resolve, 0),
    );
    const { startMap } = await import("./main.ts");
    map = await startMap(mapEl, config, { all, visible });
    if (state.focus) map.focus(state.focus);
  } catch (error) {
    mapEl.dataset.error = "true";
    const note = document.createElement("p");
    note.className = "map-error";
    note.textContent = "The map couldn't load in this browser. The list below has the same outages.";
    mapEl.replaceChildren(note);
    console.error("The map could not load", error);
  }
}
