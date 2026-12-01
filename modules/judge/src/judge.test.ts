import { JUDGE_GATES, JudgeOutput, Rubric, historyEconomicsGuide, type StoryboardQaFinding, type VoiceQaFinding } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { beatsOf, briefOf, chunksOf, effectiveLevel, sectionsOf } from './autopilot.ts';
import { SEND_BACK_LIMITS, STEP_ESTIMATES_USD, budgetCheck, sendBackAllowed } from './budget.ts';
import { excerpt, renderFactsOf } from './artifacts.ts';
import { judgePrompt, judgeTask } from './prompts.ts';
import { BASE_RUBRICS, rubricFor } from './rubrics.ts';
import { criteriaIn, judgeAnswer } from './testing.ts';
import { finalizeJudgement, precheck, weightedScore } from './verdict.ts';

const guide = { version: 3, content: historyEconomicsGuide('2026-11-30T00:00:00.000Z') };

describe('rubrics', () => {
  it('has a valid, versioned rubric for every gate', () => {
    for (const gate of JUDGE_GATES) {
      const r = Rubric.parse(BASE_RUBRICS[gate]);
      expect(r.gate).toBe(gate);
      expect(r.version).toMatch(/^[a-z-]+\.\d+$/);
      expect(new Set(r.criteria.map((c) => c.id)).size).toBe(r.criteria.length);
      expect(r.criteria.every((c) => c.passAt <= 10 && c.weight > 0)).toBe(true);
    }
  });

  it("extends a gate's rubric with the channel guide's rules of the areas it governs, and names the guide version", () => {
    const board = rubricFor('STORYBOARD', guide);
    expect(board.version).toBe('storyboard.1+guide.3');
    const rules = board.criteria.filter((c) => c.id.startsWith('rule-'));
    // The history guide's seed rules: one visual (the storyboard's), one music (the narration's).
    expect(rules.map((c) => c.id)).toEqual(['rule-no-photoreal-paintings-characters-act']);
    expect(rules[0]!.question).toContain('characters must act on the narration');
    expect(rubricFor('VOICE', guide).criteria.map((c) => c.id)).toContain('rule-music-score-not-wall-to-wall');
    expect(rubricFor('SCRIPT', guide).criteria.filter((c) => c.id.startsWith('rule-'))).toEqual([]);
    // No channel: the base rubric, unchanged.
    expect(rubricFor('SCRIPT', null)).toBe(BASE_RUBRICS.SCRIPT);
  });

  it('lists every criterion in the prompt, as the scripted Judge reads it back', () => {
    const rubric = rubricFor('STORYBOARD', guide);
    const prompt = judgePrompt({ gate: 'STORYBOARD', label: 'the storyboard v2', project: { title: 'Tulip Mania', topic: 'Tulips', targetMinutesMin: 10, targetMinutesMax: 12 }, channel: 'History & Economics', rubric, digest: '## Facts\n12 shots' });
    expect(criteriaIn(prompt)).toEqual(rubric.criteria.map((c) => c.id));
    expect(prompt).toContain('# The work\n## Facts\n12 shots');
    expect(judgeTask('STORY_SELECTION')).toBe('judge.story-selection');
    expect(JudgeOutput.parse(judgeAnswer(prompt)).scores).toHaveLength(rubric.criteria.length);
  });

  it('cuts a long excerpt with a marker', () => {
    expect(excerpt('abcdef', 3)).toBe('abc… [cut: 3 more characters]');
    expect(excerpt({ a: 1 }, 100)).toBe('{"a":1}');
  });
});

describe('pre-checks (no model call)', () => {
  it('sends a script with blocking quality findings or rejected sections back, with the findings as fixes', () => {
    const r = precheck({ gate: 'SCRIPT', qualityPassed: false, failedChecks: [{ label: 'Hedging', detail: 'C008 stated as fact in 2.3' }], rejectedSections: [4] });
    expect(r).toMatchObject({ verdict: 'SEND_BACK', fixes: [{ instruction: 'Rewrite section 4: a person rejected it', target: '4' }, { instruction: 'Hedging: C008 stated as fact in 2.3', target: null }] });
    expect(precheck({ gate: 'SCRIPT', qualityPassed: true, failedChecks: [], rejectedSections: [] })).toBeNull();
    expect(precheck({ gate: 'STORY', qualityPassed: false, failedChecks: [] })!.fixes[0]!.instruction).toMatch(/quality gate failed/);
  });

  it('sends a selection outside the limits back to mining', () => {
    expect(precheck({ gate: 'STORY_SELECTION', qualityPassed: true, selectionProblem: 'Select at least 5 story units (3 selected)' })).toMatchObject({ verdict: 'SEND_BACK', fixes: [{ instruction: expect.stringMatching(/^Select at least 5/) }] });
    expect(precheck({ gate: 'STORY_SELECTION', qualityPassed: true, selectionProblem: null })).toBeNull();
  });

  const v = (kind: VoiceQaFinding['kind'], ref: string | null, severity: VoiceQaFinding['severity'] = 'BLOCKING'): VoiceQaFinding => ({ kind, severity, ref, detail: `${kind} (test)` });

  it('narration: chunks a new take can fix are sent back by chunk; what no take fixes escalates; unreviewed takes and warnings are no fault', () => {
    expect(precheck({ gate: 'VOICE', voiceFindings: [v('TAKE_UNREVIEWED', '#2'), v('DURATION_ANOMALY', '#3', 'WARNING'), v('MOCK_AUDIO', '#1')] })).toBeNull();
    const back = precheck({ gate: 'VOICE', voiceFindings: [v('GENERATION_FAILED', '#2'), v('EXCESSIVE_SILENCE', '#5'), v('MISSING_AUDIO', '#2')] })!;
    expect(back.verdict).toBe('SEND_BACK');
    expect(back.fixes.map((f) => f.target)).toEqual(['#2', '#5']);
    expect(chunksOf(back.fixes)).toEqual([2, 5]);
    expect(precheck({ gate: 'VOICE', voiceFindings: [v('GENERATION_FAILED', '#2'), v('PRONUNCIATION_UNRESOLVED', null)] })).toMatchObject({ verdict: 'ESCALATE', summary: expect.stringMatching(/a new take cannot fix/) });
  });

  const f = (kind: StoryboardQaFinding['kind'], ref: string | null, severity: StoryboardQaFinding['severity'] = 'BLOCKING'): StoryboardQaFinding => ({ kind, severity, ref, detail: `${kind} (test)` });

  it('storyboard: blocking findings re-plan their beats; stale or unapproved narration escalates', () => {
    const facts = { gate: 'STORYBOARD' as const, narrationApproval: 'GATE_APPROVED' as const, beatOfShot: { SH03: 'VB02' } };
    expect(precheck({ ...facts, storyboardFindings: [f('TREATMENT_REPETITION', 'VB01', 'WARNING')] })).toBeNull();
    const back = precheck({ ...facts, storyboardFindings: [f('EVIDENCE_MISSING', 'SH03'), f('REAL_LIKENESS', 'VB04')] })!;
    expect(back).toMatchObject({ verdict: 'SEND_BACK' });
    expect(back.fixes.map((x) => x.target)).toEqual(['VB02', 'VB04']);
    expect(precheck({ ...facts, storyboardFindings: [f('STALE_NARRATION', null)] })!.verdict).toBe('ESCALATE');
    expect(precheck({ ...facts, narrationApproval: 'TAKES_APPROVED', storyboardFindings: [] })!.verdict).toBe('ESCALATE');
  });
});

describe('the recorded verdict', () => {
  const rubric = BASE_RUBRICS.SCRIPT;
  const scores = (s: number, over: Record<string, number> = {}) => rubric.criteria.map((c) => ({ criterion: c.id, score: over[c.id] ?? s, reason: 'r' }));
  const out = (o: Partial<JudgeOutput>): JudgeOutput => ({ verdict: 'PASS', summary: 'Fine.', scores: scores(8), fixes: [], risks: [], ...o });

  it('weights the scores', () => {
    // opening-hook ×2, momentum ×2, accuracy ×3, spoken-flow ×2, house-voice ×2, clarity ×1, ending ×1.
    expect(weightedScore(rubric, scores(8, { accuracy: 5 }))).toBe(7.31);
  });

  it('keeps a PASS that clears every bar', () => {
    expect(finalizeJudgement(rubric, out({}))).toMatchObject({ verdict: 'PASS', score: 8, overrides: [] });
  });

  it('turns a PASS below a criterion’s bar or the pass score into a SEND_BACK with the failing criteria as fixes', () => {
    const low = finalizeJudgement(rubric, out({ scores: scores(8, { accuracy: 6 }) }));
    expect(low).toMatchObject({ verdict: 'SEND_BACK', fixes: [{ instruction: 'Accuracy and hedging: r', target: null }] });
    expect(low.summary).toMatch(/below the bar: accuracy/);
    // Every criterion at its bar, the mean below the pass score: the criteria below it are the fixes.
    const mean = finalizeJudgement(rubric, out({ scores: scores(7, { ending: 5, clarity: 6 }) }));
    expect(mean).toMatchObject({ verdict: 'SEND_BACK', score: 6.77 });
    expect(mean.fixes.map((x) => x.instruction)).toEqual(['Clarity: r', 'Ending: r']);
  });

  it('escalates a missing score, a high risk, or a send-back with nothing to fix', () => {
    expect(finalizeJudgement(rubric, out({ scores: scores(8).slice(1) })).verdict).toBe('ESCALATE');
    expect(finalizeJudgement(rubric, out({ risks: [{ flag: 'REAL_PERSON_LIKENESS', severity: 'HIGH', detail: 'd' }] })).verdict).toBe('ESCALATE');
    expect(finalizeJudgement(rubric, out({ risks: [{ flag: 'SENSITIVE_TOPIC', severity: 'LOW', detail: 'd' }] })).verdict).toBe('PASS');
    expect(finalizeJudgement(rubric, out({ verdict: 'SEND_BACK', fixes: [] })).verdict).toBe('ESCALATE');
    expect(finalizeJudgement(rubric, out({ verdict: 'SEND_BACK', fixes: [{ instruction: 'Hedge C008 in 2.3', target: '2' }] }))).toMatchObject({ verdict: 'SEND_BACK', overrides: [] });
  });

  it('ignores scores for criteria the rubric does not have', () => {
    const r = finalizeJudgement(rubric, out({ scores: [...scores(8), { criterion: 'made-up', score: 0, reason: 'x' }] }));
    expect(r.scores.map((s) => s.criterion)).toEqual(rubric.criteria.map((c) => c.id));
    expect(r.verdict).toBe('PASS');
  });
});

describe('budget maths and bounds', () => {
  it('adds the estimate to the spend at micro-dollar precision and refuses what passes the cap', () => {
    expect(budgetCheck(13.5, 1.5, 15)).toMatchObject({ ok: true, remainingUsd: 1.5 });
    const over = budgetCheck(13.500001, 1.5, 15, 'the script');
    expect(over).toMatchObject({ ok: false, remainingUsd: 1.499999 });
    expect(over.ok ? '' : over.reason).toBe('the script (about $1.50) would take this video to $15.00, over its budget of $15.00 (STUDIO_MAX_VIDEO_COST_USD; $13.50 spent so far)');
    expect(budgetCheck(0.1 + 0.2, 14.7, 15).ok).toBe(true);
    expect(budgetCheck(16, 0, 15)).toMatchObject({ ok: false, remainingUsd: 0 });
    expect(budgetCheck(1, null, 15)).toMatchObject({ ok: false, reason: expect.stringMatching(/cannot be priced/) });
    expect(STEP_ESTIMATES_USD.JUDGE).toBeLessThan(1);
  });

  it('allows two send-backs per gate (the narration one), then escalates', () => {
    expect([0, 1, 2].map((n) => sendBackAllowed('SCRIPT', n))).toEqual([true, true, false]);
    expect([0, 1].map((n) => sendBackAllowed('VOICE', n))).toEqual([true, false]);
    expect(SEND_BACK_LIMITS.STORYBOARD).toBe(2);
  });

  it('runs L2 and L3 as L1 (not built yet)', () => {
    expect(['L0', 'L1', 'L2', 'L3'].map((l) => effectiveLevel(l as 'L0'))).toEqual(['L0', 'L1', 'L1', 'L1']);
  });
});

describe('send-back briefs and targets', () => {
  const fixes = [
    { instruction: 'Hedge the price', target: 'section 2' },
    { instruction: 'Cut the tease', target: '§4' },
    { instruction: 'Retake', target: 'chunk 7' },
    { instruction: 'Re-plan the map', target: 'SH09' },
    { instruction: 'Change the opening', target: 'VB01' },
    { instruction: 'General', target: null },
  ];

  it('numbers the fixes into a brief with their targets', () => {
    expect(briefOf(fixes.slice(0, 2), 's')).toBe('The Judge sent this back. Fix:\n1. Hedge the price (section 2)\n2. Cut the tease (§4)');
    expect(briefOf([], 'Too long.')).toBe('The Judge sent this back: Too long.');
    expect(briefOf(fixes, 's', 40)).toHaveLength(40);
  });

  it('reads sections, chunks and beats from the targets', () => {
    expect(sectionsOf(fixes)).toEqual([2, 4]);
    expect(sectionsOf([{ instruction: 'x', target: '3' }, { instruction: 'y', target: '1.2' }])).toEqual([3]);
    expect(chunksOf(fixes)).toEqual([7]);
    expect(beatsOf(fixes, { SH09: 'VB05' }, ['VB01', 'VB05'])).toEqual(['VB05', 'VB01']);
    expect(beatsOf([{ instruction: 'x', target: 'VB99' }], {}, ['VB01'])).toEqual([]);
  });
});

describe('the finished render (ANIMATION gate)', () => {
  const report = {
    checks: [
      { name: 'probe', ok: true, detail: '1920×1080' },
      { name: 'music', ok: false, detail: 'narration only' },
      { name: 'sets', ok: true, detail: 'every stage scene stands in a set' },
    ],
    missingCast: [{ kind: 'character', key: 'thijs', reason: 'failed the asset QA' }, { kind: 'set', key: 'garden', reason: 'x' }],
    look: { threshold: 6, scenes: [{ id: 'SH001', shotKey: 'SH001', score: 7, ok: true, issues: [] }, { id: 'SH002', shotKey: 'SH002', score: 3, ok: false, issues: ['a grey card covers the canal'] }] },
  };
  const spec = {
    scenes: [
      { id: 'SH001', shotKey: 'SH001', template: 'stage', startMs: 0, endMs: 5000, params: { actors: [{}] } },
      { id: 'SH002', shotKey: 'SH002', template: 'stage', startMs: 5000, endMs: 9000, params: { actors: [] } },
      { id: 'SH003', shotKey: 'SH003', template: 'stage', startMs: 9000, endMs: 10_000, params: { actors: [] } },
      { id: 'SH004', shotKey: 'SH004', template: 'timeline', startMs: 10_000, endMs: 15_000, params: {} },
    ],
  };

  it('reads the measured faults of a render', () => {
    const f = renderFactsOf(report, spec);
    expect(f.missingCast).toEqual(['character thijs']);
    expect(f.emptyScenes).toEqual([{ id: 'SH002', shotKey: 'SH002' }]);
    expect(f.lookFailing.map((x) => x.id)).toEqual(['SH002']);
    expect(f.failedChecks).toEqual([]);
  });

  it('sends a render with faults back with fixes per shot, never passes it on', () => {
    const r = precheck({ gate: 'ANIMATION', render: renderFactsOf(report, spec) });
    expect(r?.verdict).toBe('SEND_BACK');
    expect(r?.fixes.map((x) => x.target)).toEqual(['*', 'SH002', 'SH002']);
    expect(r?.summary).toMatch(/1 cast item\(s\) missing, 1 scene\(s\) with nobody on stage, 1 scene\(s\) under the look bar/);
  });

  it('escalates a broken file, asks the model when nothing is measured wrong', () => {
    const broken = renderFactsOf({ ...report, checks: [{ name: 'probe', ok: false, detail: 'no audio stream' }] }, spec);
    expect(precheck({ gate: 'ANIMATION', render: broken })?.verdict).toBe('ESCALATE');
    const clean = renderFactsOf({ checks: [], missingCast: [], look: { threshold: 6, scenes: [] } }, { scenes: [spec.scenes[0]] });
    expect(precheck({ gate: 'ANIMATION', render: clean })).toBeNull();
    expect(precheck({ gate: 'ANIMATION' })?.verdict).toBe('ESCALATE');
    expect(SEND_BACK_LIMITS.ANIMATION).toBe(1);
  });
});

describe('script styles in the rubrics', () => {
  it('an animated explainer channel is judged on its comic beats and a stageable storyboard', () => {
    const explainer = { version: 4, content: { ...guide.content, scriptStyle: 'ANIMATED_EXPLAINER' } };
    const script = rubricFor('SCRIPT', explainer);
    expect(script.version).toBe('script.2+guide.4+animated_explainer');
    expect(script.criteria.map((c) => c.id)).toEqual(expect.arrayContaining(['style-comic-beats', 'style-talks-to-viewer']));
    expect(rubricFor('STORYBOARD', explainer).criteria.map((c) => c.id)).toContain('style-stageable');
    expect(rubricFor('SCRIPT', guide).criteria.some((c) => c.id.startsWith('style-'))).toBe(false);
  });
});
