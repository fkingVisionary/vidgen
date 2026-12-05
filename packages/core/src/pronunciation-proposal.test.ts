import { describe, expect, it } from 'vitest';
import { PRONUNCIATION_PROPOSAL_WORDS, pronunciationProposalView, pronunciationSaying, pronunciationSureness } from './pronunciation-proposal.ts';

describe("the pronunciation pass's proposal on the voice page (KI-370)", () => {
  it('says how sure the pass was in words, never the number', () => {
    expect([0.97, 0.85, 0.84, 0.7, 0.69, 0.6, 0.5, 0.49, 0.2, 0].map(pronunciationSureness)).toEqual([
      'Sure of it',
      'Sure of it',
      'Fairly sure',
      'Fairly sure',
      'Not very sure',
      'Not very sure',
      'Not very sure',
      'Only a guess',
      'Only a guess',
      'Only a guess',
    ]);
    expect(pronunciationSureness(Number.NaN)).toBe('Only a guess');
    for (const s of PRONUNCIATION_PROPOSAL_WORDS.sureness) expect(s.words).not.toMatch(/\d|%|[A-Z]{3,}/);
  });

  it('says how the name would be said: as written, a respelling, or sound letters', () => {
    expect(pronunciationSaying({ method: 'DEFAULT', pronunciation: null })).toBe('Say it as it is written');
    expect(pronunciationSaying({ method: 'ALIAS', pronunciation: ' dye-uh-KLEE-shun ' })).toBe('Say it like “dye-uh-KLEE-shun”');
    expect(pronunciationSaying({ method: 'IPA', pronunciation: 'ˈkɪpɐ ʊnt ˈvɪpɐˌtsaɪt' })).toBe('Say it as these sound letters show: ˈkɪpɐ ʊnt ˈvɪpɐˌtsaɪt');
  });

  it('is the stored answer with its words, and nothing for an answer the owner could not use', () => {
    expect(pronunciationProposalView({ method: 'ALIAS', pronunciation: 'dye-uh-KLEE-shun', confidence: 0.72, note: ' The Roman emperor; the usual English reading. ' })).toEqual({
      method: 'ALIAS',
      pronunciation: 'dye-uh-KLEE-shun',
      confidence: 0.72,
      note: 'The Roman emperor; the usual English reading.',
      saying: 'Say it like “dye-uh-KLEE-shun”',
      sureness: 'Fairly sure',
    });
    // The voice's own reading carries no spoken form, whatever the answer held.
    expect(pronunciationProposalView({ method: 'DEFAULT', pronunciation: 'ignored', confidence: 0.4, note: 'Inferred from the spelling.' })).toMatchObject({ method: 'DEFAULT', pronunciation: null, saying: 'Say it as it is written', sureness: 'Only a guess' });
    // Nothing proposed, or a respelling with nothing in it: no proposal to show or use.
    expect(pronunciationProposalView(null)).toBeNull();
    expect(pronunciationProposalView(undefined)).toBeNull();
    expect(pronunciationProposalView({ method: 'ALIAS', pronunciation: '  ', confidence: 0.9, note: '' })).toBeNull();
    expect(pronunciationProposalView({ method: 'IPA', pronunciation: null, confidence: 0.9, note: '' })).toBeNull();
  });
});
