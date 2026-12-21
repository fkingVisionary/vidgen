import { RenderStageParams, narratorZone, type StageActor, type StageProp, type StagePropKey } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { DANGER_CLEAR, STAGING_CLEAR, clearOf, dangerScale, dangerZones, dangersLeft, keptFromDanger, waryAsBuilt, type DangerOpts, type SceneDanger } from './danger.ts';
import { ACTOR_SAFE_X, type PlannedScene } from './plan.ts';
import { spaceActors, spacingFaults } from './spacing.ts';
import { FREEZE_MS, movingAs, posesDrawn, stillWhenStanding } from './walking.ts';

/**
 * DANGER-3 (KI-860). Story 1's hangar crews stood a step from the fake bombs: the plan kept them back by a clearance
 * measured at the staging's size, a crew drawn 0.13 of the set's picture tall stood barely a third of their own height
 * from the boxes, and the spacing after the keep-back (by the drawings' real widths, with room for later poses and the
 * narrator's corner) knew nothing of the boxes and moved one back beside them. Some held "step-back" for the whole shot,
 * walking on the spot in a pose drawn mid-stride. As built, watchers now stand DANGER_CLEAR (about two and a half of
 * their heights) back, the spacing keeps them out of that clearance as out of a solid thing (giving way for whoever
 * handles it, and last of all), a step on the spot is a beat, and one drawn as the base drawing is made wary as drawn.
 */

const BOMB = 'cast/props/decoy-plastic-box.png';
const sprite = (who: string, pose = 'base') => `cast/characters/${who}/${pose}.png`;
const actor = (id: string, who: string, x: number, o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: sprite(who) }],
  x,
  y: 0.95,
  height: 0.2,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});
const key = (atMs: number, x: number, o: Partial<StagePropKey> = {}): StagePropKey => ({ atMs, x, y: 0.9, rotation: 0, ...o });
const prop = (id: string, what: string, x: number, atMs = 0, o: Partial<StageProp> = {}): StageProp => ({ id, sprite: what, height: 0.1, keys: [key(atMs, x)], arc: 0, zIndex: 9, placement: 'rests', ...o });
const scene = (actors: StageActor[], props: StageProp[]) =>
  RenderStageParams.parse({ set: { background: 'cast/sets/hangar.png', colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
const MS = 4000;
const D: SceneDanger = { keys: ['decoy-plastic-box'], watchers: ['a1', 'a2'], moved: 0, wary: 0, shifted: 0 };
const byId = (actors: readonly StageActor[], id: string) => actors.find((a) => a.id === id)!;
const ZONE = 'the room kept clear around decoy-plastic-box, a danger';
const aspect = () => 0.5;

describe('DANGER-3: how far back, in the plan and as built', () => {
  /** Two crew members: crew-1 is drawn peering, crew-2 pointing. */
  const POSES: Record<string, string[]> = { 'crew-1': ['peer'], 'crew-2': ['point'], tech: ['kneel'] };
  const opts = (o: Partial<DangerOpts> = {}): DangerOpts => ({
    sceneMs: MS,
    danger: (_p, k) => k === 'decoy-plastic-box',
    handler: (c) => c === 'tech',
    poses: (c) => POSES[c] ?? [],
    drawn: (c, pose) => (POSES[c] ?? []).includes(pose),
    safe: ACTOR_SAFE_X,
    ...o,
  });

  it('the plan keeps them STAGING_CLEAR back at the staging’s size: a frame of people drawn that large holds no more, so no danger is moved aside for the builder’s clearance', () => {
    // Story 1's hangar: one box at 0.38, the crews at 0.73 and 0.8, drawn full size (the staging's 0.55). DANGER_CLEAR at
    // that size would put them past the frame's edge and move the box aside; STAGING_CLEAR leaves the plan as it is.
    const p = { actors: [actor('a1', 'crew-1', 0.73, { height: 0.55 }), actor('a2', 'crew-2', 0.8, { height: 0.55 })], props: [prop('p1', BOMB, 0.38)] };
    expect(0.38 + clearOf({ height: 0.1 }, 1, DANGER_CLEAR)).toBeGreaterThan(ACTOR_SAFE_X[1]);
    const r = keptFromDanger(p, opts());
    expect(r.shifted).toEqual([]);
    expect(r.params.props).toEqual(p.props);
    // Stood side by side on their side, clear of it.
    for (const a of r.params.actors) expect(a.x).toBeGreaterThanOrEqual(0.38 + STAGING_CLEAR - 1e-9);
    // A step nearer than STAGING_CLEAR, they are kept back to it.
    const near = keptFromDanger({ ...p, actors: [actor('a1', 'crew-1', 0.6, { height: 0.55 }), actor('a2', 'crew-2', 0.8, { height: 0.55 })] }, opts());
    expect(byId(near.params.actors, 'a1').x).toBeCloseTo(0.38 + STAGING_CLEAR, 9);
  });

  it('as built, each danger a watcher is on stage with is kept clear DANGER_CLEAR at the set’s size either side, giving way for whoever handles it', () => {
    const p = scene([actor('a1', 'crew-1', 0.8), actor('a2', 'officer', 0.5)], [prop('p1', BOMB, 0.45)]);
    const clear = clearOf({ height: 0.1 }, dangerScale(p.actors));
    // Drawn 0.2 tall: 0.27 of the frame and the box's own height over theirs.
    expect(clear).toBeCloseTo(DANGER_CLEAR * (0.2 / 0.55) + (0.1 - 0.15 * (0.2 / 0.55)) / (16 / 9), 9);
    expect(dangerZones(p, { ...D, watchers: ['a1'] }, MS)).toEqual([{ x0: 0.45 - clear, x1: 0.45 + clear, y: 0.9, label: ZONE, except: new Set(['a2']) }]);
    // The spacing's fallback: half as far.
    expect(dangerZones(p, { ...D, watchers: ['a1'] }, MS, 0.5)).toEqual([{ x0: 0.45 - clear * 0.5, x1: 0.45 + clear * 0.5, y: 0.9, label: ZONE, except: new Set(['a2']) }]);
    // No danger, no watchers, no keys: none.
    expect(dangerZones(p, undefined, MS)).toEqual([]);
    expect(dangerZones(p, { ...D, watchers: [] }, MS)).toEqual([]);
    expect(dangerZones(p, { ...D, keys: [] }, MS)).toEqual([]);
    // Nor one set down only after its watcher has gone.
    const gone = scene([actor('a1', 'crew-1', 0.8, { exit: { atMs: 900, to: 'none' } }), actor('a2', 'officer', 0.5)], [prop('p1', BOMB, 0.45, 1000)]);
    expect(dangerZones(gone, { ...D, watchers: ['a1'] }, MS)).toEqual([]);
    // Each danger a watcher is on with, the other as well.
    const two = scene([actor('a1', 'crew-1', 0.9)], [prop('p1', BOMB, 0.2), prop('p2', BOMB, 0.6)]);
    expect(dangerZones(two, { ...D, watchers: ['a1'] }, MS).map((z) => [z.x0 + z.x1, z.except.size])).toEqual([
      [0.4, 0],
      [1.2, 0],
    ]);
  });
});

describe('DANGER-3: the spacing keeps watchers out of a danger’s clearance', () => {
  const zone = (except: string[] = ['a2']) => ({ x0: 0.25, x1: 0.65, y: 0.9, label: ZONE, except: new Set(except) });
  // A crew member in the clearance; the officer handling the box stands in it too.
  const p = scene([actor('a1', 'crew-1', 0.55), actor('a2', 'officer', 0.42)], [prop('p1', BOMB, 0.45)]);

  it('counts the watcher in it, not whoever handles it, as far as their drawings reach where they stand', () => {
    expect(spacingFaults(p, aspect, undefined, undefined, undefined, undefined, [zone()]).inSolid).toBe(1);
    expect(spacingFaults(p, aspect, undefined, undefined, undefined, undefined, [zone([])]).inSolid).toBe(2);
    expect(spacingFaults(p, aspect, undefined, undefined, undefined, undefined, [zone(['a1', 'a2'])]).inSolid).toBe(0);
  });

  it('moves the watcher out and leaves whoever handles it where they stand', () => {
    const r = spaceActors(p, aspect, undefined, undefined, new Set(), undefined, undefined, false, undefined, [zone()]);
    expect(byId(r.params.actors, 'a2').x).toBe(0.42);
    expect(byId(r.params.actors, 'a1').x).toBeGreaterThan(0.65);
    expect(spacingFaults(r.params, aspect, undefined, undefined, undefined, undefined, [zone()])).toEqual({ overlaps: 0, inFront: 0, inCorner: 0, inSolid: 0, atEnds: 0 });
    expect(r.notes).toEqual([`people moved out of ${ZONE} (KI-709)`]);
    // Given way for no one, the officer is moved out of it as well.
    const all = spaceActors(p, aspect, undefined, undefined, new Set(), undefined, undefined, false, undefined, [zone([])]);
    expect(byId(all.params.actors, 'a2').x < 0.25 || byId(all.params.actors, 'a2').x > 0.65).toBe(true);
  });
});

describe('DANGER-3: the scene builder', () => {
  const planned = (id: string, i: number, p: RenderStageParams, danger?: SceneDanger): PlannedScene => ({ id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [], ...(danger ? { danger } : {}) });
  const build = (shots: PlannedScene[], narrator?: { height: number }, wide = 0.5) =>
    buildScenes({ planned: shots, has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'cartoon', spriteAspect: () => wide, places: { rooms: new Map(), vehicles: new Map() }, ...(narrator ? { narrator } : {}) });
  const actorsOf = (built: ReturnType<typeof build>, i: number) => (built.final[i]!.params as RenderStageParams).actors;
  const crews = (xs: number[]) => xs.map((x, i) => actor(`a${i + 1}`, `crew-${i + 1}`, x, { poses: [{ atMs: 0, sprite: sprite(`crew-${i + 1}`, 'point') }] }));
  const notesOf = (built: ReturnType<typeof build>, i: number) => built.reports[i]!.notes;

  it('story 1: with no room for the crews side by side by their real widths on their side, one stands on the other side, not back beside the boxes', () => {
    // Four crews kept back to the right of the box, drawn wide: the keep-back stands them clear of it by a person's
    // usual width, and spacing them by their real widths, with no room for them all on that side, moved the nearest
    // back into the clearance.
    const xs = [0.8, 0.83, 0.86, 0.89];
    const d: SceneDanger = { ...D, watchers: xs.map((_x, i) => `a${i + 1}`) };
    const built = build([planned('SH001', 0, scene(crews(xs), [prop('p1', BOMB, 0.5)]), d)], undefined, 0.9);
    expect(dangersLeft(built.final, new Map([['SH001', d]]))).toEqual([]);
    const one = actorsOf(built, 0);
    const clear = clearOf({ height: 0.1 }, dangerScale(one));
    // To the builder's thousandth.
    for (const a of one) expect(Math.abs(a.x - 0.5)).toBeGreaterThanOrEqual(clear - 5e-4);
    expect(one.filter((a) => a.x < 0.5).length).toBeGreaterThan(0);
    expect(notesOf(built, 0).some((n) => n.includes('KI-860'))).toBe(false);
  });

  const crowd = (n: number) => {
    const xs = Array.from({ length: n }, (_x, i) => 0.06 + (0.88 * i) / (n - 1));
    const d: SceneDanger = { ...D, watchers: xs.map((_x, i) => `a${i + 1}`) };
    return { d, built: build([planned('SH001', 0, scene(crews(xs), [prop('p1', BOMB, 0.5)]), d)], undefined, 0.9) };
  };

  it('with no room for them all clear of it on either side, squeezed or not, they stand half as far back, and a note says so', () => {
    const { d, built } = crowd(6);
    expect(notesOf(built, 0)).toContain(`no room for them all clear of ${ZONE}: kept half as far back in this shot (KI-860)`);
    const one = actorsOf(built, 0);
    const clear = clearOf({ height: 0.1 }, dangerScale(one));
    for (const a of one) expect(Math.abs(a.x - 0.5)).toBeGreaterThanOrEqual(clear / 2 - 5e-4);
    // The report counts who is left near it.
    expect(dangersLeft(built.final, new Map([['SH001', d]])).filter((f) => f.near).length).toBeGreaterThan(0);
  });

  it('with no room for them all even half as far back, the clearance gives way, last of all, and a note says so', () => {
    const { built } = crowd(10);
    expect(notesOf(built, 0)).toContain(`no room for them all clear of ${ZONE}: not kept clear in this shot (KI-860)`);
    // Spaced all the same: no one on anyone.
    expect(spacingFaults(built.final[0]!.params as RenderStageParams, () => 0.9).overlaps).toBe(0);
    // Squeezed before it gives way: four kept clear of it squeeze in on their sides.
    expect(notesOf(crowd(4).built, 0).some((n) => n.includes('KI-860'))).toBe(false);
  });

  it('held stepping back beside a danger past its beat, with no other drawing of theirs in the shot, they stand in the wary one the story shows', () => {
    // Story 1's crews held "step-back" for whole shots beside the boxes; pointing at them elsewhere in the story (in
    // another place: none carried on into the shot).
    const d: SceneDanger = { ...D, watchers: ['a1'] };
    const office = (actors: StageActor[]) => ({ ...scene(actors, []), set: { background: 'cast/sets/office.png', colour: '#ffffff' } });
    const shots = [
      planned('SH001', 0, office([actor('a1', 'crew-1', 0.85, { poses: [{ atMs: 0, sprite: sprite('crew-1', 'point') }] })])),
      planned('SH002', 1, scene([actor('a1', 'crew-1', 0.85, { poses: [{ atMs: 0, sprite: sprite('crew-1', 'step-back') }] })], [prop('p1', BOMB, 0.45)]), d),
    ];
    const two = byId(actorsOf(build(shots), 1), 'a1');
    expect(two.poses.map((q) => q.sprite)).toEqual([sprite('crew-1', 'step-back'), sprite('crew-1', 'point')]);
    expect(two.poses[1]!.atMs).toBe(FREEZE_MS);
    // With no danger there, their base drawing.
    const calm = [shots[0]!, planned('SH002', 1, scene([actor('a1', 'crew-1', 0.85, { poses: [{ atMs: 0, sprite: sprite('crew-1', 'step-back') }] })], []))];
    expect(byId(actorsOf(build(calm), 1), 'a1').poses.at(-1)!.sprite).toBe(sprite('crew-1'));
  });

  it('with the narrator’s corner taking the room on their side, they stand clear of both', () => {
    const narrator = { height: 0.4 };
    const corner = narratorZone(narrator).reserved;
    const xs = [0.1, 0.14];
    const d: SceneDanger = { ...D, watchers: ['a1', 'a2'] };
    const built = build([planned('SH001', 0, scene(crews(xs), [prop('p1', BOMB, 0.45)]), d)], narrator);
    expect(dangersLeft(built.final, new Map([['SH001', d]]))).toEqual([]);
    for (const a of actorsOf(built, 0)) expect(a.x).toBeGreaterThan(corner.x1);
  });
});

describe('DANGER-3: a step on the spot is a beat; beside a danger, made wary as drawn', () => {
  const APART: Record<string, number> = { [sprite('crew-1', 'stepping-back')]: 0.01, [sprite('crew-1', 'point')]: 0.35, [sprite('crew-1', 'step-back')]: 0.36 };
  const apart = (s: string) => APART[s];
  const standing = (s: string) => !movingAs(s) && !/kneel|sit/.test(s);
  const o = { sceneMs: MS, apart, drawn: () => [sprite('crew-1', 'point'), sprite('crew-1', 'stepping-back')], standing };
  const crew = (poses: StageActor['poses']) => scene([actor('a1', 'crew-1', 0.85, { poses })], [prop('p1', BOMB, 0.45)]);

  it('a step back drawn as their base drawing, held beside a danger, becomes the most telling wary drawing of theirs', () => {
    expect(movingAs(sprite('crew-1', 'stepping-back'))).toBe('freeze');
    const p = crew([{ atMs: 0, sprite: sprite('crew-1', 'stepping-back') }]);
    const r = waryAsBuilt(p, { ...D, watchers: ['a1'] }, o);
    expect(byId(r.params.actors, 'a1').poses).toEqual([{ atMs: 0, sprite: sprite('crew-1', 'point') }]);
    expect(r.wary).toEqual(['a1']);
    // One drawn as a step back in fact is wary as it is.
    const drawnSo = crew([{ atMs: 0, sprite: sprite('crew-1', 'step-back') }]);
    expect(waryAsBuilt(drawnSo, { ...D, watchers: ['a1'] }, o).params).toBe(drawnSo);
  });

  it('held past its beat beside a danger, with nothing else of theirs in the shot, they stand in the wary drawing they hold there', () => {
    const p = scene([actor('a1', 'crew-1', 0.85, { poses: [{ atMs: 0, sprite: sprite('crew-1', 'step-back') }] })], []);
    const drawn = posesDrawn([p]);
    // With no stand-in, their base drawing; with one, it.
    const base = stillWhenStanding(p, MS, { drawn, has: () => true });
    expect(byId(base.params.actors, 'a1').poses.map((q) => [q.atMs, q.sprite])).toEqual([
      [0, sprite('crew-1', 'step-back')],
      [FREEZE_MS, sprite('crew-1')],
    ]);
    const wary = stillWhenStanding(p, MS, { drawn, has: () => true, standIn: (a) => (a.id === 'a1' ? sprite('crew-1', 'point') : undefined) });
    expect(byId(wary.params.actors, 'a1').poses.map((q) => [q.atMs, q.sprite])).toEqual([
      [0, sprite('crew-1', 'step-back')],
      [FREEZE_MS, sprite('crew-1', 'point')],
    ]);
    // A stand-in that is not a standing drawing of theirs (another's, one on the move) is not taken.
    for (const s of [sprite('crew-2', 'point'), sprite('crew-1', 'walk')]) expect(byId(stillWhenStanding(p, MS, { drawn, has: () => true, standIn: () => s }).params.actors, 'a1').poses.at(-1)!.sprite).toBe(sprite('crew-1'));
    // Nor one the run lacks.
    expect(byId(stillWhenStanding(p, MS, { drawn, has: (s) => !s.endsWith('/point.png'), standIn: () => sprite('crew-1', 'point') }).params.actors, 'a1').poses.at(-1)!.sprite).toBe(sprite('crew-1'));
  });
});
