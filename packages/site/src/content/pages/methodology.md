Parts of this page are adapted from CyberSquirrel1's data handbook (`CS1_Docs`, in the [CyberSquirrel1 archive](https://archive.org/details/cybersquirrel1)) by Space Rogue and Jericho, under [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/).

## What counts as an outage

An outage here is a loss of electric power that a utility, a news outlet or a government agency reported, with a date and a place. Each one has a cause from a fixed list (animals; weather and falling trees; equipment failure and human error; vehicles and digging; planned work and safety shutoffs; demand and supply shortfalls; theft, vandalism and attacks; confirmed cyberattacks; other known causes; cause not reported) and, within it, what did it: a squirrel, the wind, a transformer, a car. Each of those belongs to exactly one cause, so a squirrel is never weather.

Not counted: television and sports "blackouts", a team's "power outage" on the field, app and website outages, and phone or internet outages with no power cut behind them.

## Where the outages come from

So far, two places:

- the CyberSquirrel1 archive: 2,578 outages caused by animals, from 1937 to 2020, most of them from 2013 to 2018, collected by Space Rogue, Jericho and Mathew Harper. 2017 is its most complete year; collection tailed off during 2018.
- confirmed cyberattacks that cut the power, from CyberSquirrel1's list of "human" outages, with each date and figure checked against official reports.

Next comes a search of the news every six hours (the GDELT Project and Google Alerts). A language model reads each candidate article and suggests the fields; nothing is published until a person has approved it.

Some outages of 2008 to 2017 were found by following the links in Eaton's Blackout Tracker, kept in the CyberSquirrel1 archive. None of the tracker's data is used on this map: a person checked each one against its article, or the article's copy in the Wayback Machine, and took every fact from the article.

## What a person checks

Before an outage goes on the map, a person checks:

- that the source describes a real loss of power;
- the date, which is the local date where the outage began;
- the place, against the map;
- the cause, and what did it;
- the customers affected and how long it lasted, as the source states them, or "not reported" when it doesn't say;
- that it isn't on the map already: several articles about one outage become one outage with every source, and the biggest customer count.

As CyberSquirrel1's handbook advised, vague wording is recorded as not reported rather than guessed.

## How outages are placed

Places come from the [GeoNames](https://www.geonames.org/) gazetteer, used offline, or from a correction a person reviewed. Nothing is placed at 0,0. Each point says how exact it is:

- **town**: at the town or city the source names;
- **region**: only the state or region is known, so the point is the region's largest town, drawn hollow on the map;
- **country**: only the country is known, so the point is its capital, drawn hollow.

Where an archive row's place was misspelt, ambiguous or filed under the wrong country, a person chose the place by hand. Those choices are listed in the project's `data/overrides/geocode.csv`.

## Archiving

Every source should have a copy in the Internet Archive's [Wayback Machine](https://web.archive.org/), so the outage can still be checked after the original page goes. Each source's code says where its copy stands: saved (Y), the site blocks archiving (B), excluded from the Wayback Machine (E) or not yet saved (N). The archive's sources start with CyberSquirrel1's codes, and ours replace them whenever a source is checked again: new stories' sources after they are approved, N weekly, and B and E monthly, except four of the archive's links, whose story comes after a #! in the address: the Wayback Machine would keep only the site's front page. A copy counts only when it is of the story itself: when a link now leads to the site's front page, or to another page without the story, its copy doesn't count. A saved copy is final.

## DOE's reports

Utilities in the United States must report major power disturbances to the U.S. Department of Energy on Form DOE-417, and DOE publishes a summary of them for each year. The map has them as an optional layer, "DOE reports (US)", off by default, with one badge per state, and they are listed on [their own pages](../official/). They are DOE's records, not ours: they never count in our totals. A person links a DOE report to one of our incidents only after checking that the news outage was DOE's event or part of it; nothing in the incident changes. DOE counts every customer affected during an event, and places it by state and county, so its figures and ours differ.

## Corrections

If something here is wrong, [tell us](../about/#contact). Corrections are made in the open: every change is a commit in the project's history. An outage that turns out not to be one is retracted, with the reason, rather than deleted, and listed on the [Data page](../data/).

<h2 id="archive">Changes to the CyberSquirrel1 archive</h2>

The archive is kept exactly as released, checked by its checksums. To map it, its rows were changed like this:

- 59 spellings of animals became 41 animals, and every row got the cause "animals". "Unknown" and "Animal" mean an animal nobody identified, not an unknown cause.
- 66 spellings of countries became ISO country codes. Scotland, England, Wales and Northern Ireland are the United Kingdom, with the nation as the region.
- Regions filed under the wrong country were moved (Canadian provinces under the United States, an "NB" that meant Nebraska, Guam and Puerto Rico).
- 8 rows that repeated another row (same link, date, animal and town) were merged into it; their pages send readers to the row they repeated.
- Every place got coordinates: 95% of the outages are placed at their town, and 337 places were set by hand.
- Customer counts and durations became numbers, keeping blank (not checked) and "-" (not reported) apart.
- Fires and deaths were read from the notes.
- Rows found wrong when checked against their sources were corrected, and each corrected outage's page says what changed. The list is `data/overrides/corrections.csv` in the repository.
- The Wayback Machine codes are checked again: the archive's B, E and N, and the sources it never checked, are tried with the Wayback Machine (all but four links written with #!, which can't be archived), and the results replace CyberSquirrel1's codes. They are listed in `data/overrides/archive.csv` in the repository.
