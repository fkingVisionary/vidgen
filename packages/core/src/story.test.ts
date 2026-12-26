import { describe, expect, it } from 'vitest';
import { AnyStoryArchitectureContent, AnyStoryScores, STORY_SCORE_KEYS, STORY_VALUE_KEYS, StoryPackContent, isArchitectureV2, type StoryValueKey } from './contracts/story.ts';
import {
  CONTENT_LIMITS,
  FICTIONAL_CAST_LIMITS,
  HEDGE_PATTERN,
  HISTORICAL_VALUE_WEIGHTS,
  OPPORTUNITY_SCORE_WEIGHTS,
  PRESENTATION_FOR_VERDICT,
  PRESENTATION_VERDICTS,
  RECONSTRUCTION_BUDGET,
  STORY_SCORE_WEIGHTS,
  STORY_VALUE_WEIGHTS,
  historicalValue,
  informationShares,
  reconstructionLevelOf,
  shortPotential,
  storyAppeal,
  storyValue,
  storyValueWeights,
  strongestStoryDimensions,
  structuralDurationSecV2,
  aimMaxMinutes,
  appealScore,
  confidenceMultiplier,
  cutLengthOf,
  cutTarget,
  historicalConfidenceOf,
  historicalStatusOf,
  personRejection,
  rankScore,
  runtimeFit,
  runtimeLimitSec,
  runtimeTarget,
  selectionProblem,
  structuralDurationSec,
  STORY_LIMITS,
  STORY_LIMIT_FLOORS,
  packSelectionLimits,
  storyLimitsFor,
  versionTarget,
  type StoryEvidenceClaim,
} from './story.ts';

const all = (n: number) => Object.fromEntries(STORY_SCORE_KEYS.map((k) => [k, n])) as Record<(typeof STORY_SCORE_KEYS)[number], number>;
const claim = (verdict: StoryEvidenceClaim['verdict'], confidence: StoryEvidenceClaim['confidence'], sourceIds: string[] = ['s1', 's2', 's3']): StoryEvidenceClaim => ({
  key: 'C',
  verdict,
  confidence,
  sourceIds,
});

describe('story ranking', () => {
  it('weights the appeal components to a 0–10 score', () => {
    expect(Object.values(STORY_SCORE_WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(appealScore(all(10))).toBe(10);
    expect(appealScore(all(0))).toBe(0);
    expect(appealScore({ ...all(5), intrigue: 10 })).toBe(6); // intrigue weighs 0.2
  });

  it('discounts appeal by weak evidence, from ×0.55 to ×1', () => {
    expect(confidenceMultiplier(0)).toBeCloseTo(0.55);
    expect(confidenceMultiplier(10)).toBe(1);
    expect(confidenceMultiplier(42)).toBe(1); // clamped
    expect(rankScore(8, 10)).toBe(8);
  });

  it('does not let a sensational, poorly supported story beat a fascinating, well-supported one', () => {
    const sensational = rankScore(9.5, 3);
    const solid = rankScore(8, 9);
    expect(solid).toBeGreaterThan(sensational);
  });
});

describe('historical status and confidence', () => {
  it('takes the status from the weakest kind of claim', () => {
    expect(historicalStatusOf(['ESTABLISHED', 'ESTABLISHED'])).toBe('ESTABLISHED');
    expect(historicalStatusOf(['ESTABLISHED', 'PROBABLE'])).toBe('PROBABLE');
    expect(historicalStatusOf(['ESTABLISHED', 'UNVERIFIED'])).toBe('UNCERTAIN');
    expect(historicalStatusOf(['UNVERIFIED', 'DISPUTED'])).toBe('CONTESTED');
    expect(historicalStatusOf(['DISPUTED', 'MYTH', 'ESTABLISHED'])).toBe('MYTH_INVESTIGATION');
    expect(historicalStatusOf([])).toBe('UNCERTAIN');
  });

  it('scores confidence from verdicts, claim confidence and source breadth', () => {
    expect(historicalConfidenceOf([claim('ESTABLISHED', 'HIGH'), claim('ESTABLISHED', 'HIGH')])).toBe(10);
    expect(historicalConfidenceOf([])).toBe(0);
    // One weak claim drags the whole story down.
    const mixed = historicalConfidenceOf([claim('ESTABLISHED', 'HIGH'), claim('ESTABLISHED', 'HIGH'), claim('UNVERIFIED', 'LOW')]);
    expect(mixed).toBeLessThan(7);
    expect(mixed).toBeGreaterThan(2);
    // A myth whose falsity is well established is solid ground for a myth investigation.
    expect(historicalConfidenceOf([claim('MYTH', 'HIGH')])).toBe(8);
    // Fewer sources, less confidence.
    expect(historicalConfidenceOf([claim('ESTABLISHED', 'HIGH', ['s1'])])).toBe(9);
    expect(historicalConfidenceOf([claim('ESTABLISHED', 'HIGH', [])])).toBe(6);
    expect(historicalConfidenceOf([claim('DISPUTED', 'MEDIUM')])).toBe(3);
  });
});

describe('selection and runtime', () => {
  it('asks for 5–10 selected units', () => {
    expect(selectionProblem(4)).toMatch(/at least 5/);
    expect(selectionProblem(5)).toBeNull();
    expect(selectionProblem(10)).toBeNull();
    expect(selectionProblem(11)).toMatch(/at most 10/);
  });

  it("checks a selection against the limits it is given (a shorter production's pack)", () => {
    const limits = { min: 2, max: 5 };
    expect(selectionProblem(1, limits)).toBe('Select at least 2 story units (1 selected)');
    expect(selectionProblem(2, limits)).toBeNull();
    expect(selectionProblem(5, limits)).toBeNull();
    expect(selectionProblem(6, limits)).toBe('Select at most 5 story units (6 selected)');
  });

  it('targets the middle of the project range, tolerates 20% outside it, never under 8 minutes for a long video', () => {
    const t = runtimeTarget({ targetMinutesMin: 10, targetMinutesMax: 15 });
    expect(t).toEqual({ minSec: 600, maxSec: 900, targetSec: 750 });
    expect(runtimeFit(750, t)).toBe('WITHIN');
    expect(runtimeFit(520, t)).toBe('NEAR');
    // Never under 8 minutes for a project aiming at 8 or more (mid-roll ads), whatever the tolerance.
    expect(runtimeFit(470, t)).toBe('OFF');
    const eight = runtimeTarget({ targetMinutesMin: 8, targetMinutesMax: 15 });
    expect(runtimeFit(479, eight)).toBe('OFF');
    expect(runtimeFit(480, eight)).toBe('WITHIN');
    // A short test project keeps the 20% tolerance under its minimum.
    expect(runtimeFit(100, runtimeTarget({ targetMinutesMin: 2, targetMinutesMax: 4 }))).toBe('NEAR');
    expect(runtimeFit(1050, t)).toBe('NEAR');
    expect(runtimeFit(300, t)).toBe('OFF');
    expect(runtimeFit(1200, t)).toBe('OFF');
  });

  /** A story of a 4–7 minute format, with what its episode's Director wrote in its metadata. */
  const story = (metadata?: unknown, explicit = false) => ({ targetMinutesMin: 4, targetMinutesMax: 7, targetMinutesExplicit: explicit, metadata });

  it('an episode story with less room aims at a shorter range: over it is a warning, and only the format’s own bound fails it (KI-972)', () => {
    const aimed = runtimeTarget(story({ aimMaxMinutes: 6 }));
    expect(aimed).toEqual({ minSec: 240, maxSec: 360, targetSec: 300, limitSec: 420 });
    const cases: [clock: string, sec: number, fit: string][] = [
      ['3:10', 190, 'OFF'],
      ['3:15', 195, 'NEAR'],
      ['5:00', 300, 'WITHIN'],
      ['6:00', 360, 'WITHIN'],
      ['7:30', 450, 'NEAR'],
      ['8:24', 504, 'NEAR'],
      ['8:30', 510, 'OFF'],
    ];
    for (const [clock, sec, fit] of cases) expect(runtimeFit(sec, aimed), clock).toBe(fit);
    // The bound that fails a script is the same with an aim and without one.
    expect([runtimeLimitSec(aimed), runtimeLimitSec(runtimeTarget(story()))]).toEqual([420, 420]);
  });

  it('no aim, one that is not shorter, one that cannot be read, or minutes a person set: the project’s own range', () => {
    for (const metadata of [undefined, null, {}, 'x', { aimMaxMinutes: 7 }, { aimMaxMinutes: 9 }, { aimMaxMinutes: 4 }, { aimMaxMinutes: 5.5 }, { aimMaxMinutes: '6' }]) {
      expect(aimMaxMinutes(story(metadata)), JSON.stringify(metadata)).toBeNull();
      expect(runtimeTarget(story(metadata))).toEqual({ minSec: 240, maxSec: 420, targetSec: 330 });
    }
    expect(aimMaxMinutes(story({ aimMaxMinutes: 6 }))).toBe(6);
    expect(runtimeTarget(story({ aimMaxMinutes: 6 }, true))).toEqual({ minSec: 240, maxSec: 420, targetSec: 330 });
  });

  it('a script cut to a length is written to just under it, and still fails only past the project’s own bound', () => {
    const own = runtimeTarget(story());
    expect(cutTarget(own, 304)).toEqual({ minSec: 240, maxSec: 304, targetSec: 294, limitSec: 420 });
    // With an aim of its own the length asked for wins, longer or shorter.
    expect(cutTarget(runtimeTarget(story({ aimMaxMinutes: 5 })), 340)).toEqual({ minSec: 240, maxSec: 340, targetSec: 330, limitSec: 420 });
    // At or under the project's shortest there is no room below: that length is the whole range.
    expect(cutTarget(own, 245)).toEqual({ minSec: 240, maxSec: 245, targetSec: 240, limitSec: 420 });
    expect(cutTarget(own, 200)).toEqual({ minSec: 200, maxSec: 200, targetSec: 200, limitSec: 420 });
    expect(runtimeFit(474, cutTarget(own, 304))).toBe('NEAR');
    expect(runtimeFit(510, cutTarget(own, 304))).toBe('OFF');
    // A length asked for over the project's maximum moves no bound: what passes here passes when it is approved.
    const long = cutTarget(own, 450);
    expect(long).toEqual({ minSec: 240, maxSec: 450, targetSec: 440, limitSec: 420 });
    expect([450, 504, 510].map((sec) => runtimeFit(sec, long))).toEqual(['WITHIN', 'NEAR', 'OFF']);
    // Over the longest that can be approved (8:24 here), a script is written to that one and held to it.
    const over = cutTarget(own, 529);
    expect(over).toEqual({ minSec: 240, maxSec: 504, targetSec: 494, limitSec: 420 });
    expect([494, 504, 520].map((sec) => runtimeFit(sec, over))).toEqual(['WITHIN', 'WITHIN', 'OFF']);
  });

  it('a script cut to any length fails its own check for being long exactly where its approval would', () => {
    const projects = [story(), story({ aimMaxMinutes: 5 }), { targetMinutesMin: 7, targetMinutesMax: 11 }];
    for (const own of projects.map(runtimeTarget)) {
      for (const asked of [450, 503, 504, 505, 529, 700, 900]) {
        for (let sec = own.minSec; sec <= 1000; sec++) {
          const off = [cutTarget(own, asked), own].map((target) => runtimeFit(sec, target) === 'OFF');
          expect(off[0], `${sec} s, cut to ${asked}`).toBe(off[1]);
        }
      }
    }
  });

  it('the length a version was cut to is read from its record, and from nothing else', () => {
    expect(cutLengthOf({ askedMaxSec: 304, durationSec: 300 })).toBe(304);
    for (const stats of [null, undefined, {}, { askedMaxSec: null }, { askedMaxSec: '304' }, { askedMaxSec: 0 }, { askedMaxSec: 304.5 }, 'x']) expect(cutLengthOf(stats)).toBeNull();
  });

  it('a version is measured against the length it was cut to, and any other against its project’s own range', () => {
    const aimed = story({ aimMaxMinutes: 6 });
    const cut = { minSec: 240, maxSec: 304, targetSec: 294, limitSec: 420 };
    expect(versionTarget(aimed, { askedMaxSec: 304 })).toEqual(cut);
    for (const stats of [null, {}, { targetSec: 294 }]) {
      expect(versionTarget(aimed, stats)).toEqual(runtimeTarget(aimed));
    }
  });

  it('estimates a sequence from its structure', () => {
    expect(structuralDurationSec({ keyEvents: [1, 2, 3], caveats: [1], reveal: 'twist' })).toBe(20 + 90 + 15 + 12 + 10);
    expect(structuralDurationSec({ keyEvents: [], caveats: [], reveal: ' ' })).toBe(30);
  });
});

describe('Story Engine 2.0 scoring', () => {
  const story = (n: number, over: Partial<Record<StoryValueKey, number>> = {}) => ({ ...(Object.fromEntries(STORY_VALUE_KEYS.map((k) => [k, n])) as Record<StoryValueKey, number>), ...over });

  it('weights story value and historical value to 0–10, each summing to 1', () => {
    expect(Object.values(STORY_VALUE_WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(Object.values(HISTORICAL_VALUE_WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(storyValue(story(10), true)).toBe(10);
    expect(storyValue(story(0), true)).toBe(0);
    expect(historicalValue({ evidenceQuality: 10, significance: 10, relevance: 10, uniqueness: 10 })).toBe(10);
    expect(historicalValue({ evidenceQuality: 10, significance: 0, relevance: 0, uniqueness: 0 })).toBe(4);
  });

  it('gives myth/investigation potential no weight when the unit has no uncertain or myth material', () => {
    const s = story(6, { mythInvestigation: 10 });
    expect(storyValue(s, true)).toBeGreaterThan(storyValue(s, false));
    expect(storyValue(s, false)).toBe(6);
    expect(Object.values(storyValueWeights(false)).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(storyValueWeights(false).mythInvestigation).toBe(0);
  });

  it('ranks narrative potential separately from historical confidence', () => {
    // An important, well-evidenced event with little story against a smaller event with enormous narrative potential.
    const important = storyAppeal(storyValue(story(3), false), historicalValue({ evidenceQuality: 10, significance: 9, relevance: 9, uniqueness: 6 }));
    const gripping = storyAppeal(storyValue(story(9), false), historicalValue({ evidenceQuality: 6, significance: 5, relevance: 7, uniqueness: 7 }));
    expect(gripping).toBeGreaterThan(important);
    // Historical value still moderates: equal story value, better evidence wins.
    expect(storyAppeal(8, 9)).toBeGreaterThan(storyAppeal(8, 3));
    // A sensational but poorly evidenced story does not beat a strong, well-evidenced one.
    expect(storyAppeal(9, 2)).toBeLessThan(storyAppeal(8, 8));
    expect(storyAppeal(10, 0)).toBe(6);
    expect(storyAppeal(10, 10)).toBe(10);
  });

  it('explains a score by its strongest weighted dimensions', () => {
    const top = strongestStoryDimensions(story(4, { humanStakes: 9, mystery: 8, visualPotential: 8 }), false);
    expect(top.map((d) => d.dimension)).toEqual(['humanStakes', 'mystery', 'visualPotential']);
    expect(top[0]!.contribution).toBeCloseTo(9 * storyValueWeights(false).humanStakes, 1);
  });

  it('maps every verdict but ESTABLISHED to a required presentation, and recognises hedge wording', () => {
    expect(PRESENTATION_FOR_VERDICT).toEqual({ ESTABLISHED: 'STATE', PROBABLE: 'HEDGE', DISPUTED: 'PRESENT_AS_DISPUTED', UNVERIFIED: 'PRESENT_AS_UNCONFIRMED', MYTH: 'INVESTIGATE_AS_MYTH' });
    expect(PRESENTATION_VERDICTS).toEqual(['PROBABLE', 'DISPUTED', 'UNVERIFIED', 'MYTH']);
    for (const ok of ['Records suggest he refused to pay', 'Contemporary accounts indicate a crowd', 'He probably sold it', 'reportedly 40 bulbs', 'He refused, it seems, to pay', 'It appears the sale fell through']) expect(HEDGE_PATTERN.test(ok)).toBe(true);
    for (const bad of ['State it as fact', 'He sold it', 'This claim is probable']) expect(HEDGE_PATTERN.test(bad)).toBe(false);
  });

  it('KI-997: reads a hedge in the past tense, not a person who suggested, reported or pointed to something', () => {
    for (const ok of [
      'The records suggested a leak',
      'Every document pointed to him; the letters indicated a sale',
      'The accounts all implied that he knew',
      'He seemed to know the way',
      'The guard appeared to be asleep',
      'It seemed a good price',
      'Historians thought it was a copy',
      'Maybe he sold it',
      'By most accounts he was rich',
      'One account says he fled',
      'It’s said he fled',
      "It's said he fled",
      'He is said to have fled',
      'He was reported to have fled',
      'Newspapers reported a crowd of thousands',
      'He later recalled a crowd of thousands',
      'Some say he fled',
      'As far as anyone knows, he fled',
      "The bank had allegedly been getting letters, threatening to blow up the manager's house",
    ]) {
      expect(HEDGE_PATTERN.test(ok), ok).toBe(true);
    }
    for (const bad of [
      'He suggested a bribe',
      'The clerk indicated the door',
      'She pointed to the tower',
      'He was suggested for the post',
      'It seemed to him',
      'He appeared to the crowd',
      'He appeared in court',
      'It appeared three years later',
      'It appeared in the paper',
      'A neighbour reported a noise',
      'The theft was reported to the police',
      'He reported for duty',
      'He thought it was a copy',
      'Witnesses indicated the door',
      'He had some say in it',
      'He said so on both accounts',
      'They said it was hot',
      'The clerk made an allegation',
    ]) {
      expect(HEDGE_PATTERN.test(bad), bad).toBe(false);
    }
  });

  it('measures reconstruction and fiction against the 40% / 25% budget', () => {
    const shares = informationShares(['DOCUMENTED', 'DOCUMENTED', 'RECONSTRUCTION', 'FICTION', 'UNCERTAIN']);
    expect(shares).toEqual({ DOCUMENTED: 0.4, RECONSTRUCTION: 0.2, UNCERTAIN: 0.2, FICTION: 0.2 });
    expect(reconstructionLevelOf(shares)).toBe('MEDIUM');
    expect(reconstructionLevelOf(informationShares(['DOCUMENTED', 'UNCERTAIN']))).toBe('NONE');
    expect(reconstructionLevelOf(informationShares(['DOCUMENTED', 'DOCUMENTED', 'DOCUMENTED', 'DOCUMENTED', 'DOCUMENTED', 'DOCUMENTED', 'RECONSTRUCTION']))).toBe('LOW');
    expect(reconstructionLevelOf(informationShares(['FICTION', 'RECONSTRUCTION', 'DOCUMENTED']))).toBe('HIGH');
    expect(RECONSTRUCTION_BUDGET).toEqual({ creative: 0.4, fiction: 0.25 });
    expect(FICTIONAL_CAST_LIMITS).toEqual({ pov: 1, composites: 2 });
  });

  it('estimates a v2 sequence from its beats and presentation instructions', () => {
    expect(structuralDurationSecV2({ beats: [{ function: 'COLD_OPEN' }, { function: 'ESCALATION' }, { function: 'REVEAL' }, { function: 'TRANSITION' }], presentation: [{}] })).toBe(20 + 20 + 20 + 8 + 8);
  });

  it('ranks short opportunities by short-form potential', () => {
    expect(Object.values(OPPORTUNITY_SCORE_WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(shortPotential({ hook: 10, payoff: 10, standalone: 10, visual: 10, emotion: 10, pace: 10 })).toBe(10);
    expect(shortPotential({ hook: 9, payoff: 8, standalone: 8, visual: 5, emotion: 5, pace: 6 })).toBeGreaterThan(shortPotential({ hook: 5, payoff: 6, standalone: 9, visual: 9, emotion: 9, pace: 9 }) - 1);
    expect(CONTENT_LIMITS.short).toEqual({ minSec: 15, maxSec: 180, defaultSec: 60 });
  });

  it('reads engine-1 records through the same contracts as engine-2 ones', () => {
    const v1Scores = { intrigue: 7, humanDrama: 6, stakes: 7, surprise: 5, escalation: 6, visualPotential: 7, financialStakes: 8, emotionalWeight: 5, appeal: 6.6, rationale: 'r' };
    const parsedV1 = AnyStoryScores.parse(v1Scores);
    expect('version' in parsedV1).toBe(false);
    expect(parsedV1).toMatchObject({ intrigue: 7, appeal: 6.6 });

    const v1 = {
      premise: 'p',
      centralQuestion: 'q?',
      narrativeSpine: 's',
      resolution: 'r',
      sequences: [{ number: 1, title: 't', purpose: '', candidateIds: [], candidateKeys: ['S01'], openingHook: '', narrativeQuestion: '', keyEvents: [], characters: [], conflict: '', escalation: '', reveal: '', endingBeat: '', claimKeys: ['C001'], sourceIds: [], caveats: [], historicalStatus: 'ESTABLISHED', historicalConfidence: 9, estimatedDurationSec: 120 }],
      unusedCandidates: [],
    };
    const content = AnyStoryArchitectureContent.parse(v1);
    expect(isArchitectureV2(content)).toBe(false);
    // Engine-1 pack content has no SE2 selection fields: defaults fill them.
    expect(StoryPackContent.parse({ selection: { candidateKeys: ['S01'], workingPremise: 'w', rationale: 'r', alternates: [] }, removed: [], carriedOver: [], editorNotes: null }).selection).toMatchObject({ centralQuestion: '', narrativeMode: null, povStrategy: null });
  });
});

describe('story limits for the production\'s minutes', () => {
  it('a production of 15 minutes or more (History & Economics, every project in no channel) keeps STORY_LIMITS, the same object', () => {
    expect(storyLimitsFor({ max: 15 })).toBe(STORY_LIMITS);
    expect(storyLimitsFor({ max: 20 })).toBe(STORY_LIMITS);
    const base = { candidates: { fail: 9, min: 13, max: 26 }, selection: { min: 4, max: 8 } };
    expect(storyLimitsFor({ max: 15 }, base)).toBe(base);
  });

  it('a 4–7 minute story is mined for 7–14 candidates and told from 2–5 units', () => {
    expect(storyLimitsFor({ max: 7 })).toEqual({ candidates: { fail: 5, min: 7, max: 14 }, selection: { min: 2, max: 5 } });
    // A 10-minute production: two thirds of the full sizes.
    expect(storyLimitsFor({ max: 10 })).toEqual({ candidates: { fail: 7, min: 10, max: 20 }, selection: { min: 3, max: 7 } });
  });

  it('never goes below the floors, never above the base, and stays a usable range', () => {
    expect(storyLimitsFor({ max: 1 })).toEqual(STORY_LIMIT_FLOORS);
    for (let max = 1; max <= 30; max++) {
      const l = storyLimitsFor({ max });
      expect(l.candidates.fail).toBeLessThanOrEqual(l.candidates.min);
      expect(l.candidates.min).toBeLessThanOrEqual(l.candidates.max);
      expect(l.selection.min).toBeLessThanOrEqual(l.selection.max);
      expect(l.selection.max).toBeLessThanOrEqual(STORY_LIMITS.selection.max);
      expect(l.candidates.max).toBeLessThanOrEqual(STORY_LIMITS.candidates.max);
    }
  });

  it("reads back the selection limits a pack recorded; a pack without them, or an unreadable record, has STORY_LIMITS'", () => {
    expect(packSelectionLimits({ limits: { selection: { min: 2, max: 5 }, candidates: {} } })).toEqual({ min: 2, max: 5 });
    for (const stats of [null, undefined, {}, { limits: null }, { limits: { selection: { min: 0, max: 5 } } }, { limits: { selection: { min: 6, max: 5 } } }, { limits: { selection: { min: '2', max: 5 } } }]) {
      expect(packSelectionLimits(stats)).toEqual(STORY_LIMITS.selection);
    }
  });
});

describe('why a person turned a script down (KI-972)', () => {
  const said = (notes: string | null, decidedBy: string | null = 'owner', decision = 'REJECTED', gate = 'SCRIPT') => ({ gate, decision, notes, decidedBy });

  it('is the newest rejection by a person that gives a reason', () => {
    expect(personRejection([said('Too slow'), said('  The ending gives nothing back. ')])).toBe('The ending gives nothing back.');
    expect(personRejection([said('Too slow'), said('  ')])).toBe('Too slow');
  });

  it('is never the system’s own decision, another decision, or another gate’s', () => {
    for (const none of [[], [said(null)], [said('x', null)], [said('x', 'judge')], [said('x', 'autopilot')], [said('x', 'director')], [said('x', 'owner', 'FLAGGED')], [said('x', 'owner', 'APPROVED')], [said('x', 'owner', 'REJECTED', 'STORY')]]) {
      expect(personRejection(none), JSON.stringify(none)).toBeNull();
    }
  });
});
