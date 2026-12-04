// Builds the test site for Playwright's fixture runs (playwright.config.ts sets OO_* and SITE_URL).
// It writes only to the test folders, never to public/data/ or dist/, so a test run leaves the real build alone.
// The map runs offline: PUBLIC_MAP_STYLE (playwright.config.ts) names tests/fixtures/map-style.json, copied here, and
// the power grid is tests/fixtures/grid/ (CI's grid job's output), never public/grid/ (T5.5).
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import { buildSiteData } from "@oo/pipeline/build/site-data";
import { sitePaths, siteRoot } from "../site.config.mjs";

const paths = sitePaths();
const realPublic = join(siteRoot, "public");
if (paths.publicDir === realPublic || paths.outDir === join(siteRoot, "dist")) {
  throw new Error("e2e-build.mjs only writes a test build: set OO_PUBLIC_DIR and OO_OUT_DIR (playwright.config.ts does)");
}

rmSync(paths.publicDir, { recursive: true, force: true });
cpSync(realPublic, paths.publicDir, {
  recursive: true,
  filter: (src) => !["data", "grid"].includes(relative(realPublic, src).split(sep)[0]),
});
const fixtures = join(siteRoot, "tests", "fixtures");
cpSync(join(fixtures, "map-style.json"), join(paths.publicDir, "map-style.json"));
if (existsSync(join(fixtures, "grid"))) cpSync(join(fixtures, "grid"), join(paths.publicDir, "grid"), { recursive: true });
const summary = await buildSiteData({
  dataDir: paths.dataDir,
  referenceDir: paths.referenceDir,
  outDir: join(paths.publicDir, "data"),
  // Fixed, so the fixture build is the same every time.
  now: new Date("2026-12-01T05:41:00Z"),
});
console.log(`Test data: ${summary.total} published incidents from ${paths.dataDir}`);

const astro = join(dirname(createRequire(import.meta.url).resolve("astro/package.json")), "bin", "astro.mjs");
execFileSync(process.execPath, [astro, "build"], { cwd: siteRoot, stdio: "inherit" });
