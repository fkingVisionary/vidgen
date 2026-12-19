# Inspect an exported anthology

The pilot works on local copies of completed MP4s. Leave in-progress exports untouched. No studio account, database, production worker, upload or provider credentials are required. Use an isolated checkout with workspace dependencies and trusted local FFmpeg and FFprobe 7+ binaries supporting the `fd` protocol. The synthetic fixture also needs libx264, ALAC, Sharp and a local sans-serif font. Use absolute paths and fresh output directories. Allow about 250 MiB of temporary space for the pair.

## Replay a repair

Run from the repository root.

```sh
work="$(mktemp -d)"
p="$work/pilot"
pnpm --silent studio:pilot fixture "$p"
pnpm --silent studio:pilot verify "$p/baseline.json" "$p/candidate.json" \
  "$p/inventory.json" "$p/ledger.json" "$p/revision/master.mp4" "$p/original/master.mp4"
```

These are looping test drawings with synthetic tones and scripted observations. Both files use a four-second title, a 20-second presenter introduction, five unequal stories, four bridges and a conclusion. The intro chapter starts at zero. Each story gets a chapter. The beacon flashes with a pip one second into each segment.

| Check | Original | Revision |
| --- | --- | --- |
| Length | 30 min | 30 min 15 s |
| Story 3 at 11 min 42 s | Purple coat | Approved yellow coat |
| Story 4 | 17 min 14 s | 17 min 29 s |
| Isolation | Four appearance failures | Only story 3 changes. Five later segments shift. |
| Decision | Example only | HOLD even if the repaired cut passes |

Both video and audio are decoded. A synthetic pass cannot authorise delivery. A successful command means the report was produced. Always inspect the decision, findings and blockers.

## Prepare an independent check

1. Obtain a separate, completed copy of the master. Use a new directory for each command's output. The commands below assume `work` is an absolute private directory and `master` points to your copy.

   ```sh
   pnpm --silent studio:pilot template "$work/assignment"
   ```

2. Edit `assignment/plan.json` with the retained, approved timing, episode identity, version and character references. Keep all observations, media measurements and fingerprints blank. Plan five or six stories with one bridge between adjacent stories. Use exact contiguous starts for each part of the master. For a revision, supply `previousSha256` from the verified original, change the version, adjust authorised durations and update later starts. Keep unchanged roles, references, segment IDs and relative checkpoints stable.

   ```sh
   pnpm --silent studio:pilot prepare "$work/assignment/plan.json" "$master" "$work/notes"
   ```

3. Give the observer the video and `notes/observed.json`. The observer enters their reviewer label and records the actual visible and audible events without looking up the expected answers. Keep unknowns null. All times are integer milliseconds.

   | Field | Clock |
   | --- | --- |
   | `startMs` in the plan and `cutMs` in the observations | Absolute from the start of the master |
   | `visualCueMs` and `audioCueMs` | Relative to this segment, for the same synchronisation event |
   | `atMs` for each appearance | Relative to this segment. Keep the original checkpoint and fill only `observed`. |

4. Inspect the copy against the completed observation sheet.

   ```sh
   pnpm --silent studio:pilot inspect "$work/assignment/plan.json" \
     "$work/notes/observed.json" "$master" "$work/inspection"
   ```

5. Retain `inspection/evidence.json` alongside the assignment, observations and master. Repeat for any revision. Supply both evidence files, the separately retained approval and cost records, and **both** MP4s to `verify` in the order above. The revised video comes first among the MP4 arguments. Personal and customer evidence must remain separate.

## How isolation is checked

The inspector accepts regular local MP4s up to 32 GiB with a single video stream up to 4K and one audio stream up to eight channels at 192 kHz. It compares the opened file identity throughout probing and decoding, then rechecks the complete file hash. It reads embedded chapter starts and titles. A story chapter can begin with its preceding bridge. A conclusion chapter is optional.

Planned segment boundaries determine fingerprints independently of the embedded chapters. Video frames are assigned by presentation start, with time recorded relative to that segment. Audio is split at the nearest sample boundary. The inspector checks the decoded sample count, continuity and little-endian float PCM bytes. An edit can move later material across arbitrary audio packet boundaries without changing its fingerprint. A gap, overlap, truncated stream or changed file requires investigation.

Use the same decoder and export settings for both versions. Lossy re-encoding, different frame cadence or changes in decoded samples can produce a real fingerprint difference even when the result looks or sounds similar. Review unexpected differences. The checker measures timing and decoded content. It relies on independent observations for identity, appearance and cue meaning. It cannot authenticate the reviewer, establish provenance from a local JSON file, or see a continuity error between observed checkpoints.
