import { SAY_WHAT_CAPTION_LOOK } from '@docengine/channel';
import { describe, expect, it } from 'vitest';
import { burnKeyOf, burnSkipRoles, burnedParts, captionBurnKey } from './caption-burn.ts';
import { PREVIEW_ENCODE, storyPreviewKey } from './story-preview.ts';

/** The episode's burned-in captions (SW-041): what a cut burns, and what a donor cut must have burned to lend its master. */

describe("an episode's caption burn", () => {
  it('is keyed on the look, the burn and the roles left out: another look, or none, is another master', () => {
    const key = captionBurnKey(SAY_WHAT_CAPTION_LOOK, []);
    expect(captionBurnKey({ ...SAY_WHAT_CAPTION_LOOK }, [])).toBe(key);
    expect(captionBurnKey({ ...SAY_WHAT_CAPTION_LOOK, size: 0.08 }, [])).not.toBe(key);
    expect(captionBurnKey(SAY_WHAT_CAPTION_LOOK, ['COLD_OPEN'])).not.toBe(key);
    // A manifest's key: its captionBurn's; none (a cut made before CAPS-1, or one that burned nothing) is null.
    expect(burnKeyOf({ captionBurn: { key, version: 'caption-burn.1', cues: 3, events: 5, ms: 10, skipRoles: [] } })).toBe(key);
    expect(burnKeyOf({ captionBurn: null })).toBeNull();
    expect(burnKeyOf({ segments: [] })).toBeNull();
    expect(burnKeyOf(null)).toBeNull();
  });

  it("a story's preview is keyed on its look and its encoder's settings, and is no cut's burn (KI-988)", () => {
    const key = storyPreviewKey(SAY_WHAT_CAPTION_LOOK);
    expect(storyPreviewKey({ ...SAY_WHAT_CAPTION_LOOK }, { ...PREVIEW_ENCODE })).toBe(key);
    // As a cut's copy to watch is made: a preview made another way is made again.
    expect(PREVIEW_ENCODE).toEqual({ crf: 23, maxrateKbps: 8_000 });
    expect(storyPreviewKey(SAY_WHAT_CAPTION_LOOK, { ...PREVIEW_ENCODE, crf: 18 })).not.toBe(key);
    expect(storyPreviewKey(SAY_WHAT_CAPTION_LOOK, { ...PREVIEW_ENCODE, maxrateKbps: 5_000 })).not.toBe(key);
    expect(storyPreviewKey({ ...SAY_WHAT_CAPTION_LOOK, size: 0.08 })).not.toBe(key);
    expect(captionBurnKey(SAY_WHAT_CAPTION_LOOK, [])).not.toBe(key);
  });

  it("leaves a title-flash cold open's words out (the title is on the screen), and every other part's in", () => {
    const flash = { format: { parts: [{ part: 'COLD_OPEN', style: 'TITLE_FLASH' }, { part: 'INTRO' }] } };
    expect(burnSkipRoles(flash)).toEqual(['COLD_OPEN']);
    expect(burnSkipRoles({ format: { parts: [{ part: 'COLD_OPEN' }] } })).toEqual([]);
    expect(burnSkipRoles(null)).toEqual([]);
    const word = (t: string, at: number) => ({ text: t, startMs: at, endMs: at + 200 });
    const parts = [
      { startMs: 0, durationMs: 3000, words: [word('Tulip', 400), word('mania!', 700)] },
      { startMs: 3000, durationMs: 5000, words: [word('Hello', 400)] },
    ];
    expect(burnedParts(parts, ['COLD_OPEN', 'INTRO'], ['COLD_OPEN'])).toEqual([{ ...parts[0], words: [] }, parts[1]]);
    expect(burnedParts(parts, ['COLD_OPEN', 'INTRO'], [])).toEqual(parts);
  });
});
