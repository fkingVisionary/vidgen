# The studio dashboard and many channels: design

Date: 2026-12-04. Status: decided by the technical lead; wave 1 is being built.

This is the plan for the owner's request of 2026-12-04:

1. fold the channels into Say What? for now;
2. an easy way to see where each video is and how far along;
3. be able to run the whole production from the dashboard;
4. see Say What?'s brand assets on the dashboard;
5. a minimum-friction, mostly autonomous system, controlled and viewed from
   the dashboard, that runs several channels at once, each with its own
   style, characters, animation style and writing style.

Eight read-only audits sit behind it, each with file and line evidence and
sized proposals. They are in [studio-audits/](studio-audits/):

| Audit | What it covers |
|---|---|
| [dashboard-inventory](studio-audits/dashboard-inventory.md) | Every page, what it answers, the phone-first navigation |
| [api-ui-gaps](studio-audits/api-ui-gaps.md) | All 126 routes against the pages; what needs a terminal today |
| [progress-model](studio-audits/progress-model.md) | One honest model of "where is it, who has it, how long, how much" |
| [channel-identity](studio-audits/channel-identity.md) | The brand registry, the channel hub, section by section |
| [fold-channels](studio-audits/fold-channels.md) | How to fold the old channel safely, with an undo |
| [multi-channel-hardcoding](studio-audits/multi-channel-hardcoding.md) | What stops several different channels running at once |
| [owner-controls](studio-audits/owner-controls.md) | Decisions, stops, spend, notifications |
| [episodes-dashboard](studio-audits/episodes-dashboard.md) | Every owner touchpoint of an anthology episode |

Where an audit and this document differ, this document wins. Where the code
and either differ, the code wins: say so in the package's report.

## 1. What the audits found

- **The dashboard was built for one desk user making one film.** It has 14
  pages. None of the owner's four questions (what needs me, how far along,
  what did it cost, what does my channel look like) is fully answered
  within two taps on a phone.
- **Progress is wrong.** The percentage is "stages complete out of nine",
  read from the project status alone. The render is a side job that never
  moves the status, so four stages cannot be reached and a finished,
  packaged film reads 56%.
- **The brand is stored but invisible.** Say What?'s 45 approved brand files
  are registered and stored. No route lists them, the media route refuses
  the two kinds they are stored as, and the channel page reads none of the
  profile. The presenter's picture is a broken image for the same reason.
- **A channel cannot be paused, archived or folded.** The status column
  exists; nothing writes it and almost nothing reads it. "Paused" today
  means only "autonomy level 0": every button still works, and a tap on an
  old idea starts paid research.
- **What needs the owner does not reach the owner.** The inbox holds only
  pitched ideas and finished videos. Escalations, failures, budget stops and
  failed uploads are written to one project's activity log.
- **There is no stop the owner can reach**, no view of total spend, and no
  cap above one video.
- **Publishing is one tap from public, with no confirm and no undo.**
- **An anthology episode has no page, no route and no progress.**
- **The data model is ready for many channels; the creative lists are not.**
  Profiles, pinned guide versions, cast libraries, the brand registry and
  storage are per channel. Writing styles, the presenter rig, fonts, motion
  and caption presets are closed lists or constants in code.

## 2. Principles

1. **Phone first.** Every page works at 390 px with one hand. Any answer is
   two taps from Home.
2. **One truth.** "Where is it and who has it" is one pure function in
   core. The board, the project page, the inbox count and the Autopilot's
   own state all read it.
3. **The server decides; the dashboard asks.** Every rule (a paused channel
   starts nothing, a struck story stays struck, nothing publishes without
   Gate 2) is enforced in the API and tested there. The dashboard never
   hides a button in place of a server check.
4. **Nothing irreversible from one tap.** Anything that spends, publishes or
   archives shows what will happen and asks once. Archiving and folding
   keep every row and have an undo.
5. **The approved identity is read-only.** The dashboard shows the brand
   set (logo, mascot, palette, fonts, tagline). It cannot change an
   approved one.
6. **The dashboard can only tighten.** Limits set in the dashboard sit below
   the deployment's ceilings. Credentials stay in deployment configuration
   and are never shown.
7. **A channel is data.** Whatever makes one channel differ from another
   (voice, look, writing, format, presenter, budget, cadence) is stored on
   the channel and editable in sections, each save a new guide version.
8. **Honest labels.** MOCK is said per provider slot, not as one banner.
   Money is in US dollars, with the owner's currency beside it as an
   approximation.
9. **Films are untouched.** Each package keeps the film path, its tests and
   its golden files passing unchanged.

## 3. Navigation

Five tabs in a bottom bar, each with an active state:

| Tab | What it answers | First screen |
|---|---|---|
| **Home** | What needs me? | The "Needs you" queue, then what is running now |
| **Making** | Where is everything? | The production board: one card per film or episode, grouped by channel |
| **Channels** | What does each channel look like and do? | Channel cards; a channel opens its hub |
| **Money** | What did it cost? | Spend by month, channel and production, against caps |
| **More** | Everything else | Libraries (voice, look, writing, music), Published, System, Tools |

The header keeps the product name (neutral, not the old channel's) and a
health dot. The channel hub has sections: Overview with a readiness line,
Brand, Voice, Look, Cast, Writing, Format, Budget and autonomy, Publishing,
Rules.

## 4. The progress model

Full design: [progress-model](studio-audits/progress-model.md). In short:

- One function, `deriveProgress(snapshot, ctx)`, in
  `packages/core/src/production-progress.ts`, for a film, an episode story,
  an episode frame and an episode.
- **Steps.** The thirteen steps of the production chain (Discover, Research,
  Evaluate, Commission, Script, Script QA, Narrate, Plan visuals, Generate
  visuals, Edit, Render, Independent QA, Publishing package), the two owner
  gates and the upload: sixteen entries, grouped into five phases for a
  phone (Idea, Words, Voice, Picture, Release).
- **Percentage.** Weighted by measured machine time, never moved by time
  spent waiting for the owner, and 100 only when published.
- **Waiting on.** Exactly one answer: worker, queue, Judge, Autopilot,
  owner, budget, failure, episode hold, schedule, nobody (stalled), with a
  reason in plain words and at most one button.
- **Time and money.** Time in the current step, work left as a range, and
  spend against the cap, with a flag saying whether the cap is enforced.
- **Reads.** It reads rows that already exist (status history, jobs,
  judgements, approvals, the cost ledger, renders, packages, publications).
  No new table.
- **API.** `GET /api/productions` (the board, about ten set-based queries
  whatever its size), `GET /api/projects/:id/progress`, and later
  `GET /api/episodes/:id/progress`.
- The existing nine-stage derivation stays until every caller has moved.

## 5. Channel lifecycle, and the fold

Full design: [fold-channels](studio-audits/fold-channels.md).

- A channel's status means something: `ACTIVE`, `PAUSED`, `ARCHIVED`.
  - **Paused:** nothing new starts on its own or by a tap (ideas, pitches,
    research, paid stages, uploads not yet started). Work is kept. Resume
    restores it.
  - **Archived:** as paused, and hidden from lists, pickers and the inbox
    by default. Its films stay as history. Unarchive restores it.
  - A channel that is not active cannot be raised above autonomy level 0.
- Internal channels (the look bench's) carry a flag and are never listed
  unless asked for.
- A film can be archived and unarchived. An archived film starts nothing
  and is hidden by default.
- **The fold of "History & Economics" into Say What?** is: archive the old
  channel in place, archive its test film, and move its five ideas into Say
  What?'s story bank. Nothing is deleted, the slug is not renamed (the seed
  would make a second channel), and each step has an undo.
- **The story bank** is a channel's list of stories to consider. The pitch
  reads it; the owner's brief can name entries; the guard still checks every
  one. It is also where the owner lifts a strike (SW-018).

## 6. Owner controls

Full design: [owner-controls](studio-audits/owner-controls.md).

- **Needs you:** one typed queue of everything waiting on the owner (both
  gates, stage gates at level 0, escalations with their reason, failures
  with Retry, budget stops, failed uploads, pronunciations, a channel with
  no voice or a broken sign-in), each with one action. The badge counts all
  of it.
- **Stops:** a studio-wide stop, a per-channel pause and a per-production
  hold, each checked by every spender (the job runner, the Autopilot, the
  schedulers, the publisher).
- **Gate 2:** a confirm sheet that restates the channel, the account, the
  title, the thumbnail, the privacy and the time; no approve on a video the
  Judge sent back without saying so; "not this one" with a reason; cancel
  and re-time before the upload; a Published view.
- **Spend:** the ledger gains the channel; limits per day, per month and
  per channel that the dashboard can lower; budget grants that are
  recorded; a Money page.
- **Activity and notifications:** one feed of what the system did, and
  later notifications from one outbox.

## 7. Episodes on the dashboard

Full design: [episodes-dashboard](studio-audits/episodes-dashboard.md). An
episode is one card on the board with its stories nested ("2 of 3 stories
scripted"). Its page is a progress view: a "now" line, the needs-you stack,
the step rail, a lane per story, the frame lane, the running order, runtime
against its window, cost against cap, the cuts and a player. The read
model and the pitch form need no Director; the rest lands with packages
A5b, A6 and A7 of the anthology design.

## 8. Many channels with different styles

Full design: [multi-channel-hardcoding](studio-audits/multi-channel-hardcoding.md)
and [channel-identity](studio-audits/channel-identity.md).

- **Channel hub and editor:** every profile section shown and editable from
  a phone, each save a new guide version; the server refuses changes to an
  approved identity.
- **New-channel wizard:** from neutral blanks, never from another channel,
  with a readiness checklist (brand, presenter or none, voice, look,
  format, budget, publishing) before autonomy above level 0 is offered.
- **Writing styles as channel data:** the three built-in styles become
  presets; a channel can hold its own. The channel's rules reach the
  writers, not only the Judge.
- **Presenter and on-screen brand as data:** a rig manifest per brand set,
  a presenter-free frame, lower thirds and fonts from the profile, brand
  sets uploaded as "awaiting approval" and approved by the owner.
- **Look as data:** motion and caption presets stored, a look test on any
  channel's own guide, and anchor approval in one recorded tap.
- **Fairness and money:** jobs claimed round-robin by channel, one heavy
  render at a time with light jobs beside it, spend and caps by channel.
- **Isolation test:** a synthetic third channel with its own everything,
  run through the pipeline on mocks, proving no channel reads another's
  brand, cast, voice, rules or money.

## 9. Work packages

Sizes: S up to 2 days, M 3 to 5, L 6 to 10. Each package is built in its
own worktree, reviewed independently, fixed, verified and then merged.

### Wave 1: start now (nothing in flight blocks them)

| Key | Package | Size | Owns |
|---|---|---|---|
| S1 | **Brand board.** `GET /api/channels/:ref/brand`; serve brand-registered vector and font files safely; the Brand section of the channel page; the presenter's picture fixed | M | `apps/api/src/routes/brand.ts` (new), the media route's kinds, `apps/web/src/components/brand.tsx` (new), one section of `ChannelPage.tsx` |
| S2 | **Channel lifecycle.** The status route and its enforcement; the internal flag; archive and unarchive a film; lists and the inbox hide archived and internal by default; the Channels page controls | M | `apps/api/src/routes/channels.ts` (new), `modules/animation/src/channel/service.ts` (status), `modules/judge/src/ideas.ts` and `scheduler.ts` (small refusals and filters), one additive migration, `ChannelsPage.tsx` |
| S3 | **Progress model for films, and the productions API.** `deriveProgress`, the set-based loader, `GET /api/productions`, `GET /api/projects/:id/progress` | M | `packages/core/src/production-progress.ts` (new), `modules/judge/src/productions.ts` (new), `apps/api/src/routes/productions.ts` (new) |
| S4 | **Phone shell and the Making board.** The bottom bar, the board of cards, the step strip on the project page, lazy routes | M | `apps/web/src/components/Layout.tsx`, `main.tsx`, `index.html`, `pages/MakingPage.tsx` (new), `components/progress.tsx` (new). After S3 |

### Wave 2: with or after the anthology packages named

| Key | Package | Size | Needs |
|---|---|---|---|
| S5 | Needs-you queue and the activity feed | M | A6 (escalation codes), shares `inbox()` with A7 |
| S6 | Story bank, the pitch form with the owner's brief, lift a strike | M | A4b |
| S7 | Episode read model, routes and the episode page | L | A4 merged; fills in with A5b, A6, A7 |
| S8 | Gate 2 safety and the Published view | M | B6 |
| S9 | Stops and holds: studio stop, production hold and cancel | M | A6 (the project lease) |
| S10 | Money: spend by channel and day, limits, grants, the Money page | L | A5a |
| S11 | Media a phone can play (ranged streaming, captions) | M | none |
| S12 | The fold, run on production with a preview and recorded | S | S2, S6, the owner's go-ahead |
| S13 | Channel-isolation test with a synthetic third channel | M | none; lands early and turns green as wave 3 lands |

### Wave 3: many channels

| Key | Package | Size |
|---|---|---|
| S14 | Channel hub in sections with section-level profile edits | L |
| S15 | New-channel wizard with the readiness checklist | M |
| S16 | Voice on the hub: show, choose, play | S |
| S17 | Look section, look test page and anchor approval | M |
| S18 | Writing styles as channel data; rules reach the writers | L |
| S19 | Presenter and brand as data; brand-set upload with approval | L |
| S20 | Fair scheduling across channels | M |
| S21 | Per-channel overrides of global settings | M |
| S22 | Notifications outbox; System page; library controls | M |

### File ownership rules for wave 1

- New routes go in new route files; `apps/api/src/routes/animation.ts` is
  edited only for the media route's allowed kinds (S1) and the channel
  list's filter (S2).
- `apps/web/src/api.ts` is shared: each package appends its own methods.
- `modules/judge/src/autopilot.ts` belongs to anthology package A6 and is
  not edited by wave 1. S2 enforces a paused channel through the channel's
  level and the routes; S3 keeps its own gate tables in core, with a test
  that they equal the Autopilot's.
- `inbox()` in `modules/judge/src/ideas.ts` is shared with A7: S2 adds only
  its filter.

## 10. Decisions

| # | Decision |
|---|---|
| D1 | Five tabs: Home, Making, Channels, Money, More |
| D2 | One pure progress function in core; sixteen entries in five phases; one "waiting on" answer |
| D3 | The fold archives in place and banks the ideas; nothing is deleted; every step has an undo |
| D4 | The approved brand identity is read-only in the dashboard |
| D5 | Dashboard limits only tighten below deployment ceilings; credentials stay in deployment configuration |
| D6 | A film and an episode are the same kind of card; an episode nests its stories |
| D7 | A paused or archived channel is enforced by the server on every route that starts or spends |

## 11. For the owner to decide later

- Whether a channel's voice may be sampled from the dashboard (a small
  paid call each time), or only played from narration already made.
- Which currency to show beside US dollars.
- Whether notifications should go to email, to the phone, or both.
