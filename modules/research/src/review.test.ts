import type { ClaimVerdict } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import type { DossierDraft, DraftCitation, DraftClaim } from './draft.ts';
import { applyReview, openRemarks, quoteQuestions } from './review.ts';
import { ReviewOutput } from './schemas.ts';

/** KI-995: what the review of a dossier may change, and what becomes of what it left open. Test text throughout. */

const cite = (quote: string, stance: DraftCitation['stance'] = 'SUPPORTS'): DraftCitation => ({
  evidenceId: `S1.E${quote.length}`,
  sourceId: 'src1',
  stance,
  basis: 'FULL_TEXT',
  quote,
  locator: null,
  quoteVerified: true,
});

const claim = (key: string, statement: string, over: Partial<DraftClaim> = {}): DraftClaim => ({
  key, statement, claimType: 'EVENT', category: 'Q1', importance: 'KEY', verdict: 'ESTABLISHED', confidence: 'HIGH',
  popularVersion: null, notes: '', needsVerification: false, citations: [cite('a quotation of the test')], ...over,
});

const draftOf = (claims: DraftClaim[]) => ({ summary: '', claims, content: {} }) as unknown as DossierDraft;

type Issue = ReviewOutput['issues'][number];
/** An answer of the reviewer, through its schema: `fix` as it was written, with or without appliesTo. */
const answer = (o: { severity?: Issue['severity']; claimKeys: string[]; fix: Partial<Issue['fix']> }) =>
  ReviewOutput.parse({
    issues: [
      {
        severity: o.severity ?? 'CRITICAL',
        description: 'They contradict each other',
        claimKeys: o.claimKeys,
        fix: { action: 'NONE', verdict: null, confidence: null, rationale: '', ...o.fix },
      },
    ],
  });

describe('a fix changes the claims it is for (KI-995)', () => {
  // The log proves fourteen days (C015); a later article says eight (C008).
  const two = () =>
    draftOf([claim('C008', 'They were stuck for eight days'), claim('C015', 'They were stuck for fourteen days')]);
  const states = (d: DossierDraft) =>
    d.claims.map((c) => `${c.key} ${c.verdict}${c.needsVerification ? ' to check' : ''}`);
  const both = ['C015', 'C008'];

  it.each<[string, Partial<Issue['fix']>, string[], RegExp]>([
    [
      'the wrong one of two is removed, the proven one stays',
      { action: 'REMOVE_CLAIM', appliesTo: ['C008'] },
      ['C015 ESTABLISHED'],
      /^Applied: removed C008$/,
    ],
    [
      'the wrong one alone gets the new verdict',
      { action: 'SET_VERDICT', verdict: 'UNVERIFIED', appliesTo: ['[c8]'] },
      ['C008 UNVERIFIED', 'C015 ESTABLISHED'],
      /^Applied: verdict of C008 → UNVERIFIED$/,
    ],
    [
      'both, where both are named',
      { action: 'SET_VERDICT', verdict: 'MYTH', appliesTo: both },
      ['C008 MYTH', 'C015 MYTH'],
      /^Applied: verdict → MYTH$/,
    ],
    // Without a word on which one: what makes them less certain goes to both, what changes a fact goes to neither.
    [
      'disputed goes to both',
      { action: 'SET_VERDICT', verdict: 'DISPUTED' },
      ['C008 DISPUTED', 'C015 DISPUTED'],
      /^Applied: verdict → DISPUTED$/,
    ],
    [
      'so does the mark to check them',
      { action: 'SET_NEEDS_VERIFICATION' },
      ['C008 ESTABLISHED to check', 'C015 ESTABLISHED to check'],
      /^Applied: flagged for verification: C008, C015$/,
    ],
    [
      'removing is not guessed',
      { action: 'REMOVE_CLAIM' },
      ['C008 ESTABLISHED to check', 'C015 ESTABLISHED to check'],
      /^Applied: flagged for verification: C008, C015; which/,
    ],
    [
      'nor is another verdict',
      { action: 'SET_VERDICT', verdict: 'UNVERIFIED' },
      ['C008 ESTABLISHED to check', 'C015 ESTABLISHED to check'],
      /^Applied: flagged for verification: C008, C015; which/,
    ],
    [
      'nor where it names a claim the issue is not about',
      { action: 'REMOVE_CLAIM', appliesTo: ['C099'] },
      ['C008 ESTABLISHED to check', 'C015 ESTABLISHED to check'],
      /^Applied: flagged for verification/,
    ],
    [
      'an empty list is no list',
      { action: 'REMOVE_CLAIM', appliesTo: [] },
      ['C008 ESTABLISHED to check', 'C015 ESTABLISHED to check'],
      /^Applied: flagged for verification/,
    ],
  ])('%s', (_name, fix, after, resolution) => {
    const draft = two();
    const [issue] = applyReview(draft, answer({ claimKeys: both, fix }), false);
    expect(states(draft)).toEqual(after);
    expect(issue!.resolution).toMatch(resolution);
  });

  it('changes the one claim an issue is about, as before, however its key is written', () => {
    for (const key of ['C008', '[C008]', 'c8']) {
      const draft = two();
      const removed = answer({ claimKeys: [key], fix: { action: 'REMOVE_CLAIM', rationale: 'no source' } });
      const [issue] = applyReview(draft, removed, false);
      expect(states(draft)).toEqual(['C015 ESTABLISHED']);
      expect(issue).toMatchObject({ claimKeys: ['C008'], resolution: 'Applied: removed C008 (no source)' });
    }
  });

  // The answer has two lists of claims, and a fix may name its claim in the second alone.
  it.each<[string, string[], string[], string[], string[], string]>([
    ['only there', [], ['C008'], ['C015 ESTABLISHED'], ['C008'], 'Applied: removed C008'],
    ['there, and no claim there is', ['C404'], ['c8'], ['C015 ESTABLISHED'], ['C008'], 'Applied: removed C008'],
    ['in neither', [], [], ['C008 ESTABLISHED', 'C015 ESTABLISHED'], [], 'Left for human review'],
    ['there, an unknown one', [], ['C099'], ['C008 ESTABLISHED', 'C015 ESTABLISHED'], [], 'Left for human review'],
  ])('a claim named %s', (_name, claimKeys, appliesTo, after, about, resolution) => {
    const draft = two();
    const [issue] = applyReview(draft, answer({ claimKeys, fix: { action: 'REMOVE_CLAIM', appliesTo } }), false);
    expect(states(draft)).toEqual(after);
    expect(issue).toMatchObject({ claimKeys: about, resolution });
  });

  // Two issues name the same two claims, and the first removes the wrong one: only the right one is left to be hit.
  it.each<[string, { claimKeys?: string[]; fix: Partial<Issue['fix']> }[], string[], RegExp]>([
    [
      'the same removal twice',
      [
        { fix: { action: 'REMOVE_CLAIM', appliesTo: ['C008'] } },
        { fix: { action: 'REMOVE_CLAIM', appliesTo: ['C008'] } },
      ],
      ['C015 ESTABLISHED'],
      /^Applied: C008 was removed already$/,
    ],
    [
      'another verdict for the removed one',
      [
        { fix: { action: 'REMOVE_CLAIM', appliesTo: ['C008'] } },
        { fix: { action: 'SET_VERDICT', verdict: 'MYTH', appliesTo: ['C008'], rationale: 'C008 is only in a novel' } },
      ],
      ['C015 ESTABLISHED'],
      /^Applied: C008 was removed already$/,
    ],
    [
      'a second removal that does not say which one',
      [{ fix: { action: 'REMOVE_CLAIM', appliesTo: ['C008'] } }, { fix: { action: 'REMOVE_CLAIM' } }],
      ['C015 ESTABLISHED to check'],
      /^For you to decide; marked to be checked: C015; which of them to change was not said \(remove\)$/,
    ],
    [
      'a fix for a claim the issue does not name',
      [{ claimKeys: ['C015'], fix: { action: 'REMOVE_CLAIM', appliesTo: ['C008'] } }],
      ['C008 ESTABLISHED to check', 'C015 ESTABLISHED to check'],
      /^For you to decide; marked to be checked: C008, C015; its fix \(remove\) was for C008$/,
    ],
    [
      'a fix for a claim there is not',
      [{ claimKeys: ['C015'], fix: { action: 'SET_VERDICT', verdict: 'MYTH', appliesTo: ['C099'] } }],
      ['C008 ESTABLISHED', 'C015 ESTABLISHED to check'],
      /^For you to decide; marked to be checked: C015; its fix \(verdict MYTH\) was for C099$/,
    ],
    [
      'an issue about one claim that is here and one that never was',
      [{ claimKeys: ['C015', 'C404'], fix: { action: 'REMOVE_CLAIM' } }],
      ['C008 ESTABLISHED', 'C015 ESTABLISHED to check'],
      /^For you to decide; marked to be checked: C015; which/,
    ],
    // Honest ones, which still do what they say.
    [
      'the one that is left, where the second fix names it too',
      [
        { fix: { action: 'REMOVE_CLAIM', appliesTo: ['C008'] } },
        { fix: { action: 'SET_VERDICT', verdict: 'PROBABLE', appliesTo: both } },
      ],
      ['C015 PROBABLE'],
      /^Applied: verdict → PROBABLE$/,
    ],
    [
      'an empty text in the list is no name',
      [{ claimKeys: ['C008'], fix: { action: 'REMOVE_CLAIM', appliesTo: [''] } }],
      ['C015 ESTABLISHED'],
      /^Applied: removed C008$/,
    ],
  ])('never lands on another claim in its place: %s', (_name, asked, after, resolution) => {
    const draft = two();
    const answered = asked.flatMap((x) => answer({ claimKeys: both, ...x }).issues);
    const issues = applyReview(draft, { issues: answered }, true);
    expect(states(draft)).toEqual(after);
    expect(issues.at(-1)!.resolution).toMatch(resolution);
    // Nothing of a fix that was not applied is left in the notes of a claim it was not for.
    const changed = /^Applied: verdict/.test(issues.at(-1)!.resolution);
    if (!changed) expect(draft.claims.map((c) => c.notes).join('')).toBe('');
  });

  it('leaves an issue open that asks for nothing, also where the claim it speaks of was removed', () => {
    const draft = two();
    const removed = answer({ claimKeys: both, fix: { action: 'REMOVE_CLAIM', appliesTo: ['C008'] } });
    const none = answer({ claimKeys: both, fix: { action: 'NONE', appliesTo: ['C008'] } });
    const issues = applyReview(draft, { issues: [...removed.issues, ...none.issues] }, true);
    expect(issues.at(-1)!.resolution).toBe('For you to decide');
    expect(states(draft)).toEqual(['C015 ESTABLISHED']);
  });

  it('is settled where an earlier fix removed all it was about', () => {
    const draft = two();
    const remove = answer({ claimKeys: ['C008'], fix: { action: 'REMOVE_CLAIM' } });
    const again = answer({ claimKeys: ['C008'], fix: { action: 'NONE' } });
    const issues = applyReview(draft, { issues: [...remove.issues, ...again.issues] }, false);
    expect(issues.map((i) => i.resolution)).toEqual(['Applied: removed C008', 'Applied: C008 was removed already']);
  });
});

describe("the reviewer's reason goes into the claim's notes (KI-995)", () => {
  const against = [cite('for it'), cite('against it', 'CONTRADICTS')];
  it.each<[string, Partial<DraftClaim>, ClaimVerdict, string, string]>([
    ['with none before it', {}, 'DISPUTED', 'The log  says\nfourteen days.', 'Reviewer: The log says fourteen days.'],
    [
      'after what is there',
      { notes: 'Two books.' },
      'UNVERIFIED',
      'Both copy one letter',
      'Two books. Reviewer: Both copy one letter',
    ],
    ['no reason, nothing against it', {}, 'DISPUTED', ' ', 'Marked as disputed in review'],
    // Left empty here: normalizeDraft names the source against it.
    ['no reason, a source against it', { citations: against }, 'DISPUTED', '', ''],
    ['no reason, another verdict', {}, 'PROBABLE', '', ''],
  ])('%s', (_name, over, verdict, rationale, notes) => {
    const draft = draftOf([claim('C001', 'A claim', over)]);
    applyReview(draft, answer({ claimKeys: ['C001'], fix: { action: 'SET_VERDICT', verdict, rationale } }), false);
    expect(draft.claims[0]).toMatchObject({ verdict, notes });
  });

  it('also where the claim is only marked to be checked: no later prompt shows the mark', () => {
    const draft = draftOf([claim('C001', 'He was convicted'), claim('C002', 'He was paid')]);
    const fix = { action: 'SET_NEEDS_VERIFICATION', rationale: 'the record says acquitted' } as const;
    applyReview(draft, answer({ severity: 'MAJOR', claimKeys: ['C001'], fix }), true);
    const reason = 'Reviewer: the record says acquitted';
    expect(draft.claims.map((c) => [c.notes, c.needsVerification])).toEqual([[reason, true], ['', false]]);
  });
});

describe('what the review leaves open (KI-995)', () => {
  const issues = (personReviews: boolean, o: Parameters<typeof answer>[0]) => {
    const draft = draftOf([claim('C001', 'A claim')]);
    const open = applyReview(draft, answer(o), personReviews);
    return { said: open[0]!.resolution, carried: openRemarks(draft, open) };
  };

  it('is said to be for the person who decides, where there is one', () => {
    const none = { claimKeys: ['C001'], fix: {} };
    expect(issues(true, none).said).toBe('For you to decide');
    expect(issues(false, none).said).toBe('Left for human review');
    expect(issues(true, { ...none, severity: 'MINOR' }).said).toBe('Left for human review');
  });

  it("goes on as an open question of the dossier, for the story's writer reads that and not the report", () => {
    const summary = issues(true, { severity: 'MAJOR', claimKeys: [], fix: {} });
    const question = 'They contradict each other';
    expect(summary.carried).toEqual([expect.objectContaining({ question, claimKeys: [] })]);
    const unknown = issues(true, { claimKeys: ['C001', 'C404'], fix: {} });
    expect(unknown.carried).toEqual([expect.objectContaining({ claimKeys: ['C001'] })]);
    // Settled, small, or carried by the claim it is about.
    expect(issues(true, { claimKeys: ['C001'], fix: { action: 'REMOVE_CLAIM' } }).carried).toEqual([]);
    const lowered = { action: 'SET_VERDICT', verdict: 'PROBABLE' } as const;
    expect(issues(true, { claimKeys: ['C001'], fix: lowered }).carried).toEqual([]);
    expect(issues(true, { severity: 'MINOR', claimKeys: [], fix: {} }).carried).toEqual([]);
    expect(issues(true, { severity: 'MAJOR', claimKeys: ['C001'], fix: {} }).carried).toEqual([]);
  });
});

describe('a critical remark that only marked its claims is not settled (KI-995)', () => {
  /** The review of a good research with two facts, one of them false, at L0 (a person decides) or above it. */
  const reviewed = (personReviews: boolean, severity: Issue['severity'], fix: Partial<Issue['fix']>) => {
    const draft = draftOf([claim('C008', 'He was convicted of the theft'), claim('C015', 'The jury acquitted him')]);
    const claimKeys = fix.action === 'REMOVE_CLAIM' ? ['C008', 'C015'] : ['C008'];
    const issues = applyReview(draft, answer({ severity, claimKeys, fix }), personReviews);
    const verdicts = draft.claims.map((c) => c.verdict);
    return { issue: issues[0]!, verdicts, carried: openRemarks(draft, issues), claimKeys };
  };
  it.each<[string, Partial<Issue['fix']>, string]>([
    ['the cautious fix', { action: 'SET_NEEDS_VERIFICATION', appliesTo: ['C008'] }, 'C008'],
    [
      'a removal that does not say which claim',
      { action: 'REMOVE_CLAIM' },
      'C008, C015; which of them to change was not said (remove)',
    ],
    [
      'a removal of another claim than its own',
      { action: 'SET_VERDICT', verdict: 'MYTH', appliesTo: ['C015'] },
      'C008, C015; its fix (verdict MYTH) was for C015',
    ],
  ])('%s', (_name, fix, what) => {
    const asked = reviewed(true, 'CRITICAL', fix);
    expect(asked.verdicts).toEqual(['ESTABLISHED', 'ESTABLISHED']);
    // At L0 it is a question to the owner. Above it the gate lets it pass, as before (quality.ts reads "Applied").
    expect(asked.issue.resolution).toBe(`For you to decide; marked to be checked: ${what}`);
    const above = reviewed(false, 'CRITICAL', fix);
    expect(above.issue.resolution).toBe(`Applied: flagged for verification: ${what}`);
    // The story's writer is told at both.
    for (const { carried, claimKeys } of [asked, above]) {
      expect(carried).toEqual([expect.objectContaining({ question: 'They contradict each other', claimKeys })]);
    }
    // One that is not critical is what it was: on its claim.
    const major = reviewed(true, 'MAJOR', fix);
    expect(major.issue.resolution).toBe(`Applied: flagged for verification: ${what}`);
    expect(major.carried).toEqual([]);
  });
});

describe('a claim that says more than its quotations do is asked about by name (KI-995)', () => {
  it.each<[string, string, string[], string | null]>([
    [
      'an acquittal made a conviction',
      'The clerk was convicted of the theft in 1857',
      ['The jury acquitted the clerk on every count'],
      'acquitted',
    ],
    ['found not guilty', 'The clerk was guilty', ['He was found not guilty'], 'not guilty'],
    ['a suspicion made a fact', 'He killed the guard', ['Detectives suspected him from the start'], 'suspected'],
    [
      'one quotation of two is enough, when neither says so',
      'She stole the letters',
      ['The letters were gone by morning', 'She was accused by the director'],
      'accused',
    ],
    // The crime is named in the quotation all the same: only to deny it, to suspect it or to take it back.
    [
      'acquitted of the crime by its name',
      'He was convicted of the murder',
      ['The jury acquitted him of the murder'],
      'acquitted',
    ],
    ['acquitted of theft', 'The clerk was convicted of the theft', ['The clerk was acquitted of theft'], 'acquitted'],
    ['accused of stealing', 'He stole the gold', ['He was accused of stealing the gold'], 'accused'],
    ['suspected of killing', 'He killed the guard', ['He was suspected of killing the guard'], 'suspected'],
    ['overturned later', 'He was convicted', ['His conviction was overturned on appeal'], 'overturned'],
    [
      'overturned, the other way round',
      'He was convicted',
      ['Three judges quashed his conviction for murder'],
      'quashed',
    ],
    ['not guilty of it', 'He was guilty', ['The jury found him not guilty of the murder'], 'not guilty'],
    ['two crimes', 'He killed the guard', ['She was cleared of theft and murder'], 'cleared'],
    ['told as alleged', 'He stole the letters', ['Police alleged that he was the thief'], 'alleged'],
    ['allegedly', 'He stole the letters', ['He allegedly stole them at night'], 'allegedly'],
    ['only charged', 'He killed the guard', ['He was charged with the murder in May'], 'charged with'],
    // Honest lines, which ask nothing.
    [
      'accused of it, then convicted of it',
      'The clerk was convicted of the theft',
      ['The clerk accused of the theft was convicted in June'],
      null,
    ],
    ['the accused owned up', 'He stole the gold', ['The accused pleaded guilty to the theft'], null],
    ['suspected and then found out', 'She stole them', ['She was suspected of the theft, and she stole again'], null],
    [
      'convicted, whatever came later',
      'He was convicted in 1857',
      ['He was convicted in 1857, but the conviction was quashed'],
      null,
    ],
    [
      'the claim says itself that he was only charged',
      'He was charged with having killed the guard',
      ['He was charged with the murder'],
      null,
    ],
    [
      'the quotation says it in another form',
      'She stole the letters',
      ['She was accused, and later admitted the theft'],
      null,
    ],
    [
      'a second source says it',
      'The clerk was convicted',
      ['A first jury acquitted the clerk', 'The second trial convicted him'],
      null,
    ],
    ['a paraphrase', 'The clerk was convicted', ['The judge sent him to the colonies for fourteen years'], null],
    ['another language', 'He was convicted', ['Il a été condamné à huit ans de prison'], null],
    [
      'the claim is careful itself',
      'He was accused of having killed the guard',
      ['Detectives suspected him from the start'],
      null,
    ],
    ['the claim says it was not so', 'Nobody was ever convicted', ['Several men were suspected'], null],
    ['nothing of the kind', 'The train left at half past eight', ['Everybody on it was suspected'], null],
  ])('%s', (_name, statement, quotes, word) => {
    const context = cite('The court acquitted a man', 'CONTEXT');
    const c = claim('C008', statement, { citations: [...quotes.map((q) => cite(q)), context] });
    expect(quoteQuestions([c])).toEqual(word ? [`C008: the quotation says "${word}"; is the claim right?`] : []);
  });
});
