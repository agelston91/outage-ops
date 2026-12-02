# AGENTS.md

Guide for AI coding agents (and people) working in this repo. Read it before changing anything.

## What this is

An open, public map of power outages and what caused them: squirrels, birds, storms, cars, cyberattacks and the rest. It starts from the 2,578-row CyberSquirrel1 (CS1) archive and will add new outages found in the news, each approved by a person. Design: `docs/DESIGN.md`. Work plan, one card per task: `docs/PLAN.md`.

## How to work

- Take one card from `docs/PLAN.md` at a time. Its **Files**, **Interfaces**, **Tests** and **Done when** are the contract. If a card is wrong, make the smallest change that satisfies `docs/DESIGN.md` and say what you changed in the commit message.
- Test first: write the card's test, watch it fail, then make it pass. Tests use `node:test` and `node:assert/strict`.
- `npm run check` (typecheck + all tests) and `npm run validate` must pass before every commit. One card = one commit named after the card, e.g. `T1.2: GeoNames geocoder`.

## Commands

| Command | Does |
| --- | --- |
| `npm install` | Installs the dependencies (zod, date-holidays, Astro, MapLibre GL JS, Playwright, TypeScript and Node types) and links the workspaces. For the browser tests, also `npx playwright install chromium` once |
| `npm run check` | `tsc` typecheck (the pipeline, then the site with its own `packages/site/tsconfig.json`), then every `packages/*/test/**/*.test.ts` |
| `npm run validate` | Checks every incident file and queue item against the schema and reference data |
| `npm run geo:download` | Downloads the GeoNames gazetteer into `data/reference/geonames/` (git-ignored). `-- --from <dir>` copies already-downloaded files instead |
| `npm run migrate:cs1` | Rebuilds `data/incidents/` and `docs/migration-report.md` from the archive. Byte-identical on every run |
| `npm run build:data` | Builds the site's data files (index, year GeoJSON, stats, CSV and GeoJSON downloads) from the published incidents into `packages/site/public/data/` (git-ignored). `-- --data-dir <dir>` reads another data folder |
| `npm run docs:schema` | Rewrites the Data page's data dictionary (`packages/site/src/content/generated/data-dictionary.md`) from the `.describe()` texts in `packages/schema/src/incident.ts`. Run it after changing a field; a test fails while it is stale |
| `npm run build` | `build:data`, then the static site into `packages/site/dist/`. `SITE_URL=https://user.github.io/repo/` sets the site's base path |
| `npm run dev` / `npm run preview` | `build:data`, then the Astro dev server / serves `packages/site/dist/` |
| `npm run test:e2e` | Playwright browser tests. By default they build a test site from `packages/site/tests/fixtures/data` into `packages/site/.e2e/` (under `/oo-test/`, with test hooks). `OO_E2E=archive` tests `dist/` instead (run `npm run build` first); `OO_E2E=deployed OO_E2E_BASE_URL=<url>` runs the `@smoke` tests against a live site |
| `npm run eval:extract` | Reads the 72 articles of `data/eval/gold.csv` with the extractor and prints its scores against the labels, with T3.4's gates (outage precision 0.95, cause 0.85, city plus country 0.90); exits 1 when one is missed. Texts come from `data/cache/article-text/`, and a missing one is fetched there. Answers go to `data/cache/eval-extract/`; `-- --rescore <file>` scores a saved run again for free, `--failures` lists every wrong answer. Needs `ANTHROPIC_API_KEY` (`docs/runbook.md`); a run costs about $0.40 |
| `npm run intake -- --since 6h` | News intake over a window (`6h`, `90m`, `2d` or an ISO time; `--until` ends it). Sources and queries are in `config/intake.json`. A run skips links already seen, applies the pre-filter (`data/reference/intake-rules.json`), groups copies of one story, reads each story once with the model (at most `maxArticlesPerRun`), places it, clusters the stories of one outage and writes or updates `data/queue/<qid>.json`. Non-outages go to `data/rejected/<YYYY-MM>.jsonl`, and the run's line, with its tokens, to `data/runs/<YYYY-MM>.jsonl`, even when a source fails. It prints the drops and copy groups (`--list` also every kept story). Needs `ANTHROPIC_API_KEY` and GeoNames. `--dry-run` writes nothing (but still asks the model); `--sources-only` only counts each source's articles and how many are new. `--catch-up` starts each GDELT query at the end of its last complete window, at most three days back, and `--max-minutes 30` stops starting stories after 30 minutes (the schedule uses both). Exits 1 when every source failed, a source has failed on each of its last 8 runs, reading stopped (a bad key) or no story could be read; one source failing among others is logged, not a failure. `OO_FAKE_SOURCES=1` runs it on recorded sources and a canned model in a temporary data folder, with no network and no key (CI does, with `--dry-run`) |

## News intake (packages/pipeline/src/intake)

- Every request goes through `makeHttp` (`http.ts`): it sends `User-Agent: OutageOps/0.1 (+<site URL>/about/)`, keeps GDELT to one request every 5 seconds, reads the whole body (capped) inside its timeout, and retries 429, 502–504 and dropped connections with a doubling wait. A Retry-After over two minutes is not waited out: the reply comes back to be reported. GDELT reports bad queries and its limit as plain text, which `fetchGdelt` turns into errors.
- An article is recognised by `canonicalUrl` (`canonical.ts`), which keeps every non-tracking query pair byte for byte. `loadSeen` collects every link already in incidents, the queue and the rejected logs (a queue item's or rejected line's own link as well as its stored canonical), so nothing is read twice. A story the model couldn't read, or left unread by `maxArticlesPerRun`, is neither queued nor rejected, so a later run that meets it reads it.
- Feeds are read without an XML library (`sources/rss.ts`), with linear scans only: a hostile feed can't make the reader backtrack. Everything taken from a feed or GDELT is text, with control characters removed, escaped wherever it reaches HTML.
- `config/intake.json` lists the owner's 20 Google Alerts feeds (set up on 2 December 2026; the owner chose to keep their links in the public config). Each is As-it-happens, News sources, delivered as RSS, and searches headlines (`intitle:`): one alert per animal or group of animals (with German, Spanish and French ones), cyberattacks, US vehicle, equipment, attack and theft, balloon, weather and big-outage alerts, two for Canada, and the owner's own loose `squirrel power outage` alert. A feed keeps only its latest items (about 20), so a busy one can drop items between runs: the run line counts each feed's articles.
- The pre-filter drops a story for good, so every rule in `intake-rules.json` starts with a guard: a headline that also has outage words (`words.electric`, `words.service`…) is kept for the model. A guard leaves out its own rule's trigger ("TV blackout" can't be guarded by "blackout"). `test/fixtures/prefilter-headlines.json` must stay right: no real outage dropped, and no archive title either.
- Copy grouping (`precluster.ts`) is strict, because a wrong join hides a follow-up: a headline joins a group only when it matches every member, has no conflicting number, and is within 48 hours of the group's first article.
- Reading articles (decided in T3.3, with the owner, 2 December 2026): `claude-sonnet-5-5` at effort `low`, with structured outputs (`output_config.format`, the JSON schema of `ExtractionSchema`; a forced tool and any `temperature` are 400s on this model). Model, effort and `maxArticlesPerRun` are in `config/intake.json`. The prompt is `src/intake/prompts/extract-v1.md`: `spikes/extraction/prompts/v3.md` with the place rules from `spikes/extraction/REPORT.md` ("For T3.4"). The input is the headline, outlet and publication time with the article's text cut to 12,000 characters, or the headline alone when the text can't be read or isn't the story (it shares none of the headline's distinctive words).
- `extractIncident` (`extract.ts`) drops empty strings before checking an answer, retries an invalid one once, maps agent and target aliases to their keys, fills a missing date from the local publication date (the place's GeoNames time zone), and flags what it changed or doubted: `agent_unlisted:<word>` (an animal not in `agents.json` becomes `unidentified`), `agent_dropped`, `target_unlisted`, `country_unlisted` (a code not in `countries.json` is left out), `headline_only`, `text_not_story`, `date_after_published`, `fallback_model:<id>`. `AnthropicLlm` (`llm.ts`) caches the system prompt and lets the API re-read a refused article on another model (server-side fallback); a bad key or a missing model is fatal for the run.
- On the gold set (`npm run eval:extract`, 2 December 2026): outage precision 0.97, recall 1.00, cause 1.00, city and country 0.84 (the card asks 0.90), about $0.50 per 100 articles with two thirds of the input read from the cache.
- The queue (`queue.ts`, `cluster.ts`): stories with the same cause, the same GeoNames town (or the same city and country as written, when unplaced) and dates within a day are one outage, with every article, the earliest date and the peak customers and duration. A new story of an open item's outage, or one sharing a link with it, joins that item instead of opening another; its qid stays `q-` plus 10 hex of the SHA-1 of its first canonical link. `possible_duplicates` are published incidents with the same cause within 50 km and 2 days (`published-index.ts`). Geocoding adds `geocode_ambiguous` (several towns of that name), `geocode_low` (only a region or capital) or `geocode_none`; a reading under 0.6 confidence adds `low_confidence`. `npm run validate` checks queue files too.
- The schedule (T3.6): `.github/workflows/intake.yml` runs `npm run intake -- --since 7h --catch-up --max-minutes 30` every six hours on `main` and commits `data/queue`, `data/rejected` and `data/runs` there as `outage-ops-bot` (`docs/runbook.md`, "News intake"). Its `intake` job runs with a read-only token and hands its files, as a patch, to a `commit` job that runs no npm code and accepts only plain files under those three folders (no renames or deletions), on a base commit already on `main`; the run and rejected logs merge with `merge=union` (`.gitattributes`). `monthlyTokenBudget` in `config/intake.json` caps a month's tokens, counted from `data/runs/` (refused requests and every fallback attempt included); once spent, a run reads nothing more and says why (`skipped`). The run line is logged even when a run fails on an unexpected error, and a queue file that doesn't parse fails a run before any model call. A story the model declines is rejected as `model:declined`. Links are cleaned of control characters (`cleanLink`) before anything prints them. `npm run build:data` puts the latest run's time in `index.json` (`lastIntakeRun`), and the footer shows it.
- The evaluation set is `data/eval/gold.csv`, labelled by `data/eval/LABELING.md`. Article texts and the model's answers (which hold evidence quotes) stay in `data/cache/`, git-ignored.

## The site (packages/site)

- Astro 7, static output. Pages read the files from `npm run build:data` at build time (`src/lib/data.ts`); folders come from `site.config.mjs`, so a test build can point at its own.
- Every link goes through `href()` in `src/lib/url.ts`: on a GitHub Pages project site the whole site lives under `/<repo>/`.
- `.astro` files aren't type-checked: `@astrojs/check` needs TypeScript 5 or 6 and this repo uses 7. Keep logic in `src/**/*.ts` (checked and unit-tested) and the templates thin; the browser tests cover them.
- Browser tests are tagged: `@fixture` needs the test data, `@archive` the real archive, `@smoke` is safe against the live site.

## TypeScript runs directly on Node

Node strips types itself, so there is no build step for the pipeline. That means:

- relative imports end in `.ts` (`import { geocode } from './geocode.ts'`);
- type-only imports use `import type`;
- no `enum`, `namespace` or constructor parameter properties (the compiler's `erasableSyntaxOnly` rejects them).

## Data rules

- `data/raw/cs1/` is the archive as released, checked by `SHA256SUMS`. Never edit it.
- `data/incidents/**/cs1-*.json` are generated by `npm run migrate:cs1`. Fix a CS1 incident by changing the import code, `data/overrides/geocode.csv` (where it is) or `data/overrides/corrections.csv` (its date, counts, facilities or animal, from its source), then re-run the migration; don't hand-edit those files.
- Incident JSON: sorted keys, 2-space indent, trailing newline. A field that is absent means "not checked"; `null` means "looked for, not reported". Keep the two apart.
- Each agent belongs to exactly one cause (`data/reference/agents.json`); a squirrel is never weather.
- Coordinates come from the GeoNames gazetteer, used offline, or from a reviewed override. Never call Nominatim's public API. Never write a 0,0 coordinate.

## Licences and things never to publish

- Code is MIT (`LICENSE`). Data is CC BY-NC-SA 4.0 and must credit Space Rogue and CyberSquirrel1 (`DATA_LICENSE.md`). GeoNames is CC BY 4.0 and is credited wherever coordinates are shown.
- `data/raw/cs1/original-map.json` (saved from the live CS1 map) and the CS1 site's code are all rights reserved. Use them only to cross-check our geocoding. They are git-ignored; never commit, publish or copy values from them.
- Never republish article text or photos; store headlines, links and short notes only.
- Never commit secrets (`.env`, API keys). Nothing in this repo needs one yet.
