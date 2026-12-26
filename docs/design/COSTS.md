# Where an episode's money goes: costs from the code

Date: 2026-12-06. Status: COST-1. Part 1 is a breakdown read from the code (no call was made); Part 2 ranks what
would cost less at the same quality; Part 3 is what was built (prompt caching only). Every figure below is an
**estimate** until the pilot's ledger (`provider_calls`) measures it; the live figures it is scaled from are in
`docs/STATUS.md`. The design's estimate it is reconciled with is [ANTHOLOGY_EPISODES.md](ANTHOLOGY_EPISODES.md) §11.3.

## Prices and assumptions

| What | Price (the ledger's) | Where |
|---|---|---|
| The writing model (every creator, and the Judge, packager and vision checks when their own model is unset) | US$4 in / US$20 out per million tokens; a cache read US$0.20, a cache write US$5 | `packages/providers/src/anthropic/anthropic.ts` |
| The cheapest listed vision model (what `ANIMATION_QA_MODEL` can name) | US$0.10 in / US$0.50 out per million | same |
| Thinking | always on (adaptive), billed as output; `effort` per task sets how much | same |
| Tavily | US$0.008 a credit; search advanced 2, basic 1; extract advanced 2 (basic 1) per 5 URLs | `packages/providers/src/tavily/tavily.ts` |
| Narration | US$0.08 per 1,000 characters | `packages/providers/src/elevenlabs/elevenlabs.ts` |
| Sound effects | US$0.12 a minute (US$0.002 a second) | `elevenlabs/sound-effects.ts` |
| Pictures | US$0.0011 (1024²) to US$0.0033 (2048²) | `packages/providers/src/runware/runware.ts` |

A Say What? story: 4–7 minutes, taken at **5.5 min ≈ 825 words ≈ 4,950 characters**, **≈ 55 shots** (5.8 s a shot,
the live storyboard's average) in **4 sections**. Token counts are per call, input / output with thinking. System
prompt sizes are measured from the code for Say What? (characters ÷ 4). The provider caches a prefix of at least 512
tokens; a cached prefix lives 5 minutes from its last use.

## Part 1: the breakdown

### Research (one run per candidate story; `modules/research/src/stage.ts`, `config.ts`)

`scaleResearchConfig` at 7 minutes (the story format's longest): 6 questions × 2 queries, 5 results each, **21
sources read**, 5 open-access lookups, documents up to **100,000 characters**, ceiling **US$18.67**. The design's
preset (§4.1: 12 sources, 36,000 characters, reading at effort low, ceiling US$4.50) was never built.

| Call | Task | Model / price | Per call (in / out) | System prompt | Cached | Effort | Per story | US$ |
|---|---|---|---|---|---|---|---|---|
| Search | Tavily search, advanced | 2 credits | | | | | 12 | 0.19 |
| Extract | Tavily extract, advanced | 2 credits per 5 URLs | | | | | ≤ 21 URLs | 0.07 |
| Open access | Tavily search, basic, and an extract | 1 + 2 credits | | | | | ≤ 5 | 0.06 |
| Plan | `research.plan` | writing | 2.5k / 8k (max 16k) | 747 | no | high | 1 | 0.17 |
| Triage | `research.triage` | writing | 10k / 6k (max 16k) | 612 | no | medium | 1 | 0.16 |
| Read | `research.read` | writing | ≈ 15k / 5k (max 24k) | 966 | **yes** | medium | **21** (4 at once) | **3.36** |
| Synthesize | `research.synthesize` | writing | 35k / 15k (max 120k) | 1,279 | no | high | 1 | 0.44 |
| Review | `research.review` | writing | 15k / 11k (max 32k) | 275 | no | high | 1 | 0.28 |
| **Run** | | | | | | | | **≈ 4.70** (3.50–6.50) |

The design's "normalise" call does not exist. No clean live run has been measured (KI-61, KI-102).

### Story: mining and architecture (`modules/story/src/mining-stage.ts`, `architecture-stage.ts`, `config.ts`)

| Call | Task | Per call (in / out) | System | Cached | Effort | Per story | US$ |
|---|---|---|---|---|---|---|---|
| Mine (≈ 11 candidates) | `story.mine` | 12k / 14k (max 64k) | 2,024 | no | high | 1 (a top-up only on a shortfall) | 0.33 |
| Critic | `story.critic` | 10k / 10k | 552 | no | high | 1 | 0.24 |
| Select | `story.select` | 6k / 7k | 728 | no | high | 1 | 0.16 |
| **Mining** | | | | | | | **≈ 0.75** (live: 1.87 for 24 candidates) |
| Architect | `story.architect` | 8k / 10k (max 64k) | 2,353 | no | high | 1 | 0.23 |
| Story editor | `story.storyEditor` | 12k / 10k | 2,021 | no | high | 1 | 0.25 |
| Fact check | `story.review` | 12k / 10k | 1,577 | no | high | 1 | 0.25 |
| Opportunities | `story.opportunities` | 6k / 6k | 469 | no | high | 1 (a passed architecture) | 0.14 |
| **Architecture** | | | | | | | **≈ 0.90** (the live 1.00 was engine 1's two calls) |

### Script (`modules/script/src/stage.ts`, `config.ts`; a draft runs every step)

| Call | Task | Per call (in / out) | System | Cached | Effort | Per story | US$ |
|---|---|---|---|---|---|---|---|
| Plan | `script.plan` | 10k / 10k (max 24k) | 1,157 | no | high | 1 | 0.24 |
| Write | `script.write` | 15k / 15k (max 128k) | 2,769 | no | high | 1 | 0.36 |
| Narration pass | `script.narrate` | 12k / 10k (max 48k) | 4,284 | no | high | 1 | 0.25 |
| Script editor | `script.edit` | 12k / 11k (max 48k) | 3,250 | no | high | 1 | 0.27 |
| Fact check | `script.factCheck` | 15k / 10k (max 48k) | 2,374 | no | high | 1 | 0.26 |
| Performance | `script.perform` | 6k / 6k (max 32k) | 621 | no | medium | 1 | 0.14 |
| **Script** | | | | | | | **≈ 1.50** (live: 2.42 for five calls, 2,259 words) |
| Pronunciation pass | `voice.pronounce` | small | 284 | no | low | 1 | 0.05 |
| Narration | voice | 4,950 characters × 1.25 for retakes | | | | 1 | 0.50 |

### Storyboard (`modules/storyboard/src/stage.ts`, `config.ts`)

| Call | Task | Per call (in / out) | System | Cached | Effort | Per story | US$ |
|---|---|---|---|---|---|---|---|
| Beats | `storyboard.beats` | 15k / 27k (max 32k) | 3,117 | **yes** when a long scope is split (from COST-1) | high | 1 (one a section on a scope over 60 blocks) | 0.60 |
| Shots | `storyboard.shots` | 10k / 25k (max 64k) | 3,139 | **yes** (from COST-1) | high | **4** (one per section) | 2.20 |
| Repair | `storyboard.repair` | 10k / 6k (max 32k) | 2,834 | no | medium | ≈ 1 (the live run had one) | 0.16 |
| **Storyboard** | | | | | | | **≈ 3.00** (2.40–3.60; live: 1.61 for a 110 s preview in 3 calls) |

### Animation render (`modules/animation/src/stage/job.ts`, `estimate.ts`, `cast/service.ts`)

Two columns: the vision checks (asset QA, set surfaces, contact sheet, look judge) on the writing model, which is
what an unset `ANIMATION_QA_MODEL` means, and on the cheapest listed vision model. Production runs the vision checks
on the cheap vision model (`claude-haiku-5-5`) and the staging on `claude-opus-5-5`.

**This table is the estimate made before the pilot, kept for its method. Measured on story 1 (renders 5 to 10,
2026-12) it is low for a first render**, and these rows are known wrong: a story of about 107 scenes takes 22 to 24
choreography calls (five shots a call), not 12, and their system prompt has grown to about 5.2k tokens; a picture on
the chosen image model (Seedream 5.5, MODEL-1) costs US$0.028 to 0.036, not 0.001 to 0.003, and a first render paints
some hundreds of them with their second tries; the look judge reads four scenes a batch, so 27 batches, not 14; the
ceiling `ANIMATION_MAX_COST_USD` is US$25 on production, not 5. The gap reader, the director's read (SW-133) and the
'shown' check came later and have no row. What a render really costs is in Part 5 ("A story from here"): US$24.00 for
the first full render with a new library, US$4 to 6.20 for a later render of the same story.

| Call | Task | Per call (in / out) | System | Cached | Effort | Per story | US$ (writing) | US$ (cheap vision) |
|---|---|---|---|---|---|---|---|---|
| Art direction | `animation.art-direction` | 8k / 7k (max 12k) | 1,001 | no | medium | 1 | 0.17 | 0.17 |
| Choreography | `animation.choreograph` | 7k / 2,550 a shot, ≤ 5 shots a call (max 24k) | 2,775 | **yes** (from COST-1) | medium | **≈ 12** | **3.15** | **3.15** |
| Re-staging | `animation.choreograph` | as above | 2,775 | yes | medium | ≈ 1–2 (look judge, precheck) | 0.25 | 0.25 |
| Pictures | image | US$0.001–0.003 each | | | | ≈ 25 with redraws (an empty cast) | 0.05 | 0.05 |
| Asset QA | `animation.cast-qa` | 6.3k / 1.5k | 1,340 | yes | low | one a picture | 1.30 | 0.03 |
| Set surfaces | `animation.set-surfaces` | 2k / 1k | 172 (too short to cache) | no | low | one a new set, kept on the set | 0.12 | 0.01 |
| Contact sheet | `animation.cast-review` | 4.7k / 1.5k | 211 | no | low | 1 | 0.05 | 0.01 |
| Look judge | `animation.look-judge` | 15.4k / 1.5k (9 images) | 1,452 | yes | low | 14 batches + ≈ 3 in round 2 | 1.55 | 0.04 |
| Sound effects | sound | US$0.002 a second | | | | render-scoped (KI-322) | 0.25 | 0.25 |
| **Render** | | | | | | | **≈ 6.90** | **≈ 3.95** |

**The render's own estimate**, which refuses a render above `ANIMATION_MAX_COST_USD` (US$5 on production then, US$25
now) before it starts, is more cautious: it prices the vision checks at the **dearest listed model** when `ANIMATION_QA_MODEL` is
unset, the look judge at two full rounds and the sounds at their upper bound. Computed with `estimateRender` on
Say What?'s sample fixture at list prices (no call made):

| Story | Unset | Vision checks on the writing model | On the cheapest vision model |
|---|---|---|---|
| 30 s sample (5 shots, 23 new pictures) | 5.59 | 2.81 | 1.00 |
| 4 min (40 shots) | 11.52 | 6.54 | 3.30 |
| 5.5 min (55 shots) | 14.41 | 8.33 | 4.38 |
| 7 min (75 shots) | 17.91 | 10.46 | **5.62** |

So, at 5.6 s a shot, a 7-minute story's render is refused on production even with the cheapest vision model, and
every story's is when the vision checks are unset (KI-500).

Re-measured on 2026-12-24 for the sample alone (KI-903), on the code and prices of that day: the same five-shot
fixture now counts 45 new pictures (the extra people and each crowd's second member with their poses joined the
count) and the pictures cost more each on the channel's image model. With the staging on the default model and the
picture checks on the cheapest vision model: US$2.37, the director's read included (US$1.65 for the other sample
story); with the vision checks unset: US$10.47. The table's other rows were not re-measured.

### The Judge (`modules/judge/src/judge.ts`; `JUDGE_MODEL`, unset: the writing model)

| Call | Per call (in / out) | System | Cached | Effort | Per story | US$ |
|---|---|---|---|---|---|---|
| A gate (`judge.<gate>`): COMMISSION, STORY_SELECTION, STORY, SCRIPT, STORYBOARD, ANIMATION | 8–15k / ≤ 4,000 (max) | 297 (519 COMMISSION) | no | medium | 6 | 6 × ≈ 0.10 = **0.60** |

The ANIMATION gate reads a text digest, not pictures (KI-70). The rubric is in the user message, after the project's
label, and each gate's calls are hours apart: nothing to cache.

### Per episode, outside the stories

| Item | Task(s) | Effort | US$ |
|---|---|---|---|
| Pitch: one call and a probe of ≈ 16 basic searches | `episode.pitch` (max 16k) | high | 0.35 |
| Frame script: write, a repair when needed, fact check | `script.episode`, `.repair`, `.factCheck` | high | 0.80 |
| Frame narration (≈ 2,800 characters) and pronunciation | voice | | 0.33 |
| Frame render (rig and lower thirds are code) | | | 0.10 |
| EPISODE, frame SCRIPT and EPISODE_FINAL judges | Judge | medium | 0.35 |
| Final QA vision review on `QA_MODEL` (3 sheets a call; its 316-token system prompt is too short to cache) | `qa.episode.frames` | low | 0.25 |
| Packaging: the package, a repair when needed, the pays-off check | `studio.package.episode`, `studio.package-check` | medium | 0.45 |
| Thumbnail scene painting: one picture a package (cap US$0.30) | image | | 0.003 |
| Big-reaction costume (cap US$0.40; reused by name from the library when it exists) | `studio.costume.draw`, `.paint`, `.judge` | | ≤ 0.40 |
| Shorts (designed, not built: [SHORTS.md](SHORTS.md)) | voice, checks | | 3.30 |

Calls made only on a send-back or when the owner asks, counted in the send-backs below: `story.revise` (an
architecture revision), `script.rewrite` and `script.refine` (a script's sections or a refinement), `story.angles`
(alternative angles), a storyboard re-plan (`storyboard.shots` for the beats it names), a render again (every render
call above), `studio.package.episode` again. Before a pitch: `episode.topic-ideas` (and `.era`) when the owner asks
for topic ideas. The scene painting's task is `studio.package.scene`.

### Totals and the design's US$12.40

| Per story | Design | From the code | Why they differ |
|---|---|---|---|
| Research | 3.10 | **4.70** | the preset was never built: 21 sources at up to 100,000 characters, read at effort medium |
| COMMISSION judge | 0.15 | 0.10 | a judge call is ≤ 4,000 output tokens at medium |
| Mining | 0.90 | 0.75 | |
| STORY_SELECTION judge | 0.15 | 0.10 | |
| Architecture | 0.60 | 0.90 | four calls (Story Engine 2), not two |
| STORY judge | 0.15 | 0.10 | |
| Script | 1.30 | 1.50 | six calls with the narration pass |
| SCRIPT judge | 0.15 | 0.10 | |
| Narration and pronunciation | 0.55 | 0.55 | |
| Storyboard | 3.00 | 3.00 | |
| STORYBOARD judge | 0.15 | 0.10 | |
| Render | 2.00 | **3.95** (6.90 with vision checks on the writing model) | choreography alone is ≈ 3.15: 2,550 output tokens a shot × 55 shots |
| ANIMATION judge | 0.20 | 0.10 | a text digest |
| **Story** | **12.40** | **≈ 15.95** (18.90) | at the US$16 story cap: ≈ 12.00 is spent before the render, and the render's own estimate (4.38 at 5.5 min) takes the story past it, so the render asks for more (KI-501) |

| Per episode | Design | From the code |
|---|---|---|
| 5 stories | 62.00 | 79.75 |
| A candidate rejected after research and COMMISSION | 3.25 | 4.80 |
| 0.3 more-research rounds | 0.75 | 0.90 |
| Pitch, frame, judges, QA, packaging, costume | 3.20 | 3.03 |
| **Expected** | **≈ 69.20** | **≈ 88.50** |
| Typical send-backs: a storyboard re-plan 3.00, a story's visual fix at FINAL (a render again 4.00 + a partial re-plan 1.00), a story script send-back 0.80, a frame script send-back 0.30, a re-package 0.45 | +7.15 | +9.55 |
| **Typical with send-backs** | **≈ 76** | **≈ 98** (cap 110) |
| Shorts, once built | | +3.30 |
| **Three-story pilot** (pitch, 3 stories, 0.6 of a rejection, the frame and episode steps) | ≈ 45 | **≈ 54**, ≈ 60 with send-backs (cap 66) |

Run D's US$7.63 (`docs/STATUS.md`) ran on mocks and scripted content: a floor, not a forecast.

## Part 2: what costs less at the same quality

Ranked by US$ saved an episode (5 stories, 6 research runs). Savings of levers on the same calls do not add up.

| # | Lever | US$ / episode | Quality risk | Effort |
|---|---|---|---|---|
| 1 | **Batch the research reads and the choreography** (half price): research reads ≈ 10.10, choreography ≈ 7.90 | ≈ 18.00 | none to the words; **needs the owner** for the wait (below) | L: a batch path in the provider, a job that parks and resumes, the ledger at the batch price |
| 2 | **Vision checks on a cheaper vision model** (`ANIMATION_QA_MODEL`), if production leaves it unset: asset QA and set surfaces (yes/no checks) ≈ 7.00; look judge and contact sheet (judging) ≈ 7.50 | ≈ 14.50 | asset QA: **needs a test** (the Say What? cast-defects bench, same verdicts); look judge: **needs the owner** (judging; KI-70 wants a model of its own anyway) | S: one variable. It also unblocks the render's estimate (KI-500) |
| 3 | **The research preset as designed** (§4.1): 12 sources instead of 21 ≈ 8.60, documents cut at 36,000 characters ≈ 4.00, reading at effort low ≈ 5.00 (combined ≈ 2.30 a run) | ≈ 14.00 | **needs the owner** (fewer sources) and **a test** (the research gate's pass rate on recorded runs) | S: the story format's research config |
| 4 | **Choreography at effort low** (≈ 35% fewer output tokens) | ≈ 5.00 | **needs a test** (the look bench) and **the owner** (staging is what the viewer sees) | S |
| 5 | **A render again reuses the stored choreography of the sections its fix does not touch** (today a render again repeats art direction, every choreography call, the look judge and the sounds: ≈ 4.00) | ≈ 3.00–5.00 | **needs the owner**: which send-backs need new staging | M |
| 6 | **Storyboard shots at effort medium** (≈ a third fewer output tokens) | ≈ 3.00 | **needs the owner** (viewer-facing plan) | S |
| 7 | **Do not render again on an `sfx-levels` send-back** that would mix the same sounds (KI-363) | ≈ 0–4.00 | low | S, next judge package |
| 8 | **Prompt caching, built** (Part 3): choreography ≈ 0.11 a render, storyboard shots ≈ 0.03 a story | ≈ 0.75 | none | done |
| 9 | Tavily search at basic depth (2 → 1 credit) and basic extract | ≈ 0.80 | **needs a test** (triage quality, extract failures on tables) | S |
| 10 | Cache a document two reviewers both read (story editor and fact check; script editor and fact check): the shared part would have to come first, in a system block of its own | ≈ 0.30 | none, but **prompts reordered**: snapshots change | M |
| 11 | Keep a story's sounds for its own render again (`SFX_REUSE_ACROSS_VIDEOS`, KI-322) | ≈ 0.25 a render again | none to quality; **needs the owner** (licence) | none: one variable |
| 12 | The first research read alone, then the other 20 (four concurrent first calls each write the cache) | ≈ 0.10 | none | S; costs a read's time |

Not worth it, or not allowed: a cheaper model for writing, judging or the pitch (never); the Judge's rubric cache (a
297-token system prompt is below the provider's minimum, and a gate's calls are hours apart); the episode QA's cache
marker (316 tokens: a no-op, KI-504); the scene painting on a re-package (US$0.003); the costume (already reused from
the library by name); the set surfaces (already read once and kept on the set); a second QA of the same picture (none
found: each check is a new picture).

**What can wait for a batch.** The batch interface answers within the hour as a rule and within 24 hours at worst.
Research reads (21 independent calls a story, no one watching) and the choreography (each section on its own, before
a render that takes hours anyway) can wait. Mining, architecture and the script are chains of dependent calls on the
story's critical path: each step would add up to hours. The Judge's gates decide the next step, so they cannot wait;
only an advisory verdict nobody acts on could. The look judge sits between the silent render and the re-staging: it
would hold the render. An episode of three stories is estimated at 6.5–7 h on production (Run D); two batched steps
a story answered within the hour add about two hours to it, and the worst case (24 h a batch) moves Gate 2 by a day
or more. Started in the evening, the episode is ready in the morning only when the batches answer within the hour.

## Part 3: what was built

Caching changes the request's headers, never the prompt's words: every prompt snapshot and golden is unchanged.

- **The choreographer** (`modules/animation/src/stage/job.ts`): every `animation.choreograph` call asks the provider
  to cache its system prompt (2,775 tokens; it depends on the guide only), sent ≈ 12 times a render, one after
  another, then again for each re-staging and re-ask. Test: `modules/animation/src/render.int.test.ts` (both
  stagings ask, with the same system prompt). (Since BATCH-1 a render's first staging goes through the batch
  service at half price, its calls together and not one after another: the cache saving figured here is not
  claimed for them, only for the re-stagings and re-asks sent singly.)
- **The storyboard** (`modules/storyboard/src/stage.ts`): a shots call per section, and a beats call per section on a
  long scope, ask the provider to cache the system prompt (≈ 3,100 tokens) when the job sends it more than once; a
  single call and the repair do not (a cache write costs 1.25×). Test: `modules/storyboard/src/stage.int.test.ts`.

Not built, because each needs the owner or a test: everything in Part 2 from 1 to 7 and 9 to 12.

## Part 4: story 1 measured (COST-2, 2026-12-07)

The first story of the pilot, measured from the ledger (`/api/projects/:id` → `costs`, the jobs' results and the
render's report; no call was made). Its story: about 8 minutes, **107 shots** (Part 1 assumed 55).

| Where | US$ | From |
|---|---|---|
| Research (21 sources read) | 5.25 | the research job (Tavily 0.26 of it) |
| Mining and architecture | 4.10 | the story's two jobs (2.84, 1.26) |
| Script | 1.89 | the script job |
| Narration (and the pronunciation pass) | ≈ 0.60 | the voice job's estimate |
| The storyboard that was used | 3.37 | its job's `planningSpendUsd` (a later run of 1.32 and a fix of 0.46 also succeeded) |
| The render that was watched (`0ab141bc`) | 12.00 | the AI 9.18, pictures 0.83, sounds ≈ 1.99; its US$12 ceiling was reached |
| **Made the video** | **≈ 27** | |
| Repeats: six more storyboard runs (four failed: a cut-off answer, two answers that did not match the schema, a spend stop) and the first render (`e3234a14`, which stopped before rendering: 44 shots could not be shown) | **≈ 16** | the rest of the ledger's total |
| **Story 1** | **43.10** | 2,039 provider calls, 14 failed |

By provider: the AI US$38.61 (1,062 calls, 90%), voice and sounds US$2.58 (103), pictures US$1.66 (860, the only
vendor-reported figure), search US$0.26 (14).

Inside the watched render (its report): 107 shots were judged, **83 re-staged after the look review and 11 passed
after**; 42 were empty, 38 of them re-staged and none recovered its person, because 35 cast items had failed the asset
QA after their regenerations. Steps by time: cast 3,508 s, re-staging 2,782 s, look review 1,311 s, choreography
1,150 s.

What follows from it:

- **Repeats are the largest cost** (≈ 37%). Every cause of story 1's repeats is fixed: the cut-off and schema
  failures (PILOT-FIX-3: KI-594, KI-597), the spend stop (the storyboard's ceiling is now US$12), the render that could not show 44 shots (MODERN-1, SW-043), and story 1's render defects are
  caught before the render (PILOT-FIX-4).
- **A shot with nobody left to stage is not re-staged** (KI-616, built here): it saves the re-staging call, the second
  render's share and the second look for each such shot; on story 1 that was 38 of the 83.
- **Batch mode** (Part 2's lever 1) was put to the owner as "same AI, same instructions, half the price; each of those
  steps waits for an answer, usually under an hour and at worst a day", and they chose it (SW-044): about US$4 a story
  like this one. Built as BATCH-1 (2026-12-07, not yet deployed), with a wait of at most 60 minutes a batch.
- **Not done**, because each could lower the video's quality: fewer sources, a cheaper model for writing or judging,
  less thinking. A cheaper checker only where the judge exam shows the same verdicts.
- Estimate for a clean story of this length after these: **about US$20–22**, to be measured on the next render.

## Part 5: story 1's fifth render measured, and a story from here (COST-3, 2026-12-19)

Render 5 (`01a28b08`), from its ledger and the production logs (no call was made). The ledger: **US$24.00** of its
US$25 ceiling. The logs: 427 pictures painted, about 190 of them a second try after a check turned the first down
(render 4: 425 painted, which the vendor charged US$14.66). The logs priced each at US$0.067, the price table's upper
bound; the vendor charges about US$0.035 (KI-866: the ledger and the caps use the vendor's figure, and the logs do
since `cc71110`). Both paint sizes (1024 by 1024 for people and props, 1920 by 1088 for places) are in the lowest
size band (up to 2.61 MP, US$0.02); the rest of a picture's price is its reference images (US$0.008 each).

| Where | US$ | From |
|---|---|---|
| Pictures: 427 paints, about 190 of them second tries | ≈ 15 | 427 × ≈ 0.035 |
| The AI: staging, the checks (Haiku: 556 calls, 0.43) and the batch service | ≈ 9 | the rest of the ledger |
| Sounds | 0 | none made (the voice plan was Free) |
| **Render 5** | **24.00** | the ledger |

Most of render 5's pictures were the library redrawn once without the sticker border (SW-127, on the owner's yes:
230 new library items over its two attempts); they stay in the library and are reused.

Story 1 to date, about **US$101**: US$43.10 to 2026-12-07 (Part 4), render 3 US$9.41, render 4 US$23.80, render 5
US$24.00, the model bench (MODEL-1) US$0.80. It was the test bed: each render found faults that were fixed for every
later story, and its library was drawn twice.

A story from here, as estimates until stories 2 to 4 measure them:

- **Story 1's sixth render:** about US$12–17. Its drawings are reused, so it pays for the AI (≈ 9), the director's
  review (SW-133, ≈ 0.35–1.40), the 76 drawings render 5 left out and their second tries, and sounds (≈ 2, once the
  voice plan is paid). The render form shows the estimate before it starts; it cannot pass the US$25 ceiling.
- **Story 1's later renders, as measured:** renders 6 and 7 together US$9.67, render 8 US$6.07 (short of 19
  pictures), render 9 US$6.20, render 10 US$4.06: under the estimate above, because the drawings are kept and the AI
  part of a later render is about 4 to 6, not 9.
- **A new 8-minute story, right the first time:** about **US$25–35** (the pages show about US$31, KI-934): writing
  (research, story, script, storyboard) ≈ 12–15, narration ≈ 0.60 on the voice plan, and its first render ≈ 11–19
  (new people, props and places, and the AI). Render 5's US$24 was higher than a first render should be: it drew
  story 1's library a second time without the sticker border. About US$3–4.50 a finished minute. An estimate until
  story 2 measures it.

What brings it down, at the same quality:

- **Second tries** are the largest saving left: about 45% of render 5's paints. Fewer of them (each check's reasons
  read, the painting brief fixed where it is the cause) is COST-3's next step.
- **The channel's own drawings are shared by every story:** the narrator and the channel's own sets are drawn once. A
  story's people, props and places are its own (KEYGUARD-1, KI-895, SW-148): a second story is never handed the first
  one's judge or office, so it draws them itself. That is inside the new-story figure above (new people, props and
  places ≈ 15). Sharing chosen drawings between stories is a later decision.
- **The finished file is checked for nothing** (FILECHECK-1, KI-897): one decode of the video for flash and blank
  frames, about 1 to 3 minutes of a render's time and no paid call.
- **A story keeps its cast between renders** (KEEP-1, KI-886): story 1's eighth render cast the story anew and painted
  54 pictures for its new people and places, because a finished render cleared its saved plan; a later render of a story
  now takes its kept cast with no art director call and paints only what is missing. The ninth render, the first with
  it, kept the seventh's people and places, painted 41 new pictures (poses and props its staging asked for) and cost
  US$6.20 in all, against US$6.07 for the eighth, which was short of 19 pictures when the drawing account ran dry.
- **A story's staging is kept between renders, as a report for now** (STAGEKEEP-1, KI-896, SW-151): a finished render
  writes what each shot's staging settled on, and the next one says how many shots it would take from it. It still
  stages every shot, so a render costs what it did. Taking the unchanged shots (the staging calls of a second render
  not paid again) is built and waits for one real render's report; its saving is not claimed before it is measured.
- **No re-staging is paid for nothing** (STAY-1, KI-887): in the ninth render eleven hangar shots were sent back to
  the choreographer twice, and their crews' poses drawn, only for the scene builder to leave the crews out again; a
  danger's watchers now stay where leaving them out would empty the shot.
- **Less is paid twice:** a restarted render (the same job carried on) reuses its paid staging (KI-875), and a
  render's checks stop short of its ceiling so the fixes they ask for have money (FIX-WITHIN, KI-873). A new render
  of the same story still pays for its staging and its checks again: its drawings are kept (KEEP-1), its staging is
  only reported for now (KI-896).
- **A shorter story** costs less in proportion: most of the cost is per scene.

## Part 6: what waves 3 to 6 change (SW-202 to SW-229, 2026-12-26)

- **No budget, cap, ceiling or share changed**, and no new paid check was added. Every figure below is an estimate
  until story 2 measures it.
- **A story's first render** (SW-202 to SW-205): the art director and the choreographer read about 20 to 30 thousand
  tokens more a story (≈ US$0.10). A thing the shots promise and the plan forgot is added at ≈ US$0.035 a drawing,
  never past 16 things a story. A thing drawn as the wrong kind may be drawn once more, inside the rounds that exist.
- **"Fix this" on a finished story** (SW-206): the render is asked for up to twice its estimate, at least US$2 over it
  and never over the US$25 one render may cost, because drawings that fail their check are drawn again (render 4:
  US$12.12 estimated, US$23.80 spent). What it does not use is not spent. The form and the question say both figures
  first.
- **Packaging** (SW-211): its answer may be twice as long and is asked once more when it is cut off; at worst near the
  US$0.75 it is estimated at.
- **Suggesting how names are said** (SW-215): about US$0.05 a tap, only on the tap.
- **Research, plan and script** (SW-216 to SW-219): fewer runs end with paid work thrown away. A research that falls
  short is asked about, and writing its facts up again from the pages it has read is about US$0.75 instead of a new
  research at about US$4.50.
- **The presenter's fact check** (SW-220) also reads the stories: about US$0.03 to 0.04 more a run.
- **One story at a time** (SW-229): the budget is checked for the one story that starts, about US$4.50 of research
  first and a US$16 share set aside. A whole new story is still expected at about US$25 to 35 (Part 5).
