# Full episode QA

Open **More → Full episode QA** at `/episode-qa` in the owner’s customer rehearsal. This is a local evidence viewer. Import the generated `evidence.json` for one cut or compare two cuts. The tab reads JSON locally. The MP4 stays on the test machine. The downloadable summary leaves out appearance observations and reviewer names.

The [continuity benchmark](STUDIO_BENCHMARK.md) checks isolated judge decisions on short clips. This check follows one whole anthology timeline. It never calls a provider, contacts a judge, reads a database, runs an editor, changes an order, issues approval or publishes anything. The [single-film handoff](STUDIO_EDITOR_CONTRACT.md) and its independent delivery checks remain separate.

## Try a five-story rehearsal

Use an isolated checkout with workspace dependencies and a trusted local FFmpeg 7+ build. The media commands need FFmpeg and FFprobe with the `fd` protocol. The synthetic fixture also needs libx264, AAC, lavfi and a local sans-serif font. Set `FFMPEG_PATH` and `FFPROBE_PATH` only for trusted local binaries. Use absolute paths because the package shortcut runs inside the API package.

```sh
work="$(mktemp -d)"
pnpm --silent studio:episode fixture "$work/demo" --revision
pnpm --silent studio:episode compare "$work/demo/evidence.json" "$work/demo/revision/evidence.json" --allow story-3
```

The fixture builds two 30-minute MP4s, each with five six-minute stories, embedded chapters and an audio pip at each cut. The simple 320 × 180 animation uses four-second loops at 6 fps. It exercises a full decode without needing a production render. Allow around 100 MB of free space for the pair. Without `--revision` only the first cut is created.

- **Cut 1** deliberately gives Fern a purple coat instead of the approved yellow coat during story 3. Four scripted observations should fail.
- **Cut 2** corrects the coat. With only story 3 authorised, the comparison should report one changed story, four untouched stories and no unexpected changes. Omit `--allow story-3` to see the isolation failure.
- Both passes use synthetic observations supplied by the fixture. Both stay ineligible for real release. The CLI rejects an MP4 with the built-in synthetic marker under a measured plan. Metadata and JSON can be modified, so always establish provenance separately.

## Inspect an independent export

1. Obtain a copy of the final, closed MP4. Leave any file still being written alone. Use the dashboard’s template or generate one locally.

   ```sh
   pnpm --silent studio:episode template "$work/ticket"
   ```

2. Edit `ticket/plan.json` before reviewing the export. Set an episode ID, version, total duration and a timeline of 1–30 stories within 1–120 minutes. Give each story its approved ID, exact embedded chapter title and planned start. Use absolute integer milliseconds from zero throughout. Add appearance checkpoints to both halves of each story. Use `episode` scope for a recurring character with a fixed look across stories. Use `story` scope when the reference can legitimately change between stories. Use consistent short labels for appearance descriptions. Leave every observation, measured field and reviewer blank as `null`. Keep the approved plan separate from the review.

3. Prepare a blank observation sheet tied to the plan and the exported bytes.

   ```sh
   pnpm --silent studio:episode prepare "$work/ticket/plan.json" /absolute/path/to/cut.mp4 "$work/review"
   ```

4. Give the reviewer the MP4 and `review/observed.json`. The sheet omits reference looks and expected cut times. Fill only its blank fields.

   | Field | What to enter |
   | --- | --- |
   | `reviewer` | A short independent reviewer label distinct from the version |
   | `stories[].cutMs` | The first visible frame of that story |
   | `visualCueMs` and `audioCueMs` | The observed visible and audible instants of the same event, such as a clap, within the story |
   | `appearances[].observed` | The visible appearance at the listed checkpoint, using the shared label vocabulary |

   Leave unknowns as `null`. Do not copy planned timestamps into unknown observations. Keep IDs and checkpoint order intact. The reviewer should not enter private details, credentials or paths.

5. Independently probe and decode the same immutable export.

   ```sh
   pnpm --silent studio:episode inspect "$work/ticket/plan.json" "$work/review/observed.json" /absolute/path/to/cut.mp4 "$work/checked"
   ```

   The checker validates the plan and master digests, reads embedded chapters, scans the audio and video tracks through the last frame and writes `checked/evidence.json`. Use that file in the dashboard. Each output directory must be new. The command refuses existing destinations and leaves incomplete output for diagnosis.

6. For a revision, keep the original approved timeline and references. Change `version` and set `revision` on the new plan to an object containing the prior `version` and prior master `sha256` from `media.sha256`. Repeat preparation and inspection for that MP4. Compare the two evidence files, specifying only the IDs approved in advance, for example `--allow story-2,story-4`. The default allows no changed stories. A revision evaluated alone needs its baseline to verify isolation.

## Interpret the result

- **FAIL** flags discrepancies such as an appearance mismatch, wrong embedded chapter title, unauthorised change or large timing error. **REVIEW** includes missing observations, insufficient coverage and borderline timing. **PASS** means the supplied checks passed. Require `eligible: true` for a measured result and still review the master. The command exits successfully when it produced a report, including reports with findings. Invalid input or a failed decode gives a nonzero exit.
- Timing thresholds use absolute differences. Audio/video offsets above 80 ms need review and above 150 ms fail. Runtime and observed story starts use 150/500 ms. Embedded chapter starts compared to observed cuts use 500/1,000 ms. Content drift measures the change in offset between the first and last paired cue. Timestamps alone cannot establish lip sync or identity. Character checks compare the independent labels exactly and cannot see unobserved changes.
- The first decoded frame in each track at or after each planned cut measures transport alignment. Story fingerprints combine decoded video and PCM frame hashes, format and presentation timing in fixed plan intervals. A packet spanning a boundary belongs to the story where it starts. Keep the same local toolchain for both cuts. Re-encoding or different audio frame grouping may flag visually equivalent stories. Inspect such differences manually. An altered chapter cannot move the fingerprint boundaries.
- Inputs are local regular files. The CLI accepts at most 1 MiB per JSON, 32 GiB per MP4, one video stream up to 4096 × 2160 pixels by area and one audio stream up to eight channels at 192 kHz. Each subprocess has a 30-minute timeout and the combined decoded frame count is capped at two million. Use a trusted offline workstation for large files. The checker cannot authenticate an observer, establish creative quality, verify rights or certify a production master.
