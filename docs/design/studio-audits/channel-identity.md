# Channel identity and creative stack: audit and channel-hub design

Audit date: 2026-12-04. Branch read: `ccr-d2d27e6c-lnf0fe` at `fbffada` (`/home/user/vidgen`).
Production read with GET only (it runs commit `e30539f`, per `/api/health`).
Nothing was edited, built or tested. Paths are relative to `/home/user/vidgen` unless a worktree is named.

## 0. The short version

- The owner cannot see Say What?'s brand because of three separate gaps, each enough on its own:
  no route lists the brand registry, the media route refuses the two kinds brand files are stored as,
  and the channel page draws nothing from the channel's profile. Section 2 has the exact chain.
- One visible symptom today: the Say What? cast card for the presenter shows a broken picture.
  Its `spriteUrl` points at the vector master, and production answers 404 for it.
- Everything a channel is (identity, format, commissioning, voice rules, look, brand, thumbnail, budgets,
  publishing defaults) is already stored, versioned and returned by `GET /api/channels/:ref/guide`.
  The dashboard shows the style pack, music, pacing, captions, rules and the script style, and nothing else.
- The stack is multi-channel in storage and in every stage's reads. It is single-channel in three places:
  the Say What? brand set and seed are hard-coded, a new channel is a raw JSON box templated from the old channel,
  and the three script styles are code.
- The proposed "channel hub" needs 7 small new read routes, 6 small write routes and one change to the media route.
  The first package (serve and list brand files, draw the identity section) is small and depends on nothing in flight.

## 1. What exists

### 1.1 The brand registry

- **What it is.** A channel's brand files are ordinary library rows in `media_assets` (channel set, project null)
  whose `metadata.registry` is `'brand'` (`modules/channel/src/brand.ts:26`, reader at `:75-104`).
  The kinds are `VECTOR` and `FONT`, added for this (`packages/database/prisma/schema.prisma:361`, `:363`).
- **Roles.** A role says what a file is: `mascot.master`, `mascot.head.<expression>`, `mascot.pose.<pose>`,
  `mascot.mouth.<expression>_<state>`, `mascot.view.<view>`, `logo.<name>`, `logo.outlined.<name>`,
  `font.<family>-<weight>` (`modules/channel/src/brand-roles.ts:9-18`).
- **Provenance per file** (`BrandAssetMetadata`, `brand.ts:51-67`): role, brand set name and version, licence,
  licence file with checksum (fonts), source path, `approval: 'approved' | 'awaiting-owner'`,
  `approvedBy` (for example "SW-014 (2026-12-03)"), `castImport` on the master, `viewBox`.
- **What the reader returns** (`RegisteredBrandAsset`, `brand.ts:29-48`): role, asset id, storage key, kind, mime type,
  checksum, size, width, height, source, version and `awaitingApproval`.
  It drops the licence, the brand set name and the approving decision, although the row has them.
- **The Say What? set** is one hard-coded list, `SAY_WHAT_BRAND_FILES` (`modules/channel/src/channels/say-what.ts:108-119`):
  1 master, 6 heads, 3 views, 5 poses, 18 mouths, 6 logos, 3 outlined logos, 3 fonts = 45 files.
  The set is `{ name: 'say-what', version: 1, approved: '2026-12-03', decision: 'SW-013' }` (`:35`);
  the mouths carry SW-014 (`:45`, `:113`).
- **The files on disk** (`brand/say-what/`, README at `brand/say-what/README.md`): `mascot/` (master, heads, views, poses, mouths,
  `SPEC.md`, build scripts), `logo/` (6 SVG, 3 outlined SVG, 12 PNG exports, `SPEC_BRAND.md`), `reference/` (the owner's
  9 board images, 4.4 MB), `review/` (7 comparison sheets, 2.9 MB), `fingerprints/` (test renders).
  The fonts are the renderer's (`packages/render/fonts`: 61 KB, 745 KB, 762 KB).
- **What reaches the image.** Only the 42 SVGs and the fonts. The PNG exports, the reference board and the review sheets
  are left out on purpose (`Dockerfile:79-88`). So production has no raster copy of any brand file.
- **How the seed registers them.** `apps/api/src/seed.ts:53-55` calls `seedSayWhat` only when storage is durable.
  `modules/animation/src/channel/say-what-seed.ts`:
  - reads each file, checks an SVG has a `viewBox` (`:160-171`);
  - stores it under `library/brand/say-what/v1/<role>.<sha16>.<ext>` (`:70`, `:170`);
  - writes the row with `kind` VECTOR or FONT, `provider: 'brand'` and the metadata above (`:236-270`);
  - creates the channel at guide v1 with a profile that names every asset id (`:353-358`), binds the voice family (`:361-362`),
    imports the presenter from the master (`:363`) and refuses to commit if any reference is pending (`:365-366`);
  - on later deploys only fills in what is missing and never changes a guide version (`:372-459`).
- **Who reads the registry.** On the integration branch: the seed only (`say-what-seed.ts:374, 400, 414`).
  In flight: the episode frame render reads the presenter's files from it
  (`/home/user/vidgen-b5/modules/episode-media/src/frame-render.ts:377-380`). No API route reads it.
- **A second list.** The profile stored with the guide also names the 45 files (`profile.brand.assets`, written at
  `say-what.ts:277-284`, shape at `packages/core/src/contracts/channel-profile.ts:308-317`). The packager finds the
  thumbnail mascot there (`modules/judge/src/packaging.ts:339-345`). So there are two lists: the live registry rows
  and the versioned profile. Nothing compares them after the seed.

### 1.2 How media is served

- One route: `GET /api/media/:id` (`apps/api/src/routes/animation.ts:391-401`), with byte ranges and
  `cache-control: private, max-age=3600` (`apps/api/src/media.ts:9-19`).
- It serves four kinds only: `VIDEO_CLIP`, `IMAGE`, `MUSIC`, `RENDER` (`animation.ts:55`). Anything else is a 404 (`:394`).
  An existing test holds a narration asset to 404 (`apps/api/src/routes/animation.int.test.ts:144`).
- Narration audio has its own routes (`apps/api/src/routes/voice.ts:219`, `:225`).
- Every response carries the security headers, set in an `onSend` hook (`apps/api/src/app.ts:26-32`, `:48-50`):
  `default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self'; script-src 'self'`.
  A same-origin SVG in an `<img>` is allowed. An audio file on another host is not.

### 1.3 The style guide and the profile

- A guide version is immutable. Its content is the style pack, caption style, music tone profile, pacing, script style,
  rules and the profile (`packages/core/src/contracts/channel.ts:119-130`). `guideContent` reads a stored row strictly
  (`modules/channel/src/guide.ts:14-26`).
- The profile has nine strict sections (`packages/core/src/contracts/channel-profile.ts:419-429`):
  - `identity`: descriptor, tagline, promise, audience, language, personality, presenter (`:59-73`, presenter `:49-57`);
  - `editorial`: formats (single film or anthology, with parts and lengths), default format, commissioning criteria and
    thresholds, research focus and lens (`:112-133`, `:168-181`, `:210-224`);
  - `narrative`: framing, fiction devices (`:239-243`);
  - `voice`: `requireExplicit`, delivery (`:251-256`);
  - `visual`: medium, framing, lighting, shading, presence, period costume, visual profile family, render palette and
    fonts, burned-in captions (`:261-288`);
  - `brand`: colours, fonts, assets (`:293-333`);
  - `thumbnail`: layouts, colours, font, word limit, mascot use (`:341-361`);
  - `production`: video cap, render cap, image model, look bar, episode cap (`:375-390`);
  - `publishing`: category, default privacy, made-for-kids, disclosure line, honest titles (`:394-409`).
- Cross-checks are in the schema: a presenter-only stage needs a presenter, and once brand colours and fonts are registered
  the thumbnail and render style may use only those (`:438-464`). This already protects the palette from drift.
- A new channel or a new profile must state every creative field; nothing is inherited (`:477-501`, `:526-537`).
- Live settings are on the channel row, not in the guide: status, autonomy level, voice family, pitch length
  (`schema.prisma:2552-2565`; `modules/channel/src/resolve.ts:27-45`).
- Every stage reads the channel through one resolver, pinned to a guide version per project (`resolve.ts:97-113`).
- Routes that exist:
  - `GET /api/channels` (`animation.ts:222-225`): id, slug, name, niche, status, autonomy level, voice family id,
    pitch minutes, guide version, project and character counts;
  - `POST /api/channels` (`:231-237`): the whole first guide as JSON;
  - `GET /api/channels/:ref/guide` (`:240-243`): the newest version's full content, profile included;
  - `PUT /api/channels/:ref/profile` (`:269-276`): the whole profile, a new version, with a `pending` list;
  - `PUT /api/channels/:ref/autonomy` (`apps/api/src/routes/judge.ts:87-105`): level, and optionally the voice family;
  - `PUT /api/channels/:ref/length` (`apps/api/src/routes/studio.ts:122-129`).
- Routes that do not exist: one channel's row, a guide version list or an older version, a section-level profile edit,
  a status change.

### 1.4 Style anchors and the cast library

- **Anchors** are two image asset ids on the style pack, `{ character, set }`
  (`packages/core/src/contracts/channel.ts:43-48`, `:58`). Every cast picture is drawn with them and judged against them
  (`modules/animation/src/cast/anchors.ts:7-13`, `:40-58`).
- `setStyleAnchors` makes a new guide version and accepts only a PNG or JPEG of the same channel's library
  (`modules/animation/src/channel/service.ts:222-243`). Its only callers are the old channel's seed
  (`modules/animation/src/channel/seed.ts:64`) and the look bench (`modules/animation/src/bench/look.ts:251`).
  No route calls it.
- **Cast tables**: characters (with poses), props and sets, each per channel with a status
  DRAFT / APPROVED / RETIRED / REJECTED, the guide version it was drawn under, its prompt, cost and QA record
  (`schema.prisma:568-574`, `:2659-2801`).
- `GET /api/channels/:ref/cast` returns all of them with a media URL each (`animation.ts:286-319`).
  It returns no QA record, costume, features, guide version or "imported" marker, and has no status filter.
- There is no route to approve, retire or delete a cast item (`modules/animation/src/cast/import.ts:26-30` says so).

### 1.5 The presenter

- The presenter is never painted. Its cast row is imported from the registered vector master: role `presenter`,
  status APPROVED, cost 0, base asset = the master (`modules/animation/src/cast/import.ts:70-108`;
  the check is `isImportedVectorMaster`, `:45-47`).
- The rig's vocabulary is fixed in core (`packages/core/src/contracts/render-spec.ts`):
  6 head expressions (`:605`), 6 speaking expressions (`:615`), 5 pose files plus the front master (`:619-621`),
  3 mouth states and 18 mouth keys (`:631-642`).
- `presenterMascotAssets` turns a registry into the rig's file set and names every missing role (`brand.ts:134-153`).
- The rig code is pure TypeScript with no React or DOM (`packages/render/src/compositions/mascot-rig.ts:18-37`):
  `parseSvg` (`:78`), `vectorProblem` (`:197`), `buildMascotRig` (`:339`), `faceTree` (`:619`).
- Decisions: SW-013 approves the set and lists the locked traits (`docs/DECISIONS.md:332-357`);
  SW-014 approves the 18 mouths, with the short flat line for the skeptical face, and requires the resting faces to stay
  exactly the approved art (`docs/DECISIONS.md:359-401`).
- A mouth file is not a face. Its viewBox is the screen's outer box and it holds only the mouth group
  (`brand/say-what/mascot/mouths/README.md`, "Format"). Shown alone it is a mouth on nothing.
- Three logo files hold live text set in Montserrat (`logo_stacked.svg`, `logo_horizontal.svg`, `wordmark_tagline.svg`).
  A browser does not load a web font inside an SVG shown as an image, so these three would draw in a fallback font.
  Their outlined twins have no text (`say-what.ts:82-95`).
- No brand SVG has a script, an external link, a `<style>` element or a `style` attribute (checked with grep over all 42).

### 1.6 Visual profiles and voice profiles

- Both are global libraries of families with immutable versions.
  - Visual: `GET/POST /api/visual/profiles`, `GET/PATCH /api/visual/profiles/:id`, versions, duplicate
    (`apps/api/src/routes/visual.ts:45-87`); page `apps/web/src/pages/VisualProfilesPage.tsx`.
  - Voice: the same set under `/api/voice/profiles` (`apps/api/src/routes/voice.ts:130-175`), plus
    `GET /api/voice/voices` (`:217`); page `apps/web/src/pages/VoiceProfilesPage.tsx`.
- A channel points at one of each: `channels.voice_profile_family_id` (live) and
  `profile.visual.visualProfileFamilyId` (versioned).
- Each profile's `usedBy` lists projects only (`modules/voice/src/views.ts:267`, `modules/storyboard/src/views.ts:702`).
  Neither page says which channel uses a profile.
- The voice provider's voice list can carry a preview clip URL (`packages/providers/src/voice.ts:9`).
  It is on the provider's host, so the page's `media-src 'self'` blocks it.

### 1.7 Script styles and channel rules

- Three script styles, defined in code: DOCUMENTARY, ANIMATED_EXPLAINER, CURIOSITY_DOCUMENTARY
  (`packages/core/src/contracts/script-style.ts:19`, profiles from `:115`). A channel picks one by key
  (`PUT /api/channels/:ref/guide/script-style`, `animation.ts:256-263`). A fourth style is a code change.
- Rules have an area (visual, music, pacing, captions, writing, other) and a source (`channel.ts:25-30`, `:108-115`).
  `POST /api/channels/:ref/guide/rules` adds one (`animation.ts:246-253`). No route removes or rewords one.
- Who reads the rules:
  - the Judge, by gate (`modules/judge/src/rubrics.ts:254-262`);
  - the Ideas agent, writing and other (`modules/judge/src/ideas.ts:376`);
  - the animation stages, visual and pacing (`modules/animation/src/stage/direction.ts:90`, `look.ts:109`, `prompts.ts:50`).
  - I found no read of guide rules in `modules/script/src` or `modules/story/src` (grep). So a writing rule reaches the
    writer only when the Judge sends work back. I did not trace the send-back text into the writer's prompt.

### 1.8 The channel pages today

- `/channels` (`apps/web/src/pages/ChannelsPage.tsx`): text cards (name, niche, guide version, counts, autonomy) and a
  "New channel" form whose guide is a 12-row JSON text box (`:41-96`). The template is the old channel's guide with the
  creative fields blanked (`apps/web/src/channel-template.ts:10-18`).
- `/channels/:ref` (`apps/web/src/pages/ChannelPage.tsx:37-69`), one long page of nine sections:
  Autonomy (`:95`), Publishing account (`:130`), Ideas (`:176`), Script style (`:253`), Style guide (`:287`, look text,
  music, pacing, captions), Rules, Open review notes, Cast library (`:419`), Music library.
- The page never reads `guide.content.profile`. A grep of `apps/web/src` for the profile's fields finds no use in
  `ChannelPage.tsx`, and the web client has no call for `PUT /api/channels/:ref/profile`
  (`apps/web/src/api.ts:389-421` lists every channel call).
- The autonomy form sends only the level (`ChannelPage.tsx:97`), although the route also takes the voice family.
- The cast grid draws `<img src={spriteUrl}>` (`:414-416`, `:442`) and shows every status mixed together.
- The header reads "Documentary Engine V1" with five flat links (`apps/web/src/components/Layout.tsx:26-44`).
  There is no channel switcher and no channel picture anywhere.

### 1.9 Production facts (GET, 2026-12-04)

- Two channels. `history-economics`: status ACTIVE, L0, guide v4, 1 project, 17 characters.
  `say-what`: status ACTIVE, L0, guide v1, 0 projects, 1 character, pitch length 8-15 minutes.
- Say What? guide v1: script style CURIOSITY_DOCUMENTARY, no rules, style anchors `null` / `null`, 45 brand assets each
  with an asset id, 6 colours, 3 fonts, tagline "That Actually Happened.", video cap 16 USD, episode cap 110 USD,
  default privacy private, honest titles on, visual family "Illustrated Documentary" v1.
- `GET /api/media/<the mascot master's id>` → **404**. `GET /api/media/<the stacked logo's id>` → **404**.
  `GET /api/media/<the old channel's character anchor>` → 200 `image/png`.
- `GET /api/channels/say-what/brand` → 404 (no such route). `GET /api/animation/look-bench` → 404 (not deployed yet).
- Say What? cast: one character, the presenter, APPROVED, `spriteUrl` = the master's media URL (the 404 above), no poses.
- Say What? voice family "Say What? presenter": v1, `runs: 0`, `usedBy: []`. Nothing has been narrated with it, so there
  is no audio to play.
- Publishing connection for Say What?: `connected: false`, `configured: false`.
- Old channel cast: 17 characters (6 approved, 11 retired), 19 props (7 approved, 12 retired),
  28 sets (4 approved, 20 retired, 4 rejected).
- `docs/DECISIONS.md:414-416` says the old channel was "paused" by setting it to L0. Its `status` is still ACTIVE.

### 1.10 Work in flight that touches this area

- **Look bench** (`/home/user/vidgen-lb`): `apps/api/src/routes/bench.ts` adds
  `POST/GET /api/animation/look-bench`, `GET …/:runId`, `GET …/:runId/files/*`, `POST …/:runId/cancel` (`bench.ts:15-40`).
  A run costs up to 5 USD, default 1 (`bench.ts:44-46`). It creates the channels `look-bench` and `look-bench-say-what`,
  pinned PAUSED at L0 (`modules/animation/src/bench/look.ts:58-61`, `:527-533` on that branch).
  The Say What? profile paints two anchor candidates and sets the approved ones on the bench channel only;
  making a candidate the real channel's anchor is the owner's decision, reserved as SW-016
  (`docs/DECISIONS.md:458-459`; the branch's ARCHITECTURE notes). The branch adds no dashboard page.
- **A4** changes `setProjectChannel`'s signature (`modules/animation/src/channel/service.ts`) and
  `modules/channel/src/resolve.ts`. **LB** adds `setGuideContent` to the same service file.
- No in-flight branch touches `ChannelPage.tsx`, `ChannelsPage.tsx`, `routes/animation.ts`, `routes/studio.ts`,
  `apps/web/src/api.ts`, `main.tsx` or `Layout.tsx` (checked with `git diff --stat` against `fbffada` in each worktree).
- **A7** (not started) will add `routes/episodes.ts`, `EpisodePage.tsx` and inbox cards
  (`docs/design/ANTHOLOGY_EPISODES.md:1924`). It will also add lines to `apps/web/src/api.ts` and `main.tsx`.
- File ownership in the design gives `packages/core/src/contracts/channel-profile.ts` and `packages/database/**` to
  stream A, and `contracts/api.ts` to stream B (`ANTHOLOGY_EPISODES.md:1942-1957`).

## 2. Exactly why the owner cannot see Say What?'s brand assets

The files are safe in storage and registered correctly. Four things stand between them and the screen.

1. **No route lists them.** `channelBrandAssets` is called by the seed and nothing else on this branch (1.1).
   There is no `/api/channels/:ref/brand`; production answers 404.
2. **The media route refuses them.** Brand files are stored as `VECTOR` and `FONT` (`say-what-seed.ts:258`).
   `/api/media/:id` serves only `VIDEO_CLIP`, `IMAGE`, `MUSIC` and `RENDER` (`animation.ts:55`, `:394`).
   Production returns 404 for the master and for the logo. So even a page that knew the ids could not draw them.
3. **The page ignores the profile.** `GET /api/channels/say-what/guide` already returns all 45 asset ids, the six
   colours, the three fonts and the tagline. `ChannelPage.tsx` reads none of it (1.8).
4. **There is no raster fallback.** The PNG logo exports, the owner's board and the review sheets are deliberately not
   in the image (`Dockerfile:79-81`) and are not registered.

The one place a brand file is referenced today makes it worse: the presenter's cast card asks for the master through the
media route (`animation.ts:310`), gets a 404, and shows a broken image where the mascot should be.

The fix for 1 to 3 is small (proposal P1). Two details matter when it is built:
- show the three live-text logos through their outlined twins, or the approved lettering will appear in the wrong font;
- show each mouth beside or on its face, not alone.

## 3. What is missing or wrong, ranked by how much it hurts the owner

| # | Problem | Evidence | Effect on the owner |
|---|---|---|---|
| 1 | Brand assets cannot be seen; the presenter's picture is broken | Section 2 | The approved identity is invisible in the product that uses it. Trust in "the system has my brand" rests on a log line. |
| 2 | The profile is invisible and cannot be edited from the dashboard | `ChannelPage.tsx:58-66`; no client call in `api.ts`; `PUT …/profile` wants the whole profile | Tagline, audience, format, commissioning thresholds, budgets and publishing defaults can only be read or changed by an engineer with an API client. This blocks "fully flesh out the production from the dashboard". |
| 3 | The channel's voice cannot be seen, chosen or heard on the channel page | `ChannelPage.tsx:97` sends only the level; list returns an id only (`animation.ts:224`); Say What? family has 0 runs; provider previews are blocked by CSP | The owner cannot confirm which voice a channel will narrate with before money is spent on narration. |
| 4 | The look has no approval path | Say What? anchors are null; no route sets anchors (1.4); bench results are API-only and live on another channel (1.10) | The first paid Say What? pictures would be drawn text-only. After the look test the owner has no button to say "use these". |
| 5 | A new channel is a JSON box seeded from the old channel | `ChannelsPage.tsx:84-87`; `channel-template.ts:10-18` | Unusable on a phone. It also contradicts "nothing is inherited": the box starts from the old channel's look, rules and research focus. |
| 6 | The brand set and its seed are hard-coded for one channel | `say-what.ts:108-119`; `say-what-seed.ts` (460 lines, Say What? constants throughout) | A second channel with its own mascot needs an engineer to write a second seed. There is no upload and no approval record made by the owner's own click. |
| 7 | Internal and retired channels will sit beside real ones | `GET /api/channels` returns every row (`animation.ts:222-225`); the bench creates two more; the list feeds the project page and the projects page pickers (`components/animation.tsx:52`, `ProjectsPage.tsx:86`) | After the look bench merges the owner sees four channels, two of them test fixtures, one a retired placeholder. |
| 8 | Channel status cannot be changed | `status` is read at `modules/judge/src/scheduler.ts:50` and `autopilot.ts:523`; no route writes it | "Pause" and "retire" exist in the data model but not in the product. SW-015's "pause it now" had to be done by lowering autonomy. |
| 9 | The format is not shown, and the one length control is misleading | Format in the profile (1.3); "Video length (min)" sets only the pitch length (`ChannelPage.tsx:209`; KNOWN_ISSUES KI-50) | Say What? shows "8-15 minutes" while its format says five stories of 4-7 minutes in a 25-36 minute episode. |
| 10 | Budgets are not shown | Caps are in `profile.production` and the environment (`modules/judge/src/budget.ts:56-88`); no route returns a channel's caps or spend | The owner cannot see what a channel may spend or has spent. Per-channel spend is only partly knowable (KI-63, KI-64). |
| 11 | The cast library cannot be managed, and retired items clutter it | No write route (1.4); the old channel shows 43 retired or rejected items among 64 | The owner cannot retire a bad character or approve a draft, and has to scroll past dead items. |
| 12 | Writing style is a choice of three, and channel writing rules do not reach the writer directly | 1.7 | "Each channel has its own script style" is true only within three presets. A rule the owner adds takes effect one Judge round late. |
| 13 | Guide history is invisible | Versions keep `note`, `createdBy`, `createdAt`, `basedOnId` (`schema.prisma:2589-2630`); no route lists them | The page says "style guide v4" but not what changed in v2, v3 or v4, or which videos are on which version. |
| 14 | The registry reader drops the approval record | `brand.ts:29-48` vs `:51-67` | A brand view built on it could say "approved" but not "approved 2026-12-03, SW-013". |
| 15 | Registry and profile can drift | 1.1, "A second list" | A file registered after the channel exists is not named by the profile until a person sets it (`say-what-seed.ts:413`). Nothing shows that. |
| 16 | Profile pages do not say which channel uses them | 1.6 | Editing "Say What? presenter" gives no warning that a live channel narrates with it. |

Noticed in passing, outside this task: `modules/channel/src/channels/say-what.ts:158-159` and `apps/api/src/seed.ts:55`
carry a provider's product name and a voice id in code. New hub code should show provider names only from API data.

## 4. Design: the channel hub

### 4.1 Rules the design follows

- **Phone first.** One column at 360 px. A sticky row of section chips scrolls sideways. Every section is a link
  (`/channels/:ref/<section>`), so the inbox and the episode page can deep-link to "Look" or "Voice".
- **Read first, then edit.** Each section shows the stored value in plain words. Editing opens a small form for that
  section only. Saving makes a new guide version and says so ("Saved as style guide v2. Videos already in production
  keep v1 until you adopt it").
- **Approved brand is locked.** The hub has no control that changes an approved brand file, the palette, the brand fonts,
  the tagline or the presenter. Those fields show a padlock and the decision that approved them. The server refuses the
  same paths (4.5), so the lock does not depend on the page.
- **Money needs a tap.** Anything paid (a look test, a voice sample) shows its estimate and cap and needs a confirmation.
  MOCK results are labelled MOCK. Nothing paid runs when a page loads.
- **No secrets.** The publishing section shows connection state only. Tokens and client secrets never leave the server
  (`ConnectionView`, `apps/web/src/api.ts:103-113`, already has none).
- **Readiness in one line.** The top of the hub answers "can this channel make a video today, and if not, what is missing".

### 4.2 Layout

```
[logo]  Say What?                      L0 · Active · style guide v1
        That Actually Happened.

Ready to produce?   Brand ✓  Presenter ✓  Voice ✓ (not heard yet)  Look ! no approved anchors
                    Format ✓  Budget ✓  Publishing ✗ not connected

[ Overview | Identity | Look | Cast | Voice | Writing | Format | Budget & autonomy | Publishing | Library ]
```

- **Overview**: the readiness list (each item links to its section), what is in production now (owned by the
  production-tracking design, only a slot here), ideas waiting, open review notes.
- **Library** keeps today's Music, Rules and Open review notes sections unchanged.
- `/channels` becomes a list of cards with the channel's icon, name, tagline, state and readiness chips.
  Internal and archived channels are hidden behind "Show all".

### 4.3 Sections

Shapes are TypeScript-style. "Exists" means the route is on the integration branch today.

#### Hub header and readiness

`GET /api/channels/:ref` — **new**.

```ts
interface ChannelHubView {
  channel: { id: string; slug: string; name: string; niche: string | null;
             status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED'; internal: boolean;          // internal: a look-bench channel
             autonomyLevel: AutonomyLevel; targetMinutesMin: number; targetMinutesMax: number;
             createdAt: string; updatedAt: string };
  guide: { id: string; version: number; note: string | null; createdBy: string | null; createdAt: string };
  identity: { descriptor: string; tagline: string | null; language: string;
              iconUrl: string | null;       // the brand file logo.icon_profile, else null
              logoUrl: string | null };     // logo.outlined.horizontal, else null
  readiness: { key: 'brand' | 'presenter' | 'voice' | 'look' | 'format' | 'budget' | 'publishing';
               state: 'ready' | 'attention' | 'blocked' | 'not-needed';
               summary: string;             // "45 of 45 files approved"
               section: string }[];         // hub section to open
  counts: { projectsActive: number; projectsTotal: number; ideasWaiting: number; openNotes: number;
            cast: { characters: number; props: number; sets: number } };   // approved only
  locks: string[];                          // profile paths the dashboard may not edit (4.5)
}
```

How each readiness item is computed, from data that exists:
- brand: registry count, approved count, files missing from the rig (`presenterMascotAssets`, `brand.ts:134`);
- presenter: `profileReferenceProblems` (`modules/animation/src/channel/service.ts:280-307`);
- voice: a bound family that is not archived; `attention` while it has no real take;
- look: both anchors set, the visual family present and not archived;
- format: the default format parses; an anthology has an episode cap (`channel-profile.ts:384-389`);
- budget: caps resolved against the platform ceilings (`budget.ts:88`);
- publishing: `ConnectionView.configured` and `.connected`.

`GET /api/channels` — exists; **add** `internal`, `tagline`, `iconUrl`, and `?all=true` (default hides internal and archived).
`PUT /api/channels/:ref/status` — **new**; body `{ status }`; the old channel's retirement after the fold uses it.

#### Identity

Shows, in this order: the logo set (stacked, horizontal, wordmark with tagline, app icon, profile icon, mono icon), the
mascot master, the six expressions, the five poses, the three other views, the talking mouths grouped under their
expression (collapsed by default: 18 files), the palette as swatches with token and hex, the fonts with a specimen line,
the tagline, promise, audience, personality and the presenter's locked traits. Every file shows "Approved 2026-12-03 ·
SW-013" or "Awaiting your approval". Each tile opens full-screen on a tap, on white and on near-black.

`GET /api/channels/:ref/brand` — **new**.

```ts
interface ChannelBrandView {
  channel: { id: string; slug: string; name: string };
  set: { name: string; version: number; files: number; approved: number; awaitingOwner: number } | null;  // null: no brand set
  identity: { tagline: string | null; promise: string | null; audience: string | null; personality: string[];
              presenter: { castKey: string; name: string; aliases: string[]; look: string | null } | null };
  colors: { token: string; hex: string; usedBy: string[] }[];     // usedBy: 'thumbnail.textFill', 'render.accent', …
  fonts: { role: string; family: string; weights: number[]; licence: string; file: BrandFileView | null }[];
  groups: { key: 'logos' | 'mascot-master' | 'expressions' | 'poses' | 'views' | 'mouths' | 'fonts';
            label: string; files: BrandFileView[] }[];
  rig: { complete: boolean; missing: string[];                    // roles the presenter rig lacks
         expressions: string[]; poses: string[]; speaking: string[];
         restMouth: Record<string, 'closed' | 'half' | 'open' | null> } | null;
  drift: { registeredNotInProfile: string[]; inProfileNotRegistered: string[] };
  readOnly: true;                                                 // no write route exists for approved files
}

interface BrandFileView {
  role: string;                         // 'mascot.head.shocked'
  label: string;                        // 'Shocked'
  assetId: string;
  kind: 'VECTOR' | 'FONT';
  mimeType: string;
  url: string;                          // /api/media/:id
  previewUrl: string;                   // the outlined twin for a live-text logo; otherwise url
  width: number | null; height: number | null; sizeBytes: number | null;
  checksumSha256: string | null;
  version: number;
  approval: { state: 'approved' | 'awaiting-owner'; decision: string | null; date: string | null };
  licence: string;
  source: string | null;
  inProfile: boolean;                   // the newest guide's profile names this asset id
}
```

`GET /api/media/:id` — exists; **change**: also serve a `VECTOR` or `FONT` asset when its `metadata.registry` is `'brand'`.
Any other VECTOR or FONT stays a 404. The global CSP already blocks inline script if a file is opened directly, and the
files come only from the image at seed time.

Font specimens: load a brand font with the CSS Font Loading API from its media URL (allowed by `default-src 'self'`).
Load the 61 KB display font with the section and the two 750 KB text fonts only on a tap.

Mouths, first version: show each mouth file on a white tile next to its expression's head, labelled closed, half, open,
with the rest state marked. Later (P13): a composed face per state, built on the server with the rig's own code.

Not shown in the first version: the owner's reference board and the review sheets. They are not in the image (see open
question 4).

#### Look

Shows: the style pack (name, the prompt fragment in a collapsed block, the banned looks), the visual policy in words
(medium, lighting, shading, who is on stage), the render palette and fonts, the thumbnail layouts, the bound visual
profile (name, version, link), the look bar and where it comes from, the two style anchors as pictures or "none approved
yet", and the look tests.

`GET /api/channels/:ref/look` — **new**.

```ts
interface ChannelLookView {
  stylePack: { name: string; promptFragment: string; bannedLooks: string[] };
  visual: { medium: string; framing: string | null; lighting: 'flat-even' | 'dramatic'; shading: 'none' | 'cel';
            presence: 'every-scene' | 'presenter-only' | 'none'; periodCostume: boolean; burnInCaptions: boolean };
  render: RenderStylePack | null;
  thumbnail: ChannelThumbnail;
  visualProfile: { familyId: string; name: string; version: number; archived: boolean } | null;
  lookThreshold: { value: number; source: 'channel' | 'platform' };
  imageModel: { value: string | null; source: 'channel' | 'provider-default' };
  anchors: Record<'character' | 'set', {
    assetId: string; url: string; width: number | null; height: number | null;
    setInVersion: number; setBy: string | null; setAt: string } | null>;
  rules: GuideRule[];                                   // areas visual and pacing
  bench: { profile: string; channelSlug: string;        // null: no look-bench profile for this channel
           runs: LookBenchRunSummary[] } | null;
}

interface LookBenchRunSummary {
  runId: string; status: 'RUNNING' | 'DONE' | 'FAILED' | 'INTERRUPTED';
  startedAt: string; finishedAt: string | null;
  spentUsd: number | null; maxCostUsd: number;
  ok: boolean | null; judged: boolean | null; threshold: number | null; lowestScore: number | null;
  mock: { image: boolean; ai: boolean; storage: boolean };
  contactSheetUrl: string | null; videoUrl: string | null;
  candidates: Record<'character' | 'set', { status: string; url: string | null; costUsd: number | null; reasons: string[] } | null>;
}
```

Routes the section uses:
- `GET /api/animation/look-bench`, `GET …/:runId`, `GET …/:runId/files/*`, `POST /api/animation/look-bench`,
  `POST …/:runId/cancel` — on the look-bench branch, **not merged yet**. The hub starts a run only from a confirmation
  that shows the cap.
- `PUT /api/channels/:ref/guide/anchors` — **new**; body `SetStyleAnchorsInput` (`channel.ts:194-198`); wraps the
  existing `setStyleAnchors`.
- `POST /api/channels/:ref/look/adopt` — **new**; body `{ runId: string; roles: ('character' | 'set')[] }`.
  It copies the run's approved candidate pictures into this channel's library (`importStyleAnchor`,
  `modules/animation/src/cast/anchors.ts:18-25`) and sets them (`setStyleAnchors`). A new guide version.
  It refuses a candidate that was not APPROVED by its vision check. This is the owner's SW-016 decision as one tap,
  recorded with the actor.
- Visual profile choice: through the profile edit (below), field `visual.visualProfileFamilyId`.

#### Cast

Shows approved items first, drafts next, retired and rejected behind a filter. The presenter's card says "Imported from
the vector master. Never painted. Locked." and links to Identity. Each item opens to its description, costume, features,
QA result and cost.

- `GET /api/channels/:ref/cast` — exists; **add** `?status=`, and per item `imported: boolean`, `costume`, `features`,
  `guideVersion`, `qa: { attempts: number; passed: boolean | null; reasons: string[] } | null`, `createdAt`.
- `PATCH /api/cast/:kind/:id` — **new**; `kind` is `characters | poses | props | sets`; body
  `{ status: 'APPROVED' | 'RETIRED' }`. Refused for an imported presenter.
- `DELETE /api/cast/characters/:id` — **new**, later; only for a painted row that holds a presenter's key
  (KNOWN_ISSUES KI-57).

#### Voice

Shows: the bound voice profile (family name, version, strategy, language, link to its page), the delivery line, whether
narration is refused without an explicit voice, a sample player, and a chooser.

`GET /api/channels/:ref/voice` — **new**.

```ts
interface ChannelVoiceView {
  bound: { familyId: string; name: string; version: number; provider: string; language: string;
           strategy: PerformanceStrategy; archived: boolean; runs: number } | null;
  requireExplicit: boolean;
  delivery: string | null;
  languageMatches: boolean;                 // the family's language equals identity.language
  sample: { kind: 'take' | 'channel-sample' | 'provider-preview';
            url: string; mock: boolean; text: string | null; createdAt: string | null;
            profileVersion: number | null } | null;
  choices: { familyId: string; name: string; language: string; isDefault: boolean }[];
}
```

The sample, in order of preference:
1. `take`: the newest approved take narrated with this family in one of the channel's videos. Free. Served by the
   existing `GET /api/voice/audio/:id` (`voice.ts:219`).
2. `channel-sample`: a short line (the channel's tagline and promise) generated once with the bound profile, on the
   owner's tap, with the estimate shown, through the provider ledger, stored as a channel library asset.
   `POST /api/channels/:ref/voice/sample` — **new**; body `{ text?: string; maxCostUsd: number }`.
   `GET /api/channels/:ref/voice/sample/audio` — **new**.
3. `provider-preview`: the provider's stock clip for the voice, fetched by the server and streamed same-origin.
   `GET /api/voice/voices/:id/preview` — **new**. Free. Labelled "the provider's stock sample, not this channel's
   delivery settings".

`PUT /api/channels/:ref/voice` — **new**; body `{ voiceProfileFamilyId: string | null }`. It refuses an archived family
and one in another language. (`PUT …/autonomy` already accepts the same field, `routes/judge.ts:87-95`, but it also
requires the level and checks neither.)

`GET /api/voice/profiles/:id` and `GET /api/visual/profiles/:id` — exist; **add** `usedByChannels: { slug; name }[]`.

#### Writing style

Shows: the script style's label, summary and its per-stage directions (already in core, `script-style.ts:26-30`, `:115`),
the narrative framing and the fiction-device policy, the personality words, the honest-titles setting and the thumbnail
word limit, and the channel's writing rules. It links to the House style page.

- Read: `GET /api/channels/:ref/guide` — exists. No new read route; the web already imports the style profiles from core.
- `PUT /api/channels/:ref/guide/script-style` — exists.
- `POST /api/channels/:ref/guide/rules` — exists.
- `DELETE /api/channels/:ref/guide/rules/:ruleId` — **new**; a new guide version without the rule.
- Narrative, personality and delivery edits: through the profile edit (below).

#### Format

Shows the default format as a small diagram: cold open, intro, story × N with a transition between, conclusion, each with
its length; the story count range; minutes per story; the total range; the commissioning criteria with weights and the
two thresholds; the hard failures. For an anthology the pitch-length control is hidden, since the format decides
(KNOWN_ISSUES KI-50).

- Read: `GET /api/channels/:ref/guide` — exists (`profile.editorial`).
- Edit: through the profile edit (below). The schema already refuses an impossible format (`channel-profile.ts:120-132`).

#### Budget and autonomy

Shows: the per-video cap, the per-render cap and the episode cap, each with its source (channel or platform ceiling);
spend this month by the channel's videos; the autonomy level in plain words ("You approve the idea and the finished
video. The Judge decides the gates between."); the channel's status with Pause and Resume.

`GET /api/channels/:ref/budget` — **new**.

```ts
interface ChannelBudgetView {
  caps: { video:     { usd: number; source: 'channel' | 'platform'; platformUsd: number };
          animation: { usd: number; source: 'channel' | 'platform'; platformUsd: number };
          episode:   { usd: number | null; storiesAssumed: number | null } };
  spend: { monthToDateUsd: number; last30DaysUsd: number;
           byProject: { projectId: string; slug: string; title: string; spentUsd: number; capUsd: number }[];
           notAttributed: string[] };          // what the ledger cannot tie to a channel today (KI-64)
  autonomy: { level: AutonomyLevel; label: string; builtLevels: AutonomyLevel[] };
  status: 'ACTIVE' | 'PAUSED' | 'ARCHIVED';
}
```

- `PUT /api/channels/:ref/autonomy` — exists.
- `PUT /api/channels/:ref/status` — **new** (also listed under the header).
- Cap edits: through the profile edit (below), `production.*`. The platform ceilings stay environment settings.

#### Publishing

Shows: connected account title and whether long uploads are allowed; "not set up on the server" when it is not; the
publishing defaults (privacy offered first, category, made-for-kids, the disclosure line, honest titles); recent
publications.

- `GET /api/channels/:ref/connection` — exists (`routes/studio.ts:79`).
- `DELETE /api/channels/:ref/connection` — exists (`:103`).
- The connect link (`:82`) — exists. It is a page navigation the owner starts; nothing else may open it.
- `GET /api/publications` — exists with `?projectId=` (`:119`); **add** `?channel=`.
- Defaults: read from the guide; edit through the profile edit (below).

#### Editing a profile section

`PATCH /api/channels/:ref/profile` — **new**.

```ts
interface PatchChannelProfileInput {
  baseVersion: number;                  // the guide version the form was opened on
  patch: Partial<{ identity: object; editorial: object; narrative: object; voice: object; visual: object;
                   thumbnail: object; production: object; publishing: object }>;   // 'brand' is not accepted
}
// 200: { guide: EffectiveGuide; changed: boolean; pending: string[] }      (ProfileSet, service.ts:258-264)
// 409 VERSION_CONFLICT { latestVersion }   when baseVersion is not the newest
// 409 BRAND_LOCKED { paths: string[] }     when the patch touches a locked path
// 400 with zod issues by path              when the merged profile does not parse
```

The server merges the patch onto the newest profile, validates the result as `NewChannelProfile`, runs the same
reference checks as `setChannelProfile` (`service.ts:331-346`) and writes one new version. The existing whole-profile
`PUT` stays for the seed and for scripts.

#### Guide history

- `GET /api/channels/:ref/guide/versions` — **new**:
  `{ version: number; id: string; note: string | null; createdBy: string | null; createdAt: string; pinnedProjects: number }[]`.
- `GET /api/channels/:ref/guide?version=N` — exists without the parameter; **add** it.

### 4.4 Route summary

| Route | State |
|---|---|
| `GET /api/channels` | exists; add `internal`, `tagline`, `iconUrl`, `?all` |
| `POST /api/channels` | exists |
| `GET /api/channels/:ref` | **new** |
| `PUT /api/channels/:ref/status` | **new** |
| `GET /api/channels/:ref/guide` | exists; add `?version` |
| `GET /api/channels/:ref/guide/versions` | **new** |
| `POST /api/channels/:ref/guide/rules` | exists |
| `DELETE /api/channels/:ref/guide/rules/:ruleId` | **new** |
| `PUT /api/channels/:ref/guide/script-style` | exists |
| `PUT /api/channels/:ref/guide/anchors` | **new** (service function exists) |
| `PUT /api/channels/:ref/profile` | exists |
| `PATCH /api/channels/:ref/profile` | **new** |
| `GET /api/channels/:ref/brand` | **new** (reader exists) |
| `GET /api/media/:id` | exists; change to serve brand-registered VECTOR and FONT |
| `GET /api/channels/:ref/look` | **new** |
| `POST /api/channels/:ref/look/adopt` | **new** |
| `GET/POST /api/animation/look-bench`, `…/:runId`, `…/files/*`, `…/cancel` | on the look-bench branch, not merged |
| `GET /api/channels/:ref/cast` | exists; add filter and fields |
| `PATCH /api/cast/:kind/:id`, `DELETE /api/cast/characters/:id` | **new** |
| `GET /api/channels/:ref/voice` | **new** |
| `PUT /api/channels/:ref/voice` | **new** (`PUT …/autonomy` can already set it) |
| `POST /api/channels/:ref/voice/sample`, `GET …/voice/sample/audio` | **new** |
| `GET /api/voice/voices/:id/preview` | **new** |
| `GET /api/voice/audio/:id` | exists |
| `GET /api/voice/profiles/:id`, `GET /api/visual/profiles/:id` | exist; add `usedByChannels` |
| `GET /api/channels/:ref/budget` | **new** |
| `PUT /api/channels/:ref/autonomy` | exists |
| `PUT /api/channels/:ref/length` | exists |
| `GET /api/channels/:ref/connection`, `DELETE …/connection`, the connect link | exist |
| `GET /api/publications` | exists; add `?channel` |
| `GET /api/channels/:ref/review-notes`, `GET /api/music/tracks?channel=` | exist |

### 4.5 Locks and safety

- **Locked profile paths** for a channel whose registry holds an approved brand set, refused by `PATCH …/profile`:
  `brand.*`, `identity.tagline`, `identity.presenter`, `visual.render.palette`, `visual.render.fonts`,
  `thumbnail.background`, `thumbnail.textFill`, `thumbnail.textStroke`, `thumbnail.accent`, `thumbnail.fontFamily`.
  The hub returns the list (`ChannelHubView.locks`) so the page draws padlocks from data, not from its own table.
- **Brand files** have no write route at all in this design. A new brand set version is a separate, later package (P11)
  where every new file starts as `awaiting-owner` and only the owner's click approves it.
- **No copying between channels.** `setStyleAnchors` and the profile's reference checks already refuse another channel's
  asset (`service.ts:230`, `:287`). The new-channel form (P10) must never offer another channel's brand assets, presenter
  or cast.
- **Serving SVG.** Only brand-registered files, which come from the image. If owner uploads arrive later (P11), an
  uploaded SVG must pass `vectorProblem` (`mascot-rig.ts:197`) and a script and external-reference check before it is
  stored.
- **Paid actions** (look test, voice sample) go through the provider ledger with a cap in the request, as the look
  bench already does (`bench.ts:44-46` on its branch). A MOCK provider's result is labelled MOCK in the view
  (`mock` fields above).

## 5. Proposals

Sizes: S is up to a day, M is two to four days, L is a week or more. All migrations are additive; only P7 might need one,
and its recommended form needs none.

| # | Proposal | Files it would touch | Size | Depends on |
|---|---|---|---|---|
| P1 | **Show the brand.** Serve brand-registered VECTOR and FONT assets; add `GET /api/channels/:ref/brand`; keep the approval record in the reader; draw the Identity section (logos through outlined twins, master, expressions, poses, views, mouths by expression, palette, fonts, tagline, approval per file). Fixes the broken presenter card as a side effect. | `apps/api/src/routes/animation.ts` (`:55`, `:391-401`, new route); `modules/channel/src/brand.ts` (richer view, drift); new `packages/core/src/contracts/channel-hub.ts` (view types; avoids the stream-owned contract files) and `packages/core/src/index.ts`; `apps/web/src/api.ts`; new `apps/web/src/components/brand.tsx`; `apps/web/src/pages/ChannelPage.tsx`; tests: `apps/api/src/routes/animation.int.test.ts` (a brand VECTOR is served, another VECTOR and narration stay 404), a brand view test in `modules/channel/src` | M | Nothing |
| P2 | **Hub shell and readiness.** `GET /api/channels/:ref`; split the page into linked sections with the chip row; the readiness line; channel cards with icon and tagline. | new `apps/api/src/routes/channels.ts` (new routes only; existing ones stay where they are); `apps/api/src/app.ts` (register); `apps/web/src/main.tsx` (`/channels/:ref/:section?`); `apps/web/src/pages/ChannelPage.tsx` → `apps/web/src/pages/channel/*.tsx`; `ChannelsPage.tsx`; `api.ts`; `contracts/channel-hub.ts` | M | P1. Small merge with A7 in `api.ts` and `main.tsx` |
| P3 | **Section edits.** `PATCH /api/channels/:ref/profile` with base version, locks and per-path errors; forms for Format, Budget, Publishing defaults, Narrative and identity text. | `modules/animation/src/channel/service.ts` (`patchChannelProfile`; A4 and LB also edit this file: rebase after they merge); `packages/core/src/contracts/channel.ts` (input type); `routes/channels.ts`; web section files | M | P2; A4 and LB merged |
| P4 | **Voice on the hub.** `GET` and `PUT /api/channels/:ref/voice`; show and choose the voice; `usedByChannels` on both profile pages; play the newest real take when one exists. | `routes/channels.ts`; `modules/voice/src/views.ts`; `modules/storyboard/src/views.ts`; `packages/core/src/contracts/voice.ts` and `visual-profile.ts` (one field each); web voice section; `VoiceProfilesPage.tsx`, `VisualProfilesPage.tsx` | S | P2 |
| P5 | **Voice sample.** The provider-preview proxy (free) and the owner-confirmed channel sample (paid, capped, in the ledger, MOCK labelled). | `apps/api/src/routes/voice.ts`; `routes/channels.ts`; `modules/voice/src/service.ts` (a sample outside a project); web voice section | M | P4; open question 2 |
| P6 | **Look section and anchor approval.** `GET /api/channels/:ref/look`; `PUT …/guide/anchors`; the look-test panel (run with a cap, contact sheet, scores against the bar, the silent video, candidates); `POST …/look/adopt` for SW-016. | `routes/channels.ts`; `modules/animation/src/channel/service.ts` (adopt: import then set); `modules/animation/src/index.ts`; web look section; `docs/DECISIONS.md` (SW-016 when the owner decides) | M | P2; the look-bench branch merged and one live run made |
| P7 | **Channel list hygiene.** Mark bench channels `internal` (from the bench's own exported slugs, so no migration) and hide them and archived channels by default in the list and in both channel pickers; `PUT /api/channels/:ref/status` with Pause, Resume and Archive. | `apps/api/src/routes/animation.ts` (`:222-225`); `routes/channels.ts`; `modules/animation/src/index.ts` (export the bench slugs); `ChannelsPage.tsx`; `components/animation.tsx`; `ProjectsPage.tsx` | S | The look-bench branch merged. Pairs with the fold of the old channel (SW-015) |
| P8 | **Cast management.** Filter and richer fields on the cast route; approve and retire; the presenter card as locked and linked to Identity. | `apps/api/src/routes/animation.ts` (`:286-319`); `modules/animation/src/cast/service.ts` (status change; LB also edits this file); web cast section | S-M | P2; LB merged |
| P9 | **Guide history.** Version list with notes and who made each, a plain "what changed" between two versions, and how many videos sit on each. | `routes/channels.ts`; `modules/animation/src/channel/service.ts` (read only); web Overview | S | P2 |
| P10 | **New-channel form.** Replace the JSON box with a stepped form (identity, format, look, voice, budget, publishing) that starts from neutral blanks, never from another channel, and posts the same `CreateChannelInput`. | `ChannelsPage.tsx` → `apps/web/src/pages/channel/NewChannel.tsx`; `apps/web/src/channel-template.ts` (neutral template) and its test; no API change | M | P3 (shares the section forms) |
| P11 | **Brand sets for any channel.** A manifest per set (`brand/<slug>/brand.json` or an upload), one generic `registerBrandSet`, upload of SVG, PNG and font files as `awaiting-owner`, an approve action that records the owner and the date, set versions. Say What?'s seed becomes its first caller with its tests unchanged. | `modules/channel/src/brand.ts`; new `modules/channel/src/brand-set.ts`; `modules/channel/src/channels/say-what.ts` (list moves to a manifest; values unchanged); `modules/animation/src/channel/say-what-seed.ts`; `routes/channels.ts` (upload, approve); web Identity; `Dockerfile` (copy by manifest) | L | P1. Needed only when a second branded channel is planned |
| P12 | **Budget view.** `GET /api/channels/:ref/budget`: caps with their source, spend by the channel's videos, and an honest "not attributed" note. | `routes/channels.ts`; `modules/judge/src/budget.ts` (a channel-level read); web budget section | S | P2. Full per-channel spend waits for KI-63 and KI-64 |
| P13 | **Writing rules reach the writer; rules can be removed.** Pass the channel's writing rules into the story and script prompts; `DELETE …/guide/rules/:ruleId`; show the script style's full directions. | `modules/script/src/prompts.ts` and `rules.ts` (stream A's files); `modules/story/src` prompts; `modules/animation/src/channel/service.ts`; `routes/channels.ts`; web writing section; prompt snapshot tests | M | First confirm the finding in 1.7 by reading the send-back path. Changes prompts, so golden files must be reviewed |
| P14 | **Composed presenter preview.** Each expression drawn with each mouth state, and each pose, built on the server with the rig's own parser so the preview is what a render draws. | new `apps/api/src/routes/presenter-preview.ts` or a function in `packages/render` (`mascot-rig.ts` has the parser; a serialiser is needed); web Identity | M | P1. Nice to have |

Suggested order: P1 now (it answers the owner's direct complaint), then P2 with P7 and P4, then P3, P6 (once the look test
has run), P8, P9, P12, then P5, P10, P13. P11 and P14 when a second branded channel or a richer preview is wanted.

## 6. What I could not verify

- Whether a browser draws every brand SVG correctly through `<img>` under the dashboard's CSP. I checked the files (no
  scripts, external links or inline styles; three files with live text) but did not open them in a browser.
- Whether the Judge's send-back passes a channel's writing rules to the writer (1.7). I checked only that the script and
  story modules do not read the guide's rules themselves.
- The look-bench routes as deployed. They are read from the unmerged branch; production answers 404 today.
- Per-channel spend. The ledger has a project link; I did not check how many calls have none beyond what KI-64 says.
- The sizes in section 5 are estimates from reading the code, not from a spike.

## 7. Open questions for the owner or the designer

1. **Tagline and presenter wording.** The design locks the tagline and the presenter's described look with the brand.
   Is that right, or should the owner be able to reword the tagline from the dashboard?
2. **Voice sample.** Is a paid sample on a tap acceptable (a few cents, confirmed each time), or should the hub only
   replay real takes and the provider's stock clip?
3. **The old channel.** After the fold, should `history-economics` be archived and hidden? Its cast library is the
   cut-out cartoon look and should stay with it, not move to Say What?.
4. **The reference board.** Should the owner's white-screen brand board and the review sheets be viewable in the hub?
   They are 7 MB and are not in the image today; showing them means registering them as reference files.
5. **Internal channels.** Is deriving `internal` from the bench's own slugs enough, or is a `kind` column wanted now
   (an additive migration in stream A's package)?
6. **Anchor approval.** When the look test's candidates are good, is one tap on "Use these as Say What?'s style anchors"
   the right form for SW-016, or does the owner want to review them outside the dashboard first?
