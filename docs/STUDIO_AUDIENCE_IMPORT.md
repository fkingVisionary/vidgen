# Add channel measurements from a spreadsheet

Use one local workbook per channel. Start with a saved copy of the audience workbook containing the registered uploads and their master fingerprints. The CSV adds performance measurements to this inventory. Keep the workbook as your source of upload timings, creative choices and decision history.

## First import

1. Open **Audience insights** and load the workbook. Choose a measured workbook for real uploads. Example rows belong only in a demo workbook.
2. Download its CSV template. Open the sheet with comma separators and set the first four columns to text to preserve IDs, leading zeroes and SHA-256 fingerprints. Keep the original header and column order.
3. Choose one upload and one completed age. Enter the cumulative measurements for the period from publication to that age. Leave unavailable fields blank. Enter zero only if the measurement was zero.
4. For retention, copy the first five cells into a new row for each point. Fill only the two rightmost cells on each point row. Keep metric rows and point rows separate. Delete unused rows or leave their measurements blank.
5. Save as UTF-8 CSV. If needed, advance the workbook's reporting date to the actual observation time. Import the CSV into the same workbook. Verify the channel and age, then save the updated JSON workbook before leaving the page.

Map the measurements from your own exported reports into this template. Keep account credentials, viewer information and free-text notes out of the sheet. This is an offline workflow. Data completeness, observation times and file identities depend on the supplied records.

## Command-line workflow

Run from the repository root with the workspace dependencies installed. Set `book` to the absolute path of your existing workbook. The following commands create a new private directory so each output is separate from the original.

```sh
work="$(mktemp -d)"
pnpm --silent studio:audience template "$book" > "$work/new.csv"
```

Fill and save the new CSV as described above, then import it. Check that the first command succeeds before using the resulting workbook.

```sh
pnpm --silent studio:audience import "$book" "$work/new.csv" > "$work/updated.json"
pnpm --silent studio:audience csv "$work/updated.json" > "$work/all.csv"
```

To advance the reporting time while importing, provide an ISO timestamp after the CSV path, for example `2026-12-02T09:00:00+10:00`. Use your actual reporting time and a fresh destination file. The date must include a timezone and cannot go backwards.

## Choose comparable windows

The template includes six ages per upload. Use **1, 24, 72, 168, 672 or 720 hours** after publication. The last three mean 7, 28 and 30 days. A 28-day measurement and a 30-day measurement remain separate.

For an upload published at 09:00 Brisbane time on 1 December, the 24-hour row covers activity through 09:00 on 2 December. If only the 72-hour total is available, fill the 72-hour row and leave the earlier observations unknown. Never subtract the first day's counts from a later total. If a source report only covers calendar days, check that the actual start and end match the requested window.

## Fill the fields

| Field | What to enter |
| --- | --- |
| `source`, `channelId`, `videoId`, `masterSha256`, `ageHours` | Copy these five identifiers exactly from the template on every row. |
| `views` | Total views. Each new upload and age combination needs this value. |
| `engagedViews` | Shorts only. Enter the measured engaged count if available. It cannot exceed views. |
| `watchSeconds` | Total watch time in whole seconds for the same period. Use the watch time corresponding to engaged views for Shorts. Keep an unknown denominator blank. |
| `impressions` | Measured impression count for the same period. |
| `ctrPercent` | Impression click-through percentage from 0 to 100. Use 4.25 for 4.25%. A rate requires positive impressions. Do not infer it from total views. |
| `subscribers` | Net subscriber change in whole people, including losses such as −3 entered as `-3`. |
| `linkShown`, `linkClicks` | For a Short linked to a registered episode, enter matched link exposures and clicks when directly measured. Clicks require exposures and cannot exceed them. |
| `atSeconds` | Point position measured from the start of the actual uploaded video. Use up to three decimal places. |
| `retentionPercent` | Retention at that position. Use up to two decimal places. Values above 100 can represent repeated viewing. The supported range is 0 to 1000. |

Use plain numbers with a decimal point. Omit thousands separators, formulas, percent signs and scientific notation. In this CSV, 30.125 seconds and 82.35 percent become 30,125 milliseconds and 8,235 basis points in the JSON workbook.

The following example shows only the **last ten columns**. Each row also needs the same five template identifiers.

| views | engagedViews | watchSeconds | impressions | ctrPercent | subscribers | linkShown | linkClicks | atSeconds | retentionPercent |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1200 | | 237600 | 18000 | 4.25 | 8 | | | | |
| | | | | | | | | 0 | 100 |
| | | | | | | | | 30.125 | 82.35 |
| | | | | | | | | 60 | 71.20 |

## Updates and error handling

- You can import later ages, additional retention points and measurements that were previously blank. Exact replays are harmless. Row order is immaterial.
- A conflicting value, swapped master, unknown upload, different source or incomplete observation window rejects the entire batch. Correct the affected row and retry. An existing nonblank value cannot be cleared or overwritten through CSV.
- Retention positions must fit the video duration. Two entries at the same millisecond must agree. Keep unsupported or unavailable points out of the file.
- A spreadsheet export of recorded measurements includes the identifiers and metrics only. Keep it private because channel performance may still be sensitive.
- Each CSV is limited to 64 MiB and 210,000 data lines, each up to 1,024 ASCII characters. Quoted fields, LF, CRLF and an optional UTF-8 byte-order mark are supported. Use one line per record. The resulting JSON workbook limit is 16 MiB with up to 500 uploads, 5,000 retention points per upload and age, and 200,000 points overall.
