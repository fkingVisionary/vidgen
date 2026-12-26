import { describe, expect, it } from 'vitest';
import { ApprovePronunciationsInput } from './contracts/voice.ts';
import {
  PRONUNCIATION_PROPOSAL_WORDS,
  SUGGESTIONS_FAILED,
  isUndecidedName,
  pronunciationProposalView,
  pronunciationSaying,
  pronunciationSureness,
} from './pronunciation-proposal.ts';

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
    expect(pronunciationSaying({ method: 'CMU', pronunciation: 'HH AA1 R L EH0 M' })).toBe(
      'Say it as these sound letters show: HH AA1 R L EH0 M',
    );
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

describe('several names at once (KI-993)', () => {
  it('leaves to a person what they decided, flagged or saved, and leaves out a name no recording waits for', () => {
    const name = { status: 'PENDING', updatedBy: null, withdrawn: null };
    for (const [why, over, open] of [
      ['nobody has touched it', {}, true],
      ['no word about the script', { withdrawn: undefined }, true],
      ['decided', { status: 'APPROVED', updatedBy: 'owner' }, false],
      ['said as the script itself says', { status: 'APPROVED' }, false],
      ['heard wrong', { status: 'FLAGGED', updatedBy: 'owner' }, false],
      ['saved, not decided', { updatedBy: 'owner' }, false],
      ['part of a longer name now', { withdrawn: 'Jan van Goyen' }, false],
      ['a recording waits for it', { notNeeded: null }, true],
      ["the voice profile's rule says it", { notNeeded: { ruleSays: 'Say it like “HAR-lem”' } }, false],
      ['no approved script says it', { notNeeded: { ruleSays: null } }, false],
    ] as const) {
      expect(isUndecidedName({ ...name, ...over }), why).toBe(open);
    }
  });

  it('takes each name as the page showed it, and none without what is to be said', () => {
    const id = '0195f000-0000-7000-8000-000000000001';
    const read = (names: unknown) => ApprovePronunciationsInput.safeParse({ names });
    expect(read([{ id, method: 'ALIAS', pronunciation: ' HAR-lem ' }]).data).toEqual({
      names: [{ id, method: 'ALIAS', pronunciation: 'HAR-lem' }],
    });
    expect(read([{ id, method: 'DEFAULT', pronunciation: null }]).success).toBe(true);
    for (const wrong of [
      [],
      [{ id, method: 'ALIAS', pronunciation: null }],
      [{ id, method: 'IPA', pronunciation: '  ' }],
      [{ id: 'Haarlem', method: 'DEFAULT', pronunciation: null }],
    ]) {
      expect(read(wrong).success, JSON.stringify(wrong)).toBe(false);
    }
  });

  it('says a tap that got no suggestions in plain words, with the way on', () => {
    expect(SUGGESTIONS_FAILED).toContain('nothing was decided. Try again in a minute, or decide each name yourself');
    expect(SUGGESTIONS_FAILED).not.toMatch(/[A-Z]{3,}|HTTP|error/);
  });
});
