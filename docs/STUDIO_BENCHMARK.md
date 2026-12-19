# Run the continuity benchmark offline

Use this test when comparing two editor or judge builds. It provides **18 synthetic clips** lasting six seconds each. The owner can measure missed defects, unnecessary interventions and the cost of independently confirmed fixes on matching material.

The benchmark never connects to a production editor, job queue, channel, database or paid model. Generation builds small H.264/AAC clips from original vector graphics and locally synthesised speech. It does not initiate a judge run or request any corrections. The example scores in the dashboard are invented to demonstrate the report.

## Prepare the blind pack

Use the development checkout on a separate test machine with workspace dependencies installed. Generation requires FFmpeg with the `flite` speech filter, the `slt` voice, `libx264` and AAC. Install DejaVu Sans for the title cards. The CLI honours `FFMPEG_PATH` for a trusted local executable. Use absolute paths because the package script runs from the API directory.

```sh
pnpm studio:benchmark generate /tmp/continuity-v1
pnpm studio:benchmark verify /tmp/continuity-v1
```

The destination must be new. The generator uses one encode at a time. If it stops early, retain that incomplete directory for diagnosis and choose a different destination. A complete pack contains the following files.

- `c01.mp4` through `c18.mp4` contain 480 × 270 video at 12 fps with mono audio. The spoken dialogue scenes use the speech amplitude in each frame to drive the mouth. This checks timing at frame resolution. It cannot judge individual phoneme shapes.
- `manifest.json` supplies per-clip direction, transcript, speaker, SHA-256 and the shared evaluation policy.
- `results-template.json` contains blank observations, the suite ID and a digest of the exact manifest bytes.

Give each build the **same original clips and manifest only** in a separate workspace. Keep the repository, dashboard, scoring key, prior reports and correction notes away from the tested judge. Do not train on the cases. Archive the original pack and record its digest separately. Font, encoder and speech-library versions can change rendered bytes. Reuse a saved pack when comparing versions.

## Collect observations

After running the builds separately under test conditions, copy `results-template.json` once per build and fill in each copy. Keep `source` set to `measured` only for genuine observations. Set `version` to the build identifier, including configuration when relevant. Preserve the IDs, suite and pack hash. The parser requires exactly one entry per clip and accepts files up to 256 KiB.

| Field | What to record |
| --- | --- |
| `verdict` | The original `pass`, `flag` or `review` decision before a human intervenes. |
| `issue` | Use `null` for pass. For flag or review, use the primary issue from the manifest vocabulary. |
| `judgeMs` and `judgeMicros` | Decision time in milliseconds and actual judge spend in millionths of a US dollar. |
| `attempts` | Total correction attempts, including failed and unnecessary regenerations. |
| `correctionMs` and `correctionMicros` | Total extra time and spend across all attempts. A ten-cent correction costs 100000 micros. |
| `review` | Enter `null` if no correction was tried or verification is pending. Otherwise record an independent review of the corrected output. |

Enter integer counters. With zero attempts use zero correction time, zero correction spend and `null` review. With attempts record positive elapsed time. Do not invent missing measurements. A reviewer should compare the corrected output to the source and brief, checking for new errors, before marking it fixed. An example review entry might look like this.

```json
{
  "reviewer": "QA-07",
  "verdict": "fixed",
  "evidence": "Reviewed corrected cut B at 00:03. The prop remains visible through the final frame."
}
```

Use `failed` when the correction was unsuccessful. Keep evidence short and free of private customer information, credentials and media URLs. Reviewer and version labels must be distinct.

## Check integrity and compare

```sh
pnpm studio:benchmark verify /tmp/continuity-v1 /tmp/baseline.json
pnpm studio:benchmark verify /tmp/continuity-v1 /tmp/candidate.json
pnpm --silent studio:benchmark score /tmp/candidate.json
pnpm --silent studio:benchmark score /tmp/candidate.json /tmp/baseline.json
```

`verify` recomputes the manifest from the 18 local clip hashes and the built-in instructions, then checks the optional run against that pack. `score` accepts observation files only. It does not reopen the clips. A comparison requires matching source and pack hashes. Check the digest against your archived copy. These checks establish file consistency. A reviewer must still establish how the run was collected and whether the correction evidence is genuine.

For the visual report, sign in to the local customer rehearsal as owner, open **Continuity benchmark** at `/benchmark` and import the completed observation files. The page reads the files locally. Keep original observations for future comparisons. The exported summary omits private review notes.

## Interpret the evidence

- Eight critical faults test clothing, prop persistence, narration, identity, frozen action, speech timing and unexplained changes of time and place. Detection requires flagging the right issue. A missed flag and a diagnosis of the wrong issue both count as a miss.
- Nine controls include an intentional still, a deliberate time jump and a new anthology story. Escalating or flagging a control is a false positive. Unnecessary regeneration rate counts correction attempts on controls divided by all attempts.
- A repeated sequence requires human review before regeneration. Treat that case separately from critical faults and clean controls.
- Cost per confirmed correction divides all correction spend, including failed and unnecessary attempts, by independently confirmed fixes of correctly detected faults. Judge spend is shown separately. With no confirmed fixes the cost per fix is unknown. Correction time is cumulative across clips. Concurrent executions can take less wall time.
- Deltas are candidate minus baseline. Review individual regressions, false positives and unverified attempts before adopting a version. This small controlled suite cannot estimate production accuracy or certify an entire 30-minute episode.

When the stimuli, labels or scoring rules change, assign a new suite ID, regenerate the pack and collect both runs again.
