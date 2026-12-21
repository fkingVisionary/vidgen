import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, RenderStageParams, type StageActor, type StageProp, type StagePropKey } from '@docengine/core';
import { subject } from '@docengine/storyboard/testing';
import { describe, expect, it } from 'vitest';
import { buildScenes } from './build.ts';
import { CLEARED_NOTE, STAYED_NOTE, clearedOut, dangerCheck, nameWords, namedIn, walksPastDanger, type SceneDanger } from './danger.ts';
import { ARRIVE_MS, noPopAways, noPopIns, walkBackOn } from './places.ts';
import { checkNewCast, stageFromChoreography, type PlannedScene } from './plan.ts';
import { PROP_OPENING_MS } from './prop-cuts.ts';
import { PEOPLE_MIN_SHARE, presentShare } from './staging.ts';
import type { SceneOutput } from './schemas.ts';
import type { CastIndex, ShotInput, StageWord } from './types.ts';

/**
 * DANGER-4 (KI-863). Story 1's helicopter crews stood in the hangar beside the fake bombs through shot after shot (kept
 * back and wary since DANGER-2 and DANGER-3), though the story says they kept away: only one of those shots names them
 * ("the crews judged it too dangerous to fetch the aircraft"). With a danger lying in its place from the opening, each
 * watcher the shot does not need (the narration does not name them, they do not speak, and they are not the guide)
 * is left out of it; the walks at a cut take them off, and bring back those a later shot needs.
 */

const BOMB = 'cast/props/decoy-plastic-box.png';
const sprite = (who: string, pose = 'base') => `cast/characters/${who}/${pose}.png`;
const actor = (id: string, who: string, x: number, o: Partial<StageActor> = {}): StageActor => ({
  id,
  poses: [{ atMs: 0, sprite: sprite(who) }],
  x,
  y: 0.95,
  height: 0.2,
  enter: { atMs: 0, from: 'none' },
  hops: [],
  talk: [],
  zIndex: 10,
  ...o,
});
const key = (atMs: number, x: number, o: Partial<StagePropKey> = {}): StagePropKey => ({ atMs, x, y: 0.9, rotation: 0, ...o });
const prop = (id: string, what: string, x: number, atMs = 0, o: Partial<StageProp> = {}): StageProp => ({ id, sprite: what, height: 0.1, keys: [key(atMs, x)], arc: 0, zIndex: 9, placement: 'rests', ...o });
type Shape = RenderStageParams['shapes'][number];
const scene = (actors: StageActor[], props: StageProp[], shapes: Shape[] = []) =>
  RenderStageParams.parse({ set: { background: 'cast/sets/hangar.png', colour: '#ffffff' }, actors, props, pops: [], shapes, camera: { keys: [{ atMs: 0, zoom: 1, x: 0, y: 0, ease: 'smooth' }] }, effects: [] });
const MS = 4000;
const D: SceneDanger = { keys: ['decoy-plastic-box'], watchers: ['a1', 'a2'], moved: 0, wary: 0, shifted: 0 };
const crews = () => [actor('a1', 'crew-1', 0.75), actor('a2', 'crew-2', 0.85)];
const ids = (p: RenderStageParams) => p.actors.map((a) => a.id);

describe("DANGER-4: the words a person or group is called by", () => {
  it("the head word before where the name stops saying who they are, singular", () => {
    const crew = nameWords('the police helicopter crews at Myttinge');
    expect(crew.has('crew')).toBe(true);
    for (const w of ['police', 'helicopter', 'myttinge', 'the']) expect(crew.has(w)).toBe(false);
    expect(nameWords('a masked man in a balaclava')).toEqual(new Set(['man']));
    expect(nameWords('the bomb technicians')).toEqual(new Set(['technician']));
    expect(nameWords('the security staff')).toEqual(new Set(['staff']));
  });

  it("and any word with a capital there: a person's or a body's own name, its possessive dropped", () => {
    expect(nameWords("Rikspolisstyrelsen's reviewers")).toEqual(new Set(['rikspolisstyrelsen', 'reviewer']));
    expect(nameWords('Prosecutor Johansson')).toEqual(new Set(['prosecutor', 'johansson']));
    expect(nameWords('The Swedish Police Authority')).toEqual(new Set(['swedish', 'police', 'authority']));
  });

  it('story 1: SH046 names the crews; SH004 speaks of the police helicopters and does not', () => {
    const name = 'the police helicopter crews at Myttinge';
    expect(namedIn('Reportedly the crews judged it too dangerous to fetch the aircraft'.split(' '), name)).toBe(true);
    expect(namedIn("Behind that door sit Stockholm's police helicopters Both of them".split(' '), name)).toBe(false);
    // Words as heard carry their punctuation and case.
    expect(namedIn(['The', 'crew,'], name)).toBe(true);
  });
});

describe("DANGER-4: people leave a danger's place", () => {
  const none = () => false;

  it('each watcher the shot does not need is left out, and counted; one it needs stays', () => {
    const r = clearedOut(scene(crews(), [prop('p1', BOMB, 0.3)]), D, { sceneMs: MS, kept: none });
    expect(ids(r.params)).toEqual([]);
    expect(r.out).toEqual(['a1', 'a2']);
    expect(r.danger).toMatchObject({ watchers: [], cleared: 2 });
    expect(r.notes.every((n) => n.includes(CLEARED_NOTE))).toBe(true);
    const kept = clearedOut(scene(crews(), [prop('p1', BOMB, 0.3)]), D, { sceneMs: MS, kept: (who) => who === 'crew-1' });
    expect(ids(kept.params)).toEqual(['a1']);
    expect(kept.danger).toMatchObject({ watchers: ['a1'], cleared: 1 });
    // With none of its watchers left, none is counted kept back from it or made wary; with one left, the plan's counts stand.
    const counted = { ...D, moved: 2, wary: 2 };
    expect(clearedOut(scene(crews(), [prop('p1', BOMB, 0.3)]), counted, { sceneMs: MS, kept: none }).danger).toMatchObject({ moved: 0, wary: 0, cleared: 2 });
    expect(clearedOut(scene(crews(), [prop('p1', BOMB, 0.3)]), counted, { sceneMs: MS, kept: (who) => who === 'crew-1' }).danger).toMatchObject({ moved: 2, wary: 2, cleared: 1 });
  });

  it('none who is not its watcher (one who handles it), and none without a danger', () => {
    const r = clearedOut(scene([...crews(), actor('a3', 'officer', 0.3)], [prop('p1', BOMB, 0.45)]), D, { sceneMs: MS, kept: none });
    expect(ids(r.params)).toEqual(['a3']);
    const p = scene(crews(), []);
    expect(clearedOut(p, undefined, { sceneMs: MS, kept: none }).params).toBe(p);
    expect(clearedOut(p, { ...D, keys: [] }, { sceneMs: MS, kept: none }).params).toBe(p);
  });

  it('a danger brought on later in the scene leaves its watchers there: they see it come', () => {
    const p = scene(crews(), [prop('p1', BOMB, 0.3, PROP_OPENING_MS + 1000)]);
    const r = clearedOut(p, D, { sceneMs: MS, kept: none });
    expect(r.params).toBe(p);
    expect(r.danger).toBe(D);
  });

  it('without the plan saying whom the shot needs, no one is left out', () => {
    const p = scene(crews(), [prop('p1', BOMB, 0.3)]);
    expect(clearedOut(p, D, { sceneMs: MS }).params).toBe(p);
  });

  it('a thought bubble of theirs goes with them, and what it holds; one of a person who stays is kept', () => {
    const bubble = (id: string, tailX: number): Shape => ({ id, kind: 'bubble', x: tailX, y: 0.3, w: 0.15, h: 0.15, atMs: 0, rotationKeys: [], zIndex: 30, tail: { x: tailX, y: 0.6 } }) as Shape;
    const held = prop('p2', 'cast/props/helicopter.png', 0.75, 0, { attachTo: 's1' });
    const p = scene([...crews(), actor('a3', 'officer', 0.3)], [prop('p1', BOMB, 0.45), held], [bubble('s1', 0.76), bubble('s2', 0.31)]);
    const r = clearedOut(p, D, { sceneMs: MS, kept: none });
    expect(r.params.shapes.map((s) => s.id)).toEqual(['s2']);
    expect(r.params.props.map((x) => x.id)).toEqual(['p1']);
    expect(r.notes).toContain('1 thought bubble(s) of theirs left out with them');
    expect(RenderStageParams.safeParse(r.params).success).toBe(true);
  });

  it('never the last of the story\'s people where the channel wants them in every shot (KI-887): they stay, noted', () => {
    // Story 1's ninth render: the hangar crews left out of every hangar shot whose words do not name them, eleven
    // shots with nobody in them, re-staged twice with the crews and emptied again each time.
    const enough = (q: RenderStageParams) => presentShare(q, MS) >= PEOPLE_MIN_SHARE;
    const p = scene(crews(), [prop('p1', BOMB, 0.3)]);
    const r = clearedOut(p, D, { sceneMs: MS, kept: none, enough });
    expect(r.params).toBe(p);
    expect(r.danger).toBe(D);
    expect(r.out).toEqual([]);
    expect(r.notes).toHaveLength(1);
    expect(r.notes[0]).toContain(STAYED_NOTE);
    expect(r.notes[0]).toContain('actor "a1" (crew-1), actor "a2" (crew-2)');
    // Someone of the story stays on for most of it (the officer handling the boxes): the crews still leave.
    const officer = scene([...crews(), actor('a3', 'officer', 0.3)], [prop('p1', BOMB, 0.45)]);
    expect(ids(clearedOut(officer, D, { sceneMs: MS, kept: none, enough }).params)).toEqual(['a3']);
    // One who comes on only for the shot's last quarter is not enough: the crews stay with him.
    const late = scene([...crews(), actor('a3', 'officer', 0.3, { enter: { atMs: MS * 0.75, from: 'left' } })], [prop('p1', BOMB, 0.45)]);
    expect(ids(clearedOut(late, D, { sceneMs: MS, kept: none, enough }).params)).toEqual(['a1', 'a2', 'a3']);
  });

  it('the count says how many left', () => {
    const check = dangerCheck([], [{ danger: { ...D, watchers: [], cleared: 2 } }, { danger: { ...D, cleared: 1 } }, {}]);
    expect(check.ok).toBe(true);
    expect(check.detail).toContain('2 scene(s) with a danger on stage; 3 person(s) left out of its place');
  });
});

describe('DANGER-4: the scene builder', () => {
  const planned = (id: string, i: number, p: RenderStageParams, o: Partial<PlannedScene> = {}): PlannedScene => ({ id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [], ...o }) as PlannedScene;
  const people = () => [actor('a1', 'crew-1', 0.75), actor('a2', 'officer', 0.3)];
  /** The boxes set down in SH001 by the officer, who handles them; SH002 staged without them, the place carrying them in. */
  const story = (named?: string[]) => [
    planned('SH001', 0, scene(people(), [prop('p1', BOMB, 0.45)]), { danger: { ...D, watchers: ['a1'] }, handlers: ['officer'] }),
    planned('SH002', 1, scene(people(), []), { handlers: ['officer'], ...(named ? { named } : {}) }),
  ];
  const build = (shots: PlannedScene[]) =>
    buildScenes({ planned: shots, has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'cartoon', spriteAspect: () => 0.5, places: { rooms: new Map(), vehicles: new Map() } });
  const at = (built: ReturnType<typeof build>, i: number) => built.final[i]!.params as RenderStageParams;

  it('a crew member the next shot does not name leaves the boxes the place carries into it; the officer handling them stays', () => {
    const built = build(story([]));
    const two = at(built, 1);
    expect(two.props.map((p) => p.sprite)).toContain(BOMB);
    expect(built.dangers?.get('SH002')).toMatchObject({ watchers: [], cleared: 1 });
    expect(built.reports.find((r) => r.id === 'SH002')!.notes.some((n) => n.includes(CLEARED_NOTE))).toBe(true);
    const crew = two.actors.find((a) => a.id === 'a1');
    // Gone from the shot, or walking off at its start (the walk at a cut).
    if (crew) expect(crew.exit?.atMs ?? Infinity).toBeLessThan(MS / 2);
    expect(two.actors.find((a) => a.id === 'a2')).toBeDefined();
  });

  it('named, they stay, kept back as before; by a numbered copy of theirs too; without the plan saying, all stay', () => {
    for (const named of [['crew-1'], ['crew']]) {
      const built = build(story(named));
      expect(built.dangers?.get('SH002')?.cleared ?? 0).toBe(0);
      expect(at(built, 1).actors.find((a) => a.id === 'a1')?.exit).toBeUndefined();
    }
    expect(build(story()).dangers?.get('SH002')?.cleared ?? 0).toBe(0);
  });
});

describe('KI-887: the scene builder never empties a shot for a danger where the channel wants people in every shot', () => {
  const planned = (id: string, i: number, p: RenderStageParams, o: Partial<PlannedScene> = {}): PlannedScene => ({ id, shotKey: id, startMs: i * MS, endMs: (i + 1) * MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [], ...o }) as PlannedScene;
  /** The boxes set down in SH001 by the officer, who handles them and leaves; SH002 is the crew alone with them, unnamed. */
  const story = () => [
    planned('SH001', 0, scene([actor('a1', 'crew-1', 0.75), actor('a2', 'officer', 0.3, { exit: { atMs: MS - 1000, to: 'left' } })], [prop('p1', BOMB, 0.45)]), { danger: { ...D, watchers: ['a1'] }, handlers: ['officer'] }),
    planned('SH002', 1, scene([actor('a1', 'crew-1', 0.75)], []), { named: [] }),
  ];
  const build = (people: boolean) =>
    buildScenes({ planned: story(), has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'cartoon', spriteAspect: () => 0.5, places: { rooms: new Map(), vehicles: new Map() }, ...(people ? { people } : {}) });
  const two = (built: ReturnType<typeof build>) => built.final[1]!.params as RenderStageParams;

  it('the crew alone with the boxes stays, kept back, and the row says why', () => {
    const built = build(true);
    expect(two(built).props.map((p) => p.sprite)).toContain(BOMB);
    expect(built.dangers?.get('SH002')?.cleared ?? 0).toBe(0);
    expect(presentShare(two(built), MS)).toBeGreaterThanOrEqual(PEOPLE_MIN_SHARE);
    expect(built.reports.find((r) => r.id === 'SH002')!.notes.some((n) => n.includes(STAYED_NOTE))).toBe(true);
  });

  it('a channel without the people rule leaves them out as before', () => {
    const built = build(false);
    expect(built.dangers?.get('SH002')).toMatchObject({ cleared: 1 });
    expect(built.reports.find((r) => r.id === 'SH002')!.notes.some((n) => n.includes(CLEARED_NOTE))).toBe(true);
  });
});

describe('DANGER-4: whom the plan says a shot needs', () => {
  const shot = (key: string, speaks: string | null = null): ShotInput =>
    ({
      key,
      sectionKey: 'SC01',
      startMs: 0,
      endMs: 4000,
      treatment: 'CINEMATIC_RECONSTRUCTION',
      infoClass: 'RECONSTRUCTION',
      spec: {
        purpose: 'p',
        description: 'The bomb technicians check the boxes (test).',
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
      subjects: [
        { subjectKey: 'S-CREWS', detail: { role: 'SECONDARY', action: 'waits', interactions: [], likeness: 'PERIOD_GENERIC', speaks: speaks === 'S-CREWS' ? { kind: 'INVENTED', claimKey: null } : null } },
        { subjectKey: 'S-TECHS', detail: { role: 'PRIMARY', action: 'checks the boxes', interactions: [], likeness: 'PERIOD_GENERIC', speaks: null } },
      ],
      beatFunctions: [],
      beatTitle: null,
      sourcedImage: null,
    }) as ShotInput;
  const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
  const CREWS = subject('S-CREWS', { name: 'the police helicopter crews at Myttinge', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
  const TECHS = subject('S-TECHS', { name: 'the bomb technicians', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
  const wordsOf = (text: string): StageWord[] => text.split(' ').map((t, i) => ({ id: `w${i + 1}`, text: t, startMs: i * 400 + 100, endMs: i * 400 + 400 }));
  const person = (k: string) => ({ key: k, name: k, description: `the library's ${k}`, basis: 'GENERIC' as const, nameLabel: false, poses: [] });
  const library: CastIndex = {
    characters: [person('crew-1'), person('task-force-officer'), { ...person('guide-1'), basis: 'FICTION' as const }],
    props: [{ key: 'decoy-plastic-box', name: 'Decoy box', description: 'a black plastic box with wires taped to it' }],
    sets: [{ key: 'hangar', name: 'Hangar', description: 'a police helicopter hangar' }],
  };
  type Actor = SceneOutput['actors'][number];
  const act = (id: string, character: string, x: number, subjectKey: string | null): Actor => ({ id, character, subjectKey, x, height: 0.6, flip: false, enter: { at: 'w1', from: 'none' }, exit: null, poses: [], talk: [], hops: [], sizeGate: null }) as unknown as Actor;
  const sc: SceneOutput = { shotKey: 'SH046', set: 'hangar', colour: null, actors: [act('a1', 'task-force-officer', 0.34, 'S-TECHS'), act('a2', 'crew-1', 0.7, 'S-CREWS')], props: [], pops: [], shapes: [], camera: [] } as unknown as SceneOutput;
  const none = (c: unknown) => checkNewCast({ characters: [], poses: [], props: [], sets: [] }, c as never, []);
  const named = (text: string, guide: unknown = sayWhat, o: { speaks?: string; also?: Actor[] } = {}) => {
    const ctx = { shots: [shot('SH046', o.speaks)], subjects: [CREWS, TECHS], words: wordsOf(text), cast: library, guide, plan: null };
    const r = stageFromChoreography({ ...sc, actors: [...sc.actors, ...(o.also ?? [])] }, shot('SH046', o.speaks), ctx as never, none(ctx));
    if (!r.ok) throw new Error(r.reasons.join('; '));
    return r.named;
  };

  it('story 1: SH046 names the crews, so the crew stays; SH004 names neither group', () => {
    expect(named('Reportedly the crews judged it too dangerous to fetch the aircraft')).toEqual(['crew-1']);
    expect(named("Behind that door sit Stockholm's police helicopters Both of them")).toEqual([]);
    expect(named('The bomb technicians arrive at last')).toEqual(['task-force-officer']);
  });

  it('one who speaks in the shot, and the channel\'s guide, are needed though the narration does not name them', () => {
    const quiet = "Behind that door sit Stockholm's police helicopters Both of them";
    expect(named(quiet, sayWhat, { speaks: 'S-CREWS' })).toEqual(['crew-1']);
    expect(named(quiet, sayWhat, { also: [act('a3', 'guide-1', 0.5, null)] })).toEqual(['guide-1']);
  });

  it('none said without staging rules', () => {
    expect(named('Reportedly the crews judged it too dangerous', null)).toBeUndefined();
  });
});

describe('DANGER-4: no way on or off past a danger', () => {
  const walksOn = (side: 'left' | 'right', x = 0.8, id = 'a1') => actor(id, 'crew-1', x, { enter: { atMs: 500, from: side } });
  const walksOff = (side: 'left' | 'right', x = 0.8) => actor('a1', 'crew-1', x, { enter: { atMs: 0, from: 'here' }, exit: { atMs: 2000, to: side } });

  it('a watcher walking on or off by the side beyond a danger lying there goes past it; by the near side, they do not', () => {
    const p = scene([], [prop('p1', BOMB, 0.5)]);
    expect([walksOn('left'), walksOn('right'), walksOff('left'), walksOff('right')].map((a) => walksPastDanger(p, D, a))).toEqual([true, false, true, false]);
    // Not walking on or off at all.
    expect(walksPastDanger(p, D, actor('a1', 'crew-1', 0.8))).toBe(false);
  });

  it('not one handling it, nor past one brought on after they went by, nor past anything else', () => {
    expect(walksPastDanger(scene([], [prop('p1', BOMB, 0.5)]), D, walksOn('left', 0.8, 'o1'))).toBe(false);
    expect(walksPastDanger(scene([], [prop('p1', BOMB, 0.5, 500 + ARRIVE_MS + 100)]), D, walksOn('left'))).toBe(false);
    expect(walksPastDanger(scene([], [prop('p1', 'cast/props/crate.png', 0.5)]), D, walksOn('left'))).toBe(false);
    expect(walksPastDanger(scene([], [prop('p1', BOMB, 0.5)]), undefined, walksOn('left'))).toBe(false);
  });

  it('one popping up comes on by the far side where the near one passes a danger, or pops up as before with the note why', () => {
    const at = (x: number) => actor('a1', 'crew-1', x, { enter: { atMs: 1500, from: 'none' } });
    const one = scene([at(0.3)], [prop('p1', BOMB, 0.15)]);
    const pop = [{ index: 0, early: false, newAtCut: true }];
    const past = (p: RenderStageParams) => (q: StageActor) => walksPastDanger(p, D, q);
    expect(noPopIns(one, MS, pop, { motion: 'cartoon' }).params.actors[0]!.enter).toEqual({ atMs: 1500, from: 'left' });
    expect(noPopIns(one, MS, pop, { motion: 'cartoon', past: past(one) }).params.actors[0]!.enter).toEqual({ atMs: 1500, from: 'right' });
    const both = scene([at(0.5)], [prop('p1', BOMB, 0.15), prop('p2', BOMB, 0.85)]);
    const r = noPopIns(both, MS, pop, { motion: 'cartoon', past: past(both) });
    expect([r.params, r.notes]).toEqual([both, ['1 person(s) still pop up from nothing where they stand: no way on clear of the people here and of a danger they keep away from (KI-827)']]);
  });

  it('one back on after going off in the shot before, or going off rather than shrink away, takes the far side; or as before, with the note why', () => {
    const past = (p: RenderStageParams) => (q: StageActor) => walksPastDanger(p, D, q);
    // Back on (KI-812): they went off by the left in the shot before; the left way back passes the boxes.
    const last = scene([actor('a1', 'crew-1', 0.3, { exit: { atMs: 2000, to: 'left' } })], []);
    const back = (p: RenderStageParams) => walkBackOn(p, MS, last, [0], { motion: 'cartoon', past: past(p) });
    const returns = (x: number) => actor('a1', 'crew-1', x, { enter: { atMs: 200, from: 'none' } });
    expect(back(scene([returns(0.3)], [prop('p1', BOMB, 0.15)])).params.actors[0]!.enter).toEqual({ atMs: 200, from: 'right' });
    expect(back(scene([returns(0.5)], [prop('p1', BOMB, 0.15), prop('p2', BOMB, 0.85)])).notes).toEqual([
      '1 person(s) who went off in the shot before pop up again where they stand: no way on clear of the people here and of a danger they keep away from (KI-812)',
    ]);
    // Off (KI-828): shrinking away 2 s in, the cut after flagging them were they to stay.
    const off = (p: RenderStageParams) => noPopAways(p, MS, [{ index: 0, late: false, flaggedAtCut: true }], { motion: 'cartoon', past: past(p) });
    const goes = (x: number, o: Partial<StageActor> = {}) => actor('a1', 'crew-1', x, { exit: { atMs: 2000, to: 'none' }, ...o });
    expect(off(scene([goes(0.3)], [prop('p1', BOMB, 0.15)])).params.actors[0]!.exit).toMatchObject({ to: 'right' });
    expect(off(scene([goes(0.5)], [prop('p1', BOMB, 0.15), prop('p2', BOMB, 0.85)])).notes).toEqual([
      '1 person(s) still shrink away to nothing where they stand: no way off clear of the people here and of a danger they keep away from (KI-828)',
    ]);
    // One who came on past it already goes as before: the rule makes no new walk past one, and undoes none.
    expect(off(scene([goes(0.3, { enter: { atMs: 0, from: 'left' } })], [prop('p1', BOMB, 0.15)])).params.actors[0]!.exit).toMatchObject({ to: 'left' });
  });
});

describe('DANGER-4: no one pops up from nothing for a hop as they come on', () => {
  const pop = [{ index: 0, early: false, newAtCut: true }];
  const hopping = (hops: number[]) => scene([actor('a1', 'crew-1', 0.75, { enter: { atMs: 1500, from: 'none' }, hops })], []);

  it('they walk on hopping as they arrive instead, where nothing else gets them on', () => {
    const r = noPopIns(hopping([1500, 3000]), MS, pop, { motion: 'cartoon' });
    expect(r.params.actors[0]).toMatchObject({ enter: { atMs: 1500, from: 'right' }, hops: [1500 + ARRIVE_MS, 3000] });
    expect(r.notes).toEqual(['1 person(s) walk on rather than pop up from nothing where they stand (KI-827)']);
  });

  it('left out where it would run into a hop of theirs; kept where they can be there from the cut; a calm stage draws none', () => {
    expect(noPopIns(hopping([1500, 2300]), MS, pop, { motion: 'cartoon' }).params.actors[0]).toMatchObject({ enter: { atMs: 1500, from: 'right' }, hops: [2300] });
    // There from the cut is tried before a walk on that moves their hop.
    expect(noPopIns(hopping([1500, 3000]), MS, [{ ...pop[0]!, newAtCut: false }], { motion: 'cartoon' }).params.actors[0]).toMatchObject({ enter: { atMs: 0, from: 'here' }, hops: [1500, 3000] });
    expect(noPopIns(hopping([1500, 3000]), MS, pop, { motion: 'calm' }).params.actors[0]).toMatchObject({ enter: { atMs: 1500, from: 'right' }, hops: [1500, 3000] });
    // Going within a hop's length of arriving: the hop is left out rather than cut short by their going.
    const going = scene([actor('a1', 'crew-1', 0.75, { enter: { atMs: 1500, from: 'none' }, hops: [1500], exit: { atMs: 1500 + ARRIVE_MS + 250, to: 'right' } })], []);
    expect(noPopIns(going, MS, pop, { motion: 'cartoon' }).params.actors[0]).toMatchObject({ enter: { atMs: 1500, from: 'left' }, hops: [] });
  });
});

describe('DANGER-4: the builder gives each way on and off the danger in its shot', () => {
  const planned = (id: string, p: RenderStageParams, o: Partial<PlannedScene> = {}): PlannedScene => ({ id, shotKey: id, startMs: 0, endMs: MS, template: 'stage', params: p, source: 'choreography', notes: [], needs: [], fallback: null, fallbackReasons: [], ...o });
  const build = (shot: PlannedScene) =>
    buildScenes({ planned: [shot], has: () => true, anchorPath: null, ambient: new Map(), surfaces: new Map(), maxHold: 60_000, motion: 'calm', spriteAspect: () => 0.5 });
  const mechanic = (o: Partial<StageActor>) => actor('a2', 'mechanic', 0.7, o);
  const danger = { danger: { ...D, watchers: ['a2'] } };
  const of = (b: ReturnType<typeof build>) => (b.final[0]!.params as RenderStageParams).actors.find((a) => a.id === 'a2')!;

  it('one popping up beside the boxes, the officer on the far side, is there from the cut rather than walk on past them', () => {
    const p = scene([actor('a1', 'officer', 0.3), mechanic({ enter: { atMs: 1500, from: 'none' } })], [prop('p1', BOMB, 0.85)]);
    expect(of(build(planned('SH001', p))).enter).toEqual({ atMs: 1500, from: 'right' });
    expect(of(build(planned('SH001', p, danger))).enter).toEqual({ atMs: 0, from: 'here' });
  });

  it('one shrinking away beside them stays to the end of the shot rather than walk off past them', () => {
    const p = scene([actor('a1', 'officer', 0.3), mechanic({ exit: { atMs: 2000, to: 'none' } })], [prop('p1', BOMB, 0.85)]);
    expect(of(build(planned('SH001', p))).exit).toEqual({ atMs: 2000, to: 'right' });
    expect(of(build(planned('SH001', p, danger))).exit).toBeUndefined();
  });
});
