// @ts-check
import sitemap from "@astrojs/sitemap";
import { defineConfig } from "astro/config";
import { siteLocation, sitePaths, unlistedIncidentIds } from "./site.config.mjs";

const { site, base } = siteLocation(process.env.SITE_URL);
const paths = sitePaths();
const { publicDir, outDir } = paths;

// Merged and retracted incidents have pages (so old links still work) but stay out of the sitemap.
const unlisted = new Set(site ? unlistedIncidentIds(paths.dataDir).map((id) => new URL(`${base}incident/${id}/`, site).href) : []);

export default defineConfig({
  // The build-time code in src/lib/data.ts is bundled, so it can't find folders from its own location:
  // hand it the absolute paths worked out here.
  vite: { define: { __OO_PATHS__: JSON.stringify(paths) } },
  ...(site ? { site } : {}),
  base,
  output: "static",
  // Pages build to about/index.html and every link the site writes ends in "/". trailingSlash stays "ignore":
  // the host decides for static files, and "always" makes astro preview answer /nope with its own warning
  // page instead of 404.html.
  trailingSlash: "ignore",
  build: { format: "directory" },
  // Astro 7's default ('jsx') drops the spaces between inline elements, which would run the linked names of
  // the footer credit together. true removes only whitespace that doesn't change the rendering.
  compressHTML: true,
  publicDir,
  outDir,
  // The sitemap needs the public URL, so it is built only when SITE_URL is set (the deploy workflow sets it).
  integrations: site ? [sitemap({ filter: (page) => !unlisted.has(page) && !page.endsWith("/404/") })] : [],
  devToolbar: { enabled: false },
});
