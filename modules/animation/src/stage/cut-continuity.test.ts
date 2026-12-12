import { RenderStageParams, type StageActor, type StageCameraKey } from '@docengine/core';
import { facingAt } from '@docengine/render';
import { describe, expect, it } from 'vitest';
import { INFORMATION_CHECKS } from '../sfx/checks.ts';
import { buildScenes } from './build.ts';
import { CROP_MIN, GROW_MIN, MAX_CUTAWAYS, MOVE_MIN, continuityCheck, continuityFlags, type ContinuityScene } from './continuity.ts';
import { ARRIVE_MS, AT_THE_CUT_MS, LEAVE_AFTER_MS, LEAVE_MIN_MS, LEAVE_MS, LEAVE_STEP_MS, SEEN_MS, TURN_FROM, afterCutWays, faceTheAction, facingAfter, keepFacing, leaveAfterCut, leaveBeforeCut, openingPeople, passedBy, walkOffSides, waysClear } from './places.ts';
import type { PlannedScene } from './plan.ts';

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

  it("take the first of their ways that is clear of the shot's people, who are staged as if they were not there", () => {
    // Render 4's SH015: the reader, still at the desk at the cut, faces left; an officer pops up to their left and another
    // walks on from the right as the shot's first word lands, 225 ms in. Off by the right, the nearer side, from TURN_FROM
    // on, they pass the one walking on; off by the left a beat after the cut they are gone first.
    const look = { ...calm, aspect: () => 0.5 };
    const p = scene(HANGAR, [actor('a1', 'officer', 0.42, { enter: { atMs: 225, from: 'none' } }), actor('a2', 'crew-1', 0.781, { enter: { atMs: 225, from: 'right' } })]);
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
    expect(leaveAfterCut(on, MS, last([{ ...shrug, x: 0.657 }]), look)).toEqual({ params: on, notes: [blocked] });
    // Nor where the shot keeps clear for the narrator.
    expect(leaveAfterCut(p, MS, last([{ ...shrug, x: 0.657 }]), { ...look, clear: () => false }).notes).toEqual([`${blocked} and of the narrator's corner`]);
    // Standing up moves with the way: blocked to the left, they stand up and set off to the right.
    const seated = actor('a2', 'reader', 0.3, { enter: { atMs: 0, from: 'here' }, poses: [{ atMs: 0, sprite: sprite('reader', 'seated-at-desk') }] });
    const up = leaveAfterCut(scene(HANGAR, [actor('a1', 'officer', 0.15, { enter: { atMs: 0, from: 'here' } })]), MS, last([seated]), look).params.actors[1]!;
    expect([up.exit, up.turns]).toEqual([{ atMs: TURN_FROM, to: 'right' }, undefined]);
    expect(up.poses).toEqual([{ atMs: 0, sprite: sprite('reader', 'seated-at-desk') }, { atMs: TURN_FROM, sprite: sprite('reader') }]);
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
    // The camera pushes in on the officer: held in frame with them, the reader would have pulled it back to 1.4.
    const built = build({ keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }, { atMs: 2000, zoom: 1.5, x: -0.1, y: 0, ease: 'smooth' }] });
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

  it('in the scene builder: someone the choreographer sends off through the man beside them goes off where they stand', () => {
    const planned = (id: string, startMs: number, p: RenderStageParams): PlannedScene => ({ id, shotKey: id, startMs, endMs: startMs + MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
    const shots = [planned('SH001', 0, scene(HANGAR, [actor('o1', 'officer', 0.35, { exit: { atMs: 2500, to: 'right' } }), actor('c1', 'crew-1', 0.65)]))];
    const built = buildScenes({ planned: shots, has, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: () => 0.5, places: { rooms: new Map(), vehicles: new Map() } });
    const p = built.final[0]!.params as RenderStageParams;
    expect(p.actors.find((a) => a.id === 'o1')!.exit).toEqual({ atMs: 2500, to: 'none' });
    expect(built.reports[0]!.notes).toEqual(expect.arrayContaining(['o1 goes off where they stand rather than walk off to the right through c1 (KI-749)']));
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
  const pair = (a: StageActor[], b: StageActor[], camA = camera(), camB = camera()) => continuityFlags([shot('SH001', 0, scene(HANGAR, a, camA)), shot('SH002', 1, scene(HANGAR, b, camB))]);

  it('finds nothing at a clean cut', () => {
    expect(pair([actor('a1', 'crew-1', 0.3), actor('a2', 'crew-2', 0.7, { flip: true })], [here(actor('b1', 'crew-1', 0.3)), here(actor('b2', 'crew-2', 0.7, { flip: true }))])).toEqual([]);
    expect(continuityCheck([])).toEqual({ name: 'continuity', ok: true, detail: 'no one moves, grows or shrinks, changes pose, turns round, vanishes or appears at a cut within one place, no object vanishes, appears or moves there, no camera jumps there, no head changes size at a change of pose, no one on stage is cut off by the frame, no object blinks into the picture, and no thought bubble trails to no one' });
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

  it('APPEAR: someone who went off during the shot before and pops up again as the next opens (KI-795); someone new to the place popping up is an entrance', () => {
    const gone = actor('a1', 'crew-1', 0.3, { exit: { atMs: 2000, to: 'left' } });
    const pops = (who: string, atMs = 40): StageActor => ({ ...actor('b1', who, 0.3), enter: { atMs, from: 'none' } });
    expect(pair([gone], [pops('crew-1')]).map((f) => [f.kind, f.who, f.detail])).toEqual([['APPEAR', 'crew-1', 'APPEAR SH001→SH002 crew-1 (base): went off before the cut and pops up again 40 ms after it']]);
    // A newcomer popping up as the shot opens is how the cartoon brings people on.
    expect(pair([gone], [pops('mechanic')])).toEqual([]);
    // Back at a beat of the shot, or walking on: they come back in their own time.
    expect(pair([gone], [pops('crew-1', AT_THE_CUT_MS)])).toEqual([]);
    expect(pair([gone], [{ ...actor('b1', 'crew-1', 0.3), enter: { atMs: 40, from: 'left' } }])).toEqual([]);
    // Someone still standing there when the shot ended who blinks out and back is a VANISH, counted once.
    expect(pair([actor('a1', 'crew-1', 0.3)], [pops('crew-1')]).map((f) => f.kind)).toEqual(['VANISH']);
    // Where they pop up was out of the first shot's frame: nothing was seen to be empty.
    expect(pair([gone], [{ ...pops('crew-1'), x: 0.9 }], camera(2, -0.25, 0.2))).toEqual([]);
    // After a cutaway time has passed: coming back is theirs to do.
    const away = scene(BASE, [actor('c1', 'mechanic', 0.5)]);
    expect(continuityFlags([shot('SH001', 0, scene(HANGAR, [gone])), shot('SH002', 1, away), shot('SH003', 2, scene(HANGAR, [pops('crew-1')]))])).toEqual([]);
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
    expect(continuityFlags([shot('SH001', 0, hangar), ...others, shot('SH009', MAX_CUTAWAYS + 2, back)])).toEqual([]);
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
    // Without places, crew-1 blinks out at the cut and pops back up 300 ms in, and crew-2 is just gone.
    expect(continuityFlags(checked(build(false))).map((f) => `${f.kind} ${f.who}`)).toEqual(['VANISH crew-1', 'VANISH crew-2']);
  });
});
