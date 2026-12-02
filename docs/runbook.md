# Runbook

How the public site is built, published, checked and rolled back. The site is static: GitHub Pages serves `packages/site/dist/`, built from the incident files in git.

## What runs where

| Workflow | When | What |
| --- | --- | --- |
| `.github/workflows/ci.yml` | every push and pull request | `npm run check`, `npm run validate`, and the browser tests against a small test build |
| `.github/workflows/deploy.yml` | pushes to `main` that touch `packages/**`, `data/incidents/**` or `data/reference/**`; daily at 05:41 UTC; by hand | check, validate, `npm run build`, publish to Pages, then the `@smoke` browser tests and Lighthouse against the live site |

The daily run keeps "Updated" in the footer current. GitHub switches off scheduled workflows in a public repository after 60 days without activity: if the daily deploy stops, re-enable it in the Actions tab (Deploy, then Enable workflow).

## First-time setup

1. In the repository on GitHub: Settings, Pages, Build and deployment, Source: **GitHub Actions**.
2. Push `main`, or run the Deploy workflow by hand (Actions, Deploy, Run workflow).
3. The site appears at `https://<owner>.github.io/<repo>/`. The workflow passes that address to the build as `SITE_URL`, so every link carries the `/<repo>/` path, and the repository's address as `PUBLIC_REPO_URL`, for the tip and contact links.

A custom domain waits for the name (docs/DESIGN.md, open decision 1). When it's chosen: Settings, Pages, Custom domain. `SITE_URL` then follows on its own, because the workflow reads it from the Pages settings.

## Deploy

Merging to `main` deploys. To deploy without a change: Actions, Deploy, Run workflow.

The **check** job runs after each deploy:

- the `@smoke` browser tests against the live address (`OO_E2E=deployed`);
- Lighthouse CI (`lighthouserc.json`): accessibility at least 95 on the map and the scoreboard, performance at least 80 on the map and 90 on the scoreboard. The reports are kept as the run's `lighthouse-reports` artifact.

A failed check doesn't take the site down. It means the live site needs a look.

Pull requests get the same Lighthouse run before they deploy: CI's `lighthouse` job builds the site and serves it with gzip, as Pages does (`scripts/serve-static.mjs`). Its scores show as notes on the run.

The map starts when a reader first moves the pointer, touches, scrolls or types, or after 8 seconds, and at once on a `?focus=` link. MapLibre's start-up blocks the page for a moment (in Lighthouse's software rendering, for seconds), and the count, filters and list work without it. Lighthouse's map-page score therefore measures the page before the map starts.

To run the same checks on your own computer:

```sh
npm run build
OO_E2E=archive npm run test:e2e          # the browser tests against dist/
npx lhci autorun --collect.startServerCommand="npm run preview -- --port 4331" --collect.url=http://localhost:4331/ --collect.url=http://localhost:4331/scoreboard/
```

## The Claude API key

News intake (`npm run intake`) and the extractor's evaluation (`npm run eval:extract`) read articles with the Claude API, which needs `ANTHROPIC_API_KEY` in the process's environment. Keep the key out of the repository and out of chat. On Windows it is a user variable (`setx ANTHROPIC_API_KEY "<key>"` once, in your own terminal); hand it to one command only:

```powershell
$env:ANTHROPIC_API_KEY = [Environment]::GetEnvironmentVariable("ANTHROPIC_API_KEY", "User"); npm run eval:extract; Remove-Item Env:ANTHROPIC_API_KEY
```

A run with a wrong key stops at its first article and exits 1.

## Roll back

Revert the commit that broke the site and push the revert to `main`:

```sh
git revert <commit>
git push origin main
```

The push deploys the site as it was. Data and code roll back together, and git history keeps both the mistake and the fix.

## Monthly spot-check

CyberSquirrel1's habit, kept: once a month, check three incidents picked at random.

```sh
npm run spot-check -- --site https://<owner>.github.io/<repo>/
```

For each incident it prints:

1. Open the incident's page. Do the date, place, cause and counts match the sources?
2. Use **Show on map**. Is the point where the place is, and hollow if it's only approximate?
3. Open every source, and its Wayback copy where there is one. Does the link still work?

Fix anything wrong in the data, never by hand in `dist/`. For an archive row, add a line to `data/overrides/corrections.csv` with the story's link and a note (`data/overrides/README.md`), then run `npm run migrate:cs1`. Open an issue for anything you can't fix at once.

When the source is gone, its Wayback copy stands in. If neither can be read, say so in the issue rather than guessing.
