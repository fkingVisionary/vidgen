import { RenderStageParams, type StageActor, type StageCameraKey } from '@docengine/core';
import { facingAt, longestStillMs, poseIndexAt } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { continuityCheck, continuityFlags, popsIn, type ContinuityScene, type PopIn } from './continuity.ts';
import { ARRIVE_MS, AT_THE_CUT_MS, noPopIns } from './places.ts';
import type { PlannedScene } from './plan.ts';
import { headPlaceOf, withHeadsKept } from './pose-scale.ts';

/**
 * KI-827: no one pops up from nothing. Story 1 as the system staged it had 57 people grow in where they stood, 18 of
 * them 300 ms or more into their shot (an entrance the choreographer timed by a word, or a walk on the builder took for
 * passing someone), and its reviewers saw them appear from nowhere. The continuity check counts each (POP); the scene
 * builder has them there from the cut, or walk on by a side, where one holds.
 */

const HANGAR = 'cast/sets/set-myttinge-police-helicopter-hangar.png';
const BASE = 'cast/sets/set-task-force-base-at-sorentorp.png';
const MS = 4000;
const sprite = (who: string, pose = 'base') => `cast/characters/${who}/${pose}.png`;
/** Someone there from their shot's first frame, unless said otherwise. */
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
const camera = (zoom = 1, x = 0, y = 0): { keys: StageCameraKey[] } => ({ keys: [{ atMs: 0, zoom, x, y, ease: 'smooth' }] });
const scene = (actors: StageActor[], cam = camera(), background = HANGAR) =>
  RenderStageParams.parse({ set: { background, colour: '#ffffff' }, actors, props: [], pops: [], shapes: [], camera: cam, effects: [] });
const shot = (id: string, i: number, p: RenderStageParams, transitionIn?: string): ContinuityScene => ({ id, template: 'stage', startMs: i * MS, endMs: (i + 1) * MS, params: p, ...(transitionIn ? { transitionIn } : {}) });
const pop = (index: number, o: Partial<PopIn> = {}): PopIn => ({ index, early: false, newAtCut: false, returning: false, ...o });

describe('the continuity check: someone popping up from nothing in a shot (POP, KI-827)', () => {
  const one = (actors: StageActor[], cam?: { keys: StageCameraKey[] }) => [shot('SH001', 0, scene(actors, cam))];
  const cut = (a: StageActor[], b: StageActor[], camA = camera(), camB = camera(), transitionIn?: string) => [shot('SH001', 0, scene(a, camA)), shot('SH002', 1, scene(b, camB), transitionIn)];

  it('someone growing in where they stand, their head in the picture as they do, however soon after the cut', () => {
    const mid = one([actor('a1', 'officer', 0.3), pops('b1', 'mechanic', 0.7, 1500)]);
    expect(continuityFlags(mid)).toEqual([{ kind: 'POP', scene: 'SH001', from: 'SH001', cutaways: 0, who: 'mechanic', detail: 'POP SH001 mechanic (base): pops up from nothing 1500 ms into the shot' }]);
    expect([...popsIn(mid)]).toEqual([[0, [pop(1)]]]);
    // Within AT_THE_CUT_MS of the shot's start (an entrance timed by its first word): early. At its first frame they
    // grow in too.
    for (const [atMs, early] of [[0, true], [AT_THE_CUT_MS - 1, true], [AT_THE_CUT_MS, false]] as const) {
      const at = one([pops('b1', 'mechanic', 0.7, atMs)]);
      expect([popsIn(at).get(0), continuityFlags(at).map((f) => f.detail)]).toEqual([[pop(0, { early })], [`POP SH001 mechanic (base): pops up from nothing ${atMs} ms into the shot`]]);
    }
    // Each copy of them that pops up, once.
    expect(continuityFlags(one([pops('b1', 'mechanic', 0.3, 1000, { exit: { atMs: 2000, to: 'left' } }), pops('b2', 'mechanic', 0.7, 3000)])).map((f) => f.detail)).toEqual([
      'POP SH001 mechanic (base): pops up from nothing 1000 ms into the shot',
      'POP SH001 mechanic (base): pops up from nothing 3000 ms into the shot',
    ]);
  });

  it('not someone there from the first frame, walking on, on after the shot ends, out of the picture, or no person', () => {
    for (const b of [
      actor('b1', 'mechanic', 0.7),
      actor('b1', 'mechanic', 0.7, { enter: { atMs: 1500, from: 'left' } }),
      pops('b1', 'mechanic', 0.7, MS),
      pops('b1', 'mechanic', 0.7, 1500, { poses: [{ atMs: 0, sprite: 'cast/props/box.png' }] }),
    ]) {
      expect([continuityFlags(one([b])), popsIn(one([b])).size]).toEqual([[], 0]);
    }
    // Where their head is out of the camera's picture as they come on, no one is seen to pop up.
    const off = one([pops('b1', 'mechanic', 0.9, 1500)], camera(2, -0.25, 0.2));
    expect([continuityFlags(off).filter((f) => f.kind === 'POP'), popsIn(off).size]).toEqual([[], 0]);
  });

  it("at a cut within one place: one out and back is the APPEAR's, one standing there at the cut and back where they stand the VANISH's", () => {
    // Went off in the shot before and pops up again as this one opens: an APPEAR, not a POP.
    const gone = actor('a1', 'crew-1', 0.3, { exit: { atMs: 2000, to: 'left' } });
    const back = cut([gone], [pops('b1', 'crew-1', 0.3, 40)]);
    expect([continuityFlags(back).map((f) => f.kind), popsIn(back).size]).toEqual([['APPEAR'], 0]);
    // Standing there when the shot before ended, gone at the cut and back 1.5 s in: a VANISH, counted once. The builder
    // has them there from the cut first (returning).
    const stood = cut([actor('a1', 'crew-1', 0.3)], [pops('b1', 'crew-1', 0.3, 1500)]);
    expect(continuityFlags(stood).map((f) => f.detail)).toEqual(['VANISH SH001→SH002 crew-1 (base): gone at the cut, back at 1500 ms (none)']);
    expect(popsIn(stood).get(1)).toEqual([pop(0, { returning: true })]);
    // Standing out of the new shot's picture when it opens, they were not seen to go: they pop up in it.
    const aside = cut([actor('a1', 'crew-1', 0.9)], [pops('b1', 'crew-1', 0.3, 1500)], camera(), camera(2, -0.25, 0.2));
    expect([popsIn(aside).get(1), continuityFlags(aside).map((f) => f.kind)]).toEqual([[pop(0)], ['POP']]);
  });

  it('someone new to the place where the shot before showed it: there from the first frame, they would appear at the cut (newAtCut)', () => {
    const fresh = cut([actor('a1', 'crew-1', 0.3)], [actor('b1', 'crew-1', 0.3), pops('b2', 'mechanic', 0.7, 40)]);
    expect(popsIn(fresh).get(1)).toEqual([pop(1, { early: true, newAtCut: true })]);
    expect(continuityFlags(fresh).map((f) => f.detail)).toEqual(['POP SH002 mechanic (base): pops up from nothing 40 ms into the shot']);
    // Not where they stand was out of the last shot's picture, nor after a dip (a move in time), nor where the story
    // showed them elsewhere meanwhile (they may have come in), nor in a place's first shot.
    expect(popsIn(cut([actor('a1', 'crew-1', 0.3)], [actor('b1', 'crew-1', 0.3), pops('b2', 'mechanic', 0.9, 40)], camera(2, -0.25, 0.2))).get(1)).toEqual([pop(1, { early: true })]);
    expect(popsIn(cut([actor('a1', 'crew-1', 0.3)], [actor('b1', 'crew-1', 0.3), pops('b2', 'mechanic', 0.7, 40)], camera(), camera(), 'dip')).get(1)).toEqual([pop(1, { early: true })]);
    const between = [shot('SH001', 0, scene([actor('a1', 'crew-1', 0.3)])), shot('SH002', 1, scene([actor('c1', 'mechanic', 0.5)], camera(), BASE)), shot('SH003', 2, scene([actor('b1', 'crew-1', 0.3), pops('b2', 'mechanic', 0.7, 40)]))];
    expect(popsIn(between).get(2)).toEqual([pop(1, { early: true })]);
    // A copy of theirs there from the first frame for each one standing there at the cut: one more is new.
    const twice = cut([actor('a1', 'mechanic', 0.3)], [actor('b1', 'mechanic', 0.3), pops('b2', 'mechanic', 0.7, 40)]);
    expect(popsIn(twice).get(1)).toEqual([pop(1, { early: true, newAtCut: true })]);
  });

  it('counted with the rest: the check is information', () => {
    const check = continuityCheck(continuityFlags(one([pops('b1', 'mechanic', 0.7, 1500)])));
    expect(check).toEqual({ name: 'continuity', ok: false, detail: '1 fault(s) at cuts within one place and within shots (1 POP): POP SH001 mechanic (base): pops up from nothing 1500 ms into the shot' });
    expect(continuityCheck([]).detail).toContain('no one pops up from nothing');
  });
});

describe('no one pops up from nothing: there from the cut, or walking on (noPopIns, KI-827)', () => {
  const calm = { motion: 'calm' as const, aspect: () => 0.5 };
  type Opts = Partial<Parameters<typeof noPopIns>[3]>;
  const fix = (actors: StageActor[], found: PopIn[], o: Opts = {}, cam?: { keys: StageCameraKey[] }) => {
    const p = scene(actors, cam);
    return { p, ...noPopIns(p, MS, found, { ...calm, ...o }) };
  };
  const there = '1 person(s) there from the first frame rather than pop up from nothing where they stand (KI-827)';
  const on = '1 person(s) walk on rather than pop up from nothing where they stand (KI-827)';
  const still = (why: string) => `1 person(s) still pop up from nothing where they stand: ${why} (KI-827)`;
  const up = '1 person(s) walk on standing and kneel, crouch or lie as they arrive rather than pop up from nothing where they stand (KI-827)';
  const STUCK = 'seated, or low with no standing drawing to walk on in or no room to take the pose after, and being there from the first frame would have them appear at the cut or drawn twice';

  it('as the shot opens (early), they are there from its first frame, where they stand, as they come on', () => {
    const r = fix([actor('a1', 'officer', 0.3), pops('b1', 'mechanic', 0.7, 40)], [pop(1, { early: true })]);
    expect(r.params.actors[0]).toBe(r.p.actors[0]);
    expect(r.params.actors[1]).toEqual({ ...r.p.actors[1], enter: { atMs: 0, from: 'here' } });
    expect(r.notes).toEqual([there]);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
  });

  it('later, they walk on by the nearer side as the shot had them pop up, else the other; else they are there from the first frame', () => {
    const right = fix([actor('a1', 'officer', 0.3), pops('b1', 'mechanic', 0.7, 1500)], [pop(1)]);
    expect([right.params.actors[1]!.enter, right.notes]).toEqual([{ atMs: 1500, from: 'right' }, [on]]);
    expect(right.params.actors[1]!.x).toBe(0.7);
    expect(fix([actor('a1', 'officer', 0.7), pops('b1', 'mechanic', 0.3, 1500)], [pop(1)]).params.actors[1]!.enter).toEqual({ atMs: 1500, from: 'left' });
    // Someone standing between them and the nearer side: the other.
    expect(fix([pops('b1', 'mechanic', 0.6, 1500), actor('a2', 'crew-1', 0.85)], [pop(0)]).params.actors[0]!.enter).toEqual({ atMs: 1500, from: 'left' });
    // Both sides passing someone: there from the first frame.
    const boxed = [actor('a1', 'officer', 0.3), pops('b1', 'mechanic', 0.6, 1500), actor('a2', 'crew-1', 0.85)];
    const r = fix(boxed, [pop(1)]);
    expect([r.params.actors[1]!.enter, r.notes]).toEqual([{ atMs: 0, from: 'here' }, [there]]);
    // Early, with being there from the first frame not to be had (a copy of theirs goes off before they come on: they
    // would be drawn twice), they walk on.
    const twin = fix([actor('a1', 'mechanic', 0.3, { exit: { atMs: 20, to: 'none' } }), pops('b1', 'mechanic', 0.7, 40)], [pop(1, { early: true })]);
    expect([twin.params.actors[1]!.enter, twin.notes]).toEqual([{ atMs: 40, from: 'right' }, [on]]);
  });

  it('standing here when the place was last seen and back where they stand later (returning): there from the cut first', () => {
    const r = fix([pops('b1', 'mechanic', 0.7, 1500)], [pop(0, { returning: true })]);
    expect([r.params.actors[0]!.enter, r.notes]).toEqual([{ atMs: 0, from: 'here' }, [there]]);
  });

  it('never there from the first frame where they would appear at the cut (newAtCut): they still pop up where no way on holds, and it says why', () => {
    const boxed = [actor('a1', 'officer', 0.3), pops('b1', 'mechanic', 0.6, 1500), actor('a2', 'crew-1', 0.85)];
    const r = fix(boxed, [pop(1, { newAtCut: true })]);
    expect([r.params, r.notes]).toEqual([r.p, [still('no way on clear of the people here')]]);
    // A walk on is all that holds: they walk on, early or not.
    expect(fix([pops('b1', 'mechanic', 0.7, 40)], [pop(0, { early: true, newAtCut: true })]).params.actors[0]!.enter).toEqual({ atMs: 40, from: 'right' });
    // No room to walk on before a change of pose: why.
    const busy = pops('b1', 'mechanic', 0.7, 1500, { poses: [{ atMs: 0, sprite: sprite('mechanic') }, { atMs: 1500 + ARRIVE_MS - 100, sprite: sprite('mechanic', 'point') }] });
    expect(fix([busy], [pop(0, { newAtCut: true })]).notes).toEqual([still("no room to walk on before their next change of pose, turn or walk off, or the shot's end, nor to be there from the first frame")]);
    // Seated, kneeling or crouching, no one walks on so (one with a standing drawing to walk on in: below).
    const sat = pops('b1', 'mechanic', 0.7, 1500, { poses: [{ atMs: 0, sprite: sprite('mechanic', 'seated') }] });
    expect(fix([sat], [pop(0, { newAtCut: true })]).notes).toEqual([still(STUCK)]);
    expect(fix([sat], [pop(0)]).params.actors[0]!.enter).toEqual({ atMs: 0, from: 'here' });
    const told = fix([pops('b1', 'mechanic', 0.7, 1500)], [pop(0)], { seated: (s) => s.endsWith('/base.png') });
    expect([told.params.actors[0]!.enter, told.notes]).toEqual([{ atMs: 0, from: 'here' }, [there]]);
  });

  it('kneeling, crouching or lying with a standing drawing to walk on in: they walk on standing and take the pose as they arrive; never on a seat', () => {
    const stand = (s: string) => (s.startsWith('cast/characters/mechanic/') ? sprite('mechanic') : null);
    const kneel = (o: Partial<StageActor> = {}) => pops('b1', 'mechanic', 0.7, 1500, { poses: [{ atMs: 0, sprite: sprite('mechanic', 'kneeling'), scale: 0.6, dx: 0.05 }], ...o });
    const r = fix([actor('a1', 'officer', 0.3), kneel()], [pop(1, { newAtCut: true })], { stand });
    const c = r.params.actors[1]!;
    expect([c.enter, c.poses, r.notes]).toEqual([
      { atMs: 1500, from: 'right' },
      [
        { atMs: 0, sprite: sprite('mechanic') },
        { atMs: 1500 + ARRIVE_MS, sprite: sprite('mechanic', 'kneeling'), scale: 0.6, dx: 0.05 },
      ],
      [up],
    ]);
    expect(c.x).toBe(0.7);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    // Their later poses kept; drawn small (flinching) is low too.
    const later = kneel({ poses: [{ atMs: 0, sprite: sprite('mechanic', 'kneeling') }, { atMs: 3000, sprite: sprite('mechanic', 'point') }] });
    expect(fix([later], [pop(0, { newAtCut: true })], { stand }).params.actors[0]!.poses.map((x) => [x.atMs, x.sprite])).toEqual([
      [0, sprite('mechanic')],
      [1500 + ARRIVE_MS, sprite('mechanic', 'kneeling')],
      [3000, sprite('mechanic', 'point')],
    ]);
    const small = kneel({ poses: [{ atMs: 0, sprite: sprite('mechanic', 'flinching') }] });
    expect(fix([small], [pop(0, { newAtCut: true })], { stand, poseScale: (s) => (s.endsWith('/flinching.png') ? 0.7 : undefined) }).notes).toEqual([up]);
    // No standing drawing, or one that is the pose itself; on a seat (by its words or the run's); or no room to hold
    // the pose once they arrive: they still pop up, and why.
    for (const [b, o] of [
      [kneel(), {}],
      [kneel(), { stand: () => sprite('mechanic', 'kneeling') }],
      [kneel({ poses: [{ atMs: 0, sprite: sprite('mechanic', 'sitting-on-crate') }] }), { stand }],
      [kneel(), { stand, seated: (s: string) => s.endsWith('/kneeling.png') }],
      [kneel({ poses: [{ atMs: 0, sprite: sprite('mechanic', 'kneeling') }, { atMs: 1500 + ARRIVE_MS + 10, sprite: sprite('mechanic', 'point') }] }), { stand }],
    ] as [StageActor, Opts][]) {
      const stuck = fix([b], [pop(0, { newAtCut: true })], o);
      expect([stuck.params, stuck.notes]).toEqual([stuck.p, [still(STUCK)]]);
    }
    // Where being there from the first frame holds, as the shot opens, there it is.
    expect(fix([kneel({ enter: { atMs: 40, from: 'none' } })], [pop(0, { early: true })], { stand }).params.actors[0]!.enter).toEqual({ atMs: 0, from: 'here' });
    // Their head where the shot had it once they arrive.
    const head = () => ({ x: 0.7, aspect: 0.5 });
    const headAt = headPlaceOf(head);
    const dress = (xs: StageActor[]) => withHeadsKept(scene(xs), head).actors;
    const was = kneel({ x: 0.6 });
    const kept = fix([was], [pop(0, { newAtCut: true })], { stand, dress, headAt }).params.actors[0]!;
    const place = (x: StageActor, ms: number) => x.x + headAt({ height: x.height, flip: facingAt(x, ms) }, x.poses[poseIndexAt(x.poses, ms)]!);
    for (const ms of [1500 + ARRIVE_MS, 3000, MS - 1]) expect(place(kept, ms)).toBeCloseTo(place(was, ms), 9);
  });

  it("not clear of the narrator's corner, or not as good in all else (the build's measures): as before, and why", () => {
    const lone = [pops('b1', 'mechanic', 0.7, 1500)];
    const cornered = fix(lone, [pop(0)], { clear: () => false });
    expect([cornered.params, cornered.notes]).toEqual([cornered.p, [still("no way on clear of the narrator's corner")]]);
    const tried: StageActor['enter'][] = [];
    const worse = fix(lone, [pop(0)], { ok: (q) => (tried.push(q.actors[0]!.enter), false) });
    expect([worse.params, worse.notes]).toEqual([worse.p, [still('coming on another way would not have been as good in all else')]]);
    expect(tried).toEqual([{ atMs: 1500, from: 'right' }, { atMs: 1500, from: 'left' }, { atMs: 0, from: 'here' }]);
  });

  it('someone not popping up, or no person, is left as they are', () => {
    for (const b of [actor('b1', 'mechanic', 0.7), actor('b1', 'mechanic', 0.7, { enter: { atMs: 1500, from: 'left' } }), pops('b1', 'mechanic', 0.7, 1500, { poses: [{ atMs: 0, sprite: 'cast/props/box.png' }] })]) {
      const r = fix([b], [pop(0)]);
      expect([r.params, r.notes]).toEqual([r.p, []]);
    }
  });

  it('their head where the shot had it, each pose drawn at its size: turned round walking on, they stand that much further over until they turn', () => {
    const head = () => ({ x: 0.7, aspect: 0.5 });
    const headAt = headPlaceOf(head);
    const dress = (xs: StageActor[]) => withHeadsKept(scene(xs), head).actors;
    const b = pops('b1', 'mechanic', 0.6, 1500);
    const r = fix([b], [pop(0)], { dress, headAt });
    const c = r.params.actors[0]!;
    expect([c.enter, r.notes]).toEqual([{ atMs: 1500, from: 'right' }, [on]]);
    const place = (x: StageActor, ms: number) => x.x + headAt({ height: x.height, flip: facingAt(x, ms) }, x.poses[poseIndexAt(x.poses, ms)]!);
    const turn = c.turns![0]!;
    expect(turn).toBe(1500 + ARRIVE_MS);
    for (const ms of [turn, turn + 1, 3000, MS - 1]) expect(place(c, ms)).toBeCloseTo(place(b, ms), 9);
    // There from the first frame, the same.
    const early = fix([pops('b1', 'mechanic', 0.6, 40)], [pop(0, { early: true })], { dress, headAt }).params.actors[0]!;
    for (const ms of [0, 40, MS - 1]) expect(place(early, ms)).toBeCloseTo(place(pops('b1', 'mechanic', 0.6, 40), Math.max(ms, 40)), 9);
  });
});

describe('in the scene builder (KI-827)', () => {
  const planned = (id: string, startMs: number, p: RenderStageParams, o: Partial<PlannedScene> = {}): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [], ...o });
  const build = (shots: PlannedScene[], places = true) =>
    buildScenes({ planned: shots, has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: () => 0.5, ...(places ? { places: { rooms: new Map(), vehicles: new Map() } } : {}) });
  const checked = (b: ReturnType<typeof build>): ContinuityScene[] => b.final.map((x) => ({ id: x.id, template: x.template, startMs: x.startMs, endMs: x.endMs, params: x.params, ...(x.transitionIn ? { transitionIn: x.transitionIn } : {}) }));
  const shots = () => [
    // The hangar's first shot: the officer pops up as it opens, a mechanic 1.5 s in; the next shot of it has them both.
    planned('SH001', 0, scene([pops('a1', 'officer', 0.3, 0), pops('a2', 'mechanic', 0.7, 1500)])),
    planned('SH002', MS, scene([actor('b1', 'officer', 0.3), actor('b2', 'mechanic', 0.7)])),
  ];

  it('each there from the first frame or walking on, the rows saying so, the still check reading the shots as they now are; with or without places', () => {
    for (const places of [true, false]) {
      const built = build(shots(), places);
      const first = built.final[0]!.params as RenderStageParams;
      expect(first.actors.map((a) => a.enter)).toEqual([{ atMs: 0, from: 'here' }, { atMs: 1500, from: 'right' }]);
      expect(built.reports[0]!.notes).toEqual(expect.arrayContaining(['1 person(s) there from the first frame rather than pop up from nothing where they stand (KI-827)', '1 person(s) walk on rather than pop up from nothing where they stand (KI-827)']));
      expect(continuityFlags(checked(built))).toEqual([]);
      expect(built.stills.map((x) => x.longestStillMs)).toEqual(built.final.map((x) => longestStillMs(x.params as RenderStageParams, MS, 'calm')));
    }
  });

  it('one new to the place with no way on, where being there would have them appear at a straight cut, is there from the first frame, the cut dipping through black (KI-884)', () => {
    const [a, b] = shots();
    // The next shot of the hangar brings a crewman on 1.5 s in between the two, someone at each side of them.
    const boxed = planned('SH002', MS, scene([actor('b1', 'officer', 0.3), pops('b3', 'crew-1', 0.5, 1500), actor('b2', 'mechanic', 0.7)]));
    const dip = '1 person(s) new to the place with no other way on there from the first frame, the cut into the shot dipping through black, a move in time, rather than pop up from nothing where they stand (KI-884)';
    const built = build([a!, boxed]);
    expect((built.final[1]!.params as RenderStageParams).actors.find((x) => x.id === 'b3')!.enter).toEqual({ atMs: 0, from: 'here' });
    expect(built.final.map((x) => x.transitionIn)).toEqual([undefined, 'dip']);
    expect(built.reports[1]!.notes).toEqual(expect.arrayContaining([dip]));
    expect(built.reports[1]!.notes.join('; ')).not.toContain('still pop up');
    // Across the dip, a move in time, the check holds no one to the shot before; nor finds anyone popping up.
    expect(continuityFlags(checked(built))).toEqual([]);
    // As played over a straight cut, they would appear at it: what the dip is for.
    expect(continuityFlags(checked(built).map((x) => ({ ...x, transitionIn: undefined }))).map((f) => f.kind)).toEqual(['APPEAR']);
    // A cut that dips already: there from the first frame as any not new at the cut, no more said of it.
    const dipped = build([a!, { ...boxed, transitionIn: 'dip' }]);
    expect((dipped.final[1]!.params as RenderStageParams).actors.find((x) => x.id === 'b3')!.enter).toEqual({ atMs: 0, from: 'here' });
    expect(dipped.reports[1]!.notes).toEqual(expect.arrayContaining(['1 person(s) there from the first frame rather than pop up from nothing where they stand (KI-827)']));
    expect(dipped.reports[1]!.notes).not.toContain(dip);
    void b;
  });

  it('noPopIns: the dip only where offered, and not where the narrator stepping aside would give a way on (KI-884)', () => {
    // A crewman new to the place, at a straight cut, between two people: no way on clear of them.
    const p = scene([actor('b1', 'officer', 0.3), pops('b3', 'crew-1', 0.5, 1500), actor('b2', 'mechanic', 0.7)]);
    const pop = [{ index: 1, early: false, newAtCut: true }];
    const o = { motion: 'calm' as const, aspect: () => 0.5 };
    expect(noPopIns(p, MS, pop, o)).toMatchObject({ params: p, notes: ['1 person(s) still pop up from nothing where they stand: no way on clear of the people here (KI-827)'] });
    const dipped = noPopIns(p, MS, pop, { ...o, dipIn: true });
    expect(dipped.dips).toBe(true);
    expect(dipped.params.actors[1]!.enter).toEqual({ atMs: 0, from: 'here' });
    // Blocked by the people here, a step aside would not help: it dips where he may step aside too.
    expect(noPopIns(p, MS, pop, { ...o, dipIn: true, aside: true }).dips).toBe(true);
    // Every way on blocked only by his corner: the step aside's play has them walk on, so no dip.
    const alone = scene([actor('b1', 'officer', 0.85), pops('b3', 'crew-1', 0.5, 1500)]);
    const corner = { ...o, dipIn: true, aside: true, clear: (now: StageActor) => now.enter.from === 'here' || now.enter.from === 'none' };
    const waits = noPopIns(alone, MS, pop, corner);
    expect(waits.dips).toBeUndefined();
    expect(waits.notes).toEqual(["1 person(s) still pop up from nothing where they stand: no way on clear of the narrator's corner (KI-827)"]);
    // As played with him on all the same (CornerAside.stay): it dips.
    expect(noPopIns(alone, MS, pop, { ...corner, aside: false }).dips).toBe(true);
    // A copy of them going off before they come on: never there from the first frame (drawn twice).
    const twin = scene([actor('b0', 'crew-1', 0.2, { exit: { atMs: 500, to: 'left' } }), actor('b1', 'officer', 0.3), pops('b3', 'crew-1', 0.5, 1500), actor('b2', 'mechanic', 0.7)]);
    expect(noPopIns(twin, MS, [{ index: 2, early: false, newAtCut: true }], { ...o, dipIn: true }).dips).toBeUndefined();
  });
  it('one kneeling where being there would have them appear at the cut walks on in their base drawing and kneels as they arrive', () => {
    const [a] = shots();
    const kneels = planned('SH002', MS, scene([actor('b1', 'officer', 0.3), pops('b3', 'crew-1', 0.7, 1500, { poses: [{ atMs: 0, sprite: sprite('crew-1', 'kneeling') }] })]));
    const built = build([a!, kneels]);
    const c = (built.final[1]!.params as RenderStageParams).actors.find((x) => x.id === 'b3')!;
    expect([c.enter, c.poses.map((x) => [x.atMs, x.sprite])]).toEqual([
      { atMs: 1500, from: 'right' },
      [
        [0, sprite('crew-1')],
        [1500 + ARRIVE_MS, sprite('crew-1', 'kneeling')],
      ],
    ]);
    expect(built.reports[1]!.notes).toEqual(expect.arrayContaining(['1 person(s) walk on standing and kneel, crouch or lie as they arrive rather than pop up from nothing where they stand (KI-827)']));
    expect(continuityFlags(checked(built))).toEqual([]);
  });
});
