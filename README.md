# outage-ops

An open map of power outages and what caused them — squirrels, birds, storms, cars, cyberattacks and the rest — in the spirit of the old CyberSquirrel1 map. It starts from the 2,578-row CyberSquirrel1 archive and will grow with outages found in the news, each approved by a person before it is published.

**Status:** Phase 0–1. The archive is imported: every row is an incident file in `data/incidents/` with coordinates from GeoNames. The public site, news intake and review desk come next (`docs/PLAN.md`).

## Quick start

Needs Node.js 22.18 or newer (the current LTS is best).

```sh
npm install
npm run check          # typecheck + tests
npm run validate       # every incident file against the schema
npm run geo:download   # GeoNames gazetteer, about 14 MB, into data/reference/geonames/
npm run migrate:cs1    # rebuild data/incidents/ and docs/migration-report.md from the archive
```

`migrate:cs1` is deterministic: on an unchanged checkout, `git status` stays clean after it runs.

## Layout

| Path | What |
| --- | --- |
| `docs/DESIGN.md`, `docs/PLAN.md` | Design and the task cards |
| `docs/migration-report.md` | What the archive import changed, merged and could not place exactly |
| `packages/schema` | zod schemas for incidents, sources and queue items; ids; reference data |
| `packages/pipeline` | Archive import, GeoNames geocoder, validation |
| `packages/review`, `packages/site` | Review desk and public site (later phases) |
| `data/raw/cs1/` | The CyberSquirrel1 archive as released, with `SHA256SUMS` |
| `data/reference/` | Causes' agents, facility targets, countries, region codes |
| `data/overrides/geocode.csv` | Reviewed coordinates for places the gazetteer gets wrong or lacks |
| `data/incidents/YYYY/MM/*.json` | One file per outage |

## Credits and licences

Code: MIT. Data: CC BY-NC-SA 4.0, built on the CyberSquirrel1 archive by Space Rogue and Cyber Squirrel 1. Coordinates: GeoNames, CC BY 4.0. Details in `DATA_LICENSE.md`. Working on the code with an AI agent? Start with `AGENTS.md`.
