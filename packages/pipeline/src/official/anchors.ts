// npm run official:anchors — where each US state's and territory's DOE badge sits (T5.4): the cities500 place
// nearest the plain mean of the state's places. Written to data/reference/us-anchors.json, to be checked by a person
// before it is committed. GeoNames is read offline, from data/reference/geonames/ (npm run geo:download).
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Anchor } from "@oo/schema";
import { stableJson } from "../json.ts";
import { isMainModule } from "../main.ts";
import { US_TERRITORIES } from "./match.ts";

/** The 50 states and DC, by GeoNames' US admin1 codes (which are the postal codes). */
export const US_STATES = "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" ");

type Place = { id: number; name: string; lat: number; lon: number };

/** The state or territory of a cities500 line, or undefined for a place elsewhere. */
function codeOf(country: string, admin1: string): string | undefined {
  if (country === "US") return US_STATES.includes(admin1) ? admin1 : undefined;
  return (US_TERRITORIES as readonly string[]).includes(country) ? country : undefined;
}

/** Each state's and territory's anchor, by code in order: the place nearest its places' plain mean (equirectangular). */
export function usAnchors(geonamesDir: string): Record<string, Anchor> {
  const places = new Map<string, Place[]>();
  for (const line of readFileSync(join(geonamesDir, "cities500.txt"), "utf8").split("\n")) {
    if (!line) continue;
    const f = line.split("\t");
    const code = codeOf(f[8] ?? "", f[10] ?? "");
    if (!code) continue;
    places.set(code, [...(places.get(code) ?? []), { id: Number(f[0]), name: f[1] ?? "", lat: Number(f[4]), lon: Number(f[5]) }]);
  }
  const out: Record<string, Anchor> = {};
  for (const code of [...places.keys()].sort()) {
    const list = places.get(code) as Place[];
    const lat = list.reduce((s, p) => s + p.lat, 0) / list.length;
    const lon = list.reduce((s, p) => s + p.lon, 0) / list.length;
    const k = Math.cos((lat * Math.PI) / 180);
    const d = (p: Place) => (p.lat - lat) ** 2 + ((p.lon - lon) * k) ** 2;
    const best = list.reduce((a, b) => (d(b) < d(a) || (d(b) === d(a) && b.id < a.id) ? b : a));
    out[code] = { lat: best.lat, lon: best.lon, name: best.name, geonames_id: best.id };
  }
  return out;
}

if (isMainModule(import.meta.url)) {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const anchors = usAnchors(join(root, "data/reference/geonames"));
  const file = join(root, "data/reference/us-anchors.json");
  writeFileSync(file, stableJson(anchors));
  console.log(`${Object.keys(anchors).length} anchors written to ${file}. Check each against a map before committing it.`);
  for (const [code, a] of Object.entries(anchors)) console.log(`${code}  ${a.name} (${a.lat}, ${a.lon}, GeoNames ${a.geonames_id})`);
}
