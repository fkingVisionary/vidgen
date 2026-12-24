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

  it('NS-2: looser words for today count where no year, decade or century is named, and never against one', () => {
    for (const today of ['modern-day Tokyo', 'modern day, Japan', 'Tokyo, the present', 'Japan (current)', 'currently, online', 'recent years, Silicon Valley', 'this decade', 'this year, worldwide']) {
      expect(storyIsModern(today, 50, 2026), today).toBe(true);
    }
    // A time that is named stands, whatever else the label says.
    expect(storyIsModern('a recent dig at a 9th-century site', 50, 2026)).toBe(false);
    expect(storyIsModern('the current ruins of fifteenth-century Florence', 50, 2026)).toBe(false);
    expect(storyIsModern('1630s Haarlem, as recently retold', 50, 2026)).toBe(false);
    expect(storyIsModern('from 1900 to the present', 50, 2026)).toBe(false);
    expect(storyIsModern('the seventies, in a recent film', 50, 2026)).toBe(false);
    // "modern" by itself is not today: the early modern period and the modern era are the past. Nor is a bare place.
    for (const past of ['early modern Europe', 'the modern era', 'Modern Japan', 'Tokyo', 'Cold War', 'the presentation hall', 'a currency crisis', 'the recentring of power']) {
      expect(storyIsModern(past, 50, 2026), past).toBe(false);
    }
    // And they name no year: the look is all they decide.
    expect(storyYear('modern-day Tokyo')).toBeNull();
  });

  it('KI-929: reads a decade or a century named with no four-digit year', () => {
    // A decade in words is its first year, as "the 1990s" is 1990.
    expect(storyYear('the nineties')).toBe(1990);
    expect(storyYear('Stockholm in the early Nineties')).toBe(1990);
    expect(storyYear("the '90s, Stockholm")).toBe(1990);
    expect(storyYear('London, the 70s')).toBe(1970);
    expect(storyYear("Madrid, late '80s")).toBe(1980);
    expect(storyYear('the Roaring Twenties')).toBe(1920);
    expect(storyYear('the eighteen-nineties')).toBe(1890);
    // A century is its middle year, or the middle of the third the label names.
    expect(storyYear('19th century')).toBe(1850);
    expect(storyYear('nineteenth-century London')).toBe(1850);
    expect(storyYear('the twentieth century')).toBe(1950);
    expect(storyYear('late twentieth century')).toBe(1983);
    expect(storyYear('Sweden at the end of the 20th century')).toBe(1983);
    expect(storyYear('early 20th century')).toBe(1918);
    expect(storyYear('mid-twentieth century')).toBe(1950);
    // The latest time named, as with years.
    expect(storyYear('the 17th and 18th centuries, and the sixties')).toBe(1960);
  });

  it('KI-929: still reads no year where none of 1000-2999 is named, and leaves a four-digit year as it was', () => {
    expect(storyYear('the 1970s')).toBe(1970);
    expect(storyYear('the late 1990s, 20th century')).toBe(1990);
    expect(storyYear('a woman in her nineties')).toBeNull();
    expect(storyYear('a man in his late seventies')).toBeNull();
    // Every age of a run of them, not only the first: none is a decade.
    expect(storyYear('a couple in their seventies and eighties')).toBeNull();
    expect(storyYear('clerks in their twenties, thirties and forties')).toBeNull();
    expect(storyYear('men in their late twenties to mid-thirties')).toBeNull();
    expect(storyIsModern('The pensioner gang in their seventies and eighties', 50, 2026)).toBe(false);
    // An age beside a decade leaves the decade.
    expect(storyYear('a woman in her sixties, in the eighties')).toBe(1980);
    // The decade of this century, said in full.
    expect(storyYear('the twenty-twenties')).toBe(2020);
    expect(storyYear('5th century BC')).toBeNull();
    expect(storyYear('12th century BCE')).toBeNull();
    expect(storyYear('9th century')).toBeNull();
    expect(storyYear('Rome, 301 AD')).toBeNull();
    expect(storyYear('what is now Turkey')).toBeNull();
    expect(storyYear('a room at 20 degrees, 90s of silence')).toBeNull();
    // A time named as today's is still storyIsModern's to read, whatever the band's length.
    expect(storyYear('the 21st century')).toBeNull();
    expect(storyYear('the twenty-first century')).toBeNull();
    expect(storyIsModern('the 21st century', 5, 2026)).toBe(true);
    expect(storyIsModern('the nineties, as told today', 10, 2026)).toBe(true);
  });

  it('KI-929: counts a story of a decade or century named in words by the same band', () => {
    expect(storyIsModern('the nineties, Stockholm', 50, 2026)).toBe(true);
    expect(storyIsModern('late twentieth century', 50, 2026)).toBe(true);
    expect(storyIsModern('the seventies', 50, 2026)).toBe(false);
    expect(storyIsModern('the twentieth century', 50, 2026)).toBe(false);
    expect(storyIsModern('19th century', 50, 2026)).toBe(false);
    const drawn = { anchors: classic, modernAnchors: modern };
    expect(anchorsFor(drawn, 'the nineties, Stockholm', 50, 2026)).toEqual({ anchors: modern, modern: true });
    expect(anchorsFor(drawn, 'nineteenth-century London', 50, 2026)).toEqual({ anchors: classic, modern: false });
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
