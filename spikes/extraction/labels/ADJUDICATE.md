# Brief for the third labeller (T3.3)

Two labellers labelled the same articles on their own, following `spikes/extraction/labels/BRIEF.md` and `data/eval/LABELING.md`. You settle every article where they differ. Read both files in full first, and the "Data model" section of `docs/DESIGN.md`.

## Your input

`spikes/extraction/labels/disputes.json` lists each disputed article: its `id`, the `fields` that differ, and both labellers' rows (`a` and `b`) with their notes. The article's text is `data/cache/article-text/<id>.txt` (when it is missing, the article was labelled from its headline: find the headline in `spikes/extraction/labels/batch-*.json`).

For each disputed article, read the whole text again and decide every field yourself. You aren't choosing between the two rows: either may be right, or neither, and a field they agree on can still be wrong. Label only what the text says; don't open the link or search the web.

## Your output

Write `spikes/extraction/labels/decided.json`: a JSON array with one full row per disputed article, in the same shape as the labellers' rows (`id`, `is_power_outage`, `cause`, `agent`, `date`, `city`, `region`, `country`, `customers`, `duration_min`, `notes`). In `notes`, in your own words and without quoting the article, say what you decided for each disputed field and why, in a sentence or two.

Run `node spikes/extraction/labels.ts check spikes/extraction/labels/decided.json` and fix every problem it prints. Reply with the number of rows, and the decisions that were closest calls, each in one line. Don't edit any other file.
