# A library of styles: design

Date: 2026-12-19. Status: STYLE-0, a design only. Nothing in it is built, drawn, bought or changed on production. It is
the "style library" step of [SAAS.md](SAAS.md) §7 (1). The owner (2026-12-19, SW-128): "we need a bunch of different
styles". New art is the owner's to approve, and any drawing or sample render that costs money is theirs to start.

## 1. What a style is in the code today

A channel's look lives in its style guide, a versioned record (`ChannelStyleGuide`). A new version is made on each
change, and a render is pinned to the version it started with. The look is spread over several parts of that guide:

| Part | Where | What it decides |
|---|---|---|
| Style pack | `ChannelStylePack`, `packages/core/src/contracts/channel.ts` | `promptFragment` (words added to every picture's prompt), `bannedLooks` (the negative prompt, also checked by the picture check), `anchors` (one reference person and one reference place, stored as library pictures) and `modernAnchors` (a pair for stories of the last 50 years) |
| Visual section of the profile | `ChannelVisual`, `packages/core/src/contracts/channel-profile.ts` | `medium` (the word the prompts use), `framing`, `lighting` (`flat-even` or `dramatic`), `shading` (`none` or `cel`), `presence` (a guide in every scene, a presenter only, or none), the narrator, period costume, captions, staging rules, honesty labels |
| Render pack | `RenderStylePack`, `packages/core/src/contracts/render-spec.ts` | 8 palette colours, the display, body and caption fonts, grain, vignette, and motion (`cartoon` or `calm`) |
| Production | `ChannelProduction` in the profile | `imageModel` (Seedream 5.5 for Say What?) and `lookThreshold` (the look judge's pass mark, 4 to 9; Say What?'s is 8) |
| Pacing | `PacingRules`, `channel.ts` | longest still, longest shot, cuts per sentence, words on the picture (none, marks or words) |
| Storyboard family | `CHANNEL_VISUAL_PRESETS`, `packages/core/src/contracts/visual-profile.ts` | camera, lenses and density for the storyboard planner only (`cut-out-cartoon` for Say What?) |

The animation engine reads the visual section through `visualPolicy` (`modules/animation/src/visual-policy.ts`).
Its rules branch on a few tests of it: `flatLook` (even light, no shading), `dramaticLight`, `guideInEveryScene`,
`cartoonWithoutGuide` (a flat look with no guide in every scene: in practice, Say What?), `anchorIsStyleOnly` and
`stagingRules`.

How a look is made and approved today, all of it by hand for one channel:

1. Its words, palette and fonts are written into a guide version: Say What?'s came in through its seed
   (`modules/channel/src/channels/say-what.ts`, `say-what-seed.ts`).
2. Its anchors are drawn and the owner approves them. The modern pair is drawn for under US$1 from the channel page,
   3 people and 3 places, and the owner picks one of each (SW-043).
3. The look bench (`modules/animation/src/bench/look.ts`) renders fixed fixtures in the look and passes it only when
   every scene's lowest score reaches the pass mark. Say What?'s bench run cost US$0.10.
4. A 30-second sample render (the Sample page) shows the look, the narrator and the captions on a real story.
5. Every picture a render draws must still pass the picture check (`modules/animation/src/cast/qa.ts`).

## 2. What holds a second style back

Say What?'s look is the only one the engine has been tuned on. Some of what makes it work is set per channel; some is
written into the engine. These are the places a second style would trip on:

1. **One test stands in for many features.** `cartoonWithoutGuide` switches on the stick-figure build, the insert
   card, the limits on prop sizes, keeping people clear of painted vehicles, large-object rules, staged maps and
   charts, and spoken labels. None of these is about lighting or shading, yet a style with dramatic light or cel
   shading would lose all of them. Each needs its own field in the profile.
2. **The figure build** (`STICK_BUILD`, `modules/animation/src/cast/prompts.ts`) is written for the cut-out's thin
   limbs.
3. **The look judge's wording** (`modules/animation/src/stage/look.ts`) says "CARTOON" or "ILLUSTRATED SCENE" and gives
   cut-out examples.
4. **Pictures drawn on white.** People and props are drawn on plain white (`SPRITE_FRAMING`) and cut out of it, and the
   paper-gap step clears white left inside a drawing. Styles with dark outlines suit this. A style whose drawing is
   itself white or pale (chalk on a board, white linework) would be cut away with the paper.
5. **Time of day as a tint** over the shot, which suits flat colour but not a painted, lit look.
6. **The render pack falls back to the cartoon's**, and motion to `cartoon`.
7. **Only one approved anchor pair** is in the repository, and the bench and the sample know only two fixed looks
   (`LOOK_BENCH_PROFILES`: `history-economics` and `say-what`).
8. **The presenter rig** (Say What?'s narrator) has fixed poses and expressions. A style with a narrator needs its own
   rig, and a style without one needs none.
9. **The episode reviewer's prompt** (`modules/episode-media/src/vision-review.ts`) calls every episode "an
   illustrated documentary episode".
10. **Closed lists** for lighting, shading, presence and thumbnail layouts.

None of this is large on its own. Together it is the main engineering work of a style library: about 1 to 2 weeks,
with tests that each rule follows its own field and that Say What?'s renders do not change.

## 3. What a style would be

A **style** is a named, versioned preset that the guide is filled from:

- the style pack's words and banned looks, and its two pairs of anchors;
- the visual section (medium, lighting, shading, framing, captions) and the feature fields that today hide behind
  `cartoonWithoutGuide` (figure build, prop limits, maps and charts, insert card, labels);
- the render pack (palette, fonts, grain, motion);
- the drawing model and the look judge's pass mark;
- a short sample video and three stills for the customer to choose from;
- a record of how it passed: its bench scores, its sample's look score, the owner's approval and the date.

A customer's channel takes a style's version as its starting guide. They may change their own name, logo, palette and
fonts, but not the look's anchors: a new look is a new style. Their channel's own drawings (their people and places)
are drawn from the style's anchors and belong to their workspace only. No customer's channel ever uses Say What?'s
mascot, characters or brand.

A style is approved once, by the owner, and published to the library. A later change makes a new version. A channel
on the old version keeps it until its owner chooses to move.

## 4. How a new style is made and judged

| Step | What happens | Cost (estimate) | Who |
|---|---|---|---|
| 1. Style sheet | Words, banned looks, palette, fonts, feature fields; checked against a list of named shows, studios and artists it must not copy | none | me |
| 2. Anchors | A few people and places drawn in the words; the owner picks one of each (as the modern anchors are picked) | under US$1 | the owner starts and picks |
| 3. Look bench | The fixed fixtures rendered in the style; passes only if every scene reaches the pass mark | about US$0.10 to US$1 | the owner starts |
| 4. Sample | 30 seconds of a real story, with the look judge's scores | a few dollars, priced by the render's own estimate before it starts | the owner starts |
| 5. Approval | The owner watches the sample and approves; the style is published | none | the owner |

A style that fails the bench goes back to step 1 with the judge's notes, at most twice before it is dropped. A style
costs about US$2 to US$5 to try, plus my time. The first few will also find rules in the engine that still assume
the cut-out look; those fixes are the work in §2.

Later, customers could make their own style from reference pictures. That needs a check that the references are
their own or licensed and copy no one's characters. It is left out of the first version.

## 5. A first list for the owner

Each of these suits the engine as it is: people and props drawn with clear outlines on white, set over a painted
place. None names or copies a show, studio or living artist.

| # | Style | What it looks like | Fits | Note |
|---|---|---|---|---|
| 1 | Flat cut-out cartoon | Today's look: flat colour, thick outlines, thin limbs | history, explainers, true crime | ready; customers get their own anchors, never Say What?'s |
| 2 | Ink comic | Bold black ink, halftone dots for shade, 4 or 5 strong colours | true crime, war, mysteries | halftone's small white gaps must survive the paper-gap step; tested at the anchor step |
| 3 | Storybook | Soft gouache colour, rounded shapes, gentle outlines | children's history, folk tales, science for kids | calm motion; softer outlines are a risk for the cut-out, so tested first at the anchor step |
| 4 | Mid-century educational | Limited 1950s palette, simple geometric people, flat shapes | business, economics, "how it works" | close to today's engine; little to change |
| 5 | Clean flat vector | No outlines, clean shapes, a brand's own colours | company explainers, tech, finance | edges without outlines need the cut-out tested; brand palette from the customer |
| 6 | Woodcut and engraving | Black line hatching on cream paper, one or two spot colours | ancient history, myths, religion | the cream is the place's; people are drawn on white as now, and the hatching must survive the cut-out |

Left out for now: chalk on a board (white drawing would be cut away with the paper, §2 item 4), photographic or
realistic looks (the picture check and the cut-out are built for drawings, and real-looking people raise consent
questions), and anime-like looks (too close to particular studios' work to keep clear of copying).

## 6. In what order

1. **Now (no spend):** this design; the owner picks 2 or 3 styles to try first.
2. **Engine work (about 1 to 2 weeks, after the pilot):** the fields in §2 one by one, each with tests that Say What?
   renders the same; the bench and the sample take any style; the reviewer's prompt takes the style's words.
3. **First styles (owner's spend, about US$2 to US$5 each):** steps 1 to 5 of §4 for the chosen styles.
4. **Library page:** the customer's choice of style, with the sample videos (part of SAAS.md §7 (3)).

## 7. Decisions for the owner

1. **Which styles to try first**: 2 or 3 of §5. Recommended: 2 (ink comic) and 4 (mid-century educational), because
   they differ most from today's look while needing the least new engine work, then 3 (storybook) for a softer
   market.
2. **When**: the engine work after the pilot is published (recommended), so it does not slow story 1 to 4.
3. **Customers' own styles**: later, not in the first version (recommended).
