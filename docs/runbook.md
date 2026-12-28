# Runbook

How the public site is built, published, checked and rolled back, and how news reaches it: intake, then the review desk. The site is static: GitHub Pages serves `packages/site/dist/`, built from the incident files in git.

## What runs where

| Workflow | When | What |
| --- | --- | --- |
| `.github/workflows/ci.yml` | every push and pull request | `npm run check`, `npm run validate`, an intake dry run on recorded sources, actionlint on the workflows, and the browser tests against a small test build |
| `.github/workflows/deploy.yml` | pushes to `main` that touch `packages/**`, `data/incidents/**`, `data/reference/**`, `data/official/**` or `data/reviews/**`; daily at 05:41 UTC; by hand | check, validate, `npm run build`, publish to Pages, then the `@smoke` browser tests and Lighthouse against the live site |
| `.github/workflows/intake.yml` | every six hours at 23 past (00, 06, 12, 18 UTC), on `main`; by hand | news intake over the last 7 hours (GDELT catching up to three days), and up to 20 Eaton leads checked ("Eaton leads" below), committing `data/queue`, `data/rejected`, `data/runs` and `data/leads/*.jsonl` to `main` ("News intake" below) |
| `.github/workflows/archive.yml` | every six hours at 47 past, on `main`; by hand | Wayback Machine copies of published incidents' sources, committing their `sources[].archive` and `data/overrides/archive.csv` to `main` ("Archiving sources" below) |
| `.github/workflows/grid.yml` | 09:47 UTC on 3 January, April, July and October; by hand | builds the power-grid layer from OpenStreetMap extracts and publishes it as a `grid-<YYYY-MM-DD>` release, then starts Deploy; tries a failed plan or region again on new runners; commits nothing ("Power grid" below) |
| `.github/workflows/post.yml` | after each green deploy of `main`; by hand | posts new outages and each month's line to the site's Bluesky account, at most 5 a day; off until `config/posting.json` turns it on ("Posting" below) |
| `.github/workflows/official-check.yml` | 06:23 UTC on the 9th of each month; by hand | asks DOE whether it has posted a year we lack or changed a file we keep (`npm run official:download -- --check`); writes nothing. A failed run's log says why: "Couldn't ask DOE" means its site didn't answer (run it again later); a named new or changed file, or a year DOE no longer posts, means "DOE reports, once a year" below |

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

**Size** (T5.3). The home page loads every year file in `index.json` when it opens, so the map data has a scale-up trigger: 50,000 outages, or 2 MB of those files gzipped (Pages serves gzip). Every `npm run build:data`, so every build and every publish, prints where it stands. Before the first review session, on 3 December 2026, it was:

    Map data: 2,573 outages (5% of 50,000); 36 year files loaded at start, 156 KB gzipped (8% of 2 MB); largest 2017, 33 KB

The build job's last step before the upload measures everything that ships and puts a table in the run's summary (Actions, Deploy, the run):

| Row | Limit |
| --- | --- |
| Outages on the map | 50,000, the scale-up trigger |
| Year files loaded at start, gzipped (with their raw size) | 2 MB, the scale-up trigger |
| Largest year file, gzipped | none: it shows which year grows |
| `npm run build` | 600 s, our own budget (Pages sets no limit on the build) |
| Site without the grid | none |
| Grid file (`power-<YYYY-MM-DD>.pmtiles.gz`, T5.5) | its budget, 800,000,000 bytes less the rest of the site, which is T5.5's file limit |
| Whole site | 1,000,000,000 bytes, Pages' 1 GB |

The deploy job adds `Pages deployment: <n> s of 600` to its own summary: Pages allows a deployment 10 minutes. The outages, the year files loaded at start, `npm run build`, the whole site and the deployment (from 480 s) each warn from 80% of their limit. A share is rounded to a whole percent, but never up to a line it hasn't reached: 79.6% reads 79% until it warns, and 99.6% reads 99% until it reaches its limit. The grid has no warning of its own: its budget is the room left under the whole site's 80% line, so it reaches its budget just as the whole site warns. A warning shows on the run's page and in its summary, and does nothing else: size never fails a test, a build or a deploy. KB and MB in the map data's rows are 1,024 and 1,048,576 bytes; the site's rows are in bytes. At the first warning, the numbers go to the owner, who chooses what readers get, and the scale-up gets its own card. To measure a build on your own computer: `node packages/pipeline/src/build/scale.ts --dist packages/site/dist`.

## News intake

`.github/workflows/intake.yml` runs `npm run intake -- --since 7h --catch-up --max-minutes 30 --tips handoff/tips.json` at 23 minutes past midnight, 06:00, 12:00 and 18:00 UTC, on `main` only, and whenever you start it (Actions, Intake, Run workflow; its `since` box takes a longer reach, such as `2d`, after a long gap). Each run reaches an hour past the previous one, and each GDELT query further back, to the end of the last run that heard from it in full and read everything it found (at most three days). So a window GDELT refused, a late or missing run, and stories left unread by the cap or the budget are asked for again, and a run skips every link already queued or rejected. It commits the new queue items (`data/queue/`), the stories the model ruled out or declined to read (`data/rejected/`) and its own line (`data/runs/<YYYY-MM>.jsonl`) to `main` as `outage-ops-bot`. Its printed report is on the run's page in the Actions tab, as the run summary. A run stops starting stories after 30 minutes and leaves the rest for the next one, so it always ends, and logs its line, inside the step's 40.

The workflow has two jobs. `intake` installs the dependencies and reads pages from the web, so its token can only read. It hands its files to `commit` as a patch, named for the run's attempt. `commit` runs no npm code and is the only job that can push. It refuses a patch that changes anything but plain files under `data/queue`, `data/rejected` and `data/runs` (renames and deletions included), or that starts from a commit the branch doesn't already have. A run's requests to Claude are bounded (three tries of 90 seconds), so one stalled request can't outlast the step.

- **The key:** the repository secret `ANTHROPIC_API_KEY` (Settings, Secrets and variables, Actions). To change the key, update that secret; the next run uses it. A run without the secret fails at once; one with a wrong key stops at its first story, commits its run line with the reason and fails, so GitHub emails you either way.
- **A failing source:** GDELT refuses GitHub's machines part of the time. A source that fails while others answer is printed and kept in the run line, and the run still passes. A run fails when every source failed, when a source has failed on each of its last 8 runs (two days: down, or changed), when reading stopped, or when no story could be read.
- **Your own commits:** the run and rejected logs merge by keeping both sides' lines (`.gitattributes`), so a run's push survives what you push to `main` meanwhile. If a push still fails three times, the run fails and its summary holds its run line. The same rule means a line you delete from a log, or an intake commit you revert, comes back if a run was in flight: switch the workflow off first (Actions, Intake, Disable workflow, or `gh workflow disable intake.yml`), let a running intake finish, make the change, then switch it back on.
- **A reviewer's decisions:** the review desk deletes a queue file when you decide it. If a run changed that card meanwhile, by adding an article or filling in its English, the run keeps your decision itself: its commit leaves the file deleted, a warning on the run says so, and its summary names the card as changed by this run, with the links of the articles it had added. Only those articles are then in no incident, queue file or rejected log (a later run that meets one again queues it anew). A card listed with no links only had its English filled in, and nothing is lost.
- **English (T4.1b):** each story is read with `extract-v2`, which gives every headline and evidence quote not in English its English, so the desk can show it. After reading, a run also fills in the English of up to 50 cards that have none (cards read before 3 December, the backfill's leads and cards that joined a lead), sending their headlines and quotes only, never an article's text. A card it touched lists `translate-v1` among the setups that read it.
- **The English by hand:** `npm run translate:queue` fills in what is still unchecked, at once. Don't decide cards at the desk while it runs (one model call a card, so many minutes): a card you decide meanwhile is left as you decided it, never written back, but its English is lost. Its tokens count toward the month's budget: it logs its own line in `data/runs/`, marked `translate`, which `npm run publish` commits with your other data. A card the model gave no English for is asked again after the others, on later runs too. Switch intake off first ("Your own commits": a run that starts after your pull would change the same cards and fail its push), then pull with `git pull --rebase -X no-renames`, run it with the key handed to that one command (next section), commit `data/queue`, and push with `git pull --rebase -X no-renames` and `git push`; then switch intake back on. On a conflict in a queue file, keep main's copy: `git checkout --ours -- data/queue/<qid>.json` (during a rebase, "ours" is main), `git add` it and `git rebase --continue`, then run `translate:queue` again; never `git rm` a waiting card.
- **Costs:** a story costs about 0.4 cents to read (Claude Sonnet 5.5: about 4,300 tokens in, three quarters of them from the prompt cache, and 140 out; measured on 2 December 2026, when a 24-hour run read 50 stories for about $0.20). `maxArticlesPerRun` in `config/intake.json` (50) caps one run, and `monthlyTokenBudget` (20 million tokens, about 4,500 stories or $18 at today's prices) caps a month. Once this month's runs in `data/runs/` reach the budget, a run reads nothing more and says why in its line and summary; it still passes. The stories it leaves stay unseen: feed items come back while their feeds still list them (about three days), and catch-up asks GDELT for their windows again, up to three days back. A story the model declines to read (a refusal) is logged as rejected, so no later run pays for it again.
- **When the schedule stops:** GitHub switches scheduled workflows off in a public repository after 60 days without activity. Switch it back on in the Actions tab (Intake, then Enable workflow), or with `gh workflow enable intake.yml`. The footer's "Last intake run" shows when it last ran; the daily deploy refreshes it, so it can be up to a day behind.
- **Readers' tips (T4.4):** the site's tip link opens the issue form `.github/ISSUE_TEMPLATE/outage-tip.yml`, which files an issue labelled `tip` with the story's link, and optionally what happened, the date and the place. Each run reads the open `tip` issues as one more source, listed first in its line as `tips`: at most 10 a run and 3 from any one filer, oldest first (the rest wait for later runs, so tips can't crowd out the news). A tip's link is read before the news, never pre-filtered, and queued even when the model reads no outage in it, flagged `tip_not_outage`, so a person decides it. A link that only the model had ruled out before is read again and flagged `tip_rejected_before`; one a person rejected, or already in an incident or the queue, is "known". The card shows "via tip", and its headline is the issue's title (without "Tip:"), which the reader wrote: check it at the desk before you approve. The reader's other words stay in the issue. The commit job then answers each tip, once its push has landed: "Thanks, queued for review" with the label `queued`, closed; a link already known is thanked and closed; an issue without a link is asked for one, labelled `needs-link`, and closed after two weeks without one; a story the model declined to read, or whose reading failed on three runs, is labelled `needs-person` and left open for you (look at it, and add it by hand or close it). The intake job can only read issues; it hands over issue numbers and fixed kinds, and the commit job posts the words written in the workflow, only on open issues labelled `tip`. Create the labels `tip`, `needs-link`, `needs-person` and `queued` once (Issues, Labels), or the form can't label its issues. `--tips` runs only in the Intake workflow (`GITHUB_ACTIONS`): never on your own computer. Article pages are fetched through an address guard (T4.4b) that refuses any private, loopback or link-local address, redirects included, so a link can't reach a home network or a cloud runner's metadata service either way.
- **By hand, on your own computer:** the same command, with the key handed to it (next section). GDELT refuses the owner's machine, so such a run has only the feeds. `OO_FAKE_SOURCES=1 npm run intake -- --since 1h --dry-run` runs everything on recorded sources and a canned model, in a data folder of its own in the system's temp folder: no network, no key, and nothing in `data/` read or written. CI runs it on every push.

## The Claude API key

News intake (`npm run intake`), `npm run translate:queue` and the extractor's evaluation (`npm run eval:extract`) call the Claude API, which needs `ANTHROPIC_API_KEY` in the process's environment. Keep the key out of the repository and out of chat. On Windows it is a user variable (`setx ANTHROPIC_API_KEY "<key>"` once, in your own terminal); hand it to one command only (in Windows PowerShell as `npm.cmd`, since its default execution policy refuses `npm`):

```powershell
$env:ANTHROPIC_API_KEY = [Environment]::GetEnvironmentVariable("ANTHROPIC_API_KEY", "User"); npm.cmd run eval:extract; Remove-Item Env:ANTHROPIC_API_KEY
```

A run with a wrong key stops at its first article and exits 1.

## Review desk

News intake only queues candidates; a person publishes them. The review desk runs on your own computer, on an up-to-date `main` (intake adds to the queue every six hours, and decisions reach the site only from `main`):

```sh
git switch main
git pull --rebase -X no-renames
npm run review
```

It builds its page, then serves it at <http://127.0.0.1:4322/>, to this computer only. Its first line names the branch and commit it reviews, with a warning when that isn't `main`. If its port is taken, it says what holds it: another desk names the folder it reviews, since its open tab would take your decisions (stop it with Ctrl+C in its window, then start this one again), and one too busy to answer within two seconds may be a desk too. A tab left open from a desk that has since stopped can't decide anything on the desk that holds the port now: it says so, and a reload (F5) shows this desk's cards. It records your `git config user.name` as the reviewer, so set that first (`git config user.name "Your Name"`; `auto` is kept for records published without review). Ctrl+C stops it.

| Key | Does |
| --- | --- |
| J / K (or ↓ / ↑) | next / previous card |
| A | approve the card as it stands |
| E | edit the card (the town, the pin, the counts, the headline…), then approve it with Ctrl+Enter (a plain Enter does nothing); Esc leaves the form |
| M, then 1–9 | merge the card into a published incident near it: its articles join that incident's sources (R there switches to the reasons) |
| R, then 1–5 | reject the card, or every marked card, with a reason: not an outage, a duplicate, not enough to go on, out of scope, other (M there switches to the merge list) |
| X | mark or unmark the card and go to the next, to reject several at once |
| P | correct or retract a published incident, found by its id or the words of its headline (below); Esc steps back, to the queue in the end |
| O | open the first article |
| T | open the first article in another language (or the first article, while the card's English isn't checked yet) through Google Translate, in a new tab (see "A card in another language") |
| F | show news and tips (the default), the leads, or all (the backfill's 291 leads come after the news) |
| Space | scroll a long card (Shift+Space back) |
| ? | show the keys |
| Esc | cancel |

A card shows its flags and any published incident it may repeat, every headline with its outlet and date, what the model read and the quotes it read it from, and where it was placed. One without a date, a country or a point on the map can't be approved as it stands: press E to add what it lacks. In the form, drag the pin to where the outage was (or type the point, latitude first); after a slip, "Put the pin back" restores it. If you change the town, region or country, move the pin too: the desk asks, and within the same country its "Keep the pin where it is" button keeps the pin, for a spelling fix (pressing approve again doesn't). A pin dragged less than 1 km from where it started counts as not moved, since a pin can slip (the desk says how far it moved); a point you type always counts. A count can be a number, "not reported" or "not checked", and a duration can be a fraction of a minute (0.17 is ten seconds). A card that repeats a published incident is merged with M and the incident's number; an archive row (cs1-…) can't take a merge, so reject such a card as a duplicate. A held key acts once (only J, K and the arrows repeat), and A, X, M and R wait until a card has been on screen for a moment, so a held or doubled key can't act on the card behind. If a card changed after the desk showed it (intake added to the outage, or a `git pull` brought a change), the desk refuses the decision, reloads, and shows the card as it is now. A decision that fails before it is logged takes back what it wrote, so the card is as it was. If a decision was logged but its queue file couldn't be removed (a file locked, or the desk stopped just then), the card stays in the queue and the desk refuses any other decision on it: its message says how to finish that decision, or how to undo a merge or a reject. If the desk was stopped in the middle of a decision, make the same decision again; after an edit, if the desk says the card was approved already, delete its queue file (`data/queue/<qid>.json`): the approval stands.

**Corrections and retractions (T4.4):** press P, then type an incident's id or words of its headline and press Enter. Pick it from the list. **Correct** opens the approve form on its fields: change what is wrong and save with Ctrl+Enter. Any change counts, a pin moved a few hundred metres included. The desk checks it as it checks an approval, keeps its id, `added` and `reviewed_by`, sets `updated`, and moves its file when the date moves to another month. **Retract** asks why, in words the Data page shows: the incident leaves the map with the next build, and the Data page and `retracted.json` list it. A wrong approval is retracted this way, never deleted: other review lines, queue items and the site may name its incident. Archive rows a `merge_into` line sends to the incident are retracted with it (the desk runs the migration); an incident merged into it by hand must be pointed elsewhere first, and the desk says so. If the incident's file changed after you opened it (a merge, another tab, a `git pull`), the desk refuses: open it again. Both add a line to the review log (`correct`, with the fields changed, or `retract`, with the reason; neither has a qid), so T5.2 sees a fix after an approval. Publish them as you do your decisions.

**An archive row** (cs1-…) is rebuilt from the archive by `npm run migrate:cs1`, so the desk never edits its file. Only its date, customers, duration, facilities and animal can be corrected, each with the link to the story that shows the right value and a note in your own words: the desk adds the lines to `data/overrides/corrections.csv` (`data/overrides/README.md`), with the time, and runs the migration itself, which needs `data/raw/cs1/` and GeoNames (`npm run geo:download`). A place goes through `geocode.csv` by hand. Retracting one adds a `retract` line, and its duplicates, and rows merged into it, are retracted with it. The desk checks that the migration changed only that row and the rows merged into it: if it would change others (your GeoNames or overrides don't make the committed files), it puts everything back and says so; run `npm run migrate:cs1` and look at `git diff data/incidents`. If the migration or the review line fails, the desk puts `corrections.csv` and every archive row back byte for byte. The desk doesn't rewrite `docs/migration-report.md` (publish commits only `data/`): the next `npm run migrate:cs1` brings the report up to date, through a pull request. **A fix that stopped:** if the desk was stopped in the middle of an archive row's fix, its lines are in `corrections.csv` without a review line, and the desk refuses that row, naming the lines' time. To keep the fix, add its line to `data/reviews/<YYYY-MM>.jsonl`, at that time: `{"at":"<the time>","reviewer":"<your name>","decision":"correct","id":"cs1-NNNN","changed":["<field>",…]}` (or `"decision":"retract","reason":"<the reason>"`), then run `npm run migrate:cs1`. To take it back, delete those lines from `corrections.csv` and run `npm run migrate:cs1`. Lines you write by hand carry a date, so the desk never takes them for one of these.

**A card in another language** (T4.1b): every headline and quote that isn't in English shows its English first, labelled "machine-translated", then the original: in the list (the original shows when you point at the row), the card's heading, each article and each quote, and in M's list. The facts under "What the model read" are in English already. The heading's English becomes the incident's "In English (machine translation)" on the site; press E to correct it under "Headline in English". To read an article itself, T opens the first article in another language through Google Translate, in a new tab (on a card whose English isn't checked yet, the first article): that sends the article's link to Google from your browser, so with your Google sign-in. O opens it as it is, for your browser's own Translate instead (Firefox translates on your computer). A card with no English yet (read before 3 December, or a lead) gets it within a run or two (News intake, "English"). Can't read a card? J skips it, and it stays in the queue. Don't reject it or mark it with X: a reject drops the outage and its links for good, and the desk can't undo it. To undo a reject made by mistake, switch intake off first (News intake, "Your own commits"), restore the card's queue file from git and take its lines out of `data/rejected/<YYYY-MM>.jsonl`; the desk then takes another decision on it, and that later line wins in the review log.

- **Approve** writes the incident to `data/incidents/YYYY/MM/<id>.json`, published, with `added` (when it was first published) and `updated` set to now, and deletes the queue file. A US incident needs a state code as its region.
- **Reject** writes each article's link, with the reason, to `data/rejected/<YYYY-MM>.jsonl`, so intake never reads it again, and deletes the queue file.
- **Every decision** adds a line to the review log, `data/reviews/<YYYY-MM>.jsonl`: who, when, the decision and reason, the seconds the card was on screen (only while the tab was visible, at most 10 minutes), how the item arrived, which model, effort and prompt read it, its confidence, the geocode's confidence, its articles, the incidents and queue items near it, its flags, and which fields you changed from the draft the desk filled in. It is public in the repository (not on the site) and holds no evidence quotes. T5.2 reads it to judge which items could one day skip review.

Your decisions reach the site once they are committed and pushed to `main`. `npm run publish` does that (in Windows PowerShell, `npm.cmd run publish`): `npm run validate` and `npm run build:data` first, then a commit of `data/`, a rebase onto what the bots pushed meanwhile, and the push. It keeps your decision when the rebase stops on a queue file you decided (below), and it stops, with nothing committed, on what must never reach the site: a deleted incident file (an interrupted `npm run migrate:cs1` leaves thousands) and any change under `data/raw/cs1/` (a spreadsheet saving the archive again, say). Use it rather than the same steps by hand, which check none of that. By hand, they are:

```sh
git add data ":(exclude)data/raw/cs1"
git status --short data
git commit -m "Review: 2 December 2026"
git pull --rebase -X no-renames
git push
```

Before the commit, look at what `git status` lists: never commit a `D` under `data/incidents/` (incident files are never deleted; merge or retract them instead).

`-X no-renames` matters: an incident approved from a queue item with many articles shares most of its lines, so without it git can take the two files for one renamed file and put the conflict inside your incident instead. The rebase remembers the option, so `git rebase --continue` needs nothing more. The rejected and review logs merge by keeping both sides' lines. If the rebase stops on a queue file you decided, intake changed that card after your copy was pulled: it added an article to the outage, or only filled in its English. Keep your decision either way (`git rm data/queue/<qid>.json`, then `git rebase --continue`). Only an article intake added is then in no incident, queue file or rejected log, so a later intake run that meets it again queues it anew (with your incident among its possible duplicates, if you approved it): a `"url"` line added in `git log -p -1 origin/main -- data/queue/<qid>.json` is such an article, if you'd rather add it to the incident yourself. A change of English alone loses nothing.

To try the desk without touching the real queue, copy `data/` (it needs `queue/`, `incidents/` and `reference/`) and point the desk at the copy: `npm run review -- --data-dir <copy>`. A desk on a copy says so at the top of the page, in its tab's title and as it starts. Stop it when you're done trying it: while it holds port 4322, a desk started for the real data can't start, and the trial desk's tab would still take decisions.

## Eaton leads

Leads to animal outages of 2008–2017 that the map lacks, from the links in the CyberSquirrel1 workbook's Eaton Import tab (T5.6). The owner decided on 3 December 2026 to use the animal rows as leads, copying nothing of Eaton's; that decision is the `rights` entry in `config/leads.json`. **To stop the leads**, remove that entry and push: intake leaves the source out and L refuses.

**How they arrive.** Each intake run checks up to 20 waiting leads, newest first, until the day's room is used: at most 5 leads a UTC day reach the desk (`dailyCap`), none while 20 or more items of open work wait (`maxOpenWork`; the header shows the count), and while leads with only a Wayback copy wait, 2 of the day's 5 are left for L (`archiveShare`). A lead whose article still reads goes through intake like any story and arrives as a card in the Leads view (F), flagged `lead:eaton`, unless the model rules it out. A lead whose article is gone but has a Wayback copy waits for L.

**L** releases the newest lead that has only a copy: the desk opens the copy once from your machine and makes a card from the lead's row. Pull first (`git pull --rebase -X no-renames`): the desk counts the day's leads and the open work from your checkout, which lags the bot's commits until you pull. A copy that doesn't open is passed over for the rest of the desk's session, so the next L takes the next lead; a copy that is gone (404 or 410), too large or redirecting in a loop marks its lead dead. It needs GeoNames on that machine (`npm run geo:download`). The card says "Not read by the model": nothing on it is checked. Press O to open the copy, then E and correct every field from the copy (date, town, cause, title): the desk refuses A, and an approve whose headline is still the link's words, until you have typed the article's headline (M asks for it too, before you pick the incident); a card whose copy doesn't show the outage is rejected (R, then 1, or R, then 6 when neither the article nor the copy reads). The stub lives in `data/leads/local/` on your machine only (git-ignored): approve, reject or merge it on the machine that released it. An archive row (`cs1-*`) can't be merged into, so a lead that repeats one is rejected as a duplicate.

**How it's going.** `npm run leads:eaton -- --status` counts the leads' states and the decisions on them, with the median seconds per lead, read by the model and archive-only apart. `-- --survey 100` checks a fixed sample (about 10 minutes, at one lookup every 5 seconds) and writes nothing.

## Archiving sources

`.github/workflows/archive.yml` saves a Wayback Machine copy of every published incident's sources, so an outage can still be checked after the story's page goes. It runs `npm run archive` every six hours at 47 minutes past, on `main`, and whenever you start it (Actions, Archive, Run workflow; its `max` box sets how many links a run tries, 50 by default). For each source due, it asks the Wayback Machine's availability API for a copy of the page as it was when the story ran, and otherwise has Save Page Now capture it, at most 7 captures a minute. The source's code then says what happened: Y with the copy's link, B when the site blocks archiving, E when the link is excluded (archive.org refuses to look it up), N when the page couldn't be saved (gone, refused, too slow, or a link that now leads to another page, as a story that is gone leads to the site's front page or its section: a capture is a copy only when it is of the story, which is the link itself, the same address on a site that moved, or a page its redirect led to whose address has a slug with the headline's words, more of them than the place's name). An N is tried again a week after it was checked, however new its story, and B and E a month after. A Y is final. A run that gets no answer about a page (archive.org's 429 or 5xx, a lookup that failed, a timeout, a capture still pending after three minutes, an error of archive.org's own) leaves the source as it was for the next run, and holds off that site's other links until then. archive.org's 429 stops the run, and so do three links in a row with no answer at all (a network error, our timeout, a 5xx); the first three with a new story among them only end the new stories, and the older links are then tried. An error archive.org answers with is no silence, and never counts toward those three. A link whose lookup it refuses (`upstream_error`, "query failed with status_code=403") three times gets E and no capture: readers couldn't open a copy. Before any E, and at a run's first other error, the run looks up `https://example.com/`, up to three times; if that fails too, lookups are broken for everyone, so the run writes nothing more and stops (and tries again, below). Any other answer after a refusal is no answer, and once the run's 40 minutes are up no link is looked up again. New stories go first, with an older link after every four tried, the next one whose site isn't held off, so the older links get a fifth of a run however many new ones wait. Each run shuffles both by its run number (`--turn`), so links that never get an answer don't hold the same place in every run. A site that refuses Save Page Now itself (its error:too-many-requests) gets N for that link, and the site's other links wait for the next run. A `#!` link (old mobile sites keep the story after the `#`) is never tried: its copy would be the site's front page, so it keeps CS1's code.

- **The keys:** the repository secrets `IA_ACCESS_KEY` and `IA_SECRET_KEY` (Settings, Secrets and variables, Actions): the owner's archive.org keys, from <https://archive.org/account/s3.php>. A run without them fails at once; one whose keys are refused stops at its first capture and fails, without trying again.
- **What it commits:** each source's `archive` field in the incident files (never `updated` or `added`), and for archive rows a line in `data/overrides/archive.csv`, which `npm run migrate:cs1` applies, so a migration keeps the results. As with intake, the job that runs npm can only read; the commit job runs no npm code, refuses a patch that changes anything else, and pushes as `outage-ops-bot` after rebasing onto `main`. If an incident changed on `main` while the run was capturing, the run's results are dropped, and the next run finds its captures through the availability API. After each push the commit job starts a deploy (a push made with the workflow's token starts none by itself), so the copies' links show within minutes; if starting it fails, the run warns and the daily deploy shows them.
- **The first runs:** 483 sources (474 links) are due at first: the 26 sources of the 24 backfill leads approved on 3 December, tried first, then CS1's 205 B, 59 E and 137 N, untried since 2020, and 56 sources CS1 never checked (4 more are `#!` links). At 50 links a run that takes two or three days. New stories' sources go first, so a story published today is saved on the next run.
- **An outage in a run:** when a try ends with archive.org's lookups broken, or with no source answered (the try stopped early, archive.org was silent for one, or ten or more were tried, every one without an answer), the run waits 5 minutes and tries again, re-reading what is due, then 10, then 15, as long as a minute of its 40 is left after the wait. Archive #27 (18 December 2026) met a runner whose network was down for minutes, and #34 (21 December) got no answer in its 89 seconds, for a reason its annotation couldn't give; a few minutes' wait would have outlasted #27's. Refused keys and archive.org's 429 aren't tried again: archive.org asked for fewer requests, and the next run is six hours on. A link or two that archive.org keeps answering with an error is no outage, and the run passes.
- **A failing run, and a warning:** the run's last step says why, in an annotation anyone can read on the run's page (the summary needs a sign-in). A run without an outage gets a notice, `ok`; any other names one cause. Each gives the run's tries and its sources, each counted once however many tries met it: checked, answered (in any try), captured (a copy Save Page Now made, not one it found) and without an answer; and whether a try stopped on archive.org's 429. A try cut short by the run's 40 minutes with nothing answered keeps the cause of the try before it.
  - `keys-missing` (fails): a secret holds only spaces. A secret that is empty or missing stops the job at its first step instead, with its own error ("The repository secrets IA_ACCESS_KEY and IA_SECRET_KEY are not both set"). Either way, set them (The keys, above).
  - `keys-refused` (fails): Save Page Now answered 401 or 403. Make new keys at <https://archive.org/account/s3.php>, replace both secrets, and run Archive by hand with max 5: the keys work when its notice shows captured above 0 (a copy found needs no keys). Captured 0 without keys-refused proves nothing, as every link may have had a copy: run it again, or with a larger max, until captured is above 0 or it fails keys-refused.
  - `lookups-down`: archive.org's lookups weren't working, its lookup of example.com included, through every try. `no-answer`: no source got an answer (silence, or an error for each). `busy`: archive.org asked for fewer requests (a 429, or Save Page Now's limits on us). Each of these is a warning while archiving had an answer within the last 24 hours, counted from its last `checked` or, after days with nothing due, from when the oldest source due became due (a source never tried: when its incident was added or last changed, so a desk edit restarts the clock of its never-tried sources); the annotation gives those hours. Past 24 hours, about four runs, the run fails. A warning needs nothing from you: the next run tries again. A failure means archive.org, or GitHub's runners' way to it, has been out for a day. Look at <https://archive.org> and its status posts, and run Archive by hand (the default max is fine). The outage is over only when its notice or annotation shows answered above 0: a green run that answered nothing (every source left pending, or answered with one of archive.org's own errors) proves nothing. If archive.org works from your browser but every run fails, archive.org may be refusing GitHub's runners; tell the session, as the Wayback Machine did this machine in December 2026.
  - No result (fails): the run crashed or ran out of its 50 minutes before writing one; the summary has its report.
  - "npm run archive failed though its result says …" (fails): the run's exit and its result line disagree, which shouldn't happen. Read the summary, and tell the session that maintains the code.
  It still commits what it saved, failed or not. In December 2026 web.archive.org answered 429 to every page request from the owner's machine while the availability API answered; if GitHub's runners meet the same, each run stops at its first capture: its annotation says busy when nothing was answered before it, and otherwise its ok notice says a try stopped on archive.org's 429. Archive #3 to #9 (5 to 8 December 2026) failed another way: the same three links (wbir.com, wkyc.com, tennessean.com) led every run, the availability API refused each lookup (`upstream_error`, a 403), and three of those in a row stopped the run as if archive.org were down. The keys were never used. Those links now get E, which CS1 had already given 8 of its 9 sources on those sites. Each line of the summary gives archive.org's error code and message, so read them before blaming the keys: a 401 or 403 from Save Page Now is the keys; an error from the availability API is about its lookups.
- **When the schedule stops:** GitHub switches it off after 60 days without activity, as it does intake: Actions, Archive, Enable workflow, or `gh workflow enable archive.yml`.
- **By hand:** it makes real captures, so keep a run small. The simple way is the workflow itself: Actions, Archive, Run workflow, with max 5. It waits for a scheduled run to finish, and commits its own results. A run on your computer can try the same links as a scheduled run, so the two would write different times into the same lines and the bot's push would fail. If you need one anyway: publish any decisions that are waiting first, as a pull mustn't stash them; make sure no Archive run is going (Actions, Archive) and none is about to start (they start at 00:47, 06:47, 12:47 and 18:47 UTC, often later, and take up to 50 minutes); pull, with nothing uncommitted (without `--autostash`, git refuses rather than stash your work); hand the run the keys alone; then publish what it changed. The keys come from your user variables, set once in your own terminal with `setx IA_ACCESS_KEY "<access key>"` and `setx IA_SECRET_KEY "<secret>"` (from <https://archive.org/account/s3.php>), as for the Claude key. In Windows PowerShell, type `npm.cmd`: its default execution policy refuses `npm` (npm.ps1).

```powershell
git pull --rebase -X no-renames
```

```powershell
$env:IA_ACCESS_KEY = [Environment]::GetEnvironmentVariable("IA_ACCESS_KEY", "User"); $env:IA_SECRET_KEY = [Environment]::GetEnvironmentVariable("IA_SECRET_KEY", "User"); npm.cmd run archive -- --max 5; Remove-Item Env:IA_ACCESS_KEY, Env:IA_SECRET_KEY
```

```powershell
npm.cmd run publish
```

## Posting

`.github/workflows/post.yml` posts to the site's Bluesky account after each deploy of `main` that passed (T5.1b). It is off until you switch it on, and until the account and its secrets exist each run only says so and passes.

**What it posts**, at most 5 posts in a UTC day (`dailyCap` in `config/posting.json`), each only once:

- each outage a person approved, within 3 days of its approval, when the outage itself was at most a week before (so backfill is never posted). An outage read by the model waits for a person; one confirmed more than 3 days after it was added is never posted;
- the previous month's line with a link to its monthly page, from the 7th of the month;
- a reply, "Retracted: <reason>", under the post of an outage retracted in the last 30 days. A link in the reason to one of the site's own pages stays a link; any other shows as "(link removed)". Only a reply that starts "Retracted:" counts as one: your own replies under a post don't stop it.

Each post links only to the site's own pages, with a card for the page: no jokes, no hashtags, nothing of CyberSquirrel1's name. Nothing is committed: what has been posted is read back from the account's last 30 days of posts. A deploy that failed (a red smoke test or Lighthouse) holds its posts until the next green one, the daily deploy at the latest. To see what a run would post, run `npm run post -- --plan` (add `--now 2027-01-07T06:00:00Z` for another day).

**Switching it on**, once:

1. Create the account at <https://bsky.app>, named after the site, **Glonzo Tracker**, with a handle of your choice (a `.bsky.social` one, or a domain of yours later).
2. Its bio: that it is automated, that outages are found with an AI model's help and checked by a person, that it isn't CyberSquirrel1, and the site's link. For example: "Automated: new power outages from the Glonzo Tracker map. Outages are found with an AI model's help and checked by a person. Not affiliated with CyberSquirrel1. https://agelston91.github.io/outage-ops/"
3. Create an app password (Settings, Privacy and security, App passwords), with its access to direct messages left off. It isn't your account's password, and it can be revoked on its own.
4. Add two repository secrets (Settings, Secrets and variables, Actions): `BLUESKY_HANDLE`, the handle without the @, and `BLUESKY_APP_PASSWORD`, the app password.
5. Run Post once by hand with **label** ticked (Actions, Post, Run workflow): it adds the `bot` self-label to the account's profile, keeping its other fields, and says "The account's profile has the bot self-label."
6. In a pull request, set `"enabled": true` and `"handle": "<the handle>"` in `config/posting.json`. CI stays green: the tests check the file's shape and that its site is intake's, not its values. A merge that changes only `config/` starts no deploy (deploy.yml's paths), so after it merges, run Deploy by hand (Actions, Deploy, Run workflow): its green run starts Post, which posts, and the About and Data pages link the account (they show no link while the handle is empty).

**Switching it off:** set `"enabled": false` in `config/posting.json`; it takes effect with the next deploy's run, and a config-only merge starts no deploy, so run Deploy by hand after it. For an urgent stop, without a commit: disable the workflow (Actions, Post, the "…" menu, Disable workflow), or delete the `BLUESKY_APP_PASSWORD` secret.

**By hand:** Actions, Post, Run workflow, on `main` only. Without label it plans and posts as after a deploy, but from `main`'s head, which may not be deployed yet: its posts could link a page the site doesn't have yet. Prefer running Deploy, whose green run starts Post.

**When a run fails or stops:**

- **401**, "Bluesky refused the account": the handle or the app password is wrong, or the app password was revoked. The run posts nothing more and fails. Make a new app password and replace the secret. If you changed the account's handle, update `BLUESKY_HANDLE` and the handle in `config/posting.json` too.
- **429**, "Bluesky asked for fewer requests", while reading the account's posts or posting: the run stops and passes; the next deploy's run goes on from there. Any other failure to read the account's posts fails the run, as nothing can be posted without knowing what was.
- "The plan was refused, and nothing was posted": the plan job's plan broke a rule (a link off the site, a text over 300 graphemes, a link without its facet, a field a post can't have). Nothing was posted; tell the session that maintains the code.
- Any other error skips that post; the next run tries it again, while it is within its 3 days. One whose answer never came (a 5xx, a timeout) counts toward the day's 5, as it may have been posted.
- A planned post that would break a rule (a headline that still holds a link after cleaning, a place too long for any headline) is dropped from the plan alone, with a line saying why, and the rest are posted.

## Roll back

Revert the commit that broke the site and push the revert to `main`:

```sh
git revert <commit>
git push origin main
```

The push deploys the site as it was. Data and code roll back together, and git history keeps both the mistake and the fix.

## Power grid

The map's optional Power grid layer (T5.5) shows the power lines, cables, substations and plants OpenStreetMap volunteers have mapped in the US and Canada. It is off by default, ODbL 1.0, and a database of its own (`DATA_LICENSE.md`).

**How it is built.** Downloads are https only. Geofabrik's `-latest` links redirect to the dated file with an http address on the same host, so the build follows that one hop itself, over https, and records the dated file in the manifest. `.github/workflows/grid.yml` runs every quarter (09:47 UTC on the 3rd of January, April, July and October, after Geofabrik makes its files, about 23:00 to 02:00 UTC) and by hand (Actions, Grid, Run workflow, on `main`). It runs in jobs. `plan` (then `plan-2` and `plan-3`, on new runners, if it fails) resolves every region's dated extract once, so all of them, re-runs included, are the same day's; a region whose newest file is a day ahead takes the newest day every region has. A region whose newest file is older than that (more than a day behind the newest day at least half the regions have) is taken at its own newest day instead of dragging every other region back, named in the plan and in the manifest's `lagging`, at most 45 days behind (`MAX_LAG_DAYS`) and at most 3 such regions (`MAX_LAGGING`; more means Geofabrik's extracts are out of step, and the plan fails); its objects that a current region also has are taken from the current one, as a border line can be in both files in two versions. One case is accepted: an object deleted from a current region since the lagging day, or retagged so the filter drops it, keeps its old form from the lagging region's file. Then one `region` job for each of the 19 regions in `config/grid.json`, one at a time, each with 330 minutes of its own, and up to three more passes on new runners for the regions that failed ("A region failed", below): it checks the free disk, downloads the extract and its `.md5`, keeps only `power=line`, `minor_line`, `cable`, `substation` and `plant`, and hands on the filtered file. A download that breaks off is resumed where it stopped, up to 5 tries. `build` checks that every region is there, from the plan's day (a lagging region from its own), merges them and makes one PMTiles file. Every region comes from Geofabrik: its five US regions, Puerto Rico, and Canada's 13 provinces and territories, each in its own folder (`north-america/canada/<id>/<id>-latest.osm.pbf`). Canada was one 6.47 GB file until 21 December 2026, too slow for one job's 330 minutes on Grid #3's day (0.28 MB/s); its largest part, Nunavut at 1.53 GB, takes about 91 minutes at that speed. Each job's setup (a runner, osmium, npm ci) takes 2 to 3 minutes, so the 19 jobs add about half an hour to a run. There is no fallback, so when Geofabrik fails no release is made that quarter. The `release` job checks the three files (sizes, SHA-256s, Geofabrik's extracts only, every region of the config, under `maxBytes`, a PMTiles version 3 file) and publishes them as the release `grid-<date>`, with the ODbL notice, and the `deploy` job starts Deploy. The run commits nothing and calls no model.

**How it reaches the site.** Each deploy's build job takes the newest `grid-YYYY-MM-DD` release, checks the file's name and SHA-256 against its manifest, and saves it as `public/grid/<file>.gz` (Pages gzips `.pmtiles` responses and applies a range to the gzipped bytes, but sends `.gz` files untouched). If there is no release, or anything fails, the step warns ("Grid") and the site ships without the toggle. The `deploy` job starts Deploy, on `main`, once the release is out (since `phase-5/grid-rerun`; Grid #4's release waited for the next one). If it warns that the deploy couldn't be started, run the Deploy workflow by hand, or wait for the daily one.

**Withdrawing a bad release.** The grid doesn't roll back with git: the site serves whichever `grid-YYYY-MM-DD` release is newest. To take one back, delete it (Releases, the release, Delete; tick "also delete the tag"), then run Deploy: the site goes back to the release before it, or ships without the toggle if there is none. Drafts and pre-releases never reach the site.

**When a build fails.** A failed run publishes nothing, and the previous release stays live.

- **Too big** (`over maxBytes`, or tippecanoe stopping on a tile it can't make small enough): in `config/grid.json`, raise `lowMinzoom` from 10 to 12 first; if that isn't enough, take `"minor_line"` out of `kinds`. Commit, then run the workflow by hand.
- **A region failed**: the run tries it again by itself, on a new runner, in up to 4 passes: `region`, then `region-2` to `region-4`, each one region at a time from the same plan. After each of the first three, a small job (`left`, `left-2`, `left-3`) lists the regions with no file made since the plan, and its "Grid" annotation names them. When `region-4` fails too, the passes are used up: the run fails, nothing is released, and the previous release stays live. **Until the first real run with them, the plan's new runners, the passes, the connect test and the deploy's start have only run in tests:** on that run, look at `planned`, `left` and `region-2`, and that Deploy started.
  - **When the passes are used up**, read the failed `region-4` job's "Grid timing" notice first.
    - A refused connection: open the run and use **Re-run failed jobs**. It runs the failed regions again with the same plan, then `build` and the release (if a `plan` or `plan-2` job is red too, it plans again: see "The plan failed"). It may also repeat a region an earlier pass had failed on, which only costs time.
    - A slow day: the same, but some hours later or the next day, not straight away. The plan's and the regions' files last 7 days.
    - A 404, a checksum that doesn't match, osmium's error or a full disk: a new runner won't help. The notice names the file or the cause.
  - **Refused connections** (curl exit 7) belong to the runner, not the hour. On 27 December 2026 Geofabrik refused 9 of 42 region jobs (Grid #4 and Grid #5), about 1 in 5, while the next job, on another runner, connected within 10 to 60 s; Grid #4's regions all passed on new runners. At that rate all 4 passes would refuse some region in about 1 run in 25, and all 3 plan jobs in about 1 in 100.
  - **The connect test.** A region's `.md5`, its first request, is tried only 3 times, waiting 30 and 60 s, whatever passing failure it met: a refused connection, a timeout, a 429 or a 5xx. If the last try got no answer at all (no connection, a timeout, a connection that broke), the job logs Geofabrik's addresses and a 5-second connect test to each IPv4 one ("connect test: … failed (curl exit 7), … answered (HTTP 200)"). If one answers, curl is held to it until it isn't reached any more; if none does, the job fails and the next pass gets a new runner. All failing means the runner can't reach Geofabrik; only some failing means those addresses don't answer this runner. Note what it says in the handoff.
  - **Other passing failures**: the plan's HEAD requests and a download are each tried 5 times, waiting 30, 60, 120 and 240 s, 7.5 minutes in all; a download resumes where it stopped. A 404 fails at once, naming the file.
  - **The plan failed:** it is made again on a new runner, by `plan-2` and then `plan-3`; no region is tried until one passes, and `plan-3` failing fails the run. Each has 15 minutes, and tries its requests again only in its first 10: past that it fails with "the plan's 10 minutes of trying again are used up" and curl's reason. After `plan-3`, the reason says what to do. No answer (curl's "Failed to connect" or a timeout; "couldn't check <region>'s file for <day> … a new runner may reach it"): **Re-run failed jobs**, for a new runner. A 408, 429 or 5xx means Geofabrik is busy, and "has no file for <day>" (a 404) that it was making today's: run Grid again in a few hours. A `plan` or `plan-2` that fails stays green, whichever step failed, so a later "Re-run failed jobs" keeps the plan. The exception is one cut off by its 15 minutes, or whose runner was lost: it ends red, and "Re-run failed jobs" then plans again and builds every region again. Accept that, or start a new run.
  - **A `left` job failed** (GitHub's list of the run's files couldn't be read in 3 tries). `left-3`: nothing was built, even with every region's file there, so use **Re-run failed jobs**. `left` or `left-2`: the next one carries on, so when the release is out the run is red and there is nothing to do.
  - **Starting afresh:** **Run workflow** starts a clean new run. **Re-run all jobs** makes a new plan in the same run, and every region is built again from it: files from before the new plan don't count. Use either if a re-run can't find the first attempt's files. GitHub doesn't promise that it does, though it did on Grid #4's second and third attempts; Geofabrik keeps its dated extracts about a week.
- **A region Geofabrik stopped updating**: Yukon's daily files stopped after 1 December 2026 (its folder keeps only the 1st-of-month files), so its `-latest` leads to an older file than the others'. The plan takes it at that day, and the Data page says so ("Yukon's as of 1 December 2026"). Nothing to do while it is under 45 days behind, which covers the run on 3 January 2027 (32 days). Yukon's 1st-of-month files may be only the kept dailies of a stopped build, not new monthly ones: if no newer file comes, yukon-261201 is 45 days behind on 15 January, so from about 16 January every fresh plan fails ("Run workflow" and "Re-run all jobs" alike; "Re-run failed jobs" keeps a plan that passed, unless a `plan` or `plan-2` job is red), and the April run fails unless Geofabrik resumes Yukon. So before the April run, look at Yukon's folder on download.geofabrik.de. When the plan fails with "<region>'s newest file is <day>'s, N days behind the others'": if Geofabrik has moved or renamed the region, fix its address in `config/grid.json`; if it has dropped it, dropping it here is a code change for a session: the region out of `config/grid.json`, and the coverage the site states ("US and Canada" in `packages/site/src/pages/data.astro` and `packages/site/src/components/MapView.astro`) said with the gap. Then run Grid by hand. A region's file that is missing altogether (a 404 at the plan) is the same: the plan names it.
- **Disk**: the build stops before a download when the runner has less than the extract's size plus 1 GB free.
- **Out of time**: each region's step has 330 minutes and its job 350, of the 360 GitHub gives a job on its own runners, so a slow day costs its slow regions, not the whole grid. A region that times out is tried again in each later pass, up to 350 minutes each time, so a slow day can keep the run going for many hours. You can cancel it (no build or release follows a cancel) and run Grid again on a better day. Grid #1 (4 December 2026) ran out the 180 minutes its one job had then; Grid #2 (9 December) took 15,046 s, 14,337 of them downloading, Canada alone 6,724 s; Grid #3 (14 December) failed on Canada, which reached its 330 minutes with 86% downloaded at 0.28 MB/s.

**Where the time goes.** Each job prints a line with the time (UTC) for each stage, and posts its own "Grid timing" notices:
- `plan`: each region's address and size, and the time its lookup took;
- each `region`: its download (with the speed, and any try resumed after a wait), md5 and filter, with the time its `.md5` and date took;
- `build`: the merge, the export, the counts of each kind, and tippecanoe's start and finish.

A long stage adds a line every 5 minutes saying how far it has got: the bytes downloaded so far, or tippecanoe's latest progress line. tippecanoe's own lines are printed as they come, at most one progress line a minute. A tile over tippecanoe's 500 KB limit doesn't fail the build: tippecanoe encodes it again at a lower detail, which leaves out of that tile the lines too short to show at it. The first three such tiles get a line of their own, and the heartbeat and tippecanoe's finish line count them. If the count grows, raise `lowMinzoom` as for **Too big**.

On GitHub the stage lines also go into "Grid timing" notices, every 40 minutes (8 at most, by 320 minutes) and once at the end. The step runs node with `exec`, so a cancel or the step's timeout sends GitHub's stop signal to the build itself, which posts its last notice with the stage that was running, how far it had got and `stopped by SIGINT` (or `SIGTERM`). A notice keeps under GitHub's 4,096 characters: when the lines don't fit, it holds the newest, after a line counting the ones left out. Unlike the log, notices can be read without signing in: on the run's page, or at `https://api.github.com/repos/<owner>/<repo>/check-runs/<job id>/annotations` (the job id is the number after `/job/` in the job's address).

**`maxBytes`** is T5.3's 80% line (800,000,000 bytes) less the site's `dist/` without the grid, rounded down to 10 MB: 780,000,000 from 16,121,062 bytes on 4 December 2026. Reset it whenever the size table's "Site without the grid" row has grown past that.

To build it on Linux or macOS: `npm run grid:build` (about 19 GB of downloads, in 19 regions), or `npm run grid:build -- --from <folder>` on extracts you have.

## DOE reports, once a year

The map's "DOE reports (US)" layer and the `/official/` pages read DOE's Form DOE-417 annual summaries (T5.4). DOE posts each year's summary in the next spring, and sometimes changes an old one; the monthly DOE check fails when it has. Then, on this machine (Excel is needed once per `.xls` file):

1. `npm.cmd run official:download`. New files go into `data/raw/oe417/` with a line each in `SHA256SUMS` and `VERSION`; a changed file is saved beside the old one, dated, never over it.
2. Convert each new `.xls` to `.xlsx`, once, into `data/official/oe417/converted/` under the same name. Excel runs with macros forced off and opens each file read-only:

   ```powershell
   $excel = New-Object -ComObject Excel.Application; $excel.Visible = $false; $excel.DisplayAlerts = $false; $excel.AutomationSecurity = 3; $out = (Resolve-Path data/official/oe417/converted).Path; Get-ChildItem data/raw/oe417/*.xls | ForEach-Object { $to = Join-Path $out ($_.BaseName + ".xlsx"); if (-not (Test-Path $to)) { $wb = $excel.Workbooks.Open($_.FullName, 0, $true); $wb.SaveAs($to, 51); $wb.Close($false) } }; $excel.Quit()
   ```

   For each new year, check three rows against DOE's PDF of that year: the date, the area and the customers.
3. `npm.cmd run official:import`. An unknown header or event type stops it, naming the file and row: add the type to `data/reference/oe417-types.json` with the family it belongs to (PLAN.md T5.4 lists them), or the header to `HEADERS` in `packages/pipeline/src/official/parse.ts`, and run it again. An area read as the wrong states (a county list that names a state) goes in `data/reference/oe417-area-exact.json`, the whole area in lower case with its codes. Read the values it lists as not read (DOE's typos, words for a figure): they are kept as DOE wrote them. Read the unplaced outages it lists (no state could be read, or no date): they stay off the map. A link whose event is gone is left out of the site with a build warning, and its incident is proposed again.
4. `npm.cmd run validate` (it checks every event's cause against `oe417-types.json` and every state against `us-anchors.json`), then start the desk and press V: decide every candidate (Y links when the news outage was DOE's event or part of it; N dismisses). The header's open work counts them. F lists the linked pairs, where N unlinks one, including a link to an event the import no longer produces.
5. Publish with `npm.cmd run publish`, which stages all of `data/`.

`npm run official:anchors` rewrites `data/reference/us-anchors.json` from GeoNames; check each anchor on a map (it should be well inside its state) before committing it. It changes only when GeoNames does.

## Monthly spot-check

CyberSquirrel1's habit, kept: once a month, check three incidents picked at random.

```sh
npm run spot-check -- --site https://<owner>.github.io/<repo>/
```

For each incident it prints:

1. Open the incident's page. Do the date, place, cause and counts match the sources?
2. Use **Show on map**. Is the point where the place is, and hollow if it's only approximate?
3. Open every source, and its Wayback copy where there is one. Does the link still work?

Fix anything wrong in the data, never by hand in `dist/`. For an archive row, correct it at the review desk (P), which adds a line to `data/overrides/corrections.csv` with the story's link and a note and runs the migration, or add the line by hand (`data/overrides/README.md`, with the time) and run `npm run migrate:cs1`. Open an issue for anything you can't fix at once.

When the source is gone, its Wayback copy stands in. If neither can be read, say so in the issue rather than guessing.

Last, read the size table in the summary of the latest Deploy run (Actions, Deploy; "Size" under Deploy above). A warning there goes to the owner with its numbers. Check too that the latest Grid run published a release this quarter, and that the map's Power grid toggle turns on and shows its date.

Then run the auto-publish gate's report (below) and keep its figures with the spot-check's notes.

## Auto-publish gate

`npm run gate:auto` says whether machine-read items could skip a person (T5.2). It only reads: the review log (`data/reviews/`), the incident files, `data/eval/` and the reference lists. It writes nothing, calls no model and says nothing about open queue items, so the desk stays blind. It exits 0 only when the gate is met. It publishes nothing either way: what happens once it is met is T5.2b, and the owner decides it.

```powershell
npm.cmd run gate:auto
```

**Reading it.** The four lines at the top are the conditions, each `pass` or `FAIL`, with the owner's bar from `gate` in `config/intake.json`:

1. **Outage precision on the gold set:** the newest line of `data/eval/scores.jsonl` for the current setup and the current `gold.csv` (at least 0.95). "No score" means the model, effort, prompt or reference lists changed since the last eval, or `gold.csv` did: run the eval (below).
2. **Days between the first and last eligible decisions:** at least 28.
3. **Eligible decisions:** at least 100.
4. **Eligible decisions left unchanged:** at least 95%. A reject or a merge counts as changed: the machine would have published something a person turned down.

A decision is **counted** when it is an approve, reject or merge read only by the current setup (model, effort, prompt and the prompt's hash, which changes with the cause, agent and target lists), with no lead among its articles. A new setup starts the count again, so the report says "0 counted" after any such change. A counted decision is **eligible** when its reading had confidence 0.9 or more, a high geocode, no flags, nothing near, 2 independent sources (copies of one headline, platforms and tips don't count), and its incident isn't a cyberattack or vandalism, has no deaths, a full date and a pin at city or point. An eligible approval is **unchanged** when the reviewer changed only the title, its English, species, holiday, notes or sources, the incident still lists every article's link, and no correction of another field or retraction followed within 90 days.

The figures below the conditions show where the rate comes from: by confidence, by reviewer (with approvals made in under 5 seconds, which say the card wasn't read), the fields changed, the reject reasons, missed duplicates, approvals fixed later, live outage precision, seconds per decision, and the review minutes a day that auto-publishing could save at most.

**Monthly**, with the spot-check: run it and keep its figures with the notes. While it isn't met, nothing is to be done; a figure that gets worse (more under-5-second approvals, more fields changed) goes to the owner.

**After any change of setup or gold.csv** (a new model or effort in `config/intake.json`, a new prompt, an edit to the cause, agent or target lists, or new gold labels): run the whole eval once, which appends a line to `data/eval/scores.jsonl`, and commit that line. A `--rescore` or `--gold` run appends nothing.

```powershell
$env:ANTHROPIC_API_KEY = [Environment]::GetEnvironmentVariable("ANTHROPIC_API_KEY", "User"); npm.cmd run eval:extract; Remove-Item Env:ANTHROPIC_API_KEY
```

**When it first says met:** run it again with `--sample 20`. It lists 20 eligible unchanged approvals at random, by date, each with its incident and first link. The seed comes from the data, so the same log gives the same sample; the heading names it, and `--seed <n>` picks another. Check each against its sources as for the spot-check, and send the report and what the re-check found to the owner, for T5.2b's questions (how qualifying items reach the map and how the site shows them).

```powershell
npm.cmd run gate:auto -- --sample 20
```

A line of the log that fails its schema, or names an incident that doesn't exist, stops the report with its file and line: `npm run validate` says the same, and the line is fixed like any other data.
