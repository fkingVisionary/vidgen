import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RenderStageParams, type StageActor, type StageProp, type StagePropKey } from '@docengine/core';
import { subject } from '@docengine/storyboard/testing';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { DANGER_LEFT_NOTE, LIKE_BASE, STAGING_CLEAR, WARY_ROOM, calmAsDrawn, dangerAsBuilt, dangersLeft, handlerByName, handlersPlanned, waryAsBuilt, type SceneDanger } from './danger.ts';
import { checkNewCast, stageFromChoreography, type PlannedScene } from './plan.ts';
import { OUTLINE_SIZE, outlineOfAlpha, outlinesApart } from './pose-scale.ts';
import type { SceneOutput } from './schemas.ts';
import type { CastIndex, ShotInput, StageWord } from './types.ts';
import { drawingsOf } from './walking.ts';

/**
 * DANGER-2 (KI-850). Story 1's fake bombs, set down in the hangar, lay on its floor through the shots the plan staged
 * without them (the builder carries a thing on in its place), and no rule there knew them for a danger: the crews stood
 * in their base drawings, arms folded, beside them. The picture model had also drawn the crews "peering" and with
 * "eyebrows up" as their base drawing again, so even the plan's wary poses showed them calm. A carried danger is one
 * there too, a pose drawn as the base drawing reads calm, and the build makes each watcher wary as drawn, by a drawing
 * that takes no more room than theirs; whoever plays the storyboard's bomb technicians handles it, whatever drawing plays them.
 */

const BOMB = 'cast/props/decoy-plastic-box.png';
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
const key = (atMs: number, x: number, o: Partial<StagePropKey> = {}): StagePropKey => ({ atMs, x, y: 0.9, rotation: 0, ...o });
const prop = (id: string, what: string, x: number, atMs = 0, o: Partial<StageProp> = {}): StageProp => ({ id, sprite: what, height: 0.1, keys: [key(atMs, x)], arc: 0, zIndex: 9, placement: 'rests', ...o });
const scene = (actors: StageActor[], props: StageProp[]) =>
  RenderStageParams.parse({ set: { background: 'cast/sets/hangar.png', colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
const MS = 4000;
const D: SceneDanger = { keys: ['decoy-plastic-box'], watchers: ['a1', 'a2'], moved: 0, wary: 0, shifted: 0 };
const spritesOf = (a: StageActor) => a.poses.map((p) => p.sprite);
const byId = (actors: readonly StageActor[], id: string) => actors.find((a) => a.id === id)!;

/** Story 1's hangar crew as measured: how far each drawing departs from the base drawing, and how wide it is. */
const APART: Record<string, number> = {
  [sprite('crew-1', 'peering')]: 0.006,
  [sprite('crew-1', 'eyebrows-up')]: 0.05,
  [sprite('crew-1', 'step-back-arms-folded')]: 0.12,
  [sprite('crew-1', 'point')]: 0.351,
  [sprite('crew-1', 'staring-down')]: 0.28,
  [sprite('crew-1', 'flinching')]: 0.24,
  [sprite('crew-1', 'step-back')]: 0.36,
};
const apart = (s: string) => APART[s];
const WIDTH: Record<string, number> = {
  [sprite('crew-1')]: 0.43,
  [sprite('crew-1', 'arms-folded')]: 0.43,
  [sprite('crew-1', 'peering')]: 0.43,
  [sprite('crew-1', 'point')]: 0.625,
  [sprite('crew-1', 'step-back')]: 0.67,
  [sprite('crew-1', 'staring-down')]: 0.485,
  [sprite('crew-1', 'flinching')]: 0.6,
  [sprite('crew-1', 'peek')]: 0.49,
};
const width = (s: string) => WIDTH[s];
const standing = (s: string) => !/kneel|walk|sit/.test(s);

describe('DANGER-2: a drawing is what it shows', () => {
  /** A picture `w` by `h`, solid where `solid(x, y)`. */
  const picture = (w: number, h: number, solid: (x: number, y: number) => boolean) => {
    const a = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (solid(x, y)) a[y * w + x] = 255;
    return a;
  };

  it("a figure's outline is fitted to one box, wherever and however large it is drawn", () => {
    const small = outlineOfAlpha(picture(20, 40, (x, y) => x >= 5 && x < 15 && y >= 10 && y < 30), 20, 40)!;
    const large = outlineOfAlpha(picture(200, 400, (x, y) => x >= 10 && x < 190 && y >= 20 && y < 380), 200, 400)!;
    expect(small.length).toBe(OUTLINE_SIZE.w * OUTLINE_SIZE.h);
    expect(small.every((c) => c === 1)).toBe(true);
    expect(outlinesApart(small, large)).toBe(0);
    expect(outlineOfAlpha(new Uint8Array(400), 20, 20)).toBeNull();
    // A faint fringe is not the figure.
    expect(outlineOfAlpha(new Uint8Array(400).fill(20), 20, 20)).toBeNull();
  });

  it('a pose departs from the base drawing by the share of the two that only one fills', () => {
    const W = 40;
    const H = 80;
    const base = outlineOfAlpha(picture(W, H, () => true), W, H)!;
    // An arm flung out: the same bounds, a quarter of it (the lower right) empty.
    const ell = outlineOfAlpha(picture(W, H, (x, y) => x < W / 2 || y < H / 2), W, H)!;
    expect(outlinesApart(base, ell)).toBeCloseTo(0.25, 9);
    expect(outlinesApart(ell, base)).toBeCloseTo(0.25, 9);
    expect(outlinesApart(base, base)).toBe(0);
    // Nothing shared: as far as can be.
    const left = new Uint8Array(4).fill(0);
    left[0] = 1;
    const right = new Uint8Array(4).fill(0);
    right[3] = 1;
    expect(outlinesApart(left, right)).toBe(1);
    expect(outlinesApart(new Uint8Array(4), new Uint8Array(4))).toBe(0);
  });

  it('calm by its name, or drawn within LIKE_BASE of the base drawing whatever its name; unmeasured, by its name', () => {
    expect(LIKE_BASE).toBe(0.15);
    expect(calmAsDrawn(sprite('crew-1'), apart)).toBe(true);
    expect(calmAsDrawn(sprite('crew-1', 'arms-folded'), apart)).toBe(true);
    for (const p of ['peering', 'eyebrows-up', 'step-back-arms-folded']) expect(calmAsDrawn(sprite('crew-1', p), apart), p).toBe(true);
    for (const p of ['point', 'staring-down', 'flinching', 'step-back']) expect(calmAsDrawn(sprite('crew-1', p), apart), p).toBe(false);
    expect(calmAsDrawn(sprite('crew-1', 'peering'))).toBe(false);
    expect(calmAsDrawn(sprite('crew-1', 'peek'), apart)).toBe(false);
    expect(calmAsDrawn(BOMB, apart)).toBe(false);
  });

  it("each person's drawings, by the person", () => {
    const out = drawingsOf([sprite('crew-1', 'point'), sprite('crew-2', 'peer'), BOMB, sprite('crew-1', 'peering'), 'cast/sets/hangar.png']);
    expect([...out.entries()]).toEqual([
      ['crew-1', [sprite('crew-1', 'point'), sprite('crew-1', 'peering')]],
      ['crew-2', [sprite('crew-2', 'peer')]],
    ]);
  });
});

describe('DANGER-2: a danger the place carries into a shot is one there', () => {
  const keys = new Set(['decoy-plastic-box']);
  const opts = (o: Partial<Parameters<typeof dangerAsBuilt>[2]> = {}) => ({ keys, own: new Set<string>(), ownKeys: new Set<string>(), sceneMs: MS, handles: (who: string) => who === 'tech', ...o });

  it('story 1: the boxes left on the hangar floor make the crews beside them its watchers; the one handling it is not', () => {
    const p = scene([actor('a1', 'crew-1', 0.8), actor('a2', 'crew-2', 0.9), actor('a3', 'tech', 0.5)], [prop('kept1', BOMB, 0.55)]);
    expect(dangerAsBuilt(p, undefined, opts())).toEqual({ keys: ['decoy-plastic-box'], watchers: ['a1', 'a2'], moved: 0, wary: 0, shifted: 0 });
    // The plan's own danger and counts are kept, its watchers joined by the new ones.
    const planned: SceneDanger = { keys: ['parcel'], watchers: ['a2'], moved: 1, wary: 2, shifted: 0 };
    expect(dangerAsBuilt(p, planned, opts())).toEqual({ keys: ['parcel', 'decoy-plastic-box'], watchers: ['a2', 'a1'], moved: 1, wary: 2, shifted: 0 });
    // Nothing new: the plan's own, the same object.
    const all: SceneDanger = { ...planned, keys: ['decoy-plastic-box'], watchers: ['a1', 'a2'] };
    expect(dangerAsBuilt(p, all, opts())).toBe(all);
  });

  it('none where the plan staged that thing here itself and did not call it one (the cracked boxes, harmless)', () => {
    const p = scene([actor('a1', 'crew-1', 0.8)], [prop('kept1', BOMB, 0.55)]);
    expect(dangerAsBuilt(p, undefined, opts({ ownKeys: keys }))).toBeUndefined();
    // Called one here: it is.
    expect(dangerAsBuilt(p, { ...D, watchers: [] }, opts({ ownKeys: keys }))?.watchers).toEqual(['a1']);
    // The plan's own prop is the plan's matter, not a carried one.
    expect(dangerAsBuilt(p, undefined, opts({ own: new Set(['kept1']) }))).toBeUndefined();
  });

  it('none pictured in a bubble, none someone is gone before it comes on, none not a danger at all', () => {
    const bubble = { id: 's1', kind: 'bubble' as const, x: 0.45, y: 0.3, w: 0.2, h: 0.2, atMs: 0, rotationKeys: [], zIndex: 30 };
    const pictured: RenderStageParams = { ...scene([actor('a1', 'crew-1', 0.8)], []), shapes: [bubble], props: [prop('kept1', BOMB, 0.45, 0, { attachTo: 's1' })] };
    expect(dangerAsBuilt(pictured, undefined, opts())).toBeUndefined();
    const later = scene([actor('a1', 'crew-1', 0.8, { exit: { atMs: 1000, to: 'none' } }), actor('a2', 'crew-2', 0.9)], [prop('kept1', BOMB, 0.55, 2000)]);
    expect(dangerAsBuilt(later, undefined, opts())?.watchers).toEqual(['a2']);
    const ladder = scene([actor('a1', 'crew-1', 0.8)], [prop('kept1', 'cast/props/ladder.png', 0.55)]);
    expect(dangerAsBuilt(ladder, undefined, opts())).toBeUndefined();
  });

  it('who handles a danger in the plan: on stage with one and not its watcher; or named for it', () => {
    const planned = [
      { template: 'stage', startMs: 0, endMs: MS, params: scene([actor('a1', 'crew-1', 0.8), actor('a2', 'officer', 0.5), actor('a3', 'robber', 0.5, { exit: { atMs: 500, to: 'none' } })], [prop('p1', BOMB, 0.55, 1000)]), danger: { ...D, watchers: ['a1'] } },
      { template: 'stage', startMs: MS, endMs: 2 * MS, params: scene([actor('a1', 'clerk', 0.8)], [prop('p1', BOMB, 0.55)]) },
    ];
    expect([...handlersPlanned(planned)]).toEqual(['officer']);
    for (const who of ['bomb-technician', 'the-bomb-squad-2', 'firefighter-1']) expect(handlerByName(who), who).toBe(true);
    for (const who of ['task-force-officer', 'the-police-helicopter-crews-at-myttinge-1', 'technician']) expect(handlerByName(who), who).toBe(false);
  });
});

describe('DANGER-2: wary as drawn, beside a danger as built', () => {
  const o = (x: Partial<Parameters<typeof waryAsBuilt>[2]> = {}): Parameters<typeof waryAsBuilt>[2] => ({ sceneMs: MS, apart, drawn: () => [sprite('crew-1', 'point'), sprite('crew-1', 'peering')], standing, ...x });
  const crew = (poses: StageActor['poses'], more: Partial<StageActor> = {}) => scene([actor('a1', 'crew-1', 0.8, { poses, ...more }), actor('a2', 'officer', 0.6)], [prop('p1', BOMB, 0.55, 1000)]);

  it("story 1: a crew member 'peering' as their base drawing, arms folded, points at the boxes once they are down", () => {
    const p = crew([
      { atMs: 0, sprite: sprite('crew-1') },
      { atMs: 1000, sprite: sprite('crew-1', 'peering'), scale: 0.9, dx: 0.05 },
    ]);
    const r = waryAsBuilt(p, { ...D, watchers: ['a1'] }, o());
    // The calm pose before the boxes come on (at 1000 ms) stays; the one drawn as the base becomes the most telling they
    // have drawn, drawn afresh (no size or sideways move of the calm one's).
    expect(byId(r.params.actors, 'a1').poses).toEqual([
      { atMs: 0, sprite: sprite('crew-1') },
      { atMs: 1000, sprite: sprite('crew-1', 'point') },
    ]);
    expect(r.wary).toEqual(['a1']);
    expect(r.notes).toEqual(['actor "a1" (crew-1) wary while decoy-plastic-box is on stage as built: calm pose(s) → "point" (DANGER-2, KI-850: a calm pose, or one drawn as their base drawing)']);
    // Only watchers: the officer's base drawing stays. Nothing else changes.
    expect(byId(r.params.actors, 'a2')).toBe(p.actors[1]);
    expect(r.params.props).toBe(p.props);
  });

  it('a calm pose held from before the danger came on changes from when it does; one gone before then, or none on stage, not at all', () => {
    const p = crew([{ atMs: 0, sprite: sprite('crew-1') }]);
    expect(spritesOf(byId(waryAsBuilt(p, { ...D, watchers: ['a1'] }, o()).params.actors, 'a1'))).toEqual([sprite('crew-1', 'point')]);
    const gone = crew([{ atMs: 0, sprite: sprite('crew-1') }], { exit: { atMs: 900, to: 'none' } });
    expect(waryAsBuilt(gone, { ...D, watchers: ['a1'] }, o()).params).toBe(gone);
    const none = scene([actor('a1', 'crew-1', 0.8)], []);
    expect(waryAsBuilt(none, { ...D, watchers: ['a1'] }, o()).params).toBe(none);
    expect(waryAsBuilt(p, undefined, o()).params).toBe(p);
    expect(waryAsBuilt(p, { ...D, watchers: [] }, o()).params).toBe(p);
  });

  it('a pose on the move or kneeling is never swapped; a wary pose they already show is kept', () => {
    const p = crew([
      { atMs: 0, sprite: sprite('crew-1', 'walk') },
      { atMs: 1500, sprite: sprite('crew-1', 'kneel') },
      { atMs: 2500, sprite: sprite('crew-1', 'flinching') },
    ]);
    expect(waryAsBuilt(p, { ...D, watchers: ['a1'] }, o()).params).toBe(p);
  });

  it('with the widths: a wary drawing no wider than WARY_ROOM times theirs before a more telling wider one', () => {
    expect(WARY_ROOM).toBe(1.15);
    const p = crew([{ atMs: 0, sprite: sprite('crew-1', 'arms-folded') }]);
    const story = () => [sprite('crew-1', 'point'), sprite('crew-1', 'staring-down'), sprite('crew-1', 'step-back')];
    // Pointing (0.625) is far wider than arms folded (0.43); staring down (0.485) is within 1.15 of it.
    const fit = waryAsBuilt(p, { ...D, watchers: ['a1'] }, o({ drawn: story, width }));
    expect(spritesOf(byId(fit.params.actors, 'a1'))).toEqual([sprite('crew-1', 'staring-down')]);
    // Without the widths, the most telling.
    expect(spritesOf(byId(waryAsBuilt(p, { ...D, watchers: ['a1'] }, o({ drawn: story })).params.actors, 'a1'))).toEqual([sprite('crew-1', 'point')]);
    // One already as wide in the scene: the room is theirs. A wary pose they show in the scene comes first, the same
    // one throughout; with none, the most telling that fits that room.
    const wide = crew([
      { atMs: 0, sprite: sprite('crew-1', 'step-back') },
      { atMs: 2000, sprite: sprite('crew-1', 'arms-folded') },
    ]);
    expect(spritesOf(byId(waryAsBuilt(wide, { ...D, watchers: ['a1'] }, o({ drawn: story, width })).params.actors, 'a1'))).toEqual([sprite('crew-1', 'step-back'), sprite('crew-1', 'step-back')]);
    const roomy = crew([
      { atMs: 0, sprite: sprite('crew-1', 'walk') },
      { atMs: 2000, sprite: sprite('crew-1', 'arms-folded') },
    ]);
    const walkWidth = (s: string) => (s.endsWith('/walk.png') ? 0.7 : width(s));
    expect(spritesOf(byId(waryAsBuilt(roomy, { ...D, watchers: ['a1'] }, o({ drawn: story, width: walkWidth })).params.actors, 'a1'))).toEqual([sprite('crew-1', 'walk'), sprite('crew-1', 'point')]);
  });

  it("the story's drawings first, then any the cast has of them; else the narrowest wary one of all", () => {
    const p = crew([{ atMs: 0, sprite: sprite('crew-1', 'arms-folded') }]);
    const story = () => [sprite('crew-1', 'point'), sprite('crew-1', 'step-back')];
    // Only the cast has ones that fit: the most telling of them stands in (peeking, not the narrower staring down).
    const cast = () => [sprite('crew-1', 'staring-down'), sprite('crew-1', 'peek'), sprite('crew-1', 'flinching')];
    expect(spritesOf(byId(waryAsBuilt(p, { ...D, watchers: ['a1'] }, o({ drawn: story, cast, width })).params.actors, 'a1'))).toEqual([sprite('crew-1', 'peek')]);
    // None fits: the narrowest wary one (pointing, 0.625, before stepping back, 0.67).
    expect(spritesOf(byId(waryAsBuilt(p, { ...D, watchers: ['a1'] }, o({ drawn: story, width })).params.actors, 'a1'))).toEqual([sprite('crew-1', 'point')]);
    expect(spritesOf(byId(waryAsBuilt(p, { ...D, watchers: ['a1'] }, o({ drawn: story, cast: () => [sprite('crew-1', 'flinching')], width })).params.actors, 'a1'))).toEqual([sprite('crew-1', 'flinching')]);
  });

  it('none drawn as other than their base drawing: left calm, and said so', () => {
    const p = crew([{ atMs: 0, sprite: sprite('crew-1') }]);
    const r = waryAsBuilt(p, { ...D, watchers: ['a1'] }, o({ drawn: () => [sprite('crew-1', 'peering'), sprite('crew-1', 'eyebrows-up')] }));
    expect(r.params).toBe(p);
    expect(r.wary).toEqual([]);
    expect(r.notes).toEqual([`actor "a1" (crew-1) ${DANGER_LEFT_NOTE} decoy-plastic-box: no wary drawing that shows it (DANGER-2)`]);
  });

  it('the count sees a pose drawn as the base drawing as calm; unmeasured, by its name only', () => {
    // Drawn 0.2 tall, 0.35 of the frame from the boxes: clear of them (0.3 here), so only calm counts.
    const far = (poses: StageActor['poses']) => scene([actor('a1', 'crew-1', 0.8, { poses, height: 0.2 }), actor('a2', 'officer', 0.6, { height: 0.2 })], [prop('p1', BOMB, 0.45, 1000)]);
    const built = (pose: string) => [{ id: 'SH005', template: 'stage', startMs: 0, endMs: MS, params: far([{ atMs: 0, sprite: sprite('crew-1', pose) }]) }];
    const d = new Map([['SH005', { ...D, watchers: ['a1'] }]]);
    expect(dangersLeft(built('peering'), d, apart).map((f) => f.detail)).toEqual(['SH005: crew-1 is calm beside decoy-plastic-box']);
    expect(dangersLeft(built('peering'), d)).toEqual([]);
    expect(dangersLeft(built('point'), d, apart)).toEqual([]);
  });
});

describe('DANGER-2: the scene builder', () => {
  const planned = (id: string, i: number, p: RenderStageParams, o: Partial<PlannedScene> = {}): PlannedScene => ({ id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [], ...o });
  // Drawn 0.2 tall: the crew 0.3 of the frame from the boxes is clear of them (KI-860: DANGER_CLEAR at the set's size).
  const people = () => [actor('a1', 'crew-1', 0.75, { height: 0.2, poses: [{ atMs: 0, sprite: sprite('crew-1', 'peering') }] }), actor('a2', 'officer', 0.3, { height: 0.2 })];
  /** The boxes set down in SH001; SH002 is staged without them, the officer handling them by the subject they play. */
  const story = (handlers?: string[], watchers = ['a1']) => [planned('SH001', 0, scene(people(), [prop('p1', BOMB, 0.45)]), { danger: { ...D, watchers } }), planned('SH002', 1, scene(people(), []), handlers ? { handlers } : {})];
  const build = (shots: PlannedScene[], o: Partial<Parameters<typeof buildScenes>[0]> = {}) =>
    buildScenes({ planned: shots, has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'cartoon', spriteAspect: () => 0.5, places: { rooms: new Map(), vehicles: new Map() }, poseApart: apart, ...o });
  const actorsOf = (built: ReturnType<typeof build>, i: number) => (built.final[i]!.params as RenderStageParams).actors;

  it('the boxes carried on into the next shot make the crew there wary as drawn, and the count sees it', () => {
    const built = build(story(['officer']), { drawings: drawingsOf([sprite('crew-1', 'peering'), sprite('crew-1', 'point')]) });
    const two = actorsOf(built, 1);
    expect((built.final[1]!.params as RenderStageParams).props.map((p) => p.sprite)).toContain(BOMB);
    expect(new Set(byId(two, 'a1').poses.map((p) => p.sprite))).toEqual(new Set([sprite('crew-1', 'point')]));
    // The officer plays the bomb technicians: never made wary of, nor kept back from, the boxes.
    expect(byId(two, 'a2').poses.map((p) => p.sprite)).toEqual([sprite('officer')]);
    expect(built.dangers?.get('SH002')).toMatchObject({ keys: ['decoy-plastic-box'], watchers: ['a1'] });
    expect(built.dangers?.get('SH002')!.wary).toBeGreaterThanOrEqual(1);
    expect(dangersLeft(built.final, built.dangers!, apart)).toEqual([]);
  });

  it('without the plan naming them handlers, the officer beside the boxes is a watcher too', () => {
    const built = build(story(undefined, ['a1', 'a2']), { drawings: drawingsOf([sprite('crew-1', 'point')]) });
    expect(built.dangers?.get('SH002')?.watchers).toEqual(expect.arrayContaining(['a1', 'a2']));
    // On stage with the boxes the plan staged and not kept back from them there: the plan's handler, in every shot.
    expect(build(story()).dangers?.get('SH002')?.watchers).toEqual(['a1']);
  });

  it("without the drawings measured, a pose is what its name says: the crew 'peering' stay so", () => {
    const built = build(story(['officer']), { poseApart: undefined });
    expect(byId(actorsOf(built, 1), 'a1').poses.map((p) => p.sprite)).toEqual([sprite('crew-1', 'peering')]);
  });
});

describe('DANGER-2: who plays the bomb technicians handles the bombs, whatever drawing plays them', () => {
  const shot = (key: string): ShotInput => ({
    key,
    sectionKey: 'SC01',
    startMs: 0,
    endMs: 4000,
    treatment: 'CINEMATIC_RECONSTRUCTION',
    infoClass: 'RECONSTRUCTION',
    spec: {
      purpose: 'p',
      description: 'The bomb technicians check the boxes while the crews wait (test).',
      composition: 'c',
      shotType: 'WIDE',
      camera: { angle: 'eye level', lens: null },
      movement: { motion: null, intensity: 'LOW', note: '' },
      environment: { subjectKey: null, description: 'A police helicopter hangar' },
      objects: [],
      lighting: 'day',
      mood: 'm',
      transitionIn: 'CUT',
      transitionOut: 'CUT',
      continuity: { subjectKeys: [], notes: [] },
      mustShow: [],
      mustAvoid: [],
      specifics: [],
      overlays: [],
      uncertaintyDevice: 'NONE',
      dataSpec: null,
      depiction: 'RECONSTRUCTED',
      styleOverrides: {},
      notes: [],
    },
    subjects: [
      { subjectKey: 'S-CREWS', detail: { role: 'PRIMARY', action: 'waits', interactions: [], likeness: 'PERIOD_GENERIC', speaks: null } },
      { subjectKey: 'S-TECHS', detail: { role: 'PRIMARY', action: 'checks the boxes', interactions: [], likeness: 'PERIOD_GENERIC', speaks: null } },
    ],
    beatFunctions: [],
    beatTitle: null,
    sourcedImage: null,
  });
  const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
  const CREWS = subject('S-CREWS', { name: 'the helicopter crews', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
  const TECHS = subject('S-TECHS', { name: 'the bomb technicians', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
  // A subject whose description names the technicians it waits for is not one.
  const WAITERS = subject('S-CREWS', { name: 'the helicopter crews', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED', description: 'they wait for the bomb technicians' } as never);
  const words: StageWord[] = Array.from({ length: 4 }, (_, i) => ({ id: `w${i + 1}`, text: `word${i + 1}`, startMs: i * 1000 + 100, endMs: i * 1000 + 800 }));
  const person = (k: string, poses: string[] = []) => ({ key: k, name: k, description: `the library's ${k}`, basis: 'GENERIC' as const, nameLabel: false, poses });
  const library: CastIndex = {
    characters: [person('crew-1', ['peer']), person('task-force-officer', ['kneel'])],
    props: [{ key: 'decoy-plastic-box', name: 'Decoy box', description: 'a black plastic box with wires taped to it' }],
    sets: [{ key: 'hangar', name: 'Hangar', description: 'a police helicopter hangar' }],
  };
  type Actor = SceneOutput['actors'][number];
  const act = (id: string, character: string, x: number, subjectKey: string | null): Actor => ({ id, character, subjectKey, x, height: 0.6, flip: false, enter: { at: 'w1', from: 'none' }, exit: null, poses: [], talk: [], hops: [], sizeGate: null }) as unknown as Actor;
  type Prop = SceneOutput['props'][number];
  const box = (danger?: boolean): Prop => ({ id: 'box', prop: 'decoy-plastic-box', height: 0.1, keys: [{ at: 'w1', x: 0.3, y: 0.9, rotation: 0 }], arc: 0, landing: 'none', placement: 'rests', ...(danger === undefined ? {} : { danger }) });
  const sc = (props: Prop[]): SceneOutput => ({ shotKey: 'SH101', set: 'hangar', colour: null, actors: [act('a1', 'task-force-officer', 0.34, 'S-TECHS'), act('a2', 'crew-1', 0.4, 'S-CREWS')], props, pops: [], shapes: [], camera: [] });
  const ctx = { shots: [shot('SH101')], subjects: [CREWS, TECHS], words, cast: library, guide: sayWhat, plan: null };
  const none = () => checkNewCast({ characters: [], poses: [], props: [], sets: [] }, ctx as never, []);
  const stage = (props: Prop[], c = ctx) => {
    const r = stageFromChoreography(sc(props), shot('SH101'), c, none());
    if (!r.ok) throw new Error(r.reasons.join('; '));
    return r;
  };

  it('story 1: the task-force officer playing "the bomb technicians" is left by the boxes; the crew is kept back', () => {
    const r = stage([box(true)]);
    expect(r.handlers).toEqual(['task-force-officer']);
    expect(r.danger).toMatchObject({ watchers: ['a2'], moved: 1 });
    // The plan keeps them back at the staging's size (STAGING_CLEAR); the scene builder, further at the set's (KI-860).
    expect(r.params.actors.find((a) => a.id === 'a1')!.x).toBeLessThan(0.3 + STAGING_CLEAR);
    expect(r.params.actors.find((a) => a.id === 'a2')!.x).toBeGreaterThanOrEqual(0.3 + STAGING_CLEAR - 1e-9);
    expect(r.notes.some((n) => n.startsWith('actor "a1" (task-force-officer)'))).toBe(false);
  });

  it('named whether or not the plan staged a danger in the shot: the build needs them where the place carries one in', () => {
    expect(stage([]).handlers).toEqual(['task-force-officer']);
  });

  it('none by a description that names them, nor without staging rules', () => {
    expect(stage([box(true)], { ...ctx, subjects: [WAITERS] }).handlers).toBeUndefined();
    const plain = { ...ctx, guide: null };
    const r = stageFromChoreography(sc([box(true)]), shot('SH101'), plain as never, none());
    if (!r.ok) throw new Error(r.reasons.join('; '));
    expect(r.handlers).toBeUndefined();
  });
});
