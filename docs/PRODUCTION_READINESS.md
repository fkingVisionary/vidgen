# Production readiness

Last updated: 2026-12-03, after the Stage 2B merge at `ad93ccd`. The Stage 1
audit (at `fe2d081`) wrote the first version.

**Can the platform produce a Say What? episode today? No.**
- Every stage now reads a channel's profile (Stages 2A and 2B). The
  `say-what` channel itself is not in the database yet: that is the Stage 3
  seed.
- There is no anthology episode model yet. Stage 4 is being built (A1, B1
  and B2 are in progress; the presenter's talking mouths are drawn and
  approved by the owner, SW-014).
- The voice is chosen (Jarnathan, SW-011), but no channel has it bound until
  the Stage 3 seed.
- The real chain on the project status machine ends at
  STORYBOARD_APPROVED. The only real MP4 comes from a side job.

Related: [STATUS.md](STATUS.md) · [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md) · [KNOWN_ISSUES.md](KNOWN_ISSUES.md) · [DEPLOYMENT.md](DEPLOYMENT.md)

## Status words

| Word | Meaning |
|---|---|
| REAL | Implemented, wired for real providers, tested |
| PARTIAL | Real code that misses part of the mandate, or runs off the status machine |
| MOCK | A placeholder handler that does no real work |
| HELD | Refused on purpose by the server |
| MISSING | No code |

"Verified live" counts only runs recorded in STATUS.md or cited by the audit.

## Stage by stage (mandate §15, Stage 4 chain)

| Stage | Status | Code | Provider and env | Verified live | What blocks M1 |
|---|---|---|---|---|---|
| Discover | PARTIAL | Ideas agent: `modules/judge/src/ideas.ts`, `scheduler.ts`. Gate 1 Inbox: `apps/web/src/pages/InboxPage.tsx` | AI: `AI_PROVIDER`, `ANTHROPIC_API_KEY`, `IDEAS_MODEL`. The scheduler needs `AUTOPILOT_ENABLED` and uses `IDEAS_AUTOGENERATE`, `IDEAS_INTERVAL_MINUTES`, `IDEAS_MIN_WAITING`, `WORKER_ENABLED` | No record | The prompt is history-specific (`ideas.ts:66-89`). Ideas come from the model's recall, with no evidence probe or coverage check. Duplicates are checked by title only. No Say What? channel exists |
| Research | REAL | `modules/research` (`stage.ts:46`); wired at `apps/api/src/container.ts:175-177` | Anthropic + Tavily: `AI_PROVIDER`, `ANTHROPIC_API_KEY`, `RESEARCH_PROVIDER`, `TAVILY_API_KEY` or `TAVILY_ACCESS_MODE=keyless`, `TAVILY_USD_PER_CREDIT`, `RESEARCH_MAX_COST_USD`, `RESEARCH_MAX_SOURCES` | Yes, 2026-10-04: Tulip Mania, 79 claims, gate passed | Framed for economic history (focus areas, price and bubble sections, prompts; KI-43). Thresholds are sized for a 10–15 min film. The cost of a clean run is unmeasured and not budget-checked (KI-61) |
| Evaluate | PARTIAL | Judge: `modules/judge/src/judge.ts`, `rubrics.ts`, `verdict.ts`. Research quality gate: `modules/research/src/quality.ts`. Story critic: `modules/story/src/mining.ts` | AI: `JUDGE_MODEL` (unset means the creators' model) | No record for the Judge | The rubrics assume a single film (KI-44). There is no episode evaluation, and digests are truncated (KI-71) |
| Commission | PARTIAL | Six weighted criteria with strong / review / reject bands and hard failures, from the channel profile (`modules/judge/src/ideas.ts`, Stage 2B). Approving an idea at Gate 1 creates a project that follows the channel's format. No rejection ledger and no themed episode commissioning yet | — | — | `commissioning-model`, `rejection-ledger`, `rights-legal-screen` (Stage 2B and Stage 4) |
| Episode assembly (§16, not in the §15 chain) | MISSING | No Episode model | — | — | `anthology-episode-model` (Stage 4) |
| Script | REAL (single film) | Story mining and architecture: `modules/story`. Script: `modules/script`. Writing Engine 2: `modules/writing`. Wired at `container.ts:178-199` | AI: `STORY_MAX_COST_USD`, `SCRIPT_MAX_COST_USD`, `SCRIPT_MODELS`, `SCRIPT_NARRATION_MODES` | Yes: mining 2026-10-04; script drafts and refinements 2026-10-05 (Tulip v1–v4). No live Writing Engine 2 run is logged in STATUS | No Say What? style. Fiction devices are allowed (KI-74). There is no connective (cold open, intro, transitions, conclusion) script. History framing (KI-43) |
| QA (script) | PARTIAL | Rules and gate: `modules/script/src/rules.ts`, `quality.ts`. Judge SCRIPT gate (`script.2`) | AI (fact checker, Judge) | Yes: the deterministic gate ran on the 2026-10-05 drafts. The fact checker was skipped on v4 (low API credit) | Edits that change only delivery clear critical fact issues (KI-01). A missing fact check does not block the gate (KI-02) |
| Narrate | REAL | `modules/voice` | ElevenLabs: `VOICE_PROVIDER`, `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID`, `ELEVENLABS_MODEL_ID`, `ELEVENLABS_OUTPUT_FORMAT`, `VOICE_MAX_CHARACTERS`, `VOICE_CONFIRM_CHARACTERS`, `VOICE_CONCURRENCY`. Needs `STORAGE_PROVIDER=s3` | Partly, 2026-10-06: the opening acceptance experiment (7 runs, 78 takes). No full narration and no regeneration | No approved Say What? voice (owner input). The channel's voice is not resolved outside the autopilot (KI-45). Production sets `VOICE_MAX_CHARACTERS=12000` (KI-60). No audio QA (KI-72). Pronunciation decisions escalate (KI-73) |
| Plan Visuals | REAL | `modules/storyboard` (VISUAL_PLAN, STORYBOARD_PREVIEW) | AI: `STORYBOARD_MAX_COST_USD`, `STORYBOARD_MODELS`, `VISUAL_PRICE_OVERRIDES`, `ARCHIVAL_USD_PER_ITEM` | Partly: an opening preview on 2026-10-08 (19 shots), approved 2026-10-09. No whole-script storyboard, and the STORYBOARD gate has not run live | The default visual profile is Cinematic History. There is no channel visual profile and no illustrated preset. The animation engine ignores the shot language |
| Generate Visuals | HELD on the status machine; PARTIAL inside ANIMATION_RENDER | Held: `apps/api/src/container.ts:67-86`, `routes/projects.ts:52`, `routes/jobs.ts:23`. Cast library (characters, poses, props, sets): `modules/animation/src/cast/service.ts` | Runware: `IMAGE_PROVIDER=runware`, `RUNWARE_API_KEY`, `RUNWARE_MODEL`; asset QA uses `ANIMATION_QA_MODEL` | Not in STATUS. ANIMATION_ENGINE.md (Revisions 1–3) records cast generated for test renders of the opening | Cartoon-history policy and flat light are hard-coded (KI-42). No illustrated sets or lit cut-outs. The mascot cannot be imported |
| Edit | MOCK on the status machine (`packages/pipeline/src/stages/mock-stages.ts:142`); PARTIAL inside ANIMATION_RENDER | Choreographer and spec assembly: `modules/animation/src/stage/plan.ts`, `spec.ts`, `prompts.ts` | AI: `ANIMATION_MODEL` | As for Render | No anthology segment assembly. Transitions are cuts only (`spec.ts:97`). No brand motion graphics |
| Render | MOCK on the status machine (`mock-stages.ts:143-160`; the render slot is mock-only, `packages/providers/src/registry.ts:116-118`); PARTIAL as the ANIMATION_RENDER side job | `modules/animation/src/stage/job.ts`, `service.ts`; `packages/render` (Remotion, mix, mux, probe). The MP4 is stored; the project status does not move | `ANIMATION_MAX_COST_USD`, `ANIMATION_RENDER_CONCURRENCY`, `ANIMATION_LOOK_THRESHOLD`; `REMOTION_BROWSER_EXECUTABLE`, `FFMPEG_PATH`, `FFPROBE_PATH` and `RENDER_ENTRY_POINT` are read outside `env.ts`; needs S3 storage | No full render recorded. ANIMATION_ENGINE.md (Revisions 1–3) describes look tests and renders of the opening | One pass with no resume (KI-23). Whole files buffered in memory (KI-24). Not idempotent (KI-22). $3 ceiling (KI-62). DejaVu fonts only (KI-47) |
| Independent QA | PARTIAL | Self-checks and the look judge run inside the creating job (`job.ts:355-371, 280-305`). The Judge's ANIMATION gate reads a text digest (`modules/judge/src/artifacts.ts:255-280`). The QA job is a mock (`mock-stages.ts:161`) | AI: `JUDGE_MODEL`, `ANIMATION_QA_MODEL` | No | No black, freeze or silence detection, no R128 loudness or true-peak check, no A/V check and no frame review of the final file. The Judge never runs at L1 with the kill switch off (KI-03). Gate 2 cannot reject with a recorded reason |
| Publishing Package | PARTIAL | Packager: `modules/judge/src/packaging.ts` (titles, description with chapters and sources, tags, one thumbnail) | AI: `PACKAGER_MODEL` | No | No SRT or VTT file and no scheduling proposal. No brand thumbnail profile or variants. History disclosure text (`packaging.ts:129`). No check that the video pays off its title. The package stays DRAFT |
| Publish | PARTIAL (the PUBLISH stage handler is a MOCK) | Publisher: `modules/judge/src/publisher.ts`, `youtube.ts`. Gate 2 approval is human. Uses raw REST outside the provider registry | `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `TOKEN_ENCRYPTION_KEY`; the loop runs only with `WORKER_ENABLED` in the API process | No: never run against YouTube | The OAuth client (owner input). Crash recovery (KI-20). Streamed upload (KI-24). PUBLISHED is set before YouTube processes the video (KI-21). Any external publish needs the owner's approval (mandate §2) |
| Analytics | MISSING | The `yt-analytics.readonly` scope is requested (`youtube.ts:10`); nothing ingests it | — | — | Not an M1 blocker (M1 ends at a finished, QA-checked episode) |

## Production environment variables

From `apps/api/src/env.ts`. "Production" says what STATUS.md or DEPLOYMENT.md
records for the Railway service. "Unknown" means nothing is recorded, not
that the variable is unset.

### Required for a real Say What? run

| Variable | Default | What it does | Production |
|---|---|---|---|
| `NODE_ENV` | development | `production` turns on the password requirement | `production` (DEPLOYMENT.md) |
| `DATABASE_URL` | — | PostgreSQL 16 | Set (Railway Postgres reference) |
| `DASHBOARD_PASSWORD` | — | Basic auth, at least 12 characters in production. It is also the source of the token key when `TOKEN_ENCRYPTION_KEY` is unset | Set (live 401 without it, STATUS) |
| `WORKER_ENABLED` | true | Runs the job runner, Publisher and ideas loops in the web process (`server.ts:42-46`) | Embedded worker; no standalone worker is deployed (STATUS) |
| `AI_PROVIDER`, `ANTHROPIC_API_KEY` | mock, — | Every AI stage, the Judge, Ideas, the Packager and the choreographer | Set (live runs 2026-10-04 to 10-08) |
| `RESEARCH_PROVIDER`, `TAVILY_API_KEY` (or `TAVILY_ACCESS_MODE=keyless`) | mock, — | Research search and extraction | Set (the first live run used an API key) |
| `VOICE_PROVIDER`, `ELEVENLABS_API_KEY` | mock, — | Narration | Set (2026-10-06) |
| `ELEVENLABS_VOICE_ID` | — | The voice of the first (house) profile. Say What? needs its own profile, not this voice (SW-008) | Set: the house voice |
| `ELEVENLABS_MODEL_ID` | see `env.ts:66` | The ElevenLabs model | Set (2026-10-06) |
| `STORAGE_PROVIDER`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_REGION` | mock, …, `auto` | Media storage. Real narration refuses mock storage | Set: bucket `media` (2026-10-06) |
| `IMAGE_PROVIDER`, `RUNWARE_API_KEY` | mock, — | Cast and set images for ANIMATION_RENDER | Unknown |
| `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` | — | Turn the Publisher on (`container.ts:206-207`) | Unknown. The OAuth client is a pending owner input |
| `TOKEN_ENCRYPTION_KEY` | — | 32 bytes, base64. Seals the channels' refresh tokens (KI-80) | Unknown. Set it before the first channel is connected |

### Autonomy, models and render

| Variable | Default | What it does | Production |
|---|---|---|---|
| `AUTOPILOT_ENABLED` | false | The kill switch. When false, the Judge only advises | Unknown |
| `JUDGE_MODEL`, `ANIMATION_QA_MODEL` | unset (`AI_MODEL`) | Models for the Judge and for visual QA. Unset, they are the creators' model (KI-70) | Unknown |
| `AI_MODEL`, `ANIMATION_MODEL`, `PACKAGER_MODEL`, `IDEAS_MODEL`, `SCRIPT_MODELS`, `STORYBOARD_MODELS` | see `env.ts` | Model choices per role | Unknown |
| `IDEAS_AUTOGENERATE`, `IDEAS_INTERVAL_MINUTES`, `IDEAS_MIN_WAITING` | true, 360, 3 | The ideas scheduler (runs only with `AUTOPILOT_ENABLED`) | Unknown |
| `ANIMATION_LOOK_THRESHOLD`, `ANIMATION_RENDER_CONCURRENCY` | 6, CPU count | Look-judge re-stage threshold; Remotion browser tabs | Unknown |
| `WORKER_CONCURRENCY`, `JOB_MAX_ATTEMPTS`, `JOB_LOCK_TIMEOUT_MS` | 1, 3, 900000 | Job runner | Unknown (defaults documented) |
| `MUSIC_PROVIDER`, `MUSIC_GENERATION_ENABLED` | mock, false | Generated music. Not wired to any job | Unknown (not needed) |
| `VIDEO_PROVIDER`, `RENDER_PROVIDER`, `PUBLISHING_PROVIDER` | mock | Only mock is implemented. The real render and Publisher work outside these slots, which is why `/api/health` always reports mock (KI-09) | Mock (the only value) |
| `REMOTION_BROWSER_EXECUTABLE`, `FFMPEG_PATH`, `FFPROBE_PATH`, `RENDER_ENTRY_POINT` | code defaults: Remotion's own browser, `ffmpeg` and `ffprobe` on the PATH, the bundled entry | Render toolchain. Not in `env.ts`: read at `packages/render/src/render.ts:60, 100` and `mix.ts:53-54`. Only `REMOTION_BROWSER_EXECUTABLE` is in `.env.example`; none is in DEPLOYMENT.md | Unknown |

## Spending ceilings

| Ceiling | Default (max) | Bounds | Enforced at | Production | Fits a Say What? episode? |
|---|---|---|---|---|---|
| `RESEARCH_MAX_COST_USD` | 40 (500) | One research run | `modules/research/src/stage.ts:1117-1118` | Unknown | One per story, 5–6 per episode. The cost of a clean run is unmeasured |
| `RESEARCH_MAX_SOURCES` | 45 (120) | Sources read per run | `modules/research/src/stage.ts:493` | Unknown | Should be sized down for a 4–7 min story |
| `STORY_MAX_COST_USD` | 15 (200) | One mining or architecture job | `modules/story` | Unknown | Yes per story (live mining about $1.87) |
| `SCRIPT_MAX_COST_USD` | 15 (200) | One script job | `modules/script/src/stage.ts:97` | Unknown | Yes per story (live drafts about $2.15–2.42 for 15 min) |
| `STORYBOARD_MAX_COST_USD` | 5 (200) | One storyboard job's planning calls | `modules/storyboard` | Unknown | Unmeasured for a whole story (the 110 s preview cost about $1.61) |
| `ANIMATION_MAX_COST_USD` | 3 (50) | One render's choreography and new cast images | `modules/animation/src/stage/service.ts:122`, `job.ts:181-197` | Unknown | Unmeasured. The audit's rough arithmetic is 40–90 choreography calls for a 25–36 min episode |
| `VOICE_MAX_CHARACTERS` | 40,000 (500,000) | Characters one voice job may send | `modules/voice/src/service.ts:212` | **12,000** (DEPLOYMENT.md:652) | A 4–7 min story should fit by estimate. A 10–15 min film or a whole episode does not |
| `STUDIO_MAX_VIDEO_COST_USD` | 15 (500) | Spend so far plus the next step's estimate, checked only when the autopilot starts a step (research excluded) | `modules/judge/src/budget.ts:5-46` | Unknown | **No.** Planning estimate: $30–55 per 25–36 min episode |
| Channel-monthly and server-wide caps | — | — | MISSING (`docs/STUDIO_PLAN.md:92`) | — | Nothing bounds total spend (KI-63) |

**Episode budget (owner decision, SW-012).** The first live episode is a
3-story pilot, so that real costs are measured before the full format. It is
expected to cost about A$65, with a cap of about A$95 (US$45 and US$66). The
system must also make 5-story episodes later. The figures are planning
estimates: no clean research run, full narration or full render has been
measured.

A channel can set lower caps in its profile (`production.videoCapUsd`,
`animationCapUsd`; Stage 2B), never higher ones. The pilot therefore needs
the environment ceilings raised on Railway, within the approved budget.

## Go-live checklist for Say What?

Items stay unchecked until done and recorded in STATUS.md.

**Owner inputs**
- [ ] Approved ElevenLabs voice, bound to the `say-what` channel's voice profile. Chosen: Jarnathan (SW-011); bound by the Stage 3 seed
- [x] Episode budget decided: the 3-story pilot (SW-012)
- [ ] Separate branding document received and folded into the brand profile
- [ ] YouTube OAuth client: consent screen in production, redirect URI `<dashboard>/api/oauth/youtube/callback`
- [x] Mascot vector master visually approved (SW-013)

**Build (IMPLEMENTATION_PLAN.md)**
- [x] Stage 2A merged, with typecheck, unit and integration tests run on its branch, and the Dockerfile package lists updated (KI-92)
- [x] Stage 2B: every stage reads the channel profile; History & Economics prompt snapshots unchanged (`ad93ccd`)
- [ ] Stage 3: `say-what` seed, brand registry, fonts in the image, mascot imported, presenter rig, thumbnail profile
- [ ] Stage 4: Episode model, commissioning, per-story production, connective script, illustrated visuals, segment renders and FFmpeg assembly, independent final QA, SRT/VTT, chapters, package
- [ ] Bugs fixed before the first unattended run: KI-20, KI-22, KI-29 and the rest of KI-03 (the verdict check at Gate 2). KI-01 and KI-02 are fixed

**Production configuration**
- [ ] `TOKEN_ENCRYPTION_KEY` set before connecting the channel
- [ ] `IMAGE_PROVIDER=runware` and `RUNWARE_API_KEY` set
- [ ] `VOICE_MAX_CHARACTERS`, `ANIMATION_MAX_COST_USD` and `STUDIO_MAX_VIDEO_COST_USD` raised to fit the pilot. A channel's profile can only lower them
- [ ] `JUDGE_MODEL` and `ANIMATION_QA_MODEL` set to a model other than the creators' (KI-70)
- [ ] `AUTOPILOT_ENABLED` decided (false keeps the Judge advisory only)
- [ ] Renders kept safe from deploys: a separate render worker, or no deploys during a render (KI-23, KI-31)
- [ ] `/api/health` reports real versus mock honestly (KI-09)

**Measure before the first episode**
- [ ] One clean research run, costed from the ledger
- [ ] One full story narration: characters, cost, seconds of audio
- [ ] Render throughput at 1920×1080 on the production instance (fps, peak memory, MB per minute)

**Licences (KI-81)**
- [ ] Monetised use of the PM Music Emporium tracks confirmed, or those tracks excluded
- [ ] Remotion licence checked against the company size
- [ ] Image-model output terms recorded
- [x] OFL licence files shipped with the fonts (`packages/render/fonts`, Stage 2B)

**First upload**
- [ ] Gate 2 approved by the owner, uploaded as unlisted, checked on YouTube, then published by the owner
