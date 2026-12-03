import { describe, expect, it } from 'vitest';
import { EvidenceBase, type EvidenceInput } from './evidence.ts';
import { fakeEvidenceInput } from './testing.ts';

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
