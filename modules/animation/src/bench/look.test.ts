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

  it('benchCap itself refuses such a cap', () => {
    for (const max of [Number.NaN, Number.POSITIVE_INFINITY, 0, -0.5]) expect(() => benchCap(untouchable, createProviders(ALL_MOCK), max, null), String(max)).toThrow(/must be a number of dollars above 0/);
  });
});
