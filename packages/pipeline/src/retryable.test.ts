import { ProviderError } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { NonRetryableError } from './errors.ts';
import { isRetryable } from './runner.ts';

/**
 * Which failures the runner tries again. A package below the pipeline (the
 * channel resolver) cannot throw NonRetryableError, so an error that says
 * `retryable = false` itself fails the job at once: a channel configuration
 * that cannot be read does not fix itself between attempts.
 */
describe('isRetryable', () => {
  it('fails at once on an error that says it is not retryable, and keeps retrying everything else as before', () => {
    class UnreadableConfig extends Error {
      readonly retryable = false;
    }
    expect(isRetryable(new UnreadableConfig('Style guide v2: it cannot be read'))).toBe(false);
    expect(isRetryable(new NonRetryableError('no'))).toBe(false);
    expect(isRetryable(Object.assign(new Error('flaky'), { retryable: true }))).toBe(true);
    expect(isRetryable(new Error('transient'))).toBe(true);
    expect(isRetryable(new ProviderError('mock', 'busy', true))).toBe(true);
    expect(isRetryable(new ProviderError('mock', 'rejected', false))).toBe(false);
  });
});
