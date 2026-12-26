import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CONNECTIVE_BOUNDARY, NARRATOR_FRAMING, NARRATOR_LAYOUT, NARRATOR_LIMITS, NARRATOR_TIMING, RENDER_LIMITS, TRANSITION_MS } from '@docengine/core';
import { HALO } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { CLIP_VIGNETTE, CONNECTIVE_TIMING, FRAME_RENDER_VERSION, LOWER_THIRD_TEXT, MAX_DRY_JOIN_MS, MIN_TAIL_MS, TRANSITION_BACKDROP } from './presenter-spec.ts';

/**
 * EPISODE_FRAME_RENDER skips a connective segment whose input hash is
 * unchanged. The hash covers the segment's data and FRAME_RENDER_VERSION; it
 * does not cover the code that draws the segment. This test is the tie
 * between the two: it fails whenever that code or its timing constants
 * change, until the change has been looked at.
 *
 * When it fails:
 *  - the change is one a viewer could see (the picture, the motion, the
 *    timing, the mouth): bump FRAME_RENDER_VERSION, then record the new
 *    version and digest in RECORDED;
 *  - it is not (a comment, a rename, a refactor that draws the same frames):
 *    record the new digest and leave the version.
 *
 * episode-frame.3 (the narrator on screen, SW-024): the cold open of a
 * channel with a narrator draws him from his corner over its clips
 * (narrator-overlay.tsx, laid over the scenes by episode.tsx), the clip's
 * lower third moves to the right (clip.tsx), and a clip that met a story's
 * narrator is rendered again without him. Both files joined SOURCES, and the
 * narrator's rules joined CONSTANTS. A segment without the narrator is drawn
 * as before and still hashed with episode-frame.2 (frameRenderVersionOf).
 *
 * SW-031 (the living narrator, clean captions) changed narrator-overlay.tsx,
 * presenter.tsx, mascot-rig.ts and episode.tsx without changing a connective
 * segment's frames: its narrator carries no motion (coldOpenNarrator), it has
 * no burned-in captions, and the rig's default amplitudes are the
 * presenter's. A new digest, the same version. Then mouth.ts gained the
 * lively narrator's syllabic rule beside MOUTH_RULE, which a connective
 * segment still uses: its levels are the same to the byte (mouth.test.ts
 * checks them on the tuning speech). A new digest, the same version. Then
 * narrator-overlay.tsx learnt to draw a narrator with a scale and a bleed
 * (bigger, past the frame's edges, fading in place): the cold open's
 * narrator has neither (coldOpenNarrator), so he is drawn as before. A new
 * digest, the same version.
 *
 * episode-frame.4 (SCENE-2, one narrator in the episode): the cold open's
 * narrator takes the profile's scale, bleed and living motion (so the cold
 * open draws him the size, in the place and moving as the stories do; the
 * living motion is narrator-motion.ts's, which joined SOURCES, and his corner
 * NARRATOR_FRAMING's, which joined CONSTANTS), his corner holds his art's whole
 * reach (his halo's light is measured there), and a channel whose narrator's
 * mouth is 'lively' talks with LIVELY_MOUTH_RULE on the voice's characters in
 * every connective segment (presenterMouthLevels). A segment without the
 * channel's narrator and without the lively mouth keeps episode-frame.3 or .2
 * (frameRenderVersionOf), and is not rendered again.
 *
 * episode-frame.5 (SW-033, the title flash): a cold open whose format part has style TITLE_FLASH is drawn by
 * title-flash.tsx (its motion in title-flash-motion.ts, laid in by episode.tsx) from the spec title-flash.ts builds;
 * the three joined SOURCES (their timing, themes and motion constants are in them). The segments episode-frame.4
 * named move to episode-frame.5 with it: NARR-1's blink cut (SW-034) changes the narrator's picture without a bump of its own; the digest is recorded over both.
 * A segment without the flash, the narrator or the lively mouth keeps episode-frame.3 or .2.
 * INTEG-2, before episode-frame.5 went live: a slam grows from its capitals' top (and after another word of its line,
 * from its left edge) and is capped inside the frame, so a last line no longer covers the line above as it slams in.
 * A new digest, the same version: nothing has been rendered at episode-frame.5 outside staging.
 * CAPS-1 (SW-041, the caption look burned into the episode): a lower third takes an optional `bottom` (presenter.tsx,
 * clip.tsx and lower-third.tsx draw it there; presenter-spec.ts sets it from SpecCommon.captionLift), which the frame
 * render gives every lower third of a channel whose guide version has a caption look, so it sits above the captions'
 * band. The lift is in the segment's data, and so in its hash: such a segment renders again. Without it every spec
 * and every frame is what it was. A new digest, the same version.
 * episode-frame.6 (SW-042, the narrator's modes), on top of CAPS-1's digest: episode.tsx and narrator-overlay.tsx
 * draw a story narrator's modes from narrator-modes.ts, which joined SOURCES. A connective segment's narrator has no
 * modes: its picture is episode-frame.5's to the pixel (the 16:9 pixel goldens), and the version moves with the code.
 * KI-743 (the narrator's places): narrator-modes.ts and narrator-overlay.tsx move a story narrator's corner a little at
 * a cut, to a place his spec gives (narrator.places, held inside his reserved corner). A connective segment's narrator
 * has no places (coldOpenNarrator gives none), so every frame is drawn where it was. A new digest, the same version.
 * KI-743 (the set's lines kept off the narrator): his timeline (narratorTimeline, narratorLife, settleAtEntries,
 * CHANGE_FRAMES) moved word for word from narrator-overlay.tsx into narrator-timeline.ts, which the overlay imports and
 * which joined SOURCES, so the line check draws him from the very timeline the overlay does. The same frames: a new
 * digest, the same version.
 * KI-799 (a spring keeps out of the captions' band on the way): modeFrames moves a frame of a spring between two of a
 * story narrator's sizes a little to the left where his art would reach into the band on the way. A connective
 * segment's narrator has no modes, so no moments and no springs: every frame is drawn where it was. A new digest, the
 * same version.
 * DIP-1 (KI-832, SW-093: the narrator through a dip): episode.tsx gives the overlay the scenes' timings, and
 * narrator-overlay.tsx draws him through a colour filter towards the style's background where the scenes cover less
 * than the whole frame (timing.ts pictureCover: a dip, or a fade that meets no overlap). Every scene of a connective
 * segment joins the next by a cut (presenter-spec.ts, title-flash.ts), so the scenes cover every frame of it and he is
 * drawn as before, with no filter in the page: every frame is drawn where it was. A new digest, the same version.
 * KI-852 (SW-114: his moves keep clear of the picture's cuts): narrator-modes.ts gained momentMoves, the span of each
 * move modeFrames draws for a moment, which the planner reads to keep his moves off the cuts. modeFrames is unchanged
 * and nothing that draws calls it: every frame is drawn where it was. A new digest, the same version.
 * episode-frame.7 (LIPS-1): mouth.ts's lively rule closes the narrator's mouth at a join between two words only where
 * the voice falls there, when the voice's characters are timed. A connective segment of a channel with the lively
 * mouth talks with it, so its mouth can differ: the version moves (presenter-spec.ts).
 * episode-frame.8 (HOST-4, KI-983): presenter.tsx draws natural blinks where a presenter scene asks for them, and
 * presenter-spec.ts asks in every segment of a channel with the lively mouth: the version moves. Any other segment
 * carries no such field and is drawn as it was (presenter.int.test.ts compares the pixels, presenter-spec.test.ts the
 * spec). With it episode.tsx gives a stage scene its place on the video's clock, which the stories' people sway on: no
 * connective segment has a stage scene.
 */

/** What draws a connective segment: the spec builders here, and what packages/render draws for a presenter, clip or title-flash scene and over every scene. */
const SOURCES = [
  '../../../packages/render/src/compositions/presenter.tsx',
  '../../../packages/render/src/compositions/clip.tsx',
  '../../../packages/render/src/compositions/narrator-overlay.tsx',
  '../../../packages/render/src/compositions/narrator-timeline.ts',
  '../../../packages/render/src/compositions/narrator-motion.ts',
  '../../../packages/render/src/compositions/narrator-modes.ts',
  '../../../packages/render/src/compositions/episode.tsx',
  '../../../packages/render/src/compositions/lower-third.tsx',
  '../../../packages/render/src/compositions/mascot-rig.ts',
  '../../../packages/render/src/compositions/timing.ts',
  '../../../packages/render/src/mouth.ts',
  '../../../packages/render/src/compositions/title-flash.tsx',
  '../../../packages/render/src/compositions/title-flash-motion.ts',
  './presenter-spec.ts',
  './title-flash.ts',
];

/** The timing and look constants a segment is built with (those of other packages too). */
const CONSTANTS = {
  CONNECTIVE_TIMING,
  TRANSITION_BACKDROP,
  CLIP_VIGNETTE,
  MAX_DRY_JOIN_MS,
  MIN_TAIL_MS,
  LOWER_THIRD_TEXT,
  CONNECTIVE_BOUNDARY,
  TRANSITION_MS,
  presenter: RENDER_LIMITS.presenter,
  minSceneMs: RENDER_LIMITS.minSceneMs,
  fps: RENDER_LIMITS.fps,
  // The cold open's narrator: his corner, his windows' rules and slides, his halo's threshold.
  narrator: { NARRATOR_LIMITS, NARRATOR_LAYOUT, NARRATOR_TIMING, nearBlackLuma: HALO.nearBlackLuma },
  // His size, his bleed and his art's reach (SCENE-2: the cold open's narrator as the stories' corner draws him).
  framing: NARRATOR_FRAMING,
};

const RECORDED = { version: 'episode-frame.8', digest: 'f67686020ea41dfd09ea594eed11bfec3c410e6c56be97c5703023572e1c4fe8' };

function lookDigest(): string {
  const hash = createHash('sha256');
  for (const file of SOURCES) {
    hash.update(file);
    hash.update(readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8').replace(/\r\n/g, '\n'));
  }
  hash.update(JSON.stringify(CONSTANTS));
  return hash.digest('hex');
}

describe('the look of a connective segment', () => {
  it('does not change without FRAME_RENDER_VERSION being looked at', () => {
    expect({ version: FRAME_RENDER_VERSION, digest: lookDigest() }, 'The code that draws a connective segment changed: see the note at the top of this file').toEqual(RECORDED);
  });
});
