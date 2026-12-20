import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RenderStageParams, historyEconomicsGuide, narratorZone, type StageActor, type StageProp, type StagePropKey } from '@docengine/core';
import { facingAt } from '@docengine/render';
import { subject } from '@docengine/storyboard/testing';
import { describe, expect, it } from 'vitest';
import { INFORMATION_CHECKS } from '../sfx/checks.ts';
import {
  CALM_POSE,
  DANGER_CLEAR,
  DANGER_LEFT_NOTE,
  DANGER_SAFE_X,
  DANGER_WORDS,
  HANDLER_REACH,
  HANDLER_WORDS,
  STAGING_CLEAR,
  calmPose,
  clearOf,
  dangerCheck,
  dangerSafe,
  dangerScale,
  dangersLeft,
  facingDanger,
  keptBackAsBuilt,
  keptFromDanger,
  poseOfSprite,
  waryRank,
  type DangerOpts,
  type SceneDanger,
} from './danger.ts';
import { buildScenes } from './build.ts';
import { faceTheAction } from './places.ts';
import { ACTOR_SAFE_X, checkNewCast, planScenes, stageFromChoreography, type PlannedScene } from './plan.ts';
import { DANGER_RULE, POINTING_RULE, STAGING_PROMPT_VERSION, choreographySystemPrompt, planBrief } from './prompts.ts';
import { FRAME_ASPECT, MAX_OVERLAP, halfWidth } from './rules.ts';
import { STAGED_ADULT } from './set-scale.ts';
import type { SceneOutput } from './schemas.ts';
import type { CastIndex, CastPlan, ShotInput, StageWord } from './types.ts';

/**
 * THREAT-1 (KI-835). Story 1 in full as the system staged it (SYS-7) stood the two helicopter crews idle, arms folded, a
 * few steps from the fake bombs in the hangar: three of four independent reviewers flagged it, two as a blocker in nine
 * shots. Nothing knew a thing on the floor was something people keep back from. Code now keeps everyone not handling a
 * danger back from it, wary and facing it, and counts who is left.
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));

const BOMB = 'cast/props/decoy-plastic-box.png';
const LADDER = 'cast/props/ladder.png';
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
const MS = 4000;
/** Two crew members: crew-1 is drawn peering, crew-2 pointing and with arms folded. */
const POSES: Record<string, string[]> = { 'crew-1': ['peer'], 'crew-2': ['point', 'arms-folded'], 'masked-man': ['carry', 'crouch'], tech: ['kneel'] };
const opts = (o: Partial<DangerOpts> = {}): DangerOpts => ({
  sceneMs: MS,
  danger: (_p, k) => k === 'decoy-plastic-box',
  handler: (c) => c === 'tech',
  poses: (c) => POSES[c] ?? [],
  drawn: (c, pose) => (POSES[c] ?? []).includes(pose),
  safe: ACTOR_SAFE_X,
  ...o,
});
const byId = (actors: readonly StageActor[], id: string) => actors.find((a) => a.id === id)!;
const spritesOf = (a: StageActor) => a.poses.map((p) => p.sprite);
/** Side by side: their middles this far apart (their boxes overlap by no more than the rule). */
const sideBySide = (a: Pick<StageActor, 'height'>, b: Pick<StageActor, 'height'>) => (halfWidth(a) + halfWidth(b)) * (1 - MAX_OVERLAP);

describe('THREAT-1: what is a danger, who handles it, which poses are calm or wary', () => {
  it('a bomb, a fake one, an explosive, a gas leak, something on fire; never what is named for one', () => {
    for (const s of ['a ticking bomb', 'the fake bombs', 'plastic explosives', 'an explosive device', 'a grenade', 'a landmine', 'a land mine', 'dynamite', 'an IED', 'a gas leak', 'the car on fire', 'the building ablaze', 'a burning car', 'unexploded shells', 'a Molotov cocktail', 'a bomb, they thought'])
      expect(DANGER_WORDS.test(s), s).toBe(true);
    for (const s of ['a bomb disposal robot', 'the bomb squad', 'a bomb shelter', 'an explosives detector', 'bomb-sniffing dogs', 'a bomb threat call', 'a bomb scare', 'a fire engine', 'a fireplace', 'a campfire', 'a fire', 'flames', 'a bombastic speech', 'a bomber jacket', 'a photobomb', 'a decoy plastic box', 'a bomb bay door'])
      expect(DANGER_WORDS.test(s), s).toBe(false);
  });

  it('a bomb technician, a bomb squad, a firefighter handle one; a technician or an officer alone does not', () => {
    for (const s of ['a bomb technician', 'bomb squad officer', 'the bomb-disposal expert', 'an EOD specialist', 'a firefighter', 'a fire fighter', 'firemen', 'a hazmat crew', 'an explosives expert', 'a sapper'])
      expect(HANDLER_WORDS.test(s), s).toBe(true);
    for (const s of ['a technician', 'a police officer', 'the helicopter crews', 'a pilot', 'a robber', 'an expert'])
      expect(HANDLER_WORDS.test(s), s).toBe(false);
  });

  it('calm poses (the base drawing among them) and wary ones, the most telling first', () => {
    for (const p of ['neutral', 'idle', 'arms-folded', 'arms-crossed', 'waiting', 'relaxed', 'chatting', 'shrug', 'hands-in-pockets', 'leaning-on-wall', 'thumbs-up']) expect(calmPose(p), p).toBe(true);
    for (const p of ['peer', 'peering-at-box', 'pointing', 'step-back', 'hands-up', 'arms-folded-worried', 'run', 'carry', 'crouch', 'kneel']) expect(calmPose(p), p).toBe(false);
    expect(CALM_POSE.test('leaning')).toBe(true);
    expect(['peer', 'peek', 'point', 'step-back', 'hands-up', 'staring', 'run'].map(waryRank)).toEqual([0, 1, 2, 3, 4, 5, null]);
    expect(waryRank('backing-away')).toBe(3);
    expect(waryRank('pointing-at-the-box')).toBe(2);
    expect(waryRank('repeat')).toBe(null);
  });

  it('the pose of a sprite: "neutral" for a base drawing, none for a prop', () => {
    expect(poseOfSprite(sprite('crew-1'))).toBe('neutral');
    expect(poseOfSprite(sprite('crew-1', 'peer'))).toBe('peer');
    expect(poseOfSprite(BOMB)).toBe(null);
    expect(poseOfSprite('elsewhere/a.png')).toBe(null);
  });

  it('people stand DANGER_CLEAR from a danger as built, more from a big one; the plan, STAGING_CLEAR', () => {
    // About two and a half of their heights as built (KI-860); a few steps in the plan's frame of people drawn large.
    expect(DANGER_CLEAR).toBe(0.75);
    expect(STAGING_CLEAR).toBe(0.3);
    expect(clearOf({ height: 0.1 })).toBe(0.75);
    expect(clearOf({ height: 0.15 })).toBe(0.75);
    expect(clearOf({ height: 0.4 })).toBeCloseTo(0.75 + 0.25 / FRAME_ASPECT, 9);
    expect(clearOf({ height: 0.1 }, 1, STAGING_CLEAR)).toBe(0.3);
    expect(clearOf({ height: 0.4 }, 0.5, STAGING_CLEAR)).toBeCloseTo(0.15 + 0.325 / FRAME_ASPECT, 9);
  });
});

describe('THREAT-1: everyone not handling a danger is kept back from it, wary and facing it', () => {
  it('story 1: two crews idle a step from the bomb are stood back side by side on their side, made wary and turned to it', () => {
    const p = { actors: [actor('a1', 'crew-1', 0.35), actor('a2', 'crew-2', 0.42, { poses: [{ atMs: 0, sprite: sprite('crew-2') }, { atMs: 2000, sprite: sprite('crew-2', 'arms-folded') }] })], props: [prop('p1', BOMB, 0.3)] };
    const r = keptFromDanger(p, opts());
    const [a1, a2] = [byId(r.params.actors, 'a1'), byId(r.params.actors, 'a2')];
    expect(r.dangers).toEqual(['decoy-plastic-box']);
    expect(r.watchers).toEqual(['a1', 'a2']);
    expect(a1.x).toBe(0.6);
    expect(a2.x).toBeCloseTo(0.6 + sideBySide(a1, a2), 3);
    expect(r.moved).toEqual(['a1', 'a2']);
    // Each calm pose is the most telling wary pose they have, the same throughout; both face the bomb (left).
    expect(spritesOf(a1)).toEqual([sprite('crew-1', 'peer')]);
    expect(spritesOf(a2)).toEqual([sprite('crew-2', 'point'), sprite('crew-2', 'point')]);
    expect(r.wary).toEqual(['a1', 'a2']);
    expect([a1.flip, a2.flip]).toEqual([true, true]);
    expect(r.left).toEqual([]);
    expect(r.asked).toEqual([]);
    expect(r.notes).toContain('actor "a1" (crew-1) kept back from decoy-plastic-box (a danger they do not handle): x 0.35 → 0.6');
    expect(r.notes).toContain('actor "a2" (crew-2) wary while decoy-plastic-box is on stage: calm pose(s) → "point"');
    // The bomb itself stays where it was; the input is not changed.
    expect(r.params.props).toBe(p.props);
    expect(p.actors[0]!.x).toBe(0.35);
  });

  it('those already back stay where they are; one on the far side is kept back on theirs', () => {
    const r = keptFromDanger({ actors: [actor('a1', 'crew-1', 0.1), actor('a2', 'crew-2', 0.4)], props: [prop('p1', BOMB, 0.55)] }, opts());
    // a1 is past the left edge already (and past the frame's safe edge: never pulled in); a2 goes to the left edge.
    expect(byId(r.params.actors, 'a1').x).toBe(0.1);
    expect(byId(r.params.actors, 'a2').x).toBe(0.25);
    expect(r.moved).toEqual(['a2']);
    expect(byId(r.params.actors, 'a2').flip).toBeUndefined();
  });

  it('a side without room sends its farthest to the other side', () => {
    const r = keptFromDanger({ actors: [actor('a1', 'crew-1', 0.55), actor('a2', 'crew-2', 0.62)], props: [prop('p1', BOMB, 0.45)] }, opts());
    // The right side has room for one at 0.75; the second would stand past 0.85.
    expect(byId(r.params.actors, 'a1').x).toBe(0.75);
    expect(byId(r.params.actors, 'a2').x).toBe(0.15);
    expect(r.shifted).toEqual([]);
    expect([byId(r.params.actors, 'a1').flip, byId(r.params.actors, 'a2').flip]).toEqual([true, undefined]);
  });

  it('with no room either side, dangers no one handles are moved aside together, the least that gives room', () => {
    // Story 1's hangar: the boxes at 0.38 and 0.53, the crews at 0.73 and 0.8.
    const p = { actors: [actor('a1', 'crew-1', 0.73), actor('a2', 'crew-2', 0.8)], props: [prop('p1', BOMB, 0.38), prop('p2', BOMB, 0.53)] };
    const r = keptFromDanger(p, opts());
    expect(r.shifted).toEqual(['p1', 'p2']);
    const [b1, b2] = r.params.props.map((x) => x.keys[0]!.x);
    expect(b2! - b1!).toBeCloseTo(0.15, 9);
    expect(b1).toBeGreaterThanOrEqual(DANGER_SAFE_X[0]);
    const xs = r.params.actors.map((a) => a.x);
    // Everyone clear of both boxes, side by side, inside the frame's safe edge.
    for (const x of xs) for (const b of [b1!, b2!]) expect(Math.abs(x - b)).toBeGreaterThanOrEqual(STAGING_CLEAR - 1e-9);
    expect(Math.max(...xs)).toBeLessThanOrEqual(ACTOR_SAFE_X[1] + 1e-9);
    expect(xs[1]! - xs[0]!).toBeGreaterThanOrEqual(sideBySide(p.actors[0]!, p.actors[1]!) - 1e-3);
    // The least: one step less would not have given the second room.
    expect(b2! + STAGING_CLEAR + sideBySide(p.actors[0]!, p.actors[1]!)).toBeLessThanOrEqual(ACTOR_SAFE_X[1] + 1e-9);
    expect(b2! + 0.01 + STAGING_CLEAR + sideBySide(p.actors[0]!, p.actors[1]!)).toBeGreaterThan(ACTOR_SAFE_X[1]);
    expect(r.notes.some((n) => n.startsWith('decoy-plastic-box moved aside '))).toBe(true);
    expect(r.left).toEqual([]);
  });

  it('with someone handling them, the dangers stay where they are: who has no room is left', () => {
    // Story 1's hangar as above, with a bomb technician between the boxes: moving them would take them from her.
    const p = { actors: [actor('a0', 'tech', 0.45), actor('a1', 'crew-1', 0.73), actor('a2', 'crew-2', 0.8)], props: [prop('p1', BOMB, 0.38), prop('p2', BOMB, 0.53)] };
    const r = keptFromDanger(p, opts());
    expect(r.shifted).toEqual([]);
    expect(r.params.props).toBe(p.props);
    expect(byId(r.params.actors, 'a0')).toBe(p.actors[0]);
    expect(r.left.length).toBeGreaterThan(0);
  });

  it('no one is packed out past the frame’s safe edge; one already out there, and clear, stays', () => {
    // The box's clearance runs past the safe edge on the right: the one beside it has no room there and goes to the
    // left; the one already out past the edge stays where they are.
    const p = { actors: [actor('a1', 'crew-1', 0.6), actor('a2', 'crew-2', 0.99)], props: [prop('p1', BOMB, 0.5)] };
    const r = keptFromDanger(p, opts({ safe: [0.04, 0.75] }));
    expect(r.params.actors.map((a) => a.x)).toEqual([0.2, 0.99]);
    expect(r.left).toEqual([]);
  });

  it('with room on the other side for only one, the one nearest the danger goes; the other is left, and said so', () => {
    // No room right of the box (its clearance runs past the safe edge), room for one on the left; a bomb technician at
    // it, so it stays where it is.
    const p = { actors: [actor('a0', 'tech', 0.5), actor('a1', 'crew-1', 0.7), actor('a2', 'crew-2', 0.55)], props: [prop('p1', BOMB, 0.5)] };
    const r = keptFromDanger(p, opts({ safe: [0.13, 0.75] }));
    expect(r.params.actors.map((a) => a.x)).toEqual([0.5, 0.7, 0.2]);
    expect(r.left).toEqual(['a1']);
  });

  it('a danger someone carries is never moved aside: who has no room is left, and said so', () => {
    const carried = prop('p1', BOMB, 0.3, 0, { keys: [key(0, 0.3), key(2000, 0.5)] });
    const p = { actors: [actor('a0', 'masked-man', 0.5), actor('a1', 'crew-1', 0.6), actor('a2', 'crew-2', 0.66), actor('a3', 'officer', 0.12)], props: [carried] };
    const r = keptFromDanger(p, opts());
    expect(r.shifted).toEqual([]);
    expect(r.watchers).toEqual(['a1', 'a2', 'a3']);
    // The masked man carries it (the nearest to its keys); the right has room for one at 0.8, the left only for the
    // officer, already back.
    expect(byId(r.params.actors, 'a0')).toBe(p.actors[0]);
    expect(r.params.actors.map((a) => a.x)).toEqual([0.5, 0.8, 0.66, 0.12]);
    expect(r.left).toEqual(['a2', 'a3']);
    expect(r.notes).toContain(`actor "a2" (crew-2) ${DANGER_LEFT_NOTE} decoy-plastic-box: no room to stand back`);
    expect(r.notes).toContain(`actor "a3" (officer) ${DANGER_LEFT_NOTE} decoy-plastic-box: no wary drawing`);
  });

  it('those handling it are left alone: a bomb technician, the one who carries it, the one who brings it on', () => {
    const tech = keptFromDanger({ actors: [actor('a1', 'tech', 0.32), actor('a2', 'crew-1', 0.4)], props: [prop('p1', BOMB, 0.3)] }, opts());
    expect(tech.watchers).toEqual(['a2']);
    expect(byId(tech.params.actors, 'a1').x).toBe(0.32);
    // Set down after the scene starts: the one nearest its first key, within HANDLER_REACH, brought it on.
    const brought = keptFromDanger({ actors: [actor('a1', 'masked-man', 0.3 + HANDLER_REACH - 0.01), actor('a2', 'crew-1', 0.1)], props: [prop('p1', BOMB, 0.3, 1000)] }, opts());
    expect(brought.watchers).toEqual(['a2']);
    // Story 1: the masked man sets down a pair of boxes, within reach of the first only; he handles both.
    const pair = keptFromDanger({ actors: [actor('a1', 'masked-man', 0.52, { enter: { atMs: 40, from: 'none' } })], props: [prop('p1', BOMB, 0.66, 600), prop('p2', BOMB, 0.74, 600)] }, opts());
    expect(pair.watchers).toEqual([]);
    expect(pair.params.actors[0]!.x).toBe(0.52);
    const tooFar = keptFromDanger({ actors: [actor('a1', 'masked-man', 0.3 + HANDLER_REACH + 0.01)], props: [prop('p1', BOMB, 0.3, 1000)] }, opts());
    expect(tooFar.watchers).toEqual(['a1']);
    // One there as the scene opens (with its first word) that stays put has no handler: everyone keeps back.
    const still = keptFromDanger({ actors: [actor('a1', 'masked-man', 0.32)], props: [prop('p1', BOMB, 0.3)] }, opts());
    expect(still.watchers).toEqual(['a1']);
    const opening = keptFromDanger({ actors: [actor('a1', 'masked-man', 0.32, { enter: { atMs: 225, from: 'none' } })], props: [prop('p1', BOMB, 0.3, 225)] }, opts());
    expect(opening.watchers).toEqual(['a1']);
  });

  it('only while it is there: someone gone before it comes on, or a calm pose before then, is left as it was', () => {
    const p = {
      actors: [
        actor('a1', 'crew-1', 0.35, { exit: { atMs: 900, to: 'none' } }),
        actor('a2', 'crew-2', 0.9, { poses: [{ atMs: 0, sprite: sprite('crew-2') }, { atMs: 1000, sprite: sprite('crew-2', 'arms-folded') }, { atMs: 2500, sprite: sprite('crew-2', 'run') }] }),
      ],
      props: [prop('p1', BOMB, 0.3, 2000)],
    };
    const r = keptFromDanger(p, opts());
    expect(r.watchers).toEqual(['a2']);
    // Base until 1000 is before it; arms folded from 1000 to 2500 is while it is there; running is not calm.
    expect(spritesOf(byId(r.params.actors, 'a2'))).toEqual([sprite('crew-2'), sprite('crew-2', 'point'), sprite('crew-2', 'run')]);
  });

  it('a wary pose asked for in this render is a need; with none at all the person is left calm, and said so', () => {
    const asked = keptFromDanger({ actors: [actor('a1', 'officer', 0.8)], props: [prop('p1', BOMB, 0.3)] }, opts({ poses: (c) => (c === 'officer' ? ['smile', 'step-back'] : []), drawn: () => false }));
    expect(spritesOf(byId(asked.params.actors, 'a1'))).toEqual([sprite('officer', 'step-back')]);
    expect(asked.asked).toEqual(['officer/step-back']);
    const none = keptFromDanger({ actors: [actor('a1', 'officer', 0.8)], props: [prop('p1', BOMB, 0.3)] }, opts());
    expect(spritesOf(byId(none.params.actors, 'a1'))).toEqual([sprite('officer')]);
    expect(none.left).toEqual(['a1']);
    expect(none.notes).toContain(`actor "a1" (officer) ${DANGER_LEFT_NOTE} decoy-plastic-box: no wary drawing`);
    // One drawn already comes before one asked for, at the same rank.
    const both = keptFromDanger({ actors: [actor('a1', 'officer', 0.8)], props: [prop('p1', BOMB, 0.3)] }, opts({ poses: () => ['pointing-up', 'point'], drawn: (_c, pose) => pose === 'point' }));
    expect(spritesOf(byId(both.params.actors, 'a1'))).toEqual([sprite('officer', 'point')]);
    expect(both.asked).toEqual([]);
  });

  it('a wary pose the person takes in the scene comes first, else the most telling', () => {
    const p = { actors: [actor('a1', 'crew-2', 0.8, { poses: [{ atMs: 0, sprite: sprite('crew-2') }, { atMs: 2000, sprite: sprite('crew-2', 'hands-up') }] })], props: [prop('p1', BOMB, 0.3)] };
    const r = keptFromDanger(p, opts({ poses: () => ['peer', 'hands-up'] }));
    expect(spritesOf(byId(r.params.actors, 'a1'))).toEqual([sprite('crew-2', 'hands-up'), sprite('crew-2', 'hands-up')]);
  });

  it('nothing changes where there is no danger: none marked, one in a thought bubble, one thrown out of the frame', () => {
    const p = { actors: [actor('a1', 'crew-1', 0.35)], props: [prop('p1', LADDER, 0.3), prop('p2', BOMB, 0.5, 0, { keys: [key(0, 0.5), key(2000, 1.2)] })] };
    const r = keptFromDanger(p, opts());
    expect(r.dangers).toEqual([]);
    expect(r.params).toBe(p);
    expect(keptFromDanger({ actors: p.actors, props: [prop('p1', BOMB, 0.3)] }, opts({ danger: () => false })).params.actors[0]).toBe(p.actors[0]);
  });

  it('an actor who need not change is the same object', () => {
    const p = { actors: [actor('a1', 'crew-1', 0.8, { poses: [{ atMs: 0, sprite: sprite('crew-1', 'peer') }], flip: true })], props: [prop('p1', BOMB, 0.3)] };
    const r = keptFromDanger(p, opts());
    expect(r.params.actors[0]).toBe(p.actors[0]);
    expect(r.moved).toEqual([]);
    expect(r.wary).toEqual([]);
  });
});

describe('THREAT-1: facing it as built, and what the render counts', () => {
  const scene = (actors: StageActor[], props: StageProp[]) =>
    RenderStageParams.parse({ set: { background: 'cast/sets/hangar.png', colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
  const D: SceneDanger = { keys: ['decoy-plastic-box'], watchers: ['a1', 'a2'], moved: 2, wary: 1, shifted: 0 };

  it('each watcher faces the nearest danger where it rests (none attached to a shape, none off the frame)', () => {
    const p = { actors: [actor('a1', 'crew-1', 0.7), actor('a2', 'crew-2', 0.1), actor('a3', 'officer', 0.9)], props: [prop('p1', BOMB, 0.4), prop('p2', BOMB, 0.2), prop('p3', BOMB, 0.9, 0, { attachTo: 'bubble' }), prop('p4', BOMB, 0.6, 0, { keys: [key(0, 0.6), key(1000, 1.3)] })] };
    expect([...facingDanger(p, D)]).toEqual([
      ['a1', 0.4],
      ['a2', 0.2],
    ]);
    expect(facingDanger(p, undefined).size).toBe(0);
    expect(facingDanger(scene([actor('a1', 'crew-1', 0.41)], [prop('p1', BOMB, 0.4)]), D).size).toBe(0);
  });

  it('the scene builder turns a watcher to it, alone or in a group', () => {
    // Alone, someone faces the frame's middle; kept back from a bomb, they face it.
    const p = scene([actor('a1', 'crew-1', 0.3)], [prop('p1', BOMB, 0.1)]);
    expect(faceTheAction(p, MS, new Set()).params.actors[0]!.flip).toBeUndefined();
    expect(faceTheAction(p, MS, new Set(), undefined, new Map([['a1', 0.1]])).params.actors[0]!.flip).toBe(true);
    // Alone and already here at the cut, facing the way they last faced: they turn round to it (alone they would not).
    expect(facingAt(faceTheAction(p, MS, new Set(['a1']), undefined, new Map([['a1', 0.1]])).params.actors[0]!, MS)).toBe(true);
    expect(facingAt(faceTheAction(p, MS, new Set(['a1'])).params.actors[0]!, MS)).toBe(false);
    // In a group: facing the group would face right, to a2; the bomb is left.
    const g = scene([actor('a1', 'crew-1', 0.5), actor('a2', 'crew-2', 0.8)], [prop('p1', BOMB, 0.2)]);
    expect(faceTheAction(g, MS, new Set()).params.actors[0]!.flip).toBeUndefined();
    expect(faceTheAction(g, MS, new Set(), undefined, new Map([['a1', 0.2]])).params.actors[0]!.flip).toBe(true);
  });

  it('who is left near or calm beside one as built, with the slack the builder’s spacing needs', () => {
    const built = [
      { id: 'SH001', template: 'stage', startMs: 0, endMs: MS, params: scene([actor('a1', 'crew-1', 0.85, { poses: [{ atMs: 0, sprite: sprite('crew-1', 'peer') }] }), actor('a2', 'crew-2', 0.3, { poses: [{ atMs: 0, sprite: sprite('crew-2', 'point') }] })], [prop('p1', BOMB, 0.1)]) },
      { id: 'SH002', template: 'stage', startMs: MS, endMs: 2 * MS, params: scene([actor('a1', 'crew-1', 0.9), actor('a2', 'crew-2', 0.8, { poses: [{ atMs: 0, sprite: sprite('crew-2', 'point') }, { atMs: 3000, sprite: sprite('crew-2', 'arms-folded') }] })], [prop('p1', BOMB, 0.1, 3500)]) },
      { id: 'SH003', template: 'stage', startMs: 2 * MS, endMs: 3 * MS, params: scene([actor('a1', 'crew-1', 0.35)], [prop('p1', BOMB, 0.3)]) },
    ];
    const found = dangersLeft(built, new Map([
      ['SH001', D],
      ['SH002', D],
    ]));
    expect(found).toEqual([
      // 0.2 of the frame, people drawn 0.5 tall: 22% of the frame at the staging's size (0.55 tall).
      { scene: 'SH001', who: 'crew-2', danger: 'decoy-plastic-box', near: true, calm: false, detail: 'SH001: crew-2 stands 22% of the frame from decoy-plastic-box' },
      { scene: 'SH002', who: 'crew-1', danger: 'decoy-plastic-box', near: false, calm: true, detail: 'SH002: crew-1 is calm beside decoy-plastic-box' },
      { scene: 'SH002', who: 'crew-2', danger: 'decoy-plastic-box', near: false, calm: true, detail: 'SH002: crew-2 is calm beside decoy-plastic-box' },
    ]);
    // 0.85 is 0.75 from it: clear. 0.67 off (inside the slack: DANGER_CLEAR at the set's size is 0.68 here) is not
    // counted near; 0.64 is.
    const at = (x: number) => dangersLeft([{ ...built[0]!, params: scene([actor('a1', 'crew-1', x, { poses: [{ atMs: 0, sprite: sprite('crew-1', 'peer') }] })], [prop('p1', BOMB, 0.1)]) }], new Map([['SH001', D]]));
    expect(clearOf({ height: 0.1 }, dangerScale([{ height: 0.5 }]))).toBeCloseTo(0.68, 2);
    expect(at(0.77)).toEqual([]);
    expect(at(0.74).map((f) => f.near)).toEqual([true]);
  });

  it("the report's information check: scenes, kept back, made wary, moved aside, and who is left", () => {
    expect(INFORMATION_CHECKS).toContain('danger');
    const planned = [{ danger: D }, { danger: { ...D, moved: 1, wary: 2, shifted: 1, cleared: 2 } }, {}, { danger: { ...D, keys: [] } }];
    // Those left out of a danger's place count too (DANGER-4, KI-863).
    expect(dangerCheck([], planned)).toEqual({ name: 'danger', ok: true, detail: '2 scene(s) with a danger on stage; 2 person(s) left out of its place, 3 kept back from one, 3 made wary and 1 danger(s) moved aside at staging; 0 left near or calm beside one' });
    const left = Array.from({ length: 7 }, (_, i) => ({ scene: `SH00${i}`, who: 'crew-1', danger: 'bomb', near: true, calm: false, detail: `d${i}` }));
    expect(dangerCheck(left, planned).detail).toMatch(/; 7 left near or calm beside one: d0; d1; d2; d3; d4; … \(2 more\)$/);
    expect(dangerCheck(left, planned).ok).toBe(false);
  });
});

describe('THREAT-1: as the scene builder draws it, at the set’s scale', () => {
  const scene = (actors: StageActor[], props: StageProp[]) =>
    RenderStageParams.parse({ set: { background: 'cast/sets/hangar.png', colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
  const D: SceneDanger = { keys: ['decoy-plastic-box'], watchers: ['a1', 'a2'], moved: 0, wary: 0, shifted: 0 };
  const peer = (who: string) => ({ poses: [{ atMs: 0, sprite: sprite(who, 'peer') }] });

  it('a clearance of the staging’s frame is that much less of a set its people are drawn smaller on', () => {
    expect(dangerScale([])).toBe(1);
    expect(dangerScale([{ height: STAGED_ADULT }])).toBe(1);
    expect(dangerScale([{ height: 0.65 }])).toBe(1);
    // Story 1's hangar: the crews drawn 0.13 of the set's picture tall.
    expect(dangerScale([{ height: 0.13 }, { height: 0.13 }, { height: 0.5 }])).toBeCloseTo(0.13 / STAGED_ADULT, 9);
    expect(dangerScale([{ height: 0.1 }, { height: 0.2 }])).toBeCloseTo(0.15 / STAGED_ADULT, 9);
    expect(clearOf({ height: 0.02 }, 0.25)).toBeCloseTo(DANGER_CLEAR * 0.25, 9);
    expect(clearOf({ height: 0.4 }, 0.5)).toBeCloseTo(DANGER_CLEAR * 0.5 + (0.4 - 0.075) / FRAME_ASPECT, 9);
  });

  it('story 1 as built: the crews 0.21 of the set from the boxes, drawn 0.13 tall, stand well clear; 0.06 is near', () => {
    const at = (x: number) => [{ id: 'SH005', template: 'stage', startMs: 0, endMs: MS, params: scene([actor('a1', 'crew-1', x, { height: 0.13, ...peer('crew-1') })], [prop('p1', BOMB, 0.572, 0, { height: 0.02 }), prop('p2', BOMB, 0.553, 0, { height: 0.02 })]) }];
    expect(dangersLeft(at(0.783), new Map([['SH005', D]]))).toEqual([]);
    // One entry per person, by the nearer of the two boxes, how far at the staging's size.
    expect(dangersLeft(at(0.632), new Map([['SH005', D]]))).toEqual([{ scene: 'SH005', who: 'crew-1', danger: 'decoy-plastic-box', near: true, calm: false, detail: `SH005: crew-1 stands ${Math.round((0.06 / (0.13 / STAGED_ADULT)) * 100)}% of the frame from decoy-plastic-box` }]);
  });

  it('a calm pose counts only while they are on stage with it: not one held before they come on, nor after they go', () => {
    const built = (o: Partial<StageActor>) => [{ id: 'SH001', template: 'stage', startMs: 0, endMs: MS, params: scene([actor('a1', 'crew-1', 0.9, o)], [prop('p1', BOMB, 0.1)]) }];
    const poses = [
      { atMs: 0, sprite: sprite('crew-1') },
      { atMs: 320, sprite: sprite('crew-1', 'peer') },
      { atMs: 3000, sprite: sprite('crew-1', 'arms-folded') },
    ];
    expect(dangersLeft(built({ poses, enter: { atMs: 320, from: 'none' }, exit: { atMs: 3000, to: 'none' } }), new Map([['SH001', D]]))).toEqual([]);
    expect(dangersLeft(built({ poses, enter: { atMs: 300, from: 'none' }, exit: { atMs: 3000, to: 'none' } }), new Map([['SH001', D]])).map((f) => f.detail)).toEqual(['SH001: crew-1 is calm beside decoy-plastic-box']);
    expect(dangersLeft(built({ poses, enter: { atMs: 320, from: 'none' } }), new Map([['SH001', D]])).map((f) => f.calm)).toEqual([true]);
  });

  it('where people kept back may stand: inside the frame and on its floor by the widest of them, clear of the narrator’s corner', () => {
    const p = { actors: [actor('a1', 'crew-1', 0.5), actor('a2', 'crew-2', 0.6, { height: 0.3 })] };
    const half = halfWidth({ height: 0.5 });
    const [lo, hi] = dangerSafe(p);
    expect(lo).toBeCloseTo(0.04 + half, 9);
    expect(hi).toBeCloseTo(0.96 - half, 9);
    expect(dangerSafe(p, { x0: 0.2, x1: 0.7 })[0]).toBeCloseTo(0.2 + half, 9);
    expect(dangerSafe(p, { x0: 0.2, x1: 0.7 })[1]).toBeCloseTo(0.7 - half, 9);
    expect(dangerSafe(p, null, { x0: 0, x1: 0.25 })[0]).toBeCloseTo(0.25 + half, 9);
    expect(dangerSafe(p, null, { x0: 0.8, x1: 1 })[1]).toBeCloseTo(0.8 - half, 9);
  });

  it('the plan’s watchers stood clear of the dangers where they lie as built; whoever handles one, or is not on with it, left be', () => {
    // Drawn 0.2 tall, so the clearance (0.3 of the frame here) fits either side.
    const h = { height: 0.2 };
    const p = scene([actor('a1', 'crew-1', 0.55, h), actor('a2', 'crew-2', 0.3, h), actor('a3', 'masked-man', 0.47, h), actor('a4', 'officer', 0.52, { ...h, exit: { atMs: 900, to: 'none' } })], [prop('p1', BOMB, 0.45, 1000)]);
    const d = { ...D, watchers: ['a1', 'a2', 'a4'] };
    const kept = keptBackAsBuilt(p, d, { sceneMs: MS, safe: [0.08, 0.92] });
    const xs = Object.fromEntries(kept.params.actors.map((a) => [a.id, a.x]));
    const clear = clearOf({ height: 0.1 }, dangerScale(p.actors));
    expect(xs.a1).toBeCloseTo(0.45 + clear, 3);
    expect(xs.a2).toBeCloseTo(0.45 - clear, 3);
    expect([xs.a3, xs.a4]).toEqual([0.47, 0.52]);
    expect(kept.notes).toEqual([`actor "a1" (crew-1) kept back from decoy-plastic-box where it lies as built (a danger they do not handle): x 0.55 → ${xs.a1}`, `actor "a2" (crew-2) kept back from decoy-plastic-box where it lies as built (a danger they do not handle): x 0.3 → ${xs.a2}`]);
    // Nothing else is touched: the props, the poses, the way they face.
    expect(kept.params.props).toBe(p.props);
    expect(kept.params.actors[0]!.poses).toBe(p.actors[0]!.poses);
    // Already clear, no danger, no watchers: the same scene.
    const clearAlready = scene([actor('a1', 'crew-1', 0.9)], [prop('p1', BOMB, 0.45)]);
    expect(keptBackAsBuilt(clearAlready, D, { sceneMs: MS, safe: [0.08, 0.92] }).params).toBe(clearAlready);
    expect(keptBackAsBuilt(p, undefined, { sceneMs: MS, safe: [0.08, 0.92] }).params).toBe(p);
    expect(keptBackAsBuilt(p, { ...D, watchers: [] }, { sceneMs: MS, safe: [0.08, 0.92] }).params).toBe(p);
    // One pictured in a bubble (attached to it) is not where it lies.
    const bubble = { id: 's1', kind: 'bubble' as const, x: 0.45, y: 0.3, w: 0.2, h: 0.2, atMs: 0, rotationKeys: [], zIndex: 30 };
    const pictured: RenderStageParams = { ...scene([actor('a1', 'crew-1', 0.5)], []), shapes: [bubble], props: [prop('p1', BOMB, 0.45, 0, { attachTo: 's1' })] };
    expect(keptBackAsBuilt(pictured, D, { sceneMs: MS, safe: [0.08, 0.92] }).params).toBe(pictured);
  });

  // The scene builder stands people where they stood in the place before (CUT-2): story 1's crews by the hangar's
  // helicopter from the first shot, before the boxes were set down.
  const planned = (id: string, i: number, p: RenderStageParams, danger?: SceneDanger): PlannedScene => ({ id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [], ...(danger ? { danger } : {}) });
  // Drawn 0.2 tall, so the clearance (0.3 of the frame here) fits beside the box.
  const crews = () => [actor('a1', 'crew-1', 0.6, { height: 0.2, ...peer('crew-1') }), actor('a2', 'crew-2', 0.72, { height: 0.2, poses: [{ atMs: 0, sprite: sprite('crew-2', 'point') }] })];
  const story = (people = crews, at = 0.45) => [planned('SH001', 0, scene(people(), [])), planned('SH002', 1, scene(people(), [prop('p1', BOMB, at)]), D)];
  const build = (places: boolean, shots = story(), narrator?: { height: number }) =>
    buildScenes({ planned: shots, has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'cartoon', spriteAspect: () => 0.5, ...(places ? { places: { rooms: new Map(), vehicles: new Map() } } : {}), ...(narrator ? { narrator } : {}) });
  const actorsOf = (built: ReturnType<typeof build>, i: number) => (built.final[i]!.params as RenderStageParams).actors;

  it('the scene builder keeps them back where the place stood them, from their first shot of it, and turns them to it', () => {
    const built = build(true);
    expect(dangersLeft(built.final, new Map([['SH002', D]]))).toEqual([]);
    const [one, two] = [actorsOf(built, 0), actorsOf(built, 1)];
    // To the builder's thousandth.
    for (const a of two) expect(Math.abs(a.x - 0.45)).toBeGreaterThanOrEqual(clearOf({ height: 0.1 }, dangerScale(two)) - 5e-4);
    // Standing there from the first shot of the place, the cut does not move them (KI-774).
    expect(one.map((a) => a.x)).toEqual(two.map((a) => a.x));
    // Each faces the box by the shot's end (one already standing here at the cut turns a moment in, KI-740).
    for (const a of two) expect(facingAt(a, MS)).toBe(a.x > 0.45);
  });

  it('with the narrator’s corner taking the room before the danger, whoever has none there stands beyond it', () => {
    const narrator = { height: 0.4 };
    const corner = narratorZone(narrator).reserved;
    // Both crews before the box, his corner on the left: one keeps their spot by it, the other goes beyond the box.
    const left = () => [actor('a1', 'crew-1', 0.3, { height: 0.2, ...peer('crew-1') }), actor('a2', 'crew-2', 0.38, { height: 0.2, poses: [{ atMs: 0, sprite: sprite('crew-2', 'point') }] })];
    const built = build(true, story(left, 0.55), narrator);
    expect(dangersLeft(built.final, new Map([['SH002', D]]))).toEqual([]);
    const [one, two] = [actorsOf(built, 0), actorsOf(built, 1)];
    const clear = clearOf({ height: 0.1 }, dangerScale(two));
    // To the builder's thousandth.
    const [by, beyond] = [...two].sort((a, b) => a.x - b.x);
    expect(beyond!.x).toBeGreaterThanOrEqual(0.55 + clear - 5e-4);
    expect(by!.x).toBeLessThanOrEqual(0.55 - clear + 5e-4);
    expect(by!.x - halfWidth(by!)).toBeGreaterThanOrEqual(corner.x1 - 1e-6);
    expect(one.map((a) => a.x)).toEqual(two.map((a) => a.x));
  });

  it('without the places (no one kept where they stood) the plan’s own spots stand: nothing moved as built', () => {
    const built = build(false);
    expect(actorsOf(built, 1).map((a) => a.x)).toEqual([0.6, 0.72]);
    expect(built.reports[1]!.notes.some((n) => n.includes('where it lies as built'))).toBe(false);
  });
});

describe('THREAT-1: in the plan and the prompt', () => {
  const HANGAR_SHOT = (key: string): ShotInput => ({
    key,
    sectionKey: 'SC01',
    startMs: 0,
    endMs: 4000,
    treatment: 'CINEMATIC_RECONSTRUCTION',
    infoClass: 'RECONSTRUCTION',
    spec: {
      purpose: 'p',
      description: 'The crews in the hangar (test).',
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
    subjects: [{ subjectKey: 'S-CREWS', detail: { role: 'PRIMARY', action: 'acts', interactions: [], likeness: 'PERIOD_GENERIC', speaks: null } }],
    beatFunctions: [],
    beatTitle: null,
    sourcedImage: null,
  });
  const shots = ['SH001', 'SH002', 'SH003', 'SH004'].map(HANGAR_SHOT);
  const CREWS = subject('S-CREWS', { name: 'the helicopter crews', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
  const words: StageWord[] = Array.from({ length: 4 }, (_, i) => ({ id: `w${i + 1}`, text: `word${i + 1}`, startMs: i * 1000 + 100, endMs: i * 1000 + 800 }));
  const person = (key: string, poses: string[] = []) => ({ key, name: key, description: `the library's ${key}`, basis: 'GENERIC' as const, nameLabel: false, poses });
  const library: CastIndex = {
    characters: [person('crew-1', ['peer']), person('crew-2', ['point']), person('bomb-tech', ['kneel'])],
    props: [
      { key: 'decoy-plastic-box', name: 'Decoy box', description: 'a black plastic box with wires taped to it' },
      { key: 'parcel', name: 'Parcel bomb', description: 'a brown parcel' },
    ],
    sets: [{ key: 'hangar', name: 'Hangar', description: 'a police helicopter hangar' }],
  };
  type Ctx = Parameters<typeof planScenes>[0];
  const ctx: Ctx = { shots, subjects: [CREWS], words, cast: library, guide: sayWhat, plan: null };
  type Actor = SceneOutput['actors'][number];
  const act = (id: string, character: string, x: number): Actor => ({ id, character, subjectKey: null, x, height: 0.6, flip: false, enter: { at: 'w1', from: 'none' }, exit: null, poses: [], talk: [], hops: [], sizeGate: null }) as unknown as Actor;
  type Prop = SceneOutput['props'][number];
  const thing = (k: string, x: number, danger?: boolean | null): Prop => ({ id: 'box', prop: k, height: 0.1, keys: [{ at: 'w1', x, y: 0.9, rotation: 0 }], arc: 0, landing: 'none', placement: 'rests', ...(danger === undefined ? {} : { danger }) });
  const scene = (shotKey: string, props: Prop[], actors: Actor[] = [act('a1', 'crew-1', 0.35), act('a2', 'crew-2', 0.42)]): SceneOutput => ({ shotKey, set: 'hangar', colour: null, actors, props, pops: [], shapes: [], camera: [] });
  const xsOf = (p: unknown) => (p as RenderStageParams).actors.map((a) => a.x);
  const none = () => checkNewCast({ characters: [], poses: [], props: [], sets: [] }, ctx, []);

  it('a mark in one scene makes it a danger in every scene that stages it, unless marked not; a bomb by name is one', () => {
    const outputs = [{ scenes: [scene('SH001', [thing('decoy-plastic-box', 0.3, true)]), scene('SH002', [thing('decoy-plastic-box', 0.3)]), scene('SH003', [thing('decoy-plastic-box', 0.3, false)]), scene('SH004', [thing('parcel', 0.3)])], newCast: { characters: [], poses: [], props: [], sets: [] } }];
    const planned = planScenes(ctx, outputs);
    const by = (k: string) => planned.scenes.find((s) => s.shotKey === k)!;
    expect(by('SH001').danger).toMatchObject({ keys: ['decoy-plastic-box'], watchers: ['a1', 'a2'] });
    expect(by('SH002').danger).toMatchObject({ keys: ['decoy-plastic-box'] });
    expect(by('SH003').danger).toBeUndefined();
    expect(by('SH004').danger).toMatchObject({ keys: ['parcel'] });
    for (const k of ['SH001', 'SH002', 'SH004']) for (const x of xsOf(by(k).params)) expect(x).toBeGreaterThanOrEqual(0.6);
    // Marked not a danger here: the people stay by it (spaced as ever), calm.
    for (const x of xsOf(by('SH003').params)) expect(x).toBeLessThan(0.6);
    expect(by('SH003').notes.some((n) => n.includes('kept back') || n.includes('wary while'))).toBe(false);
    expect(by('SH001').notes).toContain('actor "a1" (crew-1) wary while decoy-plastic-box is on stage: calm pose(s) → "peer"');
  });

  it('a bomb pictured in a thought bubble is no danger: no one is kept back from it', () => {
    const think = { id: 'think', kind: 'bubble', x: 0.45, y: 0.3, w: 0.25, h: 0.25, fill: null, at: 'w1', until: null } as unknown as SceneOutput['shapes'][number];
    const sc: SceneOutput = { ...scene('SH001', [{ ...thing('parcel', 0.45), keys: [{ at: 'w1', x: 0.45, y: 0.3, rotation: 0 }], placement: 'moves' }]), shapes: [think] };
    const r = stageFromChoreography(sc, shots[0]!, ctx, none());
    if (!r.ok) throw new Error(r.reasons.join('; '));
    expect(r.params.shapes.find((x) => x.id === r.params.props[0]!.attachTo)?.kind).toBe('bubble');
    expect(r.danger).toBeUndefined();
    expect(r.notes.some((n) => n.includes('kept back') || n.includes('wary while'))).toBe(false);
  });

  it('a bomb technician by name is left beside it; with no staging rules nothing is kept back', () => {
    const plan: CastPlan = {
      source: 'ai',
      period: 'Stockholm, 2009',
      characters: [{ key: 'bomb-tech', name: 'Bomb technician', subjectKey: 'S-CREWS', basis: 'GENERIC', reuse: true, description: 'A police bomb technician', costume: 'navy overalls', features: 'a woman', role: 'bomb technician', genericFigure: null, group: null }],
      props: [{ key: 'decoy-plastic-box', name: 'Decoy box', description: 'a black plastic box', reuse: true, sizeVsPerson: 0.2 }],
      sets: [{ key: 'hangar', name: 'Hangar', description: 'a police helicopter hangar', reuse: true, shots: ['SH001'] }],
      notes: [],
    };
    const sc = scene('SH001', [thing('decoy-plastic-box', 0.3, true)], [act('a1', 'bomb-tech', 0.34), act('a2', 'crew-1', 0.4)]);
    const r = stageFromChoreography(sc, shots[0]!, { ...ctx, cast: { ...library }, plan }, none());
    if (!r.ok) throw new Error(r.reasons.join('; '));
    expect(r.danger).toMatchObject({ watchers: ['a2'], moved: 1 });
    expect(r.params.actors.find((a) => a.id === 'a1')!.x).toBeLessThan(0.3 + DANGER_CLEAR);
    expect(r.notes.some((n) => n.startsWith('actor "a1" (bomb-tech)'))).toBe(false);
    const history = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
    const plain = stageFromChoreography(sc, shots[0]!, { ...ctx, guide: history }, none());
    if (!plain.ok) throw new Error(plain.reasons.join('; '));
    expect(plain.danger).toBeUndefined();
  });

  it('a wary pose asked for in newCast is drawn for the scene that uses it', () => {
    const req = checkNewCast({ characters: [], poses: [{ character: 'crew-2', pose: 'step-back', description: 'stepping back, hands raised' }], props: [], sets: [] } as never, { ...ctx, cast: { ...library, characters: [person('crew-1', ['peer']), person('crew-2')] } }, []);
    const r = stageFromChoreography(scene('SH001', [thing('decoy-plastic-box', 0.3, true)]), shots[0]!, { ...ctx, cast: { ...library, characters: [person('crew-1', ['peer']), person('crew-2')] } }, req);
    if (!r.ok) throw new Error(r.reasons.join('; '));
    expect(r.params.actors.find((a) => a.id === 'a2')!.poses.map((p) => p.sprite)).toEqual([sprite('crew-2', 'step-back')]);
    expect(r.needs).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'pose', key: 'crew-2/step-back' })]));
  });

  it('the choreographer is told the rule, and the cast list marks a bomb by name', () => {
    expect(STAGING_PROMPT_VERSION).toBe('staging-13');
    expect(choreographySystemPrompt(sayWhat)).toContain(DANGER_RULE);
    expect(DANGER_RULE).toMatch(/NO ONE IS CALM BESIDE A DANGER/);
    expect(DANGER_RULE).toMatch(/"danger": true/);
    expect(DANGER_RULE).toMatch(/"danger": false where the people in that shot do not know of it/);
    expect(DANGER_RULE).toMatch(/ask for such a pose in newCast.poses/);
    // POINT-1 (KI-881): what the words point at is on stage as the thing itself, on its word.
    expect(choreographySystemPrompt(sayWhat)).toContain(POINTING_RULE);
    expect(POINTING_RULE).toMatch(/WHAT THE WORDS POINT AT IS ON STAGE: .*"look at that billion"/);
    expect(POINTING_RULE).toMatch(/money as the money itself \(stacked notes, sacks of cash, a full cage\), never as a written figure/);
    expect(POINTING_RULE).toMatch(/where the storyboard puts the thing in words \(a tag, a sign, a caption\), show the thing instead/);
    const plan: CastPlan = {
      source: 'ai',
      period: 'Stockholm, 2009',
      characters: [],
      props: [
        { key: 'decoy-plastic-box', name: 'Fake bomb', description: 'a black plastic box the police took for a bomb', reuse: true, sizeVsPerson: 0.2 },
        { key: 'ladder', name: 'Ladder', description: 'an aluminium ladder', reuse: true, sizeVsPerson: 1.1 },
      ],
      sets: [],
      notes: [],
    };
    const brief = planBrief(plan, library);
    expect(brief).toMatch(/- prop decoy-plastic-box — Fake bomb \([^)]*; DANGER: "danger": true wherever the people know of it\)/);
    expect(brief).not.toMatch(/prop ladder[^\n]*DANGER/);
  });
});
