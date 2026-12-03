# outage-ops

An open map of power outages and what caused them — squirrels, birds, storms, cars, cyberattacks and the rest — in the spirit of the old CyberSquirrel1 map. It starts from the 2,578-row CyberSquirrel1 archive and will grow with outages found in the news, each approved by a person before it is published.

**Status:** Phases 0–2. The archive is imported (every row is an incident file in `data/incidents/` with coordinates from GeoNames) and the public site is built from it: a map with filters and a list, a scoreboard, a page per incident, and the data as CSV and GeoJSON. It is published to GitHub Pages at <https://agelston91.github.io/outage-ops/> (`docs/runbook.md`). News intake and the review desk come next (`docs/PLAN.md`).

## Quick start

Needs Node.js 22.23.4 or newer (the current LTS is best).

```sh
npm install
npm run check          # typecheck + tests
npm run validate       # every incident file against the schema
npm run geo:download   # GeoNames gazetteer, about 14 MB, into data/reference/geonames/
npm run migrate:cs1    # rebuild data/incidents/ and docs/migration-report.md from the archive
```

`migrate:cs1` is deterministic: on an unchanged checkout, `git status` stays clean after it runs.

The site:

```sh
npm run build                     # the site's data files, then the static site in packages/site/dist/
npm run dev                       # the same, served with live reload
npx playwright install chromium   # once, for the browser tests
npm run test:e2e                  # browser tests against a small test build
```

On Windows, if the checkout sits in a deep folder, run `git config core.longpaths true` in it: a few paths pass the 260-character limit Git uses by default.

## Layout

| Path | What |
| --- | --- |
| `docs/DESIGN.md`, `docs/PLAN.md` | Design and the task cards |
| `docs/runbook.md` | Deploying, rolling back and the monthly spot-check |
| `docs/migration-report.md` | What the archive import changed, merged and could not place exactly |
| `packages/schema` | zod schemas for incidents, sources and queue items; ids; reference data |
| `packages/pipeline` | Archive import, GeoNames geocoder, validation, the site's data files |
| `packages/site` | The public static site (Astro): map, scoreboard, incident and data pages |
| `packages/review` | The review desk: a local app (127.0.0.1) to approve, edit, merge and reject queued outages by keyboard |
| `data/raw/cs1/` | The CyberSquirrel1 archive as released, with `SHA256SUMS` |
| `data/reference/` | Causes' agents, facility targets, countries, region codes |
| `data/overrides/geocode.csv` | Reviewed coordinates for places the gazetteer gets wrong or lacks |
| `data/incidents/YYYY/MM/*.json` | One file per outage |
| `data/queue/`, `data/rejected/`, `data/reviews/`, `data/runs/` | News intake's candidates waiting for review, the stories ruled out, every review decision, and each intake run |

## Credits and licences

Code: MIT. Data: CC BY-NC-SA 4.0, built on the CyberSquirrel1 archive by Space Rogue and Cyber Squirrel 1. Coordinates: GeoNames, CC BY 4.0. Details in `DATA_LICENSE.md`. Working on the code with an AI agent? Start with `AGENTS.md`.
