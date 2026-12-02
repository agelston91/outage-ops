# Labelling the gold set

How each row of `gold.csv` is filled in, for the agents that draft the labels and for the person who checks them. `gold.csv` is the evaluation set for the extractor (T3.4); T3.3 built it (`spikes/extraction/REPORT.md`). The meanings follow `docs/DESIGN.md` ("Data model") and T3.4's prompt rules in `docs/PLAN.md`. Read the whole article, not just the headline. Where the article can't be read, label from the headline and say so in `notes`.

| Column | What goes in it |
| --- | --- |
| `id`, `url`, `title`, `published`, `language` | The article as collected: the first 12 hex digits of the SHA-1 of its canonical link, its link, headline, publication time and language. The extractor reads the headline, the publication time and the article's text. |
| `is_power_outage` | `true` when the article reports electricity lost by customers, homes or businesses, that has happened or is happening. `false` for everything else (below). |
| `cause` | One of `animal`, `weather`, `equipment`, `vehicle`, `planned`, `demand`, `vandalism`, `cyber`, `other`, `unknown`. `unknown` when the article doesn't say what caused it. Blank when `is_power_outage` is `false`. |
| `agent` | A key of `data/reference/agents.json` that belongs to the cause (`squirrel`, `wind`, `transformer`, `car`…), or blank when the article doesn't name one. Pick the closest key; never invent one. |
| `date` | The local date the outage began (YYYY-MM-DD). "Tuesday night" is resolved against the article's date; with no day in the text, the article's own date. |
| `city`, `region`, `country` | The main place that lost power, as the article names it. `region` is the state or province code (`KS`, `ON`), `country` the ISO code (`US`, `CA`). A utility or county without a town: the town the article centres on if there is one, else leave `city` blank and fill what's known. When a story lists several outages, the main place is the largest one it centres on. Outside the US, Canada, Australia and Britain (`ENG`, `SCT`, `WLS`, `NIR`), `region` is the region's name in Latin letters, or blank. |
| `customers` | The peak number of customers (or homes, or meters) without power, as stated: "more than 4,000" is `4000`, "nearly 27,000" is `27000`. Vague wording ("thousands", "many") is `-`. A count of people rather than customers is used only when it's the only number given. A running total of customers restored over a whole storm is not a peak. When the article gives counts for several areas, use the count for the main place. |
| `duration_min` | How long it lasted, in minutes, when the article gives a length ("about two hours" is `120`) or a start and an end. Only a start, or "restored by 10 a.m." with no clear start, is `-`. A length in seconds is kept as a fraction of a minute (10 seconds is `0.17`). |
| `notes` | Anything a checker should know: the vague wording you resolved, what was hard, "headline only". Our own words, no quotes. |

`-` means "looked for, not reported". A blank cell means the field doesn't apply (a non-outage's cause, an agent the article doesn't name).

## Not a power outage (`false`)

- Warnings, forecasts and preparations ("crews ready for the storm"), and outages announced for a future date.
- Figurative power outages (sports slumps), TV, media or booking blackouts, blackout curtains.
- Internet, phone, app or website outages that no power loss caused.
- Stories that mention an old outage only in passing, or are about something else (a lawsuit over last year's blackout, a utility's rate case).

Planned work and safety shutoffs that have started count (`planned`), as do rolling blackouts (`demand`).

## Agreement

Two labellers label each article on their own. Where they differ, a third reads the article again and decides, and the row's `notes` say what was decided and why.
