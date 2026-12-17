import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, historyEconomicsGuide, type ShotSpec } from '@docengine/core';
import { subject } from '@docengine/storyboard/testing';
import { describe, expect, it } from 'vitest';
import { visualPolicy } from '../visual-policy.ts';
import { ArtDirectionOutput, UNSEEN_RULE, artDirectionSystemPrompt, checkCastPlan } from './direction.ts';
import { lookPrompt, unseenLookLine, type LookScene } from './look.ts';
import { checkNewCast, simpleStaging, stageFromChoreography, storyPeople, unseenOf } from './plan.ts';
import { NEVER_SHOWN_STAGING, choreographyPrompt, planBrief, shotBrief } from './prompts.ts';
import type { ChoreographyOutput, SceneOutput } from './schemas.ts';
import { spritePath, type CastIndex, type ShotInput, type StageWord } from './types.ts';

/**
 * KI-728 (SW-058). Story 1's fourth render drew its getaway pilot, a private man convicted at the trial whose face was
 * never published, in 22 scenes: masked at the controls, ordering coffee, standing in the dock. A face drawn for such a
 * person is taken for theirs. The hand-made cut never showed him: his shots showed the empty dock, the helicopter in the
 * sky and the people around him. The art director names such a person unseen; code then keeps every drawing of them
 * off screen, whatever later step asks for one.
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const v = visualPolicy(sayWhat.profile);

function spec(o: Partial<ShotSpec> = {}): ShotSpec {
  return {
    purpose: 'p',
    description: 'The stolen helicopter lands on the depot roof (test).',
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
const detail = (role: 'PRIMARY' | 'SECONDARY', action: string) => ({ role, action, interactions: [], likeness: 'PERIOD_GENERIC' as const, speaks: null });

const PILOT = subject('S-PILOT', { name: 'the pilot', kind: 'CHARACTER', castKind: 'REAL_ROLE', basis: 'DOCUMENTED' });
const ROBBERS = subject('S-ROBBERS', { name: 'the robbers', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
const STAFF = subject('S-STAFF', { name: 'the depot staff', kind: 'CHARACTER', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
const GUIDE = subject('S-GUIDE', { name: 'Ola', kind: 'CHARACTER', castKind: 'FICTIONAL_COMPOSITE', basis: 'FICTION' });
const HELI = subject('S-HELI', { name: 'The stolen helicopter', kind: 'VEHICLE', basis: 'RECONSTRUCTION' });
const subjects = [PILOT, ROBBERS, STAFF, GUIDE, HELI];

const words: StageWord[] = Array.from({ length: 8 }, (_, i) => ({ id: `w${i + 1}`, text: `word${i + 1}`, startMs: i * 1000 + 100, endMs: i * 1000 + 800 }));
const shot = (key: string, startMs: number, o: Partial<ShotInput> = {}): ShotInput => ({ key, sectionKey: 'SC01', startMs, endMs: startMs + 4000, treatment: 'CINEMATIC_RECONSTRUCTION', infoClass: 'RECONSTRUCTION', spec: spec(), subjects: [], beatFunctions: [], beatTitle: null, sourcedImage: null, ...o });
// The pilot alone at the controls, then the robbers climbing down while he hovers.
const SH1 = shot('SH001', 0, { spec: spec({ objects: [{ name: 'helicopter', basis: 'PERIOD_GENERIC', claimKeys: [] }] }), subjects: [{ subjectKey: 'S-PILOT', detail: detail('PRIMARY', 'lands the helicopter on the roof') }] });
const SH2 = shot('SH002', 4000, { spec: spec({ description: 'The robbers climb down a ladder through the smashed pyramid (test).' }), subjects: [{ subjectKey: 'S-ROBBERS', detail: detail('PRIMARY', 'climb down the ladder') }, { subjectKey: 'S-PILOT', detail: detail('SECONDARY', 'hovers above') }] });
const shots = [SH1, SH2];

// The channel's library after the fourth render: its pilot drawing is still there.
const library: CastIndex = {
  characters: [
    { key: 'the-pilot', name: 'the pilot', description: 'a generic masked figure at the controls', basis: 'GENERIC', nameLabel: false, poses: ['at-controls', 'standing-in-dock'] },
    { key: 'robber-1', name: 'Robber 1', description: 'a masked robber', basis: 'GENERIC', nameLabel: false, poses: [] },
    { key: 'robber-2', name: 'Robber 2', description: 'a masked robber', basis: 'GENERIC', nameLabel: false, poses: [] },
    { key: 'police-officer', name: 'Police officer', description: 'a police officer', basis: 'GENERIC', nameLabel: false, poses: [] },
  ],
  props: [],
  sets: [{ key: 'depot-roof', name: 'Depot roof', description: 'a flat depot roof with a glass pyramid' }],
};

const WHY = 'a private man convicted as the getaway pilot; his face was never published';
const robber = (n: number): ArtDirectionOutput['characters'][number] => ({ key: `robber-${n}`, name: `Robber ${n}`, subjectKey: 'S-ROBBERS', alsoPlays: [], basis: 'GENERIC', reuse: true, description: 'a masked robber', costume: 'a black balaclava, dark overalls, black boots', features: n === 1 ? 'tall and broad' : 'short and wiry', role: 'a robber', genericFigure: null });
const answer = (o: Partial<ArtDirectionOutput> = {}): ArtDirectionOutput => ({
  period: 'Stockholm, 2009',
  characters: [
    { key: 'the-pilot', name: 'the pilot', subjectKey: 'S-PILOT', alsoPlays: [], basis: 'GENERIC', reuse: true, description: 'a masked figure', costume: 'a black balaclava, a dark jacket, dark trousers', features: 'a headset', role: 'the getaway pilot', genericFigure: null },
    robber(1),
    robber(2),
  ],
  props: [],
  sets: [{ key: 'depot-roof', name: 'Depot roof', description: 'a flat depot roof with a glass pyramid', reuse: true, shots: ['SH001', 'SH002'] }],
  unseen: [{ subjectKey: 'S-PILOT', why: WHY }],
  notes: [],
  ...o,
});
const ctx = { shots, subjects, cast: library, visual: v, people: true };

describe('KI-728: the art director names who is never shown; code refuses every drawing of them', () => {
  it('a character given them and the library drawing of them are kept off screen, and none is derived for them', () => {
    const plan = checkCastPlan(answer(), ctx);
    expect(plan.unseen).toEqual([{ subjectKey: 'S-PILOT', name: 'the pilot', why: WHY, characters: ['the-pilot'] }]);
    expect(plan.characters.map((c) => c.key)).toEqual(['robber-1', 'robber-2']);
    expect(plan.characters.some((c) => c.subjectKey === 'S-PILOT')).toBe(false);
    expect(plan.notes).toEqual(
      expect.arrayContaining([
        `never shown: S-PILOT the pilot (${WHY})`,
        'library character "the-pilot" kept off screen: the pilot (S-PILOT) is never shown',
        'character "the-pilot" refused: the pilot (S-PILOT) is never shown',
      ]),
    );
    // Left out of the answer, they are not derived either (code derives a character for any other person left out).
    const leftOut = answer({ characters: [robber(1), robber(2)] });
    expect(checkCastPlan(leftOut, ctx).characters.some((c) => c.subjectKey === 'S-PILOT')).toBe(false);
    expect(checkCastPlan({ ...leftOut, unseen: [] }, ctx).characters.some((c) => c.subjectKey === 'S-PILOT')).toBe(true);
  });

  it('without unseen the plan is what the fourth render had: the pilot cast from the library', () => {
    const plan = checkCastPlan(answer({ unseen: [] }), ctx);
    expect(plan.unseen).toEqual([]);
    expect(plan.characters.map((c) => c.key)).toEqual(['the-pilot', 'robber-1', 'robber-2']);
    expect(plan.notes.some((n) => /never shown|kept off screen/.test(n))).toBe(false);
  });

  it('code ignores what cannot be one particular real person: an unknown subject, fiction, an object, a group', () => {
    const plan = checkCastPlan(answer({ unseen: [{ subjectKey: 'S-NOBODY', why: 'x' }, { subjectKey: 'S-GUIDE', why: 'x' }, { subjectKey: 'S-HELI', why: 'x' }, { subjectKey: 'S-ROBBERS', why: 'x' }] }), ctx);
    expect(plan.unseen).toEqual([]);
    expect(plan.characters.map((c) => c.key)).toEqual(['the-pilot', 'robber-1', 'robber-2']);
    expect(plan.notes).toEqual(
      expect.arrayContaining([
        'unseen "S-NOBODY" ignored: no such subject',
        'unseen S-GUIDE (Ola) ignored: not a real person',
        'unseen S-HELI (The stolen helicopter) ignored: not a real person',
        'unseen S-ROBBERS (the robbers) ignored: a group is never unseen',
      ]),
    );
  });

  it('a shot whose only person is never shown shows its object, as a shot without people does', () => {
    expect(checkCastPlan(answer(), ctx).props.map((p) => p.key)).toContain('helicopter');
    expect(checkCastPlan(answer({ unseen: [] }), ctx).props.map((p) => p.key)).not.toContain('helicopter');
  });

  it('the art director of every channel is told the rule, and must answer unseen (empty when no one is)', () => {
    for (const guide of [sayWhat, historyEconomicsGuide('2026-12-01T00:00:00.000Z')]) {
      const p = artDirectionSystemPrompt(guide, { character: true, set: true });
      expect(p).toContain(UNSEEN_RULE);
      expect(p.indexOf(UNSEEN_RULE)).toBeGreaterThan(p.indexOf('A REAL person (marked REAL PERSON)'));
    }
    const { unseen: _unseen, ...without } = answer();
    expect(ArtDirectionOutput.safeParse(without).success).toBe(false);
    expect(ArtDirectionOutput.safeParse(answer({ unseen: [] })).success).toBe(true);
  });
});

describe('KI-728: no later step puts them back on screen', () => {
  const plan = checkCastPlan(answer(), ctx);
  const sctx = { subjects, words, cast: library, guide: sayWhat, plan };
  const newCharacter = (key: string, subjectKey: string | null): ChoreographyOutput['newCast']['characters'][number] => ({ key, name: key, description: 'a person', role: 'a person', basis: 'GENERIC', genericFigure: null, subjectKey, costume: 'a grey coat, black trousers, black shoes', features: 'a red scarf' });
  const actor = (id: string, character: string, o: Partial<SceneOutput['actors'][number]> = {}): SceneOutput['actors'][number] => ({ id, character, subjectKey: null, x: 0.3, height: 0.6, flip: false, enter: { at: 'w1', from: 'left' }, exit: null, poses: [], talk: [], hops: [], sizeGag: false, ...o });
  const scene = (actors: SceneOutput['actors']): SceneOutput => ({ shotKey: SH1.key, set: 'depot-roof', colour: null, actors, props: [], pops: [], shapes: [], camera: [] });

  it('the choreographer cannot ask for them anew, under their old key or for their subject', () => {
    const notes: string[] = [];
    const requested = checkNewCast({ characters: [newCharacter('the-pilot', null), newCharacter('pilot-in-the-dock', 'S-PILOT'), newCharacter('onlooker', null)], poses: [], props: [], sets: [] }, { ...sctx, shots }, notes);
    expect([...requested.characters.keys()]).toEqual(['onlooker']);
    expect(notes).toEqual(
      expect.arrayContaining(['new character "the-pilot" refused: the pilot (S-PILOT) is never shown in this video', 'new character "pilot-in-the-dock" refused: the pilot (S-PILOT) is never shown in this video']),
    );
  });

  it('an actor playing them, or wearing the drawing kept off screen, is dropped from the scene, and so is one who plays the story\'s other people', () => {
    const requested = checkNewCast({ characters: [], poses: [], props: [], sets: [] }, { ...sctx, shots }, []);
    const r = stageFromChoreography(scene([actor('a', 'robber-1', { subjectKey: 'S-PILOT' }), actor('b', 'the-pilot', { x: 0.45 }), actor('c', 'robber-2', { subjectKey: 'S-ROBBERS', x: 0.6 }), actor('d', 'police-officer', { x: 0.8 })]), SH1, sctx, requested);
    if (!r.ok) throw new Error(r.reasons.join('; '));
    expect(r.params.actors.map((a) => a.poses[0]!.sprite).sort()).toEqual([spritePath.base('police-officer')]);
    expect(r.notes).toEqual(expect.arrayContaining(['actor "a": the pilot (S-PILOT) is never shown in this video; dropped', 'actor "b": the pilot (S-PILOT) is never shown in this video; dropped']));
    // The shot shows no one of the story (SRC-1, KI-833): a robber standing in it would be taken for the pilot.
    expect(r.unknown).toEqual([{ actor: 'c', character: 'robber-2', plays: ['S-ROBBERS'] }]);
    expect(r.needs.some((n) => n.key.startsWith('the-pilot'))).toBe(false);
    // The same scene under a plan without unseen stages the pilot (the fourth render's behaviour); its robbers play
    // the robbers, not this shot's pilot, so they are left out of it (KI-793), and the library's officer stays.
    const before = { ...sctx, plan: checkCastPlan(answer({ unseen: [] }), ctx) };
    const all = stageFromChoreography(scene([actor('a', 'robber-1', { subjectKey: 'S-PILOT' }), actor('b', 'the-pilot', { x: 0.45 }), actor('c', 'robber-2', { subjectKey: 'S-ROBBERS', x: 0.6 }), actor('d', 'police-officer', { x: 0.8 })]), SH1, before, checkNewCast({ characters: [], poses: [], props: [], sets: [] }, { ...before, shots }, []));
    if (!all.ok) throw new Error(all.reasons.join('; '));
    expect(all.params.actors.map((a) => a.poses[0]!.sprite).sort()).toEqual([spritePath.base('police-officer'), spritePath.base('the-pilot')]);
    expect(all.unknown).toEqual([
      { actor: 'a', character: 'robber-1', plays: ['S-ROBBERS'] },
      { actor: 'c', character: 'robber-2', plays: ['S-ROBBERS'] },
    ]);
  });

  it('the staging code falls back on never casts them, and the story people it borrows skip them', () => {
    expect(storyPeople({ subjects, plan }, v).map((p) => p.subject?.key)).not.toContain('S-PILOT');
    expect(storyPeople({ subjects, plan: { ...plan, unseen: [] } }, v).map((p) => p.subject?.key)).toContain('S-PILOT');
    const sprites = (r: ReturnType<typeof simpleStaging>) => r.params.actors.flatMap((a) => a.poses.map((p) => p.sprite));
    const staged = simpleStaging(SH1, sctx);
    // The shot about the pilot alone takes no person of the story (SRC-1, KI-833): the robbers would be taken for him.
    // The plan holds no extra, so the shot is left to the narrator (SW-064).
    expect(sprites(staged)).toEqual([]);
    expect(staged.needs.some((n) => n.key.startsWith('the-pilot'))).toBe(false);
    expect(sprites(simpleStaging(SH1, { ...sctx, plan: checkCastPlan(answer({ unseen: [] }), ctx) })).some((s) => s.includes('the-pilot'))).toBe(true);
    expect(unseenOf(plan)).toEqual({ subjects: new Set(['S-PILOT']), characters: new Set(['the-pilot']) });
    expect(unseenOf(null)).toEqual({ subjects: new Set(), characters: new Set() });
  });

  it('the choreographer is told who is never shown: once in the cast, and on each shot about them', () => {
    expect(planBrief(plan, library)).toContain(`- NEVER SHOWN: S-PILOT the pilot (${WHY}). ${NEVER_SHOWN_STAGING}`);
    expect(planBrief({ ...plan, unseen: [] }, library)).not.toContain('NEVER SHOWN');
    const map = new Map(subjects.map((s) => [s.key, s]));
    const marked = shotBrief(SH2, words, map, true, unseenOf(plan).subjects).split('\n').filter((l) => l.includes('NEVER SHOWN'));
    expect(marked).toHaveLength(1);
    expect(marked[0]).toMatch(/^ {2}- S-PILOT the pilot .*hovers above.* — NEVER SHOWN: No character plays them/);
    expect(shotBrief(SH2, words, map, true)).not.toContain('NEVER SHOWN');
    const prompt = choreographyPrompt({ title: 'The helicopter heist', section: 'SC01', shots, words, subjects, cast: library, guide: sayWhat, plan });
    expect(prompt.match(/NEVER SHOWN/g)).toHaveLength(3);
    expect(choreographyPrompt({ title: 'The helicopter heist', section: 'SC01', shots, words, subjects, cast: library, guide: sayWhat, plan: { ...plan, unseen: [] } })).not.toContain('NEVER SHOWN');
  });

  it('the picture judge is told too: someone viewers would take for them is a WHO: defect', () => {
    const scenes: LookScene[] = [{ id: 'SH001', shotKey: 'SH001', startMs: 0, endMs: 4000, brief: 'the brief', cast: null }];
    const lines = lookPrompt(scenes, plan.unseen).split('\n');
    expect(lines.at(-2)).toBe(unseenLookLine(plan.unseen!));
    expect(lines.at(-1)).toBe('Score every scene by its id.');
    expect(unseenLookLine(plan.unseen!)).toBe(
      `NEVER SHOWN in this video (real people whose faces were never published): the pilot (${WHY}). A figure viewers would take for one of them (in their seat, in the dock, at the controls, doing what the story says they did) is a defect: 4 at most on onBrief, written starting with 'WHO:' and naming the figure to take out.`,
    );
    // Nobody unseen: the prompt is what it was, word for word.
    expect(lookPrompt(scenes, [])).toBe(lookPrompt(scenes));
    expect(lookPrompt(scenes)).toBe('SCENES (two frames each, in this order):\n- SH001 (shot SH001): the brief\nScore every scene by its id.');
  });
});
