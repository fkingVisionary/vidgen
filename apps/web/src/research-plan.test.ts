import { IDEA_RISKS } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { decidedVersion, decisionRefused, rejectResearchAsk, riskLines } from './research-plan.ts';

describe('the question before research is rejected (KI-971)', () => {
  it.each([
    [
      'with notes',
      { noted: true, practice: false, lastUsd: 4.7 },
      'Reject this and do the research again? It will look for what your notes ask. It costs about $1.50 to $5.',
    ],
    [
      // The newest three notes are sent, whichever button took them (reviewerNotes in modules/research), and the page
      // does not know them: a note sent with Flag has just emptied the box.
      'with an empty box',
      { noted: false, practice: false, lastUsd: 4.7 },
      'Reject this and do the research again? The notes box is empty. It will look for the same things ' +
        'again, with your last three notes on this research, if you wrote any. It costs about $1.50 to $5.',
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

describe('the version of the research a decision is about (KI-971)', () => {
  it('is the one the page shows while it waits for a decision, and none otherwise', () => {
    expect(decidedVersion({ id: 'd-1', status: 'IN_REVIEW' })).toBe('d-1');
    // A film taken back to the gate: its newest version is decided on already, and the server has none to compare with.
    for (const status of ['DRAFT', 'APPROVED', 'REJECTED', 'SUPERSEDED'] as const)
      expect(decidedVersion({ id: 'd-1', status })).toBeUndefined();
    expect(decidedVersion(null)).toBeUndefined();
  });

  it('is said without its id when the server refuses it; any other refusal is said as it was', () => {
    // As recordApproval words it (packages/pipeline/src/project-service.ts), with and without a version under review.
    for (const now of [' (0a1b2c3d-0000-4000-8000-000000000002)', '']) {
      const words = decisionRefused(
        'RESEARCH: the version you looked at (0a1b2c3d-0000-4000-8000-000000000001) is not the one under review' +
          `${now}: reload and review it`,
      );
      expect(words).toMatch(/^Nothing was decided: /);
      expect(words).not.toMatch(/0a1b2c3d|RESEARCH/);
    }
    expect(decisionRefused('The service is busy')).toBe('The service is busy');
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
