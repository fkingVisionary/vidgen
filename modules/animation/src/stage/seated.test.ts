import { RenderStageParams, type StageActor } from '@docengine/core';
import { facingAt } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { sitsOnASeat } from '../cast/prompts.ts';
import { buildScenes } from './build.ts';
import { continuityFlags } from './continuity.ts';
import { LEAVE_AFTER_MS, LEAVE_MS, faceTheAction, keepPosing, leaveAfterCut, leaveBeforeCut } from './places.ts';
import type { PlannedScene } from './plan.ts';
import { seatedThrough, withSeats } from './seated.ts';
import { spritePath } from './types.ts';

/**
 * SYS-1g (KI-714): a person who sits in a place sits in one drawing there. Each pose is a drawing of its own, with its
 * own seat or none: story 1 rebuilt sat render 4's officer at a desk on a chair and then on nothing (SH008), its review
 * official stamped on a chair and then on air (SH023), and stood the court's man up and sat him down six times in one
 * shot (SH091), the chair coming and going with each change of pose.
 */

const OFFICE = 'cast/sets/set-simple-rkp-office-desk.png';
const COURT = 'cast/sets/set-simple-cartoon-courtroom-a-raised-bench.png';
const BASEMENT = 'cast/sets/set-g4s-depot-basement.png';
const OFFICER = 'rkp-officer-1';
const JUDGE = 'the-stockholm-district-court-2';
const STAFF = 'g4s-staff-member';
const pose = (who: string, key: string) => spritePath.pose(who, key);
/** The poses drawn sitting on a seat, as the job reads them from their words (sitsOnASeat). */
const SEATS = new Set([
  pose(OFFICER, 'seated-at-desk'),
  pose(OFFICER, 'seated-hand-on-paper'),
  pose(JUDGE, 'seated-at-bench'),
  pose(JUDGE, 'jolt-upright'),
  pose(JUDGE, 'sitting-upright'),
  pose(STAFF, 'seated-waiting'),
  pose(STAFF, 'seated-bent-forward'),
]);
const seated = (sprite: string) => SEATS.has(sprite);
const all = () => true;
const actor = (id: string, x: number, poses: [number, string][], o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: poses.map(([atMs, sprite]) => ({ atMs, sprite })),
  x,
  y: 0.9,
  height: 0.45,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});
const scene = (background: string, actors: StageActor[]) =>
  RenderStageParams.parse({ set: { background, colour: '#ffffff' }, actors, props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
const posesOf = (p: RenderStageParams | undefined, id: string) => p!.actors.find((a) => a.id === id)!.poses.map((x) => [x.atMs, x.sprite.split('/').pop()!.replace(/\.png$/, '')] as const);
const staged = (...ps: (RenderStageParams | null)[]) => ps.map((params) => (params ? { params, notes: [] as string[] } : null));
const MS = 4000;

describe("a pose's words sit the person on a seat", () => {
  it('on a chair, a stool or a bench, or at a desk; not on the floor, in a vehicle or at its controls, nor a thing sitting on a ledge', () => {
    for (const words of ['sitting on a plain wooden chair, bent forward, elbows on knees', 'seated on an office chair at her desk, both hands pressed to her cheeks', 'seated, jolting upright in surprise, shoulders raised', 'seated at desk', 'sitting behind a desk, head bent down', 'perched on a tall stool'])
      expect(sitsOnASeat(words), words).toBe(true);
    for (const words of [
      'sitting on the floor, chin propped in both hands',
      'seated at the wheel of a small white-and-blue cartoon patrol car drawn around him',
      'seated inside a small brick-red and cream helicopter seen side-on',
      'leaning forward as if seated, both hands gripping a control stick',
      'Beside the same blank flip board with a small tied sack of cash on a line sitting on its ledge; head tilted',
      'standing at a desk, stamping a form',
      'kneeling on one knee, one arm reaching forward',
    ])
      expect(sitsOnASeat(words), words).toBe(false);
  });
});

describe('a person who sits in a place sits in one drawing there (SYS-1g)', () => {
  it("render 4's officer (SH008): mostly standing, the one seated pose stands in the drawing before it", () => {
    const p = scene(OFFICE, [actor('a1', 0.5, [[0, pose(OFFICER, 'base')], [1000, pose(OFFICER, 'seated-at-desk')], [2000, pose(OFFICER, 'holding-paper')], [3000, pose(OFFICER, 'reading-paper')]])]);
    const [r] = seatedThrough(staged(p), [MS], [false], { seated, has: all });
    expect(posesOf(r?.params, 'a1')).toEqual([
      [0, 'base'],
      [2000, 'holding-paper'],
      [3000, 'reading-paper'],
    ]);
    expect(r!.notes).toEqual(['1 person(s) who mostly stand in this place stand in it throughout: their seated poses drawn standing (SYS-1g)']);
  });

  it("the court's man (SH090, SH091): seated most of his visit, he sits in one drawing through both shots, popping on and off, turning no more", () => {
    const one = scene(COURT, [actor('j1', 0.6, [[0, pose(JUDGE, 'seated-at-bench')], [2000, pose(JUDGE, 'jolt-upright')]], { enter: { atMs: 300, from: 'left' } })]);
    const two = scene(COURT, [
      actor('j1', 0.6, [[0, pose(JUDGE, 'seated-at-bench')], [500, pose(JUDGE, 'pointing')], [1000, pose(JUDGE, 'sitting-upright')]], { turns: [800], exit: { atMs: 3500, to: 'right' }, hops: [1200], talk: [[1000, 2000]] }),
    ]);
    const [a, b] = seatedThrough(staged(one, two), [MS, MS], [false, false], { seated, has: all });
    // Shown longest of his seated drawings: sitting upright (2500 ms), over the bench's (2200 ms) and the jolt's (2000 ms).
    expect(posesOf(a?.params, 'j1')).toEqual([[0, 'sitting-upright']]);
    expect(posesOf(b?.params, 'j1')).toEqual([[0, 'sitting-upright']]);
    expect(a!.params.actors[0]!.enter).toEqual({ atMs: 300, from: 'none' });
    const j = b!.params.actors[0]!;
    expect(j.exit).toEqual({ atMs: 3500, to: 'none' });
    expect(j.turns).toBeUndefined();
    expect(j.hops).toEqual([1200]);
    expect(j.talk).toEqual([[1000, 2000]]);
    expect(a!.notes).toEqual(['1 person(s) seated in this place sit in one drawing all through their time in it (1 popping on or off where they sit, not walking) (SYS-1g)']);
  });

  it('coming back to a place after a cutaway, they sit in the drawing they sat in there before', () => {
    const before = scene(OFFICE, [actor('a1', 0.5, [[0, pose(OFFICER, 'seated-at-desk')]])]);
    const after = scene(OFFICE, [actor('a1', 0.5, [[0, pose(OFFICER, 'seated-hand-on-paper')]])]);
    const elsewhere = scene(COURT, [actor('j1', 0.5, [[0, pose(JUDGE, 'base')]])]);
    const r = seatedThrough(staged(before, elsewhere, after), [MS, MS, MS], [false, false, false], { seated, has: all });
    expect(posesOf(r[2]?.params, 'a1')).toEqual([[0, 'seated-at-desk']]);
    // Another scene between (a map, a title) ends the visit too.
    const r2 = seatedThrough(staged(before, null, after), [MS, 0, MS], [false, false, false], { seated, has: all });
    expect(posesOf(r2[2]?.params, 'a1')).toEqual([[0, 'seated-at-desk']]);
  });

  it('a move in time within the place (a dip) starts a new visit: standing before it, seated after it', () => {
    const one = scene(OFFICE, [actor('a1', 0.5, [[0, pose(OFFICER, 'base')], [3000, pose(OFFICER, 'seated-at-desk')]])]);
    const two = scene(OFFICE, [actor('a1', 0.5, [[0, pose(OFFICER, 'seated-hand-on-paper')], [3500, pose(OFFICER, 'base')]])]);
    const dipped = seatedThrough(staged(one, two), [MS, MS], [false, true], { seated, has: all });
    expect(posesOf(dipped[0]?.params, 'a1')).toEqual([[0, 'base']]);
    expect(posesOf(dipped[1]?.params, 'a1')).toEqual([[0, 'seated-hand-on-paper']]);
    // Joined by a straight cut, the visit is seated for longer (4500 ms of 8000): seated in both, in the longer drawing.
    const cut = seatedThrough(staged(one, two), [MS, MS], [false, false], { seated, has: all });
    expect(posesOf(cut[0]?.params, 'a1')).toEqual([[0, 'seated-hand-on-paper']]);
    expect(posesOf(cut[1]?.params, 'a1')).toEqual([[0, 'seated-hand-on-paper']]);
  });

  it('copies of one drawing are each apart, told apart by where they stand: the depot staff in the basement', () => {
    const one = scene(BASEMENT, [actor('s1', 0.3, [[0, pose(STAFF, 'seated-waiting')]]), actor('s2', 0.7, [[0, pose(STAFF, 'base')], [3000, pose(STAFF, 'seated-bent-forward')]])]);
    const two = scene(BASEMENT, [actor('s1', 0.32, [[0, pose(STAFF, 'seated-bent-forward')]]), actor('s2', 0.68, [[0, pose(STAFF, 'watching-quietly')]])]);
    const [a, b] = seatedThrough(staged(one, two), [MS, MS], [false, false], { seated, has: all });
    expect(posesOf(a?.params, 's1')).toEqual([[0, 'seated-waiting']]);
    expect(posesOf(b?.params, 's1')).toEqual([[0, 'seated-waiting']]);
    expect(posesOf(a?.params, 's2')).toEqual([[0, 'base']]);
    expect(posesOf(b?.params, 's2')).toEqual([[0, 'watching-quietly']]);
  });
  it('two copies seated mostly in one drawing do not sit side by side as twins: the one seated longer keeps it, the other another', () => {
    const one = scene(BASEMENT, [
      actor('s1', 0.3, [[0, pose(STAFF, 'seated-waiting')]]),
      actor('s2', 0.7, [[0, pose(STAFF, 'seated-waiting')], [3000, pose(STAFF, 'seated-bent-forward')]]),
    ]);
    const [a] = seatedThrough(staged(one), [MS], [false], { seated, has: all });
    expect(posesOf(a?.params, 's1')).toEqual([[0, 'seated-waiting']]);
    expect(posesOf(a?.params, 's2')).toEqual([[0, 'seated-bent-forward']]);
    // A copy with no other seated drawing of its own takes one another copy of them sat in during the visit, and none
    // takes a drawing from a copy that sits in it longest: three copies with two drawings seat one pair of twins.
    const two = scene(BASEMENT, [
      actor('s1', 0.2, [[0, pose(STAFF, 'seated-waiting')]]),
      actor('s2', 0.4, [[0, pose(STAFF, 'seated-waiting')]]),
      actor('s3', 0.6, [[0, pose(STAFF, 'seated-bent-forward')]]),
      actor('s4', 0.8, [[0, pose(STAFF, 'seated-waiting')], [1000, pose(STAFF, 'seated-glance-up')], [1200, pose(STAFF, 'seated-waiting')]]),
    ]);
    const [b] = seatedThrough(staged(two), [MS], [false], { seated: (x) => seated(x) || x === pose(STAFF, 'seated-glance-up'), has: all });
    expect(['s1', 's2', 's3', 's4'].map((id) => posesOf(b?.params, id)[0]![1])).toEqual(['seated-waiting', 'seated-waiting', 'seated-bent-forward', 'seated-glance-up']);
  });

  it('one mostly standing with no drawing to stand in keeps the seated pose, and a note says so', () => {
    const p = scene(OFFICE, [actor('a1', 0.5, [[0, pose(OFFICER, 'seated-at-desk')], [1000, pose(OFFICER, 'frozen-mid-step')]])]);
    const [r] = seatedThrough(staged(p), [MS], [false], { seated, has: (path) => !path.endsWith('/base.png') });
    expect(posesOf(r?.params, 'a1')).toEqual([
      [0, 'seated-at-desk'],
      [1000, 'frozen-mid-step'],
    ]);
    expect(r!.notes).toEqual(['1 person(s) who mostly stand in this place keep a seated pose: they have no drawing to stand in']);
  });

  it('nothing changes where no one sits', () => {
    const p = scene(OFFICE, [actor('a1', 0.5, [[0, pose(OFFICER, 'base')], [1000, pose(OFFICER, 'holding-paper')]], { enter: { atMs: 0, from: 'left' } })]);
    const [r] = seatedThrough(staged(p), [MS], [false], { seated, has: all });
    expect(r!.params).toBe(p);
    expect(r!.notes).toEqual([]);
  });
});

describe('a seated person pops away rather than standing up (SYS-1g)', () => {
  const next = scene(OFFICE, [actor('n1', 0.2, [[0, pose('task-force-officer', 'base')]])]);

  it('before the cut: the next shot of the place opens without them', () => {
    const p = scene(OFFICE, [actor('a1', 0.6, [[0, pose(OFFICER, 'seated-at-desk')]])]);
    const r = leaveBeforeCut(p, MS, next, { has: all, seated });
    expect(r.params.actors[0]!.exit).toEqual({ atMs: MS - LEAVE_MS, to: 'none' });
    expect(posesOf(r.params, 'a1')).toEqual([[0, 'seated-at-desk']]);
    expect(r.notes).toEqual(['1 person(s) seated pop away where they sit before the cut: the next shot of this place opens without them (SYS-1g)']);
    // Without the seats known, as before: they stand up and walk off.
    const before = leaveBeforeCut(p, MS, next, { has: all });
    expect(before.params.actors[0]!.exit!.to).not.toBe('none');
    expect(posesOf(before.params, 'a1').at(-1)).toEqual([MS - LEAVE_MS, 'base']);
  });

  it('after the cut: one left with no time to go before it pops away just after it, in the drawing they sat in', () => {
    const last = scene(OFFICE, [actor('a1', 0.6, [[0, pose(OFFICER, 'seated-at-desk')]], { enter: { atMs: 0, from: 'here' }, hops: [MS - 300] })]);
    const p = scene(OFFICE, [actor('n1', 0.2, [[0, pose('task-force-officer', 'base')]], { enter: { atMs: 0, from: 'here' } })]);
    const r = leaveAfterCut(p, MS, { params: last, sceneMs: MS }, { has: all, motion: 'cartoon', seated });
    const gone = r.params.actors.find((a) => a.id === 'a1-out')!;
    expect(gone.exit!.to).toBe('none');
    expect(gone.exit!.atMs).toBeLessThanOrEqual(LEAVE_AFTER_MS);
    expect(posesOf(r.params, 'a1-out')).toEqual([[0, 'seated-at-desk']]);
    expect(gone.turns ?? []).toEqual([]);
  });
});

describe('a seated person keeps their chair at a cut and turns no more (SYS-1g)', () => {
  it('already here at the cut, they sit on in the drawing they sat in, not another seated one', () => {
    const p = scene(COURT, [actor('j1', 0.6, [[0, pose(JUDGE, 'sitting-upright')]], { enter: { atMs: 0, from: 'here' } })]);
    const before = new Map([[JUDGE, [{ x: 0.6, sprite: pose(JUDGE, 'seated-at-bench') }]]]);
    expect(posesOf(keepPosing(p, new Set(['j1']), before, seated).params, 'j1')).toEqual([[0, 'seated-at-bench']]);
    // Without the seats known, as before (KI-762): the pose they had, then this shot's a snap after the cut.
    expect(posesOf(keepPosing(p, new Set(['j1']), before).params, 'j1')).toHaveLength(2);
  });

  it('seated then and standing now (they stood up while the story was away): this shot opens on its own pose', () => {
    const p = scene(OFFICE, [actor('a1', 0.5, [[0, pose(OFFICER, 'base')], [2000, pose(OFFICER, 'holding-paper')]], { enter: { atMs: 0, from: 'here' } })]);
    const before = new Map([[OFFICER, [{ x: 0.5, sprite: pose(OFFICER, 'seated-at-desk') }]]]);
    expect(posesOf(keepPosing(p, new Set(['a1']), before, seated).params, 'a1')).toEqual([
      [0, 'base'],
      [2000, 'holding-paper'],
    ]);
  });

  it('already here at the cut, facing away from the group, they do not turn to it', () => {
    const sitter = actor('j1', 0.3, [[0, pose(JUDGE, 'seated-at-bench')]], { enter: { atMs: 0, from: 'here' }, flip: true });
    const stander = actor('c1', 0.3, [[0, pose('court-clerk', 'base')]], { enter: { atMs: 0, from: 'here' }, flip: true });
    const other = actor('p1', 0.8, [[0, pose('prosecutor', 'base')]]);
    const turned = (who: StageActor) => faceTheAction(scene(COURT, [who, other]), MS, new Set([who.id]), seated).params.actors[0]!;
    expect(turned(sitter).turns ?? []).toEqual([]);
    expect(facingAt(turned(sitter), MS)).toBe(true);
    expect(turned(stander).turns?.length).toBe(1);
  });
});

describe('the continuity check (SYS-1g)', () => {
  const at = (id: string, startMs: number, params: RenderStageParams, transitionIn?: 'dip') => ({ id, startMs, endMs: startMs + MS, template: 'stage' as const, params, ...(transitionIn ? { transitionIn } : {}) });
  const sat = scene(OFFICE, [actor('a1', 0.5, [[0, pose(OFFICER, 'seated-at-desk')]])]);
  const standing = scene(OFFICE, [actor('a1', 0.5, [[0, pose(OFFICER, 'base')]], { enter: { atMs: 0, from: 'here' } })]);
  const away = scene(COURT, [actor('j1', 0.5, [[0, pose(JUDGE, 'base')]])]);

  it('after a cutaway, someone who stood up meanwhile is not a change of pose at the cut', () => {
    const scenes = [at('S1', 0, sat), at('S2', MS, away), at('S3', 2 * MS, standing)];
    expect(continuityFlags(scenes, undefined, seated).filter((f) => f.kind === 'POSE')).toEqual([]);
    expect(continuityFlags(scenes).filter((f) => f.kind === 'POSE')).toHaveLength(1);
  });

  it('at a straight cut it is', () => {
    const scenes = [at('S1', 0, sat), at('S2', MS, standing)];
    expect(continuityFlags(scenes, undefined, seated).filter((f) => f.kind === 'POSE')).toHaveLength(1);
  });
});

describe('through the build (SYS-1g)', () => {
  const planned = (id: string, startMs: number, params: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const one = scene(OFFICE, [actor('a1', 0.5, [[0, pose(OFFICER, 'base')], [1500, pose(OFFICER, 'seated-at-desk')]])]);
  const two = scene(OFFICE, [actor('a1', 0.5, [[0, pose(OFFICER, 'seated-hand-on-paper')], [3000, pose(OFFICER, 'base')]])]);
  const run = (withSeats: boolean) =>
    buildScenes({
      planned: [planned('SH011', 0, one), planned('SH012', MS, two)],
      has: all,
      anchorPath: null,
      ambient: new Map(),
      surfaces: new Map(),
      maxHold: 60_000,
      motion: 'cartoon',
      spriteAspect: () => 0.5,
      places: { rooms: new Map(), vehicles: new Map() },
      ...(withSeats ? { seated } : {}),
    });
  const sprites = (built: ReturnType<typeof run>) => built.final.flatMap((x) => (x.params as RenderStageParams).actors.filter((a) => a.id === 'a1').flatMap((a) => a.poses.map((q) => q.sprite.split('/').pop())));

  it('seated for most of the visit (5500 ms of 8000), the officer sits in one drawing in both shots, the one shown longest', () => {
    expect(new Set(sprites(run(true)))).toEqual(new Set(['seated-hand-on-paper.png']));
  });

  it('without the seats known, as before: standing and sitting in turn', () => {
    expect(new Set(sprites(run(false)))).toEqual(new Set(['base.png', 'seated-at-desk.png', 'seated-hand-on-paper.png']));
  });
});

describe('the renderer is told which drawings sit on a seat (KI-983)', () => {
  const sits = actor('a1', 0.5, [[0, pose(OFFICER, 'seated-at-desk')], [2000, pose(OFFICER, 'base')]], { hops: [500], talk: [[400, 1500]] });
  const stands = actor('a2', 0.8, [[0, pose(JUDGE, 'base')]]);
  const marks = (p: RenderStageParams) => p.actors.map((a) => a.poses.map((x) => x.seated));

  it('marks each pose drawn on a seat, and no other; the hops and the lines stay as they were (the sounds are laid on them)', () => {
    const p = scene(OFFICE, [sits, stands]);
    const r = withSeats(p, seated);
    expect(marks(r)).toEqual([[true, undefined], [undefined]]);
    expect([r.actors[0]!.hops, r.actors[0]!.talk, r.actors[1]]).toEqual([[500], [[400, 1500]], p.actors[1]]);
    expect(RenderStageParams.parse(r)).toEqual(r);
    // Marked already, or no one seated: the same scene.
    expect(withSeats(r, seated)).toBe(r);
    const none = scene(OFFICE, [stands]);
    expect(withSeats(none, seated)).toBe(none);
    // A mark its drawing does not have (a pose changed since) goes.
    expect(marks(withSeats(r, () => false))).toEqual([[undefined, undefined], [undefined]]);
  });

  it('in the scene builder: marked where it knows the seats, and nowhere else', () => {
    const planned: PlannedScene = { id: 'SH001', shotKey: 'SH001', startMs: 0, endMs: MS, template: 'stage', params: scene(OFFICE, [actor('a1', 0.5, [[0, pose(OFFICER, 'seated-at-desk')]]), stands]), source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] };
    const build = (o: { seated?: (sprite: string) => boolean }) =>
      buildScenes({ planned: [planned], has: all, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'cartoon', places: { rooms: new Map(), vehicles: new Map() }, ...o }).final[0]!.params as RenderStageParams;
    const known = build({ seated });
    for (const a of known.actors) for (const x of a.poses) expect(x.seated, x.sprite).toBe(seated(x.sprite) ? true : undefined);
    expect(known.actors.some((a) => a.poses.some((x) => x.seated))).toBe(true);
    expect(build({}).actors.flatMap((a) => a.poses.map((x) => x.seated))).not.toContain(true);
  });
});
