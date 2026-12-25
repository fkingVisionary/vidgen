import { sayWhatGuide } from '@docengine/channel';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { ChannelStyleGuideContent, NewChannelGuideContent, historyEconomicsGuide, type ShotSpec } from '@docengine/core';
import { subject } from '@docengine/storyboard/testing';
import { describe, expect, it } from 'vitest';
import { INFORMATION_CHECKS } from '../sfx/checks.ts';
import { SHOTS_A_STAGED_POSE, estimateRender, expectedNeeds, secondMemberNeeds, stagedPoseNeeds } from './estimate.ts';
import type { RenderInputs } from './inputs.ts';
import { planTold } from './direction.ts';
import {
  LEFT_OUT_NOTE,
  PAIR,
  SECOND_MEMBERS_MAX,
  SECOND_MEMBER_NOTE,
  SECOND_MEMBER_POSES,
  UNDRAWN_POSE_NOTE,
  askForStagedPoses,
  checkNewCast,
  genericExtrasOf,
  groupSubject,
  groupsCheck,
  isSecondMember,
  planScenes,
  posesTold,
  secondMembersOf,
  stageFromChoreography,
  type RequestedCast,
} from './plan.ts';
import { ONE_DRAWING_RULE, planBrief } from './prompts.ts';
import { castHelpOf } from './staging.ts';
import type { ChoreographyOutput, SceneOutput } from './schemas.ts';
import type { CastIndex, CastPlan, CastPlanCharacter, ExtraPeople, ShotInput, StageWord } from './types.ts';

/**
 * GROUP-1 (KI-834). Story 1's fourth render, put through today's plan: the choreographer had staged two robbers, two
 * depot workers, two officers, but the plan held one person for each group (the masked man plays the robbers), the art
 * director's plan refuses a new person of the story, and STAGE-1 left the repeat out: the masked man stood alone for the
 * gang in 18 shots, the depot worker alone for the staff in 17. Code now draws a second member of the group for a
 * person staged twice in a shot of a group they play, and plays the repeat by it.
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const history = historyEconomicsGuide('2026-12-01T00:00:00.000Z');

function spec(o: Partial<ShotSpec> = {}): ShotSpec {
  return {
    purpose: 'p',
    description: 'A shot of the depot robbery (test).',
    composition: 'c',
    shotType: 'WIDE',
    camera: { angle: 'eye level', lens: null },
    movement: { motion: null, intensity: 'LOW', note: '' },
    environment: { subjectKey: null, description: 'A flat depot roof with a glass pyramid' },
    objects: [],
    lighting: 'night',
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
    ...o,
  };
}
const detail = { role: 'PRIMARY' as const, action: 'acts', interactions: [], likeness: 'PERIOD_GENERIC' as const, speaks: null };

const MASKED = subject('S-MASKED', { name: 'a masked man', kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'DOCUMENTED' });
const ROBBERS = subject('S-ROBBERS', { name: 'the robbers', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
const STAFF = subject('S-STAFF', { name: 'the 21 G4S staff in the building', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
const COURIERS = subject('S-COURIERS', { name: 'the couriers', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
const CREWS = subject('S-CREWS', { name: 'the helicopter crews', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
const OFFICER = subject('S-OFFICER', { name: 'a police officer', kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'DOCUMENTED' });
const TASK = subject('S-TASK', { name: 'officers of the task force', kind: 'CHARACTER', basis: 'DOCUMENTED' });
const JUDGES = subject('S-JUDGES', { name: 'the appeal judges', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
const PILOT = subject('S-PILOT', { name: 'the pilot', kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'DOCUMENTED' });
const HELI = subject('S-HELI', { name: 'The stolen helicopter', kind: 'VEHICLE', basis: 'RECONSTRUCTION' });
const subjects = [MASKED, ROBBERS, STAFF, COURIERS, CREWS, OFFICER, TASK, JUDGES, PILOT, HELI];

const words: StageWord[] = Array.from({ length: 4 }, (_, i) => ({ id: `w${i + 1}`, text: `word${i + 1}`, startMs: i * 1000 + 100, endMs: i * 1000 + 800 }));
const shot = (key: string, subjectKeys: readonly string[], o: Partial<ShotInput> = {}): ShotInput => ({
  key,
  sectionKey: 'SC01',
  startMs: 0,
  endMs: 4000,
  treatment: 'CINEMATIC_RECONSTRUCTION',
  infoClass: 'RECONSTRUCTION',
  spec: spec(),
  subjects: subjectKeys.map((k) => ({ subjectKey: k, detail })),
  beatFunctions: [],
  beatTitle: null,
  sourcedImage: null,
  ...o,
});
const ROOF = shot('SH001', ['S-ROBBERS']);
const LADDER = shot('SH002', ['S-ROBBERS']);
const VAULT = shot('SH003', ['S-STAFF']);
const GATE = shot('SH004', ['S-COURIERS']);
const HANGAR = shot('SH005', ['S-CREWS']);
const ALONE = shot('SH006', ['S-MASKED']);
const STREET = shot('SH007', ['S-TASK']);
const COURT = shot('SH008', ['S-JUDGES']);
const COCKPIT = shot('SH009', ['S-PILOT']);
const shots = [ROOF, LADDER, VAULT, GATE, HANGAR, ALONE, STREET, COURT, COCKPIT];

const person = (key: string, poses: string[] = []) => ({ key, name: key, description: `the library's ${key}`, basis: 'GENERIC' as const, nameLabel: false, poses });
const library: CastIndex = {
  characters: [person('masked-man', ['kneel', 'carry', 'climb', 'crouch', 'run', 'look', 'point', 'wave', 'duck', 'haul']), person('staff-member'), person('crew-1', ['peer']), person('crew-2'), person('officer'), person('judge')],
  props: [],
  sets: [{ key: 'depot-roof', name: 'Depot roof', description: 'a flat depot roof with a glass pyramid' }],
};
const character = (key: string, subjectKey: string | null, alsoPlays: string[], o: Partial<CastPlanCharacter> = {}): CastPlanCharacter => ({
  key,
  name: key,
  subjectKey,
  ...(alsoPlays.length ? { alsoPlays } : {}),
  basis: 'GENERIC',
  reuse: true,
  description: 'A man, the unidentified gang member who carries the decoy boxes',
  costume: 'Charcoal black balaclava with one eye slit, dark grey zipped jacket, charcoal black trousers',
  features: 'Man, lean and hunched, short dark hair',
  role: key,
  genericFigure: null,
  group: null,
  ...o,
});
const basePlan = (o: Partial<CastPlan> = {}): CastPlan => ({
  source: 'ai',
  period: 'Stockholm, 2009',
  characters: [
    character('masked-man', 'S-MASKED', ['S-ROBBERS']),
    character('staff-member', 'S-STAFF', ['S-COURIERS'], { description: 'A woman, a generic unidentifiable cash-depot worker who counts money', costume: 'Plain dark grey work fleece over a warm cream shirt, navy trousers', features: 'Woman in her forties, brown hair in a low ponytail' }),
    character('crew-1', 'S-CREWS', []),
    character('crew-2', 'S-CREWS', []),
    character('officer', 'S-OFFICER', ['S-TASK'], { description: 'A man, a generic Stockholm police officer', costume: 'Navy peaked cap, navy uniform jacket', features: 'Man in his twenties' }),
    character('judge', 'S-JUDGES', [], { description: 'A man, a generic judge at the bench', costume: 'Plain dark grey suit, white shirt', features: 'Man in his forties, short dark beard' }),
  ],
  props: [],
  sets: [{ key: 'depot-roof', name: 'Depot roof', description: 'a flat depot roof with a glass pyramid', reuse: true, shots: shots.map((s) => s.key) }],
  unseen: [{ subjectKey: 'S-PILOT', name: 'the pilot', why: 'never shown', characters: ['pilot'] }],
  notes: [],
  ...o,
});
const plan = basePlan();
type Ctx = { shots: ShotInput[]; subjects: typeof subjects; words: StageWord[]; cast: CastIndex; guide: typeof sayWhat; plan: CastPlan | null; extras?: ExtraPeople };
const ctx: Ctx = { shots, subjects, words, cast: library, guide: sayWhat, plan };

type Actor = SceneOutput['actors'][number];
const actor = (id: string, character: string, x: number, poses: string[] = []): Actor => ({ id, character, subjectKey: null, x, height: 0.6, flip: false, enter: { at: 'w1', from: 'left' }, exit: null, poses: poses.map((pose, i) => ({ pose, at: `w${Math.min(4, i + 2)}` })), talk: [], hops: [], sizeGag: false });
const scene = (s: ShotInput, actors: Actor[]): SceneOutput => ({ shotKey: s.key, set: 'depot-roof', colour: null, actors, props: [], pops: [], shapes: [], camera: [] });
const twice = (s: ShotInput, key: string, poses: string[] = []): SceneOutput => scene(s, [actor('a1', key, 0.3), actor('a2', key, 0.6, poses)]);
const requested = (scenes: SceneOutput[], c: Ctx = ctx, notes: string[] = []): RequestedCast => {
  const req = checkNewCast({ characters: [], poses: [], props: [], sets: [] }, c, notes);
  secondMembersOf(scenes, c, req, notes);
  return req;
};
const stage = (sc: SceneOutput, s: ShotInput, req: RequestedCast, c: Ctx = ctx) => {
  const r = stageFromChoreography(sc, s, c, req);
  if (!r.ok) throw new Error(r.reasons.join('; '));
  return { on: r.params.actors.map((a) => a.poses[0]!.sprite.split('/').at(-2)!), sprites: r.params.actors.map((a) => a.poses.map((p) => p.sprite)), needs: r.needs, notes: r.notes, unknown: r.unknown };
};
const membersOf = (req: RequestedCast) => req.extras.filter(isSecondMember);

describe('GROUP-1: a second member of a group a shot needs two of', () => {
  it('draws one second robber for the masked man staged twice in shots of the robbers, in his clothes in another shade', () => {
    const notes: string[] = [];
    const req = requested([twice(ROOF, 'masked-man'), twice(LADDER, 'masked-man')], ctx, notes);
    const [m, ...rest] = membersOf(req);
    expect(rest).toEqual([]);
    expect(m).toMatchObject({ key: 'masked-man-2', name: 'Robber 2', subjectKey: 'S-ROBBERS', basis: 'GENERIC', reuse: false, group: `${PAIR}masked-man`, costume: plan.characters[0]!.costume });
    expect(m).not.toHaveProperty('alsoPlays');
    expect(m!.description).toMatch(/^one single robber, a man, /);
    expect(m!.description).toContain('the unidentified gang member who carries the decoy boxes');
    // Another build, face and age; never the first's own marks (a twin), never "from" the group's name.
    expect(m!.features).toContain('the same clothes in a lighter shade');
    expect(m!.features).not.toMatch(/lean and hunched|short dark hair/);
    expect(req.characters.get('masked-man-2')).toMatchObject({ kind: 'character', key: 'masked-man-2' });
    expect(req.groups.get(`${PAIR}masked-man`)).toEqual(['masked-man', 'masked-man-2']);
    expect(notes).toContain('"masked-man" was staged twice in 2 shot(s) of S-ROBBERS with no other member: new character "masked-man-2" (Robber 2) drawn as a second member of the robbers to play the repeats (one drawing per person)');
  });

  it('plays the repeat by the second member, a picture the scene needs; without it the repeat is left out (STAGE-1)', () => {
    const req = requested([twice(ROOF, 'masked-man')]);
    const r = stage(twice(ROOF, 'masked-man'), ROOF, req);
    expect(r.on).toEqual(['masked-man', 'masked-man-2']);
    expect(r.needs).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'character', key: 'masked-man-2' })]));
    expect(r.notes).toContain(`actor "a2": "masked-man" is already on stage: played by "masked-man-2", ${SECOND_MEMBER_NOTE} (never the same drawing twice in a scene)`);
    const before = stage(twice(ROOF, 'masked-man'), ROOF, checkNewCast({ characters: [], poses: [], props: [], sets: [] }, ctx, []));
    expect(before.on).toEqual(['masked-man']);
    expect(before.notes).toContain(`actor "a2": "masked-man" is already on stage and ${LEFT_OUT_NOTE} (never the same drawing twice in a scene)`);
  });

  it('a depot worker doubled in the staff shots gets a second woman of the staff, said to be no count or company', () => {
    const [m] = membersOf(requested([twice(VAULT, 'staff-member')]));
    expect(m).toMatchObject({ key: 'staff-member-2', name: 'Staff member 2', subjectKey: 'S-STAFF' });
    expect(m!.description).toMatch(/^one single staff member, a woman, /);
    expect(m!.description).not.toMatch(/21|G4S/);
    expect(m!.features).toContain('no beard or moustache');
  });

  it('draws none where another member of the group is free, nor for a shot of no group, nor for one it does not play', () => {
    // The crews have two members: the repeat is played by "crew-2".
    expect(membersOf(requested([twice(HANGAR, 'crew-1')]))).toEqual([]);
    expect(stage(twice(HANGAR, 'crew-1'), HANGAR, requested([twice(HANGAR, 'crew-1')])).on).toEqual(['crew-1', 'crew-2']);
    // The masked man alone (his own shot is no group's): no second masked man.
    expect(membersOf(requested([twice(ALONE, 'masked-man')]))).toEqual([]);
    // The judge staged twice in a robbers' shot plays none of it (KI-793 drops him anyway).
    expect(membersOf(requested([twice(ROOF, 'judge')]))).toEqual([]);
    // A numbered sibling cast for another group is no free member: the staff worker gets a second of her own.
    const workers = { ...ctx, plan: basePlan({ characters: [...plan.characters, character('worker-1', 'S-STAFF', []), character('worker-2', 'S-COURIERS', [])] }) };
    expect(membersOf(requested([twice(VAULT, 'worker-1')], workers)).map((m) => m.key)).toEqual(['worker-3']);
    expect(membersOf(requested([twice(GATE, 'worker-2')], workers)).map((m) => m.key)).toEqual(['worker-3']);
    // A group named by its name alone (no castKind) is a group.
    expect(membersOf(requested([twice(STREET, 'officer')])).map((m) => m.key)).toEqual(['officer-2']);
  });

  it('never for a person the video never shows, the guide (FICTION), or where people may not be added or no plan is made', () => {
    const hidden = { ...ctx, plan: basePlan({ unseen: [{ subjectKey: 'S-PILOT', name: 'the pilot', why: 'never shown', characters: ['masked-man'] }] }) };
    expect(membersOf(requested([twice(ROOF, 'masked-man')], hidden))).toEqual([]);
    const fiction = { ...ctx, plan: basePlan({ characters: [character('masked-man', 'S-MASKED', ['S-ROBBERS'], { basis: 'FICTION' })] }) };
    expect(membersOf(requested([twice(ROOF, 'masked-man')], fiction))).toEqual([]);
    // A group the video never shows is no group of the shot.
    const hiddenGroup = { ...ctx, plan: basePlan({ unseen: [{ subjectKey: 'S-JUDGES', name: 'the appeal judges', why: 'never shown', characters: [] }] }) };
    expect(membersOf(requested([twice(COURT, 'judge')], hiddenGroup))).toEqual([]);
    expect(membersOf(requested([twice(COURT, 'judge')])).map((m) => m.key)).toEqual(['judge-2']);
    expect(membersOf(requested([twice(ROOF, 'masked-man')], { ...ctx, guide: history }))).toEqual([]);
    expect(membersOf(requested([twice(ROOF, 'masked-man')], { ...ctx, plan: null }))).toEqual([]);
  });

  it('at most SECOND_MEMBERS_MAX a render, the most doubled first; the rest noted and left out as before', () => {
    expect(SECOND_MEMBERS_MAX).toBe(3);
    const notes: string[] = [];
    const scenes = [twice(ROOF, 'masked-man'), twice(LADDER, 'masked-man'), twice(VAULT, 'staff-member'), twice(STREET, 'officer'), twice(COURT, 'judge')];
    const req = requested(scenes, ctx, notes);
    // Masked man (2 shots) first; then the rest by key, one shot each: judge, officer; the staff worker is left out.
    expect(membersOf(req).map((m) => m.key)).toEqual(['masked-man-2', 'judge-2', 'officer-2']);
    expect(notes).toContain('"staff-member" was staged twice in 1 shot(s) of S-STAFF with no other member: this render already draws 3 second members, its repeats are left out');
  });

  it('a second member plays only its group: a stranger elsewhere, and never the repeat of a shot of a group it does not play', () => {
    const req = requested([twice(VAULT, 'staff-member')]);
    // The staff worker also plays the couriers; her second plays only the staff: at the gate her repeat is left out.
    const gate = stage(twice(GATE, 'staff-member'), GATE, req);
    expect(gate.on).toEqual(['staff-member']);
    expect(gate.notes.some((n) => n.includes(LEFT_OUT_NOTE))).toBe(true);
    // Staged by key in the couriers' shot, the second member is dropped as a stranger (KI-793), and the shot sent back.
    const asked = stage(scene(GATE, [actor('a1', 'staff-member', 0.3), actor('a2', 'staff-member-2', 0.6)]), GATE, req);
    expect(asked.on).toEqual(['staff-member']);
    expect(asked.unknown).toEqual([{ actor: 'a2', character: 'staff-member-2', plays: ['S-STAFF'] }]);
  });

  it('a group doubled in two group shots is cast for the one doubled most, also playing the other', () => {
    // The couriers' shot first: the group doubled most decides, not the first met.
    const scenes = [twice(GATE, 'staff-member'), twice(VAULT, 'staff-member'), twice(shot('SH010', ['S-STAFF']), 'staff-member')];
    const [m] = membersOf(requested(scenes, { ...ctx, shots: [...shots, shot('SH010', ['S-STAFF'])] }));
    expect(m).toMatchObject({ subjectKey: 'S-STAFF', alsoPlays: ['S-COURIERS'] });
  });

  it('a re-staging carries the second member on: its pair again, no second drawn twice, not counted as a generic extra', () => {
    const first = requested([twice(ROOF, 'masked-man')]);
    const added = first.extras;
    const again = requested([twice(LADDER, 'masked-man')], { ...ctx, extras: { limit: 2, added } });
    expect(membersOf(again).map((m) => m.key)).toEqual(['masked-man-2']);
    expect(again.groups.get(`${PAIR}masked-man`)).toEqual(['masked-man', 'masked-man-2']);
    expect(genericExtrasOf(again.extras)).toEqual([]);
    // Three of the masked man with his second on stage: no second member of him again; the third is left out.
    const notes: string[] = [];
    const three = scene(LADDER, [actor('a1', 'masked-man', 0.2), actor('a2', 'masked-man', 0.4), actor('a3', 'masked-man', 0.6), actor('a4', 'masked-man-2', 0.8)]);
    const crowd = requested([three], { ...ctx, extras: { limit: 2, added } }, notes);
    expect(membersOf(crowd).map((m) => m.key)).toEqual(['masked-man-2']);
    expect(notes).toEqual([]);
    const r = stage(three, LADDER, crowd);
    expect(r.on).toEqual(['masked-man', 'masked-man-2']);
    expect(r.notes.filter((n) => n.includes(LEFT_OUT_NOTE))).toHaveLength(2);
    // The generic extras' limit is counted without it: two onlookers may still be added.
    const onlooker = (key: string): ChoreographyOutput['newCast']['characters'][number] => ({ key, name: 'Onlooker', subjectKey: null, basis: 'GENERIC', description: 'a passer-by', costume: 'a grey coat', features: 'short hair', role: 'onlooker', genericFigure: null });
    const withTwo = checkNewCast({ characters: [onlooker('onlooker-a'), onlooker('onlooker-b')], poses: [], props: [], sets: [] }, { ...ctx, extras: { limit: 2, added } }, []);
    expect(genericExtrasOf(withTwo.extras).map((c) => c.key)).toEqual(['onlooker-a', 'onlooker-b']);
  });

  it('a sent-back shot of its group lists the second member, no other shot does; it leaves the extras as many as before', () => {
    const [m] = membersOf(requested([twice(ROOF, 'masked-man')]));
    const help = castHelpOf({ shots, plan, extras: { limit: 2, added: [m!] }, missing: [], guide: sayWhat });
    expect(help.keys('SH001')).toContain('masked-man-2');
    expect(help.keys('SH003')).not.toContain('masked-man-2');
    expect(help.extras).toEqual({ limit: 2, left: 2 });
  });

  it('a second member an earlier render drew is reused from the library, never drawn again', () => {
    const lib = { ...library, characters: [...library.characters, person('masked-man-2', ['wave'])] };
    const notes: string[] = [];
    const req = requested([twice(ROOF, 'masked-man', ['wave'])], { ...ctx, cast: lib }, notes);
    expect(membersOf(req)).toEqual([expect.objectContaining({ key: 'masked-man-2', reuse: true, subjectKey: 'S-ROBBERS', group: `${PAIR}masked-man` })]);
    expect(req.characters.has('masked-man-2')).toBe(false);
    expect(notes.some((n) => n.includes('"masked-man-2" (masked-man-2), the second member an earlier render drew, plays the repeats'))).toBe(true);
    const r = stage(twice(ROOF, 'masked-man', ['wave']), ROOF, req, { ...ctx, cast: lib });
    expect(r.on).toEqual(['masked-man', 'masked-man-2']);
    expect(r.needs.filter((n) => n.key.startsWith('masked-man-2'))).toEqual([]);
    // A pose its library drawing has costs nothing: never one of the poses drawn for it.
    expect([...req.memberPoses!.get('masked-man-2')!]).toEqual([]);
    // A re-staging carries it on, still no new picture.
    const again = requested([], { ...ctx, cast: lib, extras: { limit: 2, added: req.extras } });
    expect(membersOf(again).map((m) => m.key)).toEqual(['masked-man-2']);
    expect(again.characters.has('masked-man-2')).toBe(false);
    expect(again.groups.get(`${PAIR}masked-man`)).toEqual(['masked-man', 'masked-man-2']);
    // One drawn earlier in the render, in the library by the time of a re-staging, is carried on too: no new picture.
    const [drawn] = membersOf(requested([twice(ROOF, 'masked-man')]));
    const later = requested([], { ...ctx, cast: lib, extras: { limit: 2, added: [drawn!] } });
    expect(membersOf(later).map((m) => m.key)).toEqual(['masked-man-2']);
    expect(later.characters.has('masked-man-2')).toBe(false);
  });

  it('draws the second member in the first’s poses its repeats use most, at most SECOND_MEMBER_POSES; another pose is dropped', () => {
    expect(SECOND_MEMBER_POSES).toBe(8);
    const poses = ['kneel', 'carry', 'climb', 'crouch', 'run', 'look', 'point', 'wave', 'duck'];
    // "kneel" in three scenes, "carry" and "wave" in two (once on an actor cast as the second member), the rest once
    // (then by name): "run", the ninth, is not drawn.
    const extra = [shot('SH011', ['S-ROBBERS']), shot('SH012', ['S-ROBBERS'])];
    const scenes = [
      twice(ROOF, 'masked-man', ['kneel', 'carry', 'climb', 'crouch']),
      twice(LADDER, 'masked-man', ['kneel', 'carry', 'run', 'look']),
      twice(extra[0]!, 'masked-man', ['kneel', 'point', 'wave', 'duck']),
      scene(extra[1]!, [actor('a1', 'masked-man', 0.3), actor('a2', 'masked-man-2', 0.6, ['wave'])]),
    ];
    const req = requested(scenes, { ...ctx, shots: [...shots, ...extra] });
    expect([...req.memberPoses!.get('masked-man-2')!]).toEqual(['kneel', 'carry', 'wave', 'climb', 'crouch', 'duck', 'look', 'point']);
    expect(poses.filter((p) => !req.memberPoses!.get('masked-man-2')!.has(p))).toEqual(['run']);
    const r = stage(scenes[1]!, LADDER, req);
    // The first's library poses are asked for the second (no description: painted from the pose's name).
    expect(r.needs).toEqual(expect.arrayContaining([{ kind: 'pose', key: 'masked-man-2/kneel', character: 'masked-man-2', pose: 'kneel', description: null }]));
    expect(r.sprites[1]).toContain('cast/characters/masked-man-2/kneel.png');
    expect(r.sprites[1]).not.toContain('cast/characters/masked-man-2/run.png');
    expect(r.notes).toContain(`actor "a2": pose "run" ${UNDRAWN_POSE_NOTE} "masked-man-2" (drawn in the ${SECOND_MEMBER_POSES} poses its repeats use most); dropped`);
  });

  it('planScenes draws the second member and hands it on with the render’s extras', () => {
    const outputs = [{ scenes: [twice(ROOF, 'masked-man'), twice(LADDER, 'masked-man')], newCast: { characters: [], poses: [], props: [], sets: [] } }];
    const planned = planScenes({ ...ctx, extras: { limit: 2, added: [] } }, outputs);
    expect(planned.extras?.map((c) => c.key)).toEqual(['masked-man-2']);
    const roof = planned.scenes.find((s) => s.shotKey === 'SH001')!;
    expect((roof.params as { actors: { poses: { sprite: string }[] }[] }).actors.map((a) => a.poses[0]!.sprite)).toEqual(['cast/characters/masked-man/base.png', 'cast/characters/masked-man-2/base.png']);
    expect(groupsCheck(planned.scenes)).toEqual({ name: 'groups', ok: true, detail: '2 scene(s) where a second member drawn in this render plays a repeat (SH001, SH002); 0 scene(s) where a repeat with no other member was left out' });
  });
});

describe('GROUP-1: what it says and counts', () => {
  it('the report counts the repeats played by a second member, those in a pose it lacks, and those left out (information)', () => {
    expect(INFORMATION_CHECKS).toContain('groups');
    const p = (id: string, notes: string[]) => ({ id, notes });
    const r = groupsCheck([p('SH001', [`x ${SECOND_MEMBER_NOTE} y`, `z ${UNDRAWN_POSE_NOTE} w`]), p('SH002', [`x ${LEFT_OUT_NOTE}`]), p('SH003', [])]);
    expect(r).toEqual({ name: 'groups', ok: false, detail: '1 scene(s) where a second member drawn in this render plays a repeat (SH001), 1 of them with a pose it is not drawn in (SH001); 1 scene(s) where a repeat with no other member was left out (SH002)' });
  });

  it('a group subject: a real group, or a character named as several', () => {
    expect(groupSubject(ROBBERS)).toBe(true);
    expect(groupSubject(TASK)).toBe(true);
    expect(groupSubject(MASKED)).toBe(false);
    // One person, whomever they belong to (KI-978): the noun of the name decides.
    for (const name of ['The leader of the robbers', 'The council clerk', 'Police officer 1']) {
      const one = subject('S-ONE', { name, kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'DOCUMENTED' });
      expect({ name, group: groupSubject(one) }).toEqual({ name, group: false });
    }
    // Nor is a real person ever a group, however their name ends.
    const real = { name: 'the late mr hastings', kind: 'CHARACTER', castKind: 'REAL_PERSON' } as const;
    expect(groupSubject(subject('S-REAL', { ...real, basis: 'DOCUMENTED' }))).toBe(false);
    expect(groupSubject(HELI)).toBe(false);
    expect(groupSubject(undefined)).toBe(false);
  });

  it('the staging rule asks for the same character twice where two of a group are needed, never a new person of the story', () => {
    expect(ONE_DRAWING_RULE).toContain('stage that character twice');
    expect(ONE_DRAWING_RULE).toContain('Never ask newCast.characters for a person of the story');
    expect(ONE_DRAWING_RULE).not.toContain('ask for the second as ONE new person');
  });

  it('a re-staging is told the second member, whom it is a second of and whom it plays', () => {
    const [m] = membersOf(requested([twice(ROOF, 'masked-man')]));
    const brief = planBrief(plan, library, { added: [m!], left: 2, limit: 2 });
    expect(brief).toContain('- character masked-man-2 — Robber 2 (plays S-ROBBERS) [GENERIC]: ');
    expect(brief).toContain('(a second member drawn in this video for masked-man: where a shot needs two of them, stage both keys, never one twice)');
    expect(brief).toContain('EXTRA PEOPLE: 2 of this video');
  });

  it('the estimate counts a second member and its poses for each group the story shows, at most three; none elsewhere', () => {
    const needs = secondMemberNeeds({ shots, subjects, guide: { content: sayWhat } });
    expect(needs.filter((n) => n.kind === 'character')).toHaveLength(3);
    expect(needs.filter((n) => n.kind === 'pose')).toHaveLength(3 * SECOND_MEMBER_POSES);
    expect(secondMemberNeeds({ shots: [ROOF], subjects, guide: { content: sayWhat } }).filter((n) => n.kind === 'character')).toHaveLength(1);
    expect(secondMemberNeeds({ shots: [ALONE, COCKPIT], subjects, guide: { content: sayWhat } })).toEqual([]);
    expect(secondMemberNeeds({ shots, subjects, guide: { content: history } })).toEqual([]);
    // In the render's estimate: a shot of the robbers costs one second member more than the same shot of one robber
    // (besides the people each is derived as).
    const inputs = (s: typeof subjects): RenderInputs => ({ shots: [ROOF], subjects: s, words, cast: library, guide: { channelId: 'channel', channelSlug: 'say-what', guideId: 'guide', version: 1, content: sayWhat }, storyboard: null, sourced: new Map(), notes: [] }) as unknown as RenderInputs;
    const ONE = subject('S-ROBBERS', { name: 'a lone robber', kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'DOCUMENTED' });
    const mock = createProviders(ALL_MOCK);
    const images = (s: typeof subjects) => estimateRender(inputs(s), mock, 'Test').newImages;
    const one = subjects.map((x) => (x.key === 'S-ROBBERS' ? ONE : x));
    const derived = expectedNeeds(inputs(subjects)).length - expectedNeeds(inputs(one)).length;
    expect(images(subjects) - images(one)).toBe(derived + 1 + SECOND_MEMBER_POSES);
  });

  it('KI-978: the estimate counts one pose staged but not asked for in four shots, where such a pose is drawn', () => {
    const story = Array.from({ length: 107 }, (_, i) => shot(`SH${i + 1}`, ['S-MASKED']));
    expect(stagedPoseNeeds({ shots: story, guide: { content: sayWhat } })).toHaveLength(
      Math.ceil(107 / SHOTS_A_STAGED_POSE),
    );
    expect(stagedPoseNeeds({ shots: story, guide: { content: sayWhat } }).every((n) => n.kind === 'pose')).toBe(true);
    expect(stagedPoseNeeds({ shots: story, guide: { content: history } })).toEqual([]);
    expect(stagedPoseNeeds({ shots: [], guide: { content: sayWhat } })).toEqual([]);
  });
});

describe('KI-978: every pose a scene stages is asked for', () => {
  type Answer = Parameters<typeof checkNewCast>[0];
  const pose = (character: string, pose: string, description: string | null = null): Answer['poses'][number] => ({
    character,
    pose,
    description,
  });
  /** The poses to draw after an answer's scenes, as `person/pose` and their words. */
  const drawn = (scenes: SceneOutput[], poses: Answer['poses'] = [], c: Ctx = ctx, notes: string[] = []) => {
    const req = checkNewCast({ characters: [], poses, props: [], sets: [] }, c, notes);
    secondMembersOf(scenes, c, req, notes);
    askForStagedPoses(scenes, req, c, notes);
    return new Map([...req.poses.values()].map((p) => [p.key, p.description]));
  };

  it('a walk, a point and a pose ordered for somebody else are among the poses to draw, with their words', () => {
    const notes: string[] = [];
    const scenes = [
      scene(VAULT, [actor('a1', 'staff-member', 0.4, ['walk', 'neutral', 'swing-hammer'])]),
      scene(ROOF, [actor('a1', 'masked-man', 0.3, ['point', 'swing-hammer', 'hold-rope'])]),
    ];
    const poses = drawn(
      scenes,
      [pose('masked-man', 'swing-hammer', 'both arms high, a heavy hammer over the head')],
      ctx,
      notes,
    );
    expect(Object.fromEntries(poses)).toEqual({
      'masked-man/swing-hammer': 'both arms high, a heavy hammer over the head',
      'staff-member/walk': null,
      'staff-member/swing-hammer': 'both arms high, a heavy hammer over the head',
      'masked-man/hold-rope': null,
    });
    // "point" is in the library already: nothing is asked for it.
    expect(notes).toEqual([
      'pose "staff-member/walk" staged but not asked for: added',
      'pose "staff-member/swing-hammer" staged but not asked for: added',
      'pose "masked-man/hold-rope" staged but not asked for: added',
    ]);
    const told = planScenes(ctx, [{ scenes, newCast: { characters: [], poses: [], props: [], sets: [] } }]);
    expect(told.scenes.flatMap((s) => s.needs.map((n) => n.key))).toEqual(
      expect.arrayContaining(['staff-member/walk', 'staff-member/swing-hammer', 'masked-man/swing-hammer']),
    );
    expect(posesTold(told.notes, told.scenes)).toBe(
      'poses: 4 staged but not asked for were added, 0 refused, 0 dropped for want of a drawing',
    );
  });

  it('a pose keeps what the person does, and what was cut from one is noted for the report to count', () => {
    const notes: string[] = [];
    const scenes = [scene(VAULT, [actor('a1', 'staff-member', 0.4, ['take-notes', 'show-card'])])];
    const poses = drawn(
      scenes,
      [
        pose('staff-member', 'take-notes', 'a pen in one hand and writing on a notepad'),
        pose('staff-member', 'show-card', 'holding up a card reading YES'),
      ],
      ctx,
      notes,
    );
    expect(Object.fromEntries(poses)).toEqual({
      'staff-member/take-notes': 'a pen in one hand and writing on a notepad',
      'staff-member/show-card': 'holding up a card',
    });
    expect(notes).toEqual([
      'new pose "staff-member/show-card": "reading YES" taken out of its words: nothing written is drawn',
    ]);
    // Counted with the plan's own, and once however many rounds asked for it.
    const cap = 'character "clerk": "with a logo" taken out of its words: nothing written is drawn';
    expect(planTold([cap], [...notes, ...notes])).toEqual(['writing taken out of the words of 2 drawing(s)']);
    expect(planTold([], notes)).toEqual(['writing taken out of the words of 1 drawing(s)']);
  });

  it('never for someone never shown, a key nobody has or somebody the scene leaves out, nor on another channel', () => {
    const scenes = [
      scene(COCKPIT, [actor('a1', 'pilot', 0.4, ['walk'])]),
      scene(VAULT, [actor('a1', 'nobody', 0.4, ['walk']), actor('a2', 'judge', 0.7, ['walk'])]),
    ];
    expect([...drawn(scenes).keys()]).toEqual([]);
    expect([
      ...drawn([scene(VAULT, [actor('a1', 'staff-member', 0.4, ['walk'])])], [], {
        ...ctx,
        guide: history as typeof sayWhat,
      }).keys(),
    ]).toEqual([]);
    expect(posesTold([], [])).toBeNull();
  });

  it('a second member keeps to the poses chosen for it', () => {
    const many = ['lift', 'drag', 'throw', 'dig', 'saw', 'push', 'pull', 'jump', 'crawl', 'lean'];
    const scenes = [
      ...many
        .slice(0, SECOND_MEMBER_POSES)
        .flatMap((p) => [twice(ROOF, 'masked-man', [p]), twice(LADDER, 'masked-man', [p])]),
      ...many
        .slice(SECOND_MEMBER_POSES)
        .map((p) => scene(ROOF, [actor('a1', 'masked-man', 0.3), actor('a2', 'masked-man-2', 0.6, [p])])),
    ];
    const keys = [...drawn(scenes).keys()].filter((k) => k.startsWith('masked-man-2/'));
    expect(keys.length).toBeLessThanOrEqual(SECOND_MEMBER_POSES);
    for (const p of many.slice(SECOND_MEMBER_POSES)) expect(keys).not.toContain(`masked-man-2/${p}`);
  });

  it('a pose is never refused for a letter, a badge or a screen in it, and loses only what would be written', () => {
    const table: [string, string | null][] = [
      ['holding a folded letter in one hand', 'holding a folded letter in one hand'],
      ['holding a blank newspaper open in both hands', 'holding a blank newspaper open in both hands'],
      ['holding up a plain blank badge', 'holding up a plain blank badge'],
      ['writing in a small notebook', 'writing in a small notebook'],
      ['head bent over a sheet of paper, reading it', 'head bent over a sheet of paper, reading it'],
      [
        'both hands on a keyboard, staring at a blank screen, no text',
        'both hands on a keyboard, staring at a blank screen',
      ],
      ['dials a number on an old phone', 'dials a number on an old phone'],
      ['reads the headline, shocked', 'reads the headline, shocked'],
      ["holding a card reading 'HELP'", 'holding a card'],
      ['no text, no letters', null],
      ['', ''],
    ];
    const notes: string[] = [];
    const req = checkNewCast(
      { characters: [], poses: table.map(([said], i) => pose('judge', `act-${i + 1}`, said)), props: [], sets: [] },
      ctx,
      notes,
    );
    expect(table.map((_, i) => req.poses.get(`judge/act-${i + 1}`)?.description)).toEqual(
      table.map(([, left]) => left),
    );
    expect(notes.filter((n) => n.includes('taken out of its words'))).toHaveLength(3);
    expect(notes.some((n) => n.includes('refused'))).toBe(false);
    // Everywhere else such a pose is refused as before.
    const before: string[] = [];
    const other = checkNewCast(
      { characters: [], poses: [pose('judge', 'letter', 'holding a folded letter in one hand')], props: [], sets: [] },
      { ...ctx, guide: history as typeof sayWhat },
      before,
    );
    expect(other.poses.size).toBe(0);
    expect(before).toEqual(['new pose "judge/letter" refused: its description would put text into the sprite']);
  });
});
