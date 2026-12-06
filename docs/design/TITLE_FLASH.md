# The title flash: design

Date: 2026-12-05. Status: built (TITLE-1, SW-033). The episode's format turns
it on; until then every episode opens with the teaser, as before.

The owner's ask: a short, punchy opening (3 to 5 seconds) in place of the
long teaser. The episode's title is read aloud and its words animate onto the
screen as they are spoken; characters themed to the episode come in, then run
off; then straight into the introduction. The format idea only: everything on
screen is Say What?'s own (its fonts, its palette, its cut-out cartoon people
from the episode's own stories), and nothing of the white-screen design, the
logo or the tagline changes.

## When it plays

A COLD_OPEN part of the channel's format with `style: 'TITLE_FLASH'`
(`OPENING_STYLES`, `packages/core/src/contracts/channel-profile.ts`). The frame
render reads the style from the episode's own settings
(`episodes.settings.format.parts`, `openingStyleOf`,
`modules/episode-media/src/frame-render-flash.ts`); absent, or `TEASER`, the
cold open is the teaser, byte for byte what it was (same inputs, same hash,
same version, not rendered again). The words on screen are the cold open's
spoken words, so the script must make the COLD_OPEN line the title and nothing
else (INTRO-1's part).

## What it shows

One `title-flash` scene (`packages/render/src/compositions/title-flash.tsx`,
its motion in `title-flash-motion.ts`), built by `buildTitleFlashSpec`
(`modules/episode-media/src/title-flash.ts`, pure).

- **The title.** Upper case in the brand's title family (Bebas Neue), white
  with a heavy dark outline and hard shadow, the last line (of two or more)
  in the theme's accent. Stacked in the fewest lines (up to five) whose longest has at most
  nine letters, each line as large as fits the width, so a phone reads it.
  "Money That Stopped Working" is three lines: MONEY THAT / STOPPED / WORKING.
- **Timed to the voice.** Each word lands on the time the voice speaks it
  (the narration's word times, plus the 400 ms lead). The first and last words
  slam (grow down onto their place from their capitals' top, or from the left
  edge when another word of the line is already there, and never larger than
  the frame holds, so a slam neither leaves the frame nor covers the line above
  it; INTEG-2); a later top-line word slides in from the right,
  drops from above or pops; a lower line's words slide in or pop. No word
  crosses one already in place, and nothing drops through a line above it.
- **The stage.** Turning rays in the brand yellow or red, or a spotlight on a
  dark stage, a dark floor strip. Every colour is the brand's (#FFD700,
  #FFFFFF, #0B0B0E, #E53935) or a tint of one; the mascot-only colours are not
  used.
- **The people.** One or two of the episode's own story people, either side
  of the title, feet on the floor, facing the middle. They come in at the
  start, stand in the theme's pose while the title is read, and run off by the
  side they came in from (never across the title) as the sting plays.
- **The props.** One or two props of the stories, dropped onto the floor
  between the people and the title.
- **The narrator mascot is not drawn.** The introduction that follows at once
  is his, full frame; in a 3 to 5 second flash his corner would take the width
  the title needs on a phone.
- **No captions** (the title is the words on screen), no music (the
  introduction's music starts on the cut).

## Timing

`TITLE_FLASH_TIMING`: a 400 ms lead, the read, then a 1.3 s tail (the full
title held, the run-off 0.9 s before the end, the second runner 120 ms after
the first). The flash is at least 3 s and at most 5 s; a title read in more
than 3.6 s keeps a 1 s tail and may pass 5 s (the script's limit on the
COLD_OPEN's seconds keeps it in). A 100 ms fade in and dip out
(`TITLE_FLASH_BOUNDARY`), so it slams in and cuts to the introduction.

## The theme: a fixed rule, no model call

`chooseTitleFlashTheme`: every theme's keywords are counted in the title
(3 points each), the episode's theme (2 each) and the stories' titles
(1 each). The highest wins; a tie goes to the earlier of `case-file`, `money`,
`disaster`, `say-what`; nothing matched gives the brand's own `say-what`. The
same inputs always give the same theme. The choice, its score per theme and
the words matched go into the segment's report.

| Theme | Stage | Accent | Pose | Sting |
|---|---|---|---|---|
| case-file | spotlight on #0B0B0E | yellow | think, point | a tense muted-trumpet stab |
| money | yellow rays | red | cheer, shocked | a cartoon till ding with coins |
| disaster | red rays | yellow | shocked | a cartoon orchestra hit |
| say-what | yellow rays | red | cheer | a short bright brass sting |

## The people and props: a fixed rule

`chooseFlashCast`, from the stories' casts as their renders used them
(`storyCastOf`: each story render's cast plan, the library's approved poses):
the stories in running order; from each, the first person who can run (an
approved walk pose) and stand (an approved pose of the theme's list, else
neutral); never a real person (a REAL_LABELLED figure must show its name,
which would sit over the title); one per story until two, or two from a
single story. Props: those whose key, name or description names one of the
theme's prop words first, then by story order; at most two. Who and what was
chosen, and why, is in the report. With nobody castable the flash plays with
the title and props alone.

## The sound

A small set every flash reuses (`TITLE_FLASH_SOUNDS`): one whoosh (0.6 s),
one impact (0.6 s) and the theme's sting (1.5 s). Placement
(`titleFlashSounds`): for a title of up to six words, one per word (a slam
lands with an impact 30 ms before it, every other entrance is carried in by a
whoosh starting 130 ms before it lands); a longer title, one per line; the sting as the people
run off. Each ends before the next starts. They come from the sound effects
library (`ensureSounds`, the story render's own): found again by key when
already made, else made once. By default a flash's sounds are kept for the
episode's frame project; with `SFX_REUSE_ACROSS_VIDEOS` every later flash
finds them again.

Levels: the channel profile's `sfx` figures when it has them, else the
flash's own (`TITLE_FLASH_EFFECT_RULE`: spot effects 12 dB under the voice,
2 dB tolerance), checked by the mix like a story's effects: never louder than
the voice. The final mix is loudness-normalised as every segment is.

A sound that cannot be made (no provider, over the cap) is left out and noted;
it never fails the segment.

## Cost

- **Per episode:** the narration is the episode's own (the title replaces the
  teaser's longer read, so it costs less voice than the teaser). The sounds:
  2.7 s at the list price of US$0.002 a second, about **US$0.0054** the first
  time, US$0 when found again. Capped at US$0.05 (`TITLE_FLASH_SOUND_CAP_USD`)
  inside the frame render's own cap. No images, no model calls; the picture is
  drawn locally.
- **Per preview:** the title read by the channel's voice (about 30
  characters, about US$0.0024 at US$0.08 per 1,000 characters) plus the three
  sounds (US$0.0054 the first time), about **US$0.008**. Its own cap is
  US$0.50 (`TITLE_PREVIEW_CAP_USD`), and a preview whose estimate is over it,
  or cannot be priced, is not started.

## The preview on the Sample page

"Title intro preview" (`apps/web/src/components/TitlePreview.tsx`, at the end
of the Sample page): type a title (at most 80 characters) or tap one of the
channel's topic ideas; the page shows the expected cost and who of the
channel's library would be cast before the tap; one tap makes it. Phone first:
it fits 390 px, every target is at least 44 px.

`GET /api/channels/:ref/title-preview?title=` gives the cap, the estimate, the
topic ideas, the cast count, why a tap would be refused and the latest
preview; `POST` with `{ title, maxCostUsd? }` starts one
(`apps/api/src/title-preview.ts`). It runs as an `EPISODE_FRAME_RENDER` job on
the channel's archived sample project (`runTitlePreview`,
`modules/episode-media/src/frame-render-preview.ts`), so it needs that stage
on (EPISODES_ENABLED). Refused while another preview, a sample, a story render
or an episode is running (one at a time, never slowing real work). With no
episode, the theme comes from the title alone and the cast from the channel's
approved library people (not its presenter).

## Versions and what does not change

`FRAME_RENDER_VERSION` is `episode-frame.5` (`episode-frame.6` since SW-042,
the same picture) for a segment that has its own
look (the title flash, the channel's narrator in the cold open, the lively
mouth); a segment with none of them keeps `episode-frame.3` or `.2` and is
not rendered again. The digest in `frame-look.test.ts` covers the three new
sources. Single films, the H&E goldens and the autopilot film snapshot are
unchanged. No migration: the style lives in the format's JSON.
