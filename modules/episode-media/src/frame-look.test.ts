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
 * NARR-1 (SW-034, no fades on the mascot) changed mascot-rig.ts, presenter.tsx,
 * narrator-motion.ts and narrator-overlay.tsx: a change of face is a blink
 * cut and a change of pose a squash and a hard swap, in every presenter
 * segment and on the cold open's narrator. That is a picture a viewer sees,
 * so it needs a new FRAME_RENDER_VERSION; TITLE-1 moves it in the same
 * release, and NARR-1 records only its new digest here. Record the digest
 * again over both once they are merged.
 */

/** What draws a connective segment: the spec builders here, and what packages/render draws for a presenter or clip scene and over every scene. */
const SOURCES = [
  '../../../packages/render/src/compositions/presenter.tsx',
  '../../../packages/render/src/compositions/clip.tsx',
  '../../../packages/render/src/compositions/narrator-overlay.tsx',
  '../../../packages/render/src/compositions/narrator-motion.ts',
  '../../../packages/render/src/compositions/episode.tsx',
  '../../../packages/render/src/compositions/lower-third.tsx',
  '../../../packages/render/src/compositions/mascot-rig.ts',
  '../../../packages/render/src/compositions/timing.ts',
  '../../../packages/render/src/mouth.ts',
  './presenter-spec.ts',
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

const RECORDED = { version: 'episode-frame.4', digest: '75bf53ad64f15e65856e5ff194439900ff9b6c86f27df8ad67bb978dfe69fbf6' };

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
