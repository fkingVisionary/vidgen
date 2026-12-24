/**
 * The look judge's scores in tiers (KI-900).
 *
 * A scene's look score is the lowest of the judge's marks, and the channel's bar says what passes. Where the bar is
 * high and nearly every scene is a point or two short of it, "under the bar" names every scene and says nothing. The
 * tiers say which of those scenes the judge calls broken (a mark of LOOK_BROKEN_MAX or lower: on the renders measured
 * for KI-900, a thing the brief asks for that is not in the picture, one thing over another, nothing to look at) and
 * which are only short of the bar. They change what a report says, never what passes: a scene's `ok` is the bar's.
 */

/** A scene whose lowest mark is this or lower is broken, not just short of the bar (every bar is 4 or more). */
export const LOOK_BROKEN_MAX = 3;

/** The judge's marks, in its order, with the words the reports use for them. */
export const LOOK_MARKS = [
  { key: 'styleMatch', name: 'style' },
  { key: 'legibility', name: 'legibility' },
  { key: 'composition', name: 'composition' },
  { key: 'onBrief', name: 'on brief' },
  { key: 'physics', name: 'physics' },
] as const;
export type LookMarkKey = (typeof LOOK_MARKS)[number]['key'];

/** A scene's score with whichever of its marks were kept (a report written before KI-900 kept four: no physics). */
export type LookMarks = Partial<Record<LookMarkKey, number>> & { score: number };

/**
 * The marks that set a scene's score: the names of its lowest ones, in the judge's order. A score that none of the
 * kept marks reaches was set by the one mark that was not kept (the score is the lowest of all five).
 */
export function lowestLookMarks(s: LookMarks): string[] {
  const lowest = LOOK_MARKS.filter((m) => s[m.key] !== undefined && s[m.key]! <= s.score).map((m) => m.name);
  if (lowest.length) return lowest;
  return LOOK_MARKS.filter((m) => s[m.key] === undefined).map((m) => m.name);
}

export interface LookTiers<T> {
  /** Under the bar with a mark of LOOK_BROKEN_MAX or lower, the lowest first. */
  broken: T[];
  /** Under the bar and over LOOK_BROKEN_MAX, the lowest first. */
  under: T[];
  /** At or over the bar. */
  passed: T[];
}

/** A review's scenes by tier (the order within a tier: the lowest score first, then as they were given). */
export function lookTiers<T extends { score: number; ok: boolean }>(scenes: readonly T[]): LookTiers<T> {
  const byScore = (list: T[]) => list.map((s, i) => ({ s, i })).sort((a, b) => a.s.score - b.s.score || a.i - b.i).map((x) => x.s);
  return {
    broken: byScore(scenes.filter((s) => !s.ok && s.score <= LOOK_BROKEN_MAX)),
    under: byScore(scenes.filter((s) => !s.ok && s.score > LOOK_BROKEN_MAX)),
    passed: scenes.filter((s) => s.ok),
  };
}

/** "4 to 7" (or "5" when every score is the same): the scores of a tier, for a report's line. */
const span = (scores: readonly number[]): string => {
  const lo = Math.min(...scores);
  const hi = Math.max(...scores);
  return lo === hi ? `${lo}` : `${lo} to ${hi}`;
};

/**
 * What a review found, in one line for a check's detail: the broken scenes named with their score and the mark that
 * set it, the rest counted with their scores' span. The scenes at or over the bar are not said (they passed).
 *
 *   "107 scene(s) below 8: 8 broken (3 or lower): sc-012 (2, on brief), …; 99 short of the bar (4 to 7)"
 *   "3 scene(s) below 6: none broken; 3 short of the bar (4 to 5)"
 */
export function lookTiersLine<T extends LookMarks & { id: string; ok: boolean }>(scenes: readonly T[], threshold: number): string {
  const t = lookTiers(scenes);
  const failing = t.broken.length + t.under.length;
  const broken = t.broken.length
    ? `${t.broken.length} broken (${LOOK_BROKEN_MAX} or lower): ${t.broken.map((s) => `${s.id} (${s.score}, ${lowestLookMarks(s).join(' and ')})`).join(', ')}`
    : 'none broken';
  const under = t.under.length ? `; ${t.under.length} short of the bar (${span(t.under.map((s) => s.score))})` : '';
  return `${failing} scene(s) below ${threshold}: ${broken}${under}`;
}

/** The tiers counted, for a progress line: "8 broken (3 or lower), 98 short of the bar of 8, 1 at or over it". */
export function lookTiersCount(scenes: readonly { score: number; ok: boolean }[], threshold: number): string {
  const t = lookTiers(scenes);
  return `${t.broken.length} broken (${LOOK_BROKEN_MAX} or lower), ${t.under.length} short of the bar of ${threshold}, ${t.passed.length} at or over it`;
}
