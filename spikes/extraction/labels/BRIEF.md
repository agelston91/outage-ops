# Brief for a gold-set labeller (T3.3)

You label news articles for the gold set that decides which model and prompt Outage Ops uses to read outage stories. Another labeller labels the same articles without seeing your work, and a third settles where you differ, so work alone and label only what each article itself says.

## Before you start

Read, in full:

1. `data/eval/LABELING.md`: what each column means and what counts as a power outage. It is the rulebook.
2. The "Data model" section of `docs/DESIGN.md`: the ten causes and their typical agents.
3. `data/reference/agents.json`: the only allowed agent keys. Each key belongs to one cause. Pick the closest key for the cause (a turkey or a hawk is `bird`, a squirrel-like rodent with no species is `rodent`, a downed pole hit by a car is `car` under `vehicle`, a fallen tree in a storm is `tree` under `weather`, an unnamed animal is `unidentified`), or leave the agent blank when the article names none. Never invent a key.

## Your batch

`spikes/extraction/labels/<batch>.json` lists the articles: `id`, `title`, `published` (the time GDELT first saw it, in UTC), `domain`, `language`, `url`, and `text`, the path of a file with the article's readable text, or `null` when it couldn't be fetched.

For each article, read its whole text file. With no text, label from the headline alone and write "headline only" in `notes`. Don't open the article's link or search the web: the labels record what this text says, and the models will be scored on the same text.

## Columns

Write `spikes/extraction/labels/<your name>.json`: a JSON array with one object per article, in the batch's order:

```json
{ "id": "…", "is_power_outage": true, "cause": "animal", "agent": "squirrel", "date": "2026-11-30",
  "city": "Topeka", "region": "KS", "country": "US", "customers": "3000", "duration_min": "-", "notes": "…" }
```

- Every value is a string except `is_power_outage` (true or false).
- `""` means the field doesn't apply or the article doesn't say (a non-outage's cause, an agent the article doesn't name, a place it doesn't give). `"-"` means looked for and not reported, for `customers` and `duration_min` only.
- For a non-outage, set `is_power_outage` to false, leave every other field `""` except `notes`, and say briefly why it isn't one.
- `date`: the local date the outage began. `published` is UTC: an evening story in North America is often stamped the next day in UTC, so work out the local date first, then resolve "Tuesday night" against it. Without a day in the text, use the local publication date.
- `region`: the state, province or territory code for the US, Canada, Australia and Britain (`KS`, `ON`, `NSW`); elsewhere the region's name as the article writes it, or `""`. `country`: the ISO 3166 two-letter code.
- `customers`: whole digits only ("more than 4,000" is `4000`, "nearly 27,000" is `27000`); vague wording is `-`. When an article gives several counts, use the peak number out at once (not a running total of restorations).
- `notes`: in your own words, never quoting the article: what was hard, which wording you resolved and how, what you were unsure of. Keep each note to a sentence or two.

## When you're done

Run `node spikes/extraction/labels.ts check spikes/extraction/labels/<your name>.json` and fix every problem it prints. Reply with the number of rows, how many are outages, and the three hardest calls you made. Don't read other files in `spikes/extraction/labels/` and don't edit anything else.
