import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CARTOON_RENDER_STYLE, RENDER_SPEC_VERSION, type RenderSpec, type RenderStageParams, type StageActor } from '@docengine/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { longestStillMs, SHRINK_OUT_MS, STAGE_MOTION } from './compositions/stage-motion.ts';
import { probeVideo } from './mix.ts';
import { renderVideo } from './render.ts';

/**
 * The stage template on real tools: a 2-second 640×360 cartoon scene with a
 * still camera (sprites made with ffmpeg: keyed PNGs with alpha) → Remotion
 * render. Motion must come from inside the frame: the middle of the picture
 * changes over time while a corner of the set stays exactly where it was.
 */

const HEADLESS_SHELL = '/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell';
const browserExecutable = process.env.REMOTION_BROWSER_EXECUTABLE ?? (existsSync(HEADLESS_SHELL) ? HEADLESS_SHELL : undefined);
const ffmpeg = process.env.FFMPEG_PATH ?? 'ffmpeg';
const W = 640;
const H = 360;

let dir = '';

/** A still PNG from a lavfi source with an alpha expression. */
const sprite = (out: string, w: number, h: number, rgb: [number, number, number], alpha: string) =>
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=black:s=${w}x${h}`, '-frames:v', '1', '-vf', `format=rgba,geq=r=${rgb[0]}:g=${rgb[1]}:b=${rgb[2]}:a='${alpha}'`, join(dir, out)]);

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'docengine-stage-int-'));
  execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=size=${W}x${H}:rate=1`, '-frames:v', '1', join(dir, 'bg.png')]);
  // A "character": a round head on a narrow body; a second pose with an arm out; a ball prop.
  const figure = "255*(lt(hypot(X-60,Y-50),45)+between(X,40,80)*between(Y,90,240))";
  sprite('actor.png', 120, 240, [220, 40, 40], figure);
  sprite('actor-point.png', 120, 240, [220, 40, 40], `${figure}+255*between(X,80,119)*between(Y,120,135)`);
  sprite('ball.png', 80, 80, [40, 90, 220], "255*lt(hypot(X-40,Y-40),38)");
  // The same figure filed as one of the cast is, by who it is.
  mkdirSync(join(dir, 'characters', 'robber'), { recursive: true });
  for (const name of ['standing', 'sitting']) copyFileSync(join(dir, 'actor.png'), join(dir, 'characters', 'robber', `${name}.png`));
});

afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

const spec: RenderSpec = {
  version: RENDER_SPEC_VERSION,
  fps: 30,
  width: W,
  height: H,
  durationMs: 2000,
  transitionMs: 0,
  style: CARTOON_RENDER_STYLE,
  scenes: [
    {
      id: 'stage',
      shotKey: 'SH001',
      startMs: 0,
      endMs: 2000,
      transitionIn: 'cut',
      transitionOut: 'cut',
      template: 'stage',
      params: {
        set: { background: 'bg.png', colour: '#f2d9a6', pattern: 'none' },
        actors: [
          {
            id: 'hero',
            poses: [{ atMs: 0, sprite: 'actor.png' }, { atMs: 800, sprite: 'actor-point.png' }],
            x: 0.35,
            y: 0.92,
            height: 0.55,
            enter: { atMs: 0, from: 'left' },
            hops: [1200],
            talk: [[800, 1500]],
            zIndex: 1,
            label: 'A merchant',
          },
        ],
        props: [
          {
            id: 'ball',
            sprite: 'ball.png',
            height: 0.15,
            keys: [{ atMs: 300, x: 0.45, y: 0.55, rotation: 0 }, { atMs: 1100, x: 0.7, y: 0.62, rotation: 180 }],
            arc: 120,
            landing: 'bounce',
            zIndex: 2,
            attachTo: 'plank',
          },
        ],
        pops: [{ atMs: 600, untilMs: 1700, x: 0.62, y: 0.3, text: '?!', size: 110, colour: '#ffd447', rotation: -8 }],
        shapes: [
          { id: 'plank', kind: 'rect', x: 0.6, y: 0.7, w: 0.35, h: 0.03, fill: '#8a5a2b', atMs: 200, rotationKeys: [{ atMs: 0, rotation: 0, ease: 'snap' }, { atMs: 1400, rotation: -8, ease: 'snap' }], zIndex: 0 },
          { id: 'thought', kind: 'bubble', x: 0.8, y: 0.3, w: 0.2, h: 0.25, tail: { x: 0.65, y: 0.5 }, atMs: 900, rotationKeys: [], zIndex: 3 },
        ],
        camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' }] },
        effects: [],
      },
    },
  ],
  captions: { style: 'bold', words: [{ text: 'Paper', startMs: 200, endMs: 600 }, { text: 'changed', startMs: 600, endMs: 1000 }, { text: 'hands.', startMs: 1000, endMs: 1500 }] },
};

/** One frame as 8-bit grey pixels. */
const grab = (video: string, sec: number) =>
  execFileSync(ffmpeg, ['-v', 'error', '-ss', String(sec), '-i', video, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 16 * 1024 * 1024 });

/** Mean absolute difference of two frames over a rectangle (px). */
const diff = (a: Buffer, b: Buffer, x0: number, y0: number, x1: number, y1: number) => {
  let sum = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += Math.abs(a[y * W + x]! - b[y * W + x]!);
  return sum / ((x1 - x0) * (y1 - y0));
};

describe('stage template render', () => {
  it('acts inside a still frame', { timeout: 300_000 }, async () => {
    const scene = spec.scenes[0]!;
    if (scene.template !== 'stage') throw new Error('unreachable');
    expect(longestStillMs(scene.params, 2000)).toBeLessThan(500);

    const video = join(dir, 'stage.mp4');
    const rendered = await renderVideo(spec, { outFile: video, publicDir: dir, browserExecutable, concurrency: 2 });
    expect(rendered).toMatchObject({ width: W, height: H, frames: 60 });
    const probe = await probeVideo(video, { width: W, height: H, durationMs: 2000, audio: false });
    expect(probe.check).toEqual({ ok: true, problems: [] });

    const early = grab(video, 0.4);
    const late = grab(video, 1.6);
    const later = grab(video, 1.9);
    // The middle of the picture moves: the actor walked in, the ball flew, the pop and bubble appeared.
    expect(diff(early, late, W * 0.2, H * 0.15, W * 0.9, H * 0.8)).toBeGreaterThan(8);
    // Still acting at the end (idle bob, the pop wobbling), not a frozen hold.
    expect(diff(late, later, W * 0.2, H * 0.1, W * 0.9, H * 0.8)).toBeGreaterThan(0.05);
    // The camera is still: the top-left corner of the set is unchanged (encoder noise only).
    expect(diff(early, late, 0, 0, 80, 50)).toBeLessThan(1.5);
  });

  it('people sway on through a cut, someone seated stays on the floor, and a shape shrinks away (KI-983)', { timeout: 300_000 }, async () => {
    const white = (o: Partial<RenderStageParams>): RenderStageParams => ({ set: { colour: '#ffffff', pattern: 'none' }, actors: [], props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' }] }, effects: [], ...o });
    const person = (id: string, o: Partial<StageActor> = {}): StageActor => ({ id, poses: [{ atMs: 0, sprite: 'characters/robber/standing.png' }], x: 0.3, y: 0.92, height: 0.6, enter: { atMs: 0, from: 'here' }, hops: [], talk: [], zIndex: 1, ...o });
    const other = person('a1', { poses: [{ atMs: 0, sprite: 'actor-point.png' }], x: 0.75 });
    const acts = { hops: [300], talk: [[100, 900]] as [number, number][] };
    const scenes: RenderStageParams[] = [
      // One person over a cut: alone, then second in the list with someone else beside them.
      white({ actors: [person('a1')] }),
      white({ actors: [other, person('a2')] }),
      // The same talk and the same hop, in a drawing on a seat and in one that is not.
      white({ actors: [person('a1', { ...acts, poses: [{ atMs: 0, sprite: 'characters/robber/sitting.png', seated: true }] })] }),
      white({ actors: [person('a1', acts)] }),
      white({ shapes: [{ id: 's1', kind: 'ellipse', x: 0.5, y: 0.5, w: 0.4, h: 0.5, fill: '#202020', atMs: 0, untilMs: 500, rotationKeys: [], zIndex: 1 }] }),
    ];
    const film: RenderSpec = {
      ...spec,
      durationMs: scenes.length * 1000,
      scenes: scenes.map((params, i) => ({ id: `film-${i}`, shotKey: `SH00${i + 1}`, startMs: i * 1000, endMs: (i + 1) * 1000, transitionIn: 'cut', transitionOut: 'cut', template: 'stage', params })),
      captions: { style: 'bold', words: [] },
    };
    const video = join(dir, 'film.mp4');
    expect(await renderVideo(film, { outFile: video, publicDir: dir, browserExecutable, concurrency: 2 })).toMatchObject({ frames: scenes.length * 30 });
    const all = execFileSync(ffmpeg, ['-v', 'error', '-i', video, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 256 * 1024 * 1024 });
    /** What is drawn dark on the white set in a frame, in the left half (or all of it): how many pixels, the middle of its head across, its highest and lowest rows. */
    const drawn = (frame: number, right = W / 2) => {
      const at = (x: number, y: number) => all[frame * W * H + y * W + x]! < 128;
      let [area, sum, n, top, bottom] = [0, 0, 0, H, 0];
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < right; x++) {
          if (!at(x, y)) continue;
          area++;
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
      }
      for (let y = top; y < top + 60; y++) for (let x = 0; x < right; x++) if (at(x, y)) ((sum += x), n++);
      return { area, head: sum / n, top, bottom };
    };
    // Over the cut (frame 29 to 30) the head moves as little as from any frame to the next.
    const heads = Array.from({ length: 60 }, (_, f) => drawn(f).head);
    const steps = heads.slice(1).map((x, f) => Math.abs(x - heads[f]!));
    expect(Math.max(...heads) - Math.min(...heads)).toBeGreaterThan(1.5);
    expect(steps[29]!).toBeLessThan(0.6);
    expect(steps[29]!).toBeLessThan(2 * Math.max(...steps.filter((_, f) => f !== 29)) + 0.1);
    // Seated, the feet are on one row all through the hop and the line, and the head gives a little; standing, they leave the floor.
    const frames = Array.from({ length: 30 }, (_, f) => f);
    const seat = frames.map((f) => drawn(60 + f));
    const stood = frames.map((f) => drawn(90 + f));
    const range = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
    expect(range(seat.map((x) => x.bottom))).toBeLessThanOrEqual(1);
    expect(range(seat.map((x) => x.top))).toBeGreaterThanOrEqual(3);
    expect(range(seat.map((x) => x.head))).toBeLessThan(0.5);
    expect(range(stood.map((x) => x.bottom))).toBeGreaterThan(0.6 * H * STAGE_MOTION.hopLift * 0.6);
    // The shape: whole to its last moment (frame 15 of its scene), smaller on the frames after it, and then gone.
    const shape = [14, 15, 16, 17, 18, 15 + Math.ceil((SHRINK_OUT_MS * 30) / 1000)].map((f) => drawn(120 + f, W).area);
    expect(shape[1]).toBe(shape[0]);
    for (const k of [2, 3, 4]) expect(shape[k]!).toBeLessThan(shape[k - 1]! * 0.75);
    expect(shape[4]!).toBeGreaterThan(0);
    expect(shape[5]).toBe(0);
  });

  it('a grade darkens the scene under the pops, and the tag label sits on a dark tag', { timeout: 300_000 }, async () => {
    // Three one-second scenes on a plain white set with one white pop: a tint
    // over everything (as it always was), the same tint as a grade that keeps
    // the pops, and no tint at all.
    const night = { colour: '#3d4f9e', opacity: 0.8 };
    const scene = (id: string, shotKey: string, startMs: number, tint: { colour: string; opacity: number; keepPops?: boolean } | null, labelStyle?: 'tag'): RenderSpec['scenes'][number] => ({
      id,
      shotKey,
      startMs,
      endMs: startMs + 1000,
      transitionIn: 'cut',
      transitionOut: 'cut',
      template: 'stage',
      params: {
        set: { colour: '#ffffff', pattern: 'none', ...(tint ? { tint } : {}) },
        actors: [],
        props: [],
        pops: [{ atMs: 0, x: 0.5, y: 0.55, text: 'MM', size: 200, colour: '#ffffff', rotation: 0 }],
        shapes: [],
        camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' }] },
        effects: [],
        label: 'Illustration',
        ...(labelStyle ? { labelStyle } : {}),
      },
    });
    const graded: RenderSpec = {
      ...spec,
      durationMs: 3000,
      scenes: [scene('over', 'SH001', 0, night), scene('under', 'SH002', 1000, { ...night, keepPops: true }, 'tag'), scene('day', 'SH003', 2000, null, 'tag')],
      captions: { style: 'bold', words: [] },
    };
    const video = join(dir, 'graded.mp4');
    const rendered = await renderVideo(graded, { outFile: video, publicDir: dir, browserExecutable, concurrency: 2 });
    expect(rendered).toMatchObject({ width: W, height: H, frames: 90 });

    const [over, under, day] = [0.8, 1.8, 2.8].map((sec) => grab(video, sec)) as [Buffer, Buffer, Buffer];
    const mean = (f: Buffer, x0: number, y0: number, x1: number, y1: number) => {
      let sum = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) sum += f[y * W + x]!;
      return sum / ((x1 - x0) * (y1 - y0));
    };
    const brightest = (f: Buffer, x0: number, y0: number, x1: number, y1: number) => {
      let max = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) max = Math.max(max, f[y * W + x]!);
      return max;
    };
    // The set: white by day, well down under either tint (a corner far from the pop and the label).
    const corner = [W - 120, H - 60, W - 10, H - 10] as const;
    expect(mean(day, ...corner)).toBeGreaterThan(225);
    expect(mean(over, ...corner)).toBeLessThan(140);
    expect(Math.abs(mean(under, ...corner) - mean(over, ...corner))).toBeLessThan(4);
    // The pop: dimmed with the set under a tint over everything, as bright as by day under a grade.
    const pop = [W * 0.3, H * 0.4, W * 0.7, H * 0.7] as const;
    expect(brightest(over, ...pop)).toBeLessThan(150);
    expect(brightest(under, ...pop)).toBeGreaterThan(225);
    expect(brightest(day, ...pop)).toBeGreaterThan(225);
    // The label, by day on a white set: plain white italics are lost; the tag is a dark block with bright letters in it.
    const tag = [24, 18, 84, 32] as const;
    expect(mean(day, ...tag)).toBeLessThan(150);
    expect(brightest(day, ...tag)).toBeGreaterThan(200);
    // Under the grade the tag is still a dark block with bright letters (the label is drawn over the grade).
    expect(brightest(under, ...tag)).toBeGreaterThan(200);
    expect(mean(under, ...tag)).toBeLessThan(150);
  });

  it("a set's plain foot carried down: the camera looks below the picture, and the grade and the rain cover the foot too (KI-783)", { timeout: 300_000 }, async () => {
    // A picture drawn dark above a plain light foot (its lowest 30%), its foot carried 0.1 of the frame down; the camera
    // at zoom 2 looking as far down as that lets it: the picture's plain foot fills the frame's rows 20%–80% and the
    // carried-down foot the rest below.
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x303030:s=${W}x${H}`, '-frames:v', '1', '-vf', `drawbox=x=0:y=${H * 0.7}:w=${W}:h=${H}:color=0xe8e8e8:t=fill`, join(dir, 'paper.png')]);
    const scene = (id: string, shotKey: string, startMs: number, extra: { tint?: { colour: string; opacity: number; keepPops: boolean }; rain?: boolean }): RenderSpec['scenes'][number] => ({
      id,
      shotKey,
      startMs,
      endMs: startMs + 1000,
      transitionIn: 'cut',
      transitionOut: 'cut',
      template: 'stage',
      params: {
        set: { background: 'paper.png', colour: '#e8e8e8', pattern: 'none', foot: 0.1, ...(extra.tint ? { tint: extra.tint } : {}) },
        actors: [],
        props: [],
        pops: [],
        shapes: [],
        camera: { keys: [{ atMs: 0, zoom: 2, x: 0, y: 0.35, ease: 'snap' }] },
        effects: extra.rain ? [{ kind: 'rain', intensity: 1 }] : [],
      },
    });
    const footed: RenderSpec = {
      ...spec,
      durationMs: 3000,
      scenes: [scene('plain', 'SH001', 0, {}), scene('graded', 'SH002', 1000, { tint: { colour: '#3d4f9e', opacity: 0.8, keepPops: true } }), scene('rain', 'SH003', 2000, { rain: true })],
      captions: { style: 'bold', words: [] },
    };
    const video = join(dir, 'footed.mp4');
    const rendered = await renderVideo(footed, { outFile: video, publicDir: dir, browserExecutable, concurrency: 2 });
    expect(rendered).toMatchObject({ width: W, height: H, frames: 90 });
    const rows = (f: Buffer, y0: number, y1: number) => {
      let sum = 0;
      let min = 255;
      let max = 0;
      for (let y = y0; y < y1; y++)
        for (let x = 0; x < W; x++) {
          const v = f[y * W + x]!;
          sum += v;
          min = Math.min(min, v);
          max = Math.max(max, v);
        }
      return { mean: sum / ((y1 - y0) * W), min, max };
    };
    const [plain, graded, rain] = [0.5, 1.5, 2.5].map((sec) => grab(video, sec)) as [Buffer, Buffer, Buffer];
    // The picture's own foot and the foot carried down under it: one plain colour, no seam where they meet (row 288).
    const picture = rows(plain, H * 0.3, H * 0.75);
    const below = rows(plain, H * 0.85, H);
    expect(picture.mean).toBeGreaterThan(220);
    expect(Math.abs(below.mean - picture.mean)).toBeLessThan(2);
    const seam = rows(plain, H * 0.8 - 6, H * 0.8 + 6);
    expect(seam.max - seam.min).toBeLessThan(10);
    // The dark of the picture above it is still in the frame's top rows (the camera did not move up into the picture).
    expect(rows(plain, 0, H * 0.15).mean).toBeLessThan(80);
    // A grade darkens the foot as it darkens the picture's own.
    const gPicture = rows(graded, H * 0.3, H * 0.75).mean;
    expect(gPicture).toBeLessThan(picture.mean - 40);
    expect(Math.abs(rows(graded, H * 0.85, H).mean - gPicture)).toBeLessThan(3);
    // Rain's wash and its drops fall over the foot as over the picture.
    const rPicture = rows(rain, H * 0.3, H * 0.75).mean;
    expect(rPicture).toBeLessThan(picture.mean - 5);
    expect(Math.abs(rows(rain, H * 0.85, H).mean - rPicture)).toBeLessThan(6);
  });

  it("a piece of the set is the set's own picture over the person behind it, by day and under a grade (KI-787)", { timeout: 300_000 }, async () => {
    // The dock: a 200×130 piece cut from the set's picture (the test pattern) where it is, x 0–200, y 170–300.
    execFileSync(ffmpeg, ['-v', 'error', '-y', '-i', join(dir, 'bg.png'), '-vf', 'crop=200:130:0:170,format=rgba', join(dir, 'dock.png')]);
    const dock = { id: 'sp1', sprite: 'dock.png', height: 130 / H, keys: [{ atMs: 0, x: 100 / W, y: 235 / H }], arc: 0, zIndex: 12, piece: true };
    // Someone standing behind it: their head over it, their body behind it.
    const behind = { id: 'clerk', poses: [{ atMs: 0, sprite: 'actor.png' }], x: 0.15, y: 0.75, height: 0.55, enter: { atMs: 0, from: 'here' as const }, hops: [], talk: [], zIndex: 10 };
    const night = { ambient: { r: 0.6, g: 0.7, b: 0.9 }, tint: { colour: '#3d4f9e', opacity: 0.6, keepPops: true } };
    const scene = (id: string, i: number, o: { actor?: boolean; piece?: boolean; night?: boolean }): RenderSpec['scenes'][number] => ({
      id,
      shotKey: `SH00${i + 1}`,
      startMs: i * 1000,
      endMs: (i + 1) * 1000,
      transitionIn: 'cut',
      transitionOut: 'cut',
      template: 'stage',
      params: {
        set: { background: 'bg.png', colour: '#f2d9a6', pattern: 'none', ...(o.night ? night : {}) },
        actors: o.actor ? [behind] : [],
        props: o.piece ? [dock] : [],
        pops: [],
        shapes: [],
        camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' }] },
        effects: [],
      },
    });
    const pieced: RenderSpec = {
      ...spec,
      durationMs: 6000,
      scenes: [
        scene('bare', 0, {}),
        scene('aligned', 1, { piece: true }),
        scene('behind', 2, { actor: true, piece: true }),
        scene('front', 3, { actor: true }),
        scene('night-bare', 4, { night: true }),
        scene('night', 5, { actor: true, piece: true, night: true }),
      ],
      captions: { style: 'bold', words: [] },
    };
    const video = join(dir, 'pieced.mp4');
    const rendered = await renderVideo(pieced, { outFile: video, publicDir: dir, browserExecutable, concurrency: 2 });
    expect(rendered).toMatchObject({ width: W, height: H, frames: 180 });
    const [bare, aligned, behindIt, front, nightBare, nightIt] = [0.5, 1.5, 2.5, 3.5, 4.5, 5.5].map((sec) => grab(video, sec)) as [Buffer, Buffer, Buffer, Buffer, Buffer, Buffer];
    // Nobody behind it: the frame is the set as it was, the piece lined up with the picture it was cut from.
    expect(diff(aligned, bare, 0, 0, W, H)).toBeLessThan(0.6);
    expect(diff(aligned, bare, 0, 160, 210, 310)).toBeLessThan(1);
    // Their body behind the dock is hidden by it (in front of it, it shows); their head over it still shows.
    const body = [82, 180, 110, 260] as const;
    const head = [85, 95, 105, 130] as const;
    expect(diff(front, bare, ...body)).toBeGreaterThan(15);
    expect(diff(behindIt, bare, ...body)).toBeLessThan(1.5);
    expect(diff(behindIt, bare, ...head)).toBeGreaterThan(12);
    expect(diff(behindIt, front, ...head)).toBeLessThan(1.5);
    // Under a grade with the set's light: the dock takes the grade the set takes, not the cast's light and share.
    expect(diff(nightBare, bare, 0, 170, 200, 300)).toBeGreaterThan(15);
    expect(diff(nightIt, nightBare, 0, 170, 200, 300)).toBeLessThan(1.5);
    // The person is graded as the cast is: their head is not drawn as by day.
    expect(diff(nightIt, behindIt, ...head)).toBeGreaterThan(10);
  });
});
