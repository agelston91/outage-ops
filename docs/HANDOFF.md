# Handoff: Phase 3 under way (T3.1 to T3.5 done, T3.6 next)

Written 1 December 2026 at the end of the session that built cards T2.1–T2.7. Updated on 2 December with the first spot-check, zod 4, the owner's plan for Phases 3 to 5, T3.1 and T3.2, then T3.3, then T3.4 and T3.5. Read `AGENTS.md`, `docs/DESIGN.md` and `docs/PLAN.md` first; this note covers what those don't. The Phase 1 handoff is in git history (`git show 051b1ea:docs/HANDOFF.md`).

## Phase 3 so far

- **Branch `phase-3/intake`**, pushed, waiting for the owner's merge (the owner merges; T3.6 starts on a new branch from `main` after it, and Phase 4 waits for T3.6: the owner, 2 December). T3.1 35610c5, T3.2 f7c7db1 and its follow-up bd20944 (the Blackout Wednesday rule), T3.3 68dd26c, T3.4 e8a601b, T3.5 fc5e13c. `main` was merged in twice (fe8577c, e8418ad), so the branch has all 291 backfill queue items. CI passed on fc5e13c.
- **T3.3:** the owner chose `claude-sonnet-5-5` with `spikes/extraction/prompts/v3.md`. `spikes/extraction/REPORT.md` has the spike's scores and failures. The evaluation set is `data/eval/gold.csv` (72 rows; rulebook `data/eval/LABELING.md`); the owner hasn't reviewed the labels yet.
- **T3.4 is done:** `extractIncident` with prompt `src/intake/prompts/extract-v1.md` (v3 plus REPORT.md's place rules) and `npm run eval:extract`. On the gold set: outage precision 0.97, recall 1.00, cause 1.00, city + country 0.84 against the card's 0.90. The owner accepted 0.84 for now (2 December): every item goes to a person. Of the five place misses, three are model errors (James City County as the town "James City", a multi-state wire story with no country, Spartanburg taken from "Spartanburg Water") and two are judgement calls in the labels (a headline-only "zona de Chanchamayo"; Bradford on Tone, where the swan hit the lines, against the headline's Wellington). A run costs about $0.40; two thirds of the input comes from the prompt cache.
- **T3.5 is done but for its live check:** `npm run intake` runs from the sources to queue files (AGENTS.md, "News intake"). The live 24-hour run hasn't happened: GDELT refuses this machine. The plan put to the owner: they add `ANTHROPIC_API_KEY` as a repository Actions secret (T3.6 needs it anyway), and a throwaway branch `spike/intake-live` gets one push-triggered workflow that runs `npm run intake -- --since 24h` and commits `data/queue`, `data/rejected` and `data/runs` back to that branch, to be checked with `npm run validate`. Waiting for their answer; the alternative is to let T3.6's first scheduled runs be the live check.
- The ledger at `.superpowers/sdd/PLAN/progress.md` (git-ignored) lists each ruling. `.github/workflows/spike-collect.yml` is untracked here and must not be committed to this branch.
- **GDELT is unreliable from everywhere.** This machine gets 429s (since the morning of 2 December). GitHub's runners get 429s and connection timeouts part of the time: asked a day at a time, the US query answered 4 days out of 10. Most of what it returns isn't about outages (it matches the words anywhere in an article), and it missed both known animal outages in its window. The throwaway branch `spike/extraction-collect` holds the runner workflow and its outputs; keep it until the owner OKs deleting it. Recommendation in REPORT.md: Google Alerts feeds as a second source (the owner creates the alerts and gives their RSS links for `config/intake.json`).
- **T3.2's live check ran** on the runner: a day of US results, nothing dropped, right on a quick read; the US collection then showed two Blackout Wednesday headlines the rule missed, fixed in bd20944. The pre-filter's safety net: `packages/pipeline/test/fixtures/prefilter-headlines.json` (now 169 headlines) and a test that no published archive title is dropped.
- **For API calls** (Claude API reference, December 2026): structured outputs (`output_config.format`, the JSON schema from `zodOutputFormat(ExtractionSchema)`), because a forced `tool_choice` is a 400 on Sonnet 5.5; no `temperature` (a 400); `output_config.effort: "low"`; the beta endpoint with server-side fallback (`fallbacks: "default"`) so a refused article is re-read by another model. The key is the Windows user variable `ANTHROPIC_API_KEY` (set 2 December): read it with `[Environment]::GetEnvironmentVariable("ANTHROPIC_API_KEY", "User")` and pass it only to the process that needs it (`docs/runbook.md` has the one-liner). The spike spent $7.19; T3.4's eval $0.36.
- **Checking one card's commit alone:** stage its files (`git update-index --cacheinfo` stages another version of a file that has both cards' changes), then `git commit-tree` from `git write-tree` and `git worktree add --detach` it in the scratchpad, with junctions (PowerShell `New-Item -ItemType Junction`) to `node_modules` and `packages/pipeline/node_modules`. Remove the junctions with `cmd /c rmdir` before `git worktree remove`, or the removal can reach into the real folders.
- **This clone has no git identity**; commits are made with `git -c user.name=Claude -c user.email=noreply@anthropic.com`, so the repo config stays empty (T4.1's reviewer comes from `git config user.name`).
- **The owner switched on Ultracode** during T3.3: the gold labels were settled and audited by workflows of independent agents (two labellers, three adjudicators per dispute, two auditors per agreed row).

## Start here: the owner's plan for Phases 3 to 5

- Finish the project from `docs/PLAN.md`, phase by phase: Phase 3 (T3.1–T3.6), then Phase 4 (T4.1–T4.4), then Phase 5 (T5.1–T5.6).
- Work as in Phase 2: tests first, one commit per card, and the full suite passing at every commit.
- Stop and check with the owner:
  - after T3.3, the throwaway spike: show its results, with the gold labels, before building the extractor (done);
  - before T3.6: the owner merges `phase-3/intake` into `main`; T3.6 is built on a new branch from `main`, and the owner adds `ANTHROPIC_API_KEY` as an Actions secret;
  - before Phase 5: its cards are only sketches, so refine each one with the owner and update `docs/PLAN.md` before building.
- Next: the live 24-hour intake run (above), then T3.6 after the merge, then Phase 4 (the review desk must be able to clear the 291 backfill items; T4.3 needs the archive.org keys; T4.4 sends corrections to `cs1-*` rows to `data/overrides/corrections.csv`).
- At the end of each phase, run everything together: archive import, site build, news intake, review desk, publish and the live site. Fix whatever breaks, update this note, and tell the owner what's done and what's next.
- Say so when the chat gets long; the owner will continue in a new one.

## Decided for Phase 3 (2 December 2026)

- **Gold labels (T3.3):** agents draft them. Two label each article independently, and a third settles disagreements. The owner reviews the labels alongside the spike's results at the T3.3 checkpoint, instead of correcting every row first.
- **News sources (T3.1):** GDELT, and since 2 December the owner's 20 Google Alerts feeds (`config/intake.json`; their links are public there, as the plan said: the owner, "Stick with the plan for now"). The reader is tested on the hand-built fixture and on a real capture (`test/fixtures/google-alert-real.xml`, its snippet replaced). All 20 feeds answered from this machine and parsed.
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
- `data/reference/countries.json` has 59 countries. A story from anywhere else (the US Virgin Islands, VI, say) is queued without a country, flagged `country_unlisted:<code>`, until someone adds the country there; the desk can't approve it before.
- `npm run migrate:cs1` rewrites one line of `docs/migration-report.md` whenever GeoNames publishes a new dump (its sha256). Revert that line unless the dump is meant to change.

## Phase 3 notes

- T3.1 adds "News search: GDELT Project" to the footer credit (`src/layouts/Base.astro`); the smoke test checks the credit word for word, so update `CREDIT` in `tests/e2e/smoke.spec.ts` with it.
- T3.6 adds `lastIntakeRun` to index.json (the type already allows it) and the "Last intake run" footer line.
- New causes appear on the map, the filters and the scoreboard with no site changes: the cause chips and tables read the data.
