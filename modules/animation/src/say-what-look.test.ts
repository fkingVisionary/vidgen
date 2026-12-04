import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, HISTORY_ECONOMICS_PROFILE, NewChannelGuideContent, RenderStageParams, historyEconomicsGuide } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_BENCH_DIRECTION, SAY_WHAT_FIXTURE } from './bench/fixtures.ts';
import { buildScenes } from './stage/build.ts';
import { artDirectionSystemPrompt, derivedCastPlan } from './stage/direction.ts';
import { lookSystemPrompt } from './stage/look.ts';
import { bareScenes, spritesOf } from './stage/motion.ts';
import { ACTED_POSE_AT_MS, actionPose, planScenes, simpleStaging } from './stage/plan.ts';
import { choreographySystemPrompt } from './stage/prompts.ts';
import { INSERT_CARD, isInsertCard } from './stage/rules.ts';
import type { CastIndex, CastNeed } from './stage/types.ts';
import { anchorIsStyleOnly, cartoonWithoutGuide, cutOutExamples, flatLook, guideInEveryScene, visualPolicy } from './visual-policy.ts';

/**
 * Say What? as the animation engine stages it since the owner decided its look
 * (SW-021): the cut-out cartoon in flat even light, the presenter only (no
 * guide in every scene). Its liveliness is the look's own: a pose for what
 * each person does, pops, a thought bubble, the insert card. History &
 * Economics, the same look with a guide in every scene, gets none of this
 * wording (its golden files hold it to the byte).
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const history = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const v = visualPolicy(sayWhat.profile);
const f = SAY_WHAT_FIXTURE;
const empty: CastIndex = { characters: [], props: [], sets: [] };
const plan = derivedCastPlan({ shots: f.shots, subjects: f.subjects, cast: empty, period: f.period, visual: v });
const ctx = { shots: f.shots, subjects: f.subjects, words: f.words, guide: sayWhat, cast: empty, plan };
const stage = (params: unknown) => RenderStageParams.parse(params);
const keysOf = (needs: readonly CastNeed[], kind: CastNeed['kind']) => needs.filter((n) => n.kind === kind).map((n) => n.key);

describe('Say What? is the cut-out cartoon without a guide (SW-021)', () => {
  it('has the flat look and no guide in every scene; History & Economics keeps its own combination', () => {
    expect(flatLook(v)).toBe(true);
    expect(guideInEveryScene(v)).toBe(false);
    expect(cartoonWithoutGuide(v)).toBe(true);
    expect(cutOutExamples(v)).toBe(false);
    expect(anchorIsStyleOnly(v)).toBe(true);
    const he = visualPolicy(HISTORY_ECONOMICS_PROFILE);
    expect(cartoonWithoutGuide(he)).toBe(false);
    expect(anchorIsStyleOnly(he)).toBe(false);
    // A policy given without its presence (the cast prompts' default) is History & Economics': its wording is frozen.
    expect(anchorIsStyleOnly({ lighting: 'flat-even', shading: 'none' })).toBe(false);
  });

  it('its choreographer is taught the cartoon devices, acted by the people of the shot', () => {
    const p = choreographySystemPrompt(sayWhat);
    expect(p).toContain('you stage storyboard shots as comic scenes');
    expect(p).toContain('the way a comedic cut-out cartoon would');
    expect(p).toContain('EVERY PERSON ACTS: nobody stands facing the viewer in the base drawing');
    expect(p).toContain('pose "dancing": "mid-dance, one knee up, both arms flung in the air, a dazed open-mouthed face"');
    expect(p).toContain('THE INSERT CARD: a shot about ONE object and nobody');
    expect(p).toContain('"z z z" pops');
    expect(p).toContain('a thought bubble holding the thing');
    expect(p).toContain('a big "!!" on the heavy one');
    expect(p).toContain('under a "THE LEGEND SAYS…" pop');
    expect(p).toContain('the only scene without one is the insert card for a lone object');
    // Pops and a thought bubble are allowed (pacing.onScreenText: words), and it acts like a cartoon (hops).
    expect(p).toContain('NO WORDS ON THE PICTURE EXCEPT SHORT POPS');
    expect(p).toContain('a thought bubble no bigger than a fifth of the frame may hold a pop or a prop');
    expect(p).toContain('a pose change, a hop, a prop move');
    // No stand-in: never a guide, and the presenter never appears.
    expect(p).not.toMatch(/the guide\b/i);
    expect(p).toContain('never add a stand-in character');
    expect(p).toContain("The channel's presenter");
  });

  it('its art director casts the props its devices need (both things and a scale for a comparison, the lone object for its card)', () => {
    const p = artDirectionSystemPrompt(sayWhat, { character: true, set: true });
    expect(p).toContain("THE CARTOON'S DEVICES NEED THEIR PROPS: a shot that weighs a price or compares two things gets BOTH things as props and a balance scale");
    expect(p).toContain('NO STAND-IN: cast only the people the shots show');
    expect(artDirectionSystemPrompt(history, { character: true, set: true })).not.toContain('DEVICES NEED THEIR PROPS');
  });

  it('History & Economics is taught none of it (its prompts are its golden files)', () => {
    const p = choreographySystemPrompt(history);
    for (const words of ['EVERY PERSON ACTS', 'THE INSERT CARD', 'comedic cut-out cartoon', 'z z z']) expect(p).not.toContain(words);
    expect(lookSystemPrompt(history, true)).not.toContain('insert card');
  });

  it('its look judge knows the insert card is a device, not a missing set or a floating object', () => {
    const p = lookSystemPrompt(sayWhat, true);
    expect(p).toContain("one object shown large on a sunburst insert card with its name instead of a close-up (the card is this channel's device: never a missing set, and its object is not floating)");
    expect(p).toContain('Never ask to add a stand-in character or the presenter to a scene');
    expect(p).not.toContain('NO WORDS ON THE PICTURE');
  });
});

describe('the Say What? bench fixture is directed as a real video is', () => {
  const direction = SAY_WHAT_BENCH_DIRECTION;
  const planned = planScenes(ctx, [direction]);
  const scene = (key: string) => planned.scenes.find((s) => s.id === key)!;

  it('names only the cast its plan has, and asks for every pose it stages', () => {
    const sets = new Set(plan.sets.map((s) => s.key));
    const characters = new Set(plan.characters.map((c) => c.key));
    const props = new Set(plan.props.map((p) => p.key));
    const asked = new Set(direction.newCast.poses.map((p) => `${p.character}/${p.pose}`));
    for (const s of direction.scenes) {
      if (s.set) expect(sets.has(s.set), s.set).toBe(true);
      for (const a of s.actors) {
        expect(characters.has(a.character), a.character).toBe(true);
        for (const p of a.poses) expect(asked.has(`${a.character}/${p.pose}`), `${a.character}/${p.pose}`).toBe(true);
      }
      for (const p of s.props) expect(props.has(p.prop), p.prop).toBe(true);
    }
    expect(direction.newCast).toMatchObject({ characters: [], props: [], sets: [] });
    expect(direction.scenes.map((s) => s.shotKey)).toEqual(f.shots.map((s) => s.key));
  });

  it('every shot is staged from its direction, with nothing refused or dropped', () => {
    expect(planned.notes).toEqual([]);
    expect(planned.scenes.map((s) => s.source)).toEqual(['choreography', 'choreography', 'choreography', 'choreography', 'choreography']);
    expect(planned.scenes.flatMap((s) => s.notes)).toEqual(['an insert card: lost-wooden-clog alone on a sunburst']);
  });

  it('every person is in a pose for what they do, each one a request the pose painter paints', () => {
    const poses = [...new Set(planned.scenes.flatMap((s) => keysOf(s.needs, 'pose')))].sort();
    expect(poses).toEqual([
      'the-dancers-of-strasbourg-1/dancing',
      'the-dancers-of-strasbourg-2/dancing',
      'the-dancers-of-strasbourg-3/dancing',
      'the-physician/holding-paper',
      'the-physician/shrugging',
      'the-seamstress/dancing',
      'the-seamstress/exhausted',
      'the-town-musician/playing-fiddle',
      'the-town-musician/wiping-brow',
    ]);
    const fiddle = planned.scenes.flatMap((s) => s.needs).find((n) => n.key === 'the-town-musician/playing-fiddle');
    expect(fiddle).toMatchObject({ kind: 'pose', character: 'the-town-musician', pose: 'playing-fiddle', description: 'sawing at a fiddle tucked under his chin, one foot tapping, a small drum at his hip, eyes shut' });
    for (const s of planned.scenes) {
      for (const a of stage(s.params).actors) {
        // The base drawing is only the first frame and what a pose that cannot be had falls back to.
        expect(a.poses[0]!.sprite).toMatch(/\/base\.png$/);
        expect(a.poses.length, `${s.id} ${a.id}`).toBeGreaterThan(1);
      }
    }
    expect(stage(scene('SH005').params).actors.map((a) => a.poses.map((p) => p.sprite.split('/').at(-1)))).toEqual([
      ['base.png', 'playing-fiddle.png', 'wiping-brow.png'],
      ['base.png', 'dancing.png', 'exhausted.png'],
    ]);
    expect(stage(scene('SH001').params).actors.map((a) => a.hops.length)).toEqual([3, 2, 2, 2]);
  });

  it('the fictional seamstress stands apart from the people of the record', () => {
    const [seamstress, ...dancers] = stage(scene('SH001').params).actors;
    expect(seamstress!.poses[0]!.sprite).toContain('the-seamstress');
    for (const d of dancers) expect(d.x - seamstress!.x).toBeGreaterThanOrEqual(0.3);
  });

  it('the legend is an insert card: the clog large on a sunburst under its pops, no set and no simple staging bought for it', () => {
    const s = scene('SH002');
    const p = stage(s.params);
    expect(isInsertCard(p)).toBe(true);
    expect(p.set).toEqual({ colour: '#f6c453', pattern: 'sunburst' });
    expect(p.props).toEqual([{ id: 'p1', sprite: 'cast/props/lost-wooden-clog.png', height: INSERT_CARD.height, keys: [{ atMs: 120, x: 0.5, y: INSERT_CARD.y, rotation: 0 }], arc: 0, zIndex: 29, placement: 'rests' }]);
    expect(p.pops.map((x) => x.text)).toEqual(['THE LEGEND SAYS…', '15 A DAY?', '?']);
    expect(s.fallback).toBeNull();
    expect(keysOf(s.needs, 'set')).toEqual([]);
    expect(keysOf(s.needs, 'prop')).toEqual(['lost-wooden-clog']);
  });

  it('the shoes rest in the chapel under a "?" (no thought bubble: nobody is there to think it), and the document is a person holding the paper under his thought', () => {
    const chapel = stage(scene('SH003').params);
    expect(chapel.actors).toEqual([]);
    expect(chapel.set.background).toBe("cast/sets/set-the-empty-chapel-of-a-saint-s.png");
    // Night is a grade over the scene, under the pops (say-what-polish.test.ts).
    expect(chapel.set.tint).toMatchObject({ keepPops: true });
    expect(chapel.props.map((x) => [x.sprite, x.placement, x.height])).toEqual([['cast/props/pair-of-small-red-shoes.png', 'rests', 0.11]]);
    expect(chapel.shapes).toEqual([]);
    expect(chapel.pops.map((x) => x.text)).toEqual(['?']);
    const study = stage(scene('SH004').params);
    expect(study.label).toBe('Illustration');
    expect(study.props).toEqual([]);
    expect(study.actors.map((a) => a.poses.map((p) => p.sprite.split('/').at(-1)))).toEqual([['base.png', 'holding-paper.png', 'shrugging.png']]);
    expect(study.pops.map((x) => x.text)).toEqual(['HOT BLOOD?', '!!']);
    expect(study.shapes.map((x) => x.kind)).toEqual(['bubble']);
  });

  it('is built as a render builds it: the insert card keeps its sunburst while it holds its object, and borrows a set when it does not', () => {
    const all = new Set(planned.scenes.flatMap((s) => [s.params, s.fallback?.params].flatMap((p) => (p ? spritesOf(stage(p)) : []))));
    const build = (has: (path: string) => boolean) => buildScenes({ planned: planned.scenes, has, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: sayWhat.pacing.maxStaticHoldMs, motion: 'cartoon' });
    const built = build((p) => all.has(p));
    expect(bareScenes(built.final)).toEqual([]);
    const card = stage(built.final[1]!.params);
    expect(card.set.background).toBeUndefined();
    expect(card.props[0]).toMatchObject({ height: INSERT_CARD.height, placement: 'rests', keys: [{ atMs: 120, x: 0.5, y: INSERT_CARD.y, rotation: 0 }] });
    // The four places are four sets.
    expect(new Set(built.final.map((s) => stage(s.params).set.background).filter(Boolean)).size).toBe(4);
    expect(built.stills.every((s) => s.ok)).toBe(true);
    // Without its object the card would be an empty sunburst: it stands in the nearest scene's set instead.
    const without = build((p) => all.has(p) && !p.includes('lost-wooden-clog'));
    const dressed = stage(without.final[1]!.params);
    expect(dressed.set).toMatchObject({ background: 'cast/sets/set-a-town-square-of-half-timbered-houses.png', pattern: 'none' });
    expect(dressed.props).toEqual([]);
    expect(dressed.pops.map((x) => x.text)).toEqual(['THE LEGEND SAYS…', '15 A DAY?', '?']);
  });
});

describe('a shot the choreographer did not stage still acts (the cut-out cartoon without a guide)', () => {
  it('each person gets the pose its action asks for, painted by the pose painter', () => {
    const planned = planScenes(ctx, []);
    expect(planned.scenes.every((s) => s.source === 'fallback')).toBe(true);
    const needs = planned.scenes.flatMap((s) => s.needs);
    expect([...new Set(keysOf(needs, 'pose'))].sort()).toEqual([
      'the-dancers-of-strasbourg-1/dance-around-her',
      'the-dancers-of-strasbourg-2/dance-around-her',
      'the-physician/holds-up-a-sheet',
      'the-seamstress/dances',
      'the-seamstress/dances-and-cannot-stop',
      'the-town-musician/plays-the-fiddle',
    ]);
    expect(needs.find((n) => n.key === 'the-town-musician/plays-the-fiddle')).toMatchObject({ kind: 'pose', description: 'acting this out with the whole body and the face that goes with it: plays the fiddle' });
    const stageScene = stage(planned.scenes[4]!.params);
    expect(stageScene.actors.map((a) => a.poses)).toEqual([
      [{ atMs: 0, sprite: 'cast/characters/the-town-musician/base.png' }, { atMs: ACTED_POSE_AT_MS, sprite: 'cast/characters/the-town-musician/plays-the-fiddle.png' }],
      [{ atMs: 0, sprite: 'cast/characters/the-seamstress/base.png' }, { atMs: ACTED_POSE_AT_MS, sprite: 'cast/characters/the-seamstress/dances.png' }],
    ]);
  });

  it('the simple staging kept behind a choreographed scene stays plain: no picture is bought for a scene that may never show it', () => {
    for (const shot of f.shots) {
      const plain = simpleStaging(shot, ctx);
      expect(keysOf(plain.needs, 'pose')).toEqual([]);
      expect(plain.params.actors.every((a) => a.poses.length === 1)).toBe(true);
    }
    const directed = planScenes(ctx, [SAY_WHAT_BENCH_DIRECTION]);
    expect(directed.scenes.flatMap((s) => keysOf(s.fallback?.needs ?? [], 'pose'))).toEqual([]);
  });

  it('History & Economics is staged as it always was: no action poses', () => {
    const planned = planScenes({ ...ctx, guide: history, plan: derivedCastPlan({ shots: f.shots, subjects: f.subjects, cast: empty, period: f.period }) }, []);
    expect(planned.scenes.flatMap((s) => keysOf(s.needs, 'pose'))).toEqual([]);
    expect(planned.scenes.flatMap((s) => stage(s.params).actors).every((a) => a.poses.length === 1)).toBe(true);
  });

  it('a pose comes from the action in words, never from one that would put text into the sprite', () => {
    expect(actionPose('dances and cannot stop.')).toEqual({ pose: 'dances-and-cannot-stop', description: 'acting this out with the whole body and the face that goes with it: dances and cannot stop' });
    expect(actionPose('Raises a hammer high above his head, then weeps')?.pose).toBe('raises-a-hammer-high');
    expect(actionPose('reads the letter aloud')).toBeNull();
    expect(actionPose('  ')).toBeNull();
    expect(actionPose(null)).toBeNull();
    expect(actionPose('1518')).toBeNull();
  });

  it('a shot about one object and nobody is an insert card with its name; any other lone object stays in its set', () => {
    const clog = f.shots[1]!;
    const product = { ...clog, treatment: 'PRODUCT_OBJECT' as const, spec: { ...clog.spec, uncertaintyDevice: 'NONE' as const, description: 'A wooden clog.' } };
    const card = simpleStaging(product, ctx);
    expect(isInsertCard(card.params)).toBe(true);
    expect(card.params.set).toEqual({ colour: INSERT_CARD.colour, pattern: 'sunburst' });
    expect(card.params.props.map((p) => [p.sprite, p.height, p.keys])).toEqual([['cast/props/lost-wooden-clog.png', INSERT_CARD.height, [{ atMs: 0, x: 0.5, y: INSERT_CARD.y, rotation: 0 }]]]);
    expect(card.params.pops.map((p) => [p.text, p.y])).toEqual([['LOST WOODEN CLOG', INSERT_CARD.nameY]]);
    expect(keysOf(card.needs, 'set')).toEqual([]);
    // The same shot on History & Economics, and the legend shot on Say What?, stay in their set.
    expect(simpleStaging(product, { ...ctx, guide: history }).params.set.background).toBeDefined();
    expect(simpleStaging(clog, ctx).params.set.background).toBe('cast/sets/set-a-narrow-street-between-half-timbered-houses.png');
  });
});
