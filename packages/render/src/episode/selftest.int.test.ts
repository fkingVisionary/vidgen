import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runEpisodeMediaSelfTest, SELF_TEST_CHECKS } from './selftest.ts';

/**
 * The release step's self-test of the episode media chain, on this
 * machine's ffmpeg: it passes, quickly, and leaves nothing behind; a broken
 * ffmpeg or a hung step is reported as a failed check, never thrown.
 */


describe('runEpisodeMediaSelfTest', () => {
  it("passes every check on this machine's ffmpeg in under 15 s, and removes its files", { timeout: 60_000 }, async () => {
    // A root of its own: another process running the self-test at the same time uses the shared temporary directory.
    const root = await mkdtemp(join(tmpdir(), 'selftest-root-'));
    try {
      const r = await runEpisodeMediaSelfTest({ tmpRoot: root });
      expect(r.checks.map((c) => c.name)).toEqual([...SELF_TEST_CHECKS]);
      expect(r.checks.filter((c) => !c.ok)).toEqual([]);
      expect(r.ok).toBe(true);
      expect(r.ffmpegVersion).toMatch(/^\d+\.\d+/);
      expect(r.ms).toBeLessThan(15_000);
      expect(r.checks.find((c) => c.name === 'joins frame-exact')!.detail).toMatch(/^each flash on its master frame \(30, 135, 240\)/);
      expect(await readdir(root)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reports a missing ffprobe at the first check and runs nothing after it, without throwing', async () => {
    const saved = process.env.FFPROBE_PATH;
    process.env.FFPROBE_PATH = '/nonexistent/ffprobe';
    try {
      const r = await runEpisodeMediaSelfTest();
      expect(r.ok).toBe(false);
      expect(r.checks[0]).toEqual({ name: 'ffmpeg', ok: false, detail: expect.stringContaining('ENOENT') });
      expect(r.checks.slice(1)).toEqual(SELF_TEST_CHECKS.slice(1).map((name) => ({ name, ok: false, detail: 'not run: an earlier check failed' })));
    } finally {
      if (saved === undefined) delete process.env.FFPROBE_PATH;
      else process.env.FFPROBE_PATH = saved;
    }
  });

  it('gives up when its time is up, stopping ffmpeg', async () => {
    const r = await runEpisodeMediaSelfTest({ timeoutMs: 1 });
    expect(r.ok).toBe(false);
    expect(r.checks[0]).toEqual({ name: 'ffmpeg', ok: false, detail: 'gave up after 0.001 s' });
    expect(r.ms).toBeLessThan(5_000);
  });
});
