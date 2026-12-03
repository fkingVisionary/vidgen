import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { stagingCases } from './staging.ts';

/**
 * History & Economics (the default profile: its channel and every project in
 * no channel) is staged, cast and priced exactly as before the review fixes of
 * Stage 2B: each case is recomputed and compared byte for byte with what the
 * code built at e1bb416 (history-economics-staging.json, see staging.ts).
 */
const here = dirname(fileURLToPath(import.meta.url));
const golden = JSON.parse(readFileSync(join(here, 'history-economics-staging.json'), 'utf8')) as Record<string, string>;

describe('History & Economics staging, casting and estimates are unchanged', () => {
  const now = stagingCases();
  it('covers the same cases', () => {
    expect(Object.keys(now).sort()).toEqual(Object.keys(golden).sort());
  });
  for (const name of Object.keys(golden)) {
    it(name, () => {
      expect(now[name]).toBe(golden[name]);
    });
  }
});
