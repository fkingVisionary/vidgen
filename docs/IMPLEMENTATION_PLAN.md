# Implementation plan: Say What? on the platform

Last updated: 2026-12-11 04:13 (UTC): KI-767 fixed and LIVE at `e152eea`, deployed 04:11 UTC (people drawn from one drawing keep their own spots, poses and facing at a cut within one place; the spacing moves no one standing there for a newcomer's air; render 4: 138 continuity faults to 20); KI-768 open. Before that, 2026-12-11 03:16 (UTC): KI-760 fixed and LIVE at `247c698`, deployed 03:14 UTC (the narrator's presenter beats move no one at a cut within one place: the scenes are built again with each beat's room kept clear through its visit to the place); KI-765 and KI-766 open. Before that, 2026-12-11 02:35 (UTC): KI-761 to KI-764 fixed and KI-760 narrowed, LIVE at `9e368ee` (deployed 02:34 UTC while nothing rendered) (a cut within one place keeps the picture and its people as they were: the narrator's corner, the opening frames, poses, sizes and room for later poses). Before that, 2026-12-11 01:10 (UTC): KI-740 and KI-736 LIVE at `89459db` (deployed 00:59 UTC while nothing rendered) (no one vanishes, moves or turns round at a straight cut within one place; a 'continuity' check, information only). Before that, 2026-12-10 23:26 (UTC): KI-735 LIVE at `fb34f52` (deployed 23:26 UTC while nothing rendered) (a person's head kept in place through a change of pose). Before that, 22:50 (UTC): KI-743 LIVE at `76f35e8` (deployed 22:48 UTC while nothing rendered) (the sets' lines kept off the narrator in staging; KI-759 open). Before that, 21:35 (UTC): KI-739 LIVE at `0c3448d` (deployed 21:26 UTC while nothing rendered; no migration, the seed left the guide versions as they were, the media self-test passed) (nothing the story needs seen under the burned captions). Before that, 20:05 (UTC): KI-757 and KI-758 LIVE at `c31848e` (deployed 19:59 UTC). Before that, 19:30 (UTC): KI-756 LIVE at `77de7b3` (deployed 18:42 UTC; the narrator's corner actions kept off the cuts of the picture); KI-757 and KI-758 open from round 10 of story 1's cut. Before that, 2026-12-10, KI-756 built on staging; the rows below carry each step's own date. Before that, 2026-12-04, at `3c5adba` (Stage 4's A1 to A4, A4b, A5a, A6 and B1 to B6, LOOK2 and dashboard
S1 to S4 merged; LOOK3, PRES-1 and the YouTube client alias merged at `e361283`; A5b1 in its fix round; PRES-2, S5 and S11 building). First written after the Stage 1 audit at HEAD `fe2d081`.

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
  - A3 built the gate (merged): the Judge scores a
    researched story on its episode's commissioning and fills the rights
    screen, with no verdict; code decides with integer floors, fatal levels
    and hard failures (`decideCommission`), and writes REJECT only there.
    The Autopilot (A6) and the Director (A5b) act on it.
  - A6 built the Autopilot's side (merged at `4c8c910`): it acts
    on the commission record's outcome, never its band or the model's words;
    ACCEPTED approves the story's research as the Judge, MORE_RESEARCH is the
    one further round (the decision's brief joins the project's editorial
    brief), RESERVE and REJECTED archive the project once.
- **#8:** research is still not a budget-checked step (KI-61).
  - A3 made RESEARCH a budget-checked `PaidStep` with an estimate
    (`researchEstimateUsd`). The estimate is unmeasured (KI-102).
  - A6 calls it: a COMMISSION send-back's further research round is checked
    against the story's cap in its episode (plus its grants) before anything
    is changed. A film's research is still not checked (KI-61).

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
  library default are unchanged. The look: at guide v1, the
  illustrated-documentary visual profile, named in the profile (KI-54);
  since LOOK2, the cut-out cartoon as guide v2 (SW-021).

| # | Item | Gaps | Files |
|---|---|---|---|
| 1 | Say What? seed: `say-what`, identity, the anthology format, commissioning weights 20/20/20/15/15/10 with bands at 8.5/7.5, the illustrated look, dramatic lighting, presenter-only presence, the palette and fonts, voice `requireExplicit`, 25–36 min. A unit test keeps the seed in line with the channel bible. | `say-what-channel-seed`, `say-what-bible-unbacked` | `modules/animation/src/channel/seed.ts:26-66` (or `modules/channel`); `apps/api/src/seed.ts:30-34`; `docs/channels/SAY_WHAT.md` |
| 2 | Brand asset registry: MediaAsset accepts svg and ttf (asset kinds VECTOR and FONT: both values already exist since anthology A1, which added them unread); each asset has a role, version, licence and source | `brand-asset-registry`, `asset-rights-provenance` (brand assets) | `schema.prisma:341-353,880-925`; `modules/animation/src/assets.ts:14`, `cast/anchors.ts` |
| 3 | Brand fonts (Bebas Neue, Montserrat, with OFL.txt) in the Docker image and in Remotion, plus a startup check that they are installed | `brand-fonts-and-motion-graphics` (fonts) | `Dockerfile:48`; `packages/core/src/contracts/render-spec.ts:149,167`; `packages/render/src/compositions/`; `modules/judge/src/packaging.ts:187` |
| 4 | Import the mascot master. The vector master (SVG, six expressions, views, poses, logo set) is in `brand/say-what/`, approved by the owner on 2026-12-03 (SW-013). Still needed: a cast import path, a presenter role and new pose keys. | `canonical-mascot-import` | `modules/animation/src/cast/service.ts:156-330`; `schema.prisma:2501,2503`; `packages/core/src/contracts/cast.ts:28`; `apps/api/src/routes/animation.ts:232` |
| 5 | **DONE in Stage 4 B3 (merged `36a6a6c`).** A React SVG presenter rig in Remotion: expressions, lip-flap from word timings, body motion. A visual regression test per expression. Built: the rig (nods, antenna sway, breathing, face swaps with a cross-fade, the mouth track, pose dissolves), the presenter and clip templates, the lower third and the logo sting, with golden-still tests. The talking mouths it uses are approved (SW-014, 2026-12-03): skeptical closes to a short flat line; at rest every face is its canonical file, tested at 1080p; the mouth talks with restraint and follows the narration's word and character timings when it has them (`packages/render/src/mouth.ts`). | `mascot-presenter-rig` | new `packages/render/src/compositions/presenter.tsx`; `packages/core/src/contracts/render-spec.ts:329-351`; `packages/render/src/compositions/stage-motion.ts:129-133`; `modules/animation/src/stage/plan.ts:65-73` |
| 6 | A brand thumbnail profile: mascot layouts, variants, and a check that the video pays off the title and thumbnail, against the approved claims (SW-005) | `thumbnail-profile`, `brand-thumbnail-system`, `packaging-brand-variants-and-qa`, `title-exaggeration-check` | `modules/judge/src/packaging.ts:26-47,157-191,324-337`, `rubrics.ts` (new PACKAGING gate), `artifacts.ts:65-84` |

## Stage 4: the anthology (IN PROGRESS: A1 to A4, A4b, A5a, A5b1, A6 and B1 to B6 merged; A5b2 and A5b3 LIVE on production 2026-12-05; the routes live in V3; Gate 2's screen in V5; J planned)

The design is [design/ANTHOLOGY_EPISODES.md](design/ANTHOLOGY_EPISODES.md)
(v2, revised after an adversarial critique; its Appendix A answers each
point). It is built as the work packages in its §12.1: A1–A7 (the control
plane: schema, the frame path, commissioning, pitch, the EpisodeDirector, the
Autopilot, the API) and B1–B6 (the media plane: FFmpeg, streamed storage, the
presenter rig, the episode script, assembly and QA, packaging), then the
end-to-end test J. Everything stays behind `EPISODES_ENABLED` (default
false; off on production), and single films are unchanged.

Where each package stands:

| Package | Status | What it is |
|---|---|---|
| A1, A2, A3, A4 | DONE | Schema and contracts; the frame project path; the commissioning core; the themed pitch, the guard and Gate 1 |
| A4b | DONE (`2704fd4`) | The guard hardened (SW-018), the owner's brief on a pitch (SW-017), stories put first at Gate 1 (SW-023) |
| A5a | DONE (`26fc79e`) | The Director's foundations: running order, runtime rules, episode budget, cost report |
| A5b1 | DONE (`c0b7e3a`, live with `c6956ca`) | The EpisodeDirector's skeleton: its lease and sweep, one job per step, commissioning by rank under the budget, the decision ledger, replacements, holds and resume; it drives an episode from Gate 1 to ORDERING. After review: auto-pitch off by default (`EPISODES_AUTOPITCH`), an escalated commission held for the owner, a story rewound by hand held visibly. The owner's request is binding: a `topic`, `named` stories (checked, pinned first, or asked about) and any story count from 3 to the format's maximum (6), with the length and cap scaled |
| A5b2 | DONE (live 2026-12-05, `65c5bbc`) | Ordering, narrating, producing: the running order and its judgement, the runtime checkpoints, the narration release, the story and frame lanes, the frame render |
| A5b3 | DONE (live 2026-12-05, `0fd455d`; the e2e walks the pilot from its pitch to PUBLISHED on mocks) | Assembling, QA, awaiting Gate 2: cuts, QA re-runs, packaging, the final verdict, Gate 2's reject path, the cost report frozen at publication |
| A6 | DONE (`4c8c910`) | The Autopilot's episode rules |
| A7 | SPLIT into the journey packages | The pitch, Gate 1, resume and read routes and the Needs-you cards are V3; the episode on the board and its page V4; Gate 2 V5; the step-in cards V6 |
| B1, B2, B3, B4 | DONE | FFmpeg primitives, streamed storage, the presenter rig, the episode script writer |
| B5 | DONE (`fcca74d`) | Episode media: the member variant, the connective segments, assembly, QA |
| B6 | DONE (`7df8f45`) | Episode packaging and publishing behind Gate 2 |
| J | PLANNED | The end-to-end test, on mock providers |
| The pilot | PLANNED, after J | Three stories under "fixes that backfired" (SW-017): the Hanoi rat bounty (1902), Diocletian's price edict (301 AD), the Kipper- und Wipperzeit (1620s) |

The design changes three items below: captions are sidecar SRT/VTT files only
(nothing burned in, no caption upload for now, #9); the final Judge reads the
connective script and per-story summaries rather than every transcript (#12);
and the story renders inside an episode are a member variant with no title
card and no captions (#7). SW-021 changes #6: Say What?'s look is the
cut-out cartoon, not lit, illustrated cut-outs (see *Say What?'s look*,
below).

A4 builds #2's themed pitch and resurfacing guard (`modules/judge/src/episodes/`):
the `EPISODE_PITCH` job, the theme guard, Gate 1's service methods (`pitch`,
`ensurePitched`, `decide` with strikes) and channel isolation. Single-film
ideas keep their title check (KI-77). A4b hardened the guard: an owner's
strike is the owner's to lift, and only a new, dated source about the story
lifts a rejection (KI-140 to KI-149 are its limits). The owner's brief
(10–2000 characters) names stories to consider first and changes no rule.
At Gate 1 the owner may name the stories to tell first
(`EpisodeDecisionInput.first`).

A5a builds the Director's pure rules (design §5, §11.2) in
`modules/judge/src/episodes/`: `running-order.ts` (opener, closer, pairs kept
apart, eras spread; the reading of a Judge's proposed order), `runtime.ts`
(the estimated and measured checks, TIGHTEN, DROP, ESCALATE, the runtime
floor), `budget.ts` (the committed-cost budget, grants, REOPEN, the $6 frame
reserve) and `costs.ts` (the cost report, frozen once an episode is
published). The Autopilot reads its grants and runtime floor from them; the
Director (A5b) is their main caller.

B5 is the media side of items 7–10: the member variant, the connective
segments (`EPISODE_FRAME_RENDER`), the assembly with chapters and SRT/VTT
files (`EPISODE_ASSEMBLE`) and the final QA job (`EPISODE_QA`), in
`modules/episode-media`. Uploading the captions, Gate 2's reject, the
Director's orchestration and the container wiring are A5b's and A7's.

B6 covers #10 and #11 for episodes: `Packager.packageEpisode` (chapters
from the cut, a transition folded into the next story; the package with a
proposed date) and `Publisher.approveEpisode` with the streamed upload of
the master (SW-022). Stage 5 #5's chunked, resumable upload is still to do
(KI-110): until then an interrupted episode upload, or one that gets no
video id after the whole master was sent, is failed for the owner, never
resumed or sent twice by itself, and the cut is approved again only with
the owner's word that the channel holds no copy (`checkedNoCopy`). Asking
the platform for that instead of the owner belongs to the same item.
`withdrawEpisodePublication` is the service check the Gate 2 rejection
(A5b3) calls. A column for what Gate 2 approved (KI-113) and the same
handling for a film's upload (KI-114) belong to the same stage.

A6 builds the Autopilot's episode rules (`modules/judge/src/autopilot.ts`,
design §6.4): the project lease, `gateOf` and `APPROVAL_GATE_OF`, the
COMMISSION gate, a member's holds, the runtime floor (`belowFloor`), a
member's cap with its grants, one story render per episode at a time, the
story segment, escalation codes and the stronger escalation dedupe; the
pronunciation pass (`modules/judge/src/pronunciation.ts`, §6.6); and the
story-script lint and prompt paragraph (`modules/script/src/rules.ts`,
`prompts.ts`, §6.3). A single film's actions are frozen in
`apps/api/src/__snapshots__/autopilot-film/`. KI-120 is fixed. Open: KI-121
to KI-129. After the merge, `3c5adba` fixed a race: a rewind between the
Autopilot's look and its start raised a false "could not start"; the
Autopilot now reads the status again and escalates nothing if it moved.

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

## Say What?'s look (DONE: the third live bench run passed)

The owner chose the jovial cut-out cartoon of the old channel's test render
(SW-021), after the first live look test failed on a realistic look.

| Package | Status | What it is |
|---|---|---|
| LOOK2 | DONE (`8a25860`) | The cartoon look as Say What?'s guide v2, with its two anchors used for style only (a set is asked for as its own place and checked for it); poses, pops and the insert card; never a blank frame; lone objects that land at their size |
| LOOK3 | DONE (`fc6b9b3`, live with `e361283`) | The faults of the cartoon look's second live bench run (7, 8, 6, 5 and 5 against a bar of 6): chunky limbs, crops at the frame's edge, the night and dusk tints, a floating drum, a thought bubble with no thinker, and small drawing defects (such as two pupils in one eye) caught and painted again automatically (SW-025) |
| Third bench run | DONE: passed, 6, 8, 6, 7 and 6 against 6 (run `20261204T231729Z-7cadc9`, $0.10) | Live, on production's look bench, inside its cost cap |

## The narrator on screen (IN PROGRESS: PRES-1 to PRES-4 done, all dormant; PRES-5 and PRES-6 next)

The owner wants the presenter on screen most of the time (SW-024). Full-frame
presenter segments stay as they are; in story scenes he becomes a small
cut-out narrator in a corner, talking with the narration and reacting with
the approved faces. It is code and approved vectors only, with no paid call.
It stays off until a channel's profile turns it on, so other channels do not
change. The defaults for the design's nine questions are SW-027. Today he is
on screen 0% of a single film and about 8% of an anthology episode.

Order: PRES-1, then PRES-2 and PRES-4 side by side, PRES-3 (after LOOK3),
PRES-5, and PRES-6 last.

| Package | Status | What it is |
|---|---|---|
| PRES-1 | DONE (`6df1db8`) | Core contracts: the profile's narrator setting, the narrator spec, his corner and coverage, the report fields. Nothing draws him yet |
| PRES-2 | DONE (`2053732`) | The renderer: the narrator overlay and caption insets |
| PRES-3 | DONE (`d6a081d`, in staging) | The animation planner: his windows on screen, step-asides, reactions, the stage kept clear of his corner |
| PRES-4 | DONE (`16515b3`, live with `c6956ca`) | The Judge: rubrics and pre-checks that know he is there |
| PRES-5 | PLANNED | Episode media: the cold open with the corner narrator, QA of his coverage (behind `EPISODES_ENABLED`) |
| PRES-6 | PLANNED, last | The switch-on: Say What?'s profile and a new guide version; unpublished Say What? stories rendered again (CPU only) |

## The studio dashboard (IN PROGRESS: waves 1 and 2 done; the video journey next)

The design is [design/STUDIO_DASHBOARD_AND_CHANNELS.md](design/STUDIO_DASHBOARD_AND_CHANNELS.md)
(SW-019); its §9 lists the work packages.

| Package | Status | What it is |
|---|---|---|
| S1 | DONE (`991c427`) | Say What?'s brand on the channel page |
| S2 | DONE (`eda1ecf`) | Channel lifecycle: pause, archive, fold into, bring back; archive a film |
| S3 | DONE (`49a0eec`) | The progress model and its three routes |
| S4 | DONE (`47538f2`) | The phone shell: five tabs, the Making board, the step strip (KI-95 closed) |
| S5 | DONE (`bd75fc2`) | Needs-you: Home is one card per thing that needs the owner, the badge counts the cards, Retry asks before it spends; the Activity feed |
| S6 | PLANNED | The story bank and the pitch form with the owner's brief; lift a strike |
| S7 | PLANNED | The episode page (shares files with A7) |
| S8 | PLANNED | Gate 2 and the Published view |
| S9 | PLANNED | Stops and holds: studio stop, production hold, cancel |
| S10 | PLANNED | Money: spend by channel and day, limits, grants |
| S11 | DONE (`4b88f28`) | Media a phone can play: ranged media, the phone player |
| S12, S13 | PLANNED | the fold as a recorded flow (it was done by hand on production, SW-026); the channel-isolation test (Stage 6) |

## The video journey (IN PROGRESS: V1, PITCH-1 and V3 done and live; V5 next)

The owner found the system overwhelming and approved one start-to-finish path for every video (SW-028): New
video, one page per video with a six-step rail (Stories, Research, Writing, Voice, Pictures, Finish, then Out),
one card per question, Watch and approve. The design note and its mockups are in the lead's working notes; the
packages:

| Package | Status | What it is |
|---|---|---|
| V1 | DONE (`6cec2c0`) | One vocabulary: the six steps from the sixteen, the "now" sentence, a thumbnail per card, about A$ beside every US-dollar amount (`DISPLAY_FX_RATE`) |
| V3 | DONE (live 2026-12-05, `16377cc`; the before-Start autonomy warning `b966229`) | New video: choose the story count (3-6), the length, a topic and the exact stories; Find stories; pick and Start (= Gate 1); the episode's page, its card on Making and Home, Needs-you cards for "ready to pick" and holds; the episode routes |
| V4 | DONE (live 2026-12-05, `d280da7`) | The episode on the board and its page in full: the now line, needs-you, the step rail, a lane per story with its steps, spend and player, the presenter's parts, the running order, runtime against the window, cost against the cap, refreshing; and KI-377 (an episode's story is never offered or accepted as a single film) |
| V2 | PLANNED | The video page for single films |
| V5 | DONE (live 2026-12-05) | Watch and approve, and Out (episodes with A5b3) |
| SAMPLE-1 | DONE (live 2026-12-05, `65c5bbc`) | A 30-second sample of a channel's look and voice from its page, through the real story render; cap $3 by default |
| SFX-1 | DONE (live 2026-12-05, `60d572e`) | Subtle sound effects in a channel's story mix (SW-030, docs/design/SOUND_EFFECTS.md); on for Say What? as guide v5 |
| TOPICS-1 | DONE (live 2026-12-05) | Topic ideas generated per channel from its profile, stored, in a dropdown under "What's it about?" on New video; "Fresh ideas" makes a new set |
| SCENE-1 | DONE (live 2026-12-05, `7438239`) | The owner's notes on the first sample (SW-031, guide v6): people in every story shot, no floating words, grounded props, a living, larger narrator partly off the edge, livelier lip-sync, clean captions; checks 'people', 'no-pops' and 'props-grounded' send a shot back to restage and show in the render's checks |
| SCENE-2 | DONE (live 2026-12-05, `056d573`) | The pilot looks like the sample (SW-032): the voice's character times in every Say What? render, the lively mouth in the cold open and presenter, one narrator size across the episode, the ABSENCE rule with onlookers, and the Judge sending a still-failing staging check back once and then asking the owner |
| PILOT-DRY | DONE (live 2026-12-05, `e85d788`) | The pilot rehearsed on mocks through the real app, from Find stories to Gate 2 and a refused Approve; six silent stalls fixed (a story's escalation, names, KI-360's staging hold with Keep, a story over its share with Give more, the next render not starting, the stall's wording), Approve refused without a publishing client, episode captions with punctuation; `scripts/rehearsal/` (KI-365 to KI-372 open) |
| PILOT-FIX | DONE (live 2026-12-05, `ea4d237`) | Ready for pilot day: Resume at the level before the pause by the owner's choice (KI-365), the paused or L0 channel said on the episode page (KI-366), the expected cost before Start and committed and expected during the run (KI-278), Stop this episode (KI-367), a failed step named without its raw error (KI-369), the frame render's concurrency (KI-300), no-client publishing failing in plain words (KI-371) |
| PILOT-FIX-2 | DONE (live with this merge) | The pass's proposal, sureness and "Use this" beside each name left for the owner (KI-370), no retry for a stopped episode's job (KI-381), no music flagged without music (KI-380), Gate 2's failed upload in plain words (KI-383), QA's warning on captions that end no sentence |
| NARR-1 | DONE (LIVE at `5c99183`, 2026-12-05 22:41 UTC) | The narrator changes his face by a blink cut and his pose by a squash and a hard swap, never a fade (SW-034); the frame look's digest recorded over them |
| SOUND-2 | DONE (LIVE at `5c99183`, 2026-12-05 22:41 UTC) | More sound-effect flair for Say What? (whooshes, impacts and pops in the narrator's pauses, louder but never over a word), given to production's channel by the seed as guide v7; a refused Emporium download said in plain words; a music upload from a phone with the Emporium pick list |
| TITLE-1 | DONE (LIVE at `5c99183`, 2026-12-05 22:41 UTC) | The title flash (docs/design/TITLE_FLASH.md): the episode's title animates in word by word as the narrator reads it, with whooshes, impacts and a sting, and a cast from the episode's stories runs off; drawn by the frame render (`episode-frame.5`); a preview on the Sample page. INTEG-2 fixed a slam that covered the line above |
| INTRO-1 | DONE (LIVE at `5c99183`, 2026-12-05 22:41 UTC) | Say What?'s opening (SW-033): a 3-5 s title flash that reads the episode's title, then a 15-25 s intro that spoils no story; the script writer opens on the title, and the episode is published under it; an episode keeps the opening of the guide version it was pitched on (KI-386 to KI-391 open) |
| INTEG-2 | DONE (LIVE at `5c99183`, 2026-12-05 22:41 UTC) | The four merged and verified together. The seed gives production's Say What? channel the opening once, as the version after the flair's (production at v6: the flair as v7, the opening as v8; KI-387 fixed); INTRO-1's unfinished production test finished; the title flash's slam kept clear of the line above and inside the frame |
| THUMB-1 | DONE (LIVE at `5c99183`, 2026-12-05 22:41 UTC) | Two thumbnail styles over one painted scene per episode package (SW-035, docs/design/THUMBNAILS.md): banner-scene (the owner's drafts, Say What?'s default) and big-reaction (the head huge, a topic costume, no side figures by the owner's call); eight costumes awaiting the owner's approval; the Packager's words per layout (prompt 1.2); a seed step gives Say What? the layouts once; Gate 2 names each style and its words; a thumbnail preview on the Sample page ($0.30) |
| SOUND-3 | DONE (LIVE at `5c99183`, 2026-12-05 22:41 UTC) | Sound effects that mean something, quietly under the talking (SW-030 amended, docs/design/SOUND_EFFECTS.md "Meaning and levels"): each effect carries its cue and is kept only if its shot says or shows it; a whoosh only on a cut to a new place or time, a thump only on the twist, no pops; spots under the words 20 dB under the voice, in a pause 16, beds 26 / 18; Say What?'s v7 changed in place; a Sound preview on the Sample page (real sounds, the cue list, $0.50 cap). Levels as heard: spot effects take no duck under the voice, beds keep it, every figure measured after it (KI-420 fixed). KI-420 to KI-425 |
| ERA-1 | DONE (LIVE 2026-12-06, the deploy of staging `02a6cef`) | Story eras (SW-036, docs/design/ERA_MIX.md): the audit of what leaned Say What? to the past, then a setting every channel has (any / history only / modern only, an optional span of years, the modern line and the modern share), chosen when a channel is made and on the channel page. Say What? is any: topic ideas labelled with their era in the dropdown, spread at most 60% either side of the last 50 years (a deterministic check, one re-ask, then evened); era-neutral topic, pitch, commissioning, ideas and research prompts with the same evidence for a recent story; figures of the story's own time and place and sound examples modern and old. One guide version from the seed (`withEraMix`); channels without the setting, the pilot and the approved look unchanged. KI-430 to KI-438 |
| COSTUME-2 | DONE (LIVE 2026-12-06, the deploy of staging `02a6cef`) | The owner's approval of THUMB-1's eight costumes recorded in code and applied by the seed (SW-035's amendment), and approving made findable ("Costumes waiting for your OK (n)", Approve / Remove / Approve all on the Brand section, a "Needs you" card: KI-440). Every episode's big-reaction costume designed for its theme and setting (docs/design/THUMBNAILS.md "Costumes: generated per episode"): about three candidates per designer (drawn SVG, the default; or an image edit with an identity check), the code's checks, a vision Judge on a written rubric, one improvement round, the best above the bar or the library's fallback; $0.40 a package, priced before each call and on the ledger; the Packager's prompt 1.3. Twelve more hand-made pieces (twenty in all: the examples and the fallback); the Costume preview on the Sample page ($0.60); the thumbnail preview wears designed pieces. KI-441 to KI-448 |
| RESUME-1 | DONE (LIVE 2026-12-06, the deploy of staging `02a6cef`) | A render resumes where it stopped (KI-23, SW-038, [design](design/RENDER_RESUME.md)): a story render's silent picture is drawn in chunks of about 60 s cut at scene starts, keyed by the drawing code, the spec they show and the files they name, kept across attempts and checked whole before reuse; a shutdown stops the worker first and abandons only the chunk in hand; a look re-stage re-renders only the chunks that changed; the frame render resumes at its next part; the episode's progress says "resumed at scene 7 of 12 after a restart". A video up to 90 s, the sample and the goldens render exactly as before |
| LABEL-1 | DONE (LIVE 2026-12-06, the deploy of staging `02a6cef`) | No corner tag on Say What?, and a figure's face and clothes agree (SW-039). A channel setting `visual.honestyLabels` (tag, the default, or spoken): on a spoken channel no "A later tale", "Reconstruction" or fiction label is drawn on a stage scene, and the storyboard rules LABELLED_LEGEND, UNCERTAINTY_MARKED and FICTION_LABEL_MISSING check by code that the whole sentences over the shot carry the hedge (`spoken.ts`, with its test list; no hedge, the failure stands); the script, storyboard and look-judge prompts say so behind their gates; a drawn document keeps "Illustration". Say What? gets it from one seed version (`withSpokenLabels`, after the era mix); tag channels, earlier guide versions and every golden unchanged. A group's members stay the group where the anchors are style only: each a man or a woman as the group's words or clothes say (alternating where open), the same garments in another shade, face, build, age and hair varied, facial hair only on a man; the art director is told so; the cast QA's new offBrief check (QA 1.6) fails clothes that are not the brief's and a face at odds with the clothes. KI-450 to KI-459 |
| CAPS-1 | DONE (LIVE 2026-12-06, the deploy of staging `02a6cef`) | One caption look, readable on a phone (SW-041): defined once in the channel profile (`visual.captionLook`: Montserrat ExtraBold at 8.6% of the height, white with the spoken words brand yellow, thick dark outline and hard shadow, no box, two lines of 17 characters in one fixed band x 25-75%, baseline 89%, clear of the narrator's corner); drawn by the renderer for films and the sample, and burned over the whole episode once at assembly with libass from an ASS file (sidecar SRT and VTT kept; a donor cut or QA report reused only when burned the same; a title-flash cold open not captioned; lower thirds lifted above the band); `previewStoryCaptions` and `storyCaptionPreviewAsset` (stored once per render and look, on demand) for one story; a seed step gives Say What? the look once (`withCaptionLook`); every other channel unchanged. Before/after contact sheets at 1920x1080, an upright phone and landscape full screen. KI-520 to KI-525 |
| V6 | PLANNED | Step-in cards on the page (pronunciations, over the cap, swap a story) |
| V7 | PLANNED | Tidy the old paths |
| LEARN | PLANNED | The learning loop: every owner decision recorded with the Judge's verdict at the time and an optional one-tap reason; the Judge's agreement with the owner and rubric versions the owner approves; suggested rule changes and examples for the script, storyboard and choreographer; YouTube analytics from episode 2. Four phases, capture first, right after the pilot ([design/LEARNING_LOOP.md](design/LEARNING_LOOP.md)) |
| SHORTS | PLANNED (designed) | SHORTS: designed. Six Shorts an episode from the stories' own moments: approved sentences lifted and re-voiced, a true 1080×1920 re-render of the story's staging, approved at Gate 2 with the episode, one a day once it is public, the Related video link set by the owner from a checklist; five packages SH-1 to SH-5 ([design/SHORTS.md](design/SHORTS.md)) |
| LEARN-0 | DONE (LIVE 2026-12-06, the deploy of staging `02a6cef`) | The learning loop's capture (Phase 0, [design/LEARNING_LOOP.md](design/LEARNING_LOOP.md) §3, SW-037). Every owner decision is recorded in `owner_decisions` with the Judge's verdict at the time and the agreement computed by code. A reconciler backfills the pilot's decisions and runs nightly. The one-tap "Why?" row is at Gate 1, Gate 2 and the sample page. Nothing learns yet. Phases 1 to 3 stay in LEARN |
| PILOT-DRY-2 | DONE (rehearsal on staging `b4d0095`, 2026-12-06) | The pilot rehearsed again end to end on stand-ins through the real app (server, worker, Director, renderer) with ERA-1, LEARN-0, COSTUME-2 and RESUME-1: Fresh ideas with era labels, Find stories with the three pilot stories, Start and the Gate 1 "Why?" row with its record, the names hold, a failed story render, a SIGTERM mid story render and mid frame render (both handed back without using an attempt, said on the page, carried on from the parts kept; the finished story frame-exact at every chunk edge), the costume designed for the episode's thumbnail, Gate 2's package, Approve refused in plain words with no publishing client, then taken, recorded with its "Why?" row and uploaded to a scripted platform. One fix: a hold the Director cleared itself is no longer recorded as the owner's answer (LEARN-0). Open: KI-510 to KI-519 (a failed render that "Go on" never renders again, the title flash failing the final check's part length). The kit learnt the era ideas, the sound cues, the costume answers and a scripted platform (REHEARSAL_PLATFORM) |
| PILOT-SAFE-1 | DONE (LIVE 2026-12-06, the deploy of staging `02a6cef`) | Make one story first (SW-040): chosen at Gate 1's Start, on by default until the channel's first episode reaches Gate 2. Story 1 alone is commissioned; the others wait with nothing spent. Two stops for the owner on the phone: read story 1's script (the Judge's scores and notes, each name playable in the channel's voice, priced in cents) and watch story 1 finished; Looks good / Change this / Make the rest / Fix this / Stop the episode. The answers are owner decisions; a change's words reach the other stories' briefs and may become a channel rule. Migration `20261216080000_pilot_safe`. KI-490 to KI-497 |
| PILOT-FIX-1 | DONE (LIVE 2026-12-06, the deploy of staging `02a6cef`) | PILOT-DRY-2's findings fixed before the pilot. A title flash is held by its whole length in the final check, never by its title read, and never blocks (KI-516). A story whose render failed is rendered again from the episode's hold: "Render “…” again" with its cost, the Autopilot's own render path and budget checks, said plainly on the hold (KI-510); it leaves Needs-you once it is rendered again (KI-511), and one try is not called "trying again" (KI-512). A job handed back at a shutdown keeps its queue place (KI-513); a resumed render's percent counts the parts kept (KI-514); the money set aside is said as the parts' limits (KI-515); an uploaded episode says it is out (KI-519). KI-517 planned (re-voice and re-render only what changed), KI-518 left for the owner (SW-033), KI-560 open |
| COST-1 | DONE (LIVE 2026-12-06, the deploy of staging `02a6cef`) | Where an episode's money goes, from the code ([design/COSTS.md](design/COSTS.md)): every paid call by task, price, tokens, caching, effort and how often; ≈ US$16 a story and ≈ US$88.50 an episode against the design's 12.40 and 69.20, the differences named; the levers that cost less ranked by dollars an episode, each with its quality risk, for the owner. Built only the free win: the choreographer's and the storyboard's repeated system prompts are cached (headers only, no prompt's words changed). KI-500 to KI-509, KI-500 (a story's render refused by its own estimate on production) before the pilot |
| NARR-2 | DONE (LIVE 2026-12-06, the deploy of staging `02a6cef`) | The narrator steps out of his corner as the story asks (SW-042, the owner's option B, [design](design/NARRATOR_MODES.md)): presenter beats on the set-up, the turns and the payoff with the shot staged right of him, pop-up reactions, peeks on hedged lines, and his own small actions (a look, a point, a lean-in, a hop, a shrug, a bob), planned as moments by the narrator planner and drawn by the narrator layer alone; the scene behind him stays still; never a fade. The seed's last step gives production's channel the modes once, as a new guide version. FRAME_RENDER_VERSION `episode-frame.6`. KI-540 to KI-548; NARR-3 for walking, props, a right-facing drawing and portrait |
| PILOT-FIX-3 | DONE (storyboard part LIVE at `8254ef1`; render part LIVE at `32c4a55`, 2026-12-07) | What story 1 of the pilot met. Storyboard: a long story's beats planned a section at a time (KI-594), one tap on the QA tab re-plans every beat with a blocking finding (FIX-1, KI-595), and on a channel that marks in words the narration saying the accounts differ counts as the second version (KI-596). Then: a text field over its length limit clipped instead of failing the call (KI-597), the art director's budget scaled with the shots (KI-598), and a hop given as { at } read like a word id (KI-599) |
| MODERN-1 | DONE (LIVE at `48bb040`, KI-607 at `816718d`; the owner picked Office worker and Office, guide v14, 2026-12-07) | The owner's choice after story 1's render failed (SW-043, KI-437): modern style anchors. The guide's style pack gains `modernAnchors`; a story whose year is in the channel's modern band (era.recentYears, else 50) is drawn with them once picked (`anchorsFor`, `storyAnchors`; the render's saved progress records `+modern-1`). The channel page's "Modern look" block draws 3 people (the character anchor as a style reference) and 3 places (words only) under a US$1 cap, through the cast QA; the owner taps one of each; the pick is a new guide version that stories in progress on the version before move to (`setModernAnchors`, `pickModernAnchors`; routes in `apps/api/src/routes/modern-anchors.ts`). With it: a style-only set's prompt says nobody and no lettering (KI-600), the place check answers for plain backdrops (KI-601) |
| PILOT-FIX-4 | DONE, LIVE at `fce78a2` (2026-12-07) | What story 1's second render showed and the owner's notes on it. Cast: nothing on a person carries words (art direction 1.4; `plainCharacter` drops a lettered clause and keeps the person; `ALONE_AND_BLANK` in the person and pose prompts), a group's member is one person (`memberOf`, `SEVERAL`), a rejected item is painted again when asked in other words (`shouldPaint`'s `askedNow`), and the picture check counts heads, arms, hands, legs and eyes (QA 1.8, `extraParts`). Stage: no text cards where the channel draws no words (`routeOf`'s `cards`) and a transition is a turn in the current scene; a straight-moving prop travels on the floor or a table top or is left out before the render; an object set down keeps its spot in the same place (`keepInPlace`); the stager counts as the narration does (staging-2). KI-608 to KI-614 |
| COST-2 | DONE, LIVE at `fce78a2` (2026-12-07) | Story 1's costs measured ([design/COSTS.md](design/COSTS.md) Part 4: US$43.10, about US$27 made the video, about US$16 repeats). A shot left with nobody because every person it asks for could not be drawn is no longer re-staged (`stage/lost-cast.ts`, KI-616) |
| BATCH-1 | LIVE (`86f71cd`, deployed 2026-12-07 12:14 UTC) | The research reads and the staging through the AI's batch service at half the price (SW-044): a wait of at most 60 minutes, then the rest at the normal price; a resumed job takes its batch's answers by id; the ledger at the batch price; `AI_BATCH=off`. The provider's `batch` service (`AnthropicBatchService`: submit, poll, cancel, results, each answer checked as `generateObject` checks it), `CallMeta.priceFactor` in `priceCall`, `askInBatch` and the sweep of stopped jobs' batches (`packages/pipeline/src/batch.ts`), the research reads (`readInBatch`) and the render's first staging and re-stagings (`stageInBatch`), each sent only when the whole batch fits under the ceiling at the batch price; the render's estimate prices the staging at it. No migration. KI-506 fixed; KI-624 to KI-630 |
| MUSIC-2 | DONE, LIVE at `fce78a2` (2026-12-07; guide v15 on production) | Lud and Schlatt's music under the whole story (SW-045, the owner's words): the Emporium's originals play with its classical pieces (novelty no longer banned, KI-438); one track held through each section, changing only where the section does (`holdPerSection`, `music/cues.ts`); its levels set as heard, with no duck on it: never closer than 18 dB under the voice while he talks and 8 dB in his pauses, the bed about 22 and 14 (`levelsAsHeard`, `musicLevels`); before, the guide's figures never reached the mixer, which set the bed 24 dB under the voice and let the duck take it about 10 dB further (KI-623); a track with no length is never picked; the seed gives production's channel this music as guide v15 and moves the work in progress on v14 to it. A render holds back US$1 of its cap for its sound effects (KI-617). Open: the CC BY credit's link and edit note before Gate 2 (KI-621); hearing a story's new music without a new render (KI-622) |
| BUDGET-1 | LIVE at `3cdbc59` (2026-12-07) | The owner changes an episode's budget (SW-047, KI-637): "Change budget" in the episode page's cost card (`POST /api/episodes/:id/cap`, `EpisodeService.setCap`), in US dollars to the cent between US$1 and US$1000; raised, or lowered as far as what the episode has committed; refused once it is over; an `EPISODE_CAP_CHANGED` event on the frame project, under the Director's own locks; a budget hold is still answered by its "Go on". No migration |
| L0-EP | LIVE at `3cdbc59` (2026-12-07) | At L0 the episode follows the owner's own decisions (SW-046; KI-615, KI-639): a person's research approval commissions a story (ledger row `research-approved:<approvalId>`); story 1 voiced on its page passes Stop 1 (FIRST_PASSED) and an open Stop 1 clears itself; Stop 2 comes on story 1's finished render with the Judge's advice, clears itself while story 1 is made again and comes back on the new render; in PRODUCING an advised render holds for its owner (keep it, or re-plan it). An L0 episode end to end on mocks (`apps/api/src/episode-l0.int.test.ts`) |
| FIX-AT-SOURCE (SW-049) | LIVE at `6f24ec3` (2026-12-07) | The owner's rule after story 1's third render (floating helicopters, an extra arm, see-through boxes): fix each fault at the step that makes it and render the video once. A1: a person is painted alone, its QA (1.9) fails anything else drawn, counts hands arm by arm and looks at a body close-up. A2: approved people are checked again alone before a render uses them, redrawn on the spot or left out. B: the look judge sees stills of every scene before the video; a drawing defect it names is checked on the drawing and redrawn then, failing scenes are re-staged once and only changed scenes looked at again; the video is rendered once (no `render.2`). C: a finished render is never rendered again on its own (the Judge holds it for the owner with what is left), and at the episode's final check a fix that renders a story or the presenter's parts again waits for the owner at Gate 2. New checkpoint versions: story 1's fourth render starts from scratch. KI-670 to KI-674 fixed, KI-675 narrowed, KI-676 to KI-678 open |
| MODEL-1 (drawing model comparison) | LIVE at `06f4913` (2026-12-07) | The owner wants a better drawing model before story 1 is rendered again ("if we are gonna do AI it has to be extremely high quality"). The page "Compare drawing models" (Say What?'s channel page) draws four of story 1's people (one pose each, all using their hands) and two of its places with each candidate model: FLUX.2 [klein] 4B (in use), FLUX 3 Klein, FLUX 3.1 and Seedream 5.5, 40 pictures, the way the library draws them (same words, anchor, references, key-out and drawing check), once each, nothing stored in the library (`modules/animation/src/bench/models.ts`, `CastLibrary.trial`, `apps/api/src/routes/model-trial.ts`). The Runware adapter sends each model only what its page documents and prices each by its own page; estimates count reference images. Started by the owner (up to US$5, about US$3 expected). MODEL-2 (the switch to the owner's pick, the look pass mark at 8, the library drawn again with the new model, the render budget) waits for the owner's pick |
| MODEL-2 (Say What? on Seedream 5.5, look pass mark 8) | LIVE at `39b1fc4` (2026-12-07; guide v16 on production) | The owner chose Seedream 5.5 after MODEL-1 (it passed 10 of 10 of story 1's pictures; the model in use 6) and a higher look bar (SW-050). A once-only seed step (`withDrawingModel`, `SAY_WHAT_MODEL_NOTE`) gives production's channel a guide version naming `bytedance:seedream@5.5` and `lookThreshold` 8 and moves the work in progress to it; a channel the seed makes has both from version 1. Each picture's QA record names its model; an approved picture drawn with another model is drawn again the first time a render asks for it (`CastLibrary.owesModel`, the render's cast step), and one whose redraw fails or cannot be made keeps its approved picture. The estimate prices references (KI-679) and counts the pictures it would draw again (KI-680; story 1: 117 of 206, US$12.12). The render limit (US$12) and the episode budget (US$88) are the owner's to raise before story 1's next render. |
| STAGE-1 (render 4's staging faults) | LIVE at `b15573a` (2026-12-08); STAGE-1b (spacing by real widths, KI-696) LIVE at `61751bf` | Render 4 (Seedream 5.5) fixed the drawings; 102 of 103 scenes still scored under 8 for their staging (KI-689; the owner: "getting closer but still nowhere near"). Fixed in code: the same person twice in a scene (52 of 107 scenes; played by the crew's other member or left out, KI-690), seated, kneeling and crouching poses at the standing height (measured against the base drawing and drawn at their share, KI-691), people lost in the night grade (the cast takes 45% of it, KI-692), sets empty at the cut (KI-693). Checked by drawing render 4's scenes again locally before and after. Next: places drawn at a person's scale (KI-694), people facing what they act on (KI-695), spacing by real widths (KI-696), held objects; the drawing step's progress, batch wait and parallel drawing (KI-684, KI-686, KI-687). A look bench run (cents, started by the owner) tests the staging before another render (about US$20) |
| CUT-1 and CUT-2 (the owner's notes on render 4; SW-052) | CUT-1 done (2026-12-08); CUT-2 LIVE at `61751bf` with STAGE-1b | The owner: people sitting on air, a helicopter in the office, cutting back to a generic office with two officials who are not the protagonists, people moving between shots, little variety. CUT-1: story 1 re-directed by hand from render 4's drawings, sets and props (112 scenes, no new spend), for the owner to watch. CUT-2: what the cut kept is now the system's: one set per place of the action, the event staged with the story's own people (KI-697), no vehicle in a room or twice in a set (KI-698), a seat drawn under every seated pose (KI-699), blocking kept in a place (KI-700), empty-handed base drawings (KI-701). Open: pose identity drift (KI-702), the plan's set and a protagonist flag (KI-703). Next render: the look bench first (cents, started by the owner) |
| CUT-3 (the owner stopped the cut at scene 1; SW-053) | LIVE at `73120ca` (2026-12-09); the cut re-staged and in independent review | A robber crouching in front of two calm hangar crew, his body over theirs. Only who is there at that moment on stage, and one person over another a look defect (KI-704); a racial caricature in a drawing is a drawing defect (KI-705); set pieces over people (KI-707, KI-708); 'here' entrances. Open: masked pilot drawings (KI-706), poses holding props the person no longer has (KI-710), the 2D spacing check (KI-713). Next: the owner watches the re-staged cut; render 5 (about US$20) only if they choose it |
| CUT-4 (the cut's lessons as system rules; SW-054) | LIVE at `6feeacf` (2026-12-10) | The technical lead's own check of every scene of the re-staged cut, then five independent reviewers on all 118 scenes, then the lead's close check of every scene again (frames measured at full size) and four fresh reviewers on all 122. Into the system: a person comes on and goes off at a side, never through the set above or the floor; a thing in a thought bubble appears once the bubble has opened, and the bubble stays while it holds it; a set fills its picture (set prompt, a free pixel check on every set painted and on approved sets when used again); QA 1.12 (an empty raised hand where a pose names a held thing, gore not asked for, props' and sets' own defects); a retry never told the thing it would draw again, and a prop's or a set's retry never told to draw a person; who stands in each place is kept across cutaways, so people do not pop in again when the story comes back (KI-724; 57 cuts keep their people, not 44). Open: furniture that comes and goes with a pose (KI-714), what a person holds across shots (KI-715), walking across the stage (KI-716), approved props never re-checked (KI-717), depth inside a set (KI-718), and the rest of what the cut placed by hand (KI-725 to KI-742: white inside cut-outs, pose proportions, where things happen on a set, a real person never pictured, a person in two places, clocks, framing rules, callouts, the shape cap, jumps at a cut within one place, heads that move at a pose change, people who leave unseen, a set's fixed things behind set pieces or on a head, the captions band, a continuity check, story objects on the set before they are used, people from outside a place) |
| CUT-5 (round 5's lessons as system rules) | KI-734 LIVE at `0d12962`, KI-743 at `76f35e8`, KI-735 at `fb34f52` (2026-12-10); KI-740 at `89459db` and KI-760 (narrowed) to KI-764 at `9e368ee` (2026-12-11); KI-760's presenter beats at `247c698` (2026-12-11); KI-767 at `e152eea` (2026-12-11); the rest next | Round 5 of the cut's independent review (four reviewers on all 122 scenes) found the room twitching at cuts within one place, where the zoom or the aim changed by a few percent. Into the system: a straight cut to the same place that would change the framing only a little opens on the last shot's framing, and its own camera moves carry on from there (KI-734; `stage/framing.ts`, 7 tests). Since then, from the same round: a set's lines kept off the narrator's antennae and head (KI-743; what is left is KI-759) a head held still when a pose changes (KI-735) and no one vanishing, moving or turning round at a cut within one place, with the continuity check after staging (KI-740), each in its own row below. Since then: the narrator's corner kept clear in every shot of a place and the cuts joined (KI-760, narrowed), and a shot's opening, its people's poses and sizes and their room kept across such cuts (KI-761 to KI-764), in their own row below. Next: his presenter beats (KI-760), one head place per person across a place's shots (KI-764) and a set's small fixed things kept clear of heads (KI-738). |
| T2 (the narrator's places in his corner, KI-743) | LIVE at `75e8640` (2026-12-10 17:21 UTC) | Round 8 of the cut's review marked background lines on the narrator's antennae and head in many shots. A render spec's narrator may now carry `places` (`[{fromMs, x, y}]`, in order, at most 500; `NARRATOR_PLACES` in `packages/core/src/contracts/narrator.ts`): from each `fromMs` his corner's canvas moves right by `x` (0 to 0.012 of the width) and down by `y` (-0.01 to 0.04 of the height), held inside his reserved corner (`placedCorner`, `placedCorners` in `narrator-modes.ts`; the overlay reads its limits per frame). He moves only where a place starts (a cut); a corner moment starts and ends at the places of its first and last frames, and a presenter beat is unchanged. Production's specs set no places, so nothing they render changes (`frame-look.test.ts` re-recorded at the same version). The cut of story 1 chooses a place per run of continuous shots from the corner's scores (the antennae's contact down about 12%, the head-top's about 17%). Next: the score, the nudge and the places in staging (KI-743) |
| 4K-1 and CTA-1 (the finished episode; SW-055) | LIVE at `75e8640` (2026-12-10 17:21 UTC; Say What?'s guide v17 on production) | The owner: "4k scaling and telling people to subscribe somewhere throughout the video generally in the first 30% I guess but not to early maybe after the first story". Two settings in the channel profile's `publishing`, both off unless set. `resolution: '2160p'`: the assembly scales the joined picture to 3840×2160 (lanczos) before the captions are burned, encodes it at CRF 20 under a peak rate that keeps the file within one 4.5 GB upload (about 16.6 Mb/s for 35 minutes; 1080p with a note at about 95 minutes or more), records the master's size on the cut, reuses a cut only at the same resolution, and QA holds the master to its recorded size (`modules/episode-media/src/master.ts`; `scalePicture` and the encode options in `packages/render/src/caption-burn.ts`). `subscribeAsk: 'after-first-story'`: the frame's T1 opens with one short ask in the presenter's own words (at most 16 words, T1's aim up by 10), checked in code (`checkSubscribeAsk`, kind `SUBSCRIBE`), told to the repair and the fact check, and judged in the transitions criterion (rubric `+subscribe`). A seed step gives Say What? both as one guide version and moves the work in progress to it (`withFinish`; the move shared with the music's and the model's steps, `moveWorkInProgress`). Tests: `master.test.ts`, `assemble-master.int.test.ts` (2160p scaled alone and burned, equal to 1080p when scaled down, the captions where 1080p has them, reuse by resolution, QA at the recorded size), `episode-subscribe.test.ts`, `judge.test.ts`, `say-what-seed-finish.int.test.ts`, `say-what.test.ts`. No migration. Left open: KI-751 to KI-754 |
| 4K-2 (a watch copy for Gate 2; KI-751) | LIVE at `75e8640` (2026-12-10 17:21 UTC) | The Gate 2 page played the cut's master, about 4.4 GB for a 35-minute episode at 2160p. When the master is upscaled, the assembly makes a copy at the segments' size from the burned master's picture (`shrinkPicture` in `packages/render/src/caption-burn.ts`: `scale=W:H:flags=area`, `WATCH_CRF` 23 under `WATCH_MAX_KBPS` 8000, preset medium), muxes the master's sound, probes it, stores it as its own RENDER file of the frame project (`<prefix>/watch.mp4`, role `episode-watch`) and records it on the manifest (`watch`; `cutWatchOf`, `masterUpscaled` in `modules/episode-media/src/master.ts`). Watch and approve and the episode's page play it (`playedOf` in `apps/api/src/episode-views.ts`) and say so in one line (`EPISODE_FINAL_WORDS.watchCopy`); approving uploads the master. A copy that cannot be made is said in the progress line and left out; an earlier cut lends an upscaled master only with its copy. Measured: about 2.8 Mb/s, SSIM 0.99 against the 1080p render. Tests: `caption-burn.test.ts`, `master.test.ts`, `assemble-master.int.test.ts` (each case's copy; a donor without one is not reused), `episode-final.int.test.ts`. No migration |
| KI-756 (the narrator's actions off the cuts) | LIVE at `77de7b3` (deployed 2026-12-10 18:42 UTC) | Round 9 of the cut's review saw the narrator hop just as the picture cut, which read as a jolt, as though he were put back in his place. `planModes` (`modules/animation/src/stage/narrator.ts`) now keeps every corner action (hop, lean-in, look, point, shrug, bob) at least `ACTION_CUT_GAP_MS` (200 ms) clear of a cut of the picture on both sides: an action that would cross a cut goes a word or two on, or is dropped (`narrator-modes.test.ts`, whose new test fails without the rule). Production's renders are planned the same way from the next deploy; nothing else they render changes |
| KI-757 (no step-aside of one shot within a place) | LIVE at `c31848e` (deployed 2026-12-10 19:59 UTC) | Round 10 of the cut's review read the narrator as missing from a roof shot: the look judge had stepped him aside for that one shot of eight, so he blinked out at one cut and back in at the next. `planNarrator` now holds such a required step-aside to the nearer change of place (within maxAwayMs, else it stays and is noted) and does not take an optional one (`modules/animation/src/stage/narrator.ts`) |
| KI-739 (nothing under the burned captions) | LIVE at `0c3448d` (2026-12-10 21:26 UTC) | Round 4 of the cut's review found the fake bombs, the phones, the cash sacks and hands under the captions in about 30 shots; render 4 had 22 such scenes. Now nothing the story needs seen is left under the burned captions (KI-739). The choreographer is told where they are (x 0.25–0.75, y 0.71–0.93 for Say What?): objects rest on a table top or on the floor right of x 0.80 with the people to their left, and a seated, kneeling or crouching person sits there too. Once a scene is staged and its camera is final, code sets down a resting prop that is still under them at the nearest spot clear of them all through the shot (along its floor or onto a table top of its set; never in the narrator's corner, behind a person or on another prop; a short slide, or a drop from above the picture, moved whole along its own line). What is left is a new staging rule, `captions`: the shot is staged again once with the reason, and what still breaks it is in the render's checks and named to the owner by the Judge. Offline on render 4's staging: 7 of its flagged props are moved clear by code; the rest had people standing where the object would go, which the choreographer's new line prevents and the re-staging fixes. Tests: `captions.test.ts` (12), `staging.test.ts`, `verdict.test.ts` |
| KI-743 (the sets' lines kept off the narrator) | LIVE at `76f35e8` (2026-12-10 22:48 UTC) | Round 10 of the cut still had background lines on the narrator's antennae and head, and staging did nothing about them. `keepLinesOff` (`modules/animation/src/stage/lines.ts`), run by `narrate` once his windows and corner actions are planned, scores every tenth frame he is on screen in with the cut's score (`tangents.ts`) and his outline as the renderer composes him (`figure.ts`; the overlay's timeline moved unchanged to `narrator-timeline.ts`, `frame-look.test.ts` re-recorded at the same version). It moves each run of one place's shots' camera a little (at most 4.5% of the frame, within the framing guards), then sets his place in his corner per run of shots (`narrator.places`). A memo per render makes the job's later builds of the same scenes near free. The job reads his drawing once and each set's picture once per stored file. On story 1's round 10 cut (its cameras already moved by the cut's own solve): 1,327 frames scored in 28 s, the score over its limits 2,180 to 1,693, 64 shots' cameras moved, 47 places. The job's narrator progress line gives the totals. Tests: `tangents.test.ts` (9), `figure.test.ts` (5), `lines.test.ts` (7), `narrator.int.test.ts` (the check runs in the render job). Left: KI-759 |
| KI-735 (one head place per person, whatever the pose) | LIVE at `fb34f52` (2026-12-10 23:26 UTC) | Round 5 of the cut's review found heads sliding sideways at a change of pose while the camera held; the cut padded 26 drawings by hand so each head sat at its picture's middle. The render now measures where each character drawing's head is across its picture (`headXOfAlpha` in `stage/pose-scale.ts`, the cut's measure) and the scene builder moves each later pose of a person sideways so the head stays where the first upright pose had it (`withHeadsKept`; `StagePose.dx`, a share of the actor's height, mirrored with the actor; lying or flying poses, unmeasured ones and moves over 0.25 of the height stay put). The renderer draws it there (`poseShiftOf`) with the name label kept over the head; spacing, keeping people in the frame, the captions band, the narrator's corner and the lines check count the move; a place remembers its people by their heads (`headPlaceOf`), so the next shot of the place puts its first pose's head where the last left it. On story 1's three worst changes, through the real renderer: 30 to 35 px of a 960-wide frame before, 0 after. 12 new tests (`head-place.test.ts`, `stage-motion.test.ts`). |
| KI-740 (no one vanishes, moves or turns round at a cut within one place) | LIVE at `89459db` (2026-12-11 00:59 UTC) | Round 5 of the cut's review and its own continuity checks found people vanishing, jumping and turning round at cuts within one place; story 1's render 4 cut 19 times from a room with someone in it to the same room without them. In the scene builder (`build.ts`), per stage scene, with the next scene's staging in view: an entrance at the cut by someone still standing there is made 'here' from the first frame (`alreadyHere`); whoever the next shot of the place does not open on walks off before the cut (`leaveBeforeCut`: 750 ms before it, or 400 ms after their last action and at least 600 ms before it, out the side with fewer people in the way, standing up first; a late exit brought forward, KI-729; KI-736); whoever is still there keeps the way they faced (`heldAtCut`, `keepFacing`, `facingAfter`) and their spot, the spacing moving the newcomers (`spaceActors` with `hold`, `HOLD_WEIGHT` 100, a newcomer allowed either side of them); and everyone faces the action where they finally stand, turning round where that changes (`faceTheAction`). A turn is a time in the render contract (`StageActor.turns`, strictly ascending, within the scene; `facingAt` in the renderer) and starts a pose, so the head stays in place across it (`withHeadsKept`, mirrored). After staging, the job runs `continuityFlags` (`stage/continuity.ts`) on the scenes as rendered: VANISH, APPEAR, MOVE, TURN and REFRAME against the last shot of the same place (straight, or across up to 2 cutaways), on each scene's row and in the 'continuity' check, which is information only (`INFORMATION_CHECKS`; the judge shows it as INFO). On render 4 rebuilt from its own drawings without the narrator: 156 faults before, 90 after; among people the check can tell apart (no two drawn from one drawing in a shot), 73 before (67 VANISH, 6 REFRAME), 10 after (1 VANISH, 4 MOVE, 5 REFRAME); 20 people walk off before a cut and 3 have no time to (a note on their scene). With his corner cleared in the shots he was on in, 33: KI-760, narrowed since (the next row). 32 new tests (`cut-continuity.test.ts`, `places.test.ts`, `spacing.test.ts`, `head-place.test.ts`, `render-spec.test.ts`, `stage-motion.test.ts`). |
| KI-760 to KI-764 (one place, one picture: the narrator's corner, the opening, poses, sizes and room) | LIVE at `9e368ee` (2026-12-11 02:34 UTC) | The continuity check (KI-740) on story 1's render 4 rebuilt with the narrator's corner found 33 faults at cuts within one place among people it can tell apart; shots also opened on one or a few frames of a framing they left at once, and people changed pose or size at such cuts, which it did not name. In the scene builder (`build.ts`) and the staging (`stage/framing.ts`, `stage/places.ts`, `stage/spacing.ts`, `stage/motion.ts`, `stage/continuity.ts`): a shot opens on its first camera beat and its people's first poses (`openingsFolded`, KI-761); whoever is already there comes on in the pose they were last seen in there (`keepPosing`, `posingAfter`, KI-762) and at their size there, newcomers scaled as the others were (`keepSizes`, `sizingAfter`, KI-763); a place's people are spaced once, with room for the poses they take in its later shots, each drawing measured as drawn (`posesAhead`, `spaceActors`, KI-764); with a narrator, every stage shot is built with his corner clear, and a cut whose framing a later step eased is joined (opening on the last shot's framing, ending on the next one's, or meeting between the two or wider), each way kept only if it holds everyone as the shot did, with nothing new in his corner or under the captions (`clearedFor`, `joinCut`, `holdsEveryoneAt`, `captionHits`; KI-760, narrowed). The continuity check also names SIZE (2% of a person's height or more) and POSE. Render 4 rebuilt with his corner (its own windows; no spend): all faults 243 before, 138 after; among people the check can tell apart, 91 before (1 VANISH, 10 MOVE, 15 SIZE, 22 REFRAME, 43 POSE), 4 after (1 VANISH, 2 MOVE, 1 POSE), all in shots that draw one person twice; 107 corners clear and none blocked, as before. A shot he steps aside for no longer plays as staged: its people stand right of his corner too. 27 new tests (`same-place-cuts.test.ts`); the narrator job's test and the Say What? look bench's report updated. Left: his presenter beats (KI-760, since fixed, LIVE at `247c698`: the scenes built again with each beat's room kept clear through its visit to the place; render 4 with its 5 beats, 8 faults among people the check can tell apart before, 4 after, the same as with no beats) and heads that move less than 1.25% of the frame (KI-764). |
| KI-767 (one drawing, several people: each keeps their own place) | LIVE at `e152eea` (2026-12-11 04:11 UTC) | Render 4 rebuilt with the narrator's corner and its presenter beats still had 138 faults at cuts within one place, most of them two or more people drawn from one drawing in a shot (masked men, G4S staff, helicopter crews), whom the place's memory put on one spot or forgot; two shots stacked three or two people on one spot. In `stage/places.ts`: the memories (`Blocking`, `Facing`, `Posing`) hold each person's copies left to right, of those still there at the shot's end; `copiesMatched` matches a shot's copies to them, order kept, least moved (`matchInOrder`); `copiesNew` makes a copy left over a newcomer (`alreadyHere`, `heldAtCut`); `leaveBeforeCut` walks off the copies the next shot does not open on; `posesAhead` follows each copy. In `stage/spacing.ts`: two people held at the cut who overlap are moved apart to the overlap rule's least and `AIR`, and a newcomer's air beside someone held is given up where it would move them. In `build.ts`: where there is no room for everyone with the poses to come, the shot is spaced by its own poses, with a note. Render 4 rebuilt (no spend): 138 faults to 20; among people the check can tell apart 4, the moves 1.7% and 1.4% of the frame (were 18.5% and 11.4%); overlapping pairs 10 to 7; 107 corners clear, none blocked. 9 new tests. Left: KI-768 (a turn after the spacing) |
| KI-758 (a side entrance without overshoot) | LIVE at `c31848e` (deployed 2026-12-10 19:59 UTC) | A man coming in from the right of the hangar slid about 6% of the frame past his place and back: the cartoon's entrance spring overshoots by an eighth of the way travelled. A person coming in from a side now arrives on `STAGE_SPRINGS.arrive` (just over critical damping); a pop-in keeps its springy grow (`packages/render/src/compositions/stage-motion.ts`, `stage.tsx`) |
| L0-RETRY (KI-658) | LIVE at `3bf64da` (2026-12-07) | At L0 a story whose own step failed waits for its owner to try it again (`episode-progress.ts` `storyRetryOf`, a `RETRY` owner step): its lane says "Failed: try its narration again", the episode's Needs you lists it with the step that stopped and a button to the page where it was started (the story's and the script's Retry, the storyboard plan's Retry, the narration generated again, the animation rendered again), and the stall watch keeps it as the owner's wait. A failed research stays the episode's; above L0 nothing changes. No migration |
| L0-RENDER (KI-659) | LIVE at `c11bd38` (2026-12-07) | Once a new storyboard is approved, a story's lane (`episode-views.ts`) and the Director's stall watch (`waiting.ts`) read its newest render only while the storyboard it was made of is still approved, as the segment marks did: story 1, voiced and planned again, asks its owner to start its new render (Needs you links to its Animation page) instead of "The Judge is watching the animation", and that wait is never a stall. The card's video is unchanged |
| PILOT-FIX-6 | LIVE at `d67b19c` (2026-12-07) | What story 1's third render left, before its fourth (SW-048). Cast (KI-649): an actor under a character neither in the cast library nor a checked request is a staging problem of its own (the `cast` check, on a channel with staging rules), no longer a silent drop: the shot goes back to the choreographer, in the precheck and in the look round's re-staging, with the keys it gave, up to six cast keys it may use instead (never a person the render could not draw) and the extra people the render has left; the choreographer's brief states the rule (`staging-3`); a render may add one extra person per 25 choreographed shots, 2 to 6 (story 1: 5, was 2), counted across the render. Charts (KI-646): where the channel draws no words, a chart, an infographic, a diagram or a timeline is a stage scene in a place of the story, its people acting out what it says, never a template with words; never in a set named like a chart. The narrator's own question mark is said to the look judge as part of the narrator, never words. Every Say What? render gets new checkpoint versions, so story 1's fourth render starts from scratch (its third cost US$9.41 of the same US$12 cap). Left open: KI-663 to KI-669 |
| L0-STORIES | LIVE at `0c6d0a5` (2026-12-07) | At L0 each story's own step waits for the owner and says so: its lane ("Waits for you: approve its script", read from the pipeline's table), Needs you (one item per story, one link to the page and tab where the step is done), and the stall watch, which no longer holds the episode while the owner takes their time (KI-656). A story kept from a render of a preview storyboard (story 1) is done. Left open: KI-657 to KI-662 |
| L0-FRAME | LIVE at `2f09163` (2026-12-07) | At L0 the episode's frame (the presenter's lines) waits for the owner on its page: a hold (kind `frame`, no choice) asking them to approve the lines, have them voiced and approve the narration, linked to the frame's page and cleared by the facts once the frame moves on, instead of a wait that says the Judge has it (KI-640). Left open: KI-651 to KI-655 |
| PILOT-FIX-5 | LIVE at `70c4a7f` (2026-12-07) | What story 1's third render showed (SW-048). 5a: vehicles and big furniture sized by kind against an adult (`stage/scale.ts`: a car or "vehicle" 0.8, a van 1.1, a bus or lorry 1.6, a helicopter 1.5) under their own cap, on the floor behind the people, a reused library prop by the library's words (KI-636); the look judge checks scale (`SCALE:` issues) and reports a vehicle drawn as another kind; the cast review sees the props on a sheet of their own against their names, so a wrong-kind prop is redrawn before the render; on Say What? a map shot is a scene in a painted, unlettered map set with its people, and a map set that cannot be shown makes the shot the plain map template instead of stopping the render (the `maps` step; KI-635). 5b: on a style-only channel a person the QA finds not the brief's gets one picture painted without the anchor as its reference (clothes first, judged beside the anchor), a character in 5 or more shots one more, a stored rejection goes on once (KI-634). Left open: KI-642 to KI-650. Later: re-staging only what staging can fix (KI-632) |

## Stage 5: reliability (PLANNED)

| # | Item | Gaps | Files |
|---|---|---|---|
| 1 | The render on the main status path: RENDERING, QA, APPROVED and PUBLISHED become reachable; the FINAL_VIDEO approval is linked to the animation render; the legacy Render, Timeline and QaReport tables are re-pointed or dropped | `main-path-ends-at-storyboard-approved`, `phase-machine-dead-end`, `legacy-render-models`, `legacy-qa-publish-dead-paths` | `packages/core/src/pipeline.ts:131-188,323-341`; `apps/api/src/container.ts:67-86,174-201`; `packages/pipeline/src/stages/mock-stages.ts:142-180`; `schema.prisma:791,2259-2328` |
| 2 | Autopilot: a startup and periodic sweep, a Postgres advisory lock per project, an IDEA case, nudges after retries, an honest `state()`. A6 gave the Autopilot a lease on each project in the database; the sweep and the rest remain (KI-29) | `autopilot-durable-resume` | `modules/judge/src/autopilot.ts:153-173,180-247,660`; `apps/api/src/server.ts:42`, `worker.ts:24`, `routes/jobs.ts:19-26` |
| 3 | Render idempotency and resume per segment; the SUCCEEDED write checks the lock. The resume is done (RESUME-1, KI-23: chunks of the silent picture); idempotency (KI-22) and the lock check remain | `render-idempotency-and-segmented-resume` | `modules/animation/src/stage/job.ts:153-169,434-442,581-615` |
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
| ~~The episode budget~~ | — | **Chosen 2026-12-03: a three-story pilot first** (design §5.7), five-story episodes after it. ESTIMATE in US dollars (design §11.3): pilot ≈ $45 expected, cap ≈ $66; five stories ≈ $69–76. The owner confirmed the AUD equivalent (≈ A$65 expected, cap ≈ A$95, at ≈ 1.45 AUD per USD). **Ceilings raised 2026-12-04** with the owner's approval: `STUDIO_MAX_VIDEO_COST_USD` 16 (Say What?'s $16 story cap now applies) and `ANIMATION_MAX_COST_USD` 5 on production; `VOICE_MAX_CHARACTERS` unchanged at 12000 |
| The separate branding document | Completing the brand profile in Stage 3 | Not in the uploads |
| The YouTube OAuth client | Publishing | The client is on Railway as `YT_CLIENT_ID` and `YT_CLIENT_SECRET` (a Google app shared with another project; read from `e361283`). Left for the owner, in the Google app: the redirect URI `https://vidgen-production-28f7.up.railway.app/api/oauth/youtube/callback`, the YouTube Data API v3 and YouTube Analytics API enabled, the consent screen in production; then `TOKEN_ENCRYPTION_KEY`, and connect each channel from its page |
| YouTube channel verification | Uploads longer than 15 minutes, which a full Say What? episode is | The owner will verify the channel later. Nothing is published without the owner at Gate 2 |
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
