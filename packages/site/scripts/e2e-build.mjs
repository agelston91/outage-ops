// Builds the test site for Playwright's fixture runs (playwright.config.ts sets OO_* and SITE_URL).
// It writes only to the test folders, never to public/data/ or dist/, so a test run leaves the real build alone.
import { execFileSync } from "node:child_process";
import { cpSync, rmSync } from "node:fs";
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
  filter: (src) => relative(realPublic, src).split(sep)[0] !== "data",
});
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
