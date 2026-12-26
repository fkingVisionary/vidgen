# Say What? anthology episodes: design v2

| | |
|---|---|
| Date | 2026-12-03 |
| Status | Design v2. It was revised after an independent critique; Appendix A lists each point and what changed. Nothing in this document is implemented. |
| Base | `/home/user/vidgen` main at `41c7ffe`. Stage 2A is merged (`5718ecc`, review fixes `bb74b5f`; newest migration `20261209090000_channel_profiles`). This design reads `ChannelFormat`, `CommissioningProfile`, `formatOf()`, `productionMinutes()` and `ChannelProduction.videoCapUsd` from `packages/core/src/contracts/channel-profile.ts`, and `projects.channel_guide_id` and `projects.format` from the schema. |
| Prerequisites | **Stage 2B items 1, 2, 4, 5, 6, 8 and 10 and Stage 3 items 1–4 must be merged before work packages A5, A6 and B5 start** (§0.1). This design consumes them and does not re-implement them. |
| Decisions it implements | SW-003 (a story is a project; an episode composes stories), SW-004 (themed anthologies), SW-005 (honest-curiosity packaging), SW-008 (no narration without the approved voice), SW-009 (render per segment, assemble with FFmpeg) |
| Mandate | §5 format, §7 commissioning, §8 script, §11 render and QA, §12 catalogue, §13 packages, §14 engineering standards, §16 first milestone, §18 priority constraints |
| Scope | The smallest system that delivers the §16 first milestone with the five-story anthology. Compilations are not built, but the data model is ready for them (§2.14). Resumable and chunked uploads, caption upload and multipart storage are left to plan Stage 5. |

Conventions: **ESTIMATE** marks a number derived from rate cards, token counts or scaled live runs that has not been measured for this format. `file:line` references are to `/home/user/vidgen` main at `41c7ffe`.

---

## 0. Summary

1. **Every story is an ordinary project** (`projects.kind = EPISODE_STORY`, `format = 'ANTHOLOGY'`, 4–7 min from the format). It runs the existing chain unchanged: RESEARCH → STORY_MINING → STORY_ARCHITECTURE → SCRIPT → VOICE → VISUAL_PLAN → ANIMATION_RENDER. Through Stage 2B, it reads its research config, story limits, framing, voice, visual policy, render style and budget from the channel profile. Its Judge-passed render becomes one **segment** of the episode. That render is an **episode-member variant**: no title card and no burned-in captions (§6.5).
2. **Every episode has one frame project** (`projects.kind = EPISODE_FRAME`). It exists because a job, a ProjectEvent, a Judgement, a Script, a VoiceRun, a VideoPackage and a Publication all need a `project_id` (`jobs.project_id` is NOT NULL, `schema.prisma:741`). The frame project hosts the episode's own jobs and the connective script. That script runs through the **existing SCRIPT job, SCRIPT gate and VOICE stage**, via a small kind-aware path in core and ProjectService (§1.6, work package A2).
3. **A new `EpisodeDirector`** drives `episodes.status`. It runs only where the job runner runs, holds a lease on the episode row, and **derives every decision from durable facts** on every advance: Judgements, approvals, jobs, voice assemblies and renders (§1.9). Callbacks only shorten latency. The Director is the only automated writer of the commissioning ledger (the owner's Gate 1 strikes and retirements are the other writers), and every ledger write has an idempotency key. The per-project `Autopilot` gets a cross-process lease per project (§1.8).
4. **The Judge gains three gates.**
   - `COMMISSION` scores each story after its research on the channel's six criteria, with integer floors. Code computes the band and the verdict, and at L1 only the STRONG band commissions.
   - `EPISODE` judges the running order.
   - `EPISODE_FINAL` judges the cut and its package. Its digest is built from the connective script and per-story summaries, so it fits the digest limit.

   **The owner decides Gate 1** (the theme) and **Gate 2** (the finished episode).

   **The opening** (SW-033): a format whose COLD_OPEN has `style: 'TITLE_FLASH'` (Say What? since SW-033) opens on a 3–5 s title flash that reads the episode's title, the theme Gate 1 approved, then a 15–25 s intro that names no story, then straight into story 1. The episode is published under the title it opens on (§7.2a, §10.1a). A format without the style opens on the teaser cold open described below.
5. **Runtime is controlled twice.** The first check uses script estimates at ORDERING; when the estimate is near the floor, a standby sixth story is commissioned. The second uses **measured narration** once every story is narrated, before any storyboard or render money is spent (§5.2, §5.6).
6. **Media work is deterministic code** (§14). There is one caption policy: sidecar SRT and VTT built from word timings. Nothing is burned in.
7. **QA is independent.** The ffmpeg and code checks are the blocking gate. A vision review runs on `QA_MODEL` on top of them; that model must differ from `AI_MODEL`, and startup refuses the configuration otherwise (§9.2).
8. **Changes are additive only**: 2 migrations, 6 new tables, new enum values and new nullable columns.
9. **Cost** (ESTIMATE, recomputed with thinking tokens and scaled from the live runs in `docs/STATUS.md`):
   - **$12.40 per story**, **≈ $69 per five-story episode**, and **≈ $76 typical** with send-backs.
   - Caps: **$16 per story** (the expected cost plus the costliest single send-back), and an **episode cap that bounds every commitment**. The recommended episode cap is $110, which leaves room for a sixth story and two rejected candidates.
   - Option A's $60 is below the expected cost, so §13.1 puts the owner decision again.
10. **Wall-clock time** (ESTIMATE): ≈ 5 h per episode at `WORKER_CONCURRENCY=3` on 4 vCPU, ≈ 9 h at the default of 1. Story renders take ≈ 2.3 h of it and run one at a time (§6.7).

### 0.1 Prerequisites (consumed, not rebuilt)

| Item (`docs/IMPLEMENTATION_PLAN.md`) | What the anthology needs from it | Acceptance the anthology relies on |
|---|---|---|
| 2B #1: research from the profile and the format | Focus areas from `editorial.researchFocusAreas` (today `DEFAULT_FOCUS_AREAS`, `modules/research/src/stage.ts:178`). A research config per format: for a 4–7 min story, the values in §4.1. The resolved config recorded in the dossier's provenance. | `metadata.editorialBrief` stays out of the read cache key (`stage.ts:803`), so a more-research round re-reads only new sources (§4.2). |
| 2B #2: story limits and framing by format | `storyLimitsFor(format)`, and `selectionProblem(count, limits)` with every caller passing the project's limits | Every `selectionProblem` caller converted: `modules/judge/src/artifacts.ts:107`, `modules/judge/src/autopilot.ts:335`, `packages/pipeline/src/project-service.ts:724`, `modules/story/src/angles-stage.ts:73`, `architecture-stage.ts:145`, `apps/api/src/story-views.ts:166,376,482`. Every direct `STORY_LIMITS` reader converted too: `modules/story/src/config.ts:24`, `mining.ts:420`, `prompts.ts:160`, `quality.ts:50`, `packages/core/src/story.ts:125`. The API schema's `.max(STORY_LIMITS.selection.max)` (`contracts/api.ts:144`) stays the outer bound. |
| 2B #4: voice CHANNEL resolution with `requireExplicit` | No narration without the channel's approved voice (SW-008) | The frame and every story narrate with the channel's voice |
| 2B #5: storyboard visual profile per channel, plus the illustrated preset | Say What? storyboards plan illustrated shots | `say-what/illustrated` is resolved from the profile |
| 2B #6: animation visual policy as parameters | Lighting, cel shading, presence, the costume rule and image settings come from the profile | The History & Economics snapshots are unchanged |
| 2B #8: budgets by channel and format | The Autopilot's cap per project is the pinned profile's `production.videoCapUsd`, with the env value as the platform ceiling. RESEARCH becomes a budget-checked `PaidStep`. | A Say What? story is held to $16 |
| 2B #10: render style and captions from the profile | `visual.render` replaces `CARTOON_RENDER_STYLE` (`modules/animation/src/stage/spec.ts:105`), and the spec builder gets a caption switch | The member variant (§6.5) turns captions off through that switch |
| Stage 3 #1: the Say What? seed | The anthology format; commissioning 20/20/20/15/15/10 with bands at 8.5/7.5; the illustrated look; voice `requireExplicit`; `production.videoCapUsd = 16`; `production.episodeCapUsd` (the owner's figure); the thumbnail profile | The e2e fixture (§12.4) is this seed with a short test format |
| Stage 3 #2–#4: brand asset registry, fonts, mascot import | The vector mascot master, the six expressions and the five poses as channel assets; Bebas Neue and Montserrat in the image | B3's rig loads them; nothing is generated |

Three more 2B items relate to this design:
- **2B #7** (the commissioning scorer and the COMMISSION gate) *is* work package A3 here, so it is one item, not two.
- **2B #3** (the Say What? script style: first person only in framing, no invented dialogue) is needed before the live run (§12.4), but not before building.
- **2B #9** (publishing metadata from the profile) is likewise needed before the live run, but not before building.

A1–A4 and B1–B4 need none of these, so they run in parallel with Stage 2B (§12.1).

The §16 step "Plan and generate illustrated visual sequences" is delivered by 2B #5, #6 and #10 together with the Stage 3 seed. This design adds only the member render variant (B5) and the presenter segments (B3). The e2e test asserts that the run used the profile's research focus areas, voice, visual profile and render style (§12.4).

---

## 1. Overview and end-to-end flow (L1)

### 1.1 Actors

| Actor | What it is | Decides | Code |
|---|---|---|---|
| Owner | The person | **Gate 1**: approve or deny the theme, and optionally strike candidates. **Gate 2**: approve the finished episode, or reject it with a reason and a target. Escalations. The episode budget. | Inbox (`apps/web/src/pages/InboxPage.tsx`), `/api/episodes/*` |
| Pitch writer | The Ideas agent role (`IDEAS_MODEL`), as an `EPISODE_PITCH` job | Nothing: it proposes a theme and 6–8 candidates with **estimated** scores | new `modules/judge/src/episodes/pitch.ts` |
| Judge | Independent reviewer (`JUDGE_MODEL`). It sees artifacts and evidence, never the creators' reasoning or self-scores. | COMMISSION, the existing story gates, EPISODE, SCRIPT (frame), ANIMATION, EPISODE_FINAL | `modules/judge/src/judge.ts`, `rubrics.ts`, `verdict.ts`, `artifacts.ts` |
| QA reviewer | The vision review inside `EPISODE_QA`, on `QA_MODEL` (must differ from `AI_MODEL`) | Findings only; the code checks decide what blocks | new `modules/episode-media/src/vision-review.ts` |
| Autopilot | Per-project driver (existing), now leased per project across processes | Starts the next paid step, applies the Judge's verdict, and enforces send-back limits and the project's cap | `modules/judge/src/autopilot.ts` |
| EpisodeDirector | Per-episode driver (new). Runs only where the job runner runs. | Commissioning, replacements, the running order, the runtime checkpoints, budget commitments, the frame lane, cuts, QA, packaging, FINAL, and Gate 2 routing. It is the only automated writer of the ledger. | new `modules/judge/src/episodes/director.ts` |
| Workers | `JobRunner` over the `jobs` table (`SELECT … FOR UPDATE SKIP LOCKED`) | Run every job, with heartbeat, retries, checkpoints and `onJobSettled` | `packages/pipeline/src/runner.ts`, `queue.ts` |
| Packager, Publisher | Existing studio services, extended | Titles, description, chapters, thumbnails; the upload after Gate 2 | `modules/judge/src/packaging.ts`, `publisher.ts` |

### 1.2 End-to-end flow

```
 IdeasScheduler tick: a channel whose guide's defaultFormat is ANTHOLOGY gets EpisodeService.ensurePitched(), never single-film ideas
   └─ tx: Episode(PITCHING, caps snapshotted) + frame Project(EPISODE_FRAME, IDEA)
          (a partial unique index allows one PITCHING|PITCHED episode per channel); next advance: Job EPISODE_PITCH
 EPISODE_PITCH ── model: theme + 6–8 candidates ── code: storyKey, probe, resurfacing guard, rank, variety  →  PITCHED
 ═══ GATE 1 (owner): approve theme [strike candidates]  /  deny with reason → DENIED (frame archived)
 Director COMMISSIONING
   for each open slot (if the episode can commit another story cap, §11.2):
       tx: story Project(EPISODE_STORY, IDEA, pinned to the episode's guide version) + candidate.project_id
   next advance: RESEARCH job (2B #1 story preset, ceiling $4.50)
       research FAILED with a quality failure → Director: REJECTED "The evidence is insufficient", archived, replacement (no owner escalation)
   RESEARCH_REVIEW → Autopilot gate COMMISSION (the Judge scores; code decides the band, floors and verdict)
       PASS (STRONG, floors met) → RESEARCH approved by the Judge → RESEARCH_COMPLETE
       SEND_BACK (resolvable, once) → brief into metadata.editorialBrief → RESEARCH again (old sources come from the cache)
       REJECT → project archived
   Director reconciles every candidate from the Judgement and the project state → ledger rows (idempotent keys) → replacements
 Director SCRIPTING: each story runs mining → STORY_SELECTION → architecture → STORY → SCRIPT → SCRIPT gate; it holds at SCRIPT_APPROVED
 Director ORDERING: proposeRunningOrder() (code) + estimated runtime (+ a standby sixth story near the floor) → Judge EPISODE
 Director NARRATING: holds released → VOICE (+ pronunciation pass) → VOICE gate → each story holds at VOICE_COMPLETE
   measured runtime checkpoint: in the window → PRODUCING; short → standby promoted or sixth story; long → drop or tighten
 Director PRODUCING  (two lanes)
   stories: VISUAL_PLAN → STORYBOARD gate → ANIMATION_RENDER (member variant; one render per episode at a time) → ANIMATION gate
            PASS → segment RENDERED + catalogue_stories row (the Director derives both)
   frame:   FRAME_START → SCRIPT (episode writer) → SCRIPT gate (episode-script.3) → VOICE → VOICE gate → VOICE_COMPLETE
   every story segment RENDERED and the frame at VOICE_COMPLETE → EPISODE_FRAME_RENDER (COLD_OPEN, INTRO, T1…, CONCLUSION)
 Director ASSEMBLING → EpisodeCut v(k) → EPISODE_ASSEMBLE (one idempotent job, keyed on the manifest hash) → master MP4 + SRT + VTT + chapters
 Director QA → EPISODE_QA (ffmpeg and code checks + vision review) → package (titles, thumbnails, payoff check)
           → Judge EPISODE_FINAL on the cut and its package
               PASS → AWAITING_APPROVAL ; SEND_BACK (≤ 1) → fix route (§9.5) → new cut ; ESCALATE → Gate 2 with the faults listed
 ═══ GATE 2 (owner): approve → Publisher.approveEpisode → Publication → upload (existing path, streamed body) → PUBLISHED
                     reject with reason + target → fix route → new cut → QA → package → FINAL → Gate 2
```

### 1.3 Episode state machine (`episodes.status`)

| Status | Entered when | Director does | Leaves to |
|---|---|---|---|
| `PITCHING` | `EpisodeService.pitch()` | Waits for `EPISODE_PITCH`. If it fails 3 times, escalates. | `PITCHED`, `CANCELLED` |
| `PITCHED` | The pitch job succeeded | Nothing: this is Gate 1 | `COMMISSIONING` (owner approves), `DENIED` |
| `DENIED` | The owner denied (reason stored) | Archives the frame project | terminal |
| `COMMISSIONING` | Gate 1 approved | Commissions open slots within the budget. Reconciles COMMISSION outcomes and research failures. Makes replacements and repitches. Escalates when the bounds or the budget are exhausted. | `SCRIPTING` when every slot holds an ACCEPTED candidate |
| `SCRIPTING` | Slots filled | Reconciles late rejections (the format's runtime floors at STORY and SCRIPT) and replaces them | `ORDERING` when every slot story is `SCRIPT_APPROVED` |
| `ORDERING` | All slot scripts approved | Running order and estimated runtime (§5.2); commissions a standby near the floor; then the Judge's EPISODE gate | `NARRATING`, `COMMISSIONING` (a sixth story, or a replacement for a dropped story), held (escalated) |
| `NARRATING` | EPISODE gate PASS | Releases the `SCRIPT_APPROVED` holds of the slot stories. Raises the pronunciation card if one is needed (§6.6). Runs the measured runtime checkpoint (§5.6). | `PRODUCING` (in window, or a story dropped); `ORDERING` (standby promoted); `COMMISSIONING` (a sixth story); stays `NARRATING` while a tightened story is re-scripted and re-narrated |
| `PRODUCING` | Checkpoint passed | Releases the `VOICE_COMPLETE` holds. Starts the frame (`generateFrameScript`). Ensures `EPISODE_FRAME_RENDER` once every story segment is RENDERED and the frame is `VOICE_COMPLETE`. | `ASSEMBLING` when every segment of the order is `RENDERED` |
| `ASSEMBLING` | All segments rendered | Creates `EpisodeCut` vN, or reuses a READY or ASSEMBLING cut with the same manifest hash, and ensures `EPISODE_ASSEMBLE` | `QA` |
| `QA` | Cut `READY` | Ensures `EPISODE_QA`, packages the cut, then gets the Judge's EPISODE_FINAL verdict on cut and package | `AWAITING_APPROVAL` (PASS or ESCALATE); `PRODUCING` (SEND_BACK with a segment target); `ASSEMBLING` (ASSEMBLY or PACKAGE target) |
| `AWAITING_APPROVAL` | FINAL PASS or ESCALATE | Nothing: this is Gate 2 | `APPROVED`; `PRODUCING` or `ASSEMBLING` (owner rejects with a target, routed as in §9.5); `REJECTED` (owner rejects the whole episode) |
| `APPROVED` | Gate 2 approved | `Publisher.approveEpisode` created the Publication | `PUBLISHED` |
| `PUBLISHED` | The Publication is `PUBLISHED` | Freezes the final cost report into `episodes.settings.finalCost` | terminal |
| `REJECTED`, `CANCELLED` | Owner | Archives the member projects that are not in the catalogue | terminal |

An escalation never changes the status. It sets `episodes.hold_reason` and records an `EPISODE_ESCALATED` ProjectEvent with an Inbox item on the frame project. The Director then does nothing more until the owner clears the hold, with `POST /api/episodes/:id/resume` or the decision the item asks for. This is the contract the Autopilot's `escalate()` has for projects (`autopilot.ts:614`).

### 1.4 Every job and service call

| Step | Runs as | On project | Input → output | Idempotency key |
|---|---|---|---|---|
| Pitch | Job `EPISODE_PITCH` (new; artifact side job) | frame | `{episodeId, mode: 'INITIAL'\|'TOP_UP', want}` → `episode_candidates` rows, theme fields | `(episode_id, candidate_key)` unique; a re-run upserts |
| Commission a candidate | `EpisodeDirector.commission()`: one transaction through `ProjectService.createProject(…, tx)` | creates the story | candidate → Project (IDEA, pinned) + LanguageVersion; `candidate.project_id` | `episode_candidates.project_id` unique, set in the same transaction |
| Research | Job `RESEARCH` (existing), ensured by the next advance | story | topic, brief → dossier vN | no QUEUED or RUNNING RESEARCH job on the project (checked first); existing checkpoint |
| COMMISSION verdict | `Autopilot.atGate()` → `Judge.judge(…, 'COMMISSION')` with `CommissionOutput` → `decideCommission()` | story | dossier digest + profile → Judgement | a Judgement for `(project, COMMISSION, dossierId)` is reused |
| Ledger row | `EpisodeDirector` reconcile (§1.9) | — | Judgement, failed job or code check → `commissioning_decisions` row | `decision_key` unique (§2.7) |
| Mining … Script | Jobs `STORY_MINING`, `STORY_ARCHITECTURE`, `SCRIPT` (existing) | story | the format's limits (2B #2) | existing |
| Running order | `EpisodeDirector` (code) + `Judge.judge(…, 'EPISODE')` | frame | stories → `episode_segments` (orderVersion n) + Judgement | `(episode_id, order_version, segment_key)` unique; Judgement per `(frame, EPISODE, artifactId = episodeId, artifactVersion = orderVersion)` |
| Frame script | `ProjectService.generateFrameScript()` → Job `SCRIPT` with `input.episodeFrame` | frame | running order + story scripts + claims → Script vN (FRAMING blocks) | the existing `(project_id, version)` unique |
| Narration | Job `VOICE` (existing), after the pronunciation pass | story, frame | approved script → takes → assembly | existing |
| Storyboard, render | Jobs `VISUAL_PLAN`, `ANIMATION_RENDER` (existing; the render is the member variant) | story | unchanged inputs | existing |
| Frame render | Job `EPISODE_FRAME_RENDER` (new; artifact side job) | frame | frame voice assembly + story renders → connective segment MP4s | per segment: `episode_segments.input_hash` |
| Assembly | Job `EPISODE_ASSEMBLE` (new; artifact side job) | frame | `{cutId}` → master MP4, SRT, VTT, chapters | `episode_cuts.manifest_hash`; the final write is conditional on `assemble_job_id = <this job>` |
| QA | Job `EPISODE_QA` (new; artifact side job) | frame | `{cutId}` → `qa_reports` row (`episode_cut_id`) | one QaReport per `(cut, qa_version)` |
| Packaging | `Packager.packageEpisode(episodeId, cutId)` | frame | cut → `video_packages` row | `video_packages.episode_cut_id` (the newest per cut is reused) |
| FINAL verdict | `EpisodeDirector` → `Judge.judge(…, 'EPISODE_FINAL')` | frame | cut + QaReport + package → Judgement | Judgement per `(EPISODE_FINAL, artifactId = cutId)` |
| Gate 2 | `EpisodeService.decideFinal()` | frame | owner → `approvals` row (`FINAL_VIDEO`, `episode_cut_id`) | one decision per cut (a second one is a 409) |
| Publish | `Publisher.approveEpisode()` + `tick()` (existing loop) | frame | cut + package → `publications` row → upload | the existing open-publication check, keyed on `episode_cut_id` |

The new job types are added to `ARTIFACT_SIDE_JOBS` (`packages/core/src/pipeline.ts:188`), so `resolveEnqueue()` allows them in any frame status and they never move it.

Two queue behaviours matter here:
- A frame transition cancels every QUEUED job of an older `phaseSeq`, side jobs included (`project-service.ts:956-960`).
- `insertJob` refuses a duplicate only within one `phaseSeq` (`:977`).

The Director therefore starts jobs through `ensureJob(frame, type, input)`. It looks for a QUEUED or RUNNING job of that type for the same `cutId` or `orderVersion`, **whatever its phaseSeq**, and enqueues one only when there is none. A CANCELLED job is simply ensured again on the next advance. `EPISODE_FRAME_RENDER` renders every connective segment in one job, one after another (§7.9).

### 1.5 Story project path (`kind = EPISODE_STORY`)

The phase machine (`STATUS_DEFINITIONS`) is unchanged. Only the Autopilot's behaviour depends on the kind:

| Status | FILM today | EPISODE_STORY |
|---|---|---|
| `IDEA` | A person or an approved idea starts research | The Director ensures `RESEARCH` |
| `FAILED` from `RESEARCHING` | The Autopilot escalates | **The Director decides.** A research quality failure (quality gate, thin plan, too few sources, no evidence, or the cost ceiling; §3.2) becomes REJECTED, the project is archived, and a replacement is commissioned. Any other failure escalates as today. |
| `RESEARCH_REVIEW` | Gate `RESEARCH`: the person's, unless the project came from an approved idea (`fromApprovedIdea`, `autopilot.ts:461`) | Gate **`COMMISSION`**: the Judge's (Gate 1 approved the theme) |
| `SCRIPT_APPROVED` | `startNarration` | **Hold** while `episodes.status ∈ {COMMISSIONING, SCRIPTING, ORDERING}`, or while the story is an unpromoted standby. No escalation. Then `startNarration`. |
| VOICE plan blocked by names | Escalates (KI-73) | Pronunciation pass first (§6.6). Names it leaves go into one owner card per episode. |
| `VOICE_COMPLETE` | `startStoryboard` | **Hold** until `episodes.status = PRODUCING` (after the measured checkpoint), then `startStoryboard` |
| `STORYBOARD_APPROVED` with no render | `startRender` | **Hold** while another member story of the episode has an `ANIMATION_RENDER` QUEUED or RUNNING, then `startRender` (member variant) |
| Render `SUCCEEDED` | `judgeRender`. On PASS: `packager.package()` and "ready for you (Gate 2)". | `judgeRender`. On PASS: **no packaging and no Gate 2**. It records APPROVED ("story segment ready") and nudges the Director. |
| Budget | `STUDIO_MAX_VIDEO_COST_USD` per project | The profile's `videoCapUsd` (2B #8) plus the Director's fix grants (§11.2) |
| Archived (`projects.archived_at` set) | n/a | `step()` returns false at once |

The story's end state is therefore `STORYBOARD_APPROVED` with a Judge-passed `AnimationRender`. That is where the main path already ends today (`main-path-ends-at-storyboard-approved`), so no project status is added.

### 1.6 Frame project path (`kind = EPISODE_FRAME`; work package A2)

`IDEA` ─(FRAME_START: `ProjectService.generateFrameScript`)→ `SCRIPT_DRAFT` ─(SCRIPT job, episode writer)→ `SCRIPT_REVIEW` ─(Judge SCRIPT gate, rubric `episode-script.3`)→ `SCRIPT_APPROVED` ─(Autopilot `startNarration`)→ `VOICE_GENERATING` → `VOICE_REVIEW` ─(pronunciation pass, `approvePassingTakes`)→ `VOICE_COMPLETE`. The project stops there. The artifact side jobs run beside the status.

Today's code refuses this path in four places. A2 changes exactly these:

1. **Enqueue and transition.** `resolveEnqueue(status, type)` (`pipeline.ts:323`) knows no project kind, and IDEA's `next` is RESEARCHING. A2 makes these changes:
   - `resolveEnqueue(status, type, ctx?: {projectKind})`: for `EPISODE_FRAME` at IDEA, a SCRIPT job enters `SCRIPT_DRAFT`.
   - `TransitionContext` (`pipeline.ts:243`) gains `projectKind`, and `getTransitionKind(IDEA, SCRIPT_DRAFT, {projectKind: 'EPISODE_FRAME'})` returns `START`.
   - `ProjectService.transition()` (`:944`) and `enqueueJob()` (`:149`) pass `project.kind`.

   FILM is untouched, because every new branch requires `projectKind === 'EPISODE_FRAME'`.
2. **Script statuses.** `scriptJob()` (`:498`) accepts only STORY_APPROVED, SCRIPT_DRAFT, SCRIPT_REVIEW and SCRIPT_APPROVED. For `EPISODE_FRAME`, A2 also accepts IDEA (START) and VOICE_COMPLETE (REWIND: the word-fix route after narration, §9.5).
3. **The architecture requirement.** `generateScript` and `reviseScript` call `requireApprovedArchitecture` (`:405`, `:418`) and compare `base.storyId` with it. A2 makes these changes:
   - A new `generateFrameScript(projectId, {episodeId, orderVersion, notes?}, actor)` uses a frame prepare step: no architecture, and `input.episodeFrame` is set.
   - `reviseScript` skips the architecture and `storyId` checks when `project.kind === 'EPISODE_FRAME'`, and copies `episodeFrame` from the base version's `content.episode`.
   - `refineScript` and `narrateScript` refuse frame projects (409).
4. **Section addressing.** Three paths address script sections by number:
   - `reviseScript` takes numeric `sections` (the scenes' `sequenceNumber`);
   - the Autopilot's SCRIPT send-back uses `sectionsOf()` (`autopilot.ts:108`), which is numeric;
   - the SCRIPT digest orders blocks by a numeric key prefix (`artifacts.ts:139`).

   The frame script therefore stores each part as a Scene whose `sequenceNumber` runs 1…N in playback order (`COLD_OPEN` = 1, `INTRO` = 2, `T1` = 3, …, `CONCLUSION` = N). Its `sceneKey` is the segment key, and its blocks are keyed `<sequenceNumber>.<n>`. The mapping is kept in `Script.content.episode.parts = [{seq, key}]`. Revision, send-back and the digest then work unchanged, and the frame rubric asks the Judge to name fixes by section number.

In addition, `createProject` (`:119`) takes `extra.kind`, `extra.episodeId`, `channelId`, `channelGuideId` and `format` at insert, plus an optional `tx`. That avoids the nested `$transaction` (`:125`). A frame project is inserted without `episodeId`, because the episode and its frame point at each other and neither key is deferrable: in one transaction, the frame (`episode_id` null), then the episode, then the frame's `episode_id` (§3.1). A story project is inserted with its `episodeId`, because its episode already exists (§6.1). At `VOICE_COMPLETE`, the Autopilot nudges the Director for frame projects instead of calling `startStoryboard`.

### 1.7 Triggers

- **Job settled.** `JobRunner.onJobSettled(job)` (`container.ts:222`) already nudges `autopilot.advance(projectId)`. It also calls `director.nudge(project.episodeId)` when the project has an `episode_id`.
- **Sweep.** `EpisodeDirector.sweep()` runs every 60 seconds, **only where the job runner runs**: in `apps/api/src/server.ts:42` when `WORKER_ENABLED`, and in `apps/api/src/worker.ts`. It advances each episode that is not terminal and not held. It also calls `autopilot.advance(projectId, 'sweep')` for each non-archived member project with no QUEUED or RUNNING job. This gives story and frame projects a durable resume as well (gap `autopilot-durable-resume`).
- **API routes.** The routes that call `autopilot.advance` (`routes/projects.ts:72`, `routes/judge.ts:58,78`, `routes/storyboard.ts:112`) keep doing so. The per-project lease (§1.8) makes concurrent advances safe.
- **Owner decisions.** Gate 1, Gate 2 and resume call `director.nudge()`.

### 1.8 Durability, idempotency and concurrency

- **Episode lease.** `advance(episodeId)` claims the row with `UPDATE episodes SET lease_owner=$w, lease_until=now()+interval '300 seconds' WHERE id=$id AND (lease_until IS NULL OR lease_until < now()) RETURNING id`. No row means another process is advancing the episode. The lease is renewed before each action and released (`lease_until = NULL`) in `finally`. A crash leaves an expired lease, and the next sweep takes over.
- **Project lease (new; every project, FILM included).** `Autopilot.advance()` claims `projects.autopilot_lease_owner` and `autopilot_lease_until` with the same conditional UPDATE: 600 s, renewed before each step, released in `finally`.
  - A process that cannot claim the lease returns at once. The holder always looks once more before it releases, and the in-process `again` set stays.
  - This replaces the in-memory `running` map (`autopilot.ts:138`) as the guard across processes. Two processes therefore never make the same paid Judge call, record two approvals, or write two escalations.
  - **Why a lease rather than `pg_try_advisory_xact_lock`?** An advance holds its lock across Judge and voice calls that take minutes. An interactive Prisma transaction would pin a pool connection for that long for every project being advanced (five stories, the frame, any films), which would starve the job runner. A lease row needs no open transaction, and a crash frees it when it expires.
  - It delivers the "one advancer per project" part of plan Stage 5 #2.
- **Escalation dedupe.** `escalate()` (`autopilot.ts:614`) skips an escalation when any ESCALATED event with the same key exists since `statusChangedAt`, not only when the last event has it.
- **State, not memory.** Each Director `advance()` loads a snapshot and reconciles it (§1.9). It performs at most 8 actions, as `Autopilot.run` does (`autopilot.ts:180`). Every action is one of:
  - a DB write in one transaction;
  - an `ensureJob` (§1.4);
  - a Judge call whose Judgement is looked up first.

  A crash between a Judge call and its insert costs one repeated call (≈ $0.30) and nothing else.
- **Stale job writes.** The final writes of episode jobs are conditional on their job, for example `UPDATE episode_cuts … WHERE id=$cut AND assemble_job_id=$job AND status='ASSEMBLING'`. A stale run's write changes nothing. No handler lock guard is needed; `ctx.assertLockHeld` does not exist (plan Stage 5 #8).

### 1.9 Reconciliation from durable facts

The Director never depends on a callback. On every advance it derives the episode's state from what is stored:

| Durable fact | Derived state | What the Director writes (idempotent) |
|---|---|---|
| A story's newest COMMISSION Judgement for its newest dossier is PASS, and the project has an APPROVED `RESEARCH` approval | candidate ACCEPTED | ledger `commission:<judgementId>` (RESEARCH / ACCEPTED); candidate status, score and band |
| The newest COMMISSION Judgement is SEND_BACK, and the Autopilot recorded SENT_BACK for it | candidate RESEARCHING (more research) | ledger `commission:<judgementId>` (RESEARCH / MORE_RESEARCH) |
| The newest COMMISSION Judgement is REJECT | candidate REJECTED or RESERVE | ledger `commission:<judgementId>`; sets `archived_at` if the Autopilot has not done so yet |
| The story FAILED from RESEARCHING and its last RESEARCH job's error is a research quality failure (`RESEARCH_FAILURE_KINDS`, §3.2) | candidate REJECTED (resolvable) | ledger `research-failed:<jobId>`; `archived_at`; a replacement |
| A story's approved architecture or script estimate is below the format's floor (§3.6) | candidate REJECTED | ledger `runtime:<projectId>:<stage>:<version>`; `archived_at`; a replacement |
| The newest SUCCEEDED member render of the story's APPROVED storyboard has an ANIMATION Judgement PASS, and the Autopilot recorded APPROVED for it | segment RENDERED | the segment row; a `catalogue_stories` upsert keyed on the project |
| Every slot story has an APPROVED `VOICE` approval | the measured checkpoint can run | an `EPISODE_RUNTIME_CHECKED` event with the numbers (§5.6) |
| The approved frame script's `content.episode` (orderVersion, story script versions) differs from the current ones | frame stale | a frame revision (§7.3) |
| Cut row, QaReport, package, FINAL Judgement and `FINAL_VIDEO` approvals | cut and episode status | the cut's status and rejection fields |

The Autopilot is coupled to the Director only through `director.nudge(episodeId)` and the hold predicates (§6.4). A crash between an approval and a nudge therefore costs at most one sweep interval, and no outcome is ever lost.

---

## 2. Data model

All changes are additive: new enum values, new enums, new tables, and new nullable or defaulted columns. No existing row changes meaning. A FILM project reads and behaves exactly as before.

### 2.1 Migrations (additive only)

Folder names sort after the newest folder on main, `20261209090000_channel_profiles`, as DECISIONS.md:287 requires:

1. `20261210090000_anthology_enum_values`: only `ALTER TYPE … ADD VALUE` statements. They sit in their own migration because a value added inside a transaction cannot be used in the same transaction.
2. `20261210100000_anthology_episodes`: the new enums, new tables, new nullable or defaulted columns, and indexes. It also creates one partial unique index in raw SQL, because Prisma cannot express it:
   `CREATE UNIQUE INDEX episodes_one_open_pitch ON episodes (channel_id) WHERE status IN ('PITCHING','PITCHED');`
   The migration contains no `DROP`, no `RENAME`, no type change, and no `NOT NULL` without a default.

The test `packages/database/src/anthology-migration.int.test.ts` applies both migrations to a database seeded at `20261209090000`. It checks three things: every earlier row reads back unchanged, `prisma migrate diff` reports no drift (the partial index is declared in the schema as a comment and excluded from the diff by name), and the core and DB enums match (`enum-parity.test.ts`).

### 2.2 Enum values added to existing enums

```prisma
enum JobType {
  // … existing values unchanged …
  /// Artifact side job on an episode's frame project: the themed pitch (theme + 6–8 candidates).
  EPISODE_PITCH
  /// Artifact side job: renders the connective segments (cold open, intro, transitions, conclusion).
  EPISODE_FRAME_RENDER
  /// Artifact side job: normalises and joins the segments into the master, with captions and chapters.
  EPISODE_ASSEMBLE
  /// Artifact side job: independent final QA of one cut (detectors, coverage, vision review).
  EPISODE_QA
}

enum JudgeGate {
  // … existing …
  /// A story candidate after its research: the channel's commissioning criteria, hard failures, rights.
  COMMISSION
  /// An episode's running order, before narration.
  EPISODE
  /// The assembled episode and its package, before Gate 2.
  EPISODE_FINAL
}

enum JudgeVerdict {
  // … PASS, SEND_BACK, ESCALATE …
  /// Recorded only, never produced by a model: code decided the candidate is not commissioned
  /// (its ledger row says whether it is in reserve or rejected).
  REJECT
}
```

In `packages/core/src/contracts/judge.ts`:
- `MODEL_VERDICTS = ['PASS', 'SEND_BACK', 'ESCALATE']` is new.
- `JudgeOutput.verdict` (`:115`) switches from `JUDGE_VERDICTS` to `MODEL_VERDICTS`, which is the same set as today, so no existing prompt or output changes.
- `JUDGE_VERDICTS` (`:48`) becomes `[...MODEL_VERDICTS, 'REJECT']`, which keeps the enum-parity test green.

The COMMISSION gate's model output is a separate `CommissionOutput` schema with no verdict field at all (§3.2). REJECT therefore only ever comes from `decideCommission()`.

### 2.3 New enums

```prisma
enum ProjectKind {
  /// A standalone film (every project made before this migration).
  FILM
  /// One story of an anthology episode: the catalogue unit.
  EPISODE_STORY
  /// The project that hosts an episode's own jobs, connective script, narration, packages and publications.
  EPISODE_FRAME
}

enum EpisodeStatus {
  PITCHING
  PITCHED
  DENIED
  COMMISSIONING
  SCRIPTING
  ORDERING
  /// The running order passed; stories narrate and the measured runtime is checked (§5.6).
  NARRATING
  PRODUCING
  ASSEMBLING
  QA
  AWAITING_APPROVAL
  APPROVED
  PUBLISHED
  REJECTED
  CANCELLED
}

enum EpisodeCandidateStatus {
  /// In the pitch; not researched.
  PITCHED
  /// Its story project exists and is in research, or in more research.
  RESEARCHING
  /// Passed commissioning and holds a slot.
  ACCEPTED
  /// Passed commissioning as a sixth story held back for runtime (§5.2): scripted, not narrated.
  STANDBY
  /// Commissionable but not needed now (released standby, dropped from the order, or REVIEW band after more research).
  RESERVE
  /// Not commissioned (see its ledger rows).
  REJECTED
  /// Dropped at pitch time by the resurfacing guard or by the probe (the event could not be found).
  DROPPED
  /// Never researched: the episode filled without it (it may be pitched again; it was not rejected).
  UNUSED
}

enum CommissioningStage {
  PITCH
  RESEARCH
  STORY
  SCRIPT
  EPISODE
  FINAL
}

enum CommissioningOutcome {
  ACCEPTED
  MORE_RESEARCH
  RESERVE
  REJECTED
}

enum EpisodeSegmentRole {
  COLD_OPEN
  INTRO
  STORY
  TRANSITION
  CONCLUSION
}

enum EpisodeSegmentStatus {
  PLANNED
  RENDERED
  FAILED
  SUPERSEDED
}

/// A cut's lifecycle. QA, package and FINAL results are read from their own rows (qa_reports, video_packages,
/// judgements), never mirrored into the status.
enum EpisodeCutStatus {
  /// The EPISODE_ASSEMBLE job is making it.
  ASSEMBLING
  /// Master, captions and chapters exist; QA, packaging, FINAL and Gate 2 work on it.
  READY
  /// Sent back by QA or FINAL, or rejected at Gate 2 (rejected_by, reason, target).
  REJECTED
  /// Approved at Gate 2.
  APPROVED
  /// Assembly failed after its retries.
  FAILED
}
```

### 2.4 `Project`: new columns

```prisma
model Project {
  // … existing columns, including channelGuideId (:653) and format (:657) …
  /// FILM (default: every existing row), EPISODE_STORY or EPISODE_FRAME.
  kind                 ProjectKind @default(FILM)
  /// The episode the project was made for: a story's original episode association (§12), or the frame's episode.
  episodeId            String?     @map("episode_id") @db.Uuid
  /// Set when the project will never move again (a rejected candidate, a denied pitch's frame). Kept, never deleted.
  archivedAt           DateTime?   @map("archived_at") @db.Timestamptz(3)
  /// Autopilot lease (§1.8): one advancer per project across processes. Every kind, FILM included.
  autopilotLeaseOwner  String?     @map("autopilot_lease_owner")
  autopilotLeaseUntil  DateTime?   @map("autopilot_lease_until") @db.Timestamptz(3)

  episode    Episode?    @relation("EpisodeProjects", fields: [episodeId], references: [id], onDelete: SetNull)
  frameOf    Episode?    @relation("EpisodeFrame")

  @@index([episodeId])
  @@index([kind, archivedAt])
}
```

Story projects are created with `format = 'ANTHOLOGY'` and pinned to the episode's guide (`channel_guide_id = episodes.channel_guide_id`). Under Stage 2A's contract, a project with the ANTHOLOGY format is *one story*: `productionMinutes(formatOf(profile, 'ANTHOLOGY'))` returns `stories.minutesEach` (`packages/core/src/contracts/channel-profile.ts:469`), which is 4–7 for Say What?.

`MinuteRange` allows fractions, but `target_minutes_min` and `target_minutes_max` are `Int` (`schema.prisma:635-636`). The Director therefore writes `floor(minutesEach.min)` and `ceil(minutesEach.max)`. Every runtime check of this design (§3.6, §5.2, §9.1) computes from the format's exact values, never from the rounded columns. Through 2B #1 and #2, every stage that reads the project's format or its target minutes gets the story's range.

### 2.5 `Episode`

```prisma
/// One anthology episode: its theme (Gate 1), its candidates and running order, its frame project, its cuts.
model Episode {
  id                  String        @id @default(uuid(7)) @db.Uuid
  channelId           String        @map("channel_id") @db.Uuid
  /// The guide version the whole episode is made with (every member project is pinned to it).
  channelGuideId      String        @map("channel_guide_id") @db.Uuid
  /// A key of the guide's formats: ANTHOLOGY (later: COMPILATION).
  format              String        @default("ANTHOLOGY")
  frameProjectId      String        @unique @map("frame_project_id") @db.Uuid
  status              EpisodeStatus @default(PITCHING)
  theme               String        @default("")
  /// Normalised theme (themeKeyOf): the same theme is not pitched twice while one is open or was denied < 90 days ago.
  themeKey            String        @default("") @map("theme_key")
  logline             String        @default("")
  whyItWorks          String        @default("") @map("why_it_works")
  /// Set at insert: the format's stories.count (5), or the pitch's own count (3–6) for a pilot (§5.7).
  /// The Director adds one story when the runtime needs it (§5.2, §5.6).
  storiesTarget       Int           @default(5) @map("stories_target")
  /// Snapshot taken at insert from the pinned guide: the format, the commissioning profile, the research
  /// preset and the expected costs (§11.3). Later guide versions never change a running episode.
  settings            Json          @default("{}")
  /// Snapshotted at insert (§11.1): the story cap from production.videoCapUsd, the episode cap from
  /// production.episodeCapUsd. A channel whose guide has no episodeCapUsd is never pitched.
  storyCapUsd         Decimal       @map("story_cap_usd") @db.Decimal(14, 6)
  episodeCapUsd       Decimal       @map("episode_cap_usd") @db.Decimal(14, 6)
  /// The current running order version (0: none yet).
  orderVersion        Int           @default(0) @map("order_version")
  replacementsUsed    Int           @default(0) @map("replacements_used")
  repitchesUsed       Int           @default(0) @map("repitches_used")
  /// Set by an escalation: the Director does nothing until the owner clears it.
  holdReason          String?       @map("hold_reason")
  heldAt              DateTime?     @map("held_at") @db.Timestamptz(3)
  /// Gate 1.
  themeDecidedBy      String?       @map("theme_decided_by")
  themeDecidedAt      DateTime?     @map("theme_decided_at") @db.Timestamptz(3)
  themeReason         String?       @map("theme_reason")
  /// Director lease (§1.8).
  leaseOwner          String?       @map("lease_owner")
  leaseUntil          DateTime?     @map("lease_until") @db.Timestamptz(3)
  createdBy           String        @map("created_by")
  createdAt           DateTime      @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt           DateTime      @default(now()) @updatedAt @map("updated_at") @db.Timestamptz(3)

  channel      Channel                 @relation(fields: [channelId], references: [id], onDelete: Cascade)
  channelGuide ChannelStyleGuide       @relation(fields: [channelGuideId], references: [id], onDelete: Restrict)
  frame        Project                 @relation("EpisodeFrame", fields: [frameProjectId], references: [id], onDelete: Restrict)
  projects     Project[]               @relation("EpisodeProjects")
  candidates   EpisodeCandidate[]
  segments     EpisodeSegment[]
  cuts         EpisodeCut[]
  decisions    CommissioningDecision[]

  @@index([channelId, status, createdAt])
  @@index([status, leaseUntil])
  // + partial unique index episodes_one_open_pitch (raw SQL, §2.1)
  @@map("episodes")
}
```

Loop bounds are not configuration. They are code constants, `EPISODE_LOOPS` in `modules/judge/src/episodes/loops.ts` (§3.7), so the profile schema gains nothing for them.

### 2.6 `EpisodeCandidate` (story candidates and selection)

```prisma
/// One story pitched for an episode, from pitch to selection. The decision history is in commissioning_decisions.
model EpisodeCandidate {
  id              String                 @id @default(uuid(7)) @db.Uuid
  episodeId       String                 @map("episode_id") @db.Uuid
  /// "K1".."K12", stable within the episode (a top-up continues the numbering).
  candidateKey    String                 @map("candidate_key")
  /// The story's identity across episodes: storyKeyOf(subjectKey), e.g. "dyatlov-pass-incident-1959".
  storyKey        String                 @map("story_key")
  status          EpisodeCandidateStatus @default(PITCHED)
  title           String
  /// The canonical name of the event, person or thing, as the pitch gave it ("Dyatlov Pass incident, 1959").
  subjectKey      String                 @map("subject_key")
  hook            String
  premise         String
  angle           String
  evidenceNotes   String                 @map("evidence_notes")
  /// One of the profile's editorial.subjects ("science").
  subject         String
  /// Decade or century bucket ("1950s", "17th century", "present").
  era             String
  /// Country or region ("Soviet Union, Ural Mountains").
  region          String
  /// MYSTERY | TRIUMPH | TRAGEDY | ABSURD | WONDER | SCANDAL.
  tone            String
  /// For a story rejected before (resolvable): what is new since. The guard admits it only with this.
  newEvidence     String?                @map("new_evidence")
  /// IdeaRisk[] (IDEA_RISKS) as pitched.
  risks           Json                   @default("[]")
  /// The pitch estimate: { [criterionKey]: 0–10 } from the pitch writer (never used to accept).
  pitchScores     Json                   @map("pitch_scores")
  /// Weighted by code with the profile's weights.
  pitchScore      Float                  @map("pitch_score")
  /// { searches: 2, results, preferredHits, coverageHits } from the discovery probe (§3.1).
  probe           Json                   @default("{}")
  /// The order the stories are researched in (1 = first): set by code at the pitch; at Gate 1 the owner may put candidates first.
  rank            Int
  /// The story project, once commissioned for research.
  projectId       String?                @unique @map("project_id") @db.Uuid
  /// Denormalised from the newest ledger row (lists, ordering).
  commissionScore Float?                 @map("commission_score")
  band            String?
  createdAt       DateTime               @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt       DateTime               @default(now()) @updatedAt @map("updated_at") @db.Timestamptz(3)

  episode Episode  @relation(fields: [episodeId], references: [id], onDelete: Cascade)
  project Project? @relation(fields: [projectId], references: [id], onDelete: SetNull)

  @@unique([episodeId, candidateKey])
  @@index([storyKey])
  @@index([episodeId, status])
  @@map("episode_candidates")
}
```

Selection is simply the candidates with `status = ACCEPTED` that hold a STORY segment in the current running order. No separate selection table is needed.

### 2.7 `CommissioningDecision` (the ledger)

```prisma
/// Append-only commissioning ledger (mandate §7): every acceptance, request for more research, reserve and rejection
/// of a story, at every stage, with its evidence. A row is never updated: retiring a story is a new row.
/// Only the EpisodeDirector (and the owner's Gate 1 and retire actions, through EpisodeService) write it.
model CommissioningDecision {
  id             String               @id @default(uuid(7)) @db.Uuid
  /// Idempotency key: the durable fact the row was derived from (table below). A second insert is a no-op.
  decisionKey    String               @unique @map("decision_key")
  channelId      String               @map("channel_id") @db.Uuid
  episodeId      String?              @map("episode_id") @db.Uuid
  candidateId    String?              @map("candidate_id") @db.Uuid
  projectId      String?              @map("project_id") @db.Uuid
  /// The story's identity (the mandate's "story ID"): the guard matches on it across episodes.
  storyKey       String               @map("story_key")
  /// The version judged: dossier version (RESEARCH), architecture version (STORY), script version (SCRIPT),
  /// running order version (EPISODE), cut version (FINAL); null at PITCH.
  storyVersion   Int?                 @map("story_version")
  stage          CommissioningStage
  outcome        CommissioningOutcome
  /// { [criterionKey]: 0–10 } as the Judge scored them (empty when decided by code or a person).
  scores         Json                 @default("{}")
  /// Weighted mean, by code (weightedScore()).
  score          Float?
  /// STRONG | REVIEW | REJECT, by code from the profile's strongAt / reviewAt and the floors (§3.2).
  band           String?
  /// [{ failure: <profile hardFailures text> | 'floor:<criterion>', evidence: string }]: any one rejects.
  hardFailures   Json                 @default("[]") @map("hard_failures")
  reason         String
  /// { claimKeys: string[], sourceIds: string[], qualityReport?: object, rights?: RightsScreen,
  ///   researchFailure?: { kind, message }, runtime?: object, notes?: string }
  evidence       Json                 @default("{}")
  /// Could more research resolve it? false: it never returns, whatever the pitch says.
  resolvable     Boolean
  /// Retired: never pitched again for this channel.
  retired        Boolean              @default(false)
  /// The guide version whose commissioning profile applied.
  guideVersion   Int                  @map("guide_version")
  judgementId    String?              @map("judgement_id") @db.Uuid
  /// The job whose output was judged (the research run at RESEARCH).
  jobId          String?              @map("job_id") @db.Uuid
  /// judge | code | <person>.
  decidedBy      String               @map("decided_by")
  createdAt      DateTime             @default(now()) @map("created_at") @db.Timestamptz(3)

  channel   Channel   @relation(fields: [channelId], references: [id], onDelete: Cascade)
  episode   Episode?  @relation(fields: [episodeId], references: [id], onDelete: SetNull)
  judgement Judgement? @relation(fields: [judgementId], references: [id], onDelete: SetNull)
  job       Job?      @relation(fields: [jobId], references: [id], onDelete: SetNull)

  @@index([channelId, storyKey, createdAt])
  @@index([episodeId, createdAt])
  @@map("commissioning_decisions")
}
```

**Decision keys.** Every row is derived from one durable fact, and its key names that fact. The Director inserts rows with `ON CONFLICT (decision_key) DO NOTHING`. A replayed advance, a sweep racing a nudge, or a crash between the insert and the candidate update therefore never writes a second row.

| Key | Stage / outcome | Derived from |
|---|---|---|
| `guard:<episodeId>:<candidateKey>` | PITCH / REJECTED | the resurfacing guard inside the pitch job (§3.4): an audit row for a `RETIRED`, `REJECTED` or `NO_NEW_EVIDENCE` drop only (`GUARD_LEDGER_RULES`), never read back by the guard |
| `strike:<episodeId>:<candidateKey>` | PITCH / REJECTED | the owner's strike at Gate 1 |
| `commission:<judgementId>` | RESEARCH / ACCEPTED, MORE_RESEARCH, RESERVE or REJECTED | the COMMISSION Judgement (§3.2) |
| `research-failed:<jobId>` | RESEARCH / REJECTED | a FAILED RESEARCH job with a research quality failure (§3.2) |
| `runtime:<projectId>:<STORY\|SCRIPT>:<version>` | STORY or SCRIPT / REJECTED | an approved architecture or script below the format's floor (§3.6) |
| `order:<episodeId>:<orderVersion>:<candidateKey>` | EPISODE / RESERVE | a story dropped from an order, or a standby released at the measured checkpoint (§5.5, §5.6) |
| `final:<cutId>:<candidateKey>` | FINAL / REJECTED | the owner rejected the whole episode at Gate 2 (§9.5) |
| `retire:<sourceDecisionId>` | the source row's stage / REJECTED, `retired = true` | the owner retired a story from the ledger view |

**Job linkage.** A ledger row points at the `Judgement` that scored it (which points at its `ProviderCall`) and at the `Job` whose output was judged. Every episode job runs on the frame project, and every story job on its story project. Both projects carry `episode_id`, so `jobs ⋈ projects ON episode_id` lists all of an episode's work. A job's `input` carries `{episodeId, orderVersion?, cutId?}` where relevant.

### 2.8 `EpisodeSegment` (roles COLD_OPEN / INTRO / STORY / TRANSITION / CONCLUSION)

```prisma
/// One part of one running order version. A new order is a new set of rows; the old rows become SUPERSEDED.
/// A STORY row points at a catalogue story (a story project and the render used); a connective row at its scene
/// of the frame script and the MP4 the frame render made.
model EpisodeSegment {
  id                String               @id @default(uuid(7)) @db.Uuid
  episodeId         String               @map("episode_id") @db.Uuid
  orderVersion      Int                  @map("order_version")
  /// 0-based playback position.
  position          Int
  role              EpisodeSegmentRole
  /// COLD_OPEN, INTRO, S1..S6, T1..T5 (T1 bridges S1 → S2), CONCLUSION.
  segmentKey        String               @map("segment_key")
  storyProjectId    String?              @map("story_project_id") @db.Uuid
  candidateId       String?              @map("candidate_id") @db.Uuid
  animationRenderId String?              @map("animation_render_id") @db.Uuid
  /// Connective: the frame script scene key it is narrated by ("COLD_OPEN", "T2").
  sceneKey          String?              @map("scene_key")
  /// The segment's MP4 (a STORY: its render's asset; connective: the frame render's output).
  assetId           String?              @map("asset_id") @db.Uuid
  /// sha256 of everything the MP4 was made from (§7.9); equal hash and an existing asset: not rendered again.
  inputHash         String?              @map("input_hash")
  /// The part's planned range from the format ({min,max} seconds; STORY: minutesEach × 60).
  plannedSec        Json                 @map("planned_sec")
  durationMs        Int?                 @map("duration_ms")
  /// Narration start inside the MP4 (captions and cold-open clip timing).
  narrationOffsetMs Int?                 @map("narration_offset_ms")
  status            EpisodeSegmentStatus @default(PLANNED)
  error             String?
  createdAt         DateTime             @default(now()) @map("created_at") @db.Timestamptz(3)
  updatedAt         DateTime             @default(now()) @updatedAt @map("updated_at") @db.Timestamptz(3)

  episode         Episode          @relation(fields: [episodeId], references: [id], onDelete: Cascade)
  storyProject    Project?         @relation(fields: [storyProjectId], references: [id], onDelete: Restrict)
  animationRender AnimationRender? @relation(fields: [animationRenderId], references: [id], onDelete: Restrict)
  asset           MediaAsset?      @relation(fields: [assetId], references: [id], onDelete: Restrict)

  @@unique([episodeId, orderVersion, segmentKey])
  @@unique([episodeId, orderVersion, position])
  @@index([storyProjectId])
  @@map("episode_segments")
}
```

`onDelete: Restrict` on the story, the render and the asset means a published episode can never lose a segment's source.

### 2.9 `EpisodeCut` (an assembled master)

```prisma
/// One assembly of one running order: the master MP4 and its captions, chapters and manifest; QA and Gate 2 judge it.
model EpisodeCut {
  id               String           @id @default(uuid(7)) @db.Uuid
  episodeId        String           @map("episode_id") @db.Uuid
  version          Int
  orderVersion     Int              @map("order_version")
  status           EpisodeCutStatus @default(ASSEMBLING)
  /// Per segment: { key, role, assetId, inputHash, offsetMs, durationMs, video: 'copy'|'reencode', audioGainDb };
  /// plus the target stream and the ffmpeg version: everything needed to reproduce the master.
  manifest         Json
  /// sha256 of the manifest's inputs (segment asset ids + hashes + assembler version).
  manifestHash     String           @map("manifest_hash")
  /// The job allowed to write this cut's result (§1.8): a stale run's final write changes nothing.
  assembleJobId    String?          @map("assemble_job_id") @db.Uuid
  assetId          String?          @map("asset_id") @db.Uuid
  srtAssetId       String?          @map("srt_asset_id") @db.Uuid
  vttAssetId       String?          @map("vtt_asset_id") @db.Uuid
  /// { startMs, title, segmentKey }[] (YouTube chapters: transitions fold into the next story, §8.4).
  chapters         Json             @default("[]")
  durationMs       Int?             @map("duration_ms")
  /// { integratedLufs, truePeakDb, lra, passes, gainDb }
  loudness         Json?
  qaReportId       String?          @map("qa_report_id") @db.Uuid
  finalJudgementId String?          @map("final_judgement_id") @db.Uuid
  /// Who rejected it: 'qa' (blocking QA findings), 'judge' (FINAL send-back) or the owner (Gate 2).
  rejectedBy       String?          @map("rejected_by")
  /// Why it did not go out: the QA findings, the FINAL fixes, or the owner's reason (also on the Approval).
  rejectionReason  String?          @map("rejection_reason")
  /// What the rejection targets: segment keys, ASSEMBLY, PACKAGE or EPISODE.
  rejectionTarget  String[]         @default([]) @map("rejection_target")
  createdAt        DateTime         @default(now()) @map("created_at") @db.Timestamptz(3)
  finishedAt       DateTime?        @map("finished_at") @db.Timestamptz(3)

  episode Episode     @relation(fields: [episodeId], references: [id], onDelete: Cascade)
  asset   MediaAsset? @relation(fields: [assetId], references: [id], onDelete: Restrict)

  @@unique([episodeId, version])
  @@index([episodeId, manifestHash])
  @@map("episode_cuts")
}
```

**Reuse rules.**
- The Director reuses a cut *row* only when one with the same `manifestHash` is `ASSEMBLING` or `READY` (§8.6). A REJECTED, APPROVED or FAILED cut is never reused as the current cut.
- The assemble job may reuse the *assets* of any earlier cut with the same `manifestHash` (§8.6), because the master is a pure function of the manifest. This lets a PACKAGE-only rejection make a new cut for a new package without re-encoding.

### 2.10 `CatalogueStory` (the §12 catalogue unit)

```prisma
/// An independently approved story: the reusable catalogue unit (mandate §12). Pointers only; the artifacts live
/// where they always have. Written when the story's render passes the ANIMATION gate; its QA status follows the
/// episode's final QA. A future compilation selects these, never old episode masters.
model CatalogueStory {
  id                String    @id @default(uuid(7)) @db.Uuid
  channelId         String    @map("channel_id") @db.Uuid
  projectId         String    @unique @map("project_id") @db.Uuid
  storyKey          String    @map("story_key")
  title             String
  subject           String
  era               String
  region            String
  tone              String
  /// The approved versions: research dossier, story architecture, script, narration, storyboard and render.
  dossierId         String    @map("dossier_id") @db.Uuid
  storyId           String    @map("story_id") @db.Uuid
  scriptId          String    @map("script_id") @db.Uuid
  voiceAssemblyId   String    @map("voice_assembly_id") @db.Uuid
  storyboardId      String    @map("storyboard_id") @db.Uuid
  animationRenderId String    @map("animation_render_id") @db.Uuid
  durationMs        Int       @map("duration_ms")
  /// The rights screen's result plus the render report's asset provenance (cast, sets, music licences).
  rights            Json      @default("{}")
  /// RENDER_PASSED (ANIMATION gate) → EPISODE_QA_PASSED (its episode passed final QA) | WITHDRAWN.
  qaStatus          String    @default("RENDER_PASSED") @map("qa_status")
  /// Original episode association.
  originalEpisodeId String    @map("original_episode_id") @db.Uuid
  commissionScore   Float     @map("commission_score")
  approvedAt        DateTime  @default(now()) @map("approved_at") @db.Timestamptz(3)
  withdrawnAt       DateTime? @map("withdrawn_at") @db.Timestamptz(3)
  withdrawnReason   String?   @map("withdrawn_reason")

  @@index([channelId, qaStatus])
  @@index([storyKey])
  @@map("catalogue_stories")
}
```

### 2.11 Additive columns on existing tables

| Table | Column | Why |
|---|---|---|
| `approvals` | `episode_cut_id uuid NULL` (FK `episode_cuts`, SetNull) | The Gate 2 decision on a cut (gate `FINAL_VIDEO`, frame project) |
| `qa_reports` | `episode_cut_id uuid NULL`, `qa_version text NULL`, `reviewer_model text NULL` | Final QA of a cut, reusing `QaFindings`. `reviewer_model` records the vision reviewer's model, which proves it differs from the creators' (§9.2). |
| `video_packages` | `episode_cut_id uuid NULL`, `schedule_proposal jsonb NULL`; it reuses the existing `thumbnails` (`[{layout, assetId, text, paysOff, reason}]`) and `pay_off_check` (`{status, items: [{kind, text, paysOff, reason}], error}`) | Episode packages: 3 thumbnail variants, the pays-off check, the proposed date. `render_id` (`schema.prisma:2851`, no FK) holds the cut id. |
| `publications` | `episode_cut_id uuid NULL` | Episode uploads through the existing publisher loop (§10.6) |
| `projects` | `kind`, `episode_id`, `archived_at`, `autopilot_lease_owner`, `autopilot_lease_until` | §2.4 |

### 2.12 Core contracts

- `packages/core/src/enums.ts`: mirror every new enum and value (enum-parity test).
- `packages/core/src/contracts/judge.ts`:
  - `JUDGE_GATES` (`:34`) += `COMMISSION`, `EPISODE`, `EPISODE_FINAL`, with labels;
  - `MODEL_VERDICTS`, and `JUDGE_VERDICTS = [...MODEL_VERDICTS, 'REJECT']` (§2.2);
  - `JudgeOutput.verdict` on `MODEL_VERDICTS`.
- `packages/core/src/pipeline.ts`:
  - `ARTIFACT_SIDE_JOBS` (`:188`) += the four new job types;
  - `TransitionContext.projectKind`, `getTransitionKind` and `resolveEnqueue(status, type, ctx?)` (§1.6).
- New `packages/core/src/contracts/episode.ts`: `EpisodeView`, `CandidateView`, `PitchOutput`, `CommissionOutput`, `RightsScreen`, `RunningOrder`, `RuntimeCheck`, `EpisodeDecisionInput` (Gate 1), `EpisodeFinalDecisionInput` (Gate 2), `EpisodeCostReport`, `EPISODE_LOOPS`.
- `packages/core/src/contracts/channel-profile.ts` gets one additive field: `ChannelProduction.episodeCapUsd: number | null`, default null, range 1–1000. Old guides parse unchanged.
  - The story cap is the existing `production.videoCapUsd` (`:324`), which a story project already reads through 2B #8. No `production.storyCapUsd` is added. (`episodes.story_cap_usd` is only the episode's snapshot of it.)
  - A channel whose default format is ANTHOLOGY and whose `episodeCapUsd` is null is never pitched (§3.1).
- `packages/core/src/contracts/api.ts` `ScriptJobInput` += `episodeFrame?: { episodeId: uuid, orderVersion: int }`.
- `packages/core/src/contracts/render-spec.ts`:
  - `RENDER_TEMPLATES` (`:30`) += `'presenter'` and `'clip'`, with their params schemas (§7.6, §7.8);
  - `RenderSpec.captions` is already optional (`:616`).
- `packages/core/src/contracts/animation.ts`: `AnimationRenderReport.narrationOffsetMs?: number` and `variant?: 'FILM' | 'EPISODE_MEMBER'` (§6.5).

### 2.13 Mapping to the mandate

| Mandate | Field(s) |
|---|---|
| §5 five stories (six allowed), 25–36 min, parts | `episodes.stories_target`; `episode_segments.role/planned_sec` from `ChannelFormat.parts`; the runtime checks in §3.6, §5.2, §5.6 and §9 |
| §7 "record rejections with story ID" | `commissioning_decisions.story_key` (+ `candidate_id`, `project_id`) |
| "version" | `story_version` (the version of the artifact judged at that stage) |
| "stage" | `stage` (PITCH, RESEARCH, STORY, SCRIPT, EPISODE, FINAL) |
| "reason" | `reason`, `hard_failures` |
| "evidence" | `evidence` (claim keys, source ids, quality report, rights screen) |
| "whether further research could resolve the issue" | `resolvable` |
| "retirement status" | `retired` (append-only: retiring is a new row) |
| "do not repeatedly resurface rejected ideas without new evidence" | the guard (§3.4) reads the ledger; `episode_candidates.new_evidence` |
| §7 weighted criteria, thresholds, hard failures | `CommissioningProfile` (guide-versioned; snapshotted into `episodes.settings`); `scores`, `score`, `band` |
| §7 episodes evaluated independently | Judgement `EPISODE` (running order) and `EPISODE_FINAL` (finished episode) |
| §8 claims traceable | `script_block_claims` from frame blocks to the stories' `research_claims` (§7.3) |
| §11 QA independent; rejection with a reason | `qa_reports` + Judgement `EPISODE_FINAL` + `episode_cuts.rejection_reason` + `approvals` |
| §11 renders reproducible from recorded inputs | `episode_segments.input_hash`, `episode_cuts.manifest`, render specs on `animation_renders.spec` |
| §12 the approved story is the unit; preserve dossier, script, narration, visuals, metadata, rights, QA status, original episode | `catalogue_stories` (one row each) |
| §13 packages | `video_packages` (+ `schedule_proposal`; the existing `thumbnails` and `pay_off_check`), `episode_cuts.chapters`, SRT/VTT assets |
| §16 "retrieve final production and its inputs" | `GET /api/episodes/:id/production`: cut manifest → segments → catalogue stories → their artifact versions → assets |

### 2.14 Ready for compilations, not built

A compilation will be an `Episode` with `format = 'COMPILATION'` (a new `FORMAT_KEYS` value later) and its own frame project, running order, connective script, cuts and package. Its STORY segments point at existing `catalogue_stories` (`episode_segments.story_project_id` plus `animation_render_id`). Nothing in the schema assumes that a segment's story was commissioned for its episode: `projects.episode_id` records only the original association. QA status lives on the catalogue row. Nothing else is needed now.

---

## 3. Discovery and commissioning

### 3.1 The themed pitch (`EPISODE_PITCH`)

**Channel isolation.** A channel whose pinned guide has `editorial.defaultFormat === 'ANTHOLOGY'` makes episodes and nothing else. Three changes enforce this:

- `IdeasScheduler.tick()` (`modules/judge/src/scheduler.ts:43`) today generates single-film ideas for every ACTIVE channel above L0 (`:46`). It **skips idea generation** for such a channel, and calls `EpisodeService.ensurePitched(channelId)` instead when `AUTOPILOT_ENABLED` and `EPISODES_ENABLED` are both on. (As built, the episode pitch on its own also needs `EPISODES_AUTOPITCH`, default false: without it only the owner pitches, and the channel still gets no single-film ideas.)
- `IdeasService.decide()` (`ideas.ts:326`) refuses to make a project for such a channel (409, "this channel makes anthology episodes"). An idea created before the guide changed cannot leak in. `IdeasService.generate()` refuses to start a paid batch of ideas for it the same way (the route that asks for one stays as it is).
- `pinProjectGuide()` (`modules/channel/src/resolve.ts:133`) refuses to pin a `FILM` project when the resolved format is `ANTHOLOGY` (409), and `adoptLatestGuide()` refuses to move one onto a version that would make it so (a film already on the newest version is left as it is). Both take `PinOptions.refuseAnthologyFilm`, which the app sets from `EPISODES_ENABLED`. Only the Director creates ANTHOLOGY projects, and it sets `kind` and `format` at insert.

The e2e test (§12.4) asserts that the anthology channel receives no `ChannelIdea` rows.

**Trigger.** `ensurePitched(channelId)` pitches when the channel has no episode in `PITCHING` or `PITCHED`, and does nothing otherwise. The partial unique index `episodes_one_open_pitch` (§2.1) makes "one open pitch per channel" hold even when two processes race: the losing insert fails with a unique violation and is ignored. If the guide's `production.episodeCapUsd` is null, nothing is pitched and the channel shows "set the episode budget" (§13.1). The owner can also pitch with `POST /api/channels/:ref/episodes/pitch`, which follows the same rules and may carry the owner's brief (below).

**`EpisodeService.pitch(channelId, actor)`** runs one transaction, in three steps. `episodes.frame_project_id` and `projects.episode_id` point at each other and neither key is deferrable, so the frame cannot be inserted with its `episodeId` set:
1. the frame `Project` through `ProjectService.createProject(…, {kind: 'EPISODE_FRAME', channelId, channelGuideId, format: 'ANTHOLOGY'}, tx)`, with `episode_id` null, its `LanguageVersion('en')` and title `'Episode (pitching)'`;
2. the `Episode(PITCHING)` with `frame_project_id` set to that project, pinned to the channel's newest guide version, with `settings` (format, commissioning profile, research preset, expected costs, and the owner's brief when the request carries one) and both caps snapshotted (§11.1);
3. the frame project's `episode_id` set to the episode.

The `EPISODE_PITCH {episodeId, mode: 'INITIAL', want: 8}` job is then ensured by the Director's next advance (an episode in `PITCHING` with no EPISODE_PITCH job QUEUED, RUNNING or SUCCEEDED), so no job insert needs the transaction.

**Handler** `createEpisodePitchStage(deps)` in `modules/judge/src/episodes/pitch.ts`:

1. **Context (code).**
   - The profile: identity, subjects, the commissioning criteria as `criterionLine()`, the hard failures, and the variety rule.
   - The last 20 episode themes with their outcomes, plus the owner's denial reasons (lessons).
   - The ledger's do-not-pitch list: every `story_key` whose newest row is `retired = true`, `REJECTED ∧ resolvable = false`, or the owner's strike at Gate 1 (a `strike:` row: only the owner lifts it, §3.4).
   - The `REJECTED ∧ resolvable = true` list, strikes apart (pitchable only with a real source published since the decision, §3.4).
   - The catalogue's story keys and titles.
   - The owner's brief, when the episode has one (below).
2. **One model call** (`task: 'episode.pitch'`, `IDEAS_MODEL`, effort high, maxTokens 16k). Strict output `PitchOutput`:
   `{ theme, logline, whyItWorks, candidates: 6–8 × { title, subjectKey, hook, premise, angle, evidenceNotes, subject, era, region, tone, scores: {curiosity, narrative-depth, evidence, visual-potential, originality, runtime}, risks: IdeaRisk[], newEvidence? } }`.
   The score keys must equal the profile's criterion keys. Otherwise zod rejects the output and the job retries.
3. **Normalise (code).** `storyKey = storyKeyOf(subjectKey)`: NFKD, lowercase, strip punctuation and stopwords, keep digits, hyphenate, at most 80 characters. `themeKey = themeKeyOf(theme)` follows the same rule.
4. **Discovery probe (code + Tavily).** Two basic searches per candidate, 1 credit each:
   - `"<subjectKey>"` gives `results` and `preferredHits` (domains in the research stage's `PREFERRED_DOMAINS`);
   - `"<subjectKey>" site:youtube.com` gives `coverageHits` (existing coverage, mandate §7).

   A candidate with `results = 0` is `DROPPED` ("the event could not be found"). `coverageHits` goes to the Judge at COMMISSION as an originality input; it never rejects on its own.
5. **Guard (code, §3.4).** Drops resurfaced stories. The Director writes an audit row for a drop whose rule is in `GUARD_LEDGER_RULES` (retired, rejected, struck, no new evidence) when it reads the job's result (keys `guard:<episodeId>:<candidateKey>`); a catalogue or open-episode drop gets none, and the guard never reads these rows back.
6. **Score and rank (code).** `pitchScore = weightedScore(scores)` with the profile's weights. Candidates are ranked by `pitchScore` desc, then `preferredHits` desc. `rank` is the order the stories are researched in (1 first). The pitch sets it by code and never reads the brief to do so; at Gate 1 the owner may put candidates first (below), which is the only other writer of a pitched candidate's rank. The Director commissions by stored `rank` ascending and never sorts by `pitchScore` again.
7. **Variety check (code).** The top `storiesTarget` candidates must cover at least 3 distinct `era` buckets, 3 distinct `region`s and 2 distinct `tone`s, and at least 5 candidates must survive the probe and guard.
8. **Bounded top-up.** If step 7 fails, one more call inside the same job asks for `k` more candidates with the missing constraints spelled out. If it still fails, the job succeeds with `Episode.holdReason = 'pitch: not enough distinct candidates'`, and the inbox shows it as a weak pitch the owner can deny. Pitch generation never loops.
9. **Persist** in one transaction, under the frame project's and the episode's row locks: create the candidates by `(episode_id, candidate_key)` (a story is never overwritten) and write the theme fields. The status becomes `PITCHED`. A repitch keys and ranks its stories after the episode's own as it read them. Before it writes, it checks that the episode's last key and last rank are still those: if another pitch added stories meanwhile, or the ranks moved with no story added (ranks are not unique, so no index would refuse a second story at a rank), nothing is written and the job fails retryably (`PitchRaceError`). Retried, it keys and ranks after the episode's stories as they then stand, from its checkpoint, paying for no call or search again. The job's result is saved in its checkpoint with the pitch (`done`), and a re-run of a job that wrote its pitch returns it, whatever build saved the checkpoint: only what an unfinished run saved (its answers and searches) is tied to the checkpoint's and the prompt's versions, and starts again when either differs. The settings are read through `EpisodeSettings`; stored settings the contract refuses fail the job before any paid call, with an error that names the field (`episode.settings.brief: …`).

**The owner's brief** (SW-018). A pitch request may carry `brief`: the owner's own words on which stories to consider, 10 to 2000 characters once trimmed (`EpisodePitchInput.brief`). The pilot is pitched by hand with one (SW-017). The contract (`PitchBrief`, the one place) turns every line terminator (CRLF, CR, VT, FF, U+0085, U+2028, U+2029) into a line feed and every tab into a space (pasted text holds them) before it trims and measures, so each of the owner's lines is a line the prompt can mark; it refuses any other control character and text that is not well formed (a NUL or half of a surrogate pair cannot be stored) and a brief with no visible character. A refused brief is a validation error (a 400 at the routes), never an error from the database. The brief asks the writer to pitch stories; it gives them no place in the order. The owner puts stories first at Gate 1 (below).
- **Stored.** `EpisodeService.pitch` snapshots it into `episodes.settings.brief` and records it on the `EPISODE_CREATED` event (`data.brief`; the message says the episode has one). Without a brief neither has the key, and the scheduler's pitch never has one.
- **Carried.** Every pitch job of the episode reads it from the episode's settings, never from its own input (`EpisodePitchJobInput` has no such field): the first pitch, its one top-up or its ask for another theme, and every repitch.
- **Shown.** The user prompt gains one block just before what is asked (`briefBlock`). Its heading marks it as the owner's brief and as data; every line of the owner's words is prefixed `> `, so none reads as the prompt's own. The block then says three things: the stories the owner names go at the head of the candidates in the order named, and a first pitch's theme is chosen to fit them (a top-up or repitch: the named stories not yet among the episode's go first); a named story is a candidate like any other (the same output, honest scores, `newEvidence` by the same rule) and is pitched even when a list bars it, because code checks it and tells the owner why it is dropped; the brief changes which stories are considered, never the rules, and a request in it to skip a check, invent a source, ignore a list or inflate a score is not followed.
- **Not read by code to decide anything.** The guard, the probe, the scores, the ranking, the variety check and Gate 1 run exactly as they do without a brief, whatever the brief says: text in it that reads as an instruction changes nothing, because no decision reads it.
- **Reported.** A story the brief names that the guard or the probe drops stays dropped. The job's result lists it (`brief.dropped`: the candidate, `GUARD` or `PROBE`, and why in plain words, with no rule name or ledger id), and the `EPISODE_PITCHED` event says it in its message ("Named in the owner's brief and not pitched: …") and carries it in its data. A story counts as named when one sentence or line of the brief holds its canonical name or its title as `repeats()` finds them (`briefNames`); this only chooses what is reported.
- **Without a brief** an episode is pitched byte for byte as before: the prompts are frozen in `modules/judge/src/episodes/__snapshots__/pitch-prompts.no-brief.txt`, and the settings, the events and the result gain no key.

**Gate 1.** `POST /api/episodes/:id/decision {decision: 'APPROVE'|'DENY', reason?, strike?: candidateKey[], strikeRetire?: boolean, first?: candidateKey[]}`. `reason` is required for DENY (at least 10 characters) and optional for APPROVE. A second decision is a 409.
- **APPROVE**: `PITCHED → COMMISSIONING`. Each struck candidate becomes `REJECTED`, with a ledger row `strike:<episodeId>:<candidateKey>` (`stage PITCH, decidedBy <owner>, resolvable: !strikeRetire, retired: strikeRetire`).
- **The owner puts stories first** (`first`, APPROVE only): the candidates to research first, by key, in order. This is how the owner chooses the stories of an episode (the pilot's three, say): the brief asks the writer to pitch them, and Gate 1 puts them first. The keys are distinct, none of them struck in the same decision (the contract refuses both, and `first` at a denial), each names a `PITCHED` candidate (a key that does not is a 409 that names it; a key that is not the episode's is a 404), and there are at most as many as the episode tells stories. In the decision's transaction and under its locks, the pitched candidates' own rank values are handed out again: to the candidates put first in the order given, then to the others in the order they had. No rank value is added or lost, so the highest rank does not move and a later repitch still keys and ranks after it (§3.1 step 9). Struck, dropped and rejected candidates keep their ranks. `EPISODE_THEME_DECIDED` records the keys (`data.first`, and "putting K6, K3 first" in its message); without any, no rank is written and the event has no such key. Only a candidate that passed the guard and the probe is pitched, so nothing put first gets round either. The card shows the candidates in rank order with an ordered "tell these first" pick, pre-selected from what the brief names as a hint the owner confirms; it warns, and does not block, when the picked head fails the variety rule (step 7).
- **DENY**: `DENIED`. The reason is kept as a lesson for the next pitch prompt, and the frame project is archived.

### 3.2 The six-criteria scorer (gate `COMMISSION`)

The criteria, weights, thresholds and hard failures come from the snapshotted `CommissioningProfile`. For Say What?:
- curiosity .20, narrative-depth .20, evidence .20, visual-potential .15, originality .15, runtime .10;
- `strongAt 8.5`, `reviewAt 7.5`;
- six hard-failure texts (the Stage 3 #1 seed).

**Who scores.** The Judge, at gate `COMMISSION`, on the story project in `RESEARCH_REVIEW`. The creators (the pitch writer, the research stage) never score their own work.

**Floors (code constants, `COMMISSION_FLOORS` in `modules/judge/src/commissioning.ts`).** These are integer floors per criterion key: `evidence 8`, `runtime 7`, every other criterion 6. There are also fatal levels: `evidence ≤ 5` and `runtime ≤ 4`. A criterion key the profile does not have gets the default floor and no fatal level. Floors make a weighted mean unable to hide one weak criterion: a 9.5 on curiosity cannot carry a 6 on evidence.

**Rubric.** `commissionRubric(profile, guideVersion)` maps each criterion to `RubricCriterion {id: key, label, question: guidance, weight, passAt: floor_k}`. `passAt` is an integer, as the contract requires (`contracts/judge.ts:72`). `passScore` is `reviewAt`. The version is `commission.1+guide.v<N>`, and `rubricFor()` returns this rubric for `COMMISSION`.

**Artifact digest** (`loadGateArtifact(…, 'COMMISSION')`, within `DIGEST_MAX_CHARS`, 24k):
- the dossier summary, and the key claims with verdicts and source tiers;
- the dossier's automated quality report;
- the candidate's title, hook, premise and angle (and its subject, era, region and tone). Never the pitch writer's estimate, its evidence notes or a resurfaced candidate's case for new evidence: the Judge sees the work and the evidence, never the creators' reasoning or self-scores (§1.1). The pitch estimate stays in `episode_candidates.pitch_scores`, and `PITCH_CALIBRATION` (§3.3) is computed by code from it;
- the probe counts;
- the channel's catalogue titles, for originality;
- a runtime model computed by code: key claims × `DURATION_MODEL.perEventSec` plus hook, reveal and ending (`DURATION_MODEL`, `story.ts:165`), against the format's `minutesEach`. It is shown as a fact.

There are no pre-checks. A dossier that fails the research quality gate never reaches `RESEARCH_REVIEW`: the research job fails (`stage.ts:227`), and the Director handles that failure (below).

**Model output.** `CommissionOutput` is a schema of its own. It has **no verdict field**:
- `scores: [{criterion, score 0–10 integer, reason}]`;
- `hardFailures: [{index (into the profile's list), evidence: claimKeys/sourceIds + text}]`;
- `rights: RightsScreen` (§3.5);
- `resolvable: boolean`, plus `moreResearch: string` (the brief, when resolvable);
- `summary`.

`Judge.judge()` selects the output schema by gate.

**Code decides.** `decideCommission(profile, out, ctx)` is pure:

```
score   = weightedScore(scores, rubric)                       (weighted mean, verdict.ts:150)
fatal   = { 'floor:'+k | score_k ≤ FATAL[k] }                 (evidence ≤ 5, runtime ≤ 4)
hard    = out.hardFailures ∪ rightsHardFailures(out.rights) ∪ fatal
floorsMet = ∀k: score_k ≥ FLOOR[k]
band    = score ≥ strongAt ∧ floorsMet ? STRONG : score ≥ reviewAt ? REVIEW : REJECT
if hard ≠ ∅                                               → REJECT,    REJECTED (resolvable = out.resolvable ∧ no rights failure)
else if band = STRONG                                     → PASS,      ACCEPTED
else if band = REVIEW ∧ out.resolvable ∧ moreResearchUsed < EPISODE_LOOPS.moreResearch (1)
                                                          → SEND_BACK, MORE_RESEARCH (brief = out.moreResearch)
else if band = REVIEW                                     → REJECT,    RESERVE   (resolvable = out.resolvable)
else                                                      → REJECT,    REJECTED  (resolvable = out.resolvable)
```

At L1, **only STRONG with every floor met commissions a story**. A REVIEW-band candidate gets one more research round and then goes to RESERVE. It never takes a slot at L1. The model never computes the mean, the band or the verdict. `finalizeJudgement()` (`verdict.ts:170`) gains a `COMMISSION` branch that calls `decideCommission` and stores the code's verdict, which is the only place `REJECT` is ever written.

**Research failures** (no Judgement). The research stage's quality throws become one typed error: `ResearchInsufficientError extends NonRetryableError`, with a `kind`. The runner's retry behaviour is unchanged. The research module exports `RESEARCH_FAILURE_KINDS` and `researchFailureKind(jobError)` from `modules/research/src/index.ts`. The runner stores `<name>: <message>` (`runner.ts:49`), and the message starts with `[<kind>]`. The kinds:

| Kind | Throw site (`modules/research/src/stage.ts`) |
|---|---|
| `QUALITY_GATE` | `:227` |
| `THIN_PLAN` | `:377` |
| `NO_SOURCES` | `:460` |
| `TOO_FEW_DOCUMENTS` | `:565` |
| `NO_EVIDENCE` | `:915` |
| `COST_CEILING` | `CostCeilingError` (`:52`, thrown at `:1118`) |

When a story project is `FAILED` from `RESEARCHING` and its last RESEARCH job's error has one of these kinds, the Director writes these:
- a ledger row `research-failed:<jobId>`: `RESEARCH / REJECTED`, reason "The evidence is insufficient" (for `COST_CEILING`: "the story needs more research than its budget allows"), `resolvable: true`, evidence `{researchFailure: {kind, message}}`;
- `archived_at` on the project;
- a replacement (§3.7).

This is not escalated. Any other FAILED research (provider outage after retries, a bug) escalates as today. The Autopilot's FAILED branch (`autopilot.ts:205-209`) skips escalation for an `EPISODE_STORY` that failed from `RESEARCHING`. It leaves that project to the Director, whose sweep escalates any other failure once.

**Applying the verdict.** The Autopilot changes only the story project. The Director derives the candidate and the ledger from the Judgement (§1.9).

| Verdict | The Autopilot on the story project | The Director derives |
|---|---|---|
| PASS | `recordApproval(RESEARCH, APPROVED, 'judge')` → `RESEARCH_COMPLETE`, then mining as usual | candidate `ACCEPTED`, commission score and band; ledger `commission:<id>` ACCEPTED |
| SEND_BACK | budget check for `RESEARCH`; appends the brief to `project.metadata.editorialBrief`; `recordApproval(RESEARCH, REJECTED, 'judge')`, which moves the project to `RESEARCHING` (the gate's `onReject`, `pipeline.ts:58`); then enqueues `RESEARCH`. A crash in between is covered: the Director ensures RESEARCH for a `RESEARCHING` story with no active RESEARCH job. | candidate `RESEARCHING`; ledger `commission:<id>` MORE_RESEARCH |
| REJECT | sets `archived_at` (the status is left as it is) | candidate `RESERVE` or `REJECTED`; ledger `commission:<id>`; a replacement (§3.7) |
| ESCALATE | unchanged; escalates as today | `holdReason` (the Judge could not decide: the model was unavailable, or a rights question was flagged `needsCounsel`) |

The brief goes into `editorialBrief`, not `researchBrief`. Today `editorialBrief` feeds only the brief (`stage.ts:177`), while `researchBrief` also feeds the focus areas (`:178`), which are part of the read cache key (`:803`). Keeping the brief out of the focus areas keeps the cache key, so the second round re-reads only new sources (§4.2).

**Autopilot plumbing for the new gate** (`modules/judge/src/autopilot.ts`):
- `gateOf(status, kind)` returns `COMMISSION` for `RESEARCH_REVIEW` on `EPISODE_STORY`. `GATE_OF_STATUS` (`:77`) stays as the FILM table.
- `APPROVAL_GATE_OF: Record<JudgeGate, ApprovalGate>` replaces the cast `gate as ApprovalGate` in `pass()` (`:341`): COMMISSION maps to RESEARCH, EPISODE and EPISODE_FINAL are never applied by the Autopilot, and every other gate maps to itself.
- `CYCLE_GATE.COMMISSION = 'RESEARCH'` and `REVISION_STEP.COMMISSION = 'RESEARCH'` (`:93`, `:96`). The latter relies on 2B #8, which makes RESEARCH a budget-checked `PaidStep`.
- `sendBack()` gains the COMMISSION case above.
- `SEND_BACK_LIMITS` (`budget.ts:49`) += `COMMISSION: 1, EPISODE: 2, EPISODE_FINAL: 1`, from `EPISODE_LOOPS`.
- `COMMISSION` is never a human gate. `RESEARCH` stays human for FILM unless `fromApprovedIdea`.

### 3.3 Pitch estimate versus post-research scoring

| | Pitch estimate | Post-research score |
|---|---|---|
| Who | The pitch writer (creator) | The Judge (independent), with code deciding |
| From | The model's recall plus 2 probe searches | The research dossier (verified claims, sources, quality report) |
| Stored | `episode_candidates.pitch_scores`, `pitch_score` | `commissioning_decisions.scores`, `score`, `band`; `episode_candidates.commission_score` |
| Used for | Choosing which candidates to research first, and in which order replacements are tried | Accepting or rejecting. **The only score that commissions a story.** |
| Cost (ESTIMATE, §11.3) | ≈ $0.05 per candidate | ≈ $3.25 per candidate (research $3.10 plus COMMISSION $0.15) |

The gap between the two (`commission_score − pitch_score` per criterion) is recorded on the frame project as a `PITCH_CALIBRATION` event when commissioning ends. Later work can use it to weight pitch estimates per criterion. Nothing in this design acts on it automatically (mandate §13: do not overreact).

### 3.4 The resurfacing guard

`resurfacingGuard(snapshot, candidates)` in `modules/judge/src/episodes/guard.ts` is pure over a snapshot that `loadGuardSnapshot(db, channelId, {episodeId})` reads once per pitch (built in A4; hardened in A4b, SW-018):

1. Load the newest ledger row per `story_key` for the channel, leaving out the guard's own rows (`guard:`): they are an audit record only, and read back they would hide the sources of the decision they repeat or spread a retirement matched by title to another story. Load also the catalogue's `story_key`s and titles, and the open episodes' candidate keys and titles. For each rejection new evidence can lift (below), load what the channel already knows of the story, set-based (one query for the candidates' projects, one for the sources, whatever the number of stories): the stored sources the rejection's `evidence.sourceIds` name, and every source of every project the story was researched in on this channel (the projects its ledger rows name, and those of its candidates in any episode of the channel), by URL and title.
2. A candidate **matches** a prior story when its `storyKey` is equal, or when the existing `repeats()` (`ideas.ts:140`) finds the prior title or subject in `title + ' ' + subjectKey`. `repeats()` is the overlap coefficient over `ideaWords()` (`:127`), at `DUPLICATE_OVERLAP` 0.5 (`:40`), with at least two shared content words. That is the same rule single-film ideas use, so the two systems agree on what a repeat is.
3. Decide per match:
   - Retired → drop.
   - `REJECTED ∧ ¬resolvable` → drop.
   - The owner's strike at Gate 1 (the newest row is a `strike:` row) → drop as `STRUCK`, whatever the pitch names, and search for nothing. A strike is the owner's to lift, and nothing in the pitch lifts one (a dashboard control for the owner comes in a later package). The pitch writer is told so: a struck story is listed among the stories never to pitch.
   - Any other `REJECTED ∧ resolvable` → admit only on a cited source that is **found**, **new** and **not already known**:
     - *Cited.* `newEvidence` names a public URL (it keeps a parenthesis it opens, and loses the punctuation after it), or a title in quotes. Nothing else in the text counts: a date, a count or a claim that something happened since the decision admits nothing, because no search can check it. A quoted title cites a source only when it says more than the story's name and a date: at least two content words that are neither the story's own (the words of its subject key and of the titles it is or was pitched under) nor a date's (the names of the months and the days, whole or shortened, and numbers). So "March 2026", "<the story> 2026" and "<the story> update" cite nothing: every page of that month, or about the story, carries them. A pitch that cites no source is dropped as `NO_NEW_EVIDENCE` ("resurfaced without new evidence"), and nothing is searched for.
     - *Not an encyclopedia's page.* A living reference page is about a story for as long as the story has been known and is rewritten all the time, so the date a search gives it is the date of its last edit. `LIVING_REFERENCE_HOSTS` (in `guard.ts`, the one place) is a short, closed list of general encyclopedias and their mirrors, subdomains included. A cited URL on one of them is no citation (a pitch that cites nothing else is dropped with "all it names is an encyclopedia's page", unsearched), and a search result from one of them never shows a source as new.
     - *Not already known.* The known sources are those the rejection rests on and every source of the story's research (step 1), compared by canonical URL and by title. A title is compared the same way wherever it comes from, a citation or a search result: by what the two titles say beyond the story's own words (`storyWordsOf`), because every page about the story names it. The two are the same source when the remainders are equal, one holds every word of the other (the stored title with a site's name after it), or they share two words or more and `repeats()` holds (reworded). A stored title that is only the story's name identifies no page: a new article that names the story is not that page, and a page titled only with the story's name is known by its address alone. A citation that is one of them names nothing. A search result that is one of them shows nothing new, whatever date and address it carries: the same page on a mobile host, with a query string, as `index.html` or as an archive copy is the same source.
     - *Found.* A search result shows the cited URL (by its canonical form) or the cited title (by its words). The probe's own find results are read first; while they show no new source, every cited source is searched for in turn (basic searches, each checkpointed, through `ctx.callProvider`): the addresses first, each as it is, then each title in quotes with the story's name, at most `EVIDENCE_SEARCHES` (3) a story, stopping once a result shows a new source. Not found → drop, "the new evidence it names could not be found".
     - *About the story.* The result that shows the citation must carry, in its title, its address or its excerpt, two content words of the story's name or titles (`storyWordsOf`: date words and numbers do not count); one is enough where the story's name, its key, is a single content word. One shared word of a longer name is a common word as often as not ("great", "disaster", "wave"). A page that shares two common words or a date with the citation, and one common word or nothing with the story, is no evidence for it → drop, "the page a search shows for the source it names says nothing of the story". This fails closed on purpose.
     - *New.* The result that shows it carries a `publishedDate` after the decision's date (the ledger row's `createdAt`) and not after the job's clock. A result with no `publishedDate`, or one that names no moment (`publishedAt`: an ISO date or date-time, or an HTTP date, whose day and time are on the calendar: "2026-02-30" and "24:00" are not, and a parser would roll each over to a later day), or one on or before the decision, or one after the job's clock, is not new and does not admit: the story's best-known pages, which a search for the story always returns, are as old as the story. The drop's reason says which ("the search gives no date it was published", "it was published on …, not after the decision of …", or "the search dates it …, a day that has not come").
     - The admission records the citation and the result that showed it as new (`admittedOver[].source`, `.found: {url, publishedDate}` in the job's result).
     - A date alone never admits a story. No date is read from the pitch's text at all; the only date the guard reads is a search result's `publishedDate`.
   - In the catalogue (already made) → drop unless the pitch marks its `angle` as new **and** the Judge later scores originality ≥ 7. Below that, the profile's hard failure "duplicates existing work without a meaningful new angle" rejects it at COMMISSION.
   - Open in another episode → drop.
4. Every drop is returned in the job result (`guardDrops`). The Director writes an audit row (`guard:<episodeId>:<candidateKey>`: `PITCH / REJECTED`, `decidedBy 'code'`, the drop's reason, `resolvable` and `retired` copied from the prior row) only for `RETIRED`, `REJECTED`, `STRUCK` and `NO_NEW_EVIDENCE` drops (`GUARD_LEDGER_RULES`). `CATALOGUE` and `OPEN_EPISODE` drops get no row: the DROPPED candidate and the job result are their record. The guard never reads a guard row back (step 1).

Themes have their own guard (`themeGuard(snapshot, theme, now)`). A theme whose `themeKey` equals an open episode's, or one denied in the last 90 days, is rejected inside the pitch job, and so is one that rewords such a theme. Two themes repeat by their words (`rewordsTheme`) only when both hold: `repeats()` finds most of their content words shared, and they share a subject. A theme's subjects (`themeSubjects`) are its first two content words, a leading count or one of a closed list of modifiers aside (number words and digits; more, most, great, famous, real, these, those, history's, world's), each without its plural ending (every trailing s, and the "es" after a sibilant: "witnesses" and "witness", "hoaxes" and "hoax"). Two themes share a subject when the first of the shorter theme's is among the other's two. So "Experiments gone horribly wrong", "When experiments go horribly wrong", "Experiments that went terribly wrong" and the denied theme with a word in front ("Science experiments …", "Five experiments …", "More experiments …") repeat "Experiments that went horribly wrong", while a theme on another subject is another theme whatever frame it shares: "Rescues that went horribly wrong", "Maps that changed the world" beside "Inventions that changed the world", "Animals that fooled the world" beside "Hoaxes that fooled the world", "Discoveries nobody saw coming" beside "Disasters nobody saw coming". The job asks for another theme in its one allowed top-up.

### 3.5 The rights and legal screen

The Judge fills `RightsScreen` at COMMISSION from the dossier. Code decides, in `rightsHardFailures()`:

| Field | Hard failure ("Rights or policy issues cannot be resolved") when |
|---|---|
| `livingPrivatePersons: string[]` (named, not public figures) | any named private living person is central to the story |
| `minorsIdentified: boolean` | true |
| `activeLitigation: boolean` (named living parties) | true |
| `defamationRisk: NONE·LOW·HIGH` | HIGH |
| `recentTragedy: boolean` (deaths < 10 years ago) | never on its own: passes with risk flag `SENSITIVE_TOPIC`, measured tone required in the script brief |
| `needsThirdPartyMedia: boolean` (the story cannot be told without footage or photos the channel cannot license) | true (the channel is fully illustrated: SAY_WHAT.md §7) |
| `realPersonLikeness: boolean` | never: flag `REAL_PERSON_LIKENESS`; the storyboard rules already forbid a generated likeness of a real person |
| `policyFlags: string[]` (platform policy: graphic violence, self-harm, …) | any flag the Judge marks `unresolvable` |

`needsCounsel: true` (the Judge cannot decide) results in ESCALATE to the owner. Rights failures always set `resolvable = false`. The screen is stored in the ledger's `evidence.rights` and copied to `catalogue_stories.rights`.

### 3.6 Commissioning after research

Hard failures can surface later. Code checks them, and each one writes a ledger row at its stage. The floors come from the format, never from constants:

- `floorSec = minutesEach.min × 60 × 0.9` (216 s for Say What?'s 4 min);
- `ceilingSec = minutesEach.max × 60 × 1.1` (462 s for 7 min).

| Stage | Check | Outcome |
|---|---|---|
| STORY (architecture approved) | `estimatedDurationSec < floorSec` | `STORY / REJECTED`, "The runtime would need padding", resolvable true (key `runtime:<projectId>:STORY:<version>`) |
| SCRIPT (script approved) | script `estimatedDurationSec < floorSec` | the same at SCRIPT |
| SCRIPT | script `estimatedDurationSec > ceilingSec` | not a rejection: the SCRIPT gate's runtime criterion sends it back to tighten (existing `reviseScript`) |
| EPISODE | the Judge drops the story from the running order, or the measured checkpoint drops it (§5.5, §5.6) | `EPISODE / RESERVE` (key `order:…`) |

`belowFloor(project, artifact, format)` lives in `modules/judge/src/episodes/runtime.ts` and is pure. The Autopilot calls it before starting the next paid step of an `EPISODE_STORY` at `STORY_APPROVED` or `SCRIPT_APPROVED`. When it is true, the Autopilot nudges the Director and starts nothing, so no script or narration money is spent on a story that is about to be rejected. The Director writes the ledger row, archives the project, and replaces the story.

### 3.7 Replacements and bounded loops

`pickReplacement(episode, candidates, accepted)` is pure:
1. Take the next `PITCHED` candidate by rank whose `subject`, `era` bucket and `region` do not all repeat any ACCEPTED story's.
2. Failing that, the next `PITCHED` candidate by rank.
3. Failing that, a `RESERVE` candidate of this episode whose commission outcome was **ACCEPTED**. That means a released standby, or a story dropped for length rather than by the Judge. Its project is re-activated (`archived_at` cleared, which counts as a commitment, §11.2). If its COMMISSION Judgement is older than 30 days, the Director first re-runs COMMISSION on the existing dossier (≈ $0.15), and anything but PASS leaves it in reserve. A REVIEW-band reserve is never used at L1.
4. Failing that, a repitch: `EPISODE_PITCH {mode: 'TOP_UP', want: 4}` with the theme fixed.

The bounds are code constants, `EPISODE_LOOPS` (`modules/judge/src/episodes/loops.ts`):

| Loop | Bound | When exhausted |
|---|---|---|
| Replacements per episode | `replacements` = 3 | Escalate: "only N of 5 stories passed commissioning for theme X". The owner can approve a repitch, proceed with the stories at hand (never fewer than the format's `stories.min`), or cancel. |
| Repitches per episode | `repitches` = 1 | as above |
| More research per candidate | `moreResearch` = 1 | REVIEW band → RESERVE |
| Pitch top-up inside one pitch job | 1 extra call | weak pitch flagged at Gate 1 |
| Runtime adjustments per episode (sixth story, standby promotion, drop, tighten) | `runtimeAdjustments` = 2 | escalate with the measured numbers |
| EPISODE gate send-backs | `episodeSendBacks` = 2 | escalate |
| Frame SCRIPT send-backs | `SEND_BACK_LIMITS.SCRIPT` = 2 | escalate |
| EPISODE_FINAL send-backs | `finalSendBacks` = 1 | Gate 2 with the faults listed |
| Story gates | existing `SEND_BACK_LIMITS` | existing escalation |
| Jobs | `maxAttempts` 3 with backoff (`retryDelayMs`) | job FAILED → the Director escalates, except research quality failures (§3.2) |
| Director advance | ≤ 8 actions per call, lease 300 s | next sweep |

Budget refusals also stop loops. A replacement, a standby, a sixth story or a re-activation is started only when the episode can commit a whole story cap (§11.2).

---

## 4. Research economics

### 4.1 The 4–7 minute story preset (delivered by 2B #1)

Plan Stage 2B #1 makes the research config depend on the format. This design does not build a parallel mechanism: it states the values the anthology needs, as **acceptance criteria for 2B #1**, and consumes them. The config for a project whose format is ANTHOLOGY:

| Setting | Default (10–15 min) | STORY preset (4–7 min) | Why |
|---|---|---|---|
| `maxQuestions` | 12 | 6 | one story, not a film's worth of context |
| queries per question | 4 (hard-coded, `stage.ts:374`) | 3 (`maxQueriesPerQuestion`) | 18 searches in all |
| `resultsPerQuery` | 8 | 6 | |
| `maxSourcesToRetrieve` (full-text fetches) | 45 (`RESEARCH_MAX_SOURCES`) | 12 | |
| `maxPerDomain` | 3 | 2 | diversity with fewer sources |
| `maxDocumentChars` | 100,000 | 36,000 (≈ 9k tokens per read) | read cost |
| `maxOpenAccessLookups` | 10 | 3 | |
| `maxCostUsd` | 40 (`RESEARCH_MAX_COST_USD`) | **4.50**, further capped by the story's remaining budget (2B #8) | KI-61: research spend was unbounded against the per-video cap |
| `effort` | plan high, triage medium, read medium, synthesize high, review high | plan high, triage medium, **read low**, synthesize high, normalise medium, review high | the read calls are 12 of the ≈ 17 calls, and adaptive thinking is billed as output |
| gate `minClaims / minKeyClaims` | 25 / 8 | 12 / 4 | |
| gate `minCitedSources / minHighTierSources` | 12 / 4 | 6 / 2 | |
| gate `minSourceTypes / minDomains` | 3 / 8 | 2 / 4 | |
| gate `generalWebShare` warn/fail | .25 / .40 | unchanged | |

Model calls per run: plan 1, triage 1, read 12 (one per source), synthesize 1, normalise 1, coherence review 1. That makes **≈ 17 calls**. The resolved config is recorded in the dossier's provenance (2B #1 acceptance), so a dossier records the limits it was made under.

### 4.2 Expected cost (ESTIMATE)

**Prices** come from code:
- Tavily is $0.008 per credit (`TAVILY_USD_PER_CREDIT`, `tavily.ts:8-12`). An advanced search costs 2 credits, and an advanced extract 2 credits per 5 URLs.
- The research model is `AI_MODEL` (the creator model), priced at $4 in / $20 out per MTok (`packages/providers/src/anthropic/anthropic.ts:34`).

**Thinking tokens.** The creator model always uses adaptive thinking (`anthropic.ts:22`), and thinking is billed as output. This design assumes **+2k output tokens per call at effort low, +4k at medium and +8k at high**. The first live run measures the real figures (§11.4).

| Item | Quantity | Cost |
|---|---|---|
| Tavily | 18 advanced searches × 2 = 36 credits; extract 12 URLs = 3 batches × 2 = 6 credits; open access 3 × 4 = 12 credits; 54 credits in all | $0.43 |
| Plan (high) | 3k in / 4k + 8k out | $0.25 |
| Triage (medium) | 12k in / 3k + 4k out | $0.19 |
| Read (low) | 12 × (9k in / 1.8k + 2k out) = 12 × $0.112 | $1.34 |
| Synthesize (high) | 30k in / 7k + 8k out | $0.42 |
| Normalise (medium) + coherence review (high) | 15k in / 3k + 4k out; 10k in / 3k + 8k out | $0.46 |
| **Per story research run** | | **≈ $3.10** (ceiling $4.50) |
| Read at effort medium instead of low | 12 × 2k more output | +$0.48 |
| A "more research" round: new plan and triage, ≈ 38 credits, ≈ 6 new sources read (the rest come from the read cache, because the brief goes to `editorialBrief`, §3.2), synthesis, normalise and review | | ≈ $2.30 |
| **Per episode**: 5 accepted + 1 rejected after research (expected) + 0.3 more-research rounds | 6 × $3.10 + 0.3 × $2.30 | **≈ $19.30** |

The default config would cost roughly three times as much per run (45 sources at 100k chars), and its cost has never been measured (KNOWN_ISSUES KI-61). The first end-to-end run records the real figure per run (`provider_calls` by `job_id`). If it differs by more than 30%, the preset is retuned in the guide.

### 4.3 Where the config is read

Nowhere new. 2B #1 resolves the research config from the pinned profile and the project's format inside `createResearchStage` (`modules/research/src/stage.ts`, wired at `apps/api/src/container.ts:176`). 2B #8 caps `maxCostUsd` by the project's remaining budget. The anthology adds only the error typing in §3.2 (`ResearchInsufficientError`, `RESEARCH_FAILURE_KINDS`, `researchFailureKind`) and the index export, which work package A5 owns. A FILM project's research is unchanged.

---

## 5. Episode selection and runtime control

### 5.1 When

The EPISODE gate runs when every slot story is `SCRIPT_APPROVED`. At that point each story's hook, payoff, runtime estimate and claims are known. No narration, storyboard or render money has been spent, because the stories hold at `SCRIPT_APPROVED` (§1.5). Dropping a story here therefore costs only its research, story and script steps (≈ $6.50, §11.3).

### 5.2 The running-order proposal and the estimated runtime (code)

`proposeRunningOrder(stories, format)` in `modules/judge/src/episodes/running-order.ts` is deterministic. It returns `{order, search}`: the running order, and how it was searched for (rule 3).

1. **Opener**: the story with the highest COMMISSION `curiosity` score, with the probe's `preferredHits` as the tiebreak, excluding `tone = TRAGEDY`. This implements "open with a strong, broadly appealing story".
2. **Closer**: the highest `commission_score` among the rest. This implements "keep a top story for the end".
3. **Middle**: every permutation of the remaining 3 (or 4) stories (≤ 24) is scored by adjacency penalties over the full sequence:
   - same `subject` +3;
   - same era +2: the same century (`eraCentury`). This is not the pitch's era key (§3.1), which keeps each decade apart;
   - same `region` +2;
   - same `tone` +2;
   - two `TRAGEDY` stories adjacent +3.

   Ties go to the order with the larger `commission_score` earlier. The lowest penalty wins.

   Every arrangement is tried for up to 8 stories (`search: 'EXACT'`). A format may tell up to 12, where that is factorial work. Above 8 the search is bounded (`search: 'BOUNDED'`): for each opener and closer the rules allow, a dynamic programme over the sets of middle stories finds the lowest penalty exactly, and ties go position by position to the story the Judge put earlier (§5.5), then to the larger `commission_score`. The penalty is the one the exact search would find; only the choice among equal orders is coarser.
4. **Hard rule**: a penalty ≥ 3 on any adjacent pair is an `orderProblem` ("two similar stories side by side").
5. **Estimated runtime**: `estimateSec = Σ story script estimatedDurationSec + connective midpoints`. The midpoints come from the format's parts: cold open, intro, (n − 1) transitions and conclusion, each at the midpoint of its `seconds` range. For Say What? that is 4 + 20 + 10 × 4 + 67.5 = 131.5 s with five stories (111.5 s with three, 141.5 s with six) since its title-flash opening (SW-033: a 3–5 s title flash, a 15–25 s intro); with the teaser opening before it, 45 + 30 + 10 × 4 + 67.5 = 182.5 s. An episode is estimated on the format in its own `settings` (snapshotted at its pitch), so a running episode keeps its numbers. The window is the format's `totalMinutes` (25–36 min). With `window = max − min`:

| Estimate | With 5 stories | With 6 stories |
|---|---|---|
| below `min` | `storiesTarget = 6` and back to `COMMISSIONING` for one slot, if the episode can commit a story cap (§11.2). Never pad. | escalate (the theme's stories are too short) |
| `min` to `min + 0.25 × window` (25–27.75 min) | commission one **STANDBY** candidate, if the budget commits it. It runs to `SCRIPT_APPROVED` and holds there. The order is judged on the five stories. | in window |
| inside the window above that | in window | in window |
| above `max` | the longest story's SCRIPT is sent back to tighten (`reviseScript` with "cut to N s"); escalate when it cannot be cut that far (below) | drop the weakest by `commission_score` (→ RESERVE) |

The two columns are the number of stories the episode was **pitched** for (five; three for a pilot, §5.7) and one story more, the one the Director may add. The runtime functions take the pitched number (`pitchedStories`) from the `EPISODE_CREATED` event's `storiesTarget`, which never changes. They never take the column `episodes.stories_target`: that is the stories the episode tells now, and the Director raises it when it adds a story. The number comes from event JSON, so the functions check it: anything but a positive integer is refused with a `RangeError` that names the value.

The **story limit** is one story more than pitched, and never more than the format's `stories.max`. An episode pitched with `stories.max` is at its limit from the start. Below `min` it escalates. In the standby band it is in window and commissions no standby, because that standby could never be promoted.

Commissioning the standby is not a runtime adjustment (§5.6); promoting it is. A standby is commissioned only while one adjustment is left, so that it can still be promoted.

"Cut to N s" never asks for less than the format's story minimum (`minutesEach.min × 60`, 240 s for Say What?). N is the story's script length less the excess, computed in whole milliseconds and rounded down to a whole second (`tightenToSec`).

A check never says tighten when the story cannot be tightened. When the longest story cannot lose the excess and stay at or above the story minimum, no story can. The rules drop a story only from an episode that tells more than it was pitched for, so at the pitched count there is no drop to fall back on: the check **escalates**. Telling fewer stories than the owner approved is the owner's call. That escalation is not a runtime adjustment (§5.6).

The standby exists because a script estimate is only an estimate. The measured narration (§5.6) can come in ≈ 10% short, and a 25.5-minute estimate could then become a 23-minute episode. The 25% band (2.75 min, 11% of the floor) matches that error. Commissioning the standby while the others are being ordered costs its research, story and script steps (≈ $6.50). That is the price of not stalling the episode for ≈ 1.5 h later. A standby that is not needed is released to RESERVE, and its story can serve a later episode once the compilations work allows that.

The result is written as `episode_segments` rows for `orderVersion n`: COLD_OPEN(0), INTRO(1), S1, T1, S2, T2, …, S5, CONCLUSION, with `planned_sec` from the format's parts. Rows of earlier versions become `SUPERSEDED`. The estimate is recorded as `EPISODE_RUNTIME_CHECKED {stage: 'ESTIMATE', orderVersion, estimateSec, stories: [{key, sec}], action}`.

### 5.3 The rubric (`episode.1`, `passScore 7`)

| Criterion | Weight | passAt | Question |
|---|---|---|---|
| `cohesion` | 2 | 6 | Do the stories belong under the theme, so the theme promises something each one delivers? |
| `variety` | 1.5 | 6 | Do subject, era, geography and tone vary from story to story, with no two similar stories adjacent? |
| `ordering` | 1.5 | 6 | Does it open with a strong, broadly appealing story and keep a top story for the end, with an escalating middle? |
| `cold-open` | 1.5 | 6 | Are there at least three arresting, verified moments across the stories that can be teased without spoiling a payoff? |
| `transitions` | 1 | 5 | Does each story's payoff offer a natural bridge to the next story's hook? |
| `ending` | 1.5 | 6 | Does the last story land, and can the conclusion tie the episode together with a last surprise? |
| `runtime` | 1 | 6 | Does the total fit 25–36 minutes without stretching any story? (Code computes this; it is shown to the model as fact.) |
| `appeal` | 2 | 6 | Would the channel's audience click this episode and stay to the end? |

**Digest**: theme and logline; for each story in order, its title, subject/era/region/tone, commission score, central question, first two and last two script blocks (hook and payoff), runtime estimate and top three claims (verdicts); the computed runtime and penalties.

### 5.4 Pre-checks (code, no model call)

- `orderProblems ≠ ∅`: a SEND_BACK by code with the fix `{target: 'order', instruction: 'reorder'}`. Code applies `proposeRunningOrder` again with the offending pair forbidden.
- An estimate outside the window that §5.2 could not resolve (six stories still short, or the runtime adjustments used up): ESCALATE.
- Any slot story not `SCRIPT_APPROVED`: no judgement (not ready).

The EPISODE Judgement is keyed `(frame, EPISODE, artifactId = episodeId, artifactVersion = orderVersion)`, so a replayed advance reuses it.

### 5.5 What SEND_BACK and ESCALATE do

The Judge's fixes carry `target`:

- `order`: positions are proposed as `S3,S1,S2,S5,S4`. Code validates the proposal against §5.2 rules 1–4, writes `orderVersion + 1` and judges again. An invalid proposal falls back to the code proposal, with the Judge's preference as the tiebreak.
- `story:<Sk>`: the story is dropped from this episode. Its candidate becomes `RESERVE`, with ledger `order:<episodeId>:<orderVersion>:<candidateKey>` (`EPISODE / RESERVE`, the Judge's reason), and its project is archived. If a standby exists, it is promoted into the slot. Otherwise the episode goes back to `COMMISSIONING` for one slot (a replacement, §3.7), then `SCRIPTING`, then `ORDERING` again.
- At most 2 send-backs (`EPISODE_LOOPS.episodeSendBacks`). The third time, or on an ESCALATE verdict, the Director sets `holdReason` to the Judge's summary. One inbox item asks the owner to proceed anyway, replace story X, or cancel. Proceeding writes a ProjectEvent `EPISODE_ORDER_OVERRIDDEN` on the frame project (actor = owner) and moves on to `NARRATING`.

PASS moves the episode to `NARRATING`.

### 5.6 The measured runtime checkpoint (`NARRATING`)

In `NARRATING`, the Director releases the `SCRIPT_APPROVED` holds of the slot stories (not of a standby). The Autopilot narrates each story (with the pronunciation pass, §6.6), the VOICE gate runs, and each story then **holds at `VOICE_COMPLETE`**. No storyboard or render money is spent until the runtime is known.

When every slot story has an APPROVED `VOICE` approval, the Director computes the measured runtime:

```
storySec(s)  = VoiceAssembly.totalDurationMs (schema.prisma:1801) of the approved run / 1000
             + 2 × TRANSITION_MS / 1000            (the member variant's fade in and out, §6.5)
frameSec     = the connective midpoints of §5.2 (the frame is not written yet)
measuredSec  = Σ storySec + frameSec
```

It records `EPISODE_RUNTIME_CHECKED {stage: 'MEASURED', orderVersion, measuredSec, stories: [{key, sec}], action}` on the frame project. The event is keyed by `(orderVersion, set of voice assembly ids)`, so a replay writes nothing new.

| Measured | Action | Next |
|---|---|---|
| in the window | release any standby to `RESERVE` (ledger `order:…`, project archived) | `PRODUCING` |
| below `min` with a standby | promote the standby: a new order version with six stories, the EPISODE gate again, then its narration | `ORDERING` |
| below `min`, no standby, fewer than `stories.max` stories | commission a sixth story (if the budget commits it); a new order version follows | `COMMISSIONING` |
| below `min` with `stories.max` stories | escalate with the numbers | held |
| above `max` with six stories | drop the weakest by `commission_score` (→ `RESERVE`) | `PRODUCING` (new order version; no judge call, because the order rules are re-applied by code) |
| above `max` with five stories | tighten the longest story: rewind it to `SCRIPT_APPROVED` and `reviseScript` with "cut to N s"; SCRIPT gate; narration again | `NARRATING` |
| above `max` with five stories, and the longest cannot be cut that far | escalate with the numbers | held |

"Five" and "six" stories are the pitched count and one story more, as in §5.2. The tighten row's "cut to N s" has the floor of §5.2: when the longest story cannot lose the excess above the story minimum, the check escalates instead, and no adjustment is counted.

The runtime adjustments are exactly these four: adding a story, promoting the standby, dropping a story and tightening a story. Each counts against `EPISODE_LOOPS.runtimeAdjustments` (2), whether the estimate (§5.2) or the measured check asks for it. "In the window" does not count. Neither does an escalation, nor commissioning the standby. With the adjustments used up, a check that would make one escalates.

The count a check is computed with leaves that check out. On a replay, when a check with the same key is already recorded, the Director acts on the recorded check and does not compute it again.

**The frame starts only after this checkpoint.** It is written for the final order and the measured story lengths. After the frame's VOICE gate, the Director checks again with the frame's own measured narration in place of the midpoints. A total outside the window at that point escalates. It cannot be fixed by adding or dropping a story without rewriting the frame, which is the owner's call.

---


### 5.7 Pilot episodes: fewer stories (owner decision, 2026-12-03)

The owner chose a **three-story pilot** for the first live episode, and five-story episodes after it.
The machinery is the same; only the episode's numbers change. Nothing here is a second format.

- **Story count.** The pitch request (Gate 1, `POST /api/episodes`, or the scheduler's pitch) may
  carry `stories` (an integer from 3 to the format's `stories.max`). It is snapshotted into
  `episodes.stories_target`. Absent, it is the format's `stories.count`. The scheduler never pitches
  a pilot on its own: a pilot is always asked for.
- **Runtime window.** With `n = stories_target` and `c` the format's `stories.count`, the window is
  the format's `totalMinutes` scaled by `n / c` and rounded to the nearest half minute. For Say What?
  a three-story pilot runs **15–21.5 minutes** (five stories: 25–36). Every rule in §5.2 and §5.6
  applies with `n` in place of 5: below the window the Director adds one story, near the floor it
  commissions a standby, above the window it tightens or drops. A pilot never pads.
- **Caps.** The episode cap is `production.episodeCapUsd × n / c` unless the request names a lower
  one, and it is snapshotted into `episodes.episode_cap_usd` like any other. The story cap is
  unchanged. For Say What? (ESTIMATE, §11.3): expected ≈ $45, cap ≈ $66.
- **The running order** (§5.2) works for any `n ≥ 3`: an opener, a closer and the permutations of
  the `n − 2` stories between them (one for a pilot).
- **Reporting.** The episode page and the cost report show "pilot" and the story count, so the
  measured costs and runtimes of the pilot set the full episode's caps (§11.4).

## 6. Per-story production

### 6.1 The story project

When the Director commissions a candidate, it creates the story project in one transaction through `ProjectService.createProject(raw, actor, extra, tx)`. `extra` is `{kind: 'EPISODE_STORY', episodeId, channelId, channelGuideId: episode.channelGuideId, format: 'ANTHOLOGY'}`, and the same transaction sets `episode_candidates.project_id`. The episode exists by then, so the story project is inserted with its `episode_id` set. Only the frame project needs the three-step insert of §3.1: the frame with `episode_id` null, then the episode, then the frame's `episode_id`.

- `title = candidate.title`, `topic = premise`, `description = hook`.
- `target_minutes_min = floor(minutesEach.min)`, `target_minutes_max = ceil(minutesEach.max)` (§2.4).
- `metadata.researchBrief = [angle, evidenceNotes, rights cautions]`. Through 2B #1 these join the profile's focus areas.
- `metadata.episode = {episodeId, candidateKey}`.

Its `LanguageVersion('en')` is created with it. The next advance ensures `RESEARCH` (IDEA → RESEARCHING, START). The Autopilot then treats the project like any other, with the deltas in §6.4.

### 6.2 Format-aware limits (delivered by 2B #2)

2B #2 makes the story limits and the story and script configs depend on the project's format. This design builds no parallel heuristic: there is no `isShortForm`, no `storyConfigFor` and no `researchConfigFor` here. It states the values the ANTHOLOGY format needs, as 2B #2's acceptance:

| Limit | Today | ANTHOLOGY story (4–7 min) | File (2B #2) |
|---|---|---|---|
| `STORY_LIMITS.candidates` fail/min/max | 10 / 15 / 30 | 6 / 8 / 14 | `packages/core/src/story.ts:116-129` |
| `STORY_LIMITS.selection` min/max | 5 / 10 | 3 / 5 | same; every `selectionProblem` caller passes the limits (§0.1) |
| `mineCount` / `topUpExtra` | 24 / 4 | 10 / 3 | `modules/story/src/config.ts:13,24` |
| `maxTokens.mine` / `.architect` | 64k / 64k | 24k / 32k | same |
| Script `maxTokens.write` | 128k | 48k | `modules/script/src/config.ts` |
| Script target | `runtimeTarget()`: 330 s for 4–7 min | unchanged (≈ 825 words at 150 wpm) | `story.ts:142` |

The cost ceilings of mining, architecture and script come from 2B #8, which caps each step by the story's remaining budget.

### 6.3 Script style for stories

Each story stays **self-contained**, because the catalogue reuses it in other contexts. The connective script carries the episode's voice, and the channel's style (2B #3) applies to every story.

- It opens on its own hook. The architecture's `StoryDesign.coldOpen` line (`contracts/story.ts:152`) is the first block, and nothing comes before it.
- It has a beginning, development, escalation and payoff (the "say what?" moment and its resolution), as the bible requires.
- It never refers to the episode, other stories, the presenter's segments, or the channel: no "welcome back", "next story", "in this episode", "subscribe".
- It carries evidence language and no invented dialogue, motives or thoughts (2B #3, KI-74).

A deterministic lint in `modules/script/src/rules.ts` flags a block of an `EPISODE_STORY` script matching `/\b(welcome back|next (story|up)|this episode|previous story|subscribe|like and)\b/i`. A match is a blocking quality issue, so the script engine's own repair or the SCRIPT gate fixes it before approval. The script prompt gets one added paragraph for `EPISODE_STORY`, stating the self-containment rule and the shape of a story within the format's `minutesEach` (hook ≤ 20 s, payoff in the last 20%).

### 6.4 Autopilot changes (`modules/judge/src/autopilot.ts`)

| Where | Change |
|---|---|
| `advance()` (`:153`) | Claims the project lease (§1.8) before `run()`, and returns at once if another process holds it. The in-memory `running` map (`:138`) stays as the in-process fast path. |
| `context()` | Loads `project.kind`, `episodeId`, `archivedAt`, and the episode row (status, caps, grants) when there is one. |
| `step()` start | `if (project.archivedAt) return false` |
| `step()` FAILED branch (`:205-209`) | For an `EPISODE_STORY` that failed from `RESEARCHING`: nudge the Director, do not escalate (§3.2). |
| `gateOf(status, kind)` | Replaces direct reads of `GATE_OF_STATUS` (`:77`): `RESEARCH_REVIEW → 'COMMISSION'` for `EPISODE_STORY`. |
| `pass()` | `APPROVAL_GATE_OF[gate]` instead of the cast `gate as ApprovalGate` (§3.2). |
| `sendBack()` | The `COMMISSION` case (§3.2). |
| `STORY_APPROVED`, `SCRIPT_APPROVED` | For `EPISODE_STORY`: `belowFloor()` → nudge the Director, start nothing (§3.6). |
| `SCRIPT_APPROVED` | For `EPISODE_STORY`: hold while the episode is `COMMISSIONING`, `SCRIPTING` or `ORDERING`, or while the candidate is `STANDBY`. No escalation, because this is a planned wait. |
| `startNarration()` (`:400`) | For `EPISODE_STORY` and `EPISODE_FRAME`: run the pronunciation pass first (§6.6). |
| `VOICE_COMPLETE` | `EPISODE_STORY`: hold until the episode is `PRODUCING` (§5.6). `EPISODE_FRAME`: nudge the Director instead of `startStoryboard`. |
| `STORYBOARD_APPROVED`, no render | `EPISODE_STORY`: hold while another member story of the episode has an `ANIMATION_RENDER` QUEUED or RUNNING (§6.7). |
| `judgeRender()` PASS branch (`:487`) | `EPISODE_STORY`: skip `packager.package()`, record `APPROVED` with "story segment ready", and nudge the Director. No Gate 2. |
| `budget()` (`:583`) | The cap is the project's cap (2B #8: `production.videoCapUsd`, for a story the episode's snapshotted `story_cap_usd`) **plus the Director's grants** for this project (`EPISODE_BUDGET_GRANTED` events, §11.2). The check is unchanged: `spentUsd + estimate ≤ cap`. |
| `escalate()` (`:614`) | Dedupes on any ESCALATED event with the same key since `statusChangedAt`, not only the last event (every kind). |

Nothing changes for `FILM` projects except the lease, the `APPROVAL_GATE_OF` table (identical mappings for every existing gate) and the stronger escalation dedupe. Every other branch is guarded by `kind`.

### 6.5 Each story rendered as an episode-member segment

The story's `ANIMATION_RENDER` is the existing job: RenderSpec v2, Remotion, CRF 18, yuv420p, 30 fps, mixed to −14 LUFS and −1 dBTP by `mixAudio` (`mix.ts:574`), then checked by `probeVideo` and `checkVideo`. Its style, visual policy and caption switch come from the profile (2B #6, #10). Its output MP4 is the segment, with no re-render for the episode.

A film's render is built to stand alone. `assembleSpec` (`modules/animation/src/stage/spec.ts:68`):
- prepends a 3 s motion title card (`TITLE_CARD_MS`, `:12`) that fades in;
- cuts into the first shot and fades out the last;
- burns in bold captions (`captions: {words, style: 'bold'}`, `:113`).

Inside an episode, the title card would interrupt every story, and burned-in captions would be duplicated by the episode's sidecar captions. The render job therefore chooses an **episode-member variant** when `ctx.project.kind === 'EPISODE_STORY'` (`modules/animation/src/stage/job.ts:571`):

| | FILM (unchanged) | EPISODE_MEMBER |
|---|---|---|
| Title card | 3 s motion title | none (`titleMs: 0`; `assembleSpec` emits no title scene when it is 0) |
| First shot | cut in after the title | 400 ms fade in from black (`TRANSITION_MS`, `:13`) |
| Last shot | fade out | 400 ms fade out (unchanged) |
| Captions | burned in, bold | **omitted** (`RenderSpec.captions` is optional, `render-spec.ts:616`) |
| Report | as today | `variant: 'EPISODE_MEMBER'`, `narrationOffsetMs = assembled.offsetMs` (new report fields, §2.12) |

**Caption policy: sidecar only.** Episode captions are SRT and VTT files built from word timings (§8.4) and uploaded with the master. Nothing in an episode is burned in, so the cold-open clips cut from story renders (§7.8) never carry captions of the story's own narration under the presenter's voice.

> **Changed by CAPS-1 (SW-041).** The member variant still renders no captions, but a channel whose guide version has a caption look (`visual.captionLook`) has it burned over the whole episode once, at assembly (§8.4), so the cold-open clips still carry none of their story's own words. A film or the sample of such a channel draws the same look in the renderer (`RenderCaptions.look`, cut by the bold rules). `previewStoryCaptions` (`modules/episode-media/src/story-preview.ts`) shows one story's render with its captions burned as the episode will; `storyCaptionPreviewAsset` stores that preview once per render and look, on demand, as a media asset of the story project.

The Director derives the segment from durable facts (§1.9). It sets the STORY segment of the current order to:
- `animationRenderId` and `assetId = render.assetId`;
- `inputHash = 'render:' + renderId` and `durationMs`;
- `narrationOffsetMs` from the report;
- status `RENDERED`.

It then upserts `catalogue_stories` with the approved versions. A story whose render the Judge sends back is re-rendered by the existing ANIMATION send-back loop, and only that story is rendered again (SW-009).

### 6.6 Pronunciation without stopping the episode (KI-73)

Today every detected name blocks a FULL narration (`modules/voice/src/service.ts:209-215`) and the Autopilot escalates it (KI-73). An episode has five stories and a frame, so it would stop for the owner on almost every story. The new `resolvePronunciations(projectId)` in `modules/judge/src/pronunciation.ts` runs before `startNarration` for `EPISODE_STORY` and `EPISODE_FRAME` projects:

1. Load the project's `PENDING` pronunciation entries. Entries are per project.
2. Make **one call** (`task: 'voice.pronounce'`, `JUDGE_MODEL`, effort low, ≈ $0.05) with each term, its kind, the sentences it occurs in, and the claims that name it. It returns `{term, method: DEFAULT|ALIAS|IPA, pronunciation?, confidence 0–1, note}` per term.
3. Each term with confidence ≥ 0.85 is approved through the existing `updatePronunciation(id, {method, pronunciation, status: 'APPROVED', notes}, 'judge')` (`service.ts:616`), which records a `VOICE_PRONUNCIATION_UPDATED` event as today.
4. Terms below 0.85 are collected into **one owner card per episode**: "N names need your pronunciation: …", listing every member project. The project waits at its plan with no escalation per project. When the owner decides them, the next sweep narrates.

FILM projects keep today's behaviour and escalate. The Gate 2 card lists every name the Judge approved, so the owner can hear and correct them (a correction is a word fix, §9.5).

### 6.7 Throughput and wall-clock (ESTIMATE)

`WORKER_CONCURRENCY` defaults to 1 (`apps/api/src/env.ts:36`). Rendering runs at ≈ 7 fps on 4 vCPU, which is ≈ 55 min per 12 min of video (`docs/ANIMATION_ENGINE.md:80`), and it uses every core. Two renders side by side would take as long and double the memory. **One story render per episode runs at a time.** That is enforced by the Autopilot hold in §6.4, not by a new setting. The other worker slots keep the language-model and IO jobs moving.

| Phase, at `WORKER_CONCURRENCY = 3` | Wall-clock |
|---|---|
| Pitch | ≈ 3 min, then Gate 1 (owner) |
| Research, 6 runs, 3 at a time (≈ 15 min each) | 30–45 min |
| COMMISSION, mining, architecture, script (≈ 35 min per story, 3 at a time) | 60–75 min |
| ORDERING and the EPISODE judge | ≈ 5 min |
| Narration and the measured checkpoint | ≈ 10 min |
| First storyboard before the first render | ≈ 10 min |
| Story renders, one at a time: 5 × 5.5 min of video plus look judge and ANIMATION judge. The other storyboards, the frame script and its narration run alongside. | ≈ 2.3 h |
| Frame render, after the last story render (§7.9) | ≈ 17 min |
| Assembly, QA, packaging, FINAL | ≈ 25 min |
| **Total** | **≈ 5 h** (4.5–5.5 h; ≈ 9 h at `WORKER_CONCURRENCY = 1`, where every step runs in sequence) |

The first live run measures each figure (gap `measure-render-throughput`). The episode page reports production time per stage (§11.4).

---

## 7. Connective script and presenter segments

### 7.1 Inputs (`EpisodeFrameContext`, built by code)

- Theme, logline and whyItWorks.
- The running order (`orderVersion`), with each part's length from the format converted to a word budget at 150 wpm (2.5 words/s). For Say What?:

  | Part | Seconds (format) | Words (min–max, target) |
  |---|---|---|
  | COLD_OPEN, title flash (SW-033) | 3–5 | the title, exactly (no word budget) |
  | INTRO (SW-033) | 15–25 | 37–62, 50 |
  | COLD_OPEN, teaser (before SW-033) | 30–60 | 75–150, 110 |
  | INTRO (before SW-033) | 20–40 | 50–100, 75 |
  | TRANSITION (each) | 5–15 | 12–37, 25 |
  | CONCLUSION | 45–90 | 112–225, 175 |

  The opening style is the format's (`openingStyleOf(format)`: the COLD_OPEN part's `style`, TEASER when absent), read from the episode's `settings`.

- The measured story lengths from §5.6, and the room left in the window for the frame. When the stories ran long, the writer is asked to aim for the lower end of each budget.
- For each story, in order:
  - title and central question;
  - the approved script's first 2 and last 2 blocks (hook and payoff);
  - `StoryDesign.coldOpen`;
  - its **tease-able claims**: claims cited by the story's approved script outside the last 20% of its *measured* narration (from the voice assembly's word timings), with verdict ESTABLISHED or PROBABLE (`CLAIM_VERDICTS`, `packages/core/src/enums.ts:158`), keyed `S<n>:<claimKey>`;
  - its payoff claims (cited in the last 20%), marked "never before the story plays" with the parts that play before it.
- The channel profile: identity (tagline "That Actually Happened.", promise, presenter `{castKey, name}`, personality), narrative framing, voice delivery, and the guide's script style (2B #3: the presenter speaks in the first person in framing only).
- The format and the runtime window from the episode's `settings`, snapshotted when it was pitched. Settings that do not parse refuse the job (non-retryable, naming the field, e.g. `episode.settings.runtimeMinutes.min`); they never fall back to the channel's defaults.

### 7.2 The writer

`ProjectService.generateFrameScript(projectId, {episodeId, orderVersion, notes?}, actor)` (A2, §1.6) enqueues the `SCRIPT` job with `input.episodeFrame = {episodeId, orderVersion}`. `modules/script/src/stage.ts` dispatches on `ctx.project.kind === 'EPISODE_FRAME'` to `runEpisodeScript(ctx, input)` in the new `modules/script/src/episode.ts`.

1. **One writing call** (`task: 'script.episode'`, `AI_MODEL`, effort high, maxTokens 16k). Strict output:
   ```
   EpisodeScriptOutput = { parts: [{ key: 'COLD_OPEN'|'INTRO'|'T1'..|'CONCLUSION',
       blocks: [{ text, infoClass: 'FRAMING'|'DOCUMENTED'|'UNCERTAIN', claimKeys: string[] /* "S2:C14" */,
                  delivery: ScriptDelivery, presenter: { expression: 'neutral'|'thinking'|'shocked'|'excited'|'skeptical'|'investigating',
                  pose: 'presenting'|'investigating'|'reading_question'|'shocked'|'shrug_laugh' }, visualIntent: string }] }] }
   ```
   The writer is told:
   - to speak in the first person as the presenter (bible §5), keeping any cheek to an aside and never a sneer;
   - to state no fact without a claim key;
   - to tease in the cold open without spoiling a payoff, and to give no story's payoff away before the story plays;
   - to keep the intro short (presenter, tagline, what is coming);
   - to bridge each transition from payoff to hook without clichés;
   - to have the conclusion tie the theme together, add a last surprise and sign off.

   The channel's script style and fiction policy are appended to the system prompt, as for every script prompt, and then the frame's own override (`FRAME_STYLE_OVERRIDE`, for the writer and the repair). A style written for a story's narration asks for no greeting in the opening lines and for every section to end on a turn; the override keeps that for the cold open, and restores the INTRO's hello and the CONCLUSION's sign-off.
2. **Validation and repair (code)**, with at most one repair call that lists the problems:
   - Every part key of the order is present exactly once.
   - Word counts are within the part's min–max. A miss of 15% or less is a warning; more is a problem.
   - Every `claimKey` resolves to a claim of that story's dossier version, as the story's approved script cites it.
   - No part that plays before story n may cite story n's payoff claims: not the cold open, not the intro, and not any transition up to and including the one into story n (the spoiler rule). A transition may carry the payoff of the story that just ended, and the conclusion may cite any payoff. Each part records the stories that play after it (`ahead`).
   - Factual text must be sourced. A sentence containing a number, a date or a proper name must carry a `claimKey` whose text contains it, checked against `EvidenceBase.union()` (below). The frame's own checks read more than the story scripts' shared helpers do: every number, in digits of any size or spelled out ("seven", "forty-one", "a hundred and twenty"; a lone "one" is a word); calendar dates (a day and a month, a month and a year); and a sentence's first word when it is a name, in any block, a presenter's `FRAMING` line included (one the dossiers know as a name, or one a person's verb follows in any tense: "Rembrandt bought", "Vermeer lost"). A common noun is never one, so a presenter's "Greed won." or "Money talks." needs no claim, while "Rembrandt bought a bulb in a tavern." does, even in a `FRAMING` line, where the code checks alone judge a fact checker's own edit. Since KI-979 (SW-201) a word the dossiers also write in lower case, a plain opening word, a common noun or a noun for an idea is no name where a line opens on it; a noun that is a person's name too (Law, Hope), known only with a capital, is one unless "is", "was" or the like follows; every other name still needs its claim. The presenter's own words need no claim: the channel's name and tagline, the presenter's names, the episode's theme and logline, the stories' titles (recorded in `content.episode.ownWords`), and the number of stories.
   - `FRAMING` blocks may carry no figures, numbers or dates (the number of stories aside, and the common number idioms, which state none: "one in a million", "a hundred years later", "nine times out of ten"; "one in five" or "two hundred years later" is a figure), and cite no claim.
   - Each block's class fits its claims: a `DOCUMENTED` or `UNCERTAIN` block cites the claims it states, and a `DOCUMENTED` block rests on ESTABLISHED claims only. Both are problems.
   - The words keep to the evidence (SAY_WHAT.md §5), in every block, `FRAMING` included, with the story scripts' own rules (`WORDING`, `HEDGE_PATTERN`, `quotedPassages`/`quoteFoundIn`, `inventedInteriority`): each claim that is not ESTABLISHED is worded as its verdict requires (PROBABLE hedged, DISPUTED contested, UNVERIFIED unconfirmed, MYTH told as the story people tell, and only in an `UNCERTAIN` block); every quotation is a verified quotation of a claim the block cites (or the presenter's own words); and nobody is given a thought, feeling or motive no source records (the channel invents none; the presenter, named by the channel profile's presenter and its aliases, speaks for themself: "Professor Quill thinks you will love this one."). Each is a problem (`episode.wording`, `episode.quotes`, `episode.interiority`).

   The repair is kept part by part, since one repair may fix a part and break another. A part takes the repair's version only when the repair wrote it (a part it dropped or emptied is never taken) with fewer problems in it than the writer's version; every other part keeps the writer's. The combined draft is then checked as a whole and kept only when it has no more problems than the writer's draft (`keepRepair`; `stats.repairedParts`). A repair that cannot run (a permanent provider error) keeps the paid draft: the version is saved with a note, and its problems fail the gate.
3. **Fact check** (`task: 'script.episode.factCheck'`, maxTokens as the films' fact check, 48k). The fact checker reads the frame blocks against the union evidence base and returns a patch, as the story scripts' fact check does. Each change is judged on its own: it is kept when it adds no problem the checks find, a problem being known by its kind and its block (else its part), never by its wording, and counted there item by item (each sentence, figure, name, claim or invented thought a finding reports), so a change that adds a second unsourced figure to a block already flagged for one adds a problem, and a part's word budget counts as a new problem only when a change moves the part from within ±15% to outside. The kept changes are then validated together. A first draft's fact check covers every part; a revision's covers the parts it rewrites and the parts its base left unchecked (and may correct them).
   - **It fails closed.** When the fact checker does not answer (the provider refuses, or its output does not parse), the parts it was to cover are recorded as unchecked (`content.episode.unchecked`), and `episode.fact-checked` FAILs ("approval waits until a fact check of this version answers") until a fact check of a later version covers them. It is its own check, apart from `episode.fact-check` (the fact check's open critical issues, settled by fixing the words), so the Autopilot can route it to a fact check alone rather than a rewrite; either one fails the gate. A later fact check is a revision's (which covers them too), or a **fact check alone** of the version as it stands (`ProjectService.factCheckScript`, `input.revise.factCheck`: every part, no writer), offered by the script view from ProjectService's own frame script statuses; on a voiced frame (VOICE_COMPLETE) it rewinds the frame to the script phase, and the new version is narrated again once approved. The SCRIPT gate's pre-checks name each unchecked part.
4. **Persist** in one transaction through the existing `saveVersion(tx, args)` (`modules/script/src/store.ts:48`):
   - `Script` vN with `content.episode = {episodeId, orderVersion, parts: [{seq, key, words, ahead}], stories: [{key, projectId, scriptId, scriptVersion, voiceAssemblyId, cited, payoff}], ownWords, unchecked}` (`EpisodeScriptMeta`: each part's word budget and the stories after it, each story's cited and payoff claims, the presenter's own words, so the code checks run again from the version alone; validated with `EpisodeScriptMeta` before it is saved) and `engineVersion` unchanged.
   - One `Scene` and one `SceneNarration('en')` per part. Each scene gets `sequenceNumber` = its 1-based playback position (`COLD_OPEN` 1, `INTRO` 2, `T1` 3, …, `CONCLUSION` N) and `sceneKey` = the part key. These are the `s.sequence` and `s.key` that `saveVersion` already writes.
   - `ScriptBlock` rows with `blockKey "<seq>.<n>"`, `infoClass`, `delivery`, and `visual = {intent, presenter}`.
   - `ScriptBlockClaim` rows pointing at the **story projects'** `research_claims`. The FK is to `research_claims.id`, which is not project-scoped, so this needs no schema change.

   The project then goes `SCRIPT_DRAFT → SCRIPT_REVIEW` (COMPLETE).
5. **Revision.** `reviseScript` with numeric `sections` reaches `runEpisodeScript` with `input.revise = {baseVersion, sections, brief}`. The writer rewrites only the named parts, and the other parts' scenes and blocks are copied byte-identical. Because sections are sequence numbers, the Autopilot's SCRIPT send-back (`sectionsOf()`, `autopilot.ts:108`), the SCRIPT digest's ordering (`artifacts.ts:139`) and the owner's revise UI work unchanged.

`EvidenceBase.union(bases: {prefix: string, base: EvidenceBase}[])` is a new static in `modules/story/src/evidence.ts`. It prefixes each claim key (`S2:C14`) and merges `figures` and `texts`. Each base is loaded with the existing `EvidenceBase.load(db, dossierId)` (`evidence.ts:109`).

### 7.2a The title-flash opening (SW-033)

With `style: 'TITLE_FLASH'` on the format's COLD_OPEN part (Say What? since SW-033):

- **The title.** The episode's title is its theme as Gate 1 approved it (`episodeTitleOf(theme)`: spaces collapsed, no closing full stop, a capital first, at most 100 characters). Nothing else is written at frame-script time, and no model call writes it: the theme is the one text the owner has approved by then, it is theme-level by construction (it spoils no story), and it exists before the frame is written. An empty theme refuses the job.
- **The COLD_OPEN** is written by code (`titleFlashBlock`): one `FRAMING` block whose text is the title, citing no claim, delivered high-energy and excited, the presenter excited and presenting. The writer is not asked for it (its prompt marks the part "written for you: do not write it", and a COLD_OPEN it writes anyway is ignored); the repair never sees it; the fact checker may not change it (`applyFramePatch` covers every part but it). A rewrite of section 1 writes it again from the title with no model call.
- **The INTRO prompt** (`TITLE_FLASH_PARTS`, `TITLE_FLASH_STYLE_OVERRIDE`): the presenter's hello in the first person and the tagline, then what the episode is about and why its stories belong together: the theme and the promise only, never a story's people, names, places, dates, figures, events or outcomes; then straight into the first story. The writer is shown, per story, the names, figures and dates its script says (`# What the INTRO never says`).
- **The spoiler check** (code, `checkIntroSpoilers`, kind `INTRO_SPOILER`, a problem): each story's specifics are read from its approved script's blocks (`storySpecifics`): its names (words it writes with a capital inside a sentence and never in lower case, at least three letters, not a month, a number word or a calendar word), its figures (every number of 10 and more, years among them) and its calendar dates; the presenter's own words (the channel's name and tagline, the presenter's names, the theme and the title) are never a story's. An INTRO block that cites a claim, says one of those names, figures or dates, or an era (a decade such as "the 1620s", a century) is one finding per block, naming each specific and its story. The number of stories is the presenter's own. The finding is sent back once, in the one repair, with its reason. The specifics are stored with the version (`content.episode.opening = {style, title, specifics}`), so the SCRIPT gate's pre-checks run the check again from the version alone.
- **The title check** (kind `TITLE`, a problem): the COLD_OPEN is one `FRAMING` block whose text is exactly the title and cites no claim. The COLD_OPEN has no word budget (a title runs as long as it runs).
- **The fact checker** is told the episode opens on its title: section 1 is left as it is, and a story's person, place, date, figure, event or outcome in the INTRO is a CRITICAL issue of kind `SPOILER`.
- A format without the style is written, checked and judged as before: its prompts are byte-identical (their hashes are pinned by `episode-opening.test.ts`).

### 7.2b The ask to subscribe (SW-055)

With `publishing.subscribeAsk = 'after-first-story'` in the channel profile (Say What? since SW-055; absent: no ask):

- **Where.** The first TRANSITION of the running order (T1, from story 1 to story 2; `subscribeAskPart`) opens with the episode's one ask: in a four-story episode about a quarter of the way in, after the first story's payoff.
- **The writer** is told so in the frame's context (the part's line ends "it opens with the ask to subscribe", and a section `# The ask to subscribe` asks for one short line in the presenter's own words, a FRAMING block of its own that cites no claim, ahead of the bridge). T1's word aim rises by 10 (`askAim`), never past the part's maximum.
- **The check** (code, `checkSubscribeAsk`, kind `SUBSCRIBE`): an ask is a block that says "subscribe" or "subscribing" (not "subscribers" or "subscription"). Read are T1's blocks and, elsewhere, the blocks that cite no claim (a story's quote about a newspaper's subscribers is not an ask). A problem: no ask in T1; more than one; an ask in another part; an ask in a block that cites a claim. A warning: an ask over 16 words; an ask in T1's last block of several (it should open T1). The quality report shows the check ("One ask to subscribe, straight after the first story") only when the channel asks for it.
- **The repair and the fact check** are told of the ask (`episodeRepairSystemPrompt(…, {subscribeAsk})`, `episodeFactCheckSystemPrompt(…, {subscribeAsk})`): the line is the presenter's own, not a claim to check.
- **The Judge.** The frame's version records `meta.subscribeAsk = {key}`; the SCRIPT gate then reads the transitions criterion with the ask (`episodeScriptRubric(…, {subscribeAsk: true})`, version `+subscribe`): the line is judged on being brief, warm and in the presenter's voice, not as a cliché, and an ask elsewhere or a second one fails the criterion.
- A channel without it is written, checked and judged as before: its prompts, its rubric and its report are unchanged.

### 7.3 Claim traceability

Each frame block links to the exact claims it rests on, across projects, through `script_block_claims`. The Judge's SCRIPT digest shows each block with its claim statements and verdicts. "Significant factual changes trigger evidence re-evaluation" (§8) holds because a story whose script is revised after the frame was written makes the frame script stale. The Director compares `content.episode.stories[].scriptVersion` with each story's approved script version on every advance. A mismatch makes the frame **stale** only when the frame is affected:
- a claim the frame cites from that story is no longer cited by the story's new script; or
- the story's first two or last two blocks changed (the hook and payoff that the transitions bridge).

A stale frame gets `reviseScript` with `sections` set to the sequence numbers of the transitions adjacent to that story, plus the cold open's if it cites the story. That is followed by the full re-voice of §7.5. A mismatch that affects nothing is recorded as `FRAME_STALENESS_CHECKED` and changes nothing.

### 7.4 The Judge gate (`SCRIPT`, rubric `episode-script.3`, `passScore 7.5`)

`rubricFor('SCRIPT', guide, {kind})` returns this rubric for frame projects. Every `passAt` is an integer.

| Criterion | Weight | passAt | Question |
|---|---|---|---|
| `cold-open-tease` | 2 | 7 | Does the cold open tease the episode's most arresting verified moments, so the viewer must stay, without spoiling any payoff? |
| `intro` | 1 | 6 | Is the intro short and in the presenter's voice, with the tagline and a clear promise of what is coming? |
| `transitions` | 2 | 6 | Does each transition carry the last story's payoff into the next story's hook, naturally and without "next up" clichés? |
| `conclusion` | 1.5 | 6 | Does the conclusion tie the theme together, add a last surprise and sign off? |
| `accuracy` | 3 | 7 | Is every fact a story's approved claim, worded as its verdict allows, with nothing new? |
| `presenter-voice` | 1.5 | 6 | First person, conversational, curious, occasionally cheeky, never mocking victims? |

The digest lists the parts as numbered sections ("3. T1 (S1 → S2)"), and the rubric asks the Judge to name fixes by section number, so `sectionsOf()` reads them unchanged.

**A title-flash frame** (SW-033) is judged on `episode-script.4-title-flash` (`EPISODE_SCRIPT_TITLE_FLASH_RUBRIC`, chosen by `baseRubricFor` from the format's opening style): no `cold-open-tease`; its `intro` criterion (weight 3, passAt 7) asks for the presenter's hello and tagline, the theme and why the stories belong together, about 20 s, and fails any story's person, place, date, figure, event or outcome. The other criteria are as above. The pre-checks add the `TITLE` and `INTRO_SPOILER` checks.

**Pre-checks (code)**: a word budget outside ±15%, an unresolved claim key, a spoiler violation, a FRAMING block with a figure, or a part no fact check that answered has covered (`content.episode.unchecked`). Each produces a SEND_BACK without a model call. The problems in one part are one fix targeting its section. The unchecked parts are one fix asking for a fact check of the version as it stands, with no section to rewrite (the Autopilot routes it to `revise: {factCheck: true}`). A failing check of the frame's quality report that the pre-checks found again is not listed a second time.

### 7.5 Narration in the channel voice

The frame goes `SCRIPT_APPROVED → startNarration`, the existing `VoiceService` FULL run, after the pronunciation pass (§6.6).
- **Voice.** The voice is the channel's, resolved with `requireExplicit` (2B #4). Until the owner's approved ElevenLabs voice is set, `startNarration` refuses, and the Autopilot escalates once per phase run (SW-008).
- **Delivery** comes from each block's `delivery`, plus the profile's delivery line.
- **QA.** Voice QA and `approvePassingTakes` are unchanged.
- **Timing.** Each part is one scene, so the `VoiceAssembly` timeline gives every part its own clip range and word timings.

**Re-voicing is whole.** A FULL run re-voices every chunk, and takes are never reused across script versions (`modules/voice/src/service.ts:427`: "stale audio is never reused"). Any word change to the frame after narration (a FINAL or Gate 2 word fix, §9.5) therefore re-voices the whole frame (≈ $0.30, ≈ 5 min). Every connective segment's narration slice changes with it, so every connective segment re-renders (≈ 17 min). The story segments are untouched. That is the cost the fix routes in §9.5 quote. Reusing takes across script versions would save ≈ 15 min per fix, but it is a voice-module change with its own risks, so it is left out.

### 7.6 Presenter segments: the Remotion `presenter` template

New `packages/render/src/compositions/presenter.tsx` and `mascot-rig.ts`, registered in `root.tsx`.

**The rig (SW-006: the canonical vector master only).**
- The brand assets `mascot-master` (`mascot_front.svg`), the six `head_<expression>.svg` and the five `pose_<name>.svg` (from `saywhat/mascot/final/`, imported as channel library `MediaAsset`s with provenance) are loaded as SVG text and parsed once per render (`DOMParser`) into a `MascotRig`.
- The rig animates the master's named groups about the pivots fixed in `SPEC.md` §7:
  - `head` about the neck (500, 766): ±2° nod on emphasis;
  - `antenna-right` (462, 300) and `antenna-left` (538, 300): ±4° spring sway;
  - arms about the shoulders (330, 812), plus mirrored;
  - breathing: torso `scaleY` 1 → 1.008 at 0.25 Hz.
- **Expressions** swap the `#face` group (brows, eyes, mouth) from the expression asset at block boundaries, with a 4-frame cross-fade.
- **Mouth** (SW-014): per frame, `packages/render/src/mouth.ts` turns the narration's loudness (the existing `BlockMeter`, one block per video frame) and, when the take has them, its word and character timings into closed / half / open, or rest where the narration is silent. At rest the face is exactly its approved file. While it talks, half is the common state, open comes only on clear peaks, and the mouth closes between words, at pauses and on m, b and p. The frame puts the expression's mouth state (`mouths/<expression>_<state>.svg`) in place of its `#mouth`.
- **Poses** switch between the five pose SVGs at block boundaries with a 6-frame dissolve. They are never interpolated or regenerated.

`PresenterParams` (zod, in `render-spec.ts`):
```
{ backdrop: { assetId, darken: 0–0.6, blurPx: 0–12 }, placement: 'left'|'center'|'right', scale: 0.5–1,
  track: [{ fromMs, expression, pose }], mouth: { fps: 30, levels: string /* base64 of 0|1|2 per frame */ },
  lowerThird?: { kicker, title, fromMs, toMs }, sting?: 'logo-in'|'logo-out' }
```

**Illustrated backdrops.**
- Three channel library sets are made once per channel through the existing cast-set pipeline (`CastSet`, 1920×1088 cropped to 1080, the channel's illustrated style, existing asset QA): `presenter-studio`, `presenter-archive`, `presenter-map-room`. They cost ≈ $0.003 each and are reused by every episode. INTRO and CONCLUSION use the studio set.
- A TRANSITION uses a still of the **next** story's first shot, taken by ffmpeg at its first shot's midpoint, darkened 40% and blurred 8 px. The presenter stands in front and hands over to that story's world.

**Brand lower-thirds** (`compositions/lower-third.tsx`): a near-black `#0B0B0E` bar with a 6 px `#E53935` rule, the kicker in Montserrat ExtraBold, the title in Bebas Neue `#FFD700`, a 12-frame slide in and out. Examples: INTRO "SAY WHAT? · That Actually Happened."; a transition "STORY 3 OF 5 · <title>". The fonts are vendored (SW-007).

**Music**: the channel's music library through the existing `mixAudio` bed (role `bed`, `MUSIC_ROLE_TARGETS`), with a sting cue at the end of the intro and at each transition's tail. Each segment is mixed to −14 LUFS and −1 dBTP.

### 7.7 Boundary design

A transition across a segment boundary is rendered **inside** the segments, because segments are joined by stream copy (SW-009):

| Segment | Start | End |
|---|---|---|
| Story (member variant, §6.5) | 400 ms fade in from black | 400 ms fade out to black |
| Connective (presenter, clip) | 6-frame fade in from black (0.2 s) | 8-frame dip to black (0.27 s) |

Each join is therefore an intended dip of ≈ 0.6–0.7 s, of which only the darkest few frames read as black. QA treats it as a join window (§9.1). The audio crossfade is the assembler's 15 ms fades (§8.3).

The film variant is unchanged: its title card fades in, and its first shot cuts in after the title (`spec.ts:88-97`).

### 7.8 The cold open: reusing story footage (the `clip` template)

`selectColdOpenClips(coldOpenBlocks, stories)` in `modules/episode-media/src/cold-open.ts` is deterministic:

1. **Pick a shot.** For each COLD_OPEN block, take its claim keys `S<n>:C…`. In story n's approved storyboard, find the shots linked to those claims (`shot_claims`). Exclude shots in the story's last 20% (the spoiler rule). Pick the shot with the greatest claim overlap, then the longest.
2. **Time it.** The clip's range comes from the shot's start and end on the story render's clock. Shots tile the narration clock (the storyboard spine), shifted by the render report's `narrationOffsetMs`. The range is cut to the block's narrated duration from the frame voice assembly, and padded from the following shot when the shot is shorter.
3. **Extract it.** The clip is cut from the story's member render, video only (`-ss <in> -to <out> -an -c:v libx264 -crf 18 -pix_fmt yuv420p -r 30`, frame-accurate), and stored as a `VIDEO_CLIP` asset of the frame project. Its key is `(storyRenderId, inMs, outMs)`, so a re-run reuses it.
   - The member render has no burned-in captions (§6.5), so a clip never shows the story's own caption words under the presenter's voice.
   - The story's own audio is never reused, so there is no doubled narration.
4. **Fall back.** A block with no linkable shot falls back to the presenter on the studio backdrop.

`ClipParams` is `{ assetId, inMs, outMs, lowerThird?: {kicker: 'COMING UP', title}, vignette }`. The cold open's spec is a sequence of `clip` scenes, one per block, plus a closing 1.5 s `presenter` scene with `sting: 'logo-in'` (the mascot and wordmark). The narration is the frame's COLD_OPEN voice over the silent clips, with the music bed.

### 7.9 The `EPISODE_FRAME_RENDER` job

`createEpisodeFrameRenderStage(deps)` lives in the new `modules/episode-media/src/frame-render.ts`. Its input is `{episodeId, orderVersion, fixes?: Record<segmentKey, string[]>}`. The Director ensures it once every STORY segment of the order is `RENDERED` and the frame is `VOICE_COMPLETE`. It needs every story render: the cold open cuts clips from them, and each transition's backdrop is a still of the next story's first shot.

For each connective segment of the order, in position order:

1. **Gather the inputs**:
   - the frame's approved `VoiceAssembly` scene range for the part;
   - the blocks' `visual.presenter` tracks;
   - the backdrop and clip sources;
   - the music cues;
   - the rig version (the sha of the SVG assets);
   - the `@remotion/*` version and `RENDER_LIMITS`;
   - the segment's `fixes`.
2. **Skip what is done.** `inputHash = sha256(canonicalJson(inputs))`. If the segment row has the same hash, an existing asset and status `RENDERED`, the segment is skipped. This is what makes the job idempotent and resumable after any crash.
3. **Build** the `RenderSpec` (`buildPresenterSpec`, or `buildColdOpenSpec` for COLD_OPEN).
4. **Render**: `renderVideo` (silent H.264), then `mixAudio` (the narration slice cut with `atrim` from the assembly's audio, plus music), then `muxVideo`, then `probeVideo` with the expected `{1920, 1080, durationMs}`.
5. **Store**: upload the result as a `VIDEO_CLIP` `MediaAsset` with `putFile` (§8.5). Then update the segment (`assetId`, `inputHash`, `durationMs`, `narrationOffsetMs = 0`, `RENDERED`) with `WHERE id = $segment AND status <> 'SUPERSEDED'`, and save `jobs.checkpoint.segments[key]`.

`fixes` (from an EPISODE_FINAL send-back or a Gate 2 rejection) go into the spec builder as overrides: a different backdrop, a pose or expression change, a lower-third change. They change the input hash of only the segments they name. When the fix is about the words, the Director revises the frame script instead (§9.5), and the new narration changes every connective segment's hash (§7.5).

Wall time is ≈ 17 min for ≈ 3.1 min of connective video at ≈ 7 fps (`docs/ANIMATION_ENGINE.md:80`). The presenter template has no depth shaders, so it should render faster (ESTIMATE).

---

## 8. Assembly (`EPISODE_ASSEMBLE`)

### 8.1 Target stream

Every segment must match `TARGET_STREAM`: H.264 High, 1920×1080, SAR 1:1, yuv420p, 30 fps CFR, video timescale 15360; AAC-LC, 48 kHz, stereo, 192 kb/s. Remotion renders (`render.ts:129`) and `renderMixArgs` (`mix.ts:296`) already produce this. Normalisation guarantees it.

> **Changed by 4K-1 (SW-055).** The segments are unchanged; the master can be larger. With `publishing.resolution = '2160p'` in the frame project's guide version (Say What? since SW-055; absent: `'1080p'`), `masterFor` (`modules/episode-media/src/master.ts`) makes the master at the segments' size times 2 (3840×2160; a vertical format keeps its size). The joined picture is scaled once, `scale=3840:2160:flags=lanczos`, before the captions are burned (§8.4), so libass draws them at 2160p (the ASS file is written at the master's size); with no caption burn the picture is scaled alone (`scalePicture`). The 2160p encode is x264 CRF 20, preset medium, with a peak rate `-maxrate N -bufsize 2N` set from the episode's length (`masterMaxrateKbps`) so the file fits `MASTER_MAX_BYTES`, 4.5 GB, one upload to storage (at most 5 GB): about 16.6 Mb/s for 35 minutes, never over 40 Mb/s; below 6 Mb/s (about 95 minutes or more) the master is made at 1080p, with a note. The manifest records `master: {resolution, width, height, scale, crf, maxrateKbps}`. An earlier cut lends its master only when it was made at the same resolution (absent: 1080p), and QA holds the master to the size the manifest records (`masterStreamOf`), its donor reports to the same size. At 1080p the arguments are byte-identical to before.

> **Changed by 4K-2 (KI-751).** An upscaled master also gets a copy to watch at the segments' size, for the owner's phone: the burned master's picture brought down by area averaging (`shrinkPicture`, `scale=1920:1080:flags=area`, so the captions drawn at 2160p stay smooth), x264 CRF 23 under an 8 Mb/s cap (`WATCH_CRF`, `WATCH_MAX_KBPS`), muxed with the master's sound and probed. It is its own RENDER MediaAsset of the frame project (`<prefix>/watch.mp4`, metadata role `episode-watch` and the master's asset id), recorded on the manifest as `watch: {assetId, width, height, crf, maxrateKbps}` (`cutWatchOf`). Watch and approve and the episode's page play it (`playedOf`) and say so in one line; approving uploads the master. A copy that cannot be made is said in the progress line and left out (the pages then play the master). A 1080p master is its own copy, and an earlier cut lends an upscaled master only with its copy.

### 8.2 Video path: TS concat (stream copy)

For each segment, in position order:

1. `getToFile(asset.storageKey, work/<pos>.mp4)` (streamed, §8.5), then `probeVideo` (`mix.ts:670`).
2. `needsReencode(probe)` is true when any of codec, profile, width, height, SAR, pix_fmt or fps differs from `TARGET_STREAM`. The fallback re-encodes: `-c:v libx264 -preset medium -crf 18 -profile:v high -pix_fmt yuv420p -r 30 -fps_mode cfr -video_track_timescale 15360`.
3. Video-only MPEG-TS intermediate: `ffmpeg -i <pos>.mp4 -map 0:v:0 -c:v copy -bsf:v h264_mp4toannexb -f mpegts <pos>.ts`. TS carries the SPS/PPS in-band, so segments whose encoder headers differ in detail (level, x264 options) still join cleanly. A plain MP4 concat would keep only the first file's headers.
4. The exact segment duration is `frames / 30`, from `ffprobe -count_frames`. This duration is the clock for the audio, chapters and captions.

Then `ffmpeg -f concat -safe 0 -i video.txt -c copy video.ts`.

### 8.3 Audio path: a PCM master, then one loudness pass

1. For each segment: `ffmpeg -i <pos>.mp4 -map 0:a:0 -af "aresample=48000,afade=t=in:d=0.015,afade=t=out:st=<dur-0.015>:d=0.015,apad,atrim=end=<dur>" -c:a pcm_f32le -ac 2 <pos>.wav`. The WAVs are 32-bit float, so decoded peaks above full scale reach the limiter instead of being clipped. The audio is trimmed or padded to exactly the video duration, which removes AAC priming gaps and drift at joins. The audio's own pre-padding duration is recorded for QA's A/V check.
2. `ffmpeg -f concat -safe 0 -i audio.txt -c copy audio.wav` (sample-exact).
3. Master loudness reuses `mix.ts` primitives:
   - measure with `measureFileArgs(audio.wav, -14, -1)` and `parseLoudnorm`;
   - apply `volume=<gain>dB,aresample=192000,alimiter=limit=<TP−margin>…,aresample=48000` (the `renderMixArgs` chain);
   - re-measure. Each pass is judged on loudness (within `LOUDNESS_TOLERANCE_LU`, 0.3) and true peak (at most −1 dBTP), for up to 4 passes:
     - a peak over the limit lowers the limiter's ceiling by the overshoot plus 0.3 dB (floor −20 dBTP), with make-up gain;
     - a loudness miss is corrected with a guarded secant step;
     - after 4 passes the result is `ok: false`, with readable `problems`.

     One pass runs at about 15× realtime, so about 2 minutes for a 30-minute episode.

   Every segment is already at −14 LUFS, so the gain is normally under 0.5 dB. The pass guarantees the target across joins. A new `masterLoudness(input, out)` in `packages/render/src/episode/concat.ts` encodes AAC 192k at 48 kHz.
4. Mux: `ffmpeg -i video.ts -i master.m4a -map 0:v -map 1:a -c:v copy -c:a copy -bsf:v h264_metadata=sample_aspect_ratio=1/1 -movflags +faststart master.mp4`. This follows `muxArgs` (`mix.ts:405`) with a TS input.
5. `probeVideo(master.mp4, {1920, 1080, durationMs: Σ segment durations})` must pass `checkVideo` within `DURATION_TOLERANCE_SEC` (0.15 s).

### 8.4 Captions and chapters

**Captions are sidecar files only** (§6.5): nothing is burned into any segment. New `packages/render/src/subtitles.ts` provides:
- `cuesFromWords(words, rules = CAPTION_RULES)`, which reuses `buildCaptionCues` and `captionLines` (`compositions/captions.ts`);
- `shiftCues(cues, offsetMs)`;
- `toSrt(cues)` (`HH:MM:SS,mmm`) and `toVtt(cues)` (`WEBVTT`, `HH:MM:SS.mmm`).

Each segment's word timings come from its narration's `VoiceAssembly`:
- a story segment uses its own project's assembly;
- a connective segment uses the frame's scene range.

They are shifted by `segment offset + narrationOffsetMs`. The output is stored as two `SUBTITLE` assets (`srtAssetId`, `vttAssetId`). They are offered for download at Gate 2. Uploading captions to YouTube is left to plan Stage 5 (§10.6).

> **Changed by CAPS-1 (SW-041).** The sidecars are unchanged. In addition, when the frame project's guide version has a caption look (and captions are not switched off, and the target is 16:9), the joined picture is burned once before the mux: the episode's cues cut by the bold rules, written as ASS (`captionLookAss`, karaoke `\k` for the spoken word's yellow, every change on the renderer's frame) and drawn by FFmpeg's `subtitles` filter (libass) with the look's vendored static font (`packages/render/fonts/captions`). A title-flash cold open gets no burned captions (its title is on the screen as it is read). The burn's key is recorded on the manifest (`captionBurn`); an earlier cut lends its master, and its QA report, only when its key is the same. The presenter's and the cold open's lower thirds sit above the captions' band (`captionLift`).

Chapters are `{startMs: segment offset, title, segmentKey}` for:
- COLD_OPEN ("Cold open");
- INTRO ("Introduction");
- each story, titled with the story's title and starting at the **preceding transition's** offset, so a 5–15 s transition never makes a chapter too short for YouTube;
- CONCLUSION.

`youtubeChapters()` (`packaging.ts:107`) then enforces 0:00 first, at least 3 chapters, and at least 10 s each.

For an episode that opens on its title (SW-033), the package's chapters (`episodeChapters(…, 'TITLE_FLASH')`) fold the COLD_OPEN and the INTRO into one chapter, **"Intro" at 0:00**, covering the title flash and the intro (a 3–5 s flash could never be a chapter of its own). The cut's own chapters are unchanged.

### 8.5 Storage without whole-file buffering

`StorageProvider` (`packages/providers/src/storage.ts:30`) gains two optional methods, implemented for S3 and the mock:

- `putFile(key, path, opts)`: **one streamed PUT** whose body is `fs.createReadStream(path)` with `content-length` from `stat`. There is no multipart and no resume. A failed upload is retried whole by the job's retry. A single S3 PUT accepts up to 5 GB, and a 30-minute master at CRF 18 is ≈ 1–2 GB (ESTIMATE).
- `getToFile(key, path)`: one streamed GET piped to a file. There is no ranged resume; a failure retries whole.

The S3 provider signs requests itself. The new methods reuse `send()` (`s3.ts:129`), extended to take a stream body (`duplex: 'half'`). The payload hash is `UNSIGNED-PAYLOAD`, as the presigned URLs already use (`:101`). S3 accepts that over HTTPS, so the file is never read twice. `get()` and `put()` are unchanged for small files. Multipart, resumable transfers stay in plan Stage 5 #9 (`streaming-media-io`); this design needs only that no file sits in memory.

### 8.6 Idempotency and resume

**One job, from scratch, keyed on the manifest.** The Director computes `manifestHash = sha256(assembler version + [segmentKey, assetId, inputHash]…)`.
- If a cut with the same hash is `ASSEMBLING` or `READY`, it is reused, with no new job.
- Otherwise the Director creates `EpisodeCut v(k+1)` in status `ASSEMBLING` and ensures `EPISODE_ASSEMBLE {cutId}` (§1.4), recording the job's id in `assemble_job_id`.

The job:
1. **Reuses assets when it can.** If any earlier cut of the episode with the same `manifestHash` has a master, SRT and VTT asset, it copies those pointers, chapters, loudness and duration, and finishes. A PACKAGE-only rejection therefore costs no re-encode.
2. **Otherwise works from scratch** in a fresh work dir (`EPISODE_WORK_DIR`, default `/var/tmp/episodes/<cutId>/<jobId>`): fetch with `getToFile`, normalise (§8.2), concat, master audio (§8.3), mux, captions and chapters (§8.4). Then it uploads the master and the two caption files with `putFile`.
3. **Makes one conditional final write**, in one transaction: the `MediaAsset` rows, plus `UPDATE episode_cuts SET … status='READY' WHERE id=$cut AND assemble_job_id=$job AND status='ASSEMBLING'`. A stale run (its lock lost, another attempt now owning the cut) updates no row, and its uploaded objects are orphans under its own job-id prefix. A weekly sweep of `episodes/*/cuts/*/<jobId>/` prefixes with no `MediaAsset` row removes them.

There are no intermediate uploads and no per-step checkpoints. A crash costs one re-run of the job, ≈ 6–10 min for 30 min of video on 4 vCPU (stream copy plus one audio encode; ESTIMATE), and no money. ffmpeg runs with `-fflags +bitexact`, so a re-run produces the same bytes from the same inputs. No handler lock guard is needed; `ctx.assertLockHeld` does not exist, and its gap stays with plan Stage 5 #8.

---

## 9. Independent final QA (`EPISODE_QA`)

QA is a separate job, with a different prompt and a **different model** from any creator:
- **The deterministic checks (§9.1) are the blocking gate.** They are code and ffmpeg, so they have no model to share.
- **The vision review (§9.2) runs on `QA_MODEL`.** When `EPISODES_ENABLED` is on, `QA_MODEL` is required and must differ from `AI_MODEL`. `apps/api/src/env.ts` refuses to start otherwise. Today `AI_MODEL` has a built-in default (`env.ts:54`), and `JUDGE_MODEL` is unset, so it falls back to `AI_MODEL`. The model used is recorded in `qa_reports.reviewer_model`.

QA sees:
- the output;
- the segment map;
- the transcript;
- the approved claims;
- the brand rules.

It never sees the creators' self-scores, the look judge's notes or the Judge's earlier verdicts.

### 9.1 Deterministic checks (ffmpeg and code), `packages/render/src/episode/detect.ts`

One decode pass over the master: `ffmpeg -i master.mp4 -vf "blackdetect=d=0.5:pix_th=0.10,freezedetect=n=-60dB:d=3" -af "silencedetect=n=-50dB:d=1.2,ebur128=peak=true" -f null -`. The stderr is parsed by `parseBlackdetect`, `parseFreezedetect`, `parseSilences` (exists, `loudness.ts:128`) and `parseEbur128`. A "join window" is ±0.6 s around each segment boundary.

| Check | Blocking | Warning |
|---|---|---|
| Black frames | a run ≥ 1.0 s anywhere, or ≥ 0.5 s outside a join window; total > 3 s | 0.5–1.0 s inside a join window |
| Frozen picture | ≥ 6 s | 3–6 s (illustrated stills with a slow camera can be legitimately still: `longestStillMs`) |
| Silence | ≥ 2.0 s | 1.2–2.0 s outside joins |
| Integrated loudness (`ebur128`) | outside −14 ± 1.0 LUFS | outside ± 0.5 |
| True peak | > −0.5 dBTP | > −1.0 dBTP |
| Duration | master ≠ Σ segment durations ± 0.15 s; total outside `totalMinutes` (25–36) | |
| A/V delta | audio vs. video stream duration > 40 ms (1 frame); a segment's audio before padding vs. its video > 250 ms | > 120 ms |
| Stream | not `TARGET_STREAM` (`checkVideo`) | |
| Segment coverage | an order segment missing, duplicated or out of order in the manifest; a STORY outside the format's floor and ceiling (§3.6; 3:36–7:42 for Say What?); a connective part outside its range ± 25% | outside the range by up to 25% |
| Captions | no cues; a cue past the end; overlapping cues; caption words vs. narration words differ by > 2% | > 0.5% |

### 9.2 The frame-sample vision review

`sampleFrameTimes(segments)` picks:
- 2 frames per connective segment (⅓ and ⅔ of the way through);
- 1 frame every 20 s across stories (≈ 85);
- the frame 0.5 s before and the frame 0.5 s after every boundary. Every join is a dip to black (§7.7), so the frames right at it are the darkest of the episode; half a second out the picture is back, and the frame after the cut is still inside the first GOP of its segment.

That gives ≈ 110 frames. They are extracted at 640 px by ffmpeg (`-ss <t> -frames:v 1 -vf scale=640:-2`), with the same sampling approach as the look judge (`docs/ANIMATION_ENGINE.md:242`), in the new `packages/render/src/episode/frames.ts`. They are composed into contact sheets of 12 (3×4) with sharp, each tile labelled with `segmentKey @ mm:ss`, which makes ≈ 10 sheets.

One vision call per 3 sheets (`task: 'qa.episode.frames'`, **`QA_MODEL`**, never `AI_MODEL`) receives:
- the sheets;
- the transcript line spoken at each frame's time;
- the segment map;
- the brand rules from the profile: illustrated only, no photoreal backgrounds, no mascot on a photo, the white-screen yellow mascot, brand lower-thirds.

It returns findings `{frame, kind: 'off-model-mascot'|'photoreal'|'text-artifact'|'irrelevant-to-narration'|'continuity'|'illegible-lower-third'|'other', severity: 'blocking'|'warning', detail}`. Cost is ≈ 4 calls × $0.06 = $0.25 (ESTIMATE).

**What blocks.** A finding of kind `photoreal` or `off-model-mascot` at severity `blocking` is a brand-rule violation. It is treated like a deterministic blocking finding: it prevents a FINAL PASS (§9.4 pre-check) and is targeted at its segment. Every other vision finding is a warning that goes into the FINAL digest.

### 9.3 The report

`QaReport {projectId: frame, episodeCutId, qaVersion: 'episode-qa.1', reviewerModel: QA_MODEL, overallScore, hasBlockingErrors, findings: QaFindings}`. The `QaFindings` contract is reused:
- `categoryScores` for picture, sound, sync, structure, captions and visuals;
- `blockingErrors[]` and `warnings[]`, each `{check, segmentKey?, atMs?, detail, measured, threshold}`.

QA never changes the cut's status. The Director reads the report.

If a QaReport of the same `qa_version` exists for an earlier cut with the same `manifestHash`, the QA job copies it to the new cut instead of re-running it. A PACKAGE-only fix reuses QA this way.

### 9.4 The Judge's FINAL verdict (`EPISODE_FINAL`, rubric `episode-final.1`, `passScore 7.5`)

**Order.** QA, then packaging (§10), then **one** FINAL judgement of the cut together with its package. There is no addendum call.

**Pre-check (code, no model call).** A FINAL pre-check SEND_BACK (`precheck: true`) is issued in either of two cases:
- QA has blocking errors;
- the package has fewer than 2 titles or no thumbnail left after the pays-off check (§10.4).

The fixes are generated from the findings. Each is targeted at its `segmentKey`, or at `ASSEMBLY` for loudness, duration, A/V and stream findings, or at `PACKAGE`.

**Digest** (built by code, ≈ 16k characters for a five-story episode, within `DIGEST_MAX_CHARS` 24k, `artifacts.ts:36`):
- the full connective script, by part, with claim keys;
- per story:
  - title and logline;
  - 3 key claims with verdicts;
  - the payoff block;
  - measured duration;
  - the COMMISSION, SCRIPT and ANIMATION scores;
- the running order and the chapters;
- the QA summary and warnings, and the vision findings;
- each cold-open tease with the timestamp where it pays off later;
- the package: titles, thumbnail texts and layouts, their claim keys, and the pays-off check's drops.

There are no story transcripts. Each story's words were judged at its own SCRIPT gate and its picture at its ANIMATION gate, and FINAL judges what only the episode has. A digest that would exceed the limit is never truncated: the Director escalates to Gate 2 with "the episode is too large to judge" (plan Stage 4 #12, `long-form-judge-digests`).

| Criterion | Weight | passAt |
|---|---|---|
| `viewer-experience` (pacing across the episode, no dead stretches, no abrupt joins; from durations, QA and the frame script) | 2 | 6 |
| `pays-off` (every word of each title and every thumbnail element is paid off by an approved claim spoken in the video) | 3 | 7 |
| `cold-open-payoff` (every teased moment appears later, unspoiled) | 2 | 7 |
| `joins` (transitions land; presenter segments sit naturally between stories) | 1.5 | 6 |
| `brand-and-presenter` (mascot on-model, illustrated universe, lower-thirds; from the vision findings) | 1.5 | 6 |
| `accuracy-at-the-joins` (the connective text adds no unsupported fact) | 2 | 7 |

The Judgement is keyed `(frame, EPISODE_FINAL, artifactId = cutId)`.

### 9.5 Outcomes, fix routes and how rejection reasons are recorded

| Verdict | Cut | Director |
|---|---|---|
| PASS | stays `READY`; `final_judgement_id` set | `AWAITING_APPROVAL` |
| SEND_BACK (≤ 1, pre-check included) | `REJECTED`, `rejected_by` = `qa` (pre-check from QA) or `judge`, with the reason and `rejection_target` | the fix route below, then a new cut |
| ESCALATE (or the send-back limit is reached) | stays `READY` | `AWAITING_APPROVAL`, with the faults on the Gate 2 card |

**Fix routes** (ESTIMATE). Every route ends in a new cut, which then goes through QA, packaging and FINAL again (the "tail"):
- **QA** costs $0.25 and is reused when the manifest is unchanged.
- **Packaging** is reused when PACKAGE was not targeted: titles, thumbnail texts and layouts are copied, and the thumbnail images, chapters and description are recomposed by code for $0.
- **FINAL** costs $0.30.

Unchanged segments keep their `inputHash` and are never re-rendered.

| Target | Route | Cost incl. tail | Wall-clock |
|---|---|---|---|
| `ASSEMBLY` (loudness, duration, A/V, stream) | the manifest records `reencode: [segmentKeys]` for the named segments (a new hash), then assemble, QA, FINAL | ≈ $0.55 | ≈ 25 min |
| `PACKAGE` | a new cut on the same manifest (assets and QA reused, §8.6, §9.3), then re-package with the fixes, then FINAL | ≈ $0.60 | ≈ 5 min |
| Connective segment, visual (backdrop, pose, lower-third) | `EPISODE_FRAME_RENDER` with `fixes`: only the named segments' hashes change. Then assemble, QA, FINAL. | ≈ $0.65 | ≈ 30 min |
| Connective segment, words | the frame's `reviseScript` of the named sections, allowed from `VOICE_COMPLETE` for frames (A2). Then the SCRIPT gate, a **full frame re-voice** (§7.5) and the VOICE gate. **Every** connective segment re-renders, because each narration slice changed; story segments are reused. Then assemble, QA, FINAL. | ≈ $1.75 | ≈ 50 min |
| Story segment, visual | the existing re-render with fixes by shot (`animation.render(…, {fixes})`, `autopilot.ts:545`), counted against that story's ANIMATION limit. Then the ANIMATION gate, assemble, QA, FINAL. | ≈ $2.75 | ≈ 50 min |
| Story segment, words or facts | `rewind` the story to `SCRIPT_APPROVED` (`project-service.ts:868`), then its own chain: `reviseScript` of the named sections, SCRIPT gate, full re-voice, VOICE gate, VISUAL_PLAN, STORYBOARD gate, member render, ANIMATION gate. Then assemble, QA, FINAL. If the change makes the frame stale (§7.3), the frame's words route is added (+ ≈ $1.20, + ≈ 30 min). | ≈ $7.25 | ≈ 1.5–2 h |

A story fix is paid from a **budget grant** to that story (§11.2). The Director commits the route's cost against the episode cap before starting it. A route the episode cannot afford escalates with the numbers.

**Gate 2.** `POST /api/episodes/:id/final {decision: 'REJECT', reason (required, ≥ 10 chars), target: segmentKey[] | ['PACKAGE'] | ['EPISODE'], kind?: 'visual'|'words'}` writes:
- an `Approval {projectId: frame, gate FINAL_VIDEO, decision REJECTED, notes: reason, decidedBy, episodeCutId}`;
- the cut's `REJECTED` status with `rejected_by` (the owner), `rejection_reason` and `rejection_target`;
- a `GATE2_REJECTED` ProjectEvent.

A second decision on the same cut is a 409. The Director routes segment targets as in the table above (`kind` picks the visual or the words route, and words is the default for a connective segment), `PACKAGE` to a re-package, and `EPISODE` to `REJECTED` (terminal). **A technically clean cut can therefore be rejected, and the reason is always recorded on the Approval and the cut.** For `EPISODE`, the ledger gets one row per story, `final:<cutId>:<candidateKey>` (`FINAL / REJECTED`, `resolvable: true`). The stories stay in the catalogue, and the member projects that are not in the catalogue are archived.

---

## 10. Packaging and publishing

### 10.1 `Packager.packageEpisode(episodeId, cutId)` (`modules/judge/src/packaging.ts`)

This is one model call (`task: 'studio.package.episode'`), next to the existing `package()`. Inputs: theme, logline, the running order with each story's title, key claims and payoff, the cold open text, the profile's thumbnail principles (`maxWords: 4`, honest curiosity: SW-005, never "15 CRAZY STORIES"), and recent titles.

Output:
- `titles: 5 × {text, claimKeys}`;
- `summary`;
- `thumbnails: 3 × {layout ∈ profile.thumbnail.layouts, text ≤ 4 words, claimKeys, story: Sk, mascotPose}`;
- `tags`.

**One package per cut, paid for once** (review of B6). A cut that has a package gets it back. A run's first call is its claim on the cut: it is looked for and written under a lock on the cut's row, so a second run (another process, the Director or a route) that finds a call for the cut in flight, or answered within `EPISODE_PACKAGING_LEASE_MS` (10 minutes) with no package stored yet, pays nothing and gets a 409. The package is stored under the same lock with a second look. No caller's lease is relied on.

**Carrying an earlier cut's options** (§9.5, when `PACKAGE` was not targeted). A claim key is positional (`S2:C002` is a claim of the second story of one running order), so nothing is carried by its key. The package records which story project each `Sk` was and, for every option, the research claim rows it rested on. A cut that tells other stories than the earlier package was made for gets a new call. The same stories in another order: each option is found again by its claim rows and given this cut's keys, then checked like any other. An option that rested on a claim this cut's stories do not have is recorded as dropped.

### 10.1a The title an episode opens on (SW-033)

An episode whose frame script opens on its title (`content.episode.opening`) is **published under that title**, and the published and spoken titles never differ:

- `loadEpisodeEvidence` reads the title from the frame script of the cut's running order (`openingTitle`).
- The Packager's prompt says the title is fixed, in place of the cold open's text ("THE TITLE (fixed)"), and asks the thumbnails' words to add to it. Its titles are still asked for and checked; each is recorded as not offered, with why.
- The package's one title is the spoken one, offered without the pays-off check (it cites no claim: it is the theme the owner approved at Gate 1). The package records it (`pay_off_check.episode.spokenTitle`), and the shortfall counts only the thumbnails (one title is enough).
- `Packager.forEpisodeCut` gives Gate 2 `spokenTitle`. `chooseTitle` and Gate 2's approval (`EpisodeService.decideFinal`) refuse any other title with a 409 in plain words; an approval with no title, or the same words, goes out under it. The FINAL digest says how the episode opens and names the title as spoken.
- No migration: the title lives in the frame script's content and the package's JSON.

### 10.2 Description and chapters

The description is built by `composeDescription()` (`packaging.ts:122`): the lead, the summary, the chapters from `episode_cuts.chapters` (one per story, plus cold open, intro and conclusion; §8.4), sources per story (the dossiers' cited sources, grouped under each story title), music credits from the segments' render reports, and `publishing.disclosureLine`.

### 10.3 Thumbnails with the mascot

`composeThumbnail()` (`packaging.ts:164`) is extended into `composeEpisodeThumbnail({layout, keyArt, mascotPose, text})`, which renders three variants at 1280×720 with sharp:
- **subject-dominant**: the story's key art (the highest-scoring vision-review frame of that story) full-bleed, with text.
- **mascot-reaction**: the key art on the left two-thirds and the mascot pose on the right. The pose is rasterised from the vector master with resvg/sharp at 720 px, never generated.
- **character-side**: the key art with the mascot small, in the corner opposite the text.

Text is set in Bebas Neue `#FFD700` with a `#0B0B0E` stroke and a `#E53935` accent bar (profile `thumbnail.*`), using `thumbLines()` for line breaks. Each variant is stored in the existing `video_packages.thumbnails` shape, `[{layout, assetId, text, paysOff, reason}]`, with its pays-off verdict (§10.4). `thumbnailAssetId` is variant 1. The owner picks a variant at Gate 2.

### 10.4 The "pays off" check (deterministic, before FINAL)

`payoffCheck(pkg, cut)` runs inside packaging, before the FINAL judgement:
1. Every title and thumbnail must carry at least one claim key.
2. Each key must resolve to a claim with verdict ESTABLISHED or PROBABLE.
3. That claim must be cited by a script block **in this cut's segments** (`script_block_claims` across the stories and the frame), so the video says it.
4. Each figure or name in the text must occur in the claim's text (`extractFigures`). A figure is read in digits or in words (`nine`, `two billion`), with its magnitude word or short form (`$15 billion` is not `$15 million`; `2bn`, `3 mn` and `40k` are read as written out; `m` is a million only with a currency) and its percent sign (`50%` is not `50`); a figure under 10 is checked when it carries a currency sign, a percent sign or a magnitude word, and a bare one when the cited claims count the same thing, or tell the same deed, with another number (`killed 9` against "killed 6 people"). A figure in a currency is not sold in another (`2 million dollars` against "2 million pounds"). In a title, any capitalised word that the episode never says in any form is a name it never says (titles are written in sentence case), except an ordinary word from a closed list that opens a sentence (`Meet…`, `Nobody…`, `Remember…`) and a number in words; a thumbnail's words are all capitals, so only names the episode itself spells are checked there. The check reads words, not meaning; what it lets through is in KI-111.

A thumbnail's word limit counts runs of letters or digits, so words joined by hyphens or slashes do not pass it.

Options that fail are dropped. Each is recorded in the existing `video_packages.pay_off_check` (`{status, items: [{kind: 'title'|'thumbnail', text, paysOff, reason}], error}`) as an item with `paysOff: false` and its reason, and a failing thumbnail variant carries the same verdict in `thumbnails[].paysOff`. If fewer than 2 titles or no thumbnail survive, one repair call is made, and never a second. The repair may correct an option's claim keys: an option dropped for the claims it cited pays off when the repair repeats it with the right ones (only a repeat of an option that already paid off is dropped as a repeat). If that still fails, the FINAL pre-check sends the package back (§9.4). The surviving options are judged once, with the cut, by `EPISODE_FINAL` (criterion `pays-off`).

### 10.5 Scheduling proposal

`proposeSchedule(channel, now)` is deterministic. It picks the earliest day that is at least 48 h ahead and at least 72 h after the channel's last SCHEDULED or PUBLISHED publication, at 17:00 UTC. The profile has no timezone or slot settings, and this design adds none. The result is stored in `video_packages.schedule_proposal = {publishAt, rule}`, and the owner confirms or edits it at Gate 2.

The stored proposal ages (it can be in the past by Gate 2), so the Gate 2 card reads `Packager.forEpisodeCut(cutId)`: the package's view with `episodeCutId`, `shortfall` and `scheduleProposal` worked out again at the reading. The card always sends `publishAt`. An approval without one is not "the proposal confirmed": the episode **uploads now** and is as its privacy says as soon as the upload ends, and the approval's note and record say so.

### 10.6 Publishing: `Publisher.approveEpisode(episodeId, input, actor)` (`modules/judge/src/publisher.ts`)

It follows `approve()` (`:154`), with these differences:
- The input names the cut the owner saw (`EpisodeApproveInput.cutId`, required; compared without regard to case). It must be the episode's newest cut, or the approval is a 409: a cut made while the Gate 2 card was open is never approved unseen. An episode whose frame project is archived is refused up front (409).
- It reads the cut (`READY`, with an asset and a FINAL Judgement) instead of the newest AnimationRender. A cut with no duration on record counts as over 15 minutes.
- The 15-minute rule (`LONG_UPLOAD_MS`, `:20`) requires `conn.longUploads === 'allowed'`, as today. An episode is always over 15 minutes.
- It creates `Publication {projectId: frame, renderId: cut.id, episodeCutId, packageId, title, privacy, publishAt}` with the chosen title and thumbnail variant. The upload metadata (category, language, made-for-kids, disclosure) comes from the profile (2B #9).
- In the same transaction it records exactly what was approved for that publication: the package, the title, the thumbnail variant, the description, the tags, the privacy and the time, the master (the cut's asset with its size and checksum; a master whose row lacks either is refused with a 409, since it could not be pinned), the account the channel is connected to, and the owner's word that the channel holds no copy when one was needed (below). The record is a `ProjectEvent` on the frame project (`EPISODE_PUBLICATION_APPROVED`, its data naming the publication), because `publications` has no column for it and B6 adds no migration (KI-113). The upload sends this record, never the package as it is later; the package's own routes also refuse a thumbnail the pays-off check dropped, and any change once the cut is `APPROVED`.
- It moves the cut to `APPROVED` and the episode to `APPROVED`, and calls `tick()`.

**The guard at the upload** (Gate 2 is absolute). Publishing is the owner's decision on exactly one cut. Before any request to the platform, `upload()` refuses an episode's publication (it ends `FAILED`) unless all of this holds:
- the cut is the episode's, on its frame project, `APPROVED`, and its newest `FINAL_VIDEO` decision is `APPROVED`;
- the episode is still `APPROVED` and its frame project is not archived;
- the cut is the episode's newest;
- the publication's channel is the episode's channel;
- exactly one record of Gate 2 names the publication (none, more than one, or one that cannot be read: refused), and the publication still names the same cut, package, title, privacy and time;
- the cut's master is the asset on record, with the size and checksum on record;
- the thumbnail on record is a variant of the record's package that passed the pays-off check;
- no other publication of the cut is `UPLOADING` or `PUBLISHED`, holds a platform video id, or failed with the copy warning, unless this record carries the owner's word about that very publication as it still is: a confirmed publication that has gained a video id since (its upload ended after the owner looked) refuses the upload, with that video named.

**Before the first request.** The guard runs when the upload claims the publication, and the whole of it runs again after the master has been downloaded (a download takes minutes), together with: the channel's connection as it is now (disconnected, or connected to another account than the record names: the publication fails with a plain reason, and no request is made), the downloaded file's size and checksum against the record, and the row still being this run's `UPLOADING` claim. Every write of an episode's upload is conditional on that claim. An upload that lost its claim sends nothing; if it lost it after a video exists, it records the video's id and a message for the owner on the row, and never turns a `FAILED` publication back into `PUBLISHED`.

**`UPLOADING` is the point of no return.** `Publisher.withdrawEpisodePublication(cutId, reason, tx?)` is the service check a Gate 2 rejection of an approved cut, or the withdrawal of its approval, calls first (A5; in the rejection's transaction, after it locks the cut's row). It fails a `SCHEDULED` or `WAITING` publication of the cut with the reason, and nothing of it is sent afterwards. While a publication of the cut is `UPLOADING` it is refused with a 409 in plain words: the upload cannot be recalled, and the owner can set the video private or remove it once the upload has ended. A published cut, and one that waits with its video already on the platform (only its last steps are left), is refused the same way, with the video named. The guard stays as the second line: an approval withdrawn without the call fails the publication at its next attempt.

A film's publication is refused when its render belongs to another project.

`upload()` (`:218`) today loads the whole file with `storage.get` and sends it in one PUT of bytes (`youtube.ts:102`). That is fine for a 5-minute film, but not for a 1–2 GB master. For an `episodeCutId` it:
- fetches the master with `getToFile` (§8.5) to a temp file;
- calls `YouTubeClient.upload` with a **streamed body**. `UploadRequest` gains `file?: {path, size}` as an alternative to `bytes`, and the existing resumable session's single PUT sends `fs.createReadStream(path)` with `content-length` and `duplex: 'half'`. The protocol is unchanged: one session and one PUT, and a failure before the whole master was sent retries the whole upload later, as today.
- sets the approved thumbnail variant (`setThumbnail`, as today). The access token is fetched after the download and again for the thumbnail, since an upload can outlast a token.

**No video twice.** An interrupted or unanswered upload is never sent again by itself:
- A running episode upload gives a sign of life every minute (its publication's `updated_at`, and its temporary directory's time). A publication left `UPLOADING` with none for `UPLOAD_STALE_MS` (30 minutes) was interrupted by a crash or a deploy. The loop, the next approval or a withdrawal marks it `FAILED` with a message that says so and that the platform should be checked for a copy. If the video's id is already on record, nothing is in doubt: the loop finishes it (the thumbnail) and sends no video again.
- Once the whole master has been sent, any answer that carries no video id is `UNCONFIRMED`: a lost answer, an unreadable one, a 2xx without an id, an error of any status (500, 503, 504 and the others), a timeout. The publication is `FAILED` at once with the same warning, and is not retried. Only a failure before the whole master was sent is retried.
- Once the platform has returned a video id, no later error leads to another send. The write of the id is retried a few times with a short backoff. If it still fails, the id is logged as an error, one last write tries to leave the row `FAILED` with the id and a message, and otherwise the row stays `UPLOADING` and ends as an interrupted upload: `FAILED` with the warning, never `WAITING`, never a retry.
- A second upload of the same cut needs a person's eyes. After a publication of a cut ended `FAILED` as unconfirmed, as interrupted, or holding a video id, `approveEpisode` refuses that cut with a 409 that says why and names the video when it is known, unless the input carries `checkedNoCopy: true`: the owner's word that the channel holds no copy (or that the copy was removed). With it, a new publication and a new approval record are written, and the word is recorded with the actor, the time and the publications it is about. A publication that failed before anything was sent is approved again as before, with no second decision recorded.
- Temporary copies left by interrupted uploads are removed at start.

Chunked resumable uploads and caption upload (`captions.insert`) are not built here; they stay in plan Stage 5 (#5, #9). The SRT and VTT files are on the episode page for the owner to add by hand if wanted. The Director derives `PUBLISHED` from the Publication. The single-film path is unchanged.

---

## 11. Budgets and cost reporting

### 11.1 Caps

| Cap | Value for Say What? | Source | Enforced by |
|---|---|---|---|
| Per story | **$16** | `production.videoCapUsd` of the pinned guide (2B #8), snapshotted into `episodes.story_cap_usd` at insert | the Autopilot's `budget()` per project, plus the Director's grants (§11.2) |
| Per episode | **$110** recommended (owner to decide, §13.1) | `production.episodeCapUsd` (new), snapshotted into `episodes.episode_cap_usd` at insert; null → no pitch | the Director's commitments (§11.2) |
| Frame | $6 | `FRAME_RESERVE_USD` (code constant) | the frame project's cap in `budget()` |
| Per research run | $4.50 | the ANTHOLOGY research config (2B #1), further capped by the story's remaining budget (2B #8) | the research stage's `CostCeilingError` (`stage.ts:1118`) |
| Per render | $3 | `production.animationCapUsd`, else `ANIMATION_MAX_COST_USD` (`env.ts:127`) | the render's `maxCostUsd` |

2B #8 treats the env values as the platform ceiling. `STUDIO_MAX_VIDEO_COST_USD` defaults to $15 (`env.ts:141`), so the deployment raises it to at least $16 (§13.1). Snapshotting at insert means a later guide edit never changes a running episode. Only the owner changes a running episode's cap, as below.

**Changing the cap (BUDGET-1).** The owner sets a new cap with `POST /api/episodes/:id/cap` (`{ capUsd, reason? }`: $1 to $1000, to the cent), or with "Change budget" in the cost card of the episode's page. `EpisodeService.setCap` locks the frame project and then the episode, as every commitment does, so nothing is committed between its check and its write. The cap can go up, or down as far as the committed cost (§11.2) and no lower. A cap below that, the cap the episode already has, or any change once the episode is over (DENIED, PUBLISHED, REJECTED, CANCELLED) is a 409 in plain words. At Gate 2, and once approved, the cap can still change, because a cut sent back may need a fix paid for. The new cap and an `EPISODE_CAP_CHANGED {episodeId, fromUsd, toUsd, actor, reason, spentUsd, committedUsd}` event on the frame project are written in one transaction, and then the Director is nudged. Changing the cap answers no hold: the owner still answers a budget hold with "Go on: I have raised its budget". It is not a learning-loop owner decision, because `OwnerDecisionKind` has no kind for it.

### 11.2 Enforcement: committed cost

New module `modules/judge/src/episodes/budget.ts`, reusing `spentUsd()` (`budget.ts:59`):

```
spent(p)    = spentUsd(db, p)                                     provider calls of project p (existing)
grants(p)   = Σ EPISODE_BUDGET_GRANTED.usd for p                  (events on the frame project)
cap(story)  = episodes.story_cap_usd + grants(story)
cap(frame)  = FRAME_RESERVE_USD + grants(frame)
open(p)     = p not archived, and not a finished story (its STORY segment in the current order is RENDERED)
committed   = Σ_members spent(p) + Σ_{open p} max(0, cap(p) − spent(p))
canCommit(x)= committed + x ≤ episodes.episode_cap_usd
```

**Commitments.** These are the only ways an episode takes on more possible spend. The Director checks each with `canCommit` while it holds the episode lease:

| Commitment | `x` |
|---|---|
| Commissioning a candidate (initial slots, replacements, a standby, a sixth story) | `story_cap_usd` |
| Re-activating a reserve (§3.7) | `story_cap_usd − spent(p)` |
| A fix grant (§9.5) to an open member (the frame, or a story still in production) | the route's estimate, recorded as `EPISODE_BUDGET_GRANTED {projectId, usd, reason}` |
| A fix grant (§9.5) to a finished story, which re-opens it | `max(0, story_cap_usd + grants(p) + the route's estimate − spent(p))`. The grant recorded is still the route's estimate. |
| The frame reserve | counted from the pitch on, because the frame project is open |

**A fix on a finished story.** Story fixes after FINAL go to stories whose segment is `RENDERED`, and whose unspent cap was released. The fix opens the story again. The Autopilot then lets it spend up to its whole cap and grants (§6.4), not only the route's estimate. So the committed cost rises by the story's unspent cap as well as the estimate. That sum is the table's row for a finished story, where `grants(p)` is what the story holds before this grant. It is the amount the Director asks `canCommit` for.

The Director writes the `EPISODE_BUDGET_GRANTED` event and takes the story's segment out of `RENDERED` in **one transaction**, after `canCommit` approved that amount. No stored row says "a fix is in progress": a finished story is read from its segment alone. A grant left on a story whose segment is still `RENDERED` would add nothing to the committed cost while the Autopilot let the story spend it. While the fix runs the story is open, and a further grant to it adds its estimate. When the fix's render is in the order, the segment is `RENDERED` again and what the fix did not spend is released.

**Why no reservation table** (critique point 10). The bound holds by construction:
- Each member project can spend at most its own cap, which the Autopilot's existing check enforces before every paid step (`spent + estimate ≤ cap`). The research ceiling inside the research step enforces it too.
- Caps only grow through commitments, and only the Director makes commitments, one advancer per episode under the lease.
- Hence `Σ spent ≤ Σ cap ≤ episode cap`.

No `SELECT … FOR UPDATE`, no `tx` parameter on `enqueueJob`, and no check inside `insertJob` is needed. The bound is as tight as today's per-project check: a step's actual cost can exceed its estimate by the estimate's error, as it can for films. A finished story's unspent cap is released at once, which is what lets a $110 cap carry two rejected candidates and a standby.

**Refusal.** A commitment that does not fit escalates with the numbers (`COST_OVERRUN`), and the episode holds. The owner raises the cap or cancels.

### 11.3 Expected cost (ESTIMATE; measured on the first run)

The language-model figures include thinking tokens (§4.2) and are scaled from the live runs in `docs/STATUS.md`:
- mining ≈ $1.87 (3 calls, 24 candidates, a 79-claim dossier);
- architecture ≈ $1.00 (2 calls);
- script ≈ $2.42 (5 calls, 2,259 words);
- storyboard ≈ $1.61 for a 110 s preview (3 calls).

**Per story (5.5 min, ≈ 825 words, ≈ 4,950 characters)**

| Stage | $ | Basis |
|---|---|---|
| Research | 3.10 | §4.2 |
| COMMISSION judge | 0.15 | `STEP_ESTIMATES_USD` JUDGE (`budget.ts`) |
| Story mining | 0.90 | live $1.87 for 24 candidates; here 10 candidates from a ≈ 40-claim dossier |
| STORY_SELECTION judge | 0.15 | JUDGE |
| Architecture | 0.60 | live $1.00 for a film; a story has 3–5 sequences |
| STORY judge | 0.15 | JUDGE |
| Script | 1.30 | live $2.42 for 2,259 words; ≈ 825 words, while the planning and fact-check calls do not shrink |
| SCRIPT judge | 0.15 | JUDGE |
| Narration | 0.50 | 4,950 chars × $0.08/1k (`elevenlabs.ts:87`) × 1.25 for regenerations |
| Pronunciation pass | 0.05 | §6.6 |
| Storyboard (VISUAL_PLAN) | 3.00 | live $1.61 for a 110 s preview; a 330 s story needs about twice the shot-planning calls |
| STORYBOARD judge | 0.15 | JUDGE |
| Animation render (member variant) | 2.00 | cast and sets (Runware $0.0011–0.0033 per image, `runware.ts:53`), choreography with thinking, look judge; ceiling $3 |
| ANIMATION judge | 0.20 | vision judge |
| **Story total** | **12.40** | the cap of $16 adds the costliest single send-back (a storyboard re-plan, $3.00) |

**Per episode (5 stories)**

| Stage | $ |
|---|---|
| Pitch (1 call with thinking ≈ $0.22; probe of 16 basic searches ≈ $0.13) | 0.35 |
| 5 stories × 12.40 | 62.00 |
| 1 candidate rejected after research (research + COMMISSION), expected | 3.25 |
| 0.3 more-research rounds (≈ $2.30 + a re-judge at $0.15) | 0.75 |
| EPISODE judge | 0.25 |
| Frame script (writer with thinking, one repair, fact check) | 1.20 |
| Frame SCRIPT judge | 0.15 |
| Frame narration (≈ 2,800 chars) and pronunciation | 0.30 |
| Frame render (rig and lower-thirds are code; backdrops are library assets made once) | 0.10 |
| Assembly | 0.00 |
| QA vision review | 0.25 |
| Packaging | 0.30 |
| EPISODE_FINAL judge | 0.30 |
| **Expected episode total** | **≈ 69.20** |
| Typical send-backs: one storyboard re-plan 3.00; one story visual fix at FINAL 2.75; one story script send-back 0.80; one frame SCRIPT send-back 0.30; one re-package 0.30 | +7.15 |
| **Typical with send-backs** | **≈ 76** |

A standby or sixth story adds ≈ $6.50 (up to its script) or $12.40 (made). The recommended episode cap is **$110**: 6 story caps ($96), the frame reserve ($6) and two rejected candidates ($6.50) come to $108.50. With that cap the Director can commit everything a normal episode needs without escalating, while expected spend stays ≈ $69–76, because unspent caps are released.

**Option B (a 3-story pilot first).** A pilot guide version with a pilot format: 3 stories × 4–7 min, 12–24 min in all. Cap ≈ **$62** (3 × 16 + 6 + 6.50), expected ≈ **$45**. It exercises every part of the system at about two thirds of the cost.

v1's Option A ($60 per episode, $10 per story) is below the expected cost once thinking tokens are counted, so it is withdrawn.

### 11.4 Cost reporting

`episodeCostReport(db, episodeId)` (`modules/judge/src/episodes/costs.ts`) is served at `GET /api/episodes/:id/costs` and shown on the episode page. It groups `provider_calls` of the episode's projects by:
- `story` (the project, labelled by candidate key and title) or `frame`;
- `stage`: the job type for calls with a `job_id`, the Judgement's `gate` for Judge calls (`judgements.provider_call_id`), and `request.task` for packaging, pronunciation and QA.

It reports `actual` (vendor-reported), `estimated` (rate card) and `unpriced` counts per group, and **expected vs. actual** against `episodes.settings.estimates` (the §11.3 tables, snapshotted at insert). It also reports:
- thinking tokens per stage against the §4.2 assumption;
- caps, grants, `committed` and the remaining headroom;
- production time per stage (job `startedAt` to `completedAt`; gap `production-time-metrics`).

When the episode is published, the report is frozen into `episodes.settings.finalCost`.

---

## 12. Implementation plan

### 12.1 Work packages

Sizes: **S** ≤ 2 days, **M** 3–5 days, **L** 6–10 days. There are two engineers: A (control plane) and B (media plane). **File ownership never overlaps** (§12.2). A1 merges first, by day 3. A5, A6 and B5 start only after the §0.1 prerequisites have merged.

| WP | Owner | Size | Deliverable | Files | Migrations | Tests |
|---|---|---|---|---|---|---|
| **A1** Schema and contracts | A | M | §2 in full | `packages/database/prisma/schema.prisma`; `migrations/20261210090000_anthology_enum_values/`, `20261210100000_anthology_episodes/`; `packages/core/src/enums.ts`; `contracts/judge.ts` (`MODEL_VERDICTS`, gates); new `contracts/episode.ts` (incl. `EPISODE_LOOPS`); `contracts/channel-profile.ts` (`episodeCapUsd` only); `apps/api/src/env.ts` (`EPISODES_ENABLED`, `QA_MODEL` rule) | both | `enum-parity.test.ts`; `judge contract test` (a model output of REJECT fails to parse); `channel-profile.test.ts` (old guides parse; the Say What? fixture with `episodeCapUsd`); `env.test.ts` (QA_MODEL required and ≠ AI_MODEL when enabled); new `anthology-migration.int.test.ts` (rows unchanged, no drift, the partial index refuses a second open pitch) |
| **A2** Frame path in core and ProjectService | A | M | §1.6: `projectKind` in `TransitionContext`, `getTransitionKind`, `resolveEnqueue`; `ARTIFACT_SIDE_JOBS`; `scriptJob` allowlist for frames; `generateFrameScript`; the `reviseScript` frame branch; `refineScript`/`narrateScript` refuse frames; `createProject(…, extra, tx?)` with kind and channel fields | `packages/core/src/pipeline.ts`; `packages/pipeline/src/project-service.ts` | none | `pipeline.test.ts` (IDEA → SCRIPT_DRAFT is START only for EPISODE_FRAME; FILM transitions unchanged, as a snapshot of the whole table); `project-service.int.test.ts` (frame script generate, revise by section number, revise from VOICE_COMPLETE; FILM paths unchanged; `createProject` inside a caller's transaction) |
| **A3** Commissioning core (= 2B #7) | A | M | `decideCommission` with floors, `commissionRubric`, `CommissionOutput`, `rightsHardFailures`, the COMMISSION artifact loader, the `finalizeJudgement` branch, `SEND_BACK_LIMITS` | new `modules/judge/src/commissioning.ts`; `rubrics.ts`; `verdict.ts`; `artifacts.ts`; `budget.ts` (limits only) | none | `commissioning.test.ts`: the mean equals `weightedScore`; band edges at 8.5 / 7.5; a 9.4 mean with evidence 7 is REVIEW; evidence 5 is a hard failure; any hard failure overrides 9.9; the rights mapping table; resolvable rules; `judge.test.ts` COMMISSION with a scripted model |
| **A4** Pitch, guard, isolation | A | M | `EPISODE_PITCH` handler, probe, guard (`repeats()`), ranking, variety, top-up; the scheduler hook and skip; `decide` refusal; the `pinProjectGuide` refusal; Gate 1 service methods | new `modules/judge/src/episodes/pitch.ts`, `guard.ts`; `modules/judge/src/scheduler.ts`; `ideas.ts` (`decide` guard only); `modules/channel/src/resolve.ts` | none | `guard.test.ts` (exact key, `repeats()`, retired never, resolvable only with new evidence, catalogue duplicate, theme guard); `pitch.test.ts` (schema, ranking, variety failure → one top-up, probe drop); `scheduler.test.ts` (an anthology channel gets no ideas; a pitch race leaves one episode) |
| **A5** EpisodeDirector | A | L | the state machine (§1.3), lease and sweep, reconciliation (§1.9) and the ledger writer with decision keys, commission and replacements, `proposeRunningOrder`, the runtime checkpoints (§5.2, §5.6), the EPISODE gate, the frame lane, cuts, QA and FINAL orchestration, fix routes and grants, Gate 2 routing, catalogue writer, committed-cost budget, cost report; the research error typing and index export | new `modules/judge/src/episodes/{director,service,running-order,runtime,budget,costs,catalogue,loops}.ts`; `modules/judge/src/index.ts`; `modules/research/src/stage.ts` (throw sites only), `index.ts` | none | `running-order.test.ts` (opener and closer, adjacency penalties, estimate rows → sixth / standby / drop / tighten); `runtime.test.ts` (measured checkpoint table); `director.int.test.ts` (every transition; two Directors on one episode act once; a crash between steps → the sweep resumes; replayed advances write no second ledger row; a research quality failure → rejection and replacement without escalation); `budget.int.test.ts` (parallel advances never commit past the cap; finished stories release their cap) |
| **A6** Autopilot | A | M | §6.4: project lease, `gateOf`, `APPROVAL_GATE_OF`, the COMMISSION send-back, holds, `belowFloor`, the render hold, member PASS branch, grants in `budget()`, escalation dedupe; the pronunciation pass (§6.6); the story-script lint and prompt paragraph | `modules/judge/src/autopilot.ts`; new `modules/judge/src/pronunciation.ts`; `modules/script/src/rules.ts`, `prompts.ts` (story paragraph only) | none | `autopilot.test.ts` (FILM unchanged: snapshot of actions on the existing fixtures; EPISODE_STORY: COMMISSION gate, holds, render hold, no packaging, archived skip); `autopilot-lease.int.test.ts` (two Autopilots on one project → one Judge call, one approval, one escalation); `pronunciation.test.ts`; `rules.test.ts` (lint) |
| **A7** API, inbox, wiring | A | M | `/api/episodes` routes (list, get, decision, final, resume, budget, costs, production); inbox cards for Gate 1, Gate 2, the pronunciation card and escalations; `inbox()` filters out `EPISODE_STORY` renders and archived projects (today it lists every SUCCEEDED render as Gate 2: `ideas.ts:370`); the episode page; container wiring of B's stage factories; the Director sweep in `server.ts` (when `WORKER_ENABLED`) and `worker.ts` | new `apps/api/src/routes/episodes.ts`; `apps/api/src/container.ts`, `server.ts`, `worker.ts`; `modules/judge/src/ideas.ts` (`inbox()` only); `apps/web/src/pages/InboxPage.tsx`; new `apps/web/src/pages/EpisodePage.tsx` | none | `episodes.int.test.ts` (Gate 1 approve and deny with strike; Gate 2 reject needs a reason and a target; 409 on a second decision; the inbox shows no story render as Gate 2) |
| **B1** FFmpeg primitives | B | M | `TARGET_STREAM`, `needsReencode`, TS and WAV normalisation args, concat lists, `masterLoudness`, detectors and parsers, frame sampling and contact sheets, subtitles | new `packages/render/src/episode/{normalise,concat,detect,frames}.ts`; new `packages/render/src/subtitles.ts`; `packages/render/src/index.ts` | none | unit tests on argument builders and on recorded stderr fixtures (blackdetect, freezedetect, silencedetect, ebur128); `episode-ffmpeg.int.test.ts`: three testsrc + sine clips with different x264 levels → TS concat → sample-exact audio; a 2 s black gap detected; loudness within 0.3 LU; SRT and VTT golden files |
| **B2** Streaming storage | B | S | `putFile` (single streamed PUT) and `getToFile` (streamed GET) for S3 and the mock | `packages/providers/src/storage.ts`, `s3/s3.ts`, `mock/storage.ts` | none | `s3.test.ts` against a fake HTTP server (streamed body, content-length, UNSIGNED-PAYLOAD); memory stays bounded for a 300 MB file (int, skipped in CI without `LARGE_IO=1`) |
| **B3** Presenter and clip compositions | B | L | `presenter` and `clip` templates, mascot rig (pivots, face swap, mouth track, pose dissolve), lower-third, logo sting; `RENDER_TEMPLATES` and params schemas | new `packages/render/src/compositions/{presenter,clip,lower-third}.tsx`, `mascot-rig.ts`; `root.tsx`; `packages/core/src/contracts/render-spec.ts` | none | `mascot-rig.test.ts` (group ids and pivots from the master; every expression has brows, eyes and mouth; open-mouth clips exist); `presenter.int.test.ts` (render 3 s at 480p; frames compared to golden stills within tolerance; the rig never touches non-vector inputs) |
| **B4** Episode script writer | B | M | §7.1 to §7.4: context, writer, validation, one repair, fact check, persistence with numbered scenes, section revision; `EvidenceBase.union`; dispatch by kind; `ScriptJobInput.episodeFrame`; the `episode-script.1` rubric as data (`episode-rubric.ts`, imported by A3) | new `modules/script/src/episode.ts`, `episode-prompts.ts`, `episode-rubric.ts`; `modules/script/src/stage.ts` (dispatch only); `modules/story/src/evidence.ts`; `packages/core/src/contracts/api.ts` | none | `episode.test.ts` (word budgets, spoiler rule, unresolved key, figure without a claim, FRAMING with a figure); `episode-script.int.test.ts` (cross-project `script_block_claims`; scenes numbered 1..N in playback order; revising section 4 keeps the others byte-identical) |
| **B5** Episode media and the member variant | B | L | the member render variant (§6.5) and its report fields; `EPISODE_FRAME_RENDER` (input hash, per-segment skip, cold-open clips, backdrops); `EPISODE_ASSEMBLE` (§8, single job, asset reuse, conditional write); `EPISODE_QA` (§9.1 to §9.3, QA reuse) | `modules/animation/src/stage/spec.ts`, `job.ts`; `packages/core/src/contracts/animation.ts` (report fields); new module `modules/episode-media/` (`frame-render.ts`, `cold-open.ts`, `presenter-spec.ts`, `assemble.ts`, `qa.ts`, `vision-review.ts`, `index.ts`, `package.json`) | none | `spec.test.ts` (member: no title scene, first-shot fade, no captions, offset reported; FILM spec byte-identical); `cold-open.test.ts` (spoiler exclusion, claim-overlap choice, fallback); `assemble.int.test.ts` (a crash mid-job → a clean re-run; a stale job's final write changes nothing; an identical manifest reuses assets); `qa.int.test.ts` (each threshold triggers; join-window exclusion; blocking brand findings); `frame-render.int.test.ts` (an unchanged segment is not re-rendered) |
| **B6** Packaging and publishing | B | M | `packageEpisode`, `composeEpisodeThumbnail` (3 layouts, mascot from vector), `payoffCheck`, `proposeSchedule`; `approveEpisode`; the streamed upload body | `modules/judge/src/packaging.ts`, `publisher.ts`, `youtube.ts` | none | `packaging.test.ts` (pays-off drops a title citing a claim the video never says; chapter folding; schedule rules); `youtube.test.ts` (streamed body with content-length; the bytes path unchanged); `publisher.int.test.ts` (episode approve → upload → PUBLISHED; the film path unchanged) |
| **J** End-to-end | A + B | M | the §12.4 scenario; the live smoke checklist | new `apps/api/src/episode-e2e.int.test.ts`; `test/fixtures/episode-*.ts` | none | as §12.4 |

**Order and timeline** (ESTIMATE, working days):
- A: A1 (d1–3) → A2 (d4–8) → A3 (d9–12) → A4 (d13–15) → A5 (d16–25) → A6 (d26–29) → A7 (d30–33).
- B: B1 (d1–4) → B2 (d5–6) → B3 (d7–15) → B5 (d16–25) → B4 (d26–29) → B6 (d30–32).
- J: d34–38.

That is about 7.5 weeks to the first finished, QA'd episode on mock providers. A5, A6 and B5 assume the §0.1 prerequisites have merged by day 16. If they slip, A5, A6 and B5 slip with them; A1–A4 and B1–B4 do not. A3 touches `rubrics.ts`, `verdict.ts` and `artifacts.ts`, which 2B #2 also touches, so A3 rebases on 2B #2 (its changes are additive: a new gate branch). A live episode then needs the owner inputs (§13.1).

### 12.2 File ownership (no conflicts)

| Area | A | B |
|---|---|---|
| `packages/database/**` | all | none |
| `packages/core/src/enums.ts`, `pipeline.ts`, `story.ts`, `contracts/judge.ts`, `contracts/episode.ts`, `contracts/channel-profile.ts` | owns | |
| `packages/core/src/contracts/render-spec.ts`, `contracts/api.ts`, `contracts/animation.ts` | | owns |
| `packages/pipeline/src/project-service.ts` | owns | |
| `packages/render/**`, `packages/providers/**` | | owns |
| `modules/judge/src/{autopilot,budget,rubrics,verdict,artifacts,scheduler,ideas,commissioning,pronunciation,index}.ts`, `modules/judge/src/episodes/**` | owns | |
| `modules/judge/src/{packaging,publisher,youtube}.ts` | | owns |
| `modules/channel/src/resolve.ts` | owns | |
| `modules/research/src/{stage,index}.ts` (error typing and export only) | owns | |
| `modules/story/src/evidence.ts` | | owns |
| `modules/script/src/rules.ts`, `prompts.ts` | owns | |
| `modules/script/src/{stage,episode,episode-prompts,episode-rubric}.ts` | | owns |
| `modules/animation/src/stage/{spec,job}.ts`, `modules/episode-media/**` | | owns |
| `apps/**` | owns | |

**Interface contracts agreed on day 1** (in `contracts/episode.ts`, owned by A):
- B exports `createEpisodeFrameRenderStage`, `createEpisodeAssembleStage`, `createEpisodeQaStage` (each a `StageHandler`), `packageEpisode`, `approveEpisode`, `runEpisodeScript` and `EPISODE_SCRIPT_RUBRIC`.
- A wires them in `container.ts` and calls them from the Director.

### 12.3 Feature flag

`EPISODES_ENABLED` (default false). While it is off:
- the scheduler pitches nothing and skips no channel;
- `/api/episodes` returns 404;
- every Autopilot branch for the new kinds is unreachable, because no project has `kind ≠ FILM`.

The project lease, the `APPROVAL_GATE_OF` table and the stronger escalation dedupe apply to FILM projects regardless of the flag. They are covered by the FILM snapshot tests in A6. When the flag is on, `QA_MODEL` is required and must differ from `AI_MODEL` (§9).

### 12.4 The first end-to-end test scenario (`apps/api/src/episode-e2e.int.test.ts`)

**Setup.**
- Postgres 16 with the migrations applied, and real ffmpeg.
- **Mocks:**
  - a mock AI with scripted outputs keyed by `request.task`;
  - a mock search provider, so the research stage itself runs on scripted model outputs;
  - mock voice (beeps whose length follows the text), image and storage (in-memory, implementing `putFile` and `getToFile`);
  - a mock publishing provider that records the streamed upload's byte count.
- A **mock renderer** registered for `renderVideo`. It produces `testsrc2` MP4s of each spec's exact duration, so CI never runs Remotion.
- A channel "Test Anthology" at L1 with `AUTOPILOT_ENABLED`, `EPISODES_ENABLED` and `QA_MODEL = 'qa-mock'` (≠ `AI_MODEL`).
- Its profile is the Stage 3 #1 Say What? seed with a **test format** that passes `ChannelFormat`'s refinements (`channel-profile.ts:110-121`) and needs only integer minutes:
  - `totalMinutes` 6.5–12;
  - stories 5–6 × 1–2 min;
  - parts: COLD_OPEN 10–20 s, INTRO 5–10 s, TRANSITION 2–5 s, CONCLUSION 10–20 s.

  The caps are `videoCapUsd` $16 and `episodeCapUsd` $110.
- A ledger row for story key `philadelphia-experiment-1943` with `retired: true`.

**Script and assertions.**
1. **Pitch.** A scheduler tick calls `ensurePitched`; the next advance ensures `EPISODE_PITCH`. The mock returns the theme "Experiments that went horribly wrong" with 8 candidates, K8 being `philadelphia-experiment-1943`.
   - The guard drops K8 (ledger `guard:…`), 7 remain, and the episode is `PITCHED`.
   - **Assert no `ChannelIdea` rows** for the channel after the tick, and that a second concurrent `ensurePitched` leaves one episode.
2. **Gate 1.** The owner approves and strikes K7 (`strikeRetire: false`, ledger `strike:…`). The status is `COMMISSIONING`, with 5 story projects (`EPISODE_STORY`, `format ANTHOLOGY`, target minutes 1–2) in `RESEARCHING`.
3. **COMMISSION**, scripted:
   - K1, K2, K4 and K5 are STRONG with every floor met.
   - K3 has a mean of 9.1 with the hard failure "The title would need exaggeration". It is REJECT and archived (ledger `commission:…` REJECTED, resolvable false), `replacements_used = 1`, and K6 is commissioned.
   - K6 first scores a REVIEW-band 7.9 and is resolvable, so it is SEND_BACK (ledger MORE_RESEARCH). **Assert** that the brief landed in `metadata.editorialBrief`, that `researchBrief` is unchanged, and that the second run's read cache key equals the first's. Its second round scores 8.7 with floors met, so it is ACCEPTED.
4. **Scripts.** Each story runs mining, architecture and script with the Judge passing. **Assert no `VOICE` job** while the episode is `SCRIPTING` or `ORDERING`.
5. **ORDERING.**
   - The estimate is recorded (`EPISODE_RUNTIME_CHECKED` ESTIMATE). The fixture puts it above the standby band, so no standby is made.
   - The scripted Judge sends back with `order` (swap S2/S3). `orderVersion` becomes 2 (v1 rows SUPERSEDED).
   - PASS → `NARRATING`.
6. **NARRATING.**
   - The scripted `voice.pronounce` returns one term at confidence 0.6 and the rest at ≥ 0.85. **Assert** one owner card for the episode and no per-project escalation. The owner decides the term, and narration proceeds.
   - Stories hold at `VOICE_COMPLETE`. The MEASURED checkpoint is in the window → `PRODUCING`.
7. **PRODUCING.**
   - Storyboards run. **Assert** that no two member `ANIMATION_RENDER` jobs are ever RUNNING at once.
   - Each story spec is the member variant: no title scene, a first-shot fade in, no `captions`, and `narrationOffsetMs` in the report. Each ANIMATION gate passes.
   - **Assert** 5 `catalogue_stories` rows with `original_episode_id`, and no `video_packages` row for any story.
   - The frame: `generateFrameScript` → frame SCRIPT. **Assert** that the scenes are numbered 1..7 in playback order, that `script_block_claims` point at story claims, and that no part cites the payoff claim of a story that plays after it. SCRIPT gate PASS → VOICE → `VOICE_COMPLETE`. The frame re-check is in the window.
8. **Frame render.** `EPISODE_FRAME_RENDER` renders 7 connective segments: COLD_OPEN, INTRO, T1–T4, CONCLUSION.
9. **Assembly, QA, first send-back.** The mock renderer injects 2 s of black into S2's render on its first attempt.
   - QA reports the blocking error `black-frames` with `segmentKey S2`. The FINAL pre-check sends it back: cut v1 is `REJECTED` with `rejected_by 'qa'`.
   - S2 is re-rendered through the story-visual route, with a grant recorded. **Assert that the frame segments are not re-rendered** (render count unchanged, `inputHash` equal).
   - Cut v2 → QA clean → package. The scripted package includes one title citing a claim no segment cites; **assert** that its `pay_off_check` item has `paysOff: false`.
   - FINAL judges the cut and the package in **one** call → PASS → `AWAITING_APPROVAL`.
10. **Crash and stale writes.** During cut v2's assembly, the test throws once after the video concat. The retry re-runs from scratch, and the cut becomes `READY` exactly once. A second, stale invocation of the handler with the first job id writes nothing (the conditional write).
11. **Gate 2.**
    - The owner rejects cut v2 with "the conclusion drags", target `CONCLUSION`, kind `words`. **Assert** an Approval `REJECTED` with notes and `episode_cut_id`, and the cut `REJECTED` with `rejected_by` the owner.
    - The frame's `reviseScript` of section 7 runs from `VOICE_COMPLETE`, then the SCRIPT gate.
    - **Assert a FULL frame re-voice** (every frame chunk has a new take), **all 7 connective segments re-rendered**, and **every story segment reused** (asset ids equal).
    - Cut v3 → QA → package reused → FINAL PASS.
    - Gate 2 approve → `Publication SCHEDULED` with `episode_cut_id` → a streamed upload (the byte count equals the master's size) → `PUBLISHED` → episode `PUBLISHED`.
12. **Global assertions.**
    - The ledger has **exactly 9 rows**: guard K8, strike K7, K3 REJECTED, K6 MORE_RESEARCH, and ACCEPTED for K1, K2, K4, K5 and K6. Every row has a distinct `decision_key`.
    - One Judgement per gate and artifact version.
    - **Profile use:**
      - each story's render spec style equals the profile's `visual.render`;
      - each dossier's provenance shows the profile's `researchFocusAreas` and the ANTHOLOGY research config;
      - every narration used the channel's voice;
      - every storyboard used the `say-what/illustrated` visual profile.
    - Chapters fall at segment offsets, with transitions folded. SRT cue times are monotonic and cover the narration.
    - `episodeCostReport` totals equal `SUM(provider_calls)`, and `committed ≤ episode cap` after every advance.
    - `GET /api/episodes/:id/production` returns every input of cut v3.
    - Two Directors and two Autopilots running concurrently produce one Judge call and one approval per gate (leases).
    - The inbox never shows a story render as a Gate 2 item.
    - The whole test is repeatable: a second episode on the same channel does not repitch the retired or the non-resolvable stories.

The Director integration tests (A5) cover the paths this scenario keeps out so its ledger stays exact: a standby, a sixth story, a measured drop and tighten, research quality failures, and budget refusals.

**Live smoke** (after the owner inputs): one real episode. It runs first as the 3-story pilot if the owner picks Option B, then in the full format. It records the measured cost per stage (thinking tokens included) against §11.3, the render throughput (gap `measure-render-throughput`), the wall-clock per stage against §6.7, and the upload.

---

## 13. Risks and open questions

### 13.1 For the owner (only what the owner must decide)

1. **The episode budget.** DECIDED 2026-12-03: **Option B, a three-story pilot first** (§5.7), with five-story episodes to follow. All figures here are US dollars; the owner read them as Australian dollars and then confirmed the AUD equivalent (≈ A$65 expected, cap ≈ A$95, at ≈ 1.45 AUD per USD). The deployment still raises `STUDIO_MAX_VIDEO_COST_USD` to at least $16.
2. **The approved ElevenLabs voice ID.** Nothing is narrated for Say What? until it is set (SW-008), including the presenter's segments.
3. **YouTube.** The OAuth client, plus an account verified for uploads over 15 minutes and for custom thumbnails. Every episode is over 15 minutes (`LONG_UPLOAD_MS`).
4. **The mascot master.** Visual approval of `mascot_front.svg`, the six expressions and the five poses. The presenter segments and thumbnails render them as they are.
5. **`QA_MODEL`.** A vision-capable model other than `AI_MODEL` for the final QA review. Episodes do not start without it (§9).

Publishing slots are no longer a question. Each date is proposed by the fixed rule in §10.5 and confirmed at Gate 2.

### 13.2 Engineering risks (handled by the team)

| Risk | Impact | Mitigation |
|---|---|---|
| Render throughput is measured only once (≈ 7 fps, 4 vCPU) | 5 stories ≈ 2.3 h of rendering; a look-judge re-stage doubles a story | one member render per episode at a time (§6.7); measure on the production instance first (gap `measure-render-throughput`); the presenter template has no depth shaders |
| Cost estimates rest on an assumed thinking-token budget (+2k/4k/8k) | caps mis-set | §11.4 reports thinking tokens and expected vs. actual per stage from the first run; the research preset is retuned if off by > 30% |
| Script estimates miss the measured runtime | an episode outside 25–36 min | the standby band (§5.2) and the measured checkpoint before any storyboard or render spend (§5.6) |
| A word fix re-voices the whole frame | ≈ $1.75 and ≈ 50 min per fix | quoted in §9.5; reusing takes across script versions is left out (§13.3) |
| Concat of segments with differing encoder headers | decode glitches at joins | TS intermediates (in-band SPS/PPS); probe-based re-encode fallback; QA's boundary frames in the vision review |
| A/V drift at joins | lip-sync and caption offsets | audio trimmed or padded to `frames/30` per segment; QA A/V delta checks |
| FINAL digest too large | FINAL misses faults | a summary digest of ≈ 16k chars; a digest over the limit escalates, never truncates (§9.4) |
| The Judge shares a model family with the creators | correlated blind spots | inputs restricted to artifacts and evidence; integer floors and verdicts by code (§3.2); deterministic checks decide every technical fault; QA's vision review on a different model (§9) |
| One PUT for a 1–2 GB upload | a network blip repeats the whole upload | the existing publisher retry with backoff; chunked resumable upload stays in plan Stage 5 |
| Cross-project claim links (`script_block_claims` → story `research_claims`, ON DELETE CASCADE) | deleting a story's dossier would silently drop frame citations | story projects in the catalogue or in an open episode cannot be deleted (API guard); `episode_segments.story_project_id` is `Restrict` |
| Stage 2B slips | A5, A6 and B5 cannot start | §0.1 lists exactly what is needed, with acceptance; A1–A4 and B1–B4 do not depend on it |
| Enum values used in the same migration | migration failure | enum additions in their own migration (§2.1) |
| The rights screen misses a case | policy strike | conservative hard failures; `needsCounsel` escalates; the vision review flags graphic content |
| Presenter rig on a software renderer (`swangle`) | slow SVG rendering | the rig keeps fewer than 200 paths per frame; pre-rasterised backdrop; measured in B3's int test |

### 13.3 Deliberately left out

These are left out because they are not on the §16 path:
- compilations (the data model is ready, §2.14);
- reuse of reserve stories across episodes;
- analytics-driven commissioning and automatic pitch-calibration weighting;
- six-story episodes started up front (a sixth story is added only for runtime);
- multiple languages;
- sound-effect and ambience beds;
- reuse of voice takes across script versions;
- chunked resumable uploads, caption upload, multipart and ranged storage transfers (plan Stage 5 #5, #9);
- publishing slots and a channel timezone.

---

## Appendix A. Critique resolution

The independent critique of v1 raised 27 points: 3 blockers, 13 majors and 11 minors. Each was checked against `/home/user/vidgen` main at `41c7ffe`. All 27 hold. Four are resolved with a mechanism other than the one the critique suggested (5, 10, 11, 24), and the table says why.

| # | Severity | Point (short) | Verified against | Resolution | Where |
|---|---|---|---|---|---|
| 1 | Blocker | The frame's SCRIPT path cannot run. IDEA's only next status is RESEARCHING, `resolveEnqueue` has no project kind, `scriptJob` refuses IDEA, `generateScript`/`reviseScript` require an approved architecture, and sections are numeric. | `pipeline.ts:46,243,252,323`; `project-service.ts:402-418,498,710`; `autopilot.ts:108`; `artifacts.ts:139` | Accepted. New WP **A2**: `projectKind` in the transition context and `resolveEnqueue`; the frame allowlist (IDEA, VOICE_COMPLETE); `generateFrameScript`; the `reviseScript` frame branch. Frame parts are stored as scenes numbered 1..N with blocks `<seq>.<n>`, so revise, send-back and the digest work unchanged. | §1.6, §7.2, §12.1 |
| 2 | Blocker | §16's illustrated visuals and the profile wiring are Stage 2B work the design assumed or duplicated with its own heuristics. | `docs/IMPLEMENTATION_PLAN.md:71-85` (2B PLANNED) | Accepted. §0.1 lists the prerequisites (2B #1, #2, #4, #5, #6, #8, #10; Stage 3 #1–#4) with acceptance criteria, and gates A5, A6 and B5 on them. `isShortForm`, `storyConfigFor` and `researchConfigFor` are removed. The e2e asserts that the profile's render style, focus areas, voice and visual profile were used. | §0.1, §4, §6.2, §12.1, §12.4 |
| 3 | Blocker | A story render is not usable as a segment: a 3 s title card, burned-in captions, and no reported narration offset. | `spec.ts:12,68-122`; `job.ts:94,571`; `render-spec.ts:616` | Accepted. An **episode-member render variant**: no title card, 400 ms fade in and out, no captions, and `narrationOffsetMs` in the report. One caption policy, sidecar SRT/VTT only. Cold-open clips are cut from the caption-free render. v1's wrong claim that story renders start with a fade from black is corrected. | §6.5, §7.7, §7.8, §8.4 |
| 4 | Major | Fix routes were undercosted and assumed a partial re-voice, which the voice module does not do. | `modules/voice/src/service.ts:427` | Accepted. A costed fix-route table (from ASSEMBLY ≈ $0.55 to story words ≈ $7.25). A connective word fix means a full frame re-voice and every connective segment re-rendered. The e2e asserts both, and that story segments are reused. | §7.5, §9.5, §12.4 |
| 5 | Major | Concurrency: the sweep would run in every API process, the Autopilot's `running` map is in memory, and `escalate` dedupes only against the last event. | `server.ts:42-46`; `worker.ts`; `autopilot.ts:138,153,614` | Accepted, with a different mechanism. The sweep runs only where the runner runs. A **per-project Autopilot lease** (columns, 600 s) is used instead of `pg_try_advisory_xact_lock`, because an interactive transaction would pin pool connections across minutes-long Judge calls. `escalate` dedupes since `statusChangedAt`. Test: two Autopilots produce one Judge call and one approval. | §1.7, §1.8, §6.4, §12.1 |
| 6 | Major | Research quality failures are NonRetryable, so every thin candidate would escalate to the owner. | `research/src/stage.ts:52,227,377,460,565,915,1118`; `autopilot.ts:205-209` | Accepted. `ResearchInsufficientError` with `RESEARCH_FAILURE_KINDS`, exported. The Director records `research-failed:<jobId>` (REJECTED, resolvable), archives the project and replaces it, with no escalation. Other failures escalate. | §3.2, §1.9 |
| 7 | Major | Runtime was controlled only by script estimates, with no check before render money is spent. | `schema.prisma:1801` (`totalDurationMs`) | Accepted. A STANDBY sixth candidate near the floor; a new `NARRATING` status with stories held at VOICE_COMPLETE; a **measured checkpoint** from voice assemblies; the frame is started after it and re-checked after its own narration. | §5.2, §5.6 |
| 8 | Major | Costs ignored adaptive-thinking output tokens; the research estimate was too low. | `anthropic.ts:22,34`; `docs/STATUS.md` live costs | Accepted. Recomputed with +2k/4k/8k thinking tokens and scaled from the live runs: research $3.10 (12 sources, read effort low, ceiling $4.50), story $12.40, episode ≈ $69.20, typical ≈ $76. Option A ($60) withdrawn. | §4.1, §4.2, §11.3 |
| 9 | Major | The budget counted spend plus in-flight jobs, not commitments, so replacements could commit past the cap. | `budget.ts:38-59` | Accepted. A **committed-cost** model: spent + the unspent cap of every open member. Commissions, standbys, re-activations and fix grants are checked by the Director against the episode cap. Recommended cap $110 (6 × 16 + 6 + 2 × 3.25), or Option B. | §11.1, §11.2, §13.1 |
| 10 | Major | The `FOR UPDATE` reservation needed `tx` plumbing through `enqueueJob`, and `insertJob` paths escaped it. | `project-service.ts:149,977` | Accepted, with a different mechanism. There is no reservation at all. The bound holds by construction: each project is held to its own cap by the existing check, and caps grow only through Director commitments under the episode lease. | §11.2 |
| 11 | Major | Callbacks (`onCommissioned`, `onStoryRendered`) lose outcomes on a crash and can double-write the ledger. | `container.ts:222` | Accepted, with a different mechanism. The Director **reconciles from durable facts** on every advance (§1.9 table) and is the only ledger writer, with a unique `decision_key` per row. The Autopilot only nudges. | §1.9, §2.7, §6.4 |
| 12 | Major | A weighted mean hides a weak criterion, `passAt: 7.5` violates the integer contract, and REVIEW-band reserves could take slots. | `contracts/judge.ts:72,94`; `verdict.ts:150` | Accepted. Integer floors (evidence 8, runtime 7, others 6) and fatal levels (evidence ≤ 5, runtime ≤ 4). Only STRONG with every floor met commissions at L1; REVIEW gets one more research round, then RESERVE. Replacement step 3 uses only previously ACCEPTED reserves, re-judged after 30 days. | §3.2, §3.7 |
| 13 | Major | The anthology channel would also get single-film ideas and FILM projects. | `scheduler.ts:43-47`; `ideas.ts:326`; `resolve.ts:133` | Accepted. The scheduler skips idea generation for ANTHOLOGY channels and calls `ensurePitched`; `decide` refuses them; `pinProjectGuide` refuses FILM + ANTHOLOGY. Test: no `ChannelIdea` rows. | §3.1, §12.4 |
| 14 | Major | A FINAL digest of 25–36 min of transcripts exceeds `DIGEST_MAX_CHARS`. | `artifacts.ts:36` | Accepted. A summary digest (≈ 16k chars): the connective script, per-story summaries and scores, order, QA and vision findings, cold-open payoffs, the package. No story transcripts. Over the limit escalates. | §9.4 |
| 15 | Major | QA was not independent: the same model as the creators (`JUDGE_MODEL` falls back to `AI_MODEL`). | `env.ts:54` | Accepted. `QA_MODEL` is required when episodes are enabled and must differ from `AI_MODEL` (startup refuses otherwise). New `qa_reports.reviewer_model`. Deterministic checks block, and blocking photoreal or off-model-mascot findings prevent a FINAL PASS. | §9, §9.2, §9.3, §13.1 |
| 16 | Major | KI-73: every detected name blocks narration and escalates, so an episode would stop on almost every story. | `voice/src/service.ts:209-215,616`; `KNOWN_ISSUES.md` KI-73 | Accepted. `resolvePronunciations`: one low-effort call; confidence ≥ 0.85 approved via `updatePronunciation(…, 'judge')`; the rest in one owner card per episode; FILM unchanged. The Gate 2 card lists the names the Judge approved. | §6.6 |
| 17 | Minor | Adding REJECT to `JUDGE_VERDICTS` lets the model emit it; the claim verdict LIKELY does not exist. | `contracts/judge.ts:48,115`; `enums.ts:158` | Accepted. `MODEL_VERDICTS` for `JudgeOutput`; REJECT recorded only; COMMISSION uses `CommissionOutput` with no verdict. PROBABLE replaces LIKELY throughout. | §2.2, §3.2, §7.1, §10.4 |
| 18 | Minor | v1 was written against the unmerged `vidgen-s2` branch, duplicated `videoCapUsd` as `storyCapUsd`, and had stale line references. | `git log` (`41c7ffe`); `channel-profile.ts:322-327` | Accepted. Rebased on main `41c7ffe`. `videoCapUsd` is reused, and only `production.episodeCapUsd` is added. Line references refreshed. | header, §2.12, §11.1 |
| 19 | Minor | The guard claimed Jaccard 0.6 matched `repeats()`, which is an overlap coefficient at 0.5. | `ideas.ts:40,127,140` | Accepted. The guard calls `repeats()` itself. | §3.4 |
| 20 | Minor | Not every `selectionProblem` caller was listed. | `artifacts.ts:107`; `autopilot.ts:335`; `project-service.ts:724`; `story-views.ts:166,376,482`; story module callers | Accepted. All callers listed as 2B #2 acceptance. | §0.1 |
| 21 | Minor | The 216 s COMMISSION pre-check is unreachable (a failed quality gate never reaches RESEARCH_REVIEW), and floors were constants. | `stage.ts:227` | Accepted. COMMISSION pre-checks removed. Runtime floors derive from the format (`minutesEach.min × 60 × 0.9`, `max × 60 × 1.1`). | §3.2, §3.6, §9.1 |
| 22 | Minor | The e2e test format was invalid (fractional minutes in Int columns), the ledger count was vague, and the package/FINAL order was inconsistent. | `schema.prisma:635-636`; `channel-profile.ts:74,94,110-121` | Accepted. An integer test format (5–6 × 1–2 min, 6.5–12 min total, valid parts); caps $16/$110; ledger exactly 9 rows; one order (QA → package → FINAL, no addendum). | §12.4, §9.4, §10.4 |
| 23 | Minor | A frame transition cancels QUEUED side jobs of older `phaseSeq`, and `insertJob` dedupes only within one `phaseSeq`. | `project-service.ts:944-960,977` | Accepted. `ensureJob` looks for a QUEUED or RUNNING job of the type whatever its `phaseSeq`, and re-ensures a cancelled one on the next advance. | §1.4 |
| 24 | Minor | `ctx.assertLockHeld` does not exist; `EPISODE_MAX_PARALLEL_RENDERS` was an unneeded setting; no wall-clock was given. | `runner.ts`; `env.ts:36`; `ANIMATION_ENGINE.md:80` | Accepted, with a different mechanism. Final writes are conditional on the job id (no lock guard). One member render per episode at a time through an Autopilot hold (no setting). Wall-clock table: ≈ 5 h at concurrency 3, ≈ 9 h at 1. | §1.8, §6.7, §8.6 |
| 25 | Minor | Two pitches could race per channel; caps were snapshotted at Gate 1, not insert; `createProject` opens its own transaction. | `project-service.ts:119-125` | Accepted. A partial unique index (one PITCHING/PITCHED per channel); caps snapshotted at insert and no pitch without `episodeCapUsd`; `createProject(…, tx)`. | §2.1, §2.5, §3.1, §1.6 |
| 26 | Minor | Scope creep: multipart resumable storage, resumable YouTube upload, `captions.insert`, `publishing.slots`, 12 cut states, loop bounds in the profile. | `youtube.ts:102`; `publisher.ts:218` | Accepted. Assembly is a single from-scratch job keyed on the manifest hash. `putFile`/`getToFile` are single streamed transfers. The upload uses a streamed body in the existing one-PUT protocol. No caption upload, no slots, 5 cut states, loop bounds as `EPISODE_LOOPS` constants. The rest stays in plan Stage 5. | §2.3, §2.5, §8.5, §8.6, §10.5, §10.6 |
| 27 | Minor | REJECTED or FAILED cuts could be reused; rejected members stayed visible; the inbox lists every story render as Gate 2. | `ideas.ts:370` | Accepted. Only READY or ASSEMBLING cut rows are reused (assets may be reused by manifest hash). Rejected members are archived. `inbox()` filters EPISODE_STORY renders and archived projects. | §2.9, §8.6, §9.5, §12.1 (A7) |
