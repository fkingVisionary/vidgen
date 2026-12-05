import { describe, expect, it } from 'vitest';
import { TITLE_FLASH_EFFECT_RULE, flashEffectCues, flashEffectRule, flashPlannedSounds, openingStyleOf } from './frame-render-flash.ts';
import { titleFlashSounds } from './title-flash.ts';

describe('how an episode opens (openingStyleOf)', () => {
  const parts = (cold: Record<string, unknown>) => ({ format: { key: 'ANTHOLOGY', parts: [{ part: 'COLD_OPEN', seconds: { min: 3, max: 5 }, ...cold }, { part: 'STORY', seconds: null }] } });

  it('is the title flash only where the COLD_OPEN part says so; anything else is the teaser, as before', () => {
    expect(openingStyleOf(parts({ style: 'TITLE_FLASH' }))).toBe('TITLE_FLASH');
    expect(openingStyleOf(parts({ style: 'TEASER' }))).toBe('TEASER');
    expect(openingStyleOf(parts({}))).toBe('TEASER');
    expect(openingStyleOf(parts({ style: 'SOMETHING_NEW' }))).toBe('TEASER');
    expect(openingStyleOf({})).toBe('TEASER');
    expect(openingStyleOf(null)).toBe('TEASER');
    expect(openingStyleOf({ format: { parts: [{ part: 'INTRO', style: 'TITLE_FLASH' }] } })).toBe('TEASER');
  });
});

describe("the flash's sounds", () => {
  const words = [
    { atMs: 400, entrance: 'slam' as const, line: 0 },
    { atMs: 700, entrance: 'slide-right' as const, line: 0 },
    { atMs: 1000, entrance: 'drop' as const, line: 1 },
    { atMs: 1500, entrance: 'slam' as const, line: 2 },
  ];
  const sounds = titleFlashSounds(words, 2400, 3300, 'money');

  it('asks the library for one key per kind of sound: a whoosh, an impact and the theme sting, whatever the title', () => {
    const planned = flashPlannedSounds(sounds, 'COLD_OPEN');
    expect(planned.map((p) => p.role)).toEqual(planned.map(() => 'spot'));
    expect(new Set(planned.map((p) => p.key)).size).toBe(3);
    const other = flashPlannedSounds(titleFlashSounds(words.slice(0, 2), 1800, 3000, 'money'), 'COLD_OPEN');
    expect(new Set([...planned, ...other].map((p) => p.key)).size).toBe(3);
    for (const p of planned) expect(p.fadeOutMs).toBeLessThanOrEqual((p.endMs - p.startMs) / 2);
  });

  it('places only the sounds that could be had, none longer than its file', () => {
    const planned = flashPlannedSounds(sounds, 'COLD_OPEN');
    const sting = planned.at(-1)!;
    const files = new Map([[sting.key, { file: '/tmp/sting.wav', durationMs: 300 }]]);
    const cues = flashEffectCues(planned, files);
    expect(cues).toEqual([{ id: sting.id, file: '/tmp/sting.wav', startMs: sting.startMs, endMs: sting.startMs + 300, role: 'spot', loop: false, fadeInMs: sting.fadeInMs, fadeOutMs: Math.min(sting.fadeOutMs, 150) }]);
  });

  it("keeps the channel's own levels, or 12 dB under the voice without them", () => {
    expect(flashEffectRule(null)).toBe(TITLE_FLASH_EFFECT_RULE);
    expect(TITLE_FLASH_EFFECT_RULE.spot.dbBelowVoice).toBe(12);
    const sfx = { ambience: { underSpeechDbBelowVoice: 24, betweenSpeechDbBelowVoice: 16 }, spot: { dbBelowVoice: 14, maxPerMinute: 4 }, fadeMs: { min: 200, max: 1200 }, toleranceDb: 2, sectionClearMs: 2000 };
    expect(flashEffectRule(sfx)).toEqual({ ambience: { underSpeechDbBelowVoice: 24, betweenSpeechDbBelowVoice: 16 }, spot: { dbBelowVoice: 14 }, toleranceDb: 2 });
  });
});
