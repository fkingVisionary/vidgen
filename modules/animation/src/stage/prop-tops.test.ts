import { RenderStageParams, narratorZone, type StageActor, type StageProp } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { clearCaptionBand } from './captions.ts';
import type { DrawnFill } from './closeups.ts';
import { copiesApart } from './copies.ts';
import { clearNarratorZone } from './narrator.ts';
import type { PlannedScene } from './plan.ts';
import { flatTopsOf, isFlatTopped, levelsOf } from './prop-tops.ts';
import { propIssues, settleProps, tablesOnce, type SetSurfaces } from './surfaces.ts';

/**
 * A thing on a table that is a prop (KI-983): the room has no painted table, the art director made the table a prop,
 * and the letter staged on it lay on the floor in front of its legs.
 */
// Under its story's tag, as every drawing of a new story is.
const TABLE = 'cast/props/kitchen-table-s0a1b2c.png';
const CASE = 'cast/props/display-case.png';
const CRATE = 'cast/props/wooden-crate.png';
const LETTER = 'cast/props/letter.png';
const RING = 'cast/props/diamond-ring.png';
const CHAIR = 'cast/props/chair.png';
const SHAPES: Record<string, number> = { [TABLE]: 1.6, [CASE]: 0.8, [CRATE]: 1.2, [LETTER]: 1.4, [RING]: 1, [CHAIR]: 0.6 };
const aspect = (sprite: string) => SHAPES[sprite] ?? null;
const large = { sprites: new Set([TABLE, CASE, CHAIR]), maxHeight: 0.9 };
const tops = { sprites: new Set([TABLE, CASE, CRATE]), aspect };
const ROOM: SetSurfaces = { floorY: 0.95, surfaces: [], tops };

const prop = (id: string, sprite: string, height: number, x: number, y: number, o: Partial<StageProp> = {}): StageProp => ({
  id,
  sprite,
  height,
  keys: [{ atMs: 0, x, y, rotation: 0 }],
  arc: 0,
  zIndex: 30,
  placement: 'rests',
  ...o,
});
const table = (x = 0.6, o: Partial<StageProp> = {}) => prop('table', TABLE, 0.25, x, 0.8, o);
const letter = (x = 0.62, y = 0.66, o: Partial<StageProp> = {}) => prop('letter', LETTER, 0.08, x, y, o);
const scene = (...props: StageProp[]): RenderStageParams =>
  RenderStageParams.parse({
    set: { background: 'cast/sets/room.png', colour: '#ffffff' },
    actors: [],
    props,
    pops: [],
    shapes: [],
    camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] },
    effects: [],
  });
// The poses of a man: two drawn with a table and a desk of their own, and one that stands.
const [WRITES, DESK, STANDS] = ['writes', 'types', 'base'].map((x) => `cast/characters/man/${x}.png`) as [string, string, string];
const posed = new Map([[WRITES, 'table'], [DESK, 'desk']]);
const man = (x: number, ...sprites: string[]): StageActor => ({
  id: 'man',
  poses: sprites.map((sprite, n) => ({ atMs: n * 1000, sprite })),
  x,
  y: 0.95,
  height: 0.6,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
});
const settle = (s: SetSurfaces | null, ...props: StageProp[]) => settleProps(scene(...props), s, true, large, aspect);
const at = (r: { params: RenderStageParams }, id: string) => {
  const p = r.params.props.find((x) => x.id === id)!;
  const last = p.keys.at(-1)!;
  return { x: last.x, foot: Math.round((last.y + p.height / 2) * 1000) / 1000 };
};

describe('a thing lies on the furniture it was staged over (KI-983)', () => {
  it('the letter on the kitchen table, and the ring on the display case', () => {
    const r = settle(ROOM, table(), letter());
    expect(at(r, 'table')).toEqual({ x: 0.6, foot: 0.95 });
    expect(at(r, 'letter')).toEqual({ x: 0.62, foot: 0.7 });
    expect(settle(ROOM, table(), letter(0.62, 0.6)).notes).toContain('prop letter rests on kitchen table');
    expect(propIssues(r.params, ROOM, 0.3, true, large)).toEqual([]);

    const shop = settle(ROOM, prop('case', CASE, 0.55, 0.7, 0.67), prop('ring', RING, 0.05, 0.7, 0.42));
    expect(at(shop, 'ring')).toEqual({ x: 0.7, foot: 0.4 });
    expect(propIssues(shop.params, ROOM, 0.3, true, large)).toEqual([]);
  });

  it('is drawn over it, whichever of the two the staging named first, and both behind the people', () => {
    for (const props of [[table(), letter()], [letter(), table()]]) {
      const { params } = settle(ROOM, ...props);
      const z = (id: string) => params.props.findIndex((x) => x.id === id) / 100 + params.props.find((x) => x.id === id)!.zIndex;
      expect(z('letter')).toBeGreaterThan(z('table'));
      expect(Math.max(...params.props.map((x) => x.zIndex))).toBeLessThan(10);
    }
  });

  it('lies wholly on its top, whatever the size of the furniture', () => {
    // The table is 0.225 of the frame wide: staged over its very edge, the letter is not half in the air.
    expect(at(settle(ROOM, table(), letter(0.71)), 'letter')).toEqual({ x: 0.682, foot: 0.7 });
    const small = settle(ROOM, table(0.6, { height: 0.18 }), letter());
    expect(at(small, 'letter')).toEqual({ x: 0.62, foot: 0.77 });
    const drawnSmaller = settle(ROOM, prop('crate', CRATE, 0.28, 0.6, 0.8), letter(0.6));
    expect(at(drawnSmaller, 'letter')).toEqual({ x: 0.6, foot: 0.67 });
  });

  it('goes with furniture the picture holds back at its edge', () => {
    // Staged half out of the picture, the table is set down whole in it, and the letter with it.
    const r = settle(ROOM, table(0.96), letter(0.93));
    const moved = at(r, 'table').x - 0.96;
    expect(moved).toBeLessThan(-0.01);
    expect(at(r, 'letter').foot).toBe(0.7);
    expect(at(r, 'letter').x).toBeCloseTo(0.93 + moved, 3);
  });

  it('furniture that comes later holds what comes with it or after it, never what was there before', () => {
    const later = table(0.6, { keys: [{ atMs: 2000, x: 0.6, y: 0.8 }] });
    const on = (atMs: number) => at(settle(ROOM, later, letter(0.62, 0.66, { keys: [{ atMs, x: 0.62, y: 0.66 }] })), 'letter').foot;
    expect([on(2000), on(3000)]).toEqual([0.7, 0.7]);
    // It would hang in the air for two seconds.
    expect([on(0), on(1999)]).toEqual([0.95, 0.95]);
  });

  it('furniture that leaves holds nothing; pushed in, it holds what is put on it once it stands', () => {
    const way = (keys: StageProp['keys']) => table(0.6, { placement: 'moves', keys });
    const out = way([{ atMs: 0, x: 0.6, y: 0.8 }, { atMs: 3000, x: 1.3, y: 0.8 }]);
    expect(at(settle(ROOM, out, letter()), 'letter').foot).toBe(0.95);
    const pushedIn = way([{ atMs: 0, x: 1.3, y: 0.8 }, { atMs: 2000, x: 0.6, y: 0.8 }]);
    const late = letter(0.62, 0.66, { keys: [{ atMs: 2500, x: 0.62, y: 0.66 }] });
    expect(at(settle(ROOM, pushedIn, late), 'letter').foot).toBe(0.7);
    expect(at(settle(ROOM, pushedIn, letter()), 'letter').foot).toBe(0.95);
  });

  it('a thing dropped over it lands on it, and one that is tall enough is told from the floor by its foot', () => {
    const drop = letter(0.62, 0.66, { placement: 'moves', arc: 40, keys: [{ atMs: 0, x: 0.62, y: -0.1 }, { atMs: 600, x: 0.62, y: 0.6 }] });
    expect(at(settle(ROOM, table(), drop), 'letter')).toEqual({ x: 0.62, foot: 0.7 });
    const bag = (y: number) => at(settle(ROOM, table(), prop('bag', 'cast/props/bag.png', 0.2, 0.6, y)), 'bag').foot;
    expect([bag(0.6), bag(0.85)]).toEqual([0.7, 0.95]);
  });

  it('a crate on a crate, and what lies on the upper one', () => {
    const r = settle(ROOM, letter(0.5, 0.42), prop('up', CRATE, 0.25, 0.5, 0.55), prop('low', CRATE, 0.25, 0.5, 0.82));
    expect([at(r, 'low').foot, at(r, 'up').foot, at(r, 'letter').foot]).toEqual([0.95, 0.7, 0.45]);
    const z = (id: string) => r.params.props.findIndex((x) => x.id === id) / 100 + r.params.props.find((x) => x.id === id)!.zIndex;
    expect(z('letter')).toBeGreaterThan(z('up'));
    expect(z('up')).toBeGreaterThan(z('low'));
    expect(propIssues(r.params, ROOM, 0.3, true, large)).toEqual([]);
  });

  it('a bed is lain on where it is level, mirrored or not: not on its headboard', () => {
    // Its headboard is the left quarter of the drawing, its mattress half as high.
    const cells = Array.from({ length: 32 * 32 }, (_, k) => (k % 32 < 6 || Math.floor(k / 32) >= 16 ? 1 : 0));
    const bed: DrawnFill = { cols: 32, rows: 32, cells, total: cells.reduce((a: number, b) => a + b, 0) };
    const BED = 'cast/props/bed.png';
    const s: SetSurfaces = { floorY: 0.95, surfaces: [], tops: { sprites: new Set([BED]), aspect: () => 1.6, fill: () => bed } };
    const put = (x: number, flip: boolean) => {
      const furniture = prop('bed', BED, 0.3, 0.6, 0.8, flip ? { flip: true } : {});
      const r = settleProps(scene(furniture, letter(x, 0.66)), s, true, { sprites: new Set([BED]) }, () => 1.6);
      return at(r, 'letter');
    };
    // The bed is 0.27 wide, from 0.465 to 0.735.
    expect(put(0.65, false)).toEqual({ x: 0.65, foot: 0.8 });
    expect(put(0.65, true)).toEqual({ x: 0.648, foot: 0.8 });
    // Over the headboard: beside it on the mattress.
    expect(put(0.48, false).foot).toBe(0.8);
    expect(put(0.48, false).x).toBeGreaterThan(0.52);
    expect(put(0.48, true)).toEqual({ x: 0.501, foot: 0.8 });
    expect(levelsOf(bed)).toEqual([{ x0: 6 / 32, x1: 1, y: 0.5 }]);
  });
});

describe('a later step that moves the furniture moves what lies on it (KI-983)', () => {
  const lies = (p: RenderStageParams, id = 'letter', on = 'table') => {
    const [thing, furniture] = [at({ params: p }, id), at({ params: p }, on)];
    const host = p.props.find((x) => x.id === on)!;
    expect(thing.foot).toBeCloseTo(furniture.foot - host.height, 2);
    expect(Math.abs(thing.x - furniture.x)).toBeLessThan((host.height * SHAPES[host.sprite]!) / (16 / 9) / 2);
    expect(propIssues(p, ROOM, 0.3, true, large)).toEqual([]);
    return Math.round((thing.x - furniture.x) * 1000) / 1000;
  };

  it("out of the narrator's corner", () => {
    const { params } = settle(ROOM, table(0.15), letter(0.17));
    const corner = narratorZone({ height: 0.36 }).reserved;
    const opts = { fps: 30, aspect: (x: string) => aspect(x), surfaces: ROOM, large: large.sprites };
    const r = clearNarratorZone(params, 4000, corner, opts);
    expect(r.cleared).toBe(true);
    expect(at(r, 'table').x).toBeGreaterThan(0.2);
    expect(lies(r.params)).toBe(0.02);
    expect(r.notes).toContain('prop letter goes with the kitchen table it lies on');
  });

  it('out from under the captions, and what lies on it is not taken for what is in its way', () => {
    const { params } = settle(ROOM, prop('crate', CRATE, 0.25, 0.5, 0.82), letter(0.52));
    const band = { x0: 0.25, x1: 0.75, y0: 0.76, y1: 0.95 };
    const r = clearCaptionBand(params, 4000, band, { surfaces: ROOM, aspect, large: large.sprites });
    expect(r.moved).toBe(1);
    expect(r.left).toEqual([]);
    expect(at(r, 'crate').x).not.toBe(0.5);
    expect(lies(r.params, 'letter', 'crate')).toBe(0.02);
    // The letter under a band of its own goes along the table's top, never to another prop's.
    const low = settle(ROOM, table(0.5), letter(0.47), prop('case', CASE, 0.55, 0.85, 0.67)).params;
    const over = clearCaptionBand(low, 4000, { x0: 0.4, x1: 0.49, y0: 0.6, y1: 0.7 }, { surfaces: ROOM, aspect, large: large.sprites });
    expect(over.moved).toBe(1);
    expect(at(over, 'letter').x).toBeGreaterThan(0.49);
    lies(over.params);
  });

  it('two letters on one spot lie side by side on it, and a letter goes with the crate that is set aside', () => {
    const { params } = settle(ROOM, table(), letter(0.6), letter(0.6, 0.66, { id: 'other' }));
    const r = copiesApart(params, { aspect, surfaces: ROOM, large: (x) => large.sprites.has(x) });
    expect(at(r, 'letter').x).not.toBe(at(r, 'other').x);
    lies(r.params);
    lies(r.params, 'other');
    const crates = settle(ROOM, prop('first', CRATE, 0.25, 0.5, 0.82), prop('second', CRATE, 0.25, 0.5, 0.82), letter(0.51, 0.6)).params;
    const apart = copiesApart(crates, { aspect, surfaces: ROOM });
    const on = ['first', 'second'].filter((id) => Math.abs(at(apart, id).x - at(apart, 'letter').x) < 0.05);
    expect(on).toHaveLength(1);
    lies(apart.params, 'letter', on[0]);
  });
});

describe('in the scene builder (KI-983)', () => {
  const MS = 4000;
  const BG = 'cast/sets/room.png';
  const planned = (i: number, params: RenderStageParams): PlannedScene => ({
    id: `s${i}`,
    shotKey: `SH00${i}`,
    startMs: i * MS,
    endMs: (i + 1) * MS,
    template: 'stage',
    params,
    source: 'choreography',
    notes: [],
    needs: [],
    fallback: null,
    fallbackReasons: [],
  });
  const build = (s: SetSurfaces, shots: RenderStageParams[], o: Partial<Parameters<typeof buildScenes>[0]> = {}) => {
    const built = buildScenes({
      planned: shots.map((p, i) => planned(i, p)),
      has: () => true,
      anchorPath: null,
      ambient: new Map(),
      surfaces: new Map([[BG, s]]),
      maxHold: 60_000,
      motion: 'cartoon',
      spriteAspect: aspect,
      maxPropHeight: 0.3,
      large,
      grounded: true,
      places: { rooms: new Map(), vehicles: new Map() },
      ...o,
    });
    return built.final.map((x) => x.params as RenderStageParams);
  };
  const of = (p: RenderStageParams, sprite: string) => p.props.filter((x) => x.sprite === sprite);
  const lies = (p: RenderStageParams, sprite: string, on: string) => {
    expect(propIssues(p, ROOM, 0.3, true, large)).toEqual([]);
    const [thing, host] = [of(p, sprite)[0]!, of(p, on)[0]!];
    const [t, h] = [thing.keys.at(-1)!, host.keys.at(-1)!];
    expect(t.y + thing.height / 2).toBeCloseTo(h.y - host.height / 2, 2);
    expect(Math.abs(t.x - h.x)).toBeLessThan((host.height * SHAPES[on]!) / (16 / 9) / 2);
    return Math.round((t.x - h.x) * 1000) / 1000;
  };

  it('the table and the letter on it stay where they were in the next shot, which stages neither', () => {
    const [first, next] = build(ROOM, [scene(table(), letter()), scene()]);
    expect(lies(first!, LETTER, TABLE)).toBe(0.02);
    expect(next!.props.map((x) => x.sprite).sort()).toEqual([TABLE, LETTER].sort());
    expect(lies(next!, LETTER, TABLE)).toBe(0.02);
    const z = (sprite: string) => next!.props.findIndex((x) => x.sprite === sprite) / 100 + of(next!, sprite)[0]!.zIndex;
    expect(z(LETTER)).toBeGreaterThan(z(TABLE));
  });

  it('a ring staged over the table the last shot left lies on it, one staged on the floor before it does not', () => {
    const ring = (y: number) => prop('ring', RING, 0.05, 0.6, y);
    const [, high] = build(ROOM, [scene(table()), scene(ring(0.68))]);
    expect(lies(high!, RING, TABLE)).toBe(0);
    const [, low] = build(ROOM, [scene(table()), scene(ring(0.92))]);
    expect(at({ params: low! }, 'ring').foot).toBe(0.95);
  });

  it('a table staged elsewhere stands where the place has it, and the letter new to it goes there too', () => {
    const [, next] = build(ROOM, [scene(table(0.4)), scene(table(0.7), letter(0.72))]);
    expect(of(next!, TABLE)[0]!.keys.at(-1)!.x).toBe(0.4);
    expect(lies(next!, LETTER, TABLE)).toBe(0.02);
  });

  it('the table he is drawn writing at stands there once, and is back when nobody writes at one', () => {
    const shots = [scene(table(0.6)), { ...scene(table(0.6)), actors: [man(0.45, WRITES)] }, scene(table(0.6))];
    const count = (s: SetSurfaces) => build(s, shots).map((p) => of(p, TABLE).length);
    expect(count({ ...ROOM, tops: { ...tops, posed } })).toEqual([1, 0, 1]);
    expect(count(ROOM)).toEqual([1, 1, 1]);
  });

  it('nothing hangs in the air, and a story told before this is built as it was', () => {
    // Every table and letter at a spot of its own, with the narrator's corner and the captions pushing them about.
    let seed = 7;
    const next = (from: number, to: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.round((from + ((to - from) * seed) / 2147483648) * 1000) / 1000;
    };
    const { tops: _tops, ...plain } = ROOM;
    const kitchen = { ...ROOM, surfaces: [{ label: 'counter', y: 0.6, x0: 0.6, x1: 0.95 }] };
    let lying = 0;
    for (let n = 0; n < 60; n++) {
      // One size each through the story, as the plan has it.
      const [tableTall, caseTall, crateTall] = [next(0.15, 0.3), next(0.3, 0.6), next(0.1, 0.28)];
      const shots = [0, 1, 2].map(() => {
        const [t, c] = [next(0.1, 0.9), next(0.1, 0.9)];
        const all = [
          table(t, { height: tableTall }),
          prop('case', CASE, caseTall, c, 0.6),
          prop('crate', CRATE, crateTall, next(0.1, 0.9), next(0.4, 0.85)),
          letter(t + next(-0.05, 0.05), next(0.4, 0.92)),
          prop('ring', RING, 0.05, c + next(-0.05, 0.05), next(0.2, 0.92)),
        ];
        return scene(...all.filter(() => next(0, 1) < 0.7));
      });
      const o = { narrator: { height: 0.36 }, captions: { x0: 0.3, x1: 0.7, y0: 0.8, y1: 0.95 } };
      for (const s of [ROOM, kitchen]) {
        for (const p of build(s, shots, o)) {
          expect([n, propIssues(p, s, 0.3, true, large)]).toEqual([n, []]);
          const painted = propIssues(p, { ...s, tops: undefined } as SetSurfaces, 0.3, true, large);
          lying += painted.length;
        }
      }
      expect(build(plain, shots, o)).toEqual(build({ ...plain, tops: { sprites: new Set<string>() } }, shots, o));
    }
    expect(lying).toBeGreaterThan(50);
  });
});

describe('a table drawn with who sits at it is not doubled by a prop beside them (KI-983)', () => {
  const drawn: SetSurfaces = { ...ROOM, tops: { ...tops, posed } };
  const beside = (s: SetSurfaces, actor: StageActor, ...props: StageProp[]) => {
    const { params } = settle(s, ...props);
    return tablesOnce(RenderStageParams.parse({ ...params, actors: [actor] }), s);
  };
  const left = (r: { params: RenderStageParams }) => r.params.props.map((x) => x.id);

  it('the bare table beside him is left out, and a note says so', () => {
    const r = beside(drawn, man(0.45, WRITES), table());
    expect(left(r)).toEqual([]);
    expect(r.notes).toEqual(['prop table left out: the table is drawn with the person who uses it (KI-983)']);
  });

  it.each([
    ['a letter lies on it', drawn, man(0.45, WRITES), [table(), letter()]],
    ['it stands across the room', drawn, man(0.1, WRITES), [table(0.8)]],
    ['he stands up in the shot', drawn, man(0.45, WRITES, STANDS), [table()]],
    ['he works at a desk', drawn, man(0.45, DESK), [table()]],
    ['nobody is drawn at one', drawn, man(0.45, STANDS), [table()]],
    ['it is a crate', drawn, man(0.45, WRITES), [prop('crate', CRATE, 0.25, 0.6, 0.82)]],
    ['it is pushed in during the shot', drawn, man(0.45, WRITES), [table(0.6, { placement: 'moves', keys: [{ atMs: 0, x: 0.9, y: 0.8, rotation: 0 }, { atMs: 900, x: 0.6, y: 0.8, rotation: 0 }] })]],
    ['a story told before this', { floorY: 0.95, surfaces: [] }, man(0.45, WRITES), [table()]],
  ])('it is kept where %s', (_, s, actor, props) => {
    const r = beside(s, actor, ...props);
    expect(left(r)).toEqual(props.map((x) => x.id));
    expect(r.notes).toEqual([]);
  });
});

describe('what stays where it was (KI-983)', () => {
  const asBefore = (s: SetSurfaces, ...props: StageProp[]) => {
    const { tops: _tops, ...plain } = s;
    const before = settle(plain, ...props);
    const now = settle(s, ...props);
    expect(now).toEqual(before);
    return now;
  };

  it('a thing staged on the floor before the table, or beside it', () => {
    expect(at(asBefore(ROOM, table(), letter(0.62, 0.91)), 'letter').foot).toBe(0.95);
    expect(at(asBefore(ROOM, table(), letter(0.62, 0.95)), 'letter').foot).toBe(0.95);
    // Beside it, however high it was staged: it does not stand over it, and nothing is pulled aside onto it.
    expect(at(asBefore(ROOM, table(), letter(0.75, 0.66)), 'letter')).toEqual({ x: 0.75, foot: 0.95 });
    expect(at(asBefore(ROOM, table(), letter(0.45, 0.66)), 'letter')).toEqual({ x: 0.45, foot: 0.95 });
  });

  it('a thing over a chair, on a painted table, or in a shot with no furniture', () => {
    expect(at(asBefore(ROOM, prop('chair', CHAIR, 0.28, 0.6, 0.8), letter(0.6)), 'letter').foot).toBe(0.95);
    expect(at(asBefore(ROOM, letter()), 'letter').foot).toBe(0.95);
    const kitchen: SetSurfaces = { ...ROOM, surfaces: [{ label: 'kitchen table', y: 0.66, x0: 0.5, x1: 0.8 }] };
    const r = asBefore(kitchen, letter());
    expect(at(r, 'letter').foot).toBe(0.66);
    expect(r.notes).toEqual(['prop letter rests on kitchen table']);
  });

  it('a thing between a painted table and one that is a prop goes to the nearer of the two by its height', () => {
    const kitchen: SetSurfaces = { ...ROOM, surfaces: [{ label: 'shelf', y: 0.5, x0: 0.5, x1: 0.8 }] };
    expect(at(asBefore(kitchen, table(), letter(0.62, 0.45)), 'letter').foot).toBe(0.5);
    expect(at(settle(kitchen, table(), letter(0.62, 0.66)), 'letter').foot).toBe(0.7);
  });

  it('a thing too wide for the top, a large object, and a table on the move', () => {
    const rug = prop('rug', 'cast/props/rug.png', 0.2, 0.6, 0.6);
    const wide = (sprite: string) => (sprite === 'cast/props/rug.png' ? 3 : aspect(sprite));
    const s: SetSurfaces = { ...ROOM, tops: { ...tops, aspect: wide } };
    expect(at(settleProps(scene(table(), rug), s, true, large, wide), 'rug').foot).toBe(0.95);
    expect(at(asBefore(ROOM, table(), prop('chair', CHAIR, 0.28, 0.6, 0.5)), 'chair').foot).toBe(0.95);
  });

  it("a story told before this, whose sets say nothing of its props' tops", () => {
    const { tops: _tops, ...plain } = ROOM;
    expect(at(settle(plain, table(), letter()), 'letter').foot).toBe(0.95);
    expect(at(settle(null, table(), letter()), 'letter').foot).toBe(0.95);
  });
});

describe('which props have a flat top (KI-983)', () => {
  it('by what they are, never by a word beside it', () => {
    const flat = ['Kitchen table', 'The clerk’s oak desk', 'Workbench', 'Shop counter', 'Safe left open', 'Treasure chest', 'Museum display case', 'Hotel bed', 'Wooden crates', 'Oil barrel', 'Table with papers'];
    for (const name of flat) expect([name, isFlatTopped(name, '')]).toEqual([name, true]);
    const not = ['Table lamp', 'Desk chair', 'Flower bed', 'Gun barrel', 'Step counter', 'Toy safe', 'Model of a table', 'Letter', 'Crowbar', 'Chest X-ray', 'Bed sheet', 'Safe key', 'White van'];
    for (const name of not) expect([name, isFlatTopped(name, '')]).toEqual([name, false]);
    const row = (key: string, name: string, description: string) => ({ key, name, description, reuse: false, sizeVsPerson: 0.2 });
    const plan = { props: [row('kitchen-table-s0a1b2c', 'Kitchen table', ''), row('letter', 'Letter', 'a letter on a table')] };
    expect(flatTopsOf(plan)).toEqual(new Set([TABLE]));
    expect(flatTopsOf(null)).toEqual(new Set());
  });
});
