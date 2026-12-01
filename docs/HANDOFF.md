# Handoff: Phase 0–1 done, Phase 2 next

Written 1 December 2026, at the end of the session that built cards T0.1–T1.3. Read `AGENTS.md`, `docs/DESIGN.md` and `docs/PLAN.md` first; this note covers what those don't.

## State

- `main` holds the plan and one commit per card (T0.1, T0.2, T1.1, T1.2, T1.3), plus a fix for scripts run from symlinked folders.
- All 2,578 CS1 rows are incident files in `data/incidents/`: 2,570 published, 8 merged duplicates, none unplaced, 95.1% of published at city precision. `docs/migration-report.md` has the details.

## Check it works

```sh
npm install
npm run check          # typecheck + 49 tests
npm run validate       # 2578 incident file(s) valid.
npm run geo:download   # GeoNames into data/reference/geonames/ (git-ignored)
npm run migrate:cs1    # then `git status` should be clean
```

If GeoNames has published a newer dump since 2026-12-01, a re-run can move a few points; the report names the cities500.zip checksum it used.

## How the first session was limited

It had no network for packages, so:

- Tests use `node:test`, not Vitest, and there is no Biome config yet (`npm run check` = `tsc` + tests). Adding Biome and Vitest is optional.
- There is no lockfile. After the first `npm install`, commit `package-lock.json` and switch `.github/workflows/ci.yml` from `npm install` to `npm ci`.
- The live CS1 map was never saved. With network: `npm run save:cs1-map` writes `data/raw/cs1/original-map.json` (git-ignored, never published); the T1.3 cross-check against it (list our points more than 50 km from CS1's) is not built yet.

## Decisions taken without asking (and what each costs if wrong)

1. Sources may be headline-only (4 archive rows have no link). The site must show a source without a link.
2. `IncidentSchema` checks structure; `makeIncidentSchema(reference)` adds agent-belongs-to-cause, known targets and known countries. `validate` uses the full one.
3. `regions.json` is per country `{codes, aliases, territories, suspect}`; `agents.json` has `species_aliases`; `countries.json` has `region_names`.
4. A place's country must be in `countries.json`.
5. UK nations are stored as ENG, SCT, WLS, NIR.
6. The schema has `holiday: boolean` for CS1's Holiday column.
7. `loadGazetteer(dir, regions)` takes the region table; `geo:download -- --from <dir>` installs local copies.
8. A region column that isn't a region is tried as a place name; a city is never moved to another region silently.
9. The duplicate rule (same link, date, animal and city) merged 8 pairs, not only Bangor.
10. The fix pass: 305 lines in `data/overrides/geocode.csv`, from GeoNames' full country files, spelling and wrong-region rules, and about 70 hand picks (see `data/overrides/README.md`). Checked by category, not line by line.
11. An override moves the point but not the place text ("Naperville, NY" sits in Illinois; four Northern Ireland and Vancouver, WA rows sit outside their stated country).
12. `.gitattributes` keeps LF everywhere and never converts `data/raw/`, so checksums and byte-identical re-runs hold on Windows.

## Known small issues

- Row 636 lost its only place name ("Rousay") because the country column says Scotland.
- `docs/DESIGN.md`'s data model doesn't list `holiday` or headline-only sources yet.
- `QueueItemSchema` has no test of its own until Phase 4.
- The report's 51 shared links and 10 repeated date/city/animal groups differ from the design's 56 and 18 (auto-merged pairs excluded, city names normalized).
- Nothing checks that an override's point lies in the stated country.

## Phase 2 notes

- Build T2.1–T2.7 as planned: Astro (static), `maplibre-gl`, `date-holidays`, `@playwright/test`, `@astrojs/sitemap`, Lighthouse CI. Install Playwright's browser with `npx playwright install chromium`.
- T2.5's three Ukrainian cyber incidents must be checked against their cited sources on the web; take dates and figures from the sources, not the spreadsheet tab.
- T2.7 needs a GitHub repository with Pages enabled; nothing has been pushed anywhere yet.
- The user wants everything to run together at the end: finish with a full local run (check, validate, build:data, site build, Playwright) and a deployed smoke test.
