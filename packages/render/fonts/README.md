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
