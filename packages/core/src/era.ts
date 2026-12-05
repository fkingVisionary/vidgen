import type { EraPolicy } from './contracts/channel-profile.ts';

/**
 * The era mix (ERA-1, SW-036): what an idea's era label ("1902", "2010s", "301 AD and 2008", "17th century",
 * "present") says, which band it sits in, and whether the ideas offered at once spread across the bands as the
 * channel's era policy asks. Pure and deterministic: the same labels and the same year always give the same answer.
 */

/** The bands an idea sits in: the recent band (within the policy's recentYears of today) or the earlier one. */
export type EraBand = 'recent' | 'earlier';
/** An idea's band: one of them, or 'mixed' when its stories sit in both ("301 AD and 2008"). */
export type IdeaEra = EraBand | 'mixed';

/** One time a label names: a year (from = to), a decade, a century, or the present. Years before 1 AD are negative. */
export interface EraPoint {
  from: number;
  to: number;
}

const ORDINAL = '(\\d{1,2})(?:st|nd|rd|th)';
const BC = '(?:BC|BCE|B\\.C\\.|B\\.C\\.E\\.)';
const AD = '(?:AD|CE|A\\.D\\.|C\\.E\\.)';

/**
 * The times a label names, in the order written: "17th century" (1601-1700), "3rd century BC", "1630s" (1630-1639),
 * "1600s" (1600-1699), "301 AD", "500 BC", "1902", "1914-1918" (two years), "present", "today", "now". Words without
 * a time ("ancient", "medieval") name none: a label must give a year, a decade, a century or the present.
 */
export function eraPoints(label: string, year: number): EraPoint[] {
  const found: { at: number; p: EraPoint }[] = [];
  let rest = ` ${label} `;
  const take = (re: RegExp, make: (m: RegExpExecArray) => EraPoint | null) => {
    for (const m of rest.matchAll(re)) {
      const p = make(m);
      if (p) found.push({ at: m.index ?? 0, p });
    }
    rest = rest.replace(re, (s) => ' '.repeat(s.length));
  };
  // Centuries ("17th century", "3rd century BC", "the 1st century AD").
  take(new RegExp(`\\b${ORDINAL}[-\\s]+centur(?:y|ies)(?:\\s+${BC}|\\s+${AD})?`, 'gi'), (m) => {
    const n = Number(m[1]);
    if (!n) return null;
    return new RegExp(BC, 'i').test(m[0]) ? { from: -n * 100, to: -((n - 1) * 100 + 1) } : { from: (n - 1) * 100 + 1, to: n * 100 };
  });
  // Years with an era ("301 AD", "AD 79", "500 BC").
  take(new RegExp(`\\b(\\d{1,4})\\s*${BC}`, 'gi'), (m) => ({ from: -Number(m[1]), to: -Number(m[1]) }));
  take(new RegExp(`\\b(\\d{1,4})\\s*${AD}|\\b${AD}\\s*(\\d{1,4})\\b`, 'gi'), (m) => {
    const y = Number(m[1] ?? m[2]);
    return y ? { from: y, to: y } : null;
  });
  // Decades and centuries written with an s ("1630s", "1600s", "2010s", "the '90s" is not read).
  take(/\b(\d{3,4})s\b/g, (m) => {
    const y = Number(m[1]);
    return y % 100 === 0 ? { from: y, to: y + 99 } : { from: y, to: y + 9 };
  });
  // Plain years ("1902", "2008"); three digits only from 100.
  take(/\b(\d{3,4})\b/g, (m) => {
    const y = Number(m[1]);
    return y >= 100 && y <= year + 1 ? { from: y, to: y } : null;
  });
  // The present.
  take(/\b(?:present|present day|today|now|ongoing|current)\b/gi, () => ({ from: year, to: year }));
  return found.sort((a, b) => a.at - b.at).map((f) => f.p);
}

/** The first year of the recent band: `recentYears` before this year. */
export const recentFrom = (year: number, recentYears: number): number => year - recentYears;

/** A time's band, by its middle: a decade or a century that straddles the line sits where most of it is. */
export function pointBand(p: EraPoint, year: number, recentYears: number): EraBand {
  return (p.from + p.to) / 2 >= recentFrom(year, recentYears) ? 'recent' : 'earlier';
}

/** An idea's era from its label: recent or earlier when every time it names is in that band, mixed when they are in both; null when it names none. */
export function ideaEra(label: string | null | undefined, year: number, recentYears: number): IdeaEra | null {
  const points = label ? eraPoints(label, year) : [];
  if (!points.length) return null;
  const bands = new Set(points.map((p) => pointBand(p, year, recentYears)));
  return bands.size > 1 ? 'mixed' : [...bands][0]!;
}

/** The years an era policy keeps its stories to: its own `years`, else 'historic' before the modern band and 'modern' within it; null: any. */
export interface EraRange {
  from: number | null;
  to: number | null;
}

export function eraRange(policy: Pick<EraPolicy, 'mix' | 'recentYears' | 'years'>, year: number): EraRange | null {
  if (policy.years) return { from: policy.years.from, to: policy.years.to };
  if (policy.mix === 'historic') return { from: null, to: recentFrom(year, policy.recentYears) - 1 };
  if (policy.mix === 'modern') return { from: recentFrom(year, policy.recentYears), to: null };
  return null;
}

/** A year in words: "1902", "301 AD", "500 BC". */
export const yearWords = (y: number): string => (y < 0 ? `${-y} BC` : y < 1000 ? `${y} AD` : `${y}`);

/** A range in words: "from 1976 to today", "up to 1899", "from 1800 to 1899". */
export function rangeWords(r: EraRange): string {
  if (r.from !== null && r.to !== null) return r.from === r.to ? `from ${yearWords(r.from)}` : `from ${yearWords(r.from)} to ${yearWords(r.to)}`;
  if (r.from !== null) return `from ${yearWords(r.from)} to today`;
  return `up to ${yearWords(r.to!)}`;
}

/** Whether a time sits in the range, by its middle (a decade or a century that straddles an end sits where most of it is). */
export const inRange = (p: EraPoint, r: EraRange | null): boolean => {
  if (!r) return true;
  const mid = (p.from + p.to) / 2;
  return (r.from === null || mid >= r.from) && (r.to === null || mid <= r.to);
};

/** Whether an idea's era sits in the channel's years: every time its label names is in eraRange (a label with no time is not). */
export function inEraScope(label: string | null | undefined, policy: Pick<EraPolicy, 'mix' | 'recentYears' | 'years'>, year: number): boolean {
  const points = label ? eraPoints(label, year) : [];
  if (!points.length) return false;
  const r = eraRange(policy, year);
  return points.every((p) => inRange(p, r));
}

/** The most of `total` ideas one band may hold: a share, rounded to whole ideas ("about 60%"), never under one. */
export const bandLimit = (total: number, share: number): number => Math.max(1, Math.round(Math.min(1, share) * total));

/**
 * The most of `total` ideas each band may hold under a mixed policy: its share (`modernShare`, default half; the
 * earlier band the rest) plus the slack `maxBandShare - 0.5`. At an even mix both are bandLimit(total, maxBandShare).
 */
export function bandLimits(total: number, policy: Pick<EraPolicy, 'maxBandShare' | 'modernShare'>): { recent: number; earlier: number } {
  const modern = policy.modernShare ?? 0.5;
  const slack = policy.maxBandShare - 0.5;
  return { recent: bandLimit(total, modern + slack), earlier: bandLimit(total, 1 - modern + slack) };
}

/** The spread of the ideas offered at once, and whether it is what the policy asks. */
export interface EraSpread {
  /** The ideas counted. */
  total: number;
  recent: number;
  earlier: number;
  mixed: number;
  /** Ideas whose label names no time. */
  unknown: number;
  /** The most each band may hold (an idea of both counts half in each). */
  limits: { recent: number; earlier: number };
  ok: boolean;
  /** What is wrong, in a sentence a writer can act on (null: nothing). */
  problem: string | null;
}

const pct = (n: number, total: number) => `${Math.round((n / Math.max(1, total)) * 100)}%`;

/**
 * Whether the ideas offered at once spread across the bands as a mixed policy asks: no band holds more than its limit
 * (bandLimits; an idea whose stories sit in both counts half in each), and every idea names its time. `year`: this
 * year (the modern band is counted back from it).
 */
export function eraSpread(labels: readonly (string | null | undefined)[], policy: Pick<EraPolicy, 'recentYears' | 'maxBandShare' | 'modernShare'>, year: number): EraSpread {
  const eras = labels.map((l) => ideaEra(l, year, policy.recentYears));
  const recent = eras.filter((e) => e === 'recent').length;
  const earlier = eras.filter((e) => e === 'earlier').length;
  const mixed = eras.filter((e) => e === 'mixed').length;
  const unknown = eras.filter((e) => e === null).length;
  const total = labels.length;
  const limits = bandLimits(total, policy);
  const since = recentFrom(year, policy.recentYears);
  const problems: string[] = [];
  const recentWeight = recent + mixed / 2;
  const earlierWeight = earlier + mixed / 2;
  if (unknown) problems.push(`${unknown} of the ${total} give no year, decade or century in their era`);
  if (recentWeight > limits.recent) problems.push(`${recentWeight} of the ${total} (${pct(recentWeight, total)}) sit in the last ${policy.recentYears} years (since ${since}): at most ${limits.recent} may; give more from before ${since}`);
  if (earlierWeight > limits.earlier) problems.push(`${earlierWeight} of the ${total} (${pct(earlierWeight, total)}) sit before ${since}: at most ${limits.earlier} may; give more from the last ${policy.recentYears} years, very recent, well-documented stories included`);
  return { total, recent, earlier, mixed, unknown, limits, ok: problems.length === 0, problem: problems.length ? problems.join('; ') : null };
}

/**
 * The ideas cut to a spread the policy accepts, keeping their order: while a band holds too many, its last idea that
 * sits only in it is left out (an idea of both bands and one with no time are never cut for the spread). What is
 * returned may still fail eraSpread (an idea with no time; a band with nothing left to cut): the caller checks it.
 */
export function balancedByEra<T>(ideas: readonly T[], labelOf: (idea: T) => string | null | undefined, policy: Pick<EraPolicy, 'recentYears' | 'maxBandShare' | 'modernShare'>, year: number): T[] {
  const kept = [...ideas];
  for (;;) {
    const spread = eraSpread(kept.map(labelOf), policy, year);
    const over: EraBand | null = spread.recent + spread.mixed / 2 > spread.limits.recent ? 'recent' : spread.earlier + spread.mixed / 2 > spread.limits.earlier ? 'earlier' : null;
    if (!over) return kept;
    let cut = -1;
    for (let i = kept.length - 1; i >= 0; i--) {
      if (ideaEra(labelOf(kept[i]!), year, policy.recentYears) === over) {
        cut = i;
        break;
      }
    }
    if (cut < 0) return kept;
    kept.splice(cut, 1);
  }
}

/**
 * The era policy in words, for every prompt that reads it: what the channel tells ("modern and historic stories
 * alike", "historic stories only, from up to 1899", "modern stories only, from 1976 to today").
 */
export function eraScopeWords(policy: Pick<EraPolicy, 'mix' | 'recentYears' | 'years'>, year: number): string {
  const r = eraRange(policy, year);
  if (policy.mix === 'historic') return `historic stories only, ${rangeWords(r!)}`;
  if (policy.mix === 'modern') return `modern stories only, ${rangeWords(r!)}, very recent ones included`;
  return r ? `modern and historic stories alike, ${rangeWords(r)}` : 'modern and historic stories alike';
}
