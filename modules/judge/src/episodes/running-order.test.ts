import { SAY_WHAT_PROFILE } from '@docengine/channel';
import { ChannelProfile, RunningOrder, formatOf, type ChannelFormat } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { adjacencyPenalties, compareCandidateKeys, connectiveMidpointsSec, eraCentury, pairPenalty, proposeRunningOrder, regionBucket, validateOrderProposal, type OrderStory } from './running-order.ts';

const FORMAT: ChannelFormat = formatOf(ChannelProfile.parse(SAY_WHAT_PROFILE), 'ANTHOLOGY');

/** Six stories that share nothing (no penalty between any two), all tied on every score: the order falls to the keys. */
const BASE = [
  { subject: 'science', era: '1950s', region: 'France', tone: 'MYSTERY' },
  { subject: 'money', era: '17th century', region: 'Japan', tone: 'TRIUMPH' },
  { subject: 'war', era: 'c. 301 AD', region: 'Peru', tone: 'ABSURD' },
  { subject: 'art', era: '1820s', region: 'Egypt', tone: 'WONDER' },
  { subject: 'sport', era: '1490s', region: 'Canada', tone: 'SCANDAL' },
  { subject: 'food', era: '1700s', region: 'India', tone: 'TRAGEDY' },
] as const;

function make(n: number, overrides: Record<string, Partial<OrderStory>> = {}): OrderStory[] {
  return Array.from({ length: n }, (_, i) => {
    const key = `K${i + 1}`;
    return { candidateKey: key, curiosity: 5, preferredHits: 0, commissionScore: 7, estimatedSec: 300, ...BASE[i]!, ...overrides[key] };
  });
}

const storyKeys = (o: RunningOrder) => o.segments.filter((s) => s.role === 'STORY').map((s) => s.candidateKey);
const adjacent = (keys: readonly (string | null)[], a: string, b: string) => keys.some((k, i) => i > 0 && ((keys[i - 1] === a && k === b) || (keys[i - 1] === b && k === a)));

/** A seeded shuffle (mulberry32), so the shuffled-input tests are reproducible. */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  let s = seed >>> 0;
  const rand = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

describe('eraCentury', () => {
  it.each([
    ['1950s', '20th century'],
    ['1900s', '20th century'],
    ['1900', '20th century'],
    ['1620s', '17th century'],
    ['17th century', '17th century'],
    ['late 19th century', '19th century'],
    ['1890s–1910s', '20th century'],
    ['c. 301 AD', '4th century'],
    ['79 AD', '1st century'],
    ['5th century BC', '5th century BC'],
    ['200 BC – 100 AD', '1st century BC'],
    ['2000s', '21st century'],
    ['Bronze Age', 'bronze age'],
    ['The Bronze Age', 'bronze age'],
    ['Apollo 11', 'apollo 11'],
    // A number with thousands separators is one number; beyond four digits it is a year only with a designator.
    ['10,000 BC', '100th century BC'],
    ['12,000 BCE', '120th century BC'],
    ['c. 1,200 AD', '13th century'],
    ['20,000 leagues', '20000 leagues'],
    // A number that counts years names no date.
    ['1,200 years ago', '1200 years ago'],
    ['1200 years ago', '1200 years ago'],
    ['300 years ago', '300 years ago'],
    ['65 million years ago', '65 million years ago'],
    ['The 100 Years War, 1337–1453', '14th century'],
  ])('%s → %s', (era, bucket) => {
    expect(eraCentury(era)).toBe(bucket);
  });

  it('reads "present" as the present year', () => {
    expect(eraCentury('present', 2026)).toBe('21st century');
    expect(eraCentury('present day', 2026)).toBe('21st century');
    expect(eraCentury('1990s–present', 2026)).toBe('21st century');
  });

  it('gives no bucket to an era with no words', () => {
    expect(eraCentury('')).toBeNull();
    expect(eraCentury(' – ')).toBeNull();
  });
});

describe('regionBucket', () => {
  it('compares the country or region before any detail', () => {
    expect(regionBucket('France, Paris')).toBe('france');
    expect(regionBucket('The Netherlands (Amsterdam)')).toBe('netherlands');
    expect(regionBucket('Soviet Union / Ural Mountains')).toBe('soviet union');
    expect(regionBucket('  ')).toBeNull();
  });
});

describe('pairPenalty', () => {
  const [a, b] = make(2);
  it('costs nothing for two stories that share nothing', () => {
    expect(pairPenalty(a!, b!)).toEqual({ penalty: 0, reasons: [] });
  });
  it('costs 3 for the same subject', () => {
    expect(pairPenalty(a!, { ...b!, subject: ' Science' })).toEqual({ penalty: 3, reasons: ['same subject (science)'] });
  });
  it('costs 2 for the same century', () => {
    expect(pairPenalty(a!, { ...b!, era: '1920s' })).toEqual({ penalty: 2, reasons: ['same era (20th century)'] });
  });
  it('costs 2 for the same region', () => {
    expect(pairPenalty(a!, { ...b!, region: 'France, Lyon' })).toEqual({ penalty: 2, reasons: ['same region (france)'] });
  });
  it('costs 2 for the same tone', () => {
    expect(pairPenalty(a!, { ...b!, tone: 'MYSTERY' })).toEqual({ penalty: 2, reasons: ['same tone (MYSTERY)'] });
  });
  it('costs 3 more for two tragedies side by side (5 with the shared tone)', () => {
    expect(pairPenalty({ ...a!, tone: 'TRAGEDY' }, { ...b!, tone: 'TRAGEDY' })).toEqual({ penalty: 5, reasons: ['same tone (TRAGEDY)', 'two tragedies'] });
  });
  it('adds them up', () => {
    expect(pairPenalty({ ...a!, tone: 'TRAGEDY' }, { ...a!, candidateKey: 'K9', tone: 'TRAGEDY' }).penalty).toBe(12);
  });
  it('lists each adjacent pair of an order', () => {
    const [s1, s2, s3] = make(3, { K3: { subject: 'money' } });
    expect(adjacencyPenalties([s1!, s2!, s3!])).toEqual([
      { from: 'K1', to: 'K2', penalty: 0, reasons: [] },
      { from: 'K2', to: 'K3', penalty: 3, reasons: ['same subject (money)'] },
    ]);
  });
});

describe('connectiveMidpointsSec', () => {
  it('is the design’s 182.5 s for five stories with the seeded format', () => {
    expect(connectiveMidpointsSec(FORMAT, 5)).toBe(182.5);
  });
  it('scales the transitions with the story count', () => {
    expect(connectiveMidpointsSec(FORMAT, 3)).toBe(162.5);
    expect(connectiveMidpointsSec(FORMAT, 6)).toBe(192.5);
  });
});

describe('proposeRunningOrder: the opener', () => {
  it('is the story with the highest curiosity', () => {
    expect(storyKeys(proposeRunningOrder(make(5, { K3: { curiosity: 9 }, K4: { curiosity: 8 } }), FORMAT))[0]).toBe('K3');
  });
  it('breaks a curiosity tie on the probe’s preferred hits', () => {
    expect(storyKeys(proposeRunningOrder(make(5, { K3: { curiosity: 9, preferredHits: 1 }, K4: { curiosity: 9, preferredHits: 4 } }), FORMAT))[0]).toBe('K4');
  });
  it('is never a tragedy', () => {
    const order = proposeRunningOrder(make(6, { K6: { curiosity: 10, preferredHits: 9 }, K2: { curiosity: 8 } }), FORMAT);
    expect(storyKeys(order)[0]).toBe('K2');
    expect(order.orderProblems).toEqual([]);
  });
  it('is a tragedy only when every story is one, and says so', () => {
    const stories = make(3, { K1: { tone: 'TRAGEDY', curiosity: 9 }, K2: { tone: 'TRAGEDY' }, K3: { tone: 'TRAGEDY', commissionScore: 9 } });
    const order = proposeRunningOrder(stories, FORMAT);
    expect(storyKeys(order)).toEqual(['K1', 'K2', 'K3']);
    expect(order.penalty).toBe(10);
    expect(order.orderProblems[0]).toMatch(/Every story is a tragedy/);
  });
});

describe('proposeRunningOrder: the closer', () => {
  it('is the highest commission score among the rest', () => {
    const order = proposeRunningOrder(make(5, { K1: { curiosity: 9, commissionScore: 9.5 }, K3: { commissionScore: 8.5 }, K4: { commissionScore: 8 } }), FORMAT);
    expect(storyKeys(order)[0]).toBe('K1');
    expect(storyKeys(order).at(-1)).toBe('K3');
  });
});

describe('proposeRunningOrder: the middle', () => {
  it('keeps similar stories apart, then puts the larger commission score earlier', () => {
    const order = proposeRunningOrder(make(5, { K1: { curiosity: 9 }, K5: { commissionScore: 9 }, K2: { commissionScore: 8, subject: 'science' } }), FORMAT);
    expect(storyKeys(order)).toEqual(['K1', 'K3', 'K2', 'K4', 'K5']);
    expect(order.penalty).toBe(0);
    expect(order.orderProblems).toEqual([]);
  });
  it('breaks a penalty tie with the larger commission score earlier', () => {
    const order = proposeRunningOrder(make(5, { K1: { curiosity: 9 }, K5: { commissionScore: 9 }, K2: { commissionScore: 6 }, K3: { commissionScore: 8 }, K4: { commissionScore: 7 } }), FORMAT);
    expect(storyKeys(order)).toEqual(['K1', 'K3', 'K4', 'K2', 'K5']);
  });
  it('breaks a full tie on the candidate keys in their natural order', () => {
    const stories = make(4, { K1: { curiosity: 9 }, K4: { commissionScore: 9 } }).map((s) => (s.candidateKey === 'K3' ? { ...s, candidateKey: 'K10' } : s));
    expect(storyKeys(proposeRunningOrder(stories, FORMAT))).toEqual(['K1', 'K2', 'K10', 'K4']);
    expect(compareCandidateKeys('K2', 'K10')).toBeLessThan(0);
  });
  it('keeps two tragedies apart', () => {
    const stories = make(5, { K1: { curiosity: 9 }, K5: { commissionScore: 9 }, K2: { commissionScore: 6 } });
    expect(storyKeys(proposeRunningOrder(stories, FORMAT))).toEqual(['K1', 'K3', 'K4', 'K2', 'K5']);
    const tragedies = stories.map((s) => (s.candidateKey === 'K2' || s.candidateKey === 'K5' ? { ...s, tone: 'TRAGEDY' } : s));
    const order = proposeRunningOrder(tragedies, FORMAT);
    expect(storyKeys(order)).toEqual(['K1', 'K3', 'K2', 'K4', 'K5']);
    expect(order.penalty).toBe(0);
  });
  it('records an orderProblem for a pair at a penalty of 3 or more', () => {
    const order = proposeRunningOrder(make(3, { K1: { curiosity: 9 }, K2: { commissionScore: 9 }, K3: { subject: 'science' } }), FORMAT);
    expect(storyKeys(order)).toEqual(['K1', 'K3', 'K2']);
    expect(order.penalty).toBe(3);
    expect(order.orderProblems).toEqual(['S1 (K1) and S2 (K3) are two similar stories side by side (+3: same subject (science))']);
  });
  it('records no orderProblem below 3', () => {
    const order = proposeRunningOrder(make(3, { K1: { curiosity: 9 }, K2: { commissionScore: 9 }, K3: { era: '1910s' } }), FORMAT);
    expect(order.penalty).toBe(2);
    expect(order.orderProblems).toEqual([]);
  });
});

describe('proposeRunningOrder: pairs to keep apart', () => {
  it('re-proposes with the pair apart', () => {
    const before = storyKeys(proposeRunningOrder(make(5), FORMAT));
    expect(adjacent(before, 'K2', 'K3')).toBe(true);
    const after = storyKeys(proposeRunningOrder(make(5), FORMAT, { forbiddenPairs: [['K3', 'K2']] }));
    expect(adjacent(after, 'K2', 'K3')).toBe(false);
  });
  it('prefers keeping the pair apart to a lower penalty', () => {
    const stories = make(4, { K1: { curiosity: 9 }, K4: { commissionScore: 9 }, K2: { subject: 'science' } });
    expect(storyKeys(proposeRunningOrder(stories, FORMAT))).toEqual(['K1', 'K3', 'K2', 'K4']);
    const order = proposeRunningOrder(stories, FORMAT, { forbiddenPairs: [['K3', 'K1']] });
    expect(storyKeys(order)).toEqual(['K1', 'K2', 'K3', 'K4']);
    expect(order.penalty).toBe(3);
    expect(order.orderProblems).toEqual(['S1 (K1) and S2 (K2) are two similar stories side by side (+3: same subject (science))']);
  });
  it('says so when the opener and closer rules leave no way to keep them apart', () => {
    const order = proposeRunningOrder(make(3, { K1: { curiosity: 9 }, K3: { commissionScore: 9 } }), FORMAT, { forbiddenPairs: [['K2', 'K1']] });
    expect(storyKeys(order)).toEqual(['K1', 'K2', 'K3']);
    expect(order.orderProblems).toEqual(['S1 (K1) and S2 (K2) were to be kept apart, but no order the opener and closer rules allow keeps them apart']);
  });
  it('refuses a pair naming a story the order does not tell', () => {
    expect(() => proposeRunningOrder(make(3), FORMAT, { forbiddenPairs: [['K1', 'K9']] })).toThrow(/does not tell/);
  });
});

describe('proposeRunningOrder: the shape', () => {
  it.each([
    [3, ['COLD_OPEN', 'INTRO', 'S1', 'T1', 'S2', 'T2', 'S3', 'CONCLUSION'], 900 + 162.5],
    [5, ['COLD_OPEN', 'INTRO', 'S1', 'T1', 'S2', 'T2', 'S3', 'T3', 'S4', 'T4', 'S5', 'CONCLUSION'], 1500 + 182.5],
    [6, ['COLD_OPEN', 'INTRO', 'S1', 'T1', 'S2', 'T2', 'S3', 'T3', 'S4', 'T4', 'S5', 'T5', 'S6', 'CONCLUSION'], 1800 + 192.5],
  ])('%i stories', (n, keys, estimateSec) => {
    const order = proposeRunningOrder(make(n), FORMAT, { orderVersion: 2 });
    expect(order.orderVersion).toBe(2);
    expect(order.segments.map((s) => s.segmentKey)).toEqual(keys);
    expect(order.segments.map((s) => s.position)).toEqual(keys.map((_, i) => i));
    expect(order.estimateSec).toBe(estimateSec);
    const planned = Object.fromEntries(order.segments.map((s) => [s.role, s.plannedSec]));
    expect(planned).toEqual({ COLD_OPEN: { min: 30, max: 60 }, INTRO: { min: 20, max: 40 }, STORY: { min: 240, max: 420 }, TRANSITION: { min: 5, max: 15 }, CONCLUSION: { min: 45, max: 90 } });
    expect(storyKeys(order)).toHaveLength(n);
    expect(order.segments.filter((s) => s.role !== 'STORY').every((s) => s.candidateKey === null)).toBe(true);
    expect(RunningOrder.safeParse(order).success).toBe(true);
  });

  it('adds the scripts’ estimates exactly', () => {
    const order = proposeRunningOrder(make(3, { K1: { estimatedSec: 301.1 }, K2: { estimatedSec: 299.7 }, K3: { estimatedSec: 310.3 } }), FORMAT);
    expect(order.estimateSec).toBe(1073.6);
  });

  it('refuses fewer than three stories, a key given twice, and a single-story format', () => {
    expect(() => proposeRunningOrder(make(2), FORMAT)).toThrow(/at least 3/);
    expect(() => proposeRunningOrder([...make(3), make(1)[0]!], FORMAT)).toThrow(/twice/);
    expect(() => proposeRunningOrder(make(3), { ...FORMAT, stories: null })).toThrow(/only an anthology/);
  });
});

describe('proposeRunningOrder: determinism', () => {
  // Ties at every rule: two openers, two closers, penalties among the middle, equal commission scores.
  const stories = make(6, {
    K1: { curiosity: 9, preferredHits: 2, commissionScore: 7 },
    K2: { curiosity: 9, preferredHits: 2, commissionScore: 7, region: 'Japan, Kyoto' },
    K3: { commissionScore: 8.5, subject: 'science' },
    K4: { commissionScore: 8.5, era: '1640s' },
    K5: { commissionScore: 7, tone: 'MYSTERY' },
  });

  it.each([{}, { forbiddenPairs: [['K1', 'K4']] as [string, string][] }, { preference: ['K5', 'K2', 'K1'] }])('gives one order whatever order the stories come in (%o)', (opts) => {
    const expected = proposeRunningOrder(stories, FORMAT, opts);
    for (let seed = 1; seed <= 24; seed++) expect(proposeRunningOrder(shuffled(stories, seed), FORMAT, opts)).toEqual(expected);
  });
});

describe('validateOrderProposal', () => {
  const stories = make(5, { K1: { curiosity: 9 }, K5: { commissionScore: 9 } });

  it('accepts an order that satisfies rules 1–4', () => {
    const result = validateOrderProposal('S1,S4,S2,S3,S5', stories, FORMAT, { orderVersion: 3 });
    expect(result.outcome).toBe('ACCEPTED');
    expect(result.problems).toEqual([]);
    expect(storyKeys(result.order)).toEqual(['K1', 'K4', 'K2', 'K3', 'K5']);
    expect(result.order.orderVersion).toBe(3);
    expect(result.order.estimateSec).toBe(1682.5);
  });

  it('reads the current order’s positions, not the candidate keys', () => {
    const current = [stories[0]!, stories[3]!, stories[1]!, stories[2]!, stories[4]!];
    expect(storyKeys(validateOrderProposal('S1, S3, S4, S2, S5', current, FORMAT).order)).toEqual(['K1', 'K2', 'K3', 'K4', 'K5']);
    expect(storyKeys(validateOrderProposal('K1 K3 K2 K4 K5', stories, FORMAT).order)).toEqual(['K1', 'K3', 'K2', 'K4', 'K5']);
  });

  it('falls back to code’s order, with the Judge’s as the tiebreak, when the opener breaks rule 1', () => {
    const result = validateOrderProposal('S2,S1,S4,S3,S5', stories, FORMAT);
    expect(result.outcome).toBe('FALLBACK');
    expect(result.proposed).toEqual(['K2', 'K1', 'K4', 'K3', 'K5']);
    expect(result.problems).toEqual([expect.stringMatching(/^S2 \(K2\) cannot open/)]);
    expect(storyKeys(result.order)).toEqual(['K1', 'K2', 'K4', 'K3', 'K5']);
  });

  it('falls back when the closer breaks rule 2', () => {
    const result = validateOrderProposal('S1,S2,S3,S5,S4', stories, FORMAT);
    expect(result.outcome).toBe('FALLBACK');
    expect(result.problems).toEqual([expect.stringMatching(/^S4 \(K4\) cannot close/)]);
    expect(storyKeys(result.order)).toEqual(['K1', 'K2', 'K3', 'K4', 'K5']);
  });

  it('falls back when two similar stories sit side by side (rule 4)', () => {
    const similar = make(5, { K1: { curiosity: 9 }, K5: { commissionScore: 9 }, K2: { subject: 'science' } });
    const result = validateOrderProposal('S1,S2,S3,S4,S5', similar, FORMAT);
    expect(result.outcome).toBe('FALLBACK');
    expect(result.problems).toEqual(['S1 (K1) and S2 (K2) are two similar stories side by side (+3: same subject (science))']);
    expect(storyKeys(result.order)).toEqual(['K1', 'K3', 'K2', 'K4', 'K5']);
  });

  it('falls back when a pair to keep apart is adjacent', () => {
    const result = validateOrderProposal('S1,S2,S3,S4,S5', stories, FORMAT, { forbiddenPairs: [['K3', 'K2']] });
    expect(result.outcome).toBe('FALLBACK');
    expect(result.problems).toEqual(['S2 (K2) and S3 (K3) must not be adjacent']);
    expect(adjacent(storyKeys(result.order), 'K2', 'K3')).toBe(false);
  });

  it('falls back when the proposal is not a whole order', () => {
    for (const [proposal, problem] of [
      ['S1,S2,S3,S5', /leaves out S4 \(K4\)/],
      ['S1,S2,S2,S3,S4,S5', /names S2 \(K2\) twice/],
      ['S1,S2,S3,S4,S9', /names S9, which is not a story/],
      ['keep the order', /names no story/],
    ] as const) {
      const result = validateOrderProposal(proposal, stories, FORMAT);
      expect(result.outcome).toBe('FALLBACK');
      expect(result.problems.join('; ')).toMatch(problem);
      expect(RunningOrder.safeParse(result.order).success).toBe(true);
    }
  });
});
