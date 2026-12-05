import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CARTOON_RENDER_STYLE, CONNECTIVE_BOUNDARY, RENDER_SPEC_VERSION, encodeMouthLevels, presenterMascotFilesIn, type RenderSpec } from '@docengine/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { probeVideo } from './mix.ts';
import { renderStills, renderVideo } from './render.ts';

/**
 * The clip template on real tools, as a cold open uses it: two pieces of one
 * story video (made with ffmpeg; each frame's brightness encodes its index)
 * under the connective boundary (§7.7). Each scene plays its own range from
 * its in point, frame-accurately, the first under a vignette and the
 * "COMING UP" lower third; the video fades in from black and dips to it.
 */

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);
const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
const W = 864;
const H = 486;
const SOURCE_FRAMES = 120;

let dir = '';

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'docengine-clip-int-'));
  // 4 s at 30 fps, flat frames whose brightness steps 23 levels a frame (wrapping at 220).
  execFileSync(ffmpeg, [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:r=30:d=4,geq=lum='16+mod(N*23\\,220)':cb=128:cr=128`,
    '-c:v', 'libx264', '-crf', '10', '-pix_fmt', 'yuv420p', '-an', join(dir, 'story.mp4'),
  ]);
});

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

const spec: RenderSpec = {
  version: RENDER_SPEC_VERSION,
  fps: 30,
  width: W,
  height: H,
  durationMs: 2500,
  transitionMs: 0,
  style: CARTOON_RENDER_STYLE,
  boundary: CONNECTIVE_BOUNDARY,
  scenes: [
    {
      id: 'clip-a',
      shotKey: null,
      startMs: 0,
      endMs: 1500,
      transitionIn: 'cut',
      transitionOut: 'cut',
      template: 'clip',
      params: { video: 'story.mp4', inMs: 1000, outMs: 2500, lowerThird: { kicker: 'COMING UP', title: 'The Tulip Crash' }, vignette: 0.7 },
    },
    { id: 'clip-b', shotKey: null, startMs: 1500, endMs: 2500, transitionIn: 'cut', transitionOut: 'cut', template: 'clip', params: { video: 'story.mp4', inMs: 0, outMs: 1000, vignette: 0 } },
  ],
};

/** Every frame of a video as 8-bit luma. */
const frames = (video: string) => {
  const raw = execFileSync(ffmpeg, ['-v', 'error', '-i', video, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 256 * 1024 * 1024 });
  return Array.from({ length: raw.length / (W * H) }, (_, i) => raw.subarray(i * W * H, (i + 1) * W * H));
};

/** Mean luma over a rectangle (px). */
const mean = (f: Uint8Array, x0: number, y0: number, x1: number, y1: number) => {
  let sum = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += f[y * W + x]!;
  return sum / ((x1 - x0) * (y1 - y0));
};

const centre = (f: Uint8Array) => mean(f, W / 2 - 40, H / 2 - 40, W / 2 + 40, H / 2 + 40);

describe('clip template render', () => {
  it('plays each range from its in point under the boundary, the vignette and the lower third', { timeout: 180_000 }, async () => {
    const out = join(dir, 'cold-open.mp4');
    const rendered = await renderVideo(spec, { outFile: out, publicDir: dir, browserExecutable, concurrency: 2 });
    expect(rendered).toMatchObject({ width: W, height: H, frames: 75 });
    expect((await probeVideo(out, { width: W, height: H, durationMs: 2500, audio: false })).check).toEqual({ ok: true, problems: [] });

    const source = frames(join(dir, 'story.mp4')).map(centre);
    expect(source).toHaveLength(SOURCE_FRAMES);
    const shown = frames(out);
    /**
     * Shows rendered frame k the source frame j? Its brightness is j's (a frame's neighbours are 23
     * levels away, the other scene's frame at least 30) and nearer to j's than to any neighbour's.
     */
    const shows = (k: number, j: number) => {
      const v = centre(shown[k]!);
      const near = [-3, -2, -1, 1, 2, 3].map((d) => source[j + d]).filter((s): s is number => s !== undefined);
      return Math.abs(v - source[j]!) < 8 && near.every((s) => Math.abs(v - source[j]!) < Math.abs(v - s));
    };
    // Scene a plays the story from 1.0 s, scene b from its start: frame-accurate.
    for (const k of [10, 20, 30, 44]) expect(shows(k, 30 + k), `frame ${k} shows source frame ${30 + k}`).toBe(true);
    for (const k of [45, 50, 60]) expect(shows(k, k - 45), `frame ${k} shows source frame ${k - 45}`).toBe(true);

    // The boundary: black at the first and last frames, full picture 6 frames in.
    expect(mean(shown[0]!, 0, 0, W, H)).toBeLessThan(3);
    expect(mean(shown[74]!, 0, 0, W, H)).toBeLessThan(3);
    expect(Math.abs(centre(shown[6]!) - source[36]!)).toBeLessThan(6);

    // Frames 15 (scene a) and 60 (scene b) show bright source frames. The vignette darkens scene a's corners, not scene b's.
    const corner = (f: Uint8Array) => mean(f, W - 60, 0, W, 60);
    expect(corner(shown[15]!) / centre(shown[15]!)).toBeLessThan(0.75);
    expect(corner(shown[60]!) / centre(shown[60]!)).toBeGreaterThan(0.95);

    // The lower third: a near-black bar with yellow lettering at the bottom left of scene a, gone in scene b.
    const share = (f: Uint8Array, test: (v: number) => boolean) => {
      let n = 0;
      for (let y = H - 90; y < H - 50; y++) for (let x = 20; x < 200; x++) if (test(f[y * W + x]!)) n++;
      return n / (40 * 180);
    };
    expect(share(shown[15]!, (v) => v < 30)).toBeGreaterThan(0.4);
    expect(share(shown[15]!, (v) => v > 150)).toBeGreaterThan(0.05);
    expect(share(shown[60]!, (v) => v < 30)).toBe(0);
  });
});

describe('clip template with the narrator (SW-024)', () => {
  it("hangs the lower third from the right when the spec has the narrator, and from the left without him", { timeout: 180_000 }, async () => {
    // The narrator with no window: nothing of him is drawn (his files are not needed), but the spec has him.
    const narrated: RenderSpec = {
      ...spec,
      narrator: {
        files: presenterMascotFilesIn('mascot'),
        height: 0.42,
        windows: [],
        track: [{ fromMs: 0, expression: 'default', pose: 'presenting' }],
        mouth: { levels: encodeMouthLevels(new Uint8Array(75).fill(3)) },
      },
    };
    const [plain] = await renderStills(spec, { frames: [15], outDir: join(dir, 'plain'), publicDir: dir, browserExecutable });
    const [right] = await renderStills(narrated, { frames: [15], outDir: join(dir, 'narrated'), publicDir: dir, browserExecutable });
    const gray = (png: string) => execFileSync(ffmpeg, ['-v', 'error', '-i', png, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 64 * 1024 * 1024 });
    /** The share of a strip at the lower third's height (x0..x1 px) that is the bar's near-black. */
    const bar = (f: Uint8Array, x0: number, x1: number) => {
      let n = 0;
      for (let y = H - 90; y < H - 50; y++) for (let x = x0; x < x1; x++) if (f[y * W + x]! < 30) n++;
      return n / (40 * (x1 - x0));
    };
    const a = gray(plain!);
    const b = gray(right!);
    // Without him: the bar at the bottom left, nothing at the bottom right.
    expect(bar(a, 20, 200)).toBeGreaterThan(0.4);
    expect(bar(a, W - 200, W - 20)).toBeLessThan(0.05);
    // With him: the bar at the bottom right, his corner clear of it.
    expect(bar(b, W - 200, W - 20)).toBeGreaterThan(0.4);
    expect(bar(b, 20, 200)).toBeLessThan(0.05);
  });
});
