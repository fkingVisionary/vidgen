import { describe, expect, it } from 'vitest';
import { EraPolicy } from './contracts/channel-profile.ts';
import { balancedByEra, bandLimit, bandLimits, eraPoints, eraRange, eraScopeWords, eraSpread, ideaEra, inEraScope, pointBand, rangeWords, recentFrom, yearWords } from './era.ts';

/** The era mix (ERA-1, SW-036): an idea's era label, its band, and the spread of the ideas offered at once. */

const YEAR = 2026;
const POLICY = { recentYears: 50, maxBandShare: 0.6 } as const;

describe('an era label', () => {
  it('reads years, decades, centuries, BC and AD, ranges and the present', () => {
    expect(eraPoints('1902', YEAR)).toEqual([{ from: 1902, to: 1902 }]);
    expect(eraPoints('2010s', YEAR)).toEqual([{ from: 2010, to: 2019 }]);
    expect(eraPoints('1600s', YEAR)).toEqual([{ from: 1600, to: 1699 }]);
    expect(eraPoints('17th century', YEAR)).toEqual([{ from: 1601, to: 1700 }]);
    expect(eraPoints('3rd century BC', YEAR)).toEqual([{ from: -300, to: -201 }]);
    expect(eraPoints('301 AD and 2008', YEAR)).toEqual([
      { from: 301, to: 301 },
      { from: 2008, to: 2008 },
    ]);
    expect(eraPoints('AD 79', YEAR)).toEqual([{ from: 79, to: 79 }]);
    expect(eraPoints('500 BC', YEAR)).toEqual([{ from: -500, to: -500 }]);
    expect(eraPoints('1914-1918', YEAR)).toEqual([
      { from: 1914, to: 1914 },
      { from: 1918, to: 1918 },
    ]);
    expect(eraPoints('present', YEAR)).toEqual([{ from: YEAR, to: YEAR }]);
    expect(eraPoints('1990s to today', YEAR)).toEqual([
      { from: 1990, to: 1999 },
      { from: YEAR, to: YEAR },
    ]);
  });

  it('names no time for words alone, or a year after next', () => {
    expect(eraPoints('ancient', YEAR)).toEqual([]);
    expect(eraPoints('medieval times', YEAR)).toEqual([]);
    expect(eraPoints('', YEAR)).toEqual([]);
    expect(eraPoints('3000', YEAR)).toEqual([]);
    expect(eraPoints('42', YEAR)).toEqual([]);
  });

  it('sits in the recent band from recentYears before this year, a decade or century by its middle', () => {
    expect(recentFrom(YEAR, 50)).toBe(1976);
    expect(pointBand({ from: 1976, to: 1976 }, YEAR, 50)).toBe('recent');
    expect(pointBand({ from: 1975, to: 1975 }, YEAR, 50)).toBe('earlier');
    expect(pointBand({ from: 1970, to: 1979 }, YEAR, 50)).toBe('earlier'); // its middle, 1974.5, is before 1976
    expect(pointBand({ from: 1980, to: 1989 }, YEAR, 50)).toBe('recent');
    expect(ideaEra('1902', YEAR, 50)).toBe('earlier');
    expect(ideaEra('2019', YEAR, 50)).toBe('recent');
    expect(ideaEra('present', YEAR, 50)).toBe('recent');
    expect(ideaEra('301 AD and 2008', YEAR, 50)).toBe('mixed');
    expect(ideaEra('1990s and 2020s', YEAR, 50)).toBe('recent');
    expect(ideaEra('ancient', YEAR, 50)).toBeNull();
    expect(ideaEra(null, YEAR, 50)).toBeNull();
  });
});

describe('the spread of the ideas offered at once', () => {
  it('allows about 60% in one band: round(0.6 × n), never under one', () => {
    expect(bandLimit(15, 0.6)).toBe(9);
    expect(bandLimit(10, 0.6)).toBe(6);
    expect(bandLimit(5, 0.6)).toBe(3);
    expect(bandLimit(1, 0.6)).toBe(1);
  });

  it('accepts a real spread; an idea of both bands counts half in each', () => {
    const labels = ['1902', '2010s', '301 AD and 2008', '1620s', '2019', '17th century', '2008', 'present', '1990s', '1518', '2021', '1850s', '1990s and 2020s', '1959', '2015'];
    const s = eraSpread(labels, POLICY, YEAR);
    expect(s).toEqual({ total: 15, recent: 8, earlier: 6, mixed: 1, unknown: 0, limits: { recent: 9, earlier: 9 }, ok: true, problem: null });
  });

  it('refuses a set that leans old, saying what to give more of', () => {
    const labels = ['1902', '1620s', '17th century', '1518', '1850s', '1959', '1720s', '1890s', '1666', '1347', '2019', '2008'];
    const s = eraSpread(labels, POLICY, YEAR);
    expect(s.ok).toBe(false);
    expect(s.earlier).toBe(10);
    expect(s.limits).toEqual({ recent: 7, earlier: 7 });
    expect(s.problem).toBe('10 of the 12 (83%) sit before 1976: at most 7 may; give more from the last 50 years, very recent, well-documented stories included');
  });

  it('refuses a set that leans modern too, and a set whose eras name no time', () => {
    const modern = eraSpread(['2019', '2008', '2015', '2021', '1990s', '1902'], POLICY, YEAR);
    expect(modern.ok).toBe(false);
    expect(modern.problem).toBe('5 of the 6 (83%) sit in the last 50 years (since 1976): at most 4 may; give more from before 1976');
    const vague = eraSpread(['2019', 'ancient', '1902', '1850s', '2008'], POLICY, YEAR);
    expect(vague.ok).toBe(false);
    expect(vague.unknown).toBe(1);
    expect(vague.problem).toBe('1 of the 5 give no year, decade or century in their era');
  });

  it('is the same for the same labels and the same year, whatever the clock says', () => {
    const labels = ['1902', '2019', '1620s', '2008', '1959'];
    expect(eraSpread(labels, POLICY, YEAR)).toEqual(eraSpread([...labels], POLICY, YEAR));
    // Counted from the year given: in 2026 the 1980s are recent; in 2046 (recent from 1996) they are not.
    expect(ideaEra('1980s', 2026, 50)).toBe('recent');
    expect(ideaEra('1980s', 2046, 50)).toBe('earlier');
  });
});

describe('a lopsided set cut to the spread', () => {
  const idea = (topic: string, era: string) => ({ topic, era });

  it('leaves out the last ideas of the over-full band, keeping the order, until the policy accepts it', () => {
    const ideas = [idea('a', '1902'), idea('b', '2019'), idea('c', '1620s'), idea('d', '1518'), idea('e', '1850s'), idea('f', '2008'), idea('g', '1720s'), idea('h', '1666'), idea('i', '301 AD and 2008')];
    expect(eraSpread(ideas.map((i) => i.era), POLICY, YEAR).ok).toBe(false);
    const kept = balancedByEra(ideas, (i) => i.era, POLICY, YEAR);
    expect(kept.map((i) => i.topic)).toEqual(['a', 'b', 'c', 'd', 'f', 'i']);
    expect(eraSpread(kept.map((i) => i.era), POLICY, YEAR).ok).toBe(true);
  });

  it('keeps a set the policy accepts as it is, and never cuts an idea of both bands or one with no time', () => {
    const fine = [idea('a', '1902'), idea('b', '2019'), idea('c', '1620s'), idea('d', '2008')];
    expect(balancedByEra(fine, (i) => i.era, POLICY, YEAR)).toEqual(fine);
    const mixedOnly = [idea('a', '301 AD and 2008'), idea('b', '1500s and 2010s'), idea('c', 'ancient')];
    expect(balancedByEra(mixedOnly, (i) => i.era, POLICY, YEAR)).toEqual(mixedOnly);
  });
});

describe('the policy', () => {
  it('is mixed, historic or modern; the modern band 10 to 200 years (default 50), the band share 0.5 to 0.95 (default 0.6)', () => {
    expect(EraPolicy.parse({ mix: 'mixed', recentYears: 50, maxBandShare: 0.6 })).toEqual({ mix: 'mixed', recentYears: 50, maxBandShare: 0.6 });
    expect(EraPolicy.parse({ mix: 'historic' })).toEqual({ mix: 'historic', recentYears: 50, maxBandShare: 0.6 });
    expect(EraPolicy.parse({ mix: 'modern', years: { from: 1990, to: null } })).toEqual({ mix: 'modern', recentYears: 50, maxBandShare: 0.6, years: { from: 1990, to: null } });
    expect(EraPolicy.safeParse({ mix: 'ancient' }).success).toBe(false);
    expect(EraPolicy.safeParse({ mix: 'mixed', recentYears: 5 }).success).toBe(false);
    expect(EraPolicy.safeParse({ mix: 'mixed', maxBandShare: 0.4 }).success).toBe(false);
    expect(EraPolicy.safeParse({ mix: 'mixed', modernShare: 0.95 }).success).toBe(false);
    expect(EraPolicy.safeParse({ mix: 'mixed', extra: 1 }).success).toBe(false);
  });

  it('its years: a first year, a last year or both, in order, BC as negative, never year 0', () => {
    const years = (y: unknown) => EraPolicy.safeParse({ mix: 'historic', years: y }).success;
    expect(years({ from: null, to: 1899 })).toBe(true);
    expect(years({ from: -500, to: 300 })).toBe(true);
    expect(years({ from: null, to: null })).toBe(false);
    expect(years({ from: 1900, to: 1800 })).toBe(false);
    expect(years({ from: 0, to: 100 })).toBe(false);
  });
});

describe("the channel's years (the range filter)", () => {
  const historic = EraPolicy.parse({ mix: 'historic' });
  const modern = EraPolicy.parse({ mix: 'modern' });
  const before1900 = EraPolicy.parse({ mix: 'historic', years: { from: null, to: 1899 } });
  const mixed = EraPolicy.parse({ mix: 'mixed' });

  it('historic: before the modern band; modern: within it; any years given replace them; mixed: any time unless given', () => {
    expect(eraRange(historic, YEAR)).toEqual({ from: null, to: 1975 });
    expect(eraRange(modern, YEAR)).toEqual({ from: 1976, to: null });
    expect(eraRange(before1900, YEAR)).toEqual({ from: null, to: 1899 });
    expect(eraRange(mixed, YEAR)).toBeNull();
    expect(eraRange({ ...mixed, years: { from: 1800, to: null } }, YEAR)).toEqual({ from: 1800, to: null });
  });

  it('keeps an idea only when every time its era names sits in the years (by its middle)', () => {
    expect(inEraScope('1902', historic, YEAR)).toBe(true);
    expect(inEraScope('2010s', historic, YEAR)).toBe(false);
    expect(inEraScope('301 AD and 2008', historic, YEAR)).toBe(false);
    expect(inEraScope('2010s', modern, YEAR)).toBe(true);
    expect(inEraScope('present', modern, YEAR)).toBe(true);
    expect(inEraScope('1959', modern, YEAR)).toBe(false);
    expect(inEraScope('1890s', before1900, YEAR)).toBe(true);
    expect(inEraScope('1902', before1900, YEAR)).toBe(false);
    expect(inEraScope('1900s', before1900, YEAR)).toBe(false); // the century 1900-1999, its middle 1949.5
    expect(inEraScope('500 BC', before1900, YEAR)).toBe(true);
    expect(inEraScope('301 AD and 2008', mixed, YEAR)).toBe(true);
    expect(inEraScope('ancient', mixed, YEAR)).toBe(false);
  });

  it('says the years in words', () => {
    expect(yearWords(1902)).toBe('1902');
    expect(yearWords(301)).toBe('301 AD');
    expect(yearWords(-500)).toBe('500 BC');
    expect(rangeWords({ from: null, to: 1899 })).toBe('up to 1899');
    expect(rangeWords({ from: 1976, to: null })).toBe('from 1976 to today');
    expect(rangeWords({ from: -500, to: 300 })).toBe('from 500 BC to 300 AD');
    expect(eraScopeWords(mixed, YEAR)).toBe('modern and historic stories alike');
    expect(eraScopeWords(historic, YEAR)).toBe('historic stories only, up to 1975');
    expect(eraScopeWords(before1900, YEAR)).toBe('historic stories only, up to 1899');
    expect(eraScopeWords(modern, YEAR)).toBe('modern stories only, from 1976 to today, very recent ones included');
  });
});

describe('a mixed policy with its own share of modern ideas', () => {
  it('limits each band by its share plus the slack: at an even mix both are about 60%', () => {
    expect(bandLimits(15, { maxBandShare: 0.6 })).toEqual({ recent: 9, earlier: 9 });
    expect(bandLimits(15, { maxBandShare: 0.6, modernShare: 0.3 })).toEqual({ recent: 6, earlier: 12 });
    expect(bandLimits(10, { maxBandShare: 0.6, modernShare: 0.9 })).toEqual({ recent: 10, earlier: 2 });
  });

  it('a set mostly historic passes at a share of 0.3 modern and fails at an even mix', () => {
    const labels = ['1902', '1620s', '17th century', '1518', '1850s', '1959', '1720s', '2019', '2008', '2015'];
    expect(eraSpread(labels, { recentYears: 50, maxBandShare: 0.6, modernShare: 0.3 }, YEAR).ok).toBe(true);
    expect(eraSpread(labels, { recentYears: 50, maxBandShare: 0.6 }, YEAR).problem).toBe('7 of the 10 (70%) sit before 1976: at most 6 may; give more from the last 50 years, very recent, well-documented stories included');
  });
});
