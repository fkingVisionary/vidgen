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
    // A wrong sum is named whole: "45" alone tells a writer nothing (KI-996).
    expect(plain('The ransom was 45 million kronor.')).toEqual({ unsupported: ['45 million'], links: [] });
  });

  it('KI-925: checks narration figures in words and with their scale against the cited evidence', () => {
    expect(spoken('The ransom was thirty-nine billion kronor.', ['C001']).unsupported).toEqual(['thirty-nine billion']);
    expect(spoken('The ransom was 39 thousand kronor.', ['C001']).unsupported).toEqual(['39 thousand']);
    expect(spoken('The ransom was thirty-nine million kronor.', ['C001'])).toEqual({ unsupported: [], links: [] });
    expect(spoken('The ransom was 39 million kronor.', ['C001'])).toEqual({ unsupported: [], links: [] });
    expect(spoken('Two million kronor changed hands. Nearly two hundred officers searched the harbour.', ['C002'])).toEqual({ unsupported: [], links: [] });
    expect(spoken('Two billion kronor changed hands, and four hundred officers searched the harbour.', ['C002']).unsupported).toEqual(['two billion', 'four hundred']);
  });

  describe('how a number is written (KI-996)', () => {
    /** A claim with its numbers in words, one with a year, and one with a range of years. */
    const base = ransomDossier();
    const of = (n: number, statement: string) => ({ ...base.claims[0]!, id: `claim-W${n}`, key: `C00${n}`, statement });
    const worded = new EvidenceBase({ ...base, claims: [of(1, 'Sixty-six men held the camp.'), of(2, 'The keys were copied in May 1855.'), of(3, 'The two camps stood side by side from 1860 to 1872.'), of(4, 'Sixty horses were lost.')] });
    const strict = (text: string, keys: string[], linkFrom: string[] = []) => checkFigures([text], keys, worded, { strictYears: true, linkFrom });

    it.each([
      ['66 men wait', 'C001'],
      ['a crime of the 1850s', 'C002'],
      ['a 19th-century safe', 'C002'],
      ['the camps of 1860-72', 'C003'],
      ['twelve years, 1860–1872', 'C003'],
    ])('%s: the evidence states it', (text, key) => {
      expect(strict(text, [key])).toEqual({ unsupported: [], links: [] });
      expect(checkFigures([text], [], worded, { linkFrom: [key] }).unsupported).toEqual([]);
    });

    it.each([
      ['66 men wait', 'C004', ['66']],
      ['a crime of the 1870s', 'C002', ['1870']],
      ['a 20th-century safe', 'C002', ['20']],
      ['the camps of 1860-74', 'C003', ['1874']],
      ['72 men wait', 'C003', ['72']],
      ['24 hours later', 'C001', ['24']],
    ])('%s: %s does not state it', (text, key, unsupported) => {
      expect(strict(text, [key]).unsupported).toEqual(unsupported);
    });

    describe('digits with a scale word', () => {
      const claims = [
        of(1, 'Three hundred million yen were gone.'),
        of(2, 'The loss was 300,000,000 yen.'),
        of(3, 'A clerk counted the boxes.'),
        of(4, 'The three-hundred-million-yen theft was never solved.'),
      ];
      const sums = new EvidenceBase({ ...base, claims });
      const check = (text: string, keys: string[], linkFrom: string[] = keys) =>
        checkFigures([text], keys, sums, { strictYears: true, linkFrom });

      it.each(['C001', 'C002', 'C004'])('count where %s has the same sum in words or in full', (key) => {
        for (const text of ['300 million yen', 'the 300-million-yen theft', 'a loss of 300 million']) {
          expect(check(text, [key]), text).toEqual({ unsupported: [], links: [] });
          expect(checkFigures([text], [key], sums).unsupported, text).toEqual([]);
        }
        for (const text of ['300 men', '300 million yen and 300 men']) {
          expect(check(text, [key]).unsupported, text).toEqual(['300']);
        }
        for (const text of ['300 thousand', '300 billion', '200 million']) {
          expect(check(`${text} yen`, [key]).unsupported, text).toEqual([text]);
        }
      });

      it('link the claim that says it, where the text may use it', () => {
        const links = [{ figure: '300 million', claimKeys: ['C002'] }];
        expect(check('300 million yen', ['C003'], ['C002', 'C003'])).toEqual({ unsupported: [], links });
        expect(check('300 million yen', ['C003']).unsupported).toEqual(['300 million']);
      });
    });

    describe('an honest rounding (KI-996)', () => {
      const claims = [
        of(1, 'The car carried 294,307,500 yen in bonuses.'),
        of(2, 'The police printed 780,000 pictures and questioned 110,000 men.'),
        of(3, 'A clerk counted 43 boxes.'),
      ];
      const sums = new EvidenceBase({ ...base, claims });
      const check = (text: string, keys: string[], linkFrom: string[] = keys) =>
        checkFigures([text], keys, sums, { strictYears: true, linkFrom });

      it.each([
        ['300 million yen', 'C001'],
        ['almost 300 million yen', 'C001'],
        ['nearly 800,000 posters', 'C002'],
        ['more than 100,000 names', 'C002'],
        ['about 40 boxes', 'C003'],
      ])('%s: %s has it', (text, key) => {
        expect(check(text, [key])).toEqual({ unsupported: [], links: [] });
        // The search for stories reads the whole dossier the same way.
        expect(checkFigures([text], [key], sums)).toEqual({ unsupported: [], links: [] });
      });

      it.each([
        ['more than 300 million yen', 'C001', '300 million'],
        ['200 million yen', 'C001', '200 million'],
        ['300 thousand yen', 'C001', '300 thousand'],
        ['800,000 posters', 'C002', '800000'],
        ['more than 800,000 posters', 'C002', '800000'],
        ['nearly 700,000 posters', 'C002', '700000'],
        ['nearly 100,000 names', 'C002', '100000'],
        ['about 40 men', 'C002', '40'],
        ['nearly 40 boxes', 'C003', '40'],
        ['nearly 800,000 posters, 800,000 in all', 'C002', '800000'],
      ])('%s is no rounding of %s', (text, key, named) => {
        expect(check(text, [key]).unsupported).toEqual([named]);
        expect(checkFigures([text], [key], sums).unsupported).toEqual([named]);
      });

      it('of a sum that another claim gives links that claim, and never of a small number', () => {
        for (const [text, figure, key] of [
          ['300 million yen', '300 million', 'C001'],
          ['nearly 800,000 posters', '800000', 'C002'],
        ] as const) {
          const links = [{ figure, claimKeys: [key] }];
          expect(check(text, ['C003'], ['C001', 'C002', 'C003']), text).toEqual({ unsupported: [], links });
          expect(checkFigures([text], ['C003'], sums), text).toEqual({ unsupported: [], links });
        }
        expect(checkFigures(['about 40 boxes'], ['C001'], sums).unsupported).toEqual(['40']);
      });
    });

    it('a number the evidence has in words links the claim that says it; a decade links none', () => {
      expect(strict('66 men wait in the 1850s', ['C004'], ['C001', 'C002'])).toEqual({ unsupported: [], links: [{ figure: '66', claimKeys: ['C001'] }] });
    });

    it('years that need no claim: anywhere in the dossier, a range and a decade with them', () => {
      expect(checkFigures(['1860-72, the 1850s, the 19th century'], ['C001'], worded)).toEqual({ unsupported: [], links: [] });
      expect(checkFigures(['1860-73, the 1820s, the 18th century'], ['C001'], worded).unsupported).toEqual(['1873', '1820', '18']);
    });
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
