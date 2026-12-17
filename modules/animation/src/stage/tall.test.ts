import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RenderStageParams, type StageActor, type StageProp } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { visualPolicy } from '../visual-policy.ts';
import { buildScenes } from './build.ts';
import { checkCastPlan, type ArtDirectionOutput } from './direction.ts';
import { MAX_PROP_HEIGHT, PERSON_HEIGHT, plannedPropHeight, type PlannedScene } from './plan.ts';
import { holdsStanding } from './prop-cuts.ts';
import { MAX_LARGE_PROP_HEIGHT, largeKindOf, largeSprites } from './scale.ts';
import { spritePath, type CastIndex } from './types.ts';

/**
 * ACT-1 (KI-843): a tall thing that stands on the ground is drawn at its real height. Story 1's robbers' "long ladder"
 * (the library's "A long straight grey aluminium ladder with evenly spaced rungs") was a hand-held object to the art
 * director, cut to the hand-held cap: half the robber's height beside it, a toy, where the story's ladder goes twenty
 * feet down to a balcony.
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const sw = visualPolicy(sayWhat.profile);
const fx = SAY_WHAT_FIXTURE;
const empty: CastIndex = { characters: [], props: [], sets: [] };
const ad = (props: ArtDirectionOutput['props']): ArtDirectionOutput => ({ period: 'today', characters: [], props, sets: [], unseen: [], notes: [] });
const swPlan = (out: ArtDirectionOutput, cast: CastIndex = empty) => checkCastPlan(out, { shots: fx.shots, subjects: fx.subjects, cast, visual: sw, people: true });

describe('a tall thing that stands on the ground is known by its name and drawn at its real height', () => {
  it('a ladder, a stepladder, a lamp post, a flagpole, an easel and a coat stand', () => {
    expect(largeKindOf('Long ladder', 'A long straight grey aluminium ladder with evenly spaced rungs.')).toEqual({ kind: 'ladder', size: 1.5 });
    expect(largeKindOf('an extension ladder')).toEqual({ kind: 'ladder', size: 1.5 });
    expect(largeKindOf('ladders')).toEqual({ kind: 'ladder', size: 1.5 });
    for (const name of ['a step ladder', 'stepladder', 'a paint-spattered stepladder']) expect(largeKindOf(name), name).toEqual({ kind: 'stepladder', size: 0.9 });
    for (const name of ['a lamp post', 'Victorian street lamp', 'lamppost']) expect(largeKindOf(name), name).toEqual({ kind: 'lamp post', size: 1.6 });
    for (const name of ['a flagpole', 'the flag pole', 'flagstaff']) expect(largeKindOf(name), name).toEqual({ kind: 'flagpole', size: 1.6 });
    for (const name of ["an artist's easel", 'a coat stand', 'a hat stand']) expect(largeKindOf(name), name).toEqual({ kind: 'easel', size: 1 });
  });

  it('a rope ladder, a part of one, a thing on one and a small copy of one are not', () => {
    for (const name of ['a rope ladder', 'ladder rungs', "a ladder's rung", 'a painting on an easel', 'a flag', 'a toy ladder', 'a model of a lamp post', 'a photo of the ladder', 'a lamp']) expect(largeKindOf(name), name).toBeNull();
  });

  it("the art director's hand-sized ladder is its kind's size, large, on Say What?", () => {
    const p = swPlan(ad([{ key: 'long-ladder', name: 'Long ladder', description: 'A long straight grey aluminium ladder with evenly spaced rungs.', reuse: false, sizeVsPerson: 0.5 }]));
    const ladder = p.props.find((x) => x.key === 'long-ladder');
    expect(ladder).toMatchObject({ sizeVsPerson: 1.5, large: true });
    expect(p.notes.some((n) => n.includes('"long-ladder" is a ladder: 1.5'))).toBe(true);
    // Taller than a standing adult, under the large cap; it was cut to the hand-held cap, about half an adult.
    expect(plannedPropHeight('long-ladder', p)).toBeCloseTo(1.5 * PERSON_HEIGHT, 3);
    expect(plannedPropHeight('long-ladder', p)).toBeGreaterThan(PERSON_HEIGHT);
    expect(plannedPropHeight('long-ladder', p)).toBeLessThanOrEqual(MAX_LARGE_PROP_HEIGHT);
    expect(plannedPropHeight('long-ladder', { ...p, props: p.props.map((x) => ({ ...x, large: false })) })).toBe(MAX_PROP_HEIGHT);
    expect(MAX_PROP_HEIGHT).toBeLessThan(PERSON_HEIGHT * 0.6);
    // A large prop: on the floor behind the people, its drawing among the plan's large sprites.
    expect(largeSprites(p).has(spritePath.prop('long-ladder'))).toBe(true);
  });

  it("a reused library ladder is sized by the library's own words, whatever the plan calls it", () => {
    const cast: CastIndex = { characters: [], sets: [], props: [{ key: 'long-ladder', name: 'Long ladder', description: 'A long straight grey aluminium ladder with evenly spaced rungs.' }] };
    const p = swPlan(ad([{ key: 'long-ladder', name: 'the way down', description: 'what they climb down', reuse: true, sizeVsPerson: 0.3 }]), cast);
    expect(p.props.find((x) => x.key === 'long-ladder')).toMatchObject({ reuse: true, sizeVsPerson: 1.5, large: true });
  });
});

/** Story 1's roof: the robber's `feeding-ladder` drawing has a ladder in his hands, a hand's size, beside the long ladder. */
const ROOF = 'cast/sets/set-flat-depot-roof.png';
const LADDER = 'cast/props/long-ladder.png';
const SACK = 'cast/props/sack-of-cash.png';
const MS = 4000;
const pose = (name: string) => `cast/characters/a-masked-man/${name}.png`;
const robber = (poses: [number, string][]): StageActor => ({ id: 'a1', poses: poses.map(([atMs, name]) => ({ atMs, sprite: pose(name) })), x: 0.7, y: 0.95, height: 0.5, enter: { atMs: 0, from: 'none' }, hops: [], talk: [], zIndex: 10 });
const thing = (sprite: string, o: Partial<StageProp> = {}): StageProp => ({ id: 'p1', sprite, height: 0.4, keys: [{ atMs: 0, x: 0.35, y: 0.9, rotation: 0 }], arc: 0, zIndex: 9, placement: 'rests', ...o });
const roof = (actors: StageActor[], props: StageProp[]) =>
  RenderStageParams.parse({ set: { background: ROOF, colour: '#ffffff' }, actors, props, pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
const planned = (p: RenderStageParams): PlannedScene => ({ id: 'SH001', shotKey: 'SH001', startMs: 0, endMs: MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [] });
const built = (p: RenderStageParams, o: { large?: boolean; has?: (path: string) => boolean } = {}) => {
  const b = buildScenes({ planned: [planned(p)], has: o.has ?? (() => true), anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'cartoon', spriteAspect: () => 0.5, ...(o.large === false ? {} : { large: { sprites: new Set([LADDER]), maxHeight: MAX_LARGE_PROP_HEIGHT } }) });
  const params = b.final[0]!.params as RenderStageParams;
  return { poses: params.actors[0]!.poses.map((x) => [x.atMs, /([^/]+)\.png$/.exec(x.sprite)![1]]), notes: b.reports[0]!.notes, valid: RenderStageParams.safeParse(params).success };
};

describe('a large thing standing in the shot is not drawn again in someone\'s hands (KI-843)', () => {
  it("a pose's drawing has the standing thing in hand only where its name says it holds it", () => {
    const large = (sprite: string) => sprite === LADDER;
    const holds = holdsStanding({ props: [thing(LADDER)] }, large);
    for (const name of ['feeding-ladder', 'carrying-the-ladder', 'running-with-ladders', 'holding-ladder-steady']) expect(holds(pose(name)), name).toBe(true);
    // At the top of it, climbing it, pointing at it, or holding something else: not in their hands.
    for (const name of ['ladder-top-hammer-shoulder', 'climbing-ladder', 'climbing-down', 'pointing-at-ladder', 'carrying-sack', 'base']) expect(holds(pose(name)), name).toBe(false);
    // Not standing: riding on a shape, a piece of the set, or not a large thing at all.
    expect(holdsStanding({ props: [thing(LADDER, { attachTo: 's1' })] }, large)(pose('feeding-ladder'))).toBe(false);
    expect(holdsStanding({ props: [thing(LADDER, { piece: true })] }, large)(pose('feeding-ladder'))).toBe(false);
    expect(holdsStanding({ props: [thing(SACK)] }, large)(pose('carrying-sack'))).toBe(false);
  });

  it('the person holds the drawing they had before it instead; with no large things, the shot is as staged', () => {
    const shot = roof([robber([[0, 'glass-gives-way'], [2000, 'feeding-ladder']])], [thing(LADDER)]);
    const b = built(shot);
    expect(b.poses).toEqual([[0, 'glass-gives-way']]);
    expect(b.valid).toBe(true);
    expect(b.notes).toEqual(
      expect.arrayContaining([
        '1 drawing(s) of someone with a large thing in their hands that the shot shows standing not shown (a-masked-man/feeding-ladder): the person holds another drawing of theirs in the shot (KI-843)',
      ]),
    );
    // The one after it where none comes before; one that does not hold it is kept.
    expect(built(roof([robber([[0, 'feeding-ladder'], [2000, 'climbing-down']])], [thing(LADDER)])).poses).toEqual([[0, 'climbing-down']]);
    expect(built(shot, { large: false }).poses).toEqual([
      [0, 'glass-gives-way'],
      [2000, 'feeding-ladder'],
    ]);
  });

  it('with no drawing of theirs in the shot to stand in, their own reference drawing does; with none, it is shown as drawn and said', () => {
    const shot = roof([robber([[0, 'feeding-ladder']])], [thing(LADDER)]);
    expect(built(shot).poses).toEqual([[0, 'base']]);
    const kept = built(shot, { has: (path) => !path.endsWith('/base.png') });
    expect(kept.poses).toEqual([[0, 'feeding-ladder']]);
    expect(kept.notes).toEqual(
      expect.arrayContaining([
        '1 drawing(s) of someone with a large thing in their hands that the shot shows standing shown as drawn, no other drawing of the person in the shot to stand in (a-masked-man/feeding-ladder): the thing is on screen twice (KI-843)',
      ]),
    );
  });
});
