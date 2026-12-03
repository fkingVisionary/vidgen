import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { goldenCases } from './cases.ts';

/**
 * History & Economics (the default profile: its channel and every project in
 * no channel) gets exactly the prompts, sprite and set prompts and render
 * spec it got before the channel profile reached the animation engine: each
 * case is recomputed and compared byte for byte with what the code built
 * before (history-economics.json, see cases.ts).
 */
const here = dirname(fileURLToPath(import.meta.url));
const golden = JSON.parse(readFileSync(join(here, 'history-economics.json'), 'utf8')) as Record<string, string>;

describe('History & Economics animation prompts are byte-identical', () => {
  const now = goldenCases();
  it('covers the same cases', () => {
    expect(Object.keys(now).sort()).toEqual(Object.keys(golden).sort());
  });
  for (const name of Object.keys(golden)) {
    it(name, () => {
      expect(now[name]).toBe(golden[name]);
    });
  }
});
