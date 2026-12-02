// Which build the browser tests run against (see playwright.config.ts).
//   fixture (default): the site built from tests/fixtures/data, with test hooks, under /oo-test/
//   archive: the real build in dist/
//   deployed: a live site at OO_E2E_BASE_URL (only @smoke tests)
export type E2eMode = "fixture" | "archive" | "deployed";

export const mode = (process.env.OO_E2E ?? "fixture") as E2eMode;
if (!["fixture", "archive", "deployed"].includes(mode)) throw new Error(`OO_E2E must be fixture, archive or deployed, not "${mode}"`);
