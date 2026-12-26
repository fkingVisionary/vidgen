import { describe, expect, it } from 'vitest';
import { readClaimKeys } from './claim-keys.ts';

describe('a claim key as a model may write it (KI-996, KI-997, KI-999)', () => {
  const known = new Set(['C001', 'C004', 'C005', 'C006', 'C012', 'C014', 'C120', 'S1:C010', 'S3:C002', 'H1']);

  it.each([
    [['C004'], ['C004']],
    [[' C004 '], ['C004']],
    [['C4', 'c04', 'C0004'], ['C004']],
    [['[C004]', '(C005)', '"C006",'], ['C004', 'C005', 'C006']],
    [['C004 (ESTABLISHED)'], ['C004']],
    [['C004 ESTABLISHED'], ['C004']],
    [['C004: the gold in the van'], ['C004']],
    [['claim C004'], ['C004']],
    [['Claim key: c4'], ['C004']],
    [['C005, C006'], ['C005', 'C006']],
    [['claims C5 and C6'], ['C005', 'C006']],
    [['C004; C005/C006 & C12'], ['C004', 'C005', 'C006', 'C012']],
    [['C004 (ESTABLISHED), C005 PROBABLE and claim C006 (a letter)'], ['C004', 'C005', 'C006']],
    [['C004 C004', 'C004'], ['C004']],
    [['s3:c2, S1:C010'], ['S3:C002', 'S1:C010']],
    [['(C004), (C005)', '(C006) the van'], ['C004', 'C005', 'C006']],
    [['h1'], ['H1']],
  ])('reads %j as %j', (written, keys) => {
    expect(readClaimKeys(written, known)).toEqual(keys);
  });

  it.each([
    // Nobody's, or no key at all.
    'C099',
    'C0070',
    'S012',
    '12',
    'the claim about the keys',
    'S3',
    'C010',
    // One of several is nobody's: half a list is not read.
    'C005, C099',
    // A range, or a second number that may be a key: which claims are meant is not said.
    'C012-C014',
    'C012 – C014',
    'C012 to C014',
    'C012/014',
    'C012 and 14',
    'C012, and 14 (PROBABLE)',
    // Words between two keys may take one of them back.
    'C004, not C005',
    'C004 (see C005)',
    'C004 instead of C005',
    'C004 or C005',
    'not C004',
  ])('leaves %j as it is written, for the rules to refuse', (written) => {
    expect(readClaimKeys([written], known)).toEqual([written]);
  });

  it('guesses nothing between two claims that differ only in what is ignored, and drops an empty key', () => {
    expect(readClaimKeys(['C1', ' '], new Set(['C01', 'C001']))).toEqual(['C1']);
    expect(readClaimKeys(['C01'], new Map([['C01', 1], ['C001', 2]]))).toEqual(['C01']);
  });
});
