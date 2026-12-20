import { RenderStageParams, type StageActor, type StageProp } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { continuityFlags, type ContinuityScene } from './continuity.ts';
import type { PlannedScene } from './plan.ts';
import { POSE_PACE, posesAtCuts, posesHeld, reframedAtCut, sameHands, type PacedScene } from './pose-pace.ts';

/**
 * HOLD-1 (KI-883): poses at a viewer's pace. The owner saw story 1's seventh render's people "randomly flicker": at a
 * cut within one place that also reframed someone, they took the shot's own pose 0.4 s after the cut (two changes, the
 * new framing and then the new pose: SH026's crews, SH044's analyst, SH059's staffer), and within a shot a pose could
 * show for under half a second between two others (SH003's crouch placing the boxes, SH065's look up).
 */

const HANGAR = 'cast/sets/set-myttinge-police-helicopter-hangar.png';
const OFFICE = 'cast/sets/set-office.png';
const BOXES = 'cast/props/decoy-plastic-box.png';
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
const posed = (who: string, ...poses: [number, string][]) => poses.map(([atMs, pose]) => ({ atMs, sprite: sprite(who, pose) }));
const prop = (id: string, what: string, x: number, atMs = 0, o: Partial<StageProp> = {}): StageProp => ({ id, sprite: what, height: 0.1, keys: [{ atMs, x, y: 0.9, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests', ...o });
const scene = (actors: StageActor[], o: Partial<RenderStageParams> & { zoom?: number; camX?: number } = {}) => {
  const { zoom = 1, camX = 0, ...rest } = o;
  return RenderStageParams.parse({ set: { background: HANGAR, colour: '#ffffff' }, actors, props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom, x: camX, y: 0, ease: 'smooth' }] }, effects: [], ...rest });
};
const MS = 4000;
const shot = (p: RenderStageParams, i: number, o: Partial<PacedScene> = {}): PacedScene => ({ template: 'stage', params: p, startMs: i * MS, endMs: (i + 1) * MS, ...o });
const kept = (_i: number, _b: RenderStageParams, a: RenderStageParams) => a;
const head = () => 0;
const poses = (p: RenderStageParams, n = 0) => p.actors[n]!.poses.map((x) => [x.atMs, x.sprite.split('/').pop()!.replace('.png', '')]);

describe('whether a cut reframes someone', () => {
  const at = { x: 0.5, y: 0.5 };
  const cam = (zoom: number, x = 0, y = 0) => ({ atMs: 0, zoom, x, y, ease: 'smooth' as const });
  it(`the new camera shows their head ${POSE_PACE.move} of the frame or more from where the last did, or them ${POSE_PACE.size} larger or smaller`, () => {
    expect(reframedAtCut(cam(1), cam(1), at)).toBe(false);
    // The camera moving 3% of the frame: carries on; 5%: reframes.
    expect(reframedAtCut(cam(1), cam(1, 0.03), at)).toBe(false);
    expect(reframedAtCut(cam(1), cam(1, 0.05), at)).toBe(true);
    // A cut in on them where they stand at the middle of the frame: 10% larger carries on, 15% reframes.
    expect(reframedAtCut(cam(1), cam(1.1), at)).toBe(false);
    expect(reframedAtCut(cam(1), cam(1.15), at)).toBe(true);
    expect(reframedAtCut(cam(1.15), cam(1), at)).toBe(true);
    // A 10% cut in on someone off to the side moves their head on screen: reframes.
    expect(reframedAtCut(cam(1), cam(1.1), { x: 0.9, y: 0.5 })).toBe(true);
  });
});

describe('a change of pose at a cut that reframes them is put on the cut (posesAtCuts)', () => {
  // KI-762 brings whoever is here on in the pose they were last seen in, and the shot's own pose a snap later.
  const before = scene([actor('c1', 'crew', 0.5, { poses: posed('crew', [0, 'waving-down']) })]);
  const after = (o: Partial<RenderStageParams> & { zoom?: number; camX?: number } = {}, own = 400, pose = 'pushing-door') =>
    scene([actor('c1', 'crew', 0.5, { poses: posed('crew', [0, 'waving-down'], [own, pose], [2000, 'step-back']) })], o);

  it('a cut in on them: they take the shot\'s pose with the new framing, at the cut', () => {
    const r = posesAtCuts([shot(before, 0), shot(after({ zoom: 1.3 }), 1)], { headAt: head, ok: kept });
    expect([...r.keys()]).toEqual([1]);
    expect(poses(r.get(1)!.params)).toEqual([
      [0, 'pushing-door'],
      [2000, 'step-back'],
    ]);
    expect(r.get(1)!.notes).toEqual(["1 person(s) take this shot's pose at the cut, which reframes them: a change of pose a moment after it read as a flicker (HOLD-1, KI-883)"]);
    expect(RenderStageParams.safeParse(r.get(1)!.params).success).toBe(true);
  });

  it('not where the framing carries on across the cut: the pose they had carries on too', () => {
    expect(posesAtCuts([shot(before, 0), shot(after(), 1)], { headAt: head, ok: kept }).size).toBe(0);
  });

  it(`not after a fade or a dip, nor at a cut to another place, nor where the shot's own pose comes more than ${POSE_PACE.seenMs} ms in`, () => {
    const none = (...s: PacedScene[]) => posesAtCuts(s, { headAt: head, ok: kept }).size;
    expect(none(shot(before, 0), shot(after({ zoom: 1.3 }), 1, { transitionIn: 'fade' }))).toBe(0);
    expect(none(shot(before, 0), shot(after({ zoom: 1.3, set: { background: OFFICE, colour: '#ffffff' } }), 1))).toBe(0);
    expect(none(shot(before, 0), shot(after({ zoom: 1.3 }, POSE_PACE.seenMs + 100), 1))).toBe(0);
    // A straight cut named as one is a cut.
    expect(none(shot(before, 0), shot(after({ zoom: 1.3 }), 1, { transitionIn: 'cut' }))).toBe(1);
  });

  it('not a walk, nor someone last seen in another pose, nor where the shot is worse in all else', () => {
    const none = (a: RenderStageParams, ok: (i: number, b: RenderStageParams, a: RenderStageParams) => RenderStageParams | null = kept) => posesAtCuts([shot(before, 0), shot(a, 1)], { headAt: head, ok }).size;
    expect(none(after({ zoom: 1.3 }, 400, 'walking'))).toBe(0);
    const other = scene([actor('c1', 'crew', 0.5, { poses: posed('crew', [0, 'looking-up'], [400, 'pushing-door']) })], { zoom: 1.3 });
    expect(none(other)).toBe(0);
    expect(none(after({ zoom: 1.3 }), () => null)).toBe(0);
  });
});

describe('a pose shown too briefly to read is held, or left out (posesHeld)', () => {
  const ok = (_b: RenderStageParams, a: RenderStageParams) => a;
  const one = (...p: [number, string][]) => scene([actor('m1', 'masked-man', 0.5, { poses: posed('masked-man', ...p) })]);

  it(`held ${POSE_PACE.seenMs} ms, the next change put back, where the pose after it still shows as long`, () => {
    // Story 1's SH003: carrying the boxes, a crouch placing them shown 440 ms, then crouched back.
    const r = posesHeld(one([0, 'carrying-two-boxes'], [400, 'crouch-placing-boxes'], [840, 'crouch-back'], [3187, 'stride-away-left']), MS, ok);
    expect(poses(r.params)).toEqual([
      [0, 'carrying-two-boxes'],
      [400, 'crouch-placing-boxes'],
      [1200, 'crouch-back'],
      [3187, 'stride-away-left'],
    ]);
    expect(r.notes).toEqual([`1 pose(s) held ${POSE_PACE.seenMs} ms: shown for less between two others they read as a flicker (HOLD-1, KI-883)`]);
  });

  it('left out where there is no room to hold it: the one before shows until the one after', () => {
    // Story 1's SH037: a pose 440 ms at the top of the ladder in a 1.5 s shot.
    const r = posesHeld(one([0, 'glass-gives-way'], [400, 'ladder-top-hammer-shoulder'], [840, 'climbing-down']), 1545, ok);
    expect(poses(r.params)).toEqual([
      [0, 'glass-gives-way'],
      [840, 'climbing-down'],
    ]);
    expect(r.notes).toEqual([`1 pose(s) shown for under ${POSE_PACE.seenMs} ms between two others left out, with no room to hold them: they read as a flicker (HOLD-1, KI-883)`]);
    // Nor held where it would start their walk later.
    const walks = scene([actor('m1', 'masked-man', 0.5, { poses: posed('masked-man', [0, 'base'], [400, 'looking-around'], [840, 'ready-armed']), walk: { atMs: 1000, ms: 1000, from: 0.2 } })]);
    expect(poses(posesHeld(walks, MS, ok).params)).toEqual([
      [0, 'base'],
      [840, 'ready-armed'],
    ]);
  });

  it('a repeated action keeps its beat, a walk its steps; one shown long enough, or first or last, is left as it is', () => {
    const same = (p: RenderStageParams, ms = MS) => expect(posesHeld(p, ms, ok)).toEqual({ params: p, notes: [] });
    // SH036's hammer, swung and hit again.
    same(one([0, 'swing-hammer'], [300, 'hammer-hit'], [600, 'swing-hammer'], [900, 'hammer-hit']));
    // A flinch and back.
    same(one([0, 'base'], [400, 'flinching'], [800, 'base']));
    same(one([0, 'base'], [400, 'walking'], [700, 'ready-armed']));
    same(one([0, 'base'], [400, 'looking-around'], [400 + POSE_PACE.seenMs, 'ready-armed']));
    same(one([0, 'base'], [300, 'looking-around']));
  });

  it('never where the shot is worse in all else, or a thing is taken up or set down in other drawings', () => {
    const brief = one([0, 'carrying-two-boxes'], [400, 'crouch-placing-boxes'], [840, 'crouch-back']);
    expect(posesHeld(brief, MS, () => null)).toEqual({ params: brief, notes: [] });
    // The boxes set down as he goes from carrying them to crouched back: held, he would still carry them as they land;
    // left out, no one would set them down.
    const sets = scene([actor('m1', 'mechanic', 0.5, { poses: posed('mechanic', [0, 'base'], [400, 'carrying-two-boxes'], [840, 'crouch-back']) })], { props: [prop('p1', BOXES, 0.55, 840)] });
    expect(sameHands(sets, sets, MS)).toBe(true);
    expect(posesHeld(sets, MS, ok)).toEqual({ params: sets, notes: [] });
  });
});

describe('in the scene builder (KI-883)', () => {
  const planned = (id: string, startMs: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const build = (...shots: RenderStageParams[]) =>
    buildScenes({ planned: shots.map((p, i) => planned(`SH00${i + 1}`, i * MS, p)), has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', grounded: true, places: { rooms: new Map(), vehicles: new Map() } });
  const crew = (pose: string, o: Partial<StageActor> = {}) => actor('c1', 'crew', 0.5, { enter: { atMs: 0, from: 'none' }, poses: posed('crew', [0, pose]), ...o });

  it('a cut in on someone already here: their new pose comes with the new framing, not 400 ms after it', () => {
    const cutIn = build(scene([crew('waving-down')]), scene([crew('pushing-door')], { zoom: 1.3 }));
    const p = cutIn.final[1]!.params as RenderStageParams;
    expect(p.camera.keys[0]!.zoom).toBe(1.3);
    expect(poses(p)).toEqual([[0, 'pushing-door']]);
    expect(cutIn.reports[1]!.notes.join(' ')).toContain('(HOLD-1, KI-883)');
    // The framing carrying on: the pose they had carries on, the shot's own a snap later (KI-762).
    const same = build(scene([crew('waving-down')]), scene([crew('pushing-door')]));
    expect(poses(same.final[1]!.params as RenderStageParams)).toEqual([
      [0, 'waving-down'],
      [400, 'pushing-door'],
    ]);
    expect(same.reports[1]!.notes.join(' ')).not.toContain('KI-883');
  });

  it(`a pose shown under ${POSE_PACE.seenMs} ms between two others within a shot is held`, () => {
    const b = build(scene([crew('base', { poses: posed('crew', [0, 'base'], [1000, 'looking-up'], [1400, 'pushing-door']) })]));
    expect(poses(b.final[0]!.params as RenderStageParams)).toEqual([
      [0, 'base'],
      [1000, 'looking-up'],
      [1800, 'pushing-door'],
    ]);
    expect(b.reports[0]!.notes.join(' ')).toContain('1 pose(s) held 800 ms');
  });
});

describe('the continuity check (KI-883)', () => {
  const flags = (a: RenderStageParams, b: RenderStageParams) =>
    continuityFlags([
      { id: 'SH001', template: 'stage', startMs: 0, endMs: MS, params: a },
      { id: 'SH002', template: 'stage', startMs: MS, endMs: 2 * MS, params: b },
    ] satisfies ContinuityScene[]).filter((f) => f.kind === 'POSE');
  it('a change of pose at a cut that reframes them is one change with the new framing; at one that does not, a pop', () => {
    const a = scene([actor('c1', 'crew', 0.5, { poses: posed('crew', [0, 'waving-down']) })]);
    const b = (zoom: number) => scene([actor('c1', 'crew', 0.5, { poses: posed('crew', [0, 'pushing-door']) })], { zoom });
    expect(flags(a, b(1)).map((f) => f.detail)).toEqual(['POSE SH001→SH002 crew: waving-down → pushing-door at the cut']);
    expect(flags(a, b(1.3))).toEqual([]);
  });
});
