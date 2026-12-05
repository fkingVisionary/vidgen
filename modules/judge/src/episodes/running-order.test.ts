import { SAY_WHAT_PROFILE } from '@docengine/channel';
import { ChannelProfile, RunningOrder, formatOf, type ChannelFormat } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import {
  EXACT_SEARCH_MAX_STORIES,
  MAX_ORDER_STORIES,
  adjacencyPenalties,
  compareCandidateKeys,
  connectiveMidpointsSec,
  eraCentury,
  pairPenalty,
  proposeRunningOrder,
  regionBucket,
  validateOrderProposal,
  type OrderStory,
  type RunningOrderOptions,
} from './running-order.ts';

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

/** Code's order for the stories; how it was searched for is tested on its own. */
const propose = (stories: readonly OrderStory[], opts?: RunningOrderOptions) => proposeRunningOrder(stories, FORMAT, opts).order;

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

const pick = <T>(pool: readonly T[], n: number): T => pool[n % pool.length]!;

/** n stories that share nothing (a subject, a century, a region and a tone of their own… the six tones go round), all tied on every score. */
function distinct(n: number, overrides: Record<string, Partial<OrderStory>> = {}): OrderStory[] {
  const tones = ['MYSTERY', 'TRIUMPH', 'ABSURD', 'WONDER', 'SCANDAL', 'TRAGEDY'];
  return Array.from({ length: n }, (_, i) => {
    const key = `K${i + 1}`;
    // Neighbours in key order never share a tone, and stories six apart are the only ones that do.
    return { candidateKey: key, curiosity: 5, preferredHits: 0, commissionScore: 7, estimatedSec: 300, subject: `subject ${i}`, era: `${10 + i}th century`, region: `region ${i}`, tone: tones[i % 6]!, ...overrides[key] };
  });
}

/** n stories drawn from small pools (seeded), so that scores tie and similar stories cannot all be kept apart. */
function many(n: number, seed: number): OrderStory[] {
  const order = shuffled(Array.from({ length: n * 7 }, (_, i) => i), seed);
  return Array.from({ length: n }, (_, i) => {
    const r = (field: number) => order[i * 7 + field]!;
    return {
      candidateKey: `K${i + 1}`,
      curiosity: pick([8, 9], r(0)),
      preferredHits: pick([0, 1], r(1)),
      commissionScore: pick([7, 7.5, 8], r(2)),
      estimatedSec: 300,
      subject: pick(['science', 'money', 'war'], r(3)),
      era: pick(['1950s', '1850s', '1750s'], r(4)),
      region: pick(['France', 'Japan', 'Peru'], r(5)),
      tone: pick(['MYSTERY', 'TRIUMPH', 'ABSURD', 'TRAGEDY'], r(6)),
    };
  });
}

/** How many of the pairs sit side by side in an order of keys. */
const together = (keys: readonly string[], pairs: readonly (readonly [string, string])[]) => pairs.filter(([a, b]) => adjacent(keys, a, b)).length;

/**
 * Every order rules 1 and 2 allow, tried one by one: the fewest pairs not kept apart, then the lowest penalty. Written
 * apart from running-order.ts (only pairPenalty is shared), as the yardstick for the bounded search.
 */
function bruteForce(stories: readonly OrderStory[], forbiddenPairs: readonly (readonly [string, string])[]) {
  const n = stories.length;
  const penalty = stories.map((a) => stories.map((b) => pairPenalty(a, b).penalty));
  const apart = stories.map((a) => stories.map((b) => (together([a.candidateKey, b.candidateKey], forbiddenPairs) ? 1 : 0)));
  const pool = stories.some((s) => s.tone !== 'TRAGEDY') ? stories.filter((s) => s.tone !== 'TRAGEDY') : stories;
  const top = Math.max(...pool.map((s) => s.curiosity * 1000 + s.preferredHits));
  const openers = pool.filter((s) => s.curiosity * 1000 + s.preferredHits === top).map((s) => s.candidateKey);
  const closersAfter = (opener: string) => {
    const rest = stories.filter((s) => s.candidateKey !== opener);
    const most = Math.max(...rest.map((s) => s.commissionScore));
    return rest.filter((s) => s.commissionScore === most).map((s) => s.candidateKey);
  };
  let best = { together: Infinity, penalty: Infinity };
  const used = stories.map(() => false);
  const visit = (first: number, last: number, told: number, t: number, p: number, closers: readonly string[]) => {
    if (told === n) {
      if (closers.includes(stories[last]!.candidateKey) && (t < best.together || (t === best.together && p < best.penalty))) best = { together: t, penalty: p };
      return;
    }
    for (let next = 0; next < n; next++) {
      if (used[next]) continue;
      used[next] = true;
      visit(first, next, told + 1, t + apart[last]![next]!, p + penalty[last]![next]!, closers);
      used[next] = false;
    }
  };
  stories.forEach((s, i) => {
    if (!openers.includes(s.candidateKey)) return;
    used[i] = true;
    visit(i, i, 1, 0, 0, closersAfter(s.candidateKey));
    used[i] = false;
  });
  return { ...best, openers, closersAfter };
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
    // A dot or a space separates thousands like the comma (a no-break or a thin space is a space).
    ['10 000 BC', '100th century BC'],
    ['10.000 BC', '100th century BC'],
    ['10\u00a0000 BC', '100th century BC'],
    ['12\u2009000 BCE', '120th century BC'],
    ['c. 1.200 AD', '13th century'],
    ['1.000.000 BC', '1000000 bc'],
    ['1 200 years ago', '1200 years ago'],
    ['1.200 years ago', '1200 years ago'],
    // A space is a separator only before a group of exactly three digits that ends the number.
    ['July 4 1776', '18th century'],
    ['1914 1918', '20th century'],
    ['c. 300 BC', '3rd century BC'],
    // An ordinal above 99 is a century too.
    ['100th century BC', '100th century BC'],
    ['101st century BC', '101st century BC'],
    ['120th century', '120th century'],
  ])('%s → %s', (era, bucket) => {
    expect(eraCentury(era)).toBe(bucket);
  });

  it('reads its own answer back as itself, for every century a year of up to six digits falls in', () => {
    for (const century of [1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 99, 100, 101, 111, 112, 113, 120, 121, 999, 1000, 1001, 5012, 9999, 10000]) {
      const [bc, ad] = [eraCentury(`${century * 100 - 50} BC`)!, eraCentury(`${(century - 1) * 100 + 50} AD`)!];
      expect(bc).toMatch(new RegExp(`^${century}(st|nd|rd|th) century BC$`));
      expect(ad).toMatch(new RegExp(`^${century}(st|nd|rd|th) century$`));
      expect(eraCentury(bc)).toBe(bc);
      expect(eraCentury(ad)).toBe(ad);
    }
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
  it('is the design’s 131.5 s for five stories with the seeded format: the title flash 4, the intro 20 (SW-033), 4 transitions of 10, the conclusion 67.5', () => {
    expect(connectiveMidpointsSec(FORMAT, 5)).toBe(131.5);
  });
  it('scales the transitions with the story count', () => {
    expect(connectiveMidpointsSec(FORMAT, 3)).toBe(111.5);
    expect(connectiveMidpointsSec(FORMAT, 6)).toBe(141.5);
  });
});

describe('proposeRunningOrder: the opener', () => {
  it('is the story with the highest curiosity', () => {
    expect(storyKeys(propose(make(5, { K3: { curiosity: 9 }, K4: { curiosity: 8 } })))[0]).toBe('K3');
  });
  it('breaks a curiosity tie on the probe’s preferred hits', () => {
    expect(storyKeys(propose(make(5, { K3: { curiosity: 9, preferredHits: 1 }, K4: { curiosity: 9, preferredHits: 4 } })))[0]).toBe('K4');
  });
  it('is never a tragedy', () => {
    const order = propose(make(6, { K6: { curiosity: 10, preferredHits: 9 }, K2: { curiosity: 8 } }));
    expect(storyKeys(order)[0]).toBe('K2');
    expect(order.orderProblems).toEqual([]);
  });
  it('is a tragedy only when every story is one, and says so', () => {
    const stories = make(3, { K1: { tone: 'TRAGEDY', curiosity: 9 }, K2: { tone: 'TRAGEDY' }, K3: { tone: 'TRAGEDY', commissionScore: 9 } });
    const order = propose(stories);
    expect(storyKeys(order)).toEqual(['K1', 'K2', 'K3']);
    expect(order.penalty).toBe(10);
    expect(order.orderProblems[0]).toMatch(/Every story is a tragedy/);
  });
});

describe('proposeRunningOrder: the closer', () => {
  it('is the highest commission score among the rest', () => {
    const order = propose(make(5, { K1: { curiosity: 9, commissionScore: 9.5 }, K3: { commissionScore: 8.5 }, K4: { commissionScore: 8 } }));
    expect(storyKeys(order)[0]).toBe('K1');
    expect(storyKeys(order).at(-1)).toBe('K3');
  });
});

describe('proposeRunningOrder: the middle', () => {
  it('keeps similar stories apart, then puts the larger commission score earlier', () => {
    const order = propose(make(5, { K1: { curiosity: 9 }, K5: { commissionScore: 9 }, K2: { commissionScore: 8, subject: 'science' } }));
    expect(storyKeys(order)).toEqual(['K1', 'K3', 'K2', 'K4', 'K5']);
    expect(order.penalty).toBe(0);
    expect(order.orderProblems).toEqual([]);
  });
  it('breaks a penalty tie with the larger commission score earlier', () => {
    const order = propose(make(5, { K1: { curiosity: 9 }, K5: { commissionScore: 9 }, K2: { commissionScore: 6 }, K3: { commissionScore: 8 }, K4: { commissionScore: 7 } }));
    expect(storyKeys(order)).toEqual(['K1', 'K3', 'K4', 'K2', 'K5']);
  });
  it('breaks a full tie on the candidate keys in their natural order', () => {
    const stories = make(4, { K1: { curiosity: 9 }, K4: { commissionScore: 9 } }).map((s) => (s.candidateKey === 'K3' ? { ...s, candidateKey: 'K10' } : s));
    expect(storyKeys(propose(stories))).toEqual(['K1', 'K2', 'K10', 'K4']);
    expect(compareCandidateKeys('K2', 'K10')).toBeLessThan(0);
  });
  it('keeps two tragedies apart', () => {
    const stories = make(5, { K1: { curiosity: 9 }, K5: { commissionScore: 9 }, K2: { commissionScore: 6 } });
    expect(storyKeys(propose(stories))).toEqual(['K1', 'K3', 'K4', 'K2', 'K5']);
    const tragedies = stories.map((s) => (s.candidateKey === 'K2' || s.candidateKey === 'K5' ? { ...s, tone: 'TRAGEDY' } : s));
    const order = propose(tragedies);
    expect(storyKeys(order)).toEqual(['K1', 'K3', 'K2', 'K4', 'K5']);
    expect(order.penalty).toBe(0);
  });
  it('records an orderProblem for a pair at a penalty of 3 or more', () => {
    const order = propose(make(3, { K1: { curiosity: 9 }, K2: { commissionScore: 9 }, K3: { subject: 'science' } }));
    expect(storyKeys(order)).toEqual(['K1', 'K3', 'K2']);
    expect(order.penalty).toBe(3);
    expect(order.orderProblems).toEqual(['S1 (K1) and S2 (K3) are two similar stories side by side (+3: same subject (science))']);
  });
  it('records no orderProblem below 3', () => {
    const order = propose(make(3, { K1: { curiosity: 9 }, K2: { commissionScore: 9 }, K3: { era: '1910s' } }));
    expect(order.penalty).toBe(2);
    expect(order.orderProblems).toEqual([]);
  });
});

describe('proposeRunningOrder: pairs to keep apart', () => {
  it('re-proposes with the pair apart', () => {
    const before = storyKeys(propose(make(5)));
    expect(adjacent(before, 'K2', 'K3')).toBe(true);
    const after = storyKeys(propose(make(5), { forbiddenPairs: [['K3', 'K2']] }));
    expect(adjacent(after, 'K2', 'K3')).toBe(false);
  });
  it('prefers keeping the pair apart to a lower penalty', () => {
    const stories = make(4, { K1: { curiosity: 9 }, K4: { commissionScore: 9 }, K2: { subject: 'science' } });
    expect(storyKeys(propose(stories))).toEqual(['K1', 'K3', 'K2', 'K4']);
    const order = propose(stories, { forbiddenPairs: [['K3', 'K1']] });
    expect(storyKeys(order)).toEqual(['K1', 'K2', 'K3', 'K4']);
    expect(order.penalty).toBe(3);
    expect(order.orderProblems).toEqual(['S1 (K1) and S2 (K2) are two similar stories side by side (+3: same subject (science))']);
  });
  it('says so when the opener and closer rules leave no way to keep them apart', () => {
    const order = propose(make(3, { K1: { curiosity: 9 }, K3: { commissionScore: 9 } }), { forbiddenPairs: [['K2', 'K1']] });
    expect(storyKeys(order)).toEqual(['K1', 'K2', 'K3']);
    expect(order.orderProblems).toEqual(['S1 (K1) and S2 (K2) were to be kept apart, but no order the opener and closer rules allow keeps them apart']);
  });
  it('ignores a pair naming a story the order no longer tells', () => {
    // K5 was dropped since the pair was recorded: there is nothing to keep apart, and the other pair still holds.
    const stories = make(4, { K1: { curiosity: 9 }, K4: { commissionScore: 9 } });
    expect(propose(stories, { forbiddenPairs: [['K2', 'K5'], ['K9', 'K1'], ['K2', 'K2']] })).toEqual(propose(stories));
    const order = propose(stories, { forbiddenPairs: [['K2', 'K5'], ['K1', 'K2']] });
    expect(storyKeys(order)).toEqual(['K1', 'K3', 'K2', 'K4']);
    expect(order.orderProblems).toEqual([]);
  });
});

describe('proposeRunningOrder: the shape', () => {
  it.each([
    [3, ['COLD_OPEN', 'INTRO', 'S1', 'T1', 'S2', 'T2', 'S3', 'CONCLUSION'], 900 + 111.5],
    [5, ['COLD_OPEN', 'INTRO', 'S1', 'T1', 'S2', 'T2', 'S3', 'T3', 'S4', 'T4', 'S5', 'CONCLUSION'], 1500 + 131.5],
    [6, ['COLD_OPEN', 'INTRO', 'S1', 'T1', 'S2', 'T2', 'S3', 'T3', 'S4', 'T4', 'S5', 'T5', 'S6', 'CONCLUSION'], 1800 + 141.5],
  ])('%i stories', (n, keys, estimateSec) => {
    const order = propose(make(n), { orderVersion: 2 });
    expect(order.orderVersion).toBe(2);
    expect(order.segments.map((s) => s.segmentKey)).toEqual(keys);
    expect(order.segments.map((s) => s.position)).toEqual(keys.map((_, i) => i));
    expect(order.estimateSec).toBe(estimateSec);
    const planned = Object.fromEntries(order.segments.map((s) => [s.role, s.plannedSec]));
    expect(planned).toEqual({ COLD_OPEN: { min: 3, max: 5 }, INTRO: { min: 15, max: 25 }, STORY: { min: 240, max: 420 }, TRANSITION: { min: 5, max: 15 }, CONCLUSION: { min: 45, max: 90 } });
    expect(storyKeys(order)).toHaveLength(n);
    expect(order.segments.filter((s) => s.role !== 'STORY').every((s) => s.candidateKey === null)).toBe(true);
    expect(RunningOrder.safeParse(order).success).toBe(true);
  });

  it('adds the scripts’ estimates exactly', () => {
    const order = propose(make(3, { K1: { estimatedSec: 301.1 }, K2: { estimatedSec: 299.7 }, K3: { estimatedSec: 310.3 } }));
    expect(order.estimateSec).toBe(1022.6);
  });

  it('refuses fewer than three stories, more than twelve, a key given twice, and a single-story format', () => {
    expect(() => propose(make(2))).toThrow(/at least 3/);
    expect(() => propose(many(MAX_ORDER_STORIES + 1, 1))).toThrow(/at most 12 stories, not 13/);
    expect(() => propose([...make(3), make(1)[0]!])).toThrow(/twice/);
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
    const expected = propose(stories, opts);
    for (let seed = 1; seed <= 24; seed++) expect(propose(shuffled(stories, seed), opts)).toEqual(expected);
  });
});

describe('proposeRunningOrder: more than eight stories (the bounded search)', () => {
  const FORBIDDEN: [string, string][] = [['K1', 'K2'], ['K3', 'K7'], ['K4', 'K9']];

  it('says which search found the order', () => {
    expect(proposeRunningOrder(make(3), FORMAT).search).toBe('EXACT');
    expect(proposeRunningOrder(many(EXACT_SEARCH_MAX_STORIES, 1), FORMAT).search).toBe('EXACT');
    expect(proposeRunningOrder(many(EXACT_SEARCH_MAX_STORIES + 1, 1), FORMAT).search).toBe('BOUNDED');
    expect(proposeRunningOrder(many(MAX_ORDER_STORIES, 1), FORMAT).search).toBe('BOUNDED');
  });

  /** K3 with every other story: wherever it sits, at least one of its neighbours is one it was to be kept from. */
  const K3_ALONE = [1, 2, 4, 5, 6, 7, 8, 9].map((i): [string, string] => ['K3', `K${i}`]);

  it.each([
    [1, 'no pairs to keep apart', []],
    [2, 'no pairs to keep apart', []],
    [3, 'three pairs to keep apart', FORBIDDEN],
    [4, 'three pairs to keep apart', FORBIDDEN],
    [5, 'three pairs to keep apart', FORBIDDEN],
    [6, 'a story to keep from every other', K3_ALONE],
    [7, 'a story to keep from every other', K3_ALONE],
    [8, 'a story to keep from every other', K3_ALONE],
  ] as const)('finds the fewest pairs not kept apart and the lowest penalty the rules allow (nine stories, seed %i, %s)', (seed, _, forbiddenPairs) => {
    const stories = many(9, seed);
    const { order, search } = proposeRunningOrder(stories, FORMAT, { forbiddenPairs });
    expect(search).toBe('BOUNDED');
    const best = bruteForce(stories, forbiddenPairs);
    const keys = storyKeys(order) as string[];
    expect([together(keys, forbiddenPairs), order.penalty]).toEqual([best.together, best.penalty]);
    if (forbiddenPairs === K3_ALONE) expect(best.together).toBeGreaterThan(0);
    expect(best.openers).toContain(keys[0]);
    expect(best.closersAfter(keys[0]!)).toContain(keys.at(-1));
    expect([...keys].sort()).toEqual(stories.map((s) => s.candidateKey).sort());
    expect(adjacencyPenalties(keys.map((k) => stories.find((s) => s.candidateKey === k)!)).reduce((n, p) => n + p.penalty, 0)).toBe(order.penalty);
    expect(RunningOrder.safeParse(order).success).toBe(true);
  });

  it.each([9, 10, 12])('gives one order whatever order the %i stories come in', (n) => {
    for (const opts of [{}, { forbiddenPairs: FORBIDDEN }, { preference: ['K5', 'K2', 'K9', 'K1'] }]) {
      const stories = many(n, 11);
      const expected = proposeRunningOrder(stories, FORMAT, opts);
      for (let seed = 1; seed <= 6; seed++) expect(proposeRunningOrder(shuffled(stories, seed), FORMAT, opts)).toEqual(expected);
    }
  });

  it('settles equal orders by the Judge’s order, then the larger commission score, then the keys', () => {
    // Ten stories that share nothing: K1 opens, K10 closes, and every middle costs nothing.
    const stories = distinct(10, { K1: { curiosity: 9 }, K10: { commissionScore: 9 }, K6: { commissionScore: 8 } });
    expect(storyKeys(propose(stories))).toEqual(['K1', 'K6', 'K2', 'K3', 'K4', 'K5', 'K7', 'K8', 'K9', 'K10']);
    expect(storyKeys(propose(stories, { preference: ['K8', 'K3'] }))).toEqual(['K1', 'K8', 'K3', 'K6', 'K2', 'K4', 'K5', 'K7', 'K9', 'K10']);
  });

  it('orders twelve stories tied on every rule in well under a second', () => {
    // Every story can open and any other can close: the most opener and closer pairs there can be.
    const stories = distinct(MAX_ORDER_STORIES);
    const started = performance.now();
    const { order, search } = proposeRunningOrder(stories, FORMAT);
    const elapsedMs = performance.now() - started;
    expect(search).toBe('BOUNDED');
    expect(storyKeys(order)).toEqual(stories.map((s) => s.candidateKey));
    expect(order.penalty).toBe(0);
    expect(order.segments).toHaveLength(2 + 12 + 11 + 1);
    expect(elapsedMs).toBeLessThan(500);
  });
});

describe('validateOrderProposal', () => {
  const stories = make(5, { K1: { curiosity: 9 }, K5: { commissionScore: 9 } });

  it('accepts an order that satisfies rules 1–4', () => {
    const result = validateOrderProposal('S1,S4,S2,S3,S5', stories, FORMAT, { orderVersion: 3 });
    expect(result.outcome).toBe('ACCEPTED');
    expect(result.search).toBeNull();
    expect(result.problems).toEqual([]);
    expect(storyKeys(result.order)).toEqual(['K1', 'K4', 'K2', 'K3', 'K5']);
    expect(result.order.orderVersion).toBe(3);
    expect(result.order.estimateSec).toBe(1631.5);
  });

  it('reads the current order’s positions, not the candidate keys', () => {
    const current = [stories[0]!, stories[3]!, stories[1]!, stories[2]!, stories[4]!];
    expect(storyKeys(validateOrderProposal('S1, S3, S4, S2, S5', current, FORMAT).order)).toEqual(['K1', 'K2', 'K3', 'K4', 'K5']);
    expect(storyKeys(validateOrderProposal('K1 K3 K2 K4 K5', stories, FORMAT).order)).toEqual(['K1', 'K3', 'K2', 'K4', 'K5']);
  });

  it.each([
    ['Move S4 to second: S1,S4,S2,S3,S5', ['K1', 'K4', 'K2', 'K3', 'K5']],
    ['S4 and S2 bridge better. New order: S1, S4, S2, S3, S5. (S5 still closes.)', ['K1', 'K4', 'K2', 'K3', 'K5']],
    ['Swap S2 with S3 → S1 > S3 > S2 > S4 > S5', ['K1', 'K3', 'K2', 'K4', 'K5']],
    ['Keep S1 first and S5 last: S1,S3,S2,S4,S5', ['K1', 'K3', 'K2', 'K4', 'K5']],
    ['S1 then S4 then S2 then S3 then S5', ['K1', 'K4', 'K2', 'K3', 'K5']],
    // The same order twice is one order.
    ['Proposed: S1,S4,S2,S3,S5. Final answer: [K1, K4, K2, K3, K5]', ['K1', 'K4', 'K2', 'K3', 'K5']],
  ])('reads the order out of the words around it: %s', (proposal, keys) => {
    const result = validateOrderProposal(proposal, stories, FORMAT);
    expect(result.problems).toEqual([]);
    expect(result.outcome).toBe('ACCEPTED');
    expect(result.proposed).toEqual(keys);
    expect(storyKeys(result.order)).toEqual(keys);
  });

  describe('a text that holds more than one order', () => {
    // Five dissimilar stories: K1 and K2 tie as openers, and K2, K4 and K5 tie for the close, so both orders such a
    // text holds satisfy rules 1–4 and only the reading decides.
    const loose = make(5, { K1: { curiosity: 9 }, K2: { curiosity: 9, commissionScore: 8.5 }, K4: { commissionScore: 8.5 }, K5: { commissionScore: 8.5 } });
    const own = storyKeys(propose(loose));

    it('accepts the bare order, and the order after words', () => {
      for (const proposal of ['S1,S3,S4,S5,S2', 'Move S2 to the end: S1,S3,S4,S5,S2', 'Move S4 to second: S1,S4,S2,S3,S5']) {
        const result = validateOrderProposal(proposal, loose, FORMAT);
        expect([proposal, result.outcome, result.problems]).toEqual([proposal, 'ACCEPTED', []]);
        expect(storyKeys(result.order)).toEqual(proposal.split(': ').at(-1)!.split(',').map((t) => `K${t.slice(1)}`));
      }
      // The order a token before the list would give is one the rules allow: nothing but the reading refuses it.
      expect(validateOrderProposal('S2,S1,S3,S4,S5', loose, FORMAT).outcome).toBe('ACCEPTED');
    });

    it.each([
      'End with S2: S1,S3,S4,S5,S2',
      'Close on S2 - S1,S3,S4,S5,S2',
      'S1,S2,S3,S4,S5 -> S1,S3,S4,S5,S2',
      'Current S1,S2,S3,S4,S5; proposed S1,S3,S4,S5,S2',
      'S5 should come before S2: S1,S3,S4,S5,S2',
      'Instead of S1,S2,S3,S5,S4 use S1,S3,S4,S5,S2',
      'order: [K1, K3, K4, K5, K2] instead of S1,S2,S3,S4,S5',
      // The same order twice with only a line break between: the runs that start inside the first differ from it.
      'S1,S3,S4,S5,S2\nS1,S3,S4,S5,S2',
    ])('is not read as either: %s', (proposal) => {
      const result = validateOrderProposal(proposal, loose, FORMAT, { orderVersion: 4 });
      expect(result.outcome).toBe('FALLBACK');
      expect(result.problems).toEqual(['the proposal holds more than one order']);
      // Neither order is the Judge's: code's own order, with no tiebreak.
      expect(result.proposed).toEqual([]);
      expect(result.search).toBe('EXACT');
      expect(storyKeys(result.order)).toEqual(own);
      expect(result.order.orderVersion).toBe(4);
    });
  });

  it('still falls back when the words hold no whole order', () => {
    const result = validateOrderProposal('Move S4 before S2 and keep S1, S3', stories, FORMAT);
    expect(result.outcome).toBe('FALLBACK');
    expect(result.problems).toEqual(['the proposal leaves out S5 (K5)']);
    expect(result.proposed).toEqual(['K4', 'K2', 'K1', 'K3']);
    // The Judge's preference still breaks the tie among the orders the rules allow: K4 before K2 before K3.
    expect(storyKeys(result.order)).toEqual(['K1', 'K4', 'K2', 'K3', 'K5']);
  });

  it('says how code’s order was searched for when it falls back with more than eight stories', () => {
    const nine = distinct(9, { K1: { curiosity: 9 }, K9: { commissionScore: 9 } });
    const accepted = validateOrderProposal('S1,S3,S2,S4,S5,S6,S7,S8,S9', nine, FORMAT);
    expect([accepted.outcome, accepted.search]).toEqual(['ACCEPTED', null]);
    const fallback = validateOrderProposal('S2,S1,S3,S4,S5,S6,S7,S8,S9', nine, FORMAT);
    expect([fallback.outcome, fallback.search]).toEqual(['FALLBACK', 'BOUNDED']);
    expect(storyKeys(fallback.order)).toEqual(['K1', 'K2', 'K3', 'K4', 'K5', 'K6', 'K7', 'K8', 'K9']);
  });

  it('falls back to code’s order, with the Judge’s as the tiebreak, when the opener breaks rule 1', () => {
    const result = validateOrderProposal('S2,S1,S4,S3,S5', stories, FORMAT);
    expect(result.outcome).toBe('FALLBACK');
    expect(result.search).toBe('EXACT');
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
