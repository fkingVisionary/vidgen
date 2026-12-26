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
      /^Applied: flagged for verification$/,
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
    expect(issues(true, { claimKeys: ['C001'], fix: { action: 'SET_NEEDS_VERIFICATION' } }).carried).toEqual([]);
    expect(issues(true, { severity: 'MINOR', claimKeys: [], fix: {} }).carried).toEqual([]);
    expect(issues(true, { severity: 'MAJOR', claimKeys: ['C001'], fix: {} }).carried).toEqual([]);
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
    // Honest lines, which ask nothing.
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
