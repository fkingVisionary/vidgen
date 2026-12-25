import { SAY_WHAT_PROFILE_V1 } from '../../../../test/fixtures/say-what-profile.ts';
import { ChannelProfile, EPISODE_LOOPS, RUNTIME_ACTIONS, RuntimeCheck, formatOf, ownerHold, scaledRuntimeWindow, type ChannelFormat, type RuntimeAction } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { DIRECTOR_ACTOR, type ResumeSnap } from './director-ctx.ts';
import type { RecordedCheck } from './production-facts.ts';
import { connectiveMidpointsSec } from './running-order.ts';
import {
  acceptedLength,
  alreadyAccepted,
  coveredBy,
  estimateAction,
  frameCheck,
  isRuntimeAdjustment,
  longestStory,
  measuredAction,
  runtimeAdjustmentsUsed,
  runtimeCheckKey,
  runtimeWindowSec,
  standbyBandSec,
  storyLimit,
  storySec,
  tightenToSec,
  weakestStory,
  type RecordedRuntimeCheck,
  type RuntimeContext,
  type RuntimeStory,
} from './runtime.ts';
import { grantAnswer } from './steps/assembling.ts';
import { ownerAnswer, resumedFor } from './steps/common.ts';
import { TIGHTEN_NOT_OPEN, tightenBudgetHold, tightenGrantOwed, tightenShort } from './steps/runtime-actions.ts';

// The runtime rules on Say What?'s anthology before its title flash (SW-033): their numbers were worked out on its
// 182.5 s frame (the rules are the same with the new opening; running-order.test.ts holds the new midpoints).
const FORMAT: ChannelFormat = formatOf(ChannelProfile.parse(SAY_WHAT_PROFILE_V1), 'ANTHOLOGY');
const FULL = { format: FORMAT, runtimeMinutes: { min: 25, max: 36 } };
const PILOT = { format: FORMAT, runtimeMinutes: { min: 15, max: 21.5 } };
/** An episode pitched with the format's maximum, six stories: 30–43 minutes, its band up to 33.25. */
const SIX = { format: FORMAT, runtimeMinutes: { min: 30, max: 43 } };

const ctx = (settings: typeof FULL, pitchedStories: number, more: Partial<RuntimeContext> = {}): RuntimeContext => ({ settings, pitchedStories, orderVersion: 1, adjustmentsUsed: 0, standby: null, ...more });

/**
 * n stories whose total with the connective midpoints is exactly `totalSec`: K1 the longest (it takes the remainder)
 * and the strongest, Kn the weakest (commission scores 9, 8.5, 8, …).
 */
function totalling(n: number, totalSec: number): RuntimeStory[] {
  const storiesMs = Math.round((totalSec - connectiveMidpointsSec(FORMAT, n)) * 1000);
  const base = Math.floor(storiesMs / n / 1000) * 1000 - 10_000;
  return Array.from({ length: n }, (_, i) => ({ key: `K${i + 1}`, sec: (i === 0 ? storiesMs - base * (n - 1) : base) / 1000, commissionScore: 9 - i / 2 }));
}

const decided = (c: RuntimeCheck) => [c.action, c.target] as [RuntimeAction, string | null];

/** A pilot's three stories: K1 and K2 of `each` seconds, K3 the longest. */
const three = (each: number, longest: number): RuntimeStory[] => [each, each, longest].map((sec, i) => ({ key: `K${i + 1}`, sec, commissionScore: 8 }));

describe('the window', () => {
  it('comes from settings.runtimeMinutes, as the pitch fixed it', () => {
    expect(runtimeWindowSec(FULL)).toEqual({ minSec: 1500, maxSec: 2160 });
    expect(runtimeWindowSec(PILOT)).toEqual({ minSec: 900, maxSec: 1290 });
    expect(PILOT.runtimeMinutes).toEqual(scaledRuntimeWindow(FORMAT, 3));
    expect(SIX.runtimeMinutes).toEqual(scaledRuntimeWindow(FORMAT, 6));
  });
  it('has its standby band at 25% above the floor', () => {
    expect(standbyBandSec(FULL)).toBe(1665);
    expect(standbyBandSec(PILOT)).toBe(997.5);
    expect(standbyBandSec(SIX)).toBe(1995);
  });
  it('allows one story more than pitched, up to the format’s maximum', () => {
    expect(storyLimit(ctx(FULL, 5))).toBe(6);
    expect(storyLimit(ctx(PILOT, 3))).toBe(4);
    expect(storyLimit(ctx(FULL, 6))).toBe(6);
    expect(storyLimit(ctx(SIX, 6))).toBe(6);
    expect(() => storyLimit(ctx({ ...FULL, format: { ...FORMAT, stories: null } }, 5))).toThrow(/only an anthology/);
  });
  it.each([
    [undefined, 'undefined'],
    [null, 'null'],
    [Number.NaN, 'NaN'],
    [Number.POSITIVE_INFINITY, 'Infinity'],
    [0, '0'],
    [-1, '-1'],
    [5.5, '5.5'],
    ['5', '"5"'],
    [[5], '[5]'],
  ])('refuses a pitched count that is not a positive integer, and names it: %o', (value, shown) => {
    // The count is read from event JSON: a missing value or "5" must not pass as a number.
    const bad = ctx(FULL, value as never);
    const message = `pitchedStories is the number of stories the episode was pitched for, a positive integer, not ${shown}`;
    for (const call of [() => storyLimit(bad), () => estimateAction(bad, totalling(5, 1800)), () => measuredAction(bad, totalling(5, 1800)), () => measuredAction(bad, totalling(5, 1400)), () => measuredAction(bad, totalling(6, 2200))]) {
      expect(call).toThrow(RangeError);
      expect(call).toThrow(message);
    }
  });
});

describe('estimateAction (§5.2)', () => {
  it.each([
    // [settings, pitched, stories, totalSec, action, target]
    ['5 stories, below min', FULL, 5, 5, 1499, 'ADD_STORY', null],
    ['5 stories, at min', FULL, 5, 5, 1500, 'STANDBY', null],
    ['5 stories, at the top of the band', FULL, 5, 5, 1665, 'STANDBY', null],
    ['5 stories, just above the band', FULL, 5, 5, 1665.001, 'IN_WINDOW', null],
    ['5 stories, at max', FULL, 5, 5, 2160, 'IN_WINDOW', null],
    ['5 stories, above max', FULL, 5, 5, 2160.001, 'TIGHTEN', 'K1'],
    ['6 stories, below min', FULL, 5, 6, 1499, 'ESCALATE', null],
    ['6 stories, at min', FULL, 5, 6, 1500, 'IN_WINDOW', null],
    ['6 stories, in the band', FULL, 5, 6, 1665, 'IN_WINDOW', null],
    ['6 stories, at max', FULL, 5, 6, 2160, 'IN_WINDOW', null],
    ['6 stories, above max', FULL, 5, 6, 2161, 'DROP', 'K6'],
    ['3-story pilot, below min', PILOT, 3, 3, 899.999, 'ADD_STORY', null],
    ['3-story pilot, at min', PILOT, 3, 3, 900, 'STANDBY', null],
    ['3-story pilot, at the top of the band', PILOT, 3, 3, 997.5, 'STANDBY', null],
    ['3-story pilot, above the band', PILOT, 3, 3, 997.501, 'IN_WINDOW', null],
    ['3-story pilot, at max', PILOT, 3, 3, 1290, 'IN_WINDOW', null],
    ['3-story pilot, above max', PILOT, 3, 3, 1291, 'TIGHTEN', 'K1'],
    ['pilot with a fourth story, below min', PILOT, 3, 4, 899, 'ESCALATE', null],
    ['pilot with a fourth story, in the band', PILOT, 3, 4, 950, 'IN_WINDOW', null],
    ['pilot with a fourth story, at max', PILOT, 3, 4, 1290, 'IN_WINDOW', null],
    ['pilot with a fourth story, above max', PILOT, 3, 4, 1291, 'DROP', 'K4'],
    // Pitched with the format's maximum: no story can be added, so a standby could never be promoted.
    ['pitched 6 of a maximum of 6, below min', SIX, 6, 6, 1799, 'ESCALATE', null],
    ['pitched 6 of a maximum of 6, at min', SIX, 6, 6, 1800, 'IN_WINDOW', null],
    ['pitched 6 of a maximum of 6, in the band', SIX, 6, 6, 1900, 'IN_WINDOW', null],
    ['pitched 6 of a maximum of 6, at the top of the band', SIX, 6, 6, 1995, 'IN_WINDOW', null],
    ['pitched 6 of a maximum of 6, above the band', SIX, 6, 6, 2200, 'IN_WINDOW', null],
    ['pitched 6 of a maximum of 6, above max', SIX, 6, 6, 2581, 'TIGHTEN', 'K1'],
  ] as const)('%s → %s', (_, settings, pitched, n, totalSec, action, target) => {
    const c = estimateAction(ctx(settings, pitched, { orderVersion: 2 }), totalling(n, totalSec));
    expect(decided(c)).toEqual([action, target]);
    expect(c.stage).toBe('ESTIMATE');
    expect(c.orderVersion).toBe(2);
    expect(c.totalSec).toBe(totalSec);
    expect(c.frameSec).toBe(connectiveMidpointsSec(FORMAT, n));
    expect(c.window).toEqual(runtimeWindowSec(settings));
    expect(c.stories).toHaveLength(n);
  });

  it('promotes a held standby rather than adding a story below min, and commissions no second standby in the band', () => {
    expect(decided(estimateAction(ctx(FULL, 5, { standby: 'K7' }), totalling(5, 1400)))).toEqual(['PROMOTE_STANDBY', 'K7']);
    expect(decided(estimateAction(ctx(FULL, 5, { standby: 'K7' }), totalling(5, 1600)))).toEqual(['IN_WINDOW', null]);
  });

  it('escalates below min when the episode was pitched with the format’s maximum', () => {
    expect(decided(estimateAction(ctx(FULL, 6), totalling(6, 1400)))).toEqual(['ESCALATE', null]);
  });

  it('reads the pitched count, not the stories the episode tells now', () => {
    // A five-story episode that added a sixth: with the pitched count the sixth is the "one story more" column.
    expect(decided(estimateAction(ctx(FULL, 5), totalling(6, 1590)))).toEqual(['IN_WINDOW', null]);
    expect(decided(estimateAction(ctx(FULL, 5), totalling(6, 2220)))).toEqual(['DROP', 'K6']);
    expect(decided(measuredAction(ctx(FULL, 5), totalling(6, 2220)))).toEqual(['DROP', 'K6']);
    // A pilot that added its fourth story adds no fifth.
    expect(decided(measuredAction(ctx(PILOT, 3), totalling(4, 850)))).toEqual(['ESCALATE', null]);
  });

  it('commissions a standby while one adjustment is left, and the standby uses none', () => {
    expect(decided(estimateAction(ctx(FULL, 5, { adjustmentsUsed: 1 }), totalling(5, 1600)))).toEqual(['STANDBY', null]);
    // The standby was commissioned: still one adjustment used, so it can be promoted, at ORDERING or at NARRATING.
    const used = runtimeAdjustmentsUsed([
      { key: 'runtime:ESTIMATE:v1:a', action: 'TIGHTEN' },
      { key: 'runtime:ESTIMATE:v2:b', action: 'STANDBY' },
    ]);
    expect(used).toBe(1);
    expect(decided(estimateAction(ctx(FULL, 5, { adjustmentsUsed: used, standby: 'K7' }), totalling(5, 1400)))).toEqual(['PROMOTE_STANDBY', 'K7']);
    expect(decided(measuredAction(ctx(FULL, 5, { adjustmentsUsed: used, standby: 'K7' }), totalling(5, 1450)))).toEqual(['PROMOTE_STANDBY', 'K7']);
  });

  it('escalates once the runtime adjustments are used up, but needs no standby inside the window', () => {
    const used = { adjustmentsUsed: 2 };
    expect(decided(estimateAction(ctx(FULL, 5, used), totalling(5, 1400)))).toEqual(['ESCALATE', null]);
    expect(decided(estimateAction(ctx(FULL, 5, { ...used, standby: 'K7' }), totalling(5, 1400)))).toEqual(['ESCALATE', null]);
    expect(decided(estimateAction(ctx(FULL, 5, used), totalling(5, 2200)))).toEqual(['ESCALATE', null]);
    expect(decided(estimateAction(ctx(FULL, 5, used), totalling(6, 2200)))).toEqual(['ESCALATE', null]);
    expect(decided(estimateAction(ctx(FULL, 5, used), totalling(5, 1600)))).toEqual(['IN_WINDOW', null]);
    expect(decided(estimateAction(ctx(FULL, 5, used), totalling(5, 1800)))).toEqual(['IN_WINDOW', null]);
    expect(decided(estimateAction(ctx(FULL, 5, { adjustmentsUsed: 1 }), totalling(5, 1400)))).toEqual(['ADD_STORY', null]);
  });
});

describe('storySec (§5.6)', () => {
  it('adds the member variant’s fade in and out', () => {
    expect(storySec(300_000)).toBe(300.8);
    expect(storySec(0)).toBe(0.8);
    expect(storySec(1234.4)).toBe(2.034);
    expect(() => storySec(-1)).toThrow(RangeError);
  });
});

describe('measuredAction (§5.6)', () => {
  it.each([
    ['in the window', FULL, 5, 5, null, 1800, 'IN_WINDOW', null],
    ['in the window, a standby held (the Director releases it)', FULL, 5, 5, 'K7', 1800, 'IN_WINDOW', null],
    ['in the window with six stories', FULL, 5, 6, null, 2000, 'IN_WINDOW', null],
    ['below min with a standby', FULL, 5, 5, 'K7', 1450, 'PROMOTE_STANDBY', 'K7'],
    ['below min, no standby, fewer than stories.max', FULL, 5, 5, null, 1450, 'ADD_STORY', null],
    ['below min with stories.max stories', FULL, 5, 6, null, 1450, 'ESCALATE', null],
    ['below min, pitched with stories.max', FULL, 6, 6, null, 1450, 'ESCALATE', null],
    ['above max with six stories', FULL, 5, 6, null, 2200, 'DROP', 'K6'],
    ['above max with five stories', FULL, 5, 5, null, 2200, 'TIGHTEN', 'K1'],
    ['pilot, below min with a standby', PILOT, 3, 3, 'K5', 850, 'PROMOTE_STANDBY', 'K5'],
    ['pilot, below min, three stories', PILOT, 3, 3, null, 850, 'ADD_STORY', null],
    ['pilot, below min, a fourth story added', PILOT, 3, 4, null, 850, 'ESCALATE', null],
    ['pilot, above max, a fourth story added', PILOT, 3, 4, null, 1300, 'DROP', 'K4'],
    ['pilot, above max, three stories', PILOT, 3, 3, null, 1300, 'TIGHTEN', 'K1'],
  ] as const)('%s → %s', (_, settings, pitched, n, standby, totalSec, action, target) => {
    const c = measuredAction(ctx(settings, pitched, { standby, orderVersion: 3 }), totalling(n, totalSec));
    expect(decided(c)).toEqual([action, target]);
    expect(c.stage).toBe('MEASURED');
    expect(c.orderVersion).toBe(3);
    expect(c.totalSec).toBe(totalSec);
    expect(c.frameSec).toBe(connectiveMidpointsSec(FORMAT, n));
  });

  it('treats the window’s edges as inside it', () => {
    expect(measuredAction(ctx(FULL, 5), totalling(5, 1500)).action).toBe('IN_WINDOW');
    expect(measuredAction(ctx(FULL, 5), totalling(5, 2160)).action).toBe('IN_WINDOW');
  });

  it.each([
    ['below min with a standby', 5, 'K7', 1450],
    ['below min, no standby', 5, null, 1450],
    ['above max with six stories', 6, null, 2200],
    ['above max with five stories', 5, null, 2200],
  ] as const)('escalates once the runtime adjustments are used up: %s', (_, n, standby, totalSec) => {
    expect(decided(measuredAction(ctx(FULL, 5, { standby, adjustmentsUsed: 2 }), totalling(n, totalSec)))).toEqual(['ESCALATE', null]);
    expect(decided(measuredAction(ctx(FULL, 5, { standby, adjustmentsUsed: 1 }), totalling(n, totalSec)))[0]).not.toBe('ESCALATE');
  });

  it('stays in the window with the adjustments used up', () => {
    expect(measuredAction(ctx(FULL, 5, { adjustmentsUsed: 2 }), totalling(5, 1800)).action).toBe('IN_WINDOW');
  });
});

describe('a tighten that cannot be made', () => {
  it('escalates, and makes no adjustment, when the longest story cannot lose the excess above the story minimum', () => {
    // A pilot of 600, 600 and 601 s: 1963.5 s against a max of 1290. No cut of one story brings it in.
    const stories = three(600, 601);
    for (const action of [measuredAction, estimateAction]) {
      const c = action(ctx(PILOT, 3), stories);
      expect([c.totalSec, c.window.maxSec]).toEqual([1963.5, 1290]);
      expect(decided(c)).toEqual(['ESCALATE', null]);
      expect(isRuntimeAdjustment(c.action)).toBe(false);
      // Recorded, it uses none of the two adjustments, and the same check after an adjustment is the same.
      expect(runtimeAdjustmentsUsed([{ key: 'runtime:MEASURED:v1:a', action: c.action }])).toBe(0);
      expect(decided(action(ctx(PILOT, 3, { adjustmentsUsed: 1 }), stories))).toEqual(['ESCALATE', null]);
    }
    expect(decided(measuredAction(ctx(FULL, 5), [1, 2, 3, 4, 5].map((i) => ({ key: `K${i}`, sec: 480, commissionScore: 9 - i }))))).toEqual(['ESCALATE', null]);
  });

  it('never tightens a fixed story (storyboarded or rendered, or tightened once in the order): the longest of the others, or ESCALATE when every story is fixed', () => {
    // 400 + 400 + 450 + 162.5 = 1412.5 s against 1290: K3 is the longest, and fixed; K2 loses 122.5 s (to 277 s).
    const stories = three(400, 450).map((s) => (s.key === 'K3' ? { ...s, fixed: true } : s));
    for (const action of [measuredAction, estimateAction]) {
      const c = action(ctx(PILOT, 3), stories);
      // K1 and K2 tie at 400 s: the later candidate key is the longest (longestStory).
      expect(decided(c)).toEqual(['TIGHTEN', 'K2']);
      expect(decided(action(ctx(PILOT, 3), stories.map((s) => ({ ...s, fixed: true }))))).toEqual(['ESCALATE', null]);
    }
    // The longest that may be cut cannot lose the excess above the story minimum: no shorter one can either.
    const long = [{ key: 'K1', sec: 300, commissionScore: 8 }, { key: 'K2', sec: 300, commissionScore: 8 }, { key: 'K3', sec: 700, commissionScore: 8, fixed: true }];
    expect(decided(estimateAction(ctx(PILOT, 3), long))).toEqual(['ESCALATE', null]);
  });

  it('never drops a fixed story either (KI-968): the weakest of the others, or ESCALATE when every story is fixed', () => {
    // K4 is the weakest, and fixed: the weakest of the others is dropped (one story more than pitched).
    const four = [...three(600, 601), { key: 'K4', sec: 600, commissionScore: 7, fixed: true }];
    for (const action of [measuredAction, estimateAction]) {
      const [what, key] = decided(action(ctx(PILOT, 3), four)) as [string, string];
      expect(what).toBe('DROP');
      expect(['K1', 'K2', 'K3']).toContain(key);
      expect(decided(action(ctx(PILOT, 3), four.map((s) => ({ ...s, fixed: true }))))).toEqual(['ESCALATE', null]);
      // Whichever stories are fixed, none of them is ever named.
      for (let mask = 0; mask < 16; mask++) {
        const some = four.map((s, i) => ({ ...s, fixed: (mask & (1 << i)) !== 0 }));
        const [, named] = decided(action(ctx(PILOT, 3), some));
        expect(some.filter((s) => s.fixed).map((s) => s.key)).not.toContain(named);
      }
    }
  });

  it('still drops the weakest of an episode with one story more than pitched, however long its stories', () => {
    const four = [...three(600, 601), { key: 'K4', sec: 600, commissionScore: 7 }];
    expect(decided(measuredAction(ctx(PILOT, 3), four))).toEqual(['DROP', 'K4']);
    expect(decided(estimateAction(ctx(PILOT, 3), four))).toEqual(['DROP', 'K4']);
  });

  it.each([
    // [stage, K1 and K2, K3, the length K3 would be cut to (s), action]: the pilot's max is 1290 s, the minimum 240 s.
    ['ESTIMATE', 443.5, 500, 240.5, 'TIGHTEN'],
    ['ESTIMATE', 443.75, 500, 240, 'TIGHTEN'],
    ['ESTIMATE', 443.76, 500, 239.98, 'ESCALATE'],
    ['ESTIMATE', 444, 500, 239.5, 'ESCALATE'],
    ['MEASURED', 443.35, 500, 240, 'TIGHTEN'],
    ['MEASURED', 443.36, 500, 239.98, 'ESCALATE'],
    ['ESTIMATE', 563.75, 564, 0, 'ESCALATE'],
  ] as const)('tightens down to the story minimum and no further: %s, 2 × %f s and %f s, a cut to %f s → %s', (stage, each, longest, cutTo, action) => {
    const c = (stage === 'ESTIMATE' ? estimateAction : measuredAction)(ctx(PILOT, 3), three(each, longest));
    expect(c.totalSec - c.window.maxSec).toBeCloseTo(longest - (stage === 'MEASURED' ? 0.8 : 0) - cutTo, 6);
    expect(decided(c)).toEqual([action, action === 'TIGHTEN' ? 'K3' : null]);
    if (action === 'TIGHTEN') expect(tightenToSec(c, FORMAT)).toEqual({ sec: Math.floor(cutTo), floorSec: 240, floorHit: false });
  });

  it('never says TIGHTEN for a cut tightenToSec would refuse', () => {
    let [tightened, escalated] = [0, 0];
    for (const stage of ['ESTIMATE', 'MEASURED'] as const) {
      for (let eachMs = 400_000; eachMs <= 460_000; eachMs += 130) {
        for (const longestMs of [500_100, 500_700, 612_345]) {
          const c = (stage === 'ESTIMATE' ? estimateAction : measuredAction)(ctx(PILOT, 3), three(eachMs / 1000, longestMs / 1000));
          if (c.action === 'IN_WINDOW') continue;
          // The cut in whole milliseconds: the longest story's script (its share less the fades) less the excess.
          const cutMs = longestMs - (stage === 'MEASURED' ? 800 : 0) - (2 * eachMs + longestMs + 162_500 - 1_290_000);
          if (cutMs >= 240_000) {
            expect(decided(c)).toEqual(['TIGHTEN', 'K3']);
            expect(tightenToSec(c, FORMAT)).toEqual({ sec: Math.floor(cutMs / 1000), floorSec: 240, floorHit: false });
            tightened++;
          } else {
            expect(decided(c)).toEqual(['ESCALATE', null]);
            escalated++;
          }
        }
      }
    }
    expect(tightened).toBeGreaterThan(500);
    expect(escalated).toBeGreaterThan(500);
  });
});

describe('the runtime adjustments (EPISODE_LOOPS.runtimeAdjustments)', () => {
  it('are adding a story, promoting the standby, dropping a story and tightening one, and nothing else', () => {
    expect(Object.fromEntries(RUNTIME_ACTIONS.map((a) => [a, isRuntimeAdjustment(a)]))).toEqual({
      IN_WINDOW: false,
      STANDBY: false,
      ADD_STORY: true,
      PROMOTE_STANDBY: true,
      TIGHTEN: true,
      DROP: true,
      ESCALATE: false,
    });
  });

  it('do not count an escalation: an episode resumed from one has both adjustments left', () => {
    const recorded: RecordedRuntimeCheck[] = [
      { key: 'runtime:MEASURED:v1:a', action: 'ESCALATE' },
      { key: 'runtime:FRAME:v1:b', action: 'ESCALATE' },
      { key: 'runtime:ESTIMATE:v2:c', action: 'IN_WINDOW' },
    ];
    expect(runtimeAdjustmentsUsed(recorded)).toBe(0);
    const first = measuredAction(ctx(FULL, 5, { adjustmentsUsed: runtimeAdjustmentsUsed(recorded) }), totalling(5, 2200));
    expect(decided(first)).toEqual(['TIGHTEN', 'K1']);
    recorded.push({ key: 'runtime:MEASURED:v2:d', action: first.action });
    expect(runtimeAdjustmentsUsed(recorded)).toBe(1);
    expect(decided(measuredAction(ctx(FULL, 5, { adjustmentsUsed: runtimeAdjustmentsUsed(recorded) }), totalling(5, 2200)))).toEqual(['TIGHTEN', 'K1']);
  });

  it('count each recorded check once', () => {
    const tighten: RecordedRuntimeCheck = { key: 'runtime:MEASURED:v2:d', action: 'TIGHTEN' };
    expect(runtimeAdjustmentsUsed([])).toBe(0);
    expect(runtimeAdjustmentsUsed([tighten, { ...tighten }])).toBe(1);
    expect(runtimeAdjustmentsUsed([tighten, { key: 'runtime:MEASURED:v3:e', action: 'DROP' }, { key: 'runtime:MEASURED:v4:f', action: 'ADD_STORY' }])).toBe(3);
  });

  it('leave out the check being computed, so a replayed check gives the action it gave before', () => {
    const earlier: RecordedRuntimeCheck = { key: runtimeCheckKey('MEASURED', 2, ['va-1', 'va-2']), action: 'TIGHTEN' };
    const key = runtimeCheckKey('MEASURED', 3, ['va-1', 'va-3']);
    const stories = totalling(6, 2200);
    const compute = (recorded: readonly RecordedRuntimeCheck[]) => measuredAction(ctx(FULL, 5, { orderVersion: 3, adjustmentsUsed: runtimeAdjustmentsUsed(recorded, key) }), stories);

    // The second adjustment: the weakest story is dropped, and the check is recorded under its key.
    const first = compute([earlier]);
    expect(decided(first)).toEqual(['DROP', 'K6']);
    const recorded = [earlier, { key, action: first.action }];
    // The Director stopped before it acted and comes round again: the recorded check does not count against itself.
    expect(runtimeAdjustmentsUsed(recorded, key)).toBe(1);
    expect(compute(recorded)).toEqual(first);
    // Counted against itself, the same check would have turned into an escalation.
    expect(runtimeAdjustmentsUsed(recorded)).toBe(EPISODE_LOOPS.runtimeAdjustments);
    expect(decided(measuredAction(ctx(FULL, 5, { orderVersion: 3, adjustmentsUsed: runtimeAdjustmentsUsed(recorded) }), stories))).toEqual(['ESCALATE', null]);
  });
});

describe('frameCheck (§5.6, the frame’s own narration)', () => {
  const stories = [300.8, 310.8, 290.8, 305.8, 295.8].map((sec, i) => ({ key: `K${i + 1}`, sec }));
  it('is IN_WINDOW inside the window, with the frame’s measured length in place of the midpoints', () => {
    const c = frameCheck({ settings: FULL, orderVersion: 4 }, stories, 190.25);
    expect(c).toEqual({
      stage: 'FRAME',
      orderVersion: 4,
      window: { minSec: 1500, maxSec: 2160 },
      totalSec: 1694.25,
      stories,
      frameSec: 190.25,
      action: 'IN_WINDOW',
      target: null,
    });
  });
  it('escalates below or above the window, and makes no adjustment', () => {
    expect(frameCheck({ settings: FULL, orderVersion: 4 }, stories, 0).action).toBe('IN_WINDOW');
    const short = frameCheck({ settings: FULL, orderVersion: 4 }, stories.slice(0, 4), 150);
    const long = frameCheck({ settings: FULL, orderVersion: 4 }, stories, 700);
    expect([short.action, long.action]).toEqual(['ESCALATE', 'ESCALATE']);
    expect([short, long].map((c) => isRuntimeAdjustment(c.action))).toEqual([false, false]);
  });
});

describe('ties', () => {
  it('drops the weakest: the lowest commission score, then the longest, then the later key', () => {
    expect(weakestStory([{ key: 'K1', sec: 300, commissionScore: 7 }, { key: 'K2', sec: 300, commissionScore: 6.5 }]).key).toBe('K2');
    expect(weakestStory([{ key: 'K1', sec: 310, commissionScore: 7 }, { key: 'K2', sec: 300, commissionScore: 7 }]).key).toBe('K1');
    expect(weakestStory([{ key: 'K10', sec: 300, commissionScore: 7 }, { key: 'K2', sec: 300, commissionScore: 7 }]).key).toBe('K10');
  });
  it('tightens the longest: the largest sec, then the lower commission score, then the later key', () => {
    expect(longestStory([{ key: 'K1', sec: 300, commissionScore: 7 }, { key: 'K2', sec: 301, commissionScore: 9 }]).key).toBe('K2');
    expect(longestStory([{ key: 'K1', sec: 300, commissionScore: 7 }, { key: 'K2', sec: 300, commissionScore: 8 }]).key).toBe('K1');
    expect(longestStory([{ key: 'K3', sec: 300, commissionScore: 7 }, { key: 'K2', sec: 300, commissionScore: 7 }]).key).toBe('K3');
  });
  it('gives one action and target whatever order the stories come in', () => {
    const tied = [1, 2, 3, 4, 5, 6].map((i) => ({ key: `K${i}`, sec: i <= 3 ? 340 : 330, commissionScore: i % 2 ? 7 : 8 }));
    const permutations = [tied, [...tied].reverse(), [tied[3]!, tied[0]!, tied[5]!, tied[2]!, tied[1]!, tied[4]!]];
    for (const [n, fn, expected] of [
      [6, measuredAction, ['DROP', 'K3']],
      [5, measuredAction, ['TIGHTEN', 'K3']],
      [6, estimateAction, ['DROP', 'K3']],
    ] as const) {
      for (const stories of permutations) {
        const some = stories.filter((s) => Number(s.key.slice(1)) <= n);
        expect(decided(fn(ctx(FULL, 5), some.map((s) => ({ ...s, sec: s.sec + 60 }))))).toEqual(expected);
      }
    }
  });
});

describe('tightenToSec', () => {
  it('cuts the longest story by the excess over max', () => {
    const c = estimateAction(ctx(FULL, 5), totalling(5, 2200.5));
    expect(c.action).toBe('TIGHTEN');
    const longest = c.stories.find((s) => s.key === c.target)!.sec;
    expect(tightenToSec(c, FORMAT)).toEqual({ sec: Math.floor(longest - 40.5), floorSec: 240, floorHit: false });
  });
  it('takes the fades off a measured share', () => {
    const stories = [400.8, 380.8, 370.8, 360.8, 350.8].map((sec, i) => ({ key: `K${i + 1}`, sec, commissionScore: 8 }));
    const c = measuredAction(ctx(FULL, 5), stories);
    expect(c.totalSec).toBe(2046.5);
    expect(c.action).toBe('IN_WINDOW');
    const long = measuredAction(ctx(FULL, 5), stories.map((s) => ({ ...s, sec: s.sec + 30 })));
    expect([long.action, long.totalSec]).toEqual(['TIGHTEN', 2196.5]);
    expect(tightenToSec(long, FORMAT)).toEqual({ sec: 393, floorSec: 240, floorHit: false });
  });
  it('computes in whole milliseconds: a cut to exactly the minimum is the minimum, not a second less', () => {
    // 443.35 + 443.35 + 500 + 162.5 = 1549.2 s, 259.2 s over the pilot's 1290: 500 less 0.8 s of fades less 259.2 is
    // exactly 240 s, which floating-point seconds make 239.99999999999997.
    const c = measuredAction(ctx(PILOT, 3), three(443.35, 500));
    expect([c.action, c.target, c.totalSec]).toEqual(['TIGHTEN', 'K3', 1549.2]);
    expect(tightenToSec(c, FORMAT)).toEqual({ sec: 240, floorSec: 240, floorHit: false });
    // Above the minimum too: 500.7 − (1293.9 − 1290) is 496.8 s, so 496 and not 495.
    const above = estimateAction(ctx(PILOT, 3), three(315.35, 500.7));
    expect(above.totalSec).toBe(1293.9);
    expect(tightenToSec(above, FORMAT)).toEqual({ sec: 496, floorSec: 240, floorHit: false });
  });
  it('never asks for less than the format’s story minimum, and says when the cut needed is below it', () => {
    // Five stories of one measured length: K5, the lowest score, is the one to tighten.
    const each = (sec: number) => measuredAction(ctx(FULL, 5), [1, 2, 3, 4, 5].map((i) => ({ key: `K${i}`, sec, commissionScore: 9 - i })));
    // 193 s over: the story's 433.3 s of narration less 193 is 240.3, so a cut to the minimum, 240 s, is enough.
    const enough = each(434.1);
    expect([enough.action, enough.target, enough.totalSec]).toEqual(['TIGHTEN', 'K5', 2353]);
    expect(tightenToSec(enough, FORMAT)).toEqual({ sec: 240, floorSec: 240, floorHit: false });
    // 194 s over: the cut needed is to 239 s, below the minimum. The check itself no longer says TIGHTEN.
    const tooMuch = each(434.3);
    expect([tooMuch.action, tooMuch.target, tooMuch.totalSec]).toEqual(['ESCALATE', null, 2354]);
    expect(() => tightenToSec(tooMuch, FORMAT)).toThrow('Only a TIGHTEN check names a story to cut, not ESCALATE');
    // A check that says TIGHTEN all the same (recorded under another rule, or built by hand) is answered with the floor.
    const recorded = RuntimeCheck.parse({ ...tooMuch, action: 'TIGHTEN', target: 'K5' });
    expect(tightenToSec(recorded, FORMAT)).toEqual({ sec: 240, floorSec: 240, floorHit: true });
    // Narration far too long: the excess is more than the whole story.
    const far = RuntimeCheck.parse({ ...each(570.8), action: 'TIGHTEN', target: 'K5' });
    expect(tightenToSec(far, FORMAT)).toEqual({ sec: 240, floorSec: 240, floorHit: true });
    // The minimum is the format's own: stories of 4.5 minutes at least are never cut below 270 s.
    const longer = { ...FORMAT, stories: { ...FORMAT.stories!, minutesEach: { min: 4.5, max: 7 } } };
    expect(tightenToSec(enough, longer)).toEqual({ sec: 270, floorSec: 270, floorHit: true });
    expect(tightenToSec(estimateAction(ctx(FULL, 5), totalling(5, 2200.5)), longer)).toEqual({ sec: 405, floorSec: 270, floorHit: false });
    // And the check computed under that format escalates where the seeded one tightens.
    expect(decided(each(434.1))).toEqual(['TIGHTEN', 'K5']);
    expect(decided(measuredAction(ctx({ ...FULL, format: longer }, 5), [1, 2, 3, 4, 5].map((i) => ({ key: `K${i}`, sec: 434.1, commissionScore: 9 - i }))))).toEqual(['ESCALATE', null]);
  });
  it('refuses a check that tightens nothing, and a format that tells one story', () => {
    expect(() => tightenToSec(estimateAction(ctx(FULL, 5), totalling(5, 1800)), FORMAT)).toThrow(/Only a TIGHTEN/);
    expect(() => tightenToSec(estimateAction(ctx(FULL, 5), totalling(5, 2200.5)), { ...FORMAT, stories: null })).toThrow(/only an anthology/);
  });
});

describe('runtimeCheckKey', () => {
  it('keys a check by its stage, order version and the set of its sources', () => {
    const a = runtimeCheckKey('MEASURED', 3, ['va-2', 'va-1', 'va-3']);
    expect(a).toMatch(/^runtime:MEASURED:v3:[0-9a-f]{64}$/);
    expect(runtimeCheckKey('MEASURED', 3, ['va-3', 'va-1', 'va-2', 'va-1'])).toBe(a);
    expect(runtimeCheckKey('MEASURED', 4, ['va-1', 'va-2', 'va-3'])).not.toBe(a);
    expect(runtimeCheckKey('MEASURED', 3, ['va-1', 'va-2', 'va-4'])).not.toBe(a);
    expect(runtimeCheckKey('FRAME', 3, ['va-1', 'va-2', 'va-3'])).not.toBe(a);
    expect(() => runtimeCheckKey('MEASURED', 0, [])).toThrow(RangeError);
  });
});

/**
 * A story's script cut for the runtime is paid from that story's own cap. Nothing but a grant raises it, and the hold's
 * "go on" granted nothing: every look after it found the same shortfall and raised the same hold again. The choice
 * names what the cut is short of now, and the owner's "go on" grants the story exactly that (applyTighten, once).
 */
describe('a length the owner went on at already (KI-979)', () => {
  // One question was asked up to three times: at the scripts' estimate, the measured stories and the narrated frame.
  const window = { minSec: 900, maxSec: 1290 };
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 25, 10, minute));
  const check = (key: string, totalSec: number, o: { orderVersion?: number; action?: RuntimeAction; minute?: number } = {}): RecordedCheck => ({
    id: `check-${key}`,
    key,
    check: RuntimeCheck.parse({ stage: 'ESTIMATE', orderVersion: o.orderVersion ?? 1, window, totalSec, stories: [{ key: 'K1', sec: totalSec - 100 }], frameSec: 100, action: o.action ?? 'ESCALATE', target: null }),
    standby: null,
    wanted: null,
    tighten: null,
    createdAt: at(o.minute ?? 0),
  });
  const answer = (key: string, o: Partial<ResumeSnap> = {}): ResumeSnap => ({ id: `r-${key}`, action: 'PROCEED', escalationKey: `runtime:${key}`, candidateKey: null, kind: 'runtime', code: 'runtime-window', createdAt: at(30), by: 'owner', ...o });
  const snap = (resumes: ResumeSnap[], orderVersion = 1) => ({ episode: { orderVersion }, resumes });

  it('is the newest check of this running order the owner answered “go on” to', () => {
    const checks = [check('a', 1500), check('b', 1700, { minute: 5 }), check('c', 1800, { minute: 10 })];
    expect(acceptedLength(snap([answer('a')]), { checks })?.totalSec).toBe(1500);
    expect(acceptedLength(snap([answer('b'), answer('a')]), { checks })?.totalSec).toBe(1700);
    // No answer, another running order, "measure again", another hold's answer, a check that asked nothing: none.
    expect(acceptedLength(snap([]), { checks })).toBeNull();
    expect(acceptedLength(snap([answer('a')], 2), { checks })).toBeNull();
    expect(acceptedLength(snap([answer('a', { action: 'CONTINUE' })]), { checks })).toBeNull();
    expect(acceptedLength(snap([answer('a', { escalationKey: 'budget:runtime-add:a' })]), { checks })).toBeNull();
    expect(acceptedLength(snap([answer('a')]), { checks: [check('a', 1500, { action: 'IN_WINDOW' })] })).toBeNull();
    expect(acceptedLength(snap([answer('a')]), { checks: [] })).toBeNull();
    // A hold the Director cleared itself is nobody's yes to a length.
    expect(acceptedLength(snap([answer('a', { by: DIRECTOR_ACTOR })]), { checks })).toBeNull();
  });

  it.each([
    // 25 minutes accepted: a minute, or 5% of it (75 s), whichever is larger, and no further.
    [1500, 1500, true],
    [1500, 1530, true],
    [1500, 1575, true],
    [1500, 1575.001, false],
    [1500, 1620, false],
    // Nearer to the window is less than the owner took; in it, nothing is asked at all.
    [1500, 1300, true],
    [1500, 1290, false],
    [1500, 1100, false],
    // A length that flips to too short is another question; so is the other way round.
    [1500, 880, false],
    [850, 1300, false],
    // Too short: further out is shorter. 5% of 850 s is less than a minute, so the minute counts.
    [850, 895, true],
    [850, 790, true],
    [850, 789.999, false],
  ])('accepted at %d s, now %d s: covered %s', (accepted, now, covered) => {
    expect(coveredBy({ totalSec: accepted, window }, { totalSec: now, window })).toBe(covered);
  });

  it('says so in the words the check is recorded with, and nothing where no accepted length can be read', () => {
    const checks = [check('a', 1500)];
    expect(alreadyAccepted(snap([answer('a')]), { checks }, { totalSec: 1530, window })).toBe('the owner already went on at 25 min');
    expect(alreadyAccepted(snap([answer('a')]), { checks }, { totalSec: 1620, window })).toBeNull();
    expect(alreadyAccepted(snap([]), { checks }, { totalSec: 1500, window })).toBeNull();
  });

  it('never creeps: a check carried on the answer is no answer itself', () => {
    const checks = [check('a', 1500), check('b', 1570, { minute: 5 })];
    expect(alreadyAccepted(snap([answer('a')]), { checks }, { totalSec: 1640, window })).toBeNull();
  });
});

describe("a tighten its story's budget does not cover", () => {
  const step = { key: 'runtime:MEASURED:v2:abc', candidateKey: 'K7', sec: 420 };
  const reason = "Cutting K7's script and narrating it again (about $4.00) would take this video to $17.00, over its budget of $16.00 (the episode's cap per story; $13.00 spent so far)";
  const short = { spentUsd: 13, estimateUsd: 4, capUsd: 16, reason };
  const goOn = (key: string, createdAt = new Date(1000)): ResumeSnap => ({ id: `resume-${key}`, action: 'CONTINUE', escalationKey: key, candidateKey: null, kind: 'budget', code: 'budget', createdAt });

  it('is held with what the cut is short of, to the cent, on a choice that names it', () => {
    const hold = tightenBudgetHold(step, short);
    expect(hold).toEqual({
      kind: 'budget',
      code: 'budget',
      key: 'story-grant:tighten:runtime:MEASURED:v2:abc:K7:16',
      message: `K7's script is to be cut to 420 s for the runtime, and the story's budget does not cover it: ${reason}. Grant the story more to cut it`,
      choices: [{ action: 'CONTINUE', label: 'Grant the story $1.00 and cut it' }],
      numbers: { spentUsd: 13, estimateUsd: 4, capUsd: 16, grantUsd: 1 },
    });
    // What the owner reads: what is short, by how much, and what the tap allows.
    expect(ownerHold({ kind: hold.kind, code: hold.code, message: hold.message, choices: hold.choices, titles: { K7: 'Prohibition in Chicago' } })).toEqual({
      sentence:
        'Shortening the script of “Prohibition in Chicago” so the episode is not too long, and recording its narration again costs about $4, which is $1 more than is left of that story’s share of the budget. “Go on” allows $1 more for this one step, out of the episode’s budget, and starts it.',
      details: null,
      choices: [{ action: 'CONTINUE', label: 'Go on: allow $1 more for this step', aboutUsd: 4 }],
    });
    // A shortfall of a part of a cent is a cent; the raised cap is another hold's key.
    expect(tightenBudgetHold(step, { ...short, spentUsd: 13.004 })).toMatchObject({ choices: [{ label: 'Grant the story $1.01 and cut it' }], numbers: { grantUsd: 1.01 } });
    expect(tightenBudgetHold(step, { ...short, capUsd: 17, spentUsd: 15 }).key).toBe('story-grant:tighten:runtime:MEASURED:v2:abc:K7:17');
  });

  it("“go on” is owed exactly that amount: to this hold alone, and to no hold whose choice names none", () => {
    const hold = tightenBudgetHold(step, short);
    expect(tightenGrantOwed({ resumes: [] }, hold)).toBeNull();
    expect(tightenGrantOwed({ resumes: [goOn(hold.key)] }, hold)).toEqual({ grantUsd: 1, answeredAt: new Date(1000) });
    // The newest answer is the one a grant is booked against (grantedSince): one answer, one grant.
    expect(tightenGrantOwed({ resumes: [goOn(hold.key), goOn(hold.key, new Date(5000))] }, hold)?.answeredAt).toEqual(new Date(5000));
    expect(tightenGrantOwed({ resumes: [goOn('story-grant:tighten:runtime:MEASURED:v2:abc:K7:17')] }, hold)).toBeNull();
    expect(tightenGrantOwed({ resumes: [{ ...goOn(hold.key), action: 'PROCEED' }] }, hold)).toBeNull();
    // A hold whose choice named no amount is owed none.
    expect(tightenGrantOwed({ resumes: [goOn(hold.key)] }, { ...hold, numbers: { spentUsd: 13, estimateUsd: 4, capUsd: 16 } })).toBeNull();
  });

  it('money is granted on the owner’s own tap only: a hold the Director cleared itself grants nothing', () => {
    const hold = tightenBudgetHold(step, short);
    const cleared = (at: Date) => ({ ...goOn(hold.key, at), by: DIRECTOR_ACTOR });
    const tapped = (at: Date) => ({ ...goOn(hold.key, at), by: 'admin' });
    // The Director's clearing alone answers the hold (resumedFor) and is no grant, whichever way a grant is read.
    const only = { resumes: [cleared(new Date(1000))] };
    expect(resumedFor(only, hold.key)).not.toBeNull();
    expect(ownerAnswer(only, hold.key)).toBeNull();
    expect(tightenGrantOwed(only, hold)).toBeNull();
    expect(grantAnswer(only, { grants: [] }, hold.key)).toBeNull();
    // The owner's tap stands beside it, before or after: its own time is the one a grant is booked against.
    for (const resumes of [[tapped(new Date(1000)), cleared(new Date(5000))], [cleared(new Date(500)), tapped(new Date(1000))]]) {
      expect(tightenGrantOwed({ resumes }, hold)).toEqual({ grantUsd: 1, answeredAt: new Date(1000) });
      expect(grantAnswer({ resumes }, { grants: [] }, hold.key)?.createdAt).toEqual(new Date(1000));
    }
    // One tap, one grant.
    expect(grantAnswer({ resumes: [tapped(new Date(1000))] }, { grants: [{ projectId: 'story', usd: 1, holdKey: hold.key, createdAt: new Date(2000) }] }, hold.key)).toBeNull();
  });

  it('KI-937: a story that is not an open member of the budget is not held with a "go on" that changes nothing: the cut is refused', () => {
    expect(tightenShort(step, short, true)).toEqual({ hold: tightenBudgetHold(step, short) });
    const closed = tightenShort(step, short, false);
    expect(closed).toEqual({ refused: TIGHTEN_NOT_OPEN });
    expect(closed).not.toHaveProperty('hold');
    expect(TIGHTEN_NOT_OPEN).toBe("the story's budget does not cover it, and nothing can be granted to a story the episode is no longer making (it is finished or set aside)");
  });
});
