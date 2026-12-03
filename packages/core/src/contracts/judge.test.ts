import { describe, expect, it } from 'vitest';
import { AskJudgeInput, JUDGE_GATES, JUDGE_GATE_LABELS, JUDGE_VERDICTS, JudgeOutput, MODEL_VERDICTS, Rubric } from './judge.ts';

/** A model's structured answer at a gate, with the verdict under test. */
const answer = (verdict: unknown) => ({ verdict, summary: 'Holds up.', scores: [{ criterion: 'hook', score: 8, reason: 'It lands.' }], fixes: [], risks: [] });

describe('the Judge contract', () => {
  it("scores an anthology episode's gates after the film's, each with its label", () => {
    expect(JUDGE_GATES).toEqual(['RESEARCH', 'STORY_SELECTION', 'STORY', 'SCRIPT', 'VOICE', 'STORYBOARD', 'ANIMATION', 'COMMISSION', 'EPISODE', 'EPISODE_FINAL']);
    expect(Object.keys(JUDGE_GATE_LABELS)).toEqual([...JUDGE_GATES]);
    expect(JUDGE_GATE_LABELS).toMatchObject({ COMMISSION: 'the story commission', EPISODE: 'the running order', EPISODE_FINAL: 'the finished episode' });
    for (const gate of ['COMMISSION', 'EPISODE', 'EPISODE_FINAL'] as const) {
      expect(AskJudgeInput.parse({ gate })).toEqual({ gate });
      const rubric = { gate, version: `${gate.toLowerCase()}.1`, artifact: 'What is judged.', criteria: [{ id: 'fit', label: 'Fit', question: 'Does it fit?', weight: 1, passAt: 6 }], passScore: 7 };
      expect(Rubric.parse(rubric)).toEqual(rubric);
    }
    expect(AskJudgeInput.safeParse({ gate: 'PITCH' }).success).toBe(false);
  });

  it('records REJECT, which no model produces: a model output of REJECT fails to parse', () => {
    expect(MODEL_VERDICTS).toEqual(['PASS', 'SEND_BACK', 'ESCALATE']);
    expect(JUDGE_VERDICTS).toEqual(['PASS', 'SEND_BACK', 'ESCALATE', 'REJECT']);
    for (const verdict of MODEL_VERDICTS) expect(JudgeOutput.parse(answer(verdict)).verdict).toBe(verdict);
    const rejected = JudgeOutput.safeParse(answer('REJECT'));
    expect(rejected.success).toBe(false);
    expect(rejected.error?.issues.map((i) => i.path.join('.'))).toEqual(['verdict']);
    for (const other of ['reject', 'REJECTED', 'FAIL', null]) expect(JudgeOutput.safeParse(answer(other)).success, String(other)).toBe(false);
  });
});
