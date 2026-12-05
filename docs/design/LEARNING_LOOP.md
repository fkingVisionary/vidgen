# The learning loop: design

Date: 2026-12-05. Status: Phase 0 (Capture) **BUILT** (LEARN-0, 2026-12-05; what was built and decided: §3.7).
Phases 1 to 3 **PLANNED** (package LEARN in [IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md)).

The owner asked:

> "What self-learning protocols do we have? We want the judge and the animations, script etc. to improve over
> time using both my approvals and disapprovals, and probably analytics from YouTube."

This document answers in two parts. Section 1 is an audit of what exists today, with file paths. Sections 2 to 11
design a learning loop for this codebase. It is the first concrete design of STUDIO_PLAN.md §5
("Self-improvement") for a channel at L1, where the owner approves every learned change.

---

## 0. The short answer

**What learns today.** Three narrow paths, each through a person:

- **House examples for the script.** A person approves a line from an approved script, with a reason, and the
  script's narration pass is shown it as a model to follow. This covers scripts only, and only from a button on the
  desk Script page.
- **Review notes become channel rules.** A person turns a note on a render into a rule, as a new guide version. The
  Judge, the choreographer, the art director and the look judge read it on every later video. The script writer
  and the storyboard planner do not.
- **The pitch writers read the owner's reasons.** Denied ideas and themes, struck stories and rejection reasons go
  into the next pitch prompt.

Everything else is recorded and not used for learning. The Judge stores every verdict, score and rubric version,
but nothing compares them with the owner's later decisions. Gate 2 rejections, hold answers, title picks,
pronunciation choices and script edits are all stored, and nothing reads them back. The owner's notes on the first
sample became guide v6 by hand (SW-031). The analytics scope is requested and nothing pulls analytics.

**What this design adds.**

1. One record for every owner decision, with the Judge's verdict at the time and an optional one-tap reason.
2. The Judge measured against the owner, and new rubric versions that the owner approves.
3. Approved work as examples for the storyboard and the choreographer as well as the script, and suggested rule
   changes the owner accepts or declines.
4. YouTube analytics from the first public episode (episode 2), mapped onto stories, shots and lines.

The learning is retrieval and versioned settings. No model is trained or fine-tuned.

| Phase | What it gives | Size | Starts |
|---|---|---|---|
| 0. Capture | Every owner decision recorded with the Judge's view and an optional reason | M | Right after the pilot |
| 1. The Judge's agreement report | How often the Judge agrees with the owner, by stage and criterion; rubric versions the owner approves | M | After about 5 episodes of records |
| 2. Suggested rules and examples | Examples for the script, the storyboard and the choreographer; a "suggested rule changes" card | L | After Phase 1 |
| 3. YouTube analytics | Retention, watch time, click-through and traffic per episode, mapped to stories, shots and lines | L | Episode 2, the first public one |

---

## 1. What exists today

### 1.1 What learns today

| Mechanism | Files | Learns from | Who approves | What reads it | Limits |
|---|---|---|---|---|---|
| **House examples** (Writing Engine 2) | `modules/writing/src/house.ts` (`candidateLines`, `saveCandidates`, `decideExample`, `approvedHouseExamples`), `corpus.ts` (`withHouseExamples`), `retrieval.ts` (`retrieve`); table `writing_examples` | Lines of an approved script with no machine habits, at most two per category (hook, transition, money, ending…) | A person approves each line. `decideExample` refuses an approval without "why it works" (ARCHITECTURE.md D93: "the model must not learn its own mistakes") | The script's narration pass, a handful per block (`modules/script/src/stage.ts`, `withHouseExamples(loadCorpus(), …)`) | Scripts only. Candidates are proposed only by a button on the desk Script page (`apps/web/src/components/script.tsx`, `POST /api/projects/:id/script/versions/:version/house-candidates`); the phone journey never shows it. The episode frame's writer (`modules/script/src/episode.ts`) reads no examples |
| **Review notes → guide rules** | `modules/animation/src/channel/service.ts` (`addReviewNote`, `convertNoteToRule`, `dismissReviewNote`, `nextVersion`), `channel/guide.ts` (`withRule`); tables `review_notes`, `channel_style_guides.rules` | A person's note on a render | A person makes the note a rule (choosing an area) or dismisses it. Every rule is a new, immutable guide version; projects keep the version they are pinned to | The Judge (one criterion per rule in the gate's areas: `modules/judge/src/rubrics.ts`, `rubricFor`); the choreographer (every rule: `modules/animation/src/stage/prompts.ts`); the art director (visual, other: `stage/direction.ts`); the look judge (visual, pacing: `stage/look.ts`); the Ideas agent and topic ideas (writing, other) | A note can be left only on a render's Animation page (`POST /api/animation/renders/:id/notes`, desk path). The sample page and Watch and approve have no notes box. The script writer and the storyboard planner never read the free-text rules |
| **Owner reasons in the pitch prompts** | `modules/judge/src/ideas.ts` (`ideasPrompt`); `modules/judge/src/episodes/pitch.ts` (`themeOutcome`, the do-not-pitch list) | Ideas denied or approved with their reasons; themes denied with their reasons; stories struck or rejected, with the ledger's reasons | Nobody approves the use: the reasons go straight into the next pitch prompt ("learn from the owner's reasons") | The Ideas agent and the episode pitch writer | What to pitch only. Never scripts, pictures or the Judge |
| **Send-backs within one production** | `modules/judge/src/autopilot.ts`, `verdict.ts` (`finalizeJudgement`), `budget.ts` (`SEND_BACK_LIMITS`) | The Judge's fixes on one artifact | Code, within the limits | The creator of that same piece | Bounded, and forgotten once that piece is done |
| **By hand** | `docs/DECISIONS.md`; for example SW-031 → guide v6, written by the Say What? seed (`modules/animation/src/channel/say-what-seed.ts`) | The owner's messages | The technical lead, in code | Everything, once built | Today's main learning path. It is slow, and the reasons live only in the docs |

### 1.2 What the Judge records, and what nothing reads

Every judgement is an append-only row in `judgements` (`packages/database/prisma/schema.prisma`, model
`Judgement`), written by `Judge.record` in `modules/judge/src/judge.ts` with a `JUDGEMENT_RECORDED` event:

- the gate, and the artifact's kind, id and version (`GateArtifact` in `modules/judge/src/artifacts.ts`);
- the verdict (PASS, SEND_BACK, ESCALATE; REJECT only by code at COMMISSION), a summary, the weighted score, one
  score and reason per criterion, the fixes and the risk flags;
- whether code decided it with no model call (`precheck`), and why code changed the model's verdict (the
  summary's bracketed overrides: `finalizeJudgement` in `verdict.ts`);
- the rubric version and the whole rubric as used. Base versions live in `modules/judge/src/rubrics.ts`
  (`research.1`, `story.1`, `script.2`, `voice.1`, `storyboard.1`, `animation.1`, `episode.1`, `episode-final.1`,
  the `anthology-*.1` story versions, `animation-presenter-narrator.1`). `rubricFor` adds the guide version and
  the script style, as in `script.2+guide.6+animated_explainer`;
- the cost, the ledger row, the autonomy level, and whether it was advice only (L0, or the kill switch off).

At COMMISSION the scores, band, hard failures and reason also go to the append-only ledger
(`commissioning_decisions`). The pitch writer's own estimate per criterion stays on `episode_candidates.pitch_scores`.

**Nothing compares the Judge with the owner.** No code reads `judgements` together with a person's decision on the
same artifact. STUDIO_PLAN.md §4 names "Judge agreement with the person's decisions above a threshold" as the test
for raising a channel's autonomy, but it is not built, and L2 and L3 run as L1 (`modules/judge/src/autopilot.ts`).

**The `PITCH_CALIBRATION` event is designed, not built.** docs/design/ANTHOLOGY_EPISODES.md §3.3 (line 978) says the
gap between the commission score and the pitch estimate, per criterion, is recorded on the frame project when
commissioning ends, and that "nothing in this design acts on it automatically (mandate §13: do not overreact)". No
code writes the event (a search of `apps`, `modules` and `packages` finds no `PITCH_CALIBRATION`). Both scores are
stored, so it can be computed from existing rows at any time. §13.3 of the same design leaves out
"analytics-driven commissioning and automatic pitch-calibration weighting".

### 1.3 Every owner decision: where it is stored, with or without a reason

"Phone" means the start-to-finish journey (SW-028); "desk" means the older stage pages.

| # | Decision | Decided in | Stored in | The owner's reason | The machine's view at the time | Read later by |
|---|---|---|---|---|---|---|
| 1 | **Gate 1: pick stories and tap Start** (phone) | `EpisodeService.decide` (`modules/judge/src/episodes/service.ts`); `Picking` in `apps/web/src/pages/EpisodePage.tsx` | `episodes.theme_decided_by/at`, `theme_reason`; `EPISODE_THEME_DECIDED` (its `first`); candidate ranks | Optional in the contract (`EpisodeDecisionInput.reason`); Start sends none | The pitch writer's estimate only. The Judge scores a story at COMMISSION, after its research | The Director's commissioning order |
| 2 | **Gate 1: stories not picked** | Same | Nothing explicit: the candidates stay PITCHED and later become UNUSED | None | The pitch estimate | Nothing |
| 3 | **Gate 1: strike a story** (API only; the phone has no strike control) | Same (`strike`, `strikeRetire`) | Ledger row `strike:<episode>:<key>` with the reason inside; the candidate REJECTED | Optional | The pitch estimate | The resurfacing guard and the pitch prompt (never pitched again) |
| 4 | **Gate 1: "Not these, pitch again"** | Same, DENY | `episodes.status` DENIED, `theme_reason` | **Required**, at least 10 characters | — | The next pitch prompt |
| 5 | **"Suggest more", with a note** | `EpisodeService.suggestMore` | `EPISODE_MORE_ASKED` | The note steers that one pitch call | — | That call only |
| 6 | **Single-film idea, approve or deny** | The Ideas agent's `decide` (`modules/judge/src/ideas.ts`) | `channel_ideas.status`, `reason` | Optional | The idea's commissioning score and band | The next Ideas batch |
| 7 | **Hold: keep a render the Judge held** (ACCEPT, KI-360) | `EpisodeService.resume` → `acceptRender` | `EPISODE_RESUMED` (with `note`); `EPISODE_RENDER_ACCEPTED`, which names the judgement it overrules | The contract has `note`; the phone's `HoldCard` (`apps/web/src/components/episode/sheet.tsx`) sends none | The ANIMATION judgement, linked by id | The Director marks the segment; nothing else |
| 8 | **Hold: "Go on: I re-planned the shot"** | `resume`, CONTINUE | `EPISODE_RESUMED` | As above | The same judgement | Nothing |
| 9 | **Hold: give a story more money** (GRANT) | `resume` → `grantFromHold` | `EPISODE_BUDGET_GRANTED` | As above | The Autopilot's budget escalation | The budget |
| 10 | **Hold: replace a story** (REPLACE) | `resume` | Ledger row `replace:<event>:<key>`; the candidate REJECTED | As above | The story's judgements so far | The resurfacing guard |
| 11 | **Hold: other answers** (REPITCH, PROCEED, REOPEN, KEEP_LOOKING, DROP, SWAP) | `resume` | `EPISODE_RESUMED`; the named-stories state | As above | Depends on the hold | The Director |
| 12 | **Names to pronounce** | `PATCH /api/voice/pronunciations/:id` (`modules/voice/src/service.ts`) | `voice_pronunciations` (method, pronunciation, `updated_by`); `VOICE_PRONUNCIATION_UPDATED` | Not needed | The pass's proposal and how sure it was (`PRONUNCIATION_PASS` event, `left[].suggestion`; KI-370) | The voice. Nothing compares "Use this" with a name typed by hand |
| 13 | **Gate 2: approve** | `Publisher.approveEpisode` (`modules/judge/src/publisher.ts`); `apps/web/src/components/episode/WatchApprove.tsx` | `approvals` FINAL_VIDEO APPROVED, whose `notes` are the system's words; the cut APPROVED; `publications` (title, privacy, time); `video_packages.chosen_title`, `chosen_thumbnail` | **None: there is no field** | The EPISODE_FINAL judgement (`episode_cuts.final_judgement_id`), the QA report, the Packager's first title and its default thumbnail | The Publisher only |
| 14 | **Gate 2: reject** | `EpisodeService.decideFinal` | `approvals` REJECTED (`notes` = the reason); `episode_cuts.rejection_reason`, `rejection_target`; `GATE2_REJECTED` (with the kind) | **Required**, at least 10 characters, plus where (segments, package or episode) and what (picture or words), as chips | The EPISODE_FINAL judgement; each story's ANIMATION and SCRIPT judgements | The Director routes the fix. Nothing generalises it |
| 15 | **Film stage gates** (desk, or L0) | `ProjectService.recordApproval` (`packages/pipeline/src/project-service.ts`) | `approvals` (the Autopilot's are `decided_by 'judge'`) | Optional `notes` | The advisory judgement at L0 | Nothing compares them |
| 16 | **Storyboard and shot decisions** (desk) | `modules/storyboard/src/decisions.ts`, `gate.ts` | `storyboard_decisions` (optional `note`); `STORYBOARD_DECIDED`, `STORYBOARD_SHOT_DECIDED` | Optional | The STORYBOARD judgement, if any | The storyboard's next re-plan |
| 17 | **Script edits and section reviews** (desk) | `modules/script/src/editing.ts` (`editBlock`, `reorderBlocks`, `reviewSection`) | `script_blocks.text` with `generated_text` kept and `edited_by`; `SCRIPT_EDITED` with before and after; `scenes.review_status`, `editor_notes` | None for an edit; optional section notes | The SCRIPT judgement | The script's quality gate, re-checked |
| 18 | **Voice takes** (desk) | `modules/voice/src/service.ts` | `VOICE_TAKE_DECIDED` (optional note) | Optional | The VOICE judgement | Nothing |
| 19 | **A note on a render** (desk) | `POST /api/animation/renders/:id/notes` | `review_notes` | The note is the reason | The ANIMATION judgement (not linked) | A rule, if a person makes it one |
| 20 | **Notes on a sample** | Nowhere in the app: `apps/web/src/pages/SamplePage.tsx` has no notes box | `docs/DECISIONS.md` only (SW-031) | In the owner's message | The sample's look scores, in its report | The technical lead, by hand |
| 21 | **House example decisions** | `decideExample` (`modules/writing/src/house.ts`) | `writing_examples` | **Required** to approve | — | Retrieval |
| 22 | **Title and thumbnail picks before Gate 2** | `Packager.chooseTitle`, `chooseThumbnail` (`modules/judge/src/packaging.ts`) | `video_packages.chosen_title`, `chosen_thumbnail` | None | The Packager's order and its pays-off check | The Publisher |
| 23 | **Stop an episode** | `EpisodeService.cancel` | `EPISODE_CANCELLED` | Optional | — | Nothing |

Two things stand out. In the phone journey, the owner's "no" to a single story is implicit (row 2), and hold answers
carry no reason (rows 7 to 11) although the contract has a place for one. And the richest disagreement signal the
system has, the owner keeping a render the Judge held (row 7), is stored with the judgement it overrules and never
read again.

### 1.4 Thresholds set by hand

| Threshold | Where | Value | Calibrated against the owner? |
|---|---|---|---|
| The Judge's bars and weights | `modules/judge/src/rubrics.ts`: `passScore` 7 (7.5 for EPISODE_FINAL and the frame script), each criterion's `passAt` and `weight` | Chosen in code | No |
| Commissioning bands and weights | Say What?'s profile (`modules/channel/src/channels/say-what.ts`): strong from 8.5, review from 7.5; weights curiosity 0.2, narrative depth 0.2, evidence 0.2, visual potential 0.15, originality 0.15, runtime 0.1; floors in `modules/judge/src/commissioning.ts` (`floorOf`) | Chosen with the profile | No |
| The look judge's bar | `production.lookThreshold` in the profile, held inside `LOOK_THRESHOLD_RANGE` (4 to 9, `packages/core/src/contracts/channel-profile.ts`); default `DEFAULT_LOOK_THRESHOLD` 6 (`modules/animation/src/stage/look.ts`) | 6 | No. A scene under the bar is re-staged once |
| The people rule | `PEOPLE_MIN_SHARE` 0.5 (`modules/animation/src/stage/staging.ts`) | Half the shot | No (KI-352) |
| The pronunciation pass | `PRONUNCIATION_CONFIDENCE` 0.85 (`modules/judge/src/pronunciation.ts`) | 0.85 | No |
| Pacing | `PacingRules` in the guide (`maxShotMs` 8000, `maxStaticHoldMs` 3000, `cutsPerSentence`, `jokesPerMinute`) | Per channel | No |

**The look bench** (`modules/animation/src/bench/look.ts`, `apps/api/src/routes/bench.ts`) renders a fixed
20-second fixture on an internal channel and scores it with the look judge. Its runs are files in storage
(`bench/look/<runId>/run.json`, `scores.json`), not rows. It measures the look against a fixed bar: the third live
run passed with 6, 8, 6, 7 and 6 against 6 (IMPLEMENTATION_PLAN.md, "Say What?'s look"). Nothing records whether
the owner agreed with a bench run's scores. The owner chose the look by message (SW-021). The owner's notes on the
first sample (empty scenes, floating words, a static narrator) were things no check and no look-judge line marked
down at the time. SCENE-1 added the `people`, `no-pops` and `props-grounded` checks and the look judge's new lines
by hand (SW-031).

### 1.5 Analytics

`modules/judge/src/youtube.ts` requests `youtube.upload`, `youtube.readonly` and `yt-analytics.readonly`
(`YOUTUBE_SCOPES`), so every connected channel has already granted read access to its analytics. The client has
no analytics method. STATUS.md says "nothing ingests analytics", PRODUCTION_READINESS.md lists Analytics as
MISSING, and IMPLEMENTATION_PLAN.md keeps `analytics-ingestion-missing` (medium/L) "after the first live upload
(mandate §13, §18)". The pilot goes out private (SW-028), so its analytics will be empty. Episode 2 is the first
public one.

### 1.6 Summary

| Learns today (through a person) | Recorded but not used | Missing |
|---|---|---|
| House script examples, approved with a reason | Every judgement against the owner's later decision | One record per owner decision |
| Review notes made rules (Judge, choreographer, art director, look judge, pitch writers) | Gate 2 rejections with their reasons and targets | A reason on Gate 2 approvals and hold answers |
| Owner reasons in the pitch prompts | Renders kept against the Judge (ACCEPT) | A notes box on the sample and on Watch and approve |
| Decisions turned into code by hand (SW-031) | Title and thumbnail picks against the Packager's order | Any Judge–owner agreement measure |
| | The pass's pronunciation against the owner's | Examples for the storyboard and the choreographer |
| | Script edits (`generated_text` against `text`) | Writing rules in the script writer's prompt |
| | Pitch estimate against commission score | Suggested rule changes |
| | Look scores per scene in every render report | Analytics ingestion and mapping |

---

## 2. Principles

1. **The owner teaches; the model never teaches itself.** D93 extended to every creator and to the Judge. Only
   work a person approved, with a reason, becomes an example. Work the Judge alone passed never does, even when it
   shipped.
2. **Learning is retrieval and versioned settings.** Examples are retrieved into prompts; rules, thresholds and
   weights are versioned data. No weights are trained, and nothing leaves the codebase's own stores.
3. **Every change is a proposal.** It is versioned, reversible, shown to the owner with its evidence, and applied
   only when the owner accepts it. Nothing changes silently.
4. **Some things never learn.** Brand, budget caps, publishing and autonomy are out of reach. Evidence, honesty
   and rights rules can only tighten.
5. **Small steps, honest numbers.** One threshold step per proposal. Counts before percentages ("8 of 10"), and
   "too few to say" when it is too few (mandate §13: do not overreact).
6. **Phone first, one tap, no nagging.** As the dashboard design (STUDIO_DASHBOARD_AND_CHANNELS.md §2): the
   owner's part is a tap, never a form.
7. **Additive.** No decision path changes how it decides. Capture is one more write in the same transaction, and
   anything it misses is rebuilt from the rows that already exist.
8. **Pinned work stays pinned.** A learned change reaches new projects and new episodes. A running episode keeps
   its guide version and settings snapshot (`episodes.channel_guide_id`, `settings`), as today.

---

## 3. Capture (Phase 0)

### 3.1 The decision record

One new table, `owner_decisions`, and its contract `OwnerDecision` in `packages/core/src/contracts/owner-decision.ts`.

| Field | What it holds |
|---|---|
| `id` | uuid |
| `source_key` | Unique: the durable fact it mirrors (`approval:<id>`, `event:<id>`, `ledger:<decisionKey>`, `pronunciation:<id>:<updatedAt>`, `package:<id>:title`). A second write is a no-op, so retries and the backfill are safe |
| `channel_id`, `episode_id`, `project_id` | Where it was decided |
| `stage` | One of the progress model's steps (`PRODUCTION_STEPS` in `packages/core/src/production-progress.ts`: GATE_1, COMMISSION, SCRIPT, NARRATE, PLAN_VISUALS, RENDER, PACKAGE, GATE_2 …), plus SAMPLE and LIBRARY |
| `kind` | GATE1_PICK, GATE1_NOT_PICKED, GATE1_STRIKE, GATE1_DENY, IDEA_DECISION, HOLD_ANSWER, PRONUNCIATION, GATE2_APPROVE, GATE2_REJECT, TITLE_PICK, THUMBNAIL_PICK, STAGE_GATE, STORYBOARD_DECISION, SHOT_DECISION, SCRIPT_EDIT, SECTION_REVIEW, TAKE_DECISION, NOTE, EXAMPLE_DECISION, RULE_DECISION, SUGGESTION_DECISION, CANCEL |
| `artifact_kind`, `artifact_id`, `artifact_version` | Exactly what was decided on: a candidate, a script version, a render, a cut, a package, a name |
| `guide_version` | The guide version the artifact was made under |
| `judgement_id` | The Judge's verdict at the time, when there is one (§3.3) |
| `judge` | A copy of it: `{ verdict, score, rubricVersion, scores: { criterion: score }, precheck }`. Judgements cascade with their project, so the record keeps its own copy |
| `machine` | What the machine proposed when it was not the Judge: the pitch estimate, the pass's pronunciation, the Packager's first title, the default thumbnail |
| `choice` | The owner's choice: `{ action, detail }` (APPROVE; REJECT with targets and kind; ACCEPT; GRANT with the amount; a title; a pronunciation) |
| `agreement` | AGREE, OWNER_KEPT (the Judge held or sent back, the owner kept it), OWNER_REJECTED (the Judge passed, the owner rejected), or NONE (nothing to compare). Computed by code at write (§4.1) |
| `reason`, `reason_tags` | The owner's words and the chips tapped (§3.4) |
| `reason_asked` | ASKED, SKIPPED, REQUIRED (the contract already demands one), NOT_ASKED |
| `actor`, `created_at`, `reason_at` | Who, and when |
| `mock` | True when the artifact was made with a mock provider or in a rehearsal (PILOT-DRY). Such a record is kept and is never used for learning |

### 3.2 Where each decision path writes it

`captureDecision(tx, input)` lives in `packages/pipeline/src/decisions.ts`, beside `events.ts`, because every module
already depends on `@docengine/pipeline` and writes its events through it. The dependency graph does not change.
Each path calls it once, inside its existing transaction, after its own writes. It never throws on a bad input: it
logs and writes nothing, and the reconciler (§3.5) fills the gap.

| Path | Call site | Kind | Judge link |
|---|---|---|---|
| Gate 1 Start | `EpisodeService.decide`, after `EPISODE_THEME_DECIDED` | One GATE1_PICK per story picked, one GATE1_NOT_PICKED per pitched story left (weak), GATE1_STRIKE per strike | `machine` = the pitch estimate. The later COMMISSION judgement is joined by candidate when Phase 1 reads it |
| Gate 1 deny | Same | GATE1_DENY | — |
| Single-film idea | The Ideas agent's `decide` (`modules/judge/src/ideas.ts`) | IDEA_DECISION | `machine` = the idea's score and band |
| Hold answers | `EpisodeService.resume`, after `EPISODE_RESUMED` | HOLD_ANSWER with the action | ACCEPT and CONTINUE on a render hold: the escalation's `judgementId` (as `acceptRender` reads it today) |
| Pronunciation | `VoiceService` pronunciation update (`modules/voice/src/service.ts`), after `VOICE_PRONUNCIATION_UPDATED` | PRONUNCIATION | `machine` = the pass's proposal, if it left one |
| Gate 2 approve | `Publisher.approveEpisode`, after the FINAL_VIDEO approval | GATE2_APPROVE, plus TITLE_PICK and THUMBNAIL_PICK | `episode_cuts.final_judgement_id` |
| Gate 2 reject | `EpisodeService.decideFinal`, after `GATE2_REJECTED` | GATE2_REJECT with targets and kind | The FINAL judgement; per targeted story segment, that story's ANIMATION (picture) or SCRIPT (words) judgement on the version used |
| Titles and thumbnails before Gate 2 | `Packager.chooseTitle`, `chooseThumbnail` | TITLE_PICK, THUMBNAIL_PICK | `machine` = the Packager's order |
| Film stage gates | `ProjectService.recordApproval`, when the actor is not `judge` | STAGE_GATE | The newest judgement on that artifact version |
| Storyboard and shots | `modules/storyboard/src/decisions.ts`, `gate.ts` | STORYBOARD_DECISION, SHOT_DECISION | The STORYBOARD judgement on that version |
| Script edits | `modules/script/src/editing.ts` (`editBlock`, `reviewSection`) | SCRIPT_EDIT (generated text, before, after), SECTION_REVIEW | The SCRIPT judgement on that version |
| Voice takes | `modules/voice/src/service.ts`, take decisions | TAKE_DECISION | The VOICE judgement, if any |
| Notes | `addReviewNote` (renders, and the new sample and Watch-and-approve boxes, §5.3) | NOTE | The render's ANIMATION judgement |
| Rules and examples | `convertNoteToRule`, `dismissReviewNote`, `decideExample`, and the suggestion card (§5.2) | RULE_DECISION, EXAMPLE_DECISION, SUGGESTION_DECISION | — |
| Stop | `EpisodeService.cancel` | CANCEL | — |

Each decision route also returns the new record's id (an added field), so the phone can attach a reason to it.

### 3.3 The Judge's verdict at the time

- When the path already knows the judgement (Gate 2's `final_judgement_id`, an ACCEPT's escalation), that one.
- Otherwise the newest judgement on the same artifact id and version created before the decision.
- A verdict decided by code (`precheck`) is kept as such. Overruling a code check (a staging rule, a loudness
  check) points at the check's threshold, not at the Judge's scores, and the report keeps them apart.
- No judgement: `agreement` NONE. Gate 1 picks are compared later with COMMISSION on the taste criteria (§4.1).

### 3.4 Asking why, without nagging

After a decision is sent, the card that was answered shows one more row:

```
┌───────────────────────────────────────────────┐
│ ✓ Kept as it is                               │
│ Why? (optional)                               │
│ [Looks fine to me] [Rule too strict here]     │
│ [Not worth the cost] [Say more…]              │
└───────────────────────────────────────────────┘
```

- **After, never before.** The decision has already gone. The row never blocks anything and disappears when the
  owner leaves the card.
- **One tap.** Three or four chips for that kind of decision, and "Say more…" for one line. A chip alone is a
  complete answer.
- **Not twice.** Where a reason is already required (Gate 1 deny, Gate 2 reject), the existing fields are used and
  the same chips are added above the line. Nothing extra is asked.
- **Asked when it matters most.** Always when the owner overruled the Judge (ACCEPT, a Gate 2 reject after a PASS, a
  Gate 2 approve after an ESCALATE). Otherwise at most twice a day.
- **Backs off.** After five skips in a row, only overrulings are asked for, for two weeks.
- **Later is fine.** A reason can be added or changed from the Activity feed for seven days
  (`PATCH /api/decisions/:id/reason`).

The chips map to rubric criteria and guide areas. This is what lets one tap teach the Judge something specific
(§4.1).

| Chip | Guide area | Criteria it points at |
|---|---|---|
| Too slow / Drags | pacing | `momentum` (SCRIPT), `rhythm` (STORYBOARD), `viewer-experience` (EPISODE_FINAL) |
| Great hook / Weak opening | writing | `opening-hook`, `story-hook`, `cold-open` |
| Scenes look empty | visual | `on-screen` / `characters`, `every-scene`; the `people` check |
| Narrator in the way | visual | `narrator-clear`, `narrator-steps-aside` |
| Mouth or voice off | visual, music | `narrator-mouth`, `clean-audio`, `pronunciation` |
| Facts feel shaky | writing | `accuracy`, `evidence-led`, `accuracy-at-the-joins` |
| Not funny / Too jokey | writing | the script style's comic-beat criteria (`style-*`) |
| Title oversells | other | `pays-off` |
| Looks fine to me / Rule too strict here | — | The rule or check that held it (an overrule) |
| Not worth the cost | — | None: a budget choice, never a quality signal |

### 3.5 Backfill and reconciliation

The codebase already rebuilds state from durable facts (ANTHOLOGY_EPISODES.md §1.9). `modules/learning/src/reconcile.ts`
does the same for decisions: it reads `approvals` (not by `judge`), the episode events (`EPISODE_THEME_DECIDED`,
`EPISODE_RESUMED`, `EPISODE_RENDER_ACCEPTED`, `GATE2_REJECTED`, `EPISODE_CANCELLED`), the ledger's `strike:` and
`replace:` rows, `voice_pronunciations`, `storyboard_decisions`, `SCRIPT_EDITED`, `review_notes`,
`writing_examples` and `video_packages`, and writes any record that is missing. The `source_key` makes it
idempotent. It runs once as the backfill, so the pilot's decisions are captured even though Phase 0 ships after
the pilot. After that it runs nightly. Records rebuilt this way have `reason_asked` NOT_ASKED.

### 3.6 What Phase 0 does not do

It changes no decision, no prompt and no threshold. It only records. Its owner-facing part is the "Why?" row,
the notes box on the sample page and an optional "Note for next time" on Watch and approve (§5.3).

### 3.7 As built (LEARN-0, 2026-12-05)

Phase 0 is built as §3.1 to §3.6 describe, with these choices and limits (DECISIONS.md SW-037; open issues
KI-405 to KI-415).

**Where it lives.**
- The contract, the chips, the ask policy and agreement: `packages/core/src/contracts/owner-decision.ts`.
- Capture and the record builders: `packages/pipeline/src/decisions.ts`.
- The reconciler: `modules/learning/src/reconcile.ts`.
- The routes:
  - `GET /api/decisions` and `PATCH /api/decisions/:id/reason` (`apps/api/src/routes/decisions.ts`);
  - `POST /api/channels/:ref/sample/notes` (`apps/api/src/routes/sample.ts`).
- The row: `apps/web/src/components/WhyRow.tsx`.

**The table.**
- `owner_decisions`, as §3.1, with one more column: `recorded_at`, when the row was written. `created_at` is the
  decision's own time (the fact's), so a backfilled record sorts where its decision happened.
- It has no foreign keys: a record outlives the rows it mirrors.
- The migration (`20261215090000_owner_decisions`) is additive: four enum types and the table.

**Capture.**
- `captureFact(client, fact, opts)` builds a fact's records and writes each once (`skipDuplicates` on the unique
  `source_key`).
- Live paths call it inside their own transaction, under a savepoint of its own. It never throws and never spoils
  the caller's transaction: what fails is logged, and the reconciler writes it later.
- The reconciler uses the same builders, so a rebuilt record is the one the path would have written.
- Records from one fact share the part of the key before `#` (a Gate 1 start: `event:<id>#K4`).
- The writing examples' capture is in their route (`apps/api/src/routes/writing.ts`); the other paths capture in
  their service.

**Source keys.**
- `approval:<id>`, `event:<id>[#<part>]`, `ledger:strike:<episode>:<key>`, `pronunciation:<id>:<updatedAt>`,
  `storyboard-decision:<id>`, `note:<id>` and `note:<id>:<RULED|DISMISSED>`, `example:<id>:<status>:<version>`.
- `idea:<id>:<decidedAt>`: an idea's status moves on after its decision (APPROVED, then STARTED), so it is named by
  when it was decided.
- A film package's pick before Gate 2 is `package:<id>:<title|thumbnail>:<value>`, one record per value picked.
  The package keeps only its latest pick, at its `updated_at`, with actor `owner`. An episode's picks are Gate 2's.

**What each path records** (beyond §3.2's table):
- *Gate 1 picks.* The picks are the stories the episode starts with: the stories the owner named, then those put
  first, then the pitch's order, up to the story count the episode was made with. Struck stories are left out.
  The picks and the stories left share one key group.
- *Gate 2 reject.* One GATE2_REJECT for the cut, plus one per targeted story segment.
  - A segment is linked to its story's ANIMATION verdict ("the picture") or SCRIPT verdict ("the words").
  - When the owner names no kind, it defaults to the words for a connective segment and to the picture for a
    story.
- *Hold answers* come from `EPISODE_RESUMED` alone; ACCEPT is a hold answer. The `replace:` ledger rows are
  read as a hold answer's detail, not as records of their own.
- *Voice takes.* TAKE_DECISION's action is read from the event's message (KI-408).
- *Not recorded.* SUGGESTION_DECISION, whose card is Phase 2's.

**Agreement.**
- §4.1's comparisons are made at write, by code: Gate 2 approve and reject, a hold's ACCEPT and CONTINUE, a film's
  stage gate, and the machine's first proposal for a pronunciation, a title and a thumbnail.
- A mismatch with a machine proposal is OWNER_REJECTED, but it is never an overrule of the Judge.
- Every other kind is NONE. A Gate 1 pick is compared later, by Phase 1.

**Mock records.**
- A record is `mock` when any creative provider call (AI, voice, image) of its projects was made on a mock or a
  scripted provider.
- A sample note uses its job's own flag.
- Mock records are kept and never learned from (`isLearnable`: not mock, and not decided by the Judge).

**The "Why?" row** is built where the brief asked:
- *Gate 1.* After Start (GATE1_PICK). The chips are taste chips added for Gate 1 ("Makes me curious", "Fresh
  story", "Good to look at"), pointing at the commissioning criteria (§4.1).
- *Gate 2.* After Approve (GATE2_APPROVE). When the owner approved over the Judge's hold, the question says so.
- *The sample page.* Chips and one line, saved as a review note on the sample (target `sample`). The note's text is
  the chips' labels, then the words.
- *The required reasons.* Gate 1's deny and Gate 2's "Not this one" show the same chips above their existing line.
  The chips are added to the record; the words stay the decision's own.

How it is asked and answered:
- Only those kinds are ever asked (`WHY_ROW_KINDS`). A record asked where no row is shown would count as a skip,
  back the asking off and use up the day's two asks.
- Each chip tap is sent at once. "Say more…" opens one line; Skip and Done close the row. The row disappears when
  the owner leaves the page, and a reload drops it (KI-412).
- A reason given on one record goes to its siblings of the same kind (all the stories picked).
- A PATCH can clear a reason (`{ tags: [] }`, `{ reason: '' }`). An unanswered asked row counts as skipped once a
  later decision is made.

Not built:
- the row on holds, names and title cards;
- Watch and approve's "Note for next time" (§5.3);
- the Activity feed's way to change a reason later. That is API only for now (KI-410, KI-411).

**The reconciler.**
- It starts 30 s after the process starts, then runs every 24 h: in the worker, and in the server where
  `WORKER_ENABLED`.
- A run already going is joined. A second run writes nothing, and it never changes a record that exists.
- Its first run is the backfill: the pilot's Gate 1, and everything decided before LEARN-0 shipped.
- Rebuilt records are NOT_ASKED. A reason given only in the row (the chips, words after the decision) is not in any
  fact and cannot be rebuilt (KI-407). The required reasons are part of their fact and are rebuilt.

---

## 4. The Judge learns from the owner (Phase 1)

### 4.1 What is compared

| Owner decision | Compared with | Agree | The Judge was stricter than the owner | The Judge was more lenient |
|---|---|---|---|---|
| Gate 2 approve | The EPISODE_FINAL verdict on that cut; and, as "shipped", each story's final ANIMATION and SCRIPT verdict | PASS | ESCALATE | — |
| Gate 2 reject, the episode or the package | EPISODE_FINAL | SEND_BACK, ESCALATE | — | PASS |
| Gate 2 reject, a story segment, the picture | That story's ANIMATION verdict on the render used | Not PASS | — | PASS |
| Gate 2 reject, a story segment, the words | That story's SCRIPT verdict on the script used | Not PASS | — | PASS |
| Gate 2 reject, a connective segment, the words | The frame's SCRIPT verdict | Not PASS | — | PASS |
| Keep a held render (ACCEPT) | The ANIMATION verdict or check that held it | — | Always | — |
| "I re-planned the shot" (CONTINUE) | The same | Always | — | — |
| A film's stage gate at L0 | The advisory judgement | Same direction | Judge not PASS, owner approves | Judge PASS, owner rejects |
| Gate 1 pick | The later COMMISSION scores on the taste criteria only (curiosity, originality, visual potential) | Picked stories score at or above the unpicked | — | — |
| Pronunciation | The pass's proposal | "Use this" | — | The owner typed their own |
| Title and thumbnail | The Packager's first title, the default thumbnail | The first is picked | — | — |

A Gate 1 pick is never compared with evidence or runtime scores: the owner picks before any research, on taste.

**Per criterion.** A disagreement is attributed to a criterion by the owner's chips (§3.4), by a Gate 2 target and
kind, or, when the Judge held the work, by the criteria under their bar. A typed reason with no chip is matched by a
fixed word list. Anything still unmatched is "not attributed" and is shown as such.

### 4.2 The agreement report

On the channel page, a new **Learning** section (the channel hub already has Rules; STUDIO_DASHBOARD_AND_CHANNELS.md
§3). Read-only. On a phone it reads:

```
The Judge and you · last 10 episodes
Final check     agreed 8 of 10
                2 times it passed and you sent it back: pacing (2)
Story renders   agreed 31 of 34
                3 times it held and you kept it: people rule (3)
Story scripts   agreed 33 of 34
Names           you used the suggestion 14 of 17
Too few to change anything yet at: Final check
```

Counts always come first. A percentage is shown only from 20 decisions. A gate with fewer than 8 held-out decisions
(§4.5) says "too few to change anything yet".

**What to expect.** An episode gives one Gate 2 decision, which also counts as agreement with each story's final
verdicts when it ships (three to five per episode), and zero to three hold answers. After about 10 episodes the
story gates have enough decisions for a proposal; the final check needs many more. The report is useful from the
first episode; proposals come later.

### 4.3 From disagreements to proposals

Two kinds of proposal. Both need at least **3 disagreements pointing the same way, on the same gate and criterion,
from at least 2 episodes**. Neither may use a held-out decision (§4.5).

**Calibration examples.** A disagreement with a reason becomes a candidate. It holds a short excerpt of what the
Judge was shown (the shot's measured facts, the section's lines, the cut's QA facts), the Judge's score and reason
at the time, and the owner's decision and words. The owner approves it in one tap; the reason they already gave is
its "why", which is D93 for the Judge. Approved examples go into the Judge's prompt for that gate and criterion: at
most 2 per criterion and 6 per gate, chosen deterministically, inside the digest's budget (`DIGEST_MAX_CHARS`). They
are the owner's decisions on artifacts, never the creators' reasoning or self-scores, so the Judge stays
independent (ANTHOLOGY_EPISODES.md §1.1).

**Threshold and weight proposals.** One small step at a time:

| What | Step | Where it lives |
|---|---|---|
| A criterion's bar (`passAt`) | ±1 | The calibration overlay (§4.4) |
| A gate's `passScore` | ±0.25 | The overlay |
| A criterion's weight | ±0.5 | The overlay |
| The look judge's bar | ±0.5, inside 4 to 9 | The profile's `production.lookThreshold` (a guide version) |
| Commissioning bands, weights | ±0.25; weights ±0.05, kept summing to 1 | The profile's `editorial.commissioning` (a guide version) |
| The people rule's share, the pronunciation confidence | ±0.1, ±0.05 | Code constants today: Phase 1 makes each a channel setting first |

**Replay is free.** `finalizeJudgement` (`modules/judge/src/verdict.ts`) and `decideCommission`
(`commissioning.ts`) are pure, and every judgement stores its scores and its rubric. So any threshold or weight
change can be replayed on every past judgement for $0. A Phase 1 test replays every stored judgement under its own
rubric and checks that it reproduces the stored verdict.

**Replay is an estimate.** The Judge's prompt shows each criterion's weight and bar (`judgePrompt`,
`modules/judge/src/prompts.ts`), so the model may answer differently under new bars, and examples change what it
reads. A proposal that passes the free replay is confirmed by judging the held-out artifacts again before it is
offered. That is about $0.15 a judgement (`STEP_ESTIMATES_USD.JUDGE`) and about $0.30 at EPISODE_FINAL, so about
$1.50 to $3 for 10 items, through the ledger. It is paid from a **learning allowance** that the owner sets once on
the channel page. The default is $0, which means the card asks before each check.

### 4.4 A new rubric version, approved by the owner

An approved change is a **calibration overlay**: a row of the new table `judge_calibrations` (channel, gate, version
n, the threshold and weight changes, the example ids, the evidence, the held-out result, status PROPOSED, ACTIVE,
DECLINED or RETIRED, and who approved it when).

- `rubricFor` gains an optional overlay argument and stays pure. The rubric version gains `+cal.<n>`, for example
  `animation-presenter-narrator.1+guide.6+cal.2`. Every judgement already stores its version and the whole rubric,
  so each verdict names the overlay it was judged under. The `judgements` table does not change.
- A channel with no ACTIVE overlay gets exactly today's rubric, byte for byte. A test holds this, as the codebase's
  prompt tests do.
- The owner sees one card: "The Judge can match you better on story renders: 9 of 10 of your past decisions, from 7
  of 10 now. 2 changes. [See them] [Accept] [Not now]". Accept makes it ACTIVE. Nothing becomes ACTIVE any other way.
- Going back is one tap ("Undo" on the Learning section). The overlay becomes RETIRED and the previous one ACTIVE.
- The Judge reads the ACTIVE overlay when it builds a rubric (`Judge.rubric`, `Judge.judge`). The overlay is applied
  by a pure function in `modules/judge/src/rubrics.ts`, so `@docengine/judge` does not depend on the learning module.

### 4.5 The drift guard: a held-out set

- Every fourth comparable decision at each gate goes to the **held-out set**, chosen by a stable hash of its id. It
  is never turned into an example and never used to pick a threshold.
- A proposal is offered only when, on the held-out set: there are at least 8 decisions at that gate; it agrees with
  the owner at least as often as the version in use; and no held-out decision that agreed before now disagrees on an
  evidence, honesty or brand criterion.
- An ACTIVE overlay is measured again as new decisions arrive. If it agrees less often than the version before it in
  two reports in a row, the card proposes going back. It is never reverted automatically.
- When the Judge's model setting or its prompt version changes in a deploy, the next report judges the held-out set
  again (within the allowance, or asking first) and says whether agreement moved.

### 4.6 What the Judge never learns

- To lower a bar on evidence, honesty or rights: `accuracy`, `evidence-led`, `honest`, `honest-pictures`,
  `accuracy-at-the-joins`, `pays-off`, and the commissioning floors on evidence. These can only be raised.
- Anything from a decision the owner did not make: the Autopilot's own approvals (`decided_by 'judge'`) are never
  agreement evidence.
- Anything from mock or rehearsal records.

---

## 5. The creators learn (Phase 2)

### 5.1 Examples beyond scripts: D93 extended

| Creator | An example is | Comes from | The owner's reason | Retrieved into |
|---|---|---|---|---|
| Script writer, narration pass (today) | A line | Lines of approved scripts. New: proposed automatically after a Gate 2 approve, from each story's script and the frame's cold open and transitions | **Required** (D93), as a chip or a line | The narration pass, unchanged; and the frame writer (`modules/script/src/episode.ts`), which reads none today |
| Script writer | A "before → after" pair | The owner's own edits (`generated_text` → `text`). The corpus already has negative examples with the house rewrite (`rewrite`) | Required | The narration pass's "habits to avoid" |
| Storyboard planner | A shot: the narration it covers, its treatment and device, its direction | Shots of stories the owner approved at Gate 2 that the owner marks "keep as an example" from the player, or that held viewers well (Phase 3) | Required | The planner's prompt, for shots of the same device or treatment, at most 2 |
| Choreographer | A scene: the action, who is on stage, poses, props, its look score | The same | Required | The choreographer's prompt, for scenes with the same device and cast count, at most 2 |
| Packager | A title and thumbnail pair with its click-through | Published episodes (Phase 3) | Optional: the numbers are the evidence | The Packager's prompt, at most 3, each with its numbers |

- Line examples stay in `writing_examples`. Shots, scenes and titles go in a new table, `craft_examples` (kind SHOT,
  SCENE or TITLE), with the same life: CANDIDATE, then APPROVED with a reason or REJECTED, then RETIRED; a change of
  annotation is a new version; only APPROVED examples are retrieved.
- Retrieval is deterministic, as `retrieve` in `modules/writing/src/retrieval.ts` is: the same needs give the same
  examples, so a resumed job sends the same prompt. Each prompt records the example set's version, as the corpus
  version does today (`1.0.0+<hash>+h<hash>`).
- A channel with no approved craft examples gets today's storyboard and choreography prompts byte for byte. The
  prompt versions (`PROMPT_VERSION` in `modules/storyboard/src/prompts.ts`, `CHOREOGRAPHY_PROMPT_VERSION` in
  `modules/animation/src/stage/prompts.ts`) change only when examples are present, as `STAGING_PROMPT_VERSION` does
  today.
- **Never a candidate:** work that only the Judge approved; work from a film or episode the owner has not approved;
  mock or rehearsal work.

**The owner's part.** After a Gate 2 approve, one optional card: "Keep 3 lines as examples?" Each line has
[Keep] and the chips ("Great hook", "Funny and true", "Clear", "Good turn"). Unanswered, it expires in 14 days.

### 5.2 Suggested rule changes

Recurring notes become proposed guide rules.

- **Inputs:** decision reasons (chips and lines), Gate 2 reject lines, review notes, and sample notes (§5.3).
- **Grouping, by code:** the same guide area (from the chip map or the reject's kind), and the same words, using the
  overlap measure the Ideas agent already uses for repeats (`repeats`, `ideaWords` in `modules/judge/src/ideas.ts`).
- **Threshold:** at least 3 decisions from at least 2 episodes (or 2 samples) within 90 days; not already covered by
  a rule of the guide; not declined before.
- **Wording:** the owner's own words, in a template first ("Visual: every story scene shows people doing what the
  narration says"). A model may be asked to phrase it as a general rule, at about $0.02 through the ledger, labelled
  "suggested wording". The owner can edit it before adding.
- **Retiring a rule:** a rule the owner overrules at least 3 times (ACCEPT on renders held for it) is offered for
  retirement. Retiring makes a new guide version without the rule (a new `retireGuideRule` beside `addGuideRule` in
  `modules/animation/src/channel/service.ts`).
- **Applying:** Add calls `addGuideRule` with a new source, `suggested` (`GUIDE_RULE_SOURCES` in
  `packages/core/src/contracts/channel.ts` gains a value; the rules are JSON, so there is no migration). That makes a
  new guide version, and every existing reader picks it up for new projects.

The card, on Home's "Needs you" after the production cards:

```
┌───────────────────────────────────────────────┐
│ Suggested rule changes (2)                    │
│                                               │
│ Pacing · "No story scene holds one picture    │
│ for more than 6 seconds"                      │
│ From your notes on 3 episodes  [Why?]         │
│ [Add rule] [Edit] [No]                        │
│                                               │
│ Visual · Retire "Props rest on the floor"?    │
│ You kept 3 renders it held                    │
│ [Retire] [Keep it]                            │
└───────────────────────────────────────────────┘
```

"Why?" opens the evidence: each decision, its episode and the owner's words. "No" remembers the cluster, so the same
suggestion is never shown again unless new notes double it.

### 5.3 Gaps to close on the way

| Gap | Fix | Effect on others |
|---|---|---|
| The script writers never read the guide's writing rules | Add the writing and other rules to the system prompts in `modules/script/src/prompts.ts` and the frame writer's; bump the prompt version | A channel with no writing rules is unchanged |
| The storyboard planner reads no free-text rules | Add the visual and pacing rules to `modules/storyboard/src/prompts.ts` | As above |
| No notes on a sample | A one-line notes box on `SamplePage.tsx`, written as a review note (target kind `sample`; `target_kind` is a string column) | — |
| No note on approve | An optional "Note for next time" line on Watch and approve, written as a review note on the episode | — |
| House candidates only from a desk button | Proposed after Gate 2 (§5.1) | The desk button stays |

### 5.4 Brand rules are out of reach

The learning module has no write path to the brand. In code:

- **What a proposal may change is a closed list.** Guide rules in the areas visual, music, pacing, captions, writing
  and other; `pacing` values; `production.lookThreshold`; `editorial.commissioning` weights and bands; calibration
  overlays; examples. Any other profile path is refused, and a test tries every top-level path.
- **Brand words are screened.** A suggested rule whose text names the logo, the palette or a brand colour, the
  fonts, the tagline ("That Actually Happened."), the mascot's design or the approved white-screen presenter is
  never offered with an Add button. It is shown as information only: "You mentioned the logo 3 times. Brand changes
  are made by hand."
- The brand registry (`modules/channel/src/brand.ts`) and the profile's `brand` and `thumbnail` sections stay
  read-only in the dashboard (SW-019, STUDIO_DASHBOARD_AND_CHANNELS.md D4).

---

## 6. YouTube analytics (Phase 3)

### 6.1 When

The pilot goes out private (SW-028), so it has no audience to measure. Ingestion turns on for each publication once
it is public, which means from episode 2. The code can be built and tested on recorded answers before then.

### 6.2 What to pull

Per published video, at fixed ages: **2, 7, 28 and 90 days** after it went public. Fixed ages make videos comparable.
The data usually lags by a day or two.

| Signal | How (YouTube Analytics API, `reports.query`, `ids=channel==MINE`, `filters=video==<id>`) |
|---|---|
| Views, watch time, average view duration, average percentage viewed | `metrics=views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage` |
| Subscriber change | `metrics=subscribersGained,subscribersLost` |
| Likes, comments, shares | `metrics=likes,comments,shares` |
| The retention curve | `dimensions=elapsedVideoTimeRatio`, `metrics=audienceWatchRatio,relativeRetentionPerformance`: 100 points, one per 1% of the video |
| Traffic sources | `dimensions=insightTrafficSourceType`, `metrics=views,estimatedMinutesWatched` |
| Impressions and click-through rate | Not returned by the query API in the versions we know. The bulk Reporting API, under the same read scope, has a reach report with thumbnail impressions and their click-through rate. Confirm the report and its field names when building. It may need enabling in the owner's Google app. If neither is available, the owner types the two numbers from YouTube Studio into the Published view |

The client gains methods on `YouTubeClient` (`modules/judge/src/youtube.ts`), raw REST as today, with the same
`classify` for errors. A connection whose `scopes` lacks the analytics scope gets a "Reconnect to allow analytics"
card. Stored in a new table, `video_analytics`: publication, video id, age, when pulled, the metrics, the 100
retention points, the traffic sources, and impressions and click-through when known. A video with too few views may
return no retention curve: that is stored as "no data", never as zero.

### 6.3 Mapping a dip to the story, the shot and the line

The app already has the whole timeline:

1. A retention point at ratio *r* is at *t* = *r* × the cut's duration (`episode_cuts.duration_ms`).
2. The cut's `manifest` gives each segment's offset and duration: COLD_OPEN, INTRO, S1, T1, S2 … CONCLUSION
   (`episode_segments`). The chapters (`episode_cuts.chapters`) name them.
3. A story segment names its render (`animation_render_id`) and where its narration starts (`narration_offset_ms`).
   The render's `spec` lists its scenes with their start times and shot keys.
4. A shot's `shot_blocks` give the script blocks it covers, with their start and end on the narration's clock and
   their word ranges. A block has its text, its class and its claims.
5. A connective segment names its frame script scene (`scene_key`); its blocks are timed on the frame's narration.

**Resolution.** One point per 1% of the video: about 12 seconds for a 20-minute episode. A shot is a few seconds
(`maxShotMs` 8000), so a dip names a **window** of one to three shots and one to three lines. The report says
"around" and names the window. It names a single line only when the window holds one block.

**A dip** is a drop between neighbouring points of more than twice the video's own typical drop (the median),
outside the first 30 seconds (the opening is measured on its own: the share still watching at 30 and 60 seconds),
and not at a chapter jump. A rise above 1 is a rewatch and is marked as one.

**A story's hold** is its loss per minute divided by the episode's average loss per minute across its stories. Below
1 means it held better than the episode's other stories. This corrects for position: later stories always start
with fewer viewers.

### 6.4 What it feeds

Every output is first an **insight** on the Published view, labelled by its sample size (§6.5). Only an insight that
qualifies becomes a **proposal** on the same "suggested changes" card, and the owner accepts or declines it.

| Feeds | Signal | Becomes | Earliest |
|---|---|---|---|
| **Commissioning**: which stories hold viewers | Story hold by the candidate's tone, subject, era and region (`episode_candidates`), and against its COMMISSION scores | Pitch-writer context the owner accepts ("Stories that held: MYSTERY and SCANDAL; tentative, 7 episodes"); later, a step in the commissioning weights | Context from 6 public episodes; weights from 10 |
| **Titles and thumbnails** | Click-through and impressions by the title pattern and the thumbnail layout chosen, compared within the same traffic source | Packager examples (§5.1); a line on the Gate 2 card: "Titles like this: 4.1% against 3.2% for the channel (3 videos, tentative)" | Line from 3; examples from 6 |
| **Pacing and the cold open** | The share watching at 30 and 60 seconds against the cold open's length; dips at transitions; dips against long holds and shot length | Suggested pacing values or rules (`pacing`, the format's part lengths) | 6 |
| **The Judge's weights** | Each criterion's score (`opening-hook`, `story-hook`, `cold-open`, `appeal`, `momentum`) against the outcome it should predict | A calibration overlay step (§4.4), which must also pass the owner-agreement held-out check (§4.5) | 10 |

Analytics never overrides the owner's taste. When the audience and the owner disagree (a style the owner dislikes
holds viewers), both are shown and nothing is proposed against the owner's recorded decisions.

### 6.5 Small samples

With a handful of videos, every number is noisy. The rules:

| Public episodes | What the owner sees | What may be proposed |
|---|---|---|
| 0 to 2 | Each video's numbers, no comparisons | Nothing |
| 3 to 5 | Signals labelled **tentative**, with counts ("in 3 of 4 episodes") | Nothing from analytics alone |
| 6 to 9 | Signals labelled **emerging** | Pitch context, titles, pacing and the cold open: suggestions only |
| 10 or more | Signals labelled **consistent** | Also commissioning weights and the Judge's weights, one step at a time |

- **N = 10** public videos before analytics may propose anything that touches the Judge or commissioning. Nothing
  changes automatically at any N: L2 and L3 are not built, and this design does not build them.
- **Stable when one video is left out.** A signal counts only if its direction holds when any single video is
  dropped. Medians, not means. No p-values: with ten points they mislead.
- **Same age only.** Videos are compared at the same age (7 or 28 days), never mixed.
- Story-level comparisons have more points (three to five stories an episode), but six tones over 40 stories is
  still thin, and the report says so.

### 6.6 Cost and quotas

- **The reads are free.** The analytics APIs charge nothing. Their query limits are their own, separate from the
  Data API's 10,000 daily units that uploads draw on.
- **Volume.** About 5 queries per video per pull, 4 pulls per video: about 20 queries over a video's life. At four
  episodes a month that is under 100 queries a month, plus one daily reach-report download per channel.
- **Storage.** A few kilobytes a pull.
- **Running.** A loop like the Publisher's: one channel at a time, waiting out a quota or a limit with the
  Publisher's `classify` (a QUOTA error waits 6 hours, as uploads do), and a revoked sign-in marks the connection for
  reconnecting.
- **No paid call is needed.** Dips, holds and insights are computed by code and written in fixed sentences. An
  optional plain-words summary per video, from a model, would cost about $0.05 through the ledger. It is off by
  default.

---

## 7. Guardrails

| Guardrail | How it is enforced | How it is tested |
|---|---|---|
| **Versioned** | Rules and profile values: guide versions, immutable (`nextVersion`). Judge changes: overlays (`+cal.<n>`). Examples: versioned rows and a set version in every prompt record | Each change makes exactly one new version; the prompt and judgement records name it |
| **Reversible** | Undo makes a new version that restores the previous one (guide versions are never edited); an overlay is RETIRED and the previous made ACTIVE; an example is RETIRED | Undo restores the exact previous content |
| **Shown to the owner** | Every change is a proposal on the "suggested changes" card; `learning_proposals` holds each one with its status; nothing writes a guide version, an overlay or an APPROVED example except the owner's Accept | No code path writes them without an owner decision record |
| **Traceable** | Each proposal stores the ids of its evidence: decision records, analytics rows, the held-out result. "Why?" shows them in words | Every ACTIVE change resolves to its evidence |
| **Never crosses an approval boundary** | A closed list of what a proposal may change (§5.4). Never: the brand, budget caps (`production.videoCapUsd`, `episodeCapUsd`, the deployment ceilings), publishing (privacy, schedule, Gate 2), the autonomy level | A test tries every path outside the list |
| **Evidence and honesty only tighten** | Bars on evidence, honesty, rights and pays-off criteria can only go up; the hard failures and the commissioning floors cannot be loosened; the evidence rules (D15, D16) are code, not learnable | A proposal that loosens one is never made |
| **No training on its own unapproved output** | Examples come only from work a person approved, with a reason (D93). The Judge's approvals (`decided_by 'judge'`) are never evidence. Mock and rehearsal records are excluded (`mock`) | An unapproved or Judge-only artifact is never retrieved |
| **Pinned work stays pinned** | Projects keep their guide version; episodes keep their snapshot | A change made during an episode does not reach it |
| **Bounded** | One step per proposal; at most 3 proposals on the card at once; examples capped per prompt | — |
| **Off switch** | `LEARNING_PROPOSALS_ENABLED`, off until Phase 1 ships. Capture runs regardless | With it off, no proposal is made |

---

## 8. The owner's touchpoints

All phone-first: one tap, at most one line, never a form. Learning cards on Home come after every production card
(gates, holds, failures) and can be put away for 30 days with "Not now".

| Phase | When | What the owner sees | Taps |
|---|---|---|---|
| 0 | After a decision | "Why? (optional)" with 3 or 4 chips | 0 or 1 |
| 0 | On a sample; on Watch and approve | A one-line notes box | Optional |
| 1 | Any time | Channel → Learning: "The Judge and you", read only | — |
| 1 | When a better Judge version qualifies | "The Judge can match you better …" [Accept] [Not now] | 1 |
| 1 | When a check would spend beyond the allowance | "Check it on 10 of your past decisions? About $1.80" | 1 |
| 2 | After a Gate 2 approve | "Keep 3 lines as examples?" [Keep] with chips | 0 to 3 |
| 2 | When notes recur | "Suggested rule changes" [Add rule] [Edit] [No] | 1 each |
| 3 | On each published episode | "How it did": four numbers, the retention curve with story bands, the dips named | — |
| 3 | When an insight qualifies | The same suggested-changes card | 1 |

---

## 9. Phasing

| Phase | What ships | Rough size | The owner's part, in plain words | How to test it |
|---|---|---|---|---|
| **0. Capture** (right after the pilot) | The `owner_decisions` table (one migration); `captureDecision` in every decision path (§3.2); the reconciler and the backfill, the pilot included; decision ids in route responses; the "Why?" row on the Gate 1, hold, names, Gate 2 and title cards; the sample's notes box and the "Note for next time" | **M**, about 4 to 5 days | After you decide something, you may tap one word to say why. You never have to | Each path writes exactly one record with the right judgement (unit and integration tests); a retried request writes nothing twice; the pilot rehearsal (`scripts/rehearsal/`) run end to end writes the expected records, all marked mock; the backfill rebuilds the same records from the rows alone; Playwright at 390 px: the row never blocks and never appears twice |
| **1. The Judge's agreement report** | Agreement by gate and criterion; the held-out split; replay; calibration example candidates; `judge_calibrations` and `+cal.<n>`; the Learning section; the proposal card; the learning allowance | **M**, about 1 week | You can see how often the Judge agrees with you. When a change would make it agree more, you get one card to accept or not | Replay of every stored judgement reproduces its verdict; synthetic decision sets give the expected proposals and no others; a proposal that lowers held-out agreement is never offered; evidence and honesty bars are never lowered; no overlay gives today's rubric byte for byte |
| **2. Suggested rules and examples** | `craft_examples`; house candidates after Gate 2; edits as before-and-after pairs; the suggested-rules card; retiring a rule; writing rules in the script writers' prompts; examples in the storyboard and choreography prompts; the brand screen | **L**, about 2 weeks | After you approve an episode, you may keep a few lines as examples. When the same note comes up three times, you get a suggested rule to add, edit or turn down | Prompts byte-identical without examples (golden tests); retrieval deterministic; an unapproved or Judge-only artifact is never retrieved; the brand screen refuses brand rules; a cluster under the threshold proposes nothing; Add makes exactly one guide version |
| **3. YouTube analytics** (turns on at episode 2) | Client methods; the pull loop at 2, 7, 28 and 90 days; `video_analytics`; the mapping; "How it did" on Published; insights; proposals after N | **L**, about 2 weeks | Each public episode shows how it did and where viewers left. Ideas from it come to you as suggestions, and only once there are enough videos | Recorded API answers as fixtures (no network in tests); mapping tests on synthetic manifests (a dip at 7:30 names S2, its shots and lines); no proposal under N; quota and sign-in errors handled as the Publisher's; one free live read on the real channel after episode 2 |

Phases 0 and 1 can be built back to back. Phase 1's proposals will be rare until about 10 episodes have run; its
report is useful from the first.

---

## 10. Data model (all additive)

| Change | Phase | Migration |
|---|---|---|
| `owner_decisions` | 0 | New table |
| `judge_calibrations` (overlays) and `calibration_examples` | 1 | New tables |
| `learning_proposals` (the suggested-changes card for all phases: kind, payload, evidence ids, status, decided by and when, the resulting version) | 1 | New table |
| `craft_examples` | 2 | New table |
| `video_analytics` | 3 | New table |
| `GUIDE_RULE_SOURCES` += `suggested` | 2 | None (JSON) |
| `review_notes.target_kind` += `sample`, `episode` | 0 | None (string) |
| The people share and the pronunciation confidence as channel settings | 1 | None (profile JSON) |
| `modules/learning`: agreement, replay, clustering, mapping, statistics, the loops | 0 to 3 | — |

Nothing existing is dropped, renamed or rewritten. Dips and holds are derived on read from `video_analytics` and the
cut's manifest, never stored.

---

## 11. Risks and open questions

| Risk | What this design does |
|---|---|
| Too few decisions to learn from for months | The report says so plainly; proposals wait for their thresholds |
| The owner's taste and the audience disagree | Both are shown; nothing is proposed against the owner's recorded decisions |
| Optimising retention pushes towards hype | Say What?'s "never" list, the pays-off check and the hard failures are not learnable and only tighten |
| The Judge and the creators share blind spots (ANTHOLOGY_EPISODES.md §13) | Calibration examples come from the owner, an independent signal |
| Mock and rehearsal data contaminate learning | The `mock` flag; such records are kept and never used |
| Prompts grow | Examples are capped per prompt and fit the digest's budget |
| Impressions and click-through may not be available through the API | Confirm when building; the owner can type the two numbers |
| A replayed verdict is not the real one | Every replayed proposal is confirmed on the held-out set before it is offered |

**For the owner to decide** (each has a default, so nothing waits on it):

1. Is a one-tap "Why?" after decisions welcome, with the limits in §3.4? Default: yes.
2. The learning allowance for re-judging checks. Default: $0, which asks each time.
3. N for analytics: 6 public episodes for suggestions on pitching, titles and pacing; 10 for the Judge and
   commissioning. Default: as stated.
4. May the Reporting API be enabled in the Google app, for impressions and click-through? Default: ask when Phase 3
   is built.
5. May the pilot's backfilled decisions be used for learning? Default: yes for the owner's decisions; the pilot has
   no analytics.
