# T3.3 spike: can the model read outage stories well enough?

Throwaway spike for `docs/PLAN.md` T3.3, run on 2 December 2026. It ships a decision, not code: which model and prompt T3.4 builds on, and what accuracy to expect. The owner reviews this report and the gold labels before T3.4 starts.

## The choice (the owner chose it on 2 December 2026: "v3 with Sonnet")

| | |
| --- | --- |
| Model | `claude-sonnet-5-5`, effort `low`, structured outputs (`output_config.format`, the JSON schema of `ExtractionSchema`), no `temperature` |
| Prompt | `prompts/v3.md` as the base of T3.4's `extract-v1.md`, with the place rules listed under "For T3.4" |
| Input | headline, outlet and publication time, plus the article's readable text cut to 12,000 characters; the headline alone when the text can't be fetched |
| Expected accuracy (72-article gold set) | outage precision 0.97, recall 0.97; cause 1.00, agent 0.94, date 0.90, city + country 0.84, customers 0.87, duration 0.94 |
| Cost | about $1.05 per 100 articles (about 4,500 input and 150 output tokens each), before prompt caching |

- **The gate passes.** Precision of `is_power_outage` is 0.97 against the card's 0.90; T3.4's own targets are precision 0.95 (met), cause 0.85 (met) and city + country 0.90 (not yet: 0.84). Most of the place misses are unstated rules (non-Latin scripts, Puerto Rico's code, region codes outside North America) that the T3.4 prompt can state; T3.4's eval will show whether that reaches 0.90.
- **The cheaper alternative** is `claude-haiku-5-5` with `prompts/v4.md`: the same precision and recall (0.97 and 0.97) for $0.06 per 100 articles, 17 times less, but weaker dates (0.81) and places (city + country 0.77), so more fixing at the desk. At GDELT's current volume (tens of articles a day) Sonnet costs a few dollars a month and Haiku cents; `monthlyTokenBudget` (T3.6) caps either.
- **Headlines alone aren't enough.** Every headline-only set-up misses an eighth to a quarter of real outages and gets dates and places badly wrong (date 0.27 to 0.39).

## The gold set

`data/eval/gold.csv`: 72 articles, one row each, labelled as `data/eval/LABELING.md` says.

- **Where they come from.** 60 are GDELT articles that passed the pre-filter and copy grouping: ten days to 2 December, from the intake's US and Canada queries plus US Spanish and Canadian French ones. 12 are animal-caused outages from the 2026 backfill (`data/queue/`), because GDELT's 60 held none.
- **What's in it.** 32 power outages and 40 not. 14 aren't in English (Spanish 6, German 2, French 2, and one each in Greek, Telugu, Chinese and Indonesian). Causes: weather 13, animal 12, unknown 4, vehicle, equipment and other 1 each; 13 different agents. Places in ten countries. 21 outages give a number, many qualified ("more than 16,000", "nearly a million", "over 150,000"), and 11 give none. 6 rows are labelled from the headline because the page couldn't be read.
- **How it was labelled.** Two labellers (one on Claude Opus, one on Sonnet) labelled every article alone, from the cached text, following `LABELING.md` and `labels/BRIEF.md`. They agreed on every field of 62 of the 72. Three independent adjudicators settled each of the other 10, field by field by majority (8 unanimous, Cape Breton and the Puerto Rico count 2 to 1). Two independent auditors then checked every agreed row for shared mistakes; they found one (a 3 min 40 s outage the labellers rounded to 4), which three adjudicators corrected to 3.67. Every decision's reasons are in the row's notes and in `labels/decided.json`.
- **Rule calls worth the owner's eye** (all in `decided.json`):
  - a real outage that isn't the story's news is not an outage report: a bakery closing after a transformer blast, a festival review, a lifted state of emergency, a UN briefing on attacks on Ukraine's grid;
  - a running total of customers restored over a whole storm is not a peak (PSE&G's 127,495 is `-`);
  - a stated length in seconds is kept as minutes (10 seconds is 0.17), so `labels.ts check` now allows fractions;
  - when a story lists several outages, the main place is the largest the story centres on (Cape Breton: Bay Saint Lawrence, 115, not the province's 136).

## Set-ups

- **Prompts.** `v1`: the card's rules. `v2`: adds the agent list, the non-outage cases and worked examples. `v3`: rewritten from the rulebook after reading v1 and v2's errors; it says the outage must be news in the article, a city is a town, regions only for one state or province, peaks not restoration totals, fractional minutes, always a date, and lists each agent with its aliases. `v4`: v3 with one change, that a story with several pieces of news counts when one of them is the outage told with its own facts.
- **Models and input.** Claude Haiku 5.5 and Claude Sonnet 5.5, with the headline only or the headline and text; v4 with text only.
- **The call** (`run.ts`): `messages.create` with `output_config: { effort: "low", format: { type: "json_schema", schema } }`, the schema from `zodOutputFormat(ExtractionSchema)`, then `ExtractionSchema.safeParse`, with one retry on an invalid answer. Forced `tool_choice` returns a 400 on Sonnet 5.5 and any `temperature` a 400 on both, so neither is sent. 1,587 answers from 1,604 calls (the rest were retries); none refused.
- **Scoring** (`score.ts`): `is_power_outage` on every article; the other fields on the articles that both the gold set and the answer call an outage. Answers are scored as T3.4 will store them: an empty string where a field should be absent is dropped (structured outputs can't send "at least one character"), which recovered all 8 answers that were still invalid after the retry.

## Scores on the gold set (72 articles: 32 outages, 40 not)

| Set-up | valid 1st try | outage precision | outage recall | cause | agent | date | city | region | country | city + country | customers | duration | tokens in / out | $ per 100 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v1 Haiku text | 0.97 | 0.82 | 0.97 | 1.00 | 0.65 | 0.71 | 0.84 | 0.68 | 0.94 | 0.77 | 0.81 | 0.94 | 3060 / 215 | 0.04 |
| v1 Haiku title | 0.99 | 0.96 | 0.84 | 0.81 | 0.74 | 0.30 | 0.85 | 0.70 | 0.81 | 0.70 | 0.48 | 0.78 | 1718 / 214 | 0.03 |
| v1 Sonnet text | 1.00 | 0.82 | 1.00 | 1.00 | 0.59 | 0.88 | 0.81 | 0.78 | 0.97 | 0.78 | 0.84 | 0.94 | 3005 / 141 | 0.74 |
| v1 Sonnet title | 1.00 | 0.97 | 0.88 | 0.86 | 0.68 | 0.32 | 0.79 | 0.82 | 0.64 | 0.46 | 0.46 | 0.79 | 1694 / 109 | 0.45 |
| v2 Haiku text | 0.99 | 0.91 | 0.97 | 1.00 | 0.84 | 0.87 | 0.77 | 0.65 | 0.90 | 0.68 | 0.81 | 0.87 | 3764 / 329 | 0.05 |
| v2 Haiku title | 1.00 | 0.96 | 0.81 | 0.81 | 0.81 | 0.27 | 0.81 | 0.54 | 0.46 | 0.38 | 0.54 | 0.77 | 2405 / 295 | 0.04 |
| v2 Sonnet text | 1.00 | 0.86 | 1.00 | 1.00 | 0.69 | 0.84 | 0.66 | 0.72 | 0.94 | 0.63 | 0.88 | 0.91 | 3716 / 142 | 0.88 |
| v2 Sonnet title | 1.00 | 0.97 | 0.88 | 0.82 | 0.86 | 0.29 | 0.71 | 0.61 | 0.50 | 0.39 | 0.50 | 0.75 | 2405 / 112 | 0.59 |
| v3 Haiku text | 1.00 | 0.97 | 0.91 | 1.00 | 0.97 | 0.79 | 0.90 | 0.79 | 0.93 | 0.83 | 0.90 | 0.93 | 4441 / 278 | 0.06 |
| v3 Haiku title | 1.00 | 1.00 | 0.75 | 0.79 | 0.79 | 0.33 | 0.75 | 0.63 | 0.71 | 0.58 | 0.54 | 0.71 | 3130 / 307 | 0.05 |
| **v3 Sonnet text** | 0.99 | **0.97** | **0.97** | 1.00 | 0.94 | 0.90 | 0.87 | 0.84 | 0.97 | 0.84 | 0.87 | 0.94 | 4508 / 147 | 1.05 |
| v3 Sonnet title | 1.00 | 0.97 | 0.88 | 0.82 | 0.82 | 0.39 | 0.75 | 0.79 | 0.86 | 0.64 | 0.54 | 0.75 | 3130 / 120 | 0.75 |
| v4 Haiku text | 0.99 | 0.97 | 0.97 | 1.00 | 0.90 | 0.81 | 0.87 | 0.74 | 0.90 | 0.77 | 0.87 | 0.90 | 4589 / 308 | 0.06 |
| v4 Sonnet text | 1.00 | 0.94 | 1.00 | 1.00 | 0.91 | 0.88 | 0.84 | 0.81 | 0.97 | 0.81 | 0.88 | 0.94 | 4530 / 146 | 1.05 |

How to read it: with 32 outages, one article moves recall about 3 points and a field score 3 to 4; differences of one or two articles are noise. v3 and v4 were written after seeing v1 and v2's errors on 60 of these articles, so their scores here flatter them; the held-out checks below are the fairer test. Seconds per article were 1.5 to 2.5 for every set-up.

## Held-out checks

Neither set was used to write any prompt.

**24 animal-caused outages from the 2026 backfill** (the 36 of 2026 less the 12 in the gold set), scored against the fields the backfill's verifiers read from the same articles. Their conventions differ a little from `LABELING.md` (they put a town where the story names a county, and leave durations out more often), so read city and duration loosely.

| Set-up | recall | cause | agent | date | city | region | country | customers | duration |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v2 Haiku text | 1.00 | 1.00 | 0.96 | 0.88 | 0.96 | 0.88 | 1.00 | 0.96 | 0.88 |
| v2 Sonnet text | 1.00 | 1.00 | 1.00 | 0.96 | 0.88 | 0.88 | 1.00 | 0.96 | 0.79 |
| v3 Haiku text | 1.00 | 1.00 | 1.00 | 0.96 | 0.88 | 0.88 | 1.00 | 0.92 | 0.79 |
| v3 Sonnet text | 1.00 | 1.00 | 1.00 | 0.96 | 0.83 | 0.88 | 1.00 | 0.96 | 0.83 |
| v4 Haiku text | 1.00 | 1.00 | 0.96 | 1.00 | 0.79 | 0.88 | 1.00 | 0.88 | 0.83 |
| v4 Sonnet text | 1.00 | 1.00 | 1.00 | 1.00 | 0.79 | 0.92 | 1.00 | 0.96 | 0.83 |

Plain outage stories are easy for every set-up; v3 and v4's stricter outage test lost none of them. Their lower city scores are mostly real: told that a county isn't a city, they leave the town out when the headline names a region but the text names the town (Sumner in "East Pierce", Greenville in "Pitt County"). T3.4's prompt should keep the town when the text gives one.

**The 60 GDELT candidates nobody labelled** (nearly all unrelated stories that merely mention a search word). Articles each set-up called an outage:

| Set-up | called an outage | of which not outages |
| --- | --- | --- |
| v2 Haiku text | 1 | 0 |
| v2 Sonnet text | 3 | 2 (a Zelensky interview, the end of the hurricane season) |
| v3 Haiku text | 1 | 0 |
| v3 Sonnet text | 1 | 0 |
| v4 Haiku text | 2 | 1 (the Zelensky interview) |
| v4 Sonnet text | 1 | 0 |

The one article every set-up flagged is a real outage the labellers never saw: a stadium blackout that paused Monday Night Football (deadline.com).

## Ten failures

1. **A real outage that isn't the news** (v1 and v2 with text, most set-ups): a festival review mentioning a storm-night outage, a piece on the Macy's parade, a lifted state of emergency. All called outages; this was the whole gap between v2's 0.86 to 0.91 precision and v3's 0.97.
2. **Headline only, the same kind** (v3 Sonnet text): "Strawberry Blonde Bakery closes Kanata location after transformer explosion left business without power". CBC refuses our User-Agent, so the model saw only the headline and called it an outage; the gold set says the news is the closure.
3. **Two pieces of news** (v3 Haiku): "Thanksgiving travelers could face weather delays as over 150,000 remain without power" called not an outage, because the travel story survives without it. v4's wording fixed this for Haiku.
4. **A ten-second blip** (v3 Sonnet): a power blip that cut a water system's pumps, called not an outage.
5. **A running total as the peak** (most set-ups): PSE&G's "restored 127,495 customers" over the whole storm taken as the count.
6. **"Nearly a million"** read as 900,000 (v2 Haiku), where the rule is the stated number.
7. **Place names in another script** (v3 Sonnet): a Taiwanese story gave the town and city in Chinese characters, which the GeoNames lookup can't match; the same answer took the two-hour repair time as the outage's length (it was 12 minutes).
8. **Puerto Rico** placed as country US, region PR, where the reference data treats it as its own country, PR.
9. **Regions outside North America**: "Somerset" for a British story (the schema wants ENG), "KR" invented for an Indonesian province, and a single state guessed for multi-state storm stories.
10. **Storm or wind** (v1 and v2): for nor'easter coverage the models chose `wind` where the labellers chose `storm`; v3's definition (storm for a storm system, even when its winds did the damage) fixed most of them.

## For T3.4

The prompt (`extract-v1.md`), on top of v3:

- keep the town when the text names one, even if the headline names a county or region; leave city out only when no town is given;
- write place names in their usual Latin-alphabet form (romanized), so the gazetteer can match them;
- Puerto Rico, Guam and the US Virgin Islands are countries of their own (PR, GU, VI);
- region codes only for the US and Canadian states and provinces, Australian states and Britain's nations (ENG, SCT, WLS, NIR); elsewhere the region's name in Latin letters, or nothing.

The code:

- drop empty strings from optional fields before validating (above), instead of spending the retry;
- when an answer gives no date with `date_basis` "published", fill in the local publication date rather than leave the outage undated;
- check that fetched text is the story: when it shares none of the headline's distinctive words, treat it as no text (one page gave a list of unrelated video titles, another only its menus);
- record in T3.4 that structured outputs replace the card's forced tool (`tool_choice` is a 400 on Sonnet 5.5), and that no `temperature` is sent;
- the system prompt and schema are the same for every call and about two thirds of each request's input; prompt caching should cut Sonnet's cost by roughly half (check the model's minimum cacheable length);
- keep the card's agent rule (an agent not in `agents.json` becomes `unidentified` for animals, or is dropped, with a flag): with the keys listed (v2 to v4) it almost never fires, but v4 twice named a key under the wrong cause (`unidentified` for other, `unknown` for weather), and v1, which asks for a free word, named 37 agents that aren't keys (swan, raven, "Marder", nor'easter, breaker).

## GDELT, from this spike

- GDELT has answered 429 to the owner's machine since the morning of 2 December, and it throttles GitHub's runners too. The workflow on the throwaway branch `spike/extraction-collect` asked the US query one day at a time: 4 of 10 days answered (8, 28, 60 and 13 articles); the rest failed after five minutes of polite retries each, on 429s or connection timeouts. The Canadian and the US Spanish and Canadian French queries answered over the whole ten days: 27, 16 and 5 articles.
- Most of what GDELT returns isn't about outages: it matches the search words anywhere in an article, so a celebrity profile, product listings and election coverage come back alongside the storm stories. Of 92 US story groups, about 20 report an outage.
- Its recall of small local stories looks poor: none of the 120 candidates is an animal outage, and neither of the two known stories in the window (a turkey at the Box Canyon substation, 28 November; a squirrel at a Beaufort school, 20 November) appears, though the US query answered for the day the first one ran. The planned recall checks (`recall.ts`) were cut short twice by the slow runs and gave no numbers.
- So GDELT alone won't find most of the outages this map is for. The Google Alerts feeds in the design (owner's action: create alerts, add their RSS links to `config/intake.json`) are the obvious second source, and T3.6 must tolerate a GDELT that fails part of the time, which T3.1's per-window warnings already allow.
- T3.2's live check ran on the runner (`live/intake-24h.txt`): a day of US results (17 articles; the Canadian query got a 429) went through the pre-filter with nothing dropped, right on a quick read. A second sample an hour later got nothing at all: both queries failed (`live/intake-24h-b.txt`). The US collection, which runs the same pre-filter, turned up two "Blackout Wednesday" drinking-night headlines that got past the rule; it now also drops the phrase beside sober, DUI, crash, risk or police, and the guard still keeps any headline with power words.

## Cost and files

- The spike's model calls cost $7.19 (Sonnet $6.79, Haiku $0.39) over 1,604 calls, more than planned because of the two extra prompt versions and the held-out checks. The labelling, adjudication and audits ran as Claude Code agents, not API calls.
- `spikes/extraction/`: `collect.ts` (GDELT links on the runner; article text here), `recall.ts`, `run.ts`, `score.ts`, `labels.ts`, `prompts/v1.md` to `v4.md`, `labels/` (briefs, batches, both labellers' files, the decisions), `candidates.json` (links and headlines only), `holdout/` (the held-out lists), `live/` from the runner, and this report.
- `data/eval/`: `gold.csv` and its rulebook `LABELING.md`, moved there as the card says, for T3.4's `npm run eval:extract`.
- Article texts and the models' answers, which hold evidence quotes, stay in `data/cache/` (git-ignored), never in git. To re-score: `node spikes/extraction/score.ts --gold data/eval/gold.csv --results data/cache/extraction-results`.
