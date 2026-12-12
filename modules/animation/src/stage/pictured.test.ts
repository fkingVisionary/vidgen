import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RenderStageParams, stageIssues, type StageActor, type StageProp, type StagePropKey, type StageShape } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { buildScenes } from './build.ts';
import { continuityFlags, type ContinuityScene } from './continuity.ts';
import { vehiclesThatFit } from './places.ts';
import { PERSON_HEIGHT, checkNewCast, choreographed, stageFromChoreography, type PlannedScene } from './plan.ts';
import { BUBBLE_FILL, FLOOR_Y, FRAME_ASPECT, pictured, picturesIn } from './rules.ts';
import type { SceneOutput } from './schemas.ts';
import { toSetScale } from './set-scale.ts';
import { largeMiddles } from './spacing.ts';
import { stagingProblems } from './staging.ts';
import { groundProps, propIssues, settleProps, type SetSurfaces } from './surfaces.ts';
import { spritePath, type CastIndex } from './types.ts';

/**
 * KI-805: a thing staged inside a thought bubble is the bubble's picture of it (someone thinking of the helicopter).
 * The plan set a large one on the floor before it knew the bubbles, and then dropped the bubble as empty; the scene
 * builder set a small one on the floor out of its bubble; and once out of it, nothing knew it was a picture: a
 * helicopter thought of in an office was left out as a vehicle in a room, or stood there full size beside the thinker.
 */

const HELI = 'cast/props/helicopter.png';
const BULB = 'cast/props/bulb.png';
const OFFICE = 'cast/sets/set-office.png';
const ROOF = 'cast/sets/set-depot-roof-no-helicopter.png';
const YARD = 'cast/sets/set-yard.png';
const LARGE = new Set([HELI]);
const ASPECT = (sprite: string) => (sprite === HELI ? 2.4 : sprite === BULB ? 0.6 : null);
const MS = 4000;

const key = (atMs: number, x: number, y: number): StagePropKey => ({ atMs, x, y, rotation: 0 });
const bubble = (o: Partial<StageShape> = {}): StageShape => ({ id: 's1', kind: 'bubble', x: 0.7, y: 0.3, w: 0.2, h: 0.24, atMs: 0, rotationKeys: [], zIndex: 5, ...o });
const thing = (id: string, sprite: string, keys: StagePropKey[], o: Partial<StageProp> = {}): StageProp => ({ id, sprite, height: 0.5, keys, arc: 0, zIndex: 30, placement: 'rests', ...o });
const actor = (id: string, x: number, o: Partial<StageActor> = {}): StageActor => ({ id, poses: [{ atMs: 0, sprite: `cast/characters/${id}/base.png` }], x, y: 0.95, height: 0.5, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10, ...o });
const scene = (actors: StageActor[], props: StageProp[], shapes: StageShape[] = [], set = OFFICE) =>
  RenderStageParams.parse({ set: { background: set, colour: '#ffffff' }, actors, props, pops: [], shapes, camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
/** A thought of the helicopter: the reporter at 0.5, the helicopter in the bubble over them, as the plan leaves it. */
const thought = (set = OFFICE) => {
  const sh = bubble({ tail: { x: 0.5, y: 0.44 } });
  return scene([actor('reporter', 0.5)], picturesIn({ shapes: [sh], props: [thing('p1', HELI, [key(0, 0.7, 0.3)])] }).props, [sh], set);
};
/** How far out a picture's box reaches into its bubble's ellipse (1: its corners on the outline). */
const reach = (sh: StageShape, prop: StageProp, aspect: number) => {
  const k = prop.keys[0]!;
  const w = (prop.height * aspect) / FRAME_ASPECT;
  return Math.hypot((Math.abs(k.x - sh.x) + w / 2) / (sh.w / 2), (Math.abs(k.y - sh.y) + prop.height / 2) / (sh.h / 2));
};

describe('what a thought bubble holds is its picture of the thing (picturesIn)', () => {
  it('a thing with every key in a bubble rides on it, still and upright in its middle, as large as fits', () => {
    const sh = bubble();
    const r = picturesIn({ shapes: [sh], props: [thing('p1', HELI, [key(400, 0.66, 0.27), key(900, 0.74, 0.33)], { arc: 60, landing: 'bounce', placement: 'flies' })] }, ASPECT);
    const p = r.props[0]!;
    expect(p).toMatchObject({ attachTo: 's1', arc: 0, placement: 'rests', keys: [{ atMs: 400, x: 0.7, y: 0.3, rotation: 0 }] });
    expect(p.landing).toBeUndefined();
    // Its box's corners on BUBBLE_FILL of the ellipse, its drawing as wide as it is drawn (2.4 times its height).
    expect(reach(sh, p, 2.4)).toBeCloseTo(BUBBLE_FILL, 1);
    expect(reach(sh, p, 2.4)).toBeLessThanOrEqual(BUBBLE_FILL + 0.01);
    expect(r.notes).toEqual([`prop "p1" is the picture in thought bubble "s1" (KI-805): drawn in the bubble, ${p.height} of the frame tall, never set on the floor`]);
    expect(pictured({ shapes: [sh] }, p)).toBe(true);
  });

  it('the drawing’s width decides its size; without it, a square drawing is assumed', () => {
    const sh = bubble();
    const of = (aspect?: (s: string) => number | null) => picturesIn({ shapes: [sh], props: [thing('p1', HELI, [key(0, 0.7, 0.3)])] }, aspect).props[0]!.height;
    expect(of(ASPECT)).toBeLessThan(of());
    expect(of(() => 1)).toBe(of());
    expect(reach(sh, { ...thing('p1', HELI, [key(0, 0.7, 0.3)]), height: of() }, 1)).toBeLessThanOrEqual(BUBBLE_FILL + 0.01);
  });

  it("a bubble's pictures stand in a row across its middle, in the order staged, one height, apart, all inside it", () => {
    const sh = bubble({ w: 0.26 });
    const r = picturesIn({ shapes: [sh], props: [thing('p1', HELI, [key(0, 0.75, 0.3)]), thing('p2', BULB, [key(200, 0.65, 0.28)])] }, ASPECT);
    const [heli, bulb] = r.props;
    expect(heli!.height).toBe(bulb!.height);
    expect(bulb!.keys[0]!.x).toBeLessThan(heli!.keys[0]!.x);
    expect(bulb!.keys[0]!.atMs).toBe(200);
    const right = (p: StageProp, a: number) => p.keys[0]!.x + (p.height * a) / FRAME_ASPECT / 2;
    const left = (p: StageProp, a: number) => p.keys[0]!.x - (p.height * a) / FRAME_ASPECT / 2;
    expect(right(bulb!, 0.6)).toBeLessThan(left(heli!, 2.4));
    // The row as one box inside the ellipse.
    const rowHalf = (right(heli!, 2.4) - left(bulb!, 0.6)) / 2;
    expect(Math.hypot(rowHalf / (sh.w / 2), heli!.height / 2 / (sh.h / 2))).toBeLessThanOrEqual(BUBBLE_FILL + 0.01);
    expect(Math.abs((right(heli!, 2.4) + left(bulb!, 0.6)) / 2 - sh.x)).toBeLessThan(0.002);
  });

  it('is not: a thing on its way into the bubble, a piece of the set, a thing carried on from the shot before, a load on a plank', () => {
    const plank: StageShape = { id: 's2', kind: 'rect', x: 0.3, y: 0.8, w: 0.3, h: 0.04, atMs: 0, rotationKeys: [], zIndex: 6 };
    const props = [
      thing('p1', HELI, [key(0, 0.2, 0.7), key(800, 0.7, 0.3)], { placement: 'moves' }),
      thing('p2', HELI, [key(0, 0.7, 0.3)], { piece: true }),
      thing('kept1', HELI, [key(0, 0.7, 0.3)]),
      thing('p3', BULB, [key(0, 0.3, 0.78)], { attachTo: 's2' }),
    ];
    const r = picturesIn({ shapes: [bubble(), plank], props }, ASPECT);
    expect(r.props).toEqual(props);
    r.props.forEach((p, i) => expect(r.props[i]).toBe(props[i]));
    expect(r.notes).toEqual([]);
    expect(pictured({ shapes: [bubble(), plank] }, props[3]!)).toBe(false);
  });

  it('laid out once, it is left as it is: the same object, no note', () => {
    const first = picturesIn({ shapes: [bubble()], props: [thing('p1', HELI, [key(0, 0.7, 0.3)])] }, ASPECT).props;
    const again = picturesIn({ shapes: [bubble()], props: first }, ASPECT);
    expect(again.props[0]).toBe(first[0]);
    expect(again.notes).toEqual([]);
    // A scene without bubbles is as it was.
    const props = [thing('p1', HELI, [key(0, 0.7, 0.3)])];
    expect(picturesIn({ shapes: [], props }).props).toEqual(props);
  });
});

describe('the plan: a thought of a large object is not set on the floor (KI-805)', () => {
  const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
  const fx = SAY_WHAT_FIXTURE;
  const heli = 'police-helicopter';
  const library: CastIndex = {
    characters: [{ key: 'the-seamstress', name: 'The seamstress', description: 'an invented young seamstress', basis: 'FICTION', nameLabel: false, poses: [] }],
    props: [
      { key: heli, name: 'Police helicopter', description: 'a police helicopter' },
      { key: 'tulip-bulb', name: 'Tulip bulb', description: 'a brown tulip bulb' },
    ],
    sets: [{ key: 'set-a-room', name: 'A room', description: 'a small room' }],
  };
  const shot = fx.shots.find(choreographed)!;
  const [w0, w1] = fx.words.filter((w) => (w.startMs + w.endMs) / 2 >= shot.startMs && (w.startMs + w.endMs) / 2 < shot.endMs);
  const ctx = { subjects: fx.subjects, words: fx.words, cast: library, guide: sayWhat };
  const her: SceneOutput['actors'][number] = { id: 'her', character: 'the-seamstress', subjectKey: 'CS01', x: 0.35, height: 0.55, flip: false, enter: { at: w0!.id, from: 'none' }, exit: null, poses: [], talk: [], hops: [], sizeGag: false };
  const think = { id: 'think', kind: 'bubble' as const, x: 0.65, y: 0.3, w: 0.24, h: 0.24, fill: null, at: null, until: null };
  const stage = (o: Partial<SceneOutput>) => {
    const scene: SceneOutput = { shotKey: shot.key, set: 'set-a-room', colour: null, actors: [her], props: [], pops: [], shapes: [think], camera: [], ...o };
    const r = stageFromChoreography(scene, shot, ctx, checkNewCast({ characters: [], poses: [], props: [], sets: [] }, ctx, []));
    if (!r.ok) throw new Error(r.reasons.join('; '));
    return r;
  };
  const inThought = (prop: string, at = w1!.id) => ({ id: 'idea', prop, height: 0.4, keys: [{ at, x: 0.66, y: 0.31, rotation: 15 }], arc: 0, landing: 'none' as const, placement: 'rests' as const });

  it('a helicopter someone thinks of is drawn in their bubble, which is kept, its tail to them', () => {
    const r = stage({ props: [inThought(heli)] });
    const sh = r.params.shapes.find((x) => x.kind === 'bubble');
    expect(sh).toBeDefined();
    expect(sh!.tail).toBeDefined();
    const p = r.params.props[0]!;
    expect(p).toMatchObject({ sprite: spritePath.prop(heli), attachTo: sh!.id, placement: 'rests', keys: [{ x: sh!.x, y: sh!.y, rotation: 0 }] });
    // In the bubble at the bubble's size, not on the floor at its real size.
    expect(p.height).toBeLessThan(sh!.h);
    expect(p.height).toBeLessThan(1.5 * PERSON_HEIGHT);
    expect(Math.abs(p.keys[0]!.y + p.height / 2 - FLOOR_Y)).toBeGreaterThan(0.2);
    expect(r.notes.join('\n')).not.toMatch(/an empty bubble/);
    expect(r.notes.join('\n')).not.toMatch(/a large object at its real size/);
    expect(r.notes).toContain(`prop "p1" is the picture in thought bubble "${sh!.id}" (KI-805): drawn in the bubble, ${p.height} of the frame tall, never set on the floor`);
  });

  it('a small thing someone thinks of is the picture in their bubble too', () => {
    const r = stage({ props: [inThought('tulip-bulb')] });
    expect(r.params.props[0]).toMatchObject({ attachTo: r.params.shapes[0]!.id, placement: 'rests' });
  });

  it('with nobody to think it the bubble is not drawn, and what it held is the thing itself: a large one on the floor', () => {
    const r = stage({ actors: [], props: [inThought(heli)] });
    expect(r.params.shapes).toEqual([]);
    const p = r.params.props[0]!;
    expect(p.attachTo).toBeUndefined();
    for (const k of p.keys) expect(Math.abs(k.y + p.height / 2 - FLOOR_Y)).toBeLessThanOrEqual(0.001);
    expect(r.notes.join('\n')).toMatch(/a thought bubble with nobody on stage to think it/);
    expect(r.notes.join('\n')).toMatch(/prop "idea": a large object at its real size \([\d.]+ of the frame tall\), on the floor behind the people/);
  });
});

describe('the scene passes leave a picture in its bubble (KI-805)', () => {
  const large = { sprites: LARGE, maxHeight: 0.9 };
  const room: SetSurfaces = { floorY: 0.9, surfaces: [{ label: 'desk', y: 0.6, x0: 0.6, x1: 0.8 }] };

  it('settling: a picture stays in its bubble, large or small; the same thing outside a bubble is set down', () => {
    const sh = bubble();
    const [heli] = picturesIn({ shapes: [sh], props: [thing('p1', HELI, [key(0, 0.7, 0.3)])] }, ASPECT).props;
    const bulb = picturesIn({ shapes: [sh], props: [thing('p2', BULB, [key(0, 0.7, 0.3)], { height: 0.1 })] }, ASPECT).props[0]!;
    const loose = thing('p3', BULB, [key(0, 0.7, 0.3)], { height: 0.1 });
    const settled = settleProps(scene([], [heli!, bulb, loose], [sh]), room, true, large).params.props;
    expect(settled[0]).toEqual(heli);
    expect(settled[1]).toEqual(bulb);
    expect(settled[2]!.keys[0]!.y).toBeCloseTo(0.6 - 0.05, 3);
  });

  it('the prop check: a large picture is in order; a large thing on a plank or left without its bubble is not', () => {
    const sh = bubble();
    const [heli] = picturesIn({ shapes: [sh], props: [thing('p1', HELI, [key(0, 0.7, 0.3)])] }, ASPECT).props;
    expect(propIssues(scene([], [heli!], [sh]), room, 0.3, true, large)).toEqual([]);
    const plank: StageShape = { ...sh, kind: 'rect', w: 0.3, h: 0.04 };
    expect(propIssues(scene([], [heli!], [plank]), room, 0.3, true, large).map((i) => i.kind)).toEqual(['floats']);
    // The precheck leaves it as it is, where the same helicopter on a plank is set on the floor.
    const checked = groundProps(scene([], [heli!], [sh]), room, 0.3, true, large);
    expect(checked.caught).toEqual([]);
    expect(checked.params.props[0]).toEqual(heli);
  });

  it('the built-scene check finds nothing off the floor', () => {
    const p = scene([actor('reporter', 0.4)], picturesIn({ shapes: [bubble()], props: [thing('p1', HELI, [key(0, 0.7, 0.3)])] }, ASPECT).props, [bubble()]);
    const problems = stagingProblems({ rules: { people: true, pops: false, grounded: true }, scenes: [{ id: 'SH001', shotKey: 'SH001', template: 'stage', startMs: 0, endMs: MS, params: p }], shots: [], surfaces: new Map([[OFFICE, room]]), large });
    expect(problems.filter((x) => x.check === 'props-grounded')).toEqual([]);
  });

  it('vehicles where they fit: the thought of a helicopter stays in a room; one standing there is left out', () => {
    const p = thought();
    const vehicles = new Map([[HELI, 'helicopter']]);
    expect(vehiclesThatFit(p, { room: true, painted: undefined, vehicles }).params).toBe(p);
    const standing = scene([actor('reporter', 0.5)], [thing('p1', HELI, [key(0, 0.3, 0.65)])]);
    expect(vehiclesThatFit(standing, { room: true, painted: undefined, vehicles }).params.props).toEqual([]);
    // Nor is it the helicopter a set painted with one already has.
    expect(vehiclesThatFit(p, { room: false, painted: ['helicopter'], vehicles }).params).toBe(p);
  });

  it("the set's scale: the picture is laid on the set with its bubble, where it is in it and as large against it", () => {
    const p = thought();
    // A set whose people are drawn smaller, standing lower: the staging is shrunk and moved.
    const s = toSetScale(p, { y: 0.8, x0: 0.05, x1: 0.95, person: 0.3 });
    const sh = s.params.shapes[0]!;
    const was = p.shapes[0]!;
    const k = sh.h / was.h;
    expect(k).toBeLessThan(0.9);
    const pic = s.params.props[0]!;
    expect(pic.height).toBeCloseTo(p.props[0]!.height * k, 2);
    expect(pic.keys[0]!.x).toBeCloseTo(sh.x, 3);
    expect(pic.keys[0]!.y).toBeCloseTo(sh.y, 3);
    expect(reach(sh, pic, 1)).toBeCloseTo(reach(was, p.props[0]!, 1), 1);
    // Where the staging stands there already, things are drawn their size against the set's people: not the picture.
    const loose = thing('p2', BULB, [key(0, 0.3, 0.9)], { height: 0.1 });
    const still = toSetScale({ ...p, props: [...p.props, loose] }, { y: 0.95, x0: 0.05, x1: 0.95, person: 0.5 });
    expect(still.params.shapes).toEqual(p.shapes);
    expect(still.params.props[0]).toEqual(p.props[0]);
    expect(still.params.props[1]!.height).toBeLessThan(0.1);
    expect(still.notes).toEqual([expect.stringMatching(/^1 thing\(s\) drawn their size against a person here/)]);
    // A picture alone is no thing drawn its size against the set's people: there, nothing to do.
    expect(toSetScale(p, { y: 0.95, x0: 0.05, x1: 0.95, person: 0.5 })).toEqual({ params: p, notes: [], past: 0 });
  });

  it('spacing: people are not kept off the floor under a picture of a large object', () => {
    const p = thought();
    expect(largeMiddles(p, LARGE, ASPECT)).toEqual([]);
    expect(largeMiddles(scene([], [thing('p1', HELI, [key(0, 0.5, 0.65)])]), LARGE, ASPECT)).not.toEqual([]);
  });
});

describe('through the scene builder (KI-805)', () => {
  const read = (floorY: number, person: number): SetSurfaces => ({ floorY, surfaces: [], keepClear: [], stand: { y: floorY, x0: 0.05, x1: 0.95, person }, floors: [], solids: [] });
  const SURFACES = new Map<string, SetSurfaces | null>([[OFFICE, read(0.95, 0.55)], [ROOF, read(0.8, 0.2)], [YARD, read(0.9, 0.3)]]);
  const build = (scenes: RenderStageParams[], o: Partial<Parameters<typeof buildScenes>[0]> = {}) =>
    buildScenes({
      planned: scenes.map((p, i): PlannedScene => ({ id: `SH00${i + 1}`, shotKey: `SH00${i + 1}`, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] })),
      has: () => true,
      anchorPath: null,
      ambient: new Map(),
      surfaces: SURFACES,
      maxHold: 60_000,
      motion: 'calm',
      grounded: true,
      large: { sprites: LARGE, maxHeight: 0.9 },
      spriteAspect: ASPECT,
      places: { rooms: new Map([[OFFICE, true]]), vehicles: new Map([[HELI, 'helicopter']]), parked: new Map([[ROOF, new Set([HELI])]]) },
      ...o,
    });
  type Built = ReturnType<typeof build>;
  const paramsOf = (b: Built, i: number) => b.final[i]!.params as RenderStageParams;
  const heliOf = (b: Built, i: number) => paramsOf(b, i).props.filter((x) => x.sprite === HELI);
  const valid = (b: Built) =>
    b.final.flatMap((s, i) => {
      const parsed = RenderStageParams.safeParse(s.params);
      return !parsed.success ? [`#${i} does not parse`] : stageIssues(parsed.data, s.endMs - s.startMs).map((issue) => `#${i} ${JSON.stringify(issue)}`);
    });
  const flagsOf = (b: Built) => continuityFlags(b.final.map((s): ContinuityScene => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params })), undefined, undefined, { large: (s) => LARGE.has(s), aspect: ASPECT }).map((f) => f.detail);
  const office = () => scene([actor('reporter', 0.5)], []);

  it('the thought of a helicopter in an office stays in its bubble, drawn by its width: not left out, not on the floor, no flag', () => {
    const b = build([office(), thought(), office()]);
    expect(valid(b)).toEqual([]);
    const [p] = heliOf(b, 1);
    const sh = paramsOf(b, 1).shapes[0]!;
    expect(p).toMatchObject({ attachTo: sh.id, keys: [{ x: sh.x, y: sh.y }] });
    // Laid out again by the drawing's width (2.4 times as wide as tall): smaller than the plan's square guess.
    expect(p!.height).toBeLessThan(thought().props[0]!.height);
    expect(reach(sh, p!, 2.4)).toBeLessThanOrEqual(BUBBLE_FILL + 0.01);
    expect(b.reports[1]!.notes.join(' | ')).not.toMatch(/left out|stands on the floor|cannot be inside a room/);
    expect(flagsOf(b)).toEqual([]);
    // It is never carried on to the next shot of the place as the thing itself.
    expect(heliOf(b, 2)).toEqual([]);
  });

  it("a thought of the place's own helicopter elsewhere is not the helicopter having left (KI-803)", () => {
    const crew = () => actor('crew', 0.3);
    const roof = () => scene([crew()], [thing('p1', HELI, [key(0, 0.7, 0.65)], { height: 0.6 })], [], ROOF);
    const back = () => scene([crew()], [], [], ROOF);
    const b = build([roof(), office(), thought(), office(), back()]);
    expect(valid(b)).toEqual([]);
    const stood = heliOf(b, 0).map((x) => x.keys[x.keys.length - 1]);
    expect(stood).toHaveLength(1);
    expect(heliOf(b, 4).map((x) => x.keys[x.keys.length - 1])).toEqual(stood);
    expect(flagsOf(b)).toEqual([]);
  });

  const crew = () => actor('crew', 0.3);
  /** Someone on the roof thinking of the helicopter: the bubble over them, the helicopter its picture. */
  const roofThought = () => {
    const sh = bubble({ x: 0.45, y: 0.25, w: 0.22, h: 0.22, tail: { x: 0.3, y: 0.44 } });
    return scene([crew()], picturesIn({ shapes: [sh], props: [thing('p9', HELI, [key(0, 0.45, 0.25)], { height: 0.6 })] }).props, [sh], ROOF);
  };
  const roof = () => scene([crew()], [thing('p1', HELI, [key(0, 0.7, 0.65)], { height: 0.6 })], [], ROOF);
  /** The helicopter itself in a shot (not its picture), where it stands as the shot opens. */
  const itself = (b: Built, i: number) =>
    heliOf(b, i)
      .filter((x) => !pictured(paramsOf(b, i), x))
      .map((x) => [x.keys[0]!.x, x.keys[0]!.y]);

  it('a thought of the helicopter standing on the roof leaves it standing there: carried on at the cut, beside the thought', () => {
    const b = build([roof(), roofThought()]);
    expect(valid(b)).toEqual([]);
    const left = heliOf(b, 0).map((x) => [x.keys[x.keys.length - 1]!.x, x.keys[x.keys.length - 1]!.y]);
    expect(left).toHaveLength(1);
    expect(itself(b, 1)).toEqual(left);
    expect(paramsOf(b, 1).props.filter((x) => pictured(paramsOf(b, 1), x))).toHaveLength(1);
    expect(flagsOf(b)).toEqual([]);
  });

  it('a later shot of the visit opening on the helicopter standing: it stood there through the thought before it (KI-803)', () => {
    const b = build([roofThought(), roof()]);
    expect(valid(b)).toEqual([]);
    const later = itself(b, 1);
    expect(later).toHaveLength(1);
    expect(itself(b, 0)).toEqual(later);
    expect(flagsOf(b)).toEqual([]);
  });

  it('the continuity check counts the helicopter gone after a cutaway though the new shot pictures it in a thought', () => {
    const left = scene([crew()], [thing('p1', HELI, [key(0, 0.7, 0.5)], { height: 0.6 })], [], ROOF);
    const kinds = continuityFlags(
      [left, office(), roofThought()].map((p, i): ContinuityScene => ({ id: `SH00${i + 1}`, template: 'stage', startMs: i * MS, endMs: (i + 1) * MS, params: p })),
      undefined,
      undefined,
      { large: (s) => LARGE.has(s), aspect: ASPECT },
    ).map((f) => `${f.kind} ${f.object ?? ''}`);
    expect(kinds).toContain('VANISH helicopter');
  });
});
