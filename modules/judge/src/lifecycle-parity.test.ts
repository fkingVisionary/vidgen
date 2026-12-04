import { ARCHIVE_CLOSED_EPISODE_STATUSES, STALE_IDEAS_BATCH_MS } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { CLOSED_EPISODE_STATUSES } from './episodes/guard.ts';
import { STALE_BATCH_MS } from './ideas.ts';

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
    expect(STALE_IDEAS_BATCH_MS).toBe(STALE_BATCH_MS);
  });
});
