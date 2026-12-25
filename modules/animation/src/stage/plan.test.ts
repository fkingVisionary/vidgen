import { CAST_SET_PAINT_SIZE, CAST_SPRITE_SIZE, ChannelProfile, ChannelStyleGuideContent, DEFAULT_PACING_RULES, NewChannelGuideContent, RENDER_LIMITS, RenderSpec, historyEconomicsGuide, roundUsd, stageIssues, type RenderStageParams, type ShotSpec, type StageProp, type StageShape } from '@docengine/core';
import { ALL_MOCK, ANTHROPIC_RATES, createProviders, runwarePriceUsd } from '@docengine/providers';
import { longestStillMs } from '@docengine/render';
import { subject } from '@docengine/storyboard/testing';
import { describe, expect, it } from 'vitest';
import { SET_REFERENCES, SPRITE_REFERENCES, aiCallUsd, choreographyOutputTokens, estimateRender, expectedNeeds, unpricedImageModel } from './estimate.ts';
import { CHOREOGRAPHY_SHOTS_PER_CALL, callGroups, type RenderInputs } from './inputs.ts';
import { directReviewCalls } from './direct-review.ts';
import { FIX_RESERVE_USD, SOUND_RESERVE_USD, fixReserveUsd, heldForSounds, narrationArgs, roomFor, runStep, runSteps, soundReserveUsd, withinCeiling, type SpendUse } from './job.ts';
import { ensureMotion, finalizeStage, withoutMissing } from './motion.ts';
import { DRAMATIC_LOOK_PROFILE_V1 } from '../../../../test/fixtures/say-what-profile.ts';
import { visualPolicy } from '../visual-policy.ts';
import { sayWhatGuide } from '@docengine/channel';
import { checkCastPlan, derivedCastPlan } from './direction.ts';
import { BUBBLE_OPEN_MS, DOCUMENT_PROP, ILLUSTRATION_LABEL, PRESENTER_NEVER_PAINTED, bubbleContents, checkNewCast, choreographed, figureValue, guideOf, mappedScene, planScenes, routeOf, setNeedOf, setNeedOfRow, simpleStaging, stageFromChoreography, storyCast } from './plan.ts';
import { choreographyPrompt, choreographySystemPrompt } from './prompts.ts';
import { SceneOutput, type ChoreographyOutput } from './schemas.ts';
import { TITLE_CARD_MS, assembleSpec, tileShots } from './spec.ts';
import { ownNeed, ownPlan, storyTag } from './story-keys.ts';
import { spritePath, type CastIndex, type PlanContext, type ShotInput, type StageWord } from './types.ts';

/**
 * The animated render's pure planning: word ids resolved to times, the
 * rules code enforces on the choreography (known cast, real people as
 * labelled generic figures, fiction apart from real people, ABSENCE shots
 * empty, no text in sprites), the simple staging it falls back to, the
 * mapped templates, the R6 motion fix and the render spec on the clock.
 */

const guide = historyEconomicsGuide('2026-12-01T00:00:00.000Z');

function spec(o: Partial<ShotSpec> = {}): ShotSpec {
  return {
    purpose: 'Shows the trade (test).',
    description: 'Traders haggle over a bulb in a tavern (test).',
    composition: 'Wide (test).',
    shotType: 'WIDE',
    camera: { angle: 'eye level', lens: null },
    movement: { motion: 'PUSH_IN', intensity: 'LOW', note: '' },
    environment: { subjectKey: null, description: 'A smoky Dutch tavern with wooden tables' },
    objects: [],
    lighting: 'Candle light (test).',
    mood: 'Feverish (test).',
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
    ...o,
  };
}

const detail = (o: Partial<ShotInput['subjects'][number]['detail']> = {}) => ({ role: 'PRIMARY' as const, action: 'haggles', interactions: [], likeness: 'PERIOD_GENERIC' as const, speaks: null, ...o });

/** Ten words, 400 ms each from 1 s: w0 at 1000–1400 … w9 at 4600–5000. */
const words: StageWord[] = Array.from({ length: 10 }, (_, i) => ({ id: `w${i}`, text: `word${i}`, startMs: 1000 + i * 400, endMs: 1000 + i * 400 + 350 }));

function shot(o: Partial<ShotInput> = {}): ShotInput {
  return { key: 'SH001', sectionKey: 'SC01', startMs: 1000, endMs: 5000, treatment: 'CINEMATIC_RECONSTRUCTION', infoClass: 'RECONSTRUCTION', spec: spec(), subjects: [], beatFunctions: [], beatTitle: 'The tavern (test)', sourcedImage: null, ...o };
}

const PIETER = subject('CS01', { name: 'Pieter Graanhout', kind: 'CHARACTER', castKind: 'FICTIONAL_COMPOSITE', basis: 'FICTION', clothing: 'brown coat, tall black hat' });
const CATS = subject('CS02', { name: 'Jacob Cats', kind: 'CHARACTER', castKind: 'REAL_PERSON', basis: 'DOCUMENTED', era: 'the 1630s', clothing: 'black coat and a white ruff collar', approximateAge: 'a man of about fifty' });

const cast: CastIndex = {
  characters: [
    { key: 'pieter-graanhout', name: 'Pieter Graanhout', description: 'a plump trader', basis: 'FICTION', nameLabel: false, poses: ['point', 'shocked'] },
    { key: 'jacob-cats', name: 'Jacob Cats', description: 'a generic Dutch gentleman', basis: 'REAL_LABELLED', nameLabel: true, poses: [] },
    { key: 'merchant', name: 'A merchant', description: 'a generic merchant', basis: 'GENERIC', nameLabel: false, poses: [] },
  ],
  props: [{ key: 'tulip-bulb', name: 'Tulip bulb', description: 'a brown tulip bulb' }],
  sets: [{ key: 'tavern', name: 'Tavern', description: 'a tavern interior' }],
};

const ctx = (o: Partial<PlanContext> = {}): PlanContext => ({ shots: [shot()], subjects: [PIETER, CATS], words, guide, cast, ...o });
const empty = { characters: [], poses: [], props: [], sets: [] };

function scene(o: Partial<SceneOutput> = {}): SceneOutput {
  return {
    shotKey: 'SH001',
    set: 'tavern',
    colour: null,
    actors: [
      {
        id: 'pieter',
        character: 'pieter-graanhout',
        subjectKey: 'CS01',
        x: 0.3,
        height: 0.6,
        flip: false,
        enter: { at: 'w0', from: 'left' },
        exit: null,
        poses: [{ at: 'w3', pose: 'point' }, { at: 'w7', pose: 'shocked' }],
        talk: [{ from: 'w1', to: 'w4' }],
        hops: ['w6'],
        sizeGag: false,
      },
    ],
    props: [{ id: 'bulb', prop: 'tulip-bulb', height: 0.12, keys: [{ at: 'w2', x: 0.5, y: -0.2, rotation: 0 }, { at: 'w5', x: 0.55, y: 0.6, rotation: 180 }], arc: 80, landing: 'bounce', placement: 'moves' }],
    pops: [{ at: 'w5', until: 'w8', text: '!', x: 0.6, y: 0.3, size: 140, colour: null, rotation: -8 }],
    shapes: [],
    camera: [{ at: 'w7', zoom: 1.25, x: 0.05, y: 0, ease: 'snap' }],
    ...o,
  };
}

const staged = (r: ReturnType<typeof stageFromChoreography>) => {
  if (!r.ok) throw new Error(`not staged: ${r.reasons.join('; ')}`);
  return r;
};

describe('the choreography → a stage scene', () => {
  it('reads a hop given as { at } like one given as a word id (KI-599)', () => {
    const base = scene();
    const asObject = scene({ actors: [{ ...base.actors[0]!, hops: [{ at: 'w6' }] }] });
    expect(SceneOutput.safeParse(asObject).success).toBe(true);
    const r = staged(stageFromChoreography(asObject, shot(), ctx(), checkNewCast(empty, ctx(), [])));
    expect(r.params.actors[0]!.hops).toEqual([2400]);
  });

  it('resolves word ids to ms from the scene start, never seconds from the model', () => {
    const r = staged(stageFromChoreography(scene(), shot(), ctx(), checkNewCast(empty, ctx(), [])));
    const actor = r.params.actors[0]!;
    // w3 is heard 1000 + 3·400 = 2200 ms on the clock: 1200 ms into a shot that starts at 1000.
    expect(actor.poses.map((p) => [p.atMs, p.sprite])).toEqual([
      [0, spritePath.base('pieter-graanhout')],
      [1200, spritePath.pose('pieter-graanhout', 'point')],
      [2800, spritePath.pose('pieter-graanhout', 'shocked')],
    ]);
    expect(actor.talk).toEqual([[400, 1950]]);
    expect(actor.hops).toEqual([2400]);
    expect(r.params.props[0]!.keys.map((k) => k.atMs)).toEqual([800, 2000]);
    expect(r.params.pops[0]).toMatchObject({ atMs: 2000, untilMs: 3550, colour: '#ffd447' });
    expect(r.params.camera.keys).toEqual([{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' }, { atMs: 2800, zoom: 1.25, x: 0.05, y: 0, ease: 'snap' }]);
    expect(r.params.set.background).toBe(spritePath.set('tavern'));
    expect(stageIssues(r.params, 4000)).toEqual([]);
    expect(r.needs).toEqual([]);
  });

  it('drops what references an unknown character, pose, prop or word, and notes it', () => {
    const s = scene({
      set: 'nowhere',
      actors: [
        { ...scene().actors[0]!, poses: [{ at: 'w3', pose: 'cartwheel' }, { at: 'w99', pose: 'point' }] },
        { ...scene().actors[0]!, id: 'ghost', character: 'nobody', subjectKey: null },
      ],
      props: [{ ...scene().props[0]!, prop: 'golden-goose' }],
    });
    const r = staged(stageFromChoreography(s, shot(), ctx(), checkNewCast(empty, ctx(), [])));
    expect(r.params.actors).toHaveLength(1);
    expect(r.params.actors[0]!.poses).toHaveLength(1);
    expect(r.params.props).toHaveLength(0);
    expect(r.params.set.background).toBeUndefined();
    expect(r.notes.join('\n')).toMatch(/"nobody"/);
    expect(r.notes.join('\n')).toMatch(/"cartwheel"/);
    expect(r.notes.join('\n')).toMatch(/"w99"/);
    expect(r.notes.join('\n')).toMatch(/"golden-goose"/);
  });

  it('shows a real person only as a labelled generic figure, and refuses a likeness', () => {
    const real = { ...scene().actors[0]!, id: 'cats', character: 'jacob-cats', subjectKey: 'CS02', x: 0.75 };
    const r = staged(stageFromChoreography(scene({ actors: [real] }), shot(), ctx(), checkNewCast(empty, ctx(), [])));
    expect(r.params.actors[0]!.label).toBe('Jacob Cats');
    // A generic merchant cast as the real person is refused.
    const wrong = staged(stageFromChoreography(scene({ actors: [{ ...real, character: 'merchant' }] }), shot(), ctx(), checkNewCast(empty, ctx(), [])));
    // Only the guide (the FICTION character) stands in when the real person's figure is refused.
    expect(wrong.params.actors.map((x) => x.id)).toEqual(['guide']);
    expect(wrong.notes.join('\n')).toMatch(/real person/);
    // Requests: a non-labelled character for a real person, and a generic figure that names him, are refused.
    const notes: string[] = [];
    const req = checkNewCast(
      {
        ...empty,
        characters: [
          { key: 'cats-likeness', name: 'Jacob Cats', description: 'Jacob Cats as in his portrait', role: 'poet', basis: 'RECONSTRUCTION', genericFigure: null, subjectKey: 'CS02', costume: 'a black coat', features: 'a beard' },
          { key: 'cats-named', name: 'Jacob Cats', description: 'a gentleman', role: 'poet', basis: 'REAL_LABELLED', genericFigure: 'Jacob Cats in a ruff', subjectKey: 'CS02', costume: 'a black coat', features: 'a beard' },
          { key: 'cats-generic', name: 'Jacob Cats', description: 'a gentleman', role: 'poet', basis: 'REAL_LABELLED', genericFigure: 'a 17th-century Dutch gentleman in a black coat', subjectKey: 'CS02', costume: 'a black coat, white ruff, black hat', features: 'a grey beard' },
        ],
      },
      ctx({ cast: { ...cast, characters: [] } }),
      notes,
    );
    expect([...req.characters.keys()]).toEqual(['cats-generic']);
    expect(notes).toHaveLength(2);
  });

  it('drops blank cards and empty bubbles, keeps small accents and a bubble with a pop in it', () => {
    const shape = (id: string, kind: 'rect' | 'bubble' | 'line', x: number, y: number, w: number, h: number) => ({ id, kind, x, y, w, h, fill: null, at: null, until: null });
    const r = staged(
      stageFromChoreography(
        scene({ shapes: [shape('card', 'rect', 0.5, 0.6, 0.6, 0.5), shape('plank', 'rect', 0.5, 0.8, 0.3, 0.04), shape('empty', 'bubble', 0.3, 0.3, 0.2, 0.2), shape('said', 'bubble', 0.6, 0.3, 0.25, 0.25), shape('arrow', 'line', 0.5, 0.5, 0.4, 0.01)] }),
        shot(),
        ctx(),
        checkNewCast(empty, ctx(), []),
      ),
    );
    expect(r.params.shapes.map((x) => x.id)).toEqual(['s2', 's4', 's5']);
    expect(r.notes.join('\n')).toMatch(/blank card/);
    expect(r.notes.join('\n')).toMatch(/an empty bubble/);
  });

  it('shows what a bubble holds only once the bubble has opened, and keeps a bubble that still holds it (CUT-4)', () => {
    // The bubble opens on w2 and is to go on w5; the bulb is put in it on the same word and stays there.
    const r = staged(
      stageFromChoreography(
        scene({
          shapes: [{ id: 'think', kind: 'bubble', x: 0.6, y: 0.3, w: 0.25, h: 0.25, fill: null, at: 'w2', until: 'w5' }],
          props: [{ id: 'bulb', prop: 'tulip-bulb', height: 0.1, keys: [{ at: 'w2', x: 0.6, y: 0.3, rotation: 0 }], arc: 0, landing: 'none', placement: 'moves' }],
        }),
        shot(),
        ctx(),
        checkNewCast(empty, ctx(), []),
      ),
    );
    const bubble = r.params.shapes.find((x) => x.kind === 'bubble')!;
    const bulb = r.params.props[0]!;
    expect(bulb.keys[0]!.atMs).toBe(bubble.atMs + BUBBLE_OPEN_MS);
    expect(bubble.untilMs).toBeUndefined();
    expect(r.notes.join('\n')).toMatch(/appears at \d+ ms \(was \d+ ms\): once its bubble "s1" has opened/);
    expect(r.notes.join('\n')).toMatch(/shape "s1" stays to the scene's end/);
  });

  it('bubble contents: moves a thing in an opening bubble later with all its keys, never past the end; leaves the rest alone', () => {
    const bubble = (o: Partial<StageShape> = {}): StageShape => ({ id: 's1', kind: 'bubble', x: 0.7, y: 0.25, w: 0.2, h: 0.2, atMs: 600, rotationKeys: [], zIndex: 5, ...o });
    const prop = (id: string, keys: [number, number, number][]): StageProp => ({ id, sprite: spritePath.prop('tulip-bulb'), height: 0.1, keys: keys.map(([atMs, x, y]) => ({ atMs, x, y })), arc: 0, zIndex: 30 });
    const notes: string[] = [];
    const r = bubbleContents(
      [bubble()],
      [
        prop('in', [[600, 0.7, 0.25], [900, 0.72, 0.26]]),
        prop('out', [[600, 0.3, 0.6]]),
        prop('after', [[1500, 0.7, 0.25]]),
      ],
      3000,
      notes,
    );
    expect(r.props.map((p) => p.keys.map((k) => k.atMs))).toEqual([[1000, 1300], [600], [1500]]);
    expect(notes).toEqual(['prop "in" appears at 1000 ms (was 600 ms): once its bubble "s1" has opened']);
    // A bubble there from the cut is drawn whole at once: nothing to wait for.
    const atCut: string[] = [];
    expect(bubbleContents([bubble({ atMs: 0 })], [prop('in', [[0, 0.7, 0.25]])], 3000, atCut).props[0]!.keys[0]!.atMs).toBe(0);
    expect(atCut).toEqual([]);
    // Near the scene's end the keys stop at the end and collapse into one.
    const late = bubbleContents([bubble({ atMs: 2800 })], [prop('in', [[2800, 0.7, 0.25], [2900, 0.71, 0.25], [2950, 0.72, 0.25]])], 3000, []);
    expect(late.props[0]!.keys.map((k) => k.atMs)).toEqual([3000]);
    // A bubble that ends while holding nothing keeps its end; with no bubble nothing changes.
    expect(bubbleContents([bubble({ untilMs: 2000 })], [prop('out', [[600, 0.3, 0.6]])], 3000, []).shapes[0]!.untilMs).toBe(2000);
    const none: string[] = [];
    expect(bubbleContents([], [prop('in', [[600, 0.7, 0.25]])], 3000, none).props[0]!.keys[0]!.atMs).toBe(600);
    expect(none).toEqual([]);
  });

  it('puts the guide on stage when the choreography left nobody there', () => {
    const r = staged(stageFromChoreography(scene({ actors: [] }), shot(), ctx(), checkNewCast(empty, ctx(), [])));
    expect(r.params.actors.map((x) => x.id)).toEqual(['guide']);
    expect(r.params.actors[0]!.poses[0]!.sprite).toBe('cast/characters/pieter-graanhout/base.png');
    expect(r.notes.join('\n')).toMatch(/guide "pieter-graanhout" stands in/);
  });

  it('keeps fiction away from real people and silent beside them', () => {
    const real = { ...scene().actors[0]!, id: 'cats', character: 'jacob-cats', subjectKey: 'CS02', x: 0.4, talk: [] };
    const r = staged(stageFromChoreography(scene({ actors: [scene().actors[0]!, real] }), shot(), ctx(), checkNewCast(empty, ctx(), [])));
    const [fiction, person] = r.params.actors;
    expect(Math.abs(fiction!.x - person!.x)).toBeGreaterThanOrEqual(0.3);
    expect(fiction!.talk).toEqual([]);
    expect(r.notes.join('\n')).toMatch(/fiction/);
  });

  it('empties an ABSENCE shot of the people of the record; the guide may stand in', () => {
    const absent = shot({ spec: spec({ uncertaintyDevice: 'ABSENCE' }) });
    const real = { ...scene().actors[0]!, id: 'cats', character: 'jacob-cats', subjectKey: 'CS02', x: 0.3 };
    const r = staged(stageFromChoreography(scene({ actors: [scene().actors[0]!, real] }), absent, ctx({ shots: [absent] }), checkNewCast(empty, ctx(), [])));
    expect(r.params.actors).toHaveLength(1);
    expect(r.params.actors[0]!.label).toBeUndefined();
    expect(r.notes.join('\n')).toMatch(/ABSENCE shot: 1 actor\(s\) of the record removed/);
    expect(r.params.props).toHaveLength(1);
    // The simple staging of a shot without people is never bare: a pan across the set and question-mark pops.
    const simple = simpleStaging(absent, ctx()).params;
    expect(simple.actors).toEqual([]);
    expect(simple.pops.map((p) => p.text)).toContain('?');
    expect(simple.camera.keys).toHaveLength(2);
    expect(simple.camera.keys[0]!.x).not.toBe(simple.camera.keys[1]!.x);
  });

  it('stages a legend as a scene, never as a text card; no words are drawn on the picture by default', () => {
    const legend = shot({ treatment: 'TEXT_ON_SCREEN', spec: spec({ uncertaintyDevice: 'LABELLED_LEGEND', description: 'The legend of the sailor who ate a bulb (test).' }) });
    expect(routeOf('TEXT_ON_SCREEN')).toBe('stage');
    expect(choreographed(legend)).toBe(true);
    const plan = planScenes(ctx({ shots: [legend] }), []);
    expect(plan.scenes[0]!.template).toBe('stage');
    const p = plan.scenes[0]!.params as RenderStageParams;
    expect(p.pops).toEqual([]);
    expect(p.shapes).toEqual([]);
    expect(p.props.map((x) => x.sprite)).not.toContain(spritePath.prop(DOCUMENT_PROP.key));
    // A channel that wants words on the picture keeps its pops.
    const wordy = planScenes(ctx({ shots: [legend], guide: { ...ctx().guide, pacing: { ...ctx().guide.pacing, onScreenText: 'words' } } }), []);
    expect((wordy.scenes[0]!.params as RenderStageParams).pops.map((x) => x.text)).toContain('THE LEGEND SAYS…');
    // A chapter opener may still be a card.
    const opener = { ...legend, opener: true, spec: spec() };
    expect(planScenes(ctx({ shots: [opener] }), []).scenes[0]!.template).toBe('motion');
  });

  it('tints a night shot instead of painting it dark', () => {
    const night = shot({ spec: spec({ lighting: 'moonlit night over the canal' }) });
    const p = simpleStaging(night, ctx()).params;
    expect(p.set.tint).toMatchObject({ colour: expect.stringMatching(/^#/) });
    expect(simpleStaging(shot({ spec: spec({ lighting: 'flat daylight' }) }), ctx()).params.set.tint).toBeUndefined();
    // The same place by night is the same set as by day.
    const day = simpleStaging(shot({ spec: spec({ environment: { subjectKey: null, description: 'A quiet canal' } }) }), ctx()).needs[0]!;
    const atNight = simpleStaging(shot({ spec: spec({ environment: { subjectKey: null, description: 'A quiet canal at night' } }) }), ctx()).needs[0]!;
    expect(atNight.key).toBe(day.key);
  });

  it('splits a group request into single people, and plays the group with them', () => {
    const notes: string[] = [];
    const req = checkNewCast(
      { ...empty, characters: [{ key: 'the-florists', name: 'The florists of the tavern colleges', description: 'merchants in black', role: 'traders', basis: 'GENERIC', genericFigure: null, subjectKey: null, costume: 'black coats, white collars, black hats', features: 'pipes' }] },
      ctx(),
      notes,
    );
    expect([...req.characters.keys()]).toEqual(['the-florists-1', 'the-florists-2', 'the-florists-3']);
    expect(req.characters.get('the-florists-1')!.spec).toMatchObject({ name: 'Florist 1', costume: 'black coats, white collars, black hats' });
    expect(notes.join('\n')).toMatch(/group/);
    const group = { ...scene().actors[0]!, id: 'crowd', character: 'the-florists', subjectKey: null, x: 0.5 };
    const r = staged(stageFromChoreography(scene({ actors: [group] }), shot(), ctx(), req));
    expect(r.params.actors.map((a) => a.poses[0]!.sprite)).toEqual(['the-florists-1', 'the-florists-2', 'the-florists-3'].map((k) => spritePath.base(k)));
  });

  it('with a cast plan, refuses new characters, props and sets the plan does not name', () => {
    const plan = { source: 'ai' as const, period: '1630s', characters: [], props: [], sets: [{ key: 'tavern', name: 'Tavern', description: 'a tavern', reuse: true, shots: ['SH001'] }], notes: [] };
    const notes: string[] = [];
    const req = checkNewCast({ ...empty, characters: [{ key: 'stranger', name: 'A stranger', description: 'a man', role: 'x', basis: 'GENERIC', genericFigure: null, subjectKey: null, costume: 'a coat', features: 'a hat' }], props: [{ key: 'coin', name: 'Coin', description: 'a coin' }] }, ctx({ plan }), notes);
    expect(req.characters.size).toBe(0);
    expect(req.props.size).toBe(0);
    expect(notes.join('\n')).toMatch(/not in the art director's cast plan/);
  });

  it('refuses cast requests that would put text into a sprite', () => {
    const notes: string[] = [];
    const req = checkNewCast({ ...empty, props: [{ key: 'price-board', name: 'Price board', description: 'a board with prices written on it' }, { key: 'coin-purse', name: 'Coin purse', description: 'a leather purse full of coins' }], sets: [{ key: 'market', name: 'Market', description: 'a market with a sign reading "Bulbs"' }] }, ctx(), notes);
    expect([...req.props.keys()]).toEqual(['coin-purse']);
    expect(req.sets.size).toBe(0);
    expect(notes).toHaveLength(2);
  });

  it('falls back to the simple staging when the choreography is invalid or missing', () => {
    const plan = planScenes(ctx({ shots: [shot(), shot({ key: 'SH002', startMs: 5000, endMs: 9000 })] }), [{ scenes: [scene({ set: null, actors: [], props: [], pops: [], shapes: [], camera: [] })], newCast: empty }]);
    expect(plan.scenes.map((s) => s.source)).toEqual(['fallback', 'fallback']);
    expect(plan.scenes[0]!.fallbackReasons).toEqual(['nothing of the choreography could be staged']);
    expect(plan.scenes[1]!.fallbackReasons).toEqual(['the choreographer gave no scene for it']);
  });

  it('stages the simple scene from the shot: its set, its characters acting out the narration, a camera push', () => {
    const s = shot({ subjects: [{ subjectKey: 'CS01', detail: detail() }, { subjectKey: 'CS02', detail: detail({ role: 'SECONDARY' }) }] });
    const { params, needs } = simpleStaging(s, ctx({ cast: { characters: [], props: [], sets: [] } }));
    expect(params.actors.map((a) => [a.poses[0]!.sprite, a.label ?? null])).toEqual([
      [spritePath.base('pieter-graanhout'), null],
      [spritePath.base('jacob-cats'), 'Jacob Cats'],
    ]);
    // Fiction beside a real person does not act out words, and stands apart.
    expect(params.actors[0]!.talk).toEqual([]);
    expect(Math.abs(params.actors[0]!.x - params.actors[1]!.x)).toBeGreaterThanOrEqual(0.3);
    expect(params.camera.keys.at(-1)).toMatchObject({ atMs: 4000, zoom: 1.08, ease: 'smooth' });
    expect(needs.map((n) => [n.kind, n.key])).toEqual([
      ['set', expect.stringMatching(/^set-/)],
      ['character', 'pieter-graanhout'],
      ['character', 'jacob-cats'],
    ]);
    const real = needs.find((n) => n.key === 'jacob-cats');
    expect(real).toMatchObject({ spec: { basis: 'REAL_LABELLED', genericFigure: expect.not.stringMatching(/jacob|cats/i) } });
    expect(stageIssues(params, 4000)).toEqual([]);
    expect(longestStillMs(params, 4000)).toBe(0);
  });

  it('labels an unsourced document shot "Illustration" and adds no loose sheet (a held paper is a pose)', () => {
    const doc = shot({ treatment: 'DOCUMENT_ANIMATION' });
    expect(choreographed(doc)).toBe(true);
    const r = staged(stageFromChoreography(scene({ props: [] }), doc, ctx({ shots: [doc] }), checkNewCast(empty, ctx(), [])));
    expect(r.params.label).toBe(ILLUSTRATION_LABEL);
    expect(r.params.props.map((x) => x.sprite)).not.toContain(spritePath.prop(DOCUMENT_PROP.key));
    expect(r.needs.map((n) => n.key)).not.toContain(DOCUMENT_PROP.key);
    // A sourced image: the document template, not a stage.
    const sourced = shot({ treatment: 'ARCHIVAL_IMAGE', sourcedImage: 'sourced/abc.png' });
    expect(choreographed(sourced)).toBe(false);
    expect(mappedScene(sourced, words, 'document')).toMatchObject({ template: 'document', params: { image: 'sourced/abc.png' } });
  });
});

describe('KI-978: a place planned as one wide view is asked for so everywhere', () => {
  const set = { key: 'lobby', name: 'Lobby', description: 'a marble lobby with two desks', reuse: false, shots: ['SH001'] };
  const plan = (o: Partial<typeof set> & { view?: 'WIDE' } = {}) => ({ ...derivedCastPlan({ shots: [shot()], subjects: [], cast, period: 'p' }), characters: [], props: [], sets: [{ ...set, ...o }] });
  const wide = plan({ view: 'WIDE' });
  const row = { key: 'lobby', name: 'Lobby', description: 'a marble lobby with two desks' };

  it('from the plan to the painter: the shot that plays in it, and the planned set', () => {
    expect(setNeedOf(shot(), wide).spec).toEqual({ ...row, view: 'WIDE' });
    expect(checkNewCast(empty, { subjects: [], cast, plan: wide }, []).sets.get('lobby')!.spec).toEqual({ ...row, view: 'WIDE' });
    // Under a story's own keys (KI-895) it is still wide.
    const keys = { tag: storyTag('a-story'), guarded: true };
    expect(ownNeed(keys, setNeedOf(shot(), wide)).spec).toMatchObject({ key: `lobby-${keys.tag}`, view: 'WIDE' });
    expect(ownPlan(keys, wide).sets[0]).toMatchObject({ key: `lobby-${keys.tag}`, view: 'WIDE' });
  });

  it('painted again from its library row, which keeps no view: the view is put back from the plan', () => {
    expect(setNeedOfRow(row, wide)).toEqual({ kind: 'set', key: 'lobby', spec: { ...row, view: 'WIDE' } });
    // More of the row (its id, its picture) is never asked for.
    expect(setNeedOfRow({ ...row, id: 'x', status: 'APPROVED' } as typeof row, wide).spec).toEqual({ ...row, view: 'WIDE' });
  });

  it('a place not planned wide is asked for in the words it always was', () => {
    expect(setNeedOf(shot(), plan()).spec).toEqual(row);
    expect(checkNewCast(empty, { subjects: [], cast, plan: plan() }, []).sets.get('lobby')!.spec).toEqual(row);
    for (const p of [plan(), null, { sets: [] }]) expect(setNeedOfRow(row, p).spec).toEqual(row);
  });
});

describe('mapped templates', () => {
  const items = (o: Partial<{ figure: string | null; date: string | null; place: string | null }>[]) =>
    o.map((x, i) => ({ label: `Item ${i + 1}`, figure: null, date: null, place: null, claimKey: `C${i + 1}`, ...x }));
  const data = (list: ReturnType<typeof items>) => ({ chartType: 'TIMELINE' as const, title: 'The prices', items: list, note: '' });

  it('maps treatments to templates; a text card only as a chapter opener', () => {
    expect([routeOf('MAP_ANIMATION'), routeOf('TIMELINE'), routeOf('DATA_VISUALIZATION'), routeOf('INFOGRAPHIC'), routeOf('TEXT_ON_SCREEN', true), routeOf('MOTION_GRAPHIC', true), routeOf('TRANSITION'), routeOf('NEWS_FOOTAGE'), routeOf('ENVIRONMENT'), routeOf(null)]).toEqual([
      'map',
      'timeline',
      'chart',
      'chart',
      'motion',
      'motion',
      'motion',
      'document',
      'stage',
      'stage',
    ]);
    expect([routeOf('TEXT_ON_SCREEN'), routeOf('MOTION_GRAPHIC')]).toEqual(['stage', 'stage']);
  });

  it('draws a map from named places (schematic), a timeline from dates, a chart from figures or a labelled illustrative shape', () => {
    const map = mappedScene(shot({ treatment: 'MAP_ANIMATION', spec: spec({ dataSpec: data(items([{ place: 'Haarlem' }, { place: 'Amsterdam' }])) }) }), words, 'map');
    expect(map).toMatchObject({ template: 'map', params: { places: [{ name: 'Haarlem', focus: true }, { name: 'Amsterdam' }], note: expect.stringMatching(/^Schematic/) } });
    const timeline = mappedScene(shot({ treatment: 'TIMELINE', spec: spec({ dataSpec: data(items([{ date: '1636' }, { date: 'February 1637' }])) }) }), words, 'timeline');
    expect(timeline).toMatchObject({ template: 'timeline', params: { events: [{ date: '1636' }, { date: 'February 1637' }] } });
    const chart = mappedScene(shot({ treatment: 'DATA_VISUALIZATION', spec: spec({ dataSpec: data(items([{ figure: '3,000 guilders' }, { figure: '1,500 guilders' }])) }) }), words, 'chart');
    expect(chart).toMatchObject({ template: 'chart', params: { illustrative: false, series: { points: [{ y: 3000 }, { y: 1500 }] }, sourceNote: 'Source: research claims C1, C2' } });
    const shape = mappedScene(shot({ treatment: 'INFOGRAPHIC' }), words, 'chart');
    expect(shape).toMatchObject({ template: 'chart', params: { illustrative: true, label: 'Illustrative shape, not data' } });
    expect(mappedScene(shot({ treatment: 'MAP_ANIMATION' }), words, 'map')).toBeNull();
    expect(mappedScene(shot({ treatment: 'TEXT_ON_SCREEN' }), words, 'motion')).toMatchObject({ template: 'motion', params: { kind: 'kinetic', text: expect.stringContaining('word0') } });
    expect(figureValue('1.5 million')).toBe(1_500_000);
    expect(figureValue('no number')).toBeNull();
  });
});

describe('R6: something moves at least every maxStaticHoldMs', () => {
  const still: RenderStageParams = { set: { colour: '#f2d9a6' }, actors: [], props: [], pops: [], shapes: [], camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'snap' }] }, effects: [] };

  it('adds camera punch-ins to a still scene until no stretch is too long', () => {
    expect(longestStillMs(still, 12_000)).toBe(12_000);
    const fixed = ensureMotion(still, 12_000, DEFAULT_PACING_RULES.maxStaticHoldMs);
    expect(fixed.fixed).toBe(true);
    expect(fixed.longestStillMs).toBeLessThanOrEqual(DEFAULT_PACING_RULES.maxStaticHoldMs);
    expect(stageIssues(fixed.params, 12_000)).toEqual([]);
    expect(fixed.params.camera.keys.length).toBeLessThanOrEqual(RENDER_LIMITS.stage.maxKeys);
  });

  it('gives a calm stage (an illustrated look) slow camera moves, never idle hops, and counts no talking as motion', () => {
    const talker: RenderStageParams = { ...still, actors: [{ id: 'a', poses: [{ atMs: 0, sprite: 'a.png' }], x: 0.5, y: 0.9, height: 0.5, enter: { atMs: 0, from: 'none' }, hops: [], talk: [[0, 11_000]], zIndex: 0 }] };
    // Talking is motion on the cartoon stage (it bobs); a calm stage draws no bob, so it holds still.
    expect(ensureMotion(talker, 12_000, 3000).fixed).toBe(false);
    const calm = ensureMotion(talker, 12_000, 3000, 'calm');
    expect(calm.fixed).toBe(true);
    expect(calm.longestStillMs).toBeLessThanOrEqual(3000);
    expect(calm.params.camera.keys.length).toBeGreaterThan(1);
    expect(calm.params.camera.keys.slice(1).every((k) => k.ease === 'smooth')).toBe(true);
    expect(calm.params.actors[0]!.hops).toEqual([]);
    expect(stageIssues(calm.params, 12_000)).toEqual([]);
    // A camera with no room for more keys: the cartoon's actor hops; a calm stage's never does.
    const crowded: RenderStageParams = { ...talker, actors: [{ ...talker.actors[0]!, talk: [] }], camera: { keys: Array.from({ length: RENDER_LIMITS.stage.maxKeys }, (_, i) => ({ atMs: i * 10, zoom: 1, x: 0, y: 0, ease: 'snap' as const })) } };
    expect(ensureMotion(crowded, 9000, 1500).params.actors[0]!.hops.length).toBeGreaterThan(0);
    expect(ensureMotion(crowded, 9000, 1500, 'calm').params.actors[0]!.hops).toEqual([]);
  });

  it('leaves a scene that already acts alone', () => {
    const r = staged(stageFromChoreography(scene(), shot(), ctx(), checkNewCast(empty, ctx(), [])));
    const m = ensureMotion(r.params, 4000, 3000);
    expect(m.fixed).toBe(false);
    expect(m.params).toBe(r.params);
  });

  it('keeps only sprites the job has: the simple staging, else its own without what is missing', () => {
    const plan = planScenes(ctx(), [{ scenes: [scene()], newCast: empty }]);
    const s = plan.scenes[0]!;
    expect(s.source).toBe('choreography');
    // The actor's base cannot be had: the simple staging (whose set is there) instead.
    const fallbackSprites = new Set([spritePath.set(simpleStaging(shot(), ctx()).needs.find((n) => n.kind === 'set')!.key)]);
    const f = finalizeStage(s, (p) => fallbackSprites.has(p));
    expect(f.source).toBe('fallback');
    expect(f.fallbackReasons[0]).toMatch(/pieter-graanhout/);
    // A prop and a pose missing: its own choreography without them.
    const g = finalizeStage(s, (p) => p !== spritePath.prop('tulip-bulb') && p !== spritePath.pose('pieter-graanhout', 'shocked'));
    expect(g.source).toBe('choreography');
    expect(g.params.props).toEqual([]);
    expect(g.params.actors[0]!.poses).toHaveLength(2);
    expect(withoutMissing(RenderStageParamsOf(g.params), () => false).params.actors).toEqual([]);
  });
});

const RenderStageParamsOf = (p: RenderStageParams) => p;

describe('the render spec', () => {
  it('puts a title card first and every scene on the narration clock, with bold captions', () => {
    const shots = [shot(), shot({ key: 'SH002', startMs: 5000, endMs: 5100 }), shot({ key: 'SH003', startMs: 5100, endMs: 7000, beatFunctions: ['TURN'] })];
    const tiled = tileShots(shots);
    expect(tiled.shots.map((s) => [s.key, s.startMs, s.endMs])).toEqual([
      ['SH001', 1000, 5100],
      ['SH003', 5100, 7000],
    ]);
    expect(tiled.notes[0]).toMatch(/SH002/);
    const plan = planScenes(ctx({ shots: tiled.shots }), [{ scenes: [scene()], newCast: empty }]);
    const a = assembleSpec({ scenes: plan.scenes.map((s) => ({ id: s.id, shotKey: s.shotKey, startMs: s.startMs, endMs: s.endMs, template: s.template, params: s.params })), shots: tiled.shots, words, title: { text: 'Tulip Mania', subtitle: 'The bubble' }, width: 640, height: 360 });
    expect(a.offsetMs).toBe(TITLE_CARD_MS - 1000);
    expect(a.spec.scenes.map((s) => [s.id, s.template, s.startMs, s.endMs])).toEqual([
      ['title', 'motion', 0, 3000],
      ['SH001', 'stage', 3000, 7100],
      ['SH003', 'stage', 7100, 9000],
    ]);
    expect(a.spec.captions?.style).toBe('bold');
    expect(a.spec.captions?.words[0]).toEqual({ text: 'word0', startMs: 3000, endMs: 3350 });
    expect(a.spec.style.name).toBe('Cut-out cartoon');
    expect(RenderSpec.safeParse(a.spec).success).toBe(true);
    expect(a.cueScenes.map((s) => s.purpose)).toEqual(['title', null, 'turn']);
  });
});

describe('the choreographer brief and costs', () => {
  it('lists the words with their ids, the subjects with their standing and the cast index; never seconds to fill in', () => {
    const s = shot({ subjects: [{ subjectKey: 'CS02', detail: detail() }] });
    const prompt = choreographyPrompt({ title: 'Tulip Mania', section: 'SC01', shots: [s], words, subjects: [PIETER, CATS], cast, guide });
    expect(prompt).toContain('w0 word0 w1 word1');
    expect(prompt).toContain('CS02 Jacob Cats (character, REAL PERSON');
    expect(prompt).toContain('character jacob-cats — Jacob Cats [REAL_LABELLED, name label]');
    const system = choreographySystemPrompt(guide);
    expect(system).toMatch(/WORD ID/);
    expect(system).toMatch(/never playful\/novelty/);
  });

  it('estimates a call at the dearest model the provider lists, and nothing it cannot price', () => {
    const usd = aiCallUsd('anthropic', ANTHROPIC_RATES, 40_000, 10_000);
    expect(usd).toBeGreaterThan(0);
    expect(aiCallUsd('nobody', ANTHROPIC_RATES, 40_000)).toBeNull();
  });

  it('places the narration after the title card (or cuts its front), padded to the length', () => {
    expect(narrationArgs('in.mp3', 'out.wav', 3000, 9000)).toEqual(['-hide_banner', '-v', 'error', '-y', '-i', 'in.mp3', '-af', 'adelay=delays=3000:all=1,apad', '-t', '9.000', '-ar', '48000', '-ac', '2', 'out.wav']);
    expect(narrationArgs('in.mp3', 'out.wav', -500, 9000)[7]).toBe('atrim=start=0.500,asetpts=N/SR/TB,apad');
  });
});

/** The output schema stays strict (no stray fields) and takes a minimal answer. */
describe('the choreography schema', () => {
  it('parses a minimal answer', async () => {
    const { ChoreographyOutput } = await import('./schemas.ts');
    const out: ChoreographyOutput = { scenes: [scene()], newCast: empty };
    expect(ChoreographyOutput.parse(out)).toEqual(out);
    expect(ChoreographyOutput.safeParse({ ...out, extra: 1 }).success).toBe(false);
  });
});

/**
 * The channel's visual policy in the staging (the guide version's profile): a
 * channel without a character in every scene gets no stand-in, dramatic light
 * is drawn into the set instead of tinting the stage, and the presenter is
 * never painted from a prompt nor cast in a story scene.
 */
describe('the staging under another visual policy', () => {
  const illustrated = { ...guide, profile: ChannelProfile.parse(DRAMATIC_LOOK_PROFILE_V1) };
  const sw = (o: Partial<PlanContext> = {}) => ctx({ guide: illustrated, ...o });

  it('puts nobody on stage in place of the guide when presence is not every-scene', () => {
    const r = staged(stageFromChoreography(scene({ actors: [] }), shot(), sw(), checkNewCast(empty, sw(), [])));
    expect(r.params.actors).toEqual([]);
    expect(r.notes.join('\n')).not.toMatch(/stands in/);
    // The same scene on History & Economics gets its guide.
    expect(staged(stageFromChoreography(scene({ actors: [] }), shot(), ctx(), checkNewCast(empty, ctx(), []))).params.actors.map((x) => x.id)).toEqual(['guide']);
  });

  it('empties an ABSENCE shot of every actor, the FICTION character too', () => {
    const absent = shot({ spec: spec({ uncertaintyDevice: 'ABSENCE' }) });
    const real = { ...scene().actors[0]!, id: 'cats', character: 'jacob-cats', subjectKey: 'CS02', x: 0.3 };
    const r = staged(stageFromChoreography(scene({ actors: [scene().actors[0]!, real] }), absent, sw({ shots: [absent] }), checkNewCast(empty, sw(), [])));
    expect(r.params.actors).toEqual([]);
    expect(r.notes.join('\n')).toMatch(/ABSENCE shot: 2 actor\(s\) of the record removed \(nobody stands in it on this channel\)/);
    expect(r.params.props).toHaveLength(1);
  });

  it('draws the light into the set: no tint over the stage, and the same place at night is another set', () => {
    const night = shot({ spec: spec({ lighting: 'moonlit night over the canal' }) });
    const p = simpleStaging(night, sw()).params;
    expect(p.set.tint).toBeUndefined();
    const chor = staged(stageFromChoreography(scene(), night, sw(), checkNewCast(empty, sw(), [])));
    expect(chor.params.set.tint).toBeUndefined();
    // History & Economics tints it.
    expect(simpleStaging(night, ctx()).params.set.tint).toBeDefined();
    const v = visualPolicy(illustrated.profile);
    const day = setNeedOf(shot({ spec: spec({ environment: { subjectKey: null, description: 'A quiet canal' }, lighting: 'flat daylight' }) }), null, v);
    const atNight = setNeedOf(shot({ spec: spec({ environment: { subjectKey: null, description: 'A quiet canal at night' }, lighting: 'Moonlight on the water.' }) }), null, v);
    expect(atNight.key).not.toBe(day.key);
    expect(atNight.key).toBe('set-a-quiet-canal-night');
    expect(atNight.spec.description).toBe('A quiet canal at night; light: Moonlight on the water');
    expect(day.spec.description).toBe('A quiet canal; light: flat daylight');
    // The same place in the same light is one set.
    expect(setNeedOf(shot({ key: 'SH009', spec: spec({ environment: { subjectKey: null, description: 'A quiet canal, moonlit' }, lighting: 'night' }) }), null, v).key).toBe(atNight.key);
  });

  it('never paints the presenter from a prompt and never casts it in a story scene', () => {
    const presenter = { key: 'say-what-presenter', name: 'The presenter', description: 'a retro television presenter', role: 'host', basis: 'FICTION' as const, genericFigure: null, subjectKey: null, costume: 'a yellow hoodie', features: 'a white screen face' };
    const notes: string[] = [];
    const req = checkNewCast({ ...empty, characters: [presenter] }, sw(), notes);
    expect(req.characters.size).toBe(0);
    expect(notes.join('\n')).toContain(PRESENTER_NEVER_PAINTED);
    // In the library (drawn from its master), it still never stands in a story scene.
    const withPresenter = { ...cast, characters: [...cast.characters, { key: 'say-what-presenter', name: 'The presenter', description: 'the mascot', basis: 'FICTION' as const, nameLabel: false, poses: [] }] };
    const actor = { ...scene().actors[0]!, id: 'host', character: 'say-what-presenter', subjectKey: null, x: 0.7 };
    const r = staged(stageFromChoreography(scene({ actors: [scene().actors[0]!, actor] }), shot(), sw({ cast: withPresenter }), checkNewCast(empty, sw({ cast: withPresenter }), [])));
    expect(r.params.actors.map((a) => a.poses[0]!.sprite)).toEqual([spritePath.base('pieter-graanhout')]);
    expect(r.notes.join('\n')).toMatch(/presenter removed/);
    // The art director's plan never lists it either.
    const plan = checkCastPlan({ period: 'today', characters: [{ ...presenter, reuse: false, alsoPlays: [] }], props: [], sets: [], unseen: [], notes: [] }, { shots: [shot()], subjects: [], cast, visual: visualPolicy(illustrated.profile) });
    expect(plan.characters).toEqual([]);
    expect(plan.notes.join('\n')).toContain(PRESENTER_NEVER_PAINTED);
  });
});

/**
 * The presenter is the presenter by any name: its cast key, its name and its
 * aliases however written, and a storyboard subject that is it. It is never
 * derived, planned, requested, posed, staged or priced in a story scene, on
 * any channel (whatever its presence).
 */
describe("the channel's presenter in the story scenes, by any name", () => {
  const illustrated = { ...guide, profile: ChannelProfile.parse(DRAMATIC_LOOK_PROFILE_V1) };
  const v = visualPolicy(illustrated.profile);
  const sw = (o: Partial<PlanContext> = {}) => ctx({ guide: illustrated, ...o });
  const none: CastIndex = { characters: [], props: [], sets: [] };
  // A storyboard that made the presenter a subject: once by the key's words, once by its name.
  const HOST = subject('CS09', { name: 'Say What presenter', kind: 'CHARACTER' });
  const NAMED = subject('CS10', { name: 'The Say What? presenter', kind: 'CHARACTER' });
  const hosted = shot({ subjects: [{ subjectKey: 'CS09', detail: detail() }, { subjectKey: 'CS10', detail: detail({ role: 'SECONDARY' }) }, { subjectKey: 'CS01', detail: detail({ role: 'SECONDARY' }) }] });
  const plain = shot({ subjects: [{ subjectKey: 'CS01', detail: detail() }] });
  const subjects = [PIETER, CATS, HOST, NAMED];
  const PRESENTER_KEYS = /say-what|presenter|mascot/;
  const inputs = (shots: ShotInput[], c: CastIndex = none): RenderInputs => ({ shots, subjects, words, cast: c, guide: { channelId: 'channel', channelSlug: 'say-what', guideId: 'guide', version: 1, content: illustrated }, storyboard: null, sourced: new Map(), notes: [] }) as unknown as RenderInputs;
  const libraryPresenter = { key: 'say-what-presenter', name: 'The Say What? presenter', description: 'the mascot, from its master', basis: 'FICTION' as const, nameLabel: false, poses: ['neutral'] };
  const withPresenter: CastIndex = { ...cast, characters: [libraryPresenter, ...cast.characters] };

  it('derives no character for a storyboard subject that is the presenter, and the estimate does not price one', () => {
    const plan = checkCastPlan({ period: 'today', characters: [], props: [], sets: [], unseen: [], notes: [] }, { shots: [hosted], subjects, cast: none, visual: v });
    expect(plan.characters.map((c) => c.key)).toEqual(['pieter-graanhout']);
    expect(plan.notes).toEqual(expect.arrayContaining([expect.stringMatching(/^the channel's presenter \(subject CS09\) is never cast in a story scene/), expect.stringMatching(/^the channel's presenter \(subject CS10\) is never cast in a story scene/)]));
    const derived = derivedCastPlan({ shots: [hosted], subjects, cast: none, period: 'today', visual: v });
    expect(derived.characters.map((c) => c.key)).toEqual(['pieter-graanhout']);
    expect(derived.notes.join('\n')).toContain("the channel's presenter (subject CS09) is never cast in a story scene");

    // The simple staging (the choreography's fallback): no presenter need, no presenter actor.
    const staging = simpleStaging(hosted, sw({ cast: none, subjects }));
    expect(staging.needs.filter((n) => n.kind === 'character').map((n) => n.key)).toEqual(['pieter-graanhout']);
    expect(staging.params.actors.map((a) => a.poses[0]!.sprite)).toEqual([spritePath.base('pieter-graanhout')]);
    // With the plan too (an old plan that still lists it is not followed).
    const stale = { ...plan, characters: [...plan.characters, { ...plan.characters[0]!, key: 'the-say-what-presenter', name: 'The Say What? presenter', subjectKey: 'CS10' }] };
    expect(simpleStaging(hosted, sw({ cast: none, subjects, plan: stale })).needs.some((n) => PRESENTER_KEYS.test(n.key))).toBe(false);

    // The estimate: neither the presenter nor a talk pose of it, the same images as the shot without it.
    const needs = expectedNeeds(inputs([hosted]));
    expect(needs.map((n) => `${n.kind}:${n.key}`).filter((k) => PRESENTER_KEYS.test(k))).toEqual([]);
    expect(needs.filter((n) => n.kind !== 'set').map((n) => `${n.kind}:${n.key}`)).toEqual(['character:pieter-graanhout', 'pose:pieter-graanhout/talk']);
    const mock = createProviders(ALL_MOCK);
    expect(estimateRender(inputs([hosted]), mock, 'Test').newImages).toBe(estimateRender(inputs([plain]), mock, 'Test').newImages);
  });

  it('refuses the presenter under another key or name: requested, planned or posed', () => {
    const character = { description: 'a host (test)', role: 'host', basis: 'FICTION' as const, genericFigure: null, subjectKey: null, costume: 'a hoodie', features: 'a screen face' };
    const variants = [
      { ...character, key: 'the-say-what-presenter', name: 'The Say What? presenter' },
      { ...character, key: 'host', name: 'the Say What? mascot' },
      { ...character, key: 'say-what-presenter-2', name: 'Host' },
      { ...character, key: 'anchor', name: 'Anchor', subjectKey: 'CS09' },
    ];
    const notes: string[] = [];
    const req = checkNewCast({ ...empty, characters: variants }, sw({ subjects }), notes);
    expect(req.characters.size).toBe(0);
    expect(notes).toEqual(variants.map((c) => `new character "${c.key}" refused: ${PRESENTER_NEVER_PAINTED}`));

    const plan = checkCastPlan({ period: 'today', characters: variants.map((c) => ({ ...c, reuse: false, alsoPlays: [] })), props: [], sets: [], unseen: [], notes: [] }, { shots: [plain], subjects, cast: none, visual: v });
    expect(plan.characters.map((c) => c.key)).toEqual(['pieter-graanhout']);
    expect(plan.notes.filter((n) => n.includes(PRESENTER_NEVER_PAINTED))).toHaveLength(variants.length);

    // A pose of the presenter's library drawing is never painted either.
    const posed: string[] = [];
    const poses = checkNewCast({ ...empty, poses: [{ character: 'say-what-presenter', pose: 'shrug', description: 'shrugging' }, { character: 'pieter-graanhout', pose: 'shrug', description: 'shrugging' }] }, sw({ cast: withPresenter }), posed);
    expect([...poses.poses.keys()]).toEqual(['pieter-graanhout/shrug']);
    expect(posed).toEqual([`new pose "say-what-presenter/shrug" refused: ${PRESENTER_NEVER_PAINTED}`]);
  });

  it('never stages it, whatever the presence, and never makes it the guide; the render never shows the AI its library drawing', () => {
    const everyScene = { ...guide, profile: ChannelProfile.parse({ ...DRAMATIC_LOOK_PROFILE_V1, visual: { ...DRAMATIC_LOOK_PROFILE_V1.visual, presence: 'every-scene' } }) };
    const es = (o: Partial<PlanContext> = {}) => ctx({ guide: everyScene, ...o });
    const renamed = { ...libraryPresenter, key: 'host-of-the-show' };
    const lib: CastIndex = { ...cast, characters: [libraryPresenter, renamed, ...cast.characters] };
    const actors = [scene().actors[0]!, { ...scene().actors[0]!, id: 'host', character: 'say-what-presenter', subjectKey: null, x: 0.7 }, { ...scene().actors[0]!, id: 'host2', character: 'host-of-the-show', subjectKey: null, x: 0.85 }];
    const r = staged(stageFromChoreography(scene({ actors }), shot(), es({ cast: lib }), checkNewCast(empty, es({ cast: lib }), [])));
    expect(r.params.actors.map((a) => a.poses[0]!.sprite)).toEqual([spritePath.base('pieter-graanhout')]);
    expect(r.notes.join('\n')).toMatch(/2 actor\(s\) of the channel's presenter removed/);
    // A subject that is the presenter, played by any character, is removed too.
    const bySubject = staged(stageFromChoreography(scene({ actors: [{ ...scene().actors[0]!, subjectKey: 'CS09' }] }), shot(), es({ cast: lib, subjects }), checkNewCast(empty, es({ cast: lib }), [])));
    expect(bySubject.params.actors.map((a) => a.id)).not.toContain('a1');
    // The guide (a FICTION character) is never the presenter, even when it comes first in the library.
    expect(guideOf(es({ cast: lib }), { characters: new Map() })).toBe('pieter-graanhout');
    // What the render's prompts and checks see of the library: everything but the presenter.
    expect(storyCast(lib, v).characters.map((c) => c.key)).toEqual(cast.characters.map((c) => c.key));
    expect(storyCast(cast, visualPolicy(guide.profile))).toBe(cast);
  });
});

/**
 * A picture without a price could pass any ceiling unseen: a render never
 * counts an unpriced call as $0, and its estimate refuses a channel whose
 * image model the (real) image provider cannot price, whatever the expected
 * image count. MOCK pictures cost $0, as before.
 */
describe("the channel's image model and the render's ceiling", () => {
  /** A real image provider with a price for its default model only. */
  const pricedImage = {
    info: { kind: 'IMAGE' as const, name: 'priced-image', mock: false, rates: [{ provider: 'priced-image', model: 'priced-model', unit: 'IMAGES' as const, usdPerUnit: 0.004 }] },
    defaults: { model: 'priced-model' },
    estimateCostUsd: (r: { width: number; height: number; model?: string }) => ((r.model ?? 'priced-model') === 'priced-model' ? { usd: 0.003, source: 'test price' } : { usd: null, source: 'no price (test)' }),
  };
  const withModel = (imageModel: string | null) => ({ ...guide, profile: ChannelProfile.parse({ ...guide.profile, production: { ...guide.profile.production, imageModel } }) });
  const inputsFor = (content: typeof guide, c: CastIndex) => ({ shots: [shot({ subjects: [{ subjectKey: 'CS01', detail: detail() }] })], subjects: [PIETER, CATS], words, cast: c, guide: { channelId: 'channel', channelSlug: 'he', guideId: 'guide', version: 1, content }, storyboard: null, sourced: new Map(), notes: [] }) as unknown as RenderInputs;
  const fakeAi = { ai: { info: { kind: 'AI' as const, name: 'fake-ai', mock: false, rates: [{ provider: 'fake-ai', unit: 'INPUT_TOKENS' as const, usdPerUnit: 1e-6 }, { provider: 'fake-ai', unit: 'OUTPUT_TOKENS' as const, usdPerUnit: 5e-6 }] } } };
  const providersWith = (image: typeof pricedImage) => ({ ...fakeAi, image }) as unknown as Parameters<typeof estimateRender>[1];
  // Everything the shot needs is in the library: no new picture is expected.
  const full: CastIndex = { ...cast, sets: [...cast.sets, { key: setNeedOf(shot(), null).key, name: 'Tavern', description: 'a tavern' }] };

  it('never counts a call without a price as $0', () => {
    expect(withinCeiling(1, null, 5)).toBe(false);
    expect(withinCeiling(0, null, 5)).toBe(false);
    expect(withinCeiling(1, 0, 5)).toBe(true);
    expect(withinCeiling(4.5, 0.5, 5)).toBe(true);
    expect(withinCeiling(4.5, 0.51, 5)).toBe(false);
  });

  it('holds the sound effects their share of the ceiling from the start (KI-617), and only on a channel that has them', () => {
    // US$1 or a tenth of the ceiling, whichever is less; nothing without sound effects.
    expect(soundReserveUsd(12, true)).toBe(SOUND_RESERVE_USD);
    expect(soundReserveUsd(3, true)).toBe(0.3);
    expect(soundReserveUsd(12, false)).toBe(0);
    // What the sounds have spent comes off what is held, never below nothing.
    expect(heldForSounds(1, 0)).toBe(1);
    expect(heldForSounds(1, 0.25)).toBe(0.75);
    expect(heldForSounds(1, 1.4)).toBe(0);
    // Story 1's second render: US$11.30 spent on the cast, staging and looks; another re-stage at US$0.40 no longer
    // fits (US$0.75 is still the sounds'), while the sounds themselves still do.
    expect(withinCeiling(11.3 + heldForSounds(1, 0.25), 0.4, 12)).toBe(false);
    expect(withinCeiling(11.3, 0.4, 12)).toBe(true);
  });

  it('keeps money from the judging for the fixes it asks for (FIX-WITHIN, KI-873); the making, the fixes and the sounds may spend it', () => {
    // US$2 or a tenth of the ceiling, whichever is less.
    expect(fixReserveUsd(25)).toBe(FIX_RESERVE_USD);
    expect(fixReserveUsd(12)).toBe(1.2);
    expect(fixReserveUsd(5)).toBe(0.5);
    // A US$25 render with US$1 held for its sounds, US$21.80 spent: a look review batch at US$0.15 would leave less than
    // the US$2 kept for fixes, so it is not made; a redraw or a re-staging call at the same price is.
    const at = (spentUsd: number, use: SpendUse, usd: number | null = 0.15, soundsSpentUsd = 0) => roomFor({ spentUsd, soundsSpentUsd, soundReserveUsd: 1, fixReserveUsd: 2, maxUsd: 25, usd, use });
    expect(at(21.8, 'judge')).toBe(true);
    expect(at(21.9, 'judge')).toBe(false);
    expect(at(21.9, 'other')).toBe(true);
    expect(at(23.9, 'other')).toBe(false);
    // The sounds may spend what is held for them and what the fixes left.
    expect(at(24.8, 'sound')).toBe(true);
    // Once the sounds have spent their share, what was held for them is free for the rest, never for the judging's room.
    expect(at(22.85, 'judge', 0.15, 1)).toBe(true);
    expect(at(22.9, 'judge', 0.15, 1)).toBe(false);
    // A call without a price never fits.
    expect(at(0, 'judge', null)).toBe(false);
    expect(at(0, 'other', null)).toBe(false);
  });

  it('prices the choreographer calls, and only them, at the batch price when the AI has a batch service (SW-044)', () => {
    const inputs = inputsFor(withModel(null), full);
    const direct = estimateRender(inputs, providersWith(pricedImage), 'Test');
    const withBatch = (priceFactor: number) => ({ ai: { ...fakeAi.ai, batch: { priceFactor } }, image: pricedImage }) as unknown as Parameters<typeof estimateRender>[1];
    const batched = estimateRender(inputs, withBatch(0.5), 'Test');
    // The section's call and the re-staging call, each at half: together one call's list price less.
    const [part] = callGroups(inputs.shots.filter(choreographed));
    const chars = choreographySystemPrompt(inputs.guide.content).length + choreographyPrompt({ title: 'Test', section: part!.key, shots: part!.shots, words: inputs.words, subjects: inputs.subjects, cast: inputs.cast, guide: inputs.guide.content }).length;
    const call = aiCallUsd('fake-ai', fakeAi.ai.info.rates, chars, choreographyOutputTokens(part!.shots.length))!;
    expect(direct.aiUsd! - batched.aiUsd!).toBeCloseTo(call, 5);
    expect({ ...batched, aiUsd: 0, totalUsd: 0 }).toEqual({ ...direct, aiUsd: 0, totalUsd: 0 });
    expect(estimateRender(inputs, withBatch(1), 'Test')).toEqual(direct);
  });

  it('gives every run of a re-staging round its own checkpoint step, so a restart reuses them all (KI-875)', () => {
    // Story 1's fifth render re-staged in 22 runs; only the first four had a step in the render's checkpoint.
    const steps = runSteps('restage', 107);
    expect(steps).toHaveLength(22);
    expect(steps.slice(0, 5)).toEqual(['restage', 'restage.2', 'restage.3', 'restage.4', 'restage.5']);
    expect(steps.at(-1)).toBe(runStep('restage', 21));
    expect(runStep('precheck', 0)).toBe('precheck');
    expect(runSteps('precheck', 5)).toEqual(['precheck']);
    expect(runSteps('precheck', 6)).toEqual(['precheck', 'precheck.2']);
    expect(runSteps('precheck', 0)).toEqual(['precheck']);
  });

  it("counts the director's reads and the most re-staging it may ask for where its review is on (DIRECT-REVIEW, SW-133)", () => {
    const inputs = inputsFor(withModel(null), full);
    const off = estimateRender(inputs, providersWith(pricedImage), 'Test');
    const on = estimateRender(inputs, providersWith(pricedImage), 'Test', { directReview: true });
    const staged = inputs.shots.filter(choreographed);
    const calls = directReviewCalls(staged.length, CHOREOGRAPHY_SHOTS_PER_CALL);
    expect(calls.reads.length).toBeGreaterThan(0);
    expect(calls.sentBackCalls).toBeGreaterThan(0);
    const [part] = callGroups(staged);
    const chars = choreographySystemPrompt(inputs.guide.content).length + choreographyPrompt({ title: 'Test', section: part!.key, shots: part!.shots, words: inputs.words, subjects: inputs.subjects, cast: inputs.cast, guide: inputs.guide.content }).length;
    const restage = roundUsd(aiCallUsd('fake-ai', fakeAi.ai.info.rates, chars, choreographyOutputTokens(part!.shots.length))!);
    const reads = calls.reads.reduce((sum, r) => sum + roundUsd(aiCallUsd('fake-ai', fakeAi.ai.info.rates, r.chars, r.outputTokens)!), 0);
    expect(on.aiUsd! - off.aiUsd!).toBeCloseTo(reads + restage * calls.sentBackCalls, 5);
    expect(on.aiCalls - off.aiCalls).toBe(calls.reads.length + calls.sentBackCalls);
    expect({ ...on, aiUsd: 0, totalUsd: 0, aiCalls: 0 }).toEqual({ ...off, aiUsd: 0, totalUsd: 0, aiCalls: 0 });
    // A MOCK model is not asked: nothing to count.
    const mock = createProviders(ALL_MOCK);
    expect(estimateRender(inputs, mock, 'Test', { directReview: true })).toEqual(estimateRender(inputs, mock, 'Test'));
  });

  it('prices each expected picture with the references it is painted with (KI-679)', () => {
    const asked: { width: number; height: number; model?: string; references?: number }[] = [];
    const counting = { ...pricedImage, estimateCostUsd: (r: { width: number; height: number; model?: string; references?: number }) => (asked.push(r), { usd: 0.01 + 0.005 * (r.references ?? 0), source: 'test price' }) };
    const e = estimateRender(inputsFor(withModel(null), cast), providersWith(counting as typeof pricedImage), 'Test');
    expect(asked).toEqual([
      { ...CAST_SPRITE_SIZE, references: SPRITE_REFERENCES },
      { ...CAST_SET_PAINT_SIZE, references: SET_REFERENCES },
    ]);
    expect(e.imageUsdEach).toBeCloseTo(0.01 + 0.005 * SPRITE_REFERENCES, 6);
    // Seedream 5.5 charges for each reference; its person costs more than its size price alone.
    expect(runwarePriceUsd('bytedance:seedream@5.5', CAST_SPRITE_SIZE.width, CAST_SPRITE_SIZE.height, SPRITE_REFERENCES)).toBeGreaterThan(runwarePriceUsd('bytedance:seedream@5.5', CAST_SPRITE_SIZE.width, CAST_SPRITE_SIZE.height)!);
  });

  it("refuses to estimate a render whose channel's image model has no price, even with every picture in the library", () => {
    const priced = estimateRender(inputsFor(withModel(null), full), providersWith(pricedImage), 'Test');
    expect(priced.newImages).toBe(0);
    expect(priced.imagesUsd).toBe(0);
    expect(priced.totalUsd).not.toBeNull();
    const own = withModel('unpriced-model');
    const unpriced = estimateRender(inputsFor(own, full), providersWith(pricedImage), 'Test');
    expect(unpriced.newImages).toBe(0);
    expect(unpriced.imagesUsd).toBeNull();
    expect(unpriced.totalUsd).toBeNull();
    // The reason names the model, the provider and what it can price.
    expect(unpricedImageModel({ content: own }, pricedImage)).toBe(
      "The render cannot be priced: the channel's image model \"unpriced-model\" (its profile's production.imageModel) has no price with the priced-image image provider (priced: priced-model), and a render whose picture spend cannot be bounded is not started",
    );
    expect(unpricedImageModel({ content: withModel(null) }, pricedImage)).toBeNull();
    expect(unpricedImageModel({ content: withModel('priced-model') }, pricedImage)).toBeNull();
    expect(unpricedImageModel({ content: withModel(null) }, { ...pricedImage, defaults: { model: 'other-default' } })).toMatch(/^The render cannot be priced: the image provider's default model "other-default" has no price/);
    // MOCK pictures cost $0 whatever the model: nothing changes.
    const mock = createProviders(ALL_MOCK);
    expect(unpricedImageModel({ content: own }, mock.image)).toBeNull();
    expect(estimateRender(inputsFor(own, full), mock, 'Test')).toMatchObject({ imagesUsd: 0, totalUsd: 0 });
  });
});

describe('KI-981: a thing of the checked plan is staged, and any other is judged by its noun', () => {
  const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
  const GRILLE = { key: 'window-grille', name: 'Window grille', description: 'a bent iron window grille' };
  const thing = (prop: string): SceneOutput['props'][number] => ({
    id: 'thing',
    prop,
    height: 0.2,
    keys: [{ at: 'w2', x: 0.6, y: 0.8, rotation: 0 }],
    arc: 0,
    landing: 'none',
    placement: 'rests',
  });
  const show = (o: Partial<PlanContext>, prop: string, props: ChoreographyOutput['newCast']['props'] = []) => {
    const answer = { scenes: [scene({ props: [thing(prop)] })], newCast: { ...empty, props } };
    const plan = planScenes(ctx({ guide: sayWhat, ...o }), [answer]);
    const s = plan.scenes[0]!;
    return { sprites: (s.params as RenderStageParams).props.map((x) => x.sprite), notes: [...plan.notes, ...s.notes] };
  };

  it("the plan's window grille and a library's one survive the staging", () => {
    const answer = { period: 'today', characters: [], sets: [], unseen: [], notes: [] };
    const props = [{ ...GRILLE, reuse: false, sizeVsPerson: 0.4 }];
    const plan = checkCastPlan(
      { ...answer, props },
      { shots: [shot()], subjects: [], cast, visual: visualPolicy(sayWhat.profile), people: true },
    );
    expect(plan.props.map((p) => p.key)).toEqual(['window-grille']);
    const drawn = { ...cast, props: [...cast.props, GRILLE] };
    expect(show({ plan }, 'window-grille').sprites).toEqual([spritePath.prop('window-grille')]);
    expect(show({ cast: drawn }, 'window-grille').sprites).toEqual([spritePath.prop('window-grille')]);
    // Everywhere else the key's words decide, as they did.
    expect(show({ cast: drawn, guide }, 'window-grille').sprites).toEqual([]);
  });

  it('a window of the library is still a part of its place, and is dropped', () => {
    const pane = { key: 'old-pane', name: 'Leaded window', description: 'a leaded window' };
    const r = show({ cast: { ...cast, props: [...cast.props, pane] } }, 'old-pane');
    expect(r.sprites).toEqual([]);
    expect(r.notes).toContain('prop "thing": "old-pane" is part of a place (it belongs in the set): dropped');
  });

  it("staged without a plan, a library's statue is its real size on the floor, and its crate is carried", () => {
    const sized = (row: (typeof cast.props)[number]) => {
      const s = scene({ props: [thing(row.key)] });
      const c = ctx({ guide: sayWhat, cast: { ...cast, props: [row] } });
      const p = staged(stageFromChoreography(s, shot(), c, checkNewCast(empty, c, []))).params.props[0]!;
      return { height: p.height, bottom: Math.round((p.keys[0]!.y + p.height / 2) * 100) / 100 };
    };
    const statue = sized({ key: 'statue', name: 'Statue', description: 'a bronze statue of a general' });
    expect(statue.height).toBeCloseTo(1.1 * 0.55, 2);
    expect(statue.bottom).toBeGreaterThan(0.8);
    expect(sized({ key: 'crate', name: 'Crate', description: 'a wooden crate' }).height).toBeCloseTo(0.5 * 0.55, 2);
  });
});
