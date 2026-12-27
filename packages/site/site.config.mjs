// Where the site reads its data from and builds to. Shared by astro.config.mjs, the build-time code in
// src/lib/ and the Playwright setup, so a test build can point everything at its own folders.
//   OO_DATA_DIR       incident files for the incident pages (default: <repo>/data)
//   OO_REFERENCE_DIR  agents, targets and countries (default: <repo>/data/reference)
//   OO_PUBLIC_DIR     static files, including data/ from npm run build:data (default: public)
//   OO_OUT_DIR        the build (default: dist)
//   OO_POSTING_CONFIG config/posting.json, for the Bluesky account's handle (default: <repo>/config/posting.json)
//   SITE_URL          the public URL, e.g. https://example.github.io/outage-ops/ (sets Astro's site and base)
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const siteRoot = fileURLToPath(new URL(".", import.meta.url));
export const repoRoot = resolve(siteRoot, "../..");

/** @param {Record<string, string | undefined>} env */
export function sitePaths(env = process.env) {
  return {
    dataDir: env.OO_DATA_DIR ? resolve(env.OO_DATA_DIR) : resolve(repoRoot, "data"),
    referenceDir: env.OO_REFERENCE_DIR ? resolve(env.OO_REFERENCE_DIR) : resolve(repoRoot, "data/reference"),
    publicDir: env.OO_PUBLIC_DIR ? resolve(env.OO_PUBLIC_DIR) : resolve(siteRoot, "public"),
    outDir: env.OO_OUT_DIR ? resolve(env.OO_OUT_DIR) : resolve(siteRoot, "dist"),
    postingConfig: env.OO_POSTING_CONFIG ? resolve(env.OO_POSTING_CONFIG) : resolve(repoRoot, "config/posting.json"),
  };
}

/**
 * Ids of the incident files that aren't published (merged or retracted): their pages say noindex, so they stay out
 * of the sitemap.
 * @param {string} dataDir
 * @returns {string[]}
 */
export function unlistedIncidentIds(dataDir) {
  const dir = join(dataDir, "incidents");
  const ids = [];
  for (const file of readdirSync(dir, { recursive: true })) {
    if (!String(file).endsWith(".json")) continue;
    const incident = JSON.parse(readFileSync(join(dir, String(file)), "utf8"));
    if (incident.status !== "published") ids.push(incident.id);
  }
  return ids.sort();
}

/**
 * SITE_URL "https://example.github.io/outage-ops/" → site "https://example.github.io", base "/outage-ops/".
 * @param {string | undefined} siteUrl
 * @returns {{ site: string | undefined, base: string }}
 */
export function siteLocation(siteUrl) {
  if (!siteUrl) return { site: undefined, base: "/" };
  const url = new URL(siteUrl);
  return { site: url.origin, base: url.pathname.replace(/\/?$/, "/") };
}
