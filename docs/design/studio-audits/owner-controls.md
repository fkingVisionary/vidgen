# Owner controls audit: decisions, settings, stops, spend, notifications

Date: 2026-12-04. Scope: the owner's control surface for a mostly autonomous, multi-channel studio.
Read-only audit of `/home/user/vidgen` (branch `ccr-d2d27e6c-lnf0fe`), the in-flight worktrees
(`vidgen-a4`, `vidgen-a5a`, `vidgen-b6`, `vidgen-lb`) and production (GET requests only).
Nothing was edited, built or tested. Paths are relative to `/home/user/vidgen` unless a worktree is named.

Sizes follow the anthology design's convention (`docs/design/ANTHOLOGY_EPISODES.md:1914`): **S** up to 2 days,
**M** 3 to 5 days, **L** 6 to 10 days.

---

## 0. The short version

1. **What needs the owner does not reach the owner.** The inbox holds only ideas and finished videos
   (`modules/judge/src/ideas.ts:519-561`). Every escalation, failed job, cost overrun, failed upload and broken
   sign-in is written to one project's activity log and is visible only if the owner opens that project
   (`modules/judge/src/autopilot.ts:758-771`, `apps/web/src/components/judge.tsx:52-54`). The inbox badge does not
   count them (`apps/web/src/components/Layout.tsx:20`). There is no notification of any kind in the code.
2. **There is no stop the owner can reach from a phone.** The kill switch is a deployment variable read once at
   start (`apps/api/src/env.ts:165`, `apps/api/src/container.ts:211`). `ChannelStatus.PAUSED` exists in the schema
   (`packages/database/prisma/schema.prisma:546-550`) but no route writes it and the autopilot, the publisher and
   the manual routes never read it. "Pause" was done on production by dropping a channel to L0
   (`docs/DECISIONS.md:414-417`). Jobs already queued, and uploads already approved, run on under all of these.
3. **Nothing bounds or shows total spend.** One cap exists: per video, checked only when the autopilot starts a
   step (`modules/judge/src/budget.ts:119-127`, `autopilot.ts:715-721`). No per-day, per-month, per-channel or
   studio-wide limit (KI-63, `docs/KNOWN_ISSUES.md:92`), no spend page, and the ledger has no channel column
   (`schema.prisma:988-1032`, KI-64). Production shows the consequence: the one test film has spent **$47.22
   against a $15 cap** (GET `/api/projects/tulip-mania`, `autopilot.budget`).
4. **Gate 2 is one tap from public, with no undo.** Default privacy is public
   (`packages/core/src/contracts/channel-profile.ts:398`); the publish button is shown even on a video the Judge
   sent back (`apps/web/src/pages/InboxPage.tsx:85`); no route cancels an approved publication; a film has no
   "not this one". It is masked today only because publishing is not configured in production
   (`GET /api/channels/<slug>/connection` returns `configured:false` for both channels).
5. **Settings that govern autonomy and spend are split three ways and mostly out of reach.** The level is on the
   channel row (dashboard), caps are in the versioned channel guide (API only, no form, pinned per video), and
   the scheduler, flags, ceilings and the kill switch are deployment variables.

The proposals in section 4 add: one "Needs you" queue with typed one-tap actions; a global stop and a per-channel
pause that every spender checks; a spend ledger by channel and day with limits the dashboard can only lower below
the deployment ceilings; an activity feed; notifications from one outbox; and Gate 2 guards (confirm, undo
window, cancel). Credentials stay in deployment configuration throughout.

---

## 1. What exists (with evidence)

### 1.1 The machinery that acts without the owner

| Actor | What it does on its own | Gate on it | Evidence |
|---|---|---|---|
| Autopilot | For a project whose channel is above L0: has the Judge score each stage gate, approves / sends back / escalates, starts the next paid stage | `AUTOPILOT_ENABLED` (env, read at start); the channel's `autonomyLevel`; the per-video cap | `modules/judge/src/autopilot.ts:233-245` (run), `:255-304` (step), `:99` (L2 and L3 run as L1), `apps/api/src/container.ts:211` |
| Judge advice at L0 | Every finished render gets one advisory judgement even at L0 or with the switch off (a paid call unless a pre-check decides) | at most 2 tries per render, an hour apart | `autopilot.ts:241`, `:537-555`, `:121-124` |
| Ideas scheduler | Every `IDEAS_INTERVAL_MINUTES` (default 360), each ACTIVE channel above L0 with fewer than `IDEAS_MIN_WAITING` (3) ideas waiting gets a batch of 5 | `AUTOPILOT_ENABLED && IDEAS_AUTOGENERATE`; rests a day after two empty batches | `modules/judge/src/scheduler.ts:34-39`, `:50-60`; `container.ts:213` (batch size 5 is a literal); `modules/judge/src/ideas.ts:313-331` |
| Episode pitch (branch A4) | With episodes on, an L1 anthology channel is pitched an episode whenever it has none in PITCHING or PITCHED | `EPISODES_ENABLED`; the guide must set `production.episodeCapUsd` | `/home/user/vidgen-a4/modules/judge/src/scheduler.ts:63-68`; `/home/user/vidgen-a4/modules/judge/src/episodes/service.ts:167-181` |
| Publisher loop | Every 60 s uploads whatever publication is due, one at a time | Starts only when the publishing OAuth client is configured; uploads only rows created by a Gate 2 approval | `modules/judge/src/publisher.ts:213-245`, `:159-194` |
| Job runner | Claims the oldest QUEUED job | `WORKER_ENABLED`; nothing else | `packages/pipeline/src/queue.ts:36-51`; `apps/api/src/server.ts:42` |

The embedded server starts the runner, the scheduler and the publisher only when `WORKER_ENABLED`
(`apps/api/src/server.ts:42-46`). The standalone worker starts only the runner (`apps/api/src/worker.ts:24`), so a
split deployment (web with the worker off, plus a worker) would run neither the scheduler nor the publisher.

### 1.2 Every decision the system asks of the owner today

"One tap" means: decidable from a card on a phone with one press (plus a confirm where the action is
irreversible or public). "Context" is what the owner needs on that card to decide well.

| # | Decision | Where it lives now | One tap today? | Could be one tap? | Context shown / context missing |
|---|---|---|---|---|---|
| D1 | **Gate 1: approve or deny an idea.** Approval creates the project and starts research at once | `ideas.ts:477-516`; `apps/api/src/routes/studio.ts:40-47`; card `apps/web/src/components/ideas.tsx:43-153` | Approve: yes. Deny: two taps, reason optional | Yes (keep). Add a short undo, because research starts immediately (`ideas.ts:509`) | Shown: weighted score, band, per-criterion scores, hook, premise, angle, evidence notes, risks, hard failures, length. **Missing:** what approval commits (the per-video cap and the expected cost), channel spend this period against its limit, productions already in flight, whether the channel can publish |
| D2 | Gate 1 for a project not started from an idea: approve the research dossier | `autopilot.ts:96`, `:268`; `apps/api/src/routes/projects.ts:74-80`; only on the Research page | No | Yes, as a card with the dossier's quality summary | Missing from the inbox entirely |
| D3 | **Gate 2: approve a finished film for publishing** (privacy, optional time) | `publisher.ts:159-194`; `studio.ts:109-117`; `apps/web/src/components/publish.tsx:9-39` | Yes: "Approve and publish" at the channel's default privacy, which defaults to public (`channel-profile.ts:398`) | Yes, but it must be guarded: confirm sheet, undo window, not the primary action when the Judge did not pass it | Shown: the video, the Judge's verdict, score and summary, duration, the **render's** cost (`ideas.ts:543`, not the video's total), the package. **Missing:** total spend against the cap, the Judge's listed faults, the connection state before the tap (it fails after the tap: `publisher.ts:180`), a proposed slot, a way to say no |
| D4 | Pick the title; pick the thumbnail | `studio.ts:61-74`; `apps/web/src/components/package.tsx` | Yes | Already | Pays-off flags are shown per option |
| D5 | Package a video by hand (paid: one call, two with honest titles) | `studio.ts:53-58`; `package.tsx:31-33`; estimate `budget.ts:43-53` | Yes | Yes, with the price on the button | The button shows no price; the manual route is not budget-checked (deliberate: `autopilot.ts:627`) |
| D6 | **Escalations** (see the next table) | Activity log and Judge panel of one project only: `autopilot.ts:758-771`, `:803-808`; `judge.tsx:52-54` | No: the owner must find the project first | Most of them: yes | Not in the inbox (`ideas.ts:560`), not in the badge (`Layout.tsx:20`) |
| D7 | At L0: every stage gate (research, story selection, story, script and its sections, voice takes, storyboard and its shots, the render with its cost confirmation) | The stage pages (`apps/web/src/main.tsx:31-37`) | No, by nature | Partly: "approve as the Judge advises" from a card when an advisory judgement is PASS | The Judge advises at L0 only when asked (`apps/api/src/routes/judge.ts:38-54`), except on renders |
| D8 | Ask a channel for ideas (paid, one call) | `studio.ts:28-35`; `apps/web/src/pages/ChannelPage.tsx:205-207` | Yes | Yes, with the price | No price; not budget-checked; allowed for a paused or L0 channel (`ideas.ts:352-363`) |
| D9 | **Set a channel's autonomy level** | `routes/judge.ts:87-105`; `ChannelPage.tsx:95-127` | Select, then Save | Yes, behind a preview | Raising it advances every unpublished project of the channel at once (`routes/judge.ts:102`) and arms the scheduler. No preview of what starts or what it may spend |
| D10 | Connect, reconnect or disconnect the publishing account | `studio.ts:79-106`; `ChannelPage.tsx:130-172` | Disconnect is one tap with no confirm (`ChannelPage.tsx:156`) | Connect is a sign-in in the browser by design; disconnect needs a confirm | Credential boundary: the token is sealed and never returned (`publisher.ts:136`, `:57-58`) |
| D11 | Craft decisions: review note to rule or dismiss; house-style example; adopt the newest guide on a project; pronunciations; content opportunities | `routes/animation.ts:180-193`, `:214-220`; `routes/writing.ts:43`; `routes/voice.ts:123`; `routes/story.ts:76` | One tap each on their pages | Fine as they are | Optional at L1, except pronunciations (KI-73) |
| D12 | Channel length, script style, a new rule, the whole profile | `studio.ts:122-129`; `routes/animation.ts:246-276` | Length and style: yes. Profile: **no dashboard form** (`apps/web/src/api.ts` has no profile call) | Per field, yes | See section 1.4 |
| D13 | Retry a failed job; rewind a project | `routes/jobs.ts:19-26`; `routes/projects.ts:92-96` | From the project page | Retry: yes from a card | A retry is paid; no price shown |
| D14 | Run the autopilot now; ask the Judge (paid) | `routes/judge.ts:79-84`, `:38-54`; `judge.tsx:67-83` | Yes | Already | No price on "Ask the Judge" (about $0.15: `budget.ts:42`) |

**The escalations behind D6.** Each is one `AUTOPILOT_ACTION` event with `action: 'ESCALATED'` and free text.
Only escalations that name no judgement carry a `key` (`autopilot.ts:758-762`); none carries a machine-readable
kind, so the dashboard cannot attach the right button.

| Escalation | Raised at | What the owner actually has to decide | One tap possible? |
|---|---|---|---|
| The Judge's verdict is ESCALATE | `autopilot.ts:349-351`, `:634-636` | Approve anyway, send back with the Judge's fixes, or open it | Yes (approve anyway: `routes/projects.ts:74`) with score, criteria, risks and fixes on the card |
| Send-back limit reached | `:368-373`, `:640-642`; limits `budget.ts:155-166` | Accept as it is, or pay for one more revision | Yes, with the revision's estimate |
| Cost overrun: per-video cap, per-render cap, or the Judge's own call does not fit | `:715-721`, `:724-732`; `modules/judge/src/judge.ts:153-159` | Raise this video's budget, or stop the video | Yes, **but no control exists**: a single video's cap cannot be raised at all (section 2, item 5) |
| A job failed | `:260-264` | Retry or rewind | Yes (retry) |
| The Judge could not answer | `:333-336`, `:608-611` | Ask again or decide yourself | Yes |
| Narration blocked (usually names without a pronunciation: KI-73) | `:471-475` | Say how each name is spoken | Per name: accept a suggestion (one tap) or type |
| Render failed or cannot start | `:505-516`, `:648-650` | Render again (paid) | Yes, with the estimate |
| The channel's configuration cannot be read | `:702-712` | Fix the guide | No: needs an edit; the card should say what is wrong and link to it |
| Nothing under review, or still under review after the Judge acted | `:313-316`, `:319-323` | Look at it | No |
| Judge passed but approval or budget refused | `:359-365` | As cost overrun, or open it | Depends on the reason |

### 1.3 Every decision the system will ask for episodes

From the design (`docs/design/ANTHOLOGY_EPISODES.md`), the merged contracts
(`packages/core/src/contracts/episode.ts`) and the branches. The routes (`/api/episodes/*`), the inbox cards and
the episode page are work package A7, not started (`ANTHOLOGY_EPISODES.md:1924`); the Director that raises the
escalations is A5b, not started.

| # | Decision | Contract / design | One tap? | Context the owner needs |
|---|---|---|---|---|
| E1 | Ask for an episode pitch: story count (a pilot is always asked for, never scheduled), an optional lower cap, and the owner's brief (theme, named stories) | `episode.ts:148-151`; `ANTHOLOGY_EPISODES.md:1203-1206`; brief: `docs/DECISIONS.md:445-449` (not in the contract yet) | A standard episode: yes. A pilot: a short form (stepper, cap, brief) | The scaled cap and expected cost (`ANTHOLOGY_EPISODES.md:1210-1212`: pilot expected about $45, cap about $66), spend this period, episodes already in flight |
| E2 | **Gate 1: approve the theme** (optionally strike candidates, optionally retire them) **or deny with a reason of at least 10 characters** | `episode.ts:155-170`; service `/home/user/vidgen-a4/modules/judge/src/episodes/service.ts:312` | Approve: yes. Strike: tap candidates, then approve. Deny: reason chips plus text | Theme and logline; 6 to 8 candidates with estimated scores; a weak-pitch flag (`ANTHOLOGY_EPISODES.md:1035`); guard notes; **what approval commits**: one story cap per slot (`:1820`) up to the episode cap; the runtime window; expected wall-clock (`:36`) |
| E3 | Commissioning ran out of replacements or repitches | `ANTHOLOGY_EPISODES.md:1031-1032` | Three buttons: repitch, proceed with the stories at hand, cancel | Which candidates failed and why (the ledger), spent so far, headroom |
| E4 | The EPISODE gate escalated, or its send-backs are used up | `:1163` | Three buttons: proceed anyway, replace story X, cancel | The Judge's summary, the running order, estimated runtime against the window |
| E5 | Runtime outside the window with nothing left to add or drop | `:1187`, `:1192` | Buttons, but the design does not list the owner's options (open question 5) | The measured numbers per story |
| E6 | The pronunciation card: one per episode, the names the pass was unsure of | `:1310-1319` | "Accept all suggestions", or per name | Each name, its sentence, the suggestion, a play button |
| E7 | Budget: a commitment or a fix route does not fit the episode cap | `:1830`, `:1727`; raise route `:1806` | "Raise by the amount needed" (one tap plus confirm), or cancel | Committed, cap, headroom, what the amount buys. **No deployment ceiling bounds an episode cap** (the guide allows up to 1000: `channel-profile.ts:389`) |
| E8 | The pitch job failed three times; a job failed; the frame script's send-backs are used up | `:117`, `:1039`, `:1037` | Resume (`POST /api/episodes/:id/resume`, `:132`) or cancel | The failure, the cost of trying again |
| E9 | **Gate 2: approve the episode** (title, thumbnail variant, privacy, the proposed publish time) **or reject with a reason, a target and a kind** | `/home/user/vidgen-b6/packages/core/src/contracts/episode.ts:178-208`; `/home/user/vidgen-b6/modules/judge/src/publisher.ts:236-299`; `ANTHOLOGY_EPISODES.md:1729-1734` | Approve: one tap plus confirm. Reject: pick chapters on the timeline, reason chips, confirm | The cut, the FINAL verdict and faults, the QA report, the pays-off results, the names the Judge pronounced (`:1319`), cost against the cap, the schedule proposal (`:1773-1775`), and **each fix route's cost and time before rejecting** (`:1715-1725`) |
| E10 | Lift a strike on a story (only the owner can) | `docs/DECISIONS.md:473-475` ("a dashboard control, built with the owner controls") | Yes | The story, when and why it was struck |
| E11 | Cancel an episode | `ANTHOLOGY_EPISODES.md:130` | One tap plus confirm | Spent so far; what is kept (catalogue stories) |
| E12 | After the pilot: the full episode's cap | `:1216-1217`, `:1806` | A number field | Measured pilot cost per stage against the estimates (`:1895-1906`) |

An escalation "never changes the status. It sets `episodes.hold_reason` and records an `EPISODE_ESCALATED`
ProjectEvent with an Inbox item on the frame project" (`ANTHOLOGY_EPISODES.md:132`). So episodes are designed
with the hold and the inbox item that films lack; films should be brought to the same model, not the reverse.

### 1.4 Every setting that governs autonomy and spend, and where it lives

"Guide" means the versioned channel guide's profile, changed only by `PUT /api/channels/:ref/profile`
(`routes/animation.ts:269-276`). It has **no dashboard form**, and a video reads the guide version it is pinned to
(`budget.ts:105-109`), so a changed cap reaches new videos only.

| Setting | Lives in | Evidence | In the dashboard today? | Proposed home |
|---|---|---|---|---|
| Kill switch `AUTOPILOT_ENABLED` | Deployment | `env.ts:165`; read once `container.ts:211`, `:213` | Read-only, inside a project's Judge panel (`judge.tsx:50`) | Stays as the deployment master. **Add** a dashboard stop that can only make the studio more stopped (proposal OC-4) |
| Autonomy level per channel | Channel row | `schema.prisma:2559`; `routes/judge.ts:87-105` | Yes (`ChannelPage.tsx:95-127`) | Dashboard, with a preview (OC-9). L2 and L3 stay unbuilt (`core/src/contracts/judge.ts:24`) |
| Channel status ACTIVE / PAUSED / ARCHIVED | Channel row | `schema.prisma:546-550`, `:2557` | Shown if not ACTIVE (`ChannelsPage.tsx:30`); **no route sets it** | Dashboard per-channel pause (OC-4) |
| Per-video cap | Guide (`production.videoCapUsd`), under the deployment ceiling `STUDIO_MAX_VIDEO_COST_USD` | `channel-profile.ts:377`; `env.ts:167`; `budget.ts:82-92` | No | Dashboard per-channel form for the guide value (new videos); a per-video **grant** for exceptions (OC-5). Ceiling stays deployment |
| Per-render cap | Guide (`production.animationCapUsd`), under `ANIMATION_MAX_COST_USD` | `channel-profile.ts:379`; `env.ts:153` | Only as the ceiling on the render form | As above |
| Episode cap | Guide (`production.episodeCapUsd`), snapshotted into the episode at pitch | `channel-profile.ts:389`; `ANTHOLOGY_EPISODES.md:1801` | No | Dashboard per-channel form; a new deployment ceiling above it (OC-5) |
| Per-job ceilings: research, story, script, storyboard | Deployment | `env.ts:121`, `:127`, `:131`, `:139` | No | Deployment (engineering safety nets). Show read-only |
| Voice limits: confirm threshold, characters per job, concurrency | Deployment | `env.ts:113-117` | No | Deployment. Show read-only (production is set low: KI-60) |
| Send-back limits per gate; episode loop bounds | Code constants | `budget.ts:155-166`; `episode.ts:35-54` | No | Stay code ("never configuration": `episode.ts:31`). Show read-only on the card that hits one |
| Ideas scheduler: on/off, interval, minimum waiting, batch size | Deployment, global (batch size a literal) | `env.ts:182-186`; `container.ts:213` | No | **Per-channel dashboard settings** with deployment defaults: it is recurring spend the owner should switch on per channel (OC-8) |
| Cadence: how many videos or episodes a channel makes per week, how many at once | **Nowhere** | The plan lists "formats and cadence … monthly budget" as channel identity (`docs/STUDIO_PLAN.md:15-16`); the episode pitch fires whenever none is open (`vidgen-a4 …/service.ts:179-181`) | No | Per-channel dashboard setting: maximum productions in flight, and a weekly target (OC-8) |
| Per-day, per-month, per-channel and studio-wide spend limits | **Nowhere** | `docs/STUDIO_PLAN.md:92`; KI-63; `docs/PRODUCTION_READINESS.md:103` | No | Dashboard, under new deployment ceilings (OC-5) |
| Episodes feature flag `EPISODES_ENABLED` | Deployment | `env.ts:190` | No | Deployment (it has a start-up rule: `env.ts:227-241`). A channel opts in through its guide's format and episode cap |
| Music generation flag | Deployment | `env.ts:101` | No | Deployment |
| Default privacy, honest titles, made-for-kids, category, disclosure line | Guide (`publishing`) | `channel-profile.ts:394-409` | Privacy is pre-selected at Gate 2 (`apps/web/src/publish-plan.ts:7-10`); none editable | Dashboard per-channel form (guide-level) |
| Publish schedule: slot, time zone, undo window | **Nowhere** ("The profile has no timezone or slot settings, and this design adds none": `ANTHOLOGY_EPISODES.md:1775`) | — | No | Per-channel dashboard settings (OC-3, OC-8) |
| Commissioning bars and hard failures | Guide (`editorial.commissioning`) | `ideas.ts:131-135`, `:379` | No | Dashboard per-channel form (guide-level) |
| Idea length per channel | Channel row | `schema.prisma:2563-2564`; `studio.ts:122-129` | Yes (`ChannelPage.tsx:209-218`) | As is |
| Voice profile bound to a channel | Channel row | `schema.prisma:2561`; `routes/judge.ts:91-96` | Not on the Autonomy section (it sends only the level: `ChannelPage.tsx:97`) | Dashboard |
| Look threshold, image model per channel | Guide (`production`), defaults in deployment | `channel-profile.ts:381-383`; `env.ts:161` | No | Guide form (advanced) |
| Models by role (creator, Judge, packager, ideas, QA, animation, per-step lists) | Deployment | `env.ts:80`, `:133`, `:141`, `:155`, `:159`, `:169`, `:178`, `:180`, `:192` | No | **Deployment only.** The independence rule is checked at start (`env.ts:227-241`); a dashboard switch could break it mid-run. Show read-only per role |
| Provider selection (real or mock) | Deployment | `env.ts:66-76` | Read-only (MOCK banner: `Layout.tsx:50-55`) | Deployment only |
| Prices used for estimates | Deployment | `env.ts:85`, `:95`, `:147`, `:149` | No | Deployment; show read-only next to estimates |
| Worker: enabled, concurrency, attempts, lock timeout | Deployment | `env.ts:60-64` | Worker state in the header (`Layout.tsx:46`) | Deployment only |
| Look bench cap and time limit (branch) | Code constants and deployment | `/home/user/vidgen-lb/apps/api/src/routes/bench.ts:44-45`, `:231` | Per run, in the request | As is; counted in the spend ledger |
| **Credentials:** dashboard user and password, database URL, the four provider keys, storage keys, the publishing OAuth client, the token sealing key | Deployment | `env.ts:52-58`, `:79`, `:82`, `:88`, `:97`, `:106-107`, `:173-176` | Never shown (only `configured` yes/no: `publisher.ts:57-58`) | **Deployment only, always.** The dashboard may show "set / not set" and nothing else |
| The per-channel publishing token | Database, sealed | `publisher.ts:136` | Never returned | As is; set only by the owner's own sign-in (`studio.ts:82-101`) |

### 1.5 Production facts (GET only, 2026-12-04)

- Two channels, both `status: ACTIVE`, both `autonomyLevel: L0` (`GET /api/channels`). History & Economics is
  "paused" only in the sense of L0; its status column says ACTIVE.
- The autopilot is enabled in production (`autopilot.enabled: true` on the project detail). So setting any
  channel to L1 from the dashboard starts the machine immediately.
- Inbox: 5 ideas waiting (History & Economics, scores 7.8 to 8.2, no band), 1 video (Tulip Mania, Judge
  SEND_BACK, packaged, default privacy public, cost shown $1.08), 1 batch on record (`GET /api/inbox`).
- Tulip Mania: status VOICE_REVIEW, **$47.22 spent** over 1,238 ledger calls, cap shown $15 (platform)
  (`GET /api/projects/tulip-mania`). It was made by hand at L0, where the cap is not applied.
- Publishing: not configured and no channel connected (`GET /api/channels/<slug>/connection`). No publication
  rows (`GET /api/publications`).
- I did not read deployment variables, so the scheduler's values and the ceilings other than the one above are
  unknown.

---

## 2. What is missing or wrong, ranked by how much it hurts the owner

**1. The system cannot tell the owner it needs them.** (Highest: it defeats "mostly autonomous".)
- The inbox returns `{ ideas, videos, batches, ideasPaused }` and nothing else (`ideas.ts:560`).
- Escalations, failures and cost overruns are events on one project (`autopilot.ts:765-771`); the only place
  that turns them into "waiting for you" is `Autopilot.state()` for one project (`:776-811`), shown in that
  project's Judge panel (`judge.tsx:52-54`).
- The header badge counts ideas plus videos the Judge did not send back (`Layout.tsx:20`).
- A failed upload puts the video back in "Videos to watch" (`ideas.ts:533`) with no error on the card
  (`InboxVideoView` has no publication field: `packages/core/src/contracts/studio.ts:102-117`). A lapsed sign-in
  is visible only on the channel page (`ChannelPage.tsx:163`).
- No notification code exists (no push, mail or webhook anywhere in `apps`, `modules`, `packages`); the web app
  has no manifest and no service worker (`apps/web/index.html`).
- Escalations are free text with no kind, so even once listed, the dashboard cannot offer the right action
  (`autopilot.ts:758-762`).

**2. The owner cannot stop anything from the dashboard.**
- The kill switch is deployment configuration read at start (`env.ts:165`, `container.ts:211`). Changing it
  means changing a variable and redeploying.
- With the switch off: running and queued jobs still run (`queue.ts:36-51` has no condition), due uploads still
  upload (`publisher.ts:213-216`, `:234`), manual paid actions still work, and the Judge still advises on
  renders (`autopilot.ts:270-274`).
- Channel pause: the enum exists, nothing writes it. Readers: the scheduler (`scheduler.ts:50`) and the inbox's
  rest notice (`ideas.ts:523`). Not the autopilot (`autopilot.ts:247-252` loads only the level), not the
  publisher, not `ideas.generate` (`ideas.ts:352-363`).
- The workaround used on production, L1 to L0 (`docs/DECISIONS.md:414-417`), forgets the level, leaves queued
  jobs running, and on the way back advances every project at once (`routes/judge.ts:102`).
- There is no way to stop or shelve one film: no hold, no cancel, no archive route (the route list has none;
  `archivedAt` is used for episode frames only: `packages/pipeline/src/project-service.ts:1291`).

**3. Total spend is unbounded and invisible.**
- One cap, per video, applied only by the autopilot (`autopilot.ts:715-721`). Manual starts bypass it (KI-63);
  production shows $47.22 against $15.
- Research started by a Gate 1 approval is not checked against it (`ideas.ts:509`; KI-61).
- Ideas batches are not budget-checked and are recorded with no project and no channel
  (`ideas.ts:383`, `modules/animation/src/ledger.ts:17-22`). The ledger has no channel column
  (`schema.prisma:988-1032`; KI-64). Look-bench spend is also project-less
  (`/home/user/vidgen-lb/apps/api/src/routes/bench.ts:272`).
- No route sums spend across projects; cost exists per project only (`apps/api/src/views.ts:107-141`).
- With several L1 channels, daily spend is the number of approvals times the cap, plus recurring batches and
  pitches. The plan of record asks for "per-channel monthly cap; server-wide cap" (`docs/STUDIO_PLAN.md:92`).
- An episode cap has no deployment ceiling (`channel-profile.ts:389`), and nothing limits how many episodes
  are in production at once (`vidgen-a4 …/service.ts:179-181`).

**4. Gate 2 is unsafe for a phone.**
- One tap publishes at the channel's default privacy, which defaults to public (`publish.tsx:31-33`,
  `channel-profile.ts:398`, `publisher.ts:166-174`).
- The approval uploads immediately (`publisher.ts:190-192`: `notBefore: new Date()`, then `tick()`). No undo
  and no route to cancel a SCHEDULED or WAITING publication.
- The publish control is rendered for every video, including one the Judge sent back (`InboxPage.tsx:85`).
- A film cannot be declined: there is no reject or archive, so it sits in the inbox for good.
- The card's cost is the last render's, not the video's (`ideas.ts:543`): $1.08 shown for a $47.22 film.
- By reading, not reproduced: the film approval checks for an open publication and then creates one outside a
  transaction (`publisher.ts:177-190`), so a retried tap could create two publications and two uploads. The
  episode path on branch B6 locks the cut row (`/home/user/vidgen-b6/modules/judge/src/publisher.ts:280-283`).

**5. The owner cannot change the numbers that govern spend.**
- Caps live in the guide with no form; a new guide version does not reach a video already pinned.
- One video's budget cannot be raised at all. A cost-overrun escalation (`autopilot.ts:719`) therefore has no
  answer except editing the guide through the API and adopting it on the project, or changing the deployment.
- Scheduler knobs are global deployment values (`env.ts:182-186`): one interval and one threshold for every
  channel.

**6. Raising the autonomy level has no preview.** Save immediately advances every unpublished project
(`routes/judge.ts:102`) and, since the autopilot is on in production, arms the scheduler for that channel.

**7. No activity feed, and channel-level changes leave no durable trace.** Level, length, profile, connection
and idea-batch requests are server log lines only (`routes/judge.ts:100`, `studio.ts:33`, `:127`,
`routes/animation.ts:274`). Project events exist per project (`schema.prisma:968-983`) with no cross-project
route and no index on time alone (`:981`).

**8. Decision cards do not show the cost of deciding.** Approve an idea, package, ask for ideas, ask the Judge,
retry: none shows a price, although estimates exist (`budget.ts:34-45`).

**9. The standalone worker would silently drop the scheduler and the publisher** (`worker.ts:24` against
`server.ts:42-46`). Not hurting today (the worker is embedded), but any stop or limit design must run in
whichever process spends.

**10. Phone friction.** Browser Basic auth (`apps/api/src/auth.ts:18-39`); a header of five links plus health
text (`Layout.tsx:29-47`); a new channel is a JSON text box (`apps/web/src/pages/ChannelsPage.tsx:85-86`); the
dashboard cannot say whether the autopilot is on, which ceilings apply or whether publishing is configured
(`routes/health.ts:25-36` has none of it).

**11. Small and misleading.** The API accepts L2 and L3 and runs them as L1
(`packages/core/src/contracts/judge.ts:160`, `autopilot.ts:99`); the dashboard disables them
(`ChannelPage.tsx:114`). Disconnecting a channel leaves its scheduled publications to fail on the next tick
(`publisher.ts:255`).

---

## 3. Design principles the proposals follow

1. **One queue.** Everything that waits on the owner is one list with a count, across channels, films and
   episodes. Each item says what, why, what it costs and offers the one or two actions that resolve it.
2. **The dashboard can make the system more careful, never less than the deployment allows.** Stops are a
   logical AND with the deployment switch. Limits are a minimum with the deployment ceilings.
3. **Operational settings act now; creative settings are versioned.** Pause, limits, cadence and scheduler
   switches sit on the channel row and apply at once to everything in flight. Caps per video, privacy defaults
   and commissioning bars stay in the guide, where a video keeps the version it was made with.
4. **Every spender asks one function.** One check (`mayStart`) that knows the stop, the pause and the limits,
   called from the same few places that already exist: the job claim, the autopilot's budget check, the Judge's
   budget check, the ideas service, the Director's `canCommit`, the publisher's tick and the paid manual routes.
5. **A tap never crosses an approval boundary silently.** Anything that publishes, raises a limit, resumes a
   stopped system or turns on recurring spend shows the consequence and takes a second, deliberate confirm.
6. **Mock is labelled.** Spend rows and feed lines from mock providers are marked MOCK and never summed into
   real totals (the ledger has `is_mock`: `schema.prisma:998`).

---

## 4. Proposals

File ownership matters: `autopilot.ts` is A6's, the Director is A5b's, and `routes/episodes.ts`,
`container.ts`, `server.ts`, `worker.ts`, `ideas.ts` `inbox()`, `InboxPage.tsx` and `EpisodePage.tsx` are A7's
(`ANTHOLOGY_EPISODES.md:1923-1924`); `publisher.ts` is B6's. Each proposal says what it waits for.

### OC-1. "Needs you": one attention queue with typed, one-tap actions (M)

- **What.** A new `attention` list in the inbox: every film or episode waiting on the owner for any reason
  other than the two gates. Sources: the newest `ESCALATED` autopilot action since the project's status changed
  (the rule `state()` already uses: `autopilot.ts:803-808`); projects in FAILED; publications in FAILED;
  connections in ERROR; failed idea batches; the scheduler's rest notices; later, `episodes.hold_reason`.
- **Typed.** Add `kind` to the escalation event's data (additive JSON): `JUDGE_ESCALATED`, `SEND_BACK_LIMIT`,
  `COST_OVERRUN`, `RENDER_CAP`, `JOB_FAILED`, `JUDGE_UNAVAILABLE`, `PRONUNCIATION`, `CONFIG_UNREADABLE`,
  `RENDER_FAILED`, `STUCK`. The card maps kind to actions: retry, ask again, approve anyway, one more revision
  (with its estimate), grant budget (OC-5), open.
- **Count.** The header badge and the browser tab title count gates plus attention items.
- **Files.** New `modules/judge/src/attention.ts` and its test; `packages/core/src/contracts/studio.ts`
  (`AttentionItem`, `InboxView.attention`); `modules/judge/src/autopilot.ts` (`escalate()` and `record()` gain
  `kind`); `modules/judge/src/ideas.ts` (`inbox()` calls it); `apps/web/src/pages/InboxPage.tsx`; new
  `apps/web/src/components/attention.tsx`; `apps/web/src/components/Layout.tsx`.
- **Depends on.** A6 merged (same file). Agree the `AttentionItem` shape with A7 first so episode holds, the
  pronunciation card and the Director's escalations arrive in the same list. No migration.

### OC-2. Gate cards that show the consequence (S to M)

- **Gate 1 (idea, later theme).** Add: "Approving commits up to $X (this channel's cap per video); a video
  like this has cost about $Y"; the channel's spend this day and month against its limits; productions in
  flight; "can publish: yes / not connected". Estimate from `STEP_ESTIMATES_USD` (`budget.ts:34-45`) until
  measured costs exist.
- **Gate 2 (film, later episode).** Show the video's total spend against its cap (`spentUsd`, `budget.ts:174`),
  the Judge's faults as a list, the connection state, and a proposed slot. When the Judge's verdict is not PASS,
  the primary action becomes "Open" and publishing moves behind "Publish anyway".
- **Prices on paid buttons.** Package, ask for ideas, ask the Judge, retry, render again.
- **Films get a "Not this one".** Reason, then archive (OC-4's hold and archive), and a review note for the
  channel.
- **Files.** `modules/judge/src/ideas.ts` (inbox views); `modules/judge/src/budget.ts` (a whole-video
  estimate); `packages/core/src/contracts/studio.ts`; `apps/web/src/components/ideas.tsx`, `publish.tsx`,
  `package.tsx`; `apps/web/src/pages/InboxPage.tsx`; `apps/web/src/publish-plan.ts`.
- **Depends on.** OC-5 for the channel totals (the rest stands alone). Shares components with A7's cards.

### OC-3. Publishing safety: confirm, undo window, cancel, atomic approval (M)

- **Confirm.** Approving opens a sheet that restates title, thumbnail, privacy and time. Public and immediate
  takes a deliberate second action (hold or slide), never a single tap.
- **Undo window.** A new publication waits a channel-set number of minutes before its first upload attempt
  (`notBefore = now + window`, instead of `publisher.ts:190`). The card shows "Publishing in 4:59. Undo".
- **Cancel.** `POST /api/publications/:id/cancel` for SCHEDULED and WAITING rows. `status` is a string column
  (`schema.prisma:3100`), so `CANCELLED` needs no enum change; add `cancelled_at` and `cancelled_by` (additive).
  For an episode, the cut and episode return to awaiting approval.
- **Atomic.** The film approval takes a row lock and re-checks, as B6's episode path does.
- **Upload-time check for films.** Before sending anything, the loop confirms the publication is still wanted:
  not cancelled, the studio not stopped, the channel not paused (OC-4). B6 already adds an absolute Gate 2 check
  for episode cuts (`/home/user/vidgen-b6/modules/judge/src/publisher.ts:410-425`).
- **Failures surface.** A FAILED publication and an ERROR connection become attention items (OC-1).
- **Files.** `modules/judge/src/publisher.ts`; `apps/api/src/routes/studio.ts`;
  `packages/database/prisma/schema.prisma` and one additive migration; `apps/web/src/components/publish.tsx`;
  `apps/web/src/pages/InboxPage.tsx`.
- **Depends on.** B6 merged (same file). OC-4 for the stop and pause checks.

### OC-4. Stops: a global stop, a per-channel pause, a per-production hold (M)

- **Global stop.** A singleton row in a new `studio_controls` table: `stopped_at`, `stopped_by`, `reason`.
  Effective state = deployment switch on AND not stopped. The dashboard can stop and resume; it can never turn
  on what the deployment turned off. While stopped: no job is claimed, the autopilot starts and decides
  nothing, no batch or pitch starts, no upload starts, the Director does nothing, the look bench refuses to
  start, and paid manual routes answer 409 "the studio is stopped". Read-only pages and Gate decisions that
  spend nothing (deny, strike, cancel) still work.
- **Channel pause.** Use the existing `ChannelStatus.PAUSED` plus `paused_at`, `paused_by`, `pause_reason`
  (additive columns). `PUT /api/channels/:ref/status`. While paused the machine does nothing on its own for
  that channel (same checks, scoped by channel), and the level is kept. The owner's own explicit actions on a
  paused channel still work, each with a notice. Resuming shows the same preview as OC-9.
- **Production hold.** `POST /api/projects/:id/hold` and `/release` (additive `held_at`, `held_by`,
  `hold_reason` on projects), and an archive route for films. Episodes already have `hold_reason` and
  `resume` in the design.
- **Running jobs.** Version 1: a running job finishes (it is bounded by its own ceiling); the stop banner says
  so: "1 job still running: a render, up to $3". Version 2: both ledger writers
  (`packages/pipeline/src/context.ts:108`, `modules/animation/src/ledger.ts:20`) check the stop before each
  paid call and return the job to the queue without using an attempt.
- **Where the check goes.** One module, `modules/judge/src/controls.ts` (`studioState()`, `mayStart(channelId)`,
  cached for a few seconds). Callers: `packages/pipeline/src/queue.ts:44-50` (the claim's WHERE gains "not
  stopped, channel not paused, project not held"); `autopilot.ts:233` (`run()`); `scheduler.ts:47`;
  `ideas.ts:352`; `publisher.ts:229`; the Director's advance (A5b); the bench start
  (`vidgen-lb …/bench.ts:398`); a Fastify pre-handler for paid non-GET routes in `apps/api/src/app.ts`.
- **UI.** A red banner on every page while stopped; a "Stop everything" control behind a confirm on a new
  Controls page; a pause toggle in each channel's header and on the channel list.
- **Files.** `packages/database/prisma/schema.prisma` and one additive migration; new
  `modules/judge/src/controls.ts` and tests; `packages/pipeline/src/queue.ts`; `modules/judge/src/autopilot.ts`,
  `scheduler.ts`, `ideas.ts`, `publisher.ts`; new `apps/api/src/routes/controls.ts`; `apps/api/src/app.ts`;
  `apps/api/src/worker.ts` (so the split worker honours it); `apps/web/src/components/Layout.tsx`; new
  `apps/web/src/pages/ControlsPage.tsx`; `apps/web/src/pages/ChannelPage.tsx`, `ChannelsPage.tsx`.
- **Depends on.** A6 (autopilot), B6 (publisher), A5b (Director) for their files. The queue, scheduler, ideas
  and route parts can land first and already stop most spend.

### OC-5. Spend: attribution, a summary per day and per channel, limits, budget grants (L; splittable)

- **5a. Attribution (S).** Additive migration: `provider_calls.channel_id` (nullable), indexes on
  `(started_at)` and `(channel_id, started_at)`, a backfill from `projects.channel_id`. Both ledger writers set
  it: from the project, or from an explicit channel for ideas batches (`ideas.ts:383`), cast library calls and
  bench runs. Closes KI-64.
- **5b. Summary (M).** `GET /api/spend?from&to&group=day|channel|stage|provider`: totals split into
  vendor-reported and estimated, a count of unpriced calls, MOCK rows separate. A Spend page: today, this week,
  this month, per channel, each against its limit; the ten most expensive productions; recurring spend (ideas
  and pitches) as its own line. A studio time zone setting decides where a "day" starts (default UTC; the
  owner's budget is stated in Australian dollars at `docs/PRODUCTION_READINESS.md:107`, so a display currency
  with an owner-set rate is worth offering; totals are stored in US dollars).
- **5c. Limits (M).** Per channel: daily and monthly. Studio: daily and monthly. Each bounded above by new
  deployment ceilings (for example `STUDIO_MAX_DAILY_COST_USD`, `STUDIO_MAX_MONTHLY_COST_USD`, and an episode
  ceiling above `production.episodeCapUsd`). Enforcement is `mayStart` from OC-4 with an estimate: spent in the
  window plus the step's estimate must fit, checked by the autopilot's `budget()` (`autopilot.ts:715`), the
  Judge (`judge.ts:153-159`), the ideas service, the Director's `canCommit`
  (`/home/user/vidgen-a5a/modules/judge/src/episodes/budget.ts:185`) and the paid manual routes (closes KI-63).
  At 80% the owner is warned; at 100% the channel holds itself and raises one attention item: "Daily limit
  reached: $X of $Y. Raise today's limit by $Z, or wait until tomorrow". It never raises itself.
- **5d. Per-video budget grant (S).** A `PROJECT_BUDGET_GRANTED` event counted by `projectCaps`
  (`budget.ts:105-109`), mirroring the episode grant (`vidgen-a5a …/budget.ts:32`). It is the missing answer to
  a cost-overrun card: "Give this video $3 more", bounded by the deployment ceiling and the channel's limits.
- **Files.** `packages/database/prisma/schema.prisma` and additive migrations;
  `packages/pipeline/src/context.ts`; `modules/animation/src/ledger.ts`; `modules/judge/src/budget.ts`; new
  `modules/judge/src/spend.ts` and tests; `modules/judge/src/ideas.ts`; `apps/api/src/env.ts` (ceilings); new
  `apps/api/src/routes/spend.ts`; `apps/api/src/app.ts`; new `apps/web/src/pages/SpendPage.tsx`;
  `apps/web/src/api.ts`.
- **Depends on.** 5a first. 5c uses OC-4's `controls.ts`. A5a's episode budget for the Director hook.

### OC-6. Activity feed (S to M)

- **What.** `GET /api/activity?channel&since&kinds`: one stream across productions. Default kinds: approvals,
  autopilot actions, judgements, job failures, publications, level and status changes, settings changes, idea
  batches. Progress notes are off by default. Each line has the channel, the production, who (owner, judge,
  autopilot, scheduler), what, and what it cost.
- **Audit for what has no project.** A new `studio_events` table (additive): actor, channel, type, message,
  data. Written when the level, status, limits, scheduler switches, profile or connection change, when a batch
  or pitch is requested, and when the studio is stopped or resumed. These are log lines only today.
- **Files.** `packages/database/prisma/schema.prisma` and one additive migration (the table, and an index on
  `project_events(created_at)`); new `modules/judge/src/activity.ts`; `apps/api/src/routes/judge.ts`,
  `studio.ts`, `animation.ts` (write the audit rows); new `apps/api/src/routes/activity.ts`; new
  `apps/web/src/pages/ActivityPage.tsx`; a per-channel slice on `ChannelPage.tsx`.
- **Depends on.** Nothing. OC-4, OC-5 and OC-8 write into it.

### OC-7. Notifications from one outbox (M)

- **What.** A `notifications` table (additive) filled by the same producer as OC-1, one row per attention item
  key, so a notice is sent once and reminders are explicit. Events: a Gate 1 or Gate 2 item arrived; an
  escalation; a failure; a limit at 80% and at 100%; an upload published or failed; a sign-in lapsed; the
  studio stopped itself. A daily digest: made, published, spent per channel, waiting.
- **Delivery, in order of cost.** (1) In-app: badge, tab title, a "since you were last here" strip. No external
  system. (2) Push to the owner's phone from an installed dashboard: needs a web app manifest, a service
  worker and a signing key pair in deployment configuration. (3) An outbound webhook to a destination the
  owner chooses, its URL in deployment configuration.
- **Owner's preferences** (dashboard): which kinds notify, per channel; quiet hours; reminder interval.
- **Boundary.** A notification never carries a secret and never performs an action. It links to the card,
  which needs the dashboard login. Turning on (2) or (3) adds an external system and a credential, so it is
  an owner decision made in deployment configuration.
- **Files.** `packages/database/prisma/schema.prisma` and one additive migration; new
  `modules/judge/src/notify.ts` and tests; `apps/api/src/env.ts`; `apps/api/src/container.ts`, `server.ts`,
  `worker.ts` (the sender loop); new `apps/api/src/routes/notifications.ts`; `apps/web/public/` (manifest,
  service worker); `apps/web/src/components/Layout.tsx`; the Controls page.
- **Depends on.** OC-1. Push also needs OC-10 (a session login), see "not verified".

### OC-8. Per-channel Controls panel and a read-only Studio settings page (M)

- **Per channel, operational (channel row, immediate).** Status; level; daily and monthly limits; ideas
  on/off, minimum waiting, batch size, interval (defaults from the deployment values); maximum productions in
  flight and a weekly target; publish slot, time zone and undo window; notification preferences. Additive
  columns on `channels` (or one `settings` JSON column validated by a core contract).
- **Per channel, guide-level (a form over `PUT /api/channels/:ref/profile`).** Cap per video, per render and
  per episode; default privacy; honest titles; commissioning bars. The form says plainly: "applies to new
  videos; 2 videos in flight keep $15".
- **Studio settings (read-only, `GET /api/settings`).** The deployment switch, the stop, every ceiling, the
  scheduler defaults, feature flags, real or MOCK per provider, publishing configured or not, whether the
  token sealing key is set explicitly (yes or no only: KI-80), and the model in use per role with
  "independent of the creators: yes / no". No secret and no connection string is ever returned.
- **Scheduler change.** `IdeasScheduler.tick` reads the channel's own switches instead of one global config
  (`scheduler.ts:50-60`), and refuses a channel at its in-flight maximum. The episode pitch respects the same
  maximum.
- **Files.** `packages/core/src/contracts/` (a `ChannelControls` contract); `packages/database/prisma/schema.prisma`
  and one additive migration; `modules/judge/src/scheduler.ts`; new `apps/api/src/routes/controls.ts` (shared
  with OC-4); `apps/api/src/routes/health.ts` or a new settings route; `apps/web/src/pages/ChannelPage.tsx`;
  `apps/web/src/api.ts`; the Controls page.
- **Depends on.** OC-4 (same table and routes), OC-5 (limits), A4 merged (scheduler).

### OC-9. Preview before raising the level or resuming (S)

- **What.** `GET /api/channels/:ref/autonomy/preview?level=L1` answers: which productions resume and each
  one's next paid step with its estimate; whether the scheduler will start batches or pitches and what each
  costs; the most the channel can spend today without the owner (its daily limit). The Save button becomes
  "Review and turn on". The same sheet is used to resume a paused channel and to resume after a global stop.
- **Files.** `modules/judge/src/autopilot.ts` (a dry-run of `step()` that returns the intended action);
  `apps/api/src/routes/judge.ts`; `apps/web/src/pages/ChannelPage.tsx`.
- **Depends on.** A6 merged. Better with OC-5 (the daily limit).

### OC-10. Phone shell and a safer login (M)

- **What.** A login page that exchanges the deployment's dashboard credential for an HttpOnly, same-site
  session cookie (the credential stays in deployment configuration); a same-origin check on every non-GET
  route; an installable shell with a bottom bar: Needs you, Channels, Productions, Spend, Controls. A form for
  a new channel instead of the JSON box.
- **Files.** `apps/api/src/auth.ts`, `app.ts`; `apps/web/index.html`, `apps/web/public/`;
  `apps/web/src/components/Layout.tsx`; `apps/web/src/main.tsx`; `apps/web/src/pages/ChannelsPage.tsx`.
- **Depends on.** Nothing. OC-7's push depends on it.

### OC-11. The owner's strike control (S)

- **What.** A "Struck stories" list per channel with "Allow again", recorded with actor and reason. Required by
  SW-018 (`docs/DECISIONS.md:473-475`).
- **Files.** The guard and service on the A4 line (`modules/judge/src/episodes/guard.ts`, `service.ts`);
  `apps/api/src/routes/episodes.ts`; `apps/web/src/pages/ChannelPage.tsx`.
- **Depends on.** A4 and A4b merged; A7's route file.

### OC-12. Scheduler and publisher in the standalone worker (S)

- **What.** `worker.ts` starts the scheduler, the publisher and (A7) the Director sweep, guarded so only one
  process runs each. Without this, any future split deployment silently stops ideas and uploads.
- **Files.** `apps/api/src/worker.ts`, `server.ts`.
- **Depends on.** Fold into A7, which already edits both files.

### Suggested order

1. OC-4 (stops) and OC-5a (attribution): the owner can stop, and spend becomes countable.
2. OC-1 and OC-2: the owner is told, with the cost on the card. Agree the item shape with A7 first.
3. OC-3: before any channel is connected for publishing.
4. OC-5b to 5d and OC-8: limits and the Controls panel, before a second channel goes to L1.
5. OC-6, OC-9, OC-7, OC-10, then OC-11 and OC-12 with A7.

---

## 5. Approval boundaries, and how the design keeps the owner in charge

| Boundary | Where it is crossed today | Risk today | How the design holds it |
|---|---|---|---|
| **Spend: starting a production** | Gate 1 approval (`ideas.ts:495-509`); episode Gate 1 | The card does not say what it commits; research is outside the cap (KI-61) | The card states the commitment (OC-2). `mayStart` checks the channel and studio limits before anything paid (OC-5c). Undo within seconds |
| **Spend: recurring** | Choosing L1 silently turns on batches every 6 hours (`scheduler.ts:50-60`, `container.ts:213`); episode pitches likewise on the A4 branch | Recurring spend the owner did not explicitly approve | A per-channel switch, off for a new channel, with the price and frequency stated; counted against limits; shown as its own line on the Spend page (OC-8, OC-5b) |
| **Spend: raising a cap or limit** | Editing the guide through the API; the planned `POST /api/episodes/:id/budget` (`ANTHOLOGY_EPISODES.md:1806`) | No ceiling on an episode cap; no trace outside logs | Only the owner raises; never above a deployment ceiling; a confirm that shows old and new totals; an audit row with actor, amount and reason (OC-5, OC-6). The system only ever proposes |
| **Spend: manual paid actions** | Voice runs, storyboard, render, script, package, ask the Judge, ask for ideas, bench | They bypass the cap (KI-63; $47.22 against $15 on production) | The same `mayStart` check on every paid route; the price on the button; refused while stopped (OC-4, OC-5c) |
| **Spend: resuming** | Setting L1 again (`routes/judge.ts:102`) | Everything advances at once, unseen | The preview sheet (OC-9); the level is no longer the pause |
| **Publishing** | `POST /api/projects/:id/publish` (`studio.ts:109-117`); the upload loop (`publisher.ts:229-245`) | Public on one tap; no undo; no cancel; offered on a failed video | Gate 2 stays a person's act for every video (L2 and L3 remain unbuilt). Confirm, undo window, cancel, upload-time re-check, held by stop and pause (OC-3, OC-4). No notification can approve |
| **Credentials** | Deployment variables (`env.ts`); the per-channel sign-in (`studio.ts:82-101`) | The sealing key may be derived from the dashboard password (KI-80); Basic auth on every request | Credentials never enter the dashboard, the database in clear, the feed, a notification or this report. Settings pages show "set / not set". New secrets (push key pair, webhook URL) are deployment configuration. The sign-in stays the owner's own act in their browser. The Studio settings page warns, without detail, when the sealing key is not set explicitly |
| **External systems** | The publishing account; later a push service or webhook | — | Each is switched on only by the owner in deployment configuration; the dashboard shows which are on |
| **Brand** | Not touched by anything here | — | None of these proposals reads, changes or reuses any channel's logo, mascot, palette or artwork. The installable shell uses a neutral studio icon, not a channel's mark |

Defaults for a new channel under this design: L0, ideas and pitches off, limits at the deployment defaults,
default privacy private until the owner chooses otherwise. A channel becomes autonomous only through the
preview sheet.

---

## 6. Open questions for the owner or the designers

1. **Time zone and currency.** Which time zone starts a "day" for limits and the digest, and should the
   dashboard show Australian dollars beside US dollars (at a rate the owner sets)?
2. **Limits to start with.** A daily and monthly limit per channel and for the studio, and the deployment
   ceilings above them. The pilot's approved budget is about US$66 for one episode
   (`docs/PRODUCTION_READINESS.md:105-108`).
3. **What a channel pause does to the owner's own taps.** Proposed: the machine stops, the owner's explicit
   actions still work. The stricter alternative is to refuse them too.
4. **Global stop and running jobs.** Is "finish the job in hand, start nothing new" enough for version 1, or
   must a stop also interrupt a running render?
5. **Runtime escalations (E5).** The design says "escalate with the numbers" but not which choices the owner
   gets. Proposed: accept the runtime, tighten the longest story, or cancel.
6. **Gate 2 default privacy.** Keep public as the channel default with a confirm, or default every new channel
   to private until its first few videos are out?
7. **How the owner wants to be told.** In-app only, push to the phone, or a message to a destination they
   choose. The last two need a credential in deployment configuration.
8. **Folding the old channel.** Its five ideas and its test film are still in the inbox. After the fold they
   should not look like decisions waiting; whether to archive, move or hide them belongs to the fold work, but
   the attention queue must not count them twice.

---

## 7. Not verified

- Nothing was run: no tests, typecheck, build or server. Findings come from reading code and from GET requests.
- Deployment variables were not read. Production values of the scheduler settings and of every ceiling except
  the per-video one (seen as $15 through the API) are unknown.
- The double-publication race (section 2, item 4) and any cross-site request risk under Basic auth are from
  reading only.
- What one ideas batch or one episode pitch costs in practice was not measured here; the figures quoted are the
  code's estimates and the design's.
- Phone push depends on the owner's phone and browser, and on installing the dashboard to the home screen. It
  was not tested, and it is likely to need the session login of OC-10 rather than Basic auth.
- A5b, A6 and A7 are not merged. Section 1.3 describes episode decisions as designed and as the merged
  contracts and the A4, A5a and B6 branches have them; details can still change.
