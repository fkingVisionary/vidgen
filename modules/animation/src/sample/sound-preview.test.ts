import { describe, expect, it } from 'vitest';
import { sayWhatSfxFlair } from '../channel/say-what-seed.ts';
import { SoundStaging, soundStaging } from '../sfx/preview.ts';
import type { SceneSoundOutput } from '../sfx/prompt.ts';
import { SOUND_PREVIEW_CAP_USD, isSoundPreviewInput, previewEstimateUsd, previewPlan } from './sound-preview.ts';

/**
 * The Sample page's sound preview (SOUND-3) before any sound is made: the cue list from a sample's sound record (each
 * effect, its time, the words it sits on, why it is there and its level against the voice), and its estimate.
 */

// A 16 s sample: a market scene (0-10.2 s) and a counting house (10.2-16 s); a word every 0.4 s from 3 s.
const sentence = 'It was the spring of 1637 in Haarlem. The merchant chalks a price on the slate. Nobody bought. He counts the coins again in the counting house.'.split(' ');
const words = sentence.map((text, i) => ({ id: `w${i}`, startMs: 3000 + i * 400, endMs: 3000 + i * 400 + 300, text }));
const answers = new Map<string, SceneSoundOutput>([
  ['SH1', { ambience: 'a busy 1630s Dutch market, murmuring crowd', effects: [{ cue: 'chalks a price on the slate', what: 'chalk squeaking on a slate', at: 'w10', length: 'short' }] }],
  ['SH2', { ambience: 'a quiet counting house, a clock ticking', effects: [{ cue: 'counts the coins', what: 'coins clinking on a wooden table', at: 'w21', length: 'short' }, { cue: 'a fanfare of triumph', what: 'a distant trumpet fanfare', at: 'w24', length: 'short' }] }],
]);
const staging = soundStaging({
  durationMs: 16_000,
  offsetMs: 2500,
  narrationAssetId: 'asset-1',
  scenes: [
    { id: 's1', shotKey: 'SH1', startMs: 0, endMs: 10_200, sectionKey: 'A', place: 'sets/market.png', action: 'a merchant writes on a slate at his stall' },
    { id: 's2', shotKey: 'SH2', startMs: 10_200, endMs: 16_000, sectionKey: 'A', place: 'sets/counting-house.png', action: 'the merchant counts coins at a table' },
  ],
  words,
  answers,
  cueScenes: [
    { id: 's1', startMs: 0, endMs: 10_200, sectionKey: 'A' },
    { id: 's2', startMs: 10_200, endMs: 16_000, sectionKey: 'A' },
  ],
});

describe('the sound preview (SOUND-3)', () => {
  it('keeps a sample’s sound record that reads back as it was written', () => {
    expect(SoundStaging.parse(JSON.parse(JSON.stringify(staging)))).toEqual(staging);
    expect(isSoundPreviewInput({ soundPreview: {} })).toBe(true);
    expect(isSoundPreviewInput({ sample: {} })).toBe(false);
    expect(SOUND_PREVIEW_CAP_USD).toBe(0.5);
  });

  it('lists each effect with its time, its words, its cue and its level; a cue off its shot is left out with the reason', () => {
    const { plan, cues } = previewPlan(staging, sayWhatSfxFlair());
    const spots = cues.filter((c) => c.kind !== 'bed');
    const chalk = spots.find((c) => c.what === 'chalk squeaking on a slate')!;
    expect(chalk).toMatchObject({ kind: 'action', cue: 'chalks a price on the slate', underSpeech: true, aimDb: 20, measuredDb: null });
    expect(chalk.words).toContain('chalks');
    expect(chalk.startSec).toBeCloseTo((3000 + 10 * 400 - 60) / 1000, 1);
    expect(spots.find((c) => c.what === 'coins clinking on a wooden table')).toMatchObject({ cue: 'counts the coins', aimDb: 20 });
    // The fanfare: nobody mentions or shows one.
    expect(spots.some((c) => c.what.includes('fanfare'))).toBe(false);
    expect(plan.dropped).toContainEqual(expect.objectContaining({ meaning: true, why: 'its cue "a fanfare of triumph" is not in its shot\'s words or what the shot shows' }));
    // The beds: one per place, 26 dB under the voice under speech, with the first words they play under.
    const beds = cues.filter((c) => c.kind === 'bed');
    expect(beds.map((b) => b.what)).toEqual(['a busy 1630s Dutch market, murmuring crowd', 'a quiet counting house, a clock ticking']);
    expect(beds.every((b) => b.aimDb === 26 && b.underSpeech && b.words.length > 0)).toBe(true);
    // The cut to the counting house (a new place) earns a whoosh, in the gap before its words or under them, quieter there.
    for (const w of spots.filter((c) => c.kind === 'whoosh')) expect(w).toMatchObject({ cue: 'a cut to a new place', aimDb: w.underSpeech ? 20 : 16 });
  });

  it('is estimated as every planned sound made now (none found), and unpriced where the voice has no price', () => {
    const { plan } = previewPlan(staging, sayWhatSfxFlair());
    const unique = new Map(plan.sounds.map((s) => [s.key, s.seconds]));
    const perSecond = 0.002;
    expect(previewEstimateUsd(plan, { soundEffectUsd: (s) => s * perSecond })).toBeCloseTo([...unique.values()].reduce((n, s) => n + s * perSecond, 0), 6);
    expect(previewEstimateUsd(plan, { soundEffectUsd: () => null })).toBeNull();
    expect(previewEstimateUsd(plan, {})).toBeNull();
    expect(previewEstimateUsd({ sounds: [] }, {})).toBe(0);
  });
});
