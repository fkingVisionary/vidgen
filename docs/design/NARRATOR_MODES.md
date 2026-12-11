# The narrator's modes inside a story (NARR-2)

Date: 2026-12-06. Status: **built (SW-042).** The owner picked option B;
§10 is what was built, and supersedes §7 where they differ. §1 to §9 are
the design and prototype as the owner saw them.

The owner, 2026-12-06: "Review the video composition and subtitle
presentation. Explore making the mascot interact more dynamically with the
scenes by varying its size, position and presence — switching between
presenter, reaction and full-screen story moments." The owner's screenshot
shows a story shot. The narrator is small and still in the bottom-left
corner, cut by the frame's foot. Three townsfolk stand on a market stage to
his right, and the caption reads "The records?".

Bound by SW-024 (bottom-left, over the scenes, facing into the picture,
never mirrored), SW-031 (bigger and past the frame's edges; people in every
shot; no floating words; living motion) and SW-034 (a face change is a blink
cut, a pose change is a squash, never a fade). Nothing here changes his
design (the master, the faces, the colours), the palette, the logo, the
tagline or the white screen.

## 1. Review: how he is used today

Evidence comes from the planner (`modules/animation/src/stage/narrator.ts`),
the contract (`packages/core/src/contracts/narrator.ts`), the renderer
(`packages/render/src/compositions/episode.tsx` and
`narrator-overlay.tsx`), the PRES-6 sample report, and the owner's
screenshot.

**How long he is on screen.** The planner aims for 75% of a story
(`SAY_WHAT_NARRATOR.targetCoverage`), never below 60%. He is never away for
more than 15 s at a time. A window lasts at least 3 s and a run away at
least 2 s. In the PRES-6 sample he was on for 76.1%, in one continuous
19.6 s window. He was away twice: 3.0 s for a template shot and 3.2 s for a
wide shot.

For a pilot-sized episode (three stories of about 330 s, plus about 110 s
of title flash, intro, transitions and conclusion):

| Where he is | Share of the episode |
|---|---|
| In the story corner, always at one size and in one place | about 68% |
| Full-frame presenter in the connecting segments | about 10% |
| Away | about 22% |

**His size and place (SW-031).** He is drawn at 0.42 × 1.4 of the frame's
height and runs off the frame's left and bottom edges. His figure spans
x −0.019 to 0.172 and y 0.518 to 1.106. His face is about 295 px wide at
1080p. The reserved corner is x 0 to 0.242 and y 0.45 to 1, about 13% of
the frame. While he is on screen, the story's people, props and words stand
right of x 0.33 (`clearOfCornerX`). The captions start right of the corner
(`captionInset` is the corner's x1).

**Why he goes away.**
- Required: a template shot (title cards, maps, documents), a shot whose
  subject is in his zone, and the look judge's "NARRATOR:" issues.
- Optional, given up to stay near the coverage target: the climax, a wide
  shot, and an insert.

**How reactions are chosen.** Each shot gets the first row of
`NARRATOR_REACTIONS` that fits it: `turn`, `uncertain`, `legend`,
`investigation`, `excited`, `tense`, `somber`, `handover` or `rest`. That
row comes from the shot's beat functions, its delivery emotion and its
information class. A shot gets at most one reaction, and reactions are at
least 6 s apart (`reactionGapMs`). With living motion, his face also
follows each sentence's emotion at sentence ends.

Every reaction is a change of face and pose in place: a blink cut or a
squash (SW-034). The frame never changes, so the biggest moment of a story,
"The records?" in the owner's screenshot, looks the same as any other line.

**Where he reads as static or pasted on.**
1. **One size and one place for all of his story time.** He never comes
   forward and never steps back. Living motion (breathing, sway, nods)
   moves him only within his corner.
2. **The story never meets him.** The corner is kept empty, and people
   stand right of x 0.33. That leaves an empty band of floor between him and
   the story, which is exactly what the screenshot shows. Nothing in the
   scene looks at him, makes room for him or reacts to him.
3. **He is drawn over the grade.** `<NarratorOverlay>` comes after
   `<Grade />` in `episode.tsx`, so the scene's vignette and grain never
   touch him. That keeps the brand colours exact, but he sits on the
   picture like a sticker.
4. **His comings and goings are fades.** For a narrator who runs off the
   frame's edges, a window's slide edge is a fade in place (SW-031's note).
   A fade is the one move SW-034 rules out for his changes. A 2 to 15 s
   away run therefore reads as him dissolving rather than leaving.
5. **Reactions are small.** A 295 px face that changes in a corner is easy
   to miss on a phone. The beat that should land (a doubt, a reveal, a
   twist) gets the same frame as a neutral line.

## 2. The modes

He has four modes. Every change between them is a cut, a squash, a rise or
a drop, never a fade. Every mode keeps the caption band free (§3).

| Mode | When | In and out | Size and place | How the scene makes room |
|---|---|---|---|---|
| **Corner** (the default) | Every on-screen moment not given to another mode | Comes back from away with a **rise** from the frame's foot: 7 frames, a gentle settle that keeps his shoes below the foot (SW-031's bleed). Leaves with a **drop**: 5 frames, an ease in. Today both are a cut or a fade. | As SW-031: 0.42 × 1.4, running off the left and bottom edges | As today: people stand right of x 0.33 |
| **Presenter beat** | Story set-ups and payoffs: the story's first line ("Strasbourg, 1518."); a turn's answer after a question ("The cure? More dancing."); a direct address; the story's last line before the handover. At most one beat per shot. | On a shot cut: a **cut** to the new size. Mid-shot, on a sentence boundary: a **squash** (`RIG_CHANGES.pose`: the dip in the old size, the swap at its lowest point, eyes shut through the swap). Leaves on the next shot cut (a cut), or with a squash back on a sentence boundary. | Standing whole, soles on the presenter floor (0.965), face 0.008 of the width from the left edge. Height 0.83 in A and B, 0.66 in C. Face about 417 px (A, B) or 331 px (C). He reaches about 0.30 of the width. | **A and B:** the camera re-frames to the right over 0.5 s as he steps in (zoom 1.16, x −0.068). **C:** the shot is staged with its people right of about x 0.36, and the camera holds. |
| **Reaction** (punch-in or pop-in) | The strongest reaction rows only: `turn`, `climaxReturn`, `uncertain` (a doubt: "The records?"), and an EXCITED or TENSE line with STRONG emphasis. Any other reaction stays in the corner as today. | **Punch** (A, C): the whole frame, scene and narrator together, **cuts** in about an anchor on the frame's foot, lands with a 3-frame shake, and cuts back out. **Pop** (B): his corner starts its anticipation dip, then he **rises** large from the frame's foot, stretched as he shoots up and bouncing at rest, then **drops** out while his corner rises back. | **Punch:** up to 1.4×, held to 1.28× with the shocked pose by the band; his face becomes about 378 px. **Pop:** 0.86 of the height was asked; it is held to 0.84 so his head stays under the honesty label, and his face is about 421 px. Both last 0.6 to 2.5 s (1.25 s in the clip). | **Punch:** the scene is enlarged with him, so the people keep their places relative to him. The right edge and the top each lose about 22% for 1 to 2 s. The honesty label is lifted out of the scene and stays where it is, unscaled. **Pop:** he stands in front of the scene's left third, which is already clear (x ≤ 0.33). |
| **Away / full-screen story** | As today (template, zone, look, climax, wide, insert). The planner also favours crowd and establishing shots, so the story gets the whole frame. | Leaves with a **drop** and comes back with a **rise** (`returns: 'pop'`), instead of a fade | Not on screen | The corner is free: the story may use it. The clip's crowd shot (8.6 s) puts a dancer there. |

All the sizes are worked out from the band, the honesty label and the
poses shown, never fixed. If CAPS-1 moves the band, the sizes follow it
(§3).

### Why "presenter" and "reaction" are separate modes

A presenter beat is **long and planned**: 2.5 to 8 s on a line that frames
the story. Because it is long, the scene changes for it. A reaction is
**short and sharp**: 1 to 2 s on a stressed word. It must not change the
scene's staging, so it either moves the frame (punch) or moves only him
(pop).

## 3. The caption band in every mode

CAPS-1 owns the band, and every mode leaves it where it is. No mode may
cover it. The prototype assumes a band of x 0.25 to 0.75 and y 0.74 to
0.95 (`ASSUMED_CAPTION_BAND`). That is centred, clear of his corner, and
holds two lines. The build reads the real one: the channel's caption
look's block (`captionBlock`, §10.3).

What limits his size is his torso and his held-out hands (`ART_RIGHT_ROWS`,
measured on the master's vector files for each pose), plus room for the
sticker halo and his lean. They must stay left of x 0.245 everywhere below
the band's top.

At the top of the frame, the honesty label (Say What?'s "Illustration" tag,
top-left, required and never covered) has its foot at about 103 px. A
standing mode keeps his head, with the halo and his largest nod, at least
0.01 of the height below it (`clearOfLabel`). That holds any standing mode
to 0.84 at most.

The largest sizes that keep the band and the label free, at 1920 × 1080:

| Poses he shows in the moment | Largest standing height | Largest punch |
|---|---|---|
| Any of the six | 0.76 | 1.15× |
| front | 0.83 | 1.41× |
| presenting | 0.84 (the band allows 0.86) | 1.15× |
| front + presenting | 0.83 | 1.15× |
| investigating + front | 0.80 | 1.15× |
| shocked | 0.84 (the band allows 0.86) | 1.28× (face 378 px) |

The renderer takes the poses from his track during each moment
(`posesIn`). It uses the largest size up to the one asked for that keeps
the band and the label free (`standingHeight`, `punchZoom`). So a size asked for in the
spec is an upper bound, never a risk to the band.

## 4. His side: bottom-left only, unless the owner asks

SW-024 puts him bottom-left, facing into the picture, never mirrored. The
master faces right. A mirrored copy would also mirror the "?" on his
hoodie, so mirroring is not an option even before the decision.

Standing bottom-right would need:
- **New art:** a left-facing master and all of its faces and poses, with
  the "?" the right way round. This is the owner's design and not built
  here.
- A mirrored corner zone, a mirrored `clearOfCornerX` rule and a mirrored
  caption inset.
- A side for each shot in the planner, for example the side the story's
  people are not on.
- The look judge's line for the side, and the stage's clearing on that
  side.

**Recommendation:** keep him bottom-left. Ask the owner only if they want
bottom-right moments. The modes here get their variety from size, presence
and the frame, not from the side (KI-539).

## 5. Rhythm

**Minimum and maximum holds:**

| Mode | Hold |
|---|---|
| Corner, between two other modes | At least 4 s |
| Presenter beat | 2.5 to 8 s. The contract's floor is 1.5 s. |
| Reaction | 1 to 2 s. The contract allows 0.6 to 2.5 s. |
| Away | At least 2 s and at most 15 s, as today |

**Share targets per story** (a 330 s story):

| Mode | Share | In a 330 s story |
|---|---|---|
| Corner | 55 to 62% | |
| Presenter | 8 to 12% | 3 to 5 beats, 26 to 40 s |
| Reactions (punch or pop) | 1 to 3% | At most 4, 1 to 2 s each |
| Away | About 25% | |

On screen in any mode stays at the profile's 75% coverage target, so the
planner's coverage rule does not change. The prototype clip is denser
(corner 62%, presenter 23.6%, reaction 4.8%, away 9.7%) because it shows
every mode in 26 s.

**Rules against a busy picture:**
1. Any two mode changes are at least 3 s apart, and the corner holds at
   least 4 s between two moments.
2. A moment never crosses a shot cut, except that a presenter beat may
   start or end on one.
3. Mode changes fall on a shot cut or a sentence boundary, never in the
   middle of a word.
4. No reaction within 6 s of a presenter beat. A reaction must be at least
   30 s after the last one.
5. No moment in a climax shot, a template shot or an insert (he is away
   for those anyway). No punch while the shot's camera is moving fast.
6. No moment within 2 s of a window's edge, so a rise or drop can finish.
7. A shot's living motion (nods, sway) keeps running in every mode at the
   mode's scale (`modeLimits`). There is no extra motion on top of it.

## 6. The prototype

The prototype uses the real renderer, the real narrator rig (master, faces,
poses, mouth, living motion, squash, blink cut) and the real caption code
(`CaptionLayer`, bold style). It sits behind an optional spec field:
`RenderSpec.narrator.modes`.

**Files:**

| File | What it holds |
|---|---|
| `packages/core/src/contracts/narrator.ts` | `RenderNarratorMoment`, `RenderNarratorModes` and `NARRATOR_MODES` (bounds), plus `narratorModeIssues` (order, inside a window, lengths, a punch's zoom, the edges) |
| `packages/render/src/compositions/narrator-modes.ts` | Pure code: the band, the art's measured edges, sizes from the band and the label (`standingHeight`, `punchZoom`, `clearOfLabel`), the per-frame modes (`modeFrames`), and shares |
| `packages/render/src/compositions/narrator-modes.tsx` | `EpisodeWithModes`: the episode's scenes wrapped in the punch, the honesty labels lifted over it, the narrator in his mode, the captions unchanged |
| `packages/render/src/compositions/root.tsx` | Uses `EpisodeWithModes` only when a spec has `narrator.modes`, so a spec without it renders through `Episode` as before |

None of the files the `frame-look` digest hashes was edited. The 16:9
goldens and the digest are unchanged.

**The clip** is one story sequence (the Dancing Plague, 25.9 s) on the
local speech fixture's timing. It is silent, and the sets and townsfolk are
local stand-ins tagged MOCK. Every story shot carries Say What?'s honesty
label tag.

| Time | Mode |
|---|---|
| 0 to 3.3 s | Presenter beat: "Strasbourg, 1518." |
| 3.3 to 7.3 s | Corner: the woman dances |
| 7.3 to 9.8 s | Away: a full-frame crowd |
| From 9.8 s | Rise back to the corner |
| 12.45 to 13.7 s | Reaction on "The records?" |
| From 23.1 s | Presenter beat with a squash step-in: "The cure? More dancing." |

**Variants:**

| Variant | Presenter | Reaction | Scene on the step-in |
|---|---|---|---|
| **A** | 0.83 | Punch-in, 1.28× | The camera re-frames |
| **B** | 0.83 | Pop-in, 0.84 (0.86 asked) | The camera re-frames |
| **C** | 0.66 | Punch-in, 1.28× | The camera holds |
| **OFF** | None: today's corner only (no `modes`) | | |

**Checks:** each variant was checked on every frame against the MOCK
actors' faces, the band and the label. In A, B and C, 0 frames come over the
band, 0 over a face and 0 over the label.

**Outputs:**

| Output | Path |
|---|---|
| Clips | `scratchpad/narr2/clips/narrator-modes-{A,B,C}-silent.mp4` |
| Contact sheets | `scratchpad/narr2/contact-sheet.png`, plus `contact-sheet-overlay.png` with the band and the corner drawn on |
| Stills | `scratchpad/narr2/stills/{A,B,C,OFF}/` |
| Checks | `scratchpad/narr2/checks-{A,B,C}.json` |

## 7. The build plan

### 7.1 Contract (additive)

- `RenderNarrator.modes`, as in the prototype: moments of kind
  `presenter`, `punch` or `pop`, edges of `cut` or `squash`, and
  `returns: 'pop'`. Bounds are in `NARRATOR_MODES`, and the checks are
  `narratorModeIssues`. Already built.
- `ChannelNarrator.modes`, optional. Absent means today's corner only.
  The Say What? values depend on which variant the owner picks; the
  values shown are for A:

  ```ts
  modes: {
    presenter: { height: 0.83, minMs: 2500, maxMs: 8000, perStory: { min: 3, max: 5 }, room: 'camera' },  // C: height 0.66, room 'staging'
    reaction: { kind: 'punch', zoom: 1.4, height: 0.84, minMs: 1000, maxMs: 2000, maxPerStory: 4, gapMs: 30_000 },  // B: kind 'pop'
    returns: 'pop',            // rises and drops at his comings and goings; 'cut' keeps today's edges
    minCornerMs: 4000,
    changeGapMs: 3000,
    shares: { presenter: { min: 0.08, max: 0.12 }, reaction: { max: 0.03 } },
  }
  ```
- `ShotInput.emphasis`: the strongest emphasis (LIGHT or STRONG) in the
  shot's spine block, read from the script's emphasis marks. A reaction
  needs a stressed word to land on.
- The report's presenter section gains `modes`: each mode's share and its
  count of moments.

### 7.2 Planner rules (`modules/animation/src/stage/narrator.ts`, after windows and the track)

1. **Presenter candidates** are sentences, not shots:
   - the story's first spine sentence (beat function COLD_OPEN or
     ORIENTATION);
   - a TURN or REVEAL sentence that answers a question in the sentence
     before it (sentence marks: a "?" end, followed by a short sentence);
   - the story's last sentence (CONSEQUENCE, the handover);
   - a FRAMING line (information class) addressed to the viewer.

   A candidate is kept only if:
   - it lies inside one window;
   - it lasts 2.5 to 8 s (it may be extended to the next shot cut);
   - the presenter's box is clear of every story face, pop and label over
     the beat, after the room is made. The room comes from the camera
     (at most zoom 1.16 and x −0.07, eased over 0.5 s) or from asking the
     choreographer to stage that shot right of about x 0.36.

   The best candidates are taken up to `perStory.max`, spread out.
2. **Reaction candidates** are the shots whose reaction row is `turn`,
   `climaxReturn` or `uncertain`, or whose emotion is EXCITED or TENSE with
   STRONG emphasis. The moment sits on the stressed word, from its start,
   for 1 to 2 s. It is kept under the anti-busy rules (§5) and under
   `maxPerStory` and `gapMs`. Its pose comes from the row, as today.
3. **Away:** the reasons are unchanged. A crowd or establishing shot
   (`wide`) is given up last, so the full-frame story moments survive the
   coverage rule.
4. **Edges:** the planner writes `cut` at a shot cut and `squash` on a
   sentence boundary.
5. **Measures:** the shares, as computed by `modeShares`, and the holds.

### 7.3 Renderer

- Fold `EpisodeWithModes` into `episode.tsx` (the punch wraps the scenes)
  and the per-frame mode into `narrator-overlay.tsx`. This waits until
  SH-2 (`vidgen-sh2`) has landed its changes to `narrator-overlay.tsx`,
  `caption-layer.tsx` and `stage.tsx`. Then the switch in `root.tsx` goes.
- Folding the code in changes the `frame-look` digest. The digest pin and
  `FRAME_RENDER_VERSION` (`episode-frame.5` to `episode-frame.6`) move in
  the same commit. A spec without `modes` must still render identically
  to today (the 16:9 pixel goldens prove it).
- A punch scales the picture only. The honesty label is drawn over the
  punch, unscaled, in the same place: lifted out of the stage and painted
  scenes, as in the prototype. So are a clip's name label (lower third) and
  any label added later.
- Portrait (9:16, SH-2's layout) is off for modes until it has its own
  sizes (KI-536).
- The rise's settle stays gentle in the corner (`RISE_OVERSHOOT.corner`),
  so his shoes never show above the frame's foot.

### 7.4 Checks

- **Never over a face, a pop or a label:** the planner's overlap measure
  (`cornerFrames`, which must be 0) reads each frame's mode box: the
  presenter box, the pop box, and the enlarged corner in a punch with its
  anchor. Today it reads only the corner (KI-534).
- **Never over the caption band:** `clearOfBand` on every moment's size.
  The sizes are derived from the band, so this is 0 by construction, and
  the check proves it.
- **Never over the honesty label** (top-left): `clearOfLabel` on every
  standing size (built). In a punch the label is not scaled, so the check
  is against the punched corner, which is far below it.
- **Holds and shares:** the minimum holds from §5 and the shares within
  the profile's ranges. They become lines of the `presenter` check: a
  share outside its range is a warning, and a hold below its floor fails
  the check.

### 7.5 Tests

- **Contract:** `narratorModeIssues` (already built), and the
  `ChannelNarrator.modes` bounds.
- **Pure code:** `narrator-modes.test.ts` (already built: band sizes,
  punch, squash, pop, rises, shares).
- **Planner:**
  - each rule, with fixtures of sentences and shots;
  - the anti-busy rules;
  - that a profile without `modes` gives byte-identical specs (the
    animation and storyboard goldens).
- **Renderer:** 16:9 pixel goldens unchanged without `modes`; one golden
  each for presenter, punch, pop and rise.
- **Seed:** a seeded Say What? channel gets the setting once; a person's
  channel is left alone.

### 7.6 Profile and guide version

The seed's last step gains `withNarratorModes`, after `withEraMix`. It
gives a seeded Say What? channel `visual.narrator.modes` once, as a new
guide version. A channel whose versions have had the setting, or a
person's channel, is left alone. Earlier versions are never edited, so the
pilot's projects stay pinned to theirs.

### 7.7 Estimate

About 5 working days in one task, after SH-2 and CAPS-1 have landed:

| Part | Time |
|---|---|
| Contract and profile | 0.5 day |
| Planner rules | 1.5 to 2 days |
| Renderer fold-in, goldens and version | 1 day |
| Checks and report | 0.5 to 1 day |
| Seed | 0.5 day |
| A real-episode MOCK-asset render and review | 0.5 day |

## 8. What the owner must decide

1. **A, B or C**, or a mix such as A's presenter with B's pop. The
   difference is the reaction (punch-in or pop-in) and how big the
   presenter is (0.83 or 0.66), with the scene re-framed or held.
2. **His comings and goings:** rises and drops (`returns: 'pop'`), or
   today's edges. For a narrator past the frame's edges, today's edges are
   fades.
3. **How often:** 3 to 5 presenter beats and at most 4 big reactions in a
   story, as proposed, or another rhythm.
4. **Bottom-right:** whether he should ever stand there. That needs new art
   with the "?" the right way round. The recommendation is no.
5. **The caption band**, which is CAPS-1's to decide. His sizes follow it.

## 9. Known issues

KI-530 to KI-539 in [KNOWN_ISSUES.md](../KNOWN_ISSUES.md).

## 10. The build: B, as the owner picked it (SW-042)

The owner: "I prefer option B. The mascot popping up from the bottom feels
much more like an actual character interacting with the scene rather than
a static overlay. Explore developing this as the primary presentation
approach, with dynamic entrances, exits, scaling and positioning depending
on the narrative context. I'd also like the mascot to have independent
movement where appropriate, rather than always zooming the entire
background with it. The goal is to make the mascot feel like it's
participating in the story, while keeping the underlying scenes visually
immersive. Use your judgment on how best to integrate this into the
existing composition system." The coordinator's integration decisions are
in SW-042; this section is how they are built.

### 10.1 Moments

Everything is planned as moments on the spec (`RenderNarrator.modes`,
`packages/core/src/contracts/narrator.ts`), each with its kind, its
entrance, its exit and his actions; the renderer moves only the narrator
layer. Kinds: `corner` (his corner, for an entrance, an exit or an action
there), `presenter`, `pop`, `peek`, and `punch` (kept for other channels;
never on Say What?).

| Entrance | When (from the line) | How it moves |
|---|---|---|
| `rise` | the set-up (COLD_OPEN, ORIENTATION, the story's first line) at a window's start | from the frame's foot, a gentle overshoot |
| `pop-up` | a surprise, a reveal, a "?" line | his corner's anticipation dip, then up from the foot, stretched, with an overshoot settle |
| `slide-in` | a handover, a consequence, a "meanwhile" turn after a run away | from past the left edge, leaning, with a small swing past and back |
| `peek` | a hedged line ("allegedly", "some say", "maybe") | his corner slides out; he leans in 7° from past the left edge, sunk below the foot |
| `spring` | his corner to a presenter beat, on screen | he steps forward and grows, stretched on the way, a squash on landing |

| Exit | When | How |
|---|---|---|
| `drop` | after a pop; a beat that ends a window | down out of the foot (his corner rises back if the window goes on) |
| `duck` | after a question's pop | a squash, eyes half shut, then down |
| `slide-out` | after a peek; before a map, a document or a card; a beat before a handover | past the left edge (his corner slides back in) |
| `spring` | a presenter beat back to his corner | shrinks back, stretched, a squash on landing |
| return drop and rise | `returns: 'pop'`: every run away | a drop before it, a rise after it |

| Action | When | How |
|---|---|---|
| `look` | a shot's first line with nothing named | a body lean (3°, 0.6 of it in his corner) toward who talks, the tallest figure or the scene's centre; the rig has no sideways face |
| `point` | the line names a figure or a thing | the presenting pose, a 4° lean toward it |
| `lean-in` | a tense line | 6° forward, sinking a little |
| `hop` | an excited line, on its stressed word | crouch, hop, land |
| `shrug` | a hedged line in his corner | the shrug pose, his shoulders lifting twice |
| `bob` | a beat's last line | a settle dip at its end |

A lean pivots at the captions' band's top, so his art below it moves left,
never into the band. At most one action a sentence, `actions.gapMs` apart
and `changeGapMs` (3 s) clear of every other change he makes (a window's
edge, a move in or out); none while he is away.

### 10.2 The planner (`planModes`, `modules/animation/src/stage/narrator.ts`)

It runs after his windows and track, on the lines as the captions show
them (`sentenceCues`: beat function, emotion, emphasis, words, mark), in
this order:

1. Presenter beats for the set-up and the story's last line, then the big
   reactions (pops, on a question's last word or a reveal's stressed word),
   then presenter beats for a question's answer and a turn, then peeks.
2. Room for a presenter beat (`presenterRoom`): the shot staged right of x
   0.36 for its whole length (`clearNarratorZone`); only where that cannot
   fit, the camera eased toward the set's left over the beat (zoom 1.02 to
   1.16, x −(0.5 − 0.5/zoom), over 0.5 s); else no beat. Neither stands
   someone in a solid thing at their feet (KI-709) or in front of a painted
   vehicle's middle (KI-750) who was not, nor leaves a thing barely in the
   frame that was not (KI-750). `modes.room` in the report counts each.
3. A slide-in for a handover line after a run away and a slide-out before
   a template scene (a map, a card), as corner moments.
4. Actions, one a sentence.
5. Each moment's drawn size for the poses his track shows over it
   (`standingHeight`), and the tally: shares, counts, every move
   (`modes.moves`), the room, and the frames in the band or over the label.

A portrait layout plans no modes (KI-536).

### 10.3 Sizes, measured at 1920 × 1080 against Say What?'s caption look

| | Asked | Drawn |
|---|---|---|
| Presenter beat (front pose) | 0.83 | 0.83 |
| Pop (front pose) | 0.84 | 0.83 (KI-540) |
| Peek (sunk 0.1, leaning 7°) | 0.62 | 0.62 (0.68 would fit in any pose) |
| Shocked pose | | at most 0.75 |
| Any pose | | at most 0.745 |

The band is the channel's caption look's block (`captionBlock`, SW-041):
for Say What? x 0.25 to 0.75, y 0.7135 to 0.9253, two lines with the
last baseline at 0.89. The planner reads it from the guide's
`visual.captionLook`, so a story inside an episode, whose captions are
burned over the episode's cut and not drawn on its own spec, keeps clear
of them too, and writes it on the spec (`narrator.modes.band`); the
renderer draws with that band (`captionBandOf`). A channel without a
caption look keeps clear of the default band (`DEFAULT_CAPTION_BAND`, y
0.726 to 0.925). Against the real block, which starts 0.0125 higher than
the band first assumed, no presenter, pop or peek size shrank: the front
pose's 0.83 is the honesty label's limit, not the band's. Only the
ceilings of the wider poses came down (shocked 0.77 to 0.75, any pose
0.76 to 0.745), and no moment holds one of them at full size (KI-541).

### 10.4 The preview

A silent MOCK 1080p clip of the real planner's output on a stand-in story
(the dancing plague, 8 shots, 95 s): 3 presenter beats (11% of the story,
all staged, no camera), 1 pop, 1 peek, 6 actions, every entrance, exit and
action above at least once, 0 frames in the band or over the label, 0
overlaps. The planner's test (`narrator-modes.test.ts` in
`modules/animation/src/stage`) holds the same story to it.

### 10.5 Not built (NARR-3)

- Walking across the scene, handling a prop.
- A right-facing drawing, or a sideways-look face (KI-539, KI-545).
- Modes in portrait (KI-536).
- Pixel goldens of each move (KI-548).
- Telling the choreographer and the look judge of the moments (KI-544,
  KI-547).
- A medium presenter size, so his place across the frame can vary (KI-542);
  a pop drawn at the asked 0.84 (KI-540).
- The camera fallback's rate measured over real stories, not the stand-in
  alone (KI-543); cue words beyond English (KI-546).

