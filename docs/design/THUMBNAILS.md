# Thumbnails: the banner over the scene, and the big reaction

Decided by the owner on 2026-12-06 (SW-035), built by THUMB-1; every
episode's own costume (SW-035's amendment) built by COSTUME-2. Code:
`modules/judge/src/thumbnails/` (the composers, the banner, the figure, the
painted scene, the costume designer: `costume-maker.ts`, `costume-paint.ts`,
`costume-service.ts`, the checks: `costumes.ts`),
`modules/judge/src/packaging.ts` (the episode Packager),
`brand/say-what/costumes/` (the hand-made costumes),
`modules/channel/src/costume-library.ts` (the channel's costume library),
`apps/api/src/thumbnail-preview.ts` and `apps/api/src/costume-preview.ts`
(the Sample page's previews).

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
- **The costume** (the episode's own, designed for it, else a library piece,
  else none: see "Costumes: generated per episode") sits on his head, drawn
  from its own file; the antennae come through or beside it.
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

## The costume library (hand-made: the examples and the fallback)

Twenty vector pieces drawn in the master's units (1000×1400) on the brand's
rules: a thick black outline (`#0B0B0E`, 20 units), flat fills, the palette.
Each sits on his head inside the head's own group, so it turns with the head.
The file's contract: a root `<svg viewBox="0 0 1000 1400">` with
`data-antennae="over"` (the antennae come through it) or `"under"` (they stay
behind it), a `<g id="costume">`, and optionally a `<g id="costume-front">`
drawn over the antennae (a crown's front band, a helmet's rim). The mascot's
own art (master, heads, poses) is never changed: the costume and the face are
swapped in when the thumbnail is drawn.

| Key | Costume | Topics the Packager is told it suits |
|---|---|---|
| `detective-fedora` | Detective's fedora | mysteries, crimes, cold cases, swindles |
| `explorer-hat` | Explorer's pith helmet | expeditions, lost places, ancient sites, jungles |
| `miner-helmet` | Miner's helmet with a lamp | mines, caves, tunnels, underground places |
| `laurel-wreath` | Roman laurel wreath | ancient Rome and Greece, emperors, antiquity |
| `top-hat` | Top hat | the 1800s, old money, bankers, high society, Victorian things |
| `captain-cap` | Captain's cap | ships, the sea, voyages, shipwrecks |
| `hard-hat` | Hard hat | building, engineering, disasters of construction |
| `lab-goggles` | Lab goggles | science, inventions, experiments, medicine |
| `astronaut-helmet` | Astronaut's helmet | space, rockets, the Moon, satellites, aliens |
| `chef-toque` | Chef's toque | food, restaurants, recipes, food scandals |
| `firefighter-helmet` | Firefighter's helmet | fires, rescues, disasters, explosions |
| `baseball-cap` | Baseball cap | sport, everyday modern life, America, fans |
| `headset` | Headset | call centres, gaming, radio, air traffic, tech support, scams by phone |
| `graduation-cap` | Graduation cap | schools, universities, exams, degrees, prodigies |
| `aviator-cap` | Aviator's leather cap and goggles | early flight, pilots, air races, lost flights, 1900s-1930s |
| `viking-helmet` | Viking helmet | Vikings, Norse sagas, raids, the early Middle Ages |
| `knight-helmet` | Knight's helmet, visor up | the Middle Ages, castles, knights, crusades, sieges |
| `crown` | Crown | kings and queens, royals, empires, successions |
| `pirate-hat` | Pirate's tricorn | pirates, treasure, privateers, the high seas |
| `cowboy-hat` | Cowboy hat | the Wild West, outlaws, ranches, gold rushes, oil |

- **The first eight are approved** by the owner (SW-035's amendment,
  2026-12-06: "I couldnt find anywhere to approve the characters but I approve
  them"). The decision is in code (`SAY_WHAT_COSTUMES_APPROVAL`,
  `modules/channel/src/channels/say-what.ts`); the seed's thumbnails step
  marks those eight approved once, only rows still awaiting, nothing else
  touched. The twelve COSTUME-2 added await the owner and are drawn meanwhile.
- **Registered** in the channel's brand registry like the brand set's files
  (role `costume.<key>`). The Brand page shows them as their own group,
  "Thumbnail costumes".
- **Approving is findable**: the channel page says "Costumes waiting for your
  OK (n)" under its state line, linking to the Brand section's costume group
  (`#costumes`), which shows every waiting costume on his head with big
  **Approve** and **Remove** buttons, and **Approve all**. The Home page's
  "Needs you" queue has a card for them (`COSTUMES_WAITING`). Routes:
  `POST /api/channels/:ref/brand/costumes/:key/approve|remove` and
  `POST /api/channels/:ref/brand/costumes/approve-all`. A removed costume is
  hidden, never drawn or offered again (its name is never designed again).
- **What they are now for**: six of them (`detective-fedora`, `captain-cap`,
  `lab-goggles`, `baseball-cap`, `miner-helmet`, `viking-helmet`: between them
  every layer) are the drawing model's examples; all of them, with every
  designed piece the owner has not removed, are the Packager's fallbacks.
- **Hand props** come only with a pose that holds one: the investigating pose's
  magnifying glass, the reading-question pose's open book. Not supported: any
  other prop in his hands (his hands are part of each pose drawing).
- **The checks** every costume passes (hand-made, drawn or painted;
  `validateCostumeSvg`, `modules/judge/src/thumbnails/costumes.ts`): the
  contract above; no text, script, outside reference, foreign attribute or
  non-flat paint (a painted costume: one embedded PNG `<image>` only); at most
  24 kB (a painted one 1.5 MB); and on the head: its ink inside the head's
  bounds, at least 4% of the casing's box, at most 1% of the face's features
  (brows, eyes, mouth) covered, at most 4.5% of the screen below the brow line
  (a brim's worth), at most 40% of the antenna tips hidden.

## Costumes: generated per episode

The owner (2026-12-06, SW-035's amendment): "I am more interested in the
system being able to generate unique characters per setting/ story and have
them to a high quality everytime". So every episode's big-reaction thumbnail
wears a costume designed for that episode's theme, setting and period; the
library is the examples and the fallback.

- **The ask**: the episode Packager (prompt
  `studio-package-episode-1.3-2026-12-06`) writes, for big-reaction,
  `costumeDesign: {name, setting}` (the costume named exactly, with its era,
  trade and look, and the stories' place and period; a headpiece, never a
  mask, never text, insignia, a brand, national, ethnic or religious dress,
  never one that mocks a group) and `costume`: the library piece to fall back
  on.
- **The designers** (the channel's setting `thumbnail.costumes`: `drawn`, the
  default when absent; `painted`; `both`; `library`: no design, the library
  only):
  - **drawn**: a language model writes the costume as an SVG file on the
    contract above (task `studio.costume.draw`, prompt
    `costume-draw-2.0-2026-12-06`, the draw model: `PACKAGER_MODEL`, else
    `AI_MODEL`), shown the six examples and the head's geometry; each of the
    three candidates is given its own direction (the most iconic version; one
    telling detail of the setting and period; the boldest, simplest
    silhouette).
  - **painted**: the channel's image model (`production.imageModel`, else the
    provider's default) edits his head: the shocked head is rendered at
    1024×1024 on a flat key colour (`#FF00FF`) and passed as the reference
    image with the instruction to add the costume and change nothing else
    (task `studio.costume.paint`, prompt `costume-paint-1.0-2026-12-06`). The
    image provider has a reference-image edit but no background removal, so
    the costume is cut out by the key colour and by its difference from the
    head. **The identity check** (code, `costume-paint.ts`): in the region the
    costume may not touch (the casing below y 400 and the screen below the
    brow line, master units) the mean of each pixel's largest channel
    difference from the master is at most 10 of 255, at most 2% of its pixels
    change by more than 64, and at least 95% of the master's ink (his outline
    and the face's lines) is still ink. A candidate that fails is refused, not
    judged. The cut costume is a PNG in an SVG `<image>` in master units, with
    the antennae behind it (`data-antennae="under"`).
- **The flow**, per design (`designCostume`, `costume-maker.ts`):
  1. **Candidates**: three per designer (fewer if the plan does not fit the
     cap), made at once.
  2. **The checks** above, by code: a candidate that fails is never judged or
     shown.
  3. **The Judge** (task `studio.costume.judge`, prompt
     `costume-judge-2.0-2026-12-06`, `JUDGE_MODEL`, else `AI_MODEL`) sees each
     candidate on the shocked and the neutral head at full size and in a
     168×94 phone thumbnail (enlarged three times), all in one call, and
     scores each 1-10 on the rubric: **on-model** (thick black outlines,
     flat cel fills, bold simple shapes: the mascot's own hand), **reads at
     phone size** (named at a glance at 168×94), **fits the theme** (the
     episode's era, place and trade, not a generic hat), **craft** (clean
     shapes, proportions, sits right, no stray marks), **face clear** (eyes,
     brows and mouth fully visible, antennae still show, not swamping the
     head), and says whether it is **clean** (no text, logo, insignia, brand,
     national, ethnic or religious dress, nothing mocking a group).
  4. **One improvement round**: the best clean candidate is made again by its
     own designer with the Judge's notes, and judged alone.
  5. **The pick**: the best-scoring candidate above **the bar**: clean, every
     score at least 6, their mean at least 7.5 (`COSTUME_BAR`). None: the
     Packager's fallback library piece (if the owner has not removed it), else
     no costume. **A costume below the bar is never shown or saved.**
- **Saved**: the pick joins the channel's library as `gen-<its name's
  words>` (registered awaiting the owner, worn meanwhile), with its name, the
  brief, the designer, the scores, its ledger rows, its cost and the Judge's
  notes. The next cut that asks for the same name (any episode) wears it
  again with no calls; the owner approves or removes it on the Brand page like
  any other. Designed pieces are offered to the Packager as fallbacks too (at
  most 20: the newest approved first).
- **Recorded**: every call on the episode's frame project's ledger (the
  episode's spend), each priced before it is made; the package's
  big-reaction variant carries the costume's record (`costumeRecord`: the
  design, the fallback, the source, the designers, every candidate's scores,
  problems and cost, the pick, the cost, the cap).

### Price and caps

Every call is priced before it is made and reserved against the cap; a call
that cannot be priced is never made; the plan cuts the candidates (3, then 2,
then 1 per designer) until candidates, Judge, improvement and its Judge fit.
On the default models (the Judge and the drawing on the default AI model, the
edit on the image provider's default model at 1024×1024), at most:

| Call | Each |
|---|---|
| A drawing | $0.065 |
| An improved drawing (it carries the one it improves) | $0.097 |
| An image edit | $0.0011 |
| The Judge over 1 / 3 / 6 candidates | $0.014 / $0.033 / $0.053 |

| Designers | Candidates × calls | Most per design |
|---|---|---|
| drawn | 3 drawings + Judge(3) + 1 improvement + Judge(1) | $0.34 |
| painted | 3 edits + Judge(3) + 1 edit + Judge(1) | $0.05 |
| both | 3 + 3 + Judge(6) + 1 improvement + Judge(1) | $0.36 |

The caps: **$0.40 per episode package's costume step**
(`EPISODE_COSTUME_CAP_USD`) and **$0.60 per Costume preview**
(`PREVIEW_COSTUME_CAP_USD`). The prices are maxima (all the output tokens);
the ledger records what each call cost.

### The default, and why

**drawn**. A vector costume is on-model by construction (the outline width
and flat fills are checked by code), layers with the antennae (over, under, a
front piece), turns with the head, is sharp at every size, and the checks
measure it exactly; the examples steer it to the hand-made pieces' style. It
is the dearer one ($0.34 at most per design). **painted** is far cheaper and
can paint richer things, but is unproven: an edit may redraw his face or body
(the identity check then refuses the candidate, which costs it), the key
colour's cut can leave a fringe and takes out any magenta in the costume, the
costume is a raster (soft at full size) and always sits over the antennae.
Try both in the Costume preview on the live models before choosing `both` or
`painted` (KI-442).

### The Costume preview (the Sample page)

Type a topic or a setting (and the costume, if you like): it makes the
candidates with every designer available (both, whatever the channel's
setting), shows each on his heads with the Judge's scores, its cost and the
one an episode would wear; any candidate that passed the checks can be
**kept** into the library (registered approved, "kept from the Costume
preview", with who kept it and when). Capped at $0.60 a preview, recorded on
the sample project's ledger; one at a time, while the request waits
(`apps/api/src/costume-preview.ts`, `GET|POST /api/channels/:ref/costume-preview`,
`POST …/costume-preview/keep`). The thumbnail preview beside it can wear any
costume of the library, designed ones included.

### For the learning loop (LEARN-0)

Not built here: the hook points. Every owner decision is on the costume's own
row (`media_assets`, registry `brand`, role `costume.<key>`): `approval`
(`approved`, `awaiting-owner`, `removed`), `decidedBy`, `decidedAt`,
`approvedBy`, `removedAt`, `keptBy`; a designed piece also carries its
`brief`, `generator`, `scores` and `judgeNotes`. They are written by
`decideCostume` and `approveAllCostumes` (the Brand page) and
`registerGeneratedCostume` with `keptBy` (the Costume preview), all in
`modules/channel/src/costume-library.ts`: the place to also append a decision
event. A preview's candidates and their scores are in its run record
(`media_assets` role `costume-preview`, `metadata.costumePreview`).

## The Packager's words per layout

The episode Packager (prompt `studio-package-episode-1.3-2026-12-06`, was 1.2;
1.2 was THUMB-1's) writes each layout's own words: banner-scene two to four,
big-reaction one or two. For a channel that offers the new layouts it also
gives, per thumbnail, the banner's `keyWord`, the presenter's `expression`,
and big-reaction's `costumeDesign` (1.3) and fallback `costume` from the
channel's library as it stands (never a removed piece). A channel without them gets the prompt it had, word for word. The
pays-off check covers every layout's words. Single films never draw the new
layouts (they need the episode's painting and its own words); a film channel
that lists them is told why each is skipped.

## Cost

| What | Cap |
|---|---|
| The painting, per episode package | $0.30 (one call) |
| Composing both layouts | nothing (code) |
| The episode's costume, per episode package | $0.40 (candidates, Judge, one improvement; see "Price and caps") |
| The Sample page's thumbnail preview | $0.30 (one painting), recorded on the sample project's ledger |
| The Sample page's Costume preview | $0.60, recorded on the sample project's ledger |

The episode's packaging estimate (`EPISODE_PACKAGING_ESTIMATE_USD`, $0.75) does
not count the painting (KI-395) or the costume (KI-444) yet.

## Say What?

Its profile draws `banner-scene` (the default), `big-reaction`, then
`subject-dominant`. A seeded channel is given them once as a new guide version
whose note starts `thumbnails SW-035`; a person's own layouts are left alone.
