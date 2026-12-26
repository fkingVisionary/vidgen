import { IDEA_RISKS, type ClaimView, type CoherenceIssue, type DossierView } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import {
  decidedVersion,
  decisionRefused,
  leftToYou,
  openRemarks,
  rejectResearchAsk,
  riskLines,
  unfinishedCases,
} from './research-plan.ts';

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

/** A dossier of these facts about these people, with what the check of them left (all invented, for the test). */
function dossier(facts: string[], people: string[] = [], coherenceIssues: CoherenceIssue[] = []) {
  const claims = facts.map((statement, i) => ({ key: `C00${i + 1}`, statement, verdict: 'ESTABLISHED' }));
  return {
    claims: claims as ClaimView[],
    content: { keyFigures: people.map((name) => ({ name, claimKeys: [] as string[] })) } as DossierView['content'],
    qualityReport: { passed: true, generatedAt: '', checks: [], normalizations: [], coherenceIssues },
  };
}

describe('what the check of the facts left to the owner (KI-995)', () => {
  const left = (o: Partial<CoherenceIssue>): CoherenceIssue => ({
    severity: 'CRITICAL',
    description: 'The summary says he was paid; no fact does',
    claimKeys: [],
    resolution: 'For you to decide',
    ...o,
  });

  it('says critical questions first, with the facts they are about, and leaves out what was put right', () => {
    const d = dossier(['The van was empty.', 'The van was full.'], [], [
      left({ severity: 'MAJOR', description: 'The dates are out of order', resolution: 'Left for human review' }),
      left({ description: 'Two facts contradict each other', claimKeys: ['C001', 'C002'] }),
      left({ severity: 'MAJOR', description: 'Weak source', claimKeys: ['C001'] }),
      left({ severity: 'MINOR', description: 'Wording' }),
      left({ description: 'Put right', resolution: 'Applied: removed C003' }),
    ]);
    expect(openRemarks(d)).toEqual([
      { text: 'Two facts contradict each other', about: ['C001: The van was empty.', 'C002: The van was full.'] },
      { text: 'The dates are out of order', about: [] },
    ]);
    expect(openRemarks({ ...d, qualityReport: null })).toEqual([]);
  });

  it('asks about a critical remark that only marked its facts, at every level', () => {
    // As applyReview words it (modules/research/src/review.ts): where a person decides, and where the Judge does.
    for (const said of ['For you to decide; marked to be checked', 'Applied: flagged for verification']) {
      const asked = (o: Partial<CoherenceIssue>) => {
        const remark = left({ claimKeys: ['C001'], resolution: `${said}: C001 (why)`, ...o });
        return openRemarks(dossier(['He was convicted.'], [], [remark]));
      };
      const text = 'The summary says he was paid; no fact does';
      expect(asked({})).toEqual([{ text, about: ['C001: He was convicted.'] }]);
      expect(asked({ severity: 'MAJOR' })).toEqual([]);
    }
  });

  it('says plainly that the check did not run', () => {
    const description = 'Automated coherence review unavailable: ProviderError HTTP 500';
    const [said] = openRemarks(dossier([], [], [left({ severity: 'MAJOR', description })]));
    expect(said!.text).toMatch(/^The automatic check .* did not run\./);
    expect(said!.text).not.toContain('ProviderError');
  });

  it.each<[string, string[], string[], string[]]>([
    ['an accused man and no outcome', ['Tom Harris was arrested in May 1902.'], ['Tom Harris'], ['Tom Harris']],
    ['in the active voice', ['Police arrested the clerk Tom Harris.'], ['Tom Harris'], ['Tom Harris']],
    ['by his surname, with a title', ['Harris, a clerk, was tried in June.'], ['Mr Tom Harris'], ['Mr Tom Harris']],
    ['a suspect', ['The main suspect, Tom Harris, left the city.'], ['Tom Harris'], ['Tom Harris']],
    [
      'an ending of somebody else',
      ['Tom Harris was charged.', 'Ann Lee was acquitted.'],
      ['Tom Harris', 'Ann Lee'],
      ['Tom Harris'],
    ],
    [
      'a first name two people share',
      ['Tom Harris was charged.', 'Tom Lee sold hats.'],
      ['Tom Harris', 'Tom Lee'],
      ['Tom Harris'],
    ],
    ['the acquittal is there', ['Tom Harris was arrested.', 'A jury acquitted Harris in 1903.'], ['Tom Harris'], []],
    [
      'the charge was dropped',
      ['Tom Harris was charged.', 'The charge against Harris was dropped.'],
      ['Tom Harris'],
      [],
    ],
    ['he was convicted', ['Tom Harris was tried and found guilty.'], ['Tom Harris'], []],
    ['nobody was ever charged', ['Tom Harris was suspected.', 'Nobody was ever charged.'], ['Tom Harris'], []],
    ['he only pleaded', ['Tom Harris was tried and pleaded not guilty.'], ['Tom Harris'], ['Tom Harris']],
    ['a trial he stood', ['Tom Harris stood trial in Paris.'], ['Tom Harris'], ['Tom Harris']],
    ['charged with it', ['Prosecutors charged Tom Harris with theft.'], ['Tom Harris'], ['Tom Harris']],
    ['found not guilty', ['Tom Harris was tried and found not guilty.'], ['Tom Harris'], []],
    ['he died first', ['Tom Harris was arrested and died before his trial.'], ['Tom Harris'], []],
    ['charged for something', ['The bakery charged Tom Harris two pounds.'], ['Tom Harris'], []],
    ['nobody is accused', ['Tom Harris drove the van.', 'He tried to open the door.'], ['Tom Harris'], []],
    ['what he tried himself', ['Tom Harris tried to open the door.'], ['Tom Harris'], []],
    ['the one who arrests', ['Inspector Ann Lee arrested a clerk.'], ['Inspector Ann Lee'], []],
    ['the one he was arrested by', ['A clerk was arrested by Ann Lee.'], ['Ann Lee'], []],
    ['a name with marks in it', ["Ann O'Neil-Smith was arrested."], ["Ann O'Neil-Smith"], ["Ann O'Neil-Smith"]],
    ['two people of one name', ['J. Harris was arrested.'], ['J. Harris', 'T. Harris'], ['J. Harris']],
    ['nobody by name', ['A clerk was arrested.'], [], []],
    // The sentence itself, where no fact says "sentenced" or "convicted".
    [
      'transported for life',
      ['Tom Harris was arrested in 1855.', 'Harris was transported for life.'],
      ['Tom Harris'],
      [],
    ],
    [
      'years of transportation, for two by name',
      ['Tom Harris and Ann Lee were tried.', 'Harris and Lee were each given fourteen years of transportation.'],
      ['Tom Harris', 'Ann Lee'],
      [],
    ],
    [
      'years in prison',
      ['Tom Harris was arrested.', 'Harris got eight years in prison in February 2017.'],
      ['Tom Harris'],
      [],
    ],
    ['hard labour', ['Tom Harris was tried.', 'Harris did two years’ hard labour.'], ['Tom Harris'], []],
    // Told of all of them together, with no names.
    [
      'all three',
      ['Tom Harris and Ann Lee were arrested.', 'All three were found guilty in 2017.'],
      ['Tom Harris', 'Ann Lee'],
      [],
    ],
    [
      'all three, and what one of them got',
      ['Tom Harris and Ann Lee were arrested.', 'All three were found guilty, and Harris got the longest term.'],
      ['Tom Harris', 'Ann Lee'],
      [],
    ],
    ['they', ['Tom Harris was tried.', 'They were acquitted within the hour.'], ['Tom Harris'], []],
    ['the charges', ['Tom Harris was charged with theft.', 'The charges were dropped.'], ['Tom Harris'], []],
    [
      'the case was never solved, for the one who was only suspected',
      ['Tom Harris was suspected.', 'The case was never solved.'],
      ['Tom Harris', 'Ann Lee', 'Jo Kay'],
      [],
    ],
    [
      'both, of the two who were tried',
      ['Tom Harris and Ann Lee were tried.', 'Inspector Jo Kay arrested them.', 'Both were convicted.'],
      ['Tom Harris', 'Ann Lee', 'Inspector Jo Kay'],
      [],
    ],
    [
      'both, of the two who were suspected',
      ['Police suspected Tom Harris.', 'Police suspected Ann Lee.', 'Both were convicted.', 'Jo Kay found the van.'],
      ['Tom Harris', 'Ann Lee', 'Jo Kay'],
      [],
    ],
    [
      'they, with nobody but them suspected',
      ['Police suspected Tom Harris.', 'Police suspected Ann Lee.', 'They were convicted.', 'Jo Kay found the van.'],
      ['Tom Harris', 'Ann Lee', 'Jo Kay'],
      [],
    ],
    // Years with no word of prison, for a person by name.
    ['the court gave him', ['Harris was tried.', 'The court gave Tom Harris eight years.'], ['Tom Harris'], []],
    ['he got', ['Harris was tried.', 'Harris got twenty-two years for the theft.'], ['Tom Harris'], []],
    // A joint ending settles as many people as it can be about, and not the suspect beside them.
    ...['All three were convicted in 2017.', 'The three thieves were found guilty in 2017.']
      .concat('They were sentenced to eight, seven and six years in prison.')
      .map((ending): [string, string[], string[], string[]] => [
        `one who was only suspected, beside: ${ending}`,
        ['Jo Kay, a guard, was suspected of helping.', ending],
        ['Tom Harris', 'Ann Lee', 'Max Orr', 'Jo Kay'],
        ['Jo Kay'],
      ]),
    [
      'one who was only suspected, beside three who were arrested',
      [
        'Tom Harris was arrested.',
        'Ann Lee and Max Orr were arrested in May.',
        'Jo Kay was suspected of helping.',
        'All three were convicted.',
        'They were sentenced in June.',
      ],
      ['Tom Harris', 'Ann Lee', 'Max Orr', 'Jo Kay'],
      ['Jo Kay'],
    ],
    [
      'the same, where the arrest of one of the three is not seen',
      ['Tom Harris was arrested.', 'Ann Lee was arrested.', 'Police suspected Jo Kay.', 'All three were convicted.'],
      ['Tom Harris', 'Ann Lee', 'Max Orr', 'Jo Kay'],
      ['Jo Kay'],
    ],
    [
      'more people arrested than it counts, but for the one whose ending is told',
      ['Tom Harris and Ann Lee were arrested.', 'Jo Kay was arrested.', 'Both were convicted.', 'Lee was jailed.'],
      ['Tom Harris', 'Ann Lee', 'Jo Kay'],
      ['Tom Harris', 'Jo Kay'],
    ],
    // Words of that kind about something else, which still ask.
    [
      'what a gang was not convicted of',
      ['Tom Harris was arrested.', 'The gang was never convicted of the earlier burglaries.'],
      ['Tom Harris'],
      ['Tom Harris'],
    ],
    [
      'an earlier conviction of his own',
      ['Tom Harris was arrested.', 'Harris had been convicted of two earlier burglaries.'],
      ['Tom Harris'],
      ['Tom Harris'],
    ],
    [
      'both, of two who are named',
      ['Jo Kay was charged.', 'Tom Harris and Ann Lee were tried, and both were convicted.'],
      ['Jo Kay', 'Tom Harris', 'Ann Lee'],
      ['Jo Kay'],
    ],
    [
      'others, and the verdict on one by name',
      ['Tom Harris was arrested.', 'They were stopped after Ann Lee was acquitted.'],
      ['Tom Harris', 'Ann Lee'],
      ['Tom Harris'],
    ],
    [
      'other people set free',
      ['Tom Harris was arrested.', 'Both guards were released unhurt.', 'They were released at dawn.'],
      ['Tom Harris'],
      ['Tom Harris'],
    ],
    [
      'the charges against somebody else',
      ['Tom Harris was charged with theft.', 'The charges against the porter were dropped.'],
      ['Tom Harris'],
      ['Tom Harris'],
    ],
    [
      'what he transported',
      ['Tom Harris was arrested.', 'Harris transported the gold.'],
      ['Tom Harris'],
      ['Tom Harris'],
    ],
    [
      'what he may get',
      ['Tom Harris was arrested.', 'Harris faces up to ten years in prison.', 'He could be sent to prison.'],
      ['Tom Harris'],
      ['Tom Harris'],
    ],
    [
      'years of something else',
      ['Tom Harris was arrested.', 'Harris was eight years in office.'],
      ['Tom Harris'],
      ['Tom Harris'],
    ],
  ])('%s', (_, facts, people, unfinished) => {
    expect(unfinishedCases(dossier(facts, people))).toEqual(unfinished);
  });

  it('finds the ending among the facts the research gives to the person, where it says "he"', () => {
    const d = dossier(['Tom Harris was arrested.', 'He was acquitted in 1903.'], ['Tom Harris']);
    expect(unfinishedCases(d)).toEqual(['Tom Harris']);
    d.content.keyFigures[0]!.claimKeys = ['C001', 'C002'];
    expect(unfinishedCases(d)).toEqual([]);
  });

  it('a joint ending the research gives to as many people as it is about is about them alone', () => {
    const people = ['Tom Harris', 'Ann Lee', 'Jo Kay'];
    for (const ending of ['Both were convicted.', 'They were convicted.']) {
      const d = dossier(['Harris and Lee were arrested.', 'Jo Kay was arrested later.', ending], people);
      for (const f of d.content.keyFigures.slice(0, 2)) f.claimKeys = ['C003'];
      expect(unfinishedCases(d)).toEqual(['Jo Kay']);
    }
  });

  it('asks nothing for a myth, and puts the note after the questions', () => {
    const d = dossier(['Tom Harris was arrested.'], ['Tom Harris'], [left({})]);
    expect(leftToYou(d).map((x) => x.text)).toEqual([
      'The summary says he was paid; no fact does',
      'No fact was found that says how the case against Tom Harris ended. It may be told in other words.',
    ]);
    d.claims[0]!.verdict = 'MYTH';
    expect(unfinishedCases(d)).toEqual([]);
  });
});
