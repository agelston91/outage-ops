// The filter panel (FilterPanel.astro) to and from a FilterState.
import { isCause } from "../lib/causes.ts";
import type { IncidentCollection } from "./data.ts";
import { defaultFilters } from "./filters.ts";
import type { FilterState } from "./filters.ts";

export type FormContext = {
  /** Every animal agent except squirrel: CS1's "Other animals". */
  otherAnimals: string[];
  /** Regions per country, most incidents first, from the loaded data. */
  regions: Map<string, [region: string, count: number][]>;
};

export function regionIndex(all: IncidentCollection): FormContext["regions"] {
  const counts = new Map<string, Map<string, number>>();
  for (const { properties: p } of all.features) {
    if (!p.region) continue;
    const byRegion = counts.get(p.country) ?? new Map<string, number>();
    byRegion.set(p.region, (byRegion.get(p.region) ?? 0) + 1);
    counts.set(p.country, byRegion);
  }
  return new Map(
    [...counts].map(([country, byRegion]) => [country, [...byRegion].sort(([a, m], [b, n]) => n - m || a.localeCompare(b))]),
  );
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
const yearOf = (from?: string, to?: string) =>
  from && to && from.slice(0, 4) === to.slice(0, 4) && from.endsWith("-01-01") && to.endsWith("-12-31") ? from.slice(0, 4) : "";

function field<T extends Element>(form: HTMLFormElement, name: string): T {
  const el = form.elements.namedItem(name);
  if (!el) throw new Error(`The filter form has no "${name}"`);
  return el as unknown as T;
}
const checked = (form: HTMLFormElement, name: string) =>
  [...form.querySelectorAll<HTMLInputElement>(`input[name="${name}"]:checked`)].map((el) => el.value);

/** The animal picker shows while animals can be on the map: no cause chosen, or Animals chosen. */
export function animalsVisible(causes: string[]): boolean {
  return causes.length === 0 || causes.includes("animal");
}

export function readForm(form: HTMLFormElement, previous: FilterState, ctx: FormContext): FilterState {
  const state = defaultFilters();
  state.causes = checked(form, "cause").filter(isCause);
  const animal = field<HTMLSelectElement>(form, "animal").value;
  if (animalsVisible(state.causes)) {
    if (animal === "preset:squirrel") state.agents = ["squirrel"];
    else if (animal === "preset:other") state.agents = [...ctx.otherAnimals];
    else if (animal.startsWith("agent:")) state.agents = [animal.slice("agent:".length)];
    else if (animal === "custom") state.agents = [...previous.agents];
  }
  const from = field<HTMLInputElement>(form, "from").value;
  const to = field<HTMLInputElement>(form, "to").value;
  if (from) state.from = from;
  if (to) state.to = to;
  const country = field<HTMLSelectElement>(form, "country").value;
  if (country) state.country = country;
  const region = field<HTMLSelectElement>(form, "region").value;
  if (country && region) state.region = region;
  const min = field<HTMLInputElement>(form, "min_customers").value.trim();
  if (/^\d{1,9}$/.test(min)) state.minCustomers = Number(min);
  state.targets = checked(form, "target");
  const q = field<HTMLInputElement>(form, "q").value.trim();
  if (q) state.q = q;
  return state;
}

/** Fills the region list for a country, keeping the choice if it is still there. */
export function fillRegions(form: HTMLFormElement, ctx: FormContext, country: string, region = ""): void {
  const select = field<HTMLSelectElement>(form, "region");
  const regions = ctx.regions.get(country) ?? [];
  const first = select.options[0];
  select.replaceChildren(...(first ? [first] : []));
  for (const [code, count] of regions) select.add(new Option(`${code} (${count.toLocaleString("en-GB")})`, code));
  selectOrAdd(select, country ? region : "");
  select.disabled = select.options.length <= 1;
}

/** Selects a value, adding it as "<value> (no outages)" when a link names one the list doesn't have. */
function selectOrAdd(select: HTMLSelectElement, value: string): void {
  if (value && ![...select.options].some((o) => o.value === value)) select.add(new Option(`${value} (no outages)`, value));
  select.value = value;
}

export function writeForm(form: HTMLFormElement, s: FilterState, ctx: FormContext): void {
  const causes: string[] = s.causes;
  for (const box of form.querySelectorAll<HTMLInputElement>('input[name="cause"]')) box.checked = causes.includes(box.value);
  for (const box of form.querySelectorAll<HTMLInputElement>('input[name="target"]')) box.checked = s.targets.includes(box.value);

  const animal = field<HTMLSelectElement>(form, "animal");
  form.querySelector('option[value="custom"]')?.remove();
  let value = "";
  if (s.agents.length === 1 && s.agents[0] === "squirrel") value = "preset:squirrel";
  else if (s.agents.length > 0 && sameSet(s.agents, ctx.otherAnimals)) value = "preset:other";
  else if (s.agents.length === 1 && animal.querySelector(`option[value="agent:${CSS.escape(s.agents[0] ?? "")}"]`)) {
    value = `agent:${s.agents[0]}`;
  } else if (s.agents.length > 0) {
    animal.add(new Option(`${s.agents.length} animals, from the link`, "custom"), 1);
    value = "custom";
  }
  animal.value = value;
  setAnimalPicker(form, s.causes);

  field<HTMLInputElement>(form, "from").value = s.from ?? "";
  field<HTMLInputElement>(form, "to").value = s.to ?? "";
  // A year that isn't in the list leaves the shortcut on "Any year"; the dates still say what is shown.
  field<HTMLSelectElement>(form, "year").value = yearOf(s.from, s.to);

  const country = field<HTMLSelectElement>(form, "country");
  selectOrAdd(country, s.country ?? "");
  fillRegions(form, ctx, country.value, s.region);
  field<HTMLInputElement>(form, "min_customers").value = s.minCustomers === undefined ? "" : String(s.minCustomers);
  field<HTMLInputElement>(form, "q").value = s.q ?? "";
}

/** Shows or hides the animal picker; a hidden picker chooses nothing. */
export function setAnimalPicker(form: HTMLFormElement, causes: string[]): void {
  const picker = form.querySelector<HTMLElement>("[data-animal-picker]");
  if (!picker) return;
  const show = animalsVisible(causes);
  picker.hidden = !show;
  if (!show) field<HTMLSelectElement>(form, "animal").value = "";
}

/** Keeps the year shortcut and the two dates in step, whichever the reader changed. */
export function syncDates(form: HTMLFormElement, changed: Element | null): void {
  const year = field<HTMLSelectElement>(form, "year");
  const from = field<HTMLInputElement>(form, "from");
  const to = field<HTMLInputElement>(form, "to");
  if (changed === year) {
    from.value = year.value ? `${year.value}-01-01` : "";
    to.value = year.value ? `${year.value}-12-31` : "";
  } else if (changed === from || changed === to) {
    const match = yearOf(from.value, to.value);
    year.value = [...year.options].some((o) => o.value === match) ? match : "";
  }
}
