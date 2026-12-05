import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { SAY_WHAT_BRAND_FILES, SAY_WHAT_REACTION_POSE, brandAssetKey, brandRole, sayWhatBrandFile, sayWhatProfile } from '@docengine/channel';
import { ChannelProfile } from '@docengine/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { composeThumbnailLayout, mascotAsset, thumbnailLayoutsFor } from './packaging.ts';

/**
 * Plan #6's mascot layouts with the profile the Stage 3 seed writes (the
 * canonical Say What? profile with its brand files registered): the mascot
 * layout finds the shocked pose among the brand assets, and draws it from the
 * approved vector art itself, with no change to the Packager.
 */

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
// Stand-ins for the ids the seed gives each registered file, by role.
const ids = new Map(SAY_WHAT_BRAND_FILES.map((f, i) => [f.role, `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`]));
const profile = ChannelProfile.parse(sayWhatProfile({ assets: ids }));
const reaction = brandRole.mascotPose(SAY_WHAT_REACTION_POSE);

describe("Say What?'s mascot layouts, from the seeded profile", () => {
  it('offers its three layouts, the banner over the painted scene first (SW-035; the mascot is optional)', () => {
    expect(thumbnailLayoutsFor(profile.thumbnail)).toEqual(['banner-scene', 'big-reaction', 'subject-dominant']);
  });

  it('finds the shocked pose as the mascot image, before the vector master', () => {
    expect(mascotAsset(profile.brand)).toEqual({ assetId: ids.get(reaction), key: brandAssetKey(reaction) });
  });

  it('draws the mascot layout from the approved vector art', async () => {
    const mascot = new Uint8Array(readFileSync(`${ROOT}${sayWhatBrandFile(reaction).path}`));
    for (const side of ['left', 'right'] as const) {
      const png = await composeThumbnailLayout('mascot-reaction', { set: null, sprite: null, mascot, text: 'it was real', side }, profile.thumbnail);
      const meta = await sharp(png).metadata();
      expect([meta.width, meta.height, meta.format]).toEqual([1280, 720, 'png']);
      // The mascot stands at the edge away from the subject, where the words never reach: something is drawn there, not
      // the flat background.
      const band = await sharp(png).extract({ left: side === 'right' ? 16 : 1280 - 16 - 200, top: 40, width: 200, height: 640 }).stats();
      expect(Math.max(...band.channels.slice(0, 3).map((c) => c.stdev))).toBeGreaterThan(20);
    }
    // Two full-size thumbnails are drawn: on a loaded machine that passes the default five seconds.
  }, 30_000);
});
