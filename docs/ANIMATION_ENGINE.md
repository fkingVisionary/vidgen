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
| MAP_ANIMATION | `map` — schematic locator map from place names in the shot (relative positions; never an invented coastline); pulse on the focus place. On Say What? (`stagesMaps`, SW-048) a `stage` scene in a painted map set with the shot's people, falling back to the `map` template for a shot whose map set cannot be shown (PILOT-FIX-5a) |
| DOCUMENT_ANIMATION, ARCHIVAL_IMAGE, ARCHIVAL_VIDEO, NEWS_FOOTAGE | `document` — if a sourced file is attached: that file, zoom to the region; otherwise a **painted illustration clearly labelled "Illustration"** (never presented as a real archival record) |
| DATA_VISUALIZATION, TIMELINE, INFOGRAPHIC, DIAGRAM | `chart` / `timeline` — drawn from the shot's data and claims; when there is no verified data, a labelled "illustrative shape, not data". On a channel that draws no words (`stagesCharts`: Say What?, KI-646) a `stage` scene like any other, in a place of the story from the plan (the place of the shots before it, never a set that is a chart), its people acting out what it shows with no chart, figures or dates on the picture; the narration says them (PILOT-FIX-6) |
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

---

## Revision 2: quality system (2026-12-04) — binding, overrides Revision 1 where they differ

The first production render (ANIMATION_RENDER of Tulip storyboard v1) looked bad next to the hand-made prototype
(`tulip-cartoon-test.mp4`): bare pink blobs with no costume or period detail, a "group" character drawn as one sprite
with three heads, poses with scattered eyes, black figures on black (sprites painted on dark backgrounds, so the key-out
failed), legend and "no people" shots as plain "Legend" text cards, actors overlapping and badly scaled. The prototype
differed in one thing above all: **every picture was generated with the approved style image as a reference**. Root
causes and the system rules that now prevent each:

Q1 **Channel style anchors.** The guide's visual style gains `anchors: { character, set }` — media-asset ids of
approved reference images in the channel's library (`ChannelStyleAnchors`, a guide version stored earlier reads as
none). `setStyleAnchors(db, channel, { character?, set? })` makes the next guide version. **Every** cast generation
passes them as reference images (max 4): a character, prop: the character anchor; a pose: the character's base first,
then the anchor; a set: the set anchor, else the character anchor. Prompts use the prototype's wording: "in exactly the
same cartoon drawing style as the reference image: …". Without an anchor the generation falls back to words only and
the render's `style-anchors` check fails (flagged). The seed imports the prototype's approved images
(`modules/animation/assets/history-economics/character-anchor.png` = the Dutch merchant `styleC`, `set-anchor.png` =
`bg-tavern`, downscaled) into the History & Economics library once (by checksum) and sets them when the guide has none
(only with durable storage: `apps/api` seed skips MOCK storage), plus four quality rules
(`HISTORY_ECONOMICS_QUALITY_RULES`). Each change is a new guide version.

Q2 **Character design rules.** One person per character: `CastCharacterSpec` refuses a group (collective words —
group, crowd, colleges, people… — anywhere; plural roles and counts in the name); a group request is split into up to
three single people with visible variations (`splitGroup`: "The florists of the tavern colleges" → Florist 1–3), and an
actor playing the group is played by its members. `costume` (head to toe, with colours) and `features` (what tells them
apart) are **mandatory** on every new character (new nullable columns on `cast_characters`), derived from the
continuity spec (clothing, palette, era; physical description, silhouette, props) when no model gave them. Sprites are
always "flat even lighting, plain pure white background, nothing else in the picture": lighting and time-of-day words
are taken out of every cast description; **night, dusk, candlelight and dawn are a set-level `tint`** (`StageSet.tint`,
colour + opacity, drawn by the stage template as a multiply layer over the stage) derived from the shot's lighting,
environment and mood — one set serves a place by day and by night. Sets: the set anchor, "no characters, no people, no
text", flat light. Directional core poses face the viewer's right so the stage can flip actors consistently.

Q3 **Asset QA.** Every newly generated cast picture is checked before it may be reused: deterministic key-out checks on
the keyed sprite (≥ 97 % of the canvas border transparent, subject 3–80 % of the canvas, ≤ 20 % half-transparent
subject pixels) and, when they pass, one vision call (`ANIMATION_QA_MODEL`, default the provider's model; effort low)
on the candidate, the keyed sprite (on grey) and the style anchor → `{singleFigure, fullBody, plainWhiteBackground,
matchesStyleAnchor, periodAppropriate, noText, keyoutClean, issues}`. A failure is painted again with a new seed (at
most twice), then the item is saved **REJECTED** (new enum value) and staging avoids it; it is tried again only under a
newer guide version. The QA record (`CastQaRecord`, every attempt) is stored on the row (`qa` JSONB on all four cast
tables). Items are reused only when **APPROVED** (passing QA approves; with a MOCK AI the key-out checks alone do; a
real vision call that cannot be made leaves the item DRAFT: used once, never reused). A non-approved row (draft,
retired) is regenerated in place under the same key; a regenerated character's poses are retired with it. The AI
provider interface gains provider-neutral image inputs (`ChatMessage.images`, mapped to Anthropic image blocks; the
mock counts them). Migration `20261204100000_animation_quality` (additive) adds REJECTED, the columns, and **retires
every existing history-economics cast item** (idempotent) so production regenerates them with anchors and QA.

Q4 **The art director and staging rules.** Before any cast is generated the job makes one **art direction** call
(`animation.art-direction`, checkpointed): continuity specs, shots, period, the channel guide and both anchor images →
a cast plan (every character one person with costume, colours and distinguishing features; which APPROVED library items
are reused; new props and sets, each set with the shots it serves). Code checks the plan (`checkCastPlan`: groups
split, real people REAL_LABELLED generic figures, fiction FICTION, text refused, reuse only of APPROVED keys, look-alike
characters given a variation, every staged subject and shot covered) or derives it (`derivedCastPlan`) when the call
cannot be made. The choreographer stages **only** the planned cast (it may add poses; other new characters, props and
sets are refused). Where every shot shows people (Say What?, SW-031) it may also add one generic person a shot needs
(a clerk, an onlooker): at most `extraPeopleOf(choreographed shots)` in a render (one per 25 shots, 2 to 6), counted
once across its sections' calls and its re-stagings, a person added earlier reused by key; the estimate counts the
most a render may add, each a picture, a pose and their QA (PILOT-FIX-6). An actor
whose character is neither a key of the cast nor a newCast character of the same answer is dropped by code; on a
channel with staging rules that is the shot's `cast` staging problem (KI-649): the shot is re-staged with the keys it
may use and the extra people left, and the render's `cast` check counts the actors dropped. Code enforces the staging
rules on any choreography and on the simple staging: one floor line
(y 0.95), characters 0.45–0.65 of frame height within ±10 % of each other unless `sizeGag`, max 4 actors, boxes
overlapping ≤ 15 % (spread otherwise), inside the frame, flipped to face the group's centre. **Motion cards only for
chapter openers** (a TRANSITION, or a text/motion treatment that opens its section); every other text, legend and
"no people" shot is staged: the set, a pan across it, the device's pops ("THE LEGEND SAYS…" and "?", question marks for
ABSENCE, "VERSION 1 / 2?" for competing versions) and a prop (the shot's object from the plan, or the blank document
for a legend). A stage scene without actors always has a prop or a pop; R6 motion (every ~3 s) still applies.

Q5 **Contact-sheet review and the look judge.** After the cast passes its per-asset QA, a labelled contact sheet of
everything the video shows (sharp, one PNG, stored with the project) goes to one vision call (`animation.cast-review`):
style consistency across items, characters distinguishable, period, nothing off-brief; flagged items are redrawn once
with the review's note (and re-checked by the asset QA; a redraw that fails keeps the approved original). After the
silent render, two frames per scene (⅓ and ⅔ in, ffmpeg, 640 px) go in batches of four scenes with the anchor to the
look judge (`animation.look-judge`): per scene `{styleMatch, legibility, composition, onBrief}` 0–10 and issues; the
score is the lowest. Scenes under `ANIMATION_LOOK_THRESHOLD` (default 6) are re-staged once (one choreography call
for those shots with the issues as FIXES), their cast ensured, the video rendered again and those scenes judged again —
one round, all within the render's ceiling (every call is priced and checked before it is made). The report gains
`castPlan`, `castQa`, `castReview` and `look` (scene scores), and checks `style-anchors`, `cast-qa` and `look`; the
look check fails (flagged, never hidden) if a scene stays below the threshold. The Animation page shows the cast plan,
the cast review and a per-scene score table. The estimate counts the new calls (art direction, a QA call per expected
picture, the review, two look rounds, one re-staging).

Q6 **Look benchmark.** `pnpm --filter @docengine/animation bench:look` renders a fixed 20-second Tulip-shaped fixture
(tavern with a fictional florist and the florist group, a legend shot, an empty canal at night, an unsourced document,
a dusk auction) in its own `look-bench` channel (anchors imported, never the production channel), runs the look judge
and writes frames, the contact sheet, the silent video, `spec.json` and `scores.json` to `BENCH_OUT` (default a temp
folder). MOCK providers unless `BENCH_REAL=1` (then the configured AI and image providers, capped at
`BENCH_MAX_COST_USD`, default $1) — never in tests or CI; an integration test runs it with MOCK images and a scripted
vision model.

Env: `ANIMATION_QA_MODEL` (optional cheaper vision model), `ANIMATION_LOOK_THRESHOLD` (default 6); bench:
`BENCH_REAL`, `BENCH_OUT`, `BENCH_MAX_COST_USD`.

Since 2026-12-19 (SW-129, KI-632) the re-staging round above runs only with `ANIMATION_LOOK_RESTAGE=on`; by
default the look review scores and reports, and only drawings it finds drawn wrong are drawn again.

Since 2026-12-19 (SW-133, KI-874), with `ANIMATION_DIRECTOR_REVIEW=on`, a director reads the first staging before
anything is drawn (`stage/direct-review.ts`): each scene's plan written out in words, with its words and brief, 15
scenes a call, scored 1 to 10 for staging alone. The scenes under 7, the lowest first and at most 30% of the staged
scenes, are staged again once with its notes, 5 a call. Its reads are checks (held short of the fix reserve,
SW-132); its re-staging is a fix. Both are batched where the render batches, checkpointed, and listed in the
render's report (`director`). Off by default.

## Revision 3 (2026-12-05): fixes from the first quality-system render

The Tulip opening's render (33 new pictures, 19 rejected and dropped, the re-staging cut off) showed bare grey
scenes, objects drawn as characters and floating text. Root causes and fixes:

- **Props drawn as characters.** Props were painted with the character anchor as the reference and with the look's
  figure words ("giant round heads, stick-thin arms and legs, dot eyes"), so a window got a face, arms and legs.
  Props now use the set anchor only (never the character anchor), the look without its figure words
  (`objectStyle`), and say "not a character: no face, no eyes, no arms, no legs"; the QA fails a prop that has them.
  Reproduced and verified with three test images before the change.
- **A retry repeated the mistake.** A regeneration only changed the seed; it is now told the QA's reasons for
  rejecting the attempt before it (`retryPrompt`).
- **Rejected meant missing for good.** A rejection was final under the same guide; the migration
  `20261205090000_animation_cast_redraw` retires every REJECTED item and every prop so they are painted again.
- **Bare stages.** A scene whose set could not be had was rendered on a flat colour. Now no stage is bare
  (`withSets`): it borrows the nearest scene's set, else the channel's set anchor; a new `sets` check reports any
  scene still without one. The choreographer is told a scene always stands in a set.
- **Cut-off choreography.** One call per section (18 shots) ran past the output budget, and so did the re-staging.
  Calls now stage at most five shots (`callGroups`); the re-staging is split the same way.
- **Estimate.** A choreographer call is estimated at about 2,400 output tokens per shot instead of the cap.

### Revision 3b (same day): the second render was still empty

The render after Revision 3 had sets, but most scenes still had no characters, and big grey and white
rectangles. Its report and frames showed:

- **The asset QA rejected good pictures**: sets judged by the sprite rules ("not on a plain white background", "not a
  single figure"), the keyed sprite (shown on grey by design) called "a grey background", characters failed for a
  thick moustache instead of a thin one. The main character was rejected, so his scenes were empty. Now only real
  defects fail a picture (`visionPassed(v, kind)`): wrong figure count (people in a set, a face on a prop), text, a
  cropped sprite. Style, period and details are advisory (the contact sheet and the look judge cover style).
- **Film language on a cartoon stage.** The storyboard is written as a documentary (macro of a page, hands passing a
  board, an empty canal, "no people" shots). Staged literally, that is empty rooms and placeholder cards. The
  choreographer now translates each shot into characters acting it out, and code guarantees it:
  - every scene of 2 s or more has a character on stage: the video's FICTION guide stands in when nobody else is;
    an ABSENCE shot removes only the people of the record, never the guide;
  - no blank cards: rectangles and ellipses over 4% of the frame, bubbles over 9% and empty bubbles are dropped;
  - no sunburst mid-story (it read as a white card); the document prop is hand-sized.
- **Props that are not objects** ("sourced scan of the passage", "reflections of lit windows on the water") are
  refused; the art director casts one FICTION guide when the storyboard has none.
- Migration `20261205100000_animation_qa_rejects` retires the items the strict QA rejected.

### Revision 4 (2026-12-06): props obey gravity

The fifth Tulip render had a window floating in a street, a blank parchment hanging in the air, pipes and chalk
beside faces. Props were placed freely by the choreographer, nothing tied them to a hand or a surface, and parts of
buildings could be props. Now (`stage/surfaces.ts`):
- every set's **surfaces** (floor line, table/counter/shelf tops) are read once by a vision call and kept on the set
  (`cast_sets.surfaces`); the anchor set is read per render;
- a prop **rests** (code places it with its bottom on the surface under it, behind the actors) or **moves** (a throw
  or drop whose stop inside the frame lands on a surface; it may leave the frame): nothing floats;
- a **held object is a pose** of the character drawn holding it, never a prop beside a hand;
- prop **sizes** come from the art director as a share of a person's height (`sizeVsPerson`), not per-shot guesses; on
  the cut-out cartoon without a guide (Say What?) a vehicle or big piece of furniture is sized by its kind against an
  adult (`scale.ts`: a car 0.8, a bus 1.6, a helicopter 1.5), under its own cap, on the floor behind the people (SW-048);
- **parts of a place** (windows, doors, walls, buildings…) are never props; existing ones are retired;
- pops never repeat the labels code adds and stay inside the frame by their text width;
- a set that is not a place (a sourced painting, a page scan) is never made: the shot stays in the place before it;
- on Say What? the look judge also checks **scale** (vehicles, furniture, doors and buildings against adults: `SCALE:`
  issues), and the cast review sees the props on a sheet of their own, each against its name (SW-048);
- the look judge scores **physics** (floating objects, implausible sizes, loose building parts, cut-off or
  duplicated labels); one floating object fails the scene, the render's re-staging and the Judge's ANIMATION gate
  then act on it.
- **No words on the picture by default** (user review: floating "LEGEND" with a black bar, "HOW?", "murmur murmur"
  looked tacky; the captions carry the words). `pacing.onScreenText` on the channel guide: `none` (default: no pops,
  no shapes except a thought bubble that holds a prop), `marks` ("!" and "?" only) or `words`. The fiction and
  illustration corner labels stay. Pops that are shown never print over each other.
- **No loose document sheet**: a document shot is a character holding the paper (a pose); code no longer adds an
  upright sheet that read as a floating sign.
