import { RenderStageParams, type StageActor } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { ARRIVE_MS } from './places.ts';
import type { PlannedScene } from './plan.ts';
import { spritePath } from './types.ts';
import { FREEZE_MS, STEP_MS, movingAs, onTheMove, posesDrawn, stillWhenStanding, walksOnAndOff } from './walking.ts';

/**
 * Story 1 as the system staged it (SYS-1): poses drawn on the move held while their people stood on one spot. The
 * masked man walking with his boxes on the spot after he had arrived (SH002), the hangar crews in their walking poses
 * (SH017, SH045) and the jogger running on the spot through three shots (SH082 to SH088).
 */

const SET = 'cast/sets/set-a-hangar.png';
const MAN = 'a-masked-man-in-a-balaclava';
const JOGGER = 'newspaper-reader';
const OFFICER = 'task-force-officer';
const pose = (who: string, key: string) => spritePath.pose(who, key);
const actor = (id: string, x: number, poses: [number, string][], o: Partial<StageActor> = {}): StageActor =>
  ({ id, poses: poses.map(([atMs, sprite]) => ({ atMs, sprite })), x, y: 0.85, height: 0.4, enter: { atMs: 0, from: 'here' }, hops: [], talk: [], zIndex: 10, ...o }) as StageActor;
const scene = (actors: StageActor[]) =>
  RenderStageParams.parse({ set: { colour: '#dddddd', background: SET }, actors, props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
const posesOf = (p: RenderStageParams, id: string) => p.actors.find((a) => a.id === id)!.poses.map((x) => [x.atMs, x.sprite.split('/').pop()!.replace(/\.png$/, '')] as const);
const all = () => true;

describe('a pose drawn on the move', () => {
  it('is one whose key names a walk, a jog, a run, a stride or a hurry; a freeze mid-step is a pose held', () => {
    for (const key of ['walk-carrying', 'walking-with-helmet', 'jogging', 'jogging-look-back', 'hurrying-with-bag', 'stride-away-left', 'walk-armed', 'walking-backward', 'running']) expect(onTheMove(pose(MAN, key))).toBe(true);
    for (const key of ['frozen-mid-step', 'step-back', 'carrying-two-boxes', 'base', 'stepping-down', 'shrug']) expect(onTheMove(pose(MAN, key))).toBe(false);
    expect(onTheMove('cast/props/a-running-track.png')).toBe(false);
    for (const key of ['frozen-mid-step', 'frozen-mid-stride', 'freezing-walking']) expect(movingAs(pose(MAN, key))).toBe('freeze');
    for (const key of ['frozen-looking-around', 'frozen-wide-eyed', 'frozen-empty-room', 'base']) expect(movingAs(pose(MAN, key))).toBeNull();
    expect(movingAs(pose(MAN, 'walk-carrying'))).toBe('walk');
  });

  it('so is one drawn coming in, or mid-step across the floor (KI-791); a step on the spot is a beat of its own', () => {
    // Story 1 rebuilt held an officer `stepping-in` for 3.6 s where they stood, and a task force officer `entering-weapon-low`.
    for (const key of ['stepping-in', 'entering-weapon-low', 'enters-with-folder', 'bag-over-shoulder-step', 'steps-forward', 'step-through-door']) expect(movingAs(pose(MAN, key))).toBe('walk');
    for (const key of ['stepladder', 'center', 'doorstep']) expect(movingAs(pose(MAN, key))).toBeNull();
    // A step on the spot (back in surprise, down from a cabin, up onto a crate, aside) is drawn mid-stride: a beat, held
    // as a freeze is (KI-860: story 1's crews held stepping back for whole shots, walking on the spot).
    for (const key of ['step-back', 'stepping-down', 'steps-up-onto-crate', 'step-aside', 'stepping-backward']) expect(movingAs(pose(MAN, key))).toBe('freeze');
    // Frozen mid-step it is still the gag held, not a walk.
    expect(movingAs(pose(MAN, 'frozen-stepping-in'))).toBe('freeze');
    expect(movingAs('cast/props/a-step-ladder.png')).toBeNull();
  });

  it('someone drawn stepping in walks on in that drawing and then stands; held where they stand, it gives way to a standing drawing of theirs', () => {
    // Popping up mid-step, they walk on instead...
    const pops = scene([actor('a1', 0.3, [[40, pose(OFFICER, 'stepping-in')], [2600, pose(OFFICER, 'pointing')]], { enter: { atMs: 40, from: 'none' } })]);
    const walked = walksOnAndOff(pops, {});
    expect(walked.params.actors[0]!.enter).toEqual({ atMs: 40, from: 'left' });
    // ...and the step shows until they arrive, then they stand, in a standing drawing of theirs the story uses.
    const r = stillWhenStanding(walked.params, 5000, { drawn: posesDrawn([pops]), has: all });
    expect(posesOf(r.params, 'a1')).toEqual([[40, 'stepping-in'], [40 + ARRIVE_MS, 'pointing']]);
    // Already here at the cut, there is no walk for it to show: they stand from the first frame.
    const held = scene([actor('a1', 0.3, [[0, pose(OFFICER, 'stepping-in')], [2600, pose(OFFICER, 'pointing')]])]);
    expect(posesOf(stillWhenStanding(held, 5000, { drawn: posesDrawn([held]), has: all }).params, 'a1')).toEqual([[0, 'pointing']]);
    // With no other drawing of theirs in the story, in their base drawing.
    const alone = scene([actor('a1', 0.3, [[0, pose(OFFICER, 'stepping-in')]])]);
    expect(posesOf(stillWhenStanding(alone, 5000, { drawn: posesDrawn([alone]), has: all }).params, 'a1')).toEqual([[0, 'base']]);
    // A step back in surprise is a beat (KI-860): held FREEZE_MS, then they stand as they stood before it; held no
    // longer than that and the end of a step, it is left as it is.
    const back = scene([actor('a1', 0.3, [[0, pose(OFFICER, 'base')], [1200, pose(OFFICER, 'step-back')]])]);
    expect(posesOf(stillWhenStanding(back, 5000, { drawn: posesDrawn([back]), has: all }).params, 'a1')).toEqual([[0, 'base'], [1200, 'step-back'], [1200 + FREEZE_MS, 'base']]);
    const beat = scene([actor('a1', 0.3, [[0, pose(OFFICER, 'base')], [1200, pose(OFFICER, 'step-back')], [1200 + FREEZE_MS + STEP_MS, pose(OFFICER, 'pointing')]])]);
    expect(stillWhenStanding(beat, 5000, { drawn: posesDrawn([beat]), has: all }).params).toBe(beat);
  });
});

describe('no one walks on the spot (SYS-1)', () => {
  it("render 4's SH002: the masked man walking with his boxes after he arrived stands holding them, the walk shown no more", () => {
    const p = scene([actor('a1', 0.5, [[0, pose(MAN, 'base')], [1920, pose(MAN, 'carrying-two-boxes')], [3760, pose(MAN, 'walk-carrying')], [4507, pose(MAN, 'carrying-two-boxes')]], { enter: { atMs: 1920, from: 'left' }, hops: [3760, 4200] })]);
    const drawn = posesDrawn([p]);
    const r = stillWhenStanding(p, 5320, { drawn, has: all });
    // Held while he stands, the walk gives way to the boxes held standing, the pose he already has: no change of pose left.
    expect(posesOf(r.params, 'a1')).toEqual([[0, 'base'], [1920, 'carrying-two-boxes']]);
    expect(r.params.actors[0]!.hops).toEqual([3760, 4200]);
    expect(r.notes).toEqual(['a1 stand in a standing pose rather than walk on the spot (SYS-1)']);
  });

  it('walking on, the walk shows until they arrive; then they stand (their base drawing where they have no other)', () => {
    const p = scene([actor('a1', 0.7, [[40, pose(JOGGER, 'jogging')], [1267, pose(JOGGER, 'jogging-look-back')]], { enter: { atMs: 40, from: 'right' } })]);
    const r = stillWhenStanding(p, 2680, { drawn: posesDrawn([p]), has: all });
    expect(posesOf(r.params, 'a1')).toEqual([[40, 'jogging'], [40 + ARRIVE_MS, 'base']]);
  });

  it('standing before they walk off, they stand until they set off, and walk off in the walk', () => {
    const p = scene([actor('a1', 0.3, [[0, pose(OFFICER, 'base')], [2273, pose(OFFICER, 'walking-with-gear-bag')]], { exit: { atMs: 3073, to: 'left' } })]);
    const r = stillWhenStanding(p, 3800, { drawn: posesDrawn([p]), has: all });
    expect(posesOf(r.params, 'a1')).toEqual([[0, 'base'], [3073, 'walking-with-gear-bag']]);
  });

  it('a walk held as long as the end of a step (arriving, setting off) is left as it is', () => {
    const p = scene([actor('a1', 0.3, [[0, pose(MAN, 'base')], [3320 - STEP_MS, pose(MAN, 'stride-away-left')]], { exit: { atMs: 3320, to: 'left' } })]);
    expect(stillWhenStanding(p, 4000, { drawn: posesDrawn([p]), has: all }).params).toBe(p);
    const arriving = scene([actor('a1', 0.3, [[0, pose(MAN, 'walk-armed')], [ARRIVE_MS + STEP_MS, pose(MAN, 'base')]], { enter: { atMs: 0, from: 'left' } })]);
    expect(stillWhenStanding(arriving, 4000, { drawn: posesDrawn([arriving]), has: all }).params).toBe(arriving);
  });

  it("a freeze mid-step is a beat: held FREEZE_MS at most, then they stand in what they do next (render 4's SH045)", () => {
    const CREW = 'the-police-helicopter-crews-at-myttinge-1';
    // Frozen FREEZE_MS, the end of it no longer than a step: left as it is.
    const beat = scene([actor('a2', 0.5, [[0, pose(CREW, 'eyebrows-up')], [400, pose(CREW, 'frozen-mid-step')], [400 + FREEZE_MS + STEP_MS, pose(CREW, 'think')]])]);
    expect(stillWhenStanding(beat, 4000, { drawn: posesDrawn([beat]), has: all }).params).toBe(beat);
    // SH009's second crew member, frozen 2.1 s (KI-860: held so, it read as walking on the spot): frozen FREEZE_MS, then
    // thinking.
    const sh009 = scene([actor('a2', 0.5, [[0, pose(CREW, 'eyebrows-up')], [400, pose(CREW, 'frozen-mid-step')], [2502, pose(CREW, 'think')]])]);
    expect(posesOf(stillWhenStanding(sh009, 4000, { drawn: posesDrawn([sh009]), has: all }).params, 'a2')).toEqual([[0, 'eyebrows-up'], [400, 'frozen-mid-step'], [400 + FREEZE_MS, 'think']]);
    // SH045: frozen 6.7 s, then staring down. Frozen FREEZE_MS, they stare down from then on.
    const held = scene([actor('a2', 0.5, [[0, pose(CREW, 'step-back')], [1265, pose(CREW, 'frozen-mid-step')], [7985, pose(CREW, 'staring-down')]])]);
    expect(posesOf(stillWhenStanding(held, 9000, { drawn: posesDrawn([held]), has: all }).params, 'a2')).toEqual([
      [0, 'step-back'],
      [1265, 'frozen-mid-step'],
      [1265 + FREEZE_MS, 'staring-down'],
    ]);
    // SH009's first: frozen to the end, turning round in it. The freeze runs from its start (the turn's copy is the same
    // freeze); with nothing after it, they stand as they stood before it.
    const turning = scene([actor('a1', 0.5, [[0, pose(CREW, 'eyebrows-up')], [400, pose(CREW, 'frozen-mid-step')], [562, pose(CREW, 'frozen-mid-step')]], { turns: [562] })]);
    expect(posesOf(stillWhenStanding(turning, 4100, { drawn: posesDrawn([turning]), has: all }).params, 'a1')).toEqual([
      [0, 'eyebrows-up'],
      [400, 'frozen-mid-step'],
      [562, 'frozen-mid-step'],
      [400 + FREEZE_MS, 'eyebrows-up'],
    ]);
  });

  it('they stand holding what the walk holds, in a drawing of theirs the story uses, else in the pose they last stood in here', () => {
    const OFF = 'rkp-officer-1';
    const elsewhere = scene([actor('a9', 0.5, [[0, pose(OFF, 'reading-paper')], [500, pose(OFF, 'holding-paper')], [900, pose(OFF, 'holding-evidence-bag')]])]);
    const p = scene([actor('a1', 0.5, [[0, pose(OFF, 'at-board-glance')], [1000, pose(OFF, 'walking-with-paper')]])]);
    const drawn = posesDrawn([elsewhere, p]);
    // Paper in hand: holding-paper, not the paper read (no holding) nor the bag held.
    expect(posesOf(stillWhenStanding(p, 4000, { drawn, has: all }).params, 'a1')).toEqual([[0, 'at-board-glance'], [1000, 'holding-paper']]);
    // A drawing the run does not have is never chosen: the pose they last stood in here.
    const lacking = (path: string) => !path.endsWith('/holding-paper.png');
    expect(posesOf(stillWhenStanding(p, 4000, { drawn, has: lacking }).params, 'a1')).toEqual([[0, 'at-board-glance']]);
  });

  it('a seated pose is never the one stood in: the walk gives way to their base drawing', () => {
    const p = scene([actor('a1', 0.5, [[0, pose(JOGGER, 'seated-at-bench')], [800, pose(JOGGER, 'jogging')]])]);
    expect(posesOf(stillWhenStanding(p, 4000, { drawn: posesDrawn([p]), has: all }).params, 'a1')).toEqual([[0, 'seated-at-bench'], [800, 'base']]);
    // Nor one measured drawn smaller (seated or crouching).
    const q = scene([actor('a1', 0.5, [[0, pose(JOGGER, 'leaning-in')], [800, pose(JOGGER, 'jogging')]])]);
    const small = (s: string) => (s.endsWith('/leaning-in.png') ? 0.7 : undefined);
    expect(posesOf(stillWhenStanding(q, 4000, { drawn: posesDrawn([q]), has: all, poseScale: small }).params, 'a1')).toEqual([[0, 'leaning-in'], [800, 'base']]);
  });

  it('a change of pose at a turn round is kept, and the swapped poses lose their scale and sideways move', () => {
    const p = scene([actor('a1', 0.5, [[0, pose(MAN, 'carrying-two-boxes')], [1000, pose(MAN, 'walk-carrying')]], { turns: [1000] })]);
    p.actors[0]!.poses[1] = { ...p.actors[0]!.poses[1]!, scale: 0.91, dx: 0.05 };
    const r = stillWhenStanding(p, 4000, { drawn: posesDrawn([p]), has: all });
    expect(r.params.actors[0]!.poses).toEqual([
      { atMs: 0, sprite: pose(MAN, 'carrying-two-boxes') },
      { atMs: 1000, sprite: pose(MAN, 'carrying-two-boxes') },
    ]);
  });

  it('someone with no drawing to stand in keeps the walk, and a note says so', () => {
    const p = scene([actor('a1', 0.5, [[0, pose(JOGGER, 'jogging')]])]);
    const r = stillWhenStanding(p, 4000, { drawn: posesDrawn([p]), has: () => false });
    expect(r.params).toBe(p);
    expect(r.notes).toEqual(['a1 still walk on the spot: none of their drawings to stand in (SYS-1)']);
  });
});

describe('people drawn on the move walk on and off (SYS-1)', () => {
  it("render 4's jogger, popping up and shrinking away mid-stride, jogs on and off by the nearer side", () => {
    const p = scene([actor('a1', 0.62, [[225, pose(JOGGER, 'jogging')]], { enter: { atMs: 225, from: 'none' }, exit: { atMs: 5025, to: 'none' } }), actor('a2', 0.3, [[0, pose(MAN, 'base')]], { enter: { atMs: 300, from: 'none' } })]);
    const r = walksOnAndOff(p, {});
    expect(r.params.actors[0]!.enter).toEqual({ atMs: 225, from: 'right' });
    expect(r.params.actors[0]!.exit).toEqual({ atMs: 5025, to: 'right' });
    // Someone standing pops up as before.
    expect(r.params.actors[1]!.enter).toEqual({ atMs: 300, from: 'none' });
    expect([...r.off]).toEqual(['a1']);
    expect(r.notes).toEqual(['a1 walk on rather than pop up mid-stride; a1 walk off rather than shrink away mid-stride (SYS-1)']);
  });

  it("never by the narrator's side; whoever is already standing here at the cut is left as they are", () => {
    const p = scene([actor('a1', 0.3, [[225, pose(JOGGER, 'jogging')]], { enter: { atMs: 225, from: 'none' } })]);
    expect(walksOnAndOff(p, { narrator: 'left' }).params.actors[0]!.enter.from).toBe('right');
    expect(walksOnAndOff(p, { narrator: 'right' }).params.actors[0]!.enter.from).toBe('left');
    expect(walksOnAndOff(p, { hold: new Set(['a1']) }).params).toBe(p);
  });

  it('built: the jogger jogs on, stands once he has arrived and jogs off; without places nothing changes', () => {
    const p = scene([actor('a1', 0.62, [[225, pose(JOGGER, 'jogging')]], { enter: { atMs: 225, from: 'none' }, exit: { atMs: 5025, to: 'none' } })]);
    const planned: PlannedScene = { id: 'SH082', shotKey: 'SH082', startMs: 0, endMs: 6000, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] };
    const run = (places: boolean) => buildScenes({ planned: [planned], has: all, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'cartoon', spriteAspect: () => 0.5, ...(places ? { places: { rooms: new Map(), vehicles: new Map() } } : {}) });
    const built = RenderStageParams.parse(run(true).final[0]!.params);
    const jogger = built.actors.find((a) => a.id === 'a1')!;
    expect(jogger.enter.from === 'left' || jogger.enter.from === 'right').toBe(true);
    expect(jogger.exit?.to === 'left' || jogger.exit?.to === 'right').toBe(true);
    // Jogging while he comes on and goes off; standing in between.
    const at = (ms: number) => [...jogger.poses].reverse().find((x) => x.atMs <= ms)?.sprite ?? jogger.poses[0]!.sprite;
    expect(at(300)).toBe(pose(JOGGER, 'jogging'));
    expect(at(2500)).toBe(spritePath.base(JOGGER));
    expect(at(5100)).toBe(pose(JOGGER, 'jogging'));
    const plain = RenderStageParams.parse(run(false).final[0]!.params);
    expect(plain.actors[0]!.poses.map((x) => x.sprite)).toEqual([pose(JOGGER, 'jogging')]);
  });
});
