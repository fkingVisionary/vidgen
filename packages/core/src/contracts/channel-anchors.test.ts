import { describe, expect, it } from 'vitest';
import { ChannelStylePack, NO_STYLE_ANCHORS, anchorsFor, storyIsModern, storyYear } from './channel.ts';

const classic = { character: '00000000-0000-4000-8000-000000000001', set: '00000000-0000-4000-8000-000000000002' };
const modern = { character: '00000000-0000-4000-8000-000000000003', set: '00000000-0000-4000-8000-000000000004' };

describe('the anchors a story is drawn with (MODERN-1)', () => {
  it("reads a story's latest year from its time and place", () => {
    expect(storyYear('Stockholm, September 2009')).toBe(2009);
    expect(storyYear('Haarlem and Amsterdam, 1634–1637')).toBe(1637);
    expect(storyYear('Strasbourg, 1518')).toBe(1518);
    expect(storyYear('the Tang dynasty')).toBeNull();
    expect(storyYear('flight 12345 over the Atlantic')).toBeNull();
    expect(storyYear(null)).toBeNull();
    expect(storyYear('Babylon, 1750 BC')).toBeNull();
    expect(storyYear('Egypt, 2000 BCE, and Rome, 1200')).toBe(1200);
    expect(storyYear('the 1990s')).toBe(1990);
  });

  it('counts a story as modern within the last recentYears', () => {
    expect(storyIsModern('Stockholm, 2009', 50, 2026)).toBe(true);
    expect(storyIsModern('Paris, 1976', 50, 2026)).toBe(true);
    expect(storyIsModern('Paris, 1975', 50, 2026)).toBe(false);
    expect(storyIsModern('Strasbourg, 1518', 50, 2026)).toBe(false);
    expect(storyIsModern('somewhere, some time', 50, 2026)).toBe(false);
    expect(storyIsModern('Babylon, 2000 BC', 50, 2026)).toBe(false);
    expect(storyIsModern('the present day, worldwide', 50, 2026)).toBe(true);
    expect(storyIsModern('contemporary Tokyo', 50, 2026)).toBe(true);
    expect(storyIsModern('the 21st century', 50, 2026)).toBe(true);
    expect(storyIsModern('Rome, 1990 (as told today)', 30, 2026)).toBe(false);
  });

  it('gives a modern story the modern anchors only once a modern figure is approved', () => {
    const before = { anchors: classic, modernAnchors: NO_STYLE_ANCHORS };
    expect(anchorsFor(before, 'Stockholm, 2009', 50, 2026)).toEqual({ anchors: classic, modern: false });
    const after = { anchors: classic, modernAnchors: modern };
    expect(anchorsFor(after, 'Stockholm, 2009', 50, 2026)).toEqual({ anchors: modern, modern: true });
    expect(anchorsFor(after, 'Strasbourg, 1518', 50, 2026)).toEqual({ anchors: classic, modern: false });
    expect(anchorsFor(after, 'the Tang dynasty', 50, 2026)).toEqual({ anchors: classic, modern: false });
  });

  it('reads a style pack stored before MODERN-1 as having no modern anchors', () => {
    const pack = ChannelStylePack.parse({ name: 'Look', promptFragment: 'flat cartoon', bannedLooks: [], anchors: classic });
    expect(pack.modernAnchors).toEqual(NO_STYLE_ANCHORS);
  });
});
