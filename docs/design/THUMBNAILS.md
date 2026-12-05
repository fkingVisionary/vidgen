# Thumbnails: the banner over the scene, and the big reaction

Decided by the owner on 2026-12-06 (SW-035), built by THUMB-1. Code:
`modules/judge/src/thumbnails/` (the composers, the banner, the figure, the
painted scene), `modules/judge/src/packaging.ts` (the episode Packager),
`brand/say-what/costumes/` (the costumes), `apps/api/src/thumbnail-preview.ts`
(the Sample page's preview).

The owner sent two sets of pictures: their own drafts, and another channel's
thumbnails as an example of what works ("very strong ... because of the
recognisable character"). The drafts are the target for the first style. The
other channel shows a principle (one recognisable character, huge, reacting),
not something to copy: see "What we never copy" below.

## The two styles

Both are 1280×720 PNGs, drawn by code from the brand's own vector art over one
painted scene per episode package. Every word is set by code, never painted.

### banner-scene (the owner's drafts; Say What?'s default)

- **The scene** fills the frame (cover fit, the picture's most striking part
  kept), a little more saturated.
- **The presenter** is drawn from his approved pose file, with the face of the
  expression the Packager chose swapped in from its head file. He is big on the
  left third: his casing is 48% of the frame's height, his casing's left edge
  1% in from the left, his antenna tips 3% down from the top. He is cropped at
  the waist by the frame's bottom. A soft shadow (his own shape, blurred, a
  little down and right) and, over a near-black scene, the white sticker halo
  (SW-013) keep him off the background.
- **The banner** is a yellow (`#FFD700`) torn-paper polygon from his head's
  right edge (at least a third in) to 97.5% across, between 4% and 60% down,
  turned 2.5° anticlockwise. Its tear is seeded: the same seed draws the same
  banner, another seed another one.
- **The words**: two to four, in heavy black capitals of the channel's
  thumbnail font. The key word has a line of its own and is the biggest (at
  most 200 px). The words before it sit on a black strip above, the words after
  it on a black strip below, white on black, at most half the key word's size
  (the drafts' white-on-black lines). Bebas Neue has no italic, so the words are
  slanted 11° and thickened with a stroke of their own colour.
- **The red brush stroke** (`#E53935`) runs under the key word: full width
  until 55% along, then tapering to a point, with a slight upward sweep.
- Long words shrink to fit their region and are never clipped: every word stays
  inside the frame with a margin, turned with the banner.

### big-reaction

- **Nothing at the sides.** No side figures: the owner's call ("those little
  characters in the corner take away from the thumbnail"). The head, the
  banner and the story's place are the whole frame.
- **The scene** is only lightly softened (1.5 px), brighter (1.08) and more
  saturated (1.2), so the story's place reads at the sides; a warm radial lift
  behind the head (a radius of 55% of the frame's height) makes the face pop
  and fades out before the sides.
- **The head** (antenna tips to the casing's bottom) is 69.5% of the frame's
  height, the top of its range (55% to 70%), so it carries the frame with the
  sides empty; centred at 54% across: slightly off centre. His face is the
  strongest reaction the Packager picked (shocked, excited or skeptical before
  neutral; shocked by default).
- **The costume** (one of the eight below, or none) sits on his head, drawn
  from its own vector file; the antennae come through or beside it.
- **The banner**: the same paper, one line of one or two words across the top
  (7% to 93% across, at most 230 px high, turned 2°), with the red stroke.
- **His crown** (the costume's top, or his casing's) is a third of the paper's
  height above the paper's bottom: the head overlaps the banner's lower edge.
  The paper is drawn under him and the words over him, so no word is ever
  hidden, and his antenna tips never rise into the words.

### On a phone

Both styles are checked at 320×180 and 168×94 (the deliverables' phone grids).
The key word reads at both; the support lines read at 320×180; the presenter's
face and the costume read at both.

## Principles

- **One recognisable character, big.** The presenter is the channel's face: the
  same vector art in every thumbnail, on-model, never redrawn by an image model.
- **Few words, one of them huge.** Two to four on the banner, one or two on the
  big reaction. The key word is the twist ("THE TRAIN THAT / DISAPPEARED").
- **Honest words.** Every layout's words are checked like a title: the claims
  they cite, their figures and their names (the pays-off check, §10.4). The
  checks count words per layout: banner-scene 2–4, big-reaction 1–2, never more
  than the channel's `maxWords`.
- **The scene sells the story, the character sells the channel.** The painting
  is the episode's most striking moment; the left third and the upper left are
  kept simpler for the presenter and the banner.
- **Our own treatment.** Our mascot, our palette (yellow, black, white, red),
  our fonts, the owner's banner.

## What we never copy

From any other channel, and from the example the owner sent in particular:
its character or anything like it; its caption treatment (white outlined
capitals across the top edge); its artwork; any distinctive expression of its
own. The standing rule: do not reproduce any unrelated channel's mascot,
thumbnail, artwork or distinctive creative expression. The big reaction is a
general device (a huge reacting face); ours is drawn with our presenter, our
banner (not outlined caps), our costumes and our scene.

## The painted scene

- **One image-model call per episode package**, through the channel's own
  image model (`production.imageModel`) and the existing image provider; no new
  provider or key. Task `studio.package.scene`, prompt version
  `thumbnail-scene-1.0-2026-12-06`, 1280×720, seeded by the cut.
- **The prompt** asks for a detailed, dramatic comic-ink illustration of the
  episode's most striking moment (the story the thumbnails show, its title and
  the claims their words cite), rich colour, the subject large on the right
  two-thirds, the left third and the upper-left band simpler, no text or
  lettering of any kind, no large human faces, no mascot, 16:9.
- **Both new layouts reuse it.** It is recorded in the frame project's ledger,
  so it counts in the episode's spend.
- **Its cap is $0.30 a package** (`SCENE_PAINT_CAP_USD`). It is priced before
  the call: a model that cannot be priced, or a price over the cap, is not
  called.
- **A failed, refused or capped painting falls back** to today's base (the
  story's key art), says so in the package's notes and in each variant's
  `scene` record (`source: 'fallback'` with the reason), and both layouts are
  still drawn.
- Tests paint with the MOCK image provider; its picture is labelled "MOCK
  painted scene".

## Topic costumes

Eight vector pieces drawn in the master's units (1000×1400) on the brand's
rules: a thick black outline (`#0B0B0E`, 20 units), flat fills, the palette.
Each sits on his head inside the head's own group, so it turns with the head;
the antennae come through it (`data-antennae="over"`) or, for the goggles,
stay behind (`"under"`). The mascot's own art (master, heads, poses) is never
changed: the costume and the face are swapped in when the thumbnail is drawn.

| Key | Costume | Topics the Packager is told it suits |
|---|---|---|
| `detective-fedora` | Detective's fedora | mysteries, crimes, cold cases, swindles |
| `explorer-hat` | Explorer's pith helmet | expeditions, lost places, ancient sites, jungles |
| `miner-helmet` | Miner's helmet with a lamp | mines, caves, tunnels, the underground |
| `laurel-wreath` | Roman laurel wreath | ancient Rome and Greece, emperors, antiquity |
| `top-hat` | Top hat | the 1800s, old money, bankers, high society |
| `captain-cap` | Captain's cap | ships, the sea, voyages, shipwrecks |
| `hard-hat` | Hard hat | building, engineering, construction disasters |
| `lab-goggles` | Lab goggles | science, inventions, experiments, medicine |

- **Registered** in the channel's brand registry like the brand set's files
  (role `costume.<key>`, `brand/say-what/costumes/costume_<key>.svg`), marked
  **awaiting the owner's approval**. Thumbnails draw them meanwhile; the Brand
  page shows them as their own group, "Thumbnail costumes". The seed registers
  them (its thumbnails step).
- **The Packager picks one or none** for big-reaction (the list and topics are
  in its prompt). Costumes are drawn on big-reaction only: on banner-scene the
  head is smaller and the banner already carries the topic.
- **Hand props** come only with a pose that holds one: the investigating pose's
  magnifying glass, the reading-question pose's open book. The Packager picks
  them through the expression (or the pose). Not supported: any other prop in
  his hands (his hands are part of each pose drawing, so a new prop needs a new
  pose from the owner's set).

## The Packager's words per layout

The episode Packager (prompt `studio-package-episode-1.2-2026-12-06`, was 1.1)
writes each layout's own words: banner-scene two to four, big-reaction one or
two. For a channel that offers the new layouts it also gives, per thumbnail,
the banner's `keyWord`, the presenter's `expression`, and big-reaction's
`costume`. A channel without them gets the prompt it had, word for word. The
pays-off check covers every layout's words. Single films never draw the new
layouts (they need the episode's painting and its own words); a film channel
that lists them is told why each is skipped.

## Cost

| What | Cap |
|---|---|
| The painting, per episode package | $0.30 (one call) |
| Composing both layouts | nothing (code) |
| The Sample page's thumbnail preview | $0.30 (one painting), recorded on the sample project's ledger |

The episode's packaging estimate (`EPISODE_PACKAGING_ESTIMATE_USD`, $0.75) does
not count the painting yet (KI-395).

## Say What?

Its profile draws `banner-scene` (the default), `big-reaction`, then
`subject-dominant`. A seeded channel is given them once as a new guide version
whose note starts `thumbnails SW-035`; a person's own layouts are left alone.
