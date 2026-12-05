# Sound effects in a story's mix: design

Date: 2026-12-05. Status: the lead's defaults (SFX-1), built; "a little
more flair" (SOUND-2, 2026-12-06), built (below, "Flair"). Decision:
[DECISIONS SW-030](../DECISIONS.md).

The owner's words: "I think sound effects are extremely important, just very
small things like ambient noise, typewriter noises, doors, footsteps etc. It
should not be overwhelming at all, it should just simply be a background
addition that you wouldn't notice until it's not there."

## Design

**Two kinds.** An *ambience bed* per scene, the sound of the place (a 1630s
Dutch market's murmur, a quiet counting-house with a clock, rain on a
window, a busy harbour), and *spot effects* tied to an action on screen (a
door, footsteps, a typewriter, coins on a table, paper, a bell, a gavel), at
most a few a minute.

**Who plans them: the choreographer, in the answer it already gives.** It
already directs each scene: it reads each shot's words (with their ids), its
place, its mood and its people, and puts every action on a word. The sound
of a scene is one more field of that answer (`sound`: the ambience in a
short phrase, and up to two effects, each on the word where its action
happens, with a rough length: short, medium or long). Behind the channel
gate: only a guide whose profile has `sfx` asks for it, so every other
channel's prompts, schema, checkpoints and goldens are byte for byte what
they were. Why not a separate planning call: it would send the same brief
again (about 4,000 to 6,000 input tokens per section) to time the same
actions on the same words, so it costs about twice as much and can disagree
with the staging. The extension costs a sound paragraph in the system prompt
(about 1,500 characters, some 400 input tokens per call) and about 150
output tokens per shot. For a 5-minute story (about 40 staged shots in 8
calls) that is about 6,000 output tokens and 3,000 input tokens: about $0.13
at the choreographer's output price of $20 per million tokens. A scene the
choreographer did not stage (simply staged, or its call not made) takes the
ambience of a scene in the same set, if one has it, and no spot effects.

**Where the sounds come from: generated, then cached (option a).** Each
effect is made by the voice provider's sound-effects endpoint, with the
account and key the narration already uses (`ELEVENLABS_API_KEY`), keyed by
the effect's kind, length class and normalised description, and kept with
the licence it was made under and the render that made it. Where it is kept
is one switch, `SFX_REUSE_ACROSS_VIDEOS` (an environment setting of the
render), because whether keeping sounds for other videos is within the
provider's terms is the owner's to confirm (below; KI-322):

- Off (the default, until the owner confirms): a sound is the render's own,
  a media asset of its project (kind AMBIENCE or SFX, `metadata.sfxRender`
  the render's id), found again only by that render: the same bed under two
  scenes or the same knock twice is generated once, and a retried mix finds
  its own; the next video, of the same story or another, generates its
  sounds again.
- On: the shared library, a media asset of kind AMBIENCE or SFX that
  belongs to no project and no channel. "Typewriter, close, 1920s" is made
  once and every later video reuses it. The sounds kept while it was off stay
  with their renders; the library starts empty.

A channel's sample (SAMPLE-1) is a render of the same job: it gets the
channel's sound effects, under the same switch.

The provider's own documentation, checked on 2026-12-05:

- The endpoint: `POST /v1/sound-generation` with the text, a duration of 0.5
  to 30 s, and `loop` for a seamless loop
  (https://elevenlabs.io/docs/api-reference/text-to-sound-effects/convert).
- Price: on the API price list, sound effects are "$0.12 per minute"
  (https://elevenlabs.io/pricing/api). On a credit plan a generation costs
  "40 credits per second when duration is specified"
  (https://elevenlabs.io/docs/overview/capabilities/sound-effects); at the
  plans' list prices (https://elevenlabs.io/pricing: Creator 121k credits for
  $22, Pro 600k for $99) that is about $0.40 to $0.44 a minute. The engine
  prices a generation at the API list price, as it prices the narration.
- Commercial use: "All paid plans include a commercial license, provided
  you're not using Beta Services"
  (https://elevenlabs.io/docs/help-center/legal/can-i-publish-the-content-i-generate-on-the-platform).
  The sound-effects terms (https://elevenlabs.io/sound-effects-terms, Exhibit
  4 §2, updated 9 October 2026) allow the output in "films, trailers,
  advertising, video, games, applications, and other productions", for
  commercial purposes where the plan permits, only "combined with other
  material"; the output may not be sold, made available as isolated audio
  files or samples, or included in a sound, sample, effects or music library
  or other collection of sounds. The cache is our private storage, used only
  inside our own videos and never served, shared or sold on its own: we read
  that clause as being about offering the sounds to others, and the owner
  should confirm that reading (KNOWN_ISSUES KI-322): until then
  `SFX_REUSE_ACROSS_VIDEOS` is off and no sound is kept for another video.
  `/api/media` serves no AMBIENCE or SFX asset: a sound leaves the server
  only inside a video. The request sends no model, so the
  provider's default (not a beta) model makes it.

Why not a curated library of CC0 files (option b): there is none in the
repository, and making one means downloading files from outside sources and
listening to each one; period sounds ("a 1630s Dutch market") are rare under
CC0. Generation describes exactly the sound a scene needs, and its licence
is one terms page, not one per file. Every cached effect records its
licence, as a music track does (`metadata.licence`, `licenceUrl`, the text
it was made from).

**Cost.** Ambience is generated as a 20 s seamless loop; a spot effect as
1.5 s (short), 3 s (medium) or 5 s (long). A 5-minute story with nothing
cached (about 5 places, about 10 spot effects) generates about 125 s: about
$0.25 at the list price (about 5,000 credits on a credit plan), plus about
$0.13 of planning. The most a 5-minute story can ask for (10 beds, 20 long
spots, nothing cached) is 300 s: $0.60 at the list price. At four five-story
episodes a month (20 stories), that is about $5 of generation and $2.60 of
planning a month at the list price (about 100,000 credits on a credit
plan). With `SFX_REUSE_ACROSS_VIDEOS` off (the default) every render pays
for its sounds, a render again of the same story included; on, the
generation falls each month as the library fills. The estimate before a
render assumes nothing is reused either way.

**The mix: never louder than it should be.** The channel's profile holds
the numbers (`profile.sfx`, below; off unless a channel sets it). The
mixer sets each effect's level by measurement, as it does the music's:

| | Target (Say What?) | Measured how |
|---|---|---|
| Ambience under speech | 30 dB below the voice | short-term (3 s windows) against the voice in the same window; a window where the voice is more than 20 dB under its level (a pause the words' timings call speech) against the voice's level |
| Ambience between speech | 18 dB below the voice | short-term, against the voice's level over all its speech |
| Spot effect | 20 dB below the voice | momentary (400 ms windows), against the voice's level |
| All effects together | 20 dB below under speech, 18 dB between | short-term |
| All effects together, where music plays | never above the music bus | short-term, inside each cue's body (between its fades) |

- A target is "about": the `sfx-levels` check fails a mix where any measure
  is more than `toleranceDb` (2 dB) short of it; the mixer aims at the
  target and corrects by measurement (at most three rounds) until it holds.
- Ducked under speech: an ambience bed drops 12 dB while the narrator
  speaks (its speech level and its level between narration, with 400 ms
  ramps, as a music cue's), and the effects bus is side-chained to the voice
  with the music bus's own settings, so the duck only lowers both by the same
  amount: an effect under the music before the duck stays under it after.
- Fades: a bed fades in and out over 300 to 800 ms (a quarter of its length,
  within those bounds). A spot effect keeps its attack (a 20 ms fade in, so
  a knock still knocks) and fades out over 300 ms or a third of its length.
- No effect over the narrator's first words of a section: from a section's
  first word, for `sectionClearMs` (2.5 s), nothing plays. A bed starts
  after that window and never crosses into the next section; a spot effect
  inside it is dropped.
- At most `spot.maxPerMinute` (4) spot effects in any minute, none on top of
  another; extras are dropped, the later first.
- The loudness of the whole mix stays on today's target: the effects are
  inside the graph the mixer brings to -14 LUFS through its limiter.

**Checks.** `sfx-levels` (counted in `checksPassed`, like `music-levels`)
fails a mix that breaks the rule above, or one with an effect over a
section's first words. `sfx` (information, like `music`, not counted) says
what was placed, what was reused or generated, and what could not be made.
A story whose effects cannot be made (the provider down, refused, no
credit, the render's ceiling reached, a file that will not decode) renders
without them and says so in `sfx`; it never fails the render.

The bus correction lowers every effect when all of them together are short
of the voice (KI-326), and the check fails only an effect too loud, never
one far quieter than its figure (KI-327).

**Money.** Every generation is a provider call of the render's job, priced
before it is made and checked against the render's ceiling like every other
paid call; what it cost is in the render's spend (`costs.spentUsd`) and in
the report's `sfx.costUsd`. The estimate shown before a render adds an
upper bound for the effects (two beds and `maxPerMinute` long spots a
minute, nothing cached) and the planning tokens (KI-325). The ledger prices
a generation at the API list price, $0.002 a second (KI-323).

**Scope.** Story renders (ANIMATION_RENDER) only. A channel without
`profile.sfx` renders byte for byte as before: the same prompts, schema,
checkpoints, spec, mix graph, checks and report (History & Economics'
goldens and the film snapshot are unchanged). The episode's connective
presenter segments (cold open, introduction, transitions, conclusion) have
none: they would need their own plan (no choreographer stages them: a short
fixed ambience per segment kind, chosen by code, would do), effects passed
to the episode frame render's mix, and the same `sfx-levels` check there
(KI-324). A Say What? story inside an episode is a story render, so it has
its effects; the bed fades out with the story.

## Flair (SOUND-2)

The owner on 2026-12-06, after the guide v6 sample ("really really strong
... super happy with it"): "Obviously maybe a little more flair sound effects
and music and it's finished."

**What changes, Say What? only.** The seed gives the channel new `sfx`
numbers once, as a new guide version on top of its newest (production: v7,
on v6), when its newest version still has SW-030's first numbers
(`SAY_WHAT_SFX_V1`); a channel the seed makes from now on has them from its
version 1. Earlier versions are never edited, so a project pinned to v5 or
v6 keeps the subtle mix. History & Economics has no `sfx`: nothing changes
for it (its prompts, plan, mix and goldens are byte for byte what they were).

| | SW-030 (v5, v6) | Flair (v7) |
|---|---|---|
| Spot effect | 20 dB under the voice | 15 dB under the voice, only in the narrator's pauses |
| Ambience under speech | 30 dB under the voice | 25 dB |
| Ambience between speech | 18 dB under the voice | 16 dB |
| Spot effects a minute | at most 4 | at most 6 (the actions at most 4), never two within 2 s |
| Kinds | the choreographer's actions | the actions, plus a whoosh on a change of place, a small impact on a punch-in, a pop where a prop appears |

**Where the flair comes from: code, from the scenes as staged.** No new
prompt, no new answer field (the choreographer's prompt is the same as v6's:
its actions keep four a minute). `sfx/flair.ts` reads the render spec:

- a *whoosh* on a cut to another place (a scene whose set differs from the
  one before), leading into the cut by 200 ms and ending at it;
- an *impact* (a small soft cartoon thump) on a reveal: a camera key that
  snaps in by at least 0.15 of zoom over the one before;
- a *pop* where a prop shows up at least 300 ms into its shot.

Each is one fixed sound (a 1.5 s generation keyed like any other), so a
render makes at most three, reused for every whoosh, impact and pop; with
`SFX_REUSE_ACROSS_VIDEOS` on they are made once ever. The estimate's upper
bound counts the actions at four long spots a minute plus the three flair
sounds once ($0.609 for five minutes at the list price, $0.60 before). The
KI-323 billing question is unchanged: generation stays cached and reused.

**Never masking a word.** The gate is the level itself: a profile whose
spot figure is louder than `SPOT_OVER_SPEECH_DB` (20 dB, SW-030's spot
figure) has flair, and then every spot effect, the choreographer's actions
too, is moved into a pause of the narrator's: the pause its moment is in,
else the next one within 1.2 s (the beat after its word), else the end of
one that ended within 400 ms before it (a whoosh tries that first). It plays
for at most its length and ends where the next word starts; a pause needs
room for 250 ms. A spot with no pause near is left out ("no pause near its
moment: it would play over the narrator's words"), never laid over the
words. The narrator's first words of a section stay clear as before: a
whoosh into a section ends at its cut. A profile at 20 dB or quieter (v5,
v6) plans exactly as SFX-1 did.

**The check.** `sfx-levels` gains, with flair, the rule for a spot effect
over a spoken word: where a spot overlaps a word by more than 30 ms, its
measured peak ratio less what its fades take off there must be at least 20
dB under the voice (`SPOT_OVER_SPEECH_DB`, within the tolerance). That is an
upper bound of its loudness over the word, before the mixer's duck under the
voice lowers it further. The report's `sfx.flair` holds the kinds placed,
the spot effects and beds a minute, and any spot over a word; the `sfx`
check's detail says the density and the kinds.

**Density.** At most 6 spot effects in any minute (`spot.maxPerMinute`),
the choreographer's actions at most 4 of them (`ACTION_SPOTS_PER_MINUTE`),
never two starting within 2 s (`FLAIR_SPACING_MS`), none on top of another.
When more want a place, the actions keep theirs first, then whooshes,
impacts and pops, the earlier first. About one every ten seconds at the
most: a beat on the edits, never a busy track.

**Measured (MOCK, before and after, the same story).** A 66 s story of three
sections in espeak-ng speech (14 sentences, their phrases matched to the
speech's own pauses), 8 scenes in 5 places with a punch-in and a prop in
each, scripted actions on every other scene; the real planner and mixer;
the MOCK provider's synthetic beds and actions and synthetic stand-ins for
the whoosh, impact and pop. No music (the library is empty on production).

| | Before (v6 numbers) | After (v7 flair) |
|---|---|---|
| Spot effects | 3 (3 actions): 2.7 a minute | 7 (3 actions, 3 whooshes, 1 impact): 6.3 a minute over 66 s, never more than 6 in a minute |
| Beds | 6: 5.4 a minute | 6: 5.4 a minute |
| Spots over a spoken word | 3 (294 to 500 ms each, 20.7 dB under) | none |
| Spot level | 20.7 dB under the voice | 15.7 dB under the voice |
| Beds under speech / between | 30.7 / 19.6 dB | 25.7 / 17.5 dB |
| All effects under speech / between | 26.8 / 18.3 dB | 21.1 / 15.3 dB |
| `sfx-levels` | passes | passes |
| Mix loudness, true peak | -14.18 LUFS, -1.06 dBTP | -14.19 LUFS, -1.03 dBTP |

Left out in the after mix, as the rules say: the 9 pops and 1 impact that
fell mid-phrase or on a section's first words (no pause near), 2 whooshes
on top of an action in the same pause, and 4 impacts and 1 pop over the
density. Under a stand-in score (a third mix: a music bed 24 dB under the
voice under speech and 16 dB in the gaps, as the mixer's rule sets it) the
effects bus is held at least 1 dB under the music in every 3 s window, so
the mixer lowered the beds to 32 dB under the voice and the spots under the
music to 22 dB: with a score the flair sits back under it, as SW-030 asks.

## Music onto the server (SOUND-2)

The library is empty on production, so every render so far is narration
only. The Emporium's file links answer an automated download with 403 (a
bot check) and a browser's with the file, so the server's import may be
refused. The way that works is a download in the owner's browser and an
upload, from a phone as well as a desktop.

- **A refused download says so.** `library.ts` turns a 401, 403, 429 or 451
  into `DownloadRefusedError` ("The site refused the server's download (HTTP
  403) of …"), not a broken link. The import route counts them (`refused`,
  each failure's `refused` flag) and stops after three in a row (`stopped`),
  so the site is not asked 28 times. The channel page then says: the
  Emporium's website refused the server's download; it lets a person's
  browser have its files, but not a server; download them in your own
  browser and upload them here, with a button to the upload.
- **The upload.** "The Emporium" or "Other music". The Emporium's pick list
  (`GET /api/music/emporium/tracks`) fills in the title, artist, licence,
  credit line, link and tags exactly as the import would (`emporiumImport`,
  the same `emporium:<key>` source key, so a track is stored once however it
  came); each line shows its length and size, whether it is already in the
  library and whether the channel's tones allow it, and links its WAV for
  the browser to download. A file chosen first, still under the name the
  site gave it, picks its track. Other music (the YouTube Audio Library or
  elsewhere) takes the licence fields by hand. The file picker takes WAV or
  MP3 (FLAC and Ogg too); the upload shows how much has gone.
- **Sizes.** The Emporium's WAVs are 24-bit 48 kHz stereo (288 000 bytes a
  second; one HEAD request, The Blue Danube, 0:42, 12 158 718 bytes): 12 to
  186 MB, the Toccata the largest, all under the 250 MB limit, which stays.
  Over 50 MB the page says to send it over Wi-Fi and that an MP3 of the
  same track, about a tenth of the size, works too; the server has always
  taken MP3.
- **The music's level and ducking** (unchanged, not clearly wrong): the
  guide's tone profile puts the score 20 dB under the voice under speech
  and 8 dB under it in gaps of 1.5 s or more (3 s windows), and the music
  and effects buses are side-chained to the voice (threshold 0.03, ratio 8,
  20 ms attack, 400 ms release). The effects bus stays at least 1 dB under
  the music. In the stand-in score mix above the bed measured 24 dB under
  the voice under speech and 16 dB between.
- **Eligible for Say What? today** (its tones unchanged): the 14 classical
  recordings (Sugar Plum Fairy, Bach's Prelude in C, The Swan, Moonlight
  Sonata, Clair de Lune, Toccata and Fugue, Also Sprach Zarathustra, Bach's
  Cello Suite No. 1, The Flower Duet, Ride of the Valkyries, Romeo and
  Juliet, Vivaldi's Winter, The Blue Danube, Russian Dance). The 14 album
  and game tracks are tagged novelty, which the channel bans.

## The profile setting

`profile.sfx` (packages/core `ChannelSfx`), optional: absent is off. It is
stored in the guide version's profile, not beside `musicTone`, because a
sibling of `musicTone` would need a new column of `channel_style_guides`.

| Field | Say What? | Range |
|---|---|---|
| `ambience.underSpeechDbBelowVoice` | 30 (25 with flair, v7) | 12 to 60 |
| `ambience.betweenSpeechDbBelowVoice` | 18 (16 with flair, v7) | 6 to 60, not above the under-speech figure |
| `spot.dbBelowVoice` | 20 (15 with flair, v7: under 20 turns the flair on) | 10 to 60 |
| `spot.maxPerMinute` | 4 (6 with flair, v7) | 0 to 12 (0: beds only) |
| `fadeMs.min`, `fadeMs.max` | 300, 800 | 50 to 3,000 |
| `toleranceDb` | 2 | 0 to 6 |
| `sectionClearMs` | 2,500 | 0 to 10,000 |

Production's Say What? channel gets it once, as a new guide version on top
of its newest (the seed's `withSfx`, the narrator's pattern): guide v5 on
the next deploy (production is at v4, the narrator's), noted
`sfx SW-030: …` and named in the deploy log. It is done once, under the
channel's lock: a channel that has had `sfx` in any version is left as a
person has it since (their own numbers, or none), as is a channel a person
made. Projects pinned to an earlier version keep rendering without effects
until someone moves them to the new one.

## Where it lives

- `modules/animation/src/sfx/`: the plan from the choreographer's answers
  (`plan.ts`), the flair's moments, pauses and over-speech rule
  (`flair.ts`), generation and where sounds are kept (`library.ts`, the
  switch's `SoundScope`), the choreographer's
  sound paragraph and schema (`prompt.ts`), the checks (`checks.ts`).
- `packages/render/src/effects.ts`: the effect level rule and its
  measurement; `mix.ts` takes `effects` beside the music cues.
- `packages/providers`: the voice provider's optional `soundEffect` (and its
  MOCK).
- `modules/animation/src/stage/job.ts`: step 10 plans, sources and mixes the
  effects inside the mix step (checkpointed), then the two checks; the
  report's `sfx` section (stored with the report, not yet in the core
  contract: KI-321).
- `modules/animation/src/channel/say-what-seed.ts`: `withSfx`, the guide
  version for a channel seeded before the switch-on.
- `apps/api/src/env.ts`: `SFX_REUSE_ACROSS_VIDEOS` (default false), passed to
  the render's config (`sfxReuseAcrossVideos`).

## Measured

A 25.8 s MOCK render of Say What? (`modules/animation/src/sfx/sfx.int.test.ts`
with `SFX_EVIDENCE_DIR`): one bed (5.5 to 25.8 s, after the section's clear
span) measured 30.5 dB under the voice, one knock 20.5 dB (its twin in the
first shot dropped, over the section's first words), all together 20.3 dB;
`sfx-levels` passed; the whole mix -14.05 LUFS integrated (ffmpeg's ebur128:
-13.8), true peak -4.4 dBTP; the two generations $0.043 of the render's
$0.134. The MOCK narration is a short beep per chunk and silence, so these
are relative measures; a real narration's are measured the same way.

## Known issues

KNOWN_ISSUES KI-320 to KI-329.
