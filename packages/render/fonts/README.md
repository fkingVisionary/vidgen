# Bundled fonts

The renderer ships these font files so a render style pack can name their
families on any machine. The compositions load them with `@font-face`
(the FontFace API, from the Remotion bundle) when a style pack's display,
body or caption font names their family; the Docker image also installs them
system-wide (fontconfig) for sharp/librsvg text. A render whose style pack
names a family that is neither bundled here nor installed on the machine
fails before its first frame (`packages/render/src/fonts.ts`).

| File | Family | Weights | Upstream file | Licence |
|---|---|---|---|---|
| `BebasNeue-Regular.ttf` | Bebas Neue | 400 | `BebasNeue-Regular.ttf` | SIL Open Font License 1.1, `OFL-BebasNeue.txt` (Copyright © 2010 by Dharma Type) |
| `Montserrat-Variable.ttf` | Montserrat | 100–900 (variable) | `Montserrat[wght].ttf` | SIL Open Font License 1.1, `OFL-Montserrat.txt` (Copyright 2024 The Montserrat.Git Project Authors) |
| `Montserrat-Italic-Variable.ttf` | Montserrat, italic | 100–900 (variable) | `Montserrat-Italic[wght].ttf` | SIL Open Font License 1.1, `OFL-Montserrat.txt` |

The font files are unmodified (only the variable files are renamed, without
the brackets in their upstream names). The SIL Open Font License 1.1 allows
them to be bundled and redistributed with software; each licence file must
stay next to its fonts, and the fonts may not be sold on their own.

To add a font: put the file and its licence here, add it to `BUNDLED_FONTS`
in `packages/render/src/fonts.ts` and to the `FONT_URLS` imports in
`packages/render/src/compositions/fonts.ts`.

## `captions/`: the caption look's static instance (CAPS-1, SW-041)

| File | Family (as libass names it) | Weight | Made from | Licence |
|---|---|---|---|---|
| `captions/Montserrat-ExtraBold.ttf` | Montserrat Captions | 800 | `Montserrat-Variable.ttf` at `wght=800`: `fonttools varLib.instancer Montserrat-Variable.ttf wght=800 --update-name-table --static` (fonttools 4.69.1), then renamed (name IDs 1-6 "Montserrat Captions", 16-17 removed) | SIL Open Font License 1.1, `captions/OFL-Montserrat.txt` |

The episode's caption burn (libass, through FFmpeg's `subtitles` filter with `fontsdir` set to this folder) draws the
caption look with this file. libass cannot pick a variable font's ExtraBold instance from memory (it takes the default
instance, Thin, and emboldens it), so the look's font is vendored here as the variable font's own ExtraBold instance:
the same outlines the browser draws from `Montserrat-Variable.ttf` at weight 800. It is a Modified Version under the
OFL (Montserrat has no Reserved Font Name). It is kept out of the folder above on purpose: the image installs only the
top-level files system-wide, so fontconfig and sharp/librsvg see the fonts exactly as before, and the Remotion bundle
does not carry it. It has a family name of its own ("Montserrat Captions") so that libass never takes the installed
variable font's ExtraBold instance in its place: a burn draws the same pixels on a laptop and in the image.
