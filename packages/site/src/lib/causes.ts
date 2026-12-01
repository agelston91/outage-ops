// Label and colour per cause. Browser-safe: the plain constants, not the zod schemas.
import { CAUSES, CAUSE_LABELS } from "@oo/schema/causes";
import type { Cause } from "@oo/schema/causes";

export { CAUSES, CAUSE_LABELS };
export type { Cause };

/** Okabe–Ito, colour-blind safe. Map dots get a dark outline so the light colours read on a light map. */
export const CAUSE_COLOURS: Record<Cause, string> = {
  animal: "#D55E00",
  weather: "#0072B2",
  equipment: "#E69F00",
  vehicle: "#CC79A7",
  planned: "#009E73",
  demand: "#F0E442",
  vandalism: "#000000",
  cyber: "#56B4E9",
  other: "#666666",
  unknown: "#999999",
};

export type CauseInfo = { cause: Cause; label: string; colour: string };

export const CAUSE_INFO: CauseInfo[] = CAUSES.map((cause) => ({
  cause,
  label: CAUSE_LABELS[cause],
  colour: CAUSE_COLOURS[cause],
}));

export const isCause = (value: string): value is Cause => (CAUSES as readonly string[]).includes(value);
