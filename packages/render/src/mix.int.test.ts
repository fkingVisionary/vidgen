import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MUSIC_LEVEL_RULE } from './loudness.ts';
import { type MusicCue, mixAudio, parseLoudnorm } from './mix.ts';

/**
 * Music levels on real ffmpeg with generated tone stems. "Narration": a
 * 220 Hz tone in syllable bursts, speaking 0–4 s and 7.5–11 s of a 12 s
 * timeline (a 3.5 s gap between). Music: a 1 kHz bed across the whole
 * timeline, louder than the voice as delivered, and a 2.5 kHz feature cue
 * inside the gap. The mixer must bring both under the rule; the final mix is
 * then checked independently with ffmpeg's own loudness meter, each source
 * isolated by a narrow band-pass at its frequency.
 */

const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
let dir = '';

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

const cues: MusicCue[] = [
  { id: 'bed', file: '', startMs: 0, endMs: 12_000, offsetMs: 500, fadeInMs: 500, fadeOutMs: 1000, role: 'bed' },
  { id: 'sting', file: '', startMs: 4300, endMs: 7200, offsetMs: 0, fadeInMs: 300, fadeOutMs: 500, role: 'feature' },
];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'docengine-mix-int-'));
  tone('0.3*sin(2*PI*220*t)*(0.3+0.7*gt(sin(2*PI*3*t),0))*(lt(t,4)+between(t,7.5,11))', 12, 'narration.wav');
  // Music far louder than the voice as delivered; the bed track is 3 s, so it loops.
  tone('0.8*sin(2*PI*1000*t)', 3, 'bed.wav');
  tone('0.8*sin(2*PI*2500*t)*(0.6+0.4*sin(2*PI*0.5*t))', 2, 'sting.wav');
  cues[0]!.file = join(dir, 'bed.wav');
  cues[1]!.file = join(dir, 'sting.wav');
});

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe('music cue levels', () => {
  it('measures and enforces the music-to-voice rule, then normalises', { timeout: 120_000 }, async () => {
    const out = join(dir, 'mix.m4a');
    const mix = await mixAudio({ narration: join(dir, 'narration.wav'), cues, words, out, durationMs: 12_000 });
    const music = mix.music!;
    expect(music.speechSource).toBe('words');
    expect(music.gaps).toEqual([{ startMs: 3950, endMs: 7500 }]);
    expect(music.ok).toBe(true);
    const [bed, sting] = music.cues;
    expect(bed).toMatchObject({ id: 'bed', role: 'bed', ok: true });
    expect(bed!.speechRatioDb!).toBeGreaterThanOrEqual(MUSIC_LEVEL_RULE.speechDb);
    expect(bed!.gapRatioDb!).toBeGreaterThanOrEqual(MUSIC_LEVEL_RULE.gapDb);
    // The bed rises in the gap but stays quieter there than its role target allows.
    expect(bed!.gapGainDb).toBeGreaterThan(bed!.speechGainDb);
    expect(sting).toMatchObject({ id: 'sting', role: 'feature', speechRatioDb: null, ok: true });
    expect(sting!.gapRatioDb!).toBeGreaterThanOrEqual(MUSIC_LEVEL_RULE.gapDb);
    expect(music.bus.ok).toBe(true);
    expect(Math.abs(mix.loudness.integratedLufs - -14)).toBeLessThanOrEqual(0.5);
    expect(mix.loudness.truePeakDb).toBeLessThanOrEqual(-0.9);

    // Independent check on the encoded mix with ffmpeg's meter, each source isolated by its band.
    const voice = measureBand(out, 0.5, 3.5, 220);
    const bedUnderSpeech = measureBand(out, 0.5, 3.5, 1000);
    expect(voice - bedUnderSpeech).toBeGreaterThanOrEqual(MUSIC_LEVEL_RULE.speechDb - 1);
    const bedInGap = measureBand(out, 4.6, 6.9, 1000);
    const stingInGap = measureBand(out, 4.6, 6.9, 2500);
    expect(voice - bedInGap).toBeGreaterThanOrEqual(MUSIC_LEVEL_RULE.gapDb - 1);
    expect(voice - stingInGap).toBeGreaterThanOrEqual(MUSIC_LEVEL_RULE.gapDb - 1);
    // ... and the music is really there, not silenced: the feature cue sits close to its limit.
    expect(voice - stingInGap).toBeLessThan(MUSIC_LEVEL_RULE.gapDb + 6);
  });

  it('as heard (MUSIC-2): the bed is heard on its figure under speech, with no duck on it; ducked, it sits far lower', { timeout: 180_000 }, async () => {
    const out = join(dir, 'mix-heard.m4a');
    const mix = await mixAudio({ narration: join(dir, 'narration.wav'), cues: [cues[0]!], words, out, durationMs: 12_000, musicLevels: { speechDb: 18, gapDb: 8, heard: true } });
    expect(mix.music).toMatchObject({ ok: true, heard: true, rule: { speechDb: 18, gapDb: 8 } });
    expect(mix.music!.cues[0]!.speechRatioDb!).toBeGreaterThanOrEqual(18);
    // Measured on the encoded mix: the bed under speech near its target (22 under the voice), never closer than 18.
    const heard = measureBand(out, 0.5, 3.5, 220) - measureBand(out, 0.5, 3.5, 1000);
    expect(heard).toBeGreaterThanOrEqual(18 - 1);
    expect(heard).toBeLessThanOrEqual(22 + 3);
    // In the gap it rises to its gap figure, as before.
    expect(measureBand(out, 0.5, 3.5, 220) - measureBand(out, 4.6, 6.9, 1000)).toBeGreaterThanOrEqual(8 - 1);
    // The same bed under the mixer's own rule, set before the duck: the duck takes it much further down where he talks.
    const ducked = join(dir, 'mix-ducked.m4a');
    const before = await mixAudio({ narration: join(dir, 'narration.wav'), cues: [cues[0]!], words, out: ducked, durationMs: 12_000 });
    expect(before.music!.heard).toBeUndefined();
    expect(measureBand(ducked, 0.5, 3.5, 220) - measureBand(ducked, 0.5, 3.5, 1000)).toBeGreaterThan(heard + 4);
  });

  it('finds the gaps by silence detection without word timings', { timeout: 120_000 }, async () => {
    const mix = await mixAudio({ narration: join(dir, 'narration.wav'), cues: [cues[0]!], out: join(dir, 'mix2.m4a'), durationMs: 12_000 });
    const music = mix.music!;
    expect(music.speechSource).toBe('silencedetect');
    expect(music.gaps).toHaveLength(1);
    expect(Math.abs(music.gaps[0]!.startMs - 4000)).toBeLessThan(150);
    expect(Math.abs(music.gaps[0]!.endMs - 7500)).toBeLessThan(150);
    expect(music.ok).toBe(true);
    expect(music.cues[0]!.speechRatioDb!).toBeGreaterThanOrEqual(20);
  });
});
