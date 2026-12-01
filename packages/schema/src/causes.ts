export const CAUSES = [
  "animal",
  "weather",
  "equipment",
  "vehicle",
  "planned",
  "demand",
  "vandalism",
  "cyber",
  "other",
  "unknown",
] as const;

export type Cause = (typeof CAUSES)[number];

export const CAUSE_LABELS: Record<Cause, string> = {
  animal: "Animals",
  weather: "Weather and falling trees",
  equipment: "Equipment failure and human error",
  vehicle: "Vehicles and digging",
  planned: "Planned work and safety shutoffs",
  demand: "Demand and supply shortfalls",
  vandalism: "Theft, vandalism and attacks",
  cyber: "Confirmed cyberattacks",
  other: "Other known causes",
  unknown: "Cause not reported",
};
