import { DEFAULT_PRESENTATION_INSTRUCTION, runtimeTarget, type Presentation } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { BLOCKING_FINDINGS, blockingCount, buildArchitecture, forbiddenDevices, toArchitectOutput, type BuiltArchitecture, type FindingKind, type SelectedUnit } from './architecture.ts';
import { EvidenceBase } from './evidence.ts';
import { normalizeMined } from './mining.ts';
import { computeArchitectureReport, type StoryEditorVerdict } from './quality.ts';
import { ArchitectOutput, type ArchitectSequence } from './schemas.ts';
import { FAKE_VALID, fakeArchitectOutput, fakeEvidenceInput, type FakeArchitectOptions } from './testing.ts';

const evidence = new EvidenceBase(fakeEvidenceInput());
const target = runtimeTarget({ targetMinutesMin: 10, targetMinutesMax: 15 });

/**
 * Eight selected units (synthetic dossier):
 * S01 Contracts… C001,C020 · S02 The tavern colleges C002,C017 · S03 The innkeeper's orphans C003,C004 (Jan Testbroek)
 * S04 The auction where nobody came C005,C020 · S05 Buyers who refused to pay C006 (PROBABLE),C007
 * S06 Proefman in court C008,C018 (both PROBABLE; Cornelis Proefman) · S07 The Semper Augustus price C009 (DISPUTED)
 * S08 The ruin that never happened C010 (MYTH),C016
 */
const units: SelectedUnit[] = normalizeMined(FAKE_VALID.slice(0, 8), evidence, { firstRef: 1, known: [], rejected: [] }).kept.map((d, i) => ({
  ...d,
  id: `cand-${i + 1}`,
  key: `S0${i + 1}`,
  notes: null,
  rankScore: 7 - i * 0.1,
  status: 'PROPOSED',
  priority: 'NORMAL',
  editorNotes: null,
  selectionOrder: null,
  reserve: false,
}));

const verdictOf = (k: string) => evidence.claim(k)?.verdict;
const fakeUnits = (us: readonly SelectedUnit[]) => us.map((u) => ({ key: u.key, claims: u.claimKeys, characters: u.characters.map((c) => ({ name: c.name, kind: c.kind })) }));

/** A rule-abiding architecture of the units (one sequence each, 100 s), changed by `edit`. */
function draft(edit: (o: ArchitectOutput) => void = () => {}, opts: FakeArchitectOptions = {}, us: readonly SelectedUnit[] = units): ArchitectOutput {
  const out = fakeArchitectOutput(fakeUnits(us), verdictOf, { secondsPerSequence: 100, ...opts });
  edit(out);
  return out;
}

const build = (raw: ArchitectOutput, us: readonly SelectedUnit[] = units) => buildArchitecture(raw, evidence, us);
const kinds = (b: BuiltArchitecture) => b.findings.map((f) => f.kind);
const details = (b: BuiltArchitecture, kind: FindingKind) => b.findings.filter((f) => f.kind === kind).map((f) => `${f.sequence ?? '-'}: ${f.detail}`);
const seq = (o: ArchitectOutput, n: number) => o.sequences[n - 1]!;
const beat = (o: ArchitectOutput, n: number, j: number) => seq(o, n).beats[j - 1]!;
const castId = (o: ArchitectOutput, name: string) => o.cast.find((m) => m.name === name)!.id;

function report(built: BuiltArchitecture, extra: Partial<Parameters<typeof computeArchitectureReport>[0]> = {}, us: readonly SelectedUnit[] = units) {
  return computeArchitectureReport({ content: built.content, evidence, units: us, findings: built.findings, issues: [], normalizations: built.notes, target, ...extra });
}
const statusOf = (r: ReturnType<typeof report>, id: string) => r.checks.find((c) => c.id === id)?.status;

const COMPOSITE = { name: 'Pieter Graanhout' };
const speech = (speakerId: string, text: string, kind: 'INVENTED' | 'RECORDED_QUOTE', claimKey: string | null = null) => ({ speakerId, text, kind, claimKey });
type Beat = ArchitectSequence['beats'][number];
const fiction = (description: string, castIds: string[], extra: Partial<Beat> = {}): Beat => ({ function: 'ESCALATION', basis: 'FICTION', description, claimKeys: [], castIds, speech: [], ...extra });

describe('Story Engine 2.0 architecture: a clean blueprint', () => {
  it('derives beat ids, sources, status, confidence and the reconstruction level, and passes the gate', () => {
    const built = build(draft());
    expect(built.findings).toEqual([]);
    const c = built.content;
    expect(c.engineVersion).toBe(2);
    expect(c.sequences).toHaveLength(8);

    const s3 = c.sequences[2]!;
    expect(s3).toMatchObject({ number: 3, candidateIds: ['cand-3'], candidateKeys: ['S03'], claimKeys: ['C003', 'C004'], historicalStatus: 'ESTABLISHED', historicalConfidence: 10 });
    expect(s3.sourceIds.sort()).toEqual(['src-B', 'src-E']);
    expect(s3.beats.map((b) => `${b.id} ${b.basis}`)).toEqual(['3.1 RECONSTRUCTION', '3.2 DOCUMENTED', '3.3 DOCUMENTED', '3.4 DOCUMENTED']);

    // Uncertain history keeps its status, with the instruction its verdict requires.
    expect(c.sequences[4]!.presentation).toEqual([{ claimKey: 'C006', presentation: 'HEDGE', instruction: 'Records suggest this: word it as probable, not certain (test).' }]);
    expect(c.sequences[6]!).toMatchObject({ historicalStatus: 'CONTESTED', presentation: [{ claimKey: 'C009', presentation: 'PRESENT_AS_DISPUTED' }] });
    expect(c.sequences[7]!).toMatchObject({ historicalStatus: 'MYTH_INVESTIGATION', presentation: [{ claimKey: 'C010', presentation: 'INVESTIGATE_AS_MYTH' }] });

    // The viewer's POV is a declared fictional device; real cast is grounded in the selected units.
    expect(c.cast.find((m) => m.id === 'pov')).toMatchObject({ kind: 'POV_PROXY', claimKeys: [] });
    expect(c.cast.find((m) => m.name === 'Jan Testbroek')).toMatchObject({ kind: 'REAL_PERSON', claimKeys: ['C003', 'C004'] });
    expect(c.reconstruction).toEqual({ level: 'MEDIUM', beats: 32, shares: { DOCUMENTED: 0.47, RECONSTRUCTION: 0.25, UNCERTAIN: 0.28, FICTION: 0 } });

    const r = report(built);
    expect(r.passed).toBe(true);
    // Sequence 7 rests on one disputed claim: shaky, so a warning for the editor.
    expect(r.checks.filter((x) => x.status !== 'PASS').map((x) => `${x.id}:${x.status}`)).toEqual(['historical_confidence:WARN']);
  });

  it('round-trips through the reviewers\' shape: beat ids shown, derived fields re-derived', () => {
    const built = build(draft());
    const shown = toArchitectOutput(built.content);
    expect(shown.sequences[0]!.beats[0]).toMatchObject({ id: '1.1' });
    const again = build(ArchitectOutput.parse(shown));
    expect(again.findings).toEqual([]);
    expect(again.content).toEqual(built.content);
  });

  it('supports different narrative modes per sequence, around one main mode', () => {
    const modes = ['HEIST_OPERATION', 'COURTROOM_DISPUTE', 'MYTH_VS_RECORD', 'COUNTDOWN', 'CHARACTER_FOLLOW', 'RISE_AND_FALL', 'INVESTIGATION', 'HISTORICAL_MYSTERY'] as const;
    const built = build(
      draft((o) => {
        o.narrativeMode = 'INVESTIGATION';
        o.secondaryModes = ['MYTH_VS_RECORD', 'INVESTIGATION', 'MYTH_VS_RECORD'];
        o.povStrategy = { type: 'INVESTIGATOR', description: 'The narrator opens the files one by one.' };
        o.sequences.forEach((s, i) => (s.mode = modes[i]!));
      }),
    );
    expect(built.findings).toEqual([]);
    expect(built.content).toMatchObject({ narrativeMode: 'INVESTIGATION', secondaryModes: ['MYTH_VS_RECORD'], povStrategy: { type: 'INVESTIGATOR' } });
    expect(built.content.sequences.map((s) => s.mode)).toEqual([...modes]);
  });
});

describe('Story Engine 2.0 architecture: information classes', () => {
  it('reconstruction: a reconstructed, documented or uncertain beat cites its claims; only fiction may cite none', () => {
    const built = build(draft((o) => (beat(o, 2, 1).claimKeys = [])));
    expect(details(built, 'BEAT_WITHOUT_EVIDENCE')).toEqual(['2: beat 2.1 is RECONSTRUCTION but cites no claim']);
    expect(statusOf(report(built), 'information_classes')).toBe('FAIL');
  });

  it('documented fact rests on ESTABLISHED claims only: any other beat is relabelled UNCERTAIN, a myth is refused', () => {
    const built = build(draft(undefined, { allDocumented: true }));
    // KI-996: the verdict settles the label, so the plan is not refused for it.
    expect(built.content.sequences.slice(4, 7).map((s) => s.beats.map((b) => b.basis).join(' '))).toEqual([
      'RECONSTRUCTION UNCERTAIN DOCUMENTED UNCERTAIN',
      'RECONSTRUCTION UNCERTAIN UNCERTAIN UNCERTAIN',
      'RECONSTRUCTION UNCERTAIN UNCERTAIN UNCERTAIN',
    ]);
    expect(built.notes).toContain('Sequence 5: beat 5.2 is now UNCERTAIN, not DOCUMENTED: it rests on C006 (PROBABLE)');
    // A myth told as fact is not mended by another label.
    expect(details(built, 'DOCUMENTED_NOT_ESTABLISHED')).toEqual(['8: beat 8.2 is presented as documented fact but rests on C010 (MYTH): label it UNCERTAIN with its presentation']);
    expect(details(built, 'MYTH_NOT_INVESTIGATED')).toEqual(['8: beat 8.2 uses a MYTH claim outside an UNCERTAIN beat; myths are told as investigations']);
    const r = report(built);
    expect(r.passed).toBe(false);
    expect(statusOf(r, 'information_classes')).toBe('FAIL');
    expect(statusOf(r, 'presentation')).toBe('FAIL');
  });

  it('the reconstruction budget only warns: the editor decides', () => {
    const built = build(
      draft((o) => {
        for (const s of o.sequences) for (const b of s.beats) if (b.basis === 'DOCUMENTED') b.basis = 'RECONSTRUCTION';
        seq(o, 1).beats.push(...Array.from({ length: 12 }, () => fiction('The viewer imagines the crowd (test).', ['pov'])));
      }),
    );
    expect(kinds(built).filter((k) => k === 'RECONSTRUCTION_BUDGET')).toHaveLength(2);
    expect(details(built, 'RECONSTRUCTION_BUDGET')).toEqual(['-: reconstruction and fiction make up 79% of the beats (budget 40%)', '-: fiction makes up 27% of the beats (budget 25%)']);
    expect(built.content.reconstruction.level).toBe('HIGH');
    expect(blockingCount(built.findings)).toBe(0);
    const r = report(built);
    expect(statusOf(r, 'reconstruction_budget')).toBe('WARN');
    expect(r.passed).toBe(true);
  });
});

describe('Story Engine 2.0 architecture: fiction stays labelled and out of the record', () => {
  it('accepts a declared, justified composite who observes and speaks invented lines in a FICTION beat', () => {
    const built = build(draft(undefined, { composite: COMPOSITE }));
    expect(built.findings).toEqual([]);
    const f1 = built.content.cast.find((m) => m.id === 'F1')!;
    expect(f1).toMatchObject({ kind: 'FICTIONAL_COMPOSITE', name: 'Pieter Graanhout', claimKeys: ['C001'] });
    const line = built.content.sequences[0]!.beats.find((b) => b.basis === 'FICTION')!;
    expect(line.speech).toEqual([{ speakerId: 'F1', text: 'Everyone here is buying paper, not flowers.', kind: 'INVENTED', claimKey: null }]);
  });

  it('flags undeclared characters, composites named like real people or without a basis, and fiction in documented beats', () => {
    const built = build(
      draft(
        (o) => {
          beat(o, 2, 2).castIds.push('F9');
          o.cast.push({ id: 'F2', name: 'Cornelis Testbroek', kind: 'FICTIONAL_COMPOSITE', description: 'A buyer.', claimKeys: ['C002'], justification: 'Needed to follow a buyer.' });
          o.cast.push({ id: 'F3', name: 'Grietje Zonderbron', kind: 'FICTIONAL_COMPOSITE', description: 'A seller.', claimKeys: ['C013'], justification: '' });
          beat(o, 3, 2).castIds.push('F1');
          beat(o, 4, 2).castIds.push('pov');
        },
        { composite: COMPOSITE },
      ),
    );
    expect(details(built, 'UNDECLARED_CHARACTER')).toEqual(['2: beat 2.2 uses the cast id "F9", which is not declared in the cast']);
    expect(details(built, 'FICTION_NAME_COLLISION')).toEqual(['-: the fictional composite "Cornelis Testbroek" is named like someone in the dossier; a fictional character needs a name nobody in the record has']);
    expect(details(built, 'COMPOSITE_WITHOUT_BASIS')).toEqual([
      '-: the fictional composite "Grietje Zonderbron" cites no claim establishing that people like them existed',
      '-: the fictional composite "Grietje Zonderbron" does not say why the device is needed',
    ]);
    expect(details(built, 'FICTION_IN_DOCUMENTED_BEAT')).toEqual([
      "3: beat 3.2 is presented as documented fact but involves Pieter Graanhout; fictional characters never take part in a documented action",
      '4: beat 4.2 is presented as documented fact but involves You; fictional characters never take part in a documented action',
    ]);
    // Three composites and a POV: more devices than the limit, which only warns.
    expect(details(built, 'TOO_MANY_FICTIONAL')).toEqual(['-: 1 POV and 3 fictional composites (one POV and up to two composites before a warning)']);
    const r = report(built);
    expect(statusOf(r, 'fiction_labelled')).toBe('FAIL');
    expect(statusOf(r, 'fiction_boundary')).toBe('FAIL');
    expect(statusOf(r, 'fiction_limits')).toBe('WARN');
  });

  it('lets fictional characters observe real people, never speak to, touch or trade with them', () => {
    const observe = build(
      draft(
        (o) => {
          seq(o, 3).beats.push(fiction('Graanhout watches Testbroek from across the room (test).', ['F1', castId(o, 'Jan Testbroek')]));
        },
        { composite: COMPOSITE },
      ),
    );
    expect(observe.findings).toEqual([]);

    const interact = build(
      draft(
        (o) => {
          const jan = castId(o, 'Jan Testbroek');
          seq(o, 3).beats.push(fiction('Graanhout hands Testbroek a purse (test).', ['F1', jan]));
          beat(o, 3, 1).description = 'Testbroek greets you at the door (test).';
        },
        { composite: COMPOSITE },
      ),
    );
    expect(details(interact, 'FICTION_REAL_INTERACTION')).toEqual([
      '3: beat 3.1: a fictional character and a real person interact ("Testbroek greets you at the door (test)."); fictional characters may only observe real people',
      '3: beat 3.5: a fictional character and a real person interact ("Graanhout hands Testbroek a purse (test)."); fictional characters may only observe real people',
    ]);
    expect(statusOf(report(interact), 'fiction_boundary')).toBe('FAIL');
  });

  it('lets real people ask, tell, take, pay and sign when nobody in the plan is invented (KI-994)', () => {
    const lines = [
      'Testbroek tells the court everything (test).',
      'Testbroek asks Proefman for the money (test).',
      'Testbroek takes the bulbs to the auction (test).',
      'Testbroek signs over the bulbs for his orphans (test).',
      'Proefman says there is no money (test).',
      'The florists offer ten guilders (test).',
    ];
    /** The clean plan without its "You": the cast of a channel that invents nobody. */
    const nobodyInvented = (text: string) =>
      draft((o) => {
        o.cast = o.cast.filter((m) => m.id !== 'pov');
        for (const s of o.sequences) for (const b of s.beats) b.castIds = b.castIds.filter((id) => id !== 'pov');
        beat(o, 3, 2).description = text;
      });
    for (const text of lines) {
      const built = build(nobodyInvented(text));
      expect(details(built, 'FICTION_REAL_INTERACTION'), text).toEqual([]);
      expect(statusOf(report(built), 'fiction_boundary'), text).toBe('PASS');
    }
    // With an invented person in the cast the rule still catches the two of them together.
    const together = build(draft((o) => (beat(o, 3, 2).description = 'Testbroek offers Graanhout ten guilders (test).'), { composite: COMPOSITE }));
    expect(details(together, 'FICTION_REAL_INTERACTION')).toHaveLength(1);
  });

  it('warns when a real person seems to be given an inner life no source records', () => {
    const built = build(draft((o) => (beat(o, 3, 2).description = 'Testbroek fears what the auction will bring (test).')));
    expect(kinds(built)).toEqual(['POSSIBLE_REAL_INTERIORITY']);
    expect(statusOf(report(built), 'real_interiority')).toBe('WARN');
    expect(report(built).passed).toBe(true);
  });
});

describe('Story Engine 2.0 architecture: speech and quotations', () => {
  it('never presents fictional dialogue as a historical quotation', () => {
    const built = build(
      draft(
        (o) => {
          const jan = castId(o, 'Jan Testbroek');
          beat(o, 3, 1).speech.push(speech(jan, 'My children will be rich.', 'INVENTED'));
          beat(o, 3, 2).speech.push(speech('pov', 'What are we buying?', 'INVENTED'));
          seq(o, 1).beats.find((b) => b.basis === 'FICTION')!.speech.push(speech('F1', 'buyers signed contracts for bulbs that were still in the ground', 'RECORDED_QUOTE', 'C001'));
        },
        { composite: COMPOSITE },
      ),
    );
    expect(details(built, 'INVENTED_SPEECH_REAL_PERSON')).toEqual(['3: beat 3.1 gives Jan Testbroek, a real person, an invented line: "My children will be rich."']);
    expect(details(built, 'FICTION_IN_DOCUMENTED_BEAT')).toEqual(['3: beat 3.2 is presented as documented fact but contains an invented line', '3: beat 3.2 is presented as documented fact but involves You; fictional characters never take part in a documented action']);
    expect(details(built, 'FICTIONAL_RECORDED_QUOTE')).toEqual(['1: beat 1.4 gives Pieter Graanhout, a fictional character, a recorded quotation']);
    // The words are verified, but the fiction beat cites no claim: still not a verified quotation of it.
    expect(details(built, 'UNVERIFIED_QUOTE')).toEqual(['1: beat 1.4: "buyers signed contracts for bulbs that were still in the ground" is not a verified quotation of C001 (not cited by the beat)']);
    expect(statusOf(report(built), 'quotations')).toBe('FAIL');
  });

  it('accepts a recorded quotation only when it is a verified quotation of a claim the beat cites', () => {
    const florists = (o: ArchitectOutput) => castId(o, 'florists');
    const verified = build(draft((o) => beat(o, 2, 2).speech.push(speech(florists(o), 'they meet in the inn to trade bulbs they have never seen', 'RECORDED_QUOTE', 'C002'))));
    expect(verified.findings).toEqual([]);
    const elided = build(draft((o) => beat(o, 2, 2).speech.push(speech(florists(o), 'they meet in the inn … bulbs they have never seen', 'RECORDED_QUOTE', 'C002'))));
    expect(elided.findings).toEqual([]);

    const altered = build(draft((o) => beat(o, 2, 2).speech.push(speech(florists(o), 'they meet in the inn to trade tulips worth a fortune', 'RECORDED_QUOTE', 'C002'))));
    expect(details(altered, 'UNVERIFIED_QUOTE')).toEqual(['2: beat 2.2: "they meet in the inn to trade tulips worth a fortune" is not a verified quotation of C002']);
  });

  it('allows quotation marks only around verified words or a planned invented line', () => {
    const built = build(
      draft(
        (o) => {
          beat(o, 2, 2).description = 'A pamphlet says they "meet in the inn to trade bulbs" (test).';
          beat(o, 2, 3).description = 'The town calls them "fools who buy the wind" (test).';
          seq(o, 1).escalation = 'The phrase "everyone here is buying paper" spreads (test).';
        },
        { composite: COMPOSITE },
      ),
    );
    expect(details(built, 'UNVERIFIED_QUOTATION')).toEqual(['2: "fools who buy the wind" is in quotation marks but is neither a verified quotation from the evidence nor a planned invented line']);
  });
});

describe('Story Engine 2.0 architecture: uncertain history keeps its status', () => {
  it('gives every claim that is not ESTABLISHED the presentation its verdict requires where the plan gives none', () => {
    const built = build(draft(undefined, { omitPresentation: true }));
    expect(built.findings).toEqual([]);
    expect(built.content.sequences.flatMap((s) => s.presentation)).toEqual([
      { claimKey: 'C006', presentation: 'HEDGE', instruction: DEFAULT_PRESENTATION_INSTRUCTION.HEDGE },
      { claimKey: 'C008', presentation: 'HEDGE', instruction: DEFAULT_PRESENTATION_INSTRUCTION.HEDGE },
      { claimKey: 'C018', presentation: 'HEDGE', instruction: DEFAULT_PRESENTATION_INSTRUCTION.HEDGE },
      { claimKey: 'C009', presentation: 'PRESENT_AS_DISPUTED', instruction: DEFAULT_PRESENTATION_INSTRUCTION.PRESENT_AS_DISPUTED },
      { claimKey: 'C010', presentation: 'INVESTIGATE_AS_MYTH', instruction: DEFAULT_PRESENTATION_INSTRUCTION.INVESTIGATE_AS_MYTH },
    ]);
    expect(built.notes).toContain('Sequence 7: the presentation of C009 (DISPUTED) has no instruction: the standard one for PRESENT_AS_DISPUTED is used');
    expect(statusOf(report(built), 'presentation')).toBe('PASS');
  });

  it('sets the presentation by the verdict; words for a less careful telling go with their label', () => {
    const told = (n: number, claimKey: string, presentation: Presentation, instruction: string) =>
      build(draft((o) => (seq(o, n).presentation = [{ claimKey, presentation, instruction }]))).content.sequences[n - 1]!.presentation[0];
    const { PRESENT_AS_DISPUTED: disputed, INVESTIGATE_AS_MYTH: myth, HEDGE: hedge } = DEFAULT_PRESENTATION_INSTRUCTION;
    expect(told(7, 'C009', 'STATE', 'State it plainly.')).toEqual({ claimKey: 'C009', presentation: 'PRESENT_AS_DISPUTED', instruction: disputed });
    expect(told(7, 'C009', 'HEDGE', 'Records suggest it was offered.')).toEqual({ claimKey: 'C009', presentation: 'PRESENT_AS_DISPUTED', instruction: disputed });
    expect(told(8, 'C010', 'PRESENT_AS_DISPUTED', 'Some say so.')).toEqual({ claimKey: 'C010', presentation: 'INVESTIGATE_AS_MYTH', instruction: myth });
    // More careful than its verdict asks: the words stay, after the standard ones.
    expect(told(5, 'C006', 'PRESENT_AS_UNCONFIRMED', 'Nobody can confirm it.')).toEqual({ claimKey: 'C006', presentation: 'HEDGE', instruction: `${hedge} Nobody can confirm it.` });
  });

  it('a PROBABLE claim is hedged in words: an instruction that names no doubt gets the standard hedge first', () => {
    const told = (instruction: string) => build(draft((o) => (seq(o, 5).presentation = [{ claimKey: 'C006', presentation: 'HEDGE', instruction }])));
    for (const good of ['Contemporary accounts indicate that many refused to pay.', 'Records suggest many buyers refused.', 'By most accounts he is the author.']) {
      expect(told(good).content.sequences[4]!.presentation[0]!.instruction).toBe(good);
    }
    for (const weak of ['This claim is probable.', 'Name him as the author.', 'Attribute it to the state archive.']) {
      const built = told(weak);
      expect(built.findings).toEqual([]);
      expect(built.content.sequences[4]!.presentation[0]!.instruction).toBe(`${DEFAULT_PRESENTATION_INSTRUCTION.HEDGE} ${weak}`);
    }
    // One that asks for a plain telling is not kept beside the hedge: the writer could follow either.
    for (const plain of ['State that many buyers refused to pay.', 'State plainly as fact that every buyer refused to pay.', 'Say it plainly.', 'Tell it as an established fact.']) {
      const built = told(plain);
      expect(built.content.sequences[4]!.presentation[0]!.instruction, plain).toBe(DEFAULT_PRESENTATION_INSTRUCTION.HEDGE);
      expect(built.notes, plain).toContain('Sequence 5: the presentation of C006 (PROBABLE) did not word its hedge: the standard one takes its place');
    }
  });

  it('tells a myth as an investigation: a MYTH claim belongs in an UNCERTAIN beat', () => {
    const built = build(draft((o) => (beat(o, 8, 2).basis = 'RECONSTRUCTION')));
    expect(details(built, 'MYTH_NOT_INVESTIGATED')).toEqual(['8: beat 8.2 uses a MYTH claim outside an UNCERTAIN beat; myths are told as investigations']);
    expect(statusOf(report(built), 'presentation')).toBe('FAIL');
  });
});

describe('Story Engine 2.0 architecture: the evidence boundary', () => {
  it('rejects claims that are not in the approved dossier, wherever they are cited', () => {
    const built = build(
      draft((o) => {
        beat(o, 1, 2).claimKeys.push('C999');
        seq(o, 2).claimKeys.push('C998');
        o.cast[1]!.claimKeys.push('C997');
      }),
    );
    expect(details(built, 'UNKNOWN_CLAIM')).toEqual([
      '-: the cast member Haarlem buyers cites C997, which is not in the approved dossier',
      '1: beat 1.2 cites C999, which is not in the approved dossier',
      '2: its story evidence cites C998, which is not in the approved dossier',
    ]);
    expect(statusOf(report(built), 'information_classes')).toBe('FAIL');
    // Nothing unknown reaches the stored architecture.
    expect(built.content.sequences.flatMap((s) => [...s.claimKeys, ...s.beats.flatMap((b) => b.claimKeys)]).every((k) => evidence.has(k))).toBe(true);
  });

  it('uses only the selected units\' claims as story evidence; other dossier claims only orient, with a purpose', () => {
    const outside = build(draft(undefined, { outsideCore: 'C013' }));
    expect(details(outside, 'CORE_OUTSIDE_SELECTION')).toEqual(["1: uses C013 as story evidence, but it is not a claim of the selected units (make it a labelled context claim or drop it)"]);
    expect(details(outside, 'BEAT_OUTSIDE_SELECTION')).toEqual(["1: beat 1.3 rests on C013, outside the selected units' claims (background may only orient)"]);
    expect(statusOf(report(outside), 'core_evidence')).toBe('FAIL');

    const context = build(draft(undefined, { contextClaims: [{ claimKey: 'C013', purpose: 'How the pamphlets shaped later accounts' }] }));
    expect(context.findings).toEqual([]);
    const first = context.content.sequences[0]!;
    expect(first.contextClaims).toEqual([{ claimKey: 'C013', purpose: 'How the pamphlets shaped later accounts' }]);
    expect(first.claimKeys).not.toContain('C013');
    expect(first.contextSourceIds.length).toBeGreaterThan(0);

    const misused = build(
      draft(
        (o) => {
          beat(o, 1, 3).claimKeys.push('C013');
          seq(o, 1).contextClaims[0]!.purpose = '';
        },
        { contextClaims: [{ claimKey: 'C013', purpose: 'x' }] },
      ),
    );
    expect(kinds(misused).sort()).toEqual(['BEAT_OUTSIDE_SELECTION', 'CONTEXT_WITHOUT_PURPOSE']);
  });

  it('every sequence tells a selected unit', () => {
    const built = build(draft((o) => (seq(o, 2).candidateKeys = ['S99'])));
    expect(details(built, 'NO_UNIT')).toEqual(['2: tells no selected story unit, so it would be a new story']);
    expect(built.notes).toContain('Sequence 2: S99 is not a selected unit; ignored');
  });

  it('links one claim for a real cast member present in a sequence that cites none of theirs', () => {
    const built = build(
      draft((o) => {
        const jan = o.cast.find((m) => m.name === 'Jan Testbroek')!;
        jan.claimKeys = ['C004'];
        beat(o, 5, 2).castIds.push(jan.id);
      }),
    );
    expect(built.findings).toEqual([]);
    expect(built.content.sequences[4]!.claimKeys).toEqual(['C004', 'C006', 'C007']);
    expect(built.notes).toContain('Sequence 5: linked C004 (evidence for Jan Testbroek)');
  });
});

describe('Story Engine 2.0 architecture: no invented names, places, figures or dates', () => {
  it('rejects figures and dates that are not in the selected units\' evidence, wherever they appear', () => {
    const built = build(
      draft((o) => {
        beat(o, 2, 2).description = 'Buyers pay 7,777 guilders for one bulb (test).';
        beat(o, 2, 1).speech.push(speech('pov', 'That is 4,321 guilders!', 'INVENTED'));
        seq(o, 2).setting.date = { value: '1625', basis: 'RECONSTRUCTION' };
        o.logline = 'Twelve thousand people and 12,000 tulips (test).';
      }),
    );
    expect(details(built, 'UNSUPPORTED_FIGURE')).toEqual([
      "-: the documentary's framing (logline, thesis, cast) uses the figure 12000, which is not in the evidence it rests on",
      "2: uses the figure 4321, which is not in the selected units' evidence",
      "2: uses the figure 7777, which is not in the selected units' evidence",
      "2: uses the figure 1625, which is not in the selected units' evidence",
    ]);
    expect(statusOf(report(built), 'supported_figures')).toBe('FAIL');
  });

  it('links a figure found in another selected unit\'s claim, and then requires that claim\'s presentation', () => {
    const built = build(
      draft((o) => {
        beat(o, 1, 2).description = 'Elsewhere a whole estate sells for 90,000 guilders (test).';
        seq(o, 1).visual.mustShow.push({ detail: 'a price list showing 5,500 guilders', claimKeys: ['C001'] });
      }),
    );
    expect(built.notes).toEqual(expect.arrayContaining(['Sequence 1: linked C003 (source of the figure 90000)', 'Sequence 1: linked C009 (source of the figure 5500)']));
    expect(built.content.sequences[0]!.claimKeys).toEqual(['C001', 'C003', 'C009', 'C020']);
    expect(details(built, 'MISSING_PRESENTATION')).toEqual([
      '1: uses C009 (DISPUTED) without saying how the narration must present it (PRESENT_AS_DISPUTED) (the evidence rules linked it for the figure 5500: add the instruction, or drop the figure 5500)',
    ]);
  });

  it('rejects invented and outside people, and names or places nobody in the evidence has', () => {
    // Without S08 (whose myth claim quotes Mackay), Mackay is outside the selected units' evidence.
    const seven = units.slice(0, 7);
    const built = build(
      draft(
        (o) => {
          o.cast.push({ id: 'R90', name: 'Hendrik Fakename', kind: 'REAL_PERSON', description: 'A trader.', claimKeys: ['C001'], justification: '' });
          o.cast.push({ id: 'R91', name: 'Charles Mackay', kind: 'REAL_PERSON', description: 'An author.', claimKeys: ['C009'], justification: '' });
          o.cast.push({ id: 'R92', name: 'the town guards', kind: 'REAL_GROUP', description: 'Guards.', claimKeys: [], justification: '' });
          beat(o, 1, 2).castIds.push('R90');
          beat(o, 4, 2).description = 'Willem Fakerson arrives at the inn as the bidding fails (test).';
          seq(o, 7).reveal = 'As Mackay later wrote, the price was a moral tale (test).';
        },
        {},
        seven,
      ),
      seven,
    );
    expect(details(built, 'UNGROUNDED_PERSON')).toEqual(['-: "Hendrik Fakename" is not in the selected units or their evidence']);
    expect(details(built, 'PERSON_OUTSIDE_SELECTION')).toEqual([
      "-: the cast lists Charles Mackay, who appears in the dossier but not in the selected units' evidence",
      "7: mentions Charles Mackay, who appears in the dossier but not in the selected units' evidence",
    ]);
    expect(details(built, 'CAST_WITHOUT_EVIDENCE')).toEqual(['-: the group "the town guards" is not grounded in the selected units\' claims']);
    expect(details(built, 'UNKNOWN_NAME')).toEqual(['4: names "Fakerson", which is neither in the evidence nor a declared cast member (an invented person or place?)']);
    // Dropped cast never reaches the architecture.
    expect(built.content.cast.map((m) => m.name)).not.toEqual(expect.arrayContaining(['Hendrik Fakename']));
    expect(built.content.sequences[0]!.castIds).not.toContain('R90');
    expect(statusOf(report(built, {}, seven), 'grounded_people')).toBe('FAIL');
    expect(statusOf(report(built, {}, seven), 'fiction_labelled')).toBe('FAIL');
  });

  it('keeps setting and visual details honest: documented places and times are in the evidence', () => {
    const built = build(
      draft((o) => {
        seq(o, 1).setting.location = { value: 'Haarlem', basis: 'DOCUMENTED' };
        seq(o, 2).setting.location = { value: 'Amsterdam', basis: 'DOCUMENTED' };
        seq(o, 3).setting.timeOfDay = { value: 'midnight', basis: 'DOCUMENTED' };
        seq(o, 4).visual.mustShow.push({ detail: 'a ledger of debts', claimKeys: [] });
      }),
    );
    // KI-996: a place or time its evidence does not give is a reconstruction, and says so.
    expect(built.content.sequences.slice(0, 3).map((s) => `${s.setting.location.basis} ${s.setting.timeOfDay.basis}`)).toEqual([
      'DOCUMENTED RECONSTRUCTION',
      'RECONSTRUCTION RECONSTRUCTION',
      'RECONSTRUCTION RECONSTRUCTION',
    ]);
    expect(built.notes).toEqual(expect.arrayContaining([
      'Sequence 2: the location "Amsterdam" is now RECONSTRUCTION, not DOCUMENTED: Amsterdam is not in its evidence',
      'Sequence 3: the time of day "midnight" is now RECONSTRUCTION, not DOCUMENTED: its evidence does not say "midnight"',
    ]));
    expect(details(built, 'UNKNOWN_NAME')).toEqual([]);
    expect(details(built, 'UNKNOWN_NAME_UNSPOKEN')).toEqual(['2: writes "Amsterdam" in a heading, the setting or a note for the pictures, and the evidence does not know it: if it is a name, take it out']);
    expect(details(built, 'VISUAL_DETAIL_WITHOUT_EVIDENCE')).toEqual(['4: the detail "a ledger of debts" must appear on screen but cites no claim of this sequence']);
    expect(statusOf(report(built), 'setting_and_visuals')).toBe('FAIL');
  });
});

describe('a good plan is not refused for how it is written (KI-996)', () => {
  const unspoken = (b: BuiltArchitecture) => details(b, 'UNKNOWN_NAME_UNSPOKEN').map((d) => /^\d+: writes "([^"]*)"/.exec(d)?.[1]);
  const avoided = (b: BuiltArchitecture, n: number) =>
    b.content.sequences[n - 1]!.visual.mustAvoid.filter((x) => x.includes('the evidence does not give it'));
  const avoidLine = (name: string) =>
    `"${name}" (if that is the name of a place or a person: the evidence does not give it, so show an unnamed one ` +
    'instead)';
  const placed = (value: string, basis: 'DOCUMENTED' | 'RECONSTRUCTION' = 'DOCUMENTED') =>
    build(draft((o) => (seq(o, 1).setting.location = { value, basis })));

  it.each([
    'Dawn', 'Dusk', 'Evening', 'Afternoon', 'Golden hour', 'Daytime', 'Unspecified', 'Broad daylight', 'Late afternoon',
    'Broad Daylight', 'Dawn, then broad daylight', 'Lunchtime', 'Rush hour', 'Before breakfast', 'Early evening',
  ])('the time of day %j names nobody, and is documented only where the evidence says it', (value) => {
    for (const basis of ['RECONSTRUCTION', 'DOCUMENTED'] as const) {
      const built = build(draft((o) => (seq(o, 1).setting.timeOfDay = { value, basis })));
      expect(built.findings).toEqual([]);
      expect(built.content.sequences[0]!.setting.timeOfDay.basis).toBe('RECONSTRUCTION');
    }
  });

  it.each(['Late July 1637', 'Autumn 1637', 'Summer 1637', 'Mid-August 1637', 'Early 1637', 'Winter of 1636-37', 'Present day', 'Today', 'The 1630s', '17th century'])('the date %j names nobody', (value) => {
    expect(build(draft((o) => (seq(o, 1).setting.date = { value, basis: 'RECONSTRUCTION' }))).findings).toEqual([]);
  });

  it.each([
    'Inside a cabin', 'Open sea', 'Deck of the ship', 'Various', 'Haarlem', 'Tavern room', 'Courtroom', "Guard's van",
    'Outside the town hall, Alkmaar', 'Office of the mayor', 'Haarlem, courtyard', 'Interior: Kitchen of the inn',
    'Night train', 'Dimly lit van', 'Rain-soaked street beside the station', 'Cramped flat near the station',
    'Foggy quay', 'Staircase of the station', 'Wooden shed', 'Moonlit platform', 'Print room', 'Pub near the station',
    'Bakery', 'Showroom', "Jeweller's shop", 'Motorway bridge', 'Skylight above the gallery', 'First-class carriage',
  ])('the place %j is no invented one', (value) => {
    expect(placed(value, 'RECONSTRUCTION').findings).toEqual([]);
  });

  it.each([
    ['Lisbon harbour', 'Lisbon'],
    ['Chicago courtroom', 'Chicago'],
    ['Paris rooftop, late', 'Paris'],
    ['Vauxhall yard', 'Vauxhall'],
    ['Vauxhall', 'Vauxhall'],
    ['Courtroom, Chicago', 'Chicago'],
    ['Exterior: Lisbon harbour', 'Lisbon'],
    ['Harbour – Lisbon', 'Lisbon'],
    ['Harbour of Lisbon', 'Lisbon'],
    ["Fakerson's office", 'Fakerson'],
    ['St. Fakerton church', 'Fakerton'],
    ["Mr. Dawson's office", 'Dawson'],
    ['Dr. Dawson’s surgery', 'Dawson'],
    ["J. Dawson's shop", 'Dawson'],
    ['The van. Lisbon at the coast', 'Lisbon'],
    ['A quiet quay. Lisbon', 'Lisbon'],
    ['Sydney harbour', 'Sydney'],
    ['Khaled street', 'Khaled'],
    ['Old jail, Paris', 'Paris'],
  ])('the invented place %j is a warning, a line for the pictures, and never documented', (value, name) => {
    const built = placed(value);
    expect(unspoken(built)).toEqual([name]);
    expect(avoided(built, 1)).toHaveLength(1);
    expect(built.content.sequences[0]!.setting.location.basis).toBe('RECONSTRUCTION');
    expect(report(built).passed).toBe(true);
  });

  it('a street named like a season is a name, and a line for the pictures asks nothing of an ordinary word', () => {
    expect(unspoken(placed('Spring Street', 'RECONSTRUCTION'))).toEqual(['Spring', 'Street']);
    // A word on no list still warns; the line says "if", so it does not argue with the setting beside it.
    const built = placed('Gazebo of the station', 'RECONSTRUCTION');
    expect(avoided(built, 1)).toEqual([avoidLine('Gazebo')]);
    expect(report(built).passed).toBe(true);
  });

  it('an ordinary place no claim speaks of is a reconstruction too, without a warning; one the evidence gives stays documented', () => {
    const basisOf = (value: string) => placed(value).content.sequences[0]!.setting.location.basis;
    const courtroom = placed('Courtroom');
    expect(courtroom.findings).toEqual([]);
    expect(courtroom.notes).toContain('Sequence 1: the location "Courtroom" is now RECONSTRUCTION, not DOCUMENTED: Courtroom is not in its evidence');
    for (const value of ['Haarlem', 'Inside Haarlem', "Mr. Haarlem's house"]) {
      expect(basisOf(value), value).toBe('DOCUMENTED');
    }
    // Whatever would excuse a word elsewhere (a feast, a season, two letters), the evidence does not have the place.
    for (const value of ['Haarlem, Easter Island', 'Haarlem, Winter Palace', 'Ao, near Haarlem', 'Haarlem-Lisbon']) {
      expect(basisOf(value), value).toBe('RECONSTRUCTION');
    }
  });

  it('a season, or an early or late part of a year, that the evidence does not say is not documented', () => {
    const dated = (value: string, n = 1) => build(draft((o) => (seq(o, n).setting.date = { value, basis: 'DOCUMENTED' })));
    for (const [value, said] of [['Autumn 1637', 'autumn'], ['Spring 1637', 'spring'], ['Late summer 1637', 'summer, late'], ['Mid-February 1637', 'mid']] as const) {
      const built = dated(value);
      expect(built.findings, value).toEqual([]);
      expect(built.content.sequences[0]!.setting.date.basis, value).toBe('RECONSTRUCTION');
      expect(built.notes, value).toContain(`Sequence 1: the date "${value}" is now RECONSTRUCTION, not DOCUMENTED: its evidence does not say "${said}"`);
    }
    for (const value of ['February 1637', '1637']) expect(dated(value).content.sequences[0]!.setting.date.basis, value).toBe('DOCUMENTED');
  });

  it.each(['A Very Small War', 'The Longest Sunday in the Navy', 'Hymns and Whisky: The Friendly Front', 'Two Blinking Boxes', 'Thirty Seconds to Spare', "They Didn't Blow the Skylight"])('the title %j names nobody', (title) => {
    expect(build(draft((o) => (seq(o, 1).title = title))).findings).toEqual([]);
  });

  it('a shot idea may count in camera terms and start its picture with a capital; a figure in a prop is still checked', () => {
    const shots = ['Close-up: Hands sealing a letter', 'Wide shot – Boats at rest', '35mm lens, 180-degree turn, 24 fps'];
    expect(build(draft((o) => seq(o, 1).visual.shotIdeas.push(...shots))).findings).toEqual([]);
    expect(details(build(draft((o) => seq(o, 1).visual.keyObjects.push('a purse of 777 guilders'))), 'UNSUPPORTED_FIGURE')).toEqual(["1: uses the figure 777, which is not in the selected units' evidence"]);
  });

  it('an unknown name blocks where a viewer would hear it; in a heading, a setting or a picture note it warns, and the pictures leave it out', () => {
    const heard: [string, (o: ArchitectOutput) => void][] = [
      ['a beat', (o) => (beat(o, 1, 2).description = 'The traders sail to Friday Harbor (test).')],
      ['the hook', (o) => (seq(o, 1).openingHook = 'Nobody in Friday Harbor saw it coming.')],
      ['the reveal', (o) => (seq(o, 1).reveal = 'It was sold in Friday Harbor.')],
      ['a question', (o) => (seq(o, 1).continuity.opens = [{ id: 'Q7', question: 'Who came from Friday Harbor?' }])],
    ];
    for (const [where, change] of heard) {
      const built = build(draft(change));
      expect(details(built, 'UNKNOWN_NAME'), where).toEqual(['1: names "Harbor", which is neither in the evidence nor a declared cast member (an invented person or place?)']);
      expect(blockingCount(built.findings), where).toBeGreaterThan(0);
    }
    const shown: [string, (o: ArchitectOutput) => void][] = [
      ['the place', (o) => (seq(o, 1).setting.location = { value: 'Friday Harbor', basis: 'RECONSTRUCTION' })],
      ['the title', (o) => (seq(o, 1).title = 'A night in Friday Harbor')],
      ['the picture', (o) => (seq(o, 1).visual.environment = 'The quay of Friday Harbor.')],
      ['a prop', (o) => seq(o, 1).visual.keyObjects.push('a sign for Friday Harbor')],
    ];
    for (const [where, change] of shown) {
      const built = build(draft(change));
      expect(unspoken(built), where).toEqual(['Harbor']);
      expect(blockingCount(built.findings), where).toBe(0);
      expect(avoided(built, 1), where).toEqual([avoidLine('Harbor')]);
      expect(statusOf(report(built), 'unspoken_names'), where).toBe('WARN');
      expect(report(built).passed, where).toBe(true);
    }
  });

  it('the line for the pictures is written anew each time: once, and gone with the name', () => {
    const first = build(draft((o) => (seq(o, 1).title = 'A night in Friday Harbor')));
    const again = ArchitectOutput.parse(toArchitectOutput(first.content));
    expect(build(again).content).toEqual(first.content);
    seq(again, 1).title = 'A night in the tavern';
    expect(avoided(build(again), 1)).toEqual([]);
  });

  it('an invented person in a Title Case heading is found by what the story, or the heading, does with the name', () => {
    const titled = (title: string, description?: string) => build(draft((o) => { seq(o, 1).title = title; if (description) beat(o, 1, 2).description = description; }));
    expect(details(titled('Willem Fakerson Arrives', 'The door opens for Fakerson (test).'), 'UNKNOWN_NAME')).toHaveLength(1);
    expect(details(titled('Fakerson Robs the Inn', 'Fakerson opens the door (test).'), 'UNKNOWN_NAME')).toHaveLength(1);
    expect(unspoken(titled('Fakerson Robs the Inn'))).toEqual(['Fakerson']);
    // Where a name and an ordinary noun look the same, it warns, and the plan stands.
    for (const [title, line, word] of [
      ['Willem Fakerson Arrives', 'Fakerson opens the door (test).', 'Fakerson'],
      ['A Perfect Silence', 'Silence falls over the inn.', 'Silence'],
      ['Ten Minutes of Panic', 'Panic spreads from table to table.', 'Panic'],
      ['A Shadow of Suspicion', 'Suspicion falls on the clerk.', 'Suspicion'],
      ['Total Silence', 'Silence falls over the inn.', 'Silence'],
      ['The Fakerson Affair', 'Fakerson opened the door (test).', 'Fakerson'],
      ['Envy Takes Over', 'Envy falls on the clerk.', 'Envy'],
    ] as const) {
      const built = titled(title, line);
      expect(unspoken(built), title).toEqual([word]);
      expect(blockingCount(built.findings), title).toBe(0);
    }
    for (const [title, word] of [['Murder in Lisbon', 'Lisbon'], ['Meeting Fakerson', 'Fakerson']] as const) expect(unspoken(titled(title)), title).toEqual([word]);
    // A name on the record is no finding, whatever the case.
    expect(titled('Jan Testbroek Dies').findings).toEqual([]);
  });

  it('reads a reference by its letter and number, or by a name only one has, and notes it', () => {
    const built = build(
      draft((o) => {
        const id = castId(o, 'Jan Testbroek');
        const s = seq(o, 3);
        s.candidateKeys = ['s3'];
        s.claimKeys = ['C3', 'c004'];
        for (const b of s.beats) {
          b.claimKeys = b.claimKeys.map((k) => k.replace('C00', 'C'));
          b.castIds = b.castIds.map((c) => (c === id ? 'Jan Testbroek' : c.toLowerCase()));
        }
        seq(o, 7).presentation = seq(o, 7).presentation.map((p) => ({ ...p, claimKey: 'C9 (DISPUTED)' }));
        for (const x of o.sequences) x.continuity.resolves = x.continuity.resolves.map((q) => q.toLowerCase());
      }),
    );
    expect(built.findings).toEqual([]);
    const { notes: _notes, ...clean } = build(draft());
    expect(built.content).toEqual(clean.content);
    expect(built.notes).toEqual(expect.arrayContaining(['Read the claim "C3" as C003', 'Read the story unit "s3" as S03', 'Read the claim "C9 (DISPUTED)" as C009', 'Read the question "q0" as Q0']));
    expect(built.notes.some((n) => /^Read the cast id "Jan Testbroek" as R\d+$/.test(n))).toBe(true);
  });

  it('reads a claim key by the one rule of the script and the presenter: "claim C004", and several in one string', () => {
    const written = draft((o) => {
      const s = seq(o, 3);
      s.claimKeys = [s.claimKeys.join(', ')];
      for (const b of s.beats) b.claimKeys = b.claimKeys.map((k) => `claim ${k} (ESTABLISHED)`);
      // One field that holds one key takes no list.
      seq(o, 7).presentation = seq(o, 7).presentation.map((p) => ({ ...p, claimKey: `Claim ${p.claimKey}` }));
    });
    const built = build(written);
    expect(built.findings).toEqual([]);
    expect(built.content).toEqual(build(draft()).content);
  });

  it('a reference that fits nothing is still refused', () => {
    const built = build(draft((o) => { beat(o, 1, 2).claimKeys.push('C99', 'C001-C003'); beat(o, 1, 2).castIds.push('R77'); }));
    expect(details(built, 'UNKNOWN_CLAIM')).toHaveLength(2);
    expect(kinds(built)).toContain('UNDECLARED_CHARACTER');
  });

  it("a short film's report lists the key facts its plan does not tell, as a warning; other films' reports have no such line", () => {
    const three = units.slice(0, 3);
    const built = build(draft(undefined, {}, three), three);
    const told = new Set(built.content.sequences.flatMap((s) => s.claimKeys));
    const check = report(built, { oneStory: true }, three).checks.find((c) => c.id === 'key_facts')!;
    expect(check).toMatchObject({ status: 'WARN', label: 'Key facts not told' });
    const untold = [...evidence.claims.values()].filter((c) => c.importance === 'KEY' && !told.has(c.key));
    expect(untold.length).toBeGreaterThan(0);
    // Not what nobody established: a myth or an unverified claim may be left out without a word.
    for (const c of untold) expect(check.detail.includes(c.key), c.key).toBe(c.verdict !== 'MYTH' && c.verdict !== 'UNVERIFIED');
    expect(statusOf(report(built, {}, three), 'key_facts')).toBeUndefined();
  });
});

describe('Story Engine 2.0 architecture: continuity and the editor', () => {
  it('requires the central question (Q0) to be answered; other threads only warn', () => {
    const built = build(draft((o) => (seq(o, 8).continuity.resolves = seq(o, 8).continuity.resolves.filter((r) => r !== 'Q0'))));
    expect(details(built, 'CENTRAL_QUESTION_UNANSWERED')).toEqual(['-: no sequence resolves the central question (Q0)']);
    expect(statusOf(report(built), 'central_question_answered')).toBe('FAIL');
  });

  it('tracks objects, questions, time and transitions from sequence to sequence', () => {
    const built = build(
      draft((o) => {
        seq(o, 3).continuity.carriesIn.push('the sealed letter');
        seq(o, 2).continuity.opens.push({ id: 'Q9', question: 'Who wrote it?' });
        seq(o, 5).continuity.resolves.push('Q77');
        seq(o, 1).setting.date = { value: 'January 1637', basis: 'RECONSTRUCTION' };
        seq(o, 4).setting.date = { value: 'November 1636', basis: 'RECONSTRUCTION' };
        seq(o, 6).transition = '';
      }),
    );
    expect(built.findings.map((f) => `${f.kind} ${f.sequence}`)).toEqual(['CONTINUITY_BREAK 3', 'CHRONOLOGY_UNMARKED 4', 'UNKNOWN_THREAD 5', 'UNRESOLVED_THREAD 2', 'MISSING_TRANSITION 6']);
    expect(blockingCount(built.findings)).toBe(0);
    const r = report(built);
    expect(statusOf(r, 'continuity')).toBe('WARN');
    expect(r.passed).toBe(true);

    // A marked flashback is fine.
    const flashback = build(
      draft((o) => {
        seq(o, 1).setting.date = { value: 'January 1637', basis: 'RECONSTRUCTION' };
        seq(o, 4).setting.date = { value: 'November 1636', basis: 'RECONSTRUCTION' };
        seq(o, 4).continuity.timeJump = 'FLASHBACK';
      }),
    );
    expect(flashback.findings).toEqual([]);
  });

  it('uses every HIGH-priority unit and explains the units it leaves out', () => {
    const high = units.map((u) => (u.key === 'S08' ? { ...u, priority: 'HIGH' as const } : u));
    const unused = build(draft(undefined, { useUnits: 7 }, high), high);
    expect(details(unused, 'HIGH_PRIORITY_UNUSED')).toEqual(['-: S08 "The ruin that never happened" is HIGH priority but no sequence uses it']);
    expect(statusOf(report(unused, {}, high), 'editor_priorities')).toBe('FAIL');

    const dropped = build(draft(undefined, { useUnits: 7 }));
    expect(details(dropped, 'UNUSED_WITHOUT_REASON')).toEqual(['-: S08 "The ruin that never happened" is not used and no reason is given']);
    const explained = build(draft((o) => (o.unusedCandidates = [{ candidateKey: 'S08', reason: 'The myth is told in sequence 7 instead.' }]), { useUnits: 7 }));
    expect(explained.findings).toEqual([]);
    expect(explained.content.unusedCandidates).toEqual([{ candidateKey: 'S08', reason: 'The myth is told in sequence 7 instead.' }]);
  });

  it('keeps the editor\'s order of the selection, or says why not', () => {
    const ordered = units.map((u, i) => ({ ...u, selectionOrder: i === 0 ? 2 : i === 1 ? 1 : i + 1 }));
    const changed = build(draft(undefined, {}, ordered), ordered);
    expect(details(changed, 'ORDER_CHANGED_WITHOUT_REASON')).toEqual(["-: the units appear as S01, S02, S03, S04, S05, S06, S07, S08; the editor's order is S02, S01, S03, S04, S05, S06, S07, S08"]);
    expect(statusOf(report(changed, {}, ordered), 'editor_order')).toBe('WARN');
    const explained = build(draft((o) => (o.orderNote = 'The contracts must be understood before the colleges.'), {}, ordered), ordered);
    expect(explained.findings).toEqual([]);
  });
});

describe('Story Engine 2.0 architecture gate', () => {
  const verdict = (pass: boolean): StoryEditorVerdict => ({
    scores: { immersion: 6, humanStakes: 5 },
    qualityBar: { storyWithoutCitations: { pass, why: 'Test.' }, compellingDocumentary: { pass: true, why: 'Test.' }, truthAndExperience: { pass: true, why: 'Test.' } },
  });

  it('records the story editor\'s verdict without ever failing on it: the human decides', () => {
    const built = build(draft());
    const failing = report(built, { storyEditor: verdict(false) });
    expect(statusOf(failing, 'story_review')).toBe('WARN');
    expect(failing.passed).toBe(true);
    expect(statusOf(report(built, { storyEditor: verdict(true) }), 'story_review')).toBe('PASS');
    expect(statusOf(report(built, { storyEditor: { unavailable: 'refused (test)' } }), 'story_review')).toBe('WARN');
  });

  it('fails on an open CRITICAL fact issue, and passes once it is fixed', () => {
    const built = build(draft());
    const issue = { severity: 'CRITICAL' as const, description: 'A disputed price told as fact.', claimKeys: ['C009'], resolution: 'Left for human review' };
    expect(statusOf(report(built, { issues: [issue] }), 'review')).toBe('FAIL');
    expect(report(built, { issues: [{ ...issue, resolution: 'Fixed in the revised architecture' }] }).passed).toBe(true);
  });

  it('fails a runtime far from the target and a structure without scenes', () => {
    const short = build(draft(undefined, { secondsPerSequence: 30 }));
    expect(statusOf(report(short), 'runtime')).toBe('FAIL');
    const flat = build(
      draft((o) => {
        for (const s of o.sequences) s.beats = s.beats.map((b) => ({ ...b, function: 'ORIENTATION' }));
      }),
    );
    expect(statusOf(report(flat), 'story_structure')).toBe('FAIL');
  });
});

describe('fiction devices in a channel that forbids them (KI-972)', () => {
  it('are each a warning that names what to take out, and never fail the architecture', () => {
    const built = build(
      draft((o) => {
        o.povStrategy = { type: 'COMPANION', description: 'We follow one buyer.' };
      }, { composite: COMPOSITE }),
    );
    const found = forbiddenDevices(built.content);
    // The composite has a FICTION beat of its own, with a line (the fake architect's).
    expect(found.map((f) => `${f.sequence ?? '-'}: ${f.detail}`)).toEqual([
      '-: the cast has the viewer as a character ("You"), but the channel uses no fiction devices',
      '-: the cast has an invented person, Pieter Graanhout, but the channel uses no fiction devices',
      '-: the point of view is an invented companion (COMPANION), but the channel uses no fiction devices',
      '1: beats 1.4 are FICTION, but the channel uses no fiction devices',
      '1: beats 1.4 plan an invented line, but the channel uses no fiction devices',
    ]);
    expect(BLOCKING_FINDINGS).not.toContain('FICTION_DEVICE_FORBIDDEN');
    const flagged = { ...built, findings: [...built.findings, ...found] };
    expect(statusOf(report(flagged, { fictionDevices: 'forbidden' }), 'fiction_policy')).toBe('WARN');
    expect(report(flagged, { fictionDevices: 'forbidden' }).passed).toBe(report(built).passed);
  });

  it('none: the check passes; a channel that allows them has no such check', () => {
    const built = build(
      draft((o) => {
        o.cast = o.cast.filter((m) => m.kind !== 'POV_PROXY');
        for (const s of o.sequences) for (const b of s.beats) b.castIds = b.castIds.filter((id) => id !== 'pov');
        o.povStrategy = { type: 'NARRATOR', description: 'The narrator tells it.' };
      }),
    );
    expect(forbiddenDevices(built.content)).toEqual([]);
    expect(statusOf(report(built, { fictionDevices: 'forbidden' }), 'fiction_policy')).toBe('PASS');
    expect(statusOf(report(built, { fictionDevices: 'allowed' }), 'fiction_policy')).toBeUndefined();
    expect(statusOf(report(built), 'fiction_policy')).toBeUndefined();
  });
});
