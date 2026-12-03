import type { EpisodeMediaSelfTest } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { logEpisodeMediaSelfTest } from './media-selftest.ts';

/** The seed's self-test logging: every check on its own line, and it never fails the deploy. */

const result = (ok: boolean): EpisodeMediaSelfTest => ({
  ok,
  ffmpegVersion: '5.1.9-0+deb12u1',
  ms: 6240,
  checks: [
    { name: 'ffmpeg', ok: true, detail: 'ffmpeg 5.1.9-0+deb12u1; ffprobe 5.1.9-0+deb12u1' },
    { name: 'master loudness', ok, detail: ok ? '-14.02 LUFS, true peak -3.1 dBTP after 1 pass' : 'loudness -15.2 LUFS, 1.2 LU from the -14 LUFS target (tolerance 0.3 LU)' },
  ],
});

describe('logEpisodeMediaSelfTest', () => {
  it('logs the ffmpeg version, the verdict and one line per check', async () => {
    const lines: string[] = [];
    expect(await logEpisodeMediaSelfTest((l) => lines.push(l), async () => result(true))).toBe(true);
    expect(lines).toEqual([
      'Episode media self-test passed on ffmpeg 5.1.9-0+deb12u1 in 6.2 s',
      '  pass  ffmpeg: ffmpeg 5.1.9-0+deb12u1; ffprobe 5.1.9-0+deb12u1',
      '  pass  master loudness: -14.02 LUFS, true peak -3.1 dBTP after 1 pass',
    ]);
  });

  it('logs a failed check and still resolves, so the deploy goes on', async () => {
    const lines: string[] = [];
    expect(await logEpisodeMediaSelfTest((l) => lines.push(l), async () => result(false))).toBe(false);
    expect(lines[0]).toBe('Episode media self-test FAILED on ffmpeg 5.1.9-0+deb12u1 in 6.2 s (logged only: the deploy goes on)');
    expect(lines[2]).toBe('  FAIL  master loudness: loudness -15.2 LUFS, 1.2 LU from the -14 LUFS target (tolerance 0.3 LU)');
  });

  it('a self-test that throws is logged, not thrown', async () => {
    const lines: string[] = [];
    expect(await logEpisodeMediaSelfTest((l) => lines.push(l), () => Promise.reject(new Error('spawn ffmpeg ENOENT')))).toBe(false);
    expect(lines).toEqual(['Episode media self-test could not run: spawn ffmpeg ENOENT (logged only: the deploy goes on)']);
  });
});
