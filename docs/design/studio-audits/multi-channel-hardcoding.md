# Multi-channel audit: what stops several different channels running at once

Audit id: `multi-channel-hardcoding`. Date: 2026-12-04. Read-only: no file in the repository or any worktree was changed, and no test, typecheck or build was run.

Repository: `/home/user/vidgen`, integration branch. The branch moved under me three times while I read (e30539f, then 9b71926, then fbffada). Line numbers for the files I cite most (`budget.ts`, `ideas.ts`, `queue.ts`, `env.ts`, `container.ts`, `channel-profile.ts`, `script-style.ts`, `render-spec.ts`, `mascot-rig.ts`, the channel routes) were re-checked at fbffada. Others were read at e30539f or 9b71926 and may be off by a few lines.

## The short answer

The data model is ready for many channels. The dashboard, the art pipeline, the writing styles and the job runner are not.

- A channel's settings live in a versioned, per-channel profile, and every production stage reads it. That part is sound.
- Everything creative that makes a channel look and sound different is still a closed list in code, a constant in code, or a file in the container image. A third channel with its own writing style, its own presenter (or none), its own fonts or its own animation style needs a code change and a deploy today.
- The dashboard can create a channel only by pasting raw JSON modelled on the history channel, and cannot edit a profile, show or add brand files, set style anchors, set a channel voice, or pause or retire a channel.
- Folding to Say What? only cannot be done cleanly yet: a channel's status is enforced in one place only, no route sets it, and every deploy re-creates the history channel.
- Two channels producing at once share one first-in-first-out queue with one worker by default, one render at a time across the whole server in practice, one global set of cost ceilings, and a spend ledger that does not record the channel.

## What I could not verify

- Production's worker concurrency, stage cost ceilings and model settings. They are deployment variables, which I was not allowed to read. I report the code defaults and the values production's own API returns.
- The in-flight worktrees (`vidgen-b5`, `vidgen-b6`, `vidgen-a5a`, `vidgen-lb`, `vidgen-a4`) were read once. Their line numbers will move before they merge.
- Whether Tulip Mania has animation output made under the history channel's guide. Production reports it at VOICE_REVIEW, so I assume not.

---

## 1. What exists

### 1.1 Per-channel configuration that already works

| What | Where | Evidence |
|---|---|---|
| A channel row with live settings: status, autonomy level, voice family, target minutes | `channels` table | `packages/database/prisma/schema.prisma:2552-2584` |
| An immutable, versioned style guide per channel: visual style pack, caption style, music tone, pacing, script style, rules, profile | `channel_style_guides` | `packages/core/src/contracts/channel.ts:51-60, 62-68, 73-86, 88-103, 118-130` |
| A profile with identity, editorial, narrative, voice, visual, brand, thumbnail, production and publishing sections | profile contract | `packages/core/src/contracts/channel-profile.ts:49-72, 112-133, 168-181, 239-256, 261-288, 293-332, 341-361, 375-390, 394-409` |
| A new channel must state its creative fields; it cannot silently inherit the history channel's | `NewChannelProfile` | `packages/core/src/contracts/channel-profile.ts:477-501, 526-537` |
| Projects are pinned to the guide version they were made with, and adopt a newer one only on request | resolver | `modules/channel/src/resolve.ts:97-111, 155-176, 195-223` |
| Per-channel cast library, style anchors and brand registry | library assets carry `channelId` | `schema.prisma:1039-1060`; `modules/channel/src/brand.ts:75-104` |
| Per-channel storage prefixes | storage keys | `packages/providers/src/storage.ts:107` (`projects/<projectId>/...`), `modules/animation/src/assets.ts:18` (`library/channels/<channelId>/...`), `modules/animation/src/channel/say-what-seed.ts:70` (`library/brand/<set>/v<n>`) |
| Per-channel image model, look pass mark, video cap, animation cap and episode cap | `production` section | `packages/core/src/contracts/channel-profile.ts:375-390` |
| Per-channel autonomy level and voice family | route | `apps/api/src/routes/judge.ts:87-104` |
| Per-channel length | route | `apps/api/src/routes/studio.ts:122-129` |
| Per-channel publishing connection | routes | `apps/api/src/routes/studio.ts:79-103` |
| Per-channel visual policy (medium, framing, lighting, shading, presence) read by the animation stage | `visualPolicy(profile)` | `modules/animation/src/visual-policy.ts:34-39` |
| Channel rules read by the Judge, the Ideas agent and the animation prompts | | `modules/judge/src/rubrics.ts:252-263, 303-304`; `modules/judge/src/ideas.ts:379`; `modules/animation/src/stage/prompts.ts:50`; `modules/animation/src/stage/direction.ts:90` |
| Design intent, written down | architecture §19 | `docs/ARCHITECTURE.md:2703` onward |
| A planned isolation test with a synthetic third channel | Stage 6 | `docs/IMPLEMENTATION_PLAN.md:223-234` |
| Planned cost attribution by channel and monthly caps | Stage 5 item 6 | `docs/IMPLEMENTATION_PLAN.md:216` |

### 1.2 Channel routes that exist

`apps/api/src/routes/animation.ts`: put a project in a channel (200), guide status and adopt (211, 214), list channels (222), create a channel (231), read the guide (240), add a rule (246), set the script style (256), replace the profile (269), review notes (278), read the cast (286, read-only).

Service functions with no route: `setStyleAnchors` (`modules/animation/src/channel/service.ts:222-243`), `channelBrandAssets` and `presenterMascotAssets` (`modules/channel/src/brand.ts:75, 134`; their only callers are the seed, the cast import and the look bench).

Service functions that do not exist at all: edit the style pack, music tone, pacing or captions of an existing guide; remove or retire a rule; set a channel's status.

### 1.3 Production today (read with GET only)

- Two channels. `history-economics`: ACTIVE, L0, guide v4, one project, 17 characters. `say-what`: ACTIVE, L0, guide v1, no projects, one character (the presenter, approved). Both rows have target minutes 8 to 15.
- One project, `tulip-mania`, at VOICE_REVIEW, in the history channel.
- Say What?'s guide: curiosity style, no rules, style anchors both null, video cap 16, episode cap 110, 6 colours, 3 fonts, 45 brand assets all registered.
- The project judge endpoint reports `capUsd: 15, capSource: "platform"` with the autopilot switch on. The platform video ceiling in force is therefore 15.
- Health: worker embedded in the web process; the music, video, render and publishing providers are MOCK; the AI, research, voice, image and storage providers are real.

---

## 2. What is missing or wrong, ranked by how much it hurts the owner

### 2.1 Folding to Say What? only cannot be done cleanly (the owner's first ask)

1. **A channel's status is enforced in one place.** Only the ideas scheduler and the inbox filter read it (`modules/judge/src/scheduler.ts:50`, `modules/judge/src/ideas.ts:523`). The autopilot, the job runner, a manual pitch, packaging and publishing never look at it. A paused channel still produces if anything starts a job.
2. **No route or dashboard control sets the status.** `CHANNEL_STATUSES` exists (`packages/core/src/contracts/channel.ts:17`) and the list route returns it (`apps/api/src/routes/animation.ts:224`), but nothing writes it. Production's history channel is still ACTIVE.
3. **Every deploy re-creates the history channel.** `seedAnimationLibrary` creates `history-economics` when it is missing (`modules/animation/src/channel/seed.ts:41-56`), and the deploy seed then puts Tulip Mania in it whenever that project has no channel (`apps/api/src/seed.ts:43-52`). Deleting the channel detaches its projects (KI-49), so the next deploy puts everything back.
4. **A project with no channel is produced as History & Economics.** The resolver falls back to the history profile and the documentary style (`modules/channel/src/resolve.ts:71-73, 84-89`). The New project form allows an empty channel (`apps/web/src/pages/ProjectsPage.tsx:84, 129`). After the fold the default must be the one production channel, or a channel must be required.
5. **Tulip Mania cannot simply move.** Moving a started project to another channel is refused: it must be rewound to IDEA first (`modules/animation/src/channel/service.ts:150-179`). Its research and script were made under the history guide; its 17 cast items belong to the history channel's library.
6. **Internal channels are ordinary channels.** The look bench creates a real channel row, `look-bench`, from the history guide (`modules/animation/src/bench/look.ts:236-240`). The in-flight bench adds `look-bench-say-what` (`/home/user/vidgen-lb/modules/animation/src/bench/look.ts:528-533`). The schema has no kind or internal flag, so the dashboard will list them beside real channels.
7. **The history profile is the code-wide default.** It is what `ChannelProfile.parse({})` returns (`packages/core/src/contracts/channel-profile.ts:545`), and it is the fallback in the visual policy (`modules/animation/src/visual-policy.ts:87`), the Ideas prompt (`modules/judge/src/ideas.ts:162`), the commissioning rubric (`modules/judge/src/rubrics.ts:107`), packaging (`modules/judge/src/packaging.ts:121, 188, 407, 445, 469, 495`), upload defaults (`modules/judge/src/youtube.ts:105`) and research (`modules/research/src/config.ts:78-92`). SW-015 chose to keep it in code (`docs/DECISIONS.md`, SW-015). That is fine as a golden-file anchor, but it means "no channel" is never neutral.

### 2.2 A channel cannot be made or shaped from the dashboard

1. **New channel is a raw JSON form.** Slug, name, niche and a JSON textarea (`apps/web/src/pages/ChannelsPage.tsx:41-97`). The template is the history channel's guide with blanks (`apps/web/src/channel-template.ts:10-18`). On a phone this is not usable.
2. **No profile view or editor.** The API has `PUT /api/channels/:ref/profile` (`apps/api/src/routes/animation.ts:269-276`), but the web client has no call for it (`apps/web/src/api.ts:391-421`). The channel page shows the guide read-only (`apps/web/src/pages/ChannelPage.tsx:287-335`).
3. **Brand assets are invisible.** No route lists them and no page shows them. This is the owner's stated complaint. The reader already exists (`modules/channel/src/brand.ts:75-104`).
4. **No control for:** style anchors, style pack text, banned looks, music tone, pacing, caption style, channel voice (the autonomy form sends only the level, `apps/web/src/pages/ChannelPage.tsx:95-127`), channel status, or removing a rule (rules are add-only, `ChannelPage.tsx:337` onward).
5. **The cast page is read-only** (`ChannelPage.tsx:419` onward; `apps/api/src/routes/animation.ts:286-316`).
6. **The project list carries no channel field**, so the owner cannot see which channel a production belongs to at a glance. (Not re-verified at fbffada.)

### 2.3 A channel's brand, presenter, fonts and voice are code plus the container image

1. **Say What? is a source file.** Its profile, brand file list, presenter, voice identity and caps are constants in `modules/channel/src/channels/say-what.ts` (26-30, 73-75, 108-119, 138-143, 156-165, 170-172, 184-300, 313-335). The voice provider key and voice id are in code there (156-165).
2. **Brand files reach storage only through a channel-specific seed.** `seedSayWhat` (`modules/animation/src/channel/say-what-seed.ts:330` onward, called from `apps/api/src/seed.ts:55`) reads files that the image build copies in (`Dockerfile:79-88`). There is no upload path. A third channel's artwork needs a commit, an image build and a new seed function.
3. **The presenter rig is drawn for one mascot's anatomy.** The layer ids are that mascot's parts: backpack, hood, question mark, antennae, casing, vents, screen (`packages/render/src/compositions/mascot-rig.ts:228-251`). The moving parts (254), the pivots (280-291), the canvas (35, 718) and the figure box (763) are constants. The expression, pose, mouth and sting sets are fixed lists (`packages/core/src/contracts/render-spec.ts:605, 619, 628, 635`). A registry that lacks any of those roles is an error (`modules/channel/src/brand.ts:134-153`).
4. **The lower third has one palette and two font families fixed in code** (`packages/render/src/compositions/lower-third.tsx:14-30`), "whatever the style pack" (its own comment, lines 10-11). The profile already has `brand.colors` and `brand.fonts`; the lower third does not read them.
5. **Fonts are a code list plus installed files.** Four families (`packages/render/src/fonts.ts:23-27`; `packages/render/src/compositions/fonts.ts:4-6, 18-22`; `Dockerfile:100-106`). Any other family fails the render (`packages/render/src/fonts.ts:74-82`).
6. **An anthology channel without this exact mascot cannot render its frame (in flight).** The frame render requires the presenter's vector set and two named logo roles, else a non-retryable error (`/home/user/vidgen-b5/modules/episode-media/src/frame-render.ts:110, 377-382`). `presence: 'none'` exists for single films, but the anthology frame has no presenter-free path.
7. **Episode packaging has a font-name special case and a history default (in flight)** in `/home/user/vidgen-b6` (a `/bebas/i` metric adjustment and `HISTORY_ECONOMICS_PROFILE.thumbnail` as the fallback in `composeEpisodeThumbnail`).

### 2.4 Writing style is a closed list, and channel rules never reach the writers

1. **Three styles, all code.** `SCRIPT_STYLES = ['DOCUMENTARY', 'ANIMATED_EXPLAINER', 'CURIOSITY_DOCUMENTARY']` (`packages/core/src/contracts/script-style.ts:19`). The channel page offers exactly those three (`apps/web/src/pages/ChannelPage.tsx:253-285`). A fourth style is a code change and a deploy.
2. **One of the three carries Say What?'s slogan.** The curiosity style says "say what?" in its prompt blocks (`script-style.ts:82, 89, 97, 110`) and its Judge criteria (`157, 164`, criterion id `say-what-moment`). A third channel that picks it is judged on another channel's catchphrase. The explainer style bakes in "cut-out cartoon history channel" (`script-style.ts:46-79`).
3. **Base prompts all say "documentary"** (`modules/script/src/prompts.ts:61, 78, 133, 216, 247, 269, 289, 311, 314`; `modules/judge/src/rubrics.ts:22, 34`). The Ideas prompt asks for "documented history" and flags `CONTESTED_HISTORY` for every channel (`modules/judge/src/ideas.ts:171, 182`). KI-43 and KI-15 already log this leak.
4. **Channel writing rules reach the Judge but not the writers.** The script stage reads only the style and the fiction-device policy (`modules/script/src/stage.ts:128-129`); the story stage reads style, framing and minutes (`modules/story/src/style.ts:29`); the storyboard reads the style (`modules/storyboard/src/stage.ts:76`). The Judge then scores the result against the rules (`modules/judge/src/rubrics.ts:252-263`). The owner's rule is written once and enforced only by send-backs, which costs money and time.
5. **Single films ignore the channel's personality, audience, promise and delivery.** Only the episode frame writer reads them (`modules/script/src/episode.ts:777-786`).
6. **Pass marks are global constants.** Default pass at 5 (`modules/judge/src/rubrics.ts:13`); guide-rule criteria at weight 1, pass at 6 (`rubrics.ts:285`).

### 2.5 Two channels cannot fairly produce at once

1. **One queue, strict first-in-first-out, no notion of channel.** The claim is `ORDER BY run_after, created_at ... LIMIT 1` (`packages/pipeline/src/queue.ts:44-50`). A channel that queues ten jobs is served before another channel's one.
2. **One worker loop by default.** `WORKER_CONCURRENCY` defaults to 1 (`apps/api/src/env.ts:62`; `apps/api/src/container.ts:222`; `packages/pipeline/src/runner.ts:92`). At 1, one long render blocks every job of every channel.
3. **The worker is inside the web process.** The runner, ideas scheduler and publisher start in `apps/api/src/server.ts:42-46`; `worker.ts:24` starts only the runner (KI-30, KI-31). A render competes with the dashboard for the same machine.
4. **"One render at a time" is per project or per episode only.** Per project: `modules/animation/src/stage/service.ts:81-83, 114-115`. Per episode: an autopilot hold, "not a new setting" (`docs/design/ANTHOLOGY_EPISODES.md:1274, 1323`). Above concurrency 1, nothing stops two channels rendering together on one machine. There is no job class and no server-wide heavy-work limit.
5. **The autopilot's lock is in memory with no sweep** (`modules/judge/src/autopilot.ts:191-193`; KI-29). A restart mid-run strands a project until something else touches it. With two channels running, this happens twice as often.
6. **Work outside the queue is invisible to it.** Ideas generation runs in-process, not as a job, and does not check channel status (`modules/judge/src/ideas.ts:352-362`). The scheduler walks channels one after another in one tick (`modules/judge/src/scheduler.ts:47-70`), so a slow channel delays the next.
7. **One publishing loop, one upload at a time, first-in-first-out across channels, one shared daily quota** (`modules/judge/src/publisher.ts:24, 228-234`). No per-channel cadence.
8. **One provider per kind for the whole server** (`apps/api/src/env.ts:66-76`), with shared rate limits and voice concurrency (`env.ts:113-117`).

### 2.6 Money is global

1. **A channel cap can only lower the platform ceiling, and the override is silent.** `bounded` returns the platform value whenever the channel's is higher (`modules/judge/src/budget.ts:82, 88-92`). Say What? asks for 16 (`modules/channel/src/channels/say-what.ts:172`); production enforces 15 and labels it "platform". The owner set 16 and gets 15 without being told why.
2. **Stage cost ceilings are global and are not clamped to the channel's cap** (`apps/api/src/env.ts:121, 127, 131, 139, 153`; `apps/api/src/container.ts:179-206`). Their defaults add up to more than a video cap.
3. **The cap is checked only when the autopilot starts a step**, and there is no monthly cap per channel or for the server (KI-63).
4. **The ledger has no channel and no episode.** `ProviderCall` has project and job only (`schema.prisma:988-1032`). Library calls are written with no project (`modules/animation/src/ledger.ts:17-22`), and Ideas calls with no scope at all (`modules/judge/src/ideas.ts:383`; KI-64). Spend per channel cannot be reported.
5. **Step estimates, send-back limits and the default video cap are constants** (`modules/judge/src/budget.ts:34-45, 56, 155-166`). The in-flight episode budget adds a fixed frame reserve (`/home/user/vidgen-a5a/modules/judge/src/episodes/budget.ts`, about line 30).
6. **Spend is summed by project only** (`budget.ts:174-178`).

### 2.7 Closed creative lists and one animation engine

| List | Values today | Evidence |
|---|---|---|
| Formats | single film, anthology | `packages/core/src/contracts/channel-profile.ts:77` |
| Research lens | economic history, general | `channel-profile.ts:207, 219` (default is economic history) |
| Lighting | flat-even, dramatic | `channel-profile.ts:272` |
| Shading | none, cel | `channel-profile.ts:273` |
| Presence | every scene, presenter only, none | `channel-profile.ts:275` |
| Thumbnail layouts | three | `channel-profile.ts:337` |
| Stage motion | cartoon, calm | `packages/core/src/contracts/render-spec.ts:137` |
| Caption presets | subtitle, shorts | `packages/core/src/contracts/channel.ts:62-68` (three stored fields are not rendered: KI-55) |
| Render style fallback | the cartoon style, bold captions | `render-spec.ts:177-209`; `modules/animation/src/stage/spec.ts:96-101` |

- **One production animation path.** The stage template plus mapped document, map, timeline, chart and motion templates (`modules/animation/src/stage/plan.ts:945-1021`; `modules/animation/src/stage/job.ts:580-598`). A different animation style (for example whiteboard, paper collage, or footage-led) has nowhere to plug in.
- **The look bench proves only the built-in looks.** The main branch bench is the history guide and its anchor files (`modules/animation/src/bench/look.ts:236-240`); the in-flight bench has two hard-coded profiles (`/home/user/vidgen-lb/modules/animation/src/bench/look.ts:59-64, 79-95`). A new channel's look cannot be benchmarked on its own guide.
- **Research defaults are sized for the history channel** (`modules/research/src/config.ts:78, 81, 84-92, 101-123`).

### 2.8 Global models, thresholds and schedules

Only the image model and the look pass mark are per channel. Everything else is one value for the server. The full list is in section 3.

### 2.9 A note on an existing rule conflict

`apps/api/src/env.ts:73-99` and `apps/api/src/seed.ts:55` contain vendor names and model identifiers in code, which the standing rule forbids. This is existing state, outside this audit's scope. I name it so it is not mistaken for something this report proposes.

---

## 3. Global settings that should be per channel or have a per-channel override

Source: `apps/api/src/env.ts` and `apps/api/src/container.ts`.

| Setting | env.ts | Where it is wired | Today | Should be |
|---|---|---|---|---|
| `WORKER_CONCURRENCY` | 62 | container.ts:222 | 1 for the server | Stay global, plus a per-channel share and a heavy-job limit (section 4) |
| Job poll, attempts, lock | 61, 63-64 | container.ts:214-226 | global | Stay global |
| Provider per kind | 66-76 | container.ts | one for all channels | Stay global for now; per-channel voice and image choices already go through profile families |
| `AI_MODEL` | 80 | several | global | Per-channel override by role, from a platform allow-list |
| Voice limits and concurrency | 113-117 | container.ts:188 | global | Stay global (provider limit), but share fairly |
| `RESEARCH_MAX_COST_USD` (40), `RESEARCH_MAX_SOURCES` | 121, 123 | container.ts:179 | global | Per-channel override, clamped to the channel's remaining budget |
| `STORY_MAX_COST_USD` (15) | 127 | container.ts:182 | global | Same |
| `SCRIPT_MAX_COST_USD` (15), `SCRIPT_MODELS`, `SCRIPT_NARRATION_MODES` | 131, 133, 135 | container.ts:183-186 | global | Same; narration mode is a writing-style choice and belongs in the profile |
| `STORYBOARD_MAX_COST_USD` (5), `STORYBOARD_MODELS` | 139, 141 | container.ts:190-192 | global | Same |
| `ANIMATION_MAX_COST_USD` (3), `ANIMATION_MODEL`, `ANIMATION_QA_MODEL` | 153, 155, 159 | container.ts:194-206 | global (the channel's animation cap can only lower it) | Per-channel override; honour a higher channel value with owner approval |
| `ANIMATION_RENDER_CONCURRENCY` | 157 | container.ts:198 | global | Stay global (machine limit) |
| `ANIMATION_LOOK_THRESHOLD` (6) | 161 | container.ts:194-201 | global, with a per-channel override already in the profile | Done; show it in the dashboard |
| `AUTOPILOT_ENABLED` | 165 | container.ts:211, 213 | one switch for the server | Keep as the master switch; add a per-channel pause (status) that is actually enforced |
| `STUDIO_MAX_VIDEO_COST_USD` (15) | 167 | container.ts:209-211 | platform ceiling; a channel cannot exceed it | Keep as ceiling, but surface the override and add monthly caps |
| `JUDGE_MODEL`, `PACKAGER_MODEL`, `IDEAS_MODEL`, `QA_MODEL` | 169, 178, 180, 192 | container.ts:207-212 | global | Per-channel override by role, from an allow-list |
| Publishing client and token key | 173-176 | container.ts:209 | one client, per-channel connection | Fine as is |
| `IDEAS_AUTOGENERATE`, `IDEAS_INTERVAL_MINUTES` (360), `IDEAS_MIN_WAITING` (3) | 182-186 | container.ts:213 | global | Per-channel cadence and minimum waiting |
| Ideas batch size 5 | not in env | container.ts:213 (literal) | hard-coded | Per channel |
| `EPISODES_ENABLED` | 190 | container.ts | global | Global switch plus the channel's own formats (already per channel) |
| Human gates | not in env | `modules/judge/src/autopilot.ts:96` (`['RESEARCH']`) | constant | Per channel, within what the autonomy level allows |
| Autonomy levels above L1 | not in env | `autopilot.ts:99` (L2 and L3 run as L1) | unbuilt | Out of scope here; note only |
| Judge pass marks | not in env | `modules/judge/src/rubrics.ts:13, 285` | constants | Per-channel override within a safe range (as the look pass mark already has) |
| Send-back limits, step estimates | not in env | `modules/judge/src/budget.ts:34-45, 155-166` | constants | Per-channel override; estimates learned from the ledger |
| Publishing cadence | none | `modules/judge/src/publisher.ts:228-234` | none | Per-channel schedule (days and times), still behind Gate 2 |
| Pitch length | channel row | `modules/judge/src/ideas.ts:381, 494` | the row's 8 to 15 minutes | The format's own minutes (an anthology story is shorter than the row default) |

Production values of these variables were not read (not allowed). The one value production's API reveals is the video ceiling in force: 15.

---

## 4. Fairness and isolation when two channels produce at once

| Area | Isolated per channel? | Evidence | Risk when two channels run |
|---|---|---|---|
| Storage keys | Yes | `storage.ts:107`, `assets.ts:18`, `say-what-seed.ts:70` | None found. The music library is shared by design |
| Cast library and style anchors | Yes | `MediaAsset.channelId`, guide anchors (`channel.ts:51-60`) | None found, but anchors cannot be set without code |
| Brand registry | Yes | `brand.ts:75-104` | None found |
| Guide and profile | Yes, pinned per project | `resolve.ts:97-111, 155-176` | None found |
| Job queue | No | `queue.ts:44-50` | The busier channel starves the other |
| Worker capacity | No | `env.ts:62`, `runner.ts:92` | One long render stops all channels at concurrency 1 |
| Render exclusivity | Per project and per episode only | `stage/service.ts:81-83, 114-115`; `ANTHOLOGY_EPISODES.md:1323` | Two channels' renders can overlap above concurrency 1 and exhaust the machine |
| Autopilot lock | Per process, in memory | `autopilot.ts:191-193` (KI-29) | A restart strands work in both channels |
| Ideas scheduler | Serial per tick, in-process | `scheduler.ts:47-70`, `ideas.ts:352-362` | A slow channel delays the next; calls bypass the queue |
| Budgets | Per project only | `budget.ts:82-109, 174-178` | No channel can be given a monthly allowance; one channel can spend the server's whole budget |
| Ledger | Per project and job | `schema.prisma:988-1032` | Spend by channel cannot be reported; library and ideas spend is unattributed |
| Publishing | One loop, shared quota | `publisher.ts:24, 228-234` | One channel's backlog delays the other's upload |
| Provider rate limits | Shared | `env.ts:113-117` | One channel's burst slows the other |
| Channel status | Read in two places | `scheduler.ts:50`, `ideas.ts:523` | A paused channel still consumes capacity |

Summary: data isolation is good. Capacity, money and scheduling are not isolated at all.

---

## 5. Proposals

Sizes: S is up to a day, M is a few days, L is a week or more. Every database change below is additive. None spends money, publishes or changes an external system. None changes the approved Say What? identity: where a proposal touches the presenter or brand, Say What?'s current constants become its stored manifest and must render byte-identically, guarded by the existing golden files.

### P1. Channel lifecycle: make "one channel for now" real (M)

Why: the owner's first ask. Today nothing can pause or retire the history channel, and deploys bring it back.

- Add `PUT /api/channels/:ref/status` and a service function; enforce status in the autopilot, a manual pitch, packaging start and publishing (a paused or archived channel starts nothing new; running jobs finish).
- Add an additive `kind` column (`PRODUCTION`, `INTERNAL`) so bench channels are hidden from the dashboard and from schedulers.
- Change the seed: create the history channel only on an empty database (or behind a flag), and never re-home a project into an archived channel.
- Make "no channel" resolve to the single production channel when exactly one is active, or require a channel on the New project form.
- Show the channel on the project list.

Files: `apps/api/src/routes/animation.ts`, `modules/animation/src/channel/service.ts`, `modules/judge/src/autopilot.ts`, `modules/judge/src/ideas.ts`, `modules/judge/src/publisher.ts`, `modules/animation/src/channel/seed.ts`, `apps/api/src/seed.ts`, `modules/animation/src/bench/look.ts`, `packages/database/prisma/schema.prisma` (additive), `apps/web/src/pages/ChannelsPage.tsx`, `ChannelPage.tsx`, `ProjectsPage.tsx`, `apps/web/src/api.ts`.
Depends on: the owner's decision on Tulip Mania and the history channel's cast (open question 1). Keep `HISTORY_ECONOMICS_PROFILE` in code as the golden-file default.

### P2. Channel settings API and a phone-first channel editor (L)

Why: the owner must control a channel from the dashboard, and the API already accepts a whole profile.

- Web: a channel page in sections (Identity, Format and length, Writing, Look, Voice, Brand, Money, Publishing, Rules), each a form over the existing profile route, saving a new guide version with a note.
- API and service: one `setGuideContent`-style function with routes for the style pack (name, prompt fragment, banned looks), music tone, pacing and captions; retire a rule; set anchors (expose `setStyleAnchors`); set the channel voice from the page (the route exists).
- Replace the JSON template with neutral templates.

Files: `modules/animation/src/channel/service.ts`, `apps/api/src/routes/animation.ts`, `apps/web/src/api.ts`, `apps/web/src/pages/ChannelPage.tsx` (split into components), `apps/web/src/pages/ChannelsPage.tsx`, `apps/web/src/channel-template.ts`, `packages/core/src/contracts/channel.ts`.
Depends on: nothing. Can ship section by section.

### P3. Brand kit: see it first, then add to it (S for view, M for upload)

Why: the owner cannot see Say What?'s brand assets at all.

- Step 1 (S): `GET /api/channels/:ref/brand` built on `channelBrandAssets`, returning each role, version, approval state and a signed preview link; a Brand section on the channel page showing logo, mascot heads, poses and mouths, colours and fonts. Read-only.
- Step 2 (M): upload and register a file to a role as a new brand-set version in state `awaiting-owner`; approve it from the dashboard (recorded as a decision). The approved Say What? set is never overwritten; a new version sits beside it.
- Generalise `say-what-seed.ts` into a `registerBrandFile` function that the seed and the route share.

Files: `modules/channel/src/brand.ts`, `modules/animation/src/channel/say-what-seed.ts`, `apps/api/src/routes/animation.ts` (or a new `routes/brand.ts`), `apps/web/src/api.ts`, `apps/web/src/pages/ChannelPage.tsx`.
Depends on: step 2 needs an upload path to storage and an approval record. Credentials stay in environment configuration and are never returned.

### P4. Writing styles as channel data, and rules that reach the writers (S first step, L in full)

Why: "each channel has its own script style" is the owner's standing wish; today it means one of three.

- First step (S to M): pass the channel's writing rules and its identity (personality, audience, promise, delivery) into the script, story and storyboard prompts. Gate it by a profile flag that defaults off for existing guides, so current golden files do not move.
- Full step (L): a `CUSTOM` style whose prompt blocks and Judge criteria are stored on the guide; the three built-ins become presets a channel can copy and edit. Move the slogan out of the curiosity style's shared text and into Say What?'s own stored criteria, with identical resulting prompt text for Say What?. Neutral wording in the base prompts for custom styles only.

Files: `packages/core/src/contracts/script-style.ts`, `packages/core/src/contracts/channel.ts`, `modules/script/src/prompts.ts`, `modules/script/src/stage.ts`, `modules/story/src/style.ts`, `modules/storyboard/src/stage.ts`, `modules/judge/src/rubrics.ts`, `modules/judge/src/ideas.ts`, `apps/web/src/pages/ChannelPage.tsx`.
Depends on: P2 for the editor. Golden files for the two existing channels must stay byte-identical.

### P5. Presenter and on-screen brand as data (L)

Why: a third channel's own characters, or no presenter, is blocked in code.

- A rig manifest stored with the brand set: layer ids, moving parts, pivots, canvas, and the expression, pose and mouth sets. Say What?'s manifest is today's constants.
- A presenter-free anthology frame (title cards and narration) when `presence` is `none`.
- Lower-third colours and font families from `brand.colors` and `brand.fonts`.
- Fonts loaded from the brand registry at render time, with licence metadata, instead of a code list and installed files.

Files: `packages/render/src/compositions/mascot-rig.ts`, `packages/render/src/compositions/lower-third.tsx`, `packages/render/src/fonts.ts`, `packages/render/src/compositions/fonts.ts`, `packages/core/src/contracts/render-spec.ts`, `modules/channel/src/brand.ts`, `Dockerfile`, and after it merges the episode frame render (`modules/episode-media/src/frame-render.ts`).
Depends on: P3 step 2; the in-flight episode media and packaging branches landing first. No other channel's mascot or artwork may be copied into a new set.

### P6. Fair scheduling across channels (M, plus an owner decision)

Why: at one worker, one channel's render stops the other; above one, renders collide.

- Claim by round-robin across channels instead of pure first-in-first-out (join job to project to channel, or an additive `channel_id` on jobs).
- Job classes: a server-wide limit of one heavy render, with light jobs (research, script, judge) free to run beside it.
- A durable autopilot sweep at start-up and on a timer (closes KI-29).
- Move ideas generation into the queue so it is visible, retried and counted.
- Optional: run the worker as its own service (closes KI-30 and KI-31).

Files: `packages/pipeline/src/queue.ts`, `packages/pipeline/src/runner.ts`, `packages/database/prisma/schema.prisma` (additive), `modules/judge/src/autopilot.ts`, `modules/judge/src/scheduler.ts`, `modules/judge/src/ideas.ts`, `apps/api/src/server.ts`, `apps/api/src/worker.ts`, `apps/api/src/container.ts`.
Depends on: a second service is recurring spend and needs the owner's approval (open question 3). The rest does not.

### P7. Money by channel (M)

Why: the owner cannot give a channel a budget or see what a channel cost.

- Additive `channel_id` and `episode_id` on `provider_calls`; fill them on every write, including library and ideas calls (closes KI-64).
- A monthly cap per channel and one for the server; check before every paid step, not only when the autopilot starts one (closes KI-63).
- Clamp each stage's ceiling to the channel's remaining budget.
- Show the cap honestly: "channel asks 16, platform allows 15", with the platform ceiling raised only by the owner.

Files: `packages/database/prisma/schema.prisma`, `packages/providers` (ledger writer), `modules/animation/src/ledger.ts`, `modules/judge/src/budget.ts`, `modules/judge/src/ideas.ts`, `packages/core/src/contracts/channel-profile.ts`, `apps/api/src/routes/judge.ts`, `apps/web/src/pages/ChannelPage.tsx`.
Depends on: this is Stage 5 item 6 in the plan; this proposal pulls it forward.

### P8. Per-channel overrides for the global settings (M)

Why: section 3. Different channels need different pass marks, cadence and cost ceilings.

- Extend the profile's production section (or add an operations section): model by role chosen from a platform allow-list held in environment configuration, Judge pass marks and send-back limits within safe ranges, ideas cadence and batch size, publishing cadence, human gates.
- Each stage reads "channel value if stated, else platform value".

Files: `packages/core/src/contracts/channel-profile.ts`, `apps/api/src/container.ts`, `apps/api/src/env.ts`, stage config readers in `modules/research`, `modules/story`, `modules/script`, `modules/storyboard`, `modules/animation`, `modules/judge/src/rubrics.ts`, `modules/judge/src/budget.ts`, `modules/judge/src/scheduler.ts`, `modules/judge/src/publisher.ts`.
Depends on: P2 for the controls; P7 for the money items. Model identifiers stay in configuration and stored data, never in code.

### P9. Open the closed creative lists that block a new look (M each, L together)

Why: a different animation style has nowhere to plug in.

- Stage motion and caption presets as stored style data with the two current presets as defaults; render the three caption fields that are stored but ignored (KI-55).
- A general research lens built from the profile's focus areas; no economics default for a new channel.
- Thumbnail layouts as parameterised templates.
- A generic look bench that runs on any channel's own guide and anchors, on an internal channel.
- A registry of animation engines keyed by the profile's medium, with the current stage engine as the only entry at first.

Files: `packages/core/src/contracts/render-spec.ts`, `packages/core/src/contracts/channel-profile.ts`, `packages/core/src/contracts/channel.ts`, `modules/animation/src/stage/spec.ts`, `plan.ts`, `job.ts`, `modules/animation/src/bench/look.ts`, `modules/judge/src/packaging.ts`, `modules/research/src/config.ts`.
Depends on: P1 (internal channels) for the bench; the in-flight look bench branch.

### P10. New-channel wizard with a readiness checklist (M)

Why: minimum friction. The owner should start a channel on a phone and see what is still missing before it can produce.

- Steps: name and promise, format and length, writing style, look (style pack and anchors), presenter or none, voice, money, publishing connection.
- A readiness list on the channel page: voice chosen, anchors set, brand files approved, caps set, connection made, look bench passed. Autonomy above L0 is offered only when the list is complete.
- New channels start at L0 and private publishing, as now.

Files: `apps/web/src/pages/ChannelsPage.tsx`, a new wizard component, `apps/web/src/api.ts`, `apps/api/src/routes/animation.ts` (a readiness endpoint).
Depends on: P2, P3; P9 for the bench item.

### P11. The channel-isolation test with a synthetic third channel, landed early (M)

Why: it turns this report into a failing checklist that goes green as the proposals land, and it protects single films and the existing pipeline.

- A third channel with a made-up format mix, no presenter, a custom style and its own colours, run through the pipeline in mock mode beside the two real channels; assert no history or Say What? text, asset, font or default appears in its prompts or render spec, and that its jobs are served in fair order.

Files: new `apps/api/src/channel-isolation.int.test.ts` (already named in `docs/IMPLEMENTATION_PLAN.md:234`).
Depends on: nothing to write it; it passes fully only after P4, P5 and P6.

### Suggested order

P1 and P3 step 1 first (they answer the owner's two direct complaints and are small). Then P2. Then P7 and P6 (safety before a second channel is switched on). Then P4, P5, P9, P8, P10, with P11 written early and kept red until they land.

---

## 6. Open questions for the owner

1. History & Economics: archive it (kept, hidden, produces nothing), keep it as a hidden template, or delete it? What happens to Tulip Mania and the 17 cast items made in its style: left in the archived channel, or restarted as a Say What? story?
2. Should the platform video ceiling be raised to at least 16 so Say What?'s own cap is honoured, or should a channel cap above the ceiling need the owner's explicit approval each time?
3. Is a separate worker service acceptable recurring spend, so renders stop competing with the dashboard? If not, fair claiming and a single heavy-render limit still help.
4. Must a future channel's presenter reuse the current rig's layout (same parts, new artwork), or bring its own layout? The second is much more work.
5. Is per-channel model choice wanted at all, or only per-channel pass marks, cadence and budgets?
6. Should a third channel be allowed to choose a brand-new format (for example short clips or lists), or are single film and anthology enough for now?
7. Should bench and test channels be hidden from the dashboard entirely, or shown under a separate heading?

---

## 7. What a brand-new third channel cannot get from the dashboard today, ordered by how badly it blocks

Assume a channel with a different format mix, its own characters or no presenter, a different animation style and a different writing style.

**Blocked outright: needs a code change and a deploy**

1. **Its own presenter artwork.** Brand files reach storage only through a seed written for one channel, from files built into the image (`say-what-seed.ts:330`, `Dockerfile:79-88`). No upload exists.
2. **A presenter with a different body.** The rig's layers, pivots, expressions, poses and mouths are one mascot's (`mascot-rig.ts:228-291`, `render-spec.ts:605-643`).
3. **An anthology with no presenter.** The in-flight frame render requires the mascot set and two logo roles (`vidgen-b5 .../frame-render.ts:110, 377-382`).
4. **Its own writing style.** The list is three code constants; one carries another channel's slogan (`script-style.ts:19, 82-110, 157`).
5. **Its own animation style.** One stage engine, two motion presets (`render-spec.ts:137`; `stage/plan.ts:945-1021`).
6. **Its own fonts.** Four bundled families; anything else fails the render (`render/src/fonts.ts:23-27, 74-82`).
7. **Its own on-screen colours in the lower third.** Fixed palette and families (`lower-third.tsx:14-30`).
8. **A format other than single film or anthology** (`channel-profile.ts:77`).
9. **Style anchors for a consistent look.** The service function has no route (`service.ts:222-243`); Say What?'s own anchors are still null on production.
10. **A look benchmark on its own guide.** The bench is hard-wired to the built-in looks (`bench/look.ts:236-240`).

**Possible only outside the dashboard: API call or pasted JSON**

11. **Creating it.** Raw JSON modelled on the history channel (`ChannelsPage.tsx:41-97`, `channel-template.ts:10-18`).
12. **Editing its profile** (identity, formats, commissioning criteria, research focus, visual policy, thumbnail, caps, publishing defaults). The route exists; the dashboard has no call (`api.ts:391-421`).
13. **Its channel voice.** The route accepts it; the form sends only the level (`ChannelPage.tsx:95-127`).

**Not possible anywhere after creation**

14. **Changing its style pack, banned looks, music tone, pacing or captions.** No service function or route.
15. **Removing or retiring a rule.** Add-only (`service.ts:208-214`).
16. **Pausing or retiring it.** No route; status barely enforced (`scheduler.ts:50`).
17. **Seeing its brand kit.** No route, no page (`brand.ts:75-104` has no API caller).
18. **Managing its cast library.** The page is read-only (`ChannelPage.tsx:419`).

**Works, but with another channel's or the server's values**

19. **Writing rules reaching the writers.** Judge only, so the channel pays in send-backs (`script/src/stage.ts:128-129` against `rubrics.ts:252-263`).
20. **Its personality and audience in single-film scripts.** Read only by the episode frame writer (`episode.ts:777-786`).
21. **A video cap above the platform ceiling.** Silently replaced (`budget.ts:82`).
22. **A monthly budget and a spend report.** No channel on the ledger, no channel cap (`schema.prisma:988-1032`; KI-63, KI-64).
23. **Its own stage cost ceilings, models, Judge pass marks and send-back limits.** Global (section 3).
24. **Its own ideas cadence and batch size, and publishing cadence.** Global or absent (`env.ts:182-186`, `container.ts:213`, `publisher.ts:228-234`).
25. **A fair share of the worker.** Global first-in-first-out, one loop by default (`queue.ts:44-50`, `env.ts:62`).
26. **A research lens that is neither economic history nor general, and thumbnail layouts beyond three** (`channel-profile.ts:207, 337`).
27. **Neutral wording.** Base prompts say "documentary" and the Ideas prompt says "documented history" for every channel (`script/src/prompts.ts:61-314`, `ideas.ts:171, 182`; KI-43).
