import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CARTOON_RENDER_STYLE, encodeMouthLevels, presenterMascotFilesIn, RENDER_SPEC_VERSION, type RenderPresenterParams, type RenderSpec } from '@docengine/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIGURE_BOX, mascotBox } from './compositions/mascot-rig.ts';
import { mouthLevels } from './mouth.ts';
import { renderVideo } from './render.ts';

/**
 * The presenter on real tools: the mascot's vector set (brand/say-what/
 * mascot, linked into the render's public directory) through Remotion.
 *  - At rest, frame 0 draws the master exactly as the browser draws the
 *    file's own markup (codec noise aside).
 *  - A 3-second scene (pose dissolves, face cross-fades, talking mouths, the
 *    lower third) matches its golden stills within tolerance. The stills are
 *    test/golden/presenter-f<frame>.png at half size; UPDATE_GOLDEN=1 rewrites
 *    them after an intended change of the look.
 *  - A file of the set that is not a pure vector drawing fails the render.
 * 864×486 is the int-test size: 480p has no exact 16:9 size with even sides.
 */

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);
const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
const W = 864;
const H = 486;
const MASCOT_DIR = fileURLToPath(new URL('../../../brand/say-what/mascot', import.meta.url));
const GOLDEN_DIR = fileURLToPath(new URL('../test/golden', import.meta.url));
const GOLDEN_FRAMES = [12, 44, 74] as const;
const UPDATE_GOLDEN = process.env.UPDATE_GOLDEN === '1';
const FLAT = '#3d6b80';

let dir = '';

/** An illustrated-looking test set: sky, hills, a sun and a house, outlined. */
const SET_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080" width="1920" height="1080">
<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3b6f9e"/><stop offset="1" stop-color="#9cc3d9"/></linearGradient></defs>
<rect width="1920" height="1080" fill="url(#sky)"/>
<circle cx="1550" cy="230" r="110" fill="#f4c542" stroke="#1a1410" stroke-width="10"/>
<path d="M0 760 Q300 600 640 720 T1300 700 T1920 690 V1080 H0 Z" fill="#5f8f4e" stroke="#1a1410" stroke-width="10" stroke-linejoin="round"/>
<path d="M0 880 Q500 800 1000 880 T1920 860 V1080 H0 Z" fill="#4a7a3c" stroke="#1a1410" stroke-width="10" stroke-linejoin="round"/>
<rect x="1180" y="560" width="300" height="230" fill="#d9b48a" stroke="#1a1410" stroke-width="10"/>
<path d="M1150 570 L1330 430 L1510 570 Z" fill="#b5532f" stroke="#1a1410" stroke-width="10" stroke-linejoin="round"/>
<rect x="1300" y="660" width="70" height="130" fill="#6e4527" stroke="#1a1410" stroke-width="8"/>
</svg>`;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'docengine-presenter-int-'));
  // The vector set is served in place through a linked folder (the server refuses a file that is itself a link).
  await symlink(MASCOT_DIR, join(dir, 'mascot'));
  await writeFile(join(dir, 'set.svg'), SET_SVG);
  await writeFile(join(dir, 'flat.svg'), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 9" width="1920" height="1080"><rect width="16" height="9" fill="${FLAT}"/></svg>`);
  // Rasters where the set expects vectors: a PNG, a PNG named .svg, an SVG wrapping a raster.
  await mkdir(join(dir, 'bad'));
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=100x140:rate=1', '-frames:v', '1', join(dir, 'bad', 'master.png')]);
  await writeFile(join(dir, 'bad', 'disguised.svg'), readFileSync(join(dir, 'bad', 'master.png')));
  const pose = readFileSync(join(MASCOT_DIR, 'poses', 'pose_presenting.svg'), 'utf8');
  await writeFile(join(dir, 'bad', 'pose_presenting.svg'), pose.replace('<g id="character">', '<image href="master.png" x="0" y="0" width="1000" height="1400"/><g id="character">'));
});

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

const presenterSpec = (durationMs: number, params: RenderPresenterParams): RenderSpec => ({
  version: RENDER_SPEC_VERSION,
  fps: 30,
  width: W,
  height: H,
  durationMs,
  transitionMs: 0,
  style: CARTOON_RENDER_STYLE,
  scenes: [{ id: 'presenter', shotKey: null, startMs: 0, endMs: durationMs, transitionIn: 'cut', transitionOut: 'cut', template: 'presenter', params }],
});

const atRest = (mascot = presenterMascotFilesIn('mascot')): RenderPresenterParams => ({
  backdrop: { image: 'flat.svg', darken: 0, blurPx: 0 },
  placement: 'left',
  scale: 1,
  mascot,
  track: [{ fromMs: 0, expression: 'default', pose: 'front' }],
  mouth: { fps: 30, levels: '' },
});

/** Narration-like loudness: syllables at 4.5 Hz from frame 8, a short and a long pause. */
const speech = (frames: number) =>
  Array.from({ length: frames }, (_, f) => {
    if (f < 8 || (f >= 40 && f < 44) || (f >= 60 && f < 70) || f >= 86) return 0;
    const syllable = Math.max(0, Math.sin((2 * Math.PI * 4.5 * f) / 30));
    return (0.02 + 0.2 * syllable) ** 2;
  });

const scene3s = (): RenderPresenterParams => ({
  backdrop: { image: 'set.svg', darken: 0.1, blurPx: 4 },
  placement: 'right',
  scale: 0.9,
  mascot: presenterMascotFilesIn('mascot'),
  track: [
    { fromMs: 0, expression: 'default', pose: 'front' },
    { fromMs: 900, expression: 'excited', pose: 'presenting' },
    { fromMs: 1900, expression: 'thinking', pose: 'reading_question' },
  ],
  mouth: { fps: 30, levels: encodeMouthLevels(mouthLevels({ energies: speech(90), blockMs: 1000 / 30 }, 90)) },
  lowerThird: { kicker: 'Story 3 of 5', title: 'The Tulip Crash', fromMs: 600, toMs: 2700 },
});

const render = (spec: RenderSpec, name: string) => renderVideo(spec, { outFile: join(dir, name), publicDir: dir, browserExecutable, concurrency: 2 });

type PixelFormat = 'rgb24' | 'gray';
const CHANNELS: Record<PixelFormat, number> = { rgb24: 3, gray: 1 };

/** One frame of a video as raw pixels at w×h (area-averaged when smaller). */
const grab = (video: string, frame: number, w = W, h = H, fmt: PixelFormat = 'rgb24') =>
  execFileSync(ffmpeg, ['-v', 'error', '-i', video, '-vf', `select=eq(n\\,${frame}),scale=${w}:${h}:flags=area`, '-fps_mode', 'passthrough', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', fmt, '-'], {
    maxBuffer: 64 * 1024 * 1024,
  });

/** A picture file as raw pixels at w×h. */
const decode = (file: string, w: number, h: number, fmt: PixelFormat = 'rgb24') =>
  execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-vf', `scale=${w}:${h}:flags=area`, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', fmt, '-'], { maxBuffer: 64 * 1024 * 1024 });

/** How two pictures (w wide) differ over a region: the mean absolute difference and the worst 8×8 block's mean (0..255). */
const difference = (a: Buffer, b: Buffer, w: number, region: { x0: number; y0: number; x1: number; y1: number }, fmt: PixelFormat = 'rgb24') => {
  const c = CHANNELS[fmt];
  const d = (x: number, y: number) => {
    let sum = 0;
    for (let k = 0, i = (y * w + x) * c; k < c; k++, i++) sum += Math.abs(a[i]! - b[i]!);
    return sum / c;
  };
  let sum = 0;
  let n = 0;
  let worst = 0;
  for (let by = region.y0; by + 8 <= region.y1; by += 8) {
    for (let bx = region.x0; bx + 8 <= region.x1; bx += 8) {
      let block = 0;
      for (let y = by; y < by + 8; y++) for (let x = bx; x < bx + 8; x++) block += d(x, y);
      sum += block;
      n += 64;
      worst = Math.max(worst, block / 64);
    }
  }
  return { mean: sum / n, worstBlock: worst };
};

describe('presenter template render', () => {
  it.skipIf(!browserExecutable)('draws the master at rest exactly as the browser draws the file', { timeout: 120_000 }, async () => {
    const video = join(dir, 'rest.mp4');
    await render(presenterSpec(200, atRest()), 'rest.mp4');
    // The same browser draws the master's own markup, inline, in the same box on the same colour.
    const box = mascotBox(W, H, 'left', 1);
    const markup = readFileSync(join(MASCOT_DIR, 'mascot_front.svg'), 'utf8')
      .replace(/<\?xml[^>]*\?>/, '')
      .replace('<svg ', `<svg width="${box.width}" height="${box.height}" style="position:absolute;left:${box.left}px;top:${box.top}px;overflow:visible" `);
    await writeFile(join(dir, 'reference.html'), `<!doctype html><html><head><style>html,body{margin:0;background:${FLAT};overflow:hidden}</style></head><body>${markup}</body></html>`);
    execFileSync(browserExecutable!, ['--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', `--window-size=${W},${H}`, `--screenshot=${join(dir, 'reference.png')}`, `file://${join(dir, 'reference.html')}`], { stdio: 'ignore' });
    // Compared in luma at half size (area-averaged): the video's chroma subsampling shifts saturated colours at
    // every ink edge, and its compression adds noise, where a drawing error (a missing or misplaced part, a wrong
    // fill or mouth) moves whole blocks.
    const half = { w: W / 2, h: H / 2 };
    const figure = {
      x0: Math.floor((box.left + FIGURE_BOX.x0 * box.unit) / 2),
      y0: Math.floor((box.top + FIGURE_BOX.y0 * box.unit) / 2),
      x1: Math.ceil((box.left + FIGURE_BOX.x1 * box.unit) / 2),
      y1: Math.min(half.h, Math.ceil((box.top + FIGURE_BOX.y1 * box.unit) / 2)),
    };
    const diff = difference(grab(video, 0, half.w, half.h, 'gray'), decode(join(dir, 'reference.png'), half.w, half.h, 'gray'), half.w, figure, 'gray');
    expect(diff.mean).toBeLessThan(3.5);
    expect(diff.worstBlock).toBeLessThan(16);
  });

  it('acts out its track and matches the golden stills', { timeout: 180_000 }, async () => {
    const video = join(dir, 'presenter.mp4');
    const rendered = await render(presenterSpec(3000, scene3s()), 'presenter.mp4');
    expect(rendered).toMatchObject({ width: W, height: H, frames: 90 });

    const half = { w: W / 2, h: H / 2 };
    const whole = { x0: 0, y0: 0, x1: half.w, y1: half.h };
    for (const f of GOLDEN_FRAMES) {
      const golden = join(GOLDEN_DIR, `presenter-f${String(f).padStart(3, '0')}.png`);
      if (UPDATE_GOLDEN) {
        await mkdir(GOLDEN_DIR, { recursive: true });
        execFileSync(ffmpeg, ['-v', 'error', '-y', '-i', video, '-vf', `select=eq(n\\,${f}),scale=${half.w}:${half.h}:flags=area`, '-fps_mode', 'passthrough', '-frames:v', '1', golden]);
      }
      expect(existsSync(golden), `${golden} is missing: run with UPDATE_GOLDEN=1 to make it`).toBe(true);
      const diff = difference(grab(video, f, half.w, half.h), decode(golden, half.w, half.h), half.w, whole);
      expect(diff.mean, `frame ${f}`).toBeLessThan(1.5);
      expect(diff.worstBlock, `frame ${f}`).toBeLessThan(10);
    }

    // The figure moves on its own between the stills (breathing, sway, the mouth), the backdrop does not.
    const box = mascotBox(W, H, 'right', 0.9);
    const figure = { x0: Math.floor(box.left + FIGURE_BOX.x0 * box.unit), y0: Math.floor(box.top + FIGURE_BOX.y0 * box.unit), x1: Math.ceil(box.left + FIGURE_BOX.x1 * box.unit), y1: H };
    const a = grab(video, 20);
    const b = grab(video, 24);
    expect(difference(a, b, W, figure).mean).toBeGreaterThan(0.3);
    expect(difference(a, b, W, { x0: W - 120, y0: 0, x1: W, y1: 80 }).mean).toBeLessThan(1);
  });

  it('never draws the mascot from anything but its vector set', { timeout: 120_000 }, async () => {
    const files = presenterMascotFilesIn('mascot');
    // A raster is refused before it is fetched (no request, so no 404 for a file that is not there).
    await expect(render(presenterSpec(200, atRest({ ...files, master: 'bad/missing.png' })), 'refused-1.mp4')).rejects.toThrow(/"bad\/missing\.png"\) is not an SVG file/);
    // A raster named .svg, and an SVG that wraps a raster, are refused once read.
    await expect(render(presenterSpec(200, atRest({ ...files, master: 'bad/disguised.svg' })), 'refused-2.mp4')).rejects.toThrow(/The mascot master is not an SVG file/);
    await expect(render(presenterSpec(200, atRest({ ...files, poses: { ...files.poses, presenting: 'bad/pose_presenting.svg' } })), 'refused-3.mp4')).rejects.toThrow(
      /The pose "presenting" is not a pure vector drawing: it contains <image>/,
    );
  });
});
