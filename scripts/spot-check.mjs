// npm run spot-check [-- --site <public URL>] [--count 3]
// CyberSquirrel1's monthly spot-check: picks published incidents at random and prints what to check for each
// (docs/runbook.md). Read-only.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const arg = (name, fallback) => {
  const k = process.argv.indexOf(name);
  return k > 0 && process.argv[k + 1] ? process.argv[k + 1] : fallback;
};
const site = arg("--site", "http://localhost:4321/").replace(/\/?$/, "/");
const count = Number(arg("--count", "3"));

const dir = join(root, "data", "incidents");
const published = readdirSync(dir, { recursive: true })
  .filter((f) => String(f).endsWith(".json"))
  .map((f) => JSON.parse(readFileSync(join(dir, String(f)), "utf8")))
  .filter((i) => i.status === "published");

for (let n = 0; n < count && published.length > 0; n++) {
  const [i] = published.splice(Math.floor(Math.random() * published.length), 1);
  const place = [i.place.city, i.place.region, i.place.country].filter(Boolean).join(", ");
  console.log(`\n${i.id}  ${i.date}  ${place}`);
  console.log(`  ${i.title}`);
  console.log(`  Page:   ${site}incident/${i.id}/`);
  console.log(`  On map: ${site}?focus=${i.id}  (is the point in ${place}${i.geo.precision === "city" ? "" : `, at ${i.geo.precision} precision`}?)`);
  for (const s of i.sources) {
    console.log(`  Source: ${s.url ?? `(no link) ${s.title}`}  Wayback: ${s.archive?.status ?? "not checked"}${s.archive?.url ? ` ${s.archive.url}` : ""}`);
  }
}
console.log("\nFor each: open the page, use Show on map, open every source and its Wayback copy; file an issue for anything wrong.");
