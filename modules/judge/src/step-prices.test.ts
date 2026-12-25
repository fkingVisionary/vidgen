import { STEP_PRICES_USD, stepAsk, stepPrice, type PricedStep } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { STEP_ESTIMATES_USD } from './budget.ts';

const STEPS = Object.keys(STEP_PRICES_USD) as PricedStep[];

describe('the prices the story pages say before a tap (KI-974)', () => {
  it('are never lower than what the Judge estimates for the same step', () => {
    for (const step of STEPS) {
      const { from, to } = STEP_PRICES_USD[step];
      expect(from, step).toBeGreaterThanOrEqual(STEP_ESTIMATES_USD[step]);
      expect(to, step).toBeGreaterThanOrEqual(from);
    }
  });

  it('are said in plain words', () => {
    expect(STEPS.map((s) => [s, stepPrice(s)])).toEqual([
      ['STORY_MINING', 'about US$2 to 3'],
      ['STORY_ARCHITECTURE', 'about US$1.50'],
      ['SCRIPT', 'about US$2'],
      ['FACT_CHECK', 'about US$0.50'],
    ]);
    const asked = 'Run Story Mining? It costs about US$2 to 3, this step’s usual cost.';
    expect(stepAsk('Run Story Mining', 'STORY_MINING')).toBe(asked);
  });
});
