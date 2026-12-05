import { describe, expect, it } from 'vitest';
import { EraPolicy } from './contracts/channel-profile.ts';
import { balancedByEra, bandLimit, eraPoints, eraSpread, ideaEra, pointBand, recentFrom } from './era.ts';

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
    expect(s).toEqual({ total: 15, recent: 8, earlier: 6, mixed: 1, unknown: 0, limit: 9, ok: true, problem: null });
  });

  it('refuses a set that leans old, saying what to give more of', () => {
    const labels = ['1902', '1620s', '17th century', '1518', '1850s', '1959', '1720s', '1890s', '1666', '1347', '2019', '2008'];
    const s = eraSpread(labels, POLICY, YEAR);
    expect(s.ok).toBe(false);
    expect(s.earlier).toBe(10);
    expect(s.limit).toBe(7);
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
  it('is mixed, with a recent band of 10 to 200 years and a band share of 0.5 to 0.95; nothing else', () => {
    expect(EraPolicy.parse({ mix: 'mixed', recentYears: 50, maxBandShare: 0.6 })).toEqual({ mix: 'mixed', recentYears: 50, maxBandShare: 0.6 });
    expect(EraPolicy.safeParse({ mix: 'historic', recentYears: 50, maxBandShare: 0.6 }).success).toBe(false);
    expect(EraPolicy.safeParse({ mix: 'mixed', recentYears: 5, maxBandShare: 0.6 }).success).toBe(false);
    expect(EraPolicy.safeParse({ mix: 'mixed', recentYears: 50, maxBandShare: 0.4 }).success).toBe(false);
    expect(EraPolicy.safeParse({ mix: 'mixed', recentYears: 50, maxBandShare: 0.6, extra: 1 }).success).toBe(false);
  });
});
