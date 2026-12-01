// What the reader chose in the filter panel, and which incidents that leaves on the map and in the list.
import type { IncidentProps } from "@oo/pipeline/build/types";
import type { Cause } from "../lib/causes.ts";
import type { IncidentCollection } from "./data.ts";

export type FilterState = {
  /** Empty: every cause. */
  causes: Cause[];
  /**
   * Empty: every agent. With no cause chosen, only incidents with one of these agents. With causes chosen (and a
   * FilterScope), the agents narrow only their own cause: animal + weather + squirrel is squirrels and storms.
   */
  agents: string[];
  /** Inclusive YYYY-MM-DD bounds. */
  from?: string;
  to?: string;
  country?: string;
  region?: string;
  /** Only incidents with a reported count at least this big. */
  minCustomers?: number;
  /** Empty: any. Otherwise incidents that hit at least one of these facilities. */
  targets: string[];
  /** Every word must appear in the title or the place, ignoring case and accents. */
  q?: string;
  /** An incident to fly to and open; doesn't filter. */
  focus?: string;
};

/** agentCause: which cause each agent belongs to (data/reference/agents.json). */
export type FilterScope = { agentCause?: Record<string, Cause> };

export const defaultFilters = (): FilterState => ({ causes: [], agents: [], targets: [] });

/** Lower case without accents, so "Apagón" finds "apagon". */
export const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Builds the test once, for filtering thousands of points. */
export function compileFilter(s: FilterState, scope: FilterScope = {}): (p: IncidentProps) => boolean {
  const causes = new Set(s.causes);
  const agents = new Set(s.agents);
  // The causes the chosen agents belong to: with causes chosen, picking "Squirrel" narrows the animals, not the storms.
  const agentCauses =
    scope.agentCause && causes.size > 0 ? new Set(s.agents.map((a) => scope.agentCause?.[a]).filter(Boolean)) : undefined;
  const targets = new Set(s.targets);
  const words = s.q ? fold(s.q).split(/\s+/).filter(Boolean) : [];
  return (p) => {
    if (causes.size > 0 && !causes.has(p.cause)) return false;
    if (agents.size > 0 && (agentCauses === undefined || agentCauses.has(p.cause) || agentCauses.size === 0)) {
      if (p.agent === undefined || !agents.has(p.agent)) return false;
    }
    if (s.from !== undefined && p.date < s.from) return false;
    if (s.to !== undefined && p.date > s.to) return false;
    if (s.country !== undefined && p.country !== s.country) return false;
    if (s.region !== undefined && p.region !== s.region) return false;
    if (s.minCustomers !== undefined && !(typeof p.customers === "number" && p.customers >= s.minCustomers)) return false;
    if (targets.size > 0 && !p.targets.some((t) => targets.has(t))) return false;
    if (words.length > 0) {
      const text = fold(`${p.title} ${p.place}`);
      if (!words.every((w) => text.includes(w))) return false;
    }
    return true;
  };
}

export function matches(p: IncidentProps, s: FilterState, scope: FilterScope = {}): boolean {
  return compileFilter(s, scope)(p);
}

/** The incidents that pass, in their order. The map gets this as its new source data, so cluster counts follow. */
export function filterCollection(fc: IncidentCollection, s: FilterState, scope: FilterScope = {}): IncidentCollection {
  const test = compileFilter(s, scope);
  return { type: "FeatureCollection", features: fc.features.filter((f) => test(f.properties)) };
}

/** True when any filter narrows the incidents (focus doesn't). */
export function isFiltered(s: FilterState): boolean {
  const { focus: _focus, ...rest } = s;
  return JSON.stringify(rest) !== JSON.stringify(defaultFilters());
}
