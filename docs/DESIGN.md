# Glonzo Tracker: design

Condensed from the Plan tab of the planning doc "CyberSquirrel1-style outage map — build plan" (2026-12-01). The task cards are in `docs/PLAN.md`; every card's requirements include its Global constraints.

## Summary

A public map and scoreboard of power outages of every cause reported in the news, in [CyberSquirrel1](https://cybersquirrel1.com/)'s format. It starts from CS1's 2,578 animal-caused outages (1937–2020) and stays current with a news pipeline whose finds a person approves before they appear.

- **Approach:** a static site whose data lives as files in git, plus a review desk run on your own computer.
- **Stack:** TypeScript, Astro, MapLibre with OpenFreeMap tiles, GeoNames for coordinates, GDELT and Google Alerts for news, Claude for reading articles, GitHub Actions and Pages.
- **Licence:** the dataset stays CC BY-NC-SA 4.0, as CS1's is. The site has its own name, Glonzo Tracker (the owner, 27 December 2026), and credits CS1.
- **Tone:** a factual map. CS1's joke lives on in the scoreboard, where confirmed cyberattacks sit next to squirrels.

## The CS1 archive

CS1's final data release (19 January 2021, [archive.org/details/cybersquirrel1](https://archive.org/details/cybersquirrel1)) is in `data/raw/cs1/`: 2,578 rows from 31 May 1937 to 17 November 2020, 87% of them from 2013–2018, with no coordinates. What the import cleans up:

- **Animals:** 59 spellings become 41 animals. "Unknown", "unknwon", "Unkown" and "Animal" mean an unidentified animal, not an unknown cause.
- **Countries:** 66 spellings become ISO codes ("USA", "CAN", "FR", "OCE", "Phillipines", "Tawain", "Tiawan", "Neatherlands", "Isreal", "Columbia"). Scotland, England and Northern Ireland become GB; Tasmania becomes AU.
- **Regions under the wrong country:** 17 US rows (Canadian cities, typos, one "NB" meaning Nebraska, Guam, Puerto Rico, blanks).
- **Places that aren't places:** utility names in the city column ("Vectren", "Fortis"); 25 rows have no city and 201 no region.
- **Duplicates:** one Bangor outage appears twice (rows 18 and 20); 56 links are cited by more than one row and 18 date, city and animal combinations repeat.
- **Not checked vs not reported:** blank means not checked and "-" means looked for but not reported.
- **Notes:** fire in 154 rows; deaths in 5 rows, 8 people in all.
- **Wayback codes:** Y, B, E, N, plus 4 blanks and an undocumented "R" twice.

The live CS1 map page is all rights reserved. Its coordinates may be used only to cross-check our own geocoding and are never published.

## Scope

Version 1 is the archive site plus live news intake, with a person approving every item.

**Goals:** a public map, scoreboard and incident pages for outages of any cause, with CS1's fields; all 2,578 CS1 incidents imported, placed and credited; new outages found every 6 hours and approved by a person; every incident linked to its sources and Wayback copies; CSV and GeoJSON downloads under CC BY-NC-SA 4.0; confirmed cyberattacks counted next to squirrels; free tiers, no server.

**Not in v1:** live utility outage feeds; social-media monitoring; telecom and internet outages unless a power outage caused them; accounts, comments, apps, forecasts.

**After Milestone 2** (decided with the owner, 3 December 2026): the U.S. Department of Energy's Form DOE-417 reports, kept apart from our own data: a "DOE reports (US)" map layer, off by default, and an `/official/` page, with each link to a news incident confirmed at the desk, and the reports never counted in our totals; no EAGLE-I (T5.4). A power-grid layer of the lines, cables, substations and plants OpenStreetMap volunteers have mapped in the US and Canada, served from GitHub Pages, off by default, with no labels, and rebuilt every quarter (T5.5).

**Anti-goals:** a confident map of mistakes; republished article text or photos; anything that reads as CyberSquirrel1 itself or as endorsed by its authors; restricted (CEII) or other non-public grid data; depending on one free service.

## Approach

Chosen: **A. Static site, data in git, local review desk.** No public login or write endpoint, free hosting, git history as the corrections log, and the repo is the dataset release. Alternatives: B, a hosted database with a web admin (move to it when there are more than about three reviewers or reviews happen on a phone); C, a Google Sheet as the desk (poor map checks and merging). Reviving the original PHP site is ruled out.

## Architecture

Three loops: automatic intake every 6 hours, a person's review, and an automatic build on every push.

News sources (GDELT, Google Alerts, tips) → fetch and filter → read with Claude → place and match (GeoNames, duplicates) → review desk → published incident files → build files → static site. The CS1 archive is imported once, in Phase 1. The Wayback Machine snapshots every source.

| Part | Choice |
| --- | --- |
| Language | TypeScript throughout, on the current Node.js LTS |
| Public site | Astro, static output |
| Map | MapLibre GL JS with OpenFreeMap tiles; the style URL is one config value |
| Data | One JSON file per incident in git, checked by zod schemas |
| Coordinates | GeoNames gazetteer (CC BY 4.0), used offline; never Nominatim's public API |
| News | GDELT DOC 2.0 API plus Google Alerts RSS feeds |
| Reading articles | Claude API with a JSON schema, checked by zod |
| Review desk | Local app: Hono server and React, bound to 127.0.0.1 |
| Archiving | Wayback Save Page Now 2 API with archive.org keys (7 captures a minute) |
| Automation | GitHub Actions; schedules switch off after 60 days without repository activity |
| Hosting | GitHub Pages |
| Tests | Unit tests in every card; browser smoke tests for the site |

## Data model

One record per outage keeps CS1's 15 columns and adds cause, coordinates and provenance. An absent field and a null field mean different things.

| Field | Holds | CS1 column |
| --- | --- | --- |
| id | cs1-0001 to cs1-2578 for archive rows; date plus a hash of the first source for new ones (20261201-a3f9c2) | row number |
| status | published, merged (with merged_into) or retracted (with retraction_reason) | — |
| date, date_precision | Local date the outage began; day, month or year | Date |
| title, title_en | Headline as published; its English, a machine translation, when it isn't in English | Article Title |
| cause | One of the 10 causes below | (always an animal) |
| agent, species | What did it: an animal for cause animal, otherwise wind, lightning, transformer, car and so on; species detail | Opperative, Species |
| place | City, region, ISO 3166 country code | City/Town, State/Provence, Country |
| geo | lat, lon, precision (point, city, region, country), source (geonames, override, manual) | — |
| customers, duration_min | A number; null = looked for, not reported; absent = not checked | Affected, Duration |
| targets | Facilities hit: school, hospital, traffic signals, nuclear plant | Infrastructure |
| fire, deaths, notes | Fire flag, number of deaths, free notes | Fire / Death / Notes |
| sources | Each with url, title, publisher, published date, Wayback status (Y, B, E, N) and snapshot link | Reference, Alt URL, WB? |
| origin, cs1_row | cs1, intake, tip, lead or manual; the original row | — |
| reviewed_by, updated | Who approved it; time of the last change | — |

| Cause | Label | Typical agents | Eaton category |
| --- | --- | --- | --- |
| animal | Animals | squirrel, bird, snake, raccoon | Animal |
| weather | Weather and falling trees | wind, lightning, ice, heat, flood, tree | Weather / Falling Trees |
| equipment | Equipment failure and human error | transformer, cable, substation | Faulty Equipment / Human Error |
| vehicle | Vehicles and digging | car, truck, crane, excavator | Vehicle Accident |
| planned | Planned work and safety shutoffs | maintenance, wildfire shutoff | Planned |
| demand | Demand and supply shortfalls | load shedding, rolling blackout | Overdemand |
| vandalism | Theft, vandalism and attacks | copper theft, gunfire, sabotage | Theft / Vandalism |
| cyber | Confirmed cyberattacks | malware, intrusion | (CS1's "Human") |
| other | Other known causes | balloons, fireworks, kites | — |
| unknown | Cause not reported | — | Unknown |

Each agent belongs to exactly one cause in `data/reference/agents.json`, so a squirrel can never be filed under weather.

**Queue item** (a candidate waiting for review): the articles found (link, headline, publisher, date), the fields Claude extracted with a confidence score, up to three short evidence quotes for the reviewer (kept in the queue files in the repository, not published on the site), the English of each headline and quote that isn't in English (T4.1b), geocoding candidates, possible duplicates and flags.

**Files the site reads**, rebuilt on every push: `/data/index.json` (as-of date, total, years with counts, last intake run); `/data/years/<YYYY>.geojson`; `/data/stats.json`; `/data/outages.csv` and `/data/outages.geojson`; `/data/retracted.json`; and `/feed.xml` in Phase 5.

**DOE's reports (T5.4)** are kept apart from the outages: `data/raw/oe417/` holds DOE's files as downloaded (with `SHA256SUMS` and `VERSION`), `data/official/oe417/<YYYY>.json` the events read from them (public domain), and the review log's `link` and `dismiss` lines the pairs a person decided. Nothing is written to an incident file. The build writes `/data/official/oe417.json` and `oe417.csv`, which the map's "DOE reports (US)" layer loads only when it is turned on; none of it counts in the index, the stats or `outages.csv`.

## Risks

| Risk | Mitigation |
| --- | --- |
| Licence (CC BY-NC-SA 4.0): ads, sponsorship or a paid tier could count as commercial use; adapted data must stay share-alike | Keep the site non-commercial; publish the whole dataset under CC BY-NC-SA 4.0; credit CS1 and note "changes made". The archive.org usage field says BY-SA 4.0 while the files say BY-NC-SA, so follow the stricter one. Not legal advice |
| Name and endorsement | Own name and artwork; CS1 credited as the data source |
| News copyright | Headline, link and our own fields only; evidence quotes stay in the queue files, not published on the site; headlines and quotes, and their English, belong to their publishers and aren't covered by our licence (DATA_LICENSE.md) |
| Wrong data at scale | A person approves every item in v1; an evaluation set; duplicate suggestions; public corrections and retractions |
| Review load | Start coverage narrow; keyboard desk; bulk reject; time per item measured |
| Free services change | Each behind one adapter or config value; staleness shown on the site |
| Costs | Per-run article cap and monthly budget; cheaper model first; tokens logged |
| Link rot | Wayback capture after approval; N retried weekly, B and E monthly |
| Restricted data | Only open-licensed layers |
| AI-written code | Tests first; the Review focus list; no public write endpoints; desk bound to localhost |

## Open decisions

1. Name and domain: the name is Glonzo Tracker (the owner, 27 December 2026). The domain stays the GitHub Pages address (https://agelston91.github.io/outage-ops/) until the owner chooses one; the repository and the package names keep "outage-ops".
2. Live coverage at launch: start with the US and Canada.
3. Who reviews, and when: two named reviewers and a daily 20-minute slot.
4. Telecom and internet outages: out of scope unless a power outage caused them.
5. Auto-publishing: not until T5.2's gate is met. Its bar was set on 3 December 2026: at least 95% approved unchanged, over at least four weeks and at least 100 qualifying decisions. How qualifying items reach the map is decided when the gate is met (T5.2b).
6. Eaton rows: the animal rows only, as leads, on the owner's own reading, with no letter (decided 3 December 2026; T5.6).
7. Accounts and keys: GitHub, a Claude API key with a monthly budget, archive.org keys.
8. Dropped by the owner on 3 December 2026 (it was: write to Space Rogue before launch, as a courtesy).
