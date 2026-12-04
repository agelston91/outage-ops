<!-- Written by npm run docs:schema from packages/schema/src/incident.ts. Don't edit by hand. -->

| Field | Type | Present | What it holds |
| --- | --- | --- | --- |
| `id` | text | always | cs1-0001 to cs1-2578 for CyberSquirrel1 archive rows; the date and a hash of the first source for others (20151223-1aceba). |
| `status` | one of `published`, `merged`, `retracted` | always | published; merged into another record that holds the same outage; or retracted, with a reason. |
| `merged_into` | text | optional | For a merged record: the id of the record it was merged into. |
| `retraction_reason` | text | optional | For a retracted record: why it was taken down. |
| `date` | text | always | The local date where the outage began (YYYY-MM-DD). |
| `date_precision` | one of `day`, `month`, `year` | always | How much of the date is known. |
| `title` | text | always | Headline as published (for archive rows, CyberSquirrel1's Article Title). |
| `title_en` | text | optional | The headline in English, when it isn't in English: a machine translation, which, like the headline, belongs to its publisher and is outside our licence. |
| `cause` | one of `animal`, `weather`, `equipment`, `vehicle`, `planned`, `demand`, `vandalism`, `cyber`, `other`, `unknown` | always | What kind of thing cut the power. Each agent belongs to exactly one cause. |
| `agent` | text | optional | What did it, within the cause: an animal for animal, otherwise wind, transformer, car, malware and so on. |
| `species` | text | optional | More detail on the agent, such as the kind of bird. |
| `place` | object | always | Where it happened. |
| `place.city` | text | optional | Town or city, as written in the source. |
| `place.region` | text | optional | State, province or region: a postal code (SC, ON) where one exists. |
| `place.country` | text | always | ISO 3166-1 alpha-2 country code. The UK's nations are GB with ENG, SCT, WLS or NIR as the region. |
| `geo` | object | optional | Where it sits on the map. Every published incident has one. |
| `geo.lat` | number | always | Latitude, WGS 84. |
| `geo.lon` | number | always | Longitude, WGS 84. |
| `geo.precision` | one of `point`, `city`, `region`, `country` | always | How exact the point is: point (the spot), city (the town), region (only the region is known) or country. |
| `geo.source` | one of `geonames`, `override`, `manual` | always | Where the point came from: the GeoNames gazetteer, a reviewed correction, or placed by hand. |
| `geo.geonames_id` | whole number | optional | The GeoNames place the point was taken from. |
| `customers` | whole number | optional; may be null | Customers without power at the peak. null: looked for, not reported. Absent: not checked. |
| `duration_min` | number | optional; may be null | How long the outage lasted, in minutes. null: looked for, not reported. Absent: not checked. |
| `targets` | list of text | optional | Facilities that lost power: school, hospital, traffic_signals and so on. |
| `fire` | true or false | optional | True when a fire was reported. |
| `deaths` | whole number | optional | People killed. |
| `holiday` | true or false | optional | CyberSquirrel1's Holiday column: the outage fell on a US federal holiday. |
| `notes` | text | optional | Short notes in our own words. |
| `sources` | list of objects | always | Where the outage was reported. |
| `sources[].url` | text | optional | Link to the article, post or report. A few archive rows lost theirs and keep only a headline. |
| `sources[].title` | text | optional | Headline as published. |
| `sources[].publisher` | text | optional | Who published it: a news outlet, utility or agency, or the site's domain. |
| `sources[].published` | text | optional | When it was published. |
| `sources[].archive` | object | optional | Its copy in the Wayback Machine. Absent: not checked. |
| `sources[].archive.status` | one of `Y`, `B`, `E`, `N` | always | Wayback Machine status: Y saved, B the site blocks archiving, E excluded, N not yet saved. |
| `sources[].archive.url` | text | optional | Link to the saved copy. |
| `sources[].archive.checked` | text | optional | When the status was last checked. |
| `origin` | one of `cs1`, `intake`, `tip`, `lead`, `manual` | always | How it got here: the CyberSquirrel1 archive, news intake, a reader's tip, a lead, or added by hand. |
| `cs1_row` | whole number | optional | The row in CyberSquirrel1's spreadsheet. |
| `reviewed_by` | text | optional | Who approved it. |
| `added` | text | optional | When the record was first published on the site. |
| `updated` | text | optional | When the record last changed. |
