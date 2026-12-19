import { RenderStageParams, type StageActor, type StageCameraKey, type StageProp, type StagePropKey } from '@docengine/core';
import { FLIGHT_MOTION, propAt, propMirroredAt } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { INFORMATION_CHECKS } from '../sfx/checks.ts';
import {
  FLIGHT,
  FLYING_KINDS,
  SKY,
  aloftAt,
  aloftSpans,
  flies,
  flightCheck,
  flightReport,
  flightSpans,
  flightsCut,
  flightsDecided,
  flightsIn,
  flightsKept,
  flightsWholeAt,
  flyProps,
  hangingOn,
  landingsOf,
  loseFlights,
  pulledBack,
  skyOf,
  stagesFlight,
  tailFront,
  wideForFlight,
  type Flight,
  type FlightWas,
  type FlightsLost,
  type SetSky,
} from './flight.ts';

/**
 * KI-802 (SW-066): things that fly are staged in the sky. Story 1's storyboard has the stolen helicopter crossing the
 * skyline, hanging over the depot and lifting off its roof; every prop obeyed gravity, so none of it was staged, and
 * those shots came out as a place with nobody and nothing in it. Where a thing is in its place is the truth every shot
 * of the place shares: it is carried from shot to shot exactly, and never moved or resized for a camera.
 */

const YARD = 'cast/sets/set-depot-yard.png';
const OFFICE = 'cast/sets/set-office.png';
const UNREAD = 'cast/sets/set-not-measured.png';
/** An airfield: sky most of the way down its picture. */
const AIRFIELD = 'cast/sets/set-airfield.png';
const HELI = 'cast/props/helicopter.png';
const PLANE = 'cast/props/plane.png';
const BALLOON = 'cast/props/balloon.png';
const CAR = 'cast/props/car.png';
/** Story 1's roofs: open sky across the picture, a third of it deep. */
const OPEN: SetSky = { bottom: 0.33, open: 1 };
const KINDS: Record<string, string> = { [HELI]: 'helicopter', [PLANE]: 'aeroplane', [BALLOON]: 'hot-air balloon', [CAR]: 'car' };
const flight = (o: Partial<Flight> = {}): Flight => ({ kind: (sprite) => KINDS[sprite], sky: (bg) => (bg === YARD ? OPEN : bg === AIRFIELD ? { bottom: 0.8, open: 1 } : bg === OFFICE ? null : undefined), ...o });

const key = (atMs: number, x: number, y: number, o: Partial<StagePropKey> = {}): StagePropKey => ({ atMs, x, y, ...o });
/** An aircraft as the choreographer stages it: 0.5 of the frame tall on the ground, its path in `keys`. */
const flyer = (id: string, sprite: string, keys: StagePropKey[], o: Partial<StageProp> = {}): StageProp => ({ id, sprite, height: 0.5, keys, arc: 0, zIndex: 9, placement: 'flies', ...o });
const cam = (atMs: number, zoom = 1, x = 0, y = 0): StageCameraKey => ({ atMs, zoom, x, y, ease: 'smooth' });
const actor = (id: string, x: number): StageActor => ({ id, poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }], x, y: 0.95, height: 0.5, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10 });
const scene = (props: StageProp[], o: Partial<RenderStageParams> = {}) =>
  RenderStageParams.parse({ set: { background: YARD, colour: '#ffffff' }, actors: [], props, pops: [], shapes: [], camera: { keys: [cam(0)] }, effects: [], ...o });
const MS = 4000;
/** The yard's floor line, and where a thing 0.5 tall stands on it. */
const FLOOR = 0.95;
const GROUND_Y = 0.7;
/** In the yard's sky (0.02 to 0.32 of the picture) a thing 0.5 tall on the ground is 0.24 tall: 0.48 of its size. */
const AIR = { scale: 0.48 };
/** Across the sky, from beyond the left edge to beyond the right. */
const PAST = [key(0, -0.2, 0.1), key(MS, 1.2, 0.1)];
const placed = (p: RenderStageParams, f = flight(), o: Partial<Parameters<typeof flyProps>[2]> = {}) => flyProps(p, f, { floorY: FLOOR, sceneMs: MS, ...o });
/** Where the shot before left a drawing: hanging in the yard's sky unless said otherwise. */
const was = (o: Partial<FlightWas> = {}): FlightWas => ({ x: 0.6, y: 0.15, aloft: true, height: 0.5, scale: 0.48, flip: false, phase: 0, ...o });
const withCam = (p: RenderStageParams, ...keys: StageCameraKey[]): RenderStageParams => ({ ...p, camera: { keys } });

// ── The sky of a picture ─────────────────────────────────────────────────────────────────────────────────────────

/** A depth map (near = bright): each column's sky is `run(column)` of the height from the top (the far plane, 0), the rest near. */
function depth(width: number, height: number, run: (x: number) => number): Uint8Array {
  const d = new Uint8Array(width * height).fill(120);
  for (let x = 0; x < width; x++) for (let y = 0; y < Math.round(run(x) * height); y++) d[y * width + x] = 0;
  return d;
}

describe("a set's open sky, from its picture's depth map (skyOf)", () => {
  it('a roof under an open sky: the far plane from the top edge down, across the picture', () => {
    expect(skyOf(depth(240, 135, () => 1 / 3), 240, 135)).toEqual({ bottom: 0.333, open: 1 });
    // A larger picture reads the same.
    expect(skyOf(depth(960, 540, () => 1 / 3), 960, 540)).toEqual({ bottom: 0.333, open: 1 });
    // The far plane is 0 to 3 of 255; anything nearer is a thing.
    const haze = depth(240, 135, () => 1 / 3).map((v) => (v === 0 ? SKY.far : v));
    expect(skyOf(haze, 240, 135)).toEqual({ bottom: 0.333, open: 1 });
    expect(skyOf(haze.map((v) => (v === SKY.far ? SKY.far + 1 : v)), 240, 135)).toBeNull();
  });

  it('a room, a map and a forest edge show none', () => {
    // A room: its ceiling is nearer than its far wall, and nothing at its top edge is the far plane.
    expect(skyOf(depth(240, 135, () => 0), 240, 135)).toBeNull();
    // A forest edge: sky through the branches of a third of its width.
    expect(skyOf(depth(240, 135, (x) => (x < 75 ? 0.4 : 0)), 240, 135)).toBeNull();
    // A wall with a window: one column more of its width closed at the top than may stand into a sky, and one fewer.
    const closed = Math.floor(SKY.across * 239) + 1;
    expect(skyOf(depth(240, 135, (x) => (x < 240 - closed ? 0.4 : 0)), 240, 135)).toBeNull();
    expect(skyOf(depth(240, 135, (x) => (x <= 240 - closed ? 0.4 : 0)), 240, 135)).toEqual({ bottom: 0.4, open: 0.654 });
  });

  it('a strip of sky over the roofs is too shallow to fly in', () => {
    expect(skyOf(depth(240, 135, () => 0.08), 240, 135)).toBeNull();
    expect(skyOf(depth(240, 135, () => 0.18), 240, 135)).toEqual({ bottom: 0.178, open: 1 });
  });

  it('a mast or a tree top standing into the sky is flown in front of; a skyline of them is the skyline', () => {
    // Under `across` of the columns reach up into the sky: its bottom is the open sky's.
    expect(skyOf(depth(240, 135, (x) => (x % 10 < 3 ? 0.05 : 1 / 3)), 240, 135)).toEqual({ bottom: 0.333, open: 1 });
    // Over it: the sky ends where they do, which is too shallow.
    expect(skyOf(depth(240, 135, (x) => (x % 10 < 4 ? 0.05 : 1 / 3)), 240, 135)).toBeNull();
  });

  it('nothing is said of a depth map that is not the picture', () => {
    expect(skyOf(new Uint8Array(10), 240, 135)).toBeNull();
    expect(skyOf(new Uint8Array(0), 0, 0)).toBeNull();
  });
});

// ── Which way a helicopter faces ─────────────────────────────────────────────────────────────────────────────────

/** A drawing's alpha: boxes of drawn pixels ([x0, y0, x1, y1), px). */
function alpha(width: number, height: number, boxes: readonly (readonly [number, number, number, number])[]): Uint8Array {
  const a = new Uint8Array(width * height);
  for (const [x0, y0, x1, y1] of boxes) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) a[y * width + x] = 255;
  return a;
}
const mirrored = (a: Uint8Array, width: number, height: number) => {
  const out = new Uint8Array(a.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) out[y * width + (width - 1 - x)] = a[y * width + x]!;
  return out;
};

describe("which way a helicopter's drawing faces, from its shape (tailFront)", () => {
  // A cabin at the left, a rotor over it reaching past the nose, a boom, a fin and a tail rotor to the right.
  const HELICOPTER = [
    [20, 40, 100, 110],
    [5, 28, 150, 32],
    [100, 60, 180, 70],
    [170, 35, 185, 80],
  ] as const;

  it('its front is the side of its cabin with far less drawn far beyond it: the tail is the other', () => {
    const a = alpha(200, 120, HELICOPTER);
    expect(tailFront(a, 200, 120)).toBe('left');
    expect(tailFront(mirrored(a, 200, 120), 200, 120)).toBe('right');
  });

  it('a tall fin is not taken for the cabin', () => {
    // The fin's columns are fuller than the cabin's, and few: the cabin is the heaviest run of full columns.
    const a = alpha(200, 120, [...HELICOPTER, [170, 20, 185, 95]]);
    expect(tailFront(a, 200, 120)).toBe('left');
  });

  it('says nothing of a shape with no tail by far: head on, two rotors in tandem, a box', () => {
    expect(tailFront(alpha(200, 120, [[60, 30, 140, 110]]), 200, 120)).toBeUndefined();
    expect(tailFront(alpha(200, 120, [[60, 40, 140, 110], [10, 60, 60, 70], [140, 60, 190, 70]]), 200, 120)).toBeUndefined();
    expect(tailFront(new Uint8Array(200 * 120), 200, 120)).toBeUndefined();
    expect(tailFront(new Uint8Array(5), 200, 120)).toBeUndefined();
  });
});

// ── Where it can fly ─────────────────────────────────────────────────────────────────────────────────────────────

describe('which flights can be flown (flightsDecided)', () => {
  it('a scene with nothing asked to fly is as it was', () => {
    const p = scene([{ ...flyer('p1', CAR, [key(0, 0.5, 0.9)]), placement: 'rests' }]);
    expect(flightsDecided(p, flight()).params).toBe(p);
  });

  it('an aircraft over a set that shows open sky stays in the air, for flyProps to place', () => {
    const p = scene([flyer('p1', HELI, PAST)]);
    const r = flightsDecided(p, flight(), { room: false, painted: new Set() });
    expect(r).toMatchObject({ notes: [], grounded: 0, left: 0 });
    expect(r.params.props[0]).toEqual(p.props[0]);
  });

  it('a car or a box asked to fly is under gravity again, and so is any flight in a render that stages none', () => {
    const p = scene([flyer('p1', CAR, PAST.map((k) => ({ ...k, scale: 0.5 })), { flip: true })]);
    const r = flightsDecided(p, flight());
    expect(r.params.props[0]).toEqual({ id: 'p1', sprite: CAR, height: 0.5, keys: [key(0, -0.2, 0.1), key(MS, 1.2, 0.1)], arc: 0, zIndex: 9, placement: 'moves' });
    expect(r.notes).toEqual(['prop p1 (car) is no aircraft: it stays on the ground (KI-802)']);
    expect(r).toMatchObject({ grounded: 0, left: 0 });
    const none = flightsDecided(scene([flyer('p1', HELI, [key(0, 0.5, 0.1)])]), null);
    expect(none.params.props[0]!.placement).toBe('rests');
    expect(none.notes).toEqual(['prop p1 (helicopter) cannot be flown in this render: it stays on the ground (KI-802)']);
  });

  it('never in a room, and never where the set has that aircraft painted in: left out', () => {
    const p = scene([flyer('p1', HELI, PAST)]);
    const room = flightsDecided(p, flight(), { room: true });
    expect(room.params.props).toEqual([]);
    expect(room).toMatchObject({ left: 1, grounded: 0, notes: ['prop p1 (helicopter) left out: no helicopter flies inside a room (KI-802)'] });
    const painted = flightsDecided(p, flight(), { painted: new Set(['helicopter']) });
    expect(painted).toMatchObject({ left: 1, notes: ['prop p1 (helicopter) left out: the set already has its helicopter painted in (KI-802)'] });
    // Another kind painted in is not it.
    expect(flightsDecided(p, flight(), { painted: new Set(['car']) }).params.props).toHaveLength(1);
    // Asked of each drawing (KI-803: a picture has what its words have in it, whatever its reading names).
    const asked: [string, string][] = [];
    const byWords = flightsDecided(p, flight(), { painted: (sprite, kind) => (asked.push([sprite, kind]), true) });
    expect(byWords).toMatchObject({ left: 1, notes: ['prop p1 (helicopter) left out: the set already has its helicopter painted in (KI-802)'] });
    expect(asked).toEqual([[HELI, 'helicopter']]);
    expect(flightsDecided(p, flight(), { painted: () => false }).params.props).toHaveLength(1);
  });

  it('where the set shows no open sky it stands where its path touches the ground, and is left out where it never does', () => {
    const takeOff = scene([flyer('p1', HELI, [key(0, 0.4, 0.85), key(3000, 1.2, 0.1)])], { set: { background: OFFICE, colour: '#ffffff' } });
    const down = flightsDecided(takeOff, flight());
    expect(down.params.props[0]).toMatchObject({ placement: 'rests', keys: [key(0, 0.4, 0.85)] });
    expect(down).toMatchObject({ grounded: 1, left: 0, notes: ['prop p1 (helicopter) cannot fly here (its set shows no open sky): it stands on the ground where its path touches it (KI-802)'] });
    const past = flightsDecided(scene([flyer('p1', HELI, PAST)], { set: { background: OFFICE, colour: '#ffffff' } }), flight());
    expect(past.params.props).toEqual([]);
    expect(past).toMatchObject({ grounded: 0, left: 1 });
    // A set whose sky was not measured is the same, and says so.
    const unread = flightsDecided(scene([flyer('p1', HELI, PAST)], { set: { background: UNREAD, colour: '#ffffff' } }), flight());
    expect(unread).toMatchObject({ left: 1, notes: ["prop p1 (helicopter) cannot fly here (its set's sky was not read): left out (KI-802)"] });
  });

  it('an aircraft that never leaves the ground in the shot is on it as it was staged, as any vehicle', () => {
    // One taxied along the ground keeps its path; nothing of flight is left on it.
    const taxi = flightsDecided(scene([flyer('p1', HELI, [key(0, 0.3, 0.85, { scale: 0.9 }), key(2000, 0.6, 0.9)], { flip: true, turns: [1000] })]), flight());
    expect(taxi.params.props[0]).toEqual({ id: 'p1', sprite: HELI, height: 0.5, keys: [key(0, 0.3, 0.85), key(2000, 0.6, 0.9)], arc: 0, zIndex: 9, placement: 'moves' });
    expect(taxi).toMatchObject({ grounded: 0, left: 0, notes: ['prop p1 (helicopter) never leaves the ground in this shot: it moves along it (KI-802)'] });
    const stands = flightsDecided(scene([flyer('p1', HELI, [key(0, 0.3, 0.85)])]), flight());
    expect(stands.params.props[0]).toMatchObject({ placement: 'rests', keys: [key(0, 0.3, 0.85)] });
    expect(stands.notes).toEqual(['prop p1 (helicopter) never leaves the ground in this shot: it stands on it (KI-802)']);
  });

  it('on an insert card it is shown still, where the card has it', () => {
    const card = scene([flyer('p1', HELI, [key(0, -0.2, 0.1), key(1000, 0.5, 0.5), key(2000, 1.2, 0.1)])], { set: { colour: '#ffffff', pattern: 'sunburst' } });
    const r = flightsDecided(card, flight());
    expect(r.params.props[0]).toMatchObject({ placement: 'rests', keys: [key(0, 0.5, 0.5)] });
    expect(r).toMatchObject({ grounded: 0, left: 0, notes: [] });
  });
});

// ── How it is flown ──────────────────────────────────────────────────────────────────────────────────────────────

describe('a flight placed in the sky of its set (flyProps)', () => {
  it("across the sky: inside the picture's sky, far off, level, behind the people", () => {
    const r = placed(scene([flyer('p1', HELI, PAST, { zIndex: 30, landing: 'bounce', arc: 40 })]));
    // The sky from 0.02 under the frame's top to 0.01 over its bottom at 0.33; 0.8 of that is less than 0.6 of 0.5.
    expect(r.params.props[0]).toEqual({
      id: 'p1',
      sprite: HELI,
      height: 0.5,
      keys: [key(0, -0.2, 0.156, AIR), key(MS, 1.2, 0.156, AIR)],
      arc: 0,
      landing: 'none',
      zIndex: 9,
      placement: 'flies',
      flight: { bob: 0.03 },
    });
    expect(r.left).toBe(0);
    expect(r.notes).toEqual(["prop p1 (helicopter) flies in the set's open sky (above 0.33 of the picture), 48% of its size on the ground, as drawn: which way its drawing faces is not known (KI-802)"]);
  });

  it('the staged heights are laid onto the sky the picture has, its rise and fall inside it', () => {
    const at = (staged: number[], bg = YARD) => placed(scene([flyer('p1', HELI, staged.map((y, i) => key(i * 1000, 0.5, y)))], { set: { background: bg, colour: '#ffffff' } })).params.props[0]!;
    // 0.05 is the top of it, 0.3 the bottom; beyond either is the same.
    expect(at([0.05, 0.175, 0.3]).keys.map((k) => k.y)).toEqual([0.147, 0.17, 0.193]);
    expect(at([0, 0.45]).keys.map((k) => k.y)).toEqual([0.147, 0.193]);
    // In the renderer's hands, at the top of its swing and at the bottom, it is under the frame's top and over the skyline.
    for (const staged of [0.05, 0.3]) {
      const hover = at([staged]);
      for (let ms = 0; ms <= FLIGHT_MOTION.bobMs; ms += 50) {
        const s = propAt(hover, ms, 'calm')!;
        const drawn = hover.height * s.scale;
        const centre = s.y - s.bounce * drawn;
        expect(centre - drawn / 2).toBeGreaterThanOrEqual(FLIGHT.margin.top - 0.001);
        expect(centre + drawn / 2).toBeLessThanOrEqual(OPEN.bottom - FLIGHT.margin.bottom + 0.001);
      }
    }
    // A picture that is sky most of the way down: never lower than the middle of it (its people stand below).
    const deep = at([0.05, 0.3], AIRFIELD);
    expect(deep.keys).toEqual([key(0, 0.5, 0.179, { scale: 0.6 }), key(1000, 0.5, 0.341, { scale: 0.6 })]);
    expect(deep.keys[1]!.y + deep.height * 0.6 * (0.5 + 0.03)).toBeCloseTo(FLIGHT.lowest, 6);
  });

  it('beyond an edge it is wholly out of the picture; inside it, wholly in it', () => {
    const wide = (x: number, shape?: number) => placed(scene([flyer('p1', HELI, [key(0, x, 0.1)])]), flight(), shape ? { aspect: () => shape } : {}).params.props[0]!.keys[0]!.x;
    // 0.24 tall in the air, a drawing 1.5 times as wide as tall: 0.101 of the frame's width to each side of its centre.
    expect(wide(0.02, 1.5)).toBe(0.101);
    expect(wide(0.99, 1.5)).toBe(0.899);
    expect(wide(0.5, 1.5)).toBe(0.5);
    expect(wide(0, 1.5)).toBe(-0.131);
    expect(wide(1, 1.5)).toBe(1.131);
    expect(wide(-0.3, 1.5)).toBe(-0.3);
    // A drawing whose shape is not known is taken to be a wide one where it must be out of the picture: twice as wide as tall.
    expect(wide(0)).toBe(-0.165);
    expect(wide(1)).toBe(1.165);
  });

  it('never wider than half the picture', () => {
    // A drawing four times as wide as tall: 0.222 tall in the air, not 0.24, and so 0.25 of the frame's width to each side.
    const r = placed(scene([flyer('p1', HELI, [key(0, 0.1, 0.1)])]), flight(), { aspect: () => 4 }).params.props[0]!;
    expect(r.keys[0]).toMatchObject({ x: 0.25, scale: 0.444 });
  });

  it('nose first on every leg: mirrored where its drawing faces the other way than it goes, turned round where it goes back', () => {
    const facing = (front: 'left' | 'right' | 'none', keys: StagePropKey[], sprite = HELI) => {
      const p = placed(scene([flyer('p1', sprite, keys)]), flight({ front: () => front })).params.props[0]!;
      return { flip: p.flip ?? false, turns: p.turns ?? [] };
    };
    const back = [key(0, 1.2, 0.1), key(MS, -0.2, 0.1)];
    expect(facing('left', PAST)).toEqual({ flip: true, turns: [] });
    expect(facing('right', PAST)).toEqual({ flip: false, turns: [] });
    expect(facing('right', back)).toEqual({ flip: true, turns: [] });
    expect(facing('left', back)).toEqual({ flip: false, turns: [] });
    // In by one side and back out by it: it turns round where it goes back.
    const inAndOut = [key(0, -0.2, 0.1), key(2000, 0.5, 0.1), key(MS, -0.2, 0.1)];
    expect(facing('left', inAndOut)).toEqual({ flip: true, turns: [2000] });
    expect(facing('right', inAndOut)).toEqual({ flip: false, turns: [2000] });
    // The renderer mirrors it by that: nose first each way.
    const there = placed(scene([flyer('p1', HELI, inAndOut)]), flight({ front: () => 'left' }));
    expect([0, 1999, 2000, MS].map((ms) => propMirroredAt(there.params.props[0]!, ms))).toEqual([true, true, false, false]);
    expect(there.notes[0]).toContain('mirrored to go nose first, turning round 1 time(s)');
    // It hangs, then leaves: it faces the way it will go from the start.
    expect(facing('left', [key(0, 0.5, 0.1), key(1000, 0.5, 0.1), key(MS, 1.2, 0.1)])).toEqual({ flip: true, turns: [] });
    // A climb straight up is no leg to face; nor has one that hangs in one spot, or has no front, a way to go.
    expect(facing('left', [key(0, 0.5, 0.85), key(2000, 0.5, 0.1)])).toEqual({ flip: false, turns: [] });
    expect(facing('left', [key(0, 0.5, 0.1)])).toEqual({ flip: false, turns: [] });
    expect(facing('none', PAST)).toEqual({ flip: false, turns: [] });
    // What the staging said of its facing is not kept: the path says.
    const r = placed(scene([flyer('p1', HELI, PAST, { flip: true, turns: [500] })]), flight({ front: () => 'right' }));
    expect(r.params.props[0]!.flip).toBeUndefined();
    expect(r.params.props[0]!.turns).toBeUndefined();
    expect(placed(scene([flyer('p1', HELI, PAST)]), flight({ front: () => 'left' })).notes[0]).toContain('mirrored to go nose first');
    // A balloon has no front, whatever anyone says of its drawing: it is never mirrored and never "as drawn".
    expect(facing('left', inAndOut, BALLOON)).toEqual({ flip: false, turns: [] });
    expect(placed(scene([flyer('p1', BALLOON, PAST)])).notes[0]).not.toContain('not known');
  });

  it('a key on the ground is a take-off or a landing: on the floor line at its full size', () => {
    const r = placed(scene([flyer('p1', HELI, [key(0, 0.5, 0.85), key(1500, 0.6, 0.2), key(MS, 1.2, 0.1)])]));
    expect(r.params.props[0]!.keys).toEqual([key(0, 0.5, GROUND_Y), key(1500, 0.6, 0.175, AIR), key(MS, 1.2, 0.156, AIR)]);
    expect(r.params.props[0]!.flight).toEqual({ bob: 0.03, groundY: GROUND_Y });
    expect(r.notes[0]).toContain('from or to the ground');
    // It stands on the floor line and is whole in the picture; the renderer draws it at its full size there.
    const at = propAt(r.params.props[0]!, 0, 'calm')!;
    expect(at.y + (0.5 * at.scale) / 2).toBeCloseTo(FLOOR, 6);
    expect(aloftAt(r.params.props[0]!, r.params.props[0]!.keys[0]!.y)).toBe(false);
    expect(aloftAt(r.params.props[0]!, r.params.props[0]!.keys[1]!.y)).toBe(true);
    // A landing ends the same way.
    const land = placed(scene([flyer('p1', HELI, [key(0, -0.2, 0.1), key(3000, 0.4, 0.9)])]));
    expect(land.params.props[0]!.keys[1]).toEqual(key(3000, 0.4, GROUND_Y));
  });

  it('a take-off starts where the drawing last came to rest in the place; nothing comes to rest over what the narrator keeps clear', () => {
    const up = [key(0, 0.5, 0.85), key(3000, 1.2, 0.1)];
    const from = (o: Partial<Parameters<typeof flyProps>[2]>) => placed(scene([flyer('p1', HELI, up)]), flight(), { aspect: () => 1, ...o }).params.props[0]!.keys[0]!;
    expect(from({ rested: () => 0.3 })).toEqual(key(0, 0.3, GROUND_Y));
    // 0.5 tall and as wide as tall: 0.141 of the frame's width to each side.
    expect(from({ rested: () => 0.05 }).x).toBe(0.141);
    // His corner reaches 0.25 across, from 0.45 down: standing, it is right of it.
    const clear = { x1: 0.25, y0: 0.45 };
    expect(from({ rested: () => 0.05, clear }).x).toBe(0.391);
    // In the yard's shallow sky it hangs well above his corner: it may hang over it.
    const hangs = (bg: string, y: number) => placed(scene([flyer('p1', HELI, [key(0, 0.1, y)])], { set: { background: bg, colour: '#ffffff' } }), flight(), { clear, aspect: () => 1.6 }).params.props[0]!.keys[0]!.x;
    expect(hangs(YARD, 0.3)).toBe(0.108);
    // Low in a deep sky its underside reaches down into his corner: it hangs right of it. High in that sky it does not.
    expect(hangs(AIRFIELD, 0.3)).toBe(0.385);
    expect(hangs(AIRFIELD, 0.05)).toBe(0.135);
  });

  it('standing before it lifts off, it stands where it stood: the keys that hold it there follow the first (KI-803)', () => {
    // Staged to wait 1.2 s at 0.5 and lift off; the place has the drawing at 0.3.
    const hold = [key(0, 0.5, 0.85), key(1200, 0.5, 0.85), key(MS, 1.2, 0.1)];
    const keys = (path: StagePropKey[], o: Partial<Parameters<typeof flyProps>[2]> = {}) => placed(scene([flyer('p1', HELI, path)]), flight(), { aspect: () => 1, ...o }).params.props[0]!.keys;
    expect(keys(hold, { rested: () => 0.3 }).slice(0, 2)).toEqual([key(0, 0.3, GROUND_Y), key(1200, 0.3, GROUND_Y)]);
    // It slid 0.2 along the ground to its staged spot before lifting off, when only the first key was moved.
    expect(keys(hold, { rested: () => 0.3 })[2]!.x).toBe(keys(hold)[2]!.x);
    // A place that never had it: it waits where it is staged.
    expect(keys(hold).slice(0, 2)).toEqual([key(0, 0.5, GROUND_Y), key(1200, 0.5, GROUND_Y)]);
    // A key that takes it along the ground is a move, not a wait: it goes where that key has it.
    const taxi = keys([key(0, 0.5, 0.85), key(1200, 0.7, 0.85), key(MS, 1.2, 0.1)], { rested: () => 0.3 });
    expect(taxi.slice(0, 2)).toEqual([key(0, 0.3, GROUND_Y), key(1200, 0.7, GROUND_Y)]);
    // One that never leaves the ground in what is left of its path stays where it stood throughout.
    expect(keys([key(0, 0.5, 0.85), key(2000, 0.5, 0.85), key(3000, 0.51, 0.85), key(MS, 1.2, 0.1)], { rested: () => 0.3 }).slice(0, 3).map((k) => k.x)).toEqual([0.3, 0.3, 0.3]);
  });

  it('flying in, it comes down where the drawing last came to rest in the place: its pad (KI-803)', () => {
    const keys = (path: StagePropKey[], o: Partial<Parameters<typeof flyProps>[2]> = {}) => placed(scene([flyer('p1', HELI, path)]), flight(), { aspect: () => 1, ...o }).params.props[0]!.keys;
    const down = [key(0, -0.2, 0.1), key(3000, 0.6, 0.9)];
    expect(keys(down, { rested: () => 0.3 })[1]).toEqual(key(3000, 0.3, GROUND_Y));
    // The keys that keep it there after it is down follow it.
    expect(keys([key(0, -0.2, 0.1), key(2500, 0.6, 0.9), key(MS, 0.6, 0.9)], { rested: () => 0.3 }).slice(1)).toEqual([key(2500, 0.3, GROUND_Y), key(MS, 0.3, GROUND_Y)]);
    // One it drives on to after landing is where that key has it.
    expect(keys([key(0, -0.2, 0.1), key(2500, 0.6, 0.9), key(MS, 0.8, 0.9)], { rested: () => 0.3 }).slice(1).map((k) => k.x)).toEqual([0.3, 0.8]);
    // A place that never had it: it lands where it is staged.
    expect(keys(down)[1]).toEqual(key(3000, 0.6, GROUND_Y));
  });

  it("a spot of the place is one aircraft's: two of a drawing never share a pad, and none comes down on one standing there (KI-803)", () => {
    const down = (x: number) => [key(0, -0.2, 0.1), key(3000, x, 0.9)];
    const ends = (props: StageProp[], rested: number | readonly number[] | undefined) => placed(scene(props), flight(), { aspect: () => 1, rested: () => rested }).params.props.map((p) => p.keys[p.keys.length - 1]!.x);
    const two = () => [flyer('p1', HELI, down(0.6)), flyer('p2', HELI, down(0.7))];
    // Two spots: each flyer takes one, in the order the place has them.
    expect(ends(two(), [0.3, 0.8])).toEqual([0.3, 0.8]);
    // One spot: the first takes it and the second lands where it is staged (both came down on it, one drawn over the other).
    expect(ends(two(), [0.3])).toEqual([0.3, 0.7]);
    expect(ends(two(), 0.3)).toEqual([0.3, 0.7]);
    // A copy of the drawing stands on the spot in this shot: it is taken, and the flyer lands where it is staged.
    const standing = (x: number): StageProp => ({ id: 'p0', sprite: HELI, height: 0.5, keys: [key(0, x, GROUND_Y)], arc: 0, zIndex: 9, placement: 'rests' });
    expect(ends([standing(0.32), flyer('p1', HELI, down(0.7))], [0.3])).toEqual([0.32, 0.7]);
    // One standing elsewhere leaves the spot free; another drawing standing on it does too (it is not this one's spot).
    expect(ends([standing(0.5), flyer('p1', HELI, down(0.7))], [0.3])).toEqual([0.5, 0.3]);
    expect(ends([{ ...standing(0.3), sprite: CAR }, flyer('p1', HELI, down(0.7))], [0.3])).toEqual([0.3, 0.3]);
  });

  it('an aeroplane never hangs still in the air: it flies through', () => {
    // Staged as a stop in the sky: in from beyond the edge behind it, out past the one ahead, over the whole shot.
    const hung = placed(scene([flyer('p1', PLANE, [key(0, 0.5, 0.1)])]));
    expect(hung.params.props[0]!.keys).toEqual([key(0, -0.165, 0.153, AIR), key(MS, 1.165, 0.153, AIR)]);
    expect(hung.params.props[0]!.flight).toEqual({ bob: 0.01 });
    // Staged to come in and stop: it flies on out.
    const stops = placed(scene([flyer('p1', PLANE, [key(0, 1.2, 0.1), key(2000, 0.4, 0.1)])], { actors: [actor('pilot', 0.5)] }));
    expect(stops.params.props[0]!.keys.map((k) => [k.atMs, k.x])).toEqual([[0, 1.2], [2000, -0.165]]);
    // Its drawing's front says which way, where its path does not.
    expect(placed(scene([flyer('p1', PLANE, [key(0, 0.5, 0.1)])]), flight({ front: () => 'left' })).params.props[0]!.keys.map((k) => k.x)).toEqual([1.165, -0.165]);
    // Staged at one spot late in a shot its people are in: it takes 2.5 s to cross, at least.
    const late = placed(scene([flyer('p1', PLANE, [key(3500, 0.5, 0.1)])], { actors: [actor('pilot', 0.5)] }));
    expect(late.params.props[0]!.keys.map((k) => [k.atMs, k.x])).toEqual([[MS - FLIGHT.crossMs, -0.165], [MS, 1.165]]);
    // A landing and a take-off are as staged; a helicopter may hang where it is put.
    expect(placed(scene([flyer('p1', PLANE, [key(0, -0.2, 0.1), key(3000, 0.5, 0.9)])])).params.props[0]!.keys.map((k) => k.x)).toEqual([-0.2, 0.5]);
    expect(placed(scene([flyer('p1', HELI, [key(0, 0.5, 0.1)])])).params.props[0]!.keys).toEqual([key(0, 0.5, 0.156, AIR)]);
  });

  it('nothing comes on out of thin air: what is inside the picture at its first key is there from the first frame', () => {
    // Staged late at one spot: there from the start.
    expect(placed(scene([flyer('p1', HELI, [key(1000, 0.5, 0.1)])])).params.props[0]!.keys).toEqual([key(0, 0.5, 0.156, AIR)]);
    // It hangs there until its path sets off.
    const sets = placed(scene([flyer('p1', HELI, [key(1000, 0.5, 0.1), key(3000, 1.2, 0.1)])], { actors: [actor('pilot', 0.5)] }));
    expect(sets.params.props[0]!.keys).toEqual([key(0, 0.5, 0.156, AIR), key(1000, 0.5, 0.156, AIR), key(3000, 1.2, 0.156, AIR)]);
    // One that comes in from beyond an edge comes in when it is staged to.
    const late = placed(scene([flyer('p1', HELI, [key(1000, -0.2, 0.1), key(3000, 0.5, 0.1)])], { actors: [actor('pilot', 0.5)] }));
    expect(late.params.props[0]!.keys.map((k) => k.atMs)).toEqual([1000, 3000]);
  });

  it("a shot with nobody on its stage is its flight's: the flight fills it", () => {
    const times = (keys: StagePropKey[], actors: StageActor[] = []) => placed(scene([flyer('p1', HELI, keys)], { actors })).params.props[0]!.keys.map((k) => k.atMs);
    // In from beyond an edge and out past one: over the whole shot.
    expect(times([key(500, -0.2, 0.1), key(2500, 1.2, 0.1)])).toEqual([0, MS]);
    expect(times([key(500, -0.2, 0.1), key(1500, 0.5, 0.1), key(2500, -0.2, 0.1)])).toEqual([0, 2000, MS]);
    // A take-off that leaves the picture: from when it is staged to the shot's end.
    expect(times([key(0, 0.5, 0.85), key(1000, 0.5, 0.1), key(2000, 1.2, 0.1)])).toEqual([0, 2000, MS]);
    // With people on the stage the shot is theirs too: as staged.
    expect(times([key(500, -0.2, 0.1), key(2500, 1.2, 0.1)], [actor('pilot', 0.5)])).toEqual([500, 2500]);
  });

  it('at a cut within one place it carries on exactly from where the shot before left it', () => {
    const up = [key(0, 0.5, 0.85), key(2000, 0.5, 0.1), key(MS, 1.2, 0.1)];
    // Left hanging in the air: it does not take off again. Where it was, the size it was, its rise and fall carried on.
    const aloft = placed(scene([flyer('p1', HELI, up)]), flight(), { wasAt: () => was({ phase: 700 }) });
    expect(aloft.params.props[0]!.keys).toEqual([key(0, 0.6, 0.15, AIR), key(MS, 1.2, 0.156, AIR)]);
    expect(aloft.params.props[0]!.flight).toEqual({ bob: 0.03, phase: 700 });
    expect(aloft.notes[0]).toContain('carrying on from where the shot before left it in the air');
    // The ground its last shot had it take off from is still its ground: its swing dies away over the same line.
    expect(placed(scene([flyer('p1', HELI, up)]), flight(), { wasAt: () => was({ ground: GROUND_Y }) }).params.props[0]!.flight).toEqual({ bob: 0.03, groundY: GROUND_Y });
    // Drawn at another size by the shot before (its staging's scale on the set): it stays that size, standing and in the air.
    const sized = placed(scene([flyer('p1', HELI, PAST)]), flight(), { wasAt: () => was({ height: 0.4, scale: 0.6 }) }).params.props[0]!;
    expect(sized.height).toBe(0.4);
    expect(sized.keys).toEqual([key(0, 0.6, 0.15, { scale: 0.6 }), key(MS, 1.2, 0.156, { scale: 0.6 })]);
    // Left standing on the ground, staged in the air from the start: it lifts off from where it stood.
    const standing = was({ x: 0.3, y: GROUND_Y, aloft: false, scale: 1 });
    const stood = placed(scene([flyer('p1', HELI, [key(0, 0.5, 0.1), key(MS, 1.2, 0.1)])]), flight(), { wasAt: () => standing });
    expect(stood.params.props[0]!.keys).toEqual([key(0, 0.3, GROUND_Y), key(FLIGHT.climbMs, 0.5, 0.156, AIR), key(MS, 1.2, 0.156, AIR)]);
    expect(stood.params.props[0]!.flight).toEqual({ bob: 0.03, groundY: GROUND_Y });
    expect(stood.notes[0]).toContain('lifting off from where the shot before left it standing');
    // Staged coming in from beyond an edge: it is here already, and flies on from where it stands.
    const here = placed(scene([flyer('p1', HELI, PAST)]), flight(), { wasAt: () => standing });
    expect(here.params.props[0]!.keys).toEqual([key(0, 0.3, GROUND_Y), key(MS, 1.2, 0.156, AIR)]);
    // Staged from the ground anyway: from where it stood, not from where it once rested.
    const same = placed(scene([flyer('p1', HELI, up)]), flight(), { wasAt: () => standing, rested: () => 0.8 });
    expect(same.params.props[0]!.keys[0]).toEqual(key(0, 0.3, GROUND_Y));
  });

  it('at a cut within one place, standing where the shot before left it: it hops to where it lands, or has landed already (KI-803)', () => {
    const standing = was({ x: 0.3, y: GROUND_Y, aloft: false, scale: 1 });
    const of = (path: StagePropKey[]) => placed(scene([flyer('p1', HELI, path)]), flight(), { wasAt: () => standing });
    // Staged flying in to land across the place: up from where it stands, over, and down there (never slid along the ground).
    const hop = of([key(0, -0.2, 0.1), key(MS, 0.65, 0.9)]);
    expect(hop.params.props[0]!.keys).toEqual([key(0, 0.3, GROUND_Y), key(MS / 2, 0.475, 0.156, AIR), key(MS, 0.65, GROUND_Y)]);
    expect(hop.notes[0]).toContain('hopping over from where the shot before left it standing');
    // Staged landing about where it stands: it has landed. It stays there, and drives on from there where staged to.
    const there = of([key(0, -0.2, 0.1), key(MS, 0.33, 0.9)]);
    expect(there.params.props[0]!.keys).toEqual([key(0, 0.3, GROUND_Y), key(MS, 0.3, GROUND_Y)]);
    expect(there.notes[0]).toContain('standing where the shot before left it, about where this shot lands it');
    expect(of([key(0, -0.2, 0.1), key(2000, 0.33, 0.9), key(MS, 0.6, 0.9)]).params.props[0]!.keys).toEqual([key(0, 0.3, GROUND_Y), key(2000, 0.3, GROUND_Y), key(MS, 0.6, GROUND_Y)]);
  });

  it('in the air at the cut and coming down in this shot: it lands on this floor at its size here, as drawn at the cut (KI-803)', () => {
    // Left in the air drawn 0.24 tall (0.6 at 0.4) by a shot of another floor of the picture; staged here 0.5 tall.
    const down = placed(scene([flyer('p1', HELI, [key(0, 0.5, 0.1), key(MS, 0.6, 0.9)])]), flight(), { wasAt: () => was({ x: 0.5, y: 0.2, height: 0.6, scale: 0.4 }) }).params.props[0]!;
    expect(down.height).toBe(0.5);
    expect(down.keys).toEqual([key(0, 0.5, 0.2, { scale: 0.48 }), key(MS, 0.6, GROUND_Y)]);
    // One that stays in the air keeps the size it was drawn at there.
    const on = placed(scene([flyer('p1', HELI, [key(0, 0.5, 0.1), key(MS, 1.2, 0.1)])]), flight(), { wasAt: () => was({ x: 0.5, y: 0.2, height: 0.6, scale: 0.4 }) }).params.props[0]!;
    expect(on.height).toBe(0.6);
    expect(on.keys[0]).toEqual(key(0, 0.5, 0.2, { scale: 0.4 }));
  });

  it('at a cut it faces the way it faced, until it travels', () => {
    const front = flight({ front: () => 'left' });
    const of = (keys: StagePropKey[], w: FlightWas) => placed(scene([flyer('p1', HELI, keys)]), front, { wasAt: () => w }).params.props[0]!;
    // It hangs where it was, then leaves to the right: as it faced until then, turned round as it sets off.
    const hangs = [key(0, 0.6, 0.1), key(1000, 0.6, 0.1), key(MS, 1.2, 0.1)];
    const turning = of(hangs, was());
    expect(turning.flip).toBeUndefined();
    expect(turning.turns).toEqual([1000]);
    expect([0, 999, 1000].map((ms) => propMirroredAt(turning, ms))).toEqual([false, false, true]);
    // Already facing that way when the shot before ended: it stays so.
    const turned = of(hangs, was({ flip: true }));
    expect(turned.flip).toBe(true);
    expect(turned.turns).toBeUndefined();
    // Off at once the other way: it holds as it was for a beat, then turns and goes (never mirrored in the cut's own frame).
    const off = of(PAST, was());
    expect(off.flip).toBeUndefined();
    expect(off.turns).toEqual([FLIGHT.turnMs]);
    expect(off.keys).toEqual([key(0, 0.6, 0.15, AIR), key(FLIGHT.turnMs, 0.6, 0.15, AIR), key(MS, 1.2, 0.156, AIR)]);
    expect([0, FLIGHT.turnMs - 1, FLIGHT.turnMs].map((ms) => propMirroredAt(off, ms))).toEqual([false, false, true]);
    // The same from the ground: it stands as it stood for the beat, then turns and lifts off.
    const up = of(PAST, was({ aloft: false, y: 0.7, scale: 1 }));
    expect(up.flip).toBeUndefined();
    expect(up.turns).toEqual([FLIGHT.turnMs]);
    expect(up.keys.slice(0, 2)).toEqual([key(0, 0.6, 0.7), key(FLIGHT.turnMs, 0.6, 0.7)]);
    // With no time for the beat (a first leg shorter than two of them) it is turned as the shot opens: nothing flies tail first.
    const rushed = of([key(0, 0.6, 0.1), key(500, 0.9, 0.1), key(MS, 1.2, 0.1)], was());
    expect(rushed.flip).toBe(true);
    expect(rushed.turns).toBeUndefined();
    expect(rushed.keys).toHaveLength(3);
    // Setting off the way it faces: no beat, no turn.
    const on = of([key(0, 0.6, 0.1), key(MS, -0.2, 0.1)], was());
    expect(on.keys).toHaveLength(2);
    expect(on.flip).toBeUndefined();
    expect(on.turns).toBeUndefined();
    // Hanging on with nowhere to go: exactly as it was.
    expect(of([key(0, 0.6, 0.1)], was({ flip: true })).flip).toBe(true);
  });

  it('left in the air and staged standing by the next shot, it comes down to where it is staged (landingsOf)', () => {
    const rests = scene([{ ...flyer('p1', HELI, [key(0, 0.4, 0.7)]), placement: 'rests' }]);
    const down = landingsOf(rests, flight(), (sprite) => sprite === HELI);
    expect(down.params.props[0]).toMatchObject({ placement: 'flies', arc: 0, landing: 'none', keys: [key(0, 0.4, 1)] });
    expect(down.notes).toEqual(['prop p1 (helicopter) comes down to where it is staged: the shot before left it in the air (KI-802)']);
    const landed = placed(down.params, flight(), { wasAt: () => was({ phase: 300 }) });
    expect(landed.params.props[0]!.keys).toEqual([key(0, 0.6, 0.15, AIR), key(FLIGHT.climbMs, 0.4, GROUND_Y)]);
    expect(landed.params.props[0]!.flight).toEqual({ bob: 0.03, groundY: GROUND_Y, phase: 300 });
    expect(landed.notes[0]).toContain('coming down from where the shot before left it in the air');
    // As it was: nothing of it hung in the air, it is no aircraft, the set shows no sky, an insert card, or it flies already.
    expect(landingsOf(rests, flight(), () => false).params).toBe(rests);
    const car = scene([{ ...flyer('p1', CAR, [key(0, 0.4, 0.7)]), placement: 'rests' }]);
    expect(landingsOf(car, flight(), () => true).params).toBe(car);
    const indoors = scene(rests.props, { set: { background: OFFICE, colour: '#ffffff' } });
    expect(landingsOf(indoors, flight(), () => true).params).toBe(indoors);
    const card = scene(rests.props, { set: { colour: '#ffffff', pattern: 'sunburst' } });
    expect(landingsOf(card, flight(), () => true).params).toBe(card);
    const flying = scene([flyer('p1', HELI, PAST)]);
    expect(landingsOf(flying, flight(), () => true).params).toBe(flying);
  });

  it('in a shallow sky it flies lower, in front of the roofs, never smaller than reads (KI-872); never left out; one already placed is left as it is', () => {
    const shallow = flight({ sky: () => ({ bottom: 0.13, open: 1 }) });
    // A sky 0.1 deep would hold a thing 0.08 tall (story 1's fifth render: its helicopter 0.11 tall over the depot and
    // the hangar). The band reaches down to 0.32, in front of what stands under the sky: a helicopter 0.5 tall on the
    // ground is 0.24 tall up there, as it is over story 1's roofs, its rise and fall inside the band.
    const heli = placed(scene([flyer('p1', HELI, PAST)]), shallow);
    expect(heli.params.props[0]!.keys[0]).toMatchObject({ scale: 0.48 });
    const k = heli.params.props[0]!.keys[0]!;
    // Its rise and fall stays inside the band (0.02 to 0.32), and it reaches below the sky's 0.13, in front of the roofs.
    expect(k.y - 0.24 * (0.5 + 0.03)).toBeGreaterThanOrEqual(FLIGHT.margin.top - 1e-3);
    expect(k.y + 0.24 * (0.5 + 0.03)).toBeLessThanOrEqual(FLIGHT.margin.top + FLIGHT.seen / FLIGHT.fill + 1e-3);
    expect(k.y + 0.24 / 2).toBeGreaterThan(0.13);
    expect(heli.notes.join(' ')).toMatch(/down to 0\.32 of it, in front of what stands under its sky, to be seen \(KI-872\)/);
    // A balloon 0.09 tall on the ground is never drawn larger in the air than on it: it is drawn at its own size.
    const small = placed(scene([flyer('p1', BALLOON, PAST, { height: 0.09 })]), shallow);
    expect(small.params.props[0]!.keys[0]).toMatchObject({ scale: 1 });
    expect(small.left).toBe(0);
    // A sky deep enough to hold it at that size is as it was: the band is the sky's, and nothing says otherwise.
    expect(placed(scene([flyer('p1', HELI, PAST)])).notes.join(' ')).not.toMatch(/KI-872/);
    const once = placed(scene([flyer('p1', HELI, PAST)]));
    expect(placed(once.params).params).toBe(once.params);
  });
});

// ── What the camera shows of it ──────────────────────────────────────────────────────────────────────────────────

describe('the camera of a shot that stages something in the air', () => {
  const hover = placed(scene([flyer('p1', HELI, [key(0, 0.5, 0.1)])])).params;
  /** What the shot before left hanging, carried into a shot that staged none (prop-cuts.ts). */
  const kept = hangingOn(hover.props[0]!, { x: 0.5, y: 0.156, scale: 0.48 }, 'kept1');

  it('shows the whole place (wideForFlight)', () => {
    const p = scene([flyer('p1', HELI, PAST)], { camera: { keys: [cam(0, 1.3, 0.1, 0.05), cam(2000, 1.4, 0, 0.1)] } });
    const r = wideForFlight(p);
    expect(r.params.camera.keys).toEqual([cam(0)]);
    expect(r.notes).toEqual(['the camera shows the whole place: something flies in this shot (KI-802)']);
    // Nothing in the air, or wide already: as it was.
    const still = scene([{ ...flyer('p1', HELI, [key(0, 0.5, 0.9)]), placement: 'rests' }], { camera: p.camera });
    expect(wideForFlight(still).params).toBe(still);
    const wide = scene([flyer('p1', HELI, PAST)]);
    expect(wideForFlight(wide).params).toBe(wide);
  });

  it('pulls back to it from the framing of the shot before (pulledBack)', () => {
    const p = scene([flyer('p1', HELI, PAST)], { camera: { keys: [cam(0, 1.3, 0.1, 0.05), cam(600, 1.35), cam(3000, 1.1)] } });
    const r = pulledBack(p, MS);
    expect(r.params.camera.keys).toEqual([cam(0, 1.3, 0.1, 0.05), cam(FLIGHT.pullMs), cam(3000, 1.1)]);
    expect(r.notes).toEqual(['the camera pulls back to the whole place: something flies in this shot (KI-802)']);
    // A shot shorter than the pull ends wide; one that opens wide, or has nothing in the air, is as it was.
    expect(pulledBack(p, 800).params.camera.keys[1]).toEqual(cam(800));
    const wide = scene([flyer('p1', HELI, PAST)]);
    expect(pulledBack(wide, MS).params).toBe(wide);
    const none = scene([], { camera: p.camera });
    expect(pulledBack(none, MS).params).toBe(none);
  });

  it('what hangs on from the shot before does not make its shot a flight shot: that shot frames what it stages (stagesFlight)', () => {
    expect(stagesFlight(hover)).toBe(true);
    expect(stagesFlight(scene([kept]))).toBe(false);
    expect(stagesFlight(scene([]))).toBe(false);
    const close = scene([kept], { camera: { keys: [cam(0, 1.3, 0.1, 0.05)] } });
    expect(wideForFlight(close).params).toBe(close);
    expect(pulledBack(close, MS).params).toBe(close);
  });
});

describe('whether the camera shows the whole of what a shot stages in the air (flightsWholeAt, flightsCut)', () => {
  const flown = placed(scene([flyer('p1', HELI, PAST)])).params;
  const hover = placed(scene([flyer('p1', HELI, [key(0, 0.5, 0.1)])])).params;

  it('the whole place cuts nothing off', () => {
    expect(flightsCut(flown, MS)).toBe(0);
    for (const ms of [0, 1000, 2000, MS - 1]) expect(flightsWholeAt(flown, ms)).toBe(true);
    expect(flightsCut(scene([]), MS)).toBe(0);
  });

  it('a camera that looks lower, or at the people below, cuts it off while it is inside the picture', () => {
    // Zoom 1.25 looking 0.05 down shows the picture from 0.15 down: the top of a thing hanging at 0.156 is above that.
    const low = withCam(flown, cam(0, 1.25, 0, 0.05));
    expect(flightsWholeAt(low, 2000)).toBe(false);
    // Beyond the picture nothing of it is there to cut.
    expect(flightsWholeAt(low, 0)).toBe(true);
    expect(flightsCut(low, MS)).toBe(1);
    // A camera on the people below shows none of it: cut off too.
    expect(flightsCut(withCam(flown, cam(0, 2, 0, 0.25)), MS)).toBe(1);
    // Closer, and all of it still in what the camera shows: not cut.
    const lowHover = placed(scene([flyer('p1', HELI, [key(0, 0.5, 0.3)])])).params;
    expect(flightsCut(withCam(lowHover, cam(0, 1.1, 0, -0.04)), MS)).toBe(0);
  });

  it('an opening framing the camera leaves at once for the whole place is a reveal', () => {
    expect(flightsCut(withCam(hover, cam(0, 1.6, 0, 0.18), cam(FLIGHT.pullMs)), MS)).toBe(0);
    // One it holds, or leaves for another close framing, is not.
    expect(flightsCut(withCam(hover, cam(0, 1.6, 0, 0.18), cam(FLIGHT.revealMs + 1)), MS)).toBe(1);
    expect(flightsCut(withCam(hover, cam(0, 1.6, 0, 0.18), cam(FLIGHT.pullMs, 1.3, 0, 0.1)), MS)).toBe(1);
  });

  it('standing on the ground it is not in the air: the camera may be on the people until it lifts off', () => {
    const takeOff = placed(scene([flyer('p1', HELI, [key(0, 0.5, 0.85), key(3000, 0.5, 0.85), key(MS, 0.5, 0.1)])], { actors: [actor('pilot', 0.3)] })).params;
    expect(flightsCut(withCam(takeOff, cam(0, 1.25, 0, 0.1), cam(2500, 1.25, 0, 0.1), cam(2900)), MS)).toBe(0);
    // Still close once it is in the air: cut off.
    expect(flightsCut(withCam(takeOff, cam(0, 1.25, 0, 0.1)), MS)).toBe(1);
  });

  it('what hangs on from the shot before is framed as its shot frames its own staging: never counted', () => {
    const kept = scene([hangingOn(hover.props[0]!, { x: 0.5, y: 0.156, scale: 0.48 }, 'kept1')], { camera: { keys: [cam(0, 2, 0, 0.25)] } });
    expect(flightsCut(kept, MS)).toBe(0);
    expect(flightsWholeAt(kept, 1000)).toBe(true);
  });
});

describe('the stretches of a scene something the shot stages is in the air inside the picture (aloftSpans)', () => {
  it('from when any of it comes into the picture to when all of it has left; on the ground, not at all', () => {
    // 0.054 of the frame's width to each side of its centre: inside from 0.146 / 1.4 to 1.254 / 1.4 of the shot.
    expect(aloftSpans(placed(scene([flyer('p1', HELI, PAST)])).params, MS)).toEqual([[500, 3600]]);
    const hover = placed(scene([flyer('p1', HELI, [key(0, 0.5, 0.1)])])).params;
    expect(aloftSpans(hover, MS)).toEqual([[0, MS]]);
    // A take-off: from when it leaves the ground.
    const up = placed(scene([flyer('p1', HELI, [key(0, 0.5, 0.85), key(2000, 0.5, 0.85), key(MS, 0.5, 0.1)])], { actors: [actor('pilot', 0.3)] })).params;
    const spans = aloftSpans(up, MS);
    expect(spans).toHaveLength(1);
    expect(spans[0]![0]).toBeGreaterThan(2000);
    expect(spans[0]![0]).toBeLessThanOrEqual(2300);
    expect(spans[0]![1]).toBe(MS);
    // What hangs on from the shot before is not this shot's; nothing in the air: none.
    expect(aloftSpans(scene([hangingOn(hover.props[0]!, { x: 0.5, y: 0.156, scale: 0.48 }, 'kept1')]), MS)).toEqual([]);
    expect(aloftSpans(scene([]), MS)).toEqual([]);
  });
});

describe('the last guard: a camera that still cuts off what its shot stages in the air is put back on the whole place (flightsKept)', () => {
  const flown = placed(scene([flyer('p1', HELI, PAST)])).params;
  const hover = placed(scene([flyer('p1', HELI, [key(0, 0.5, 0.1)])])).params;
  const spec = (id: string, params: RenderStageParams, template = 'stage') => ({ id, template, params, startMs: 0, endMs: MS });
  const stage = (x: { params: unknown }) => x.params as RenderStageParams;

  it('each such scene has its camera back on the whole place, with why; what flies is never moved or resized', () => {
    const low = withCam(flown, cam(0, 1.25, 0, 0.05), cam(2000, 1.3, 0, 0.08));
    const closes = withCam(hover, cam(0), cam(2000, 1.6, 0, 0.18));
    const scenes = [spec('s1', flown), spec('s2', low), spec('s3', closes), spec('s4', low, 'motion')];
    const r = flightsKept(scenes);
    expect(r.changed).toBe(true);
    expect(r.scenes[0]).toBe(scenes[0]);
    expect(r.scenes[3]).toBe(scenes[3]);
    // Its opening framing is kept (the shot before's, at a cut within the place), as a pull back from it.
    expect(stage(r.scenes[1]!).camera.keys).toEqual([cam(0, 1.25, 0, 0.05), cam(FLIGHT.pullMs)]);
    expect(stage(r.scenes[2]!).camera.keys).toEqual([cam(0)]);
    for (const i of [1, 2]) expect(stage(r.scenes[i]!).props).toEqual(stage(scenes[i]!).props);
    const why = ['the camera is back on the whole place: its moves had cut off what flies in this shot (KI-802)'];
    expect([...r.notes]).toEqual([
      ['s2', why],
      ['s3', why],
    ]);
    // Nothing it stages is cut off after it.
    for (const x of r.scenes.slice(0, 3)) expect(flightsCut(stage(x), MS)).toBe(0);
  });

  it('a story whose cameras cut nothing off is as it was', () => {
    const reveal = withCam(hover, cam(0, 1.6, 0, 0.18), cam(FLIGHT.pullMs));
    const kept = scene([hangingOn(hover.props[0]!, { x: 0.5, y: 0.156, scale: 0.48 }, 'kept1')], { camera: { keys: [cam(0, 2, 0, 0.25)] } });
    const scenes = [spec('s1', flown), spec('s2', reveal), spec('s3', kept), spec('s4', scene([]))];
    const r = flightsKept(scenes);
    expect(r.changed).toBe(false);
    expect(r.scenes).toEqual(scenes);
    r.scenes.forEach((x, i) => expect(x).toBe(scenes[i]));
    expect(r.notes.size).toBe(0);
  });
});

// ── From shot to shot, and what a shot shows ─────────────────────────────────────────────────────────────────────

describe('a thing left hanging in the air hangs on (hangingOn)', () => {
  it('in the next shot it is where it was, the size it was, facing as it faced, its rise and fall carried on', () => {
    // In by the left and back out by it, its drawing's nose to the left: mirrored on the way in, turned round on the way out.
    const before = placed(scene([flyer('p1', HELI, [key(0, -0.2, 0.1), key(2000, 0.5, 0.1), key(MS, 0.3, 0.2)])], { actors: [actor('pilot', 0.7)] }), flight({ front: () => 'left' })).params.props[0]!;
    expect(before).toMatchObject({ flip: true, turns: [2000] });
    const on = hangingOn(before, { x: 0.3, y: 0.175, scale: 0.48, flip: false, phase: 600 }, 'kept1');
    expect(on).toEqual({ id: 'kept1', sprite: HELI, height: 0.5, keys: [key(0, 0.3, 0.175, AIR)], arc: 0, zIndex: 9, placement: 'flies', flight: { bob: 0.03, phase: 600 } });
    expect(aloftAt(on, 0.175)).toBe(true);
    // Mirrored when its shot ended: mirrored still. The ground it took off from is still its ground.
    const up = placed(scene([flyer('p1', HELI, [key(0, 0.5, 0.85), key(2000, 0.5, 0.1)])])).params.props[0]!;
    expect(hangingOn(up, { x: 0.5, y: 0.156, scale: 0.48, flip: true }, 'kept1')).toMatchObject({ flip: true, flight: { bob: 0.03, groundY: GROUND_Y } });
    expect(hangingOn(up, { x: 0.5, y: 0.156, scale: 0.48, flip: true }, 'kept1').turns).toBeUndefined();
  });
});

describe('the stretches of a scene a flight is inside the picture for (flightSpans)', () => {
  it('a flight across is seen from when it comes in to when it leaves; one that hangs, throughout', () => {
    const across = placed(scene([flyer('p1', HELI, PAST)])).params.props[0]!;
    const spans = flightSpans(across, MS);
    expect(spans).toHaveLength(1);
    // Even speed over 1.4 frame widths: inside the picture from 0.2 / 1.4 to 1.2 / 1.4 of the shot.
    expect(spans[0]![0]).toBeGreaterThanOrEqual(500);
    expect(spans[0]![0]).toBeLessThanOrEqual(700);
    expect(spans[0]![1]).toBeGreaterThanOrEqual(3400);
    expect(spans[0]![1]).toBeLessThanOrEqual(3600);
    const hang = placed(scene([flyer('p1', HELI, [key(0, 0.5, 0.1)])])).params.props[0]!;
    expect(flightSpans(hang, MS)).toEqual([[0, MS]]);
    // Before its first key it is not there.
    expect(flightSpans({ ...hang, keys: [{ ...hang.keys[0]!, atMs: 1000 }] }, MS)).toEqual([[1000, MS]]);
  });

  it("by the shot's camera, where it is given: what the camera does not show is not seen", () => {
    const right = placed(scene([flyer('p1', HELI, [key(0, 0.9, 0.1)])])).params.props[0]!;
    expect(flightSpans(right, MS, [cam(0)])).toEqual([[0, MS]]);
    // Zoom 2 on the left half of the place, below its sky.
    expect(flightSpans(right, MS, [cam(0, 2, -0.25, 0.25)])).toEqual([]);
    // Pulling back to the whole place: seen once the camera shows it.
    const [span] = flightSpans(right, MS, [cam(0, 2, -0.25, 0.25), cam(2000)]);
    expect(span![0]).toBeGreaterThan(0);
    expect(span![0]).toBeLessThan(2000);
    expect(span![1]).toBe(MS);
  });
});

// ── The render's count ───────────────────────────────────────────────────────────────────────────────────────────

describe("the render's 'flight' check", () => {
  const flown = placed(scene([flyer('p1', HELI, PAST)])).params;
  const hover = placed(scene([flyer('p1', HELI, [key(0, 0.5, 0.1)])])).params;
  const spec = (id: string, params: RenderStageParams, template = 'stage') => ({ id, template, params, startMs: 0, endMs: MS });

  it('what a scene has in the air, and which of it goes somewhere as drawn', () => {
    expect(flightsIn(flown, flight())).toEqual({ flying: 1, unfaced: 1 });
    expect(flightsIn(flown, flight({ front: () => 'left' }))).toEqual({ flying: 1, unfaced: 0 });
    // One that hangs in one spot goes nowhere; a balloon has no front to know.
    expect(flightsIn(hover, flight())).toEqual({ flying: 1, unfaced: 0 });
    expect(flightsIn(placed(scene([flyer('p1', BALLOON, PAST)])).params, flight())).toEqual({ flying: 1, unfaced: 0 });
    // One that goes somewhere on a later leg does.
    expect(flightsIn(placed(scene([flyer('p1', HELI, [key(0, 0.5, 0.1), key(1000, 0.5, 0.1), key(MS, 1.2, 0.1)])])).params, flight())).toEqual({ flying: 1, unfaced: 1 });
    // An aircraft standing on the ground, and one not yet placed, are not in the air.
    expect(flightsIn(scene([{ ...flyer('p1', HELI, [key(0, 0.5, 0.7)]), placement: 'rests' }, flyer('p2', HELI, PAST)]), flight())).toEqual({ flying: 0, unfaced: 0 });
  });

  it('counts every scene, with what the build lost of the flights it was asked for and what its cameras cut off', () => {
    const lost: FlightsLost = new Map();
    loseFlights(lost, 's3', { grounded: 1 });
    loseFlights(lost, 's4', { left: 1 });
    loseFlights(lost, 's4', { left: 1 });
    loseFlights(lost, 's5', {});
    expect([...lost]).toEqual([
      ['s3', { grounded: 1, left: 0 }],
      ['s4', { grounded: 0, left: 2 }],
    ]);
    const cut = withCam(hover, cam(0, 1.25, 0, 0.05));
    const r = flightReport([spec('s1', flown), spec('s2', hover), spec('s3', scene([])), spec('s4', scene([])), spec('s5', scene([])), spec('s6', flown, 'motion'), spec('s7', cut)], flight(), lost);
    expect([...r.tallies]).toEqual([
      ['s1', { flying: 1, unfaced: 1, grounded: 0, left: 0, cut: 0 }],
      ['s2', { flying: 1, unfaced: 0, grounded: 0, left: 0, cut: 0 }],
      ['s3', { flying: 0, unfaced: 0, grounded: 1, left: 0, cut: 0 }],
      ['s4', { flying: 0, unfaced: 0, grounded: 0, left: 2, cut: 0 }],
      ['s7', { flying: 1, unfaced: 0, grounded: 0, left: 0, cut: 1 }],
    ]);
    expect(r.check).toEqual({
      name: 'flight',
      ok: false,
      detail:
        '3 aircraft in the air in 3 shot(s); 1 asked to fly where it cannot (a set with no open sky), standing on the ground instead; 2 asked to fly where it cannot (a room, a set that has it painted in or shows no open sky), left out; 1 flown as drawn: which way the drawing faces is not known; 1 cut off by the frame while in the air',
    });
  });

  it('passes where everything asked to fly is in the air, nose first and whole; and is not there at all where nothing was', () => {
    expect(flightReport([spec('s1', flown)], flight({ front: () => 'right' }), new Map()).check).toEqual({ name: 'flight', ok: true, detail: '1 aircraft in the air in 1 shot(s)' });
    expect(flightReport([spec('s1', scene([]))], flight(), null).check).toBeNull();
    expect(flightCheck([])).toBeNull();
    // Stood on the ground where it could not fly: said, and no fault of the render's.
    expect(flightCheck([{ flying: 0, grounded: 1, left: 0, unfaced: 0, cut: 0 }])).toMatchObject({ ok: true });
    // Cut off by the frame: a fault.
    expect(flightCheck([{ flying: 1, grounded: 0, left: 0, unfaced: 0, cut: 1 }])).toEqual({ name: 'flight', ok: false, detail: '1 aircraft in the air in 1 shot(s); 1 cut off by the frame while in the air' });
  });

  it('is information: never counted in checksPassed', () => {
    expect(INFORMATION_CHECKS).toContain('flight');
  });
});

describe('what flies', () => {
  it('an aircraft: a helicopter, an aeroplane, an airship, a hot-air balloon', () => {
    expect([...FLYING_KINDS.keys()]).toEqual(['helicopter', 'aeroplane', 'airship', 'hot-air balloon']);
    // Only an aeroplane cannot hang in the air; only a balloon has no front.
    expect([...FLYING_KINDS].filter(([, k]) => !k.hovers).map(([kind]) => kind)).toEqual(['aeroplane']);
    expect([...FLYING_KINDS].filter(([, k]) => !k.faces).map(([kind]) => kind)).toEqual(['hot-air balloon']);
    expect(flies({ placement: 'flies' })).toBe(true);
    expect(flies({ placement: 'moves' })).toBe(false);
    expect(flies({})).toBe(false);
  });
});
