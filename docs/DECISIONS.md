# Decisions

This is the log of significant decisions for the Say What? build mandate (mandate
§2, §17). New entries go at the end and are never edited. A changed decision
gets a new entry that names the one it replaces.

Earlier decisions stay where they are:
- **D1–D119** (milestone 1 through Storyboard Engine V1): [ARCHITECTURE.md §20](ARCHITECTURE.md#20-decisions).
- **A1–A14 and Revisions 1–4** (animation): [ANIMATION_ENGINE.md](ANIMATION_ENGINE.md).
- **The studio** (agent teams, gates, autonomy levels): [STUDIO_PLAN.md](STUDIO_PLAN.md).

Plan: [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md). State: [STATUS.md](STATUS.md).

---

## SW-001: Extend, don't rewrite

- **Date:** 2026-12-03
- **Decision:** We keep and extend these parts for channels and anthology
  episodes:
  - the Postgres job queue and runner;
  - the project status machine;
  - the research engine;
  - the story, script, voice and storyboard engines;
  - the Remotion + FFmpeg render path (ANIMATION_RENDER, `packages/render`).
- **Why:**
  - Mandate §3 forbids a rewrite without a specific reason.
  - The Stage 1 audit found these parts working, with file evidence. Typecheck
    passes, and unit (1786) and integration (276) tests pass.
  - The gaps are missing layers (channel profile, episode, independent QA)
    and creative policy hard-coded for the first channel. The foundations
    are not broken.
- **Alternatives considered:**
  - A separate pipeline built only for Say What?.
  - Swapping the queue for BullMQ (designed, never built).
  - A new render manifest instead of extending RenderSpec v2.
- **Consequences:**
  - Say What? inherits the evidence rules, versioning and cost ledger as
    they are.
  - The main work is turning hard-coded policy into parameters. Snapshot
    tests keep History & Economics output unchanged.
  - The legacy dead paths must be reconnected or removed (Stage 5): the mock
    EDIT/RENDER/QA/PUBLISH stages and the Render, Timeline and QaReport
    tables.

## SW-002: Channel configuration is the versioned style guide, extended

- **Date:** 2026-12-03
- **Decision:** A channel's configuration is the existing immutable,
  versioned channel style guide, extended with profile sections in one JSON
  column:
  - identity;
  - editorial, with formats and commissioning;
  - narrative, voice and visual;
  - brand and thumbnail;
  - production, quality and publishing.

  Each project pins its guide version. Every reader resolves it through one
  resolver, `@docengine/channel`. The defaults reproduce History & Economics
  exactly.
- **Why:**
  - The guide already has immutable versions and strict parsing
    (`schema.prisma:2417-2450`; `modules/animation/src/channel/service.ts:100-108`).
  - Five places each read the newest guide on their own, so a guide edit
    changes work in progress. One resolver ends that.
  - The resolver needs its own package. Story, voice and storyboard are
    dependencies of `@docengine/animation`, and script is a dev dependency
    (`modules/animation/package.json:16-30`), so they cannot import from it.
  - One JSON column keeps the migration additive.
- **Alternatives considered:**
  - A table per profile section (more joins, more versions to pin).
  - A column per section, as the audit suggested.
  - Config files generated from `docs/channels/SAY_WHAT.md` (no
    per-production versions, no admin API).
- **Consequences:**
  - Sections are validated by zod.
  - Editing a section writes a new guide version.
  - Productions in flight keep their pinned version until a person adopts
    the new one.
  - History & Economics becomes a regression target.
  - **Status: IN PROGRESS** on branch `saywhat/stage2`, not merged.

## SW-003: The story is a project, and an episode composes stories

- **Date:** 2026-12-03
- **Decision:** Each story is one Project. It runs the existing chain
  (research → story → script → voice → storyboard → render) at 4–7 minutes.
  A new Episode, with EpisodeSegment rows, composes approved story projects
  and the connective segments: cold open, introduction, transitions and
  conclusion. The approved story is the reusable catalogue unit.
  Compilations come later.
- **Why:**
  - Every stage already works per project, so reuse keeps the evidence
    boundaries and versions.
  - Mandate §12 makes the approved story the reusable unit.
  - The 8-minute floor applies only to targets of 8 minutes or more
    (`packages/core/src/story.ts:150-156`).
  - A 4–7 minute script stays inside the measured writer envelope. A single
    25–36 minute script would near the 128k-token output cap
    (`modules/script/src/config.ts:38-47`).
- **Alternatives considered:**
  - One project per episode with five dossiers: every stage would need many
    dossiers, one very large script call and one multi-hour render.
  - Stories as sub-objects of a project: every stage would need a rewrite.
- **Consequences:**
  - Story projects need their own end state, so they are not rendered,
    packaged and sent to Gate 2 one by one.
  - The episode budget sums the member projects' ledger rows.
  - The connective script cites claim keys namespaced per story.
  - At L1, each story is a Gate 1 decision until ideas are grouped by
    episode.

## SW-004: Themed anthologies

- **Date:** 2026-12-03
- **Decision:** Each episode is five stories (six allowed) under one theme.
  Commissioning picks the theme first, then the stories. The generic
  "15 CRAZY STORIES" packaging stays banned.
- **Why:**
  - The production thumbnail examples in the brand pack are themed ("5
    Experiments That Went Horribly Wrong").
  - Cohesion is one of the mandate's episode criteria (§7).
  - A theme gives the cold open, transitions and conclusion something to tie
    together.
- **Alternatives considered:**
  - An unthemed mix of stories: weaker cohesion and generic packaging.
  - Single-story long films: against the §5 flagship format.
- **Consequences:**
  - The variety rule still applies inside a theme (era, geography, tone).
  - A theme narrows the idea pool, so the rejection ledger and the guard
    against resurfacing rejected ideas matter more.
  - `docs/channels/SAY_WHAT.md` §2 does not say "themed" yet and needs
    updating to match.

## SW-005: Honest-curiosity packaging ("clickbait the video pays off")

- **Date:** 2026-12-03
- **Decision:** Titles and thumbnails aim for a high click-through rate.
  They stay within the mandate's hard failure on exaggeration. The Judge
  checks every title word and every thumbnail element against the approved
  claims.
- **Why:**
  - High CTR is a priority of the owner.
  - Mandate §7 makes "the title would need exaggeration" a hard failure.
  - Mandate §6 rules out generic packaging.
- **Alternatives considered:**
  - Plain descriptive titles (lower CTR).
  - Unconstrained CTR optimisation (breaks §7).
- **Consequences:**
  - This needs a PACKAGING gate and a title-exaggeration check (gaps
    `packaging-brand-variants-and-qa` and `title-exaggeration-check`).
    Neither exists today.
  - `SAY_WHAT.md` §8 already describes the check as if it existed (KI-96).

## SW-006: The mascot comes only from the canonical vector master

- **Date:** 2026-12-03
- **Decision:** The mascot is drawn only from the canonical SVG master. It is
  never generated by an image model. Stills come from rasterising the SVG.
  Motion comes from a React SVG rig in Remotion (expressions, and lip-flap
  from the narration's word timings).
- **Why:**
  - Mandate §6 forbids recreating the mascot from prompts.
  - Negative prompts are dropped at CFG 1
    (`packages/providers/src/runware/runware.ts:14-16`), so prompting cannot
    prevent drift.
  - The edge flood-fill key-out would eat the white screen
    (`packages/providers/src/vision/keyout.ts`).
  - Word timings and talk spans are already in the render spec.
- **Alternatives considered:**
  - Image-model generation with reference images (drift).
  - Raster sprite sheets per pose (no lip-flap).
  - A 3D rig (cost and complexity; against §18's priorities).
- **Consequences:**
  - The cast library must be able to import characters, not only generate
    them (gap `canonical-mascot-import`).
  - A regression test compares each rendered expression with the approved
    references.
  - Asset QA should reject generated look-alikes.
  - The owner approved the master and its derived set on 2026-12-03
    (SW-013).

## SW-007: Brand fonts vendored under the OFL

- **Date:** 2026-12-03
- **Decision:** Bebas Neue and Montserrat (SIL OFL 1.1) are vendored in the
  repository with their licence files. They are installed in the Docker
  image and loaded in Remotion.
- **Why:**
  - They are the brand typefaces (`SAY_WHAT.md` §7).
  - The image has only DejaVu fonts (`Dockerfile:48`).
  - librsvg and Chromium substitute missing fonts without an error.
- **Alternatives considered:**
  - Fetching web fonts at render time (a network dependency inside the
    render).
  - Distribution font packages (versions vary).
- **Consequences:**
  - The OFL text ships with the fonts.
  - A startup check confirms that each registered family is installed.
  - Thumbnail text uses the same files.

## SW-008: Nothing is narrated for Say What? until the approved voice is set

- **Date:** 2026-12-03
- **Decision:** Say What?'s voice profile sets `requireExplicit`. Until the
  owner's approved ElevenLabs voice is bound to the channel, every narration
  for the channel is refused. It never falls back to the library default or
  to `ELEVENLABS_VOICE_ID`.
- **Why:**
  - `SAY_WHAT.md` §6 requires it.
  - Today voice resolution falls back to the global default
    (`modules/voice/src/profiles.ts:188-214, 292-297`), and only the
    autopilot reads the channel's voice
    (`modules/judge/src/autopilot.ts:400-405`).
  - Narrating in the wrong voice wastes credits and contaminates the
    channel's identity (§4).
- **Alternatives considered:**
  - Narrating with a placeholder voice and narrating again later: the
    spend is doubled, and the wrong voice could ship.
  - Auditioning voices: mandate §9 rules out repeated auditions.
- **Consequences:**
  - Real Say What? production stops at SCRIPT_APPROVED until the owner
    supplies the voice.
  - Until then, the storyboard and render can be exercised only on mock
    narration.
- **Update (2026-12-03):** the owner chose the voice (SW-011). The rule
  stays: the library default and `ELEVENLABS_VOICE_ID` are the same voice,
  but they carry History & Economics' delivery settings, so Say What? still
  narrates only through its own bound family.

## SW-009: Render each story as a segment, then assemble with FFmpeg

- **Date:** 2026-12-03
- **Decision:** Each story and each connective segment is its own render.
  The renders are joined with FFmpeg (concat, stream copy), followed by one
  final mix and loudness pass. The episode is not rendered as one 25–36
  minute Remotion pass.
- **Why:**
  - The only measured rate is about 7 fps (4 vCPU, depth shaders;
    `docs/ANIMATION_ENGINE.md:80`). At that rate one pass takes about
    1.8–2.6 h, and about 5 h when the look judge forces a re-stage. These
    are estimates.
  - The checkpoint is the whole pass (`modules/animation/src/stage/job.ts:581-615`),
    so a deploy restarts the render at frame 0.
  - Per-story renders give natural chunks, resume, and re-rendering of one
    story on its own.
- **Alternatives considered:**
  - Frame-range chunks of one spec inside one job (the audit's
    `chunked-resumable-render`).
  - A dedicated render worker running a single pass (still no resume).
- **Consequences:**
  - Every segment must use identical encoder settings.
  - A transition across a segment boundary is rendered inside a segment.
  - Chapters come from segment offsets.
  - Throughput on the production instance must be measured first (gap
    `measure-render-throughput`).

## SW-010: Delivery through parallel agent workflows with independent review

- **Date:** 2026-12-03
- **Decision:** Work is delivered through parallel agent workflows, and each
  change is reviewed independently. When the account's usage limit is the
  binding constraint, heavy judge panels are trimmed to fewer reviewers;
  review is never skipped.
- **Why:**
  - Speed under the mandate's autonomy (§2), with checking kept separate
    from making (the spirit of §11).
  - Usage limits are real.
- **Alternatives considered:**
  - One sequential agent (slow).
  - Full judge panels every time (stalls at the usage limit).
- **Consequences:**
  - Parallel branches touch shared files, so each branch states its scope.
    For example, ARCHITECTURE.md is being changed on another branch.
  - A review that was lighter than usual is noted in its commit or in
    STATUS.

## SW-011: Say What? is narrated by Jarnathan, through its own voice profile family

- **Date:** 2026-12-03
- **Decision:**
  - The narrator is the ElevenLabs voice "Jarnathan – Confident and
    Versatile" (`c6SfcYrb2t09NHXiT80T`), as the owner chose.
  - History & Economics uses the same voice: it is in its default family,
    "House Documentary — Expressive", and is also the global default.
  - Say What? gets its own versioned voice profile family, bound through
    `Channel.voiceProfileFamilyId` (D125).
  - `requireExplicit` (SW-008) stays on.
- **Why:**
  - The owner named the voice.
  - With a separate family, Say What?'s delivery (stability, style, pace,
    pronunciation) can be tuned for a conversational presenter without
    changing History & Economics' narration.
  - Each channel's pinned productions stay reproducible.
- **Alternatives considered:**
  - Pointing Say What? at History & Economics' family: any tuning would
    change both channels at once.
- **Consequences:**
  - The Stage 3 seed creates the family (version 1) with this voice and the
    delivery in `SAY_WHAT.md` §6, then binds it to the channel.
  - Until the seed runs, SW-008 still refuses narration for the channel.
  - The two channels share a timbre. Their identity has to come from
    delivery, writing and visuals.

## SW-012: The first live episode is a three-story pilot; an episode carries its own story count

- **Date:** 2026-12-03
- **Decision:**
  - The owner chose Option B: the first live Say What? episode has three
    stories. Five-story episodes, the flagship format, follow it.
  - An episode stores its own story count (3 up to the format's maximum)
    when it is pitched. Its runtime window and its cap scale from the
    format's five-story figures by `n / 5` (design §5.7). For the pilot that
    is 15–21.5 minutes and a cap of about $66 (US dollars).
- **Why:**
  - The first run of a new pipeline finds problems. A pilot finds them for
    about $45 instead of about $76.
  - Its measured costs and runtimes set the caps for full episodes.
  - The pilot and full episodes share all code, so nothing is built twice.
- **Alternatives considered:**
  - A full five-story episode first (Option A): about $69–76 expected,
    with a $110 cap.
  - A separate "pilot format": it would duplicate the anthology's
    configuration.
- **Consequences:**
  - The owner read the estimates as Australian dollars, but every
    provider bills in US dollars. The owner then confirmed the AUD
    equivalent (about A$65 expected, cap about A$95) on 2026-12-03.
  - The scheduler never pitches a pilot by itself. A pilot is always
    requested.

## SW-013: The vector brand set is the approved Say What? identity

- **Date:** 2026-12-03
- **Decision:** The owner approved `brand/say-what/` as the canonical
  Say What? identity, with every approximation listed in `mascot/SPEC.md`
  §11 and `logo/SPEC_BRAND.md` §9. The set is the master, six expressions,
  three further views, five poses, the logos and the icons. In particular:
  - the front master's slight turn, which shows the side panel and vents;
  - the two cel-shade tokens `#F2AE00` and `#D4DEE8`;
  - the cheeky brand face (tilted brows) in the logos and icons;
  - the Montserrat Black Italic lettering, condensed and leaned;
  - the white sticker halo whenever the mascot sits on a near-black
    background.
- **Why:** The owner reviewed the full set against their brand board on a
  gallery page and said "Approved".
- **Consequences:**
  - Stage 3 can import the set: brand assets, the presenter rig and the
    thumbnail layouts.
  - Four small fixes found in validation still go ahead, because the
    approval did not depend on them:
    - the side view's vents sit on the wrong panel;
    - the backpack details lose their edge on near-black;
    - the shocked face sits a few units off centre;
    - the reading pose's book covers the question mark.
  - Changing a locked trait, the palette or the logo identity still needs
    the owner.

## SW-014: The talking mouths are approved; skeptical shows a short flat line between words

- **Date:** 2026-12-03
- **Decision:** The owner approved the 18 talking-mouth files in
  `brand/say-what/mascot/mouths/` and chose option (b) for the skeptical
  face. In the owner's words:

  > "Approved: option (b). Use a short, flat mouth line between words. During speech, animate the mouth in a restrained, natural way, with shapes appropriate to the audio where possible. The approved resting expressions must remain pixel-consistent with the canonical SVGs. Do not redesign the face or permanently add a mouth to expressions that currently have none. Treat talking animation as a temporary animation state layered over the approved character artwork."

- **The choice it answers:** the approved skeptical face has no mouth.
  While it talks, should the mouth (a) vanish between words, or (b) show a
  short flat line between words?
- **What it changes:**
  - One file. `skeptical_closed.svg` becomes a short flat ink line (16 u,
    round caps) from (490, 604) to (570, 604), the corners its half and
    open states share. The other 17 files are approved as drawn; only the
    approval wording in their descriptions changes.
  - The rig's mouth choice (`packages/render/src/mouth.ts`):
    - Rest wherever the narration is silent. Each face is then exactly as
      its canonical file draws it, so neutral and skeptical have no mouth.
      The talking states are swapped in only while the narration speaks.
    - Restrained talking. Half is the common state. Open comes only on
      clear peaks, for at most 200 ms. The mouth closes briefly between
      words, at pauses, and on m, b and p when the narration's character
      timings show them. Every state holds at least 100 ms. After 0.8 s of
      silence the face returns to rest.
    - With the narration's word and character timings, the shapes follow
      the words (`timedMouthLevels`). Without them, loudness alone decides
      (`mouthLevels`).
- **Why:**
  - The approved faces stay the approved art.
  - A face without a mouth gains one only as a temporary talking state.
  - The flat line reads as a closed mouth between words, where a mouth
    that vanished would blink out several times a second.
- **Consequences:**
  - Tests hold the rest to the approved art. Unit tests check that every
    expression's rest face is its file's `#face` and that skeptical's line
    never shows at rest. An integration test renders each face at rest at
    1080p and compares it with its canonical file drawn by the same browser.
  - The skeptical line also shows for a moment before the first word and
    after the last (the mouth forms and settles), and on m, b and p.
  - The Stage 3 seed registers the mouth files in the brand registry; their
    approval is recorded there.

---

## SW-015: "History & Economics" was Say What?'s placeholder name; its channel is folded into Say What?

- **Date:** 2026-12-04
- **Decision:** The owner said that "History & Economics" was only the
  placeholder name for Say What? at the very beginning. They chose to fold
  the old channel into Say What?:
  - pause it now;
  - later, move anything worth keeping under Say What?;
  - then retire the old channel.
- **Done on 2026-12-04:** the `history-economics` channel was set from L1
  to L0 on production, so it no longer generates ideas on its own. Its
  history stays.
- **What it holds** (production, 2026-12-04):
  - One project: Tulip Mania, the test film of the October live runs, in
    VOICE_REVIEW.
  - Five pitched ideas, all of them Say What?-shaped stories: the Hunt
    brothers' silver corner (1979), the Hanoi rat bounty (1902), the
    Poyais bonds (1822), the Kipper- und Wipperzeit coin crisis (1620s) and
    Diocletian's price edict (301). These become story candidates for Say
    What?'s pilot.
- **What it does not change:**
  - The code keeps the `history-economics` profile, guide and anchors.
    They are the single-film pipeline's original configuration, and the
    look bench and many tests use them. "Single films and History &
    Economics behave as before" in the work-package briefs protects that
    pipeline, which Say What?'s stories run on, not a separate brand.
  - The cap concern from the A4 review (raising the platform ceiling
    raises the old channel's cap too) is moot: there is no separate brand
    to protect.

---

## SW-017: The pilot's three stories: "fixes that backfired"

- **Date:** 2026-12-04
- **Decision:** The owner chose the pilot's three stories from the five
  ideas the old channel held (SW-015), under one theme, "fixes that
  backfired":
  - the Hanoi rat bounty (1902);
  - Diocletian's Edict on Maximum Prices (301 AD);
  - the Kipper- und Wipperzeit coin crisis (1620s).
- **How it is used:**
  - The pilot is pitched by hand with `stories: 3` and an owner's brief
    that names the theme and the three stories. The brief is a new field
    of the pitch request, added in a small package after A4 merges. Until
    then the pitch has no way to name stories.
  - Everything after the pitch works as designed: the resurfacing guard,
    Gate 1 (the owner approves the theme and the candidates), research,
    and the COMMISSION judge on each story's evidence. If one of the three
    fails its commission, the usual replacement rules apply (§3.7) with a
    candidate on the same theme, and the episode page shows it.
  - The other two ideas, the Hunt brothers' silver corner and the Poyais
    bonds, stay candidates for later episodes.
- **Numbering:** SW-016 is kept for the anchor candidates of the live look
  test, which the owner decides after that run.

## SW-018: A strike is the owner's to lift; only a new, dated source lifts a rejection

- **Date:** 2026-12-04
- **Decided by:** the technical lead, after the second independent review
  of the pitch and Gate 1 package (A4). The owner can change it.
- **What the review found:** the guard that stops a story coming back
  checked that a cited source exists, not that it is new. The pitch's own
  search returns a story's best-known pages, so citing any of them brought
  a rejected story back. A story the owner struck at Gate 1 could return in
  the very next pitch.
- **Decision:**
  - A story the owner struck at Gate 1 is never pitched again by the
    machine, whatever evidence a pitch names. Only the owner lifts a strike
    (a dashboard control, built with the owner controls).
  - Any other rejection that more research could resolve is lifted only by
    a source that a search finds, that is dated after the decision, and that
    the decision did not already have. The sources it already had are the
    decision's own and every source of the rejected story's research.
  - A date alone, with no source, never brings a story back.
  - Two themes count as the same theme reworded only when they also share
    their subject. "Rescues that went horribly wrong" is a different theme
    from "Experiments that went horribly wrong".
- **Also in the same package (A4b):** the owner's brief on a pitch
  (SW-017). The brief names stories to consider first. It never changes the
  rules: the guard, the search, the scoring and Gate 1 run as without it.
- **Why:** the owner's strike is an owner decision, and the system must not
  undo it. A rejection costs research money to revisit, so the evidence
  that reopens it must be real and new.

---

## SW-019: The dashboard is phone first, with one progress model, and a channel is data

Date: 2026-12-04. Decided by: the technical lead, on the owner's request of
the same day (fold the channels, show how far along each video is, run
production from the dashboard, show the brand, run several channels with
different styles at once).

- The design is [design/STUDIO_DASHBOARD_AND_CHANNELS.md](design/STUDIO_DASHBOARD_AND_CHANNELS.md),
  from eight audits kept beside it.
- Five tabs: Home (what needs me), Making (where everything is), Channels,
  Money, More.
- "Where is it and who has it" is one pure function in core, read by every
  page: sixteen entries in five phases and exactly one "waiting on" answer.
- A paused or archived channel is enforced by the server on every route
  that starts or spends. The dashboard never hides a button in place of a
  server check.
- Pausing or archiving a channel sets its autonomy to L0; bringing it back
  returns it at L0, and the owner raises the level on purpose.
- The fold of the old channel archives in place and banks its ideas.
  Nothing is deleted, and each step has an undo.
- The approved brand identity is read-only in the dashboard.
- Dashboard limits only tighten below the deployment's ceilings.
  Credentials stay in deployment configuration.
- Whatever makes one channel differ from another (voice, look, staging,
  writing, format, presenter, budget, cadence) is stored on the channel.

## SW-020: (withdrawn the same day) Painted panels for Say What?

Date: 2026-12-04. Decided by: the technical lead, from the first live look
test; **withdrawn** hours later by SW-021.

The lead read the failed look test as a staging problem and chose a
painted-panel mode for Say What?. The owner then showed the look they
want, and it is the cut-out cartoon. No painted-panel code was merged.

## SW-021: Say What?'s look is the cut-out cartoon of the owner's reference video

Date: 2026-12-04. Decided by: the owner ("the animation style we want to
use and keep using for Say What?"; "we need to change characters, setting
etc. per story based on when and where it was in history"; "this jovial
cartoon styling … matches up with our mascot and narrator extremely
well").

- The reference video is this system's own render of the old channel's
  test film: giant round heads, stick-thin limbs, dot eyes, rosy cheeks,
  flat colours, no shading, a wobbly black outline, with its explainer
  devices (maps with labels, thought bubbles, a balance scale, pops such as
  "?" and "!!", a "the legend says" banner, stamped documents, the sunburst
  card for a lone object, title cards).
- Say What? takes that look: its visual profile, its style wording, its
  storyboard family and its anchors. The cast and the places are drawn for
  each story's time and place, in the same hand.
- This replaces the "graphic novel" look Say What? was first configured
  with (dramatic light, cel shading, realistic proportions), which was the
  lead's reading of the brief and which failed the first live look test.
- The approved identity does not change: the logo, the mascot, the
  palette, the fonts, the tagline and the white-screen presenter design.
  The presenter is still drawn only from the vector master.
- SW-016 (the style anchors): Say What? adopts the cartoon look's approved
  anchor drawings, which are the owner's own (SW-015). If the live bench
  shows they pull every place towards the anchor's place, new anchors are
  painted in the same style and shown to the owner.
- It reaches production as a new guide version; version 1 is kept.

## SW-022: Gate 2 for an episode is one owner's word on one cut, and nothing is ever sent twice

Date: 2026-12-04. Decided by: the technical lead, after two independent
verifications of the episode publishing package (B6).

- The owner approves a named cut (`EpisodeApproveInput.cutId`). Exactly
  one approval record per publication pins the cut, the master's size and
  checksum, a thumbnail that passed the pays-off check, and the account.
  A master with no checksum on record cannot be approved.
- The upload checks the record again after downloading the master and
  before the first request to the platform: the decision, the account the
  channel is connected to now, the master's bytes, and its own claim on
  the row. Any mismatch fails it with nothing sent.
- Once the whole file is sent, any answer without a video id is
  unconfirmed: failed for the owner with a warning to look for a copy,
  never retried by itself. Once the platform has named a video, nothing
  sends it again, whatever fails afterwards.
- Uploading is the point of no return: withdrawing or rejecting an
  approved cut is refused while it uploads, once it is published, and
  when its video is already on the platform.
- Re-approving a cut whose earlier upload may have left a video needs the
  owner's explicit word that the channel holds no copy (`checkedNoCopy`).
  That word covers the earlier uploads only as they were when it was
  given.

## SW-023: The owner puts stories first at Gate 1; the Director commissions by that order

Date: 2026-12-04. Decided by: the technical lead, from the owner's
choice of the pilot's three stories (SW-017).

- At Gate 1 the owner may name, in order, the candidates to tell first
  (`EpisodeDecisionInput.first`, approve only, never a struck one). They
  take the lowest ranks in that order.
- The Director commissions the first stories by stored rank, never
  re-sorted by pitch score. Replacements and added stories also go by rank.
- The pilot is pitched by hand with the owner's brief, and the owner puts
  the rat bounty, Diocletian's edict and the Kipper- und Wipperzeit first.

## SW-024: The narrator is on screen most of the time

Date: 2026-12-04. Decided by: the owner.

- Say What?'s narrator is the retro-TV mascot presenter, and the owner wants
  him on screen for most of every video, talking with his animated mouth,
  not only in the intro, the transitions and the close.
- He is drawn from the approved vector files, never painted: the brand
  identity is unchanged. He steps aside only for shots that need the whole
  frame, and never covers a story character's face or the words on the
  picture.
- The design (coverage target, layouts, checks) is written before it is
  built; other channels keep their own presence setting.
- **Built** (PRES-6, 2026-12-05): Say What?'s profile has the narrator on
  screen with the defaults of SW-027 (`visual.narrator`: target 0.75, floor
  0.60, height 0.42, longest time away 15 s), so every story render of the
  channel draws him. The seed gives him once, as a new guide version, to a
  Say What? channel none of whose versions has had him: production's channel
  got him as guide v4 on the deploy of 2026-12-05 02:41 UTC (its deploy log:
  "Gave the channel its narrator on screen as guide v4"; it already had three
  versions), and a channel made from now on has him from its version 1.
  The earlier versions are kept, so a project pinned to one renders without
  him.

## SW-025: Small drawing defects are caught and cleaned automatically

Date: 2026-12-04. Decided by: the owner, after the second live look test
(a dancer drawn with two pupils in one eye).

- Every character and pose picture is checked for drawing defects (eyes,
  pupils, hands, limbs, doubled or merged features, text) as its own
  check, with an enlarged look at the face. A defect rejects the picture
  and it is painted again with the reason, within the existing bounds.
- A defect the look judge sees in a rendered frame is traced to its cast
  picture, which is painted again on the next run.

## SW-026: History & Economics is folded into Say What?

Date: 2026-12-04. Decided by: the owner ("Yes fold them").

- On production, History & Economics is archived, folded into Say What?
  (SW-015), and its Tulip Mania film is archived. Nothing was deleted: the
  rows stay readable and both can be brought back.

## SW-027: The narrator's on-screen defaults

Date: 2026-12-04. Decided by: the technical lead. The design of the
narrator on screen (PRES, after SW-024) put nine questions to the owner.
The lead adopted every recommendation as the default, so the build does not
wait. The owner may change any of them later.

- Corner and size: bottom-left, the figure 0.42 of the frame height, facing
  into the picture and never mirrored.
- How much: a target of 75% of each story, with a 60% floor.
- The climax: he steps aside so the reveal plays full frame, then returns
  with the shocked reaction.
- Somber stories: the thinking face is his rest face, never the grin.
- Gestures: at most one pose change per shot, at least 6 s apart.
- The stage: story figures are kept entirely clear of him (x ≥ 0.27).
- The cold open: re-rendered with the corner narrator speaking its lines.
- The longest time away: 15 s.
- Stories made before the switch-on: Say What? stories rendered before it
  and not yet published are rendered again (CPU only).
- The height, the target, the floor and the longest time away are values of
  the channel's profile, so the owner can change them without new code.
- For comparison, today he is on screen 0% of a single film and about 8% of
  an anthology episode.

## SW-028: One start-to-finish path; Start is the go-ahead; nothing starts on its own before the pilot

Date: 2026-12-04. Decided by: the owner ("1 yes 2 sure 3 sure for now"),
on the journey design (phone mockups) and its three questions.

- The dashboard gives each video one path: New video, the video's own page
  (six plain steps, a lane per story, one "now" sentence, the cost against
  its cap), one card when it needs the owner, then Watch and approve. The
  sixteen steps and the stage pages stay one tap away ("All the details").
  It is built as packages V1 to V7, which reorder dashboard wave 2.
- Picking the stories and tapping Start is the Gate 1 go-ahead. A card
  asks again only if a check drops or swaps a story.
- Nothing starts on its own until the pilot is published: no automatic
  pitching, even at L1 (`EPISODES_AUTOPITCH` stays off); suggestions appear
  only when the owner opens New video. To be decided again after the pilot.
- Approve for the pilot sends it out private on the proposed date. From
  episode 2, Approve means public at the proposed time. "For now": the owner
  may revisit it.
- How it is enforced (the lead, 2026-12-05, A5b3's fix round): the pilot is
  the channel's first episode to be published (no other episode of the
  channel has a published upload). Its Approve uploads it private, whatever
  the card sends, with no public date set on the platform, so it never goes
  public by itself; the owner makes it public on the platform when ready.
  From the channel's second episode the card's choice goes through.

## SW-029: The owner gives a topic; the studio suggests the stories, as many as asked, and more on request

Date: 2026-12-05. Decided by: the owner ("I should be able to put a general
topic then the research agent / ideas goes and researches stories to fit in
that niche, however many I say to suggest, and then I can pick from those. I
don't want to have to come up with the concept / story for every story /
episode").

- New video leads with the topic. Naming exact stories stays possible but is
  never required.
- The owner says how many stories to suggest: from the episode's story count
  to 12 (8 when not said). Each suggestion is checked as real and screened as
  before; a pitch of 8 costs about $0.35, of 12 about $0.43.
- While picking, the owner can ask for more ("Suggest more": 1 to 8 more, an
  optional note to steer, at most 3 asks per episode, about $0.15 to $0.35
  each). The new suggestions join the list after the earlier ones. Start waits
  while an ask is being answered.
- Built as PITCH-1 (the count, the ask, POST /api/episodes/:id/suggest) and V3
  (the New video sheet and the episode page).

## SW-030: Subtle sound effects

Date: 2026-12-05. Decided by: the owner ("I think sound effects are
extremely important, just very small things like ambient noise, typewriter
noises, doors, footsteps etc. It should not be overwhelming at all, it should
just simply be a background addition that you wouldn't notice until it's not
there."), with the technical lead's defaults (SFX-1).

- Every Say What? story gets an ambience bed for each place (a market's
  murmur, a quiet counting-house, rain on a window, a harbour) and a few spot
  effects on the actions on screen (a door, footsteps, a typewriter, coins,
  paper, a bell, a gavel), at most 4 a minute. The choreographer plans them
  with each scene's action.
- The levels: the ambience 30 dB below the voice under speech and 18 dB
  below it between speech; a spot effect 20 dB below the voice; never above
  the music; beds fade over 300 to 800 ms; nothing over the narrator's first
  2.5 s of a section. A mix more than 2 dB short of a target fails the
  render's `sfx-levels` check. The numbers are the channel profile's
  (`sfx`), so the owner can change them without new code; a channel without
  them has no sound effects.
- The sounds are generated by the voice provider's sound-effects endpoint
  (the narration's account; its paid plans include commercial use): about
  $0.25 for a five-minute story, plus about $0.13 of planning; about $5 of
  sounds and $2.60 of planning a month at four five-story episodes. Each
  render generates its own sounds (reused within that video only) until the
  owner confirms that keeping them for other videos is within the provider's
  terms (KNOWN_ISSUES KI-322); then `SFX_REUSE_ACROSS_VIDEOS=true` keeps each
  sound once for every later video, and the monthly cost falls as that
  library fills. A story whose sounds cannot be made renders without them
  and says so.
- The design: [SOUND_EFFECTS.md](design/SOUND_EFFECTS.md).
- **Built** (SFX-1, 2026-12-05): Say What?'s profile has `sfx` with these
  numbers, so every story render of the channel plans, makes and mixes them.
  The seed gives them once, as a new guide version, to a Say What? channel
  none of whose versions has had them: production's channel (at guide v4,
  the narrator's) gets them as guide v5 on its next deploy (the deploy log
  says "Gave the channel its sound effects as guide v5"), and a channel made
  from now on has them from its version 1. The earlier versions are kept, so
  a project pinned to one renders without them until it is moved to v5.
  Known issues: KI-320 to KI-329.
- **Amended** (SOUND-2, 2026-12-06): "a little more flair". Say What?'s
  guide v7: louder beds and spots, every spot moved into the narrator's
  pauses, a whoosh on every cut, a thump on every punch-in, a pop where a
  prop appears (design: SOUND_EFFECTS.md, "Flair").
- **Amended** (SOUND-3, 2026-12-06): the owner, on the flair: "they don't
  have to take up the whole audio space yanno like it can be behind the
  talking aslong as it's not to loud and we need to make sure they make
  sense and fit the script and story right now the two soundeggefts I head
  kinda just sounded like a smack on a table when it talked about chalk and
  then I don't really know what the last sound effects was". So, for every
  channel with sound effects:
  - Each spot effect carries its `cue` (the words it illustrates, or the
    on-screen action). The planner keeps it only if the cue is in its
    shot's words or what the shot shows, and drops the rest with a note in
    the render's summary. The choreographer is asked only for what the
    narration names or the shot shows, nothing abstract, specific beats
    generic, when in doubt nothing (prompt version `sfx-2`).
  - A whoosh only on a cut to a new place, or into a move in time (a
    TRANSITION beat). An impact only on the stressed reveal (a REVEAL or
    TURN beat's shortest sentence). No pops, no pause-filling. Never two
    within 2 s, at most 6 a minute, as a ceiling: none when the words have
    nothing to hear.
  - Under the talking, quietly: a spot over the narrator's words 20 dB under
    the voice, one in a pause 16 dB, beds 26 dB under speech and 18 between
    (each within 2 dB, as heard: the spot effects play without the mixer's
    duck under the voice, the beds keep it, and every figure is measured
    after it; KI-420, fixed).
  - Say What?'s guide v7 is changed in place (the seed's one flair version,
    its note marking SW-030 and SOUND-3), not a v8. The Sample page gets a
    Sound preview: the newest sample mixed again with real sound effects
    and the channel's music, with the cue list, on a $0.50 cap.
  - Decided by the technical lead (SOUND-3) on the owner's words; the
    numbers inside the bands the lead set (18–22, 14–16, 24–28) are the
    builder's. Design: SOUND_EFFECTS.md, "Meaning and levels (SOUND-3)".
    Known issues: KI-420 to KI-425.

## SW-031: Scenes with people, no floating words, a living narrator

Date: 2026-12-05. Decided by: the owner, on the first real sample (the
Dancing Plague): "Some issues with the preview that need to get caught like
why is there just mostly empty images without characters or anything going
on and also the floating words. Also the little mascot needs some body
movement maybe because it seems a little weird being fully static." With the
technical lead's rules for each (SCENE-1).

- Every Say What? story shot shows at least one person of the story doing
  what the narration says, for most of the shot. An absence, a legend or a
  record is told through people (townsfolk staring at the shoes left at the
  shrine, a pamphlet seller telling the tale to a crowd, a clerk at a
  ledger), never by an empty set. The rule is in the storyboard's shot plan,
  the art director's cast and the choreographer's direction.
- No floating words: no pops, no banners, no words in a bubble. The
  choreographer's answer has no field for them and none is drawn from any
  answer. The captions carry the narration; the place and date of a story's
  first shot are said by the narration.
- A prop rests on the floor, the ground or a table top, or is held: never on
  a wall, a window sill or a shelf (the clog on the window ledge).
- The narrator moves while he is on screen: a breathing bob of a few
  pixels, a gentle sway, the antennae wobbling, a small nod on stressed
  words, a settle and a change of face (from his own expressions, by the
  line's mood) at sentence ends, a blink every few seconds. The master's
  art, colours and design never change, and he never leaves his corner or
  moves over the captions.
- His lips follow the words (the owner, on the same sample, through the
  technical lead: "on the first pass I felt like his lips weren't animated
  enough like they weren't lining up with the words much"). For Say What?'s
  narrator this replaces SW-014's restrained talking (half the common state,
  open only on the loudest peaks); SW-014's option (b), the skeptical face's
  flat line between words, and the approved art stay. With the same four
  states and art, the mouth opens on most syllables, closes between
  syllables and at every join between words, closes on every m, b and p,
  changes about 6 to 7 times a second and holds each state at least three
  frames (no flicker). It is timed to the narration as it is heard. Why it
  looked out of step, measured on a sample's own timing path with local
  speech: the mouth was given the words' times only (the takes' character
  times were never passed, so it closed on 24 to 34% of the heard m, b and
  p); a narration joined from MP3 takes is heard about 25 ms late (the
  encoder's and the decoder's priming, kept because the join drops the
  takes' headers), and the rig's one frame of lead came on top, so its cues
  showed about 58 ms early; and the half state held 61 to 64% of the
  talking frames, in runs of 9 to 10 frames, up to a second, so the mouth
  read as one held shape. Numbers: `brand/say-what/mascot/mouths/README.md`.
- He is bigger and a bit off the screen (the owner, same message: "also I
  feel like he could be bigger and a bit off the screen"). For Say What?
  this changes SW-027's size: the figure is 1.4 times SW-027's 0.42 of the
  frame height (his head about 248 px tall at 1080p, from 177), and the
  frame's edges cut him on purpose: the bottom 18% of his figure (lower legs
  and shoes) is below the frame and the left 10% (the side of his casing)
  past its left edge, so he leans in from the corner. His face, eyes, mouth
  and antennae stay whole on screen at every frame, his motion included.
  His reserved corner holds his figure and everything his art reaches (a
  held-out hand, the reading pose's question mark on a nod, the halo) plus
  the margin: it grows from x 0 to 0.177, y 0.525 to 1 of a 16:9 frame to
  x 0 to 0.242, y 0.450 to 1 (0.133 of the frame, from 0.084), so story
  figures are kept clear of him at x ≥ 0.33 (from 0.27) and the captions
  start right of x 0.242, where they can be at most 0.516 of the width wide
  (from 0.647). A channel without these settings is drawn as before.
- Code checks each render before it is rendered (`people`, `no-pops`,
  `props-grounded`): a shot that breaks a rule is re-staged once with the
  reason; one that still breaks it fails the render's checks. The look judge
  marks an empty scene and floating words down.
- Captions keep the script's punctuation and capitals and break at every
  sentence end and scene cut (every channel with word captions).
- The place and date stay with the narration: the lower third is a template
  of the presenter's own segments and of clips, not of a story's stage, and
  the narrator holds the bottom-left corner of every stage scene.
- What the task left open, decided by the builder: the people rule counts an
  actor on screen for at least half of a staged shot; a failing shot is
  re-staged once before the render (steps `precheck` to `precheck.4`, under
  the ceiling); a shot may get at most two GENERIC onlookers the story does
  not name; the surfaces a prop may rest on are filtered in code (the
  surfaces prompt is unchanged); "stressed words" are the narration's
  loud onsets (an open mouth after a quiet stretch, at most one a second),
  as the presenter's nods are, since the script's emphasis marks are not
  carried to the render; the lively mouth keeps SW-014's three-frame hold
  (two frames reached 8 changes a second but showed two-frame states), has
  no lead (the measured best: it closes on every heard m, b and p, 92% with
  one frame of lead) and moves its timings by the MP3's priming; a
  storyboard's render, whose narration does not carry the voice's
  character times yet, gets the lively rule on the words only.
- What the task left open on his size, decided by the builder: the bleed is
  0.1 of his figure's width to the left and 0.18 of its height below (in
  his presenting pose the cut lands at his shins and on the casing's side
  panel; the screen is never cut); on a 'slide' edge a bleeding narrator fades in and out in
  place over the slide's frames instead of sliding, since a slide takes his
  face across the frame's left edge; his lean to the left is capped at
  about 1° (from 1.9°) so his face keeps its margin from that edge; his
  larger corner reserves his art's measured reach (the poses reach master
  x 1037 where the figure box used for his size ends at 870), not the
  figure box alone, so his hand never reaches the captions; his corner is
  never wider than a quarter of the frame, or than his unframed corner
  where that is wider, so in a narrower frame he is scaled down to fit
  (about 1.09 times his height at 4:3, about 0.9 times in portrait, where
  his reserved width is the old one); the look judge is told he is drawn
  cut by the frame's edges on purpose, so it does not mark the crop down.
- **Built** (SCENE-1, 2026-12-05): the profile's `visual.staging`,
  `visual.narrator.motion`, `visual.narrator.mouth`, `visual.narrator.scale`
  and `visual.narrator.bleed`. The seed gives them once, as a new guide version,
  to a Say What? channel none of whose versions has had a staging:
  production's channel (at guide v5, the sound effects') gets them as guide
  v6 on its next deploy (the deploy log says "Gave the channel its scenes as
  guide v6"), and a channel made from now on has them from its version 1. A
  project pinned to an earlier version renders as it did until it is moved.
  Known issues: KI-350 to KI-359.

## SW-032: The pilot looks like the sample

Date: 2026-12-05. Decided by: the technical lead (SCENE-2), on SW-031's
known issues: an episode's stories, its cold open and its presenter are to
look and talk like the sample the owner approved.

- The lively mouth reads the voice's character times wherever it is drawn
  (KI-356). A storyboard's render takes them from its pinned narration's
  takes, each moved to where its clip starts in the assembly (the clock the
  spine's words are on); the frame render takes each part's from the takes
  it hears. A take without character times adds none (its words still time
  the mouth). Measured with local synthesised speech (four voices, 12 takes
  each) joined from MP3 takes as the voice joins them: on a story's path the
  lively mouth closed on 66 to 76% of the heard m, b and p with the words
  only and on all of them with the characters; on the frame's path the
  restrained mouth closed on 32 to 54%, the lively one on 68 to 79% with
  the words and on all with the characters. Nothing else of the mouth moved
  (open about a third of the talking frames, 6.1 to 6.6 changes a second,
  each state held at least three frames, no frame off-mouth).
- The MP3's priming shift was measured on each path, not assumed: a story's
  narration is heard 23.4 to 25.1 ms after its alignment's clock (the
  constant `narrationLateMs` says 25.06), and a frame part, which starts
  inside the joined narration, 14.7 to 24.9 ms after (each take of a join
  lands within about 13 ms of its place). Both paths keep the constant
  shift: without it the mouth closed on 93 to 100% of the bilabials, with
  it on all.
- The cold open's narrator and the presenter in the episode's own segments
  use the lively mouth when the channel's narrator has it (`mouth:
  'lively'`), on the frame narration as heard. A channel without it talks
  as before.
- The cold open's narrator has the profile's scale, bleed and living motion
  (KI-357): at 16:9 his corner over the cold open's clips is the story
  corner's to the bit (x 0 to 0.242, y 0.450 to 1); he settles where each
  cold-open block's line ends (a block is a teaser line, and the frame's
  words carry no punctuation to find sentence ends by). The presenter's own
  full-frame segments keep their full-frame figure.
- The narrator's corner without these settings holds his art's whole reach
  too (`ART_REACH`: a held-out hand, the reading pose's question mark on a
  nod, the halo): at 0.42 of a 16:9 frame it grows from x 0 to 0.177,
  y 0.525 to 1, to x 0 to 0.212, y 0.491 to 1, and story figures stand
  clear of it at x ≥ 0.30 (from 0.27), and the captions start right of
  0.212 (at most 0.576 of the width wide, from 0.647). His lean is bounded
  by the new corner. This is the one change a channel without the v6
  settings sees: a Say What? project pinned to guide v4 or v5 (his unframed
  corner); History & Economics has no narrator and is unchanged.
- The Judge's corner hint (`narratorCornerFix`) and the look judge's line
  (`narratorLookLine`) read the channel's corner: for a framed narrator they
  name his corner and `clearOfCornerX` (0.33 at 16:9) and say he is drawn
  larger there; without the settings both texts are the old ones to the
  byte.
- The storyboard's ABSENCE rule, on a channel with the people rule (KI-351):
  a shot that shows an absence may show onlookers who look, point, whisper,
  wait, gather or mourn at what is missing; a subject who acts anything
  else still fails it (the absent act is never shown). Without the people
  rule the rule is as before.
- The Judge reads a failed staging check before its model (KI-353): a
  render whose `people`, `no-pops` or `props-grounded` check still fails
  after the render's own re-staging is sent back to be rendered again once,
  with each shot's rule and reason as its fix (the Autopilot's existing
  send-back, under its budget and the render's ceiling). On the next render
  of the same storyboard version, a rule still broken holds the render for
  the owner: the hold names each shot and the rule in plain words and asks
  them to accept the render or re-plan the shot. No model call is made for
  either, the send-back limit (one for a render) is not raised, and the
  Autopilot's own limit stops any further send-back.
- A story whose sounds could not be made is not a failed check to the Judge
  (KI-320): `sfx`, like `music`, is information, shown to it as such. A
  mix that breaks the sound effects' level rule (`sfx-levels`) is handled
  as `music-levels` is: sent back once, then the Autopilot's limit holds it.
- What the task left open, decided by the builder: an onlooker is told by
  the first word of the subject's action (a short list of verbs such as
  look, stare, point, gesture, whisper, wait, stand, gather, gasp, mourn),
  after who, they and -ly words; the render's report lists the shots whose
  staging still fails (`staging`), written only for a channel with staging
  rules, so other channels' reports are unchanged; "the next render" is
  counted per storyboard version (a re-planned storyboard starts again at
  one); the frame render's version moves to `episode-frame.4` only for a
  cold open that draws the channel's narrator and for every connective
  segment of a channel with the lively mouth (the rest keep
  `episode-frame.3` or `.2`, so nothing else is rendered again).
- **Built** (SCENE-2, 2026-12-05): no new profile setting; everything reads
  the v6 settings of SW-031 (`visual.staging`, `visual.narrator.mouth`,
  `scale`, `bleed`, `motion`). A channel without them renders, judges and
  checks as before. Known issues: KI-360 to KI-364.

## SW-033: The opening: a title flash, then a 20-second intro that spoils nothing

Date: 2026-12-06. Decided by: the owner (the opening), after approving the
guide v6 sample as "really really strong": "we need to make a better intro
not like a slideshow intro ... each video also needs its own unique 3-4
seconds quick flash intro that reads the title like it can literally read
the title and then go straight into the intro in the script like in a case
where we are doing similar like cold cases etc there should be a 20 seconds
intro explaining the video etc to bring the stories together without
spoiling it even explaining any of the stories". The title's design is the
technical lead's (INTRO-1), below.

- The cold open is a **title flash** (`style: 'TITLE_FLASH'` on the format's
  COLD_OPEN part, 3–5 s): its narration is exactly the episode's title, read
  aloud as its words animate onto the screen, and nothing else (no greeting,
  no teaser). Code writes it from the title; the writer never does. TITLE-1
  draws it.
- Then the **intro**, about 20 s (15–25 s, about 50 words at 150 words a
  minute): the presenter's hello in the first person and the tagline, what
  the video is about and why its stories belong together: the theme and the
  promise only, never a story's names, places, dates, figures, events or
  outcomes. Then straight into the first story.
- Everything after the intro is unchanged: the stories, the transitions, the
  conclusion and the end card. A format without the style (absent: TEASER)
  is today's cold open, its prompts byte-identical.
- **The title** (the technical lead's design): the episode's title is its
  theme as the owner approved it at Gate 1 (`episodeTitleOf`: spaces
  collapsed, no closing full stop, a capital first, at most 100 characters).
  Why: titles were written at packaging, after the cut, and the flash needs
  one when the frame is written; the theme is the one text the owner has
  approved by then, it is theme-level by construction (it spoils no story),
  and taking it needs no model call, no new gate and no migration. The title
  is stored with the frame script (`content.episode.opening`), and the
  episode is **published under it**: it is the package's one title (no
  pays-off check: it cites no claim), the Packager is told it is fixed and
  its own titles are recorded as not offered, and the Packager's title
  choice and Gate 2's approval refuse any other title with a 409 in plain
  words. The spoken and published titles can never differ, silently or
  otherwise. The alternative, a title written by a model at frame time and
  checked like a package title, would add a paid call and a second approval
  of words the owner has not seen; it was not taken.
- **The intro's checks**: a deterministic check refuses an intro that cites
  a claim or says a story's names, figures (10 and more, years among them),
  calendar dates or an era, read from each story's approved script; the
  draft is sent back once, in the frame's one repair, with the reason. The
  fact checker reports an intro spoiler as a CRITICAL `SPOILER`, and the
  Judge judges a title-flash frame on `episode-script.4-title-flash` (no
  cold-open tease; the intro, weight 3, fails any story's specific). A
  second check holds the cold open to the title, exactly.
- **Chapters and estimates**: the package's first chapter is "Intro" at
  0:00, covering the flash and the intro. The runtime estimates use the new
  part lengths (Say What?'s connective midpoints: 131.5 s for five stories,
  111.5 s for three, 141.5 s for six; were 182.5, 162.5 and 192.5 s).
- **Versioning and pinning**: an episode snapshots its format into its
  settings when it is pitched, and its frame project is pinned to that guide
  version, so a running episode keeps its own opening; an episode pitched
  after the channel's guide gains the opening gets the title flash. The
  canonical profile has the opening, so a channel the seed makes has it from
  its version 1; production's seeded channel gets it from a seed step that
  gives it once, as a new guide version (`withOpening`, after the flair's:
  production at v6 gets the flair as v7 and the opening as v8; KI-387,
  fixed in INTEG-2).
- **Built** (INTRO-1, 2026-12-06): `style: 'TITLE_FLASH'` in Say What?'s
  anthology format (`SAY_WHAT_OPENING`, `withSayWhatOpening`), the writer,
  checks, fact check and rubric in `modules/script`, the title rule in
  packaging and Gate 2. Known issues: KI-386 to KI-391.

## SW-034: The narrator changes face with a blink and pose with a squash, never a fade

Date: 2026-12-05. Decided by: the owner (NARR-1): "with the narrator it feels
weird when we fade between his faces instead of like closing his eyes then
opening them in a different pose or something yanno right now it just fades
the transition".

- Why it faded: the rig cross-faded a change of face over 4 frames (the old
  face and the new drawn together, each part transparent) and dissolved a
  change of pose over 6 (both drawings over each other, added with a
  lighter blend). For up to a fifth of a second he showed two faces, or two
  bodies, at once.
- A change of face is a blink cut. At 30 fps, with the swap at frame S:
  S−2 eyes half shut, S−1 shut (the old face), S shut (the new face), S+1
  at 0.55, S+2 at 0.2, S+3 open (5 frames of eyes, about 0.17 s). Shut is
  0.1 of the eyes' height, as his natural blink shuts them; the excited
  face's outlined arcs flatten toward their base the same way.
- A change of pose is a hard swap inside a squash. The figure dips toward
  his soles by a share of his height and widens by half that share; his
  eyes close and open as for a face, and the pose swaps at the low point:
  S−3 dip 1% (eyes open), S−2 2.4% (half shut), S−1 3.6% (shut), S 4%
  (shut, the swap), S+1 1.2% (0.55), S+2 a stretch of 1.2% (0.2), S+3 a
  stretch of 0.8% (open), S+4 0.3%, S+5 at rest. The curve eases into the
  dip over four frames, springs past rest and settles: 8 frames, about
  0.27 s. A beat that changes both is one pose change.
- One change at a time: every frame shows one pose and one face, never two
  part transparent. Two changes close enough to overlap keep the eyes shut
  between their swaps.
- The mouth is unaffected. It is drawn on whichever face is showing, from
  the same levels, and a swap on a closure keeps it closed. On the tuning
  speech (four voices) the lively mouth still opens on 32–34% of the
  talking frames, changes 6.2–6.6 times a second and closes on every heard
  m, b and p.
- His natural blinks (SW-031) stay as they are. A change counts as a blink,
  so no natural blink falls within 1 s of one. A change that would land in
  his first frames on screen is still moved to just before he comes on,
  now by the new changes' lengths.
- In his corner the squash stays inside his reserved corner and the frame:
  his bounds are measured with it.
- Where: everywhere the mascot is drawn, on every Say What? guide version
  (v4 and v5 included). This covers the narrator in a story's corner (the
  sample's too), the cold open's narrator and the presenter's own
  full-frame segments. It is not gated behind `narrator.motion: 'living'`,
  for four reasons. A fade is wrong wherever he changes face, and most
  visible at full frame. He is Say What?'s alone (History & Economics has no
  mascot and no narrator). The presenter's segments have no narrator
  setting to gate on without a new profile field. One character should
  change faces one way. Natural blinks stay with `motion`.
- What the task left open, decided by the builder: the frames and the
  curve above; the squash's widening (half the dip) and its pivot (his
  soles); the blink clearance of 1 s; the excited face's arcs shutting by
  flattening (they never blinked before). No version constant was moved.
  None in `packages/render` or `modules/animation` keys a story render's
  picture (a story renders again by its spec). The frame render's
  (`FRAME_RENDER_VERSION`) is TITLE-1's to move. The frame render's picture
  changes too: every presenter segment and the cold open's narrator.
- **Built** (NARR-1, 2026-12-05).

## SW-035: Two thumbnail styles: the owner's banner over a painted scene, and the big reaction

Date: 2026-12-06. Decided by: the owner, with two sets of reference pictures
(their own drafts, and another channel's thumbnails): "I think we need to be
able to make both kind of thumbnails but [the other channel's] are very strong
but I assume because if the recognisable character". Built by THUMB-1
(docs/design/THUMBNAILS.md). The owner, on the six stand-in renders without side figures (2026-12-06):
"Yeah those thumbnails are super strong". The costumes still wait for their tap on
the Brand page.

- **banner-scene**, Say What?'s default, matches the owner's drafts: the
  presenter from his approved vector art, big on the left third, cropped at
  the waist; a yellow torn-paper banner (seeded, so the same seed draws the
  same banner); two to four heavy black words, the key word alone on its line
  and the biggest, over a red brush stroke with a tapered end; the other words
  white on black strips. Bebas Neue has no italic, so the words are slanted.
- **big-reaction** takes the example's principle (one recognisable
  character, huge, reacting), not its expression: our presenter's head 55-70%
  of the frame, his strongest reaction, a topic costume, one or two words in
  our banner across the top with his head over the paper's lower edge (the
  words over him), nothing at the sides but the story's place, the scene
  lightly softened and lifted behind him. Never another channel's character,
  caption treatment (white outlined capitals across the top edge), artwork or
  distinctive expression.
- **One painted scene per episode package**: one call through the channel's
  image model, task `studio.package.scene`, capped at $0.30 and priced first;
  both styles reuse it; it is in the frame's ledger, so in the episode's
  spend. A painting that fails, is refused, cannot be priced or is over the cap
  falls back to the story's key art, is recorded as such, and both styles are
  still drawn.
- **Eight topic costumes** as brand vector pieces (fedora, pith helmet,
  miner's helmet, laurel wreath, top hat, captain's cap, hard hat, lab
  goggles), registered awaiting the owner's approval and drawn meanwhile. The
  Packager picks one or none for big-reaction; hand props come only with the
  poses that hold one (magnifier, book).
- **Words per layout**: the Packager writes banner-scene's two to four and
  big-reaction's one or two, with the banner's key word, the expression and
  the costume (prompt `studio-package-episode-1.2-2026-12-06`); the pays-off
  check covers every layout's words. Other channels' prompts are unchanged.
- **Say What?'s layouts**: banner-scene, big-reaction, subject-dominant. The
  seed gives a seeded channel whose newest version still has the first layouts
  (subject-dominant, mascot-reaction, character-side) one new guide version
  (note `thumbnails SW-035: …`); a person's own layouts are left alone.
- **The Sample page** gets a thumbnail preview of both styles for the sample's
  story or a topic: one painting, $0.30 cap, recorded on the sample's ledger.
- What the task left open, decided by the builder: the geometry above
  (docs/design/THUMBNAILS.md: the presenter's casing 48% of the height on
  banner-scene, the big head at 69.5%, the crown a third of the paper's height
  into it); costumes on big-reaction only; the skew of 11°; the painting's
  prompt; single films never draw the new
  layouts (they need an episode's painting and its own words); the test
  fixture `SAY_WHAT_PROFILE_V1` keeps the first layouts, as it keeps the
  other settings stored before their decisions.
- **No side figures** (the owner, on the first renders: "those little
  characters in the corner take away from the thumbnail"). big-reaction no
  longer draws the episode's cast at the sides; the code path is deleted, not
  left as an option. To keep the frame full the builder put the head at the
  top of its range (69.5%, was 68%) and softens the scene far less (1.5 px,
  was 5), with the lift kept to the head's surround, so the story's place
  reads at the sides. The Packager's layout line no longer mentions side
  figures; its prompt version stays 1.2 (not yet live).
- **Built** (THUMB-1, 2026-12-06).

### Amendment (2026-12-06): the costumes approved, and every episode's own costume

Decided by: the owner, on THUMB-1's eight costumes and what comes next: "I
couldnt find anywhere to approve the characters but I approve them I am more
interested in the system being able to generate unique characters per
setting/ story and have them to a high quality everytime" ("characters": the
mascot's costumes). Built by COSTUME-2 (docs/design/THUMBNAILS.md, "The
costume library" and "Costumes: generated per episode").

- **THUMB-1's eight costumes are approved** by the owner on 2026-12-06,
  recorded in code with these words (`SAY_WHAT_COSTUMES_APPROVAL`,
  `modules/channel/src/channels/say-what.ts`). The seed's thumbnails step
  marks them approved once, through the seed's registry: only rows still
  awaiting, nothing else touched.
- **Approving is findable**: "Costumes waiting for your OK (n)" on the channel
  page, linking to the Brand section's costume group, with big Approve and
  Remove buttons per costume and Approve all, and a card in the "Needs you"
  queue. The miss is KI-440.
- **Generation first**: every episode's big-reaction costume is designed for
  that episode's theme, setting and period; the hand-made library (twenty
  pieces: THUMB-1's eight and twelve more) is the drawing model's examples and
  the fallback.
- **High quality every time**: about three candidates per designer; the code's
  checks; a vision Judge scoring each against a written rubric (on-model,
  reads at 168×94, fits the theme and period, craft, leaves the face clear,
  and clean); one improvement round on the best with the Judge's notes; the
  best above the bar (every score 6+, mean 7.5+) is worn, else the
  Packager's fallback library piece. A costume below the bar is never shown.
- **Two designers**, the channel's setting `thumbnail.costumes`: `drawn` (an
  SVG drawn by a language model; the default) and `painted` (the image
  provider's reference-image edit of his head on a key colour, cut out, his
  identity checked by code against the master within a stated tolerance),
  `both`, or `library` (no design).
- **Caps**: $0.40 per episode package's costume step and $0.60 per Costume
  preview, every call priced before it is made and recorded in the ledger.
- **The Costume preview** on the Sample page: a topic or setting, the
  candidates of every designer with their scores, costs and the pick; the
  owner can keep one into the library (approved).
- **A designed costume** joins the library awaiting the owner and is worn
  meanwhile: the bar stands in for the owner's tap (KI-448).
- What the task left open, decided by the builder: the bar's numbers, the
  rubric's wording, the three directions, the identity tolerance and region,
  the key colour, `drawn` as the default (the reasons are in THUMBNAILS.md,
  "The default, and why"), reuse of a designed piece by its name, the twelve
  hand-made pieces (six modern, six historic), and the prompt versions
  (`studio-package-episode-1.3-2026-12-06`, `costume-draw-2.0-2026-12-06`,
  `costume-paint-1.0-2026-12-06`, `costume-judge-2.0-2026-12-06`).
- **Built** (COSTUME-2, 2026-12-06).

## SW-036: Story eras: modern and historic alike on Say What?, a setting every channel has

Date: 2026-12-06. Decided by: the owner: "we aren't only exclusively doing
historic videos yanno like some of our stories can be modern I fear that's a
way the system has leaned to heavily for say what it's only taking old
stories when it can be a mixture of modern and old yanno or all one or the
other". And, on the same day, of the setting: "This is just specifically to
say what other channel may want to do history etc yanno so we have to future
proof the system". Built by ERA-1 (docs/design/ERA_MIX.md: the audit of what
leaned Say What? to the past, then the fix).

- **A channel's story eras** are a setting of its commissioning
  (`editorial.commissioning.era`, an `EraPolicy`): **any** (modern and
  historic alike, `mixed`), **history only** (`historic`) or **modern only**
  (`modern`); "modern" is the last `recentYears` years (default 50, the
  boundary itself a setting); an optional span of years (`years.from`,
  `years.to`, BC allowed: "before 1900" is `to: 1899`); for any, the most of
  a topic set either side of the line may hold (`maxBandShare`, default 0.6)
  and an optional target share for the modern side (`modernShare`). It is
  chosen in plain words ("Story eras: any / history only / modern only") when
  a channel is made and on the channel page; each change is a new guide
  version (`setChannelEra`, `PUT /api/channels/:ref/guide/era`).
- **Say What? is any**, 50 years, 60%. A future history channel would be
  history only, or any with years up to 1899; a tech or true-crime channel
  modern only.
- **A channel without the setting** (History & Economics, and every channel
  made without choosing one) behaves exactly as before: the same prompts,
  word for word, the same prompt versions, the same costume rule.
- **The topic ideas** each carry an era label ("1902", "2010s", "301 AD and
  2008") shown in the dropdown beside the topic. For any, the spread check
  is deterministic (`eraSpread`, @docengine/core): no more than 60% of a set
  on either side of the line (an idea whose stories sit on both sides counts
  half on each), every label giving a year, a decade, a century or the
  present. A set that fails is asked for once more with the reason; a second
  failure is evened (`balancedByEra`: the last ideas of the heavy side are
  left out) or refused if too few are left. History only and modern only
  check the span only: an idea outside it is dropped.
- **The prompts are era-neutral** for a channel with the setting: the topic
  ideas, the episode pitch, the commissioning judge, the single-film ideas
  and research name modern and historic examples side by side, or only those
  of the channel's span. Research prefers the records a recent story lives in
  (courts, regulators and public agencies, wire services, journals) and
  drops History & Economics' Dutch archives from its preferred list.
- **Evidence as strict for a recent story:** named, dated and sourced (court
  records, official reports, published data, reporting by a named outlet on a
  stated date); never rumour, social media posts or unattributed reports;
  never a laugh at a living private person.
- **Visual and sound take the era from the story.** Any and modern only turn
  the period-costume rule off (`visual.periodCostume: false`): a figure wears
  the clothes of its story's own time and place, no "period" wording in the
  cast and stage fallbacks. History only keeps it on. The sound examples
  name modern places beside historic ones.
- **Unchanged:** the approved look (SW-021: the style anchors, its wording,
  the palette), the white screen, the logo, the tagline, the music's tones,
  and the pilot's stories. The style anchors that are period pieces, "comedic
  history web animation" in the look's wording, the classical-only music and
  the 1518 sample are listed as the owner's decisions in
  docs/design/ERA_MIX.md.
- **One guide version:** the seed's last step (`withEraMix`, after the
  thumbnails' step) gives a seeded Say What? channel the setting once, with
  the period-costume rule off (note `era SW-036: …`); a channel whose
  versions have had a setting, or a person's channel, is left alone. Earlier
  versions are never edited: the pilot's projects and episode are pinned to
  theirs, so nothing of them restarts.
- What the task left open, decided by the builder: the 50 years and the 60%;
  the era label as the model's words read by a parser (year, decade,
  century, BC/AD, "present"), a decade or century on the line sitting where
  most of it is; the check on a set as it is made only (KI-432); the current
  stored set kept until it is refilled or the owner taps "Fresh ideas"
  (KI-433); history only keeps the period costume.

## SW-037: Every owner decision is recorded, with an optional one-tap reason

Date: 2026-12-05. Decided by: the owner (the learning loop, LEARNING_LOOP.md
§3); built in LEARN-0 (Phase 0, capture only).

- Every decision path writes one record of the owner's decision to
  `owner_decisions`, inside its own transaction. The record holds what was
  decided on, the Judge's verdict at the time (a copy), what the machine
  proposed, the choice, the agreement computed by code (§4.1), and an
  optional reason (chips and words). A record mirrors one durable fact, by
  a unique source key, so a retry writes nothing twice.
- Capture never blocks or changes a decision. A failed write is logged, and
  the reconciler (`modules/learning`) writes it later. The reconciler runs
  once as the backfill (the pilot's Gate 1 included) and every 24 h after.
- The "Why?" row comes after the decision, never before. It is one tap,
  skipped in one tap, and never blocks anything. It is asked always after an
  overrule of the Judge, otherwise at most twice a day, and not at all for
  two weeks after five skips in a row. LEARN-0 shows it after Gate 1's
  Start and Gate 2's Approve, and on the sample page. Only those decisions
  are ever asked. Gate 1's deny and Gate 2's "Not this one" keep their
  required line, with the same chips added above it.
- Work made with stand-ins (a mock or a scripted provider) is recorded and
  never learned from. Neither is a decision taken by the Judge.
- Nothing learns yet. No prompt, threshold or decision changed.
- What the task left open, decided by the builder: LEARNING_LOOP.md §3.7.
  These include the `recorded_at` column and no foreign keys; Gate 1's taste
  chips; the picks' definition; one Gate 2 rejection record per targeted
  segment; the mock rule; the film package's key by value; reasons shared by
  siblings; and the reconciler's timing. Open issues: KI-405 to KI-415.
- **Built** (LEARN-0, 2026-12-05).

## SW-038: A render resumes where it stopped: the silent picture in chunks keyed by what they show

Date: 2026-12-05. Decided by: the builder (RESUME-1, KI-23), within the
brief's terms (a chunk keyed by the digest of its inputs; the final video byte
for byte or perceptually identical to one pass; no seam). Design:
[design/RENDER_RESUME.md](design/RENDER_RESUME.md).

- The unit is a chunk of a story render's silent picture: about 60 s
  (`CHUNK_TARGET_MS`), cut at a scene start (a hard cut first, between 30
  and 90 s; else the nearest scene start; inside a scene only when one runs
  past 90 s). A video up to 90 s long is one chunk and renders exactly as
  before: the sample, every golden and every short render are unchanged byte
  for byte.
- Each chunk is drawn from the whole spec with a frame range, so a
  transition across a chunk's edge is drawn as one pass draws it: no overlap,
  no blend. Only the picture is chunked: the sound is mixed once over the
  whole video, as before, and the join is a stream copy, so the audio is
  sample for sample a single pass's and no click can come from a join.
- Identity is perceptual, not byte for byte, for a video over 90 s: the
  frames are the same, the H.264 encoding differs at each chunk's start (its
  own keyframe). Measured: every frame of a chunked render against one pass
  above 40 dB PSNR, the mean above 45. A byte-identical join would need one
  encoder across attempts, which a restart cannot keep.
- A chunk's key is the sha256 of its frames, the drawing code its frames run,
  the slice of the spec they show and the bytes of the files that slice
  names. The drawing code is hashed from the source the image ships (the
  composition files reachable from the entry, each template's own files, and
  the declarations of the core package they read), not from the built
  bundle: the bundle changed on an edit to core that draws nothing, so every
  deploy would have re-rendered every chunk. A deploy that changes no drawing
  code re-renders nothing; one that changes a template re-renders only the
  chunks that show it.
- A stored chunk is reused only when its manifest names the same key and
  frames, the file's size and sha256 match, and it has exactly its frames.
  Chunks live under `render-chunks/<render>/` and are deleted when the final
  MP4 is stored or the render fails for good; a sweep at the start of each
  story render deletes those older than 7 days whose render has no live job.
  (Updated by SW-172: a failed render now keeps its chunks and Retry goes on from them; the sweep still clears them.)
- A shutdown abandons the chunk in hand only. The render's row goes back to
  QUEUED with a note ("Interrupted by a restart"), never FAILED; the frame
  render marks no segment FAILED on a shutdown and notes it on its job. The
  episode's progress says "Waits to carry on after a restart", then
  "Animating: resumed at scene 7 of 12 after a restart" (the presenter's
  lane: "resumed at part 3 of 5").
- The frame render keeps its own unit, the connective segment (already
  skipped when unchanged): its parts are short, so chunks would add cost for
  little.
- What the brief left open, decided by the builder: the chunk length and the
  window for a hard cut; reuse by a perceptual bar for long videos; the
  conservative parts of the key (the narrator and captions whole, a
  template's files whole: KI-417); the 7-day sweep; the wording.
- **Built** (RESUME-1, 2026-12-05).

## SW-039: Say What? marks honesty in words, not a corner tag

Date: 2026-12-05. Decided by: the owner, of the "A later tale" tag on the
second sample: "Okay so I don't like the a later tale in the top corner but
it's getting so fucking close now". Built by LABEL-1.

- **A channel's honesty labels** are a setting of its visual profile
  (`visual.honestyLabels`): **tag** (the default, and every channel and
  guide version without the setting: the corner label as before, byte for
  byte) or **spoken** (no reconstruction, legend or fiction label is drawn on
  a stage scene; the narration says it). `honestyLabelsOf` in
  @docengine/core reads it.
- **Say What? is spoken.** The canonical profile has it, and the seed's last
  step (`withSpokenLabels`, after the era mix) gives a seeded channel whose
  newest version says nothing of it one new guide version (note
  `labels SW-039: …`), once. A version that already has a setting (either), a
  channel that has had that version, and a person's channel are left alone.
  Earlier versions are never edited: a project or episode pinned to one keeps
  its tags. The sample reads the newest version, so the next sample draws no
  "A later tale".
- **Honesty does not drop: the words are checked by code.** On a spoken
  channel the storyboard rules LABELLED_LEGEND, UNCERTAINTY_MARKED and
  FICTION_LABEL_MISSING (`modules/storyboard/src/rules.ts`) accept the words
  over the shot instead of a label: the whole sentences the shot's narration
  belongs to must carry a hedge of the kind the rule needs
  (`modules/storyboard/src/spoken.ts`, with its test list): a later tale or
  a legend ("later tales said", "legend has it", "the story goes", "nobody
  can prove it", "the records don't say so"), uncertainty (those, or
  "probably", "reportedly", "the accounts differ"), or fiction ("picture
  this", "imagine", "let's say"). The patterns are the script QA's own
  (DISPUTED, UNVERIFIED and MYTH wording, the core hedge words), so a line
  the script passed passes here. A shot whose words carry no hedge fails as
  it did without its label, and its finding names the phrases; a label or a
  caption alone no longer counts there (neither is drawn on a stage scene). A channel that tags is checked exactly as before.
- **The prompts say it.** A spoken channel's script prompts get one more
  paragraph ("THE CHANNEL MARKS HONESTY IN WORDS": the hedge in the same
  sentence that tells the tale, never dropped to tighten a line), as the
  fiction policy is appended; the storyboard's beats, shots and repair
  prompts get "HONESTY IN WORDS" under their own version (`+spoken-1`); the
  look judge is told only a drawn document carries a tag and never to ask
  for another (`+spoken-1` on the render's saved progress). The script QA
  already asked for a hedge on every probable, disputed, unverified or myth
  claim; that is unchanged.
- **"Illustration" stays on a drawn document, on either setting.** A drawn
  page that no source shows keeps its plain "Illustration" tag (without the
  legend's text after it). Why: the bar is that a viewer never takes a drawn
  document for a real record. The words over a document shot say what the
  record says, plainly; a hedge there would misstate the record, and no code
  can check a spoken "this picture is not the record". The tag is a fact
  about the picture, not the claim, so it stays where only the picture can
  carry it. It is the smallest honest change; drawing documents so they
  cannot pass for a record, and saying so, is left to the owner (KI-451).
- **Also:** the storyboard's own "Reconstruction" label (a reconstruction of
  documented circumstances) is not drawn on a spoken channel: no rule asks
  for it, and every Say What? scene is a drawn cartoon.
- **A group's members stay the group (the same frame's third listener, drawn
  in a bonnet, a bodice and a skirt with a moustache for "a linen shirt, a
  brown woollen jerkin, grey woollen hose").** On a channel whose anchors are
  style only (Say What?), `splitGroup` (`modules/animation/src/stage/rules.ts`)
  keeps each member inside the group's description and costume and varies
  only face, build, age, hair and the shade of the same clothes; each member
  is said to be a man or a woman (the group's words or clothes decide; where
  they leave it open, the members alternate), and facial hair is a man's own
  mark only. The art director is told the same (`+members-1`). The cast
  check fails a figure whose clothes are not the brief's, or whose face and
  clothes contradict each other (`offBrief`, cast QA 1.6), judging real
  contradictions strictly and small details (a shade, a thinner moustache)
  loosely. History & Economics keeps its variants and its golden files
  (KI-456).

## SW-040: Make one story first: read its script, watch it, then make the rest

Date: 2026-12-06. Decided by: the owner ("I wanna get the system as perfect as
possible before wasting 100$ on a full video"); built in PILOT-SAFE-1.

- "Make one story first" is chosen at Gate 1's Start and stored on the
  episode (`episodes.one_story_first`). It is on by default while the channel
  has no episode that reached Gate 2. With it off nothing changes.
- Story 1 is the first story by the pitch's stored rank (Gate 1's order, the
  owner's "first" picks first), the one the Director always commissions
  first. While the option waits the episode tells one story: the others are
  not commissioned, researched or charged. Their caps are committed when
  "Make the rest" releases them, each checked against the episode's cap as
  always. The running order is still decided after all are scripted.
- Stop 1 (hold `first-script`): story 1's script passed the Judge, nothing is
  voiced. Looks good, Change this (the owner's words as the revision's
  brief), or Stop the episode. Stop 2 (hold `first-watch`): its render passed
  the Judge. Make the rest, Fix this (rendered again with the owner's words as
  its fixes), or Stop the episode. Each stop comes back after a change.
- Both answers are owner decisions (`FIRST_STORY_SCRIPT`, `FIRST_STORY_WATCH`)
  with no "Why?" row. A change's words are an episode note: the other
  stories' script and storyboard briefs carry it, and the page offers to make
  it a channel rule, never on its own.
- Names in story 1's script can be heard in the channel's voice, priced
  before the call and charged to the story. A sample is made once.
- **Built** (PILOT-SAFE-1, 2026-12-06). Open issues: KI-490 to KI-497.

## SW-041: One caption look, readable on a phone, burned into the episode once

Date: 2026-12-06. Decided by: the owner ("refine subtitle sizing and
positioning with a consistent safe area, ensuring they're clear and readable
on mobile"; burned-in captions for episodes, in the CAPS-1 brief), the
numbers by the builder (CAPS-1).

- **One look, defined once.** A channel's profile may carry
  `visual.captionLook` (`packages/core/src/contracts/caption-look.ts`): the
  font, its size as a share of the frame's height, the line height, the
  outline and the hard shadow (shares of the size), the colours, at most two
  lines, the characters per line and one fixed band. The renderer draws it
  for a film and the sample (`RenderCaptions.look`, `caption-look.tsx`); the
  episode's assembly burns it with libass from an ASS file
  (`packages/render/src/caption-burn.ts`). Both lay a cue out with the same
  code (`captionLookLayout`: the font's own advances, the line split that
  keeps the wider line narrowest), so the same words fall on the same lines,
  baselines and frames. The bold rules cut the cues (SW-031's, unchanged).
- **Say What?'s look** (`SAY_WHAT_CAPTION_LOOK`): Montserrat ExtraBold at
  8.6% of the height (capitals 65 px at 1080p: 13.2 pt on an upright phone's
  1170 px player, 23.5 pt full screen in landscape; the subtitle preset's
  were 6.3 pt and 11.1 pt), line height 1.12, white with the words spoken so
  far in the brand yellow (#FFD700), a near-black outline of 9% of the size
  and a hard shadow of 7%, no box, at most two lines of 17 characters. The
  band: x 25% to 75% of the width, the last baseline at 89% of the height;
  with two lines the captions cover y 71.4% to 92.5%. Inside title safe (5%
  each side, baseline at most 90%) and clear of the narrator's corner at its
  largest (x 0 to 24.2%). The palette is the approved one.
- **Where the band meets other things.** The story narrator's corner: clear.
  The presenter's lower thirds (intro, transitions) and the teaser cold
  open's "COMING UP": lifted above the band (`captionLift`, 30.2% of the height
  for Say What?). A title-flash cold open: no burned captions (its title is
  read as it slams on). The presenter's full figure in the intro,
  transitions and conclusion: the band meets his hands, legs and shoes
  (x 25% to 40%), never his face; this is left as it is (KI-520).
- **Episodes burn the look once**, over the whole cut, before the mux
  (x264 medium, CRF 18, as a re-encode at normalisation); the SRT and VTT
  are made as before. The burn's key is on the cut's manifest; an earlier
  cut lends its master or its QA report only when burned the same. The
  frame review is told captions are intended and must match the words.
- **Versions.** A new guide version from the seed (`withCaptionLook`, last in
  the chain, once); earlier versions, and the projects pinned to them, keep
  their captions (KI-521). Every other channel is unchanged.
- **Not done:** a caption track on YouTube (the publisher uploads none):
  proposed in KI-523.
- **Built** (CAPS-1, 2026-12-06).

## SW-042: The narrator steps out of his corner as the story asks (NARR-2's option B)

Date: 2026-12-06. Decided by: the owner, choosing among NARR-2's three
prototypes (docs/design/NARRATOR_MODES.md): "I prefer option B. The mascot
popping up from the bottom feels much more like an actual character
interacting with the scene rather than a static overlay. Explore developing
this as the primary presentation approach, with dynamic entrances, exits,
scaling and positioning depending on the narrative context. I'd also like
the mascot to have independent movement where appropriate, rather than
always zooming the entire background with it. The goal is to make the
mascot feel like it's participating in the story, while keeping the
underlying scenes visually immersive. Use your judgment on how best to
integrate this into the existing composition system." How it is fitted into
the composition system is the coordinator's call, below. Built by the
NARR-2 build. On 2026-12-06, after seeing the build's preview of option B
(the planner's own output on a stand-in story), the owner said "Okay yeah
that's looking strong", and asked for no changes.

- **His modes are planned, never drawn by hand.** The planner
  (`modules/animation/src/stage/narrator.ts`, `planModes`) writes them on
  the spec as moments (`RenderNarrator.modes`), each with its kind, its
  entrance, its exit and his actions; the renderer moves only the narrator
  layer (`packages/render/src/compositions/narrator-modes.ts`). A channel
  has them through its profile (`visual.narrator.modes`); a channel or a
  guide version without it keeps his corner in every window, byte for byte.
- **No whole-frame punch on Say What?** The scene behind him never zooms
  with him: a big reaction pops him up from the frame's foot. The punch-in
  stays in the contract for a channel that wants it.
- **Room for a presenter beat comes from the staging first.** The beat's
  shot is staged with its people, props and pops right of x 0.36 for the
  whole shot. Only where they cannot fit there does the camera ease toward
  the set's left over the beat, never further than the camera variant did
  (zoom 1.16, x −0.068). The report counts which one each beat used
  (`modes.room`: staging, camera, none).
- **Entrances by the line**, from its beat function, emotion and emphasis:
  a pop-up (squash, then an overshoot settle) on a surprise, a reveal or a
  "?" line; a rise on the set-up (COLD_OPEN, ORIENTATION); a slide-in on a
  handover, a consequence or a "meanwhile" turn; a peek, leaning in partly
  from the left edge at a medium size, on a hedged line. From his corner to
  a presenter beat on screen he steps forward and grows with a spring,
  never a cut. Never a fade.
- **Exits:** a drop, or a duck (a squash, then down) after a question's
  pop; a slide-out past the left edge after a peek and before a map, a
  document or a card; a spring back to the corner; and, with `returns:
  'pop'`, a drop before every run away and a rise after it.
- **Sizes and place:** his corner as before; a presenter beat 0.83 of the
  frame's height; a pop 0.84 asked (0.83 drawn: the front pose is the
  tallest that keeps clear of the captions); a peek 0.62, sunk 0.1 below
  the frame's foot and leaning 7° from past the left edge. Every size gives
  way so his art never reaches the captions' band, the honesty label or a
  story face. The band is the channel's caption look's block (SW-041,
  `captionBlock`: y 0.7135 to 0.9253 on Say What?), also for a story whose
  captions are burned over the episode's cut; against it no size shrank. His place may move right a little per moment where his size
  leaves room. Always on the left, never mirrored, no new art: only
  transforms of the existing rig.
- **His own movement, the scene still:** a look (a lean, since the rig has
  no sideways face) toward who talks or the scene's centre; a point (the
  presenting pose) toward a figure or a thing the line names; a lean-in on
  a tense line; a hop on an excited one; a shrug (the shrug pose) on a
  hedged one; a settle bob at a beat's end. At most one a sentence, at
  least `actions.gapMs` apart and `changeGapMs` clear of any other change
  he makes (a window's edge, a move in or out),
  never while he is away; only the existing faces and poses.
- **Say What?'s numbers** (`SAY_WHAT_NARRATOR_MODES`): 3 to 5 presenter
  beats a story, 2.5 to 8 s each, 6% to 20% of the story; at most 4 pops a
  story, 30 s apart, 1 to 2 s, at most 5% of it; at most 2 peeks of 1.5 to
  5 s; at most 12 actions, 4 s apart; at least 4 s in his corner between
  two moments out of it, 3 s between any two changes; `returns: 'pop'`.
- **Checked by code:** the render's presenter check fails a moment off its
  rules, or a frame of his art in the captions' band or over the honesty
  label, and counts a frame of a moment over a story face, a pop or a
  label among its overlaps (which must be 0). Fewer presenter beats or a
  smaller share than the profile aims for is a warning.
- **The seed** gives a channel the seed made, whose newest version has the
  living narrator without modes, one new guide version with them (note
  `modes SW-042: …`), once, as its last step. Earlier versions are never
  edited: a project pinned to one keeps him in his corner. A channel made
  from now on has them in its version 1.
- **Not in this build** (NARR-3): walking across the scene, handling a
  prop, a right-facing drawing, modes in portrait (KI-536).

## SW-043: Stories of the last decades are drawn with a modern person and place

Date: 2026-12-07. Decided by: the owner, after story 1's first full render
failed (2026-12-07, KI-437): its 2009 offices and streets came out as
candlelit rooms, because every picture of the cast is drawn with the
channel's style anchors, a 17th-century Dutch merchant and a tavern. Asked
how to go on, the owner chose "Draw modern samples (Recommended)", as put to
them: "I add a way to draw a person in modern clothes and a modern room in
the same Say What? style (costs pennies). You approve them with one tap on
your phone. Then story 1 is made again: about US$8 and about 2 hours. Old
stories keep the old samples." Built as MODERN-1.

- **A second pair of anchors on the guide.** The style pack has
  `modernAnchors` (a person and a place) beside its `anchors`; a guide
  version stored before has none (`packages/core/src/contracts/channel.ts`).
  The channel's own anchors are not changed: the merchant and the tavern
  stay its look for every story before the modern band.
- **Which stories are modern.** A story is modern when the latest year its
  time and place names (`periodOf`: the subjects' era, else the topic) is
  within the channel's last `era.recentYears` (50 by default: 1976 on in
  2026), or, with no year, when it is named as today's ("present day",
  "contemporary", "21st century"). A year BC is never modern. Such a story is
  drawn with the modern pair once the channel has one (`anchorsFor`,
  `storyAnchors`); every other story, and every story before a pair is
  picked, with the channel's anchors. The render records the choice in its
  saved progress (`+modern-1`), so a render made before the pick is not
  carried on with the other pair.
- **Samples, then the owner's pick.** The channel page's "Modern look"
  block draws three people of today (painted with the channel's character
  anchor as a style-only reference) and three places (a room, a living room,
  a street, from the style pack's words alone: a reference made of the
  tavern carries its place into the picture). Each goes through the cast's
  QA and a cap of US$1 a draw (a draw costs cents); a picture that fails
  every attempt is left out. The owner taps one person and one place and
  "Use this person and place". New art that becomes an anchor is the
  owner's to approve, so nothing is picked for them.
- **The pick is a new guide version** that differs from the newest only in
  the modern pair. What is being made with the version before it (projects
  not yet approved, episodes not yet approved) moves to it, each project with
  an event naming who picked; nothing else in their guide changes because
  the new version is the old one plus the pair. A story pinned further back
  keeps its version (and the channel's anchors) until it adopts the newest.
  The cast items an earlier render rejected under the version before are
  drawn again under the new one (the library repaints a rejected item only
  for a newer version).
- **Older stories keep the old samples**, as the owner was told: the pair is
  used only for a modern story.
- **Built** (MODERN-1, 2026-12-07). Pick a new pair at any time: it is
  another version, and the earlier versions are never edited.

## SW-044: Work nobody waits on goes through the AI's batch service, at half the price

Date: 2026-12-07. Decided by: the owner, after story 1 cost US$43.10 ("8 minutes for like 50$ is crazy … But I will
not drop the quality of production or the video"). Measured first (`docs/design/COSTS.md` Part 4): about US$27 made
the video and about US$16 paid for repeats. Put to them as: "Half-price AI for work nobody watches, about US$4 a
story. The research reading and the staging can go through the AI provider's batch service. It uses the same AI and
the same instructions, at half the price. The catch is time: each of those steps waits for an answer, usually under
an hour and at worst a day. That suits overnight runs. Shall I build the half-price batch mode (slower steps, same
quality)? Yes or No." The owner answered "Yes". Built as BATCH-1.

- **What goes through the batch.** The research reads (`research.read`, about 21 a story) and the staging
  (`animation.choreograph`: the first staging of each section, the re-stagings and their re-asks). Each is a single
  request that no one is waiting on mid-step, and the batch takes the same model, the same prompt and the same
  settings: the answer is the same kind of answer, at half the price of every token (cache reads and writes
  included). Nothing on a story's critical chain of dependent calls (mining, architecture, script, storyboard), no
  gate of the Judge and no vision check goes through it.
- **A bounded wait.** A batch that has not answered within 60 minutes is cancelled and what it has not answered is
  asked at the normal price, so a step is never held for a day (better than what the owner was told).
- **Never paid twice.** A job that stops while a batch is out (a deploy restarts the worker) finds the same batch by
  its id when it resumes and takes its answers; it never sends the requests again.
- **The ledger** records each answer at the batch price, as the call it is (its task, its tokens), so the costs pages
  read as before.
- **An off switch.** `AI_BATCH=off` (a plain setting, no secret) sends everything at the normal price, as before.
- **Built** (BATCH-1, 2026-12-07; LIVE at `86f71cd`, 12:14 UTC). A research run sends the sources it has not read yet as one
  batch. A render sends the first staging of its sections as one batch, and each re-staging (the staging rules'
  precheck, the look review's) as another. A batch request is the direct call's request, not streamed and without the
  refusal fallback. Its answer is checked as a direct call's is: one that was cut off, declined, errored, cancelled or
  did not match its schema is asked again at the normal price, with the tokens it was billed kept in the ledger. A
  re-ask after a schema mismatch stays a direct call. Each request is a ledger row (`generateObject.batch`) from the
  moment it is sent: RUNNING with the batch's id, then SUCCEEDED at half the price ("at the batch price") or FAILED
  with the reason. The job polls every 30 seconds and cancels the batch at 60 minutes. A job handed back at a restart
  keeps its id and finds its requests by their custom id (a hash of the request): it waits for the batch or reads its
  answers again. A batch whose job has ended is settled when the project's next batch is sent, its answers marked as
  used by nothing. The whole batch, at the batch price, must fit under the job's ceiling before it is sent; else its
  calls go one by one as before. The render's estimate prices the staging at the batch price while the batch is on.
  `AI_BATCH=off`, or the MOCK AI, asks everything as before. Limits: KI-624 to KI-630.

## SW-045: Lud and Schlatt's music under the whole story, one track a section

Date: 2026-12-07. Decided by: the owner ("Also the lud and schlatt music is all copyright free and is available on
the Spotify playlist or there YouTube channel as the video didn't really have adequate sound effects or music
either"). Built as MUSIC-2, with KI-617's fix for the sound effects.

What story 1's second render (`0ab141bc`) had: only the Emporium's 14 classical pieces could play (the channel banned
the novelty tone, and its 14 other tracks, the cosy album and the game music, carry it); the music changed track 33
times in 7 min 54 s, half the cues under seven seconds; a 60% cap on how much of the video has music dropped 15 more
cues; the beds were set 21 to 24 dB under the voice, and the voice's duck then took them roughly 10 dB further down
wherever he talked (the guide's own figure never reached the mixer); and 32 sound effects were never made, because the
cast, the staging and the look review had spent the render's cap first.

- **The whole Emporium.** No tone is banned: the originals (tagged playful and novelty) play with the classical
  pieces, and a scene's tone picks among the tracks that carry it. The tracks are the 28 WAVs already imported from
  the Emporium's downloads page (the Spotify and YouTube copies cannot be downloaded under their terms).
- **Under the whole story, one track held through each section.** The music runs under the whole story (wall to
  wall) and changes only where a section does; the tone most of a section's time wants picks its track. Where a track
  runs out before its section ends, the next one takes over at a cut. An episode's frame segments (no sections) keep
  their cues as they were.
- **Louder under the talking, as heard.** The music never closer than 18 dB below the voice while he talks and 8 dB
  below it in his pauses, as heard: it plays without the voice's duck, its envelope alone lowering it under his
  words, so a section's bed is heard about 22 dB under him while he talks and 14 dB in his pauses. Before, the mixer
  set the bed 24 dB under him (the guide's 20 dB never reached it) and the duck took it roughly 10 dB further down.
  The spot effects (20 dB under the voice) stand just over the bed; the ambience (26 dB) sits under it.
- **The sound effects come first in the budget.** Each render holds back US$1 of its cost cap (or a tenth of it, if
  less) for its sound effects from the start; nothing else may spend it (KI-617). A story's sounds cost about US$0.25.
- **Credit.** Each track's attribution goes in the video's description, as before. The Emporium's YouTube uploads
  mark the music CC BY, which also asks for the licence's link and a note that the track was edited: the credit
  is completed before anything is published (KI-621).
- **On production.** The seed gives the channel this music once, as guide v15 on the next deploy, and moves the work
  in progress on v14 (projects and episodes not yet approved, as MODERN-1 did) to it: story 1's re-render has it.
  Earlier versions keep their music for whatever is pinned to them.

## SW-046: At L0 the episode follows the owner's own decisions on its stories

Date: 2026-12-07. Status: decided by the technical lead (no approval boundary: how the Director reads facts the owner
already made), on the owner's stated plan for the pilot: make story 1 on its pages, watch it at Stop 2, then tap
"Make the rest". Built as L0-EP (KI-615, KI-639).

At Autopilot level L0 the Judge decides nothing on an episode's stories: the owner approves each step on the story's
own pages, and the Autopilot only asks the Judge for its advice on a finished render. The Director read only the
Judge's decisions, so the pilot sat at COMMISSIONING from story 1's research on, and Stop 2 could never come. Now:

- **A person's approval of a story's research is its commission.** With no COMMISSION judgement on the story, the
  newest RESEARCH approval by a person (never the Autopilot's) accepts it; the ledger row
  `research-approved:<approvalId>` records it as decided by that person, with no score.
- **Stop 1 is passed by the facts.** Story 1 voiced on its own page (past its approved script) is recorded as "Looks
  good" would record it. Its message says the script "is approved" when no Judge passed it, and a Stop 1 left open
  while the owner voices or rewrites story 1 on its page clears itself.
- **Stop 2 comes on the render with the Judge's advice.** Story 1's newest finished render of its current narration,
  with the advice in the stop's sentence ("The Judge only advised on it (VERDICT): …"). "Make the rest" keeps that
  render as story 1. While story 1 is made again on its pages (a job on it, back before its narration, a newer render
  advised on), the stop clears itself and comes back on the new render; never "Make the rest" by itself.
- **In PRODUCING, an advised render waits for its owner.** A story's finished render the Judge only advised on holds
  the episode (kind config, code render-escalated): "Keep it" (ACCEPT, as for a render the Judge would not pass) or
  "Go on: I re-planned it" (CONTINUE: the next finished render is asked about again). The page says whether the Judge
  would pass it or found problems.

Alternatives not taken: treating the Judge's advice as its decision at L0 (L0 is the owner's level: the advice is
not a decision); asking the owner to tap "Make the rest" without showing a stop (they asked to watch story 1 first).
Since L0-FRAME (KI-640): at L0 the frame's script and its narration wait for the owner with a hold that says so
(kind `frame`, no choice: approve the presenter's lines, have them voiced, approve the narration), linked to the
frame's own page and cleared by the facts once the frame moves on.
Since L0-STORIES (KI-656): at L0 each story's own step (a gate the owner approves, a step only they start) is said on
its lane ("Waits for you: approve its script") and listed in Needs you with a link to the page where it is done, with
no hold: the stories' steps are many and each is the owner's to take when they choose, so the stall watch leaves that
wait to them instead of holding the episode.

## SW-047: The owner changes an episode's budget on its page

Date: 2026-12-07. Status: decided by the technical lead; every change is the owner's own (built as BUDGET-1, KI-637).

The budget holds told the owner to raise the episode's cap, but nothing could. "Change budget" in the episode page's
cost card (`POST /api/episodes/:id/cap`) sets it in US dollars to the cent, between US$1 and US$1000: raised, or
lowered as far as what the episode has committed (spent, plus the most its unfinished parts may still spend), and no
lower. It can change until the episode is over (turned down, published, rejected at the final check, or stopped): at
Gate 2 and once approved it still can, since a cut sent back may need more. Each change is an `EPISODE_CAP_CHANGED`
event on the frame project (from what, to what, who, why, and the spend and commitment then), under the same locks
the Director takes for every commitment. Nothing in the system raises a budget by itself, and a change answers no
hold: the owner still taps the budget hold's own "Go on". Not captured as a learning-loop decision (its kinds have
no budget kind; adding one is a migration).

## SW-048: Say What?'s maps are painted scenes, and its things are drawn at their real size

Date: 2026-12-07. Status: decided by the technical lead, following the owner's rule that Say What? draws no words on
the picture (SW-031) and their notes on story 1's renders (built as PILOT-FIX-5a and PILOT-FIX-5b; KI-634 to KI-636).

Story 1's third render drew its two map shots as the documentary's schematic (a white grid, a heading, named pins and
a note), its getaway car and helicopter as toys at the people's feet, and five people of its courtroom in the style
anchor's clothes, so they were rejected and the court had one figure. On Say What?:

- A map shot is a scene like any other: a painted map set (the country seen from high above, in the channel's flat
  colours, painted without place names, which an image model would letter) with the shot's people pointing out the
  places the narration names. The channel bible's "maps with labels" gives way to SW-031. A map set that cannot be
  shown makes that shot the plain map template, as before, rather than stop the render.
- A vehicle or a big piece of furniture is drawn at its real height against an adult (a car chest to shoulder high, a
  bus or lorry 1.6 times a person, a helicopter 1.5), standing on the floor behind the people; the look judge checks
  scale, and the cast review checks each prop is the thing its name says.
- A person the asset QA finds in the anchor's clothes instead of the brief's gets one picture painted without the
  anchor as its reference, its clothes said first, and judged beside the anchor as before.
- Since PILOT-FIX-6 (KI-646): a chart, an infographic, a diagram or a timeline is drawn the way a map is, as a scene
  in a place of the story with its people acting out what it shows (more and less, before and after), with no chart
  and no words; the narration says the figures and the dates. It is never set in a set painted as a chart.

Since SW-066 (KI-802): an aircraft the story shows in the air is staged flying in the open sky of its set, far-off
small; on the ground it stands at its real height as above, and everything else stays on the floor.

Every other channel is as it was. The owner can ask for labelled maps back; that is a change to this decision.

## SW-049: Faults are fixed at the step that makes them; a video is rendered once

Date: 2026-12-07. Status: decided by the owner ("I don't want the rendering machine to keep re-rendering until
nothing fails instead of fixing the failures throughout the process"), after story 1's third render showed crew drawn
with helicopters beside their heads, a person with a third arm and boxes seen through, in its first ten seconds.
Built as FIX-AT-SOURCE A to C (KI-670 to KI-677).

Each fault is caught and fixed where it is made, and the finished video is never sent round again on its own:

- **A drawing is checked when it is drawn (A1).** A person is painted alone on white, their words keeping no
  vehicle, aircraft or hangar they name ("standing by their grounded aircraft" draws the person, not the aircraft),
  with two arms and two hands said in the brief. The asset QA (1.9) fails a drawing with anything beside the person,
  counts hands arm by arm and looks at a body close-up. A retry is told what was wrong in general words, never the
  stray thing by name (which an image model would draw).
- **Drawings made before are checked once more before a render uses them (A2).** Each approved person a render will
  show (base drawings first, then the poses of the bases that pass) is looked at alone, four to a sheet: heads, arms,
  hands, legs and eyes counted, anything else listed. One that fails is drawn again on the spot, told why; one whose
  redraw does not pass is left out of the render rather than shown wrong. A drawing passes once per version of that
  check.
- **Scenes are judged as still pictures before the video (B).** The look judge sees two stills of every scene,
  rendered as pictures, before any video is made. A drawing defect it names in a scene (an extra arm, a thing beside
  a person that seems part of their picture) is checked on the drawing alone: if the drawing has it, it is drawn again
  then; if it does not, it was how the scene was staged, and nothing is redrawn. Scenes that still fail are re-staged
  once (with the narrator moved out where he was in the way), and only the scenes that changed are looked at again.
  Then the video is rendered once. Before, the whole render was made, judged, and made a second time.
- **A finished video is never rendered again on its own (C).** What the render could not fix while it was made goes to
  the owner, shot by shot, with what is left named ("Watch it, then keep the render as it is or re-plan the shot on its
  storyboard page"); the Autopilot no longer sends a render back to be made again. The episode's final check works the
  same way: faults whose fix would render a story or the presenter's parts again go to the owner at Gate 2 with them,
  and only the owner's rejection there starts that render. A re-encode of the cut, or its titles and thumbnail made
  again, is still done by itself (nothing is rendered again).

Costs: the check of an old drawing is one vision call per four drawings, once; a redraw is one picture with its asset
QA. The second whole render (and its look round on the full video) is gone, so a render costs about the same and takes
less time. Each fault now waits for the owner instead of an automatic re-render, which at L0 is the owner's to decide
anyway.

Alternatives not taken: keep re-rendering until the checks pass (the owner's "no"; it also hides where a fault comes
from); judge only the finished video and fix by re-rendering (slower, and it redraws nothing); stop the render at the
first drawing defect (one bad drawing would stop a whole story; it is drawn again instead, or left out).

## SW-050: Say What? is drawn with Seedream 5.5, and a scene passes its look at 8 of 10

Date: 2026-12-07. Status: decided by the owner ("I feel like we almost certainly go to a better model we are already
spending 60 dollars or something so the extra few doesn't really matter for improvements and yeah the judge gate
absolutely needs to move up"), after the drawing model comparison (MODEL-1), and confirmed on its price ("Okay that's
not to bad"). Built as MODEL-2 (KI-679 to KI-683).

The comparison drew the same ten of story 1's pictures (four of its people, a pose of each and two places) with four
models, each with the library's own prompt, references and drawing check, for US$0.80 in all. The drawing check
passed FLUX.2 [klein] 4B (the model in use) on 6 of 10, FLUX 3 Klein on 7, FLUX 3.1 on 8 and Seedream 5.5 on all 10.
In the comparison a picture cost about 3.1 US cents with Seedream 5.5 (it charges US$0.008 for each reference; a pose
sends two), 1.6 with FLUX 3.1, 0.8 with FLUX 3 Klein and 0.2 with the model before.

- **Every picture of Say What? is drawn with Seedream 5.5** (`bytedance:seedream@5.5`, the channel profile's
  `production.imageModel`): people, poses, props and places. The approved style anchors are not drawn again: they are
  the owner's approved art, and the comparison drew with them as references.
- **A rendered scene passes its look at 8 of 10** (`production.lookThreshold`; 6 before). A scene whose lowest look
  score is under 8 is staged again once, as before (SW-049).
- **Pictures drawn with the earlier model are drawn again the first time a render asks for them**, with their check;
  each picture's QA record now names its model. One whose redraw fails its check keeps its approved picture and is not
  tried again for this model (nobody is left out for a change of model); one the budget or the provider refuses is
  tried again next time.
- Production's channel gets it as one new guide version, and the work in progress (story 1, the episode) moves to it;
  a channel the seed makes from now on has it from its version 1.

Costs: about 3 cents a picture instead of 0.2. Story 1's next render draws its whole cast again (about 110 pictures and
their checks, US$5 to US$8 more than its render 3); a later story draws only what it adds. The render's estimate
counts the references each picture is painted with, and the pictures it would draw again. The render limit and the
episode budget are the owner's to raise (asked separately). Approved by the owner on 2026-12-08 ("Yes go ahead"): the
limit per render (`ANIMATION_MAX_COST_USD`) from US$12 to US$25, set the same day, and the episode budget from US$88 to
US$160, which the owner changes on the episode page.

Alternatives not taken: FLUX 3.1 (8 of 10, about half Seedream's price); FLUX 3 Klein (7 of 10); keep the model and
raise only the pass mark (more pictures rejected and redrawn with the same faults); draw the whole library again at
once (pays for pictures no story asks for).

## SW-051: A scene never shows one drawing twice, and each person keeps one head size in every pose

Date: 2026-12-08. Status: decided by the technical lead within the owner's standing instruction after story 1's fourth
render ("Yeah it's getting closer but still no where near keep working"). Built as STAGE-1 (KI-690 to KI-693).

Render 4 (the first on Seedream 5.5) fixed the drawings: no extra arms, no floating objects. Its scenes still scored
under 8 for how they were staged. Its stills showed four faults that code can rule out:

- **Never the same drawing twice in a scene.** Two crew members are the crew's two characters ("-1" and "-2"), never
  one character twice. A repeat the choreographer asks for is played by another member of the crew or group not yet
  on stage, with the pose it asked for; with none, it is left out. The staging prompt says so (staging-4).
- **One head size per person, whatever the pose.** Each pose is measured against the person's standing drawing (head
  width and body area against the picture's height, the milder of the two) and drawn at that share of the actor's
  height: a seated judge at about 0.8, a crouching mechanic at about 0.8. Measured on the pictures a render already
  downloads, so nothing is drawn again and nothing costs more.
- **People stay readable at night.** A time-of-day grade colours the place in full and the people at 45% of it.
  The palette, the white screens and the logo are unchanged; this is the stage's lighting only.
- **Someone is on stage from the first frame** of every story scene on a channel with people in every shot.

Alternatives not taken: ask the picture model for poses drawn at scale (it fills each picture whatever it is asked);
leave the repeat to the look judge's re-staging (render 4's one re-staging did not remove the clones); no grade on the
people at night (they would look pasted on a night set).

## SW-052: A shot happens where its action happens, with the story's people, and the rules a hand-made cut kept are code

Date: 2026-12-08. Status: decided by the technical lead within the owner's instruction after watching story 1's render 4
("let's try and make the perfect video now based on what we've generated, and then we can retroactively like add the
system that created that"). Built as CUT-1 (the cut) and CUT-2 (the rules; KI-697 to KI-703).

The owner named five faults in render 4: people posed sitting with no chair, a helicopter in an office, the story
cutting back to a generic office with two officials who are not its protagonists (the helicopter people), people moving
between shots in one place, and too little variety. CUT-1 re-directed story 1 by hand from render 4's own drawings, sets
and props (no new spend): 112 scenes over the same narration, each staged where its narrated action happens (the
hangar, the depot roof, the counting centre, the forest, the map, the court), the robbers and the police on stage in the
shots about them, the review official only in the review, blocking kept between shots in one place, only poses whose
seat or desk is drawn. What the cut did by hand is now the system's rule:

- **Place follows the action.** The art director casts one set for each place the action happens, the same set each
  time the story comes back (it no longer asks for "few sets, two or three places"). Who reported or reviewed something
  is the narrator's to say: the choreographer stages the event itself with the story's own people, never a reader,
  reporter or official standing in for the source (art direction 1.5, choreography 2.8, the look judge's re-staging 1.8;
  the History & Economics prompts are word for word as before). KI-697.
- **A vehicle only where one can be.** Code drops a vehicle prop from a set that is a room, and one whose kind the set
  already has painted in (`stage/places.ts`, with a note), before the scene is spaced. KI-698.
- **A seat under every seated pose.** A pose drawn alone that sits, or works at a desk, table, bench or counter, is
  drawn with that seat or furniture; the drawing QA (1.10) and the one-time re-check of approved drawings (1.1) name a
  person sitting on air. KI-699.
- **Same place, same spots.** A person on stage in a place the story was in before stands where they stood then (the
  scene builder carries each place's blocking forward). KI-700.
- **A character's base drawing carries nothing**; what they carry comes with the poses that use it. KI-701.
  Since 2026-12-11 (the re-check 1.3) the base drawings approved before this are asked too and drawn again
  empty-handed, their poses with them. One whose redraw does not pass keeps the picture it had when it was marked only
  for what it holds: a thing in the hands is better than the person missing from every shot. SW-049's rule that a
  person whose redraw fails is left out stays for every other defect.

Alternatives not taken: re-render story 1 with new drawings (spend, and the faults were in the staging, not the
pictures); ask the look judge to catch these after the video (SW-049: fixed where they arise, so the video is rendered
once); a per-place set count limit (a story with one place would be forced into others).

## SW-053: Only who is there, nothing drawn as a caricature, and pieces of the set in front of people

Date: 2026-12-09. Status: decided by the technical lead after the owner stopped the hand-made cut of story 1 at its
first scene ("this is literally the first scene this is just unacceptable"): the masked man setting down the fake
bombs in front of the two hangar crew, who stood by with arms folded, his body over theirs. Built as CUT-3 (KI-704 to
KI-712).

- **Only who is there.** The choreographer stages only the people who would be there at that moment; a crime done in
  secret has no onlookers. The look judge marks someone who would not be there (WHO:) and one person drawn over
  another (OVERLAP:) as defects (choreography 2.9, look judge 1.9). KI-704.
- **No caricature.** A face or a mask drawn as a racial caricature is a drawing defect whatever the brief says, in the
  drawing check (1.11) and in the one-time re-check of approved drawings (1.2). Render 4 drew a robber's balaclava as a
  black face with big pale lips; the cut does not use that drawing. KI-705.
- **Pieces of the set.** A prop can be a piece of the set itself (`piece`), drawn with no shadow of its own, so a closed
  door, a roof without the helicopter painted on it, a counter's front or a dock's rail can stand over the set and in
  front of the people behind it. The hand-made cut uses them; making them in the pipeline is open (KI-707, KI-708).
- **A cut goes back to the owner only after a strict independent look.** Every scene of the re-staged cut is drawn as
  three frames and checked by reviewers who see the pictures, not the plan, and what they flag is fixed before the owner
  sees it.

Alternatives not taken: a new render for new drawings before fixing the staging (spend, and most faults were placement
and scale, fixable with the drawings there are); leaving the caricature to the look judge (it scores style and passed
it).

## SW-054: People come on at a side, a bubble's thing appears with its bubble, a set fills its picture, a retry is never told what it would draw, and a cutaway forgets no one

Date: 2026-12-09, the cutaway rule added 2026-12-10, never through someone 2026-12-11. Status: decided by the technical lead after the owner asked for
the mistakes of story 1's hand-made cut to be built into the system so they do not come back ("Lets put some real work
into this so we don't have to deal with it in the future"). Built as CUT-4 from what the technical lead's own
scene-by-scene check of the cut found and fixed by hand: KI-719 to KI-724 are what it fixes; KI-714 to KI-718 and
KI-725 to KI-742 hold what the cut placed by hand and the system does not do yet.

- **On and off at a side.** Every person stands on the floor line, so one who comes on from the top of the frame passes
  through whatever the set draws above them, and one from the bottom through the floor (the cut had two robbers drop
  through a cage onto a balcony). A person comes on and goes off at the nearer side; things are still thrown or
  dropped in, as props. `applyStagingRules`, with a note.
- **Never through someone** (added 2026-12-11, KI-749; LIVE at `b311542`). A walk on or off is one drawing sliding between the frame's edge
  and the walker's spot, over or under whoever stands on its way: render 4's young officer walked off through the man
  beside him, his legs between the other man's, and story 1 rebuilt from render 4's drawings had 12 of its 46 walks
  off and 5 of its 19 walks on cross someone in the frame (a man walked on through the seated man in the police
  office). Each walk is now played frame by frame as the renderer draws it, everyone else's walks and pops as well
  (one function for both, `actorMotionAt`), and one that overlaps someone at one height in the frame by more than a
  fifth of the narrower, beyond what the two overlap standing, is a pop where they stand instead: they grow in or
  shrink away, as most people already come on. A walk off the build added before a cut goes by the other side where
  that passes no one; a side the choreographer chose is never turned round, since it may lead to a door or a vehicle
  the set paints there and doors are not read yet (KI-727). A shrink away moves without overshoot (the cartoon's exit
  spring drew the drawing upside down for a few frames). `waysClear` in `stage/places.ts`, with a note. Story 1: 11
  walks off and 5 walks on become pops and one walk off goes by the other side; nothing else changes. Not taken: the
  camera's view as what counts (the camera is not final when the build decides; story 1's final cameras showed every
  crossing the frame did); walks at a person's own pace, so two leaving together walk side by side rather than both
  pop (it changes the look of every walk, and a longer walk crosses more people: KI-789); delaying the one behind.
- **What a bubble holds comes and goes with it.** A prop shows at its full size from its first key while its bubble
  springs open from nothing, so a prop put in a bubble on the same word was seen outside it, stuck on the scenery (the
  GPS on a tree). A prop whose first key lies in a bubble now appears once the bubble has opened (`BUBBLE_OPEN_MS`,
  400 ms: the appear spring reaches 95% of the size at 167 ms in the cartoon motion and at 400 ms in the calm one),
  its keys moved later together and never past the scene's end; a bubble that a prop ends in stays to the scene's end,
  since a prop never leaves. `bubbleContents` in the planner, with a note.
- **A set fills its picture.** The set prompt (where the anchors are style only) says the place fills the whole
  picture to every edge. Every set painted, and every approved set when it is used again, gets a pixel check
  (`paperChecks`): near white flooded in from the picture's edge that covers at least 60% of the edge and 10% of the
  picture fails. Story 1's depot cutaway measured 25% of the picture and all of its edge; its eleven other sets at
  most 0.8% and 4.3%. A picture on paper is painted again without paying for its vision check. An approved set on
  paper is painted again once: a redraw that fails its check keeps the approved picture, marked `paperRedraw`, and is
  not tried again (as a redraw for a new image model is). A place asked for as white or blank (a white backdrop, snow,
  fog) is not checked.
- **QA 1.12.** Where the anchors are style only: a pose that raises, holds or uses a thing with an empty hand is a
  drawing defect (story 1's "stamp raised" pose was an empty raised fist); blood, wounds or gore the brief does not ask
  for are a drawing defect; and a prop or a set is searched for its own defects (`objectDefects`: red drips running
  down a box, a place standing on blank paper), any one of which fails the picture.
- **A cutaway forgets no one.** The rule that keeps people on at a cut (CUT-3) looked at the shot before only, so after
  one shot somewhere else the people of a place grew in from nothing again when the story came back (story 1's court:
  the judge, the prosecutor and the clerk after a two-second cut to a radio listener). Who stands in each place is now
  kept until the story comes back to it, however many shots of other places come between, and a person seen in another
  place has left this one (`standingByPlaceAfter`, `standingIn` in `stage/places.ts`). On story 1's cut, 13 more
  scenes keep their people on at the cut (57, not 44).
- **A retry is never told what it would draw again.** The image model draws whatever it is told of. Blood or drips
  are told as "draw everything clean and whole" (`GORE_RETRY`), a set's paper as "draw it as a full scene to every
  edge" (`PAPER_RETRY`). The rule that turns a reason naming a vehicle or a hangar into "draw only the person" now
  applies to people only: a helicopter prop's or a hangar set's retry was being told to draw a person.

Alternatives not taken: filling a set's paper with a ground colour at render time (the colour is a guess between sky
and ground, day and night; the cut did it by hand for its one set); a vision-only paper check (the pixel check costs
nothing and is certain on the case seen); repainting every approved prop for gore now (the re-check of approved
drawings covers people only; extending it is KI-717).

## SW-055: Finished episodes are made in 4K, and the presenter asks viewers to subscribe once, straight after the first story

Date: 2026-12-10. Status: decided by the owner ("4k scaling and telling people to subscribe somewhere throughout the
video generally in the first 30% I guess but not to early maybe after the first story"). Built as 4K-1 and CTA-1.

- **The episode's master is 2160p** (`publishing.resolution = '2160p'` in the channel profile; absent: `'1080p'`, as
  before). The stories and the presenter's segments are still rendered at 1920×1080: the assembly scales the joined
  picture to 3840×2160 (lanczos) and then burns the captions, so the captions are drawn at 2160p and stay sharp. A
  channel with no caption look has its picture scaled alone. A vertical format keeps its size.
- **The encode.** x264 at CRF 20 (18 at 1080p), preset medium, with a peak rate set from the episode's length so the
  file fits one upload of 4.5 GB (storage takes at most 5 GB in one upload): about 16.6 Mb/s for a 35-minute episode,
  never over 40 Mb/s. An episode too long for 6 Mb/s at that size (about 95 minutes or more) is made at 1080p, with a
  note. Measured on 60 s of story 1's render 4 on 4 cores: 2160p at CRF 18 took 148 s at 16.6 Mb/s, at CRF 20 136 s at
  12.7 Mb/s; 1080p at CRF 18 took 46 s at 5.9 Mb/s. Production has 32 vCPU.
- **The master's size is recorded on the cut** (its manifest's `master`). An assembly reuses an earlier cut only when
  that cut was made at the same resolution, and the final check holds the master to the size it was made at. At
  1080p the encode's arguments are unchanged, so nothing already assembled is made again.
- **One ask to subscribe** (`publishing.subscribeAsk = 'after-first-story'`; absent: no ask). The episode's writer
  opens the first transition (T1, from story 1 to story 2) with one short line in the presenter's own words, at most 16
  words, that asks the viewer to subscribe; T1's word aim rises by 10. In a four-story episode that is about a quarter
  of the way in: after the first story's payoff, not in the intro. The frame's checks fail a frame with no ask, with
  more than one, with one outside T1, or with one in a block that cites a claim; an ask over 16 words, or one at the end
  of T1 rather than its start, is a warning. The fact check and the repair are told of the ask. The Judge reads the
  transitions criterion with it (rubric `+subscribe`): the line is judged on being brief, warm and in his voice, not as
  a cliché.
- **Said, not shown.** No subscribe button or text appears on the screen: Say What? draws no words (SW-031), and the
  white-screen design is the owner's. An animated button would be the owner's call.
- **Production's channel gets both as one new guide version**, and the work in progress (story 1 and the pilot
  episode) moves to it, as SW-050's did. A channel the seed makes from now on has both from its version 1. Any other
  channel is unchanged until a person sets them.

Costs: nothing paid per episode. The encode takes longer, and the master is about two to three times the size
(13 to 17 Mb/s against 6). The Gate 2 pages play a 1080p copy made from the master's own picture (4K-2, about
2.8 Mb/s), and approving uploads the master (KI-751).

Alternatives not taken: rendering every story and segment at 3840×2160 (about four times each render's time and
memory, for pictures the scaling already gives); an ask in the intro (the owner asked for after the first story); an
ask in the conclusion (outside the first 30% the owner asked for); a fixed line written by code (the owner's
presenter speaks in his own words everywhere else; the checks hold the line to one short ask in T1).

## SW-056: Furniture in front of people is cut from the set's own picture, by free local models in the server's image

Date: 2026-12-11. Status: decided by the technical lead (engineering autonomy: no spend, no new service, nothing the
owner approved changed), so that a shot's people can stand behind a set's dock, counter or table as the hand-made cut
of story 1 stood them: SW-053's pieces of the set, made in the pipeline. Built as KI-787 (KI-708 fixed; KI-788 found
and fixed with it).

- **What is cut.** A solid thing the set's reading names (KI-709) whose front meets its floor in front of the floor's
  feet line, by more than 8% of a standing adult's height there, is cut from the set's own picture as a piece: the
  things joined to its foot, no further back than the nearest depth at which it is a thing of its own. Two local
  models read the picture: a cut-out mask (BiRefNet_lite, MIT) and a depth map (Depth Anything V2 Small, Apache-2.0).
  A desk whose front is at the feet line is not cut: someone at it stands in front of it.
- **When it is not cut**, the set is staged as before (its people kept clear of the thing, KI-709) and the render's
  progress line says why: a picture the mask reads as mostly things (story 1's depot drawn cut open, 74%), a thing it
  does not see at its foot, one joined to what is beside or behind it at every depth, or one so tall it would hide
  most of a person behind it. A piece is never guessed.
- **How it is drawn.** Exactly where it is in the picture, at its size, with no shadow and in the set's own grade (the
  cast's light and shade are the cast's), over the people standing behind it and the props ending on the floor behind
  it, under what rests on it or stands in front of it. A crouching person or a small bag it would mostly hide stays
  drawn over it. A solid thing with a piece is no longer kept clear: people may stand behind it.
- **Cut once.** The pieces' pictures are kept in the channel's library with a note of the cut, named from the set's
  picture, its reading and the cut's version: the next render of the same set reads the note and runs no model; a set
  painted again or read again, or a change to the cut, is cut again.
- **The models run on the server, free.** They are files in the server's image (about 250 MB), fetched from Hugging
  Face when the image is built and checked against their sha256 (a failed download fails the build, and production
  keeps the version it runs), and run on the CPU by onnxruntime-node, whose CUDA libraries (about 270 MB) are no longer
  downloaded. Their memory is let go after each render's cuts.
- **A set painted again is read again** (KI-788): a set's reading records the picture it was read from and is reused
  only for that picture.

Costs: nothing paid per render. The first render of a set with such a thing spends a few seconds of the server's CPU
cutting it; the image carries the models.

Alternatives not taken: asking the paid vision model for each thing's outline (a call per set, and an outline it
draws is not exact to the picture's pixels); painting the furniture as a drawing of its own (a paid drawing per set
that need not match the set); keeping everyone clear of every thing (KI-709: a shot can stage more people than the
free floor holds, and a defendant belongs in the dock).

## SW-057: White paper a drawing encloses is cleared only where every free local measure says it is paper

Date: 2026-12-11. Status: decided by the technical lead (engineering autonomy: no spend, no new service; it uses the
depth model SW-056 put in the server's image and changes no approved look, prompt or drawing), so that a story's
people stand on its sets without white patches inside them, as the hand-made cut of story 1 drew them. Built as
KI-725 (narrowed).

- **The problem.** A drawing is painted on white paper and keyed out from the picture's edge, so the paper the
  drawing encloses stays: between an arm and the body, inside a bag's handle, between legs joined at the feet. On a
  dark set it shows as a white patch. Story 1's cut cleared 37 drawings by hand.
- **What is cleared.** A near-white region of a person's, a pose's or a prop's drawing, only where all of these hold:
  nothing transparent lies just across the ink round it; hardly anything near-white lies round it (at most 8% of the
  opaque pixels a few pixels off); the depth model, reading the drawing back on its paper, reads it at least as far
  away as the paper, and further away than nearly everything round it (from the furthest tenth of what is round it,
  still 0.3 of the way to the paper); and just under the head, where a white collar shows, 1.2 times as far. The ink's
  anti-aliased edge round a cleared region is un-matted, so no pale halo is left.
- **Why so strict.** Clearing a white thing cuts a hole through a person, which is worse than the patch. On the 319
  drawings of story 1's library the depth reading alone, at half the way to the paper, cleared 241 regions beyond the
  37 drawings cleaned by hand, 44 of them wrong: 28 shirt collars and undershirts under a chin, 9 white steps of a
  stair, 4 white box tops, a shoe's sole and two halves of a helicopter's floats. Each measure above stops a kind of
  them; together they clear none of the 76 white things found among the enclosed regions, and 128 of the 253 paper
  gaps (51%), in 86 drawings, every one of them checked by eye. Tried and dropped: the depth model reading the picture
  upside down or turned (collars still read far, and gaps worse), skin-coloured pixels above a region (beige shirts),
  the ink's thickness round it, the light across the ink.
- **Once per drawing, free.** A render passes every drawing it draws through it; the cleared copy and a note of the
  reading are kept in the channel's library, so the next render reads the note and runs no model. The drawing itself
  is never changed. The model runs on the server's CPU, about 1.2 s a drawing (4.3 s at most here; 209 of story 1's
  319 drawings need it, the others are settled by the pixels alone), and its memory is let go after the fetch.
- **Left** (KI-725 stays open): the other 125 gaps look like white things to every local measure (the depth model
  reads them about as near as a collar). Two ways on, each the owner's to approve, each tested first: a reader that
  knows what it sees (the vision model asked once per drawing which white regions are paper, about US$1 per story's
  cast at most), or drawings painted on a coloured background at the drawing step (a change to how every drawing is
  made).

Costs: nothing paid per render. The first render of a story spends about a second of the server's CPU per drawing,
once.

Alternatives not taken: the depth reading alone (44 wrong of 241); clearing by hand per story (it does not scale to a
channel); asking the vision model now (a paid call per drawing, not approved).

## SW-058: A real private person whose face was never published is never drawn

Date: 2026-12-11. Status: decided by the technical lead (engineering autonomy: no spend, no new service; it lowers the
channel's legal and reputational exposure, follows the hand-made cut of story 1 the owner took as the reference, and
changes no approved look, mascot or drawing). The owner can lift it. Built as KI-728 (LIVE at `119def8`, 2026-12-11).

- **The problem.** Story 1's fourth render drew its getaway pilot in 22 scenes: masked at the controls, ordering
  coffee, in training, standing in the dock. He is a private man, convicted at the trial, whose face was never
  published. Any face drawn for such a person is taken for theirs, and a masked figure in the dock is still him. The
  hand-made cut never showed him (0 of its 122 scenes): his shots showed the empty dock, the helicopter in the sky,
  the counter he ordered at and the people around him, and no one stood where viewers would take them for him.
- **Who is never shown.** A real private person of the last hundred years whom the story picks out as one particular
  person, by name or as the one who did something (the pilot, the gang's leader, a suspect, someone accused or
  convicted, a victim, a witness), and whose face was never published. Never: a public figure in their public role
  (an official, a politician, a famous person, drawn as before as a labelled generic figure), a group, a role
  standing for many (police officers, staff, reporters), or someone the record cannot identify ("a masked man", drawn
  as the record shows them).
- **Who decides.** The art director, in the call each render already makes (`unseen`: the subject and why); the
  call's saved answer is the record. Code ignores what cannot be one particular real person: a subject that does not
  exist, fiction, the presenter, an object, a group. No field of the research or the storyboard tells a private
  convicted man from a role standing for many (story 1's pilot is a role in its storyboard, like its prosecutor), so
  this reading is the model's, as the cast is.
- **What code holds to.** No character is cast for them: one given them anyway is refused, and none is derived. The
  library's drawings of them, by the key their name gives or by their name (story 1's "the-pilot", 22 poses), are
  kept off screen. A scene drops an actor playing them or wearing one of those drawings; the choreographer cannot ask
  for them again, under their old key or for their subject; the staging code falls back on never casts them, and the
  story people it borrows skip them. A shot whose only person is never shown shows its object, as a shot without
  people does (the helicopter in the sky).
- **Who is told.** The choreographer: once in the cast, and on each shot about them, with what to stage instead (what
  they did and where, and the people around them; no one in their seat, in the dock or at the controls). The picture
  judge: someone viewers would take for them is a "WHO:" defect, 4 at most. The rule is in every channel's art
  director prompt (a story of more than a hundred years ago is not concerned).
- **Left.** Someone else drawn where viewers would take them for the person (a new extra at the controls) is caught
  by the prompts and the judge, not by code. A render whose art director call fails stages everyone as before (said
  on its progress line). KI-706 (a disguise in every pose) stays open for the people who are drawn.

Costs: nothing per render beyond a few hundred words more in three prompts (about US$0.001 on the estimate). The
prompt versions move (art direction 1.6, choreography 2.11, look judge 1.11), so a render's saved steps from before
are not reused.

Alternatives not taken: a "never shown" mark in the research or the storyboard (a schema change across three stages
for what one call per render already reads); a rule from the storyboard's cast kind alone (it cannot tell the pilot
from the prosecutor); masking him or drawing him from behind (render 4 did: he still reads as him).

## SW-059: Nothing is left barely in the frame, and the camera may draw back up to a sixth to bring a thing in

Date: 2026-12-11. Status: decided by the technical lead (engineering autonomy: no new service, about a cent once per
set with painted vehicles; it follows the hand-made cut of story 1 the owner took as the reference, and changes no
approved look, mascot or drawing). The owner can change the limits. Built as KI-748, with KI-750 narrowed (LIVE at
`686d458`, 2026-12-11), then KI-750 fixed (LIVE at `04e5a3c`, 2026-12-11: the presenter beat's room).

- **The problem.** A thing the frame's edge cuts to a sliver reads as a mistake. Story 1's reviewers marked a
  helicopter's nose and the tip of its blade at a hangar shot's edge, the top of a bag at the frame's foot and a strip
  of the court's dock, and the hand-made cut moved each in or out by hand. Story 1 rebuilt from render 4's drawings
  had 94.5 s of such slivers over 36 shots: the roof's painted helicopter at the top right of three shots, the tip of
  a blade alone at the left edge of the hangar's, the court's dock and table at its edges.
- **The rule.** A thing is at least a fifth inside the frame or wholly out of it, whenever it is so for at least half
  a second; a fix aims for a quarter in, or wholly out. What counts: the vehicles painted in a set, its solid things
  where people stand, the pieces cut from it, and props at rest. People were kept whole already.
- **A vehicle is in by its body.** The set reading now gives a painted vehicle's body across (its blades and wings
  left out) as well as all of it as drawn; with any of it in the frame, a fifth of its body must be. Measured by all
  of it as drawn, a quarter of a helicopter in at the hangar's left edge was all blade, and the shot still showed a
  blade's line and nothing else.
- **The fix.** The camera of the run of shots the thing is in (one place, joined by cuts that keep the framing) aims
  a little aside, up or down, comes a little closer or draws back, over the whole run or around the moment; of the
  moves that leave nothing else barely in, the one leaving least barely in is taken, then the one leaving least short
  of a quarter, then the smallest. Each moved shot is checked frame by frame: no one cut off, nothing new in the
  narrator's corner or under the captions, still for no longer, the set's edges kept, a plain change of framing at a
  cut kept plain. Where no move does, the shot stays as it was, with a note. The pass comes after the narrator's
  corner is cleared and keeps it as cleared, and the later pass that keeps the sets' lines off him refuses any move
  that leaves a thing barely in (KI-750).
- **Drawing back up to a sixth.** In the hangar, the people stand by the right helicopter while the left one's blade
  sits at the frame's left edge; bringing a quarter of its body in takes drawing back about a sixth, so the people
  are about 16% smaller in those shots. A limit of a tenth left 31.3 s barely in over 12 shots; a sixth leaves 10.8 s
  over 6. Before-and-after stills of the moved shots were looked at: the hangar shows the left helicopter's nose and
  cockpit instead of a blade's line, the court's table and dock are shown properly, the roof's helicopter is wholly in.
- **Left.** Those six shots (two blade tips for about a second, two helicopters about a sixth in, a desk behind the
  narrator, a strip of the dock for 0.6 s), each with a note.
- **The presenter beat's room (KI-750, added the same day).** The narrator's presenter beats are planned after the
  scenes are built, so the room one makes is checked as the build's passes are. Moving people right of his room as
  usual could stand someone in front of the middle of a helicopter painted in the set, undoing the spacing that kept
  them off it: they are spaced right of his room off it where there is room, else the camera eases instead, else the
  planner tries another line. Neither the staging nor the camera's ease may leave a thing barely in that was not: a
  staging that would is not used, and the camera looks a little closer, the thing out. On story 1 rebuilt its beats'
  rooms are as they were; the checks guard the stories to come.

Costs: a set with painted vehicles that was read before is read again once for their bodies (one call per set, about
US$0.01; the set reading's prompt is now 1.4). The scene build takes about 3 s longer, and a render builds up to three
times.

Alternatives not taken: shifting the set under the people (the hand-made cut did, and it slid set pieces behind
people and brought new slivers in: KI-750); measuring a vehicle by all of it as drawn (a blade's line counts as in); a
limit of a tenth on the move (31.3 s left); passes repeated until nothing changes (each one moves the camera further,
with no bound).

## SW-060: A person of the cast stands only in the shots of the people it plays

Date: 2026-12-11. Status: decided by the technical lead (engineering autonomy: no spend, no new service; it follows
the storyboard the owner approves and the hand-made cut of story 1 the owner took as the reference, and changes no
approved look, mascot or drawing). Built as KI-793.

- **The problem.** Story 1's fourth render stood its newspaper reader among the depot staff, the robbers, the bomb
  technicians, the national police and in the radar room, and two masked men in the phone analyst's office: a
  character of the cast in a shot whose people it plays none of, 75 times in that render's staging. The
  art director's plan gave each character one subject of the storyboard; when one drawing stood for several of the
  story's people (the masked man as the robbers, the judge as the appeal judges), only its notes said so. The
  choreographer's cast list showed each character's own subject alone, and no code looked at a shot's people. The
  plan's cap of 12 characters also cut, without a word, the 11 people derived for the subjects no one played.
- **Who plays whom.** The art director lists, for each character, the other people of the storyboard it also plays
  (`alsoPlays`): where the same drawing passes for them (the masked man as the robbers, a judge as the appeal judges, a
  clerk as the couriers), never a person of another kind, place or station (a reader is never a robber, a radar
  operator or a bomb technician). The call each render already makes answers it; its saved answer is the record.
  Code keeps only people of the storyboard the video shows (not the character's own subject again, not the presenter,
  not someone never shown, SW-058), and a group's members play what the group plays. No one is derived for a subject
  someone also plays. A note names any character the cap of 12 leaves out.
- **What code holds to.** On a channel with staging rules (Say What?), a scene drops a character of the cast that
  stands in a shot whose people (its character subjects the video shows, the presenter aside) it plays none of. The
  cast check sends the shot back to the choreographer once, saying whom the dropped one plays, with the keys the
  shot may use: those who play its people first, then the extras, or one new generic person within the extras' limit.
  Never checked: the extras (they play no one), the library's characters outside the plan and new ones asked for (the
  choreographer's call, as before), an ABSENCE shot (told through the people around it) and a shot with no person of
  its own (a legend, a record, a shot about someone never shown).
- **Who is told.** The choreographer: its cast list says whom each character plays ("plays CS01; also CS08"), and its
  prompt has the rule. The people check's reason no longer suggests telling a record "through a clerk or a reader": a
  record is told through the event it tells of, by the story's own people where it happened (SW-052).
- **Left.** Whether the art director lists who plays whom as its notes did is the model's reading, seen on the next
  render. Render 4's staging of story 1, checked with its notes' who-plays-whom (no spend), loses 28 placements (the
  newspaper reader 24 times, two masked men among the caltrop layers no one plays, a national police officer twice
  as the investigator the analyst plays) from 24 shots, each sent back once to be staged again (3 of them left with no one
  until then); 196 are kept. Told the rule and who plays whom, the choreographer should stand far fewer there at all.

Costs: nothing per render beyond a few hundred words more in two prompts and a short list per character in the
art director's answer (well under a cent on the estimate). The prompt versions move (art direction 1.7, staging 7),
so a render's saved steps from before are not reused. A shot sent back costs one more staging call, as any shot the
cast check sends back does.

Alternatives not taken: a rule from the storyboard's cast kinds (it cannot tell the masked man passing for the
robbers from the reader passing for them); allowing any character where a shot has a person no one plays (58 of
story 1's 75 were in such shots); a change of the storyboard's schema to carry who plays whom (the
cast is the art director's, and one call per render already reads it).

## SW-061: A person who sits in a place sits in one drawing there, or stands there throughout

Date: 2026-12-11. Status: decided by the technical lead (engineering autonomy: no spend, no new service; it follows
the hand-made cut of story 1 the owner took as the reference, where a seated person kept one pose (KI-714), and
changes no approved look, mascot or drawing). Built as KI-794.

- **The problem.** Each pose is a drawing of its own, and since KI-699 a seated pose is drawn with its own seat. Story
  1's fourth render, rebuilt by the system, stood people up and sat them down within a shot 18 times and moved them
  from one seated drawing to another 18 times: the chair appeared, vanished or changed with each pose, and a person sat
  on air in the middle of a room where a drawing made before KI-699 had no chair.
- **The rule.** On the cut-out cartoon without a guide (Say What?), a pose sits its person on a seat when its words
  say so (a chair, a stool, a bench; not the floor, the ground or steps, not at a vehicle's controls or in a vehicle).
  Through each visit to a place (its shots in a row; a dip or another scene between starts a new one), a person shown
  seated for longer than standing sits in one seated drawing all through: the one they last sat in there, else the
  one shown longest, a second copy of the same person another where the visit has one. Anyone else stands throughout,
  each seated pose replaced by a standing one of theirs. A seated person pops on and off where they sit (they never walk
  on or off with their chair), turns round no more, and pops away rather than stand up to leave at a cut.
- **Who is told.** The choreographer (staging 8): one seated pose for a person's whole time in a place, or standing
  throughout. Code holds to it either way, so a shot that misses it is corrected, not staged again.
- **Left.** A seated person keeps one pose, so a seated action (a stamp brought down, a jolt of surprise) is not shown,
  and the chair still comes and goes with the person: furniture as a piece of the set that stands before and after
  them stays open (KI-714). A chair drawn into each seated pose can differ from one visit to the next for a person
  drawn more than once.

Costs: nothing per render (code, and a sentence more in the choreographer's prompt). The staging prompt version moves
(staging 8), so a render's saved staging from before is not reused, as with staging 7. Fewer seated poses asked for
means fewer drawn.

Alternatives not taken: letting a person sit down or stand up once per visit (the chair still pops in or out on
screen: story 1's judge would sit through five shots, then stand, the chair vanishing from under them);
keeping every seated pose and drawing the chair as a prop under each (the drawings have their chairs in them, and
their seat heights differ); a reader of the drawings to tell a seated drawing with a chair from one without (the
re-check already draws a chairless one again, KI-699).

## SW-062: Paper the colour of the drawings' own paper is cleared at a lower depth bar

Date: 2026-12-11. Status: decided by the technical lead (engineering autonomy: no spend, no new service; it uses the
depth model SW-057 already uses and changes no approved look, prompt or drawing), after the owner saw white left
between a helicopter's legs in the previews: no artist would fill that in white by accident, so it reads as made by a
machine. Built as KI-725 (narrowed further).

- **The problem.** SW-057 clears the paper a drawing encloses only where the depth model reads it at least as far away
  as the paper. A small or thin gap (between a helicopter's skids, inside a strap's loop, between an arm and the body)
  reads short of that, so about half the paper by area stayed white. A lower bar alone reaches the white things first:
  at the skids' 0.65 of the way to the paper it cuts through shirt fronts under a chin.
- **What is added.** Two tests beside SW-057's, which is kept as it was:
  - *Paper-white.* The drawings are painted on the purest white in them (its least channel about 254, its channels
    within a quarter of a step of each other), where a white thing drawn is a shade off it or a little tinted. A
    region that colour (its channels on average at most 0.4 apart, its least channel on average at least 252.8), with
    nothing transparent across its ink and at most a fifth near-white round it, is cleared at 0.55 of the way to the
    paper (1 just under the head, where a white collar shows), still 0.3 of the way from the furthest tenth of what is
    round it.
  - *Thin edge.* A region whose ink is thin in places, so a little of the outside lies across it (at most a tenth: a
    balance scale's chains, a door pushed open), purer white still (0.3 and 253) and read well past those bars (0.9;
    1.1 under the head; 0.75 from the furthest tenth).
  The test that cleared a region is kept with it.
- **How it was set.** Every enclosed near-white region of story 1's library was judged by eye: 818 regions in 247 of its
  372 drawings, 310 paper gaps, 484 white things and 24 too unclear to call. SW-057's test clears 137 gaps (52% of their
  area); with the two new tests 245 (85%), in 143 drawings, and still none of the 484 white things. Six of the unclear
  are cleared, each seen at full size and each paper: inside a phone cord's coil, between a handset and a face,
  between the rods of a rotor mast. Every region the new tests clear was checked before and after on a dark set: the
  helicopters' skids, the balance scale's chains, the arm gaps of most of the cast. The search for the bars was run
  again with a fifth of the characters held out, five ways and three times over: whenever it picked this strict form
  it cleared none of the held-out white things, and up to 7 when it picked a looser one, so the strict form is kept.
  The nearest white things kept: a shirt front under a chin (0.86 of the way, the bar there 1), a collar point touching
  the outside, the head of a map pin and a canvas bag's inside (both read past the bar, but nearer than their own far
  parts).
- **Tried and dropped.** The depth model reading a close crop round each region (it tells them apart worse). The
  region's colour matched to the drawing's own paper (nothing over the two numbers). The free cut-out model already in
  the image, asked whether a region is background: on the first 95 drawings it read 61 of their 319 white things as
  background (shirt fronts under a chin, a staircase's steps, a chair), and with the colour and depth as well it added
  6 small gaps, for about 12 s of the server's CPU a drawing. A region next to a cleared one across a thin cord or bar
  cleared too: it would cut a white strap, for 2 or 3 gaps.
- **Once per drawing, free.** As SW-057, the cleared copy and a note of the reading are kept in the channel's library.
  The reading's version moves to 2, so each drawing is read again once, at the next render that draws it: 233 of story
  1's 372 drawings need the depth model, about a second each; the others are settled by their pixels.
- **Left** (KI-725 stays open): 65 gaps, 15% of the area: a ladder's rungs, the far gaps of a cage and an arm raised
  over the head, which the model reads as near as the drawing, and paper drawn a shade off white. Where a cord or a
  cage's bars split a gap, one side can be cleared and the other kept. The ways on are SW-057's, each the owner's to
  approve: the vision model asked once per drawing (about US$1 per story's cast at most), or drawings painted on a
  coloured background.

Costs: nothing paid. The next render of each story reads its drawings again once, about a second of the server's CPU
each.

Alternatives not taken: a lower depth bar alone (it cuts shirt fronts first); the cut-out model (above); the paid
reader now (not approved).

Corrected 2026-12-12 (SW-065): five regions counted above as white things are paper gaps (one of them the "canvas
bag's inside": it is the loop under the bag's strap), so the library holds 315 gaps and 479 white things. The 245 gaps
these tests clear are 75% of the gaps' area, not 85%, and 70 gaps (a quarter of the area) are left. The paid reader,
measured since, costs about US$3 to 5 once for story 1's library, not US$1.

Earlier sessions made these decisions, but no log records them. They are
listed so they are not lost. Each needs an entry once someone confirms it or
changes it.

| What | Where |
|---|---|
| Autonomy levels L2 and L3 are declared but run as L1 | `modules/judge/src/autopilot.ts:89` |
| The YouTube Publisher uses raw REST outside the provider registry, and writes `publications` outside the status machine | `modules/judge/src/youtube.ts`; `modules/judge/src/publisher.ts:235` |
| Refresh tokens are sealed with `TOKEN_ENCRYPTION_KEY`, else with a key derived from `DASHBOARD_PASSWORD`, else from a constant | `modules/judge/src/youtube.ts:133-140` |
| The ANIMATED_EXPLAINER script style relaxes four findings | `packages/core/src/contracts/script-style.ts:94` |
| Migration folder names are ordering numbers, not dates: a new folder must sort after the newest (`20261213090000_channel_lifecycle` at `3c5adba`) | `packages/database/prisma/migrations/` |

## SW-063: The build checks more of its own work: back at the cut, off-model drawings, objects after a cutaway

Date: 2026-12-12. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no change to
an approved look, prompt or drawing), on the owner's direction after watching story 1's opening as the system builds it:
"I don't want you checking shit by shot I want the system to be doing that itself for autonomy in the future", and
"ensuring they don't reappear in similar ways on the future regardless of the topic whether it's modern helicopters or
ancient science". Built as KI-795, KI-796 and KI-797, with KI-726 narrowed and KI-791 widened.

- **The rule for this work.** A fault seen in a preview is not fixed in that shot. Its class gets a free, local check
  that any story's build runs, a fix the build makes by itself where one is safe, and a line on the shot's report
  where it is not. No rule names a story, a place or a drawing.
- **No one goes off only to be back at the cut (KI-795).** Someone the choreographer sends off whom the next shot of
  the same place opens on stays to the cut. The continuity check counts someone gone and back within 0.6 s of a
  straight cut as a fault; someone new to the place is an entrance.
  (Superseded in part by SW-088, 2026-12-17: someone new who pops up from nothing where they stand is counted, POP, and
  brought on another way where one holds.)
- **A drawing off its person's model is not shown where another can stand in (KI-796).** A head 1.25 times too large
  for its body or more, against the person's reference drawing, or that much too small where the head's own disc says
  so too. The reference is the base drawing unless most of the person's drawings are built unlike it. The stand-in is
  a drawing of the same person in the same shot that holds them the same way (standing, or seated or low). Where there
  is none the drawing is shown and the report says it wants drawing again: a person missing from a shot is worse than
  one drawn off their build.
- **A head keeps its size at a change of pose (KI-726).** A third measure of the head, the largest disc inside it; a
  pose's scale is the middle of the three. The continuity check counts a head 15% larger or smaller from one pose to
  the next within a shot.
- **An object left in a place is still there after a short cutaway (KI-797),** unless the story showed it elsewhere
  meanwhile, or the people who stood by it have gone and it could be carried. A vehicle or a machine stays: one that
  leaves is shown leaving.
- **Poses drawn stepping or coming in are walks (KI-791),** shown only while their person moves; a step on the spot
  is a beat and stays.
- **How it is measured.** Story 1 is rebuilt from render 4's staging and drawings by the same code a render runs, at
  no cost, and the counts are compared: continuity faults 28 to 20, and none of the 20 is a person's (18 are objects
  the choreography stages in one shot of a place and not the next, 2 are the camera's, KI-760); 5 drawings off their
  model, left out in 11 shots and shown as drawn in 1; 4 people stay to a cut in 3 shots; the two decoy boxes stay
  through a cutaway. 5,481 unit tests, the type check, both builds and the 8 integration files pass.
- **Left.** The drawing step does not yet check a new pose against its person's model, and a pose painted from an
  earlier base drawing stays approved (KI-798). From the owner's watch of the opening: shots with nobody in them
  (KI-799), and white still left in drawings that every free measure reads as a white thing (KI-725).

## SW-064: A shot left empty is counted, and the narrator presents it

Date: 2026-12-12. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art:
the narrator's approved presenting pose and SW-042's moves), on the owner's note after watching the opening the system
built: "a few empty scenes like this one but it's looking really strange keep pushing until the system is basically
flawless front to back I don't want to have to be fixing issues like this throughout the build and future". Built as
KI-799 (narrowed), under SW-063's rule: a check any story's build runs, a fix it makes by itself, a count on the report.

- **What "left empty" means.** A stage shot in which something of the story (a person, an object that is not a piece
  of its set, words on screen, a drawn shape) is in the picture for less than half of its time: the people rule's own
  share (`STORY_MIN_SHARE` is `PEOPLE_MIN_SHARE`), measured on the scenes as built, after every rule that can take
  someone out of a shot (`stage/empty.ts`).
- **At source, as before.** A shot that breaks the people rule is still sent back to the choreographer once, inside a
  render. This decision is for what is left after that, and costs nothing.
- **The narrator stays for it.** He takes no optional step-aside (a climax, a wide opener, an insert) in a shot left
  empty. An absence that must be stands (a template scene, his zone blocked, the look).
- **He presents it.** On a channel whose narrator has modes he steps in large for each run of empty shots inside one
  of his windows, from the first cut to the last, in his presenting pose, a hand held out to the place: a spring from
  his corner and back, a slide in from the frame's left edge or out past it where his window starts or ends there.
  Room beside anything that comes into the shot late is made as for any presenter beat; with none he does not step in.
  He does nothing else in place meanwhile.
- **Not one of the profile's beats.** The profile's count, share and longest presenter beat are for the beats he
  chooses from the lines. His other moments keep their gap from these as from any.
- **Counted.** The story's presenter report carries `emptyShots` (how many, how many presented), each such shot's row
  says which, and the presenter check's detail gives both numbers. One not presented is named with why: he is away,
  the run is under 1.5 s (`NARRATOR_MODES.presenterMinMs`), or there is no room.
- **A spring keeps out of the captions' band on the way.** Each of his sizes keeps his art out of the band where he
  stands; on a straight way between his corner and a large size a held-out hand passed the band's corner for 2 to 4
  frames, by a few px. A frame on the way now keeps left by what takes its art out again, never further than its two
  ends keep out themselves (`modeFrames`). Frames that kept out are as they were, so no passing render changes.
- **How it is measured.** Story 1 rebuilt (no spend): 8 of its 107 stage shots are left empty. Over render 4's narrator
  plan he presents 6 of them in 5 beats; 2 fall where that render's narrator was away. The opening was rendered again:
  the depot yard at 0:22 is presented.
- **Left.** Things that fly are not staged in the sky: the direction for a shot whose people are never shown asks for
  "the helicopter in the sky", and large objects are grounded (since SW-066 an aircraft is staged in flight). A shot he
  is away in is counted, not presented.

## SW-065: A reader that knows what it sees is asked about the white the local tests leave

Date: 2026-12-12. Status: built by the technical lead and left OFF; switched on in production on the owner's yes on
2026-12-13 at 04:43 UTC, with `claude-opus-5-5` ("Yeah that's fine you can switch the gap render on"). Switching it
on was the owner's to approve: it is a paid call for every new drawing, and once for each drawing a library already
has. On the owner's note after watching
the opening the system built: "There is some more white to clean up I just saw ... keep pushing until the system is
basically flawless front to back I don't want to have to be fixing issues like this throughout the build and future".
Built as KI-725 (a reader for what is left), under SW-063's rule: a check any story's build runs, a fix it makes by
itself, a count on the report.

- **The problem.** After SW-057 and SW-062 the paper left in story 1's drawings is paper the free depth model reads as
  near as the drawing: a ladder's rungs, the far gaps of a cage, the loop under a long bag's strap, the air beside a
  climber on a staircase, an arm raised over the head. Every free measure tried reads those as white things (SW-062,
  "tried and dropped"). A person tells at a glance; so does a model that sees the picture.
- **What is built.** Where a render is given a model for it (`ANIMATION_GAP_READER_MODEL`; unset, nobody is asked),
  each drawing it reads is put to that model after the local tests, about the regions they left white: enclosed (at
  most a tenth of the outside across the ink), at least 600 px of a drawing 950 px long, the largest first, at most
  twelve a drawing. It is shown one picture: the drawing on white twice, side by side, as drawn and with up to six
  regions filled with flat colours (red, blue, green, orange, magenta, cyan). For each colour it says what the white
  there is, then GAP (bare paper seen through an opening of the drawing), THING (a white part of what is drawn) or
  UNSURE. Only a GAP is cleared. It is told to say GAP only when it is sure: a wrong GAP cuts a hole through the
  drawing, which is worse than leaving a gap white.
- **Once per drawing.** Its answers are kept in the drawing's note beside the cleared copy (SW-057), so a later render
  asks nothing about that drawing. A question that got no answer (the call failed, or the render had no money left for
  it) leaves the note unmarked, and a later render asks again. A change to the question or the picture (the reader's
  version) has each drawing asked about once more.
- **Under the ceiling.** The reader's calls are on the render's ledger like any other and count toward its ceiling.
  Three limits hold before each call: its estimate, with the reader's calls in flight and its finished ones, stays
  within 15% of the render's ceiling; the ceiling has room for it beside what the render's estimate says the rest of
  the render still needs (the look review, its redraws and the re-staging come after the files); and a call without a
  price is not made. It is never a reason to fail a render: without an answer a drawing stays as the local tests left
  it, and the render's progress line says how many questions were not put.
- **How it was measured.** On story 1's library, where every region was labelled by eye (SW-062): the regions a reader
  would be asked about (397 in 169 pictures with no cap; 163 pictures of 158 drawings under the cap of twelve) were
  put to four models as blind readers, each seeing only the pictures and the question. Where a strong reader and the
  labels disagreed the region was looked at again at full size, and five labels were wrong: the loop under the long
  canvas bag's strap, an opening in a chair's back, and three gaps beside and between a staircase's balusters. So the
  library holds 315 gaps and 479 white things, and SW-062's tests clear 245 gaps, 75% of the gaps' area (not the 85%
  recorded there). With the reader as it would be asked: the two strongest models 290 of the 315 gaps and about 99% of
  their area, and no white thing; a cheaper one 277 and about 95%, and no white thing; the cheapest cleared a white
  thing (a map pin's circle) and is not to be used. With no cap, one of the two strongest (`claude-opus-5-5`) made one wrong
  GAP in 340 white things (a baluster's white face, 1,196 px, in the one hard drawing: a figure on a white
  staircase); the cap leaves it unasked. The production code was then run on the drawings with a stand-in for the model: it asks about the same
  regions in the same colours, its pictures identical to the measured ones.
- **What the measurement is not.** The readers were free helpers of the build, not the production call (one picture, a
  system prompt, a structured answer, effort medium). The first paid render's answers are logged region by region and
  are to be scored against the labels before these figures are relied on.
- **Which model.** The setting names it, so the choice is explicit and does not move when the writing model does. Of
  those measured: a model of the writing model's class (`claude-opus-5-5`) for the most white cleared, or the cheaper
  `claude-sonnet-5-5` at half the price for about 95%. The reader changes drawings, so it counts as a maker: the
  episode QA's model must differ from it (`QA_MODEL`'s startup check).
- **Cost.** A question is about US$0.02 to 0.04 on the stronger model (US$0.038 as the check before each call prices
  it), half that on the cheaper. Story 1's library needs 163 once: about US$3 to 5 (about US$2 on the cheaper), of
  which one render's share (15% of a US$25 ceiling: US$3.75) may leave some for the next render (since SW-091 the
  drawings likeliest to hold paper are asked about first). After that a render pays for its new drawings only, a few
  cents.
- **Left.** Regions under 600 px (a gap between fingers) are not asked about. A drawing whose question fails every
  time is asked about again by each render (a few cents each). The AI's batch service would halve the
  price and needs the reading split from the asking. New drawings painted on a key colour instead of white would leave
  nothing to ask about: that needs a paid look test (about US$0.60) and the owner's yes.

Alternatives not taken: the reader on whenever the AI provider is real (a paid step nobody approved); the writing
model used without naming it (the reader's accuracy would change with a setting made for something else); every
region asked about (the small ones are where the one wrong call was, and cost the most for the least white); a
separate, owner-started job for a library's first reading (cleaner accounts, but two ways to do one thing: it can
follow if a render's share proves too small).

## SW-066: An aircraft the story shows in the air is staged flying, and code decides where and how

Date: 2026-12-12. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art),
on the owner's note after watching the opening the system built: "a few empty scenes like this one but it's looking
really strange keep pushing until the system is basically flawless front to back I don't want to have to be fixing
issues like this throughout the build and future". Built as KI-802 (narrowed), under SW-063's rule: a check any
story's build runs, a fix it makes by itself, a count on the report. It amends SW-048 ("a vehicle ... standing on the
floor behind the people") for an aircraft in flight, and nothing else.

- **Why the yard was empty.** After story 1's early renders drove a car across the sky and hung a helicopter over a
  hangar (KI-612; the owner: "These sort of multiple limbs floating cars issue should never occur in the final
  system"), every prop was put under gravity: it rests on a surface, moves along the floor or is thrown in an arc, and a vehicle stands on the
  ground. That left no way to show a helicopter flying, which is what story 1 is about: its storyboard has the stolen
  helicopter in the air in eight shots, the choreographer staged none of it, and those shots came out as a place with
  nobody in it. The hand-made cut the owner approved (CUT-1) shows it flying.
- **What flies.** An aircraft, by what its name calls it: a helicopter, an aeroplane, an airship, a hot-air balloon.
  Nothing else: a car or a box asked to fly stays on the ground as before, so the fault the grounding rules were made
  for cannot come back.
- **Where.** Only in a set whose picture shows open sky. The picture is measured, not described: the free local depth
  model reads sky as the far plane, so the sky is what is far from the picture's top edge down, across most of its
  width; the measure is kept with the picture and made once. Never in a room, and never where the set already has
  that kind of aircraft painted in: there it is left out. In a set that shows no sky (a forest, a street between
  walls) it stands on the ground where its path touches the ground, and is left out where it never does: the place
  without it is a picture, an aircraft hung over a ceiling is not. On an insert card it is shown still.
- **How.** Inside the picture's sky, above everything standing in the set and never lower than the middle of the
  picture; small, because it is far off (0.6 of its size on the ground, at most 0.8 of the sky's height and half
  the picture's width, one size for a place; under 6% of the frame's height it would be a speck and is left out);
  level; behind the people; nose first on every leg of its path: mirrored where its drawing faces the other way
  than it goes, turned round where it goes back. A helicopter's front is read from its shape for free; any
  aircraft's is also asked of the cast review, in the call it already makes. On the ground, for a take-off or a
  landing, it stands on the floor line at its full size, right of what the narrator keeps clear, and it shrinks as
  it climbs. Nothing comes on out of thin air: what is inside the picture at its first key is there from the first
  frame. A shot with nobody on its stage is its flight's: the flight sets off with the shot and ends with it. An
  aeroplane never hangs still in the air. The renderer moves it at an even speed with a gentle rise and fall.
- **From shot to shot.** Where a thing is in its place is the truth every shot of the place shares, so a flight is
  never moved or resized for a camera. At a straight cut within one place it carries on exactly from where the shot
  before left it: the same spot, the size it was drawn, the way it faced, its rise and fall unbroken. What hung in
  the air does not take off again, what stood on the ground lifts off from where it stood, and what the next shot
  stages standing comes down to it. Where it must turn round to set off, it holds for a beat (0.3 s) and turns
  then, as a person standing there does: a thing mirrored in the cut's own frame reads as a jump. One left hanging
  in the air, or landed, is still there in the next shot that staged none, framed as that shot frames its own
  staging (a close shot of the people under it may show little of it).
- **The camera.** A shot that stages a flight shows the whole place, its sky with it, pulling back where it opens
  on the framing of the shot before. No later pass may cut the flight off: the joins at cuts, the frame's edges,
  the narrator's presenter beats, the lines of the set, and the cut-ins that break a long hold (none while it is in
  the air). Once every camera is final, and again after the narrator's presenter beats, a last guard puts a camera
  that still cuts a flight off back on the whole place; what is cut off even so is counted. The first build
  instead refitted each flight to each shot's camera, which made it jump in size and place at a cut: the place's
  own coordinates are the truth, and the cameras give way.
- **The narrator.** His corner is not clear of an aircraft standing or landed in it, as of any large object; one
  passing through the sky over it is no bar.
- **The people rule.** A shot of an aircraft in flight needs nobody on the ground: its people are aboard. While it is
  in the picture it counts as the story's people being in the shot, so the shot is not sent back to the choreographer
  for want of people, and it is not a shot left empty (SW-064).
- **The prompts.** On the cut-out cartoon without a guide only. The choreographer has the placement "flies" for a
  prop marked FLIES in the cast; the art director casts an aircraft for the shots that show it flying too, and keeps
  a vehicle the story moves out of its set's picture; the look judge takes an aircraft in the open sky as flying, not
  as a floating object or a fault of scale; the cast review says which way each aircraft's nose points. Each new line
  names the older rule it is the one exception to, and the older rules stand word for word. Every other channel's
  prompts are byte for byte as they were. Such a render's checkpoint version changes, so staging saved before this
  is not reused.
- **Counted.** The 'flight' check (information, like the continuity check): how many aircraft are in the air and in
  how many shots, how many stood on the ground instead, how many were left out, how many fly as drawn because their
  front is not known, how many the frame cuts off; each on its scene's row with the reason. The continuity check
  holds any large object to a straight cut within one place (drawn a tenth or more larger or smaller: SIZE;
  mirrored: TURN), and does not hold what hangs in the air to a cutaway: gone when the story comes back, it flew
  on; there when it was not, it flew in. One standing on the ground is held like any large object. Where a shot's
  flight could not be flown and the shot still breaks the people rule, the re-staging brief says that nothing can
  be flown in that set, so the choreographer stages the story's people on the ground instead of asking again.
- **Reviewed before shipping.** Two independent reviews of the first build (one of the geometry and the renderer,
  one of the wiring) found faults at cuts: a hover low in the picture not carried over, a leg flown tail first, a
  size that jumped, an aircraft coming on out of thin air, a cut-in cutting a flight off, skies not read again
  after a drawing was painted again, another look's render reading skies. The tests that run a flight through the
  whole scene builder then found two more: a carried aircraft mirrored in the cut's own frame, and a hovering
  aircraft counted as vanished after a cutaway. All were fixed before anything shipped, each with a test; the last
  guard's test fails when the guard is taken out.
- **How it is measured.** Story 1 rebuilt (no spend). With nothing staged to fly its 107 scenes are byte for byte as
  they were. Its 14 sets measured: the three roofs show sky a third of the picture deep, the depot yard and the police
  hangar's forecourt about a sixth; the map, the forest edge and every room none. With the helicopter staged by hand
  as the new rule asks: over the depot yard it crosses the sky at 24% of its size on the ground, mirrored to go nose
  first, the camera on the whole place, and the yard at 0:22 is no longer a shot left empty (8 of 107 to 7); over the
  roof it is left out and counted, because that set has the helicopter painted in. The yard shot was rendered from
  the fixed code and looked at: the helicopter crosses the sky nose first. Nothing else in story 1 changes size or
  is mirrored at a cut (the continuity count is as it was). In production it shows only in a fresh render, which is the
  owner's to start.
- **Left.** A library set with the story's aircraft painted in (story 1's two roofs whose words have it, and the
  police hangar with two others): the landing on the roof and the lift-off are still not shown, and the roof still
  shows the helicopter after it has left (KI-803; since SW-067 such a roof is staged in a twin without it). Nothing flies but an aircraft (a rocket, a drone, a bird). The choreographer's
  first brief does not yet say which sets show open sky. A standing aircraft is not yet something the people are
  spaced around. The painter is not told which way to draw an aircraft facing, and a ground vehicle is drawn as it
  was painted, whichever way it drives. A helicopter's front read from an unusual drawing can be wrong. A set that
  is nearly all sky may read as no sky. A turn round is a snap of the picture, as a person's is.

Alternatives not taken: flight wherever the choreographer stages it (the car in the sky and the helicopter hung over
a hangar: the fault the grounding rules were made for); the art director's word that a place is outdoors instead of
the picture's own sky (a yard under trees is outdoors and has no sky to fly in, and the picture is what the viewer
sees); a painted picture of each flight (new paid art for every such shot, and not the channel's cut-out look); the
choreographer sizing and turning the aircraft (sizes and facing are code everywhere else, and a model's sizes were
the toy cars of render 3); a paid vision call for which way an aircraft faces (the shape gives it free, and the
review sees the drawing anyway).

## SW-067: A vehicle the story casts is never also part of a picture it is staged in, and a thing is one size in a place

Date: 2026-12-12. Status: decided by the technical lead (engineering autonomy: no new service, no new art direction,
no paid call in a render that needs none; a story that stages its own vehicle in a library place painted with one has
that place painted once more, a few cents, once per place), on the owner's note after watching the opening the system
built: "a few empty scenes like this one but it's looking really strange keep pushing until the system is basically
flawless front to back I don't want to have to be fixing issues like this throughout the build and future". Built as
KI-803 and KI-804, under SW-063's rule: a check any story's build runs, a fix it makes by itself, a count on the
report. It finishes what SW-066 left open (a library set with the story's aircraft painted in).

- **Why the roof showed no landing.** The library's depot roof was painted from the words "Flat depot roof with the
  glass pyramid in the middle above the atrium, helicopter to one side": the robbers' helicopter is part of that
  picture. Story 1 casts that helicopter as a prop, lands it on that roof and lifts it off again, and each of those
  shots lost it: a prop of a kind its set has painted in is left out (two helicopters on one roof would be worse),
  and the choreographer is told not to stage one there. So the painted helicopter stood still through the take-off
  the narrator describes, was still on the roof after the story said it had gone, and was another drawing than the
  one that flies in the other shots. A set painted new is described without the vehicles the story moves (SW-066),
  but a set reused from the library was painted before this story was known.
- **The rule.** A vehicle the story casts as a prop is never also part of a picture it is staged in. It is decided
  before anything is staged, from the words each picture is painted from (the library's for a set it has, the art
  director's for a new one). Where those words have one vehicle standing in the picture that the story casts a prop
  of, the story is staged in a picture of the same place without it. For a library set that is a twin: a set of its
  own beside the first, painted once from the art director's description of the place with the vehicle left out of
  the words, kept in the library, and reused by every later story that needs it; the first picture stays as it is
  for stories that cast no such vehicle. For a set this render is yet to paint it is the same set, described without
  the vehicle. An image model paints what a "without" names, so the description says nothing of the vehicle at all.
- **Where not.** Where the words name several of the kind ("two helicopters inside"): those are the place's own, and
  a hangar without its helicopters is another place; a prop of the kind is left out there, as before. Where the
  story casts no vehicle of that thing: the painted one is scenery (a platform painted with a train is as it is for
  a story that casts a fire engine, which may stand on it). Where the words only mention the thing without standing
  one in the picture ("a painted spot for the helicopter", "a helicopter pad", "no cars"): said in a note, left as it
  is. Where the description is of nothing but the vehicle. And only vehicles: a desk or a table painted into a room
  is the room's.
- **Reading a place's words.** A vehicle the words name stands in the picture only where nothing says otherwise. Not
  after "after", "before", "once", "minus", "until", "without", "like" or "than" ("the roof after the helicopter
  left"); not where the words say it is not shown, gone, left, away, out of shot, out on a call, elsewhere or left
  out; not far off ("far out at sea", "on the horizon", "in the distance", "high in the sky"); not a word in another
  sense ("the coach on the touchline", "a camel train", "a train of wounded men", "a wooden plane on the workbench",
  "a raft of paperwork"). It stands there all the same where the words only say where ("not far from the gate", "left
  at the kerb", "left of the pyramid", "off to one side"), after a verb that puts it there ("next to the postbox stands
  a red car"), and in the air over the place ("a helicopter hovering overhead"). A fire truck is a fire engine; "a
  boat" or "a ship" may be any boat or ship, so it is the story's one boat or ship where the story casts one. Where
  the place is described without it, what the words say of the vehicle goes with it: a state it is in ("at anchor",
  "under sail", "in flames", "under repair", "up on blocks", "out of service"), how it looks ("white with a red
  stripe"), and its own parts after where it stood ("its back doors open", "rotors still turning"); what is the
  place's stays ("the glass pyramid, its panes lit from below"), and no link or mark is left hanging ("a square with a
  fountain and, to the right, a tram waiting." is "A square with a fountain.").
- **The choreographer is told.** The set's line in its brief says the vehicle is not in this picture and names the
  prop: stage it in every shot of the set that has it there, standing, arriving or leaving. For every other set the
  older rule stands word for word (never stage a vehicle where one is painted in).
- **Only where it holds up.** A place made without its vehicle that no shot then stages the story's own in would
  show no vehicle at all, where its picture had one in every shot: worse than the fault this mends. So once the
  story is staged, such a place goes back to how the art director had it (the library's picture, the vehicle in it;
  a new set as it was described), before anything is painted for it, and the report says so. Kind by kind: a place
  whose words have two of the story's vehicles, of which the shots stage one, is made without that one alone. And a
  twin that cannot be had (the picture service refuses it, it fails its checks after its tries, the budget) would
  leave every shot of its place with no place at all, which stops a render that paints for real: the place goes
  back to the library's picture too, the story is planned again in it, and the report says the place could not be
  painted without the vehicle. The next render tries the twin again. And the story's own vehicle a place is made
  without is drawn before any set is painted: where it cannot be had (it fails its checks after its tries, the
  budget, a refusal), the place goes back to its picture with the vehicle in it (a new set to the words it was
  described with), nothing is painted for the place without it, and the report says the story's own could not be
  drawn. Kind by kind again: a place made without two vehicles keeps the one whose drawing could not be had.
- **What a picture has in it.** Where a picture is kept with the vehicle in it, the story's own is never drawn beside
  it: left out, standing or flying. Where the picture was read for its vehicles (the labels of the things in it), the
  reading decides: a painter can leave out what its words asked for, and words can be read wrong. Where it was not
  read, the words it is painted from decide. Either way the words say which thing of its kind it is: another thing of
  the kind is not the one in the picture (a platform painted with a train has no fire engine on it), and a word for
  any of the kind ("a boat") says no other.
- **The prop is the place's own, as the painted one was.** Where a shot leaves it standing, it stands in every later
  shot of that picture, at that spot, that size and facing that way, however long the story was away and whichever
  floor of the picture the shot's people stand on (the roof, and the yard below it in one drawing), until the story
  shows the thing itself somewhere else or a shot of the place stages it on the move. Its insert card, its picture
  in a thought, and a person in a pose named for it ("climbing into the helicopter") are not the thing somewhere
  else. A copy a shot stages standing at another spot of the picture is that vehicle: it is drawn where the picture
  has it. Where the last shot had it gone (in the air, or off the picture), the place is without it until a shot
  brings it back, and has no spot for it: coming back, it lands or stands where its shot stages it. And within one
  visit, a large object that a later shot opens on, standing, stood there since the story came to the place: it is
  added to the visit's earlier shots, so nothing that size pops in at a cut and a take-off does not start from an
  empty roof. Not where an earlier shot of the visit shows it arriving or standing elsewhere, and never across a
  cutaway or a move in time.
- **Landing, lift-off and driving off.** An aircraft that comes down lands where its drawing last stood in the place,
  and stays there; a spot is one aircraft's, so two of one drawing never share one and none comes down on one standing
  there. One that lifts off holds on the spot where it actually stands for the beat the staging gave it and climbs
  from there. A vehicle that drives off sets off from where it stood, in any place and on any floor of the picture (it
  is not slid along the ground to where its shot happened to stage it), nose first: one that drives off the other way
  turns on its spot and holds a beat before it moves. Put back on the floor, a vehicle keeps the way it faced. One
  that comes down within a step of its spot lands on the spot and stays there, at the size the place draws it; one the
  story brings back after showing it elsewhere flies in to its spot, never hops from where it was left. And large
  objects are kept apart after the story's copies are carried in: a copy standing where the story left it stays, and
  what moves aside is what the shot itself staged (two copies the story left side by side stay as they were).
- **One size in a place (KI-804).** The art director sizes every prop against a standing person, and each place draws
  a person at its own scale (KI-694). A prop took its own shot's scale instead, so the same helicopter on the same
  roof came out 0.35, 0.31, 0.29 and 0.30 of the frame tall in four shots, 10% smaller at one straight cut. Now a
  thing is drawn at its size against the place's person, the same in every shot of the place, its foot where the
  staging put it; never larger than staged, and left its size where the place draws people within a whisker of the
  staging. One staged within a whisker of where it was put before is put exactly there (a large object 0.007 of the
  frame aside at a cut twitched).
- **Counted.** The report's cast plan carries a note for each set made without its vehicle, and for each left as it
  was and why; the same notes go out as progress while the render runs. Each scene's row says which of the place's
  vehicles stand there still, which were put where the picture has them, which large objects stand there from the
  start of the visit, which props were left out because the picture has them, and where things were drawn their
  size against a person. A twin that could not be painted is on the report's missing cast. The continuity check now
  counts an object 3% larger or smaller at a cut (it was a tenth, which let the 10% above through; a difference
  under 0.002 of the frame is not one), holds what stands on the ground to its size across a cutaway too, and counts
  two large objects drawn over each other where they stand (`OVERLAP`).
- **Reviewed.** Two more independent reviews, each with probes of its own: one of what the builder does with a place's
  vehicle from shot to shot (fuzzed over thousands of shot sequences), one of the words, the twins and the render job.
  They found eleven ways it could still go wrong, and each is now mended and a test: large objects carried into later
  shots could be drawn over each other with nothing counted; in a picture with two floors, a vehicle staged moving on
  the other floor jumped floor and size at a straight cut; a parked vehicle turned round as it drove off, and one that
  stopped inside the frame drove backwards; words that say a vehicle has gone, is far off or is something else ("the
  roof after the helicopter left", "a camel train") were read as it standing there; a twin was painted where the
  story's own vehicle then could not be drawn, leaving the place with none; "a fire truck" was a lorry and "a boat"
  not the story's lifeboat; and a state, a clause after the place and a few strips left words hanging. Run again, the
  fuzzers find none of them (1,200 sequences on two-floor pictures, every one built).
- **How it is measured.** The words read free on the real library and story 1's real plan: of the library's 98 sets
  the reader finds a vehicle standing in four (one helicopter on each of the two roofs, two in each of the police
  hangar's two pictures) and none wrongly (a hangar named for a helicopter firm, with an empty painted spot and a tow
  bar, reads as none); story 1's plan gets one twin, the depot roof, and the hangar is left alone. Story 1 rebuilt (no
  spend): as it is staged nothing appears or goes, and 17 things in 10 of its 107 scenes take their one size in their
  place (by 15% at most, each on the foot it had); things drawn at several sizes in one place go from 1 of 19 to 0.
  With the roof as its twin will be, the helicopter the choreographer had staged there is in all 14 shots of the roof
  at one spot and one size (0.285 of the frame; it was 0.35, 0.31, 0.30 and 0.29), three of them shots that were left
  empty (8 of 107 to 5), and the continuity count is as it was (18, all small objects; SIZE 0 at the new 3%). Staged
  by hand to land and to lift off there, it comes down where it stood and climbs from there. End to end through the
  real render job with stand-in services (MOCK, no spend), five renders, one for each way it can go: no helicopter
  staged on the roof (made on the library's roof, nothing painted); the story's helicopter that cannot be drawn (the
  roof kept as the library has it, nothing painted for it, the helicopter on the report's missing cast); the twin
  refused by the picture service (the render still finishes, on the library's roof, the story's helicopter not drawn
  beside the painted one); the twin painted once and the roof's scenes staged in it; and the next render reusing it,
  painting nothing. After the two reviews' fixes story 1 rebuilds the same to the byte, as staged and with the roof as
  its twin, and the new `OVERLAP` count is 0 in both.
- **A thing someone thinks of (KI-805).** The choreographer may stage a prop inside a thought bubble: the bubble's
  picture of the thing (someone thinking of the helicopter). Nothing knew it. The scene builder set such a prop on the
  shot's floor, out of its bubble; the plan set a large one on the floor before it knew its bubbles and then dropped
  the bubble as empty; a helicopter thought of in an office was left out as a vehicle in a room; and once out of its
  bubble it was remembered as the thing itself, so in a place made without its vehicle a thought of the vehicle
  elsewhere read as the vehicle having left. Now a thing staged with every key inside a bubble rides on it (the
  contract's `attachTo`, which the render already draws and every pass that carries, remembers, clears or counts
  things already leaves be), still and upright in the bubble's middle, as large as the bubble holds, several in a row;
  the plan decides its bubbles before it sets large things on the floor, and the scene builder lays the pictures out
  again by their drawings' widths before any of its passes. One shared test of a picture (`pictured`) for the five
  passes that did not leave a thing riding a shape be; and a picture is never the thing itself, so a thought of a
  place's vehicle in the place no longer drops the vehicle standing there from the shot (a new randomized check that
  builds each run of shots with and without its thoughts found it). Story 1 rebuilds the same to the byte (no thing of
  it is in a bubble); a scene with a helicopter thought of in an office keeps it in the bubble with no flag.
- **A thought stays with its thinker (KI-806).** The plan trails a bubble's tail to just over its thinker's head, but
  the scene builder then moves people (to where they last stood in the place, apart, at the set's scale, out of the
  narrator's corner) and walks them on and off, and the bubble stayed where it was staged: in 300 random runs of shots
  with a bubble its tail ended off its thinker's head in 138 and nearer someone else's in 49, and it was up before its
  thinker had walked on in 70 and after they had gone in 91. Now the scene builder finds each bubble's thinker before
  it moves anyone and, after the last pass that moves people, keeps the bubble with them: up only while they are on
  stage, its tail just over their head as drawn, moved as far as their head moved with what it holds, kept in the
  camera's view and clear of the narrator's corner and the captions as near them as that allows, and never over its
  own tail. The render draws what rides on a shape only while the shape is up. The continuity check counts a bubble
  trailing to no one (THOUGHT). In those 300 runs and 300 more none trails to no one, none is up without its thinker
  and none is out of view; story 1 rebuilds the same to the byte (it has no bubbles). (Corrected 2026-12-13, SW-070:
  the 600 runs were 550 different stories; run again with the generator corrected, 300 different runs, the same.)
- **What it costs.** Nothing in a render that needs no twin. Where one is needed: one set painted (the library's roof
  cost US$0.028) and the one reading every new set picture gets, a few cents together, once per library place; every
  later story reuses it. Such a render's checkpoint version changes (`scale-4`), so staging saved before this is not
  reused. In production it shows only in a fresh render, which is the owner's to start.
- **Left.** The twin is painted again from words, so it is the same place and not the same picture: an edit of the
  first picture that takes only the vehicle out would keep it stroke for stroke (a paid edit model, not built). A
  picture with a vehicle its words do not name is not found before staging (the prop is then left out there by its
  reading, as before). A twin whose painter adds the vehicle anyway is not caught before staging either (the same,
  with a note). A reading that misses a vehicle painted in a picture kept with it lets the story's own be drawn beside
  it (the reading of story 1's roof named its helicopter, which is how the fault was first seen). The words' reader
  takes "a parked car and another car passing" as one car, and what the words hang on the vehicle goes with it ("a
  helicopter beside the water tank" loses the tank); a second of a kind named with "the" is read as the first ("a
  security van by the gate and the getaway van behind it" loses both vans); "a big plane by the fountain" is an
  aircraft, though it may be a tree. A twin the plan names itself whose story's own vehicle cannot be drawn keeps its
  picture without it. Two pictures of one place (the roof whole, the roof with its broken pane) are two places for
  what stands in them. A re-staging that takes the only staging of the vehicle out of a twin leaves the twin without
  it. Where a place is left with the vehicle in its picture, a re-staging's brief does not yet say so (the prop it
  stages there is left out). A large object that comes on later than a shot's opening is not carried back to the
  visit's start. A place that was not made without its vehicle has no memory of a large object beyond a cutaway. The
  first shot that leaves the place's vehicle standing decides where in the picture it stands; which floor of a picture
  it belongs on is not asked. A large object that is not the place's own is brought back across at most two cutaways.
  A standing vehicle is not yet something the people are spaced around. A thought bubble keeps the offset it was
  staged at from its thinker, so someone else standing under it can seem to be thinking it (KI-806: 3 of 600 random
  runs, 550 of them different; 2 of 300 run again with the generator corrected, SW-070); its tail ends over its thinker's middle, not where a pose draws the head to one side; a bubble whose tail
  ends far from every head has no thinker and stays as staged (the continuity check counts it); and a camera moved
  after the bubbles are placed (a join at a cut, KI-748's checks) does not yet look at them.

Alternatives not taken: flying the prop over the painted copy (two helicopters on one roof: the fault SW-066 would not
make); taking the vehicle out of the library's picture with an image-editing model (a new paid service and a new kind
of call, for a picture the painter makes for cents; kept as a later refinement); telling the art director never to
reuse such a set (an instruction is not a guarantee, and the library's pictures would be lost to every story with a
vehicle); finding the vehicle in the picture instead of in its words (the picture's reading comes after painting, and
the choreographer must be told before staging; the words are what the picture was painted from); letting the words
decide over a reading of the picture (words can be read wrong and a painter can leave a thing out, and a story's own
vehicle left out of a picture without one is a place with no vehicle at all); reading an aircraft in the air over the
place as not in its picture (the second review's suggestion: it is painted there, so the story's own would fly beside
it; read as there, the place is made without it and the story's own flies there alone); drawing the story's own
vehicles after the sets (a twin painted for a vehicle that then cannot be had is paid for and shows no vehicle);
deciding after the staging (the choreographer is told not to stage a vehicle where one is painted in, so it would
never be staged); keeping the twin whatever the staging did (a place with no vehicle at all where its picture had
one); failing the render when the twin cannot be painted (the library has a good picture of the place); sizing a thing
by its shot's people (what made one helicopter four sizes on one roof); for a thing in a thought bubble, setting it
aside before the scene builder's passes and putting it back after (KI-805's first plan: a second path to keep in step
with every pass, where riding its bubble is the contract's own way and most passes already left such a thing be), and
drawing it at the size staged (a large one was staged at its real size; a thing thought of is as large as its bubble
holds). For a thought bubble whose thinker the scene builder moves (KI-806): pointing only its tail at where they went
(a long trail across the picture, over other people's heads); letting it ride its thinker in the render (the contract
lets a thing ride a shape, not a shape ride a person, and it would follow them into the narrator's corner or out of
the picture); keeping still the people a bubble is staged over (the passes that move them mend real faults); and
dropping a bubble whose thinker moves (the thought is often the shot's point).

## SW-068: Nothing blinks into the picture: an object that comes on grows in

Date: 2026-12-12. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art,
no change to the render contract), on the owner's direction: "keep pushing until the system is basically flawless
front to back I don't want to have to be fixing issues like this throughout the build and future". Built as KI-807,
under SW-063's rule: a check any story's build runs, a fix it makes by itself, a count on the report.

- **Why things popped in.** The render draws a prop from its first key, whole, and nothing before it. So an object a
  shot of a place has from its first frame, where the place's shot before did not have it at its end, is suddenly
  there at the cut, and one whose first key comes later in its shot appears from one frame to the next. Story 1 as the
  system stages it had 14 of the first (sacks of cash, burner phones, the GPS tracker and the zip ties, a magazine,
  the long canvas bag, the ladder) and one of the second (a calendar sheet onto a table 3.4 s in).
- **The rule.** An object comes on growing in: from nothing to its size over 300 ms; on the cartoon's stage past its
  size by 12% first and back (the springy grow a person popping in already has), on a calm stage straight to it. One
  new at a cut within one place comes on 400 ms after the cut, when a shot's opening props have settled, so the cut
  itself shows the place as it was left; one that comes on mid-shot grows in where it comes on. Its keys after that
  are as staged. Keys only: a prop's size is already a key, the render grows it from its middle, and the render
  contract and the renderer are unchanged.
- **Where not.** A large object (a vehicle or a machine arrives; it does not grow out of the floor, and since KI-797
  and SW-067 a large one a later shot opens on stands there from the visit's start); one that flies (it comes on
  flying, SW-066); one new at a cut that someone in the shot is drawn holding one like as it comes on (they brought
  it, or set it down); one riding a shape (it comes and goes with its bubble, KI-806), a piece of the set, one that
  comes on with a shape, one drawn too small to see, one outside the set's picture or the camera's view (it is seen
  coming in, or not seen); one too near its shot's end to be seen whole for half a second (it would be cut off
  growing); one the staging moves, turns, lifts or resizes before it is whole (it moves on at once); and one with no
  key to spare. Each left one is noted on its scene's row with why.
- **Only where it holds up.** Each change is judged on the shot as it then is by the scene builder's own measure (the
  one a join at a cut passes: valid, nothing new in the narrator's corner, no one cut off, flights whole, nothing more
  under the captions, never still for longer). Where the pop past its size fails it (it would reach into the corner),
  the plain grow is tried; where both fail, it is left with a note.
- **Counted.** The continuity check counts what is left: APPEAR at a cut as before, now read by the same test the fix
  uses, and the new BLINK, an object that comes on mid-shot at its size from one frame to the next, by the same test
  as the fix too, so a count is never a fault the fix would have mended.
- **How it is measured.** Story 1 rebuilt (no spend), as staged and with the roof as its twin: 12 objects in 8 shots
  come on growing in, 11 of them new at a cut and the calendar sheet mid-shot; nothing else in the story changes; the
  continuity count 18 to 7 (APPEAR 14 to 3, BLINK 0). The 3 left are each held by someone in the shot as it opens. 350
  random stories: 585 objects grown in and 251 left, each left one counted and noted, every count matched by a note.
  (Corrected 2026-12-13, SW-070: the 350 were 241 different stories; run again with the generator corrected, 200
  different stories, 355 grown in and 156 left, each left one counted and noted.)
  57 deliberate breaks of the rule each fail a test.
- **Left.** One too near its shot's end to grow is left blinking in (the commonest in the random runs, 144 of 251;
  none in story 1). One new at a cut that someone in the shot holds one like should be in the place's shot before, in
  their hands (story 1's 3). A large object that comes on mid-shot is left as staged. Pictures in a thought bubble
  come on whole 400 ms after it opens (KI-806).

Alternatives not taken: fading the object in (the cartoon's things pop and settle, a fade reads as a ghost, and the
render contract has no opacity for a prop: a new field in the contract and the renderer for what keys already do);
sliding it in from the frame's edge (a sack on a table did not walk there); putting it into the place's shot before
(that changes what the shot before shows, and the thing may not belong there; it is the natural fix for one someone
holds, left for later); dropping it (the story staged it there); and a rule in the renderer for every prop's first key
(props brought on by someone, thrown in or flown in would grow too, and the scene builder's measure would not see it).

## SW-069: Copies of one object stand side by side, never one over the other

Date: 2026-12-13. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art,
no change to the render contract), on the owner's direction: "keep pushing until the system is basically flawless
front to back I don't want to have to be fixing issues like this throughout the build and future". Built as KI-808,
under SW-063's rule: a check any story's build runs, a fix it makes by itself, a count on the report.

- **Why two sacks were one.** The plan can stage two copies of one drawing on one spot, and the render draws one over
  the other: render 4's choreographer put two sacks of cash on one spot of the counting room's table twice, and the
  place carried the pair on through eight more shots, so ten shots showed one sack where the story had two. Large
  objects were stood side by side already (KI-790, SW-063); nothing did it for anything else. The narrator's corner
  made more: its clearing sets each prop that meets the corner at the corner's edge, so two it moves land on one spot.
- **The rule.** Where more than half of a copy would be hidden behind another copy of its drawing where both come to
  rest, the later one in the plan's order is set beside the others, a fifth of its width between them: on the line it
  rests on (the floor, or wholly on the top of the table it is on), in the picture, the nearer side first (one riding
  in stops short on the side it comes from). A spot the camera shows whole for as long as the staged one comes first,
  then one it shows for half a second, then the rest: in a close shot a copy set beside the other out of the picture
  is still one the next wider shot of the place shows beside it. Copies no more than half over each other are left as
  staged: a pile reads as two.
- **Never worse in another way.** A copy is never set on another copy, nor on one still to come that stays where it is
  (it would only stack the two the other way round); never over more than half of anything else resting there that the
  render draws under it, nor with more than half of it behind something the render draws over it (a small copy stands
  in front of a large thing, not behind it); never in the narrator's corner; only where it still rests (the precheck)
  and the shot is as good as before in all else (the measure a join at a cut passes: valid, nothing new in the corner,
  no one cut off, flights whole, nothing more under the captions, never still for longer). Where no spot passes, it is
  left as staged, with a note saying why.
- **Where not.** What the place carried on stays where it was left (moving it would be a jump at the cut); two it
  carried on one over the other are noted. A copy that comes to rest out of the picture, flies, rides on a shape, is
  part of the set or is a picture in a thought bubble is not one; nor is a large object (largeApart's).
- **Where the corner is cleared too.** The corner's clearing (and the room kept for his presenter beats) sets copies
  it moves out side by side clear of it, what it did not move staying put.
- **Counted.** The continuity check names STACK: two copies of one drawing still, one over the other, more than half
  of one hidden, for half a second or more in the camera's picture; each drawing once per shot, at its worst.
- **How it is measured.** Story 1 rebuilt (no spend), as staged and with the roof as its twin: 10 shots with two sacks
  drawn as one, now none; only those sacks moved, nothing else in the story; the continuity count unchanged at 7. 600
  random stories: 1,026 copies set beside another; every pair still counted (303) noted, 154 with no room and 149
  carried on so; no scene invalid. 31 deliberate breaks of the rule each fail a test. (Corrected 2026-12-13, SW-070:
  the 600 were 364 different stories; run again with the generator corrected, 600 different stories, 1,034 copies set
  beside another, every pair still counted (331) noted.)
- **Left.** A pair the place carries on one over the other stays so. A crowded line has no room. The corner's clearing
  can push a large thing a little further over a copy already set beside another (in 2 of 600 random stories; a copy
  set beside another is pushed back over it by a later pass in 9 of 600 different ones, the generator corrected). An
  object staged wholly behind another drawing is not seen at all, copy or not, and no check counts it yet.

Alternatives not taken: dropping the second copy (the story has two); setting the copies half over each other (copies
staged so read as two and are left so, but side by side shows each whole); moving the first copy instead (the plan, or
the place, put it there first, and a later shot of the place finds it there); moving what the place carried on (a jump
at the cut, the fault KI-797 mended); a rule in the choreographer's instructions alone (a plan can still stage two on
one spot, and the corner's clearing makes them by itself); and the builder's measure refusing, at each step, a change
that leaves two copies one over the other that were not (tried: it refused a move whose only new pair was with a copy
set beside the others in its turn, and so left a stack that need not be; the continuity check counts what is left
instead).

## SW-070: An object stays where it was left until someone takes it up

Date: 2026-12-13. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art,
no change to the render contract), on the owner's direction: "keep pushing until the system is basically flawless
front to back I don't want to have to be fixing issues like this throughout the build and future". Built as KI-809,
under SW-063's rule: a check any story's build runs, a fix it makes by itself, a count on the report.

- **Why things vanished at a cut.** A place remembers the objects left in it (KI-766), but where someone in its next
  shot was drawn holding one like an object left there, at any time in the shot, the builder took it as gone from the
  first frame: story 1's tray vanished 1.6 s before the officer offers it, the sack 0.4 s before the masked man shoves
  the cash into it. And a copy someone carries on and sets down was taken for the one left there, so the two decoy
  boxes at the hangar door vanished at the cut and came back when the mechanic set his down 2.8 s in.
- **The rule.** An object left stays where it was until the first moment someone in the shot is drawn holding one
  like it; from then it is in their hands (drawn at no size from one frame to the next, as a thing picked up leaves
  the floor). Someone who comes on already holding one brings their own, and so does someone here at the cut who held
  one when the last shot ended. Each taker, the earliest first, takes the copy nearest them; a pose that names the
  thing as more than one takes every copy. One taken within 100 ms of the cut went at the cut: seen for less, it would
  only flash.
- **Set down again.** Where the shot sets one down again where one was left, and someone takes up the one left first,
  it is there until they take it, then in their hands until set down. One someone brought on is theirs: the place's
  own stay beside it, and it goes where the shot puts it.
- **Where not.** A large object is never taken up (no one walks off with a helicopter); one hanging in the air that
  anyone takes up is gone from the cut, as before.
- **Counted.** The continuity check reads takes the same way: after a cutaway only one in someone's hands at the cut is
  excused, never a large thing; a copy someone brought on is not the place's; what is drawn at less than a fifth of its
  size is not there (a thing flying far off, drawn small, is). BLINK also names an object that goes off from one frame
  to the next with no one holding one like it.
- **How it is measured.** Story 1 rebuilt (no spend): 4 VANISH to none, continuity 7 to 3, only those three shots
  changed. 1,200 random stories: objects missing at a straight cut 698 to 18 (the 18 from older rules, listed in
  KI-809), no fault. Of 36 deliberate breaks of the rule, 34 failed a test at first; the other 2 now fail new cases.
- **The randomized checks' own generator.** While measuring this, the number generator every randomized check draws
  from was found to repeat: it multiplied past what a double holds exactly, and every seed fell into one loop of
  10,466 draws. The earlier runs held fewer different stories than they counted (from 58% to all of each run's; the
  counts are corrected in KI-805 to KI-808 and below in SW-067 to SW-069). Every check now uses an exact 32-bit
  generator and was run again on this code: none finds a fault of this change; one found an older fault, a person who
  walks off just after a cut and is standing there again at the next (KI-811).
- **Left.** A pose named for a thing is read as holding it whatever it does with it, a large thing too (KI-810, next).
  Someone takes it up from wherever they stand: no one walks over to it first. Where the shot stages a copy elsewhere,
  one left is not carried on; a copy staged again where one was left keeps its own size; a copy someone was to bring
  on can be moved onto the place's own spot before the builder knows who is here at the cut.

Alternatives not taken: dropping the object at the cut whenever anyone in the shot will hold one (the old rule: a thing
gone before anyone touches it); keeping it all shot as well as the one in their hands (two where the story has one);
fading it out as they take it (a thing picked up does not fade); walking the taker over to it first (a change to the
choreography the plan did not ask for; left); and counting every copy someone brought on as the place's (the boxes
vanish at the cut and come back).

## SW-071: A pose's name is read for what is in their hands

Date: 2026-12-13. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art,
no change to the render contract), on the owner's direction: "keep pushing until the system is basically flawless
front to back I don't want to have to be fixing issues like this throughout the build and future". Built as KI-810,
under SW-063's rule: a check any story's build runs, a fix it makes by itself, a count on the report. It refines how
SW-070 reads who holds what.

- **Why.** SW-070 keeps an object left in a place until the first moment someone is drawn holding one like it, and
  reads that from the name of their pose. Any word of the name that named the thing counted, so someone pointing at
  the sacks took up the sacks, someone at the top of a ladder took up the ladder, and a pose named for a helicopter
  took up a helicopter. Story 1 has two such poses ("pointing-at-sacks", "ladder-top-hammer-shoulder"); neither takes
  anything up in it today, but in another story the object would go off from one frame to the next as the pose came
  on, and the check, reading poses the same way, would count nothing.
- **The rule.** Only the words of a pose's name that name a thing in their hands count. Not a thing after a word of
  where they are or which way they look, go or point (at, to, on, in, into, by, over, out of and the like); not one
  after a doing word whose thing is looked at, pointed at, or gone onto or into (looking, watching, pointing, climbing,
  riding, boarding and the like), until "with" or another doing word ("running to the van with the bag": the bag is in
  hand); not the thing a name starts with where a word of position follows it ("ladder top": at the top of the
  ladder). "On" as the first word is the phone's ("on the phone": it is in their hand). The builder and the check
  both read these words alone.
- **A large thing is in no one's hands.** A vehicle or an aircraft (what the builder already keeps apart as large) is
  never taken up, whatever a pose says of it: one the place left is there from the next shot's first frame, one keyed
  in a shot's first moments is there from its first frame, and one that comes on or goes off from one frame to the
  next is not taken as carried, so the check counts it.
- **How it is measured.** Story 1 rebuilt (no spend): the same to the byte. 1,800 random stories of the earlier
  checks: the same. 1,200 random pick-up stories: missing at a cut 18 to 15; 4 helicopters a pose named are no longer
  gone at a cut; 34 helicopters that come on mid-shot at their size, which the check had excused as carried, are now
  counted. Of 22 deliberate breaks of the rule, 16 failed a test at first; the other 6 (two in the reading of words:
  "grab" or "hold" ending a phrase of where they are, and taking every copy read from every word; four places that did
  not pass on what is large: the builder's opening fold, its arrivals pass, the blink-out reading and the check's call
  of it) now fail new tests or cases.
- **Left.** A doing word not in the lists is read as having its thing in hand ("repairing the clock"); a large thing
  staged to come on mid-shot at its size is counted, not brought on (KI-807's left).

Alternatives not taken: a list of every pose name that holds its thing (each new drawing would have to be added; the
words rule reads any name); and reading no pose names at all (no take could be seen, and SW-070's tray and sack would
vanish at the cut again).

## SW-072: Someone back where they stood at the next cut stays through the shot between

Date: 2026-12-13. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art,
no change to the render contract), on the owner's direction: "keep pushing until the system is basically flawless
front to back I don't want to have to be fixing issues like this throughout the build and future". Built as KI-811,
under SW-063's rule: a check any story's build runs, a fix it makes by itself, a count on the report. It refines
KI-792's walk off just after a cut.

- **Why.** Someone still in a place at a cut whom the next shot does not stage walks off just after the cut (KI-792),
  so no one vanishes. Where the place's shot after that has them again, standing where they stood, they were there
  from its first frame: gone, then back without walking on (the continuity check's out and back). Random stories
  built to have it showed 296 in 1,500 builds; story 1 has none.
- **The rule.** Where the place's next shot (joined by a cut, not a dip) has them pop up as it opens, their head
  where it was at the cut, on the same floor line and at the same size, they stay through the shot between instead,
  as they were, where that is clear of everyone and of the narrator's corner and its camera never cuts them off. The
  next shot has them there from its first frame, taking its own pose and facing a snap after the cut, where no one
  there walks past them or stands too close and its camera does not cut them off, where none of that was so of them
  popping up. The builder keeps the stay only where both shots are as good as with the walk off in all else: still
  for no longer, nothing new under the captions or in the narrator's corner, no one cut off.
- **Not at another's cost.** Everyone else who walked off still does: a stayer in the only way off of someone else
  would make that one vanish. And every object that came on growing in still does: a stayer drawn holding a sack
  would leave the sacks new at the next cut there whole from its first frame (an object new at a cut is left as it
  was where someone in the shot is drawn holding one like it, KI-807). Where either would happen, they walk off as
  before, and the report says so. The first big run of the fix found one story of each in 400; both now come out as
  with the code before.
- **How it is measured.** Story 1 rebuilt (no spend), as staged and with the roof as its twin: the same to the byte.
  Random stories built to have it (900, 600 of them built again at the channel's still limit): out and back 296 to
  102, people gone at a cut 421 to 366, 274 stays, 19 walked off where staying was not as good. 400 random pick-up
  stories: 17 out and back and 4 people gone at a cut fewer, nothing new. 200 random arrival stories: the 4 people
  popping up again gone. 1,300 random stories of the earlier checks: the same. Of 67 deliberate breaks of the rule,
  every one now fails a test (9 new tests).
- **Left.** Where staying is not open to them or not as good (this shot's camera would cut them off, they are not
  clear of the others, the spacing moved them a little, or it would cost another's walk off or an object's growing
  in), they are still out and back (KI-812).

Alternatives not taken: walking them back on just after the next cut (off and straight back on again, which reads as
a slip); and dropping them from the next shot (the story stages them there).

## SW-073: An object new at a cut that someone in the shot has comes on as they set it down

Date: 2026-12-13. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art,
no change to the render contract), on the owner's direction: "keep pushing until the system is basically flawless
front to back I don't want to have to be fixing issues like this throughout the build and future". Built as KI-813,
under SW-063's rule: a check any story's build runs, a fix it makes by itself, a count on the report. It replaces one
of SW-068's "where not" cases: one new at a cut that someone in the shot is drawn holding one like as it comes on.

- **Why.** SW-068 left such an object there whole from the cut wherever someone in the shot was drawn holding one like
  it in its first 700 ms, taking it as brought or set down. But someone holding one from the moment they are first
  seen who lets go of it only later sets it down only then: until then it stood beside them, whole, while they still
  held theirs. And someone who takes one up only after the cut brought nothing: it popped in at the cut where it could
  have grown in. Story 1's last 3 continuity faults were these: the ladder the robber lets go of 0.4 s into SH037, the
  bag the robber kneels to pull 0.4 s into SH034, the third phone tapped 0.4 s into SH044.
- **The rule.** Those in the shot who have one like it from the moment they are first seen in it (here at the cut and
  drawn holding one, as the place's shot before left them, or coming on holding one) are its holders, each with one
  copy, the nearest first. Where a holder lets go of it (their first later pose not holding one, before they go off
  and before the shot ends), it comes on whole at that moment, where it was staged: set down, as KI-809 has one taken
  up go into their hands. Where a holder first seen before it would be whole keeps theirs, it is left as it was (it
  may be the very one in their hands). Someone who only takes one up later brought nothing: it grows in (SW-068), as
  does one that cannot come on as set down (the staging moves it before then, or the shot would be worse by the
  builder's own measure). A set-down counts as brought on, as a grow does, for SW-072's stay.
- **How it is measured.** Story 1 rebuilt (no spend), as staged and with the roof as its twin: continuity 3 to 0, the
  ladder set down, the bag and the phone grown in, nothing else changed. 900 random stories built to have it, with
  this code and with the code before: objects there whole from the cut 307 to 70 (130 set down; 41 left with someone
  who keeps theirs, 29 for SW-068's other reasons), no fault of the change and nothing new. 400 random pick-up
  stories: 150 to 38. 400 random arrival stories: 45 to 40. 1,900 random stories of the other checks: the same.
  Of 32 deliberate breaks of the rule, 26 failed a test at first; the other 6 now fail new cases.
- **Left.** One whose holder keeps theirs is still there from the cut, counted. Where the one setting it down stands
  is not weighed: it comes on where it was staged, however far from their hands (story 1's ladder stands about a
  fifth of the frame from the robber), as KI-809's taking up takes it from wherever they stand.

Alternatives not taken: putting it into the place's shot before, in their hands, as SW-068 suggested (their drawing
already has it in their hands, so a second one there would be two); growing it in beside someone who still holds one
(a second one growing out of the floor while theirs is still in their hands); and keeping SW-068's rule (story 1's 3
popped in at the cut).

## SW-074: Someone out and back at a cut walks back on where they cannot stay

Date: 2026-12-13. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art,
no change to the render contract), on the owner's direction: "keep pushing until the system is basically flawless
front to back I don't want to have to be fixing issues like this throughout the build and future". Built as KI-812,
under SW-063's rule: a check any story's build runs, a fix it makes by itself, a count on the report. It adds to
SW-072, for where its stay is not open or not as good.

- **Why.** SW-072 keeps someone standing through the shot between where the place's next shot has them back where they
  stood. Where it cannot (that shot's camera would cut them off, someone walks past them, the spacing moved them a
  little, or staying would make a shot worse or cost someone else's walk off), they walked off just after one cut and
  popped up again from nothing just after the next: KI-811's random stories (1,500 builds) still had 102 such.
- **The rule.** The scene builder reads each cut as the continuity check does: someone who went off during the place's
  shot just before a straight cut and pops up where they stand within `AT_THE_CUT_MS` of it walks back on instead, as
  the shot had them pop up: by the side they went off by (else the nearer side), else the other, turning as they
  arrive to the way the shot had them face, their head where the shot had it. A way is taken only where it is clear:
  passing no one, newly passed by no one's walk, no closer to anyone than the overlap rule allows, not crossing what
  the shot keeps clear for the narrator where popping up did not, and not newly cut off by the frame; and only where
  there is room (no change of pose or hop on the way, time to arrive and to turn before their next change, their walk
  off or the shot's end) and the shot is as good in all else by the builder's own measure. Otherwise they pop up as
  before and the report says why.
- **How it is measured.** Story 1 rebuilt (no spend), as staged and with the roof as its twin: the same to the byte.
  KI-811's random stories (1,500 builds), with this code and with the code before: out and back 102 to 23 (79 walk
  back on); nothing else changed. 900 random set-down stories: people popping up again 15 to 1. 400 random pick-up
  stories: 7 fewer, nothing new. 1,700 random stories of the other checks: the same to the byte. Of 55 deliberate
  breaks, 51 failed a test at first and 2 more fail new cases; the other 2 change nothing (one refused by another
  check all the same, one the same pass seen from the other side: 2,800 random builds the same to the byte).
- **Left.** Where the narrator's corner is one way and someone stands in the other, people stand in both ways, or
  someone stands one way and there is no room the other (23 of the 102: 11 with his corner one way and someone in the
  other, 8 with people both ways, 4 with someone one way and no room the other), they still pop up where they stand,
  counted with the reason. Where the shot between is short, off just after one cut and back on just after the next
  still reads as off and straight back on; SW-072's stay is tried first for that reason.

Alternatives not taken: leaving them popping up (a person appearing from nothing, which the continuity check counts as
a fault); walking them on over the narrator's corner (their head would slide over him while their body is hidden); and
dropping them from the next shot (the story stages them there).

## SW-075: No one walks on or off behind the narrator

Date: 2026-12-13. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art,
no change to the render contract), on the owner's direction: "keep pushing until the system is basically flawless
front to back I don't want to have to be fixing issues like this throughout the build and future". Built as KI-814,
under SW-063's rule: a check any story's build runs, a fix it makes by itself, a count on the report.

- **Why.** The narrator is drawn over the stage at the bottom left, and the shot keeps his corner clear. But the
  corner's clearing and every check of it held each person where they stand, while a walk on or off by a side crosses
  the frame on its way: a walk by his side slid behind him, the walker's body hidden by him and their head and
  shoulders showing over and beside him. Story 1 rebuilt walked 22 people on or off past his corner in 21 shots, all
  by the left (18 in shots he is on in); 1,200 random builds had 417 such walks.
- **The rule.** Every check of his corner holds each person where the stage draws them (`cornerFrames` with the motion
  style, played by `actorMotionAt` as the renderer plays it: the slide of a walk on or off and the size of a pop; a
  walker counts by their whole figure, in the overlap count too): the scene builder's own measure of a change
  (`asGood`), the way off of someone still there just after a cut (KI-792), the presenter report's count, the planner
  of his modes and the camera made for his presenter beat. Where the scene builder settles the ways on and off
  (`waysClear`, KI-749), a walk on or off by a side that would pass what the shot keeps clear for him (his corner, or
  the room for his presenter beat) is a pop where they stand instead, and a walk off the build chose goes by the other
  side where that passes no one and not him (`walksPastCorner`). That is decided before the camera is final and
  before the clearing moves whoever stands in the corner, so it is measured where the clearing will stand them, with
  the shot's camera as it is then and with the set as it is, either one passing it counting; and in every shot, whether
  or not he ends up on screen in it, since where he is on is planned later, from the finished scenes (as the corner's
  clearing already is, KI-760). Someone still there just after a cut with no clear way off pops away where they stand
  as soon as they may, as one seated does, where that is clear, rather than vanish; and KI-811's stay through the shot
  between is kept only where everyone else who walked off by a side still does. Where someone walks on or off past
  the room for his presenter beat while he stands in it, the room's staging says so (it moves only where people
  stand), and the scenes are built again with the room kept clear.
- **How it is measured.** Story 1 rebuilt (no spend): 22 people walking past his corner to none (21 walks by the left
  become pops where they stand; the newspaper reader in the police office, SH015, pops away rather than walk off
  behind him); the continuity check's findings the same; 17 shots' cameras move a little as a result. 1,200 random
  builds (KI-811's stories at three seeds, and one again at the channel's 3 s still limit; 487 with the narrator),
  with this code and with the code before: walks on or off meeting his corner 417 to 0; people gone at a cut 300 to
  260; out and back 18 to 17 (one more in one story, a trade: a clerk who walked off behind him so a guard could stay
  through the shot between now walks off the other way, and the guard walks out and back). Story 1's build takes 6 s
  instead of 4 (the drawn check inside the builder's own measure), small beside a render. Tests: 13 new (9 over the rules one at a time and in the scene builder, 4
  over a whole narration). Of 34 deliberate breaks of the new rules, 18 failed a test at first; the other 16 (15
  missed, one first mistyped) now fail new cases.
  Story 1's figures here are render 4's staging as it was (with copies of one drawing in 52 of its 107 shots, which
  the plan no longer stages: STAGE-1). As the plan stages it (one drawing per person; measured after, 2026-12-13): 11
  people in 11 shots walked past his corner, all by the left, 8 of them in shots he is on in, to none (the scenes'
  notes name 13 people who now come on or go off where they stand, 10, or walk the other way, 3); continuity 0 before
  and after; 34 shots changed, 22 of them with a camera moving a little.
- **Left.** A walk the story staged by his side becomes a pop even where it heads for a door the set paints there
  (doors are not read, KI-727). Someone with no clear way off and no room to pop away still vanishes at the cut,
  counted. The narrator's own later camera nudges (the sets' lines kept off him, KI-743) have their own guard, not
  this check: the presenter report counts any walk they bring by him.

Alternatives not taken: stepping the walker aside or moving their spot (the clearing moves where people stand; a
walk's path crosses the whole side of the frame); turning the story's own walks to the other side (the side the
choreographer chose may lead to a door or a vehicle the set paints there, KI-727, so only a walk the build chose is
turned); drawing walkers over him (he presents the story, and someone sliding across him would hide him); deciding it
late, once the camera and his windows are final (they are planned from the built scenes, and a change then would
undo what they were planned on); and keeping the walks in shots he is not on in (his windows are planned after the
scenes are built, so every shot keeps his corner clear).


## SW-076: A request the batch service refused for its schema is sent again with the schema in its instructions

Date: 2026-12-13. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no migration,
no change to any prompt or to what is asked; it makes SW-044's batch discount, which the owner chose, apply at all).
Built as KI-686, with KI-628, under SW-063's rule: a fault found by the system, fixed by itself, and counted.

- **Why.** No batch production sent ever answered. Since BATCH-1 went live it sent three, all render 4's staging (25,
  2 and 21 requests); each ended 2 to 6 minutes after it was sent and every request was then asked at the normal
  price. The log shows no batch that could not be polled or read, and the direct calls that followed were answered at
  once. The cause, from the evidence (the batch's own error text was never logged): the staging's output schemas are
  larger than the research synthesis's, which the API already refused to compile for constrained decoding in October
  (D25): 84 and 91 properties with 14 and 15 alternatives (anyOf), against its 67 with none. A direct call the API
  refuses for that is asked again with the schema in its instructions (D25); a batch request cannot be, it errors in
  the batch (unbilled, KI-628). And the closing line said only "Batch answered 0 of 21", so it went unseen for five
  days.
- **The rule.** The AI provider remembers, for the life of the process, each JSON Schema the API refused to compile
  (by a hash of it). A direct call with it gives it in the instructions at once, with no refused first try, and so does
  a batch request. A batch request refused for its schema comes back as not answered and worth sending again
  (`resend`), the schema now remembered; `askInBatch` sends those again at once, once, in one new batch at the batch
  price, and waits for it before anything is asked at the normal price. A job that stops while that batch is out takes
  it on resuming, as any batch of its own. An answer to a request sent with the schema in its instructions is read as a
  direct call's is (the JSON in the reply, checked against the same schema; its cost note says so), and so is one sent
  that way by a process that has since restarted. Why each request went unanswered is in the closing progress line
  (the two commonest reasons, counted), in its data (the five commonest) and in a warning in the log, for any reason:
  refused, errored, cancelled at the wait limit, results not readable, batch not taken.
- **How it is measured.** No real batch was sent: each costs money, and paid calls are the owner's to start. Tests: 5
  for the provider (a refusal marks the schema and asks for a re-send, which carries the schema in its instructions,
  as later direct calls do; another schema is still sent constrained; a restarted process reads such an answer, and a
  reply with no JSON fails as a direct one does; a stopped job's batch read for "any JSON" is never sent again), 4 for
  the helper against the real ledger (sent again once and answered at half price; refused again and asked at the
  normal price with the reason in the closing line; a re-send the service does not take; a job stopped while the
  re-send is out takes it on resuming and sends nothing more), and the closing lines of the cancelled-batch, research
  and render batch tests. Of 8 deliberate breaks (7 of the provider's rules, 1 of the helper's resume rule), all now
  fail a test: one (an answer read as constrained, losing the ledger's note) needed a tightened case, and the resume
  test was made independent of the rows' times.
- **Left.** After each deploy the first batch with such a schema is still refused once (free, a few minutes) before it
  is sent again: remembering across deploys would mean storing it, for a refusal that costs nothing. The refusal's
  words in a batch are not yet seen; the provider matches the words a direct call's refusal has had since D25. If the
  batch words it otherwise, or errors for another reason, the requests are asked at the normal price as before, and the
  closing line and the log now say why. How long an answered batch takes, and the saving, is still to be measured
  (KI-624).

Alternatives not taken: always giving the staging's schema in the instructions (constrained decoding is the better
answer where the API takes the schema, and the provider learns each schema's fate rather than guessing it); splitting
or simplifying the staging's schema (it changes what the choreographer is asked, its prompts and its tests, a much
larger change for no better answer); storing the refused schemas in the database (a migration, for a refusal that
costs nothing and a few minutes once a deploy); sending again more than once (a second refusal means the work-around
did not work, and the normal price is the safe answer); and turning the batch off for the staging (the owner chose
batch mode for its half price).


## SW-077: Someone still standing at a cut is kept or walks off rather than vanish, and a solid thing gives way only where they stand

Date: 2026-12-13. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art,
no change to the render contract), on the owner's direction: "keep pushing until the system is basically flawless
front to back I don't want to have to be fixing issues like this throughout the build and future". Built as KI-815,
under SW-063's rule: a check any story's build runs, a fix it makes by itself, a count on the report.

- **Why.** The continuity check counts someone standing as a place's shot ends who is not there as its next opens
  (VANISH): to a viewer they blink out of the room at the cut. After KI-814, 300 random stories (KI-811's, with the
  narrator) still had 72, and story 1 rebuilt 6. Four causes. Someone the next shot stages to come on again later in
  it vanished at the cut and came back (31 of the 72): only an entrance within `AT_THE_CUT_MS` was kept from the first
  frame. Of those with no time to walk off before the cut (KI-792), some had their walk off just after it blocked only
  by the order they were tried in (one walking off passed another still standing, whose every way was then blocked,
  where the other way round both went), or by someone the next shot brings on as it opens where they stand or walking
  on past them (the choreographer, not knowing they were still there, staged a newcomer on their spot). The rest had no
  way off clear of the narrator's corner. Objects too: someone kept on from the cut with their own phone in their
  hands, beside a phone the last shot left on the floor, was taken as setting that one down 1.5 s in (KI-813), so the
  floor's phone vanished at the cut. And fixing story 1's case stood a newcomer in the middle of the depot's crates: a
  solid thing someone already standing there at the cut reaches into gave way whole for them (KI-709), so others could
  be placed in it; story 1 had 10 people in solid things, most on the basement's stairs.
- **The rule.** Someone still standing at the cut whom the next shot of the place brings on again, at the cut or
  later, is there from its first frame (`alreadyHere`), opening in the pose and facing they came on in, with no hop
  from before it (`onFromTheCut`: what the shot staged for them before their entrance was never seen); their lines
  stay. Those with no time to walk off before the cut walk off just after it (`leaveAfterCut`) in the order that lets
  most of them go: each order of up to `MAX_ORDERED` (4, so 24 orders) is tried; fewest left without a way off, then
  fewest newcomers made to wait, then fewest popped away; the order they stood in where those tie. Where someone the
  shot brings on as it opens stands where they would walk, or walks on past them, the newcomer comes on a moment later
  instead, once they have gone (the soonest time, `LEAVE_STEP_MS` apart, up to `LEAVE_AFTER_MS` + `NEAR_SPOT_MS`,
  1.2 s; their walks tried before the pop), only where nothing of the shot is timed by the newcomer's coming on
  (`waitsFor`: on for `LEAVE_MIN_MS` at least after, no pose, turn, hop or line of theirs, no thought shown, no shape,
  word or object coming on or moving and no camera move until their entrance is done), someone of the shot before
  only within `AT_THE_CUT_MS` of the cut (as the continuity check and `walkBackOn` take them), and a walk on passing
  no one and not the narrator's corner where it did not as staged; the scene's notes count them. Someone here at the
  cut whose drawing held one like an object as the place's last shot ended, and who never lets go of it until a prop
  of it comes on (`keepingTheirs`, `ownAtCut`; not one carrying several), set nothing down: the one left is that one,
  there from the first frame; and one new at the cut is not theirs (`whoseAtCut`, told the place's last shot by
  `lastShotsOf`): it grows in. A solid thing someone already standing there at the cut reaches into gives way where
  they stand, and only there (`outside` in `spaceActors`): the rest of it is kept clear of the others.
- **How it is measured.** No spend: every story built with this code and with the code before. KI-814's random
  stories, 300 at seed 1: people vanishing at a cut 72 to 13, walks off just after a cut 164 to 189, 23 shots with a
  newcomer made to wait; 300 at seed 2: 56 to 11; seed 1 again at the channel's 3 s still limit: 74 to 14; each left
  with no way off clear of the narrator's corner. Out and back 4 to 7, 6 to 9 and 4 to 7: in each, 3 people who
  vanished at a cut now walk off just after it and are back where they stood at the place's next cut, with no clear
  way back on (KI-812's left). KI-809's 400 pick-up stories: flags 431 to 389 (people gone at a cut 47 to 10, objects
  there from the cut 38 to 34); KI-813's 300 set-down stories: people gone at a cut 17 to 3, objects there from the
  cut 19 to 15; nothing new in any. The earlier checks' 1,500 random stories: the same. None of those has a solid
  thing: a random-layout check of the solid things through the builder's own search (3 seeds, 4,000 layouts each)
  stood a newcomer in one about 1,830 times a seed before and 660 now, with no layout newly short of room and no one
  already standing there moved more. Story 1 rebuilt as staged: continuity 14 to 13 (a member of the depot's staff
  no longer vanishes at the SH054 to SH055 cut); people in solid things 10 in 6 shots to 4 in 3 (the basement's
  stairs kept clear: its shots' median zoom 2.00 instead of 1.84, 9 shots changed); stage issues, captions and empty
  shots the same. Tests: 16 new and 1 rewritten. Of 35 deliberate breaks, 33 fail a test; the other 2 change nothing
  (an early refusal in `inWayOf` that `waitsFor` repeats; the KI-811 trial built without the place's last shot, both
  of whose builds compare like with like, the final pass told).
  Story 1's figures here, above and below are render 4's staging as it was (with copies of one drawing in 52 of its
  107 shots, which the plan no longer stages: STAGE-1). As the plan stages it (one drawing per person; measured after,
  2026-12-13): continuity 0 to 1 (a man reading a newspaper moved 2% of the frame at the SH121 to SH122 cut: KI-817,
  fixed by SW-079); no one vanishing at a cut, before or after; people in solid things 2 in 1 shot (SH018's table and
  chairs) before and after; 18 shots changed (15 by KI-817's cause, put back by SW-079; 2 by KI-818's, someone already
  here whom a shot brings on later taking the pose they come on in just after the cut; 1 a repeated pose dropped, with
  no change seen).
- **Left.** 13 of the 300 still vanish at a cut, each with no way off clear of the narrator's corner and no room to
  pop away, counted with the reason in the notes. The 3 more out and back above. A newcomer made to wait comes on up
  to 1.2 s later than staged. Story 1 keeps 4 people in solid things: two at SH018's table and chairs and one at
  SH044's desk (the free floor short for the shot, KI-787), and one at the edge of SH068's shelves of crates, with no
  room clear of both the stairs and the shelves without moving someone already standing there. The report counts
  them only in each shot's note ("not kept clear in this shot"), not as a total.

Alternatives not taken: telling the choreographer who is still standing at each cut (a prompt change and a re-staging
of every story, and a newcomer could still be staged on their spot); popping away whoever a newcomer blocks (a pop is
itself a jump, so it stays the last resort, after the walks and the wait); keeping the newcomer's time and moving
their spot (the spacing places them, and moving them past someone still walking off would put them in that walk);
and moving someone already standing in a solid thing out of it (a jump at the cut: it gives way where they stand).

## SW-078: The render's report counts whoever is left standing in a solid thing at their feet

Date: 2026-12-13. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art,
no change to the render contract), on the owner's direction: "I don't want you checking shit by shot I want the system
to be doing that itself for autonomy in the future". Built as KI-816, under SW-063's rule: a check any story's build
runs, a fix it makes by itself, a count on the report.

- **Why.** People are drawn over the set, so someone stood where a solid thing comes forward to their feet (crates,
  shelving, stairs, a desk, a dock) is drawn inside it (KI-709). The scene builder keeps people clear of them where
  there is room; a solid thing gives way where there is none, or where someone already standing there at the cut
  stands in it (KI-815), and the scene's note names what gave way. Nothing counted who was left in one, and no check
  named them: story 1 rebuilt with KI-815 still stood 4 people in 3 shots in them, and only a sim run by hand found
  them. So the owner would find them by watching, and nothing measured whether a change left more or fewer.
- **The rule.** After the narrator is placed, the render job measures the scenes as rendered (`inSolids`,
  `stage/in-solids.ts`) as the spacing measures them (`peopleInSolids`, `stage/spacing.ts`): someone with more than
  `BODY_IN_FRONT` (20%) of their width, their widest drawing in the shot, over a solid thing at their feet
  (`solidsAtFeet`) on the floor the shot stands its people on (`surfacesAt`), named with the one they stand furthest
  into; a piece cut from the set, drawn over whoever stands behind it, is not counted (KI-787). Each is on their
  scene's row ("in a solid thing: who stands in what, N% of their width over it") and in the 'solids' check, which
  counts them and their shots and names the first five. The check is information only (`INFORMATION_CHECKS`, as the
  continuity and flight checks): never counted in `checksPassed`, shown by the Judge as INFO, never a failed check.
  The dashboard names it "People inside solid things". No such check where no shot's set was read for its solid
  things with a floor its people stand on (another channel's look reads none). Nothing is moved.
- **How it is measured.** No spend. Story 1 rebuilt as staged: 4 people in 3 shots (two at SH018's table and
  chairs, one at SH044's desk, one at SH068's shelves of crates), the same people as the sim's own count; with the
  code before KI-815, 10 in 6, the same again. One run of the narrator's render test with its set read with a stand
  and crates put the check in the report (passing: the trader was moved out of the crates) and left `checksPassed` as
  it was. Tests: 7 new and 1 changed. Of 15 deliberate breaks, 14 fail a test; the 15th, the job leaving the check
  out of the report, fails none (the job's list of checks is run only by the render tests, as for the continuity and
  flight checks).
  Story 1's figures here are render 4's staging as it was (with copies of one drawing in 52 of its 107 shots, which
  the plan no longer stages: STAGE-1). As the plan stages it (one drawing per person; measured after, 2026-12-13): 2
  people in 1 shot (SH018's table and chairs), with the code before KI-815 and before KI-814 too; so what is left in
  story 1 is those 2. Built as KI-816: LIVE at `0272bad` (2026-12-13 11:24 UTC).
- **Left.** The 4 in story 1, as KI-815 left them: SH018's and SH044's free floor short for the shot (KI-787), and
  SH068's with no room clear of both the stairs and the shelves without moving someone already standing there.

Alternatives not taken: a staging check (a shot breaking one is re-staged, a paid call, and the choreographer's new
staging meets the same floor: what the spacing could not keep clear it could not either); failing the render on it
(the video is still worth watching, and the owner decides); and counting only the shots whose note says a solid thing
gave way (later passes, the narrator's corner among them, move people after the spacing, so only the scenes as
rendered tell who is left in one).

## SW-079: Someone kept on at a cut, or walking off just after it, keeps their head where it was

Date: 2026-12-13. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art,
no change to the render contract), on the owner's direction: "a lot of small nuances and ensuring they don't reappear
in similar ways on the future regardless of the topic". Built as KI-817, under SW-063's rule: a check any story's
build runs, a fix it makes by itself, a count on the report.

- **Why.** Story 1 as the plan stages it (one drawing per person) had one continuity finding left after KI-815: the
  man reading a newspaper in the police office moved 2% of the frame at the SH121 to SH122 cut. Someone kept on from
  the cut opens in the pose they came on in (KI-815), and that pose was drawn with a sideways move: its head kept on a
  pose since taken off before it (KI-740). The step that keeps each head in place at a change of pose
  (`withHeadsKept`) measures every pose from the opening one, so it set that move again from nothing, while every step
  before it had stood the person by where the pose was drawn: they moved by the move, at the cut, and the spacing,
  which places each person by their first pose (KI-774), moved 13 more of story 1's shots with them. A new randomized
  check of where each person's head is at every cut within one place, drawn as the renderer draws it (300 random
  stories at each of two seeds), found more of the class: someone walking off just after a cut (KI-792) was stood
  where they stood with the sideways move of the pose they show dropped, so their head jumped at the cut, just before
  they walked. 155 heads moved 0.2% of the frame or more at a cut, 77 of them 1.25% or more (what the continuity check
  counts as a move), up to 4%.
- **The rule.** The pose someone opens a shot in is never moved: a sideways move left on it is folded into where they
  stand (`withHeadsKept`), where every step before already stood them; nothing else changes. Someone walking off just
  after a cut has their head where it was at the cut: the pose they show, drawn on its own with no sideways move,
  stands that much further over (`leaveAfterCut`), as someone staying through the shot already did (KI-811). Keeping
  their head there showed the walk off's overlap rule to be stricter than the spacing's own: it measured them with the
  spacing's reach, which counts a pose's sideways move both ways, so some with room to walk off popped away or
  vanished instead. A way off is now refused only where the two drawings, as they are at each moment both stand at
  their spots (from coming on, once there if they walk on, until a little after they set off: the spacing's own
  window), are closer than the overlap rule allows, and not by someone who stood as close at the cut (there from the
  first frame as the shot before left them: its spacing stood them so). And the pose a newcomer comes on in no longer
  stops them coming on a moment later (`waitsFor`: it comes on with them).
- **How it is measured.** No spend. Story 1 as the plan stages it: continuity 1 to 0 (the reader stays put); 15 shots
  back where they were before KI-815; people in solid things (2, in SH018), empty shots (8), stage issues (0) and
  captions the same. The new check, 600 random stories against the code before: heads moving 0.2% of the frame or more
  at a cut 155 to 46, 1.25% or more 77 to 23, the largest 4% before and after (one left at seed 2, there before too);
  people moving at a cut 93 to 29, vanishing 12 to 6 (each now walking off), appearing (15) and changing pose (8) the
  same; no opening pose moved, before or after. 2 people move at a cut who did not: one in a story where someone who
  vanished now walks off (the shots after differ), one moved by the shot's own spacing (KI-819). The 13 earlier
  randomized checks give the same results. Tests: 4 new and 2 changed. Of 8 deliberate breaks of the new rules (the
  walk off's head, the entrance pose, the exemption at the cut and its width, the drawings at each moment, the moments
  measured, their window, and the fold), each fails a test. Built as KI-817: LIVE at `064ed40` (2026-12-13 12:21 UTC).
- **Left.** KI-818: someone already standing at the cut whom the shot brings on later takes the pose they come on in
  just after the cut, not when the shot has them come on (story 1's officer pushes the door in SH022 1.35 s early, and
  the masked man in SH031 hops 2 s after he stands). KI-819: the shot's own spacing can still move someone standing at
  the cut (29 people in the 600 stories, none in story 1): it counts a pose's sideways move both ways, as the walk
  off's rule did. KI-818 is fixed by SW-080.

Alternatives not taken: measuring the spacing's spot by the opening pose as drawn rather than folding its move into
where they stand (the head-keeping step would still have set the move again; folding gives the same drawing with one
number fewer, and every later check reads where they stand); placing the walk off by their feet as before (their head
jumps at the cut, where the eye is); and keeping the spacing's measure for the walk off while letting through only
those who stood as close at the cut (tried: alone it changed nothing, as the poses after the cut still counted both
ways).

## SW-080: Someone already standing at a cut takes the pose they come on in when the shot has them come on

Date: 2026-12-13. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art,
no change to the render contract), on the owner's direction: "a lot of small nuances and ensuring they don't reappear
in similar ways on the future regardless of the topic". Built as KI-818, under SW-063's rule: a check any story's
build runs, a fix it makes by itself, a count on the report.

- **Why.** Someone still standing at a cut within one place whom the next shot of it brings on later (popping up or
  walking on) is there from its first frame (KI-815, SW-077), opening in the pose they come on in; `keepPosing`
  (KI-762) then opened them in the pose they were last seen in and took that pose a snap (400 ms) after the cut. A
  pose the choreographer timed by a word came early, and a hop timed with it was left on its own: story 1's officer in
  SH022 pushed the door at 0.4 s rather than 1.75 s, and the masked man in SH031 stood at 0.4 s and hopped alone at
  2.4 s, where before KI-815 he stood up with the hop. Of 600 random stories, 309 such beats came early, by about 370
  ms on average and up to 740 ms.
- **The rule.** `alreadyHere` says when the shot has each person it keeps on from after its first frame come on
  (`cues`: their entrance's time), and `keepPosing` takes the pose they come on in then, the pose they were last seen
  in until then: where that is later than a snap after the cut, leaves half a snap before their next pose, and is seen
  for `SEEN_MS` (400 ms) before they walk off (the walk off before the cut was timed by the poses after it,
  `leaveBeforeCut`). Else a snap after the cut, as for anyone already here. Someone coming on in the drawing's base
  pose (the plan's placeholder) stays in the pose they were last seen in, and someone last seen in the pose they come
  on in is unchanged, as before.
- **How it is measured.** No spend. Story 1 as the plan stages it: 2 shots change, each back as it was before KI-815
  (SH022's officer pushes the door at 1.75 s with the narration; SH031's masked man stands up with his hop at 2.4 s);
  continuity (0), empty shots (8), stage issues (0), captions and people in solid things (2, in SH018) the same. A new
  count in KI-817's randomized check of heads at cuts, 600 random stories against the code before: of 355 people kept
  on at a cut whom the shot staged to come on after a snap in a pose of its own, 309 took it early and 3 on time
  before; now 298 on time and 14 early, each of them walking off 750 ms into a 1.5 s shot, too soon after their
  entrance for the pose to be seen then (43 were last seen in that pose, before and after; 144 more come on in the
  drawing's base pose and stay as last seen). People flags, heads at cuts and the 13 earlier randomized checks give
  the same results. Tests: 3 new (the cues, the rule and its limits, and two shots built end to end). Of 11 deliberate
  breaks, 10 fail a test; the 11th (passing the cues when `alreadyHere`'s change is skipped) can change nothing, as no
  one they name is then held at the cut, so that guard was dropped.
- **Left.** The 14 in the 600 stories who walk off too soon after their entrance: 2 of them could be seen in the pose,
  were the walk off timed after it, and 12 are in shots too short for both. KI-819: the shot's own spacing can still
  move someone standing at a cut. Built as KI-818: LIVE at `e93b34b` (2026-12-13 12:58 UTC).

Alternatives not taken: keeping the drawing's base pose (the plan's placeholder) before their entrance, for
`keepPosing` to replace with the pose they were last seen in (that pose is drawn at another size and may be off-model,
and a seated person would read as standing up at the cut); and timing the walk off before the cut after the beat (2 of
the 14 left would gain, the walk off's rule would change for everyone).

## SW-081: Everyone standing somewhere is measured as their drawings are drawn

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art,
no change to the render contract), on the owner's direction: "a lot of small nuances and ensuring they don't reappear
in similar ways on the future regardless of the topic". Built as KI-819, under SW-063's rule: a check any story's
build runs, a fix it makes by itself, a count on the report.

- **Why.** KI-817's randomized check of heads at cuts found 29 people in 600 random stories still moving sideways at a
  cut within one place, up to 4% of the frame (none in story 1). A pose is drawn moved sideways to keep the head in
  place (KI-735), one way; the spacing, the narrator's corner, the keep-in-frame rule and the camera's hold box all
  reckoned that move both ways round. Two people who stood clear of each other at the cut were found overlapping and
  pushed apart; someone the spacing kept on their spot was moved again by the corner's clearing (up to 2.5% of the
  frame); the room kept for the poses a person takes in the place's later shots was reckoned from where they stand,
  not from their head, which a cut within the place keeps (KI-817); and a turn the staging adds after the spacing
  (`faceTheAction`) could swing a drawing into the room kept for a neighbour's later poses, so the next shot of the
  place moved both at its cut (1.8% of the frame, after a cutaway).
- **The rule.** Everyone standing somewhere is measured as their drawings are drawn. The spacing measures how far each
  person's drawings reach to each side of where they stand (`reachesOf`): someone already standing at the cut keeps
  the way they face, so each of their poses reaches as it is drawn; a newcomer, who may yet be turned round, as far
  both ways, as before. The overlap rule allows each pair by the further reach of the narrower, as before, so someone
  kept on is allowed the same overlap as in the shot before. The poses taken in the place's later shots (`posesAhead`)
  are reckoned about the head, toward the way the person faces at the end of the shot, each faced as the staging will
  face them in its shot (`facedBy`, the rule `faceTheAction` turns people by: someone held opens the way the shot
  before left them and turns to the group's centre; no one turns alone or seated through the shot; a walk-on faces the
  way they walk); a pose shown across a turn counts both ways about its head, and someone away for one shot of the
  place is followed into the next, where the place keeps their spot (KI-811). Someone a shot has there from its first
  frame after staying through the cut is drawn, pose by pose, where that shot drew them (`drawnAsWas`); one who would
  be moved further than a pose ever is (`MAX_POSE_SHIFT`) walks off, as before. The narrator's corner (`clearActors`),
  the keep-in-frame rule and the camera's hold box (`boxToHoldAt`) measure each drawing where it is drawn
  (`drawnReach`), and `turnsKeptClear` keeps a turn clear of the room kept for the others' later poses as well as of
  their drawings.
- **How it is measured.** No spend. KI-817's randomized check of heads at cuts, 600 random stories against the code
  before: people moving sideways at a cut within one place 29 to 0; heads moving at such a cut by 0.2% of the frame or
  more 46 to 7, by 1.25% or more 23 to 0, the largest 4.00% to 0.90%; people popping up again after walking off 15 to
  13 (one new, of KI-812's kind); poses (8), vanishing (6) and KI-818's beats the same; the 13 earlier randomized
  checks the same, byte for byte. Story 1 as the plan stages it: continuity (0), empty shots (8), stage issues (0),
  captions and people in solid things (2, in SH018) the same; things cut at the frame's edge 5 in 4 shots to 3 in 3,
  slivers at it (KI-748's measure) 12 (24.1 s) to 10 (20.4 s); the newsroom as before, overlapping by nothing; the
  hangar's first crewman, who stood partly in front of the helicopter where a later shot of the hangar needed them,
  stands beside it in every shot of the hangar. Found and fixed while measuring it: a later pose reckoned both ways
  from the head, with the head both ways from the person's spot, was given room twice over (story 1's seated colleague
  in the newsroom was given 3% of the frame more each side and stood in a desk). Tests: 20 new (17 in a new file,
  `as-drawn.test.ts`) and 3 changed. Of 24 deliberate breaks, 22 fail a test; the other 2 (`build.ts` passing the
  later poses without the head, or the turns' check without them) are caught by the randomized check, which finds
  people moving at cuts again (1 to 4 in 300 stories, up to 1.84% of the frame).
- **Left.** KI-820: measured where its drawings are, story 1's SH015 ends 0.4% of the set inside the keep-in-frame
  margin where two of its camera keys are eased so nothing comes back into the narrator's corner (no one is cut off).
  The 7 heads still moving at a cut in the 600 stories, none by 1.25% of the frame or more. Built as KI-819: LIVE at `a53da92` (2026-12-17 00:19 UTC).

Alternatives not taken: measuring newcomers as drawn too (the way the staging turns them depends on where the spacing
stands them, so it is not known when they are spaced); turning people before the spacing (the same reason); and
keeping the both-ways measure with more overlap allowed for those held (people would stand further into each other
where their drawings do reach).

## SW-082: One measure of what the camera must hold, and no change of camera leaves anyone further out

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art,
no change to the render contract), on the owner's direction: "a lot of small nuances and ensuring they don't reappear
in similar ways on the future regardless of the topic". Built as KI-820, under SW-063's rule: a check any story's
build runs, a fix it makes by itself, a count on the report.

- **Why.** Measured where its drawings are (KI-819), story 1's SH015 ended 0.4% of the set short of the keep-in-frame
  margin for 40 of its frames. Two causes. The framing and the checks of what a camera must hold measured a pose
  differently: the framing took a drawing's own width plus its sideways move (KI-735), never floored at the standing
  figure, while the camera's hold box and the spacing as drawn floored it before the move; and the hold box and the
  top of a figure took no pose at its scale. So the framing held less than the check asked for. And a change the build
  makes to a finished shot's camera was refused only where it cut off someone the shot's own camera held whole: one
  the shot held a hair short of its margin excused any framing of them, and in 900 random stories a later framing at
  a cut within one place left a clerk out of the picture for 3.6 s (up to 18.9% of them cut).
- **The rule.** One measure of a pose's width (`poseHalf`, `stage/motion.ts`): as wide as its drawing at its scale,
  never narrower than the standing figure, before its sideways move. The framing (`actorHalfWidth`), the spacing as
  drawn (`drawnReach`) and the camera's hold box (`boxToHoldAt`) all reckon each pose so, and a figure is as tall as
  the pose shown is drawn (the framing, as its tallest). A change the build makes to a finished shot's camera (the
  joins at a cut within one place, the edge moves, someone staying through a shot rather than walking off, the later
  moves of things: `asGood`; a presenter beat's room: `presenterRoom`) is refused where it leaves anyone, at any frame
  it changes, further out of the picture than before, on any side, by more than 0.1% of the set (`heldWorseAt`, from
  `heldShortSides`): each person on stage in both by themself, so someone already cut excuses no one else; someone on
  stage only after the change (staying where the shot before walked them off, KI-811) no further out than the shot
  fell short of holding those it had then. A side that leaves someone barely in (under a fifth of them inside, KI-748's
  measure) counts as no further out than that, so letting a sliver go is no loss; within the framing's rounding (0.2%
  of the set) counts as held.
- **How it is measured.** No spend. 900 random stories (3 seeds of 300) against the code before: shots whose camera
  does not hold everyone 13 (367 frames) to 9 (76 frames); people cut at the frame's edge in 7 shots (150 person-frames)
  to 6 (42); the clerk left out for 3.6 s is held, and three shots held a hair short (0.21% to 0.47% of the set) hold
  everyone; the 9 left are all people walking off just after a cut (KI-821). The 17 earlier randomized checks the same,
  byte for byte. Story 1 as the plan stages it: SH015 holds everyone in every frame and ends on SH016's opening framing
  by itself; SH009's edge move aims 2.1% further left, not 1.8%; continuity, stage issues, captions, things cut at the
  frame's edge and slivers at it the same. Found and fixed while measuring it: a first version counted someone off the
  stage as held, so staying through a shot (KI-811) was refused against walking off, and in one random story a guard
  popped away rather than stay. Tests: 11 new (`held.test.ts`) and 2 changed. Of 14 deliberate breaks, 14 fail a test
  (among them: the floor taken after the move, the scale left out across or up, the check whole or not, everyone taken
  together, the sides taken together, no cap for those barely in, a looser slack, no rounding, someone coming on
  excused or held to nothing).
- **Left.** KI-821: someone walking off just after a cut within one place is added once the shot's camera is final, and
  can stand inside its margin or be cut at its edge before they go. Things a shot stages in the air (`flightsWholeAt`,
  KI-802) are still checked whole or not, in the joins and a presenter beat's room alike (measured since, 2026-12-17:
  900 random stories with helicopters hovering, lifting off, landing and crossing (3,446 shots staging a flight, 1,680
  push-ins staged, half with the narrator) leave nothing in the air cut in any of 346,137 frames, and the last guard
  (`flightsKept`) never had to put a camera back; whole or not is the stricter rule there, so no change). Built as
  KI-820: LIVE at `a3bd7a1` (2026-12-17 01:16 UTC).

Alternatives not taken: holding every change of camera to holding everyone whole (where the shot's own camera does not
hold everyone, someone walking out of the picture, no change would pass, the narrator's corner's clearing included);
comparing the whole shot's shortfall rather than each person's (someone already cut would excuse leaving out
another); and comparing the worst side only (someone cut at the top would excuse leaving them out at the side).

## SW-083: Someone walking off just after a cut is counted where the shot leaves them at the frame's edge

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art, no
change to the render contract), under SW-063's rule: a check any story's build runs, a fix it makes by itself where one
exists without breaking another rule, a count on the report. Built as KI-821.

- **Why.** After KI-820, 9 shots of 900 random stories still have a camera that does not hold everyone (76 frames). Each
  is of someone the shot before left standing in the place, whom the staging keeps there at the cut and walks off just
  after it (KI-792, `leaveAfterCut`); in 6 of them the frame's edge cuts them (42 person-frames, up to 21.1% of the
  figure). The continuity check leaves such a walk off out on purpose (CROP), so nothing said so.
- **The rule.** They stay fitted in last, so the shot, its camera included, is what it was without them, and each sets
  off as soon as the rules let them: `LEAVE_STEP_MS` (100 ms) after the cut at the soonest, `SEEN_MS` after their last
  action, `TURN_FROM` (300 ms) where they turn or stand up to go (a turn at the cut reads as a jump: KI-740, KI-762), by
  the nearer side where it is clear. Where the shot's camera does not hold one of them inside its margin at some frame
  before they set off, the scene's notes count them: "N person(s) still here at the cut stand at the frame's edge until
  they go, cut or inside its margin: the shot is framed without them (KI-821)".
- **How it is measured.** No spend. 900 random stories (3 seeds of 300): of the 9 shots KI-820 left whose camera does
  not hold everyone (76 frames), every person already sets off at the soonest those rules allow: 100 ms after the cut
  (2), 300 ms as they turn or stand up to go (6), and 640 ms, a beat after their last action (1); they stand there 3 to
  20 frames, and in 6 the frame's edge cuts them (42 person-frames, up to 21.1% of the figure). The note is on those 9
  shots and no other; the shots themselves are as they were (the change adds a note only). Story 1 as the plan stages it
  is built byte for byte as before; its one walk off just after a cut (SH103) is held whole, so it has no such note.
  Tests: 1 new (`cut-continuity.test.ts`: pushed in, the frame's right edge through them, they are counted; the wide
  shot holds them whole and they are not).
- **Left.** They are still seen at the frame's edge for that moment (0.1 to 0.7 s), counted in the scene's notes. Built
  as KI-821: LIVE at `5df6e30` (2026-12-17 01:39 UTC).

Alternatives not taken: framing them with the shot's own people (KI-792's first try, which flattened story 1's push-ins
on the masked man in the hangar, SH002, and on the officers in the police office, SH015, and changed 16 more shots);
framing them only where that changes nothing else the camera is checked for (a camera widened for a moment to hold
someone walking off is a jump at the cut where the cut is joined, KI-734 and KI-800, or else a pull back and in again
just after it that the story did not stage); setting them off at the cut itself (a turn or a stand-up at the cut reads
as a jump, KI-740 and KI-762, and someone gone at the cut was never seen there); popping them away where they stand
(someone seen to vanish, the fault KI-792 fixed).

## SW-084: Someone with no way off clear of the narrator's corner goes by it, the narrator stepping aside for that shot

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art, no
change to the render contract), under SW-063's rule: a check any story's build runs, a fix it makes by itself where one
exists without breaking another rule, a count on the report. Built as KI-822.

- **Why.** Since KI-815, someone still standing at a cut within one place whom the shot before had no time to walk off
  (KI-792) goes just after it, in the order that lets most of them go. What was left: 13 people in 300 random stories,
  and 5 in 175 with another seed, still vanish at the cut, each because the next shot's framing (a push in, say) puts
  where they stand in the narrator's corner, every way off passes him or someone here, and popping away where they stand
  meets his corner too (KI-814 holds every way clear of him). Someone standing in the room is gone at the cut.
- **The rule.** The build records how many vanish so in each shot. Once every shot is final it offers each such shot
  staged again as if his corner were not there (`leaveAfterCut` without `clear`, a `CornerAside`): they walk off by the
  first way clear of the people here, else pop away where they stand, or, where the place's next shot (joined by a cut)
  has them back where they stood as it opens, stay through the shot (KI-811), the next shot then opening with them
  there, where that is as good in all else. It is not offered where the shot comes in on a fade or a dip (a move in
  time: no one is seen to vanish across it), where the next shot is one of these itself (which plays would hang on the
  other), where walking off would have them pop up again at the next cut (an out and back, `backAtCuts`), or where
  anything else of the shot would change. The narrator plan then steps him aside for that shot ('zone', `leave`), as for
  a corner that cannot be cleared: held to the nearer change of place where it would leave him away for one lone shot of
  its place (KI-757), only where his run away is no longer than `maxAwayMs` (15 s for Say What?), and never in an empty
  shot (KI-799, which is his to present). Only where he is away is the shot played so staged, its note saying so;
  elsewhere they vanish as before, counted. The job's continuity check reads the shots as played.
- **How it is measured.** No spend. 475 random stories (seeds of 300 and 175): the shot is offered for 12 people in 12
  shots (11 walking off, 1 staying through it) and the plan steps him aside in all 12; people vanishing at a cut go from
  13 to 4 and from 5 to 2; no new continuity flag in either; every shot so staged is valid (the render contract and
  `stageIssues`). Story 1 as the plan stages it is built byte for byte as before (it has none). Tests: 8 new
  (`narrator.test.ts`: the plan's step-aside taken at a change of place, held to the nearer change of place, refused
  over `maxAwayMs` and never in an empty shot, and `narrate` playing it, replacing the note and carrying the next shot's
  opening; `cut-continuity.test.ts`: walking off and staying through it with him aside, the continuity check clean as
  played, and nothing offered into a fade). 12 deliberate breaks of the change each failed a test.
- **Left.** 6 of those 18 still vanish: 5 where walking off would make an out and back at the next cut, and 1 where
  someone the shot brings on stands in every way off, his corner aside. Where his run away would pass 15 s (a long visit
  of one place) he stays on and they vanish as before, counted in the scene's notes. Built as KI-822: LIVE at `62d8222`
  (2026-12-17 02:38 UTC).

Alternatives not taken: walking or popping them away through his corner with him on screen (a person over the mascot,
the fault KI-814 fixed); easing the shot's camera back until where they stand is clear of his corner (it flattens the
shot's push in and, at a cut within one place, is a jump or ripples into the joined cuts beside it, KI-760, KI-800 and
KI-820, SW-083's objection to framing them); marking the shot 'zone' outright whatever the run (a narrator blink of one
shot, KI-757, or away for longer than a visit may leave him off, 15 s); keeping them on into the next shot unasked (the
next shot's staging does not have them, and the story did not stage them there).

## SW-085: Someone with no way back on clear of the narrator's corner walks on by it, the narrator stepping aside for that shot

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art, no
change to the render contract), under SW-063's rule: a check any story's build runs, a fix it makes by itself where one
exists without breaking another rule, a count on the report. Built as KI-823.

- **Why.** Since KI-812 (SW-074), someone who went off in a place's shot and is back where they stood as its next shot
  opens walks back on, by a way clear of the people there and of the narrator's corner; where none is, they pop up again
  where they stand (an out and back, APPEAR). In 475 random stories (seeds of 300 and 175) 11 people still did, and for
  6 of them his corner was all that stood in the way (one way crossing it, the other passing someone or crossing it
  too). Their note blamed the people here and his corner alike whenever he was on screen, so it did not say which.
- **The rule.** `walkBackOn` names what blocks a way back on: the people here, where every way with room passes someone,
  or the narrator's corner, where a way clear of them crosses it. The build records each shot where someone pops up for
  want of a way clear of his corner, or of one as good in all else with it kept clear. Once every shot is final it
  offers each such shot staged again without his corner (`walkBackOn` without `clear`, its `asGood` with no corner to
  keep: a `CornerAside`, as KI-822's): whoever can now walk back on does, by the same rules otherwise (a way clear of
  the people here, room, cut off by the frame nowhere they were not, the shot as good in all else); the rest pop up as
  before; nothing else of the shot changes. It is not offered where the shot is a KI-822 one itself or opens with
  someone a KI-822 shot has stay through it (which plays would hang on the other), nor after a dip or a fade (a move in
  time, which the continuity check does not compare across). The narrator plan steps him aside for it as for KI-822
  ('zone', `leave`: held to the nearer change of place, his run away no longer than `maxAwayMs`, never in an empty
  shot). Only where he is away is the shot played so staged, the scene's notes for those who pop up then giving way to
  the aside's: a `CornerAside` now carries its notes, the notes they replace and his reason for stepping aside, so
  KI-822's offers and these share one path.
- **How it is measured.** No spend. The same 475 random stories: the shot is offered for 6 people in 6 shots and the
  plan steps him aside in all 6; out and back goes from 7 to 5 and from 4 to 0; people vanishing at a cut are as before;
  no new continuity flag; every shot so staged is valid (the render contract and `stageIssues`); each build is the same
  twice. Story 1 as the plan stages it is built byte for byte as before (it has none). Tests: 3 new
  (`cut-continuity.test.ts`: the walk back on offered with him aside and the continuity check clean as played; of two
  popping up, the one his corner blocks walking on and the other's note kept; nothing after a dip or for want of room)
  and 3 widened (`walkBackOn` telling the people and his corner apart; `narrate` replacing several notes where the first
  stood and giving his reason from the aside; KI-822's offers in the new form). Of 13 deliberate breaks of the change,
  12 failed a test; the 13th (offering wherever anyone pops up, not only where his corner is named) changes no result,
  his corner being all the offer takes away.
- **Left.** 5 of those 11 still pop up: 4 with people in every way back on and 1 with no room (KI-812's left). Where his
  run away would pass 15 s (a long visit of one place) he stays on and they pop up as before, counted in the scene's
  notes. Built as KI-823: LIVE at `20e631f` (2026-12-17 04:33 UTC).

Alternatives not taken: walking them on through his corner with him on screen (a person over the mascot, the fault
KI-814 fixed); easing the shot's camera back until their way is clear of his corner (SW-084's objection: it flattens the
shot's push in and, at a cut within one place, is a jump or ripples into the joined cuts beside it); moving the people
in the way (another person's staging changed, which the story did not ask for).

## SW-086: The camera keeps a camera's pace: no move in and straight back out, no slide just after a cut within one place

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art, no
change to the render contract), under SW-063's rule: a check any story's build runs, a fix it makes by itself where one
exists without breaking another rule, a count on the report. Built as KI-825.

- **Why.** Story 1 in full on the system (SYS-6, a local render, no spend) had the camera push in and straight back out
  (or pull back and straight back in) 22 times in 21 of its 106 shots: a beat of the choreographer's moved it in on a
  word and the next moved it back on the next, with no moment at the framing between. Four independent reviewers read it
  as the picture "breathing". And 8 shots cut to the same place on the last shot's framing (KI-734, so the cut itself
  was continuous) and then slid 5 to 16% of the frame to their own framing in about 400 ms: the jump came a few frames
  after the cut. Both are the camera moving faster than a camera does. In 475 random stories (seeds of 300 and 175) the
  slide came 76 times and the breath 6.
- **The rule** (`stage/camera-pace.ts`). A move's size is the larger of its change of zoom (factor less 1) and of aim (a
  share of the frame). A shot's first move after a cut within one place, where it starts within `afterCutMs` (600 ms) of
  the cut and is `minZoom` (5%) or larger, takes at least `paceMs` of its size: 400 ms plus 6 s for each share of the
  frame (a 10% move, 1 s). Keys that only hold the opening framing are no move. Between a move in and a move back out
  (or out and back in), each 5% or larger, the camera holds at least `holdMs` (1 s): less is a breath.
- **The fix** (`steadyCamera`, once a shot's camera is final in `buildPass`). A breath is mended by holding off the move
  back, staying on the framing moved to, or leaving out the move it would undo. A first move too fast is mended by
  easing it over its own span, easing it over the time its size needs, the same with the moves after it shifted later,
  going straight on to the framing after it, or going part of the way (at least 30%); else, where the framing it moves
  to is a plain change of framing (`FRAMING_CUT`: a zoom of 1.3 times or a shift of a quarter of the frame), the shot
  opens on that framing, a cut in, out or across as an editor would make it; else it holds the framing it opened on.
  Each change is checked by the caller as a join is (`asGood`, over the whole shot: no one cut off more, nothing into
  the narrator's corner or under the captions, never still for longer), and of those that hold the one leaving the
  fewest pace faults is kept, then the earliest in that order. What is left is said in the shot's notes.
- **The join** (KI-760, `joinCut`). Its eases are never faster than a camera moves that far (`joinEases`); each side it
  changes is steadied the same way, keeping the framing the join meets on (`steadied`); a closing may retarget the last
  move or cut it short where the camera then is; and a change that adds a breath or loses an opening's pace is not as
  good (`asGood`). No join is made where the shot cut in (the slide would come back). Only where nothing else holds does
  the last shot still hurry its close to the cut, or both meet with it hurrying, as before: a quick move ending at the
  cut reads better than a jump.
- **Counted.** The continuity check names BREATH (within a shot: in and straight back out, with the hold between) and
  WHIP (the first move after a straight cut within one place that is not a plain change, faster than the pace).
- **How it is measured.** No spend. Story 1 rebuilt as the plan stages it (render 4's drawings): breaths 22 to 0; slides
  after a cut within one place 8 to 0; moves of more than 5% of the picture in under 800 ms 16 to 9. The same 475 random
  stories: WHIP 76 to 1, BREATH 6 to 0, REFRAME 5 to 3 (all 3 there before), people vanishing at a cut 18 to 17, out and
  back as before; every story built and valid; each build the same twice. Tests: 17 new (`camera-pace.test.ts`: the
  pace, breaths, each mend in order, holding keys, the cut in and the hold, the caller's check), 1 new and 1 slowed to
  pace (`cut-continuity.test.ts`: a fast push after a cut within one place becomes a cut in, with no VANISH, WHIP or
  REFRAME), 1 new in `same-place-cuts.test.ts` (no join takes a way that moves the camera in and straight back out, or
  on too fast, where the shot did not) and its eases at pace. Of 18 deliberate breaks of the change, all failed a test,
  two only once that last test was added (the join's own refusal of a way that adds a breath or loses an opening's
  pace).
- **Left.** 9 quick moves in story 1 come mid-shot or after a cut from another place, where no rule yet asks a pace; 1
  slide in the 475 random stories, where no change held, said in the shot's notes. Built as KI-825.

Alternatives not taken: a dissolve at every cut within one place (it softens the slide but blurs two framings and
doubles the people moving between them); slowing every move of the camera (a beat timed to a word then lands late, and a
long shot drifts); dropping every move back out (a push in held to the end of a shot can leave the next cut no framing
to meet); and a jump at the cut in place of the hurried close (the fault KI-800 fixed).

## SW-087: A row of paper-white gaps alike and evenly spaced is paper (a ladder's rungs, a cage's bars)

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art, no
change to the render contract), under SW-063's rule. Built as KI-826.

- **Why.** The owner, on story 1 in full (a local render, without the paid gap reader): "There is still some whites in
  the middle of props like the guy going up the ladder". Where bars are many and close, the depth model reads the paper
  between them almost as near as the bars: a ladder's rung gaps 0.09 to 0.13 of the way to the paper, a cage's 0.24 to
  0.46, under the paper-white test's 0.55 (SW-062). No one region tells them from a white thing. But such paper comes as
  a row of gaps alike and evenly spaced, and of the white things drawn in story 1's library none that came in rows was
  both the paper's colour and read past what is round it: a stack of cards is a shade off the paper and reads level with
  it (0.015 at most), a stair's steps have white close round them, and a collar and a shirt front's two sides lie just
  under the head.
- **The rule** (`vision/gaps.ts`, version 3). A region that passes the paper-white test's colour and ring, does not lie
  just under the head and reads at least `ROW_DEPTH` (0.05) of the way to the paper is cleared where it is one of three
  such regions in a row: each two alike in size (the smaller at least `ROW_AREA`, half, of the larger's area and
  `ROW_SIDE`, 40%, of its width and of its height), their middles in a line (the middle one at most `ROW_LINE`, 15%, of
  the ends' distance off the line between them) and evenly spaced (the longer step between neighbours at most
  `ROW_STEP`, 1.35, times the shorter and `ROW_REACH`, 2.2, times the longest side among them). A gap another test
  cleared counts towards a row. It is recorded as `clearedBy: 'row'`.
- **How it is measured.** No spend: production's `findPaperGaps` over story 1's library with the depth read from the
  study's cache, every region matched with its label (818 regions of 247 drawings: 315 gaps, 479 white things, 24
  unclear). 253 gaps cleared, from 245 (the ladder's 4 rung gaps and 4 of a cage's), 78% of the gaps' area, from 75%;
  still none of the white things; the ladder and the cage checked before and after on a dark set. Each drawing is read
  again once (version 3). Tests: 5 new (`gaps.test.ts`: a ladder cleared with the reader asked nothing; a gap another
  test cleared counting towards a row; fewer than three, a row read level with the bars and a row a shade off the paper
  kept; three unalike, unevenly spaced or not in a line kept; a row just under the head kept and the same row lower down
  cleared). Of 7 deliberate breaks of the row test, all failed a test.
- **Left.** 57 gaps, 22% of their area: 39 large enough for the gap reader (on since 2026-12-13) to be asked about, and
  18 under its 600 px of a drawing 950 px long (a cage's slivers beside its bars, between fingers). Built as KI-826.

Alternatives not taken: lowering the paper-white test's bar (the cards and steps would go with the rungs); a test for
two in a row (a shirt front's two sides are two); and leaving rows to the gap reader (it is paid, it is not asked about
regions under 600 px, and a local render has none).

## SW-088: No one pops up from nothing: someone a shot brings on where they stand is there from the cut or walks on

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art, no
change to the render contract), under SW-063's rule: a check any story's build runs, a fix it makes by itself where one
exists without breaking another rule, a count on the report. It supersedes SW-063's "someone new to the place is an
entrance" (KI-795) for one who grows in where they stand. Built as KI-827.

- **Why.** Story 1 in full on the system (SYS-6, a local render, no spend): its reviewers saw people appear from
  nowhere, and the owner asked for the whole system pushed to its limits. Someone the choreographer has come on 'none'
  grows in where they stand, and no check counted it: KI-795 had taken someone new to the place for an entrance.
  Counted, story 1 had 57, 18 of them 300 ms or more into their shot (an entrance timed to a word, or a walk on the
  builder had turned into a pop for passing someone, KI-814); 475 random stories (seeds of 300 and 175) had 2,041 as
  played, 95 of them 600 ms or more into their shot. A cartoon brings people on at a cut or from the side, not out of
  the air.
- **Counted** (`popsIn` in `stage/continuity.ts`). POP: someone coming on where they stand, their head in the camera's
  picture as they do. Not one out and back at a cut within one place (the APPEAR, KI-812's), nor one who stood here in
  camera as the place's last shot ended and is back where they stand (`returning`: the VANISH). The check also says
  whether they come on within `AT_THE_CUT_MS` (600 ms) of the shot's start (`early`) and whether the place's last shot
  showed their spot without them (`newAtCut`).
- **The rule** (`noPopIns` in `stage/places.ts`, from `buildScenes` once every shot is final and the out and back is
  done). Each such person comes on another way where one holds, by the measures KI-812's walks back on use (`comingOn`):
  clear of everyone (passing no one, newly passed by no one, no closer to anyone than the overlap rule allows), clear of
  what the shot keeps clear for the narrator, cut off by the frame nowhere they were not, and the shot as good in all
  else (`asGood`). Early, or returning: there from the shot's first frame, as they come on (the cut is their entrance),
  else a walk on by the nearer side, else the other. Later: a walk on first, then there from the first frame. Never
  there from the first frame where they are `newAtCut` (they would appear at the cut, the same fault a cut earlier) or
  where a copy of them goes off before they come on (they would be drawn twice).
- **Low people** (`upright`). No one walks on seated, kneeling, crouching or lying. One kneeling, crouching or lying
  walks on standing, in their base drawing where the run has it and it stands (`stand`: `standingPose`, not seated), and
  takes the low pose as they arrive (`ARRIVE_MS`), held at least `MOVED_POSE_MS` before their next change. One on a seat
  (the seated reading, or a pose named for sitting, being slumped, driving or at the controls) does not walk on: the
  seat would come with them.
- **The step aside.** Where someone still pops up for want of a way clear of the narrator's corner, or of one as good in
  all else with the corner kept, `buildScenes` offers the shot staged again without it (`noPopIns` without `clear`,
  `asGood` with no corner: a `CornerAside`, as KI-822's and KI-823's, its notes replacing the pop-up notes), not where
  the shot already has one or is carried to by one. `planNarrator` steps him aside for it (`leave`) under KI-822's
  limits; `narrateOnce` plays it only where he is away.
- **How it is measured.** No spend. Story 1 rebuilt as the plan stages it (render 4's drawings): 57 to 9 as built; 6 of
  the 9 are in shots offered his step aside, which the story 1 sim does not play (with all 6 taken, 3 are left). The
  same 475 random stories: 2,041 to 68 as played (176 as built; 107 shots offered the step aside, 106 taken), those 600
  ms or more into their shot 95 to 3; no new fault of any other kind (APPEAR, REFRAME, VANISH and WHIP as before); every
  story built and valid; each build the same twice. Tests: 16 new (`pop-ins.test.ts`: the check's reading, each way in
  its order, the stuck cases and their notes, walking on standing, the builder's pass), KI-823's widened
  (`cut-continuity.test.ts`), and four files updated for people now there from the cut or walking on. Of 30 deliberate
  breaks of the change, 29 failed a test; the 30th changes nothing (a pop blocked by people stays blocked with the
  corner dropped, so no step aside comes of it).
- **Left.** In story 1, 2 people on a seat and 1 blocked by the people there; in the random stories, 64 with no way on
  clear of the people here (as KI-812's left, KI-824). Someone leaving where they stand mid-shot still shrinks away, in
  a step aside as elsewhere: not counted by POP yet. Built as KI-827.
  (Since SW-089, 2026-12-17: counted, GONE, and walked off or kept to the shot's end where one holds.)

Alternatives not taken: a fade in for each newcomer (a ghost of them over the set, and the look fades no one); always
there from the first frame (one the last shot showed the spot without appears at the cut, and an entrance timed to a
word comes early); always a walk on (at a cut the cut is the entrance, and a walk there holds back the shot's first
moment); and new standing drawings for low people (new art needs the owner's approval; their base drawing is used, where
it stands).

## SW-089: No one shrinks away to nothing: someone a shot takes off where they stand walks off or stays to its end

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art, no
change to the render contract), under SW-063's rule: a check any story's build runs, a fix it makes by itself where one
exists without breaking another rule, a count on the report. It is SW-088's other half (someone going, where SW-088 is
someone coming), and narrows KI-749's and KI-814's "goes off where they stand". Built as KI-828.

- **Why.** SW-088 left it: someone the choreographer has go off 'none' before their shot ends shrinks away where they
  stand, and no check counted it. Counted, story 1 had 11 (a leave timed to a word, or one the builder had left to
  shrink for want of a way off clear of someone, KI-749 and KI-814); 475 random stories (seeds of 300 and 175) had 225.
  A cartoon takes people off by walking them out of the picture or by a cut, not into thin air.
- **Counted** (`popsAway` in `stage/continuity.ts`). GONE: someone going off 'none' after they came on and before their
  shot ends, their head in the camera's picture as they do. Not one walking off, one there to the shot's end, or a prop.
  The check also says whether they go within `AT_THE_CUT_MS` (600 ms) of the shot's end (`late`) and whether the cut to
  the place's next shot would flag them were they kept to the end (`flaggedAtCut`: not in it though in its picture,
  where no shot between has them; or in it moved, grown, in another pose or turned, the nearest copy of them there from
  its start being the one compared).
- **The rule** (`noPopAways` in `stage/places.ts`, from `buildScenes` once every shot is final, after SW-088's pass).
  Each such person goes another way where one holds, by the measures SW-088's walks on use (`comingOn`): they walk off
  by the nearer side, else the other, turning to the way they go (`walkOff`), else they stay to the shot's end as they
  were as they went (`toTheEnd`); one going late stays first. A walk off sets off where the shot had them go, or
  `LEAVE_MIN_MS` (600 ms) before the end where that is sooner, and then only where they had arrived and do nothing in
  between. Never kept to the end where they are `flaggedAtCut` (the same fault a cut later) or a copy of them comes on
  after (drawn twice). Their head stays where the shot had it until they go.
- **Low people.** No one walks off seated, kneeling, crouching or lying. One kneeling, crouching or lying stands up as
  they set off, in their base drawing where the run has it and it stands (`stand`); one on a seat does not walk off (the
  seat would go with them) and is kept to the end where that holds.
- **The step aside.** Where someone still shrinks away for want of a way clear of the narrator's corner, or of one as
  good in all else with the corner kept, `buildScenes` offers the shot staged again without it (a `CornerAside`; where
  the shot also has someone popping up, one aside does both, SW-088's pass first), and `planNarrator` steps him aside
  for it under KI-822's limits.
- **How it is measured.** No spend. Story 1 rebuilt as the plan stages it (render 4's drawings): 11 to 5 as built (4
  walk off, 2 stay to the end); 4 of the 5 are in shots offered his step aside, which the story 1 sim does not play
  (with all 4 taken, 1 is left). The same 475 random stories: 225 to 93 as built and 34 as played (58 shots offered the
  step aside, 57 taken); no new fault of any other kind as built; every story built and valid; each build the same
  twice. As played, two stories trade one fault for another: someone now kept to the end stands in the way of another's
  walk on (one more POP), and a step aside for someone going leaves the narrator no time away for the next shot's (one
  more out and back). Tests: 15 new (`gone-aways.test.ts`: the check's reading and `flaggedAtCut`, each way in its
  order, the stuck cases and their notes, standing up to walk off, the head kept, the builder's pass and its step
  aside), and KI-749's, KI-814's and KI-823's tests updated for people now walking off or there to the end; of 38
  deliberate breaks of the change, every one failed a test.
- **Left.** In story 1, 1 person blocked by the people there; in the random stories, those with no way off clear of the
  people here (as SW-088's left), and the two trades above (one step aside in place of another). Built as KI-828.

Alternatives not taken: a fade out (the look fades no one); always kept to the end (a leave timed to a word is lost, and
one the next cut has elsewhere would jump at it); always a walk off (one going in a shot's last moments would set off
too late to leave the picture, and a leave just before a cut is better kept to it); and new standing drawings for low
people (new art needs the owner's approval; their base drawing is used, where it stands).

## SW-090: Heads kept off the set's painted lines: someone new to a place stands a little aside, the rest counted

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art, no
change to the render contract), under SW-063's rule: a check any story's build runs, a fix it makes by itself where one
exists without breaking another rule, a count on the report. It is KI-743's rule for the narrator (a set's lines kept
off his head) brought to everyone else, by moving the person rather than the camera. Built as KI-829.

- **Why.** Story 1's reviewers (SYS-6) saw the hangar crew in a "propeller hat" (the painted helicopter's tail rotor
  on the bald worker's crown), a register on a cashier's cap and a corkboard framing an officer's head: the outline of
  a thing painted in the set running along the top of a head or ending at it, which reads as the person wearing it.
  Nothing counted it, and the narrator's rule (KI-743) moves the camera, which would move every head in the shot.
- **Counted** (`headContact`, `personContact`, `headsOnLines` in `stage/heads.ts`). Each drawing's head outline is read
  once from its picture (`headShapeOf` in `stage/pose-scale.ts`: the head's disc as the pose sizing finds it, and its
  edge along 41 rays across 240° from straight up, with where each ray meets the figure again, an arm raised beside it).
  The set's edges are KI-743's (`stage/tangents.ts`: the 960x540 working screen, the camera at rest). The band round a
  head, from 1.5 px outside its outline and 0.45 of its radius deep (at least 3 px), stopping where the figure is met
  again: round the crown (within 70° of straight up) any edge counts; down the sides only one running along the outline
  (one crossing it is a thing behind them, not on them). A head is on the lines where at least 12% of its band is; a
  person's share is weighed by how long each pose is held (poses under 300 ms, and heads under 2 px of radius, not
  counted), mirrored with them. Story 1 as the plan stages it had 37 heads on the lines in 32 shots.
- **The rule** (`headsClear` and `movesKept` in `stage/heads.ts`, from `buildScenes` once everyone stands and faces
  where they will). Someone new to the place whose head is on the lines stands a little aside, the worst first: the
  least move, 1% to 6% of the frame either way, that takes at least half of it off, alone or with up to three people
  beside them on that side making room (each in steps of 0.5%, no more than the move nor the one nearer). A move is
  made only where it costs less than it takes off: what is left on them and what is put on those making room, with a
  price for how far everyone moves (1 per frame width, half for those making room). No one making room has their head
  put on the lines. Each move keeps what the spacing keeps: the left to right order, the floor's stretch, no one more
  overlapping, in front of a large object, in the narrator's corner or in a solid thing; and it never brings anyone
  nearer someone on stage with them, nor whoever stood here at the end of the place's shot just before (they may stay
  on to walk off after the cut, KI-792), where that leaves less than `AIR` between their drawings.
- **Not moved.** Anyone already standing here at the cut (a cut back to a place never moves its people), anyone a later
  shot of the place needs where they stand (KI-774), anyone seated; and no one where the spacing had to squeeze them or
  found no room for them all, since the place's next shot may space them again and undo the move at its cut (in a trial
  on story 1's bank, SH038: two masked men left overlapping, one moved 2% off the cash cage's bars and squeezed back at
  the next cut, his head jumping 3.5% of the frame).
- **On the report.** Each move is a note on its shot's row; what is left is a note per head on its scene's row and the
  render's 'heads' check, information only (`INFORMATION_CHECKS`), none where no shot's set was read.
- **How it is measured.** No spend. Story 1 rebuilt as the plan stages it (render 4's drawings): heads on the lines 37
  in 32 shots to 28 in 27 (4 people moved, 2% to 5% of the frame, none with others making room; each kept there in the
  place's later shots); the continuity check's 14 faults the same as before, flag for flag. First measured by mistake on
  render 4's own staging of story 1, not the plan's (53 heads in 44 shots to 41 in 39); restated. 775 random stories
  (seeds of 300, 175 and 300, the last with denser painted lines): 206 moves, 57 with others making room; as played, no
  new fault of any kind; as built, one more POP in one story (a move put the place's next newcomer on the other side of
  someone) and one fewer REFRAME, VANISH and WHIP; every story built and valid; each build the same twice. Before the
  `AIR` rule the same stories had 5 more people popping up, shrinking away or out and back at a cut: a move had brought
  them too near someone for the place's later shots to walk them on or off. Tests: 23 (`heads.test.ts`); of 48
  deliberate breaks of the change, every one failed a test.
- **Left.** Story 1's hangar crew (18 of the 28 heads left) are counted, not cleared: the tail rotor is over the floor's
  right end, the clear stretch beside the hangar door's frame is narrower than the two of them, and the floor ends at
  the wall just past it. Heads on the lines of people already here at the cut, needed where they stand by a later shot,
  seated, or in a squeezed or overfull shot, or whom no move of up to 6% clears at a price below what it takes off while
  keeping what the spacing keeps; and a move's knock-on to where a later newcomer stands.

Alternatives not taken: moving the camera, as KI-743 does for the narrator (it moves every head in the shot, and the
lines with them); keeping every copy of one person where they stand (it stopped story 1's bank flag but lost 6 of 9
moves); nudging people forward or back (the set has one feet line); widening the stretch they may stand on (the floor
forbids it); and painting the sets again (new art needs the owner's approval).

## SW-091: The gap reader is asked about the drawings likeliest to hold paper first

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art, no
change to what is asked or cleared, the reader's money and its limits as SW-065 set them). On the owner's note: "There
is still some whites in the middle of props like the guy going up the ladder etc keep pushing the whole system to its
limits". Built as KI-830.

- **Why.** The owner's previews run without the reader; a real render asks it about what the local tests leave white
  (SW-065), within its share of the render's ceiling (15%: US$3.75 of US$25, about 100 questions at the US$0.038 the
  check before each call prices one). On story 1's library under today's tests (SW-062's labels, KI-826's row test)
  the reader would be asked 164 questions about 369 regions in 159 drawings, and only 30 of those questions, about 39
  regions in 29 drawings, hold paper: the rest are white things it is right to keep. A render asked about each drawing
  as it met it, so in name order only 10 of the 29 were reached within the first 100 questions; the rest waited for
  later renders.
- **What is built.** The local tests now say, for each drawing, how near the paper the likeliest region a reader would
  be asked about reads (`lead`, `PaperGaps` in `vision/gaps.ts`: the highest depth reading among those regions; one the
  depth model did not read counts as the floor, −1; none where nothing is left to ask about), with or without a reader,
  and the drawing's note keeps it (an older note, which does not say, counts as the floor). A render reads every
  drawing once as the local tests leave it, or as a reader read it through, and places every file (`readCastGaps` in
  `stage/paper-gaps.ts`); then it asks its reader about the drawings it has not read through, highest lead first
  (`readerOrder`; ties in the order met), four at once, as before. The depth model's map of each drawing to be asked
  about is kept from its first reading for its second, so the model runs once a drawing; a reading by the reader that
  fails leaves the drawing as the local tests left it.
- **How it was measured.** No spend. Story 1's 159 drawings, the regions as the production tests leave them and as the
  labels call them: in order of `lead`, 24 of the 29 drawings with paper within the first 60 questions, 28 within 100
  and all 29 within 118; in name order 7, 10 and 16; in a random order (2,000 shuffles) 10.5, 17.6 and 20.8 on
  average. The paper drawings read further from the drawing than the white things do: the depth model is what the
  local tests already trust, short of the bar that clears.
- **Cost.** None more. The same questions are asked, each drawing once; a render whose share runs out asks the rest at
  the next render, as before. The local work for a drawing to be asked about is done twice (the depth model's map
  reused); its note and cleared copy are written twice.
- **Tests.** 6 new and 3 changed (`gaps.test.ts`, `paper-gaps.test.ts`); of 13 deliberate breaks of the change, every
  one failed a test.
- **Left.** If the questions cost the check's figure, one drawing with paper may wait for the next render. Regions
  under 600 px are still not asked about (SW-065: in story 1, 18 gaps there beside 106 white things).

Alternatives not taken: asking about the small regions too (more white things at risk of a hole than gaps to clear);
a larger share of the ceiling (more of the owner's money per render, theirs to decide); ordering regions across
drawings rather than drawings (a drawing's questions show it whole with up to six regions coloured: splitting them would
ask more questions for the same answers); and ordering by the regions' size (the largest white regions in story 1 are
white things: shirts, sheets, signs).

## SW-092: The narrator keeps his place at a cut where he stands still either side

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art, no
change to the approved look; his corner's places as KI-743 and SW-013 set them). From story 1's reviewers (SYS-6):
"corner narrator height steps at cuts: TV-head top 61%/54.5%/60.5%/55%". Built as KI-831.

- **Why.** KI-743 lets him stand a little right or lower in his corner (`narrator.places`, up to 1.2% of the width right
  and from 1% up to 4% down) where the set's lines touch him least, run of shots by run of shots, at a small price for
  moving at all and a price for a change of place at a cut. That price was charged only where the runs either side both
  had a scored frame in one window, and it was small beside the lines: on story 1 as the plan stages it he changed place
  at 33 cuts he was on screen in his corner at, 23 of them by more than 1% of the frame's height or 0.4% of its width,
  up to 5% of its height. At a plain cut a viewer sees him hop with nothing in the story for it; a short shot with no
  scored frame (one frame in ten is scored) hid the change from the price altogether.
- **What is built.** He keeps his place at a cut where he stands still in his corner either side (`held`, `keepLinesOff`
  in `stage/lines.ts`): on screen at the frame either side of the cut and at the frame before each, in his corner at
  both, and moving less than 4 px of the 960x540 working screen between them (`LINE_MOVES.place.still`; a lean, a look
  or a hop is still, a slide, a rise or a drop is not; a presenter beat, a peek or a pop, and the spring back from one,
  are other modes). The solve of his places over the video (a dynamic programme over the runs) allows another place only
  at a cut he is away at, out of his corner at (a presenter beat, a peek, a pop) or on his way into or out of it at,
  where the step is not seen; the old price for a change at a cut is gone. A run with nothing scored stands as the solve
  has him wherever he is seen at a cut either side of it, and keeps the place before it otherwise. The notes and the
  narrator's progress line count the cuts he kept his place at (`lines.held`).
- **How it was measured.** No spend. Story 1 as the plan stages it (render 4's drawings), his places solved again from
  scratch and scored by the same lines score as KI-743: before, 41 places and 33 changes at cuts he is on screen in his
  corner at (23 over 1% of the height or 0.4% of the width); with the rule, he keeps his place at 45 cuts: 8 places and
  no change at such a cut. One change is left at a cut just after a pop-up starts (5% of the height), while he rises
  from below the frame into the pop-up's own place and his corner's is not drawn. First measured by mistake on render
  4's own staging of story 1, not the plan's (41 cuts kept, 6 places, the score +9.8%); restated. Variants tried on that
  staging: capping each change at 0.4% of the width and 0.5% or 1% of the height (still 3 or 4 changes over, through
  short runs); the same rule with a looser test of standing still (a lean-in's sink counted as a move and let 5%
  through).
- **Cost.** None in money or time. The lines touch him more where he keeps a place that was best for the shot before:
  the score over its limits 5,655 → 6,151 (+8.8%), frames over a limit 74.0% → 75.7% (KI-759 counts them).
- **Tests.** 6 new (`lines.test.ts`); of 10 deliberate breaks of the change, every one failed a test.
- **Left.** The lines on him that keeping his place leaves (KI-759). A place may still change at a cut where he moves or
  a pop-up starts, where the step is not seen (story 1: once, as a pop-up starts).

Alternatives not taken: a cap on each change at a cut (short runs with nothing scored still stepped through, and any
step left is a hop on a figure standing still); a larger price for a change (it trades a seen hop against the lines shot
by shot, where the hop is always the worse fault); and shifting the set's picture alone at such a cut instead (KI-759,
still open).

## SW-093: The narrator goes through a dip with the picture

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art, no
change to the approved look: his drawing, his corner and his halo as SW-013 and SW-042 set them). From story 1 in full
on the system (SYS-7): the narrator stood fully lit on the black while the picture dipped through it. Built as KI-832.

- **Why.** A dip (KI-765: a move in time within a place) fades the shot out to the style's background and the next in,
  over `transitionMs` each way, but the narrator is drawn over the scenes and faded only at his window's own ends.
  Through a dip inside a window he stood alone and fully lit on the dark, without a halo (his window's own, off there),
  and at the bottom on nothing at all. In story 1: 4 dips, 84 frames.
- **What is built.** The renderer works out how much of the frame the scenes cover at each frame (`pictureCover` in
  `compositions/timing.ts`: 1 − Π(1 − opacity) over the scenes on at the frame; 1 at a cut and through a cross-fade,
  where the scene beneath stays fully on; less through a dip, or a fade that meets no overlap; 0 at a dip's bottom).
  Where it is less than 1 he is drawn through a colour filter that takes each of his colours that share of the way to
  the background (`dipTransfer`: an SVG `feComponentTransfer` in sRGB, cover·x + (1 − cover)·background on each channel,
  his alpha kept), so his pixels are what the scenes' would be with him in them; where it is 0 he is not drawn
  (`dipStyle`). `episode.tsx` hands the overlay the scenes' timings; his corner alone and his modes take the filter
  alike. At a cut or through a cross-fade nothing is added to the page.
- **How it was measured.** No spend. Story 1 as the plan stages it (the system's own staging, rendered locally): over
  its 14,234 frames the scenes cover less than the whole frame at 120 (the opening fade, the closing fade and 4 dips),
  84 of them in his windows (3 dips inside a window, one at a window's start), 7 of those at a bottom; he was drawn at
  full light at all 84. The SH100 → SH101 dip ("Around one in the afternoon") rendered both ways: now he darkens with
  the set and is gone at the bottom. An int test renders two scenes joined by a dip against the same two joined by a
  cut, on a style whose background is not black, with him in his corner and in his modes: at the bottom the frame is the
  background, with him or without; half way up every pixel is the cut's, him included, that share of the way to the
  background, within 3 of 255.
- **Cost.** None in money; a filter on his layer for the frames of a dip. A connective segment's scenes all join by
  cuts, so each of its frames is drawn as before (frame-look: a new digest, the same version).
- **Tests.** 6 unit (`timing.test.ts`, `narrator-overlay.test.ts`), 1 int (`narrator.int.test.ts`); of 8 deliberate
  breaks of the change, every one failed a test.
- **Left.** His halo where a set is near-black (SW-013): through a dip he goes with the picture, so he no longer stands
  alone on the dark there; whether he shows his white sticker border on every set is the owner's question (KI-759).

Alternatives not taken: fading him by opacity as the scenes fade (tried first: half way down the set behind him showed
through his body, a ghost); ending his window at each dip (he would leave and come back at a move in time he talks
through, and his windows are the narration's); laying a black veil over him (right only where the background is black:
Say What?'s is #0B0B0E, and other channels' differ).

## SW-094: Anyone of the story stands in a shot with no person of its own only where it is a telling

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new art, no
change to the approved look). It narrows SW-060's exemption, which let anyone of the story stand in any shot with no
person of its own, and holds to what SW-058 (KI-728) promised: no one stands where viewers would take them for someone
the video never shows. SW-031's people in every shot stand: an absence, a legend or a record is still told through
people. From story 1 in full on the system (SYS-7). Built as KI-833.

- **Why.** SW-060 kept a character of the cast to the shots of the people it plays, but never checked a shot with no
  person of its own the video shows: an ABSENCE shot, a legend, a record, a shot about someone never shown, a shot
  naming no one. Story 1's newspaper reader, who plays the first-day reporters and a radio listener, stood at the coffee
  counter while the narration said "the pilot ordered a coffee", and alone by the abandoned getaway helicopter. Two of
  four independent reviewers, as blockers: "he reads as the pilot receiving his coffee"; "he runs across the
  helicopter's nose, which reads as the pilot fleeing". The pilot is never shown (SW-058), and the reader stood in for
  him.
- **What is decided.** A shot with no person of its own the video shows takes anyone of the story only where it is a
  telling: an absence (the people around what is missing), a legend or competing versions (a teller and listeners), a
  document (a clerk at the page), and, where the shot names no person of the story, a source it presents (a reader
  holding up what a paper reported). Any other such shot, about someone never shown or an event or a place that names no
  one, takes only people who play no one of the story: an extra, a character of the library outside the plan, or one
  generic person asked for. A character who plays someone of the story would be taken for whoever the shot is about; in
  a shot about someone never shown, so would the one who holds up its source (story 1's reader with the TT sheet at the
  counter). A shot left with no one is the narrator's to present (SW-064).
- **What is built.** `toldThroughAnyone` (`stage/plan.ts`) says whether a shot is a telling (`deviceOf` not plain, the
  document route, or, where the shot names no person of the story, `citesSource`: the storyboard's SOURCE_SHOWN, or the
  shot's own description, purpose or notes saying "according to" or "attributed"). `shotPeopleOf` gives such a shot no
  people (null: anyone may stand) and any other shot with no person of its own an empty set: the cast check drops each
  character of the plan who plays someone and sends the shot back once with the extras' keys, as SW-060's does. The
  staging code's own fallback casts the extras there, else no one (`storyPeople` with `extrasOnly`; an extra is a
  character for no subject that also plays no one). The choreographer's rule says it (`OWN_SHOTS_RULE`, staging prompt
  9).
- **How it was measured.** No spend. Render 4's staging of story 1 through the plan's rules: the reader is dropped from
  7 shots, 7 placements (SH080 to SH085, SH088), every one a shot that names no one of the story or only the pilot it
  never shows; no other shot changes. 3 of them are left with no one until they are staged again; told the rule, the
  choreographer should not stand him there at all. At the split stage of two news sources (SH121, SH122: "Narration
  attributes this version to Expressen and TT") he stays; a first cut of the rule, without the source, dropped him there
  and left both shots empty.
- **Cost.** None in money beyond one more staging call for a shot the choreographer staged against the rule, as any shot
  the cast check sends back costs (7 in render 4's staging of story 1); a few words more in the staging prompt. The
  staging prompt's version moves (staging 9), so a render's saved staging from before is not reused.
- **Tests.** 4 new and 5 changed (`own-shots.test.ts`, `unseen.test.ts`, the dancers' lone clog in `say-what-
  look.test.ts`, the prompt version in `stage-1.test.ts`); of 20 deliberate breaks of the change, every one failed a
  test.
- **Left.** A person asked for in newCast for a subject of the story is not checked against the shot's people (SW-060,
  as before). Where the storyboard itself names a person of the story with the one never shown, they stand (story 1's
  court, SH095: the radio listener, where the reader reads as the defendant). A source is read from the storyboard's
  words for the shot, not from the narration. One reader presents every news source of story 1, so viewers cannot tell
  them apart (a third reviewer, minor).

Alternatives not taken: a rule by the shot's treatment alone (a plain reconstruction of an event and a told legend share
one); dropping anyone of the story from every shot with no person of its own (it would empty SW-031's tellings: the
townsfolk at the shrine, the clerk at the ledger, the reader with the paper); asking the art director who may stand in
such shots (one more answer to check, for what code can tell from the storyboard).

## SW-095: A group a shot needs two of is shown by two people: code draws a second member

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no new service, no change to the approved
look; the pictures it adds are the render's own people, as any person of the plan is, counted in the estimate shown
before the owner starts a render and held to the render's ceiling). It completes SW-051 (never one drawing twice in a
scene) where the plan has one person for a group, and serves SW-031: a shot shows the people the narration speaks of.
From story 1 through the plan's rules. Built as KI-834.

- **Why.** The art director's plan has one person for a group the story names (story 1's masked man also plays the
  robbers; a depot worker plays the depot staff). Where the choreographer stages two of them, SW-051 never shows one
  drawing twice, and the rule told it to ask newCast for the second as one new person; with the plan, only a generic
  person for no subject may be added (PILOT-FIX-6), so the request was refused and the repeat left out. Story 1, render
  4's staging through the plan's rules: in 32 shots 44 people the choreographer staged were left out; the gang stood as
  one masked man in 15.
- **What is decided.** Where a person of the plan is staged twice in a shot of a group they play and no other member of
  the group, off stage and one of the shot's people, can play the repeat, code draws a second member of the group: one
  single person in the first's clothes in another shade, with another build, face and age (never the first's own marks,
  which would draw a twin), cast for the group it was doubled for most and also playing the others. The repeat is then
  played by it. At most 3 a render, the most doubled first, each in the 8 poses its repeats use most; the rest are left
  out as before, and a repeat in a pose not drawn keeps the one before. One an earlier render drew is reused, never
  drawn again. Never for a person the video never shows, the guide or the presenter, and only where the choreographer
  may add people. The choreographer stages the same character twice where two of a group are needed and never asks for a
  person of the story.
- **What is built.** `secondMembersOf` (`stage/plan.ts`), called after the cast is checked: it counts the people of the
  plan staged twice in shots of groups they play (`groupSubject`: a REAL_GROUP subject, or one whose name names
  several), draws or reuses a second member (`splitGroup` with `from` false, `stage/rules.ts`: the member is not said to
  be from the group's name, so no count or company goes into the picture), registers it as the pair `pair:<first>`, and
  picks its poses (`memberPoses`). `stageFromChoreography` plays a repeat by a free member who is one of the shot's
  people, asks for the first's library pose for the second member, and drops a pose not drawn for it (noted). A second
  member is carried on to the render's re-stagings and never counts against its generic people (`genericExtrasOf`). The
  staging rule says it (`ONE_DRAWING_RULE`, staging prompt 10); a re-staging's brief lists the second member. The
  estimate counts up to 3 second members with 8 poses each (`secondMemberNeeds`). The report's 'groups' check
  (information) counts the scenes played by a second member, those in a pose it is not drawn in, and those where a
  repeat was left out.
- **How it was measured.** No spend. Render 4's staging of story 1 through the plan's rules: three second members, a
  second robber (15 shots), a second depot staff member (10) and a second police officer (1); the district court's
  judges, a fourth, over the cap. Left out 44 to 18 (in 13 shots), played by another member 17 to 43, 26 of them by a
  second member. Of 44 poses the repeats are staged in, 15 are not among the 8 drawn (26 with 4). The second robber is
  "one single robber, a man, in his twenties, short and round with rosy cheeks", in the first's balaclava outfit in a
  lighter shade.
- **Cost.** At most 27 pictures more a render (3 people, 8 poses each): about 3 US cents each to draw with Seedream 5.5
  (SW-050) and 2 to 7 cents for its drawing check, as the check's model is priced, so at most about US$1.30 to 2.60 a
  render. They are counted in the estimate shown before the owner starts a render and held to its ceiling; fewer are
  drawn where a library drawing is reused or a story has fewer groups. The staging prompt's version moves (staging 10),
  so a render's saved staging from before is not reused.
- **Tests.** 18 new (`group-1.test.ts`) and 3 changed (the staging rule in `stage-1.test.ts`, the web's check names, the
  information checks pinned in `sfx.test.ts`); of 41 deliberate breaks of the change, every one failed a test.
- **Left.** A third of a group in one shot is still left out (one second member a person). A fourth group over the cap
  is left out as before. A library character outside the plan gets no second. A repeat in a shot of no group (story 1's
  newspaper reader at the split stage of two news sources) is still left out.

Alternatives not taken: letting the choreographer ask newCast for a person of the story (the art director's plan names
the cast, and a request is checked against no description of the group); asking the art director for two people for
every group (more pictures in every render, for shots that may stage one); showing the same drawing twice (SW-051); a
member drawn for every repeat (a third, a fourth: a picture each, for repeats a crowd card could show).

## SW-096: No one stands calm beside a danger: code keeps everyone not handling it back, wary and facing it

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no new service, no change to the approved
look; a wary pose is drawn only where the choreographer asked for it, as any new pose is, held to the render's ceiling).
It serves SW-031 (a shot shows the people of the story doing what the narration says) and the owner's rejection of story
1's first scene (a robber over two calm hangar workers): no one stands calm beside a danger. From story 1 in full as the
system staged it (SYS-7). Built as KI-835.

- **Why.** Story 1 in full as the system staged it stood the two helicopter crews idle, arms folded, a few steps from
  the fake bombs in the hangar, while the narration said the crews judged it too dangerous to fetch the aircraft. Three
  of four independent reviewers flagged it, two as a blocker in nine shots. Nothing in the staging knew that a thing on
  the floor was one people keep back from: people were spaced from each other, never from a bomb, and the scene builder
  stood the crews where they stood in the hangar before the boxes came (CUT-2). As built, 6 people were left calm beside
  the boxes.
- **What is decided.** A danger is a thing the people of the story fear or keep back from: a bomb, one they took for a
  bomb, an explosive, a fire, a gas leak. The choreographer marks it ("danger": true; false where the people in that
  shot do not know of it), and one its name or description calls so is one wherever it is not marked false; a mark in
  one scene makes it one in every scene of the render that does not mark it false. One pictured in a thought bubble, or
  off the frame where it rests, is not. While it is on stage, everyone not handling it stands well back from it (a third
  of the frame from its middle, more for a big thing), side by side on their side, those with no room there on the
  other, never packed past the frame's safe edge; holds a wary pose instead of a calm one; and faces it. Those handling
  it are left alone: anyone named for it (a bomb technician, a firefighter), the one who carries or moves it, the one
  who brings it on; whoever handles one handles all the scene's dangers. With no room either side and no one handling
  them, the dangers are moved aside together, the least that gives room; with someone handling them they stay, and
  whoever has no room is left and counted. The rule holds as the scene is built, at the set's own scale, as well as in
  the plan.
- **What is built.** `stage/danger.ts`: `DANGER_WORDS`, `HANDLER_WORDS`, the calm and wary poses (`calmPose`,
  `WARY_POSES`), `clearOf` (`DANGER_CLEAR`, 0.3, plus a big thing's height), `keptFromDanger` (the plan: `standClear`
  and `sideSpots` place the people, the dangers moved aside where they must be and may be, calm poses swapped for the
  person's wary ones, a wary pose asked for in newCast drawn, notes for whoever is left), `keptBackAsBuilt` (the scene
  builder, after `standWhereNeeded`: the plan's watchers on stage with a danger stood clear of where it lies as built,
  at `dangerScale`, within `dangerSafe`: the frame's safe edge, the set's floor and clear of the narrator's corner; x
  only, so the place keeps them there from their first shot of it), `facingDanger` (each watcher faces the nearest
  danger, through `faceTheAction`'s `toward`), and `dangersLeft` with `dangerCheck` (the report's 'danger' check,
  information only). `PropOutput.danger` (`stage/schemas.ts`); the plan reads the marks across the render and its own
  names (`stage/plan.ts`); the choreographer is told the rule (`DANGER_RULE`, staging prompt 11), and the cast list
  marks a prop its description calls a bomb.
- **How it was measured.** No spend. Story 1 (render 4's staging through the plan's rules with the danger marks the rule
  asks for, then the scene builder): the plan marks a danger in 8 hangar scenes, keeps 14 people back, makes 9 wary and
  moves no danger; as built, people left calm beside the boxes 6 to 0, none near. The crews stand about 0.21 of the set
  from the boxes, drawn 0.13 of it tall (clear at the set's scale), and turn to face the boxes; the two already standing
  there at the cut turn a moment in. A two-shot story through the full scene builder stands the crews clear from their
  first shot of the place, so the cut does not move them; with the narrator's corner taking the room before the box, the
  one with no room there stands beyond it.
- **Cost.** No new kind of spend. A wary pose is used only where the person has one or the choreographer asked for one
  in newCast (a checked request, drawn as any new pose is, about 3 US cents with Seedream 5.5 and 2 to 7 cents for its
  drawing check, within the render's ceiling and the caps on new poses). Story 1's crews already have wary drawings, so
  it adds no picture. The staging prompt's version moves (staging 11), so a render's saved staging from before is not
  reused.
- **Tests.** 36 new (`threat-1.test.ts`) and 3 changed (the staging prompt's version in `stage-1.test.ts`, the web's
  check names, the information checks pinned in `sfx.test.ts`); of 81 deliberate breaks of the change, every one failed
  a test. Three pieces of code the breaks showed did nothing the rest did not were taken out.
- **Left.** Someone already standing when a danger arrives mid-shot is stood back from the shot's start, not seen to
  step back. The scene builder never moves a danger. With no room either side someone is left where they stand, and
  counted.

Alternatives not taken: telling the choreographer only (a model's staging is not held to a distance or a pose; code
holds it, as it holds spacing); moving every danger to the side of the frame (it is where the story puts it, and one
being handled goes with its handler); a fixed distance in the frame (on a set its people are drawn small on, a third of
the frame is far more than a few steps, and pushes them off the set's floor); keeping people back only in the plan (the
scene builder stands people where the place had them before the danger came, which undid it in story 1).

## SW-097: A place the story changes for good is shown as the story left it, painted from its own picture

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no new service, no change to the approved
look; a place's later picture is painted only where the narration tells a lasting change to it, at most 4 a render, each
within the render's ceiling and counted in its estimate). It serves SW-031 (a shot shows what the narration says): a
place the story has changed is never shown as it was. From story 1 as the system stages it (SYS-7). Built as KI-836.

- **Why.** Story 1's robbers smash the glass of the depot roof's pyramid, blow the counting centre's steel doors and its
  bulletproof office window, then cut through the cash cage. A set is one picture of a place, so every later shot of the
  roof (the lookout by the hole, the getaway helicopter landing there) and of the counting centre (18 shots of the
  robbers at work) showed the glass whole and the doors shut: 3 changes, 27 shots that contradicted the narration.
  KI-803 already gave a place another picture where a vehicle leaves it; nothing did so for a change the narration
  tells.
- **What is decided.** A lasting change is one the narration tells as done to a part of a place its set's words name:
  broken, blown open, burnt, collapsed, forced open, torn down, flooded or in ruins. It is read strictly, for any story:
  never one negated, tried or meant, told as hearsay or a legend, asked, a thing as it already is, one done to people,
  another sense of the word, or a part the set does not name. From the change on, the place is staged in another picture
  of it, painted from its approved picture with only that change and held to be the same place (its view, its layout,
  its light); the shot of the change too where the change is heard in its first half and the place was shown before it.
  A later change makes a picture of that picture with only what is new. At most 4 a render; one that cannot be had
  leaves its shots in the place as it was, noted. The stage treats every picture of a place as that place: who stood
  where, the camera, its parked vehicles.
- **What is built.** `stage/state.ts`: `changesHeard` (the change words, gapped forms such as "set the barn on fire" and
  "forced the door open", what it was done to after the change word or what changed before it where it has none, and the
  readings it is never taken from), `alreadySo`, `placesAfter` (the plan with the after sets, `AFTER_SETS_MAX`,
  `CHANGE_SHOWN_FROM`, reuse, the plan settled again as it was), `inAfterSets` and `outOfAfterSets` (a choreography
  answer staged in the plan's picture for each shot, a re-staging included), `afterDepthOf` (an earlier picture is
  painted first), `withAfterPictures` (KI-803's parked vehicles), `afterSetsHeard` (the estimate's count) and
  `stateCheck` (the report's 'state' check, information only). `cast/prompts.ts`: `afterSetPrompt`;
  `cast/same-place.ts`: `samePlaceChecks` (grey 48x27 cells, correlation at the best shift of up to 2 cells,
  `SAME_PLACE_MIN` 0.5; never for a MOCK picture); `cast/service.ts`: an after set painted from the approved picture
  before the change, its only reference, and checked against it. `CastSetSpec.after` and `StageSet.place`
  (`packages/core`); `placeOfAfter` and the cast asked for (`stage/plan.ts`); `placeOfSet` (`stage/place.ts`);
  `afterNote` (staging prompt 12); `afterSetNeeds` (`stage/estimate.ts`); the job's wiring (`stage/job.ts`).
- **How it was measured.** No spend. Story 1 as the plan stages it (render 4's staging through the plan's rules): 3
  changes heard (the roof's glass over SH036, 38% into the shot; the steel doors and office window over SH038, 41%; the
  cage over SH039, 30%), 3 pictures, 27 shots staged in them; the legend over SH028 ("the story goes that they blew the
  skylight") not taken; the plan settled again comes back the same; its estimate counts 4. A corpus of 27 sentences of a
  change and 29 of none, of any story (temples, barns, bridges, towers), each read as meant. The likeness check, on
  story 1's sets: a place against itself with 5% to 20% of the frame painted over, regraded, moved or scaled 0.53 to
  0.95; any two of its other places at most 0.46 (median 0.15).
- **Cost.** One more set painting for each picture, with its asset check: at Seedream 5.5's price for a set with one
  reference, US$0.028, and 2 to 7 cents for the check, about US$0.05 to US$0.10 each, twice that where the likeness
  check sends it back once. At most 4 a render, counted in the estimate before a render starts. Story 1: 3 pictures,
  about US$0.15 to US$0.30. The staging prompt's version moves (staging 12), so a render's saved staging from before is
  not reused.
- **Tests.** 26 unit (`state-1.test.ts`) and 3 int (`after-set.int.test.ts`), 4 changed (the staging prompt's version in
  `stage-1.test.ts` and `threat-1.test.ts`, the information checks pinned in `sfx.test.ts`, the web's check names); of
  58 deliberate breaks of the change, every one failed a test (tests were added for the 9 the first run missed).
- **Left.** Not yet seen with real pictures: whether Seedream 5.5 keeps the place when told to change only a part is the
  next render's to show (the likeness check is its guard, and a painting that fails it twice leaves the place as it
  was). The render's wiring is covered by its unit pieces and the render's own integration tests passing as before, not
  by a render whose narration tells a change. A change is shown from the shot it is heard over: a story told out of
  order (the place before the change shown after the change is told) shows it changed there.

Alternatives not taken: telling the choreographer only (a prop over the set cannot break its glass, and a model's
staging is not held to it); drawing the change as a prop over the set (a hole or soot laid over a painted pyramid does
not read as the pyramid broken, and moves with the camera unlike the set); painting the place afresh from its words with
the change (another view and layout of the same place at a cut reads as another place: it is painted from its own
picture and held to it); asking a model whether a sentence tells a change (a paid call each render for what strict rules
read the same way every time).

## SW-098: The large thing a shot is about is held whole by the camera

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no new service, no spend, no change to
the approved look; the camera's framing only). It serves SW-031 (a shot shows what the narration says): the thing the
narration names is seen whole, not a piece of it. From story 1 as the system stages it (SYS-7). Built as KI-837.

- **Why.** Over "Around eight the helicopter turns up. Abandoned at a forest edge" (story 1's SH082) the camera pushed
  in on the two officers beside the helicopter and left 17.0% of the frame's width of it past the right edge; over
  "police even moved their helicopters to safety" (SH018), 9.0%. The camera was made to hold the people whole (KI-801,
  KI-820); a large thing on stage was framed by chance, and no check counted it cut.
- **What is decided.** A large thing standing still on stage that the words over the shot name by its kind (a
  helicopter, a car, a lorry: the kinds the scale rules know) is held whole by the camera as the people are, at its
  largest size, by its picture's shape, inside the set; nothing that changes the camera later (the joins, the steady
  camera, the edges, the presenter's rooms, the narrator corner's clearing) may cut it further. One that flies, drives,
  rides on a shape or is a piece of the set keeps its own path and is not held. Where the people and the thing cannot
  both be held at a push-in, the camera goes as wide as it must, to the whole set. A thing the words do not name is
  framed as before. The check reads the words itself, apart from the fix, and counts a thing left cut.
- **What is built.** `stage/framed.ts`: `thingsAbout` (the words whose middle lies in a shot, `largeKindsMentioned`,
  every drawing of a named kind), `markHeld` (marks `held` on a prop the camera can hold, and clears a mark carried in
  from another shot) and `thingName`. `stage/motion.ts`: `heldBox`, `heldThings`, `thingCutAt` (one measure with
  `cutOffAt` of how far past the frame's edge, `pastFrameEdge`), `keepActorsInFrame` holding the held things,
  `heldWorseAt` refusing a change that cuts one further. `stage/narrator.ts`: the corner's clearing reaches the held
  things' right edge. `stage/build.ts`: the scene builder marks a shot's things before framing it, and its row says so.
  `stage/continuity.ts`: CROP by the thing's name (`about`). `stage/job.ts`: the kinds of the cast's large props and the
  words, to the builder and the check. `StageProp.held` (`packages/core`).
- **How it was measured.** No spend. Story 1 as the plan stages it (render 4's staging through the plan's rules), the
  check reading the words: SH082 17.0% and SH018 9.0% cut before, both 0 after. Held by the builder alone, the narrator
  corner's clearing eased both cameras back onto the people and cut the helicopter again (14.5% and 6.4%), so the
  clearing holds it too. 3 cameras changed (SH018 now still at the whole set where it had pushed in to 1.12, the
  helicopter filling the frame; SH019 1.667 to 1.6; SH082 1.733 to 1.34), no person or prop moved, every other flag as
  before (5 GONE, 9 POP, 11 slivers).
- **Cost.** None: framing only, no paid call. The staging prompt is unchanged, so a render's saved staging is reused.
- **Tests.** 16 unit (`frame-1.test.ts`); of 25 deliberate breaks, every one failed a test (tests were added for the 4
  the first run missed).
- **Left.** A thing that moves keeps its own path and is not held (a flight is framed by KI-802's rules). A vehicle
  painted into a set's picture is not held: where it stands in the picture is not known (KI-803 paints the place without
  it and stages it as a prop where the story moves it; where that picture cannot be had, as in the sim of story 1's
  roof, the push-ins of SH040, SH104 and SH109 cut the painted helicopter). Where the people and the thing cannot both
  be held at a push-in, the shot loses its push-in (SH018, 3.8 s, now still; its people still move). The wrong drawing
  for a thing the words name (SH018's police helicopters drawn as the abandoned Bell 206) is its own fault (KI-838).

Alternatives not taken: telling the choreographer to frame the thing (a model's camera is not held to it, and the
build's own passes move the camera after); holding every large prop in a shot (one in the background the words do not
name would widen every push-in for nothing); counting it at the check only (the check counts, the build fixes).

## SW-099: One particular thing's drawing is never another thing of its kind

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no new service, no change to the approved
look; one more picture where a story needs it, a few US cents, counted in the estimate). It serves SW-031 (a shot shows
what the narration says): the thing the narration names is that thing, not another of its kind. From story 1 as the
system stages it (SYS-7). Built as KI-838.

- **Why.** Story 1 has two helicopters of its own: the police's two EC135s and the robbers' stolen Bell 206. The plan
  drew neither; the library had "The abandoned Bell 206 JetRanger" from an earlier render, and the choreographer staged
  it, brick red, as the police's helicopters at Sörentorp and Panaxia (SH018, SH019, SH020, SH024). The viewer saw the
  robbers' helicopter at the police's base a month before the robbery. Nothing knew which particular thing a drawing is.
- **What is decided.** The storyboard's own things of a large kind (a vehicle or a large object) are each picked out
  among their kind by the words of their name and their description's first words ("police", "EC135"; "stolen", "Bell",
  "206", "robbers'"), and a drawing is the one its words pick out, else itself where its name is a particular one, else
  no particular thing (it may stand for any of its kind). Where a shot names the kind (by the words heard over it; where
  those do not tell, by what the storyboard says is seen and why), a particular thing's drawing stands in it only where
  a naming may be that thing: never where every one names several and it is one, nor where every one picks out another
  and not it. A part of one, its people, a happening, a picture or a place named after it is no naming. Elsewhere the
  drawing of the thing meant stands in, else one of the kind that is no particular thing, else the prop is left out: a
  shot without the helicopters, never with the wrong one. Before staging, the plan draws a story thing it has no drawing
  of where it draws another of its kind and a staged shot's storyboard names it, at most 2 a render, reusing the
  library's drawing of it where there is one.
- **What is built.** `stage/kinds.ts`: `storyThings`, `drawingThing`, `wrongThing`, `standInFor`, `kindDrawingsFor`,
  `kindDrawingsAtMost`, `kindsCheck`. `stage/place-words.ts`: `kindMentions` (each naming of a large kind, whether it
  names several, the words after the last that only points at it, and whether it is the thing itself). `stage/plan.ts`:
  the swap or the leaving out, in `stageFromChoreography`, noted on the scene's row. `stage/direction.ts`: the plan's
  added drawings, in `checkCastPlan`. `stage/estimate.ts`: `kindDrawingNeeds`. `stage/job.ts` and `sfx/checks.ts`: the
  'kinds' check (information).
- **How it was measured.** No spend. Story 1's plan (render 4's) with its storyboard and library: the plan adds "police
  EC135 helicopter" (white and sky blue, 1.5 people high); the staged Bell 206 is read as the wrong thing in SH018,
  SH019, SH020 and SH024, the police's one standing in, and as the right thing in SH082, SH084, SH085 and SH088 (the
  abandoned helicopter).
- **Cost.** One more picture in story 1's next render (a few US cents with its check), counted in the estimate; at most
  2 in any render. The staging prompt is unchanged, so a render's saved staging is reused.
- **Tests.** 25 unit (`kind-1.test.ts`); of 36 deliberate breaks, every one failed a test (tests were added for the 10
  the first run missed).
- **Left.** A drawing named by a make or model alone, with no word of its kind in its name or its description's first
  words, is not known as a large thing. Small things (a cup, a box, a ring) are not read. A shot whose words and
  storyboard name the kind in no way keeps what was staged. Past the first 2 undrawn things of a story, a drawing of the
  kind that is no particular one stands in, else the prop is left out.

Alternatives not taken: telling the choreographer only (a model's staging is not held to it, and it had only the one
drawing to stage); a paid call to ask which thing each drawing is (strict rules read the storyboard's own words the same
way every time, for nothing); drawing every one of the story's own things whatever is staged (a picture for each, where
most stories show one of a kind); swapping by the drawing's name alone ("the abandoned …" is the robbers' helicopter
only by the storyboard's words for it).

## SW-100: One drawing never plays two parties the story tells apart

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no new service, no change to the approved
look, no new drawing for story 1). It serves SW-031 (a shot shows what the narration says): the court the narration
names is that court, not another one's judge. From story 1 as the system stages it (SYS-7). Built as KI-839. It narrows
KI-793's rule (one drawing may play several people of the story), whose example of a judge as the appeal judges is
withdrawn.

- **Why.** Story 1 has three courts: the Stockholm district court, Svea hovrätt (the appeal court) and a Supreme Court
  justice. Render 4's art director had the district court's judge also play the other two, and code kept every person of
  the storyboard a character also played. The viewer saw one judge rule at the trial and again at the appeal, so the
  appeal court that added a year seemed to be the same court changing its mind.
- **What is decided.** Two people of the story the research cast as different members of its cast, both groups or both
  single people, are two parties, and one drawing never plays two parties: code drops the second from the character's
  `alsoPlays` with a note, and that subject is given drawings of its own. One person and a group may still be one
  drawing (the masked man as the robbers). A stand-in the research never cast is the art director's call, and its rule
  now says it: never two parties the story tells apart, even of one kind (the judges of a court and of the court above
  it, two papers' reporters, two cities' police).
- **What is built.** `stage/direction.ts`: `twoParties`; `checkCastPlan`'s `playedToo` keeps what a character plays and
  drops another party, with a note; `ALSO_PLAYS_RULE` reworded; `ART_DIRECTION_PROMPT_VERSION` 1.8. `stage/types.ts`:
  the note on `alsoPlays`.
- **How it was measured.** No spend. Story 1's plan (render 4's, with its notes of who also plays whom): Svea hovrätt is
  dropped from the district judge; the Supreme Court justice (no cast member) is kept with that judge; no other pair is
  two parties. The cast was already at its 12, so Svea hovrätt is left to staging, where SH096 is played by the
  library's three appeal-court drawings from render 4, never the district judge.
- **Cost.** No new drawing for story 1. A pose the staging asks of the appeal judges is drawn as any person's is (a few
  US cents each). The art direction runs once a render whatever its version.
- **Tests.** 10 unit (`party-1.test.ts`); of 7 deliberate breaks, every one failed a test (tests were added for the 2
  the first run missed).
- **Left.** A stand-in the research never cast is held only by the art director's rule. Two sides the research cast as
  one member are not told apart. A single person and a group of another side (a robber and the police) are not two
  parties by this rule; the art director's rule of kind, place and station holds them (KI-793). The cast's 12 may leave
  a subject to staging's own drawings, as before.

Alternatives not taken: any two people in one place are two parties (story 1's masked man and robbers, the depot staff
and the couriers, and its courts each share a set, so it would split one person from a group they belong to); a paid
call to ask who is whom (the research's own cast already says who is a member of what, the same way every time, for
nothing); telling the art director only (a model's plan is not held to it, and it was told the opposite).

## SW-101: People on a map are small figures on it

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new drawing,
no change to the approved look). It keeps SW-048 (a map shot is a scene, its people pointing out the places the
narration names) and SW-031 (every story shot shows a person of the story), on the fourth reviewer's note on story 1 as
the system stages it (SYS-7): "The green-cardigan man and the woman in yellow stand on the aerial map like giants over
the houses." Built as KI-840.

- **Why.** A map set is the land seen from high above, so it has no floor: its reading says nobody could stand in it,
  and the scale step (KI-694) left its people at the staging's size. SH083 drew a man 0.55 of the frame tall and a woman
  0.45 over houses about 0.05 tall: a landscape with giants in it, not a map.
- **What is decided.** On a map picture (a set painted from the map's words, or named a map) the people are drawn as an
  illustrated map draws its people: small figures standing on it, the staging's adult 0.18 of the frame tall, their feet
  on one line at 0.66 above the captions, the things with them their size against them, and the camera at the staging's
  own zooms, never taken in to them. A map with nobody on it is as staged. A map whose picture was read with people in
  it at a person's size keeps its reading, and a room with a map on its wall is not a map picture.
- **What is built.** `stage/set-scale.ts`: `MAP_STAND`, `withMaps` (a map's reading), `setScaleOf` and `toSetScale` (no
  zoom in on a map; a map with nobody on it as staged; the note). `stage/plan.ts`: `isMapPicture`.
  `stage/set-vehicles.ts`: `placesWith` gives the builder the plan's maps (`PlacesOf.maps`, `stage/places.ts`).
  `stage/build.ts`: every step reads a map set as a map. `stage/surfaces.ts`: `Stand.map`.
- **How it was measured.** No spend. Story 1 through the system with and without it: only SH083 changes. Its reader is
  drawn 0.198 and their colleague 0.162 of the frame tall, feet at 0.66, the pin by them 0.036, the camera at 1.2 to
  1.3. SH087 (the same map, nobody on it) is as before.
- **Cost.** None: no new drawing and no new call. The choreographer's words are unchanged, so no saved answer is staged
  again.
- **Tests.** 12 unit (`map-1.test.ts`); of 10 deliberate breaks, every one failed a test.
- **Left.** Where the places are on the map is not known (it is painted without names), so the figures stand where the
  staging put them, not by the place the narration names. The choreographer is still told to stage the people in front
  of the map.

Alternatives not taken: the map alone, its people left out (the hand-made cut showed SH083 that way, but SW-031 has
every story shot show a person of the story); the people at the staging's size beside the map drawn as a board (the
renderer would have to draw a set inset, and the look changes); telling the choreographer to draw them small (a change
of its words stages every saved answer again, and a model's staging is not held to it).

## SW-102: A judge stands behind their own bench

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no spend, no new service, no new drawing,
no change to the approved look). It keeps KI-781 (a set's raised floors are read and their people stand at their scale)
and the hand-made cut's court (CUT-4: the judge behind the bench, its front drawn over them), on the fourth reviewer's
note on story 1 as the system stages it (SYS-7): "judge stands on floor in front of his own bench shoulder to shoulder
with defendant; bench empty behind". Built as KI-841.

- **Why.** The staging stands a scene's people on the scene's floor. A court's bench is a raised floor of the set, read
  as "the judge's raised bench", but a court scene is staged on the courtroom floor, and the judge with it: story 1's
  judge stood in the well, 0.4 of the frame tall, by the dock, the bench empty behind them in all eight court shots.
- **What is decided.** A raised floor named as someone's is theirs, and a person whose character's name has that word
  stands on it, behind its front, at its scale, in every scene on the set's main floor. The front is cut from the set's
  picture and drawn over them, as other furniture at people's feet is (KI-787). At least half of them shows over it, and
  their whole head with the top of the shoulders in every drawing they are in at that place; one height for the whole
  set, so they do not bob at a cut. Across, the staging's spacing is kept, drawn smaller about the floor's middle. The
  camera eases in or out where someone would now be cut off, and alike on both sides of a cut whose cameras met. Someone
  walking on or off, owners with no room, and a set whose front cannot be cut are left as staged, each with a note.
- **What is built.** `stage/owners.ts` (new): `ownersAtTheirFloors` (run on the finished scenes before the pieces are
  drawn, `stage/job.ts`), `ownersAt`, `feetBehind`. `stage/floors.ts`: `ownedFloors`, `namedAs`, and "the judges'" read
  as an owner too. `stage/pieces.ts`: `cutFront` (the floor's band along its stretch, the chair behind it left out by
  depth; a band with nothing along its edge, or taller than 0.65 or lower than 0.2 of a person on it, is not cut),
  `isFront`, and the fronts drawn on the main floor.
- **How it was measured.** No spend. Story 1 through the system with and without it: only SH090 to SH097 change. The
  judge stands behind the bench at 0.49 to 0.51 across, 0.285 of the frame tall, head and shoulders over it in every
  drawing, the gavel and the stamp included, close to the hand-made cut's 0.5 across and 0.3 tall. The continuity checks
  count 16 flags as before, and the edge check one fewer.
- **Cost.** None: no new drawing and no new call; the fronts are cut from the set's picture by the local models already
  in the image.
- **Tests.** 17 unit (`owners.test.ts`) and `pieces.test.ts` updated; of 19 deliberate breaks, every one failed a test.
- **Left.** Someone who walks on or off stays on the main floor; a scene staged on the owned floor itself only lifts its
  owners.

Alternatives not taken: telling the choreographer to stage the judge on the bench (a change of its words stages every
saved answer again, and a model's staging is not held to it); standing the judge on the bench at the bench's feet line
(a cartoon's bench is drawn taller than a person's waist, and it hid all but the head); a fixed height above the bench
(a judge raising a gavel or a stamp is drawn with the head lower, and the bench hid their face).

## SW-103: A reused drawing shows the man or the woman the story's person is

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no new service, no new kind of paid call,
no change to the approved look or to any prompt). It keeps SW-031 (every story shot shows a person of the story doing
what the narration says) and SW-049 (approved drawings are checked again before a render shows them), on the third
reviewer's note on story 1 as the system stages it (SYS-7): SH068's "pregnant employee" is "a young male staff member".
Built as KI-842.

- **Why.** The art director reuses approved drawings and says in its own words who the person is ("A woman, …", "Woman
  in her forties"). The drawing was made for an earlier use from the library's words, which may not have said, and
  nothing looked at it again for that: story 1's pregnant employee was played by a drawing of a young man.
- **What is decided.** When the plan's words make a reused person a man or a woman, the drawing is asked once, in the
  re-check every render already makes of approved people, whether it shows one: for a woman, whether it does not plainly
  show a woman (a plain figure reads as a man); for a man, whether it plainly shows a woman. Where it does not, it is
  drawn again from the plan's words in the same render, its poses with it; where no redraw passes its QA, the drawing it
  had is kept, as a drawing marked only for what it holds is (KI-701): the person as they were is better than an empty
  shot (SW-031). The answer is kept on the drawing, so it is asked once and drawn again at most once. A woman whose face
  the words hide is not asked. A person drawn new is drawn from the story's own words and not asked.
- **What is built.** `stage/sex.ts` (new): `personSexOf` (the words of one person: "man", "woman", "lady", an age "in
  her forties", facial hair not denied, "pregnant"; never a pronoun, a relation or a plural), `faceHidden`, `sexClaims`
  (the reused people to ask, skipping those already checked for that sex), `SEX_CLAIMS`, `planSpec` (the redraw's words:
  the plan's where it gives them, else the library's, with no words for text on things). `stage/job.ts`: `recheckPeople`
  passes the claims to `CastLibrary.recheck` and stamps a drawing that passed (`sexChecked`, seen); `ensureCast` draws a
  marked one again from `planSpec`, the claim kept (`keeps`), and stamps it (redrawn, or kept); `tallyRecheck` counts
  the report's `castRecheck.sex`. `cast/service.ts`: `EnsureOptions.keeps`, the marks for which a failed redraw keeps
  the approved picture.
- **Cost.** One more drawing on a re-check call (four drawings a call), once per reused drawing; a painting and its
  checks only where the drawing is wrong.
- **Tests.** 16 unit (`sex.test.ts`), one in `recheck.test.ts`, and an end-to-end render test (a wrong drawing drawn
  again once from the plan's words; a second render asks nothing; a right one kept; one whose redraw never passes kept,
  in every shot); of 21 deliberate breaks, every one failed a test.
- **Left.** A person painted new is checked on their first reuse, not in the render that paints them; a masked woman is
  never asked.

Alternatives not taken: reading each shot's narration for "she" or "woman" and matching the person on screen (in story 1
it raised four false alarms: a word in the narration often means someone not on screen); asking the painting QA whether
a new drawing shows the person's sex (a change of its prompt checks and paints approved drawings again, and it is
golden-tested); always drawing a reused person again from the plan's words (a painting every render, and a different
face each time).

## SW-104: A tall thing that stands on the ground is drawn its height, and once

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no new service, no new kind of paid call,
no change to the approved look or to any prompt). It keeps SW-031 (every story shot shows a person of the story doing
what the narration says), on reviewer B's blocker on story 1 as the system stages it (SYS-7): the robbers' long ladder
at half the robber's height. Built as KI-843; KI-844 recorded.

- **Why.** A ladder, a lamp post or a flagpole is taller than a person and stands on the ground; to the art director it
  may be a hand-held thing with no size, and code then cut it to the hand-held cap, half a person. Story 1's ladder,
  which the robbers climb down into the depot, read as a toy. Drawn at its height, it showed a second fault: a drawing
  made with the ladder in the robber's hands, at a hand's size, beside it.
- **What is decided.** Tall things that stand on the ground are large kinds, sized by their kind whatever the art
  director gave: a ladder 1.5 times a person (not a rope ladder, which hangs), a stepladder 0.9, a lamp post or a
  flagpole 1.6, an easel, a coat stand or a hat stand 1. Like a vehicle or a wardrobe, a large thing stands on the floor
  behind people, in no one's hands. A drawing of someone with a large thing in their hands is not shown while the shot
  shows that thing standing: the person holds another drawing of theirs in the shot instead, as for one off its person's
  model (KI-796); with none, it is shown and the scene's notes say so.
- **What is built.** `stage/scale.ts`: five kinds in `KINDS` (`stepladder` before `ladder`; a ladder after "rope" is not
  one). `stage/prop-cuts.ts`: `holdsStanding` (a pose's name has in hand, by `heldWords`, a large thing resting in the
  shot: not one riding a shape, a piece of the set or one flying). `stage/build.ts`: once large things stand where a
  later shot of the visit opens on them (KI-803), each shot's drawings holding one give way to another of the person's
  (`withoutOffModel`), the shot kept as staged where that would make it invalid; `heldTwiceNotes`.
- **Cost.** None: the art director's answer is checked again on each load, so story 1's next render gets it with no paid
  call.
- **Tests.** 7 unit (`tall.test.ts`); of 18 deliberate breaks, every one failed a test. Story 1 (no spend): the ladder
  0.285 of the frame tall beside the robber's 0.19, one ladder on screen; continuity flags and empty shots unchanged.
- **Left.** Someone already in a place cannot walk across it within a shot to the thing they act on (KI-844): the robber
  breaks the pyramid's glass from a step away, and the ladder stands free on the roof rather than down the hole. A walk
  within a shot is a larger piece of the stage, planned after the next render.

Alternatives not taken: changing the art director's rule so it sizes a ladder itself (a change of its prompt plans story
1 again, a paid call, and an answer that leaves the size out still falls to the hand-held cap); hiding the standing
ladder while the robber's drawing holds one (it would blink on and off: a large thing does not come or go from one frame
to the next, KI-810); drawing the robber's pose again without the ladder (a painting, the owner's to start).

## SW-105: "Early morning" under a dark blue wash is the dark before sunrise

Date: 2026-12-17. Status: decided by the technical lead (engineering autonomy: no new service, no new kind of paid call,
no change to the approved look or to any prompt the owner approved). KI-845.

- **Why.** A shot's light is read from its words (KI-765), and "early morning" was read as dawn, the warm grade,
  whatever colour the same words gave it. Story 1's roof at five twenty-one asked for "a dark blue early-morning wash"
  and was graded a warm dawn for nine shots, while the hangar half an hour later was pre-dawn blue: a reviewer saw the
  morning brighten and darken again.
- **What is decided.** "Early morning" the same words call dark blue (dark, deep, night, navy, midnight, inky or steel
  blue, or blue-black) is pre-dawn. "Dawn" and "sunrise" named outright keep their light, as does a dark blue the light
  changes from ("from night blue to warm cream"); a pale blue, or "dark" alone ("a dark comedy"), does not count.
- **What is built.** `cast/prompts.ts`: `DARK_BLUE` and the check in `namedLight`; the visit's light (KI-765) carries it
  through the place's later shots as before.
- **Cost.** None for Say What?: its grade is drawn at render time. A channel with dramatic light paints its sets by the
  light named, so a shot under such words gets a pre-dawn set (none is in use).
- **Tests.** 2 unit (`light.test.ts`); of 5 deliberate breaks, every one failed a test. Story 1 (no spend): one of 107
  shots names another light; the roof's first visit, nine shots, graded pre-dawn; continuity flags, empty shots and
  heads on set lines unchanged.
- **Left.** Story 1's roof at 5:50 (SH109, SH110), named "dawn colour wash" by the storyboard, stays warm beside the
  hangar's pre-dawn at the same minute.

Alternatives not taken: lighting a short cutaway as the place it cuts away from and back to (tried: it lit story 1's
one-shot flashback to the roof at dawn, amid the hangar at midday, as daylight, since dawn and daylight count as one
time, and it did not reach SH109 and SH110, five shots from the hangar); reading the time from the narration's clock
("five twenty-one in the morning"), which needs the place's sunrise for the date; reading "early morning" as pre-dawn
always, which darkens every sunny early-morning shot.

## SW-106: Someone already in a place walks across it to where the shot has them

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: no new service, no paid call, no change
to the approved look or to any prompt the owner approved). KI-844.

- **Why.** A place keeps everyone where they stood when the story was last in it (`keepBlocking`: no one jumps at a
  cut), and a person stood at one spot through a shot, coming on or going off only at a side. So someone already in a
  place could not cross it to the thing they act on: story 1's robber swung his sledgehammer at the glass pyramid from a
  third of the frame away, where he had stood by the helicopter.
- **What is decided.** Someone standing here at the cut whom the shot draws walking (a run of walking poses, then a
  standing one; from the first frame, the walk starts at the cut) walks across the floor from where they stood to where
  the staging would stand them, over that run: at least 10% of the frame and 0.6 s, no faster than three of their
  heights a second, speeding up from a stand and slowing to one over 0.3 s. A run of walking poses on to their walk off
  stays that walk off. The walk is kept only where it passes no one at their height, keeps their feet on the floor, adds
  no overlap and no one in front of the action, in the narrator's corner or in a solid thing, and puts no head where
  they end on the set's painted lines (over 12%) that was not there where they set off; else the nearest spot within 6%
  of the frame that is; else they stand where they stood. They face the way they walk and turn to the group as they
  stop; the place keeps them where they ended.
- **What is built.** `StageActor.walk` (`atMs`, `ms`, `from`) in the render contract, checked not to start before they
  enter nor end after they exit; `walkDoneAt` and `actorXAt` in `stage-motion.ts`, which the renderer slides the drawing
  by and the camera, captions and continuity checks read; `walksAcross` (`stage/walking.ts`), run in `build.ts` after
  `waysClear` and before `stillWhenStanding`, which shows the walking poses only while they walk; `passedAcross` and the
  facing in `facedBy` (`stage/places.ts`).
- **Cost.** None: staging is code, and no drawing or paid call is added.
- **Tests.** 14 unit (`walk-across.test.ts`, `stage-motion.test.ts`, `render-spec.test.ts`, `heads.test.ts`); of 20
  deliberate breaks, every one failed a test (one, a walk at an even pace with no ramps, after a check was tightened).
  Story 1 (no spend): the robber walks from 0.64 to 0.39 of the frame in SH124 and stands at the pyramid through SH034
  to SH040 and in SH109; empty shots and continuity flags unchanged; heads on set lines 28 to 30.
- **Left.** Where the robber sets off in SH123 and SH124 (0.64, where the place's spots now stand him ahead of the walk)
  his head is 13 to 14% on the roof's lines. A walk is checked against the people it passes, not the set's things (the
  ladder's rails drawn over him as he passes). Only someone standing here at the cut whom the shot draws walking walks
  across. Where a thing is in the painted set (the cash cage's lock, SH039) is still not known without a paid reading of
  the set.

Alternatives not taken: standing them at the thing from the cut (a jump, what `keepBlocking` stops); a pop out and back
in where they are needed (seen as a vanish); walking off and back on (an out and back, KI-795); a path round whoever
stands on the way (one floor line: a walk that would pass someone is refused, and the nearest spot or where they stood
is kept instead).

## SW-107: A small thing the words name is shown in a close-up

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: no new service, no paid call, no new art,
no change to any prompt the owner approved; the ring and circle are drawn in the channel's own accent and paper colours,
as the hand-made cut the owner called the perfect video drew its GPS close-up). KI-846.

- **Why.** A place draws a thing one size against its grown-up (KI-804), so on a wide set a small thing is a speck:
  story 1's decoy boxes were 2.6% to 4.0% of the frame tall while the narration named them, the GPS unit 2.1%. The
  camera may push in no further than twice, which does not make them read, and drawing them larger than true would break
  one size per place.
- **What is decided.** The first thing a shot's words name that is seen in the picture but never as tall as `CLOSE_READ`
  (6%) of the frame from when it is named gets a close-up: a ring round it in the accent colour from when it is named
  (no sooner than `RING_FROM_MS`, 0.3 s, and soon enough to be seen `CLOSE_SEEN_MS`, 1 s), then a line and a circle
  filled with the paper colour, `CLOSE_SIZE` (30%) of the frame's height across, or `CLOSE_SMALLER` (24%) where that has
  no room, with the thing's own drawing growing in inside it, as large as fits. Only where the thing stands still from
  the ring to the shot's end; the ring in the picture and clear of the narrator's corner and the captions (tighter, down
  to an oval round the thing, where a round one is not); the circle and its whole line in the picture and clear of his
  corner, the captions, the people where the stage draws them, the pops, the other things and the shapes, to the shot's
  end, or, where the camera's move leaves no room before then, closing (its drawing shrinking away first) at the last
  moment there is, so long as it was seen 1 s; and the shot as good as before in all else the builder keeps. One a shot;
  where a drawing has copies, the one seen largest.
- **What is built.** `stage/closeups.ts`: `heardOver` (the words heard over each scene, by the middle of each word, as
  said and in the singular), `thingWords` (a name's words that say what it is), `smallNamed`, `closeUpOf` (the ring's
  size, the circle's place and size, and until when), `closeUps` (one a shot, with its notes) and `hasCloseUp`; a pass
  in `build.ts` after the arrivals, before his steps aside, checked by `asGood`; `job.ts` passes the words heard and the
  channel's colours; SMALL in `stage/continuity.ts`; `stageMeets` in `stage/narrator.ts` (who and what the stage draws,
  as his corner's check reads them). The circle is a shape, the drawing inside a prop riding it (`attachTo`), so the
  renderer is unchanged.
- **Cost.** None: staging is code, and no drawing or paid call is added.
- **Tests.** 26 unit (`closeups.test.ts`); of 39 deliberate breaks, 38 failed a test (the one that did not checks the
  line as one box, which only refuses more places). Story 1 (no spend, the plan's staging): 7 of the 8 named things too
  small to read get a close-up; other continuity flags (16) and empty shots (8 of 107) unchanged.
- **Left.** SH084's GPS unit has no room beside it clear of the helicopter and the captions (counted SMALL). The circle
  is kept off things by their boxes, not their outlines, and may cover what is painted in the set. One close-up a shot;
  a thing still moving 1.3 s before the shot ends gets none; any word of a name names the thing.

Alternatives not taken: pushing the camera in (at most twice, the boxes still under 8%); drawing small things larger
than true (one size per place, KI-804, and a thing's size against the people); a cut to a card of the thing (a new shot
in the middle of a line, out of the place); a paid close-up drawing (spend, and a drawing the story does not need: the
thing's own drawing is shown larger).

## SW-108: A thing is in a close-up's way by what it draws, where no place is clear of every box

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: no new service, no paid call, no new art,
no change to any prompt the owner approved; the hand-made cut the owner called the perfect video put the GPS's circle
over the empty part of the helicopter's box). KI-847.

- **Why.** SW-107 kept the circle and its line off every other thing's whole box. A large thing's box is mostly empty
  round its drawing: in story 1's SH084 the abandoned helicopter's box took all the room above the GPS unit, where its
  drawing reaches only with its rotor's tip and its tail fin, so the GPS had no close-up.
- **What is decided.** Each prop's picture is read once for what it draws: its opacity averaged over a grid of
  `FILL_CELLS` (32) by 32 cells (`drawnFill`; read again when its stored file changes). The circle is still sought
  first where it is clear of every box, as before; only where no place is, it is sought again, each other prop whose
  picture was read in the way by what it draws: the circle and every piece of its line may cover at most `COVER_MOST`
  (8%) of that prop's drawing at any moment to the shot's end, the drawing placed, sized and mirrored as the stage draws
  it (`coveredShare`). A turned prop (the grid is not turned with it), one riding a shape and one whose picture could
  not be read stay in the way by their whole box; a prop on its way across passes, as before. The thing itself, the
  people, the pops, the shapes, the narrator's corner, the captions and the frame are judged as before.
- **What is built.** `stage/drawn-fill.ts` (`drawnFill`, `FILL_CELLS`); in `stage/closeups.ts`, `DrawnFill`, `FillOf`,
  `coveredShare`, `COVER_MOST` and the second pass in `closeUpOf`; `fill` in `build.ts`'s close-ups; `job.ts` reads
  each prop's picture after its paper gaps are cleared (`readFills`, only for the look that stages close-ups; a picture
  that cannot be read is logged and judged by its box); `propMoving` exported from `stage/narrator.ts`.
- **Cost.** None: each picture the render already has is read once, locally.
- **Tests.** 32 unit (`closeups.test.ts`, 6 new) and 3 (`drawn-fill.test.ts`); of 19 deliberate breaks, 18 failed a
  test (the one that did not judges the thing itself by its drawing, which cannot change a place: it stands still from
  the ring on, and the circle and line start outside the ring). Story 1 (no spend, the plan's staging, its own
  pictures): 8 of the 8 named things too small to read get a close-up; SH084's circle covers the helicopter's rotor tip
  and the top of its tail fin (checked on stills); the other 106 shots are built exactly as before; continuity flags 17
  to 16; empty shots unchanged (8 of 107).
- **Left.** The circle may still cover what is painted in the set. A turned thing is judged by its whole box. SH084's
  words put the GPS inside the helicopter, and it is staged on the ground beside it (KI-848).

Alternatives not taken: judging every thing by its drawing from the first (it would move close-ups that have a place
clear of every box onto things' empty corners); a finer grid (a cell is already about 3% of a thing's width and height,
finer than the 8% it may cover); outlines traced from the picture (slower, and no truer against a box this coarse);
shrinking the circle below 24% (the drawing inside would hardly be larger than it is seen).


## SW-109: A thing the words put inside a vehicle is ringed on it, and a prop is drawn as the object alone

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: no new service, no change to any prompt
the owner approved; the hand-made cut the owner called the perfect video ringed the helicopter's cabin for the GPS and
never showed the GPS on the ground; a redraw of a defective approved drawing inside a render the owner starts is how
the library already mends drawings, CUT-4 and SW-050). KI-848.

- **Why.** Story 1's SH084 says a GPS and zip ties were left inside the abandoned helicopter; the system stood them on
  the grass beside it, in SH084, SH085 and SH088. Its close-up circle then showed the GPS sitting on a park bench: the
  plan asked for "a single GPS unit on the seat", and the image model drew the seat. The calendar sheet "on the table"
  was drawn on a table the same way. And on a set whose cast is graded (night, dusk, the forest's light), the cast is
  drawn in one layer over every shape, so a ring on a vehicle was hidden behind it.
- **What is decided.** A thing at rest is inside a vehicle the shot stages when its own name says so, when a sentence
  heard over the shot names it and says so ("on the seat", "aboard", "in the van", a bare "inside") in the clause that
  names it, unless the sentence names the vehicle ("Left inside were a GPS and zip ties"; not "The guards went inside,
  leaving the GPS by the door"), or when it was inside in an earlier shot of the place. Such a thing is not drawn
  beside the vehicle. The first one the shot names is ringed where it is, on the vehicle's densest part (its cabin:
  the densest 7 by 7 window of the vehicle's drawing grid), and shown large in a close-up circle, its line free to
  cross the vehicle; where the vehicle flies, turns or is tilted it has no close-up. Where the shot would be worse
  without the thing, it is left where it was staged and counted (ABOARD). On a graded set, a close-up's ring and line
  are drawn over the cast's layer (its circle stays under it, the drawing inside over the whole cast), as they are on
  every other set. A prop is asked for, and checked, as the object alone: its description without the places it puts
  it in (a seat, a cabin or a vehicle, a table, a bench, a shelf, a floor, the ground, a road, the water or the sky);
  what holds it as part of it stays ("a cake on a plate", "a ship in a bottle"). An approved prop drawn from a
  description that put it somewhere is drawn again once as the object alone, told so, and counted in the render's
  estimate; one whose redraw fails its QA keeps its drawing, marked so, and is not tried again.
- **What is built.** `stage/aboard.ts` (`saysAboard`, `aboardIn`, `sentencesOver`, `cabinOf`, `stowedAt`); in
  `stage/closeups.ts`, the step in `closeUps` and `closeUpOf`'s `within`, the ring and line at `CAST_LAYER_Z` + 1 on a
  graded set; `ABOARD` in `stage/continuity.ts`; the sentences heard over each shot from `job.ts` through
  `build.ts`; `cast/object-only.ts` (`objectOnly`, `placesIt`); in `cast/service.ts`, `ensureProp` asks for the object
  alone and stores that description, `owesAlone` and `placeRedrawn`; `stage/owed.ts` counts the redraws.
- **Cost.** Each approved prop drawn with a place is drawn again once, in the next render that uses it: about US$0.04
  to US$0.05 each (the image and its check). Story 1: 3 of its 14 props (the GPS, the zip ties, the calendar sheet).
- **Tests.** 20 unit (`aboard.test.ts`), 27 (`object-only.test.ts`), 32 (`closeups.test.ts`, the graded-set test
  changed) and 1 integration (`alone.int.test.ts`). Of 29 deliberate breaks, 29 failed a test. Story 1 (no spend, the
  plan's staging, its own pictures): the GPS and zip ties are no longer on the grass in SH084, SH085 or SH088; SH084's
  GPS is ringed on the helicopter's cabin from 1.3 s and shown in the circle above it from 1.6 s, the ring and line seen
  over the helicopter (checked on a still); the 5 other close-ups on graded sets draw their ring and line over the cast
  (SH066's checked on a still); the other 99 shots are built exactly as before; continuity flags 16, none ABOARD; empty
  shots unchanged (8 of 107).
- **Left.** Until the next render redraws it, the circle shows the old GPS-on-a-bench drawing. A thing inside a vehicle
  that flies, turns or is tilted is hidden with no close-up. A place word the list does not name ("a GPS on the
  windowsill" is named; "on the mantelshelf" is not) is still drawn.

Alternatives not taken: drawing the thing small behind the vehicle's window (a cut-out drawing has no window to look
through, and the thing would be too small to read); keeping the thing on the stage and ringing it there (the words
and the picture disagree, the fault the owner named); a new check of every drawing for furniture under it (a paid
look at every prop, where the words that asked for the furniture are known); changing the prop prompt's own words (an
approved prompt; the description it is given is what put the place in).

## SW-110: A framing is the same at a cut only within the keys' own rounding

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: a tolerance in the scene builder, no
new service, no prompt changed, no spend; the owner asked for cuts within one place that do not jump). KI-849.

- **Why.** Story 1 as the system stages it still had four straight cuts within one place whose picture shifted by
  0.3% to 0.5% of the frame (about 4 to 10 pixels of the 1080p copy): SH009 to SH010, SH046 to SH047, SH123 to SH124
  and SH091 to SH092. The rule that carries a framing on across such a cut (KI-734), the join (KI-760, KI-800) and the
  continuity check (REFRAME) all read a shift under 1% of the frame, and a zoom under 1%, as already the same
  framing, so none of them acted on it or counted it. And the judge's-bench step (KI-841), which moves the camera
  after the cuts are matched and runs it on across a cut where it ran on before, read two keys one rounding apart
  (0.134 and 0.135) as a move: in floating point, 0.135 less 0.134 is a little more than a thousandth.
- **What is decided.** Two framings are the same at a cut only within the keys' own rounding (a thousandth of the
  set) at the closest zoom, 2: 0.2% of the frame, in zoom and in aim. Any larger shift at a straight cut within one
  place is carried on, joined and counted (REFRAME) as any other small change. The judge's-bench step compares two
  keys within that rounding with a hair to spare.
- **What is built.** `FRAMING_CUT.same` 0.002 (was 0.01) in `stage/framing.ts`, read by `continuousFraming`,
  `sameFraming` in `stage/build.ts` (the join) and REFRAME in `stage/continuity.ts`; `near` in `stage/owners.ts`.
- **Cost.** None.
- **Tests.** 1 new and 1 changed in `same-place-cuts.test.ts`, 1 new in `framing.test.ts`, 1 extended in
  `owners.test.ts`; with the old tolerance 2 tests fail, with the old comparison 1. Story 1 (no spend, the plan's
  staging, its own pictures): no straight cut within one place changes framing (4 did); the 4 cuts within one place
  that still change are time changes, which dip through black (KI-765); only the 4 shots that twitched are built
  differently; continuity flags 14 before and after, none REFRAME; empty shots unchanged (8 of 107).
- **Left.** A step added later that moves the camera after the cuts are matched could bring a twitch back; the
  continuity check now counts one from 0.2% of the frame (REFRAME).

Alternatives not taken: one more pass that matches every cut within one place again after every camera change (the
bench step already runs its camera on across a cut; it was its comparison that failed); no tolerance at all (the
keys are rounded to a thousandth of the set, so two framings meant as one could differ by a rounding and every such
cut would read as changed).

## SW-111: One moment of the story is lit alike across places by the clock times its words name

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: a rule in the scene builder, no
new service, no prompt changed, no spend; the owner asked for general rules any story keeps). KI-778 (narrowed).

- **Why.** Story 1 as the system stages it graded the depot roof at ten to six (SH109, SH110) a warm dawn, a minute
  after the hangar under its pre-dawn blue ("eleven minutes to six", SH045, and SH111 straight after): each place's
  light comes from its own shots' words (KI-765), and the roof's say "dawn colour wash" where the hangar's say
  "pre-dawn". Its hand-made cut graded both pre-dawn. A rule lighting a short cutaway as the place it cuts away from
  was tried and dropped (KI-845): it lit a one-shot flashback wrongly, and the roof is five shots from the hangar.
- **What is decided.** The narration names when things happen, and one moment is under one light wherever the story
  shows it. A visit to a place whose words name a clock time within 10 minutes of the last clock time the story named
  before it is lit as the scene that named it was, where the lights its own words name up to then are all of that
  light's time of day (night and pre-dawn, pre-dawn and dawn, dawn and daylight, night and candlelight) and of each
  other's. A shot that names another time of day keeps its own light; a place back after a short cutaway is lit as it
  was left there (KI-765, as before); a later move in time within a place still dips. Clock times are read in words
  and figures ("eleven minutes to six", "at ten to six", "five twenty-one in the morning", "at five thirty-eight",
  "half past four", "one in the afternoon", "six o'clock", "05:50", "5.50 a.m.", "at noon"); a bare hour needs a word
  that makes it a time ("at", "around") or the half of the day after it; a count, a year, a span or a thing is not
  one ("twenty-one staff", "in 2009", "around five to ten people", "ten minutes to three hours", "a quick one in the
  evening"). Two times are one moment within 10 minutes, on a twelve-hour clock unless both name the half of the day.
- **What is built.** `clocksIn`, `sameMoment`, `MOMENT_MIN` and the moment in `lightsKept` (`stage/light.ts`); the
  scene builder takes the sentences heard over each scene (`sentences`, `stage/build.ts`), which the render job
  already reads for things inside vehicles (`sentencesOver`, `stage/job.ts`). A scene lit as a moment says so in its
  notes and the build's ("SH109: lit pre-dawn as SH045, one moment of the story (5:50 and 5:49)").
- **Cost.** None.
- **Tests.** 10 new in `light.test.ts` (story 1's clock times and the shots it changes, other wordings, what is not a
  clock time, the moment's guards, the scene builder with and without the sentences). Of 14 deliberate breaks, every
  one failed a test; a first run missed 2, so a test was added for one (a visit that moves to another time of day
  before its clock time) and the other guard, which another already covered, was removed. Story 1 (no spend, the
  plan's staging): only SH109 and SH110 change (dawn to pre-dawn), as its hand-made cut graded them; continuity flags
  14 before and after; empty shots unchanged (8 of 107).
- **Left.** One moment the words do not clock ("meanwhile", "at that moment") is not known; a set is still painted
  from its own shot's words (the roof's dawn sky, under the pre-dawn grade, as in the hand-made cut); a time the words
  name for something other than the scene shown (a log entry read out) counts as the scene's.

Alternatives not taken: a short cutaway lit as the place it cuts away from (KI-845: it lit SH104, a flashback to the
roof at dawn amid the hangar at midday, as daylight); a story clock asked of the script writer for every beat (a new
field in the script and the storyboard, for a gap the narration's own words close wherever it names the time); a
window wider than 10 minutes (story 1's blast at 5:38 and lift-off at 5:50 are two moments of its action).

## SW-112: A danger is one wherever the build leaves it, and a pose is what its drawing shows

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: rules in the scene builder and the plan,
no new service, no prompt changed, no spend; the owner rejected a cut for calm people beside a robber and asked for
general rules any story keeps). KI-850.

- **Why.** Story 1 as the system stages it still stood the hangar crews calm beside the fake bombs: three of four
  independent reviewers flagged it, two as a blocker. The scene builder carries a thing set down in a place on into the
  place's next shots (KI-766, KI-797), and THREAT-1's rules (KI-835, SW-096) start from the dangers the plan staged, so
  in 7 shots where the boxes were only carried on no one was kept back or made wary and the check counted nothing. And
  the picture model drew some wary poses as the person's base drawing again (the crew "peering" and with "eyebrows up",
  arms folded, 0.006 to 0.05 from their base drawing by outline), so a pose wary by its name was calm on screen. Read
  the new way, the live staging left 25 crew calm beside the boxes in 15 shots; the report said none.
- **What is decided.** A danger is one wherever the build leaves it: a copy of one of the render's dangers carried into
  a shot is a danger there, unless the plan staged that thing in the shot itself and did not call it one (after the bomb
  squad, the cracked boxes are harmless). Who handles dangers is known by what the plan staged (on stage with one and
  not watching it), by the person's key, and by the storyboard subject they play (story 1's "the bomb technicians" were
  played by a task-force officer's drawing); a subject that only mentions them in its description does not make its
  people handlers. A pose is what its drawing shows: one drawn within 0.15 of the person's base drawing by outline reads
  calm, whatever its name. Beside a danger, each watcher's calm standing pose becomes the most telling wary drawing they
  have that does not read calm, and one that takes no more room than 1.15 times the widest drawing they show in the
  shot: a wider one moved them at the cut, and the place then stood them there from their first shot of it (story 1's
  pointing arm and arms flung out stood the crew 14% of the frame nearer the bombs in every hangar shot). Theirs in the
  shot first, then the story's, then any drawn and checked of them for the story; with none that fits, the narrowest.
  The pose is drawn afresh at its size, its head kept. The check reads the dangers as built and the poses as drawn.
- **What is built.** `dangerAsBuilt`, `handlersPlanned`, `handlerByName`, `calmAsDrawn`, `waryAsBuilt`, `LIKE_BASE` and
  `WARY_ROOM` in `stage/danger.ts`, and `dangersLeft` reading poses as drawn; `PlannedScene.handlers` (`stage/plan.ts`,
  by the subject's name); `outlinesApart` and each drawing's distance from its person's base drawing
  (`MeasuredPoses.apart`, `stage/pose-scale.ts`); `drawingsOf` (`stage/walking.ts`); in `stage/build.ts` the danger as
  built after the place's spots, then kept back, then made wary with each drawing's width at its size and the cast's
  drawings (`drawings`), the size and head applied again; `stage/job.ts` passes the measured distances and the cast's
  drawings by person.
- **Cost.** None: the outlines are measured from drawings the render already reads.
- **Tests.** 21 new in `danger-2.test.ts` (outlines and calm as drawn, the danger carried on and the handlers, the wary
  drawing by rank, width, the cast and the narrowest, the scene builder, who plays the bomb technicians). Of 8
  deliberate breaks, every one failed a test; a first run missed one (the cast's drawings), so a test was strengthened.
  Story 1 (no spend, the plan's staging): 15 shots with a danger (8 the plan's, 7 carried on); left calm beside one 25
  to 2, none near one; each crew member stands at one spot in every hangar shot; continuity flags 8 before and after;
  empty shots unchanged (8 of 107); heads under set lines unchanged (30 in 29 shots).
- **Left.** Someone who walks on beside a danger (KI-827) comes on for about half a second in the drawing they walk in,
  their base one, before the wary one (SH004, SH102), and is counted. The drawing step does not yet redraw a pose drawn
  as the base drawing again (a paid redraw at the owner's render); the builder only keeps such a drawing from beside a
  danger.

Alternatives not taken: carrying dangers in the plan (it does not know what the builder carries on); trusting a pose's
name (the picture model drew "peering" as the base drawing); the most telling wary drawing whatever its width (it moved
the crew nearer the bombs in every hangar shot); always the narrowest (often the least telling, and for one of story 1's
crew the narrowest drawing named wary is the base drawing again); a handler by any word of the subject's description (a
description may name whom its people wait for).

## SW-113: Who walks on or off beside a danger does so wary

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: a rule in the scene builder, no new
service, no prompt changed, no spend). KI-851.

-  **Why.** After SW-112, story 1's 'danger' check still left two of the hangar crew calm beside the fake bombs. Each
  crouched to peek at them or flinched from them as they came on, popped up where they stood, and so walked on (KI-827):
  one low as they come on walks on standing and takes the low pose as they arrive, and the standing drawing they walked
  in was their base drawing, arms folded. Half a second, but the shot's first sight of them.
-  **What is decided.** Beside a danger, a watcher stands in the wary drawing they hold there to walk on, or to stand up
  and walk off (KI-828): the one SW-112 would make a calm pose of theirs, picked the same way (theirs in the shot first,
  no wider than their room). Where they have none the run can draw, or it is a seat's, their base drawing, as before.
  Walking on or off anywhere else is not changed: a calm walk on is right where nothing threatens.
-  **What is built.** `waryPick` (SW-112's pick, now its own function), `WaryOpts` and `waryStandIns` in
  `stage/danger.ts`; `personOfSprite` in `stage/places.ts`; in `stage/build.ts` the wary options shared by the build and
  `standFor`, the stand-in for each shot with a danger, used by the walk on, the walk off and the shot offered with the
  narrator stepped aside.
-  **Cost.** None.
-  **Tests.** 8 new in `walk-on-wary.test.ts` (the drawing by person, a wary one shown in the shot first, none for one
  not watching, gone, or with no drawing to stand in; in the scene builder the walk on, the walk off and the walk on
  offered with the narrator stepped aside). Of 8 deliberate breaks, every one failed a test; a first run missed two (the
  walk off, and the walk on with the narrator stepped aside), so a test was added for each. Story 1 (no spend, the
  plan's staging): left calm beside a danger 2 to 0, only the two crew members changed; every other count and flag
  unchanged.
-  **Left.** A watcher who walks on before the danger is brought on in the same shot walks on wary already: the stand-in
  is the shot's, not the moment's. Story 1's two walk-ons are beside boxes there from the shot's start.

Alternatives not taken: swapping the drawing after the walk on was built (its room and the narrator's corner were
measured with the drawing it walks in, and a wider one could undo them); a wary drawing for every walk on, danger or
not; leaving it counted (it is the shot's first sight of them).

## SW-114: The narrator's moves keep clear of the picture's cuts

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: a rule in the narrator's planner, no new
service, no prompt changed, no spend). KI-852.

-  **Why.** A reviewer of story 1 saw him grow and change pose at the cut into SH019: his corner slid out of the way for
  a peek a fifth of a second into the shot, so the shot opened on him already moving. His actions in place had kept
  200 ms from a cut since R9; his moments' own moves (the way in, the way out, the corner's going and coming) had not,
  and story 1 had 6 such moves in 4 moments.
-  **What is decided.** Each move of his starts or ends on a cut, or keeps 200 ms from it. A moment whose way in meets a
  cut starts on it (his corner leaves with the shot before and he comes in with the next), ending where it did while
  its length stays within the profile's; one whose way out meets a cut ends on it; one that cannot is not made, and the
  plan says why. A slide at a window's edge that would meet a cut is left to the profile's return. An action that does
  not fit where it is due moves on in 100 ms steps, not 400 ms: a moment moved onto a cut moves the changes after it a
  little, and the coarser step lost a whole action to it. Counted on the report; the presenter check fails on any left.
-  **What is built.** `momentMoves` in the renderer's `compositions/narrator-modes.ts` (each move as `modeFrames` draws
  it, span by span); `movesAtCut`, the snap in `planModes` for presenter beats, pops and peeks, the guard on a slide at
  a window's edge and `ACTION_STEP_MS` in `stage/narrator.ts`; `atCut` on `AnimationPresenterReport.modes` and the
  presenter check's line.
-  **Cost.** None.
-  **Tests.** 14 in the renderer hold `momentMoves` to `modeFrames` (every frame he moves on lies in a span, and every
  span holds one); 5 new in the planner (the moves named, the stand-in story clear, a peek moved onto its cut, a pop
  ended on one, a pop not made) and the check's test widened; KI-800's test updated (its beat now starts on its cut). Of
  4 deliberate breaks, every one failed a test. Story 1 (no spend, the plan's staging): his moves at a cut 6 to 0; his
  moments counted as before (10 presenter beats, 4 reactions, 2 peeks, 12 actions), the staging identical.
-  **Left.** His return at a window's edge where no moment is (the profile's rise or drop) is not measured: it starts or
  ends on the window's edge, which is a cut.

Alternatives not taken: moving the whole moment with its start (a beat that reached its window's end stopped short of
it); ending a moment early enough to clear the cut (shorter moments, more of them dropped); leaving it to the renderer
(it cannot move a moment without the planner's other rules on gaps, faces and room).

## SW-115: The camera makes one move, not a move and its undoing

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: a rule in the build's camera pace, no new
service, no prompt changed, no spend). KI-853.

-  **Why.** Two of four reviewers of story 1 marked the camera breathing in 8 shots: a push in, a hold of a second or
  two, and a pull back. KI-825 asked 1 s between a move in and one back out; story 1 had 17 shots that moved in and back
  out (or out and back in), 11 of them at exactly that second, and every one was the shot's own directed camera.
-  **What is decided.** A move in and one back out (each 5% or more) are at least 3 s apart, or they are one move. A
  punch in and a punch back out, both snaps, keep 1 s: a lively cartoon's punch-ins read as two cuts, not one gesture,
  and 3 s between them left a flight's camera cutting in while it was in the air. A breath is mended in this order: one
  move to where the camera ends, where that is a move of its own; one slow move to the framing it turned at, where the
  camera only holds after it; staying on that framing; the move back held off; else the move it would undo left out.
  Where the next shot of the place runs on from where this one ends, a mend that keeps that end goes first among those
  as good, so the next shot does not move back across the cut. A presenter beat's room that the camera eases in for is
  held to the shot's end where easing straight back out would make a breath.
-  **What is built.** `CAMERA_PACE.holdMs` (3000) and `punchHoldMs` (1000), `Breath.leastMs`, the order of
  `breathFixes` and `steadyCamera`'s `keepEnd` in `stage/camera-pace.ts`; `runsOn` in `buildPass` (`stage/build.ts`);
  the tries of `presenterRoom` in `stage/narrator.ts`; BREATH's detail in `stage/continuity.ts`.
-  **Cost.** None.
-  **Tests.** 4 new in the pace tests (two snaps keep 1 s, a slow move on either side asks 3 s; one move to where it
  ends; one slow move to where it turned; a mend keeping the end where the next shot runs on) and 2 rewritten; 1 new in
  the narrator's modes (a short beat's room held to the shot's end); 2 new in the same-place cuts (the build keeping the
  end where the next shot runs on, the slow move where it does not). Of 7 deliberate breaks, every one failed a test.
  Story 1 (no spend, the plan's staging): shots moving in and back out 17 to 1; the 8 the reviewers marked each make
  one move or none; continuity flags as before; things barely in the frame 8 to 5; the narrator's moments as before.
-  **Left.** A move in and back out held 3 s or more apart stays (story 1's SH045: 6% each way, 3.1 s between). The
  same-place jumps between shots the reviewers also marked are KI-800's area.

Alternatives not taken: a longer hold only (the move back 3 s later still undoes the first); no move back ever (a shot
that must widen for someone walking on would cut them off); 3 s for punch-ins too (the still check adds them every 1
to 2.25 s, and the flight's camera then cut in mid-air); the slow move first wherever it fits (it moved the end that
the next shot runs on from, and that shot then moved back 11% in 400 ms just after the cut).

## SW-116: A cut within one place cuts in or out, or keeps the framing; it never slides the picture

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: a rule in the build's framing and camera
pace, no new service, no prompt changed, no spend). KI-854, KI-855.

-  **Why.** Measured on story 1 as the plan stages it, 5 cuts within one place changed size 11 to 25% and moved the aim
  27 to 42% of the frame: the same picture jumped sideways at the cut. KI-734 counted a shift of a quarter of the frame
  as a plain change, so those shots opened on their own framing. And the step that stands a judge behind their bench
  (KI-841), which runs after the build, eased one shot into a move in and straight back out (KI-855).
-  **What is decided.** A change of framing at a cut within one place is plain where the size changes 30% or more or the
  two framings show at most half the same picture; a shift alone is not. Where it is not plain, the shot either opens on
  the last shot's framing and moves on to its own, or cuts in or out from it, 1.4 times tighter or wider, whichever is
  the smaller change from the shot's own opening. A shot that cuts in or out moves on at a camera's pace from the cut,
  as a carried opening does, and the cut is kept. A step after the build that leaves a breath mends it as the build
  does, keeping the shot's opening and the end the next shot runs on from.
-  **What is built.** `FRAMING_CUT.maxShared` (0.5) and `cutRatio` (1.4), `sharedPicture`, `plainCut`, `framingChange`
  and `continuousFraming`'s `how` in `stage/framing.ts`; `steadyCamera`'s `cut` in `stage/camera-pace.ts`;
  `cutOpened`, the pull-back only when carried and the join from the opening in `stage/build.ts`; the breath mend at
  the end of `ownersAtTheirFloors` in `stage/owners.ts`.
-  **Cost.** None.
-  **Tests.** 6 new (2 in the framing tests, 1 in the lines tests, 1 in the pace tests, 1 in the owners' tests, 1 in the
  same-place cuts) and 2 rewritten. Of 10 deliberate breaks, 9 failed a test; the tenth (the owners' mend free to move a
  shot's opening) changes nothing today, as no breath's mend moves a shot's first key. Story 1 (no spend, the plan's
  staging): cuts that slide at nearly the same size 5 to 0, every change of framing at a cut within one place 35% or
  more in size; continuity flags as before, no breaths; things barely in the frame 5 (5.2 s) to 4 (6.0 s).
-  **Left.** A cut out followed by a paced push in is kept: it is standard grammar. SH004's helicopter rotor tip (3.6 s,
  mostly behind the narrator's corner) and SH059's cash cage (0.8 s) stay counted as barely in the frame.

Alternatives not taken: keep the framing at every such cut and move on (in sims 258 and 259 the long pans swept
things past the frame's edge); cut in or out at exactly 1.3 times (the build eased it back under the plain change, and
the cut counted as a reframe); a dissolve at such cuts (it hides the jump rather than choosing a framing).

## SW-117: An owner who comes on as a shot of their place opens is at their floor from its first frame

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: a rule in the step that stands someone on
a floor of their own, no new service, no prompt changed, no spend). KI-856.

-  **Why.** Story 1's judge was to come on at the bench 320 ms into SH090, just after SH089 showed the empty court. No
  one pops up from nothing (KI-827), and no one is simply there at a straight cut where the shot before showed the spot
  empty, so the build walked them on across the courtroom floor; the step that stands a judge behind their bench
  (KI-841) leaves anyone walking on where staged, so they stood by the dock for the shot and behind the bench from the
  next. A reviewer marked it major.
-  **What is decided.** On the main floor, an owner who comes on within the first 600 ms, by a side or popping up, and
  neither goes off again nor walks across the floor, is there from the first frame, in their first drawing that is not a
  walk, behind their floor as in every other shot of them. Where the place's shot just before showed that spot without
  them, the cut dips through black: time has passed, as at a move in time within one place (KI-765). After shots of
  other places, where the continuity check compares across the cutaway and a dip would not carry it, they are left as
  staged.
-  **What is built.** `onAtTheCut`, `standing`, and `ownersAt`'s `atTheCut` option and result in `stage/owners.ts`; in
  `ownersAtTheirFloors`, the dip or the step back, decided by the check's own APPEAR (`continuityFlags` over the place's
  last shots), and no camera joined, nor end kept, across a cut that now dips; `onFromTheCut` exported from
  `stage/places.ts`.
-  **Cost.** None.
-  **Tests.** 2 new and 1 rewritten in the owners' tests. Of 12 deliberate breaks, 10 failed a test; the other 2 (a
  camera joined, or its end kept, across a cut that now dips) change nothing in story 1. Story 1 (no spend, the plan's
  staging): continuity flags 8 to 6 (the judge's MOVE and SIZE at SH090 to SH091 gone, nothing new); stage issues 0;
  things barely in the frame as before.
-  **Left.** An owner coming on just after shots of other places still walks on across the main floor (none in story 1).
  The shot's camera was framed by the build for them where staged; the step only eases it so no one is cut off (SH090
  opens at zoom 1.69 rather than 1.89).

Alternatives not taken: walk them on along their floor's line (they would float across the wall and the dock in front of
it); put the judge into the empty court's shot (it changes the plan's establishing shot, which the narrator presents);
accept the APPEAR at a straight cut (the check would count a person appearing from nowhere).

## SW-118: A head is measured without the paper round it

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: a rule in the step that measures each
drawing, no new service, no prompt changed, no spend). KI-857.

-  **Why.** Story 1's district court judge raises a stamp over their head in one drawing. The picture model left paper
  white between their arms and their head, which the gap clearing keeps (the arms close it in), and the head's measure,
  the largest disc inside it, took that paper in: a head of 0.209 of the picture's height for one of 0.143. The drawing
  was shown at 1.07 rather than 1.2 and passed as on the judge's model, its head two thirds the size of their other
  drawings'. A reviewer saw the head drop at the change of pose and jump back at the next cut.
-  **What is decided.** A head's disc more than 5% paper white (the paper-gap finder's near-white) is found again over
  the drawing with its paper clear, and that disc is the head: it sizes the drawing, checks it against its person's
  model, gives its outline and places it across the picture. A disc found again under half the first's size, or with
  its middle out of the first's rows, is not a head (a face left unpainted: its hair, or the body below, would be read
  as it); the first stands.
-  **What is built.** `headDiscOfPicture` and `HEAD_PAPER` in `stage/pose-scale.ts`; `figureOf` reads the picture's
  colours with its alpha.
-  **Cost.** None.
-  **Tests.** 5 new in the pose model's tests. Of 9 deliberate breaks, all 9 failed a test. Story 1's 319 drawings: 2
  measured differently (the stamp drawing, now off the judge's model at 0.68; a clerk carrying a card stack, whose head
  was placed on the stack); the people's references unchanged. Story 1 (no spend, the plan's staging): SH094's judge
  keeps their gavel drawing and SH095 opens on it; continuity flags 6, stage issues 0, heads on set lines 30, things
  barely in the frame as before.
-  **Left.** The stamp drawing is left out where another drawing of the judge stands in, not drawn again (KI-798). A
  face left unpainted is still measured with its white, and is not caught as off the model.

Alternatives not taken: tell a head by skin colour (back views, helmets and hats show little skin, and their measure is
right); clear only the patch of paper inside the disc (in the stamp drawing no head was then told apart); drop the
head's disc where it takes in paper (the drawing would be sized by its width and area alone, which the stack and the
raised arms widen).

## SW-119: A drawing on the move heads the way the stage walks it

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: a rule in the step that fetches each
drawing, no new service, no prompt changed, no spend). KI-858.

-  **Why.** The stage takes every drawing to face right: it mirrors someone who walks on from the right or off to the
  left. A drawing of someone walking, jogging or coming in is drawn heading whichever way the picture model drew it.
  Story 1's newsroom colleague is drawn jogging to the left, so in SH082 they jogged backwards onto the stage from the
  right (0.5 s) and backwards off it to the right (1.2 s). Of story 1's 20 drawings on the move, 10 are drawn heading
  left.
-  **What is decided.** Each person's drawing on the move (a walk, a jog, a run, coming in, a step across the floor; not
  one going backwards) is measured as it is fetched. Standing on one foot (its feet on the ground within 12% of its
  height of each other), it heads the way that foot is from the middle of its head, by 3% of its height or more: a
  runner's planted foot is under and ahead of them, the other kicked up behind. One heading left is mirrored, so it
  heads right as the stage takes it to; every later step (its size, its head's place, the render) reads the mirrored
  drawing. Both feet on the ground (a figure facing the viewer mid-step), the foot under the head, or a walk backwards:
  left as drawn.
-  **What is built.** `stage/heading.ts` (`headingOfAlpha`, `headedRight`, `ONE_FOOT`, `LEAD`). `stage/job.ts` mirrors
  each drawing as it places it in the render's files and names the drawings mirrored on the poses progress line
  (`headed`); the look bench (`bench/look.ts`) mirrors its files the same way.
-  **Cost.** None.
-  **Tests.** 4 new in `stage/heading.test.ts`. Of 9 deliberate breaks, all 9 failed a test. Story 1's drawings on the
  move: 10 read heading left and are mirrored (the 3 jogging drawings; the RKP officer walking with paper; officer 3's
  walking, stepping-in, entering-helmet and walking-gear-bag; the task force officer's entering-weapon-low and walking-
  with-gear-bag), 1 reads right, 9 neither way (the masked man's five, facing the viewer with both feet down; a guard
  carrying a bag; the RKP officer holding paper; a crew member walking backward and walking with a helmet). Story 1 (no
  spend, the plan's staging) with the 10 mirrored: 5 shots changed slightly (SH015's RKP officer has their head kept in
  place where the mirrored walk starts, the camera with it; spacing by 0.001 in SH019, SH020 and SH024); continuity
  flags 6, stage issues 0, heads on set lines 30, drawings off their model 11, as before.
-  **Left.** Drawings not on the move are left as drawn: which way a standing figure faces is not measured. A figure
  facing the viewer mid-step walks on and off either way as drawn.

Alternatives not taken: ask the drawing step to draw every walk heading right (drawings already made would still go
backwards, and each new one would still need checking); turn the person round on the stage rather than the drawing
(every rule that places, spaces and turns people reads which way they face from the flip, and would each need the
drawing's own way); tell the way from the face (a face in profile is a few pixels; helmets, hats and back views hide
it).

## SW-120: People walk on and off in a walking drawing of theirs

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: a rule in the scene builder and a count
in the continuity check, no new service, no prompt changed, no spend). KI-859.

-  **Why.** Someone who walks on or off by a side keeps the drawing they stand in, so a person standing guard or holding
  a paper slid across the floor without a step. Story 1 had 30 such walk-ons and walk-offs; five of those people have a
  drawing of theirs on the move in the story holding what they hold.
-  **What is decided.** A person walking on or off by a side in a standing drawing takes a walking drawing of theirs
  while they move: from setting off until they arrive (0.5 s), and from setting off to the shot's end, back in their
  own drawing as they arrive. The walk is one of the drawings the story already uses for them, drawn on the move and
  on their model, as for standing someone drawn on the move (SYS-1). It names no way of its own (away, back, left,
  right, looking, towards the camera) and nothing the standing drawing does not hold, and holds what the standing
  drawing holds (nothing where it holds nothing). With none, they glide as before; a note says so and the continuity
  check counts it (GLIDE).
-  **What is built.** `stage/walking.ts` (`walkFor`, `walksInStride`, `GLIDE_NOTE`). `stage/build.ts` walks people in
  stride in each shot's own staging and again once every way on and off is final (the later passes and the plays of
  the narrator's steps aside), there each pose so changed drawn at its size with the head kept in place, where the
  shot is as good as before in all else. `stage/continuity.ts` counts each glide (`GLIDE`, asked for with `glides`);
  `stage/job.ts` asks for it, so the render report shows the count.
-  **Cost.** None.
-  **Tests.** 16 new in `stage/walk-stride.test.ts`; 5 expectations updated (the notes of the narrator's steps aside
  now name who still glides; the continuity check's all-clear names glides). Of 22 deliberate breaks, 21 failed a
  test; turning off the walk in each shot's own staging failed none, as the final pass stands in for it in every test
  (in story 1 it alone walks SH022's officer: as staged by the final pass, the walking drawing would reach into the
  narrator's corner).
  Story 1 (no spend, the plan's staging): 5 now walk (SH002's masked man in his walk carrying, SH015's, SH022's and
  SH073's officer 3 stepping in, SH120's RKP officer walking holding a paper); GLIDE 30 → 25; continuity flags 6, stage
  issues 0, heads on set lines 30, drawings off their model 11, as before.
-  **Left.** The 25 who still glide have no drawing of theirs on the move in the story that holds what they hold. The
  drawing step could draw a plain walk for each person the plan walks on or off (open: it adds pictures to a render).

Alternatives not taken: any walking drawing of theirs (a walk carrying a bag for someone empty-handed changes what they
hold mid-shot); a drawing of theirs the story does not use (only the drawings the story already uses are in a render);
a bob on the standing drawing (still no step; it reads as floating).

## SW-121: People stand well back from a danger, in a drawing they stand in

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: rules in the scene builder and the
spacing, no new service, no prompt changed, no spend). KI-860.

-  **Why.** SYS-10's review of story 1 found the hangar crews calm beside the fake bombs, or walking on the spot, in
  three of four reviewers' shots, though the danger check counted none left near or calm. The nearest crew member stood
  half of their height from the boxes: 0.3 of the frame at the staging's size is about one height, and where two crews
  had no room side by side clear of the boxes, the spacing after the keep-back, which knew nothing of dangers, moved one
  back beside them. The wary drawings picked for them were steps on the spot (stepping back, frozen mid-step), drawn
  mid-stride and held 1.7 to 5.6 s.
-  **What is decided.** Someone not handling a danger stands about two and a half of their heights from it (0.75 of the
  frame, at the set's size) as the scene builder draws it; the plan keeps them a few steps back (0.3), as people drawn
  at the staging's size have no more room. The spacing keeps them out of that room as it keeps people out of a solid
  thing at their feet, giving way only where someone handling the danger stands; with no room for them all, half as
  far, then not at all, and the shot's row says so. A step on the spot is a beat, held 1 s at most (a freeze mid-step:
  1 s, was 2 s); then they stand in the wary drawing they hold beside the danger, not their base drawing.
-  **What is built.** `stage/danger.ts`: `DANGER_CLEAR` 0.75, `STAGING_CLEAR` 0.3 for `keptFromDanger` (which picks a
  wary drawing they stand in before a step), `dangerZones` (each danger's clearance where it lies as built, giving way
  for whoever is not among its watchers), `waryAsBuilt` makes a step drawn calm wary too. `stage/spacing.ts`: a thing
  kept clear gives way for whom it names (`except`), where they stand and as far as their drawings reach.
  `stage/build.ts`: the spacing search tries the full clearance, then half, then none, the note says which; the heads
  pass keeps people out of the clearance kept; `stillWhenStanding` stands a watcher in their wary drawing (`standIn`).
  `stage/walking.ts`: a step on the spot is a freeze (`movingAs`), `FREEZE_MS` 1000.
-  **Cost.** None.
-  **Tests.** 12 new (11 in `stage/danger-3.test.ts`, 1 in `stage/heads.test.ts`); expectations updated in
  `stage/walking.test.ts`, `stage/threat-1.test.ts` and `stage/danger-2.test.ts` (people drawn smaller, or the danger
  moved, where 0.75 of the frame left no room in it). Of 21 deliberate breaks, 21 failed a test.
  Story 1 (no spend, the plan's staging): the nearest crew member 0.5 to 0.6 → 1.6 of their heights from the boxes
  (the other 1.9 to 2.0, as before); steps on the spot held over 1 s 12 → 0 (35.7 s → 7 s in all); danger check 16
  kept back, 30 made wary, 0 left near or calm; no shot needed the half clearance; continuity flags 6 → 5 (SH102's crew
  member walks off rather than shrinking away; GLIDE 25 → 26); heads on set lines 30 → 29.
-  **Left.** The masked man's base drawing is drawn mid-stride carrying two boxes, so his poses drawn as it still read
  as walking: a redraw at the owner's next paid render (it adds a picture to a render).

Alternatives not taken: 0.75 of the frame in the plan too (a bomb anywhere in a frame of people drawn at the staging's
size left no room either side); keeping the clearance only in the keep-back (the spacing after it moved people back
beside the danger); dropping the clearance where there is no room (story 1's crowd tests stood people on the bomb, so
half first); dropping step drawings from the wary picks (a step back in surprise is the right beat, held briefly).

## SW-122: No one takes up or sets down a thing out of their reach

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: rules in the scene builder and the
continuity check, no new service, no prompt changed, no spend). KI-861.

-  **Why.** SYS-10's triage (class 5): story 1's masked man took up the sack of cash the last shot left on the table
  2.2 of his own heights away (SH066); the sack vanished from the table 400 ms in as his drawing changed to one shoving
  cash into a sack. A take (KI-809) and a set-down (KI-813) were timed to the drawing that holds the thing, never
  measured against where the person stood.
-  **What is decided.** A take or a set-down is within reach where the thing's near edge is at most 0.6 of the
  person's own heights from their middle (arms span about a height, so a hand reaches about half of it, and a lean or
  a crouch a little more), and it is not wholly above 1.2 of their heights over their feet or below 0.2 under them.
  Copies one person takes up or sets down together side by side reach on from the nearest (story 1's SH003 sets two
  boxes down side by side, 0.53 and 0.79 of his heights off). Someone taking up a thing out of reach across walks over
  to it first, where they stand still in a standing drawing with time and a walking drawing of theirs: to a quarter of
  their height from it, at 1.5 heights a second (up to the walking pace, no quicker than the shortest walk), arriving
  as they take it up. Else the thing stays where it is and they have their own: a sack, a phone, a tray, there are
  more than one, and the one left is not theirs to take. A set-down out of reach is counted, not moved: where a thing
  comes on is the shot's staging. The continuity check counts what is left (REACH).
-  **What is built.** `stage/reach.ts`: `reachOf`, `handsOn` (each take and set-down, with its taker or setter and how
  far), `walksToTake` and `leftOutOfReach`. `stage/build.ts`: the walk over after the walks across (KI-844), checked
  as they are (the shot as good with it, no one passed, poses within the renderer's limit); the thing left where it is
  after the narrator's corner is cleared, where positions are final. `stage/continuity.ts`: REACH, once per group.
  `stage/walking.ts`: `whoOf` exported.
-  **Cost.** None.
-  **Tests.** 12 new in `stage/reach.test.ts` (two through the scene builder); expectations updated in
  `stage/cut-continuity.test.ts` (the check's clean line) and `stage/prop-cuts.test.ts` (two takers moved within
  reach). Of 32 deliberate breaks, 32 failed a test; four lines no break could reach were removed. Story 1 (no spend,
  the plan's staging): SH066's sack stays on the table and the masked man has his own; SH125's tray (taken up a third
  of the officer's height off) and SH003's boxes unchanged; REACH 0; the other continuity flags unchanged (4 POP, 1
  GONE); no other shot changed.
-  **Left.** No take in story 1 had time for a walk over (SH066's comes 400 ms in), so the walk is tested through the
  scene builder only.

Alternatives not taken: moving the thing into the taker's hands (a float across the room reads as magic, and the
cut-out swap to a drawing holding it is the pick-up); a reach of half a height (SH003's second box, 0.79 off, is set
down beside the first in one move); moving a set-down to the setter (where a thing comes on is the staging's, and the
shot's words may name where it is put).

## SW-123: People walk on and off by a side at a walking pace

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: the renderer's walk and the scene
builder's timings, no new service, no prompt changed, no spend). KI-862.

-  **Why.** SYS-10's and SYS-11's independent reviews of story 1 (class 5): people walking off read as vanishing. A
  walk on or off by a side was a spring, half way off in 127 ms (a walk on 0.8 of the way in in 274 ms): story 1's 21
  walks off by a side were each in sight for only 149 to 239 ms, about a fifth of a second.
-  **What is decided.** A walk on or off by a side is a walk: it sets off over 300 ms, then keeps an even pace, and is
  over in 700 ms; a walk on is the walk off played backwards. A walk by the top or bottom and a pop keep their springs
  (a jump down or up, a cartoon pop). What the scene builder times by a walk takes the new length: a walk on is over in
  700 ms, a walk off before a cut sets off at least 800 ms before it, and a side walker is at their spot (or has left
  it) 500 ms after setting off, not 200. Just after a cut, someone still here walks off before they pop away: their
  walks off clear of everyone first, then with the newcomers in their way waiting, and only then the pop, clear and
  then with them waiting; of the orders of several people, the fewest vanishing, then the fewest popped away, then the
  fewest newcomers made to wait. Someone walked back on (KI-812) or walked on instead of popping up (KI-827) too near
  their next change or the shot's end for the slower walk sets off earlier, as early as leaves room for it, from the
  cut at the soonest, where they do nothing between.
-  **What is built.** `render/compositions/stage-motion.ts`: `SIDE_WALK_MS`, `bySide`, `sideWalkOffAt`, `sideWalkOnAt`;
  `actorMotionAt` and the still check (`longestStillMs`) take them. `stage/places.ts`: `ARRIVE_MS`, `LEAVE_MIN_MS`,
  `lastActionOf` and `waitsFor` by the walk's length; `leaveAfterCut`'s order of ways and its order score; `walkOn`
  setting off earlier. `stage/spacing.ts`: `NEAR_SPOT_WALK_MS`, `nearSpotMs`.
-  **Cost.** None.
-  **Tests.** 2 new (`stage-motion.test.ts`, `stage/cut-continuity.test.ts`) and checks added to 6 more; expectations
  updated in `stage/cut-continuity.test.ts`, `stage/spacing.test.ts` and `stage/thoughts.test.ts`. Of 20 deliberate
  breaks, 19 failed a test (13 at first; tests were added for the rest); the 20th changes nothing (a walk on that
  would set off before the cut has no room either way). 300 random stories: 37 people popped away just after a cut (42
  before; 55 with the slower walk and the old order), 190 walked off (184), the same 11 vanished, 127 popped up
  mid-shot (119), 62 shrank away (65), 9 out and back at a cut (6: walking off just after a cut with newcomers waiting,
  rather than staying through the shot, they find no way back on in the next). 200 more stories of another fuzzer:
  unchanged. Story 1 (no spend, the plan's staging): 22 walks off by a side (21) and 18 on, each a 700 ms walk; the
  continuity flags unchanged (4 POP, 1 GONE).
-  **Left.** The extra mid-shot pops are short shots with changes of pose: no room for a 700 ms walk on, or the slower
  walk would cross someone. How the pace reads is for the next full review of story 1.

Alternatives not taken: a longer spring (an even pace reads as walking, and makes the time in sight exact); trying the
pop before any newcomer waits (55 people popped away in 300 random stories, against 37).

## SW-124: People not handling a danger leave its place

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: the plan's and the scene builder's
staging, no new service, no prompt changed, no spend). KI-863.

-  **Why.** SYS-11's independent review of story 1: three of four reviewers saw the hangar crews standing idle beside
  the fake bombs (a blocker in SH004 to SH010 and SH046), though since KI-860 they stood about two of their heights
  back, wary. Viewers did not want them further off: they wanted them gone, the narration saying the crews judged it
  too dangerous to fetch the aircraft.
-  **What is decided.** In a shot with a danger lying in its place from its opening, everyone not handling it whom the
  shot does not need is left out of it; the walks at a cut take them off, and bring back those a later shot needs. A
  shot needs those its narration names, by the words their subject is called by ("the crews" names "the police
  helicopter crews at Myttinge"), those who speak in it, and the channel's guide; those stay, kept back and wary as
  before. A danger brought on later in a shot leaves its watchers there: they see it come. Without the plan saying
  whom a shot needs, no one is left out. A way on or off by a side that passes a danger lying there is no way for those
  keeping away from it: they take the far side, or come on or go as before with a note saying why. Someone the plan has
  hop (a flinch) as they come on walks on hopping as they arrive where nothing else gets them on. The cut-edge framing
  checks the cut between two runs of one place against both as moved.
-  **What is built.** `stage/danger.ts`: `nameWords`, `namedIn`, `clearedOut` (`CLEARED_NOTE`), `walksPastDanger`,
  `SceneDanger.cleared` and the danger check's count. `stage/plan.ts`: `PlannedScene.named`. `stage/build.ts`: the
  clearing before the keep-back, and `past` for each way on and off it gives. `stage/places.ts`: `ComeOnOpts.past`,
  `PAST_ON`, `walkOn`'s `hopsAside` as noPopIns's last way. `stage/edges.ts`: `keepEdges` against the run beside it as
  moved.
-  **Cost.** None.
-  **Tests.** 22 in the new `stage/danger-4.test.ts` and 1 new in `stage/edges.test.ts`; an expectation updated in
  `stage/threat-1.test.ts`. Of 29 deliberate breaks, 26 failed a test (17 at first; tests were added for the rest); the
  other 3 leave out `past` where the builder passes it for a walk back on at a cut and for the two plays of the
  narrator's step aside, which no unit test stages with a danger (story 1's sim shows the second play's: without it,
  SH046's crew member walks on past the boxes, the narrator stepping aside). Story 1 (no spend, the plan's staging): 23
  people left out of a danger's place; 2 kept back from one (16 before) and 2 made wary (30); none left near or calm
  beside one; the crews stay in SH046, which names them, and the officer handling the boxes in SH101 to SH103; no shot
  newly empty; the narrator on screen 91% of the story (87%); the continuity flags 5 as before (SH105's pop up gone,
  SH046's new).
-  **Left.** In SH046 one crew member pops up 150 ms in: the two come on from the right together and would pass each
  other, and the left way passes the boxes. How a place emptied of its bystanders reads is for the next full review
  of story 1.

Alternatives not taken: keeping them further back (KI-860 already had them two heights off, and the reviewers still
saw them standing about); leaving out everyone not handling it whatever the narration says (SH046 names the crews: a
hangar without them would contradict it).

## SW-125: Nobody on a map

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: the scene builder's staging, no new
service, no prompt changed, no spend). KI-864; it takes the place of SW-101's small figures for a map's people.

-  **Why.** SYS-12's independent review of story 1: the jogger waving on SH083's countryside map read "as big as a whole
  district", about 0.2 of the frame tall over houses about 0.02, though since KI-840 (SW-101) a map's people were small
  figures, 0.18 of the frame tall. SYS-7's reviewer had read the people there as giants before. The reviewer asked for
  the place marked with a pin or a ring only.
-  **What is decided.** On a map (a set read as one: no floor anyone stands on) the scene builder leaves its people off,
  with the thought bubbles trailing to them and what those hold, and what they carry across it; what marks the place (a
  pin, a ring, a route, an aircraft flying over) stays where the staging put it, at its staged size. A map room, read
  with a floor its people stand on, keeps them. A shot it would make invalid keeps its people, with a note. A map shot
  left with nothing of the story on it is presented by the narrator, as any empty shot (SW-064).
-  **What is built.** `stage/off-map.ts`: `offTheMap`, `OFF_MAP_NOTE`. `stage/build.ts`: applied to each scene on a map
  before it is laid at its set's scale.
-  **Cost.** None.
-  **Tests.** 10 in the new `stage/map-2.test.ts`; an expectation updated in `stage/map-1.test.ts`. Of 11 deliberate
  breaks, every one failed a test (10 at first; a test was tightened for the other). Story 1 (no spend, the plan's
  staging): SH083's jogger left off the map, its pin drawn at its staged size (0.11 of the frame; 0.036 beside her
  before); no other shot changed; the continuity flags as before.

Alternatives not taken: smaller figures still (a person a viewer can make out on land seen from high above reads as a
giant at any such size; smaller, a speck); a figure only where the narration names the person (still a giant where
shown).

## SW-126: No camera pan there and straight back

Date: 2026-12-18. Status: decided by the technical lead (engineering autonomy: the scene builder's camera, no new
service, no prompt changed, no spend). KI-865; it widens SW-086's pace (KI-825) and SW-115's breaths (KI-853) from zoom
to aim.

-  **Why.** SYS-11's and SYS-12's independent reviews of story 1 both named SH094: its camera panned 7% of the frame
  right and, 0.8 s later, 7% straight back left before the cut, which read as the camera wobbling. The pan back was the
  join's (KI-760): it ended the shot on the next shot's opening framing by one more move after the shot's own, where
  that last move could have gone there instead. The breaths the pace counts and mends are zoom only.
-  **What is decided.** A pan and the next pan straight back on the same axis, each 3% of the frame or more (`minAim`),
  with less than 3 s (`holdMs`) between, is a wobble, as a zoom in and straight back out is a breath; two pans of snaps
  only (a shake, or punches that read as cuts) and a pan back while the zoom goes on the same way (one move curving) are
  not. A join never adds one where another way holds: the ways that would are tried last, kept rather than a jump at the
  cut. The continuity check counts each (WOBBLE), whatever made it.
-  **What is built.** `stage/camera-pace.ts`: `wobbles`, `AimLeg`, `Wobble`, `CAMERA_PACE.sameAim` and `minAim`.
  `stage/build.ts`: `closingsOn` orders the ways that add a wobble last. `stage/continuity.ts`: WOBBLE.
-  **Cost.** None.
-  **Tests.** 6 in the new `stage/wobble-1.test.ts`. Of 12 deliberate breaks, every one failed a test. Story 1 (no
  spend, the plan's staging): SH094's pan back gone, its camera one move; SH028's keys rewritten, its picture the same;
  no other shot changed; 2 shots counted (SH023, SH034: a snap in and straight back out, no hold), left as they are.

Alternatives not taken: mending every wobble as a breath is mended (the 2 left are a punch in and back, which the pace's
punch rule keeps for zoom; to be judged on a real render first); a smaller `minAim` (2% counts 9 story 1 shots, most a
push in curving on its way, one gesture).

## SW-127: No white border round the narrator on every set

Date: 2026-12-18. Status: decided by the owner (the approved look: his drawing, his corner and his halo as SW-013 set
them). KI-759.

-  **Why.** Story 1's reviewers (SYS-11) read a set's lines dense right behind the narrator's corner as touching his
  antennae or head (KI-759). A white sticker border round him on every set, as SW-013 gives him on a near-black one, was
  the cheapest general answer, so it was shown to the owner first: four of story 1's shots (SH008, SH042, SH072,
  SH108), each with and without, whole frames and close-ups.
-  **What is decided.** The owner declined it: "I think no border just looks better in everyshot". His halo stays where
  his corner is near-black (SW-013) and nowhere else.
-  **What is left.** KI-759 stays open, to be answered without changing his look: shift a set's picture alone where its
  people stand apart from its lines, or ask the set's drawing to keep his corner plain.
-  **Cost.** None.

Alternatives not taken: the border on every set (declined); a softer or thinner border (not asked for: the owner's
answer was about any border).

## SW-128: The studio as a service: video generation first, many styles

Date: 2026-12-19. Status: the owner's direction for SAAS-0 ([design/SAAS.md](design/SAAS.md)); nothing is built or
bought by it.

-  **What the owner said.** "I don't think we should have to upload to their channels. Like, we should just be like
  the video generation, at least at the beginning. Yeah, we need a bunch of different styles." On price: "I reckon we
  could get close to like $500 a month for the subscription. Maybe with like one included video or like 30 minutes of
  video". On charging: "we could put an upcharge per video, or we could just have the users put in their open router
  key and then we charge like a monthly subscription".
-  **What is decided.** At first the service makes videos and the customer downloads them; uploading to customers'
  channels is not built (Google's app verification and audit are not needed for it). A library of styles is part of
  the service.
-  **What is open.** How to charge: an upcharge on each video, or customers' own keys with a monthly subscription, or
  both (SAAS.md §5); the price (the owner's figure: about US$500 a month with one video or about 30 minutes); when to
  start building (recommended: after the pilot is published).
-  **Cost.** None.

## SW-129: The look review's re-staging round is off

Date: 2026-12-19. Status: LIVE at `cc71110` (deployed 2026-12-19 03:45 UTC while nothing rendered; COST-3;
KI-632). Reversible with one setting.

-  **What was measured.** Story 1's fifth render judged 107 scenes against Say What?'s pass mark of 8. None passed
  (mean 4.86; no scene's composition or on-brief score above 7), so the round re-staged all 107 (22 batch requests),
  drew about 75 pictures for the new staging, and judged them again: mean 4.80, none at 8; 32 scenes scored better,
  35 worse and 40 the same. It took about 75 minutes (01:26 to 02:40 UTC). Story 1's third render had shown the same
  pattern on a smaller scale: 83 shots re-staged, 14 of them lifted over that render's mark of 6.
-  **What is decided.** Under the owner's COST-3 instruction to cut what does not add quality, the round is off by
  default: `ANIMATION_LOOK_RESTAGE` (`on` or `off`, default `off`). With it off the look review still scores every
  scene, and its scores are the render's report and the Judge's; a drawing it finds drawn wrong is still drawn again
  before the video, and the scenes showing it judged again; the narrator still steps aside where the judge found him
  in the way. Only the re-staging of scenes under the mark, and the pictures and second look that came with it, are
  left out. `ANIMATION_LOOK_RESTAGE=on` brings the round back unchanged.
-  **Why not lower the pass mark instead.** The scores did not move with the round at all, so a lower mark would
  re-stage fewer scenes for the same lack of gain. What the scores point at (composition and fit to the brief) is
  made by the first staging and the drawings, where the work continues.
-  **Cost.** Saves the round's pictures, its re-staging calls and the second look of the re-staged scenes, and about
  75 minutes of a story's render. No new spend.

## SW-130: The narrator's mouth closes at a join between words only where the voice falls

Date: 2026-12-19. Status: LIVE at `8d87dd4` (deployed 04:23 UTC; LIPS-1; KI-871). Reversible: remove `joinDepth` from
`LIVELY_MOUTH_RULE`.

-  **What was asked.** The owner asked for another pass making sure the narrator's lips match the words of the
  voice-over.
-  **What was measured.** Story 1's narration (the joined ElevenLabs file production made, 7:54, its word timings)
  went through the render's own timing path: placed after the title card, metered, the lively mouth with the MP3's
  priming. The timings sit on the sound: a word after a pause starts 23 ms after its timing at the median (the
  priming is 25 ms), and the mouth's openness follows the loudness best with no lag. The mouth rests in 92% of the
  long pauses, is shut in every short one, moves in 0.3% of the silent frames, and closes on every word-initial m, b
  and p. The fault: it was shut on 35% of the frames where the voice is loud. The rule closed every join between two
  words, and ElevenLabs times a join as the space between them (80 ms at the median); on a quarter of the joins the
  voice runs on through that space at more than 0.6 of the quieter word's loudest frame.
-  **What is decided.** With the voice's characters timed (a story's narration has them), a join closes the mouth
  only on its frames, or the frame beside it, where the voice falls to 0.6 of the quieter word's loudest frame or
  lower (`joinDepth: 0.6`). The timed m, b and p close it wherever they fall, as before. With words alone every join
  still closes: without the characters a join is where a word's m, b or p would be. The three states, the drawings,
  the holds, the rest and the timing are unchanged.
-  **Result.** Story 1: shut on 16% of the loud frames, open or half on 91% of the loudest syllables (73% before),
  every word-initial m, b and p still closed, 5.8 changes a second (5.0 before). The takes' own character timings are
  not kept locally, so these used characters spread evenly over each word. The tuning speech (SW-031): shut on
  2.7-5.1% of the loud frames (4.4-7.8% before), open 32-35%, 6.3-6.6 changes a second, open on 86-96% of the
  nuclei, closed at 84-88% of the joins (87-91% before) and on every bilabial.
-  **Episodes.** An episode's connective segments with the lively mouth talk with the same rule, so
  `FRAME_RENDER_VERSION` moves to `episode-frame.7` and they are drawn again at the next assembly (no spend).
-  **Not done.** More mouth shapes (an "oo" or an "ee") would need new mouth drawings; they are the owner's to approve
  and are not part of this.
-  **Cost.** None.

## SW-131: A thing in the air is drawn large enough to read, lower in front of the buildings where the sky is a strip

Date: 2026-12-19. Status: LIVE at `ded28d2` (deployed 07:37 UTC; FLIGHT-SIZE; KI-872). Reversible: set `FLIGHT.seen` back
to 0.06 in `modules/animation/src/stage/flight.ts`.

-  **What was asked.** The owner on story 1's fifth render: "There was a scene with a very small helicopter".
-  **What was found.** A thing staged in the air (KI-802) is sized to the set's open sky: a band from 0.02 of the
  frame to just above the sky's bottom, the thing at most 0.8 of the band's depth. Three of story 1's 15 sets show
  their sky only above the buildings (the police hangar's to 0.17 of the frame, the depot's to 0.18). Over those the
  helicopter flew 0.11 of the frame tall, smaller than the helicopters parked in the hangar under it.
-  **What was weighed.** A camera push on the sky would make it larger, but the sets are drawn at 1920x1080, so a
  push softens the whole picture. A smaller band leaves it unreadable. A nearer aircraft needs neither.
-  **What is decided.** A thing in the air is drawn at least 0.24 of the frame tall (`FLIGHT.seen`, what fills a sky
  reaching a third of the way down the picture), or at its own size on the ground where that is smaller (a balloon is
  never drawn larger in the air than on the ground). Where the strip of sky cannot hold it at that size,
  its band reaches down in front of what stands under the sky, as far as that needs (0.32 of the frame), never below
  0.5 of it, where the people stand. It is still never wider than half the picture. The shot's note says when it flies
  below its sky's line. Over a sky deep enough to hold it nothing changes.
-  **Cost.** None.

## SW-132: A render keeps money from its checks for the fixes they ask for

Date: 2026-12-19. Status: LIVE at `fa32882` (deployed 22:37 UTC while nothing rendered; FIX-WITHIN; KI-873). Reversible: set `FIX_RESERVE_USD` to 0
in `modules/animation/src/stage/job.ts`.

-  **What was asked.** The owner, after story 1's fifth render: the render "should fix/gen etc within its boundaries
  whatever is wrong", and more judging is wanted.
-  **What was found.** Story 1's fifth render reached its US$25 ceiling with 14 of its 22 re-staging runs unanswered:
  those 67 scenes fell back to the simple staging and their 76 drawings were never made (KI-870, LIVE since 04:05
  UTC). The round that spent the money is off (SW-129), and a scene whose fix goes unanswered keeps its first staging
  (KI-870). But nothing kept money for fixes: the checks (the look review's scoring, the contact sheet's review, the
  gap reader) could spend toward the ceiling as the making does, and the fixes they ask for come after them.
-  **What is decided.** The checks stop short of the ceiling by a fix reserve: US$2, or a tenth of the ceiling where
  that is less (US$2 of story 1's US$25; about twenty redraws with their checks, or five re-staging calls). The
  first staging and drawings, the fixes (redraws, re-staging) and the sound effects may spend it; the sound effects
  keep their own share as before (KI-617). A check that would reach into it is not made and is noted as before. Every
  new check (DIRECT-REVIEW, CUT-JUDGE) is held the same way, so more judging can never judge away the fixes' money.
-  **Not done.** The first staging and drawings are not held back for the fixes: they are what the video is made of,
  and a ceiling that cannot pay for them is the render's estimate's to refuse.
-  **Cost.** None; it moves no spend, it only orders it.

## SW-133: A director reads each scene's staging before it is drawn

Date: 2026-12-19. Status: LIVE at `6b0a425` (deployed 23:30 UTC while nothing rendered), off by default
(`ANIMATION_DIRECTOR_REVIEW`, `on` or `off`, default `off`; DIRECT-REVIEW; KI-874); ON in production since the
owner said yes (set `on` at 23:53 UTC while nothing rendered, redeployed 23:54 UTC, logs clean).
Reversible: the setting.

-  **What was asked.** The owner, after story 1's fifth render: "the court scene is just 3 people kinda bumbling about
  it doesn't feel high quality just lazy/ generated we want excellent quality levels maybe we need multiple judges or
  multiple judge passes. It will definitely save us money over time especially with how much image gen costs".
-  **What was found.** Every judge of a scene's staging judged it drawn: the look review scores the stills after the
  pictures are paid for, and its re-staging round lifted no score (SW-129). The choreographer's plan for a scene (who
  stands where, what each does on which word, where the camera goes) was never read before the drawing.
-  **What is decided.** A director's review between the first staging and the drawing, off until the owner turns it
  on.
-  **How it reads.** The render's model reads each scene's plan written out in words, with the words said over it and
  its brief, 15 scenes a call at low effort, and scores the staging alone from 1 to 10 (9 or 10 excellent, 7 or 8
  good, 5 or 6 generic "stand about", 3 or 4 confusing or wrong, 1 or 2 broken), with up to three concrete notes for a
  scene under 7 (who, what, on which word). It never asks for words on screen.
-  **What goes back.** The scenes under 7 go back to the choreographer once with the notes, the lowest first and at
  most 30% of the staged scenes, 5 a call. A scene whose re-staging gives nothing keeps its first staging. A refused
  or failed reading is noted, its scenes keep their staging and the render goes on.
-  **Its money.** Its reading is a check, held short of the fix reserve (SW-132): a reading that would reach into it
  is not made and is noted. Its re-staging is a fix and may spend the reserve. Both go through the batch service at
  half price where the render uses it, and both are checkpointed, so a resumed render does not pay for them again.
  The render's estimate counts the reads and the most re-staging they may ask for.
-  **What it reports.** The render's report lists every score, what was sent back, what was staged again and the
  notes.
-  **Why read the plan, before drawing.** Reading a scene's plan costs about a third of a US cent with the batch
  service; one picture costs about 6 US cents (story 1's estimate: 178 pictures for about US$11.48), and a staging
  judged after its drawing is paid for twice. It is the owner's second pass of judging: the director before the
  drawing, the look review after it.
-  **Not done.** A second judge of the drawn stills (one per question) is not built; it would be measured first.
-  **Cost.** Measured on story 1's 107 scenes from the real prompts at list prices, no calls made: reading them, 8
  calls, about US$0.69 (US$0.35 through the batch service); the re-staging, at most 32 scenes in 7 calls, about US$2.05
  (US$1.03); so US$0.35 to 1.37 a render with the batch service, at most US$2.74 without it. Output is priced at its
  ceiling, so a render should spend less. Nothing else changes, and with the setting off nothing changes at all.


## SW-134: A shot that cannot be shown in its own place never stops a render

Date: 2026-12-20. Status: LIVE at `366cf35` (deployed 04:06 UTC while nothing rendered; KI-876). For a render, it replaces the never-blank rule that a shot
whose own set cannot be had is shown in its own place or not at all; the look bench keeps that rule. Reversible: the
code.

-  **What happened.** Story 1's sixth render stopped at 02:45 UTC on one shot, SH056, whose set (the depot's counting
  room drawn as a cutaway) failed its asset QA three times. By then its staging, the director's review and 113 new
  drawings were paid for: about US$5 in the logs, and the batch calls.
-  **What was asked.** The owner: "it should fix/gen etc within it'd boundaries whatever is wrong".
-  **What is decided.** A render stops only for what has nothing to show: a blank card (no set at all, and none to stand
  in) or a MOCK placeholder picture. A shot whose own set, or its insert card's object, could not be had is staged again
  once, in the render's `ownset` round, told what was lost and why, from the cast plan without it. The round may use a
  set of the plan that shows the same place or the place its words are in, or ask for a new set only if none can,
  painted as a full scene to every edge (never a cutaway or a block standing on a ground) and checked as any. A shot the
  round cannot place stands in the set of the nearest scene that has one (the build already borrows it), and the render
  says so in its progress, the cast plan's notes and the scene's notes.
-  **Never twice.** Every later re-staging round (the staging rules, the director, the look review) is briefed from the
  plan without what was lost, so the lost set is not painted again in the render. A re-staging that moves a scene from a
  set it asked for onto a plain colour (its answer named a set the render does not have) keeps the staging it had: it
  would stand in another scene's set where the never-blank check does not see it.
-  **Its money.** The round is a fix under the ceiling: one staging call for every 5 such shots, through the batch
  service where the render uses it, saved like the other rounds so a restart does not pay for it again. A new set it
  asks for is one more bounded painting. No prompt version changes, so a render's saved progress stays valid: a Retry of
  the sixth render's job reuses its staging, the director's review and the cast review.
-  **Why not stop.** Stopping threw away everything paid for to keep one shot out of a nearby place. The owner watches
  the result, and the report names every shot shown elsewhere. The look bench, a test of the look, still stops.
-  **Not done.** The set brief that asked for a cutaway is not changed here; making it ask for a full scene at the
  source is next.


## SW-135: Staging is checked twice before the video, and a re-staging never leaves a shot worse

Date: 2026-12-20. Status: in code, not yet deployed (KI-882); LIVE at `a7c0b32` (deployed 20:43 UTC while nothing
rendered; logs clean). Reversible: the code.

-  **What happened.** Story 1's seventh render sent 23 shots back to the choreographer once before anything was drawn,
  for the channel's staging rules, and the checks after the render still failed people and captions. A shot is staged
  again from its brief and is never told it was sent back before, so its new answer can break the same rule or another,
  and the round kept every answer.
-  **What was asked.** The owner: "surely we can run a judge pass before and after the render that should eliminate
  those issues no?" and "we should do a judge pass before rendering".
-  **What is decided.** A second round before the video, for what the first left. A shot that still breaks a staging
  rule after the first re-staging is staged once more, told that the staging it was given broke the rule and to stage it
  another way (other people of the story, other places in the set, other moves), still showing what the words say. In
  both rounds a shot keeps its new staging only where it breaks no more of the rules than the staging it had; otherwise
  it keeps the old one. What is left after the second round reaches the video, and the checks after the render say so.
-  **Not a new judge.** The rules are checked by code at no cost; only the re-staging is a model call. A second AI judge
  of the drawn stills, or of each cut, is still not built (CUT-JUDGE); it would be measured and put to the owner first.
-  **The people check as a viewer sees it.** A shot with no one of the story in it for most of its length that the
  narrator steps in large to present (KI-799) passes the people check after the render, which names it. The viewer sees
  it presented, not empty. The check before the render still sends such a shot back, so it is staged with people where
  it can be.
-  **Its money.** On by default, with no setting: it fixes what the render already knows is wrong, under the render's
  ceiling, one staging call for every 5 such shots through the batch service, saved so a restart does not pay for it
  again. One re-staging call costs about 15 US cents through the batch service (SW-133), so a few tens of US cents on a
  story like story 1. No picture is drawn for it except a pose it asks for that the library lacks.
-  **With it.** The staging prompt (`staging-13`) and the director's review (`direct-review-2`) now ask that what the
  words point at is on stage on its word (KI-881). A Retry of an earlier render's job therefore stages again instead of
  reusing its planning; a new render does anyway.

## SW-136: A pose is shown long enough to read, and changes with the framing at a cut

Date: 2026-12-20. Status: in code, not yet deployed (KI-883, HOLD-1); LIVE at `4ed6a41` (deployed 21:28 UTC while
nothing rendered; logs clean). Reversible: the code.

-  **What happened.** The owner saw people "randomly flicker" in story 1's seventh render. A frame-by-frame count of
  each person on screen found pairs of changes under half a second apart: at a cut within one place that also reframed
  someone, the new framing and then, 0.4 s later, the new pose (KI-762 brings them on in the pose they were last seen in
  and the shot's own a snap after); and within a shot, a pose shown for under half a second between two others.
-  **What is decided.** At a straight cut within one place that reframes someone (the new camera shows their head 4% of
  the frame or more from where the last did, or shows them 12% larger or smaller), they take the shot's pose at the cut,
  with the new framing: one change, as any cut on action. Where the framing carries on, the pose they had carries on, as
  before: a pose changed at a cut that does not reframe them is a pop in a still picture. A pose shown for under 0.8 s
  between two others is held 0.8 s where the pose after it still shows as long, else left out.
-  **Kept as they are.** A repeated action (a hammer swung and hit again, a flinch and back) keeps its beat, a walk its
  steps, and a pose first or last in a shot is not held or left out. A change is kept only where the shot is as good as
  before in all else, and where every take and set-down is done in the same drawings as before: a pose held or left out
  never has a thing set down while the person is still drawn carrying it.
-  **Why 0.8 s.** The meter counts changes under 0.5 s as flicker; holding to 0.8 s leaves room, and a pose held that
  long reads as a beat of its own. Story 1 rebuilt locally (no spend): changes to one person under half a second apart
  fall from 14 to 7, the rest the hammer's beats and changes next to a dip, a shrink or a cut.
-  **Its money.** None: code in the scene builder, no setting, no prompt change, no drawing.

## SW-137: Someone with no other way on or off is there for the whole shot, the cut dipping through black

Date: 2026-12-20. Status: in code, not yet deployed (KI-884, DIP-2); LIVE at `6a476b1` (deployed 22:18 UTC while
nothing rendered; logs clean). Reversible: the code.

-  **What happened.** The owner saw people "blinking away" in story 1's seventh render. With KI-827 and KI-828 live,
  story 1 as production would stage it still had four people pop up from nothing where they stand and one shrink away: a
  seated newcomer just after a straight cut, a crew member slumped in a seat just after a cutaway, one refused being
  there from the cut for a head 2 pixels off (the drawings' own noise), and a reader in a shot where the plan keeps the
  narrator on, so the shot offered with him stepped aside was never played.
-  **What is decided.** Last, after every other way on or off, someone new to the place with no way on is there from the
  shot's first frame and the cut into it dips through black; someone with no way off stays to the shot's end and the cut
  to the place's next shot dips. A dip is a move in time, as KI-765 has it: nothing at it need carry on, so no one
  appears or vanishes at it. It is taken only where the shot stays as good in all else, and not where the narrator
  stepping aside would give a way (that shot is offered with him stepped aside, as before); where the plan keeps him on
  for that shot all the same, it is played with the dip instead (`CornerAside.stay`).
-  **Kept as they are.** Every way on or off that KI-827 and KI-828 found is tried first: walking on or off, being there
  from the cut, staying to the end. A shot the cut into now dips is checked again, so whoever popped up again at it has
  the ways on of anyone there before it. An owner at their raised floor there from a shot's first frame (KI-856) dips
  after shots of other places too, where they walked on across the floor before, and the continuity check does not
  compare a cut dipped into after shots of other places, as it does not at a straight cut.
-  **Why a dip.** Someone seated or slumped cannot walk on, and someone new to a place cannot be there from a straight
  cut without appearing at it. A dip through black reads as time passing, the cheapest honest way to have them already
  there, and costs nothing to draw. Story 1 rebuilt locally (no spend): continuity flags 22 to 17, POP 4 to 0, GONE 1 to
  0; the cuts dipping through black 5 to 9, each where the story moves on within a place.
-  **Its money.** None: code in the scene builder and the narrator's step asides, no setting, no prompt change, no
  drawing.

## SW-138: No two of the story's people stand over each other

Date: 2026-12-21. Status: in code, not yet deployed (KI-885, APART-1); LIVE at `91c2fed` (deployed 01:34 UTC while
nothing rendered; logs clean). Reversible: the code.

-  **What happened.** The owner, on story 1's eighth render: "lots of characters overlapping". That render was cast and
  staged afresh (KI-886): its people stood in 17 places where the seventh's stood in 30. The spacing keeps the people on
  stage together apart by their drawings' real widths, squeezed at worst to 35% of the narrower where there is no room,
  and moves no one where even that leaves none; nothing measured what was left.
-  **What is decided.** A staging rule of its own, `apart`: two of the story's people in one row standing over more than
  35% of the narrower drawing (the spacing's own limit, `MOST_OVERLAP`) for half a second or more break it, measured
  frame by frame as the viewer sees them (walks, entries and exits, each pose at its size). Before anything is drawn, a
  shot that breaks it is staged again in the staging rules' two rounds, told who stands over whom, by how much and when,
  and how to stage it (each person their own spot across the set, or fewer of them on at once); what is left fails the
  render's staging checks and the Judge's card names it.
-  **Kept as they are.** A walk past someone is not counted (under half a second); two people in different rows (one's
  feet more than half the smaller one's height from the other's: a judge on the raised bench, a crowd's back row) are
  not counted; a re-staging that breaks more of the rules than the staging it had is not kept (SW-135).
-  **Why this measure.** It is the spacing's own limit, so a shot the spacing could place passes and only one it could
  not is sent back. Story 1 rebuilt locally (render 4's drawings, no spend) has no pair over even 15% for half a second:
  the rule adds no re-staging where the staging is sound.
-  **Its money.** A shot that breaks it is re-staged in the rounds that already run, under the render's ceiling (none
  where no shot breaks it). No setting, no migration, no prompt change.

## SW-139: A story keeps its cast from one render to the next

Date: 2026-12-21. Status: in code, not yet deployed (KI-886, KEEP-1); LIVE at `91c2fed` (deployed 01:34 UTC while
nothing rendered; logs clean). Reversible: the code.

-  **What happened.** The owner, after story 1's eighth render: "the cast and crew should not have to be re made between
  renders? We have basically been happy with the characters for ages but we keep re genning shit it's a waste". A
  finished render clears its saved steps, so the next render of the same story asked the art director again: the eighth
  designed its people and places anew (17 places where the seventh had 30) and drew 47 new pictures, 19 of which the
  image provider could not make (out of credit). A Retry kept the plan; a new render did not.
-  **What is decided.** The cast plan a render is made with is kept for its story (`animation/keep/<project>/cast.json`)
  as soon as it is settled. A later render of the same staged shots, each showing the same people, takes it as it is,
  with no model call: every item whose picture the library holds approved is reused, and only one that is missing, or
  fails its checks, is drawn. Where the storyboard changed, the art director is told the story's cast so far and code
  holds its answer to it: each subject the story's people played is played by the same person, each staged shot keeps
  its place, and a new thing named as one of the story's things is that thing; new people, places and things only for
  what none of them is.
-  **The first render after this.** No cast is kept yet, so the story's cast so far is read from its last finished
  render (its report's cast plan and its scenes' pictures), or from the finished render `ANIMATION_KEEP_CAST_FROM`
  names: the owner chooses between render 7's cast and render 8's.
-  **Kept as they are.** A sample, and a render on a MOCK model or painter, keeps none and takes none. A plan code
  derived (the call failed or was over the ceiling) is not kept: the next render asks the art director again. A picture
  that has left the library, or that the checks mark, is drawn again as before. The staging is still made afresh each
  render, under the staging rules (SW-138); keeping it too, with a way to ask for fresh staging, is next.
-  **Its money.** Saves the art director's call on every later render of a story and, above all, the drawings of a new
  cast (the eighth render painted 54 pictures for its new one). No migration; one optional setting.

## SW-140: A danger never empties a shot where the channel wants people in every shot

Date: 2026-12-21. Status: in code (KI-887, STAY-1); LIVE at `4feb8d8` (deployed 03:43 UTC while nothing
rendered; logs clean). Reversible: the code.

-  **What happened.** Story 1's ninth render had eleven hangar shots with nobody in them (SH004 to SH010, SH045, SH047,
  SH100, SH105, SH110, SH111). DANGER-4 (SW-124, KI-863) leaves a danger's watchers out of each shot of its place whose
  words do not name them, so that people the story has keep away from a bomb do not idle beside it. Every hangar shot
  but one names no one, so the crews went from all of them. The people rule (SW-031, SW-135) then sent the empty shots
  back to the choreographer twice; it staged the crews again, as asked, and they were left out again. The look judge
  scored the shots 2 to 3 (EMPTY), and two staging rounds were paid for with nothing gained.
-  **What is decided.** Where the channel wants the story's people in every shot, a danger's watchers are never all
  left out of a shot they alone fill: if leaving them out would leave the story's people on screen for under half of
  it (the people rule's share), they all stay, kept back from the danger and wary, as before DANGER-4, and the scene's
  row says why. A shot with someone else of the story on for most of it (the bomb technician) still loses the watchers
  it does not name. A channel without the people rule is as before.
-  **Why this way round.** An empty shot reads as a mistake (KI-799) and no re-staging can fill it while the builder
  empties it again; people kept back and wary still tell the story (they keep away from the boxes). The alternative,
  counting the shot's own storyboard subjects as named, would bring back every watcher in every shot of the place,
  which is what DANGER-4 was made to stop.
-  **Its money.** Saves the two staging rounds these shots took in every render (batch calls and the new poses drawn
  for them). No migration; no setting.

## SW-141: People keep clear of all of a large object but its tips where there is room

Date: 2026-12-21. Status: in code (KI-888, FRONT-1); LIVE at `f1f62cc` (deployed 04:07 UTC while nothing
rendered; logs clean). Reversible: the code.

-  **What happened.** Story 1's ninth render stood a robber in front of a helicopter's cockpit and the crews in front
  of its tail rotor, and the look judge marked eleven shots for it. The spacing (KI-696, KI-748) kept people off only
  the middle half of a large object, so anyone could stand over the rest of it: on story 1 rebuilt from render 4's
  sets, 23 of the 55 people on stage across the hangar and roof shots stood in front of a helicopter, its tips aside.
-  **What is decided.** Where the floor has room for them all within the overlap rule, people keep clear of all of a
  large object but its tips (90% of its width); where it has none, of its middle, as before. Someone already standing
  in its ends at the cut keeps their spot, and its ends give way there, as a solid thing gives way where someone
  stands (SW-077). The passes after the spacing that move people (walking across, walking to take something, heads off
  the sets' lines) never stand more people in its ends than were there.
-  **Why this way round.** A person in front of a helicopter's nose or tail hides what the story shows and reads as a
  mistake, while the tips are thin enough to stand by. Moving someone already standing there at a cut would be a jump
  at the cut, which reads worse than where they stand. Where there is no room, crowding people into each other or
  out of the frame to clear the ends would be worse than standing by the ends. On story 1 rebuilt: 23 in front of a
  helicopter to 0, no jumps at a cut, no shot emptied; two crewmen now walk on or off without a walking drawing
  (counted, as before) and one mechanic sets boxes down a hair past arm's reach (counted).
-  **Its money.** None: no paid call, no migration, no setting.

## SW-142: The narrator steps aside wherever the look judge says he covers something in a shot that must be fixed

Date: 2026-12-21. Status: in code (KI-889, FRONT-1); LIVE at `d277fb9` (deployed 04:33 UTC while nothing
rendered; logs clean). Reversible: the code.

-  **What happened.** Story 1's ninth render's first look wrote nine notes of the narrator covering a helicopter, a
  desk or a door. Code stepped him aside only for a note that began with the label "NARRATOR:", which the judge is
  told to write and mostly does not: one of the nine began with it (SH110), and the eight others changed nothing,
  since the look round's re-staging is off (SW-129). On story 1 rebuilt, SH110 is a shot left empty, which his
  step-aside leaves with nobody (KI-799). The second look labelled him over the helicopter in SH111 (scored 2), and
  nothing acted on a second look's notes. Across renders 6 to 9 the judge wrote 11 labelled notes about him, 28
  unlabelled ones saying he covers something in a scene scored under 6, and 10 such in scenes scored 6 or more.
-  **What is decided.** A note is his when it carries the label anywhere, or when it names him (narrator or mascot),
  says he covers, hides, overlaps, blocks or obscures something, does not call him fine as he is, and its scene
  scored under 6, the rubric's "must be fixed". Code steps him aside for such a scene at the first look and, where he
  is still on screen, at the second; nothing is looked at a third time. In a shot left empty he stays and presents
  it, and a step-aside the look judge asks for is never held over one (KI-757).
-  **Why this way round.** On story 1's sets the left helicopter or the desk sits under his corner in nearly every
  hangar and desk shot, so stepping him aside for every painted thing under it would take him out of most of the
  story; the judge's word on the picture as drawn is narrower. The score gate leaves the story's notes that only ask
  people to keep clear of his corner in a scene that is acceptable. A smaller narrator or a corner on the other side
  would change the channel's look, which is the owner's call. On story 1 with render 9's notes he is on screen for
  81% of the story (target 75%, floor 60%) against 89% without them, and his longest run away is 13.1 s against
  10.5 s; with no notes, his plan is unchanged.
-  **Its money.** None: no paid call, no migration, no setting.

## SW-143: A shot's first frame is taken only once its pictures are drawn

Date: 2026-12-21. Status: in code (KI-890, FLASH-1); LIVE at `e75d4de` (deployed 20:44 UTC while nothing rendered; logs
clean). Reversible: the code.

-  **What happened.** The owner saw a quick white flicker in story 1's ninth render at about 3:20 and 5:00 and a few
  other times. A shot's first frame had been taken before its pictures were drawn, so it showed the bare set colour
  (white or pale blue on Say What?'s light sets) for one frame. The renderer holds a stage scene's first frame until its
  pictures have loaded (`usePreload`), but it ended the hold in the same moment it asked React to draw them; with
  nothing else holding the frame, Remotion took it first. On story 1's full local render (2026-12-18, one render, no
  chunks) 3 of 107 shot starts showed it, at random.
-  **What is decided.** The hold ends only once the scene is on the page: in a layout effect of the commit that draws
  it, which runs after its children's, where each picture (`<Img>`) has already taken its own hold until it has decoded.
  A render test draws eight scenes, each with its own full-size pictures, under a guard that checks every scene on the
  page whenever Remotion marks a frame ready; the old hold is caught on all eight, the new one on none. Story 1 rendered
  in full again locally with the fix (same spec and drawings, no spend) has no flash frame in 14,234, against 3 before.
-  **Why this way round.** It fixes the cause in the one place every stage scene and the title flash load their
  pictures, for every story and channel, rather than finding flashes in a finished video afterwards. It follows
  Remotion's own rule for a new frame (release once the change is drawn), and it costs nothing: a frame waits only until
  its pictures are decoded, which it had to wait for anyway for the frame to be right.
-  **Its money.** None: no paid call, no migration, no setting.

## SW-144: A map shot with nobody on it is the narrator's to present

Date: 2026-12-21. Status: in code (KI-891, MAP-3); LIVE at `6b1d197` (deployed 2026-12-22 00:03 UTC while nothing
rendered; logs clean). Reversible: the code.

-  **What happened.** In story 1's ninth render SH083, the countryside map, showed only its pin at Arninge: MAP-2
  (KI-864) had left the jogger off the map, and the narrator stayed small in his corner. The look judge scored it 3,
  "EMPTY: no one is acting on the map". The pin counts as something of the story, so the shot was not one left empty
  (KI-799), the case where he steps in large to present it. Before the video, the staging rules had sent SH083 and
  SH087 back for the people rule in both rounds, and the scene builder left both with nobody again: paid answers that
  could not change anything.
-  **What is decided.** A map shot with nobody on it is the narrator's to present, as a shot left empty is: the scene
  builder names the shots it shows on a map, the narrator plans his large presenter beat over each with nobody on it
  (the same beat, size and side as KI-799's, the approved presenter mode of NARR-2), and its row says so. The people
  rule on a map shot is left out of both re-staging rounds, with a progress note; the final staging check still passes
  it where he presents it.
-  **Why this way round.** An explainer's map is shown by its presenter, as a weather map is; people on it read as
  giants over its towns (MAP-2). Re-staging cannot put anyone on a map, so asking again only spends. The rule is
  general: any story's map, any channel with a narrator. A channel without presenter modes gets the row note and no
  beat, as before.
-  **Its money.** Less: no paid call added, and the batch answers for map shots' people rule are no longer asked for
  (two shots in each of two rounds on story 1). No migration, no setting.

## SW-145: Where no room is left beside the large objects, people stand in front of them, not in each other

Date: 2026-12-21. Status: in code (KI-892, SQUEEZE-1); LIVE at `6b1d197` (deployed 2026-12-22 00:03 UTC while nothing
rendered; logs clean). Reversible: the code.

-  **What happened.** In story 1's tenth render the staging rules found two people over each other in three shots before
  the video (up to 40%, 43% and 75% of the narrower drawing), and one was still over after a paid re-staging. The
  spacing has a gap that leads there: people keep off the middle of each large object (a helicopter, a bus), squeezed to
  MOST_OVERLAP (35%) at worst, and where even that leaves no room it moves no one, so they stay wherever the
  choreographer put them, in each other if that is where they were. On 3,000 random crowded stagings that left two
  people more than 35% over each other in 415, though in all 415 there was room in front of the large objects.
-  **What is decided.** Only where nothing else has room (every way the builder already tries, in the order it tries
  them) and two people stand in each other, the spacing stands them in front of the large objects instead: clear of
  their very middles (the middle quarter) first, then of none of them, within the overlap rule or squeezed the same way,
  left to right as they stood, and the scene's row says so. Where there is room beside the large objects, nothing
  changes: story 1 on the simulation is unchanged in every scene.
-  **Why this way round.** Someone standing in front of a vehicle reads as nearer the camera, which a cut-out cartoon
  shows all the time; two people drawn in each other read as one muddle, the owner's main complaint. Asking the
  choreographer again costs a paid answer and need not help. The rule is general: any story, any set with a large
  object, any channel.
-  **Its money.** None added; fewer shots sent back to the choreographer for the apart rule. No migration, no setting.

## SW-146: An image service with no credit left stops the render; Retry carries on

Date: 2026-12-21. Status: in code (KI-893, CREDIT-1); LIVE at `6b1d197` (deployed 2026-12-22 00:03 UTC while nothing
rendered; logs clean). Reversible: the code.

-  **What happened.** Story 1's eighth render finished with 19 drawings missing: Runware had run out of money
  mid-render, and the render went on to the video without them. Its answer came as `concurrentRequestLimitExceeded`
  ("Insufficient available balance…"), which the Runware provider did not read as out of credit; even its plain
  out-of-credit answer kept the HTTP status (400), while the render stops only on status 402. And the redraw steps took
  any provider failure as a failed redraw.
-  **What is decided.** Out of credit is one failure, whatever its code and status: the Runware provider reports a
  credit or balance code, the balance words in the message, or HTTP 402 as status 402, not retried (`outOfCredit` names
  it for every provider). Every step of a render that draws stops on it, with "add credit, then press Retry on this
  render"; Retry carries on from where it stopped, keeping what is drawn. A picture refused for any other reason still
  fails on its own, as before (KI-876: a render never stops for one picture).
-  **Why this way round.** Once the account is empty every later picture fails too, so carrying on only buys the rest of
  the render (its staging, judging and video) for a result with gaps. Stopping costs nothing: the owner adds credit and
  presses Retry, and the render goes on from its saved steps. Out-of-credit is a fact of the account, not of one
  picture, so it is the one provider failure that stops the render.
-  **Not done.** Reading the balance before a render starts (Runware's account details are a free read): a render with a
  kept cast may need no new picture at all, so a low balance would only be a note, and the stop above already covers the
  case. The voice already stops on its 402 (`modules/voice`).
-  **Its money.** None added; a render no longer pays for its video with pictures missing. No migration, no setting.

## SW-147: What we took from the "pipeline cards": two coded checks at once, five more in order

Date: 2026-12-23. Status: LINT-1 (KI-898) and DIGEST-1 (KI-899) LIVE at `288a747` (deployed 2026-12-23 10:59 UTC
while nothing rendered; logs clean). Reversible: the code.

-  **What happened.** The owner sent eight cards describing someone else's video pipeline ("one of those twitter
  larpers but I'm sure they leaked some gold"). They were read against the code as 106 separate ideas, each by one
  reader and then by a second who checked the first against the code: 45 we already do in full, 48 in part, 12 not at
  all, 1 does not apply to a drawn cartoon. Seven of the first readers' verdicts were changed by the second.
-  **What is decided.** Build what is free and general, in this order. Now: (1) the presenter's parts are read by the
  same coded house-voice checks as a story's narration (LINT-1, KI-898); (2) the Judge's digest is never cut silently
  (DIGEST-1, KI-899). Next, each with its own entry when built: a story's drawings are its own (KI-895), a story keeps
  its staging between renders (KI-896), every finished story file is decoded and checked for flash and blank frames
  (KI-897). After those: a coded check that what the narration names is on screen on its word; saving all five of the
  look judge's marks and reading the stored scores of renders 5 to 10 before any paid calibration.
-  **LINT-1: warnings only.** A house-voice finding in the presenter's parts never starts a repair and never stops
  approval: the phrase lists are heuristics, a repair is a paid call, and a rewrite can cost more than the phrase did.
  It is reported, and a repair that already runs for a real problem is told it for the parts it mends. The banned
  bridges are the same list the writer's prompt is built from, so the prompt and the check cannot drift apart.
-  **DIGEST-1: lose passes, not faults.** Raising the bound or judging in parts would change what a paid call costs or
  add one, so neither is done. Within the bound, a listing that does not fit drops its clean lines first and says how
  many; the cut is recorded with the judgement and shown in the activity log. The per-story gates still judge a cut
  text (the episode gates refuse to): refusing would change the verdict logic, and a fault-first digest is the smaller
  step.
-  **Not done, on purpose.** "No pass, no render" (the cards' hard gate) contradicts the owner's rule to fix within a
  render and never fail out. Anything that needs a new paid call stays off until it is measured and the owner says
  yes: hearing the narration back (speech to text, cents a story), three versions of an opening, the look judge's
  one-off calibration (about US$1.5 to 3), a market scan. A second language is a design note only: no writing prompt
  carries an output language and every path refuses a non-master language today.
-  **Its money.** None added by either change. No migration, no setting.

## SW-148: Each story keeps its own drawings (KEYGUARD-1)

Date: 2026-12-23. Status: LIVE at `288a747` (deployed 2026-12-23 10:59 UTC while nothing rendered; logs clean)
(KI-895). Reversible: `ANIMATION_KEY_GUARD=off`.

-  **What happened.** The pipeline-cards review (SW-147) read how a render finds a drawing: by its key alone, in one
  library per channel. A second story asking for "the-judge", "police-car" or "office" would be handed story 1's, with
  nothing said, and a failed check on it would repaint story 1's drawing. Nothing has gone wrong yet only because story
  1 is the one story that has rendered, and the owner is about to start story 2.
-  **What is decided.** A story made from here on files every drawing under a key that ends in the story's own tag, and
  sees, uses, re-checks and repaints only the rows under that tag. A story made before the tags keeps its plain keys for
  good: story 1 draws nothing again, and the only change for it is that it no longer sees rows that carry another
  story's tag. The channel's presenter and the channel's own sets stay the channel's.
-  **Nothing is shared between stories in version 1.** The cards call for a shared asset library, and a generic office
  could serve two stories. But which drawings are safe to share is a judgement (a Swedish courtroom of 2009 is not a
  Dutch one of 1637), and a wrong share is exactly the fault this change removes. A new story draws its own; that is
  what the per-story figure the owner already has assumes (new people, props and places, about US$15 of a first render).
  Sharing by an explicit list is a later decision of its own.
-  **An old story is told by what it left behind, not by a date.** A render decides from the story's kept cast plan (it
  carries a mark once the story's keys are its own) and from the last three finished renders' reports (the `cast-keys`
  line). Its own keys once, its own keys always: that wins over every sign of an old story, so a story can never fall
  back to plain keys and meet another story's rows. A story with a kept plan and no mark, or a finished render and no
  record, is from before the tags. A story with neither is new.
-  **One place turns a key into a story's own.** `stage/story-keys.ts`. The cast plan, the people, places and things
  code derives, every staging answer (also one read back after a restart, from the batch service or in a fixes round), a
  place's other pictures, the estimate and the render's last stop before the library all go through it. The alternative,
  a story column on every library table, needs a migration and a change to every query for the same effect.
-  **The switch.** `ANIMATION_KEY_GUARD`, default on at the API. Built without it (every test that builds the stage
  itself) the render is as before. Off is for an emergency only: a story whose plan was derived and that filed under its
  tag would read as an old story after three finished renders with it off.
-  **Known limits.** Story 1's real 107-scene render was not run to prove it unchanged (it costs money); the proof is a
  scripted story through the real job, where the scenes are equal to the letter, no AI call is added and nothing is
  drawn. A kept plan that cannot be read counts as none. A plain key that happens to end like a tag would read as tagged
  (none exists). A fixes round and a batch answer with the switch on are proven by unit tests only.
-  **Its money.** No new kind of call and none for story 1. A new story now draws pictures it might otherwise have taken
  from another story's rows: by design. One more database read per render (its last three reports). No migration.

## SW-149: Every finished story file is decoded and checked for flash and blank frames (FILECHECK-1)

Date: 2026-12-23. Status: LIVE at `288a747` (deployed 2026-12-23 10:59 UTC while nothing rendered; logs clean)
(KI-897). Reversible: the code (no setting).

-  **What happened.** The owner saw a flicker in render 7 (5:18) and in render 9 (around 3:20 and 5:00), "and a few
  other times as well". Two causes were found by hand and fixed where they arose (KI-761, KI-890). Nothing in the system
  ever looked at the finished file's frames, so the next cause would again reach the owner first.
-  **What is decided.** After the probe, ffmpeg decodes the finished file once on a small copy and code reads every
  frame against the plan: a short run of frames unlike both neighbours inside a shot, a wrong first frame at a planned
  cut, and a frame that is mostly one flat colour where its shot is not. `flash` and `blank` are counted checks; black
  or frozen picture, silence and peaks, and whether the scan ran are information.
-  **Why flash and blank are counted.** They are the render's own fault, the viewer sees them, and the owner named them
  twice. A render with one is held for the owner, and the Judge says which shots and that the cure is to render again,
  without a paid call. The cost of being wrong is a hold on a clean render, so the rules were set against real files
  first: they reproduce the prototype frame for frame on four local renders, and on two files they had not seen they
  marked nothing in one and one real fault in the other.
-  **It can never fail a render.** The owner's rule: fix within the render, never fail out. A scan that fails, runs out
  of time or decodes a different number of frames than planned turns one information line not ok and leaves the counted
  checks out rather than guess which shot a frame belongs to.
-  **What is excused.** What the plan itself asks for: fades and dips, the title flash, clip shots, and the narrator's
  edges where his plan calls a cut. The design excused every narrator edge; the review narrowed it, because that excused
  a real wrong first frame in render 4 (frame 10,929). The narrow rule gives the prototype's 23 runs on that render.
-  **Step two is not built.** Rendering only the affected chunk again inside the same render would be the fix within the
  render. It changes what a render does on its own and can cost render time, so it waits for the owner's yes.
-  **Proven so far, and not.** The scan was built and measured on ffmpeg 6.1; production's is 5.1.9. The release
  self-test's `file scan` check (`8d61e0b`) runs the same scan on the image's own ffmpeg at every deploy, on a 9-second
  test file, and logs pass or FAIL: it passed on production's ffmpeg 5.1.9 at the deploy of 2026-12-23 11:05 UTC
  (`8d61e0b`): 270 frames read, each one-frame flash found on its frame (30, 135, 240), the fades' black frames at 0,
  75, 194. A real render's `file-scan` line is still to be read. The thresholds come from one story in one look; a test
  (`frame-scan.calibrate.int.test.ts`) re-measures them on any file. A narrator punch has never been rendered.
-  **Its money.** None. About 1 to 3 minutes more per story, bounded by the video's own length (at least two minutes).
  No setting, no migration.

## SW-150: The camera is re-framed to keep faces and hands above the captions (CAPFACE-1)

Date: 2026-12-23. Status: LIVE at `288a747` (deployed 2026-12-23 10:59 UTC while nothing rendered; logs clean)
(KI-894). Reversible: the code.

-  **What happened.** KI-739 moved props out from under the burned captions and left people to the choreographer; story
  1's tenth render still had two shots with faces under the words. Three designs were judged against each other on a
  constructed reproduction and a stress generator: move the people, move the captions, or move the camera.
-  **What is decided.** Move the camera. Moving people breaks what the build has already settled about who stands where
  from shot to shot; moving or hiding the captions is a change of the approved look and needs the owner. For a shot with
  a face or hands under the band the camera looks down first, then goes closer, then wider, and nobody is moved.
-  **Kept only where it is plainly better.** The shot is finished both ways and the re-framing stays only where fewer
  faces or hands are under the words and the cut into the shot is no worse (no new jump, wobble, pace fault or whip). A
  tie keeps the shot as it was. The independent review added the whip test and corrected three notes that said things
  the camera had not done.
-  **What it costs elsewhere, and what comes next.** In 2,100 stress stories 4 shots gained a person shrinking away or
  popping up: once a shot is clear, the step that lets a person with no way off stay to the end of the shot will not put
  them back under the captions. The owner has called people blinking away the worse fault, so the next change makes the
  pass give way wherever it would cost one. It is deployed now because the net is large (shots with a face under the
  words 63 to 5 in the stress stories), story 1 as staged offline is untouched, and the continuity check reports the
  flag if it ever happens.
-  **Its money.** None. Build time up by nothing measurable on plain stories and 4% to 8% on rich ones. No setting, no
  migration.

## SW-151: A story's staging is kept between renders, first as a report only (STAGEKEEP-1)

Date: 2026-12-23. Status: LIVE at `2396f11` (deployed 2026-12-24 04:35 UTC while nothing rendered; logs clean)
(KI-896); not yet run through a real render. Reversible: `ANIMATION_KEEP_STAGING=off`.

-  **What happened.** The owner on story 1's eighth render: "the cast and crew should not have to be re made between
  renders". KEEP-1 (SW-139) keeps the cast. The choreographer's answers were kept only inside one job, so renders 9 and
  10 staged all 107 scenes anew: a fault the owner did not have in one render can appear in the next with no change of
  theirs, the staging is paid for again, and the look judge cannot be measured against itself while the staging moves
  under it (KI-900).
-  **What is decided.** At the end of a real render what each shot's staging settled on is written to the story's
  storage, with what it was made from: what the choreographer is told for every shot, the shot's own brief, and the plan
  entries, place, added people and poses its scene uses. A later render may take a shot whose every one of those is
  unchanged, from the file the story's last finished render wrote, and ask the choreographer only about the rest.
-  **It ships as a report, and that is the default.** `ANIMATION_KEEP_STAGING` is `off`, `report` or `on`. In `report` a
  render reads the kept file, says how many shots it would take and why not the others, stages every shot exactly as
  before, and writes the file at its end. It was measured against the commit before it through the real job: the same
  requests in the same order, the same batches, steps, scenes and costs, also with storage refusing every read and
  write. Taking shots (`on`) is built and tested and is switched on by a later code change, after one real render's
  report has been read and the open points in KI-896 are settled, at a moment when nothing renders.
-  **Why not straight to `on`.** A staging taken wrongly is a fault the owner sees and nobody asked for; a report that
  is wrong costs nothing. The two adversarial reviews each found a case the build had wrong in `on` only (a note for
  every scene told to one shot; calls rewritten with nothing taken) and none that changes a render in `report`.
-  **What always stages again.** A shot a "Fix this" note names; every shot where the note is for the whole story, where
  fresh staging is asked for, or where what every shot is told changed (a prompt, the model, the title); a shot whose
  storyboard line, plan entry, place, added people or poses changed; everything where the kept file is not from the
  story's last finished render or cannot be read. An unreadable file is said as that, with a log line, and never as a
  story with nothing kept.
-  **It can never fail or change a render.** The owner's rule: fix within the render, never fail out. Every read, the
  take and the write are caught; a failure means every shot is staged as before and the report says why. Never on a
  channel's sample, never with a mock provider.
-  **What a shot's key leaves out, on purpose.** A call's section label and its neighbouring shots, plan entries the
  scene does not use, pose lists beyond the poses used, and the words of a plan entry whose drawing the library already
  holds: a change to one of these alone does not stage a kept shot again. Keys are the story's own (SW-148).
-  **What the cross-review changed.** Four reviewers read the three changes of this batch together, each finding
  attacked by a second. Nothing changes a render in `report`. Fixed before shipping: the end-of-render note sat under a
  staging step, so the dashboard's percentage fell back for a moment at the very end (it is now said under `store`, and
  says it is a report); a scene staged around a place the render could not draw was kept as the shot's own (it is now
  never taken); a named render's unreadable copy was said as a render with nothing kept. Left for `on`, in KI-896: a
  carried-on job writes its saved answers under today's keys, the director's read of a replaced scene is carried onto
  the new one, and the net swallows a provider's passing failure. The file format number goes up when `on` ships, so no
  report-mode file is ever taken.
-  **Its money.** In `report`: no paid call more or fewer; one storage read and one database read at the start, two
  small files written at the end. In `on` a render pays the choreographer only for the shots it stages; how much that
  saves is not claimed until a real render has been read. No migration; two settings, `ANIMATION_KEEP_STAGING` (default
  `report`) and `ANIMATION_KEEP_STAGING_FROM` (optional: a named render's copy, read by that
  render's own story only and only if that render finished, SW-159).

## SW-152: "Said and shown" is read in every story render, as information (SHOWN-1)

Date: 2026-12-23. Status: LIVE at `2396f11` (deployed 2026-12-24 04:35 UTC while nothing rendered; logs clean)
(KI-901); not yet run through a real render. Reversible: the code.

-  **What happened.** The owner on render 7: "billion" said with no cash shown. SHOWN-1's check (a thing the words name,
  and the cast has a drawing for, is in the picture on its word) was built and reviewed and called by nothing.
-  **What is decided.** Every story render reads it: one information check `shown` and a note on each flagged scene, on
  the scenes as rendered, and one progress line with the first staging's figure to hold them against. It is never
  counted: not in the render's pass mark, not in the Judge's facts or pre-check, not in delivery or cost. A channel's
  sample has no such check. A fault inside it gives no check and one log line, a progress note that cannot be written
  is caught, and the render goes on.
-  **The Judge does not read it yet.** The Judge's digest lists every information check and every scene's notes, so the
  first wiring listed `shown` too. The cross-review named that as the one request to a paid model this batch changed on
  the default path, and about one flag in three was not a fault when a reviewer read story 1's frames. So the check line
  and the `shown:` notes are left out of the digest (`JUDGE_UNREAD_CHECKS`): the Judge reads, to the byte, the digest of
  the same render without the check. They go in once a real render's flags have been read.
-  **Its fix stays off.** Sending flagged shots back to the choreographer with what is missing is built (`shownRestage`,
  no environment variable) and off. On, it adds at most one staging call a render and a drawing with its picture check
  for each thing staged for the first time (about US$0.4 a render), and nothing yet proves a re-staged shot is no worse.
  It waits for one real render's flags to be read and for the owner's yes.
-  **Its limits.** It sees only things the cast has a drawing for (story 1 offline: 10 or 11 of 107 scenes flagged; a
  reviewer reading frames judged about two in three of the flags real): a thing with no drawing of its own stays the art
  director's and the look judge's.
-  **Its money.** None with the fix off: measured through the real job, with the check taken out and with it wired, the
  scenes, the requests and the cost are the same. No setting, no migration.

## SW-153: The captions re-framing gives way wherever it would cost someone popping in or out (CAPFACE-2)

Date: 2026-12-23. Status: LIVE at `2396f11` (deployed 2026-12-24 04:35 UTC while nothing rendered; logs clean)
(KI-894); not yet run through a real render. Reversible: the code.

-  **What happened.** CAPFACE-1 (SW-150) cleared faces from under the captions and, in 4 shots of 2,100 stress stories,
  cost a person shrinking away or popping up. The owner has called people blinking away the worse fault.
-  **What is decided.** The whole story is guarded, not the shot. The story is built; where the pass kept a re-framing
  and someone pops, the story is built again with the pass off and the two are compared, as built and in every way the
  narrator's plan can play a shot. Where the pass adds a pop, its re-framing gives way, and the result is compared again
  before it is returned.
-  **Narrow first.** The re-framing gives way first in the re-framed shots of the place where the pop is, then in every
  re-framed shot of the place, at most twice; failing that the story is built with no re-framing. Giving way everywhere
  at once would throw away re-framings that cost nothing; every build is compared before it is returned, so the narrow
  rule cannot let a pop through.
-  **The review found the hole.** The first build compared only the story as built. The narrator's plan can play a shot
  another way (stepped aside, or staying on), and 5 of 4,800 new-seed stories had a pop only there. The guard now reads
  every play of both builds; after that, 9,600 stress stories have no pop the story without the pass lacks.
-  **What it gives back.** A shot given way is as it was without the pass, so a face can be under the words there again:
  moments under the captions in the ten runs 17,347 before the pass, 4,984 with CAPFACE-1, 5,086 with the guard. The
  smaller fault, by the owner's own ranking.
-  **What it guarantees, exactly.** No more people popping up or shrinking away than without the pass, in the story as
  built and as the narrator may play each shot, per build. Other kinds of continuity flag and the assembled render are
  measured (never more frequent in 12,986 stories), not guaranteed. Where the pop is in a shot the pass did not
  re-frame, every re-framing of that place gives way at once (15 of 21 in one seeded story of 107 shots), and each such
  shot's note says that which of them would have cost the person is not known.
-  **Its money and its time.** No paid call, no setting, no migration. Time: where the pass keeps no re-framing in a
  story, or nobody pops in it, nothing more is built; otherwise the whole story is built a second time, and a third or
  fourth where the pass gives way, on every scene build of the render. The first measure (1.06 to 1.11 times) was on
  stories of 2 to 4 shots; the cross-review measured stories of 107 shots, where the second build ran in 26 of 28 and a
  build took 1.7 to 2.3 times as long. A render can be minutes longer and none fails for it; story 1 as staged offline
  keeps no re-framing and is built once. The first real render's step timings will show the real figure; skipping the
  guard in the two builds that only ask what cannot be shown is the cheap reduction if it is wanted.

## SW-154: The look check says which scenes are broken and which are only short of the bar (LOOK tiers)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-900). Reversible: the code.

-  **What happened.** Say What?'s look check has been red on every render: its bar is 8 (SW-050), the mean score is
  about 5, and 106 or 107 of 107 scenes are under the bar each time (KI-900). Its list mixed about eight scenes where
  a thing the brief asks for is missing with a hundred a point or two short, so neither the owner nor the Judge could
  tell which scenes to look at.
-  **What is decided.** What is said changes; what passes does not. A scene under the bar whose lowest mark is 3 or
  lower is called broken, the others short of the bar. The check's line names the broken scenes with the mark that set
  each score and counts the rest; the Judge's digest and its pre-check say the broken ones apart and first. Of the
  pre-check's fixes, those of scenes only short of the bar are now the last, so its cap of 20 drops them before a
  broken scene's, a missing set's, a level rule's or a file fault's (before, a hundred of them filled the cap ahead of
  those). The render's report and a sample's page say the split.
-  **Why 3.** On render 10 the eight scenes at 3 or lower were all lowest on 'on brief', and nearly all name a thing
  the brief asks for that is not in the picture. The lowest bar a channel may set is 4, so a broken scene is under
  every bar. It is one number in code (`LOOK_BROKEN_MAX`), not a setting: it changes what is said, never what passes.
  It is a reading of one story's renders, not a calibration.
-  **All five marks are kept.** The score was always the lowest of five marks, but the fifth (physics: nothing floats,
  nothing is in two places) was not saved, so a score it set could not be explained. It is saved from now on; an older
  report reads as before, and a score none of its four marks reaches is put down to physics.
-  **What it does not do.** The check is still red whenever a scene is under the bar, so on Say What? it stays red
  until the bar or the flag changes: the owner's choice (asked: flag only the broken scenes, keep 8 as a goal). The
  judge is not measured against itself here (a scene's score moved 1.8 points on average between renders that staged
  it afresh): that waits for a story whose staging is kept between renders (KI-896), or a one-off paid calibration the
  owner starts. No real render has shown the new lines yet.
-  **Its money.** No paid call, no setting, no migration, no look change. The Judge's digest is six characters longer
  for each broken scene.

## SW-155: A write must come from the studio's own page, and wrong passwords are counted (KI-917 to KI-921)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-917, KI-918, KI-920, KI-921). Reversible: the
code.

-  **What happened.** With `STUDIO_AUTH=legacy` one shared password guards an app that can start paid work. The sweep's
  audit read three gaps from the code, none seen used on production. A browser attaches that password by itself to a
  form posted from any other site, so a write needed nothing that only the studio could give. Wrong passwords were not
  counted. And `/api/health`, which must answer without a password for the deploy health check, gave every caller the
  build, the providers in use and what had failed at start-up.
-  **What is decided.** A request that is not GET, HEAD or OPTIONS must carry the header `x-studio-action: 1` and must
  not be marked `sec-fetch-site: cross-site`; with the right password alone it is answered 403, "This request did not
  come from the studio page. Reload the page and try again." (`REQUIRE_STUDIO_ACTION` in `apps/api/src/auth.ts`). The
  studio's page sends the header on every write. Wrong passwords are counted per client address and for all addresses
  together (`failedSignIns`): after 20 from one address, or 300 in all, within 5 minutes, the next password from there
  is not compared at all and is answered 401 with `Retry-After`. `/api/health` tells a request without the password
  `status` alone: "ok" with 200, or "degraded" with 503 when the database cannot be reached; the full report needs the
  password (with accounts: an owner or a producer).
-  **Why a header and not a token.** No route is called by anything but the studio's own page, and a form on another
  site cannot set a header. It is also the rule accounts mode already had (`apps/api/src/studio-auth.ts`), so the two
  ways of signing in now ask the same of a write.
-  **Why the address is `X-Real-IP`.** The count must be kept under an address the client cannot choose. Behind the
  platform's edge that is `X-Real-IP`; with no such header (local runs, tests) it is the socket's own address. It is
  never `req.ip`: with `trustProxy` that is the first entry of `X-Forwarded-For`, which the client writes, so a guesser
  could give every guess an address of its own (`clientAddress`). Should a platform ever pass a client's own
  `X-Real-IP` through, the limit for all addresses together still holds.
-  **Why 401 and never 429, and the known browser.** A browser shown any status but 401 keeps the password it holds, so
  one mistyped password would have shut the owner's own browser out for good. A refused address therefore gets the same
  401 and challenge as a wrong password, with `Retry-After`. A browser that has signed in with the right password is
  handed a signed cookie (`studio_known`, 30 days); while it holds, that browser's password is always compared, so
  guesses made from the owner's own network never keep the owner out. The cookie grants nothing by itself: the password
  is still needed.
-  **What it does not do.** The counts are kept in one process's memory: a restart forgets them, and two processes
  count apart. The cookie's secret was kept there too when this was decided, so every pass died at a restart; SW-180
  signs it from a secret the server keeps. Accounts mode keeps its own guard (`loginGuard`, keyed on `req.ip`). With no
  `TOKEN_ENCRYPTION_KEY` the stored channel sign-in is still sealed with a key derived from the dashboard password
  (KI-950). A script that writes to the API must now send the header, and a tab opened before the deploy must be
  reloaded once before its music upload is accepted. `/api/health` stays a public path. Also in this batch, not a
  decision of its own (KI-921): in production the app tells a browser to keep to HTTPS for a year, and an uncaught
  exception now releases the process's jobs before it exits.
-  **Its money.** None. No paid call, no setting, no migration.

## SW-156: The pages say what an episode is expected to cost, not what its cap is (KI-934, KI-909)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-934, KI-909). Reversible: the code.

-  **What happened.** The sweep's cost audit put the pilot's first story beside the figures the pages show. The
  storyboard that was used cost US$3.37 and a first render US$11 to US$19 for about 100 shots. The pages added up the
  Autopilot's own step estimates, which hold US$1 each for the storyboard and the render until a step has an estimate
  of its own, so a card said a story costs about US$15 when a new one costs US$25 to US$35. The expected total of a
  running episode also held each story's remaining steps to what its share had left, which made the stories to come
  read as half of what they cost. And an estimate above the budget was followed by "costs at most" the budget.
-  **What is decided.** The shown figures use what was measured: `TYPICAL_STORYBOARD_USD` 3.4 and `TYPICAL_RENDER_USD`
  15 (`modules/judge/src/progress/loader.ts`), which makes a story's seven steps US$30.95 (`STORY_ESTIMATE_USD`). The
  expected total is no longer held to a story's share and may be more than the episode's budget (`expectedTotalUsdOf`,
  `expectedBeforeStartUsd` in `apps/api/src/episode-views.ts`). Where it is, the bar says so: "the budget is $66 (…):
  it stops and asks you there", never "costs at most" (`barWords`). "Make the rest" asks first, says what the first
  story cost and what the rest is expected to cost, and where the budget is short names the budget that is enough
  (`makeRestMoney`, KI-909). A budget hold that follows names that same figure, and the tap says what it starts at once
  and what then runs by itself (SW-177, KI-942).
-  **Why the estimate may pass the budget.** The budget is where an episode stops and asks, not what it costs: a story
  over its share stops, the owner gives it more and it goes on. A total held to the budget told the owner the one thing
  the budget cannot tell.
-  **What it does not do.** No cap, share or budget check is changed, and no check reads the new figures: a story still
  stops at its share and asks (KI-620). The figures come from one story at today's engine and are to be measured again;
  they are averages, and a first render has cost from US$11 to US$19.
-  **Its money.** None: shown figures only.

## SW-157: An account's refusal stops the research and says so; web text is never instruction (KI-924, KI-928)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-924, KI-928). Reversible: the code.

-  **What happened.** Read from code by the sweep's audit, not seen on production. When the research provider refused a
  batch of addresses with an error that is not retried, every address of the batch was marked as not retrievable; with
  fewer than five documents the research then ended as too little evidence, and the Director replaces a story whose
  evidence is thin. An account out of credit would so have looked like a run of weak stories. Separately, a fetched
  page went into the reader's prompt with no rule that it is material, and a page could close the tag that fences it.
-  **What is decided.** A refusal that is about the account (a 401, or a plan limit: 402, 432, 433) fails the research
  job for good, is not tried again, and reaches the owner in plain words: "The research of {story} could not run: the
  research service’s plan or credit is used up. Top it up, then try its research again." (`accountRefusal`,
  `providerFailure` in `modules/research/src/failure.ts`; `packages/core/src/episode-hold.ts`). A refusal that is about
  what was asked does not: one refused search is skipped, and a refused batch is asked again one address at a time, so
  only the addresses still refused count as not retrievable. The job fails only where every one of several is refused,
  or the only one before any call has answered. Web text is fenced and named: in the prompt's copy a `<` before a
  document or quote tag becomes `‹`, and the reader and the triage are told the text is untrusted material whose
  instructions are never followed (`modules/research/src/text.ts`, `prompts.ts`).
-  **Why an account's refusal is not retried.** Until the owner tops the account up it answers the same each time.
  Tried again and then recorded as missing sources, it turned the account's state into a judgement on the story.
-  **Why the research prompt version stays.** Readings are cached per document under `research-v1`. A new version would
  pay for every reading again to add one sentence that changes no reading already made.
-  **What it does not do.** That 432 and 433 are this provider's plan-limit codes is not confirmed (offline). The fence
  is a mitigation: the guard that stays is the check of every quote against the stored text. Modules further on that
  put a dossier's quotes into their own prompts are not changed.
-  **Its money.** No new kind of paid call. Whether the provider bills a refused request, and so what asking a refused
  batch again address by address costs, was not checked.

## SW-158: A story is modern or a period piece by what its dated subjects say (KI-929)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-929). Reversible: the code (not the
storyboards planned since).

-  **What happened.** Which style anchors a story is drawn with, the channel's or its modern pair (SW-043), hung on a
  year written in four digits somewhere in free text. A story whose subjects say "the nineteen nineties" or "present
  day" had no year; and the first fix in this sweep let a single "present day" subject turn a period story modern
  ("Ancient Rome, 44 BC" eight times and "present day, Rome" once). Read from code and from a probe, not seen on
  production.
-  **What is decided.** `storyYear` (`packages/core/src/contracts/channel.ts`) reads a four-digit year, a decade in
  words or as "'90s", and a century; ages ("in their seventies and eighties") are not decades. `periodOf`
  (`modules/animation/src/stage/direction.ts`) takes the era most subjects name if it says when or names an age. Only
  when the most named era names just a place are the dated eras weighed by how many subjects name them, modern against
  period, and a tie stays period. The storyboard is asked for a subject's era as a year or a decade before the place;
  its prompt version is `storyboard-1.0-2026-12-24.1`.
-  **Why the most named era stands.** A period piece often closes on one scene of today (a museum, a ruin). What most
  of its subjects say is what the story is; one dated subject is a visit.
-  **What it does not do.** A named era with no year or decade ("Victorian", "the Cold War") still reads as no year. No
  story's storyboard is planned again for this; a story already approved keeps the eras it has, and by the sweep's
  notes a story whose next render reads as modern where the last did not would start that render's saved steps afresh,
  so the eras of a story in production are to be read before the deploy.
-  **Its money.** The prompt version changes, so a storyboard job that is part-way at the deploy does its steps again,
  at their price. Nothing else.

## SW-159: Kept staging, format 2: nothing flagged or asked with other words is kept (KI-896; updates SW-151)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-896); `on` is still not ready. Reversible:
the code.

-  **What happened.** The sweep's audit read the kept staging (SW-151) for what `on` would do, since `report` changes
  nothing a render does. Under `on` a job carried on after a restart would have filed its saved answers under today's
  words, not the ones they were asked with, and every later render of the story would have taken them. A shot the
  render itself had flagged was kept and so staged the same way for good. `ANIMATION_KEEP_STAGING_FROM`, one setting
  for every story, made every other story stage all its shots. Four steps could throw into the render. A second reading
  of the fix found nothing of high severity, found report mode safe, and found five smaller faults under `on`; they are
  fixed too.
-  **What is decided.** The format is version 2 (`STAGE_KEEP_VERSION`), and a file of version 1 is said as "the kept
  staging is of an older format: all staged" and never taken, so nothing written before this is ever used. A take notes
  what the choreographer was told when it was decided; where a carried-on job did not note it, or it changed between
  attempts, nothing is written and the story's kept staging is left as it was (`keptWriteStop`). A shot that still
  breaks a staging rule, or whose scene the look check scored broken (3 or lower, SW-154), is not kept (`flaggedWhy`).
  What counts against a staging is what the render itself counts (`stagingFaults`): not the people rule of a map shot
  or of a scene the narrator presents, which no new staging could clear. A taken shot that lost what it showed and
  could not be staged afresh is not written back (`KEPT_SHORT`). A scene staged again is kept with no director's read,
  and a kept scene read again is kept with the new read (`settledFirst`). A named render is read by its own story only,
  and only if it finished (`namedRenderOf`). A fault in applying a take lets go of all of it and stages every shot
  (`keptSafe`, `dropKept`), and the net throws a provider's passing failure for the job's retry while an attempt is
  left (`netFailureThrown`).
-  **Why the version goes up now.** Files written in report mode under format 1 were kept by none of these rules. A new
  number is the one way to be sure that none of them is taken on the day `on` is switched on.
-  **What it does not do.** It does not make `on` ready. The wiring in `stage/job.ts` is run by no test at the level of
  the job (reverting only the calls there fails none). Two of the audit's points are untouched: a re-render that
  follows a note still stages every shot, and a take saved under `on` is carried on after the switch is turned off. One
  is done in part: after a storyboard change the count in `report` reads low. Inputs that change and change back over
  three attempts pass the write check. In `report` the count of what would be kept is now lower by the flagged shots,
  and the first render of each story after the deploy would keep 0.
-  **Its money.** None in `report` or `off`. Under `on`, against `on` as it was, more: staging the flagged shots,
  staging everything after a stopped write or the version change, a director's read of scenes staged again, and one net
  call asked again on a retry. Less: the map shots and narrator-presented scenes that were staged again at every
  render, and the second read of a kept scene.

## SW-160: A run of an external program has a deadline, and one that is stopped is killed outright (KI-933)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-933). Reversible: the code.

-  **What happened.** No run of ffmpeg or ffprobe had a time limit, in the render package or in the episode's assembly.
  One that hung (a stalled read, a filter that never ends) would have held its job for ever: "running", with nothing to
  retry. Read from code by the sweep's audit, not seen on production. A second reading of the first fix showed that a
  deadline which only asks a process to end is not enough: a process that does not listen was still alive after its
  caller had been told it was gone, holding the processor and its files.
-  **What is decided.** A run ends at a deadline, and a process stopped by its deadline or by its caller is killed
  outright (SIGKILL). In code this holds for the episode's assembly and final check and for the render package, and
  since a later fix (KI-939) for the two runs in `modules/animation` that now go through the render package's own
  runner. In the assembly and the final check a run gets six times the length of what it reads, never under 30 minutes,
  and 2 hours where nobody knows the length (`runTimeoutMs`, `RUN_TIMEOUT_MS` in `modules/episode-media/src/tools.ts`;
  `masterRuns` in `qa.ts`). In the render package a mix is sized the same way by its length (`mixTimeoutMs`), a mux
  gets 60 minutes, a probe 10 minutes, and a run nobody sized a backstop of 6 hours (`MUX_TIMEOUT_MS`,
  `PROBE_TIMEOUT_MS`, `RUN_BACKSTOP_MS` in `packages/render/src/mix.ts`). A run stopped by its deadline fails like any
  failed run, so its job is retried as before, and every failure at a deadline names the step and no program ("Burning
  in the captions took more than 6 hours and was stopped.", "Mixing the sound took more than 48 minutes and was
  stopped.").
-  **Why six times the length.** Audio is measured and mixed many times faster than it plays, and a mux or a probe
  re-encodes nothing; six times leaves an encode room and still ends a run that hangs within hours. For a 32-minute
  episode it is 3.2 hours a run.
-  **What it does not do.** The second reading of the render path found three gaps in this, closed since (KI-939): two
  runs outside these packages had no deadline (`runFfmpeg` in `modules/animation/src/stage/audio.ts` and the measuring
  run in `modules/animation/src/music/measure.ts`); six times the length was too little for an encode of the whole
  picture at 2160p on a small or busy server, and those three encodes now have a deadline of their own (SW-174); and
  the mix's failure was not in the plain words the assembly's has. What stays: no deadline has been measured against a
  real 2160p encode on the production server; the publisher's download of the master from storage has no deadline of
  its own; and a shutdown now kills the assembly's runs outright as well.
-  **Its money.** None. No paid call is made or repeated by a deadline; a retried run costs processor time.

## SW-161: Advice is never acted on, L0 acts on nothing, and a paid tap asks first (KI-908, KI-910, KI-911)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-908, KI-910, KI-911). Reversible: the code.

-  **What happened.** The sweep's audit read how the Judge's verdicts reach the Autopilot and the owner. A verdict the
  Judge had given only as advice could be taken as the one to act on. At L0 a story's finished render could stand with
  no advice at all. The pre-check of a render named only some failed checks and passed scenes nobody had scored. On the
  owner's pages "Make the rest", Retry, "Run job" and "Ask the Judge" went through on one tap. Read from code, not seen
  on production.
-  **What is decided.** While the Autopilot decides, a verdict that only advised is never the one it acts on: the gate
  is judged again; the finished render is the one exception (`reusesAdvice` in `modules/judge/src/autopilot.ts`). At L0
  it acts on nothing: it only writes the Judge's advice where a story's finished render has none, at most once an hour
  and never while a job runs. The pre-check says every failed check in plain words, holds a render with no report, and
  holds a render whose scenes the look review did not score, naming them (`renderPrecheck` in
  `modules/judge/src/verdict.ts`). A tap that spends money opens a question that says the price, and cannot be
  confirmed in the first 350 ms, so the second tap of a double tap does not answer it (`apps/web/src/ask-plan.ts`).
-  **Why advice is judged again.** Advice is given on what stood at that moment, for a reader. Acting on it later acts
  on a verdict nobody asked to be acted on. With the kill switch off the Autopilot acts on nothing, so there the advice
  already given is simply not asked for twice.
-  **What it does not do.** The Judge's advisory look is still checked against the story's share: where the share does
  not cover it, nobody looks, and the hold now says exactly that. The look check only flags unjudged scenes: the render
  is neither failed nor staged again for them. Four points of the audit that concern L1 only are not done (KI-910).
-  **Its money.** A gate judged again where advice was reused before is one more Judge call at that gate. The advice
  written at L0 is one Judge call for a finished render, checked against the story's share like any other. No setting,
  no migration.

## SW-162: Nothing is sent to the channel twice, and nothing it would refuse is sent (KI-110, KI-922, KI-930, KI-931)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-110, KI-919, KI-922, KI-930, KI-931).
Reversible: the code.

-  **What happened.** Read from code by the sweep's publish audit and a second reading of the fix, not seen on
  production. A restart while a video was only being fetched from storage ended in "may already hold a copy", though
  nothing had been sent. A single film was read whole into memory and had none of an episode's guards. A `<` or `>` in
  a title or description, or a description over 5,000 bytes, would have been refused at the upload with no way out from
  the page; the first fix then cut a description that was too long at the upload, from the end, where the disclosure
  line, the fiction note and the music credits are. A thumbnail that failed was neither said nor tried again. A stored
  sign-in that could not be read used up the tries of every publication that was due.
-  **What is decided.** An upload records that it starts to send, in one transaction with a last look at its claim,
  before the first request that can carry the video (`markSending`). Only an upload that is known to have sent nothing
  is released and starts again by itself; in any doubt it counts as sent and is never sent again by itself. A film goes
  the episode's way. Text the channel would refuse is refused when the owner approves, in plain words, again before the
  video is fetched, and once more by the upload itself (`uploadTextProblem`). A description is fitted in bytes when it
  is composed, with the music credits, the fiction note and the disclosure line always whole, and is never cut at the
  upload: what goes out is what was approved. A thumbnail that could not be set is tried again on its own, without the
  video; the owner's view says when the next try is due, and "Out on YouTube, but its thumbnail was not set. Set it in
  YouTube Studio." when it could not be. A sign-in that cannot be read makes the publication wait, with nothing
  claimed, fetched or sent and no try counted (`waitsForSignIn`, KI-919).
-  **Why refuse and not cut.** A cut made at the upload is silent, and the lines at the end of a description are the
  ones that must not go: the disclosure, the fiction note, the credits. Refused at approval, the owner sees why and can
  put it right before anything leaves.
-  **What it does not do.** The upload is still one request that cannot be resumed (KI-110). The publisher records what
  it asked for and does not read back what the channel did. Approving a single film has no step that confirms the
  channel holds no copy. A publication that waits for its sign-in waits without limit. `markSending`'s exclusion is
  tested with a stand-in for the database's transaction, not on a real database.
-  **Its money.** None. The channel's quota is spent once per video as before; a thumbnail tried again spends that
  call's quota.

## SW-163: The room for the Judge's answer follows the size of its rubric, and a rubric that was cut says so (KI-910)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-910). Reversible: the code.

-  **What happened.** The Judge answers every criterion of its rubric with a score and a reason, in a fixed room of
  4,000 tokens. A channel guide with many rules grows the rubric, and the answer no longer fitted: it was cut off and
  the gate failed for want of room. A guide rule whose id was already in the rubric was also added a second time. Read
  from code by the sweep's audit, not seen on production.
-  **What is decided.** The room is min(16,000, max(4,000, 1,600 + 170 × criteria)): 4,000 for up to 14 criteria, 6,700
  for 30, 11,800 for 60 (`judgeMaxTokens` in `modules/judge/src/prompts.ts`). A rubric holds at most 60 criteria and
  one per id (`RUBRIC_MAX_CRITERIA` in `modules/judge/src/rubrics.ts`); where a guide's rules do not all fit, they are
  cut and the rubric's version is marked `+cut.N`, so a judgement shows it was made on a cut rubric.
-  **Why a formula and not a larger fixed room.** Never under the 4,000 a short rubric always had, so no gate that
  passed before has less room. The room is paid for only as far as the answer fills it.
-  **What it does not do.** A rubric that is cut judges on fewer rules than the guide has: the mark says so, it does
  not put them back.
-  **Its money.** A longer answer costs its tokens; nothing is paid for room that is not used.

## SW-164: A video made without its sound effects says so (KI-935)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-935). Reversible: the code.

-  **What happened.** A render never stops for a sound it cannot have: it is mixed without, and its report says which
  sounds are missing and why. That is right for the render and was silent for the owner: the check is one that only
  informs, so the episode's pages showed such a video like any other. By the sweep's notes, renders 5 to 10 of the
  pilot's story had no sound effects at all, because the voice account had no credit left.
-  **What is decided.** The video itself says it, in one sentence under it on the episode's pages, from the render's
  own report (`soundNoteOf` in `packages/core/src/sound-note.ts`): what is missing, why in the owner's words (a plan
  whose sounds may not be published, no credit, no room in the video's budget, no price, a service that makes none),
  and that making the video again adds them once that is put right. A video with every planned sound says nothing.
-  **Why a sentence and not a failed check.** The render did what it should, and failing it would stop an episode for
  something the owner may accept. The owner needs to know before approving, not to be stopped.
-  **What it does not do.** The missing sounds are still added only by a whole new render (KI-322, KI-622). The
  sentence names the reason most of the missing sounds share, not each one.
-  **Its money.** None.

## SW-165: The voice account is read before a narration starts; Retry asks again for refused takes (KI-913 to KI-915)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-913, KI-914, KI-915). Reversible: the code.

-  **What happened.** A narration was started without reading what the voice account had left; narration and sound
  effects draw on one pool. When the account then refused, the run stopped part-way, and Retry carried on only with
  takes still waiting: the refused ones stayed holes, and the other way out bought every take again. A take with
  seconds of dead air was a warning and was approved unheard. Read from code by the sweep's voice audit and two second
  readings of the fix; the account's units could not be checked offline.
-  **What is decided.** Planning a narration asks the account first, in one free lookup of 4 seconds (`accountLook` in
  `modules/voice/src/service.ts`). A plan that may not be used for a published video stops the start and says so.
  Credits stop the start only when they are certainly too few: a count the provider calls firm (SW-168) under 0.2
  credits for each character (`LEAST_CREDITS_PER_CHARACTER`). Short of the model's own rate with a quarter on top
  (`CREDIT_MARGIN` 1.25) the plan only carries a warning. While an account blocks, the Autopilot looks again by itself
  every 10 minutes. Retry asks again for every take that was refused before any audio was made, in a run, a
  comparison's variants and chosen chunks (`reopenRefused` in `modules/voice/src/stage.ts`), never beside a take of the
  same chunk that is still to be made; a run's Retry asks only for the run's own takes. Dead air blocks a take
  (SW-167); a pace 35% off the rest of the run only warns.
-  **Why block low and warn high.** What a character costs in credits is not confirmed, and a wrongful block has no way
  round on the Voice page. So the block is set below every rate the code knows (1 and 0.5 credits a character), and the
  margin does its work as a warning the owner can overrule by starting.
-  **Why two speeds for the lookup.** A page waits on the quick one (4 seconds, one attempt). The guard at the start of
  the job keeps its 10 seconds and one more attempt: made quick too, a slow answer would have passed the guard against
  the Free plan more easily (KI-867).
-  **What it does not do.** Only planning a narration looks at the account; starting a run, a comparison or a new take
  does not (the job's own guard still stops the Free plan). The 10-minute look is kept in memory and is lost at a
  restart. The warning shows only as the note under a single plan on the Voice page. A take's loudness is still not
  measured. Whether the provider words a used-up quota as the code expects, and what its refill time field means, could
  not be confirmed offline.
-  **Its money.** The lookup is free. A take blocked for dead air is asked for again, which is a paid take. Retry no
  longer buys takes that were made, and never the same chunk twice.

## SW-166: A figure said in words stops a script only with a digit or a scale word; bare number words warn (KI-925)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-925). Reversible: the code.

-  **What happened.** The script's figure check read digits only, so a narration could say "thirty-nine billion" where
  no claim of its evidence does, and pass its gate. The first fix read every number said in words and stopped a script
  for each one that no claim states. A probe of 152 sentences showed that it blocked 33 of them wrongly: years and
  decades in words, the writer's own arithmetic, idioms. Read from code and from the probe by the sweep's content audit
  and a second reading of the fix; not seen on production.
-  **What is decided.** A figure that no claim of the approved architecture supports stops the script
  (`UNSUPPORTED_FIGURE`) when it is written in digits, or said in words with a scale word from thousand up. A number
  said in bare words ("eleven years later") that no claim states is a warning of its own kind
  (`NUMBER_IN_WORDS_UNSTATED`; `bareNumberWords` and `blockFigures` in `modules/script/src/figures.ts`): it asks for a
  check against the evidence and says that the writer's own sum or conversion stands when it is right. The warning
  belongs to the script gate's group "Figures, dates and names come from the evidence" (`figures_names` in
  `modules/script/src/quality.ts`): alone it shows the group as WARN and never fails it. Not read as figures at all:
  small counts, ordinals, years, decades and centuries in words, the second year of a range, counts that step by one,
  idioms, and the engine's own money comparison.
-  **Why warn and not block.** A narration is written to be spoken, so it says small numbers in words all the time, and
  most of them are the writer's honest arithmetic on the evidence: a span of years, a difference. A rule that stops the
  script for each sends the owner to a gate for nothing; a rule that says nothing lets an invented number pass. A scale
  word marks the figures a viewer would quote, and those must be in the evidence.
-  **What it does not do.** After the second fix the probe still has 6 of the 152 sentences blocked wrongly, 3 of them
  as before the sweep. A round thousand is accepted against a year, counts under 10 are not checked, and "over forty
  million" passes against 39.6 million. Three currency conversions with a scale word still block, on purpose. The
  reader of digits is untouched.
-  **Its money.** None. No call is added.

## SW-167: Dead air blocks a take, because nothing listens to a take before it is approved (KI-915)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-915). Reversible: the code.

-  **What happened.** Nothing listens to a take: the take checks read its length and its word timings, and a person
  hears it only if they choose to. A long silence was a warning, so a take with seconds of dead air could be approved
  unheard and go into a video. Read from code by the sweep's voice audit; not seen on production.
-  **What is decided.** Silence beyond `DEAD_AIR_LIMITS` in `modules/voice/src/qa.ts` is a blocking finding
  (`EXCESSIVE_SILENCE`): more than 2.5 seconds before the first timed word, 3 seconds after the last, or 5 seconds
  between two. What words without a timestamp may account for is taken off first: 2 seconds (`UNTIMED_WORD_MS`) for
  each such word in the stretch, and for each tag the text opens with, because a tag such as "[sighs]" is performed
  before the first word and has no timestamp. A take with this finding cannot be approved until it is made again. The
  finding says it in plain words ("N.N s of silence before the first word: dead air, the chunk needs a new take"). At
  L0 the new take is the owner's tap on the story's Voice page (`apps/web/src/pages/VoicePage.tsx`), where the take's
  card has the buttons "Regenerate" and "Regenerate with…" (`ChunkCard` in `apps/web/src/components/voice.tsx`). Above
  L0 the Autopilot's existing regeneration applies: the finding's kind was already on the Judge's list of what a new
  take can mend (`REGENERABLE` in `modules/judge/src/verdict.ts`), and only a blocking finding is acted on. A shorter
  silence stays a warning (`SILENCE_LIMITS`).
-  **Why these limits.** Inside a take the limit stands clear of every pause a script can ask for: a break tag is
  capped at 3 seconds, and a tag model's long pause has no stated length. The sweep's voice audit proposed 4 seconds
  inside; the code holds 5.
-  **What it does not do.** It reads timings, not sound: loudness, a wrong word or a garbled one are not heard. Only
  tags at the start of a text are credited, not tags inside it. A take that is fine to the ear and long in its pauses
  is blocked all the same, and the way round is a new take.
-  **Its money.** A new take of the chunk is a paid take. Above L0 the Autopilot may ask for it by itself.

## SW-168: A credit count is firm only when the provider says the limit cannot be passed (KI-913)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-913). Reversible: the code.

-  **What happened.** The first fix of KI-913 stopped a narration when the voice account showed too few credits. It
  took the count as firm unless the provider's answer said that the account may go past its limit. A second reading
  found that this can refuse an account that can still make audio: what the field means is not verified, and with the
  field missing nobody knows.
-  **What is decided.** A count is firm only when the answer says outright that the limit cannot be passed
  (`can_extend_character_limit: false`). With the field missing the count is given as unsure (`creditsUnsure` on
  `VoiceLicence`; `creditsOf` in `packages/providers/src/elevenlabs/elevenlabs.ts`), and `accountLook` in
  `modules/voice/src/service.ts` then only warns, however few credits it shows. With the field true no number is given
  at all, and nothing is held back or warned about. The block on a plan that may not be used for a published video is
  unchanged.
-  **Why.** The two mistakes do not cost the same. A narration refused wrongly has no way round: the owner cannot start
  it, and adding credits to an account that had enough changes nothing. A narration started wrongly loses nothing: the
  run stops when the credits end, keeps every take that was made, and Retry finishes it once credits are added
  (KI-914).
-  **What it does not do.** It does not verify the field. The reading of `can_extend_character_limit` is a guess from
  its name, and it fails open on purpose. The floor for a firm block, 0.2 credits a character, is still a makeshift.
-  **Its money.** None. The lookup is free, and a run that starts on too few credits pays only for the takes it makes,
  once.

## SW-169: The caption-burn version follows the rule that breaks the cues (KI-916)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-916). Reversible: the code.

-  **What happened.** KI-916 gave the app one rule for where a sentence ends, so a caption no longer ends at an
  abbreviation's full stop. The same words therefore break into cues at other places than before.
  `CAPTION_BURN_VERSION` was left at `caption-burn.1`, and it is part of what a burned picture is keyed on: a picture
  burned under the older breaks would have been taken for the same burn. Found by the second reading of the render
  path.
-  **What is decided.** `CAPTION_BURN_VERSION` in `packages/render/src/caption-burn.ts` is `caption-burn.2`. The
  version goes up whenever the ASS written for the same cues and look changes, and from now on also whenever the way
  the cues are cut from the narration's words does.
-  **Why.** A burn is reused by its key. If the key stays the same when the cues change, the picture shown is not the
  one the current rule would make, and nothing says so.
-  **What it does not do.** It burns nothing again by itself: a story's caption preview is burned again when it is next
  asked for. The sentence rule still has known misses (KI-916); a later change of that rule needs the next number.
-  **Its money.** None. A burn is processor time, not a paid call.

## SW-170: The art director's first prompt and its version are left as they were (KI-905)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-905). Reversible: the code.

-  **What happened.** KI-905: one answer of the art director that did not match the schema threw away the whole
  designed cast for a plan derived by code, and the schema allowed a set only 60 shots where a story of eight minutes
  has over a hundred. The fix asks the art director a second time and tells it the limits of each list. The plain way
  to tell it would have been to write the limits into its prompt and raise `ART_DIRECTION_PROMPT_VERSION`.
-  **What is decided.** The first ask is sent word for word as before, and `ART_DIRECTION_PROMPT_VERSION`
  (`animation-art-direction-1.9-2026-12-21`, `modules/animation/src/stage/direction.ts`) is not changed. The limits
  line (`CAST_PLAN_LIMITS_LINE`) is sent only on the second ask, at the end of the note that says what did not match
  and asks for the same cast plan put right (`castPlanCorrection`; the two asks are `artDirectorAsks` and
  `askArtDirector` in `stage/job.ts`). The schema's limit for a set's shots goes from 60 to 400 (`CAST_PLAN_LIMITS`):
  that changes what is accepted, not what is asked.
-  **Why.** Two things hang on the prompt and its version. The renders the owner has approved were made with this
  prompt, and it stays as it was. And the version is part of the key a render job's saved steps are kept under
  (`StepCheckpoint` in `stage/job.ts`): raising it would throw away the saved steps of every job that is carried on.
-  **What it does not do.** The first ask still does not state the limits, so a first answer can still run over one; it
  then costs the second ask. A second ask that the provider fails with a passing error (an overloaded answer) is thrown
  for the job's retry with nothing saved for the step, so the next try pays for the first ask again: at most six
  art-director calls over a job's three tries, each inside the render's ceiling.
-  **Its money.** One more art-director call after an answer that did not match; none otherwise. No saved step is
  thrown away by this change.

## SW-171: A budget is checked before a step starts; it is not a limit on what a started step spends (KI-936)

Date: 2026-12-24. Status: a known limit, recorded (KI-936); no code is changed. Reversible: nothing to reverse.

-  **What happened.** The sweep's audit of the job runner read how the budgets bind. The video budget
  (`STUDIO_MAX_VIDEO_COST_USD`) is asked before a paid step starts: what is spent plus the step's usual estimate must
  stay within the figure (`budget` in `modules/judge/src/autopilot.ts`, `budgetCheck` in
  `modules/judge/src/budget.ts`). The episode's cap is asked the same way, by the Director, before it starts a step.
  Once started, a research, story, script or storyboard job runs under its own ceiling and nothing else; only the
  render is given what is left of the budget as its ceiling. A step the owner starts by hand is not checked at all.
  `docs/DEPLOYMENT.md` said otherwise.
-  **What is decided.** This is recorded as a known limit (KI-936), and the code is not changed. `docs/DEPLOYMENT.md`
  now says what the check is. The fix the audit named, to give each job the smaller of its own ceiling and what is left
  of the budget, is left for the owner to decide.
-  **Why it is the owner's.** The fix changes which limit a call is checked against. A job that today may spend up to
  its own ceiling would be held to what is left of the budget, and, applied to every job, a budget would for the first
  time stand in the way of a step the owner starts by hand. Both change what the budget means; neither is a repair.
-  **What it does not do.** A video or an episode can end above its budget with every check passed. A job's own ceiling
  is compared with what is already recorded, so a job can pass it by the call that crosses it, and it starts again at
  each Retry (KI-936).
-  **Its money.** None now. Until it is decided, the most a video can go over its budget is what the ceilings of its
  started jobs allow.

## SW-172: A render that fails keeps its finished parts, and Retry goes on from them (KI-938; updates SW-038)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-938). Reversible: the code.

-  **What happened.** SW-038 keeps a render's silent picture in chunks, so that a render carries on where a restart
  stopped it. It deleted the chunks at two moments: when the final MP4 is stored, and when the render fails for good.
  The second threw away what Retry needs. A render that failed at one of its last steps drew every frame again when the
  owner pressed Retry. Read from code by the sweep's audit of the job runner; not seen on production.
-  **What is decided.** A render that fails keeps its chunks. They are deleted only when the render's MP4 is stored
  (`deleteChunks`, called once in `modules/animation/src/stage/job.ts`). Chunks nobody comes back for are cleared by
  the sweep SW-038 already has: those older than seven days whose render has no job queued or running (`sweepChunks`,
  `CHUNK_TTL_MS` in `modules/animation/src/stage/chunk-store.ts`). `docs/design/RENDER_RESUME.md` ("Storage is
  bounded") says the same.
-  **Why it is safe.** A chunk is stored under a digest of what it shows: its frames, the drawing code, the slice of
  the spec and the bytes of the files that slice names (SW-038). A stored chunk is reused only when that digest matches
  and the file is whole. A Retry of a film that changed takes no old part.
-  **What it does not do.** It changes nothing for a render that finishes, and nothing in the cost records. The storage
  holds a failed render's chunks until the render finishes or the seven days are over.
-  **Its money.** No paid call is made or saved by this. It saves the processor time of drawing again what was already
  drawn, and costs the storage of a failed render's chunks for a week at most.

## SW-173: An empty AI account stops the render in plain words; the render does not go on unjudged (KI-938)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-938). Reversible: the code.

-  **What happened.** A render asks a model many times: for the staging, the director's review, the checks of the
  cast's pictures, the look judge. Most of those calls are caught, so that one failed call does not fail the render: it
  carries on without that answer. The AI provider's reply that its account has no credit left was caught the same way.
  Every call after it would fail too, so the render would have gone on staged, reviewed and judged by nothing, with
  that saved as its steps' answers. KI-893 had made an empty image account a stop; an empty AI account was not one.
  Read from code by the sweep's audit of the job runner; not seen on production.
-  **What is decided.** The same rule as for the image account. The provider carries such a reply as status 402,
  whatever status it came with (`saysOutOfCredit` in `packages/providers/src/anthropic/anthropic.ts`: HTTP 402, the
  API's billing error type, or a 400 whose text says the credit balance is too low; since SW-179 also a spending limit
  that is reached). Every catch of the render throws it on, and the render ends with one sentence (`AI_CREDIT_STOP` in
  `modules/animation/src/stage/job.ts`): "The AI account is out of credit or has reached its spending limit, so this
  render stopped. Everything it has made so far is kept. Add credit or raise the limit in the AI account, then retry
  it: it goes on from where it stopped." The render is not tried again by itself, nothing is saved for the step in
  hand, and its saved steps and chunks are kept (SW-172).
-  **Why a stop.** A render that goes on without its judges looks finished and is not. A stop costs the owner one tap
  after adding credit, and loses nothing that was made.
-  **What it does not do.** A refused key (401, 403) and a rate limit (429) are not read as an empty account: adding
  credit would not help them, and a rate limit is still tried again. A spending limit that is reached was not read as
  one either when this was decided; SW-179 makes it the same stop. The plain sentence is the render's; this decision
  changes nothing in what the other stages say. Outside a render, the cast library's other users (the presenter's
  render, the style anchors, the stage route) now get a thrown failure where they used to keep a picture as unchecked.
-  **Its money.** None is spent by the rule. A paid answer that arrives in the same instant as the stop is bought again
  on Retry.

## SW-174: The encodes of a final cut's whole picture have a deadline of their own (KI-939; adds to SW-160)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-939). Reversible: the code.

-  **What happened.** SW-160 gave every run of the episode's assembly six times the length of what it reads. Three of
  its steps encode the whole picture: the caption burn, the enlargement to the master's size and the copy to watch. A
  2160p encode takes about 2.5 times its length on 4 cores (SW-055), and the code's note has 5.2 times on 2 cores with
  a busy picture; a slower or shared server leaves six times no room. Such an encode would have been stopped while it
  was still working, retried, and stopped again, and the cut would have failed on every attempt. Found by a second
  reading of the render path; not seen on production.
-  **What is decided.** These three steps, and only these, get 24 times the length of the cut, never under 30 minutes
  and never over 6 hours, and 2 hours where nobody knows the length (`encodeTimeoutMs` in
  `modules/episode-media/src/tools.ts`; `encoding` in `assemble.ts`). Every other run keeps six times (`runTimeoutMs`).
-  **Why 24 times, and why 6 hours.** A deadline is there to stop a run that hangs, never one that is slow and still
  working; 24 times is more than four times the slowest measurement on record. Six hours is the render package's
  backstop (`RUN_BACKSTOP_MS`): each of these encodes is one run of that package, which ends there whatever the
  assembly asks. So any cut over 15 minutes gets 6 hours.
-  **What it does not do.** No figure here has been measured against a real 2160p encode on the production server. An
  encode that does hang now holds its job for up to 6 hours before it is stopped and tried again. The encodes inside
  `packages/render/src/caption-burn.ts` have no step name of their own; the assembly's deadline around them names the
  step ("Burning in the captions took more than 6 hours and was stopped.").
-  **Its money.** None. A longer deadline costs nothing unless a run hangs, and then processor time.

## SW-175: The final picture check fits its price ceiling by looking at fewer frames, and says how many (KI-937)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-937). Reversible: the code.

-  **What happened.** The picture check of a final cut prices all its calls before the first and makes none of them if
  together they pass its ceiling of US$1 (`DEFAULT_MAX_REVIEW_COST_USD`). A long episode on a dear model did not fit:
  by the fix's arithmetic a 27-minute episode is about 90 frames and three calls, about US$1.02 on the dearest model
  listed. The review was then not made at all, the episode stopped for its owner, and running the check again gave the
  same result. Read from code by the sweep's audit of the finishing path; not seen on production.
-  **What is decided.** The ceiling stays US$1. The review is fitted to it: the frames its cap allows, then one call's
  worth fewer at a time, sampled evenly across the cut, until the estimate of all its calls fits the job's ceiling and
  the frame project's cap (`fitReviewFrames`, `reviewEstimateUsd` in `modules/episode-media/src/vision-review.ts`;
  `qa.ts`). One call's frames are always kept. The check is never silent about it: its progress line says how many
  frames fewer than its size allows it looks at, and the report's review carries `framesLeftOutForPrice` beside
  `framesSampled` and `framesLeftOut`.
-  **Why fewer frames, not a higher ceiling.** No cap or ceiling is changed in this sweep: those are the owner's
  decisions. A check that looks at fewer frames, evenly spread, still looks at the whole cut; a check that is not made
  looks at nothing.
-  **What it does not do.** A review whose single call does not fit is still refused, and the episode then holds. That
  hold has a second choice, "Go to approval without it: I will watch the whole video myself" (`WITHOUT_REVIEW` in
  `modules/judge/src/episodes/steps/qa.ts`): the cut is packaged and judged, and its move to Gate 2 says that the look
  at the pictures was not finished. With fewer frames a fault that shows only briefly is more likely to be missed; the
  report says how many frames were left out, so a reader can tell.
-  **Its money.** Nothing is added: the review costs at most what it could before, US$1 a job.

## SW-176: A step over a limit the budget does not raise is cleared by a priced "Go on": one answer, one grant (KI-942)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-942). Reversible: the code.

-  **What happened.** The presenter's parts have US$6 set aside for them and each story has its share of the budget. A
  step of the presenter's parts over that US$6 (its lines written or rewritten, its parts rendered), or a script cut
  for the runtime over a story's share, raised a budget hold with a general sentence. Raising the episode's budget
  raises neither limit, and no tap wrote a grant, so "Go on" raised the same hold again. Read from code by the sweep's
  pre-flight reading of "Make the rest"; not seen on production.
-  **What is decided.** Such a hold names the shortfall and offers it as its own choice. The Director's hold carries
  the amount (`numbers.grantUsd`; its choice reads "Grant the frame $N and write it", "and revise it", "and try it
  again", "and render it", or "Grant the story $N.NN and cut it"), and the owner reads "{Step} costs about {cost},
  which is {grant} more than is left of {pot}. “Go on” allows {grant} more for this one step, out of the episode’s
  budget, and starts it." with the choice "Go on: allow {grant} more for this step"
  (`packages/core/src/episode-hold.ts`). A grant follows four rules. (1) One answer, one grant: `grantAnswer` in
  `modules/judge/src/episodes/steps/assembling.ts` takes the newest answer to that exact hold and gives none once a
  grant that carries the hold's key is booked at or after the answer; the script cut has the same guard
  (`tightenGrantOwed`, `grantedSince`). (2) The amount the choice states: what the step would take the spend to, less
  the limit, rounded up to the cent (`frameScriptBudgetHold`, `frameGrantOf` in `steps/producing.ts`;
  `tightenBudgetHold` in `steps/runtime-actions.ts`); the hold's key carries the limit, so a new shortfall is a new
  hold with its own choice. (3) Checked against the episode's budget under its lock: `grantFor` in
  `modules/judge/src/episodes/fix-routes.ts` locks the episode and, in the same transaction, writes the grant (an
  `EPISODE_BUDGET_GRANTED` event that records the hold's key) only if what the episode has set aside plus the grant
  stays within its budget. (4) Where it does not fit, nothing is written and the episode holds on `<key>:episode`:
  "There is not enough left in this episode’s budget to allow {usd} more for one step. It needs to be at least
  ${one}.", answered by "Go on: I have raised its budget".
-  **Why a grant and not a higher limit.** The US$6 and the shares are the owner's limits, and the sweep changes none
  of them (SW-171). A higher default would spend without a tap; a grant is the owner's own tap on a choice that says
  its price. The final check and the packaging already asked in this way (`qa-budget:` and `package-budget:` holds in
  `steps/qa.ts`): the presenter's lines and parts and the script cut now follow the same pattern.
-  **What it does not do.** A grant spends nothing by itself: it raises one limit by the stated amount, and the step is
  then checked as before. No cap, share or ceiling was changed. A script cut for a story that is not an open member of
  the budget names no amount ("Go on: the story's budget is raised") and is granted nothing; that case is believed not
  reachable. Only the owner's
  own answer counts: `ownerAnswer` in `modules/judge/src/episodes/steps/common.ts` leaves out an answer the Director
  writes itself when the facts have answered a hold, and every grant reads it (`runtime.test.ts`).
-  **Its money.** At most the amount each choice states, once per answer, inside the episode's budget. Nothing without
  the owner's tap.

## SW-177: One figure says what the whole episode needs, before "Make the rest" and at the budget hold (KI-942, KI-909)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-942). Reversible: the code.

-  **What happened.** Before the tap the note under "Make the rest" told the owner to raise the budget to about the
  whole episode's estimate (US$178 with the pilot's figures). The budget hold that followed worked out a figure of its
  own, what is set aside plus one share for each story to start: by the pre-flight reading about US$95 to US$101 for
  one story and US$127 to US$133 for all three. The owner was told two budgets for one question. The hold's "Go on"
  showed "May spend about $4.50", one story's research, on a tap that starts the research of all three. And what runs
  with no further tap after "Make the rest" was priced nowhere.
-  **What is decided.** One rule: `wholeEpisodeBudgetUsd(expectedTotalUsd, setAsideUsd)` in
  `packages/core/src/episode-hold.ts` is the larger of the expected total and what is set aside once the stories have
  started, in whole dollars rounded up. `makeRestMoney` names it before the tap ("raise it to about {need} first") and
  the budget hold names it after: "It needs to be at least ${one} to start it. To start all {n} stories still to come
  and finish the episode, it needs to be about ${whole} (an estimate of what the whole episode costs)." The hold is
  given the estimate the page's budget reads (`moneyHoldOf` in `apps/api/src/episode-views.ts`), and its "Go on" is
  priced at the research of every story it starts. The tap says what it starts: "Starts the research for the {n}
  straight away: about {usd}." (the research estimate times the other stories: US$13.50 for three). Where only the
  owner starts a story's paid steps (the channel at L0, or the Autopilot off) it goes on: "Later a few small steps run
  by themselves (the presenter’s lines, the checks, the title and thumbnail): about {usd}." That figure is
  `restLaterUsdOf`: for three stories US$3.90, which is the Judge's look at each story (US$0.15 each) and at their
  order (US$0.15), the presenter's lines (US$2.00), the final check with the Judge's look at the finished video
  (US$0.55) and the packaging (US$0.75). Then come "{story} cost {usd}." and "In all, the rest is expected to cost
  about {usd} more (an estimate).": the two prices before it are part of that figure, not on top of it.
-  **Why the least and the whole are both said.** "At least ${one} to start it" is what clears this hold; the
  whole-episode figure is what keeps the next hold from coming. Before, only the second was said before the tap and
  only a version of the first after it.
-  **What it does not do.** It changes what is said, not what is checked: no cap, share or check is changed. A story's
  share is still set once, when the episode is made, so raising the budget changes no share (KI-620). "Later" leaves
  out what only some episodes owe: one more story researched for the runtime, a script cut or the presenter's lines
  rewritten for it, and presenter pictures the channel does not have yet. Where the Autopilot runs the stories' steps
  no "later" figure is said; the "In all" estimate covers them. Home's card for a hold and the first story's own choice
  do not carry the new figures yet (`modules/judge/src/attention.ts`, `apps/api/src/first-story.ts`), so Home still
  says the earlier pair of figures for a budget hold (`budgetRaiseAll`).
-  **Its money.** None: shown figures only.

## SW-178: The render list shows the newest 30 renders and reads a render's report only when it is opened (KI-943)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-943). Reversible: the code.

-  **What happened.** The Animation page asks for a story's renders every two seconds while one runs. `list` in
  `modules/animation/src/stage/service.ts` answered with every render the story ever had, each with its spec and its
  report, the whole film's scene list and checks. The read grew with every render made. Read from code by the sweep's
  audit of page speed; no page was timed.
-  **What is decided.** The list is the newest 30 renders (`ANIMATION_RENDER_LIST_LIMIT` in
  `packages/core/src/contracts/animation.ts`), newest first, without report or spec (`RENDER_COLUMNS`,
  `AnimationRenderSummaryView`). A video's length, the one thing the list showed from the report, is picked out of it
  by the database (`videoLengths`). The render under way and the newest finished one are always in the list: where it
  is full and holds neither, each is added after it. A render's report is read once the render is opened (`get`, which
  leaves the spec out; `openRender`, `ReportRead` in `apps/web/src/animation-plan.ts`), and the page says "Loading the
  report…" or "Could not load the report: …" meanwhile. The page says "The list shows the newest 30 renders." where
  there may be more.
-  **Why 30 and no pages.** The page is about the render under way and the newest finished one, and both are always
  shown. An older render is reached by its link, which reads that one render by itself (`linkedOutside`,
  `linkedRender`). Paging the list would be more page for a need nobody has had yet.
-  **What it does not do.** Nothing is deleted and no render is hidden for good: every render and its report stay in
  the database. The list's own SQL has not run against Postgres yet: the tests are unit tests and no integration test
  has run. The other wide reads found by the same audit are fixed or left as KI-943 says.
-  **Its money.** None. No paid call and no setting; the index that came with the same batch is KI-943's.

## SW-179: An AI account at its spending limit is an account stop, like an empty balance (KI-945; adds to SW-173)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-945). Reversible: the code.

-  **What happened.** SW-173 made an empty AI account a stop: the render keeps what it made and says so. The final
  review of the render job could not tell what the provider answers when the account is not empty but at a spending
  limit. The provider's own documentation, read on 2026-12-24, gives two replies. A limit the account's admin set
  answers HTTP 400 with a sentence that starts "You have reached your specified API usage limits" (or "… specified
  workspace API usage limits"). The monthly cap of the account's usage tier answers HTTP 429 with the code
  `enforced_spend_limit_reached` and no time to try again at. Neither was read as the stop: by the fix's reading the
  first let a render carry on without its answers and save stand-ins in their place, and the second was tried again
  until the job's tries ran out. No such reply has been seen on production.
-  **What is decided.** A spending limit that is reached is the same stop as an empty balance. `saysOutOfCredit` in
  `packages/providers/src/anthropic/anthropic.ts` reads the admin's limit by its sentence and the monthly cap by its
  code alone (`SPEND_CAP_CODE`), and the reply is carried as status 402, never tried again, whatever status it came
  with (`toProviderError`; `outOfCredit` in `packages/providers/src/types.ts` reads it). A render then stops as SW-173
  says: it keeps everything it has made, nothing is saved for the step in hand, and Retry goes on once the limit is
  raised or its month has ended. A job outside a render fails at once: since KI-967 also where the step asked a reviewer
  whose silence it would otherwise report and go on without (research, story, script).
-  **Why the 429 is read by its code alone.** Every other 429 is a passing limit that a later try gets past, and the
  job's tries are there for it. Read by its words, a rate limit whose sentence resembled the cap's would stop a render
  for good; a test holds that the cap's words without its code are still tried again.
-  **What it does not do.** It reads no limit and raises none; there is no setting. The two replies are the provider's
  as documented on that day: if the 400's words change, the admin's limit is a plain refusal again. A job outside a
  render shows the provider's own words, not a plain sentence. The render's own sentence is SW-173's, and another fix
  is still rewording it.
-  **Its money.** None is spent by the rule; it ends tries that could not be answered.

## SW-180: The known-browser pass is signed from a secret the server keeps across deploys; it grants nothing (KI-946)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-946). Reversible: the code.

-  **What happened.** SW-155 gave a browser that signed in with the right password a pass, the `studio_known` cookie,
  so that other people's wrong guesses never keep the owner's own browser out. The pass was signed with a secret made
  anew in each process, so every deploy and restart made every pass void. From that moment, 300 wrong passwords in five
  minutes from anywhere (the limit for all addresses together) had every browser without a pass refused unheard, the
  owner's included, for as long as the guessing went on, while the worker kept running paid jobs nobody could stop or
  approve. Read from code by the sweep's security review; not seen on production.
-  **What is decided.** The pass is signed with a key that outlives the process: an HMAC-SHA256, keyed by a secret the
  server keeps, over a label, the user name and the password (`serverSecret`, `passKey`, `registerBasicAuth` in
  `apps/api/src/auth.ts`). The secret is `TOKEN_ENCRYPTION_KEY` where it is set and otherwise `DATABASE_URL`. The
  cookie holds a time of expiry and a signature, nothing of the secret. A changed password, or a changed server secret,
  makes every pass void. A server with neither secret (local runs, tests) signs with a secret of the process, as
  before.
-  **Why the database's address may be the secret.** It is a secret the server already holds at every start, it carries
  the database's own random password, and it is only ever the key of an HMAC. The fix therefore needs no new variable
  from the owner. Production has no `TOKEN_ENCRYPTION_KEY` (the names of its variables were checked on 2026-12-24), so
  this is the branch in use there.
-  **Why the user name and the password are signed in.** A pass must end when the password changes. Signed in, a new
  password makes a new key and every old pass fails by itself, with nothing to remember or clear.
-  **What it does not do.** The pass grants nothing by itself: the password is still sent, and still compared, on every
  request. It only keeps a known browser from being refused unheard. The counts of wrong passwords stay in one
  process's memory. A browser that never signed in, or whose 30-day pass has run out, is still a stranger to the limit.
  At the deploy that carries this, every earlier pass is void once more, and each browser is given a new one at its
  first right password. Setting `TOKEN_ENCRYPTION_KEY` later (KI-950), or a new database address, voids every pass
  once.
-  **Its money.** None.

## SW-181: A read that can start paid work starts it only for the studio's own page (KI-947)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-947). Reversible: the code.

-  **What happened.** SW-155 asks every write for a header that only the studio's own page sends. A read is exempt,
  because a page load or a link cannot carry a header. One read could spend: asking whether a channel can start a video
  (`GET /api/channels/:ref/episodes/readiness`) lets the owner's read refill the channel's topic ideas, a paid AI call.
  A link or a picture on another website, opened in a browser that holds the dashboard password, would send that read
  with the password. Read from code by the sweep's security review; not seen used.
-  **What is decided.** That read starts a set only where the browser's `sec-fetch-site` header is absent or says
  `same-origin` (`fromStudio` in `apps/api/src/routes/episodes.ts`). A request the browser marks as coming from
  elsewhere (`cross-site`, `same-site`, `none`) still gets its answer, with the ideas there are, and makes nothing. The
  rule stands for any read that can start paid work: it does so only for the studio's own page.
-  **Why the browser's own mark.** `sec-fetch-site` is written by the browser, not by the page: a script on another
  site cannot set it. The write header cannot be asked of a read without breaking page loads and links.
-  **What it does not do.** A client that sends no `sec-fetch-site` at all, a script that holds the password or an old
  browser, starts a set as before: it holds the password anyway. The other reads that write something spend no money
  and are unchanged. With studio accounts a read never started a set: only the "Fresh ideas" action does. The
  integration test's run is pending.
-  **Its money.** None added. It closes a way to spend one set of topic ideas without the owner, by the review's
  reading at most once per channel in ten minutes.

## SW-182: The presenter is levelled by the voice, and the levels are reported before they are changed (KI-953)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-953). Reversible: the code.

-  **What happened.** The sweep's sound audit measured the repo's own mixer on made-up files. The presenter's short
  parts were levelled as a whole, sting and music tail included, so their voice stood above the stories' voice. A spot
  effect's fade was made once a frame, which muted its first instant. Nothing levels one narration take against the
  next, and the music bed is set by its loudest three seconds, so a track that swells sits lower most of the time.
-  **What is decided.** Two kinds of finding, two answers. What is plainly a fault is fixed: the presenter's parts are
  levelled by their speech alone, a short fade is made sample by sample, and the master's sound is 384 kb/s
  (`MASTER_AUDIO_BITRATE`), what YouTube recommends for stereo. What would change how a story sounds is measured and
  reported, not changed: how even the narration is, where the music sits under the voice in the middle of its range,
  and how hard the limiter works are information lines of the render's report (`LevelInformation`, `narration-level`).
-  **Why report first.** The owner has listened to story 1 and called it basically perfect, and a quiet take can be
  quiet on purpose. One real render's figures say whether there is anything to even out.
-  **What it does not do.** No information line is counted or fails a render. A story's mix is what it was, but for the
  start of its spot effects. Holding the last picture after the last word, and a crossfade of the music at section
  breaks, are the owner's to choose.
-  **Its money.** None.

## SW-183: An upload waits at most an hour for a sign-in that cannot be read, then asks (KI-954; adds to SW-162)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-954). Reversible: the code.

-  **What happened.** An upload whose stored YouTube sign-in could not be decrypted was made to wait instead of failing
  (KI-919), because a deploy can start before its settings are in place. The wait had no end: with a password changed
  for good, an approved video would have waited with nobody asked. Found by a second reading; not seen on production.
-  **What is decided.** The sign-in is looked at again every 15 minutes for one hour from the first time it could not
  be read (`SIGN_IN_WAIT_MAX_MS` in `modules/judge/src/publisher.ts`). After that the publication fails, nothing having
  been sent, the channel's connection shows its fault, and the owner is told to connect YouTube and approve again. A
  sign-in that can be read again is never failed by the clock.
-  **Why an hour.** A setting that is missing during a deploy is back within minutes. After an hour it will not come
  back by itself, and only the owner can connect the channel.
-  **What it does not do.** Nothing is ever sent on a sign-in that cannot be read, and nothing is sent again by itself:
  a video that may already have gone out is still never re-sent (SW-162).
-  **Its money.** None.

## SW-184: The look of a story is said before its first render, and the owner may choose the other (KI-956)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-956). Reversible: the code; a choice, until
the first render.

-  **What happened.** A story is drawn with the channel's modern or its period drawing guides, picked from the story's
  own subjects when the render starts. Nothing said which before the render, and a wrong pick would have been seen
  only in a finished video that cost a story's whole cast.
-  **What is decided.** The Animation page says which look the render will use and why, marked where the pick is not
  sure, and the owner may choose the other one there or go back to the system's pick. A choice stands over the pick
  everywhere it is read: the drawing guides, the period the pictures are checked against, and the words the
  storyboard's places are described in.
-  **Until when.** Until the story's first render is asked for. A story keeps its own drawings from render to render,
  so a look changed after that would mix two looks or pay for the cast twice; the page then says it, without a choice.
-  **What it does not do.** Nothing waits for a choice: with none made, a render picks as it did. A channel with one
  look only is offered none.
-  **Its money.** None.

## SW-185: A rejected person, pose or thing gets one round more in the next render (KI-957)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-957). Reversible: the code.

-  **What is decided.** An item whose pictures all failed their check is drawn once more in the next render that is
  asked for after the rejection: new seeds, and the first picture told what the last ones failed for. Its record says
  that it had this round, and it then stays out until the guide or its words change, as before.
-  **Why only once, and never in a Retry.** The owner's rule is that a render fixes what it can within its bounds, and
  that paid work is not repeated. A Retry is the same render going on, so what it rejected minutes ago is not tried
  again. A second whole round that also fails says that the words are at fault, not the luck.
-  **Places are not part of it.** They have a second try of their own.
-  **Its money.** At most one more round for each rejected item, inside the render's own limit; the estimate already
  counts a rejected item as a new picture.

## SW-186: The stories of one episode do not share one tune (KI-958)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-958). Reversible: the code.

-  **What is decided.** When a story's music is planned, the tracks played by the episode's stories that finished
  before it give way to tracks nobody has heard yet, where one fits as well or is one step of energy further off. A
  mood is never changed for variety, and a section is never left dry for it.
-  **What stays the same.** Which stories count as earlier is settled by this story's own first finished render, so
  a story rendered again keeps the music it had, whatever was finished since. A single film and an episode's first
  story are planned as before: story 1 does not change.
-  **Its money.** None.

## SW-187: A storyboard answer that is cut off is asked once more, as two halves (KI-960)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-960). Reversible: the code.

-  **What is decided.** A planning call whose answer runs into its length limit is never made again as it was. What it
  was to plan is split at the middle and asked as two calls, the second told what the first proposed, and code gives
  the parts their keys after the two are joined, so the result is the storyboard one whole answer would have been.
-  **Why not a higher limit.** The limit bounds what one call can cost, and an answer that filled it once would often
  fill a higher one too. Two halves cost about what one whole answer would have.
-  **When a half is cut off too.** The job stops and says which section is too long and what to do. That half is not
  asked in quarters: a section more than twice what a call can plan is a script to
  shorten, and a Retry of it costs nothing.
-  **Its money.** At most the two halves for a call that was already paid and lost, each checked against the job's own
  limit first. No limit is changed.

## SW-188: The cast review draws nothing again that a finished video of the story shows (KI-965)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-965). Reversible: the code.

-  **What is decided.** A drawing that one of a story's last three finished videos shows, unchanged since, stands. The
  review of a later render's cast may still find fault with it; the report and the page say what it found and that
  the drawing was left as it is.
-  **Why.** The owner's rule after the eighth render: the cast is not made again between renders, and paid work is not
  repeated (SW-139 kept the plan and the library, and left this way round it). The review is one look of a small
  model at a sheet of small pictures. What it says of a drawing people have already watched is weaker than their not
  having minded it.
-  **What still changes a drawing.** The look judge's defects, which are checked on the drawing itself first; the
  checks of the drawings under a newer version of their rules; and the review itself for a drawing that no video has
  shown, that was drawn since, or whose last video was left with the fault it could not put right; and its owner, on
  the channel's page (SW-189).
-  **Its money.** Less: up to about US$1 of a later render, by the sweep's estimate. The review itself is asked and
  priced as before.

## SW-189: Its owner can have one drawing made again; it is asked for on a page and drawn by the next render (KI-966)

Date: 2026-12-24. Status: LIVE at `282bbc7` since 2026-12-25 02:03 UTC (KI-966). Reversible: the code; the requests are
fields on the drawings' own records, with no migration.

-  **What is decided.** Each person, pose, thing and place of a channel's cast library has "Draw it again" with one line
  for what is wrong. The page only notes it. The next render that uses the drawing makes it once more, told that line.
-  **Why not at once.** A drawing is made with its story's guide, its anchors, its checks and its spending limit, and
  all of them are the render's. One made from a page would need its own price, its own confirmation and its own limit,
  and could change a picture under a video being made. The render's price is confirmed by the owner as it always was,
  and counts what was asked for.
-  **Once.** A request is spent when it has been tried, whichever way it went: a drawing that fails its check again and
  again is not paid for in every render. The old drawing stays, the page says so, and it can be asked for again in
  other words. One that could not be tried (the render's money, the drawing service) stays asked for.
-  **Told wherever it is drawn.** Every picture painted over the drawing is told the note, whichever step of the render
  paints it, and writes with the picture what came of it, so a render that stops there neither forgets the note nor
  draws it twice. Words the drawing service refuses are sent once: the page says so, and a picture the story needs is
  painted without them. A pose is drawn from the words it was first drawn from.
-  **A person brings their poses.** The poses the video uses are drawn again from the person's new picture, the others
  when a video next needs them; the price counts every pose in use. One pose can be asked for alone.
-  **A place brings itself as the story left it.** That picture is painted from the place's own, so it is drawn again
  after it: one more picture and check, not in the price shown. A sample draws nothing that was asked for.
-  **What cannot be asked.** The presenter (made by hand), the places they speak from (`PRESENTER_SET_KEYS`: the
  episode's own render paints them, and no story's would take the request up), a drawing not in use, and anything
  while a video of the channel is being made. A note may not name the real person a figure stands for: it is told to
  the painter, and a real person is drawn as a general figure, never a likeness (`REAL_LIKENESS_RULE`).
-  **Its money.** None by itself: one picture and its check for each drawing asked for, a few cents, in the render the
  owner confirms.

## SW-190: A story that is already made stays in its episode unless its owner decides otherwise (KI-968)

Date: 2026-12-25. Status: LIVE at `17869c0` since 2026-12-25 22:33 UTC (KI-968). Reversible: the code; no migration and
no stored data to change back.

-  **What is decided.** "Made" means that the story's narration is finished, or anything after it. The Judge of the
  running order never drops such a story, and at L0 it drops none at all: its owner is asked, and going on keeps the
  order as it stands.
-  **Why.** Story 1 is made before the order is judged (SW-040). The rule that let the Judge drop a story was written
  when nothing was made yet; kept, it could throw away paid work that its owner had approved.
-  **A finished render is offered until it is kept.** After "I will re-plan it" with nothing changed, and after a later
  render that failed, the earlier video comes back with its keep button.
-  **After a failed "Fix this" both ways on are said with their cost.** Retry goes on from what is already paid for;
  "Fix this" starts over. Nothing renders by itself.
-  **A story over its share of a full budget** is asked about again once the budget has room. More is never given
  without the owner's tap.
-  **A short script its owner approved stays.** Code no longer throws it out for being under the format's shortest
  length: the approval, on a page that says it is short, is the answer. The episode's running time is still asked about.
-  **Considered and not done.** Starting the failed render again by itself (it costs money). Letting the owner replace a
  made story after a cost warning, or take it out of the episode (left to the owner to ask for). Treating a story that
  is only narrated as untouchable for the running time too. Judging the order again because the Judge's text changed: it
  would be paid for twice.
-  **Its money.** None. No budget, cap or paid check changed.

## SW-191: A render waits for a silent service inside its try, and goes on without a check but never without a person (KI-969)

Date: 2026-12-25. Status: LIVE at `17869c0` since 2026-12-25 22:33 UTC (KI-969). Reversible: the code; no migration.

-  **What is decided.** One allowance for all services: 45 minutes of waiting in a try, at least 2 more each time a
  service answers again, 90 at the most. Then the try ends with everything kept, and the job's next try goes on from
  there. Only the last try goes on without an answer, and only where the answer is a check: the look judge, the check
  of a claimed defect, a redraw that was optional, a sound effect.
-  **Why.** A render costs hours and dollars, most faults pass within minutes, and a person missing from the finished
  video cannot be put back without another render.
-  **One picture or the whole service.** A picture that does not come is told from a dead service by whether the next
  one comes at its first ask. The one is left out and named, the other is waited for. A picture that ended
  three tries by itself is left out only by its owner's Retry, never by the job's own next try.
-  **A refused key or an empty account** is not waited for: the render stops at the first call and says what its owner
  has to do.
-  **Considered and not done.** Waiting without an end (a dead service would hold the only worker). A fresh 45 minutes
  at each answer (a service that comes and goes would never let go). Ending at the first fault, as before, which lost
  people. Drawing a person again for a defect nobody could check: it put an unchecked drawing in an approved one's
  place.
-  **The numbers** are `SERVICE_PAUSES_MS`, `SERVICE_WAIT_MS`, `SERVICE_AGAIN_MS`, `SERVICE_MOST_MS`, `FEW_ASKS` and
  `UNMADE_TRIES` in `modules/animation/src/stage/service-wait.ts`.
-  **Its money.** No budget or ceiling changed, and every repeat of a paid call asks the render's ceiling first.

## SW-192: A job waits for a service that is down, and a long job is ended only by tries that got nothing done (KI-970)

Date: 2026-12-25. Status: LIVE at `17869c0` since 2026-12-25 22:33 UTC (KI-970). Reversible: the code; no migration.

-  **What is decided.** A failure of a service is told from the job's own error. The first is waited for: 1, 5, 15 and
  then 30 minutes, counted from the last time the job got something done. The second is tried again after seconds, as
  before. An attempt of 10 minutes or more that got something done is given its try back, 8 tries at the most.
-  **Why.** A render works for hours and pays for its answers. A fault of a minute must neither end it nor make it pay
  twice, and three faults in ten hours are not three faults in a row.
-  **Considered and not done.** Raising `JOB_MAX_ATTEMPTS`: it would repeat real errors too, and it is the owner's
  setting. Lowering the attempt's number to give a try back: that number is what keeps an earlier worker from writing
  over a later one's job. Counting a stored part of the video in a database column: it needs a migration, and the
  running attempt can note it itself.
-  **Something done is something kept:** saved progress, a stored part of the video, a drawing, a sound, a take. A paid
  answer that is thrown away is not: counted, each of eight tries would have paid for one more of it.
-  **A file that could not be read is an error,** never "not there": only the storage's own "no such file" is.
-  **A narration waits too.** A part the service did not answer for stays to be made. Paid audio that could not be
  stored is kept in memory for the next try; after a restart of the server it is made, and paid for, once more.
-  **Its money.** None. No budget, ceiling or prompt changed.

## SW-193: Research waits out short trouble, and a person's reason for rejecting it steers the next round (KI-971)

Date: 2026-12-25. Status: LIVE at `17869c0` since 2026-12-25 22:33 UTC (KI-971). Reversible: the code; no migration, and
saved progress stays readable.

-  **What is decided.** What a search or a reading lost to a passing fault is asked again in the same run, and then by
  the job's own tries with the service's raw error, so that the Director asks the owner and does not replace the story.
  The last try goes on without what is missing, so research always ends.
-  **The owner's notes.** The research step reads the notes people wrote at its gate itself, whichever button sent them:
  the newest three, in full, never the Judge's. They reach the plan, the choice of sources and the synthesis as a
  request and not as evidence. Nothing new is stored, and notes written before this count too.
-  **An error in mid-answer** is judged by its type, because it carries no status.
-  **The research prompt's version stays.** Raising it would make every kept reading be paid for again, and the reader's
  prompt has not changed.
-  **Considered and not done.** Failing at the first fault. Keeping half of the searches as a saved step (all twelve
  cost about US$0.19). Putting the notes into the project's editorial brief, where the Judge's brief and client orders
  keep other things.
-  **Its money.** No new paid check, budget or cap. Longer quotes and notes add cents. Rejecting research now says the
  price of the next round before it is bought.

## SW-194: A story made after others aims at the time the episode has left, and the aim never blocks a script (KI-972)

Date: 2026-12-25. Status: LIVE at `17869c0` since 2026-12-25 22:33 UTC (KI-972). Reversible: the code; for one story,
remove `aimMaxMinutes` from its project's metadata.

-  **The sum.** The episode's longest running time, less the presenter's parts, less the stories already written, shared
  by the stories still to write, in whole minutes, never under 5 or over 7. For the pilot: 4 to 6 minutes, aiming at
  5:00.
-  **Why an aim and not a limit.** A script that fails the length check cannot be approved by anyone. With 6 minutes as
  the project's own maximum, a story of 7:13 would be stuck. The prompts, the planned times and the warning use the aim;
  what blocks a script stays at 7 minutes and a fifth.
-  **A cut is exact.** A length the Director cut a script to is held by every version made from the cut one. It is never
  more than the longest length that can be approved. The version before the cut can be restored.
-  **Pauses are held to the aim too.** A story whose words alone reach it may still add 10 seconds, so that it is not
  read flat.
-  **Where the owner's notes go.** What was said about a finished video goes to the storyboard, never to another story's
  writer. What was said about a script is told to the others as general advice.
-  **Considered and not done.** A paid extra step that shortens an over-long script: a new cost, for the owner to
  decide. A shorter aim while nothing is written yet: it would pull an episode towards one story more. Minutes a person
  set win over the aim.
-  **Its money.** None.

## SW-195: How figures are said is decided by rules in code, and a corrected name is recorded again only where it still counts (KI-973)

Date: 2026-12-25. Status: LIVE at `17869c0` since 2026-12-25 22:33 UTC (KI-973). Reversible: the code; no migration.

-  **Rules, not a model.** Free, the same every time, and held by a table of phrases. A four-digit number is a year
  unless something shows that it is counted. A sum before the thing it describes is singular ("a five million dollar
  painting"), before a verb plural ("the five million dollars vanishes"); where the word may be either it stays plural
  and is named for a listen.
-  **Two sums joined by "to"** share the scale ("$5 to $10 million"). After "from", when both carry a sign and the
  second is more than five times the first, each keeps its own ("from $45 to $450 million"); a stated range shares it.
-  **Corrected names.** Each take is compared with what a new take would say, so nothing new is stored. A difference
  stops approval only at the voice review. Once a storyboard is timed on a narration, or the presenter's parts are
  made, no new take is offered: it costs cents, and would undo finished work or never be heard.
-  **At most five takes are named to hear,** guesses first.
-  **Considered and not done.** A model's check of every reading (a new paid step). Stopping approval on every guess
  (too many stops). Recording again by itself when a name is saved (it spends without a yes).
-  **Its money.** None by itself; a part recorded again costs a cent or two, and the page says so before the tap.

## SW-196: After a failed check the first button asks for new answers and is told what failed; after any other failure Retry stays first (KI-974)

Date: 2026-12-26. Status: LIVE at `4a7bde1` since 2026-12-26 05:08 UTC (KI-974). Reversible: the code, while no script
job runs (the prompt version of a story's script goes back too); no migration.

-  **Why.** Retry reads the saved answers again. That is right when a service was down or the money ran out, and
  useless when the answers themselves were refused.
-  **Only what failed is written again.** Sections with a fault go back with their reasons; the others stay, and a
  warning is left alone. The question before the tap names the sections and the usual cost.
-  **The presenter's lines are changed by section with a brief,** not by hand, and the title line is not rewritten on
  its own: the title is spoken word for word.
-  **A paid fix names the version it is for.** A page sends the newest version it shows, and the server refuses when a
  newer one is there; the studio's own steps do not send one.
-  **An episode's story plans its storyboard on its approved narration only.** A preview storyboard or a render of one
  is refused by the server.
-  **Considered and not done.** Clearing the saved answers when a check fails: finished paid work would be bought
  twice. A repair that starts by itself: it costs money, so its owner taps. One button that rejects and writes all of
  the presenter's lines again: it throws away the good ones. A tick that accepts a finding about the episode's title:
  that is its owner's to decide, and the page says so before money is spent. A second price list in the web app.
-  **Its money.** No budget, cap or paid check changed. Every new paid button says its usual cost and asks once.

## SW-197: A story is recorded whole, from one button that says its price, and only when its episode is ready for it (KI-975)

Date: 2026-12-26. Status: LIVE at `4a7bde1` since 2026-12-26 05:08 UTC (KI-975). Reversible: the code; no migration.

-  **One way.** A part of an episode is never led to an audition, a preview storyboard or a render of a part. The
  presenter's lines are read, recorded, heard and approved, and then lead back to the episode.
-  **A wait is said, not hidden.** Until the running order and the running time check are done, the story's card says
  what it waits for, in the words of the episode's page, and offers nothing to pay for. The episode may still shorten
  the script, and a recording made before that would be paid for again. The tabs stay open: its owner may go ahead.
-  **A paid tap names its price.** A voice with no price has no button on the card.
-  **Which video counts.** One asked for after its storyboard was approved, or one the episode has.
-  **Raising a channel's level asks first,** with what starts and the estimate of the stories in work.
-  **Considered and not done.** Offering the recording during the wait with a warning; closing the tabs; a button that
  says "cost unknown"; no second question before recording (one stray tap would start a paid job).
-  **Its money.** No budget, cap or running cost changed.

## SW-198: One rule for whose turn it is, the one the episode's page uses (KI-976)

Date: 2026-12-26. Status: LIVE at `4a7bde1` since 2026-12-26 05:08 UTC (KI-976). Reversible: the code; no migration.

-  **Why.** Home, the badge, Operations and the story's pages disagreed because each had a query of its own. They now
  take their items from the loader of the episode's page. The rule is not written again in SQL; what is read is shared
  for 3 seconds (`BOARD_SHARE_MS`).
-  **What an open question asks is one card,** the names to check included, so nothing is counted twice. A paused
  channel's stories make no cards. An episode counts as one running production. One that cannot be read is a card, not
  silence.
-  **Start times are said, end times never,** until three first renders have been measured. "Started again" is told by
  what the job had recorded before its present start, not by its count of tries, because a deploy hands the try back.
-  **Considered and not done.** Correcting Home's sentence only (the badge and the alerts would stay at zero). A fast
  query of its own (a second copy of the rule).
-  **Its money.** None.

## SW-199: On a channel with people in every shot, the planner is told last what its stage can draw; new checks warn and never block (KI-977)

Date: 2026-12-26. Status: LIVE at `4a7bde1` since 2026-12-26 05:08 UTC (KI-977). Reversible: the code, but the two new
warning names (`WRITTEN_DEVICE`, `NO_PERSON_LISTED`) have to stay: a storyboard saved with one cannot be opened by code
that does not know it.

-  **Told after everything else,** because the look's notes, the story and the script ask for words on screen, and the
  last instruction is the one that counts.
-  **A repair sees each shot whole.** A field it empties is given back. After words that a person typed only the
  purpose, the description and the place are, and the rest is noted: undoing its owner's words is the worse fault. A
  place goes only where the words take it away or move the shot.
-  **Considered and not done.** Forbidding every caption: some rules still ask for one, and a plan could then be
  blocked with a paid re-plan as the only way out; a doubt spoken over a chart now counts as its caption. Code that
  adds a person to an empty shot: one more paid drawing each. Refusing a repair that loses something: the fault would
  stay. Two looks of one person told apart by 15 years, or by prison clothes against silence: one man would get two
  faces (KI-926).
-  **Its money.** The Judge reads up to 48,000 characters of a storyboard and of a render, 24,000 as before for the
  rest: the same single call, about US$0.03 dearer. The repair that was already in the budget (about US$0.16) may be
  used a little more often. No new paid check or cap.

## SW-200: A word never costs a story its people or its things (KI-978)

Date: 2026-12-26. Status: LIVE at `4a7bde1` since 2026-12-26 05:08 UTC (KI-978). Reversible: the code; a cast already
kept for a story stays as it was made.

-  **Who is a group** is decided by the storyboard's cast kind and by the noun of the name. A real person is always
  one.
-  **Wording that denies writing ("no lettering") or dictates it ("reading WANTED") is cut,** and the person, the
  thing, the place or the pose stays. What a person does (writing, reading) is never cut. The painter's own "no text"
  words and the picture check stay as they are.
-  **Over the limit of 12** third and then second members of groups go first, then whoever is in the fewest staged
  shots, never a person already drawn.
-  **A pose that a scene stages is drawn,** also where nobody ordered it.
-  **Why now.** A story keeps its cast from its first render on, so a wrong cast would stay for stories 2 to 4.
-  **Considered and not done.** Keeping the refusals and telling the art director to avoid the words: the prompt
  itself asks for "no text", so careful answers were punished. Ranking by who alone plays a part: one-shot witnesses
  could push out the only robber. A higher limit (more paid pictures). Dropping a whole clause that names a badge
  (lost uniforms).
-  **Its money.** About 25 to 30 more pictures a story, roughly US$1 to 1.50, inside the render's ceiling and in the
  estimate.

## SW-201: The name check lets ordinary words go and stays strict on names, and one "go on" at a length holds (KI-979)

Date: 2026-12-26. Status: LIVE at `4a7bde1` since 2026-12-26 05:08 UTC (KI-979). Reversible: the code; the new stored
fields are optional.

-  **Why.** A wrong alarm costs a paid repair and bends a good line. A made-up name in the video is worse, so the
  check still blocks.
-  **A word that the dossiers also write in lower case, a plain opening word, a common noun or a noun for an idea is
  no name where a line opens on it.** A noun that is a person's name too (Law, Hope), known only with a capital, is
  one unless "is", "was" or the like follows.
-  **The three length checks are one question.** An answer holds for the same running order up to a minute or 5%
  further out, whichever is more. A check that was carried is no answer itself, so the length cannot creep.
-  **Considered and not done.** The name check as a warning (a made-up person could reach the video). Allowed words
  alone. A list of verbs for people called Law or Hope (no list holds every verb). Carrying a "go on" without a limit
  (a much longer episode is a new question). A spare, unused fact for the ending (after the pilot).
-  **Its money.** No budget or cap changed and no new paid check. The writer also reads the stories' narration, a few
  cents. A cut-off answer is asked for once more inside the job's ceiling.

## SW-202: The painter is told what the person does and what the thing is, and only new stories get the new words (KI-980)

Date: 2026-12-26. Status: in code, not yet deployed (KI-980). Reversible: the code; approved drawings stand.

-  **Only new stories** get the better words in their first requests. New words for an older story would paint again
  what it had rejected. Second tries are better told for all of them.
-  **A thing plainly of another kind** is drawn once more, then kept and marked: a shot without its thing is worse. An
  approved drawing stands against such a picture, except where its owner asked for it again and has not had it.
-  **The owner's note may change what a thing is,** so the check is told the note, and the second try no longer names
  the old thing.
-  **A description decides over a name** (Black Hawk is a helicopter). A make with no plain word keeps its whole name
  where the description says only looks.
-  **Which way a pose faces is noted and fails nothing.**
-  **Considered and not done.** New words for every story. Failing poses that face the wrong way. A second paid check.
  Near views for maps and far places. Letting an owner's note win for ever (a later redraw could replace a good
  drawing with a wrong one).
-  **Its money.** No new kind of paid call. A thing of the wrong kind can cost one more picture and its check, inside
  the three-picture round and the render's limit.

## SW-203: Code, not one more paid check, sees that a new story's shots have what they promise (KI-981)

Date: 2026-12-26. Status: in code, not yet deployed (KI-981). Reversible: the code; drawings made by it stand.

-  **Only what the storyboard lists itself** is added, and only when a must-show or the stressed words name it. A thing
  that its place or its people have in their words already is left to them, unless the shot has it held, carried or
  stolen.
-  **A size is a first guess** from a short table by the noun. An unknown thing stays at 0.2 of a person, and a vehicle
  whose kind cannot be read is not added: a toy car is worse than a note.
-  **The new sizes are for new stories.** Among the large kinds they would change story 1, whose picture is finished.
-  **Two things of one kind stay two:** the robber's car is never taken for the bank's.
-  **A horse and its cart are one thing.** They are one drawing, as tall as the animal, for the painter's check wants
  exactly one object. Two loose things joined by an "and" are two drawings. Toys, signs and pictures of a pair are not
  one, and a "Horse" and a "Cart" the storyboard lists apart stay two.
-  **Considered and not done.** Adding every listed object (too many drawings). Judging a thing by any word of its name
  (a roof ladder is no roof). Letting the art director's own size stand without a limit.
-  **Its money.** About US$0.035 for each drawing added, never past 16 things a story, inside the caps as they are.

## SW-204: A scene is staged again with what it had, and only new stories get the new words (KI-982)

Date: 2026-12-26. Status: in code, not yet deployed (KI-982). Reversible: the code; files it leaves are harmless.

-  **One mark for new stories** covers the new words for the choreographer, the director and the look judge. Raising
  the versions for everybody would pay for story 1's kept staging again. The mark is not raised between story 2's
  first render and the end of the pilot, for the same reason.
-  **Every note stays:** what a scene was sent back with goes through all rounds, the owner's and the director's.
-  **Nothing is said as certain that the stage may change,** such as which way someone faces beside a danger.
-  **Considered and not done.** A low score forced for three like scenes (the director names it, and decides). A new
  pose at a reveal (each is a paid picture). Failing a render whose sound record cannot be stored (a note only).
-  **Its money.** About 20 to 30 thousand more input tokens a story, an estimate. The price shown before a render
  allows 1,300 characters for each scene staged again. No budget, bar or number of rounds changed.

## SW-205: Movement and sound are steadied in the renderer, with no new words and no new look (KI-983)

Date: 2026-12-26. Status: in code, not yet deployed (KI-983). Reversible: the code, while nothing renders.

-  **The sway comes from the person's name and the video's clock,** as a video is drawn in pieces that do not know their
  neighbours. Blending over the cut would need the neighbour's data.
-  **"Never above the music" stays,** except where the music itself rests (more than 6 dB under its cue's middle).
  Without the rule sound covers the music; held everywhere, it made the sound vanish.
-  **A person turns only when nothing is in doubt:** a wrong turn looks worse than none. A word the rule does not know
  counts as a name, and nobody seated turns.
-  **A thing lies on the top its drawing shows,** in new stories: as wide as the table is drawn, at its upper edge. What
  is staged at the foot of the furniture stays on the floor.
-  **The presenter blinks only with the lively mouth,** so other channels keep their finished segments. The narrator's
  size and side are untouched.
-  **Its money.** No new paid step. Stored pieces of a render are drawn again once.

## SW-206: Every finished story can be sent back in the owner's own words, with the price said first (KI-984)

Date: 2026-12-26. Status: in code, not yet deployed (KI-984). Reversible: the code. First answer any open question
whose box already holds the owner's words: older code cannot read it.

-  **The words go to the render** as fixes for every scene, with the scene's key beside each time or scene number.
  Which scenes are staged again stays as in KI-896.
-  **The owner is asked for what the render needs:** up to twice its estimate, at least US$2 over it, and never more
  than one render may cost (`renderNeedUsd`). The estimate counts each drawing once, and those that fail their check
  are drawn again: story 1's fourth render was estimated at US$12.12 and came to US$23.80. Both figures are said
  before Send and in the question. The grant that books an overspent share is larger, but it adds only that amount to
  what the episode has set aside. A yes belongs to one change and one price.
-  **A finished video is not lost by asking.** Every question a fix can lead to also offers to keep it. Only a
  finished new video takes its place, and the form says so before Send.
-  **A new video replaces one in the episode** only on the owner's tap, and only while the episode is made.
-  **Considered and not done.** A new storyboard from the words (dearer, and it changes more than was asked). Raising
  a share or the episode's budget by itself (the owner's money). Staging only the scenes named (changes KI-896; a
  question for the owner after story 2's first report). Taking every new video by itself (it could replace one the
  owner kept).
-  **Its money.** No budget, cap or ceiling changed, and no new check.

## SW-207: The rehearsal taps as the owner does and stops at the last approval (KI-985)

Date: 2026-12-26. Status: in the repository; nothing of it runs in the product (KI-985). Reversible: the scripts.

-  **Why a rehearsal:** the parts are tested one by one, and the gaps lie between them. It takes its words, prices and
  button states from the code the pages use, so a missing price or a button that is off shows up by itself.
-  **Considered and not done.** A browser on the pages (truer, but slow and fragile on a small machine). More tests of
  single parts (they do not meet the stops in the owner's order).
-  **Nothing kept is emptied by mistake:** a finished pass goes only with `REHEARSAL_RESET=1`.
-  **What cannot be compared is listed,** never left out: a report that claims more than it checked is worse than none.
-  **Its money.** None: every service is a stand-in, marked as such. About two hours of a small machine a pass, by hand.

## SW-210: Captions are cut where the sentence reads best, and a finished story gets a lighter copy to watch (KI-988)

Date: 2026-12-26. Status: in code, not yet deployed (KI-988). Reversible: the code; burned pictures are made again at
the next assembly, and stored copies are still played.

-  **The cheapest way through a sentence,** between the breaks that must be there (its end, a cut, a pause of half a
  second), at most 34 characters and 8 words. Dearest first: a break inside a number, a date, a time or a name, and
  a word alone; a caption under 0.7 seconds; ending on a word that leads on; uneven lengths. The two lines are chosen
  by the same costs.
-  **The words of a script are read in one place** (`packages/core/src/written-words.ts`), so the picture, the caption
  files and the page agree.
-  **The lighter copy** has the settings of a cut's copy and is made at a read of the episode's page, not in the render
  job: it holds no render up, and none is started while a render or an assembly waits or runs. Assembly, the Judge and
  publishing use the render itself.
-  **Considered and not done.** Repairing only the leftover word (it moves the fault to the caption before). A higher
  cost for a lone word (more lines then end on "the").
-  **Its money.** None: about 170 MB of storage for story 1's copy (an estimate).

## SW-211: The last page before publishing shows what goes out and what a change costs, and one tap starts nothing (KI-989)

Date: 2026-12-26. Status: in code, not yet deployed (KI-989). Reversible: the code. In part:
`EPISODE_PACKAGE_MAX_TOKENS` in `packaging.ts`, `UPLOAD_QUIET_MS` in `apps/api/src/episode-final.ts` and
`ACCOUNT_CHECK_WAIT_MS` in its route.

-  **YouTube is asked from the open page,** at most once a minute and for at most six seconds, so a slow YouTube never
  keeps the page closed.
-  **Only a sign-in that Google says has ended marks a channel as broken.** A refusal of the studio's own key leaves it
  connected, as it works again once the key is put right. If the key was changed for good, the owner is told to
  connect again.
-  **What a change costs** comes from the story's own whole runs with their failed tries, else the usual figures, else
  "not known yet". What is shown uses the newest render of the whole; what is said the dearest, as a new storyboard
  keeps no scene. A run of only a part is never counted; for some of the presenter's parts the figure is "at most".
-  **Considered and not done.** Asking YouTube inside the approval. A counter of bytes. An estimate for the presenter's
  parts (a guess). Raising the amounts granted for a fix (the owner's decision).
-  **Its money.** The packaging answer may be 12,000 tokens long (it was 6,000) and is asked once more if it is cut
  off: about US$0.24 of output a call at most, three calls at worst, near the unchanged estimate of US$0.75.

## SW-212: An upload is sent only when it is certain that YouTube holds no copy (KI-990)

Date: 2026-12-26. Status: in code, not yet deployed (KI-990). Reversible: the code; the new events are ignored by older
code. Not to be deployed while an upload runs.

-  **In doubt nothing is sent.** Cut off before all of the file was read means that no video is there: it waits and
  starts again. All of it read and no answer means doubt, and the owner looks first. The doubt belongs to the episode,
  not to one cut.
-  **A connection has the upload and the channel permission, or it is not saved.** The one for statistics is only
  logged.
-  **Tries.** 12 for YouTube's own faults, 4 for anything else, as a full disk is not cured by waiting. A limit uses
  none and ends at its 12th answer.
-  **Considered and not done.** 12 tries for every fault (hides one that only a person can fix). An endless wait for
  the quota (each try fetches the whole video again, and the owner cannot approve or send back meanwhile). Working out
  when Google's day ends (a look every six hours is enough).
-  **What each wait was for** is an event of a new type, `PUBLICATION_UPLOAD_WAIT`, not a new step of
  `PUBLICATION_UPLOAD_STEP`: older code reads a step it does not know as doubt, and would fail the upload after a
  rollback.
-  **Its money.** None.

## SW-214: A story's preview counts as its storyboard when it was planned on the whole recording (KI-992)

Date: 2026-12-26. Status: LIVE at `3efc021` since 2026-12-26 01:18 UTC (KI-992). Reversible: the code; no migration.

-  **The rule.** An episode's story is made when a render exists of its whole storyboard. Whole is one the project's
  own planning step made, or one planned as a preview on a complete recording of the whole script, as the pilot's
  story 1 was. A preview of some lines, or of a recording with parts missing, never counts. An approved storyboard of
  the planning step always wins, however new the preview.
-  **Only for an episode's stories.** A film's storyboard is approved at its own gate, and its previews stay previews.
-  **One place.** The rule is written once, in `packages/database/src/whole-board.ts`, for queries and for SQL, and
  every lookup uses it. KI-927 had put the same condition by hand in a dozen files, and none of them asked how story 1
  was stored.
-  **Where such a story stands.** It is read as standing at its approved storyboard, though its project still says
  VOICE_COMPLETE, while that storyboard is of its current approved recording. Once it is recorded again, it is to be
  planned again.
-  **Considered and not done.** Correcting story 1's two rows in the production database: one careful change, but it
  needs the owner's yes and a backup first, and any later story made that way would meet the same fault. Asking the
  owner to plan story 1 again: a second storyboard and a second render of a finished story, about US$25.
-  **Tests use the real shape.** The fixture `rendered` makes a story either way (`asPreview`), and the test of the
  way through the pilot runs with both.
-  **Its money.** None.

## SW-215: The studio may suggest how names are said, only on a tap that shows its price (KI-993)

Date: 2026-12-26. Status: in code, not yet deployed (KI-993). Reversible: the code.

-  **It approves nothing at Manual.** From "Two gates" up, with the Autopilot on, the tap follows the Autopilot's own
  rules, and the page says so first.
-  **A way of saying a name that the episode already uses is offered free.**
-  **Only names a recording waits for are asked about** or decided together. The voice profile's own rule stays in force
  until the owner overrides that name by hand.
-  **Considered and not done.** Suggesting by itself at Manual (a new cost nobody asked for). Copying the episode's
  reading without a tap (the owner decides there). An "are you sure?" before five cents (the price is on the button).
  Hiding the names no recording waits for (they can still be decided by hand).
-  **Its money.** About US$0.05 a tap: the estimate the budget check already used, not a measured price. Each call is
  written down before it is made, one at a time for a project and language, so two taps make one call. The price of a
  Retry says "about", as a restart or a longer respelling can add to it.

## SW-216: Paid research is never thrown away: the owner is asked, the cheaper way first (KI-995)

Date: 2026-12-26. Status: in code, not yet deployed (KI-995). Reversible: the code; no migration, no setting.

-  **At L0 a research that falls short holds the episode and asks.** The cheaper way comes first (write it up again,
  about US$0.75), then look for more. Another story can be chosen by name at any time. From L1 up nothing changes there.
-  **An important remark** that is left to a person, or that only marked its facts, is a question at L0. No later step
  checks a mark, so it must not count as settled. From L1 up the first still fails the check, and the story's writer is
  told of both.
-  **A fix goes only to the facts it names.** Where that is unclear the code marks them and does not guess: removing a
  proven fact is worse than asking.
-  **Considered and not done.** Raising the version of the research's instructions (saved work would be paid for again).
  Letting code change a verdict from the words of a quotation. Failing the check on a mark or on a missing ending.
  Offering both ways in one question (a hold carries one "go on").
-  **Known cost of a new title.** A story with a finished video that gets a new title would have its scenes staged again
  once the kept staging is switched on; the page says so.
-  **Its money.** No budget, cap or ceiling changes, and no new paid check.

## SW-217: A plan is mended where there is one right answer, and refused only for what would mislead a viewer (KI-996)

Date: 2026-12-26. Status: in code, not yet deployed (KI-996). Reversible: the code; saved plans read either way.

-  **Labels.** A label becomes the one its claim's verdict requires, never a firmer one. More careful words are kept,
  and every repair is noted in the plan.
-  **What still stops a plan:** an unknown claim, a myth told as fact, and an invented name or figure in what is heard.
-  **What only warns:** an unknown name in a heading, a setting or a picture note, because a capital there often names
  nobody. It goes on the list of what the pictures must not show.
-  **A place or a time that the evidence does not give** is told as a reconstruction, not refused.
-  **Considered and not done.** A second paid check of the plan. Only warnings for all names (inventions would be
  spoken). Reading every word in -y or -ed as ordinary (it hides "Sydney harbour"); ordinary words are a list, and one
  that is missing costs a warning.
-  **Its money.** No new call. The planner's instructions changed, so a planning run that is half done at the deploy
  would start those steps again: the deploy waits until none runs.

## SW-218: The script check stops a sentence only when it is likely wrong (KI-997)

Date: 2026-12-26. Status: in code, not yet deployed (KI-997). Reversible: the code.

-  **A false stop costs a paid rewrite and may spoil a good line; a lie that passes costs more.** So what may be right
  becomes a note, and what is unclear in a doubt or a thought keeps its stop.
-  **What still stops:** a doubtful claim told as fact; a doubtful sum told as fact, whatever its coin; a thought the
  evidence does not give to that very person; a doubt that is about something else.
-  **Planted lies hold the line:** `testing-lies.ts` has for each rule the honest sentences and the lies beside them. A
  rule is loosened only while each lie is still caught.
-  **Considered and not done.** Turning the rules into warnings. Adding a missing claim by code (a guess). Keeping any
  change of a reviewer that turns up a fault elsewhere: only the fact checker's correction of a serious one is kept.
-  **Its money.** None: no prompt, budget or paid check changed. Fewer false stops mean fewer paid rewrites.

## SW-219: A paid answer is mended in one place, and the same rules judge it afterwards (KI-998)

Date: 2026-12-26. Status: in code, not yet deployed (KI-998). Reversible: the code; no saved work depends on it.

-  **Always on, for every caller:** slips of JSON that can be read in one way, characters the database refuses, words
  that differ from their list only in capitals, spaces or hyphens, rounding errors, empty texts.
-  **By leave of the module that asks (`mayMend`):** cutting a list of remarks, dropping unknown keys, reading "0.42" as
  a number. Never cut: risks, shots, scenes, people, things. An eleventh risk may be the one that stops the work.
-  **Considered and not done.** Guessing the nearest word. Taking a score of 11 for 10. Filling in what is missing.
  Closing an answer that was cut off. Sending a bad batch answer to the batch again (billed without the job's cost
  check, with another wait).
-  **Its money.** The storyboard may ask twice in one try, always behind the job's cost limit; no budget or cap changed.

## SW-220: Stories are told, not footnoted, and a slip of form costs no paid answer (KI-999)

Date: 2026-12-26. Status: in code, not yet deployed (KI-999). Reversible: the code; saved scripts read either way.

-  **A story says once, early, who it comes from.** Then one plain word that fits the claim's verdict carries the
  doubt. A source is named again only where accounts disagree or a real person is accused. The story's checks for
  this are warnings and never block.
-  **For the presenter,** a slip of form with only one reading is mended by code and listed; the rest goes to the one
  paid repair. A claim added for a name must give the whole name, and excuses no figure, date or quotation.
-  **Years in words** that no claim gives, and "years later" between two cited years, are warnings. Other loose figures
  are refused.
-  **The tagline.** A new presenter script without it in the introduction and the sign-off cannot be approved until it
  is back. Clearing the tagline in the channel's settings turns this off for scripts written after that.
-  **Considered and not done.** Blocking a script with too many sources (rewrites for style). Dropping the words of
  doubt (a doubt must stay). Letting code mend figures (a number in the wrong place is a wrong number). A translation
  field in the research, and titles on screen from the presenter's writer (both later).
-  **Its money.** No new call and no higher limit. The presenter's fact check also reads the stories: an estimated
  US$0.03 to 0.04 more a run.

## SW-229: The owner chooses the next story, and stories are made one after another (KI-1008)

Date: 2026-12-26. Status: in code, not yet deployed (KI-1008). Reversible: see the last point.

-  **At the stop after a finished story** the main answer makes one named story; "Make all the others now" is the
  second. The stop of the first story is used again after every story but the last.
-  **Why.** The owner wants to pick the order, and to put right what they notice before they pay for the next story.
-  **How it is kept.** In the owner's answer itself (the story kept and the one asked for), so there is no new column.
  The stored ranks are handed out again so that "story 2" is the same story on every page. The order in which the
  episode tells its stories does not read them.
-  **Names, not numbers** (with KI-993). On the episode's page the stop names the story by its title; among other cards
  it is "the first story", then "story 2".
-  **Considered and not done.** A second kind of stop (two mechanisms to keep right). A stop to read each script: at
  this channel's level the owner approves each one on its own page anyway.
-  **Its money.** No budget, cap or share changed, no new paid check. The room is checked for the one story that starts.
  At this channel's level nothing starts by itself that did not before. Above it, the story's later steps follow by
  themselves, and the question says so.
-  **To undo:** "Make all the others now" at any such stop. The code can be taken out only while no episode is between
  two stories made one at a time: the older code would count one story too many.
