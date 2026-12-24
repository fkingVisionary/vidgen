import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { limiterChain, type Loudness, muxArgs, renderMixArgs } from '../mix.ts';
import {
  concatArgs,
  concatList,
  MASTER_AUDIO_BITRATE,
  MASTER_CEILING_FLOOR_DB,
  MASTER_MAX_PASSES,
  masterAudioArgs,
  masterMuxArgs,
  type MasterPass,
  masterProblems,
  masterSlope,
  nextMasterGain,
  nextMasterPass,
} from './concat.ts';
import { TARGET_STREAM } from './normalise.ts';

describe('concat lists', () => {
  it('lists the files in order, quoted, with their exact durations when given', () => {
    expect(
      concatList([
        { path: '/var/tmp/episodes/c1/j1/0.ts', durationSec: 45.033333333 },
        { path: '/var/tmp/episodes/c1/j1/1.ts', durationSec: 342 },
        { path: '/var/tmp/episodes/c1/j1/2.ts' },
      ]),
    ).toBe(
      [
        'ffconcat version 1.0',
        "file '/var/tmp/episodes/c1/j1/0.ts'",
        'duration 45.033333',
        "file '/var/tmp/episodes/c1/j1/1.ts'",
        'duration 342.000000',
        "file '/var/tmp/episodes/c1/j1/2.ts'",
        '',
      ].join('\n'),
    );
  });

  it('writes every path absolute: the concat demuxer reads a relative one against the list file, not the working directory', () => {
    expect(concatList([{ path: 'work/0.ts', durationSec: 1 }, { path: './work/../work/1.ts' }])).toBe(
      ['ffconcat version 1.0', `file '${resolve('work/0.ts')}'`, 'duration 1.000000', `file '${resolve('work/1.ts')}'`, ''].join('\n'),
    );
  });

  it('escapes a quote in a path and refuses a line break', () => {
    expect(concatList([{ path: "/work/it's here.wav" }])).toContain("file '/work/it'\\''s here.wav'");
    expect(() => concatList([{ path: '/work/a\nfile b.wav' }])).toThrow(/line break/);
  });

  it('joins by stream copy, absolute paths allowed, written bit-exact, its warnings printed', () => {
    expect(concatArgs('video.txt', 'video.ts')).toEqual(['-hide_banner', '-nostats', '-v', 'warning', '-y', '-f', 'concat', '-safe', '0', '-i', 'video.txt', '-c', 'copy', '-fflags', '+bitexact', 'video.ts']);
  });
});

describe('the master', () => {
  it('masters the sound with the mix chain (gain, oversampled limiter at the ceiling less the margin) to AAC 384k 48 kHz stereo', () => {
    const args = masterAudioArgs({ input: 'audio.wav', gainDb: 0.42, truePeak: -1, out: 'master.m4a' });
    expect(args).toEqual([
      '-hide_banner', '-v', 'error', '-y', '-i', 'audio.wav',
      '-af', 'volume=0.42dB,aresample=192000,alimiter=limit=0.8414:attack=1:release=60:level=false:latency=true,aresample=48000',
      '-c:a', 'aac', '-b:a', '384k', '-ar', '48000', '-ac', '2', '-fflags', '+bitexact', '-flags:a', '+bitexact', 'master.m4a',
    ]);
    // The same chain the render's mix applies.
    expect(args[7]).toBe(limiterChain(0.42, -1));
    const mix = renderMixArgs({ narration: 'n.wav', durationSec: 10, gainDb: 0.42, truePeak: -1, out: 'm.m4a' });
    expect(mix[mix.indexOf('-filter_complex') + 1]).toContain(`[mix]${limiterChain(0.42, -1)}[out]`);
  });

  it("only the master's sound is at 384 kb/s (what YouTube recommends for stereo): a story's mix and the segments keep 192", () => {
    expect(MASTER_AUDIO_BITRATE).toBe('384k');
    const rate = (args: string[]) => args[args.indexOf('-b:a') + 1];
    expect(rate(masterAudioArgs({ input: 'audio.wav', gainDb: 0, truePeak: -1, out: 'master.m4a' }))).toBe('384k');
    expect(rate(renderMixArgs({ narration: 'n.wav', durationSec: 10, gainDb: 0, truePeak: -1, out: 'm.m4a' }))).toBe('192k');
    expect(TARGET_STREAM.audio.bitrate).toBe('192k');
  });

  it('puts the limiter at a lowered ceiling when asked: the limit is the ceiling less the AAC margin', () => {
    const chain = masterAudioArgs({ input: 'audio.wav', gainDb: 1, truePeak: -4.3, out: 'master.m4a' })[7];
    // 10^(−4.8/20), to the chain's four decimals.
    expect(chain).toContain('alimiter=limit=0.5754:');
    expect(chain).toBe(limiterChain(1, -4.3));
  });

  it('muxes like a render (copy, SAR 1:1, index first) with the target timescale, bit-exact', () => {
    const args = masterMuxArgs('video.ts', 'master.m4a', 'master.mp4');
    expect(args).toEqual([...muxArgs('video.ts', 'master.m4a', 'master.mp4').slice(0, -1), '-video_track_timescale', '15360', '-fflags', '+bitexact', 'master.mp4']);
    expect(args).toContain('h264_metadata=sample_aspect_ratio=1/1');
    expect(args.at(-1)).toBe('master.mp4');
  });
});

const T = { targetLufs: -14, truePeak: -1 };
const pass = (gainDb: number, integratedLufs: number, truePeakDb = -2, ceilingDb = -1): MasterPass => ({
  gainDb,
  ceilingDb,
  loudness: { integratedLufs, truePeakDb, lra: 5, thresholdLufs: -24 } satisfies Loudness,
});

describe('the master loudness passes', () => {
  it('is on target within 0.3 LU and at or under the true-peak ceiling; says what missed otherwise', () => {
    expect(masterProblems(pass(0.4, -14.3, -1), T)).toEqual([]);
    expect(masterProblems(pass(0.4, -13.71, -1.5), T)).toEqual([]);
    expect(masterProblems(pass(17.8, -21.25, -0.56), T)).toEqual([
      'loudness -21.25 LUFS, 7.25 LU from the -14 LUFS target (tolerance 0.3 LU)',
      'true peak -0.56 dBTP, over the -1 dBTP ceiling',
    ]);
    expect(masterProblems(pass(0.3, -14.1, 0.4, -3.2), T)).toEqual(['true peak 0.4 dBTP, over the -1 dBTP ceiling with the limiter down at -3.2 dBTP']);
  });

  it('corrects the gain by the miss after one pass, then by a secant step through the last two', () => {
    expect(nextMasterGain([pass(2, -15)], -14)).toBe(3);
    // The limiter ate half of the last dB: the next step is twice the miss.
    expect(nextMasterGain([pass(2, -15), pass(3, -14.5)], -14)).toBeCloseTo(4, 6);
    // Too loud after a step: back along the same slope.
    expect(nextMasterGain([pass(2, -15), pass(4, -13.4)], -14)).toBeCloseTo(4 - 0.6 / 0.8, 6);
  });

  it('only believes a secant slope between 0.25 and 1, from passes at most 8 dB apart, rising with the gain', () => {
    // Steeper than 1 (noise in the measurement): a unit step.
    expect(nextMasterGain([pass(2, -15), pass(3, -13.6)], -14)).toBeCloseTo(3 - 0.4, 6);
    // Nearly flat: at most four times the miss.
    expect(nextMasterGain([pass(2, -15), pass(4, -14.9)], -14)).toBeCloseTo(4 + 0.9 / 0.25, 6);
    // Quieter for more gain (the gate took in quieter blocks): a unit step.
    expect(nextMasterGain([pass(3.85, -18.48), pass(8.33, -26.41)], -14)).toBeCloseTo(8.33 + 12.41, 6);
    // Too far apart to say anything about the slope here: a unit step.
    expect(nextMasterGain([pass(3.85, -27.57), pass(17.42, -21.49)], -14)).toBeCloseTo(17.42 + 7.49, 6);
    // A pass that only moved the ceiling: a unit step.
    expect(nextMasterGain([pass(1, -14.1, 2), pass(1, -15.2, -2, -4)], -14)).toBeCloseTo(2.2, 6);
  });

  it('only believes the slope of two passes at one ceiling', () => {
    expect(masterSlope([pass(2, -15), pass(3, -14.5)])).toBeCloseTo(0.5, 6);
    expect(Number.isNaN(masterSlope([pass(2, -15)]))).toBe(true);
    expect(Number.isNaN(masterSlope([pass(2, -15, -2, -1), pass(3, -14.5, -2, -3)]))).toBe(true);
  });

  it('brings the limiter ceiling down by the overshoot plus 0.3 dB when the encoded peak is over, with make-up gain for the loudness that costs', () => {
    // On target but 6.93 dB over the ceiling: down 7.23 dB, and (slope not known yet, 0.75 assumed) a third of that back as gain.
    const next = nextMasterPass([pass(0.29, -14.28, 5.93)], T);
    expect(next.ceilingDb).toBeCloseTo(-1 - 6.93 - 0.3, 6);
    expect(next.gainDb).toBeCloseTo(0.29 + 7.23 / 3, 6);
    // A known slope sets the make-up: at 0.5 a dB of ceiling costs half a LU, which a dB of gain buys back.
    const known = nextMasterPass([pass(1, -14.6, -2, -3), pass(2, -14.1, 0.2, -3)], T);
    expect(known.ceilingDb).toBeCloseTo(-4.5, 6);
    expect(known.gainDb).toBeCloseTo(3.5, 6);
    // Both off: the loudness step (a unit step across a ceiling change) plus the make-up.
    const both = nextMasterPass([pass(0.29, -14.28, 5.93), pass(0.29, -15.5, -0.5, -8.23)], T);
    expect(both.ceilingDb).toBeCloseTo(-8.23 - 0.5 - 0.3, 6);
    expect(both.gainDb).toBeCloseTo(0.29 + 1.5 + 0.8 / 3, 6);
    // On target: nothing moves; never below the floor.
    expect(nextMasterPass([pass(0.3, -14.1, -1.2, -2)], T)).toEqual({ gainDb: 0.3, ceilingDb: -2 });
    expect(nextMasterPass([pass(0.3, -14.1, 4, -18)], T).ceilingDb).toBe(MASTER_CEILING_FLOOR_DB);
  });

  it('converges within the passes on a sound whose loudness first falls as the gain rises (transient-dominated)', () => {
    // Loudness against gain of 3 minutes of quiet speech-like noise with loud clicks, measured through the master
    // chain: the clicks carry the gated loudness until the gain lets the quiet blocks in.
    const curve: [number, number][] = [[0, -18.52], [4, -27.92], [8, -27.09], [12, -25.34], [16, -22.67], [20, -19.35], [24, -15.66], [28, -11.79], [32, -8.67], [36, -7.25]];
    const measure = (g: number) => {
      const i = curve.findIndex(([x]) => x >= g);
      const [g0, l0] = curve[Math.max(0, i - 1)]!;
      const [g1, l1] = curve[Math.max(1, i)]!;
      return l0 + ((g - g0) * (l1 - l0)) / (g1 - g0);
    };
    const passes: MasterPass[] = [];
    let next = { gainDb: -14 - -17.85, ceilingDb: -1 };
    while (passes.length < MASTER_MAX_PASSES) {
      passes.push(pass(next.gainDb, +measure(next.gainDb).toFixed(2), -2, next.ceilingDb));
      if (!masterProblems(passes.at(-1)!, T).length) break;
      next = nextMasterPass(passes, T);
    }
    expect(masterProblems(passes.at(-1)!, T)).toEqual([]);
    expect(passes.length).toBe(4);
  });
});
