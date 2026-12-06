import { describe, expect, it } from 'vitest';
import { SAY_WHAT_PROFILE_V1 } from '../../../../test/fixtures/say-what-profile.ts';
import { CAPTION_LIFT_GAP, CaptionLook, captionBlock, captionLift, captionLookIssues, captionLookKey } from './caption-look.ts';
import { ChannelProfile } from './channel-profile.ts';
import { narratorZone } from './narrator.ts';
import { CARTOON_RENDER_STYLE, RenderSpec } from './render-spec.ts';

/** The caption look (SW-041): one band, clear of the narrator's corner, in the brand's colours, the 16:9 frame's only. */

const LOOK = CaptionLook.parse({
  font: 'Montserrat ExtraBold',
  size: 0.086,
  lineHeight: 1.12,
  outline: 0.09,
  shadow: 0.07,
  colours: { text: '#FFFFFF', spoken: '#FFD700', outline: '#0B0B0E', shadow: '#0B0B0E' },
  maxLines: 2,
  lineChars: 17,
  band: { x0: 0.25, x1: 0.75, baseline: 0.89 },
});
const NARRATOR = { height: 0.42, scale: 1.4, bleed: { left: 0.1, below: 0.18 } };

describe('a caption look', () => {
  it('covers its band from the top line’s tallest glyphs to the last line’s shadow, inside title safe', () => {
    const b = captionBlock(LOOK);
    expect(b.x0).toBe(0.25);
    expect(b.x1).toBe(0.75);
    // Two lines: the last baseline less one line, less the tallest glyphs (a slash; the dots of i and j nearly) and the outline.
    expect(b.y0).toBeCloseTo(0.89 - 1.12 * 0.086 - (0.842 + 0.09) * 0.086, 9);
    expect(b.y1).toBeCloseTo(0.89 + (0.251 + 0.09 + 0.07) * 0.086, 9);
    expect(b.y1).toBeLessThan(0.95);
    expect(captionBlock({ ...LOOK, maxLines: 1 }).y0).toBeGreaterThan(b.y0);
    // A lower third lifted by captionLift ends above the band's top, by the gap.
    expect(1 - captionLift(LOOK)).toBeLessThanOrEqual(b.y0 - CAPTION_LIFT_GAP + 1e-9);
  });

  it('refuses a band outside title safe, too narrow, or starting above the frame', () => {
    expect(CaptionLook.safeParse({ ...LOOK, band: { ...LOOK.band, x0: 0.02 } }).success).toBe(false);
    expect(CaptionLook.safeParse({ ...LOOK, band: { ...LOOK.band, baseline: 0.93 } }).success).toBe(false);
    expect(CaptionLook.safeParse({ ...LOOK, band: { x0: 0.4, x1: 0.6, baseline: 0.89 } }).error?.issues[0]?.message).toMatch(/narrower than 0.25/);
    expect(CaptionLook.safeParse({ ...LOOK, size: 0.12, lineHeight: 1.6, band: { ...LOOK.band, baseline: 0.5 } }).success).toBe(true);
    expect(CaptionLook.safeParse({ ...LOOK, colours: { ...LOOK.colours, text: 'white' } }).success).toBe(false);
  });

  it("is clear of the narrator's corner at his largest, and says so when it is not", () => {
    expect(captionLookIssues(LOOK, { narrator: NARRATOR })).toEqual([]);
    expect(captionLookIssues(LOOK)).toEqual([]);
    expect(captionBlock(LOOK).x0).toBeGreaterThan(narratorZone(NARRATOR, 16 / 9).reserved.x1);
    const wide = { ...LOOK, band: { ...LOOK.band, x0: 0.1 } };
    expect(captionLookIssues(wide, { narrator: NARRATOR })[0]).toMatch(/meets the narrator's corner/);
  });

  it('is keyed the same whatever the order of its keys', () => {
    const shuffled = { band: LOOK.band, colours: { shadow: LOOK.colours.shadow, outline: LOOK.colours.outline, spoken: LOOK.colours.spoken, text: LOOK.colours.text }, lineChars: 17, maxLines: 2, shadow: 0.07, outline: 0.09, lineHeight: 1.12, size: 0.086, font: LOOK.font } as CaptionLook;
    expect(captionLookKey(shuffled)).toBe(captionLookKey(LOOK));
    expect(captionLookKey({ ...LOOK, size: 0.08 })).not.toBe(captionLookKey(LOOK));
  });
});

describe('the caption look in a profile and a render spec', () => {
  const visual = SAY_WHAT_PROFILE_V1.visual!;
  const narrated = { ...SAY_WHAT_PROFILE_V1, visual: { ...visual, presence: 'presenter-only', narrator: { targetCoverage: 0.75, minCoverage: 0.6, ...NARRATOR, maxAwayMs: 15_000 } } };

  it('is optional: a profile without one parses as before', () => {
    expect(ChannelProfile.parse(SAY_WHAT_PROFILE_V1).visual).not.toHaveProperty('captionLook');
    expect(ChannelProfile.parse({ ...SAY_WHAT_PROFILE_V1, visual: { ...visual, captionLook: LOOK } }).visual.captionLook).toEqual(LOOK);
  });

  it("refuses a band that meets the narrator's corner, and colours that are not the brand's", () => {
    expect(ChannelProfile.safeParse({ ...narrated, visual: { ...narrated.visual, captionLook: LOOK } }).success).toBe(true);
    const meets = ChannelProfile.safeParse({ ...narrated, visual: { ...narrated.visual, captionLook: { ...LOOK, band: { ...LOOK.band, x0: 0.12 } } } });
    expect(meets.error?.issues.map((i) => i.path.join('.'))).toEqual(['visual.captionLook.band']);
    const off = ChannelProfile.safeParse({ ...SAY_WHAT_PROFILE_V1, visual: { ...visual, captionLook: { ...LOOK, colours: { ...LOOK.colours, spoken: '#00FF00' } } } });
    expect(off.error?.issues.map((i) => i.message)).toEqual(['visual.captionLook.colours.spoken #00FF00 is not one of the brand colours']);
  });

  it("is the 16:9 frame's: a portrait spec with a look is refused", () => {
    const spec = { version: 2, fps: 30, width: 1920, height: 1080, durationMs: 1000, transitionMs: 0, style: CARTOON_RENDER_STYLE, scenes: [{ id: 'a', shotKey: null, startMs: 0, endMs: 1000, transitionIn: 'cut', transitionOut: 'cut', template: 'motion', params: { kind: 'kinetic', text: 'Say' } }], captions: { style: 'bold', words: [{ text: 'Say', startMs: 0, endMs: 400 }], look: LOOK } };
    expect(RenderSpec.safeParse(spec).success).toBe(true);
    const portrait = RenderSpec.safeParse({ ...spec, width: 1080, height: 1920 });
    expect(portrait.error?.issues.map((i) => i.path.join('.'))).toEqual(['captions.look']);
  });
});
