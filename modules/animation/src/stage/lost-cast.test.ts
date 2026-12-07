import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RenderStageParams } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { visualPolicy } from '../visual-policy.ts';
import { buildScenes } from './build.ts';
import { derivedCastPlan } from './direction.ts';
import { lostToCast, lostToCastNote, withoutLostToCast } from './lost-cast.ts';
import { spritesOf } from './motion.ts';
import { planScenes, type PlannedScene } from './plan.ts';
import { needOfPath, type CastIndex } from './types.ts';

/**
 * KI-616: story 1's second render re-staged 38 shots that were empty because every person they ask for had failed the
 * asset QA, and none came back with its person. A shot lost to its cast is not re-staged; every other failing shot is.
 */

const empty: CastIndex = { characters: [], props: [], sets: [] };
const stage = (params: unknown) => RenderStageParams.parse(params);
const guide = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const f = SAY_WHAT_FIXTURE;
const plan = derivedCastPlan({ shots: f.shots, subjects: f.subjects, cast: empty, period: f.period, visual: visualPolicy(guide.profile) });
const scenes = planScenes({ shots: f.shots, subjects: f.subjects, words: f.words, guide, cast: empty, plan }, f.direction ? [f.direction] : []).scenes;
const all = new Set(scenes.flatMap((s) => [s.params, s.fallback?.params].flatMap((p) => (p ? spritesOf(stage(p)) : []))));
const build = (has: (path: string) => boolean) => ({ planned: scenes, final: buildScenes({ planned: scenes, has, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: guide.pacing.maxStaticHoldMs, motion: 'cartoon' }).final });

const actorsOf = (s: PlannedScene) => (s.template === 'stage' ? stage(s.params).actors : []);
/** The people a scene's own staging and its simple staging ask for, as missing-cast rows (by their first pose). */
const peopleOf = (s: PlannedScene) =>
  [s.params, s.fallback?.params].flatMap((p) => (p ? stage(p).actors : [])).map((a) => needOfPath(a.poses[0]!.sprite)!).filter((n) => n.kind === 'character' || n.kind === 'pose');
const characterOf = (n: { key: string }) => n.key.split('/')[0]!;

const withPeople = scenes.filter((s) => actorsOf(s).length > 0);
const target = withPeople[0]!;
const targetPeople = peopleOf(target);
const targetCharacters = new Set(targetPeople.map(characterOf));
/** Every sprite of the target's people (any pose) is missing; everything else was had. */
const lostHas = (p: string) => all.has(p) && !(needOfPath(p) && targetCharacters.has(characterOf(needOfPath(p)!)) && needOfPath(p)!.kind !== 'prop' && needOfPath(p)!.kind !== 'set');
const missingRows = [...targetCharacters].map((key) => ({ kind: 'character', key, reason: 'failed the asset QA after its regenerations' }));
const byId = (b: ReturnType<typeof build>, id: string) => ({ planned: b.planned.find((x) => x.id === id), final: b.final.find((x) => x.id === id) });

describe('KI-616: a shot whose people could not be drawn is not re-staged', () => {
  it('the fixture has a shot with people to lose', () => {
    expect(withPeople.length).toBeGreaterThan(0);
    expect(targetPeople.length).toBeGreaterThan(0);
  });

  it('with every picture had, no shot is lost to its cast', () => {
    const b = build((p) => all.has(p));
    for (const s of scenes) expect(lostToCast(byId(b, s.id).planned, byId(b, s.id).final, [])).toBeNull();
  });

  it('a shot left with nobody because every person it asks for failed the asset QA is lost to its cast, with their names', () => {
    const b = build(lostHas);
    const { planned, final } = byId(b, target.id);
    expect(stage(final!.params).actors).toHaveLength(0);
    expect(lostToCast(planned, final, missingRows)?.sort()).toEqual([...targetCharacters].sort());
  });

  it('a missing pose counts by its own row as well as by its character', () => {
    const b = build(lostHas);
    const { planned, final } = byId(b, target.id);
    const poseRows = targetPeople.map((n) => ({ kind: n.kind, key: n.key }));
    expect(lostToCast(planned, final, poseRows)?.sort()).toEqual([...targetCharacters].sort());
  });

  it('a person kept out for no recorded reason is not counted as lost: the shot is re-staged as before', () => {
    const b = build(lostHas);
    const { planned, final } = byId(b, target.id);
    expect(lostToCast(planned, final, [])).toBeNull();
  });

  it('a shot that still has someone in it is re-staged as before', () => {
    const b = build((p) => all.has(p));
    const { planned, final } = byId(b, target.id);
    expect(lostToCast(planned, final, missingRows)).toBeNull();
  });

  it('a shot whose answer gave a person a key nobody has (KI-649) is re-staged even when its people could not be drawn', () => {
    const b = build(lostHas);
    const { planned, final } = byId(b, target.id);
    const strangers: PlannedScene = { ...planned!, unknownCast: [{ actor: 'judge1', character: 'court-judge' }] };
    // Staged again, that person is given a key of the cast the render can draw, or one generic person is added for them.
    expect(lostToCast(strangers, final, missingRows)).toBeNull();
    const split = withoutLostToCast([{ shotKey: target.shotKey! }], { planned: b.planned.map((x) => (x.id === target.id ? strangers : x)), final: b.final }, missingRows);
    expect(split.restage.map((x) => x.shotKey)).toEqual([target.shotKey]);
  });

  it('a shot that never asked for anyone is re-staged as before', () => {
    const b = build(lostHas);
    const nobody: PlannedScene = { ...target, params: { ...stage(target.params), actors: [] }, fallback: null };
    expect(lostToCast(nobody, b.final.find((x) => x.id === target.id), missingRows)).toBeNull();
    expect(lostToCast(undefined, undefined, missingRows)).toBeNull();
  });

  it('the split keeps every other failing shot for the re-staging, and the note names the shots and the people', () => {
    const b = build(lostHas);
    const other = scenes.find((s) => s.id !== target.id && s.template === 'stage' && !peopleOf(s).some((n) => targetCharacters.has(characterOf(n))))!;
    expect(other).toBeDefined();
    const split = withoutLostToCast([{ id: target.id, shotKey: target.shotKey }, { id: other.id, shotKey: other.shotKey }], b, missingRows);
    expect(split.restage.map((x) => x.id)).toEqual([other.id]);
    expect(split.lost.map((x) => x.item.id)).toEqual([target.id]);
    // The staging precheck's items carry only the shot key.
    const byKey = withoutLostToCast([{ shotKey: target.shotKey! }, { shotKey: other.shotKey! }], b, missingRows);
    expect(byKey.lost.map((x) => x.item.shotKey)).toEqual([target.shotKey]);
    const note = lostToCastNote(split.lost);
    expect(note).toContain(target.shotKey ?? target.id);
    for (const c of targetCharacters) expect(note).toContain(c);
    expect(note).toMatch(/not re-staged/);
  });
});
