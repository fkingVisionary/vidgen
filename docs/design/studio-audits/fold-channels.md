# Fold the old channel into Say What?: audit and plan

Date: 2026-12-04. Read-only audit. Code read at `/home/user/vidgen` (branch `ccr-d2d27e6c-lnf0fe`, head `fbffada`), plus the unmerged worktrees `vidgen-a4` (`saywhat/4-a4-pitch`, head `a5ccf8a`) and `vidgen-lb` (`saywhat/look-bench`, head `ef07cff`). Production read with GET only (deployed commit `e30539f`, from `/api/health`). The raw GET responses were kept in the audit session only. No test, typecheck or build was run.

## 0. The short version

- **Archive the old channel in place. Do not delete it, rename its slug, or move anything by editing rows.** Deleting is blocked by the database and undone by the seed; renaming the slug makes the seed create a second "History & Economics" on the next deploy; the film cannot move and must not.
- **Three things are archived or moved, each with its own undo:** the channel row (`status = ARCHIVED`), the test film (`projects.archived_at`), and the five ideas (copied into a new Say What? **story bank**, the originals marked as moved).
- **None of this can be done today.** There is no API that sets a channel's status, none that archives a film, and no story bank. The fold is therefore four small packages of code first, then one owner-approved action on production.
- **One real risk exists right now:** the Inbox shows five "Approve and start" buttons for the old channel's ideas. One tap starts paid research on a single film in the old channel (the AI and research providers are real in production). The first package removes that.
- Two facts in the brief are slightly off, and they matter: production says the old channel's **status is `ACTIVE`** (it is "paused" only in the sense that its autonomy level is L0), and Tulip Mania is **not pinned** to a guide version (it reads the channel's newest, v4).

## 1. What exists

### 1.1 Production today (GET, 2026-12-04)

| Fact | Value | Source |
|---|---|---|
| Channels | Two: `history-economics` "History & Economics" (`ACTIVE`, L0, guide v4, 1 project, 17 characters) and `say-what` "Say What?" (`ACTIVE`, L0, guide v1, 0 projects, 1 character). No bench channel yet. | `GET /api/channels` |
| Old channel's guide | v4, `scriptStyle: ANIMATED_EXPLAINER`, `defaultFormat: SINGLE_FILM`, 6 seed rules, both style anchors set, `publishing.defaultPrivacy: "public"`, no brand colours, fonts or assets, no caps. | `GET /api/channels/history-economics/guide` |
| Say What?'s guide | v1, `CURIOSITY_DOCUMENTARY`, `defaultFormat: ANTHOLOGY` (5 to 6 stories of 4 to 7 minutes), `videoCapUsd 16`, `episodeCapUsd 110`, `defaultPrivacy: "private"`, `honestTitles: true`, brand palette, fonts and registered assets present, style anchors both null. | `GET /api/channels/say-what/guide` |
| Old channel's cast | 17 characters (6 approved, 11 retired, 75 poses), 19 props (7 approved), 28 sets (4 approved, 20 retired, 4 rejected). | `GET /api/channels/history-economics/cast` |
| Say What?'s cast | One item: the presenter, imported from the vector master, approved. | `GET /api/channels/say-what/cast` |
| Projects | One: `tulip-mania`, `VOICE_REVIEW`, 42%, 27 jobs (8 finished animation renders), spent $47.22 against a $15 platform cap, autopilot `OFF` at L0. | `GET /api/projects`, `GET /api/projects/tulip-mania` |
| Tulip's guide pin | `pinned: null`, `effective: v4`, `latest: v4`, `adoptable: true`. It is in the old channel but **not pinned**. | `GET /api/projects/tulip-mania/channel-guide` |
| Ideas | Five, all `PITCHED`, all in the old channel, one batch of 2026-12-01, `guideVersion: null`, `band: null`. Ids: Hanoi rats `01a22f1a-58d8-…afcd` (8.2), Diocletian `01a22f1a-58cd-…6860` (8.1), Kipper und Wipper `01a22f1a-58d2-…f93f` (7.8), Hunt silver `01a22f1a-58da-…f334` (8.1), Poyais `01a22f1a-58d5-…df12` (7.9). Say What? has none. | `GET /api/ideas`, `GET /api/ideas?channel=say-what` |
| Inbox | 5 idea cards (old channel) and 1 video card: Tulip Mania's newest render, Judge verdict `SEND_BACK` ("11 scene(s) under the look bar"), a package attached, `defaultPrivacy: "public"`. | `GET /api/inbox` |
| YouTube | Neither channel is connected, and the sign-in is not configured (`connected: false`, `configured: false`). No publication exists. | `GET /api/channels/*/connection`, `GET /api/publications` |
| Voice | Old channel is bound to the library default family; Say What? has its own family. | `GET /api/channels`, `GET /api/voice/profiles` |
| Providers | AI, research, voice, image and storage are real; music, video, render and publishing are mock. | `GET /api/health` |

### 1.2 The channel row and its status

- `ChannelStatus` is `ACTIVE | PAUSED | ARCHIVED` (`packages/database/prisma/schema.prisma:546-550`); `Channel.status` defaults to `ACTIVE` (`:2557`). There is no "internal" or "kind" column and no archive metadata (`:2552-2584`).
- **Nothing in the integration branch ever writes `status`.** No route sets it: the channel routes are list, create, guide, rules, script style, profile, review notes and cast (`apps/api/src/routes/animation.ts:222-320`), length and connection (`apps/api/src/routes/studio.ts:79-131`) and autonomy (`apps/api/src/routes/judge.ts:87-101`). There is no `GET /api/channels/:ref` either (production returns 404 for it).
- **Readers of `status` (all of them):**
  - the ideas scheduler takes `status: 'ACTIVE'` channels above L0 (`modules/judge/src/scheduler.ts:50`);
  - the inbox's "Ideas agent rests" list does the same (`modules/judge/src/ideas.ts:523`);
  - the Channels page prints the status after the autonomy level when it is not `ACTIVE` (`apps/web/src/pages/ChannelsPage.tsx:30`);
  - unmerged, A4: `EpisodeService` refuses to pitch for an `ARCHIVED` channel (`vidgen-a4/modules/judge/src/episodes/service.ts:167`);
  - unmerged, look bench: sets its own channels to `PAUSED` at L0 on every run (`vidgen-lb/modules/animation/src/bench/look.ts:533`).
- **What does not read `status`:**
  - `GET /api/channels` lists every row (`animation.ts:222-225`);
  - `IdeasService.generate` and `decide` look the channel up and go ahead (`ideas.ts:352-364`, `:477-516`); an approval creates the project and enqueues `RESEARCH` at once (`:509`);
  - the inbox lists every `PITCHED` idea of every channel (`ideas.ts:521`) and every project's newest finished render (`:526-532`);
  - the Autopilot takes its level from `channel.autonomyLevel` only (`modules/judge/src/autopilot.ts:248-251`);
  - the autonomy route raises any channel to L1 and nudges the Autopilot on all its unpublished projects (`judge.ts:87-101`);
  - `setProjectChannel` puts a project in any channel (`modules/animation/src/channel/service.ts:156-179`);
  - the publisher's connect and approve (`studio.ts:82-90`, `modules/judge/src/publisher.ts:159-194`).
- So "paused" today means only "L0": the scheduler starts nothing, but every button still works.

### 1.3 The seed (runs on every deploy)

- `seedDemoProject` finds the project by the slug `tulip-mania` and leaves it alone when it exists; when it does not, it creates it again (`apps/api/src/demo.ts:36-42`).
- `seedAnimationLibrary` finds the channel by the slug `history-economics` only; when absent it creates the channel with a fresh guide (`modules/animation/src/channel/seed.ts:44-56`). With durable storage it then ensures the quality rules and the anchors, each a new guide version only when something is missing (`:57-65`). It never reads or writes `status`.
- The seed then puts Tulip Mania back into the old channel whenever its `channelId` is null (`apps/api/src/seed.ts:48-52`).
- The Say What? seed finds its channel by slug, or by the brand files it holds if a person changed the slug; it never touches status, autonomy or the guide of an existing channel (`modules/animation/src/channel/say-what-seed.ts:50-65`, `:309-327`).

What that means for each way of "retiring" the old channel:

| Action | What the next deploy does |
|---|---|
| Set `status = ARCHIVED` | Nothing. The row is found by slug and left; the status survives. (It would still add a guide version if the code's quality rules ever changed: `seed.ts:58`.) |
| Rename the **name** | Nothing; survives. |
| Rename the **slug** | The seed finds no `history-economics`, **creates a second channel** (ACTIVE, L0, guide v1, anchors re-imported). Tulip stays where it is. |
| Delete the row | Blocked by the database: `media_assets.channel_id` is `onDelete: Restrict` (`schema.prisma:1060`) and the channel holds cast and anchor assets. If forced, ideas, guides, cast and the connection cascade away (`:2616`, `:2695`, `:2988`, `:3084`), Tulip's `channelId` becomes null (`:796`), and the seed then recreates the channel and puts Tulip back in it. |
| Take Tulip out of the channel | Refused: a started project cannot leave or change its channel (`service.ts:165-169`). If forced in the database, the seed puts it back (`seed.ts:48`). |
| Delete Tulip | The seed recreates an empty "Tulip Mania" (`demo.ts:37-41`). |

### 1.4 The film and `projects.archived_at`

- `Project.archivedAt` exists: "Set when the project will never move again … Kept, never deleted" (`schema.prisma:788-789`, index `:842`).
- Its only reader on the integration branch is `lockToChange`, and only for `EPISODE_FRAME` projects (`packages/pipeline/src/project-service.ts:1289-1295`). An archived `FILM` is not held by anything yet.
- Planned, not built: A6 makes the Autopilot skip any archived project (`docs/design/ANTHOLOGY_EPISODES.md:1265`), and A7 makes the inbox leave out archived projects (`:1924`).
- No route sets `archivedAt` on a film. `GET /api/projects` returns every project, with no channel and no archive field in the summary (`apps/api/src/views.ts:69-87`, `:101-105`).
- With episodes on, A4 refuses to pin a `FILM` to a guide whose format is `ANTHOLOGY` (`vidgen-a4/modules/channel/src/resolve.ts`, `PinOptions.refuseAnthologyFilm`), and refuses to approve an idea or start an ideas batch on an anthology channel (`vidgen-a4/modules/judge/src/ideas.ts`, `ANTHOLOGY_IDEA_REFUSAL`; design `:827-833`).

### 1.5 The ideas and the pitch

- A `ChannelIdea` belongs to one channel (`schema.prisma:2949-2994`). Its scores are the single-film criteria of the channel that pitched it. `IdeaStatus` has `EXPIRED`, which nothing writes (`:2937-2945`; the only other mention is a colour in `apps/web/src/components/ideas.tsx:21`).
- A4's pitch request carries only a story count and a cap: `EpisodePitchInput = { stories?, capUsd? }` (`vidgen-a4/packages/core/src/contracts/episode.ts:148-151`). DECISIONS SW-017 says so too: "Until then the pitch has no way to name stories" (`docs/DECISIONS.md:447-450`).
- The pitch writer is shown the channel's themes, its never-pitch list, its needs-new-evidence list, its made stories and its other open episodes (`vidgen-a4/modules/judge/src/episodes/pitch.ts:226-250`, `:277-296`). All of it comes from one snapshot **of that channel only**: its ledger, its candidates, its catalogue, its episodes (`vidgen-a4/modules/judge/src/episodes/guard.ts:128-150`). Nothing in the old channel, ideas or film, is visible to a Say What? pitch.
- `EpisodeSettings` is a loose object stored in `episodes.settings` (`packages/core/src/contracts/episode.ts:420-431`, `schema.prisma:3153-3155`), so a brief can be stored there without a migration.
- No story bank, wish list or backlog exists anywhere (no table, no route, no mention in the design).

### 1.6 What in code depends on "history-economics"

- 66 source files mention it. Every production use is of the **constants**, never of the production row: `HISTORY_ECONOMICS_PROFILE` is the default profile (`packages/core/src/contracts/channel-profile.ts:545`), read as the fallback for a guide-less project (`modules/channel/src/resolve.ts:86`) and for default prompts and policies (`modules/animation/src/visual-policy.ts:87`, `modules/judge/src/rubrics.ts:107`, `modules/research/src/prompts.ts:18`, `modules/story/src/prompts.ts:12`, and others). `HISTORY_ECONOMICS_CHANNEL` (`packages/core/src/contracts/channel.ts:149-153`) is used only by the seed.
- Tests and golden files build their own channels in their own databases from those constants.
- The look bench uses the code's guide and the anchor **files** in the repository (`modules/animation/assets/history-economics`, copied into the image at `Dockerfile:78`), in its own channel `look-bench` (`modules/animation/src/bench/look.ts:236-247`; unmerged: `vidgen-lb/modules/animation/src/bench/look.ts:59-93`). It creates no project and no render, only a channel, cast and anchors.
- **Conclusion:** archiving the production row changes nothing for tests, goldens or the bench. DECISIONS SW-015 already says the code keeps the profile, guide and anchors (`docs/DECISIONS.md:425-429`).

### 1.7 What the owner's pages do with all this

- Channels page: one card per row of `GET /api/channels`, nothing hidden (`ChannelsPage.tsx:23-34`).
- Channel page: finds its channel in that same list (`apps/web/src/pages/ChannelPage.tsx:40-43`), and shows autonomy, connection, "ask for ideas", script style, guide, rules, notes, cast and music for any channel (`:58-66`).
- New project form and the project's "choose a channel" line offer every channel (`apps/web/src/pages/ProjectsPage.tsx:86`, `apps/web/src/components/animation.tsx:52`).
- Inbox: an idea card's primary button is "Approve and start" (`apps/web/src/components/ideas.tsx:123-124`); a video card ends in "Approve and publish" with the channel's default privacy preselected (`apps/web/src/components/publish.tsx:9-33`). The header badge counts every waiting idea (`apps/web/src/components/Layout.tsx:20`).

## 2. What is missing or wrong, ranked by how much it hurts the owner

1. **A mis-tap spends money on the wrong channel.** The Inbox shows five "Approve and start" cards under "History & Economics". An approval makes a single-film project in the old channel and starts real research at once, whatever the channel's status or level (`ideas.ts:477-516`). The badge reads 5 for work that will never be approved this way.
2. **The fold cannot be done.** No route sets a channel's status, archives a film, or holds a story for a later pitch. Until code ships, the only tools are deny (which loses the stories and records a false "lesson") or doing nothing.
3. **The pilot's stories have no way into the pilot.** The three stories of SW-017 exist only as ideas of the old channel. The pitch cannot be told a theme or a story (`contracts/episode.ts:148-151`), and the pitch writer cannot see the old channel (`guard.ts:128-150`). The two later candidates would simply be forgotten.
4. **`ARCHIVED` means nothing yet.** Even with the status set by hand, the channel would still appear in the list, its ideas and its film would still be in the Inbox, and "ask for ideas", "approve", "raise autonomy", "connect YouTube" and "put a project here" would all still work (§1.2).
5. **A confusing Gate 2 card.** Tulip Mania sits in "Videos to watch" with "Approve and publish" and privacy preselected to **Public** (the old guide's default). It cannot actually publish (no connection: `publisher.ts:179-180`), but the card invites it, and the Judge already said the render is not ready.
6. **Bench channels will land in the owner's channel list.** When the look bench merges and runs, "Look benchmark" and "Look benchmark (Say What?)" appear as two more channel cards (marked "· paused"), and are offered in every channel picker (§1.7). Nothing marks a channel as internal.
7. **The seed fights three of the obvious ways to retire a channel** (slug rename, delete, moving the film out: §1.3). Whoever tries one by hand gets a duplicate or a silent revert on the next deploy.
8. **The record and the status disagree.** STATUS says the old channel "is paused at L0" (`docs/STATUS.md:133-134`); the row says `ACTIVE`. An owner or engineer who trusts the word "paused" will expect protections that are not there.
9. **Tulip Mania is not pinned.** It reads whatever the old channel's newest guide is. Any new guide version on the old channel (a person's rule, or the seed if the code's rules change) silently changes what the kept film "was made with".
10. **Raising the old channel's autonomy wakes the film.** `PUT /api/channels/:ref/autonomy` to L1 nudges the Autopilot on Tulip Mania (`judge.ts:99`). Its budget stop would hold it ($47.22 spent, cap $15), but nothing says "this channel is retired".

## 3. Decisions: what happens to each thing

| Thing | Decision | Why |
|---|---|---|
| The old channel row | **Archive in place**: `status = ARCHIVED`, slug and name unchanged, autonomy kept at L0, with who, when, why and "folded into Say What?" recorded on the row. Hidden from the owner's default lists; reachable under "Show archived"; one tap to bring back. | Reversible, survives the seed, loses nothing, and the owner said "for now". Deleting and slug-renaming both fail (§1.3). |
| Tulip Mania | **Archive where it is**: `projects.archived_at` set, still a `FILM` of the old channel, every artefact, render and cost kept. Hidden from Projects and the Inbox by default. **Not moved.** | It cannot move once started (`service.ts:165`); Say What? makes anthologies only and A4 refuses a single film there; it is the only real record of the October live runs. |
| Tulip Mania's story | **Owner's choice** (open question): offer "Tulip Mania, 1637" as a sixth entry in Say What?'s story bank, as a subject only. Its dossier and script are not reused (they were made at 10 to 15 minutes under another guide). | "Move anything worth keeping" (SW-015). Costs nothing to list; the owner may not want it. |
| The three pilot stories (Hanoi rats, Diocletian's edict, Kipper und Wipper) | **Copied into Say What?'s story bank**, then named in the pilot's pitch brief with the theme "fixes that backfired". The original ideas are marked as moved (not denied, not approved). | SW-017. The stories still pass the resurfacing guard, the discovery probe, Gate 1, research and the COMMISSION judge, as the decision requires. |
| The two later candidates (Hunt silver, Poyais) | **Copied into the story bank**, available. Every later pitch is shown them as stories the owner wants when a theme fits. | SW-017: "stay candidates for later episodes". Without a bank they are invisible to Say What? and forgotten. |
| The old channel's cast, props, sets and anchors | **Stay in the archived channel's library, untouched and viewable.** Not copied to Say What?. | They are another look (cut-out cartoon); Say What? is illustrated, with its own presenter and anchors still to be chosen (SW-016). The rule against copying another channel's artwork applies. The bench and tests use the repository's files, not these rows. |
| The old channel's guide (v4) and rules | **Kept and frozen**: an archived channel takes no new guide version (from a person or from the seed). | Keeps Tulip Mania an honest record without having to pin it. |
| The old channel's voice | **Nothing to do.** It is the library default family, not a channel-owned one; Say What? has its own. | §1.1. |
| YouTube | **Nothing to disconnect** (none exists). An archived channel refuses a new connection, so the real account can only be connected to Say What?. | Avoids a published video ever landing under the old guide's "public" default. |
| The code's `history-economics` profile, guide, anchors, tests, goldens | **Unchanged.** | SW-015; they are the single-film pipeline's reference configuration. |
| A fresh database (development, tests, a new deployment) | **Still seeds History & Economics and Tulip Mania, active.** | They are the single-film fixture. Only production's row is archived, by the owner's action, and the seed respects it. |
| Bench channels | **Marked internal** (a new boolean on the row). Never in the owner's lists or pickers; shown only on the look-bench tool's own page. | A slug prefix is a convention a person can break; `PAUSED` is a state a real channel may be in. |

### The story bank, in one paragraph

A per-channel list of stories the owner wants considered. An entry is a subject (the event, as a reference work names it, with its year), a title, a sentence or two, and optional notes on evidence and risk. The owner adds one from the phone, or one is imported from an idea. The bank is a **wish list, not a decision**: an entry's state is read from the facts the guard already uses (in an open episode, made, rejected for good, needs new evidence, available), so there is one source of truth and nothing to keep in sync. The pitch writer is shown the available entries on every pitch; an owner's brief can name a theme and say "these entries must be candidates". The resurfacing guard, the probe, Gate 1 and the COMMISSION judge run on bank stories exactly as on any other. Nothing in the bank spends money by itself.

## 4. Proposals

Sizes use the design's scale: **S** up to 2 days, **M** 3 to 5, **L** 6 to 10. Migration folders must be named after the newest one, `20261212100000_anthology_episodes` (KNOWN_ISSUES KI-91). All migrations below are additive.

### F1. Channel lifecycle: archive that means something (M) — do first

What it does:
- `PUT /api/channels/:ref/status { status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED', reason?, foldedInto?: ref }`, logged with the actor. `GET /api/channels/:ref` (one channel, any status).
- Archiving is refused (409, with why) while the channel has a running ideas batch, a queued or running job on any of its projects, an open publication, an episode that is not closed, or a connected publishing account. It sets the level to L0 in the same transaction. Un-archiving returns it `ACTIVE` at L0; the owner raises the level on purpose.
- An archived channel refuses, with one sentence ("History & Economics is archived: bring it back first"): an ideas batch; approving an idea (denying stays allowed); a project being put in it; a level above L0; a publishing sign-in; a new guide version (rule, script style, profile); cast generation; publishing one of its videos.
- `GET /api/channels` returns the owner's channels by default (not archived, not internal) and a count of what it left out; `?include=archived,internal` returns the rest.
- The inbox lists the ideas, batches, resting notices and finished videos of open channels only (so archiving a channel alone clears its cards); the scheduler is unchanged (it already takes `ACTIVE` only).
- The Autopilot treats a channel that is not `ACTIVE` as L0.
- The seed leaves an archived channel completely alone (no rules, no anchors, no new version) and says so in its log.

Files:
- `packages/database/prisma/schema.prisma` and a new migration `20261213090000_channel_lifecycle`: `channels.archived_at`, `archived_by`, `archive_reason`, `folded_into_id` (nullable; FK to `channels`, set null) and `channels.internal boolean not null default false` (used by F2).
- `packages/core/src/contracts/channel.ts` (the status input and the list item's new fields).
- `modules/animation/src/channel/service.ts` (`setChannelStatus`, `assertChannelOpen`, the refusal in `setProjectChannel`, `addGuideRule`, `setScriptStyle`, `setChannelProfile`), `modules/animation/src/channel/seed.ts`.
- `apps/api/src/routes/animation.ts` (the two routes, the list filter), `apps/api/src/routes/judge.ts` (autonomy refusal), `apps/api/src/seed.ts` (log line).
- `modules/judge/src/ideas.ts` (`generate`, `decide`, `inbox`), `modules/judge/src/publisher.ts` (`connectUrl`, `approve`), `modules/judge/src/autopilot.ts` (`context`).
- `apps/web/src/api.ts`, `apps/web/src/pages/ChannelsPage.tsx` ("Show archived (n)"), `apps/web/src/pages/ChannelPage.tsx` (reads the one-channel route; an "Archived" banner with "Bring back"; action sections hidden), `apps/web/src/pages/ProjectsPage.tsx` and `apps/web/src/components/animation.tsx` (pickers use the default list).

Tests: a new `channel-lifecycle.int.test.ts` (each refusal; archive then un-archive leaves every row as it was; the list filter; the inbox filter for ideas and for videos); `seed` run against an archived channel adds no guide version; the existing studio, autopilot and animation route tests unchanged (their channels are `ACTIVE`).

Depends on: nothing. Touches `ideas.ts` `inbox()` (A7 plans to edit it) and `autopilot.ts` `context()` (A6 plans to edit it): land F1 first or hand these two hunks to A6 and A7.

### F2. Internal channels stay out of the owner's lists (S)

What it does:
- `createChannel` accepts `internal` from code only; the HTTP create route never sets it.
- The look bench creates its channels with `internal: true` and, on each run, marks an existing bench channel internal if it is not.
- The F1 migration backfills `internal = true` for the slugs `look-bench` and `look-bench-say-what` (a no-op where they do not exist).
- Internal channels are left out of `GET /api/channels` by default (F1), out of every picker, and out of the inbox.

Files: `modules/animation/src/channel/service.ts` (`createChannel`), `modules/animation/src/bench/look.ts` (the `benchChannel` function: `vidgen-lb` `:528-533` once merged), the F1 migration, `apps/api/src/routes/animation.ts`.

Tests: the bench's integration tests assert the channel is internal and absent from the default list; a person cannot create or flip an internal channel through the API.

Depends on: F1's migration; the look-bench branch merged (one call site). If the bench merges first, the backfill and the per-run fix cover channels it already made.

### F3. Archive a film (S to M)

What it does:
- `POST /api/projects/:id/archive { reason }` and `POST /api/projects/:id/unarchive`, for `FILM` projects, each writing a project event (who, why). Archiving is refused while the project has a queued or running job or an open publication.
- An archived film starts nothing: `lockToChange` refuses it ("archived: bring it back first"), and so do the three paid paths that do not pass that lock (packaging, an advisory Judge call, approve for publishing).
- `GET /api/projects` leaves archived projects out by default (`?include=archived` returns them) and the summary gains `channel`, `kind` and `archivedAt`.
- The inbox leaves out archived projects' renders.

Files: `packages/pipeline/src/project-service.ts` (`archiveProject`, `unarchiveProject`, the `lockToChange` branch), `packages/core/src/contracts/api.ts` (summary fields), `apps/api/src/routes/projects.ts`, `apps/api/src/views.ts` (`listProjects`, `toSummary`), `modules/judge/src/ideas.ts` (`inbox()` render filter), `modules/judge/src/packaging.ts`, `modules/judge/src/publisher.ts`, `apps/api/src/routes/judge.ts`, `apps/web/src/pages/ProjectsPage.tsx` (channel column, "Show archived"), `apps/web/src/pages/ProjectPage.tsx` (banner, "Bring back").

Tests: `project-service.int.test.ts` (an archived film refuses enqueue, retry, rewind; un-archived, it behaves as before; a film that was never archived is byte-for-byte unchanged in its transitions); `projects.int.test.ts` (routes, list filter); `studio.int.test.ts` (inbox).

Depends on: nothing. Overlaps A6 (the Autopilot's archived skip, design `:1265`) and A7 (the inbox filter, `:1924`): whoever lands second drops the duplicate hunk.

### F4. The story bank (M)

What it does:
- A new table `channel_story_leads`: `channel_id`, `story_key` (the guard's `storyKeyOf(subjectKey)`), `subject_key`, `title`, `hook`, `premise`, `angle`, `evidence_notes`, `risks`, `note` (the owner's words), `origin` (`OWNER`, `IDEA`), `source_idea_id` (FK, set null), `dismissed_at`, `added_by`, timestamps; unique on `(channel_id, story_key)`.
- A new idea status `BANKED` (an additive enum value, as `20261212090000_anthology_enum_values` did): "moved to a channel's story bank". (`EXPIRED` exists and is unused, and would avoid the migration, but "expired" would be a false label.)
- Routes:
  - `GET /api/channels/:ref/story-bank`: each entry with its state read from the guard's snapshot: `AVAILABLE`, `IN_EPISODE` (which one), `MADE`, `REJECTED_FOR_GOOD` (the ledger's reason), `NEEDS_NEW_EVIDENCE`, `DISMISSED`.
  - `POST /api/channels/:ref/story-bank` (add one; the response says at once if the guard would drop it, and why).
  - `POST /api/channels/:ref/story-bank/import { ideaIds }`: copies each idea's title, hook, premise, angle, evidence notes and risks into an entry and marks the idea `BANKED` with the reason "moved to <channel>'s story bank", in one transaction. Works from an archived source channel. An idea of the same story already in the bank is skipped and reported.
  - `POST /api/story-leads/:id/dismiss`, `POST /api/story-leads/:id/restore`.
  - `POST /api/story-leads/:id/return`: for an imported entry that is not in an episode, removes the entry and sets the idea back to `PITCHED`.
- Channel page: a "Story bank" section, phone-first: the entries with their state, an add form (subject, title, a sentence), dismiss, and (with F5) "Pitch an episode from these".

Files: `packages/database/prisma/schema.prisma`, migrations `20261213100000_story_bank_enum_value` and `20261213110000_story_bank`; `packages/core/src/enums.ts`, `packages/core/src/contracts/studio.ts` (`IDEA_STATUSES`), a new `packages/core/src/contracts/story-bank.ts`; a new `modules/judge/src/episodes/story-bank.ts` (service, import, state from `loadGuardSnapshot`), `modules/judge/src/index.ts`; `apps/api/src/container.ts`, a new `apps/api/src/routes/story-bank.ts`, `apps/api/src/app.ts`; `apps/web/src/api.ts`, `apps/web/src/pages/ChannelPage.tsx`, `apps/web/src/components/ideas.tsx` (the `BANKED` label).

Tests: `enum-parity.test.ts`; a new migration test (rows unchanged, no drift); `story-bank.int.test.ts` (import is atomic and idempotent; return restores the idea exactly; state follows the ledger, candidates and catalogue; two channels' banks never mix).

Depends on: A4 merged (`storyKeyOf`, `loadGuardSnapshot`, `repeats()` matching in `modules/judge/src/episodes/guard.ts`). Independent of F1 to F3.

### F5. The owner's brief, and the bank in the pitch (M) — the "small package after A4" of SW-017

What it does:
- `EpisodePitchInput` gains `brief?: { theme?, note?, leads?: id[] }`. `EpisodeService.pitch` stores it in the episode's settings with each named entry's text snapshotted, so a later edit of the bank never changes a running pitch.
- The pitch prompt gains two blocks: **the owner's brief** (binding: this theme; these stories are candidates, under these subject keys) and **the owner's story bank** (the channel's available entries: prefer a theme that takes two or more; pitch each under its given subject key).
- **Code, not the model, keeps the promise.** After the call, every named entry must be among the candidates (matched by story key or by the guard's own title match). A missing one is asked for by name in the pitch's single allowed top-up call; still missing, the pitch is held with a sentence naming it.
- Named entries rank first, in the owner's order, so with `stories: 3` the owner's three are the three researched first. The writer still adds candidates on the theme, which become the reserves SW-017 expects.
- The guard runs unchanged on every candidate. If it drops a named entry, the Gate 1 card says which and why (the ledger's reason); nothing is silently lost and nothing is silently forced through.
- The owner's theme passes the theme guard too. With a brief that names stories, a variety shortfall is a note on the pitch, not a "weak pitch" hold: the owner chose them.
- The scheduler's own pitches carry no brief; they still see the bank.

Files (all owned by A after A4 merges): `packages/core/src/contracts/episode.ts` (`EpisodePitchInput`, `EpisodeSettings.brief`), `modules/judge/src/episodes/service.ts` (`pitch`), `modules/judge/src/episodes/pitch.ts` (`PitchPromptInput`, `pitchPrompt`, the named-entry check, ranking, the hold text; bump `EPISODE_PITCH_PROMPT_VERSION`), `modules/judge/src/episodes/story-bank.ts` (read for the prompt); `docs/design/ANTHOLOGY_EPISODES.md` §3.1 (the brief and the bank), §12.1 (the package).

Tests: `pitch.test.ts` (the prompt blocks; a pitch with no brief and an empty bank produces the prompt it produces today, as a snapshot; named entries rank first; a missing named entry triggers the one top-up, then the hold); `pitch.int.test.ts` (a named entry the guard drops is reported and the pitch is held; a brief survives a job retry from its checkpoint); `service.int.test.ts` (the brief is snapshotted).

Depends on: A4 merged; F4. The HTTP route that carries the brief (`POST /api/channels/:ref/episodes/pitch`) is A7's; if A7 is later than the pilot, F5 ships that one route in `apps/api/src/routes/episodes.ts` and A7 extends the file.

### F6. One tap: "Fold into…" with a preview and an undo (S to M)

What it does:
- `POST /api/channels/:ref/fold { into, dryRun? }`. With `dryRun`, it returns the plan in plain words and changes nothing: "5 ideas go to Say What?'s story bank; 1 project (Tulip Mania) is archived; the channel is archived; its 6 approved characters, 7 props and 4 sets stay in its library; nothing is deleted; no money is spent."
- Without `dryRun`, it does F4's import, F3's archive of every unfinished film of the channel and F1's channel archive, in one transaction, refusing with the reason if any precondition fails.
- `POST /api/channels/:ref/unfold` reverses exactly what the fold recorded (un-archives the channel and the projects it archived; returns the entries that are still unused to ideas; leaves any entry already in an episode where it is and says so).
- The old channel's page gets one card: "Fold this channel into…" → the preview → "Fold". The archived page shows "Folded into Say What? on 4 Dec by <who>" and "Undo".

Files: `modules/judge/src/episodes/story-bank.ts` or a new `modules/judge/src/fold.ts` (orchestration only, over F1, F3, F4), `apps/api/src/routes/animation.ts`, `apps/web/src/pages/ChannelPage.tsx`, `apps/web/src/api.ts`.

Tests: `fold.int.test.ts` (dry run changes nothing; fold then unfold returns every row to its earlier state; a running job refuses the fold; unfold after one entry is in an episode keeps that entry).

Depends on: F1, F3, F4.

### F7. Run the fold on production, and write it down (S)

The runbook is §5. Then: DECISIONS **SW-018** (the fold as executed: what "archived" means for a channel and a film, the story bank, internal channels); STATUS (the old channel is archived, not "paused"); ARCHITECTURE (channel lifecycle, the bank, the brief); KNOWN_ISSUES (close the items this fixes; add what remains, for example that a fresh database still seeds the old channel active).

Depends on: F1, F3, F4 (and F6 if the one-tap route is wanted) deployed; the owner's go-ahead for the production write.

### Order

`F1 (+F2's column)` → `F3` → deploy (the Inbox risk is gone as soon as the channel is archived, even before the bank exists: see the note under the table in §5) → `A4 merges` → `F4` → `F5` → `F6` → the pilot pitch. F2's bench call site lands whenever the look bench merges.

## 5. The exact steps, and how each is undone

No step spends money, publishes, or touches an external system. Every step is a database write behind the API, made by the owner (a tap) or by an operator with the owner's go-ahead. Steps 1 to 3 need F1, F3 and F4 deployed; step 5 needs F5.

| # | Step | API | Undo | Guard rails |
|---|---|---|---|---|
| 0 | Look first: the preview. | `POST /api/channels/history-economics/fold { "into": "say-what", "dryRun": true }` (F6), or read `GET /api/channels`, `/api/ideas`, `/api/projects` | Nothing to undo. | Changes nothing. |
| 1 | Move the five ideas into Say What?'s story bank. | `POST /api/channels/say-what/story-bank/import { "ideaIds": [the five ids of §1.1] }` | `POST /api/story-leads/:id/return` for each (the idea is `PITCHED` again, the entry is gone). | One transaction; repeats are skipped; an entry already in an episode cannot be returned. |
| 2 | Archive Tulip Mania. | `POST /api/projects/tulip-mania/archive { "reason": "Test film of the placeholder channel (SW-015)" }` | `POST /api/projects/tulip-mania/unarchive` | Refused while a job is queued or running. Nothing is deleted. |
| 3 | Archive the old channel. | `PUT /api/channels/history-economics/status { "status": "ARCHIVED", "reason": "Folded into Say What? (SW-015)", "foldedInto": "say-what" }` | `PUT /api/channels/history-economics/status { "status": "ACTIVE" }` (it returns at L0) | Refused while a batch, job, publication or episode is open, or an account is connected. |
| 4 | Check. | `GET /api/channels` (one channel), `GET /api/channels?include=archived` (two), `GET /api/inbox` (no ideas, no video), `GET /api/channels/say-what/story-bank` (five, all available), `GET /api/projects` (none), `GET /api/projects?include=archived` (Tulip Mania) | — | Read only. |
| 5 | Pitch the pilot (after A4 and F5; needs the episode flag on and the QA model set, which are deployment settings). | `POST /api/channels/say-what/episodes/pitch { "stories": 3, "brief": { "theme": "Fixes that backfired", "leads": [Hanoi, Diocletian, Kipper und Wipper] } }` | Deny the theme at Gate 1 (the frame is archived, the three entries read as available again). | This is the first step that spends (one pitch call and the probe's searches), inside the episode cap; the owner starts it. |

If only F1 is deployed and the owner wants the Inbox risk gone today: do step 3 alone. The ideas and the film stay exactly as they are, hidden with their channel, and steps 1 and 2 follow when F3 and F4 land. (Step 3 before step 1 is safe: the import works from an archived channel.)

Steps 1 to 3 as one tap: `POST /api/channels/history-economics/fold { "into": "say-what" }`, undone by `POST /api/channels/history-economics/unfold` (F6).

What must **not** be done by hand in the database: renaming the slug, deleting the channel or the project, nulling Tulip's channel, or re-pointing the ideas' `channel_id` at Say What? (§1.3; re-pointed ideas would show "Approve and start" under Say What? and, with episodes off, start a single film on an anthology guide).

## 6. What the owner sees

| Page | Before (today) | After the fold |
|---|---|---|
| Header | "Inbox 5". | "Inbox" with no badge, until the pilot's pitch arrives as one card. |
| Inbox, ideas | Five cards headed "History & Economics", each with "Approve and start". | "No ideas waiting." After step 5: one card, "Episode pitch: Fixes that backfired", with its candidates (the owner's three first) and approve or deny. |
| Inbox, videos | One card: Tulip Mania, "Judge: not ready", with "Approve and publish" and privacy set to Public. | "No finished video is waiting." |
| Channels | Two cards: "History & Economics … 1 project · 17 characters · autonomy L0" and "Say What? … 0 projects · 1 character · autonomy L0". After the look bench runs, without F2: two more, "Look benchmark" and "Look benchmark (Say What?)". | One card: "Say What?". Under it, a quiet "Show archived (1)". Bench channels never appear. |
| Old channel's page | Full controls: autonomy, connect YouTube, ask for ideas, rules, cast. | A banner: "Archived: folded into Say What? on 4 Dec. Bring back." Its guide, rules, cast and five ideas are readable ("moved to Say What?'s story bank"); no action buttons. |
| Say What?'s page | No ideas, no stories, no way to name one. | A "Story bank (5)" section: Hanoi rats, Diocletian's edict and Kipper und Wipper ("in the pilot's pitch" after step 5), Hunt silver and Poyais ("available"); "Add a story"; "Pitch an episode from these". |
| Projects | One row: Tulip Mania, Voice review, 42%. | Empty, with "Show archived (1)". Tulip Mania's page opens as before, with an "Archived" banner and "Bring back". |
| New project form, channel pickers | Offer both channels (and the bench channels later). | Offer Say What? only. |

## 7. What keeps single films and the tests safe

- No prompt, rubric, golden file or default profile changes. `HISTORY_ECONOMICS_PROFILE`, `HISTORY_ECONOMICS_CHANNEL`, `historyEconomicsGuide` and the anchor files are untouched.
- Every new refusal applies only to a channel with `status = ARCHIVED` or a project with `archived_at` set. Rows that are neither behave exactly as today; the existing tests build only such rows.
- List filters are defaults with an `include` switch; the tests that read `GET /api/channels` and `GET /api/inbox` use active channels (`apps/api/src/autopilot.int.test.ts:305`, `channel-admin.int.test.ts:58`, `routes/animation.int.test.ts:93`, `studio.int.test.ts:58`).
- A fresh database still seeds the old channel and Tulip Mania active. Tests depend on that: `apps/api/src/app.int.test.ts:918-921` seeds the demo project twice, and `autopilot.int.test.ts:79` and `channel-caps.int.test.ts:46` take their channel from `seedAnimationLibrary`.
- The pitch with no brief and an empty bank must produce today's prompt, pinned by a snapshot test (F5).
- All four migrations are additive: new nullable columns, one boolean with a default, one new table, one new enum value.

## 8. Not verified, and open questions

Not verified:
- Whether anthology episodes are switched on in production. No GET route shows the flag and deployment variables were not read. It decides whether "Approve and start" on a Say What? idea would be refused today (A4, unmerged, is not deployed either way).
- Whether the old channel's stored pictures are all still in storage (no media file was fetched).
- Line numbers in `vidgen-a4` and `vidgen-lb` are of unmerged branches in their fix rounds and may move.
- Nothing was run: no test, typecheck or build. The proposals' test lists are plans, not results.
- The brief said the old channel is "paused" and Tulip Mania "pinned to the old guide". Production says `status: ACTIVE` at L0, and `pinned: null` (it reads the channel's newest guide, v4).

For the owner (only these):
1. Should "Tulip Mania, 1637" go into Say What?'s story bank as a sixth story for a later episode? (Its old research and script would not be reused.)
2. One tap with a preview (F6), or is three taps acceptable for a one-off? F6 is only worth building if more channels will be folded or retired later.

For the team:
3. Who lands the shared hunks in `ideas.ts` `inbox()` and `autopilot.ts` `context()`: F1 and F3, or A6 and A7? (Recommendation: F1 and F3 first; they are small and remove a live risk.)
4. `BANKED` as a new idea status (honest, one more additive migration) or the unused `EXPIRED` (no migration, a misleading word)? (Recommendation: `BANKED`.)
5. Should the single-film Ideas agent also read the bank, for future single-film channels? (Recommendation: yes, later; the table is per channel and format-neutral.)
