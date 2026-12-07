# Say What? — channel bible (v1)

The human-readable source of the `say-what` channel's configuration. Its
decisions are stated as code in `modules/channel/src/channels/say-what.ts`
(the profile, the guide and the brand files), which the Stage 3 seed writes
to the database as the channel's first guide version; `say-what.test.ts`
beside it fails when the code and this document disagree. When they disagree,
fix one of them, never leave both.

Sources: the owner's build mandate (December 2026, §5–§13) and the brand pack
(`SAY_WHAT_BRAND_ASSETS_FOR_CLAUDE.zip`: the final white-screen brand board is
the primary visual reference). Items marked **PENDING** need the owner;
items marked **ASSUMPTION** are my calls, open to change.

## 1. Identity

| | |
|---|---|
| Name | Say What? |
| Tagline | That Actually Happened. |
| Promise | Extraordinary stories and unexpected truths. |
| Category | Broad, curiosity-driven documentary entertainment (not a history channel) |
| Subjects | History, science, business and economics, mysteries, strange human stories, geography, discoveries, disasters, extraordinary true events |
| Eras | Modern and historic alike: an episode may be all modern, all historic or a mix, as its theme decides (SW-036) |
| Personality | Conversational, intelligent, curious, entertaining, clear, dramatically structured, occasionally cheeky, evidence-led |
| Never | Generic AI fact-reading, listicle hype ("15 CRAZY STORIES"), mockery of victims, invented drama |

**Audience (ASSUMPTION):** English-speaking general audience, roughly 18–44,
who watch long-form documentary entertainment on TV, desktop and phone; curious
non-specialists who want to come away having learned something genuinely
surprising. They give a long video their evening if the first minute earns it.

## 2. Formats

### Flagship: the five-story anthology

| Part | Length | Job |
|---|---|---|
| Cold open | 3–5 s | A title flash (SW-033): the episode's title, read aloud as its words animate onto the screen, and nothing else |
| Introduction | 15–25 s | About 20 s (SW-033): the presenter's hello and the tagline, what the video is about and why its stories belong together; never a story's names, places, dates, figures, events or outcomes |
| Stories ×5 (6 allowed) | 4–7 min each | Five independently researched and approved stories |
| Transitions | 5–15 s each | A natural bridge from one story's payoff to the next story's hook |
| Conclusion | 45–90 s | What ties the episode together, a last surprise, the sign-off |

- Episode runtime **25–36 minutes**. Never pad: a story that cannot sustain
  four honest minutes is rejected, not stretched.
- Every story has a beginning (hook and setup), development, escalation and a
  payoff — the "say what?" moment and its resolution.
- **Ordering:** open with a strong, broadly appealing story; vary subject,
  era, geography and tone; never put two similar stories side by side; keep a
  top story for the end.
- Five strong stories do not automatically make a strong episode: the episode
  is evaluated on its own (§4).

### Future: compilations

Thematic compilations and marathons built from approved stories, with their
own selection, introduction, transitions, chapters, title, thumbnail and QA —
never old videos concatenated. The data model keeps each story reusable; the
format itself is not built yet.

## 3. Commissioning profile

The research engine acts as a commissioning editor, not a content mill.

| Criterion | Weight |
|---|---|
| Curiosity and clickability | 20% |
| Narrative depth | 20% |
| Evidence quality | 20% |
| Visual potential | 15% |
| Originality | 15% |
| Runtime viability | 10% |

Each criterion is scored 0–10. **8.5–10** strong candidate · **7.5–8.4**
further review · **below 7.5** reject or archive. These are adjustable
settings, not fixed rules.

**Hard failures override any score** — reject when the central claims cannot
be supported, the evidence is insufficient, the runtime would need padding,
the title would need exaggeration, the idea duplicates existing work without a
meaningful new angle, or rights/policy issues cannot be resolved.

Every rejection is recorded with the story, its version, the stage, the
reason, the evidence, whether more research could resolve it, and whether the
idea is retired. A rejected idea does not come back without new evidence.

**Story eras (SW-036):** any: modern and historic stories alike. The channel is
not a history channel and never reaches for the past by habit. "Modern" is the
last 50 years, very recent stories included. The owner's topic ideas come as a
spread, each labelled with its era ("1902", "2010s", "301 AD and 2008"): no
more than 60% of a set from either side of that line. A recent story is held to
the same evidence as an old one: named, dated and sourced (court records,
official reports, published data, reporting by a named outlet on a stated
date); never rumour, social media posts or unattributed reports; never a laugh
at a living private person. The setting is the channel's ("Story eras: any /
history only / modern only", with an optional span of years), on the channel
page.

## 4. Episode evaluation

Independent of the story scores: cohesion, variety, ordering, cold-open
potential, transitions, ending, runtime and audience appeal.

## 5. Narrative profile

- Conversational documentary storytelling, spoken to one viewer; dramatic
  structure inside every story; occasional cheek (an aside, never a sneer).
- Evidence language is part of the voice: what the records show, what
  historians argue, what nobody knows. Verified facts, interpretations,
  disputed claims and unknowns are distinguished in the script.
- **No invented dialogue, motives or inner thoughts.** Quotations come from
  the sources, attributed.
- The presenter speaks the cold open, introduction, transitions and conclusion
  in the first person; the stories are narrated by the same voice.

## 6. Voice

- Provider: ElevenLabs. Voice: **Jarnathan – Confident and Versatile**
  (`c6SfcYrb2t09NHXiT80T`), the owner's choice (2026-12-03). It is the same
  ElevenLabs voice as History & Economics' house narrator, but Say What?
  reaches it only through its own versioned voice profile family (SW-011),
  so the two channels' delivery settings can differ.
- Delivery: warm, curious, confident and conversational; a lift on reveals;
  measured and respectful on tragedies.
- No voice auditions during ordinary production.

### Sound effects

Subtle sound effects in every story's mix (SW-030, 2026-12-05): "a
background addition that you wouldn't notice until it's not there".

- An ambience bed for each place (a market's murmur, a quiet counting-house
  with a clock, rain on a window, a busy harbour) and a few spot effects on
  the actions on screen (a door, footsteps, a typewriter, coins on a table,
  paper, a bell, a gavel): at most **4 a minute**, never two at once.
- Levels, measured against the narration: the ambience **30 dB** below the
  voice under speech and **18 dB** below it between speech; a spot effect
  **20 dB** below the voice; never above the music. A measure more than
  **2 dB** short of its target fails the render's `sfx-levels` check.
- Beds fade in and out over **300–800 ms** and duck under the voice; the
  narrator's first **2.5 s** of each section are clear of effects.
- The choreographer plans them from what is on screen; each render
  generates its own sounds (reused across videos only once the owner
  confirms the provider's terms allow it: `SFX_REUSE_ACROSS_VIDEOS`,
  docs/design/SOUND_EFFECTS.md). A story whose sounds cannot be made renders
  without them. The episode's own presenter
  segments have none yet.
- The numbers are the profile's `sfx`. The seed gives them once, as a new
  guide version, to a channel seeded before them: production's gets them as
  guide v5 on its next deploy; a project pinned to an earlier version renders
  without them until it is moved.
- Each render holds back **US$1** of its cost cap (or a tenth of it, if
  less) for its sound effects from the start, so the cast and the staging
  cannot spend it first (KI-617).

### Music

Lud and Schlatt's Musical Emporium in full, under the whole story (SW-045,
2026-12-07): "the lud and schlatt music is all copyright free ... the video
didn't really have adequate sound effects or music either".

- The whole library: the Emporium's originals (tagged playful and novelty)
  with its classical pieces. No tone is banned; a scene's tone picks among
  the tracks that carry it.
- Under the whole story (wall to wall), **one track held through each
  section** of it, changing only where the section does; where a track runs
  out before its section ends, the next one takes over at a cut. Story 1's
  second render changed track 33 times in eight minutes.
- Levels, as heard (measured against the narration, with no duck under his
  words): the music never closer than **18 dB** below the voice while he
  talks and **8 dB** below it in his pauses. A section's bed is heard about
  22 dB under him while he talks and 14 dB in his pauses; the spot effects
  (20 dB) stand just over it and the ambience (26 dB) sits under it.
- Credit: each track's attribution goes in the video's description. Before
  anything is published, the credit also names the track's licence (CC BY,
  with its link) and says the track was edited for the video (KI-621).
- The numbers are the guide's `musicTone`. The seed gives them once, as a
  new guide version, to a channel seeded before them, and moves the work in
  progress to it: production's gets them as guide v15 on its next deploy.

## 7. Visual style profile — `say-what/cartoon`

A **jovial cut-out cartoon: simple 2D cartoon figures with giant round heads,
acting each story out on a flat-coloured stage.** The owner decided the look
on 2026-12-04 (DECISIONS SW-021), from a reference film in this hand: it
matches the mascot and the narrator. The first look (a realistic
"graphic-novel" look with dramatic light and cel shading) failed its live
look test and is dropped. Over the cartoon, the presenter narrates every
story from his corner of the frame (below).

- Simple 2D cartoon; giant round heads; stick-thin arms and legs; dot eyes;
  flat colours; no shading; wobbly black outline. Flat even light: time of
  day is a colour wash over the stage, never painted.
- Characters and settings change with every story: the people, costumes,
  places and objects of the time and place where it happened, always in this
  one hand (the channel's style anchors: a figure and a set drawn in it). A
  1902 story wears 1902; a 2012 story wears 2012 (SW-036): no period costume
  unless the story is set in that period.
- Lively, never a stiff line-up and never an empty set: each person does one
  clear thing with an expression; thought bubbles holding a drawn thing, a
  scale for a comparison, a painted map of the area that the people point
  at (no names on it, SW-048), title cards. No words float on
  the picture (no pops, no banners, no insert cards): the captions carry the
  narration (SW-031, below).
- Not photoreal, not an oil painting, not a 3D render, not photorealistic AI
  backgrounds, never a cartoon mascot pasted on a photo.
- Direction (not compositions to copy): abandoned towns, lost ships, missing
  expeditions, ancient machinery, mysterious trains, underground laboratories.
- The mascot is drawn only from its canonical vector master — never
  re-generated from a text prompt. It is the presenter and the narrator on
  screen: it has its own segments (the introduction, the transitions and the
  conclusion, full frame), and it narrates every story from the bottom-left
  corner of the frame (SW-024, with the defaults of SW-027). There it is
  0.42 of the frame's height by default, drawn 1.4 times that and partly off
  the frame for Say What? (SW-031, below), faces into the picture and is never
  mirrored, talks with the story's narration and reacts to it. It is on
  screen for about 75% of each story (a render under 60% fails its check),
  steps aside only where a shot needs the whole frame (a map, a document,
  the climax), and is never away longer than 15 s by choice. The story
  scenes have their own cast: it is never cast or painted into a story
  scene, and the stage keeps its corner clear.

### Scenes

Every story scene has its people in it, and nothing floats (SW-031,
2026-12-05). The owner on the first sample: "why is there just mostly empty
images without characters or anything going on and also the floating words.
Also the little mascot needs some body movement".

- Every story shot shows at least one person of the story doing what the
  narration says, for most of the shot: never an empty set. An absence, a
  legend or a record is told through people: townsfolk staring at the shoes
  left at the shrine, a pamphlet seller telling the tale to a crowd, a clerk
  at a ledger. On a shot that shows an absence (the storyboard's ABSENCE
  device) the people are onlookers: they look, point, whisper, wait or
  gather at what is missing, and what went missing is never acted out
  (SW-032). A person a shot needs and the cast lacks is drawn the way the
  cast library draws every character, under the render's cost ceiling.
- There are no words on the picture: no pops ("?", "!!", a date, "THE
  LEGEND SAYS…"), no banners, no words in a thought or speech bubble. The
  captions carry the narration. The place and date of a story's first shot
  are said by the narration (the stage has no lower third; the presenter's
  own segments keep theirs).
- No honesty tag in the corner (SW-039, 2026-12-05): a later tale, a
  legend, a reconstruction or an invented figure is said to be one by the
  narration, in the sentence that tells it ("later tales said…", "legend
  has it…", "nobody can prove it"), and the storyboard checks those words;
  nothing is drawn. A drawn document keeps its small "Illustration" tag, so
  a drawn page never passes for a real record.
- The members of a group (three listeners, the dancers) wear the group's
  clothes, the same garments, and differ in face, build, age and hair; each
  is a man or a woman as the story's words or clothes say, with a face to
  match (no moustache on a woman, no bodice on a man in a jerkin).
- A prop rests on the floor, the ground or a table top, or is held by a
  character: never on a wall, a window sill or a shelf, never in mid-air.
- The narrator is alive in his corner: he breathes, sways and leans a degree or so (a bob of about 4 px at 1080p),
  his antennae wobble, he nods and leans in on stressed words, settles (a
  small dip and nod) at the end of each sentence, and blinks every 2.4 to
  4.8 s (not the excited face, whose eyes are outlined arcs). Between
  sentences, while no reaction is showing, his face follows the line's
  mood: curious investigating, tense skeptical, somber or reflective
  thinking, excited excited, neutral his rest face (a neutral question
  skeptical, a neutral exclamation excited unless the story is somber).
  Only the master's own art moves; his design, colours and corner never
  change, and he never moves over the captions.
- He never fades from one face or pose to another (SW-034). A change of
  face is a blink cut: his eyes close over two frames, the new face takes
  the old one's place on a frame where they are shut, and they open in it
  over three (about 0.17 s). A change of pose is a hard swap inside a
  squash: as his eyes close he dips toward his soles by up to 4% of his
  height (widening by half that), the pose swaps at the lowest frame with
  his eyes shut, and he overshoots 1.2% taller and settles as they open
  (eight frames, about 0.27 s). A beat that changes both is one pose
  change. A frame shows one face and one pose, never two at once. The
  mouth keeps talking through both, drawn on whichever face is showing,
  and a closure on the swap stays closed. A change counts as his blink: no
  natural blink falls within a second of one. The excited face's outlined
  arcs flatten to a line for a change. Every drawing of him changes this
  way, on every guide version: his corner in the stories and the cold
  open, and the presenter's own full-frame segments.
- He is big and a bit off the screen (`narrator.scale` 1.4, `narrator.bleed`
  0.1 left and 0.18 below, SW-031): 1.4 times the 0.42 of SW-027, his head
  about 248 px tall at 1080p, his shins and shoes below the frame and the
  side of his casing past its left edge, so he leans in from the corner. His
  face, eyes, mouth and antennae are whole on screen at every frame; he
  fades in and out in place where he used to slide (with his modes,
  SW-042, he rises and drops instead). His corner, which the
  scenes and the captions keep clear, holds everything his art reaches (a
  held-out hand, a question mark on a nod, the halo): x 0 to 0.242, y 0.450
  to 1 of a 16:9 frame. Story figures stand at x ≥ 0.33 and the captions
  start right of 0.242 (at most 0.516 of the width wide). An episode's cold
  open draws him the same: the same size, in the same corner, partly off
  the frame and alive, over the cold open's clips (SW-032). The presenter's
  own full-frame segments (the introduction, the transitions, the
  conclusion) keep their full-frame figure.
- His lips follow the words (`narrator.mouth: 'lively'`, SW-031): with the
  approved four states (rest, closed, half, open) and no new drawings, the
  mouth opens on most syllables (open about a third of the talking frames),
  closes between syllables, at every join between words and on every m, b
  and p the voice's character times show, changes 6 to 7 times a second and
  holds each state at least three frames. It is timed on the narration as
  heard: a narration joined from MP3 takes plays about 25 ms after its
  alignment's clock, and the mouth moves by that, with no lead. A story's
  render reads the voice's character times from its narration's takes, as
  the sample does, and the cold open's narrator and the presenter's own
  segments talk the same way on their part of the narration (SW-032).
- He steps out of his corner as the story asks (SW-042, 2026-12-06, the
  owner's pick of NARR-2's option B): a presenter beat at 0.83 of the
  frame's height on the set-up, a turn, a question's answer and the
  story's last line (3 to 5 a story, the shot staged right of him); a pop-up from the frame's foot on a
  surprise or a "?" line (at most 4 a story, 30 s apart); a peek from the
  left edge on a hedged line (at most 2); and his own small actions in
  place (a look, a point at what the line names, a lean-in, a hop, a shrug,
  a bob; at most 12, 4 s apart). He comes and goes by a rise, a pop-up, a
  slide or a spring, never a fade, and the scene behind him stays still: no
  zoom of the whole frame. Every size keeps his art out of the captions'
  band, off the honesty label and off the story's faces.
- The captions show the script's words as written, with their punctuation
  and capitals, and a caption breaks at every sentence end and every scene
  cut: no word is carried into the next sentence or the next shot.
- Code checks each scene before anything is rendered (`people`, `no-pops`,
  `props-grounded`): a shot that breaks a rule goes back to the
  choreographer once with the reason, and a render that still breaks one
  fails its checks. The look judge marks an empty scene and floating words
  down. The Judge reads a failed rule before anything else (SW-032): on
  the story's first render it sends it back to be rendered again once,
  with the shot and the reason; if the rule is still broken on the render
  after that, it stops and asks the owner, naming the shot and the rule in
  plain words, to accept the render as it is or re-plan the shot. It never
  renders a third time on its own. A story whose sounds could not be made
  is not a failed check: it renders without them, as designed.
- More people cost more pictures: the 30-second sample's estimate goes from
  about $4.44 to $5.47 (17 to 23 new pictures and their checks), all of it
  the extra people; the rules themselves add a fraction of a cent of
  prompt. A shot that breaks a rule before the render costs one more
  choreographer call, under the render's ceiling.
- These are the profile's `visual.staging` and `visual.narrator` (`motion`,
  `mouth`, `scale`, `bleed`).
  The seed gives them once, as a new guide version, to a channel seeded
  before them: production's gets them as guide v6 on its next deploy; a
  project pinned to an earlier version renders as it did until it is moved.

### The mascot (locked traits)

Retro television presenter: yellow casing, **white screen** (the black-screen
version is rejected), black facial features, red mouth and accents, two short
antennae with round tips, side speaker vents, strong black outlines, yellow
hoodie with a red question mark, dark backpack, white gloves, light chunky
shoes. A recurring presenter and personality — not the subject of every story.
Initial expressions: neutral, thinking, shocked, excited, skeptical,
investigating.

### Brand tokens

| Token | Value |
|---|---|
| Primary yellow | `#FFD700` |
| White | `#FFFFFF` |
| Near-black | `#0B0B0E` |
| Accent red | `#E53935` |
| Yellow shade (the mascot's cel shade only) | `#F2AE00` |
| White shade (the mascot's cel shade only) | `#D4DEE8` |
| Titles, thumbnails | Bebas Neue (SIL OFL 1.1) |
| Headlines | Montserrat ExtraBold (SIL OFL 1.1) |
| Support text | Montserrat Regular / Medium (SIL OFL 1.1) |

## 8. Thumbnails and titles

- The story decides the composition; the brand provides continuity. Strong
  focal subject, clear hierarchy, dramatic story-specific composition, bold
  type, yellow/black/white/red accents, an expressive mascot pose when it helps.
- Built to win the click, honestly: a curiosity gap built on a verified,
  surprising fact. **The video must pay off every word of the title and every
  element of the thumbnail** — the Judge checks both against the approved
  claims.
- Never generic packaging ("15 CRAZY STORIES"); never a title that needs
  exaggeration (that is a commissioning hard failure).
- **An episode's title is the one it opens on** (SW-033): the theme the owner
  approves at Gate 1, read aloud by the title flash and published as it is.
  The Packager's own title ideas are recorded, not offered, and Gate 2 never
  publishes another title. The thumbnails' words add to the title and never
  repeat it. The episode's first chapter is "Intro" at 0:00 (the flash and
  the introduction).
- **Two thumbnail styles** (SW-035, docs/design/THUMBNAILS.md), both over one
  painted scene per episode (a comic-ink painting of the episode's most
  striking moment, no lettering, at most $0.30):
  - **banner-scene**, the default, as the owner's own drafts: the presenter big
    on the left third, a yellow torn-paper banner with two to four heavy black
    words, the key word alone on its line and biggest over a red brush stroke,
    the other words white on black strips.
  - **big-reaction**: the presenter's head huge (55–70% of the frame), his
    strongest reaction, a topic costume on his head when one fits (detective's
    fedora, explorer's pith helmet, miner's helmet, laurel wreath, top hat,
    captain's cap, hard hat, lab goggles), one or two words in the same banner
    across the top, the episode's painted place behind him and nothing else (no
    side figures: they take away from the thumbnail).
  - Then `subject-dominant`. Each layout has its own words, checked like a
    title. The costumes await the owner's approval and are drawn meanwhile.
  - Never another channel's character, caption treatment (white outlined
    capitals across the top), artwork or distinctive expression.

## 9. Quality standards

Independent QA at every stage (research, script, voice, visuals, final video)
plus the episode evaluation; a technically successful render can still be
rejected, with the reason recorded.

## 10. Publishing

- Nothing is published without the owner's approval (Gate 2).
- **PENDING:** the channel's YouTube connection (an OAuth client in the
  owner's Google Cloud project).
- Packages: titles, description, chapters, captions, thumbnail variants,
  metadata and a scheduling proposal.

## 11. Owner inputs

Pending:

1. The separate branding / visual identity document (not in the uploads).
2. The YouTube OAuth client, for publishing; the channel must also be
   verified for uploads longer than 15 minutes.

Resolved:

- The ElevenLabs voice: Jarnathan (§6), 2026-12-03.
- Sound effects: subtle ambience and spot effects in every story (§6,
  SW-030), 2026-12-05.
- The episode budget: a three-story pilot first, about A$65 expected with a
  cap of about A$95 (US$45 / US$66), then five-story episodes (SW-012),
  2026-12-03.
- The vector mascot master, its derived set and the logo system
  (`brand/say-what/`), approved with all their listed approximations
  (SW-013), 2026-12-03.
