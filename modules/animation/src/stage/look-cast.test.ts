import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RenderStageParams, historyEconomicsGuide } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_BENCH_DIRECTION, SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { visualPolicy } from '../visual-policy.ts';
import { buildScenes } from './build.ts';
import { derivedCastPlan } from './direction.ts';
import { CAST_DEFECTS_RULE, HEARD_LOOK_RULE, LOOK_PROMPT_VERSION, LookJudgeOutput, castDefectNote, castDefectsOf, castOnScreen, heardAndShown, judgesCast, lookPromptVersion, lookJudgeSchema, lookPrompt, lookSystemPrompt, sceneCast, scoreOf, type LookScene } from './look.ts';
import { spritesOf } from './motion.ts';
import { planScenes } from './plan.ts';
import { assembleSpec } from './spec.ts';

/**
 * The look judge names a drawing defect by its cast item (2026-12-08). In the
 * second live look test of Say What? the owner saw two pupils in one eye of a
 * dancer in SH001; the judge could only have scored the scene down, and a
 * re-staging cannot fix a picture. Every judge but History & Economics' is
 * now told which cast pictures are on screen in each of a scene's two frames
 * and answers the defects it sees by item; a defect that maps to an item on
 * screen is marked for a redraw (CastLibrary.markDefect), and one that does
 * not is a note naming the item it most likely belongs to.
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const history = historyEconomicsGuide('2026-12-01T00:00:00.000Z');
const f = SAY_WHAT_FIXTURE;
const empty = { characters: [], props: [], sets: [] };
const plan = derivedCastPlan({ shots: f.shots, subjects: f.subjects, cast: empty, period: f.period, visual: visualPolicy(sayWhat.profile) });
const planned = planScenes({ shots: f.shots, subjects: f.subjects, words: f.words, guide: sayWhat, cast: empty, plan }, [SAY_WHAT_BENCH_DIRECTION]);
const all = new Set(planned.scenes.flatMap((s) => [s.params, s.fallback?.params].flatMap((x) => (x ? spritesOf(RenderStageParams.parse(x)) : []))));
const built = buildScenes({ planned: planned.scenes, has: (path) => all.has(path), anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: sayWhat.pacing.maxStaticHoldMs, motion: 'cartoon' });
const spec = assembleSpec({ scenes: built.final, shots: f.shots, words: f.words, title: f.title, width: 1280, height: 720, titleMs: 1000 }).spec;
const scene = (id: string) => spec.scenes.find((s) => s.id === id)!;
const look = (id: string, guide = sayWhat): LookScene => ({ id, shotKey: id, startMs: scene(id).startMs, endMs: scene(id).endMs, brief: 'the brief', cast: sceneCast(guide, scene(id)) });
const DANCER = 'pose the-dancers-of-strasbourg-1/dancing';
const scored = { styleMatch: 7, legibility: 8, composition: 7, onBrief: 8, physics: 8, issues: [] as string[] };

describe('the judge is told which cast pictures are on screen', () => {
  it('each frame of a scene lists its figures in the pose they hold then, and its objects, left to right', () => {
    expect(sceneCast(sayWhat, scene('SH001'))).toEqual([
      ['pose the-seamstress/dancing', DANCER, 'pose the-dancers-of-strasbourg-2/dancing', 'pose the-dancers-of-strasbourg-3/dancing'],
      ['pose the-seamstress/dancing', DANCER, 'pose the-dancers-of-strasbourg-2/dancing', 'pose the-dancers-of-strasbourg-3/dancing'],
    ]);
    // The physician holds up his paper in the first frame and shrugs in the second: each frame names the pose it shows.
    expect(sceneCast(sayWhat, scene('SH004'))).toEqual([['pose the-physician/holding-paper'], ['pose the-physician/shrugging']]);
    // At the shrine the nearest dancer has reached for the shoes by the second frame (the priest holds them in his pose).
    expect(sceneCast(sayWhat, scene('SH003'))).toEqual([
      ['pose the-shrine-priest/holding-out-shoes', 'pose the-dancers-of-strasbourg-1/worn-out', 'pose the-dancers-of-strasbourg-2/worn-out', 'pose the-dancers-of-strasbourg-3/worn-out'],
      ['pose the-shrine-priest/holding-out-shoes', 'pose the-dancers-of-strasbourg-1/taking-shoes', 'pose the-dancers-of-strasbourg-2/worn-out', 'pose the-dancers-of-strasbourg-3/worn-out'],
    ]);
    // At the scene's start he already holds up his paper: a pose a beat in is the one he comes on in (KI-761), never his
    // base drawing for a few frames first.
    const study = scene('SH004');
    expect(castOnScreen(study, study.startMs)).toEqual(['pose the-physician/holding-paper']);
    // An actor who has not entered yet, or has left, and an object that has not appeared, are not on screen; a set is never listed.
    const late = {
      template: 'stage',
      startMs: 10_000,
      params: {
        set: { background: 'cast/sets/a-square.png', colour: '#ffffff' },
        actors: [
          { id: 'a1', poses: [{ atMs: 0, sprite: 'cast/characters/the-baker/base.png' }, { atMs: 1500, sprite: 'cast/characters/the-baker/point.png' }], x: 0.7, y: 0.95, height: 0.5, enter: { atMs: 1000, from: 'right' }, exit: { atMs: 3000, to: 'right' }, hops: [], talk: [], zIndex: 1 },
          { id: 'a2', poses: [{ atMs: 0, sprite: 'cast/characters/the-miller/base.png' }], x: 0.2, y: 0.95, height: 0.5, enter: { atMs: 0, from: 'left' }, hops: [], talk: [], zIndex: 1 },
        ],
        props: [{ id: 'p1', sprite: 'cast/props/a-loaf.png', height: 0.1, keys: [{ atMs: 2000, x: 0.45, y: 0.8 }], arc: 0, zIndex: 2 }],
        pops: [],
        shapes: [],
        camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' }] },
        effects: [],
      },
    };
    expect(castOnScreen(late, 10_500)).toEqual(['character the-miller']);
    expect(castOnScreen(late, 11_200)).toEqual(['character the-miller', 'character the-baker']);
    expect(castOnScreen(late, 12_500)).toEqual(['character the-miller', 'prop a-loaf', 'pose the-baker/point']);
    expect(castOnScreen(late, 13_500)).toEqual(['character the-miller', 'prop a-loaf']);
    for (const id of ['SH001', 'SH002', 'SH003', 'SH004', 'SH005']) for (const frame of sceneCast(sayWhat, scene(id))!) expect(frame.some((x) => x.startsWith('set '))).toBe(false);
    // The title card has no cast; a scene that is not a stage has none.
    expect(sceneCast(sayWhat, scene('title'))).toBeNull();
    expect(castOnScreen({ template: 'motion', params: {}, startMs: 0 }, 500)).toEqual([]);
  });

  it("the scene's line says it; a scene with no cast, or a judge that is not asked, says nothing", () => {
    const lines = lookPrompt(['SH001', 'SH004'].map((id) => look(id))).split('\n');
    expect(lines[1]).toBe(`- SH001 (shot SH001): the brief | cast on screen, left to right: both frames: pose the-seamstress/dancing, ${DANCER}, pose the-dancers-of-strasbourg-2/dancing, pose the-dancers-of-strasbourg-3/dancing`);
    expect(lines[2]).toBe('- SH004 (shot SH004): the brief | cast on screen, left to right: frame 1: pose the-physician/holding-paper; frame 2: pose the-physician/shrugging');
    expect(lookPrompt([{ id: 'SH001', shotKey: 'SH001', startMs: 0, endMs: 4000, brief: 'the brief', cast: [[], ['prop red-shoes']] }]).split('\n')[1]).toBe('- SH001 (shot SH001): the brief | cast on screen, left to right: frame 1: none; frame 2: prop red-shoes');
    expect(lookPrompt([{ id: 'SH001', shotKey: 'SH001', startMs: 0, endMs: 4000, brief: 'the brief', cast: null }]).split('\n')[1]).toBe('- SH001 (shot SH001): the brief');
  });

  it("History & Economics' judge is asked what it always was: no cast list, no rule, its own schema", () => {
    expect(judgesCast(history)).toBe(false);
    expect(judgesCast(sayWhat)).toBe(true);
    expect(sceneCast(history, scene('SH001'))).toBeNull();
    expect(lookPrompt([look('SH001', history)]).split('\n')[1]).toBe('- SH001 (shot SH001): the brief');
    expect(lookSystemPrompt(history, true)).not.toContain('castDefects');
    expect(lookJudgeSchema(history)).toBe(LookJudgeOutput);
    // Its schema is strict: an answer with the key is not one of its answers.
    expect(LookJudgeOutput.safeParse({ scenes: [{ id: 'SH001', ...scored, castDefects: [] }] }).success).toBe(false);
  });

  it('every other judge is told what a cast defect is and answers it by item', () => {
    const p = lookSystemPrompt(sayWhat, true);
    expect(p).toContain(CAST_DEFECTS_RULE);
    expect(CAST_DEFECTS_RULE).toContain('When one of them has a DRAWING defect of its own, which no staging can fix (two pupils in one eye, a missing or extra eye, arm, leg, hand or finger');
    expect(CAST_DEFECTS_RULE).toContain('"item" copied exactly from the scene\'s list');
    expect(CAST_DEFECTS_RULE).toContain('Never for a set, never for a staging fault');
    // FIX-AT-SOURCE: a thing drawn into a person's picture is that picture's defect, checked and drawn again before the video.
    expect(CAST_DEFECTS_RULE).toContain("Something beside a person that seems to be part of that person's own picture (an aircraft, a vehicle, another figure or a box drawn with them) is a defect of that person's picture too");
    expect(CAST_DEFECTS_RULE).toContain('The picture is checked on its own and drawn again before the video is made');
    expect(CAST_DEFECTS_RULE).not.toContain('for the next render');
    const schema = lookJudgeSchema(sayWhat);
    expect(schema.safeParse({ scenes: [{ id: 'SH001', ...scored, castDefects: [{ item: DANCER, defect: 'two pupils in one eye' }] }] }).success).toBe(true);
    // An answer without the key is still an answer (no defects seen): a judge that leaves it out does not lose its scores.
    expect(schema.safeParse({ scenes: [{ id: 'SH001', ...scored }] }).success).toBe(true);
    expect(schema.safeParse({ scenes: [{ id: 'SH001', ...scored, castDefects: [{ item: DANCER }] }] }).success).toBe(false);
    // The score is what it was: the defect does not change how a scene is scored.
    expect(scoreOf(look('SH001'), { id: 'SH001', ...scored, castDefects: [{ item: DANCER, defect: 'two pupils in one eye' }] }, 6)).toMatchObject({ score: 7, ok: true, issues: [] });
  });
});

describe('a defect the judge names is mapped to a cast item on screen', () => {
  const s = look('SH001');
  const answer = (castDefects: { item: string; defect: string }[], issues: string[] = []) => ({ id: 'SH001', ...scored, issues, castDefects });

  it("by the item's line exactly: the grey-bearded dancer's two pupils are the pose the-dancers-of-strasbourg-1/dancing", () => {
    const found = castDefectsOf(s, answer([{ item: DANCER, defect: 'two pupils in one eye' }]));
    expect(found).toEqual({ defects: [{ scene: 'SH001', kind: 'pose', key: 'the-dancers-of-strasbourg-1/dancing', defect: 'two pupils in one eye' }], notes: [] });
    // FIX-AT-SOURCE: what became of it before the video (the render's fixDrawings), or a bench run's mark.
    const note = (o: Parameters<typeof castDefectNote>[1]) => castDefectNote(found.defects[0]!, o);
    const head = 'SH001: the judge saw a drawing defect in pose the-dancers-of-strasbourg-1/dancing (two pupils in one eye): ';
    expect(note('redrawn')).toBe(`${head}drawn again before the video, told so`);
    expect(note('notInDrawing')).toBe(`${head}the picture checked on its own does not have it (how the scene was staged): not drawn again`);
    expect(note('leftOut')).toBe(`${head}no redraw passed: left out of this render`);
    expect(note('notLibrary')).toBe(`${head}not drawn again (it is not an approved library item)`);
    const silent = 'its picture could not be checked (the AI service did not answer): used as it was';
    expect(note('notChecked')).toBe(`${head}${silent}`);
    expect(note('marked')).toBe(`${head}marked, the next run that uses it draws it again, told so`);
  });

  it('by its key alone, in other letter case or in quotes, or inside a longer phrase; the same defect once', () => {
    for (const item of ['the-dancers-of-strasbourg-1/dancing', '"Pose the-dancers-of-strasbourg-1/dancing"', 'the pose the-dancers-of-strasbourg-1/dancing (second from the left)']) {
      expect(castDefectsOf(s, answer([{ item, defect: 'a sixth finger' }])).defects, item).toEqual([{ scene: 'SH001', kind: 'pose', key: 'the-dancers-of-strasbourg-1/dancing', defect: 'a sixth finger' }]);
    }
    expect(castDefectsOf(s, answer([{ item: DANCER, defect: 'a sixth finger' }, { item: DANCER, defect: 'a sixth finger' }])).defects).toHaveLength(1);
    // A prop and a character map the same way; a pose is never taken for its character.
    const chapel: LookScene = { id: 'SH008', shotKey: 'SH008', startMs: 0, endMs: 3000, brief: '', cast: [['prop pair-of-small-red-shoes'], ['prop pair-of-small-red-shoes']] };
    expect(castDefectsOf(chapel, { id: 'SH008', ...scored, castDefects: [{ item: 'prop pair-of-small-red-shoes', defect: 'three shoes merged into one' }] }).defects).toEqual([{ scene: 'SH008', kind: 'prop', key: 'pair-of-small-red-shoes', defect: 'three shoes merged into one' }]);
    const both: LookScene = { id: 'SH009', shotKey: 'SH009', startMs: 0, endMs: 3000, brief: '', cast: [['character the-physician'], ['pose the-physician/shrugging']] };
    expect(castDefectsOf(both, { id: 'SH009', ...scored, castDefects: [{ item: 'the-physician/shrugging in frame 2', defect: 'a melted hand' }] }).defects).toEqual([{ scene: 'SH009', kind: 'pose', key: 'the-physician/shrugging', defect: 'a melted hand' }]);
    expect(castDefectsOf(both, { id: 'SH009', ...scored, castDefects: [{ item: 'character the-physician', defect: 'a melted hand' }] }).defects).toEqual([{ scene: 'SH009', kind: 'character', key: 'the-physician', defect: 'a melted hand' }]);
    // A pose that is not on screen is not taken for its character (whose redraw would cost every pose), nor a longer key for a shorter one.
    const base: LookScene = { id: 'SH010', shotKey: 'SH010', startMs: 0, endMs: 3000, brief: '', cast: [['character the-physician'], ['character the-physician']] };
    for (const item of ['pose the-physician/holding-paper', 'the-physician-s-apprentice', 'old-the-physician']) {
      const found = castDefectsOf(base, { id: 'SH010', ...scored, castDefects: [{ item, defect: 'a melted hand' }] });
      expect(found.defects, item).toEqual([]);
      expect(found.notes, item).toHaveLength(1);
    }
    expect(castDefectsOf(base, { id: 'SH010', ...scored, castDefects: [{ item: 'the figure the-physician, at the desk', defect: 'a melted hand' }] }).defects).toHaveLength(1);
  });

  it('what cannot be mapped is not marked: it is a note with the item it most likely belongs to', () => {
    // Four figures on screen and a description instead of an item: not reliable, so nothing is marked.
    const vague = castDefectsOf(s, answer([{ item: 'the grey-bearded dancer', defect: 'two pupils in one eye' }]));
    expect(vague.defects).toEqual([]);
    expect(vague.notes).toEqual([`SH001: the judge saw a drawing defect ("two pupils in one eye") in "the grey-bearded dancer", which is no cast picture on screen in this scene (one of: pose the-seamstress/dancing, ${DANCER}, pose the-dancers-of-strasbourg-2/dancing, pose the-dancers-of-strasbourg-3/dancing): nothing was marked`]);
    // One figure on screen: it is most likely that one (still only a note).
    const one: LookScene = { id: 'SH004', shotKey: 'SH004', startMs: 0, endMs: 3000, brief: '', cast: [['pose the-physician/holding-paper'], ['pose the-physician/holding-paper']] };
    expect(castDefectsOf(one, { id: 'SH004', ...scored, castDefects: [{ item: 'the old man', defect: 'an extra thumb' }] }).notes).toEqual(['SH004: the judge saw a drawing defect ("an extra thumb") in "the old man", which is no cast picture on screen in this scene (most likely pose the-physician/holding-paper): nothing was marked']);
    // An item of another scene is not on screen here.
    expect(castDefectsOf(one, { id: 'SH004', ...scored, castDefects: [{ item: DANCER, defect: 'two pupils' }] }).defects).toEqual([]);
  });

  it('a defect told only as an issue is noted with its most likely item, never marked', () => {
    const one: LookScene = { id: 'SH004', shotKey: 'SH004', startMs: 0, endMs: 3000, brief: '', cast: [['pose the-physician/holding-paper'], ['pose the-physician/holding-paper']] };
    const told = castDefectsOf(one, { id: 'SH004', ...scored, issues: ['the physician has two pupils in his left eye', 'move him left of the desk'] });
    expect(told.defects).toEqual([]);
    expect(told.notes).toEqual(['SH004: an issue reads like a drawing defect of a cast picture ("the physician has two pupils in his left eye") (most likely pose the-physician/holding-paper): the judge named no cast item, so nothing was marked']);
    // A staging issue is not one; nor is anything when the judge did name its items.
    expect(castDefectsOf(one, { id: 'SH004', ...scored, issues: ['the two figures overlap: spread them apart', 'the paper is cut off at the frame edge'] }).notes).toEqual([]);
    expect(castDefectsOf(one, { id: 'SH004', ...scored, issues: ['the physician has two pupils in his left eye'], castDefects: [{ item: 'pose the-physician/holding-paper', defect: 'two pupils in the left eye' }] }).notes).toEqual([]);
    // No answer, no defects.
    expect(castDefectsOf(one, undefined)).toEqual({ defects: [], notes: [] });
  });

  it("a new story's item named without the story's tag is the item on screen, where exactly one is named so (KI-907)", () => {
    // The judge is shown the story's own keys ("pose the-judge-sab12cd/point") and often answers without the tag.
    const court: LookScene = { id: 'SH020', shotKey: 'SH020', startMs: 0, endMs: 3000, brief: '', cast: [['character the-judge-sab12cd', 'prop gavel-sab12cd'], ['pose the-judge-sab12cd/point', 'prop gavel-sab12cd']] };
    const seen = (item: string) => castDefectsOf(court, { id: 'SH020', ...scored, castDefects: [{ item, defect: 'a sixth finger' }] });
    for (const item of ['pose the-judge/point', 'the-judge/point', 'the pointing pose (the-judge/point) in frame 2']) {
      expect(seen(item), item).toEqual({ defects: [{ scene: 'SH020', kind: 'pose', key: 'the-judge-sab12cd/point', defect: 'a sixth finger' }], notes: [] });
    }
    expect(seen('character the-judge').defects).toEqual([{ scene: 'SH020', kind: 'character', key: 'the-judge-sab12cd', defect: 'a sixth finger' }]);
    expect(seen('prop gavel').defects).toEqual([{ scene: 'SH020', kind: 'prop', key: 'gavel-sab12cd', defect: 'a sixth finger' }]);
    // Named with the tag, it is found as it always was.
    expect(seen('pose the-judge-sab12cd/point').defects).toEqual([{ scene: 'SH020', kind: 'pose', key: 'the-judge-sab12cd/point', defect: 'a sixth finger' }]);
    // A pose that is not on screen is still never taken for its person, nor a longer key for a shorter one.
    for (const item of ['pose the-judge/sitting', 'the-judge-s-clerk', 'the old man']) {
      expect(seen(item).defects, item).toEqual([]);
      expect(seen(item).notes, item).toHaveLength(1);
    }
  });

  it('two items on screen that are the same without their tags: nothing is marked, and the note is as it was (KI-907)', () => {
    const two: LookScene = { id: 'SH021', shotKey: 'SH021', startMs: 0, endMs: 3000, brief: '', cast: [['character the-judge-sab12cd', 'character the-judge-s9f8e7d'], ['character the-judge-sab12cd', 'character the-judge-s9f8e7d']] };
    const found = castDefectsOf(two, { id: 'SH021', ...scored, castDefects: [{ item: 'character the-judge', defect: 'two pupils in one eye' }] });
    expect(found.defects).toEqual([]);
    expect(found.notes).toEqual(['SH021: the judge saw a drawing defect ("two pupils in one eye") in "character the-judge", which is no cast picture on screen in this scene (one of: character the-judge-sab12cd, character the-judge-s9f8e7d): nothing was marked']);
    // Named in full, each is still its own.
    expect(castDefectsOf(two, { id: 'SH021', ...scored, castDefects: [{ item: 'character the-judge-s9f8e7d', defect: 'two pupils in one eye' }] }).defects).toEqual([{ scene: 'SH021', kind: 'character', key: 'the-judge-s9f8e7d', defect: 'two pupils in one eye' }]);
    // Words that name two different items of the scene without their tags name neither.
    const both: LookScene = { id: 'SH022', shotKey: 'SH022', startMs: 0, endMs: 3000, brief: '', cast: [['character the-judge-sab12cd', 'character the-clerk-sab12cd'], ['character the-judge-sab12cd', 'character the-clerk-sab12cd']] };
    const vague = castDefectsOf(both, { id: 'SH022', ...scored, castDefects: [{ item: 'the-judge or the-clerk', defect: 'a melted hand' }] });
    expect(vague.defects).toEqual([]);
    expect(vague.notes).toHaveLength(1);
  });
});

describe("KI-982 (LOOK-4): a new story's judge is told what is heard and what must be shown", () => {
  const shot = f.shots[0]!;
  const must = (...details: string[]) => ({
    ...shot,
    spec: {
      ...shot.spec,
      mustShow: details.map((detail) => ({ detail, claimKeys: [], origin: 'STORYBOARD' as const })),
    },
  });
  const line = (o: Partial<LookScene>) => lookPrompt(
    [{ id: 'SH001', shotKey: 'SH001', startMs: 0, endMs: 1000, brief: 'the brief', ...o }]
  ).split('\n')[1]!;

  it('its must-shows and the words heard over it; nothing for any other story, channel or a scene of no shot', () => {
    const told = heardAndShown(sayWhat, must('the bell', ' ', 'the red shoes'), f.words, true);
    expect(told.must).toEqual(['the bell', 'the red shoes']);
    expect(told.heard!.split(' ').length).toBeGreaterThan(3);
    expect(heardAndShown(sayWhat, must('the bell'), f.words, false)).toEqual({});
    expect(heardAndShown(history, must('the bell'), f.words, true)).toEqual({});
    expect(heardAndShown(sayWhat, undefined, f.words, true)).toEqual({});
    expect(heardAndShown(sayWhat, { ...must(), startMs: 900_000, endMs: 901_000 }, f.words, true)).toEqual({});
  });

  it('said before the description, each cut to its most: a long description no longer hides what must be shown', () => {
    expect(line({ must: ['the bell'], heard: 'Nobody bought' })).toBe(
      '- SH001 (shot SH001): must show: the bell | heard: "Nobody bought" | the brief'
    );
    expect(line({ must: ['m'.repeat(200)], heard: 'h'.repeat(400), brief: 'd'.repeat(600) })).toBe(
      `- SH001 (shot SH001): must show: ${'m'.repeat(160)} | heard: "${'h'.repeat(300)}" | ${'d'.repeat(400)}`
    );
    // A part that is not given leaves no label: the line is what it was.
    expect(line({})).toBe('- SH001 (shot SH001): the brief');
    expect(line({ must: [], heard: '' })).toBe('- SH001 (shot SH001): the brief');
    expect(line({ heard: 'Nobody bought' })).toBe('- SH001 (shot SH001): heard: "Nobody bought" | the brief');
  });

  it('the rubric says once how to weigh them; every other judge is asked what it was', () => {
    const [was, now] = [lookSystemPrompt(sayWhat, true), lookSystemPrompt(sayWhat, true, true)];
    expect(now.split(HEARD_LOOK_RULE).length - 1).toBe(1);
    expect(now.replace(` ${HEARD_LOOK_RULE}`, '')).toBe(was);
    expect(lookSystemPrompt(sayWhat, true, false)).toBe(was);
    expect(lookSystemPrompt(history, true, true)).toBe(lookSystemPrompt(history, true));
    // Its calls are filed under their own version, so its scores are not taken for those of story 1's renders.
    expect(lookPromptVersion(sayWhat, true)).toBe(`${LOOK_PROMPT_VERSION}+heard-1`);
    for (const [guide, isNew] of [[sayWhat, false], [history, true], [history, false]] as const) {
      expect(lookPromptVersion(guide, isNew)).toBe(LOOK_PROMPT_VERSION);
    }
  });
});
