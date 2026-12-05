import { SAY_WHAT_SFX, sayWhatGuide } from '@docengine/channel';
import { ChannelSfx, ChannelStyleGuideContent, NewChannelGuideContent, historyEconomicsGuide } from '@docengine/core';
import type { EffectLevelReport } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_SFX_FLAIR, SAY_WHAT_SFX_V1 } from '../channel/say-what-seed.ts';
import { sfxUpperUsd } from '../stage/estimate.ts';
import { choreographySystemPrompt } from '../stage/prompts.ts';
import { flairReport, sfxChecks } from './checks.ts';
import {
  ACTION_SPOTS_PER_MINUTE,
  FLAIR_SOUNDS,
  FLAIR_SPACING_MS,
  MIN_PAUSE_SPOT_MS,
  SPOT_OVER_SPEECH_DB,
  envelopePeak,
  flairMoments,
  flairOf,
  WHOOSH_LEAD_MS,
  pausesOf,
  placeInPause,
  spotsOverSpeech,
} from './flair.ts';
import { perMinute, planSounds, sfxCacheKey, type SoundScene, type SoundWord } from './plan.ts';
import { soundSection, type SceneSoundOutput } from './prompt.ts';

/**
 * "A little more flair" (SOUND-2): Say What?'s new numbers, the whooshes,
 * impacts and pops placed in the narrator's pauses, the density limit, the
 * rule for a spot effect over a spoken word, and the gate: a profile at
 * SW-030's 20 dB (every older version) and a channel without sound effects
 * plan exactly what they did.
 */

const FLAIR = ChannelSfx.parse(SAY_WHAT_SFX_FLAIR);
const SUBTLE = ChannelSfx.parse(SAY_WHAT_SFX);
const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const withFlair = ChannelStyleGuideContent.parse({ ...sayWhat, profile: { ...sayWhat.profile, sfx: FLAIR } });
const history = historyEconomicsGuide('2026-12-01T00:00:00.000Z');

/** Sentences of eight 300 ms words 100 ms apart, then a 700 ms pause; from 3.2 s to 60 s. */
const words: SoundWord[] = [];
for (let t = 3200, i = 0; t < 59_000; i++) {
  words.push({ id: `w${i}`, startMs: t, endMs: t + 300 });
  t += i % 8 === 7 ? 1000 : 400;
}
const wordAt = (ms: number) => words.find((w) => w.startMs >= ms)!.id;
const cam = (startMs: number, keys: [number, number, string][]) => keys.map(([at, zoom, ease]) => ({ atMs: startMs + at, zoom, ease }));
/** A minute: a title, section A (market, market, office, office), section B (harbour, market); every cut on a sentence's start. */
const scenes: SoundScene[] = [
  { id: 'title', shotKey: null, startMs: 0, endMs: 3000, sectionKey: null, place: null },
  { id: 's1', shotKey: 's1', startMs: 3000, endMs: 14_600, sectionKey: 'A', place: 'market', camera: cam(3000, [[0, 1, 'snap'], [4000, 1.3, 'snap']]), propsAt: [3000, 8000] },
  { id: 's2', shotKey: 's2', startMs: 14_600, endMs: 22_200, sectionKey: 'A', place: 'market', camera: cam(14_600, [[0, 1, 'snap']]) },
  { id: 's3', shotKey: 's3', startMs: 22_200, endMs: 29_800, sectionKey: 'A', place: 'office', camera: cam(22_200, [[0, 1, 'snap'], [3000, 1.05, 'smooth'], [6000, 1.4, 'snap']]), propsAt: [24_600, 24_600] },
  { id: 's4', shotKey: 's4', startMs: 29_800, endMs: 37_400, sectionKey: 'A', place: 'office' },
  { id: 's5', shotKey: 's5', startMs: 37_400, endMs: 48_800, sectionKey: 'B', place: 'harbour', camera: cam(37_400, [[0, 1, 'snap'], [6000, 1.25, 'snap']]) },
  { id: 's6', shotKey: 's6', startMs: 48_800, endMs: 60_000, sectionKey: 'B', place: 'market', propsAt: [51_000, 54_500] },
];
const answers = new Map<string, SceneSoundOutput>([
  ['s1', { ambience: 'a busy market', effects: [{ what: 'coins on a table', at: wordAt(9800), length: 'short' }] }],
  ['s3', { ambience: 'a quiet office', effects: [{ what: 'a door', at: wordAt(28_800), length: 'medium' }] }],
  ['s5', { ambience: 'a harbour', effects: [{ what: 'a bell', at: wordAt(46_000), length: 'short' }] }],
]);

describe('the gate and the numbers', () => {
  it('Say What?’s flair numbers: spots 15 dB under the voice, beds 25 under speech and 16 between, at most 6 a minute', () => {
    expect(FLAIR).toEqual({ ambience: { underSpeechDbBelowVoice: 25, betweenSpeechDbBelowVoice: 16 }, spot: { dbBelowVoice: 15, maxPerMinute: 6 }, fadeMs: { min: 300, max: 800 }, toleranceDb: 2, sectionClearMs: 2500 });
    expect(SAY_WHAT_SFX_V1).toEqual(SUBTLE);
    expect(flairOf(FLAIR)).toBe(true);
    expect(flairOf(SUBTLE)).toBe(false);
    expect(SPOT_OVER_SPEECH_DB).toBe(SUBTLE.spot.dbBelowVoice);
  });

  it("the choreographer's prompt is the same with flair (its actions keep four a minute), and History & Economics has none", () => {
    expect(soundSection(withFlair)).toBe(soundSection(sayWhat));
    expect(choreographySystemPrompt(withFlair)).toBe(choreographySystemPrompt(sayWhat));
    expect(soundSection(withFlair)).toContain(`at most ${ACTION_SPOTS_PER_MINUTE} a minute`);
    expect(soundSection(history)).toBe('');
  });

  it("without flair the plan is SW-030's exactly: the camera and props it is given change nothing", () => {
    const bare = scenes.map(({ camera: _c, propsAt: _p, ...s }) => s);
    const a = planSounds({ scenes, words, answers, sfx: SUBTLE, durationMs: 60_000 });
    const b = planSounds({ scenes: bare, words, answers, sfx: SUBTLE, durationMs: 60_000 });
    expect(a).toEqual(b);
    expect(a.sounds.some((s) => 'kind' in s)).toBe(false);
  });

  it('the estimate with flair: the actions at four a minute and the three flair sounds once', () => {
    const shots = [{ startMs: 0, endMs: 150_000 }, { startMs: 150_000, endMs: 300_000 }] as never;
    const priced = { soundEffectUsd: (s: number) => +(s * 0.002).toFixed(6) };
    expect(sfxUpperUsd({ shots, guide: { content: sayWhat } as never }, priced)).toBe(0.6);
    // 5 × (2 × 20 s + 4 × 5 s) + 3 × 1.5 s = 304.5 s.
    expect(sfxUpperUsd({ shots, guide: { content: withFlair } as never }, priced)).toBe(0.609);
    expect(sfxUpperUsd({ shots, guide: { content: history } as never }, priced)).toBe(0);
  });
});

describe('the pauses', () => {
  const pauses = pausesOf(words, 60_000);
  it('are the spans between words; a spot effect sits in the one its moment is in, else the next near, else the one just before', () => {
    expect(pauses[0]).toEqual({ startMs: 0, endMs: 3200 });
    expect(pauses[1]).toEqual({ startMs: 3500, endMs: 3600 });
    // In a pause: from the moment, to the next word.
    expect(placeInPause(pauses, 6500, 600)).toEqual({ startMs: 6500, endMs: 7000 });
    // In a word: the beat after (the sentence's 700 ms pause; the 100 ms gaps between words are too short).
    expect(placeInPause(pauses, 6000, 600)).toEqual({ startMs: 6320, endMs: 6920 });
    // Nothing after it near: the end of the pause just before it.
    expect(placeInPause(pauses, 3300, 600)).toEqual({ startMs: 2600, endMs: 3200 });
    // A whoosh into a cut on a sentence's first word: the end of the pause before it, first.
    expect(placeInPause(pauses, 7000, 600, { leadMs: WHOOSH_LEAD_MS, before: true })).toEqual({ startMs: 6400, endMs: 7000 });
    // Mid-sentence, no pause within reach either way.
    expect(placeInPause(pauses, 8000, 600)).toBeNull();
  });

  it('finds the moments: a change of place, a snap punch-in, a prop that shows up after its shot starts', () => {
    // Not a smooth push-in (s3 at 3 s), not the prop there from its shot's start (s1 at 0 s), a prop's twin once.
    expect(flairMoments(scenes).map((m) => [m.kind, m.atMs, m.scene])).toEqual([
      ['whoosh', 3000, 's1'],
      ['impact', 7000, 's1'],
      ['pop', 8000, 's1'],
      ['whoosh', 22_200, 's3'],
      ['pop', 24_600, 's3'],
      ['impact', 28_200, 's3'],
      ['whoosh', 37_400, 's5'],
      ['impact', 43_400, 's5'],
      ['whoosh', 48_800, 's6'],
      ['pop', 51_000, 's6'],
      ['pop', 54_500, 's6'],
    ]);
  });
});

describe('the plan with flair', () => {
  const plan = planSounds({ scenes, words, answers, sfx: FLAIR, durationMs: 60_000 });
  const spots = plan.sounds.filter((s) => s.role === 'spot');
  const pauses = pausesOf(words, 60_000);

  it('places whooshes, impacts, pops and the actions, each in a pause, ending before the next word', () => {
    expect(new Set(spots.map((s) => s.kind))).toEqual(new Set(['whoosh', 'impact', 'action']));
    // A pop where the density leaves room (at most 12 a minute here).
    const roomy = planSounds({ scenes, words, answers, sfx: { ...FLAIR, spot: { dbBelowVoice: 15, maxPerMinute: 12 } }, durationMs: 60_000 });
    expect(roomy.sounds.find((s) => s.kind === 'pop')).toMatchObject({ startMs: 25_320, endMs: 25_620, description: FLAIR_SOUNDS.pop });
    for (const s of spots) {
      expect(pauses.some((p) => s.startMs >= p.startMs && s.endMs <= p.endMs), `${s.id} ${s.kind} ${s.startMs}-${s.endMs}`).toBe(true);
      expect(s.endMs - s.startMs).toBeGreaterThanOrEqual(MIN_PAUSE_SPOT_MS);
      expect(s.fadeInMs).toBe(20);
    }
    // Nothing over a spoken word: the over-speech rule has nothing to measure.
    expect(spotsOverSpeech(spots.map((s) => ({ ...s })), () => 15, words)).toEqual([]);
    // One request per flair sound: every whoosh is the same key.
    const whooshes = spots.filter((s) => s.kind === 'whoosh');
    expect(new Set(whooshes.map((s) => s.key))).toEqual(new Set([sfxCacheKey('spot', 'short', FLAIR_SOUNDS.whoosh)]));
    expect(whooshes.every((s) => s.word === null && s.seconds === 1.5)).toBe(true);
  });

  it("a whoosh into a section ends at its cut (the narrator's first words stay clear); none inside a clear span", () => {
    const intoB = spots.find((s) => s.kind === 'whoosh' && s.scenes[0] === 's5');
    expect(intoB).toMatchObject({ startMs: 36_800, endMs: 37_400 });
    expect(plan.dropped).toContainEqual({ what: 'whoosh at 3.0 s (s1)', why: "over the narrator's first words of section A" });
    for (const s of spots) for (const c of plan.clear) expect(s.startMs < c.endMs && c.startMs < s.endMs, s.id).toBe(false);
  });

  it('keeps the density: at most 6 a minute, the actions at most 4, never two within 2 s; actions first, then whooshes', () => {
    expect(spots.map((s) => [s.kind, s.startMs, s.endMs])).toEqual([
      ['impact', 6320, 7000],
      ['action', 10_120, 10_800],
      ['whoosh', 21_600, 22_200],
      ['action', 29_120, 29_800],
      ['whoosh', 36_800, 37_400],
      ['whoosh', 48_200, 48_800],
    ]);
    expect(spots.filter((s) => s.kind === 'action').length).toBeLessThanOrEqual(ACTION_SPOTS_PER_MINUTE);
    const starts = spots.map((s) => s.startMs);
    for (let i = 1; i < starts.length; i++) expect(starts[i]! - starts[i - 1]!).toBeGreaterThanOrEqual(FLAIR_SPACING_MS);
    expect(plan.dropped).toContainEqual({ what: 'impact at 28.2 s (s3)', why: 'on top of another spot effect' });
    expect(plan.dropped.filter((d) => d.why === 'more than 6 in a minute').map((d) => d.what)).toEqual(['impact at 43.4 s (s5)', 'pop at 24.6 s (s3)', 'pop at 51.0 s (s6)', 'pop at 54.5 s (s6)']);
    const busy = planSounds({ scenes, words, answers, sfx: { ...FLAIR, spot: { dbBelowVoice: 15, maxPerMinute: 2 } }, durationMs: 60_000 });
    expect(busy.sounds.filter((s) => s.role === 'spot').map((s) => s.kind)).toEqual(['action', 'action']);
    expect(perMinute(plan, 60_000)).toEqual({ spots: 6, beds: plan.sounds.filter((s) => s.role === 'ambience').length });
  });

  it('an action moves to the beat after its word; one with no pause near is dropped, never laid over the words', () => {
    const coins = spots.find((s) => s.description === 'coins on a table')!;
    const w = words.find((x) => x.id === wordAt(9800))!;
    expect(coins.startMs).toBeGreaterThanOrEqual(w.endMs);
    const run = Array.from({ length: 40 }, (_, i) => ({ id: `r${i}`, startMs: 3200 + i * 300, endMs: 3500 + i * 300 }));
    const p = planSounds({
      scenes: [{ id: 's1', shotKey: 's1', startMs: 3000, endMs: 16_000, sectionKey: 'A', place: 'market' }],
      words: run,
      answers: new Map([['s1', { ambience: null, effects: [{ what: 'a door', at: 'r30', length: 'medium' }] }]]),
      sfx: FLAIR,
      durationMs: 16_000,
    });
    expect(p.sounds).toEqual([]);
    expect(p.dropped).toEqual([{ what: '"a door" on r30 (s1)', why: "no pause near its moment: it would play over the narrator's words" }]);
  });
});

describe("'sfx-levels' with flair: a spot over a spoken word stays further down", () => {
  const level = (peak: number): EffectLevelReport =>
    ({
      rule: { ambience: { underSpeechDbBelowVoice: 25, betweenSpeechDbBelowVoice: 16 }, spot: { dbBelowVoice: 15 }, toleranceDb: 2, busSpeechDb: 15, busGapDb: 15, momentaryMs: 400, windowMs: 3000, gapMinMs: 1500 },
      voiceLufs: -20,
      effects: [{ index: 0, id: 'spot-1', file: 'x', role: 'spot', startMs: 6100, endMs: 7300, speechGainDb: -10, gapGainDb: -10, speechRatioDb: null, gapRatioDb: null, peakRatioDb: peak, ok: true, passes: 1 }],
      bus: { speechRatioDb: 20, gapRatioDb: 16, belowMusicDb: null, ok: true },
      ok: true,
    }) as EffectLevelReport;
  const base = { rule: FLAIR, placed: [{ id: 'spot-1', role: 'spot' as const, description: 'a whoosh', key: 'k', startMs: 6100, endMs: 7300, assetId: 'a', reused: false, kind: 'whoosh' as const }], beds: 0, spots: 1, generated: 1, reused: 0, missing: [], clear: [], mixedWithout: null };

  it('measures what a fade takes off where the spot meets a word', () => {
    const cue = { id: 'spot-1', role: 'spot', startMs: 6100, endMs: 7300, fadeInMs: 20, fadeOutMs: 300 };
    // A word from 7000: the fade is 0 at 7300, 1 at 7000.
    expect(envelopePeak(cue, { startMs: 7000, endMs: 7300 })).toBe(1);
    expect(envelopePeak(cue, { startMs: 7150, endMs: 7400 })).toBe(0.5);
    const over = spotsOverSpeech([cue], () => 15.5, [{ startMs: 7150, endMs: 7400 }]);
    expect(over).toEqual([{ id: 'spot-1', overlapMs: 150, ratioDb: 21.5 }]);
  });

  it('passes a spot in a pause, and one whose tail over a word is faded 20 dB under; fails one 15 dB under over a word', () => {
    const inPause = sfxChecks({ ...base, levels: level(15.2), flair: flairReport(base.placed, 60_000, []) });
    expect(inPause[0]).toMatchObject({ name: 'sfx-levels', ok: true });
    expect(inPause[0]!.detail).toContain('no spot effect over a spoken word');
    expect(inPause[0]!.detail).toContain('spot effects 15.2 dB under the voice (aim 15)');
    expect(inPause[1]!.detail).toBe('0 ambience bed(s) and 1 spot effect(s) in the mix (1 generated, 0 reused); 1 spot effect(s) and 0 bed(s) a minute (1 whoosh)');
    const faded = sfxChecks({ ...base, levels: level(15.2), flair: flairReport(base.placed, 60_000, [{ id: 'spot-1', overlapMs: 150, ratioDb: 21.2 }]) });
    expect(faded[0]).toMatchObject({ ok: true });
    expect(faded[0]!.detail).toContain("spot effects over the narrator's words 21.2 dB under the voice there (aim 20)");
    const loud = sfxChecks({ ...base, levels: level(15.2), flair: flairReport(base.placed, 60_000, [{ id: 'spot-1', overlapMs: 900, ratioDb: 15.2 }]) });
    expect(loud[0]).toMatchObject({ name: 'sfx-levels', ok: false });
    expect(loud[0]!.detail).toContain("spot-1 over the narrator's words less than 20 dB under the voice");
  });

  it('without flair the checks read as they did (no density, no over-speech clause)', () => {
    const [levels, info] = sfxChecks({ ...base, rule: SUBTLE, levels: level(20.1) });
    expect(levels!.detail).toBe('1 effect(s) keep the rule: spot effects 20.1 dB under the voice (aim 20)');
    expect(info!.detail).toBe('0 ambience bed(s) and 1 spot effect(s) in the mix (1 generated, 0 reused)');
  });
});
