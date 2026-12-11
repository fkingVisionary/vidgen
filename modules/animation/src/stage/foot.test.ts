import { RENDER_LIMITS, RenderStageParams, cameraRoomOf, narratorZone, stageIssues, type StageActor } from '@docengine/core';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { buildScenes, feetOf } from './build.ts';
import { shiftKeys } from './lines.ts';
import { ensureMotion, keepActorsInFrame } from './motion.ts';
import { clearNarratorZone, cornerFrames } from './narrator.ts';
import type { PlannedScene } from './plan.ts';
import { FLOOR_Y } from './rules.ts';
import { toSetScale } from './set-scale.ts';
import { FOOT_PLAIN, FOOT_STRIP, ambientOf, footOf, type Floor, type SetSurfaces, type Stand } from './surfaces.ts';

/**
 * KI-783: a picture's plain foot carried down under it. Story 1's depot is drawn cut open on white paper, its basement
 * on the picture's bottom edge (feet at 0.93). At the zoom limit the camera could not look below the picture, so the
 * staff waiting by the vault were framed with their hands under the burned captions. The hand-made cut drew the depot
 * higher on a plain ground; the build now carries the paper down under the picture and the camera looks into it.
 */

const DEPOT = 'cast/sets/set-depot-cutaway-counting-centre-in-the.png';
const MAIN: Stand = { y: 0.58, x0: 0.3, x1: 0.69, person: 0.15, label: 'the counting room with the tables' };
const CAGES: Floor = { y: 0.46, x0: 0.08, x1: 0.33, person: 0.14, label: 'the upper floor with the cash cages' };
const VAULT: Floor = { y: 0.93, x0: 0.29, x1: 0.75, person: 0.16, label: 'the basement with the vault door' };
const depot: SetSurfaces = { floorY: 0.58, surfaces: [], keepClear: [], stand: MAIN, floors: [CAGES, VAULT] };
const PAPER = '#faf9f9';
const MS = 4000;
/** Say What?'s captions band (its caption look's block). */
const BAND = { x0: 0.25, x1: 0.75, y0: 0.7135, y1: 0.925 };

const actor = (id: string, x: number, o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }],
  x,
  y: FLOOR_Y,
  height: 0.55,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});
const stage = (o: Partial<RenderStageParams> = {}, set: Partial<RenderStageParams['set']> = {}): RenderStageParams =>
  RenderStageParams.parse({ set: { background: DEPOT, colour: '#ffffff', ...set }, actors: [], props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [], ...o });
const valid = (p: RenderStageParams, ms = MS) => RenderStageParams.safeParse(p).success && !stageIssues(p, ms).length;
/** Where a point of the set shows on screen under a camera key. */
const screenY = (p: RenderStageParams, y: number, k = 0) => {
  const c = p.camera.keys[k]!;
  return 0.5 + (y - (0.5 + c.y)) * c.zoom;
};

// ── Pictures ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A small deterministic noise, 0..1. */
const noise = (i: number) => {
  const v = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return v - Math.floor(v);
};

/**
 * A picture `w`×`h`: drawn noise above, its bottom `plain` share one colour; `foot` draws something into the bottom
 * `edge` share of it (dark stripes, or a faint grain).
 */
async function picture(o: { w?: number; h?: number; plain: number; colour: [number, number, number]; foot?: 'stripes' | 'grain'; edge?: number; top?: [number, number, number]; rest?: [number, number, number] }): Promise<Uint8Array> {
  const w = o.w ?? 1280;
  const h = o.h ?? 720;
  const data = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const share = y / h;
      let px: [number, number, number];
      if (share >= 1 - o.plain) {
        px = [...o.colour];
        if (o.foot && share >= 1 - (o.edge ?? FOOT_STRIP)) {
          if (o.foot === 'stripes' && Math.floor(x / 8) % 2) px = [40, 40, 40];
          if (o.foot === 'grain') px = px.map((c, k) => Math.max(0, Math.min(255, Math.round(c + (noise(i + k) - 0.5) * 24)))) as [number, number, number];
        }
      } else if (o.top && share < 1 / 3) px = [...o.top];
      else if (o.rest) px = [...o.rest];
      else px = [0, 1, 2].map((k) => Math.round(noise(i + k) * 255)) as [number, number, number];
      data[i] = px[0];
      data[i + 1] = px[1];
      data[i + 2] = px[2];
    }
  }
  return new Uint8Array(await sharp(data, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer());
}

describe("a set picture's foot (KI-783)", () => {
  it("reads a plain foot's colour at the picture's very edge", async () => {
    expect(await footOf(await picture({ plain: 0.1, colour: [250, 249, 249] }))).toBe(PAPER);
    expect(await footOf(await picture({ plain: 0.03, colour: [30, 34, 40] }))).toBe('#1e2228');
  });

  it('is not plain where something is drawn to the edge, even faintly', async () => {
    expect(await footOf(await picture({ plain: 0.1, colour: [250, 249, 249], foot: 'stripes' }))).toBeNull();
    expect(await footOf(await picture({ plain: 0.1, colour: [250, 249, 249], foot: 'grain' }))).toBeNull();
    // A drawing all the way down.
    expect(await footOf(await picture({ plain: 0, colour: [0, 0, 0] }))).toBeNull();
    expect(FOOT_PLAIN).toBeLessThan(2.3);
  });

  it('reads the picture as the stage shows it: one of another shape is cut to the frame first', async () => {
    // A 4:3 picture cover-fitted to 16:9 loses an eighth of its height at either end: its striped foot is not shown.
    const tall = await picture({ w: 1280, h: 960, plain: 0.3, colour: [250, 249, 249], foot: 'stripes', edge: 0.1 });
    expect(await footOf(tall)).toBe(PAPER);
    expect(await footOf(tall, 4 / 3)).toBeNull();
  });

  it("measures the set's light where its people stand, never the whole picture (sharp's stats() read the whole of it)", async () => {
    // A blue sky over a neutral floor: the floor is neutral and bright, so the cast is not graded at all.
    expect(await ambientOf(await picture({ plain: 0, colour: [0, 0, 0], top: [0, 0, 255], rest: [190, 190, 190] }))).toBeNull();
    // A warm floor under a neutral sky: graded warm.
    const warm = await ambientOf(await picture({ plain: 0, colour: [0, 0, 0], top: [128, 128, 128], rest: [200, 150, 90] }));
    expect(warm).not.toBeNull();
    expect(warm!.r).toBeGreaterThan(warm!.b);
  });
});

describe('the camera looks below a picture as far as its set carries the foot down (KI-783)', () => {
  const two = () => stage({ actors: [actor('a', 0.4), actor('b', 0.6)] });

  it('a floor at the foot of its picture: shown as composed only by looking below the picture', () => {
    const plain = toSetScale(two(), VAULT);
    const k = plain.params.camera.keys[0]!;
    // At the zoom limit, looking as far down as the picture goes, short of where the staging was composed.
    expect(k.zoom).toBe(RENDER_LIMITS.maxZoom);
    expect(k.y).toBe(cameraRoomOf(k.zoom).room);
    expect(plain.past).toBeGreaterThan(0.04);
    expect(screenY(plain.params, VAULT.y)).toBeGreaterThan(0.85);
    // Carried down far enough, the camera looks where the staging was composed: the people higher in the frame.
    const carried = toSetScale(two(), VAULT);
    const footed = toSetScale(stage({ actors: [actor('a', 0.4), actor('b', 0.6)] }, { foot: 0.07 }), VAULT);
    expect(footed.past).toBe(carried.past);
    const f = footed.params.camera.keys[0]!;
    expect(f.y).toBeCloseTo(cameraRoomOf(f.zoom).room + footed.past, 2);
    expect(f.y).toBeLessThanOrEqual(cameraRoomOf(f.zoom, footed.params.set).down);
    expect(screenY(footed.params, VAULT.y)).toBeLessThan(0.78);
    expect(valid(footed.params)).toBe(true);
    // Carried down less: as far as it goes.
    const short = toSetScale(stage({ actors: [actor('a', 0.4), actor('b', 0.6)] }, { foot: 0.02 }), VAULT).params.camera.keys[0]!;
    expect(short.y).toBeCloseTo(0.27, 3);
  });

  it('a floor higher in its picture never needs it', () => {
    expect(toSetScale(two(), MAIN).past).toBe(0);
    expect(toSetScale(two(), CAGES).past).toBe(0);
  });

  it('framing everyone, the punch-ins, the nudges off the narrator and his corner keep the camera looking below', () => {
    const footed = toSetScale(stage({ actors: [actor('a', 0.45), actor('b', 0.6)] }, { foot: 0.07 }), VAULT).params;
    const y = footed.camera.keys[0]!.y;
    expect(y).toBeGreaterThan(cameraRoomOf(2).room);
    // Everyone is in the frame as it is: the frame is not slid back up into the picture.
    expect(keepActorsInFrame(footed, () => 0.5).params.camera.keys[0]!.y).toBe(y);
    const bare = { ...footed, set: { ...footed.set, foot: undefined } };
    expect(keepActorsInFrame(bare, () => 0.5).params.camera.keys[0]!.y).toBe(cameraRoomOf(2).room);
    // A long hold: the punch-ins added about the camera's pose keep its look below.
    const held = ensureMotion(footed, 12_000, 2500, 'calm');
    expect(held.fixed).toBe(true);
    expect(held.params.camera.keys.length).toBeGreaterThan(1);
    for (const k of held.params.camera.keys) {
      const { room, down } = cameraRoomOf(k.zoom, held.params.set);
      expect(k.y).toBeGreaterThan(room);
      expect(k.y).toBeLessThanOrEqual(Math.min(y, down) + 1e-9);
    }
    expect(valid(held.params, 12_000)).toBe(true);
    // The nudges that keep the set's lines off the narrator: down as far as the foot, never up past the picture.
    const keys = footed.camera.keys;
    expect(shiftKeys(keys, { dx: 0, dy: 0.02, zf: 1 })).toBeNull();
    expect(shiftKeys(keys, { dx: 0, dy: 0.02, zf: 1 }, 0.07)![0]!.y).toBeCloseTo(y + 0.02, 6);
    expect(shiftKeys(keys, { dx: 0, dy: 0.1, zf: 1 }, 0.07)).toBeNull();
    expect(shiftKeys([{ ...keys[0]!, y: -0.25 }], { dx: 0, dy: -0.02, zf: 1 }, 0.07)).toBeNull();
  });

  it("keeping the narrator's corner clear keeps the camera looking below the picture", () => {
    const corner = narratorZone(0.62).reserved;
    // The basement's staff, the camera in on them and looking below the picture, one of them in his corner on screen.
    const staff = [actor('a', 0.36, { y: 0.93, height: 0.16 }), actor('b', 0.55, { y: 0.93, height: 0.16 })];
    const footed = stage({ actors: staff, camera: { keys: [{ atMs: 0, zoom: 2, x: 0, y: 0.299, ease: 'smooth' }] } }, { foot: 0.07 });
    expect(valid(footed)).toBe(true);
    expect(cornerFrames(footed, MS, corner, RENDER_LIMITS.fps, 'clear').length).toBeGreaterThan(0);
    const c = clearNarratorZone(footed, MS, corner, { fps: RENDER_LIMITS.fps });
    expect(c.cleared).toBe(true);
    expect(c.changed).toBe(true);
    // Looking left, and still as far down.
    const k = c.params.camera.keys[0]!;
    expect(k.x).toBeLessThan(0);
    expect(k.zoom).toBe(2);
    expect(k.y).toBe(0.299);
    expect(cornerFrames(c.params, MS, corner, RENDER_LIMITS.fps, 'clear')).toEqual([]);
  });
});

describe('a place carries its picture foot down where its shots need it (KI-783)', () => {
  const planned = (id: string, i: number, floor: string | undefined): PlannedScene => {
    const params = stage({ actors: [actor(`${id}-a`, 0.4), actor(`${id}-b`, 0.6)] }, floor ? { floor } : {});
    return { id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params, source: 'choreography', notes: [], needs: [], fallback: { params, needs: [] }, fallbackReasons: [] };
  };
  const scenes = [planned('SH067', 0, VAULT.label), planned('SH068', 1, VAULT.label), planned('SH069', 2, undefined), planned('SH070', 3, CAGES.label)];
  const build = (feet?: Map<string, string | null>) =>
    buildScenes({ planned: scenes, has: () => true, anchorPath: null, ambient: new Map(), ...(feet ? { feet } : {}), surfaces: new Map([[DEPOT, depot]]), maxHold: 60_000, motion: 'calm', grounded: true, spriteAspect: () => 0.5, places: { rooms: new Map(), vehicles: new Map() } });

  it("the depot's basement carries the paper down, in its colour; its other floors do not", () => {
    const built = build(new Map([[DEPOT, PAPER]]));
    const [a, b, main, cages] = built.final.map((x) => x.params as RenderStageParams);
    for (const p of [a!, b!]) {
      expect(p.set.foot).toBe(0.07);
      expect(p.set.colour).toBe(PAPER);
      for (const k of p.camera.keys) expect(k.y).toBeGreaterThan(cameraRoomOf(k.zoom).room);
      // Their people's feet framed at about three quarters of the frame, their hands well above the captions.
      for (const x of p.actors) {
        expect(screenY(p, x.y)).toBeLessThan(0.78);
        expect(screenY(p, x.y - x.height * 0.35)).toBeLessThan(BAND.y0);
      }
      expect(valid(p)).toBe(true);
    }
    for (const p of [main!, cages!]) {
      expect(p.set.foot).toBeUndefined();
      expect(p.set.colour).toBe('#ffffff');
    }
    expect(built.reports[0]!.notes.some((n) => /plain foot carried 0\.07 of the frame down.*KI-783/.test(n))).toBe(true);
    expect(built.reports[2]!.notes.some((n) => n.includes('KI-783'))).toBe(false);
  });

  it('nothing is carried down under a picture whose foot is not plain, or never read', () => {
    for (const feet of [undefined, new Map<string, string | null>(), new Map([[DEPOT, null]])]) {
      const built = build(feet);
      for (const x of built.final) expect((x.params as RenderStageParams).set.foot).toBeUndefined();
      const p = built.final[0]!.params as RenderStageParams;
      expect(p.camera.keys[0]!.y).toBeLessThanOrEqual(cameraRoomOf(p.camera.keys[0]!.zoom).room);
    }
  });

  it('as far as the most any shot of the place looks below it, and a little more, up to the render limit', () => {
    const floored = (y: number) => ({ f: { params: stage({ actors: [actor('a', 0.4), actor('b', 0.6)] }, { floor: VAULT.label }) }, stand: { ...VAULT, y }, sceneMs: MS });
    const feet = feetOf([floored(0.93), floored(0.96), null], new Map([[DEPOT, PAPER]]));
    const place = `${DEPOT}#floor:${VAULT.label}`;
    expect([...feet.keys()]).toEqual([place]);
    const one = feetOf([floored(0.93)], new Map([[DEPOT, PAPER]])).get(place)!.foot;
    expect(feet.get(place)!.foot).toBeGreaterThan(one);
    expect(feetOf([floored(0.99)], new Map([[DEPOT, PAPER]])).get(place)!.foot).toBeLessThanOrEqual(RENDER_LIMITS.stage.maxFoot);
    expect(feetOf([floored(0.6)], new Map([[DEPOT, PAPER]])).size).toBe(0);
  });
});

describe('keeping people in view leaves a camera that already shows them where it is (KI-785)', () => {
  it('loses no thousandth of the frame to floating point, at any offset the zoom allows', () => {
    // 0.5 + 0.299 − 0.5 is 0.29899… in floating point: truncated, 182 of the 499 offsets a zoom of 2 allows lost a
    // thousandth at each pass that kept the people in view (story 1: 64 shots' cameras moved toward the middle).
    for (let i = -240; i <= 240; i++) {
      const v = i / 1000;
      const p = stage({ actors: [actor('a', 0.5 + v, { y: 0.6 + v, height: 0.15 })], camera: { keys: [{ atMs: 0, zoom: 2, x: v, y: v, ease: 'smooth' }] } });
      const kept = keepActorsInFrame(p);
      expect([kept.params.camera.keys[0]!.x, kept.params.camera.keys[0]!.y, kept.changed]).toEqual([v, v, 0]);
    }
  });
});
