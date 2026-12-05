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

/** The spread of the ideas offered at once, and whether it is what the policy asks. */
export interface EraSpread {
  /** The ideas counted. */
  total: number;
  recent: number;
  earlier: number;
  mixed: number;
  /** Ideas whose label names no time. */
  unknown: number;
  /** The most one band may hold (an idea of both counts half in each). */
  limit: number;
  ok: boolean;
  /** What is wrong, in a sentence a writer can act on (null: nothing). */
  problem: string | null;
}

/** The most of `total` ideas one band may hold: the policy's share, rounded to whole ideas ("about 60%"), never under one. */
export const bandLimit = (total: number, share: number): number => Math.max(1, Math.round(share * total));

const pct = (n: number, total: number) => `${Math.round((n / Math.max(1, total)) * 100)}%`;

/**
 * Whether the ideas offered at once spread across the bands: no band holds more than bandLimit of them (an idea
 * whose stories sit in both counts half in each), and every idea names its time. `year`: this year (the recent band
 * is counted back from it).
 */
export function eraSpread(labels: readonly (string | null | undefined)[], policy: Pick<EraPolicy, 'recentYears' | 'maxBandShare'>, year: number): EraSpread {
  const eras = labels.map((l) => ideaEra(l, year, policy.recentYears));
  const recent = eras.filter((e) => e === 'recent').length;
  const earlier = eras.filter((e) => e === 'earlier').length;
  const mixed = eras.filter((e) => e === 'mixed').length;
  const unknown = eras.filter((e) => e === null).length;
  const total = labels.length;
  const limit = bandLimit(total, policy.maxBandShare);
  const since = recentFrom(year, policy.recentYears);
  const problems: string[] = [];
  const recentWeight = recent + mixed / 2;
  const earlierWeight = earlier + mixed / 2;
  if (unknown) problems.push(`${unknown} of the ${total} give no year, decade or century in their era`);
  if (recentWeight > limit) problems.push(`${recentWeight} of the ${total} (${pct(recentWeight, total)}) sit in the last ${policy.recentYears} years (since ${since}): at most ${limit} may; give more from before ${since}`);
  if (earlierWeight > limit) problems.push(`${earlierWeight} of the ${total} (${pct(earlierWeight, total)}) sit before ${since}: at most ${limit} may; give more from the last ${policy.recentYears} years, very recent, well-documented stories included`);
  return { total, recent, earlier, mixed, unknown, limit, ok: problems.length === 0, problem: problems.length ? problems.join('; ') : null };
}

/**
 * The ideas cut to a spread the policy accepts, keeping their order: while a band holds too many, its last idea that
 * sits only in it is left out (an idea of both bands and one with no time are never cut for the spread). What is
 * returned may still fail eraSpread (an idea with no time; a band with nothing left to cut): the caller checks it.
 */
export function balancedByEra<T>(ideas: readonly T[], labelOf: (idea: T) => string | null | undefined, policy: Pick<EraPolicy, 'recentYears' | 'maxBandShare'>, year: number): T[] {
  const kept = [...ideas];
  for (;;) {
    const spread = eraSpread(kept.map(labelOf), policy, year);
    const over: EraBand | null = spread.recent + spread.mixed / 2 > spread.limit ? 'recent' : spread.earlier + spread.mixed / 2 > spread.limit ? 'earlier' : null;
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
