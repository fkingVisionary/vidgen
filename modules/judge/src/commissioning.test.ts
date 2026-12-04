import {
  CommissionOutput,
  CommissioningProfile,
  EPISODE_LOOPS,
  HISTORY_ECONOMICS_PROFILE,
  JUDGE_VERDICTS,
  MODEL_VERDICTS,
  Rubric,
  type RightsScreen,
} from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SEND_BACK_LIMITS, sendBackAllowed } from './budget.ts';
import {
  COMMISSION_FLOORS,
  RIGHTS_HARD_FAILURE,
  commissionRecord,
  commissionRecordOf,
  commissionRubric,
  commissionRuntime,
  decideCommission,
  fatalAt,
  floorOf,
  rightsHardFailures,
  rightsRisks,
  shownMean,
  textPieces,
  type CommissionFacts,
} from './commissioning.ts';
import { finalizeJudgement, weightedScore } from './verdict.ts';

/**
 * The commissioning core (§3.2, §3.5, §3.7): the Judge scores a researched story on the channel's commissioning
 * criteria and fills the rights screen; code computes the mean, the band, the floors and the outcome.
 */

/** Say What?'s commissioning (docs/channels/SAY_WHAT.md): 20/20/20/15/15/10, strong from 8.5, review from 7.5. */
const SAY_WHAT = CommissioningProfile.parse({
  criteria: [
    { key: 'curiosity', label: 'Curiosity and clickability', weight: 0.2, guidance: 'would a curious viewer click this story and need to know how it ends?' },
    { key: 'narrative-depth', label: 'Narrative depth', weight: 0.2, guidance: 'does it have a beginning, development, escalation and a payoff?' },
    { key: 'evidence', label: 'Evidence quality', weight: 0.2, guidance: 'can every central claim be supported from good sources?' },
    { key: 'visual-potential', label: 'Visual potential', weight: 0.15, guidance: 'can it be told in strong illustrated scenes?' },
    { key: 'originality', label: 'Originality', weight: 0.15, guidance: "is it fresh against the channel's stories and the obvious takes?" },
    { key: 'runtime', label: 'Runtime viability', weight: 0.1, guidance: 'does it sustain four honest minutes without padding?' },
  ],
  strongAt: 8.5,
  reviewAt: 7.5,
  hardFailures: [
    'The central claims cannot be supported',
    'The evidence is insufficient',
    'The runtime would need padding',
    'The title would need exaggeration',
    'It duplicates existing work without a meaningful new angle',
    'Rights or policy issues cannot be resolved',
  ],
});
const KEYS = SAY_WHAT.criteria.map((c) => c.key);

const CLEAR: RightsScreen = {
  livingPrivatePersons: [],
  minorsIdentified: false,
  activeLitigation: false,
  defamationRisk: 'NONE',
  recentTragedy: false,
  needsThirdPartyMedia: false,
  realPersonLikeness: false,
  policyFlags: [],
  needsCounsel: false,
};

type Scores = Record<string, number>;
/** Scores in the profile's order: curiosity, narrative-depth, evidence, visual-potential, originality, runtime. */
const s = (...xs: number[]): Scores => Object.fromEntries(KEYS.map((k, i) => [k, xs[i]!]));
const allTen = (over: Scores = {}): Scores => ({ ...s(10, 10, 10, 10, 10, 10), ...over });

/** A valid answer (parsed, as the model's would be). */
function answer(scores: Scores, over: Partial<Omit<CommissionOutput, 'scores'>> = {}): CommissionOutput {
  return CommissionOutput.parse({
    scores: Object.entries(scores).map(([criterion, score]) => ({ criterion, score, reason: `${criterion} scored ${score} (test)` })),
    hardFailures: [],
    rights: CLEAR,
    resolvable: true,
    moreResearch: '',
    summary: 'A story the dossier supports (test).',
    ...over,
  });
}
const decide = (scores: Scores, over: Partial<Omit<CommissionOutput, 'scores'>> = {}, used = 0, profile = SAY_WHAT) => decideCommission(profile, answer(scores, over), { moreResearchUsed: used });
/** The commissioning facts of a story on Say What?'s profile (what finalizeJudgement decides with). */
const facts = (used = 0): CommissionFacts => ({ profile: SAY_WHAT, problem: null, guideVersion: 1, moreResearchUsed: used, rerun: false, sources: {}, runtime: null, jobId: null, candidate: null });

describe('the floors', () => {
  it('are integers: evidence 8, runtime 7, every other criterion 6; fatal at evidence 5 and runtime 4', () => {
    expect(COMMISSION_FLOORS).toEqual({ default: 6, byKey: { evidence: 8, runtime: 7 }, fatal: { evidence: 5, runtime: 4 } });
    expect([floorOf('evidence'), floorOf('runtime'), floorOf('curiosity'), floorOf('narrative-depth')]).toEqual([8, 7, 6, 6]);
    expect([fatalAt('evidence'), fatalAt('runtime'), fatalAt('curiosity')]).toEqual([5, 4, null]);
    for (const v of [...Object.values(COMMISSION_FLOORS.byKey), ...Object.values(COMMISSION_FLOORS.fatal), COMMISSION_FLOORS.default]) expect(Number.isInteger(v)).toBe(true);
    // Code constants, never configuration.
    for (const o of [COMMISSION_FLOORS, COMMISSION_FLOORS.byKey, COMMISSION_FLOORS.fatal]) expect(Object.isFrozen(o)).toBe(true);
  });

  it("gives a key the table lacks the default floor and no fatal level (never one of an object's own properties)", () => {
    for (const key of ['surprise', 'constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(floorOf(key)).toBe(6);
      expect(fatalAt(key)).toBeNull();
    }
  });
});

describe('commissionRubric', () => {
  it("maps each criterion to the rubric (its key, label, guidance, weight) with its floor as the bar and the review bar as the pass score", () => {
    const r = commissionRubric(SAY_WHAT, 3);
    expect(Rubric.parse(r)).toEqual(r);
    expect(r.gate).toBe('COMMISSION');
    expect(r.version).toBe('commission.1+guide.3');
    expect(r.passScore).toBe(7.5);
    expect(r.criteria.map((c) => [c.id, c.weight, c.passAt])).toEqual([
      ['curiosity', 0.2, 6],
      ['narrative-depth', 0.2, 6],
      ['evidence', 0.2, 8],
      ['visual-potential', 0.15, 6],
      ['originality', 0.15, 6],
      ['runtime', 0.1, 7],
    ]);
    expect(r.criteria[0]).toMatchObject({ label: 'Curiosity and clickability', question: 'would a curious viewer click this story and need to know how it ends?' });
    expect(commissionRubric(SAY_WHAT, null).version).toBe('commission.1');
  });

  it('takes the default criteria for a channel with no commissioning of its own, with no bands: a pass score of 7', () => {
    const r = commissionRubric(HISTORY_ECONOMICS_PROFILE.editorial.commissioning, null);
    expect(r.criteria.map((c) => [c.id, c.passAt])).toEqual([
      ['interest', 6],
      ['evidence', 8],
      ['fit', 6],
      ['novelty', 6],
    ]);
    expect(r.passScore).toBe(7);
  });
});

describe('decideCommission: the mean', () => {
  it('equals weightedScore over the profile rubric, for any scores', () => {
    const rubric = commissionRubric(SAY_WHAT, null);
    for (let i = 0; i < 300; i++) {
      const scores = s((i * 7) % 11, (i * 3) % 11, (i * 5) % 11, (i * 13) % 11, (i * 17) % 11, (i * 19) % 11);
      const out = answer(scores);
      const d = decideCommission(SAY_WHAT, out, { moreResearchUsed: 0 });
      expect(d.score).toBe(weightedScore(rubric, out.scores));
      // Weights of two decimals and integer scores: the mean the bands compare is the recorded score.
      expect(d.mean).toBe(d.score);
    }
  });

  it('bands on the unrounded mean, as idea bands do: 7.496 is recorded as 7.5 but is under a review bar of 7.5', () => {
    const fine = CommissioningProfile.parse({
      criteria: [
        { key: 'hook', label: 'Hook', weight: 0.504, guidance: 'is there a hook?' },
        { key: 'depth', label: 'Depth', weight: 0.496, guidance: 'is there depth?' },
      ],
      strongAt: 8.5,
      reviewAt: 7.5,
    });
    const d = decide({ hook: 7, depth: 8 }, {}, 0, fine);
    expect(d.score).toBe(7.5);
    expect(d.mean).toBe(7.496);
    expect(d).toMatchObject({ band: 'REJECT', outcome: 'REJECTED' });
    expect(d.reason).toBe('Rejected: it scored 7.4960, under the review bar of 7.5');
  });
});

describe('textPieces (a brief in fix-sized pieces)', () => {
  it('cuts at the last sentence end in the second half of what fits, else between words, never inside a word', () => {
    expect(textPieces('Short enough.', 20)).toEqual(['Short enough.']);
    expect(textPieces('  padded  ', 20)).toEqual(['padded']);
    expect(textPieces('', 20)).toEqual([]);
    // A sentence end in the second half: the piece ends there.
    expect(textPieces('One two three. Four five six seven.', 20)).toEqual(['One two three.', 'Four five six seven.']);
    // Only one in the first half: between words, as close to the bound as fits.
    expect(textPieces('One. Two three four five six seven.', 20)).toEqual(['One. Two three four', 'five six seven.']);
    // A closing quote or bracket stays with its sentence; a question or an exclamation ends one too.
    expect(textPieces('Who won? (The emus.) Then the army left.', 22)).toEqual(['Who won? (The emus.)', 'Then the army left.']);
    // A word longer than the bound is cut, alone.
    expect(textPieces('Supercalifragilistic word', 10)).toEqual(['Supercalif', 'ragilistic', 'word']);
    // Whatever the text, no piece is longer than the bound, and the pieces joined with a space read as the text.
    const text = Array.from({ length: 400 }, (_, i) => (i % 7 === 6 ? `word${i}.` : `w${i}`)).join(' ');
    for (const max of [15, 40, 99, 1500]) {
      const pieces = textPieces(text, max);
      expect(pieces.every((x) => x.length <= max && x === x.trim() && x.length > 0)).toBe(true);
      expect(pieces.join(' ')).toBe(text);
    }
  });
});

describe('shownMean: the mean as code shows it', () => {
  it('shows two decimals, and never a mean under a bar as that bar', () => {
    const bars = [SAY_WHAT.strongAt, SAY_WHAT.reviewAt];
    expect(shownMean(7.45, bars)).toBe('7.45');
    expect(shownMean(7.5, bars)).toBe('7.50');
    expect(shownMean(8.5, bars)).toBe('8.50');
    expect(shownMean(7.496, bars)).toBe('7.4960');
    expect(shownMean(8.49999, bars)).toBe('8.4999');
    expect(shownMean(9.4, [null, null])).toBe('9.40');
  });

  it("reads on the right side of both bars for every one of Say What?'s integer scorings", () => {
    const w = SAY_WHAT.criteria.map((c) => c.weight);
    const bars = [SAY_WHAT.strongAt!, SAY_WHAT.reviewAt!];
    let misread = 0;
    const xs = [0, 0, 0, 0, 0, 0];
    // All 11^6 scorings, the mean as decideCommission bands it (unrounded, float noise removed).
    for (let n = 0; n < 11 ** 6; n++) {
      for (let i = 0, r = n; i < 6; i++, r = Math.floor(r / 11)) xs[i] = r % 11;
      let sum = 0;
      let weight = 0;
      for (let i = 0; i < 6; i++) {
        sum += xs[i]! * w[i]!;
        weight += w[i]!;
      }
      const mean = Math.round((sum / weight) * 1e9) / 1e9;
      const shown = Number(shownMean(mean, bars));
      if (bars.some((bar) => shown >= bar !== mean >= bar)) misread++;
    }
    expect(misread).toBe(0);
  });
});

describe('decideCommission: the bands', () => {
  it('is STRONG at exactly 8.5 with every floor met: ACCEPTED', () => {
    const d = decide(s(9, 9, 8, 8, 8, 9));
    expect(d).toMatchObject({ mean: 8.5, score: 8.5, band: 'STRONG', outcome: 'ACCEPTED', brief: null, hardFailures: [], belowFloor: [], resolvable: true });
    expect(d.reason).toBe('Commissioned: it scored 8.50 (strong from 8.5) with every criterion at its floor');
  });

  it('is REVIEW just under 8.5 (8.45) and at exactly 7.5, REJECT just under 7.5 (7.45)', () => {
    expect(decide(s(9, 9, 9, 8, 7, 8))).toMatchObject({ mean: 8.45, band: 'REVIEW', outcome: 'MORE_RESEARCH' });
    expect(decide(s(8, 7, 8, 7, 7, 8))).toMatchObject({ mean: 7.5, band: 'REVIEW', outcome: 'MORE_RESEARCH' });
    const under = decide(s(8, 7, 8, 6, 7, 9));
    expect(under).toMatchObject({ mean: 7.45, band: 'REJECT', outcome: 'REJECTED', hardFailures: [] });
    expect(under.reason).toBe('Rejected: it scored 7.45, under the review bar of 7.5');
  });

  it('is REVIEW for a 9.4 mean with evidence 7: a weighted mean cannot hide one weak criterion', () => {
    const d = decide(allTen({ evidence: 7 }));
    expect(d).toMatchObject({ mean: 9.4, band: 'REVIEW', outcome: 'MORE_RESEARCH', belowFloor: [{ criterion: 'evidence', score: 7, floor: 8 }], hardFailures: [] });
    expect(d.reason).toMatch(/^More research: it scored 9\.40, but under the floor: evidence 7 \(floor 8\), so it is in the review band/);
  });

  it.each([
    ['evidence', 8, 7],
    ['runtime', 7, 6],
    ['curiosity', 6, 5],
    ['narrative-depth', 6, 5],
    ['visual-potential', 6, 5],
    ['originality', 6, 5],
  ])('meets the %s floor at %i (STRONG) and misses it at %i (REVIEW)', (key, at, below) => {
    expect(decide(allTen({ [key]: at }))).toMatchObject({ band: 'STRONG', outcome: 'ACCEPTED', belowFloor: [] });
    expect(decide(allTen({ [key]: below }))).toMatchObject({ band: 'REVIEW', belowFloor: [{ criterion: key, score: below, floor: at }], hardFailures: [] });
  });

  it('has no band without bars: a person decides (not decided)', () => {
    const open = CommissioningProfile.parse({ ...SAY_WHAT, strongAt: null, reviewAt: null });
    const d = decide(allTen(), {}, 0, open);
    expect(d).toMatchObject({ band: null, outcome: null, score: 10 });
    expect(d.reason).toMatch(/sets no bars/);
    // A hard failure still rejects without bars.
    expect(decide(allTen({ evidence: 5 }), {}, 0, open)).toMatchObject({ band: null, outcome: 'REJECTED' });
  });
});

describe('decideCommission: hard failures', () => {
  it('rejects at evidence 5 and runtime 4 (fatal), not at evidence 6 or runtime 5', () => {
    const ev = decide(allTen({ evidence: 5 }));
    expect(ev).toMatchObject({ outcome: 'REJECTED', band: 'REVIEW', resolvable: true, rightsFailure: false });
    expect(ev.hardFailures).toEqual([{ failure: 'floor:evidence', evidence: 'Evidence quality scored 5 (fatal at 5 or below): evidence scored 5 (test)' }]);
    expect(ev.reason).toBe('Rejected: a hard failure applies: floor:evidence');
    expect(decide(allTen({ runtime: 4 })).hardFailures.map((h) => h.failure)).toEqual(['floor:runtime']);
    expect(decide(allTen({ evidence: 6 }))).toMatchObject({ outcome: 'MORE_RESEARCH', hardFailures: [] });
    expect(decide(allTen({ runtime: 5 }))).toMatchObject({ outcome: 'MORE_RESEARCH', hardFailures: [] });
  });

  it('has no fatal level for a criterion the floors table lacks: curiosity 0 is under its floor, not a hard failure', () => {
    expect(decide(allTen({ curiosity: 0 }))).toMatchObject({ outcome: 'MORE_RESEARCH', band: 'REVIEW', hardFailures: [] });
  });

  it('overrides a 9.9: a flagged profile failure rejects whatever the story scores, with its evidence', () => {
    const d = decideCommission(SAY_WHAT, answer(allTen({ runtime: 9 }), { hardFailures: [{ index: 4, evidence: { claimKeys: ['C003'], sourceIds: ['S2'], text: 'The only source for the twist is a tabloid retelling' } }] }), {
      moreResearchUsed: 0,
      sources: { S2: 'https://example.org/retelling' },
    });
    expect(d).toMatchObject({ mean: 9.9, band: 'STRONG', outcome: 'REJECTED', resolvable: true, rightsFailure: false });
    expect(d.hardFailures).toEqual([{ failure: 'The title would need exaggeration', evidence: 'The only source for the twist is a tabloid retelling · claims C003 · sources https://example.org/retelling' }]);
    expect(d.evidence).toEqual({ claimKeys: ['C003'], sourceIds: ['https://example.org/retelling'] });
  });

  it('overrides a 9.9 with a rights failure, never resolvable', () => {
    const d = decide(allTen({ runtime: 9 }), { rights: { ...CLEAR, minorsIdentified: true }, resolvable: true });
    expect(d).toMatchObject({ mean: 9.9, outcome: 'REJECTED', resolvable: false, rightsFailure: true });
    expect(d.hardFailures).toEqual([{ failure: RIGHTS_HARD_FAILURE, evidence: 'An identified minor is part of the story' }]);
  });

  it('counts each flagged failure once, sets aside a number the profile does not list, and keeps the fatal floors too', () => {
    const ev = { claimKeys: [], sourceIds: [], text: 'too thin' };
    const d = decide(allTen({ evidence: 4 }), {
      hardFailures: [
        { index: 2, evidence: ev },
        { index: 2, evidence: ev },
        { index: 9, evidence: ev },
      ],
    });
    expect(d.hardFailures.map((h) => h.failure)).toEqual(['The evidence is insufficient', 'floor:evidence']);
    expect(d.notes).toEqual(["hard failure 9 names none of the profile's 6: set aside"]);
    expect(d.reason).toBe('Rejected: 2 hard failures apply: The evidence is insufficient; floor:evidence');
  });

  it("treats the profile's own rights failure, flagged by number, as a rights failure: never resolvable", () => {
    const d = decide(allTen(), { hardFailures: [{ index: 6, evidence: { claimKeys: [], sourceIds: [], text: 'The family has asked for no retellings' } }], resolvable: true });
    expect(d).toMatchObject({ outcome: 'REJECTED', rightsFailure: true, resolvable: false });
  });

  it('rejects with no profile hard failures listed: only the rights screen and the fatal floors apply', () => {
    const bare = CommissioningProfile.parse({ ...SAY_WHAT, hardFailures: [] });
    const d = decide(allTen(), { hardFailures: [{ index: 1, evidence: { claimKeys: [], sourceIds: [], text: 'x' } }] }, 0, bare);
    expect(d).toMatchObject({ outcome: 'ACCEPTED', hardFailures: [] });
    expect(d.notes).toEqual(["hard failure 1 names none of the profile's 0: set aside"]);
  });
});

describe('the rights and legal screen (§3.5)', () => {
  const rows: [string, Partial<RightsScreen>, string | null][] = [
    ['a named private living person central to the story', { livingPrivatePersons: ['A. Neighbour', 'B. Neighbour'] }, 'Named private living persons are central to the story: A. Neighbour; B. Neighbour'],
    ['an identified minor', { minorsIdentified: true }, 'An identified minor is part of the story'],
    ['active litigation', { activeLitigation: true }, 'There is active litigation with named living parties'],
    ['a high defamation risk', { defamationRisk: 'HIGH' }, 'The defamation risk is high'],
    ['a low defamation risk', { defamationRisk: 'LOW' }, null],
    ['media the channel cannot license', { needsThirdPartyMedia: true }, 'The story cannot be told without footage or photos the channel cannot license (it is fully illustrated)'],
    ['an unresolvable policy flag', { policyFlags: [{ flag: 'graphic violence at the centre', unresolvable: true }] }, 'A platform-policy concern the telling cannot resolve: graphic violence at the centre'],
    ['a resolvable policy flag', { policyFlags: [{ flag: 'a death described', unresolvable: false }] }, null],
    ['a recent tragedy', { recentTragedy: true }, null],
    ["a real person's likeness", { realPersonLikeness: true }, null],
    ['a question for counsel', { needsCounsel: true }, null],
    ['a clear screen', {}, null],
  ];

  it.each(rows)('%s', (_, over, failure) => {
    const failures = rightsHardFailures({ ...CLEAR, ...over });
    expect(failures).toEqual(failure === null ? [] : [{ failure: RIGHTS_HARD_FAILURE, evidence: failure }]);
    const d = decide(allTen(), { rights: { ...CLEAR, ...over } });
    if (failure !== null) expect(d).toMatchObject({ outcome: 'REJECTED', rightsFailure: true, resolvable: false });
    else if (over.needsCounsel) expect(d).toMatchObject({ outcome: null, rightsFailure: false, reason: expect.stringMatching(/needs counsel/) });
    else expect(d).toMatchObject({ outcome: 'ACCEPTED', rightsFailure: false });
  });

  it('lists one failure per failing field, all under the one hard failure', () => {
    const all = rightsHardFailures({ ...CLEAR, livingPrivatePersons: ['A'], minorsIdentified: true, activeLitigation: true, defamationRisk: 'HIGH', needsThirdPartyMedia: true, policyFlags: [{ flag: 'p', unresolvable: true }] });
    expect(all).toHaveLength(6);
    expect(new Set(all.map((f) => f.failure))).toEqual(new Set([RIGHTS_HARD_FAILURE]));
  });

  it('flags the risks a person sees without failing the story', () => {
    expect(rightsRisks(CLEAR)).toEqual([]);
    expect(rightsRisks({ ...CLEAR, recentTragedy: true, realPersonLikeness: true, needsCounsel: true, policyFlags: [{ flag: 'a death described', unresolvable: false }] })).toEqual([
      { flag: 'SENSITIVE_TOPIC', severity: 'HIGH', detail: 'A rights or legal question the Judge cannot decide: the owner decides it' },
      { flag: 'SENSITIVE_TOPIC', severity: 'LOW', detail: 'Deaths less than 10 years ago: the story is told in a measured tone' },
      { flag: 'REAL_PERSON_LIKENESS', severity: 'LOW', detail: 'Real people are central to the story: never a generated likeness of a real person' },
      { flag: 'SENSITIVE_TOPIC', severity: 'LOW', detail: 'A platform-policy concern the telling must handle: a death described' },
    ]);
    expect(decide(allTen(), { rights: { ...CLEAR, recentTragedy: true } }).risks.map((r) => r.flag)).toEqual(['SENSITIVE_TOPIC']);
  });

  it('lets a hard failure decide before counsel: a story rejected anyway is not escalated', () => {
    expect(decide(allTen({ evidence: 5 }), { rights: { ...CLEAR, needsCounsel: true } })).toMatchObject({ outcome: 'REJECTED' });
  });
});

describe('decideCommission: resolvable and the more-research round', () => {
  it('sends a resolvable REVIEW story back once with the Judge brief, and the second time puts it in reserve', () => {
    const brief = 'Find a primary account of the second voyage.';
    const first = decide(allTen({ evidence: 7 }), { moreResearch: brief }, 0);
    expect(first).toMatchObject({ outcome: 'MORE_RESEARCH', brief, resolvable: true });
    expect(first.reason).toMatch(/\(round 1 of 1\)$/);
    const second = decide(allTen({ evidence: 7 }), { moreResearch: brief }, EPISODE_LOOPS.moreResearch);
    expect(second).toMatchObject({ outcome: 'RESERVE', brief: null, band: 'REVIEW' });
    expect(second.reason).toMatch(/its more-research rounds are used \(1 of 1\)$/);
    // The Autopilot's bound is the same number.
    expect(SEND_BACK_LIMITS.COMMISSION).toBe(EPISODE_LOOPS.moreResearch);
    expect([sendBackAllowed('COMMISSION', 0), sendBackAllowed('COMMISSION', 1)]).toEqual([true, false]);
  });

  it('puts an unresolvable REVIEW story in reserve at once', () => {
    const d = decide(s(8, 7, 8, 7, 7, 8), { resolvable: false });
    expect(d).toMatchObject({ outcome: 'RESERVE', resolvable: false, brief: null });
    expect(d.reason).toMatch(/more research could not resolve it$/);
  });

  it('writes the brief from the weak criteria when the Judge gave none', () => {
    const d = decide(allTen({ evidence: 7 }), { moreResearch: '' });
    expect(d.brief).toBe('Research what holds the story back: Evidence quality (7/10): evidence scored 7 (test)');
    const plain = decide(s(8, 7, 8, 7, 7, 8), { moreResearch: '   ' });
    expect(plain.brief).toMatch(/^Research what holds the story back: Curiosity and clickability \(8\/10\)/);
  });

  it('keeps the Judge resolvable flag on a rejection with no rights failure, and records it on a strong story', () => {
    expect(decide(s(5, 5, 6, 5, 5, 5), { resolvable: true })).toMatchObject({ outcome: 'REJECTED', resolvable: true });
    expect(decide(s(5, 5, 6, 5, 5, 5), { resolvable: false })).toMatchObject({ outcome: 'REJECTED', resolvable: false });
    expect(decide(allTen(), { resolvable: false })).toMatchObject({ outcome: 'ACCEPTED', resolvable: false });
  });
});

describe('decideCommission: what the profile lacks', () => {
  it('sets aside a score for a criterion the profile does not have', () => {
    const d = decide({ ...allTen(), surprise: 0 });
    expect(d).toMatchObject({ outcome: 'ACCEPTED', score: 10 });
    expect(d.scores.map((x) => x.criterion)).toEqual(KEYS);
    expect(d.notes).toEqual(['scores for criteria the profile does not have were set aside: surprise']);
  });

  it('does not decide when a criterion is scored more than once, whichever score comes first', () => {
    const out = answer(allTen());
    const again = { criterion: 'evidence', score: 3, reason: 'again' };
    const later = CommissionOutput.parse({ ...out, scores: [...out.scores, again] });
    const first = CommissionOutput.parse({ ...out, scores: [again, ...out.scores] });
    for (const twice of [later, first]) {
      const d = decideCommission(SAY_WHAT, twice, { moreResearchUsed: 0 });
      // Neither the 10 nor the fatal 3 counts: the answer's order never decides, and a person looks.
      expect(d).toMatchObject({ outcome: null, band: null, hardFailures: [], brief: null });
      expect(d.reason).toBe('Not decided: the Judge scored evidence more than once');
      expect(d.notes).toEqual([expect.stringMatching(/^evidence was scored 2 times \((10, 3|3, 10)\): none of its scores counts$/)]);
      expect(d.scores.map((x) => x.criterion)).toEqual(KEYS.filter((k) => k !== 'evidence'));
      const v = finalizeJudgement(commissionRubric(SAY_WHAT, null), twice, facts());
      expect(v).toMatchObject({ verdict: 'ESCALATE', fixes: [] });
      expect(v.overrides).toContain('Not decided: the Judge scored evidence more than once');
    }
    // The same score twice is still two answers for one criterion.
    const same = CommissionOutput.parse({ ...out, scores: [...out.scores, { criterion: 'runtime', score: 10, reason: 'again' }] });
    expect(decideCommission(SAY_WHAT, same, { moreResearchUsed: 0 })).toMatchObject({ outcome: null, reason: 'Not decided: the Judge scored runtime more than once' });
  });

  it('still rejects on a hard failure when a criterion is scored more than once', () => {
    const out = answer(allTen({ runtime: 2 }));
    const twice = CommissionOutput.parse({ ...out, scores: [...out.scores, { criterion: 'evidence', score: 9, reason: 'again' }] });
    expect(decideCommission(SAY_WHAT, twice, { moreResearchUsed: 0 })).toMatchObject({ outcome: 'REJECTED', hardFailures: [{ failure: 'floor:runtime' }] });
    const rights = CommissionOutput.parse({ ...twice, scores: [...answer(allTen()).scores, { criterion: 'evidence', score: 9, reason: 'again' }], rights: { ...CLEAR, minorsIdentified: true } });
    expect(decideCommission(SAY_WHAT, rights, { moreResearchUsed: 0 })).toMatchObject({ outcome: 'REJECTED', rightsFailure: true, resolvable: false });
  });

  it('does not decide when a criterion is unscored (a person decides), unless a hard failure already rejects', () => {
    const { runtime: _, ...rest } = allTen();
    const d = decide(rest);
    expect(d).toMatchObject({ outcome: null, band: null, score: 10 });
    expect(d.reason).toBe('Not decided: the Judge did not score runtime');
    expect(decide({ ...rest, evidence: 3 })).toMatchObject({ outcome: 'REJECTED' });
  });

  it('applies the default floor to criteria not in the floors table and no fatal level to keys the profile lacks', () => {
    // No 'runtime' or 'evidence' in this profile: every criterion has the default floor, none a fatal level.
    const own = CommissioningProfile.parse({
      criteria: [
        { key: 'surprise', label: 'Surprise', weight: 0.5, guidance: 'say what?' },
        { key: 'sourcing', label: 'Sourcing', weight: 0.5, guidance: 'sourced?' },
      ],
      strongAt: 8,
      reviewAt: 6,
    });
    expect(commissionRubric(own, null).criteria.map((c) => c.passAt)).toEqual([6, 6]);
    expect(decide({ surprise: 10, sourcing: 6 }, {}, 0, own)).toMatchObject({ band: 'STRONG', outcome: 'ACCEPTED' });
    expect(decide({ surprise: 10, sourcing: 5 }, {}, 0, own)).toMatchObject({ band: 'REVIEW', hardFailures: [] });
    expect(decide({ surprise: 10, sourcing: 0 }, {}, 0, own)).toMatchObject({ band: 'REJECT', outcome: 'REJECTED', hardFailures: [] });
  });
});

describe('the verdict vocabulary', () => {
  it('keeps REJECT out of what a model may answer', () => {
    expect(MODEL_VERDICTS).not.toContain('REJECT');
    expect(JUDGE_VERDICTS).toContain('REJECT');
    expect(Object.keys(CommissionOutput.shape)).not.toContain('verdict');
    expect(CommissionOutput.safeParse({ ...answer(allTen()), verdict: 'PASS' }).success).toBe(false);
  });
});

describe('the runtime model and the record', () => {
  it('is DURATION_MODEL over the key claims, against the story minutes', () => {
    expect(commissionRuntime(6, { min: 4, max: 7 })).toEqual({ keyClaims: 6, estimatedSec: 225, minutes: { min: 4, max: 7 }, fit: 'SHORT' });
    expect(commissionRuntime(8, { min: 4, max: 7 })).toMatchObject({ estimatedSec: 285, fit: 'WITHIN' });
    expect(commissionRuntime(13, { min: 4, max: 7 })).toMatchObject({ estimatedSec: 435, fit: 'LONG' });
    expect(commissionRuntime(3, null)).toMatchObject({ estimatedSec: 135, fit: null });
  });

  it('records the decision for the Director, readable back from the event data', () => {
    const out = answer(allTen({ evidence: 7 }), { moreResearch: 'Find the log.' });
    const d = decideCommission(SAY_WHAT, out, { moreResearchUsed: 0 });
    const facts: CommissionFacts = {
      profile: SAY_WHAT,
      problem: null,
      guideVersion: 4,
      moreResearchUsed: 0,
      rerun: false,
      sources: {},
      runtime: commissionRuntime(8, { min: 4, max: 7 }),
      jobId: '0190a0a0-0000-7000-8000-000000000001',
      candidate: { id: '0190a0a0-0000-7000-8000-000000000002', key: 'K3', storyKey: 'the-dancing-plague' },
    };
    const record = commissionRecord(d, out, facts, false);
    expect(record).toMatchObject({ outcome: 'MORE_RESEARCH', band: 'REVIEW', score: 9.4, brief: 'Find the log.', rerun: false, advisory: false, guideVersion: 4, storyKey: 'the-dancing-plague', candidateId: facts.candidate!.id, jobId: facts.jobId });
    expect(record.scores).toEqual({ curiosity: 10, 'narrative-depth': 10, evidence: 7, 'visual-potential': 10, originality: 10, runtime: 10 });
    expect(record.notes).toEqual([]);
    expect(commissionRecord(decideCommission(SAY_WHAT, answer({ ...allTen(), surprise: 3 }), { moreResearchUsed: 0 }), out, facts, false).notes).toEqual(['scores for criteria the profile does not have were set aside: surprise']);
    expect(commissionRecordOf({ judgementId: 'j', commission: JSON.parse(JSON.stringify(record)) })).toEqual(record);
    expect(commissionRecordOf({ judgementId: 'j' })).toBeNull();
    // Advice is told apart: an advisory judgement's record says so (the Director ignores it); one without the flag is not read.
    expect(commissionRecord(d, out, facts, true).advisory).toBe(true);
    const { advisory: _, ...unflagged } = JSON.parse(JSON.stringify(record)) as Record<string, unknown>;
    expect(commissionRecordOf({ commission: unflagged })).toBeNull();
    expect(commissionRecordOf(null)).toBeNull();
    expect(commissionRecordOf({ commission: { outcome: 'MAYBE' } })).toBeNull();
  });
});
