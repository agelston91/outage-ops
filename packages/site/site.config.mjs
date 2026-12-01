// Where the site reads its data from and builds to. Shared by astro.config.mjs, the build-time code in
// src/lib/ and the Playwright setup, so a test build can point everything at its own folders.
//   OO_DATA_DIR       incident files for the incident pages (default: <repo>/data)
//   OO_REFERENCE_DIR  agents, targets and countries (default: <repo>/data/reference)
//   OO_PUBLIC_DIR     static files, including data/ from npm run build:data (default: public)
//   OO_OUT_DIR        the build (default: dist)
//   SITE_URL          the public URL, e.g. https://example.github.io/outage-ops/ (sets Astro's site and base)
import { resolve } from "node:path";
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
  };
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
