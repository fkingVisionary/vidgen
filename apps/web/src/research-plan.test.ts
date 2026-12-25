import { IDEA_RISKS } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { rejectResearchAsk, riskLines } from './research-plan.ts';

describe('the question before research is rejected (KI-971)', () => {
  it.each([
    [
      'with notes',
      { noted: true, practice: false, lastUsd: 4.7 },
      'Reject this and do the research again? It will look for what your notes ask. It costs about $1.50 to $5.',
    ],
    [
      // An earlier rejection's notes are sent again (reviewerNotes in modules/research), and the page does not know them.
      'without new notes',
      { noted: false, practice: false, lastUsd: 4.7 },
      'Reject this and do the research again? You wrote no new notes. It will look for the same things ' +
        'again, with your earlier notes if you gave any. It costs about $1.50 to $5.',
    ],
    [
      'no cost known',
      { noted: true, practice: false, lastUsd: 0 },
      'Reject this and do the research again? It will look for what your notes ask. ' +
        'It costs about $1.50 to $5 for a short story, more for a long film.',
    ],
    [
      'a film that cost more',
      { noted: true, practice: false, lastUsd: 7.2 },
      'Reject this and do the research again? It will look for what your notes ask. It costs about $1.50 to $8.',
    ],
    [
      'a practice run',
      { noted: true, practice: true, lastUsd: 0 },
      'Reject this and do the research again? It will look for what your notes ask. ' +
        'This is a practice run, so it costs nothing.',
    ],
  ])('%s', (_name, o, words) => {
    expect(rejectResearchAsk(o)).toBe(words);
  });
});

describe('what the pitch warned of (KI-971)', () => {
  it('says every kind of warning in plain words, with what the pitch said of it', () => {
    const lines = riskLines(IDEA_RISKS.map((kind) => ({ kind, detail: `why ${kind}` })));
    expect(lines).toHaveLength(IDEA_RISKS.length);
    expect(new Set(lines.map((l) => l.label)).size).toBe(IDEA_RISKS.length);
    for (const [i, l] of lines.entries()) {
      expect(l.label).toMatch(/^[A-Z][a-z ]+$/);
      expect(l.detail).toBe(`why ${IDEA_RISKS[i]}`);
    }
  });

  it('has nothing to say without warnings, or where the project is no episode’s story', () => {
    expect(riskLines([])).toEqual([]);
    expect(riskLines(undefined)).toEqual([]);
  });
});
