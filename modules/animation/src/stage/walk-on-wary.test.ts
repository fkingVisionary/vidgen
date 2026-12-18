import { RenderStageParams, type StageActor, type StageProp } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { dangersLeft, waryAsBuilt, waryPick, waryStandIns, type SceneDanger, type WaryOpts } from './danger.ts';
import { ARRIVE_MS, personOfSprite } from './places.ts';
import type { PlannedScene } from './plan.ts';
import { drawingsOf } from './walking.ts';

/**
 * WALKON-1 (KI-851). One low as they come on walks on standing and takes the low pose as they arrive (KI-827), and one
 * low as they go stands up to walk off (KI-828), in a standing drawing of theirs: their base drawing, arms folded. Story
 * 1's hangar crew, crouched to peek at the fake bombs or flinching from them, so walked on calm beside them for half a
 * second, and the 'danger' check counted the two left after DANGER-2. Beside a danger, a watcher walks on, or off, in
 * the wary drawing they hold there instead.
 */

const BOMB = 'cast/props/decoy-plastic-box.png';
const HANGAR = 'cast/sets/set-myttinge-police-helicopter-hangar.png';
const MS = 4000;
const sprite = (who: string, pose = 'base') => `cast/characters/${who}/${pose}.png`;
const actor = (id: string, who: string, x: number, o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: sprite(who) }],
  x,
  y: 0.95,
  height: 0.5,
  enter: { atMs: 0, from: 'here' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});
/** Someone popping up where they stand `atMs` into the shot. */
const pops = (id: string, who: string, x: number, atMs: number, o: Partial<StageActor> = {}) => actor(id, who, x, { enter: { atMs, from: 'none' }, ...o });
const prop = (id: string, x: number, atMs = 0): StageProp => ({ id, sprite: BOMB, height: 0.1, keys: [{ atMs, x, y: 0.9, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests' });
const scene = (actors: StageActor[], props: StageProp[] = []) =>
  RenderStageParams.parse({ set: { background: HANGAR, colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
const D: SceneDanger = { keys: ['decoy-plastic-box'], watchers: ['a1'], moved: 0, wary: 0, shifted: 0 };

/** Story 1's hangar crew as measured: how far each drawing departs from the base drawing. */
const APART: Record<string, number> = {
  [sprite('crew-1', 'peering')]: 0.006,
  [sprite('crew-1', 'eyebrows-up')]: 0.05,
  [sprite('crew-1', 'point')]: 0.351,
  [sprite('crew-1', 'flinching')]: 0.24,
};
const apart = (s: string) => APART[s];
const standing = (s: string) => !/kneel|walk|sit|crouch/.test(s);
const o = (x: Partial<WaryOpts & { sceneMs: number; usable: (s: string) => boolean }> = {}) => ({ sceneMs: MS, apart, drawn: (who: string) => (who === 'crew-1' ? [sprite('crew-1', 'point'), sprite('crew-1', 'peering')] : []), standing, ...x });
const kneels = (o: Partial<StageActor> = {}) => actor('a1', 'crew-1', 0.8, { poses: [{ atMs: 0, sprite: sprite('crew-1', 'kneeling') }], enter: { atMs: 1500, from: 'none' }, ...o });

describe('WALKON-1: the drawing a watcher walks on or off in beside a danger', () => {
  it('story 1: a crew member kneeling by the boxes as they come on stands in the wary drawing they hold there, by person', () => {
    const p = scene([kneels(), actor('a2', 'officer', 0.3)], [prop('p1', 0.4)]);
    expect(waryStandIns(p, D, o())).toEqual(new Map([['crew-1', sprite('crew-1', 'point')]]));
    // The one waryAsBuilt makes a calm pose of theirs: the same drawing throughout.
    const calm = scene([actor('a1', 'crew-1', 0.8)], [prop('p1', 0.4)]);
    expect(waryAsBuilt(calm, D, o()).params.actors[0]!.poses.map((x) => x.sprite)).toEqual([waryPick(calm.actors[0]!, o())]);
    expect(waryPick(p.actors[0]!, o())).toBe(sprite('crew-1', 'point'));
    // Looked up by any drawing of theirs, as the walk on asks.
    expect(personOfSprite(sprite('crew-1', 'kneeling'))).toBe('crew-1');
    expect(personOfSprite('cast/props/decoy-plastic-box.png')).toBeNull();
  });

  it('a wary drawing they show in the shot first: the same one they hold there', () => {
    const p = scene([kneels({ poses: [{ atMs: 0, sprite: sprite('crew-1', 'kneeling') }, { atMs: 3000, sprite: sprite('crew-1', 'flinching') }] })], [prop('p1', 0.4)]);
    expect(waryStandIns(p, D, o()).get('crew-1')).toBe(sprite('crew-1', 'flinching'));
  });

  it('none for one not watching it, with no danger on stage with them, or with no wary drawing the run can draw: their base drawing, as before', () => {
    const p = scene([kneels(), actor('a2', 'officer', 0.3)], [prop('p1', 0.4)]);
    // Not a watcher (one who handles it), no danger, no watchers.
    expect(waryStandIns(p, { ...D, watchers: ['a2'] }, o()).has('crew-1')).toBe(false);
    expect(waryStandIns(p, { ...D, watchers: [] }, o()).size).toBe(0);
    expect(waryStandIns(p, undefined, o()).size).toBe(0);
    expect(waryStandIns(p, { ...D, keys: [] }, o()).size).toBe(0);
    // Gone before it comes on; none on stage.
    expect(waryStandIns(scene([kneels({ exit: { atMs: 2000, to: 'none' } })], [prop('p1', 0.4, 2500)]), D, o()).size).toBe(0);
    expect(waryStandIns(scene([kneels()]), D, o()).size).toBe(0);
    // Only drawings as their base drawing (peering, eyebrows up), or none the run has, or one on a seat.
    expect(waryStandIns(p, D, o({ drawn: () => [sprite('crew-1', 'peering'), sprite('crew-1', 'eyebrows-up')] })).size).toBe(0);
    expect(waryStandIns(p, D, o({ usable: () => false })).size).toBe(0);
    // A pose they hold seated or kneeling is never one they walk in.
    expect(waryStandIns(p, D, o({ drawn: () => [sprite('crew-1', 'kneeling-point')] })).size).toBe(0);
  });

  it('two drawn alike: one drawing for the person', () => {
    const p = scene([kneels(), kneels({ id: 'a3', x: 0.6 })], [prop('p1', 0.2)]);
    expect([...waryStandIns(p, { ...D, watchers: ['a1', 'a3'] }, o()).entries()]).toEqual([['crew-1', sprite('crew-1', 'point')]]);
  });
});

describe('WALKON-1: in the scene builder', () => {
  const planned = (id: string, startMs: number, p: RenderStageParams, x: Partial<PlannedScene> = {}): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [], ...x });
  const build = (shots: PlannedScene[], x: Partial<Parameters<typeof buildScenes>[0]> = {}) =>
    buildScenes({ planned: shots, has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: () => 0.5, places: { rooms: new Map(), vehicles: new Map() }, poseApart: apart, ...x });
  /** The hangar's first shot; in its next, the boxes lie by the officer handling them, and a crewman kneels by them 1.5 s in, new to the place. */
  const shots = (danger = true) => [
    planned('SH001', 0, scene([pops('a1', 'officer', 0.3, 0), pops('a2', 'mechanic', 0.7, 1500)])),
    planned(
      'SH002',
      MS,
      scene([actor('b1', 'officer', 0.3), pops('b3', 'crew-1', 0.7, 1500, { poses: [{ atMs: 0, sprite: sprite('crew-1', 'kneeling') }] })], [prop('p1', 0.1)]),
      danger ? { danger: { ...D, watchers: ['b3'] }, handlers: ['officer'] } : {},
    ),
  ];
  const walkOn = (built: ReturnType<typeof build>) => {
    const c = (built.final[1]!.params as RenderStageParams).actors.find((x) => x.id === 'b3')!;
    return [c.enter, c.poses.map((x) => [x.atMs, x.sprite])];
  };
  const up = '1 person(s) walk on standing and kneel, crouch or lie as they arrive rather than pop up from nothing where they stand (KI-827)';

  it('beside the boxes the crewman walks on wary, in the drawing the cast has of them, and kneels as they arrive; the count sees no one calm', () => {
    const built = build(shots(), { drawings: drawingsOf([sprite('crew-1', 'point')]) });
    expect(walkOn(built)).toEqual([
      { atMs: 1500, from: 'right' },
      [
        [0, sprite('crew-1', 'point')],
        [1500 + ARRIVE_MS, sprite('crew-1', 'kneeling')],
      ],
    ]);
    expect(built.reports[1]!.notes).toEqual(expect.arrayContaining([up]));
    expect(dangersLeft(built.final, built.dangers!, apart)).toEqual([]);
  });

  it('with no wary drawing, or no danger, in their base drawing as before; the count sees the one left calm', () => {
    const none = build(shots());
    expect(walkOn(none)[1]).toEqual([
      [0, sprite('crew-1')],
      [1500 + ARRIVE_MS, sprite('crew-1', 'kneeling')],
    ]);
    expect(dangersLeft(none.final, none.dangers!, apart).map((f) => f.detail)).toEqual(['SH002: crew-1 is calm beside decoy-plastic-box']);
    const calm = build(shots(false), { drawings: drawingsOf([sprite('crew-1', 'point')]) });
    expect(walkOn(calm)[1]).toEqual([
      [0, sprite('crew-1')],
      [1500 + ARRIVE_MS, sprite('crew-1', 'kneeling')],
    ]);
  });

  it('one kneeling by the boxes who goes mid-shot stands up wary as they set off, and walks off so (KI-828)', () => {
    const goes = (danger: boolean) => [
      planned(
        'SH001',
        0,
        scene([actor('a1', 'officer', 0.3), actor('a2', 'crew-1', 0.7, { poses: [{ atMs: 0, sprite: sprite('crew-1', 'kneeling') }], exit: { atMs: 1500, to: 'none' } })], [prop('p1', 0.1)]),
        danger ? { danger: { ...D, watchers: ['a2'] }, handlers: ['officer'] } : {},
      ),
      planned('SH002', MS, scene([actor('b1', 'officer', 0.3)])),
    ];
    const walkOff = (built: ReturnType<typeof build>) => {
      const c = (built.final[0]!.params as RenderStageParams).actors.find((x) => x.id === 'a2')!;
      return [c.exit, c.poses.map((x) => [x.atMs, x.sprite])];
    };
    const drawings = drawingsOf([sprite('crew-1', 'point')]);
    expect(walkOff(build(goes(true), { drawings }))).toEqual([
      { atMs: 1500, to: 'right' },
      [
        [0, sprite('crew-1', 'kneeling')],
        [1500, sprite('crew-1', 'point')],
      ],
    ]);
    // No danger: up in their base drawing, as before.
    expect(walkOff(build(goes(false), { drawings }))[1]).toEqual([
      [0, sprite('crew-1', 'kneeling')],
      [1500, sprite('crew-1')],
    ]);
  });

  it("with no way on clear of the narrator's corner, the shot offered with him stepped aside has them walk on wary by it (KI-827)", () => {
    // The hangar's next shot brings a crewman on kneeling by the boxes 1.5 s in, where the officer blocks the right and
    // the narrator's corner the left: with him stepped aside they walk on by the left.
    const reader = (x: number) => actor('a2', 'reader', x, { poses: [{ atMs: 0, sprite: sprite('reader') }, { atMs: MS - 665, sprite: sprite('reader', 'shrug') }] });
    const aside = (danger: boolean) => [
      planned('SH001', 0, scene([actor('a1', 'officer', 0.75), reader(0.45)])),
      planned(
        'SH002',
        MS,
        scene([actor('n1', 'officer', 0.75), pops('c2', 'crew-1', 0.45, 1500, { poses: [{ atMs: 0, sprite: sprite('crew-1', 'kneeling') }] })], [prop('p1', 0.97)]),
        danger ? { danger: { ...D, watchers: ['c2'] }, handlers: ['officer'] } : {},
      ),
    ];
    const offered = (danger: boolean) => {
      const b = build(aside(danger), { drawings: drawingsOf([sprite('crew-1', 'point')]), narrator: { height: 0.4 } });
      const c = b.asides?.get('SH002')?.params.actors.find((x) => x.id === 'c2');
      return c ? [c.enter.from, c.poses.map((x) => [x.atMs, x.sprite])] : null;
    };
    expect(offered(true)).toEqual([
      'left',
      [
        [0, sprite('crew-1', 'point')],
        [1500 + ARRIVE_MS, sprite('crew-1', 'kneeling')],
      ],
    ]);
    expect(offered(false)![1]).toEqual([
      [0, sprite('crew-1')],
      [1500 + ARRIVE_MS, sprite('crew-1', 'kneeling')],
    ]);
  });
});
