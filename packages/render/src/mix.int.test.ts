import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MUSIC_LEVEL_RULE } from './loudness.ts';
import { effectPcmArgs, type MusicCue, mixAudio, parseLoudnorm } from './mix.ts';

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
    // Information only, beside the rule's figures: the middle of the music under the voice (a steady bed: near its
    // loudest), how even the narration is, and how hard the limiter worked. A mix measured whole has no speech figure.
    expect(music.bus.speechMiddleDb!).toBeGreaterThanOrEqual(music.bus.speechRatioDb!);
    expect(music.bus.speechMiddleDb!).toBeLessThan(music.bus.speechRatioDb! + 3);
    expect(music.information!.music).toBe(`under the voice the music is ${music.bus.speechRatioDb} dB down at its loudest and ${music.bus.speechMiddleDb} dB down in the middle of its range, before the voice pushes it down further`);
    expect(music.voiceSpread).toMatchObject({ stretches: 3, apart: 0 });
    expect(music.information!.narration).toEqual({ ok: true, said: expect.stringMatching(/^The narration's level, read in stretches of about 3 seconds of speech .*: 3 measured; .*; none is more than 3 dB away\.$/) });
    expect(mix.limiterDb).toBeGreaterThanOrEqual(0);
    expect(mix.speechLufs).toBeUndefined();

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

  it("levelled by its speech, a segment that ends on its sting has its voice where a story's is; measured whole, louder", { timeout: 240_000 }, async () => {
    // The presenter's segment: his words to 3.95 s, then exactly 1500 ms for the sting (his take ends on its last word).
    const said = words.slice(0, 10);
    const durationMs = 3950 + 1500;
    const narration = join(dir, 'narration.wav');
    const sting: MusicCue[] = [{ ...cues[1]!, startMs: 3950, endMs: durationMs }];
    const musicLevels = { speechDb: 18, gapDb: 8, heard: true };
    const voice = (file: string) => measureBand(file, 0.5, 3.5, 220);
    // The reference: the same words with nothing after them (a story's loudness is its speech's).
    const alone = await mixAudio({ narration, words: said, out: join(dir, 'seg-alone.m4a'), durationMs });
    const bySpeech = await mixAudio({ narration, cues: sting, words: said, out: join(dir, 'seg-speech.m4a'), durationMs, musicLevels, levelBy: 'speech' });
    const whole = await mixAudio({ narration, cues: sting, words: said, out: join(dir, 'seg-whole.m4a'), durationMs, musicLevels });
    // A tail of exactly 1500 ms is a gap: the sting plays at its gap figure, not 10 dB lower as music under speech.
    for (const mix of [bySpeech, whole]) {
      expect(mix.music!.gaps).toEqual([{ startMs: 3950, endMs: durationMs }]);
      expect(mix.music!.cues[0]).toMatchObject({ speechRatioDb: null, ok: true });
      expect(mix.music!.cues[0]!.gapRatioDb!).toBeGreaterThanOrEqual(8);
      expect(mix.music!.cues[0]!.gapRatioDb!).toBeLessThan(8 + 3);
    }
    // By its speech: the speech is on the target, the voice within 0.3 dB of the reference's, and the whole file reads
    // lower (its sting is quiet programme). The true peak is held as ever.
    expect(Math.abs(bySpeech.speechLufs! - -14)).toBeLessThanOrEqual(0.3);
    expect(Math.abs(voice(bySpeech.out) - voice(alone.out))).toBeLessThanOrEqual(0.3);
    expect(Math.abs(bySpeech.gainDb - alone.gainDb)).toBeLessThanOrEqual(0.3);
    expect(bySpeech.loudness.integratedLufs).toBeLessThan(-14.5);
    expect(bySpeech.loudness.truePeakDb).toBeLessThanOrEqual(-0.9);
    // Measured whole: on the target as a file, with the voice pushed up to make it.
    expect(Math.abs(whole.loudness.integratedLufs - -14)).toBeLessThanOrEqual(0.3);
    expect(whole.speechLufs).toBeUndefined();
    expect(voice(whole.out) - voice(alone.out)).toBeGreaterThan(0.7);
    expect(whole.gainDb - bySpeech.gainDb).toBeGreaterThan(0.7);
    // A mix of the voice alone has nothing in its gaps to leave out: levelled by its speech or whole, the same.
    const aloneBySpeech = await mixAudio({ narration, words: said, out: join(dir, 'seg-alone-speech.m4a'), durationMs, levelBy: 'speech' });
    expect(aloneBySpeech.gainDb).toBe(alone.gainDb);
    expect(aloneBySpeech.speechLufs).toBeUndefined();
    // No words at all (every moment a gap): nothing to read a speech level from, so the whole mix sets the gain.
    const wordless = await mixAudio({ narration, cues: [{ ...cues[1]!, startMs: 0, endMs: 2900 }], words: [], out: join(dir, 'seg-wordless.m4a'), durationMs: 3000, levelBy: 'speech' });
    expect(wordless.speechLufs).toBeUndefined();
    expect(Math.abs(wordless.loudness.integratedLufs - -14)).toBeLessThanOrEqual(0.5);
  });

  it("a spot effect keeps its attack: a short fade is a straight line sample by sample, not a muted first frame", { timeout: 120_000 }, async () => {
    // A steady tone as the sound-effects files are (mono 44.1 kHz), as WAV and as MP3, through the effect's own chain.
    const make = (name: string, codec: string[]) => execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', "aevalsrc='0.5*sin(2*PI*1000*t)':s=44100:d=1", '-ac', '1', ...codec, join(dir, name)]);
    make('spot.wav', []);
    make('spot.mp3', ['-c:a', 'libmp3lame', '-b:a', '128k']);
    /** The effect's stem from its start (48 kHz stereo floats), and a stretch's level against the stem at full level. */
    const stem = (file: string, fadeInMs: number, fadeOutMs: number, lengthMs: number) => {
      const e = { id: 'spot', file: join(dir, file), startMs: 1000, endMs: 1000 + lengthMs, role: 'spot' as const, loop: false, fadeInMs, fadeOutMs, speechGainDb: 0, gapGainDb: 0, gaps: [] };
      const r = spawnSync(ffmpeg, effectPcmArgs(e), { maxBuffer: 1 << 28 });
      expect(r.status).toBe(0);
      const x = new Float32Array(r.stdout.buffer, r.stdout.byteOffset, Math.floor(r.stdout.length / 4));
      const power = (fromMs: number, toMs: number) => {
        let sum = 0;
        for (let i = Math.round(fromMs * 48) * 2; i < Math.round(toMs * 48) * 2; i++) sum += x[i]! ** 2;
        return 10 * Math.log10(sum / ((toMs - fromMs) * 96) || 1e-12);
      };
      return (fromMs: number, toMs: number) => power(fromMs, toMs) - power(100, 200);
    };
    for (const file of ['spot.wav', 'spot.mp3']) {
      // 5 ms in (a story's spot effect): a straight line's first 5 ms are 4.8 dB down, and everything after is whole.
      // (Worked out per frame, the WAV's first 43 ms were silent and the MP3's first 25 ms 17 dB down.)
      const spot = stem(file, 5, 300, 900);
      expect(spot(0, 5), file).toBeGreaterThan(-6);
      expect(spot(0, 5), file).toBeLessThan(-3.5);
      expect(Math.abs(spot(5, 25)), file).toBeLessThan(0.3);
      expect(Math.abs(spot(25, 50)), file).toBeLessThan(0.3);
      // 10 ms in and 100 ms out (a title flash's sound): both straight lines.
      const flash = stem(file, 10, 100, 400);
      expect(flash(0, 5), file).toBeCloseTo(-10.8, 0);
      expect(flash(5, 10), file).toBeCloseTo(-2.3, 0);
      expect(Math.abs(flash(10, 25)), file).toBeLessThan(0.3);
      expect(flash(300, 320), file).toBeCloseTo(-0.9, 0);
      expect(flash(380, 400), file).toBeCloseTo(-18.8, 0);
    }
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
