import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { limiterChain, muxArgs, renderMixArgs } from '../mix.ts';
import { concatArgs, concatList, masterAudioArgs, masterMuxArgs } from './concat.ts';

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

  it('joins by stream copy, absolute paths allowed, written bit-exact', () => {
    expect(concatArgs('video.txt', 'video.ts')).toEqual(['-hide_banner', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', 'video.txt', '-c', 'copy', '-fflags', '+bitexact', 'video.ts']);
  });
});

describe('the master', () => {
  it('masters the sound with the mix chain (gain, oversampled limiter at the ceiling less the margin) to AAC 192k 48 kHz stereo', () => {
    const args = masterAudioArgs({ input: 'audio.wav', gainDb: 0.42, truePeak: -1, out: 'master.m4a' });
    expect(args).toEqual([
      '-hide_banner', '-v', 'error', '-y', '-i', 'audio.wav',
      '-af', 'volume=0.42dB,aresample=192000,alimiter=limit=0.8414:attack=1:release=60:level=false:latency=true,aresample=48000',
      '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2', '-fflags', '+bitexact', '-flags:a', '+bitexact', 'master.m4a',
    ]);
    // The same chain the render's mix applies.
    expect(args[7]).toBe(limiterChain(0.42, -1));
    const mix = renderMixArgs({ narration: 'n.wav', durationSec: 10, gainDb: 0.42, truePeak: -1, out: 'm.m4a' });
    expect(mix[mix.indexOf('-filter_complex') + 1]).toContain(`[mix]${limiterChain(0.42, -1)}[out]`);
  });

  it('muxes like a render (copy, SAR 1:1, index first) with the target timescale, bit-exact', () => {
    const args = masterMuxArgs('video.ts', 'master.m4a', 'master.mp4');
    expect(args).toEqual([...muxArgs('video.ts', 'master.m4a', 'master.mp4').slice(0, -1), '-video_track_timescale', '15360', '-fflags', '+bitexact', 'master.mp4']);
    expect(args).toContain('h264_metadata=sample_aspect_ratio=1/1');
    expect(args.at(-1)).toBe('master.mp4');
  });
});
