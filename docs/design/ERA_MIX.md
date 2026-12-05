# Say What?'s era mix (ERA-1, SW-036)

The owner (2026-12-06): "we aren't only exclusively doing historic videos yanno
like some of our stories can be modern I fear that's a way the system has
leaned to heavily for say what it's only taking old stories when it can be a
mixture of modern and old yanno or all one or the other".

The bible already agrees (SAY_WHAT.md §1: "Broad, curiosity-driven documentary
entertainment (not a history channel)"; subjects from history to science,
business, mysteries and disasters). The lean is in the implementation. Most of
it came with the fold of History & Economics into Say What? (SW-015, SW-026):
its Tulip Mania research lens, its examples and fixtures, its five pitched
ideas (all historic), its approved style anchors and its period-costume rule.

This document has two parts: the audit (what pushes Say What? toward the
past), then the fix.

## 1. The audit

Strength: **strong** (it decides or filters what is offered, or is in every
prompt of a stage), **moderate** (an example or default the model copies),
**mild** (wording a model may lean on), **none** (looked at: neutral).
Lines are at `5c99183`.

### Discovery and research

| Where | What it does | Strength |
|---|---|---|
| `modules/research/src/domains.ts:22-31`, `:59` (`preferredDomains`) | The domains search prefers ("prefer" mode) are History & Economics' Tulip Mania set: Dutch archives (delpher.nl, kb.nl, noord-hollandsarchief.nl, stadsarchief.amsterdam.nl, rijksmuseum.nl, franshalsmuseum.nl), museums, historytoday.com, publicdomainreview.org. The `general` lens (Say What?'s) drops only the economics press, so it also loses the financial press a modern business story needs (ft.com, wsj.com, bloomberg.com, economist.com). No court, regulator, agency or wire-service domain is preferred. The pitch's probe counts hits on these domains and ranks ties by them (`pitch.ts:521`, `rankStories`) | moderate: research and the pitch's tie-break favour stories that archives hold |
| `modules/research/src/prompts.ts:56-59` (`LENS_WORDS.general`) | The general lens: "Popular retellings of extraordinary true stories", searches by "technical terms of the field or the period", the attribution example "an early newspaper report" | mild |
| `modules/research/src/prompts.ts:178` | The dossier's `narrativeHistory` ("how the story was told and retold over time") and the "later story about the events" framing | mild: written for old, retold stories; a recent one has little retelling |
| `modules/research/src/prompts.ts` (all) | Nothing says what a primary source is for a recent story (a court filing, a regulator's report, a company filing, dated contemporary reporting) | moderate: a modern story's evidence is under-described, so it reads as thin |
| `modules/channel/src/channels/say-what.ts:399-405` (`researchFocusAreas`) | "What actually happened, separated from later retellings", "Where each famous detail comes from" | mild |
| `modules/channel/src/channels/say-what.ts:406` (`researchLens: 'general'`), `:408` (`narrative.framing`) | "illustrated true-story documentary" | none |
| `modules/research/src/testing.ts`, `modules/story/src/testing.ts` | The research and story fixtures are Tulip Mania (synthetic, tests only) | none in production |

### The topic ideas generator and its dropdown (TOPICS-1)

| Where | What it does | Strength |
|---|---|---|
| `modules/judge/src/episodes/topic-ideas.ts:153-161` (`TOPIC_FORMATS`) | The shapes every channel's topics are drawn from: "the worst, strangest, deadliest or most expensive of something **in history**", "**jobs and inventions of the past**", "the surprising origins of famous things", "myths most people still believe". Two of seven name the past; none names the recent | **strong**: 15 topics a set, every set |
| `modules/judge/src/episodes/topic-ideas.ts:141`, `:216` | "stories from different places and times" | mild: reads as "a spread of centuries" |
| `modules/judge/src/episodes/topic-ideas.ts:206-207` (the used topics) | The channel's used topics are sent as "never again"; the only one so far is the pilot's "Fixes that backfired" (three historic stories) | mild |
| `modules/channel/src/channels/say-what.ts:361` (`subjects`) | "history" is the first subject the prompt lists | mild |
| `apps/web/src/components/episode/TopicIdeas.tsx:45-62` | The dropdown shows topic words only: nothing tells the owner what era the topics would draw on, so a lean is invisible | moderate (hides the lean) |
| `modules/judge/src/episodes/topic-ideas.ts` (the check) | Nothing checks a set's spread; a set of 15 historic topics is stored as it comes | **strong** (no guard) |

### The episode pitch

| Where | What it does | Strength |
|---|---|---|
| `modules/judge/src/episodes/pitch.ts:237` | "One idea that ties together stories **from different eras**, places and kinds of event" | moderate: an all-modern theme reads as wrong |
| `modules/judge/src/episodes/pitch.ts:241` | subjectKey example "Dyatlov Pass incident, 1959" | mild |
| `modules/judge/src/episodes/pitch.ts:244` | Variety: "at least three eras (a decade or a century: "1950s", "17th century", "present")" (and `checkVariety`, `:538`) | mild: three decades pass, but the examples point back |
| `modules/judge/src/episodes/pitch.ts:620-635` (`pitchHistory` via `guard.ts`) | The writer sees the channel's themes and made stories ("pitch more like those"): today the pilot's three historic stories, all from History & Economics' five ideas (SW-015, SW-017) | moderate: the only examples of "this channel's" stories are historic |
| `packages/core/src/contracts/studio.ts:40` (`IDEA_RISKS`) | `CONTESTED_HISTORY` is the only "contested" risk | mild |
| `packages/core/src/contracts/episode.ts:644-645` | `era` described as "Decade or century bucket ("1950s", "17th century", "present")" | mild |

### Commissioning

| Where | What it does | Strength |
|---|---|---|
| `modules/channel/src/channels/say-what.ts:379-398` (criteria, bands, hard failures) | Neutral wording | none |
| `modules/judge/src/prompts.ts:46-80` (`commissionSystemPrompt`, `commissionPrompt`) | Neutral; the rights screen already treats recent stories strictly (named private living persons, litigation, deaths under 10 years ago) | none (but nothing says how a recent story's evidence is judged: see the fix) |
| `modules/judge/src/ideas.ts:181-188` (the single-film Ideas agent) | "Enough documented **history** to tell it honestly ... solid **historians**", "not a topic ("the history of X")". Say What? makes anthologies, so with episodes on it gets no batch | mild; not reached by Say What? with episodes on |

### Script style and examples

| Where | What it does | Strength |
|---|---|---|
| `packages/core/src/contracts/script-style.ts:84` (`CURIOSITY_VOICE`) | The evidence-language examples: "the records show", "a letter from that winter says", "historians disagree about why" | mild |
| `packages/core/src/contracts/script-style.ts:163` (the Judge's SCRIPT criterion) | "the records show", "historians disagree", "nobody knows" | mild |
| `modules/script/src/episode-prompts.ts:51` | DISPUTED worded as "historians disagree" | mild |
| `modules/story/src/prompts.ts:112`, `:277` | Story examples from Tulip Mania: "the harbour master listed ships ... merchants bought their cargo anyway", "a crowded quay at dawn ... a clerk chalks prices on a board" | moderate (shared by every channel; frozen by `prompts-frozen.test.ts`) |
| `packages/core/src/contracts/script-style.ts:47`, `:59` (`ANIMATED_EXPLAINER`) | "a comedic cut-out cartoon history channel", "an everyman of the period": not Say What?'s style | none for Say What? |

The writing stages follow the dossier, which carries the story's own dates:
the examples colour the telling, they do not choose the era. Not changed by
ERA-1 (KI-430).

### The cut-out cartoon look, the cast and the sets

| Where | What it does | Strength |
|---|---|---|
| `modules/channel/src/channels/say-what.ts:416` (`visual.periodCostume: true`; default `packages/core/src/contracts/channel-profile.ts:359`) | Say What? inherits History & Economics' period-costume rule. It turns on, in every cast and stage prompt: "Every character gets a **PERIOD COSTUME**" (`modules/animation/src/stage/direction.ts:94-98`), "a generic **period** figure" (`direction.ts:128`, `stage/prompts.ts:153`, `:206`), "a single X, **a period object**" (`direction.ts:321`, `stage/plan.ts:517`), "**period-appropriate** costumes and objects" (`direction.ts:396`), "costumes and **period detail**" (`stage/look.ts:213`), and the cast QA's "a figure must wear a recognisable **period costume**" (`modules/animation/src/cast/qa.ts:142-144`), which can fail a figure in jeans | **strong**: every story's cast, its QA and the look judge |
| `modules/animation/src/stage/plan.ts:244-258`, `:280` | A real person's generic figure and a subject's fallback costume: "a period-generic figure in plain period clothes", "plain everyday clothes of the period, **a hat or cap**, sturdy shoes", "a figure of the period" | moderate (fallbacks, used when the art director gives no costume) |
| `modules/animation/src/stage/job.ts:1405` | A character with no costume is drawn in "plain period clothes" | moderate (fallback) |
| `modules/animation/src/stage/rules.ts:245` | A generic onlooker is "one single X of the period" | moderate (every onlooker the people rule adds) |
| `packages/core/src/contracts/channel.ts:141` (`CARTOON_STYLE_PACK.promptFragment`), used word for word by `say-what.ts:488` | "... wobbly black outline, **comedic history web animation**": in every cast, set and stage prompt | moderate. Part of the approved look's wording (SW-021); see the owner decisions |
| `modules/animation/src/channel/anchor-files.ts:6-12` (`CARTOON_ANCHOR_FILES`) | The approved style anchors are History & Economics' prototype drawings: a 17th-century **Dutch merchant** and a **tavern**. They go with every cast picture as the style reference (Say What?'s prompts say "style only: copy nothing of its clothes") | moderate. An approved asset: see the owner decisions |
| `modules/animation/src/stage/direction.ts:40` | The period-and-place example "Haarlem and Amsterdam, 1634–1637" | mild (the value comes from the story) |
| `modules/animation/src/stage/prompts.ts:35`, `direction.ts:125`, `:130`, `look.ts:227` | Tulip examples (florists, a bulb, a quay, a 1637 text) | none for Say What?: only where a guide is in every scene (`cutOutExamples`, History & Economics) |

### Sound

| Where | What it does | Strength |
|---|---|---|
| `modules/animation/src/sfx/prompt.ts:97` | Every ambience example is old: "a busy **1630s Dutch market**, murmuring crowd", "a quiet **counting-house**, a ticking clock", "rain on a window", "a busy harbour, gulls and creaking ropes" | moderate |
| `modules/animation/src/sfx/prompt.ts:88-90` | Spot-effect examples: "chalk written with, a coin paid, rats, **a quill**", "a quill scratching on **parchment**", "a hammer striking a **coin die**" (the pilot's stories) | moderate |
| `modules/animation/src/sfx/prompt.ts:39`, `:50` | The schema's field descriptions repeat the 1630s market | mild |

"For its period and place" (`prompt.ts:90`, `:97`) is right as it stands: the
era comes from the story.

### Music

| Where | What it does | Strength |
|---|---|---|
| `modules/channel/src/channels/say-what.ts:518-526` (`SAY_WHAT_TONES`, `bannedTones: ['novelty']`) | Of the Emporium's 28 tracks the profile allows the 14 classical recordings (Bach, Beethoven, Debussy, Tchaikovsky, Vivaldi, Wagner, Strauss); the cosy album and the game tracks are tagged playful and novelty, and novelty is banned (`modules/animation/src/music/emporium.test.ts:75`) | moderate: every score is 18th- to 19th-century concert music. An owner decision: not changed (part 3 of the fix) |

### The title flash, thumbnails, the sample, the seed

| Where | What it does | Strength |
|---|---|---|
| `modules/episode-media/src/title-flash.ts:69-108` (`TITLE_FLASH_THEMES`) | The flash's props are picked from the episode's own cast by words; the lists lean old (lantern, candle, purse, chest, ledger, sack, barrel, crate) and the money keywords include the pilot's (edict, mint, bounty). A modern episode gets fewer props on its flash | mild. Not changed: it would move the frame render's version under the pilot (KI-431) |
| `packages/core/src/contracts/channel-profile.ts:437` (`THUMBNAIL_COSTUMES`) | Eight topic costumes: detective fedora, explorer's pith helmet, miner's helmet, laurel wreath, top hat, captain's cap, hard hat, lab goggles. Four are period pieces, two modern | mild. COSTUME-2's (not touched here) |
| `modules/judge/src/thumbnails/scene.ts:45` | The painting's prompt takes the story's title and claims | none |
| `modules/animation/src/sample/contract.ts:29`, `:42`; `modules/animation/src/bench/fixtures.ts:133`, `:390` | The Sample page's one story for Say What? is the Dancing Plague (Strasbourg, 1518) | mild: what the owner sees of "the channel" is a 1518 story |
| `modules/channel/src/channels/say-what.ts:522-531` (`sayWhatGuide`) | The guide's fields: no rules, the curiosity script style, the tone profile above | none beyond the music |
| `packages/core/src/contracts/channel.ts:155-166` | History & Economics' seed rules ("always in a period costume") | none for Say What? (History & Economics' guide only) |
| SW-015, SW-017 | The pilot's three stories are three of History & Economics' five pitched ideas (1902, 301 AD, 1620s); the other two (1979, 1822) wait as candidates | the pilot's stories are approved and stay as they are |

### Summary

What pushed Say What? old, strongest first:

1. **The period-costume rule** it inherited (`visual.periodCostume`): every
   cast prompt asks for period costume, and the cast QA fails a figure without
   one.
2. **The topic ideas' shapes** ("in history", "of the past") and no check on
   a set's spread; the dropdown hides the era.
3. **The research and probe domains**: History & Economics' Dutch archives and
   museums, and no records a recent story lives in.
4. **The examples**: the pitch's "different eras", the sound examples (a 1630s
   Dutch market, a quill on parchment), the story prompts' quay and harbour
   master, all from Tulip Mania or the pilot.
5. **What the channel has made**: the pilot's three historic stories are the
   only examples of "this channel's" stories the pitch and topics are shown.
6. **The approved assets** that are period pieces: the style anchors (a Dutch
   merchant, a tavern), "comedic history web animation" in the look's
   wording, classical-only music, the 1518 sample. These are the owner's: see
   the owner decisions.

## 2. The fix

The owner, the same day, of the setting: "This is just specifically to say
what other channel may want to do history etc yanno so we have to future proof
the system". So the fix is a setting every channel has, and Say What? is one
use of it.

### The setting: a channel's story eras

`editorial.commissioning.era` (`EraPolicy`,
`packages/core/src/contracts/channel-profile.ts`), optional:

| Field | Meaning | Say What? |
|---|---|---|
| `mix` | `mixed` "Any: modern and historic", `historic` "History only", `modern` "Modern only" | `mixed` |
| `recentYears` | "Modern" is the last this many years (10-200, default 50): the line the bands, the ranges and the words are counted from | 50 |
| `years` | Optional `{ from, to }`, either open, BC as negative years (never 0): "before 1900" is `{ from: null, to: 1899 }` | none |
| `maxBandShare` | Any only: the most of a topic set one side of the line may hold (0.5-0.95, default 0.6) | 0.6 |
| `modernShare` | Any only, optional: the target share of the modern side (0.1-0.9); the limits become share ± the slack `maxBandShare - 0.5` | none (half) |

Without a `years`, history only means up to `recentYears` before this year and
modern only from then to today (`eraRange`, `packages/core/src/era.ts`). A
future history channel is history only (or any with `years.to: 1899`); a tech
or true-crime channel is modern only.

**A channel without the setting** (History & Economics, and any channel made
without choosing one) is exactly as before: every prompt word for word, every
prompt version, cache key and checkpoint version as it was, and the period
costume as its `visual.periodCostume` says. Tests hold this byte for byte:
the topic ideas prompt (`topic-ideas.test.ts`), the pitch prompt's frozen
snapshot (`pitch.test.ts`), the commissioning prompt (`judge.test.ts`), the
Ideas agent (`ideas.test.ts`), research's framing and keys
(`framing.test.ts`), the sound paragraph (`stage/era.test.ts`,
`__snapshots__/sound-section.no-era.txt`), History & Economics' goldens.

**Where it is chosen**, in plain words: "Story eras" when a channel is made
(the New channel form: "As the guide says", "Any: modern and historic",
"History only", "Modern only") and on the channel page (a Story eras section:
the choice, From and To in years such as "1900" or "500 BC", "Modern means the
last … years", the share of modern ideas for any, "Use these eras"). The page
sends `PUT /api/channels/:ref/guide/era`; `setChannelEra`
(`modules/animation/src/channel/service.ts`) writes a new guide version only
when the setting changes (note `story eras: …`), and sets
`visual.periodCostume` from the choice (history only: on; any or modern only:
off). Clearing the setting leaves the costume as it is. The form's words and
checks are `apps/web/src/era-plan.ts`.

### Say What?

`SAY_WHAT_ERA = { mix: 'mixed', recentYears: 50, maxBandShare: 0.6 }` and
`visual.periodCostume: false` in its profile
(`modules/channel/src/channels/say-what.ts`). A seeded channel gets them once
as a new guide version from the seed's last step, `withEraMix`, after
`withThumbnails` (`modules/animation/src/channel/say-what-seed.ts`, note
`era SW-036: …`). The step does nothing on a channel any of whose versions
has the note or a setting (so a setting the owner removed stays removed), and
nothing on a channel a person made.

### What reads the setting

| Stage | For any (mixed) | For history only, modern only |
|---|---|---|
| Topic ideas (`modules/judge/src/episodes/topic-ideas.ts`, `makeEraTopicIdeas`) | Each topic comes with its era label ("1902", "2010s", "301 AD and 2008"), at most 40 characters. The shapes are era-neutral (`ERA_TOPIC_FORMATS`: superlatives "from any time", "jobs and inventions that vanished, or arrived too early", "things that happened in our own lifetimes and still sound made up"), with modern and historic examples side by side, the evidence rule for a recent story, and the share asked. The spread check: see below | The shapes and examples of that side only, the range in words ("up to 1975", "from 1976 to today"); an idea outside the range is dropped; no spread check |
| The dropdown (`apps/web/src/components/episode/TopicIdeas.tsx`, `ideaOption`) | Each option reads "topic · era" | The same |
| Episode pitch (`modules/judge/src/episodes/pitch.ts`, `pitchSystemPrompt`) | "Modern, historic or both, as the theme decides … The channel is not a history channel: never reach for the past by habit", themes of each kind side by side, subjectKey examples from 1959, 1999 and 2012, three decades of the last 50 years count as three eras | The range, that side's themes and examples |
| Commissioning (`modules/judge/src/prompts.ts`, `commissionEraLine`) | "The channel tells modern and historic stories alike", then the evidence rule for a recent story (one living private person at whose expense a story is told is named in the rights screen) | The range ("a story from outside those years is not the channel's, so say so in the summary"), then the same |
| Single-film ideas (`modules/judge/src/ideas.ts`) | "Enough documented record … primary records, solid scholarship, reporting by a named outlet on a stated date" (not "documented history … solid historians"), the channel's times and the evidence rule | The same, with the range |
| Research (`modules/research/src/prompts.ts`, `domains.ts`, `stage.ts`) | The sources a recent story lives in (court filings, regulators' and agencies' reports, company filings, dated reporting by a named outlet) beside archives; the preferred domains drop History & Economics' Dutch archives and add the record of the present (courts, regulators, agencies, wires, journals) | History only: the domains as before, the evidence guide for its years |
| Cast and stage (`modules/animation/src/stage/plan.ts`, `rules.ts`, `direction.ts`, `job.ts`) | `periodCostume: false`: a figure of the story's own time and place, no "period" wording in the fallbacks ("plain everyday clothes of their time and place", "one single X") | History only keeps the period costume |
| Sound (`modules/animation/src/sfx/prompt.ts`, `soundSection`) | Examples modern and old side by side ("a phone vibrating on a desk", "an open-plan office in the 2010s", "a modern airport terminal" beside the 1630s market), "for the story's own time and place, modern or old" | Modern only: modern examples; history only: as before |

**Evidence for a recent story**, in every prompt above that reads the
setting: named, dated and sourced (court records, official reports,
published data, reporting by a named outlet on a stated date); never rumour,
social media posts or unattributed reports; never a laugh at a living private
person.

### The spread check (any only)

`eraSpread` (`packages/core/src/era.ts`) reads each label to its times (a
year, "1630s", "17th century", "500 BC", "301 AD", "present") and each time to
a band by its middle: the last `recentYears` years or before. An idea whose
stories sit in both ("301 AD and 2008") counts half in each. A set passes when
no side holds more than its limit (`round(maxBandShare × n)`, so 9 of 15 at
0.6) and every label names a time. Deterministic: the same labels and year
always give the same answer, with no model call.

`makeEraTopicIdeas` drops used topics and (with years, or history or modern
only) topics outside the range; if too few are left or the spread fails, it
asks once more with the reason in the prompt (the ledger records
`asked: 'again: the era policy'`); if the second set still fails,
`balancedByEra` leaves out the last ideas of the heavy side, and a set with
fewer than the minimum left is refused (the route answers 503, nothing
stored). A set is stored as `[{ topic, era }]`; a channel without the setting
keeps storing plain topics. The title and thumbnail previews read either form.

### What is not changed

- **The approved look** (SW-021): the style anchors, the style fragment's
  wording, the palette, the presenter, the white screen, the logo, the
  tagline. Only the costume rule changes, and the anchors' prompts already
  say "style only: copy nothing of its clothes".
- **The music's tones** (part 3 below).
- **The pilot's stories** (SW-015, SW-017) and everything in production.
- **The writing stages' examples** (the story and script prompts' quay,
  harbour master and "historians disagree"): shared by every channel and
  frozen by their tests; they colour the telling, the dossier gives the era
  (KI-430).
- **The title flash's themes** (KI-431) and COSTUME-2's thumbnail costumes.

### Versions moved, and what each would restart

Every version below moves only for a guide with the setting. The pilot's
episode snapshotted its commissioning (no setting) when it was pitched, and
its story projects are pinned to the episode's guide version, which has no
setting: none of these moves for it, so nothing of the pilot restarts.

| Version | Where it is read | Moves for | Restarts |
|---|---|---|---|
| Say What?'s guide: one new version from `withEraMix` | Projects pin a version and are never re-pinned; an episode snapshots its commissioning at pitch time | New episodes and projects | Nothing: earlier versions are unchanged |
| Topic ideas: task `episode.topic-ideas.era`, `topic-ideas-1.1-era-2026-12-06` | The model call's ledger row | The next set made for a channel with the setting | Nothing (no checkpoint). The stored set stays until it is refilled or the owner taps "Fresh ideas" (KI-433) |
| `episode-pitch-1.3-era-2026-12-06` (`pitchPromptVersion`) | The pitch job's checkpoint and its ledger | An episode pitched on a guide with the setting | Nothing: an episode pitched before keeps `episode-pitch-1.3-2026-12-04` for its repitches and top-ups (tested: `pitch.int.test.ts`, SW-036) |
| `commission.1-era` (`commissionPromptVersion`) | The commissioning judge's ledger row | A story on a guide with the setting | Nothing (no checkpoint) |
| `studio-ideas-1.0-era-2026-12-06` | The Ideas agent's ledger row | A batch for a channel with the setting | Nothing |
| Research: `eraKeyOf` in the framing key and the read cache key | The research checkpoint and its cached reads | A story on a guide with the setting | Nothing in flight: only a new story's research reads the new keys |
| Render: `+era-1` on the stage job's step checkpoint | The stage job's checkpoint | A render on a guide with the setting | Nothing in flight: a pinned project keeps its version |

### Part 3: music (an owner decision, not changed)

Say What?'s scores are drawn from the 14 classical recordings of the
Emporium's 28 tracks (Bach, Beethoven, Debussy, Tchaikovsky, Vivaldi, Wagner,
Strauss); the rest are tagged playful and novelty, and novelty is banned. A
modern story is scored with 18th- and 19th-century concert music. That can
work as contrast, and it is the owner's call: allowing more of the library's
tones (or adding contemporary or electronic tracks) is a change to the
channel's `tone` profile, not made here.

### The owner's decisions

These are approved assets or wording that lean to the past. ERA-1 does not
change them; each is the owner's to keep or replace:

1. **The style anchors**: the two approved drawings every cast picture is
   matched to are History & Economics' prototypes, a 17th-century Dutch
   merchant and a tavern (`CARTOON_ANCHOR_FILES`,
   `modules/animation/src/channel/anchor-files.ts`). A modern anchor (a
   figure in modern dress, a modern set) would need drawing, a look test and
   the owner's approval.
2. **"comedic history web animation"** at the end of the approved look's
   wording (`CARTOON_STYLE_PACK.promptFragment`, SW-021), in every cast, set
   and stage prompt. Dropping "history" is a change to the approved look.
3. **The music** (part 3).
4. **The Sample page's story**: the Dancing Plague of 1518 is the only
   story the owner sees "the channel" make; a modern sample would show the
   new setting.
5. **The thumbnail costumes** (COSTUME-2's, not touched here): four of eight
   are period pieces.
