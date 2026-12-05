# Shorts from every episode: design

Date: 2026-12-05. Status: designed (SHORTS-0), not built. Base: `95571e6`.

The owner's words: "The system should also still make high quality shorts out of the content aswell so we can use it
as cross promotion probably 5-6 shorts per video atleast that we can post after the long form has gone out and tag
the video in the shorts", and "Everything is gonna come down to making it as high quality as absolutely possible
without breaking the bank. People will be aware it's AI content I have to disclose that but if we make it so good
it's indistinguishable then we are on the right path".

Standing rules this design keeps: nothing is published without the owner's Gate 2; the pilot goes out private and
from episode 2 Approve means public (SW-028); nothing in the Clips repository changes (its lessons are used); no
purchase or recurring spend is added.

## 0. The short answer

| Question | Recommendation | Why, in one line |
|---|---|---|
| How many, from what | 6 Shorts per episode (5 when the stories cannot give 6), at least one per story, at most two | Every story is a reason to watch the episode; two from the best stories fill the set |
| Which moments | The story's own content opportunities (SHORT or BOTH), **re-ranked after the story's render passes** | The architecture's ranking is the prior; only after the render are the real sentences, their spoken length and the pictures known |
| Length | **35 to 50 s, never over 58 s**, never under 20 s | Over one minute, any copyright claim blocks a Short worldwide (our score is classical recordings); one surprising thing, its payoff and a pointer take 90–130 words |
| Script | **Lift, cut and re-order the story's approved sentences**; write only the hook (when no lifted sentence is one) and the pointer | The words were already checked and approved; the Judge can check a lift exactly; no new fact can creep in |
| Voice | **Re-voice the whole Short** in the channel's voice profile, one take | About US$0.06 a Short; the hook must come first, and splicing long-form takes would put seams in tone and level |
| Picture | A **true 1080×1920 render** of the story's own staging, re-timed to the new narration and **re-framed by code** for 9:16; the set drawn as a band with its floor carried down | Keeps the acting the Judge and the owner already passed; sharp (drawn, not cropped); no new pictures in the common case |
| Narrator | Bottom-left, his face inside the safe box, his body running down behind the platform's bottom bar, the sticker halo on | He is the channel's face; the bottom of the frame is covered anyway |
| Captions | Big brand captions in a fixed band above him (y 800–1000), the hook's first sentence on screen from frame 0 | The middle of the screen is where the eye rests and nothing of the platform covers it |
| Sound | The same rules as the story (meaning-first effects at the profile's levels, music under, −14 LUFS), the source's plan re-timed | Nothing new to tune; SOUND-3's rework flows through |
| QA | Code pre-checks (hook timing, claims only, safe areas, caption size, loudness, length) and the Judge's `short.1` rubric; one send-back, then dropped | The Shorts' own small gate; a bad Short never blocks the episode |
| Gate 2 | The Shorts strip on the episode's Gate 2: approve the set, drop any one | One decision, one place |
| Schedule | Uploaded only once the long form is confirmed public; one a day from 24 h after it, at most one Short a day on the channel | Never before the long form; a day to link them; no Short competes with its siblings |
| Link to the long video | Description line (not clickable in Shorts), **the Related video link set by the owner in Studio** from a dashboard checklist (about 10 s each); **no automatic comment** | The Related video link is the only clickable path from a Short and has no API; links in Shorts comments are not clickable |
| Cost | ≈ **US$0.55 a Short, ≈ US$3.30 an episode** (≈ A$4.80), capped at US$6 an episode inside the episode cap | Paid for: the re-voice and the checks. Not paid for: new pictures, video generation, generated music |

The mock-up of a Short's first frame is
`/tmp/claude-0/-home-user/27e673c7-1b96-5e4a-852b-3e977f09bec4/scratchpad/shorts0/short-first-frame-mockup.png`
(and `…-safe-areas.png`, the same frame with the platform's zones drawn on). See §3.7.

## 1. Selection

### 1.1 Where the moments come from

Each story of an episode is its own project (`kind = EPISODE_STORY`) with an approved architecture, an approved
script, a narration and a Judge-passed render (ANTHOLOGY_EPISODES §1.5). The architecture already proposes
`content_opportunities` (ARCHITECTURE.md §13, "Content opportunities"; STATUS.md SE2): LONG_FORM, SHORT or BOTH, at
most 12, each naming beat ids, its claims (only those of its beats, so only approved dossier claims), a hook, a
central question, a payoff, a target duration (15–180 s), whether it stands alone (`independent` / requires
context), and a SHORT-FORM POTENTIAL (hook 0.25, payoff 0.20, standalone 0.20, visual 0.15, emotion 0.10, pace
0.10). In the episode path nobody approves them (the architecture gate is the Judge's), so they stay PROPOSED. The
Shorts use every opportunity of format SHORT or BOTH that is not REJECTED, on the architecture the approved script
tells.

### 1.2 When: after the story's render passes, not before

**Re-rank once the story's render has passed the Judge.** The architecture ranks ideas before a word is written. By
the time the render passes, the system knows, for each opportunity:

- its sentences: beat ids → the approved script's blocks (`script_blocks.beat_ids`) → their sentences, with claims
  and class;
- how long they take to say: the blocks' times on the story's narration;
- what they look like: the render's scenes that cover those words (`shot_blocks`, the render spec's scene times);
- whether those scenes can be re-framed for 9:16 (§3.4), and whether they have people doing the thing said.

Re-ranking then costs nothing (code) and avoids a Short that reads well on paper but has a dull picture or is 90 s
of speech. The picker runs per story when its render passes, and the episode's set is chosen when the last story
passes, so the Shorts are made while the episode is assembled and checked.

### 1.3 The picker's score (code, no model call)

| Part | Weight | From |
|---|---|---|
| The architecture's short-form potential | 0.50 | `content_opportunities` |
| Fit | 0.30 | Lifted sentences can make 35–50 s (full marks) or 25–58 s (half); the hook claim is ESTABLISHED (else a hedge must open the Short: marked down, not out); at least 75% of its scene time can be re-framed (§3.4); a person of the story acts in every scene |
| Variety | 0.20 | A different story type, place or beat function (reveal, absurd figure, human reaction, consequence) from the picks already made |

**Hard rules.** An opportunity that requires context is out. A FICTION beat is never in a Short (out of the
episode's frame, a dramatised moment could pass for fact). A RECONSTRUCTION beat may be used only in the words the
script used for it (its hedge travels with it). Two Shorts never share a sentence.

### 1.4 The mix per story

| Stories in the episode | Shorts per story | Total |
|---|---|---|
| 3 (the pilot's size) | 2, 2, 2 | 6 |
| 4 | 2, 2, 1, 1 (the two best stories get two) | 6 |
| 5 | 2, 1, 1, 1, 1 | 6 |
| 6 | 1 each | 6 |

A story with no eligible moment gives none and the next best story gives one more (still at most two). Fewer than 5
eligible moments in the whole episode: the set is smaller and the Gate 2 card says why. The intro, transitions and
conclusion give no Shorts: they are the presenter's connective words, not a surprising true thing.

### 1.5 What every Short is

1. **A hook in the first 1–2 s**: frame 0 already shows the story's people mid-action, the narrator, and the hook
   sentence as a caption (§3.6); the voice starts within 0.3 s and has said the hook by 3.3 s.
2. **One surprising true thing**: one claim, the one the hook promises, told with what it needs and nothing else.
3. **A payoff**: the "say what?" turn, the sentence the story built to.
4. **A pointer to the full episode**: a last line, picked by code from a fixed set, that promises only what the
   episode delivers ("The whole story is in our new episode."). It never says "link below": the Related video link
   is set by hand and might not be set yet.

### 1.6 Length, from the evidence

Shorts may now run to three minutes; YouTube's help page on three-minute Shorts also says that a Short **longer than
one minute with an active copyright claim of any type, including manual claims, is blocked globally**, not played,
not recommended and not monetised (https://support.google.com/youtube/answer/15424877). Our score is classical
recordings from the music library: public-domain works, but recordings are a common target of matching claims. Under a
minute, a claim only moves the revenue.

The published studies disagree and none is controlled: one dataset of 16,537 videos favours 16–30 s for median
views and warns that this is a correlation (https://www.overseeros.com/blog/best-youtube-shorts-length); another of
5,400 Shorts found 50–60 s videos far ahead of very short ones
(https://piktochart.com/blog/how-long-youtube-shorts.md); a creator survey says under 30 s
(https://www.adobe.com/express/learn/blog/youtube-shorts-length-study). Shorter Shorts keep a higher share watched
(loops count). YouTube's own advice is to fit the length to the story.

**Recommendation: 35–50 s, hard ceiling 58 s, floor 20 s.** 58 leaves room under the minute for the platform's
rounding. One surprising thing, its payoff and the pointer take 90–130 words at the narrator's measured pace (the
writer is given a word budget from the channel's measured words per minute). Phase 3 (§9) tests 30–40 against
40–50 against 50–58 on our own channel and may move the target; the 58 s ceiling stays while the score can draw a
claim.

## 2. Script and voice

### 2.1 Lift, cut and re-order; write only the hook and the pointer

The Short's writer (one model call per Short) is given the opportunity, the approved script's blocks of its beats
and their neighbours (text, class, claims, presentation, narrated length), the episode's title, and the rules:

- **A lifted sentence** is an approved sentence, word for word, with three allowed edits only: a leading connective
  dropped ("But", "So", "And then"); a pronoun replaced by the noun it stands for in the script ("they" → "the
  rat catchers"); a trailing clause dropped at a comma or dash. Code checks each lift against its source block
  exactly (the edits are the only differences).
- **The hook** is the first sentence. Best: a lifted sentence that states the surprising thing ("Hanoi paid a cent
  for every rat tail."). Otherwise one new sentence whose figures, names, places and dates all occur in the
  Short's lifted sentences or their claims (the pays-off check's reading of figures, `extractFigures`,
  `modules/story/src/text.ts`), worded with the same hedge when its claim is not ESTABLISHED. Either way, at most
  8 words, so that it is said by 3.3 s.
- **The pointer** is code's, not the model's (§1.5).
- Also written in the same call: the title, the description's one-sentence lead and two topic hashtags (§6).

The writer may not add a fact, a quotation or an adjective that changes a claim's strength. A Short that cannot be
made from lifts plus a hook is not made; the next candidate takes its place.

**Why not a free rewrite.** A fresh script from the claims could read a little tighter, but every new sentence is a
new chance to overstate, and checking it needs the whole script pipeline again (fact checker, presentation rules).
The lifted sentences were written, fact-checked, judged and, by Gate 2, heard by the owner. A lift is checked by
string comparison. **Why not the long-form segment as it is.** It begins in the middle of a five-minute arc: no hook
in the first two seconds, pronouns pointing at earlier minutes, and a pace built for a long watch.

### 2.2 Voice: re-voice, same voice

The whole Short is read again by the channel's voice profile (the same voice, the same delivery settings, the story's
approved pronunciations), as one take through the path the channel sample already uses (`narrateSample`,
`modules/animation/src/sample/narration.ts`), with the hook marked for energy. Character times come with the take, so
the narrator's mouth and the captions follow it exactly as in a story.

| | Re-voice (recommended) | Re-use the long-form audio |
|---|---|---|
| Cost | ≈ 700 characters × US$0.08 per 1,000 ≈ **US$0.06** (≈ US$0.07 with a retake of the hook) | US$0 |
| The hook first | Read as an opener | A sentence from minute 3 spliced to the front |
| Joins | One continuous read | A seam at every cut: room tone, level, pitch, breath |
| Pace | Short's pace | Long-form pauses kept or chopped |

Six cents buys the single biggest audible difference between a Short that sounds made and one that sounds cut.

### 2.3 Who checks it

**Code first** (free, before the voice is paid for): every sentence is a valid lift or the hook; the hook's figures,
names and dates occur in the lifts or their claims; every claim of the Short is a claim of its source blocks; a
non-ESTABLISHED claim keeps its source's hedge words; no FICTION block; the first sentence holds no pronoun without
its noun; the word count fits the length (§1.6). A failure goes back to the writer once with the reasons.

**The Judge** (`short.1`, §5.2) then reads the Short against the same claims, as it reads a story's script: is
anything said more strongly than the claims allow, does the hook promise what the Short pays off.

## 3. Picture

### 3.1 A true vertical render, not a crop or letterbox

| | Re-render 1080×1920 from the scene specs (recommended) | Crop the 16:9 render | Letterbox the 16:9 render |
|---|---|---|---|
| Sharpness | Drawn at full resolution | A 608-px-wide slice blown up 1.78× | Sharp but small |
| People's size on a phone | ≈ 520 px of 1920 | Huge and soft, or cut off | Tiny: a 16:9 strip in a tall frame |
| Narrator and captions | Placed for 9:16 and its safe areas | Burnt in where 16:9 put them, half cut away | Too small to read |
| Timing | On the Short's own narration | On the long form's | On the long form's |
| Cost | Render CPU only (§8) | Encode only | Encode only |

Cropping a finished frame also cannot move anything: the narrator's corner, the captions and anything near the
edges are lost. The render is ours, so the picture can be laid out again from the spec rather than cut.

**What the renderer does today.** A RenderSpec carries its width and height, and the templates scale by `u` (one
design pixel at 1080 on the short side), so a 1080×1920 spec renders. But three things are 16:9-only: stage
positions and actor heights are fractions of the frame (16:9 staging in a 9:16 frame doubles people's height and
squeezes their spacing); the narrator's corner (`narratorZone`, `packages/core/src/contracts/narrator.ts`) at 9:16
falls back to a corner 0.47 of the width wide; and the captions keep clear of that corner on **both** sides
(`captionInset`, `caption-layer.tsx`), which at 9:16 leaves them 61 px. So the renderer needs the portrait layout of
§3.3 (package SH-2), and the mock-up is a composite (§3.7).

### 3.2 The frame and its safe areas

YouTube publishes no safe zone for organic Shorts; the only first-party figure is its **Universal Video Ad Safe
Zones** sheet (vertical, 1080×1920: top 288 px, left 48, right 192, bottom 672; a safe box of 840×960;
https://services.google.com/fh/files/misc/universalsafezones-youtube.pdf). It is stricter than an organic Short needs
(it allows for an ad's call to action), and that suits us: the organic bottom bar grows with a long title and with
the Related video link itself. **Everything that must be seen or read sits in that box: captions, every face, the
hook's action.** The set, bodies and the narrator's legs may run outside it.

| Band (1080×1920) | y (px) | What goes there |
|---|---|---|
| Top bar | 0–288 | Sky, roofs, ceilings: the set's top. Nothing that must be seen |
| Stage | 288–800 | The story's people and what they do; their faces inside x 48–888; the floor line at y 800 |
| Captions | 800–1000 | Two lines at most, centred on x 468 (the safe box's centre, not the frame's) |
| Narrator | 1000–1248 | His antennae and face (face box x 48–360, y 1090–1248); story foreground (a rat running past) right of him |
| Bottom bar | 1248–1920 | The floor carried down, the narrator's body; under the title, channel, Related video link and sound rows |
| Right column | x 888–1080 | The set and the edges of the action; no face, no caption, no prop that matters |

### 3.3 The narrator's place

Bottom-left, as in the stories, facing into the picture, never mirrored, drawn only from the vector master with all
his life (breath, blinks, nods, the lively mouth, blink cuts and squashes; SW-031, SW-034). In 9:16 he is about 500 px
tall (0.26 of the frame's height), his casing at the frame's left edge, his face inside the safe box. He cannot also
bleed below the frame as he does in 16:9: with his face in the box his feet end near y 1480, inside the bottom bar. So
he always wears the sticker halo there, which reads as a presenter sticker over the scene rather than a man standing
in the street. He is on screen from frame 0 to the end except during a map or document shot that needs the width (as
in the stories), and he never covers a caption. A new `narratorZone` portrait corner (SH-2) states this geometry; the
16:9 corner is untouched.

### 3.4 Re-timing and re-framing the story's staging (code)

The Short's scenes are the story render's own scenes (its spec, stored with the render) for the sentences it lifts.

**Re-time.** The source scenes' times are on the long-form narration's clock; the Short has a new take. For each
lifted sentence, its words are aligned with the source's (exact for a verbatim lift; an inserted name or a dropped
connective or clause is matched around); every time in a scene (poses, entrances and exits, hops, talk ranges, prop
keys, camera keys, the sound plan's moments) is moved through that piecewise-linear map. A scene is cut to its
sentence's span on the new clock; a dropped clause's actions are dropped. The hook, when it is not a lift, takes the
payoff scene's staging from its busiest moment (frame 0 shows the action, not an entrance).

**Re-frame.** The 16:9 stage is a world; the Short shows a window of it:

1. **Scale.** The world is drawn at a scale s that makes the tallest person in the shot about 0.27 of the frame's
   height (≈ 520 px), s within 0.8–1.1 (sharp: never enlarged past 1.1).
2. **Floor.** The set's measured floor line (`surfaces.ts`, already read once per set) lands at y 800.
3. **Window.** Its width is 1080/s world pixels (51% to 70% of the set's width). Its centre follows the shot's
   action: the box round the people who act (talk, change pose, move) and the props they use, kept on the set.
4. **Compress.** If the action is wider than the window less its margins, people and props are moved toward the
   window's centre by one factor k (order and facing kept), down to k = 0.6.
5. **Split or drop.** Wider still: the shot is split at a word boundary into two portrait shots, one per group of
   actors, each on its own words; if one continuous action cannot be split (a walk across the whole set), the
   non-acting extras are dropped (never a person doing the narrated action); if that still does not fit, the
   scene is **unre-frameable** (below).
6. **Camera.** Punch-ins and pans keep their zoom and timing about the new window.
7. **Checks.** The story's own staging checks run on the result (`people`, `no-pops`, `props-grounded`), plus the
   safe areas (§5.1).

**Shots that cannot be re-framed.** Maps, documents, charts and timelines are re-laid out by their own templates,
which already have portrait layouts (the timeline turns vertical), shown in the stage band with the narrator
stepped aside as in the stories. A stage scene that stays unre-frameable after step 5 is replaced by its
neighbouring re-framed scene held longer; if replaced scenes would cover more than 25% of the Short, the Short is
dropped and the next candidate is made (the picker already marks these down, §1.3).

### 3.5 The set in 9:16, and the only pictures a Short may need

**No new pictures by default.** The set's painting is drawn as a band at the world's scale, its window cropped
(downscaled, so sharp). Above the band, if any gap is left, the set's top-row colour continues (it lies under the
platform's top bar). Below it, the floor is carried down to the frame's foot as flat floor colour (sampled from the
set's bottom rows) under a wobbly darker kerb line, as the cut-out look draws everything: flat colours with an
outline. Everything keeps its place relative to the painting (a counter, a door, a desk), because the painting is
the same one. The flat ground is also what the captions and the narrator need behind them: calm and readable.

**A portrait plate, only when the extension fails.** Where the look judge marks the carried-down floor as wrong (a
set whose bottom is not a floor: a harbour, a rooftop, a patterned interior), that set gets one portrait plate,
1088×1920, painted by the cast library from the set's own description with the 16:9 set as its reference, checked
by the same set check and the surfaces call; the shot's people are placed on its measured floor. Cost: about
US$0.002 for the picture at the image provider's list price plus about US$0.02 each for the check and the surfaces
call, **≈ US$0.05 a plate, at most two a Short**. Expected well under one a Short.

No video generation, no new characters (the cast is the story's), no new props.

### 3.6 Big captions and the first frame

**Captions** (the existing `shorts` style, laid out for 9:16): Montserrat ExtraBold, 92 design px (a line about 5–6 mm
tall on a 6-inch phone held upright, against about 2 mm for the 16:9 captions seen upright), white with a 13 px
near-black outline and a hard shadow, the word being spoken in the brand yellow `#FFD700` with the style's little pop;
at most two lines and about 16 characters a line; inside the captions band. The words are the script's as written,
with their capitals and punctuation, and a cue breaks at every sentence end and scene cut, as in the stories (SW-031).
Burned in: a Short has no sidecar captions worth relying on.

**The first frame is the hook.** No fade from black (the long form's 400 ms fade-in is dropped). Frame 0 shows:

- the hook's scene at its busiest moment, with at least one person of the story doing the thing;
- the narrator in his corner with the face of the line (surprised, excited);
- the hook cue: the first sentence already on screen whole (or, past two lines of about 16 characters, its first
  part to a word break), its key words (named by the writer, the claim's subject) in yellow; from the next cue on,
  the usual word-by-word highlight.

The Short ends on a cut, not a fade, so its loop restarts on the hook.

### 3.7 The mock-up

`/tmp/claude-0/-home-user/27e673c7-1b96-5e4a-852b-3e977f09bec4/scratchpad/shorts0/short-first-frame-mockup.png`
(1080×1920) and `…/short-first-frame-mockup-safe-areas.png` (the same, with the platform's zones, the safe box, the
captions band and the narrator's face box drawn on). The pilot's money theme: Hanoi, about 1902, the rat bounty. A
French official at his bounty desk holds up a coin, a rat catcher in a conical hat holds up a bunch of rat tails, and
a rat with no tail runs off in the foreground (the twist the Short pays off). Caption: "A cent for every **rat
tail.**" The narrator is the canonical vector master (presenting pose) with the sticker halo.

It is labelled MOCK-UP and is a **composite**, not a render: the renderer cannot lay out 9:16 without the changes of
§3.1, so the frame was drawn in a headless browser from hand-drawn vector stand-ins for the set and cast (in the
cut-out look: giant round heads, dot eyes, stick-thin limbs, flat colours, a wobbly outline), the brand fonts and the
mascot's master file. No provider was called. The real Short would use the story's own painted set and cast.

## 4. Sound

The same rules as the story, because the Short is a story render in a new frame:

- **Narration**: the new take (§2.2), the profile's delivery.
- **Effects**: the story render's sound plan (beds per place, spot effects on actions, the flair) moved through the
  same time map as the pictures (§3.4), then placed by the same planner rules (the profile's levels, spots in the
  narrator's pauses, at most the profile's density) and checked by the same `sfx-levels`. Whatever SOUND-3 sets
  for stories applies to Shorts unchanged. The rule that a section's first 2.5 s are clear of effects applies to the
  Short's first sentence: the hook is heard clean.
- **Where the sounds come from**: with `SFX_REUSE_ACROSS_VIDEOS` on, the story's own sounds are found again (US$0);
  off (today), the Short's render makes its own, about 75 s of sound, ≈ US$0.15 at US$0.002 a second (KI-322 is the
  owner's question for both).
- **Music**: the story's own cue track, entering at a phrase boundary near where the Short's main scene played,
  under the voice at the tone profile's levels (20 dB under speech, 8 dB in gaps, ducked), faded out over the last
  second. From the library only (licensed, credited; US$0). No generated music.
- **Loudness**: the mix to −14 LUFS integrated, −1 dBTP, as every render.

## 5. QA: the Shorts' own small gate

### 5.1 Code pre-checks (free, every Short)

| Check | Pass |
|---|---|
| Format | 1080×1920, 30 fps, H.264, yuv420p |
| Length | 20–58 s |
| Hook timing | First word by 0.3 s; the hook sentence (at most 8 words) said by 3.3 s; at frame 0 a story person in the safe box, the hook cue and the narrator on screen |
| Stands alone | The first sentence has no pronoun or "that year"/"the plan" without its noun; the opportunity is `independent` |
| Claims only | Every sentence a valid lift or a hook made of their figures and names; every claim one of its source blocks'; hedges kept; no FICTION |
| Captions legible | Every cue inside the captions band; 92 design px; at most 2 lines; never over the narrator |
| Safe areas | Every face (the top 22% of a person's box, as the narrator's corner counts faces) inside the safe box in at least 95% of the frames it is on screen; the narrator's face box always inside; nothing that must be read in the right column or the bars |
| Staging | `people`, `no-pops`, `props-grounded` on the re-framed scenes |
| Loudness and mix | −14 LUFS ± 1, true peak ≤ −1 dBTP; `sfx-levels` and `music-levels` as in the story |
| Pointer | The last sentence is one of the fixed pointer lines |

A failure goes back once to the step that made it (the writer, or the re-framer with the failing shot replaced),
then the Short is dropped with the reason.

### 5.2 The Judge: rubric `short.1`

One vision call per Short: six frames (0, the hook's end, three spread, the last), the script with each sentence's
source block and claims, and the opportunity. Criteria: **hook** (0.25: frame 0 and the first sentence make you
stay), **stands alone** (0.20), **honest** (0.20; a blocking floor: anything said or shown more strongly than the
claims allow fails whatever the score), **payoff** (0.15), **picture** (0.10: people doing what is said, readable at
phone size), **pointer** (0.10: promises only what the episode has). Pass at 7.5. A send-back rewrites once with the
Judge's fixes (writer, voice, render, Judge again); a second failure drops the Short and the next candidate is made,
at most two replacements an episode. The Judge never escalates a Short: the owner sees the dropped ones, with the
reason, on the Gate 2 card.

## 6. Packaging and the link to the long video

### 6.1 Title, description, hashtags

- **Title**: at most 60 characters (aim for 40: the feed shows a line), sentence case, the hook as a plain curiosity
  line, no hashtags, no "#Shorts". It carries a claim key, and every figure and name in it must occur in that
  claim, which a lifted sentence of the Short cites (the episode's "pays off" check, ANTHOLOGY_EPISODES §10.4,
  run on the Short's sentences instead of the cut's). Example: "Hanoi paid a cent for every rat tail".
- **Description** (composed by code, as the episode's is): line 1, "The full story: <episode title>" and the long
  video's link (`https://youtu.be/<id>`); the writer's one-sentence lead; the AI disclosure line the channel uses;
  the reconstruction note when a lifted sentence is a RECONSTRUCTION block; "Sources are in the full episode's
  description."; the music credit lines the track's licence asks for; the hashtags.
- **Hashtags**: three at the end of the description: `#SayWhat` and two topic tags (place or era, and subject) from
  the story's catalogue entry. `#Shorts` is not needed: a square or vertical video up to three minutes is a Short
  by its shape.
- **Flags**: synthetic media declared (as the publisher already does), not made for kids, the channel's category.
  **Also declare `paidProductPlacementDetails.hasPaidProductPlacement: false` explicitly**: since 16 November 2026
  the property no longer defaults to false, and an upload that leaves it out "isn't declared as free of paid product
  placement" (https://developers.google.com/youtube/v3/revision_history). The publisher does not send it today, for
  the long form either; SH-5 adds it to both.
- **Thumbnail**: the Short's first frame (it is the hook), set with `thumbnails.set` once processing has succeeded:
  the API takes custom thumbnails for Shorts since 3 November 2026 (revision history, above). 50 quota units.

### 6.2 The long-form link: where it can and cannot be clicked

YouTube's help page on links says **URLs in Shorts comments and Shorts descriptions are not clickable**, and that the
**Related video link in Shorts is clickable** (https://support.google.com/youtube/answer/13748639). So the
description's link is there to be read and searched, not tapped. The one tap from a Short to the episode is the
Related video link.

### 6.3 The automatic comment: not built

`commentThreads.insert` exists and costs 50 units, but it needs the `youtube.force-ssl` scope
(https://developers.google.com/youtube/v3/docs/commentThreads/insert). The app holds `youtube.upload`,
`youtube.readonly` and `yt-analytics.readonly` (`YOUTUBE_SCOPES`, `modules/judge/src/youtube.ts`). Adding it means a
reconnect and a grant to edit and permanently delete the channel's videos and comments, for a comment whose link is
not clickable and which the API cannot pin (the comments resource has no pin method:
https://developers.google.com/youtube/v3/docs/comments). **Recommendation: no automatic comment.** If the owner later
wants one, or wants the publisher to hold a Short whose link is not set, the change is that one scope plus a
reconnect; the comment would name the episode in words.

### 6.4 The Related video link: Studio only, a checklist for the owner

**Finding (checked 2026-12-05 against the current reference).** The YouTube Data API v3 has **no field or method to
set a Short's Related video**:

- The `videos` resource lists no property for a related or linked video; the nearest are `brandPartner` (a brand
  partner linked for brand-partner access, added 7 July 2026) and the deprecated `topicDetails.relevantTopicIds`
  (https://developers.google.com/youtube/v3/docs/videos).
- `videos.update` writes only the parts `brandPartner`, `localizations`, `paidProductPlacementDetails`,
  `recordingDetails`, `snippet` and `status`, none of which carries a related video
  (https://developers.google.com/youtube/v3/docs/videos/update).
- The revision history (newest entry 16 November 2026) has no entry about a related video for Shorts
  (https://developers.google.com/youtube/v3/revision_history).
- YouTube's help page gives the steps in YouTube Studio only: Content → the Short → Related video (from your
  channel; it must be public or unlisted) → Save; and it needs **advanced feature access**
  (https://support.google.com/youtube/answer/14075157).

The vendors' report holds: it is Studio-only, with no public API.

**The checklist** (phone-first; on the Inbox and on the episode's Out step), one card per episode once its Shorts
are uploaded: "Link 6 Shorts to *Money That Stopped Working* (about a minute)". One row per Short:

| Row | Shows |
|---|---|
| The Short | Its first frame, title, length, the time it goes public ("in 21 h") |
| Open in Studio | `https://studio.youtube.com/video/<shortId>/edit` (desktop Studio, where the help page documents the step) |
| Pick this video | The long video's thumbnail and its exact title, so the right one is picked from the list |
| Steps | "Related video → pick it → Save" |
| Done | A tick, recorded with who and when |

About 10 s a row. A row not ticked 2 h before its Short goes public shows in "Needs you". The Short still goes
public at its time (the app cannot change a scheduled time without the broader scope); the row stays until ticked
or dismissed, because a link added later still helps. The app cannot read whether the link was set (no field), so
the tick is the owner's word.

## 7. Approval and schedule

### 7.1 Gate 2: approve the set, drop any one

The episode's Gate 2 card (`WatchApprove.tsx`) gains a **Shorts strip** under the player: a vertical player per
Short, its title, length, the story it comes from, its planned day and the Judge's line; a **Drop** toggle on each
(an optional reason, recorded for the learning loop); the dropped-by-the-Judge Shorts listed with their reasons.
**Approve** approves the episode as today and the Shorts not dropped, in the same approval: Gate 2's record
(`EPISODE_PUBLICATION_APPROVED`) gains the approved Shorts (each with its render, title, description, hashtags and
day), and the upload sends exactly that. Dropping all six is allowed. Not this one (reject) leaves the Shorts with
the episode: a story re-rendered after a rejection has its Shorts made again.

Shorts never hold the episode. They are made while the episode is assembled and checked (≈ 15–20 min against ≈ 25),
so they are usually ready together. Any not ready when the episode reaches Gate 2 come later on a Shorts-only card
(the same strip, approve the set or drop any one).

### 7.2 Upload only after the long form is public, then one a day

- **Never public before the long form.** Shorts' publications are created only when the episode's publication is
  PUBLISHED **and** the platform says the video is public (`videos.list`, `status.privacyStatus`, under the
  read-only scope the app holds). Each Short is then uploaded private with its own `publishAt`, all at once, so the
  owner can link them all in one sitting (the link needs the episode public, and a scheduled Short exists in Studio).
- **Cadence: one a day, starting 24 h after the long form goes public**, at the channel's publishing hour; at most
  one Short a day on the channel (a new episode's Shorts take the next free days); the strongest first; never two
  from the same story back to back. Six Shorts fill the six days to a weekly episode's next one.
  Why: a full day to link them; the long form's first day is its subscribers' and notifications' alone; a Short
  earns most of its views in its first days, so one a day keeps siblings from competing; a daily Short keeps the
  channel active between weekly episodes. This is a reasoned default, not a measured one: Phase 3 tests the gap.
- **Guards.** Before each upload and again before each Short's time, the publisher checks that the long form is
  still public; if it is not, nothing more is uploaded and the owner is told which Shorts are already scheduled
  (they must be set private in Studio: the app cannot change them without the broader scope).
- **Quota.** Six uploads (their own bucket of 100 a day), six thumbnails (300 units), a few list calls: well inside
  10,000 units a day (https://developers.google.com/youtube/v3/determine_quota_cost).

### 7.3 The pilot

The pilot goes out private, so it gets no Shorts at its Gate 2 (a Short must not point at a private video, and the
Related video link needs a public or unlisted one). Its story renders, scripts, narrations, casts and sets are
stored and pinned (the catalogue), so its Shorts can be made later: a **Make Shorts** button on a published
episode's page runs the same job from the stored renders and brings the Shorts-only card; once approved they follow
§7.2 from the moment the episode is public. From episode 2 the Shorts come with Gate 2 as above.

## 8. Cost and time

Prices are the ones the ledger uses: the writer and Judge model at US$4 / US$20 per million input / output tokens,
the voice at US$0.08 per 1,000 characters, sound effects at US$0.002 a second, a 1088×1920 picture at about US$0.002.
A$ at 1.45.

| Per Short | Expected (US$) | Upper (US$) | Note |
|---|---|---|---|
| Picker | 0 | 0 | Code |
| Writer (one call: ≈ 12k in, ≈ 2k out) | 0.09 | 0.18 | Upper: one rewrite |
| Code checks | 0 | 0 | |
| Voice (≈ 700 characters) | 0.07 | 0.14 | Upper: read twice |
| Re-time, re-frame, spec | 0 | 0 | Code |
| Portrait plates | 0.02 | 0.10 | Only when the floor extension fails; at most two |
| Sound effects | 0.15 | 0.30 | US$0 with `SFX_REUSE_ACROSS_VIDEOS` on |
| Look judge on the Short's frames | 0.02 | 0.04 | |
| Judge `short.1` (≈ 16k in, ≈ 1.5k out) | 0.10 | 0.20 | |
| Send-backs (about one Short in three) | 0.10 | in the uppers | |
| Music, packaging, upload | 0 | 0 | Library; code; quota |
| **A Short** | **≈ 0.55** (≈ A$0.80) | **≈ 0.96** | ≈ 0.40 with sounds reused |
| **An episode (6)** | **≈ 3.30** (≈ A$4.80) | **≈ 5.80** | ≈ 2.40 with sounds reused |

**Render time.** On production (32 CPUs) a 5-minute story renders in about 5 minutes (OPS-1). A 9:16 frame has the
same pixels as a 16:9 one, so a 45 s Short takes about 1.5–2 min of the whole machine (frames, mix, encode): ≈ 50–65
CPU-minutes, no paid cost, but it takes the one-render-at-a-time slot: ≈ 10–12 min an episode. With the writer,
voice and Judge, the six Shorts take ≈ 15–20 min of wall time, alongside the episode's assembly, QA and packaging
(≈ 25 min).

**The episode cap.** A new `production.shortsCapUsd` of **US$6** an episode (≈ A$8.70), counted in the episode's
spend; the Shorts job makes as many as fit, best first, and says so if it stops. The episode cap stays US$110: a
five-story episode is expected at ≈ US$69–76, so ≈ US$72–80 with Shorts. The pilot's Shorts, made later, have their
own US$6.

**Where quality is worth paying for, and where not.**

| Worth it | Not worth it |
|---|---|
| Re-voicing (six cents; the biggest audible difference) | Re-using long-form audio to save six cents |
| The Judge's vision check (ten cents; catches the dull or overstated Short before the owner's time is spent) | A model call to pick moments (the scores exist; code ranks them) |
| A portrait plate where the floor extension fails (five cents) | New pictures for every set by default; video generation; new cast |
| Render CPU (free at the margin) | Generated music (the library is licensed and free) |
| A second Short from the best stories | A/B variants of every Short (Phase 3 first) |

## 9. Learning (Phase 3)

Shorts ride the learning loop's Phase 3 (LEARNING_LOOP.md §6), once the episode is public:

- **Pull** per Short at 2, 7 and 28 days: views, `engagedViews`, average view duration and percentage (over 100%
  means loops), likes, shares, comments, subscribers gained (https://developers.google.com/youtube/analytics/metrics),
  and the retention curve (`elapsedVideoTimeRatio`): for a 45 s Short each of its 100 points is 0.45 s, so **the
  share still watching at 1, 2 and 3 s measures the hook** directly. "Viewed vs. swiped away" is not in the API (no
  such dimension: https://developers.google.com/youtube/analytics/dimensions); the 3 s retention stands in for it.
- **Traffic to the long form.** There is no traffic source for the Related video link in the API (the
  `insightTrafficSourceType` values include `SHORTS`, swiping in the Shorts feed, but nothing for a Short's link). The
  estimate: the episode's daily views by source on days a Short went public against the days around them, labelled
  an estimate; where Studio shows more, the owner may type it in, as LEARNING_LOOP §6.2 does for impressions.
- **What it learns**: which moments hold (story type, beat function: absurd figure, reveal, human reaction,
  consequence), which hooks (a lifted sentence or a written one; a figure, a name or an image first), which lengths
  (30–40, 40–50, 50–58 s), the narrator's presence, the gap after the long form and the hour, and which Shorts send
  viewers to the episode.
- **What it feeds**: the picker's weights, the writer's examples (the best hooks, with their numbers), the length
  target, the cadence, and the Judge's `short.1` calibration (its hook score against the 3 s hold). Always as a
  proposal the owner accepts (LEARNING_LOOP §4.4, §7).
- **Samples.** Six Shorts an episode give numbers faster than episodes do, but they are not independent (same
  story, same week). Tentative from 10 Shorts, emerging from 20, consistent from 40 and 6 episodes; only the "drop
  one video" stability rule counts, by episode.
- **Data.** A `short_id` on the analytics rows (`video_analytics`, LEARNING_LOOP §10) and the Short's own record
  (§10, SH-1) for its moment, hook type, length and day.

## 10. The build plan

Five packages for three agents. Everything is behind `EPISODES_ENABLED` and a new `SHORTS_ENABLED` (default false).
Single films, the 16:9 goldens and every existing snapshot are unchanged.

**Contract agreed up front (so SH-1, SH-2 and SH-3 start together).** `RenderSpec` gains an optional `layout: {
kind: 'SHORT', safe: {x0,y0,x1,y1}, captions: {x0,y0,x1,y1}, narrator: {face: {x0,y0,x1,y1}} }` (frame px at
1080×1920), `captions.hookCue` (the first cue's words and their emphasis), and on a stage set an optional `band:
{x, y, scale}` and `extend: {colour, kerb}`; absent, every frame renders exactly as today.

| Package | Agent, wave | What | Files | Tests | Owner-facing |
|---|---|---|---|---|---|
| **SH-1** Model and picker | A, 1 | The Short's contract (script: sentences with source block keys and allowed edits, hook, pointer, title, lead, hashtags; status; `SHORTS_LAYOUT`); an additive migration: `shorts` (episode, story project, opportunity, rank, status, script, narration, render, first frame, judgement, package, publication, day, linked by/at, spend, drop reason) and `publications.short_id`; `production.shortsCapUsd` on the profile (Say What? 6); the picker (§1) | `packages/core/src/contracts/short.ts`, `render-spec.ts` (the agreed fields only), `packages/database/prisma/schema.prisma` + migration, `modules/channel/src/channels/say-what.ts`, `modules/episode-media/src/shorts/pick.ts` | `short.test.ts` (contract), `pick.test.ts` (mix tables, hard rules, length fit, no shared sentence, variety), `say-what.test.ts` (the bible's new line) | None |
| **SH-2** Portrait renderer | B, 1 | `layout` honoured: the `shorts` captions in the band with the hook cue, no two-sided inset; the narrator's portrait corner (`narratorZone` with a layout); the stage set as a band with the floor carried down and its kerb, inside the camera; no fade-in at frame 0 for a Short | `packages/render/src/compositions/{caption-layer,captions,narrator-overlay,stage,episode}.tsx`, `packages/core/src/contracts/narrator.ts` | Stills of a 1080×1920 spec (int, like `narrator.int.test.ts`), geometry tests (faces and captions inside the safe box), every 16:9 golden byte-equal, `frame-look` digest unchanged | A still on the Sample page ("How a Short looks") |
| **SH-3** Re-time and re-frame | C, 1 | Word alignment and the time map; window, scale, floor, compress, split, drop; maps, documents, charts and timelines in portrait; the sound plan and the music cue moved through the map; `buildShortSpec(source render spec, source words, Short take, sentences)` | `modules/animation/src/shorts/{retime,reframe,sound,spec}.ts` | `retime.test.ts` (verbatim, inserted name, dropped clause), `reframe.test.ts` (action inside the window, compression bound, split, unre-frameable), `spec.test.ts` (a fixture story spec → a valid portrait spec; the staging checks pass) | None |
| **SH-4** Writer, checks, Judge, job | A, 2 | The writer (prompt, schema, word budget); the lift and claims checks; the `short.1` rubric and its pre-checks; the `SHORT_MAKE` job (write → check → voice → spec → render as a SHORT variant of the story's render → look judge → Judge → package), the send-back and replacement rules, the cap; the portrait plate when the floor fails; the Director starting it when a story's render passes | `modules/judge/src/shorts/{writer,checks,job}.ts`, `rubrics.ts`, `modules/judge/src/episodes/director.ts`, `modules/animation/src/stage/job.ts` (the variant), `modules/animation/src/cast/service.ts` (the plate) | Writer with a scripted AI fake, `checks.test.ts` (each allowed edit, a forged figure, a dropped hedge, FICTION), rubric tests, an int test on MOCK providers: an episode fixture makes six 1080×1920 MP4s of 20–58 s within the cap | The Shorts' progress line on the episode page |
| **SH-5** Gate 2, publishing, checklist | B and C, 2 | The Shorts strip on Gate 2 (drop toggles; the approval record carries the set); the Shorts-only card; Make Shorts on a published episode; the day planner; Shorts' publications after the long form is confirmed public, with `publishAt`, thumbnail and the explicit paid-placement flag (long form too); the description composer; the Link checklist on the Inbox and the Out step with its "Needs you" reminder | `modules/judge/src/{publisher,packaging}.ts`, `modules/judge/src/shorts/schedule.ts`, `apps/api/src/routes/episodes.ts` (`GET …/shorts`, `POST …/shorts/:id/drop`, `POST …/shorts/make`, `POST …/shorts/:id/linked`), `apps/web/src/components/episode/{WatchApprove,OutCard}.tsx`, `apps/web/src/pages/InboxPage.tsx` | `schedule.test.ts` (never before public, 24 h, one a day, story alternation, a new episode's Shorts), publisher int test (nothing uploaded while the long form is private; the guard), route int tests, Playwright at 390 and 412 px (strip, card, checklist; no overflow, targets ≥ 44 px) | The strip, the drop toggles, the checklist, Make Shorts |

Order: wave 1 is SH-1, SH-2 and SH-3 at once (about a day each); wave 2 is SH-4 (agent A) and SH-5 (agents B and C:
web, and publisher with the planner) against SH-1's model, SH-5 starting on fixtures before SH-4 lands. A sixth
package, SH-6 (Shorts in the analytics of §9), follows LEARN's Phase 3.

**What the owner must do or approve.**

1. Approve this design: the selection rule, 35–50 s (58 s ceiling), lifted sentences re-voiced, no new pictures by
   default, one Short a day from 24 h after the episode, US$6 a Short set (≈ A$8.70) inside the episode cap.
2. Turn on the channel's advanced features (phone verification). The Related video link needs them, as uploads
   over 15 minutes already do.
3. Link each Short in YouTube Studio from the checklist: about a minute an episode, on a desktop.
4. Decide `SFX_REUSE_ACROSS_VIDEOS` (KI-322): it decides whether a Short's sounds cost about 15 cents or nothing.
5. Say when the pilot is public, if ever, so its Shorts can be made (§7.3).
6. Optional, recommended no for now: the `youtube.force-ssl` scope for an automatic comment and for holding a Short
   whose link is not set (§6.3).
7. The Shorts' hour, if not the channel's publishing hour.

## Sources checked (2026-12-05)

- YouTube Data API: videos (https://developers.google.com/youtube/v3/docs/videos), videos.update
  (https://developers.google.com/youtube/v3/docs/videos/update), commentThreads.insert
  (https://developers.google.com/youtube/v3/docs/commentThreads/insert), comments
  (https://developers.google.com/youtube/v3/docs/comments), thumbnails.set
  (https://developers.google.com/youtube/v3/docs/thumbnails/set), quota costs
  (https://developers.google.com/youtube/v3/determine_quota_cost), revision history, newest entry 16 November 2026
  (https://developers.google.com/youtube/v3/revision_history).
- YouTube Analytics API: metrics (https://developers.google.com/youtube/analytics/metrics), dimensions
  (https://developers.google.com/youtube/analytics/dimensions).
- YouTube Help: Related video in Shorts (https://support.google.com/youtube/answer/14075157), three-minute Shorts
  (https://support.google.com/youtube/answer/15424877), sharing links (https://support.google.com/youtube/answer/13748639).
- Safe zones: YouTube's Universal Video Ad Safe Zones
  (https://services.google.com/fh/files/misc/universalsafezones-youtube.pdf).
- Length studies (third-party, correlational): https://www.overseeros.com/blog/best-youtube-shorts-length,
  https://piktochart.com/blog/how-long-youtube-shorts.md, https://www.adobe.com/express/learn/blog/youtube-shorts-length-study.
