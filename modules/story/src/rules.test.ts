import { describe, expect, it } from 'vitest';
import { EvidenceBase, type EvidenceInput } from './evidence.ts';
import { checkFigures } from './rules.ts';
import { fakeEvidenceInput } from './testing.ts';

/** A synthetic dossier whose claims state a sum with a scale word, a count, and a number with a scale no code reads. */
function ransomDossier(): EvidenceInput {
  const base = fakeEvidenceInput();
  const claim = (n: number, statement: string, verdict: 'ESTABLISHED' | 'PROBABLE' = 'ESTABLISHED') => ({
    id: `claim-R${n}`,
    key: `C00${n}`,
    statement,
    claimType: 'EVENT' as const,
    importance: 'KEY' as const,
    verdict,
    confidence: 'HIGH' as const,
    popularVersion: null,
    notes: null,
    citations: [{ sourceId: 'src-R', stance: 'SUPPORTS' as const, quote: 'as the court record has it', quoteVerified: true }],
  });
  return {
    ...base,
    dossierId: 'dossier-ransom',
    summary: 'A synthetic dossier about a ransom.',
    content: { ...base.content, timeline: [], keyFigures: [], priceEvidence: [], myths: [], interpretations: [], openQuestions: [] },
    sources: [{ id: 'src-R', title: 'The court record', sourceType: 'PRIMARY', author: null, publishedDate: null, domain: 'example.org', retrieved: true, duplicateOfId: null }],
    claims: [
      claim(1, 'The kidnappers demanded a ransom of 39 million kronor.'),
      claim(2, 'A sum of 2,000,000 kronor was paid, and 187 officers searched the harbour.', 'PROBABLE'),
      claim(3, 'The bank put its loss at 12 Mio. kronor.'),
      claim(4, 'The family company was insured for 40 million kronor.'),
    ],
  };
}

describe('checkFigures', () => {
  const evidence = new EvidenceBase(ransomDossier());
  const spoken = (text: string, keys: string[], linkFrom: string[] = []) => checkFigures([text], keys, evidence, { strictYears: true, linkFrom, spoken: true });

  it('reads digits alone unless the texts are narration: a figure in words is not checked, and a scale word is not read', () => {
    const plain = (text: string) => checkFigures([text], ['C001'], evidence, { strictYears: true, linkFrom: [] });
    expect(plain('The ransom was thirty-nine billion kronor.')).toEqual({ unsupported: [], links: [] });
    expect(plain('The ransom was 39 thousand kronor.')).toEqual({ unsupported: [], links: [] });
    expect(plain('The ransom was 45 million kronor.')).toEqual({ unsupported: ['45'], links: [] });
  });

  it('KI-925: checks narration figures in words and with their scale against the cited evidence', () => {
    expect(spoken('The ransom was thirty-nine billion kronor.', ['C001']).unsupported).toEqual(['thirty-nine billion']);
    expect(spoken('The ransom was 39 thousand kronor.', ['C001']).unsupported).toEqual(['39 thousand']);
    expect(spoken('The ransom was thirty-nine million kronor.', ['C001'])).toEqual({ unsupported: [], links: [] });
    expect(spoken('The ransom was 39 million kronor.', ['C001'])).toEqual({ unsupported: [], links: [] });
    expect(spoken('Two million kronor changed hands. Nearly two hundred officers searched the harbour.', ['C002'])).toEqual({ unsupported: [], links: [] });
    expect(spoken('Two billion kronor changed hands, and four hundred officers searched the harbour.', ['C002']).unsupported).toEqual(['two billion', 'four hundred']);
  });

  it('leaves small counts, ordinals and years said in words alone, and still checks the digits beside them', () => {
    expect(spoken('Six men waited in the nineteenth century, in nineteen eighty.', ['C001'])).toEqual({ unsupported: [], links: [] });
    expect(spoken('Six men waited with 45 crates.', ['C001']).unsupported).toEqual(['45']);
  });

  it('accepts the bare number only where the evidence gives no scale it can read', () => {
    expect(spoken('The bank lost twelve million kronor.', ['C003'])).toEqual({ unsupported: [], links: [] });
    expect(spoken('The bank lost 12 million kronor.', ['C003'])).toEqual({ unsupported: [], links: [] });
    // C001 says 39 with a scale: another scale for it is another figure.
    expect(spoken('The bank lost thirty-nine thousand kronor.', ['C001', 'C003']).unsupported).toEqual(['thirty-nine thousand']);
  });

  it('links the claim that states an uncited figure: its value before a rounding of it, and never a bare number for words', () => {
    expect(spoken('The ransom was thirty-nine million kronor.', ['C003'], ['C001', 'C002', 'C003']).links).toEqual([{ figure: 'thirty-nine million', claimKeys: ['C001'] }]);
    expect(spoken('Nearly two hundred officers searched.', ['C001'], ['C001', 'C002', 'C003']).links).toEqual([{ figure: 'two hundred', claimKeys: ['C002'] }]);
    // "12 million" in digits links the claim with the bare 12, as it did; "twelve million" in words does not.
    expect(spoken('The bank lost 12 million kronor.', ['C001'], ['C001', 'C002', 'C003']).links).toEqual([{ figure: '12 million', claimKeys: ['C003'] }]);
    expect(spoken('The bank lost twelve million kronor.', ['C001'], ['C001', 'C002', 'C003'])).toEqual({ unsupported: ['twelve million'], links: [] });
    // The closest claim among those it may link from: C004 states forty million, C001 (39 million) is what it rounds.
    expect(spoken('Nearly forty million kronor was demanded.', ['C003'], ['C001', 'C003', 'C004']).links).toEqual([{ figure: 'forty million', claimKeys: ['C004'] }]);
    expect(spoken('Nearly forty million kronor was demanded.', ['C003'], ['C001', 'C003']).links).toEqual([{ figure: 'forty million', claimKeys: ['C001'] }]);
    // Outside the claims it may link from, a figure stays unsupported.
    expect(spoken('The ransom was thirty-nine million kronor.', ['C003'], ['C002', 'C003']).unsupported).toEqual(['thirty-nine million']);
  });

  it('keeps a union of dossiers apart: a figure is stated by the claims of its own story', () => {
    const union = EvidenceBase.union([
      { prefix: 'S1', base: new EvidenceBase(fakeEvidenceInput()) },
      { prefix: 'S2', base: evidence },
    ]);
    const check = (text: string, keys: string[]) => checkFigures([text], keys, union, { strictYears: true, linkFrom: [], spoken: true });
    expect(check('The ransom was thirty-nine million kronor.', ['S2:C001'])).toEqual({ unsupported: [], links: [] });
    expect(check('The ransom was thirty-nine million kronor.', ['S1:C001']).unsupported).toEqual(['thirty-nine million']);
    expect(union.claimsStating({ figure: '39000000', said: 'thirty-nine million', multiplier: '39', step: 1_000_000 })).toEqual(['S2:C001']);
  });
});
