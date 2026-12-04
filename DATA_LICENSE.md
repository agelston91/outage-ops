# Data licence

The code in this repository is MIT-licensed (see `LICENSE`). The data is not.

## The outage data

Everything under `data/` that this project publishes — the incident files in `data/incidents/`, the reference lists in `data/reference/*.json`, the overrides in `data/overrides/`, the intake and review records in `data/queue/`, `data/rejected/`, `data/runs/`, `data/reviews/` and `data/leads/`, and every download built from them — is licensed under the [Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International License](https://creativecommons.org/licenses/by-nc-sa/4.0/) (CC BY-NC-SA 4.0), except the news headlines and quotes described below, and DOE's reports (public domain, below).

It is built on the CyberSquirrel1 archive, so it inherits that archive's licence and must carry its credit:

> This data by Space Rogue and Cyber Squirrel 1 is licensed under CC BY-NC-SA 4.0.

The archive itself is in `data/raw/cs1/` exactly as released on 19 January 2021 ([archive.org/details/cybersquirrel1](https://archive.org/details/cybersquirrel1)); its own terms are in `data/raw/cs1/README-CS1.txt`. This project is not CyberSquirrel1 and is not endorsed by its authors.

## DOE's reports (public domain)

The U.S. Department of Energy's Form DOE-417 annual summaries of major power disturbances are public domain, as works of the U.S. Government: DOE's files in `data/raw/oe417/`, their `.xlsx` copies in `data/official/oe417/converted/`, and the events read from them in `data/official/oe417/<YYYY>.json`, `/data/official/oe417.json` and `/data/official/oe417.csv`. Credit them as:

> Source: U.S. Department of Energy (CESER), Electric Emergency Incident and Disturbance Report, Form DOE-417 (formerly OE-417), annual summaries \<years>, doe417.pnnl.gov, retrieved \<date>. Public domain. Not endorsed by DOE; the links to news reports are ours.

This project is not endorsed by DOE. Our links between DOE's events and our incidents (the review log's `link` lines, and the `incidents` field and column built from them), our states, causes and outage flags for each event, and the anchors in `data/reference/us-anchors.json` are ours, under CC BY-NC-SA 4.0 like the rest of the data. DOE's reports never count in our totals.

## Coordinates

Coordinates come from [GeoNames](https://www.geonames.org/) (cities500, admin1 codes and country info), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Credit GeoNames wherever coordinates are shown. The gazetteer files are downloaded by `npm run geo:download` and are not stored in this repository.

## The power grid (ODbL)

The map's optional Power grid layer is a separate database, not part of the outage data and not under its licence. It holds the power lines, cables, substations and plants that OpenStreetMap volunteers have mapped in the US and Canada, built by `npm run grid:build` (`packages/pipeline/src/grid/`, `config/grid.json`) from OpenStreetMap extracts.

> Contains information from [OpenStreetMap](https://www.openstreetmap.org/copyright), which is made available here under the [Open Database License (ODbL) 1.0](https://opendatacommons.org/licenses/odbl/1-0/).

Each build is published as a `grid-<YYYY-MM-DD>` release of this repository under the ODbL: the map's tiles (`power-<date>.pmtiles`), the filtered OpenStreetMap data they were made from (`power-<date>.osm.pbf`) and a manifest. The site serves the newest release's tiles from `/grid/` under the same licence. The release, with the method in this repository at that commit, is the offer of the database that ODbL 4.6 asks for. The tiles carry only each feature's kind and voltage.

The two databases are kept apart: never in one file or archive, no OpenStreetMap value in an incident or queue file, and no outage placed or described from the grid.

## Not covered by this licence

News headlines and quotes belong to their publishers and are not covered by this licence. Headlines appear with their links wherever the data names a news story: in the incident files' sources, the queue, the rejected and review logs, and the evaluation set (`data/eval/`). The queue files in `data/queue/` also hold up to three short evidence quotes per candidate (each under 15 words), read from the article for the person who reviews it. They are in this repository but are not published on the site. The English that intake gives a headline or a quote, a machine translation (an article's and an incident's `title_en`, a quote's in `evidence_en`), goes with the headline or quote: it belongs to the publisher too and is outside this licence, and a quote's English stays in the queue as the quote does. No file holds article text or photos.

The CyberSquirrel1 workbook in `data/raw/cs1/` includes tabs from Eaton's Blackout Tracker ("Eaton Import" and "Eaton - Verify Unknowns"). They are Eaton's, kept here only as part of the CyberSquirrel1 archive as released, and are not covered by this licence; this project reads the article links in the Eaton Import tab's animal rows as leads (`data/leads/`), and takes every published fact from the articles.

`data/raw/cs1/original-map.json`, saved from the live CyberSquirrel1 map, and that site's code are all rights reserved. They are used only to cross-check our own geocoding, are git-ignored, and are never published.
