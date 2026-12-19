# Audience insights

Use this after publishing to compare episodes or Shorts from a single channel. It is available to owners in **More → Audience insights** (`/audience`), including personal workspaces with billing off. It runs in your tab or from the local command line. There is no YouTube connection, scheduled import, server storage, editor integration, generation job or paid call.

## First run

1. Open **Episodes**, choose **7 days** and inspect the synthetic example. Eight episodes have a seven-day reading, one is overdue and one is still too new. Select **Retention** to find the largest changes and locate them on the story timeline.
2. Open **Learning**. Compare the median 30-second retention for the two openings. Review the contributing episodes, approve a test with a reason and download its brief. The example uses invented performance data.
3. **Download workbook** to save your work before leaving, refreshing or changing channels. Load it later through **Import and export → Import workbook**. A full workbook includes titles, fingerprints, costs, creative labels, curves and decision history. Keep it private. A brief includes private notes. A summary omits identifiers, titles, labels and notes but still includes business metrics and costs.
4. For real use, select **Start a channel workbook**. Keep a separate file per channel. Set **Report through** to the actual measurement cutoff with a timezone. Advance it as new measurements arrive. This determines which snapshots are due and sets the baseline date for decisions.
5. **Register a published upload** using a unique local ID, its publication time, duration and SHA-256 of the uploaded master. Optional [episode inspection](STUDIO_EPISODE.md) JSON supplies timing and master identity for episodes. Only the matching cut is accepted. An inspection alone does not establish publication. Record the production cost in USD when known. Link a Short to its registered episode when appropriate.
6. Label the opening, title style, thumbnail and pace consistently. Choose the labels before reviewing performance so a strong video does not change your definition of a group.
7. **Enter a snapshot** by hand or use the [CSV template and import guide](STUDIO_AUDIENCE_IMPORT.md). Use cumulative totals for exactly 1, 24, 72, 168, 672 or 720 elapsed hours since publication. Leave unknown fields blank. A measured zero is different from a missing reading. The template is a local format. Map exported analytics into its fields before importing.
8. Check the measurement reminders, then download the updated workbook. An identical CSV replay is safe. A conflict rejects the batch. Keep prior versions in case a source later corrects a measurement.

## Phase 21 · Reading the results

- **Overview** compares one age and format at a time. Never add cumulative totals across ages. Impression click-through rate is weighted by measured impressions. Average viewing time uses episode views or engaged Short views matched to watch time. Cost per watch hour uses only uploads with both cost and watch time. Check coverage before comparing.
- **Shorts** show direct clicks per measured link exposure for explicitly linked episodes. Clicks cannot establish how many people watched the episode, subscribed or made a purchase.
- **Retention** maps readings to elapsed time on the published master. Enter points as seconds and percentages, one pair per line, for example `30,82.35`. Repeated viewing can exceed 100%. The chart marks estimates and preserves gaps. Interpolation requires points no further apart than 5% of runtime, bounded below by 0.5 seconds and above by 30 seconds for episodes or 3 seconds for Shorts. Time-weighted averages require 80% coverage. Highlighted moments change by at least five percentage points within 30 seconds for episodes or three seconds for Shorts. A drop near a transition is a prompt for inspection, not proof of the cause.

## Phase 22 · Testing a creative choice

The comparisons use the most common label as a reference and up to three alternatives by source count. Episode openings use retention at 30 seconds. Short openings and pacing use average percentage viewed. Titles and thumbnails use impression click-through rate. Several Shorts from one episode count together.

A suggestion becomes eligible for owner review only when both approaches have at least three independent samples. At least two thirds of eligible uploads need a label and two thirds of each group need usable results. Each contributing upload needs 100 views (100 engaged views for Shorts) for viewing metrics or 500 impressions for click-through. The two typical runtimes must be within 25%. The comparison is held back when a second recorded choice also separates both groups.

A median gap must survive removing each source in turn. The practical thresholds are three percentage points for viewing metrics and half a percentage point for click-through. These are screening rules, not statistical significance tests. Topics, release timing, missing observations and audience mix can explain a difference.

- **Approve test** adds an experiment to the next brief. **Decline** records why you passed. **Undo decision** adds a version and preserves earlier notes. If a comparison moves out of the current list, use **Decision history** to withdraw it.
- Try one change at a time across comparable releases. Collect the same measurement at the same age. Updated supporting data removes a stale approval from the current brief. The original test remains visible for follow-up until withdrawn or superseded.
- Follow-up compares the original labels using only uploads published after the recorded cutoff. Linked Shorts also require a later parent episode. Outcomes show whether evidence is still accumulating, unclear, repeated or reversed. Changing a brief never edits a master, publishes content or starts a job.

## Local command line

From the repository root, use absolute input paths and redirect output to a fresh private file. The commands write to standard output. Shell redirection to an existing input file can truncate it before the command runs.

```sh
set -e
work="$(mktemp -d)"
pnpm --silent studio:audience demo > "$work/channel.json"
pnpm --silent studio:audience report "$work/channel.json" 168 episode > "$work/report.json"
pnpm --silent studio:audience summary "$work/channel.json" 168 short > "$work/short-summary.json"
pnpm --silent studio:audience template "$work/channel.json" > "$work/template.csv"
pnpm --silent studio:audience csv "$work/channel.json" > "$work/observations.csv"
pnpm --silent studio:audience import "$work/channel.json" "$work/observations.csv" > "$work/replay.json"
```

For measured data, create a fresh workbook. Use the actual date and a channel ID of up to 64 letters, numbers, dots, hyphens or underscores beginning with a letter or number.

```sh
pnpm --silent studio:audience init my-channel 2026-12-19T10:00:00+10:00 > "$work/empty.json"
```

To add a published episode, prepare `upload.json` in the same directory. Replace the example values, especially the master digest. Durations here are milliseconds, costs are USD cents and unknown cost is `null`. A Short uses `"format": "short"` and an episode ID or `null` as `parentId`.

```json
{
  "id": "episode-01",
  "title": "A night at the observatory",
  "format": "episode",
  "parentId": null,
  "publishedAt": "2026-12-01T09:00:00+10:00",
  "durationMs": 1800000,
  "masterSha256": "replace-with-the-64-lowercase-hex-characters-from-your-master",
  "costCents": 16500,
  "features": { "opening": "Surprise first", "titleStyle": "Question", "thumbnail": "Portrait", "pace": "Brisk" }
}
```

```sh
pnpm --silent studio:audience add "$work/empty.json" "$work/upload.json" > "$work/registered.json"
```

Append an absolute inspection JSON path after the upload path to import that episode's timeline. The CLI requires the matching master digest and runtime in the upload file. Omit snapshots at registration. Populate them through the CSV template.

A private report includes a `workbookSha256` and a `comparisons` array. Create `decision.json` with that digest, the complete `proposal` object for the comparison you reviewed, an `action` of `test`, `decline` or `undo`, and a one-line `reason` of up to 240 characters. To withdraw an older decision, substitute its numeric `version` from `history` for `proposal` with `action` set to `undo`. The digest binds the decision to the parsed workbook. Regenerate the report after any change. Local history is editable and cannot authenticate an author or verify the supplied platform data.

```sh
pnpm --silent studio:audience decide "$work/channel.json" "$work/decision.json" > "$work/reviewed.json"
pnpm --silent studio:audience brief "$work/reviewed.json" 168 episode > "$work/brief.json"
```

Limits are 16 MiB per workbook, 500 uploads, 250 segments per upload, 5,000 points per age per upload, 200,000 points total and 500 decision versions. Archive completed workbooks privately. Use `pnpm --silent studio:audience --help` for the command list.
