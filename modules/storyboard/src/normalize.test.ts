import { ApproachSummary, AssetRequirement, ContinuitySpec, CostAlternative, CostRollup, RhythmStats, ShotEvidence, ShotSpec, ShotTiming, VisualBeatContent, VisualCostEstimate, VisualPricingSnapshot } from '@docengine/core';
import { fixtureDraft, fixtureScope } from '@docengine/script/testing';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { StoryboardDraft, StoryboardFacts } from './draft.ts';
import { PEOPLE_REPAIRABLE, addSectionSubjects, applyBeatRevisions, applyRepair, beatsToRepair, foldShort, inOwnWords, instructionsFor, keepFromBefore, markUnplanned, repairFindings, repairOutcome, repairReasons, resolveBeats, resolveShots, sameSubject } from './normalize.ts';
import { planStoryboard } from './plan.ts';
import { BeatsOutput, RepairOutput, ShotOutput, ShotsOutput, type BeatOutput, type SubjectOutput } from './schemas.ts';
import { DOMAIN_FILMS, FakeStoryboardAI, domainFilm, fakeBeats, fakeShot, sketchDraft, subject, syntheticFacts, withRowIds, type DomainName } from './testing.ts';

/**
 * The model I/O contract (§2.11): bounded, typed output only; every
 * reference resolved by code and anything that does not resolve dropped
 * and noted (shown as MODEL_REFERENCE_DROPPED); beats and shots repaired
 * until they partition the narration; a repair kept only when it removes
 * blocking findings and adds none; a beat that cannot be made valid covered
 * by one placeholder. A model mistake gives a finding, never a silently
 * wrong timeline.
 */

const beat = (from: string, to: string, o: Partial<BeatOutput> = {}): BeatOutput => ({
  from,
  to,
  title: `Up to ${to}`,
  purpose: '',
  concept: '',
  informationCommunicated: [],
  narrativePurpose: '',
  evidenceRelationship: 'NONE',
  importance: 'NORMAL',
  complexity: 'LOW',
  archBeatIds: [],
  claimKeys: [],
  subjectKeys: [],
  continuityNotes: [],
  options: { A: { treatment: 'ENVIRONMENT', concept: '' }, B: { treatment: 'ENVIRONMENT', concept: '' }, C: { treatment: 'ENVIRONMENT', concept: '' } },
  ...o,
});
const mira = (o: Partial<SubjectOutput> = {}): SubjectOutput => ({
  key: 'CS01',
  kind: 'CHARACTER',
  castId: 'F1',
  anonymous: false,
  name: 'Mira',
  description: 'A dock worker (test).',
  era: null,
  location: null,
  approximateAge: null,
  clothing: null,
  physicalDescription: null,
  visualIdentity: { palette: [], silhouette: null, props: [] },
  designDetails: [],
  rules: [],
  claimKeys: [],
  ...o,
});

/** The film planned the way the stage does it: beats, then shots per section, then judged. */
function planWith(facts: StoryboardFacts, beats: BeatsOutput, shots: (draft: StoryboardDraft) => ShotOutput[]) {
  const notes: string[] = [];
  const b = resolveBeats(beats, facts, notes);
  const draft: StoryboardDraft = { approach: 'C', beats: b.beats, shots: [], subjects: b.subjects, normalization: notes };
  const s = resolveShots(shots(draft), draft.beats, draft, facts, notes);
  return { draft: { ...draft, shots: s.shots, normalization: notes }, needRepair: s.needRepair, notes };
}

describe('bounded, typed output only', () => {
  it('refuses times, prices, unknown fields and over-long text in the model\'s output', () => {
    const ok = fakeShot('VB01', { from: '⟨start⟩', to: '⟨end⟩' });
    expect(ShotOutput.safeParse(ok).success).toBe(true);
    expect(ShotOutput.safeParse({ ...ok, startMs: 1200 }).success).toBe(false);
    expect(ShotOutput.safeParse({ ...ok, costUsd: 2 }).success).toBe(false);
    expect(ShotOutput.safeParse({ ...ok, depiction: 'RECORD' }).success).toBe(false);
    expect(ShotOutput.safeParse({ ...ok, description: 'x'.repeat(601) }).success).toBe(false);
    expect(ShotOutput.safeParse({ ...ok, overlays: Array(5).fill({ kind: 'CAPTION', text: 'x', reason: '', claimKeys: [] }) }).success).toBe(false);
    expect(ShotOutput.safeParse({ ...ok, dataSpec: { chartType: 'MAP', title: 'Route', items: [{ label: 'A', figure: null, date: null, place: 'A', claimKey: 'I5', lat: 55.1 }], note: '' } }).success).toBe(false);
    expect(BeatsOutput.safeParse({ beats: [beat('⟨start⟩', '⟨end⟩', { startMs: 0 } as never)], subjects: [] }).success).toBe(false);
    expect(ShotsOutput.safeParse({ shots: [ok], beats: [] }).success).toBe(true);
    expect(RepairOutput.safeParse({ beats: [{ beatKey: 'VB01', shots: [] }] }).success).toBe(false);
  });
});

describe('beats: references resolved, the partition repaired', () => {
  const { facts } = domainFilm('history');

  it('drops a beat on an unknown cut point; a gap goes to the beat before it; the edges are the scope\'s', () => {
    const notes: string[] = [];
    const { beats } = resolveBeats({ beats: [beat('1.1:end', '1.2:end'), beat('1.2:end', '1.2:5'), beat('1.3:end', '2.2:end'), beat('2.2:end', '3.1:end')], subjects: [] }, facts, notes);
    expect(beats.map((b) => [b.key, b.narration.from, b.narration.to])).toEqual([
      ['VB01', '⟨start⟩', '1.3:end'],
      ['VB02', '1.3:end', '2.2:end'],
      ['VB03', '2.2:end', '⟨end⟩'],
    ]);
    expect(notes).toEqual([
      'beat 2: dropped the beat "Up to 1.2:5" — the cut point 1.2:5 is not in the narration',
      'Up to 1.2:end: starts at the beginning of the narration (was 1.1:end)',
      'Up to 1.2:end: extended to 1.3:end over words no beat covered',
    ]);
    // "3.1:end" is the end of the scope by another name: nothing to extend.
  });

  it('trims overlaps and removes a beat inside another', () => {
    const notes: string[] = [];
    const { beats } = resolveBeats({ beats: [beat('⟨start⟩', '1.3:end'), beat('1.2:end', '2.1:end'), beat('1.2:9', '1.3:9'), beat('2.1:end', '⟨end⟩')], subjects: [] }, facts, notes);
    expect(beats.map((b) => `${b.narration.from}–${b.narration.to}`)).toEqual(['⟨start⟩–1.3:end', '1.3:end–2.1:end', '2.1:end–⟨end⟩']);
    expect(notes).toEqual(['Up to 1.3:9: removed — it lies inside the beat before it', 'Up to 2.1:end: trimmed to start at 1.3:end where the beat before it ends']);
  });

  it('drops unknown architecture beats, claims outside the narration, unknown subjects and a fictional subject in a documented scene', () => {
    const notes: string[] = [];
    const { beats, subjects } = resolveBeats(
      {
        beats: [
          beat('⟨start⟩', '1.2:end', { archBeatIds: ['1.1', '9.9'], claimKeys: ['H1', 'H3', 'Z1'], subjectKeys: ['CS01', 'CS09'] }),
          beat('1.2:end', '1.3:end', { subjectKeys: ['CS01'], options: { A: { treatment: 'ARCHIVAL_IMAGE', concept: '' }, B: { treatment: 'ENVIRONMENT', concept: '' }, C: { treatment: 'ENVIRONMENT', concept: '' } } }),
          beat('1.3:end', '⟨end⟩', { subjectKeys: ['CS01'] }),
        ],
        subjects: [mira(), mira({ key: 'CS02', name: 'Captain Jorn', castId: null }), mira({ key: 'subject-3', name: 'The quay', kind: 'LOCATION', castId: null })],
      },
      facts,
      notes,
    );
    expect(subjects.map((s) => s.key)).toEqual(['CS01']);
    expect(beats[0]).toMatchObject({ archBeatIds: ['1.1'], claimKeys: ['H1'], content: { continuity: { subjectKeys: [] } } });
    expect(beats[1]!.content.continuity.subjectKeys).toEqual(['CS01']);
    expect(notes).toEqual([
      'CS02: dropped the character "Captain Jorn" — it is neither a cast member nor an unnamed figure (INVENTED_CHARACTER)',
      'subject-3: dropped the subject "The quay" — its key is not a subject key such as "CS01"',
      'VB01: dropped the architecture beat 9.9 — it is not in the architecture',
      'VB01: dropped claim H3 — it is not a claim of the narration the beat covers',
      'VB01: dropped claim Z1 — it is not in the approved evidence',
      'VB01: dropped the subject CS01 (Mira) — a fictional character is never in a documented scene',
      'VB01: dropped the subject CS09 — no such continuity subject',
      'VB03: dropped the subject CS01 (Mira) — a fictional character is never in a documented scene',
    ]);
    // Mira's own reconstructed scene keeps her; an archival option there survives (sourced, the matrix allows it).
    expect(beats[1]!.content.options.A.treatment).toBe('ARCHIVAL_IMAGE');
  });
});

describe('one person or place is one continuity subject (KI-926)', () => {
  const { facts } = domainFilm('history');
  const place = (key: string, name: string, o: Partial<SubjectOutput> = {}) => mira({ key, kind: 'LOCATION', castId: null, name, description: 'A timber quay with a crane (test).', ...o });
  const three = (o: [string[], string[], string[]]) => [beat('⟨start⟩', '1.2:end', { subjectKeys: o[0] }), beat('1.2:end', '1.3:end', { subjectKeys: o[1] }), beat('1.3:end', '⟨end⟩', { subjectKeys: o[2] })];

  it('merges a character whose cast member an earlier subject already is, and shows the first in every beat naming the second', () => {
    const notes: string[] = [];
    const { beats, subjects } = resolveBeats({ beats: three([[], ['CS01'], ['CS04', 'CS01']]), subjects: [mira(), place('CS02', 'The quay'), mira({ key: 'CS04', name: 'Mira the dock worker', description: 'Older now (test).' })] }, facts, notes);
    expect(subjects.map((s) => `${s.key} ${s.spec.name}`)).toEqual(['CS01 Mira', 'CS02 The quay']);
    expect(subjects[0]!.spec.description).toBe('A dock worker (test).');
    expect(beats.map((b) => b.content.continuity.subjectKeys)).toEqual([[], ['CS01'], []]);
    expect(notes).toEqual([
      'CS01: dropped the second subject "Mira" (CS04) — it is the cast member F1; the beats naming CS04 show CS01',
      // Both keys in one beat are one subject there; she is fictional, and the last beat is over documented narration.
      'VB03: dropped the subject CS01 (Mira) — a fictional character is never in a documented scene',
    ]);
  });

  it('merges two subjects of one kind under one name — case, articles and punctuation aside — and remaps their beats', () => {
    const notes: string[] = [];
    const { beats, subjects } = resolveBeats(
      { beats: three([['CS02'], ['CS03'], ['CS05', 'CS02']]), subjects: [place('CS02', 'The Quay'), place('CS03', 'quay.', { description: 'A timber quay, its crane at dawn (test).' }), place('CS05', 'A quay', { kind: 'BUILDING' })] },
      facts,
      notes,
    );
    expect(subjects.map((s) => `${s.key} ${s.spec.kind} ${s.spec.name}`)).toEqual(['CS02 LOCATION The Quay', 'CS05 BUILDING A quay']);
    expect(beats.map((b) => b.content.continuity.subjectKeys)).toEqual([['CS02'], ['CS02'], ['CS05', 'CS02']]);
    expect(notes).toEqual(['CS02: dropped the second subject "quay." (CS03) — it is the location of that name; the beats naming CS03 show CS02']);
    // A key merged away is not free for another subject.
    const again: string[] = [];
    const twice = resolveBeats({ beats: three([[], [], ['CS03']]), subjects: [place('CS02', 'The quay'), place('CS03', 'Quay'), place('CS03', 'The warehouse')] }, facts, again);
    expect(twice.subjects.map((s) => s.key)).toEqual(['CS02']);
    expect(twice.beats[2]!.content.continuity.subjectKeys).toEqual(['CS02']);
    expect(again.at(-1)).toBe('CS03: dropped the second subject "The warehouse" — the key is used twice');
  });

  it('keeps apart what is not one subject: another name, another kind, a cast member and a figure, two places of a name', () => {
    const notes: string[] = [];
    const subjects = [
      mira(),
      mira({ key: 'CS02', castId: null, anonymous: true, name: 'A dock worker' }),
      mira({ key: 'CS03', castId: null, anonymous: true, name: 'A clerk' }),
      place('CS04', 'The quay', { location: 'Haarlem' }),
      place('CS05', 'The quay', { location: 'Alkmaar' }),
      place('CS06', 'The old quay'),
      place('CS07', 'The quay', { location: 'Haarlem, Holland' }),
    ];
    const out = resolveBeats({ beats: three([[], [], []]), subjects }, facts, notes);
    expect(out.subjects.map((s) => s.key)).toEqual(['CS01', 'CS02', 'CS03', 'CS04', 'CS05', 'CS06']);
    expect(notes).toEqual(['CS04: dropped the second subject "The quay" (CS07) — it is the location of that name; the beats naming CS07 show CS04']);
    const bare = { location: null, description: '', era: null };
    expect(sameSubject({ ...bare, kind: 'CHARACTER', castId: 'F1', name: 'Mira' }, { ...bare, kind: 'CHARACTER', castId: null, name: 'Mira' })).toBeNull();
    expect(sameSubject({ ...bare, kind: 'OBJECT', castId: null, name: 'The' }, { ...bare, kind: 'OBJECT', castId: null, name: 'A' })).toBeNull();
  });

  describe('two pictures under one name stay two; one subject proposed twice is still one (KI-926)', () => {
    const figure = (key: string, name: string, description: string, o: Partial<SubjectOutput> = {}) => mira({ key, castId: null, anonymous: true, name, description, ...o });
    const resolved = (subjects: SubjectOutput[], keys: [string[], string[], string[]] = [[], [], []]) => {
      const notes: string[] = [];
      const out = resolveBeats({ beats: three(keys), subjects }, facts, notes);
      return { keys: out.subjects.map((s) => s.key), beats: out.beats.map((b) => b.content.continuity.subjectKeys), notes };
    };

    it('keeps two unnamed figures of one name whose descriptions differ, and each beat shows its own', () => {
      const out = resolved(
        [
          figure('CS02', 'A masked robber', 'Tall, in a black balaclava and blue overalls, carrying a sledgehammer (test).', { location: 'The depot' }),
          figure('CS03', 'a masked robber.', 'Short and stocky, a grey ski mask, an automatic rifle; keeps watch on the roof (test).', { location: 'The depot' }),
          figure('CS04', 'A guard', 'A night guard in his fifties, heavyset, in a dark uniform at the monitors (test).'),
          figure('CS05', 'The guard', 'A young woman in a yellow vest at the loading gate (test).'),
        ],
        [[], ['CS02', 'CS03'], ['CS04', 'CS05']],
      );
      expect(out.keys).toEqual(['CS02', 'CS03', 'CS04', 'CS05']);
      expect(out.beats).toEqual([[], ['CS02', 'CS03'], ['CS04', 'CS05']]);
      expect(out.notes).toEqual([]);
    });

    it('still merges the same subject proposed twice: the same description, much the same words, a shorter telling, or none', () => {
      const depot = 'The cash depot: a squat grey concrete building with a glass pyramid on its roof (test).';
      const out = resolved(
        [
          place('CS02', 'The depot', { description: depot }),
          place('CS03', 'The Depot', { description: depot }),
          place('CS04', 'depot', { description: 'A cash depot, a low grey concrete building topped by a glass pyramid (test).' }),
          place('CS05', 'A depot', { description: 'The depot (test).' }),
          place('CS06', 'The depot.', { description: '' }),
          figure('CS07', 'A guard', ''),
          figure('CS08', 'a guard', 'A night guard in his fifties, heavyset, in a dark uniform at the monitors (test).'),
          figure('CS09', 'The guard', 'The heavyset night guard at the monitors, in his fifties (test).'),
        ],
        [['CS03'], ['CS06', 'CS09'], ['CS05', 'CS08']],
      );
      expect(out.keys).toEqual(['CS02', 'CS07']);
      expect(out.beats).toEqual([['CS02'], ['CS02', 'CS07'], ['CS02', 'CS07']]);
      expect(out.notes).toHaveLength(6);
      expect(out.notes[0]).toBe('CS02: dropped the second subject "The Depot" (CS03) — it is the location of that name; the beats naming CS03 show CS02');
    });

    it('keeps one place name at two eras, and merges it within one', () => {
      const exchange = 'The trading floor of the stock exchange (test).';
      const at = (key: string, era: string | null, o: Partial<SubjectOutput> = {}) => place(key, 'The Stock Exchange', { kind: 'BUILDING', location: 'Amsterdam', description: exchange, era, ...o });
      expect(resolved([at('CS02', '1637, Amsterdam'), at('CS03', '2008, Amsterdam')]).keys).toEqual(['CS02', 'CS03']);
      expect(resolved([at('CS02', '1637, Amsterdam'), at('CS03', 'present day, Amsterdam')]).keys).toEqual(['CS02', 'CS03']);
      expect(resolved([at('CS02', '17th century, Amsterdam'), at('CS03', '1841')]).keys).toEqual(['CS02', 'CS03']);
      expect(resolved([at('CS02', '44 BC, Amsterdam'), at('CS03', 'today')]).keys).toEqual(['CS02', 'CS03']);
      // An unnamed figure of one name three centuries on is another person.
      expect(resolved([figure('CS02', 'A clerk', '', { era: '1637, Amsterdam' }), figure('CS03', 'A clerk', '', { era: '2008, Amsterdam' })]).keys).toEqual(['CS02', 'CS03']);
      // One time written twice, neighbouring years of one story, or one that does not say when: one place.
      expect(resolved([at('CS02', '1637, Amsterdam'), at('CS03', '1637')]).keys).toEqual(['CS02']);
      expect(resolved([at('CS02', '1636, Amsterdam'), at('CS03', 'February 1637')]).keys).toEqual(['CS02']);
      expect(resolved([at('CS02', 'the 1630s, Amsterdam'), at('CS03', '1637')]).keys).toEqual(['CS02']);
      expect(resolved([at('CS02', '17th century, Amsterdam'), at('CS03', '1637')]).keys).toEqual(['CS02']);
      expect(resolved([at('CS02', '2009, Amsterdam'), at('CS03', 'present day')]).keys).toEqual(['CS02']);
      expect(resolved([at('CS02', '1637, Amsterdam'), at('CS03', null)]).keys).toEqual(['CS02']);
      expect(resolved([at('CS02', '1637, Amsterdam'), at('CS03', 'Amsterdam')]).keys).toEqual(['CS02']);
    });

    it('keeps a cast member under two looks, and merges the cast member proposed twice', () => {
      const boy = 'A barefoot boy of ten in a patched linen shirt, carrying baskets of bulbs (test).';
      const old = 'White-bearded and stooped, in a black merchant’s coat with a silver chain (test).';
      const two = resolved([mira({ description: boy }), mira({ key: 'CS04', description: old })], [[], ['CS01'], ['CS04']]);
      expect(two.keys).toEqual(['CS01', 'CS04']);
      expect(two.notes.filter((n) => n.includes('second subject'))).toEqual([]);
      // Half a century between two entries of one cast member is two looks as well, whatever the descriptions say.
      expect(resolved([mira({ era: '1637, Haarlem' }), mira({ key: 'CS04', era: '1690, Haarlem' })]).keys).toEqual(['CS01', 'CS04']);
      // Proposed twice in much the same words, or with nothing said: one subject, as before.
      const one = resolved([mira({ description: boy }), mira({ key: 'CS04', description: 'A barefoot boy in a patched linen shirt (test).' }), mira({ key: 'CS05', description: '' })]);
      expect(one.keys).toEqual(['CS01']);
      expect(one.notes.slice(0, 2)).toEqual([
        'CS01: dropped the second subject "Mira" (CS04) — it is the cast member F1; the beats naming CS04 show CS01',
        'CS01: dropped the second subject "Mira" (CS05) — it is the cast member F1; the beats naming CS05 show CS01',
      ]);
    });
  });

  it('notes a later section’s subject under a key an earlier section holds when it is another subject, or described anew', () => {
    const notes: string[] = [];
    const held: SubjectOutput[] = [mira(), place('CS02', 'The quay')];
    addSectionSubjects(
      held,
      [
        // The same subjects again, much as before: nothing to record.
        mira({ name: 'Mira, the dock worker' }),
        place('CS02', 'The quay at dawn', { description: 'A timber quay with a crane, at dawn (test).' }),
        place('CS03', 'The warehouse'),
      ],
      2,
      notes,
    );
    expect(held.map((s) => `${s.key} ${s.name}`)).toEqual(['CS01 Mira', 'CS02 The quay', 'CS03 The warehouse']);
    expect(notes).toEqual([]);
    addSectionSubjects(held, [place('CS02', 'The counting house', { kind: 'BUILDING' }), place('CS03', 'The warehouse', { description: 'Burnt to its stone walls, roofless and black (test).' }), mira({ castId: 'R1', name: 'Captain Jorn' })], 3, notes);
    expect(held.map((s) => `${s.key} ${s.name}`)).toEqual(['CS01 Mira', 'CS02 The quay', 'CS03 The warehouse']);
    expect(held[2]!.description).toBe('A timber quay with a crane (test).');
    expect(notes).toEqual([
      'CS02: dropped the subject "The counting house" of section 3 — the key is already the location "The quay", which the beats naming it show',
      'CS03: dropped the description section 3 gives of "The warehouse" — it differs from the one an earlier section gave, which stands',
      'CS01: dropped the subject "Captain Jorn" of section 3 — the key is already the character "Mira", which the beats naming it show',
    ]);
  });
});

describe('shots: references resolved, the partition repaired', () => {
  const { facts } = domainFilm('history');
  const beats = { beats: [beat('⟨start⟩', '1.2:end'), beat('1.2:end', '1.3:end'), beat('1.3:end', '⟨end⟩')], subjects: [mira()] };

  it('drops what does not resolve and records each drop: cut points, claims, subjects, interactions, environments, methods', () => {
    const { draft, notes } = planWith(facts, beats, () => [
      fakeShot('VB01', { from: '⟨start⟩', to: '1.2:end' }, { visualTo: '9.9:1', claims: [{ claimKey: 'H1', role: 'DEPICTS' }, { claimKey: 'H2', role: 'DEPICTS' }, { claimKey: 'Z1', role: 'CONTEXT' }], method: 'ARCHIVAL_SOURCING', environment: { subjectKey: 'CS07', description: '' } }),
      fakeShot('VB02', { from: '1.2:end', to: '1.3:end' }, { subjects: [{ subjectKey: 'CS01', role: 'PRIMARY', action: '', interactions: [{ withSubjectKey: 'CS05', kind: 'NEAR' }], likeness: 'PERIOD_GENERIC', speaks: null }, { subjectKey: 'CS04', role: 'SECONDARY', action: '', interactions: [], likeness: 'NONE', speaks: null }], specifics: [{ detail: 'a guild badge', kind: 'OBJECT', basis: 'CLAIM', claimKeys: ['Z2'] }] }),
      fakeShot('VB03', { from: '1.3:end', to: '⟨end⟩' }),
      fakeShot('VB09', { from: '1.3:end', to: '⟨end⟩' }),
    ]);
    expect(draft.shots.map((s) => s.key)).toEqual(['SH001', 'SH002', 'SH003']);
    expect(draft.shots[0]).toMatchObject({ visualTo: null, method: null, claims: [{ claimKey: 'H1', role: 'DEPICTS' }], spec: { environment: { subjectKey: null } } });
    expect(draft.shots[1]!.subjects.map((s) => [s.subjectKey, s.detail.interactions])).toEqual([['CS01', []]]);
    expect(draft.shots[1]!.spec.specifics).toEqual([{ detail: 'a guild badge', kind: 'OBJECT', basis: 'INVENTED', claimKeys: [] }]);
    expect(notes.filter((n) => n.startsWith('shot'))).toEqual([
      'shot 1 (VB01): dropped the tail-out to 9.9:1 — the cut point is not in the narration',
      'shot 1 (VB01): ARCHIVAL_SOURCING cannot make ENVIRONMENT; the router chooses',
      'shot 1 (VB01): dropped the environment CS07 — no such continuity subject',
      'shot 1 (VB01): dropped claim H2 (DEPICTS) — it is not a claim of the narration the shot covers',
      'shot 1 (VB01): dropped claim Z1 — it is not in the approved evidence',
      'shot 2 (VB02): dropped an interaction with CS05 — no such continuity subject',
      'shot 2 (VB02): dropped the subject CS04 — no such continuity subject',
      'shot 2 (VB02): dropped claim Z2 of "a guild badge" — it is not in the approved evidence',
      'shot 2 (VB02): "a guild badge" rests on no known claim; marked invented',
      'shot 4 (VB09): dropped the shot — VB09 is not a beat of this request',
    ]);
    // Each drop is a MODEL_REFERENCE_DROPPED warning on the saved version.
    const p = planStoryboard(draft, facts);
    expect(p.qa.filter((f) => f.kind === 'MODEL_REFERENCE_DROPPED').map((f) => f.ref)).toEqual(['VB01', 'VB01', 'VB01', 'VB01', 'VB02', 'VB02', 'VB02', null]);
  });

  it('keeps the claims of a must-show the script asked for, even when the model leaves them out (its caution follows them)', () => {
    const inv = domainFilm('investigation').facts;
    const notes: string[] = [];
    const b = resolveBeats({ beats: [beat('⟨start⟩', '2.1:end'), beat('2.1:end', '⟨end⟩')], subjects: [] }, inv, notes);
    const script = inv.spine.block('3.1')!.block;
    script.visual = { ...script.visual, mustShow: [{ detail: 'The weakened hull', claimKeys: ['I3'] }] };
    const s = resolveShots(
      [fakeShot('VB01', { from: '⟨start⟩', to: '2.1:end' }), fakeShot('VB02', { from: '2.1:end', to: '⟨end⟩' }, { claims: [{ claimKey: 'I3', role: 'CONTEXT' }], mustShow: [{ detail: 'the weakened hull', claimKeys: [] }] })],
      b.beats,
      { shots: [], subjects: [] },
      inv,
      notes,
    );
    expect(s.shots[1]!.spec.mustShow).toEqual([{ detail: 'the weakened hull', claimKeys: ['I3'], origin: 'SCRIPT' }]);
    expect(notes).toContain('shot 2 (VB02): the must-show "the weakened hull" rests on I3, as the script says');
  });

  it('places a figure-bearing data requirement only on claims of the narration (and links its claim as data)', () => {
    const science = domainFilm('science').facts;
    const notes: string[] = [];
    const b = resolveBeats({ beats: [beat('⟨start⟩', '2.1:end'), beat('2.1:end', '⟨end⟩')], subjects: [] }, science, notes);
    const data = (claimKey: string, figure: string) => ({ chartType: 'BAR_CHART' as const, title: 'Iron', items: [{ label: '1962', figure, date: '1962', place: null, claimKey }], note: '' });
    const s = resolveShots([fakeShot('VB01', { from: '⟨start⟩', to: '2.1:end' }, { treatment: 'DATA_VISUALIZATION', dataSpec: data('L4', '12') }), fakeShot('VB02', { from: '2.1:end', to: '⟨end⟩' }, { treatment: 'DATA_VISUALIZATION', dataSpec: data('L4', '15 milligrams') })], b.beats, { shots: [], subjects: [] }, science, notes);
    expect(s.shots[0]!.spec.dataSpec).toBeNull();
    expect(s.shots[1]!.claims).toEqual([{ claimKey: 'L4', role: 'DATA' }]);
    expect(notes).toEqual(expect.arrayContaining(['shot 1 (VB01): dropped the data item "1962" — L4 is not a claim of the narration the shot covers', 'shot 2 (VB02): the data cites L4; linked as data']));
    // The figure the claim does not have is a blocking CLAIM_INVALID, not silently fixed.
    const p = planStoryboard({ approach: 'C', beats: b.beats, shots: s.shots, subjects: [], normalization: notes }, science);
    expect(p.qa.filter((f) => f.kind === 'CLAIM_INVALID').map((f) => f.detail)).toEqual(['SH002: 15 is not in L4']);
  });

  it('repairs gaps and overlaps inside a beat, and sends a beat beyond the repair limit to the repair call', () => {
    const notes: string[] = [];
    const b = resolveBeats({ beats: [beat('⟨start⟩', '1.2:end'), beat('1.2:end', '⟨end⟩')], subjects: [] }, facts, notes);
    const s = resolveShots(
      [
        fakeShot('VB01', { from: '1.1:end', to: '1.2:2' }),
        fakeShot('VB01', { from: '1.2:9', to: '1.2:end' }),
        fakeShot('VB01', { from: '1.2:2', to: '1.2:end' }),
        fakeShot('VB02', { from: '1.3:9', to: '2.2:end' }),
        fakeShot('VB02', { from: '2.2:end', to: '3.1:3' }),
        fakeShot('VB02', { from: '1.3:1', to: '1.3:9' }),
      ],
      b.beats,
      { shots: [], subjects: [] },
      facts,
      notes,
    );
    expect(s.shots.map((x) => `${x.beatKey} ${x.narration!.from}–${x.narration!.to}`)).toEqual(['VB01 ⟨start⟩–1.2:2', 'VB01 1.2:2–1.2:end', 'VB02 1.2:end–1.3:9', 'VB02 1.3:9–2.2:end', 'VB02 2.2:end–⟨end⟩']);
    expect(s.needRepair).toEqual([]);
    expect(notes).toEqual(['VB01: a shot inside the shot before it was removed', 'VB01: its first shot extended back to the start of the beat', 'VB02: its first shot extended back to the start of the beat', 'VB02: its last shot extended to the end of the beat']);
    const broken = resolveShots([fakeShot('VB01', { from: '1.2:2', to: '1.2:9' }), fakeShot('VB01', { from: '1.2:9', to: '1.2:end' }), fakeShot('VB01', { from: '1.1:end', to: '1.2:2' }), fakeShot('VB02', { from: '1.2:end', to: '⟨end⟩' })], b.beats, { shots: [], subjects: [] }, facts, []);
    expect(broken.needRepair).toEqual([]);
    const tooMany = resolveShots([fakeShot('VB01', { from: '1.1:end', to: '1.2:2' }), fakeShot('VB01', { from: '1.2:9', to: '1.2:end' }), fakeShot('VB01', { from: '⟨start⟩', to: '1.3:end' }), fakeShot('VB02', { from: '1.2:end', to: '⟨end⟩' })], b.beats, { shots: [], subjects: [] }, facts, []);
    expect(tooMany.needRepair).toEqual(['VB01']);
    const none = resolveShots([fakeShot('VB02', { from: '1.2:end', to: '⟨end⟩' })], b.beats, { shots: [], subjects: [] }, facts, []);
    expect(none.needRepair).toEqual(['VB01']);
  });

  it('keeps a silence-only shot only in a long enough silence of its beat, between its shots', () => {
    const notes: string[] = [];
    const b = resolveBeats({ beats: [beat('⟨start⟩', '1.3:end'), beat('1.3:end', '⟨end⟩')], subjects: [] }, facts, notes);
    const s = resolveShots(
      [
        fakeShot('VB01', { from: '⟨start⟩', to: '1.3:end' }),
        fakeShot('VB01', null, { silenceAt: '1.3:end', treatment: 'TRANSITION' }),
        fakeShot('VB01', null, { silenceAt: '1.2:9', treatment: 'TRANSITION' }),
        fakeShot('VB01', null, { silenceAt: '1.1:end' }),
        fakeShot('VB02', { from: '1.3:end', to: '⟨end⟩' }),
      ],
      b.beats,
      { shots: [], subjects: [] },
      facts,
      notes,
    );
    expect(s.shots.map((x) => x.silenceAt ?? `${x.narration!.from}–${x.narration!.to}`)).toEqual(['⟨start⟩–1.3:end', '1.3:end', '1.3:end–⟨end⟩']);
    expect(notes).toEqual([
      'shot 3 (VB01): dropped the silence-only shot — the silence at 1.2:9 lasts 40 ms, under the 200 ms minimum',
      'shot 4 (VB01): dropped the silence-only shot — the silence at 1.1:end lasts 450 ms, under the 700 ms minimum',
    ]);
  });

  it('revises a beat\'s concept and treatment in a beat re-plan, refusing a treatment the matrix does not allow there', () => {
    const notes: string[] = [];
    const b = resolveBeats({ beats: [beat('⟨start⟩', '1.2:end'), beat('1.2:end', '1.3:end'), beat('1.3:end', '⟨end⟩')], subjects: [] }, facts, notes);
    const revised = applyBeatRevisions(b.beats, [{ beatKey: 'VB01', concept: 'The fire from the water', treatment: 'MAP_ANIMATION' }, { beatKey: 'VB02', concept: null, treatment: 'NEWS_FOOTAGE' }], 'C', facts, notes);
    expect(revised[0]!.content).toMatchObject({ concept: 'The fire from the water', options: { C: { treatment: 'MAP_ANIMATION' } } });
    expect(revised[1]!.content.options.C.treatment).toBe('NEWS_FOOTAGE');
    void DOMAIN_FILMS;
  });
});

describe('repair, and the placeholder', () => {
  const { facts } = domainFilm('science');
  const beats = { beats: [beat('⟨start⟩', '1.2:end'), beat('1.2:end', '2.1:end'), beat('2.1:end', '⟨end⟩')], subjects: [] };
  const disputed = (o: Partial<ShotOutput> = {}) => fakeShot('VB02', { from: '1.2:end', to: '2.1:end' }, { treatment: 'CINEMATIC_RECONSTRUCTION', claims: [{ claimKey: 'L2', role: 'DEPICTS' }], ...o });
  const start = () => planWith(facts, beats, (d) => [fakeShot('VB01', { from: d.beats[0]!.narration.from, to: d.beats[0]!.narration.to }), disputed(), fakeShot('VB03', { from: '2.1:end', to: '⟨end⟩' })]).draft;

  it('sends beats with repairable blocking findings to the repair call', () => {
    const draft = start();
    expect(beatsToRepair(draft, planStoryboard(draft, facts).qa)).toEqual(['VB02']);
  });

  it('says why each beat goes to the repair, and after it which beats take the replacement and which do not', () => {
    const draft = start();
    const found = repairFindings(draft, planStoryboard(draft, facts).qa);
    expect([...found.keys()]).toEqual(['VB02']);
    // The section pass does not see these (its needRepair is about tiling only): judging the whole version does.
    expect(repairReasons(['VB02', 'VB03'], found, ['VB03'])).toBe(`VB02 (${[...new Set(found.get('VB02')!.map((f) => f.kind))].join(', ')}), VB03 (not tiled by the model's shots)`);
    expect(repairReasons(['VB02'], new Map([['VB02', [...found.get('VB02')!, ...found.get('VB02')!]]]), [])).toMatch(/^VB02 \([A-Z_]+ ×2\)$/);
    // "kept" names the beats whose replacement shots replaced their first plan; the others took no replacement (a beat no shot tiled had no first plan to keep).
    const rule = '(a replacement is kept only when it removes blocking findings and adds none)';
    expect(repairOutcome(['VB09', 'VB17'], ['VB09', 'VB17'])).toBe(`Repair of VB09, VB17: replacement shots kept for VB09, VB17 ${rule}`);
    expect(repairOutcome(['VB09', 'VB17'], ['VB09'])).toBe(`Repair of VB09, VB17: replacement shots kept for VB09; no replacement kept for VB17 ${rule}`);
    expect(repairOutcome(['VB09', 'VB17'], [])).toBe(`Repair of VB09, VB17: no replacement kept for VB09, VB17 ${rule}`);
  });

  it('keeps a replacement that removes blocking findings and adds none; refuses one that adds any or fixes nothing', () => {
    const draft = start();
    const notes: string[] = [];
    const fixed = applyRepair(draft, { beats: [{ beatKey: 'VB02', shots: [disputed({ uncertaintyDevice: 'COMPETING_VERSIONS', overlays: [{ kind: 'CAPTION', text: 'Algae or iron?', reason: 'Two accounts', claimKeys: ['L2', 'L1'] }] })] }] }, facts, notes);
    expect(fixed.kept).toEqual(['VB02']);
    expect(planStoryboard(fixed.draft, facts).qa.filter((f) => f.severity === 'BLOCKING')).toEqual([]);
    expect(notes.at(-1)).toMatch(/^VB02: re-planned by the repair \(\d blocking finding\(s\) removed\)$/);
    // Swapping one blocking finding for another is not a repair: a declared source that is not there.
    const worse: string[] = [];
    expect(applyRepair(draft, { beats: [{ beatKey: 'VB02', shots: [disputed({ uncertaintyDevice: 'SOURCE_SHOWN' })] }] }, facts, worse).kept).toEqual([]);
    expect(worse).toEqual(['VB02: the repair was not kept — it adds 1 blocking finding(s)']);
    const same: string[] = [];
    expect(applyRepair(draft, { beats: [{ beatKey: 'VB02', shots: [disputed()] }] }, facts, same).kept).toEqual([]);
    expect(same).toEqual(['VB02: the repair was not kept — it removes no blocking finding']);
  });

  it('keeps a repair of a beat sent by the partition limit once it covers the beat within the limit and adds no blocking finding', () => {
    const history = domainFilm('history').facts;
    const notes: string[] = [];
    const b = resolveBeats({ beats: [beat('⟨start⟩', '1.2:end'), beat('1.2:end', '⟨end⟩')], subjects: [] }, history, notes);
    const messy = resolveShots([fakeShot('VB01', { from: '1.1:end', to: '1.2:2' }), fakeShot('VB01', { from: '1.2:9', to: '1.2:end' }), fakeShot('VB01', { from: '⟨start⟩', to: '1.3:end' }), fakeShot('VB02', { from: '1.2:end', to: '⟨end⟩' })], b.beats, { shots: [], subjects: [] }, history, notes);
    expect(messy.needRepair).toEqual(['VB01']);
    const draft: StoryboardDraft = { approach: 'C', beats: b.beats, shots: messy.shots, subjects: [], normalization: notes };
    const replacement = { beats: [{ beatKey: 'VB01', shots: [fakeShot('VB01', { from: '⟨start⟩', to: '1.1:end' }), fakeShot('VB01', { from: '1.1:end', to: '1.2:end' })] }] };
    // Code's own fixes left nothing blocking: judged only by findings, no repair could ever be kept.
    const judged: string[] = [];
    expect(applyRepair(draft, replacement, history, judged).kept).toEqual([]);
    expect(judged).toEqual(['VB01: the repair was not kept — it removes no blocking finding']);
    const repaired: string[] = [];
    const kept = applyRepair(draft, replacement, history, repaired, { partition: messy.needRepair });
    expect(kept.kept).toEqual(['VB01']);
    expect(kept.draft.shots.filter((s) => s.beatKey === 'VB01').map((s) => `${s.narration!.from}–${s.narration!.to}`)).toEqual(['⟨start⟩–1.1:end', '1.1:end–1.2:end']);
    expect(repaired.at(-1)).toBe('VB01: re-planned by the repair (its shots now cover it within the repair limit)');
    // A replacement as messy as the original is still refused.
    const again: string[] = [];
    expect(applyRepair(draft, { beats: [{ beatKey: 'VB01', shots: [fakeShot('VB01', { from: '1.1:end', to: '1.2:2' }), fakeShot('VB01', { from: '1.2:9', to: '1.2:end' }), fakeShot('VB01', { from: '⟨start⟩', to: '1.3:end' })] }] }, history, again, { partition: ['VB01'] }).kept).toEqual([]);
    expect(again.at(-1)).toMatch(/^VB01: the repair was not kept — its shots still do not cover the beat/);
  });

  it('lets one silence hold one shot, even where two beats meet', () => {
    const history = domainFilm('history', { pauses: { '1.2:0': 1500 } }).facts;
    const notes: string[] = [];
    const b = resolveBeats({ beats: [beat('⟨start⟩', '1.1:end'), beat('1.1:end', '⟨end⟩')], subjects: [] }, history, notes);
    const s = resolveShots(
      [fakeShot('VB01', { from: '⟨start⟩', to: '1.1:end' }), fakeShot('VB01', null, { silenceAt: '1.1:end' }), fakeShot('VB02', null, { silenceAt: '1.1:end' }), fakeShot('VB02', { from: '1.1:end', to: '⟨end⟩' })],
      b.beats,
      { shots: [], subjects: [] },
      history,
      notes,
    );
    expect(s.shots.map((x) => `${x.beatKey} ${x.silenceAt ?? `${x.narration!.from}–${x.narration!.to}`}`)).toEqual(['VB01 ⟨start⟩–1.1:end', 'VB01 1.1:end', 'VB02 1.1:end–⟨end⟩']);
    expect(notes.at(-1)).toBe('VB02: the silence-only shot at 1.1:end was removed (another shot already holds that silence)');
    const p = planStoryboard({ approach: 'C', beats: b.beats, shots: s.shots, subjects: [], normalization: notes }, history);
    expect(p.qa.filter((f) => f.severity === 'BLOCKING')).toEqual([]);
  });

  it('covers a beat that still has no valid plan with one placeholder (SHOT_UNPLANNED), and the timeline still tiles', () => {
    const draft = start();
    const notes: string[] = [];
    const placed = markUnplanned(draft, ['VB02'], facts, notes);
    const p = planStoryboard(placed, facts);
    expect(p.shots.map((s) => [s.key, s.unplanned, s.treatment])).toEqual([['SH001', false, 'ENVIRONMENT'], ['SH004', true, null], ['SH003', false, 'ENVIRONMENT']]);
    expect(p.qa.filter((f) => f.severity === 'BLOCKING').map((f) => `${f.kind} ${f.ref}`)).toEqual(['SHOT_UNPLANNED SH004']);
    expect(p.qa.some((f) => f.kind === 'TIMELINE_GAP' || f.kind === 'NARRATION_UNMAPPED')).toBe(false);
    expect(p.shots[1]!.cost).toBeNull();
    expect(p.costs.unpricedShots).toBe(1);
  });
});

describe('the scripted AI, end to end over the five films and the Tulip-shaped fixture', () => {
  const films: [string, StoryboardFacts][] = [
    ...(['history', 'science', 'business', 'biography', 'investigation'] as DomainName[]).map((n) => [n, domainFilm(n).facts] as [string, StoryboardFacts]),
    ['tulip-shaped', (() => {
      const scope = fixtureScope();
      return syntheticFacts(scope, withRowIds(fixtureDraft(scope)), { pauses: { '1.2:4': 600 }, split: { '3.1': 9 } });
    })()],
  ];
  for (const [name, facts] of films) {
    it(`plans ${name} from a prompt of cut points, with no blocking finding and a tiled clock`, async () => {
      const ai = new FakeStoryboardAI();
      const prompt = facts.spine.points.map((p) => `‖${p.id}‖`).join(' ');
      const beatsOut = (await ai.generateObject({ task: 'storyboard.beats', schema: BeatsOutput, schemaName: 'beats', messages: [{ role: 'user', content: prompt }] })).object;
      const notes: string[] = [];
      const b = resolveBeats(beatsOut, facts, notes);
      expect(b.beats.length).toBe(facts.spine.blocks.length);
      const shotsOut = (await ai.generateObject({ task: 'storyboard.shots', schema: ShotsOutput, schemaName: 'shots', messages: [{ role: 'user', content: b.beats.map((x) => x.key).join(', ') }] })).object;
      const s = resolveShots(shotsOut.shots, b.beats, { shots: [], subjects: b.subjects }, facts, notes);
      const p = planStoryboard({ approach: 'C', beats: b.beats, shots: s.shots, subjects: b.subjects, normalization: notes }, facts);
      expect(p.qa.filter((f) => f.severity === 'BLOCKING')).toEqual([]);
      expect(notes).toEqual([]);
      // Everything a version's rows and content hold is valid under the core contracts.
      for (const shot of p.shots) {
        ShotTiming.parse(shot.timing);
        ShotSpec.parse(shot.direction);
        AssetRequirement.parse(shot.asset);
        VisualCostEstimate.parse(shot.cost);
        ShotEvidence.parse(shot.evidence);
      }
      for (const x of p.beats) VisualBeatContent.parse(x.stored);
      for (const x of p.subjects) ContinuitySpec.parse(x.spec);
      RhythmStats.parse(p.rhythm);
      CostRollup.parse(p.costs);
      z.array(ApproachSummary).length(3).parse(p.approaches.options);
      z.array(CostAlternative).parse(p.alternatives);
      VisualPricingSnapshot.parse(p.pricing);
      expect(p.shots[0]!.startMs).toBe(0);
      expect(p.shots.at(-1)!.endMs).toBe(facts.spine.totalDurationMs);
      expect(ai.calls).toEqual({ 'storyboard.beats': 1, 'storyboard.shots': 1 });
      expect(fakeBeats(prompt).beats).toHaveLength(facts.spine.blocks.length);
    });
  }
});

describe('one person, two looks (KI-977, a channel with staging rules)', () => {
  const someone = (description: string, o: Partial<SubjectOutput> = {}) => mira({ castId: 'R1', name: 'Dan Holt', description, ...o });
  const one = 'the cast member R1';
  /** Said of both, so that each description is much the same as the other: they used to be merged. */
  const LOOK = 'A stout man with a grey moustache, round glasses and heavy hands,';

  it('stay two in prison clothes and out of them, and at the two ends of life; one in another coat', () => {
    const table: [string, SubjectOutput, SubjectOutput, string | null][] = [
      ['a police uniform and a prison jumpsuit', someone(`${LOOK} in a dark police uniform.`), someone(`${LOOK} in an orange jumpsuit.`), null],
      ['a suit and prison clothes, in the clothing', someone('A stout man.', { clothing: 'a grey suit' }), someone('A stout man.', { clothing: 'prison uniform' }), null],
      ['in a coat and an inmate', someone('A stout man in a long coat.'), someone('A stout man, now an inmate.'), null],
      // Told again without his clothes, he is the same prisoner: two of him would be two faces (KI-926).
      ['a prisoner told shorter', someone(`${LOOK} in an orange prison jumpsuit.`), someone('A stout man with a grey moustache.'), one],
      ['a prisoner not described', someone(`${LOOK} in an orange prison jumpsuit.`), someone(''), one],
      ['a prisoner, and one with an empty clothing', someone(LOOK, { clothing: 'prison uniform' }), someone(LOOK, { clothing: ' ' }), one],
      ['a boy and an old man', someone(`${LOOK} here a boy.`), someone(`${LOOK} here an old man.`), null],
      ['a young man and one in his seventies', someone(`${LOOK} here a young man.`), someone(`${LOOK} here in his seventies.`), null],
      ['by the ages given', someone(LOOK, { approximateAge: '20s' }), someone(LOOK, { approximateAge: 'about 70' }), null],
      ['a guard who watches the inmates is no inmate', someone(`${LOOK} guarding the inmates.`), someone(LOOK), one],
      ['a year of birth is no age', someone(LOOK, { approximateAge: 'born 1950' }), someone(LOOK, { approximateAge: '20s' }), one],
      ['a few years on', someone(LOOK, { approximateAge: '30' }), someone(LOOK, { approximateAge: '45' }), one],
      ['a change of coat', someone(`${LOOK} in a brown coat.`), someone(`${LOOK} in a green coat.`), one],
      ['both in prison clothes', someone(`${LOOK} in an orange jumpsuit.`), someone(`${LOOK} in a prison uniform.`), one],
      ["a mechanic's jumpsuit is no prison's", someone(`${LOOK} in a blue jumpsuit.`), someone(`${LOOK} in a coat.`), one],
      ["a prison guard's uniform is not a prisoner's", someone(`${LOOK} in a prison guard uniform.`), someone(`${LOOK} in a coat.`), one],
      ['only one of them says how old', someone('A stout man.'), someone('A stout old man.'), one],
      ['both young', someone(`${LOOK} a young man.`), someone(`${LOOK} a boy almost.`), one],
    ];
    for (const [what, a, b, why] of table) {
      expect(sameSubject(a, b, true), what).toBe(why);
      expect(sameSubject(b, a, true), what).toBe(why);
      // Every other channel tells its subjects apart as it did.
      expect(sameSubject(a, b), what).toBe(one);
    }
    // A place is never young.
    const shop = (description: string) => mira({ castId: null, kind: 'BUILDING', name: 'The shop', description });
    expect(sameSubject(shop('A shop with an old man at the door.'), shop('A shop with a boy at the door.'), true)).toBe('the building of that name');
  });

  it('are both kept in the beats of a channel with people, and merged as before in any other', () => {
    const subjects = [someone(`${LOOK} in a dark police uniform.`, { key: 'CS01' }), someone(`${LOOK} in an orange jumpsuit.`, { key: 'CS02' })];
    const kept = (people: boolean) => resolveBeats({ beats: [beat('⟨start⟩', '⟨end⟩', { subjectKeys: ['CS02'] })], subjects }, domainFilm('history', people ? { people } : {}).facts, []).subjects.map((s) => s.key);
    expect(kept(true)).toEqual(['CS01', 'CS02']);
    expect(kept(false)).toEqual(['CS01']);
  });
});

/** A film of a channel with staging rules, one beat for each of these ranges, and the subjects of its version. */
const HOLT = subject('CS01', { name: 'Elias Brandt', kind: 'CHARACTER', castId: 'R1', castKind: 'REAL_PERSON', basis: 'DOCUMENTED', description: 'A tall harbourmaster in a dark coat.' });
const CROWD = subject('CS02', { name: 'The dock workers', kind: 'CHARACTER', anonymous: true, description: 'Six dock workers in shirts.' });
const QUAY = subject('CS03', { name: 'The quay', kind: 'LOCATION', description: 'A timber quay with a crane.' });
const OFFICE = subject('CS04', { name: 'The office', kind: 'LOCATION', description: 'A small room with a desk.' });
const peopleFilm = () => {
  const { facts } = domainFilm('history', { people: true });
  const draft = sketchDraft(facts, [{ to: '1.2:end' }, { to: '1.3:end' }, { to: '⟨end⟩' }], { subjects: [HOLT, CROWD, QUAY, OFFICE] });
  return { facts, draft };
};
const listed = (subjectKey: string, action = '', interactions: ShotOutput['subjects'][number]['interactions'] = []): ShotOutput['subjects'][number] => ({ subjectKey, role: 'PRIMARY', action, interactions, likeness: 'NONE', speaks: null });

describe('a person named another way is still that person (KI-977, a channel with staging rules)', () => {
  const place = (facts: StoryboardFacts, draft: StoryboardDraft, o: Partial<ShotOutput>, subjects = draft.subjects) => {
    const notes: string[] = [];
    const [shot] = resolveShots([fakeShot('VB03', { from: '1.3:end', to: '⟨end⟩' }, o)], [draft.beats[2]!], { shots: draft.shots.slice(0, 2), subjects }, facts, notes).shots;
    return { shot: shot!, notes };
  };

  it('a cast id or an exact name is read as the key it means, in the subjects, what they do with one another, and the place', () => {
    const { facts, draft } = peopleFilm();
    const { shot, notes } = place(facts, draft, {
      subjects: [listed('R1', 'points', [{ withSubjectKey: 'the dock workers', kind: 'SPEAKS_TO' }]), listed('The Dock Workers')],
      environment: { subjectKey: 'The Quay', description: 'A quay (test).' },
    });
    expect(shot.subjects.map((s) => s.subjectKey)).toEqual(['CS01', 'CS02']);
    expect(shot.subjects[0]!.detail.interactions.map((x) => x.withSubjectKey)).toEqual(['CS02']);
    expect(shot.spec.environment.subjectKey).toBe('CS03');
    expect(notes).toEqual([
      'shot 1 (VB03): the subject "The Quay" is CS03 (The quay)',
      'shot 1 (VB03): the subject "R1" is CS01 (Elias Brandt)',
      'shot 1 (VB03): the subject "the dock workers" is CS02 (The dock workers)',
      'shot 1 (VB03): the subject "The Dock Workers" is CS02 (The dock workers)',
    ].map((n) => expect.stringContaining(n.split(': ')[1]!)));
  });

  it('one person named twice, by key and by cast id, is listed once', () => {
    const { facts, draft } = peopleFilm();
    const { shot } = place(facts, draft, { subjects: [listed('R1', 'points'), listed('CS01')] });
    expect(shot.subjects.map((s) => [s.subjectKey, s.detail.action])).toEqual([['CS01', 'points']]);
  });

  it('one that is nobody, or could be two, is dropped as before; the shot warns and nobody is made up', () => {
    const { facts, draft } = peopleFilm();
    const twice = [...draft.subjects, subject('CS05', { name: 'Elias Brandt, older', kind: 'CHARACTER', castId: 'R1', castKind: 'REAL_PERSON', basis: 'DOCUMENTED' })];
    for (const [ref, subjects] of [['R7', draft.subjects], ['A bystander', draft.subjects], ['R1', twice]] as const) {
      const { shot, notes } = place(facts, draft, { subjects: [listed(ref)] }, subjects);
      expect(shot.subjects, ref).toEqual([]);
      expect(notes.at(-1), ref).toContain(`dropped the subject ${ref}`);
      const p = planStoryboard({ ...draft, shots: [...draft.shots.slice(0, 2), shot], subjects, normalization: notes }, facts);
      expect(p.subjects).toHaveLength(subjects.length);
      expect(p.qa.filter((f) => f.kind === 'NO_PERSON_LISTED' && f.ref === shot.key).map((f) => f.severity)).toEqual(['WARNING']);
      expect(p.qa.filter((f) => f.kind === 'MODEL_REFERENCE_DROPPED' && f.severity === 'WARNING').length, ref).toBeGreaterThan(0);
    }
  });

  it('in the beats too, and never on another channel', () => {
    const keys = (people: boolean) => {
      const notes: string[] = [];
      const { beats } = resolveBeats({ beats: [beat('⟨start⟩', '1.3:end'), beat('1.3:end', '⟨end⟩', { subjectKeys: ['R1', 'the quay'] })], subjects: [mira({ castId: 'R1', name: 'Elias Brandt', description: 'A tall man.' }), mira({ key: 'CS02', castId: null, kind: 'LOCATION', name: 'The quay' })] }, domainFilm('history', people ? { people } : {}).facts, notes);
      return beats[1]!.content.continuity.subjectKeys;
    };
    expect(keys(true)).toEqual(['CS01', 'CS02']);
    expect(keys(false)).toEqual([]);
    const { draft } = peopleFilm();
    const other = place(domainFilm('history').facts, draft, { subjects: [listed('R1')], environment: { subjectKey: 'The quay', description: '' } });
    expect([other.shot.subjects, other.shot.spec.environment.subjectKey]).toEqual([[], null]);
  });
});

describe('a cut point that is not listed (KI-977, a channel with staging rules)', () => {
  const range = (facts: StoryboardFacts, from: string, to: string) => {
    const { draft } = peopleFilm();
    const notes: string[] = [];
    const r = resolveShots([fakeShot('VB02', { from, to })], [draft.beats[1]!], { shots: [], subjects: [] }, facts, notes);
    return { ...r, notes };
  };

  it('is read as the listed one beside it, noted; too far, in another beat or on the other end, the shot is dropped as before', () => {
    const { facts } = peopleFilm();
    const near = range(facts, '1.2:end', '1.3:19');
    expect(near.shots.map((s) => s.narration)).toEqual([{ from: '1.2:end', to: '1.3:end' }]);
    expect(near.notes).toEqual([expect.stringContaining('the cut point 1.3:19 is not in the narration; 1.3:end, the nearest one listed, is used')]);
    expect([near.needRepair, near.lost]).toEqual([[], []]);
    // 1.3:3 is nearest to 1.3:1, which is where the shot starts; the next one is six words on.
    for (const [from, to] of [['1.3:1', '1.3:3'], ['1.2:end', '9.9:3'], ['1.2:end', '2.1:9']] as const) {
      const r = range(facts, from, to);
      expect(r.notes[0], to).toContain('dropped the shot');
      expect(r.lost, to).toEqual([{ beatKey: 'VB02', from, to, description: 'An empty quay at dusk (test).' }]);
      expect(r.needRepair, to).toEqual(['VB02']);
    }
  });

  it('also where a beat starts or ends; another channel keeps its rule', () => {
    const ends = (people: boolean) => {
      const notes: string[] = [];
      const { beats } = resolveBeats({ beats: [beat('⟨start⟩', '1.2:13'), beat('1.2:13', '⟨end⟩')], subjects: [] }, domainFilm('history', people ? { people } : {}).facts, notes);
      return { at: beats.map((b) => `${b.narration.from}–${b.narration.to}`), notes };
    };
    expect(ends(true).at).toEqual(['⟨start⟩–1.2:end', '1.2:end–⟨end⟩']);
    expect(ends(true).notes).toHaveLength(2);
    expect(ends(false).notes.some((n) => n.includes('nearest one listed'))).toBe(false);
    expect(range(domainFilm('history').facts, '1.2:end', '1.3:19')).toMatchObject({ lost: [], needRepair: ['VB02'] });
  });
});

describe('a beat that lost a whole planned shot (KI-977)', () => {
  const shots = [
    fakeShot('VB02', { from: '1.2:end', to: '1.3:end' }),
    // Inside the first: code removes it and the first covers its words.
    fakeShot('VB02', { from: '1.3:9', to: '1.3:16' }, { description: 'The bucket spills (test).' }),
  ];
  const resolve = (people: boolean) => {
    const { draft } = peopleFilm();
    return resolveShots(shots, [draft.beats[1]!], { shots: [], subjects: [] }, domainFilm('history', people ? { people } : {}).facts, []);
  };

  it('goes to the repair however few fixes it took, with what was lost; a beat of another channel is left as code fixed it', () => {
    expect(resolve(true)).toMatchObject({ needRepair: ['VB02'], untiled: [], lost: [{ beatKey: 'VB02', from: '1.3:9', to: '1.3:16', description: 'The bucket spills (test).' }] });
    expect(resolve(false)).toMatchObject({ needRepair: [], untiled: [], lost: [] });
    expect(repairReasons(['VB01', 'VB02'], new Map(), ['VB01'], ['VB02'])).toBe("VB01 (not tiled by the model's shots), VB02 (a planned shot of it could not be placed)");
  });

  const replace = (out: ShotOutput[], sent: { partition?: string[]; lost?: string[] }) => {
    const { facts, draft } = peopleFilm();
    const notes: string[] = [];
    return { kept: applyRepair(draft, { beats: [{ beatKey: 'VB02', shots: out }] }, facts, notes, sent).kept, notes };
  };

  it('takes a replacement that places it, though no blocking finding goes; one that loses a shot again is not kept', () => {
    const placed = [fakeShot('VB02', { from: '1.2:end', to: '1.3:9' }), fakeShot('VB02', { from: '1.3:9', to: '1.3:end' })];
    expect(replace(placed, { lost: ['VB02'] }).kept).toEqual(['VB02']);
    const again = replace(shots, { lost: ['VB02'] });
    expect(again.kept).toEqual([]);
    expect(again.notes).toEqual(['VB02: the repair was not kept — a planned shot of it could not be placed either']);
  });

  it('is not the beat no shots tiled: its replacement covers it and is kept, and what could not be placed is noted', () => {
    const { kept, notes } = replace(shots, { partition: ['VB02'] });
    expect(kept).toEqual(['VB02']);
    expect(notes).toContain('VB02: a shot inside the shot before it was removed');
    expect(notes.at(-1)).toBe('VB02: re-planned by the repair (its shots now cover it within the repair limit)');
  });
});

describe('what a repair may fix on a channel with staging rules (KI-977)', () => {
  it('also a chart without its data and a shot too short to be seen; every other channel’s list is as it was', () => {
    const { facts } = domainFilm('science', { people: true });
    const draft = sketchDraft(facts, [{ to: '2.1:end' }, { to: '⟨end⟩', treatment: 'DATA_VISUALIZATION', shots: [{ claims: [{ claimKey: 'L4', role: 'DATA' }] }] }]);
    const qa = planStoryboard(draft, facts).qa;
    expect(qa.filter((f) => f.severity === 'BLOCKING').map((f) => f.kind)).toEqual(['ASSET_REQUIREMENT_MISSING']);
    expect([...repairFindings(draft, qa).keys()]).toEqual([]);
    expect([...repairFindings(draft, qa, PEOPLE_REPAIRABLE).keys()]).toEqual(['VB02']);
    // The warnings of such a channel never ask for a repair.
    expect(qa.filter((f) => f.kind === 'NO_PERSON_LISTED').length).toBeGreaterThan(0);
    expect(PEOPLE_REPAIRABLE).not.toContain('NO_PERSON_LISTED');
    expect(PEOPLE_REPAIRABLE).not.toContain('WRITTEN_DEVICE');
    expect(PEOPLE_REPAIRABLE).toContain('DURATION_IMPOSSIBLE');
  });
});

describe('what a replacement leaves empty, and what it no longer shows (KI-977)', () => {
  /**
   * VB03's one shot before a repair: Brandt and the workers on the quay, a chest between them; it declares a device it
   * does not show (blocking).
   */
  const before = (facts: StoryboardFacts, draft: StoryboardDraft): StoryboardDraft => {
    const own = draft.shots[2]!;
    const shot = {
      ...own,
      subjects: [HOLT, CROWD].map((s) => ({ subjectKey: s.key, detail: { role: 'PRIMARY' as const, action: '', interactions: [], likeness: 'NONE' as const, speaks: null } })),
      spec: { ...own.spec, description: 'Brandt and the dock workers stand round an iron chest.', environment: { subjectKey: 'CS03', description: 'The quay by night.' }, lighting: 'Torchlight.', mood: 'Tense.', objects: [{ name: 'an iron chest', basis: 'INVENTED' as const, claimKeys: [] }], mustAvoid: [{ text: 'modern clothing', origin: 'STORYBOARD' as const }], uncertaintyDevice: 'SOURCE_SHOWN' as const },
    };
    return { ...draft, shots: [draft.shots[0]!, draft.shots[1]!, shot] };
  };
  const repaired = (o: Partial<ShotOutput>) => {
    const { facts, draft } = peopleFilm();
    const start = before(facts, draft);
    expect(repairFindings(start, planStoryboard(start, facts).qa).has('VB03')).toBe(true);
    const notes: string[] = [];
    const out = applyRepair(start, { beats: [{ beatKey: 'VB03', shots: [fakeShot('VB03', { from: '1.3:end', to: '⟨end⟩' }, o)] }] }, facts, notes);
    return { kept: out.kept, shot: out.draft.shots[2]!, notes };
  };
  const empty: Partial<ShotOutput> = { description: 'Brandt and the dock workers round an iron chest.', environment: { subjectKey: null, description: '' }, lighting: '', mood: '', subjects: [listed('CS01'), listed('CS02')] };

  it('gives back the place and the look the new shot leaves empty, and says so', () => {
    const { kept, shot, notes } = repaired(empty);
    expect(kept).toEqual(['VB03']);
    expect(shot.spec.environment).toEqual({ subjectKey: 'CS03', description: 'The quay by night.' });
    expect([shot.spec.lighting, shot.spec.mood, shot.spec.mustAvoid.map((m) => m.text)]).toEqual(['Torchlight.', 'Tense.', ['modern clothing']]);
    expect(notes.some((n) => /^SH\d+: the place CS03, what it must avoid, .* kept from SH003, which it replaces \(the new plan left them empty\)$/.test(n))).toBe(true);
    expect(notes.some((n) => n.includes('no longer show'))).toBe(false);
  });

  it('leaves what the new shot says: another place by key, or in other words, keeps its own', () => {
    expect(repaired({ ...empty, environment: { subjectKey: 'CS04', description: '' } }).shot.spec.environment).toEqual({ subjectKey: 'CS04', description: '' });
    const moved = { subjectKey: null, description: 'A crowded courtroom with benches and a judge.' };
    expect(repaired({ ...empty, environment: moved }).shot.spec.environment).toEqual(moved);
    expect(repaired({ ...empty, lighting: 'Daylight.' }).shot.spec.lighting).toBe('Daylight.');
  });

  it('keeps a repair that clears the finding whatever it lost, and says what it no longer shows', () => {
    const { kept, notes } = repaired({ ...empty, description: 'A man on a quay.', subjects: [listed('CS01')] });
    expect(kept).toEqual(['VB03']);
    expect(notes).toContain('VB03: dropped "an iron chest", CS02 (The dock workers) — its new shots no longer show what the ones they replace did: check that nothing is missing');
  });

  it('counts nothing as lost that it was asked to take out, nor writing; and does nothing on another channel', () => {
    const { facts, draft } = peopleFilm();
    const start = before(facts, draft);
    const old = { ...start.shots[2]!, spec: { ...start.shots[2]!.spec, objects: ['an iron chest', 'a name card'].map((name) => ({ name, basis: 'INVENTED' as const, claimKeys: [] })) } };
    const now = { ...draft.shots[2]!, key: 'SH009', spec: { ...draft.shots[2]!.spec, description: 'Brandt alone.' }, subjects: old.subjects.slice(0, 1) };
    const said = (asked: string, film = facts) => {
      const notes: string[] = [];
      const [shot] = keepFromBefore([now], [old], { ...draft, shots: draft.shots.slice(0, 2) }, film, () => asked, notes);
      return { lost: notes.filter((n) => n.includes('no longer show')).map((n) => n.split(' — ')[0]), place: shot!.spec.environment.subjectKey };
    };
    expect(said('')).toEqual({ lost: ['VB03: dropped "an iron chest", CS02 (The dock workers)'], place: 'CS03' });
    expect(said('SH003 shows an iron chest and CS02: take them out, and leave the quay')).toEqual({ lost: [], place: null });
    expect(said('', domainFilm('history').facts)).toEqual({ lost: [], place: null });
  });

  it('gives nothing back that would keep the finding alive: the repair that left it out is kept as it is', () => {
    const { facts, draft } = peopleFilm();
    // The look of the film is unreal enough for the device; the old shot asked for a photoreal one of its own (blocking).
    const film: StoryboardFacts = { ...facts, profile: { ...facts.profile, effective: { ...facts.profile.effective, realism: 'ILLUSTRATED' } } };
    const own = draft.shots[2]!;
    const start: StoryboardDraft = { ...draft, shots: [draft.shots[0]!, draft.shots[1]!, { ...own, spec: { ...own.spec, uncertaintyDevice: 'STYLISED_UNREAL', styleOverrides: { realism: 'PHOTOREAL' }, lighting: 'Torchlight.' } }] };
    expect(repairFindings(start, planStoryboard(start, film).qa).get('VB03')!.map((f) => f.kind)).toEqual(['DEVICE_UNREALIZED']);
    const replacement = fakeShot('VB03', { from: '1.3:end', to: '⟨end⟩' }, { uncertaintyDevice: 'STYLISED_UNREAL', lighting: '' });
    const notes: string[] = [];
    const out = applyRepair(start, { beats: [{ beatKey: 'VB03', shots: [replacement] }] }, film, notes);
    expect(out.kept).toEqual(['VB03']);
    expect(out.draft.shots[2]!.spec).toMatchObject({ styleOverrides: {}, lighting: '' });
    expect(notes).toEqual(['VB03: re-planned by the repair (1 blocking finding(s) removed)']);
    // The same for a re-plan with instructions, which would else ask for a paid repair of what code put back.
    const again: string[] = [];
    const rest = { ...start, shots: start.shots.slice(0, 2) };
    const [shot] = keepFromBefore([{ ...out.draft.shots[2]!, key: 'SH009' }], [start.shots[2]!], rest, film, () => '', again);
    expect([shot!.spec.styleOverrides, again]).toEqual([{}, []]);
  });
});

describe('a re-plan asked for in someone’s own words (KI-977)', () => {
  const { facts, draft } = peopleFilm();
  const own = draft.shots[2]!;
  const was = {
    ...own,
    spec: {
      ...own.spec, description: 'A dock worker stands with an empty hand.', composition: 'Low and wide.', mood: 'Tense.', lighting: 'Torchlight.', shotType: 'CLOSE_UP' as const,
      camera: { angle: 'From below.', lens: '35 mm' }, movement: { motion: 'PAN' as const, intensity: 'LOW' as const, note: '' }, environment: { subjectKey: 'CS03', description: 'The quay by night, torches on poles behind the crates near the wall.' },
      mustAvoid: ['a pistol in his hand', 'modern clothing'].map((text) => ({ text, origin: 'STORYBOARD' as const })), styleOverrides: { filmGrain: 'HEAVY' as const },
    },
  };
  /** What VB03's one shot comes to when its new plan leaves all of that empty. */
  const replanned = (asked: string, environment = { subjectKey: 'CS03' as string | null, description: '' }) => {
    const now = { ...own, key: 'SH009', spec: { ...own.spec, description: 'A dock worker lifts a pistol in his hand.', lighting: '', mood: '', environment } };
    const notes: string[] = [];
    const [shot] = keepFromBefore([now], [was], { ...draft, shots: draft.shots.slice(0, 2) }, facts, (k) => instructionsFor(k, [was], asked), notes, inOwnWords(asked));
    const { mustAvoid, lighting, mood, composition, shotType, camera, movement, styleOverrides } = shot!.spec;
    return { look: { mustAvoid: mustAvoid.map((m) => m.text), lighting, mood, composition, shotType, lens: camera.lens, motion: movement.motion, styleOverrides }, place: shot!.spec.environment, notes };
  };
  const NOTHING = { mustAvoid: [], lighting: '', mood: '', composition: '', shotType: null, lens: null, motion: null, styleOverrides: {} };
  const PISTOL = 'Show the pistol in his hand now. No torchlight and no film grain any more.';

  it('leaves empty what its plan leaves empty, and notes it: to avoid nothing, or have no torchlight, is to empty a field', () => {
    const { look, place, notes } = replanned(PISTOL);
    expect(look).toEqual(NOTHING);
    expect(place).toEqual({ subjectKey: 'CS03', description: was.spec.environment.description });
    expect(notes).toEqual([
      "SH009: the place's description kept from SH003, which it replaces (the new plan left it empty)",
      'SH009: what it must avoid, the shot type, the lens, the movement, the style, the composition, the camera, the light, the mood are empty in the plan made to the instructions, and left so (SH003, which it replaces, had them)',
    ]);
    // The Judge's own words too, whichever beat they start with.
    expect(replanned('The Judge sent this back. Fix:\n- SH003: put the pistol in his hand').look).toEqual(NOTHING);
  });

  it('gives back the place, unless it is what was asked about', () => {
    const none = { subjectKey: null, description: '' };
    expect(replanned(PISTOL, none).place).toEqual(was.spec.environment);
    // "The quay" by any word of it; its description by any word of that.
    expect(replanned('Not on a quay any more.', none).place).toEqual(none);
    // Taken to another place by words that do not name this one: the quay was put back under them.
    expect(replanned('Move this to the vault.', none).place).toEqual(none);
    expect(replanned('No torches.', none).place).toEqual({ subjectKey: 'CS03', description: '' });
    // A word that only joins others is about nothing.
    expect(replanned('Put a barrel behind him, near the men.', none).place).toEqual(was.spec.environment);
  });

  it('gives back a place that the words only name, and says so wherever one is left empty', () => {
    const none = { subjectKey: null, description: '' };
    for (const asked of [
      'Show three men on the quay, not two.',
      'The dock worker walks along the old quay faster.',
      'Put him behind the crates on the quay.',
      'Make the quay fuller: more people.',
      'Move him to the front of the quay.',
      'Set the scene at night.',
      'Move it into close-up.',
      "Don't show the quay workers yet.",
      'Do not change this quay, only add people.',
    ]) {
      expect(replanned(asked, none).place, asked).toEqual(was.spec.environment);
      expect(replanned(asked, none).notes.join('\n'), asked).toContain("the place CS03, the place's description kept");
    }
    for (const asked of [
      'Not on a quay any more.',
      'Move this to the vault.',
      'Not CS03.',
      'Replace the quay with the office.',
      'The quay should go.',
    ]) {
      const { notes } = replanned(asked, none);
      expect(notes.join('\n'), asked).toMatch(/SH009: the place CS03,.* empty in the plan made to the instructions/);
    }
  });

  it('is not the note "Fix these" writes, nor said of a beat it says nothing about: there all is given back', () => {
    const { mustAvoid, lighting, styleOverrides } = was.spec;
    const kept = { mustAvoid: mustAvoid.map((m) => m.text), lighting, mood: 'Tense.', composition: 'Low and wide.', shotType: 'CLOSE_UP', lens: '35 mm', motion: 'PAN', styleOverrides };
    const listed = (finding: string) => `Fix each blocking finding below.\nFindings:\n- SH003: ${finding}`;
    expect(replanned(listed('declares ABSENCE, but CS02 acts')).look).toEqual(kept);
    expect(replanned('VB01: less crowded, and no torchlight.').look).toEqual(kept);
    // A thing to avoid that the finding is about is not put back.
    expect(replanned(listed('shows what it must avoid (a pistol in his hand)')).look).toEqual({ ...kept, mustAvoid: ['modern clothing'] });
  });
});

describe('what a re-plan of several beats was told of each (KI-977)', () => {
  const { facts, draft } = peopleFilm();
  const LEAD = "Fix each blocking finding below. Keep each beat's range.\nFindings:";

  it('a line is about the keys it starts with, or names; one with none is about every beat', () => {
    const told = (beatKey: string, text: string) => instructionsFor(beatKey, draft.shots, text);
    const listed = `${LEAD}\n- SH002: declares ABSENCE, but CS02 acts, unlike SH003\n- SH001, SH003: says it as a fact`;
    expect(told('VB02', listed)).toBe(`${LEAD}\n- SH002: declares ABSENCE, but CS02 acts, unlike SH003`);
    expect(told('VB03', listed)).toBe(`${LEAD}\n- SH001, SH003: says it as a fact`);
    expect(told('VB02', 'Show the quay.\nVB03 needs the crane, as SH002 has it.\nVB01: no chest.')).toBe('Show the quay.\nVB03 needs the crane, as SH002 has it.');
    expect(told('VB03', '- VB02: less crowded')).toBe('');
  });

  it('a person or a place another beat was told of is still missed, and still given back, in this one', () => {
    const shot = (i: 1 | 2, over: Partial<StoryboardDraft['shots'][number]['spec']>, keys: string[]) => {
      const own = draft.shots[i]!;
      return { ...own, spec: { ...own.spec, ...over }, subjects: keys.map((subjectKey) => ({ subjectKey, detail: { role: 'PRIMARY' as const, action: '', interactions: [], likeness: 'NONE' as const, speaks: null } })) };
    };
    const quay = { environment: { subjectKey: 'CS03', description: '' } };
    const was = [shot(1, quay, ['CS02']), shot(2, quay, ['CS01', 'CS02'])];
    const now = [shot(1, {}, ['CS02']), shot(2, {}, ['CS01'])].map((s, i) => ({ ...s, key: `SH00${i + 8}` }));
    const notes: string[] = [];
    const asked = `${LEAD}\n- SH002: declares ABSENCE, but CS02 performs an action on screen in CS03`;
    const out = keepFromBefore(now, was, { ...draft, shots: [draft.shots[0]!] }, facts, (k) => instructionsFor(k, was, asked), notes);
    expect(out.map((s) => s.spec.environment.subjectKey)).toEqual([null, 'CS03']);
    expect(notes).toEqual([
      expect.stringMatching(/^SH009: the place CS03 kept from SH003/),
      'VB03: dropped CS02 (The dock workers) — its new shots no longer show what the ones they replace did: check that nothing is missing',
    ]);
  });
});

describe('a shot still too short after the repair (KI-977)', () => {
  /** 1.3 in two shots, the first over its first word alone (600 ms). */
  const short = (people: boolean) => {
    const { facts } = domainFilm('history', people ? { people } : {});
    const draft = sketchDraft(facts, [{ to: '1.2:end' }, { to: '1.3:end', shots: [{ to: '1.3:1', spec: { description: 'Mira turns.' }, subjects: [{ subjectKey: 'CS02', detail: { role: 'PRIMARY', action: '', interactions: [], likeness: 'NONE', speaks: null } }], claims: [{ claimKey: 'H5', role: 'CONTEXT' }] }, { spec: { description: 'Mira runs.' } }] }, { to: '⟨end⟩' }], { subjects: [HOLT, CROWD] });
    return { facts, draft };
  };
  const tooShort = (facts: StoryboardFacts, draft: StoryboardDraft) => planStoryboard(draft, facts).qa.filter((f) => f.kind === 'DURATION_IMPOSSIBLE').map((f) => f.ref);

  it('is folded into the shot beside it in its beat, which keeps its picture and takes the words, the claims and the people', () => {
    const { facts, draft } = short(true);
    expect(tooShort(facts, draft)).toEqual(['SH002']);
    const notes: string[] = [];
    const out = foldShort(draft, ['VB02'], facts, notes);
    expect(tooShort(facts, out)).toEqual([]);
    expect(out.shots.map((s) => [s.key, s.narration!.from, s.narration!.to])).toEqual([['SH001', '⟨start⟩', '1.2:end'], ['SH003', '1.2:end', '1.3:end'], ['SH004', '1.3:end', '⟨end⟩']]);
    expect(out.shots[1]).toMatchObject({ spec: { description: 'Mira runs.' }, claims: [{ claimKey: 'H5', role: 'CONTEXT' }], subjects: [{ subjectKey: 'CS02' }] });
    expect(notes).toEqual([expect.stringMatching(/^SH003: dropped the \d+ ms shot beside it \("Mira turns\."\) — it was too short to be seen; its words, claims and people are kept here$/)]);
  });

  it('goes to the shot after it where the one before cannot take it; the note that neither can comes only then', () => {
    const { facts } = domainFilm('history', { people: true });
    const runs = [{ subjectKey: 'CS02', detail: { role: 'PRIMARY' as const, action: 'runs away', interactions: [], likeness: 'NONE' as const, speaks: null } }];
    // Nobody may act on screen in a shot that declares an absence: taking in the one who runs would block.
    const absent = { spec: { description: 'An empty hook.', uncertaintyDevice: 'ABSENCE' as const } };
    const beside = (after: object) => sketchDraft(facts, [{ to: '1.1:end' }, { to: '1.3:end', shots: [{ to: '1.2:end', ...absent }, { to: '1.3:1', subjects: runs, spec: { description: 'The workers run.' } }, after] }, { to: '⟨end⟩' }], { subjects: [HOLT, CROWD] });
    const plain = beside({ spec: { description: 'The quay again.' } });
    expect(tooShort(facts, plain)).toEqual(['SH003']);
    const notes: string[] = [];
    const out = foldShort(plain, ['VB02'], facts, notes);
    expect(tooShort(facts, out)).toEqual([]);
    expect(out.shots.map((s) => [s.key, s.narration!.from, s.narration!.to]).slice(1, 3)).toEqual([['SH002', '1.1:end', '1.2:end'], ['SH004', '1.2:end', '1.3:end']]);
    expect(notes).toEqual([expect.stringMatching(/^SH004: dropped the \d+ ms shot beside it \("The workers run\."\)/)]);
    const neither: string[] = [];
    const both = beside(absent);
    expect(foldShort(both, ['VB02'], facts, neither)).toBe(both);
    expect(neither).toEqual([expect.stringMatching(/^SH003: it lasts \d+ ms, too short to be seen, and could not be folded into SH002 or SH004 without a new blocking finding$/)]);
  });

  it('is left alone in a beat this job did not plan, with no shot beside it, and on every other channel', () => {
    const { facts, draft } = short(true);
    expect(foldShort(draft, ['VB01', 'VB03'], facts, [])).toBe(draft);
    const alone = sketchDraft(facts, [{ to: '1.2:end' }, { to: '1.3:1' }, { to: '⟨end⟩' }]);
    expect(tooShort(facts, alone)).toEqual(['SH002']);
    expect(foldShort(alone, ['VB02'], facts, [])).toBe(alone);
    const other = short(false);
    expect(foldShort(other.draft, ['VB02'], other.facts, [])).toBe(other.draft);
  });
});
