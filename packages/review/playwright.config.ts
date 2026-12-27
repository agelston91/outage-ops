// The desk's browser tests (npm run test:e2e:desk from the repo root): the page built, then the desk served offline
// on a fresh copy of the test data (tests/serve.mjs), in one worker, since its decisions change that data.
import { defineConfig, devices } from "@playwright/test";

const PORT = 4331;
const inherited = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => e[1] !== undefined));

export default defineConfig({
  testDir: "tests",
  testMatch: "*.spec.ts",
  workers: 1,
  fullyParallel: false,
  retries: 0,
  // A decision's status ("Approved as", L's answer) waits for the desk to save and reload, which on a busy machine took
  // over the default 5 s (2 of 10 runs with seven CPU-bound processes beside them, 21 December 2026): still a wait for
  // the page's own state, with room for a slow first save.
  expect: { timeout: 15_000 },
  // On CI the github reporter too, as the site's config has it: a failure names its test and line in a public annotation
  // (the log and the results need a sign-in).
  reporter: process.env.CI ? [["github"], ["list"]] : [["list"]],
  use: { ...devices["Desktop Chrome"], baseURL: `http://127.0.0.1:${PORT}/`, viewport: { width: 1280, height: 900 } },
  webServer: {
    command: "npx vite build && node tests/serve.mjs",
    url: `http://127.0.0.1:${PORT}/api/meta`,
    env: inherited,
    timeout: 120_000,
    reuseExistingServer: false,
    stdout: "pipe",
  },
});
