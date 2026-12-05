# Anthology episodes on the dashboard (episodes-dashboard)

Date: 2026-12-04. Read-only audit. Integration branch `ccr-d2d27e6c-lnf0fe` at `831afa0` (`/home/user/vidgen`), which is also the commit production runs (`GET /api/health`).

How this was done: I read the design (`docs/design/ANTHOLOGY_EPISODES.md` §1, §3.1, §3.4–3.7, §5, §6.4–6.7, §9–§13), the merged contracts, the dashboard and API code on the integration branch, and the unmerged worktrees A4, A5a, B5 and B6. I read production with GET only. I ran no tests, typecheck or build.

Paths without a prefix are under `/home/user/vidgen`. A path that starts with `a4:`, `a5a:`, `b5:` or `b6:` is in `/home/user/vidgen-a4`, `-a5a`, `-b5` or `-b6` (unmerged; line numbers may move).

Two sibling audits overlap this one and I have aligned with them instead of repeating them: `progress-model.md` (the shared percentage, steps and waiting-on model; its PM4 is the episode part) and `channel-identity.md` (the channel hub, brand assets and the readiness line). Where a proposal here is the same work, I say so.

## Status

**2026-12-05, V4 ("watch the episode being made"), branch `dash/v4`.** §4's page is built as a progress view: the now sentence, the needs-you stack (hold, names, a story's escalation, the gates), the step rail, a lane per story (seven steps, its picture, length, spend, its animation playing with captions from its narration's words), the presenter's parts, the running order (a bar and a chip per part), the running time against the window, the cost against the cap with each member, and the cuts with chapters. The card on Making and Home nests the stories ("2 of 3 stories drawn") with a needs-you badge. §4.3's refreshing is in place. The read model is `EpisodePageView.progress` and `EpisodeSummaryView.progress` (`packages/core/src/episode-progress.ts`, `apps/api/src/episode-views.ts`). Left out until their facts exist: the time left and percentage, the bounds used, the timeline, the other candidates, the commission score and band, and the footer (KI-375, KI-378). At Gate 2 the page is Watch and approve (V5). What the page reads that is not recorded well enough yet, and what V4 found elsewhere: KI-373, KI-374, KI-376, KI-379. KI-377 (an episode story offered on Home as a film to publish) is fixed.

---

## 0. The short version

1. **Nothing about an episode can be seen or done from the dashboard today.** There is no `/api/episodes` route (production answers 404), no page, no navigation entry and no inbox card. The service that pitches and decides Gate 1 exists only on the unmerged A4 branch and nothing in `apps/` calls it. A7 is the package that fixes this, and it has not started.
2. **A7's plan is too thin for what the owner asked for.** It lists eight routes, four inbox cards and "the episode page" in one line (design §12.1, row A7). It has no owner's brief, no readiness check, no cancel, no pause, no typed holds with choices, no story bank, no preview player that works for a long master, no per-story progress and no episode list. Section 5 lists fourteen concrete additions.
3. **Gate 2 cannot be watched on a phone as the code stands.** The media route reads the whole file into memory for every byte-range request (`apps/api/src/routes/animation.ts:391-401`). A pilot master is several hundred megabytes and a full episode 1–2 GB (design §10.6). The caption files would answer 404, because their asset kind is not served (`animation.ts:55`).
4. **The contracts carry the facts of an episode but not its progress.** `EpisodeView` (`packages/core/src/contracts/episode.ts:596-628`) has candidates, segments and cuts. It has no per-story pipeline state, no "waiting on", no runtime checks, no budget, no events, no package, no QA report and no publication. A hold is one free-text sentence (`:617`), so the page cannot offer the owner the choices the design promises.
5. **About two thirds of the dashboard work needs no Director.** The read model, the pitch form with a brief, the Gate 1 card, the episode page, the story bank, the ranged media route, the inbox rework and the list hygiene can all be built and tested on rows alone. One tiny slice of the Director (start the pitch job for an episode in `PITCHING`) would let the owner pitch and decide the pilot's theme on the phone while the rest is built.
6. **Three traps would cost the owner money or time on the pilot** and none is visible anywhere: Say What? is at L0 in production, where story projects do not advance on their own; neither channel is connected to a publishing account, so Gate 2's approval would be refused after the whole episode is paid for; and turning the channel to L1 makes the scheduler pitch a five-story episode by itself, which then blocks the hand-pitched pilot (one open pitch per channel).

---

## 1. What exists

### 1.1 Merged: the data and the contracts

| What | Evidence | Use to the dashboard |
|---|---|---|
| Six tables: `episodes`, `episode_candidates`, `commissioning_decisions`, `episode_segments`, `episode_cuts`, `catalogue_stories` | `packages/database/prisma/schema.prisma:3136-3421` | Everything the page reads. Production has them (same commit) |
| Episode row: status, theme, logline, why it works, stories target, settings snapshot, both caps, order version, replacements and repitches used, hold reason and time, Gate 1 decision, lease | `schema.prisma:3144-3177` | The header, the caps, the bounds used, the hold |
| Candidate row: key, story key, status, pitch text, subject, era, region, tone, new evidence, risks, pitch scores, probe, rank, project, commission score, band | `schema.prisma:3196-3237` | The Gate 1 card and the story lanes |
| Segment row: order version, position, role, key, story project, render, asset, input hash, planned seconds, duration, status, error | `schema.prisma:3303-3329` | The running-order bar and segment previews |
| Cut row: version, status, manifest, master and caption assets, chapters, duration, loudness, QA report, FINAL judgement, who rejected it, why, and the target | `schema.prisma:3344-3374` | The cut list and the Gate 2 card |
| Statuses: 15 episode statuses, 8 candidate statuses, 4 segment statuses, 5 cut statuses | `packages/core/src/enums.ts:1005-1078` | The stage rail and the lane states |
| Inputs: pitch (`stories`, `capUsd` only), Gate 1 decision, Gate 2 approve and reject | `contracts/episode.ts:148-209` | The forms |
| Loop bounds as constants (replacements 3, repitches 1, runtime adjustments 2, order send-backs 2, final send-backs 1) | `contracts/episode.ts:35-54` | "How near an escalation is" |
| Runtime contracts: `RunningOrder`, `RuntimeCheck` (stage, window, total, each story's seconds, action, target) | `contracts/episode.ts:450-499` | The runtime meter |
| Views: `CommissioningDecisionView`, `CandidateView`, `EpisodeSegmentView`, `EpisodeCutView`, `EpisodeView`, `EpisodeCostReport` | `contracts/episode.ts:504-666` | The start of the read model (gaps in §2) |
| Pilot arithmetic: `scaledRuntimeWindow`, `scaledEpisodeCapUsd`, `PILOT_MIN_STORIES = 3` | `contracts/episode.ts:77, 123-143` | The pitch form can preview the window and cap as the owner changes the story count |
| The flag: `EPISODES_ENABLED` (default false) and the rule that the QA model is set and differs from the creators' | `apps/api/src/env.ts:190-237` | The dashboard must hide episodes while it is off (design §12.3) |

### 1.2 Unmerged: what the in-flight branches give the dashboard

| Branch | What it has | Evidence | What it reports that a page can show |
|---|---|---|---|
| A4 (pitch, guard, Gate 1) | `EpisodeService` with three methods: `pitch`, `ensurePitched`, `decide` | `a4:modules/judge/src/episodes/service.ts:191, 286, 312` | A pitched episode's numbers (`PitchedEpisode`, `:68-82`); Gate 1's record (`ThemeDecision`, `:91-103`) |
| | Refusal reasons: archived, no guide, not an anthology, no episode budget | `a4:service.ts:66, 166-177` | Why a channel cannot be pitched. Today only thrown as a 409 or written to the log by the scheduler |
| | Events on the frame project: `EPISODE_CREATED`, `EPISODE_PITCHED`, `EPISODE_THEME_DECIDED` | `a4:service.ts:29-36, 245-264, 367` | The first three timeline entries, with the caps and where the story cap came from |
| | A weak pitch sets a hold that starts `pitch:`; approving clears it | `a4:service.ts:41, 357-361`; `a4:pitch.ts:69-71` | The "weak pitch" flag on the Gate 1 card |
| | The pitch job's result: each candidate's status and probe, the guard's drops (rule, matched story, prior decision, reason), stories admitted over a prior rejection, the variety check, the hold | `a4:modules/judge/src/episodes/pitch.ts:97-135, 667-669` | "The guard's notes" for Gate 1. They live in `jobs.result`, not in any view |
| | `settings.estimates` is written as `null` | `a4:service.ts:217` | The cost report's "expected" column will be empty (finding 12) |
| A5a (Director foundations) | `proposeRunningOrder`, `validateOrderProposal`, adjacency penalties | `a5a:modules/judge/src/episodes/running-order.ts:65, 121-189` | Why the order is what it is; which pairs were a problem |
| | `estimateAction`, `measuredAction`, `frameCheck`, the standby band | `a5a:modules/judge/src/episodes/runtime.ts:25, 111-165` | The three runtime checks and what each did |
| | `episodeBudget` (members, spent, grants, committed, headroom), `canCommit` (with the numbers of a refusal), frame reserve $6 | `a5a:modules/judge/src/episodes/budget.ts:29, 55-91, 131, 185` | The budget meter and the numbers on a budget hold |
| | `episodeCostReport`, `freezeCostReport` | `a5a:modules/judge/src/episodes/costs.ts:44, 162` | The cost report |
| B5 (episode media) | Three stages: frame render, assembly, QA | `b5:modules/episode-media/src/index.ts` | |
| | Progress notes on the frame project while a job runs ("S2: rendering (41.0 s)", "Cut v2 assembled: 17.4 min, −14.1 LUFS, 212 caption cues, 5 chapters") | `b5:frame-render.ts:322, 335, 590, 746`; `b5:assemble.ts:210, 333` | Live lines for the timeline and the "now" line |
| | QA finding: check, area, severity, target, segment, time, detail, measured, threshold, source | `b5:modules/episode-media/src/qa.ts:66-86` | The Gate 2 card can list each fault at its segment and time, and jump the player to it |
| | QA report document: what was measured (duration, loudness, black, freeze, silence, stream, caption counts) and the vision review's status, calls and frames | `b5:qa.ts:488-499` | The QA summary |
| | Asset kinds: master `RENDER`, captions `SUBTITLE`, connective segments `VIDEO_CLIP` | `b5:assemble.ts:275-277, 327-329`; `b5:frame-render.ts:633, 716` | What the media route must serve |
| B6 (packaging, publishing) | `packageEpisode`: titles, three thumbnail variants with pays-off verdicts, description, chapters, tags | `b6:modules/judge/src/packaging.ts:826-960` | The package on the Gate 2 card (the existing `PackagePanel` reads the same view) |
| | `proposeSchedule` (earliest 17:00 UTC, 48 h ahead, 72 h after the last publication), stored in `video_packages.schedule_proposal` | `b6:packaging.ts:932, 952, 1524-1543` | The proposed date. It is not in `VideoPackageView` (finding 8) |
| | `approveEpisode`: Gate 2's approval, the publication, the cut and episode `APPROVED`, in one transaction, with eight refusals (not connected, long uploads not allowed, no FINAL judgement, not packaged, no title paid off, thumbnail failed, past date, already decided) | `b6:modules/judge/src/publisher.ts:236-299, 302-318` | Each refusal is something the card must show before the tap |
| | The single-film publish route refuses an episode's story or frame | `b6:publisher.ts:180-181` | The server is safe; the inbox still needs its filter |
| A6 | Nothing yet (the worktree is at the integration tip) | `git log` in `/home/user/vidgen-a6` | |
| A4b (the brief) | Nothing to read: the worktree is identical to A4 | `git status`, `git log` in `/home/user/vidgen-a4b` | I could not verify the brief's field shape |

Not started: A5b (the Director), A7, J.

### 1.3 The dashboard today

| Fact | Evidence |
|---|---|
| No episode route is registered. The route modules are health, projects, story, script, voice, storyboard, visual, writing, animation, judge, studio, jobs | `apps/api/src/app.ts:84-95` |
| Production: `GET /api/episodes` → 404 | GET, 2026-12-04 |
| No episode page and no route for one; fourteen pages, none for episodes | `apps/web/src/main.tsx:30-46` |
| The navigation has Inbox, Channels, House style, Voice profiles, Visual profiles | `apps/web/src/components/Layout.tsx:30-44` |
| No client function mentions an episode | `apps/web/src/api.ts` (no match for "episode") |
| The inbox is two lists: ideas waiting, and every project's newest finished render that is not approved or published | `modules/judge/src/ideas.ts:519-561`; `apps/web/src/pages/InboxPage.tsx:27-90` |
| Escalations are not in the inbox. They show only on each project's own page, through the Autopilot's state | `ideas.ts:560` (the view is `{ideas, videos, batches, ideasPaused}`); `packages/core/src/contracts/studio.ts:136-142` |
| The project list returns every project, with no kind, episode or channel on a row | `apps/api/src/views.ts:101-105`; `packages/core/src/views.ts:70-86` |
| A project event reaches the page as id, type, message and time. Its `data` is dropped | `apps/api/src/views.ts:63-68` |
| The media route loads the whole object, then slices the range out of it | `apps/api/src/routes/animation.ts:391-401`; `apps/api/src/media.ts:9-19` |
| The media route serves four kinds: video clip, image, music, render | `apps/api/src/routes/animation.ts:55, 394` |
| Storage can stream a whole file to disk and can sign a short-lived URL, but has no ranged read | `packages/providers/src/storage.ts:42-64` |
| The Autopilot's state speaks of films only: at research review it says "At L1 you approve the idea"; with a finished render it says "Watch the animated video and approve it: Gate 2 is yours" | `modules/judge/src/autopilot.ts:796, 801` |
| At L0 the Autopilot steps nothing | `modules/judge/src/autopilot.ts:240-242` |
| The scheduler looks only at channels above L0 | `modules/judge/src/scheduler.ts:50` |
| Existing pieces worth reusing: `PackagePanel`, `PublishControl`, `IdeaCard`, `StagePipeline`, the pure next-step module with its tests, adaptive polling | `apps/web/src/components/package.tsx:22`, `publish.tsx:9`, `ideas.tsx:43`, `StagePipeline.tsx:6`; `apps/web/src/next-step.ts`; `InboxPage.tsx:15`; `ProjectPage.tsx:36` |

### 1.4 Production today (GET only)

| Fact | Source |
|---|---|
| Two channels, both `ACTIVE` and both at **L0**: `history-economics` (guide v4) and `say-what` (guide v1) | `GET /api/channels` |
| Say What?'s guide: default format `ANTHOLOGY` (5–6 stories of 4–7 min, 25–36 min), story cap $16, **episode cap $110**, default privacy private | `GET /api/channels/say-what/guide` |
| The Autopilot is enabled; the platform's per-video ceiling is **$15**, below the guide's $16 | `GET /api/projects/tulip-mania` (`autopilot.enabled: true`, `budget.capUsd: 15, capSource: platform`) |
| Neither channel is connected to a publishing account, and none is configured (`configured: false`) | `GET /api/channels/<slug>/connection` |
| No publications | `GET /api/publications` |
| The inbox holds five ideas (all under the old channel) and one video (Tulip Mania) | `GET /api/inbox` |
| One project: Tulip Mania, `VOICE_REVIEW`, $47.22 spent | `GET /api/projects` |

I could not read whether `EPISODES_ENABLED` is on in production: no GET route says, and I did not read deployment variables.

---

## 2. What is missing or wrong, ranked by how much it hurts the owner

| # | Finding | Evidence | Why it hurts |
|---|---|---|---|
| 1 | **An episode is invisible and uncontrollable from the dashboard.** No route, page, navigation entry, client function or inbox card. `EpisodeService` is not wired into the container, and the pitch stage is not registered. | §1.3 rows 1–5; `a4:apps/api/src/container.ts` (no episode wiring) | The owner's whole request. Until A7, an episode can be started only by a script |
| 2 | **The finished cut cannot be watched on a phone.** Every range request buffers the whole master in the API's memory. Captions (`SUBTITLE`) are not a served kind, so the SRT and VTT links the design promises on the page (§10.6) would 404. `EpisodeSegmentView` has no URL, so a segment cannot be played either. | `animation.ts:55, 391-401`; `media.ts:9-19`; `b5:assemble.ts:275-277`; `contracts/episode.ts:560-572` | Gate 2 is "watch it, then approve". A phone player sends many range requests; each would load hundreds of megabytes. The design left ranged storage out on purpose (§13.3), but Gate 2 depends on it |
| 3 | **The pitch cannot carry the owner's brief, and there is nowhere to keep one.** The pitch input is a strict object with `stories` and `capUsd`. The pitch job's input is strict too, and the job is started later by the Director, so the brief must be stored on the episode. | `contracts/episode.ts:148-151, 213-217`; `a4:service.ts:24-25`; DECISIONS SW-017, SW-018 | The pilot's three stories are already chosen (SW-017). Without the brief the owner cannot ask for them |
| 4 | **A held episode is a dead end.** The hold is one sentence. There is no list of choices, no input contract for resume, budget or cancel, and no service method that cancels: `CANCELLED` is a status nothing can reach. The design promises choices at each escalation ("approve a repitch, proceed with the stories at hand, or cancel", §3.7; "proceed anyway, replace story X, or cancel", §5.5). | `contracts/episode.ts:617` (hold), `:148-209` (no resume, budget or cancel input); `a4:service.ts` (three methods); design §1.3, §3.7, §5.5 | Every escalation would need a developer |
| 5 | **"Where are we and how far along" cannot be answered from `EpisodeView`.** It has no per-story pipeline state, no reason a story waits, no progress, no runtime checks, no budget, no events. The page would need one fetch per member project and still could not tell a planned wait from a stall. The Autopilot's state would call a story's commission "your Gate 1" and its member render "your Gate 2". | `contracts/episode.ts:596-628`; `autopilot.ts:796, 801`; design §6.4 does not list `state()` among A6's changes | The owner's second sentence. A pilot has four projects and a full episode up to eight; one page must show them all |
| 6 | **Escalations have no home.** Today they are on each project's page only. An episode can raise them on the frame and on every story. A7's plan adds "escalations" as an inbox card without a contract for it. | `studio.ts:136-142`; `ideas.ts:560`; design §12.1 row A7 | The owner would have to open each story to learn why the episode stopped |
| 7 | **Nothing warns the owner before the money is spent.** (a) Say What? is at L0, where stories do not advance. (b) The channel is not connected to a publishing account and long uploads are not confirmed, so `approveEpisode` would refuse at the very end. (c) The platform ceiling ($15) is below the guide's story cap ($16), so stories are held to $15. (d) "Set the episode budget" is only a log line and a 409. (e) At L1 the scheduler pitches a five-story episode by itself, and one open pitch blocks the owner's pilot. | §1.4; `autopilot.ts:240-242`; `b6:publisher.ts:258-259`; `a4:service.ts:173-175, 201, 208-209`; `a4:modules/judge/src/scheduler.ts` (`pitchEpisode` logs a refusal) | A pilot is about $45 and five hours. Finding (b) at Gate 2 is the worst possible moment |
| 8 | **The Gate 2 card has no data source.** The cut view carries only the ids of its QA report and FINAL judgement. No route returns a QA report. The proposed date is stored but not in `VideoPackageView`. There is no "can this be approved, and if not why" before the tap. If FINAL escalates without a judgement, approval is refused (KI-112). | `contracts/episode.ts:575-593`; `b6:packaging.ts:567-594, 952`; `packages/core/src/contracts/studio.ts:145-173`; `b6:docs/KNOWN_ISSUES.md` KI-112 | The owner decides the finished episode blind, or meets a 409 |
| 9 | **Gate 1 cannot show the guard's notes.** A candidate dropped by the probe, or by the guard under the catalogue or open-episode rule, gets no ledger row, so `CandidateView.decisions` is empty for it. The reason, the stories admitted over a prior rejection and the variety result are only in the pitch job's result. | `a4:pitch.ts:94-135, 667-669`; `contracts/episode.ts:528-557` | The owner sees "DROPPED" with no reason, and cannot judge the pitch's honesty |
| 10 | **No story bank, and no way to lift a strike.** SW-018 says only the owner lifts a strike, through "a dashboard control". Nothing lists a channel's stories across episodes (made, in reserve, rejected, retired, unused), and the two leftover ideas of SW-017 have no home under Say What?. | DECISIONS SW-017, SW-018; no route over `commissioning_decisions` or `catalogue_stories` | A strike made by mistake is permanent; good unused stories are forgotten |
| 11 | **The project list and the inbox will fill with episode parts.** The list returns frames ("Episode (pitching)") and every story as if each were a film. The inbox would show each story's member render as a video to approve, with a publish button the server then refuses. | `views.ts:101-105`; `a4:service.ts:224`; `ideas.ts:526-533`; `b6:publisher.ts:180-181` | Noise, and a button that always fails. The inbox filter is in A7's plan; the list is not |
| 12 | **The cost report will have no "expected" figures on the pilot.** The settings snapshot writes `estimates: null`. The pilot is the run that is meant to set the full episode's caps (§5.7). The report is in US dollars; the owner reads Australian dollars (§13.1). | `a4:service.ts:217`; `contracts/episode.ts:427-429, 645`; design §11.4, §13.1 | "Expected against actual" is the report's point |
| 13 | **After Gate 2 the owner cannot change their mind or see a failed upload.** No route cancels or moves a scheduled publication. A failed upload shows only in `GET /api/publications`. | `b6:publisher.ts` (no cancel); `apps/api/src/routes/studio.ts:119` | A wrong date means waiting for it to publish |
| 14 | **Pausing does not exist, and a hold does not stop the stories.** A hold stops the Director only (§1.3). The Autopilot's hold rules read the episode's status, not its hold (§6.4), so stories keep going to their next planned wait. | design §1.3, §6.4 | "Stop spending now" has no button, and a held episode still spends |
| 15 | **The dashboard cannot tell whether episodes are on.** With the flag off the routes return 404 (§12.3) and health does not report the flag. | `apps/api/src/routes/health.ts`; design §12.3 | A broken-looking page instead of "episodes are switched off" |
| 16 | **The design names the pitch route two ways**: `POST /api/channels/:ref/episodes/pitch` (§3.1) and `POST /api/episodes` (§5.7). | `docs/design/ANTHOLOGY_EPISODES.md:835, 1203` | A7 must pick one |
| 17 | **Nothing tells the owner that a gate is waiting** unless the dashboard is open. | no notification code in `apps/` | A five-hour run waits on two or three taps |

---

## 3. Every owner touchpoint of an episode, in order

"A7 plan" is the route list in design §12.1 row A7: list, get, decision, final, resume, budget, costs, production; plus the pitch route of §3.1. "Missing" means no work package lists it.

| # | Touchpoint | The data it needs, and where that lives | Route | One tap on the phone |
|---|---|---|---|---|
| 0 | **Is the channel ready?** | The four refusals of `EpisodeService.refusal` (`a4:service.ts:166-177`); the flag; the autonomy level (`channels.autonomy_level`); the publishing connection and its long-upload state (`GET /api/channels/:ref/connection`); the approved voice; the platform ceiling against the story cap; an open pitch on the channel | **Missing.** Add `GET /api/channels/:ref/episodes/readiness` (or put it on the channel hub's readiness line, channel-identity P2) | Each line is a link to its fix. Hard blockers disable "Pitch"; Gate 2 blockers warn in amber: "You can pitch now, but you cannot publish until the channel is connected" |
| 1 | **Ask for a pitch or a pilot, with a brief** | The format's story range and the scaled window and cap (`contracts/episode.ts:123-143`, computed on the phone as the count changes); the brief (theme, named stories, a note); the story bank to tick stories from | A7 plan (§3.1) for `stories` and `capUsd`. **The brief is missing** from the input and from storage (A4b) | "Pitch a pilot" with the count stepper at 3, the cap shown in both currencies, and the brief filled by ticking stories in the bank. A 409 for an open pitch links to it: "decide it first" |
| 2 | **Watch the pitch arrive** | Episode `PITCHING`; the pitch job's status and progress notes | A7 plan (get) | Nothing to do. The card says "Pitching: about 3 minutes" and refreshes itself |
| 3 | **Gate 1: the theme and its candidates** | Theme, logline, why it works, pilot, window, caps; candidates by rank with hook, premise, angle, evidence notes, subject, era, region, tone, the pitch estimate per criterion (marked "an estimate, never used to accept"), the probe counts, risks, new evidence; **the dropped candidates and why; stories admitted over an earlier rejection; the variety result; the weak-pitch flag; which candidates came from the brief** | A7 plan (decision) and `EpisodeService.decide`. **The notes in bold are missing from the view** (finding 9) | "Approve" in one tap. A strike is a toggle on each candidate; "never pitch these again" is one switch for all struck (the contract has one flag, `contracts/episode.ts:162`). "Deny" opens a reason box with quick reasons. The approve button says what it starts: "Approving starts research: up to $16 a story, $66 for the episode" |
| 4 | **Commissioning and scripts run** | Per story: project status, the commission band and score, the ledger's reason for a rejection, replacements used of 3, spend against the story cap | A7 plan (get), but **the per-story state is missing** from the view (finding 5) | Nothing to do. A rejected story shows its reason and its replacement in one line |
| 5 | **A rights question** (`needsCounsel`, §3.5) | The story, the rights screen from the ledger's evidence, the Judge's note | A7 plan (resume), **no contract for the choice** | "Drop this story" or "Keep it, I accept the risk", each one tap, the second with a typed confirmation |
| 6 | **Commissioning ran out** (§3.7) | "Only N of n stories passed for theme X"; replacements and repitches used; what each choice costs | resume, **no contract** | "Pitch more stories", "Go on with N stories" (offered only when N is at least the format's minimum), "Cancel the episode" |
| 7 | **Budget hold or raise** (§11.1, §11.2) | The refusal's numbers (`CommitCheck`, `a5a:budget.ts:83-91`): asked, committed, cap, headroom; the members' spend | A7 plan (budget), **no input contract; the raise is not built in A5a** | "Raise the cap to $X" where X is the smallest cap that fits the refused step, shown in both currencies; or "Cancel". Never a silent raise |
| 8 | **The running order is disputed** (§5.5) | The order, the Judge's summary and fixes, the adjacency problems, send-backs used of 2 | resume, **no contract** | "Go on with this order", "Replace story S3", "Cancel" |
| 9 | **The pronunciation card** (§6.6) | Each pending term across the member projects: the term, its kind, the sentence it is in, the Judge's suggestion with its confidence and note | The card is in A7's plan; the existing `PATCH /api/voice/pronunciations/:id` decides one term (`apps/api/src/routes/voice.ts:123`). **No bulk route**; needs A6 | "Use the suggestions" for all in one tap; or edit one. Narration starts on the next sweep |
| 10 | **A runtime escalation** (§5.2, §5.6) | The three checks (`RuntimeCheck`): window, total, each story's seconds, the action taken; adjustments used of 2 | resume, **no contract**; the checks are events with data the event view drops (finding 5) | "Add a story", "Go on at 14:20 (below the 15:00 floor)", "Cancel", each with its cost and time |
| 11 | **A job failed** | The job, its error in plain words, its attempts | The existing `POST /api/jobs/:id/retry` (`apps/api/src/routes/jobs.ts:19`), plus resume | "Try again" in one tap |
| 12 | **A story-level escalation** (a send-back limit on a script, narration, storyboard or render) | The Autopilot's escalation on that story project | Exists on the project page only. **Not rolled up** (finding 6) | The card names the story and opens it at the gate |
| 13 | **Gate 2: the finished episode** | The cut's master, playable with seeking; chapters as jump points; duration against the window; the QA report (score, blocking faults, warnings, each with its segment and time); the FINAL verdict with its scores and summary; the package (titles and thumbnails with pays-off verdicts, description, tags); the proposed date and its rule; the names the Judge approved pronunciations for; whether approval would be refused and why | A7 plan (final). Approve → `Publisher.approveEpisode` (B6). Reject → `EpisodeService.decideFinal` (**not built**; A5b or A7). **The composite view is missing** (finding 8) | "Approve and schedule" with the proposed date already filled, the first paid-off title and thumbnail already chosen, and the channel's default privacy. Changing any of them is optional |
| 14 | **Gate 2: reject with a target** (§9.5) | The segments with their titles and durations; the cost and time of each fix route (§9.5's table) | A7 plan (final, `EpisodeRejectInput`, `contracts/episode.ts:194-204`) | Tap the segment in the bar, choose "the picture" or "the words", type the reason. The card shows "about $2.75 and 50 minutes" before the tap. "The package only" and "the whole episode" are separate buttons, the last with a confirmation |
| 15 | **A fix the episode cannot afford** (§9.5) | The route's estimate against the headroom | budget and resume | "Raise the cap by $X and fix it", or "Publish as it is" (back to the Gate 2 card) |
| 16 | **Publishing and scheduling** | The publication's status, privacy, date, attempts, error, link | The existing `GET /api/publications` (`studio.ts:119`). **No cancel or move** (finding 13) | "Move the date" and "Unschedule" while it has not uploaded; "Try the upload again" after a failure (B6 allows approving again, `b6:publisher.ts:233-234`) |
| 17 | **The cost report** (§11.4) | `EpisodeCostReport`: lines by story and stage, totals, the budget, thinking tokens, time per stage, frozen at publication | A7 plan (costs) → `episodeCostReport` (A5a) | Read only. One line at the top: "$41.80 of $66 (≈ A$60.60), 4 h 52 min" |
| 18 | **Cancel or pause at any time** | Status, spend so far, what is running | **Missing** (findings 4, 14) | "Pause" in one tap. "Cancel" with a reason and a confirmation that shows what has been spent |
| 19 | **The story bank, between episodes** | The newest ledger row per story for the channel, the catalogue, unused and reserve candidates, the owner's own suggestions | **Missing** (finding 10) | "Lift the strike", "Retire", "Add a story", "Use in the next pitch" |

---

## 4. The episode page as a progress view

Route: `/episodes/:id`. A list at `/episodes` (and on the board the progress-model audit proposes) links to it. The page is one column on a phone; the same sections sit in two columns on a desktop.

### 4.1 Layout (phone)

```
┌──────────────────────────────────────────────┐
│ Say What?  ·  Pilot · 3 stories              │
│ Fixes that backfired                         │
│ ● Working: rendering story 2 of 3            │
│   about 1 h 40 min left (estimate)           │
│ ▓▓▓▓▓▓▓▓▓▓▓▓░░░░░░░░  58%                    │
├──────────────────────────────────────────────┤
│ NEEDS YOU (1)                                │
│ ┌ 2 names need your pronunciation ────────┐  │
│ │ Wipperzeit · Diocletian                 │  │
│ │ [Use the suggestions]   [Review]        │  │
│ └─────────────────────────────────────────┘  │
├──────────────────────────────────────────────┤
│ Pitch ✓  Gate 1 ✓  Stories ✓  Order ✓        │
│ Narration ✓  Pictures ●  Cut  Gate 2  Out    │
├──────────────────────────────────────────────┤
│ STORIES                                      │
│ S1 Hanoi rat bounty      8.9 strong  $11.20  │
│  Res ✓ Com ✓ Sto ✓ Scr ✓ Nar ✓ Brd ✓ Ren ✓ ▶ │
│ S2 Diocletian's edict    8.6 strong   $9.75  │
│  Res ✓ Com ✓ Sto ✓ Scr ✓ Nar ✓ Brd ✓ Ren ●   │
│ S3 Kipper und Wipper     8.7 strong   $7.10  │
│  Res ✓ Com ✓ Sto ✓ Scr ✓ Nar ✓ Brd ●  Ren ◌  │
│   waits: one render at a time                │
│ Frame                                 $1.90  │
│  Script ✓  Narration ●  Segments 0 of 5      │
│ Other candidates (4) ▸                       │
├──────────────────────────────────────────────┤
│ RUNNING ORDER  v2                            │
│ [CO][IN][   S1   ][T][   S2   ][T][  S3  ][C]│
├──────────────────────────────────────────────┤
│ RUNTIME   15:00 ├──────●────────┤ 21:30      │
│ script estimate 17:40 · narration 17:05      │
├──────────────────────────────────────────────┤
│ COST   $29.95 spent · $52.10 committed · $66  │
│ ▓▓▓▓▓▓▓▓▓▒▒▒▒▒▒▒░░░░   (≈ A$43 of A$96)      │
├──────────────────────────────────────────────┤
│ BOUNDS  replacements 1/3 · repitches 0/1 ·   │
│ runtime changes 0/2 · order send-backs 1/2   │
├──────────────────────────────────────────────┤
│ CUTS  none yet                               │
├──────────────────────────────────────────────┤
│ TIMELINE  [Milestones] Judge  Money  All     │
│ 14:02  S2  Render started                    │
│ 13:58  S1  Judge passed the render 8.4       │
│ …                                            │
├──────────────────────────────────────────────┤
│ [Pause]   [Cancel episode]   Cost report ›   │
└──────────────────────────────────────────────┘
```

### 4.2 Each section, its facts and where they come from

**Header and the "now" line.** Channel, theme, pilot and story count, and one sentence that says who the episode waits on and for what. Three forms only: "Needs you: …" (a gate, a card, a hold), "Working: …" (the running job, with an estimate of the time left), "Stopped: …" (terminal, with the reason). The percentage and the wording come from the shared progress model (progress-model PM1 and PM4); this page must not compute its own.

**Needs you.** The same cards the inbox shows, filtered to this episode, at the top so the owner never scrolls for the action. Card kinds: Gate 1, pronunciation, hold (with its choices), budget, story escalation, Gate 2, publish failure. One contract for both places (proposal E5).

**The stage rail.** Nine steps from the fifteen statuses:

| Step | Episode status | State shown |
|---|---|---|
| Pitch | `PITCHING` | working |
| Gate 1 | `PITCHED` | needs you |
| Stories | `COMMISSIONING`, `SCRIPTING` | working, with "3 of 3 commissioned, 2 of 3 scripted" |
| Order | `ORDERING` | working (the Judge) |
| Narration | `NARRATING` | working, then the measured runtime check |
| Pictures | `PRODUCING` | working: storyboards, story renders one at a time, the frame |
| Cut | `ASSEMBLING`, `QA` | working: assembly, QA, package, FINAL |
| Gate 2 | `AWAITING_APPROVAL` | needs you |
| Out | `APPROVED`, `PUBLISHED` | scheduled, uploading, published |

`DENIED`, `REJECTED` and `CANCELLED` replace the rail with a banner and the reason. A hold does not move the rail (design §1.3): the current step shows "held: needs you". An episode sent back from Gate 2 or FINAL moves the rail back to Pictures or Cut, with "fixing cut v2: the conclusion's words".

**Story lanes.** One row per slot story, in running order once there is one, by rank before. Seven steps each, which is the owner's own list:

| Lane step | Project status (kind `EPISODE_STORY`) | Notes |
|---|---|---|
| Research | `IDEA`, `RESEARCHING` | failed research that the Director turns into a rejection shows "rejected: thin evidence", not "failed" |
| Commission | `RESEARCH_REVIEW` | the Judge's gate; shows band and score; "more research (1 of 1)" on a send-back |
| Story | `RESEARCH_COMPLETE` to `STORY_APPROVED` | |
| Script | `SCRIPT_DRAFT`, `SCRIPT_REVIEW`, `SCRIPT_APPROVED` while the episode is before `NARRATING` | at `SCRIPT_APPROVED` the lane says "waits for the running order", a planned wait, in grey not amber |
| Narration | `VOICE_GENERATING`, `VOICE_REVIEW`, `VOICE_COMPLETE` while the episode is before `PRODUCING` | "waits for the runtime check"; "waits for 2 names" when the card is open |
| Storyboard | `VISUAL_PLANNING`, `STORYBOARD_REVIEW` | |
| Render | `STORYBOARD_APPROVED` with its render queued, running, judged; done when its segment is `RENDERED` | "waits: one render at a time" while another story renders |

Each step has one of: not started, working, the Judge is reviewing, sent back (n of the limit), planned wait (with the reason), needs you, failed, done. Each lane also shows the commission score and band, spend against the story cap, the duration (the script's estimate, then the narration's measure, then the render's), "standby" or "replaces K3" where true, a link to the story's project page, and a play button once its segment exists. Rejected, reserve, dropped, unused and standby candidates are folded under "Other candidates", each with its ledger reason.

The mapping from facts to a lane is a pure function with a unit test per status, in the manner of `apps/web/src/next-step.ts`. It belongs in core beside the shared progress model so the board and the page agree.

**The frame lane.** Script, fact check, narration, then the connective segments as chips (cold open, intro, each transition, conclusion: planned, rendered, failed). Before the measured runtime check it says "starts once the stories are narrated" (design §5.6), so an empty lane does not read as a stall.

**The running order.** A bar in playback order, each part as wide as its seconds (planned, then measured). Tapping a part opens its facts and, once rendered, plays it. The order version is shown with why it changed ("v2: the Judge swapped S2 and S3"). Earlier versions fold away.

**Runtime against its window.** One scale with the window shaded and up to three markers: the scripts' estimate, the measured narration, the cut's duration. Under it, each check as a line: when, the total, each story's share, what was done ("in the window", "standby commissioned", "story added", "longest story tightened"). The source is the `EPISODE_RUNTIME_CHECKED` events (`RuntimeCheck`, `contracts/episode.ts:484-499`), so the read model must return their data.

**Cost against cap.** One bar: spent, committed beyond spent, headroom, the cap. Under it one small bar per member against its own cap, with grants marked. "Raise the cap" appears only on a budget hold or a fix that does not fit. Amounts in US dollars with the approximate Australian figure beside them (finding 12). The source is `episodeBudget` (A5a).

**Bounds used.** Replacements, repitches, runtime adjustments, order send-backs, final send-backs, each as "used of limit" (`EPISODE_LOOPS`). It tells the owner how near the next escalation is.

**Cuts.** Each version: status, duration, loudness, the QA score, the FINAL verdict, and for a rejected cut who rejected it, why and what it targeted. The newest ready cut has the player.

**The player.** A standard video element on a ranged URL, the chapter list as jump buttons, the QA findings as jump buttons ("black frames at 06:12 in S2"), and the caption track from the VTT file. It needs proposal E7.

**Timeline.** The events of the frame project and every member project, merged, newest first, each tagged with its scope (Episode, Frame, S2). Filters: Milestones (decisions, verdicts, escalations, status changes), Judge, Money, All. Job progress notes show under All only. Paged by time.

**Footer.** Pause, cancel, the cost report, the production manifest (`GET /api/episodes/:id/production`, for a developer).

### 4.3 Refreshing

Poll every 5 s while a job of any member runs or a card is open, every 30 s otherwise, and stop on a terminal status. This is the pattern the inbox and the project page already use (`InboxPage.tsx:15`, `ProjectPage.tsx:36`). The read model must therefore be cheap: one query per table for the episode, not one page load per member project.

---

## 5. Proposals

Sizes follow the design: **S** up to 2 days, **M** 3–5 days, **L** 6–10 days. "Before the Director" says whether the package can be built and tested before A5b exists.

| # | Proposal | Files it would touch | Size | Depends on | Before the Director? |
|---|---|---|---|---|---|
| E1 | **The episode read model.** `loadEpisode`, `listEpisodes` and `loadEpisodeEvents` built from the tables in a fixed number of queries. Additive view fields: `EpisodeSummaryView` for lists; story lanes; the frame lane; runtime checks; the budget; the bounds used; the publication; a note on each dropped candidate (from the pitch job's result) and the admitted-over notes; `videoUrl` on a segment; an event view with scope, project and data. Routes: `GET /api/episodes`, `GET /api/episodes/:id`, `GET /api/episodes/:id/events`, `GET /api/episodes/:id/costs`, `GET /api/episodes/:id/production`. `EpisodeService` wired into the container behind the flag; health reports whether episodes are on. | new `apps/api/src/episode-views.ts` and its int test; new `apps/api/src/routes/episodes.ts`; `apps/api/src/app.ts`, `container.ts`, `routes/health.ts`; `packages/core/src/contracts/episode.ts` (views only, additive); `apps/web/src/api.ts` | M | A4 merged. A5a merged for the budget and costs (until then those two fields are null). The lane and step mapping is progress-model PM4: one package, not two | Yes |
| E2 | **Pitch with a brief, readiness, and Gate 1.** `POST /api/channels/:ref/episodes/pitch` with `stories`, `capUsd` and the brief; the brief stored in `episodes.settings.brief` (the settings object is loose, so no migration) and read by the pitch job; `GET /api/channels/:ref/episodes/readiness`; `POST /api/episodes/:id/decision`. The pitch stage registered in the container. Web: an "Episodes" section on the channel page with the pitch form, and the Gate 1 card. On an anthology channel it replaces the "ask for ideas" section, whose button answers 409 once episodes are on (`a4:modules/judge/src/ideas.ts`). | `apps/api/src/routes/episodes.ts`, `container.ts`; `packages/core/src/contracts/episode.ts` (`EpisodePitchInput.brief`, `EpisodeSettings` documents the key); `a4`'s `service.ts` and `pitch.ts` (the brief; A4b's work); `apps/web/src/pages/ChannelPage.tsx`; new `apps/web/src/components/episode/PitchForm.tsx`, `Gate1Card.tsx` | M | A4 and A4b merged; E1 | Yes, with E3 |
| E3 | **Start the pitch job without waiting for the whole Director.** Ask A5b to land its first slice alone: an episode in `PITCHING` with no pitch job gets one, on a sweep where the job runner runs. With E1 and E2 this makes Gate 1 work end to end in production. | `modules/judge/src/episodes/director.ts` (A5b's file); `apps/api/src/server.ts`, `worker.ts` | S | A4 merged. Must be agreed with A5b's plan, which is being written now | It is the Director's first slice |
| E4 | **The episode page and the episode list.** `/episodes` and `/episodes/:id` as designed in §4: header and now line, needs-you stack, stage rail, story lanes, frame lane, running-order bar, runtime meter, budget meter, bounds, cuts, timeline, footer. A navigation entry shown only when episodes are on. Sections that the episode has not reached say so. | new `apps/web/src/pages/EpisodePage.tsx`, `EpisodesPage.tsx`; new `apps/web/src/components/episode/*.tsx`; new `apps/web/src/episode-plan.ts` and its test (wording and card order, pure); `apps/web/src/main.tsx`, `components/Layout.tsx`, `api.ts` | L | E1. Each later package (E6, E8, E9) fills its own section | Yes. Built against rows written by the A4, A5a and B5 test fixtures; E13 gives a mock-mode example |
| E5 | **One "needs you" queue.** `InboxView` gains `cards`: a typed list (Gate 1 idea, Gate 1 episode, pronunciation, hold, budget, story or film escalation, Gate 2 film, Gate 2 episode, publish failure), each with its episode or project, a sentence, and the actions it offers. `inbox()` stops listing the renders of episode stories and of archived projects (already in A7's plan). The badge counts cards. The film lists stay as they are for now. | `modules/judge/src/ideas.ts` (`inbox()` only); `packages/core/src/contracts/studio.ts` (additive); `apps/web/src/pages/InboxPage.tsx`, `components/Layout.tsx`; new `apps/web/src/components/episode/cards.tsx` | M | E1. Hold and pronunciation cards need E6 and E10 | The Gate 1 card and the filter, yes. The rest lands with its source |
| E6 | **Owner controls: typed holds, resume with a choice, pause, cancel, raise the budget.** Contracts: `EPISODE_HOLD_KINDS`; a hold view with kind, sentence, numbers and choices; `EpisodeResumeInput {action, candidateKey?, note?}`; `EpisodeBudgetInput {capUsd, reason?}` (a raise only, never below what is committed); `EpisodeCancelInput {reason}`. Service: `pause` (an owner hold), `cancel` (status `CANCELLED`, queued jobs cancelled, members outside the catalogue archived), `raiseBudget` (an event with from, to and who), `resume` (clears the hold and nudges; the Director acts on the choice). The hold's kind and choices travel in the escalation event's data and a `<kind>:` prefix on `hold_reason`, as A4 already does for `pitch:` (`a4:service.ts:41`), so no migration is needed. The Autopilot must not start a paid step for a member of a paused episode. | `packages/core/src/contracts/episode.ts`; `modules/judge/src/episodes/service.ts`; `apps/api/src/routes/episodes.ts`; `modules/judge/src/episodes/director.ts` (reads the choice; A5b); `modules/judge/src/autopilot.ts` (the pause rule; A6); web hold card | M | The contract must be put to A5b and A6 before they are written. This is the same request as progress-model PM5 | Pause, cancel and raise: yes. Resume choices: with A5b |
| E7 | **Media a phone can play.** A ranged read on the storage provider (a range header on the object store; a slice in the mock); the media route answers a range by streaming it and takes the size from `head()`; the subtitle kind is served; segment and cut URLs go through it. Optional second step: assembly also writes a 720p review copy, so Gate 2 on mobile data moves about a quarter of the bytes. | `packages/providers/src/storage.ts`, `s3/s3.ts`, `mock/storage.ts`; `apps/api/src/media.ts`, `routes/animation.ts:55, 391-401`; optional `modules/episode-media/src/assemble.ts` (B5's file) | M (plus S for the review copy) | Nothing. It is plan Stage 5 #9 pulled forward, and it also fixes films | Yes. Start now |
| E8 | **The Gate 2 card.** One composite read: the newest ready cut with its URL, chapters, duration and window; the QA report's score, measurements and findings grouped by segment; the FINAL judgement; the package with the proposed date added to `VideoPackageView`; the names the Judge approved; `canApprove {ok, blockers[]}` computed from the same checks `approveEpisode` makes; the cost and time of each rejection route. `POST /api/episodes/:id/final`: approve calls `Publisher.approveEpisode`, reject calls a new `EpisodeService.decideFinal`. Web: the player with chapter and finding jumps, title and thumbnail pickers (reusing `PackagePanel`), the date prefilled, the segment picker for a rejection. | `apps/api/src/episode-views.ts`, `routes/episodes.ts`; `modules/judge/src/episodes/service.ts` (`decideFinal`); `modules/judge/src/packaging.ts` (`toPackageView`: one field; B6's file); `packages/core/src/contracts/studio.ts`; new `apps/web/src/components/episode/Gate2Card.tsx`, `Player.tsx` | L | B5 and B6 merged; E1; E7 for the player. Routing a rejection needs A5b; KI-112 must be closed by A5b or approval can dead-end | The view and the card, yes, on B5 and B6 fixture rows. The decision routes work fully only with A5b |
| E9 | **The story bank.** `GET /api/channels/:ref/stories`: one row per story key with its newest ledger row, catalogue entry, open candidates and state (made, reserve, rejected and resolvable, retired, struck, unused, suggested). `POST …/stories/:storyKey/lift-strike` and `…/retire`, each writing a ledger row decided by the owner (SW-018). The owner's own suggestions stored as `channel_ideas` rows of the channel (the table exists; with episodes on, an anthology channel's idea is never made into a project and its Ideas agent starts no batch, `a4:modules/judge/src/ideas.ts`, `ANTHOLOGY_IDEA_REFUSAL`), which is also where the old channel's five ideas land when it is folded in. The inbox must then stop showing an anthology channel's ideas as Gate 1 cards, because their Approve button can only answer 409. The pitch form ticks stories from the bank into the brief. | new `modules/judge/src/episodes/story-bank.ts` and test; `apps/api/src/routes/episodes.ts`; `packages/core/src/contracts/episode.ts`; new `apps/web/src/components/episode/StoryBank.tsx`; `ChannelPage.tsx` | M | A4 and A4b merged (the guard's strike rule). The fold of the old channel's ideas is the fold-channels audit's work | Yes |
| E10 | **The pronunciation card.** The pending terms of every member project in the episode's read model, with the Judge's suggestion, confidence and note; `POST /api/episodes/:id/pronunciations` to decide several at once through the existing `updatePronunciation`; the card. No "hear it" button in the first version: a sample is a paid voice call and needs its own confirmation. | `apps/api/src/episode-views.ts`, `routes/episodes.ts`; web card | S | A6 (`resolvePronunciations`) | No |
| E11 | **List and state hygiene.** `ProjectSummaryView` gains kind, episode id and channel; the project list shows films by default, with episode parts behind a filter; a story's or frame's project page gets a breadcrumb back to its episode; `Autopilot.state()` speaks correctly for episode kinds (the Judge's commission, a planned wait and its reason, "story segment ready"). | `packages/core/src/views.ts`; `apps/api/src/views.ts:70-105`; `apps/web/src/pages/ProjectsPage.tsx`, `components/ProjectNav.tsx`; `modules/judge/src/autopilot.ts:776-806` (A6's file) | S | The list part: nothing. `state()`: with A6, or with progress-model PM2, which makes `state()` a wrapper | The list part, yes |
| E12 | **Publishing follow-through.** The episode's publication on its page (status, date, attempts, error, link); `PATCH /api/publications/:id` to move the date and `DELETE` to unschedule, both only before the upload starts; "try again" after a failure; the frozen cost report marked as final. | `modules/judge/src/publisher.ts` (B6's file); `apps/api/src/routes/studio.ts`; web | S | B6 merged | Yes |
| E13 | **A worked example in mock mode.** A seeded episode at each interesting point (pitched, mid-production, held, awaiting approval) when the dashboard runs on mock providers, clearly labelled MOCK, so the page can be built and reviewed on a phone before a live run. Register the empty review fixture that KI-133 asks for. | `apps/api/src/demo.ts`, `seed.ts`; `b5`'s mock fixture | S | E1 | Yes |
| E14 | **Expected costs and the owner's currency.** Snapshot the design's §11.3 per-stage expectations into `settings.estimates` at the pitch, so the report can compare. Show an approximate figure in the owner's currency beside every US-dollar amount, from one configured rate, labelled approximate. | `modules/judge/src/episodes/service.ts` or `costs.ts` (the constants); `apps/api/src/env.ts` (a display currency and rate, not a secret); `apps/web/src/format.ts` | S | A5a merged | Yes |

### 5.1 What must be added to A7's plan

A7's row lists the routes list, get, decision, final, resume, budget, costs and production, four inbox cards, the inbox filter, the episode page, and the wiring. Add:

1. The owner's brief on the pitch, and where it is stored (E2).
2. The readiness check before a pitch (E2).
3. An episode list with a summary view (E1).
4. The events route and an event view that keeps scope and data (E1).
5. Per-story lanes, the frame lane, runtime checks, the budget and the bounds in the read model (E1, with progress-model PM4).
6. The guard's and the probe's notes on dropped candidates (E1).
7. Typed holds with choices, and input contracts for resume, budget and cancel (E6).
8. Cancel and pause (E6).
9. The Gate 2 composite view, `canApprove`, the proposed date in the package view, and `decideFinal` (E8).
10. Ranged media, served captions and segment URLs (E7).
11. The story bank and lifting a strike (E9).
12. The bulk pronunciation decision (E10).
13. Kind on the project list, and an honest `state()` for episode kinds (E11).
14. Moving or cancelling a scheduled publication (E12).
15. Health says whether episodes are on; the navigation follows it (E1).
16. One name for the pitch route. I suggest `POST /api/channels/:ref/episodes/pitch`, the one §3.1 uses, and correcting §5.7.

With these, A7 is no longer one M package. It is about E1 (M), E2 (M), E4 (L), E5 (M), E6 (M), E8 (L) and five small ones: roughly five to six weeks for one person, or three with two people working on the API and the web side by side. File ownership is clean if the web components live under one new folder, `apps/web/src/components/episode/`.

### 5.2 What can be built before the Director exists

| Now, on merged code | Once A4 and A4b merge | Once A5a, B5 and B6 merge | Needs A5b or A6 |
|---|---|---|---|
| E7 ranged media and captions | E1 the read model and GET routes | E1's budget and costs fields | E6's resume choices acted on |
| E11 the project list's kind filter | E2 pitch form, readiness, Gate 1 | E8 the Gate 2 view and card, on fixture rows | E8's rejection routing; KI-112 closed |
| The pure lane and step mapping with fixtures (progress-model PM1, PM4) | E3 the pitch-job starter | E12 publishing follow-through | E10 the pronunciation card (A6) |
| E4's page shell and components against fixtures | E9 the story bank | E14 expected costs | E11's `state()` (A6) |
| E13 the mock example | E5's Gate 1 card and inbox filter | | E5's hold and escalation cards |
| | E6's pause, cancel and budget raise (as service methods; the contract agreed with A5b first) | | The running order and runtime sections filling with real rows |

Two things should be raised with A5b and A6 today, because they are cheap now and awkward later:
- **A5b:** every escalation writes its kind, numbers and choices into its event's data and prefixes `hold_reason` with the kind; the Director reads `EpisodeResumeInput.action`; a FINAL escalation records a pre-check judgement (KI-112); an owner pause is a hold like any other.
- **A6:** `state()` is kind-aware; a paused episode's members start no paid step; each escalation carries a code (progress-model PM5).

### 5.3 Suggested order

1. E7 and E11's list part now (they depend on nothing in flight).
2. E1, E2 and E3 as soon as A4 and A4b merge. Result: the owner pitches the pilot with its brief and decides Gate 1 on the phone.
3. E4 in parallel with step 2, on fixtures, then on the live pitched episode.
4. E9 and E6's pause, cancel and raise.
5. E8, E12 and E14 when A5a, B5 and B6 are in.
6. E5's remaining cards, E10 and E11's `state()` with A5b and A6.
7. J's end-to-end test then asserts the routes it already names (§12.4: the production route, the inbox filter) plus one read of the episode view at each status.

### 5.4 Constraints, checked against each proposal

- **Money and publishing.** No proposal starts paid work without a tap: the pitch, Gate 1's approval (the button names the cap it opens), a budget raise (the amount is shown and typed by nobody but the owner), a fix route (its cost is shown first). Nothing publishes without Gate 2. E12 only narrows what an approval does. E10 leaves out the paid voice sample.
- **Credentials.** E7 streams through the API; it does not hand a signed storage URL to the browser. E14's rate is display configuration, not a secret.
- **The approved identity.** No proposal touches brand files or the mascot.
- **Migrations.** None is needed: the brief and the hold's kind use existing loose JSON and string columns. If the team prefers a `hold_kind` column or `episodes.status_changed_at`, both are additive and nullable.
- **Mock runs.** E13's seeded episode is labelled MOCK on the page and in its rows.
- **Single films.** E5 keeps the film lists; E7 and E11 improve films too; nothing changes a film's status path, tests or golden files.

---

## 6. Not verified, and open questions

Not verified:
- I ran no tests, typecheck or build, as instructed. Every claim about behaviour is from reading code and from GET responses.
- A5b, A6, A7 and J do not exist as code. What they will do is taken from the design.
- A4b's brief: the worktree has no change beyond A4, so the field's shape in E2 is my proposal, not a reading of code.
- Whether `EPISODES_ENABLED` and the QA model are set in production.
- The size of a real master. "Several hundred megabytes for a pilot" is scaled from the design's "1–2 GB" for a full episode (§10.6); nothing has been assembled at 1080p yet.
- Whether the Director will act for a channel at L0. The design describes L1 only (§1's title). At L0 the Autopilot does not step (`autopilot.ts:240-242`), so I assume stories would stand still.
- The query counts of the proposed read model are estimates.

Open questions for the owner or the designer:
1. **L0, L1 and the pilot.** Stories need the channel at L1 to advance, but at L1 the scheduler also pitches five-story episodes by itself, and one open pitch blocks a hand-pitched pilot. Should automatic episode pitching have its own switch per channel, off until the pilot is published?
2. **Pause.** Should "Pause" stop the running job at once, or let it finish and start nothing new? The second is simpler and wastes nothing already paid for.
3. **Going on below the floor.** At a runtime or commissioning escalation, may the owner choose to go on with fewer stories or a shorter episode than the format allows? The design says "never fewer than the format's minimum" for stories (§3.7) but leaves the runtime case to "the owner's call" (§5.6).
4. **Retire is one switch for all struck candidates** at Gate 1. Is that enough, or should each strike choose "not now" or "never"? The second needs a contract change.
5. **Being told.** Should a waiting gate reach the owner outside the dashboard (a message or a notification)? That would be a new external system and needs the owner's approval first.
6. **Currency.** Is one fixed display rate acceptable for the approximate Australian figures, or should amounts stay in US dollars only?
