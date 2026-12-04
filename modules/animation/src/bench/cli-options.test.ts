import { describe, expect, it } from 'vitest';
import { lookCliOptions } from './cli-options.ts';

describe('the look bench CLI settings', () => {
  it('defaults to history-economics, not fresh, a $1 cap, MOCK providers', () => {
    expect(lookCliOptions({})).toEqual({ profile: 'history-economics', fresh: false, maxCostUsd: 1, real: false });
    expect(lookCliOptions({ BENCH_MAX_COST_USD: '' }).maxCostUsd).toBe(1);
    expect(lookCliOptions({ BENCH_PROFILE: 'say-what', BENCH_FRESH: '1', BENCH_REAL: '1', BENCH_MAX_COST_USD: '2.5' })).toEqual({ profile: 'say-what', fresh: true, maxCostUsd: 2.5, real: true });
    for (const [raw, usd] of [['3', 3], [' 2 ', 2], ['0.75', 0.75], ['.5', 0.5]] as const) expect(lookCliOptions({ BENCH_MAX_COST_USD: raw }).maxCostUsd, raw).toBe(usd);
  });

  it('refuses a cap that is not a plain number of dollars above 0, and an unknown profile', () => {
    for (const raw of ['3 dollars', '$3', 'NaN', 'Infinity', '-1', '0', '0.0', 'abc', '1e3', '0x10', '1,5', '.']) {
      expect(() => lookCliOptions({ BENCH_MAX_COST_USD: raw }), raw).toThrow(/^BENCH_MAX_COST_USD must be a number of dollars above 0/);
    }
    expect(() => lookCliOptions({ BENCH_PROFILE: 'say-what-production' })).toThrow(/^BENCH_PROFILE must be one of history-economics, say-what/);
  });
});
