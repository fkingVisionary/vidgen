import { describe, expect, it } from 'vitest';
import { ProviderError, answerAgain, askedAgain } from './types.ts';

/**
 * KI-998: an answer that does not match its schema is asked for once more, told what was wrong; every other failure is
 * the caller's as it was. (What reads as such an answer: isSchemaMismatch, tested with the render's waits.)
 */
describe('a question asked again', () => {
  const mismatch = (n = 1) => new ProviderError('acme', `t: output did not match S (claims.${n}: Required)`, true);
  /** Asks answered in turn, an error thrown; what each was told, and what ran before the second. */
  const run = async (answers: (string | Error)[], before = async (_: string) => {}, known: string | null = null) => {
    const told: (string | null)[] = [];
    const checked: string[] = [];
    const result = await askedAgain(
      async (correction) => {
        told.push(correction);
        const next = answers.shift()!;
        if (next instanceof Error) throw next;
        return next;
      },
      async (message) => {
        checked.push(message);
        await before(message);
      },
      known,
    ).catch((err: unknown) => err);
    return { result, told, checked };
  };

  it('asks once, and says nothing more, where the answer is right', async () => {
    expect(await run(['yes'])).toEqual({ result: 'yes', told: [null], checked: [] });
  });

  it('asks a second time, told what was wrong, after the caller\'s own check', async () => {
    const { message } = mismatch();
    expect(await run([mismatch(), 'yes'])).toEqual({ result: 'yes', told: [null, answerAgain(message)], checked: [message] });
    expect(answerAgain(message)).toContain('claims.1: Required');
  });

  it('never asks a third time: the second answer\'s failure is the caller\'s', async () => {
    const second = mismatch(2);
    const { result, told } = await run([mismatch(1), second, 'too late']);
    expect(result).toBe(second);
    expect(told).toHaveLength(2);
  });

  it('is told at once what an earlier try had wrong, and is then asked once only', async () => {
    const { message } = mismatch();
    expect(await run(['yes'], undefined, message)).toEqual({ result: 'yes', told: [answerAgain(message)], checked: [] });
    const second = mismatch(2);
    const { result, told } = await run([second, 'too late'], undefined, message);
    expect(result).toBe(second);
    expect(told).toEqual([answerAgain(message)]);
  });

  it('does not ask again where the check before it refuses', async () => {
    const ceiling = new Error('the ceiling is reached');
    const { result, told } = await run([mismatch(), 'yes'], async () => {
      throw ceiling;
    });
    expect(result).toBe(ceiling);
    expect(told).toEqual([null]);
  });

  it.each([
    ['a busy service', new ProviderError('acme', 't: HTTP 529 overloaded', true, { status: 529 })],
    ['an answer cut off', new ProviderError('acme', 't: output truncated at max_tokens=100', false)],
    ['a fault of our own', new TypeError('output did not match')],
  ])('leaves %s to the caller', async (_name, err) => {
    expect(await run([err, 'yes'])).toEqual({ result: err, told: [null], checked: [] });
  });
});
