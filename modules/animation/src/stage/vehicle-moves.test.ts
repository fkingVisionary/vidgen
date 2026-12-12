import { RenderStageParams, stageIssues, type StageActor, type StageProp, type StagePropKey } from '@docengine/core';
import { propAt, propMirroredAt } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { continuityFlags, type ContinuityScene } from './continuity.ts';
import type { Flight } from './flight.ts';
import type { PlannedScene } from './plan.ts';
import { TURN_BEAT_MS, setOffFrom } from './prop-cuts.ts';
import { FRAME_ASPECT, INSERT_CARD } from './rules.ts';
import { LARGE_GAP, SAME_LINE, largeClear } from './scale.ts';
import type { SetSurfaces } from './surfaces.ts';

/**
 * KI-803's second review (the builder's vehicles): a helicopter carried on where the place left it stood in a van the
 * next shot staged there, in that shot and every one after (the carries ran after the shot's large objects were stood
 * side by side); on a picture with two floors, the place's own vehicle jumped floors and changed size as it set off
 * from the other floor; a van parked facing left was mirrored at the cut as it drove off; and one staged to drive from
 * where the staging thought it stood drove off backwards from where it did stand.
 */

const ROOF = 'cast/sets/set-depot-roof-no-helicopter.png';
const OFFICE = 'cast/sets/set-office.png';
const YARD = 'cast/sets/set-yard.png';
const HELI = 'cast/props/helicopter.png';
const VAN = 'cast/props/van.png';
const LARGE = new Set([HELI, VAN]);
const MS = 4000;
/** The plan's sizes for them: a helicopter 1.5 by 0.55 of the frame, a van 1.1 by 0.55. */
const H_HELI = 0.825;
const H_VAN = 0.605;
const ASPECT = (sprite: string) => (sprite === HELI ? 2.4 : sprite === VAN ? 1.8 : null);

const actor = (id: string, x: number, o: Partial<StageActor> = {}): StageActor => ({ id, poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }], x, y: 0.95, height: 0.5, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10, ...o });
const key = (atMs: number, x: number, y: number): StagePropKey => ({ atMs, x, y, rotation: 0 });
const stands = (id: string, sprite: string, x: number, o: Partial<StageProp> = {}): StageProp => ({ id, sprite, height: 0.6, keys: [key(0, x, 0.65)], arc: 0, zIndex: 30, placement: 'rests', ...o });
const scene = (actors: StageActor[], props: StageProp[], o: Partial<RenderStageParams> = {}) =>
  RenderStageParams.parse({ set: { background: ROOF, colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [], ...o });
const office = () => scene([actor('reporter', 0.5)], [], { set: { background: OFFICE, colour: '#ffffff' } });
const read = (floorY: number, person: number, o: Partial<SetSurfaces> = {}): SetSurfaces => ({ floorY, surfaces: [], keepClear: [], stand: { y: floorY, x0: 0.05, x1: 0.95, person }, floors: [], solids: [], ...o });
const FLAT = new Map<string, SetSurfaces | null>([[ROOF, read(0.8, 0.2)], [OFFICE, read(0.95, 0.55)], [YARD, read(0.9, 0.3)]]);
const flight: Flight = { kind: (sprite) => (sprite === HELI ? 'helicopter' : undefined), sky: (bg) => (bg === ROOF || bg === YARD ? { bottom: 0.4, open: 1 } : null), front: () => 'left' };
const vehicles = new Map([[HELI, 'helicopter'], [VAN, 'van']]);
/** The place's own vehicle (its picture was made without it, KI-803), or not. */
const places = (own: boolean, set = ROOF, sprite = HELI) => ({ rooms: new Map(), vehicles, ...(own ? { parked: new Map([[set, new Set([sprite])]]) } : {}) });

const build = (scenes: RenderStageParams[], o: Partial<Parameters<typeof buildScenes>[0]> = {}) =>
  buildScenes({
    planned: scenes.map((p, i): PlannedScene => ({ id: `SH00${i + 1}`, shotKey: `SH00${i + 1}`, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] })),
    has: () => true,
    anchorPath: null,
    ambient: new Map(),
    surfaces: FLAT,
    maxHold: 60_000,
    motion: 'calm',
    grounded: true,
    large: { sprites: LARGE, maxHeight: 0.9 },
    spriteAspect: ASPECT,
    places: places(true),
    ...o,
  });
type Built = ReturnType<typeof build>;
const paramsOf = (b: Built, i: number) => b.final[i]!.params as RenderStageParams;
const round3 = (v: number) => Math.round(v * 1000) / 1000;
/** Each of a drawing's copies in shot i at a moment: where, how tall it is drawn, and whether mirrored. */
const seen = (b: Built, i: number, ms: number, sprite: string) =>
  paramsOf(b, i).props.flatMap((x) => {
    const s = x.sprite === sprite ? propAt(x, ms, 'calm') : null;
    return s ? [{ x: round3(s.x), y: round3(s.y), drawn: round3(x.height * s.scale), mirrored: propMirroredAt(x, ms) }] : [];
  });
const LAST = MS - 1;
/** Every shot parses and stages without an issue. */
const valid = (b: Built) =>
  b.final.flatMap((s, i) => {
    const parsed = RenderStageParams.safeParse(s.params);
    return !parsed.success ? [`#${i} does not parse`] : stageIssues(parsed.data, s.endMs - s.startMs).map((issue) => `#${i} ${JSON.stringify(issue)}`);
  });
/** Large objects of shot i on one ground line reaching into each other at a moment (as the staging measures them). */
const inEachOther = (b: Built, i: number, ms: number) => {
  const xs = paramsOf(b, i).props.flatMap((x) => {
    const s = LARGE.has(x.sprite) && !x.piece && x.attachTo === undefined ? propAt(x, ms, 'calm') : null;
    if (!s) return [];
    const h = x.height * s.scale;
    return [{ id: x.id, x: s.x, feet: s.y + h / 2, w: (h * (ASPECT(x.sprite) ?? 1)) / FRAME_ASPECT }];
  });
  return xs.flatMap((u, m) => xs.slice(m + 1).flatMap((v) => (Math.abs(u.feet - v.feet) <= SAME_LINE && Math.min(u.x + u.w / 2, v.x + v.w / 2) - Math.max(u.x - u.w / 2, v.x - v.w / 2) > 0.01 ? [`#${i} ${u.id} in ${v.id} at ${ms}`] : [])));
};
const flagsOf = (b: Built) => continuityFlags(b.final.map((s): ContinuityScene => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params })), undefined, undefined, { large: (s) => LARGE.has(s), aspect: ASPECT }).map((f) => f.detail);

describe('largeClear: what a shot stages never stands in what the place carried on (KI-803)', () => {
  const aspect = (sprite: string) => (sprite === HELI ? 1.6 : sprite === VAN ? 2 : null);
  const FEET = 0.9;
  const standing = (id: string, sprite: string, x: number, height: number, o: Partial<StageProp> = {}): StageProp => ({ id, sprite, height, keys: [key(0, x, FEET - height / 2)], arc: 0, zIndex: 9, placement: 'rests', ...o });
  // A helicopter 0.45 of the frame wide carried on, and a van 0.236 wide.
  const heli = (x: number, id = 'kept1') => standing(id, HELI, x, 0.5);
  const van = (x: number, o: Partial<StageProp> = {}) => standing('p2', VAN, x, 0.21, o);
  const wH = (0.5 * 1.6) / FRAME_ASPECT;
  const wV = (0.21 * 2) / FRAME_ASPECT;
  const driving = (to: number) => van(to, { keys: [key(0, 1.3, FEET - 0.105), key(2500, to, FEET - 0.105), key(3000, to, FEET - 0.105)], placement: 'moves' });
  const run = (props: StageProp[], o: { from?: number; fixed?: number[]; together?: (u: StageProp, v: StageProp) => boolean } = {}) => {
    const p = scene([], props);
    return { p, ...largeClear(p, aspect, { sprites: LARGE }, o.from ?? 0, new Set((o.fixed ?? [0]).map((i) => p.props[i]!)), o.together) };
  };
  const xs = (r: ReturnType<typeof run>) => r.params.props.map((q) => [q.id, q.keys.map((k) => k.x)]);

  it('one standing in what was carried on stands beside it, the nearest way with room, right of the narrator corner', () => {
    const right = round3(0.5 + wH / 2 + LARGE_GAP + wV / 2);
    const left = round3(0.5 - wH / 2 - LARGE_GAP - wV / 2);
    const r = run([heli(0.5), van(0.55)]);
    expect(xs(r)).toEqual([
      ['kept1', [0.5]],
      ['p2', [right]],
    ]);
    expect(r.notes).toEqual([`prop p2 (van) moved from x 0.55 to ${right}: it stood in kept1 (helicopter), carried on where it was left; large objects stand side by side, never in each other (KI-803)`]);
    expect(xs(run([heli(0.5), van(0.45)]))[1]).toEqual(['p2', [left]]);
    // The nearer side is in the narrator's corner: the other.
    expect(xs(run([heli(0.5), van(0.45)], { from: 0.3 }))[1]).toEqual(['p2', [right]]);
  });

  it('one coming to rest in it stops beside it: only the keys that hold it where it stops move', () => {
    const r = run([heli(0.5), driving(0.55)]);
    const at = round3(0.5 + wH / 2 + LARGE_GAP + wV / 2);
    expect(xs(r)[1]).toEqual(['p2', [1.3, at, at]]);
    expect(r.notes).toEqual([`prop p2 (van) stops at x ${at}, not 0.55: it would have stopped in kept1 (helicopter), carried on where it was left; large objects stand side by side, never in each other (KI-803)`]);
  });

  it('with no room beside it: one standing is left out, and one on the move stops where it was staged to, and says so', () => {
    // A helicopter at 0.6 with the narrator's corner to 0.3: no room left of it for the van, nor right of it.
    const out = run([heli(0.6), van(0.62)], { from: 0.3 });
    expect(xs(out)).toEqual([['kept1', [0.6]]]);
    expect(out.notes).toEqual(['prop p2 (van) left out: it stood in kept1 (helicopter), carried on where it was left, and the frame has no room beside it (KI-803)']);
    const stops = run([heli(0.6), driving(0.62)], { from: 0.3 });
    expect(stops.params).toBe(stops.p);
    expect(stops.notes).toEqual(['prop p2 (van) stops in kept1 (helicopter) as staged: no room beside it in the frame (KI-803)']);
  });

  it('two carried on that the shot before left side by side stay so; one carried on into another gives way as the shot’s own do', () => {
    const two = [heli(0.5), heli(0.6, 'kept2')];
    const kept = run(two, { fixed: [0, 1], together: () => true });
    expect(kept.params).toBe(kept.p);
    expect(kept.notes).toEqual([]);
    const apart = run(two, { fixed: [0, 1] });
    expect(xs(apart)).toEqual([['kept1', [0.5]]]);
    expect(apart.notes).toEqual(['prop kept2 (helicopter) left out: it stood in kept1 (helicopter), carried on where it was left, and the frame has no room beside it (KI-803)']);
  });

  it('as staged: one on another ground line (another floor of the picture), one in the air, or nothing carried on', () => {
    const below = run([heli(0.5), van(0.55, { keys: [key(0, 0.55, FEET - SAME_LINE - 0.01 - 0.105)] })]);
    expect(below.params).toBe(below.p);
    const flying = run([heli(0.5), van(0.55, { placement: 'flies' })]);
    expect(flying.params).toBe(flying.p);
    const none = run([heli(0.5), van(0.55)], { fixed: [] });
    expect(none.params).toBe(none.p);
    expect([below.notes, flying.notes, none.notes]).toEqual([[], [], []]);
  });
});

describe('OVERLAP: the continuity check counts large objects standing in each other (KI-803)', () => {
  const FEET = 0.9;
  const standing = (sprite: string, x: number, height: number, feet = FEET): StageProp => ({ id: `p${Math.round(x * 1000)}`, sprite, height, keys: [key(0, x, feet - height / 2)], arc: 0, zIndex: 9, placement: 'rests' });
  const aspect = (sprite: string) => (sprite === HELI ? 1.6 : sprite === VAN ? 2 : null);
  const large = (sprite: string) => LARGE.has(sprite);
  const shot = (p: RenderStageParams): ContinuityScene => ({ id: 'SH001', template: 'stage', startMs: 0, endMs: MS, params: p });
  const flags = (props: StageProp[], o: { large?: (sprite: string) => boolean; p?: Partial<RenderStageParams> } = {}) =>
    continuityFlags([shot(scene([], props, o.p))], undefined, undefined, { large: o.large ?? large, aspect }).filter((f) => f.kind === 'OVERLAP');
  // A helicopter 0.45 of the frame wide at 0.5 (to 0.725) and a van 0.236 wide.
  const wV = (0.21 * 2) / FRAME_ASPECT;

  it('two standing on one ground line reaching into each other, by how much and when', () => {
    const f = flags([standing(HELI, 0.5, 0.5), standing(VAN, 0.7, 0.21)]);
    expect(f.map((x) => x.detail)).toEqual(['OVERLAP SH001 objects helicopter and van: standing in each other by 14.3% of the frame as the shot opens']);
    expect(f[0]!.size).toBeCloseTo(0.725 - (0.7 - wV / 2), 6);
    // One that drives in and stops in it is counted where it stands as the shot ends.
    const comes = standing(VAN, 0.7, 0.21);
    const arrives = { ...comes, keys: [{ ...comes.keys[0]!, x: 1.3 }, { ...comes.keys[0]!, atMs: 3000 }], placement: 'moves' as const };
    expect(flags([standing(HELI, 0.5, 0.5), arrives]).map((x) => x.detail)).toEqual(['OVERLAP SH001 objects helicopter and van: standing in each other by 14.3% of the frame as the shot ends']);
  });

  it('not a touch, two on different floors, what is in the air, a small thing, an insert card, or where the large are not named', () => {
    // Reaching 0.005 into it.
    expect(flags([standing(HELI, 0.5, 0.5), standing(VAN, 0.725 + wV / 2 - 0.005, 0.21)])).toEqual([]);
    expect(flags([standing(HELI, 0.5, 0.5), standing(VAN, 0.7, 0.21, FEET - SAME_LINE - 0.01)])).toEqual([]);
    const aloft: StageProp = { ...standing(HELI, 0.7, 0.5), placement: 'flies', flight: { bob: 0.03, groundY: 0.65 }, keys: [key(0, 0.7, 0.3)] };
    expect(flags([standing(HELI, 0.5, 0.5), aloft])).toEqual([]);
    expect(flags([standing(HELI, 0.5, 0.5), standing('cast/props/crate.png', 0.7, 0.21)])).toEqual([]);
    expect(flags([standing(HELI, 0.5, 0.5), standing(VAN, 0.7, 0.21)], { large: () => false })).toEqual([]);
    const card = scene([], [{ ...standing(HELI, INSERT_CARD.x, INSERT_CARD.height), keys: [key(0, INSERT_CARD.x, INSERT_CARD.y)] }], { set: { colour: INSERT_CARD.colour, pattern: 'sunburst' } });
    expect(continuityFlags([shot(card)], undefined, undefined, { large, aspect }).filter((f) => f.kind === 'OVERLAP')).toEqual([]);
    // Without the drawings' shapes nothing is measured.
    expect(continuityFlags([shot(scene([], [standing(HELI, 0.5, 0.5), standing(VAN, 0.7, 0.21)]))], undefined, undefined, { large }).filter((f) => f.kind === 'OVERLAP')).toEqual([]);
  });
});

describe('setOffFrom: a vehicle drives off from where it stood, nose first (KI-803)', () => {
  const off = (keys: [number, number][], o: Partial<StageProp> = {}): StageProp => ({ id: 'p1', sprite: VAN, height: 0.3, keys: keys.map(([atMs, x]) => key(atMs, x, 0.75)), arc: 0, zIndex: 9, placement: 'moves', landing: 'none', ...o });
  const xsOf = (p: StageProp) => p.keys.map((k) => [k.atMs, k.x]);
  const mirrored = (p: StageProp, ...ms: number[]) => ms.map((t) => propMirroredAt(p, t));

  it('the keys that hold it where it starts move there; the rest of its way is as staged', () => {
    const p = setOffFrom(off([[0, 0.6], [600, 0.6], [3000, 1.3]]), { x: 0.43 });
    expect(xsOf(p)).toEqual([[0, 0.43], [600, 0.43], [3000, 1.3]]);
    expect([p.flip, p.turns]).toEqual([undefined, undefined]);
    // A move of no more than a whisker is all a hold: every key is there.
    expect(xsOf(setOffFrom(off([[0, 0.6], [3000, 0.605]]), { x: 0.43 }))).toEqual([[0, 0.43], [3000, 0.43]]);
  });

  it('where it stood further along than the staging thought, its way runs back: it goes nose first the other way', () => {
    // Staged from 0.15 to 0.5; it stood at 0.85. Nothing known of the way it faced there: it opens facing the way it goes.
    const p = setOffFrom(off([[0, 0.15], [3000, 0.5]]), { x: 0.85 });
    expect(xsOf(p)).toEqual([[0, 0.85], [3000, 0.5]]);
    expect(p.flip).toBe(true);
    expect(p.turns).toBeUndefined();
  });

  it('it faces the way it stood as the shot opens, and turns round a beat later where it sets off the other way at once', () => {
    // Parked facing left (mirrored), staged driving off to the right at once.
    const p = setOffFrom(off([[0, 0.5], [3000, 1.3]]), { x: 0.38, flip: true });
    expect(xsOf(p)).toEqual([[0, 0.38], [TURN_BEAT_MS, 0.38], [3000, 1.3]]);
    expect(p.flip).toBe(true);
    expect(p.turns).toEqual([TURN_BEAT_MS]);
    expect(mirrored(p, 0, TURN_BEAT_MS - 1, TURN_BEAT_MS, 2000)).toEqual([true, true, false, false]);
    // One that waits first turns as it sets off.
    const waits = setOffFrom(off([[0, 0.5], [1000, 0.5], [3000, 1.3]]), { x: 0.38, flip: true });
    expect(xsOf(waits)).toEqual([[0, 0.38], [1000, 0.38], [3000, 1.3]]);
    expect(waits.turns).toEqual([1000]);
    // Facing the way it goes already: no turn. Stood facing right, staged going left from where it now stands to its right: it goes right, as it faced.
    expect(setOffFrom(off([[0, 0.5], [3000, 1.3]]), { x: 0.38, flip: false }).turns).toBeUndefined();
    const back = setOffFrom(off([[0, 0.8], [3000, 0.4]], { flip: true }), { x: 0.35, flip: false });
    expect([back.flip, back.turns, xsOf(back)]).toEqual([undefined, undefined, [[0, 0.35], [3000, 0.4]]]);
  });

  it("on another floor of its picture it goes along the line it stood on, at the size it stood there", () => {
    const p = setOffFrom(off([[0, 0.5], [3000, 1.3]]), { x: 0.4, y: 0.45, height: 0.2, scale: 1 });
    expect(p.height).toBe(0.2);
    expect(p.keys.map((k) => [k.x, k.y, k.scale])).toEqual([[0.4, 0.45, undefined], [1.3, 0.45, undefined]]);
    const scaled = setOffFrom(off([[0, 0.5], [3000, 1.3]]), { x: 0.4, y: 0.45, scale: 0.8 });
    expect(scaled.keys.map((k) => k.scale)).toEqual([0.8, 0.8]);
  });
});

describe("in the scene builder: the review's cases (KI-803)", () => {
  const crew = (x = 0.3) => actor('crew', x);
  const heli = (x: number) => stands('p1', HELI, x, { height: H_HELI, keys: [key(0, x, 0.95 - H_HELI / 2)] });
  const van = (id: string, x: number) => stands(id, VAN, x, { height: H_VAN, keys: [key(0, x, 0.95 - H_VAN / 2)] });
  const vanIn = (id: string, to: number) => stands(id, VAN, 1.3, { height: H_VAN, keys: [key(0, 1.3, 0.95 - H_VAN / 2), key(3000, to, 0.95 - H_VAN / 2)], placement: 'moves', landing: 'none' });

  it('a vehicle carried on and one the shot stages never stand in each other: at a straight cut, after a cutaway, or a long way away', () => {
    const away = (n: number) => Array.from({ length: n }, office);
    for (const own of [true, false]) {
      const cases: [string, RenderStageParams[]][] = [
        ['staged both, after a cutaway', [scene([crew()], [heli(0.7)]), ...away(1), scene([crew()], [heli(0.7), van('p2', 0.75)]), scene([crew()], [])]],
        ['a van where it stood, a long way away', [scene([crew()], [heli(0.7)]), ...away(3), scene([crew()], [van('p2', 0.72)]), scene([crew()], [])]],
        ['a van where it stood, at a straight cut', [scene([crew()], [heli(0.7)]), scene([crew()], [van('p2', 0.72)]), scene([crew()], [])]],
        ['staged both, at a straight cut', [scene([crew()], [heli(0.7)]), scene([crew()], [heli(0.7), van('p2', 0.75)]), scene([crew()], [])]],
        ['a van driving in to where it stood, at a straight cut', [scene([crew()], [heli(0.7)]), scene([crew()], [vanIn('p2', 0.72)]), scene([crew()], [])]],
        ['a van driving in to where it stood, a long way away', [scene([crew()], [heli(0.7)]), ...away(3), scene([crew()], [vanIn('p2', 0.72)]), scene([crew()], [])]],
      ];
      for (const [name, shots] of cases) {
        const b = build(shots, { places: places(own) });
        const roofs = b.final.flatMap((s, i) => ((s.params as RenderStageParams).set.background === ROOF ? [i] : []));
        expect({ name, own, valid: valid(b), inEachOther: roofs.flatMap((i) => [...inEachOther(b, i, 0), ...inEachOther(b, i, LAST)]), flags: flagsOf(b).filter((f) => f.startsWith('OVERLAP')) }).toEqual({ name, own, valid: [], inEachOther: [], flags: [] });
        // Not by leaving the helicopter out: the place's own is in every shot of the place, and another is carried on at
        // a straight cut or after a short cutaway (a long way away, the new shot decides).
        const heli = roofs.map((i) => seen(b, i, 0, HELI).length > 0);
        if (own || !name.includes('long way')) expect({ name, own, heli }).toEqual({ name, own, heli: roofs.map(() => true) });
      }
    }
  });

  describe("the place's own vehicle on a picture with two floors starts every move from where it stands in its picture", () => {
    const surfaces = new Map<string, SetSurfaces | null>([
      [ROOF, read(0.6, 0.2, { stand: { y: 0.6, x0: 0.1, x1: 0.9, person: 0.2, label: 'the roof' }, floors: [{ label: 'the yard below', y: 0.92, x0: 0.1, x1: 0.9, person: 0.3 }] })],
      [OFFICE, read(0.95, 0.55)],
    ]);
    const BELOW = { set: { background: ROOF, colour: '#ffffff', floor: 'the yard below' } };
    const here = (x = 0.3) => actor('crew', x, { enter: { atMs: 0, from: 'here' } });
    const y = 0.95 - H_HELI / 2;
    const onRoof = (x = 0.7) => scene([here()], [heli(x)]);
    const fl = (keys: StagePropKey[]): StageProp => ({ id: 'p1', sprite: HELI, height: H_HELI, keys, arc: 0, zIndex: 30, placement: 'flies', landing: 'none' });
    const opt = { surfaces, flight };

    it('lifting off or landing staged on the other floor: from where it stood, at the size it stood there', () => {
      const lifts = build([onRoof(), scene([here(0.4)], [fl([key(0, 0.7, 0.85), key(3000, -0.2, 0.1)])], BELOW), scene([here()], [])], opt);
      expect(seen(lifts, 1, 0, HELI)).toEqual(seen(lifts, 0, LAST, HELI));
      expect(seen(lifts, 1, LAST, HELI)).toEqual([expect.objectContaining({ x: -0.2 })]);
      const lands = build([onRoof(), scene([here(0.4)], [fl([key(0, 1.2, 0.1), key(3000, 0.3, 0.85)])], BELOW), scene([here()], [])], opt);
      const stood = seen(lands, 0, LAST, HELI);
      expect(seen(lands, 1, 0, HELI)).toEqual(stood);
      // It comes down on the line it stood on, at its size there, and stands so in the next shot.
      const down = seen(lands, 1, LAST, HELI);
      expect(down).toEqual([{ ...stood[0]!, x: 0.3 }]);
      expect(seen(lands, 2, 0, HELI)).toEqual(down);
      expect([...valid(lifts), ...valid(lands)]).toEqual([]);
    });

    it('driving off on the other floor: from where it stood, along its line', () => {
      const standing = (x: number, below: boolean) => scene([here(0.25)], [heli(x)], below ? BELOW : {});
      const drives = scene([here(0.25)], [stands('p1', HELI, 0.45, { height: H_HELI, keys: [key(0, 0.45, y), key(3000, 1.3, y)], placement: 'moves', landing: 'none' })], BELOW);
      const b = build([standing(0.45, false), standing(0.45, true), drives], opt);
      const stood = seen(b, 1, LAST, HELI);
      expect(seen(b, 2, 0, HELI)).toEqual(stood);
      expect(seen(b, 2, 2000, HELI)).toEqual([expect.objectContaining({ y: stood[0]!.y, drawn: stood[0]!.drawn })]);
      expect(valid(b)).toEqual([]);
    });
  });

  describe('a vehicle that drives off sets off from where it stood, facing the way it stood, and goes nose first', () => {
    const IN_YARD = { set: { background: YARD, colour: '#ffffff' } };
    const vy = 0.95 - H_VAN / 2;
    const parked = (x: number, flip = false) => scene([crew(0.5)], [stands('p1', VAN, x, { height: H_VAN, keys: [key(0, x, vy)], ...(flip ? { flip: true } : {}) })], IN_YARD);
    const moves = (from: number, to: number) => scene([crew(0.5)], [stands('p1', VAN, from, { height: H_VAN, keys: [key(0, from, vy), key(3000, to, vy)], placement: 'moves', landing: 'none' })], IN_YARD);
    const after = () => scene([crew(0.5)], [], IN_YARD);

    for (const own of [false, true]) {
      it(`parked facing left, staged driving off to the right: mirrored at the cut as it stood, it turns round a beat later${own ? ' (the place’s own)' : ''}`, () => {
        const b = build([parked(0.5, true), moves(0.5, 1.3)], { places: places(own, YARD, VAN) });
        const stood = seen(b, 0, LAST, VAN);
        expect(stood).toEqual([expect.objectContaining({ mirrored: true })]);
        expect(seen(b, 1, 0, VAN)).toEqual(stood);
        expect(paramsOf(b, 1).props.find((p) => p.sprite === VAN)!.turns).toEqual([TURN_BEAT_MS]);
        expect(seen(b, 1, TURN_BEAT_MS - 1, VAN)).toEqual(stood);
        expect(seen(b, 1, 2000, VAN)).toEqual([expect.objectContaining({ mirrored: false })]);
        expect(valid(b)).toEqual([]);
      });

      it(`parked further along than the staging thought: it drives back to where it was staged to stop, nose first${own ? ' (the place’s own)' : ''}`, () => {
        const b = build([parked(0.85), moves(0.15, 0.5), after()], { places: places(own, YARD, VAN) });
        const stood = seen(b, 0, LAST, VAN);
        expect(seen(b, 1, 0, VAN)).toEqual(stood);
        const van = paramsOf(b, 1).props.find((p) => p.sprite === VAN)!;
        // It stood facing right; its way runs left: it turns round a beat after the cut and goes nose first.
        expect(van.turns).toEqual([TURN_BEAT_MS]);
        const going = seen(b, 1, 2000, VAN)[0]!;
        expect(going.mirrored).toBe(true);
        expect(going.x).toBeLessThan(stood[0]!.x);
        const stops = seen(b, 1, LAST, VAN);
        expect(stops).toEqual([expect.objectContaining({ x: 0.5, mirrored: true })]);
        // And stands so in the next shot.
        expect(seen(b, 2, 0, VAN)).toEqual(stops);
        expect(valid(b)).toEqual([]);
      });
    }
  });
});
