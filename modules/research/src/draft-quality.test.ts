import type { ClaimVerdict, ResearchDossierContent, SourceType } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { DEFAULT_RESEARCH_CONFIG } from './config.ts';
import {
  buildDraft,
  idsIn,
  normalizeDraft,
  restsOnMyths,
  type DossierDraft,
  type DraftCitation,
  type DraftClaim,
  type DraftSource,
  type EvidenceRecord,
} from './draft.ts';
import { computeQualityReport } from './quality.ts';
import type { SynthesisOutput } from './schemas.ts';

const TYPES: SourceType[] = ['PRIMARY', 'ACADEMIC', 'BOOK', 'ARCHIVE', 'REPUTABLE_SECONDARY', 'GENERAL_REFERENCE', 'GENERAL_WEB'];

/** 14 retrieved sources across all seven types and 14 domains, plus one duplicate. */
function makeSources(): Map<string, DraftSource> {
  const m = new Map<string, DraftSource>();
  for (let i = 1; i <= 14; i++) {
    m.set(`src${i}`, { id: `src${i}`, key: `S${i}`, url: `https://site${i}.org/page`, domain: `site${i}.org`, sourceType: TYPES[(i - 1) % TYPES.length]!, retrieved: true, duplicateOfId: null });
  }
  m.set('dup', { id: 'dup', key: 'S99', url: 'https://mirror.org/page', domain: 'mirror.org', sourceType: 'GENERAL_WEB', retrieved: true, duplicateOfId: 'src2' });
  m.set('gone', { id: 'gone', key: 'S98', url: 'https://gone.org/x', domain: 'gone.org', sourceType: 'ACADEMIC', retrieved: false, duplicateOfId: null });
  return m;
}

const cite = (sourceId: string, stance: DraftCitation['stance'] = 'SUPPORTS', evidenceId = `${sourceId}.E${Math.random().toString(36).slice(2, 7)}`): DraftCitation => ({
  evidenceId, sourceId, stance, basis: 'FULL_TEXT', quote: 'a verified quote of sufficient length', locator: null, quoteVerified: true,
});

const claim = (key: string, verdict: ClaimVerdict, citations: DraftCitation[], over: Partial<DraftClaim> = {}): DraftClaim => ({
  key, statement: `Statement ${key}`, claimType: 'EVENT', category: 'Q1', importance: 'SUPPORTING', verdict, confidence: 'MEDIUM',
  popularVersion: null, notes: 'notes', needsVerification: false, citations, ...over,
});

const emptyContent = (): ResearchDossierContent => ({
  questions: [{ id: 'Q1', category: 'chronology', question: 'When?', rationale: null, queries: ['q'], answerSummary: null, confidence: null }],
  timeline: [], keyFigures: [], priceEvidence: [], myths: [], interpretations: [],
  bubbleAssessment: { summary: 's', argumentsFor: [], argumentsAgainst: [], claimKeys: [] },
  narrativeHistory: { summary: 's', milestones: [], claimKeys: [] },
  openQuestions: [], missingEvidence: [],
});

/** A dossier that satisfies every default threshold. */
function goodDraft(): DossierDraft {
  const claims: DraftClaim[] = [];
  for (let i = 1; i <= 26; i++) {
    const a = `src${((i - 1) % 14) + 1}`;
    const b = `src${(i % 14) + 1}`;
    claims.push(claim(`C${String(i).padStart(3, '0')}`, 'ESTABLISHED', [cite(a), cite(b)], { importance: i <= 10 ? 'KEY' : 'SUPPORTING' }));
  }
  claims.push(claim('C027', 'MYTH', [cite('src7'), cite('src2', 'CONTRADICTS')], { popularVersion: 'Everyone was ruined' }));
  claims.push(claim('C028', 'UNVERIFIED', [], { needsVerification: true }));
  claims.push(claim('C029', 'DISPUTED', [cite('src2'), cite('src3', 'CONTRADICTS')], { needsVerification: true }));
  return { summary: 'summary', claims, content: { ...emptyContent(), timeline: [{ date: '1637', event: 'Collapse', approximate: false, claimKeys: ['C001'] }] } };
}

const report = (draft: DossierDraft, sources = makeSources(), extra: Partial<Parameters<typeof computeQualityReport>[0]> = {}) =>
  computeQualityReport({ draft, sources, thresholds: DEFAULT_RESEARCH_CONFIG.gate, normalizations: [], coherenceIssues: [], duplicatesDetected: 1, ...extra });
const status = (r: ReturnType<typeof report>, id: string) => r.checks.find((c) => c.id === id)?.status;

describe('buildDraft', () => {
  it('resolves evidence IDs into citations and reports unknown IDs', () => {
    const evidence = new Map<string, EvidenceRecord>([
      ['S1.E1', { id: 'S1.E1', sourceId: 'src1', focusAreas: ['F1'], statement: 's', quote: 'quote one is long enough', locator: 'p. 3', kind: 'FACT', attribution: 'author', verified: true }],
    ]);
    const synthesis = {
      summary: 'x',
      questionAnswers: [{ questionId: 'Q1', answerSummary: 'In 1637', confidence: 'HIGH' }],
      claims: [
        { key: 'C001', statement: 's', claimType: 'DATE', questionId: 'Q1', importance: 'KEY', verdict: 'ESTABLISHED', confidence: 'HIGH', popularVersion: '  ', notes: '', needsVerification: false, supportingEvidence: ['S1.E1', 'S9.E9', 'S1.E1'], contradictingEvidence: [], contextEvidence: [] },
        { key: 'C002', statement: 's', claimType: 'DATE', questionId: 'Q1', importance: 'KEY', verdict: 'DISPUTED', confidence: 'LOW', popularVersion: null, notes: '', needsVerification: true, supportingEvidence: ['S1.E1'], contradictingEvidence: ['S1.E1'], contextEvidence: [] },
      ],
      ...(({ questions: _q, ...rest }) => rest)(emptyContent()),
    } as SynthesisOutput;
    const { draft, notes } = buildDraft(synthesis, evidence, [{ id: 'Q1', category: 'chronology', question: 'When?', rationale: 'r', queries: ['q'] }]);
    expect(draft.claims[0]!.citations).toEqual([{ evidenceId: 'S1.E1', sourceId: 'src1', stance: 'SUPPORTS', basis: 'FULL_TEXT', quote: 'quote one is long enough', locator: 'p. 3', quoteVerified: true }]);
    expect(draft.claims[0]!.popularVersion).toBeNull();
    // Repeating an ID in the same role is silently de-duplicated; using it for both sides is reported.
    expect(notes).toEqual(['C001: dropped citation to unknown evidence ID "S9.E9"', 'C002: evidence S1.E1 cited both as CONTRADICTS and SUPPORTS; kept CONTRADICTS']);
    expect(draft.claims[0]!.citations).toHaveLength(1);
    expect(draft.content.questions[0]).toMatchObject({ answerSummary: 'In 1637', confidence: 'HIGH' });
  });
});

describe('ids as an answer writes them (KI-995)', () => {
  it.each([
    ['as asked for', 'evidence', 'S1.E1', ['S1.E1']],
    ['as the prompt prints it', 'evidence', '[S1.E1]', ['S1.E1']],
    ['lower case', 'evidence', 's1.e1', ['S1.E1']],
    ['leading zeros', 'evidence', 'S1.E03', ['S1.E3']],
    ['two in one string', 'evidence', 'S1.E1, S2.E4', ['S1.E1', 'S2.E4']],
    ['the same twice', 'evidence', '[S1.E1] S1.E1', ['S1.E1']],
    ['one known and one not', 'evidence', 'S1.E1 S9.E9', ['S1.E1', 'S9.E9']],
    ['one that does not exist', 'evidence', '[S9.E9]', ['S9.E9']],
    ['no id at all', 'evidence', 'the log', ['the log']],
    ['a question with its theme', 'question', 'Q1 [chronology]', ['Q1']],
    ['a question in lower case', 'question', 'q1', ['Q1']],
    ['a question that does not exist', 'question', 'Q9', ['Q9']],
    ['a claim in brackets', 'claim', '[C012]', ['C012']],
    ['a claim without its zeros', 'claim', 'C12', ['C012']],
    // Two claims have the number 7: which one is meant is not guessed, and the one written exactly is itself.
    ['a number two claims have', 'claim', 'c007', ['c007']],
    ['one of the two, written out', 'claim', '[C07]', ['C07']],
  ] as const)('%s', (_name, shape, written, read) => {
    const known = { evidence: ['S1.E1', 'S1.E3', 'S2.E4'], question: ['Q1', 'Q2'], claim: ['C012', 'C07', 'C7'] };
    expect(idsIn(shape, known[shape])(written)).toEqual(read);
  });

  it('keep their citations, their question and their sections; one that names nothing is dropped and reported', () => {
    const record = (id: string, sourceId: string): EvidenceRecord => ({
      id,
      sourceId,
      focusAreas: ['F1'],
      statement: 's',
      quote: 'quote one is long enough',
      locator: null,
      kind: 'FACT',
      attribution: 'author',
      verified: true,
    });
    const evidence = new Map([record('S1.E1', 'src1'), record('S2.E4', 'src2')].map((e) => [e.id, e]));
    const synthesis = {
      summary: 'x',
      questionAnswers: [{ questionId: 'Q1 [chronology]', answerSummary: 'In 1637', confidence: 'HIGH' }],
      claims: [
        {
          key: 'C001',
          statement: 's',
          claimType: 'DATE',
          questionId: 'Q1 [chronology]',
          importance: 'KEY',
          verdict: 'ESTABLISHED',
          confidence: 'HIGH',
          popularVersion: null,
          notes: '',
          needsVerification: false,
          supportingEvidence: ['[S1.E1], [S2.E4]', '[S9.E9]'],
          contradictingEvidence: [],
          contextEvidence: [],
        },
      ],
      ...(({ questions: _q, ...rest }) => rest)(emptyContent()),
      timeline: [{ date: '1637', event: 'Collapse', approximate: false, claimKeys: ['[c1]'] }],
    } as SynthesisOutput;
    const plan = [{ id: 'Q1', category: 'chronology', question: 'When?', rationale: 'r', queries: ['q'] }];
    const { draft, notes } = buildDraft(synthesis, evidence, plan);
    expect(draft.claims[0]!.citations.map((c) => c.evidenceId)).toEqual(['S1.E1', 'S2.E4']);
    expect(notes).toEqual(['C001: dropped citation to unknown evidence ID "S9.E9"']);
    expect(draft.claims[0]!.category).toBe('Q1');
    expect(draft.content.questions[0]).toMatchObject({ answerSummary: 'In 1637' });
    expect(normalizeDraft(draft, makeSources())).toEqual([]);
    expect(draft.content.timeline[0]!.claimKeys).toEqual(['C001']);
  });
});

describe('normalizeDraft — no verdict claims more than its citations allow', () => {
  const run = (claims: DraftClaim[], content = emptyContent()) => {
    const draft: DossierDraft = { summary: '', claims, content };
    const notes = normalizeDraft(draft, makeSources());
    return { draft, notes, c: (k: string) => draft.claims.find((x) => x.key === k)! };
  };

  it('demotes uncited claims to UNVERIFIED and flags them', () => {
    const { c, notes } = run([claim('C001', 'ESTABLISHED', [])]);
    expect(c('C001')).toMatchObject({ verdict: 'UNVERIFIED', needsVerification: true });
    expect(notes[0]).toMatch(/ESTABLISHED → UNVERIFIED \(no verified citation\)/);
  });

  it('requires counter-evidence for a MYTH, and fills its popular version', () => {
    const { c } = run([claim('C001', 'MYTH', [cite('src7')]), claim('C002', 'MYTH', [cite('src2', 'CONTRADICTS')])]);
    expect(c('C001').verdict).toBe('UNVERIFIED');
    expect(c('C002')).toMatchObject({ verdict: 'MYTH', popularVersion: 'Statement C002' });
  });

  it('requires two independent sources or one high-tier source for ESTABLISHED', () => {
    const { c } = run([
      claim('C001', 'ESTABLISHED', [cite('src7')]), // one GENERAL_WEB source
      claim('C002', 'ESTABLISHED', [cite('src2')]), // one ACADEMIC source
      claim('C003', 'ESTABLISHED', [cite('src5'), cite('src6')]), // two independent weaker sources
      claim('C004', 'ESTABLISHED', [cite('src7'), cite('src7')]), // same source twice ≠ independent
    ]);
    expect([c('C001').verdict, c('C002').verdict, c('C003').verdict, c('C004').verdict]).toEqual(['PROBABLE', 'ESTABLISHED', 'ESTABLISHED', 'PROBABLE']);
  });

  it('turns ESTABLISHED into DISPUTED when a strong source contradicts it, but not for a popular page', () => {
    const { c } = run([
      claim('C001', 'ESTABLISHED', [cite('src2'), cite('src1', 'CONTRADICTS')]), // contradicted by PRIMARY
      claim('C002', 'ESTABLISHED', [cite('src2'), cite('src7', 'CONTRADICTS')]), // contradicted by GENERAL_WEB
    ]);
    expect(c('C001')).toMatchObject({ verdict: 'DISPUTED', needsVerification: true });
    expect(c('C002').verdict).toBe('ESTABLISHED');
  });

  it('moves citations off duplicates and drops unretrieved or unverified ones', () => {
    const unverified = { ...cite('src3'), quoteVerified: false };
    const { c, notes } = run([claim('C001', 'PROBABLE', [cite('dup'), cite('gone'), unverified])]);
    expect(c('C001').citations.map((x) => x.sourceId)).toEqual(['src2']);
    expect(notes.join('\n')).toMatch(/moved from duplicate S99 to S2/);
    expect(notes.join('\n')).toMatch(/source not retrieved/);
    expect(notes.join('\n')).toMatch(/quote not verified/);
  });

  it('renames duplicate keys and removes section entries that rest on no claim', () => {
    const content = { ...emptyContent(), timeline: [
      { date: '1636', event: 'ok', approximate: false, claimKeys: ['C001'] },
      { date: '1637', event: 'orphan', approximate: false, claimKeys: ['C404'] },
    ] };
    const { draft, notes } = run([claim('C001', 'PROBABLE', [cite('src2')]), claim('C001', 'PROBABLE', [cite('src3')])], content);
    expect(new Set(draft.claims.map((x) => x.key)).size).toBe(2);
    expect(draft.content.timeline.map((t) => t.event)).toEqual(['ok']);
    expect(notes.join('\n')).toMatch(/renamed/);
  });

  // KI-995: each of these had a finished research thrown away: the gate wants the reason in the claim's notes.
  it.each<[string, DraftClaim, ClaimVerdict, string]>([
    [
      'a rule made it disputed: a primary source is against it',
      claim('C001', 'ESTABLISHED', [cite('src2'), cite('src1', 'CONTRADICTS')], { notes: '' }),
      'DISPUTED',
      'Sources disagree: a primary source (site1.org) contradicts this; see its quotes.',
    ],
    [
      'the strongest source against it is the one named',
      claim('C001', 'DISPUTED', [cite('src2'), cite('src7', 'CONTRADICTS'), cite('src4', 'CONTRADICTS')], {
        notes: '',
      }),
      'DISPUTED',
      'Sources disagree: an archive or museum (site4.org) contradicts this; see its quotes.',
    ],
    [
      'only evidence against it is left',
      claim('C001', 'ESTABLISHED', [cite('src7', 'CONTRADICTS')], { notes: '' }),
      'DISPUTED',
      'Only evidence against this was found: a web page (site7.org) contradicts it; see its quotes.',
    ],
    [
      'probable, with a strong source against it',
      claim('C001', 'PROBABLE', [cite('src7'), cite('src5', 'CONTRADICTS')], { notes: '' }),
      'PROBABLE',
      'Sources disagree: a reputable source (site5.org) contradicts this; see its quotes.',
    ],
    [
      'called disputed without a word or a source against it',
      claim('C001', 'DISPUTED', [cite('src2')], { notes: '' }),
      'DISPUTED',
      'Marked as disputed; no reason was written down.',
    ],
    [
      'a reason that is there is kept',
      claim('C001', 'ESTABLISHED', [cite('src2'), cite('src1', 'CONTRADICTS')], { notes: 'The log says otherwise.' }),
      'DISPUTED',
      'The log says otherwise.',
    ],
    // Not a dispute: nothing is written into its notes.
    [
      'probable, with only a web page against it',
      claim('C001', 'PROBABLE', [cite('src2'), cite('src7', 'CONTRADICTS')], { notes: '' }),
      'PROBABLE',
      '',
    ],
    [
      'established, with nothing against it',
      claim('C001', 'ESTABLISHED', [cite('src2')], { notes: '' }),
      'ESTABLISHED',
      '',
    ],
  ])('writes down why a claim is disputed: %s', (_name, given, verdict, notes) => {
    const wrote = given.notes !== notes;
    const { draft, c, notes: reported } = run([given]);
    expect(c('C001')).toMatchObject({ verdict, notes });
    const r = report(draft);
    expect([status(r, 'disputes_flagged'), status(r, 'disputed_explained')]).toEqual(['PASS', 'PASS']);
    // Said once, and nothing more to do the second time (the rules run again after the review).
    const written = reported.filter((n) => n === 'C001: the reason it is disputed written into its notes');
    expect(written).toHaveLength(wrote ? 1 : 0);
    expect(normalizeDraft(draft, makeSources())).toEqual([]);
    expect(c('C001')).toMatchObject({ verdict, notes });
  });

  it('drops an event that rests only on a myth, and keeps the myth and events with a fact behind them (KI-995)', () => {
    const content = { ...emptyContent(), timeline: [
      { date: '1637', event: 'Everyone ruined', approximate: false, claimKeys: ['C002'] },
      { date: '1637', event: 'The auction fails', approximate: false, claimKeys: ['C001', 'C002'] },
    ], myths: [
      { popularVersion: 'All were ruined', whatTheEvidenceShows: 'Few were', origin: 'a print', claimKeys: ['C002'] },
    ] };
    const claims = [claim('C001', 'PROBABLE', [cite('src2')]), claim('C002', 'MYTH', [cite('src2', 'CONTRADICTS')])];
    const { draft, notes } = run(claims, content);
    expect(draft.content.timeline.map((t) => t.event)).toEqual(['The auction fails']);
    expect(draft.content.myths).toHaveLength(1);
    expect(notes).toEqual(['timeline: removed an entry that rests only on a myth (it stays under myths)']);
    expect(normalizeDraft(draft, makeSources())).toEqual([]);
  });

  it('keeps such an event until the review is in: it goes with a myth, and stays with a claim that is none (KI-995)', () => {
    const after = (verdict: ClaimVerdict) => {
      const timeline = [{ date: '1637', event: 'Everyone ruined', approximate: false, claimKeys: ['C002'] }];
      const both = [cite('src2'), cite('src7', 'CONTRADICTS')];
      const claims = [claim('C002', 'MYTH', both, { popularVersion: 'All were ruined' })];
      const draft: DossierDraft = { summary: 'summary', claims, content: { ...emptyContent(), timeline } };
      expect(normalizeDraft(draft, makeSources(), { beforeReview: true })).toEqual([]);
      expect(draft.content.timeline).toHaveLength(1);
      expect(draft.content.timeline.filter(restsOnMyths(draft))).toHaveLength(1);
      draft.claims[0]!.verdict = verdict; // what the review made of it
      normalizeDraft(draft, makeSources());
      return draft.content.timeline.map((t) => t.event);
    };
    expect(after('MYTH')).toEqual([]);
    expect(after('PROBABLE')).toEqual(['Everyone ruined']);
    expect(after('DISPUTED')).toEqual(['Everyone ruined']);
  });

  it('is idempotent', () => {
    const { draft } = run([claim('C001', 'ESTABLISHED', [cite('src7')]), claim('C002', 'MYTH', [cite('src2', 'CONTRADICTS')])]);
    expect(normalizeDraft(draft, makeSources())).toEqual([]);
  });
});

describe('computeQualityReport', () => {
  it('passes a well-sourced dossier', () => {
    const draft = goodDraft();
    normalizeDraft(draft, makeSources());
    const r = report(draft);
    expect(r.checks.filter((c) => c.status === 'FAIL')).toEqual([]);
    expect(r.passed).toBe(true);
  });

  it('fails on too few sources and too little diversity', () => {
    const draft = goodDraft();
    for (const c of draft.claims) c.citations = c.citations.map((x) => ({ ...x, sourceId: 'src2' }));
    const r = report(draft);
    expect(status(r, 'min_sources')).toBe('FAIL');
    expect(status(r, 'source_diversity')).toBe('FAIL');
    expect(status(r, 'high_tier_sources')).toBe('FAIL');
    expect(r.passed).toBe(false);
  });

  it('fails a dossier built mostly on general-web pages', () => {
    const draft = goodDraft();
    for (const c of draft.claims.slice(0, 20)) c.citations = c.citations.map((x) => ({ ...x, sourceId: 'src7' }));
    expect(status(report(draft), 'general_web_share')).toBe('FAIL');
  });

  it('fails uncited claims, key claims without full-text evidence and unverified quotes', () => {
    const draft = goodDraft();
    draft.claims[0]!.citations = [];
    draft.claims[1]!.citations = draft.claims[1]!.citations.map((x) => ({ ...x, basis: 'SNIPPET' as const, quoteVerified: false }));
    const r = report(draft);
    expect(status(r, 'claims_cited')).toBe('FAIL');
    expect(status(r, 'key_claims_full_text')).toBe('FAIL');
    expect(status(r, 'quotes_verified')).toBe('FAIL');
  });

  it('fails unflagged disputes, unflagged unverified claims and myths without counter-evidence', () => {
    const draft = goodDraft();
    draft.claims.push(claim('C030', 'PROBABLE', [cite('src2'), cite('src4', 'CONTRADICTS')], { notes: '' }));
    draft.claims.push(claim('C031', 'UNVERIFIED', [], { needsVerification: false }));
    draft.claims.push(claim('C032', 'MYTH', [cite('src7')], { popularVersion: null }));
    draft.claims.push(claim('C033', 'DISPUTED', [cite('src2')], { needsVerification: false }));
    const r = report(draft);
    expect(status(r, 'disputes_flagged')).toBe('FAIL');
    expect(status(r, 'unverified_flagged')).toBe('FAIL');
    expect(status(r, 'myths_evidenced')).toBe('FAIL');
    expect(status(r, 'disputed_explained')).toBe('FAIL');
  });

  // KI-995: the most careful verdict is a flag too. A claim that says more than its sources allow still fails.
  it.each<[string, ClaimVerdict, Partial<DraftClaim>, 'PASS' | 'FAIL']>([
    ['unverified and marked to be checked', 'UNVERIFIED', { needsVerification: true }, 'PASS'],
    ['disputed', 'DISPUTED', { needsVerification: true }, 'PASS'],
    ['probable, with the reason in its notes', 'PROBABLE', {}, 'PASS'],
    ['a myth', 'MYTH', { popularVersion: 'As told' }, 'PASS'],
    ['unverified, and nobody is told to check it', 'UNVERIFIED', { needsVerification: false }, 'FAIL'],
    ['probable, without a word on it', 'PROBABLE', { notes: '' }, 'FAIL'],
    ['established', 'ESTABLISHED', {}, 'FAIL'],
    ['established, however marked', 'ESTABLISHED', { needsVerification: true }, 'FAIL'],
  ])('a claim with a strong source for it and one against it: %s', (_name, verdict, over, expected) => {
    const draft = goodDraft();
    draft.claims.push(claim('C030', verdict, [cite('src2'), cite('src4', 'CONTRADICTS')], over));
    const r = report(draft);
    expect(status(r, 'disputes_flagged')).toBe(expected);
    if (verdict === 'UNVERIFIED' && expected === 'PASS')
      expect(r.checks.find((c) => c.id === 'disputes_flagged')!.detail).toContain('all flagged (1 as UNVERIFIED)');
  });

  it('fails invalid or unretrieved URLs and duplicates cited as separate sources', () => {
    const sources = makeSources();
    sources.set('src1', { ...sources.get('src1')!, url: 'https://mock.invalid/x' });
    const draft = goodDraft();
    draft.claims[5]!.citations.push(cite('dup'));
    const r = report(draft, sources);
    expect(status(r, 'valid_urls')).toBe('FAIL');
    expect(status(r, 'duplicates')).toBe('FAIL');
  });

  it('fails on unresolved critical coherence issues and warns on major ones', () => {
    const draft = goodDraft();
    const critical = report(draft, makeSources(), { coherenceIssues: [{ severity: 'CRITICAL', description: 'dates conflict', claimKeys: ['C001'], resolution: 'Left for human review' }] });
    expect(status(critical, 'internally_coherent')).toBe('FAIL');
    const fixed = report(draft, makeSources(), { coherenceIssues: [{ severity: 'CRITICAL', description: 'x', claimKeys: ['C001'], resolution: 'Applied: verdict → DISPUTED' }] });
    expect(status(fixed, 'internally_coherent')).toBe('PASS');
    const major = report(draft, makeSources(), { coherenceIssues: [{ severity: 'MAJOR', description: 'x', claimKeys: [], resolution: 'Left for human review' }] });
    expect(status(major, 'internally_coherent')).toBe('WARN');
  });

  it('puts a critical remark to the person who decides, and to nobody else (KI-995)', () => {
    const open = {
      severity: 'CRITICAL' as const,
      description: 'The summary says eight days',
      claimKeys: [],
      resolution: 'For you to decide',
    };
    const asked = report(goodDraft(), makeSources(), { coherenceIssues: [open], personReviews: true });
    expect(asked.checks.find((c) => c.id === 'internally_coherent')).toMatchObject({ status: 'WARN', metric: 1 });
    expect(asked.passed).toBe(true);
    // Where the Judge decides (L1 and above) nobody would read it: the research still fails.
    for (const personReviews of [false, undefined])
      expect(report(goodDraft(), makeSources(), { coherenceIssues: [open], personReviews }).passed).toBe(false);
    // A person's eye settles a remark, never a dossier that does not hold together.
    const dangling = goodDraft();
    dangling.content.timeline.push({ date: '1637', event: 'orphan', approximate: false, claimKeys: ['C404'] });
    expect(status(report(dangling, makeSources(), { personReviews: true }), 'internally_coherent')).toBe('FAIL');
  });

  it('fails when timeline events rest only on myths, and on too few claims', () => {
    const draft = goodDraft();
    draft.content.timeline.push({ date: '1637', event: 'Everyone ruined', approximate: false, claimKeys: ['C027'] });
    expect(status(report(draft), 'internally_coherent')).toBe('FAIL');
    const small = goodDraft();
    small.claims = small.claims.slice(0, 5);
    expect(status(report(small), 'claim_count')).toBe('FAIL');
  });
});
