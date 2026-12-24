# A render resumes where it stopped: design

Date: 2026-12-05. Status: built (RESUME-1, KI-23). Ships in a deploy while no
render runs; it changes no picture or sound of a video up to 90 seconds long,
and a longer one only by the encoder's own noise (below).

The problem (KI-23): the story render's silent pass was one Remotion call
with one checkpoint at its end. A deploy (SIGTERM, then a forced exit after
25 s) cancelled it, the runner handed the job back without using an attempt,
and the next attempt started again at frame 0. A 2 to 5 hour render could be
postponed by every deploy. A look re-stage also rendered the whole video again.

## The unit: a chunk of the silent picture

- A **chunk** is a run of frames `a..b` of the story's silent render (the
  RenderSpec as it is), about 60 s of video (`CHUNK_TARGET_MS`), cut where a
  scene starts. A hard cut is preferred (between 30 and 90 s; x264 puts a
  keyframe at a hard cut in a single pass too); otherwise the nearest scene
  start; a scene longer than 90 s is cut inside. `planChunks`
  (`packages/render/src/chunks.ts`) is pure: the same spec always gives the
  same chunks.
- A video up to 90 s long is **one chunk**, rendered exactly as before (no
  frame range, no join): the sample, the tests' audition and any short video
  are byte for byte what they were.
- Each chunk is rendered from the **whole spec** with Remotion's frame range
  (`renderVideo({ frameRange })`). Every frame is drawn as the whole render
  draws it, so a cross-fade, dip or boundary fade that crosses a chunk's edge
  needs no overlap: its frames on each side are the frames a single pass draws.
- Only the picture is chunked. The sound is mixed once over the whole video
  (the mix step, already checkpointed), then muxed over the joined picture,
  so the join can add no click and the audio is sample for sample what a
  single pass gives.
- The frame render (EPISODE_FRAME_RENDER) already resumes by its own unit,
  the connective segment (3 to 60 s; skipped when its row has the same input
  hash and an asset). The same property is had there without chunks.
  RESUME-1 adds its shutdown handling (the segment in hand is never marked
  FAILED on a shutdown; the job notes it in `jobs.checkpoint.interrupted`)
  and its progress line (the next attempt records `EPISODE_FRAME_RESUMED`
  with the part it carries on at, once).

## Where a chunk is stored

`render-chunks/<renderId>/<digest>.mp4` in the project storage, and beside
it `<digest>.json`, its manifest (`{format, digest, fromFrame, toFrame,
frames, bytes, sha256, run}`), written after the MP4. Keys are
content-addressed: a chunk is found by what it shows, not by an attempt.

## How a resumed attempt proves a stored chunk is still valid

The chunk's **digest** is the sha256 of the canonical JSON of:

1. the chunk format version (`CHUNK_FORMAT`) and its frames `a..b`;
2. the **drawing code**: a hash of the composition sources the chunk's frames
   run (the shared ones: the episode composition, timing, theme, captions,
   grade and grain, the narrator overlay, fonts and the font files; plus each
   scene template present, its own files), the three core contract files the
   compositions read values from, the Remotion and React versions, the
   encoder settings and the browser (path and size). A change to how a stage
   scene is drawn changes only the chunks with a stage scene in them; a
   change to the shared code changes every chunk; a deploy that changes no
   drawing code changes none (`drawingIdentity`, measured from the source the
   image ships, with which the bundle is built at run time);
3. the **spec slice** the frames show: the spec's frame, size, style,
   boundary, transition length, every scene's id and times (captions are cut
   at scene starts), the whole of each scene that is on screen in `a..b`, the
   captions and the narrator (both whole: conservative);
4. the **assets**: for every string in that slice that names a file in the
   render's public directory (sprites, sets, the narrator's vector set), the
   sha256 of the file's bytes. The narration enters through the spec (its
   words, the narrator's mouth levels).

Not keyed directly, though they are inputs of the render: the guide version and the
audio. What a guide version changes reaches the frames only through the
spec (its style pack, its scenes), and the narration only through the
spec's words and the narrator's mouth levels; the chunks are silent. Keying
either directly would render again chunks that draw the same. Nor is a
render version constant keyed: the drawing code is hashed from its source,
so a change cannot be shipped without it, and an unrelated one moves
nothing.

A stored chunk is reused only when all of these hold: its manifest is there
and names the same digest, format and frames; the downloaded MP4 has the
manifest's byte count and sha256 (the file is whole); and ffprobe counts
exactly `b - a + 1` frames (its duration is right). Anything else is rendered
again and overwritten. A chunk written by a dead attempt is therefore reused
only if it is complete and still what the new spec would draw.

The chunks are joined by the concat demuxer with stream copy (each chunk's
exact duration given), and the joined file must count every frame of the
spec, or the join fails (retryable).

## Shutdown, leases, retries

- A graceful shutdown aborts the job's signal: the chunk in hand is
  abandoned (its file is never stored), every chunk before it is already in
  storage. The runner releases the job (QUEUED, the attempt given back,
  `run_after` now), so the next worker takes it at once. The render's row
  goes back to QUEUED ("Interrupted by a restart"), never FAILED, even on
  its last attempt; the frame render no longer marks its segment FAILED on a
  shutdown either.
- A crash (no SIGTERM) leaves the job RUNNING until the lock timeout (15 min);
  the runner then recovers it as before (the attempt counts). Its finished
  chunks are reused all the same.
- The paid steps keep their own checkpoints; chunks cost no provider call, so
  the ceiling and the ledger are unchanged.

## Storage is bounded

- When the final MP4 is stored, every object under `render-chunks/<renderId>/`
  is deleted (as the silent and mix checkpoints already were).
- A render that fails for good keeps them: Retry on its job runs the same
  render again and takes the parts already made (a part is stored under a
  digest of what it shows, so a changed film never takes an old part). They
  were deleted at that point until 2026-12-24, and a retried render drew
  every frame again.
- Chunks nobody comes back for (a failed render never retried, a worker
  that died on its last attempt, a cancelled job, an episode stopped
  mid-render) are cleared by a sweep at the start of every story render: it
  deletes chunk objects older than 7 days (`CHUNK_TTL_MS`) whose render has
  no QUEUED or RUNNING job.
- At most one chunk set per running render: about the size of its silent
  video (a few hundred MB for a story at 1080p).

## What the owner sees

- While a render waits for the next worker after a restart, its story's lane
  on the episode page says "Waits to carry on after a restart" (the render's
  row is QUEUED with the note "Interrupted by a restart: it carries on where
  it stopped").
- When the next attempt has kept chunks, it records `ANIMATION_RENDER_RESUMED`
  (render, scene, scenes, kept, chunks) and the lane says "Animating: resumed
  at scene 7 of 12 after a restart" until the render ends. The scene is the
  first scene of the first chunk still to draw, counted over the video's
  scenes. The render's own progress log says the same, with how many parts
  were kept.
- The presenter's lane says the same for the frame render: "Waits to carry on
  after a restart", then "Making the presenter's parts: resumed at part 3 of 5
  after a restart".
- A render of more than one chunk that starts fresh says in its log
  "Rendering in 5 parts of about 60 s each: a restart carries on from the
  part in hand"; a re-stage that keeps chunks says how many are unchanged.

## Cost

- Each chunk opens the composition and the encoder again: about 2 s per
  chunk, under 1% of a 60 s chunk at the measured ~7 fps.
- A deploy now loses at most the chunk in hand (about 4 minutes of render at
  7 fps), not the whole render.
- Joining is a stream copy (seconds). The chunks are stored once and read
  back once on a resume: about the silent video's size each way. On the
  worker's disk the chunks and the joined file are there at once: about twice
  the silent video for the length of the join (the chunks' folder is removed
  after it).
- A look re-stage renders again only the chunks whose scenes changed.

## The picture: identical, or within the encoder's noise

Frames are drawn identically; only the H.264 encoding differs, because each
chunk starts with its own keyframe and the encoder's look-ahead stops at the
chunk's end. Both are CRF 18 encodes of the same frames, equally far from
them. The bar the tests hold: every frame of a chunked render against the
single pass above 40 dB PSNR, the mean above 45, the same frame count and
start, the frames at each chunk edge aligned with their neighbours (no frame
dropped or doubled), and the audio PCM equal sample for sample. Measured
(2026-12-05):

| Test (ranges over the runs made: two of the first, three of the second; the encodes vary a little between runs) | Chunks | PSNR min | PSNR mean | Frames identical |
|---|---|---|---|---|
| `packages/render/src/chunked-render.int.test.ts` (6 s, 640×360, a cut, a fade and a dip across chunk edges; interrupted in its third chunk) | 6 of 1 s | 41.42–41.44 dB | 47.36–47.37 dB | 1 of 180 |
| `modules/animation/src/render.int.test.ts` (the story render job, interrupted 0.8 s into its third chunk by a runner stop, resumed by a second runner) | 7 of 4 s | 48.8–49.0 dB | 53.0–53.5 dB | 63 to 82 of 773 |

In both the audio of the chunked video is equal to the single pass's sample
for sample. 40 dB is the usual mark above which two encodes of a frame are
not told apart by eye; the test content (a fractal and a test pattern in the
first, the story's sets and cast in the second) is harder to encode than a
flat cartoon.

## Not covered

- A video up to 90 s is one chunk: a restart draws it again (at most about
  13 minutes of render at 7 fps).
- The narrator and the captions are in every chunk's digest whole: a change
  to his plan (a step-aside the look judge asks for) renders every chunk
  again (KI-417).
- A deploy that changes a drawing file of a template re-renders every chunk
  with that template, even where the change does not touch what it shows
  (KI-417).
- Chunks of one render are not shared with another render of the same story
  (a send-back renders again in full), and an abandoned render's chunks wait
  for the next story render's sweep (KI-418).
- The frame render's segments are not split into chunks (they are short): a
  restart draws the segment in hand again.
- The final upload and the silent checkpoint still buffer whole files (KI-24).
- A crash without SIGTERM still waits for the lock timeout before the job is
  picked up again (KI-416).
