import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, HISTORY_ECONOMICS_PROFILE, NewChannelGuideContent, RenderStageParams, historyEconomicsGuide } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { spokenMarking } from '@docengine/storyboard';
import { beforeTheScenes } from '../../../test/fixtures/say-what-profile.ts';
import { SAY_WHAT_BENCH_DIRECTION, SAY_WHAT_FIXTURE } from './bench/fixtures.ts';
import { buildScenes } from './stage/build.ts';
import { artDirectionSystemPrompt, derivedCastPlan } from './stage/direction.ts';
import { lookSystemPrompt } from './stage/look.ts';
import { bareScenes, spritesOf } from './stage/motion.ts';
import { ACTED_POSE_AT_MS, actionPose, planScenes, simpleStaging } from './stage/plan.ts';
import { choreographySystemPrompt } from './stage/prompts.ts';
import { popFreeSchema, stagingProblems } from './stage/staging.ts';
import { INSERT_CARD, LEGEND_POP, isInsertCard } from './stage/rules.ts';
import type { CastIndex, CastNeed, ShotInput } from './stage/types.ts';
import { anchorIsStyleOnly, cartoonWithoutGuide, cutOutExamples, flatLook, guideInEveryScene, visualPolicy } from './visual-policy.ts';

/**
 * Say What? as the animation engine stages it since the owner decided its look
 * (SW-021): the cut-out cartoon in flat even light, the presenter only (no
 * guide in every scene). Its liveliness is the look's own: a pose for what
 * each person does, pops, a thought bubble, the insert card. History &
 * Economics, the same look with a guide in every scene, gets none of this
 * wording (its golden files hold it to the byte).
 *
 * Since its scenes (SW-031, guide v6) every shot has the story's people and
 * no words float on the picture: no pops, no insert card, no words in a
 * bubble. The devices stay for the guides before it (v2–v5, which pinned
 * projects keep): those tests run on that guide (`before`).
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const before = beforeTheScenes(sayWhat);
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

  it('its choreographer is taught the cartoon devices, acted by the people of the shot (the guides before its scenes)', () => {
    const p = choreographySystemPrompt(before);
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
    const p = artDirectionSystemPrompt(before, { character: true, set: true });
    expect(p).toContain("THE CARTOON'S DEVICES NEED THEIR PROPS: a shot that weighs a price or compares two things gets BOTH things as props and a balance scale");
    expect(p).toContain('it is shown large on an insert card');
    expect(p).toContain('NO STAND-IN: cast only the people the shots show');
    expect(artDirectionSystemPrompt(history, { character: true, set: true })).not.toContain('DEVICES NEED THEIR PROPS');
    // Since its scenes: the people every shot needs, the lone object in their hands or in front of them.
    const now = artDirectionSystemPrompt(sayWhat, { character: true, set: true });
    expect(now).toContain("THE CARTOON'S DEVICES NEED THEIR PROPS");
    expect(now).toContain('held up or stared at by the shot\'s people, or resting on the floor or a table in front of them');
    expect(now).toContain('PEOPLE IN EVERY SHOT: cast the people every shot needs');
    expect(now).toContain('the onlookers, the teller and a listener or two (an extra');
    expect(now).toContain('- PLACE FOLLOWS THE ACTION: one set for each place');
    expect(now).toContain('One set for each place the action happens, and the same set each time the story comes back to it.');
    expect(now).not.toContain('Few sets, reused');
    for (const w of ['insert card', 'NO STAND-IN: cast only the people the shots show']) expect(now).not.toContain(w);
  });

  it('History & Economics is taught none of it (its prompts are its golden files)', () => {
    const p = choreographySystemPrompt(history);
    for (const words of ['EVERY PERSON ACTS', 'THE INSERT CARD', 'comedic cut-out cartoon', 'z z z', 'PEOPLE IN EVERY SHOT', 'NO INSERT CARDS']) expect(p).not.toContain(words);
    const look = lookSystemPrompt(history, true);
    for (const words of ['insert card', 'AN EMPTY SCENE', 'FLOATING WORDS', 'PEOPLE WHO WOULD NOT BE THERE']) expect(look).not.toContain(words);
    expect(artDirectionSystemPrompt(history, { character: true, set: true })).not.toContain('PEOPLE IN EVERY SHOT');
    expect(popFreeSchema(history)).toBeNull();
  });

  it('its look judge knows the insert card is a device, not a missing set or a floating object (the guides before its scenes)', () => {
    const p = lookSystemPrompt(before, true);
    expect(p).toContain("one object shown large on a sunburst insert card with its name instead of a close-up (the card is this channel's device: never a missing set, and its object is not floating)");
    expect(p).toContain('Never ask to add a stand-in character or the presenter to a scene');
    expect(p).not.toContain('NO WORDS ON THE PICTURE');
  });

  it('since its scenes (SW-031) its choreographer stages people in every shot, with no words on the picture, and answers without pops', () => {
    const p = choreographySystemPrompt(sayWhat);
    expect(p).toContain('PEOPLE IN EVERY SHOT: every shot shows at least one person of the story on stage for most of the shot');
    expect(p).toContain('onlookers who stare at what is left or what is missing');
    expect(p).toContain('A legend or a later tale is told by a teller to listeners (a pamphlet seller to a small crowd)');
    expect(p).toContain('never a reader or an official standing in for the source');
    expect(p).toContain('SAME PLACE, SAME SPOTS');
    expect(p).toContain('ONLY WHO IS THERE: a person is on stage only when they are there at that moment of the story: a crime done in secret has no onlookers');
    expect(p).toContain('EVERY PERSON ACTS');
    expect(p).toContain('NO INSERT CARDS: every shot has its people');
    expect(p).toContain('NO WORDS ON THE PICTURE: the answer has no pops');
    expect(p).toContain('no words in a thought or speech bubble');
    expect(p).toContain('never on a wall, a window sill, a ledge or a high shelf');
    expect(p).toContain('The only words on screen are the captions.');
    expect(p).toContain('An ABSENCE shot shows the people around the absence');
    for (const w of ['THE INSERT CARD:', 'z z z', 'SHORT POPS', 'comic pops', 'a pop naming it', 'An ABSENCE shot shows no people at all']) expect(p).not.toContain(w);
    // The answer's schema has no pops field at all: an answer with one is not read.
    const schema = popFreeSchema(sayWhat)!;
    expect(schema).not.toBeNull();
    const scene = { ...SAY_WHAT_BENCH_DIRECTION.scenes[0]! } as Record<string, unknown>;
    const { pops: _pops, ...withoutPops } = scene;
    const sound = { sound: { ambience: null, effects: [] } };
    expect(schema.safeParse({ scenes: [{ ...withoutPops, ...sound }], newCast: SAY_WHAT_BENCH_DIRECTION.newCast }).success).toBe(true);
    expect(schema.safeParse({ scenes: [{ ...withoutPops, ...sound, pops: [] }], newCast: SAY_WHAT_BENCH_DIRECTION.newCast }).success).toBe(false);
  });

  it('since its scenes its look judge marks an empty scene and floating words down, and keeps the corner label', () => {
    const p = lookSystemPrompt(sayWhat, true);
    expect(p).toContain('AN EMPTY SCENE, WITH NOBODY DOING ANYTHING, is a defect on this channel');
    expect(p).toContain("PEOPLE WHO WOULD NOT BE THERE, OR ONE PERSON OVER ANOTHER, are defects on this channel: someone on stage at a moment they could not be at (onlookers calmly watching a crime done in secret");
    expect(p).toContain("write the issue starting with 'EMPTY:'");
    expect(p).toContain('FLOATING WORDS are a defect on this channel');
    expect(p).toContain("write the issue starting with 'WORDS:'");
    expect(p).toContain('no words float on the picture.');
    expect(p).toContain('told through the people around it (onlookers staring at what is missing, a teller and listeners for a legend, the event itself acted by the story\'s own people for a record or a report)');
    expect(p).toContain('- THE CORNER LABEL:');
    expect(p).toContain('- NO WORDS ON THE PICTURE is this channel\'s rule');
    for (const w of ['insert card', 'text pops are readable', 'shown as the place itself']) expect(p).not.toContain(w);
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
    // The one change code makes (STAGE-1): the first person on comes on at the cut, never after an empty set.
    const firstOn = /comes on at the scene's start/;
    expect(planned.scenes.flatMap((s) => s.notes).filter((n) => !firstOn.test(n))).toEqual([]);
    for (const s of planned.scenes) expect(Math.min(...(s.params as RenderStageParams).actors.map((a) => a.enter.atMs)), s.id).toBe(0);
  });

  it('obeys its own people rule: every shot has the story\'s people for most of it, and no word floats on the picture (SW-031)', () => {
    for (const s of planned.scenes) {
      const p = stage(s.params);
      expect(p.actors.length, s.id).toBeGreaterThan(0);
      expect(p.pops, s.id).toEqual([]);
      expect(p.shapes.filter((x) => x.kind === 'bubble'), s.id).toEqual([]);
      expect(isInsertCard(p), s.id).toBe(false);
    }
    for (const sc of direction.scenes) expect(sc.pops, sc.shotKey).toEqual([]);
    const rules = { people: true, pops: false, grounded: true };
    expect(stagingProblems({ rules, scenes: planned.scenes.map((s) => ({ ...s, template: 'stage' })), shots: f.shots })).toEqual([]);
    // Every story shot names its people: the later tale and the shrine too.
    for (const shot of f.shots) expect(shot.subjects.length, shot.key).toBeGreaterThan(0);
  });

  it('every person is in a pose for what they do, each one a request the pose painter paints', () => {
    const poses = [...new Set(planned.scenes.flatMap((s) => keysOf(s.needs, 'pose')))].sort();
    expect(poses).toEqual([
      'the-dancers-of-strasbourg-1/dancing',
      'the-dancers-of-strasbourg-1/taking-shoes',
      'the-dancers-of-strasbourg-1/worn-out',
      'the-dancers-of-strasbourg-2/dancing',
      'the-dancers-of-strasbourg-2/worn-out',
      'the-dancers-of-strasbourg-3/dancing',
      'the-dancers-of-strasbourg-3/worn-out',
      'the-listeners-at-the-market-1/gasping',
      'the-listeners-at-the-market-1/listening',
      'the-listeners-at-the-market-2/gasping',
      'the-listeners-at-the-market-2/listening',
      'the-listeners-at-the-market-3/doubtful',
      'the-listeners-at-the-market-3/listening',
      'the-pamphlet-seller/arms-wide',
      'the-pamphlet-seller/telling-tale',
      'the-physician/holding-paper',
      'the-physician/shrugging',
      'the-seamstress/dancing',
      'the-seamstress/exhausted',
      'the-shrine-priest/blessing',
      'the-shrine-priest/holding-out-shoes',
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

  it('the later tale is told by the pamphlet seller to three listeners at a market: no card, no pops, no clog on a ledge', () => {
    const s = scene('SH002');
    const p = stage(s.params);
    expect(isInsertCard(p)).toBe(false);
    expect(p.set.background).toBe('cast/sets/set-a-market-corner-of-a-later.png');
    expect(p.actors.map((a) => a.poses.map((x) => x.sprite.split('/').slice(-2).join('/')))).toEqual([
      ['the-pamphlet-seller/base.png', 'the-pamphlet-seller/telling-tale.png', 'the-pamphlet-seller/arms-wide.png'],
      ['the-listeners-at-the-market-1/base.png', 'the-listeners-at-the-market-1/listening.png', 'the-listeners-at-the-market-1/gasping.png'],
      ['the-listeners-at-the-market-2/base.png', 'the-listeners-at-the-market-2/listening.png', 'the-listeners-at-the-market-2/gasping.png'],
      ['the-listeners-at-the-market-3/base.png', 'the-listeners-at-the-market-3/listening.png', 'the-listeners-at-the-market-3/doubtful.png'],
    ]);
    expect(p.actors[0]!.talk.length).toBeGreaterThan(0);
    expect(p.props).toEqual([]);
    expect(p.pops).toEqual([]);
    // No corner tag since SW-039 (the channel's honesty labels are spoken): the narration says it is a later tale
    // ("Later tales said fifteen died a day. The records? They don't say so."), and the storyboard checks those words.
    expect([p.label, p.labelStyle]).toEqual([undefined, undefined]);
    expect(spokenMarking(f.narration!.find((l) => l.shotKey === 'SH002')!.text, 'legend')).toBe('Later tales');
    expect(keysOf(s.needs, 'prop')).toEqual([]);
  });

  it('a guide that tags (every version before SW-039, which what is pinned to it keeps) still draws "A later tale" as the corner tag', () => {
    const { honestyLabels: _labels, ...visual } = sayWhat.profile.visual;
    const tagging = { ...sayWhat, profile: { ...sayWhat.profile, visual } };
    const p = stage(planScenes({ ...ctx, guide: tagging }, [direction]).scenes.find((x) => x.id === 'SH002')!.params);
    expect([p.label, p.labelStyle]).toEqual(['A later tale', 'tag']);
    expect(stage(simpleStaging(f.shots.find((x) => x.key === 'SH002')!, { ...ctx, guide: tagging }).params)).toMatchObject({ label: 'A later tale', labelStyle: 'tag' });
    expect(stage(simpleStaging(f.shots.find((x) => x.key === 'SH002')!, ctx).params).label).toBeUndefined();
  });

  it('the worn-out dancers stand at the shrine as the priest holds out the red shoes, and the document is a person holding the paper with no words in a bubble', () => {
    const chapel = stage(scene('SH003').params);
    expect(chapel.set.background).toBe('cast/sets/set-the-chapel-of-a-saint-s-shrine.png');
    expect(chapel.actors.map((a) => a.poses.at(-1)!.sprite.split('/').slice(-2).join('/'))).toEqual(['the-shrine-priest/blessing.png', 'the-dancers-of-strasbourg-1/taking-shoes.png', 'the-dancers-of-strasbourg-2/worn-out.png', 'the-dancers-of-strasbourg-3/worn-out.png']);
    // The shoes are held (drawn into the priest's pose), never stuck on a wall or a sill.
    expect(chapel.props).toEqual([]);
    expect(direction.newCast.poses.find((x) => x.pose === 'holding-out-shoes')!.description).toContain('a pair of small red shoes in both hands');
    // Night is a grade over the scene (say-what-polish.test.ts).
    expect(chapel.set.tint).toMatchObject({ keepPops: true });
    expect(chapel.shapes).toEqual([]);
    expect(chapel.pops).toEqual([]);
    const study = stage(scene('SH004').params);
    expect(study.label).toBe('Illustration');
    expect(study.props).toEqual([]);
    expect(study.actors.map((a) => a.poses.map((p) => p.sprite.split('/').at(-1)))).toEqual([['base.png', 'holding-paper.png', 'shrugging.png']]);
    expect(study.pops).toEqual([]);
    expect(study.shapes).toEqual([]);
  });

  it('is built as a render builds it: five places in five sets, everyone on stage, nothing bare', () => {
    const all = new Set(planned.scenes.flatMap((s) => [s.params, s.fallback?.params].flatMap((p) => (p ? spritesOf(stage(p)) : []))));
    const built = buildScenes({ planned: planned.scenes, has: (p) => all.has(p), anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: sayWhat.pacing.maxStaticHoldMs, motion: 'cartoon' });
    expect(bareScenes(built.final)).toEqual([]);
    expect(new Set(built.final.map((s) => stage(s.params).set.background).filter(Boolean)).size).toBe(5);
    expect(built.stills.every((s) => s.ok)).toBe(true);
    expect(built.final.every((s) => stage(s.params).actors.length > 0)).toBe(true);
    expect(stagingProblems({ rules: { people: true, pops: false, grounded: true }, scenes: built.final, shots: f.shots, caught: built.caught })).toEqual([]);
  });
});

describe('a shot the choreographer did not stage still acts (the cut-out cartoon without a guide)', () => {
  it('each person gets the pose its action asks for, painted by the pose painter', () => {
    const planned = planScenes(ctx, []);
    expect(planned.scenes.every((s) => s.source === 'fallback')).toBe(true);
    const needs = planned.scenes.flatMap((s) => s.needs);
    expect([...new Set(keysOf(needs, 'pose'))].sort()).toEqual([
      'the-dancers-of-strasbourg-1/dance-around-her',
      'the-dancers-of-strasbourg-1/slump-worn-out-and',
      'the-dancers-of-strasbourg-2/dance-around-her',
      'the-dancers-of-strasbourg-2/slump-worn-out-and',
      'the-listeners-at-the-market-1/listen-open-mouthed',
      'the-listeners-at-the-market-2/listen-open-mouthed',
      'the-pamphlet-seller/tells-the-tale-with',
      'the-physician/holds-up-a-sheet',
      'the-seamstress/dances',
      'the-seamstress/dances-and-cannot-stop',
      'the-shrine-priest/hands-out-small-red',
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

  it('a shot about one object and nobody is an insert card with its name; any other lone object stays in its set (the guides before its scenes)', () => {
    // The first sample's legend: a lost clog in an empty street (the shot SW-031 replaced with a teller and listeners).
    const clog: ShotInput = {
      ...f.shots[1]!,
      key: 'SH009',
      treatment: 'TEXT_ON_SCREEN',
      subjects: [],
      spec: { ...f.shots[1]!.spec, description: 'The later tale that fifteen dancers died each day.', overlays: [], environment: { subjectKey: null, description: 'A narrow street between half-timbered houses, overhanging upper storeys above a cobbled lane and shuttered shop fronts' }, objects: [{ name: 'lost wooden clog', basis: 'PERIOD_GENERIC', claimKeys: [] }] },
    };
    const product = { ...clog, treatment: 'PRODUCT_OBJECT' as const, spec: { ...clog.spec, uncertaintyDevice: 'NONE' as const, description: 'A wooden clog.' } };
    const old = { ...ctx, guide: before, plan: derivedCastPlan({ shots: [clog], subjects: f.subjects, cast: empty, period: f.period, visual: v }) };
    const card = simpleStaging(product, old);
    expect(isInsertCard(card.params)).toBe(true);
    expect(card.params.set).toEqual({ colour: INSERT_CARD.colour, pattern: 'sunburst' });
    expect(card.params.props.map((p) => [p.sprite, p.height, p.keys])).toEqual([['cast/props/lost-wooden-clog.png', INSERT_CARD.height, [{ atMs: 0, x: 0.5, y: INSERT_CARD.y, rotation: 0 }]]]);
    expect(card.params.pops.map((p) => [p.text, p.y])).toEqual([['LOST WOODEN CLOG', INSERT_CARD.nameY]]);
    expect(keysOf(card.needs, 'set')).toEqual([]);
    // The same shot on History & Economics, and the legend shot on Say What?, stay in their set.
    expect(simpleStaging(product, { ...old, guide: history }).params.set.background).toBeDefined();
    expect(simpleStaging(clog, old).params.set.background).toBe('cast/sets/set-a-narrow-street-between-half-timbered-houses.png');
    expect(simpleStaging(clog, old).params.pops.map((p) => p.text)).toContain(LEGEND_POP);

    // Since its scenes (SW-031) there is no card and no pop: the legend's people stand in the street, the teller telling.
    // The plain shot of the clog names no one and tells nothing (SW-094): only people who play no one stand in it, and
    // this plan has none, so no one does (the narrator presents it, SW-064; a render's choreographer asks for one).
    const now = { ...ctx, plan: derivedCastPlan({ shots: [clog], subjects: f.subjects, cast: empty, period: f.period, visual: v, people: true }) };
    for (const shot of [product, clog]) {
      const staged = simpleStaging(shot, now);
      expect(isInsertCard(staged.params), String(shot.treatment)).toBe(false);
      expect(staged.params.set.background).toBe('cast/sets/set-a-narrow-street-between-half-timbered-houses.png');
      expect(staged.params.actors.length, String(shot.treatment)).toBe(shot === clog ? 2 : 0);
      expect(staged.params.pops).toEqual([]);
    }
    // A shot that names nobody takes the story's people (here the dancers' group, the first of the record), acting it out.
    const acted = stage(planScenes({ ...now, shots: [clog] }, []).scenes.find((s) => s.id === 'SH009')!.params);
    expect(acted.actors.map((a) => a.poses.at(-1)!.sprite)).toEqual(['cast/characters/the-dancers-of-strasbourg-1/tells-the-tale-with.png', 'cast/characters/the-dancers-of-strasbourg-2/listens-wide-eyed.png']);
  });
});
