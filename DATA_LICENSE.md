# Data licence

The code in this repository is MIT-licensed (see `LICENSE`). The data is not.

## The outage data

Everything under `data/` that this project publishes — the incident files in `data/incidents/`, the reference lists in `data/reference/*.json`, the overrides in `data/overrides/`, and every download built from them — is licensed under the [Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International License](https://creativecommons.org/licenses/by-nc-sa/4.0/) (CC BY-NC-SA 4.0).

It is built on the CyberSquirrel1 archive, so it inherits that archive's licence and must carry its credit:

> This data by Space Rogue and Cyber Squirrel 1 is licensed under CC BY-NC-SA 4.0.

The archive itself is in `data/raw/cs1/` exactly as released on 19 January 2021 ([archive.org/details/cybersquirrel1](https://archive.org/details/cybersquirrel1)); its own terms are in `data/raw/cs1/README-CS1.txt`. This project is not CyberSquirrel1 and is not endorsed by its authors.

## Coordinates

Coordinates come from [GeoNames](https://www.geonames.org/) (cities500, admin1 codes and country info), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Credit GeoNames wherever coordinates are shown. The gazetteer files are downloaded by `npm run geo:download` and are not stored in this repository.

## Not covered, never published

`data/raw/cs1/original-map.json`, saved from the live CyberSquirrel1 map, and that site's code are all rights reserved. They are used only to cross-check our own geocoding, are git-ignored, and are never published.

News articles belong to their publishers. Incident files hold headlines, links and short notes, never article text or photos.
