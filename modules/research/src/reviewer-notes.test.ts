import { ApprovalInput } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import {
  planUserPrompt,
  readUserPrompt,
  reviewerBlock,
  reviewerNotes,
  shortBlock,
  synthesisUserPrompt,
  triageUserPrompt,
} from './prompts.ts';

/** KI-971: what a person writes when deciding on research reaches the next research of the project, as a request. */
describe("the reviewer's notes in the research prompts (KI-971)", () => {
  const by = (decidedBy: string | null, notes: string | null) => ({ decidedBy, notes });
  const decision = { gate: 'RESEARCH', decision: 'REJECTED' };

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

  it('are the newest few, each as long as the notes box takes: what a person wrote is not cut without a word', () => {
    const written = [1, 2, 3, 4, 5].map((n) => `${n} ${'x'.repeat(4_998)}`);
    for (const notes of written) expect(ApprovalInput.safeParse({ ...decision, notes }).success).toBe(true);
    expect(ApprovalInput.safeParse({ ...decision, notes: `${written[0]}x` }).success).toBe(false);
    // Three, as the question before Reject says (rejectResearchAsk, apps/web/src/research-plan.ts).
    expect(reviewerNotes(written.map((notes) => by('dashboard', notes)))).toEqual(written.slice(0, 3));
  });

  it('stand in one block of the plan, the triage and the synthesis, said to be a request and no evidence', () => {
    const asked = ['Who paid for the rats?', 'More on the prices'];
    const block = reviewerBlock(asked);
    expect(block).toContain(
      '\nWhat the reviewer asked for (newest first):\n- Who paid for the rats?\n- More on the prices\n',
    );
    // A note may have come with any decision, not only with a rejection.
    expect(block).toContain('A person who read earlier research on this topic wrote these words.');
    expect(block).not.toContain('reject');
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

/** KI-995: a line of a request that only some requests carry: every other one is byte for byte what it was. */
describe('lines only some research requests carry (KI-995)', () => {
  it('the writer of a write-up made again is told what fell short, and that a claim still needs its evidence', () => {
    const p = { title: 'T', topic: 'TOPIC', questions: 'QUESTIONS', sources: 'SOURCES', evidence: 'EVIDENCE' };
    const short = ['it rests on 4 sources, and it needs 5', 'a disputed fact has no explanation'];
    const block = shortBlock(short);
    expect(block).toContain(`An earlier write-up of this evidence fell short: ${short.join('; ')}.`);
    expect(block).toContain('never claim what it does not');
    expect(synthesisUserPrompt({ ...p, short }).replace(block, '')).toBe(synthesisUserPrompt(p));
    expect(synthesisUserPrompt({ ...p, short: [] })).toBe(synthesisUserPrompt(p));
  });

  it('the reader of a page written without spaces is asked for longer quotes', () => {
    const page = (text: string) =>
      readUserPrompt({ key: 'S1', url: 'URL', title: 'T', domain: 'D', hint: 'BOOK', text, truncated: false });
    const line = 'let each quote run to at least two whole sentences';
    expect(page('車体の下から白煙が上がった。')).toContain(line);
    expect(page('White smoke rose from under the car.')).not.toContain(line);
  });
});
