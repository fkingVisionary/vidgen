# Say What? talking mouths

Mouth states for the lip-synced presenter. The animated rig picks one state per frame, **closed**,
**half** or **open**, from the narration's loudness, and swaps it into the mascot's `#face`.

**Status: approved by the owner on 2026-12-03 (SW-014).** Nothing in the approved set (SW-013)
changed. In each expression but skeptical, one state is that expression's approved mouth, copied byte
for byte, so a frame at rest shows the approved art. The skeptical face is mouthless: it keeps its
empty mouth at rest, and all three of its states are drawn. Every other state is a new drawing in the
same style. They are hand-written vector paths, like every mascot picture (SW-006). Review sheet:
`../../review/mouths.jpg`.

## Who speaks

| Expression | Approved mouth (source) | Rest state = approved mouth | New states |
|---|---|---|---|
| default (presenter face) | open D-smile with tongue (`../mascot_front.svg`) | `default_open` | `default_closed`, `default_half` |
| excited | open grin with tongue (`../heads/head_excited.svg`) | `excited_open` | `excited_closed`, `excited_half` |
| shocked | tall O with tongue (`../heads/head_shocked.svg`) | `shocked_open` | `shocked_closed`, `shocked_half` |
| thinking | flat line set off to the right (`../heads/head_thinking.svg`) | `thinking_closed` | `thinking_half`, `thinking_open` |
| investigating | smirk rising to the right (`../heads/head_investigating.svg`) | `investigating_closed` | `investigating_half`, `investigating_open` |
| skeptical | **none**: the approved face is mouthless, as in the library (`../heads/head_skeptical.svg`) | none: at rest the face keeps its own empty mouth | `skeptical_closed` (a short flat line), `skeptical_half`, `skeptical_open` |

- **Neutral never speaks.** It is mouthless by design (SPEC §8) and has no mouth files. When a neutral
  beat has speech, the rig speaks it with the default face.
- **Skeptical** has no approved mouth. The owner chose option (b) (SW-014): between words the mouth is
  a short, flat ink line, rather than vanishing. That line is `skeptical_closed`, drawn along the
  mouth's flat top edge from corner to corner. It is a talking state only: a frame with no narration
  shows the approved face, with its empty `<g id="mouth"/>`, so the face at rest is still the approved
  art. No mouth file is the rest state, and the rig never shows `skeptical_closed` at rest. The talking
  strip on the review sheet shows rest, the line between words, and rest again.

## Format

There are 18 files, `<expression>_<state>.svg`. Each is a small standalone SVG 1.1 document:

```xml
<svg xmlns="http://www.w3.org/2000/svg" version="1.1" viewBox="282 317 498 393">
  <title>…</title><desc>…</desc>
  <defs>
    <clipPath id="mouth-default-half-clip"><path d="…"/></clipPath>   <!-- open shapes only -->
  </defs>
      <g id="mouth">…</g>                                               <!-- always the last element -->
</svg>
```

- **Coordinates are master units.** This is the coordinate system of `#face` in every mascot file:
  the master, the head files (inside the shared head transform), the poses and the views. The mouth
  group has no transform. The viewBox is the screen's outer box (SPEC §3), so a file on its own previews
  the mouth where it sits on the screen.
- **To show a state**, replace the `<g id="mouth">…</g>` inside `#face` with the file's `<g id="mouth">`.
  Then add the file's clipPath to the document's `<defs>`, unless it is already there: the approved
  state's clip is already in its approved file.
  - Extract the group with `src.slice(src.indexOf('<g id="mouth"'), src.lastIndexOf('</svg>')).trim()`.
  - Extract the clips with `src.match(/<clipPath\b[\s\S]*?<\/clipPath>/g) ?? []`.
- In the master and the head files, the mouth already in the file (the rest state's group, or the
  skeptical head's empty `<g id="mouth"/>`) is the one to replace, so a plain text replace works:
  `svg.replace(restGroup, stateGroup)`. The poses and views carry
  re-indented copies of `#face`. There, find `#mouth` as a balanced `<g>` element
  (`../build/mouthlib.mjs`, `grab()`).
  - The default face lives in `../mascot_front.svg`, `../poses/pose_presenting.svg` and the 3/4 and side
    views.
  - In the views, `#face` sits inside `face-projection`, so the mouth is projected with the rest of the
    face.
- **Use one mouth per document.** The ids `mouth`, `tongue` and `mouth-line` repeat between states, as
  they do in the head files.
  - Clip ids are unique across all 18 files, so an expression's clips can all sit in `<defs>` at once,
    and only the group needs swapping each frame.
  - The approved states keep their approved ids (`mouth-default-clip`, `mouth-default-cavity`, …). The
    new open shapes use `mouth-<expression>-<state>-clip`, `-cavity` and `-rim`. The new closed lines use
    `mouth-line`.

**Choosing a state** is the rig's decision (`packages/render/src/mouth.ts`, SW-014):

- Rest wherever the narration is silent: the face exactly as approved. For default, excited and shocked
  that is the open mouth of the approved art; neutral and skeptical have none.
- While it speaks, half is the common state. Open comes only on clear peaks (a syllable as loud as the
  loudest tenth of the speech; with character timings, a or o one step sooner), for at most 200 ms.
- The mouth closes briefly between words, at pauses, and on m, b and p when the narration's character
  timings show them. It also closes for 100 ms before the first word and after the last.
- Every state holds at least three frames (100 ms). After 0.8 s of silence the face is at rest again.

The review sheet's talking strip is only a montage of the states: it maps a made-up loudness sequence
frame by frame (closed below 0.20, half below 0.55, open from 0.55), without the rig's holds.

## Geometry and style

All states are drawn from the approved mouths' landmarks. Every number is in master units, and the face
centre is x = 530 (SPEC §8).

| Expression | Shared corners | Centre x | Closed | Half | Open |
|---|---|---|---|---|---|
| default | (446, 566), (614, 566) | 530 | smile line dipping to y 590 | D, bottom 622 | **approved** D, bottom 672 |
| excited | (419, 512), (647, 512) | 533 | smile line dipping to y 550 | grin, bottom 596 | **approved** grin, bottom 664 |
| shocked | no corners: widest at y ≈ 593–596, x 487–576 | 531.5 | short, nearly flat line, y 593–595 | "o" 75 × 80, y 553–633 | **approved** O 77 × 127, y 528–655 |
| thinking | (528, 588), (598, 585) | 563 | **approved** line | lozenge hanging from the line, bottom 611 | lozenge, top lifted to 580, bottom 626 |
| investigating | (470, 596), (580, 581) | 525 | **approved** smirk | smirk opening, bottom 620 | smirk opening, bottom 637 |
| skeptical | (490, 604), (570, 604) | 530 | flat line from corner to corner, y 604 (the approved face: no mouth) | flat-topped deadpan mouth, bottom 628 | the same, bottom 648 |

**Style (SPEC §5, §6).**
- **Closed** mouths are one ink line, 16 u, with round caps, like the approved thinking and
  investigating mouths.
- **Half and open** mouths are an ink cavity, a red tongue dome clipped to it, and a 12 u ink rim with
  round joins, like the approved open mouths.
- Colours are ink `#0B0B0E` and red `#E53935` only.

**One mouth opening and closing.**
- The three states of an expression start and end at the same corner points. The shocked O states
  share their widest points and centre.
- Their left and right extents stay within 10 u of each other, and their widths within 12 %.
- A talking sequence therefore opens and closes one mouth in place: the jaw drops below the corners.
  The thinking and investigating openings keep their off-centre, tilted line. The skeptical mouth stays
  flat and deadpan.

**Clearance** (measured by `../build/verify_mouths.mjs`; the new states must keep at least 20 u). These
are the smallest values over the new states:
- from the eyes and brows: 22.5 u (default closed);
- from the screen outline: 36.5 u;
- from a prop: 27.5 u (thinking open, to the chin-rest hand).

The approved default open mouth sits 12.5 u above the screen outline, as approved.

**64 px.** Every state is legible, and the three states of each expression differ from one another in
a 64 px wide head render. `verify_mouths.mjs` counts the differing pixels, and the review sheet shows
the renders.

## Build and checks

From `../build`:

```
node build_mouths.mjs     # writes the 18 files (the approved states copied from the approved files)
node verify_mouths.mjs    # ALL CHECKS PASS or the failures
node sheet_mouths.mjs     # ../../review/mouths.jpg
```

The repository's brand test (`modules/animation/src/brand/say-what-brand.test.ts`) also checks these
files: the set, the approved state against the approved mouth, ids and format, and a render fingerprint
of each file in `../../fingerprints/mascot/mouths/`.
