# API to dashboard gap audit (api-ui-gaps)

Date: 2026-12-04. Branch read: `ccr-d2d27e6c-lnf0fe` at `e30539f` (`/home/user/vidgen`), plus the in-flight worktrees (read only). Production read with GET only.

Goal measured against: "the owner can do everything from the dashboard and never needs a terminal", on a phone, for several channels at once.

## How this was done, and what was not verified

- Every `app.get/post/put/patch/delete` in `apps/api/src/routes/*.ts` was listed (126 routes) and matched to `apps/web/src/api.ts` (the only API client) and then to every caller of each client method in `apps/web/src/**`. Direct URL uses in the web app (two `href`s) were searched separately.
- The in-flight worktrees were diffed against the integration branch for anything under `apps/` and for new exported services.
- Service classes and exported service functions in `modules/*` and `packages/pipeline` were listed and compared with the routes.
- Production facts come from `GET /api/health`, `/api/channels`, `/api/projects`, `/api/projects/tulip-mania`, `/api/inbox`, `/api/channels/say-what/guide`, `/api/channels/say-what/cast`, `/api/publications`, `/api/media/:id`.
- Not verified: no tests, typecheck, build or browser were run (the machine is overloaded and the task forbids it), so nothing here is a claim about how a page looks on a phone, only about what the code renders and calls. `EPISODES_ENABLED` in production could not be read (it is not exposed by any GET and deployment variables are off limits). The `vidgen-a5a` worktree has no commits and no uncommitted changes beyond the integration branch, so there was nothing of A5a to map. `vidgen-b6` has an uncommitted change in `modules/judge/src/publisher.ts` (`approveEpisode`); it was read as work in progress.

---

## 1. What exists

### 1.1 Dashboard pages

`apps/web/src/main.tsx:30-46` registers 16 routes on 14 pages:

| Path | Page | What it is |
|---|---|---|
| `/` | `ProjectsPage` | A table of every project, and a "New project" form |
| `/projects/:id` | `ProjectPage` | Overview: stage strip, next actions, Judge panel, jobs, cost, approvals, activity |
| `/projects/:id/research` `/story` `/script` `/voice` `/storyboard` `/animation` | one page each | The stage workbenches |
| `/inbox` | `InboxPage` | Ideas waiting (Gate 1), finished videos (Gate 2) |
| `/channels`, `/channels/:ref` | `ChannelsPage`, `ChannelPage` | Channel list and a new-channel form; one channel |
| `/writing` | `WritingPage` | House style corpus |
| `/voice-profiles[/:id]`, `/visual-profiles[/:id]` | profile libraries | Global voice and visual profile libraries |

There is no episode page, no brand page, no system or settings page, no look-bench page, no publications page, and no cross-production board.

The header is `Documentary Engine V1` with five links (`apps/web/src/components/Layout.tsx:27-44`).

### 1.2 Route map: every route and who uses it

"Client" is the method in `apps/web/src/api.ts`. "Used by" is file:line of each caller. **None** means nothing in the dashboard calls it.

#### `routes/health.ts`

| Route | Line | Client | Used by |
|---|---|---|---|
| GET `/api/health` | 12 | `health` | `Layout.tsx:17`, `NextStep.tsx:47`, `ProjectPage.tsx:320,534`, `ChannelPage.tsx:655`, `VoicePage.tsx:436` |

#### `routes/projects.ts`

| Route | Line | Client | Used by |
|---|---|---|---|
| GET `/api/projects` | 26 | `projects` | `ProjectsPage.tsx:12` |
| POST `/api/projects` | 28 | `createProject` | `ProjectsPage.tsx:89` |
| GET `/api/projects/:id` | 39 | `project` | `ProjectPage.tsx:34`, `ResearchPage.tsx:27`, `StoryPage.tsx:64`, `ScriptPage.tsx:26`, `VoicePage.tsx:92`, `StoryboardPage.tsx:44`, `AnimationPage.tsx:24` |
| POST `/api/projects/:id/jobs` | 42 | `enqueueJob` | `ProjectPage.tsx:325` |
| POST `/api/projects/:id/approvals` | 74 | `approve` | `ProjectPage.tsx:327`, `ResearchPage.tsx:170`, `StoryPage.tsx:229`, `ScriptPage.tsx:196`, `VoicePage.tsx:237` |
| GET `/api/projects/:id/research` | 83 | `research` | `ResearchPage.tsx:26` |
| POST `/api/projects/:id/rewind` | 92 | `rewind` | `ProjectPage.tsx:329`, `StoryPage.tsx:231` |

#### `routes/jobs.ts`

| Route | Line | Client | Used by |
|---|---|---|---|
| GET `/api/jobs/:id` | 11 | none | **None** |
| POST `/api/jobs/:id/retry` | 19 | `retryJob` | `ProjectPage.tsx:536`, `StoryPage.tsx:230`, `ScriptPage.tsx:197`, `angles.tsx:40`, `storyboard-actions.tsx:175` |

#### `routes/story.ts`

| Route | Line | Client | Used by |
|---|---|---|---|
| GET `/api/projects/:id/story` | 35 | `story` | `StoryPage.tsx:70` |
| PATCH `/api/story-candidates/:id` | 47 | `updateCandidate` | `StoryPage.tsx:490` |
| POST `/api/projects/:id/story/mine` | 57 | `mineStory` | `StoryPage.tsx:218` |
| PUT `/api/projects/:id/story/selection-order` | 69 | `reorderSelection` | `StoryPage.tsx:722` |
| PATCH `/api/content-opportunities/:id` | 76 | `updateOpportunity` | `opportunities.tsx:99` |
| GET `/api/projects/:id/content-package` | 92 | none | **None** (the POST form is used) |
| POST `/api/projects/:id/content-package` | 102 | `contentPackage` | `opportunities.tsx:232` |
| POST `/api/projects/:id/story/architecture` | 108 | `buildArchitecture` | `StoryPage.tsx:222`, `angles.tsx:413` |
| POST `/api/projects/:id/story/architecture/revise` | 126 | `reviseArchitecture` | `revision.tsx:125`, `angles.tsx:413` |
| POST `/api/projects/:id/story/angles` | 135 | `exploreAngles` | `angles.tsx:79` |

#### `routes/script.ts` and `routes/writing.ts`

| Route | Line | Client | Used by |
|---|---|---|---|
| GET `/api/projects/:id/script` | script 39 | `script` | `ScriptPage.tsx:30` |
| POST `/api/projects/:id/script` | 48 | `generateScript` | `ScriptPage.tsx:167` |
| POST `.../script/revise` | 57 | `reviseScript` | `ScriptPage.tsx:171`, `script.tsx:158` |
| POST `.../script/refine` | 66 | `refineScript` | `ScriptPage.tsx:176` |
| POST `.../script/narrate` | 75 | `narrateScript` | `ScriptPage.tsx:181` |
| POST `.../script/fact-check` | 84 | `factCheckScript` | `ScriptPage.tsx:185` |
| GET `.../script/versions/:version/editorial` | 93 | `scriptEditorial` | `editorial.tsx:313` |
| POST `.../script/restore` | 102 | `restoreScript` | `script.tsx:400` |
| GET `.../script/compare` | 109 | `compareScripts` | `script.tsx:399` |
| GET `.../script/voice-plan` | 118 | `voicePlan` | **None** (the client method has no caller) |
| PATCH `/api/script-blocks/:id` | 127 | `updateScriptBlock` | `script.tsx:312` |
| PUT `/api/script-sections/:id/order` | 137 | `reorderScriptBlocks` | `script.tsx:157` |
| PATCH `/api/script-sections/:id` | 147 | `reviewScriptSection` | `script.tsx:156` |
| GET `/api/writing/corpus` | writing 22 | `writingCorpus` | `WritingPage.tsx:21` |
| POST `.../script/versions/:version/house-candidates` | 25 | `proposeHouseCandidates` | `script.tsx:401` |
| POST `/api/writing/examples/:id/decision` | 43 | `decideWritingExample` | `WritingPage.tsx:119` |

#### `routes/voice.ts`

| Route | Line | Client | Used by |
|---|---|---|---|
| GET `/api/projects/:id/voice` | 75 | `voice` | `VoicePage.tsx:101,510` |
| POST `.../voice/plan` | 82 | `voiceRunPlan` | `VoicePage.tsx:731` |
| POST `.../voice/runs` | 89 | `createVoiceRun` | `VoicePage.tsx:836` |
| POST `.../voice/experiments` | 97 | `createVoiceExperiment` | `VoicePage.tsx:835,1019` |
| POST `/api/voice/runs/:id/regenerate` | 105 | `regenerateVoice` | `VoicePage.tsx:590`, `voice.tsx:311` |
| POST `/api/voice/runs/:id/approve-all` | 112 | `approveAllTakes` | `VoicePage.tsx:437` |
| POST `/api/voice/generations/:id/decision` | 118 | `decideTake` | `voice.tsx:308` |
| PATCH `/api/voice/pronunciations/:id` | 123 | `updatePronunciation` | `VoicePage.tsx:1213` |
| GET `/api/voice/profiles` | 130 | `voiceProfiles` | `VoiceProfilesPage.tsx:31` |
| POST `/api/voice/profiles` | 136 | `createVoiceProfileFamily` | `voice-profiles.tsx:363` |
| GET `/api/voice/profiles/:id` | 144 | `voiceProfile` | `VoiceProfilesPage.tsx:243`, `VoicePage.tsx:1325` |
| PATCH `/api/voice/profiles/:id` | 150 | `updateVoiceProfileFamily` | `VoiceProfilesPage.tsx:115,206` |
| POST `/api/voice/profiles/:id/versions` | 161 | `newVoiceProfileVersion` | `voice-profiles.tsx:365` |
| POST `/api/voice/profiles/:id/duplicate` | 170 | `duplicateVoiceProfile` | `voice-profiles.tsx:364` |
| POST `/api/voice/runs/:id/save-profile` | 184 | `saveRunAsProfile` | `voice-profiles.tsx:623` |
| GET `/api/projects/:id/voice/selection` | 200 | `voiceSelection` | **None** (the Voice view carries it) |
| PUT `/api/projects/:id/voice/selection` | 207 | `setVoiceSelection` | `VoicePage.tsx:1340`, `voice-profiles.tsx:628` |
| GET `/api/voice/voices` | 217 | `voices` | `voice-profiles.tsx:333` |
| GET `/api/voice/audio/:id` | 219 | none | Played through URLs the Voice view returns |
| GET `/api/voice/assemblies/:id/audio` | 225 | none | Played through URLs the Voice view returns |
| GET `/api/projects/:id/voice/moment` | 232 | `voiceMoment` | `VoicePage.tsx:271` |
| GET `/api/projects/:id/voice/timeline` | 241 | none | **None** |
| GET `/api/voice/assemblies/:id/timeline` | 248 | none | **None** |

#### `routes/storyboard.ts` and `routes/visual.ts`

| Route | Line | Client | Used by |
|---|---|---|---|
| GET `/api/projects/:id/storyboard` | sb 44 | `storyboard` | `StoryboardPage.tsx:48`, `AnimationPage.tsx:29` |
| GET `.../storyboard/inputs` | 51 | `storyboardInputs` | `StoryboardPage.tsx:49` |
| POST `.../storyboard/generate` | 57 | `generateStoryboard` | `storyboard-actions.tsx:212` |
| POST `/api/storyboards/:id/regenerate-beats` | 65 | `regenerateBeats` | `storyboard-shots.tsx:209` |
| POST `/api/storyboards/:id/approach` | 73 | `switchApproach` | `storyboard-actions.tsx:322`, `storyboard-overview.tsx:123` |
| POST `/api/storyboards/:id/edits` | 81 | `editStoryboard` | `storyboard.tsx:80` |
| POST `/api/storyboards/:id/retime` | 89 | `retimeStoryboard` | `storyboard-actions.tsx:354` |
| POST `/api/storyboards/:id/restore` | 97 | `restoreStoryboard` | `storyboard-actions.tsx:379` |
| POST `/api/storyboards/:id/decision` | 105 | `decideStoryboard` | `storyboard-actions.tsx:416` |
| POST `/api/shots/:id/decision` | 118 | `decideShot` | `storyboard-shots.tsx:264` |
| GET `/api/visual/catalog` | vis 42 | `visualCatalog` | `VisualProfilesPage.tsx:37`, `visual-profiles.tsx:444` |
| GET `/api/visual/profiles` | 45 | `visualProfiles` | `VisualProfilesPage.tsx:36`, `visual-profiles.tsx:443` |
| POST `/api/visual/profiles` | 51 | `createVisualProfileFamily` | `visual-profiles.tsx:279` |
| GET `/api/visual/profiles/:id` | 60 | `visualProfile` | `VisualProfilesPage.tsx:224`, `visual-profiles.tsx:452` |
| PATCH `/api/visual/profiles/:id` | 66 | `updateVisualProfileFamily` | `VisualProfilesPage.tsx:105,187` |
| POST `/api/visual/profiles/:id/versions` | 77 | `newVisualProfileVersion` | `visual-profiles.tsx:281` |
| POST `/api/visual/profiles/:id/duplicate` | 87 | `duplicateVisualProfile` | `visual-profiles.tsx:280` |
| GET `/api/projects/:id/visual/selection` | 97 | `visualSelection` | **None** |
| PUT `/api/projects/:id/visual/selection` | 103 | `setVisualSelection` | `visual-profiles.tsx:462` |

#### `routes/animation.ts` (renders, channels, guide, cast, music, media)

| Route | Line | Client | Used by |
|---|---|---|---|
| GET `/api/projects/:id/animation/estimate` | 131 | `animationEstimate` | `AnimationPage.tsx:30`, `animation.tsx:108`, `NextStep.tsx:49` |
| POST `/api/projects/:id/animation/renders` | 141 | `startRender` | `animation.tsx:112` |
| GET `/api/projects/:id/animation/renders` | 154 | `renders` | `AnimationPage.tsx:28` |
| GET `/api/animation/renders/:id` (`?spec=true`) | 160 | `render` | **None** |
| POST `/api/animation/renders/:id/notes` | 170 | `addRenderNote` | `animation.tsx:488` |
| POST `/api/review-notes/:id/rule` | 180 | `noteToRule` | `review-notes.tsx:33` |
| POST `/api/review-notes/:id/dismiss` | 189 | `dismissNote` | `review-notes.tsx:34` |
| PUT `/api/projects/:id/channel` | 200 | `setProjectChannel` | `animation.tsx:56`, only while the project has no channel (`animation.tsx:52`) |
| GET `/api/projects/:id/channel-guide` | 211 | `projectChannelGuide` | `ProjectPage.tsx:183` |
| POST `/api/projects/:id/channel-guide/adopt` | 214 | `adoptChannelGuide` | `ProjectPage.tsx:186` |
| GET `/api/channels` | 222 | `channels` | `ChannelsPage.tsx:10`, `ChannelPage.tsx:40,178`, `ProjectsPage.tsx:86`, `animation.tsx:52` |
| POST `/api/channels` | 231 | `createChannel` | `ChannelsPage.tsx:49` (the guide is pasted as JSON, `ChannelsPage.tsx:86`) |
| GET `/api/channels/:ref/guide` | 240 | `channelGuide` | `ChannelPage.tsx:39` |
| POST `/api/channels/:ref/guide/rules` | 246 | `addGuideRule` | `ChannelPage.tsx:340` |
| PUT `/api/channels/:ref/guide/script-style` | 256 | `setScriptStyle` | `ChannelPage.tsx:256` |
| PUT `/api/channels/:ref/profile` | 269 | none | **None** (no client method exists) |
| GET `/api/channels/:ref/review-notes` | 278 | `reviewNotes` | `ChannelPage.tsx:395`, `animation.tsx:486` |
| GET `/api/channels/:ref/cast` | 286 | `cast` | `ChannelPage.tsx:420` |
| GET `/api/music/tracks` | 321 | `tracks` | `ChannelPage.tsx:503` |
| POST `/api/music/tracks` | 332 | `uploadTrack` | `ChannelPage.tsx:563` |
| GET `/api/music/emporium/import` | 358 | `emporium` | `ChannelPage.tsx:657` |
| POST `/api/music/emporium/import` | 361 | `importEmporium` | `ChannelPage.tsx:660` |
| GET `/api/media/:id` | 391 | none | `<video>` and `<img>` URLs that views return |

#### `routes/judge.ts`

| Route | Line | Client | Used by |
|---|---|---|---|
| GET `/api/projects/:id/judge` | 32 | `judgePanel` | `judge.tsx:29`, `animation.tsx:442` |
| POST `/api/projects/:id/judge` | 38 | `askJudge` | `judge.tsx:34,35` |
| POST `/api/animation/renders/:id/judge` | 60 | `askJudgeAboutRender` | `animation.tsx:444` |
| POST `/api/projects/:id/autopilot/run` | 79 | `runAutopilot` | `judge.tsx:36` |
| PUT `/api/channels/:ref/autonomy` | 87 | `setChannelAutonomy` | `ChannelPage.tsx:97`, sending `{ level }` only |

#### `routes/studio.ts` (ideas, inbox, packaging, publishing)

| Route | Line | Client | Used by |
|---|---|---|---|
| GET `/api/inbox` | 23 | `inbox` | `InboxPage.tsx:15`, `Layout.tsx:19` |
| GET `/api/ideas` | 25 | `ideas` | `ChannelPage.tsx:177` |
| POST `/api/channels/:ref/ideas/generate` | 28 | `generateIdeas` | `ChannelPage.tsx:193` (count fixed at 5) |
| GET `/api/idea-batches/:id` | 37 | `ideaBatch` | `ChannelPage.tsx:184` |
| POST `/api/ideas/:id/decision` | 40 | `decideIdea` | `ideas.tsx:47` |
| GET `/api/projects/:id/package` | 50 | none | **None** (the inbox carries the package) |
| POST `/api/projects/:id/package` | 53 | `packageVideo` | `package.tsx:24` |
| PUT `/api/packages/:id/title` | 61 | `chooseTitle` | `package.tsx:25` (radio buttons over the generated titles only) |
| PUT `/api/packages/:id/thumbnail` | 68 | `chooseThumbnail` | `package.tsx:26` |
| GET `/api/channels/:ref/connection` | 79 | `connection` | `ChannelPage.tsx:131` |
| GET `/api/channels/:ref/youtube/connect` | 82 | none | `<a href>` at `ChannelPage.tsx:153,165` |
| GET `/api/oauth/youtube/callback` | 91 | none | The sign-in's redirect target |
| DELETE `/api/channels/:ref/connection` | 103 | `disconnect` | `ChannelPage.tsx:133` |
| POST `/api/projects/:id/publish` | 109 | `publish` | `publish.tsx:14` (Inbox only) |
| GET `/api/publications` | 119 | `publications` | **None** (the client method has no caller) |
| PUT `/api/channels/:ref/length` | 122 | `setChannelLength` | `ChannelPage.tsx:196` |

#### In-flight: `/home/user/vidgen-lb/apps/api/src/routes/bench.ts` (not merged)

| Route | Line | Client | Used by |
|---|---|---|---|
| POST `/api/animation/look-bench` | 337 | none | **None** |
| GET `/api/animation/look-bench` | 406 | none | **None** |
| POST `/api/animation/look-bench/:runId/cancel` | 420 | none | **None** |
| GET `/api/animation/look-bench/:runId` | 434 | none | **None** |
| GET `/api/animation/look-bench/:runId/files/*` | 442 | none | **None** |

The look-bench branch changes nothing under `apps/web`. It will also create two internal channels (`look-bench`, `look-bench-say-what`: `vidgen-lb/modules/animation/src/bench/look.ts:58,60`), which `GET /api/channels` will list like any other (`routes/animation.ts:222-225` has no filter).

### 1.3 Totals

- 126 routes on the integration branch; 5 more when the look bench merges.
- 11 routes nothing in the dashboard uses: `GET /api/jobs/:id`, `GET .../content-package`, `GET .../script/voice-plan`, `GET .../voice/selection`, `GET .../voice/timeline`, `GET /api/voice/assemblies/:id/timeline`, `GET .../visual/selection`, `GET /api/animation/renders/:id`, `PUT /api/channels/:ref/profile`, `GET /api/projects/:id/package`, `GET /api/publications`. Nine of them are harmless reads. Two matter to the owner: the channel profile cannot be changed from the dashboard, and nothing shows what happened to an approved upload.
- 5 client methods with no caller: `publications`, `render`, `voicePlan`, `voiceSelection`, `visualSelection` (`apps/web/src/api.ts:397,378,299,330,367`).

### 1.4 What the other in-flight branches add at the API or dashboard level

| Worktree | Routes or pages added | New service surface with no route yet |
|---|---|---|
| `vidgen-a3` (commissioning) | none | Judge COMMISSION gate internals only |
| `vidgen-a4` (pitch, guard, Gate 1) | none | `EpisodeService.pitch` (`modules/judge/src/episodes/service.ts:191`), `ensurePitched` (286), `decide` (312). `EpisodePitchInput` is `{ stories?, capUsd? }` only (`packages/core/src/contracts/episode.ts:148-151`): no brief |
| `vidgen-b4` | A comment in `routes/script.ts` and one sentence in `ScriptPage.tsx:278` | none |
| `vidgen-b5` (episode media) | none | Stage factories for frame render, assembly, QA (jobs; to be wired by A7) |
| `vidgen-b6` (packaging, publishing) | none | `Packager.packageEpisode` (`packaging.ts:826`), `proposeSchedule` (1535), `Publisher.approveEpisode` (`publisher.ts:236`, uncommitted) |
| `vidgen-a5a` | none (no changes yet) | none |
| `vidgen-lb` | the 5 routes above | none |

A7 (not started) is planned to add `/api/episodes` list, get, decision, final, resume, budget, costs and production, the inbox cards and one episode page (`docs/design/ANTHOLOGY_EPISODES.md:1924`). The plan gives A the whole of `apps/**` (`ANTHOLOGY_EPISODES.md:1957`), so any dashboard work has to be sequenced with A7 or kept to new files.

### 1.5 Production today (GET only)

- Two channels: `history-economics` (status `ACTIVE`, L0, guide v4, 1 project, 17 characters) and `say-what` (status `ACTIVE`, L0, guide v1, 0 projects, 1 character). "Paused" is expressed only by L0; the status column still says `ACTIVE`.
- One project, Tulip Mania: status `VOICE_REVIEW`, progress 42%, the Storyboard stage shown as "not started", while it has 11 animation renders and one of them sits in the inbox as a finished video. Spend 47.22 USD against a cap of 15 USD (the platform ceiling, as the project detail reports it).
- Inbox: 5 pitched ideas, all of the old channel; 1 video (Tulip Mania, the Judge says "not ready").
- `GET /api/publications` returns `[]`.
- Say What?'s guide v1 holds a full profile: 6 brand colours, 3 fonts, 45 brand assets, `videoCapUsd 16`, `episodeCapUsd 110`, default privacy `private`, honest titles on, thumbnail layouts and colours, voice delivery.
- The Say What? presenter's sprite URL in the cast library, `/api/media/e79545dc-…`, answers **404** (see 2.1).
- `/api/health` reports `mockMode: true` although the AI, research, voice, image and storage providers are real (known issue KI-09).

---

## 2. What is missing or wrong, ranked by how much it hurts the owner

### 2.1 Say What?'s brand is registered but invisible, and the one picture that is shown is broken (the owner's direct complaint)

- The registry exists: `channelBrandAssets` (`modules/channel/src/brand.ts:75`) reads the channel's logos, mascot set, mouths and fonts. Its only callers are the seed (`modules/animation/src/channel/say-what-seed.ts:374,400,414`). No route returns it.
- The profile's brand section (colours, fonts, 45 assets with licence and source) is in the guide the channel page already loads, but `ChannelPage.tsx:58-66` renders only autonomy, publishing account, ideas, script style, look, music tone, pacing, captions, rules, notes, cast and music. Nothing reads `content.profile`.
- The files cannot be served even if a page asked for them. `GET /api/media/:id` serves only `VIDEO_CLIP`, `IMAGE`, `MUSIC` and `RENDER` (`routes/animation.ts:55,394`); the brand files are stored as `VECTOR` and `FONT` (`say-what-seed.ts:40`, `:258`).
- Consequence already live: the cast library route builds the presenter's `spriteUrl` from its base asset (`routes/animation.ts:310`), which is the vector master, and `ChannelPage.tsx:442` puts it in an `<img>`. Production returns 404 for it (checked: `/api/media/e79545dc-d124-4fb1-97ad-084130fd6893` and a head asset both 404). The only Say What? artwork on the dashboard is a broken image.

### 2.2 There is no honest, single view of where each video is and how far along it is

- Progress is derived from the project status alone (`packages/core/src/stages.ts:26-41`, weights at `:43-56`). The animated render is a side job that never moves the status (`AnimationPage.tsx:73`), and packaging and publishing are separate tables. So a film with a finished render shows 42% and "Storyboard: not started" (production, 1.5).
- The stage strip has nine stages (Research, Story, Script, Voice, Storyboard, Assets, Timeline, QA, Final: `packages/core/src/labels.ts:129-139`). The chain the owner was told about has thirteen steps (Discover, Research, Evaluate, Commission, Script, QA, Narrate, Plan Visuals, Generate Visuals, Edit, Render, Independent QA, Publishing Package). Four of the nine (Assets, Timeline, QA, Final) belong to a path that is still mock; the real path's render, Judge verdict, package and upload appear nowhere on the strip.
- The home list cannot be read per channel. `ProjectSummaryView` has no channel, kind, episode or archived field (`packages/core/src/views.ts:70-86`); `listProjects` returns every row with no filter (`apps/api/src/views.ts:101-105`); `GET /api/projects` takes no query (`routes/projects.ts:26`). Even `ProjectDetailView` carries no channel (the project page makes a second call, `ProjectPage.tsx:183`).
- When episodes arrive, every story project and frame project (kinds `EPISODE_STORY`, `EPISODE_FRAME`, archived ones included) will be one more row in this flat table: a six-story episode is seven rows with nothing tying them together.
- "Who has the ball" (the autopilot is working, it waits for the owner, it failed) is computed per project (`AutopilotStateView`, `packages/core/src/contracts/judge.ts:205-226`) and shown only on that project's page (`judge.tsx:52-66`). No list shows it.
- The list is a six-column table that scrolls sideways (`ProjectsPage.tsx:32-65`); its Runtime column reads a table nothing writes (KI-08).

### 2.3 A channel cannot be paused, archived or folded from anywhere

- The column exists: `channels.status` with `ACTIVE`, `PAUSED`, `ARCHIVED` (`schema.prisma:546-550`, `:2557`). Readers exist: the ideas scheduler (`modules/judge/src/scheduler.ts:50`), the inbox's autonomous-channel list (`modules/judge/src/ideas.ts:523`), and A4's pitch refusal for an archived channel. Nothing writes it: the only two `channel.update` calls outside the seed set the length (`routes/studio.ts:126`) and the autonomy level and voice (`routes/judge.ts:94`).
- A channel cannot be renamed or have its niche changed (no route; the seed's comments describe a slug change "by a person", which today means by hand in the database).
- The inbox ignores channel status and level: it lists every `PITCHED` idea and every finished render (`ideas.ts:521`, `:526`). The old channel's five ideas and its test video stay in the owner's inbox, and the five ideas are the header badge's count (`Layout.tsx:20`).
- An idea has no way out except approve or deny. The `EXPIRED` status exists (`schema.prisma:2937-2945`) and nothing sets it. Denying the five would record five "why not" lessons that are untrue.
- A project cannot change channel once it has started (`modules/animation/src/channel/service.ts:165-169`), so Tulip Mania cannot be moved under Say What?; it can only be left where it is.
- A finished video cannot be dismissed from the inbox. It leaves only when its project reaches `APPROVED` or `PUBLISHED`, or a publication exists (`ideas.ts:532-533`). A test render stays forever.

### 2.4 The channel profile, which is what makes channels different, cannot be seen or edited

- Everything that distinguishes one channel from another lives in the profile: identity and presenter, commissioning criteria, narrative framing and fiction policy, voice delivery, visual medium, lighting, presence and the visual profile family, brand, thumbnail style, budgets, publishing defaults (`packages/core/src/contracts/channel-profile.ts:59-410`).
- One route writes it, and it takes the whole profile at once with every creative field stated (`routes/animation.ts:269`, `SetChannelProfileInput` at `packages/core/src/contracts/channel.ts:190`). The dashboard has no client method for it and shows none of it.
- The channel's voice is API-only. The route accepts `voiceProfileFamilyId` (`routes/judge.ts:87-97`, `packages/core/src/contracts/judge.ts:158-164`); the page sends only the level (`ChannelPage.tsx:97`). The Voice page tells the owner to "set the channel's voice" (`VoicePage.tsx:1398`) and the channel page calls it a live setting (`ChannelPage.tsx:56`), with no control for it. Say What? requires an explicit voice (`voice.requireExplicit: true` in production).
- The channel's visual profile family is a field inside the profile (`channel-profile.ts:279`): API-only, whole profile.
- Budgets are in the profile's production section (`channel-profile.ts:375-391`): the per-video cap, the per-render cap, the episode cap, the look bar. Raising any of them means a whole-profile PUT from a terminal.
- Publishing defaults (privacy, category, made-for-kids, disclosure line, honest titles: `channel-profile.ts:394-410`) and the thumbnail style: the same.
- The guide's own base fields (look fragment and banned looks, caption style, music tone profile, pacing) can be set only when the channel is created. No service function changes them afterwards: `modules/animation/src/channel/service.ts` writes a new version only for a rule (208), anchors (222), script style (246) and the profile (331). A rule cannot be edited or removed.
- Creating a channel needs a hand-written JSON guide in a textarea (`ChannelsPage.tsx:85-86`), with the old channel's guide as the template. On a phone that is a terminal by another name.

### 2.5 A production cannot be paused, cancelled, archived, renamed or given more budget

- No pause or hold for a project. The only brake is setting its whole channel to L0, which stops every production of the channel.
- No cancel. A queued job is cancelled only as a side effect of a rewind (`packages/pipeline/src/project-service.ts:1310`). A running job, a running render included, cannot be stopped (the look bench has a cancel; production renders do not).
- No archive. `projects.archived_at` exists (`schema.prisma:789`) for rejected candidates and denied pitches; no route sets it and no list filters on it.
- No edit. There is no `PATCH /api/projects/:id`: title, working title, topic, description and target minutes are fixed at creation.
- No budget control per production. The cap a project runs under is the channel's or the platform's (`routes/animation.ts:128`, `AutopilotStateView.budget`). The Judge panel shows spend against the cap only while the channel is above L0 (`judge.tsx:52-65`; at L0 no budget line is shown at all) and offers nothing to do about it. The platform ceilings are environment values (`apps/api/src/env.ts:153,167`).
- Rewind and retry exist and work from the dashboard (`ProjectPage.tsx:507-523`, `:536`), but only from inside a project.

### 2.6 Episodes have no API and no page, and a pitch cannot carry the owner's brief

- `EpisodeService` (A4) has no route; the container does not hold it (`apps/api/src/container.ts:20-51`); the web app has no episode code at all.
- The pitch input has no brief (`vidgen-a4/packages/core/src/contracts/episode.ts:148-151`), so the pilot the owner chose (three named stories under "fixes that backfired", SW-017) cannot be asked for. `docs/DECISIONS.md:447-450` already records this as a package to add after A4.
- The film path has the same gap: `GenerateIdeasInput` is `{ count }` only (`packages/core/src/contracts/studio.ts:43`), and the dashboard fixes the count at 5 (`ChannelPage.tsx:193`). The owner cannot say "pitch me ideas about X".
- A7's planned routes cover Gate 1, Gate 2, resume, budget, costs and production. They do not include starting a pitch, cancelling an episode, or pausing one on purpose.

### 2.7 Gate 2 and publishing are half a loop

- No reject. The inbox card for a finished film offers "Package it" and "Approve for publishing" (`InboxPage.tsx:84-85`). There is no way to say "no, and here is why"; a review note can be written on the Animation page, two taps away, and it does not clear the card.
- Nothing shows an upload. `api.publications` has no caller; no page shows a publication's status, its error, or the link to the uploaded video. A failed upload silently puts the video back in the inbox (`ideas.ts:533` excludes only non-failed publications).
- A scheduled upload cannot be cancelled or moved, and a failed one cannot be retried: `Publisher` has `approve`, `list` and the loop (`modules/judge/src/publisher.ts:159,206,229`) and nothing else.
- The owner cannot write their own title. The API accepts any title (`ChooseTitleInput`, `packages/core/src/contracts/studio.ts:193`; `publish` takes `title`), and the publisher's refusal says "choose or write one" (`publisher.ts:185`), but the panel offers only radio buttons over the generated titles (`package.tsx:99-100`) and `PublishControl` sends no title (`publish.tsx:14`). The description and tags cannot be edited at all (no route).

### 2.8 The inbox is not "everything that waits for me"

- It holds ideas and finished videos only (`InboxView`, `packages/core/src/contracts/studio.ts:136-142`).
- It does not hold: a project standing at a gate that is the owner's (every gate at L0), an escalation by the Judge at L1 with its reason, a failed production, a production stopped by its budget, a channel that cannot narrate because it has no voice, a publishing account whose sign-in stopped working (`ConnectionSection` shows it only on that channel's page, `ChannelPage.tsx:161`).
- It has no channel filter and no per-channel counts.

### 2.9 Studio-wide settings live only in the environment, and the dashboard cannot even show them

- The autopilot's kill switch (`env.ts:165`), the platform ceilings (`:153`, `:167`), the ideas scheduler's switch, interval and floor (`:182-186`), the episodes switch (`:190`), which stages are real.
- `/api/health` exposes providers and real stages but none of the above (`routes/health.ts:25-35`). The autopilot switch is visible only as a sentence inside one project's Judge panel (`judge.tsx:50`).
- The banner says MOCK MODE whenever any provider slot is a mock (`routes/health.ts:32`, `Layout.tsx:50-55`), which is always (KI-09). A banner that is always on tells the owner nothing about what is real.
- There is no "stop everything" control for the owner.

### 2.10 The look bench is terminal-only

Five routes, no client, no page (1.2). Starting a run, watching its frames and scores, and cancelling it need curl. Its two internal channels will show up in the channel list, in the new-project channel menu (`ProjectsPage.tsx:129-136`) and, if they ever hold a render, in the inbox.

### 2.11 Library items can be looked at but not managed

- Cast: the library is read-only on the page. No approve, retire or redraw of a character, pose, prop or set (`CastAssetStatus` has `DRAFT`, `APPROVED`, `RETIRED`, `REJECTED`: `schema.prisma:568-575`). `CastLibrary.ensureCharacter/ensurePose/ensureProp/ensureSet` (`modules/animation/src/cast/service.ts:190-328`) run only inside a render.
- Style anchors: `setStyleAnchors` (`channel/service.ts:222`) and `importStyleAnchor` (`cast/anchors.ts:18`) are called only by the seed and the bench.
- Music: a track can be uploaded but not disabled, re-tagged or marked as claimed. `tagTrack` (`modules/animation/src/music/library.ts:109`) has no caller at all.

### 2.12 Smaller things that add friction

- Copy and defaults from the old channel are hard-coded: the new-project form's category defaults to "Economic History" with a "South Sea Bubble" placeholder (`ProjectsPage.tsx:79,113`); the Animation page says every video is "a finished cut-out cartoon video" (`AnimationPage.tsx:73`, `animation.tsx:201`); the product is called "Documentary Engine" (`Layout.tsx:27`).
- The Judge's rubric for a gate cannot be read (`Judge.rubric`, `modules/judge/src/judge.ts:72`, has no route); the panel shows only a rubric version label.
- A render's spec is readable only through the API (`?spec=true`, `routes/animation.ts:160-167`).
- Jobs show raw JSON results in a sideways-scrolling table (`ProjectPage.tsx:543-592`).

### 2.13 Tables

#### Owner controls that exist only as an API call

| Control | Route | Why the dashboard cannot do it |
|---|---|---|
| Edit any channel profile section (identity, commissioning, narrative, voice delivery, visual, thumbnail, budgets, publishing) | PUT `/api/channels/:ref/profile` | No client method, no form; whole profile only |
| Set the channel's voice | PUT `/api/channels/:ref/autonomy` with `voiceProfileFamilyId` | The page sends `{ level }` only (`ChannelPage.tsx:97`) |
| Set the channel's visual profile family | PUT `/api/channels/:ref/profile` | Inside the profile |
| Raise or lower a channel's per-video, per-render or episode cap | PUT `/api/channels/:ref/profile` | Inside the profile |
| Change default privacy, honest titles, the disclosure line | PUT `/api/channels/:ref/profile` | Inside the profile |
| Create a channel | POST `/api/channels` | The form exists but needs a hand-written JSON guide |
| Run, watch and cancel the look bench | the five look-bench routes | No page |
| Write your own title | PUT `/api/packages/:id/title`, POST `/api/projects/:id/publish` | Only generated titles are offered |
| See an upload's status and link | GET `/api/publications` | No caller |
| Ask for a different number of ideas | POST `/api/channels/:ref/ideas/generate` `{ count }` | Fixed at 5 |
| Move a project to a channel when it already has one (before work starts) | PUT `/api/projects/:id/channel` | The control shows only for a project with no channel |
| Import chosen Emporium tracks only | POST `/api/music/emporium/import?only=` | The button imports all |
| Read a render's spec | GET `/api/animation/renders/:id?spec=true` | No caller |
| Connect the publishing account | GET `/api/channels/:ref/youtube/connect` | **Covered** (a link on the channel page); listed because the task named it |
| Set a channel's autonomy level, retry a job, rewind a project, choose a project's voice and visual profile | their routes | **Covered** by the dashboard; listed because the task named them |

#### Owner controls that do not exist at all (no route, and usually no service)

| Control | What exists underneath | What is missing |
|---|---|---|
| Pause, resume, archive a channel | `channels.status` column, read by the scheduler | Any writer; enforcement by the autopilot and the inbox |
| Fold one channel into another | nothing | A recorded fold; expiring its ideas; hiding it |
| Rename a channel, change its niche | columns | A route |
| Edit the guide's look, captions, music tone, pacing; edit or remove a rule | versioned guide | Service functions and routes |
| See a channel's brand assets | `channelBrandAssets`, the profile's brand section | A route, a page, and serving vector and font files |
| Register brand files for a new channel | the seed, for Say What? only | An upload path with licence and approval fields |
| Pause or resume one production | nothing for projects (`episodes.hold_reason` for episodes) | A hold the autopilot and paid routes respect |
| Cancel a production; cancel a running job or render | `CANCELLED` status, set only on rewind | A cancel route; a cooperative stop in the runner |
| Archive or unarchive a project | `projects.archived_at` | A route; list filters |
| Edit a project's title, topic, description, length | columns | A PATCH route |
| Give one production more budget | channel and platform caps only | A recorded grant (A6 plans grants for episodes) |
| Start an episode pitch, with a brief | `EpisodeService.pitch` (A4), no brief field | The route (not in A7's list) and the field |
| Steer an ideas batch with a brief | `IdeasService.generate` | A brief field |
| Cancel or hold an episode on purpose | `CANCELLED` status, `hold_reason` | Routes |
| Reject a finished film at Gate 2 with a reason; dismiss a test render | review notes only | A decision that clears the card and feeds the rules |
| Expire or bank an idea without "denying" it | `EXPIRED` status, never set | A route |
| Cancel or re-time a scheduled upload; retry a failed one | `Publication` rows | Service methods and routes |
| Edit the description and tags | `VideoPackage` row | A route |
| Approve, retire or redraw a cast item; set style anchors | statuses; `setStyleAnchors` | Routes (and a status-change function for cast) |
| Disable or re-tag a music track | `tagTrack` | A route |
| Stop everything (studio-wide) | an environment switch | A dashboard switch that can only reduce autonomy |
| See studio settings and ceilings | environment only | A read-only system view |
| One list of everything waiting for the owner | per-project state | An attention read model |
| A cross-channel cost view | per-project cost only | A per-channel, per-month roll-up |

#### Service methods and functions with no route

| Service | Where | Note |
|---|---|---|
| `channelBrandAssets`, `presenterMascotAssets` | `modules/channel/src/brand.ts:75,134` | Seed and render only |
| `setStyleAnchors`, `importStyleAnchor` | `modules/animation/src/channel/service.ts:222`, `cast/anchors.ts:18` | Seed and bench only |
| `tagTrack` | `modules/animation/src/music/library.ts:109` | No caller anywhere |
| `CastLibrary.ensureCharacter/ensurePose/ensureProp/ensureSet`, `character` | `modules/animation/src/cast/service.ts:190,241,301,328,368` | Render job only |
| `Judge.rubric` | `modules/judge/src/judge.ts:72` | No caller outside tests |
| `ProjectService.generateFrameScript` | `packages/pipeline/src/project-service.ts:645` | For the Director (A5b); no caller yet |
| `Publisher.tick` | `modules/judge/src/publisher.ts:229` | No "try the upload again now" |
| `IdeasScheduler.tick` | `modules/judge/src/scheduler.ts:47` | Timer only (per-channel "pitch ideas" covers the need) |
| `JobRunner.recoverAbandoned` | `packages/pipeline/src/runner.ts:121` | Automatic only |
| `VoiceService.qaOf` | `modules/voice/src/service.ts:858` | The Judge reads it; fine |
| `EpisodeService.pitch/ensurePitched/decide` | `vidgen-a4/modules/judge/src/episodes/service.ts:191,286,312` | A7 routes `decide`; `pitch` has no planned route |
| `Packager.packageEpisode`, `Publisher.approveEpisode`, `proposeSchedule` | `vidgen-b6/modules/judge/src/packaging.ts:826,1535`, `publisher.ts:236` | For A7's `final` route |
| Episode frame render, assembly and QA stage factories | `vidgen-b5/modules/episode-media/src/*` | Jobs; wired by A7 |

---

## 3. Proposals

Sizes as in the anthology plan: **S** up to 2 days, **M** 3 to 5 days, **L** 6 to 10 days. Every proposal keeps single films working, adds no paid call without the owner's confirmation, publishes nothing without Gate 2, and keeps credentials out of the dashboard. Migrations, where named, are additive.

A note on file conflicts: A6 owns `modules/judge/src/autopilot.ts`, A7 owns `apps/api/src/routes/episodes.ts`, `container.ts`, `server.ts`, `modules/judge/src/ideas.ts` (`inbox()`), `InboxPage.tsx` and the new `EpisodePage.tsx`, and B6 owns `packaging.ts` and `publisher.ts`. Proposals below say where they must wait; the ones marked "new files only" can start now.

### P1. Show the brand, and fix the broken mascot (S) — start now

- What: a read-only Brand section on the channel page: palette swatches with hex values, fonts with a live sample, logos, the mascot master, heads, poses, views and mouths as a gallery, each with its role, version, licence, source and approval. For Say What? it carries a "locked: approved identity (SW-013, SW-014)" label and has no edit control.
- API: `GET /api/channels/:ref/brand` returning the profile's brand section joined with `channelBrandAssets` (role, asset id, media URL, size, approval). Extend the media route to serve `VECTOR` and `FONT` assets that carry the brand registry marker or are a cast item's base asset, with their stored content type, `content-security-policy: sandbox` and `nosniff` on vector responses (they are shown through `<img>`, which runs no script; the header covers a direct open).
- Files: `apps/api/src/routes/animation.ts` (the served kinds and the check) or a new `apps/api/src/routes/channels.ts`; `apps/web/src/api.ts`; new `apps/web/src/components/brand.tsx`; `apps/web/src/pages/ChannelPage.tsx` (one line to mount it); one integration test for the route and the media kinds.
- Depends on: nothing. Fixes the live 404 at the same time.

### P2. The production board: where every video is, in the owner's words (M)

- What: replace the home table with a board, grouped by channel, one card per production: title, the chain as a 13-step strip with the current step marked, a plain-words line for who has the ball ("the autopilot is narrating", "waiting for you: the script", "failed at research: retry"), spend against cap, the last thing that happened and when. Filter chips per channel and for "needs me". The same strip replaces the nine-stage strip on the project page.
- Chain: a new pure function in core that maps facts to the thirteen steps: project status, the newest finished render, the Judge's verdict on it, the package, the publication. For example Render is done when a render succeeded; Independent QA when a FINAL or ANIMATION judgement passed; Publishing Package when a package exists; a fourteenth marker, Published, when the upload has a video id. Progress is computed from this, so Tulip Mania reads as "rendered, the Judge sent it back" and not 42%.
- API: additive fields on `ProjectSummaryView` (`channel`, `kind`, `episodeId`, `archivedAt`, `chain`, `ball`, `spendUsd`, `capUsd`, `activeJob`), and `GET /api/projects?channel=&state=&archived=`. `deriveStages` and `computeProgress` stay as they are for the tests that pin them; the new function sits beside them.
- Files: new `packages/core/src/production-chain.ts` (+ test); `packages/core/src/views.ts`; `apps/api/src/views.ts` (`listProjects`, one grouped query for the facts); `apps/api/src/routes/projects.ts`; `apps/web/src/pages/ProjectsPage.tsx`; `apps/web/src/components/StagePipeline.tsx`; `apps/web/src/pages/ProjectPage.tsx`.
- Depends on: nothing for films. Episode cards (an episode as one card with its stories nested, and story and frame projects hidden from the flat list) need A7's read model; build the card slot now and fill it after A7.

### P3. Channel lifecycle and the fold (M)

- What: Pause, Resume and Archive buttons on the channel page; rename and niche edit; and a "Fold into another channel" action that does what SW-015 decided.
- Rules: Paused means no new ideas, no new pitch, the autopilot starts nothing paid for its productions, its inbox items collapse under a "paused channels" fold; everything stays readable. Archived means hidden from lists and menus unless "show archived" is on, and read-only. Fold means: archive the source, record where it went, mark its pitched ideas `EXPIRED` with the reason "channel folded" (not denied, so no false lesson is taught), keep its projects as history reachable from the target's page under "Earlier work". Nothing is moved between guides, so no artwork or mascot crosses channels.
- API: `PUT /api/channels/:ref/status { status, reason }`, `PATCH /api/channels/:ref { name?, niche? }`, `POST /api/channels/:ref/fold { into }`, `POST /api/ideas/:id/expire { reason }`; `GET /api/channels?archived=`.
- Files: new `apps/api/src/routes/channels.ts`; `modules/animation/src/channel/service.ts` (`setChannelStatus`, `renameChannel`, `foldChannel`); `modules/judge/src/ideas.ts` (`generate` refuses a channel that is not active; `expire`; the inbox filter, which is A7's function); `modules/judge/src/autopilot.ts` (the pause check, A6's file); `apps/web/src/pages/ChannelsPage.tsx`, `ChannelPage.tsx`, `api.ts`. One additive migration: `channels.folded_into_id uuid null`.
- Depends on: nothing for the status, rename and expire routes and the pages. The autopilot check waits for A6 and the inbox filter for A7, or is agreed with them as a two-line change each.
- For production: fold `history-economics` into `say-what` with this action once it ships, instead of by hand.

### P4. Channel voice and visual profile pickers (S) — start now

- What: on the channel page, two selects: the channel's voice (from the voice profile library) and its visual profile family (from the visual library), each showing the current choice and what follows it.
- API: `PUT /api/channels/:ref/voice { voiceProfileFamilyId | null }` (a thin route over the same update the autonomy route does, so the level need not be re-sent). The visual family goes through P5's section patch; until P5 exists, a narrow `PUT /api/channels/:ref/visual-profile { familyId }` that loads the newest profile, changes that one field and calls `setChannelProfile`.
- Files: `apps/api/src/routes/channels.ts`; `apps/web/src/pages/ChannelPage.tsx`; `api.ts`.
- Depends on: nothing.

### P5. The channel profile editor and a new-channel wizard (L)

- What: a "Profile" area on the channel page with one form per section: Identity and presenter, What we commission, Writing (script style, framing, fiction policy), Voice (delivery, and P4's picker), Look (medium, lighting, presence, captions, P4's picker), Brand (P1's view), Thumbnails, Budgets, Publishing. Each save makes a new guide version and says which productions keep the old one. The page shows the profile's `pending` list (what it names that the channel does not have yet).
- New channel: a wizard that starts from "duplicate this channel's settings" or "blank", walks the same forms, and never copies brand assets, cast, presenter or anchors from another channel.
- Identity lock: the server refuses a change to `identity.tagline`, `identity.presenter`, `brand.colors`, `brand.fonts` and `brand.assets` for a channel whose brand set is registered as approved. The forms show those fields read-only with the decision that approved them. The lock is lifted only by a new recorded decision, not by a dashboard switch.
- Guide base fields: add service functions and routes for the look fragment and banned looks, caption style, music tone and pacing, and for editing or removing a rule (each a new guide version).
- API: `GET /api/channels/:ref/profile` (resolved profile, which fields are defaults, `pending`, the lock), `PATCH /api/channels/:ref/profile/:section`, `PUT /api/channels/:ref/guide/:part`, `PATCH` and `DELETE /api/channels/:ref/guide/rules/:id`, `POST /api/channels` accepting `{ from?: channelRef }`.
- Files: `apps/api/src/routes/channels.ts`; `modules/animation/src/channel/service.ts` (`patchProfileSection`, guide part setters, rule edit and removal, the lock); `packages/core/src/contracts/channel.ts` (inputs); new `apps/web/src/components/channel-profile/*.tsx`; `ChannelPage.tsx`, `ChannelsPage.tsx`, `channel-template.ts`, `api.ts`.
- Depends on: P1 (brand view), P4 (pickers). Budgets section needs P7's display of ceilings.

### P6. Production controls: hold, cancel, archive, edit (M)

- What: on every production card and page: Hold and Resume (with a reason), Cancel (stops queued and running work, marks the production cancelled and archived, keeps everything), Archive and Unarchive, and Edit (title, working title, description; topic and length while nothing has been researched).
- Rules: a held production starts no job and the autopilot leaves it alone; paid routes answer 409 with the reason. Cancelling a running job is cooperative: the runner checks a cancel flag at its heartbeat and passes an abort signal to the stage (the animation render and the voice run check it between units); a job that cannot stop finishes and its result is kept. Nothing is ever deleted.
- API: `POST /api/projects/:id/hold`, `/resume`, `/cancel`, `/archive`, `/unarchive`; `PATCH /api/projects/:id`; `POST /api/jobs/:id/cancel`.
- Files: `packages/pipeline/src/project-service.ts` (hold, cancel, archive, edit; A's file), `packages/pipeline/src/runner.ts` and `queue.ts` (the cancel flag); `apps/api/src/routes/projects.ts`, `jobs.ts`; `modules/judge/src/autopilot.ts` (respect the hold; A6's file); `apps/web/src/pages/ProjectPage.tsx`, the board card; `api.ts`. One additive migration: `projects.hold_reason`, `held_at`, `held_by`; `jobs.cancel_requested_at`.
- Depends on: after A6 merges (same file), and best after P2 so the controls have a home.

### P7. Budgets the owner can see and move (M)

- What: one budget line everywhere a production appears (spent, committed, cap, whose cap it is), a channel "Budgets" form (P5), and "Give this production more budget" with an amount and a reason, recorded as an event and bounded by the platform ceiling. The platform ceilings are shown read-only with the words "set in the server's configuration".
- API: `POST /api/projects/:id/budget { addUsd, reason }` using the same grant record A6 introduces for episode stories; `GET /api/channels/:ref/costs?from=&to=` for a per-channel roll-up (by production, by step, by month). Episodes use A7's `POST /api/episodes/:id/budget`.
- Files: `modules/judge/src/budget.ts` (grants read for films), `apps/api/src/routes/projects.ts`, `channels.ts`; `apps/api/src/views.ts` (the roll-up query); web: the board card, `judge.tsx`, a channel costs section.
- Depends on: A5a (budget and cost report) and A6 (grants). The read-only display can ship with P2.

### P8. Pitch with a brief (S)

- What: on the channel page, "Pitch an episode": theme (optional), named stories (optional, one per line with an optional note), how many stories, an optional lower cap; and for film channels "Pitch ideas" with a count and a steer line.
- Rules: a brief steers, it does not bypass. Named stories become the pitch's candidates and still pass the resurfacing guard, Gate 1 and the commission judge, as SW-017 says. The brief is stored with the episode (`episodes.settings`, no migration) and shown on its page.
- API: `brief` on `EpisodePitchInput` (`{ theme?, stories?: { title, note? }[], notes? }`) and on `GenerateIdeasInput` (`{ brief? }`, and expose `count`); `POST /api/channels/:ref/episodes` (the pitch route A7's list lacks).
- Files: `packages/core/src/contracts/episode.ts`, `studio.ts`; `modules/judge/src/episodes/service.ts`, `pitch.ts` (prompt and candidate seeding); `modules/judge/src/ideas.ts` (prompt); `apps/api/src/routes/episodes.ts` (A7's file) or `channels.ts`; `ChannelPage.tsx`; `api.ts`.
- Depends on: A4 merged. The route goes in with A7 or straight after it.

### P9. Episode routes and page: additions to A7 (S on top of A7)

- What A7 already plans: list, get, decision, final, resume, budget, costs, production; inbox cards; the episode page.
- Add: `POST /api/channels/:ref/episodes` (P8), `POST /api/episodes/:id/hold` and `/cancel`, `GET /api/episodes?channel=&status=`; the episode page built on P2's chain strip, one row per story plus the frame, so "how far along" reads the same for a film and an episode; the board shows the episode as one card.
- Files: `apps/api/src/routes/episodes.ts`, `apps/web/src/pages/EpisodePage.tsx` (both A7's), `modules/judge/src/episodes/service.ts`.
- Depends on: A5b, A6, A7.

### P10. Close the Gate 2 and publishing loop for films (M)

- What: on the inbox card: "Not yet" with a reason (becomes a review note on the channel, clears the card until a newer render exists) and "Dismiss" for a test render; a title field beside the generated titles; an editable description and tags. A Publishing panel on the production and on the channel: each upload with its state, time, error and link; Cancel or Re-time for a scheduled one; Retry for a failed one.
- API: `POST /api/projects/:id/final { decision: 'REJECT' | 'DISMISS', reason }`; `PUT /api/packages/:id/description`, `/tags`; `POST /api/publications/:id/cancel`, `/reschedule`, `/retry`. Cancel and re-time apply only before the upload starts; nothing here can publish without the approval that already exists.
- Files: `modules/judge/src/publisher.ts`, `packaging.ts` (B6's files), `modules/judge/src/ideas.ts` (the inbox reads the rejection; A7's function), `apps/api/src/routes/studio.ts`, `apps/web/src/components/publish.tsx`, `package.tsx`, new `components/publications.tsx`, `InboxPage.tsx` (A7's), `api.ts`. One additive migration if the rejection is its own row (or reuse `approvals` with a new gate value, also additive).
- Depends on: B6 and A7 merged.

### P11. The inbox becomes "everything waiting for you" (M)

- What: one more section, "Needs you", above ideas and videos: each production standing at a gate that is the owner's, each escalation with the Judge's reason, each failure with Retry, each production stopped by its budget with "give it more" (P7), each channel that cannot work (no voice, no publishing sign-in). Each item opens the right page at the right anchor; simple ones can be decided in place. Channel chips filter all three sections; paused and archived channels are folded away (P3). The header badge counts all of it.
- API: extend `GET /api/inbox` with `attention: AttentionItem[]` (additive), or a new `GET /api/attention`; `?channel=`.
- Files: new `modules/judge/src/attention.ts` (a read model over projects, autopilot state, publications and connections), `modules/judge/src/ideas.ts` or `routes/studio.ts`, `packages/core/src/contracts/studio.ts`, `InboxPage.tsx`, `Layout.tsx`.
- Depends on: A7 (same files). The read model can be written first as a new file.

### P12. A Studio page: what is on, what is real, and a stop switch (S, plus S for the switch)

- What: a page that says, in plain words: the autopilot is on or off; episodes are on or off; which steps are real and which are placeholders; the ceilings; how often ideas are topped up; the version. Replace the always-on MOCK banner with a line that names only what matters ("render, publishing: placeholder" becomes "everything you can start today is real" when that is true).
- Stop switch: "Pause all autonomous work", stored in the database, checked by the autopilot, both schedulers and the publisher's loop before they start anything. It can only make the studio less autonomous than its configuration allows; turning it off restores the configured behaviour. It never shows or changes a credential.
- API: `GET /api/system` (non-secret settings only), `PUT /api/system/pause { paused, reason }`.
- Files: new `apps/api/src/routes/system.ts`; `routes/health.ts` (the banner's fact); new `apps/web/src/pages/StudioPage.tsx`; `Layout.tsx`; `main.tsx`. For the switch: an additive `studio_settings` table, and a check in `autopilot.ts`, `scheduler.ts`, `publisher.ts` (A6's and B6's files: after they merge).
- Depends on: nothing for the page; the switch after A6 and B6.

### P13. A look-bench page, and internal channels kept out of sight (S)

- What: a Tools page: choose a profile, set the cap (up to the route's 5 USD maximum) and confirm; the runs with their state and spend; a run's frames, scores, cast pictures and video; Cancel. Channels the bench makes are marked internal and left out of the channel list, the new-project menu and the inbox unless asked for.
- API: none new for the bench. `GET /api/channels` leaves out the bench's slugs (exported constants) unless `?internal=true`.
- Files: new `apps/web/src/pages/LookBenchPage.tsx`; `api.ts`; `main.tsx`; `Layout.tsx`; `apps/api/src/routes/animation.ts` (the list filter) or `channels.ts`.
- Depends on: the look bench merged.

### P14. Library controls: cast, anchors, music (M)

- What: on the channel's cast section: Approve, Retire, and "Draw again" (a paid step, confirmed with its estimate) for each item; "Use as the style anchor" for a character and a set. On music: enable or disable a track, fix its tones and energy, mark it claimed.
- API: `PATCH /api/cast/:kind/:id { status }`, `POST /api/cast/:kind/:id/redraw` (estimate first, then confirmed), `PUT /api/channels/:ref/anchors`, `PATCH /api/music/tracks/:id`.
- Files: `modules/animation/src/cast/service.ts` (a status change and a redraw entry point), `apps/api/src/routes/animation.ts` or a new `routes/library.ts`, `ChannelPage.tsx`, `api.ts`. The presenter imported from an approved vector master is read-only here (the P5 lock).
- Depends on: P1 for the pictures to load.

### P15. Shell and wording for several channels on a phone (S)

- What: rename the product in the header; a bottom bar on small screens (Inbox, Productions, Channels, More); a channel switcher that scopes the board and the inbox; cards instead of sideways tables for productions and jobs; remove the old channel's wording and defaults (the category default, "cut-out cartoon" as a fixed phrase: read the medium from the channel's profile).
- Files: `apps/web/src/components/Layout.tsx`, `ProjectsPage.tsx`, `ProjectPage.tsx` (jobs), `AnimationPage.tsx`, `components/animation.tsx`.
- Depends on: P2 for the board.

### P16. Tidy the unused surface (S)

- What: give the five dead client methods a use or remove them (`publications` is used by P10; `render` with `?spec=true` by a "what was rendered" drawer; the two selection reads and `voicePlan` can go). Keep the routes: tests and the API's own readers use them.
- Files: `apps/web/src/api.ts`.
- Depends on: P10.

### Suggested order

1. Now, new files only: **P1**, **P4**, **P12** (the page), **P15** (wording).
2. Next: **P2**, **P3** (status, rename, expire, fold), **P8** (as A4 merges), **P13** (as the look bench merges).
3. After A6, A7 and B6 merge: **P6**, **P7**, **P9**, **P10**, **P11**, the **P12** switch.
4. Then: **P5**, **P14**, **P16**.

### Questions that need the owner or the designer

1. Folding: should Tulip Mania stay as archived history of the old channel (what the code allows), or does the owner want it visible under Say What? as "earlier work"? It cannot be re-made under Say What?'s guide without starting again.
2. The two old ideas the pilot did not use (the silver corner, the Poyais bonds): bank them as named stories for a later Say What? brief, or let them expire?
3. May the dashboard have a "pause all autonomous work" switch (P12)? It only reduces autonomy.
4. Ceilings: this audit proposes that the platform ceilings stay in server configuration and are shown read-only, with the owner free to move channel caps and per-production grants under them. Is that the right line?
5. Brand files for the next channel: uploaded through the dashboard with licence and approval fields, or registered from the repository as Say What?'s were?
6. Cancel: is "stop and archive, keep everything" the right meaning, with no delete anywhere?
