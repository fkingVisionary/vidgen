# Say What? logo and icon system: specification

This folder holds the channel's logo lockups and icons as hand-authored SVG 1.1. They are derived from the locked mascot master `../mascot_front.svg` (see `../SPEC.md`).

**References matched:**
- `brand/say_what_assets/03_BRAND_APPLICATIONS/logo_system_reference.png`: stacked, horizontal, app/avatar, mono/overlay
- `brand_applications_reference.png`: profile icon, channel banner
- the hero wordmark and tagline at the top of `SAY_WHAT_FINAL_WHITE_SCREEN_BRAND_BOARD.png`

---

## 1. Files

| File | Canvas | Content |
|---|---|---|
| `logo_stacked.svg` | viewBox `-633 -291 1595 668`, transparent | **Primary lockup.** The mascot head, tilted −6°, beside the stacked SAY / WHAT?, with the red brush underline, black outline and offset, and a white sticker halo. |
| `logo_horizontal.svg` | `-44 -308 1542 416`, transparent | SAY WHAT? on one line with the red swoosh, rotated −2°. No head, as in the reference. |
| `icon_app.svg` | `0 0 1024 1024` | The head on a yellow rounded square with a 22.5 % corner radius. |
| `icon_profile.svg` | `0 0 800 800` | Channel avatar. The head plus the upper body (hood, straps, red "?" and sleeves) in a yellow disc with a 20 u black ring. The body is clipped to the disc; the head is not. |
| `icon_mono.svg` | `0 0 1024 1024`, transparent | Single-colour overlay mark. See §5. |
| `wordmark_tagline.svg` | `-85 -163 3082 226`, transparent | THAT ACTUALLY HAPPENED. in widely spaced white italic caps on a slanted near-black plate with a white halo. |
| `outlined/logo_stacked.svg`, `outlined/logo_horizontal.svg`, `outlined/wordmark_tagline.svg` | same | **Production twins.** Identical artwork with every glyph converted to `<path>` outlines, so no font is needed. |
| `png/*.png` | various | Transparent PNG exports: stacked and horizontal at 1600 and 800, tagline at 1600, app at 1024, 512 and 180, profile at 800 and 98, mono at 1024 and 150. Lockups are rasterised from the outlined twins. |
| `brand_vs_reference.png` | | Reference crop beside our render for every asset, on `#0B0B0E`. The last row shows the horizontal logo plus tagline against the hero banner. |
| `brand_small_sizes.png` | | Real small sizes enlarged ×4 nearest-neighbour: profile at 32, 48 and 88; app at 32 and 64; mono at 64; stacked at 160; horizontal at 200; tagline at 240. Top row is on near-black. Bottom row is on white, except mono, which is on mid-grey. |
| `work/` | | Sources and tools; see §8. |

---

## 2. The mascot inside the logos (locked geometry)

The `#head` group is **copied verbatim** from `mascot_front.svg` by `work/build_brand.py`, never redrawn. The same applies to the defs `casing-shape`, `casing-clip`, `screen-shape` and `mouth-default-clip`. In the profile icon, the master's `backpack`, `body`, `backpack-straps`, `question-mark`, `arm-right` and `arm-left` groups and their clip defs are copied verbatim too.

Each file places the copy with one transform on a wrapper group:

| File | Wrapper | Transform |
|---|---|---|
| stacked | `#mascot-head` | `rotate(-6 …) translate(…) scale(0.8698)` |
| app, mono | `#mascot-head` | `translate(-38 55.2) scale(1.1)`. The casing is 0.71 of the tile width. The antenna tops are at y 154. |
| profile | `#mascot-head` and `#mascot-body` | `translate(15 -11.3) scale(0.77)`. The casing is 0.64 of the disc diameter. |

### Brand face

The logo system, the hero and every icon on the boards wear the same "confident, slightly cheeky" face: angled brows with the inner ends down, and the open smile with the red tongue. To match it, the logos use the master's **default face with its two brow strokes tilted 13°**: `transform="rotate(13 447 394)"` and `rotate(-13 613 394)`.

- The brow path data, the eyes and the mouth are byte-identical to the master.
- Only the swappable `#face` group differs. The comment inside it reads `expression: brand (…)`.

`work/verify_brand.py` checks this.

### Halos

The head's white sticker halo, `#head-sticker-halo` in the stacked logo and `#mono-halo` in the mono icon, is built from the master's own shapes, offset outward:
- the `casing-shape` use, stroked 24 + 2h
- the two antenna stalk paths, stroked 40 + 2h
- the ball circles, at r 53 + h

---

## 3. Lettering system (wordmark units: cap height C = 200)

| Parameter | Value |
|---|---|
| Typeface | Montserrat Black Italic: `font-family="Montserrat" font-weight="900" font-style="italic"`. The board names Montserrat ExtraBold for branding; Black is used for the boards' heavier weight. |
| Font size | 285.714. The cap height is 0.70 em, which gives C = 200. |
| Condense and lean | Every word sits in `matrix(0.75 0 -0.13 1 x y)`. That is 75 % width, plus extra skew on top of the font's 11.3° italic, for a total slant of about 16°. This approximates the boards' heavy condensed italic. |
| Letter-spacing | −4 |
| Embolden | Each letter carries a 10 u stroke in its own colour. |
| Colours | **SAY** is white `#FFFFFF`. **WHAT** is yellow `#FFD700`. **?** is red `#E53935`. |
| Cel-shade | One per material, light from the top-left, as in the master. A shade copy (whiteShade `#D4DEE8` / yellowShade `#F2AE00`) sits under a lit copy offset (−2, −9). The lit copy is masked to the emboldened letter, so a shade band shows on the lower and right edges. Red has no shade. |
| The "?" | Scaled 1.36 and rotated +8° about its centre. It is raised above the cap line and dropped below the baseline, as in the reference. Its strokes are divided by 1.36, so its outline weight matches the letters. It has an 8 u black keyline beyond its embolden, which keeps its dot separate where it overlaps the swoosh. |
| Black outline (`#outline`) | 20 u beyond the emboldened letter. Stroke width is 10 + 2 × 20. |
| Black offset (`#offset`) | The letters again, moved by (−4, +18) and stroked the same way. It reads as a short extrusion under the letters. |
| Plate fill | Slanted parallelograms (`plate-fill-*`) behind the letters. They close the black between letters and lines without changing the silhouette. |
| Sticker halo (`#sticker-halo`) | 18 u of white beyond the black. Stroke width is 10 + 2 × (20 + 18). |
| Red swoosh (`#swoosh`) | A hand-authored dry-brush stroke. It runs from 0.12 C left of the W to just past the "?". The left end is a thin tapered tip. The right end is thick (about 0.28 C) and frayed into three bristles. It rises to the right and has one near-black dry-brush gap. Its top edge sits 0.07 C under the baseline. |
| Stacked layout | WHAT? sits on line 2, 1.22 C below SAY. SAY is shifted 0.30 C right, so both lines align along the slant. The wordmark is rotated −3°. The head's antenna tops sit 0.26 C above SAY's cap line, and its casing foot is 0.46 C below WHAT's baseline, level with the swoosh. The head clears the W. |
| Tagline | Montserrat ExtraBold Italic 800, cap height 100, letter-spacing 0.40 em. Condensed with `matrix(0.84 0 -0.12 1 0 0)`. The plate has a 16 u near-black stroke; the halo is 44 u. |

**Draw order (back to front):** sticker-halo → plate (offset, then outline) → swoosh → lettering → in the stacked logo, the head's halo and then the head.

### Live text versus outlines (production rule)

- The top-level lockups keep **live `<text>`**, so the words stay editable. They need Montserrat installed (`/root/.local/share/fonts`) to render correctly.
- **Production exports must convert text to outlines.** Use the `outlined/` twins or the `png/` exports.
- `work/textpath.py` shapes with HarfBuzz on the same `wght` instance and outlines with fontTools.
- `work/diffout.mjs` checks the twins against the live files at 1200 px wide: at most 5 pixels differ by more than 25 %. The difference is anti-aliasing only.
- If you edit a word, re-run the build so that both copies change.

---

## 4. Palette

The palette is exactly the master's: `#FFD700`, `#FFFFFF`, `#0B0B0E`, `#E53935`, plus its two documented cel-shades, `#F2AE00` and `#D4DEE8`. No new colours were added.

The only other value is `#000000`, and it appears only inside the mono icon's luminance mask, where black means "transparent". It is never painted.

---

## 5. Mono overlay icon

The mono icon paints **one colour only**: `#mono-ink`, a `#FFFFFF` rect.

It is shown through `#mono-mask`, a luminance mask. The mask holds a copy of the head (with the brand face) and a 26 u halo, with colours mapped:
- fills (yellow, white and both shades) become white, so they are opaque
- ink and red become black, so they are knocked out to transparency

The result is a white sticker. Its contour, vents, side edge, screen outline, brows, eyes and mouth are cut through to whatever lies beneath. This is the reference's look on dark video, without its grey and red, which a single-colour mark cannot have. To recolour it, change the one fill.

The mask copy's ids are prefixed `mono-`, and its geometry is checked against the head.

---

## 6. Validation (`work/verify_brand.py`): ALL CHECKS PASS

The script covers all 9 SVGs: the 6 deliverables and the 3 outlined twins.

**Format**
- Well-formed XML (minidom), `version="1.1"`, and a viewBox in every file.
- None of: `<image>`, filter, gradients, `<style>`, `<script>`, `<foreignObject>` or `<pattern>`.
- No data URIs or external hrefs. Every `href` and `url()` resolves inside the file.
- No duplicate ids.

**Layers and colours**
- Every required layer id is present (listed in the script).
- Colours stay within the palette. The mono icon paints a single colour.

**Text**
- Live text is Montserrat heavy italic. The outlined twins contain no `<text>`.

**Geometry**
- In `logo_stacked`, `icon_app` and `icon_profile`, the head minus `#face` is identical to the master's, ignoring indentation.
- The face equals the master's default face once the two brow rotations are removed.
- The mono mask head matches the head geometry.
- The profile body groups are identical to the master's.

A negative test confirmed the checks bite: a 1 u vent edit, a 1 u eye edit and an off-palette red were each caught.

---

## 7. Rounds (render → compare with the reference → fix)

| Round | Change |
|---|---|
| r1 | First build, using the master default face. Found: the swoosh was thin and low, stray halo slivers showed between the letters and the swoosh, the plate was too bulky below, and the "?" was thin. |
| r2 | Brand face (tilted brows). Masked cel-shade so the embolden stroke can be used. Plate-fill parallelograms. Wordmark rotated (−3° stacked, −2° horizontal). Head tilted −6°. Thicker outline and halo. |
| r3 | Thicker swoosh. Head about 10 % larger in the stacked logo. Profile scale set to 0.77, so the trousers never enter the disc. |
| r4 | Bolder wedge-shaped swoosh with fewer, finer bristles. Smaller offset, so the swoosh sits right under the letters. |
| r5 | Head moved clear of the W. Tried a heavier "?", but it fused the dot to the hook, so it was reverted in r6. |
| r6 | "?" scaled to 1.36 instead. |
| r7 | Black keyline round the "?" so it stays separate from the swoosh. Small-size sheet. Text versus outline parity check. |
| r8 | "?" strokes divided by its scale, so there is one outline weight across the wordmark. |
| r9 | Final build, verify, exports and sheets. |

Renders and build snapshots are in `work/rounds/`.

---

## 8. Rebuild

Run from `work/`:

```
PY=<python with fonttools + uharfbuzz> ./build.sh [round-name]
```

The build script:
1. runs `build_brand.py`
2. fits the lockup viewBoxes to their ink plus a 4 u margin (`fitvb.mjs`, which writes the same viewBox into each twin)
3. runs `verify_brand.py`, `diffout.mjs`, `exports.mjs`, `smalls.mjs` and `compare.mjs`

Rendering uses `tools/svgtool.mjs` (sharp / librsvg).

---

## 9. Approximate: approved by the owner (2026-12-03)

1. **Typeface.** The boards' lettering is a heavier, more condensed italic than any installed font. We approximate it with Montserrat Black Italic, condensed to 75 %, leaned to about 16°, and given a 10 u embolden.
   - Letter shapes differ in detail. For example, Montserrat's geometric S and W, and the more regular "?".
   - Because the condense is a transform on live text, the outline strokes are slightly thinner on vertical edges (about 0.75×) than on horizontal ones. This is barely visible at logo sizes and identical in the outlined twins.
   - A custom-drawn wordmark would close the gap.
2. **Head view.** The references draw the logo head in a stronger three-quarter turn, with a wide side panel and vents. We reuse the locked front head, with its narrow side panel, unchanged, tilted −6° in the stacked lockup and upright in the icons.
3. **Brand face.** The tilted brows are a new face variant made from the master's parts. The master's own default face is the presenter face. Owner sign-off is needed on using the cheeky variant as the brand face.
4. **Effects flattened.** The boards' airbrushed gradients on the letters and the head become one hard cel-shade band. The rough, painterly swoosh becomes a clean vector dry-brush stroke.
5. **Mono icon.** The reference's grey side panel and red tongue are dropped, so the mark stays strictly single-colour.
6. **Profile icon.** We use the front body, not the reference's 3/4 bust, so the backpack shows as straps plus a sliver. The head is larger than in the reference, for legibility at 32–48 px. The ring is near-black; the board shows a white rim, which is presentation only.
7. **Tagline.** It is shown on its own slanted plate, so it reads on any background. On the hero it shares the wordmark's plate. A combined banner lockup was not made, but the sheet's last row shows how the two stack.
8. **App icon.** It is a full-bleed tile with no border. Platforms apply their own masks. Keep critical content within the central 80 %; the antenna tops sit at 15 % from the top.
