import { RENDER_LIMITS, RenderStageParams, narratorZone, type StageActor, type StageProp, type StagePropKey, type StageShape } from '@docengine/core';
import { longestStillMs, propAt } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { ARRIVE_AFTER_MS, ARRIVE_POP, ARRIVE_SEEN_MS, GROW_MS, arrivals, blinksIn, blinksOut, grownIn, type ArrivalOptions, type ArrivalScene } from './arrivals.ts';
import { buildScenes } from './build.ts';
import { propBox } from './captions.ts';
import { continuityFlags, newAtCuts, type ContinuityScene } from './continuity.ts';
import type { PlannedScene } from './plan.ts';
import { PROP_OPENING_MS, SEEN_SCALE } from './prop-cuts.ts';

/**
 * KI-807: no object blinks into the picture. A prop is hidden before its first key and drawn whole from it, so story 1
 * rebuilt had 14 objects there from the first frame of a shot of a place that its shot before did not have (a sack, a
 * ladder, a phone suddenly there at the cut) and a calendar sheet that blinked onto a table 3.4 s into its shot.
 */

const HANGAR = 'cast/sets/set-myttinge-police-helicopter-hangar.png';
const OFFICE = 'cast/sets/set-office.png';
const BOXES = 'cast/props/decoy-plastic-box.png';
const SACK = 'cast/props/sack-of-cash.png';
const HELI = 'cast/props/helicopter.png';
const sprite = (who: string, pose = 'base') => `cast/characters/${who}/${pose}.png`;
const actor = (id: string, who: string, x: number, o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: sprite(who) }],
  x,
  y: 0.95,
  height: 0.5,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});
/** A key on the floor line at `x`. */
const key = (atMs: number, x: number, o: Partial<StagePropKey> = {}): StagePropKey => ({ atMs, x, y: 0.9, rotation: 0, ...o });
/** A prop resting on the floor line, keyed at `atMs`. */
const prop = (id: string, what: string, x: number, atMs = 0, o: Partial<StageProp> = {}): StageProp => ({ id, sprite: what, height: 0.1, keys: [key(atMs, x)], arc: 0, zIndex: 9, placement: 'rests', ...o });
const shape = (id: string, kind: StageShape['kind'], x: number, y: number, atMs = 0, o: Partial<StageShape> = {}): StageShape => ({ id, kind, x, y, w: 0.3, h: 0.3, atMs, rotationKeys: [], zIndex: 5, ...o });
const scene = (actors: StageActor[], props: StageProp[], o: Partial<RenderStageParams> = {}) =>
  RenderStageParams.parse({ set: { background: HANGAR, colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [], ...o });
const office = () => scene([], [], { set: { background: OFFICE, colour: '#ffffff' } });
/** Each shot's length. */
const MS = 4000;
const shot = (id: string, i: number, p: RenderStageParams, ms = MS): ArrivalScene & ContinuityScene => ({ id, template: 'stage', startMs: i * MS, endMs: i * MS + ms, params: p });
/** A prop's keys as when and how large. */
const sizes = (p: StageProp) => p.keys.map((k) => [k.atMs, k.scale ?? 1]);
const POP = 1 + ARRIVE_POP;

describe('what blinks into the picture (KI-807)', () => {
  it('an object that comes on in the middle of its shot, in the picture, at a size a viewer sees; the check says so', () => {
    const p = scene([], [prop('p1', SACK, 0.6, 2000)]);
    expect(blinksIn(p, p.props[0]!)).toBe(true);
    expect(continuityFlags([shot('SH001', 0, p)]).map((f) => f.detail)).toEqual(['BLINK SH001 object sack-of-cash: comes on at 2000 ms at its size, from one frame to the next']);
  });

  it("not one there from the first frame, riding on a shape, a piece of the set, drawn too small to see, outside the set's picture or the camera's", () => {
    const blinks = (props: StageProp[], o: Partial<RenderStageParams> = {}) => {
      const p = scene([], props, o);
      return blinksIn(p, p.props[0]!);
    };
    expect(blinks([prop('p1', SACK, 0.6, 0)])).toBe(false);
    // A picture in a thought bubble comes and goes with it (KI-806).
    expect(blinks([prop('p1', SACK, 0.6, 2000, { attachTo: 's1' })], { shapes: [shape('s1', 'bubble', 0.6, 0.4)] })).toBe(false);
    expect(blinks([prop('p1', SACK, 0.6, 2000, { piece: true })])).toBe(false);
    expect(blinks([prop('p1', SACK, 0.6, 2000, { keys: [key(2000, 0.6, { scale: SEEN_SCALE / 2 })] })])).toBe(false);
    // Thrown in from outside the frame: it is seen coming in.
    expect(blinks([prop('p1', SACK, 1.2, 2000, { keys: [key(2000, 1.2), key(2600, 0.7)], placement: 'moves' })])).toBe(false);
    // Just past the set's edge, where the camera's margin still shows its middle: it is off the set's picture, coming in.
    expect(blinks([prop('p1', SACK, 1.01, 2000)])).toBe(false);
    expect(blinks([prop('p1', SACK, -0.01, 2000)])).toBe(false);
    expect(blinks([prop('p1', SACK, 0.99, 2000)])).toBe(true);
    // Where the camera, close in on the left of the set, does not show it then; once it has drawn back, it does.
    const close = { atMs: 0, zoom: 2, x: -0.25, y: 0.25, ease: 'smooth' as const };
    expect(blinks([prop('p1', SACK, 0.9, 2000)], { camera: { keys: [close] } })).toBe(false);
    expect(blinks([prop('p1', SACK, 0.35, 2000)], { camera: { keys: [close] } })).toBe(true);
    expect(blinks([prop('p1', SACK, 0.9, 2000)], { camera: { keys: [close, { ...close, atMs: 1500, zoom: 1, x: 0, y: 0 }] } })).toBe(true);
    // Nor below the picture of a camera close in on the top of the set.
    expect(blinks([prop('p1', SACK, 0.5, 2000)], { camera: { keys: [{ ...close, x: 0, y: -0.25 }] } })).toBe(false);
  });

  it('not one that comes with a shape coming on, nor one set down by someone drawn holding one like it until then', () => {
    const inBubble = scene([], [prop('p1', SACK, 0.6, 2000)], { shapes: [shape('s1', 'bubble', 0.6, 0.85, 2000)] });
    expect(blinksIn(inBubble, inBubble.props[0]!)).toBe(false);
    const robber = (poses: StageActor['poses']) => actor('a1', 'robber', 0.4, { poses });
    const setDown = scene([robber([{ atMs: 0, sprite: sprite('robber', 'carrying-a-sack') }, { atMs: 2000, sprite: sprite('robber') }])], [prop('p1', SACK, 0.6, 2000)]);
    expect(blinksIn(setDown, setDown.props[0]!)).toBe(false);
    // Someone who takes one up only once it is there did not bring it.
    const takenUp = scene([robber([{ atMs: 0, sprite: sprite('robber') }, { atMs: 2500, sprite: sprite('robber', 'carrying-a-sack') }])], [prop('p1', SACK, 0.6, 2000)]);
    expect(blinksIn(takenUp, takenUp.props[0]!)).toBe(true);
  });
});

describe('what blinks out of the picture (KI-809)', () => {
  /** There from the first frame, at no size from `offMs` (within `overMs`). */
  const goes = (offMs: number, overMs = 1, x = 0.6, o: Partial<StageProp> = {}) => prop('p1', SACK, x, 0, { keys: [key(0, x), key(offMs - overMs, x), key(offMs, x, { scale: 0 })], ...o });

  it("an object drawn at no size from one frame to the next, in the picture, in no one's hands; the check says so", () => {
    const p = scene([], [goes(1500)]);
    expect(blinksOut(p, p.props[0]!, MS)).toBe(1500);
    expect(continuityFlags([shot('SH001', 0, p)]).map((f) => f.detail)).toEqual(["BLINK SH001 object sack-of-cash: goes off at 1500 ms, from one frame to the next, in no one's hands"]);
    // Over two frames is still a blink; over longer it is seen shrinking away.
    const two = Math.floor((2 * 1000) / RENDER_LIMITS.fps);
    expect(blinksOut(scene([], [goes(1500, two)]), goes(1500, two), MS)).toBe(1500);
    expect(blinksOut(scene([], [goes(1500, 300)]), goes(1500, 300), MS)).toBeNull();
  });

  it('not into the hands of someone then drawn holding one like it, nor at the end of the shot, out of the picture, a piece, or on a shape', () => {
    const robber = (poses: StageActor['poses']) => actor('a1', 'robber', 0.4, { poses });
    const takes = scene([robber([{ atMs: 0, sprite: sprite('robber') }, { atMs: 1500, sprite: sprite('robber', 'carrying-a-sack') }])], [goes(1500)]);
    expect(blinksOut(takes, takes.props[0]!, MS)).toBeNull();
    // Someone who only holds one later is not taking it up then.
    const later = scene([robber([{ atMs: 0, sprite: sprite('robber') }, { atMs: 2500, sprite: sprite('robber', 'carrying-a-sack') }])], [goes(1500)]);
    expect(blinksOut(later, later.props[0]!, MS)).toBe(1500);
    expect(blinksOut(scene([], [goes(MS)]), goes(MS), MS)).toBeNull();
    expect(blinksOut(scene([], [goes(1500, 1, 1.2)]), goes(1500, 1, 1.2), MS)).toBeNull();
    const close = { atMs: 0, zoom: 2, x: -0.25, y: 0.25, ease: 'smooth' as const };
    expect(blinksOut(scene([], [goes(1500)], { camera: { keys: [close] } }), goes(1500), MS)).toBeNull();
    expect(blinksOut(scene([], [goes(1500, 1, 0.6, { piece: true })]), goes(1500, 1, 0.6, { piece: true }), MS)).toBeNull();
    const riding = scene([], [goes(1500, 1, 0.6, { attachTo: 's1' })], { shapes: [shape('s1', 'bubble', 0.6, 0.4)] });
    expect(blinksOut(riding, riding.props[0]!, MS)).toBeNull();
    // Already too small to see, it does not go off.
    const speck = prop('p1', SACK, 0.6, 0, { keys: [key(0, 0.6, { scale: SEEN_SCALE / 2 }), key(1499, 0.6, { scale: SEEN_SCALE / 2 }), key(1500, 0.6, { scale: 0 })] });
    expect(blinksOut(scene([], [speck]), speck, MS)).toBeNull();
  });
});

describe("a large object goes off in no one's hands, whatever a pose's name says of it (KI-810)", () => {
  const large = (s: string) => s === HELI;
  const heli = prop('p1', HELI, 0.6, 0, { height: 0.4, keys: [key(0, 0.6), key(1499, 0.6), key(1500, 0.6, { scale: 0 })] });
  const p = scene([actor('a1', 'pilot', 0.3, { poses: [{ atMs: 0, sprite: sprite('pilot') }, { atMs: 1500, sprite: sprite('pilot', 'carrying-helicopter') }] })], [heli]);

  it('drawn at no size from one frame to the next as a pose named for it comes on, it blinks out; the check says so', () => {
    expect(blinksOut(p, heli, MS)).toBeNull();
    expect(blinksOut(p, heli, MS, large)).toBe(1500);
    const blinks = (o: Parameters<typeof continuityFlags>[3]) => continuityFlags([shot('SH001', 0, p)], undefined, undefined, o).filter((f) => f.kind === 'BLINK').map((f) => f.detail);
    expect(blinks({})).toEqual([]);
    expect(blinks({ large })).toEqual(["BLINK SH001 object helicopter: goes off at 1500 ms, from one frame to the next, in no one's hands"]);
  });
});

describe('growing in where it comes on (KI-807)', () => {
  it(`from nothing to its size over ${GROW_MS} ms, past it by ${ARRIVE_POP * 100}% first on the cartoon's stage`, () => {
    const s = prop('p1', SACK, 0.6, 2000);
    expect(grownIn(s, 2000, true)).toEqual([key(2000, 0.6, { scale: 0 }), key(2200, 0.6, { scale: POP }), key(2300, 0.6)]);
    expect(grownIn(s, 2000, false)).toEqual([key(2000, 0.6, { scale: 0 }), key(2300, 0.6)]);
    // At its own size, and never past the largest a prop is drawn.
    expect(grownIn(prop('p1', SACK, 0.6, 2000, { keys: [key(2000, 0.6, { scale: 2 })] }), 2000, true)!.map((k) => k.scale)).toEqual([0, 2 * POP, 2]);
    expect(grownIn(prop('p1', SACK, 0.6, 2000, { keys: [key(2000, 0.6, { scale: 3.8 })] }), 2000, true)!.map((k) => k.scale)).toEqual([0, 4, 3.8]);
    // Drawn as it grows: nothing before, a point at first, past its size, then whole.
    const grown = { ...s, keys: grownIn(s, 2000, true)! };
    expect(propAt(grown, 1999)).toBeNull();
    expect([2000, 2200, 2300, 3000].map((ms) => propAt(grown, ms)!.scale)).toEqual([0, POP, 1, 1]);
    expect(propAt(grown, 2100)!.scale).toBeGreaterThan(0);
  });

  it('then on as staged: the keys only holding it there until it is whole go; a move under way by then leaves it as it was', () => {
    const held = prop('p1', SACK, 0.6, 2000, { keys: [key(2000, 0.6), key(2100, 0.6), key(2300, 0.6), key(2800, 0.6), key(3500, 0.8)], placement: 'moves' });
    expect(grownIn(held, 2000, false)).toEqual([key(2000, 0.6, { scale: 0 }), key(2300, 0.6), key(2800, 0.6), key(3500, 0.8)]);
    expect(grownIn(prop('p1', SACK, 0.6, 2000, { keys: [key(2000, 0.6), key(2200, 0.7)], placement: 'moves' }), 2000, false)).toBeNull();
    // As does one rising, turning or changing size by then.
    for (const o of [{ y: 0.8 }, { rotation: 30 }, { scale: 1.5 }]) expect(grownIn(prop('p1', SACK, 0.6, 2000, { keys: [key(2000, 0.6), key(2200, 0.6, o)] }), 2000, false)).toBeNull();
    // One brought on after its first key (new at a cut: it comes on a beat after it) holds there until its next.
    const opening = prop('p1', SACK, 0.6, 0, { keys: [key(0, 0.6), key(2000, 0.8)], placement: 'moves' });
    expect(grownIn(opening, ARRIVE_AFTER_MS, true)).toEqual([key(400, 0.6, { scale: 0 }), key(600, 0.6, { scale: POP }), key(700, 0.6), key(2000, 0.8)]);
    expect(grownIn(prop('p1', SACK, 0.6, 0, { keys: [key(0, 0.6), key(300, 0.8)], placement: 'moves' }), ARRIVE_AFTER_MS, true)).toBeNull();
  });

  it(`never past ${RENDER_LIMITS.stage.maxKeys} keys`, () => {
    const n = RENDER_LIMITS.stage.maxKeys;
    const many = (count: number) => prop('p1', SACK, 0.5, 1000, { keys: Array.from({ length: count }, (_, i) => key(1000 + 500 * i, i % 2 ? 0.4 : 0.5)), placement: 'moves' });
    expect(grownIn(many(n - 1), 1000, true)).toBeNull();
    expect(grownIn(many(n - 1), 1000, false)).toHaveLength(n);
    expect(grownIn(many(n), 1000, false)).toBeNull();
  });
});

describe('objects coming on (KI-807)', () => {
  const yes: ArrivalOptions['ok'] = (_i, _before, after) => after;
  const run = (scenes: ArrivalScene[], appearing = new Map<number, number[]>(), o: Partial<ArrivalOptions> = {}) => arrivals(scenes, { appearing, motion: 'cartoon', ok: yes, ...o });

  it(`one new at a cut within one place comes on ${ARRIVE_AFTER_MS} ms after it, growing in; one that blinks in grows in where it comes on`, () => {
    expect(ARRIVE_AFTER_MS).toBe(PROP_OPENING_MS);
    const a = scene([], [prop('p1', BOXES, 0.7)]);
    const b = scene([], [prop('p1', BOXES, 0.7), prop('p2', SACK, 0.3), prop('p3', SACK, 0.5, 2000)]);
    const r = run([shot('SH001', 0, a), shot('SH002', 1, b)], new Map([[1, [1]]]));
    expect([...r.moved.keys()]).toEqual([1]);
    const p = r.moved.get(1)!;
    expect(p.props[0]).toBe(b.props[0]);
    expect(p.props[1]!.keys).toEqual([key(400, 0.3, { scale: 0 }), key(600, 0.3, { scale: POP }), key(700, 0.3)]);
    expect(p.props[2]!.keys).toEqual([key(2000, 0.5, { scale: 0 }), key(2200, 0.5, { scale: POP }), key(2300, 0.5)]);
    expect(propAt(p.props[1]!, 0)).toBeNull();
    expect(r.notes.get(1)).toEqual([
      "sack-of-cash is new at the cut (not there when the place's shot before ended): comes on 400 ms after the cut, growing in (KI-807)",
      'sack-of-cash blinks into the picture at 2000 ms: grows in there instead (KI-807)',
    ]);
    expect(r.notes.has(0)).toBe(false);
  });

  it("on a calm stage it grows to its size and no further", () => {
    const r = run([shot('SH001', 0, scene([], [prop('p1', SACK, 0.5, 2000)]))], new Map(), { motion: 'calm' });
    expect(r.moved.get(0)!.props[0]!.keys).toEqual([key(2000, 0.5, { scale: 0 }), key(2300, 0.5)]);
  });

  it("left as it was, and noted: a large object, what flies, one someone is drawn holding, too near the shot's end, on the move, no key to spare", () => {
    const left = (p: StageProp, o: { isNew?: boolean; ms?: number; actors?: StageActor[]; large?: boolean } = {}) => {
      const r = run([shot('SH001', 0, scene(o.actors ?? [], [p]), o.ms)], new Map(o.isNew ? [[0, [0]]] : []), o.large ? { large: (s: string) => s === p.sprite } : {});
      expect(r.moved.size).toBe(0);
      return r.notes.get(0);
    };
    const isNew = "is new at the cut (not there when the place's shot before ended): left as it was,";
    expect(left(prop('p1', HELI, 0.5), { isNew: true, large: true })).toEqual([`helicopter ${isNew} a large object (a vehicle does not grow out of the floor) (KI-807)`]);
    expect(left(prop('p1', HELI, 0.5, 2000, { keys: [key(2000, 0.5, { y: 0.3 })], placement: 'flies' }))).toEqual(['helicopter blinks into the picture at 2000 ms: left as it was, it flies (it comes on flying, KI-802) (KI-807)']);
    // A large one is noted though a pose in the shot is named for it: no one carries a helicopter on (KI-810).
    const pilot = actor('a1', 'pilot', 0.3, { poses: [{ atMs: 0, sprite: sprite('pilot', 'carrying-helicopter') }] });
    expect(left(prop('p1', HELI, 0.5, 2000), { actors: [pilot], large: true })).toEqual(['helicopter blinks into the picture at 2000 ms: left as it was, a large object (a vehicle does not grow out of the floor) (KI-807)']);
    const carrying = actor('a1', 'robber', 0.3, { poses: [{ atMs: 0, sprite: sprite('robber', 'carrying-a-sack') }, { atMs: 600, sprite: sprite('robber') }] });
    expect(left(prop('p1', SACK, 0.5), { isNew: true, actors: [carrying] })).toEqual([`sack-of-cash ${isNew} someone in the shot is drawn holding one like it (KI-807)`]);
    // Or takes one up before it would be whole.
    const takes = actor('a1', 'robber', 0.3, { poses: [{ atMs: 0, sprite: sprite('robber') }, { atMs: ARRIVE_AFTER_MS + GROW_MS - 100, sprite: sprite('robber', 'carrying-a-sack') }] });
    expect(left(prop('p1', SACK, 0.5), { isNew: true, actors: [takes] })).toEqual([`sack-of-cash ${isNew} someone in the shot is drawn holding one like it (KI-807)`]);
    expect(left(prop('p1', SACK, 0.5, 2000), { ms: 2000 + GROW_MS + ARRIVE_SEEN_MS - 1 })).toEqual([`sack-of-cash blinks into the picture at 2000 ms: left as it was, too near the shot's end to be seen whole for ${ARRIVE_SEEN_MS} ms (KI-807)`]);
    expect(left(prop('p1', SACK, 0.5, 2000, { keys: [key(2000, 0.5), key(2100, 0.6)], placement: 'moves' }))).toEqual(['sack-of-cash blinks into the picture at 2000 ms: left as it was, it moves on before it could grow in (KI-807)']);
    const n = RENDER_LIMITS.stage.maxKeys;
    const busy = prop('p1', SACK, 0.5, 1000, { keys: Array.from({ length: n }, (_, i) => key(1000 + 500 * i, i % 2 ? 0.4 : 0.5)), placement: 'moves' });
    expect(left(busy, { ms: 1000 + 500 * n })).toEqual(['sack-of-cash blinks into the picture at 1000 ms: left as it was, it has no key to spare (KI-807)']);
    // Seen whole for long enough, it grows in.
    expect(run([shot('SH001', 0, scene([], [prop('p1', SACK, 0.5, 2000)]), 2000 + GROW_MS + ARRIVE_SEEN_MS)]).moved.size).toBe(1);
  });

  it('where growing past its size would leave the shot worse, it grows in plainly; where either way would, it is left as it was', () => {
    const b = scene([], [prop('p1', SACK, 0.5, 2000)]);
    const noPop: ArrivalOptions['ok'] = (_i, _before, after) => (after.props.some((x) => x.keys.some((k) => (k.scale ?? 1) > 1)) ? null : after);
    expect(run([shot('SH001', 0, b)], new Map(), { ok: noPop }).moved.get(0)!.props[0]!.keys).toEqual([key(2000, 0.5, { scale: 0 }), key(2300, 0.5)]);
    const r = run([shot('SH001', 0, b)], new Map(), { ok: () => null });
    expect(r.moved.size).toBe(0);
    expect(r.notes.get(0)).toEqual([
      "sack-of-cash blinks into the picture at 2000 ms: left as it was, growing in would leave the shot worse in other ways (the narrator's corner, the captions, someone out of the picture, or too long a still) (KI-807)",
    ]);
  });

  it('each change is judged on the shot as already changed', () => {
    const b = scene([], [prop('p1', SACK, 0.3, 1500), prop('p2', SACK, 0.6, 2500)]);
    const seen: number[][] = [];
    run([shot('SH001', 0, b)], new Map(), {
      ok: (_i, before, after) => {
        seen.push(before.props.map((x) => x.keys.length));
        return after;
      },
    });
    expect(seen).toEqual([
      [1, 1],
      [3, 1],
    ]);
  });

  it('not on an insert card, nor in a scene that is not staged', () => {
    const card = scene([], [prop('p1', SACK, 0.5, 2000)], { set: { pattern: 'sunburst', colour: '#ffcc00' } });
    expect(run([shot('SH001', 0, card)], new Map([[0, [0]]])).notes.size).toBe(0);
    expect(continuityFlags([shot('SH001', 0, card)])).toEqual([]);
    expect(run([{ ...shot('SH001', 0, scene([], [prop('p1', SACK, 0.5, 2000)])), template: 'title' }]).notes.size).toBe(0);
  });
});

describe('the continuity check counts what is left (KI-807)', () => {
  it('newAtCuts names what the check finds appearing at a cut within one place; brought on growing, neither APPEAR nor BLINK is left', () => {
    const scenes = [
      shot('SH001', 0, scene([], [prop('p1', BOXES, 0.7)])),
      shot('SH002', 1, office()),
      shot('SH003', 2, scene([], [prop('p1', BOXES, 0.7), prop('p2', SACK, 0.3)])),
      shot('SH004', 3, scene([], [prop('p1', BOXES, 0.7), prop('p2', SACK, 0.3), prop('p3', SACK, 0.5, 2000)])),
    ];
    expect(continuityFlags(scenes).map((f) => f.detail)).toEqual([
      'APPEAR SH001→SH003 (after 1 cutaway) object sack-of-cash: there from the first frame, not there when the shot before ended',
      'BLINK SH004 object sack-of-cash: comes on at 2000 ms at its size, from one frame to the next',
    ]);
    expect(newAtCuts(scenes)).toEqual(new Map([[2, [1]]]));
    const r = arrivals(scenes, { appearing: newAtCuts(scenes), motion: 'cartoon', ok: (_i, _before, after) => after });
    expect([...r.moved.keys()]).toEqual([2, 3]);
    expect(continuityFlags(scenes.map((s, i) => ({ ...s, params: r.moved.get(i) ?? s.params })))).toEqual([]);
  });

  it('not what the shot before did not show (out of its frame), nor at a cut faded into', () => {
    const close = { keys: [{ atMs: 0, zoom: 2, x: 0.25, y: 0.25, ease: 'smooth' as const }] };
    const before = shot('SH001', 0, scene([], [prop('p1', BOXES, 0.7)], { camera: close }));
    const after = shot('SH002', 1, scene([], [prop('p1', BOXES, 0.7), prop('p2', SACK, 0.1)]));
    expect(newAtCuts([before, after])).toEqual(new Map());
    const seen = shot('SH001', 0, scene([], [prop('p1', BOXES, 0.7)]));
    expect(newAtCuts([seen, after])).toEqual(new Map([[1, [1]]]));
    expect(newAtCuts([seen, { ...after, transitionIn: 'fade' }])).toEqual(new Map());
  });
});

describe('in the scene builder (KI-807)', () => {
  const planned = (id: string, i: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const build = (shots: RenderStageParams[], o: { motion?: 'calm' | 'cartoon'; places?: boolean } = {}) =>
    buildScenes({
      planned: shots.map((p, i) => planned(`SH00${i + 1}`, i, p)),
      has: () => true,
      anchorPath: null,
      ambient: new Map(),
      surfaces: new Map(),
      maxHold: 60_000,
      motion: o.motion ?? 'cartoon',
      spriteAspect: () => 0.5,
      ...(o.places === false ? {} : { places: { rooms: new Map(), vehicles: new Map() } }),
    });
  const shots = () => [scene([], [prop('p1', BOXES, 0.7)]), scene([], [prop('p1', BOXES, 0.7), prop('p2', SACK, 0.3), prop('p3', SACK, 0.5, 2000)])];
  const sizesOf = (built: ReturnType<typeof buildScenes>, i: number, id: string) => sizes((built.final[i]!.params as RenderStageParams).props.find((p) => p.id === id)!);
  const propsOf = (built: ReturnType<typeof build>, i: number) => (built.final[i]!.params as RenderStageParams).props;

  it('an object new at a cut within one place comes on a beat after it, growing in, and one coming on mid-shot grows in; the check finds neither', () => {
    const built = build(shots());
    const [, sack, late] = propsOf(built, 1);
    expect(sizes(sack!)).toEqual([
      [400, 0],
      [600, POP],
      [700, 1],
    ]);
    expect(sizes(late!)).toEqual([
      [2000, 0],
      [2200, POP],
      [2300, 1],
    ]);
    expect(built.reports[1]!.notes).toEqual(
      expect.arrayContaining([
        "sack-of-cash is new at the cut (not there when the place's shot before ended): comes on 400 ms after the cut, growing in (KI-807)",
        'sack-of-cash blinks into the picture at 2000 ms: grows in there instead (KI-807)',
      ]),
    );
    expect(continuityFlags(built.final).filter((f) => f.kind === 'APPEAR' || f.kind === 'BLINK')).toEqual([]);
    expect(built.final.every((s) => RenderStageParams.safeParse(s.params).success)).toBe(true);
    // The shot's longest still is measured as it now moves.
    const still = built.stills.find((s) => s.id === 'SH002')!;
    expect(still.longestStillMs).toBe(longestStillMs(built.final[1]!.params as RenderStageParams, MS, 'cartoon'));
    expect(still.longestStillMs).toBeLessThan(MS);
  });

  it('a vehicle coming on mid-shot is left as it was and noted', () => {
    const planned1 = [planned('SH001', 0, scene([], [prop('p1', BOXES, 0.2), prop('p2', HELI, 0.6, 2000, { height: 0.4, keys: [key(2000, 0.6, { y: 0.75 })] })]))];
    const built = buildScenes({ planned: planned1, has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'cartoon', spriteAspect: () => 2, large: { sprites: new Set([HELI]), maxHeight: 0.9 } });
    expect(sizesOf(built, 0, 'p2')).toEqual([[2000, 1]]);
    expect(built.reports[0]!.notes).toEqual(expect.arrayContaining(['helicopter blinks into the picture at 2000 ms: left as it was, a large object (a vehicle does not grow out of the floor) (KI-807)']));
  });

  it("with the narrator on screen, one that would grow past its size into his corner grows only to it; his corner's record is the shot as built", () => {
    const narrator = { height: 0.4 };
    const corner = narratorZone(narrator).reserved;
    const aspect = () => 0.5;
    // A tall sack standing on the floor just clear of his corner: past its size, it would reach into it.
    const tall = (x: number) => prop('p2', SACK, x, 0, { height: 0.4, keys: [key(0, x, { y: 0.75 })] });
    const box = propBox(tall(0.5), { x: 0.5, y: 0.75 }, aspect);
    const half = (box.x1 - box.x0) / 2;
    // (On the builder's grid of thousandths.)
    const x = Math.ceil((corner.x1 + half + 0.001) * 1000) / 1000;
    expect(x - half * POP).toBeLessThan(corner.x1);
    const shots = [scene([], [prop('p1', BOXES, 0.8)]), scene([], [prop('p1', BOXES, 0.8), tall(x)])];
    const run = (withNarrator: boolean) =>
      buildScenes({
        planned: shots.map((p, i) => planned(`SH00${i + 1}`, i, p)),
        has: () => true,
        anchorPath: null,
        ambient: new Map(),
        surfaces: new Map(),
        maxHold: 60_000,
        motion: 'cartoon',
        spriteAspect: aspect,
        places: { rooms: new Map(), vehicles: new Map() },
        ...(withNarrator ? { narrator } : {}),
      });
    const built = run(true);
    const sack = (built.final[1]!.params as RenderStageParams).props.find((p) => p.id === 'p2')!;
    expect(sack.keys[0]!.x).toBe(x);
    expect(sizes(sack)).toEqual([
      [400, 0],
      [700, 1],
    ]);
    expect(built.reports[1]!.notes).toEqual(expect.arrayContaining(["sack-of-cash is new at the cut (not there when the place's shot before ended): comes on 400 ms after the cut, growing in (KI-807)"]));
    built.final.forEach((s) => expect(built.corners!.get(s.id)!.params).toBe(s.params));
    // Without him, it springs in past its size.
    expect(sizes((run(false).final[1]!.params as RenderStageParams).props.find((p) => p.id === 'p2')!)).toEqual([
      [400, 0],
      [600, POP],
      [700, 1],
    ]);
  });

  it('on a calm stage, without going past its size; without the places kept, only what blinks in mid-shot', () => {
    const calm = build(shots(), { motion: 'calm' });
    expect(sizes(propsOf(calm, 1)[1]!)).toEqual([
      [400, 0],
      [700, 1],
    ]);
    const loose = build(shots(), { places: false });
    expect(sizes(propsOf(loose, 1)[1]!)).toEqual([[0, 1]]);
    expect(sizes(propsOf(loose, 1)[2]!)).toEqual([
      [2000, 0],
      [2200, POP],
      [2300, 1],
    ]);
  });
});
