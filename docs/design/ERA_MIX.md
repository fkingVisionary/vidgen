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
