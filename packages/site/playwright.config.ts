// Browser tests (npx playwright test, or npm run test:e2e from the repo root). OO_E2E picks the build:
//   fixture (default): builds the site from tests/fixtures/data into .e2e/ under the base path /oo-test/, with the
//                      test hooks on, then serves it with astro preview. Leaves public/data and dist alone.
//   archive:           serves the real build in dist/ (run npm run build first); skips the @fixture tests.
//   deployed:          runs the @smoke tests against OO_E2E_BASE_URL, e.g. https://example.github.io/outage-ops/
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import { siteLocation } from "./site.config.mjs";
import { mode } from "./tests/e2e/env.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const FIXTURE_PORT = 4329;
const ARCHIVE_PORT = 4330;

const inherited = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));
const fixtureEnv = {
  OO_DATA_DIR: here("./tests/fixtures/data"),
  OO_PUBLIC_DIR: here("./.e2e/public"),
  OO_OUT_DIR: here("./.e2e/dist"),
  OO_POSTING_CONFIG: here("./tests/fixtures/posting.json"),
  SITE_URL: `http://127.0.0.1:${FIXTURE_PORT}/oo-test/`,
  PUBLIC_OO_TEST: "true",
  // A background-only style with no tiles or glyphs (tests/fixtures/map-style.json), so the map tests run offline;
  // the @smoke tests cover the live basemap.
  PUBLIC_MAP_STYLE: `http://127.0.0.1:${FIXTURE_PORT}/oo-test/map-style.json`,
};

function target() {
  if (mode === "deployed") {
    const url = process.env.OO_E2E_BASE_URL;
    if (!url) throw new Error("OO_E2E=deployed needs OO_E2E_BASE_URL");
    return { baseURL: url.endsWith("/") ? url : `${url}/`, grep: /@smoke/ };
  }
  if (mode === "archive") {
    // Serve dist/ under the base path it was built with (SITE_URL, if the build had one).
    const url = `http://127.0.0.1:${ARCHIVE_PORT}${siteLocation(process.env.SITE_URL).base}`;
    return {
      baseURL: url,
      grepInvert: /@fixture/,
      webServer: {
        command: `npx astro preview --host 127.0.0.1 --port ${ARCHIVE_PORT}`,
        url,
        env: inherited,
        timeout: 60_000,
        reuseExistingServer: false,
      },
    };
  }
  return {
    baseURL: fixtureEnv.SITE_URL,
    grepInvert: /@archive/,
    webServer: {
      command: `node scripts/e2e-build.mjs && npx astro preview --host 127.0.0.1 --port ${FIXTURE_PORT}`,
      url: fixtureEnv.SITE_URL,
      env: { ...inherited, ...fixtureEnv },
      timeout: 300_000,
      reuseExistingServer: false,
      stdout: "pipe" as const,
    },
  };
}

const { baseURL, webServer, ...filters } = target();

export default defineConfig({
  testDir: "tests/e2e",
  outputDir: "test-results",
  // Each page starts a WebGL map, which headless Chromium draws on the CPU: give tests room under load.
  timeout: 60_000,
  expect: { timeout: 10_000 },
  workers: process.env.CI ? 2 : 3,
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : [["list"]],
  ...filters,
  use: { baseURL, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  ...(webServer ? { webServer } : {}),
});
