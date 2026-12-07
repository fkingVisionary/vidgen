import { EPISODE_CAP_LOCKED, EPISODE_STATUSES } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { CAP_UNREADABLE, capChangeRefusal, capRefusal } from './service.ts';
import { CLOSED_STATUSES } from './steps/index.ts';

/**
 * Changing an episode's budget (BUDGET-1): when it is refused, in the owner's words. No database (the route and the
 * service's transaction are in apps/api/src/routes/episode-cap.int.test.ts).
 */

/** The pilot as it stood: US$52.89 spent, US$58.51 committed, an US$88 budget. */
const PILOT = { episodeCapUsd: 88, spentUsd: 52.89, committedUsd: 58.51 };

describe("changing an episode's budget (BUDGET-1)", () => {
  it('is refused once the episode is over, where the Director stops for good, and at no other status', () => {
    expect([...EPISODE_CAP_LOCKED].sort()).toEqual([...CLOSED_STATUSES].sort());
    expect(capRefusal('PUBLISHED')).toBe('This episode is published: its budget can no longer be changed');
    expect(capRefusal('CANCELLED')).toBe('This episode was stopped: its budget can no longer be changed');
    expect(capRefusal('REJECTED')).toBe('This episode was rejected at the final check: its budget can no longer be changed');
    expect(capRefusal('DENIED')).toBe('This episode is over (its theme was turned down): its budget can no longer be changed');
    // At Gate 2, and once approved, a cut can still be sent back, and its fix may need more.
    const open = EPISODE_STATUSES.filter((s) => !CLOSED_STATUSES.includes(s));
    expect(open).toContain('AWAITING_APPROVAL');
    expect(open).toContain('APPROVED');
    for (const s of open) expect(capRefusal(s), s).toBeNull();
  });

  it('raises it, or lowers it as far as what is committed and no lower, saying the lowest it can be', () => {
    expect(capChangeRefusal(140, PILOT)).toBeNull();
    expect(capChangeRefusal(115, PILOT)).toBeNull();
    expect(capChangeRefusal(58.51, PILOT)).toBeNull();
    expect(capChangeRefusal(58.5, PILOT)).toBe(
      'US$58.50 is less than this episode has set aside already (US$52.89 spent, and the most its unfinished parts may still spend): the lowest its budget can be is US$58.51',
    );
    expect(capChangeRefusal(40, PILOT)).toMatch(/^US\$40\.00 is less than .+ the lowest its budget can be is US\$58\.51$/);
    // Committed to the micro-dollar: the lowest is said to the cent above it, and that one is taken.
    const odd = { ...PILOT, committedUsd: 58.510001 };
    expect(capChangeRefusal(58.51, odd)).toMatch(/the lowest its budget can be is US\$58\.52$/);
    expect(capChangeRefusal(58.52, odd)).toBeNull();
  });

  it('says so when the budget asked for is the one it has, and when the budget cannot be read', () => {
    expect(capChangeRefusal(88, PILOT)).toBe("This episode's budget is US$88.00 already: nothing was changed");
    expect(capChangeRefusal(88.000_000_1, PILOT)).toBe("This episode's budget is US$88.00 already: nothing was changed");
    expect(CAP_UNREADABLE).toBe("This episode's budget could not be read, so it cannot be changed until that is fixed");
  });
});
