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

### Task T4.3 · Publish and archive sources

**Needs:** T4.1. **Ships:** one command to publish, and a Wayback snapshot for every source.

**Files:** `packages/pipeline/src/archive/{wayback,run}.ts` (`npm run archive`); a root script `publish` (validate, build:data, commit `data/`, push); an archive step in intake.yml after intake; tests `test/wayback.test.ts`.

**Produces**

- `checkAvailability(url: string, http?: HttpGet): Promise<{ archived: boolean; snapshotUrl?: string }>`, using the Wayback availability API (confirm its current URL in archive.org's docs)
- `submitCapture(url: string, keys: IaKeys, http?: HttpGet): Promise<{ jobId: string }>`: POST to `https://web.archive.org/save` with the header `Authorization: LOW <access>:<secret>`
- `pollCapture(jobId: string, keys: IaKeys, http?: HttpGet): Promise<{ status: 'success' | 'pending' | 'error'; timestamp?: string; statusExt?: string }>`, reading `https://web.archive.org/save/status/<jobId>`
- `toArchiveStatus(r): 'Y' | 'B' | 'N'`: success → Y with `https://web.archive.org/web/<timestamp>/<url>`; `error:blocked` or `error:blocked-url` → B; anything else → N, retried next run
- `archivePending(dataDir: string, keys: IaKeys, opts: { maxPerRun: number }): Promise<ArchiveReport>`: sources not yet Y, B or E; at most 7 captures a minute; the run stops on `error:too-many-requests` or HTTP 429

**Types:** `IaKeys = { access: string; secret: string }`; `ArchiveReport = { checked: number; saved: number; blocked: number; failed: number; stoppedEarly: boolean }`.

**Secrets:** `IA_ACCESS_KEY` and `IA_SECRET_KEY`, from archive.org/account/s3.php.

**Tests** (fake http and fake timers): success gives Y and the snapshot link; `error:blocked` gives B; a 429 gives N and stops the run; captures are at least 8.6 seconds apart.

**Added (DESIGN.md, Link rot: "B, E and N retried monthly"):** every try sets the source's `archive.checked`; B and E are tried again once `checked` is a month old, and N on the next run, then monthly with them.

**Added from the Phase 5 check** (3 December 2026; it replaces the archive step in intake.yml above):

- Archive results for `cs1-*` rows go to an overrides file that the migration applies (`data/overrides/archive.csv`); otherwise `npm run migrate:cs1` undoes every capture.
- Archiving runs in its own workflow, split the way T3.6 is: the job that runs npm gets a read-only token; the job that pushes runs no npm code and checks that only `sources[].archive` changed in existing incident files, plus the overrides file. intake.yml's commit job accepts only data/queue, data/rejected and data/runs, so it would refuse the archive changes.
- Archive writes never touch `updated` or `added`.
- `checkAvailability(url, http?, { timestamp? })` returns the capture's status and timestamp. Only a status-200 capture counts as saved; an error field, a 5xx or a timeout throws, so the caller tries again later (captures of 404s and redirects would otherwise show as saved, and T5.6 would mark live leads dead after one failed lookup).
- `publish` fetches and rebases before pushing (the bot pushes every 6 hours) and keeps a reviewer's deletion of a queue file on a modify/delete conflict, as intake's commit job does (cbbd50b). It stages the whole data/ folder, runs validate first, prints build:data's output with its warnings, and stops only on errors (T5.3's size check warns there; T5.4 adds data/official/).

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

## Phase 5 · Extras (sketches: refine before starting)

### Task T5.1 · Feeds and monthly report

**Needs:** T2.5. An Atom feed at `/feed.xml` of the latest 100 published or updated incidents, and `/monthly/<YYYY-MM>/` pages built from stats in the style of CS1's monthly tweet ("Nov '26: 312 outages; weather 140, equipment 61, animals 48 (squirrels 20); 23 countries"). Optional: post approved incidents to Bluesky or Mastodon, with a daily cap. **Tests:** the feed validates; monthly totals match stats.json.

### Task T5.2 · Auto-publish gate

**Needs:** T4.3 and four weeks of reviews. Only if decision 5 says yes, the eval shows is\_power\_outage precision of at least 0.95, and reviewers approved at least 95% of high-confidence items unchanged. Then clusters with confidence of at least 0.9, two or more independent domains, a high-confidence place and no possible duplicates are published with `reviewed_by: 'auto'` and a "machine-read" badge, and a reviewer can confirm or retract them later.

### Task T5.3 · Scale the map data

**Needs:** T2.3. When published incidents pass about 50,000 or a year file passes 2 MB gzipped, serve the points as PMTiles built with tippecanoe in deploy.yml, and keep the year files for the list and downloads. Check that the build, incident pages included, stays under 10 minutes.

### Task T5.4 · Official data layer

**Needs:** T2.3. Import the [DOE OE-417 annual summaries](https://www.oe.netl.doe.gov/OE417_annual_summary.aspx) (US major disturbances since 2000, in Excel) into `data/official/oe417/`. Show them as a layer you can toggle, link news incidents to the matching OE-417 event, and credit the DOE. Optional: county outage history from [EAGLE-I](https://www.ornl.gov/news/researchers-compile-uss-most-comprehensive-power-outage-dataset) (2014–2022) for context charts.

### Task T5.5 · Power-grid layer

**Needs:** T2.3. Use the OpenStreetMap power extract you planned for the outage news map, the data behind [Open Infrastructure Map](https://openinframap.org/about). Keep power lines, cables, substations and plants with their voltage; build PMTiles with tippecanoe or Planetiler; host them on object storage that serves byte ranges; add a MapLibre `pmtiles://` source, off by default and styled by voltage; credit "© OpenStreetMap contributors (ODbL)". Open data only.

### Task T5.6 · Eaton backfill, as leads

**Needs:** T4.2 and a rights check. The xlsx's Eaton Import tab holds 32,397 outage rows of every cause from 2008–2017. Turn them into queue items with `via: 'lead'`; a reviewer checks each against its cited article or a Wayback copy and records our own fields. Never copy Eaton's descriptions, and skip leads whose source no longer exists.
