import { REVIEW_LEFT_OPEN } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { EvidenceBase, quotesInOrder, type EvidenceClaim, type EvidenceInput } from './evidence.ts';
import { fakeEvidenceInput, withWords } from './testing.ts';

/** A second, unrelated dossier: other claim ids, other sources, other figures. */
function otherDossier(): EvidenceInput {
  const base = fakeEvidenceInput();
  return {
    ...base,
    dossierId: 'dossier-other',
    dossierVersion: 3,
    summary: 'A second synthetic dossier about a lighthouse.',
    content: { ...base.content, timeline: [{ date: '1899', event: 'The keepers vanish from the lighthouse', approximate: false, claimKeys: ['C001'] }], keyFigures: [], priceEvidence: [], myths: [], interpretations: [], openQuestions: [] },
    sources: [{ id: 'src-L', title: 'The lighthouse log', sourceType: 'PRIMARY', author: null, publishedDate: null, domain: 'example.org', retrieved: true, duplicateOfId: null }],
    claims: [
      { id: 'claim-L1', key: 'C001', statement: 'In December 1900 the three keepers of the Flannan Isles lighthouse were found to be missing.', claimType: 'EVENT', importance: 'KEY', verdict: 'ESTABLISHED', confidence: 'HIGH', popularVersion: null, notes: null, citations: [{ sourceId: 'src-L', stance: 'SUPPORTS', quote: 'the three keepers were missing', quoteVerified: true }] },
      { id: 'claim-L2', key: 'C002', statement: 'The relief vessel Hesperus arrived on 26 December 1900.', claimType: 'EVENT', importance: 'SUPPORTING', verdict: 'PROBABLE', confidence: 'MEDIUM', popularVersion: null, notes: null, citations: [{ sourceId: 'src-L', stance: 'SUPPORTS', quote: 'the Hesperus arrived', quoteVerified: true }] },
    ],
  };
}

describe('EvidenceBase.union', () => {
  const tulips = new EvidenceBase(fakeEvidenceInput());
  const lighthouse = new EvidenceBase(otherDossier());
  const union = EvidenceBase.union([
    { prefix: 'S1', base: tulips },
    { prefix: 'S2', base: lighthouse },
  ]);

  it('prefixes every claim key with its story and keeps the claim rows (ids, verdicts) as they are', () => {
    expect(union.claims.size).toBe(tulips.claims.size + lighthouse.claims.size);
    expect([...union.claims.keys()].slice(0, 2)).toEqual(['S1:C001', 'S1:C002']);
    expect(union.claim('S2:C002')).toMatchObject({ id: 'claim-L2', key: 'S2:C002', verdict: 'PROBABLE' });
    expect(union.claim('S1:C003')).toMatchObject({ id: 'claim-C003', key: 'S1:C003', verdict: 'ESTABLISHED' });
    // The same key in two dossiers is two claims.
    expect(union.claim('S1:C001')!.id).toBe('claim-C001');
    expect(union.claim('S2:C001')!.id).toBe('claim-L1');
    expect(union.has('C001')).toBe(false);
    expect(union.sources.size).toBe(tulips.sources.size + 1);
    expect(union.dossierId).toBe('dossier-test+dossier-other');
    expect(union.dossierVersion).toBe(0);
  });

  it("merges each claim's evidence text and figures, its dossier's sections included", () => {
    // C003's text in its own base includes the timeline entry that cites it ("5 Feb 1637").
    expect(union.textFor(['S1:C003'])).toBe(tulips.textFor(['C003']));
    expect([...union.figuresFor(['S1:C003'])].sort()).toEqual([...tulips.figuresFor(['C003'])].sort());
    expect(union.figuresFor(['S1:C003']).has('90000')).toBe(true);
    expect(union.figuresFor(['S2:C002']).has('1900')).toBe(true);
    expect(union.figuresFor(['S2:C002']).has('90000')).toBe(false);
    expect(union.claimsWithFigure('90000')).toEqual(['S1:C003']);
    // Dossier-wide figures and words of every part (here: the second dossier's timeline year).
    expect(union.inDossier('1899')).toBe(true);
    expect(union.inDossier('1637')).toBe(true);
    expect(union.dossierWords().has('lighthouse')).toBe(true);
    expect(union.dossierWords().has('haarlem')).toBe(true);
    expect(union.claimsMentioning(['hesperus'])).toEqual(['S2:C002']);
    expect(union.renderClaimList(['S2:C001'])).toBe('S2:C001 [ESTABLISHED] In December 1900 the three keepers of the Flannan Isles lighthouse were found to be missing.');
  });

  it('refuses repeated or malformed prefixes', () => {
    expect(() => EvidenceBase.union([{ prefix: 'S1', base: tulips }, { prefix: 'S1', base: lighthouse }])).toThrow(/repeat/);
    expect(() => EvidenceBase.union([{ prefix: 'S:1', base: tulips }])).toThrow(/prefixes/);
    expect(() => EvidenceBase.union([{ prefix: '', base: tulips }])).toThrow(/prefixes/);
  });
});

it('marks an interpretation in the list the reviewers read, and no other type of claim (KI-996)', () => {
  const base = fakeEvidenceInput();
  const evidence = new EvidenceBase({
    ...base,
    claims: [
      { ...base.claims[0]!, claimType: 'INTERPRETATION', statement: 'The trade was a game.' },
      { ...base.claims[1]!, claimType: 'EVENT', statement: 'The trade stopped.' },
    ],
  });
  expect(evidence.renderClaimList([...evidence.claims.keys()])).toBe('C001 [ESTABLISHED · INTERPRETATION] The trade was a game.\nC002 [ESTABLISHED] The trade stopped.');
});

describe('the quotes a prompt shows of a claim (KI-971)', () => {
  type Quote = EvidenceClaim['citations'][number];
  const quote = (q: string, stance: Quote['stance'], quoteVerified = true): Quote => ({
    sourceId: 'src-A',
    stance,
    quote: q,
    quoteVerified,
  });
  // As research stores them: every contradicting quote first, then the supporting ones, then context.
  const stored = [
    quote('con 1', 'CONTRADICTS'),
    quote('con 2', 'CONTRADICTS'),
    quote('pro 1', 'SUPPORTS'),
    quote('pro 2', 'SUPPORTS'),
    quote('ctx', 'CONTEXT'),
  ];

  it.each([
    [
      'one that supports it, one that contradicts it, then the rest as stored',
      'DISPUTED',
      stored,
      ['pro 1', 'con 1', 'con 2', 'pro 2', 'ctx'],
    ],
    [
      'only supporting quotes: as stored',
      'ESTABLISHED',
      [quote('pro 1', 'SUPPORTS'), quote('pro 2', 'SUPPORTS')],
      ['pro 1', 'pro 2'],
    ],
    [
      'none that supports it: what there is',
      'UNVERIFIED',
      [quote('ctx', 'CONTEXT'), quote('con 1', 'CONTRADICTS')],
      ['con 1', 'ctx'],
    ],
    [
      'a myth: the evidence against it before the tale repeated',
      'MYTH',
      stored,
      ['con 1', 'pro 1', 'con 2', 'pro 2', 'ctx'],
    ],
    [
      'a quote that was not found in its source is never shown',
      'DISPUTED',
      [quote('made up', 'SUPPORTS', false), ...stored.slice(1, 3)],
      ['pro 1', 'con 2'],
    ],
    ['no quote at all', 'PROBABLE', [], []],
  ] as const)('%s', (_name, verdict, citations, expected) => {
    expect(quotesInOrder({ verdict, citations: [...citations] }).map((x) => x.quote)).toEqual(expected);
  });

  it('a disputed claim with two contradicting quotes is shown with the quote it rests on', () => {
    const base = fakeEvidenceInput();
    const claim: EvidenceClaim = {
      ...base.claims[0]!,
      id: 'claim-x',
      key: 'C900',
      statement: 'The lake emptied in one night.',
      verdict: 'DISPUTED',
      popularVersion: null,
      notes: null,
      citations: stored,
    };
    const evidence = new EvidenceBase({ ...base, claims: [claim] });
    expect(evidence.renderClaims(['C900'], { quotes: 2 })).toMatch(
      /evidence: \S+ \(\w+\): "pro 1" \| \S+ \(\w+\), contradicts: "con 1"$/,
    );
    expect(evidence.renderClaims(['C900'], { quotes: 1 })).toMatch(/evidence: \S+ \(\w+\): "pro 1"$/);
    // An episode's own script is shown the first two of these.
    expect(evidence.verifiedQuotes('C900')).toEqual(['pro 1', 'con 1', 'con 2', 'pro 2', 'ctx']);
    expect(evidence.verifiedQuotes('no such claim')).toEqual([]);
  });
});

describe('what a dossier says of itself is no evidence (KI-995)', () => {
  const base = new EvidenceBase(otherDossier());
  const noted = (C001: string) => withWords(base, { notes: { C001 } });

  it.each([
    'Reviewer: One page wrongly gives 1857 as the year and £21,000 as the worth, at Fakerton.',
    'Two books agree. Reviewer: The log has 1857, 21,000 pounds and Fakerton; the quotation has none of them.',
    'No source says that they left Fakerton with 21,000 pounds in 1857.',
    'A blog gives 21,000 pounds, taken in 1857 at Fakerton. No retrieved source supports that.',
    'It is not known whether 21,000 pounds left Fakerton in 1857; the log is lost.',
    'The date 1857, the place Fakerton and the 21,000 pounds do not appear: evidence for them is missing.',
    'A page mistakenly gives Fakerton, 1857 and 21,000 pounds.',
  ])('the note %j proves nothing', (note) => {
    const evidence = noted(note);
    expect([...evidence.figuresFor(['C001'])].filter((f) => ['1857', '21000'].includes(f))).toEqual([]);
    expect(evidence.statedFor(['C001']).values.has(21_000)).toBe(false);
    expect(evidence.inDossier('1857')).toBe(false);
    expect(evidence.dossierWords().has('fakerton')).toBe(false);
    // The writers still read every word of it.
    expect(evidence.renderClaims(['C001'])).toContain(note);
  });

  it.each([
    'Sources disagree: the log gives 1857 and 21,000 pounds, a letter from Fakerton gives 1858.',
    'The evidence shows 21,000 pounds, sent from Fakerton in 1857; the story of a curse came later.',
    'The company put the loss at 21,000 pounds in its Fakerton books of 1857, and nobody was charged.',
    'In 1857 the court at Fakerton put it at 21,000 pounds. Reviewer: A blog wrongly gives 5,000.',
    'In 1857 it was 21,000 pounds, says the Fakerton log. It is not recorded who wrote that.',
    'Fakerton paid 21,000 pounds in 1857. The keeper did not say how he fell, and was wrong about the light.',
  ])('the note %j says what the evidence gives, as before', (note) => {
    const evidence = noted(note);
    expect([...evidence.figuresFor(['C001'])]).toEqual(expect.arrayContaining(['1857', '21000']));
    expect(evidence.inDossier('1857')).toBe(true);
    expect(evidence.dossierWords().has('fakerton')).toBe(true);
  });

  it('a doubt nobody settled takes the figures and places it names out of the summary, never out of a claim', () => {
    const open = [
      {
        question: 'The summary says that Joseph Moore sold it in Geneva in 1911 after December 1900. No source says so.',
        whyUnresolved: REVIEW_LEFT_OPEN,
        whatWouldResolveIt: '',
        claimKeys: ['C001'],
      },
    ];
    const summary = 'In December 1900 the keepers vanish; in 1911 Joseph Moore sells the lamp in Geneva.';
    const keyFigures = [{ name: 'Joseph Moore', role: 'Relief keeper', description: '', claimKeys: ['C001'] }];
    const evidence = withWords(base, { open, summary, content: { keyFigures } });
    const words = evidence.dossierWords();
    expect([evidence.inDossier('1911'), words.has('geneva')]).toEqual([false, false]);
    // The claim's own year stays, and so does a person the research lists.
    expect([evidence.inDossier('1900'), words.has('moore')]).toEqual([true, true]);
    // With the doubt settled, or a question the research itself left open, the summary counts as before.
    for (const settled of [[], [{ ...open[0]!, whyUnresolved: 'The sale book is lost' }]]) {
      expect(withWords(base, { open: settled, summary, content: { keyFigures } }).inDossier('1911')).toBe(true);
    }
  });
});
