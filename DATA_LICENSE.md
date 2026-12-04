# Data licence

The code in this repository is MIT-licensed (see `LICENSE`). The data is not.

## The outage data

Everything under `data/` that this project publishes — the incident files in `data/incidents/`, the reference lists in `data/reference/*.json`, the overrides in `data/overrides/`, the intake and review records in `data/queue/`, `data/rejected/`, `data/runs/`, `data/reviews/` and `data/leads/`, and every download built from them — is licensed under the [Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International License](https://creativecommons.org/licenses/by-nc-sa/4.0/) (CC BY-NC-SA 4.0), except the news headlines and quotes described below.

It is built on the CyberSquirrel1 archive, so it inherits that archive's licence and must carry its credit:

> This data by Space Rogue and Cyber Squirrel 1 is licensed under CC BY-NC-SA 4.0.

The archive itself is in `data/raw/cs1/` exactly as released on 19 January 2021 ([archive.org/details/cybersquirrel1](https://archive.org/details/cybersquirrel1)); its own terms are in `data/raw/cs1/README-CS1.txt`. This project is not CyberSquirrel1 and is not endorsed by its authors.

## Coordinates

Coordinates come from [GeoNames](https://www.geonames.org/) (cities500, admin1 codes and country info), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Credit GeoNames wherever coordinates are shown. The gazetteer files are downloaded by `npm run geo:download` and are not stored in this repository.

## Not covered by this licence

News headlines and quotes belong to their publishers and are not covered by this licence. Headlines appear with their links wherever the data names a news story: in the incident files' sources, the queue, the rejected and review logs, and the evaluation set (`data/eval/`). The queue files in `data/queue/` also hold up to three short evidence quotes per candidate (each under 15 words), read from the article for the person who reviews it. They are in this repository but are not published on the site. The English that intake gives a headline or a quote, a machine translation (an article's and an incident's `title_en`, a quote's in `evidence_en`), goes with the headline or quote: it belongs to the publisher too and is outside this licence, and a quote's English stays in the queue as the quote does. No file holds article text or photos.

The CyberSquirrel1 workbook in `data/raw/cs1/` includes tabs from Eaton's Blackout Tracker ("Eaton Import" and "Eaton - Verify Unknowns"). They are Eaton's, kept here only as part of the CyberSquirrel1 archive as released, and are not covered by this licence; this project reads the article links in the Eaton Import tab's animal rows as leads (`data/leads/`), and takes every published fact from the articles.

`data/raw/cs1/original-map.json`, saved from the live CyberSquirrel1 map, and that site's code are all rights reserved. They are used only to cross-check our own geocoding, are git-ignored, and are never published.
