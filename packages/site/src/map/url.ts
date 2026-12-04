// Filters in the address bar, so a view can be shared: ?cause=animal&agent=squirrel&from=2017-01-01&to=2017-12-31
import { isCause } from "../lib/causes.ts";
import type { Cause } from "../lib/causes.ts";
import { defaultFilters } from "./filters.ts";
import type { FilterState } from "./filters.ts";

const KEY = /^[a-z][a-z_]*$/;
const COUNTRY = /^[A-Z]{2}$/;
const ID = /^(cs1-\d{4}|\d{8}-[0-9a-f]{6})$/;

const isDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
const unique = <T>(values: T[]) => [...new Set(values)];

/**
 * The map's optional layers, in the order the address writes them (T5.5; T5.4 puts "official" before "grid"). They
 * live outside FilterState: the count line, the list, its CSV and Clear filters never change with them.
 */
export const OPTIONAL_LAYERS = ["official", "grid"] as const;
export type OptionalLayer = (typeof OPTIONAL_LAYERS)[number];

/** The optional layers a query string turns on (layers=grid), in OPTIONAL_LAYERS' order, without unknown ids or repeats. */
export function layersFromQuery(qs: string): OptionalLayer[] {
  const asked = new Set(
    new URLSearchParams(qs)
      .getAll("layers")
      .flatMap((v) => v.split(","))
      .map((v) => v.trim()),
  );
  return OPTIONAL_LAYERS.filter((id) => asked.has(id));
}

/**
 * One key per filter; lists repeat their key (cause=animal&cause=weather). Empty filters are left out. The optional
 * layers come last as one key with a plain comma (layers=official,grid, not %2C).
 */
export function toQuery(s: FilterState, layers: readonly OptionalLayer[] = []): string {
  const params = new URLSearchParams();
  for (const cause of s.causes) params.append("cause", cause);
  for (const agent of s.agents) params.append("agent", agent);
  if (s.from) params.set("from", s.from);
  if (s.to) params.set("to", s.to);
  if (s.country) params.set("country", s.country);
  if (s.region) params.set("region", s.region);
  if (s.minCustomers !== undefined) params.set("min_customers", String(s.minCustomers));
  for (const target of s.targets) params.append("target", target);
  if (s.q) params.set("q", s.q);
  if (s.focus) params.set("focus", s.focus);
  const qs = params.toString();
  const on = OPTIONAL_LAYERS.filter((id) => layers.includes(id));
  if (on.length === 0) return qs;
  return `${qs ? `${qs}&` : ""}layers=${on.join(",")}`;
}

/**
 * Reads a query string (with or without "?"). Unknown keys are ignored and values that can't be used are dropped.
 * `layers` isn't a filter: layersFromQuery reads it.
 */
export function fromQuery(qs: string): FilterState {
  const params = new URLSearchParams(qs);
  const one = (key: string) => params.get(key)?.trim() || undefined;
  const state = defaultFilters();
  state.causes = unique(params.getAll("cause").filter(isCause)) as Cause[];
  state.agents = unique(params.getAll("agent").filter((a) => KEY.test(a)));
  state.targets = unique(params.getAll("target").filter((t) => KEY.test(t)));
  const from = one("from");
  if (from && isDate(from)) state.from = from;
  const to = one("to");
  if (to && isDate(to)) state.to = to;
  const country = one("country");
  if (country && COUNTRY.test(country)) state.country = country;
  const region = one("region");
  if (region && region.length <= 80) state.region = region;
  const min = one("min_customers");
  if (min && /^\d{1,9}$/.test(min)) state.minCustomers = Number(min);
  const q = one("q");
  if (q) state.q = q.slice(0, 200);
  const focus = one("focus");
  if (focus && ID.test(focus)) state.focus = focus;
  return state;
}
