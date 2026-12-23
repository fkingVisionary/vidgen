# Language editions: one finished video in more than one language

Date: 2026-12-23. Status: LANG-0, a design note only. Nothing in it is built, bought or changed on production. The
owner asked (2026-12-23), after a card about translating one finished video: "the multi language for one video is
genius I don't know if we would do a separate Spanish channel or we just have different voice tracks on the upload idk
what's more beneficial over time". This note records what the code has, what is missing, the two routes and the order
to build in. Figures marked *estimate* are not measured. It follows the review recorded in SW-147 (the translation
card: 14 ideas, each read twice against the code).

## 1. Why this is cheap for us, in principle

The expensive parts of a story are language-neutral: the drawings, the staging and the storyboard. On Say What? the
story pictures carry no words at all (the owner's choice), and the captions and the title flash are made from the
narration's words. A second language needs a translated script, a new narration with its word timings, the same scenes
re-timed to the new voice, and a new mix. Against US$25 to 35 for a new story, an edition of a finished story should
cost about US$1.50 to 2.50 (*estimate*: translation one small call, narration about US$0.7 to 1.0 at list, a mix and a
render with no new drawing and no new staging). That figure needs the staging to be kept between renders (KI-896);
without it every edition pays about US$4 of staging again and re-rolls every scene.

## 2. What exists and what does not

- Exists, as a data model only: a project has a master language and language versions; shots are language-neutral;
  narration, voice choice, takes, pronunciations and word timings are stored per language version; storage keys split
  shared from per-language assets; shots are anchored to block keys and a word index, and code computes the
  milliseconds; a storyboard can be re-timed onto a re-recorded narration with no model call.
- Does not exist: a translation step; a way to add a language; any writing prompt that is told an output language
  (`modules/script/src/prompts.ts`); a voice or storyboard path that accepts a language other than the master (a
  non-master voice run is refused, `modules/storyboard/src/inputs.ts`); a language on the tables production really
  uses for output (`AnimationRender`, `EpisodeSegment`, `EpisodeCut`, `VideoPackage`, `Publication`); a package or an
  upload per language.
- A "Spanish channel" made today would be written in English: a channel's language reaches only the upload fields and
  the voice family. It would also redraw the whole cast, because the library is read by channel.

## 3. The two routes

### A. Extra voice tracks on the one upload

- What it is: YouTube's multi-language audio. One video carries extra dubbed audio tracks, with translated titles and
  descriptions; the viewer hears the track for their language.
- For it: one channel pools its subscribers and watch hours (the partner programme's thresholds are per channel);
  nothing new to grow; YouTube says channels using it get over a quarter of their watch time from other languages
  (YouTube's own figure, as read on 2026-12-23); the largest creator to try both moved from separate channels to
  tracks.
- Against it, for us: every track shares one picture. Our captions are burned into the picture in English (KI-56), and
  so are the title flash and the story kicker, so a Spanish voice would play over English words. An extra track must
  be about the video's length, so the dub is squeezed or padded to the English timing: against the rule this pipeline
  is built on, that the voice leads and the picture follows.
- Not verified: whether code can upload an extra audio track through the API (the publisher has no such call; the help
  pages describe YouTube Studio), and whether the feature is switched on for a small new channel. Both must be checked
  on the real channel before anything is designed on it.

### B. An edition of its own, on a sister channel

- What it is: the same story re-timed to the new voice, with captions, title words and the package in that language,
  published to a channel for that language that shares the first channel's drawings.
- For it: a proper video in that language, nothing English left in the picture, timing that follows the voice; some
  operators who sell localisation report better results per market from separate channels (their claim, not measured
  by us).
- Against it: a new channel starts from zero subscribers and must earn its own thresholds; a second render per story
  (hours of server time on one worker) and a full story's worth of the voice plan per edition.

### Recommendation

Finish the English pilot first. Then go in steps, each one measured before the next: (0) nearly free: translated
titles and descriptions and a subtitle track on the English upload (KI-523: the upload carries no caption track today;
one more permission from the channel); (1) route A for one language on a few videos if the feature is available to the
channel and the owner accepts English captions in the picture, or agrees to publish without burned captions (a change
of look: the owner's decision); (2) route B once a language earns it, about a quarter of the watch time. One language
and about five videos before a second language.

## 4. What must be built, in order

- Keep a story's staging between renders (KI-896). It pays at once on English re-renders and is the precondition for a
  cheap edition.
- An anchor that survives translation. Today's anchors are word indexes of the English narration; a translated block
  has other words in another order. No new stored anchor is needed: the sentence and the share of the way through it
  can be derived at re-time from the master word timings already kept. One pure function.
- A translator pass: one call per story per language, block for block with the same keys and about the same length,
  spoken language, facts untouched. Coded guards across languages: every figure, date and name of the block's cited
  claims present (the narration spells numbers as words, so comparing digits is not enough), every quotation kept, and
  every hedge kept. The last matters most here: Say What? marks a legend only in spoken words, and that check is an
  English phrase list today.
- A second-language voice for the channel, a pronunciation list and a pace estimate for that language. The voice plan
  is the real limit, not the ledger price.
- Re-time, mix and render the edition: the same scenes on the new clock; a longer narration changes walks and holds,
  so every coded staging rule runs again (free).
- The episode around the stories: the cold open, the intro, the bridges, the sign-off, the title flash and the
  subscribe ask are a separate frame with its own narration and segments, and `Episode`, `EpisodeSegment` and
  `EpisodeCut` have no language. An edition is an edition of the episode.
- The package per language (title, description, chapters, thumbnail words) and an upload that carries it.
- Gates for an edition: inherit the look judge, the director's review and the story gates where the pictures did not
  change; run the coded checks and the voice gate again. A reader that compares the two scripts line by line is a new
  paid judge: off until measured.

## 5. What would break quietly

- Rules written as English word lists: the house-voice and stock-phrase checks, the number and hedge detectors, the
  pronunciation detector, the narrator character's word-driven reactions. In another language they pass everything or
  misfire, and nothing fails loudly.
- About ten places read a script as "the first narration of each scene" (the script pages, the editor, the voice
  plan). A second narration row, the schema's intended home for a translation, would make them read whichever language
  comes first.
- On other channels the picture carries drawn honesty tags ("A later tale", "Reconstruction"): English words in the
  picture that Say What? does not have.
- Fixed strings: the story kicker, the subscribe ask, layout rules tuned to English word lengths. Japanese and Korean
  are in the supported list but captions are word-based and the brand fonts are not confirmed to cover them.

## 6. Decisions for the owner, when the time comes

- Tracks on the one upload or a sister channel for the first language (section 3).
- Whether a video with extra voice tracks may be published without burned captions (a change of look).
- The first language, and the voice for it.
- The voice plan: each edition uses a full story's worth of credits.

## Sources

- The translation card's 14 findings and the second reader's corrections (2026-12-23; SW-147), with the code they
  cite.
- YouTube Help on multi-language audio and the partner programme's thresholds; press reports of the feature's roll-out
  in September 2025; operators' published comparisons of tracks and separate channels. Read on 2026-12-23 for the
  owner's question; the links are in that answer. Availability and the API must be confirmed on the real channel.
