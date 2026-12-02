// A candidate that may repeat an outage already on the map, for the reviewer to merge instead of approve.
import type { Cluster } from "./cluster.ts";
import type { PublishedIndex } from "./published-index.ts";

/** Published incidents with the cluster's cause within 50 km and 2 days of it; none for an unplaced or undated one. */
export function findPossibleDuplicates(c: Cluster, index: PublishedIndex): string[] {
  const g = c.geo.geo;
  if (!g || !c.extraction.date) return [];
  return index.near(g.lat, g.lon, c.extraction.date, c.extraction.cause);
}
