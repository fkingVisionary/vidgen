# Animation Engine V1 — design (Phase 1 of the animated-channels pivot)

Status: design, 2026-11-30. Replaces the shelved "Visual Generation Engine (Higgsfield)" plan: generated video is
too expensive at channel scale. The look is **painted 2.5D**: ~70% painted illustrations brought to life with depth
parallax and effect layers, ~20% animated maps / documents / charts, ~10% motion graphics. Higgsfield stays possible
later as an optional "hero clip" add-on; it is not part of V1.

Goal of Phase 1: an **approved storyboard (preview or full) → a finished animated MP4** (paintings, camera, effects,
maps, charts, motion graphics, narration, music, captions), rendered on our own server under a per-video budget, viewable
in the dashboard. Acceptance: Tulip Mania's approved opening storyboard v1 rendered end to end.

Budget rule for the whole system (user decision): **≤ $15 per finished long video (all stages)**. Phase 1's paid cost is
only paintings (≈ $0.002 each). Everything else in Phase 1 is local compute.

## Pipeline

```
approved storyboard version ──► scene plan (pure) ──► paint (Runware, paid) ──► depth + cut-outs (local ONNX)
        │                              │                                               │
voice assembly (word timings) ─────────┴──► captions, cuts ──► render spec (JSON) ──► Remotion render (silent MP4)
                                                                                         │
music cue plan ──► music bed (library / ElevenLabs Music, optional) ──► ffmpeg mix (duck + -14 LUFS) ──► mux ──► MP4 in bucket
```

## Decisions

A1 **New packages/modules**
- `packages/render` (`@docengine/render`): Remotion compositions and the render runner. Provider-neutral, no DB. Input is a
  `RenderSpec` (zod, in core). Output: a silent H.264 MP4 file path. Also the ffmpeg audio mix + mux (`mix.ts`) and the
  post-render ffprobe check (exact size, SAR 1:1, duration within 0.15 s — lesson from the Clips repo).
- `modules/animation` (`@docengine/animation`): scene planning (storyboard → scenes), painting prompts, captions, music
  cue plan, render-spec assembly, the ANIMATION_RENDER job, store, service, views.
- `packages/providers`: `ImageProvider` slot (Runware real + mock), `MusicProvider` slot (ElevenLabs Music real + mock,
  **disabled by default**), and local vision tools (`depth`, `cutout`) on onnxruntime-node.

A2 **Scene templates** (treatment → template; one storyboard shot = one scene; timing from the shot's start/end ms which
already sit on the narration clock):
| storyboard treatment | template |
|---|---|
| CINEMATIC_RECONSTRUCTION, GENERATED_STILL, ENVIRONMENT, CHARACTER_VISUAL, PRODUCT_OBJECT, PORTRAIT (generated, fictional only), ABSTRACT_METAPHOR | `painted` — one painting + depth map, depth-parallax camera move, effect layers |
| MAP_ANIMATION | `map` — schematic locator map from place names in the shot (relative positions; never an invented coastline); pulse on the focus place |
| DOCUMENT_ANIMATION, ARCHIVAL_IMAGE, ARCHIVAL_VIDEO, NEWS_FOOTAGE | `document` — if a sourced file is attached: that file, zoom to the region; otherwise a **painted illustration clearly labelled "Illustration"** (never presented as a real archival record) |
| DATA_VISUALIZATION, TIMELINE, INFOGRAPHIC, DIAGRAM | `chart` / `timeline` — drawn from the shot's data and claims; when there is no verified data, a labelled "illustrative shape, not data" |
| MOTION_GRAPHIC, TEXT_ON_SCREEN, TRANSITION | `motion` — title cards, kinetic text, chapter openers |
| SCREEN_CAPTURE | `document` fallback with label |
Information-class rules carry over: FICTION subjects labelled per the storyboard overlays; ABSENCE devices → "no people";
STYLISED_UNREAL → stronger painterly/illustrated style; a real person never gets a generated likeness (portraits of real
people use silhouette / back / period-generic figures only).

A3 **Painting prompts** are deterministic (no LLM call): ShotSpec (description, composition, camera, environment, lighting,
mood, subjects with likeness rules, objects, period setting) + the channel **style pack** + avoid list (shot mustAvoid,
inherited avoid items, fixed: "text, lettering, captions, watermark, modern objects"). Never built from narration text.
Style pack V1 for history/economics: "oil painting on canvas, Dutch Golden Age, chiaroscuro, visible brushwork, rich warm
muted palette, painterly, museum quality". Style packs are data (later per channel), not code.

A4 **Effects** chosen deterministically from the ShotSpec text (lighting/environment/mood keywords) with explicit
overrides allowed: `candle` (warm flicker), `fog`, `smoke`, `snow`, `rain`, `dust`, `embers`, `water` (shimmer), plus
always-on `grade` (vignette) and `grain`. Camera move from ShotSpec.movement (push-in, pull-out, pan L/R, tilt, static
→ slow drift); depth-parallax amplitude small (≤ 0.035 UV) so edges never tear.

A5 **Captions** from the pinned voice assembly's word timings (provider timestamps; bracketed performance tags removed):
16:9 = subtitle style, ≤ 2 lines / ~40 chars, current word highlighted; captions live on the output timeline (Clips
lesson: never on a source timeline).

A6 **Music** (three sources, one library model):
- `music_tracks` table: source (YOUTUBE_AUDIO_LIBRARY | EMPORIUM | ELEVENLABS | OTHER), title, artist, licence text,
  attribution text (nullable), moods[], tempo/intensity, duration, media asset id, enabled, claim status. Tracks are
  uploaded once by a person through the dashboard (raw upload, audio only, validated) with their licence fields.
- The cue plan picks tracks by the storyboard beats' mood (mapping table), trims/loops, crossfades between cues.
- ElevenLabs Music provider: implemented, **off unless `MUSIC_GENERATION_ENABLED=true`**; then used only when the library
  has no track for a needed mood. Never on by default.
- Attribution texts of used tracks are collected for the video description.
- No music available → narration only, flagged in the render report (never silently unlicensed music).

A7 **Mix**: narration + music bed: music trimmed to the timeline, faded, sidechain-ducked under the voice, two-pass
loudnorm to **−14 LUFS integrated, −1 dBTP**, 48 kHz AAC 192k; muxed onto the silent render (`+faststart`).

A8 **Rendering**: Remotion 4 (`@remotion/renderer`, `@remotion/bundler`), Chrome Headless Shell, WebGL via
`chromiumOptions.gl = 'swangle'` (software; no GPU on Railway). 1920×1080 @ 30 fps, H.264 CRF 18, yuv420p. Render
concurrency = CPU count. Measured on 4 vCPU: ≈ 7 fps with depth shaders → ~55 min for 12 minutes; acceptable for V1,
optimise later. Remotion licence: free for individuals and companies of ≤ 3 people; a company licence is needed beyond.

A9 **Local vision models** (downloaded at Docker build into the image, never at runtime in production):
Depth Anything V2 Small ONNX (Apache-2.0; ~0.4 s/image on CPU) and BiRefNet_lite ONNX (MIT; ~8.5 s/image) — cut-outs
are only computed when a template needs them (V1: not needed; parallax uses depth only). RMBG models are NOT used
(non-commercial).

A10 **Image provider**: Runware, model FLUX.2 [klein] 4B (`runware:400@4`), REST `POST https://api.runware.ai/v1`
(`Authorization: Bearer`), 1920×1088 then cropped to 1920×1080, 4 steps, explicit seed recorded, `includeCost: true`
(the response's `cost` is the vendor-reported USD → ledger basis VENDOR_REPORTED; if absent, ESTIMATED at the price card
$0.0033). Reference images (≤ 4) for recurring characters in V2. Env: `IMAGE_PROVIDER=runware|mock`,
`RUNWARE_API_KEY`, `RUNWARE_MODEL` (default `runware:400@4`). Errors: insufficient credits → stop the job with "add
credit"; content refusal → that scene falls back to a labelled motion card and is flagged.

A11 **Job and budget**: side job `ANIMATION_RENDER` (allowed in any status where an APPROVED storyboard exists; never
moves the project). Started only by a confirmed request carrying the storyboard version and the server-computed cost
estimate; refused above `ANIMATION_MAX_COST_USD` (default 3) per render. Before each paid painting: spent-so-far (ledger,
this render) + next estimate ≤ ceiling. Paintings are cached by `sha256(prompt + seed + size + model)` in the bucket, so
a re-render or retry never re-buys an identical painting. Checkpointed: paintings → depth → render → mix → store; a
retry resumes at the first unfinished step.

A12 **Outputs**: `animation_renders` table (project, storyboard id + version, voice assembly id, status, render spec
JSON, scene list with asset ids, cost, durations, report: scenes by template, fallbacks, music used + attributions,
loudness measured, render fps, ffprobe check) + the MP4 as a media asset (VIDEO_CLIP) + per-scene stills as IMAGE
assets. The edit manifest for later phases is the render spec itself.

A13 **Dashboard**: an "Animation" tab on the Storyboard page for an approved version: estimate + confirm "Render
animated video (≈ $X, paintings only)", progress per step, the video player (same-origin media route with Range), the
report, cost; Music library page (upload a track with licence fields; list; enable/disable). Next step card: after an
approved storyboard → "Render the animated version".

A14 **Tests**: no test calls Runware, ElevenLabs or any paid API (injected fetch / mocks). Unit: scene planning across
≥ 2 synthetic genres (storyboard testing DOMAIN_FILMS) + Tulip-shaped data; prompts never contain narration; effects and
camera mapping; captions; cue plan; render-spec validity; Runware adapter mapping/errors/cost parsing; mix command
construction. Integration: the job end to end with mock image provider + real local depth (small image) + a short real
Remotion render (a few seconds, low resolution) + ffmpeg mix, asserting the ffprobe check. Docker: ffmpeg + Chrome
Headless Shell + ONNX models in the image; a build-time smoke render.

---

## Revision 1 (2026-11-30, after the two look tests) — binding, overrides A2–A6 where they differ

Look test 1 (painted 2.5D) read as "AI slideshow": near-photoreal paintings are the signature of AI images, and nothing
inside the picture acted. Look test 2 (cut-out cartoon, characters acting on narration cues) was accepted as the
direction. Its music (a cosy novelty track, too loud) made it feel juvenile. Principle from the user: **every review
note becomes a system rule, never a one-off fix.**

R1 **Default style = cut-out cartoon** (reference energy: comedic animated history channels such as OverSimplified;
the style is described in prompts, never imitated by name or traced). Giant round heads, stick-thin limbs, dot eyes,
flat colours, wobbly black outlines, simple flat backgrounds. The painted 2.5D template stays available as a style
option per channel (e.g. horror), not the default.

R2 **Cast library** (per channel, reused across videos): a `character` (id, name, description, role, fiction/real
basis, likeness rule, style pack, base image) has `poses` (neutral, point, hold-object, talk-open, shocked, laugh, sad,
walk, think, … as data) each a sprite generated with the base as reference image (FLUX.2 [klein] reference-to-image,
~$0.002) and keyed out on its plain white background by edge flood fill (exact for line art; the neural cut-out
model is for painted art only). Props and set backgrounds likewise. Real historical people are never given an
invented likeness: they appear as clearly generic cartoon figures labelled by name, or not at all, per the storyboard's
likeness rules. Assets are versioned, reviewed once, cached in the bucket, and reused; a video only generates what the
library lacks.

R3 **Stage template** (new, the workhorse): a set (background) + actors (character + pose timeline + entrances/exits,
talk ranges, hops, flips) + props (keyframed paths, arcs, landings) + pops (comic text: "!", "?", labels, dates) +
camera (cuts, punch-ins, pans) + light effects. Timing cues are **word ids from the narration**, resolved to times by
code (never seconds from a model). A scene planner (one AI call per section, under the job ceiling) writes the
choreography from the storyboard shot (what happens, who is in it, must-show/must-avoid, information class) and the
cast library; code validates it (known characters/poses/props only, cues exist, no fiction touching real people,
ABSENCE shots stay empty) and falls back to a simple staging when invalid.

R4 **Music is a score, not wall-to-wall.** A cue planner places music where it earns its place (cold open/title,
section changes, emotional turns, short beds under some narration) and leaves dense explanation dry or near-dry. Cues
start/stop on scene cuts with fades.
- **Levels are measured and enforced:** under speech the music sits ≥ 20 dB below the voice (short-term loudness of
  the stems); between narration it may rise to ≥ 8 dB below. The mixer measures the real ratio per cue and lowers any
  cue that breaks it; the render report records the measured ratios. Music never exceeds the voice.
- **Track choice from a channel tone profile:** every library track is tagged on import with tone (serious, curious,
  dramatic, tense, melancholy, wonder, playful, novelty), energy, and instrumentation. A channel declares allowed tones;
  history/economics allows serious, curious, dramatic, tense, melancholy, wonder — never playful/novelty. The Emporium's
  cosy game-style album is tagged playful/novelty; its classical recordings are eligible.

R5 **Channel style guide + review notes → rules.** Each channel has a style guide (data): visual style pack, cast,
music tone profile and level rules, caption style, pacing rules (max shot length, cuts per sentence, joke density),
banned looks (e.g. "photoreal oil painting"), and notes. A person's review note on a render is stored and turned into a
rule in that channel's guide (by an AI proposal the person approves, or written directly); planners and automatic
checks read the guide on every video. The two rules from today seed the history/economics guide: "no near-photoreal
painted look; characters must act on the narration", "music: never playful/novelty; a score not wall-to-wall; ≥ 20 dB
under speech".

R6 **Automatic checks before a person sees a render:** music-to-voice ratio (R4), every scene has motion inside the
frame (an actor action, prop move or pop at least every ~3 s — no static holds), caption legibility, a vision pass on
every newly generated image against the shot's must-avoid list and the period (e.g. "tulips blooming in winter"), and
the ffprobe check. Failures are fixed automatically where possible (regenerate an image, lower a cue) or reported.
