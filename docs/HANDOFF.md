# Handoff: T4.2 built, the T4.1 fixes waiting for merge, T4.3 in review

Written 1 December 2026 at the end of the session that built cards T2.1–T2.7. Updated on 2 December with the first spot-check, zod 4, the owner's plan for Phases 3 to 5, T3.1 to T3.3, then T3.4 to T3.6 and the first live intake run, and on 3 December with T4.1, the review desk, the refined Phase 5 cards, the T4.1 fixes and T4.2. Read `AGENTS.md`, `docs/DESIGN.md` and `docs/PLAN.md` first; this note covers what those don't. The Phase 1 handoff is in git history (`git show 051b1ea:docs/HANDOFF.md`).

## Phase 4

- **Merged on 3 December:** T3.6 (pull request #8, 0c58f51), then T4.1 with its follow-ups (pull request #9, 972cf13): T4.1 84d6f7d, the T3.6 follow-up cbbd50b, the Phase 5 check's plan additions 882c4cb, the T4.1 follow-up c828829 and the evidence-quote wording b6a8a59. T3.6 is done once two scheduled intake runs have committed queue files and run lines on `main`. GitHub registered the workflow at 11:33 UTC on 3 December, and its first slot, 12:23 UTC, produced no run (GitHub delays or drops scheduled runs under load). Check the Actions tab (Intake) and `data/runs/` after the 18:23 UTC slot; the owner can also start a run by hand (Actions, Intake, Run workflow).
- **The Phase 5 check (3 December):** the parent session checked the Phase 5 drafts against Phase 4 and sent 21 items, all accepted and written into PLAN.md as "Added from the Phase 5 check" blocks on T4.1 to T4.4. T4.1's eight landed as its follow-up: the review log keeps facts, not counts (articles, near, every reading's extractor with its effort and prompt hash), `changed` is `diffIncident(draftIncident(item), approved)`, time counts only while the tab is visible (at most 10 minutes), the reviewer can't be "auto", incidents gain `added`, tips sort with news, and US regions are checked. The owner answered its two questions: evidence quotes stay in the queue files, in the repository but never on the site and outside our licence ("Keep them, fix the wording": DESIGN.md and DATA_LICENSE.md say so), and the review log stays public, with reviewers' names.
- **Phase 5 is refined** (PLAN.md, 3 December 2026): the parent session worked the owner's answers, fact-checks and a critic's fixes into eight cards (T5.1, T5.1b, T5.2, T5.2b, T5.3 to T5.6), with the build order and the owner's decisions at the top; DESIGN.md's open decisions 5, 6 and 8 and its scope follow them. Its notes for the builder, each card's open questions, are in the session notes folder (`side-session-notes/local_7c949636-…/phase5-builder-notes.md`); where a note and a card disagree, the card wins.
- **T4.1's done-when is the owner's:** `npm run review` clears ten real queue items by keyboard alone. Each decision publishes or rejects for good and is logged under the reviewer's `git config user.name` (set it first), so the desk was only tried on copies of the data (`npm run review -- --data-dir <copy>`). The decisions reach the site when they're committed and pushed (`docs/runbook.md`, "Review desk").
- **What T4.1 built** (AGENTS.md, "The review desk"): Hono on 127.0.0.1:4322 and a React page, keyboard first. Every decision appends a line to `data/reviews/<YYYY-MM>.jsonl` for T5.2's gate (the Phase 4 requirements from the parent session, recorded in PLAN.md as "Added for T5.2's gate" in 5a9fc6b), names the version of the card it was made on (409 if the card changed since), and logs its seconds on screen. Intake now writes `extractors` (each reading's model, effort and prompt hash) on each queue item.
- **Reviewed in three rounds** by independent agents (6, 4 and 2): 17 distinct problems, all fixed. The worst: holding A approved the cards behind the current one unseen; a card intake updated mid-view could be approved stale; concurrent writes could lose lines; npm could swallow `--data-dir` and open the real data. The commit message and the ledger list them.
- **T3.6 follow-up:** a reviewer's push that deletes a queue file while an intake run is adding an article to it used to fail that run (a modify/delete conflict on rebase). The commit job now keeps the reviewer's decision, warns, and lists the dropped articles in the run summary. It was simulated in local repositories; it is now live on `main`.
- **The T4.1 fixes**, on `fix/t41-quick` (5fcaf7b, from `main`, CI green; the owner has the pull-request link, and the owner's first real review session pushes only after it is merged). An independent review of T4.1 on `main` kept 12 findings (`side-session-notes/local_7c949636-…/t41-review-findings.md`). The three on the critical path are fixed. `build.test.ts` pinned fires and deaths over all of `data/`, so the first approved fire would have failed every deploy. X now waits like A. Both rebases, intake's commit job and the reviewer's pull, now run with `-X no-renames`, because a big decided item's incident looked like a rename of its queue file. `git -c merge.renames=false pull --rebase` is not enough: `git rebase --continue` runs without it.
- **Still to do from that review**, next to T4.4: keep the near index in step with the disk and drop ids whose files are gone (#2, #10); have reject refuse an item that is already published (#3); make the commit job remember kept decisions across push retries (#5); show near on the card (#8); have the runbook switch to `main` and pull before `npm run review`, and the desk print its branch and commit (#9); add up the seconds over visits (#11); label low and ambiguous geocodes in the map section (#12).
- **T4.2 built**, on `phase-4/edit` (397ad4f), on top of the T4.1 fixes and the refined Phase 5 cards (5c2ee04, which reach `main` with T4.2's pull request). E edits a card and approves it with Ctrl+Enter. The pin can be dragged or typed. M lists the published incidents within 50 km and 2 days, and 1–9 merges into one; archive rows are refused with a pointer to `data/overrides/`. Its commit message lists where it departs from the card. Tests are `node:test` for the logic, plus Playwright browser tests for the desk (`npm run test:e2e:desk`, in CI's e2e job) instead of the card's Vitest (ruled 3 December). Independent agents reviewed it through two lenses, with a skeptic per finding: 9 of 11 findings were kept and fixed. The worst was that a plain Enter in any field of the form approved the card. The two refuted: a headline over 300 characters can't be merged (none comes near), and npm's `--port=` without `--`. Not checked: the desk on the owner's real queue, and OpenFreeMap's tiles from a runner (the browser tests run offline).
- **T4.3 built**, on `phase-4/archive` (b64c5dc, local, in review, not pushed): `npm run archive` and its six-hourly workflow, and `npm run publish`. Its publish rebases too, so it gets `-X no-renames` before it is pushed. It has two questions for the owner: whether Save Page Now's `error:too-many-requests` (the target site's 429) should stop the run, and whether 50 links every 6 hours is right (452 links are due at first).
- **T5.3**, on `phase-5/size` (10d6482, pushed, CI green): the size check first. It touches `build.test.ts` too, so it is rebased onto `main` after the T4.1 fixes merge.

## Phase 3

- **Merged:** T3.1 to T3.5 and the owner's 20 Google Alerts feeds are on `main` (pull request #7, merged at b1d2603): T3.1 35610c5, T3.2 f7c7db1 with bd20944, T3.3 68dd26c, T3.4 e8a601b, T3.5 fc5e13c, feeds 469f0c4.
- **T3.6 merged** (pull request #8, 0c58f51; its follow-up came with T4.1's pull request). It is done once two scheduled runs have committed queue files and run lines (Phase 4, above).
- **T3.4, the extractor:** prompt `src/intake/prompts/extract-v1.md` (T3.3's v3 plus REPORT.md's place rules). Gold set (`npm run eval:extract`): outage precision 0.97, recall 1.00, cause 1.00, city + country 0.84 against the card's 0.90, which the owner accepted for now. Of the five place misses, three are model errors and two are judgement calls in the labels (ledger). About $0.40 an eval run.
- **T3.5, the queue, checked live:** the owner added `ANTHROPIC_API_KEY` as an Actions secret and OK'd the throwaway branch `spike/intake-live`, whose push-triggered workflow ran `npm run intake -- --since 24h` on a runner (GDELT refuses this machine). It read 50 of 59 story groups (the cap) and queued 11 items, which pass `npm run validate`, for about $0.19 (213k tokens in, three quarters from the cache, 7k out).
- **The live run, audited** (two independent auditors per batch, an adjudicator; details in the session notes): 7 of the 11 queued items are real outage reports, so precision on live news is 0.64, against 0.97 on the gold set. All four misses are stories where the outage is only background: a utility chief's apology (twice), a hacked utility website, a planned outage announced for "tonight". On the 7: cause and count right on all, agent, date and place on 6 each. Of the 36 rejected stories, 2 were real outages (Los Angeles storm round-ups, the storm already queued from another story). Decide with the owner whether to tune the prompt's "outage is background" rule on held-out live data; T5.2's 0.95 gate is far off on live news.
- **T3.6, the schedule:** `.github/workflows/intake.yml` (two jobs; AGENTS.md and `docs/runbook.md`, "News intake"). It was reviewed by independent agents in three rounds (21 findings, then 5, then 6), all fixed; the commit message lists them. The monthly token budget is 20 million tokens (about $18), a number the owner can change in `config/intake.json`.
- **GDELT is unreliable from everywhere.** This machine gets 429s (since the morning of 2 December); GitHub's runners get 429s and timeouts part of the time (on the live run, the Canadian query failed). `--catch-up` asks again for windows that failed. Most of what GDELT returns isn't about outages, and the feeds find what it misses.
- **Throwaway branches**, to keep until the owner OKs deleting them: `spike/extraction-collect` (T3.3) and `spike/intake-live` (T3.5's live check, with the 11 queue items, which are not on `main`; the first scheduled runs will find most of those stories again through the feeds).
- **For API calls** (Claude API reference, December 2026): structured outputs (`output_config.format`, the JSON schema from `zodOutputFormat(ExtractionSchema)`), because a forced `tool_choice` is a 400 on Sonnet 5.5; no `temperature` (a 400); `output_config.effort: "low"`; the beta endpoint with server-side fallback (`fallbacks: "default"`). The key is the Windows user variable `ANTHROPIC_API_KEY`: read it with `[Environment]::GetEnvironmentVariable("ANTHROPIC_API_KEY", "User")` and pass it only to the process that needs it (`docs/runbook.md` has the one-liner). Spent so far: the spike $7.19, T3.4's eval $0.36, the live run about $0.19.
- **Working in this shared folder:** other sessions use `C:\Users\agels\Projects\outage-ops`, so don't switch branches there. Build a card in a git worktree in the scratchpad (`git worktree add -b <branch> <path> origin/main`), push from the main checkout (`git push origin <branch>`; pushes from worktrees fail on this machine), and give the worktree its own `node_modules` folder of junctions, one per installed package, with `@oo/pipeline`, `@oo/schema` and `@oo/site` pointing at the worktree's packages (one junction to the whole folder makes the site build import the main checkout's pipeline). Remove junctions with `cmd /c rmdir` before `git worktree remove`, or the removal can reach into the real folders. To check one card's commit alone, stage it, `git commit-tree` from `git write-tree`, and check that commit out in a scratch worktree.
- **This clone has no git identity**; commits are made with `git -c user.name=Claude -c user.email=noreply@anthropic.com`, so the repo config stays empty (T4.1's reviewer comes from `git config user.name`).
- **The owner switched on Ultracode** during T3.3 and again for T3.6: independent agents review each substantive change, with skeptics checking every finding. All of the owner's sessions share one usage limit, so keep a workflow under about ten agents.
- The ledger at `.superpowers/sdd/PLAN/progress.md` (git-ignored) lists each ruling. `.github/workflows/spike-collect.yml` is untracked in the main checkout and must never be committed.

## Start here

- **Phase 4, the review desk:** T4.1 is merged and its fixes wait for the owner's merge; T4.2 is built and T4.3 in review (above). Next T4.4, with the T4.1 review's follow-ups. Every card's "Added for T5.2's gate" and "Added from the Phase 5 check" blocks in PLAN.md are part of its contract. The desk must be able to clear the 291 backfill items (and the live queue); T4.2's merge handles a storm queued at both town and region level (Los Angeles and California on the live run); T4.3 needs the owner's archive.org keys `IA_ACCESS_KEY` and `IA_SECRET_KEY`; T4.4 sends corrections to `cs1-*` rows to `data/overrides/`.
- **Phase 5:** the cards are refined and in PLAN.md, with their build order: T5.3's size check first, right after Phase 4; T5.1 and T5.4 after T4.4; T5.2's report after T4.2 and T4.4; T5.5 after T5.3; T5.6 after T4.2 and T4.3. T5.1b waits for the site's name, T5.2b for T5.2's gate and the owner's answers.
- Work as in Phase 2: tests first, one commit per card, and the full suite passing at every commit.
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
OO_FAKE_SOURCES=1 npm run intake -- --since 1h --dry-run   # intake on recorded sources: no network, no key
npm run review -- --data-dir <copy of data/>   # the review desk on a copy: never try it on the real queue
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
13. `extractIncident` returns `{ extraction, flags, usage, attempts, model, hadText }`, not the card's bare `Extraction`: the agent rule needs a flag and the run needs the tokens.
14. A country code the model gives that isn't in `countries.json` is left out of the extraction with the flag `country_unlisted` (validation needs known countries); unlisted targets and agents likewise, an animal becoming `unidentified`.
15. Fetched text that shares none of the headline's distinctive words is read as no text (`text_not_story`); a page nested deeper than 800 elements, or one the parser throws on, too.
16. Requests use server-side fallback; a story the model and its fallback decline is rejected as `model:declined`, so no later run pays for it again.
17. The CLI fails a run only when every source failed, a source failed on each of its last 8 runs, reading stopped, or nothing could be read (T3.1: any failed source). GDELT refuses runners part of the time.
18. The schedule runs `--catch-up` (each GDELT query from the end of its last complete window, at most three days back) and `--max-minutes 30`.
19. `monthlyTokenBudget` is 20 million tokens (about $18 a month) and `maxArticlesPerRun` 50.
20. The intake workflow has two jobs: the one that runs npm and reads the web has a read-only token and hands a patch to a job that runs no npm code, checks it and pushes.
21. The desk's approve takes `{ incident, seconds, version }` and its rejects `{ reason, seconds, version }` or, in bulk, `{ items: [{ qid, version, seconds }], reason }` (T4.1's card: a bare IncidentInput and `{ qids, reason }`), for the review log and the version check.
22. The desk answers only requests with a local Host and no other site's Origin, takes writes as JSON only, and sends a CSP.
23. `changed` is `diffIncident(draftIncident(item), approved)`: every top-level field of the approved incident that differs from the draft the desk filled in, the headline, sources and notes included (counts: a number, null and absent all differ; targets as a set; geo only when the pin moved more than 10 km or the place became coarser than a city). T5.2 decides which of them matter.
24. A held key acts once (only J, K and the arrows repeat), and A waits until a card has been on screen for 400 ms.

## Decided with the owner

- The map starts on the reader's first move, touch, scroll or keypress, or after 8 seconds (`MAP_START_FALLBACK_MS` in `src/map/app.ts`); a `?focus=<id>` link starts it at once. Until then the map box says "Loading the map…", and the count, filters, list and CSV download work without it. When the map started at load, the map page scored 71 to 73 for performance against the target of 80: MapLibre's WebGL start-up blocked the page for 1.7 to 2.9 s in Lighthouse's software rendering. The 100 now measures the page before the map starts. The start-up cost moved to the first interaction, and it hasn't been measured on real hardware.
- Work goes on a branch and reaches `main` through a pull request, which the owner merges.
- The 2015 cyber records keep customers and duration as `null` (CISA gives about 225,000 customers across three companies, with no figure for each). The owner chose not to chase per-company figures.

## Known issues

- On Windows a deep checkout needs `git config core.longpaths true` (README).
- `docs/DESIGN.md`'s data model doesn't list `holiday` or headline-only sources yet (carried over from Phase 1).
- T4.4's desk corrections will edit incident files, but archive rows are regenerated by `npm run migrate:cs1`. For a `cs1-*` incident the desk should write a line to `data/overrides/corrections.csv` instead, or the next migration undoes the edit.
- `data/reference/countries.json` has 62 countries; PR, GU, VI, AS and MP are countries of their own, as T4.2's region rule and T5.4 expect. A story from anywhere else is queued without a country, flagged `country_unlisted:<code>`, until someone adds the country there. The prompt (extract-v1) still names only PR and GU as countries, so a US answer with region VI can still arrive: the edit form fixes it (T4.1b's extract-v2 names all five).
- `npm run migrate:cs1` rewrites one line of `docs/migration-report.md` whenever GeoNames publishes a new dump (its sha256). Revert that line unless the dump is meant to change.
- The desk's page has no browser tests yet; it was tried by hand in the browser pane on copies of the data. T4.2 adds Playwright tests.
- On live news the extractor queues stories where the outage is only background (precision 0.64 on the first run): expect the desk to reject about a third of the queue until the prompt is tuned.
- A town-level and a region-level story of one storm become two queue items (Los Angeles and California on the live run): the reviewer merges them (T4.2).
- A run killed outright (cancelled, or the runner lost) writes no run line, so its tokens escape the budget; the 30-minute limit and bounded requests make that rare.
- Lines deleted from `data/runs` or `data/rejected` while an intake run is in flight come back with its push (merge=union): switch the workflow off first (`docs/runbook.md`).

## Phase 3 notes

- T3.1 adds "News search: GDELT Project" to the footer credit (`src/layouts/Base.astro`); the smoke test checks the credit word for word, so update `CREDIT` in `tests/e2e/smoke.spec.ts` with it.
- T3.6 adds `lastIntakeRun` to index.json and the "Last intake run" footer line; it appears once `main` has `data/runs/` and the daily deploy has run.
- New causes appear on the map, the filters and the scoreboard with no site changes: the cause chips and tables read the data.
