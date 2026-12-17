import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, type ShotSpec } from '@docengine/core';
import { subject } from '@docengine/storyboard/testing';
import { describe, expect, it } from 'vitest';
import { visualPolicy } from '../visual-policy.ts';
import { ALSO_PLAYS_RULE, ArtDirectionOutput, MAX_PLAN_CHARACTERS, artDirectionSystemPrompt, checkCastPlan, twoParties } from './direction.ts';
import { castKeysFor, playersOf, simpleStaging, subjectsPlayed } from './plan.ts';
import type { CastIndex, ShotInput, StageWord } from './types.ts';

/**
 * PARTY-1 (KI-839). Story 1's art director had its district-court judge also play the appeal judges of Svea hovrätt
 * and the Supreme Court justice: one face sat at all three courts, and the viewer saw one court and one judge rule
 * three times. Code kept every person of the storyboard a character also played (KI-793), whatever party it was. Two
 * people the research cast as different members, both groups or both one person, are now never one drawing: code drops
 * the second from alsoPlays with a note, and the subject gets a drawing of its own.
 */

const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const v = visualPolicy(sayWhat.profile);

function spec(o: Partial<ShotSpec> = {}): ShotSpec {
  return {
    purpose: 'p',
    description: 'A courtroom (test).',
    composition: 'c',
    shotType: 'WIDE',
    camera: { angle: 'eye level', lens: null },
    movement: { motion: null, intensity: 'LOW', note: '' },
    environment: { subjectKey: null, description: 'A Stockholm courtroom' },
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
    ...o,
  };
}
const detail = { role: 'PRIMARY' as const, action: 'rules', interactions: [], likeness: 'PERIOD_GENERIC' as const, speaks: null };

const DISTRICT = subject('S-DISTRICT', { name: 'the Stockholm district court', kind: 'CHARACTER', castId: 'R17', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
const APPEAL = subject('S-APPEAL', { name: 'Svea hovrätt', kind: 'CHARACTER', castId: 'R13', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
const SUPREME = subject('S-SUPREME', { name: 'a Supreme Court justice', kind: 'CHARACTER', castId: null, castKind: null, anonymous: true });
const MASKED = subject('S-MASKED', { name: 'a masked man', kind: 'CHARACTER', castId: 'R5', castKind: 'REAL_ROLE', basis: 'DOCUMENTED' });
const ROBBERS = subject('S-ROBBERS', { name: 'the robbers', kind: 'CHARACTER', castId: 'R8', castKind: 'REAL_GROUP', basis: 'DOCUMENTED' });
const PILOT = subject('S-PILOT', { name: 'the pilot', kind: 'CHARACTER', castId: 'R2', castKind: 'REAL_PERSON', basis: 'DOCUMENTED' });
const subjects = [DISTRICT, APPEAL, SUPREME, MASKED, ROBBERS, PILOT];

const shot = (key: string, subjectKeys: readonly string[]): ShotInput => ({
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
});
const TRIAL = shot('SH001', ['S-DISTRICT']);
const APPEAL_HEARING = shot('SH002', ['S-APPEAL']);
const SUPREME_RULING = shot('SH003', ['S-SUPREME']);
const ROOF = shot('SH004', ['S-ROBBERS']);
const HANGAR = shot('SH005', ['S-MASKED']);
const COCKPIT = shot('SH006', ['S-PILOT']);
const shots = [TRIAL, APPEAL_HEARING, SUPREME_RULING, ROOF, HANGAR, COCKPIT];

const person = (key: string) => ({ key, name: key, description: key, basis: 'GENERIC' as const, nameLabel: false, poses: [] });
const library: CastIndex = { characters: [person('judge'), person('masked-man'), person('extra')], props: [], sets: [] };
type AnswerCharacter = ArtDirectionOutput['characters'][number];
const character = (key: string, subjectKey: string | null, alsoPlays: string[]): AnswerCharacter => ({ key, name: key, subjectKey, alsoPlays, basis: 'GENERIC', reuse: true, description: 'a person', costume: 'a dark suit, black shoes', features: 'short grey hair', role: key, genericFigure: null });
const answer = (characters: AnswerCharacter[]): ArtDirectionOutput => ({ period: 'Stockholm, 2009', characters, props: [], sets: [], unseen: [], notes: [] });
const ctx = { shots, subjects, cast: library, visual: v, people: true };

describe('PARTY-1: twoParties', () => {
  it('two groups or two single people the research cast apart are two parties', () => {
    expect(twoParties(DISTRICT.spec, APPEAL.spec)).toBe(true);
    expect(twoParties(MASKED.spec, PILOT.spec)).toBe(true);
    expect(twoParties({ castId: 'R1', castKind: 'REAL_ROLE' }, { castId: 'R2', castKind: 'FICTIONAL_COMPOSITE' })).toBe(true);
  });

  it('one person and a group may be one (the masked man among the robbers); one cast member is one party', () => {
    expect(twoParties(MASKED.spec, ROBBERS.spec)).toBe(false);
    expect(twoParties(ROBBERS.spec, MASKED.spec)).toBe(false);
    expect(twoParties(DISTRICT.spec, { castId: 'R17', castKind: 'REAL_GROUP' })).toBe(false);
  });

  it('a stand-in the research never cast is left to the art director', () => {
    expect(twoParties(DISTRICT.spec, SUPREME.spec)).toBe(false);
    expect(twoParties({ castId: 'R1', castKind: null }, { castId: 'R2', castKind: 'REAL_GROUP' })).toBe(false);
    expect(twoParties({ castId: 'R1', castKind: null }, { castId: 'R2', castKind: 'REAL_ROLE' })).toBe(false);
    expect(twoParties({ castId: null, castKind: 'REAL_GROUP' }, DISTRICT.spec)).toBe(false);
    expect(twoParties(DISTRICT.spec, { castId: null, castKind: 'REAL_GROUP' })).toBe(false);
  });
});

describe('PARTY-1: one drawing never plays two parties', () => {
  const plan = checkCastPlan(answer([character('judge', 'S-DISTRICT', ['S-APPEAL', 'S-SUPREME']), character('masked-man', 'S-MASKED', ['S-ROBBERS'])]), ctx);
  const of = (key: string) => plan.characters.find((c) => c.key === key)!;

  it('drops the court above from the district judge, says why, and keeps the stand-in the research never cast', () => {
    expect(of('judge').alsoPlays).toEqual(['S-SUPREME']);
    expect(plan.notes).toContain('character "judge" also plays S-APPEAL (Svea hovrätt): ignored, another party than S-DISTRICT (the Stockholm district court), and one face would make them one person');
    expect(subjectsPlayed(of('judge'))).toEqual(['S-DISTRICT', 'S-SUPREME']);
  });

  it('the appeal court gets drawings of its own, and the district judge is never cast at it', () => {
    expect(plan.notes).toContain('subject S-APPEAL had no character in the plan: derived from its continuity spec');
    const appeal = playersOf(plan, 'S-APPEAL');
    expect(appeal.length).toBeGreaterThan(0);
    expect(appeal.map((c) => c.key)).not.toContain('judge');
    expect(castKeysFor(APPEAL_HEARING, plan, [], new Set(), v)).not.toContain('judge');
    expect(castKeysFor(SUPREME_RULING, plan, [], new Set(), v)).toContain('judge');
  });

  it('keeps the masked man as the robbers (one person among a group)', () => {
    expect(of('masked-man').alsoPlays).toEqual(['S-ROBBERS']);
    expect(playersOf(plan, 'S-ROBBERS').map((c) => c.key)).toEqual(['masked-man']);
  });

  it('a character of no subject keeps the first party it plays and drops the next', () => {
    const p = checkCastPlan(answer([character('extra', null, ['S-DISTRICT', 'S-APPEAL'])]), ctx);
    const extra = p.characters.find((c) => c.key === 'extra')!;
    expect(extra.alsoPlays).toEqual(['S-DISTRICT']);
    expect(p.notes).toContain('character "extra" also plays S-APPEAL (Svea hovrätt): ignored, another party than S-DISTRICT (the Stockholm district court), and one face would make them one person');
  });

  it('a full cast leaves the court above out of the plan, and its shot is still staged with judges of its own, never empty', () => {
    // Story 1: the cast was at its 12 already, so the appeal court is derived at staging, never the district judge.
    const fillers = Array.from({ length: MAX_PLAN_CHARACTERS - 2 }, (_, i) => character(`extra-${i + 1}`, null, []));
    const cast: CastIndex = { ...library, characters: [...library.characters, ...fillers.map((c) => person(c.key))] };
    const full = checkCastPlan(answer([character('judge', 'S-DISTRICT', ['S-APPEAL', 'S-SUPREME']), character('masked-man', 'S-MASKED', ['S-ROBBERS']), ...fillers]), { ...ctx, cast });
    expect(full.characters).toHaveLength(MAX_PLAN_CHARACTERS);
    expect(playersOf(full, 'S-APPEAL')).toEqual([]);
    expect(full.notes.some((n) => n.includes("character(s) over the cast's") && n.includes('(S-APPEAL)'))).toBe(true);
    const words: StageWord[] = [{ id: 'w1', text: 'appeal', startMs: 100, endMs: 900 }];
    const r = simpleStaging(APPEAL_HEARING, { subjects, words, cast, guide: sayWhat, plan: full });
    const on = r.params.actors.map((a) => a.poses[0]!.sprite.split('/').at(-2)!);
    expect(on.length).toBeGreaterThan(0);
    expect(on).not.toContain('judge');
    expect(on.every((k) => k.startsWith('svea-hovr'))).toBe(true);
  });

  it('two single people the research cast apart are never one drawing (the masked man is never the pilot)', () => {
    const p = checkCastPlan(answer([character('masked-man', 'S-MASKED', ['S-ROBBERS', 'S-PILOT'])]), ctx);
    expect(p.characters.find((c) => c.key === 'masked-man')!.alsoPlays).toEqual(['S-ROBBERS']);
    expect(playersOf(p, 'S-PILOT').map((c) => c.key)).not.toContain('masked-man');
  });
});

describe('PARTY-1: the art director is told the rule', () => {
  it('names the courts as two parties and no longer offers a judge as the appeal judges', () => {
    expect(ALSO_PLAYS_RULE).toContain('never two parties the story tells apart');
    expect(ALSO_PLAYS_RULE).toContain('the judges of a court are never the judges of the court above it');
    expect(ALSO_PLAYS_RULE).not.toContain('a judge as the appeal judges');
    expect(artDirectionSystemPrompt(sayWhat, { character: false, set: false })).toContain(`- ${ALSO_PLAYS_RULE}\n- Keep the cast small`);
  });
});
