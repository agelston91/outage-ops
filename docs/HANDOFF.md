# Handoff: Phase 3 under way (T3.1 and T3.2 done, T3.3 next)

Written 1 December 2026 at the end of the session that built cards T2.1–T2.7. Updated on 2 December with the first spot-check, zod 4, the owner's plan for Phases 3 to 5, and then T3.1 and T3.2. Read `AGENTS.md`, `docs/DESIGN.md` and `docs/PLAN.md` first; this note covers what those don't. The Phase 1 handoff is in git history (`git show 051b1ea:docs/HANDOFF.md`).

## Phase 3 so far

- **Branch `phase-3/intake`**, pushed, not merged yet (the owner merges; get T3.1–T3.5 merged before T3.6). T3.1 is 35610c5 and T3.2 is f7c7db1. Each card went through a three-angle review in which a skeptic reproduced every finding: 20 for T3.1, 24 for T3.2, all fixed and pinned by tests (the commit messages list them).
- **GDELT refuses this machine.** Since the morning of 2 December, api.gdeltproject.org answers 429, even to one request after a long pause, and holds connections for 10–13 seconds first. T3.1's live sources check worked for each query on its own: 2 Canadian articles before the block, then 2 US articles when one request got through at 11:53 UTC. GDELT's volume looked low (2–7 US articles per six hours), so check its recall while collecting for T3.3: compare a longer window, the bare query without `sourcecountry`, and a known outage story. T3.2's done-when (a day of live results, filtered as a quick read says it should be) is still to run: `npm run intake -- --since 24h --dry-run --list`. Production intake runs on GitHub's runners (T3.6), which this block doesn't touch; a workflow run is also a way to do these checks.
- **The pre-filter's safety net:** `packages/pipeline/test/fixtures/prefilter-headlines.json`, 165 headlines, and a test that no published archive title is dropped. Any rule change must keep both green.
- **T3.3's groundwork**, in `spikes/extraction/` (throwaway, as the card says):
  - `LABELING.md`, the gold-label guide;
  - `prompts/v1.md` (the card's rules) and `prompts/v2.md` (adds the agent list, the non-outage cases and worked examples);
  - `collect.ts`, which gathers a week of GDELT articles through the real T3.1–T3.2 code and caches each article's text outside the repo.
  Still to do: collect (needs GDELT); label 60 with agents (two each, a third settles disagreements); write the runner and score; write REPORT.md. Then stop for the owner's checkpoint.
- **For the spike's API calls** (from the Claude API reference, December 2026):
  - Forced `tool_choice` returns a 400 on Claude Sonnet 5.5, so extraction uses structured outputs (`client.messages.parse` with `output_config.format: zodOutputFormat(ExtractionSchema)`), not the card's "tool use, the schema as the tool's input schema". Record that change in T3.4.
  - Send no `temperature`: non-default values return a 400 on Sonnet 5.5 and Haiku 5.5.
  - Use `output_config.effort: "low"` for extraction.
  - The models are `claude-haiku-5-5` ($0.10/$0.50 per million tokens) and `claude-sonnet-5-5` ($2/$10). The whole spike should cost a few dollars.
  - It needs `@anthropic-ai/sdk`, `@mozilla/readability` and `linkedom`, which T3.4 names; install them first.
  - `ANTHROPIC_API_KEY` was not set yet on 2 December.
- **Another session** works in this folder's sibling worktree, `outage-ops-backfill` (branch `backfill/animal-2020-2026`): "Backfill animal outages, Nov 2020–Dec 2026, for review". Leave its worktree alone. If it also calls GDELT, both sessions share GDELT's per-machine limit.

## Start here: the owner's plan for Phases 3 to 5

- Finish the project from `docs/PLAN.md`, phase by phase: Phase 3 (T3.1–T3.6), then Phase 4 (T4.1–T4.4), then Phase 5 (T5.1–T5.6).
- Work as in Phase 2: tests first, one commit per card, and the full suite passing at every commit.
- Stop and check with the owner:
  - after T3.3, the throwaway spike: show its results, with the gold labels, before building the extractor;
  - before Phase 5: its cards are only sketches, so refine each one with the owner and update `docs/PLAN.md` before building.
- At the end of each phase, run everything together: archive import, site build, news intake, review desk, publish and the live site. Fix whatever breaks, update this note, and tell the owner what's done and what's next.
- Say so when the chat gets long; the owner will continue in a new one.

## Decided for Phase 3 (2 December 2026)

- **Gold labels (T3.3):** agents draft them. Two label each article independently, and a third settles disagreements. The owner reviews the labels alongside the spike's results at the T3.3 checkpoint, instead of correcting every row first.
- **News sources (T3.1):** GDELT only for now. `config/intake.json` ships with no Google Alerts feeds, and the RSS reader is tested on a fixture built to Google Alerts' Atom format rather than a real capture; say so in the fixture's name or a comment. The owner can create alerts later and add their feed URLs.
- **The Claude API key:** the owner sets it in their own terminal as a Windows user variable: `setx ANTHROPIC_API_KEY "<key>"`. Read it at run time from the user environment (in PowerShell, `[Environment]::GetEnvironmentVariable("ANTHROPIC_API_KEY", "User")`), pass it only to the process that needs it, and never print, log or commit it. Never ask for it in chat, and never use a key pasted into one: treat that key as exposed and ask the owner to replace it. At T3.6 the owner adds the key as a GitHub Actions secret.
- **Later keys:** for T4.3 the owner creates archive.org keys (archive.org/account/s3.php) and sets `IA_ACCESS_KEY` and `IA_SECRET_KEY` the same way, then as Actions secrets.
- **Merging:** the owner opens and merges every pull request. T3.6's schedule only runs from `main`, so get T3.1–T3.5 merged before T3.6.

## Setting up a fresh clone on Windows

- Clone with long paths on: `git clone -c core.longpaths=true https://github.com/agelston91/outage-ops.git`. Some fixture paths are 260 characters long.
- Git lives in `C:\Program Files\Git\cmd`; prepend it to `PATH` in any shell that started before Git was installed. The shell is Windows PowerShell 5.1: no `&&`, so chain with `;` and check `$LASTEXITCODE`.
- Node 26 runs the TypeScript directly (the floor is 22.23.4). Then `npm install`, `npx playwright install chromium` and `npm run geo:download`.
- `data/raw/cs1/original-map.json` is git-ignored, so a clone doesn't have it. It is only used to cross-check geocoding; copy it from the original `outage-ops.zip` if needed, and never commit it.
- Local Lighthouse needs the installed Chrome (`C:\Program Files\Google\Chrome\Application\chrome.exe`); Playwright's Chromium fails with `spawn UNKNOWN`. Other apps can saturate this machine's CPU, so the scores from GitHub's runners are the ones that count.
- On 1 and 2 December 2026, web.archive.org answered 429 to every page request from this machine, while the availability API at archive.org/wayback/available kept working. T4.3 must keep to 7 captures a minute and stop on a 429, as its card says.

## State

- Phase 2 is one commit per card (T2.1 to T2.7), then two T2.7 follow-ups for the map page's Lighthouse score (below), on top of two housekeeping commits: the symlinked-folder test now passes on Windows, and `package-lock.json` is committed, with CI on `npm ci`. Each piece reached `main` through a pull request.
- zod is 4.6.7 (pull request #3), for the advisory GHSA-mrhx-c7xc-m3w5. zod's own error messages are worded differently from zod 3's; commit 861d1b3's message lists the changes.
- The site is published from `main` to GitHub Pages: <https://agelston91.github.io/outage-ops/>. The repository is <https://github.com/agelston91/outage-ops>. `docs/runbook.md` covers deploys, rollbacks and the monthly spot-check.
- Data: 2,581 incident files. 2,578 CS1 rows (2,570 published, 8 merged) and 3 confirmed cyberattacks added by hand (`origin: manual`): `20151223-bc680d`, `20151223-1aceba` and `20161217-6f5017`.
- The first monthly spot-check (2 December 2026) drew cs1-0885, cs1-1029 and cs1-2347. CS1 had cs1-0885 a day early and with the headline's rounded count, and cs1-1029 without the count its story gives. Archive rows are generated, so fixes go in `data/overrides/corrections.csv`, which `npm run migrate:cs1` applies (`data/overrides/README.md`). cs1-2347 wasn't checked: dentonrc.com and the Wayback Machine both answered "Too Many Requests" to this machine, even in a browser, and the owner dropped it. T2.7's "spot-check passes on three random incidents" is therefore met for two.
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
12. A duration taken from "back by <time>" is an upper bound. It is recorded only when the story pins the end down, as Xcel's staged restoration figures did for cs1-0885, and the note says "at most". Otherwise the duration stays "not reported" and the note gives the times, as for cs1-1029.

## Decided with the owner

- The map starts on the reader's first move, touch, scroll or keypress, or after 8 seconds (`MAP_START_FALLBACK_MS` in `src/map/app.ts`); a `?focus=<id>` link starts it at once. Until then the map box says "Loading the map…", and the count, filters, list and CSV download work without it. When the map started at load, the map page scored 71 to 73 for performance against the target of 80: MapLibre's WebGL start-up blocked the page for 1.7 to 2.9 s in Lighthouse's software rendering. The 100 now measures the page before the map starts. The start-up cost moved to the first interaction, and it hasn't been measured on real hardware.
- Work goes on a branch and reaches `main` through a pull request, which the owner merges.
- The 2015 cyber records keep customers and duration as `null` (CISA gives about 225,000 customers across three companies, with no figure for each). The owner chose not to chase per-company figures.

## Known issues

- On Windows a deep checkout needs `git config core.longpaths true` (README).
- `docs/DESIGN.md`'s data model doesn't list `holiday` or headline-only sources yet (carried over from Phase 1).
- T4.4's desk corrections will edit incident files, but archive rows are regenerated by `npm run migrate:cs1`. For a `cs1-*` incident the desk should write a line to `data/overrides/corrections.csv` instead, or the next migration undoes the edit.

## Phase 3 notes

- T3.1 adds "News search: GDELT Project" to the footer credit (`src/layouts/Base.astro`); the smoke test checks the credit word for word, so update `CREDIT` in `tests/e2e/smoke.spec.ts` with it.
- T3.6 adds `lastIntakeRun` to index.json (the type already allows it) and the "Last intake run" footer line.
- New causes appear on the map, the filters and the scoreboard with no site changes: the cause chips and tables read the data.
