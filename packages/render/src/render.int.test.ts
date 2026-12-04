import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_RENDER_STYLE, RENDER_SPEC_VERSION, type RenderSpec } from '@docengine/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { countFrames } from './episode/normalise.ts';
import { mixAudio, muxVideo, probeVideo } from './mix.ts';
import { renderVideo } from './render.ts';

/**
 * End to end on real tools: a 2-second 640×360 spec (a painting with a depth
 * map cross-fading into a title card, captions) → Remotion render → ffmpeg
 * mix (voice + ducked bed) → mux → ffprobe check; and a stretch of its frames
 * rendered on its own (frameRange). Assets are made with ffmpeg.
 * Chrome: env REMOTION_BROWSER_EXECUTABLE, else the image's headless shell,
 * else Remotion downloads its own.
 */

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);
const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';

let dir = '';

const lavfi = (source: string, out: string, extra: string[] = []) => execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', source, ...extra, out]);

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'docengine-render-int-'));
  lavfi('testsrc2=size=640x360:rate=1', join(dir, 'art-image.png'), ['-frames:v', '1']);
  lavfi("nullsrc=size=640x360,geq=lum='255*Y/H':cb=128:cr=128,format=gray", join(dir, 'art-depth.png'), ['-frames:v', '1']);
  // "Speech": a tone in syllable-like bursts; the bed: a low chord, shorter than the video so it loops.
  lavfi("sine=frequency=220:duration=2,volume='0.2+0.8*gt(sin(2*PI*3*t),0)':eval=frame", join(dir, 'narration.wav'));
  lavfi('sine=frequency=110:duration=1.5', join(dir, 'music.wav'));
});

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

const spec: RenderSpec = {
  version: RENDER_SPEC_VERSION,
  fps: 30,
  width: 640,
  height: 360,
  durationMs: 2000,
  transitionMs: 300,
  style: DEFAULT_RENDER_STYLE,
  scenes: [
    {
      id: 'painting',
      shotKey: 'SH001',
      startMs: 0,
      endMs: 1200,
      transitionIn: 'dip',
      transitionOut: 'fade',
      template: 'painted',
      params: {
        image: 'art-image.png',
        depth: 'art-depth.png',
        camera: { from: { x: -0.02, y: 0, zoom: 1.05 }, to: { x: 0.02, y: 0, zoom: 1.1 }, focus: 0.4, easing: 'inOut' },
        effects: [
          { kind: 'candle', intensity: 0.6, position: { x: 0.5, y: 0.4 } },
          { kind: 'dust', intensity: 0.5 },
        ],
        label: 'Illustration',
      },
    },
    { id: 'title', shotKey: null, startMs: 900, endMs: 2000, transitionIn: 'fade', transitionOut: 'dip', template: 'motion', params: { kind: 'title', text: 'Test title', subtitle: 'Subtitle' } },
  ],
  captions: {
    style: 'subtitle',
    words: [
      { text: 'A', startMs: 100, endMs: 300 },
      { text: 'short', startMs: 300, endMs: 700 },
      { text: 'test.', startMs: 700, endMs: 1100 },
    ],
  },
  audio: { narration: 'narration.wav' },
};

describe('render → mix → mux → probe', () => {
  it('produces a checked MP4 at the target loudness', { timeout: 300_000 }, async () => {
    const progress: number[] = [];
    const video = join(dir, 'silent.mp4');
    const rendered = await renderVideo(spec, { outFile: video, publicDir: dir, browserExecutable, concurrency: 2, onProgress: (p) => progress.push(p.progress) });
    expect(rendered).toMatchObject({ outFile: video, width: 640, height: 360, frames: 60 });
    expect(rendered.framesPerSecond).toBeGreaterThan(0);
    expect(progress.at(-1)).toBe(1);
    // The painting is on screen (testsrc2 spans the luma range), not a black or flat frame.
    const stats = spawnSync(ffmpeg, ['-v', 'info', '-ss', '0.5', '-i', video, '-frames:v', '1', '-vf', 'signalstats,metadata=print', '-f', 'null', '-']).stderr.toString();
    const luma = (k: string) => Number(new RegExp(`signalstats\\.${k}=(\\d+)`).exec(stats)?.[1]);
    expect(luma('YMAX') - luma('YMIN')).toBeGreaterThan(120);
    const silent = await probeVideo(video, { width: 640, height: 360, durationMs: 2000, audio: false });
    expect(silent).toMatchObject({ videoCodec: 'h264', pixFmt: 'yuv420p', fps: 30, hasAudio: false });

    const audio = join(dir, 'mix.m4a');
    const mix = await mixAudio({ narration: join(dir, 'narration.wav'), music: { file: join(dir, 'music.wav'), gainDb: -14 }, out: audio, durationMs: spec.durationMs });
    expect(Math.abs(mix.loudness.integratedLufs - -14)).toBeLessThanOrEqual(0.5);
    expect(mix.loudness.truePeakDb).toBeLessThanOrEqual(-0.9);

    const final = join(dir, 'final.mp4');
    await muxVideo(video, audio, final);
    const probe = await probeVideo(final, { width: 640, height: 360, durationMs: spec.durationMs });
    expect(probe.check).toEqual({ ok: true, problems: [] });
    expect(probe).toMatchObject({ sar: '1:1', hasAudio: true, audioCodec: 'aac', sampleRate: 48000 });
  });

  it('renders a stretch of the frames on its own, each as the whole render draws it', { timeout: 300_000 }, async () => {
    const [a, b] = [24, 41];
    const range = join(dir, 'range.mp4');
    const whole = join(dir, 'whole.mp4');
    const progress: number[] = [];
    const rendered = await renderVideo(spec, { outFile: range, publicDir: dir, browserExecutable, concurrency: 2, frameRange: [a, b], onProgress: (p) => progress.push(p.totalFrames) });
    expect(rendered).toMatchObject({ width: 640, height: 360, frames: b - a + 1 });
    expect(new Set(progress)).toEqual(new Set([b - a + 1]));
    expect(await countFrames(range)).toBe(b - a + 1);
    const probe = await probeVideo(range, { width: 640, height: 360, durationMs: ((b - a + 1) * 1000) / 30, audio: false });
    expect(probe.check).toEqual({ ok: true, problems: [] });

    // Frame k of the stretch is frame a + k of the whole render, up to the codec's loss (each file has its own
    // keyframes). The stretch crosses the cut from the painting to the title card (frames 27–36), where neighbouring
    // frames differ by far more than that loss, so an off-by-one start would show.
    await renderVideo(spec, { outFile: whole, publicDir: dir, browserExecutable, concurrency: 2 });
    const frames = (file: string) => {
      const raw = execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 64 * 1024 * 1024 });
      const size = 640 * 360;
      return Array.from({ length: raw.length / size }, (_, i) => raw.subarray(i * size, (i + 1) * size));
    };
    const meanDiff = (x: Buffer, y: Buffer) => x.reduce((sum, v, i) => sum + Math.abs(v - y[i]!), 0) / x.length;
    const [part, all] = [frames(range), frames(whole)];
    expect(part).toHaveLength(b - a + 1);
    for (const [k, f] of part.entries()) expect(meanDiff(f, all[a + k]!), `frame ${a + k}`).toBeLessThan(1.5);
    const mid = 32 - a;
    expect(meanDiff(part[mid]!, all[a + mid - 1]!)).toBeGreaterThan(3);
    expect(meanDiff(part[mid]!, all[a + mid + 1]!)).toBeGreaterThan(3);
  });
});
