import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CARTOON_RENDER_STYLE,
  encodeMouthLevels,
  narratorZone,
  presenterMascotFilesIn,
  RENDER_SPEC_VERSION,
  type RenderCaptionStyle,
  type RenderNarrator,
  type RenderSpec,
  type RenderStylePack,
} from '@docengine/core';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIGURE_BOX, presenterFrame } from './compositions/mascot-rig.ts';
import { headReach } from './compositions/narrator-motion.ts';
import { narratorBox, narratorTimeline, narratorWindowFrames } from './compositions/narrator-overlay.tsx';
import { pictureCover, sceneTimings } from './compositions/timing.ts';
import { mouthLevels } from './mouth.ts';
import { renderStills } from './render.ts';

/**
 * The narrator on screen (SW-024) on real tools, as lossless 1080p stills of
 * a 4-second story scene (a flat set and one actor, the Say What? mascot's
 * vector set linked into the public directory):
 *  - without spec.narrator the frames are, pixel for pixel, the frames the
 *    renderer drew before the narrator existed: golden stills recorded at
 *    int-staging 6df1db8 (test/golden/narrator-off-*.png; UPDATE_GOLDEN=1
 *    rewrites them after an intended change of the look), and again for
 *    KI-983, which starts a person's sway where the person has it, not the
 *    scene: with the scene's phase put back they matched pixel for pixel;
 *  - with it, every pixel he changes lies in his reserved corner
 *    (narratorZone), at rest, mid-slide and with his halo; he is drawn over
 *    the vignette and under the boundary's black; while he is away the scene
 *    is untouched;
 *  - the captions keep clear of his corner on both sides (a line wide enough
 *    to reach into it without the narrator is wrapped with him);
 *  - living (SW-031, spec.narrator.motion): at six times across 3 s every
 *    pixel he changes still lies in his reserved corner, and no two of those
 *    frames are the same picture of him;
 *  - bigger and past the frame's edges (SW-031, spec.narrator.scale and
 *    .bleed, Say What?'s numbers): living, every pixel he changes lies in the
 *    larger corner, he reaches the frame's left and bottom edges, his face
 *    and antennae are drawn whole, and the captions he speaks over keep clear
 *    of him; a 'slide' edge fades him in place instead of moving him.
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

const spec = (o: { captions?: 'subtitle' | 'bold'; narrator?: boolean | RenderNarrator; style?: RenderStylePack; boundary?: boolean } = {}): RenderSpec => ({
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
  ...(o.narrator ? { narrator: o.narrator === true ? narrator() : o.narrator } : {}),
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

  it.skipIf(!browserExecutable)('draws him in his corner only, over the grade and under the boundary, and keeps the captions clear of it', { timeout: 300_000 }, async () => {
    const zone = narratorZone(HEIGHT, W / H);
    const corner = { x1: Math.ceil(zone.reserved.x1 * W), y0: Math.floor(zone.reserved.y0 * H) };
    const box = narratorBox(HEIGHT, W, H);
    const px = (x: number, y: number) => [box.left + x * box.unit, box.top + y * box.unit] as const;
    const off = (f: number) => still('off-subtitle', spec({ captions: 'subtitle' }), OFF_FRAMES, f);
    const on = (f: number) => still('on-subtitle', spec({ captions: 'subtitle', narrator: true }), OFF_FRAMES, f);

    // On screen at rest, sliding out and back with his halo: every pixel he changes lies in his reserved corner.
    for (const f of [F.rest, F.sliding, F.halo]) {
      const d = differing(await off(f), await on(f));
      expect(d, `frame ${f}: he is drawn`).not.toBeNull();
      expect(d!.x1, `frame ${f}: right of his corner`).toBeLessThanOrEqual(corner.x1);
      expect(d!.y0, `frame ${f}: above his corner`).toBeGreaterThanOrEqual(corner.y0);
    }
    // At rest he stands in his figure box, from its left edge to his soles, and fills most of it.
    const [fx0, fy0] = px(FIGURE_BOX.x0, FIGURE_BOX.y0);
    const [fx1, fy1] = px(FIGURE_BOX.x1, FIGURE_BOX.y1);
    const rest = differing(await off(F.rest), await on(F.rest))!;
    expect(Math.abs(rest.x0 - fx0)).toBeLessThanOrEqual(12);
    expect(Math.abs(rest.y1 - fy1)).toBeLessThanOrEqual(6);
    expect(rest.n).toBeGreaterThan(0.3 * (fx1 - fx0) * (fy1 - fy0));
    // Sliding out, part of him is already past the frame's left edge.
    expect(differing(await off(F.sliding), await on(F.sliding))!.x0).toBe(0);
    // With his halo he reaches a little further round than his figure: white under his soles.
    expect(rest.y1).toBeLessThanOrEqual(Math.ceil(fy1));
    expect(differing(await off(F.halo), await on(F.halo))!.y1).toBeGreaterThan(Math.ceil(fy1) + 2);

    // Away, nothing of him is drawn (no captions on either side of the comparison).
    const plain = await still('plain', spec(), [F.away], F.away);
    expect(differing(plain, await still('plain-on', spec({ narrator: true }), [F.away], F.away))).toBeNull();

    // The captions (away, so nothing of him in the picture): a line that reaches into his corner without him is kept
    // clear of it on both sides with him, wrapped onto more lines.
    const inset = zone.reserved.x1;
    for (const style of ['subtitle', 'bold'] as const) {
      const without = differing(plain, await still(`off-${style}`, spec({ captions: style }), framesOf(`off-${style}`), F.away))!;
      const withHim = differing(plain, await still(`on-${style}`, spec({ captions: style, narrator: true }), style === 'subtitle' ? OFF_FRAMES : [F.away], F.away))!;
      expect(without.x0, `${style} without him`).toBeLessThan(inset * W);
      expect(withHim.x0, style).toBeGreaterThanOrEqual(Math.floor(inset * W));
      expect(withHim.x1, style).toBeLessThanOrEqual(Math.ceil((1 - inset) * W));
      expect(withHim.y1 - withHim.y0, `${style}: wrapped`).toBeGreaterThan(1.5 * (without.y1 - without.y0));
    }

    // Over the vignette: his screen is the same pixels with the grade on and off. Under the boundary: black at frame 0.
    const graded = spec({ narrator: true, style: { ...CARTOON_RENDER_STYLE, vignette: 0.6 }, boundary: true });
    const [gradedRest, gradedStart] = [await still('graded', graded, [0, F.rest], F.rest), await still('graded', graded, [0, F.rest], 0)];
    const ungraded = await on(F.rest);
    const [sx0, sy0] = px(282, 317).map(Math.ceil) as [number, number];
    const [sx1, sy1] = px(780, 710).map(Math.floor) as [number, number];
    let same = 0;
    for (let y = sy0; y < sy1; y++) {
      for (let x = sx0; x < sx1; x++) {
        const k = (y * W + x) * 3;
        if (gradedRest.data[k] === ungraded.data[k] && gradedRest.data[k + 1] === ungraded.data[k + 1] && gradedRest.data[k + 2] === ungraded.data[k + 2]) same++;
      }
    }
    expect(same).toBe((sx1 - sx0) * (sy1 - sy0));
    // ... while the grade darkens the set's corner beside him.
    const k = ((H - 4) * W + 4) * 3;
    expect(gradedRest.data[k]! + gradedRest.data[k + 1]! + gradedRest.data[k + 2]!).toBeLessThan(ungraded.data[k]! + ungraded.data[k + 1]! + ungraded.data[k + 2]!);
    expect(gradedStart.data.every((v) => v === 0)).toBe(true);
  });

  it.skipIf(!browserExecutable)('living, he moves at every one of six times across 3 s, and only inside his corner', { timeout: 300_000 }, async () => {
    const zone = narratorZone(HEIGHT, W / H);
    const corner = { x1: Math.ceil(zone.reserved.x1 * W), y0: Math.floor(zone.reserved.y0 * H) };
    const frames = [10, 28, 46, 64, 82, 100];
    const living: RenderNarrator = { ...narrator(), windows: [{ fromMs: 0, toMs: 4000, halo: false, enter: 'cut', exit: 'cut' }], motion: { sentenceEndsMs: [1500, 2900] } };
    const plain = await stills('living-plain', spec(), frames);
    const on = await stills('living', spec({ narrator: living }), frames);
    for (const f of frames) {
      const d = differing(plain.get(f)!, on.get(f)!);
      expect(d, `frame ${f}: he is drawn`).not.toBeNull();
      expect(d!.x1, `frame ${f}: right of his corner`).toBeLessThanOrEqual(corner.x1);
      expect(d!.y0, `frame ${f}: above his corner`).toBeGreaterThanOrEqual(corner.y0);
    }
    for (let i = 1; i < frames.length; i++) expect(differing(on.get(frames[i - 1]!)!, on.get(frames[i]!)!), `frames ${frames[i - 1]} and ${frames[i]}`).not.toBeNull();
  });

  it.skipIf(!browserExecutable)('bigger and a bit off the screen: in his larger corner, past its left and bottom edges, face whole, captions clear, fading in place', { timeout: 300_000 }, async () => {
    const framing = { scale: 1.4, bleed: { left: 0.1, below: 0.18 } };
    const size = { height: HEIGHT, ...framing };
    const zone = narratorZone(size, W / H);
    const corner = { x1: Math.ceil(zone.reserved.x1 * W), y0: Math.floor(zone.reserved.y0 * H) };
    expect(zone.reserved.x1).toBeGreaterThan(narratorZone(HEIGHT, W / H).reserved.x1);
    const face = headReach(narratorBox(size, W, H));

    // Living, on screen throughout: every pixel he changes lies in his corner, out to the frame's left and bottom
    // edges, and down from his antenna tips (drawn, so the frame's top of him is his face's reach, not a cut).
    const frames = [10, 28, 46, 64, 75, 82, 100];
    const living: RenderNarrator = { ...narrator(), ...framing, windows: [{ fromMs: 0, toMs: 4000, halo: false, enter: 'cut', exit: 'cut' }], motion: { sentenceEndsMs: [1500, 2900] } };
    const plain = await stills('framed-plain', spec(), frames);
    const on = await stills('framed', spec({ narrator: living }), frames);
    // A change of pose (NARR-1) squashes him toward his soles for a few frames (frame 28 is in the one at 1 s): his
    // tips come down by that share of his height, still drawn.
    const tl = narratorTimeline(living, narratorWindowFrames(living.windows, 30), 120, 30);
    const soles = narratorBox(size, W, H).top + FIGURE_BOX.y1 * narratorBox(size, W, H).unit;
    const squashed = (f: number) => (1 - presenterFrame(tl, f).squash.y) * (soles - face.y0);
    expect(squashed(28), 'frame 28 is squashed').toBeGreaterThan(0);
    for (const f of frames) {
      const d = differing(plain.get(f)!, on.get(f)!);
      expect(d, `frame ${f}: he is drawn`).not.toBeNull();
      expect(d!.x1, `frame ${f}: right of his corner`).toBeLessThanOrEqual(corner.x1);
      expect(d!.y0, `frame ${f}: above his corner`).toBeGreaterThanOrEqual(corner.y0);
      expect([d!.x0, d!.y1], `frame ${f}: cut by the left and bottom edges`).toEqual([0, H]);
      expect(face.x0, 'his face and antennae inside the frame').toBeGreaterThan(0);
      expect(Math.abs(d!.y0 - face.y0), `frame ${f}: his antenna tips drawn`).toBeLessThanOrEqual(0.06 * (face.y1 - face.y0) + squashed(f));
    }

    // The captions, spoken while he is on screen: kept right of his corner, so they never meet him.
    const captioned = await stills('framed-captioned', spec({ narrator: living, captions: 'subtitle' }), [75]);
    const caption = differing(on.get(75)!, captioned.get(75)!)!;
    const him = differing(plain.get(75)!, on.get(75)!)!;
    expect(caption, 'a caption is drawn').not.toBeNull();
    expect(caption.x0).toBeGreaterThanOrEqual(Math.floor(zone.reserved.x1 * W));
    expect(caption.x1).toBeLessThanOrEqual(Math.ceil((1 - zone.reserved.x1) * W));
    expect(him.x1).toBeLessThan(caption.x0);

    // A 'slide' edge fades him in place: mid-fade he is where he is drawn whole at that frame (no shift left), and his
    // screen is part way between the set and its white.
    const windowed: RenderNarrator = { ...narrator(), ...framing };
    const whole: RenderNarrator = { ...windowed, windows: windowed.windows.map((w) => ({ ...w, enter: 'cut' as const, exit: 'cut' as const })) };
    const fading = [55, 93];
    const wPlain = await stills('framed-windowed-plain', spec(), fading);
    const wOn = await stills('framed-windowed', spec({ narrator: windowed }), fading);
    const wWhole = await stills('framed-whole', spec({ narrator: whole }), fading);
    const box = narratorBox(size, W, H);
    const screen = { x0: Math.ceil(box.left + 300 * box.unit), x1: Math.floor(box.left + 380 * box.unit), y0: Math.ceil(box.top + 360 * box.unit), y1: Math.floor(box.top + 440 * box.unit) };
    const lum = (p: Picture, x: number, y: number) => p.data[(y * W + x) * 3]! + p.data[(y * W + x) * 3 + 1]! + p.data[(y * W + x) * 3 + 2]!;
    for (const f of fading) {
      const d = differing(wPlain.get(f)!, wOn.get(f)!)!;
      const full = differing(wPlain.get(f)!, wWhole.get(f)!)!;
      expect(d, `frame ${f}: he is drawn, fading`).not.toBeNull();
      expect([d.x0, d.y1], `frame ${f}: at his place`).toEqual([0, H]);
      for (const k of ['x1', 'y0'] as const) expect(Math.abs(d[k] - full[k]), `frame ${f}: ${k} as drawn whole`).toBeLessThanOrEqual(3);
      let [n, sum, set] = [0, 0, 0];
      for (let y = screen.y0; y < screen.y1; y++) {
        for (let x = screen.x0; x < screen.x1; x++) {
          if (lum(wWhole.get(f)!, x, y) < 750) continue;
          n++;
          sum += lum(wOn.get(f)!, x, y);
          set += lum(wPlain.get(f)!, x, y);
        }
      }
      expect(n, `frame ${f}: white screen drawn whole`).toBeGreaterThan(100);
      expect(sum / n, `frame ${f}: part faded`).toBeGreaterThan(set / n + 10);
      expect(sum / n, `frame ${f}: part faded`).toBeLessThan(745);
    }
  });

  it.skipIf(!browserExecutable)('through a dip he goes to the background as the scenes do, and is not drawn at its bottom (DIP-1)', { timeout: 300_000 }, async () => {
    // Two scenes joined by a dip (2 s each, 400 ms each way) on a style whose background is not black, against the
    // same two joined by a cut: through the dip the picture with him is the cut's picture with him taken that share
    // of the way to the background, pixel by pixel, in his corner as everywhere; at the bottom it is the background.
    // As the stories draw him (his modes) and without them.
    const style: RenderStylePack = { ...CARTOON_RENDER_STYLE, palette: { ...CARTOON_RENDER_STYLE.palette, background: '#2a4060' } };
    const bg = [0x2a, 0x40, 0x60];
    const steady: RenderNarrator = { ...narrator(), windows: [{ fromMs: 0, toMs: 4000, halo: false, enter: 'cut', exit: 'cut' }] };
    const joined = (join: 'dip' | 'cut', him?: RenderNarrator): RenderSpec => {
      const one = spec({ style, ...(him ? { narrator: him } : {}) });
      const a = one.scenes[0]!;
      const b = { ...a, id: 'b', shotKey: 'SH002', startMs: 2000, transitionIn: join, params: { ...a.params, set: { colour: '#d8a87f', pattern: 'none' } } } as RenderSpec['scenes'][number];
      return { ...one, transitionMs: 400, scenes: [{ ...a, id: 'a', endMs: 2000, transitionOut: join }, b] };
    };
    const cover = (f: number) => pictureCover(sceneTimings(joined('dip')), f);
    const [before, bottom, mid] = [40, 59, 66];
    expect(cover(before)).toBe(1);
    expect(cover(bottom)).toBe(0);
    expect(cover(mid)).toBeGreaterThan(0.3);
    expect(cover(mid)).toBeLessThan(0.7);
    const frames = [before, bottom, mid];
    const dipOff = (f: number) => still('dip-off', joined('dip'), frames, f);

    const variants: [string, RenderNarrator][] = [['corner', steady], ['modes', { ...steady, modes: { moments: [] } }]];
    for (const [name, him] of variants) {
      const dipOn = (f: number) => still(`dip-${name}`, joined('dip', him), frames, f);
      const cutOn = (f: number) => still(`cut-${name}`, joined('cut', him), frames, f);
      // Before the dip he is drawn as at a cut, to the pixel.
      expect(differing(await dipOn(before), await cutOn(before)), `${name}: before the dip`).toBeNull();
      // At its bottom nothing of him is drawn: the frame is the background, with him or without.
      const low = await dipOn(bottom);
      expect(differing(low, await dipOff(bottom)), `${name}: at the bottom`).toBeNull();
      let off = 0;
      for (let k = 0; k < low.data.length; k++) off = Math.max(off, Math.abs(low.data[k]! - bg[k % 3]!));
      expect(off, `${name}: the background`).toBeLessThanOrEqual(1);
      // Half way up he is the cut's picture of him that share of the way to the background, as the set behind him is
      // (drawn at full light over the dipped set, as before DIP-1, his yellow is about 100 off it).
      const [up, full] = [await dipOn(mid), await cutOn(mid)];
      expect(differing(await dipOff(mid), up), `${name}: drawn half way up`).not.toBeNull();
      const c = cover(mid);
      let worst = 0;
      for (let k = 0; k < up.data.length; k++) worst = Math.max(worst, Math.abs(up.data[k]! - (c * full.data[k]! + (1 - c) * bg[k % 3]!)));
      expect(worst, `${name}: half way up`).toBeLessThanOrEqual(3);
    }
  });
});
