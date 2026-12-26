import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CAPTION_LOOK_CUE_STYLE, captionBlock, CARTOON_RENDER_STYLE, type CaptionLook, RENDER_SPEC_VERSION, type RenderCaptions, type RenderSpec } from '@docengine/core';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { burnCaptionsArgs, captionFontsDir, captionLookAss } from './caption-burn.ts';
import { buildCaptionCues } from './compositions/captions.ts';
import { renderStills } from './render.ts';

/**
 * The caption look drawn twice on real tools (CAPS-1, SW-041): by the renderer (a story's own render) and by libass
 * over the same picture without captions (an episode's burn, through the same `subtitles` filter burnCaptionsArgs
 * gives FFmpeg, with the vendored static ExtraBold instance). At 1080p, on the same frames of the same cues:
 *  - where neither draws a cue, neither changes a pixel;
 *  - where both do, the ink lies in the look's block (captionBlock) and the two inks' boxes agree to 3 px a side;
 *  - the spoken colour covers the same area (2%) and turns on a word on the same frame in both (the karaoke);
 *  - most of the ink is the same colour (the two rasterisers' edges differ, the glyphs do not).
 * The look is Say What?'s (the channel module is not a dependency of the renderer: the numbers are copied).
 */

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);
const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
const W = 1920;
const H = 1080;
const FPS = 30;

const LOOK: CaptionLook = {
  font: 'Montserrat ExtraBold',
  size: 0.086,
  lineHeight: 1.12,
  outline: 0.09,
  shadow: 0.07,
  colours: { text: '#FFFFFF', spoken: '#FFD700', outline: '#0B0B0E', shadow: '#0B0B0E' },
  maxLines: 2,
  lineChars: 17,
  band: { x0: 0.25, x1: 0.75, baseline: 0.89 },
};

/** Three sentences, a word every 330 ms from 0.6 s: three cues, the second and third on two lines. */
const TEXT = 'The records? So what did the records say? Nobody in Haarlem wrote it down.';
const WORDS = TEXT.split(' ').map((text, i) => ({ text, startMs: 600 + i * 330, endMs: 600 + i * 330 + 290 }));

/**
 * The frames looked at: before the first word (no cue); "So what did" spoken of the second cue; "Nobody in" of the
 * third; the frame before "Haarlem" (3.9 s, frame 117) and its own.
 */
const F = { none: 5, second: 60, third: 112, before: 116, on: 117 } as const;
const FRAMES = [F.none, F.second, F.third, F.before, F.on];

const spec = (captions: RenderCaptions | undefined): RenderSpec => ({
  version: RENDER_SPEC_VERSION,
  fps: FPS,
  width: W,
  height: H,
  durationMs: 6000,
  transitionMs: 0,
  style: CARTOON_RENDER_STYLE,
  scenes: [
    {
      id: 'story',
      shotKey: 'SH001',
      startMs: 0,
      endMs: 6000,
      transitionIn: 'cut',
      transitionOut: 'cut',
      template: 'stage',
      params: {
        set: { colour: '#7fb4d8', pattern: 'none' },
        actors: [],
        props: [],
        pops: [],
        shapes: [],
        camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' }] },
        effects: [],
      },
    },
  ],
  ...(captions ? { captions } : {}),
});

interface Picture {
  data: Buffer;
  width: number;
  height: number;
}

const load = async (file: string): Promise<Picture> => {
  const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
};

let dir = '';
const clean = new Map<number, Picture>();
const drawn = new Map<number, Picture>();
const burned = new Map<number, Picture>();

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'docengine-caption-burn-int-'));
  if (!browserExecutable) return;
  const frame = (f: number) => `frame-${String(f).padStart(5, '0')}.png`;
  await renderStills(spec(undefined), { frames: FRAMES, outDir: join(dir, 'clean'), publicDir: dir, browserExecutable });
  await renderStills(spec({ style: CAPTION_LOOK_CUE_STYLE, words: WORDS, look: LOOK }), { frames: FRAMES, outDir: join(dir, 'drawn'), publicDir: dir, browserExecutable });
  const ass = join(dir, 'captions.ass');
  await writeFile(ass, captionLookAss(buildCaptionCues(WORDS, CAPTION_LOOK_CUE_STYLE, [], { look: LOOK }), LOOK, { width: W, height: H, fps: FPS }));
  // The burn's own filter (burnCaptionsArgs' -vf), over each clean still held as a 30 fps video, the frame taken losslessly.
  const args = burnCaptionsArgs('in', ass, captionFontsDir(), 'out.ts');
  const vf = args[args.indexOf('-vf') + 1]!;
  for (const f of FRAMES) {
    clean.set(f, await load(join(dir, 'clean', frame(f))));
    drawn.set(f, await load(join(dir, 'drawn', frame(f))));
    const out = join(dir, `burned-${f}.png`);
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-loop', '1', '-framerate', String(FPS), '-i', join(dir, 'clean', frame(f)), '-t', String((f + 2) / FPS), '-vf', `${vf},select=eq(n\\,${f})`, '-fps_mode', 'passthrough', '-frames:v', '1', out]);
    burned.set(f, await load(out));
  }
}, 600_000);

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

/** The pixels a picture changes from its clean frame (a summed RGB difference over 40): their count and box (x1/y1 exclusive). */
const ink = (p: Picture, base: Picture) => {
  let n = 0;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < p.height; y++) {
    for (let x = 0; x < p.width; x++) {
      const k = (y * p.width + x) * 3;
      if (Math.abs(p.data[k]! - base.data[k]!) + Math.abs(p.data[k + 1]! - base.data[k + 1]!) + Math.abs(p.data[k + 2]! - base.data[k + 2]!) <= 40) continue;
      n++;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + 1);
      y1 = Math.max(y1, y + 1);
    }
  }
  return { n, x0, y0, x1, y1 };
};

/** Pixels of the spoken colour (#FFD700, with a little room for the edge of a glyph). */
const yellow = (p: Picture) => {
  let n = 0;
  for (let k = 0; k < p.data.length; k += 3) if (p.data[k]! > 230 && p.data[k + 1]! > 190 && p.data[k + 1]! < 230 && p.data[k + 2]! < 60) n++;
  return n;
};

/** The share of ink pixels (either picture's) whose colours agree (a summed RGB difference of at most 60). */
const agreement = (a: Picture, b: Picture, base: Picture) => {
  let any = 0;
  let same = 0;
  for (let k = 0; k < a.data.length; k += 3) {
    const da = Math.abs(a.data[k]! - base.data[k]!) + Math.abs(a.data[k + 1]! - base.data[k + 1]!) + Math.abs(a.data[k + 2]! - base.data[k + 2]!);
    const db = Math.abs(b.data[k]! - base.data[k]!) + Math.abs(b.data[k + 1]! - base.data[k + 1]!) + Math.abs(b.data[k + 2]! - base.data[k + 2]!);
    if (da <= 40 && db <= 40) continue;
    any++;
    if (Math.abs(a.data[k]! - b.data[k]!) + Math.abs(a.data[k + 1]! - b.data[k + 1]!) + Math.abs(a.data[k + 2]! - b.data[k + 2]!) <= 60) same++;
  }
  return any ? same / any : 1;
};

describe('the caption look, drawn by the renderer and burned by libass (1080p)', () => {
  it.skipIf(!browserExecutable)('changes no pixel where no cue is on screen', () => {
    expect(ink(drawn.get(F.none)!, clean.get(F.none)!).n).toBe(0);
    expect(ink(burned.get(F.none)!, clean.get(F.none)!).n).toBe(0);
  });

  it.skipIf(!browserExecutable)('puts the same lines in the same place, inside the look’s block', () => {
    const block = captionBlock(LOOK);
    for (const f of [F.second, F.third, F.before, F.on]) {
      const a = ink(drawn.get(f)!, clean.get(f)!);
      const b = ink(burned.get(f)!, clean.get(f)!);
      expect(a.n, `frame ${f}: the renderer draws the cue`).toBeGreaterThan(5000);
      expect(b.n, `frame ${f}: libass draws the cue`).toBeGreaterThan(5000);
      for (const side of ['x0', 'y0', 'x1', 'y1'] as const) expect(Math.abs(a[side] - b[side]), `frame ${f}: ${side} ${a[side]} against ${b[side]}`).toBeLessThanOrEqual(3);
      for (const p of [a, b]) {
        expect(p.x0, `frame ${f}: left of the band`).toBeGreaterThanOrEqual(Math.floor(block.x0 * W) - 3);
        expect(p.x1, `frame ${f}: right of the band`).toBeLessThanOrEqual(Math.ceil(block.x1 * W) + 3);
        expect(p.y0, `frame ${f}: above the block`).toBeGreaterThanOrEqual(Math.floor(block.y0 * H) - 3);
        expect(p.y1, `frame ${f}: below the block`).toBeLessThanOrEqual(Math.ceil(block.y1 * H) + 3);
      }
      // Both cues are on two lines: more than one line's height of ink.
      expect(a.y1 - a.y0, `frame ${f}: two lines`).toBeGreaterThan(LOOK.lineHeight * LOOK.size * H);
      expect(agreement(drawn.get(f)!, burned.get(f)!, clean.get(f)!), `frame ${f}: the inks' colours agree`).toBeGreaterThan(0.8);
    }
  });

  it.skipIf(!browserExecutable)('turns the spoken words yellow over the same area, a word on the same frame', () => {
    for (const f of [F.second, F.third, F.before, F.on]) {
      const a = yellow(drawn.get(f)!);
      const b = yellow(burned.get(f)!);
      expect(a, `frame ${f}: words spoken`).toBeGreaterThan(2000);
      expect(Math.abs(a - b) / a, `frame ${f}: ${a} yellow pixels against ${b}`).toBeLessThanOrEqual(0.02);
    }
    // "Haarlem" turns on frame 117 in both, not before.
    for (const p of [drawn, burned]) expect(yellow(p.get(F.on)!)).toBeGreaterThan(yellow(p.get(F.before)!) * 1.3);
  });
});
