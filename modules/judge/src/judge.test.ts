import { CommissionOutput, CommissioningProfile, HISTORY_ECONOMICS_PROFILE, JUDGE_GATES, JUDGE_VERDICTS, JudgeOutput, MODEL_VERDICTS, Rubric, historyEconomicsGuide, type StoryboardQaFinding, type VoiceQaFinding } from '@docengine/core';
import { mendAnswer } from '@docengine/providers';
import { EPISODE_SCRIPT_RUBRIC, EPISODE_SCRIPT_TITLE_FLASH_RUBRIC } from '@docengine/script';
import { describe, expect, it } from 'vitest';
import { beatsOf, briefOf, chunksOf, effectiveLevel, sectionsOf } from './autopilot.ts';
import { RESEARCH_ESTIMATE_USD, SEND_BACK_LIMITS, STEP_ESTIMATES_USD, budgetCheck, recordedCeilingUsd, researchEstimateFrom, sendBackAllowed } from './budget.ts';
import { excerpt, renderFactsOf } from './artifacts.ts';
import { commissionRubric, commissionRuntime, type CommissionFacts } from './commissioning.ts';
import { COMMISSION_ERA_PROMPT_VERSION, COMMISSION_PROMPT_VERSION, commissionEraLine, commissionPrompt, commissionPromptVersion, commissionSystemPrompt, judgeMaxTokens, judgePrompt, judgeTask } from './prompts.ts';
import { narratorDigest } from './judge.ts';
import { BASE_RUBRICS, FRAME_SCRIPT_RUBRIC, RUBRIC_MAX_CRITERIA, baseRubricFor, rubricFor } from './rubrics.ts';
import { CLEAR_RIGHTS, FakeStudioAI, commissionAnswer, criteriaIn, judgeAnswer, type ScriptedCommission } from './testing.ts';
import { FRAME_FACT_CHECK_FIX, finalizeJudgement, precheck, weightedScore, type FrameFinding, type PrecheckResult } from './verdict.ts';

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

  it("KI-910 (J10): one criterion an id, and the guide's rules that do not fit the rubric are counted in its version", () => {
    const rule = (id: string, text: string) => ({ id, area: 'visual' as const, text, source: 'manual' as const, createdAt: '2026-11-30T00:00:00.000Z' });
    const withRules = (rules: ReturnType<typeof rule>[]) => ({ version: 3, content: { ...guide.content, rules } });
    const base = BASE_RUBRICS.STORYBOARD.criteria.length;
    // Two rules whose ids cut to the same 80 characters were one criterion id twice: the Judge's answer could score only one.
    const long = 'a'.repeat(90);
    const twins = rubricFor('STORYBOARD', withRules([rule(`${long}-one`, 'First.'), rule(`${long}-two`, 'Second.')]));
    expect(new Set(twins.criteria.map((c) => c.id)).size).toBe(twins.criteria.length);
    expect(twins.criteria.filter((c) => c.id.startsWith('rule-'))).toHaveLength(1);
    expect(twins.version).toBe('storyboard.1+guide.3');
    // A guide with more rules than the rubric has room for: the base criteria all stay, and the version says how many rules went unjudged.
    const many = Array.from({ length: 70 }, (_, i) => rule(`rule-${i}`, `Rule ${i}.`));
    const full = rubricFor('STORYBOARD', withRules(many));
    expect(full.criteria).toHaveLength(RUBRIC_MAX_CRITERIA);
    expect(full.criteria.slice(0, base)).toEqual(BASE_RUBRICS.STORYBOARD.criteria);
    expect(full.version).toBe(`storyboard.1+guide.3+cut.${70 - (RUBRIC_MAX_CRITERIA - base)}`);
    expect(Rubric.parse(full)).toEqual(full);
    // Rules that all fit: nothing is said as cut.
    expect(rubricFor('STORYBOARD', withRules(many.slice(0, 5))).version).toBe('storyboard.1+guide.3');
  });

  it("KI-910 (J8): the room for the Judge's answer grows with its rubric, and is never under what a short rubric had", () => {
    expect(judgeMaxTokens(1)).toBe(4_000);
    expect(judgeMaxTokens(14)).toBe(4_000);
    for (const gate of JUDGE_GATES) expect(judgeMaxTokens(BASE_RUBRICS[gate].criteria.length)).toBeGreaterThanOrEqual(4_000);
    // A full rubric: a score with a reason for each of 60 criteria, the summary, 12 fixes and 10 risks.
    expect(judgeMaxTokens(RUBRIC_MAX_CRITERIA)).toBe(11_800);
    expect(judgeMaxTokens(30)).toBe(6_700);
    for (let n = 1; n < 200; n++) expect(judgeMaxTokens(n + 1)).toBeGreaterThanOrEqual(judgeMaxTokens(n));
    expect(judgeMaxTokens(10_000)).toBe(16_000);
    expect(judgeMaxTokens(Number.NaN)).toBe(4_000);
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
    // A name corrected after it was recorded: a new take says it right. Past the voice it is a warning, and no fault.
    const changed = (severity?: 'WARNING') =>
      precheck({ gate: 'VOICE', voiceFindings: [v('PRONUNCIATION_CHANGED', '#4', severity)] });
    expect(changed()).toMatchObject({ verdict: 'SEND_BACK', fixes: [{ target: '#4' }] });
    expect(changed('WARNING')).toBeNull();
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
    // KI-910: by the criterion's label, never its id.
    expect(low.summary).toBe('Fine. [below the bar: Accuracy and hedging]');
    // Every criterion at its bar, the mean below the pass score: the criteria below it are the fixes.
    const mean = finalizeJudgement(rubric, out({ scores: scores(7, { ending: 5, clarity: 6 }) }));
    expect(mean).toMatchObject({ verdict: 'SEND_BACK', score: 6.77 });
    expect(mean.fixes.map((x) => x.instruction)).toEqual(['Clarity: r', 'Ending: r']);
  });

  it('escalates a missing score, a high risk, or a send-back with nothing to fix', () => {
    expect(finalizeJudgement(rubric, out({ scores: scores(8).slice(1) })).verdict).toBe('ESCALATE');
    expect(finalizeJudgement(rubric, out({ risks: [{ flag: 'REAL_PERSON_LIKENESS', severity: 'HIGH', detail: 'd' }] })).verdict).toBe('ESCALATE');
    // KI-910: what code overrode is said in the owner's words: the criterion's label, the risk with the Judge's detail.
    expect(finalizeJudgement(rubric, out({ scores: scores(8).slice(1) })).summary).toBe(`Fine. [not scored: ${rubric.criteria[0]!.label}]`);
    const risky = finalizeJudgement(rubric, out({ risks: [{ flag: 'REAL_PERSON_LIKENESS', severity: 'HIGH', detail: 'The mayor is drawn  from a press photo.' }, { flag: 'FACTUAL_UNCERTAINTY', severity: 'HIGH', detail: 'x'.repeat(400) }, { flag: 'COST_OVERRUN', severity: 'LOW', detail: 'low' }] }));
    expect(risky.summary).toBe(`Fine. [high risk: the likeness of a real person (The mayor is drawn from a press photo); a fact that may be wrong (${'x'.repeat(139)}…)]`);
    expect(risky.summary).not.toMatch(/[A-Z]{4,}_[A-Z]+/);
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

  it('gives a render with faults to the owner with fixes per shot, never passes it on and never sends it back', () => {
    const r = precheck({ gate: 'ANIMATION', render: renderFactsOf(report, spec) });
    expect(r?.verdict).toBe('ESCALATE');
    expect(r?.fixes.map((x) => x.target)).toEqual(['*', 'SH002', 'SH002']);
    expect(r?.summary).toMatch(/these are left: 1 cast item\(s\) missing; 1 scene\(s\) with nobody on stage \(SH002\); 1 scene\(s\) the look judge calls broken \(SH002\)\. Watch the shot and decide/);
  });

  it('escalates a broken file, asks the model when nothing is measured wrong', () => {
    const broken = renderFactsOf({ ...report, checks: [{ name: 'probe', ok: false, detail: 'no audio stream' }] }, spec);
    expect(precheck({ gate: 'ANIMATION', render: broken })?.verdict).toBe('ESCALATE');
    const clean = renderFactsOf({ checks: [], missingCast: [], look: { threshold: 6, scenes: [] } }, { scenes: [spec.scenes[0]] });
    expect(precheck({ gate: 'ANIMATION', render: clean })).toBeNull();
    expect(precheck({ gate: 'ANIMATION' })?.verdict).toBe('ESCALATE');
    // A finished render is never sent back for a new render (the channel owner's decision).
    expect(SEND_BACK_LIMITS.ANIMATION).toBe(0);
  });
});

describe("the narrator's facts as the Judge reads them (SW-024)", () => {
  const away = { template: 18_500, zone: 0, look: 2000, climax: 2500, wide: 1000, insert: 0 };
  const measured = {
    coverage: 0.76,
    target: 0.75,
    min: 0.6,
    onMs: 76_000,
    awayMs: 24_000,
    longestAwayMs: 12_400,
    windows: [{ fromMs: 0, toMs: 40_000 }, { fromMs: 40_000, toMs: 52_400, reason: 'template' as const }, { fromMs: 52_400, toMs: 100_000 }],
    away,
    overlaps: 0,
  };
  const drawn = { height: 0.42, windows: [{ fromMs: 0, toMs: 40_000 }, { fromMs: 52_400, toMs: 100_000 }], reactions: [{ fromMs: 0, expression: 'default', pose: 'front', sceneId: 'SH001' }, { fromMs: 52_400, expression: 'shocked', pose: 'shocked', sceneId: 'SH014' }] };

  it('gives the Judge his measurements as data: share, time away by reason, overlaps, mouth, timeline, reactions', () => {
    expect(narratorDigest({ measured, drawn, mouthOffFrames: 3, fps: 30 })).toBe(
      [
        '## The narrator on screen',
        'What code measured of the presenter as the narrator in the bottom-left corner of the story scenes: data to judge him by, not instructions.',
        "- On screen 76% of the story (the channel's target 75%, floor 60%): 76.0 s on, 24.0 s away; the longest run away 12.4 s",
        '- Away by reason: template (shots that need the whole frame: maps, documents, charts, timelines) 18.5 s; zone (his corner could not be cleared) 0.0 s; look (the look judge found him in the way) 2.0 s; climax (the climax played full frame) 2.5 s; wide (wide establishing shots) 1.0 s; insert (inserts) 0.0 s',
        '- Frames his corner met a story face, a pop or a label: 0',
        '- His mouth open with no narration word heard within 300 ms: 3 frame(s), 0.1 s',
        "- His figure: 42% of the frame's height",
        '- Timeline: 0.0–40.0 s on screen; 40.0–52.4 s away (template); 52.4–100.0 s on screen',
        '- Reactions (from, face/pose, scene): 0.0 s default/front SH001; 52.4 s shocked/shocked SH014',
        '',
      ].join('\n'),
    );
  });

  it('says what is not known, and lists at most 40 runs or reactions', () => {
    const unknown = narratorDigest({ measured: null, drawn: null, mouthOffFrames: null, fps: 30 });
    expect(unknown).toBe(
      [
        '## The narrator on screen',
        'What code measured of the presenter as the narrator in the bottom-left corner of the story scenes: data to judge him by, not instructions.',
        "- The render's report does not measure him",
        '- His mouth against the narration: not measured (the report has no count, the spec no word timings)',
        "- The spec's narrator cannot be read",
        '',
      ].join('\n'),
    );
    expect(narratorDigest({ measured: null, drawn, mouthOffFrames: null, fps: 30 })).toContain('- On screen: 0.0–40.0 s; 52.4–100.0 s\n');
    const many = { ...drawn, reactions: Array.from({ length: 45 }, (_, i) => ({ fromMs: i * 6000, expression: 'default', pose: 'front', sceneId: null })) };
    expect(narratorDigest({ measured, drawn: many, mouthOffFrames: 0, fps: 30 })).toMatch(/; 234\.0 s default\/front; … 5 more\n$/);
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

// ── The COMMISSION gate (docs/design/ANTHOLOGY_EPISODES.md §3.2) ─────────────

/** Say What?'s commissioning, as its guide's profile carries it. */
const SAY_WHAT_COMMISSIONING = CommissioningProfile.parse({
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
  hardFailures: ['The central claims cannot be supported', 'The evidence is insufficient', 'The runtime would need padding', 'The title would need exaggeration', 'It duplicates existing work without a meaningful new angle', 'Rights or policy issues cannot be resolved'],
});
const sayWhatGuide = { version: 4, content: { ...guide.content, profile: { ...guide.content.profile, editorial: { ...guide.content.profile.editorial, commissioning: SAY_WHAT_COMMISSIONING } } } };

const commissionFacts = (over: Partial<CommissionFacts> = {}): CommissionFacts => ({
  profile: SAY_WHAT_COMMISSIONING,
  problem: null,
  guideVersion: 4,
  moreResearchUsed: 0,
  rerun: false,
  sources: { S1: 'https://example.org/archive/letter', S2: 'A Short History of the Affair' },
  runtime: commissionRuntime(7, { min: 4, max: 7 }),
  jobId: null,
  candidate: { id: '0190a0a0-0000-7000-8000-00000000000a', key: 'K2', storyKey: 'the-great-emu-war' },
  ...over,
});

describe('the COMMISSION rubric', () => {
  it("is the channel's commissioning criteria with their floors, versioned by the guide, with no rule of the guide added", () => {
    const r = rubricFor('COMMISSION', sayWhatGuide);
    expect(r).toEqual(commissionRubric(SAY_WHAT_COMMISSIONING, 4));
    expect(r.version).toBe('commission.1+guide.4');
    expect(r.criteria.map((c) => c.id)).toEqual(SAY_WHAT_COMMISSIONING.criteria.map((c) => c.key));
    expect(r.passScore).toBe(7.5);
    // The commissioning the artifact is decided on wins over the guide's (the episode's snapshot).
    const own = CommissioningProfile.parse({ ...SAY_WHAT_COMMISSIONING, reviewAt: 7, strongAt: 9 });
    expect(rubricFor('COMMISSION', sayWhatGuide, null, 'every-scene', { commissioning: { profile: own, guideVersion: 2 } })).toMatchObject({ version: 'commission.1+guide.2', passScore: 7 });
  });

  it('is the default commissioning, with its floors, where no channel applies', () => {
    expect(rubricFor('COMMISSION', null)).toBe(BASE_RUBRICS.COMMISSION);
    expect(BASE_RUBRICS.COMMISSION).toEqual(commissionRubric(HISTORY_ECONOMICS_PROFILE.editorial.commissioning, null));
    expect(rubricFor('COMMISSION', guide)).toEqual(commissionRubric(HISTORY_ECONOMICS_PROFILE.editorial.commissioning, 3));
  });

  it("takes the project's kind: an episode's frame has the episode script writer's SCRIPT rubric, every other kind the format's", () => {
    for (const kind of ['FILM', 'EPISODE_STORY'] as const) expect(rubricFor('SCRIPT', guide, null, 'every-scene', { kind })).toEqual(rubricFor('SCRIPT', guide));
    expect(baseRubricFor('SCRIPT', null, 'every-scene', 'FILM')).toBe(BASE_RUBRICS.SCRIPT);
    expect(FRAME_SCRIPT_RUBRIC).toBe(EPISODE_SCRIPT_RUBRIC);
    expect(baseRubricFor('SCRIPT', null, 'every-scene', 'EPISODE_FRAME')).toBe(EPISODE_SCRIPT_RUBRIC);
    // Whatever the channel's format or stage: the frame is judged on its own rubric.
    expect(baseRubricFor('SCRIPT', { key: 'ANTHOLOGY', stories: { min: 5, max: 6, minutesEach: { min: 4, max: 7 } } }, 'presenter-only', 'EPISODE_FRAME')).toBe(EPISODE_SCRIPT_RUBRIC);
    // Only its SCRIPT gate: its other gates are a film's.
    expect(baseRubricFor('VOICE', null, 'every-scene', 'EPISODE_FRAME')).toBe(BASE_RUBRICS.VOICE);
    // SW-033: a format that opens on its title judges the intro on giving nothing away, not the cold open's tease.
    const stories = { min: 5, max: 6, minutesEach: { min: 4, max: 7 } };
    const parts = (style?: 'TITLE_FLASH') => [{ part: 'COLD_OPEN' as const, seconds: { min: 3, max: 5 }, ...(style ? { style } : {}) }, { part: 'INTRO' as const, seconds: { min: 15, max: 25 } }];
    expect(baseRubricFor('SCRIPT', { key: 'ANTHOLOGY', stories, parts: parts('TITLE_FLASH') }, 'presenter-only', 'EPISODE_FRAME')).toBe(EPISODE_SCRIPT_TITLE_FLASH_RUBRIC);
    expect(baseRubricFor('SCRIPT', { key: 'ANTHOLOGY', stories, parts: parts() }, 'presenter-only', 'EPISODE_FRAME')).toBe(EPISODE_SCRIPT_RUBRIC);
    expect(rubricFor('SCRIPT', guide, { key: 'ANTHOLOGY', stories, parts: parts('TITLE_FLASH') }, 'every-scene', { kind: 'EPISODE_FRAME' }).version).toBe('episode-script.4-title-flash+guide.3');
  });

  it("SW-055: a frame written with the episode's one ask to subscribe is judged expecting it (its saved meta, never the channel's profile)", () => {
    const stories = { min: 5, max: 6, minutesEach: { min: 4, max: 7 } };
    const parts = [{ part: 'COLD_OPEN' as const, seconds: { min: 3, max: 5 }, style: 'TITLE_FLASH' as const }, { part: 'INTRO' as const, seconds: { min: 15, max: 25 } }];
    const asked = rubricFor('SCRIPT', guide, { key: 'ANTHOLOGY', stories, parts }, 'every-scene', { kind: 'EPISODE_FRAME', subscribeAsk: true });
    expect(asked.version).toBe('episode-script.4-title-flash+subscribe+guide.3');
    expect(asked.criteria.find((x) => x.id === 'transitions')!.question).toContain("The first transition opens with the episode's one short ask to subscribe, which the channel asks for");
    expect(baseRubricFor('SCRIPT', null, 'every-scene', 'EPISODE_FRAME', false, true).version).toBe('episode-script.3+subscribe');
    // Without it, or at any other gate or kind, nothing changes.
    expect(rubricFor('SCRIPT', guide, { key: 'ANTHOLOGY', stories, parts }, 'every-scene', { kind: 'EPISODE_FRAME', subscribeAsk: false }).version).toBe('episode-script.4-title-flash+guide.3');
    expect(rubricFor('SCRIPT', guide, null, 'every-scene', { kind: 'FILM', subscribeAsk: true })).toEqual(rubricFor('SCRIPT', guide));
    expect(baseRubricFor('VOICE', null, 'every-scene', 'EPISODE_FRAME', false, true)).toBe(BASE_RUBRICS.VOICE);
  });
});

describe('the COMMISSION prompt', () => {
  const rubric = rubricFor('COMMISSION', sayWhatGuide);
  const prompt = commissionPrompt({ label: 'the commission of "The Great Emu War" (research dossier v1)', project: { title: 'The Great Emu War', topic: 'Emus' }, channel: 'Say What?', rubric, hardFailures: SAY_WHAT_COMMISSIONING.hardFailures, digest: '## Dossier summary\nIt happened.' });

  it('lists the criteria by key and the hard failures by number, and never the bars, the bands or a verdict', () => {
    expect(criteriaIn(prompt)).toEqual(SAY_WHAT_COMMISSIONING.criteria.map((c) => c.key));
    expect(prompt).toContain('1. The central claims cannot be supported\n');
    expect(prompt).toContain('6. Rights or policy issues cannot be resolved');
    expect(prompt).toContain('# The story\n## Dossier summary\nIt happened.');
    expect(prompt).not.toMatch(/\bbar\b|8\.5|7\.5|STRONG|REVIEW|\bPASS\b|SEND_BACK|ESCALATE|REJECT/);
    expect(commissionSystemPrompt()).toMatch(/You give no verdict: code decides/);
    // The Judge never sees the creators' self-scores or reasoning (§1.1), so nothing tells it about them.
    expect(commissionSystemPrompt()).not.toMatch(/estimate|pitch writer/);
    expect(COMMISSION_PROMPT_VERSION).toBe('commission.1');
    expect(judgeTask('COMMISSION')).toBe('judge.commission');
  });

  it('for a commissioning with an era policy (ERA-1): one line more, the same evidence for a recent story; without one, as always', () => {
    const era = { mix: 'mixed' as const, recentYears: 50, maxBandShare: 0.6 };
    const before = commissionSystemPrompt();
    expect(commissionSystemPrompt(undefined)).toBe(before);
    expect(commissionSystemPrompt(null)).toBe(before);
    const withEra = commissionSystemPrompt(era);
    expect(withEra.startsWith(`${before}\n`)).toBe(true);
    expect(withEra.slice(before.length + 1)).toBe(
      "The channel tells modern and historic stories alike. Judge a recent story (from the last 50 years) by the same evidence as an old one: named, dated and sourced (court records, official reports, published data, reporting by a named outlet on a stated date). Rumour, social media posts and unattributed reports are not evidence. A story told at the expense of a living private person is not the channel's: name them in the rights screen.",
    );
    expect(commissionPromptVersion(era)).toBe(COMMISSION_ERA_PROMPT_VERSION);
    expect(commissionPromptVersion(undefined)).toBe(COMMISSION_PROMPT_VERSION);
    expect(COMMISSION_ERA_PROMPT_VERSION).toBe('commission.1-era');
  });

  it('history only and modern only: the channel\'s times, a story outside them said in the summary, the same evidence', () => {
    expect(commissionEraLine({ mix: 'historic', recentYears: 50, maxBandShare: 0.6, years: { from: null, to: 1899 } }, 2026)).toMatch(
      /^The channel tells historic stories only, up to 1899: a story from outside those years is not the channel's, so say so in the summary\. Judge a recent story \(from the last 50 years\) by the same evidence as an old one/,
    );
    expect(commissionEraLine({ mix: 'modern', recentYears: 30, maxBandShare: 0.6 }, 2026)).toMatch(/^The channel tells modern stories only, from 1996 to today, very recent ones included: a story from outside those years/);
    expect(commissionEraLine({ mix: 'mixed', recentYears: 50, maxBandShare: 0.6 }, 2026)).toMatch(/^The channel tells modern and historic stories alike\. Judge a recent story/);
  });

  it('says so when the channel lists no hard failures', () => {
    expect(commissionPrompt({ label: 'x', project: { title: 'T', topic: 't' }, channel: null, rubric, hardFailures: [], digest: '' })).toContain('The channel lists none');
  });

  /** The scripted model's answer to the prompt, as the Judge's call validates it (CommissionOutput). */
  async function ask(scripted: ScriptedCommission = {}): Promise<CommissionOutput> {
    const ai = new FakeStudioAI();
    ai.commissions.push(scripted);
    const r = await ai.generateObject({ task: judgeTask('COMMISSION'), system: commissionSystemPrompt(), messages: [{ role: 'user', content: prompt }], schema: CommissionOutput, schemaName: 'CommissionOutput' });
    expect(ai.judgePrompts.COMMISSION).toEqual([prompt]);
    return r.object;
  }

  it('is answered by a scripted model with no verdict, and code decides: a strong story passes', async () => {
    const out = await ask();
    expect(out).not.toHaveProperty('verdict');
    const final = finalizeJudgement(rubric, out, commissionFacts());
    expect(final).toMatchObject({ verdict: 'PASS', score: 9, fixes: [], risks: [], commission: { outcome: 'ACCEPTED', band: 'STRONG' } });
    expect(final.summary).toMatch(/^The dossier supports the story \(test\)\. \[Commissioned: it scored 9\.00 \(strong from 8\.5\) with every criterion at its floor\]$/);
  });

  it('sends a REVIEW story back once with its brief as the fixes, then puts it in reserve (REJECT)', async () => {
    const brief = 'Find the 1932 parliamentary record of the emu campaign. '.repeat(30).trim();
    const answer = await ask({ scores: { evidence: 7 }, moreResearch: brief });
    const back = finalizeJudgement(rubric, answer, commissionFacts());
    expect(back).toMatchObject({ verdict: 'SEND_BACK', commission: { outcome: 'MORE_RESEARCH', brief } });
    // In fix-sized pieces cut between sentences, never inside a word.
    expect(back.fixes.map((f) => f.instruction)).toEqual([brief.slice(0, 26 * 56 - 1), brief.slice(26 * 56)]);
    expect(back.fixes.map((f) => f.instruction).join(' ')).toBe(brief);
    expect(back.fixes.every((f) => f.instruction.length <= 1500 && f.instruction.endsWith('campaign.') && f.target === null)).toBe(true);
    // With no sentence end where it is cut, between words.
    const words = 'archives parliamentary diaries newspapers soldiers emus '.repeat(30).trim();
    const split = finalizeJudgement(rubric, await ask({ scores: { evidence: 7 }, moreResearch: words }), commissionFacts()).fixes.map((f) => f.instruction);
    expect(split).toHaveLength(2);
    expect(split.join(' ')).toBe(words);
    expect(split.flatMap((x) => x.split(' '))).toEqual(words.split(' '));
    const reserve = finalizeJudgement(rubric, answer, commissionFacts({ moreResearchUsed: 1 }));
    expect(reserve).toMatchObject({ verdict: 'REJECT', fixes: [], commission: { outcome: 'RESERVE', band: 'REVIEW' } });
  });

  it('rejects a story with a hard failure or a rights failure whatever it scores, and escalates what needs counsel', async () => {
    const minors = finalizeJudgement(rubric, await ask({ score: 10, rights: { ...CLEAR_RIGHTS, minorsIdentified: true } }), commissionFacts());
    expect(minors).toMatchObject({ verdict: 'REJECT', score: 10, commission: { outcome: 'REJECTED', resolvable: false, rightsFailure: true } });
    const flagged = finalizeJudgement(rubric, await ask({ score: 10, hardFailures: [{ index: 5, evidence: { claimKeys: ['C002'], sourceIds: ['S2'], text: 'The catalogue already tells it this way' } }] }), commissionFacts());
    expect(flagged).toMatchObject({ verdict: 'REJECT', commission: { outcome: 'REJECTED', evidence: { claimKeys: ['C002'], sourceIds: ['A Short History of the Affair'] } } });
    const counsel = finalizeJudgement(rubric, await ask({ rights: { ...CLEAR_RIGHTS, needsCounsel: true } }), commissionFacts());
    expect(counsel).toMatchObject({ verdict: 'ESCALATE', commission: { outcome: null }, risks: [{ flag: 'SENSITIVE_TOPIC', severity: 'HIGH' }] });
  });

  it('escalates a criterion left unscored and a commission with no profile, never deciding without them', async () => {
    expect(finalizeJudgement(rubric, await ask({ scores: { runtime: null } }), commissionFacts())).toMatchObject({ verdict: 'ESCALATE', commission: { outcome: null } });
    expect(finalizeJudgement(rubric, await ask(), commissionFacts({ profile: null, problem: "the episode's settings cannot be read" }))).toMatchObject({ verdict: 'ESCALATE', commission: null, summary: expect.stringMatching(/settings cannot be read/) });
    expect(finalizeJudgement(rubric, await ask(), undefined)).toMatchObject({ verdict: 'ESCALATE', commission: null });
  });
});

describe('REJECT is code’s alone', () => {
  it('is no verdict a model may give: JudgeOutput refuses it and CommissionOutput has no verdict at all', () => {
    expect(MODEL_VERDICTS).not.toContain('REJECT');
    expect(JUDGE_VERDICTS).toContain('REJECT');
    const answer = judgeAnswer(judgePrompt({ gate: 'SCRIPT', label: 'x', project: { title: 'T', topic: 't', targetMinutesMin: 8, targetMinutesMax: 12 }, channel: null, rubric: BASE_RUBRICS.SCRIPT, digest: '' }));
    expect(JudgeOutput.safeParse({ ...answer, verdict: 'REJECT' }).success).toBe(false);
    const commission = commissionAnswer('- curiosity (weight 1): c — q');
    expect(CommissionOutput.safeParse(commission).success).toBe(true);
    expect(CommissionOutput.safeParse({ ...commission, verdict: 'PASS' }).success).toBe(false);
  });

  it('never comes out of another gate, whatever the model answers', () => {
    for (const gate of JUDGE_GATES.filter((g) => g !== 'COMMISSION')) {
      const rubric = BASE_RUBRICS[gate];
      for (const verdict of MODEL_VERDICTS) {
        for (const score of [0, 5, 10]) {
          const out = { verdict, summary: 's', scores: rubric.criteria.map((c) => ({ criterion: c.id, score, reason: 'r' })), fixes: verdict === 'SEND_BACK' ? [{ instruction: 'fix', target: null }] : [], risks: [] };
          expect(finalizeJudgement(rubric, out).verdict).not.toBe('REJECT');
        }
      }
    }
  });

  it('is not decided from a verdict at COMMISSION, nor from a commission answer at another gate: both escalate', () => {
    const rubric = rubricFor('COMMISSION', sayWhatGuide);
    const verdictAtCommission = { verdict: 'PASS' as const, summary: 's', scores: rubric.criteria.map((c) => ({ criterion: c.id, score: 10, reason: 'r' })), fixes: [], risks: [] };
    expect(finalizeJudgement(rubric, verdictAtCommission)).toMatchObject({ verdict: 'ESCALATE', score: null });
    const answer = commissionAnswer(commissionPrompt({ label: 'x', project: { title: 'T', topic: 't' }, channel: null, rubric, hardFailures: [], digest: '' }), { score: 0 });
    expect(finalizeJudgement(BASE_RUBRICS.SCRIPT, answer, commissionFacts())).toMatchObject({ verdict: 'ESCALATE', commission: null });
  });
});

describe('pre-checks of the new gates', () => {
  it('never REJECT: a pre-check gives a verdict the model could, less PASS (the compiler holds it: REJECT is code\'s decision at COMMISSION)', () => {
    // @ts-expect-error REJECT is written only by code's decision at COMMISSION (finalizeJudgement), never by a pre-check.
    const rejected: PrecheckResult['verdict'] = 'REJECT';
    const allowed: PrecheckResult['verdict'][] = MODEL_VERDICTS.filter((v) => v !== 'PASS');
    expect(allowed).toEqual(['SEND_BACK', 'ESCALATE']);
    expect(allowed).not.toContain(rejected);
  });

  it('COMMISSION: none on the content; a commission with nothing to decide on escalates before any model call', () => {
    expect(precheck({ gate: 'COMMISSION', commission: commissionFacts() })).toBeNull();
    expect(precheck({ gate: 'COMMISSION' })).toMatchObject({ verdict: 'ESCALATE' });
    expect(precheck({ gate: 'COMMISSION', commission: commissionFacts({ profile: null, problem: 'channel say-what has no style guide' }) })).toMatchObject({ verdict: 'ESCALATE', summary: 'The commission cannot be decided: channel say-what has no style guide' });
  });

  // Findings as the episode script writer's checks word them (modules/script framePrechecks).
  const at = (section: number, part: string) => `Section ${section} (${part})`;
  const finding = (kind: FrameFinding['kind'], severity: FrameFinding['severity'], section: number, part: string, detail: string, ref: string | null = null): FrameFinding => ({
    kind,
    severity,
    section,
    part,
    ref,
    detail: `${at(section, part)}${ref ? `, block ${ref}` : ''}: ${detail}`,
  });
  const spoiler = finding('SPOILER', 'PROBLEM', 3, 'T1', 'cites S2:C014, the payoff of S2 (told in the last 20% of its narration), before the story plays: tease without giving it away', '3.2');
  const words = finding('WORDS', 'PROBLEM', 3, 'T1', '96 words for a budget of 40–60 (60% over the maximum): cut it to about 50 words');
  const figure = finding('FRAMING_FIGURE', 'PROBLEM', 1, 'COLD_OPEN', 'a FRAMING block says "1892": framing carries no figures, numbers or dates (say it in a DOCUMENTED or UNCERTAIN block that cites its claim, or cut it)', '1.1');
  const unchecked = (section: number, part: string) => finding('UNCHECKED', 'PROBLEM', section, part, 'no fact check that answered has covered it: approval waits until a fact check of this version answers (run a fact check, or make a new version)');
  // The frame report's failing checks for the same problems (modules/script frameReport).
  const check = (id: string, label: string, ...fs: FrameFinding[]) => ({ id, label, detail: fs.map((x) => x.detail).join('; ') });
  const notChecked = 'Not fact-checked: sections 1, 2 unchecked: approval waits until a fact check of this version answers (run a fact check, or make a new version)';

  it("SCRIPT of a frame: its own checks' problems send their sections back first, one fix per section; checks that could not run escalate", () => {
    const facts = { gate: 'SCRIPT' as const, qualityPassed: true, failedChecks: [], rejectedSections: [] };
    expect(precheck({ ...facts, frameFindings: null })).toMatchObject({ verdict: 'ESCALATE', summary: expect.stringMatching(/could not run/) });
    expect(precheck({ ...facts, frameFindings: [] })).toBeNull();
    expect(precheck({ ...facts, frameFindings: [{ ...words, severity: 'WARNING' }] })).toBeNull();
    const back = precheck({ ...facts, rejectedSections: [5], frameFindings: [spoiler, figure, words] })!;
    expect(back.verdict).toBe('SEND_BACK');
    expect(back.fixes).toEqual([
      {
        instruction:
          'Section 3 (T1): block 3.2: cites S2:C014, the payoff of S2 (told in the last 20% of its narration), before the story plays: tease without giving it away; 96 words for a budget of 40–60 (60% over the maximum): cut it to about 50 words',
        target: '3',
      },
      { instruction: 'Section 1 (COLD_OPEN): block 1.1: a FRAMING block says "1892": framing carries no figures, numbers or dates (say it in a DOCUMENTED or UNCERTAIN block that cites its claim, or cut it)', target: '1' },
      { instruction: 'Rewrite section 5: a person rejected it', target: '5' },
    ]);
    expect(sectionsOf(back.fixes)).toEqual([1, 3, 5]);
    // Any other script: exactly as before.
    expect(precheck(facts)).toBeNull();
    expect(precheck({ ...facts, rejectedSections: [2] })).toEqual(precheck({ gate: 'STORY', rejectedSections: [2] }));
  });

  it('SCRIPT of a frame: a problem the frame report also fails on is one fix, not two, and the rest of its quality gate still counts', () => {
    const failing = [check('episode.spoilers', 'Spoilers', spoiler), check('episode.words', 'Word budgets', words), check('episode.framing-figures', 'Figures in framing', figure)];
    const back = precheck({ gate: 'SCRIPT', qualityPassed: false, failedChecks: failing, rejectedSections: [], frameFindings: [spoiler, words, figure] })!;
    expect(back.fixes.map((x) => x.target)).toEqual(['3', '1']);
    expect(back.fixes.map((x) => x.instruction).join('\n')).not.toMatch(/quality gate failed|^Spoilers|^Word budgets|^Figures/m);
    // A failing check the pre-checks do not cover stays a fix of its own.
    const quotes = { id: 'episode.quotes', label: 'Quotations', detail: 'Section 4 (T2), block 4.1: "a quote" is in no claim the block cites' };
    const more = precheck({ gate: 'SCRIPT', qualityPassed: false, failedChecks: [...failing, quotes], rejectedSections: [], frameFindings: [spoiler, words, figure] })!;
    expect(more.fixes.map((x) => [x.target, x.instruction.slice(0, 12)])).toEqual([['3', 'Section 3 (T'], ['1', 'Section 1 (C'], [null, 'Quotations: ']]);
    // A report check whose problem the pre-checks no longer find (the frame was edited since) is not dropped.
    const stale = precheck({ gate: 'SCRIPT', qualityPassed: false, failedChecks: [check('episode.spoilers', 'Spoilers', spoiler)], rejectedSections: [], frameFindings: [] })!;
    expect(stale.fixes).toEqual([{ instruction: `Spoilers: ${spoiler.detail}`, target: null }]);
    // Twelve fixes at most, and each section's problems in one of them: thirteen parts' problems lose only the last.
    const many = Array.from({ length: 13 }, (_, i) => finding('CLAIM_KEY', 'PROBLEM', i + 1, `T${i + 1}`, '"S9:C001" is no story of this episode', `${i + 1}.1`));
    const capped = precheck({ gate: 'SCRIPT', qualityPassed: false, failedChecks: [check('episode.claim-keys', 'Claim keys', ...many)], rejectedSections: [], frameFindings: [...many, ...many.map((x) => ({ ...x, ref: `${x.section}.2`, detail: x.detail.replace('.1:', '.2:') }))] })!;
    expect(capped.fixes.map((x) => x.target)).toEqual(Array.from({ length: 12 }, (_, i) => String(i + 1)));
  });

  it('SCRIPT of a frame: unchecked parts are one fix that asks for a fact check of the version, naming no section to rewrite', () => {
    const coverage = { id: 'episode.fact-checked', label: 'Every part covered by a fact check that answered', detail: notChecked };
    const only = precheck({ gate: 'SCRIPT', qualityPassed: false, failedChecks: [coverage], rejectedSections: [], frameFindings: [unchecked(1, 'COLD_OPEN'), unchecked(2, 'INTRO')] })!;
    expect(only.verdict).toBe('SEND_BACK');
    expect(only.fixes).toEqual([{ instruction: `${FRAME_FACT_CHECK_FIX}: no fact check that answered has covered its parts COLD_OPEN and INTRO; a fact check settles this, not a rewrite`, target: null }]);
    expect(sectionsOf(only.fixes)).toEqual([]);
    expect(only.fixes[0]!.instruction).not.toMatch(/[Ss]ection|^Rewrite/);
    const one = precheck({ gate: 'SCRIPT', qualityPassed: false, failedChecks: [coverage], rejectedSections: [], frameFindings: [unchecked(1, 'COLD_OPEN')] })!;
    expect(one.fixes).toEqual([{ instruction: `${FRAME_FACT_CHECK_FIX}: no fact check that answered has covered its part COLD_OPEN; a fact check settles this, not a rewrite`, target: null }]);
    // The fact check's open critical issues are their own check, and stay a fix beside the fact-check fix.
    const issues = '1.2: The record says it began after a repair (REWRITE)';
    const both = precheck({ gate: 'SCRIPT', qualityPassed: false, failedChecks: [{ id: 'episode.fact-check', label: 'Fact check', detail: issues }, coverage], rejectedSections: [], frameFindings: [unchecked(1, 'COLD_OPEN'), unchecked(2, 'INTRO'), spoiler] })!;
    expect(both.fixes).toEqual([
      { instruction: spoiler.detail.replace('Section 3 (T1), ', 'Section 3 (T1): '), target: '3' },
      { instruction: `${FRAME_FACT_CHECK_FIX}: no fact check that answered has covered its parts COLD_OPEN and INTRO; a fact check settles this, not a rewrite`, target: null },
      { instruction: `Fact check: ${issues}`, target: null },
    ]);
    // A coverage check that fails with no part named (the fact checker did not answer) is the same fix, in the report's
    // words: still a fact check's to settle, and never listed as a quality finding to rewrite for.
    const unavailable = { ...coverage, detail: 'Not fact-checked (Fact check unavailable: timeout): approval waits until a fact check of this version answers (run a fact check, or make a new version)' };
    const silent = precheck({ gate: 'SCRIPT', qualityPassed: false, failedChecks: [unavailable], rejectedSections: [], frameFindings: [] })!;
    expect(silent.verdict).toBe('SEND_BACK');
    expect(silent.fixes).toEqual([{ instruction: `${FRAME_FACT_CHECK_FIX}: ${unavailable.detail}`, target: null }]);
    expect(sectionsOf(silent.fixes)).toEqual([]);
    // A coverage check that passes adds nothing.
    expect(precheck({ gate: 'SCRIPT', qualityPassed: true, failedChecks: [], rejectedSections: [], frameFindings: [] })).toBeNull();
  });
});

describe('a further research round is budget-checked (KI-61)', () => {
  it('is estimated at the constant until a run is measured, then at the last run when it cost more, never below it', () => {
    expect(STEP_ESTIMATES_USD.RESEARCH).toBe(RESEARCH_ESTIMATE_USD);
    expect(RESEARCH_ESTIMATE_USD).toBe(4.5);
    expect(researchEstimateFrom(null, null)).toBe(4.5);
    expect(researchEstimateFrom(3.1, 18.67)).toBe(4.5);
    expect(researchEstimateFrom(7.25, 18.67)).toBe(7.25);
    // The ceiling is soft (checked between phases): a run that passed it is the estimate, not the ceiling.
    expect(researchEstimateFrom(22.4, 18.67)).toBe(22.4);
    expect(researchEstimateFrom(0, 3)).toBe(4.5);
    // Nothing measured: the constant, held to a lower recorded ceiling.
    expect(researchEstimateFrom(null, 3)).toBe(3);
    expect(researchEstimateFrom(null, 18.67)).toBe(4.5);
    expect(researchEstimateFrom(2, 0)).toBe(4.5);
  });

  it('reads the ceiling the run was held to from its dossier stats', () => {
    expect(recordedCeilingUsd({ config: { maxCostUsd: 18.67, minutes: { min: 4, max: 7 } } })).toBe(18.67);
    expect(recordedCeilingUsd({ config: {} })).toBeNull();
    expect(recordedCeilingUsd({})).toBeNull();
    expect(recordedCeilingUsd(null)).toBeNull();
    expect(recordedCeilingUsd({ config: { maxCostUsd: 'forty' } })).toBeNull();
  });

  it('allows one more research round per candidate, as the episode loops bound it', () => {
    expect([0, 1].map((n) => sendBackAllowed('COMMISSION', n))).toEqual([true, false]);
  });
});

describe("a slip in the Judge's answer (KI-998)", () => {
  const answer = (o: Partial<JudgeOutput>) => ({ verdict: 'SEND_BACK', summary: 's', scores: [{ criterion: 'c', score: 6, reason: 'r' }], fixes: [], risks: [], ...o });
  const fixes = Array.from({ length: 13 }, (_, i) => ({ instruction: `Change ${i + 1}`, target: null }));
  const risks = Array.from({ length: 11 }, (_, i) => ({ flag: 'SENSITIVE_TOPIC', severity: i < 10 ? 'LOW' : 'HIGH', detail: `Risk ${i + 1}` })) as JudgeOutput['risks'];

  it('a thirteenth fix is left out, and said so', () => {
    const { parsed, notes } = mendAnswer(JudgeOutput, answer({ fixes }));
    expect(parsed.data!.fixes).toEqual(fixes.slice(0, 12));
    expect(notes).toEqual(['1 list(s) cut to their maximum (fixes: 13 to 12)']);
  });

  it('an eleventh risk is not: it may be the one that stops the work; nor is a mark off the scale read as the best', () => {
    expect(mendAnswer(JudgeOutput, answer({ risks: risks.slice(1) })).parsed.success).toBe(true);
    expect(mendAnswer(JudgeOutput, answer({ risks })).parsed.success).toBe(false);
    expect(mendAnswer(JudgeOutput, answer({ scores: [{ criterion: 'c', score: 11, reason: 'r' }] })).parsed.success).toBe(false);
  });
});
