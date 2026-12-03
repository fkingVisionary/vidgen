# Say What? TV mascot: canonical character specification

This is the canonical, locked master of the Say What? channel mascot. It is hand-authored, layered SVG 1.1.

It refines the winning draft (attempt B: casing depth with side vents, chunky shoes, hood V, expression faces). It adds attempt A's measured proportions, line-weight system, one-cel-shade-per-material recipe with light from the top-left, rig pivots, and structural validation.

**Primary reference:** `brand/say_what_assets/01_CANONICAL_REFERENCES/SAY_WHAT_FINAL_WHITE_SCREEN_BRAND_BOARD.png`.
- Proportions come from its turnaround front view (= `02_CHARACTER_REFERENCE_CROPS/character_turnaround_reference.png`).
- The expression vocabulary comes from `character_expression_library.png`.
- The casing depth comes from the hero and full-body art.
- The black-screen variant is rejected and was not used.

All numbers below are in **master units (u)**: viewBox `0 0 1000 1400`. The character's centre line is x = 500. The soles rest at y = 1360.

---

## 1. Files

| File | Content |
|---|---|
| `mascot_front.svg` | Full-body front master. Transparent background. Presenter ("default") face. |
| `head_neutral.svg`, `head_thinking.svg`, `head_shocked.svg`, `head_excited.svg`, `head_skeptical.svg`, `head_investigating.svg` | Head-only expression assets, viewBox `0 0 600 600`. The head geometry is identical to the master. Only `#face` and the `prop-*` overlays differ. |
| `master_vs_reference.png` | Five panels, left to right: turnaround front reference (x6); the master with the boards' white sticker halo (presentation only); onion overlay of the master at 55% over the reference with the casing boxes aligned; the master on white; the full-body (3/4) reference. |
| `expressions_vs_reference.png` | Pairs of (library head, our head) for all six expressions, scaled so the TV casing is the same width in both. |
| `master_64.png` | The master at 64 px wide. |
| `heads_64.png` | The master and all six heads at 64 px, enlarged x5 nearest-neighbour, on near-black and on white. Used for the legibility check. |
| `master_on_dark.png` | The master on `#0B0B0E`, raw (left) and with the boards' sticker halo (right). |
| `work/build.mjs` | The single source. Every path is hand-written. The script only templates them and mirrors the right-side limbs, baking x → 1000 − x into absolute coordinates. |
| `work/verify.mjs` | Validation (see §9). |
| `work/measure.mjs` | Measures proportions from rendered pixels, one layer at a time. |
| `work/sheets.mjs` | Rebuilds every PNG above. |
| `work/headcmp.mjs`, `work/overlay.mjs`, `work/present.mjs`, `work/crop.mjs` | Comparison helpers. |
| `work/rounds/` | Every round's renders and the build snapshots `build_r1` to `build_r5`. |

To rebuild, run from `mascot/final/work`:

```
node build.mjs && node verify.mjs && node measure.mjs && node sheets.mjs
```

---

## 2. Proportions

Measured from rendered pixels with `work/measure.mjs`. The reference column is attempt A's sub-pixel measurement of the turnaround front, at 9.017 u per reference pixel.

| Measure | Master | Turnaround front |
|---|---|---|
| Total height (antenna-ball top 90 → sole 1360) | 1270 | 1270 |
| Casing, outer W × H | 660 × 498 (x 170–830, y 268–766) | 660 × 498 |
| Casing aspect W:H | 1.325 | 1.327 |
| **Head width : total height** | **0.520** | 0.521 |
| Casing height : total height | 0.392 | 0.393 |
| **Antenna length** (ball top → casing top) ÷ casing height | **0.357** (178 u) | 0.354 |
| Antenna band ÷ total height | 0.140 | 0.139 |
| Hoodie band (casing foot → hem outline) ÷ total | 0.236 (766 → 1066) | 0.234 |
| Visible trousers (hem → shoe top) ÷ total | 0.074 | 0.073 |
| **Shoes** (shoe top 1160 → sole 1360) ÷ total | **0.157** | 0.161 (A's master 0.157) |
| Shoe span ÷ casing width | 0.876 (x 211–789) | 0.874 |
| Glove bottom (outer) | 1122 | ~1121 |
| Arm outer edge (sleeve 183, glove 173) | x 173 / 827 | ~171–183 |
| Head (casing + antennae) : body | 676 : 594 of the 1270 total (the casing foot is at 766) | same |

**Head-to-body ratio.** The casing is 0.39 of the figure height and the head with its antennae is 0.53. The body, from the casing foot to the soles, is 0.47.

---

## 3. Head construction (shared by every file)

### Casing

The casing is a rounded box with slightly pillowed edges.

- **Path:** the centre line of the contour runs x 184–816, y 284–750.
- **Bulges:** the top and bottom edges bow out about 4 u and the sides about 2 u.
- **Corner radii (centre line):** about 128 u horizontal × 112 u vertical at the top corners, and 128 × 110 at the bottom corners. That is roughly 0.19 of the casing width.
- **Contour:** 24 u.

### Slight-turn depth (kept from B)

**Left side panel.**
- The whole casing is filled with yellowShade.
- The lit front plane, in yellow, is clipped on top of it.
- The plane's left edge is the **side-panel edge line** (12 u), a "(" curve. It sits at x 262 at mid-height and meets the contour at x ≈ 314 at the top and x ≈ 318 at the bottom.
- The visible panel is about 60 u wide at mid-height (0.09 of the casing width) and tapers to nothing at the corners.

**Under-bezel shade.**
- The lit plane stops 34 u above the casing contour.
- This leaves a yellowShade band about 22 u deep along the bottom and around the bottom-right corner.

**Gloss.** One white stroke, 10 u wide, on the top-left of the front plane.

### Vents

- Four round-capped slots, 14 u wide, each 30 u long (x 212 → 242), on the side panel only.
- Centres at y ≈ 473, 514, 556 and 598. That spans 0.41 to 0.67 of the casing height, measured from its top.
- They fan slightly toward the back for perspective: the top slot rises 6 u toward the front and the bottom slot drops 4 u.

### Screen

- **Outline:** 20 u. Its centre line runs x 294–768, y ≈ 327–700. Its outer edge runs x 282–780, y 317–710 (498 × 393).
- **Corner radius:** about 78 u on the centre line.
- **White glass:** x 304–758, y ≈ 337–690 (454 × ~350). Centre (531, 513).

The screen sits 31 u right of the casing centre, because the side panel takes the left edge.

**Screen inset** (casing outer edge → screen outline outer edge):

| Side | Inset | Visible yellow bezel |
|---|---|---|
| Left | 112 u (side panel ~60 + edge line 12 + bezel) | 16 u |
| Right | 50 u | 26 u |
| Top | 49 u | ~25–28 u |
| Bottom | 56 u | 34 u, the lower 22 of it in shade |

The screen outline's outer box is 0.755 of the casing width and 0.789 of its height.

### Antennae

There are two groups, `antenna-right` and `antenna-left`, so each can rotate about its own base.

**Ball tips.**
- Centres at (378, 143) and (622, 143), 244 u apart (0.37 CW).
- Radius 43, plus a 20 u contour, gives an outer diameter of 106 u (0.16 CW). The top of each ball is at y 90.
- **Cel-shade:** a yellowShade disc (r 43), with a yellow disc (r 34) offset (−6, −7) on top. A white glint ellipse, 12 × 8 at −35°, sits upper-left.

**Stalks.**
- Each stalk is a 40 u ink stroke under an 18 u yellow core, so 11 u of outline shows on each side.
- Each runs from a hidden base at (462, 300) / (538, 300) to the ball centre.
- Each is gently curved and leans 28° from vertical on average (32° at the tip).
- They leave the casing top at x ≈ 453 / 547.

---

## 4. Body construction (master)

| Part | Construction |
|---|---|
| Hood (`hood`) | A shawl collar, outer x 280–720, with its top tucked under the casing. Its two wings meet in a V whose lower edge is at y 856. The ink neck opening is a V 180 u wide at y 760, with its tip at y 834. |
| Torso (`torso`) | Yellow. Centre line x 336–664 at the top, widening to 314–686 at the hem. The hem outline bottom is at 1066. A yellowShade under-hood shadow sits below the collar. A yellowShade hem band sits below the 12 u hem line (y 1022–1035). The zipper is a 10 u line at x 500 from y 866 to 1051. |
| Question mark (`question-mark`) | Red `#E53935`. A 22 u round-capped hook plus a dot of r 12. Bbox x 541–621, y 855–987: about 132 u tall, which is about 0.45 of the torso height. It is centred at x ≈ 580 on the wearer's **left** chest (the viewer's right), upright, clear of the collar. |
| Straps (`backpack-straps`) | Ink bands, 36 u wide at the top tapering to 26 u at the bottom. They are tucked under the hood wings at y 836, run down the chest edges to y 992, and are half covered by the sleeves. |
| Backpack bag (`backpack`) | Ink, drawn behind everything. Only a sliver shows, behind the character's right shoulder (the viewer's left), at x 146–185, y 810–1050. This matches the slight turn shown by the casing. |
| Sleeves (`arm-*-sleeve`) | Narrow at the shoulder, tucked under the hood wing at (298, 806). They bulge out to an outer edge at x ≈ 183 and end at y 1006–1016. A yellowShade cuff band sits below a 12 u cuff line (y 969–981). Cel-shade crescent: a lit copy offset (−24, −20), clipped. |
| Gloves (`arm-*-glove`) | Soft mitts, outer x 174–316, y 990–1122. A thumb crease (10 u) on the inner, body side and one finger crease. Cel-shade: whiteShade, with a lit copy offset (−18, −16). |
| Legs (`legs`) | Flat ink trousers, outer x 308–692. They run from under the hem to under the shoes. The gap between the legs is 28 u, from the crotch at y 1114 down. |
| Shoes (`shoe-right`, `shoe-left`) | Chunky sneakers, outer x 212–490 and 510–788, y 1160–1360. The high toe dome peaks over the outer half (x ≈ 368 / 632). A 12 u sole line at y ≈ 1322–1331, with a whiteShade sole band below it. A 10 u toe-cap line. The shoes are about 20 u apart (reference about 25). |

---

## 5. Line weights (master units)

| Weight | Used for |
|---|---|
| **24** | TV casing outer contour, the heaviest line |
| **20** | Every other silhouette contour: screen outline, antenna balls, hood, torso, sleeves, gloves, trousers, shoes, prop gloves, magnifier rim |
| **12** | Structural inner lines: side-panel edge, hem line, cuff line, sole line, open-mouth rims, hood opening, straps, shock-burst contour |
| **10** | Details: zipper, glove and thumb creases, toe-cap line, casing gloss, magnifier lens rim |
| 14 | Vent slots (round caps; they read as shapes rather than lines) |
| 40 / 18 | Antenna stalk: ink under a yellow core |
| 22 | Question-mark stroke |
| 24 | Default-face brow strokes |
| 16 | Thinking and investigating mouth lines |
| 30 | Excited eye arcs |
| 36 | Magnifier handle |

In the head files everything scales by 0.64 with the head: the casing contour is 15.4 px on the 600 px canvas.

---

## 6. Palette and shading

| Token | Hex | Use |
|---|---|---|
| Primary yellow | `#FFD700` | Casing front plane, antennae, hoodie, burst wedges |
| White | `#FFFFFF` | Screen, gloves, shoes, glints and gloss |
| Near-black | `#0B0B0E` | All outlines, facial features, mouth cavity, trousers, backpack, straps, hood opening |
| Accent red | `#E53935` | Question mark, tongue |
| **Added: yellow cel-shade** | **`#F2AE00`** | Casing side panel and under-bezel band, antenna-ball crescents, under-hood shadow, hem band, cuffs, sleeve crescents, magnifier rim |
| **Added: white cel-shade** | **`#D4DEE8`** | Glove crescents, shoe sole bands, magnifier lens |

**Shading rules.**
- Each material has at most one darker shade. Red and ink have none.
- There are no gradients, filters, `<style>` blocks or rasters.

**Light.** There is one global key light from the top-left.
- Every offset copy moves up-left, so shade crescents fall lower-right.
- Glints sit at the upper-left.
- The casing's left side panel is shaded as a receding plane, which is the boards' convention. The bottom of the bezel is shaded too.

---

## 7. Layers, ids and rig

### Master paint order

The order runs back to front, all inside `#character`:

```
backpack            backpack-bag
legs                trousers                                  pivot hips 500 1056
shoes               shoe-right, shoe-left (upper, sole, sole-line, toe-line, outline)
body                torso (torso-fill, under-hood-shadow, hem-band, hem-line, zipper, torso-outline)
                    hood (hood-collar, hood-opening)
backpack-straps     strap-right, strap-left
question-mark       question-mark-hook, question-mark-dot
arm-right           arm-right-sleeve (shade, lit, cuff, cuff-line, outline), arm-right-glove    shoulder 330 812, wrist 247 1004
arm-left            mirrored                                                                    shoulder 670 812, wrist 753 1004
head                                                          pivot neck 500 766
  antennae          antenna-right (pivot 462 300), antenna-left (pivot 538 300): stalk-outline, stalk, tip-shade, tip, tip-glint, tip-outline
  casing            casing-side, casing-front-clip (casing-front, casing-side-edge), casing-gloss, casing-outline
  vents             vent-1 … vent-4
  screen            screen-glass, screen-outline
  face              brows, eyes, mouth     <- the swappable expression group
  [prop-*]          head files only: prop-hand, prop-burst, prop-magnifier
```

**Side names** follow the character, not the viewer. `arm-left`, `shoe-left` and `antenna-left` are the character's left, which is the viewer's right.

**Mirroring.** The left limbs are mirrored versions of the right ones, baked into absolute coordinates. No negative-scale transforms are used.

**Pivots** are also written as comments inside each group.

### Head placement

- In the master, `#head` carries no transform.
- In all six head files, the same `#head` markup is placed by one shared transform: `translate(-20 -6) scale(0.64)`.
- The head occupies x 88–512, y 51–485 of the 600 × 600 canvas.
- The space below and to the right is reserved for props. The largest prop reaches x 590 (magnifier) and y 578.

### Swapping a face

To change the expression, replace `#face`.

- It always contains `brows`, `eyes` and `mouth`. A subgroup is left empty when the expression has no such feature.
- Open mouths need their `mouth-<name>-clip` clipPath in `<defs>`.
- Optionally add a `prop-*` group after `#face`. Prop gloves need their clipPath.

---

## 8. Facial construction per expression

The faces are centred on the screen glass at x = 530. The eyes, brows and mouth are solid ink.

| Expression | Brows | Eyes | Mouth | Prop |
|---|---|---|---|---|
| **Default** (master; turnaround / hero presenter face) | Confident stroked arcs, 24 u with round caps. The peak sits toward the outer third, and the inner end is lowest: viewer-left from (402, 394) to (492, 404), mirrored. | Tall ellipses, rx 23 × ry 55, at (456, 482) and (604, 482), 148 apart. | Open D-smile. x 446–614 (168 wide = 0.37 of the glass width), y 566–672. The top edge sags 10 u. A red tongue dome (x 474–590, top 622) is clipped into the cavity, with a 12 u rim. | None |
| **Neutral** | Small relaxed filled arches, about 81 × 14, at y 350–385. | Big tall ellipses, rx 27 × ry 66, at (462, 488) and (598, 488). | None (empty group), as in the library. | None |
| **Thinking** | Filled bars about 22 thick, angled down toward the centre (about 12–13°). The viewer-left bar is longer, with a lower inner end. | Lidded half-ovals whose flat tops follow the brows. | A 16 u flat line from (528, 588) to (598, 585), set off to the right. | `prop-hand`: chin-rest pose. The index finger curls horizontally under the chin, the thumb points up at the right, and the fist sits below the casing. The finger's top edge (y ≈ 656) is at least 60 u below the mouth line, and the thumb is right of the mouth. |
| **Shocked** | Small high arches, about 58 wide, at y 346–378, x 433–493 and 566–626. | rx 26 × ry 58 at (466, 448) and (593, 448), set high. | Tall O, 77 × 127 (x 493–570, y 528–655), with a tongue. | `prop-burst`: three yellow wedges with a 12 u contour at the upper right. |
| **Excited** | None | Upside-down-U arcs, 30 u with round caps, about 95 wide and 69 tall. | Huge grin, x ≈ 404–661, y 512–664, with a big tongue. | None |
| **Skeptical** | Two flat bars 25 thick with round ends, x 357–525 and 542–711, at y 423–448. | Half-ovals hanging from the brows ("T T"): x 430–490 and 577–637, y 446–541. | None, as in the library. | None |
| **Investigating** | A hard V, about 24 thick at about 20–22°. | Cut diagonally by the brows (lidded). | A 16 u smirk rising to the right, from (470, 596) to (580, 581). | `prop-magnifier`: lens centre (822, 680). Rim r 120 in yellowShade with a 20 u contour. Lens r 90 in whiteShade with a 10 u rim. White glints. A 36 u ink handle runs to a gloved fist at (696, 848). The lens's left edge (x 692) is 49 u clear of the nearest eye and 112 u clear of the mouth. |

**64 px legibility** (`heads_64.png`): every expression stays distinguishable at 64 px.
- The thinking hand reads as a chin rest, not a thumbs-up.
- The mouth line stays visible above the hand, about 4 px clear.
- The magnifier never touches an eye or the mouth, about 3 px clear.

---

## 9. Validation (`work/verify.mjs`: ALL CHECKS PASS)

**Structure and content.**
- Every required layer id is present in all seven files, and there are no duplicate ids.
- All files declare SVG 1.1, have a viewBox, and are well-formed XML (checked with Python minidom).
- There are no `<image>` elements, filters, gradients, `<style>` or `<script>` elements, data URIs, or external href or `url()` references.

**Colour.** The only colours used are the 4 tokens and the 2 documented shades.

**Shared head.**
- The `#head` markup, with `#face`, the `prop-*` groups and the pivot comments removed, is byte-identical in all seven files (2720 characters).
- The shared defs (`casing-shape`, `casing-clip`, `screen-shape`) are identical too.
- This makes the side panel, vents, antennae and screen identical, not just similar, in the master and every expression head. This answers the judges' "some heads may read flatter" point.

**Framing.** Every head file renders inside its canvas with a margin of at least 10 px.

---

## 10. Rounds (render → compare against the reference → fix)

| Round | What changed |
|---|---|
| **r1** | Rebuilt B in master coordinates on A's measured landmarks: casing 660 × 498, antenna 0.357, shoes from 1160, A's line weights. The onion overlay registers within a few units. |
| **r2** | Wider side panel. Screen re-centred on the face. Thinner hood collar so the "?" clears it. Confident brows. Magnifier moved clear of the eyes. Backpack sliver added. |
| **r3** | Proportion pass with `measure.mjs`: hem −3, gloves −6. The thinking hand was redesigned after the 64 px check showed it reading as a thumbs-up. |
| **r4** | Chin-rest (thinking-emoji) hand. Full comparison sheet and overlay against the turnaround and full-body references. |
| **r5** | Sleeves and cuffs rebuilt with A's clipped offset-copy cel-shade, so no cuff corners poke out. The cuff line was raised so it reads above the glove. Glove offsets unified to the single top-left light. Eye spacing widened to the turnaround's 148. |
| **r6** | Zoomed artefact pass. A floating backpack gloss was removed: it showed as a stray mark on dark backgrounds. Final verify, measurements and sheets. |

---

## 11. Approximate versus the raster reference: approved by the owner (2026-12-03)

1. **Slight-turn compromise (main deliberate departure).** The master is a front view, but it shows the left side panel with its four vents, as the hero, the full-body art and the expression library do. The turnaround front, a pure front view, shows no vents.
   - As a result the screen sits 31 u right of the casing centre.
   - The face is centred on the screen (x 530), not the casing (x 500).
   - The screen outline is 0.755 of the casing width, against 0.827 in the pure front view.
2. **Antenna length** follows the turnaround (0.357 of the casing height). The expression library draws the antennae longer (about 0.44). The bent-antenna gag on the library's shocked head is not reproduced, because the head geometry must stay identical.
3. **Backpack sliver.** The turnaround front shows straps only. The sliver of bag behind the viewer-left shoulder is our interpretation of the slight turn and the 3/4 art. Delete `backpack-bag`'s visible lobe if a strictly symmetric front is preferred.
4. **Added shade tokens.** `#F2AE00` and `#D4DEE8` are not in the brand palette and need approval. The boards' airbrushed gradients and gloss are flattened to one hard cel-shade per material.
5. **Dark cloth.** Trousers, backpack and straps are flat `#0B0B0E`; the boards show near-black to charcoal. On near-black backgrounds they merge with the background unless the boards' white sticker halo is used (see `master_on_dark.png`). The halo is a presentation effect and is not part of any SVG.
6. **Hands.** The gloves are simplified mitts with one thumb crease.
   - The thinking hand uses the thinking-emoji chin-rest pose; the library shows a two-finger cradle.
   - The magnifier lens is 0.39 of the casing width, against about 0.45 in the library. It is kept clear of the eyes for 64 px legibility, where the library overlaps the screen corner more.
   - The library's orange rim and light-blue lens become yellowShade and whiteShade.
7. **Shock burst.** It is smaller and closer to the head than in the library, so that one shared transform frames all six heads.
8. **Face details.** Brow curvature, eye and mouth sizes and the tongue shape were matched by eye. The reference faces are only 50 to 70 px wide, so expect a few units of difference.
9. **Simplified clothing.** The hood is a single shawl shape. The hoodie's puffiness is approximate: the reference sleeves read slightly fuller. The shoes omit laces and tongue. The question mark is upright; the reference is slightly italic.
10. **Head-file framing.** The plain heads sit in the upper part of the 600 × 600 canvas, because the space below is reserved for props. The framing is shared so heads can be swapped without re-registering.
11. **Default versus neutral.** The master wears the turnaround's presenter face (confident brows and an open smile). The library's "neutral" is a separate, mouthless face.
12. **Reference resolution.** All geometry comes from low-resolution rasters: the front casing is about 73 px wide. Sub-pixel detail is interpretation, not measurement.
