import { describe, expect, it } from 'vitest';
import { planUserPrompt, reviewerBlock, reviewerNotes, synthesisUserPrompt, triageUserPrompt } from './prompts.ts';

/** KI-971: what a person writes when rejecting research reaches the next research of the project, as a request. */
describe("the reviewer's notes in the research prompts (KI-971)", () => {
  const by = (decidedBy: string | null, notes: string | null) => ({ decidedBy, notes });

  it('are the words of people, newest first, one line each, without repeats or empty notes', () => {
    expect(
      reviewerNotes([
        by('dashboard', 'Who paid for the rats?\n\nAnd how much?'),
        by('dashboard', '  '),
        by('ops@example.org', null),
        by(null, 'More on the prices'),
        by('dashboard', 'More on  the prices'),
      ]),
    ).toEqual(['Who paid for the rats? And how much?', 'More on the prices']);
    expect(reviewerNotes([])).toEqual([]);
  });

  it("are never the studio's own words: the Judge's brief is in the project's editorial brief already", () => {
    expect(
      reviewerNotes([
        by('judge', 'Judge (commission-1): more research — sources'),
        by('autopilot', 'a'),
        by('director', 'b'),
        by('dashboard', 'Find the court file'),
      ]),
    ).toEqual(['Find the court file']);
  });

  it('are the newest few, each cut to a length', () => {
    const notes = reviewerNotes([1, 2, 3, 4, 5].map((n) => by('dashboard', `${n} ${'x'.repeat(5_000)}`)));
    expect(notes.map((n) => n[0])).toEqual(['1', '2', '3']);
    expect(notes.every((n) => n.length === 2_000)).toBe(true);
  });

  it('stand in one block of the plan, the triage and the synthesis, said to be a request and no evidence', () => {
    const asked = ['Who paid for the rats?', 'More on the prices'];
    const block = reviewerBlock(asked);
    expect(block).toContain(
      '\nWhat the reviewer asked for (newest first):\n- Who paid for the rats?\n- More on the prices\n',
    );
    expect(block).toContain('They are a request, not evidence');
    const plan = {
      title: 'T',
      topic: 'TOPIC',
      description: null,
      brief: ['BRIEF'],
      focusAreas: ['F'],
      maxQuestions: 5,
    };
    const triage = { questions: [{ id: 'Q1', question: 'Q?' }], candidates: 'CANDIDATES', maxSelect: 5 };
    const synthesis = { title: 'T', topic: 'TOPIC', questions: 'QUESTIONS', sources: 'SOURCES', evidence: 'EVIDENCE' };
    for (const [withNotes, without] of [
      [planUserPrompt({ ...plan, asked }), planUserPrompt(plan)],
      [triageUserPrompt({ ...triage, asked }), triageUserPrompt(triage)],
      [synthesisUserPrompt({ ...synthesis, asked }), synthesisUserPrompt(synthesis)],
    ] as const) {
      expect(withNotes.split(block)).toHaveLength(2);
      // The block is all that differs: a prompt without notes is what it always was (prompts-frozen.test.ts).
      expect(withNotes.replace(block, '')).toBe(without);
      expect(without).not.toContain('reviewer');
    }
    expect(planUserPrompt({ ...plan, asked: [] })).toBe(planUserPrompt(plan));
  });
});
