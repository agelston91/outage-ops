# Brief: check runners-up to bring a year up to 48 items

Outage Ops is an open map of power outages and their causes. A backfill picked the most significant animal-caused outage of each ISO week from 18 November 2020 to 1 December 2026, but no year reached the 48 items aimed for. The rule for that case: **add the strongest runners-up** (outages that lost their own week to a bigger one) until the year has 48. Earlier agents listed runners-up without reading them. You check them for the years your prompt names and write the ones that hold up.

Read `spikes/backfill/VERIFY_BRIEF.md` first: its **Hard rules**, **What qualifies** and **Fields of a pick** apply to you unchanged. Paths are relative to the repo root (your prompt gives its absolute path). Run node from the repo root.

## Your input

`spikes/backfill/work/runners-up.json`: every unused runner-up, sorted by year and then by stated customers, biggest first. Each has `date`, `place`, `animal`, `customers` (as an earlier agent noted it, unchecked), `url`, `title`, `week`. Your prompt says how many each of your years needs.

## What to do, per year

1. Go down that year's list from the top (biggest first). For each, read the story with `node spikes/backfill/fetch-article.mjs <url>`.
2. Keep it only if it qualifies under VERIFY_BRIEF (an electric outage the utility, officials or the story blame on an animal; "possibly" only if the utility said it). Reject: a car crash, a tree or weather as the cause, a utility's year-end roundup or blog without the outage's own story, an outage you can't read about anywhere.
3. **Not the same outage as the week's pick.** Open `spikes/backfill/work/picks/<YYYY-MM>.json` for the runner-up's week and compare: same place within a day or two is the same outage → reject it (note "same as pick").
4. If the story can't be read (BLOCKED, BOT_CHECK, PAYWALL, NO_TEXT, HTTP_ERROR), you may look for another outlet's story about the same outage with WebSearch (at most the number of searches your prompt allows, in total). Don't get round a block. If none can be read, skip it.
5. Recheck every field from the story: the stated count is often different from the list's. Re-sort mentally: you want the strongest qualifying ones, so read a few beyond the number needed if counts look unreliable, then keep the biggest.
6. Stop a year once it has the number your prompt asks for, or the list runs out.

## Output: `spikes/backfill/work/extras/<YYYY>.json`, one per year

```json
{
  "year": "2022",
  "needed": 14,
  "extras": [
    {
      "unit": "2022-09",
      "reason": "runner-up in 2022-W36 (pick: 9,800 bird, Lafayette); 2022 has 34 weekly picks",
      "pick": { "...": "every field of a pick, as in VERIFY_BRIEF, except runners_up (leave it out)" }
    }
  ],
  "rejected": [{ "url": "…", "why": "same as pick" }]
}
```

`unit` is the month (YYYY-MM) of the outage's own date. `pick.rank_note` says in one line why it's among the year's strongest runners-up. The lead article must be one you read (`read: true`). Evidence: 1–3 exact quotes, each under 15 words.

Then run `node spikes/backfill/check-extras.mjs <YYYY> [<YYYY>…]` and fix every ERROR until each prints OK.

## Final reply

Under 120 words: per year, extras found out of needed, how many rejected and why (in short), unreadable sites, anything a reviewer should know.
