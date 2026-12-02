// node scripts/lighthouse-summary.mjs: the median Lighthouse scores per page from .lighthouseci/lhr-*.json.
// In GitHub Actions each page also becomes a notice annotation, readable on the run's page without opening logs.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = ".lighthouseci";
const runs = existsSync(dir)
  ? readdirSync(dir)
      .filter((f) => /^lhr-.*\.json$/.test(f))
      .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")))
  : [];
if (runs.length === 0) {
  console.log("No Lighthouse results in .lighthouseci/");
  process.exit(0);
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)];
};
const byUrl = new Map();
for (const lhr of runs) byUrl.set(lhr.finalDisplayedUrl, [...(byUrl.get(lhr.finalDisplayedUrl) ?? []), lhr]);

for (const [url, lhrs] of byUrl) {
  const score = (key) => Math.round(100 * median(lhrs.map((l) => l.categories[key]?.score ?? 0)));
  const metric = (id) => {
    const values = lhrs.map((l) => l.audits[id]?.numericValue ?? 0);
    const v = median(values);
    return id === "cumulative-layout-shift" ? v.toFixed(3) : `${Math.round(v)} ms`;
  };
  const line =
    `performance ${score("performance")}, accessibility ${score("accessibility")}, best practices ${score("best-practices")}, ` +
    `SEO ${score("seo")}; FCP ${metric("first-contentful-paint")}, LCP ${metric("largest-contentful-paint")}, ` +
    `TBT ${metric("total-blocking-time")}, CLS ${metric("cumulative-layout-shift")} (median of ${lhrs.length})`;
  if (process.env.GITHUB_ACTIONS) console.log(`::notice title=Lighthouse ${new URL(url).pathname}::${line}`);
  console.log(`${url}  ${line}`);
}
