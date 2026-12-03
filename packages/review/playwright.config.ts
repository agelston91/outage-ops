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
  reporter: [["list"]],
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
