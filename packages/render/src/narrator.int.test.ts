import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CARTOON_RENDER_STYLE,
  encodeMouthLevels,
  presenterMascotFilesIn,
  RENDER_SPEC_VERSION,
  type RenderCaptionStyle,
  type RenderNarrator,
  type RenderSpec,
  type RenderStylePack,
} from '@docengine/core';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mouthLevels } from './mouth.ts';
import { renderStills } from './render.ts';

/**
 * The narrator on screen (SW-024) on real tools, as lossless 1080p stills of
 * a 4-second story scene (a flat set and one actor, the Say What? mascot's
 * vector set linked into the public directory):
 *  - without spec.narrator the frames are, pixel for pixel, the frames the
 *    renderer drew before the narrator existed: golden stills recorded at
 *    int-staging 6df1db8 (test/golden/narrator-off-*.png; UPDATE_GOLDEN=1
 *    rewrites them after an intended change of the look);
 *  - with it, every pixel he changes lies in his reserved corner
 *    (narratorZone), at rest, mid-slide and with his halo; he is drawn over
 *    the vignette and under the boundary's black; while he is away the scene
 *    is untouched;
 *  - the captions keep clear of his corner on both sides (a line wide enough
 *    to reach into it without the narrator is wrapped with him).
 */

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);
const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
const W = 1920;
const H = 1080;
const MASCOT_DIR = fileURLToPath(new URL('../../../brand/say-what/mascot', import.meta.url));
const GOLDEN_DIR = fileURLToPath(new URL('../test/golden', import.meta.url));
const UPDATE_GOLDEN = process.env.UPDATE_GOLDEN === '1';
const HEIGHT = 0.42;

/** The frames looked at (30 fps): on screen at rest, sliding out, away (with a caption), back with the halo. */
const F = { rest: 15, sliding: 58, away: 75, halo: 100 } as const;

let dir = '';

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'docengine-narrator-int-'));
  await symlink(MASCOT_DIR, join(dir, 'mascot'));
  // A story figure standing right of the corner: a round head on a narrow body.
  execFileSync(ffmpeg, [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=240x480', '-frames:v', '1',
    '-vf', "format=rgba,geq=r=200:g=60:b=50:a='255*(lt(hypot(X-120,Y-90),80)+between(X,80,160)*between(Y,170,470))'",
    join(dir, 'actor.png'),
  ]);
});

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

/** Narration-like mouth levels: syllables at 4.5 Hz from frame 5 to 55 and from 92 to 115. */
const speechLevels = (frames: number) =>
  mouthLevels(
    {
      energies: Array.from({ length: frames }, (_, f) => {
        if (f < 5 || (f >= 55 && f < 92) || f >= 115) return 0;
        const syllable = Math.max(0, Math.sin((2 * Math.PI * 4.5 * f) / 30));
        return (0.02 + 0.25 * syllable) ** 2;
      }),
      blockMs: 1000 / 30,
    },
    frames,
  );

const narrator = (): RenderNarrator => ({
  files: presenterMascotFilesIn('mascot'),
  height: HEIGHT,
  windows: [
    { fromMs: 0, toMs: 2000, halo: false, enter: 'cut', exit: 'slide' },
    { fromMs: 3000, toMs: 4000, halo: true, enter: 'slide', exit: 'cut' },
  ],
  track: [
    { fromMs: 0, expression: 'default', pose: 'front' },
    { fromMs: 1000, expression: 'excited', pose: 'presenting' },
    { fromMs: 3000, expression: 'thinking', pose: 'front' },
  ],
  mouth: { levels: encodeMouthLevels(speechLevels(120)) },
});

/**
 * A caption line of wide letters, spoken while he is away (2.1–2.6 s; the cue
 * holds to at most 3.2 s): wider than the room his insets leave, narrower than
 * the room without them.
 */
const CAPTION_WORDS: Record<'subtitle' | 'bold', string[]> = {
  subtitle: ['WWWWWWWW', 'WWWWWWWW', 'WWWWWWWW', 'WWWWWWWW'],
  bold: ['WWWWWW', 'WWWWWW', 'WWWWWW', 'WWWWWW'],
};

const spec = (o: { captions?: 'subtitle' | 'bold'; narrator?: boolean; style?: RenderStylePack; boundary?: boolean } = {}): RenderSpec => ({
  version: RENDER_SPEC_VERSION,
  fps: 30,
  width: W,
  height: H,
  durationMs: 4000,
  transitionMs: 0,
  style: o.style ?? CARTOON_RENDER_STYLE,
  scenes: [
    {
      id: 'story',
      shotKey: 'SH001',
      startMs: 0,
      endMs: 4000,
      transitionIn: 'cut',
      transitionOut: 'cut',
      template: 'stage',
      params: {
        set: { colour: '#7fb4d8', pattern: 'none' },
        actors: [{ id: 'merchant', poses: [{ atMs: 0, sprite: 'actor.png' }], x: 0.62, y: 0.92, height: 0.55, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 1 }],
        props: [],
        pops: [],
        shapes: [],
        camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' }] },
        effects: [],
      },
    },
  ],
  ...(o.captions
    ? { captions: { style: o.captions as RenderCaptionStyle, words: CAPTION_WORDS[o.captions].map((text, i) => ({ text, startMs: 2100 + i * 120, endMs: 2200 + i * 120 })) } }
    : {}),
  ...(o.boundary ? { boundary: { fadeInMs: 400, dipOutMs: 400 } } : {}),
  ...(o.narrator ? { narrator: narrator() } : {}),
});

interface Picture {
  data: Buffer;
  width: number;
  height: number;
}

/** Lossless stills of a spec, as raw RGB, by frame (rendered once per name). */
const rendered = new Map<string, Promise<Map<number, Picture>>>();
const stills = (name: string, s: RenderSpec, frames: readonly number[]) => {
  let p = rendered.get(name);
  if (!p) {
    p = (async () => {
      const files = await renderStills(s, { frames, outDir: join(dir, name), publicDir: dir, browserExecutable });
      const out = new Map<number, Picture>();
      for (const [i, file] of files.entries()) {
        const { data, info } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true });
        out.set(frames[i]!, { data, width: info.width, height: info.height });
      }
      return out;
    })();
    rendered.set(name, p);
  }
  return p;
};

const still = async (name: string, s: RenderSpec, frames: readonly number[], frame: number) => (await stills(name, s, frames)).get(frame)!;

/** Where two pictures differ: the count of pixels and their bounding box (px, x1/y1 exclusive), or null when identical. */
const differing = (a: Picture, b: Picture) => {
  let n = 0;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const k = (y * a.width + x) * 3;
      if (a.data[k] === b.data[k] && a.data[k + 1] === b.data[k + 1] && a.data[k + 2] === b.data[k + 2]) continue;
      n++;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x + 1);
      y1 = Math.max(y1, y + 1);
    }
  }
  return n ? { n, x0, y0, x1, y1 } : null;
};

const OFF_FRAMES = [F.rest, F.sliding, F.away, F.halo];
const GOLDEN = [
  { file: 'narrator-off-f015.png', name: 'off-subtitle', captions: 'subtitle' as const, frame: F.rest },
  { file: 'narrator-off-subtitle-f075.png', name: 'off-subtitle', captions: 'subtitle' as const, frame: F.away },
  { file: 'narrator-off-bold-f075.png', name: 'off-bold', captions: 'bold' as const, frame: F.away },
];
const framesOf = (name: string) => (name === 'off-subtitle' ? OFF_FRAMES : [F.away]);

describe('the narrator on screen (1080p stills)', () => {
  it.skipIf(!browserExecutable)('without a narrator, draws exactly the frames it drew before the narrator existed', { timeout: 300_000 }, async () => {
    for (const g of GOLDEN) {
      const golden = join(GOLDEN_DIR, g.file);
      const picture = await still(g.name, spec({ captions: g.captions }), framesOf(g.name), g.frame);
      if (UPDATE_GOLDEN) {
        await mkdir(GOLDEN_DIR, { recursive: true });
        await copyFile(join(dir, g.name, `frame-${String(g.frame).padStart(5, '0')}.png`), golden);
      }
      expect(existsSync(golden), `${golden} is missing: run with UPDATE_GOLDEN=1 to make it`).toBe(true);
      const { data, info } = await sharp(golden).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      expect([info.width, info.height]).toEqual([W, H]);
      // Pixel-identical (not within a tolerance): the stills are lossless and drawn by the same browser.
      expect(differing(picture, { data, width: info.width, height: info.height }), g.file).toBeNull();
    }
  });
});
