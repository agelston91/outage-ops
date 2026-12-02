# Backfill: animal-caused outages, 18 November 2020 to 1 December 2026

The CyberSquirrel1 archive ends on 17 November 2020, so the map showed nothing after it. This backfill looked for the most significant animal-caused power outage of every ISO week from 18 November 2020 to 1 December 2026 (316 weeks) and wrote each pick as a review-queue item in `data/queue/` (291 items: 224 weekly picks and 67 runners-up). Nothing is published: the review desk (Phase 4) will approve, merge or reject the items one by one.

## Summary

- **291 queue items: 224 weekly picks, in 224 of the 316 weeks, and 67 runners-up.** The weekly picks alone came to 36, 34, 36, 40, 39 and 36 a year for 2021 to 2026, below the 48 to 53 aimed for. So each of those years was brought up to exactly 48 with its strongest runners-up: outages that lost their own week to a bigger one, read and checked like the picks (step 7 below). 2020 runs only from 18 November and keeps its 3 picks. 2026 runs to 1 December.
- **The empty weeks are search gaps, not quiet weeks.** Animal outages happen every week, but web search can't be asked for a week's stories. Weeks without a pick are those where nothing could be found and read.
- **132 items carry flags**, including the 67 `runner_up` items, for the reviewer (listed below). Every pick was read in at least one story, and its fields come from what that story says.

## Method

All helper code is in `spikes/backfill/` and runs on Node with no new dependencies.

1. **Pilots.** One agent per month searched month by month (`AGENT_BRIEF.md`). July 2024 filled 4 of 4 weeks; March 2021 only 1 of 4 after 87 searches. Web search mostly ignores dates, so most hits were from other years.
2. **Candidate pool.** Twelve agents searched by theme across the whole period instead, by region and utility (US Southeast, Northeast, Midwest, South and Mountain, West; Canada; UK and Europe; Australia and New Zealand; Asia; Africa, the Middle East and the Americas), by animal, and through aggregators. Every dated animal-caused outage they saw went into `work/pool/<theme>.json` (`POOL_BRIEF.md`, `check-pool.mjs`): 461 entries.
3. **Google News headlines.** Google News' RSS search honours date ranges, so `gnews.mjs` harvested dated headlines per month for 2020-11 to 2021-04 and 2024-07. Google answered 429 after about 80 requests at one every 5 seconds. A slower retry (30 s) failed with a network error, and so did a last one (45 s), so the harvest stopped there. No block was got round.
4. **Week lists.** `dossier.mjs` merged pool entries, Google News headlines and the pilots' candidates (shared links, the same town within 2 days, or near-identical headlines within 3 days count as one outage), sorted them into ISO weeks and ranked them by stated count. Result: 427 outages, with at least one lead in 219 of the 316 weeks.
5. **Verification.** One agent per quarter (`VERIFY_BRIEF.md`) worked down each week's list, read the leading stories with `fetch-article.mjs`, picked the week's most significant qualifying outage and searched empty weeks itself (up to about 8 searches each). Each pick's fields come from the stories read: the local start date, the peak count as stated, a duration only when start and end are both stated, an agent from `agents.json`, facility ids from `targets.json`, the place as written, and 1 to 3 evidence quotes under 15 words. `check-picks.mjs` checked every month's file.
6. **Review pass.** Picks that broke the rules were fixed before the build:
   - **Emptied:** two weeks, a rodent suspected only by a fire department (Santa Rosa, 2021-W06) and a snake in one traffic-signal box (2023-W18).
   - **Replaced:**
     - Puerto Rico's April 2025 island-wide blackout, which a tree started (rodents only disabled a protection cable), by the Innisfil osprey outage;
     - an Incheon crow outage known only from a paragraph in a story about another outage, by the Suffolk squirrel outage.
   - **Corrected:** a snippet-only count was cleared, two guessed publication dates were removed, and a roundup story listed under two outages was kept under one.
7. **Runners-up.** `list-runners-up.mjs` lists every runner-up and leftover candidate not used in a pick, biggest stated count first, into `work/runners-up.json`. Three agents (`EXTRAS_BRIEF.md`), two years each, worked down each year's list and read each story. They kept an outage only if it qualified, was readable and wasn't the same outage as its week's pick, and stopped at the number the year needed. Their files in `work/extras/` are checked by `check-extras.mjs` with the same field rules as the picks (`pick-rules.mjs`) and merged into `work/extras.json`. Rejected on the way: car-crash or 2014 stories, a utility's year-end blog with no news story, counts only in a headline, and pages that were blocked, paywalled or gone. A Wheeling story that gave only "Tuesday" was dropped for Longford, and Greenwood's count is the 3,200 in the story read, not the 7,500 in an unread headline. A runner-up keeps its own date, so it shares its ISO week with that week's pick and is flagged `runner_up`.
8. **Queue files.** `build-queue.mjs` turns the picks into `QueueItemSchema` items:
   - canonical links as PLAN T3.1 defines them, and qid `q-` plus 10 hex of sha1(first canonical);
   - `via: "lead"`, and `created` 2026-12-02T12:00Z for every item;
   - offline geocoding with the repo's gazetteer and overrides;
   - published animal incidents within 50 km and 2 days as `possible_duplicates` (none: the archive ends before the period);
   - flags, and the repo's file format.

   `validate-queue.mjs` re-checks every file against `QueueItemSchema` and the reference lists: the agent is an animal key, the targets are known, the country is in `countries.json` and GeoNames, the qid and canonical links recompute, the evidence is under 15 words, the date is in the period, there's one item per ISO week apart from runners-up, no article sits in two items, and the format matches.

## Reference data changed

`data/reference/countries.json` gains Malaysia (MY), Saint Lucia (LC), Saudi Arabia (SA) and Saint Vincent and the Grenadines (VC), which picks needed; the review desk's schema check would reject them otherwise. No agents or targets were added: animals not in `agents.json` (otter, ringtail and others) are `unidentified` with an `agent_unlisted:<animal>` flag, as PLAN T3.4 says.

## Limits

- **Search coverage.** WebSearch allows 200 searches per turn across all agents. The first pool round ran out within minutes, and the account's 5-hour usage limit stopped every agent once. After that, at most three agents ran at a time, the verifiers ran on a smaller model at medium effort, and the pool was frozen at 461 entries. More searching would fill more weeks.
- **Unreadable stories.** When the only story about an outage couldn't be read (403, 429, a paywall, a bot check or a dead link), the outage wasn't picked. The bigger ones are listed below.
- **Counts.** Customers are the peak figure as stated. Where stories count people, homes or residents instead, the item is flagged.
