import { describe, expect, it } from 'vitest';
import { blankDirection } from './studio-memory-model.ts';
import { emptyTreatment, matchesPreset, orderDirection, presets, validTreatment, withPreset } from './studio-treatment.ts';
import { defaultKit, quotePayload, stepError, type Draft } from './studio-wizard-data.ts';
import { snapshot } from './studio-wizard-drafts.ts';

const draft: Draft = {
  kind: 'SAMPLE', brief: 'A harbour crossing', standard: true, minutes: '2', style: '', script: 'Waves.',
  kit: { ...defaultKit, name: 'Harbour', color: '#e5e9ef', tone: 'Observant', audience: 'Sailors' },
  direction: { ...blankDirection, visuals: 'At sunrise', narration: 'Pause here', characters: 'Ada', avoid: ['Seagulls'] },
  treatment: { ...emptyTreatment, title: 'First light' },
};

describe('opening and soundtrack', () => {
  it('keeps the original notes and identity when switching presets', () => {
    const previous = withPreset(draft, presets[0]!);
    const next = withPreset(previous, presets[1]!);
    expect(matchesPreset(next, presets[1]!)).toBe(true);
    expect(matchesPreset(next, presets[0]!)).toBe(false);
    expect(matchesPreset({ ...next, treatment: { ...next.treatment, frame: 'wide' } }, presets[1]!)).toBe(false);
    expect(next.kit).toEqual({ ...draft.kit, look: 'cinematic', voice: 'studio' });
    expect(next.treatment.title).toBe('First light');
    expect(next.direction).toEqual({ ...draft.direction, pace: 'measured', structure: 'mystery' });
    expect(orderDirection(next)).toMatchObject({
      visuals: 'At sunrise\nOpening title “First light”\nTypewriter lettering\nOpening shot — Close-up · Slow push in',
      narration: 'Pause here\nSoundtrack — Cinematic strings',
    });
  });

  it('keeps the same pricing contract and never appends a previous selection on retry', () => {
    const next = { ...draft, ...withPreset(draft, presets[0]!) };
    const first = snapshot(next, 3, null, true);
    expect(snapshot(next, 1, first).requestId).toBe(first.requestId);
    expect(quotePayload(next)).toEqual({ kind: 'SAMPLE', brief: draft.brief, standard: true,
      creative: { script: 'Waves.', kit: { ...next.kit, color: '#E5E9EF' }, direction: orderDirection(next) } });
    const changed = { ...next, treatment: { ...next.treatment, score: 'quiet' as const } };
    expect(snapshot(changed, 3, first, true).requestId).not.toBe(first.requestId);
    expect(quotePayload(changed).creative.direction?.narration).toBe('Pause here\nSoundtrack — No music');
    expect(quotePayload({ ...changed, standard: false, kind: 'EPISODE' })).toMatchObject({ targetSeconds: 120 });
    expect(orderDirection({ treatment: emptyTreatment })).toBeUndefined();
  });

  it('blocks overlong combined notes instead of truncating input or sending an invalid order', () => {
    expect(stepError(1, { ...draft, direction: { ...blankDirection, visuals: 'x'.repeat(500) } })).toContain('visual preferences');
    expect(stepError(1, { ...draft, direction: { ...blankDirection, narration: 'x'.repeat(300) },
      treatment: { ...emptyTreatment, score: 'quiet' } })).toContain('narration');
    expect(stepError(1, { ...draft, direction: { ...blankDirection, visuals: 'x'.repeat(500) }, treatment: emptyTreatment })).toBe('');
    expect(validTreatment({ ...emptyTreatment, title: 'x'.repeat(65) })).toBe(false);
    expect(validTreatment({ ...emptyTreatment, type: 'constructor' } as unknown as typeof emptyTreatment)).toBe(false);
  });
});
