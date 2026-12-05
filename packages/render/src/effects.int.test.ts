import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EffectCue, EffectLevelRule } from './effects.ts';
import { type MusicCue, duckFactors, mixAudio, parseLoudnorm } from './mix.ts';

/**
 * Sound effect levels on real ffmpeg with generated tone stems (as the music
 * test): "narration" is a 220 Hz tone in syllable bursts, speaking 0-4 s and
 * 7.5-11 s of a 12 s timeline. A 1 kHz music bed runs across it. The
 * ambience bed is a 4 kHz tone (a 3 s file, looped) from 1 s to the end; a
 * spot effect is a 6 kHz burst at 5 s, in the gap. Every effect is delivered
 * far louder than the voice. The mixer must bring each under the voice by
 * Say What?'s figures and under the music; the encoded mix is then checked
 * independently with ffmpeg's own meter, each source isolated by its band.
 */

const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
let dir = '';

const RULE: EffectLevelRule = { ambience: { underSpeechDbBelowVoice: 30, betweenSpeechDbBelowVoice: 18 }, spot: { dbBelowVoice: 20 }, toleranceDb: 2 };

const tone = (expr: string, sec: number, out: string) =>
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `aevalsrc='${expr}':s=48000:d=${sec}`, '-ac', '2', join(dir, out)]);

/** ffmpeg's integrated loudness of a stretch of a file, through a narrow band-pass at hz. */
const measureBand = (file: string, fromSec: number, toSec: number, hz: number) => {
  const bp = `bandpass=f=${hz}:width_type=q:w=8`;
  const r = spawnSync(ffmpeg, ['-hide_banner', '-nostats', '-ss', String(fromSec), '-t', String(toSec - fromSec), '-i', file, '-af', `${bp},${bp},loudnorm=print_format=json`, '-f', 'null', '-'], {
    encoding: 'utf8',
  });
  return parseLoudnorm(r.stderr).integratedLufs;
};

const words = [
  ...Array.from({ length: 10 }, (_, i) => ({ startMs: i * 400, endMs: i * 400 + 350 })),
  ...Array.from({ length: 9 }, (_, i) => ({ startMs: 7500 + i * 390, endMs: 7500 + i * 390 + 350 })),
];

const music: MusicCue[] = [{ id: 'bed', file: '', startMs: 0, endMs: 12_000, offsetMs: 0, fadeInMs: 500, fadeOutMs: 1000, role: 'bed' }];
const effects: EffectCue[] = [
  { id: 'market', file: '', startMs: 1000, endMs: 12_000, role: 'ambience', loop: true, fadeInMs: 800, fadeOutMs: 800 },
  { id: 'door', file: '', startMs: 5000, endMs: 6500, role: 'spot', loop: false, fadeInMs: 20, fadeOutMs: 300 },
];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'docengine-effects-int-'));
  tone('0.3*sin(2*PI*220*t)*(0.3+0.7*gt(sin(2*PI*3*t),0))*(lt(t,4)+between(t,7.5,11))', 12, 'narration.wav');
  tone('0.8*sin(2*PI*1000*t)', 3, 'music.wav');
  tone('0.8*sin(2*PI*4000*t)', 3, 'market.wav');
  tone('0.9*sin(2*PI*6000*t)*exp(-2*t)', 1.5, 'door.wav');
  music[0]!.file = join(dir, 'music.wav');
  effects[0]!.file = join(dir, 'market.wav');
  effects[1]!.file = join(dir, 'door.wav');
});

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('sound effect levels', () => {
  it('sets each effect under the voice and the music by measurement, then normalises the whole mix', { timeout: 180_000 }, async () => {
    const out = join(dir, 'mix.m4a');
    const mix = await mixAudio({ narration: join(dir, 'narration.wav'), cues: music, words, out, durationMs: 12_000, effects: { cues: effects, rule: RULE } });
    expect(mix.music!.ok).toBe(true);
    const fx = mix.effects!;
    expect(fx.ok).toBe(true);
    const [market, door] = fx.effects;
    expect(market).toMatchObject({ id: 'market', role: 'ambience', ok: true });
    expect(market!.speechRatioDb!).toBeGreaterThanOrEqual(RULE.ambience.underSpeechDbBelowVoice - RULE.toleranceDb);
    expect(market!.gapRatioDb!).toBeGreaterThanOrEqual(RULE.ambience.betweenSpeechDbBelowVoice - RULE.toleranceDb);
    expect(market!.gapGainDb).toBeGreaterThan(market!.speechGainDb);
    expect(door).toMatchObject({ id: 'door', role: 'spot', ok: true });
    expect(door!.peakRatioDb!).toBeGreaterThanOrEqual(RULE.spot.dbBelowVoice - RULE.toleranceDb);
    expect(fx.bus.ok).toBe(true);
    expect(fx.bus.belowMusicDb!).toBeGreaterThanOrEqual(0);
    // The whole mix is still on today's loudness target.
    expect(Math.abs(mix.loudness.integratedLufs - -14)).toBeLessThanOrEqual(0.5);
    expect(mix.loudness.truePeakDb).toBeLessThanOrEqual(-0.9);

    // Independent check on the encoded mix, each source isolated by its band.
    const voice = measureBand(out, 1.5, 3.5, 220);
    expect(voice - measureBand(out, 1.5, 3.5, 4000)).toBeGreaterThanOrEqual(RULE.ambience.underSpeechDbBelowVoice - RULE.toleranceDb);
    expect(voice - measureBand(out, 4.6, 6.9, 4000)).toBeGreaterThanOrEqual(RULE.ambience.betweenSpeechDbBelowVoice - RULE.toleranceDb);
    expect(voice - measureBand(out, 5.0, 5.4, 6000)).toBeGreaterThanOrEqual(RULE.spot.dbBelowVoice - RULE.toleranceDb);
    // ... and the effects are really there, not silenced.
    expect(voice - measureBand(out, 4.6, 6.9, 4000)).toBeLessThan(RULE.ambience.betweenSpeechDbBelowVoice + 12);
  });

  it('as heard (SOUND-3): the spot effects play without the duck and land on their figures in the encoded mix; the bed is set after it', { timeout: 180_000 }, async () => {
    const narration = join(dir, 'narration.wav');
    // The duck's power factor per 100 ms block: well under 1 while the voice speaks, back to 1 in the gap.
    const duck = await duckFactors(narration, 12_000);
    const dbOf = (a: number, b: number) => 10 * Math.log10(duck.slice(a, b).reduce((x, y) => x + y, 0) / (b - a));
    expect(dbOf(15, 35)).toBeLessThan(-6);
    expect(dbOf(55, 70)).toBeGreaterThan(-0.5);

    // Say What?'s guide v7 figures: beds 26 under the voice under speech and 18 between; a spot under the words (2 s)
    // 20 under the voice, one in the gap (5 s) 16 under; the bus keeps the smaller.
    const V7: EffectLevelRule = { ambience: { underSpeechDbBelowVoice: 26, betweenSpeechDbBelowVoice: 18 }, spot: { dbBelowVoice: 16 }, toleranceDb: 2 };
    const heardCues: EffectCue[] = [effects[0]!, { ...effects[1]!, id: 'knock', startMs: 2000, endMs: 3500, dbBelowVoice: 20 }, { ...effects[1]!, dbBelowVoice: 16 }];
    const out = join(dir, 'heard.m4a');
    const mix = await mixAudio({ narration, words, out, durationMs: 12_000, effects: { cues: heardCues, rule: V7, heard: true } });
    const fx = mix.effects!;
    expect(fx).toMatchObject({ ok: true, heard: true });
    const [market, knock, door] = fx.effects;
    expect(knock!.peakRatioDb!).toBeCloseTo(20, 0);
    expect(door!.peakRatioDb!).toBeCloseTo(16, 0);
    // Measured after the duck: 26 under the voice in its loudest 3 s under speech as heard (where the duck lets go in a
    // pause between the words), 18 in the gap.
    expect(market!.speechRatioDb!).toBeCloseTo(26, 0);
    expect(market!.gapRatioDb!).toBeCloseTo(18, 0);

    // Independent check on the encoded mix: what is heard, each source isolated by its band.
    const voice = measureBand(out, 1.5, 3.5, 220);
    const underWords = voice - measureBand(out, 2.0, 2.4, 6000);
    const inPause = voice - measureBand(out, 5.0, 5.4, 6000);
    expect(underWords).toBeGreaterThanOrEqual(18);
    expect(underWords).toBeLessThanOrEqual(23);
    expect(inPause).toBeGreaterThanOrEqual(14);
    expect(inPause).toBeLessThanOrEqual(19);
    // The bed under the words: never louder than its band, and there (not silenced).
    const bed = voice - measureBand(out, 1.5, 3.5, 4000);
    expect(bed).toBeGreaterThanOrEqual(24);
    expect(bed).toBeLessThanOrEqual(34);
    expect(voice - measureBand(out, 5.0, 7.0, 4000)).toBeCloseTo(18, 0);
  });

  it('effects without music: their own bus under the voice; the report is absent when none were asked for', { timeout: 120_000 }, async () => {
    const mix = await mixAudio({ narration: join(dir, 'narration.wav'), words, out: join(dir, 'fx-only.m4a'), durationMs: 12_000, effects: { cues: effects, rule: RULE } });
    expect(mix.music).toBeNull();
    expect(mix.effects!.ok).toBe(true);
    expect(mix.effects!.bus.belowMusicDb).toBeNull();
    expect(Math.abs(mix.loudness.integratedLufs - -14)).toBeLessThanOrEqual(0.5);
    const none = await mixAudio({ narration: join(dir, 'narration.wav'), words, out: join(dir, 'none.m4a'), durationMs: 12_000, effects: { cues: [], rule: RULE } });
    expect(none.effects).toBeNull();
    const without = await mixAudio({ narration: join(dir, 'narration.wav'), words, out: join(dir, 'without.m4a'), durationMs: 12_000 });
    expect(without).not.toHaveProperty('effects');
  });
});
