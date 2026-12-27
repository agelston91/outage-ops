# Task cards

Each card is one AI coding session. Paste the session prompt from docs/DESIGN.md, with the card's ID filled in, into a fresh session, and keep this tab in the repo as `docs/PLAN.md` (export it as Markdown).

**Goal:** a public, CyberSquirrel1-style map of power outages of every cause, built from the CS1 archive and a reviewed news pipeline.

**Architecture:** a static Astro site reads files built from one JSON file per incident in git. A scheduled Node pipeline (GDELT and Google Alerts, then Claude, then GeoNames, then the queue) feeds a local review desk, which publishes.

**Stack:** TypeScript on Node LTS, npm workspaces, zod, Vitest, Playwright, Astro, MapLibre GL JS with OpenFreeMap, Hono and React for the desk, GitHub Actions and Pages.

**Spec:** docs/DESIGN.md. Every card's requirements include the global constraints below.

## Global constraints

- Node.js current LTS, TypeScript in strict mode, ES modules, npm workspaces.
- Runtime dependencies only where a card names them; anything else needs your OK and a line in AGENTS.md.
- Every third-party string (headlines, notes, publisher names) is escaped before it reaches HTML.
- The public site is static: no server code and no write endpoints. The review desk listens on 127.0.0.1 only.
- Secrets live in environment variables and GitHub Actions secrets, never in the repo.
- `data/raw/` is read-only; incident files are never deleted (merge or retract instead).
- customers and duration\_min: absent = not checked, null = checked but not reported; '' and '-' in CSV.
- No article text or images are stored or published. Evidence quotes (at most 3, each under 15 words) stay in the queue.
- No coordinates at 0,0; every published incident has geo with a precision.
- Data is CC BY-NC-SA 4.0 and carries the exact credit line in AGENTS.md. GDELT, GeoNames, OpenFreeMap, OpenMapTiles and OpenStreetMap are credited where used.
- External services: Wayback at most 7 captures a minute; no Nominatim; GDELT queries split until each returns fewer than 250 results.
- Only open-licensed map layers.
- Pages meet WCAG 2.1 AA; the incident list is the map's text alternative.
- Dates are ISO 8601; an outage's date is the local date where it happened.

## Review focus

The five failure modes most likely to bite a reader of the site. Each has tests in the cards named.

1. **One outage, many articles.** Wire copies, updates and follow-ups must end as one incident with every source and the peak customer count. Pinned in T3.2 (copy groups) and T3.5 (four articles become one item with 6,500 customers).
2. **Wrong or ambiguous places.** Springfield, "Bangor, MN", an NB that means Nebraska, a utility name in the city column: never guess silently, send low confidence to a person, and never plot at 0,0 (the old map put a Hobart crow there). Pinned in T1.2, T1.3 and T2.1.
3. **Not an outage.** Squirrel Hill, TV blackouts, figurative power outages in sports, app outages: dropped or rejected, and never queued again. Pinned in T3.2 and T3.5.
4. **Not checked vs not reported.** Absent and null stay distinct through import, the desk, the CSV and the incident page; "1,400" and "more than 4,000" become numbers. Pinned in T0.2, T1.1, T2.1 and T4.2, with the T3.4 eval set covering wording like "more than 4,000".
5. **Hostile or odd headline text.** HTML, emoji, non-Latin scripts and 273-character titles render as text, never as markup (the old map built popups from raw strings). Pinned in T2.3, and in T2.5 by an incident page whose title is `<script>alert(1)</script>`.

## Phase 0 · Set up

### Task T0.1 · Repo, tooling and AI context

**Needs:** nothing. **Ships:** a monorepo that lints, typechecks and tests in CI, AGENTS.md, and the CS1 archive checksummed under `data/raw/`.

**Files**

- `package.json` (workspaces `packages/*`; scripts `check`, `validate`, `dev`, `build`, `review`, `intake`), `tsconfig.base.json` (strict, ES2022, NodeNext), `biome.json`, `vitest.workspace.ts`
- `packages/{schema,pipeline,review,site}/package.json`, named `@oo/schema`, `@oo/pipeline`, `@oo/review`, `@oo/site`
- `AGENTS.md` (from docs/DESIGN.md), `CLAUDE.md` (one line: `@AGENTS.md`), `README.md`, `LICENSE` (MIT, for code), `DATA_LICENSE.md` (CC BY-NC-SA 4.0 and the CS1 credit)
- `data/raw/cs1/`: `CyberSquirrel-map_data.csv`, `CyberSquirrel1.xlsx`, `CS1_Docs.txt`, `README-CS1.txt` (the archive's "-READ ME"), `CyberSquirrel1-230x300.png`, `SHA256SUMS`
- `scripts/save-cs1-map.mjs`, `.github/workflows/ci.yml` (`npm ci`, `npm run check` on push and pull request), `.gitignore` (node\_modules, dist, `data/reference/geonames`, `data/cache`), `docs/PLAN.md`

**SHA256SUMS**

```text
a71978ea91d2e6dc4a9298967f5baaf5d2977aae46a0e204f3493b82623de64c  CyberSquirrel-map_data.csv
d5996def944a61db48c5e8a17c408300a628c59004381b35c782349d8d12c72f  CyberSquirrel1.xlsx
4c1749ab9aba9ea11d3a7bdb4b5d7e643b066850b8e95a3701fc1e94c4f765e9  CS1_Docs.txt
ab52b99242aaccc55aedad38c627fe0c20e999e278efb167ab6748de428ac4c6  README-CS1.txt
f42a8a796949ecb2ad207f125972d68766ec98d27edf2c3a323956e6f8337c57  CyberSquirrel1-230x300.png
```

**Save the original map's data while the site is up.** `node scripts/save-cs1-map.mjs` requests `https://cybersquirrel1.com/open_street_maps.php?ajax=true&offset=N&limit=100` for N = 0, 100, 200 and on until an empty array. It sends the header `X-Requested-With: XMLHttpRequest`, waits one second between requests, and writes `data/raw/cs1/original-map.json`. Expect 1,760 entries. For internal cross-checks only (T1.3): the site's code and this data aren't covered by the archive's licence, so never publish them.

**Tests:** `packages/pipeline/test/raw.test.ts`, "raw archive is untouched": the sha256 of every file in SHA256SUMS matches.

**Done when:** `npm run check` passes locally and in CI; `original-map.json` has 1,760 entries (skip this if the site has gone offline); the work is committed as "T0.1: repo skeleton".

### Task T0.2 · Schema, IDs and reference lists

**Needs:** T0.1. **Ships:** the data contract every later card uses.

**Files:** `packages/schema/src/{causes,incident,queue,ids,reference,index}.ts`; `data/reference/{agents,targets,countries,regions}.json`; `packages/pipeline/src/validate.ts` (`npm run validate`); tests `packages/schema/test/schema.test.ts` with `fixtures/incident-valid.json`.

**Produces**

- `CAUSES = ['animal','weather','equipment','vehicle','planned','demand','vandalism','cyber','other','unknown'] as const`; `type Cause`
- `SourceSchema`: `{ url, title?, publisher?, published?, archive?: { status: 'Y'|'B'|'E'|'N', url?, checked? } }`
- `IncidentSchema` with the fields in docs/DESIGN.md › Data model; `type Incident`; `type IncidentDraft = Omit<Incident, 'geo'>`
- `ExtractionSchema`: `{ is_power_outage: boolean; cause: Cause; agent?: string; date?: string; date_basis: 'text' | 'published' | 'none'; place: { city?: string; region?: string; country?: string }; customers?: number | null; duration_min?: number | null; targets: string[]; fire: boolean; deaths?: number; confidence: number; evidence: string[] }` (confidence from 0 to 1; at most 3 evidence quotes); `type Extraction`
- `Geo` (`{ lat, lon, precision: 'point' | 'city' | 'region' | 'country', source: 'geonames' | 'override' | 'manual', geonames_id? }`) and `Candidate` (`{ name, region?, country, lat, lon, geonames_id, population }`)
- `QueueItemSchema`: `{ qid: string; created: string; articles: { url, canonical, title, publisher?, published?, via: 'gdelt' | 'rss' | 'tip' | 'lead' }[]; extraction: Extraction; geocode: { confidence: 'high' | 'medium' | 'low' | 'none'; geo?: Geo; candidates: Candidate[] }; possible_duplicates: string[]; flags: string[] }`; `type QueueItem`
- `cs1Id(row: number): string` (18 → `cs1-0018`); `incidentId(date: string, firstUrl: string): string` (`YYYYMMDD-` plus the first 6 hex of sha1(url)); `incidentPath(i: Pick<Incident, 'id' | 'date'>): string` (→ `incidents/2019/01/cs1-0018.json`)
- `loadReference(dir: string): Reference`, holding `{ agents, targets, countries, regions }`

**Schema rules:** geo at 0,0 is invalid; `agent` must belong to `cause`; `merged_into` is required when status is merged and `retraction_reason` when retracted; at least one source; title at most 300 characters.

**Reference formats**

- `agents.json`: `{ "squirrel": { "label": "Squirrel", "cause": "animal", "aliases": ["squirrel", "squirrels"] }, "unidentified": { "label": "Unidentified animal", "cause": "animal", "aliases": ["unknown", "unknwon", "unkown", "animal"] }, "wind": { "label": "Wind", "cause": "weather", "aliases": ["high winds"] } }` and so on; T1.1 completes the animals
- `targets.json`: `{ "traffic_signals": { "label": "Traffic signals", "aliases": ["traffic lights", "traffic", "traffic signals"] } }` and so on
- `countries.json`: ISO 3166-1 alpha-2 code → `{ name, aliases }`
- `regions.json`: per country, postal abbreviation → GeoNames admin1 code, filled from `admin1CodesASCII.txt` (US uses the postal codes; Ontario is CA.08)

**Tests**

- `incident-valid.json` parses
- `cause: 'squirrel'` is rejected (an agent, not a cause); `agent: 'squirrel'` with `cause: 'weather'` is rejected
- `customers` absent stays absent and `customers: null` stays null through parse, `JSON.stringify` and parse
- geo `{ lat: 0, lon: 0 }` is rejected
- `cs1Id(18) === 'cs1-0018'`; `incidentId('2026-12-01', 'https://example.com/a')` matches `/^20261201-[0-9a-f]{6}$/` and returns the same value twice
- every alias in agents.json and targets.json belongs to exactly one key

**Done when:** `npm run check` passes and `npm run validate` exits 0 on an empty `data/incidents/`.

## Phase 1 · Bring in the archive

### Task T1.1 · Parse and normalize CS1 rows

**Needs:** T0.2. **Ships:** 2,578 clean drafts and a list of problems per row.

**Files:** `packages/pipeline/src/cs1/{parse,normalize}.ts`; tests `packages/pipeline/test/cs1-normalize.test.ts` (reading the real CSV in `data/raw/cs1/`); completes `data/reference/{agents,targets,countries}.json`.

**Produces**

- `parseCs1Csv(text: string): Cs1Row[]`, where `Cs1Row = { row, date, title, agent, city, region, country, url, wb, affected, duration, infrastructure, holiday, notes, species, altUrl }`: trimmed strings plus `row`, the 1-based data row
- `parseCount(raw: string): number | null | undefined`: '' → undefined; '-' or '--' → null; '1,400' → 1400
- `normalizeAgent(raw: string, ref: Reference): { agent: string; species?: string; note?: string }`, throwing on an unmapped value
- `normalizeCountry(country: string, region: string, ref: Reference): { country: string; region?: string; issues: string[] }`
- `normalizeTargets(raw: string, ref: Reference): { targets: string[]; leftovers: string[] }`
- `parseNotes(notes: string, infrastructure: string): { fire: boolean; deaths?: number; notes?: string }`
- `mapWaybackCode(raw: string): 'Y' | 'B' | 'E' | 'N'`
- `cs1RowToDraft(row: Cs1Row, ref: Reference): { draft: IncidentDraft; issues: Issue[] }`, with `Issue = { row: number; field: string; message: string }`

**Rules**

- Every row gets cause `animal`. "Unknown", "unknown", "unknwon", "Unknwon", "Unkown" and "Animal" become agent `unidentified`.
- Bird words ("Eagle", "Pigeon", "Seagull", "Duck", "Chicken", "Bird Nest", "Birds", "BIRD") become `bird`, keeping the word as species unless Species is filled. "Squirrel, Cat" becomes `squirrel` with the note "also: cat".
- "Rats", "Martin" (row 314, a German Marder story) and "Possom" become rat, marten and possum; "marten" in lower case joins Marten.
- Scotland, England and Northern Ireland become GB with the nation as region; Tasmania becomes AU, region TAS. "OCE" becomes AU when the region is an Australian state (NSW, TM → TAS, QL → QLD, VI → VIC), otherwise an issue.
- US rows with a Canadian province code (BC, SK, NB, ON) or a non-state code (MH, PN, IO) get an issue, not a guess; T1.3 resolves them. Guam and "Gaum" become GU; PR becomes PR.
- Deaths: a number before dead, death(s) or killed, or 1 when the word stands alone. Fire: the word fire or fires in notes or Infrastructure. Unknown Wayback codes ("R", blank) become N.

**Tests** (values from the real CSV)

- `parseCs1Csv` returns 2,578 rows; row 1 is 2020-11-17, "Squirrelly situation: Critter causes South Carolina outages", Columbia, SC
- every agent maps without throwing, giving 41 distinct agents: squirrel 1,261, bird 654, unidentified 198
- `normalizeAgent('unknwon').agent === 'unidentified'`; `'Eagle'` → `{ agent: 'bird', species: 'Eagle' }`; `'Squirrel, Cat'` → `{ agent: 'squirrel', note: 'also: cat' }`
- countries: 'Phillipines' → PH; 'Tawain' and 'Tiawan' → TW; 'Neatherlands' → NL; 'Isreal' → IL; 'Columbia' → CO; 'USA' → US; 'CAN' → CA; 'FR' → FR; ('Scotland', 'South Lanarkshire') → GB, Scotland; ('OCE', 'TM') → AU, TAS; ('United States', 'Guam') → GU; ('United States', 'SK') → US with an issue
- `parseCount`: '' → undefined, '-' → null, '--' → null, '1,400' → 1400
- `normalizeTargets`: 'traffic lights' → `['traffic_signals']`; '3 schools' → `['school']`; 'courthouse library city hall' → `['courthouse', 'library', 'government']`
- `parseNotes`: ('3 dead', '') → deaths 3; ('2 deaths, fire', '') → fire and deaths 2; ('', 'fire solar') → fire
- across all rows: fire in 154 rows, deaths summing to 8
- `cs1RowToDraft(row 1)`: id `cs1-0001`, agent squirrel, place `{ city: 'Columbia', region: 'SC', country: 'US' }`, customers 1800, duration\_min absent, one source (the apnews link) with archive status N

**Done when:** `npm run check` passes and a one-off script prints the issue count per field.

### Task T1.2 · Gazetteer and geocoder

**Needs:** T0.2. **Ships:** offline geocoding with an overrides file.

**Files:** `packages/pipeline/src/geo/{download,gazetteer,geocode,names}.ts`; `data/overrides/geocode.csv` (header `city,region,country,lat,lon,precision,note`); fixtures `packages/pipeline/test/fixtures/geonames-mini/`, the real lines for the test places cut from the downloaded files; tests `test/geocode.test.ts`.

**Produces**

- `npm run geo:download`: fetches `cities500.zip`, `admin1CodesASCII.txt` and `countryInfo.txt` from `https://download.geonames.org/export/dump/` into `data/reference/geonames/` and writes the download date to `VERSION`
- `loadGazetteer(dir: string): Gazetteer`
- `geocode(q: PlaceQuery, gz: Gazetteer, overrides: Override[]): GeoResult`, with `PlaceQuery = { city?: string; region?: string; country: string }` and `GeoResult = { geo?: Geo; confidence: 'high' | 'medium' | 'low' | 'none'; candidates: Candidate[]; reason: string }`

**Types:** `Override = { city, region, country, lat, lon, precision, note? }`, one row of geocode.csv; `Gazetteer` is opaque to callers.

**Rules**

- Names are compared after Unicode normalization, without accents, lower-cased; "St" and "St." match "Saint", "Ft" matches "Fort", "Mt" matches "Mount"; a trailing "County", "Township" or "Twp" is ignored; GeoNames alternate names count.
- A region given as a postal code goes through regions.json.
- One match in the region gives high confidence. Several give the most populous, medium, with all listed as candidates.
- No city match gives the most populous city in the region: precision region, low. No region gives the capital from countryInfo.txt: precision country, low.
- A matching overrides row (city, region and country, case-insensitive) always wins, high.
- Never 0,0; an unknown country gives confidence none and no geo.

**Tests** (mini fixture; coordinates within 0.05°)

- Columbia, SC, US → 34.00, −81.03, city, high
- Omaha, NE, US → 41.26, −95.94
- St Petersburg, FL, US → Saint Petersburg, 27.77, −82.68
- Toronto, ON, CA → 43.70, −79.42
- Bewer, ME, US (a typo for Brewer) → precision region, low, reason "city not found"
- Springfield, MO and Springfield, IL → two different points
- country XX → confidence none, no geo
- an overrides row for Bewer, ME, US → that point, high

**Done when:** `npm run check` passes and `npm run geo:download` leaves a VERSION file.

### Task T1.3 · Migrate the archive and fix what's left

**Needs:** T1.1, T1.2. **Ships:** `data/incidents/` with 2,578 files and `docs/migration-report.md`.

**Files:** `packages/pipeline/src/cs1/{dedupe,migrate}.ts` (`npm run migrate:cs1`); tests `test/cs1-migrate.test.ts` with `fixtures/cs1-30.csv` (30 real rows including rows 18, 20, 144, 329 and 1735).

**Produces**

- `migrateCs1(opts: { csvPath: string; dataDir: string; geonamesDir: string; overridesPath: string; reportPath: string; originalMapPath?: string }): Promise<MigrationSummary>`, with `MigrationSummary = { rows: number; published: number; merged: number; byPrecision: { city: number; region: number; country: number }; unplaced: number; issues: number }`
- `findDuplicateGroups(drafts: IncidentDraft[]): DuplicateGroup[]`, with `DuplicateGroup = { keep: string; merge: string[]; reason: string }`

**Rules**

- One file per row. Merged rows keep their file, with status `merged` and `merged_into`.
- Merge automatically only when link, date, agent and city all match; keep the row with more filled fields, the lower row on a tie. Other shared links (56) and repeated date, city and animal (18) go to the report for a person.
- Rows T1.1 flagged try the corrected candidates (the Canadian province; for NB also US NE) and keep the one whose city exists, logging the fix.
- With `originalMapPath`, compare each point with the original site's point for the same address and list those more than 50 km apart.
- JSON with sorted keys, two-space indent and a trailing newline, so a re-run changes nothing.
- The report gives counts by agent, country, year and precision; every issue with row, title and place; the duplicate decisions; and each low-confidence place with a blank overrides line to fill.

**Tests** (on cs1-30.csv)

- row 20 (Bangor, "MN") becomes merged into `cs1-0018`
- row 1735 (Fredericton, NB) → CA; row 144 (Falls City, NB) → US, NE; row 329 (Hobart, TM, OCE) → AU, TAS
- a second run leaves every file byte-identical
- `summary.rows === 30`

**Done when:** the full run prints `rows: 2578` and `unplaced: 0`, and `npm run validate` passes. Then the fix pass: work through the report's low-confidence list (an agent may look places up on the web; you check each), add overrides lines and re-run until at least 95% of published incidents are at city precision. Commit the data, overrides and report.

## Phase 2 · Public map (archive only)

### Task T2.1 · Build the site's data files

**Needs:** T1.3. **Ships:** everything the site reads, built from `data/incidents/`.

**Files:** `packages/pipeline/src/build/{site-data,stats,csv,holidays}.ts` (`npm run build:data`, writing to `packages/site/public/data/`); tests `test/build.test.ts` with `fixtures/incidents-small/` (6 incidents over 2 years: one merged, one retracted, one with customers null, one with customers absent). Dependency named here: `date-holidays`.

**Produces**

- `buildSiteData(opts: { dataDir: string; outDir: string; now: Date }): Promise<BuildSummary>`
- `index.json`: `{ asOf, total, years: { year, count, file }[], lastIntakeRun? }`
- `years/<YYYY>.geojson`: points with properties `{ id, date, cause, agent?, title, place, customers?, duration_min?, targets, fire, precision }`, where place reads "Columbia, SC, US"
- `stats.json`: `{ asOf, total, byCause, byAgent: { agent, label, count }[], byYear: { year, total, byCause }[], byCountry: { country, count }[], byUsRegion: { region, count }[], targets, fires, deaths, customersTotal, usFederalHolidays }`
- `outages.csv` (one row per published incident; customers and duration '' when absent and '-' when null; sources joined with " | ") and `outages.geojson` (every field)
- `usFederalHoliday(date: string): string | undefined`

**Types and columns:** `BuildSummary = { total: number; years: number; warnings: string[] }`. outages.csv columns: id, date, title, cause, agent, species, city, region, country, lat, lon, precision, customers, duration\_min, targets (joined with ;), fire, deaths, notes, sources.

**Rules:** only `published` incidents; sorted by date, then id; a feature at 0,0 fails the build; warn when a year file is over 2 MB.

**Tests**

- the fixture gives `index.json` a total of 4 across two years; merged and retracted are left out
- CSV: null customers → `-`, absent → empty; a title with a comma and a quote is quoted correctly
- `usFederalHoliday('2015-07-03')` contains "Independence Day" (the Friday observance); `'2018-11-22'` → Thanksgiving; `'2019-01-21'` contains "Martin Luther King"; `'2018-11-23'` → undefined
- two runs write identical bytes

Also: an incident file placed at 0,0 makes `buildSiteData` throw, naming the file.

**Done when:** on the migrated data, the stats total equals the migration's published count and deaths equal 8.

### Task T2.2 · Site shell

**Needs:** T0.1. **Ships:** the site's frame: layout, navigation, credits, 404.

**Files:** `packages/site/astro.config.mjs` (static output; `site` from `SITE_URL`); `src/layouts/Base.astro`; `src/pages/{index,scoreboard,data,about,methodology,404}.astro` (placeholders inside the layout); `src/lib/causes.ts` (label and colour per cause); `src/styles/global.css`; `public/favicon.svg` (new artwork, not CS1's logo); `playwright.config.ts`; `tests/e2e/smoke.spec.ts`.

**Footer credit, exactly:** "Archive data: CyberSquirrel1 by Space Rogue, CC BY-NC-SA 4.0 (changes made). Map © OpenFreeMap © OpenMapTiles, data © OpenStreetMap contributors. Places: GeoNames (CC BY 4.0)." Each name links to its source. Below it: "Updated \<asOf>" from index.json.

**Cause colours** (Okabe–Ito, colour-blind safe; map dots get a dark outline): animal #D55E00, weather #0072B2, equipment #E69F00, vehicle #CC79A7, planned #009E73, demand #F0E442, vandalism #000000, cyber #56B4E9, other #666666, unknown #999999.

**Tests** (Playwright against `astro preview`): home returns 200; the navigation has Map, Scoreboard, Data and About; the footer contains "CyberSquirrel1" and "CC BY-NC-SA 4.0"; `/nope` shows the 404 page; every page has one `h1` and a skip link.

**Done when:** `npm run build` produces `packages/site/dist/` and `npx playwright test` passes.

### Task T2.3 · The map

**Needs:** T2.1, T2.2. **Ships:** the home page map with clustered, cause-coloured points and safe popups.

**Files:** `packages/site/src/map/{createMap,data,layers,popup,escape}.ts`; `src/components/MapView.astro`; `public/icons/acorn.svg` (new artwork); tests `src/map/popup.test.ts`, `tests/e2e/map.spec.ts`. Dependency named here: `maplibre-gl`.

**Produces**

- `createMap(el: HTMLElement, opts: { styleUrl: string; center: [number, number]; zoom: number }): maplibregl.Map`, with the style URL from `PUBLIC_MAP_STYLE` (default `https://tiles.openfreemap.org/styles/positron`)
- `loadYears(years: number[]): Promise<FeatureCollection>`, fetching `/data/years/<y>.geojson` and caching each year
- `addIncidentLayers(map: maplibregl.Map, data: FeatureCollection): void`: one GeoJSON source clustered at radius 40, cluster bubbles with counts, single points coloured by cause, squirrels drawn with the acorn icon, region- and country-precision points drawn hollow
- `popupHtml(p: IncidentProps): string`: title, date, place, cause and agent, customers ("Not reported" when null, no line when absent), duration, facilities, "approximate location" for region or country precision, and a link to `/incident/<id>/`
- `escapeHtml(s: string): string`, the only way text enters popup HTML

**Types:** `IncidentProps` is the year-file feature properties from T2.1.

**Tests**

- `popupHtml` with the title `<img src=x onerror=alert(1)>` contains `&lt;img` and no `<img`
- customers null → "Not reported"; customers absent → no customers line
- e2e: the map canvas appears; with fixture data, `window.__ooMap` (dev and test builds only) reports the fixture count as loaded; clicking the projected point of a known fixture incident opens a popup with its title

Also: `popupHtml` keeps a Cyrillic and emoji title intact; only `<`, `>`, `&` and quotes change.

**Done when:** `npm run dev` shows every published archive incident clustering worldwide, and the Bangor duplicate appears once.

### Task T2.4 · Filters, shareable views and the list

**Needs:** T2.3. **Ships:** a filter panel, a filtered list with CSV download, and filters kept in the URL.

**Files:** `src/map/{filters,url,csv}.ts`; `src/components/{FilterPanel.astro,IncidentList.ts}`; tests `src/map/filters.test.ts`, `tests/e2e/filters.spec.ts`.

**Produces**

- `type FilterState = { causes: Cause[]; agents: string[]; from?: string; to?: string; country?: string; region?: string; minCustomers?: number; targets: string[]; q?: string; focus?: string }`; `defaultFilters(): FilterState`
- `matches(p: IncidentProps, s: FilterState): boolean`; `filterCollection(fc: FeatureCollection, s: FilterState): FeatureCollection`, applied by resetting the source data so cluster counts follow
- `toQuery(s: FilterState): string` and `fromQuery(qs: string): FilterState` (unknown keys ignored, bad dates dropped; `focus=<id>` flies to that incident and opens its popup)
- `toCsv(features: Feature[]): string`, with columns id, date, title, cause, agent, place, lat, lon, customers, duration\_min, targets, fire

**Interface:** cause chips; an animal picker when Animals is on, with CS1's "Squirrel" and "Other animals" as presets; from and to dates with year shortcuts; country and region; minimum customers; facility chips; text search over title and place; a count line ("312 outages"); and a list under the map (date, title, place, cause, customers; newest first; 100 a page) with "Download CSV".

**Tests**

- `toQuery({ ...defaultFilters(), causes: ['animal'], agents: ['squirrel'], from: '2017-01-01', to: '2017-12-31' })` → `cause=animal&agent=squirrel&from=2017-01-01&to=2017-12-31`, and `fromQuery` of that string gives the same state back
- `matches`: one test per filter on the fixture
- `toCsv` quotes a title containing `,` and `"`
- e2e: `/?cause=animal&agent=squirrel&from=2017-01-01&to=2017-12-31` on fixture data shows the expected count

**Done when:** on the archive, that URL shows the 2017 squirrel count from the migration report (247, less any merges).

### Task T2.5 · Scoreboard and incident pages

**Needs:** T2.1, T2.2. **Ships:** the scoreboard, a page per incident, and the confirmed cyberattacks.

**Files:** `src/pages/scoreboard.astro`; `src/components/YearBars.astro` (an SVG drawn at build time, no chart library); `src/pages/incident/[id].astro`; new incident files for the cyber records; tests `tests/e2e/pages.spec.ts`.

**Scoreboard:** "As of \<date>: \<total> outages"; causes with counts and shares; "Animal ops", CS1's classic table, with the top 10 animals and a "Human (confirmed cyberattacks)" row counting cause cyber; outages per year by cause; top 10 countries and US states; facilities hit; fires, deaths, outages on US federal holidays and customers affected.

**Incident page** `/incident/<id>/`: headline (original and English), date, place with its precision, cause and agent, customers and duration in words ("not reported", "not checked"), facilities, notes, and each source with publisher, date and Wayback status ("Saved", "Site blocks archiving", "Excluded", "Not yet saved") linking to the snapshot. "Show on map" links to `/?focus=<id>`. OpenGraph title and description. A merged id redirects to the kept incident; a retracted id shows a retraction notice.

**Cyber records:** from the xlsx's Human Outages tab, add the confirmed cyberattacks that cut power: the three Ukrainian rows (Prykarpattyaoblenergo and Kyivoblenergo on 2015-12-23, and Ukrenergo's Pivnichna substation). Each is `origin: 'manual'`, `cause: 'cyber'`, checked against its cited source, with dates and figures taken from the sources rather than the tab.

**Tests:** `/incident/cs1-0001/` contains "Squirrelly situation"; `/incident/cs1-0020/` points to `cs1-0018`; the scoreboard total equals the stats.json total; the Human row equals the count of cause cyber; a fixture incident titled `<script>alert(1)</script>` shows that text on its page and runs no script.

**Done when:** the build passes, the scoreboard matches stats.json, and the three cyber incidents render with their sources.

### Task T2.6 · Data, methodology and about pages

**Needs:** T2.2. **Ships:** the pages that make the data reusable and the credits complete.

**Files:** `src/content/pages/{data,methodology,about}.md`; `packages/schema/scripts/data-dictionary.ts` (`npm run docs:schema`, writing `src/content/generated/data-dictionary.md` from the zod schema's descriptions); tests `tests/e2e/content.spec.ts`.

**Data page:** downloads (outages.csv, outages.geojson); the licence in plain words (credit, non-commercial, share-alike, "changes made"); the data dictionary; the blank and "-" rule; retracted ids; a change log.

**Methodology page:** what counts as an incident (a power outage reported by a utility, news outlet or agency, with a date and a place); how candidates are found and read; what a person checks; how places are placed and how precise they are; archiving; corrections. Adapted from CS1's handbook, with credit.

**About page:** CyberSquirrel1's story and credits from the archive README: Space Rogue; Jericho; the idea from Josh Corman and Jericho's 2012 BruCON talk "Cyberwar: Not what we were expecting"; Mathew Harper, the last data collector. Then why the cyber row exists, how to send a tip, and contact details.

**Tests:** every download link returns 200 after the build; the data dictionary lists every Incident field; About contains "Space Rogue" and links the archive.org item.

**Done when:** the build passes and the licence and credit are one click from every page.

### Task T2.7 · Deploy and launch the archive site (Milestone 1)

**Needs:** T2.3–T2.6. **Ships:** the live site.

**Files:** `.github/workflows/deploy.yml` (on pushes to main that touch `packages/**`, `data/incidents/**` or `data/reference/**`, once a day at 05:41 UTC, and by hand: `npm ci`, `npm run build`, then the official GitHub Pages actions); `packages/site/public/robots.txt`; the Astro sitemap integration; `lighthouserc.json`; `docs/runbook.md` (deploy, roll back by reverting a commit, the monthly spot-check).

**Checks:** Lighthouse CI with accessibility at least 95 on `/` and `/scoreboard/`, and performance at least 80 on `/` (the map) and 90 on `/scoreboard/`; Playwright smoke tests against the deployed URL; the largest year file under 1 MB gzipped.

**Done when:** the public URL serves the map, scoreboard and pages, and CS1's monthly spot-check passes on three random incidents (find each on the map and open its sources). Set the custom domain once decision 1 is made.

## Phase 3 · Find new outages

### Task T3.1 · News sources and canonical links

**Needs:** T0.2. **Ships:** articles from GDELT and RSS feeds as one Article type, with a record of links already seen.

**Files:** `packages/pipeline/src/intake/{types,canonical,seen}.ts`; `src/intake/sources/{gdelt,rss}.ts`; `config/intake.json`; fixtures `test/fixtures/{gdelt-artlist.json,google-alert.xml}` (save one real response of each during the task); tests `test/intake-sources.test.ts`.

**Produces**

- `type Article = { url: string; canonical: string; title: string; published?: string; domain: string; language?: string; sourceCountry?: string; snippet?: string; via: 'gdelt' | 'rss' | 'tip' | 'lead' }`
- `type HttpGet = (url: string, init?: RequestInit) => Promise<Response>`; every request sends `User-Agent: OutageOps/0.1 (+<site URL>/about/)`
- `fetchGdelt(query: string, start: Date, end: Date, http: HttpGet, warn?: (message: string) => void): Promise<Article[]>`, calling `https://api.gdeltproject.org/api/v2/doc/doc` with `mode=ArtList`, `format=json`, `maxrecords=250` and the start and end date-times. A window that returns 250 is split in half until each part returns fewer or is 15 minutes long. A part that fails, or a 15-minute window still full, goes to `warn`; only total failure throws.
- `fetchFeed(url: string, http: HttpGet): Promise<Article[]>` for RSS or Atom, unwrapping Google Alerts links
- `http` is required (built in T3.1, not optional as first planned): it comes from `makeHttp`, which sends the User-Agent, keeps GDELT to one request every 5 seconds and retries politely, so no request can skip those
- `canonicalUrl(raw: string): string`: unwraps `google.com/url?…&url=`, lower-cases scheme and host, and drops the fragment, `utm_*`, `fbclid`, `gclid`, `ocid` and a trailing slash
- `loadSeen(dataDir: string): Promise<Set<string>>`: canonical links from incidents' sources, queue items and rejected logs

**config/intake.json:** GDELT queries, starting with `("power outage" OR blackout OR "without power" OR "power cut" OR "lost power")` for sources in the US and in Canada (decision 2); the Google Alerts feed URLs (create the alerts in your Google account, then Show options, Deliver to, RSS feed); a 1-hour window overlap. Check GDELT's field names against the saved response before writing the mapper (expect url, title, seendate, domain, language, sourcecountry).

**Tests**

- `canonicalUrl('https://www.google.com/url?rct=j&sa=t&url=http://www.wtvq.com/2016/11/01/x/&ct=ga')` → `http://www.wtvq.com/2016/11/01/x`; `?utm_source=a&id=7` keeps `id=7`
- `fetchGdelt` with a fake http: a window returning 250 is split, and the halves' 120 and 130 come back de-duplicated after 3 calls
- `fetchFeed` on the alert fixture: links unwrapped, `<b>` tags removed from titles, HTML entities decoded
- `loadSeen` finds one canonical from each of incidents, queue and rejected

**Done when:** `npm run intake -- --since 6h --dry-run --sources-only` prints article counts per source from live GDELT, and the footer credit adds "News search: GDELT Project" linked to gdeltproject.org.

### Task T3.2 · Pre-filter and syndicated copies

**Needs:** T3.1. **Ships:** cheap noise removal and grouping of identical stories before any model call.

**Files:** `src/intake/{prefilter,precluster}.ts`; `data/reference/intake-rules.json`; tests `test/intake-filter.test.ts`.

**Produces**

- `prefilter(a: Article, rules: IntakeRules): { keep: boolean; reason?: string }`
- `preclusterByTitle(articles: Article[]): Article[][]`: titles compared as word sets, lower-cased, without punctuation or outlet names; Jaccard similarity of at least 0.8 within 48 hours makes one group, earliest first

**Types:** `IntakeRules = { words?: Record<string, string>; drop: { pattern: string; reason: string }[] }`: case-insensitive regular expressions tested against the title. `words` (added in T3.2) are named word lists a pattern uses as `{{name}}`, so each rule's guard, the outage words that keep a headline whatever else it says, is written once.

**Rules:** drop only clear non-matches, because the model makes the real call. CS1's false friends (Squirrel Hill, Squirrel Girl, squirrel-named teams and breweries); TV and sports blackouts ("blackout rule", "blackout dates", "media blackout"); figurative power outages in sports; app and website outages with no electric cause; blackout curtains. Keep every non-English title for the model to judge.

**Tests:** kept: "Squirrel knocks out power to 3,000 in Topeka", "Storm leaves 40,000 without power in Maine", "Apagón deja sin luz a 500.000 usuarios". Dropped: "Squirrel Hill restaurant opens third location", "NFL ends TV blackout rule", "Team suffers offensive power outage in loss". Three copies of one wire headline from three sites within 6 hours make one group of three; two different headlines about one storm make two groups.

**Done when:** a day of live GDELT results is filtered as a quick read says it should be, and the drops and their reasons go into the run log.

### Task T3.3 · Spike: can the model read outage stories well enough? (throwaway)

**Needs:** T3.2. **Ships:** a decision, not code: model, prompt and expected accuracy.

Throwaway: it lives in `spikes/extraction/`, has no tests, and is archived after.

1. Pull 60 recent articles that pass the pre-filter: a mix of causes, at least 10 non-outages, at least 5 not in English, and at least 3 with vague or qualified numbers ("more than 4,000").
2. Label them by hand in `spikes/extraction/gold.csv` (url, is\_power\_outage, cause, agent, date, city, region, country, customers, duration\_min). An agent can draft the labels; you correct every row. About 45 minutes.
3. Run two prompt versions on claude-haiku-5-5 and claude-sonnet-5-5, with title only and with title plus article text.
4. Score each field and note tokens and cost per 100 articles.
5. Write `spikes/extraction/REPORT.md`: the score table, ten failure examples and the choice.

**Done when:** REPORT.md exists, AGENTS.md's decisions list names the model and prompt, and gold.csv has moved to `data/eval/gold.csv`. Gate: if is\_power\_outage precision is below 0.90, rework the prompt or the input before T3.4.

### Task T3.4 · The extractor

**Needs:** T3.3. **Ships:** `extractIncident` with an evaluation command.

**Files:** `src/intake/{extract,fetch-text,llm}.ts`; `src/intake/prompts/extract-v1.md`; `src/eval/extract-eval.ts` (`npm run eval:extract`); tests `test/extract.test.ts`. Dependencies named here: `@anthropic-ai/sdk`, `@mozilla/readability`, `linkedom`.

**Produces** (returning T0.2's `Extraction`)

- `fetchArticleText(url: string, http?: HttpGet): Promise<string | undefined>`: 10-second timeout, 2 MB cap, Readability text, undefined on failure or a paywall
- `extractIncident(input: { url: string; title: string; text?: string; published?: string }, llm: LlmClient, ref: Reference): Promise<Extraction>`
- `LlmClient = { extract(args: { system: string; user: string; schema: object; model: string }): Promise<{ json: unknown; usage: { input: number; output: number } }> }`, with `AnthropicLlm` (tool use, the schema as the tool's input schema) and `FakeLlm` for tests

**Prompt rules:** the outage date comes from the text, resolving "Tuesday" against the published date (date\_basis `text`), or else is the published date (`published`). Customers is the peak number affected as stated ("more than 4,000" → 4000; vague wording → null). Agent is one of agents.json's keys for the cause, or left out. Place only as written, never guessed. Cause `unknown` when the article doesn't say.

**Rules:** text cut to 12,000 characters; one retry on invalid JSON; an agent not in agents.json becomes `unidentified` for animals, or is dropped, with a flag; a per-run cap `maxArticlesPerRun` in config.

**Tests** (FakeLlm): valid JSON gives a parsed Extraction; invalid then valid takes one retry; invalid twice throws `ExtractionError` naming the url; agent "squirel" becomes `unidentified` with a flag; a 30,000-character text is sent as 12,000; no date in the text gives date\_basis `published`.

**Done when:** `npm run eval:extract` on `data/eval/gold.csv` prints per-field scores with is\_power\_outage precision at least 0.95, cause accuracy at least 0.85 on real outages, and city plus country right at least 0.90.

### Task T3.5 · Place, match and queue

**Needs:** T1.2, T3.4. **Ships:** `npm run intake` from feeds to queue files, safe to re-run.

**Files:** `src/intake/{cluster,duplicates,queue,run,published-index}.ts`; tests `test/intake-run.test.ts` with recorded fixtures and FakeLlm.

**Produces**

- `runIntake(opts: { since: Date; until: Date; dataDir: string; dryRun?: boolean; now?: Date }): Promise<RunReport>`, with `RunReport = { articles, fresh, prefiltered, groups, extracted, notOutage, queued, updated, errors: { url: string; message: string }[], tokens: { input: number; output: number } }`
- `clusterExtractions(items: Extracted[]): Cluster[]`: same cause, same GeoNames place (or the same city and country when unplaced) and dates within a day make one cluster; customers and duration take the maximum; every article is kept
- `findPossibleDuplicates(c: Cluster, index: PublishedIndex): string[]`: published incidents with the same cause within 50 km and 2 days
- `writeQueueItem(item: QueueItem, dataDir: string): Promise<'written' | 'updated' | 'exists'>`, with qid `q-` plus the first 10 hex of sha1(first canonical); an open queue item for the same cluster gains the new articles (`updated`)

**Types:** `Extracted = { article: Article; extraction: Extraction; geo: GeoResult }`; `Cluster = { articles: Article[]; extraction: Extraction; geo: GeoResult }`, the merged view; `PublishedIndex`, from `buildPublishedIndex(dataDir: string)`, answers `near(lat, lon, date, cause): string[]`.

**Flow:** sources, canonical links, skip seen, pre-filter, copy groups, article text, extraction, geocoding, clustering, duplicate check, queue. Non-outages go to `data/rejected/<YYYY-MM>.jsonl` with reason `model:not_outage`; every run appends a line to `data/runs/<YYYY-MM>.jsonl`.

**Tests**

- three syndicated copies plus a follow-up (4,000 then 6,500 customers) make one queue item with four articles and customers 6,500
- the same window run twice: the second run queues 0 and updates 0, and no file changes
- a non-outage writes a rejected line, and the next run skips it
- a candidate 20 km and one day from a published squirrel outage lists that incident in `possible_duplicates`
- an ambiguous place gets the flag `geocode_ambiguous`

**Done when:** `npm run intake -- --since 24h` against live sources writes queue files that pass `npm run validate`, and the run line shows the tokens used.

### Task T3.6 · Run it on a schedule

**Needs:** T3.5. **Ships:** intake every 6 hours on GitHub Actions, with visible health.

**Files:** `.github/workflows/intake.yml`; `docs/runbook.md` (secrets, re-enabling, costs); `lastIntakeRun` added to index.json in the T2.1 build; an `actionlint` step in CI.

**Workflow:** `cron: '23 */6 * * *'` plus `workflow_dispatch`; `concurrency: intake`; `permissions: contents: write`; cache `data/reference/geonames` by month and run `npm run geo:download` on a miss; `npm ci`; `npm run intake -- --since 7h` (a 1-hour overlap, safe because runs are idempotent); commit `data/queue`, `data/rejected` and `data/runs` as `outage-ops-bot`; `git pull --rebase` then push, up to three tries. Secret: `ANTHROPIC_API_KEY`.

**Budget:** `monthlyTokenBudget` in `config/intake.json`. A run that finds this month's tokens in `data/runs/` over budget skips extraction and logs why.

**Health:** the footer shows "Last intake run: \<time>" (refreshed by the daily deploy). The runbook says how to re-enable the workflow (Actions tab, the workflow, Enable workflow; or `gh workflow enable intake.yml`), because GitHub turns schedules off in public repos after 60 days without activity.

**Tests:** CI runs `npm run intake -- --since 1h --dry-run` with `OO_FAKE_SOURCES=1` (recorded fixtures, FakeLlm, no network); actionlint passes.

**Done when:** two scheduled runs have committed queue files and run lines, and a run with a wrong key fails visibly.

## Phase 4 · Review desk

### Task T4.1 · Review desk: queue, approve, reject

**Needs:** T3.5. **Ships:** a local app that clears the queue fast.

**Files:** `packages/review/server/{index,store}.ts` (Hono on Node at 127.0.0.1:4322); `packages/review/web/` (Vite and React: `QueueList.tsx`, `QueueCard.tsx`, `useKeys.ts`); tests `packages/review/test/store.test.ts`. Dependencies named here: `hono`, `@hono/node-server`, `react`, `react-dom`, `vite`.

**Produces**

- `GET /api/queue` → `QueueItem[]`, flagged items first, then newest; `GET /api/queue/:qid`
- `POST /api/queue/:qid/approve` with an `IncidentInput` (an Incident without id, status, origin and updated) → `{ id }`; 400 with the schema errors when invalid; 409 when the item is gone
- `POST /api/queue/:qid/reject` with `{ reason: 'not_outage' | 'duplicate' | 'not_enough_info' | 'out_of_scope' | 'other' }` → 204
- `store.approve(qid, input, reviewer): Promise<string>` and `store.reject(qid, reason, reviewer): Promise<void>`

**Rules:** every write goes to a temp file, then a rename. Approve writes `data/incidents/YYYY/MM/<id>.json` (id from `incidentId`) and deletes the queue file. Reject writes one line per article to `data/rejected/<YYYY-MM>.jsonl`. The reviewer is `git config user.name`. Keys: J and K for next and previous, A to approve, R then 1–5 to reject with a reason, O to open the first source, ? for help.

**On approve:** status `published`, `updated` set to now, `reviewed_by` set to the reviewer, and `origin` set to `tip` or `lead` when the first article came that way, otherwise `intake`.

**Card view:** each headline with publisher and date, the extracted fields, evidence quotes, flags and possible duplicates.

**Tests** (temp data dir): approve gives a valid incident file and removes the queue file; approve with cause "squirrel" returns 400 and leaves the queue file alone; reject writes a line with reason and reviewer; approving the same qid twice gives 409 the second time.

**Added for T5.2's gate** (2 December 2026, from the Phase 5 refinement; T5.2 needs four weeks of this):

- **A review log:** every decision appends one line to `data/reviews/<YYYY-MM>.jsonl` (temp file, then rename), defined by a zod schema in `packages/schema` and checked by `npm run validate`. A line holds `at`, `reviewer`, `qid`, `decision` (approve, merge or reject; T4.4 adds correct and retract), `id` (the incident written or merged into), `reason` (rejects), `seconds`, `via` (the first article's), `extractor`, the extraction's `confidence`, the geocode's confidence, the number of distinct domains among the articles, the number of possible duplicates, `flags`, and `changed`: the extracted fields the reviewer changed before approving, worked out on the server by comparing the IncidentInput with the queue item (empty: approved unchanged). No evidence quotes. The log is public in the repo, like `data/rejected`, and not shown on the site.
- **Time per item:** the client sends `seconds`, from the card being shown to the decision.
- **Bulk reject:** X marks cards; R then 1–5 rejects every marked card with one reason (`POST /api/queue/reject` with `{ qids, reason }`). Each card still gets its own rejected and review lines.
- **The extractor's version:** intake writes `extractor: { model, prompt }` on each queue item (optional in QueueItemSchema, so the backfill's items still validate), and the review log copies it, so the gate counts only items read by the current model and prompt.
- **News first:** the backfill's 291 items are all leads; the list shows news (GDELT and feeds) before tips and leads, and can be narrowed to one of them. Within each, flagged items first, then newest.

**Added from the Phase 5 check** (3 December 2026, after T4.1 was built; it lands as a T4.1 follow-up, before the first real review):

- **Facts, not counts, in the review log:** `articles` (`[{ url, title, published, via }]`, no quotes) instead of the number of distinct domains, and `near` (the ids of published incidents and the qids of open queue items, of any cause, within 50 km and 2 days when the decision is made, nearest first) instead of the number of possible duplicates. T5.2 counts copy groups and registrable domains itself, and a stored count can't be redone.
- **Every reading's extractor:** intake writes `extractors: [{ model, effort, prompt, prompt_sha256 }]` on each queue item, one entry per distinct setup that read one of its stories (the model that answered, fallback included; the SHA-256 of the system prompt as sent, so a prompt edited in place, or a changed agent list, shows). It replaces `extractor`; a merged item keeps the entries of both; the log copies them.
- **`changed` against the draft:** `draftIncident(item)` is the IncidentInput the desk fills in, the same draft auto-publishing would publish. `diffIncident(draft, approved)` names every top-level field that differs: for customers and duration_min a number, null and absent all differ; targets compare as a set; geo counts as changed only when the pin moved more than 10 km or the place became coarser than a city.
- **Time on the card** counts only while the card is selected and the tab visible, capped at 10 minutes (the server caps it too).
- **The reviewer** can't be empty or "auto", which is kept for machine-read records. The desk never shows, sorts or groups items by whether they'd qualify for auto-publishing, so the measurement stays blind.
- **Readers of the log** sort it by `at` and keep the last line per qid: two reviewers append to one month's file (`merge=union`).
- **Timestamps:** approve sets `updated` and a new optional field, `added` ("When the record was first published on the site"), to the same UTC date-time to the second. `added` never changes afterwards: merges, corrections and retractions set `updated` only. T5.1's feed orders and posts by it.
- **Order:** tips sort with news; leads last.
- **US regions** (from T4.2's list, since approve exists now and every US incident and queue item already passes): approve refuses a US incident whose region isn't a code in regions.json (an absent region is allowed), and `npm run validate` checks every US incident's region.
- Deferred to T5.6: a sixth reject reason, `source_gone`.

**Done when:** `npm run review` clears ten real queue items by keyboard alone.

### Task T4.2 · Review desk: edit, place, merge

**Needs:** T4.1. **Ships:** fixing a candidate without leaving the desk.

**Files:** `web/{EditForm,PinMap,Duplicates}.tsx`; new server routes; tests `test/merge.test.ts` and `web/EditForm.test.tsx` (Vitest with Testing Library).

**Produces**

- The edit form: dropdowns from causes, agents (filtered by cause) and targets; three-way inputs for customers and duration: a number, "not reported" (null) or "not checked" (absent)
- `PinMap`: MapLibre with a draggable pin; a drag sets `geo.precision = 'point'` and `geo.source = 'manual'`
- `GET /api/incidents/near?lat&lon&date&cause` → incidents within 50 km and 2 days, nearest first
- `POST /api/queue/:qid/merge` with `{ into: string }`: adds the item's articles as sources (de-duplicated by canonical link), keeps the larger customers and duration, sets `updated` and deletes the queue item

**Tests:** "not reported" saves null and "not checked" saves no field; a merge adds two new sources and keeps the existing sources' archive status; `near` returns the three fixture incidents nearest first.

**Added for T5.2's gate:** a merge goes in the review log (decision merge, with the id merged into); edits fill `changed`, and a dragged pin counts as a change to geo.

**Added from the Phase 5 check** (3 December 2026):

- A merge into a `cs1-*` incident is refused with a 409 that points to `data/overrides/`: `npm run migrate:cs1` regenerates those files, so a merged source would vanish at the next migration.
- The region is picked from regions.json's codes (PR, GU and VI are countries). `PUT /api/incidents/:id` refuses a US incident with any other region, as approve already does, and a pin drag never changes the region: T5.4 links DOE reports to incidents by state code.
- The edit form can change title, title_en, and each source's title, publisher and published date: non-English stories need title_en, and T5.6's archive-only leads arrive with a placeholder headline.
- Never copy OpenStreetMap values (OSM ids, substation names, voltages) into incident or queue files, and never snap a pin to an OSM feature; AGENTS.md says so. This keeps the CC BY-NC-SA data apart from T5.5's ODbL grid layer.
- Tests (a ruling, 3 December): `node:test` for the logic, kept in `.ts` files, and Playwright browser tests for the desk, as for the site, instead of Vitest and Testing Library; AGENTS.md has one test runner.

**Done when:** a candidate in the wrong town can be fixed by dragging the pin and approved, and a duplicate can be merged in two keystrokes.

### Task T4.1b · English for stories in other languages

**Needs:** T4.1, T4.2 and the T4.1 follow-ups, which all change the card. **Ships:** a reviewer who reads only English can review a story in any language. The owner asked for it on 3 December 2026 ("I only speak English, I cannot review a foreign language in the UI as presented"); 10 of the 266 waiting cards had no English then (Spanish, German, Indonesian, Chinese and others).

**Files:** `packages/schema/src/queue.ts`; `src/intake/prompts/extract-v2.md`; `src/intake/extract.ts`, `run.ts`, `cluster.ts`, `queue.ts`; `src/intake/translate.ts` (`npm run translate:queue`); `.github/workflows/intake.yml` (report_decided); the eval (`src/eval/extract-eval.ts`); `packages/review/shared/input.ts`, `server/store.ts` (near), `web/App.tsx`, `QueueCard.tsx`, `QueueList.tsx`, `Duplicates.tsx`, `api.ts`; `packages/site/src/lib/incident.ts` and the data dictionary (`npm run docs:schema`); `DATA_LICENSE.md`, `docs/DESIGN.md`, `AGENTS.md`, `docs/runbook.md`.

**Where the English goes, and what absent means:** absent is "not checked" and null is "checked, nothing to add", as everywhere in our data.

- A headline's English belongs to its article: `articles[].title_en` in the queue item, a string of 1 to 300 characters, or `null` when the headline is English. An item can join stories in several languages, and the card shows every headline. The article whose story was read gets it from its reading, and so does each copy (the precluster's group) whose headline has the read one's words (`titleWords`: "3,000" and "3000", GDELT's "high - school", title case and curly quotes match; a dropped apostrophe doesn't). Any other distinct headline in the copy group goes in the same reading call and gets its own English, so an item read by extract-v2 never has an unchecked headline.
- A quote's English is keyed by the quote, so it survives merges: `extraction.evidence_en`, optional, maps each of `evidence`'s quotes to its English, or to `null` when the quote is English. A quote with no key hasn't been checked. The schema refuses a key that isn't one of the quotes. Each English entry stays under 15 words, cut with `shortQuote` as the quotes are, and `npm run validate` checks it. `mergeExtractions` keeps the keys of the quotes it keeps.
- `draftIncident` copies `articles[0].title_en` into the incident's `title_en`, which the site shows, labelled "In English (machine translation)". The quotes' English stays in the queue, never on the site or in the review log.
- Licence: the English of a headline or a quote goes with the headline or quote. It belongs to its publisher, outside our licence: DATA_LICENSE.md, DESIGN.md and AGENTS.md say so, and the `title_en` describe() text changes with them.

**Intake:**

- The model answers a reading schema of its own: ExtractionSchema with `title_en: string | null` (required, null when the headline is English), `titles_en: [{ title, en: string | null }]` for the copy group's other distinct headlines it was given (one each, empty when there are none), and the evidence as pairs, `[{ quote, en: string | null }]`, so a quote and its English can't come apart. extractIncident cleans the pairs before any check: a blank quote goes with its English, the list is cut to three, and a blank English, or one equal to its quote, becomes null. A `title_en` that is blank, or the headline again (ignoring case, spaces and quote marks), becomes null; one over 300 characters is cut. Then it splits the answer into the stored extraction and the article's `title_en`. Nothing about the English fails a reading. A dropped translation is flagged `translation_dropped`, as extractIncident flags its other changes.
- The same reading writes both, with no extra call. The prompt becomes `extract-v2.md`: v1 with the English rule, and with VI, AS and MP named as countries of their own beside PR and GU. The change shows in each item's `extractors` as a new prompt and hash. T5.2's count of items read by the current setup hasn't started, so nothing restarts. CANNED and the tests' answers gain the new fields, or CI's fake intake run fails every story.
- The eval compares a v2 run with the saved v1 run, article by article (`--rescore`, `--failures`). It is accepted when no score drops by more than one article, every new failure is explained, and T3.4's precision gate (0.95) holds. It also counts, on the gold set's 5 non-English outages, a `title_en` and paired English for every non-English quote, and on the English rows none. It saves both fields in each answer and prints the prompt version. About $0.50; the owner's key and spend, as for every eval run.
- **The owner's decision (3 December 2026): extract-v2 accepted as it is.** Its eval passes every gate (precision 0.97, recall 1.00, cause 1.00, city + country 0.91, up from v1's 0.84), with the English of all 5 non-English outages. Against v1, agent is two articles down (a storm read as wind, a snake as unidentified), one more than this card's rule allows; the owner accepted that, as every card is checked at the desk anyway.

**What is waiting already:** `npm run translate:queue` fills only what is unchecked: each article without `title_en` and each quote without a key. It sends headlines and quotes only, never an article's text, and makes no model call for an item with nothing unchecked, so it can run any time. It adds its own setup (model, effort, prompt `translate-v1` and its hash) to the item's `extractors`, so T5.2 never counts an item it touched. Since a v2 reading leaves no headline unchecked, it only ever touches items read before v2, leads and items that joined a lead, which T5.2 leaves out already (their setup isn't the current one, or an article came as a lead): it never takes away an item T5.2 would count. It checks each changed item with QueueItemSchema and writes it with `stableJson` and `writeAtomic`. Each intake run calls it after reading, at most 50 items a run, so the waiting queue fills on its own and no person has to push queue files. Run by hand, it has its own steps in the runbook. Switch intake off first (the runbook's "Your own commits": a run that starts after your pull would change the same cards and fail its push), then pull, run it with the key handed to that one command, and push with `git pull --rebase -X no-renames`. On a conflict in a queue file, take main's side and run it again; never `git rm` a waiting card.

**Decided cards it changes:** filling English is a change to a queue file, so a card a reviewer decided meanwhile meets a modify/delete conflict, as an article intake added does. Keeping the decision is still right, and nothing is lost. intake.yml's report_decided calls such an item "changed by this run" and lists links only for articles the run added. In the runbook, News intake's "A reviewer's decisions" bullet says the run keeps the decision itself and warns, that the warning can come from English alone (its summary then lists no links, and nothing is lost), and that only an article the run added is then in no incident, queue file or rejected log. The Review desk's rebase advice says the stop can come from added English alone, that `git rm data/queue/<qid>.json` and `git rebase --continue` are still the step, and that only a `url` line added in `git log -p -1 origin/main -- data/queue/<qid>.json` is an article then lost.

**Desk:**

- Every headline and quote with English shows it, marked "machine-translated": the list row (the original in its title attribute), the card's heading, each article's headline and each quote.
- M's list shows an incident's `title_en` the same way (NearIncident gains it). Archive rows keep their titles: their date, place, cause and counts, already in English, are what a duplicate is judged by.
- T opens the first article whose headline has English through Google Translate's site proxy, in a new tab. The help overlay and the runbook say what it sends: the article's link, from the reviewer's browser, so to Google with their Google sign-in. They name O and the browser's own Translate as the alternative (Firefox translates on the device).
- The help overlay and the reject dialog say: "Can't read a card? J skips it; it stays in the queue. Don't reject it or mark it with X: a reject drops the outage and its links for good, and the desk can't undo it."

**Tests:**

- A non-English fixture read by FakeLlm gets its article's `title_en` and an `evidence_en` key for each quote. An English one gets `title_en: null` and null for each quote. An answer that repeats the headline, with other spaces or quote marks, as its English gets null.
- Answers with a blank quote, a fourth quote, a blank English entry or a 20-word quote are read on the first try, each pair kept together.
- A lead joined by a Spanish v2 story keeps its old quotes unchecked (no key), and translate:queue then fills them. translate:queue's second run makes no model call.
- A v2 reading of a copy group with "3,000" and "3000", or with GDELT's "high - school", gives `title_en` to every copy, and translate:queue makes no model call for that item.
- report_decided, run on a kept deletion where intake only filled English, says "changed by this run" and lists no links; one where it added an article lists that article.
- The schema refuses an `evidence_en` key that isn't a quote, and an English entry of 15 words or more.
- `draftIncident` copies `articles[0].title_en`.
- In the browser: the list row, the heading, the headlines, the quotes and M's list show the English with its label. T's popup has the translator's address with the encoded article link; requests to the translator are stopped in the test, so nothing leaves the machine.

**Done when:** the owner reviews three cards using only the English shown: the Spanish q-142495fa42 (LUMA's iguana at Corozal), q-1728fea011 (Ludwigsburg, with German and English stories mixed) and a Chinese card (q-417d1dac3f or q-c546d1cee6), or, for any of them decided by then, another waiting card in its language. **In service:** the first non-English card intake queues after the change shows its English without translate:queue having to fill it.

**Until it lands:** `docs/runbook.md` (Review desk, "A card in another language") says how to review such a card with what it already has in English, and how to undo a reject made by mistake.

### Task T4.3 · Publish and archive sources

**Needs:** T4.1. **Ships:** one command to publish, and a Wayback snapshot for every source.

**Files:** `packages/pipeline/src/archive/{wayback,run}.ts` (`npm run archive`); a root script `publish` (validate, build:data, commit `data/`, push); an archive step in intake.yml after intake; tests `test/wayback.test.ts`.

**Produces**

- `checkAvailability(url: string, http?: HttpGet): Promise<{ archived: boolean; snapshotUrl?: string }>`, using the Wayback availability API (confirm its current URL in archive.org's docs)
- `submitCapture(url: string, keys: IaKeys, http?: HttpGet): Promise<{ jobId: string }>`: POST to `https://web.archive.org/save` with the header `Authorization: LOW <access>:<secret>`
- `pollCapture(jobId: string, keys: IaKeys, http?: HttpGet): Promise<{ status: 'success' | 'pending' | 'error'; timestamp?: string; statusExt?: string }>`, reading `https://web.archive.org/save/status/<jobId>`
- `toArchiveStatus(r): 'Y' | 'B' | 'N'`: success → Y with `https://web.archive.org/web/<timestamp>/<url>`; `error:blocked` or `error:blocked-url` → B; anything else → N, tried again a week after its check (the owner's decisions below)
- `archivePending(dataDir: string, keys: IaKeys, opts: { maxPerRun: number }): Promise<ArchiveReport>`: sources not yet Y, B or E; at most 7 captures a minute; the run stops on archive.org's HTTP 429 (a site's own `error:too-many-requests` doesn't stop it: the owner's decisions below)

**Types:** `IaKeys = { access: string; secret: string }`; `ArchiveReport = { checked: number; saved: number; blocked: number; failed: number; stoppedEarly: boolean }`.

**Secrets:** `IA_ACCESS_KEY` and `IA_SECRET_KEY`, from archive.org/account/s3.php.

**Tests** (fake http and fake timers): success gives Y and the snapshot link; `error:blocked` gives B; archive.org's HTTP 429 stops the run and leaves the sources as they were, while a site's own `error:too-many-requests` gives that link N and holds off its site (the owner's decisions below); an N is due again a week after its check, not before, and a B or E a month after; captures are at least 8.6 seconds apart.

**Added (DESIGN.md, Link rot: "N retried weekly, B and E monthly"):** every try sets the source's `archive.checked`; B and E are tried again once `checked` is a month old, and N once it is a week old (the owner's decisions below).

**Added from the Phase 5 check** (3 December 2026; it replaces the archive step in intake.yml above):

- Archive results for `cs1-*` rows go to an overrides file that the migration applies (`data/overrides/archive.csv`); otherwise `npm run migrate:cs1` undoes every capture.
- Archiving runs in its own workflow, split the way T3.6 is: the job that runs npm gets a read-only token; the job that pushes runs no npm code and checks that only `sources[].archive` changed in existing incident files, plus the overrides file. intake.yml's commit job accepts only data/queue, data/rejected and data/runs, so it would refuse the archive changes.
- Archive writes never touch `updated` or `added`.
- `checkAvailability(url, http?, { timestamp? })` returns the capture's status and timestamp. Only a status-200 capture counts as saved; an error field, a 5xx or a timeout throws, so the caller tries again later (captures of 404s and redirects would otherwise show as saved, and T5.6 would mark live leads dead after one failed lookup).
- `publish` fetches and rebases before pushing (the bot pushes every 6 hours) and keeps a reviewer's deletion of a queue file on a modify/delete conflict, as intake's commit job does (cbbd50b). It stages the whole data/ folder, runs validate first, prints build:data's output with its warnings, and stops only on errors (T5.3's size check warns there; T5.4 adds data/official/).

**The owner's decisions (3 December 2026)**, on the questions the parent session's review of the build left to the owner (the lines above point here):

- An N, an answer about the page (gone, refused, too slow), waits a week: every N is tried again a week after its check, a new story's as well as an archive row's ("A week for all"). B and E wait a month. No answer about the page leaves the source due for the next run.
- A site's own `error:too-many-requests` skips that site, and the run carries on ("Skip that site, carry on"): that link gets N, so it waits a week, and the site's other links wait for the next run. Only archive.org's 429 and SPN2's limits on us (`error:user-session-limit`, the daily bandwidth) stop the run.
- The pace stays at 50 links a run, every 6 hours.

**Added after the review, as built** (3 December 2026: the parent session's review of the build):

- No answer (archive.org's 5xx or a timeout, a failed availability lookup, a capture still pending after 3 minutes, SPN2's own trouble such as `error:proxy-error`) leaves the source due and holds off its site for the rest of the run, so the three silent links in a row that stop a run are three sites.
- A success is a Y only when it is a capture of the story: SPN2's `original_url` is the page after redirects. That is the link itself (give or take its scheme, www., m., mobile., amp pages, tracking parameters), the link with a slug added, the same address on another host (twitter.com to x.com), a redirector link's target, or a page with a slug (a path segment of three words or more) holding two of the headline's words, not all of them the incident's place words (its city's and region's, or county, city…), or a slug of four words or more most of whose words are the headline's (a WordPress `/?p=<id>` link's permalink, a renamed slug, a one-word headline's renamed slug). A story that is gone redirects to the site's front page, a section, or a town's or a tag's page: their segments have one or two words, or three that are the place's (/west-palm-beach/, /tag/east-providence-police/), and a one-word headline's word proves nothing alone. So those, and any page without the headline's words in a slug, are N. A WordPress site that guesses a missing post's address (/slug/ to /slug-2/) can't be told from a renamed slug.
- `#!` links are never tried: their story is in the fragment, which the Wayback Machine drops, so the copy would be the front page.
- `publish` publishes data only: it stops on a branch that tracks another one (a card branch made from `origin/main` tracks main) and on commits that change anything outside `data/`, and it never commits a deleted incident file or a change to `data/raw/cs1/`.

**Changed after Archive #3 to #9** (5 to 8 December 2026: the same three links, refused by the availability API, stopped every run; fixed 9 to 13 December):

- A link archive.org refuses to look up (`upstream_error`, status_code=403) three times, with a control lookup of example.com working, is E (excluded), never captured, and tried again a month later. The control is asked at a run's first error answer and once for each refused link; when it fails too, lookups are broken for everyone, and the run writes nothing more, stops and exits 1.
- Silence is a network error, our timeout or a 5xx. An error archive.org answers with, a 4xx, Save Page Now's own errors and a capture still pending are no answer about the page, never silence. The first three silent links in a row with a new story among them only end the new stories.
- New stories first, with an older link after every four tried (the next one whose site isn't held off); `--turn` (the workflow's run number) shuffles each of the two, so links that never get an answer don't lead every run.
- The run fails when a key is missing or refused, when lookups are broken, or when no source got an answer and the run stopped early, met silence or tried ten or more.

**Done when:** a published test incident's source shows status Y with a working snapshot link after the next scheduled run.

### Task T4.4 · Corrections, retractions and tips (Milestone 2)

**Needs:** T4.2. **Ships:** public fixes to published data, and tips from readers.

**Files:** `web/EditPublished.tsx`; server `PUT /api/incidents/:id` and `POST /api/incidents/:id/retract`; `.github/ISSUE_TEMPLATE/outage-tip.yml`; `src/intake/tips.ts`; `retracted.json` in the T2.1 build; tests `test/tips.test.ts`, `test/retract.test.ts`.

**Produces**

- Corrections: find a published incident by id or title, edit and save (validated, `updated` set); git history is the audit trail
- `POST /api/incidents/:id/retract` with `{ reason: string }`: status `retracted` with `retraction_reason`; the build leaves it off the map and lists it in `/data/retracted.json` and on the Data page
- The tip form: source link (required), what happened, date and place
- `importTips(dataDir: string, gh: GitHubApi): Promise<number>`: open issues labelled `tip` become Articles with `via: 'tip'` and enter the normal intake; each gets the comment "Thanks, queued for review", the label `queued`, and is closed. An issue without a link gets a comment asking for one and stays open.

**Types:** `GitHubApi = { openIssues(label: string): Promise<Issue[]>; comment(n: number, body: string): Promise<void>; addLabel(n: number, label: string): Promise<void>; close(n: number): Promise<void> }`, backed by the REST API with the workflow's `GITHUB_TOKEN`; intake.yml gains `issues: write`.

**Tests:** a retracted incident is missing from `years/*.geojson` and present in retracted.json; an issue body with a link gives one Article with that canonical link; an issue body without a link gives no Article and one comment.

**Added for T5.1 and T5.2:** a retraction sets `updated` too, so the feed of published or updated incidents shows it. Corrections and retractions go in the review log (decision correct or retract, with the id and the changed fields or the reason): a fix after approval means the review missed something, and T5.2 should see it.

**Added from the Phase 5 check** (3 December 2026):

- Fixes to `cs1-*` rows go only through override lines in `data/overrides/` (2,570 of the 2,573 published incidents are archive rows; otherwise the next migration undoes them, this card's retraction included). The override lines gain a time column and `retract` and `merge_into` line types; the migration sets status, retraction_reason and updated from each row's newest line, and its output stays byte-identical. The existing 2 December lines get the time 2026-12-02.
- Correct and retract lines in the review log are required, with the incident's id, so T5.2 can join them to the approvals.

**Done when:** a test tip filed through the form reaches the queue on the next run, and a retraction disappears from the live map and appears on the Data page.

### Task T4.4b · A guard on the addresses intake fetches (small)

**Needs:** T4.4. **Ships:** intake never fetches from a private network. Found in T4.4's review (3 December 2026): a tip's link is a reader's choice, and GDELT's and the feeds' links are third parties'. Today a tip's link to an IP address, localhost or a local name counts as no link, and `--tips` runs only on GitHub, but a public name can point at a private address (`127.0.0.1.nip.io`), and `fetchArticleText` follows redirects.

**Files:** `src/intake/http.ts`, `src/intake/fetch-text.ts`; tests in `test/fetch-text.test.ts`.

**Produces:** every page fetch resolves its host itself and refuses loopback, private (RFC 1918 and fc00::/7), link-local (169.254/16, fe80::/10), CGNAT (100.64/10) and unspecified addresses, then connects to the address it checked (no second lookup), with `redirect: "manual"` and each hop checked the same way, at most 5 hops.

**Done when:** a link to `127.0.0.1.nip.io`, a redirect to `http://169.254.169.254/` and one to `http://10.0.0.1/` each read as no text, and a public page still reads.

## Phase 5 · Extras (refined with the owner, 3 December 2026)

**The owner's decisions (3 December 2026):**

- Evidence quotes stay in the queue files: in the repository, never on the site, and outside our licence (DATA_LICENSE.md).
- The review log is public, with reviewers' names.
- Eaton's rows: the animal rows only, as leads, on the owner's own reading. No letters to Eaton or to Space Rogue; open decision 8 is dropped.
- DOE's OE-417 reports: after Milestone 2, kept apart from our totals, on an off-by-default layer and an /official/ page.
- The power-grid layer: the US and Canada, served from GitHub Pages, off by default, with no labels.
- Posting: Bluesky, and only once the site's name is settled.
- T5.2's gate: at least 95% approved unchanged, over at least four weeks and 100 qualifying decisions.

**Defaults the owner can still change:** monthly pages for every month with an outage; our DOE links under CC BY-NC-SA 4.0 while DOE's files stay public domain; Eaton named on the methodology page only; Eaton leads at most 5 a day, and none while 20 or more items of open work wait; stubs of archive-only leads kept off git.

**Build order after Phase 4:**

- T5.3's size check comes first; it needs no owner input.
- T5.1 comes after T4.4.
- T5.2's read-only report comes after T4.2 and T4.4, while the first four weeks of reviews run.
- T5.4 comes after T4.4.
- T5.5 comes after T5.3, whose table sets its file budget.
- T5.6 comes after T4.2 and T4.3.

**What waits:**

- T5.1b waits for the site's name (open decision 1).
- T5.2b waits for T5.2's report to show the gate met, and then for the owner's answers.
- T5.3's scale-up waits for the size check's first warning.

**Built and In service:** each card is done in two steps. Built means its tests pass and it has had a dry run. In service means the real event has happened, and it is noted in the handoff.

### Task T5.1 · Feeds and monthly report

**Needs:** T2.5 and T4.4 (Milestone 2): the feed reads `added` and `updated` as Phase 4 now writes them. **Ships:** an Atom feed of the latest 100 new or changed outages at `/feed.xml`, and a page for each month at `/monthly/<YYYY-MM>/` with a CS1-style monthly line. Posting is T5.1b.

**Files:** `packages/pipeline/src/build/{stats,types,monthly}.ts` (`byMonth` in stats.json; `monthly.ts` exported as `@oo/pipeline/build/monthly`); `packages/site/src/lib/{feed,monthly}.ts`; `src/pages/feed.xml.ts`; `src/pages/monthly/{index,[month]}.astro`; in `src/layouts/Base.astro`, the feed's `<link rel="alternate" type="application/atom+xml">` and a footer link; a "Follow" section in `src/content/pages/data.md` (the feed and the monthly pages); on the scoreboard, a link to `/monthly/` and the coverage note in place of its hint; `added` and `updated` on two incidents in `tests/fixtures/data` (the `<script>` headline and the retraction); AGENTS.md (the feed's ids never change; the dev dependencies); tests `packages/pipeline/test/monthly.test.ts`, `packages/site/src/lib/{feed,monthly}.test.ts`, `packages/site/tests/e2e/feed.spec.ts`. Dev dependencies named here: `sax` and `@types/sax` (already installed through `@astrojs/sitemap`).

**Produces**

- `SiteStats.byMonth: MonthStats[]`, oldest first, counted by outage date; an incident with `date_precision: 'year'` counts only in `byYear`
- `monthLine(m: MonthStats): string` → `Nov '26: 312 outages; weather 140, equipment 61, animals 48 (squirrels 20); 23 countries`
- `ALL_CAUSES_FROM: string`: the date of the first line in `data/runs/` on main (T3.6's first run), as `YYYY-MM-DD`
- `monthView(month: string, stats: SiteStats, points: IncidentProps[], labels: Labels): MonthView`: everything a month page shows, from the month's year-file points
- `feedEntries(incidents: Incident[], limit = 100): Incident[]`: published and retracted incidents that have `updated`, newest first (a bare date counts as 00:00 UTC), then by id; merged ones never
- `atomFeed(entries: Incident[], opts: { site?: string; base: string; labels: Labels }): string`, with `entryId(id: string): string` (→ `tag:<FEED_TAG>:incident/<id>`) and `xmlText(s: string): string`, which escapes `& < > " '` and drops every character outside XML 1.0's Char (C0 controls other than tab, LF and CR; unpaired surrogates; U+FFFE and U+FFFF)

**Rules: the feed**

- `FEED_TAG` is a constant, set once: the site's host and the month the feed first ships (`<owner>.github.io,2027-01`). Ids never come from SITE_URL: a new domain (decision 1) changes the links, never the ids. Links are absolute, from SITE_URL and the base path; a local build without SITE_URL writes root-relative ones.
- Feed: id `tag:<FEED_TAG>:feed`; title "<SITE_NAME>: new and changed outages"; author SITE_NAME; a `self` link, and an `alternate` link to the home page; `rights` holds DATA_LICENSE.md's credit line and "Headlines belong to their publishers."; `updated` is the newest entry's, never the build time.
- Entry:
  - The title is the headline. The summary is the incident page's facts in its words (`incidentView`): date, place, cause and agent, customers and duration ("Not reported" and "Not checked" kept apart), fire and deaths when recorded, the first source's publisher, and the English headline when there is one. Both are type text.
  - Links: `alternate` to `/incident/<id>/`, and `related` to the first source when it has a link. `category` is the cause.
  - `published` comes from `added` (left out without it) and `updated` from `updated`, in UTC to the second (`2026-12-03T14:05:09Z`); a bare date becomes `T00:00:00Z`.
  - Nothing else from the record: no `reviewed_by`, notes or coordinates.
- A correction or merge brings the incident back to the top under its id. A retraction reads "Retracted: <headline>", with the summary "Retracted <date>: <reason>".
- `<feed` starts within the first 512 bytes: Pages serves `.xml` as `application/xml`, which the validator then only warns about.

**Rules: the monthly pages**

- A page for every month with an outage, archive months included (default). `/monthly/` lists every month's line, newest first, under year headings, each linking to its page.
- A month page's heading is the month in full ("July 2017"). It shows:
  - its line, and "As of <asOf>" ("So far, as of <asOf>" in asOf's own month);
  - every cause with outages and its count, most first, and the 5 commonest animals and countries;
  - the month's outages in date order (date, title, place, cause, customers);
  - "Show on the map" (`?from=<first day>&to=<last day>`), and links to the previous and next months that have pages.
- A month with fewer than 5 outages skips the counts.
- Coverage note (default wording): every month that begins before `ALL_CAUSES_FROM`, the top of `/monthly/` and the scoreboard say "Before <date>, only animal outages and confirmed cyberattacks were collected; other causes here are incomplete.", with `ALL_CAUSES_FROM` in words ("4 December 2026") as the date.
- The line:
  - The month is `Mon 'YY`, from a fixed list of names (Sep, not en-GB's "Sept"); "1 outage" and "1 country".
  - The three causes with the most outages (ties in CAUSES order), then animals and cyberattacks if they have outages and aren't among the three. Never a zero count.
  - Cause words: animals, weather, equipment, vehicles, planned, demand, vandalism, cyberattacks, other causes, cause unknown; "(squirrels N)" follows animals when N > 0.

**Types:** `MonthStats = { month: string; total: number; byCause: Record<Cause, number>; squirrels: number; countries: number }`, with `month` as `YYYY-MM`.

**Tests**

- `feedEntries`: newest `updated` first, ties by id; merged incidents and archive rows without `updated` left out; a limit of 2 keeps the newest two
- the feed parses with `sax` (strict, with namespaces), which catches a raw `<` or `&`, mismatched tags and unbound prefixes; sax lets the rest through, so the string is also checked: one root element, no character outside XML 1.0's Char, no entity references but `amp`, `lt`, `gt`, `quot`, `apos` and numeric ones, no duplicate attributes
- the feed has one id, title, updated and author, and a self link; every entry has one id, title and updated, and an alternate link; ids are unique, dates are RFC 3339 with an upper-case T and a Z, every link is absolute, and `<feed` is within the first 512 bytes
- the titles `<script>alert(1)</script>` and `A & "B"` appear only escaped; U+0001 and U+FFFE are dropped; a Cyrillic title with emoji and a 273-character title come through whole
- `entryId('cs1-0001')` equals its pinned string; SITE_URL `https://a.example/x/` and `https://b.example/` give the same ids and different links; two builds write identical bytes; a retraction reads "Retracted: …" with its reason
- `byMonth`: each year's months add up to its `byYear` total; a year-precision incident is in no month, a month-precision one is in its month
- `monthLine`: the example above; May 1937's one jellyfish gives `May '37: 1 outage; animals 1; 1 country`; animals in fourth place still appear; cyberattacks appear when there are any, never as 0; September reads `Sep`
- `monthView`: the coverage note shows on the month `ALL_CAUSES_FROM` falls in and every month before it, never after; 4 outages give no counts and 5 do; previous and next skip months without outages; "So far" only in asOf's month
- browser tests, `@smoke`: `/feed.xml` is served, parses, has `<feed` within 512 bytes, and its first entry's link opens; the home page, the scoreboard and `/monthly/` link the feed in their heads (read from the HTML, so no map loads); `/monthly/` lists every month in stats.json
- browser tests, `@fixture`: `/monthly/2017-01/` reads `Jan '17: 5 outages; animals 5 (squirrels 4); 1 country`, lists five outages and shows the coverage note; `/monthly/2014-05/` shows the `<script>` headline as text; the feed holds "Retracted: Squirrel blamed for TV blackout"

**Done when:**

- **Built:** the tests pass, and `npm run build` on the real data gives a page for every month in stats.json, whose totals add up to its total; on 3 December 2026's data, `/monthly/2017-07/` reads `Jul '17: 79 outages; animals 79 (squirrels 25); 9 countries`.
- **In service:** after the first deploy, the live feed passes the W3C Feed Validator with at most warnings (NonSpecificMediaType is expected) and opens in a feed reader, and the next approval tops it after its deploy; noted in the handoff.

**Where this departs from the card (as built):**

- `FEED_TAG` is `agelston91.github.io,2026-12`: the feed first ships in December 2026, not the example's January 2027.
- `ALL_CAUSES_FROM` is `2026-12-03`, the date of the first line in `data/runs/` on main (19:14:33 UTC), as the rule says; the card's "4 December 2026" was only its example of the wording.
- `monthView` takes an optional `base` (as `incidentView` does), and `monthPoints(points, incidents)` drops year-only incidents from the year files' points, so a month's list matches its `byMonth` count (the site fixtures hold one, 20170101-5b9e2d, so the browser test of January 2017 catches a list that includes it). It also carries each point's `date_precision`: an outage known only to its month reads "March 2020", as its page does, after the dated ones. `monthIndex(stats)` builds `/monthly/`.
- A retracted entry has no `related` link: its page, retracted.json and the Data page show none of its sources, and a retraction may be a hoax's. The summary's English headline reads "In English (machine translation):", as the incident page does.
- `src/lib/site.ts` reads `import.meta.env?.PUBLIC_REPO_URL`, as `url.ts` already did, so the feed's tests can load it under plain Node.
- The footer also links `/monthly/`.

### Task T5.1b · Post new outages to Bluesky (after the site's name)

**Needs:** T5.1; the site's name (open decision 1), which the account carries: nothing is created or built before it is settled; the account and its secrets (owner actions). **Ships:** after each deploy, new outages and each month's line posted to the site's bot-labelled Bluesky account, at most 5 a day and never twice.

**Files:** `packages/pipeline/src/post/{plan,text,bluesky,send}.ts` (`npm run post`); `config/posting.json`; `.github/workflows/post.yml`; the account linked from `src/content/pages/{about,data}.md`; `docs/runbook.md` ("Posting": switching it on and off, the label step, what a 401 means); AGENTS.md; tests `packages/pipeline/test/post.test.ts`.

**Produces**

- `planPosts(incidents: Incident[], ref: Reference, opts: { now: Date; siteUrl: string }): PlannedPost[]`, in this order:
  - a reply, "Retracted: <reason>", for each incident retracted in the last 30 days (by `updated`);
  - the previous month's line (`monthLine`) with its page's link, from the 7th of the month;
  - each published incident a person approved (`reviewed_by` set and not `auto`), `added` in the last 3 days, whose outage is at most 7 days before `added`, oldest `added` first (default).
- `postText(i: Incident, pageUrl: string, ref: Reference): { text: string; facets: Facet[] }`: "Squirrel · Topeka, KS, US · 3 Dec 2026 · 3,000 customers" (customers only when a number), then the headline (`title_en` when there is one), then our page's link. At most 300 graphemes: the headline is cut with "…", never the link. Facets use UTF-8 byte offsets; dates use `monthLine`'s month names.
- `sendPlan(plan: PlannedPost[], client: PostClient, opts: { now: Date; dailyCap: number; siteUrl: string }): Promise<SendReport>`: checks the plan, skips what is already posted and posts the rest within the cap. It is in `send.ts`, which imports only `node:` modules and `bluesky.ts` (itself only `node:` modules), so the send job runs it without `npm ci`.
- `PostClient = { recent(since: Date): Promise<RecentPost[]>; post(record: PostRecord): Promise<{ uri: string; cid: string }> }`, with `BlueskyClient` and `FakeClient`. `BlueskyClient` makes one `com.atproto.server.createSession` per run with the app password, reads with `com.atproto.repo.listRecords` (`app.bsky.feed.post`, `limit=100`, following the cursor) and posts with `com.atproto.repo.createRecord`; its `labelBot()` adds the `bot` self-label to the profile record and keeps the record's other fields.

**Rules**

- Nothing is committed back: what has been posted is read from the account's posts of the last 30 days. An entry whose page (its `incident/<id>/` or `monthly/<YYYY-MM>/` path, on any host) a post already links is skipped; a reply goes only under the post that links its incident, once.
- At most `dailyCap` posts in a UTC day, counting the day's earlier posts and replies.
- `send` refuses the whole plan if a link or card leaves `siteUrl`, a text is over 300 graphemes, a facet misses its link, or a record holds anything but text, facets, embed, reply and createdAt.
- Posts link only to our own pages. Every post but a reply carries an `app.bsky.embed.external` card for its page: URL, title and description, no thumbnail. The text is factual: no jokes, no hashtags, nothing in CyberSquirrel1's name or persona.
- Incidents with `reviewed_by: 'auto'` wait until a person confirms them (default); since `added` never moves, one confirmed more than 3 days after `added` is never posted.
- Failures: a 401 fails the job and nothing more is posted; a 429 ends the run; any other error skips that post until the next run. Posting never holds a deploy.

**Workflow** (`post.yml`)

- `workflow_run` on Deploy (`completed`, `branches: [main]`) and `workflow_dispatch`. It runs only when the whole Deploy run succeeded: a red smoke test or Lighthouse check holds posts until the next green deploy (the daily one at the latest), and outages past their 3 days drop out.
- `concurrency: post`; `permissions: contents: read`; both jobs check out the deployed commit (`workflow_run.head_sha`).
- Split like T3.6: `plan` runs `npm ci` and `npm run post -- --plan --out plan.json` with no secrets, and uploads the plan; `send` runs no npm code, only `node packages/pipeline/src/post/send.ts plan.json`, with the secrets `BLUESKY_HANDLE` and `BLUESKY_APP_PASSWORD`.
- `config/posting.json` is `{ "enabled": false, "dailyCap": 5, "siteUrl": "https://<the site>/" }`. While posting is off or a secret is missing, `send` says so and exits 0.
- `workflow_dispatch` with `label: true` runs `labelBot()` instead of posting.

**Account:** named after the site; the `bot` self-label; a bio saying it is automated, that outages are found with an AI model's help and checked by a person, and that it isn't CyberSquirrel1, with a link to the site. The About and Data pages link it, without `rel="me"` (that verifies only on Mastodon).

**Types:** `PlannedPost = { key: string; text: string; facets: Facet[]; embed?: External; replyTo?: string }`, where `key` names what is posted (`incident/<id>/`, `monthly/<YYYY-MM>/` or `reply:incident/<id>/`) and a reply's `replyTo` is its incident's path; `RecentPost = { uri: string; cid: string; createdAt: string; links: string[]; replyTo?: string }`; `SendReport = { posted: string[]; skipped: { key: string; why: string }[]; stoppedEarly: boolean }`.

**Tests** (FakeClient, fake clock)

- a fresh approval is posted once, with a card for its page, and the next run posts nothing
- backfill (an outage a year before `added`), changes to old incidents and `reviewed_by: 'auto'` incidents are never posted
- the sixth post of a UTC day waits for the next day
- a 400-grapheme headline is cut, the link stays whole, and byte offsets are right after emoji
- a plan with a link or card on another host is refused whole
- a 401 posts nothing and fails the run; a 429 stops it
- a retracted, already-posted incident gets one reply, and the next run adds none
- the month's line: nothing on the 6th, then posted once from the 7th

**Done when:**

- **Built:** the tests pass, and `npm run post -- --plan --now <YYYY-MM>-07T06:00:00Z` on the real data prints the previous month's line and the outages it would post.
- **In service:** a real approved outage is posted once after its deploy, the next deploy posts nothing new, and the month's line goes out on the 7th; noted in the handoff.

**Where this departs from the card (as built, 27 December 2026):**

- The account link is in `about.astro` and `data.astro`, not the card's `about.md` and `data.md`, as Markdown can't read the config. `config/posting.json` also has `"handle": ""`: the About and Data pages link the account (`https://bsky.app/profile/<handle>`, no `rel="me"`) only once it is set, through `blueskyAccount` in `packages/site/src/lib/posting.ts`; the site finds the file through `sitePaths().postingConfig` (`OO_POSTING_CONFIG`, so the test build has a handle and the real one has none). Its `siteUrl` is intake's, which a test checks, since `send.ts` can't import the intake config's loader.
- A post's text is the header, the headline and the link, one to a line. An outage's card has the headline as its title and the header as its description; the month's card has the month in full ("December 2026") and its line.
- `planPosts` takes links and control characters out of a retraction's reason, a headline and its card (`cleanText`), and drops alone, through `onDrop`, any entry that would still fail `checkPlan`, which would otherwise refuse the whole plan for that entry's days. The tests check the real config's shape and site, never its values, so the owner's switch-on pull request keeps CI green.
- From the review: a 429 while reading the account's posts stops the run and passes; a post whose answer never came (a 5xx, a timeout) counts toward the day's cap; a reply goes under the oldest post that links its incident, and not if any of them has one; `labelBot` makes a profile only on `RecordNotFound`, with `swapRecord: null`; `--now` needs its time zone; post.yml runs by hand only on `main`. `npm run post` without `--plan` says that posting is the send job's and exits 1.
- `send` also refuses a key planned twice, a control character in a text, and a card with more than its link, a title and a description. A test pins that `send.ts` and `bluesky.ts` import only `node:` modules.
- AGENTS.md's command table entry for `npm run post` waits for the owner's yes (the patch is in the session notes, `agents-md-post.patch`).
- Built: on the real data, `npm run post -- --plan --now 2027-01-07T06:00:00Z` plans 0 posts: no published outage is dated December 2026 (nothing was reviewed after 3 December), so there is no December line, and nothing was approved in the 3 days before. `--now 2026-12-07T06:00:00Z` plans November's line, "Nov '26: 1 outage; animals 1; 1 country", and `--now 2026-12-04T06:00:00Z` none of the 24 leads approved on 3 December (all backfill).

### Task T5.2 · Auto-publish gate

**Needs:** Phase 4 (T4.1–T4.4): the review log from the first real review, with its merge, correct and retract lines. **Ships:** `npm run gate:auto`, a read-only report from the review log and the eval. It says whether machine-read items could skip a person, which conditions still stop them, and how much review time is at stake. It publishes nothing; what happens once it is met is T5.2b.

**Files:** `packages/pipeline/src/gate/{sources,eligible,report}.ts` (`npm run gate:auto`); `data/reference/domains.json`; `src/intake/extract.ts` (`currentExtractor`); `src/intake/config.ts` and `config/intake.json` (a `gate` block); `packages/schema/src/eval.ts` (`ScoreLineSchema`); `src/eval/extract-eval.ts` (appends to `data/eval/scores.jsonl`); `src/validate.ts`; `.gitattributes` (`data/eval/scores.jsonl merge=union`); tests `packages/pipeline/test/gate.test.ts`; `docs/runbook.md` ("Auto-publish gate": reading the report, running it monthly with the spot-check, the eval after any change of setup or gold.csv, and the `--sample 20` re-check when it is first met); AGENTS.md's command table.

**Produces**

- `currentExtractor(config: IntakeConfig, ref: Reference): Extractor`: model and effort from config, `prompt: PROMPT_VERSION`, `prompt_sha256: promptSha256(ref)`
- `registrableDomain(url: string, suffixes: Set<string>): string`: the host without `www.`, cut to its last two labels, or three under a two-part suffix (co.uk, com.au…)
- `independentSources(articles: NonNullable<ReviewLine['articles']>, d: Domains): number`
- `eligibility(f: GateFacts, setup: Extractor, d: Domains): { eligible: boolean; reasons: string[] }`, the reasons being the rules failed (`setup`, `lead`, `confidence`, `geocode`, `flags`, `near`, `sources`, `cause`, `deaths`, `date`, `precision`). T5.2b uses the same test.
- `wilsonLower(k: number, n: number): number`: the 95% Wilson lower bound
- `gateReport(dataDir: string, config = loadIntakeConfig()): Promise<GateReport>`
- `npm run gate:auto [-- --data-dir <dir>] [--sample <n>]` prints Markdown: the four conditions, each pass or FAIL (as `eval:extract` prints its gates), then the figures. It exits 0 only when the gate is met. `--sample 20` also lists 20 eligible unchanged approvals at random, for a re-check against their sources.

**Rules**

- **Read-only:** it reads `data/reviews/`, the incident files, `data/eval/`, the reference lists and the config; no writes, no network, no model calls. It covers decided items only and never says whether an open queue item would qualify, so the desk stays blind (T4.1).
- **Lines:** every line of `data/reviews/*.jsonl`, sorted by `at` (ties by the line's text), keeping the last line per qid. Lines with the decisions `link` and `dismiss` (T5.4's DOE decisions, which have no qid) are skipped. A line that fails `ReviewLineSchema`, or an id with no incident file, stops the report, naming file and line.
- **Counted:** an approve, reject or merge that has `extractors`, every entry equal to `currentExtractor`, and no article that came as a lead. A new model, effort or prompt, or an edit to the lists the prompt is filled with (causes, agents, targets), starts the count again.
- **Eligible:** a counted decision with all of:
  - confidence ≥ 0.9, geocode `high` and no flags;
  - `near` empty;
  - at least 2 independent sources;
  - cause neither `cyber` nor `vandalism`, no deaths, a date, and geo at city or point precision. These four come from the incident file when neither the approval nor a later correction changed that field (`geo` for precision); otherwise (a reject, a merge, a changed field) the rule counts as passed.
- **Independent sources:** the articles are grouped with `preclusterByTitle` (each article's domain from its link), and headlines with the same `titleWords` share a group however short. A group is one source when one of its registrable domains hasn't been counted yet; then all its domains count as seen. Domains on the platform list in `domains.json` never count (to start: youtube.com, yahoo.com, msn.com, newsbreak.com, ground.news, google.com, wisevoter.com, ssbcrack.com), and neither do links that came as tips.
- **Unchanged:** an approve is unchanged when
  - its `changed` names nothing but title, title_en, species, holiday, notes and sources;
  - its incident still lists every article link of its line that isn't on a platform, so a tidied headline or publisher doesn't count;
  - within 90 days of it (default), no correct line for its id names any other field, and no retract line names its id.

  A reject or a merge is never unchanged.
- **Gate met** when all four hold, with the owner's bar from `gate` in `config/intake.json`:
  - the newest `data/eval/scores.jsonl` line for the current setup and the current gold.csv has outage precision (tp ÷ (tp + fp)) of at least 0.95;
  - the first and last eligible decisions are at least 28 days apart;
  - there are at least 100 eligible decisions;
  - at least 95% of them are unchanged.
- **Also reported:**
  - the unchanged rate's Wilson 95% lower bound, and the rate over the last 100 eligible decisions;
  - the unchanged rate at confidence 0.90–0.94 and 0.95–1.00, and for every counted decision at 0.9 or more whatever the other rules;
  - per reviewer: eligible decisions, unchanged rate, and approvals made in under 5 seconds;
  - how often each field changed in eligible approvals, the reject reasons, the duplicates the check missed (eligible merges and `duplicate` rejects), and the approvals corrected or retracted within 90 days;
  - live outage precision among eligible decisions (1 − `not_outage` rejects ÷ eligible decisions), on its own line next to the eval's (default);
  - seconds per decision, median and 90th percentile, for counted and for eligible decisions;
  - review minutes per day with decisions (all decisions), the eligible share, and the eligible decisions' minutes per day: the most auto-publishing could save.
- **Scores:** `npm run eval:extract` on the whole default gold.csv appends one line to `data/eval/scores.jsonl`: the setup, gold.csv's SHA-256 and the counts, never answers or quotes. `--rescore` and `--gold` runs append nothing. `npm run validate` checks the lines.

**Types**

- `Domains = { platforms: Set<string>; suffixes: Set<string> }`, from `data/reference/domains.json` (`{ "platforms": [...], "suffixes": [...] }`)
- `GateFacts = Pick<ReviewLine, 'extractors' | 'articles' | 'confidence' | 'geocode' | 'flags' | 'near'> & { cause?: Cause; deaths?: number; date?: string; precision?: Precision }`: one of the last four left out counts as passing
- `GateBar = { minDays: number; minEligible: number; minRate: number; minEvalPrecision: number }`: 28, 100, 0.95 and 0.95
- `ScoreLine = { at: string; extractor: Extractor; gold_sha256: string; n: number; tp: number; fp: number; fn: number; tn: number }` (a strict zod object)
- `GateReport = { setup: Extractor; from?: string; to?: string; counted: number; eligible: { n: number; unchanged: number; rate: number; lower95: number; last100?: number }; byConfidence: Record<string, { n: number; unchanged: number }>; byReviewer: Record<string, { n: number; unchanged: number; under5s: number }>; changedFields: Record<string, number>; rejects: Record<string, number>; missedDuplicates: number; fixedLater: number; livePrecision?: number; evalPrecision?: number; seconds: { median: number; p90: number; eligibleMedian: number; eligibleP90: number }; minutesPerDay: number; eligibleShare: number; eligibleMinutesPerDay: number; met: boolean; unmet: string[] }`

**Tests** (node:test, temporary data folders, no network)

- Sources:
  - one wire headline on three sites plus its YouTube copy → 1; the live Reno item (2news.com, its YouTube copy and a wisevoter.com rewrite) → 1;
  - two outlets' own headlines → 2; two headlines from one outlet → 1; the same four-word headline on two sites → 1;
  - `news.ssbcrack.com` alone → 0; a tip's link beside one news article from another outlet → 1;
  - `registrableDomain`: `https://www.bbc.co.uk/news/x` → bbc.co.uk; `https://news.yahoo.com/x` → yahoo.com.
- Eligibility: each rule failing alone gives its reason: confidence 0.89, geocode medium, the flag `headline_only`, one id in `near`, one source, cause `cyber`, deaths 1, a lead article, an `extractors` entry from a fallback model.
- Facts from the incident: an approval whose incident is `vandalism`, with cause unchanged, isn't eligible; one where the reviewer changed the cause to `vandalism` is eligible and changed; a reject whose logged facts pass is eligible.
- Unchanged: `changed: ['title']` is unchanged, and so is `['sources']` after a publisher was tidied; a non-platform source missing from the incident, `['customers']`, a reject and a merge aren't. A correction naming `cause` 30 days later makes the approval changed, one 120 days later doesn't, and a retraction within 90 days does.
- The gate:
  - 100 eligible decisions over 30 days, 95 unchanged, eval precision 0.97 → met, with a lower bound of 0.89;
  - 99 eligible, 27 days, 94 unchanged, a scores line for another setup, or one for an older gold.csv → unmet, naming that condition;
  - lines read by another model, or with another prompt hash, aren't counted.
- Only the last line per qid counts, and shuffled lines give the same report; a line that fails the schema stops it, naming file and line.
- Scores: a scored run appends one line with the setup, gold.csv's hash and the counts, and no answers; `--rescore` appends none.

**Done when:**

- **Built:** the tests pass, and the CLI on a temporary folder of 100 fixture decisions prints every condition as pass and exits 0, then, with one decision fewer, prints FAIL on that condition and exits 1.
- **In service:** with a scores line for the current setup committed by the owner, `npm run gate:auto` on the real data prints its report (unmet at first), the runbook says how to read it, and the handoff records the first figures. The first report that says met goes to the owner, with a re-check of `--sample 20`, for T5.2b's questions.

**Where this departs from the card (as built):**

- Built and tested on fixtures. The real report waits for the owner's first real review, which needs #15 on main: running `npm run gate:auto` on the real log and recording its first figures is an In-service step. On 4 December 2026's log it counts 0 of 25 decisions: all are 2020–2026 backfill picks (via lead, no extractors), so none was read by the current setup; it says unmet.
- `gate` in the config schema is optional, with `GATE_DEFAULTS` (28, 100, 0.95, 0.95) when left out, so configs written before it still load; `config/intake.json` sets it.
- A line without confidence, geocode, flags or near fails that rule rather than passing it. The date rule passes a date known to the day: a month or year only fails it. Counted decisions also leave out a line whose own `via` is `lead`.
- T5.4's `link` and `dismiss` lines are skipped before the schema is checked, since `ReviewLineSchema` doesn't know them yet.
- "Fields changed" counts an eligible approval's own `changed` and the fields of corrections within 90 days, each once per approval. `byConfidence` is keyed `0.90–0.94`, `0.95–1.00` and `all ≥ 0.90`.
- `GateReport` also carries `bar`, `days`, `decisions`, `evalAt` and `eligibleUnchanged`, the list `--sample` picks from.
- An eval run with `--model` records that model in its scores line, with the config's effort and the current prompt.
- A scores line also holds `valid`, and `eval:extract` records one only when every gold article got a valid reading and every answer came from the setup's own model, from the default texts, with no `--gold` or `--rescore` (`scoreToRecord`); otherwise it says why. A failed reading counts as no outage, so a partial run could only flatter precision. The gate reads only lines where `valid` equals `n`.
- Sources: aol.com, el-balad.com, thecooldown.com, youtu.be and Yahoo's .co.uk and .co.jp sites are platforms too (all seen in the real queue). Two copy groups also join when one headline's 5 words or more are all in the other's (a copy that gained a tail).
- Minutes per day count days with approve, reject or merge lines and those lines' seconds. An approval whose incident isn't published now (retracted later, at any time) didn't stand. `--sample` is seeded from the eligible qids (or `--seed`), prints its seed and lists by date. Intake's reader is built from `currentExtractor` with the answering model.

### Task T5.2b · Qualifying items (only once T5.2 is met and the owner has chosen)

**Needs:** T5.3; T5.2's report met on the real data, and the owner's re-check of its `--sample 20`; the owner's answers, asked then, to how qualifying items reach the map and how the site shows them (DESIGN.md open decision 5). **Ships:** the path the owner chooses, built to these rules.

**Files:** `packages/pipeline/src/gate/release.ts`, using the desk's `draftIncident` and `near` rule (moved where the desk and a scheduled run can both import them); `config/intake.json` (`autoPublish: { enabled, since, maxPerRun }`); `src/intake/config.ts` (the `autoPublish` block: the config is a strict object); `src/gate/report.ts` (lines by `auto` never counted; from `since`, only the blind sample's eligible decisions; machine-read incidents fixed within 90 days on their own line); `src/workload.ts` (machine-read incidents waiting for a person, as one of `openWork`'s lists); tests `test/release.test.ts` and `test/gate.test.ts`; then the chosen path's own files.

**Produces**

- `inBlindSample(qid: string): boolean`: true when the qid's last two hex digits, read as a number, divide by 5: about 1 in 5 (default)
- `qualifying(dataDir: string, now: Date, config?: IntakeConfig): Promise<QueueItem[]>`: the open queue items that pass `eligibility` with every fact taken from `draftIncident(item)` and `near` worked out at that moment, leaving out the blind sample, at most `maxPerRun` (default 5). It returns none unless `autoPublish.enabled` is true and `gateReport` is met at that moment, and none while `openWork(dataDir)`'s total, the desk's one count across every list (T5.6; whichever of T5.2b, T5.4 and T5.6 comes first builds it), is 20 or more.

**Rules:**

- Every run checks the gate first and takes nothing while it is unmet. Cyber, vandalism and deaths never qualify (T5.2's test).
- **Blind sample** (default): a qualifying item in the sample stays in the normal list, looking like any other card. From `autoPublish.since`, T5.2 counts only eligible decisions in the sample.
- **One log:** a machine publication is an `approve` line with reviewer `auto`, `changed: []` and no seconds; a person's check of it is a `correct` line (`changed: []` when it stands) or a `retract` line. T5.2 never counts lines by `auto` as decisions, and reports machine-read incidents fixed within 90 days on their own line.
- A machine-read incident keeps `reviewed_by: 'auto'` until a person checks it, which sets `reviewed_by` and `updated` but never `added`; T5.1b's posts skip it until then. Its queue file, with the evidence quotes, moves to `data/queue/auto/<qid>.json` until that check, out of the queue list and out of `openWork`'s queue count, so it counts once, as a machine-read incident.
- The desk's one count of open work includes machine-read incidents waiting for a person.
- Before anything reaches the site without a person, the methodology page's promise that a person approves every outage first changes, in wording the owner approves.
- On a scheduled path, intake.yml's commit job also accepts new files under `data/incidents/`, deleted queue files and appended `data/reviews/` lines, checked like the rest, and the commit job, given `actions: write`, starts deploy.yml by `workflow_dispatch`, since pushes made with `GITHUB_TOKEN` start no workflow.

**Tests:** `qualifying` returns nothing while the report is unmet, `enabled` is false or 20 items of open work wait; never a cyber, vandalism or deaths item; at most `maxPerRun`. `inBlindSample` keeps 15–25% of 1,000 generated qids, the same on every call, and `qualifying` returns none of them. From `since`, `gateReport` counts an eligible approval only when it is in the sample, and never a line by `auto`. The chosen path adds its own tests.

**Done when:**

- **Built:** the tests, and one qualifying fixture item taken through the chosen path with an injected clock.
- **In service:** the first real qualifying item goes through the chosen path and a blind-sample item reaches the normal list; the handoff notes both.

### Task T5.3 · Scale the map data: a size check first

**Needs:** T2.1 and T2.7. Build it right after Phase 4, before anything can publish in bulk: T5.6's all-rows slice, T5.2b, or a pace above about 12 approvals a day. **Ships:** the map data's size and the site's, measured against the scale-up trigger and Pages' limits on every `build:data` (so every publish) and every deploy, with warnings from 80%. Size no longer fails a test, a build or a deploy. Today a year file over 2 MiB raw (about 5,300 outages in one year) fails the archive test, and with it every deploy.

**Files:** `packages/pipeline/src/build/scale.ts` (also a command); `src/build/site-data.ts`; `test/build.test.ts` (the fixture test's summary and the archive test); `.github/workflows/deploy.yml`; `docs/runbook.md`; one line in `AGENTS.md`; tests `test/scale.test.ts`.

**Produces**

- `SCALE_LIMITS = { incidents: 50_000, startGzip: 2 * 1024 * 1024, buildSeconds: 600, distBytes: 1_000_000_000, warnAt: 0.8 } as const`. `incidents` and `startGzip` are the scale-up trigger (default). `buildSeconds` is our own budget for `npm run build`. `distBytes` is Pages' 1 GB.
- `measureMapData(dataOutDir: string): MapDataSize`: reads the built `index.json` and every year file it lists, and gzips each one with `node:zlib` at its default level
- `measureSite(dist: string): { distBytes: number; gridBytes: number }`: the bytes of every file under `dist`, and of the grid files among them (`power-<YYYY-MM-DD>.pmtiles.gz`, T5.5)
- `scaleWarnings(map: MapDataSize, site?: SiteSize, limits = SCALE_LIMITS): string[]`: one warning for each measure at or over `warnAt` of its limit, naming the measure, its value, the limit and T5.3
- `scaleLine(map: MapDataSize, limits = SCALE_LIMITS): string` → `Map data: 2,573 outages (5% of 50,000); 36 year files loaded at start, 156 KB gzipped (8% of 2 MB); largest 2017, 33 KB`
- `scaleMarkdown(map: MapDataSize, site: SiteSize, limits = SCALE_LIMITS): string`: the table for the job summary. It has one row each for outages, the year files loaded at start (gzipped, with the raw size), the largest year file, `npm run build`'s time, the site without the grid, the grid file with its budget (800 MB less the rest of the site), and the whole site. Each row shows its limit and share where it has one.
- `BuildSummary` gains `scale: MapDataSize`. `buildSiteData` adds `scaleWarnings(scale)` to its warnings, and `npm run build:data` prints `scaleLine`.
- `node packages/pipeline/src/build/scale.ts --dist <dir> [--build-seconds <n>]` prints the table and the warnings. When `$GITHUB_STEP_SUMMARY` is set, it appends the table there. When `GITHUB_ACTIONS` is set, it prints each warning as `::warning title=Size::<text>`, escaped as workflow commands require. It exits 0 whatever the sizes, and 1 only when it can't read `<dist>/data/index.json` or a year file that index lists.

**Types:** `MapDataSize = { incidents: number; startFiles: number; startBytes: number; startGzip: number; largestYear?: { file: string; gzip: number } }`; `SiteSize = { distBytes: number; gridBytes: number; buildSeconds?: number }`, where `distBytes` includes the grid.

**Rules**

- The trigger counts the year files the home page fetches when it opens. Today that is every year in index.json: `index.astro` passes them all to `startExplorer`, and its first step is `loadYears`. The page, its scripts and the basemap don't count. (MapLibre alone is about 450 KB gzipped, and it loads when the map starts.) A card that changes what loads at start must change `measureMapData` too.
- Measure gzip, not brotli: Pages serves only gzip.
- Size never fails a test, a build or a deploy, and AGENTS.md says so in one line. T2.1's year-file warning compares gzipped bytes. The archive test drops its two size checks (no warnings, and T2.7's largest year under 1 MB gzipped). Instead it checks that `summary.scale.incidents` equals the published count.
- Pages limits the site to 1 GB and a deployment to 10 minutes, and sets no limit on the build. In deploy.yml:
  - the build job times `npm run build` with `$SECONDS`;
  - the command is the build job's last step before `upload-pages-artifact`, so it measures everything that ships (T5.5's grid file included). That step has `continue-on-error: true`;
  - the deploy job records the time before and after `deploy-pages`, in shell only (no npm code in that job). It adds "Pages deployment: <n> s of 600" to its summary even when the deployment fails, and warns with `::warning title=Size::` from 480 s.
  A warning shows on the run's page and in its summary, and does nothing else.
- The grid file's budget in the table is T5.5's file limit. T5.5 reads it from the latest deploy.
- The runbook's Deploy section explains the table. The monthly spot-check reads the table of the latest Deploy run. At the first warning the numbers go to the owner, who chooses what readers get, and the scale-up gets its own card.
- No new dependency and no network.

**Tests** (temp folders, no network)

- `measureMapData` on the fixture's build: 4 outages, 2 start files, `startBytes` and `startGzip` equal to the sums of the year files' raw and `gzipSync` lengths, and the largest year named
- `scaleWarnings` at each 80% line: 39,999 outages give no warning and 40,000 give one naming 50,000; a `startGzip` of 1,677,721 bytes gives none and 1,677,722 gives one naming 2 MB; 479 build seconds give none and 480 give one; a `distBytes` of 799,999,999 gives none and 800,000,000 gives one
- `scaleLine` on the fixture starts `Map data: 4 outages`
- `buildSiteData` on the fixture: the summary deep-equals `{ total: 4, years: 2, warnings: [], scale: measureMapData(outDir) }`. A `maxYearBytes` between a year file's gzipped and raw sizes gives no warning, and `maxYearBytes: 100` still gives two.
- the command, run with `process.execPath`, `GITHUB_STEP_SUMMARY` set to a temp file and `GITHUB_ACTIONS=true`, on a temp dist holding the fixture's build:data output under `data/`, a 1,000-byte page and a 5,000-byte `power-2026-01-01.pmtiles.gz`:
  - the summary file gains the table; the grid row shows the 5,000 bytes and the site row leaves them out;
  - with `--build-seconds 9999` it prints one `::warning title=Size::` line and exits 0;
  - without `data/index.json` it exits 1

**Done when:**

- **Built:** the tests and actionlint pass, and `npm run build:data` on the real data prints the line. Today that is about 2,573 outages and 36 year files, 156 KB gzipped at start, with 2017 the largest at about 33 KB.
- **In service:** the first deploy after the merge shows the table in its summary (build time, site size, no grid yet), and its deploy job's summary shows the Pages deployment time. The next `npm run publish` prints the line. The handoff records the first build time, site size and deployment time, and T5.5's grid budget starts from them.

### Task T5.4 · Official data layer (DOE reports)

**Needs:** T4.3 and T4.4 (Milestone 2). **Ships:** the U.S. Department of Energy's reports of major power disturbances in the US (Form DOE-417 annual summaries, 2002–2025) as `/official/` pages and a "DOE reports (US)" map layer, off by default, with links to news incidents that a reviewer confirms at the desk. The reports never count in our totals. No EAGLE-I.

**Files**

- `data/raw/oe417/` (DOE's files as downloaded, `SHA256SUMS`, `VERSION`); `data/official/oe417/` (`converted/`: the `.xls` years as `.xlsx`; `<YYYY>.json`); `data/reference/{oe417-types,oe417-areas,us-anchors}.json`
- `packages/schema/src/{official,review}.ts`; `packages/pipeline/src/official/{download,parse,anchors,match,import}.ts`, `src/xlsx.ts` (the shared reader, unless T5.6 built it) (root scripts `official:download`, `official:import`, `official:anchors`), `src/build/{official,site-data}.ts`, `src/validate.ts`
- site: `src/map/{official,url,main,app}.ts`, `src/components/MapView.astro` (the Layers control, unless T5.5 built it), `src/pages/official/{index,[year]}.astro`, `src/pages/{incident/[id],data}.astro`, `src/lib/data.ts`, `src/layouts/Base.astro`, `src/content/pages/{data,methodology}.md`, `playwright.config.ts` and `scripts/e2e-build.mjs`
- desk: `server/{index,store}.ts`, `web/{App,OfficialView}.tsx`, `web/api.ts`; the `official` list of `openWork` in `packages/pipeline/src/workload.ts`, with its export for the desk in `packages/pipeline/package.json`
- `.github/workflows/{deploy,official-check}.yml`; `DATA_LICENSE.md`, `AGENTS.md`, `docs/{DESIGN,runbook}.md`
- tests: `packages/pipeline/test/{official,raw}.test.ts` (fixtures `test/fixtures/oe417/`), `packages/site/src/map/official.test.ts`, `packages/review/test/official.test.ts` and a desk browser test, `packages/site/tests/e2e/{official,smoke}.spec.ts` (fixture data in `tests/fixtures/data/{official,reviews}/`; `tests/fixtures/map-style.json` unless an earlier Phase 5 card added it). Dependencies: none.

**Produces**

- `npm run official:download [-- --check]`: for each year from 2002 to this year, asks for `https://doe417.pnnl.gov/summaries/<YYYY>_Annual_Summary.xlsx`, then `.xls`, through `makeHttp`, one request at a time. A reply that doesn't open with a spreadsheet's bytes (zip or OLE2) means not posted: the site answers a missing file with its HTML page. A new file goes into `data/raw/oe417/` with a line in `SHA256SUMS` and in `VERSION` (URL, date, Last-Modified). A file that differs from the one saved goes beside it as `<YYYY>_Annual_Summary.<YYYY-MM-DD>.<ext>`, never over it. `--check` writes nothing, lists the years we lack and the files that changed, and exits 1 when there are any.
- `readSheet(xlsx: Buffer, sheet?: string): { row: number; cells: (string | undefined)[] }[]` in the shared `packages/pipeline/src/xlsx.ts`, built by whichever of T5.4 and T5.6 lands first: a sheet's cells as text (shared strings resolved, numbers as stored; the first sheet when none is named), read with `readZipEntry` (T1.2) and linear scans; a workbook on the 1904 date system is refused. The 2002–2023 `.xls` files are converted once to `.xlsx` (with Excel, which the build computer has, or LibreOffice; macros off) into `data/official/oe417/converted/`, and three rows a year are checked against DOE's PDF for that year.
- `parseOe417Rows(rows: string[][], file: string, ref: Oe417Ref): { events: Oe417Event[]; issues: string[] }`; `parseArea(area: string, ref: Oe417Ref): string[]` (state and territory codes, in order)
- `oe417Id(e: Pick<Oe417Event, 'began' | 'began_time' | 'area' | 'event_type'>): string` → `oe417-20190112-` plus the first 6 hex of the SHA-1 of the begin time, area and event type as DOE wrote them (spaces collapsed); `0000` for month and day when there is no begin date; a repeat within one file gets `-2`, `-3` in file order
- `importOe417(opts: { dataDir: string; refDir: string }): Promise<{ events: number; outages: number; unplaced: string[]; lost: string[] }>` (`npm run official:import`): the newest file of each year into `data/official/oe417/<YYYY>.json`, sorted by began, then id. It prints the counts, each unplaced event, and each link whose event it no longer produces.
- `usAnchors(geonamesDir: string): Record<string, Anchor>` (`npm run official:anchors` writes `data/reference/us-anchors.json`)
- `findOe417Candidates(events: Oe417Event[], incidents: Published[], decided: Set<string>, ref: Oe417Ref): Oe417Candidate[]`, best first
- `buildOfficialData(opts: { dataDir: string; referenceDir: string; outDir: string }): { events: number; linked: number; warnings: string[] }`, run by `buildSiteData` when `data/official/oe417/` exists (so the test build gets it too): `/data/official/oe417.json` (`OfficialData`) and `/data/official/oe417.csv` (every row; our `states`, `cause` and `outage`; `incidents`, the linked ids joined with `;`; a null written `Unknown`, as DOE writes it)
- Desk: `GET /api/official/candidates` and `GET /api/official/linked` → `Oe417Candidate[]`; `POST /api/official/decide` with `{ event, id, decision: 'link' | 'dismiss', seconds? }` → 204, or 409 unless the pair is an undecided candidate or a linked pair being dismissed; undecided candidates as the `official` list of T5.6's `openWork(dataDir: string): Promise<{ total: number; lists: Record<string, number> }>`, whose total `GET /api/meta` carries (whichever of T5.2b, T5.4 and T5.6 comes first builds it; the others add their lists)
- Site: `officialBadges(data: OfficialData, s: FilterState): { badges: FeatureCollection; note?: string }` (one point per state or territory at its anchor, with `code` and `count`); `addOfficialLayer(map, badges)`; `officialPopupHtml(code: string, events: Oe417Props[]): string`; and, unless T5.5 built them, the Layers control and T5.5's address helpers in `src/map/url.ts`: `OPTIONAL_LAYERS` (`official` before `grid`), `layersFromQuery(qs: string): OptionalLayer[]` and `toQuery(s: FilterState, layers: OptionalLayer[] = []): string`, which writes `layers` last with a plain comma, while `fromQuery` ignores it

**Rules**

- **Reading DOE's files:** columns are matched by header name. DOE's 2019 summary has Month (Event Month in ORNL's copy of 2023), Date Event Began, Time Event Began, Date of Restoration, Time of Restoration, Area Affected, NERC Region, Alert Criteria, Event Type, Demand Loss (MW) and Number of Customers Affected. Read every year's header before writing the mapper: 2002–2014 may follow EIA's older table, which has a utility column. An unknown header row fails the import and names the file. 2000 and 2001 exist only as PDF and are left out.
- Dates and times are read by column, from an Excel day number or fraction or from text such as 1/12/2019 and 8:50 AM. They are shown as DOE gives them, without a time zone; no durations are computed.
- "Unknown" or blank → null; 0 stays 0. DOE's customers are everyone affected during the event, not the peak: shown as DOE's figure, never copied into an incident.
- An event is an outage when customers or demand is above 0, or when its criterion is a loss of service, an uncontrolled loss of load or load shedding. Only outages are mapped and matched; every row is in the CSV and on the year pages.
- Areas: a state or territory name followed by ":" ("Missouri: Jackson County; Kansas: Johnson County;"), or, in older free text, a name or alias in `oe417-areas.json`. "Washington" before County, Parish or D.C. is not the state. Counties stay text. An event with no state, or no begin date, is unplaced: listed, but neither mapped nor matched.
- Event types are lower-cased and trimmed, then looked up in `oe417-types.json`; an unknown one fails the import and names the file and row. The starting families, each as cause (causes it may match):
  - severe weather and natural disasters → weather (weather, other, unknown)
  - transmission or distribution interruption, system operations, islanding, equipment failure → equipment (equipment, animal, vehicle, weather, other, unknown)
  - vandalism, physical attack, theft, suspicious activity → vandalism (vandalism, unknown)
  - cyber event → cyber (cyber, unknown)
  - fuel supply, load shed, public appeal → demand (demand, weather, unknown)
  - other or unknown → unknown (every cause)
- **Map:** the layer is "DOE reports (US)" in the Layers control, off by default. If T5.5 hasn't built that control, build it: one control on the map for the optional layers, with one URL key, `layers`, a comma list in a fixed order written unescaped (`layers=official,grid`), kept out of `FilterState`, so the count line, the list, its CSV and Clear filters never change with it. `oe417.json` loads the first time the layer is turned on, so it stays out of T5.3's start download.
- Each state or territory gets one square badge with its code and the number of its placed outages that pass the date, place and cause filters (cause here is the event type's cause; the other filters don't apply). A two-state event counts in both. Badges draw below the news dots and above T5.5's grid, and never cluster with the dots. A badge sits at its state's anchor: the cities500 place nearest the plain mean of the state's places, committed with its name and GeoNames id after a person has checked it. The control's note says "US only. Placed at the state, not where the outage was." and links to `/official/`; a country filter other than US, PR, GU, VI, AS or MP shows no badges and says why. The `/official/` pages are the layer's text alternative, linked from the note, the Data page and the methodology page, not from the main navigation.
- **Offline map tests** (unless an earlier Phase 5 card added them): the fixture build sets `PUBLIC_MAP_STYLE` to `tests/fixtures/map-style.json`, a background-only style with no glyphs URL (MapLibre 6 then draws label text with local fonts), copied into the test build. The @smoke tests keep covering the live basemap.
- **Candidates:** a published incident is a candidate for an outage event when its state (a US incident's region, or the country for PR, GU, VI, AS and MP) is among the event's states, its date is from 1 day before to 2 days after the event began, its cause is in the event type's `match`, and the pair has no decision yet. Best first: same cause, then fewer days apart, then more customers. A link means the news outage was the DOE event or part of it; an event may link to several incidents, and an incident to several events.
- **Decisions** are review-log lines (decision `link` or `dismiss`, with `event`, `id`, `reviewer`, `at` and `seconds`), written by the store one at a time with its `appendLines`, like every other decision. Nothing is written to incident files. Readers sort by `at` and keep the last line per pair, so N on a linked pair unlinks it. Only pairs whose last line is `link` are published. Links follow `merged_into`; a retracted incident's links leave the site. A link whose event the import no longer produces is left out with a build warning, and its incident is proposed again for the new event.
- **Desk:** a view switch, with the queue first and then "DOE reports" (V switches). The DOE card shows the DOE row beside the incident. J and K move, Y links (with A's guards: a held key acts once, and nothing happens in a card's first 400 ms on screen), N dismisses, O opens the incident's first source, and F switches between the candidates and the linked pairs. `seconds` are counted as for queue cards. The header shows `openWork`'s total, one count across every desk list (here queue items plus undecided candidates); T5.6's and T5.2b's caps count the same number.
- DOE reports never count in totals, stats, the scoreboard, the incident list or `outages.csv`.
- **Pages:** `/official/` (what the reports are, the years covered with their counts, the CSV, how links are made, and why DOE's counts differ from ours); `/official/<YYYY>/` (every row with our cause and its linked incidents, each row with an anchor); and, on a linked incident's page, a "DOE report" section for each event (date, area, event type, MW and customers labelled as DOE's), linked to its row.
- **Credit:** the footer adds "Official reports: U.S. Department of Energy, Form DOE-417 summaries (public domain).", linked to https://doe417.pnnl.gov/; update `CREDIT` and `CREDIT_LINKS` in the smoke test. `/official/`, each year page and each link to the CSV carry: "Source: U.S. Department of Energy (CESER), Electric Emergency Incident and Disturbance Report, Form DOE-417 (formerly OE-417), annual summaries \<years>, doe417.pnnl.gov, retrieved \<date>. Public domain. Not endorsed by DOE; the links to news reports are ours." The CSV stays plain CSV.
- **Licence** (default): DATA_LICENSE.md gains a section, and its opening paragraph an exception: DOE's files, the converted copies and the events read from them are public domain, credited to the U.S. Department of Energy and not endorsed by it; our links (the review log's link lines, and the `incidents` field and column built from them) are CC BY-NC-SA 4.0, like the rest of our data. AGENTS.md's licence list says the same.
- Every DOE string is escaped before it reaches HTML.
- **Shipping:** no scheduled job commits. The import is run by hand (`docs/runbook.md`, "DOE reports, once a year") and published with `npm run publish`, which stages all of `data/` (T4.3). deploy.yml's paths gain `data/official/**` and `data/reviews/**`. `official-check.yml` runs `npm run official:download -- --check` monthly with a read-only token; a failed run means DOE has posted or changed a file.

**Types**

- `Oe417Event = { id, year, began?, began_time?, restored?, restored_time?, area, states: string[], nerc?, alert?, event_type, cause: Cause, outage: boolean, demand_mw: number | null, customers: number | null }`: a zod schema in `packages/schema/src/official.ts`, beside schemas for the three reference files; `npm run validate` checks the year files and the reference files with them
- `Oe417Ref = { types: Record<string, { cause: Cause; match: Cause[] }>; areas: Record<string, string> }`; `Anchor = { lat, lon, name, geonames_id }`
- `Oe417Candidate = { event: Oe417Event; incident: Published; days: number }`
- `Oe417Props`: an event as the site needs it, with `incidents: string[]` (after `merged_into`); `OfficialData = { years: number[]; anchors: Record<string, Anchor>; events: Oe417Props[] }`
- `OptionalLayer = (typeof OPTIONAL_LAYERS)[number]`, T5.5's name: `'official'` here, and T5.5 adds `'grid'`
- `ReviewLineSchema` gains the decisions `link` and `dismiss` and an optional `event` (`oe417-…`), required for those two and refused on the others. They carry `id`, not `qid`, so T5.2's per-qid readers pass over them.

**Tests**

- `parseOe417Rows` on the 2019 fixture (DOE's header and real rows): "Missouri: Jackson County; Kansas: Johnson County;" → MO, KS; "Unknown" customers → null; a System Operations row with 0 MW and 0 customers → outage false; a Severe Weather row with Unknown customers under the 50,000-customer criterion → outage true
- `parseArea`: "Louisiana: Washington Parish;" → LA; "Maryland: Washington County;" → MD; "Washington: King County;" → WA; "North Carolina: South Carolina:" → NC, SC; "Puerto Rico:" → PR; "WECC" → []
- import: an unknown header or event type fails and names the file (and row); two runs give the same ids and bytes; an Excel day number and the text "1/12/2019" give the same date; `readSheet` (if this card builds it) reads a three-row `.xlsx` fixture and refuses a 1904 one; the download with a fake fetch treats an HTML reply as not posted and saves a changed file under a new name, and `--check` writes nothing and exits 1 for a new year; `raw.test.ts` checks `data/raw/oe417/SHA256SUMS`
- `findOe417Candidates`: a weather incident in MO on 2019-01-12 is a candidate for that event; one on 2019-01-20, or one in IL, isn't; an animal incident matches a Transmission Interruption but not Severe Weather; a decided pair isn't proposed again
- build: a link line then a dismiss line for one pair publish no link; a link to a merged incident points to the kept one; a retracted incident's link is left out; a link to an event the import no longer has is left out with a warning
- validate: a link line without `event`, or an approve line with one, fails
- site: `officialBadges` counts a two-state event once in each state's badge, follows the date, region and cause filters, and gives a country filter of CA no badges and a note; `officialPopupHtml` with the area `<script>alert(1)</script>` shows it as text; `layersFromQuery(toQuery(state, ['official']))` gives `['official']`, an unknown name is dropped, and `fromQuery` of that string gives `state` back
- desk: a decision appends a review line with the reviewer, event, id and seconds; the same decision again gives 409, and N on a linked pair unlinks it; `openWork` counts queue items and undecided candidates; in the browser, V opens the DOE view and Y links the fixture pair
- e2e (fixture data, offline style): the layer is off on load; turning it on draws the fixture badges, adds `layers=official` to the address and leaves the count line and the list alone, and Clear filters keeps it on; `/?layers=official` opens with it on; `/official/2019/` lists the fixture events; cs1-0018's page shows its DOE report, from a link line naming the merged cs1-0020; the footer credit names the U.S. Department of Energy

**Done when:**

- **Built:** the tests pass (`npm run check`, `npm run validate`, `npm run test:e2e`); `npm run official:download` and `npm run official:import` read DOE's 2002–2025 files with no unknown header or event type and print the unplaced events, and `official:download -- --check` then reports nothing; the desk, run on a copy of `data/`, lists the archive's candidates (their number goes in the handoff).
- **In service:** a person has checked `oe417-types.json` and `us-anchors.json`; every archive candidate has been decided at the desk and published; after the deploy, the live map has the layer, off by default, `/official/` lists every year, and a linked incident's page shows its report; the first monthly check has run. Noted in the handoff.

**Where this departs from the card (as built, 4 December 2026):**

- **The real files:** DOE's 24 summaries (2002–2023 as `.xls`, 2024 and 2025 as `.xlsx`), downloaded with the owner's yes, and the 22 `.xls` converted once with Excel (read-only, macros force-disabled). Each `.xlsx` copy was checked against its `.xls` cell by cell through Excel, all 42,007 cells, instead of three rows a year against DOE's PDFs; the PDFs weren't downloaded (the owner decides that).
- **Four layouts**, all in `HEADERS`: EIA's table for 2002–2010 (Date, Time, Area, Type of Disturbance, one Restoration column, no Alert Criteria and no utility column), DOE's for 2011–2014 (no Month or Alert Criteria), 2015–2023 (Event Month in 2023), and 2024's new names (Date Began, Customers Affected, no NERC Region). A page's header repeated inside a sheet is skipped, and a row EIA wrapped onto the next (an area, an event type or a count) is joined to the record above it.
- **Counts in words** (EIA's early years): one number with a plain qualifier is read ("over 340,000", "1.5 million", "Est. 75", "500-600" as 500, but not "6 (utilities)"); anything else is null, and DOE's words are kept in `demand_text` or `customers_text` (two optional schema fields) and shown on the pages, in the popup and at the desk, beside the number read from them if any ("500 MW (DOE: 500-1000)"); the CSV gives them in two columns of their own, `demand_as_written` and `customers_as_written`. A figure kept as words that names a non-zero number, or "All", still makes the event an outage, as early files have no alert criteria.
- **Event types:** 562 distinct (lower-cased) types, each given a family by its words, split at `;`, `/` and ` - `: the cause is the first part's family that isn't other or unknown, and `match` the union of the parts' families. Nine are other or unknown. A person checks the file (In service).
- **Areas:** besides names before a colon and free text, the names without spaces that 2024 and 2025 write ("SouthDakota", "PuertoRico"), a few unambiguous city aliases (Houston, Seattle, Oahu…), and a state's code after a comma ("Central Valley, CA"; never a territory's). A name followed by County, Parish or River isn't the state, nor is one in a list before Counties ("Montgomery and Delaware Counties"), while a list's own state is ("Florida counties of …"); what follows "Counties:" is a list of counties; PECO's county lists (which name Delaware) and "Sacramento County" are read by hand from `data/reference/oe417-area-exact.json`; in colon form, a state written without its colon counts when it stands as a whole segment ("Alabama: Georgia"); and a row with no state read and NERC region PR is Puerto Rico. 66 of the 2,723 outages stay unplaced, among them 32 rows of DOE's own 2023 file with no begin date.
- **Dates and times:** EIA's "2:25 p.m. January 06" for an event that began in late December is in the next year. Noon, midnight and "Approximately …" are read, and a restoration at "12:00 midnight" on the begin date is the next day at 00:00; a time or restoration that isn't read, and a restoration DOE dates before the event began (DOE's typos, kept as DOE gives them), are listed by the import.
- **Year files** keep their source: the raw file, its SHA-256 and when it was downloaded (`VERSION`), for the credit's "retrieved" date. `index.json` gains `official` (file, events, linked), never part of `total`.
- **`openWork(dataDir, opts?)`** adds the `official` list only when DOE's reports are imported, so the leads' cap counts the same number as the desk's header.
- **The desk:** F switches between the candidates and the linked pairs (N unlinks there, and a link to an event the import no longer has is listed to be dismissed). Decisions are read by the incident each id stands for now (`keptId`), in the desk and the build alike, and of two lines in one second the later one counts. The real archive gives 18 candidates (16 events, 17 incidents), all an animal incident against an equipment-type event.
- **The layer:** badges are a symbol layer at the anchors, below the news dots; the grid goes below them whichever is turned on first (`gridBeforeLayer`). `MapHandle.popupAt` shows a badge's popup.

### Task T5.5 · Power-grid layer

**Needs:** T2.4, T2.7 and T5.3, whose first deploy measures the site that `maxBytes` leaves room for. **Ships:** an optional map layer, off by default, showing the power lines, cables, substations and plants that OpenStreetMap volunteers have mapped in the US and Canada. Free GitHub runners rebuild it every quarter and on request. Each build is an ODbL release, and the site serves the layer from GitHub Pages. It needs no new account, key or card.

**Files:**

- Pipeline: `config/grid.json`; `packages/pipeline/src/grid/{features,build}.ts`, run as `grid:build` from the root `package.json`. Fixtures in `packages/pipeline/test/fixtures/grid/`:
  - `region.osm`, made by hand: a 345 kV line, a minor line, a cable, a substation area and a plant, plus a tower, a generator and a busbar that must not come through. Every object has a name, an operator and a ref.
  - `features.geojsonseq`: osmium's export of `region.osm`, each line starting with RS.
- Workflows: `.github/workflows/grid.yml`; a step in `deploy.yml`; a `grid` job in `ci.yml`.
- Site (`packages/site/`):
  - `src/lib/grid.ts` (build time); `src/map/grid-style.ts` (pure, no MapLibre at run time); `src/map/grid.ts` (browser); `src/map/url.ts`
  - `grid?: GridInfo` in `src/map/config.ts` and `src/pages/index.astro`
  - the Layers control in `src/components/MapView.astro` and `src/map/app.ts`
  - a "Power grid" section in `src/pages/data.astro`
  - `scripts/e2e-build.mjs` and `playwright.config.ts`
  - fixtures: `tests/fixtures/grid/` (the output of CI's `grid` job, committed once, because tippecanoe installs only on macOS and Linux) and `tests/fixtures/map-style.json`

  Whichever of T5.4 and this card lands first builds the Layers control and the offline style. The second card adds its own toggle and tests.
- Docs and settings:
  - `DATA_LICENSE.md`: an ODbL section
  - `AGENTS.md`: the command, the grid's rules and licence, and `pmtiles`
  - `docs/runbook.md`: a "Power grid" section, a row in "What runs where", and a line in the monthly spot-check
  - `.gitignore`: `packages/site/public/grid/` (the work folder, `data/cache/grid/`, is ignored already)
  - `.gitattributes`: `*.pmtiles binary`
  - T5.3's size table is unchanged: its grid row already finds `power-<YYYY-MM-DD>.pmtiles.gz`, and `maxBytes` follows that row's budget
- Tests: `packages/pipeline/test/{grid,grid-tools}.test.ts`. In the site: `src/map/grid-style.test.ts`, `src/lib/grid.test.ts`, the URL tests in `src/map/filters.test.ts`, and `tests/e2e/grid.spec.ts`.
- Dependency named here: `pmtiles` (4.5, BSD-3-Clause), in the site. The workflows also install `osmium-tool` (1.19) and `tippecanoe` (2.53) from apt on Ubuntu 26.04.

**Produces**

- `parseVoltage(raw: string | undefined): number | undefined`: OSM's volts as kV, to one decimal. For a `;` list it takes the highest value. Anything else, 0 included, gives undefined.
- `toGridFeature(f: OsmFeature, cfg: Pick<GridConfig, 'lowMinzoom' | 'kinds'>): GridFeature | undefined`:
  - keeps `power` = line, minor_line, cable, substation and plant when the kind is in `cfg.kinds`, and drops `line=busbar` and `line=bay`
  - turns an area into one point, the centre of its bounding box
  - sets only `kind`, `kv` and a minzoom:
    - lines and cables: z0 at 200 kV and up, z4 at 100, z5 at 50, z6 at 25, z9 at 10, and `lowMinzoom` below 10 kV or with no voltage. These follow Open Infrastructure Map's style (BSD-3-Clause), credited in the code.
    - minor lines: `lowMinzoom`
    - substations: z6 at 200 kV and up, otherwise z9
    - plants: z6
- `readFeatures(file: string): AsyncIterable<OsmFeature>`: streams osmium's GeoJSON lines and strips a leading RS (0x1E)
- `checkExtractUrl(url: string): void`: throws "only OpenStreetMap extracts" unless the URL uses https, is on a host in `OSM_HOSTS` (`download.geofabrik.de` only, since 13 December 2026) and ends in `.osm.pbf`
- `buildGrid(opts: { config: GridConfig; workDir: string; outDir: string; now: Date; from?: string; exec?: Exec; freeBytes?: (dir: string) => Promise<number> }): Promise<GridManifest>`:
  - takes every region from Geofabrik, `config.source`, with no fallback; the plan resolves every region's dated file first, all of one day (a region a day ahead takes the newest day every region has; from 21 December 2026, a region more than a day behind the newest day at least half the regions have keeps its own newest day, named in the plan's `day`, at most `MAX_LAG_DAYS` (45) behind and `MAX_LAGGING` (3) of them)
  - for each region, one at a time:
    - checks that the free disk is at least the extract's size (from a HEAD request made with `curl` through `exec`, so the tests fake it) plus 1 GB
    - downloads `<url>.md5` and then the extract with `curl`, sending the project's User-Agent
    - checks the checksum, retrying once
    - reads the extract's timestamp with `osmium fileinfo -g header.option.osmosis_replication_timestamp`
    - runs `osmium tags-filter -t -o <id>.osm.pbf <extract> nwr/power=line,minor_line,cable,substation,plant`
    - deletes the extract
  - merges the regions into `power-<YYYY-MM-DD>.osm.pbf` with `mergeExtracts`: `osmium merge`, and with lagging regions the current ones first, then each lagging region's file, freshest first, without the objects already merged (`osmium removeid -I`)
  - exports with `osmium export -c <config> -f geojsonseq`, whose config makes substations and plants areas only and lines and cables linestrings only, keeps only the tags `toGridFeature` reads, and sets `print_record_separator: false`. Each feature then goes through `toGridFeature`.
  - tiles with `tippecanoe -o power-<YYYY-MM-DD>.pmtiles -z<maxzoom> -r1 -l power`, with the ODbL credit as `--attribution`. It passes none of `-as`, `-pd`, `-pf` or `-pk`, so nothing is dropped to fit tippecanoe's limits: a tile over 200,000 features fails the build, as does one still over 500 KB at detail 7, while a tile over 500 KB is written at the first lower detail that fits, without the lines too short to show at it, and counted in the log (docs/runbook.md, "Power grid"). A file over `maxBytes` also fails the build.
  - writes `manifest.json`
  - with `from`, reads `<id>.osm` or `<id>.osm.pbf` from that folder instead of the HEAD request, the downloads and the checksum, and never deletes it. A file with no timestamp gets the build's date.
- `npm run grid:build [-- --from <dir>] [--out <dir>]`, working in `data/cache/grid/`; grid.yml's jobs run its steps: `--make-plan <file>` (every region's dated extract, from one day, the lagging regions aside), `--region <id> --plan <file> --out <dir>` (the region's filtered file and its url, md5, timestamp, source and day), `--assemble <dir> --plan <file> --out <dir>` (every region there, from the plan, then the merge, tiles and manifest). A download that breaks off is resumed with `curl -C -` on the same dated address, at most 5 tries, with a stall limit; one whose md5 doesn't match is deleted and made again from the start, once.
- `readGridInfo(publicDir: string): GridInfo | undefined` (build time): reads `grid/manifest.json` and looks for its file in two forms:
  - `<file>.gz`, as the deploy saves it for Pages
  - `<file>`, as in local builds and the e2e fixture, because astro's preview and dev servers send every `.gz` file as gzip-encoded

  It gives undefined when the manifest or the file is missing, or the file's size differs from the manifest's.
- `gridLayers(): LayerSpecification[]` and `gridAttribution(asOf: string): string`
- `addGrid(map: MapLibreMap, grid: GridInfo): Promise<void>`, loaded with `import()` the first time the layer is turned on. It registers `pmtiles://` once and adds the source with an absolute URL and `gridAttribution`. It puts `gridLayers()` below the basemap's first symbol layer. If the basemap has none, it puts them below the lowest data layer: T5.4's badges, or else the incident clusters.
- `setGridVisible(map: MapLibreMap, on: boolean): void`
- In `url.ts`:
  - `OPTIONAL_LAYERS`: the layer ids, in the order the address writes them. T5.4 puts `official` before `grid`.
  - `layersFromQuery(qs: string): OptionalLayer[]`: drops unknown ids and repeats
  - `toQuery(s: FilterState, layers: OptionalLayer[] = []): string`: writes `layers` last, with a plain comma (`layers=official,grid`, not `%2C`)
  - `fromQuery` still ignores `layers`
- The Layers control: a fieldset in the map's key with a checkbox for each optional layer the build has. A build with no optional layers shows no fieldset. The control reads and writes `layers` in the address.

**Rules:**

- The layer uses OpenStreetMap data only, from Geofabrik (`OSM_HOSTS`); any other host fails the build. No utility, HIFLD, EIA or FERC file ever joins it, so restricted (CEII) or other non-public grid data can't get in.
- Coverage (decided: the US and Canada):
  - the one source, Geofabrik: its five US regions (the 50 states and DC), Puerto Rico (a default: it's in Geofabrik's US folder, 71 MB) and Canada, as its 13 provinces and territories since 21 December 2026 (the owner's yes, after Grid #3 ran Canada's one 6.47 GB file out of its 330 minutes)
  - a region whose newest file is more than a day behind the others' (Yukon's dailies stopped after 1 December 2026) is taken at its own newest day, at most 45 days behind, named in the plan and the manifest's `lagging`; asOf is the other regions', and the map's key and attribution give that date: only the Data page names a lagging region with its own; a current region's copy of an object both files hold wins (`mergeExtracts`: osmium merge keeps both versions)
  - no fallback (the owner's decision of 13 December 2026: OpenStreetMap France's `robots.txt` disallows everything): when Geofabrik fails, no release is made that quarter, and the previous one stays live
  - the manifest names the source
  - wider coverage waits until the first file's size is known
- Tiles carry only `kind` and `kv`: no names, operators, refs or ids, and no towers, poles or generators.
- grid.yml runs on `47 9 3 1,4,7,10 *` (off the hour, and after Geofabrik makes its files, about 23:00 to 02:00 UTC; it was `47 1` until 13 December 2026) and by hand, with `concurrency: grid`. Like intake.yml, the jobs that run npm code have `contents: read` and `persist-credentials: false` (changed on 13 December 2026, after Grid #2 spent 14,337 of its 15,046 s downloading):
  - `plan` resolves every region's dated extract once and uploads the plan; if it fails, `plan-2` and then `plan-3` do it on new runners, and `planned` hands on the regions of whichever passed;
  - `region`, a matrix over the plan's regions with `fail-fast: false` and `max-parallel: 1` (one download at a time, as before, in no promised order), runs one region with 330 minutes of its own and uploads its filtered file and result. A region that fails is tried again on a new runner in the same run, 4 passes in all (changed on 27 December 2026, after Geofabrik refused 9 of 42 region jobs' runners): `left`, `left-2` and `left-3` (`actions: read`, no npm code) list the plan's regions with no artifact made since the plan, `region-2` to `region-4` run those, and only `region-4` failing fails the run. "Re-run failed jobs" then runs its regions again with the same plan;
  - `build` (`ubuntu-26.04`), run only when no region is left, installs the tools from apt, checks that every region is there from the plan's day (a lagging region from its own), merges and tiles them (`exec node …/grid/build.ts`, so that GitHub's stop signal reaches it and it posts its last timing notice), and uploads the PMTiles, the filtered `.osm.pbf` and the manifest as an artifact at compression level 0.
  - `deploy` (`actions: write`, nothing else) starts Deploy on `main` once the release is out, with a warning if it can't.
  - `release` (main only, `contents: write`, runs no npm code) checks, before it publishes, that:
    - the artifact holds exactly those three files, named for the manifest's date
    - no `grid-<date>` release exists yet
    - each file's size and SHA-256 match the manifest
    - every extract URL is Geofabrik's, the manifest's source is config/grid.json's, and it lists every region there once
    - the PMTiles is at most `maxBytes` (read from `config/grid.json`) and starts with `PMTiles` and version 3

    It then runs `gh release create grid-<date>` with the three files and fixed notes: the ODbL notice, the date, and a link to the method at that commit. Together with the method in this repo, the release is the offer ODbL 4.6 asks for.
  - The workflow commits nothing and calls no model, so intake's commit allow-list and `monthlyTokenBudget` don't change.
- Size:
  - `maxBytes` is T5.3's 80% line (800,000,000 bytes) minus the size of the site's `dist/` built without the grid, rounded down to 10 MB. Put the measured `dist/` size in the commit message, and reset `maxBytes` whenever T5.3's table shows `dist/` has grown.
  - A build over `maxBytes`, or one where tippecanoe stops on a tile it can't make small enough, publishes nothing, and the previous release stays live. To fix it, change `config/grid.json` and run the workflow by hand: first raise `lowMinzoom` from 10 to 12, then, if needed, take `minor_line` out of `kinds`.
- Deploy: before the build, a step takes the manifest and PMTiles of the newest `grid-YYYY-MM-DD` release. It checks the file's name and SHA-256 against the manifest, then saves them as `public/grid/manifest.json` and `public/grid/<file>.gz`. The `.gz` name is needed because Pages gzips `.pmtiles` responses and applies the range to the gzipped bytes, but sends `.gz` files untouched (seen 2 December 2026). If there is no release, or anything fails, the step removes the folder and warns, and the site ships without the toggle. The date in the file name stops browsers mixing cached pieces of two builds.
- The grid is ODbL 1.0 and the outages are CC BY-NC-SA 4.0, so they stay separate databases:
  - never in one file or archive
  - no OSM value in an incident or queue file (T4.2's rule in AGENTS.md)
  - the review desk doesn't show the grid
- On the map:
  - The layer is off by default, and none of it (script or bytes) loads until a reader turns it on. One Layers control in the map's key holds every optional layer, kept apart from the filters, so the count line and the list ignore it. `layers=grid` in the address keeps the layer on. A layer turned on before the map is ready appears once the map is.
  - It draws below the basemap's labels, T5.4's DOE badges and the outage dots.
  - Lines are wider by voltage class and cables are dashed. Substations and plants are small squares, because circles would look like outages.
  - Its greys are never a cause colour, and each has at least 3:1 contrast against Positron's land and water.
  - It has no labels, and nothing on it can be clicked.
  - While the layer is on, the attribution and the key both read "© OpenStreetMap contributors (ODbL), power grid as of <date>", linked to openstreetmap.org/copyright. The key carries it too because the compact attribution folds away after the first drag. The key also says the layer shows what OSM volunteers have mapped, so a gap may be a line nobody has mapped yet. It links to fixing the map on OpenStreetMap.
- The Data page, when the build has the grid, gives:
  - the source and the extract date
  - ODbL 4.3's example notice, naming OpenStreetMap
  - the release link
  - the method: `packages/pipeline/src/grid/` and `config/grid.json`
  - a statement that no outage was placed or described from the grid

  DATA_LICENSE.md says the same of the releases and of `/grid/`.
- Map tests run offline:
  - Fixture builds set `PUBLIC_MAP_STYLE` to `map-style.json`, a background-only style that `e2e-build.mjs` copies into the test build. It needs no glyphs: MapLibre 6.20 draws the cluster counts with local fonts when a style has none.
  - The `@smoke` tests still cover the live basemap.
  - `e2e-build.mjs` copies `tests/fixtures/grid/` and never `public/grid/`.

**Types:**

- `GridConfig = { source: string; regions: { id: string; url: string }[]; maxzoom: number; lowMinzoom: number; kinds: GridKind[]; maxBytes: number }`. Defaults: maxzoom 13, lowMinzoom 10, all five kinds.
- `GridKind = 'line' | 'minor_line' | 'cable' | 'substation' | 'plant'`
- `OsmFeature`: a GeoJSON feature as osmium exports it, with its tags as properties
- `GridFeature`: a GeoJSON feature with properties `{ kind: GridKind; kv?: number }` and `tippecanoe: { minzoom: number }`
- `GridManifest = { file: string; built: string; asOf: string; bytes: number; sha256: string; pbf: { file: string; bytes: number; sha256: string }; source: string; extracts: { id: string; url: string; md5: string; timestamp: string }[]; tools: { osmium: string; tippecanoe: string }; counts: Record<GridKind, number> }`. `asOf` is the oldest extract's date.
- `GridInfo = { url: string; asOf: string; tag: string; source: string }`
- `Exec = (cmd: string, args: string[]) => Promise<{ stdout: string; stderr: string }>`, run without a shell; tests fake it
- `OptionalLayer = (typeof OPTIONAL_LAYERS)[number]`

**Tests:**

- `parseVoltage`: `'345000'` → 345; `'230000;69000'` → 230; `'13800'` → 13.8; `'medium'`, `''` and `'0'` → undefined
- `toGridFeature`:
  - a 345 kV line gives exactly `{ kind: 'line', kv: 345 }` at minzoom 0, without its name, operator or ref
  - a line with no voltage and a minor line both get `lowMinzoom`
  - a substation area gives one point
  - `power=tower`, `power=generator`, `line=busbar` and a kind left out of `kinds` each give undefined
- `readFeatures` reads lines that start with RS
- `checkExtractUrl` throws "only OpenStreetMap extracts" for `https://example.com/us.osm.pbf` and for an `http://` Geofabrik URL
- `buildGrid` with a fake `Exec`:
  - regions run one at a time, and each extract is deleted before the next download
  - too little free disk stops the build before a download
  - the plan resolves every region first and stops on extracts from more than one day; a failed download, `.md5` or checksum stops the build (no second source); a broken download is resumed, at most 5 tries
  - the plan, a job for each region and the assembly give the same grid as the whole build, and the assembly refuses a missing region or one from another day
  - tippecanoe gets `-r1` and none of `-as`, `-pd`, `-pf` or `-pk`
  - a result over `maxBytes` throws
  - the file names carry the date
  - the manifest's bytes and SHA-256 match the files
- `grid-tools.test.ts` runs only with `OO_GRID_TOOLS=1`. CI's `grid` job installs the tools, runs it and uploads its output. Run on `region.osm`, the real osmium and tippecanoe give a manifest that counts one of each kind and a PMTiles that starts with `PMTiles` and 3.
- site:
  - no grid paint colour is a cause colour, and each has at least 3:1 contrast against Positron's land and water
  - `gridAttribution('2026-12-01')` links openstreetmap.org/copyright, says ODbL and escapes markup
  - `readGridInfo` gives undefined for a missing manifest, a missing file or a wrong size, and prefers `<file>.gz` to `<file>`
  - `layersFromQuery('layers=grid,nope,grid')` → `['grid']`; `toQuery(state, ['grid'])` ends with `layers=grid`, and `fromQuery` of that string gives `state` back
- e2e (`@fixture`, offline):
  - before the toggle, no request has `grid` in its path (neither the file nor the script)
  - with the layer on, a fixture line renders (`queryRenderedFeatures`), the grid's layers come before every incident layer in `getStyle().layers`, and the key and the attribution show the credit with the date; with the layer off, none of it renders
  - `?layers=grid&cause=animal` starts with the layer on and the same count line as without `layers`, and changing a filter keeps `layers=grid` in the address
  - the Data page's Power grid section names OpenStreetMap and the ODbL, and links the release
- e2e (`@smoke`), run only against a deployed site (`OO_E2E=deployed`) that has `grid/manifest.json`, since the fixture build serves the file without `.gz`: a request for the `.gz` file with `Range: bytes=0-16383` and Firefox's `Accept-Encoding` gets a 206 with no `Content-Encoding`, a `Content-Range` total equal to the manifest's bytes, and bytes starting with `PMTiles` then 3
- actionlint passes on grid.yml

**Done when:**

- **Built:** `npm run check` and `npm run test:e2e` pass with no network, and CI's `grid` job passes. `tests/fixtures/grid/` is that job's output.
- **In service:**
  - a by-hand run of grid.yml publishes `grid-<date>` within `maxBytes`, and the handoff gives its size, counts and run time
  - the next deploy serves it, and the `@smoke` range test passes on the live site
  - in Chrome, in Firefox and on a phone, the layer turns on and off and matches its key
  - Lighthouse stays at its thresholds
  - the first scheduled run after the card lands publishes on its own

### Task T5.6 · Eaton backfill, as leads

**Needs:** T4.2 and T4.3, with T3.6 merged; releases also need the rights entry in `config/leads.json`, which this card writes from the owner's decision of 3 December 2026. **Ships:** leads to animal outages of 2008–2017 that the map lacks: about 1,160 links from the CS1 xlsx's Eaton Import tab (Eaton's Blackout Tracker). At most 5 a day reach the desk, and a person checks each against its live article or its Wayback copy.

**Files:** `packages/pipeline/src/leads/{eaton,check,release}.ts` (`npm run leads:eaton`), `src/xlsx.ts` (the shared reader, unless T5.4 built it), `src/workload.ts`, the lead source in `src/intake/run.ts`, `src/intake/http.ts` (makeHttp keeps the final URL; copying the body drops it today), `src/validate.ts`, and exports for the desk in `packages/pipeline/package.json`; `packages/schema/src/{queue,review,leads}.ts`; `packages/review/shared/input.ts`, `server/{store,index}.ts` and `web/{App,QueueCard}.tsx`; `config/leads.json`; `data/leads/eaton.jsonl` (state, appended by runs and desks); `.gitignore` (`data/leads/local/`) and `.gitattributes` (`data/leads/*.jsonl merge=union`); `.github/workflows/intake.yml`; a paragraph in `packages/site/src/content/pages/methodology.md`; `DATA_LICENSE.md` (`data/leads/` among the intake and review records), `AGENTS.md` and `docs/runbook.md`; tests `packages/pipeline/test/{leads-eaton,leads-check,leads-release}.test.ts` with the fixture `test/fixtures/leads/known.json`, and `packages/review/test/{store,page}.test.ts`. No new dependency: the shared `src/xlsx.ts` reads the zip with `readZipEntry` (`src/geo/download.ts`) and scans the XML linearly, as the feed reader does.

**Produces**

- `readSheet(xlsx: Buffer, sheet?: string): { row: number; cells: (string | undefined)[] }[]` in the shared `packages/pipeline/src/xlsx.ts`, built by whichever of T5.4 and T5.6 lands first: a sheet's cells as text (shared strings resolved, numbers as stored; the first sheet when none is named), read with `readZipEntry` (T1.2) and linear scans; a workbook on the 1904 date system is refused
- `parseEatonRows(xlsxPath: string, ref: Reference): EatonRow[]`: the Eaton Import tab, read in place from `data/raw/cs1/CyberSquirrel1.xlsx`
- `knownIndex(dataDir: string): Promise<KnownIndex>` and `buildLeads(rows: EatonRow[], known: KnownIndex): { leads: Lead[]; counts: { linked: number; byLink: number; byTown: number; reused: number } }`: one lead per new link, newest first
- `checkLead(lead: Lead, http: LeadDeps["http"]): Promise<LeadCheck>`
- `leadSource(opts: { dataDir: string; xlsxPath: string; now: Date }, deps: LeadDeps): Promise<{ articles: { key: string; article: Article }[]; lines: LeadLine[]; report: LeadReport }>`: intake's `eaton-leads` source
- `releaseArchived(opts: { dataDir: string; xlsxPath: string; now: Date }, deps: LeadDeps & { gazetteer: () => Gazetteer; overrides: Override[] }): Promise<QueueItem | { held: string }>`: the desk's L key
- `openWork(dataDir: string): Promise<{ total: number; lists: Record<string, number> }>`: the open items in every desk list, here the queue files and this machine's stubs. Whichever of T5.2b, T5.4 and T5.6 comes first builds it; the others add their lists
- `POST /api/leads/release` → the stub as a `QueueEntry`, or 409 saying why it was held; `GET /api/meta` adds `openWork`
- `npm run leads:eaton -- --survey 100` writes nothing. It prints the slice's counts, then checks 100 leads drawn with a fixed seed as a run would (live, archived, dead, retry, and copies more than 30 days older than their row), then opens 3 of the copies from this machine, 10 seconds apart, stopping at a 429. `-- --status` writes nothing either: it prints the state's counts and, from `data/reviews`, the decisions on leads and their median seconds, split into read and archive-only.

**Rules:**

- **Rights gate:** nothing is released until `config/leads.json` records the owner's decision as `rights: { decided, note }`. On 3 December 2026 the owner decided, on their own reading and without writing to Eaton ("No letters at all"), to use the animal rows as leads, copying nothing of Eaton's; this card writes that entry (`decided: "2026-12-03"`). Without the entry, intake leaves the source out and L refuses; removing it stops both. The survey and `--status` don't need it.
- **What reaches git:** article links, what we read from the articles, and our decisions. Never a row's Cause, Description, affected or Duration, its category, date or place, or the list of links. A state line holds only key, status, time, a copy's timestamp and a reason.
- **The tab:** 32,397 dated rows (20 more are blank), from 2008-02-19 to 2017-12-24, dated as Excel serials, `2017.10.31` or `16.7.1`. Rows 2–9 are Eaton's February 2008 rows, rows 10–432 the 2016–17 animal rows (one more 2016 row is at 32,128) and rows 433–457 late-2015 animal rows; Eaton's list of every cause resumes at row 458. In rows 84–120 every cell from Animal on sits one column to the left: the town is in Animal and the link in CountryAbbrev. Only Date, Animal (Eaton's category), City, StateAbbrev, CountryAbbrev and URL are read.
- **The slice (owner's answer):** animal rows only: the categories Animal, Squirrel, Bird, Raccoon and Marten, a blank category, and the shifted rows. The agent is the category's animal, else `unidentified`. Other causes wait until this slice's pace is measured.
- **A usable link:** the link cell, trimmed and unquoted; its first http(s) link, or else its first host-and-path token with `http://` added; unwrapped by `unwrapRedirect` (Google redirects); with a path or query. Text, empty cells and bare domains have none (about 140 rows).
- **Known leads stay out:** a row is known when its link is in `KnownIndex.links`, or when a published animal incident is in its town within 2 days (city ignoring case and accents, the same country, the same region when both have one). A row whose link is cited on 4 or more dates is skipped (the lynnnews.co.uk article, on 91). A link with any other row is a lead. Countries go through countries.json (OCE is NZ for a `.nz` link, else AU); a region is kept only when regions.json has it.
- **Cap (default, top up only):** a UTC day brings at most `dailyCap` leads to the desk, counting its `intake` and `released` lines, and none while openWork's total is `maxOpenWork` or more. A run hands over no more than `maxOpenWork` minus the open work. While archive-only leads wait, intake leaves `archiveShare` of the day's leads for L (0 gives them all to live leads). Dead, retried and waiting leads don't count.
- **Checking** (in intake's run, not with `--sources-only`; at most `maxChecksPerRun` a run, stopping when the day's room is used): a GET of the link through makeHttp (User-Agent, 10 s, 2 MB, redirects followed, no retries). A lead is live on a 200 HTML page whose final URL isn't the site's root and, when the link's last segment has 3 or more words of 3 or more letters, whose title shares one of them. Otherwise it goes to T4.3's `lookUp(url, http, { timestamp: <the lead's date> }, state)`, one lookup every 5 seconds, which asks a control lookup (example.com) at the run's first error answer and once for each link it refuses. A status-200 capture is `archived`. No copy after a 404, 410, unknown host, refused address (T4.4b's guard: the link is never fetched, but the API is still asked) or soft 404 is `dead`. A 403, 429 or 5xx page with no copy is `retry`, and a third retry makes the lead dead. A link archive.org refuses to look up three times, with the control working, has no copy anyone could open, but is a `retry` whatever its page: a refusal is a retry, so the lead is dead only on a third retry, refusals included. A lookup that gets no answer (a 5xx, a timeout, a bad body, a 429, or an error of archive.org's own) writes no line and costs no strike, as T4.3's pending captures do: the lead is checked again by a later run. The run's checks stop at a 429, when lookups are broken for everyone (the control fails too), or after 3 lookups in a row with no answer at all; leads whose lookup got no answer in this month's or last month's runs take at most a quarter of a run's checks while others wait (`checkOrder`). Reasons are fixed words, never a host. Scheduled checks never open a web.archive.org page: the pages client doesn't follow a redirect into it, and such a lead goes to the lookup. (Amended in T5.6's review fixes, 4 December 2026, and after Archive #3 to #9, 9 to 13 December 2026.)
- **Live leads go through intake:** each becomes an Article with the final URL, the page's og:title or `<title>`, `published` from its `article:published_time` when it has one, and `via: 'lead'`, and takes the usual flow. Lead groups are read after every news group, their items are flagged `lead:eaton`, and their tokens count in the run's line; once the month's budget is spent, no lead is checked. A reading without a date stays without one. A lead gets an `intake` line once intake has read it, dropped it or found its link seen. A lead left unread (per-run cap, budget, time limit, read error) gets no line and is checked again. State lines are written with the run's other files, never on `--dry-run`, and the run line lists the source with its `LeadReport`.
- **Archive-only leads (default):** stay off git. L at the desk (rights, cap and open work permitting) opens the newest waiting copy once from this machine, through makeHttp. A 404 or 410 marks the lead dead, and so does a copy over 2 MB or one that redirects too often; anything else but 200 holds it and says why, and L passes over a held lead for the rest of that desk session, so the next press takes the next one. L opens copies with a client that follows the archive's own redirects (to the capture of another form of the link); only the scheduled check stops at a redirect into the archive. (Amended in T5.6's review fixes.) Otherwise L writes the stub to `data/leads/local/<qid>.json` (git-ignored) and a `released` line. The stub has the row's date (`date_basis: 'none'`), place and agent, cause animal, confidence 0, and no counts or evidence. It is geocoded with GeoNames (`npm run geo:download` on that machine) and checked for duplicates like any item. Its one article has the link, a title made from the link's words, no published date, and `archive: { status: 'Y', url: <the copy, as https>, checked }`. Its flags are `lead:eaton`, `lead_unread`, `lead_archive_only` and `title_from_link`, plus `lead_date_mismatch` when the copy is more than 30 days older than the row. The store reads stubs as it reads queue files. Their review lines leave out `near` and `geocode`, which come from the row.
- **Desk:** a `lead_unread` card opens with "Not read by the model: check every field against the copy" and heads its fields "From the lead, unchecked"; O opens the copy. Such a card can't be approved as it stands: the server refuses it (400) until the reviewer has typed the article's headline from the copy (`title` among the changed fields), and the typed headline replaces the link's words in its source too. A merge of such a card needs the same typed headline (M asks for it before 1–9), which becomes the added source's title. A headline counts as typed when its letters and digits differ from the link's words. (Amended in T5.6's review fixes.) Queue articles gain an optional `archive` (ArchiveSchema), which draftIncident and merges copy into the source, so T4.3 never asks Save Page Now for a dead page. A sixth reject reason, `source_gone` (R then 6). Merges into `cs1-*` incidents are refused (T4.2), so a lead that repeats an archive row is rejected as `duplicate`. The header shows openWork's total.
- **Committing:** intake.yml's package step adds `data/leads`, and the commit job also accepts plain files `data/leads/*.jsonl` (no subfolders, renames or deletions). Readers sort state lines by `at`, take each key's last line and count its retries.
- **Credit (default):** Eaton is named only on the methodology page, in one paragraph under "Where the outages come from", added by this card. It says that some 2008–2017 outages were found by following links in Eaton's Blackout Tracker, kept in the CyberSquirrel1 archive, and that a person checked each against its article or the article's Wayback copy, taking every fact from the article. If Eaton ever objects or asks for other credit, the `lead:eaton` flag in the review log lists every incident found this way.

**Types:**

- `EatonRow = { row: number; date: string; cause: Cause; agent?: string; city?: string; region?: string; country?: string; url?: string }`: the cause from DESIGN.md's Eaton column, with a blank category and the shifted rows as animal; `url` is absent when the cell has no usable link
- `KnownIndex = { links: string[]; animal: { date: string; city: string; region?: string; country: string }[] }`: loadSeen's links without scheme and `www.`, and the published animal incidents of 2008–2017
- `Lead = { key: string; url: string; date: string; agent: string; place: { city?: string; region?: string; country?: string }; rows: number[] }`: key is the first 16 hex of the sha1 of the canonical link without scheme and `www.`; date, place and agent come from its earliest row
- `LeadCheck = { status: 'live'; url: string; title: string; published?: string } | { status: 'archived'; snapshotUrl: string; timestamp: string } | { status: 'dead' | 'retry'; reason: string }`
- `LeadLine = { at: string; key: string; status: 'intake' | 'archived' | 'released' | 'dead' | 'retry'; timestamp?: string; reason?: string }`: `LeadLineSchema`, which `npm run validate` checks in `data/leads/*.jsonl`
- `LeadsConfig = { rights?: { decided: string; note: string }; dailyCap: number; archiveShare: number; maxOpenWork: number; maxChecksPerRun: number }`, checked on load, with defaults 5, 2, 20 and 20
- `LeadDeps = { config: LeadsConfig; ref: Reference; http: { pages: HttpGet; wayback: HttpGet } }`; `LeadReport = { checked: number; live: number; archived: number; dead: number; retry: number; stopped?: string }`

**Tests:**

- **`parseEatonRows` on the real xlsx:** 32,397 rows from 2008-02-19 to 2017-12-24. Row 2 (serial 39500) is 2008-02-22, row 38 (`2017.10.31`) is 2017-10-31 and row 312 (`16.7.1`) is 2016-07-01. Shifted row 84 is Auburn, KY, US, with the link from CountryAbbrev. 10,056 rows are equipment, 9,492 weather and 2,130 in the slice. Row 27's Google redirect unwraps to ketv.com, the quoted link in row 1291 and the `www.` link in row 2128 are read, and rows 222 (text) and 2644 (`http://www.powerware.com`) have no link. No row holds a key its type lacks.
- **`readSheet`** (if this card builds it): a three-row `.xlsx` fixture reads with shared strings resolved, and a 1904 workbook is refused.
- **`buildLeads` on the frozen fixture** (a KnownIndex saved once with `knownIndex`): about 1,160 leads. The research count with these rules was 2,115 linked slice rows, 653 known by link, 271 by town and date and 20 on reused links, giving 1,163 links; pin the exact counts and give them in the commit message. The lynnnews.co.uk link (116 rows) isn't a lead. On today's data, test only that every linked slice row is exactly one of: known by link, known by town and date, on a reused link, or a lead's.
- **`checkLead`** (fake http): a 200 page whose title shares a slug word is live, with its final URL. A redirect to the root, or a title sharing no word, goes on to the lookup. A 404 then an empty `archived_snapshots` is dead. A status-200 closest capture is archived; a 404 capture isn't. A 403 page without a copy is retry; a lookup reply with `error` is unanswered, with no line (a refusal three times, with the control working, is retry).  A 429 lookup stops the run. Only the link and `archive.org/wayback/available` are asked. makeHttp keeps the final URL after a redirect.
- **Intake with the source** (temp data dir, FakeLlm, fake http, injected `now`): with 6 open items and nothing waiting, it hands 5 live leads to intake, read after the news and flagged `lead:eaton`, and writes 5 `intake` lines. A second run that day hands over none; with an archive-only lead waiting, 3. With 20 open items, or no rights entry, it hands over none, and without the entry the run line doesn't list the source. A lead left unread by `maxArticlesPerRun` has no line, and the next run checks it again. A reading without a date is queued without one. No file the run writes holds the rows' Cause, Description, affected or Duration values.
- **The desk** (temp data dir): L with a waiting lead and a 200 copy writes a stub that passes QueueItemSchema, with its flags and `archive` Y (https), and writes a `released` line. A 429 copy releases nothing and says why, and a 404 copy marks the lead dead. With the day's 5 used, or no rights entry, L refuses. Approving the stub with its date, town and agent corrected gives an incident whose source keeps archive Y, and removes the stub; no file written outside `data/leads/local` holds the row's date, town or animal. R then 6 rejects with `source_gone`.

**Done when:**

- **Built:** the tests pass; CI's `OO_FAKE_SOURCES=1` intake dry run goes through the source (a test rights entry and canned pages: one live, one archived, one dead); `npm run leads:eaton -- --survey 100` has run on the real data, with its counts in the commit message.
- **In service:** with the rights decision recorded and open work under 20, a week of scheduled runs and L presses brings at most 5 leads a day to the desk, and reviewers clear them. `--status` gives the seconds per lead from the review log, read and archive-only, and the methodology paragraph is live. Noted in the handoff.
