# Say What? mascot: build, verify and review scripts

These scripts generate every SVG in `../` (the master, `heads/`, `views/`, `poses/` and the talking `mouths/`), check them,
and re-render the review sheets in `../../review/`. The SVGs are the canonical files; the scripts
only template hand-written path data (see `../SPEC.md`). Running a builder on unchanged sources
reproduces the committed SVGs byte for byte, so `git diff` after a rebuild shows exactly what a
source edit changed.

Requirements: Node 22 and the workspace dependencies (`pnpm install` at the repository root).
Rendering uses the repository's own sharp, resolved through `modules/animation`. The brand sheet and
the live-text logos need Montserrat installed for a faithful render (`../../logo/SPEC_BRAND.md` §3).

Run everything from this folder.

## Rebuild

```
node build.mjs          # mascot_front.svg + heads/head_*.svg
node build_views.mjs    # views/: three-quarter, side, back (reads the master)
node build_poses.mjs    # poses/: five poses (reads the master and the heads)
node build_mouths.mjs   # mouths/: 3 talking-mouth states per speaking expression (reads the master and the heads)
```

Order matters: the views, poses and mouths copy geometry from the master and the heads. Each builder takes
`OUT=<dir>` to write somewhere else for experiments.

## Verify

```
node verify.mjs && node verify_views.mjs && node verify_poses.mjs && node verify_mouths.mjs
```

Each prints `ALL CHECKS PASS` or lists the failures and exits non-zero. They check well-formed SVG
1.1, the required layer ids, palette-only colours, the byte-identical shared head, faces and locked
body groups, the head tilt in poses, canvas margins and the floor line (measured from renders).
`verify_mouths.mjs` checks the talking mouths (`../mouths/README.md`): the 18 files, their markup, ids
and line weights, the approved state byte-identical to the approved mouth (skeptical has none: its
approved face is mouthless, SW-014), the rebuild, and, measured from renders in master units, the
centring, the shared corners and width of the three states, their clearance from the eyes, brows,
screen outline and props, and that the states differ at 64 px.

The repository's unit tests (`pnpm test` at the root) cover the same ground for every SVG in
`../` and `../../logo/`, logos included, in
`modules/animation/src/brand/say-what-brand.test.ts`: well-formed SVG, palette tokens only, the
required layer ids, the shared head geometry, and a small render of each file compared with its
stored fingerprint in `../../fingerprints/`. After an intended change to the art, regenerate the
fingerprints from the repository root and commit them with the change:

```
UPDATE_BRAND_FINGERPRINTS=1 pnpm exec vitest run --project unit modules/animation/src/brand/say-what-brand.test.ts
```

## Review sheets

```
node review.mjs
```

This re-renders the seven sheets in `../../review/` (JPEG, at most 1800 px wide). Full-size PNGs and
the extra legibility sheets (`heads_64.png`, `master_on_dark.png`, `master_64.png`) go to
`$SHEETS_DIR`, by default `<tmp>/say-what-sheets`. The single steps are `sheets.mjs` (master and
expressions), `sheet_views.mjs`, `sheet_poses.mjs`, `sheet_brand.mjs`, `overview.mjs` and
`sheet_mouths.mjs` (`mouths.jpg`: each speaking expression with its three mouth states at full size and
at 64 px, and a 12-frame talking strip driven by a made-up loudness sequence).

## Helpers

| Script | Use |
|---|---|
| `measure.mjs [file.svg]` | Proportions measured from rendered pixels, layer by layer (SPEC §2) |
| `cmp.mjs <out.png> <view.svg>:<cx>` | A view registered onto the turnaround reference: reference, onion overlay, ours (cx: front 79, 3/4 184, side 286, back 381) |
| `swaptest.mjs <view.svg> <head.svg> <out.svg>` | Drops an expression head's `#face` and its clip defs into a view, to check face swapping |
| `overlay.mjs`, `present.mjs`, `crop.mjs`, `headcmp.mjs`, `svgtool.mjs` | Comparison and rendering helpers used by the sheets |
| `lib.mjs` | Paths, the repository's sharp, and the XML well-formedness check |
| `mouthlib.mjs` | The talking mouths' tables (speaking expressions, approved states) and helpers: verbatim extraction, a head wearing a given mouth state |

The logo and icon builder (Python with fontTools and HarfBuzz) is not part of this folder; see
`../../logo/SPEC_BRAND.md` §8. The logos copy the master's head verbatim, so a change to the
master's head needs a logo rebuild too.
