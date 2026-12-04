import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ARCHIVE_CLOSED_EPISODE_STATUSES, STALE_IDEAS_BATCH_MS } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { CLOSED_EPISODE_STATUSES } from './episodes/guard.ts';

/**
 * What keeps a channel from being archived is decided below this module (the
 * channel's lifecycle cannot import it), on two facts this module owns: which
 * episode statuses are closed, and after how long a running ideas batch is
 * taken for stopped. The copies must say the same as the originals.
 */
describe('what keeps a channel from being archived', () => {
  it('counts an episode as open exactly when the episode guard does', () => {
    expect([...ARCHIVE_CLOSED_EPISODE_STATUSES].sort()).toEqual([...CLOSED_EPISODE_STATUSES].sort());
  });

  it('takes a running ideas batch for stopped after as long as the Ideas agent does', () => {
    const source = readFileSync(fileURLToPath(new URL('./ideas.ts', import.meta.url)), 'utf8');
    const stated = /const STALE_BATCH_MS = (\d+) \* 60_000;/.exec(source);
    expect(stated, 'STALE_BATCH_MS is no longer stated as minutes × 60_000 in ideas.ts: compare it with STALE_IDEAS_BATCH_MS by hand and update this test').not.toBeNull();
    expect(Number(stated![1]) * 60_000).toBe(STALE_IDEAS_BATCH_MS);
  });
});
