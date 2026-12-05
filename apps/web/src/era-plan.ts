import { ERA_MIXES, ERA_MIX_WORDS, EraPolicy, eraPoints, rangeWords, type EraMix } from '@docengine/core';

/**
 * A channel's story eras (ERA-1, SW-036) as the owner sets them: on the channel page ("Story eras") and when a channel
 * is made. Kept pure: the form's fields to the setting the server takes, the setting back to the form, and the
 * setting in plain words. No setting is a choice too: every prompt and check of the channel is then as it was.
 */

/** The choices, in the order shown: no setting first (a channel without one behaves as it always has). */
export const ERA_CHOICES: readonly ('none' | EraMix)[] = ['none', ...ERA_MIXES];

export const ERA_WORDS = {
  title: 'Story eras',
  none: 'No setting (as before)',
  ...ERA_MIX_WORDS,
  noneNote: 'The prompts are as they always were.',
  mixedNote: 'Modern and historic stories: an episode may be all one or a mix, as its theme decides. The ideas offered spread across both.',
  historicNote: 'Every story from before the modern years, or from the years below.',
  modernNote: 'Every story from the modern years, very recent ones included, or from the years below.',
  costume: 'The figures wear a period costume for history only, and the clothes of their story’s own time and place otherwise.',
  from: 'From (optional)',
  to: 'To (optional)',
  yearHint: 'A year: 1900, 500 BC, AD 79',
  recentYears: 'Modern means the last … years',
  modernShare: 'Share of modern ideas',
  save: 'Use these eras',
} as const;

export interface EraForm {
  choice: 'none' | EraMix;
  from: string;
  to: string;
  recentYears: string;
  /** Percent, for "any" only ('' = half). */
  modernShare: string;
}

export const EMPTY_ERA_FORM: EraForm = { choice: 'none', from: '', to: '', recentYears: '50', modernShare: '' };

/** A year as the owner types it ("1900", "500 BC", "AD 79", "-500"): the year (negative before 1 AD), null when blank, 'bad' otherwise. */
export function parseYear(text: string): number | null | 'bad' {
  const t = text.trim();
  if (!t) return null;
  if (/^-\d{1,5}$/.test(t)) return Number(t);
  const points = eraPoints(t, 9999);
  if (points.length !== 1 || points[0]!.from !== points[0]!.to) return 'bad';
  return points[0]!.from;
}

/** A year as the form shows it: "1900", "500 BC", "79 AD". */
const yearText = (y: number | null): string => (y === null ? '' : y < 0 ? `${-y} BC` : y < 1000 ? `${y} AD` : String(y));

/** The form for a setting (none: the empty form). */
export function eraFormOf(era: EraPolicy | null | undefined): EraForm {
  if (!era) return EMPTY_ERA_FORM;
  return {
    choice: era.mix,
    from: yearText(era.years?.from ?? null),
    to: yearText(era.years?.to ?? null),
    recentYears: String(era.recentYears),
    modernShare: era.modernShare === undefined ? '' : String(Math.round(era.modernShare * 100)),
  };
}

/** The setting the form says, or why it cannot be sent (in plain words). Fields that do not apply are left out. */
export function eraFromForm(f: EraForm): { era: EraPolicy | null; error: null } | { era: null; error: string } {
  if (f.choice === 'none') return { era: null, error: null };
  const from = parseYear(f.from);
  const to = parseYear(f.to);
  if (from === 'bad' || to === 'bad') return { era: null, error: 'Write a year as 1900, 500 BC or AD 79.' };
  if (from !== null && to !== null && from > to) return { era: null, error: 'The first year comes before the last.' };
  const recent = Number(f.recentYears.trim() || '50');
  if (!Number.isInteger(recent) || recent < 10 || recent > 200) return { era: null, error: 'Modern means the last 10 to 200 years.' };
  const share = f.modernShare.trim() ? Number(f.modernShare) / 100 : undefined;
  if (f.choice === 'mixed' && share !== undefined && !(share >= 0.1 && share <= 0.9)) return { era: null, error: 'The share of modern ideas is 10% to 90%.' };
  const parsed = EraPolicy.safeParse({
    mix: f.choice,
    recentYears: recent,
    ...(f.choice === 'mixed' && share !== undefined ? { modernShare: share } : {}),
    ...(from !== null || to !== null ? { years: { from, to } } : {}),
  });
  return parsed.success ? { era: parsed.data, error: null } : { era: null, error: parsed.error.issues[0]?.message ?? 'That setting cannot be used.' };
}

/** The setting in a line: "Any: modern and historic · modern = the last 50 years · about half modern". */
export function eraSummary(era: EraPolicy | null | undefined): string {
  if (!era) return ERA_WORDS.none;
  const parts: string[] = [ERA_MIX_WORDS[era.mix], `modern = the last ${era.recentYears} years`];
  if (era.years) parts.push(rangeWords(era.years));
  if (era.mix === 'mixed') parts.push(era.modernShare === undefined ? 'about half modern' : `about ${Math.round(era.modernShare * 100)}% modern`);
  return parts.join(' · ');
}

/**
 * A new channel's first guide (the JSON the owner wrote) with the story eras chosen on the form: the era policy in its
 * commissioning and the figures' costume to match. 'none' leaves the guide exactly as written.
 */
export function withStoryEras(guide: unknown, choice: 'none' | EraMix): unknown {
  if (choice === 'none' || !guide || typeof guide !== 'object') return guide;
  const g = guide as { profile?: { editorial?: { commissioning?: Record<string, unknown> } & Record<string, unknown>; visual?: Record<string, unknown> } & Record<string, unknown> } & Record<string, unknown>;
  const profile = g.profile ?? {};
  const editorial = profile.editorial ?? {};
  return {
    ...g,
    profile: {
      ...profile,
      editorial: { ...editorial, commissioning: { ...(editorial.commissioning ?? {}), era: { mix: choice } } },
      visual: { ...(profile.visual ?? {}), periodCostume: choice === 'historic' },
    },
  };
}
