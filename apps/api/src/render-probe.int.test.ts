import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runRenderProbe } from './render-probe.ts';

/**
 * The render-speed probe on real tools: a 3-second probe (each render part 3 s at 1920×1080, two tabs as the other
 * render tests use) renders, mixes, assembles and detects, and every part comes back with numbers; its temp dir is
 * removed. Skipped where there is no Chrome Headless Shell, as the render tests are.
 */

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);
const SKIPPED = browserExecutable ? '' : ' (skipped: no Chrome Headless Shell here; set REMOTION_BROWSER_EXECUTABLE)';

let root = '';
afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

describe('the render probe', () => {
  it.skipIf(!browserExecutable)(`runs a 3-second probe and gets numbers for each part and the pilot${SKIPPED}`, { timeout: 600_000 }, async () => {
    root = await mkdtemp(join(tmpdir(), 'render-probe-int-'));
    const progress: string[] = [];
    const r = await runRenderProbe({ seconds: 3, stageConcurrency: 2, presenterConcurrency: 2, browserExecutable: browserExecutable!, tmpRoot: root, onProgress: (l) => progress.push(l) });

    expect(r.settings).toEqual({ width: 1920, height: 1080, fps: 30 });
    expect(r.machine.cpuCount).toBeGreaterThan(0);
    expect(r.parts.map((p) => p.name)).toEqual(['stage', 'presenter', 'ffmpeg']);
    for (const p of r.parts) {
      expect(p.wallSeconds, p.name).toBeGreaterThan(0);
      expect(p.framesPerSecond, p.name).toBeGreaterThan(0);
      expect(p.secondsPerVideoMinute, p.name).toBeCloseTo(p.wallSeconds / (p.videoSeconds / 60), 0);
      expect(p.peakRssMb, p.name).toBeGreaterThan(0);
      expect(p.cpuCount).toBe(r.machine.cpuCount);
    }
    const [stage, presenter, ffmpeg] = r.parts as [(typeof r.parts)[number], (typeof r.parts)[number], (typeof r.parts)[number]];
    expect(stage).toMatchObject({ videoSeconds: 3, frames: 90, concurrency: 2 });
    expect(presenter).toMatchObject({ videoSeconds: 3, frames: 90, concurrency: 2 });
    // Assembly's pass over both: Remotion's H.264 is the target stream, so both are stream-copied.
    expect(ffmpeg).toMatchObject({ videoSeconds: 6, frames: 180, concurrency: null });
    expect(Object.keys(ffmpeg.steps!)).toEqual(['normalise', 'join', 'masterLoudness', 'mux']);
    expect(ffmpeg.segments).toEqual([
      { name: 'stage', video: 'copy', reasons: [] },
      { name: 'presenter', video: 'copy', reasons: [] },
    ]);
    expect(r.extras.map((e) => e.name)).toEqual(['mix and mux', 'QA detectors']);
    for (const e of r.extras) expect(e.wallSeconds, e.name).toBeGreaterThan(0);
    expect(r.notes.filter((n) => !n.startsWith("The renderer's bundle"))).toEqual([]);

    const x = r.extrapolation;
    expect(x.summary).toMatch(/^a 5-minute story renders in about .+; the 3-story pilot with its frame in about .+$/);
    expect(x.rates).toMatchObject({ stage: stage.secondsPerVideoMinute, presenter: presenter.secondsPerVideoMinute, assembly: ffmpeg.secondsPerVideoMinute });
    expect(x.pilot.renderMinutes).toBeGreaterThan(x.story.renderMinutes * 3);
    expect(progress.at(-1)).toBe('done');
    // Nothing is left behind.
    expect(await readdir(root)).toEqual([]);
  });
});
