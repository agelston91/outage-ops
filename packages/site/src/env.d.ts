/// <reference types="astro/client" />

interface ImportMetaEnv {
  /** "true" in the test build (playwright.config.ts), which exposes test hooks such as window.__ooMap. */
  readonly PUBLIC_OO_TEST?: string;
  /** MapLibre style URL; default https://tiles.openfreemap.org/styles/positron. */
  readonly PUBLIC_MAP_STYLE?: string;
}
