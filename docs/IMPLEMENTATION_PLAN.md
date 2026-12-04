# Implementation plan: Say What? on the platform

Last updated: 2026-12-04 (Stages 2A and 2B merged at `ad93ccd`; Stage 3 merged at `2a7ba31` and seeded on
Railway; Stage 4's A1, A2, B1, B2, B3 and B4 merged; A3, A4 and B5 under way). First written after the Stage 1 audit at HEAD `fe2d081`.

This file sets the build order for the owner's build mandate (§15 roadmap, §16
acceptance). Each item lists the Stage 1 audit gap ids it closes and the files
it touches. For what exists today, see [STATUS.md](STATUS.md). Bugs and risks
are in [KNOWN_ISSUES.md](KNOWN_ISSUES.md), stage-by-stage readiness is in
[PRODUCTION_READINESS.md](PRODUCTION_READINESS.md), and decisions are in
[DECISIONS.md](DECISIONS.md). This file supersedes the build order in
[STUDIO_PLAN.md](STUDIO_PLAN.md) §8 for the mandate's work. STUDIO_PLAN stays
the studio's product vision.

Status words:
- **DONE**: merged.
- **IN PROGRESS**: work on a branch, not merged.
- **PLANNED**: not started.

PLANNED and IN PROGRESS items do not exist on this branch.

## M1: the milestone

**M1 is the mandate's first milestone: a finished Say What? episode, checked
by independent QA, made through the platform, whose inputs can be
retrieved.**

| Mandate §16 criterion | Delivered by |
|---|---|
| Configure Say What? independently | 2A, 2B, 3 |
| Discover and research stories | 2B (research framing), 4 (themed commissioning) |
| Evaluate and reject weak stories | 2B (commissioning scorer), 4 (rejection ledger, rights screen) |
| Assemble an episode | 4 (Episode, connective script, segment assembly) |
| Write a proper script | 2B (Say What? script style), 4 (per-story and connective scripts) |
| Generate selected narration | 2B (channel voice), owner input (the approved voice) |
| Plan and generate illustrated visual sequences | 2B (visual policy), 3 (mascot rig), 4 (illustrated visuals) |
| Render a complete video | 4 (per-story renders + FFmpeg assembly) |
| Independently assess or reject it | 4 (final QA, frame review, Gate 2 reject) |
| Retrieve the final production and its inputs | 4 (episode pins), 5 (reproducibility manifest) |
| Observe and repeat | 5 (status path, autopilot sweep, cost) |
| A second channel without contamination | 6 |

## Stage 1: repository audit (DONE, 2026-12-03)

- Audit of seven areas at `fe2d081`. Typecheck passes for 15 packages. Unit
  tests pass 1786/1786 (112 files) and integration tests 276/276 (38 files,
  local Postgres 16, about 350 s). The dashboard builds, with one chunk-size
  warning. There is no CI and no lint.
- Commit `66ef827` adds IMPLEMENTATION_PLAN, DECISIONS, KNOWN_ISSUES and
  PRODUCTION_READINESS, refreshes STATUS, and fixes README's doc links and
  its MOCK lines. That closes these gaps: `status-md-stale`,
  `status-docs-stale`, `missing-implementation-plan-md`,
  `missing-decisions-md`, `missing-known-issues-md` and
  `missing-production-readiness-md`.
- `architecture-md-stale`: an ARCHITECTURE.md update is IN PROGRESS on
  another branch.
- The other doc errors (`stale-docs`, `docs-overclaim`, `visual-doc-drift`,
  `env-docs-drift`, `doc-dates-inconsistent`, `readme-modules-readme-stale`)
  are listed in KNOWN_ISSUES.md (KI-96) and not yet fixed.

## Stage 2A: channel profiles, resolver, pinning (DONE, merged `5718ecc` and deployed)

| Item | Gaps | Files |
|---|---|---|
| Versioned profile sections in the channel style guide: identity; editorial (formats, commissioning); narrative; voice; visual; brand; thumbnail; production; quality; publishing. The defaults reproduce History & Economics. | `channel-profile-schema`, `formats-and-format-aware-rubrics` (formats) | `packages/core/src/contracts/channel.ts:116-124`; `packages/database/prisma/schema.prisma:2417-2450`; `modules/animation/src/channel/guide.ts:11-15`, `service.ts:100-108` |
| One resolver package, `@docengine/channel`. The five readers that each fetch the newest guide go through it. | `single-channel-config-resolver-and-pinning` | new `modules/channel`; `modules/story/src/style.ts:12`; `modules/judge/src/ideas.ts:236`; `modules/judge/src/packaging.ts:260`; `modules/animation/src/channel/service.ts:80-90`; `apps/api/src/routes/animation.ts:269`; `Dockerfile:22-37, 52-66` (package lists) |
| Per-project guide pinning. The audit also recommends refusing a channel change once research has started. | `config-pinning` | `modules/animation/src/channel/service.ts:86-97`; `modules/animation/src/stage/inputs.ts:51-105`; `modules/judge/src/ideas.ts:339-351` |

Done when typecheck, unit and integration tests pass on the branch and
History & Economics output is unchanged.

## Stage 2B: wire the profile into every stage (DONE, merged at `ad93ccd`)

Built as planned, in three streams. Each stream was reviewed by an agent
that had not built it, then fixed, and cross-stream fixes followed the merge.
The exceptions:
- **#3:** interpretations are not yet enforced as attributed (KI-75).
- **#7:** the COMMISSION gate moves to Stage 4 (work packages A1 and A3). The
  scorer, bands and hard failures are done.
  - A3 built the gate (branch `saywhat/4-a3-commission`): the Judge scores a
    researched story on its episode's commissioning and fills the rights
    screen, with no verdict; code decides with integer floors, fatal levels
    and hard failures (`decideCommission`), and writes REJECT only there.
    The Autopilot (A6) and the Director (A5) act on it.
  - A6 built the Autopilot's side (branch `saywhat/4-a6-autopilot`): it acts
    on the commission record's outcome, never its band or the model's words;
    ACCEPTED approves the story's research as the Judge, MORE_RESEARCH is the
    one further round (the decision's brief joins the project's editorial
    brief), RESERVE and REJECTED archive the project once.
- **#8:** research is still not a budget-checked step (KI-61).
  - A3 made RESEARCH a budget-checked `PaidStep` with an estimate
    (`researchEstimateUsd`) for A6's COMMISSION send-back; nothing calls it
    yet, and the estimate is unmeasured (KI-102).
  - A6 calls it: a COMMISSION send-back's further research round is checked
    against the story's cap in its episode (plus its grants) before anything
    is changed.

Done beyond the plan:
- KI-01 and KI-02: fact issues are carried across versions, and an
  unavailable fact checker blocks the gate.
- KI-03 (partly) and KI-05: the Judge advises on every finished render, and
  can be asked on demand.
- Three thumbnail variants and a "pays off" check (Stage 3 #6, part).
- The brand fonts in the image and in Remotion, with a fail-loud check
  (Stage 3 #3).

New issues the reviews found are in KNOWN_ISSUES (KI-14, KI-15, KI-32,
KI-33, KI-54–KI-59, KI-97).


Three branches, each reviewed independently before merging:
`saywhat/2b-content` (#1–#4), `saywhat/2b-judge` (#7–#9, #11, and the Judge's
ANIMATION gate fix, KI-03) and `saywhat/2b-visual` (#5, #6, #10). Item #7 is
the same item as work package A3 of the anthology design (Stage 4).

| # | Item | Gaps | Files |
|---|---|---|---|
| 1 | Research: focus areas and framing come from the profile; the research config depends on the format (e.g. a 4–7 min story) | `research-channel-profile`, `research-and-writing-channel-framing`, `research-cost-vs-budget` (per-format ceiling) | `modules/research/src/config.ts:43-85`, `stage.ts:175-178`, `prompts.ts:8-9,16,66,98`, `domains.ts:13-24,50`; `packages/core/src/contracts/research.ts:31,48` |
| 2 | Story and script framing come from identity and audience; story limits and Judge rubrics depend on the format | `research-and-writing-channel-framing`, `format-aware-story-limits`, `format-aware-rubrics`, `rubrics-single-film-history-bias` | `modules/story/src/prompts.ts:48,132,211`, `config.ts:13,24`; `packages/core/src/story.ts:116-129`; `modules/script/src/prompts.ts:289,298,311-318`; `modules/writing/src/bible.ts`, `house.ts:136-138`; `modules/judge/src/rubrics.ts:32,44,62,95,120-134` |
| 3 | Say What? script style: the presenter speaks in the first person in framing segments only; no invented dialogue (fiction devices are switched off per channel); interpretations are attributed | `say-what-script-style`, `fiction-devices-channel-policy`, `interpretation-unknown-wording` | `packages/core/src/contracts/script-style.ts:19,44,56,78-123`; `modules/script/src/rules.ts:279-300`, `craft.ts:765-778`; `modules/judge/src/rubrics.ts:56` |
| 4 | Voice: a CHANNEL resolution mode with `requireExplicit` (no fallback voice); a separate channel voice route with validation | `voice-channel-resolution`, `channel-voice-binding` | `modules/voice/src/profiles.ts:188-214,268-313`, `service.ts:201-215`; `modules/judge/src/autopilot.ts:400-415`; `apps/api/src/routes/judge.ts:63-80` |
| 5 | Storyboard visual profile per channel, plus an illustrated preset | `visual-profile-channel-resolution`, `storyboard-shot-language-bridge` | `modules/storyboard/src/profiles.ts:150-249`, `prompts.ts:55,82`; `packages/core/src/contracts/visual-profile.ts:165-289` |
| 6 | Animation visual policy as parameters: lighting, cel shading, presence (every scene or presenter only), costume rule, image settings. History & Economics prompts stay byte-identical (snapshot tests). | `hardcoded-history-cartoon-policy`, `channel-visual-profile-wiring`, `per-channel-generation-settings` | `modules/animation/src/stage/prompts.ts:18-28`, `direction.ts:85-99,341`, `plan.ts:612-619`, `look.ts:92-104`, `rules.ts:23-28`; `modules/animation/src/cast/qa.ts:85-95`, `prompts.ts:73-83,153-177`, `service.ts:465-477` |
| 7 | A commissioning scorer per channel: six weighted criteria, bands at 8.5 and 7.5, hard failures, and a COMMISSION gate | `commissioning-model`, `commissioning-profile-per-channel` | `packages/core/src/contracts/studio.ts:13-31`; `modules/judge/src/rubrics.ts:11`, `verdict.ts:170-205`, `ideas.ts:66-89`; `schema.prisma:603-612` (JudgeGate) |
| 8 | Production budgets per channel and format, with env values as the platform ceiling; research becomes a budget-checked step | `per-format-budgets`, `production-profile`, `long-form-budget-caps`, `research-cost-vs-budget`, `episode-script-budget` | `modules/judge/src/budget.ts:5-46`; `apps/api/src/env.ts:89-141`; `modules/animation/src/stage/estimate.ts:72-114`, `look.ts:23` |
| 9 | Publishing metadata from the profile: category, language, flags and disclosure line | `publishing-profile`, `publishing-metadata-and-scheduling-proposals` (metadata) | `modules/judge/src/youtube.ts:51,101-104`, `publisher.ts:207-222`, `packaging.ts:59,129` |
| 10 | Render style and captions from the profile | `render-style-and-captions-wiring` | `modules/animation/src/stage/spec.ts:83-92,105-113`; `packages/core/src/contracts/render-spec.ts:110-170`, `channel.ts:59-65` |
| 11 | Channel admin API: create a channel, edit a profile section as a new version, set the channel when creating a project | `channel-admin-api-and-ui` | `apps/api/src/routes/animation.ts:183-229`; `packages/core/src/contracts/api.ts:27-43`; `apps/web/src/pages/ChannelsPage.tsx`, `ChannelPage.tsx:286-334` |

Done when every stage reads its section through the resolver, the History &
Economics snapshots are unchanged, and the tests pass.

## Stage 3: Say What? configuration and brand (DONE: merged at `2a7ba31` and seeded on Railway on 2026-12-04, 45 brand files registered and stored; #1, #2, #4 and #6 here; #3 done in Stage 2B; #5 is the presenter rig, built as Stage 4's B3; the talking mouths approved by the owner, SW-014)

Built as planned, with these notes:
- **#1:** the canonical configuration is `modules/channel/src/channels/say-what.ts`
  (the profile, the guide, the brand files), held to the bible by
  `say-what.test.ts`; `test/fixtures/say-what-profile.ts` derives from it.
  `seedSayWhat` (`modules/animation/src/channel/say-what-seed.ts`) runs from
  `apps/api/src/seed.ts` after History & Economics on every deploy: on an
  empty database it creates the channel at guide v1 and L0 in one
  transaction, after uploading the brand files under content-addressed keys.
  On a channel that exists it only fills in what is missing (brand files,
  the voice family, the presenter) and never writes a guide version, changes
  the profile or the autonomy level. A deploy fails only on a defect of the
  code: storage that fails is noted on a channel that exists (a file is
  registered only once stored, the rest left for the next deploy), and skips
  Say What? for the deploy when it is made (a WARNING line; nothing written),
  as MOCK storage does; a person's later edit (another slug, a painted row
  under the presenter's key, a reference that no longer holds) is noted and
  left as it is.
- **#2:** no schema change. Brand files are the channel's library media
  assets (VECTOR and FONT) with their provenance in `metadata` (role,
  version, licence, source, approval) and the digest in `checksumSha256`;
  `channelBrandAssets` and `presenterMascotAssets` (`modules/channel/src/brand.ts`)
  read them by role, under `PresenterMascotFiles`' keys. Every file is
  registered approved, with its decision: the set with SW-013, the talking
  mouths with SW-014 (`awaitingApproval` stays for a file registered ahead of
  its approval).
- **#4:** the presenter's cast item is imported from the vector master
  (`modules/animation/src/cast/import.ts`), never painted; only that item
  counts as the presenter (KI-57).
- **#6:** done. The three variants and the pays-off check came with Stage
  2B; the profile names the shocked pose as the mascot's reaction, so the
  mascot layout draws approved vector art
  (`modules/judge/src/packaging-say-what.test.ts`). No Packager change.
- The voice (SW-011): Say What?'s own voice profile family, version 1, bound
  through `Channel.voiceProfileFamilyId`; History & Economics' voice and the
  library default are unchanged. The look: the illustrated-documentary visual
  profile, named in the profile (KI-54).

| # | Item | Gaps | Files |
|---|---|---|---|
| 1 | Say What? seed: `say-what`, identity, the anthology format, commissioning weights 20/20/20/15/15/10 with bands at 8.5/7.5, the illustrated look, dramatic lighting, presenter-only presence, the palette and fonts, voice `requireExplicit`, 25–36 min. A unit test keeps the seed in line with the channel bible. | `say-what-channel-seed`, `say-what-bible-unbacked` | `modules/animation/src/channel/seed.ts:26-66` (or `modules/channel`); `apps/api/src/seed.ts:30-34`; `docs/channels/SAY_WHAT.md` |
| 2 | Brand asset registry: MediaAsset accepts svg and ttf (asset kinds VECTOR and FONT: both values already exist since anthology A1, which added them unread); each asset has a role, version, licence and source | `brand-asset-registry`, `asset-rights-provenance` (brand assets) | `schema.prisma:341-353,880-925`; `modules/animation/src/assets.ts:14`, `cast/anchors.ts` |
| 3 | Brand fonts (Bebas Neue, Montserrat, with OFL.txt) in the Docker image and in Remotion, plus a startup check that they are installed | `brand-fonts-and-motion-graphics` (fonts) | `Dockerfile:48`; `packages/core/src/contracts/render-spec.ts:149,167`; `packages/render/src/compositions/`; `modules/judge/src/packaging.ts:187` |
| 4 | Import the mascot master. The vector master (SVG, six expressions, views, poses, logo set) is in `brand/say-what/`, approved by the owner on 2026-12-03 (SW-013). Still needed: a cast import path, a presenter role and new pose keys. | `canonical-mascot-import` | `modules/animation/src/cast/service.ts:156-330`; `schema.prisma:2501,2503`; `packages/core/src/contracts/cast.ts:28`; `apps/api/src/routes/animation.ts:232` |
| 5 | **DONE in Stage 4 B3 (merged `36a6a6c`).** A React SVG presenter rig in Remotion: expressions, lip-flap from word timings, body motion. A visual regression test per expression. Built: the rig (nods, antenna sway, breathing, face swaps with a cross-fade, the mouth track, pose dissolves), the presenter and clip templates, the lower third and the logo sting, with golden-still tests. The talking mouths it uses are approved (SW-014, 2026-12-03): skeptical closes to a short flat line; at rest every face is its canonical file, tested at 1080p; the mouth talks with restraint and follows the narration's word and character timings when it has them (`packages/render/src/mouth.ts`). | `mascot-presenter-rig` | new `packages/render/src/compositions/presenter.tsx`; `packages/core/src/contracts/render-spec.ts:329-351`; `packages/render/src/compositions/stage-motion.ts:129-133`; `modules/animation/src/stage/plan.ts:65-73` |
| 6 | A brand thumbnail profile: mascot layouts, variants, and a check that the video pays off the title and thumbnail, against the approved claims (SW-005) | `thumbnail-profile`, `brand-thumbnail-system`, `packaging-brand-variants-and-qa`, `title-exaggeration-check` | `modules/judge/src/packaging.ts:26-47,157-191,324-337`, `rubrics.ts` (new PACKAGING gate), `artifacts.ts:65-84` |

## Stage 4: the anthology (IN PROGRESS: A1, A2, B1, B2, B3 and B4 merged; A3, A4 and B5 under way)

The design is [design/ANTHOLOGY_EPISODES.md](design/ANTHOLOGY_EPISODES.md)
(v2, revised after an adversarial critique; its Appendix A answers each
point). It is built as the work packages in its §12.1: A1–A7 (the control
plane: schema, the frame path, commissioning, pitch, the EpisodeDirector, the
Autopilot, the API) and B1–B6 (the media plane: FFmpeg, streamed storage, the
presenter rig, the episode script, assembly and QA, packaging), then the
end-to-end test J. A1–A4 and B1–B4 can run alongside Stage 2B; A5, A6 and B5
wait for Stage 2B and the Stage 3 seed.

B5 (built on `saywhat/4-b5-episode-media`, awaiting merge) is the media
side of items 7–10: the member variant, the connective segments
(`EPISODE_FRAME_RENDER`), the assembly with chapters and SRT/VTT files
(`EPISODE_ASSEMBLE`) and the final QA job (`EPISODE_QA`), in
`modules/episode-media`. Uploading the captions, Gate 2's reject, the
Director's orchestration and the container wiring are A's and B6's.

The design changes three items below: captions are sidecar SRT/VTT files only
(nothing burned in, no caption upload for now, #9); the final Judge reads the
connective script and per-story summaries rather than every transcript (#12);
and the story renders inside an episode are a member variant with no title
card and no captions (#7).

A4 builds #2's themed pitch and resurfacing guard (`modules/judge/src/episodes/`):
the `EPISODE_PITCH` job, the theme guard, Gate 1's service methods (`pitch`,
`ensurePitched`, `decide` with strikes) and channel isolation, all behind
`EPISODES_ENABLED`. Single-film ideas keep their title check (KI-77).
B6 (built on `saywhat/4-b6-packaging`, to merge) covers #10 and #11 for
episodes: `Packager.packageEpisode` (chapters from the cut, a transition
folded into the next story; the package with a proposed date) and
`Publisher.approveEpisode` with the streamed upload of the master. Stage 5
#5's chunked, resumable upload is still to do (KI-110): until then an
interrupted episode upload, or one that gets no video id after the whole
master was sent, is failed for the owner, never resumed or sent twice by
itself, and the cut is approved again only with the owner's word that the
channel holds no copy (`checkedNoCopy`). Asking the platform for that
instead of the owner belongs to the same item. `withdrawEpisodePublication`
is the service check the Gate 2 rejection (A5) calls. A column for what
Gate 2 approved (KI-113) and the same handling for a film's upload
(KI-114) belong to the same stage.

A6 builds the Autopilot's episode rules (`modules/judge/src/autopilot.ts`,
design §6.4): the project lease, `gateOf` and `APPROVAL_GATE_OF`, the
COMMISSION gate, a member's holds, the runtime floor (`belowFloor`), a
member's cap with its grants, one story render per episode at a time, the
story segment, escalation codes and the stronger escalation dedupe; the
pronunciation pass (`modules/judge/src/pronunciation.ts`, §6.6); and the
story-script lint and prompt paragraph (`modules/script/src/rules.ts`,
`prompts.ts`, §6.3). A single film's actions are frozen in
`apps/api/src/__snapshots__/autopilot-film/`. Its fix round (after the
review) is in; KI-120 is fixed. Open: KI-121 to KI-129.

The gap mapping:

| # | Item | Gaps | Files |
|---|---|---|---|
| 1 | Episode and EpisodeSegment models. A story is a project, and the approved story is the catalogue unit (SW-003). Story projects get their own end state, so each story is not rendered, packaged and sent to Gate 2 by itself. | `anthology-episode-model`, `catalogue-model` (a thin table) | `schema.prisma` (new models); `packages/core/src/pipeline.ts`; `modules/judge/src/autopilot.ts:218-238`, `ideas.ts:340-350,368-395` |
| 2 | Themed episode commissioning (SW-004), a rejection ledger, a guard against resurfacing rejected ideas, and a rights and legal screen | `rejection-ledger`, `resurfacing-guard`, `rights-legal-screen` | `modules/judge/src/ideas.ts:136-149,244-245,328-361`; `packages/core/src/contracts/studio.ts:31,39-45`, `judge.ts:52`; `schema.prisma:2757-2806` |
| 3 | Each story goes through the existing chain at 4–7 minutes, including the first full narration recorded live | `long-script-single-call`, `full-narration-live-verification` | `packages/core/src/story.ts:150-162`; `modules/script/src/config.ts:38-47`; `modules/voice/src/service.ts:212` |
| 4 | An episode evaluation gate: on the running order before the connective script, and on the finished episode after the render | `episode-evaluation-gate` | `modules/judge/src/rubrics.ts`, `verdict.ts:62-104`; `schema.prisma:603-612,1142-1146` |
| 5 | The connective script (cold open, intro, transitions, conclusion) as FRAMING blocks that cite claim keys namespaced per story, narrated by the existing VOICE stage | `anthology-episode-script` | new `modules/script/src/episode.ts`; `modules/story/src/evidence.ts:109`; `schema.prisma:265-271` |
| 6 | Illustrated visuals: lit cut-outs that survive the key-out, layered sets, graphic-novel transitions, presenter segments, light and atmosphere effects, brand motion graphics | `lit-illustrated-cutouts`, `layered-illustrated-sets`, `graphic-novel-transitions`, `atmosphere-and-light-effects`, `brand-fonts-and-motion-graphics` (motion graphics) | `packages/providers/src/vision/keyout.ts`, `vision/index.ts:118,139`; `packages/render/src/compositions/stage.tsx:51-71,275,304`, `episode.tsx:36-39`, `motion.tsx:9-92`; `packages/core/src/contracts/render-spec.ts:34,37,306-323`; `modules/animation/src/stage/spec.ts:97` |
| 7 | Each story rendered as its own segment, assembled with FFmpeg (natural chunks and resume, SW-009). Render throughput is measured on the production instance first. | `chunked-resumable-render`, `anthology-segment-assembly`, `measure-render-throughput` | `packages/render/src/render.ts:105-157`, `mix.ts`; `modules/animation/src/stage/spec.ts:68-123`, `job.ts:581-615` |
| 8 | Independent final QA: black-frame, freeze and silence detection; EBU R128 loudness and true peak; A/V and duration checks; scene coverage; a frame review by a model other than the creators'; Gate 2 reject with a recorded reason. The QA job replaces the mock. | `independent-final-qa`, `final-video-qa-checks`, `final-video-deterministic-checks`, `judge-independence`, `gate2-reject-with-reason-and-verdict-check` | `packages/pipeline/src/stages/mock-stages.ts:161`; `packages/render/src/mix.ts:41,402,440,575-576,630,658`; `modules/animation/src/stage/job.ts:355-371`; `modules/judge/src/artifacts.ts:255-280`, `verdict.ts:34-44,113-135`, `publisher.ts:143-164`; `schema.prisma:2311-2328`; `apps/web/src/pages/InboxPage.tsx:62-76` |
| 9 | SRT and VTT captions, stored and uploaded | `subtitle-file-export`, `captions-subtitle-files` | new `packages/render/src/subtitles.ts`; `packages/render/src/compositions/captions.ts:36`; `packages/core/src/enums.ts:560`; `modules/judge/src/youtube.ts:124-127` |
| 10 | Chapters per story, from segment offsets | `anthology-segment-assembly` (chapters) | `modules/judge/src/packaging.ts:106-118`; `modules/animation/src/stage/job.ts:429` |
| 11 | A publishing package with a scheduling proposal | `publishing-metadata-and-scheduling-proposals` | `modules/judge/src/publisher.ts:25-32`; `apps/web/src/components/publish.tsx:10-28`; `schema.prisma:2886-2915` |
| 12 | Long-form Judge: one judgement per section, merged in code, instead of truncated digests; a digest that has to be cut escalates | `long-form-judge-digests`, `judge-digest-truncation-long-form` | `modules/judge/src/artifacts.ts:36,60-63,80,123,136-147,162`, `verdict.ts:170-205` |

## Stage 5: reliability (PLANNED)

| # | Item | Gaps | Files |
|---|---|---|---|
| 1 | The render on the main status path: RENDERING, QA, APPROVED and PUBLISHED become reachable; the FINAL_VIDEO approval is linked to the animation render; the legacy Render, Timeline and QaReport tables are re-pointed or dropped | `main-path-ends-at-storyboard-approved`, `phase-machine-dead-end`, `legacy-render-models`, `legacy-qa-publish-dead-paths` | `packages/core/src/pipeline.ts:131-188,323-341`; `apps/api/src/container.ts:67-86,174-201`; `packages/pipeline/src/stages/mock-stages.ts:142-180`; `schema.prisma:791,2259-2328` |
| 2 | Autopilot: a startup and periodic sweep, a Postgres advisory lock per project, an IDEA case, nudges after retries, an honest `state()` | `autopilot-durable-resume` | `modules/judge/src/autopilot.ts:153-173,180-247,660`; `apps/api/src/server.ts:42`, `worker.ts:24`, `routes/jobs.ts:19-26` |
| 3 | Render idempotency and resume per segment; the SUCCEEDED write checks the lock | `render-idempotency-and-segmented-resume` | `modules/animation/src/stage/job.ts:153-169,434-442,581-615` |
| 4 | A reproducibility manifest (guide version, cast asset map, music placement, toolchain versions), append-only cast revisions, and a reproduce route | `render-reproducibility-manifest`, `reproducible-render-inputs` | `schema.prisma:2664-2703`; `packages/core/src/contracts/animation.ts:141-185`; `modules/animation/src/stage/job.ts:254-270,396,415,830-852`, `cast/service.ts:195-322`; `apps/api/src/routes/animation.ts` |
| 5 | Publisher: crash recovery and a resumable, streamed upload; PUBLISHED only after YouTube finishes processing; the publisher and ideas loops also run in the worker | `publisher-recovery`, `publisher-robustness-and-verification`, `split-deploy-loops` | `modules/judge/src/publisher.ts:143-245`, `youtube.ts:99-121`; `apps/api/src/server.ts:42-46`, `worker.ts:24` |
| 6 | Cost attribution by channel and by stage; monthly caps per channel and for the server; production time | `cost-attribution-and-caps`, `cost-attribution-and-reporting`, `production-time-metrics` | `schema.prisma:829-877,2383-2413`; `packages/pipeline/src/context.ts:105-184`; `modules/animation/src/ledger.ts:17-67`; `modules/judge/src/ideas.ts:248`, `budget.ts:12,59-63`; `apps/api/src/views.ts:107-142` |
| 7 | Atomic commissioning, and stale idea batches reaped at startup | `ideas-commission-atomic` | `modules/judge/src/ideas.ts:218-221,328-361,375`, `scheduler.ts:30-61` |
| 8 | A handler lock guard (`ctx.assertLockHeld`) on stage final writes and checkpoint saves | `handler-lock-guard` | `packages/pipeline/src/context.ts`; `modules/story/src/checkpoint.ts:86-93`; `modules/animation/src/stage/job.ts:434-442` |
| 9 | Streaming media IO: multipart put, ranged get, the media route served through signed URLs | `streaming-media-io` | `packages/providers/src/s3/s3.ts:163-177,225`; `apps/api/src/media.ts:9-17`, `routes/animation.ts:337-347` |
| 10 | Fix the known bugs ([KNOWN_ISSUES.md](KNOWN_ISSUES.md)) | `critical-fact-issue-cleared-by-any-edit`, `fact-check-not-required`, `animation-judge-unreachable-default-config`, `mock-mode-reporting`, `silent-fallbacks`, `dashboard-publications-and-runtime`, `env-docs-drift` | see KNOWN_ISSUES.md |
| 11 | CI: typecheck, unit tests, both builds, integration tests on postgres:16. Ask the owner first if GitHub Actions minutes beyond the free allowance would be billed (mandate §2). | `no-ci`, `integration-tests-qa-publish` | new `.github/workflows/ci.yml`; `vitest.config.ts`; `packages/render/src/render.int.test.ts:19` |

## Stage 6: the second-channel architecture test (PLANNED)

History & Economics already differs from Say What? in style (cut-out cartoon),
voice (the house voice) and format (an 8–15 min single film). The test adds a
channel-isolation integration test with a synthetic third channel. It checks
that each channel's resolved configuration, voice, visual profile, render
style, cast, music, built prompts, thumbnail tokens and YouTube metadata are
its own, and that editing one channel's guide changes nothing in another
channel or in pinned productions.

- Gap: `channel-isolation-integration-test`.
- File: new `apps/api/src/channel-isolation.int.test.ts`.

## Owner inputs pending (approval boundary, mandate §2)

| Input | Blocks | Notes |
|---|---|---|
| ~~The approved ElevenLabs voice~~ | — | **Supplied 2026-12-03:** Jarnathan (`c6SfcYrb2t09NHXiT80T`). The Stage 3 seed binds it through Say What?'s own voice profile family (SW-011) |
| The episode budget | Any live episode; the per-video cap ($15) is below one story's estimate | **Chosen 2026-12-03: a three-story pilot first** (design §5.7), five-story episodes after it. ESTIMATE in US dollars (design §11.3): pilot ≈ $45 expected, cap ≈ $66; five stories ≈ $69–76. The owner confirmed the AUD equivalent (≈ A$65 expected, cap ≈ A$95, at ≈ 1.45 AUD per USD) |
| The separate branding document | Completing the brand profile in Stage 3 | Not in the uploads |
| The YouTube OAuth client | Publishing | The consent screen must be in production; redirect URI `<dashboard>/api/oauth/youtube/callback`; the YouTube channel must be verified to upload videos longer than 15 minutes |
| ~~Visual approval of the mascot master~~ | — | **Approved 2026-12-03** with every listed approximation (SW-013) |

## Audit gaps not yet placed (outside M1's critical path)

| Gap | Severity/effort | Note |
|---|---|---|
| `voice-audio-qa` | high/M | Transcription, loudness and clipping checks on each take |
| `pronunciation-autonomy` | high/M | Today every detected name escalates to the owner under the autopilot |
| `evidence-staleness-reevaluation` | medium/M | An approved script is not marked stale when its dossier changes |
| `profile-accent-processing-loudness` | medium/M | Voice profile fields from mandate §9 |
| `source-reliability-enforcement` | medium/S | Recorded reliability does not affect verdicts |
| `research-send-back-path` | medium/S | Research can only pass or escalate (KI-06) |
| `coherence-review-unavailable` | medium/S | KI-11 |
| `discovery-evidence-probe-and-coverage` | medium/M | Ideas come from the model's own recall |
| `script-originality-check` | medium/S | Only title overlap is checked |
| `sfx-ambience-bus` | medium/M | No sound effects or ambience |
| `asset-rights-provenance` (beyond brand assets) | medium/M | Rights fields on generated cast |
| `analytics-ingestion-missing` | medium/L | After the first live upload (mandate §13, §18) |
| `generated-music-wiring` | low/S | Wire it, or remove the dead path |
| `dashboard-bundle-size` | low/S | Mandate §18: dashboards wait until production works |
