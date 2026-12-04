import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Database } from '@docengine/database';
import { ALL_MOCK, createProviders } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import { benchCap } from './cap.ts';
import { runLookBench } from './look.ts';

/** A database that fails the test if anything reads or writes it. */
const untouchable = new Proxy({} as Database, {
  get(_, key) {
    throw new Error(`the database was touched (${String(key)})`);
  },
});

describe('the look bench cap', () => {
  it('runLookBench refuses a cap that is not a number above 0, before anything is done', async () => {
    const outDir = join(tmpdir(), `look-bench-unit-${process.pid}-never-made`);
    for (const maxCostUsd of [Number.NaN, Number('3 dollars'), Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -1, '2' as unknown as number]) {
      await expect(runLookBench({ db: untouchable, providers: createProviders(ALL_MOCK), outDir, profile: 'say-what', maxCostUsd }), String(maxCostUsd)).rejects.toThrow(/^The look bench's cap must be a number of dollars above 0/);
    }
    expect(existsSync(outDir)).toBe(false);
  });

  it('benchCap never allows a call without a price, nor one past the cap (or into what is held back)', async () => {
    const cap = benchCap(untouchable, createProviders(ALL_MOCK), 0.1, null);
    expect(await cap.budget('ai', null)).toBe(false);
    expect(await cap.budget('image', Number.NaN)).toBe(false);
    expect(await cap.budget('image', -0.01)).toBe(false);
    expect(await cap.budget('image', 0.06)).toBe(true);
    cap.holdBack(0.03);
    expect(await cap.budget('ai', 0.02)).toBe(false);
    expect(await cap.budget('ai', 0.01)).toBe(true);
    cap.release();
    expect(await cap.budget('ai', 0.03)).toBe(true);
    expect(await cap.budget('ai', 0.001)).toBe(false);
    expect(cap.spent()).toBeCloseTo(0.1, 9);
    expect(cap.refused()).toEqual([
      { slot: 'ai', usd: null },
      { slot: 'image', usd: Number.NaN },
      { slot: 'image', usd: -0.01 },
      { slot: 'ai', usd: 0.02 },
      { slot: 'ai', usd: 0.001 },
    ]);
  });

  it('benchCap itself refuses such a cap', () => {
    for (const max of [Number.NaN, Number.POSITIVE_INFINITY, 0, -0.5]) expect(() => benchCap(untouchable, createProviders(ALL_MOCK), max, null), String(max)).toThrow(/must be a number of dollars above 0/);
  });
});
