import { RenderStageParams, narratorZone, type StageActor, type StageProp, type StagePropKey } from '@docengine/core';
import { SHRINK_OUT_MS, cameraAt, closingAt, longestStillMs, propAt, shrunkToward } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { figureAt } from './captions.ts';
import { CIRCLE_AFTER_MS, CLOSE_READ, CLOSE_SEEN_MS, CLOSE_SIZE, CLOSE_SMALLER, COVER_MOST, RING_FROM_MS, closeUpOf, closeUps, coveredShare, hasCloseUp, heardOver, singular, smallNamed, thingWords, type CloseUpOptions, type CloseUpScene, type DrawnFill, type HeardWord } from './closeups.ts';
import { continuityFlags } from './continuity.ts';
import type { PlannedScene } from './plan.ts';
import { FRAME_ASPECT } from './rules.ts';

/**
 * CLOSE-1 (KI-846): a small thing the words name gets a close-up. Every shot of a place draws a thing one size against
 * its grown-up (KI-804), so on story 1's wide hangar the decoy bombs were specks 0.026-0.040 of the frame tall while the
 * narration asked "Which boxes?"; the hand-made cut ringed the GPS tracker and showed it large in a white circle.
 */

const HANGAR = 'cast/sets/set-hangar.png';
const BOMB = 'cast/props/decoy-bomb-box-with-wires.png';
const CASH = 'cast/props/sack-of-cash.png';
const HELI = 'cast/props/helicopter.png';
const LOOK = { ring: '#FFD700', fill: '#FFFFFF' };
const MS = 4000;

const actor = (id: string, x: number, o: Partial<StageActor> = {}): StageActor => ({ id, poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }], x, y: 0.95, height: 0.5, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10, ...o });
const key = (atMs: number, x: number, o: Partial<StagePropKey> = {}): StagePropKey => ({ atMs, x, y: 0.9, ...o });
const prop = (id: string, sprite: string, x: number, o: Partial<StageProp> = {}): StageProp => ({ id, sprite, height: 0.03, keys: [key(0, x)], arc: 0, zIndex: 30, placement: 'rests', ...o });
const scene = (actors: StageActor[], props: StageProp[], o: Partial<RenderStageParams> = {}) =>
  RenderStageParams.parse({ set: { background: HANGAR, colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [], ...o });
const shot = (id: string, p: RenderStageParams, ms = MS): CloseUpScene => ({ id, template: 'stage', startMs: 0, endMs: ms, params: p });
const said = (...words: [string, number][]): HeardWord[] => words.map(([word, ms]) => ({ word, ms }));
const options = (heard: Record<string, HeardWord[]>, o: Partial<CloseUpOptions> = {}): CloseUpOptions => ({ heard: new Map(Object.entries(heard)), look: LOOK, motion: 'cartoon', aspect: () => 1, corner: () => null, band: null, ok: (_i, _before, after) => after, ...o });
/** A box of the set as seen by the camera at a time. */
const seen = (p: RenderStageParams, ms: number, b: { x0: number; x1: number; y0: number; y1: number }) => {
  const cam = cameraAt(p.camera.keys, ms);
  const f = (v: number, c: number) => 0.5 + cam.zoom * (v - 0.5 - c);
  return { x0: f(b.x0, cam.x), x1: f(b.x1, cam.x), y0: f(b.y0, cam.y), y1: f(b.y1, cam.y) };
};
const meets = (a: { x0: number; x1: number; y0: number; y1: number }, b: { x0: number; x1: number; y0: number; y1: number }) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
const shapeBox = (s: { x: number; y: number; w: number; h: number }) => ({ x0: s.x - s.w / 2, x1: s.x + s.w / 2, y0: s.y - s.h / 2, y1: s.y + s.h / 2 });

describe('what names a thing (KI-846)', () => {
  it("a word's singular, near enough to match a name", () => {
    expect(['boxes', 'bombs', 'batteries', 'benches', 'glass', 'bus', 'chassis', 'cash'].map(singular)).toEqual(['box', 'bomb', 'battery', 'bench', 'glass', 'bus', 'chassis', 'cash']);
  });

  it("the words of a thing's name that say what it is, not where it is or how it is drawn", () => {
    expect([...thingWords(BOMB)].sort()).toEqual(['bomb', 'box', 'decoy']);
    expect([...thingWords('cast/props/small-plain-gps-tracker-on-a-car.png')].sort()).toEqual(['gps', 'tracker']);
    expect([...thingWords(CASH)].sort()).toEqual(['cash', 'sack']);
  });

  it('the words heard over each scene, by the middle of each word, with when each starts in it', () => {
    const words = [
      { id: 'w0', text: 'Which', startMs: 3700, endMs: 3900 },
      { id: 'w1', text: 'boxes?', startMs: 3950, endMs: 4100 },
      { id: 'w2', text: 'Nobody', startMs: 4200, endMs: 4600 },
    ];
    const heard = heardOver([{ id: 'SH001', startMs: 0, endMs: 4000 }, { id: 'SH002', startMs: 4000, endMs: 8000 }], words);
    expect(heard.get('SH001')).toEqual([{ word: 'which', ms: 3700 }]);
    expect(heard.get('SH002')).toEqual([{ word: 'box', ms: 0, said: 'boxes' }, { word: 'nobody', ms: 200 }]);
  });
});

describe('what is too small to read (KI-846)', () => {
  it('a thing the words name, seen shorter than CLOSE_READ of the frame, in the picture', () => {
    const p = scene([], [prop('p1', BOMB, 0.3)]);
    expect(smallNamed(p, said(['box', 1200]), MS, { motion: 'cartoon' })).toEqual([{ n: 0, sprite: BOMB, word: 'box', ms: 1200, seen: 0.03 }]);
  });

  it('measured as large as it is seen once named: grown in, not while growing; and not at all where it is gone by then', () => {
    const grows = (height: number) => scene([], [prop('p1', BOMB, 0.3, { height, keys: [key(1000, 0.3, { scale: 0 }), key(1300, 0.3)] })]);
    expect(smallNamed(grows(0.07), said(['box', 1100]), MS, { motion: 'cartoon' })).toEqual([]);
    expect(smallNamed(grows(0.03), said(['box', 1100]), MS, { motion: 'cartoon' })[0]!.seen).toBeCloseTo(0.03, 6);
    const gone = scene([], [prop('p1', BOMB, 0.3, { keys: [key(0, 0.3), key(399, 0.3), key(400, 0.3, { scale: 0 })] })]);
    expect(smallNamed(gone, said(['box', 1200]), MS, { motion: 'cartoon' })).toEqual([]);
  });

  it('measured with the camera: pushed in far enough, it reads', () => {
    const zoomed = scene([], [prop('p1', BOMB, 0.5, { keys: [key(0, 0.5, { y: 0.5 })] })], { camera: { keys: [{ atMs: 0, zoom: 2, x: 0, y: 0, ease: 'smooth' }] } });
    expect(0.03 * 2).toBeGreaterThanOrEqual(CLOSE_READ);
    expect(smallNamed(zoomed, said(['bomb', 0]), MS, { motion: 'cartoon' })).toEqual([]);
  });

  it('not one the words do not name, one large enough, a large object, one riding a shape, a piece of the set, or one out of the picture', () => {
    const none = (props: StageProp[], words = said(['box', 500])) => smallNamed(scene([], props), words, MS, { motion: 'cartoon', large: new Set([HELI]) });
    expect(none([prop('p1', BOMB, 0.3)], said(['helicopter', 500]))).toEqual([]);
    expect(none([prop('p1', BOMB, 0.3, { height: 0.1 })])).toEqual([]);
    expect(none([prop('p1', HELI, 0.3)], said(['helicopter', 500]))).toEqual([]);
    expect(none([prop('p1', BOMB, 0.3, { piece: true })])).toEqual([]);
    expect(none([prop('p1', BOMB, 1.3, { keys: [key(0, 1.3)] })])).toEqual([]);
  });
});

describe('a close-up (KI-846)', () => {
  const hangar = () => scene([actor('a', 0.75), actor('b', 0.88)], [prop('p1', BOMB, 0.3)]);

  it('a ring round the thing from when it is named, then a line and a circle beside it, with its drawing inside, larger', () => {
    const { moved, notes } = closeUps([shot('SH001', hangar())], options({ SH001: said(['box', 1200]) }));
    const p = moved.get(0)!;
    expect(RenderStageParams.safeParse(p).success).toBe(true);
    const [ring, line, circle] = p.shapes;
    expect([ring!.kind, line!.kind, circle!.kind]).toEqual(['ellipse', 'line', 'ellipse']);
    expect(ring).toMatchObject({ x: 0.3, y: 0.9, atMs: 1200, stroke: LOOK.ring });
    expect(ring!.fill).toBeUndefined();
    expect(circle).toMatchObject({ atMs: 1200 + CIRCLE_AFTER_MS, fill: LOOK.fill, stroke: LOOK.ring });
    // A circle as seen: as wide as tall on the frame, CLOSE_SIZE of its height across.
    expect(circle!.h).toBeCloseTo(CLOSE_SIZE, 4);
    expect(circle!.w * FRAME_ASPECT).toBeCloseTo(circle!.h, 3);
    const inside = p.props.at(-1)!;
    expect(inside).toMatchObject({ sprite: BOMB, attachTo: circle!.id });
    expect(inside.height).toBeGreaterThanOrEqual(1.8 * 0.03);
    // It grows in as the circle springs open, at the circle's centre.
    expect(inside.keys.map((k) => [k.atMs, k.scale ?? 1, k.x, k.y])).toEqual([
      [1500, 0, circle!.x, circle!.y],
      [1700, 1.12, circle!.x, circle!.y],
      [1800, 1, circle!.x, circle!.y],
    ]);
    // Drawn over everyone on stage.
    expect(circle!.zIndex).toBeGreaterThan(Math.max(...p.actors.map((a) => a.zIndex), ...hangar().props.map((x) => x.zIndex)));
    expect(inside.zIndex).toBeGreaterThan(circle!.zIndex);
    expect(notes.get(0)).toEqual(['decoy bomb box with wires is named ("box" at 1200 ms) and seen 3.0% of the frame tall, too small to read: ringed from 1200 ms, and shown in a close-up circle from 1500 ms (KI-846)']);
    expect(hasCloseUp(p, BOMB)).toBe(true);
  });

  it('clear of the people, the thing itself, the narrator corner and the captions, in the picture, to the shot end', () => {
    const corner = narratorZone({ height: 0.4 }).reserved;
    const band = { x0: 0.1, x1: 0.9, y0: 0.82, y1: 0.95 };
    const p0 = scene([actor('a', 0.62), actor('b', 0.88)], [prop('p1', BOMB, 0.45, { keys: [key(0, 0.45, { y: 0.7 })] })]);
    const { moved } = closeUps([shot('SH001', p0)], options({ SH001: said(['bomb', 400]) }, { corner: () => corner, band }));
    const p = moved.get(0)!;
    const circle = p.shapes.find((s) => s.fill)!;
    for (let ms = circle.atMs; ms < MS; ms += 100) {
      const c = seen(p, ms, shapeBox(circle));
      expect(c.x0).toBeGreaterThanOrEqual(0);
      expect(c.x1).toBeLessThanOrEqual(1);
      expect(c.y0).toBeGreaterThanOrEqual(0);
      expect(c.y1).toBeLessThanOrEqual(1);
      expect(meets(c, corner)).toBe(false);
      expect(meets(c, band)).toBe(false);
      for (const a of p.actors) expect(meets(c, seen(p, ms, figureAt(a, ms, () => 0.5)))).toBe(false);
      const st = propAt(p.props[0]!, ms)!;
      expect(meets(c, seen(p, ms, { x0: st.x - 0.01, x1: st.x + 0.01, y0: st.y - 0.015, y1: st.y + 0.015 }))).toBe(false);
    }
  });

  it('no sooner than RING_FROM_MS, and soon enough to be seen a second before the shot ends', () => {
    const at = (ms: number) => closeUps([shot('SH001', hangar())], options({ SH001: said(['box', ms]) })).moved.get(0)!.shapes[0]!.atMs;
    expect(at(0)).toBe(RING_FROM_MS);
    expect(at(3800)).toBe(MS - CIRCLE_AFTER_MS - 1000);
  });

  it('on a graded set the circle goes under the cast layer, the ring and line over it, the drawing inside over the whole cast', () => {
    const night = scene([actor('a', 0.75)], [prop('p1', BOMB, 0.3)], { set: { background: HANGAR, colour: '#ffffff', tint: { colour: '#203060', opacity: 0.5, keepPops: true } } });
    const p = closeUps([shot('SH001', night)], options({ SH001: said(['box', 500]) })).moved.get(0)!;
    expect(p.shapes.map((s) => [s.kind, s.zIndex])).toEqual(p.shapes.length === 3 ? [['ellipse', 11], ['line', 11], ['ellipse', 10]] : [['ellipse', 11], ['ellipse', 10]]);
    expect(p.props.at(-1)!.zIndex).toBe(31);
  });

  it('one a shot: the first thing named; the rest noted', () => {
    const p0 = scene([actor('a', 0.75)], [prop('p1', BOMB, 0.3), prop('p2', CASH, 0.55)]);
    const { moved, notes } = closeUps([shot('SH001', p0)], options({ SH001: said(['cash', 600], ['box', 900]) }));
    expect(moved.get(0)!.props.at(-1)!.sprite).toBe(CASH);
    expect(notes.get(0)![1]).toBe('decoy bomb box with wires is named ("box" at 900 ms) and seen 3.0% of the frame tall, too small to read: no close-up, the shot has one already (of sack of cash) (KI-846)');
  });

  it('left, and noted: a thing still moving too late, a shot too short, no room beside it, a shot that would be worse', () => {
    const left = (p0: RenderStageParams, ms = MS, o: Partial<CloseUpOptions> = {}) => {
      const r = closeUps([shot('SH001', p0, ms)], options({ SH001: said(['box', 300]) }, o));
      expect(r.moved.size).toBe(0);
      return r.notes.get(0)![0]!.split(': no close-up, ')[1];
    };
    expect(left(scene([], [prop('p1', BOMB, 0.3, { keys: [key(0, 0.3), key(3900, 0.6)] })]))).toBe('it is not standing still 1300 ms before the shot ends (KI-846)');
    expect(left(hangar(), 1200)).toBe('it is not standing still 1300 ms before the shot ends (KI-846)');
    const crowd = scene([0.08, 0.2, 0.32, 0.44, 0.56, 0.68, 0.8, 0.92].map((x, k) => actor(`c${k}`, x, { height: 0.9 })), [prop('p1', BOMB, 0.5)]);
    expect(left(crowd)).toBe("no place for the circle beside it is clear of the people, the other things, the narrator's corner and the captions, and in the picture, long enough (KI-846)");
    expect(left(hangar(), MS, { ok: () => null })).toBe("the shot would be worse in other ways (the narrator's corner, the captions, someone out of the picture, or too long a still) (KI-846)");
  });

  it('the ring drawn tighter, an oval round the thing, where a round one would meet the captions', () => {
    const band = { x0: 0.1, x1: 0.9, y0: 0.7, y1: 0.95 };
    const p0 = scene([], [prop('p1', BOMB, 0.5, { keys: [key(0, 0.5, { y: 0.66 })] })]);
    const p = closeUps([shot('SH001', p0)], options({ SH001: said(['box', 500]) }, { aspect: () => 2, band })).moved.get(0)!;
    const ring = p.shapes[0]!;
    expect(ring.y + ring.h / 2).toBeLessThanOrEqual(band.y0);
    // Wider than tall as seen, round the drawing (0.06 wide, 0.03 tall) with room.
    expect(ring.w * FRAME_ASPECT).toBeGreaterThan(ring.h);
    expect(ring.h).toBeGreaterThanOrEqual(0.03 * 1.3);
    expect(ring.w * FRAME_ASPECT).toBeGreaterThanOrEqual(0.06 * 1.3);
  });

  it("a smaller circle where the full one has no room", () => {
    const ceiling = { x0: 0, x1: 1, y0: 0, y1: 0.32 };
    const band = { x0: 0, x1: 1, y0: 0.6, y1: 0.95 };
    const p0 = scene([], [prop('p1', BOMB, 0.5, { keys: [key(0, 0.5, { y: 0.46 })] })]);
    const p = closeUps([shot('SH001', p0)], options({ SH001: said(['box', 500]) }, { corner: () => ceiling, band })).moved.get(0)!;
    const circle = p.shapes.find((s) => s.fill)!;
    expect(circle.h).toBeCloseTo(CLOSE_SMALLER, 4);
    expect(circle.y - circle.h / 2).toBeGreaterThanOrEqual(ceiling.y1);
    expect(circle.y + circle.h / 2).toBeLessThanOrEqual(band.y0);
  });

  /** A thing the camera takes down into the captions from 2 s on: its close-up has room only for a while. */
  const sinking = (motion: CloseUpOptions['motion'] = 'cartoon', heardAt = 300) => {
    const band = { x0: 0, x1: 1, y0: 0.72, y1: 0.95 };
    const camera = { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' as const }, { atMs: 2000, zoom: 1, x: 0, y: 0, ease: 'smooth' as const }, { atMs: 3900, zoom: 2, x: 0, y: 0, ease: 'smooth' as const }] };
    const p0 = scene([], [prop('p1', BOMB, 0.5, { height: 0.025, keys: [key(0, 0.5, { y: 0.62 })] })], { camera });
    const heard = { SH001: said(['box', heardAt]) };
    const { moved, notes } = closeUps([shot('SH001', p0)], options(heard, { band, motion }));
    const open = closeUps([shot('SH001', p0)], options(heard, { motion })).moved.get(0)!;
    return { band, p: moved.get(0)!, note: notes.get(0)![0]!, open };
  };
  /** When a close-up's shapes are all gone. */
  const goneBy = (p: RenderStageParams) => p.shapes.find((s) => s.fill)!.untilMs! + SHRINK_OUT_MS;

  it('closed early, all gone by the last moment it has room, where the camera later takes it into the captions; to the end where it does not', () => {
    const { band, p, note, open } = sinking();
    const circle = p.shapes.find((s) => s.fill)!;
    const until = goneBy(p);
    // Seen whole for its second; the ring, the line and the circle end together.
    expect(until).toBeGreaterThanOrEqual(circle.atMs + CLOSE_SEEN_MS);
    expect(p.shapes.map((s) => s.untilMs)).toEqual([circle.untilMs, circle.untilMs, circle.untilMs]);
    // Clear of the captions as long as any of it is drawn, its shrinking away included, and not 100 ms on.
    const under = (ms: number) => p.shapes.some((s) => s.kind === 'ellipse' && meets(seen(p, ms, shapeBox(s)), band));
    for (let ms = circle.atMs; ms <= until; ms += 100) expect(under(ms), `${ms} ms`).toBe(false);
    expect(under(until + 100)).toBe(true);
    expect(note).toContain(`to ${until} ms (no room after)`);
    expect(open.shapes.every((s) => s.untilMs === undefined && s.shrinksTo === undefined)).toBe(true);
    // The drawing inside is the same one that lasts to the shot's end: it goes only as its circle does.
    expect(p.props.at(-1)!.keys).toHaveLength(open.props.at(-1)!.keys.length);
  });

  it('closing, no frame shows an empty circle or a line that hangs on nothing (KI-983)', () => {
    // Story 1's hangar (SH003): the two boxes were gone while their white circle, a third of the picture wide, stood
    // empty for four frames, and a loose dash floated between it and the ring for three.
    for (const motion of ['cartoon', 'calm'] as const) {
      // Named at a frame, and between two.
      for (const heardAt of [300, 317, 409]) {
        const { p } = sinking(motion, heardAt);
        const [ring, line, circle] = p.shapes as [(typeof p.shapes)[number], (typeof p.shapes)[number], (typeof p.shapes)[number]];
        const inside = p.props.at(-1)!;
        const until = goneBy(p);
        const turn = (line.rotationKeys[0]!.rotation * Math.PI) / 180;
        const drawn: number[] = [];
        for (let f = Math.floor(((until - 300) * 30) / 1000); f <= Math.ceil(((until + 200) * 30) / 1000); f++) {
          const ms = (f * 1000) / 30;
          const left = closingAt(circle, ms);
          drawn.push(left);
          // All of it goes at one pace, and none of it is there from the checked moment on.
          expect([ring, line].map((s) => closingAt(s, ms))).toEqual([left, left]);
          if (ms >= until) expect(left).toBe(0);
          // The drawing fills its circle as it did, whatever the circle's size (stage.tsx draws it at both).
          expect(propAt(inside, ms, motion)!.scale).toBe(1);
          expect([inside.keys.at(-1)!.x, inside.keys.at(-1)!.y]).toEqual([circle.x, circle.y]);
          // The line's end is on the circle's edge, in shares of the frame's height.
          const half = (left * line.w * FRAME_ASPECT) / 2;
          const x = shrunkToward(line.x, line.shrinksTo!.x, left) * FRAME_ASPECT + half * Math.cos(turn);
          const y = shrunkToward(line.y, line.shrinksTo!.y, left) + half * Math.sin(turn);
          const off = Math.hypot(x - circle.x * FRAME_ASPECT, y - circle.y) - (left * circle.h) / 2;
          expect(Math.abs(off), `${motion}, ${heardAt} ms, frame ${f}`).toBeLessThan(0.001);
        }
        // Whole, then three or four frames smaller each time, then nothing.
        const going = drawn.filter((x) => x > 0 && x < 1);
        expect(going.length).toBeGreaterThanOrEqual(3);
        expect(going.length).toBeLessThanOrEqual(4);
        expect(drawn).toEqual([...drawn].sort((a, b) => b - a));
        expect([drawn[0], drawn.at(-1)]).toEqual([1, 0]);
      }
    }
  });

  it('its closing is something the shot is seen to do, as it was: the camera is not moved for want of it', () => {
    const { p } = sinking();
    const still = { ...p, camera: { keys: [p.camera.keys[0]!] } };
    // Nothing else acts here once the circle is open: still to when it closes, and again from then to the shot's end.
    const long = 9000;
    expect(longestStillMs(still, long)).toBe(long - goneBy(p));
    // A thought bubble that ends has never been counted, and is not now.
    const bubble = { id: 's1', kind: 'bubble' as const, x: 0.5, y: 0.3, w: 0.3, h: 0.3, atMs: 0, rotationKeys: [], zIndex: 5 };
    const thinks = (o: object) => longestStillMs(scene([], [], { shapes: [{ ...bubble, ...o }] }), long);
    expect(thinks({ untilMs: 3000 })).toBe(thinks({}));
  });

  it("clear of the shot's own shapes (a callout already drawn)", () => {
    const callout = { id: 'c1', kind: 'ellipse' as const, x: 0.5, y: 0.3, w: 1, h: 0.6, atMs: 0, rotationKeys: [], zIndex: 40 };
    const p0 = scene([], [prop('p1', BOMB, 0.5, { keys: [key(0, 0.5, { y: 0.8 })] })], { shapes: [callout] });
    const p = closeUps([shot('SH001', p0)], options({ SH001: said(['box', 500]) })).moved.get(0)!;
    const circle = p.shapes.find((x) => x.fill)!;
    expect(meets(shapeBox(circle), shapeBox(callout))).toBe(false);
  });

  it("a ring kept in the picture: tighter where the thing stands at the frame's edge", () => {
    const p0 = scene([], [prop('p1', BOMB, 0.02, { keys: [key(0, 0.02, { y: 0.5 })] })]);
    const p = closeUps([shot('SH001', p0)], options({ SH001: said(['box', 500]) })).moved.get(0)!;
    const ring = shapeBox(p.shapes[0]!);
    expect(ring.x0).toBeGreaterThanOrEqual(0);
    expect(ring.x1).toBeLessThanOrEqual(1);
  });

  it('none where the room lasts less than CLOSE_SEEN_MS (the camera takes it into the captions at once)', () => {
    const band = { x0: 0, x1: 1, y0: 0.72, y1: 0.95 };
    const camera = { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' as const }, { atMs: 1200, zoom: 2, x: 0, y: 0, ease: 'smooth' as const }] };
    const p0 = scene([], [prop('p1', BOMB, 0.5, { height: 0.025, keys: [key(0, 0.5, { y: 0.62 })] })], { camera });
    expect(closeUps([shot('SH001', p0)], options({ SH001: said(['box', 300]) }, { band })).moved.size).toBe(0);
  });

  it('where it can only close early, the place that keeps it longest', () => {
    // Under the band, a callout above, someone popping in up and to the left at 2 s and up and to the right at 3 s.
    const band = { x0: 0, x1: 1, y0: 0.66, y1: 0.95 };
    const callout = { id: 'c1', kind: 'ellipse' as const, x: 0.5, y: 0.25, w: 0.15, h: 0.5, atMs: 0, rotationKeys: [], zIndex: 40 };
    const p0 = scene(
      [actor('l', 0.22, { y: 0.62, height: 0.6, enter: { atMs: 2000, from: 'none' } }), actor('r', 0.78, { y: 0.62, height: 0.6, enter: { atMs: 3000, from: 'none' } })],
      [prop('p1', BOMB, 0.5, { keys: [key(0, 0.5, { y: 0.6 })] })],
      { shapes: [callout] },
    );
    const p = closeUps([shot('SH001', p0)], options({ SH001: said(['box', 300]) }, { band })).moved.get(0)!;
    const circle = p.shapes.find((x) => x.fill && x.id !== 'c1')!;
    expect(circle.x).toBeGreaterThan(0.5);
    expect(goneBy(p)).toBeGreaterThanOrEqual(2800);
  });

  it('its line clear of the other things too, not only the circle', () => {
    // A sack just beyond the ring, up and to the left: the circle nearest that way would take it in, one further off
    // clears it but its line would cross it.
    const sack = prop('p2', CASH, 0.4513, { keys: [key(0, 0.4513, { y: 0.55 })] });
    const p0 = scene([], [prop('p1', BOMB, 0.5, { keys: [key(0, 0.5, { y: 0.6 })] }), sack]);
    const p = closeUps([shot('SH001', p0)], options({ SH001: said(['box', 500]) })).moved.get(0)!;
    const line = p.shapes.find((x) => x.kind === 'line')!;
    const a = (line.rotationKeys[0]!.rotation * Math.PI) / 180;
    const box = { x0: 0.4513 - 0.015 / FRAME_ASPECT, x1: 0.4513 + 0.015 / FRAME_ASPECT, y0: 0.535, y1: 0.565 };
    for (let k = -10; k <= 10; k++) {
      const x = line.x + ((k / 10) * line.w * Math.cos(a)) / 2;
      const y = line.y + ((k / 10) * line.w * Math.sin(a) * FRAME_ASPECT) / 2;
      expect(x > box.x0 && x < box.x1 && y > box.y0 && y < box.y1).toBe(false);
    }
  });

  it('of the copies of one thing, the one seen largest', () => {
    const p0 = scene([], [prop('p1', BOMB, 0.3, { height: 0.02 }), prop('p2', BOMB, 0.6, { height: 0.04, keys: [key(0, 0.6)] })]);
    const p = closeUps([shot('SH001', p0)], options({ SH001: said(['box', 500]) })).moved.get(0)!;
    expect(p.shapes[0]!.x).toBe(0.6);
  });

  it('not where a close-up would show it hardly larger than it is seen', () => {
    const wide = scene([], [prop('p1', BOMB, 0.3, { height: 0.05 })]);
    expect(closeUpOf(wide, MS, 0, 500, { look: LOOK, motion: 'cartoon', aspect: () => 4, corner: null, band: null })).toBe('a close-up would show it hardly larger than it is seen');
  });

  it('the continuity check counts a named thing too small to read with no close-up (SMALL), and not once it has one', () => {
    const heard = new Map([['SH001', said(['box', 1200])]]);
    const before = shot('SH001', hangar());
    expect(continuityFlags([before], undefined, undefined, { heard }).filter((f) => f.kind === 'SMALL').map((f) => f.detail)).toEqual(['SMALL SH001 decoy bomb box with wires: named ("box" at 1200 ms) and seen 3.0% of the frame tall, too small to read, with no close-up']);
    const after = { ...before, params: closeUps([before], options({ SH001: said(['box', 1200]) })).moved.get(0)! };
    expect(continuityFlags([after], undefined, undefined, { heard }).filter((f) => f.kind === 'SMALL')).toEqual([]);
  });
});

describe('in the scene builder (KI-846)', () => {
  const planned = (id: string, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs: 0, endMs: MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const build = (closeUpsOn: boolean) =>
    buildScenes({
      planned: [planned('SH001', scene([actor('a', 0.75)], [prop('p1', BOMB, 0.3)]))],
      has: () => true,
      anchorPath: null,
      ambient: new Map(),
      surfaces: new Map(),
      maxHold: 60_000,
      motion: 'cartoon',
      spriteAspect: () => 0.5,
      places: { rooms: new Map(), vehicles: new Map() },
      ...(closeUpsOn ? { closeUps: { heard: new Map([['SH001', said(['box', 1000])]]), look: LOOK } } : {}),
    });

  it('a named thing too small to read is ringed and shown in a close-up circle, and the report says so', () => {
    const built = build(true);
    const p = built.final[0]!.params as RenderStageParams;
    expect(hasCloseUp(p, BOMB)).toBe(true);
    expect(built.reports[0]!.notes.filter((n) => n.includes('KI-846'))).toHaveLength(1);
  });

  it('without the words, nothing changes', () => {
    const p = build(false).final[0]!.params as RenderStageParams;
    expect(p.shapes).toEqual([]);
    expect(hasCloseUp(p, BOMB)).toBe(false);
  });
});

describe('a prop in the way by what it draws, not its rectangle (CLOSE-2, KI-847)', () => {
  /** A picture drawn only where `drawn(col, row)` says, in a grid of 32. */
  const fillOf = (drawn: (c: number, r: number) => boolean): DrawnFill => {
    const cells = Array.from({ length: 32 * 32 }, (_, k): number => (drawn(k % 32, Math.floor(k / 32)) ? 1 : 0));
    return { cols: 32, rows: 32, cells, total: cells.reduce((x, y) => x + y, 0) };
  };
  // Story 1's SH084: the GPS low on the right by the bench, the captions to its left, the abandoned helicopter's
  // rectangle over all the room above it; its drawing (here its lower left: the cabin and the skids) well clear of it.
  const band = { x0: 0.25, x1: 0.75, y0: 0.71, y1: 0.93 };
  const heli = (o: Partial<StagePropKey> = {}) => prop('p2', HELI, 0.6, { height: 0.5, zIndex: 9, keys: [key(0, 0.6, { y: 0.6, ...o })] });
  const sh084 = (o: Partial<StagePropKey> = {}) => scene([], [prop('p1', BOMB, 0.88, { height: 0.021, keys: [key(0, 0.88, { y: 0.84 })] }), heli(o)]);
  const aspect = (sprite: string) => (sprite === HELI ? 2 : 1);
  const lowerLeft = fillOf((c, r) => r >= 16 && c < 24);
  const heliBox = (p: RenderStageParams, ms: number) => {
    const st = propAt(p.props[1]!, ms)!;
    const hw = (0.5 * 2) / FRAME_ASPECT / 2;
    return seen(p, ms, { x0: st.x - hw, x1: st.x + hw, y0: st.y - 0.25, y1: st.y + 0.25 });
  };
  const run = (p: RenderStageParams, fill?: (sprite: string) => DrawnFill | undefined) => closeUps([shot('SH084', p)], options({ SH084: said(['bomb', 1267]) }, { aspect, band, ...(fill ? { fill } : {}) }));

  it("the share of a picture's drawing a box covers: by its cells' opacity, mirrored with it", () => {
    const corner = { cols: 2, rows: 2, cells: [1, 0, 0, 0], total: 1 };
    const at = { x0: 0, x1: 1, y0: 0, y1: 1 };
    expect(coveredShare(corner, at, { x0: 0, x1: 0.5, y0: 0, y1: 1 }, false)).toBe(1);
    expect(coveredShare(corner, at, { x0: 0, x1: 0.5, y0: 0, y1: 1 }, true)).toBe(0);
    expect(coveredShare(corner, at, { x0: 0, x1: 0.25, y0: 0, y1: 0.5 }, false)).toBeCloseTo(0.5, 9);
    expect(coveredShare(corner, at, { x0: 2, x1: 3, y0: 0, y1: 1 }, false)).toBe(0);
  });

  it("where every place meets a large thing's rectangle, the circle may cover its empty part, and at most COVER_MOST of what it draws", () => {
    expect(run(sh084()).moved.size).toBe(0);
    const { moved, notes } = run(sh084(), (s) => (s === HELI ? lowerLeft : undefined));
    const p = moved.get(0)!;
    expect(notes.get(0)![0]).toContain('shown in a close-up circle');
    const circle = p.shapes.find((x) => x.fill)!;
    const line = p.shapes.find((x) => x.kind === 'line')!;
    let met = false;
    for (let ms = circle.atMs; ms < MS; ms += 100) {
      const c = seen(p, ms, shapeBox(circle));
      met ||= meets(c, heliBox(p, ms));
      expect(coveredShare(lowerLeft, heliBox(p, ms), c, false)).toBeLessThanOrEqual(COVER_MOST);
      expect(meets(c, band)).toBe(false);
      expect(meets(seen(p, ms, shapeBox(line)), band)).toBe(false);
    }
    // It does meet the rectangle: the rule is what let it in.
    expect(met).toBe(true);
  });

  it('not where it would cover more of the drawing than that, nor a large thing turned, nor the thing itself', () => {
    // Drawn all over: the place its empty part allowed would cover more of it than COVER_MOST, so another is found,
    // on its very edge, covering no more than that.
    const full = fillOf(() => true);
    const open = run(sh084(), (s) => (s === HELI ? lowerLeft : undefined)).moved.get(0)!;
    const wide = open.shapes.find((x) => x.fill)!;
    expect(coveredShare(full, heliBox(open, MS - 1), seen(open, MS - 1, shapeBox(wide)), false)).toBeGreaterThan(COVER_MOST);
    const q = run(sh084(), (s) => (s === HELI ? full : undefined)).moved.get(0)!;
    const edge = q.shapes.find((x) => x.fill)!;
    expect(edge).not.toEqual(wide);
    for (let ms = edge.atMs; ms < MS; ms += 100) expect(coveredShare(full, heliBox(q, ms), seen(q, ms, shapeBox(edge)), false)).toBeLessThanOrEqual(COVER_MOST);
    expect(run(sh084({ rotation: 10 }), (s) => (s === HELI ? lowerLeft : undefined)).moved.size).toBe(0);
    // The thing's own picture read as empty: still in the way by its rectangle (the ring is round it, the circle beside).
    const p = run(sh084(), (s) => (s === HELI ? lowerLeft : fillOf(() => false))).moved.get(0)!;
    const circle = p.shapes.find((x) => x.fill)!;
    const thing = { x0: 0.88 - 0.0105 / FRAME_ASPECT, x1: 0.88 + 0.0105 / FRAME_ASPECT, y0: 0.84 - 0.0105, y1: 0.84 + 0.0105 };
    for (let ms = circle.atMs; ms < MS; ms += 100) expect(meets(seen(p, ms, shapeBox(circle)), seen(p, ms, thing))).toBe(false);
  });

  it('a place clear of every rectangle is taken first', () => {
    // A large thing's empty rectangle up and to the left of the bomb, where the circle is tried first; room up and to
    // its right, clear of everything.
    const p0 = scene([], [prop('p1', BOMB, 0.5, { keys: [key(0, 0.5, { y: 0.8 })] }), prop('p2', HELI, 0.2, { height: 0.5, zIndex: 9, keys: [key(0, 0.2, { y: 0.45 })] })]);
    const strict = closeUps([shot('SH001', p0)], options({ SH001: said(['box', 500]) }, { aspect })).moved.get(0)!;
    const loose = closeUps([shot('SH001', p0)], options({ SH001: said(['box', 500]) }, { aspect, fill: (s) => (s === HELI ? fillOf(() => false) : undefined) })).moved.get(0)!;
    expect(loose).toEqual(strict);
    // Up and to the right, clear of the rectangle: not over its empty part, up and to the left.
    expect(strict.shapes.find((x) => x.fill)!.x).toBeGreaterThan(0.5);
  });

  it('a picture drawn mirrored is judged as the stage draws it', () => {
    // On screen: a strip down its left and its lower left. The picture itself is the mirror of that.
    const onScreen = (c: number, r: number) => c < 12 || (r >= 16 && c < 24);
    const plain = run(sh084(), (s) => (s === HELI ? fillOf(onScreen) : undefined)).moved.get(0)!;
    const p = sh084();
    const flipped = { ...p, props: p.props.map((q) => (q.sprite === HELI ? { ...q, flip: true } : q)) };
    const mirrored = run(flipped, (s) => (s === HELI ? fillOf((c, r) => onScreen(31 - c, r)) : undefined)).moved.get(0)!;
    expect(mirrored.shapes).toEqual(plain.shapes);
  });

  it('another prop whose picture was not read stays in the way by its rectangle', () => {
    const open = run(sh084(), (s) => (s === HELI ? lowerLeft : undefined)).moved.get(0)!;
    const wide = open.shapes.find((x) => x.fill)!;
    // A box with no picture read, where that circle was.
    const p = sh084();
    const box = prop('p3', CASH, wide.x, { height: 0.1, keys: [key(0, wide.x, { y: wide.y })] });
    const got = run({ ...p, props: [...p.props, box] }, (s) => (s === HELI ? lowerLeft : undefined)).moved.get(0);
    const rect = { x0: wide.x - 0.05 / FRAME_ASPECT, x1: wide.x + 0.05 / FRAME_ASPECT, y0: wide.y - 0.05, y1: wide.y + 0.05 };
    const circle = got?.shapes.find((x) => x.fill);
    if (got && circle) for (let ms = circle.atMs; ms < MS; ms += 100) expect(meets(seen(got, ms, shapeBox(circle)), seen(got, ms, rect))).toBe(false);
  });
});

