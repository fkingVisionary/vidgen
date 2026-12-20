import { RENDER_LIMITS, RenderStageParams, type StageActor, type StageCameraKey } from '@docengine/core';
import { SIDE_WALK_MS, STAGE_MOTION, facingAt, longestStillMs, poseIndexAt } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { INFORMATION_CHECKS } from '../sfx/checks.ts';
import { buildScenes, joinCut } from './build.ts';
import { CROP_MIN, GROW_MIN, MAX_CUTAWAYS, MOVE_MIN, backAtCuts, continuityCheck, continuityFlags, type ContinuityScene } from './continuity.ts';
import { cornerFrames, narratorOverlaps, presenterRoom, walkCornerFrames, walksPastCorner } from './narrator.ts';
import { ARRIVE_MS, AT_THE_CUT_MS, LEAVE_AFTER_MS, LEAVE_MIN_MS, LEAVE_MS, LEAVE_STEP_MS, MAX_ORDERED, SEEN_MS, TURN_FROM, afterCutWays, faceTheAction, facingAfter, keepFacing, leaveAfterCut, leaveBeforeCut, openingPeople, orderings, passedBy, walkBackOn, walkOffSides, waysClear } from './places.ts';
import type { PlannedScene } from './plan.ts';
import { headPlaceOf, withHeadsKept } from './pose-scale.ts';
import { NEAR_SPOT_MS, NEAR_SPOT_WALK_MS } from './spacing.ts';

/**
 * KI-740 and KI-736: no one vanishes, pops back or turns round at a straight cut within one place. Story 1's render 4
 * cut from a room with someone in it to the same room without them 19 times, blinked people out at the cut and back at
 * the shot's first word, and turned people round as someone came on beside them: 161 faults at its cuts within one
 * place, measured by the continuity check.
 */

const HANGAR = 'cast/sets/set-myttinge-police-helicopter-hangar.png';
const BASE = 'cast/sets/set-task-force-base-at-sorentorp.png';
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
const person = actor;
const camera = (zoom = 1, x = 0, y = 0): { keys: StageCameraKey[] } => ({ keys: [{ atMs: 0, zoom, x, y, ease: 'smooth' }] });
const scene = (background: string, actors: StageActor[], cam = camera()) =>
  RenderStageParams.parse({ set: { background, colour: '#ffffff' }, actors, props: [], pops: [], shapes: [], camera: cam, effects: [] });
const has = () => true;
/** Each shot's length. */
const MS = 4000;

describe('no one vanishes at a straight cut: whoever the next shot of the place opens without walks off (KI-736)', () => {
  const next = (...who: string[]) => scene(HANGAR, who.map((w, i) => actor(`n${i}`, w, 0.2 + 0.2 * i)));

  it(`sets off ${LEAVE_MS} ms before the cut, by the side with fewer people in the way`, () => {
    const p = scene(HANGAR, [actor('a1', 'crew-1', 0.2), actor('a2', 'crew-2', 0.45), actor('a3', 'crew-3', 0.6), actor('a4', 'crew-4', 0.8)]);
    const r = leaveBeforeCut(p, MS, next('crew-1', 'crew-3', 'crew-4'), { has });
    expect(r.params.actors.map((a) => a.exit ?? null)).toEqual([null, { atMs: MS - LEAVE_MS, to: 'left' }, null, null]);
    expect(r.params.actors[0]).toBe(p.actors[0]);
    expect(r.notes).toEqual(['1 person(s) walk off before the cut: the next shot of this place opens without them']);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
  });

  it('alone, or with as many people either way, by the nearer side; someone who walks on later in the next shot is not there at its cut', () => {
    expect(leaveBeforeCut(scene(HANGAR, [actor('a1', 'crew-1', 0.7)]), MS, next(), { has }).params.actors[0]!.exit).toEqual({ atMs: MS - LEAVE_MS, to: 'right' });
    const walksOnLater = scene(HANGAR, [{ ...actor('n1', 'crew-1', 0.7), enter: { atMs: 1500, from: 'left' } }]);
    expect(openingPeople(walksOnLater).size).toBe(0);
    expect(leaveBeforeCut(scene(HANGAR, [actor('a1', 'crew-1', 0.3)]), MS, walksOnLater, { has }).params.actors[0]!.exit).toEqual({ atMs: MS - LEAVE_MS, to: 'left' });
    // Walking on at the cut (timed by the first word), popping up later or already there: the next shot opens on them.
    const opens = scene(HANGAR, [
      { ...actor('n1', 'crew-1', 0.3), enter: { atMs: 200, from: 'left' } },
      { ...actor('n2', 'crew-2', 0.5), enter: { atMs: 2400, from: 'none' } },
      { ...actor('n3', 'crew-3', 0.7), enter: { atMs: 0, from: 'here' } },
    ]);
    expect([...openingPeople(opens)]).toEqual(['crew-1', 'crew-2', 'crew-3']);
  });

  it('sets off as soon as they have been seen after their last action; with no time for that, stays and says so', () => {
    const last = MS - LEAVE_MIN_MS - SEEN_MS - 50;
    const busy = actor('a2', 'crew-2', 0.7, { poses: [{ atMs: 0, sprite: sprite('crew-2') }, { atMs: last, sprite: sprite('crew-2', 'point') }] });
    expect(last + SEEN_MS).toBeGreaterThan(MS - LEAVE_MS);
    expect(leaveBeforeCut(scene(HANGAR, [actor('a1', 'crew-1', 0.3), busy]), MS, next('crew-1'), { has }).params.actors[1]!.exit).toEqual({ atMs: last + SEEN_MS, to: 'right' });
    const late = { ...busy, poses: [busy.poses[0]!, { atMs: MS - 500, sprite: sprite('crew-2', 'point') }] };
    const p = scene(HANGAR, [actor('a1', 'crew-1', 0.3), late]);
    const r = leaveBeforeCut(p, MS, next('crew-1'), { has });
    expect(r.params).toBe(p);
    expect(r.notes).toEqual(['a2 is still here at the cut though the next shot of this place opens without them: no time to walk off after their last action']);
    // A walk on by a side is over SIDE_WALK_MS after it sets off (KI-862): they are seen from then.
    const came = actor('a2', 'crew-2', 0.7, { enter: { atMs: 2000, from: 'right' } });
    expect(2000 + SIDE_WALK_MS + SEEN_MS).toBeGreaterThan(MS - LEAVE_MS);
    expect(leaveBeforeCut(scene(HANGAR, [actor('a1', 'crew-1', 0.3), came]), MS, next('crew-1'), { has }).params.actors[1]!.exit).toEqual({ atMs: 2000 + SIDE_WALK_MS + SEEN_MS, to: 'right' });
  });

  it('stands up first from a seated, kneeling or crouching pose (their base drawing, where the render has it)', () => {
    const seated = actor('a2', 'crew-2', 0.7, { poses: [{ atMs: 0, sprite: sprite('crew-2') }, { atMs: 1000, sprite: sprite('crew-2', 'seated-at-desk') }] });
    const r = leaveBeforeCut(scene(HANGAR, [actor('a1', 'crew-1', 0.3), seated]), MS, next('crew-1'), { has });
    expect(r.params.actors[1]!.poses).toEqual([...seated.poses, { atMs: MS - LEAVE_MS, sprite: sprite('crew-2') }]);
    expect(r.params.actors[1]!.exit).toEqual({ atMs: MS - LEAVE_MS, to: 'right' });
    // A pose drawn small is one too, by its own scale or the measured one.
    const reach = (o: { scale?: number }) => scene(HANGAR, [{ ...seated, poses: [seated.poses[0]!, { atMs: 1000, sprite: sprite('crew-2', 'reach'), ...o }] }]);
    expect(leaveBeforeCut(reach({ scale: 0.8 }), MS, next(), { has }).params.actors[0]!.poses).toHaveLength(3);
    expect(leaveBeforeCut(reach({}), MS, next(), { has, poseScale: (s) => (s.endsWith('/reach.png') ? 0.75 : undefined) }).params.actors[0]!.poses).toHaveLength(3);
    expect(leaveBeforeCut(reach({}), MS, next(), { has }).params.actors[0]!.poses).toHaveLength(2);
    // Without their base drawing they walk off as they are.
    const without = leaveBeforeCut(scene(HANGAR, [seated]), MS, next(), { has: () => false }).params.actors[0]!;
    expect([without.poses.length, without.exit]).toEqual([2, { atMs: MS - LEAVE_MS, to: 'right' }]);
  });

  it('brings forward an exit timed too late to be over by the cut (KI-729); an early one keeps its time', () => {
    const late = actor('a2', 'crew-2', 0.7, { exit: { atMs: MS - 300, to: 'right' } });
    const early = actor('a3', 'crew-3', 0.5, { exit: { atMs: 2000, to: 'left' } });
    const r = leaveBeforeCut(scene(HANGAR, [actor('a1', 'crew-1', 0.3), late, early]), MS, next('crew-1'), { has });
    expect(r.params.actors.map((a) => a.exit ?? null)).toEqual([null, { atMs: MS - LEAVE_MS, to: 'right' }, { atMs: 2000, to: 'left' }]);
    expect(r.notes).toEqual(['1 exit(s) brought forward to be over by the cut: the next shot of this place opens without them']);
  });

  it('someone the next shot of the place opens on stays to the cut, rather than go off and be back at it (KI-795)', () => {
    // Story 1 rebuilt: the crews walked off in SH004 (render 4's choreography) and were back in SH005, the same
    // hangar, from its first frame; the National Criminal Police officer walked off in SH015 and was back in SH016.
    const walks = actor('a1', 'crew-1', 0.3, { exit: { atMs: 2000, to: 'left' } });
    const pops = actor('a2', 'crew-2', 0.7, { exit: { atMs: MS - 300, to: 'none' } });
    const goes = actor('a3', 'crew-3', 0.5, { exit: { atMs: 2500, to: 'right' } });
    const p = scene(HANGAR, [walks, pops, goes]);
    const r = leaveBeforeCut(p, MS, next('crew-1', 'crew-2'), { has });
    expect(r.params.actors.map((a) => a.exit ?? null)).toEqual([null, null, { atMs: 2500, to: 'right' }]);
    expect(r.params.actors[0]).toEqual(actor('a1', 'crew-1', 0.3));
    expect(r.params.actors[2]).toBe(p.actors[2]);
    expect(r.notes).toEqual(['2 person(s) stay to the cut rather than go off and be back at it: the next shot of this place opens on them (KI-795)']);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    // Someone who walks on again later in the next shot is not there at its cut: they may go and come back.
    const later = scene(HANGAR, [{ ...actor('n1', 'crew-1', 0.3), enter: { atMs: 1500, from: 'left' } }]);
    expect(leaveBeforeCut(scene(HANGAR, [walks]), MS, later, { has }).params.actors[0]!.exit).toEqual({ atMs: 2000, to: 'left' });
    // Another place next, or nothing staged: their exit stands.
    expect(leaveBeforeCut(p, MS, scene(BASE, [actor('n1', 'crew-1', 0.3)]), { has }).params).toBe(p);
    // Of two copies of one drawing, the one the next shot opens on stays; the other goes as the choreography has it.
    const copies = scene(HANGAR, [actor('a1', 'crew-1', 0.3, { exit: { atMs: 2000, to: 'left' } }), actor('a2', 'crew-1', 0.7, { exit: { atMs: 2000, to: 'right' } })]);
    const one = leaveBeforeCut(copies, MS, scene(HANGAR, [actor('n1', 'crew-1', 0.65)]), { has });
    expect(one.params.actors.map((a) => a.exit ?? null)).toEqual([{ atMs: 2000, to: 'left' }, null]);
  });

  it('changes nothing before another place, or before anything but a stage', () => {
    const p = scene(HANGAR, [actor('a1', 'crew-1', 0.3), actor('a2', 'crew-2', 0.7)]);
    expect(leaveBeforeCut(p, MS, scene(BASE, [actor('n1', 'crew-1', 0.3)]), { has })).toEqual({ params: p, notes: [] });
    expect(leaveBeforeCut(p, MS, null, { has })).toEqual({ params: p, notes: [] });
  });

  it('of two copies of one drawing, the one the next shot does not open on walks off (KI-767)', () => {
    const p = scene(HANGAR, [actor('a1', 'crew-1', 0.3), actor('a2', 'crew-1', 0.7)]);
    const r = leaveBeforeCut(p, MS, scene(HANGAR, [actor('n1', 'crew-1', 0.65)]), { has });
    expect(r.params.actors.map((a) => a.exit ?? null)).toEqual([{ atMs: MS - LEAVE_MS, to: 'left' }, null]);
    // Both there in the next shot: no one walks off.
    expect(leaveBeforeCut(p, MS, scene(HANGAR, [actor('n1', 'crew-1', 0.2), actor('n2', 'crew-1', 0.9)]), { has }).params).toBe(p);
  });

  it('on a calm stage hops and lines are not drawn, so they hold no one back', () => {
    const p = scene(HANGAR, [actor('a1', 'crew-1', 0.3), actor('a2', 'crew-2', 0.7, { hops: [MS - 700], talk: [[MS - 1500, MS - 400]] })]);
    expect(leaveBeforeCut(p, MS, next('crew-1'), { has }).params).toBe(p);
    expect(leaveBeforeCut(p, MS, next('crew-1'), { has, calm: true }).params.actors[1]!.exit).toEqual({ atMs: MS - LEAVE_MS, to: 'right' });
  });
});

describe('nor for want of time: someone with no time to walk off before the cut walks off just after it (KI-792)', () => {
  const last = (actors: StageActor[], background = HANGAR) => ({ params: scene(background, actors), sceneMs: MS });
  const calm = { has, motion: 'calm' as const };
  // Render 4's SH122: the newspaper reader shrugs on the shot's last words, 665 ms before the cut, and SH015, the next
  // shot of the office, does not stage them.
  const shrug = actor('a2', 'reader', 0.62, { enter: { atMs: 0, from: 'here' }, poses: [{ atMs: 0, sprite: sprite('reader', 'magazine') }, { atMs: MS - 665, sprite: sprite('reader', 'shrug') }], hops: [MS - 665], flip: true });
  const stays = actor('a1', 'officer', 0.35, { enter: { atMs: 0, from: 'here' } });
  const note = (n = 1) => `${n} person(s) still here at the cut walk off just after it: the shot before had no time for them to walk off before it, and this shot does not stage them (KI-792)`;
  const vanish = '1 person(s) still here at the cut vanish at it: the shot before had no time for them to walk off, nor has this one';

  it('is still there at the cut, where they stood, facing as they did, in the pose they ended in, and sets off as soon as they have been seen after their last action', () => {
    const p = scene(HANGAR, [actor('n1', 'officer', 0.35, { enter: { atMs: 0, from: 'here' } }), actor('n2', 'crew-1', 0.8, { enter: { atMs: 900, from: 'right' } })]);
    const r = leaveAfterCut(p, MS, last([stays, shrug]), calm);
    expect(r.params.actors.slice(0, 2)).toEqual(p.actors);
    expect(r.params.actors).toHaveLength(3);
    // By the nearer side, the right; facing left, they turn to it as they set off, not at the cut but TURN_FROM after it.
    const out = r.params.actors[2]!;
    expect(out).toEqual({ id: 'a2-out', poses: [{ atMs: 0, sprite: sprite('reader', 'shrug') }, { atMs: TURN_FROM, sprite: sprite('reader', 'shrug') }], x: 0.62, y: 0.95, height: 0.5, enter: { atMs: 0, from: 'here' }, exit: { atMs: TURN_FROM, to: 'right' }, flip: true, turns: [TURN_FROM], hops: [], talk: [], zIndex: 10 });
    expect([facingAt(out, 0), facingAt(out, TURN_FROM)]).toEqual([true, false]);
    expect(r.notes).toEqual([note()]);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    // Seen 665 ms after the shrug by the cut, more than SEEN_MS: facing the way they go, they set off a beat after it.
    const facing = leaveAfterCut(p, MS, last([stays, { ...shrug, flip: false }]), calm).params.actors[2]!;
    expect([facing.exit, facing.turns]).toEqual([{ atMs: LEAVE_STEP_MS, to: 'right' }, undefined]);
    // Where the stage draws hops, a hop landing 150 ms before the cut is their last action: SEEN_MS after it, 250 ms after the cut.
    const hop = leaveAfterCut(p, MS, last([stays, { ...shrug, flip: false, hops: [MS - 500] }]), { has, motion: 'cartoon' });
    expect(hop.params.actors[2]!.exit).toEqual({ atMs: 250, to: 'right' });
  });

  it('the ways they may go: by the nearer side, then the other, each as soon as it may, then later; standing up first from a seated, kneeling or crouching pose', () => {
    const w = { from: LEAVE_STEP_MS, until: LEAVE_AFTER_MS, standsUp: false };
    const ways = afterCutWays(actor('a2-out', 'reader', 0.62, { flip: true }), w);
    const times = (to: 'left' | 'right') => ways.filter((x) => x.to === to).map((x) => x.atMs);
    expect(ways.slice(0, 2)).toEqual([{ atMs: TURN_FROM, to: 'right' }, { atMs: TURN_FROM + LEAVE_STEP_MS, to: 'right' }]);
    expect(times('right')).toEqual([300, 400, 500, 600, 700, 800, 900, 1000]);
    expect(times('left')).toEqual([100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]);
    expect(ways.findIndex((x) => x.to === 'left')).toBe(8);
    // Standing up, not at the cut either.
    expect(afterCutWays(actor('a2-out', 'reader', 0.62), { ...w, standsUp: true })[0]).toEqual({ atMs: TURN_FROM, to: 'right' });
    const seated = actor('a2', 'reader', 0.3, { poses: [{ atMs: 0, sprite: sprite('reader') }, { atMs: 1000, sprite: sprite('reader', 'seated-at-desk') }] });
    const up = leaveAfterCut(scene(HANGAR, []), MS, last([seated]), calm).params.actors[0]!;
    expect(up.poses).toEqual([{ atMs: 0, sprite: sprite('reader', 'seated-at-desk') }, { atMs: TURN_FROM, sprite: sprite('reader') }]);
    expect([up.exit, up.turns]).toEqual([{ atMs: TURN_FROM, to: 'left' }, [TURN_FROM]]);
    // Without their base drawing they walk off as they are.
    const as = leaveAfterCut(scene(HANGAR, []), MS, last([seated]), { ...calm, has: () => false }).params.actors[0]!;
    expect(as.poses.map((x) => x.sprite)).toEqual([sprite('reader', 'seated-at-desk'), sprite('reader', 'seated-at-desk')]);
  });

  it('their head is where it was at the cut, the pose they show drawn on its own (KI-817)', () => {
    // The pose they ended in is drawn with a sideways move (its head kept on the pose before it, KI-735): their head is
    // not where they stand. Walking off, they show the pose drawn on its own (its move is the shot before's), moved by
    // as much: 300 random stories jumped heads so at the cut by up to 1.1% of the frame.
    const moved: StageActor = { ...shrug, poses: [shrug.poses[0]!, { ...shrug.poses[1]!, dx: 0.1 }] };
    const head = 0.62 - (0.1 * 0.5) / (16 / 9);
    const out = leaveAfterCut(scene(HANGAR, []), MS, last([moved]), calm).params.actors[0]!;
    expect(out.poses).toEqual([{ atMs: 0, sprite: sprite('reader', 'shrug') }, { atMs: TURN_FROM, sprite: sprite('reader', 'shrug') }]);
    expect(out.x).toBeCloseTo(head, 9);
    // As the build draws them (each pose at its size with the head kept in place): standing up from a seat as they set
    // off, the head where it was at the cut and kept there as they stand up.
    const pic = new Map([[sprite('reader', 'seated-at-desk'), { x: 0.3, aspect: 0.9 }], [sprite('reader'), { x: 0.5, aspect: 0.5 }]]);
    const headAt = headPlaceOf((x) => pic.get(x));
    const dress = (xs: StageActor[]) => withHeadsKept(scene(HANGAR, xs), (x) => pic.get(x)).actors;
    const sat = dress([actor('a2', 'reader', 0.3, { enter: { atMs: 0, from: 'here' }, poses: [{ atMs: 0, sprite: sprite('reader') }, { atMs: 1000, sprite: sprite('reader', 'seated-at-desk') }] })])[0]!;
    expect(sat.poses[1]!.dx).toBeGreaterThan(0.1);
    const place = (x: StageActor, ms: number) => x.x + headAt({ height: x.height, flip: facingAt(x, ms) }, x.poses[poseIndexAt(x.poses, ms)]!);
    const up = leaveAfterCut(scene(HANGAR, []), MS, last([sat]), { ...calm, dress, headAt }).params.actors[0]!;
    expect(up.poses.map((x) => x.sprite)).toEqual([sprite('reader', 'seated-at-desk'), sprite('reader')]);
    for (const ms of [0, TURN_FROM - 1, TURN_FROM]) expect(place(up, ms)).toBeCloseTo(place(sat, MS - 1), 9);
  });

  it('changes nothing for someone this shot stages (later as well), someone who left before the cut, a person drawn twice, another place, a shot too short for the walk, or a shot that opens framed away from them', () => {
    const none = (p: RenderStageParams, l: ReturnType<typeof last> | null, sceneMs = MS) => {
      const r = leaveAfterCut(p, sceneMs, l, calm);
      expect(r.params).toBe(p);
      return r.notes;
    };
    const empty = scene(HANGAR, []);
    expect(none(scene(HANGAR, [actor('n1', 'reader', 0.62, { enter: { atMs: 2000, from: 'left' } })]), last([shrug]))).toEqual([]);
    expect(none(empty, last([{ ...shrug, exit: { atMs: 2000, to: 'right' } }]))).toEqual([]);
    expect(none(empty, last([shrug, { ...shrug, id: 'a3', x: 0.3 }]))).toEqual([]);
    // A copy of them that walked off before the cut has left: the one still there walks off after it (render 4's SH122).
    expect(leaveAfterCut(empty, MS, last([shrug, { ...shrug, id: 'a3', x: 0.3, exit: { atMs: 2000, to: 'left' } }]), calm).params.actors.map((a) => a.id)).toEqual(['a2-out']);
    expect(none(empty, last([shrug], BASE))).toEqual([]);
    expect(none(empty, null)).toEqual([]);
    expect(none(empty, last([shrug]), LEAVE_MIN_MS - 1)).toEqual([vanish]);
    expect(none(empty, last([shrug]), LEAVE_MIN_MS + LEAVE_STEP_MS - 1)).toEqual([vanish]);
    // Just long enough: by the side they face, a beat after the cut (a turn has no time).
    expect(leaveAfterCut(empty, LEAVE_MIN_MS + LEAVE_STEP_MS, last([shrug]), calm).params.actors[0]!.exit).toEqual({ atMs: LEAVE_STEP_MS, to: 'left' });
    // Pushed in on the left half of the place as it opens: no one sees them there, and no one sees them go (SH002).
    expect(none(scene(HANGAR, [], camera(2, -0.25)), last([shrug]))).toEqual(["1 person(s) still here at the cut not drawn: this shot opens framed away from where they stand"]);
  });

  it("counts those the shot, framed without them, leaves at the frame's edge until they go (KI-821)", () => {
    // Pushed in so the frame's right edge passes through them: their head is in the picture, so they are there at the
    // cut, cut at its edge until they turn and walk off (TURN_FROM after it). Counted; the wide shot holds them whole.
    const edge = "1 person(s) still here at the cut stand at the frame's edge until they go, cut or inside its margin: the shot is framed without them (KI-821)";
    const pushed = leaveAfterCut(scene(HANGAR, [], camera(2, -0.12)), MS, last([shrug]), calm);
    expect(pushed.params.actors.map((a) => [a.id, a.exit])).toEqual([['a2-out', { atMs: TURN_FROM, to: 'right' }]]);
    expect(pushed.notes).toEqual([note(), edge]);
    // Only while they are still here: the wide shot holds them whole until they set off, and walking out of the
    // picture after that is no fault of the framing.
    expect(leaveAfterCut(scene(HANGAR, []), MS, last([shrug]), calm).notes).toEqual([note()]);
  });

  it("take the first of their ways that is clear of the shot's people, who are staged as if they were not there", () => {
    // Render 4's SH015: the reader, still at the desk at the cut, faces left; an officer walks on from the right as the
    // shot's first word lands, 225 ms in, and another pops up to their left as its next lands, 600 ms in. Off by the
    // right, the nearer side, from TURN_FROM on, they pass the one walking on; off by the left a beat after the cut they
    // are past the other's spot first (at a walking pace, KI-862: popping up as the first word lands, they would pass
    // them).
    const look = { ...calm, aspect: () => 0.5 };
    const p = scene(HANGAR, [actor('a1', 'officer', 0.42, { enter: { atMs: 600, from: 'none' } }), actor('a2', 'crew-1', 0.781, { enter: { atMs: 225, from: 'right' } })]);
    const r = leaveAfterCut(p, MS, last([{ ...shrug, x: 0.657 }]), look);
    expect(r.params.actors.slice(0, 2)).toEqual(p.actors);
    expect(r.params.actors[2]!.exit).toEqual({ atMs: LEAVE_STEP_MS, to: 'left' });
    expect(passedBy(r.params.actors[2]!, r.params.actors, 'off', look)).toEqual([]);
    expect(passedBy(r.params.actors[1]!, r.params.actors, 'on', look)).toEqual([]);
    expect(r.notes).toEqual([note()]);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    // Someone of this shot standing where they stand: no way is clear, and they vanish at the cut as before.
    const blocked = '1 person(s) still here at the cut vanish at it: no way off just after it is clear of the people here';
    const on = scene(HANGAR, [actor('n1', 'crew-1', 0.66, { enter: { atMs: 0, from: 'here' } })]);
    expect(leaveAfterCut(on, MS, last([{ ...shrug, x: 0.657 }]), look)).toEqual({ params: on, notes: [blocked], blocked: 1 });
    // Nor where the shot keeps clear for the narrator.
    expect(leaveAfterCut(p, MS, last([{ ...shrug, x: 0.657 }]), { ...look, clear: () => false }).notes).toEqual([`${blocked} and of the narrator's corner`]);
    // Standing up moves with the way: blocked to the left, they stand up and set off to the right.
    const seated = actor('a2', 'reader', 0.3, { enter: { atMs: 0, from: 'here' }, poses: [{ atMs: 0, sprite: sprite('reader', 'seated-at-desk') }] });
    const up = leaveAfterCut(scene(HANGAR, [actor('a1', 'officer', 0.15, { enter: { atMs: 0, from: 'here' } })]), MS, last([seated]), look).params.actors[1]!;
    expect([up.exit, up.turns]).toEqual([{ atMs: TURN_FROM, to: 'right' }, undefined]);
    expect(up.poses).toEqual([{ atMs: 0, sprite: sprite('reader', 'seated-at-desk') }, { atMs: TURN_FROM, sprite: sprite('reader') }]);
  });

  it('stood on only as the drawings stand at each moment, and not by someone as close as they stood at the cut (KI-817)', () => {
    const look = { ...calm, aspect: () => 0.5 };
    const blocked = '1 person(s) still here at the cut vanish at it: no way off just after it is clear of the people here';
    const point = (dx: number) => [{ atMs: 0, sprite: sprite('officer') }, { atMs: 200, sprite: sprite('officer', 'point'), dx }];
    const officer = (x: number, o: Partial<StageActor> = {}) => actor('a1', 'officer', x, { enter: { atMs: 0, from: 'here' }, ...o });
    // Beside the reader at the cut, as the shot before stood them (closer than the overlap rule allows): the reader walks
    // off from there, by the side away from them.
    const near = leaveAfterCut(scene(HANGAR, [officer(0.6)]), MS, last([officer(0.6), shrug]), look);
    expect([near.notes, near.params.actors[1]!.exit]).toEqual([[note()], { atMs: TURN_FROM, to: 'right' }]);
    // Standing elsewhere at the cut, this shot has them there: the reader's every way is stood on, as before.
    expect(leaveAfterCut(scene(HANGAR, [officer(0.6)]), MS, last([officer(0.3), shrug]), look).notes).toEqual([blocked]);
    // Clear of the reader at the cut, they take a pose a moment in that moves its drawing away from them: the spacing
    // counts a pose's sideways move both ways, but it is drawn one way only, and the reader walks off. Moved towards
    // the reader, past the overlap rule while they still stand there, it blocks them.
    const away = leaveAfterCut(scene(HANGAR, [officer(0.49, { poses: point(-0.1) })]), MS, last([officer(0.49), shrug]), look);
    expect(away.notes).toEqual([note()]);
    expect(leaveAfterCut(scene(HANGAR, [officer(0.49, { poses: point(0.1) })]), MS, last([officer(0.49), shrug]), look).notes).toEqual([blocked]);
    // Walking on by a side, they stand at their spot NEAR_SPOT_WALK_MS after they set off (KI-862): by then the reader,
    // setting off a beat after the cut, has walked from theirs.
    const walking = (atMs: number) => scene(HANGAR, [officer(0.7, { enter: { atMs, from: 'right' } })]);
    const sets = (q: RenderStageParams) => leaveAfterCut(q, MS, last([shrug]), look).params.actors.map((a) => [a.id, a.enter, a.exit]);
    expect(sets(walking(LEAVE_STEP_MS))).toEqual([['a1', { atMs: LEAVE_STEP_MS, from: 'right' }, undefined], ['a2-out', { atMs: 0, from: 'here' }, { atMs: LEAVE_STEP_MS, to: 'left' }]]);
    // Popping up there as they set off, they stand too close: the newcomer comes on once the reader has walked away.
    expect(sets(scene(HANGAR, [officer(0.7, { enter: { atMs: LEAVE_STEP_MS, from: 'none' } })]))).toEqual([['a1', { atMs: LEAVE_STEP_MS + NEAR_SPOT_WALK_MS, from: 'none' }, undefined], ['a2-out', { atMs: 0, from: 'here' }, { atMs: LEAVE_STEP_MS, to: 'left' }]]);
  });

  it('two still here at the cut go one after the other: the one behind waits until the way is clear', () => {
    // Render 4's SH063: the reader and a staff member, side by side in the basement, both nearer the right; two robbers
    // pop up to their left 225 ms in. Walking off right together, the one behind slides into the one ahead.
    const look = { ...calm, aspect: () => 0.5 };
    const small = (id: string, who: string, x: number, o: Partial<StageActor> = {}) => actor(id, who, x, { height: 0.15, ...o });
    const p = scene(HANGAR, [small('a1', 'robber-1', 0.385, { enter: { atMs: 225, from: 'none' } }), small('a2', 'robber-2', 0.48, { enter: { atMs: 225, from: 'none' } })]);
    const r = leaveAfterCut(p, MS, last([small('a1', 'reader', 0.597, { enter: { atMs: 0, from: 'here' }, flip: true }), small('a2', 'staff', 0.524, { enter: { atMs: 0, from: 'here' } })]), look);
    const [ahead, behind] = [r.params.actors[2]!, r.params.actors[3]!];
    expect([ahead.id, ahead.exit]).toEqual(['a1-out', { atMs: TURN_FROM, to: 'right' }]);
    expect([behind.id, behind.exit!.to]).toEqual(['a2-out', 'right']);
    expect(behind.exit!.atMs).toBeGreaterThan(TURN_FROM);
    expect(passedBy(behind, r.params.actors, 'off', look)).toEqual([]);
    expect(passedBy(ahead, r.params.actors, 'off', look)).toEqual([]);
    expect(r.notes).toEqual([note(2)]);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
  });

  it('a walk passes someone it crosses between two frames, however narrow the two drawings', () => {
    // Render 4's SH063 rebuilt: the staff member walking off past the reader, drawn a thirtieth of the frame wide, crossed
    // them from one frame to the next without a frame of the two overlapping.
    const look = { motion: 'cartoon' as const, aspect: () => 0.1 };
    const walker = actor('a', 'staff', 0.5, { height: 0.15, enter: { atMs: 0, from: 'here' }, exit: { atMs: 300, to: 'right' } });
    const standing = actor('b', 'reader', 0.56, { height: 0.15, enter: { atMs: 0, from: 'here' } });
    expect(passedBy(walker, [walker, standing], 'off', look).map((a) => a.id)).toEqual(['b']);
  });

  it('in the scene builder: no one vanishes at the cut, the continuity check finds nothing there, and the shot is staged and framed as if they were not there', () => {
    const planned = (id: string, startMs: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
    const shots = (cam: { keys: StageCameraKey[] }) => [
      planned('SH001', 0, scene(HANGAR, [actor('a1', 'officer', 0.35), actor('a2', 'reader', 0.85, { poses: [{ atMs: 0, sprite: sprite('reader') }, { atMs: MS - 665, sprite: sprite('reader', 'shrug') }] })])),
      planned('SH002', MS, scene(HANGAR, [actor('n1', 'officer', 0.35, { enter: { atMs: 200, from: 'none' } })], cam)),
    ];
    const build = (cam: { keys: StageCameraKey[] }) => buildScenes({ planned: shots(cam), has, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: () => 0.5, places: { rooms: new Map(), vehicles: new Map() } });
    // The camera pushes in on the officer (at a camera's pace, KI-825): held in frame with them, the reader would have
    // pulled it back to 1.4.
    const built = build({ keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }, { atMs: 3500, zoom: 1.5, x: -0.1, y: 0, ease: 'smooth' }] });
    const [first, second] = built.final.map((x) => x.params as RenderStageParams);
    expect(first!.actors.find((a) => a.id === 'a2')!.exit).toBeUndefined();
    const out = second!.actors.find((a) => a.id === 'a2-out')!;
    expect(out.poses[0]!.sprite).toBe(sprite('reader', 'shrug'));
    expect(out.enter).toEqual({ atMs: 0, from: 'here' });
    // Facing the officer at the cut, they turn to the nearer side, the right, TURN_FROM after it.
    expect(facingAt(out, 0)).toBe(true);
    expect(out.exit).toEqual({ atMs: TURN_FROM, to: 'right' });
    expect(facingAt(out, TURN_FROM + 1)).toBe(false);
    expect(second!.camera.keys[1]!.zoom).toBe(1.5);
    expect(built.reports[1]!.notes).toEqual(expect.arrayContaining([note()]));
    const flags = (b: typeof built) => continuityFlags(b.final.map((x) => ({ id: x.id, template: x.template, startMs: x.startMs, endMs: x.endMs, params: x.params })));
    expect(flags(built).filter((f) => f.kind === 'VANISH')).toEqual([]);
    // Opening pushed in on the officer, away from the reader: no one sees them there, and no one is seen to vanish.
    const away = build({ keys: [{ atMs: 0, zoom: 2, x: -0.2, y: 0.2, ease: 'smooth' }] });
    expect((away.final[1]!.params as RenderStageParams).actors.map((a) => a.id)).toEqual(['n1']);
    expect(away.reports[1]!.notes).toEqual(expect.arrayContaining(['1 person(s) still here at the cut not drawn: this shot opens framed away from where they stand']));
    expect(flags(away).filter((f) => f.kind === 'VANISH')).toEqual([]);
    // Pushed in faster than a camera moves (KI-825): the shot cuts straight in on the officer, as if opened there.
    const fast = build({ keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }, { atMs: 2000, zoom: 1.5, x: -0.1, y: 0, ease: 'smooth' }] });
    expect((fast.final[1]!.params as RenderStageParams).camera.keys).toHaveLength(1);
    expect((fast.final[1]!.params as RenderStageParams).camera.keys[0]!.zoom).toBe(1.5);
    expect((fast.final[1]!.params as RenderStageParams).actors.map((a) => a.id)).toEqual(['n1']);
    expect(fast.reports[1]!.notes).toEqual(expect.arrayContaining([expect.stringContaining('(a cut in) (KI-825)'), '1 person(s) still here at the cut not drawn: this shot opens framed away from where they stand']));
    expect(flags(fast).filter((f) => f.kind === 'VANISH' || f.kind === 'WHIP' || f.kind === 'REFRAME')).toEqual([]);
  });
});

describe('nor for want of room: whoever this shot brings on where someone still here at the cut stands, or past them, comes on once they have gone (KI-815)', () => {
  const last = (actors: StageActor[]) => ({ params: scene(HANGAR, actors), sceneMs: MS });
  const look = { has, motion: 'calm' as const, aspect: () => 0.5 };
  // Still here at the cut, their last action `beforeCut` ms before it: they may set off SEEN_MS after it (KI-792).
  const late = (id: string, who: string, x: number, beforeCut: number) =>
    actor(id, who, x, { enter: { atMs: 0, from: 'here' }, flip: true, poses: [{ atMs: 0, sprite: sprite(who) }, { atMs: MS - beforeCut, sprite: sprite(who, 'shrug') }] });
  const walk = (n = 1) => `${n} person(s) still here at the cut walk off just after it: the shot before had no time for them to walk off before it, and this shot does not stage them (KI-792)`;
  const waited = '1 person(s) this shot brings on where someone still here at the cut stands, or past them, come on a moment later, once they have gone (KI-815)';
  const blocked = '1 person(s) still here at the cut vanish at it: no way off just after it is clear of the people here';
  const passing = (all: readonly StageActor[]) => all.flatMap((a) => [...passedBy(a, all, 'on', look), ...passedBy(a, all, 'off', look)].map((b) => `${a.id} past ${b.id}`));

  it('every order of a few people is tried, the order they stood in first', () => {
    expect(orderings([1, 2, 3])).toEqual([[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]]);
    expect([orderings([]), orderings(['a'])]).toEqual([[[]], [['a']]]);
    expect(orderings(Array.from({ length: MAX_ORDERED }, (_, k) => k))).toHaveLength(24);
  });

  it('two still here at the cut go in the order that lets both walk off', () => {
    // The staff member may set off a beat after the cut, the reader, nearer the left, not until 300 ms after it. The
    // staff member first, walking off left at once past the reader still standing, leaves the reader no way off; the
    // reader first, the staff member walks off behind them.
    const r = leaveAfterCut(scene(HANGAR, []), MS, last([late('a1', 'staff', 0.4, 300), late('a2', 'reader', 0.15, 100)]), look);
    expect(r.params.actors.map((a) => [a.id, a.exit])).toEqual([['a2-out', { atMs: 300, to: 'left' }], ['a1-out', { atMs: 300, to: 'left' }]]);
    expect(r.notes).toEqual([walk(2)]);
    expect(passing(r.params.actors)).toEqual([]);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
  });

  it('two still here at the cut walk off with a newcomer waiting for them, rather than one of them pop away (KI-862)', () => {
    // Both may set off a beat after the cut, the one nearer the middle facing left, the other facing right, as someone
    // walks on from the left to stand between them. Walking off right one after the other, the newcomer waits for
    // them; the newcomer coming on as staged leaves the first of them only popping away where they stand.
    const { flip: _flip, ...facingRight } = late('a1', 'reader', 0.22, 665);
    const r = leaveAfterCut(scene(HANGAR, [actor('n1', 'crew-1', 0.44, { enter: { atMs: 100, from: 'left' } })]), MS, last([late('a0', 'staff', 0.52, 665), facingRight]), look);
    expect(r.params.actors.map((a) => [a.id, a.enter, a.exit])).toEqual([
      ['n1', { atMs: 300, from: 'left' }, undefined],
      ['a0-out', { atMs: 0, from: 'here' }, { atMs: 300, to: 'right' }],
      ['a1-out', { atMs: 0, from: 'here' }, { atMs: 400, to: 'right' }],
    ]);
    expect(r.notes).toEqual([walk(2), waited]);
    expect(passing(r.params.actors)).toEqual([]);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
  });

  it('someone this shot pops up as it opens where one of them stands comes on once they have gone', () => {
    // Render 4's SH015 (the KI-792 test's), the officer popping up on the reader's spot as the shot opens: no way off is
    // clear of them, nor popping away where they stand.
    const p = scene(HANGAR, [actor('n1', 'crew-1', 0.66)]);
    const r = leaveAfterCut(p, MS, last([late('a2', 'reader', 0.657, 665)]), look);
    // Once their walk off has taken them from the spot (KI-862: a walking pace).
    expect(r.params.actors[0]).toEqual({ ...p.actors[0]!, enter: { atMs: LEAVE_STEP_MS + NEAR_SPOT_WALK_MS, from: 'none' } });
    expect([r.params.actors[1]!.id, r.params.actors[1]!.exit]).toEqual(['a2-out', { atMs: LEAVE_STEP_MS, to: 'left' }]);
    expect(r.notes).toEqual([walk(), waited]);
    expect(passing(r.params.actors)).toEqual([]);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    // Walking off as late as LEAVE_AFTER_MS after the cut (what the shot keeps clear for the narrator has their walk off
    // until then), the newcomer still comes on once they have gone: as late as LEAVE_AFTER_MS + NEAR_SPOT_WALK_MS.
    const clear = (a: StageActor) => a.id !== 'a2-out' || (a.exit?.atMs ?? 0) >= LEAVE_AFTER_MS;
    const q = leaveAfterCut(p, MS, last([late('a2', 'reader', 0.657, 665)]), { ...look, clear });
    expect(q.params.actors.map((a) => [a.id, a.enter, a.exit])).toEqual([
      ['n1', { atMs: LEAVE_AFTER_MS + NEAR_SPOT_WALK_MS, from: 'none' }, undefined],
      ['a2-out', { atMs: 0, from: 'here' }, { atMs: LEAVE_AFTER_MS, to: 'right' }],
    ]);
    expect(q.notes).toEqual([walk(), waited]);
  });

  it('someone this shot walks on past where one of them stands comes on once they have gone, by no walk passing anyone, or the narrator, it did not as staged', () => {
    const n1 = actor('n1', 'crew-1', 0.45, { enter: { atMs: 0, from: 'right' } });
    const reader = late('a2', 'reader', 0.62, 100);
    const r = leaveAfterCut(scene(HANGAR, [n1]), MS, last([reader]), look);
    // A beat later, their walk on (at a walking pace, KI-862) is past the reader's spot once the reader has set off.
    expect(r.params.actors.map((a) => [a.id, a.enter, a.exit])).toEqual([['n1', { atMs: 100, from: 'right' }, undefined], ['a2-out', { atMs: 0, from: 'here' }, { atMs: 300, to: 'left' }]]);
    expect(r.notes).toEqual([walk(), waited]);
    expect(passing(r.params.actors)).toEqual([]);
    // Their walk on is done SIDE_WALK_MS after they set off (KI-862): a pose of theirs before then is timed by it.
    const posing = (atMs: number) => scene(HANGAR, [{ ...n1, poses: [{ atMs: 0, sprite: sprite('crew-1') }, { atMs, sprite: sprite('crew-1', 'point') }] }]);
    expect(leaveAfterCut(posing(100 + SIDE_WALK_MS - 50), MS, last([reader]), look).notes).toEqual([blocked]);
    expect(leaveAfterCut(posing(100 + SIDE_WALK_MS), MS, last([reader]), look).notes).toEqual([walk(), waited]);
    // Later, their walk on would pass someone popping up by the right edge as it goes (as staged, it is by then gone
    // by): they come on as staged, and the reader vanishes at the cut as before.
    const p = scene(HANGAR, [n1, actor('n2', 'crew-2', 0.9, { enter: { atMs: 200, from: 'none' } })]);
    expect(leaveAfterCut(p, MS, last([reader]), look)).toEqual({ params: p, notes: [blocked], blocked: 1 });
    // Nor where it would pass what the shot keeps clear for the narrator and did not as staged.
    const corner = (a: StageActor) => a.id !== 'n1' || a.enter.atMs === 0;
    expect(leaveAfterCut(scene(HANGAR, [n1]), MS, last([reader]), { ...look, clear: corner }).notes).toEqual([`${blocked} and of the narrator's corner`]);
  });

  it('not someone the shot may time by their coming on, nor one on too briefly after, nor one already here: the one still here vanishes at the cut as before', () => {
    const on = (o: Partial<StageActor>, q: Partial<RenderStageParams> = {}) =>
      leaveAfterCut(RenderStageParams.parse({ ...scene(HANGAR, [actor('n1', 'crew-1', 0.66, o)]), ...q }), MS, last([late('a2', 'reader', 0.657, 665)]), look).notes;
    // Their pose, turn, hop or line before their entrance is done (actionMs after they would come on): once the reader's
    // walk off has taken them from the spot (KI-862: at a walking pace), else once the reader, popping away where they
    // stand, has gone (KI-814).
    const at = LEAVE_STEP_MS + NEAR_SPOT_WALK_MS;
    const by = at + STAGE_MOTION.actionMs;
    const byPop = LEAVE_STEP_MS + NEAR_SPOT_MS + STAGE_MOTION.actionMs;
    const popped = '1 person(s) still here at the cut pop away where they stand just after it: no way off is clear of the people here (KI-814)';
    // Timed before either is done, before the walk off is, or after both.
    const tiers = (make: (ms: number) => [Partial<StageActor>, Partial<RenderStageParams>?]) => [byPop - 1, by - 1, by].map((ms) => on(...make(ms)));
    const each = [[blocked], [popped, waited], [walk(), waited]];
    const point = (atMs: number) => ({ poses: [{ atMs: 0, sprite: sprite('crew-1') }, { atMs, sprite: sprite('crew-1', 'point') }] });
    for (const own of [point, (t: number) => ({ turns: [t] }), (t: number) => ({ hops: [t] }), (t: number) => ({ talk: [[t, t + 500]] as [number, number][] })]) expect(tiers((t) => [own(t)])).toEqual(each);
    // The pose they come on in (from their entrance) comes on with them, later (KI-817); one after it is theirs.
    expect(on({ enter: { atMs: 100, from: 'none' }, ...point(100) })).toEqual([walk(), waited]);
    expect(on({ enter: { atMs: 100, from: 'none' }, ...point(101) })).toEqual([blocked]);
    // On for less than LEAVE_MIN_MS after.
    expect(tiers((t) => [{ exit: { atMs: t - STAGE_MOTION.actionMs + LEAVE_MIN_MS, to: 'none' } }])).toEqual(each);
    // A thought shown, from the first frame as well (it points at someone); a shape, word or object coming on or
    // moving, or the camera moving, before their entrance is done.
    const shape = { id: 's1', kind: 'bubble' as const, x: 0.7, y: 0.3, w: 0.1, h: 0.1, atMs: 0, rotationKeys: [], zIndex: 30 };
    expect(on({}, { shapes: [shape] })).toEqual([blocked]);
    expect(on({}, { shapes: [{ ...shape, kind: 'rect' }] })).toEqual([walk(), waited]);
    expect(tiers((t) => [{}, { shapes: [{ ...shape, kind: 'rect', atMs: t }] }])).toEqual(each);
    expect(tiers((t) => [{}, { shapes: [{ ...shape, kind: 'rect', rotationKeys: [{ atMs: t, rotation: 10, ease: 'smooth' }] }] }])).toEqual(each);
    expect(tiers((t) => [{}, { pops: [{ atMs: t, x: 0.5, y: 0.3, text: 'Hey!', size: 60, colour: '#000000', rotation: 0 }] }])).toEqual(each);
    const prop = { id: 'p1', sprite: 'cast/props/bag.png', height: 0.1, keys: [{ atMs: 0, x: 0.2, y: 0.9 }], arc: 0, zIndex: 5 };
    expect(on({}, { props: [prop] })).toEqual([walk(), waited]);
    expect(tiers((t) => [{}, { props: [{ ...prop, keys: [...prop.keys, { atMs: t, x: 0.25, y: 0.9 }] }] }])).toEqual(each);
    expect(tiers((t) => [{}, { camera: { keys: [...camera().keys, { atMs: t, zoom: 1.2, x: 0, y: 0, ease: 'smooth' }] } }])).toEqual(each);
    // Already here as the shot opens (KI-792's).
    expect(on({ enter: { atMs: 0, from: 'here' } })).toEqual([blocked]);
  });

  it('someone of the shot before who comes back as this one opens still comes on at the cut (within AT_THE_CUT_MS), as walkBackOn and the continuity check take them', () => {
    // Crew-1 walked off during the shot before, and this one has them pop up again as it opens where the reader stands.
    const away = actor('a1', 'crew-1', 0.2, { enter: { atMs: 0, from: 'here' }, exit: { atMs: 1000, to: 'left' } });
    const p = scene(HANGAR, [actor('n1', 'crew-1', 0.66)]);
    const soon = leaveAfterCut(p, MS, last([away, late('a2', 'reader', 0.657, 665)]), look);
    // Back at the cut (within AT_THE_CUT_MS) only once the reader, popping away where they stand, has gone: their walk
    // off (at a walking pace, KI-862) takes them from the spot too late for it.
    const popped = '1 person(s) still here at the cut pop away where they stand just after it: no way off is clear of the people here (KI-814)';
    expect([soon.params.actors[0]!.enter, soon.notes]).toEqual([{ atMs: LEAVE_STEP_MS + NEAR_SPOT_MS, from: 'none' }, [popped, waited]]);
    // The reader may only set off 350 ms after the cut, their spot clear AT_THE_CUT_MS after it popping away: crew-1
    // would be back after the cut, not at it. Someone new to the place comes on once the reader's walk off has taken
    // them from it (850 ms, on the next LEAVE_STEP_MS).
    const reader = late('a2', 'reader', 0.657, 50);
    expect(leaveAfterCut(p, MS, last([away, reader]), look)).toEqual({ params: p, notes: [blocked], blocked: 1 });
    const fresh = scene(HANGAR, [actor('n1', 'crew-3', 0.66)]);
    expect(350 + NEAR_SPOT_WALK_MS).toBe(850);
    expect(leaveAfterCut(fresh, MS, last([away, reader]), look).params.actors[0]!.enter).toEqual({ atMs: 900, from: 'none' });
  });

  it('in the scene builder: the newcomer comes on once they have gone, and the continuity check finds no one vanishing at the cut', () => {
    const planned = (id: string, startMs: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
    const build = (newcomer: StageActor) =>
      buildScenes({
        planned: [
          planned('SH001', 0, scene(HANGAR, [actor('a1', 'officer', 0.35), actor('a2', 'reader', 0.85, { poses: [{ atMs: 0, sprite: sprite('reader') }, { atMs: MS - 100, sprite: sprite('reader', 'shrug') }] })])),
          planned('SH002', MS, scene(HANGAR, [actor('n1', 'officer', 0.35, { enter: { atMs: 200, from: 'none' } }), newcomer])),
        ],
        has,
        anchorPath: null,
        ambient: new Map(),
        surfaces: new Map(),
        maxHold: 60_000,
        motion: 'calm',
        spriteAspect: () => 0.5,
        places: { rooms: new Map(), vehicles: new Map() },
      });
    // One popping up where they stand walks on instead, by the side the reader leaves by (KI-827).
    for (const [newcomer, enter] of [
      // Once the reader's walk off (at a walking pace, KI-862) has taken them from the spot: 300 + NEAR_SPOT_WALK_MS.
      [actor('n2', 'crew-1', 0.85, { enter: { atMs: 200, from: 'none' } }), { atMs: 300 + NEAR_SPOT_WALK_MS, from: 'right' }],
      // Walking on by the side the reader goes off by, once they are off it (at a walking pace, KI-862).
      [actor('n2', 'crew-1', 0.6, { enter: { atMs: 0, from: 'right' } }), { atMs: 700, from: 'right' }],
    ] as const) {
      const built = build(newcomer);
      const second = built.final[1]!.params as RenderStageParams;
      expect(second.actors.find((a) => a.id === 'n2')!.enter).toEqual(enter);
      expect(second.actors.find((a) => a.id === 'a2-out')!.exit).toEqual({ atMs: 300, to: 'right' });
      expect(built.reports[1]!.notes).toEqual(expect.arrayContaining([walk(), waited]));
      expect(continuityFlags(built.final.map((x) => ({ id: x.id, template: x.template, startMs: x.startMs, endMs: x.endMs, params: x.params })))).toEqual([]);
    }
  });
});

describe('nor out and back: someone the next shot of the place has back where they stand as it opens stays through this one (KI-811)', () => {
  const last = (actors: StageActor[], background = HANGAR) => ({ params: scene(background, actors), sceneMs: MS });
  const ahead = (p: RenderStageParams, sceneMs = MS) => ({ params: p, sceneMs });
  const calm = { has, motion: 'calm' as const };
  // The p24 stress test's trial 33: the robber on the depot roof ends a shot with no time to walk off before the cut,
  // the next shot of the roof does not stage them, and the one after has them pop up where they stood as it opens.
  const shrug = actor('a2', 'reader', 0.62, { enter: { atMs: 0, from: 'here' }, poses: [{ atMs: 0, sprite: sprite('reader', 'magazine') }, { atMs: MS - 665, sprite: sprite('reader', 'shrug') }], hops: [MS - 665], flip: true });
  const back = (o: Partial<StageActor> = {}) => actor('b2', 'reader', 0.62, { poses: [{ atMs: 0, sprite: sprite('reader', 'shrug') }], flip: true, ...o });
  const stay = '1 person(s) still here at the cut stay through this shot: the next shot of this place has them where they stand as it opens (KI-811)';
  const walk = '1 person(s) still here at the cut walk off just after it: the shot before had no time for them to walk off before it, and this shot does not stage them (KI-792)';
  const empty = scene(HANGAR, []);

  it('they stay where they stood, as they were, the whole shot, and the next shot has them there from its first frame', () => {
    const p = scene(HANGAR, [actor('n1', 'officer', 0.25, { enter: { atMs: 0, from: 'here' } })]);
    const r = leaveAfterCut(p, MS, last([shrug]), { ...calm, next: ahead(scene(HANGAR, [actor('n9', 'crew-1', 0.2), back()])) });
    expect(r.params.actors.slice(0, 1)).toEqual(p.actors);
    expect(r.params.actors[1]).toEqual({ id: 'a2-out', poses: [{ atMs: 0, sprite: sprite('reader', 'shrug') }], x: 0.62, y: 0.95, height: 0.5, enter: { atMs: 0, from: 'here' }, flip: true, hops: [], talk: [], zIndex: 10 });
    expect(r.notes).toEqual([stay]);
    expect(r.next!.actors).toEqual([actor('n9', 'crew-1', 0.2), { ...back(), enter: { atMs: 0, from: 'here' } }]);
    expect(RenderStageParams.safeParse(r.params).success && RenderStageParams.safeParse(r.next).success).toBe(true);
    // Popping up a beat in, within AT_THE_CUT_MS, they are there from the first frame too.
    const later = leaveAfterCut(p, MS, last([shrug]), { ...calm, next: ahead(scene(HANGAR, [back({ enter: { atMs: AT_THE_CUT_MS - 100, from: 'none' } })])) });
    expect([later.params.actors[1]!.exit, later.next!.actors[0]!.enter]).toEqual([undefined, { atMs: 0, from: 'here' }]);
    // In a shot too short to walk off in, they stay all the same, rather than vanish at the cut.
    const short = leaveAfterCut(p, LEAVE_MIN_MS - 1, last([shrug]), { ...calm, next: ahead(scene(HANGAR, [back()])) });
    expect([short.params.actors.length, short.notes]).toEqual([2, [stay]]);
    // On a stage that already draws as many people as it can, they can neither stay nor walk off.
    const crowd = scene(HANGAR, Array.from({ length: RENDER_LIMITS.stage.maxActors }, (_, k) => actor(`c${k}`, `crew-${k + 1}`, 0.05 + 0.075 * k, { enter: { atMs: 0, from: 'here' } })));
    const full = leaveAfterCut(crowd, MS, last([shrug]), { ...calm, next: ahead(scene(HANGAR, [back()])) });
    expect([full.params, full.next, full.notes]).toEqual([crowd, undefined, ['1 person(s) still here at the cut vanish at it: this shot already draws as many people as a stage can']]);
  });

  it('they stay with their head where it was at the cut, and the next shot has them where they stand', () => {
    // The pose they show at the cut is drawn with a sideways move (the head kept in place, KI-726): their head is not
    // where they stand. Staying, they show the pose drawn on its own, moved by as much; the next shot has them where
    // their head was.
    const moved: StageActor = { ...shrug, poses: [shrug.poses[0]!, { ...shrug.poses[1]!, dx: 0.1 }] };
    const head = 0.62 - (0.1 * 0.5) / (16 / 9);
    const r = leaveAfterCut(empty, MS, last([moved]), { ...calm, next: ahead(scene(HANGAR, [back({ x: head })])) });
    expect([r.notes, r.params.actors[0]!.poses]).toEqual([[stay], [{ atMs: 0, sprite: sprite('reader', 'shrug') }]]);
    expect(r.params.actors[0]!.x).toBeCloseTo(head, 9);
    expect(r.next!.actors[0]!.x).toBeCloseTo(head, 9);
    // The next shot has them back where they stood, not where their head was: elsewhere, so they walk off.
    expect(leaveAfterCut(empty, MS, last([moved]), { ...calm, next: ahead(scene(HANGAR, [back()])) }).notes).toEqual([walk]);
    // A hair off where they stand (the same place), it has them where they stand, not where it had them pop up.
    const near = leaveAfterCut(empty, MS, last([shrug]), { ...calm, next: ahead(scene(HANGAR, [back({ x: 0.6205 })])) });
    expect([near.notes, near.next!.actors[0]!.x]).toEqual([[stay], 0.62]);
    // Its later poses are drawn where it drew them (KI-819): the shots of the place after it were built from there. A
    // hair off, each is moved sideways by as much, the way they face.
    const pointing = (dx?: number) => back({ x: 0.6205, poses: [{ atMs: 0, sprite: sprite('reader', 'shrug') }, { atMs: 1500, sprite: sprite('reader', 'point'), ...(dx === undefined ? {} : { dx }) }] });
    const drawn = leaveAfterCut(empty, MS, last([shrug]), { ...calm, next: ahead(scene(HANGAR, [pointing()])) });
    const t = drawn.next!.actors[0]!;
    expect([drawn.notes, t.x, t.poses]).toEqual([[stay], 0.62, [{ atMs: 0, sprite: sprite('reader', 'shrug') }, { atMs: 1500, sprite: sprite('reader', 'point'), dx: -0.002 }]]);
    // (A pose's move is kept to a thousandth of their height.)
    expect(Math.abs(t.x + (0.002 * 0.5) / (16 / 9) - 0.6205)).toBeLessThan((0.0005 * 0.5) / (16 / 9));
    // One it drew further from where they stand than a pose is ever moved (MAX_POSE_SHIFT): they walk off as before.
    expect(leaveAfterCut(empty, MS, last([shrug]), { ...calm, next: ahead(scene(HANGAR, [pointing(0.3)])) }).notes).toEqual([walk]);
  });

  it('there from its first frame as they stood, they take the next shot’s own pose and facing a snap after the cut, or as it had them pop up', () => {
    const point = sprite('reader', 'point');
    const there = (b: StageActor, sceneMs = MS) => {
      const r = leaveAfterCut(empty, MS, last([shrug]), { ...calm, next: ahead(scene(HANGAR, [b]), sceneMs) });
      expect([r.notes, r.params.actors[0]!.exit]).toEqual([[stay], undefined]);
      const t = r.next!.actors[0]!;
      expect([t.enter, t.x, t.flip]).toEqual([{ atMs: 0, from: 'here' }, 0.62, true]);
      return [t.poses.map((x) => [x.atMs, x.sprite.split('/').pop()]), t.turns];
    };
    // Its drawing's base pose is the plan's placeholder: they keep theirs (as whoever is already here does, KI-762), up to
    // its next pose, or till they walk off.
    expect(there(back({ poses: [{ atMs: 0, sprite: sprite('reader') }, { atMs: 1500, sprite: point }] }))).toEqual([[[0, 'shrug.png'], [1500, 'point.png']], undefined]);
    expect(there(back({ poses: [{ atMs: 0, sprite: sprite('reader') }], exit: { atMs: 3000, to: 'left' } }))).toEqual([[[0, 'shrug.png']], undefined]);
    // Still here at its end, they end it in the drawing it had them end it in: the shots of the place after it were built
    // so (the pose they come on in at its next cut), a snap after the cut at the soonest.
    expect(there(back({ poses: [{ atMs: 0, sprite: sprite('reader') }] }))).toEqual([[[0, 'shrug.png'], [400, 'base.png']], undefined]);
    expect(there(back({ enter: { atMs: 400, from: 'none' }, poses: [{ atMs: 0, sprite: sprite('reader', 'shrug') }, { atMs: 200, sprite: sprite('reader') }] }))).toEqual([[[0, 'shrug.png'], [400, 'base.png']], undefined]);
    // In the drawing they stand in, they are as it had them, its later poses and all.
    expect(there(back({ poses: [{ atMs: 0, sprite: sprite('reader', 'shrug') }, { atMs: 1500, sprite: point }] }))).toEqual([[[0, 'shrug.png'], [1500, 'point.png']], undefined]);
    // Seated through it, they sit on in the drawing they sat in (KI-762), the shot ending them in it, else in its own.
    const sat = (b: StageActor) => {
      const r = leaveAfterCut(empty, MS, last([{ ...shrug, poses: [{ atMs: 0, sprite: sprite('reader', 'sitting') }] }]), { ...calm, seated: (x) => x.includes('sitting'), next: ahead(scene(HANGAR, [b])) });
      expect(r.notes).toEqual([stay]);
      return r.next!.actors[0]!.poses.map((x) => [x.atMs, x.sprite.split('/').pop()]);
    };
    expect(sat(back({ poses: [{ atMs: 0, sprite: sprite('reader', 'sitting-desk') }, { atMs: 2000, sprite: sprite('reader', 'sitting') }] }))).toEqual([[0, 'sitting.png']]);
    expect(sat(back({ poses: [{ atMs: 0, sprite: sprite('reader', 'sitting-desk') }] }))).toEqual([[0, 'sitting.png'], [400, 'sitting-desk.png']]);
    // A pose of its own, a snap after the cut; popping up later, then.
    expect(there(back({ poses: [{ atMs: 0, sprite: point }] }))).toEqual([[[0, 'shrug.png'], [400, 'point.png']], undefined]);
    expect(there(back({ enter: { atMs: 500, from: 'none' }, poses: [{ atMs: 0, sprite: point }] }))).toEqual([[[0, 'shrug.png'], [500, 'point.png']], undefined]);
    // Facing the other way: they turn then, with its later poses and turns as it has them.
    expect(there(back({ flip: false }))).toEqual([[[0, 'shrug.png']], [400]]);
    expect(there(back({ enter: { atMs: 400, from: 'none' }, turns: [200] }))).toEqual([[[0, 'shrug.png']], [400]]);
    expect(there(back({ flip: false, poses: [{ atMs: 0, sprite: point }, { atMs: 1500, sprite: sprite('reader') }], turns: [2000] }))).toEqual([[[0, 'shrug.png'], [400, 'point.png'], [1500, 'base.png']], [400, 2000]]);
    // Its pose and facing taken, they are as it had them from then on.
    const b = back({ flip: false, poses: [{ atMs: 0, sprite: point }, { atMs: 1500, sprite: sprite('reader') }], turns: [2000] });
    const t = leaveAfterCut(empty, MS, last([shrug]), { ...calm, next: ahead(scene(HANGAR, [b])) }).next!.actors[0]!;
    for (const ms of [400, 1000, 1500, 1999, 2000, 3999]) expect([t.poses[poseIndexAt(t.poses, ms)]!.sprite, facingAt(t, ms)]).toEqual([b.poses[poseIndexAt(b.poses, ms)]!.sprite, facingAt(b, ms)]);
    // The plan's size for its pose is for where it had them: each pose is drawn at its size where they stand (`dress`,
    // the build's, the head kept), in this shot and the next. Each later pose is drawn where the next shot drew it (the
    // shots after it were built from there, KI-819): its sideways move from where they stand.
    const sized = back({ poses: [{ atMs: 0, sprite: point, dx: 0.002, scale: 0.9 }] });
    const plain = leaveAfterCut(empty, MS, last([shrug]), { ...calm, next: ahead(scene(HANGAR, [sized])) });
    expect([plain.notes, plain.next!.actors[0]!.poses]).toEqual([[stay], [{ atMs: 0, sprite: sprite('reader', 'shrug') }, { atMs: 400, sprite: point, dx: 0.002 }]]);
    const dress = (xs: StageActor[]) => xs.map((x) => ({ ...x, poses: x.poses.map((q) => ({ ...q, scale: 0.8 })) }));
    const drawn = leaveAfterCut(empty, MS, last([shrug]), { ...calm, dress, next: ahead(scene(HANGAR, [sized])) });
    expect([drawn.notes, drawn.params.actors[0]!.poses, drawn.next!.actors[0]!.poses]).toEqual([[stay], [{ atMs: 0, sprite: sprite('reader', 'shrug'), scale: 0.8 }], [{ atMs: 0, sprite: sprite('reader', 'shrug'), scale: 0.8 }, { atMs: 400, sprite: point, scale: 0.8, dx: 0.002 }]]);
  });

  it('they walk off as before where the next shot has them elsewhere, on another floor line or size, walking on, too late, twice, with no room for its pose, from a seat, or is of another place', () => {
    const point = sprite('reader', 'point');
    const walks = (next: RenderStageParams, o: { sceneMs?: number; seated?: (sprite: string) => boolean } = {}) => {
      const r = leaveAfterCut(empty, MS, last([shrug]), { ...calm, next: ahead(next, o.sceneMs), ...(o.seated ? { seated: o.seated } : {}) });
      expect([r.next, r.notes]).toEqual([undefined, [walk]]);
      return r.params.actors[0]!.exit!.to;
    };
    const sides = [
      walks(scene(HANGAR, [back({ x: 0.5 })])),
      walks(scene(HANGAR, [back({ y: 0.9 })])),
      walks(scene(HANGAR, [back({ height: 0.6 })])),
      walks(scene(HANGAR, [back({ enter: { atMs: 0, from: 'left' } })])),
      walks(scene(HANGAR, [back({ enter: { atMs: AT_THE_CUT_MS, from: 'none' } })])),
      walks(scene(HANGAR, [back(), back({ id: 'b3', x: 0.2 })])),
      // Its next pose, turn or walk off, or its end, too soon after the pose or facing they take (MOVED_POSE_MS).
      walks(scene(HANGAR, [back({ poses: [{ atMs: 0, sprite: point }, { atMs: 550, sprite: sprite('reader') }] })])),
      walks(scene(HANGAR, [back({ flip: false, turns: [550] })])),
      walks(scene(HANGAR, [back({ poses: [{ atMs: 0, sprite: point }], exit: { atMs: 550, to: 'right' } })])),
      walks(scene(HANGAR, [back({ poses: [{ atMs: 0, sprite: point }] })]), { sceneMs: 550 }),
      // Standing at the cut and seated as the next shot opens, or the other way round: their chair would come or go.
      walks(scene(HANGAR, [back({ poses: [{ atMs: 0, sprite: sprite('reader', 'sitting') }] })]), { seated: (x) => x.includes('sitting') }),
      // More poses or turns than a stage takes, with the pose or the facing they come on in.
      walks(scene(HANGAR, [back({ poses: [{ atMs: 0, sprite: point }, ...Array.from({ length: RENDER_LIMITS.stage.maxPoses - 1 }, (_, k) => ({ atMs: 600 + 80 * k, sprite: sprite('reader', k % 2 ? 'point' : 'base') }))] })])),
      walks(scene(HANGAR, [back({ flip: false, turns: Array.from({ length: RENDER_LIMITS.stage.maxKeys }, (_, k) => 600 + 80 * k) })])),
      walks(scene(BASE, [back()])),
      walks(scene(HANGAR, [])),
    ];
    expect(sides.every((x) => x === 'right')).toBe(true);
    // With room, the same changes keep them.
    expect(leaveAfterCut(empty, MS, last([shrug]), { ...calm, next: ahead(scene(HANGAR, [back({ poses: [{ atMs: 0, sprite: point }, { atMs: 600, sprite: sprite('reader') }] })])) }).notes).toEqual([stay]);
    expect(leaveAfterCut(empty, MS, last([shrug]), { ...calm, next: ahead(scene(HANGAR, [back({ poses: [{ atMs: 0, sprite: point }] })]), 600) }).notes).toEqual([stay]);
    // As many turns as a stage takes, with no turn of their own as they come on, keep them too.
    expect(leaveAfterCut(empty, MS, last([shrug]), { ...calm, next: ahead(scene(HANGAR, [back({ turns: Array.from({ length: RENDER_LIMITS.stage.maxKeys }, (_, k) => 600 + 80 * k) })])) }).notes).toEqual([stay]);
  });

  it("nor where staying is not clear of the shot's people or the narrator's corner, or a camera cuts them off, in this shot or the next, where popping up was", () => {
    const look = { ...calm, aspect: () => 0.5 };
    const next = ahead(scene(HANGAR, [back()]));
    // Someone walks on through where they stand, two seconds in: off before then, they are clear of them.
    const through = scene(HANGAR, [actor('n2', 'crew-1', 0.3, { enter: { atMs: 2000, from: 'right' } })]);
    const r = leaveAfterCut(through, MS, last([shrug]), { ...look, next });
    expect([r.next, r.notes, r.params.actors[1]!.exit!.atMs < 2000]).toEqual([undefined, [walk], true]);
    // The narrator's corner reaches them later in the shot (a corner that clears only who goes).
    expect(leaveAfterCut(empty, MS, last([shrug]), { ...look, next, clear: (c) => !!c.exit }).notes).toEqual([walk]);
    // The camera pushes in on the left half of the place from two seconds in, cutting them off.
    const push = scene(HANGAR, [], { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }, { atMs: 2000, zoom: 1, x: 0, y: 0, ease: 'smooth' }, { atMs: 3000, zoom: 2, x: -0.25, y: 0, ease: 'smooth' }] });
    expect(leaveAfterCut(push, MS, last([shrug]), { ...look, next }).notes).toEqual([walk]);
    // Staying is checked against the shot as it is: one that ends before the push keeps them.
    expect(leaveAfterCut(push, 2000, last([shrug]), { ...look, next }).notes).toEqual([stay]);
    // The next shot opens close on the left of the place and widens as it has them pop up: there from its first frame, they are cut off.
    const opensClose = scene(HANGAR, [back({ enter: { atMs: 500, from: 'none' } })], { keys: [{ atMs: 0, zoom: 2, x: -0.25, y: 0, ease: 'smooth' }, { atMs: 400, zoom: 1, x: 0, y: 0, ease: 'smooth' }] });
    expect(leaveAfterCut(empty, MS, last([shrug]), { ...look, next: ahead(opensClose) }).notes).toEqual([walk]);
    // Or opens wide and pushes in on the left of the place just before it has them pop up: there from its first frame,
    // they are cut off from a moment in, before then.
    const pushes = scene(HANGAR, [back({ enter: { atMs: 500, from: 'none' } })], { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }, { atMs: 200, zoom: 1, x: 0, y: 0, ease: 'smooth' }, { atMs: 500, zoom: 2, x: -0.25, y: 0, ease: 'smooth' }] });
    expect(leaveAfterCut(empty, MS, last([shrug]), { ...look, next: ahead(pushes) }).notes).toEqual([walk]);
    // Pushing in on them later, it cut them off popping up as well: no reason to walk off.
    const later = scene(HANGAR, [back({ enter: { atMs: 500, from: 'none' } })], { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }, { atMs: 2000, zoom: 1, x: 0, y: 0, ease: 'smooth' }, { atMs: 3000, zoom: 2, x: -0.25, y: 0, ease: 'smooth' }] });
    expect(leaveAfterCut(empty, MS, last([shrug]), { ...look, next: ahead(later) }).notes).toEqual([stay]);
    // Someone in the next shot walks on past where they stand before it had them pop up.
    const passing = scene(HANGAR, [back({ enter: { atMs: 500, from: 'none' } }), actor('n3', 'crew-1', 0.3, { enter: { atMs: 0, from: 'right' } })]);
    expect(leaveAfterCut(empty, MS, last([shrug]), { ...look, next: ahead(passing) }).notes).toEqual([walk]);
    // The same walk on past them after they are there in the next shot as it was is no reason to walk off.
    const after = scene(HANGAR, [back(), actor('n3', 'crew-1', 0.3, { enter: { atMs: 2000, from: 'right' } })]);
    expect(leaveAfterCut(empty, MS, last([shrug]), { ...look, next: ahead(after) }).notes).toEqual([stay]);
    // Someone the next shot has stand where they stand, gone before it had them pop up: there from its first frame, they stand in each other.
    const gone = scene(HANGAR, [back({ enter: { atMs: 500, from: 'none' } }), actor('n4', 'crew-1', 0.6, { exit: { atMs: 300, to: 'none' } })]);
    expect(leaveAfterCut(empty, MS, last([shrug]), { ...look, next: ahead(gone) }).notes).toEqual([walk]);
    // Standing there with them as it had them pop up as well, the same is no reason to walk off.
    const both = scene(HANGAR, [back({ enter: { atMs: 500, from: 'none' } }), actor('n4', 'crew-1', 0.6)]);
    expect(leaveAfterCut(empty, MS, last([shrug]), { ...look, next: ahead(both) }).notes).toEqual([stay]);
  });

  const planned = (id: string, startMs: number, p: RenderStageParams, o: Partial<PlannedScene> = {}): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [], ...o });
  const reader = (o: Partial<StageActor> = {}) => actor('a2', 'reader', 0.85, { poses: [{ atMs: 0, sprite: sprite('reader') }, { atMs: MS - 665, sprite: sprite('reader', 'shrug') }], ...o });
  const officer = (id: string, o: Partial<StageActor> = {}) => actor(id, 'officer', 0.35, o);
  const third = actor('r3', 'reader', 0.85, { poses: [{ atMs: 0, sprite: sprite('reader', 'shrug') }] });
  type Cam = { keys: StageCameraKey[] };
  type Box = { x0: number; x1: number; y0: number; y1: number };
  const shots = (o: { first?: StageActor; reader?: StageActor; second?: StageActor; secondCam?: Cam; third?: StageActor; thirdCam?: Cam; back?: StageActor; dip?: boolean } = {}) => [
    planned('SH001', 0, scene(HANGAR, [o.first ?? officer('a1'), o.reader ?? reader()])),
    planned('SH002', MS, scene(HANGAR, [o.second ?? officer('n1', { enter: { atMs: 200, from: 'none' } })], o.secondCam)),
    planned('SH003', 2 * MS, scene(HANGAR, [o.third ?? officer('n1'), o.back ?? third], o.thirdCam), o.dip ? { transitionIn: 'dip' } : {}),
  ];
  const build = (planned: PlannedScene[], o: { maxHold?: number; narrator?: boolean; captions?: Box; rooms?: ReadonlyMap<string, Box> } = {}) =>
    buildScenes({ planned, has, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: o.maxHold ?? 60_000, motion: 'calm', spriteAspect: () => 0.5, places: { rooms: new Map(), vehicles: new Map() }, ...(o.narrator ? { narrator: { height: 0.4 } } : {}), ...(o.captions ? { captions: o.captions } : {}), ...(o.rooms ? { rooms: o.rooms } : {}) });
  const stays = (b: ReturnType<typeof build>) => paramsOf(b)[1]!.actors.some((a) => a.id === 'a2-out' && !a.exit);
  const flags = (b: ReturnType<typeof build>) => continuityFlags(b.final.map((x) => ({ id: x.id, template: x.template, startMs: x.startMs, endMs: x.endMs, params: x.params, ...(x.transitionIn ? { transitionIn: x.transitionIn } : {}) })));
  const paramsOf = (b: ReturnType<typeof build>) => b.final.map((x) => x.params as RenderStageParams);
  const opens = '1 person(s) there as the shot opens, not popping up: they stayed through the shot before (KI-811)';
  const notGood = '1 person(s) still here at the cut walk off though the next shot of this place has them back as it opens: staying would not have been as good in all else (KI-811)';

  it('in the scene builder: they stay through the shot between, are there as the next opens, and the continuity check finds nothing at either cut', () => {
    const built = build(shots());
    const [, second, last3] = paramsOf(built);
    const stayer = second!.actors.find((a) => a.id === 'a2-out')!;
    expect([stayer.enter, stayer.exit, stayer.poses.map((x) => x.sprite)]).toEqual([{ atMs: 0, from: 'here' }, undefined, [sprite('reader', 'shrug')]]);
    expect(last3!.actors.find((a) => a.id === 'r3')!.enter).toEqual({ atMs: 0, from: 'here' });
    expect(built.reports[1]!.notes).toEqual(expect.arrayContaining([stay]));
    expect(built.reports[2]!.notes).toEqual(expect.arrayContaining([opens]));
    expect(flags(built).filter((f) => f.who === 'reader')).toEqual([]);
    // What the still check reads is the shots as they now are.
    expect(built.stills.map((x) => x.longestStillMs)).toEqual(paramsOf(built).map((p) => longestStillMs(p, MS, 'calm')));
    // With the narrator on screen, what his corner is checked against is the shots as they now are.
    const told = build(shots(), { narrator: true });
    expect(paramsOf(told)[1]!.actors.find((a) => a.id === 'a2-out')!.exit).toBeUndefined();
    expect(told.final.map((x) => told.corners!.get(x.id)!.params)).toEqual(paramsOf(told));
    // Into a dip (a move in time within the place), they walk off as before, and are there as the shot after it opens
    // rather than pop up where they stand (KI-827).
    const dipped = build(shots({ dip: true }));
    expect(paramsOf(dipped)[1]!.actors.find((a) => a.id === 'a2-out')!.exit).toBeDefined();
    expect(paramsOf(dipped)[2]!.actors.find((a) => a.id === 'r3')!.enter).toEqual({ atMs: 0, from: 'here' });
    expect(dipped.reports[1]!.notes).toEqual(expect.arrayContaining([walk]));
  });

  it('in the scene builder: they walk off as before where staying would leave either shot still for longer than it may be, and it says so', () => {
    // The officer changing pose every second from the first (starting in `from`), or only 3.6 s in.
    const moving = (from: 'base' | 'point', o: Partial<StageActor> = {}) => officer('n1', { poses: [0, 1000, 2000, 3000].map((atMs, k) => ({ atMs, sprite: sprite('officer', (k % 2 === 0) === (from === 'base') ? 'base' : 'point') })), ...o });
    const lateMove = officer('n1', { poses: [{ atMs: 0, sprite: sprite('officer', 'point') }, { atMs: 3600, sprite: sprite('officer') }] });
    const busy = moving('base', { enter: { atMs: 200, from: 'none' } });
    // Nothing else moves in the shot between (the officer is already there), and its camera holds still on keys too
    // close together for slow moves to be added between them: walking off is all that happens in it.
    const held = { keys: [0, 800, 1600, 2400, 3200, 3600].map((atMs) => ({ atMs, zoom: 1, x: 0, y: 0, ease: 'smooth' as const })) };
    const quiet = build(shots({ secondCam: held, third: moving('base') }), { maxHold: 3500 });
    expect([stays(quiet), quiet.reports[1]!.notes, quiet.stills[1]!.ok]).toEqual([false, expect.arrayContaining([walk, notGood]), true]);
    // The shot between is busy, but the next has nothing else happen until 3.6 s in: popping up is all that happens before.
    const late = build(shots({ second: busy, third: lateMove }), { maxHold: 3500 });
    expect([stays(late), late.reports[1]!.notes]).toEqual([false, expect.arrayContaining([walk, notGood])]);
    // Both busy enough: they stay.
    const kept = build(shots({ second: busy, third: moving('point') }), { maxHold: 3500 });
    expect([stays(kept), kept.reports[1]!.notes]).toEqual([true, expect.arrayContaining([stay])]);
    // Taking the next shot's own pose a snap after the cut is something happening: that shot, still for longer than it
    // may be with them there from its first frame (as after a dip), is not with them staying. After the dip they walk
    // on instead (KI-827: there from the first frame, the shot would be still for longer than with them popping up),
    // and its still check passes.
    const pointing = { third: officer('n1', { poses: [{ atMs: 0, sprite: sprite('officer', 'point') }] }), thirdCam: held, back: { ...third, poses: [{ atMs: 0, sprite: sprite('reader', 'point') }] } };
    const staying = build(shots({ second: busy, ...pointing }), { maxHold: 3700 });
    const dipped = build(shots({ second: busy, ...pointing, dip: true }), { maxHold: 3700 });
    expect([stays(staying), staying.stills[2]!.ok, dipped.stills[2]!.ok]).toEqual([true, true, true]);
    expect(paramsOf(dipped)[2]!.actors.find((a) => a.id === 'r3')!.enter).toEqual({ atMs: 0, from: 'right' });
  });

  it("in the scene builder: they walk off as before where staying would put them under the captions, or in the narrator's room in the next shot, where they were not", () => {
    // The camera pushes in on them late in the shot between, their face under the captions from then on: walked off,
    // they are long gone by then.
    const push: Cam = { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }, { atMs: 2000, zoom: 1, x: 0, y: 0, ease: 'smooth' }, { atMs: 2400, zoom: 1.35, x: 0.11, y: 0.12, ease: 'smooth' }] };
    const captions = { x0: 0.65, x1: 0.95, y0: 0.25, y1: 0.48 };
    const under = build(shots({ secondCam: push }), { captions });
    expect([stays(under), under.reports[1]!.notes]).toEqual([false, expect.arrayContaining([walk, notGood])]);
    expect(stays(build(shots({ secondCam: push })))).toBe(true);
    // The narrator has a presenter beat in the shot between: the room for it (beside his corner) is kept clear in that
    // shot and in the shots of the place before it (visitBoxes), and staying, they are clear of it there. The next shot,
    // after the beat, keeps only his corner clear, and opens close in, where they stand coming where his room was:
    // nothing to it. (No way off just after the cut is clear of the room and of the officer: walked off, they vanish.)
    const room = { x0: 0, x1: 0.36, y0: 0.1, y1: 1 };
    const close: Cam = { keys: [{ atMs: 0, zoom: 1.35, x: 0.12, y: 0.12, ease: 'smooth' }] };
    const middle = { first: officer('a1', { x: 0.75 }), reader: reader({ x: 0.48 }), second: officer('n1', { x: 0.75, enter: { atMs: 200, from: 'none' } }), third: officer('n1', { x: 0.75 }), thirdCam: close, back: { ...third, x: 0.48, enter: { atMs: 500, from: 'none' as const } } };
    const beat = build(shots(middle), { narrator: true, rooms: new Map([['SH002', room]]) });
    expect([stays(beat), beat.reports[1]!.notes]).toEqual([true, expect.arrayContaining([stay])]);
  });

  it('in the scene builder: they walk off as before where staying would cost someone else their walk off; something new at the next cut comes on there as it would have', () => {
    // Someone else still here at the cut walks off after them, right past where they stand (the officer is in the way
    // the other side): with them staying there, no way off is clear, and that one would vanish at the cut.
    const crew = actor('c1', 'crew-1', 0.65, { poses: [{ atMs: 0, sprite: sprite('crew-1') }, { atMs: MS - 200, sprite: sprite('crew-1', 'point') }] });
    const [one, two, three] = shots();
    const crowded = build([{ ...one!, params: scene(HANGAR, [officer('a1'), reader(), crew]) }, two!, three!]);
    expect([paramsOf(crowded)[1]!.actors.map((a) => `${a.id} ${a.exit?.to ?? 'stays'}`), crowded.reports[1]!.notes]).toEqual([['n1 stays', 'a2-out right', 'c1-out right'], expect.arrayContaining([notGood])]);
    // A box new at the next cut comes on a beat after it, growing in (KI-807). Staying, drawn holding one like it as
    // that shot opens, they take its own first pose a beat after the cut and set it down then: it comes on whole as
    // they do (KI-813), and they stay (before KI-813 it was left there whole from the first frame, and they walked off).
    // Not holding one, they stay, and the box, resting there as the next shot opens, rested in the place from the start
    // of the visit (PROPS-2, KI-880; before it, it grew in at the cut); with the box there all along, they stay.
    const box = (p: PlannedScene) => ({ ...p, params: RenderStageParams.parse({ ...(p.params as RenderStageParams), props: [{ id: 'p1', sprite: 'cast/props/box.png', height: 0.1, keys: [{ atMs: 0, x: 0.6, y: 0.9, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests' }] }) });
    const grows = (b: ReturnType<typeof build>) => paramsOf(b)[2]!.props[0]!.keys.map((k) => [k.atMs, k.scale ?? 1]);
    const holding = reader({ poses: [{ atMs: 0, sprite: sprite('reader') }, { atMs: MS - 665, sprite: sprite('reader', 'holding-box') }] });
    const [h1, h2, h3] = shots({ reader: holding });
    const brought = build([h1!, h2!, box(h3!)]);
    expect([stays(brought), brought.reports[1]!.notes, grows(brought)]).toEqual([true, expect.arrayContaining([stay]), [[400, 1]]]);
    expect(brought.reports[2]!.notes).toEqual(expect.arrayContaining([expect.stringContaining('sets it down (KI-813)')]));
    const [s1, s2, s3] = shots();
    const plain = build([s1!, s2!, box(s3!)]);
    expect([stays(plain), grows(plain)]).toEqual([true, [[0, 1]]]);
    expect(paramsOf(plain)[1]!.props.map((x) => [x.id, x.sprite, x.keys])).toEqual([['kept1', 'cast/props/box.png', [{ atMs: 0, x: 0.6, y: 0.9, rotation: 0 }]]]);
    expect(stays(build([box(h1!), box(h2!), box(h3!)]))).toBe(true);
  });

  it('in the scene builder: where staying is not as good, they walk off as before, then walk back on as the next shot opens rather than pop up again (KI-812)', () => {
    const on = '1 person(s) who went off in the shot before walk back on rather than pop up again where they stand (KI-812)';
    const entering = (b: ReturnType<typeof build>) => paramsOf(b)[2]!.actors.find((a) => a.id === 'r3')!.enter;
    // Someone walks on past where they stand in the shot between (and off again): staying is not clear of them, so they
    // walk off just after the cut (KI-792), by the nearer side.
    const through = (side: 'left' | 'right', x: number, planned: PlannedScene[]) => [planned[0]!, { ...planned[1]!, params: scene(HANGAR, [...(planned[1]!.params as RenderStageParams).actors, actor('c2', 'crew-1', x, { enter: { atMs: 1500, from: side }, exit: { atMs: 3200, to: side } })]) }, planned[2]!];
    const built = build(through('right', 0.55, shots()));
    expect([stays(built), paramsOf(built)[1]!.actors.find((a) => a.id === 'a2-out')!.exit]).toEqual([false, { atMs: 300, to: 'right' }]);
    expect(entering(built)).toEqual({ atMs: 0, from: 'right' });
    expect(built.reports[2]!.notes).toEqual(expect.arrayContaining([on]));
    expect(flags(built).filter((f) => f.who === 'reader')).toEqual([]);
    // Popping up there, the continuity check finds them out and back.
    const popping = { ...built, final: built.final.map((x, k) => (k === 2 ? { ...x, params: { ...paramsOf(built)[2]!, actors: paramsOf(built)[2]!.actors.map((a) => (a.id === 'r3' ? { ...a, enter: { atMs: 0, from: 'none' as const } } : a)) } } : x)) };
    expect(flags(popping).map((f) => f.detail)).toEqual(['APPEAR SH002→SH003 reader (shrug): went off before the cut and pops up again 0 ms after it']);
    // What the still check reads, and what the narrator's corner is checked against, is the shots as they now are.
    expect(built.stills.map((x) => x.longestStillMs)).toEqual(paramsOf(built).map((p) => longestStillMs(p, MS, 'calm')));
    const toldRight = build(through('right', 0.55, shots()), { narrator: true });
    expect(entering(toldRight)).toEqual({ atMs: 0, from: 'right' });
    expect(toldRight.final.map((x) => toldRight.corners!.get(x.id)!.params)).toEqual(paramsOf(toldRight));
    // After a dip they are not walked back on (time has passed): they are there as it opens (KI-827).
    expect(entering(build(through('right', 0.55, shots({ dip: true }))))).toEqual({ atMs: 0, from: 'here' });
    // On the officer's left, they walk off left, and walk back on so with the narrator off screen. With him on, the
    // crewman's walk on and off by his side would cross his corner (a walk he would hide the body of, its head sliding
    // over him): it is a pop where they stand (KI-814), no one walks past the reader in the shot between, and they stay
    // through it (KI-811). (A walk back on blocked by his corner: walkBackOn's own tests.)
    const left = through('left', 0.6, shots({ first: officer('a1', { x: 0.75 }), reader: reader({ x: 0.45 }), second: officer('n1', { x: 0.75, enter: { atMs: 200, from: 'none' } }), third: officer('n1', { x: 0.75 }), back: { ...third, x: 0.45 } }));
    const plain = build(left);
    expect([paramsOf(plain)[1]!.actors.find((a) => a.id === 'a2-out')!.exit, entering(plain), plain.reports[2]!.notes]).toEqual([{ atMs: 300, to: 'left' }, { atMs: 0, from: 'left' }, expect.arrayContaining([on])]);
    const told = build(left, { narrator: true });
    expect([entering(told), told.reports[2]!.notes]).toEqual([{ atMs: 0, from: 'here' }, expect.arrayContaining([opens])]);
    // The crewman, new to the hangar, has no way on or off clear of the reader and the officer either, him stepped aside
    // or not: there from the shot's first frame, the cut into it dipping through black, and there to its end, the cut
    // into the third shot dipping so, each a move in time (KI-884). The check finds no one popping up or shrinking away.
    expect(paramsOf(told)[1]!.actors.find((a) => a.id === 'c2')).toMatchObject({ enter: { atMs: 0, from: 'here' } });
    expect(paramsOf(told)[1]!.actors.find((a) => a.id === 'c2')!.exit).toBeUndefined();
    expect(told.final.map((x) => x.transitionIn)).toEqual([undefined, 'dip', 'dip']);
    expect(flags(told)).toEqual([]);
  });
});

describe('nor out and back where staying is not as good: someone who went off just before a cut walks back on, rather than pop up again (KI-812)', () => {
  const calm = { motion: 'calm' as const };
  // The shot before: the reader walks off a beat after its cut (KI-792), by a side.
  const went = (to: 'left' | 'right' | 'none' = 'right', o: Partial<StageActor> = {}) => scene(HANGAR, [actor('a2-out', 'reader', 0.62, { enter: { atMs: 0, from: 'here' }, exit: { atMs: 300, to }, ...o })]);
  // This shot has them pop up where they stand 200 ms in, facing left.
  const popped = (o: Partial<StageActor> = {}) => actor('b2', 'reader', 0.62, { enter: { atMs: 200, from: 'none' }, flip: true, ...o });
  const on = '1 person(s) who went off in the shot before walk back on rather than pop up again where they stand (KI-812)';
  const pops = (why: string) => `1 person(s) who went off in the shot before pop up again where they stand: ${why} (KI-812)`;
  const room = "no room to walk on before their next change of pose, turn or walk off, or the shot's end";
  type Ways = Partial<Parameters<typeof walkBackOn>[4]>;
  const back = (actors: StageActor[], last = went(), o: Ways = {}, sceneMs = MS, cam = camera()) => {
    const p = scene(HANGAR, actors, cam);
    return { p, ...walkBackOn(p, sceneMs, last, [actors.findIndex((a) => a.id === 'b2')], { ...calm, ...o }) };
  };
  const walker = (r: ReturnType<typeof back>) => r.params.actors.find((a) => a.id === 'b2')!;
  const point = sprite('reader', 'point');

  it('they walk on by the side they went off by, setting off as the shot had them pop up, facing the way they walk', () => {
    const r = back([actor('n1', 'officer', 0.3), popped()]);
    expect(r.params.actors).toEqual([r.p.actors[0], { ...popped(), enter: { atMs: 200, from: 'right' } }]);
    expect(r.params.actors[0]).toBe(r.p.actors[0]);
    expect(r.notes).toEqual([on]);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    // Someone already walking on, or not a person, is left as they are.
    for (const b of [popped({ enter: { atMs: 200, from: 'left' } }), popped({ poses: [{ atMs: 0, sprite: 'cast/props/box.png' }] })]) {
      const left = back([b]);
      expect([left.params, left.notes]).toEqual([left.p, []]);
    }
  });

  it('facing the other way as they arrive, they turn then, or with a change of pose soon after; their head is where the shot had it all through', () => {
    const turned = (b: StageActor, sceneMs = MS) => {
      const r = back([b], went('left'), {}, sceneMs);
      expect(r.notes).toEqual([on]);
      const c = walker(r);
      expect([c.enter, c.flip, c.x]).toEqual([{ atMs: 200, from: 'left' }, undefined, 0.62]);
      // From the turn on they are as the shot had them.
      const turn = c.turns![0]!;
      for (const ms of [turn, turn + 1, sceneMs - 1]) expect([c.poses[poseIndexAt(c.poses, ms)]!.sprite, facingAt(c, ms)]).toEqual([b.poses[poseIndexAt(b.poses, ms)]!.sprite, facingAt(b, ms)]);
      expect(facingAt(c, turn - 1)).toBe(false);
      return [c.turns, c.poses.map((x) => [x.atMs, x.sprite.split('/').pop()])];
    };
    expect(turned(popped())).toEqual([[200 + ARRIVE_MS], [[0, 'base.png'], [200 + ARRIVE_MS, 'base.png']]]);
    expect(turned(popped({ poses: [{ atMs: 0, sprite: sprite('reader') }, { atMs: 1200, sprite: point }] }))).toEqual([[1200], [[0, 'base.png'], [1200, 'point.png']]]);
    // Arriving at 900 ms (ARRIVE_MS: a walk on at a walking pace, KI-862).
    const arrive = 200 + ARRIVE_MS;
    expect(arrive).toBe(900);
    expect(turned(popped({ poses: [{ atMs: 0, sprite: sprite('reader') }, { atMs: 1900, sprite: point }], turns: [2500] }))).toEqual([[arrive, 2500], [[0, 'base.png'], [arrive, 'base.png'], [1900, 'point.png']]]);
    // A change of pose in the shot's last TURN_GAP, with room before it: they turn as they arrive, not with it.
    expect(turned(popped({ poses: [{ atMs: 0, sprite: sprite('reader') }, { atMs: 1200, sprite: point }] }), 1400)).toEqual([[arrive], [[0, 'base.png'], [arrive, 'base.png'], [1200, 'point.png']]]);
    // Each pose drawn at its size with the head kept in place (`dress`, the build's): the head of a picture is off its
    // middle, so turned round, they stand that much further over until they turn, and as the shot had them from then on.
    const head = () => ({ x: 0.7, aspect: 0.5 });
    const headAt = headPlaceOf(head);
    const dress = (xs: StageActor[]) => withHeadsKept(scene(HANGAR, xs), head).actors;
    const r = back([popped()], went('left'), { dress, headAt });
    const c = walker(r);
    const place = (x: StageActor, ms: number) => x.x + headAt({ height: x.height, flip: facingAt(x, ms) }, x.poses[poseIndexAt(x.poses, ms)]!);
    expect(r.notes).toEqual([on]);
    for (const ms of [200, 500, arrive - 1, arrive, 2000, MS - 1]) expect(place(c, ms)).toBeCloseTo(place(popped(), ms), 9);
    expect(c.poses).toEqual([{ atMs: 0, sprite: sprite('reader') }, { atMs: arrive, sprite: sprite('reader'), dx: -0.2 }]);
    expect(c.x).toBeCloseTo(0.62 - (2 * 0.1 * 0.5) / (16 / 9), 9);
    expect(c.x + (0.2 * 0.5) / (16 / 9)).toBeCloseTo(0.62, 9);
    // Drawn so their head would not be where the shot had it at a later pose (one moved for no reason): not that way.
    const odd = (xs: StageActor[]) => xs.map((x) => ({ ...x, poses: x.poses.map((q, k) => (k === 2 ? { ...q, dx: 0.1 } : q)) }));
    expect(walker(back([popped({ poses: [{ atMs: 0, sprite: sprite('reader') }, { atMs: 1900, sprite: point }] })], went('left'), { dress: odd })).enter.from).toBe('right');
  });

  it('by the side they went off by (their last walk off by a side), else the nearer; the other where that passes someone', () => {
    const side = (last: RenderStageParams, b = popped(), others: StageActor[] = []) => {
      const r = back([...others, b], last);
      expect(r.notes).toEqual([on]);
      return walker(r).enter.from;
    };
    expect([side(went('right')), side(went('left'))]).toEqual(['right', 'left']);
    // Popped away, or not in the shot before at all: the nearer side.
    expect([side(went('none')), side(went('none'), popped({ x: 0.3 })), side(scene(HANGAR, [])), side(scene(HANGAR, []), popped({ x: 0.3 }))]).toEqual(['right', 'left', 'right', 'left']);
    // Of two walk-offs of theirs, the last.
    const twice = scene(HANGAR, [actor('a2', 'reader', 0.4, { exit: { atMs: 1500, to: 'left' } }), actor('a3', 'reader', 0.62, { exit: { atMs: 300, to: 'right' } })]);
    expect(side(twice)).toBe('left');
    // The officer stands in the way of the side they went off by: the other.
    expect([side(went('left'), popped(), [actor('n1', 'officer', 0.35)]), side(went('right'), popped(), [actor('n1', 'officer', 0.85)])]).toEqual(['right', 'left']);
  });

  it("they pop up as before where no way on is clear of the people here, or of what the shot keeps clear for the narrator; with no room for it; or seated", () => {
    const stays = (r: ReturnType<typeof back>, why: string) => expect([r.params, r.notes]).toEqual([r.p, [pops(why)]]);
    const blocked = 'no way on clear of the people here';
    stays(back([actor('n1', 'officer', 0.35), popped(), actor('n2', 'crew-1', 0.85)]), blocked);
    stays(back([popped()], went(), { clear: () => false }), "no way on clear of the narrator's corner");
    // Blocked by people both ways, the narrator's corner kept clear too: the people are what block them.
    stays(back([actor('n1', 'officer', 0.35), popped(), actor('n2', 'crew-1', 0.85)], went(), { clear: () => false }), blocked);
    // Someone in the way of one side and the other not clear for the narrator: his corner is what blocks them.
    stays(back([popped(), actor('n2', 'crew-1', 0.85)], went(), { clear: () => false }), "no way on clear of the narrator's corner");
    expect(walker(back([popped()], went(), { clear: (now) => now.enter.from === 'left' })).enter.from).toBe('left');
    // Seated, kneeling or crouching where it has them pop up: a chair would walk on with them.
    const low = 'seated, kneeling or crouching there, they cannot walk on so';
    stays(back([popped({ poses: [{ atMs: 0, sprite: sprite('reader', 'sitting') }] })]), low);
    stays(back([popped({ poses: [{ atMs: 0, sprite: sprite('reader', 'desk') }] })], went(), { seated: (x) => x.endsWith('desk.png') }), low);
    stays(back([popped({ poses: [{ atMs: 0, sprite: sprite('reader'), scale: 0.8 }] })]), low);
    stays(back([popped()], went(), { poseScale: () => 0.8 }), low);
    // A change of pose, or a hop on a stage that draws it, while they would walk on; their walk off, or the shot's end,
    // before they have stood there MOVED_POSE_MS.
    stays(back([popped({ poses: [{ atMs: 0, sprite: sprite('reader') }, { atMs: 500, sprite: point }] })]), room);
    stays(back([popped({ hops: [400] })], went(), { motion: 'cartoon' }), room);
    expect(back([popped({ hops: [400] })]).notes).toEqual([on]);
    // A walk on at a walking pace (KI-862) takes ARRIVE_MS: too near their walk off or the shot's end for it, they set
    // off earlier, as early as leaves room for it (from the cut at the soonest), where they do nothing before.
    stays(back([popped({ exit: { atMs: 800, to: 'left' } })]), room);
    stays(back([popped()], went(), {}, 850), room);
    expect(walker(back([popped({ exit: { atMs: 1000, to: 'left' } })])).enter).toEqual({ atMs: 100, from: 'right' });
    expect(walker(back([popped()], went(), {}, 1050)).enter).toEqual({ atMs: 150, from: 'right' });
    expect(walker(back([popped({ exit: { atMs: 900, to: 'left' } })])).enter).toEqual({ atMs: 0, from: 'right' });
    expect(walker(back([popped({ exit: { atMs: 1100, to: 'left' } })])).enter).toEqual({ atMs: 200, from: 'right' });
    // Not where they would do anything before they came on: a change of pose or a turn between.
    stays(back([popped({ poses: [{ atMs: 0, sprite: sprite('reader') }, { atMs: 150, sprite: point }], exit: { atMs: 1000, to: 'left' } })]), room);
    stays(back([popped({ turns: [150], exit: { atMs: 1000, to: 'left' } })]), room);
    // With room to arrive but not to turn by the side they went off by (their next change of pose or turn, their walk
    // off or the shot's end, too soon after; more turns than a stage takes), they walk on by the other, facing the way
    // the shot has them.
    for (const [b, sceneMs] of [
      [popped({ poses: [{ atMs: 0, sprite: sprite('reader') }, { atMs: 1200, sprite: point }, { atMs: 1300, sprite: sprite('reader') }] }), MS],
      [popped({ turns: [1000] }), MS],
      [popped(), 1150],
      [popped({ exit: { atMs: 1100, to: 'left' } }), MS],
      [popped({ turns: Array.from({ length: RENDER_LIMITS.stage.maxKeys }, (_, k) => 1200 + 50 * k) }), MS],
    ] as const) {
      const r = back([b], went('left'), {}, sceneMs);
      expect([r.notes, walker(r).enter.from, walker(r).turns]).toEqual([[on], 'right', b.turns]);
    }
    // A camera that cuts off where they stand until they turn, where it did not cut them off popping up: the other side.
    const head = () => ({ x: 0.7, aspect: 0.5 });
    const look = { dress: (xs: StageActor[]) => withHeadsKept(scene(HANGAR, xs), head).actors, headAt: headPlaceOf(head) };
    const close = { keys: [{ atMs: 0, zoom: 2, x: 0.25, y: 0.2, ease: 'smooth' as const }] };
    const small = popped({ x: 0.56, height: 0.3 });
    expect(walker(back([small], went('left'), look)).enter.from).toBe('left');
    expect(walker(back([small], went('left'), look, MS, close)).enter.from).toBe('right');
    // Cut off by the camera where they stand popping up as well (their feet, close in): no reason not to walk on.
    expect(walker(back([popped()], went(), {}, MS, { keys: [{ atMs: 0, zoom: 1.5, x: 0, y: 0, ease: 'smooth' }] })).enter.from).toBe('right');
    // Standing further over until they turn, closer to someone than the overlap rule allows, where popping up they were
    // not (the officer pops up beside them later): the other side. Further off, that side.
    const sized = { ...look, aspect: () => 0.5 };
    expect(walker(back([actor('n1', 'officer', 0.45, { enter: { atMs: 800, from: 'none' } }), popped()], went('left'), sized)).enter.from).toBe('right');
    expect(walker(back([actor('n1', 'officer', 0.3, { enter: { atMs: 800, from: 'none' } }), popped()], went('left'), sized)).enter.from).toBe('left');
    // Not as good in all else (the build's: still for longer, under the captions, in the narrator's corner, someone not held).
    const seen: RenderStageParams[] = [];
    stays(back([popped()], went(), { ok: (q) => (seen.push(q), false) }), 'walking on would not have been as good in all else');
    expect(seen.map((q) => q.actors[0]!.enter)).toEqual([{ atMs: 200, from: 'right' }, { atMs: 200, from: 'left' }]);
  });

  it('the continuity check finds them where it finds someone out and back at the cut; walked back on, nothing', () => {
    const shot = (id: string, i: number, p: RenderStageParams, transitionIn?: string): ContinuityScene => ({ id, template: 'stage', startMs: i * MS, endMs: (i + 1) * MS, params: p, ...(transitionIn ? { transitionIn } : {}) });
    const cut = (b: StageActor, transitionIn?: string) => [shot('SH001', 0, went('left')), shot('SH002', 1, scene(HANGAR, [actor('b1', 'officer', 0.3), b]), transitionIn)];
    expect([...backAtCuts(cut(popped()))]).toEqual([[1, [1]]]);
    // (The officer, new to the hangar, pops up where they stand: a POP of their own, KI-827.)
    const reader = (b: StageActor) => continuityFlags(cut(b)).filter((f) => f.who === 'reader');
    expect(reader(popped()).map((f) => f.detail)).toEqual(['APPEAR SH001→SH002 reader (base): went off before the cut and pops up again 200 ms after it']);
    expect(continuityFlags(cut(popped())).filter((f) => f.who !== 'reader').map((f) => f.detail)).toEqual(['POP SH002 officer (base): pops up from nothing 0 ms into the shot']);
    const walked = walker(back([actor('b1', 'officer', 0.3), popped()], went('left')));
    expect(walked.enter).toEqual({ atMs: 200, from: 'right' });
    expect([backAtCuts(cut(walked)).size, reader(walked)]).toEqual([0, []]);
    // Popping up later, after a dip, or someone new: not out and back.
    expect([backAtCuts(cut(popped({ enter: { atMs: AT_THE_CUT_MS, from: 'none' } }))).size, backAtCuts(cut(popped(), 'dip')).size, backAtCuts(cut(popped({ poses: [{ atMs: 0, sprite: sprite('mechanic') }] }))).size]).toEqual([0, 0, 0]);
  });

  it("a walk on or off is checked against the narrator's corner frame by frame as the stage draws it, where standing at their spot they do not meet it", () => {
    const corner = { x0: 0, x1: 0.3, y0: 0.6, y1: 1 };
    const fps = RENDER_LIMITS.fps;
    const frames = (a: StageActor, cam = camera(), box = corner) => walkCornerFrames(scene(HANGAR, [a], cam), a, MS, box, fps, 'calm');
    const onLeft = frames(actor('w1', 'reader', 0.6, { enter: { atMs: 1000, from: 'left' } }));
    expect(onLeft.length).toBeGreaterThan(0);
    expect(onLeft.every((f) => f >= (1000 * fps) / 1000 && f < ((1000 + ARRIVE_MS) * fps) / 1000)).toBe(true);
    const offLeft = frames(actor('w1', 'reader', 0.6, { exit: { atMs: 2000, to: 'left' } }));
    expect(offLeft.length).toBeGreaterThan(0);
    expect(offLeft.every((f) => f >= (2000 * fps) / 1000)).toBe(true);
    // By the right, standing, popping up, or already meeting it where they stand: none.
    expect(frames(actor('w1', 'reader', 0.6, { enter: { atMs: 1000, from: 'right' } }))).toEqual([]);
    expect(frames(actor('w1', 'reader', 0.6))).toEqual([]);
    expect(frames(actor('w1', 'reader', 0.6, { enter: { atMs: 1000, from: 'none' } }))).toEqual([]);
    expect(frames(actor('w1', 'reader', 0.2, { enter: { atMs: 1000, from: 'left' } }))).toEqual([]);
    // As the camera shows it: close in on the place's lower half, their feet above a corner low in the frame.
    const low = { x0: 0, x1: 0.3, y0: 0.92, y1: 1 };
    const walkOn = actor('w1', 'reader', 0.6, { enter: { atMs: 1000, from: 'left' } });
    expect(frames(walkOn, camera(), low).length).toBeGreaterThan(0);
    expect(frames(walkOn, { keys: [{ atMs: 0, zoom: 2, x: 0, y: 0.25, ease: 'smooth' }] }, low)).toEqual([]);
  });
});

describe('a walk-off goes by the side with fewer people in the way where everyone stands once spaced (KI-772)', () => {
  const at = MS - LEAVE_MS;

  it('the side of a walk-off added before the cut is picked again where the people now stand; a side the choreographer chose stays', () => {
    // Render 4's SH064: the newspaper reader, sent off right, then spaced to the left of the two robbers.
    const robbers = [actor('a1', 'robber', 0.51, { enter: { atMs: 0, from: 'here' } }), actor('a2', 'robber', 0.82, { enter: { atMs: 0, from: 'here' } })];
    const p = scene(HANGAR, [...robbers, actor('a3', 'reader', 0.33, { exit: { atMs: at, to: 'right' } })]);
    const r = walkOffSides(p, new Set(['a3']));
    expect(r.params.actors.map((a) => a.exit ?? null)).toEqual([null, null, { atMs: at, to: 'left' }]);
    expect(r.params.actors[0]).toBe(p.actors[0]);
    expect(r.notes).toEqual(['1 person(s) walk off by the other side: fewer people in the way (else the nearer) where everyone now stands (KI-772)']);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    // Already by the side with fewer people in the way, or the choreographer's: nothing changes.
    expect(walkOffSides(r.params, new Set(['a3'])).params).toBe(r.params);
    expect(walkOffSides(p, new Set()).params).toBe(p);
    expect(walkOffSides(p, new Set(['a1'])).params).toBe(p);
  });

  it("two setting off together go off one each side; someone gone by then is in no one's way", () => {
    // Render 4's SH022: two people walking off at once, swapped by the spacing, each walked through the other.
    const p = scene(HANGAR, [actor('a1', 'reader', 0.61, { exit: { atMs: at, to: 'left' } }), actor('a2', 'officer', 0.42, { exit: { atMs: at, to: 'right' } })]);
    expect(walkOffSides(p, new Set(['a1', 'a2'])).params.actors.map((a) => a.exit)).toEqual([{ atMs: at, to: 'right' }, { atMs: at, to: 'left' }]);
    // Gone before they set off: alone, by the nearer side.
    const gone = scene(HANGAR, [actor('a1', 'reader', 0.3, { exit: { atMs: 1000, to: 'right' } }), actor('a2', 'officer', 0.6, { exit: { atMs: at, to: 'left' } })]);
    expect(walkOffSides(gone, new Set(['a2'])).params.actors[1]!.exit).toEqual({ atMs: at, to: 'right' });
    // As many in the way either side: the nearer.
    const even = scene(HANGAR, [actor('a1', 'reader', 0.2), actor('a2', 'officer', 0.45, { exit: { atMs: at, to: 'right' } }), actor('a3', 'crew-1', 0.8)]);
    expect(walkOffSides(even, new Set(['a2'])).params.actors[1]!.exit).toEqual({ atMs: at, to: 'left' });
  });

  it('in the scene builder: someone the spacing moves past the people on the side they were sent off by goes off the other side, facing it', () => {
    const planned = (id: string, startMs: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
    // Two crewmen stand at 0.7 and 0.85; a reader who comes on wanting 0.8 has room only to their left, and the next
    // shot of the hangar opens without the reader. Sent off right before the spacing (as many in the way either side
    // of 0.8, and right the nearer), they would walk through both crewmen.
    const crew = (x1: number, x2: number) => [actor('c1', 'crew-1', x1), actor('c2', 'crew-2', x2)];
    const shots = [
      planned('SH001', 0, scene(HANGAR, crew(0.7, 0.85))),
      planned('SH002', MS, scene(HANGAR, [...crew(0.7, 0.85), actor('r1', 'reader', 0.8, { enter: { atMs: 300, from: 'none' } })])),
      planned('SH003', 2 * MS, scene(HANGAR, crew(0.7, 0.85))),
    ];
    const built = buildScenes({ planned: shots, has, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: () => 0.5, places: { rooms: new Map(), vehicles: new Map() } });
    const second = built.final[1]!.params as RenderStageParams;
    const reader = second.actors.find((a) => a.id === 'r1')!;
    expect(second.actors.filter((a) => a.id !== 'r1').every((a) => a.x > reader.x)).toBe(true);
    expect(reader.exit).toEqual({ atMs: at, to: 'left' });
    expect(facingAt(reader, at + 1)).toBe(true);
    expect(built.reports[1]!.notes).toEqual(expect.arrayContaining(['1 person(s) walk off by the other side: fewer people in the way (else the nearer) where everyone now stands (KI-772)']));
  });
});

describe('no one comes on or goes off through someone (KI-749)', () => {
  const at = MS - LEAVE_MS;
  const calm = { motion: 'calm' as const, aspect: () => 0.5 };
  const ids = (os: readonly StageActor[]) => os.map((o) => o.id);

  it('a walk passes whoever stands on its way, frame by frame as the stage draws it; not someone behind, gone, not yet on or above', () => {
    // Render 4: a young officer walking off to the right slid behind the man beside him, his legs between the other's.
    const officer = actor('a1', 'officer', 0.4, { exit: { atMs: at, to: 'right' } });
    const beside = actor('a2', 'crew-1', 0.6);
    expect(ids(passedBy(officer, [officer, beside, actor('a3', 'crew-2', 0.2)], 'off', calm))).toEqual(['a2']);
    // Gone before he sets off, on only once he is out of the frame, or up on a gallery: not in his way.
    expect(passedBy(officer, [officer, { ...beside, exit: { atMs: at - 1000, to: 'none' } }], 'off', calm)).toEqual([]);
    expect(passedBy(officer, [officer, { ...beside, enter: { atMs: at + 1500, from: 'none' } }], 'off', calm)).toEqual([]);
    expect(passedBy(officer, [officer, { ...beside, y: 0.4 }], 'off', calm)).toEqual([]);
    // Walking on from the right passes the man there; from the left, no one.
    const comer = actor('a4', 'reader', 0.4, { enter: { atMs: 500, from: 'right' } });
    expect(ids(passedBy(comer, [comer, beside], 'on', calm))).toEqual(['a2']);
    expect(passedBy({ ...comer, enter: { atMs: 500, from: 'left' } }, [comer, beside], 'on', calm)).toEqual([]);
    // Two walking off by one side together slide to one place beyond the frame's edge: the one behind into the one
    // ahead, inside the frame. Close to the edge, and a beat apart, they meet only beyond it.
    const pair = [actor('a1', 'officer', 0.4, { exit: { atMs: at, to: 'right' } }), actor('a2', 'crew-1', 0.6, { exit: { atMs: at, to: 'right' } })];
    expect(ids(passedBy(pair[0]!, pair, 'off', calm))).toEqual(['a2']);
    const apart = [actor('a1', 'officer', 0.8, { exit: { atMs: at, to: 'right' } }), actor('a2', 'crew-1', 0.9, { exit: { atMs: at - 300, to: 'right' } })];
    expect(passedBy(apart[0]!, apart, 'off', calm)).toEqual([]);
  });

  it("whoever's walk passes someone comes on or goes off where they stand; a walk-off the build added goes by the other side where that passes no one", () => {
    const p = scene(HANGAR, [
      actor('a1', 'officer', 0.4, { exit: { atMs: at, to: 'right' } }),
      actor('a2', 'crew-1', 0.6),
      actor('a3', 'reader', 0.75, { enter: { atMs: 500, from: 'left' } }),
    ]);
    const r = waysClear(p, calm);
    expect(r.params.actors.map((a) => [a.enter, a.exit ?? null])).toEqual([
      [{ atMs: 0, from: 'none' }, { atMs: at, to: 'none' }],
      [{ atMs: 0, from: 'none' }, null],
      [{ atMs: 500, from: 'none' }, null],
    ]);
    expect(r.params.actors[1]).toBe(p.actors[1]);
    expect(r.notes).toEqual(['a1 goes off where they stand rather than walk off to the right through a2, a3; a3 comes on where they stand rather than walk on from the left through a1, a2 (KI-749)']);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    // Sent off before the cut by the build: by the left, where no one is in the way. The choreographer's side stays
    // (it may lead to a door or a vehicle).
    const picked = waysClear(p, { ...calm, picked: new Set(['a1']) });
    expect(picked.params.actors[0]!.exit).toEqual({ atMs: at, to: 'left' });
    expect(picked.notes[0]).toMatch(/^a1 walks off to the left, not the right through a2, a3; /);
    // No one in anyone's way: the very same scene, no note.
    const clear = scene(HANGAR, [actor('a1', 'officer', 0.7, { exit: { atMs: at, to: 'right' } }), actor('a2', 'crew-1', 0.3, { enter: { atMs: 500, from: 'left' } })]);
    expect(waysClear(clear, calm)).toEqual({ params: clear, notes: [] });
    expect(waysClear(clear, calm).params).toBe(clear);
  });

  it('a pop out on the cartoon stage still counts as gone: someone shrinking away is passed only while still drawn', () => {
    // Shrinking where she stands from a moment before; he sets off as she is all but gone.
    const goes = actor('a2', 'crew-1', 0.6, { exit: { atMs: at - 600, to: 'none' } });
    const officer = actor('a1', 'officer', 0.4, { exit: { atMs: at, to: 'right' } });
    expect(passedBy(officer, [officer, goes], 'off', { ...calm, motion: 'cartoon' })).toEqual([]);
    expect(ids(passedBy(officer, [officer, { ...goes, exit: { atMs: at + 100, to: 'none' } }], 'off', { ...calm, motion: 'cartoon' }))).toEqual(['a2']);
  });

  it('in the scene builder: someone the choreographer sends off through the man beside them walks off by the other side instead (KI-828)', () => {
    const planned = (id: string, startMs: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
    const shots = [planned('SH001', 0, scene(HANGAR, [actor('o1', 'officer', 0.35, { exit: { atMs: 2500, to: 'right' } }), actor('c1', 'crew-1', 0.65)]))];
    const built = buildScenes({ planned: shots, has, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: () => 0.5, places: { rooms: new Map(), vehicles: new Map() } });
    const p = built.final[0]!.params as RenderStageParams;
    // Turned off where they stand (KI-749), they would shrink away to nothing there: they walk off by the left (KI-828).
    expect(p.actors.find((a) => a.id === 'o1')!.exit).toEqual({ atMs: 2500, to: 'left' });
    expect(built.reports[0]!.notes).toEqual(
      expect.arrayContaining(['o1 goes off where they stand rather than walk off to the right through c1 (KI-749)', '1 person(s) walk off rather than shrink away to nothing where they stand (KI-828)']),
    );
  });
});

describe('no one comes on or goes off behind the narrator (KI-814)', () => {
  // Render 4's SH122, SH060 and SH104: he is drawn over the stage at the bottom left, and a walk off or on by his side
  // slid behind him, the walker's head and shoulders showing over and beside him. Standing, none of them met his corner.
  const at = MS - LEAVE_MS;
  const fps = RENDER_LIMITS.fps;
  const calm = { motion: 'calm' as const, aspect: () => 0.5 };
  const corner = { x0: 0, x1: 0.3, y0: 0.6, y1: 1 };
  const frameOf = (ms: number) => Math.round((ms * fps) / 1000);

  it("his corner's checks hold each person where the stage draws them: a walk by his side crosses it, though standing they never meet it", () => {
    const off = actor('w1', 'reader', 0.6, { exit: { atMs: 2000, to: 'left' } });
    const p = scene(HANGAR, [off]);
    // Standing at their spot until they set off (the clearing's own test, which can move only where people stand): nothing.
    expect(cornerFrames(p, MS, corner, fps, 'clear')).toEqual([]);
    expect(cornerFrames(p, MS, corner, fps, 'overlap')).toEqual([]);
    // As drawn: their whole figure once on their way, in either mode.
    const drawn = cornerFrames(p, MS, corner, fps, 'clear', undefined, 'calm');
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.every((f) => f > frameOf(2000))).toBe(true);
    expect(cornerFrames(p, MS, corner, fps, 'overlap', undefined, 'calm')).toEqual(drawn);
    // Slid as the stage slides them (a share of the frame's width): the very frames the walk alone puts them in it.
    expect(drawn).toEqual(walkCornerFrames(p, off, MS, corner, fps, 'calm'));
    // By the other side, or popping away where they stand: nothing, drawn or not.
    expect(cornerFrames(scene(HANGAR, [{ ...off, exit: { atMs: 2000, to: 'right' } }]), MS, corner, fps, 'clear', undefined, 'calm')).toEqual([]);
    expect(cornerFrames(scene(HANGAR, [{ ...off, exit: { atMs: 2000, to: 'none' } }]), MS, corner, fps, 'clear', undefined, 'cartoon')).toEqual([]);
    // Standing in it: met from as soon as they are drawn there to the shot's end, as before.
    const popsIn = cornerFrames(scene(HANGAR, [actor('w2', 'reader', 0.2, { enter: { atMs: 1000, from: 'none' } })]), MS, corner, fps, 'clear', undefined, 'cartoon');
    // Not on the frame they come on, drawn at no size yet: from the next.
    expect(popsIn[0]).toBe(frameOf(1000) + 1);
    expect(popsIn.at(-1)).toBe(frameOf(MS) - 1);
    // Growing in at its very edge: met once drawn near their whole size, not from the frame they first show.
    const meets = (x: number) => cornerFrames(scene(HANGAR, [actor('w3', 'reader', x)]), MS, corner, fps, 'clear').length > 0;
    const edge = Array.from({ length: 60 }, (_, k) => Math.round((0.3 + k * 0.005) * 1000) / 1000).filter(meets).at(-1)!;
    expect(edge).toBeGreaterThan(corner.x1);
    const grows = cornerFrames(scene(HANGAR, [actor('w3', 'reader', edge, { enter: { atMs: 1000, from: 'none' } })]), MS, corner, fps, 'clear', undefined, 'cartoon');
    expect(grows[0]).toBeGreaterThan(frameOf(1000) + 3);
  });

  it('the presenter report counts a walk past his corner while he is on screen, by the whole walker', () => {
    const p = scene(HANGAR, [actor('w1', 'reader', 0.6, { exit: { atMs: 2000, to: 'left' } })]);
    const scenes = [{ id: 'SH001', template: 'stage', startMs: 0, endMs: MS, params: p }];
    const on = [{ fromMs: 0, toMs: MS }];
    expect(narratorOverlaps(scenes, on, corner, fps)).toBe(0);
    const n = narratorOverlaps(scenes, on, corner, fps, undefined, 'calm');
    expect(n).toBeGreaterThan(0);
    expect(n).toBe(cornerFrames(p, MS, corner, fps, 'overlap', undefined, 'calm').length);
    // Not while he is away.
    expect(narratorOverlaps(scenes, [{ fromMs: 0, toMs: 2000 }], corner, fps, undefined, 'calm')).toBe(0);
  });

  it('whether a walk would pass him is decided before the camera is final: where the clearing will leave them, with the shot camera or the set as it is', () => {
    const w = (o: Partial<StageActor>) => actor('w1', 'reader', 0.6, o);
    const past = (a: StageActor, way: 'on' | 'off', cam = camera(), box = corner) => walksPastCorner(scene(HANGAR, [a], cam), a, way, MS, box, fps, 'calm');
    expect(past(w({ exit: { atMs: 2000, to: 'left' } }), 'off')).toBe(true);
    expect(past(w({ enter: { atMs: 1000, from: 'left' } }), 'on')).toBe(true);
    // The other way of a walk, the other side, a pop or no walk at all: no.
    expect(past(w({ enter: { atMs: 1000, from: 'left' } }), 'off')).toBe(false);
    expect(past(w({ exit: { atMs: 2000, to: 'left' } }), 'on')).toBe(false);
    expect(past(w({ exit: { atMs: 2000, to: 'right' } }), 'off')).toBe(false);
    expect(past(w({ enter: { atMs: 1000, from: 'right' } }), 'on')).toBe(false);
    expect(past(w({ exit: { atMs: 2000, to: 'none' } }), 'off')).toBe(false);
    expect(past(w({}), 'on')).toBe(false);
    // On from one side and off to the other: each way by itself.
    const across = (from: 'left' | 'right', to: 'left' | 'right') => w({ enter: { atMs: 500, from }, exit: { atMs: 2500, to } });
    expect([past(across('right', 'left'), 'on'), past(across('right', 'left'), 'off')]).toEqual([false, true]);
    expect([past(across('left', 'right'), 'on'), past(across('left', 'right'), 'off')]).toEqual([true, false]);
    // Walking on to a spot in it: walkCornerFrames leaves that to the clearing, which will stand them right of it, and from
    // there the walk passes it.
    const inIt = actor('w1', 'reader', 0.2, { enter: { atMs: 1000, from: 'left' } });
    expect(walkCornerFrames(scene(HANGAR, [inIt]), inIt, MS, corner, fps, 'calm')).toEqual([]);
    expect(past(inIt, 'on')).toBe(true);
    // Up on a gallery, above it: no.
    expect(past(actor('w1', 'reader', 0.6, { y: 0.4, height: 0.3, exit: { atMs: 2000, to: 'left' } }), 'off')).toBe(false);
    // Unless the shot frames them close: with its own camera the walk passes it, though with the set as it is it does not.
    const gallery = actor('w1', 'reader', 0.6, { y: 0.4, height: 0.3, enter: { atMs: 1000, from: 'left' } });
    expect(walkCornerFrames(scene(HANGAR, [gallery]), gallery, MS, corner, fps, 'calm')).toEqual([]);
    expect(past(gallery, 'on', camera(2, 0, -0.25))).toBe(true);
    // Framed close on the place's lower half, the walk goes by above a corner low in the frame; the camera may yet be
    // eased back, and with the set as it is the walk passes it.
    const low = { x0: 0, x1: 0.3, y0: 0.92, y1: 1 };
    const close = { keys: [{ atMs: 0, zoom: 2, x: 0, y: 0.25, ease: 'smooth' as const }] };
    const on = w({ enter: { atMs: 1000, from: 'left' } });
    expect(walkCornerFrames(scene(HANGAR, [on], close), on, MS, low, fps, 'calm')).toEqual([]);
    expect(past(on, 'on', close, low)).toBe(true);
  });

  it('a walk past him is a pop where they stand; one the build added goes by the other side where that passes no one and not him', () => {
    const past = (q: StageActor, way: 'on' | 'off') => (way === 'on' ? q.enter.from : q.exit?.to) === 'left';
    const off = scene(HANGAR, [actor('a1', 'officer', 0.5, { exit: { atMs: at, to: 'left' } })]);
    const r = waysClear(off, { ...calm, past });
    expect(r.params.actors[0]!.exit).toEqual({ atMs: at, to: 'none' });
    expect(r.notes).toEqual(["a1 goes off where they stand rather than walk off to the left past the narrator's corner (KI-814)"]);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    // Without him, or by the other side: the very same scene.
    expect(waysClear(off, calm).params).toBe(off);
    const right = scene(HANGAR, [actor('a1', 'officer', 0.5, { exit: { atMs: at, to: 'right' } })]);
    expect(waysClear(right, { ...calm, past }).params).toBe(right);
    // Sent off by the build: by the right, where no one is in the way; with someone there, where they stand.
    const picked = waysClear(off, { ...calm, past, picked: new Set(['a1']) });
    expect(picked.params.actors[0]!.exit).toEqual({ atMs: at, to: 'right' });
    expect(picked.notes).toEqual(["a1 walks off to the right, not the left past the narrator's corner (KI-814)"]);
    const crowd = scene(HANGAR, [actor('a1', 'officer', 0.5, { exit: { atMs: at, to: 'left' } }), actor('a2', 'crew-1', 0.75)]);
    expect(waysClear(crowd, { ...calm, past, picked: new Set(['a1']) }).params.actors[0]!.exit).toEqual({ atMs: at, to: 'none' });
    // With the other side passing him as well, where they stand too, and it says so of the way they were to take.
    const bothSides = (_q: StageActor, way: 'on' | 'off') => way === 'off';
    const neither = waysClear(off, { ...calm, past: bothSides, picked: new Set(['a1']) });
    expect(neither.params.actors[0]!.exit).toEqual({ atMs: at, to: 'none' });
    expect(neither.notes).toEqual(["a1 goes off where they stand rather than walk off to the left past the narrator's corner (KI-814)"]);
    // Coming on from his side through someone as well: both said, under both KIs.
    const both = scene(HANGAR, [actor('a1', 'officer', 0.4), actor('a2', 'reader', 0.7, { enter: { atMs: 500, from: 'left' } })]);
    const b = waysClear(both, { ...calm, past });
    expect(b.params.actors[1]!.enter).toEqual({ atMs: 500, from: 'none' });
    expect(b.notes).toEqual(["a2 comes on where they stand rather than walk on from the left through a1 and past the narrator's corner (KI-749, KI-814)"]);
  });

  it('someone still here at a cut whose every way off passes him pops away where they stand just after it, rather than vanish', () => {
    // Story 1's SH015: the newspaper reader, still in the police office at the cut, would have walked off behind him.
    const shrug = actor('a2', 'reader', 0.62, { enter: { atMs: 0, from: 'here' }, poses: [{ atMs: 0, sprite: sprite('reader', 'magazine') }, { atMs: MS - 665, sprite: sprite('reader', 'shrug') }], hops: [MS - 665] });
    const last = { params: scene(HANGAR, [shrug]), sceneMs: MS };
    const empty = scene(HANGAR, []);
    // Every walk off meets what the shot keeps clear for him; standing where they stand does not.
    const clear = (c: StageActor) => !c.exit || c.exit.to === 'none';
    const r = leaveAfterCut(empty, MS, last, { has, motion: 'calm', clear });
    expect(r.params.actors).toHaveLength(1);
    expect(r.params.actors[0]).toMatchObject({ id: 'a2-out', x: 0.62, enter: { atMs: 0, from: 'here' }, exit: { atMs: LEAVE_STEP_MS, to: 'none' }, poses: [{ atMs: 0, sprite: sprite('reader', 'shrug') }] });
    expect(r.notes).toEqual(["1 person(s) still here at the cut pop away where they stand just after it: no way off is clear of the people here and of the narrator's corner (KI-814)"]);
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
    expect(r.blocked).toBeUndefined();
    // Where even standing there is not clear, they vanish at the cut, as before, counted (KI-822 offers the shot again
    // without what it keeps clear).
    const blocked = leaveAfterCut(empty, MS, last, { has, motion: 'calm', clear: () => false });
    expect(blocked.notes).toEqual(["1 person(s) still here at the cut vanish at it: no way off just after it is clear of the people here and of the narrator's corner"]);
    expect(blocked.blocked).toBe(1);
    expect(blocked.params).toBe(empty);
  });

  it("a presenter beat's room: its staging says who walks on or off past it while he stands in it, so the scenes are built again with it kept clear", () => {
    const p = scene(HANGAR, [actor('w1', 'reader', 0.6, { exit: { atMs: 2000, to: 'left' } })]);
    const note = "1 person(s) walk on or off past the narrator's room for his presenter beat while he stands in it: staging moves only where people stand (KI-814)";
    expect(presenterRoom(p, MS, 1000, MS, corner, { fps, motion: 'calm' })).toMatchObject({ how: 'staging', notes: [note] });
    // Before the walk, or measured standing (as before): nothing to say.
    expect(presenterRoom(p, MS, 500, 1500, corner, { fps, motion: 'calm' })).toMatchObject({ how: 'staging', notes: [] });
    expect(presenterRoom(p, MS, 1000, MS, corner, { fps })).toMatchObject({ how: 'staging', notes: [] });
    // The camera's fallback is checked with each person where the stage draws them as well: no ease of it clears a walk
    // off across his room during the beat.
    const stands = scene(HANGAR, [actor('w1', 'reader', 0.75)]);
    const walksOff = scene(HANGAR, [actor('w1', 'reader', 0.75, { exit: { atMs: 2000, to: 'left' } })]);
    expect(presenterRoom(stands, MS, 1000, 3000, corner, { fps, room: 'camera', motion: 'calm' })).toMatchObject({ how: 'camera' });
    expect(presenterRoom(walksOff, MS, 1000, 3000, corner, { fps, room: 'camera', motion: 'calm' })).toBeNull();
    expect(presenterRoom(walksOff, MS, 1000, 3000, corner, { fps, room: 'camera' })).toMatchObject({ how: 'camera' });
  });

  it('in the scene builder: a walk off by his side is a pop where they stand, then a walk off by the other side (KI-828); by the other side, or without him, it stays', () => {
    const planned = (p: RenderStageParams): PlannedScene => ({ id: 'SH001', shotKey: 'SH001', startMs: 0, endMs: MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
    const build = (p: RenderStageParams, narrator: boolean, rooms?: ReadonlyMap<string, typeof corner>) =>
      buildScenes({ planned: [planned(p)], has, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: () => 0.5, places: { rooms: new Map(), vehicles: new Map() }, ...(narrator ? { narrator: { height: 0.4 } } : {}), ...(rooms ? { rooms } : {}) });
    const exitOf = (b: ReturnType<typeof build>) => (b.final[0]!.params as RenderStageParams).actors.find((a) => a.id === 'o1')!.exit;
    const left = scene(HANGAR, [actor('o1', 'officer', 0.55, { exit: { atMs: 2500, to: 'left' } })]);
    const told = build(left, true);
    // Off where they stand, they would shrink away to nothing there: they walk off by the right (KI-828).
    expect(exitOf(told)).toEqual({ atMs: 2500, to: 'right' });
    expect(told.reports[0]!.notes).toEqual(
      expect.arrayContaining(["o1 goes off where they stand rather than walk off to the left past the narrator's corner (KI-814)", '1 person(s) walk off rather than shrink away to nothing where they stand (KI-828)']),
    );
    expect(exitOf(build(left, false))).toEqual({ atMs: 2500, to: 'left' });
    expect(exitOf(build(scene(HANGAR, [actor('o1', 'officer', 0.55, { exit: { atMs: 2500, to: 'right' } })]), true))).toEqual({ atMs: 2500, to: 'right' });
    // With a presenter beat in the shot, what it keeps clear is his corner and the room for the beat, and it says so.
    const beat = build(left, true, new Map([['SH001', { x0: 0, x1: 0.36, y0: 0.1, y1: 1 }]]));
    expect(exitOf(beat)).toEqual({ atMs: 2500, to: 'right' });
    expect(beat.reports[0]!.notes).toEqual(expect.arrayContaining(["o1 goes off where they stand rather than walk off to the left past the narrator's corner and the room for his presenter beat (KI-814)"]));
  });

  it('in the scene builder: someone still here at a cut whose ways off pass him or someone else pops away where they stand just after it, or stays to its end (KI-828)', () => {
    // The reader, still here at the cut (the shot before had no time for them to walk off: KI-792), walks off by the
    // near side, the left, without him; with him there, that way passes his corner and the other passes the officer.
    const planned = (id: string, startMs: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
    const reader = actor('a2', 'reader', 0.45, { poses: [{ atMs: 0, sprite: sprite('reader') }, { atMs: MS - 665, sprite: sprite('reader', 'shrug') }] });
    const shots = [planned('SH001', 0, scene(HANGAR, [actor('a1', 'officer', 0.75), reader])), planned('SH002', MS, scene(HANGAR, [actor('n1', 'officer', 0.75)]))];
    const build = (narrator: boolean) => buildScenes({ planned: shots, has, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: () => 0.5, places: { rooms: new Map(), vehicles: new Map() }, ...(narrator ? { narrator: { height: 0.4 } } : {}) });
    const out = (b: ReturnType<typeof build>) => (b.final[1]!.params as RenderStageParams).actors.find((a) => a.id === 'a2-out')!;
    expect(out(build(false)).exit?.to).toBe('left');
    const told = build(true);
    // The story leaves the hangar after this shot: popping away, they would shrink away to nothing where they stand,
    // so they stay to its end instead (KI-828).
    expect(out(told).exit).toBeUndefined();
    expect(told.reports[1]!.notes).toEqual(
      expect.arrayContaining([
        "1 person(s) still here at the cut pop away where they stand just after it: no way off is clear of the people here and of the narrator's corner (KI-814)",
        '1 person(s) stay to the end of the shot rather than shrink away to nothing where they stand (KI-828)',
      ]),
    );
    // Where the next shot of the hangar shows where they stood, without them, they cannot stay: they pop away as
    // before, counted (GONE), and the shot is offered with him stepped aside (KI-828).
    const more = [...shots, planned('SH003', 2 * MS, scene(HANGAR, [actor('m1', 'officer', 0.75)]))];
    const next = buildScenes({ planned: more, has, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: () => 0.5, places: { rooms: new Map(), vehicles: new Map() }, narrator: { height: 0.4 } });
    expect(out(next).exit?.to).toBe('none');
    expect(next.asides?.get('SH002')?.notes).toEqual(expect.arrayContaining([expect.stringContaining('(KI-828)')]));
  });

  it('a camera changed after the ways are settled (a cut joined within one place) brings no walk into his corner', () => {
    // The shot before is framed close and up on a gallery; the next would open on that framing and move on from there,
    // where its gallery walker, walking on clear of his corner with the shot's own camera and the set as it is, would
    // cross it. Easing from twice as close to the whole set is more than a camera moves within the shot at its pace
    // (KI-825), so the two shots meet on a framing between the two instead, with no walk into his corner either.
    const g = actor('g1', 'reader', 0.6, { y: 0.4, height: 0.3, enter: { atMs: 1000, from: 'left' } });
    const up = camera(2, 0, -0.25);
    const a = scene(HANGAR, [actor('s1', 'officer', 0.7, { y: 0.4, height: 0.3 })], up);
    const b = scene(HANGAR, [g]);
    expect(cornerFrames(b, MS, corner, fps, 'clear', calm.aspect, 'calm')).toEqual([]);
    expect(cornerFrames({ ...b, camera: up }, MS, corner, fps, 'clear', calm.aspect, 'calm').length).toBeGreaterThan(0);
    const joined = joinCut({ params: a, sceneMs: MS }, { params: b, sceneMs: MS }, { corner, maxHold: 60_000, ...calm })!;
    expect(joined.b!.note).toContain('between the two');
    expect(cornerFrames(joined.b!.params, MS, corner, fps, 'clear', calm.aspect, 'calm')).toEqual([]);
    expect(cornerFrames(joined.a!.params, MS, corner, fps, 'clear', calm.aspect, 'calm')).toEqual([]);
  });
});

describe('the way people face is kept across the cut, then turned to the action (KI-740)', () => {
  /** A place's facings: one person drawn once each, the way they faced (their spot does not matter). */
  const facings = (...people: [string, boolean][]) => new Map(people.map(([who, flip]) => [who, [{ x: 0.5, flip }]]));

  it('a place remembers the way each person faced at the end of its shot, turns and all', () => {
    const p = scene(HANGAR, [actor('a1', 'crew-1', 0.7, { flip: true }), actor('a2', 'crew-2', 0.3, { turns: [1000] })]);
    expect([...facingAfter(p, facings(['crew-1', false], ['crew-3', true]))]).toEqual([
      ['crew-1', [{ x: 0.7, flip: true }]],
      ['crew-3', [{ x: 0.5, flip: true }]],
      ['crew-2', [{ x: 0.3, flip: true }]],
    ]);
  });

  it('whoever stood here at the cut faces the way they faced; anyone else as staged', () => {
    const p = scene(HANGAR, [actor('b1', 'crew-1', 0.3, { turns: [2000] }), actor('b2', 'crew-2', 0.7)]);
    const r = keepFacing(p, new Set(['b1']), facings(['crew-1', true], ['crew-2', true]));
    expect([facingAt(r.params.actors[0]!, 0), facingAt(r.params.actors[0]!, 2000)]).toEqual([true, false]);
    expect(r.params.actors[1]).toBe(p.actors[1]);
    expect(r.notes).toEqual(['1 person(s) face the way they faced when the story last left this place']);
    expect(keepFacing(p, new Set(['b1']), facings(['crew-1', false]))).toEqual({ params: p, notes: [] });
    expect(keepFacing(p, new Set(), facings(['crew-1', true]))).toEqual({ params: p, notes: [] });
    expect(keepFacing(p, new Set(['b1']), undefined)).toEqual({ params: p, notes: [] });
  });

  it('each copy of one drawing faces the way the copy it is faced (KI-767)', () => {
    const p = scene(HANGAR, [actor('b1', 'crew-1', 0.25), actor('b2', 'crew-1', 0.75)]);
    const before = new Map([['crew-1', [{ x: 0.3, flip: false }, { x: 0.7, flip: true }]]]);
    expect(keepFacing(p, new Set(['b1', 'b2']), before).params.actors.map((a) => facingAt(a, 0))).toEqual([false, true]);
    expect([...facingAfter(scene(HANGAR, [actor('a2', 'crew-1', 0.7, { flip: true }), actor('a1', 'crew-1', 0.3)]), undefined)]).toEqual([
      [
        'crew-1',
        [
          { x: 0.3, flip: false },
          { x: 0.7, flip: true },
        ],
      ],
    ]);
  });

  it('anyone else faces the group from the first frame', () => {
    const p = scene(HANGAR, [actor('a1', 'crew-1', 0.3, { flip: true }), actor('a2', 'crew-2', 0.7)]);
    const r = faceTheAction(p, MS, new Set());
    expect(r.params.actors.map((a) => [a.flip, a.turns])).toEqual([
      [undefined, undefined],
      [true, undefined],
    ]);
    expect(r.notes).toEqual(['2 person(s) turned to face the group where they now stand']);
    expect(faceTheAction(r.params, MS, new Set()).params).toBe(r.params);
  });

  it('someone held at the cut turns to the group a moment in: with a change of pose soon after, else then', () => {
    const held = actor('b1', 'crew-1', 0.7, { poses: [{ atMs: 0, sprite: sprite('crew-1') }, { atMs: 800, sprite: sprite('crew-1', 'point') }] });
    const p = scene(HANGAR, [held, actor('b2', 'crew-2', 0.3)]);
    const r = faceTheAction(p, MS, new Set(['b1']));
    expect([r.params.actors[0]!.flip, r.params.actors[0]!.turns, r.params.actors[0]!.poses]).toEqual([undefined, [800], held.poses]);
    expect(r.params.actors[1]).toBe(p.actors[1]);
    expect(r.notes).toEqual(['1 person(s) still facing the way they faced across the cut turn to the group a moment in']);
    // No change of pose soon after: they turn TURN_FROM in, the pose showing starting again there (its head kept in place).
    const plain = faceTheAction(scene(HANGAR, [actor('b1', 'crew-1', 0.7), actor('b2', 'crew-2', 0.3)]), MS, new Set(['b1'])).params.actors[0]!;
    expect([plain.turns, plain.poses]).toEqual([[TURN_FROM], [{ atMs: 0, sprite: sprite('crew-1') }, { atMs: TURN_FROM, sprite: sprite('crew-1') }]]);
  });

  it('someone held turns to a newcomer once the newcomer sets off on, not this near the end of the shot', () => {
    const walksOn = (atMs: number) => scene(HANGAR, [actor('b1', 'crew-1', 0.4), { ...actor('b2', 'crew-2', 0.2), enter: { atMs, from: 'left' } }]);
    expect(faceTheAction(walksOn(1000), MS, new Set(['b1'])).params.actors[0]!.turns).toEqual([1000 + TURN_FROM]);
    const late = walksOn(MS - 500);
    expect(faceTheAction(late, MS, new Set(['b1']))).toEqual({ params: late, notes: [] });
  });

  it('someone walking on faces the way they walk and turns to the group as they arrive (render 4 walked people on backwards)', () => {
    const walker = { ...actor('b2', 'crew-2', 0.7, { flip: true }), enter: { atMs: 500, from: 'left' as const } };
    const r = faceTheAction(scene(HANGAR, [actor('b1', 'crew-1', 0.3), walker]), MS, new Set());
    const w = r.params.actors[1]!;
    expect([w.turns, facingAt(w, 500), facingAt(w, 500 + ARRIVE_MS)]).toEqual([[500 + ARRIVE_MS], false, true]);
    expect(r.notes).toEqual(['1 person(s) walk on facing the way they walk', '1 person(s) turn to the group as they arrive']);
    // From the right they walk on facing left, already toward the group: nothing to turn.
    const fromRight = scene(HANGAR, [actor('b1', 'crew-1', 0.3), { ...walker, enter: { atMs: 500, from: 'right' as const } }]);
    expect(faceTheAction(fromRight, MS, new Set()).params).toBe(fromRight);
  });

  it('someone walking off faces the way they go, turning as they set off; a turn to the group just before that is left out', () => {
    const r = faceTheAction(scene(HANGAR, [actor('b1', 'crew-1', 0.3, { exit: { atMs: 3000, to: 'left' } }), actor('b2', 'crew-2', 0.7, { flip: true })]), MS, new Set());
    expect(r.params.actors[0]!.turns).toEqual([3000]);
    expect(r.notes).toEqual(['1 person(s) turn to the way they walk off']);
    const soon = faceTheAction(scene(HANGAR, [actor('b1', 'crew-1', 0.7, { exit: { atMs: TURN_FROM + 200, to: 'left' } }), actor('b2', 'crew-2', 0.3)]), MS, new Set(['b1']));
    expect(soon.params.actors[0]!.turns).toEqual([TURN_FROM + 200]);
    expect(soon.notes).toEqual(['1 person(s) turn to the way they walk off']);
  });

  it('someone alone in the shot has no one to turn to; nothing already facing the action is touched', () => {
    const lone = scene(HANGAR, [actor('b1', 'crew-1', 0.3, { flip: true })]);
    expect(faceTheAction(lone, MS, new Set(['b1'])).params).toBe(lone);
    const walker = scene(HANGAR, [{ ...actor('b1', 'crew-1', 0.7), enter: { atMs: 500, from: 'left' } }]);
    expect(faceTheAction(walker, MS, new Set()).params).toBe(walker);
    const facing = scene(HANGAR, [actor('b1', 'crew-1', 0.3), actor('b2', 'crew-2', 0.7, { flip: true })]);
    expect(faceTheAction(facing, MS, new Set(['b1', 'b2']))).toEqual({ params: facing, notes: [] });
  });
});

describe('the continuity check at the cuts within one place (KI-740)', () => {
  const shot = (id: string, i: number, p: RenderStageParams, transitionIn?: string): ContinuityScene => ({ id, template: 'stage', startMs: i * MS, endMs: (i + 1) * MS, params: p, ...(transitionIn ? { transitionIn } : {}) });
  const here = (a: StageActor): StageActor => ({ ...a, enter: { atMs: 0, from: 'here' } });
  // Here, people are there from their shot's first frame unless said otherwise: one popping up where they stand is a
  // fault of its own (POP, KI-827).
  const actor = (id: string, who: string, x: number, o: Partial<StageActor> = {}): StageActor => person(id, who, x, { enter: { atMs: 0, from: 'here' }, ...o });
  const pair = (a: StageActor[], b: StageActor[], camA = camera(), camB = camera()) => continuityFlags([shot('SH001', 0, scene(HANGAR, a, camA)), shot('SH002', 1, scene(HANGAR, b, camB))]);

  it('finds nothing at a clean cut', () => {
    expect(pair([actor('a1', 'crew-1', 0.3), actor('a2', 'crew-2', 0.7, { flip: true })], [here(actor('b1', 'crew-1', 0.3)), here(actor('b2', 'crew-2', 0.7, { flip: true }))])).toEqual([]);
    expect(continuityCheck([])).toEqual({ name: 'continuity', ok: true, detail: 'no one moves, grows or shrinks, changes pose, turns round, vanishes or appears at a cut within one place, no object vanishes, appears or moves there, no camera jumps there, no head changes size at a change of pose, no one on stage is cut off by the frame, no one pops up from nothing or shrinks away to nothing, no one glides on or off in a standing drawing, no object blinks into the picture, no one takes up or sets down a thing out of their reach, and no thought bubble trails to no one' });
  });

  it('VANISH: gone at the cut (back later in the shot, or not in it); APPEAR: there from the first frame, not there before', () => {
    const flags = pair([actor('a1', 'crew-1', 0.3), actor('a2', 'crew-2', 0.7)], [{ ...actor('b1', 'crew-1', 0.3), enter: { atMs: 300, from: 'none' } }, here(actor('b3', 'mechanic', 0.5))]);
    expect(flags.map((f) => f.detail)).toEqual([
      'VANISH SH001→SH002 crew-1 (base): gone at the cut, back at 300 ms (none)',
      'VANISH SH001→SH002 crew-2 (base): not in the new shot',
      'APPEAR SH001→SH002 mechanic (base): there from the first frame, not there when the shot before ended',
    ]);
    // Someone who walked off in the shot before, or who stood outside the new shot's frame, is no fault.
    expect(pair([actor('a1', 'crew-1', 0.3, { exit: { atMs: 3000, to: 'left' } }), actor('a2', 'crew-2', 0.1)], [], camera(1), camera(1.5, 0.15))).toEqual([]);
  });

  it('MOVE: a head elsewhere in the place by MOVE_MIN of the frame or more (three times that across a plain change of zoom); TURN: facing the other way', () => {
    const flags = pair([actor('a1', 'crew-1', 0.3), actor('a2', 'crew-2', 0.7)], [here(actor('b1', 'crew-1', 0.33)), here(actor('b2', 'crew-2', 0.7 + MOVE_MIN / 2, { flip: true }))]);
    expect(flags.map((f) => [f.kind, f.who])).toEqual([
      ['MOVE', 'crew-1'],
      ['TURN', 'crew-2'],
    ]);
    expect(flags[0]!.size).toBeCloseTo(0.03, 9);
    expect(flags.map((f) => f.detail)).toEqual(['MOVE SH001→SH002 crew-1: head +3.0% of the frame in the new shot (base → base)', 'TURN SH001→SH002 crew-2: faces the other way (base → base)']);
    // (In close, the camera looks down to the feet, as every shot is framed: someone cut off is a fault of its own, CROP.)
    const zoomed = (x: number) => pair([actor('a1', 'crew-1', 0.4)], [here(actor('b1', 'crew-1', x))], camera(1), camera(1.5, 0, 0.12));
    expect(zoomed(0.42)).toEqual([]);
    expect(zoomed(0.43).map((f) => f.kind)).toEqual(['MOVE']);
    // A turn in the shot before counts: they face the way they faced at its end.
    expect(pair([actor('a1', 'crew-1', 0.3, { turns: [1000] })], [here(actor('b1', 'crew-1', 0.3, { flip: true }))])).toEqual([]);
  });

  it('REFRAME: a small change of camera at a straight cut, neither the same framing nor a plain change (KI-734)', () => {
    expect(pair([], [], camera(1.2, 0.05), camera(1.2, 0.06)).map((f) => f.detail)).toEqual(['REFRAME SH001→SH002: zoom 1.20→1.20, the picture moves 1.2% of the frame']);
    expect(pair([], [], camera(1.2, 0.05), camera(1.2, 0.05))).toEqual([]);
    expect(pair([], [], camera(1.2, 0.05), camera(1.6, 0.05))).toEqual([]);
  });

  it('APPEAR: someone who went off during the shot before and pops up again as the next opens (KI-795); someone else popping up is a POP (KI-827)', () => {
    const gone = actor('a1', 'crew-1', 0.3, { exit: { atMs: 2000, to: 'left' } });
    const pops = (who: string, atMs = 40): StageActor => ({ ...actor('b1', who, 0.3), enter: { atMs, from: 'none' } });
    expect(pair([gone], [pops('crew-1')]).map((f) => [f.kind, f.who, f.detail])).toEqual([['APPEAR', 'crew-1', 'APPEAR SH001→SH002 crew-1 (base): went off before the cut and pops up again 40 ms after it']]);
    // A newcomer popping up where they stand, however soon after the cut, pops up from nothing (KI-827: not, as KI-795
    // had it, how the cartoon brings people on).
    expect(pair([gone], [pops('mechanic')]).map((f) => [f.kind, f.who, f.scene, f.from, f.cutaways, f.detail])).toEqual([['POP', 'mechanic', 'SH002', 'SH002', 0, 'POP SH002 mechanic (base): pops up from nothing 40 ms into the shot']]);
    // Back at a beat of the shot, they come back in their own time, but from nothing (POP); walking on, nothing.
    expect(pair([gone], [pops('crew-1', AT_THE_CUT_MS)]).map((f) => f.detail)).toEqual([`POP SH002 crew-1 (base): pops up from nothing ${AT_THE_CUT_MS} ms into the shot`]);
    expect(pair([gone], [{ ...actor('b1', 'crew-1', 0.3), enter: { atMs: 40, from: 'left' } }])).toEqual([]);
    // Someone still standing there when the shot ended who blinks out and back is a VANISH, counted once.
    expect(pair([actor('a1', 'crew-1', 0.3)], [pops('crew-1')]).map((f) => f.kind)).toEqual(['VANISH']);
    // Where they pop up was out of the first shot's frame: nothing was seen to be empty at the cut, but they still pop
    // up in the new shot's.
    expect(pair([gone], [{ ...pops('crew-1'), x: 0.9 }], camera(2, -0.25, 0.2)).map((f) => f.kind)).toEqual(['POP']);
    // After a cutaway time has passed: coming back is theirs to do, but not from nothing.
    const away = scene(BASE, [actor('c1', 'mechanic', 0.5)]);
    expect(continuityFlags([shot('SH001', 0, scene(HANGAR, [gone])), shot('SH002', 1, away), shot('SH003', 2, scene(HANGAR, [pops('crew-1')]))]).map((f) => f.detail)).toEqual(['POP SH003 crew-1 (base): pops up from nothing 40 ms into the shot']);
  });

  it(`GROW: a head drawn ${GROW_MIN * 100}% larger or smaller from one pose to the next within a shot, each pose at its own scale (KI-726)`, () => {
    const heads = new Map([[sprite('crew-1'), 0.2], [sprite('crew-1', 'point'), 0.25], [sprite('crew-1', 'shrug'), 0.21]]);
    const headSize = (s: string) => heads.get(s);
    const one = (poses: StageActor['poses'], o: Partial<StageActor> = {}, opts: Parameters<typeof continuityFlags>[3] = { headSize }) =>
      continuityFlags([shot('SH001', 0, scene(HANGAR, [actor('a1', 'crew-1', 0.3, { poses, ...o })]))], undefined, undefined, opts);
    const to = (pose: string, scale?: number) => [{ atMs: 0, sprite: sprite('crew-1') }, { atMs: 1500, sprite: sprite('crew-1', pose), ...(scale === undefined ? {} : { scale }) }];
    expect(one(to('point')).map((f) => [f.kind, f.who, f.scene, f.from, f.detail])).toEqual([['GROW', 'crew-1', 'SH001', 'SH001', 'GROW SH001 crew-1: head drawn 25.0% larger at 1500 ms (base → point)']]);
    expect(one([{ atMs: 0, sprite: sprite('crew-1', 'point') }, { atMs: 1500, sprite: sprite('crew-1') }]).map((f) => f.detail)).toEqual(['GROW SH001 crew-1: head drawn 20.0% smaller at 1500 ms (point → base)']);
    // Drawn at its scale the head is the size it was: 0.25 × 0.8 = 0.2.
    expect(one(to('point', 0.8))).toEqual([]);
    // A scale given by hand that swells a head of the same size is seen too.
    expect(one(to('shrug', 1.2)).map((f) => f.detail)).toEqual(['GROW SH001 crew-1: head drawn 26.0% larger at 1500 ms (base → shrug)']);
    // Less than the least that shows; a drawing not measured; a change before they are on, or after they have gone.
    expect(one(to('shrug'))).toEqual([]);
    expect(one(to('crouch'))).toEqual([]);
    expect(one(to('point'), { enter: { atMs: 2000, from: 'left' } })).toEqual([]);
    expect(one(to('point'), { exit: { atMs: 1000, to: 'left' } })).toEqual([]);
    // Not told the heads' sizes, the check does not look.
    expect(one(to('point'), {}, {})).toEqual([]);
    // It is counted with the cuts' faults, after the sizes at a cut.
    const check = continuityCheck(one(to('point')));
    expect(check.detail).toBe('1 fault(s) at cuts within one place and within shots (1 GROW): GROW SH001 crew-1: head drawn 25.0% larger at 1500 ms (base → point)');
  });

  it(`CROP: someone standing on stage drawn ${CROP_MIN * 100}% of the frame or more past its edge, the pose they show as it is drawn (KI-801); not someone walking off just after a cut`, () => {
    const one = (a: StageActor, cam = camera(), opts: Parameters<typeof continuityFlags>[3] = {}) => continuityFlags([shot('SH001', 0, scene(HANGAR, [a], cam))], undefined, undefined, opts);
    const crew = (o: Partial<StageActor> = {}, x = 0.5) => actor('a1', 'crew-1', x, o);
    // Whole in the picture: the set as it is, and in close with the camera looking down to the feet.
    expect(one(crew())).toEqual([]);
    expect(one(crew(), camera(1.5, 0, 0.12))).toEqual([]);
    // In close at the set's own height, the frame ends above the feet of someone at the floor line: 0.4% of the frame
    // at zoom 1.12, which does not show; 2.2% at 1.16, which does.
    expect(one(crew(), camera(1.12))).toEqual([]);
    expect(one(crew(), camera(1.16)).map((f) => [f.kind, f.who, f.scene, f.from, f.detail])).toEqual([['CROP', 'crew-1', 'SH001', 'SH001', 'CROP SH001 crew-1: cut off at the bottom of the frame, by 2.2% of it at most, for 4000 ms from 0 ms']]);
    expect(one(crew(), camera(1.16))[0]!.size).toBeCloseTo((0.95 - (0.5 + 0.5 / 1.16)) * 1.16, 9);
    // Looking left from in close, the frame ends short of someone on the right.
    expect(one(crew({}, 0.9), camera(1.16, -0.068, 0.068)).map((f) => f.detail)).toEqual(['CROP SH001 crew-1: cut off at the right of the frame, by 13.3% of it at most, for 4000 ms from 0 ms']);
    // The pose they show, as it is drawn: one drawn wide reaches past the set's edge where a standing figure does not
    // (the pictures' shapes), and one drawn larger reaches over the frame's top from the moment it is shown.
    const wide = (path: string) => (path.endsWith('/flung.png') ? 1 : 0.5);
    const flung = crew({ poses: [{ atMs: 0, sprite: sprite('crew-1') }, { atMs: 1500, sprite: sprite('crew-1', 'flung') }] }, 0.9);
    expect(one(flung)).toEqual([]);
    expect(one(flung, camera(), { aspect: wide }).map((f) => f.detail)).toEqual(['CROP SH001 crew-1: cut off at the right of the frame, by 4.1% of it at most, for 2500 ms from 1500 ms']);
    const reach = crew({ poses: [{ atMs: 0, sprite: sprite('crew-1') }, { atMs: 1500, sprite: sprite('crew-1', 'reach'), scale: 1.5 }] });
    expect(one(reach, camera(1.5, 0, 0.12)).map((f) => f.detail)).toEqual(['CROP SH001 crew-1: cut off at the top of the frame, by 13.0% of it at most, for 2500 ms from 1500 ms']);
    // Counted from where they stand while they are on: from their entrance, until they set off.
    expect(one(crew({ enter: { atMs: 2000, from: 'left' } }), camera(1.16)).map((f) => f.detail)).toEqual(['CROP SH001 crew-1: cut off at the bottom of the frame, by 2.2% of it at most, for 2000 ms from 2000 ms']);
    expect(one(crew({ exit: { atMs: 3000, to: 'left' } }), camera(1.16)).map((f) => f.detail)).toEqual(['CROP SH001 crew-1: cut off at the bottom of the frame, by 2.2% of it at most, for 3000 ms from 0 ms']);
    // Someone still there at the cut whom the shot does not stage walks off just after it (KI-792): framed without them.
    expect(one(here(crew({ exit: { atMs: LEAVE_AFTER_MS, to: 'left' } })), camera(1.16))).toEqual([]);
    expect(one(here(crew({ exit: { atMs: LEAVE_AFTER_MS + 100, to: 'left' } })), camera(1.16)).map((f) => f.kind)).toEqual(['CROP']);
    // It is counted with the rest, after the people who vanish or appear.
    expect(continuityCheck(one(crew(), camera(1.16))).detail).toBe('1 fault(s) at cuts within one place and within shots (1 CROP): CROP SH001 crew-1: cut off at the bottom of the frame, by 2.2% of it at most, for 4000 ms from 0 ms');
  });

  it('a dissolve is time passing: not checked', () => {
    const a = shot('SH001', 0, scene(HANGAR, [actor('a1', 'crew-1', 0.3)]));
    const b = scene(HANGAR, []);
    expect(continuityFlags([a, shot('SH002', 1, b, 'fade')])).toEqual([]);
    expect(continuityFlags([a, shot('SH002', 1, b, 'cut')]).map((f) => f.kind)).toEqual(['VANISH']);
  });

  it('across a cutaway: someone seen elsewhere is not compared, someone gone is covered by it, someone blinking out and back is not', () => {
    const hangar = scene(HANGAR, [actor('a1', 'crew-1', 0.3), actor('a2', 'crew-2', 0.5), actor('a3', 'crew-3', 0.7)]);
    const away = scene(BASE, [actor('c1', 'crew-2', 0.5)]);
    const back = scene(HANGAR, [{ ...actor('b1', 'crew-1', 0.3), enter: { atMs: 200, from: 'none' } }]);
    expect(continuityFlags([shot('SH001', 0, hangar), shot('SH002', 1, away), shot('SH003', 2, back)]).map((f) => [f.detail, f.cutaways])).toEqual([
      ['VANISH SH001→SH003 (after 1 cutaway) crew-1 (base): gone at the cut, back at 200 ms (none)', 1],
    ]);
    // More than MAX_CUTAWAYS shots of other places between: not compared.
    const others = Array.from({ length: MAX_CUTAWAYS + 1 }, (_, k) => shot(`SHC${k}`, k + 1, scene(BASE, [])));
    // (Coming on 200 ms in where they stand, they still pop up from nothing: KI-827.)
    expect(continuityFlags([shot('SH001', 0, hangar), ...others, shot('SH009', MAX_CUTAWAYS + 2, back)]).map((f) => f.kind)).toEqual(['POP']);
  });

  it('the check is information, the most visible faults first, five of them named', () => {
    const flags = pair(
      [actor('a1', 'crew-1', 0.16), actor('a2', 'crew-2', 0.3), actor('a3', 'crew-3', 0.5), actor('a4', 'crew-4', 0.7), actor('a5', 'crew-5', 0.9)],
      [here(actor('b1', 'crew-1', 0.18)), here(actor('b2', 'crew-2', 0.35)), here(actor('b4', 'crew-4', 0.7, { flip: true }))],
      camera(1.1, 0.03),
      camera(1.1, 0.04),
    );
    expect(flags.map((f) => `${f.kind} ${f.who ?? ''}`.trim())).toEqual(['VANISH crew-3', 'VANISH crew-5', 'MOVE crew-2', 'MOVE crew-1', 'REFRAME', 'TURN crew-4']);
    const check = continuityCheck(flags);
    expect(check.ok).toBe(false);
    expect(check.detail).toBe(`6 fault(s) at cuts within one place and within shots (2 VANISH, 2 MOVE, 1 REFRAME, 1 TURN): ${flags.slice(0, 5).map((f) => f.detail).join('; ')}; …`);
    expect(INFORMATION_CHECKS).toContain('continuity');
  });
});

describe('the scene builder (with places)', () => {
  const planned = (id: string, startMs: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
  const scenes = [
    planned('SH001', 0, scene(HANGAR, [actor('a1', 'crew-1', 0.3), actor('a2', 'crew-2', 0.7, { flip: true })])),
    planned('SH002', MS, scene(HANGAR, [{ ...actor('b1', 'crew-1', 0.3), enter: { atMs: 300, from: 'none' } }, { ...actor('b2', 'mechanic', 0.7, { flip: true }), enter: { atMs: 1500, from: 'right' } }])),
  ];
  const build = (withPlaces: boolean) =>
    buildScenes({ planned: scenes, has, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', ...(withPlaces ? { places: { rooms: new Map(), vehicles: new Map() } } : {}) });
  const checked = (b: ReturnType<typeof build>): ContinuityScene[] => b.final.map((s) => ({ id: s.id, template: s.template, startMs: s.startMs, endMs: s.endMs, params: s.params }));

  it('whoever the next shot of the place opens without walks off before the cut, facing the way they go; whoever it opens on is there from its first frame', () => {
    const built = build(true);
    const [first, second] = built.final.map((s) => s.params as RenderStageParams);
    const off = first!.actors[1]!;
    expect([off.exit, off.turns]).toEqual([{ atMs: MS - LEAVE_MS, to: 'right' }, [MS - LEAVE_MS]]);
    expect(second!.actors[0]!.enter).toEqual({ atMs: 0, from: 'here' });
    expect(built.reports[0]!.notes).toEqual(expect.arrayContaining(['1 person(s) walk off before the cut: the next shot of this place opens without them', '1 person(s) turn to the way they walk off']));
    expect(continuityFlags(checked(built))).toEqual([]);
    // Without places, crew-2 is just gone. Crew-1, staged popping back up 300 ms in, is there from the cut, as without
    // places too (KI-827).
    const bare = build(false);
    expect(continuityFlags(checked(bare)).map((f) => `${f.kind} ${f.who}`)).toEqual(['VANISH crew-2']);
    expect((bare.final[1]!.params as RenderStageParams).actors[0]!.enter).toEqual({ atMs: 0, from: 'here' });
  });
});

describe("someone with no way off clear of the narrator's corner: offered going by it with him stepped aside (KI-822)", () => {
  // The reader is still here at the cut (the shot before had no time for them to walk off: KI-792); the next shot's
  // framing (closer, KI-694's kind of push) puts where they stand in his corner. Every way off passes him or the
  // officer, and standing there to pop away meets his corner too: with him on screen they vanish at the cut.
  const vanish = "1 person(s) still here at the cut vanish at it: no way off just after it is clear of the people here and of the narrator's corner";
  const planned = (id: string, startMs: number, p: RenderStageParams, o: Partial<PlannedScene> = {}): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [], ...o });
  const reader = actor('a2', 'reader', 0.3, { poses: [{ atMs: 0, sprite: sprite('reader') }, { atMs: MS - 665, sprite: sprite('reader', 'shrug') }] });
  const shots = (o: { back?: boolean; fade?: boolean } = {}) => [
    planned('SH001', 0, scene(HANGAR, [actor('a1', 'officer', 0.7), reader])),
    planned('SH002', MS, scene(HANGAR, [actor('n1', 'officer', 0.7)], camera(1.5)), o.fade ? ({ transitionIn: 'fade' } as unknown as Partial<PlannedScene>) : {}),
    // The next shot of the place has them back where they stood, as it opens.
    ...(o.back ? [planned('SH003', 2 * MS, scene(HANGAR, [actor('n1', 'officer', 0.7), actor('r3', 'reader', 0.3)], camera(1.5)))] : []),
  ];
  const build = (planned: PlannedScene[], narrator = true) =>
    buildScenes({ planned, has, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: () => 0.5, places: { rooms: new Map(), vehicles: new Map() }, ...(narrator ? { narrator: { height: 0.4 } } : {}) });
  type Built = ReturnType<typeof build>;
  const flags = (final: Built['final']) =>
    continuityFlags(final.map((x) => ({ id: x.id, template: x.template, startMs: x.startMs, endMs: x.endMs, params: x.params, ...(x.transitionIn ? { transitionIn: x.transitionIn } : {}) })))
      .filter((f) => f.who)
      .map((f) => `${f.kind} ${f.who}`);
  // The scenes as played with him stepped aside for each offered.
  const played = (b: Built) =>
    b.final.map((x) => {
      const aside = b.asides?.get(x.id);
      const carried = [...(b.asides ?? new Map())].find(([, y]) => y.next?.id === x.id)?.[1].next;
      return aside ? { ...x, params: aside.params } : carried ? { ...x, params: carried.params } : x;
    });

  it('built with him there they vanish at the cut; the shot offered has them walk off by his corner, nothing else of it changed', () => {
    const b = build(shots());
    expect(b.reports[1]!.notes).toContain(vanish);
    expect(flags(b.final)).toEqual(['VANISH reader']);
    expect([...b.asides!.keys()]).toEqual(['SH002']);
    const aside = b.asides!.get('SH002')!;
    const p = b.final[1]!.params as RenderStageParams;
    p.actors.forEach((x, k) => expect(aside.params.actors[k]).toBe(x));
    expect(aside.params.actors.slice(p.actors.length)).toMatchObject([{ id: 'a2-out', x: 0.3, enter: { atMs: 0, from: 'here' }, exit: { to: 'left' } }]);
    expect({ ...aside.params, actors: p.actors }).toEqual(p);
    expect(RenderStageParams.safeParse(aside.params).success).toBe(true);
    expect(aside.replaces).toEqual([vanish]);
    expect(aside.notes).toEqual([
      "1 person(s) still here at the cut, with no way off clear of the narrator's corner, no longer vanish at it, he stepping aside for this shot (1 walking off) (KI-822)",
      // No walking drawing of theirs to walk off in (KI-859).
      'a2-out still glide on or off: no walking drawing of theirs holding what they hold, or no room for more poses (KI-859)',
    ]);
    expect(aside.why).toBe('someone still here at the cut has no way off clear of his corner (KI-822)');
    expect(aside.next).toBeUndefined();
    expect(flags(played(b))).toEqual([]);
    // Without him the walk off is the shot as built, and nothing is offered.
    const plain = build(shots(), false);
    expect(plain.asides).toBeUndefined();
    expect(flags(plain.final)).toEqual([]);
  });

  it('where the next shot of the place has them back as it opens, they stay through the shot instead, and the next opens with them there', () => {
    const b = build(shots({ back: true }));
    // Built with him there, gone at the first cut, they pop up from nothing as the next shot of the place opens: walking
    // on is blocked as walking off was, and being there from its first frame would have them appear at the cut (KI-827).
    expect(flags(b.final)).toEqual(['VANISH reader', 'POP reader']);
    const aside = b.asides!.get('SH002')!;
    const stays = aside.params.actors.at(-1)!;
    expect(stays).toMatchObject({ id: 'a2-out', enter: { atMs: 0, from: 'here' } });
    expect(stays.exit).toBeUndefined();
    expect(aside.notes).toEqual([
      "1 person(s) still here at the cut, with no way off clear of the narrator's corner, no longer vanish at it, he stepping aside for this shot (1 staying through it where they stand, the next shot of this place having them back as it opens) (KI-822)",
    ]);
    expect(aside.next).toMatchObject({ id: 'SH003', note: '1 person(s) there as the shot opens, not popping up: they stayed through the shot before, the narrator stepping aside for it (KI-822)' });
    expect(aside.next!.params).not.toEqual(b.final[2]!.params);
    expect(RenderStageParams.safeParse(aside.next!.params).success).toBe(true);
    expect(flags(played(b))).toEqual([]);
  });

  // The plan types only a dip (never recorded as cornered); a fade, which the continuity check does not compare across
  // either, is held off all the same.
  it('nothing offered into a fade (a move in time: no one is seen to vanish across it)', () => {
    const b = build(shots({ fade: true }));
    expect(b.reports[1]!.notes).toContain(vanish);
    expect(flags(b.final)).toEqual([]);
    expect(b.asides).toBeUndefined();
  });
});

describe("someone with no way back on clear of the narrator's corner: offered walking on by it with him stepped aside (KI-823)", () => {
  const planned = (id: string, startMs: number, p: RenderStageParams, o: Partial<PlannedScene> = {}): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [], ...o });
  const reader = (x: number) => actor('a2', 'reader', x, { poses: [{ atMs: 0, sprite: sprite('reader') }, { atMs: MS - 665, sprite: sprite('reader', 'shrug') }] });
  const shots = (o: { x?: number; off?: number; side?: 'left' | 'right'; pass?: number; dip?: boolean } = {}) => [
    planned('SH001', 0, scene(HANGAR, [actor('a1', 'officer', o.off ?? 0.75), reader(o.x ?? 0.45)])),
    planned('SH002', MS, scene(HANGAR, [actor('n1', 'officer', o.off ?? 0.75, { enter: { atMs: 200, from: 'none' } }), actor('c2', 'crew-1', o.pass ?? o.x ?? 0.45, { enter: { atMs: 1500, from: o.side ?? 'right' }, exit: { atMs: 3200, to: o.side ?? 'right' } })])),
    planned('SH003', 2 * MS, scene(HANGAR, [actor('n1', 'officer', o.off ?? 0.75), actor('r3', 'reader', o.x ?? 0.45, { poses: [{ atMs: 0, sprite: sprite('reader', 'shrug') }] })]), o.dip ? { transitionIn: 'dip' } : {}),
  ];
  const build = (planned: PlannedScene[], narrator = true) =>
    buildScenes({ planned, has, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: () => 0.5, places: { rooms: new Map(), vehicles: new Map() }, ...(narrator ? { narrator: { height: 0.4 } } : {}) });
  const flags = (final: ReturnType<typeof build>['final']) =>
    continuityFlags(final.map((x) => ({ id: x.id, template: x.template, startMs: x.startMs, endMs: x.endMs, params: x.params, ...(x.transitionIn ? { transitionIn: x.transitionIn } : {}) })))
      .filter((f) => f.who)
      .map((f) => `${f.kind} ${f.who}`);
  const played = (b: ReturnType<typeof build>) => b.final.map((x) => (b.asides?.get(x.id) ? { ...x, params: b.asides.get(x.id)!.params } : x));
  const pops = "1 person(s) who went off in the shot before pop up again where they stand: no way on clear of the narrator's corner (KI-812)";

  // The reader has no time to walk off before the first cut; a crewman comes on where they stand in the shot between,
  // so they go just after it (KI-792), and the next shot of the place has them back where they stood as it opens.
  // With him on screen their way off and back on by the left passes his corner, and by the right the officer: they pop
  // away (KI-814), and pop up again as the third shot opens. (With him on screen the crewman, new to the hangar, has
  // no way on and off clear of him and the officer either: they pop up where the reader stood, and away; with him
  // stepped aside for the second shot they walk on by his corner, KI-827.)
  it('built with him there they pop up again; the shot offered has them walk back on by his corner, nothing else of it changed', () => {
    const b = build(shots());
    expect(b.reports[2]!.notes).toContain(pops);
    expect(flags(b.final)).toEqual(['APPEAR reader', 'POP crew-1', 'GONE crew-1', 'GONE reader']);
    expect([...b.asides!.keys()]).toEqual(['SH003', 'SH002']);
    const crew = b.asides!.get('SH002')!;
    expect(crew.params.actors.find((a) => a.id === 'c2')!.enter).toEqual({ atMs: 1500, from: 'left' });
    // Their way off with him there passes his corner as well, as does the reader's (still here at the cut, KI-814):
    // with him stepped aside each walks off rather than shrink away where they stand (KI-828).
    expect(crew.params.actors.find((a) => a.id === 'c2')!.exit).toEqual({ atMs: 3200, to: 'left' });
    expect(crew.params.actors.find((a) => a.id === 'a2-out')!.exit?.to).toBe('left');
    expect(crew.replaces).toEqual([
      "1 person(s) still pop up from nothing where they stand: no way on clear of the narrator's corner (KI-827)",
      "2 person(s) still shrink away to nothing where they stand: no way off clear of the narrator's corner (KI-828)",
    ]);
    expect(crew.notes).toEqual([
      "1 person(s) with no way on clear of the narrator's corner come on rather than pop up from nothing where they stand, he stepping aside for this shot (KI-827)",
      "2 person(s) with no way off clear of the narrator's corner walk off, or stay to the end of the shot, rather than shrink away to nothing where they stand, he stepping aside for this shot (KI-828)",
      'c2, a2-out still glide on or off: no walking drawing of theirs holding what they hold, or no room for more poses (KI-859)',
    ]);
    expect(crew.why).toBe('someone has no way on clear of his corner and would pop up from nothing (KI-827); someone has no way off clear of his corner and would shrink away to nothing (KI-828)');
    const aside = b.asides!.get('SH003')!;
    const p = b.final[2]!.params as RenderStageParams;
    expect(aside.params.actors.find((a) => a.id === 'r3')!.enter).toEqual({ atMs: 0, from: 'left' });
    for (const [k, x] of p.actors.entries()) if (x.id !== 'r3') expect(aside.params.actors[k]).toBe(x);
    expect({ ...aside.params, actors: p.actors }).toEqual(p);
    expect(RenderStageParams.safeParse(aside.params).success).toBe(true);
    expect(aside.replaces).toEqual([pops]);
    expect(aside.notes).toEqual([
      "1 person(s) who went off in the shot before, with no way back on clear of the narrator's corner, walk back on rather than pop up again where they stand, he stepping aside for this shot (KI-823)",
      'r3 still glide on or off: no walking drawing of theirs holding what they hold, or no room for more poses (KI-859)',
    ]);
    expect(aside.why).toBe('someone who went off in the shot before has no way back on clear of his corner (KI-823)');
    expect(aside.next).toBeUndefined();
    expect(flags(played(b))).toEqual([]);
    // Without him they walk off and back on by the left in the shots as built, and nothing is offered.
    const plain = build(shots(), false);
    expect(plain.asides).toBeUndefined();
    expect((plain.final[2]!.params as RenderStageParams).actors.find((a) => a.id === 'r3')!.enter).toEqual({ atMs: 0, from: 'left' });
    expect(flags(plain.final)).toEqual([]);
  });

  it('of two popping up again, both are there as the third shot opens where a crewman with no way off makes the cut into it dip; nothing offered for it', () => {
    // The crew member beside the reader goes as they do (a second crewman comes on where they stand), and the third
    // shot has them back with a change of pose 400 ms in: no room to walk on. The second crewman has no way off clear of
    // the people here, him stepped aside or not: they stay to the second shot's end, the cut into the third dipping
    // through black (KI-884), a move in time, so the reader and the crew member beside them are there as it opens, not
    // popping up again, and the notes that said they would are gone.
    const late = actor('a3', 'crew-2', 0.6, { poses: [{ atMs: 0, sprite: sprite('crew-2') }, { atMs: MS - 665, sprite: sprite('crew-2', 'shrug') }] });
    const [a, b2, c] = shots();
    const add = (x: PlannedScene, actor: StageActor): PlannedScene => ({ ...x, params: scene(HANGAR, [...(x.params as RenderStageParams).actors, actor]) });
    const b = build([
      add(a!, late),
      add(b2!, actor('c3', 'crew-1', 0.6, { enter: { atMs: 1500, from: 'right' }, exit: { atMs: 3200, to: 'right' } })),
      add(c!, actor('r4', 'crew-2', 0.6, { poses: [{ atMs: 0, sprite: sprite('crew-2', 'shrug') }, { atMs: 400, sprite: sprite('crew-2', 'point') }] })),
    ]);
    expect(b.final.map((x) => x.transitionIn)).toEqual([undefined, undefined, 'dip']);
    expect(b.reports[1]!.notes).toEqual(expect.arrayContaining(["1 person(s) with no other way off stay to the end of the shot, the cut to the place's next shot dipping through black, a move in time, rather than shrink away to nothing where they stand (KI-884)"]));
    expect(b.reports[2]!.notes).toEqual(expect.arrayContaining(['the cut into it dips through black, a move in time: someone in SH002 with no other way off stays to its end (KI-884)', '2 person(s) there from the first frame rather than pop up from nothing where they stand (KI-827)']));
    expect(b.reports[2]!.notes.join('; ')).not.toContain('pop up again');
    for (const id of ['r3', 'r4']) expect((b.final[2]!.params as RenderStageParams).actors.find((x) => x.id === id)!.enter).toEqual({ atMs: 0, from: 'here' });
    expect(flags(b.final)).toEqual(['POP crew-1', 'POP crew-1', 'GONE crew-1', 'GONE reader', 'GONE crew-2']);
    // Nothing to offer for the third shot; the second's step aside has its crewmen walk on and off by his corner, the
    // crew member beside the reader, every way off passing someone, still shrinking away as played (KI-828).
    expect([...b.asides!.keys()]).toEqual(['SH002']);
    expect(flags(played(b))).toEqual(['POP crew-1', 'GONE crew-2']);
  });

  it('nothing offered after a dip (a move in time: they may be back where they stood), nor where they pop up for want of room', () => {
    const dipped = build(shots({ dip: true }));
    expect([...dipped.asides!.keys()]).toEqual(['SH002']);
    expect(flags(dipped.final)).toEqual(['POP crew-1', 'GONE reader']);
    // A change of pose just after the third shot opens leaves them no room to walk on: they pop up as before.
    const [a, b2, c] = shots();
    const busy = { ...c!, params: { ...(c!.params as RenderStageParams), actors: (c!.params as RenderStageParams).actors.map((x) => (x.id === 'r3' ? { ...x, poses: [...x.poses, { atMs: 400, sprite: sprite('reader', 'point') }] } : x)) } };
    const room = build([a!, b2!, busy]);
    expect(room.reports[2]!.notes).toContain("1 person(s) who went off in the shot before pop up again where they stand: no room to walk on before their next change of pose, turn or walk off, or the shot's end (KI-812)");
    expect([...room.asides!.keys()]).toEqual(['SH002']);
  });
});
