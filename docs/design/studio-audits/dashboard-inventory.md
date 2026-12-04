# Dashboard inventory (apps/web) — 2026-12-04

Scope: `apps/web/src` on the integration branch `ccr-d2d27e6c-lnf0fe` at `/home/user/vidgen`, the API routes behind it, the in-flight worktrees where they touch the dashboard, and production read with GET only.

How this was checked, and what was not:

- Read in full: `main.tsx`, `components/Layout.tsx`, `api.ts`, `next-step.ts`, `animation-plan.ts`, `channel-template.ts`, `project-minutes.ts`, `publish-plan.ts`, `format.ts`, `components/ui.ts`; the pages `InboxPage`, `ChannelsPage`, `ChannelPage`, `ProjectsPage`, `ProjectPage`, `ResearchPage`, `ScriptPage`, `AnimationPage`, `StoryboardPage`, `WritingPage`; the components `ProjectNav`, `NextStep`, `StagePipeline`, `badges`, `ideas`, `package`, `publish`, `judge`, `review-notes`, `animation`.
- Read in part, the rest indexed by search (every `api.*` call, heading, table and tab): `StoryPage` (lines 48–382 read), `VoicePage`, `VoiceProfilesPage` (1–110), `VisualProfilesPage` (1–130), `storyboard-plan.ts`, `voice-plan.ts`, and the large stage components (`script`, `editorial`, `revision`, `angles`, `architecture-v2`, `story-v2`, `opportunities`, `evidence`, `voice`, `voice-profiles`, `visual-profiles`, `storyboard*`). Findings about those say "indexed".
- Not done: the dashboard was not opened in a browser or at a phone width (no dev server was allowed). Every phone finding comes from reading the layout classes. No test, build or typecheck was run.
- Production facts come from `GET /api/health`, `/api/channels`, `/api/projects`, `/api/inbox`, `/api/publications`, `/api/ideas`, `/api/channels/:ref/{guide,cast,connection}` and two `GET /api/media/:id`, all on 2026-12-04.

---

## 1. What exists

### 1.1 The shell

| Thing | Evidence | Note |
|---|---|---|
| One layout for every page: a header row and a `max-w-6xl` main column | `components/Layout.tsx:22-58` | No bottom bar, no menu, no channel switcher |
| Product name "Documentary Engine V1", which is also the only link to the projects list | `Layout.tsx:26-28`; page title `index.html:6` | There is no nav item called Projects |
| Nav links, in order: Inbox (with a count), Channels, House style, Voice profiles, Visual profiles | `Layout.tsx:30-44` | Plain links: no active state; they wrap to two or three lines on a phone (`flex-wrap`, `Layout.tsx:25,29`) |
| Inbox count = waiting ideas + finished videos the Judge did not send back | `Layout.tsx:19-20` | Counts nothing else |
| A health line in the header on every page: "API ok · DB ok · worker embedded · v0.1.0" | `Layout.tsx:45-46` | Operator detail in the owner's top bar |
| MOCK MODE banner whenever any provider slot is a mock | `Layout.tsx:50-55` | Always on in production (KI-09, `docs/KNOWN_ISSUES.md:32`). Its second sentence says "nothing is researched, voiced, generated, rendered or published", which is false there: research, voice, images and storage are real (`/api/health`: only music, video, render and publishing are mock) |
| All 14 pages are imported eagerly | `main.tsx:6-20` | One 1.14 MB chunk (KI-95, `docs/KNOWN_ISSUES.md:126`) |
| HTTP Basic auth for dashboard and API, one shared credential | `apps/api/src/auth.ts:13-41` | No sign-in page; no web manifest or home-screen icon (`apps/web/index.html:1-12`) |

### 1.2 Routes (`main.tsx:30-46`)

| Route | Page | Way in from the navigation |
|---|---|---|
| `/` | ProjectsPage | Only the product name (`Layout.tsx:26`) and "← Projects" back links |
| `/projects/:id` | ProjectPage | Projects table row; idea card "open the project" |
| `/projects/:id/research` `/story` `/script` `/voice` `/storyboard` `/animation` | Stage pages | The project's pill tabs (`components/ProjectNav.tsx:102-150`), shown only once a stage exists |
| `/inbox` | InboxPage | Header |
| `/channels`, `/channels/:ref` | ChannelsPage, ChannelPage | Header; channel cards |
| `/writing` | WritingPage ("House style") | Header |
| `/voice-profiles`, `/voice-profiles/:id` | VoiceProfilesPage | Header; cards |
| `/visual-profiles`, `/visual-profiles/:id` | VisualProfilesPage | Header; cards |
| `*` | "Page not found." | — |

There is no route for episodes, costs, publications, brand assets, a job queue, the look bench or system status.

### 1.3 Page by page

Each entry: what it shows, each action with the API call behind it, what it assumes, and where a phone user is slowed.

#### Inbox — `/inbox` (`pages/InboxPage.tsx`)

- Shows: "Ideas waiting" as cards, best first (`:27-53`); a note while a batch runs or after one failed (`:31-32`); channels whose Ideas agent is resting (`:33-41`); "Videos to watch" (`:54-90`), each with the video player, length, render cost, the Judge's verdict and summary, the package panel and the publish control (`:63-86`).
- Actions:
  - Approve an idea, or deny it with a reason: `POST /api/ideas/:id/decision` (`components/ideas.tsx:47,123-134`).
  - Package a video, or package again: `POST /api/projects/:id/package` (`components/package.tsx:24,31,126`). This is a paid model call; the button shows no price.
  - Choose a title or a thumbnail: `PUT /api/packages/:id/title`, `PUT /api/packages/:id/thumbnail` (`package.tsx:25-26`).
  - Approve for publishing (Gate 2) with privacy and an optional time: `POST /api/projects/:id/publish` (`components/publish.tsx:14,31-33`).
- Assumes: a decision is about one idea or one film. Nothing here knows an episode, a theme or a candidate list. The server lists every finished render as Gate 2 (`modules/judge/src/ideas.ts:525-533`), so each story of an episode would appear as its own video (the anthology design already assigns this fix to A7, `docs/design/ANTHOLOGY_EPISODES.md` §12.1 row A7).
- Phone friction and gaps:
  - Gate 2 has an approve button and no reject. A video that is not good enough cannot be sent back or cleared from here; the owner must open the Animation page and write a review note (`InboxPage.tsx:84-85`; `components/animation.tsx:485-525`).
  - The publish control is shown even when the Judge's verdict is "not ready" (`InboxPage.tsx:71-76,85`), with one tap and no confirmation step (`publish.tsx:31`). The server does refuse when the channel is not connected (`modules/judge/src/publisher.ts:178-179`).
  - The cost on the card is the render's cost only (`InboxPage.tsx:81`), unlabelled. For Tulip Mania it reads "$1.08", which is not what the film cost.
  - After approval the card disappears (`ideas.ts:533`) and nothing in the dashboard shows the publication (see 1.6).
  - Stage gates, escalations, failures and other waiting work are not here (see 2, item 1).

#### Projects — `/` (`pages/ProjectsPage.tsx`)

- Shows: a six-column table: title, status, progress, runtime, created, updated (`:32-66`), refreshed every 10 s (`:12`).
- Actions: "New project" form (`:19-24,72-169`): `POST /api/projects` (`:89-97`) with title, working title, topic, category, channel, minutes and language.
- Assumes: one flat list of films. `GET /api/projects` returns every project, newest first, with no channel, kind, episode, archive flag, cost or autopilot state (`apps/api/src/views.ts:70-105`; `packages/core/src/views.ts:70-86`), although the columns `kind`, `episode_id` and `archived_at` exist (`packages/database/prisma/schema.prisma:785-789`). A five-story episode would add six unrelated rows.
- History & Economics defaults: category "Economic History" (`:79`), title placeholder "South Sea Bubble" (`:113`), "What the documentary is about" (`:121`).
- The form creates a project directly, with "No channel" as the default (`:130`). That skips Gate 1 and the channel's commissioning.
- Phone friction: the table needs sideways scrolling (`overflow-x-auto`, `:32`); status and progress are off screen. The runtime column never shows a real length (KI-08, `docs/KNOWN_ISSUES.md:31`).

#### Project overview — `/projects/:id` (`pages/ProjectPage.tsx`)

- Shows, top to bottom on a phone: title, status badge, progress bar (`:49-53`); pill tabs (`:55`); the Next step card (`:56`); topic, category, style, channel and guide version, runtime, languages (`:57-69`); the nine-stage grid (`:73-82`); Next actions (`:87`); the Judge panel (`:88`); the Jobs table (`:89`); then cards for storyboard, script, story and research (`:92-107`), Cost (`:108-134`), Approvals (`:135-149`) and Activity (`:150-159`).
- Actions:
  - Start a stage job: `POST /api/projects/:id/jobs` (`:325,414-421`).
  - Approve, reject or flag the current gate: `POST /api/projects/:id/approvals` (`:326-328,488-496`).
  - Rewind: `POST /api/projects/:id/rewind` (`:329,507-524`).
  - Retry a failed job: `POST /api/jobs/:id/retry` (`:536,584`).
  - Adopt the channel's newest guide: `POST /api/projects/:id/channel-guide/adopt` (`:185-191,203-211`).
  - Ask the Judge; ask about the finished video; run the autopilot now: `POST /api/projects/:id/judge`, `POST /api/projects/:id/autopilot/run` (`components/judge.tsx:34-36,69-82`).
- Assumes: a single film on the nine dashboard stages Research, Story, Script, Voice, Storyboard, Assets, Timeline, QA, Final (`packages/core/src/enums.ts:84-94`). An animated film stops at "Storyboard approved": the render is a side job that never moves the status (`pages/AnimationPage.tsx:73`; `next-step.ts:162`). So the last four stages stay "not started" for every film made today, and progress cannot pass 56% (5 of 9 complete, `packages/core/src/stages.ts:45-57`; `packages/core/src/pipeline.ts:132`). The stage grid has no link to the Animation page (`ProjectPage.tsx:75-81`).
- Phone friction: Cost, the one number the owner asks for, sits below the Jobs table and four other cards. The Jobs table scrolls sideways and prints raw JSON results (`:542-566`). The stage grid is nine tiles of 10–11 px text in three rows (`components/StagePipeline.tsx:8-17`). The budget and its cap appear only when the channel is above L0 (`components/judge.tsx:52-66`); both production channels are L0.

#### Research dossier — `/projects/:id/research` (`pages/ResearchPage.tsx`)

- Shows: version picker, verdict counts, summary, tabs for claims, sources, story material, questions and quality (`:47-119`).
- Action: approve, reject or flag the dossier: `POST /api/projects/:id/approvals` with gate RESEARCH (`:166-203`).
- History & Economics sections are drawn for every channel: "Price evidence" (`:342-358`) and "Was it a bubble?" (`:370-376`). For any other research lens the server stores them empty (`modules/research/src/schemas.ts:108-111`), so a Say What? dossier shows an empty table and an empty question.
- Phone friction: the sources table has five columns (`:268-307`); the claim filters are a row of seven controls (`:225-248`); the header prints model identifiers from the run statistics (`:81`); the quality tab prints raw JSON (`:440`).

#### Story — `/projects/:id/story` (`pages/StoryPage.tsx`, lines 48–382 read, rest indexed)

- Shows: seven tabs: candidates, selection, angles, architecture, opportunities, quality gates, runs and cost (`:119-127`).
- Actions: mine stories (`:218`), build the architecture (`:222`), approve the STORY gate (`:229`), retry (`:230`), rewind to selection (`:231`), curate a candidate (`:490`), reorder the selection (`:722`); revise the architecture and explore angles (`components/revision.tsx:125`, `components/angles.tsx:79,413`); decide a content opportunity (`components/opportunities.tsx:99`); preview a content package (`opportunities.tsx:232`).
- Assumes one documentary: "in the documentary" (`:287,468,518,633,736`), "Could this become a compelling 10–15 minute documentary?" (`components/architecture-v2.tsx:33`).
- Phone friction: the content package panel prints the raw request, "POST /api/projects/{id}/content-package {…}" (`opportunities.tsx:260-262`); three raw JSON blocks in Runs (`:1067,1077,1087`).

#### Script — `/projects/:id/script` (`pages/ScriptPage.tsx`)

- Shows: version picker, three summary boxes, six tabs: script, editorial, quality gate, pronunciation and voice, versions, runs and cost (`:60-67`).
- Actions: generate a draft (`:167`), revise the whole script (`:171`), refine (`:176`), narration pass (`:181`), fact check (`:185`), approve the SCRIPT gate (`:196`), retry (`:197`); edit a block, reorder, review a section, compare, restore, propose house-style candidates (`components/script.tsx:156-158,312,399-401`).
- Assumes: "the documentary as it will be spoken" (`:16`). The only in-flight change to the dashboard is one sentence here for an episode's frame (`/home/user/vidgen-b4`, `ScriptPage.tsx` +1 line).
- Phone friction: five long explanatory panels of 60–90 words each above the script (`:272-333`); "Voice estimate (legacy)" (`:152`).

#### Voice — `/projects/:id/voice` (`pages/VoicePage.tsx`, 1,421 lines, indexed)

- Actions: plan a run (`:731`), create a run or an experiment (`:835-836,1019`), regenerate takes (`:590`; `components/voice.tsx:311`), approve all takes (`:437`), decide one take (`voice.tsx:308`), edit a pronunciation (`:1213`), choose the production profile (`:1340`), save a run as a profile (`components/voice-profiles.tsx:623`), approve the VOICE gate (`:237`).
- Assumes one film and one narration. It is the largest page in the dashboard and is built for take-by-take review at a desk.

#### Storyboard — `/projects/:id/storyboard` (`pages/StoryboardPage.tsx`)

- Shows: version picker, inputs strip, actions, seven tabs: overview, timeline, shots, costs, evidence, continuity, QA (`:18,104-112`).
- Actions (indexed): plan (paid, confirmed) (`components/storyboard-actions.tsx:212`), re-plan beats (`storyboard-shots.tsx:209`), switch approach (`storyboard-actions.tsx:322`), edit (`storyboard.tsx:80`), re-time (`storyboard-actions.tsx:354`), restore (`:379`), decide the version (`:416`), decide a shot (`storyboard-shots.tsx:264`), choose the visual profile (`components/visual-profiles.tsx:462`).
- Phone friction: the timeline is hidden below the `sm` width (`components/storyboard-timeline.tsx:45`); seven tabs wrap to two or three rows.

#### Animation — `/projects/:id/animation` (`pages/AnimationPage.tsx`, `components/animation.tsx`)

- Shows: the channel line, a running render's progress, the render form with the server's estimate, the list of renders, one render with its video, a plain-word report and review notes.
- Actions: put the project in a channel: `PUT /api/projects/:id/channel` (`animation.tsx:56`); start a paid render after ticking a confirmation tied to the exact estimate: `POST /api/projects/:id/animation/renders` (`animation.tsx:112,186-192`); ask the Judge about a render (`:444`); add a review note (`:488`); turn a note into a channel rule or dismiss it (`components/review-notes.tsx:33-34`).
- This page is the best model in the dashboard for a paid action: estimate, ceiling, explicit confirmation, plain words.
- Assumes "a finished cut-out cartoon video" (`AnimationPage.tsx:73`; `animation.tsx:201`), which is the History & Economics look, not Say What?'s illustrated look.

#### Channels — `/channels` (`pages/ChannelsPage.tsx`)

- Shows: a card for every channel row: name, niche, guide version, project count, character count, autonomy, status if not active (`:22-36`).
- Action: "New channel": `POST /api/channels` (`:49`). The first guide is typed as JSON into a 12-row box that starts from the History & Economics guide with its look, music tones and seed rules, with the profile's creative fields blanked (`:86`; `channel-template.ts:10-17`; `packages/core/src/contracts/channel.ts:168-176`).
- Assumes every channel row is a real channel. `GET /api/channels` returns all rows with no filter (`apps/api/src/routes/animation.ts:222-225`), so the look bench's internal channels will appear here, in the New project channel list (`ProjectsPage.tsx:131-135`) and in the Animation page's channel chooser (`animation.tsx:82-86`).
- Phone friction: hand-writing a JSON guide is not possible on a phone.

#### Channel — `/channels/:ref` (`pages/ChannelPage.tsx`)

One long page of nine sections in this order (`:58-66`):

| Section | Shows | Action → API | Lines |
|---|---|---|---|
| Autonomy | Level picker | `PUT /api/channels/:ref/autonomy` with the level only | `:95-127` |
| Publishing account | Connected or not; long-upload eligibility | Connect or reconnect (a link to the sign-in), disconnect: `DELETE /api/channels/:ref/connection` | `:130-173` |
| Ideas | Waiting and decided ideas | "Pitch 5 new ideas": `POST /api/channels/:ref/ideas/generate` with a fixed count of 5 and no brief; save length: `PUT /api/channels/:ref/length` | `:176-250` |
| Script style | The style choices as radio cards | `PUT /api/channels/:ref/guide/script-style` | `:253-285` |
| Style guide | Look name, prompt fragment, banned looks, music tones and levels, pacing, captions, all as text | none | `:287-335` |
| Rules | Each rule with its area and source | Add a rule: `POST /api/channels/:ref/guide/rules` | `:337-392` |
| Open review notes | Notes waiting | Make a rule or dismiss | `:394-410` |
| Cast library | Characters with poses, props, sets, as images | none (view only) | `:419-498` |
| Music library | Every track with a player | Upload a track; import the Emporium | `:502-722` |

- What it does not show, although `GET /api/channels/:ref/guide` already returns it: the whole channel profile. For Say What? in production the guide carries nine profile sections (identity, editorial, narrative, voice, visual, brand, thumbnail, production, publishing), including the tagline "That Actually Happened.", six palette colours, three font roles, the thumbnail layouts, the default privacy, the per-video cap of 16 and the per-episode cap of 110, and 45 registered brand assets by role (mascot master, 6 heads, 3 views, 5 poses, 18 mouths, 9 logos, 3 fonts). The page reads none of it (`ChannelPage.tsx:287-335` reads only `visualStyle`, `musicTone`, `pacing`, `captionStyle`).
- The channel's voice: the page's own text calls it a live setting (`:56`), and the API accepts it (`packages/core/src/contracts/judge.ts:158-164`), but there is no control and no display (`:97` sends the level only).
- The page fails whole for a channel without a guide (`:42`; the server answers a conflict, `modules/animation/src/channel/service.ts:113`), though the list shows such channels as "No style guide" (`ChannelsPage.tsx:29`).
- The "not set up" text names two server setting names (`:142`): names only, never values, but it is operator language.
- Phone friction: nine sections on one scroll with no index. For History & Economics the cast alone is 17 characters with up to 18 poses each, 19 props and 28 sets. To reach Music the owner scrolls past all of it.
- For Say What? the page is nearly empty: one cast character, no props, no sets, no rules, text for everything else. This is the owner's "I cannot see Say What?'s branded assets".

#### House style — `/writing` (`pages/WritingPage.tsx`)

- Shows: four tabs: examples, "From our scripts" with a count to decide, style bible, rubric and patterns (`:27-32`).
- Action: approve, reject or retire a house-style candidate: `POST /api/writing/examples/:id/decision` (`:119`).
- Assumes one house style for every channel. The rubric's guiding question is about "a high-quality historical documentary" (`:209`). The per-channel script style lives on the Channel page instead (`ChannelPage.tsx:253-285`), with no link between the two.

#### Voice profiles and Visual profiles — `/voice-profiles[/:id]`, `/visual-profiles[/:id]`

- Global libraries: families of immutable versions; new, edit, duplicate, rename, archive, make default (`VoiceProfilesPage.tsx:27-103,115,206`; `VisualProfilesPage.tsx:33-103,105,187`; forms in `components/voice-profiles.tsx:363-365`, `components/visual-profiles.tsx:279-281`).
- Assumes "the look of a documentary" (`VisualProfilesPage.tsx:67`). Profiles are not grouped by channel. The voice page's provider strip shows the provider's default model and voice ids (`VoiceProfilesPage.tsx:62-69`).
- The visual catalogue of models and rates is shown at the bottom of the Visual profiles page (`VisualProfilesPage.tsx:98`).

### 1.4 Helpers

| File | What it is | Assumption |
|---|---|---|
| `api.ts` | One typed client, 100 methods (`:253-432`) | Five are never called: `publications`, `render`, `voicePlan`, `voiceSelection`, `visualSelection`. No method for episodes, brand, costs, channel profile or channel status |
| `next-step.ts` | The one-sentence next step for a project, with the autopilot in front (`:54-66`) | A single film, from an approved script to its render (`:36-37`). Earlier stages and anything after the render return nothing (`:166`) |
| `animation-plan.ts` | Words for estimates, confirmations, reports, channel rules, uploads | "character/set image", "cartoon scene" (`:113-115,157-165`) |
| `storyboard-plan.ts`, `voice-plan.ts` | Arithmetic and wording for those two pages (indexed) | One film |
| `channel-template.ts` | The new-channel JSON template | Built from the History & Economics guide (`:1,11,17`) |
| `project-minutes.ts`, `publish-plan.ts`, `format.ts` | Small pure helpers | `formatUsd` only: no other currency (`format.ts:15`) |

### 1.5 What production shows today (GET only, 2026-12-04)

- Two channels: `history-economics` (status ACTIVE, autonomy L0, guide v4, 1 project, 17 characters) and `say-what` (ACTIVE, L0, guide v1, 0 projects, 1 character). The brief calls the old channel "paused"; its status is still ACTIVE, and it was quietened by moving it to L0 (`docs/DECISIONS.md:414-416`).
- One project: Tulip Mania, status "Voice review", progress 42%, although it has a finished 1:53 render.
- Inbox: five ideas, all from History & Economics (the badge reads 5), and one video, Tulip Mania, which the Judge marked not ready ("11 scene(s) under the look bar"), with a package of five titles and no thumbnail, and "Approve and publish" offered with Public preselected (the old channel's default).
- No publications. Neither channel is connected, and publishing is not configured on the server.
- Say What?: no ideas, no projects. Its 45 brand assets are listed in the guide response, but `GET /api/media/<assetId>` answers 404 for them: the media route serves only video, image, music and render kinds (`apps/api/src/routes/animation.ts:55,394`), and brand files are vector and font kinds (`packages/core/src/enums.ts:572-575`).

So today the owner's phone shows a product named for documentaries, a permanent MOCK banner, an inbox filled by the channel that was folded, and nothing at all for the channel that is real.

### 1.6 Dead ends, URL-only things, and work with no screen

Dead ends:

1. After "Approve and publish" the video leaves the Inbox and no page shows the publication: its state, time, link or error. `GET /api/publications` exists (`apps/api/src/routes/studio.ts:119`) and `api.publications` is never called (`api.ts:397`). A failed upload puts the card back in the Inbox with no reason shown (`modules/judge/src/ideas.ts:533`).
2. Gate 2 in the Inbox cannot say no (see Inbox above).
3. A channel without a guide cannot be opened (`ChannelPage.tsx:42`).
4. A published or finished film still reads "Storyboard approved, 56%" with four stages not started.
5. "Record any Content ID claim on the track" (`animation-plan.ts:351`) has no control: tracks can be uploaded and imported, never disabled or marked (`apps/api/src/routes/animation.ts:321-361`).
6. Cast items can be viewed, never approved, retired or redrawn (`GET /api/channels/:ref/cast` is the only cast route, `routes/animation.ts:286`).

Visible only by typing a URL or calling the API:

| Thing | Where | State |
|---|---|---|
| The channel profile (identity, commissioning, thumbnail, publishing, caps) | Inside `GET /api/channels/:ref/guide`; edit with `PUT /api/channels/:ref/profile` (`routes/animation.ts:269`) | No screen, no client method |
| Brand assets | Listed in the guide's profile; bytes not served | No route for the files, no screen |
| Publications | `GET /api/publications` | No screen |
| The channel's voice | `PUT /api/channels/:ref/autonomy` accepts it | No control |
| Channel status (pause, archive) | Column exists (`schema.prisma:546-550,2557`) | No route, no control |
| Style anchors | Service only (`modules/animation/src/channel/service.ts:222`) | No route, no screen |
| Look bench runs | `/api/animation/look-bench…` on `/home/user/vidgen-lb` (`apps/api/src/routes/bench.ts:337-442`) | API only |
| Narration timeline, one job | `GET /api/projects/:id/voice/timeline`, `GET /api/jobs/:id` | No screen |
| Episodes | Contracts merged (`packages/core/src/contracts/episode.ts:596-623,649-663`); service on `/home/user/vidgen-a4` (`modules/judge/src/episodes/service.ts:191,312`) | No route, no screen until A7 |

No way in from the navigation: the projects list (product name only). Everything else has a link.

### 1.7 Everything that still says or assumes "History & Economics"

| Where | What |
|---|---|
| `Layout.tsx:27`, `index.html:6`, `apps/api/src/auth.ts:37` | The product is called "Documentary Engine" |
| `ChannelsPage.tsx:86` | Placeholder: "the History & Economics guide, its profile's creative fields blank" |
| `channel-template.ts:1-17` | A new channel starts from that channel's look, music tones and seed rules |
| `ProjectsPage.tsx:79,113,121` | Default category "Economic History"; "South Sea Bubble"; "the documentary" |
| `ResearchPage.tsx:342-358,370-376` | "Price evidence" and "Was it a bubble?" for every channel |
| `animation-plan.ts:351` | "so a history channel never uses them" |
| `WritingPage.tsx:209` | "a high-quality historical documentary" |
| `AnimationPage.tsx:73`, `animation.tsx:163,201`, `animation-plan.ts:157-165` | "cut-out cartoon", "cartoon scenes" |
| `StoryPage.tsx:287,291,468,518,633,736`, `ProjectPage.tsx:367`, `ScriptPage.tsx:16`, `VisualProfilesPage.tsx:67`, `architecture-v2.tsx:33,44`, `opportunities.tsx:119,145,239,267` | "the documentary" as the only thing a project can be |
| Production data | The old channel is ACTIVE; its five ideas are the whole Inbox; Tulip Mania is the only project and the only Gate 2 card |

### 1.8 The four questions, within two taps

| Question | Taps today | Verdict |
|---|---|---|
| What needs me? | 1 (Inbox) | **Partly.** Ideas and finished videos only. Both production channels are L0, where every gate is the owner's, and none of the five gates between idea and video appears. Also missing: escalations, failed jobs, failed uploads, a broken sign-in, an unreadable budget cap, open review notes (Channel page), house-style candidates (House style), pronunciations (Voice page), content opportunities (Story page). And today it is filled by the folded channel |
| What is being made, and how far along? | 1 to the table, 2 to a film | **No.** The table needs sideways scrolling, has no channel and no "whose turn", and the percentage is wrong (42% for a film with a finished render; 56% is the ceiling). No episode view exists. The thirteen-step chain the owner knows (Discover … Publishing Package) appears nowhere; the page shows nine other stages |
| What did it cost? | 2, then a long scroll | **For one film only.** No total, no month, no channel, no episode, no spend against a cap (the cap shows only above L0). The Inbox shows the render's cost as if it were the film's |
| What does my channel look and sound like? | 2, then a long scroll | **No.** Text descriptions, cast sprites and track players. No logo, mascot, palette, fonts, tagline, voice sample, thumbnail style or sample frame. For Say What? almost nothing is shown, though 45 approved brand files are registered |

---

## 2. What is missing or wrong, ranked by how much it hurts the owner

1. **The Inbox is not "what needs me".** It holds two of about twelve kinds of waiting work (`InboxPage.tsx:27-90`; `Layout.tsx:20`). With L0 channels it misses most of it. Autonomy without a complete queue means the owner has to go looking.
2. **No honest picture of progress.** One wrong percentage, nine stages of which four never move, no "whose turn is it", no episode (`stages.ts:26-57`; `ProjectsPage.tsx:32-66`; `views.ts:70-88`). This is the owner's second sentence.
3. **Say What?'s identity is invisible, and its profile is unreadable.** The files exist and are approved; no route serves them and no page draws them (`routes/animation.ts:55`; `ChannelPage.tsx:287-335`). The owner asked for this by name.
4. **The folded channel is still the face of the product.** Its ideas, film, name and wording fill every list, and nothing can pause, hide or archive a channel (no status route). Bench channels will join it when the look bench merges.
5. **An episode cannot be started, steered or watched from the dashboard.** No pitch form, no brief, no theme card, no running order, no hold-and-resume, no episode cost. A7 is scoped as two web files (`InboxPage.tsx`, new `EpisodePage.tsx`); it does not list `api.ts`, `main.tsx`, the layout, the projects list or the channel page, all of which it needs.
6. **Gate 2 is unsafe and one-sided on a phone.** One tap, no confirmation, offered against the Judge's verdict, no reject, and nothing visible afterwards (`publish.tsx:31`; `InboxPage.tsx:85`).
7. **Money is not answerable.** Per film only, far down the page, in one currency, with no caps in view (`ProjectPage.tsx:108-134`; `judge.tsx:52-66`).
8. **A channel cannot be made or shaped without writing JSON or calling the API.** New channel is a JSON box seeded from another channel (`ChannelsPage.tsx:86`); voice, profile, caps, thumbnail and publishing defaults have no controls. "Multiple channels with different styles" is not operable yet.
9. **Navigation is not built for a phone.** Wrapping text links, no active state, no bottom bar, the projects list hidden behind the product name, health text and a misleading MOCK banner on every page (`Layout.tsx:25-55`).
10. **Stage pages are desk tools.** Tables, seven-tab rows, raw JSON, a raw API call printed on screen, model identifiers, 10–11 px text, a timeline hidden on phones. They are right for deep editing and wrong as the only way to see status. The owner should rarely need them; today they are the only route to a gate decision.
11. **Shared libraries do not show which channel uses what.** One house style, global voice and visual profiles, one music list. With two or more channels the owner cannot tell what belongs to which.
12. **Smaller truths that mislead:** runtime column never real (KI-08); MOCK banner wording (KI-09); the package button spends without a price; empty History & Economics sections on other channels' dossiers.

---

## 3. Proposals

Sizes follow the anthology design's scale: S up to 2 days, M 3–5 days, L 6–10 days. Every proposal is read-only by default or reuses an existing confirmed action; none adds a way to spend or publish without the owner. None needs a destructive migration; the two that add a column say so.

### 3.0 Target navigation and page set

A bottom bar of five items on a phone (the same five as a left rail on a desktop), and a channel chip at the top that scopes every page ("All channels" or one channel; hidden while there is only one real channel).

| Tab | Route | Answers | Taps |
|---|---|---|---|
| **Home** | `/` | What needs me? A single queue of typed cards, most urgent first; under it a strip "Now making" (up to three productions with their rail) and this month's spend against the caps | 0 |
| **Making** | `/making` | What is being made and how far along? One card per production (episode or film) with the thirteen-step rail, whose turn it is, time in the current step, spend against cap | 1 |
| **Channel** | `/channels/:ref` (straight to it when there is one; `/channels` list otherwise) | What does my channel look and sound like? Tabs: Overview, Brand, Voice, Look, Writing, Commissioning, Publishing, Cast, Music, Settings | 1 |
| **Money** | `/money` | What did it cost? This month, by channel, by production, by step; caps and headroom | 1 |
| **More** | `/more` | Published videos; libraries (house style, voice profiles, visual profiles, music); system (providers, real or mock per slot, autopilot switch state, version, look bench runs) | 1 |

Detail pages, reached from cards: `/episodes/:id` (new), `/projects/:id` and its stage pages (kept as they are, as the deep editor), `/published`.

What moves: the projects table becomes a filter of Making; Inbox becomes Home; House style and the two profile libraries move under More and are also linked from the channel's Writing, Voice and Look tabs; the health line and the mock detail move to More → System, leaving one small dot in the header.

### 3.1 Work packages

| # | Proposal | Files it would touch | Size | Depends on |
|---|---|---|---|---|
| **D1** | **Shell for a phone.** Bottom bar with active state and the queue count; a neutral product name; the health line reduced to a dot; MOCK banner replaced by a per-slot statement that says exactly which slots are mock (closes KI-09's wording); lazy-loaded routes (closes KI-95); a web manifest and icon | `apps/web/src/components/Layout.tsx`, `apps/web/src/main.tsx`, `apps/web/index.html`, new `apps/web/public/manifest.webmanifest`; `apps/api/src/auth.ts:37` (realm text only) | S | Nothing. Owner picks the product name (open question 1) |
| **D2** | **Fold the old channel and hide internal ones.** A channel status action (active, paused, archived) with a confirmation; lists, the Inbox, the pitch scheduler and the channel choosers show active channels only, with "Show paused and archived" on the channel list; bench channels marked internal and never listed. Tulip Mania and the five ideas stay readable under the archived channel; the ideas are handed to Say What? as pitch candidates through the brief (D7), not copied | `apps/api/src/routes/animation.ts` (`GET /api/channels` filter, new `PUT /api/channels/:ref/status`), `modules/judge/src/ideas.ts` (`inbox()` filter; A7 edits the same function), `modules/judge/src/scheduler.ts` (skip non-active), `apps/web/src/api.ts`, `pages/ChannelsPage.tsx`, `pages/ChannelPage.tsx`, `pages/ProjectsPage.tsx`, `components/animation.tsx`. Internal flag: either a slug rule for `look-bench*` (no migration) or one additive boolean column on `channels` | S–M | Task #43; the look bench merge for the bench slugs; agree with A7 who edits `inbox()` first. No test that relies on the History & Economics profile changes: only the row's status does (SW-015) |
| **D3** | **Brand board.** A read-only view of a channel's registered brand: logos, mascot master, heads, views, poses and mouths on white and on near-black, the palette with hex values, the font specimens, the tagline, each with its version and approval decision. No edit, replace or regenerate control: the approved identity is displayed, never changed | New `GET /api/channels/:ref/brand` (built on `channelBrandAssets`, `modules/channel/src/brand.ts:76`) and a read-only file route for vector and font kinds with `nosniff` and a locked-down content policy (new `apps/api/src/routes/channels.ts`, or `routes/animation.ts` beside `:391`); a `BrandBoardView` in `packages/core/src/contracts/channel.ts`; `apps/web/src/api.ts`; new `apps/web/src/components/brand.tsx`; `pages/ChannelPage.tsx` | S–M | Nothing. The registry and the 45 files are in production now |
| **D4** | **Channel page in tabs, showing the whole profile.** Overview (identity, promise, audience, presenter, format, autonomy, account), Brand (D3), Voice (the bound profile, its delivery line, a sample player, change it), Look (medium, lighting, render palette, anchors, visual profile, look bar), Writing (script style, framing, writing rules), Commissioning (criteria, bars, hard failures, subjects), Publishing (thumbnail layouts and colours, honest titles, default privacy, disclosure line), Budget (per-video and per-episode caps), Cast, Music, Rules and notes. Read first; section forms second, each saving through the existing profile route as a new guide version | `apps/web/src/pages/ChannelPage.tsx` split into new `apps/web/src/components/channel/*.tsx`; `apps/web/src/main.tsx` (nested routes); `apps/web/src/api.ts` (`setChannelProfile`, voice on `setChannelAutonomy`); new `GET /api/channels/:ref` so the page stops loading the whole list (`ChannelPage.tsx:40-44`) | M read-only; +M for the forms | D3 for the Brand tab. The profile schema is merged (A1) |
| **D5** | **One queue: "Needs you".** The inbox response gains a typed `items` list beside today's fields (additive): idea, episode theme (Gate 1), finished video or episode (Gate 2), stage gate waiting (L0), Judge escalation or episode hold with its reason, failed job, failed or delayed upload, pronunciation card, review note to rule, house-style candidate, sign-in broken, budget cap unreadable. Each has one sentence, one primary action and a link. Home renders cards by kind; the count is the number of items | `packages/core/src/contracts/studio.ts` (additive fields), `modules/judge/src/ideas.ts` (`inbox()`), `apps/web/src/pages/InboxPage.tsx` → Home, `components/Layout.tsx`, `apps/web/src/api.ts` | M | A7 owns `inbox()` and the Gate cards for episodes: do D5 inside A7 or directly after it, not beside it. Film items can ship first |
| **D6** | **Making board and an honest rail.** A new pure function derives the thirteen steps (Discover, Research, Evaluate, Commission, Script, QA, Narrate, Plan Visuals, Generate Visuals, Edit, Render, Independent QA, Publishing Package) from what exists (artifacts, renders, verdicts, package, publication, and for episodes the episode status and its segments), each step done, working, waiting for you, held or not started, plus "whose turn". The old nine-stage function is left untouched so its tests and golden files keep passing. A new list endpoint returns productions (films and episodes, grouped by channel, archived hidden) with rail, turn, running job, spend and cap. The projects table becomes cards | New `packages/core/src/chain.ts` + tests; `apps/api/src/views.ts` and new `apps/api/src/routes/productions.ts`; `packages/core/src/views.ts` (new `ProductionCardView`, additive); new `apps/web/src/pages/MakingPage.tsx`, new `components/Rail.tsx`; `pages/ProjectsPage.tsx`, `pages/ProjectPage.tsx` (rail replaces the grid), `main.tsx`, `api.ts` | M for films; L with episodes | Episode rows need A5b (Director) and A7 (routes). The film rail needs nothing |
| **D7** | **Start a production from the phone.** On Home and on the channel: "Pitch an episode" with theme, named stories, story count (3 for a pilot) and cap, showing the expected cost and the cap before it is sent; and "Pitch ideas" with a count and a brief for film channels | `packages/core/src/contracts/episode.ts:148-151` (an optional `brief`), the pitch prompt in `modules/judge/src/episodes/pitch.ts` (on `/home/user/vidgen-a4` until merged), `apps/api/src/routes/episodes.ts` (A7), `apps/api/src/routes/studio.ts:28-35` (brief for ideas), new `apps/web/src/components/pitch.tsx`, `pages/ChannelPage.tsx:176-250`, `api.ts` | S web, S API | A4 merge, then the brief package (task #43, SW-017), then A7's route |
| **D8** | **Episode page (the web half of A7, specified).** Header: theme, status, rail, whose turn, spend against cap. Gate 1 card: theme, logline, candidates with scores, strike and retire, approve or deny with a reason. Running order with a small rail per story, each linking to its project. Hold banner with the reason and Resume. Gate 2 card: the cut, the QA summary, the Judge's verdict, package choices, approve with a confirmation sheet, or reject with a reason and a target (segments, package or whole episode). Cost tab from the episode cost report | New `apps/web/src/pages/EpisodePage.tsx` (A7's file), new `apps/web/src/components/episode/*.tsx`, `apps/web/src/api.ts`, `main.tsx` | M | A4, A5a and A5b, A7 routes, B6 for the package and publish half. Contracts exist (`contracts/episode.ts:155-209,596-663`) |
| **D9** | **Gate 2 that is safe on a phone, for films too.** A confirmation sheet that restates channel, account, title, thumbnail, privacy and time before anything is sent; approve disabled against a "not ready" verdict unless "publish anyway" is ticked; a "Send back" action with a reason; a price on "Package it"; after approval the card becomes a publication status line | `apps/web/src/components/publish.tsx`, `components/package.tsx`, `pages/InboxPage.tsx`; for the film send-back a small route that records the reason as a review note and marks the render declined (`apps/api/src/routes/studio.ts`, `modules/judge/src/publisher.ts` or `ideas.ts`); episodes already have the reject contract | S for the sheet and status; M with the film send-back | B6 for episodes; nothing for films |
| **D10** | **Published.** A list of publications (scheduled, uploading, waiting, published, failed) with link, time and error, and the same line on the production's page | New `apps/web/src/pages/PublishedPage.tsx`; `pages/ProjectPage.tsx`; `api.ts` already has the call (`:397`) | S | Nothing; B6 adds episode rows |
| **D11** | **Money.** An endpoint that totals recorded provider calls by month, channel, production, step and provider, keeps mock calls apart, and returns each cap with its headroom; a Money page; a spend chip on every production card; the Inbox video card relabelled "render $x · total $y" | New `apps/api/src/routes/costs.ts` and `apps/api/src/costs-views.ts` (the per-project query is `apps/api/src/views.ts:107-141`); `packages/core/src/views.ts` (`CostsView`, additive); new `apps/web/src/pages/MoneyPage.tsx`; `format.ts`; `pages/InboxPage.tsx:79-82` | M | A5a's cost report for episode lines; films need nothing. Currency display is open question 2 |
| **D12** | **Project page for a phone.** Order: rail, whose turn and next step, spend against cap, then the stage cards; Jobs and Activity collapsed; raw JSON behind "Details"; an episode's story or frame gets a back link to its episode; "documentary" replaced by the channel's own noun | `apps/web/src/pages/ProjectPage.tsx`, `components/ProjectNav.tsx`, `components/StagePipeline.tsx`, `next-step.ts` (+ its test) | S–M | D6 for the rail |
| **D13** | **Remove the History & Economics assumptions from shared screens.** Research: draw "Price evidence" and "Was it a bubble?" only when the dossier has them; neutral defaults in the new-project form; wording from the channel's format and look ("illustrated", "episode", "film") instead of "documentary" and "cut-out cartoon" | `apps/web/src/pages/ResearchPage.tsx:342-376`, `pages/ProjectsPage.tsx:79,113,121`, `animation-plan.ts`, `components/animation.tsx`, `pages/AnimationPage.tsx:73`, `pages/StoryPage.tsx`, `pages/WritingPage.tsx:209`, the matching `*.test.ts` files | S | Nothing |
| **D14** | **Make a channel without JSON.** A step-by-step form: name; identity; format (single film or anthology); writing style; look (a visual profile); voice (a voice profile); commissioning; publishing defaults; caps; review. It starts from a neutral template, never from another channel's guide, and never copies a presenter, mascot, logo or anchors. Brand files are registered by the team from owner-approved art, as today | `apps/web/src/pages/ChannelsPage.tsx`, new `apps/web/src/components/channel/wizard.tsx`, `channel-template.ts` (+ test), a neutral template exported from `packages/core/src/contracts/channel.ts` | L | D4's section forms |
| **D15** | **Libraries that know their channels.** House style, voice profiles and visual profiles show "used by" per channel and filter by the channel chip; the channel's Writing, Voice and Look tabs link to exactly what that channel uses; music shows which channels each track is allowed in; a control to disable a track or record a claim | `apps/web/src/pages/WritingPage.tsx`, `VoiceProfilesPage.tsx`, `VisualProfilesPage.tsx`, `pages/ChannelPage.tsx` (music); `apps/api/src/routes/voice.ts`, `visual.ts` (additive `usedByChannels`), `routes/animation.ts` (new `PATCH /api/music/tracks/:id`) | M | D4 |
| **D16** | **System page.** Providers by slot (real or mock), which steps are real, autopilot switch state, episodes flag, version, storage and voice checks, and the look bench's recent runs with their sheets | New `apps/web/src/pages/SystemPage.tsx`; `packages/core/src/views.ts:493-517` (additive health fields); `apps/api/src/routes/health.ts`; `api.ts` | S | Look bench merge for the runs list |

### 3.2 Suggested order

1. **Now, no dependencies:** D1 (shell), D3 (brand board), D13 (wording), D10 (published), D9's confirmation sheet. These answer three of the owner's five sentences within days and touch no file an in-flight branch owns.
2. **With task #43 and the look bench merge:** D2 (fold and hide).
3. **Film-first, then episode-aware:** D6 (rail and Making, films), D11 (money, films), D4 read-only tabs, D12.
4. **With A7:** D5 (queue), D7 (pitch with brief), D8 (episode page), then the episode halves of D6 and D11.
5. **Multi-channel operability:** D4 forms, D14, D15, D16.

### 3.3 Conflicts to settle before building

- `modules/judge/src/ideas.ts` `inbox()` is touched by A7, D2 and D5. One owner, one order.
- `apps/**` belongs to engineer A in the anthology plan (§12.2), and A7 lists only two web files. The dashboard packages above need their own owner for `apps/web/**`, with A7 reduced to routes, wiring and the server side of the cards.
- D6 must add a new derivation beside `deriveStages`, not change it: the nine stages feed `progress` and existing tests.
- D3's file route must serve vector files as inert images. It must not widen `/api/media/:id` without the safety headers.

---

## 4. Open questions for the owner

1. What should the product be called in the top bar, now that "Documentary Engine" no longer fits?
2. Should money show in US dollars as recorded, or also in Australian dollars at a stated rate (the pilot budget was confirmed in AUD)?
3. When the old channel is archived, should Tulip Mania and its cast library stay visible under "archived", or be hidden entirely?
4. On Home, should stage gates for an L0 channel appear as cards (many cards per film), or should Say What? simply be moved to L1 so only the two gates and escalations appear?
5. At Gate 2, should "approve" be blocked when the Judge says "not ready", or allowed with an extra tick?
