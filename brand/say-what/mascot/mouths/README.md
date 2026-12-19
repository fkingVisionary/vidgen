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

**Say What?'s narrator talks livelier (SW-031).** The owner on the production sample: "on the first pass I felt
like his lips weren't animated enough like they weren't lining up with the words much". The profile's
`narrator.mouth: 'lively'` (guide v6) replaces the restrained rule above for the narrator in his corner, with the same
four states and art (no new drawings). `LIVELY_MOUTH_RULE` in `mouth.ts`:

- Each syllable is a peak of the narration's loudness (its nucleus). The mouth opens on a loud nucleus and is half open
  on a quiet one.
- It closes at the dip between two syllables when the voice falls far enough there, at a join between two words where
  the voice falls to 0.6 of the quieter word's loudest frame (LIPS-1, SW-130; at every join with words alone), and on
  every m, b and p the character timings show (a closure the holds always keep).
- The holds (three frames), the edges and the rest are the restrained rule's. There is no lead: the timings are moved
  onto the clock the narration is heard on instead (below).

Measured on local narration-shaped speech: the two sample stories' lines and two more, 267 s in four voices with
their word, phoneme and character timings known. The speech went through a sample's own timing path: MP3 takes,
joined, placed after the title card, metered. It is `packages/render/test/fixtures/mouth-tuning-speech.json`.

| On the tuning speech (four voices) | Before: the restrained rule, as the narrator had it (words only) | After: the lively rule (words and characters, as heard) |
|---|---|---|
| Open, of the talking frames | 5–8% | 32–34% |
| Half | 61–64%, in runs of 9–10 frames on average, up to 28–33 (1 s) | 17–19%, runs of about 4 frames, up to 7–8 |
| Closed (pauses inside a stretch included) | 31–33% | 48–50% (34–37% of the voiced frames) |
| Changes a second | 4.1–4.4 | 6.2–6.6 |
| Shortest state | 3 frames | 3 frames |
| Syllable nuclei shown open | 15–22% | 84–93% |
| Joins between words closed | 58–71% | 87–91% |
| Bilabials closed, as heard | 24–34% | 100% |
| Mouth open with no word heard (the Judge's rule) | 0 frames | 0 frames |

With words only (a storyboard's render, whose narration does not carry the characters yet) the lively rule gives open
32–34%, 6.3–6.6 changes a second and open on 84–93% of the nuclei. It closes on 66–76% of the bilabials.

**Joins where the voice runs on (LIPS-1, SW-130).** The table is the rule as SW-031 made it, closing every join. On
story 1's real narration (an ElevenLabs voice, 7:54, through the render's own timing path) a join is timed as the space
between two words (80 ms at the median), and on a quarter of the joins the voice runs on through it. Closing every join
held the mouth shut on 35% of the frames where the voice is loud. With the characters timed, a join now closes only
where the voice falls there: on story 1, shut on 16% of the loud frames and open or half on 91% of the loudest
syllables (73% before), every word-initial m, b and p still closed. On the tuning speech: open 32–35%, half 17–20%,
6.3–6.6 changes a second, open on 86–96% of the nuclei, closed at 84–88% of the joins and on every bilabial, shut on
2.7–5.1% of the loud frames (4.4–7.8% before). The timings sat on the sound (a word after a pause starts 23 ms after
its timing at the median, the MP3's 25 ms priming), and the mouth follows the loudness with no lag.

**Timed on the sound.** A narration joined from MP3 takes is heard 23.9–25.1 ms after the clock its words are timed on.
The join drops each take's gapless header, so the decoder plays the encoder's and its own priming: 1105 samples,
25.1 ms at 44.1 kHz. Each take also lands within ±13 ms of its place, because the silence between takes is written in
whole 26 ms frames. The restrained rule's one frame of lead came on top of that: its word and bilabial cues showed
about 58 ms before they were heard. The lively mouth moves its timings by the priming (`narrationLateMs`) and has no
lead.
- With no lead, it closes on every heard bilabial.
- With one frame of lead, it closes on 92% of them; with two frames, on 60–72%.
- The frame grid already shows each shape up to a frame before its sound.

**Through a change of face or pose (SW-034).** The rig never fades between faces or poses: a change of face is a
blink cut and a change of pose a hard swap inside a squash. The mouth does not take part.
- Every frame draws the mouth state the levels give, on whichever face is showing. The new face speaks from its swap
  frame, the old one up to the frame before.
- A swap on a closure keeps the mouth closed, so an m, b or p is never opened by a change.
- The lively mouth's numbers on the tuning speech are unchanged: open on 32–34% of the talking frames, 6.2–6.6
  changes a second, every heard bilabial closed.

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
