import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CARTOON_RENDER_STYLE,
  encodeMouthLevels,
  PRESENTER_EXPRESSIONS,
  presenterMascotFilesIn,
  RENDER_SPEC_VERSION,
  type PresenterExpression,
  type RenderPresenterParams,
  type RenderSpec,
} from '@docengine/core';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIGURE_BOX, mascotBox, presenterTimeline } from './compositions/mascot-rig.ts';
import { presenterBlinks } from './compositions/presenter.tsx';
import { mouthLevels } from './mouth.ts';
import { renderStills, renderVideo } from './render.ts';

/**
 * The presenter on real tools: the mascot's vector set (brand/say-what/
 * mascot, linked into the render's public directory) through Remotion.
 *  - At rest, frame 0 draws the master exactly as the browser draws the
 *    file's own markup (codec noise aside).
 *  - At rest, every expression's face is its canonical file's, pixel for
 *    pixel up to anti-aliasing: a lossless still of each, against the file
 *    drawn by the same browser in the same place (SW-014: talking mouths are
 *    a temporary state; the art at rest is the approved art).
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

/** Narration-like loudness: syllables at 4.5 Hz from frame 8, every third one stressed, a short and a long pause. */
const speech = (frames: number) =>
  Array.from({ length: frames }, (_, f) => {
    if (f < 8 || (f >= 40 && f < 44) || (f >= 60 && f < 70) || f >= 86) return 0;
    const syllable = Math.max(0, Math.sin((2 * Math.PI * 4.5 * f) / 30));
    const stressed = Math.floor((4.5 * f) / 30) % 3 === 0;
    return (0.02 + (stressed ? 0.3 : 0.2) * syllable) ** 2;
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

/** Each expression's canonical file: the master draws the presenter (default) face, the head files the others. */
const canonicalFile = (e: PresenterExpression) => (e === 'default' ? 'mascot_front.svg' : `heads/head_${e}.svg`);

/** A page drawing `html` on the flat colour, screenshot by the test's browser at w×h. */
const browserShot = (html: string, name: string, w: number, h: number): string => {
  const page = join(dir, `${name}.html`);
  const shot = join(dir, `${name}.png`);
  writeFileSync(page, `<!doctype html><html><head><style>html,body{margin:0;background:${FLAT};overflow:hidden}</style></head><body>${html}</body></html>`);
  execFileSync(browserExecutable!, ['--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1', `--window-size=${w},${h}`, `--screenshot=${shot}`, `file://${page}`], { stdio: 'ignore' });
  return shot;
};

/**
 * A canonical file drawn where the rig draws the mascot: an <svg> with the
 * presenter's box and viewBox (master units), holding the file's own root
 * <svg>, unchanged but for its placement. The master fills the box; a head
 * file is placed so its shared head transform, translate(-20 -6) scale(0.64)
 * (SPEC §7), lands on master units: its 600-unit canvas at (31.25, 9.375),
 * 937.5 units square. `css` is added to the page (to isolate the props).
 */
const canonicalPage = (e: PresenterExpression, box: ReturnType<typeof mascotBox>, css = '') => {
  const place = e === 'default' ? 'x="0" y="0" width="1000" height="1400"' : 'x="31.25" y="9.375" width="937.5" height="937.5"';
  const file = readFileSync(join(MASCOT_DIR, canonicalFile(e)), 'utf8').replace(/<\?xml[^>]*\?>/, '').replace('<svg ', `<svg ${place} `);
  return `${css ? `<style>${css}</style>` : ''}<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1400" width="${box.width}" height="${box.height}" style="position:absolute;left:${box.left}px;top:${box.top}px;overflow:visible">${file}</svg>`;
};

/** A picture as raw RGB. */
const rgb = async (file: string) => sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });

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

  it.skipIf(!browserExecutable)('draws every expression at rest as its canonical file, pixel for pixel up to anti-aliasing', { timeout: 300_000 }, async () => {
    // One scene per expression, at rest (no mouth levels), each still taken at the scene's frame 0, where the
    // rig's idle motion is at its neutral phase (every angle zero, the breath 1: mascot-rig.test.ts). 1080p, so
    // the face is drawn at its production size.
    const [w, h] = [1920, 1080];
    const sceneMs = 200;
    const scenes = PRESENTER_EXPRESSIONS.map((expression, i) => ({
      id: `rest-${expression}`,
      shotKey: null,
      startMs: i * sceneMs,
      endMs: (i + 1) * sceneMs,
      transitionIn: 'cut' as const,
      transitionOut: 'cut' as const,
      template: 'presenter' as const,
      params: { ...atRest(), track: [{ fromMs: 0, expression, pose: 'front' as const }] },
    }));
    const spec: RenderSpec = { ...presenterSpec(sceneMs * scenes.length, atRest()), width: w, height: h, scenes };
    const stills = await renderStills(spec, { frames: scenes.map((_, i) => (i * sceneMs * 30) / 1000), outDir: join(dir, 'rest-stills'), publicDir: dir, browserExecutable });
    const box = mascotBox(w, h, 'left', 1);
    const px = (x: number, y: number) => [Math.floor(box.left + x * box.unit), Math.floor(box.top + y * box.unit)] as const;
    // The screen's outer box (master units, SPEC §3), where every face is drawn; for the default face the whole figure too.
    const [sx0, sy0] = px(282, 317);
    const [sx1, sy1] = px(780, 710);
    const [fx0, fy0] = px(FIGURE_BOX.x0, FIGURE_BOX.y0);
    const [fx1, fy1] = px(FIGURE_BOX.x1, FIGURE_BOX.y1);
    for (const [i, e] of PRESENTER_EXPRESSIONS.entries()) {
      const still = await rgb(stills[i]!);
      const ref = await rgb(browserShot(canonicalPage(e, box), `rest-${e}`, w, h));
      expect([still.info.width, still.info.height]).toEqual([w, h]);
      // The head files' props (chin-rest hand, magnifier, burst) are drawn outside #face and the rig does not draw them:
      // the file is drawn again with only its props, and their pixels (grown by 3 px for their anti-aliased edge) are left out.
      const props = e === 'default' ? null : await rgb(browserShot(canonicalPage(e, box, '#head > :not([id^="prop-"]) { display: none }'), `rest-${e}-props`, w, h));
      const flat = [0x3d, 0x6b, 0x80];
      const prop = new Uint8Array(w * h);
      if (props) {
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const k = (y * w + x) * 3;
            if (Math.abs(props.data[k]! - flat[0]!) + Math.abs(props.data[k + 1]! - flat[1]!) + Math.abs(props.data[k + 2]! - flat[2]!) === 0) continue;
            for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) if (y + dy >= 0 && y + dy < h && x + dx >= 0 && x + dx < w) prop[(y + dy) * w + x + dx] = 1;
          }
        }
      }
      const compare = (x0: number, y0: number, x1: number, y1: number) => {
        let pixels = 0;
        let differing = 0;
        let worst = 0;
        for (let y = y0; y < Math.min(h, y1); y++) {
          for (let x = x0; x < x1; x++) {
            if (prop[y * w + x]) continue;
            const k = (y * w + x) * 3;
            const d = Math.max(Math.abs(still.data[k]! - ref.data[k]!), Math.abs(still.data[k + 1]! - ref.data[k + 1]!), Math.abs(still.data[k + 2]! - ref.data[k + 2]!));
            pixels++;
            if (d > 0) differing++;
            worst = Math.max(worst, d);
          }
        }
        return { pixels, differing, worst };
      };
      // Anti-aliasing only: the rig draws the head untransformed at frame 0, a head file through its 0.64 head
      // transform undone by the placement, and the float rounding of that product moves a curve's edge by a few
      // hundredths of a pixel. Measured: the master's screen is identical; a head file's differs by at most 7/255 on
      // at most 175 of its 104,468 pixels (0.17%), and the master's whole figure by 7/255 on 0.23%. The bounds leave
      // room for that and nothing more: a drawing change (skeptical's flat line at rest, say) moves whole features by
      // about 240/255, ink against the white screen.
      const screen = compare(sx0, sy0, sx1, sy1);
      expect(screen.pixels, e).toBeGreaterThan(0.8 * (sx1 - sx0) * (sy1 - sy0));
      expect(screen.worst, `${e}: worst pixel in the screen`).toBeLessThanOrEqual(12);
      expect(screen.differing / screen.pixels, `${e}: pixels that differ in the screen`).toBeLessThan(0.005);
      if (e === 'default') {
        const figure = compare(fx0, fy0, fx1, fy1);
        expect(figure.worst, 'default: worst pixel of the figure').toBeLessThanOrEqual(12);
        expect(figure.differing / figure.pixels, 'default: pixels that differ in the figure').toBeLessThan(0.005);
      }
    }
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

  it('blinks where his spec asks for it, at the same uneven frames every time, and is drawn as before where it does not (HOST-4, KI-983)', { timeout: 180_000 }, async () => {
    const tl = (track: RenderPresenterParams['track'], frames = 1800) => presenterTimeline(track, new Uint8Array(0), frames, 30);
    const still = [{ fromMs: 0, expression: 'default', pose: 'front' }] as const;
    const at = presenterBlinks(tl([...still]));
    expect(presenterBlinks(tl([...still]))).toEqual(at);
    // A minute at rest: a blink every few seconds, no two gaps alike.
    const between = at.slice(1).map((f, i) => f - at[i]!);
    expect(at.length).toBeGreaterThan(10);
    expect(Math.min(...between)).toBeGreaterThan(60);
    expect(new Set(between).size).toBeGreaterThan(between.length / 2);
    // A change of face shuts his eyes itself: no blink close to it.
    const change = at[2]!;
    const turning = presenterBlinks(tl([...still, { fromMs: (change * 1000) / 30, expression: 'excited', pose: 'front' }]));
    expect(turning).toEqual(at.filter((f) => f !== change));

    const spec = (blink: boolean) => presenterSpec(3000, { ...atRest(), ...(blink ? { blink: true as const } : {}) });
    const shut = at[0]! + 1;
    const frames = [at[0]! - 5, shut, at[0]! + 10];
    const shoot = async (blink: boolean, outDir: string) => Promise.all((await renderStills(spec(blink), { frames, outDir: join(dir, outDir), publicDir: dir, browserExecutable })).map(async (f) => (await rgb(f)).data));
    const [open, blinking] = [await shoot(false, 'open'), await shoot(true, 'blinking')];
    const eyes = mascotBox(W, H, 'left', 1);
    const screen = { x0: Math.floor(eyes.left + 282 * eyes.unit), y0: Math.floor(eyes.top + 317 * eyes.unit), x1: Math.ceil(eyes.left + 780 * eyes.unit), y1: Math.ceil(eyes.top + 710 * eyes.unit) };
    // Before and after the blink the picture is the same to the pixel; on it, only his screen changes.
    expect([open[0]!.equals(blinking[0]!), open[2]!.equals(blinking[2]!)]).toEqual([true, true]);
    let [inside, outside] = [0, 0];
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const k = (y * W + x) * 3;
        if (open[1]![k] === blinking[1]![k] && open[1]![k + 1] === blinking[1]![k + 1] && open[1]![k + 2] === blinking[1]![k + 2]) continue;
        if (x >= screen.x0 && x < screen.x1 && y >= screen.y0 && y < screen.y1) inside++;
        else outside++;
      }
    }
    expect(inside).toBeGreaterThan(100);
    expect(outside).toBe(0);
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
