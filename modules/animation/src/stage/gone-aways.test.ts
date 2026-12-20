import { RenderStageParams, type StageActor, type StageCameraKey } from '@docengine/core';
import { facingAt, longestStillMs, poseIndexAt } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { continuityCheck, continuityFlags, popsAway, type ContinuityScene, type PopAway } from './continuity.ts';
import { AT_THE_CUT_MS, LEAVE_MIN_MS, noPopAways } from './places.ts';
import type { PlannedScene } from './plan.ts';
import { headPlaceOf, withHeadsKept } from './pose-scale.ts';

/**
 * KI-828: no one shrinks away to nothing. Story 1 as the system staged it had 11 people go off where they stood before
 * their shot ended, 10 of them in its middle (walks off the builder took for passing someone or the narrator's corner),
 * and its reviewers saw them vanish. The continuity check counts each (GONE); the scene builder has them walk off by a
 * side, or stay to the shot's end, where one holds.
 */

const HANGAR = 'cast/sets/set-myttinge-police-helicopter-hangar.png';
const BASE = 'cast/sets/set-task-force-base-at-sorentorp.png';
const MS = 4000;
const sprite = (who: string, pose = 'base') => `cast/characters/${who}/${pose}.png`;
/** Someone there from their shot's first frame to its end, unless said otherwise. */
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
/** Someone shrinking away where they stand `atMs` into the shot. */
const goes = (id: string, who: string, x: number, atMs: number, o: Partial<StageActor> = {}) => actor(id, who, x, { exit: { atMs, to: 'none' }, ...o });
const camera = (zoom = 1, x = 0, y = 0): { keys: StageCameraKey[] } => ({ keys: [{ atMs: 0, zoom, x, y, ease: 'smooth' }] });
const scene = (actors: StageActor[], cam = camera(), background = HANGAR) =>
  RenderStageParams.parse({ set: { background, colour: '#ffffff' }, actors, props: [], pops: [], shapes: [], camera: cam, effects: [] });
const shot = (id: string, i: number, p: RenderStageParams, transitionIn?: string): ContinuityScene => ({ id, template: 'stage', startMs: i * MS, endMs: (i + 1) * MS, params: p, ...(transitionIn ? { transitionIn } : {}) });
const away = (index: number, o: Partial<PopAway> = {}): PopAway => ({ index, late: false, flaggedAtCut: false, ...o });

describe('the continuity check: someone shrinking away to nothing in a shot (GONE, KI-828)', () => {
  const one = (actors: StageActor[], cam?: { keys: StageCameraKey[] }) => [shot('SH001', 0, scene(actors, cam))];
  const cut = (a: StageActor[], b: StageActor[], camB = camera(), transitionIn?: string) => [shot('SH001', 0, scene(a)), shot('SH002', 1, scene(b, camB), transitionIn)];

  it('someone going off where they stand before the shot ends, their head in the picture as they do', () => {
    const mid = one([actor('a1', 'officer', 0.3), goes('b1', 'mechanic', 0.7, 1500)]);
    expect(continuityFlags(mid)).toEqual([{ kind: 'GONE', scene: 'SH001', from: 'SH001', cutaways: 0, who: 'mechanic', detail: 'GONE SH001 mechanic (base): shrinks away to nothing 1500 ms into the shot' }]);
    expect([...popsAway(mid)]).toEqual([[0, [away(1)]]]);
    // Within AT_THE_CUT_MS of the shot's end (going as it ends): late.
    for (const [atMs, late] of [[MS - AT_THE_CUT_MS, false], [MS - AT_THE_CUT_MS + 1, true], [MS - 1, true]] as const) {
      const at = one([goes('b1', 'mechanic', 0.7, atMs)]);
      expect([popsAway(at).get(0), continuityFlags(at).map((f) => f.detail)]).toEqual([[away(0, { late })], [`GONE SH001 mechanic (base): shrinks away to nothing ${atMs} ms into the shot`]]);
    }
    // Seen in the pose they were in as they went.
    const posed = one([goes('b1', 'mechanic', 0.7, 2500, { poses: [{ atMs: 0, sprite: sprite('mechanic') }, { atMs: 1000, sprite: sprite('mechanic', 'point') }] })]);
    expect(continuityFlags(posed).map((f) => f.detail)).toEqual(['GONE SH001 mechanic (point): shrinks away to nothing 2500 ms into the shot']);
  });

  it('not someone walking off, there to the end, out of the picture, or no person', () => {
    for (const b of [
      actor('b1', 'mechanic', 0.7),
      actor('b1', 'mechanic', 0.7, { exit: { atMs: 1500, to: 'right' } }),
      goes('b1', 'mechanic', 0.7, MS),
      goes('b1', 'mechanic', 0.7, 1500, { poses: [{ atMs: 0, sprite: 'cast/props/box.png' }] }),
    ]) {
      expect([continuityFlags(one([b])), popsAway(one([b])).size]).toEqual([[], 0]);
    }
    // Where their head is out of the camera's picture as they go, no one is seen to shrink away.
    const off = one([goes('b1', 'mechanic', 0.9, 1500)], camera(2, -0.25, 0.2));
    expect([continuityFlags(off).filter((f) => f.kind === 'GONE'), popsAway(off).size]).toEqual([[], 0]);
  });

  it('flaggedAtCut: there to the end, the cut to the place\'s next shot would flag them', () => {
    const gone = () => goes('a1', 'crew-1', 0.3, 2000);
    const at = (b: StageActor[], camB?: { keys: StageCameraKey[] }, transitionIn?: string) => popsAway(cut([gone()], b, camB, transitionIn)).get(0)![0]!.flaggedAtCut;
    // The next shot shows where they stood, without them: they would vanish at the cut.
    expect(at([actor('b1', 'officer', 0.7)])).toBe(true);
    // It opens on them where they stood, as they were: no.
    expect(at([actor('b1', 'crew-1', 0.3)])).toBe(false);
    // ...or back where they stand within AT_THE_CUT_MS (the builder has them there from the cut): no.
    expect(at([actor('b1', 'crew-1', 0.3, { enter: { atMs: AT_THE_CUT_MS - 100, from: 'none' } })])).toBe(false);
    // It opens on them moved, in another pose, or turned round: yes.
    expect(at([actor('b1', 'crew-1', 0.6)])).toBe(true);
    expect(at([actor('b1', 'crew-1', 0.3, { poses: [{ atMs: 0, sprite: sprite('crew-1', 'point') }] })])).toBe(true);
    expect(at([actor('b1', 'crew-1', 0.3, { flip: true })])).toBe(true);
    // The nearest copy of theirs opening it is the one compared.
    expect(at([actor('b1', 'crew-1', 0.8), actor('b2', 'crew-1', 0.3)])).toBe(false);
    // Where they stood out of the next shot's picture; across a dip (a move in time): no.
    expect(at([actor('b1', 'officer', 0.7)], camera(2, 0.25, 0.2))).toBe(false);
    expect(at([actor('b1', 'officer', 0.7)], camera(), 'dip')).toBe(false);
    // No next shot of the place: no.
    expect(popsAway(cut([gone()], [actor('b1', 'officer', 0.7)], camera()).slice(0, 1)).get(0)).toEqual([away(0)]);
    expect(popsAway([shot('SH001', 0, scene([gone()])), shot('SH002', 1, scene([actor('b1', 'officer', 0.7)], camera(), BASE))]).get(0)).toEqual([away(0)]);
    // After a cutaway, only where they are back later in it (they may have left meanwhile); and not where the story
    // showed them elsewhere meanwhile.
    const after = (b: StageActor[], between = actor('c1', 'mechanic', 0.5)) => popsAway([shot('SH001', 0, scene([gone()])), shot('SH002', 1, scene([between], camera(), BASE)), shot('SH003', 2, scene(b))]).get(0)![0]!.flaggedAtCut;
    expect(after([actor('b1', 'officer', 0.7)])).toBe(false);
    expect(after([actor('b1', 'officer', 0.7), actor('b2', 'crew-1', 0.3, { enter: { atMs: 1500, from: 'left' } })])).toBe(true);
    expect(after([actor('b1', 'officer', 0.7), actor('b2', 'crew-1', 0.3, { enter: { atMs: 1500, from: 'left' } })], actor('c1', 'crew-1', 0.5))).toBe(false);
  });

  it('counted with the rest: the check is information', () => {
    const check = continuityCheck(continuityFlags(one([goes('b1', 'mechanic', 0.7, 1500)])));
    expect(check).toEqual({ name: 'continuity', ok: false, detail: '1 fault(s) at cuts within one place and within shots (1 GONE): GONE SH001 mechanic (base): shrinks away to nothing 1500 ms into the shot' });
    expect(continuityCheck([]).detail).toContain('or shrinks away to nothing');
  });
});

describe('no one shrinks away to nothing: walking off, or there to the end (noPopAways, KI-828)', () => {
  const calm = { motion: 'calm' as const, aspect: () => 0.5 };
  type Opts = Partial<Parameters<typeof noPopAways>[3]>;
  const fix = (actors: StageActor[], found: PopAway[], o: Opts = {}, cam?: { keys: StageCameraKey[] }) => {
    const p = scene(actors, cam);
    return { p, ...noPopAways(p, MS, found, { ...calm, ...o }) };
  };
  const off = '1 person(s) walk off rather than shrink away to nothing where they stand (KI-828)';
  const up = '1 person(s) stand up and walk off rather than shrink away to nothing where they stand (KI-828)';
  const stay = '1 person(s) stay to the end of the shot rather than shrink away to nothing where they stand (KI-828)';
  const still = (why: string) => `1 person(s) still shrink away to nothing where they stand: ${why} (KI-828)`;
  const ROOM = "no room to walk off before the shot's end (or on a seat, or no standing drawing to walk off in), nor to stay to its end (the cut after would flag them, or they would be drawn twice)";

  it('they walk off by the nearer side as the shot had them go, turning to the way they go, else the other', () => {
    const right = fix([actor('a1', 'officer', 0.3), goes('b1', 'mechanic', 0.7, 1500)], [away(1)]);
    const c = right.params.actors[1]!;
    expect([c.exit, c.x, c.turns, right.notes]).toEqual([{ atMs: 1500, to: 'right' }, 0.7, undefined, [off]]);
    expect(right.params.actors[0]).toBe(right.p.actors[0]);
    expect(RenderStageParams.safeParse(right.params).success).toBe(true);
    // Facing right as the shot had them, going left they turn as they set off.
    const left = fix([goes('b1', 'mechanic', 0.3, 1500), actor('a1', 'officer', 0.7)], [away(0)]).params.actors[0]!;
    expect([left.exit, left.turns, facingAt(left, 1499), facingAt(left, 1500)]).toEqual([{ atMs: 1500, to: 'left' }, [1500], false, true]);
    // Someone standing between them and the nearer side: the other.
    expect(fix([goes('b1', 'mechanic', 0.6, 1500), actor('a2', 'crew-1', 0.85)], [away(0)]).params.actors[0]!.exit).toEqual({ atMs: 1500, to: 'left' });
    // What the shot had them do after they went is gone with them; turned round by then, they turn back to go.
    const busy = goes('b1', 'mechanic', 0.7, 1500, { poses: [{ atMs: 0, sprite: sprite('mechanic') }, { atMs: 2500, sprite: sprite('mechanic', 'point') }], hops: [1000, 2000], turns: [800, 2200] });
    const gone = fix([busy], [away(0)]).params.actors[0]!;
    expect([gone.poses.map((x) => [x.atMs, x.sprite]), gone.hops, gone.turns, gone.exit]).toEqual([
      [
        [0, sprite('mechanic')],
        [1500, sprite('mechanic')],
      ],
      [1000],
      [800, 1500],
      { atMs: 1500, to: 'right' },
    ]);
  });

  it('both ways off passing someone: they stay to the end of the shot where they stood, as they were as they went', () => {
    const boxed = [actor('a1', 'officer', 0.3), goes('b1', 'mechanic', 0.6, 1500, { poses: [{ atMs: 0, sprite: sprite('mechanic') }, { atMs: 2500, sprite: sprite('mechanic', 'point') }] }), actor('a2', 'crew-1', 0.85)];
    const r = fix(boxed, [away(1)]);
    const c = r.params.actors[1]!;
    expect([c.exit, c.x, c.poses, r.notes]).toEqual([undefined, 0.6, [{ atMs: 0, sprite: sprite('mechanic') }], [stay]]);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
  });

  it('going as the shot ends (late): there to its end first; else walking off, set off as late as leaves room', () => {
    const late = goes('b1', 'mechanic', 0.7, MS - 300);
    expect(fix([late], [away(0, { late: true })]).notes).toEqual([stay]);
    // Never there to the end where the cut after would flag them: they walk off, setting off LEAVE_MIN_MS before the end.
    const flagged = fix([late], [away(0, { late: true, flaggedAtCut: true })]);
    expect([flagged.params.actors[0]!.exit, flagged.notes]).toEqual([{ atMs: MS - LEAVE_MIN_MS, to: 'right' }, [off]]);
    // Nor where a copy of theirs comes on after they go (they would be drawn twice).
    const twin = fix([late, actor('b2', 'mechanic', 0.3, { enter: { atMs: MS - 200, from: 'none' } })], [away(0, { late: true })]);
    expect([twin.params.actors[0]!.exit, twin.notes]).toEqual([{ atMs: MS - LEAVE_MIN_MS, to: 'right' }, [off]]);
  });

  it('no room to walk off, and there to the end not to be had: they still shrink away, and it says why', () => {
    // Doing something between setting off as late as leaves room and when they went; arriving too late to set off
    // then; on a seat; low with no standing drawing.
    for (const b of [
      goes('b1', 'mechanic', 0.7, MS - 300, { poses: [{ atMs: 0, sprite: sprite('mechanic') }, { atMs: MS - 500, sprite: sprite('mechanic', 'point') }] }),
      goes('b1', 'mechanic', 0.7, MS - 300, { turns: [MS - 500] }),
      goes('b1', 'mechanic', 0.7, MS - 300, { enter: { atMs: MS - 1000, from: 'right' } }),
      goes('b1', 'mechanic', 0.7, 1500, { poses: [{ atMs: 0, sprite: sprite('mechanic', 'seated') }] }),
      goes('b1', 'mechanic', 0.7, 1500, { poses: [{ atMs: 0, sprite: sprite('mechanic', 'kneeling') }] }),
    ]) {
      const r = fix([b], [away(0, { flaggedAtCut: true })]);
      expect([r.params, r.notes]).toEqual([r.p, [still(ROOM)]]);
    }
    // Every way off passing someone, and there to the end not to be had: why.
    const boxed = fix([actor('a1', 'officer', 0.3), goes('b1', 'mechanic', 0.6, 1500), actor('a2', 'crew-1', 0.85)], [away(1, { flaggedAtCut: true })]);
    expect([boxed.params, boxed.notes]).toEqual([boxed.p, [still('no way off clear of the people here')]]);
    // On a seat by the run's words too; there to the end where it is to be had.
    const told = fix([goes('b1', 'mechanic', 0.7, 1500)], [away(0)], { seated: (s) => s.endsWith('/base.png') });
    expect([told.params.actors[0]!.exit, told.notes]).toEqual([undefined, [stay]]);
  });

  it('kneeling, crouching or lying with a standing drawing: they stand up as they set off and walk off in it; never from a seat', () => {
    const stand = (s: string) => (s.startsWith('cast/characters/mechanic/') ? sprite('mechanic') : null);
    const kneel = (o: Partial<StageActor> = {}) => goes('b1', 'mechanic', 0.7, 1500, { poses: [{ atMs: 0, sprite: sprite('mechanic', 'kneeling'), scale: 0.6, dx: 0.05 }], ...o });
    const r = fix([actor('a1', 'officer', 0.3), kneel()], [away(1, { flaggedAtCut: true })], { stand });
    const c = r.params.actors[1]!;
    expect([c.exit, c.poses, r.notes]).toEqual([
      { atMs: 1500, to: 'right' },
      [
        { atMs: 0, sprite: sprite('mechanic', 'kneeling'), scale: 0.6, dx: 0.05 },
        { atMs: 1500, sprite: sprite('mechanic') },
      ],
      [up],
    ]);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    // A standing drawing that is the pose itself; on a seat (by its words or the run's): no walk off.
    for (const [b, o] of [
      [kneel(), { stand: () => sprite('mechanic', 'kneeling') }],
      [kneel({ poses: [{ atMs: 0, sprite: sprite('mechanic', 'sitting-on-crate') }] }), { stand }],
      [kneel(), { stand, seated: (s: string) => s.endsWith('/kneeling.png') }],
    ] as [StageActor, Opts][]) {
      const stuck = fix([b], [away(0, { flaggedAtCut: true })], o);
      expect([stuck.params, stuck.notes]).toEqual([stuck.p, [still(ROOM)]]);
    }
  });

  it("not clear of the narrator's corner, or not as good in all else (the build's measures): as before, and why", () => {
    const lone = [goes('b1', 'mechanic', 0.7, 1500)];
    const cornered = fix(lone, [away(0)], { clear: () => false });
    expect([cornered.params, cornered.notes]).toEqual([cornered.p, [still("no way off clear of the narrator's corner")]]);
    const tried: (StageActor['exit'] | null)[] = [];
    const worse = fix(lone, [away(0)], { ok: (q) => (tried.push(q.actors[0]!.exit ?? null), false) });
    expect([worse.params, worse.notes]).toEqual([worse.p, [still('going another way would not have been as good in all else')]]);
    expect(tried).toEqual([{ atMs: 1500, to: 'right' }, { atMs: 1500, to: 'left' }, null]);
  });

  it('someone not shrinking away, or no person, is left as they are', () => {
    for (const b of [actor('b1', 'mechanic', 0.7), actor('b1', 'mechanic', 0.7, { exit: { atMs: 1500, to: 'left' } }), goes('b1', 'mechanic', 0.7, 1500, { poses: [{ atMs: 0, sprite: 'cast/props/box.png' }] })]) {
      const r = fix([b], [away(0)]);
      expect([r.params, r.notes]).toEqual([r.p, []]);
    }
  });

  it('their head where the shot had it, each pose drawn at its size, till they set off', () => {
    const head = () => ({ x: 0.7, aspect: 0.5 });
    const headAt = headPlaceOf(head);
    const dress = (xs: StageActor[]) => withHeadsKept(scene(xs), head).actors;
    const place = (x: StageActor, ms: number) => x.x + headAt({ height: x.height, flip: facingAt(x, ms) }, x.poses[poseIndexAt(x.poses, ms)]!);
    const b = goes('b1', 'mechanic', 0.4, 1500, { poses: [{ atMs: 0, sprite: sprite('mechanic') }, { atMs: 800, sprite: sprite('mechanic', 'point') }] });
    const r = fix([b], [away(0)], { dress, headAt });
    const c = r.params.actors[0]!;
    expect([c.exit, r.notes]).toEqual([{ atMs: 1500, to: 'left' }, [off]]);
    for (const ms of [0, 800, 1499]) expect(place(c, ms)).toBeCloseTo(place(b, ms), 9);
    // Turned round before they go, and turning back to walk off: their head where the shot had it until they set off.
    const turned = goes('b1', 'mechanic', 0.7, 1500, { turns: [800] });
    const t = fix([turned], [away(0)], { dress, headAt }).params.actors[0]!;
    expect([t.exit, t.turns]).toEqual([{ atMs: 1500, to: 'right' }, [800, 1500]]);
    for (const ms of [0, 799, 800, 1499]) expect(place(t, ms)).toBeCloseTo(place(turned, ms), 9);
    // Whatever the dress does (a re-measure moving them over), their head stays where the shot had it till they go.
    const moves = (xs: StageActor[]) => dress(xs).map((x) => ({ ...x, x: x.x + 0.03 }));
    const off2 = fix([b], [away(0)], { dress: moves, headAt }).params.actors[0]!;
    const kept2 = fix([actor('a1', 'officer', 0.15), b, actor('a2', 'crew-1', 0.85)], [away(1)], { dress: moves, headAt }).params.actors[1]!;
    expect([off2.exit, kept2.exit]).toEqual([{ atMs: 1500, to: 'left' }, undefined]);
    for (const ms of [0, 800, 1499]) for (const c2 of [off2, kept2]) expect(place(c2, ms)).toBeCloseTo(place(b, ms), 9);
    // There to the end, the same.
    const kept = fix([actor('a1', 'officer', 0.15), b, actor('a2', 'crew-1', 0.85)], [away(1)], { dress, headAt }).params.actors[1]!;
    expect(kept.exit).toBeUndefined();
    for (const ms of [0, 800, 1499, MS - 1]) expect(place(kept, ms)).toBeCloseTo(place(b, Math.min(ms, 1499)), 9);
  });
});

describe('in the scene builder (KI-828)', () => {
  const planned = (id: string, startMs: number, p: RenderStageParams, o: Partial<PlannedScene> = {}): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [], ...o });
  const build = (shots: PlannedScene[], places = true, narrator = false) =>
    buildScenes({
      planned: shots,
      has: () => true,
      anchorPath: null,
      ambient: new Map(),
      surfaces: new Map(),
      maxHold: 60_000,
      motion: 'calm',
      spriteAspect: () => 0.5,
      ...(places ? { places: { rooms: new Map(), vehicles: new Map() } } : {}),
      ...(narrator ? { narrator: { height: 0.4 } } : {}),
    });
  const checked = (b: ReturnType<typeof build>): ContinuityScene[] => b.final.map((x) => ({ id: x.id, template: x.template, startMs: x.startMs, endMs: x.endMs, params: x.params, ...(x.transitionIn ? { transitionIn: x.transitionIn } : {}) }));

  it('one going where they stand mid-shot walks off, the row saying so, the still check reading the shots as they now are; with or without places', () => {
    for (const places of [true, false]) {
      const built = build([planned('SH001', 0, scene([actor('a1', 'officer', 0.3), goes('a2', 'mechanic', 0.7, 1500)])), planned('SH002', MS, scene([actor('b1', 'officer', 0.3)]))], places);
      const first = built.final[0]!.params as RenderStageParams;
      expect(first.actors.find((x) => x.id === 'a2')!.exit).toEqual({ atMs: 1500, to: 'right' });
      expect(built.reports[0]!.notes).toEqual(expect.arrayContaining(['1 person(s) walk off rather than shrink away to nothing where they stand (KI-828)']));
      expect(continuityFlags(checked(built))).toEqual([]);
      expect(built.stills.map((x) => x.longestStillMs)).toEqual(built.final.map((x) => longestStillMs(x.params as RenderStageParams, MS, 'calm')));
    }
  });

  it('one with no way off stays to the end where no cut after would flag them; where one would, that cut dips through black (KI-884)', () => {
    const boxed = () => [actor('a1', 'officer', 0.3), goes('a2', 'mechanic', 0.6, 1500), actor('a3', 'crew-1', 0.85)];
    // The story goes elsewhere next.
    const kept = build([planned('SH001', 0, scene(boxed())), planned('SH002', MS, scene([actor('b1', 'officer', 0.5)], camera(), BASE))]);
    expect((kept.final[0]!.params as RenderStageParams).actors.find((x) => x.id === 'a2')!.exit).toBeUndefined();
    expect(kept.reports[0]!.notes).toEqual(expect.arrayContaining(['1 person(s) stay to the end of the shot rather than shrink away to nothing where they stand (KI-828)']));
    expect(continuityFlags(checked(kept))).toEqual([]);
    // The next shot of the hangar shows where they stood, without them: there to the end they would vanish at its cut,
    // so that cut dips through black, a move in time (KI-884), the check holding no one to the shot before across it.
    const gone = build([planned('SH001', 0, scene(boxed())), planned('SH002', MS, scene([actor('b1', 'officer', 0.3), actor('b3', 'crew-1', 0.85)]))]);
    expect((gone.final[0]!.params as RenderStageParams).actors.find((x) => x.id === 'a2')!.exit).toBeUndefined();
    expect(gone.final.map((x) => x.transitionIn)).toEqual([undefined, 'dip']);
    expect(gone.reports[0]!.notes).toEqual(expect.arrayContaining(["1 person(s) with no other way off stay to the end of the shot, the cut to the place's next shot dipping through black, a move in time, rather than shrink away to nothing where they stand (KI-884)"]));
    expect(gone.reports[1]!.notes).toEqual(expect.arrayContaining(['the cut into it dips through black, a move in time: someone in SH001 with no other way off stays to its end (KI-884)']));
    expect(continuityFlags(checked(gone))).toEqual([]);
    // Over a straight cut they would vanish at it: what the dip is for.
    expect(continuityFlags(checked(gone).map((x) => ({ ...x, transitionIn: undefined }))).map((f) => f.kind)).toEqual(['VANISH']);
    // noPopAways offered no dip: they shrink away as before, the row saying why.
    const p = gone.final[0]!.params as RenderStageParams;
    const a2 = p.actors.findIndex((x) => x.id === 'a2');
    const shrinking = { ...p, actors: p.actors.map((x, k) => (k === a2 ? { ...x, exit: { atMs: 1500, to: 'none' as const } } : x)) };
    const away = [{ index: a2, late: false, flaggedAtCut: true }];
    expect(noPopAways(shrinking, MS, away, { motion: 'calm', aspect: () => 0.5 })).toMatchObject({ params: shrinking, notes: ['1 person(s) still shrink away to nothing where they stand: no way off clear of the people here (KI-828)'] });
    expect(noPopAways(shrinking, MS, away, { motion: 'calm', aspect: () => 0.5, dipOut: true })).toMatchObject({ dips: true });
  });

  it("one with no way off clear of the narrator's corner: the shot offered has them walk off by it, he stepping aside; nothing else of it changed", () => {
    // Closer in (KI-694's kind of push), where the reader stands is by his corner: off by the left passes it, by the
    // right the officer; the next shot of the hangar shows where they stood without them, so they cannot stay.
    const shots = () => [planned('SH001', 0, scene([actor('a1', 'officer', 0.7), goes('a2', 'reader', 0.3, 1500)], camera(1.5))), planned('SH002', MS, scene([actor('b1', 'officer', 0.7)], camera(1.5)))];
    const cornered = "1 person(s) still shrink away to nothing where they stand: no way off clear of the narrator's corner (KI-828)";
    const b = build(shots(), true, true);
    expect(b.reports[0]!.notes).toContain(cornered);
    expect(continuityFlags(checked(b)).map((f) => f.kind)).toEqual(['GONE']);
    expect([...b.asides!.keys()]).toEqual(['SH001']);
    const aside = b.asides!.get('SH001')!;
    const p = b.final[0]!.params as RenderStageParams;
    expect(aside.params.actors[0]).toBe(p.actors[0]);
    expect(aside.params.actors[1]).toMatchObject({ id: 'a2', x: 0.3, exit: { atMs: 1500, to: 'left' } });
    expect({ ...aside.params, actors: p.actors }).toEqual(p);
    expect(RenderStageParams.safeParse(aside.params).success).toBe(true);
    expect(aside.replaces).toEqual([cornered]);
    expect(aside.notes).toEqual([
      "1 person(s) with no way off clear of the narrator's corner walk off, or stay to the end of the shot, rather than shrink away to nothing where they stand, he stepping aside for this shot (KI-828)",
      // No walking drawing of theirs to walk off in (KI-859).
      'a2 still glide on or off: no walking drawing of theirs holding what they hold, or no room for more poses (KI-859)',
    ]);
    expect(aside.why).toBe('someone has no way off clear of his corner and would shrink away to nothing (KI-828)');
    const played = checked(b).map((x) => (x.id === 'SH001' ? { ...x, params: aside.params } : x));
    expect(continuityFlags(played)).toEqual([]);
    // Without him, they walk off by the left as built, and nothing is offered.
    const plain = build(shots());
    expect(plain.asides).toBeUndefined();
    expect((plain.final[0]!.params as RenderStageParams).actors[1]!.exit).toEqual({ atMs: 1500, to: 'left' });
    expect(continuityFlags(checked(plain))).toEqual([]);
  });
});
