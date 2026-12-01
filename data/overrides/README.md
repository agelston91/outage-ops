# Geocoding overrides

`geocode.csv` gives coordinates for archive places the gazetteer (GeoNames cities500) can't place at a city. A line matches an incident's place exactly as stored — city, region and country, compared without case or accents — and always wins over the gazetteer.

Columns: `city,region,country,lat,lon,precision,note`. Precision is `point`, `city`, `region` or `country`; 0,0 is rejected. The note says where the point came from.

## How the first lines were made (December 2026)

The first migration placed 82.8% of the 2,570 published archive incidents at a city. The fix pass worked through the report's low-confidence list:

- **Small places** missing from cities500 were looked up in GeoNames' full per-country files (populated places, towns and townships, city sections, counties), same region only. Notes read `GeoNames <id> <name>`, with "(town or township)", "(section of a city)" or "(county)" where it applies. Counties are given precision `region`.
- **Misspellings** ("Pheonix", "Witchita", "Cattanooga") were matched to the one place in the same region within one or two letters. Notes start `spelling:`.
- **Places filed under the wrong region** ("Naperville, NY") were matched to the only, or by far the largest, place of that name in the country. Notes start `not in <region>:`. Doubtful ones were left out.
- **About 70 places were picked by hand**, from the name and the source's own site: neighbourhoods placed at their city, "Great Falls" stories from Montana outlets, Northern Ireland towns filed under Ireland. Each note says why.

The incident keeps the place text exactly as CS1 recorded it, so a line that corrects the region moves the point but not the label (for example "Naperville, NY" now sits in Illinois). Places still at region or country level are listed in `docs/migration-report.md` with blank lines ready to fill in.

Coordinates are from GeoNames (CC BY 4.0).
