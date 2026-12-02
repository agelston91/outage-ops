# Handoff: Phase 2 done, Phase 3 next

Written 1 December 2026, at the end of the session that built cards T2.1–T2.7. Read `AGENTS.md`, `docs/DESIGN.md` and `docs/PLAN.md` first; this note covers what those don't. The Phase 1 handoff is in git history (`git show 051b1ea:docs/HANDOFF.md`).

## State

- Phase 2 is one commit per card (T2.1 to T2.7), then two T2.7 follow-ups for the map page's Lighthouse score (below), on top of two housekeeping commits: the symlinked-folder test now passes on Windows, and `package-lock.json` is committed, with CI on `npm ci`. Each piece reached `main` through a pull request.
- The site is published from `main` to GitHub Pages: <https://agelston91.github.io/outage-ops/>. The repository is <https://github.com/agelston91/outage-ops>. `docs/runbook.md` covers deploys, rollbacks and the monthly spot-check.
- Data: 2,581 incident files. 2,578 CS1 rows (2,570 published, 8 merged) and 3 confirmed cyberattacks added by hand (`origin: manual`): `20151223-bc680d`, `20151223-1aceba` and `20161217-6f5017`.
- Lighthouse on the last CI run (median of 3 runs): the map page scores 100 for performance and 100 for accessibility, and the scoreboard 100 and 100. The targets are accessibility 95 on both, and performance 80 on the map and 90 on the scoreboard.

## Check it works

```sh
npm install
npx playwright install chromium   # once
npm run check                     # typecheck (pipeline, then site) + unit tests
npm run validate                  # 2581 incident file(s) valid.
npm run geo:download && npm run migrate:cs1   # then git status stays clean
npm run build                     # data files, then 2,587 pages in packages/site/dist/
npm run test:e2e                  # browser tests on the test build
OO_E2E=archive npm run test:e2e   # browser tests on dist/
```

## Decisions taken without asking (and what each costs if wrong)

1. date-holidays 3.40, not 4.0: 4.0 needs Node 26 and the repo supports Node 22 and 24 (the floor is now 22.23.4, Astro 7's). Moving to 4 later is a one-line change.
2. The year files' points carry `country` and `region` besides `place`, for the country and region filters.
3. With causes chosen, an animal narrows only the animals (Animals + Weather + Squirrel shows squirrels and storms); with no cause chosen, an agent means that agent only.
4. Astro: `compressHTML: true` (Astro 7's default runs inline links together), `trailingSlash: "ignore"`, `site` and `base` from `SITE_URL`. Every link goes through `href()`.
5. `.astro` files aren't type-checked: `@astrojs/check` needs TypeScript 5 or 6, and the repo uses 7. Logic lives in `src/**/*.ts`, which is checked and unit-tested.
6. The browser tests have three modes (`OO_E2E` = fixture, archive, deployed), tagged `@fixture`, `@archive` and `@smoke`. The test data includes made-up incidents (a windstorm, one whose title is markup, a retraction), marked as test fixtures.
7. The three cyber records take their dates and figures from CISA (IR-ALERT-H-16-056-01) and ESET (Industroyer). The sources CS1's tab cites (Wired, BBC, The Register, Motherboard, Prykarpattyaoblenergo's statement) couldn't be read from the session's environment. They are listed with their Wayback snapshots, but no headline or date.
8. The scoreboard's year chart puts the years before 2000 (33 outages) in one column.
9. `robots.txt` is built (`src/pages/robots.txt.ts`), because the sitemap's address depends on `SITE_URL`. Merged and retracted pages stay out of the sitemap.
10. Lighthouse runs in CI on every push, against the build served with gzip as Pages serves it (`scripts/serve-static.mjs`; `astro preview` doesn't compress, which skews performance), and against the live site after each deploy. The scores show as notes on each run.
11. The Data page's dictionary is generated from `.describe()` texts in the schema (`npm run docs:schema`); a test fails when it goes stale.

## Decided with the owner

- The map starts on the reader's first move, touch, scroll or keypress, or after 8 seconds (`MAP_START_FALLBACK_MS` in `src/map/app.ts`); a `?focus=<id>` link starts it at once. Until then the map box says "Loading the map…", and the count, filters, list and CSV download work without it. When the map started at load, the map page scored 71 to 73 for performance against the target of 80: MapLibre's WebGL start-up blocked the page for 1.7 to 2.9 s in Lighthouse's software rendering. The 100 now measures the page before the map starts. The start-up cost moved to the first interaction, and it hasn't been measured on real hardware.
- Work goes on a branch and reaches `main` through a pull request, which the owner merges.

## Known issues

- The 2015 cyber records have customers and duration `null`: CISA gives about 225,000 customers across three companies, with no figure for each. Someone should read the cited articles and fill in the per-company figures and headlines.
- zod 3 has a high-severity advisory (GHSA-mrhx-c7xc-m3w5, memory use on oversized collections), fixed only in zod 4. It matters once untrusted input arrives (Phase 3 extraction). Upgrading to zod 4 is its own task.
- On Windows a deep checkout needs `git config core.longpaths true` (README).
- `docs/DESIGN.md`'s data model doesn't list `holiday` or headline-only sources yet (carried over from Phase 1).

## Phase 3 notes

- T3.1 adds "News search: GDELT Project" to the footer credit (`src/layouts/Base.astro`); the smoke test checks the credit word for word, so update `CREDIT` in `tests/e2e/smoke.spec.ts` with it.
- T3.6 adds `lastIntakeRun` to index.json (the type already allows it) and the "Last intake run" footer line.
- New causes appear on the map, the filters and the scoreboard with no site changes: the cause chips and tables read the data.
