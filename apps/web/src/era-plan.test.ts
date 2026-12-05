import { EraPolicy } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { EMPTY_ERA_FORM, ERA_CHOICES, ERA_WORDS, eraFormOf, eraFromForm, eraSummary, parseYear, withStoryEras } from './era-plan.ts';

/** A channel's story eras as the owner sets them (ERA-1): the form, the setting, the words, a new channel's guide. */

describe('the story eras form', () => {
  it('offers no setting, any, history only and modern only, in plain words', () => {
    expect(ERA_CHOICES).toEqual(['none', 'mixed', 'historic', 'modern']);
    expect(ERA_CHOICES.map((c) => ERA_WORDS[c])).toEqual(['No setting (as before)', 'Any: modern and historic', 'History only', 'Modern only']);
  });

  it('reads a year as the owner types it, BC included', () => {
    expect(parseYear('1900')).toBe(1900);
    expect(parseYear(' 500 BC ')).toBe(-500);
    expect(parseYear('AD 79')).toBe(79);
    expect(parseYear('-300')).toBe(-300);
    expect(parseYear('')).toBeNull();
    expect(parseYear('1900s')).toBe('bad');
    expect(parseYear('long ago')).toBe('bad');
  });

  it('gives the setting the server takes: only the fields that apply', () => {
    expect(eraFromForm(EMPTY_ERA_FORM)).toEqual({ era: null, error: null });
    expect(eraFromForm({ ...EMPTY_ERA_FORM, choice: 'mixed' })).toEqual({ era: { mix: 'mixed', recentYears: 50, maxBandShare: 0.6 }, error: null });
    expect(eraFromForm({ ...EMPTY_ERA_FORM, choice: 'mixed', modernShare: '30' }).era).toEqual({ mix: 'mixed', recentYears: 50, maxBandShare: 0.6, modernShare: 0.3 });
    expect(eraFromForm({ ...EMPTY_ERA_FORM, choice: 'historic', to: '1899' }).era).toEqual({ mix: 'historic', recentYears: 50, maxBandShare: 0.6, years: { from: null, to: 1899 } });
    expect(eraFromForm({ ...EMPTY_ERA_FORM, choice: 'modern', recentYears: '30', modernShare: '70' }).era).toEqual({ mix: 'modern', recentYears: 30, maxBandShare: 0.6 });
    for (const era of [eraFromForm({ ...EMPTY_ERA_FORM, choice: 'historic', from: '500 BC', to: 'AD 300' }).era]) expect(EraPolicy.parse(era)).toEqual(era);
  });

  it('says what is wrong in plain words', () => {
    expect(eraFromForm({ ...EMPTY_ERA_FORM, choice: 'historic', to: 'the old days' }).error).toBe('Write a year as 1900, 500 BC or AD 79.');
    expect(eraFromForm({ ...EMPTY_ERA_FORM, choice: 'historic', from: '1900', to: '1800' }).error).toBe('The first year comes before the last.');
    expect(eraFromForm({ ...EMPTY_ERA_FORM, choice: 'modern', recentYears: '5' }).error).toBe('Modern means the last 10 to 200 years.');
    expect(eraFromForm({ ...EMPTY_ERA_FORM, choice: 'mixed', modernShare: '95' }).error).toBe('The share of modern ideas is 10% to 90%.');
  });

  it('reads a setting back into the form, and says it in a line', () => {
    const era = EraPolicy.parse({ mix: 'historic', years: { from: -500, to: 1899 } });
    expect(eraFormOf(era)).toEqual({ choice: 'historic', from: '500 BC', to: '1899', recentYears: '50', modernShare: '' });
    expect(eraFromForm(eraFormOf(era)).era).toEqual(era);
    expect(eraFormOf(null)).toEqual(EMPTY_ERA_FORM);
    expect(eraSummary(null)).toBe('No setting (as before)');
    expect(eraSummary(EraPolicy.parse({ mix: 'mixed' }))).toBe('Any: modern and historic · modern = the last 50 years · about half modern');
    expect(eraSummary(era)).toBe('History only · modern = the last 50 years · from 500 BC to 1899');
  });
});

describe("a new channel's story eras", () => {
  const guide = { visualStyle: {}, profile: { editorial: { commissioning: { criteria: [] }, subjects: ['x'] }, visual: { medium: 'm', periodCostume: true } } };

  it('no setting leaves the guide exactly as written', () => {
    expect(withStoryEras(guide, 'none')).toBe(guide);
  });

  it('a choice sets the era policy and the costume to match', () => {
    expect(withStoryEras(guide, 'modern')).toEqual({ visualStyle: {}, profile: { editorial: { commissioning: { criteria: [], era: { mix: 'modern' } }, subjects: ['x'] }, visual: { medium: 'm', periodCostume: false } } });
    expect((withStoryEras(guide, 'historic') as typeof guide).profile.visual.periodCostume).toBe(true);
    expect(withStoryEras({}, 'mixed')).toEqual({ profile: { editorial: { commissioning: { era: { mix: 'mixed' } } }, visual: { periodCostume: false } } });
  });
});
