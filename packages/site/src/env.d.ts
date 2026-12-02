/// <reference types="astro/client" />

interface ImportMetaEnv {
  /** "true" in the test build (playwright.config.ts), which exposes test hooks such as window.__ooMap. */
  readonly PUBLIC_OO_TEST?: string;
  /** MapLibre style URL; default https://tiles.openfreemap.org/styles/positron. */
  readonly PUBLIC_MAP_STYLE?: string;
  /** The project's repository (https://github.com/<owner>/<repo>), for tips and contact; set by the deploy workflow. */
  readonly PUBLIC_REPO_URL?: string;
}
