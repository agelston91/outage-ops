# Overrides

Reviewed fixes that the archive migration (`npm run migrate:cs1`) applies on every run, so the generated incident files stay reproducible from the archive. Never edit `data/incidents/**/cs1-*.json` by hand.

## Geocoding: geocode.csv

`geocode.csv` gives coordinates for archive places the gazetteer (GeoNames cities500) can't place at a city. A line matches an incident's place exactly as stored — city, region and country, compared without case or accents — and always wins over the gazetteer.

Columns: `city,region,country,lat,lon,precision,note`. Precision is `point`, `city`, `region` or `country`; 0,0 is rejected. The note says where the point came from.

### How the first lines were made (December 2026)

The first migration placed 82.8% of the 2,570 published archive incidents at a city. The fix pass worked through the report's low-confidence list:

- **Small places** missing from cities500 were looked up in GeoNames' full per-country files (populated places, towns and townships, city sections, counties), same region only. Notes read `GeoNames <id> <name>`, with "(town or township)", "(section of a city)" or "(county)" where it applies. Counties are given precision `region`.
- **Misspellings** ("Pheonix", "Witchita", "Cattanooga") were matched to the one place in the same region within one or two letters. Notes start `spelling:`.
- **Places filed under the wrong region** ("Naperville, NY") were matched to the only, or by far the largest, place of that name in the country. Notes start `not in <region>:`. Doubtful ones were left out.
- **About 70 places were picked by hand**, from the name and the source's own site: neighbourhoods placed at their city, "Great Falls" stories from Montana outlets, Northern Ireland towns filed under Ireland. Each note says why.

The incident keeps the place text exactly as CS1 recorded it, so a line that corrects the region moves the point but not the label (for example "Naperville, NY" now sits in Illinois). Places still at region or country level are listed in `docs/migration-report.md` with blank lines ready to fill in.

Coordinates are from GeoNames (CC BY 4.0).

## Corrections: corrections.csv

`corrections.csv` fixes an archive row's facts after checking the row against its source, as the monthly spot-check does (`docs/runbook.md`), and since T4.4 retracts or merges a row. The review desk writes its lines too (P, `docs/runbook.md`, Review desk) and runs the migration itself. One line per field.

Columns: `cs1_row,field,value,source,note,time`.

- `time` is when the line was written: a date (YYYY-MM-DD) or a UTC time to the second (YYYY-MM-DDThh:mm:ssZ), nothing else. Write a date by hand; the desk writes the time. A row may have several lines for one field: they apply in time order, a date counting as the end of its day (file order on a tie), so the newest wins and a hand fix dated today beats a desk fix of this morning. The incident's `updated` is its newest line's time. Two lines for the same row and field at the same time stop the migration.

- `field` is one of:
  - `date`: YYYY-MM-DD, the local date the outage began;
  - `customers` or `duration_min`: a whole number, or `null` for "looked for, not reported";
  - `targets`: facility ids from `data/reference/targets.json`, separated by `;` (empty removes them);
  - `agent`: a key of `data/reference/agents.json`. The agent brings its own cause, and the old species is dropped;
  - `retract`: the value is the reason, which the Data page lists with the row. The row leaves the map, and its duplicates, and rows merged into it, are retracted with it (the same story), with its time;
  - `merge_into`: the value is the id of the incident the row repeats (an archive row or another). The row is merged into it, and its own duplicates go with it. If that incident is merged too, the row follows it there; if it is retracted, the row is retracted with it. A loop of these lines stops the migration.
- The newest `retract` or `merge_into` line sets the row's status. `source` and `note` are optional on those two; a source given joins the incident's sources.
- For the facts, `source` is the link to the story that shows the right value. `note` says what it shows, in our own words and for readers: the incident's notes gain "Corrected from the source: " followed by each note.
- Each line's story joins the incident's sources unless it's already there (the same address, ignoring http or https, `www.` and a trailing slash). So a value taken from another outlet brings that outlet's link with it.
- A duration runs from when the outage began to when the last customers got power back. "Back by 10 a.m." is only an upper bound. Record it when the story pins the end down, as staged restoration figures do, and say "at most" in the note. Otherwise leave `duration_min` alone and give the times in the note.
- A line for a row the archive doesn't have stops the migration. The migration report lists every correction with its old and new values.
- The place text stays as CS1 recorded it. To move a point, use `geocode.csv`.

### The first lines (December 2026)

The first monthly spot-check drew cs1-0885, cs1-1029 and cs1-2347. Each was checked against its cited story, or the story's new address on the same site, and against other coverage; two more readers then tried to overturn each finding. CS1 had cs1-0885 a day early (the outage began at 3:55 a.m. on Friday 21 October 2016), with the headline's rounded count. Its duration and its traffic lights come from Denver7 and CBS4. cs1-1029 had no count, though the paper gave one. Its story moved without a redirect, so the new address joins the sources.

Duplicate groups (same link, date, animal and city) are found among the rows as the archive has them, before any line applies, so correcting the kept row's date or animal never brings its duplicate back onto the map. To keep a duplicate instead of the row the migration chose, give the kept row a `merge_into` line naming that duplicate: the two swap. No line can unmerge a duplicate the migration grouped wrongly: that needs a change to the grouping rule in `packages/pipeline/src/cs1/dedupe.ts`.

## Wayback results: archive.csv

`archive.csv` holds what the Wayback Machine said about archive rows' sources. `npm run archive` (`docs/runbook.md`, "Archiving sources") writes a line whenever it gets an answer about one of their pages, and writes the incident file too; the migration applies the lines after the corrections, so a rebuilt `cs1-*` file keeps them. Other incidents' results live only in their own files.

Columns: `cs1_row,url,status,timestamp,checked`, one line per source, sorted by row, then link.

- `url` is the source's link exactly as the incident stores it; a line whose row has no source with that link stops the migration.
- `status` is `Y` (saved), `B` (the site blocks archiving), `E` (excluded: archive.org refuses to look the link up) or `N` (not saved).
- `timestamp` is the Wayback capture's 14 digits, for `Y` only: the source's copy is `https://web.archive.org/web/<timestamp>/<url>`.
- `checked` is when the Wayback Machine answered, in UTC to the second. `N` is tried again 7 days after it, `B` and `E` 30 days after it.

The archive workflow writes this file. Deleting a line and running `npm run migrate:cs1` gives the source CS1's own code again, but only until the next run: the source is then due, and the run usually finds the same copy and writes the same line back. There is no way yet to keep a result a run won't overwrite.
