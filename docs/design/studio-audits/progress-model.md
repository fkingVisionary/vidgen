# Progress model: where each video is and how far along (progress-model)

Date: 2026-12-04. Branch read: `ccr-d2d27e6c-lnf0fe` at `9b71926` (the A3 merge landed while this audit ran; line numbers are from that head). Worktrees read, never edited: `vidgen-a4`, `vidgen-a5a`, `vidgen-lb`. Production read with GET only.

## 0. Summary

- Today's percentage is `stages complete / 9`, derived from the project status alone (`packages/core/src/stages.ts:43-56`). Four of the nine stages cannot be reached on the real path (KI-13), so a finished, packaged, published film reads 56%. The one film in production reads 42% while its video sits in the Gate 2 inbox.
- "Who has the ball" exists only per project (`Autopilot.state()`, `modules/judge/src/autopilot.ts:776-811`), reports WORKING when nothing is happening (`:810`, KI-29), and is not on any list. Nothing lists escalations, failed jobs or stalled projects across productions.
- An anthology episode has no progress at all yet, and its member projects (stories, frame, rejected candidates) would appear as unrelated rows in the flat project list (`apps/api/src/views.ts:101-105`).
- Everything needed for an honest model is already durable: status and `status_changed_at`, jobs with start and end times, the activity log, judgements, approvals, the cost ledger, renders, packages, publications, and for episodes the candidate, segment and cut rows. No new table is needed. Two small additive facts are missing (section 2, items 7 and 8).
- Proposal: one pure function in core, `deriveProgress(snapshot, ctx)`, that turns rows into one `ProductionProgress` for a film, an episode story, a frame or an episode. It uses the owner's own thirteen-step chain plus the two owner gates and the upload, a percentage weighted by measured machine time, one "waiting on" answer with a reason and a button, time in stage, an estimate of work left as a range, and spend against the cap. A set-based loader feeds it (about ten queries for a whole board, whatever its size), served at `GET /api/productions` and two detail routes, and polled adaptively with the clock ticking in the browser.

## 1. What exists

### 1.1 Durable facts the model can read

| Fact | Where | What it gives |
|---|---|---|
| Project status (26 values, ordered) | `packages/core/src/enums.ts:19-47`; table `STATUS_DEFINITIONS` at `packages/core/src/pipeline.ts:46-167` | The phase; whether it runs jobs, waits at a gate, or is a milestone that needs a start (`next`) |
| `status_changed_at`, `failed_from_status`, `phase_seq`, `archived_at`, autopilot lease columns | `packages/database/prisma/schema.prisma:767-792` | Time in the current status; where a failure happened; which jobs belong to the current pass; the lease columns exist but no code uses them yet (A6 is not started; a grep for `autopilotLease` outside the generated client finds nothing) |
| Status history | `STATUS_CHANGED` event with `{from, to, kind, reason, actor}` (`packages/pipeline/src/project-service.ts:1316-1322`) | Start and end of every past status, and who moved it |
| Jobs | `schema.prisma:883-929`: `status`, `attempts`, `max_attempts`, `run_after`, `locked_at`, `locked_by`, `started_at`, `completed_at`, `is_mock`, `error`, `phase_seq` | Running, queued, retry backoff, failed, mock, run time. `started_at` is set again on every claim (`packages/pipeline/src/queue.ts:42`), so `completed_at - started_at` is the last attempt only |
| Job lifecycle | Runner defaults: poll 1 s, concurrency 1, lock timeout 15 min, heartbeat 30 s (`packages/pipeline/src/runner.ts:67-70`); abandoned jobs recovered at most every 60 s (`:121-138`); retry with backoff writes `JOB_RETRY_SCHEDULED` (`:240-262`); a failed phase job moves the project to FAILED, a failed side job leaves it where it is (`project-service.ts:1239-1244`) | Every failure and stuck case in section 3.7 |
| Job progress notes | `ctx.progress()` writes a `JOB_PROGRESS` event with the job id, a sentence and `data` (`packages/pipeline/src/context.ts:98-103`). 63 call sites across research, story, script, voice, storyboard and animation. Most carry `data.step`; only the render carries a fraction (`modules/animation/src/stage/job.ts:624`: `{ step, progress }`) | The current activity in plain words; a real fraction for renders |
| Side jobs | `ANIMATION_RENDER` and the four `EPISODE_*` jobs never move the status (`pipeline.ts:205-221`) | The back half of a film is invisible to the status |
| Judgements | `schema.prisma:2891-2935`: gate, artifact, verdict, score, fixes, `precheck`, `advisory`, `cost_usd`, `provider_call_id` | What the Judge decided at each gate, and (through the ledger row) how long the call took |
| Approvals | `schema.prisma:931-965`: gate, decision, `decided_by` (a person, `judge`), artifact ids, `episode_cut_id` | Who passed each gate and when |
| Autopilot actions | `AUTOPILOT_ACTION` event with `{action, gate, judgementId, status, level, key?}` (`autopilot.ts:765-771`); actions APPROVED, SENT_BACK, ESCALATED, STARTED, REGENERATED, ADVISED (`packages/core/src/contracts/judge.ts:92`) | Escalations with their reason, send-back counts (`autopilot.ts:735-746`), starts |
| What the autopilot waits on | `step()` (`autopilot.ts:255-301`): an active job, FAILED, a human gate (`HUMAN_GATES`, `:96`), a Judge gate (`GATE_OF_STATUS`, `:86-93`), the kill switch, or the next start. Budget refusals escalate with keys `config:`, `budget:`, `render-cap:` (`:709`, `:719`, `:728`); a Judge that cannot answer with `unavailable:` (`:335`, `:610`) | The inputs to "waiting on" |
| Cost ledger | `provider_calls` (`schema.prisma:988-1036`): project, job, actual and estimated cost, basis, `duration_ms`, mock flag. `spentUsd()` sums it per project (`modules/judge/src/budget.ts:174-178`); caps from the pinned guide within the platform ceiling (`budget.ts:106`); typical step costs (`budget.ts:34-45`) | Spend so far, the cap that applies, an expected total |
| Render, package, publication | `animation_renders` (`schema.prisma:2842-2883`: status, started, finished, `checks_passed`, cost, error); `video_packages` (`:3023`); `publications` (`:3090`: SCHEDULED, UPLOADING, WAITING, PUBLISHED, FAILED, `publish_at`, `not_before`, `error`; statuses at `modules/judge/src/publisher.ts:177,234,249,278,284`) | The real back half of a film: animated, judged, packaged, approved, uploaded |
| Episode | `episodes` (`schema.prisma:3136-3194`): 15 statuses (`:655-671`), `stories_target`, `story_cap_usd`, `episode_cap_usd`, `order_version`, `replacements_used`, `repitches_used`, `hold_reason`, `held_at`, Gate 1 fields, Director lease | Phase, hold, bounds used, caps |
| Episode members | Candidates with 8 statuses and `project_id` (`:3196-3249`); the append-only ledger (`:3251-3301`); segments per order version with status PLANNED, RENDERED, FAILED, SUPERSEDED (`:3303-3342`); cuts with status, `rejected_by`, `rejection_target` (`:3344-3387`) | Counts per step ("2 of 3 stories scripted"), fix routes |
| Episode contracts | `CandidateView`, `EpisodeSegmentView`, `EpisodeCutView`, `EpisodeView` (`packages/core/src/contracts/episode.ts:528-628`); `EpisodeCostReport` with `budget.committedUsd`, `headroomUsd` and `productionTime` per stage (`:631-664`); loop bounds `EPISODE_LOOPS` (`:35-54`) | The read shapes A7 will serve; none of them carries a percentage, a current activity, a "waiting on" or an estimate |
| Episode design | State table (`docs/design/ANTHOLOGY_EPISODES.md:113-132`), jobs and idempotency (`:134-162`), story and frame paths (`:164-207`), triggers and sweep (`:209-214`), leases (`:216-231`), reconciliation from durable facts (`:233-249`), wall-clock estimates (`:1321-1337`), budgets (`:1794-1833`) | The Director derives state from stored rows; the progress model can read the same rows |

### 1.2 What the dashboard shows today

- **Percentage.** `computeProgress` averages a weight per stage over the nine stages: not started 0, in progress 0.4, failed 0.4, awaiting approval 0.8, complete 1 (`packages/core/src/stages.ts:43-56`). Stages come from the status only (`stages.ts:26-41`). The list computes it without knowing whether the phase's jobs finished (`apps/api/src/views.ts:70`, `:104`).
- **Stage strip.** Nine boxes: Research, Story, Script, Voice, Storyboard, Assets, Timeline, QA, Final (`apps/web/src/components/StagePipeline.tsx:6-35`). Only the first five can link to a page (`apps/web/src/pages/ProjectPage.tsx:73-82`).
- **Home list.** A six-column table that scrolls sideways on a phone: title, status badge, a 24-unit bar, runtime, created, updated (`apps/web/src/pages/ProjectsPage.tsx:32-65`), refreshed every 10 s (`:12`). No channel, no "waiting on", no cost, no activity.
- **Next step.** `nextStep()` is derived in the browser from the whole project detail (`apps/web/src/next-step.ts:54-167`). It covers the voice and storyboard stages and a failed narration or planning job, and returns null for every earlier and later stage (`:166`). The autopilot's sentence is put in front when the channel is above L0 (`:58-66`).
- **Autopilot state.** OFF, WORKING or WAITING with a stage and a reason, plus spend and cap (`packages/core/src/contracts/judge.ts:205-226`), shown only in the project's Judge panel (`apps/web/src/components/judge.tsx:55-62`).
- **Inbox.** Ideas waiting, finished videos, idea batches, resting Ideas agents (`modules/judge/src/ideas.ts:519-562`). No escalation, no failed job, no stalled project. The header badge polls it every 60 s from every page (`apps/web/src/components/Layout.tsx:19`).
- **Refresh.** Polling only. The project page and five stage pages refetch the whole project detail every 1.5 s while a job is queued or running, else every 10 s (`ProjectPage.tsx:36`). There is no event stream.

### 1.3 Production today (GET only)

- Two channels, both ACTIVE at L0: `history-economics` (1 project, guide v4) and `say-what` (0 projects, guide v1). I was told the old channel is paused; `GET /api/channels` returns `status: ACTIVE`, `autonomyLevel: L0` for it.
- One project, `tulip-mania`: status VOICE_REVIEW, progress 42, autopilot OFF, $47.22 spent against a $15 cap shown as `capSource: platform`, 1,238 provider calls, 19 failed.
- Its newest event is an escalation ("There is no whole-script narration of the approved script to approve"). It has 11 animated renders of a 113 s preview storyboard; the Judge's pre-checks sent the newest back. The inbox lists it under "Videos to watch" (1) beside 5 ideas.
- Response cost, one sample each: project detail 44.6 KB in 0.57 s (73% of it is the 50 newest jobs with their `result` payloads); inbox 17.8 KB in 0.23 s; project list 0.5 KB in 0.10 s.
- Measured run times of succeeded real jobs on that project (`completedAt - startedAt`):

| Job | Runs | Seconds | Median |
|---|---|---|---|
| RESEARCH | 1 | 996 | 16.6 min |
| STORY_MINING | 2 | 558, 775 | 11 min |
| STORY_ARCHITECTURE | 1 (a 0.1 s run that only replayed its saved progress is left out) | 1,305 | 22 min |
| SCRIPT | 5 | 246, 587, 630, 696, 750 | 10.5 min |
| VOICE | 1 (I could not tell whether it was an audition or more) | 97 | 1.6 min |
| STORYBOARD_PREVIEW (110 s of narration) | 1 | 559 | 9.3 min |
| ANIMATION_RENDER (a 113 s video) | 8 | 399 to 1,514 | 15.6 min |

The render spread is almost fourfold for the same storyboard, so any estimate must be a range.

## 2. What is missing or wrong, ranked by how much it hurts the owner

1. **The percentage is wrong for every real film.** The real path stops moving the status at STORYBOARD_APPROVED (`pipeline.ts:132`; KI-13 in `docs/KNOWN_ISSUES.md:36`). The render, the Judge's verdict on it, the package, Gate 2 and the upload live in other tables. Five of nine stages complete is 56%, and it stays 56% through rendering, packaging, approval and publishing. Each stage counts the same although a render is about 37% of the machine time and a Judge call under 1% (seed figures, section 3.3). Waiting for the owner counts as 80% of a stage.
2. **No list answers "what needs me, what is running, what is stuck".** The answer exists per project only. Escalations are activity-log lines (`autopilot.ts:758-762`) that no route lists; a failed job at L0 is visible only on that project's page; the inbox has neither (`ideas.ts:519-562`). The owner must open each project to find out.
3. **The autopilot says "working" when nobody is.** `state()` falls through to WORKING (`autopilot.ts:810`), and there is no sweep for films, so a lost nudge stalls a project silently (KI-29, `docs/KNOWN_ISSUES.md:53`). It also offers "Gate 2: watch the video" as soon as any render has succeeded, without reading the Judge's verdict on the newest one (`autopilot.ts:799-802`: any SUCCEEDED render). This is a second, weaker copy of the autopilot's own decision logic.
4. **Episodes have no progress, and they will flood the flat list.** `listProjects` returns every project row (`views.ts:101-105`). A three-story pilot with seven candidates adds up to eight rows (stories, rejected candidates, a frame named `episode-<uuid>`, `vidgen-a4/modules/judge/src/episodes/service.ts:130`), each with a film percentage that can never reach 100: a story ends at STORYBOARD_APPROVED and a frame at VOICE_COMPLETE (`pipeline.ts:177`). `EpisodeView` has no percentage, activity, waiting-on or estimate.
5. **No time information.** Nothing shows time in stage, how long the owner has been keeping something waiting, whether a job is slower than usual, or how much work is left. The data is there (`status_changed_at`, job times, events) and unused (the only reader of `statusChangedAt` is `autopilot.ts:803`).
6. **Cost against the cap is per project, behind a panel, and not honest about enforcement.** Tulip Mania shows $47.22 "of $15.00". The per-video check runs only in the autopilot (`autopilot.ts:715-721`) and packaging (`packagingBudget`, `budget.ts:144`); at L0 nothing I found stops manual starts from passing the cap. I did not check every manual route. The board should say "over" and say whether the cap is being enforced.
7. **Two facts the dashboard needs are not sent.** `JobView` has no `runAfter` or `lockedAt` (`packages/core/src/views.ts:88-101`, `apps/api/src/views.ts:37-52`), so a retry backoff and a silent worker cannot be told apart from "queued". `ProjectEventView` drops `data` (`views.ts:63-68`), so the render fraction and the escalation key never reach the browser.
8. **An episode has no "since".** `episodes` has `held_at` and `theme_decided_at` but no `status_changed_at`, and no status-change event is specified. Time in stage for an episode cannot be derived unless the Director (A5b, not started) writes one.
9. **Escalation reasons are prose plus a dedupe key.** Budget, failure, Judge-unavailable and blocked starts can only be told apart by key prefix (`budget:`, `failed:`, `unavailable:`, `voice-blocked:`, `render-failed:`, `stuck:`). A code on the event would let the board say "budget" or "failure" without parsing.
10. **Polling is heavy where it is fast and slow where it matters.** The 44.6 KB detail is refetched every 1.5 s during a job (13 parallel loads, `views.ts:155-169`), while the home list refreshes every 10 s with almost nothing in it. The inbox runs five or more queries per finished render, one after another (`ideas.ts:526-560`).
11. **Typical durations are not measured.** The design names the gap (`production-time-metrics`, `measure-render-throughput`; `docs/IMPLEMENTATION_PLAN.md:216`). Without them an estimate is a guess, and the first live episode is the moment to start collecting.

## 3. The proposed model

### 3.1 Principles

1. **One function, one answer.** The board, the project page, the episode page, the inbox count and the autopilot's own state all read the same derived object. Nothing is stored: like `deriveStages`, it is computed on every read from rows, so it cannot disagree with them.
2. **Read artifacts, not only the status.** The back half of a film is read from the render, its judgement, the package, the publication and the Gate 2 approval. The status machine is not changed, so its tests and snapshots keep passing, and KI-13 stops hurting the owner before Stage 5 fixes it.
3. **The percentage measures machine work.** Time the owner spends deciding never moves it. A card can honestly say "97%, waiting for you for 3 hours".
4. **Say who has the ball, once.** Exactly one `waitingOn` per production, with a reason in a sentence and one button.
5. **Never round a problem away.** Failed, held, over budget, stalled and mock each have a visible state. A percentage is 100 only when the video is published (a story: when its segment is in the catalogue).

### 3.2 The ordered steps

The owner was given a thirteen-step chain. The model uses those words, adds the two owner gates where they fall, and ends with the upload. The same list serves a film and an episode.

| # | Step | Phase (phone bar) | Film: read from | Episode: read from |
|---|---|---|---|---|
| 1 | Discover | Idea | The idea that started it (`channel_ideas`), or "created by you" | `PITCHING`: the `EPISODE_PITCH` job |
| G1 | Gate 1 (owner) | Idea | The idea's approval; done for a hand-made project | `PITCHED`: the theme decision |
| 2 | Research | Research | `RESEARCHING`, the RESEARCH job | `COMMISSIONING`: research jobs of the slot candidates, "2 of 3" |
| 3 | Evaluate | Research | `RESEARCH_REVIEW`: the Judge (a film from an approved idea) or the owner (an L1 film with no idea, `autopilot.ts:266-268`; every gate at L0) | COMMISSION judgements per candidate |
| 4 | Commission | Research | The RESEARCH approval | Slots holding an ACCEPTED candidate, "2 of 3"; replacements used "1 of 3" |
| 5 | Script | Writing | `STORY_MINING` to `SCRIPT_DRAFT`: mining, selection, architecture, the STORY gate, the draft (sub-steps in the detail view) | `SCRIPTING`: stories with an approved script, "1 of 3" |
| 6 | QA (script) | Writing | `SCRIPT_REVIEW`: fact check and the Judge's SCRIPT gate | Story SCRIPT gates, then `ORDERING`: the running order and the EPISODE gate |
| 7 | Narrate | Sound and picture | `VOICE_GENERATING`, `VOICE_REVIEW` | `NARRATING`: stories at VOICE_COMPLETE, then the measured runtime check |
| 8 | Plan visuals | Sound and picture | `VISUAL_PLANNING`, `STORYBOARD_REVIEW` (the whole-film storyboard, scope FULL) | `PRODUCING`: stories with an approved storyboard |
| 9 | Generate visuals | Sound and picture | ANIMATION_RENDER job, notes with step `direct`, `cast` | Story segments RENDERED, "1 of 3" (each story's render covers its own generate, edit and render) |
| 10 | Edit | Sound and picture | Same job, steps `choreograph.N`, re-staging, `mix` | The presenter links: frame script, frame narration, `EPISODE_FRAME_RENDER` (connective segments RENDERED) |
| 11 | Render | Sound and picture | Same job, steps `render`, `look.N` (fraction from the note) | `ASSEMBLING`: the cut is READY |
| 12 | Independent QA | Release | The ANIMATION judgement on the newest render | `QA`: the `EPISODE_QA` report, then the EPISODE_FINAL judgement |
| 13 | Publishing package | Release | A `video_packages` row for that render | A package for the cut |
| G2 | Gate 2 (owner) | Release | A publication that has not failed, or a FINAL_VIDEO approval | `AWAITING_APPROVAL`: the Gate 2 approval on the cut |
| 14 | Publish | Release | `publications.status`: SCHEDULED, UPLOADING, WAITING, PUBLISHED | The same, keyed on the cut |

Notes:
- I did not enumerate every re-staging step name in the render job; the mapping reads `data.step` by prefix and treats an unknown step as Edit.
- A preview storyboard and its renders (the Tulip Mania case) do not complete steps 8 to 12: those steps are for the whole film. The detail view lists them as "previews".
- Each step has a status: `TODO`, `ACTIVE`, `WAITING` (someone must act), `BLOCKED` (failed or held), `DONE`, and an optional count `{done, total, unit}`.
- A member project shows the same list cut to its own life: a story from Research to Independent QA; a frame as Script, QA, Narrate, Edit.
- A test asserts that every `ProjectStatus` and every `EpisodeStatus` maps to exactly one step, so a new status cannot be added without placing it.

### 3.3 The percentage

Work is split into **units**, finer than steps. Each unit `u` has an expected machine time `e(u)` in seconds and a done fraction `d(u)` between 0 and 1.

```
percent = floor(100 × Σ e(u)·d(u) / Σ e(u)), and 100 only when the production is finished
```

Units of a film, in order: research job; research gate; mining job; selection gate; architecture job; story gate; script job; script gate; narration job; narration gate; storyboard job; storyboard gate; render job; render gate; package; upload. The owner's gates are units of weight zero.

Rules for `d(u)`:
- 1 when the unit's result stands: its gate passed, or a later status was reached, or its artifact exists and was accepted.
- A running job: the fraction from its newest progress note when it carries one (renders do), otherwise `min(0.9, elapsed / e(u))`. Time alone never completes a unit.
- Queued, in retry backoff, or failed: 0. Saved progress may make the retry faster, but that is not known, so it is not counted.
- A Judge unit: 0 until the verdict was acted on.
- After a send-back or a rewind the unit is no longer done, so the percentage steps back. That is the truth; the card says why ("sent back 1 of 2"). A bar that never goes back would be the dishonest choice.

`e(u)` comes from the durations table (section 3.5): the median run time of succeeded, non-mock jobs of that type for that project kind and channel, with a seed until three samples exist. Seeds, from the production measurements above and the design's estimates (`ANTHOLOGY_EPISODES.md:1325-1335`):

| Unit | Film seed (s) | Share of a film | Source |
|---|---|---|---|
| Research and its gate | 1,060 | 11.8% | measured, 1 run; gate seeded at 60 s |
| Mining, architecture, script draft, and their two Judge gates | 2,720 | 30.2% | measured, 8 runs; gates seeded at 60 s |
| Script gate | 60 | 0.7% | seed, not measured |
| Narration and its gate | 360 | 4.0% | seed; the one measured run is of unknown scope |
| Storyboard and its gate | 1,160 | 12.9% | twice the measured 110 s preview; not measured for a whole film |
| Render (generate, edit, render) | 3,300 | 36.6% | the design's 55 min per 12 min of video; measured 15.6 min median for 113 s |
| Render gate, package | 180 | 2.0% | seed, not measured |
| Upload | 180 | 2.0% | seed, not measured |
| **Total** | **9,020 (2.5 h)** | | |

What changes: a film that is rendered, judged and packaged and waits at Gate 2 reads 98% instead of 56%. Tulip Mania still reads about 42% (research and script are done, the whole-script narration does not exist), but the card says so: "Narrate: waiting for you. No whole-script narration. A 113 s preview was rendered 11 times; the Judge says it is not ready. $47.22 spent, cap $15, not enforced at L0."

**Episode.** Units are the union of:
- one lane per slot (`stories_target` slots): the story units from research to the render gate. An empty slot counts its full weight with nothing done. A rejected, dropped or unused candidate counts nowhere: its work is sunk, and its replacement starts the lane again. A standby story counts only once promoted;
- the frame lane: frame script and gate, frame narration and gate, frame render;
- the episode's own units: pitch, running-order gate, assembly, QA job, package, FINAL gate, upload.

Seeds for these come from the design table (pitch 3 min, ordering 5 min, frame render 17 min, assembly to FINAL 25 min). The per-step bar uses the same sum restricted to that step's units.

### 3.4 Current activity and who it is waiting on

**Activity** is one sentence with a start time:
- a running job: its newest `JOB_PROGRESS` message ("Rendering: 60% (2166/3384 frames)"), else "Research is running";
- a queued job: "Queued behind 2 jobs" or "Retry 2 of 3 in 40 s: <last error, first line>";
- no job: the newest autopilot or Director action since the status changed ("Judge sent the script back (1 of 2) for a rewrite of section 3").

**Waiting on** is exactly one of:

| `who` | When (first match wins) | Reason shown | Button |
|---|---|---|---|
| `NOBODY` | Published, denied, rejected, cancelled, archived | "Published 3 Dec" | Open |
| `FAILURE` | Project FAILED; newest whole-film render failed; publication FAILED; episode pitch failed three times | The job's error, first line | Retry (the job's page) |
| `BUDGET` | Newest escalation since the status changed is a cap refusal; episode held for COST_OVERRUN | "The storyboard (about $3.00) would take this video to $16.20, over $15.00" | Raise the cap or cancel |
| `OWNER` | Gate 1, Gate 2; any gate at L0; a milestone that needs a start at L0 (`STATUS_DEFINITIONS[status].next`); any other escalation; an episode hold; the pronunciation card; the kill switch off at a gate | The gate or the escalation's sentence | The page and anchor where it is decided |
| `WORKER` | A job of this production is RUNNING with a fresh heartbeat | The activity sentence | Watch |
| `QUEUE` | A job is QUEUED: behind others, or in backoff | Position or retry time | Watch |
| `JUDGE` | At a Judge gate with no acted verdict, and the autopilot is on | "The Judge is reviewing the script" | Open the Judge panel |
| `AUTOPILOT` | The next step is the autopilot's or the Director's to start (a milestone at L1; an episode between jobs) | "Starting the narration" | none |
| `EPISODE` | A story held for its episode: at SCRIPT_APPROVED until the order passes, at VOICE_COMPLETE until the runtime check, at STORYBOARD_APPROVED while a sibling renders (`ANTHOLOGY_EPISODES.md:170-180`) | "Waiting for the other stories" | Open the episode |
| `SCHEDULE` | Publication SCHEDULED or WAITING with a time | "Publishes Tue 18:00" | Open |
| `STALLED` | None of the above for more than two minutes | "Nothing is running and nothing is waiting for you" | Nudge (`POST /api/projects/:id/autopilot/run`, `apps/api/src/routes/judge.ts:79`) |

`health` is derived: `STUCK` for FAILURE, STALLED, a silent worker or an expired lease; `ATTENTION` for OWNER, BUDGET, a job slower than usual, a retry in progress; else `OK`.

The gate tables (`GATE_OF_STATUS`, `HUMAN_GATES`, `effectiveLevel`) move to core so the autopilot and this function read one definition. `Autopilot.state()` then becomes a thin wrapper over the function, which is the "honest `state()`" item of plan Stage 5 #2.

### 3.5 Time in stage and time left

- **Since.** `waitingOn.since` is the time of the fact that made it so: `status_changed_at` for a gate status, the escalation's or the Judge's event time, `held_at`, the job's `started_at` or `created_at`, the render's `finished_at` for Gate 2. The board shows this one ("waiting for you for 3 h", "running for 12 min"). The detail view also shows each finished step's start, end and duration from `STATUS_CHANGED` events and artifact timestamps.
- **Slower than usual.** A running job is flagged when its elapsed time passes the 90th percentile for its type (seed: twice the median).
- **Durations table.** One grouped query, cached in the process for ten minutes:

```sql
SELECT j.type, p.kind, p.channel_id, count(*) AS n,
       percentile_cont(ARRAY[0.25, 0.5, 0.75, 0.9]) WITHIN GROUP
         (ORDER BY extract(epoch FROM j.completed_at - j.started_at)) AS run_s
  FROM jobs j JOIN projects p ON p.id = j.project_id
 WHERE j.status = 'SUCCEEDED' AND NOT j.is_mock
   AND j.completed_at > now() - interval '120 days'
   AND j.completed_at - j.started_at > interval '5 seconds'   -- a run that only replayed saved progress
 GROUP BY GROUPING SETS ((j.type, p.kind, p.channel_id), (j.type, p.kind), (j.type));
```

  Lookup falls back from (type, kind, channel) to (type, kind) to (type) to the seed, taking the first with three or more samples. Channels with different animation styles get their own render times as soon as they have three renders. Judge gates use `provider_calls.duration_ms` through `judgements.provider_call_id` the same way. A later refinement scales the render by the narration's length (seconds of work per second of video) instead of by project kind.
- **Estimate of work left.** `Σ e(u)·(1 − d(u))` over the remaining machine units, as three numbers from the 25th, 50th and 75th percentiles:
  - a film: the sum, plus the expected remainder of the jobs ahead of it in the queue when every worker slot is busy;
  - an episode: per phase, `max(longest lane, Σ lanes / WORKER_CONCURRENCY)`; story renders one after another (`ANTHOLOGY_EPISODES.md:1323`); then the frame render, assembly, QA, package, FINAL and upload in sequence.
  It never includes the owner's time. The card words it so: "about 2 h of work left after your decision". `basis` is `MEASURED`, `SEEDED` or `MIXED`; with seeds the card says "roughly". A scheduled publication shows its date instead.

### 3.6 Cost so far against the cap

| | Film | Episode |
|---|---|---|
| Spent | `spentUsd` (`budget.ts:174`), one grouped query for the whole board | Sum over member projects |
| Cap | `projectCaps` (`budget.ts:106`): the pinned guide's `videoCapUsd` within the platform ceiling; cached per guide version, which never changes | `episode_cap_usd`; per child, `story_cap_usd` plus grants |
| Committed | none | `episodeBudget()` (`vidgen-a5a/modules/judge/src/episodes/budget.ts:131`): committed and headroom |
| Expected total | Spent plus the estimates of the remaining paid steps (`STEP_ESTIMATES_USD`, later the measured median cost per job type) | `settings.estimates` snapshot (`contracts/episode.ts:420`) |
| Flags | `includesEstimates`, `unpricedCalls`, `over`, `enforced` (true only when the channel is above L0 and the autopilot is on), `mock` | the same |

A cap that cannot be read shows no cap and the reason, as today (`contracts/judge.ts:225`).

### 3.7 Failure and stuck cases

| Case | Durable facts | Card shows | Clears when |
|---|---|---|---|
| Job failed, retrying | Job QUEUED, `attempts ≥ 1`, `run_after` in the future, `error` set; `JOB_RETRY_SCHEDULED` event | QUEUE, attention: "Retry 2 of 3 in 40 s" with the error's first line | The retry runs |
| Job failed for good (phase job) | Project FAILED, `failed_from_status`; newest FAILED job of the current `phase_seq` | FAILURE, stuck, step BLOCKED: "<job> failed after 3 attempts: <error>". Retry button | Retry or rewind |
| Side job failed (render, episode jobs) | Job or `animation_renders` FAILED; the project status is unchanged | FAILURE on the Render step; an episode: the segment or cut FAILED with its error | A new render; the Director ensures the job again |
| Worker went silent | Job RUNNING, `locked_at` older than 90 s (three missed heartbeats) | WORKER, attention: "The worker has not checked in for 4 min; the job is retried automatically after 15 min" (`runner.ts:69`, `:121`) | Recovery within 60 s of the timeout |
| No worker at all | A due QUEUED job older than 60 s and no RUNNING job anywhere | STALLED, stuck: "No worker is taking jobs" | A worker starts |
| Slow job | RUNNING, elapsed over the 90th percentile | WORKER, attention: "Taking longer than usual (22 min, usually 11)" | It finishes |
| Escalation | Newest `AUTOPILOT_ACTION` since `status_changed_at` is ESCALATED | OWNER (or BUDGET, FAILURE by its code): the escalation's sentence | The owner decides or nudges |
| Send-back limit reached | ESCALATED after `SEND_BACK_LIMITS` send-backs (`autopilot.ts:368-373`) | OWNER: "Sent back twice; yours now", with the Judge's last summary | The owner decides |
| Judge unavailable | Escalation key `unavailable:` | OWNER, attention: "The Judge could not answer; ask again or decide yourself" | A new judgement |
| Budget refused | Escalation keys `budget:`, `render-cap:`; episode hold COST_OVERRUN | BUDGET with the numbers | The cap is raised, or the production cancelled |
| Channel configuration unreadable | Key `config:`; cap error | OWNER, stuck: "Nothing paid starts until the channel guide is fixed" | The guide is fixed |
| Held episode | `hold_reason`, `held_at` set | OWNER or BUDGET since `held_at`, every remaining step frozen, children show EPISODE | `POST /api/episodes/:id/resume` or the decision asked for |
| Story held for its episode | Story at a hold status while the episode is in the earlier phase | EPISODE, health OK | The episode moves on |
| Stale Director lease | `lease_until` in the past, the episode not held and not terminal, no member job active, and no Director action for more than two sweeps (120 s) | STALLED, stuck: "The Director has not looked at this episode for 6 min" | The next sweep; if none comes, the worker is down |
| Stale autopilot lease (after A6) | `autopilot_lease_until` in the past with an owner still set, nothing active | STALLED with a Nudge button | Nudge or sweep |
| Autopilot idle (today, KI-29) | L1, no job, no gate, no escalation, nothing since the status changed for two minutes | STALLED with a Nudge button, instead of today's "working" | Nudge |
| Kill switch off | `AUTOPILOT_ENABLED=false`, channel above L0 | OWNER at every gate and start: "The autopilot is off; the Judge only advises" | The owner acts, or the switch is turned on |
| Publication stuck | UPLOADING with `updated_at` older than 15 min; WAITING with `not_before`; FAILED with `error` | STALLED, SCHEDULE or FAILURE respectively | Stage 5 #5 recovers uploads |
| Mock work | Any job of the current pass with `is_mock` | A MOCK label on the card and on each such step; a mock publish never completes Publish (`pipeline.ts:162`) | Real providers |
| Cancelled job | CANCELLED by a rewind or a rejection | Not an error; the step is TODO again | The job is started again |

### 3.8 The contract

```ts
// packages/core/src/production-progress.ts
export const PRODUCTION_STEPS = ['DISCOVER','GATE_1','RESEARCH','EVALUATE','COMMISSION','SCRIPT','SCRIPT_QA','NARRATE',
  'PLAN_VISUALS','GENERATE_VISUALS','EDIT','RENDER','INDEPENDENT_QA','PACKAGE','GATE_2','PUBLISH'] as const;
export type ProductionStep = (typeof PRODUCTION_STEPS)[number];
export type ProductionPhase = 'IDEA' | 'RESEARCH' | 'WRITING' | 'SOUND_AND_PICTURE' | 'RELEASE';
export type StepStatus = 'TODO' | 'ACTIVE' | 'WAITING' | 'BLOCKED' | 'DONE';
export type WaitingOn = 'WORKER' | 'QUEUE' | 'JUDGE' | 'AUTOPILOT' | 'OWNER' | 'BUDGET' | 'FAILURE'
  | 'EPISODE' | 'SCHEDULE' | 'NOBODY' | 'STALLED';

export interface StepProgress {
  step: ProductionStep; phase: ProductionPhase; status: StepStatus;
  percent: number;                                  // of this step's own machine work
  count?: { done: number; total: number; unit: 'stories' | 'segments' | 'takes' };
  startedAt?: string | null; finishedAt?: string | null;   // detail view only
  decidedBy?: 'judge' | 'owner' | 'code' | null; mock?: boolean;
}

export interface ProductionProgress {
  kind: 'FILM' | 'EPISODE' | 'EPISODE_STORY' | 'EPISODE_FRAME';
  id: string; href: string; title: string;
  channel: { id: string; slug: string; name: string; autonomyLevel: AutonomyLevel } | null;
  percent: number; finished: boolean;
  step: ProductionStep; phase: ProductionPhase;     // the current one
  steps: StepProgress[];
  activity: { text: string; since: string; jobType: JobType | null; fraction: number | null;
              attempt: number | null; maxAttempts: number | null } | null;
  waitingOn: { who: WaitingOn; code: string; reason: string; since: string;
               action: { label: string; href: string } | null };
  health: 'OK' | 'ATTENTION' | 'STUCK';
  timing: { startedAt: string; statusSince: string; slow: boolean;
            left: { lowSec: number; midSec: number; highSec: number; basis: 'MEASURED' | 'SEEDED' | 'MIXED' } | null;
            publishesAt: string | null; finishedAt: string | null };
  cost: { spentUsd: number; capUsd: number | null; capSource: 'channel' | 'platform' | 'episode' | null;
          capError: string | null; committedUsd: number | null; expectedTotalUsd: number | null;
          over: boolean; enforced: boolean; includesEstimates: boolean; unpricedCalls: number };
  rework: { gate: JudgeGate | 'REPLACEMENTS' | 'REPITCHES'; used: number; limit: number }[];
  flags: { mock: boolean; autopilotOff: boolean; archived: boolean };
  children?: ProductionProgress[];                  // an episode's stories and frame; detail view only
}

export function deriveProgress(snapshot: ProductionSnapshot, ctx: ProgressContext): ProductionProgress;
```

`ProductionSnapshot` is plain rows with dates, no database handle: the project or episode row, its channel, the active jobs and the newest job per type of the current pass, the newest progress note per running job, the newest autopilot action and escalation since the status changed, the judgement at the current gate, send-back counts, the whole-film narration and storyboard facts, the newest render with its judgement, the package, the publication, the Gate 2 approval, spend, caps, queue position, and for an episode the candidates, the current order's segments, the newest cut and each member's own snapshot. `ProgressContext` carries `now`, the durations table, `workerConcurrency`, `autopilotEnabled`, the lock timeout, the sweep interval and the real stages.

### 3.9 The API

| Route | Returns | Notes |
|---|---|---|
| `GET /api/productions?channel=<slug>&view=active\|needs-me\|finished\|all&limit=50` | `{ serverNow, counts: { needsYou, working, stuck, finished }, items: ProductionProgress[] }` without `children` and without step timestamps | Films and episodes only. Story and frame projects appear inside their episode, never as rows. Archived projects, and paused, archived or internal bench channels, are left out unless asked for. Order: stuck, then needs you (oldest first), then working (least work left first), then finished (newest first) |
| `GET /api/projects/:id/progress` | One `ProductionProgress` with step timestamps; a member project also carries `episode: { id, theme, href }` | Films work today; members after A6 |
| `GET /api/episodes/:id/progress` | One `ProductionProgress` with `children` (one per slot lane, then the frame) and the bounds used in `rework` | Lives in A7's `routes/episodes.ts`; returns 404 while `EPISODES_ENABLED` is off |
| `GET /api/progress/durations` | The durations table: type, kind, channel, samples, percentiles, seed or measured | So the owner and the tests can see where an estimate comes from |

Changes to existing shapes, all additive or value-only:
- `ProjectSummaryView.progress` and `ProjectDetailView.progress` take the new percentage, so every page agrees with the board. The two integration assertions on it still hold: a new project is 0 and a researched one is above 0 (`apps/api/src/app.int.test.ts:93`, `:127`). `deriveStages`, `computeProgress` and their tests stay as they are.
- `ProjectDetailView.autopilot` keeps its shape, filled from `waitingOn`.
- `JobView` gains `runAfter` and `lockedAt`; `ProjectEventView` gains `data` for `JOB_PROGRESS` and `AUTOPILOT_ACTION` only.
- The inbox badge reads `counts.needsYou`, so the badge and the board cannot disagree.

Why a new route and not more fields on `GET /api/projects`: an episode is not a project, and the board's rows are productions. The sibling audit (`api-ui-gaps.md` P2, P11) proposes a chain strip and a "needs you" list; this model is the data behind both, and its core file is the same file they name.

### 3.10 Where it is computed

- `packages/core/src/production-progress.ts`: the step and unit tables as data (like `STATUS_DEFINITIONS`), the types, and `deriveProgress`. Pure: no clock, no database, no environment. `packages/core/src/pipeline.ts` gains `GATE_OF_STATUS`, `HUMAN_GATES` and `effectiveLevel`, re-exported from the judge module.
- `modules/judge/src/progress/loader.ts`: `loadProductionSnapshots(db, filter)` builds snapshots for many productions at once; `durations.ts` holds the cached table and the seeds. It sits in the judge module because it needs the caps, the episode budget and the gate artifacts.
- `apps/api/src/routes/productions.ts`: the three film-side routes; the episode route is added to A7's file.
- Tests:
  - `production-progress.test.ts`: a table of fixtures, one per row of sections 3.4 and 3.7, each asserting `step`, `waitingOn.who`, `health` and `percent`; the percentage along the happy path of a film and of a three-story pilot rises and ends at 100 only when published; a send-back steps it back; every status maps to one step; a golden file of the whole object for six named scenarios.
  - `loader.int.test.ts`: the number of queries does not grow with the number of productions; the board and the detail route return the same object for the same production.
  - The episode fixtures can reuse the end-to-end scenario of work package J (`ANTHOLOGY_EPISODES.md:1972`).

### 3.11 How it stays cheap for a board

- **A fixed number of set-based queries**, whatever the number of productions (about ten): projects and episodes with their channels; active jobs for all of them (the `(status, run_after)` index); the newest failed job per failed project; the newest autopilot action per project since its status changed (`DISTINCT ON`, the `(project_id, created_at)` index); the newest progress note per running job; spend grouped by project; the newest whole-film render per project with its judgement, package and publication; candidates, current segments and newest cut for the episodes; caps per distinct guide version (cached, a version never changes); the durations table (cached ten minutes).
- **No per-row queries.** This is the opposite of today's inbox loop.
- **Small rows.** A card is under 1 KB: no jobs array, no events, no results. Twenty productions are under 20 KB, less than half of one project detail today.
- **Shared result.** The board is computed at most once every two seconds per filter and shared between requests (single flight), and sent with an `ETag` so an unchanged board is a 304.
- **Spend** is re-summed only for productions with an active job or a judgement since the last sum; the rest reuse the cached sum.
- **If it ever matters:** a partial index on `project_events (project_id, created_at DESC) WHERE type = 'AUTOPILOT_ACTION'` (additive). Measure first; I did not.

### 3.12 How the page refreshes

- **Polling, adaptive.** The board refetches every 5 s while any card is WORKER, QUEUE, JUDGE or AUTOPILOT, every 30 s otherwise, on window focus, and not at all while the tab is hidden. After the owner acts, the mutation invalidates the board at once.
- **The clock ticks in the browser.** "Waiting 3 h 12 min", "running 12 min" and the bar of a running job are computed from `since`, the job's start and its expected time, corrected by `serverNow`. The bar moves every second without a request, and each poll snaps it to the truth.
- **The detail pages** poll `…/progress` (about 2 KB) every 2 s during a job in place of the 44.6 KB project detail every 1.5 s; the full detail is refetched only when the progress object's step, activity job or waiting-on changes.
- **No event stream now.** One owner on a phone does not need one; polling a 304 is cheaper than holding a connection open and survives the phone sleeping. A server-sent stream can replace the poll later without changing the shapes.

## 4. Proposals

| # | Proposal | Files it would touch | Size | Depends on |
|---|---|---|---|---|
| PM1 | **The pure model for films.** Steps, units, seeds, `deriveProgress`, waiting-on, health, the fixtures and the golden file. Move the gate tables to core. | new `packages/core/src/production-progress.ts`, `production-progress.test.ts`; `packages/core/src/pipeline.ts`, `index.ts`; `modules/judge/src/autopilot.ts` (imports only) | M | Nothing in flight. `autopilot.ts` is A6's file: do the import change with A6 or right before it |
| PM2 | **Loader, routes and the film board data.** `loadProductionSnapshots`, `GET /api/productions`, `GET /api/projects/:id/progress`; `progress` on the existing project views from the same function; `Autopilot.state()` becomes a wrapper; `JobView.runAfter`, `lockedAt`; event `data` for two event types | new `modules/judge/src/progress/loader.ts`, `loader.int.test.ts`; new `apps/api/src/routes/productions.ts`; `apps/api/src/app.ts`, `views.ts`; `packages/core/src/views.ts`; `modules/judge/src/autopilot.ts` (`state()` only), `index.ts`; `apps/web/src/api.ts` | M | PM1. `apps/**` is A7's area: land before A7 starts or agree the split |
| PM3 | **Measured durations.** The grouped query, the cache, the fallback chain, the seeds, `GET /api/progress/durations`; the estimate of work left and the slow-job flag | new `modules/judge/src/progress/durations.ts` and test; `routes/productions.ts` | S | PM2. Closes `production-time-metrics` for jobs (`IMPLEMENTATION_PLAN.md:216`) |
| PM4 | **Episode progress.** The episode step mapping, lanes, counts, holds, the bounds used, the committed budget; `GET /api/episodes/:id/progress`; episodes on the board with members nested and hidden from the flat list | `production-progress.ts` (episode part and fixtures); `progress/loader.ts`; `apps/api/src/routes/episodes.ts` | M | The pure part needs only the merged contracts and can start now. The loader needs A5a (budget), A5b (Director statuses and holds), A6 (story holds) and A7 (the route file) |
| PM5 | **Two facts from the Director and the autopilot.** (a) The Director writes an `EPISODE_STATUS_CHANGED` event `{from, to, reason}` on the frame project at every transition, so an episode has a "since" and a step history; optionally an additive `episodes.status_changed_at` column. (b) Every ESCALATED action carries a `code` (`BUDGET`, `FAILED_JOB`, `JUDGE_ESCALATED`, `SEND_BACK_LIMIT`, `JUDGE_UNAVAILABLE`, `BLOCKED`, `CONFIG`, `STUCK`) beside its key | (a) `modules/judge/src/episodes/director.ts`, `service.ts`; (b) `modules/judge/src/autopilot.ts` (`escalate`, `record`), `packages/core/src/contracts/judge.ts` | S | (a) must be put to A5b before it is written; (b) belongs in A6. Until (b) lands the model classifies by key prefix |
| PM6 | **The board and the strip in the dashboard.** Cards in place of the table, grouped by channel, with the phase bar, the step name, the waiting-on line and button, time, cost; the 16-entry strip on the project page; the ticking clock; adaptive polling; the inbox badge from `counts.needsYou` | `apps/web/src/pages/ProjectsPage.tsx`, `ProjectPage.tsx`; `components/StagePipeline.tsx`, `NextStep.tsx`, `Layout.tsx`; new `apps/web/src/progress.ts` (clock and wording) and test | M | PM2. The same work as the sibling audit's P2; one package, not two. `next-step.ts` and its tests stay for the fine voice and storyboard walk at L0 |
| PM7 | **Stalled productions heal themselves.** A sweep that nudges every L1 film with no active job and no reason to wait, where the job runner runs; the retry route nudges | `apps/api/src/server.ts`, `worker.ts`, `routes/jobs.ts`; `modules/judge/src/autopilot.ts` | S | A6's project lease first, or two processes can act at once. This is plan Stage 5 #2; the model makes the stall visible in the meantime |

Suggested order: PM1 now; PM2 and PM3 next (they need nothing in flight); PM5(a) raised with A5b today; PM6 once PM2 is in; PM4's loader after A5b, A6 and A7; PM7 with A6.

What I am not proposing: changing the status machine so that RENDERING, QA, APPROVED and PUBLISHED become reachable (plan Stage 5 #1). The model reads the artifacts and gives the owner the truth now; when Stage 5 #1 lands, only the unit table's "read from" column changes.

## 5. Not verified, and open questions

Not verified:
- No tests, typecheck or build were run (the task forbids it). Every claim about behaviour comes from reading code and from GET responses.
- The behaviour of A5b, A6 and A7 is taken from the design document; none of them exists as code yet.
- Judge call durations, packaging time and upload time: no GET route exposes them, so their seeds are guesses and are marked as seeds.
- Whether the one measured VOICE run narrated the whole script.
- Whether every manual start route skips the per-video cap. I read the autopilot and packaging checks only, and saw $47.22 spent under a $15 cap in production.
- The number of queries and the response sizes of the proposed board are estimates.
- The old channel reads ACTIVE at L0 in production, not paused.

Open questions:
1. Should the percentage step back after a send-back (proposed, honest) or hold its high-water mark with a "redoing" label?
2. Should a held story inside an episode show the episode's reason, or only "waiting for the other stories"?
3. At L0, should the board call the cap "not enforced", or should manual starts be held to the cap as well? The second is a behaviour change for the owner to decide.
4. Is the sixteen-entry strip (thirteen steps, two gates, publish) right for the project page, with the five-phase bar on the phone card?
