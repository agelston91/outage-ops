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
import { fromQuery, layersFromQuery, toQuery } from "./url.ts";
import type { OptionalLayer } from "./url.ts";
import type { OfficialData } from "@oo/pipeline/build/official";

function element<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`The page has no #${id}`);
  return el as T;
}

/** How long the map waits for a reader who doesn't move, touch, scroll or type before it starts anyway. */
export const MAP_START_FALLBACK_MS = 8000;

/**
 * Resolves on the reader's first move, touch, scroll or keypress, or after `fallbackMs`. MapLibre's script is
 * large and its WebGL start-up blocks the page for a moment, so it waits until someone is there to use it.
 */
function whenEngaged(fallbackMs: number): Promise<void> {
  const events = ["pointermove", "pointerdown", "touchstart", "wheel", "scroll", "keydown", "focusin"] as const;
  return new Promise((resolve) => {
    const options = { capture: true, passive: true } as const;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const go = () => {
      clearTimeout(timer);
      for (const name of events) window.removeEventListener(name, go, options);
      resolve();
    };
    for (const name of events) window.addEventListener(name, go, options);
    timer = setTimeout(go, fallbackMs);
  });
}

/**
 * Saves text as a file. A data: link carries the file itself, so a download can't be cut short while the map
 * starts up on the same click (a blob: link was, in Chromium).
 */
function download(name: string, text: string): void {
  const encoded = encodeURIComponent(text);
  // Browsers cap a URL at about 2 MB; a bigger selection goes through a blob, kept for a minute.
  const url =
    encoded.length < 1_500_000
      ? `data:text/csv;charset=utf-8,${encoded}`
      : URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  if (url.startsWith("blob:")) setTimeout(() => URL.revokeObjectURL(url), 60_000);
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

  // The optional layers (the Layers control in the map's key): outside the filters, so the count line, the list,
  // its CSV and Clear filters never change with them. The page has a box only for layers this build has.
  const layerBoxes = [...document.querySelectorAll<HTMLInputElement>("#oo-layers input[name='layer']")];
  const available = new Set(layerBoxes.map((box) => box.value));
  let layers: OptionalLayer[] = layersFromQuery(location.search).filter((id) => available.has(id));
  // The control is disabled in the HTML until now, so a tick made before the page was ready can't be lost.
  for (const box of layerBoxes) box.checked = (layers as string[]).includes(box.value);
  document.getElementById("oo-layers")?.removeAttribute("disabled");
  const gridCredit = document.getElementById("oo-grid-credit");
  const gridError = document.getElementById("oo-grid-error");
  let grid: typeof import("./grid.ts") | undefined;
  // DOE's reports (T5.4): neither the module nor oe417.json loads until a reader turns the layer on.
  const officialKey = document.getElementById("oo-official-key");
  const officialNote = document.getElementById("oo-official-note");
  const officialError = document.getElementById("oo-official-error");
  let official: typeof import("./official.ts") | undefined;
  let officialData: OfficialData | undefined;
  let officialLoading: Promise<void> | undefined;
  /** The badges for the filters now, and the note that says why there are none. */
  const officialBadges = () => {
    if (!official || !officialData) return undefined;
    const out = official.officialBadges(officialData, state);
    officialNote?.toggleAttribute("hidden", !out.note);
    if (officialNote) officialNote.textContent = out.note ?? "";
    return out.badges;
  };
  const loadOfficial = () => {
    // A new try clears the last one's error.
    if (!officialLoading) officialError?.setAttribute("hidden", "");
    officialLoading ??= (async () => {
      if (!config.official) return;
      official = await import("./official.ts");
      const res = await fetch(config.official.url);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${config.official.url}`);
      officialData = (await res.json()) as OfficialData;
    })().catch((error: unknown) => {
      officialLoading = undefined;
      officialError?.removeAttribute("hidden");
      throw error;
    });
    return officialLoading;
  };
  const showOfficial = async () => {
    const on = layers.includes("official");
    officialKey?.toggleAttribute("hidden", !on);
    if (on) await loadOfficial();
    const badges = officialBadges();
    if (!map || !official || !badges) return;
    const handle = map;
    const mod = official;
    if (on) {
      mod.addOfficialLayer(handle.map, badges, {
        font: (await import("./layers.ts")).styleFont(handle.map),
        onClick: (code, lngLat) => {
          if (officialData) handle.popupAt(lngLat, mod.officialPopupHtml(code, mod.officialEventsFor(officialData, state, code)));
        },
      });
    }
    // Read again: the reader may have turned it off while it loaded.
    mod.setOfficialVisible(handle.map, layers.includes("official"));
  };
  // The two layers load on their own: the grid never waits for DOE's file, nor DOE's for the grid.
  const showLayers = async () => {
    await Promise.all([showOfficial().catch((error: unknown) => console.error("The DOE reports could not load", error)), showGrid()]);
  };
  const showGrid = async () => {
    const gridOn = layers.includes("grid");
    gridCredit?.toggleAttribute("hidden", !gridOn);
    gridError?.setAttribute("hidden", "");
    if (!map || !config.grid) return;
    // Nothing of the grid (its script, PMTiles' reader or the tiles) loads until a reader turns it on.
    if (gridOn && !grid) grid = await import("./grid.ts");
    if (!grid) return;
    if (gridOn) await grid.addGrid(map.map, config.grid, () => gridError?.removeAttribute("hidden"));
    // Read again: the reader may have turned it off while the script loaded.
    grid.setGridVisible(map.map, layers.includes("grid"));
  };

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
    // DOE's badges follow the date, place and cause filters (not the count line, which they never join).
    const badges = layers.includes("official") ? officialBadges() : undefined;
    if (badges && map && official) official.setOfficialBadges(map.map, badges);
  };
  const remember = () => {
    const qs = toQuery(state, layers);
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
  for (const box of layerBoxes) {
    box.addEventListener("change", () => {
      layers = layerBoxes.filter((b) => b.checked).map((b) => b.value as OptionalLayer);
      remember();
      showLayers().catch((error: unknown) => console.error("A map layer could not load", error));
    });
  }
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
  void showLayers();
  document.body.dataset.explorer = "ready";

  try {
    // The page, the count and the list work without the map. The map starts once a reader moves, touches,
    // scrolls or types (or after a few seconds); a link to one incident on the map starts it at once.
    if (!state.focus) await whenEngaged(MAP_START_FALLBACK_MS);
    await new Promise<void>((resolve) =>
      "requestIdleCallback" in window ? window.requestIdleCallback(() => resolve(), { timeout: 500 }) : setTimeout(resolve, 0),
    );
    const { startMap } = await import("./main.ts");
    map = await startMap(mapEl, config, { all, visible });
    if (state.focus) map.focus(state.focus);
    // A layer turned on before the map was ready appears now.
    showLayers().catch((error: unknown) => console.error("A map layer could not load", error));
  } catch (error) {
    mapEl.dataset.error = "true";
    const note = document.createElement("p");
    note.className = "map-error";
    note.textContent = "The map couldn't load in this browser. The list below has the same outages.";
    mapEl.replaceChildren(note);
    console.error("The map could not load", error);
  }
}
