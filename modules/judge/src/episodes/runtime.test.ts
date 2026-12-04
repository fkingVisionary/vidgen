import { SAY_WHAT_PROFILE } from '@docengine/channel';
import { ChannelProfile, RuntimeCheck, formatOf, scaledRuntimeWindow, type ChannelFormat, type RuntimeAction } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { connectiveMidpointsSec } from './running-order.ts';
import {
  estimateAction,
  frameCheck,
  isRuntimeAdjustment,
  longestStory,
  measuredAction,
  runtimeCheckKey,
  runtimeWindowSec,
  standbyBandSec,
  storyLimit,
  storySec,
  tightenToSec,
  weakestStory,
  type RuntimeContext,
  type RuntimeStory,
} from './runtime.ts';

const FORMAT: ChannelFormat = formatOf(ChannelProfile.parse(SAY_WHAT_PROFILE), 'ANTHOLOGY');
const FULL = { format: FORMAT, runtimeMinutes: { min: 25, max: 36 } };
const PILOT = { format: FORMAT, runtimeMinutes: { min: 15, max: 21.5 } };

const ctx = (settings: typeof FULL, storiesTarget: number, more: Partial<RuntimeContext> = {}): RuntimeContext => ({ settings, storiesTarget, orderVersion: 1, adjustmentsUsed: 0, standby: null, ...more });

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

describe('the window', () => {
  it('comes from settings.runtimeMinutes, as the pitch fixed it', () => {
    expect(runtimeWindowSec(FULL)).toEqual({ minSec: 1500, maxSec: 2160 });
    expect(runtimeWindowSec(PILOT)).toEqual({ minSec: 900, maxSec: 1290 });
    expect(PILOT.runtimeMinutes).toEqual(scaledRuntimeWindow(FORMAT, 3));
  });
  it('has its standby band at 25% above the floor', () => {
    expect(standbyBandSec(FULL)).toBe(1665);
    expect(standbyBandSec(PILOT)).toBe(997.5);
  });
  it('allows one story more than pitched, up to the format’s maximum', () => {
    expect(storyLimit(ctx(FULL, 5))).toBe(6);
    expect(storyLimit(ctx(PILOT, 3))).toBe(4);
    expect(storyLimit(ctx(FULL, 6))).toBe(6);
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

  it('counts every action but IN_WINDOW as a runtime adjustment', () => {
    expect(['IN_WINDOW', 'STANDBY', 'ADD_STORY', 'PROMOTE_STANDBY', 'TIGHTEN', 'DROP'].map((a) => isRuntimeAdjustment(a as RuntimeAction))).toEqual([false, true, true, true, true, true]);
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
  it('escalates below or above the window, and spends no adjustment', () => {
    expect(frameCheck({ settings: FULL, orderVersion: 4 }, stories, 0).action).toBe('IN_WINDOW');
    expect(frameCheck({ settings: FULL, orderVersion: 4 }, stories.slice(0, 4), 150).action).toBe('ESCALATE');
    expect(frameCheck({ settings: FULL, orderVersion: 4 }, stories, 700).action).toBe('ESCALATE');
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
    expect(tightenToSec(c)).toBe(Math.floor(longest - 40.5));
  });
  it('takes the fades off a measured share', () => {
    const stories = [400.8, 380.8, 370.8, 360.8, 350.8].map((sec, i) => ({ key: `K${i + 1}`, sec, commissionScore: 8 }));
    const c = measuredAction(ctx(FULL, 5), stories);
    expect(c.totalSec).toBe(2046.5);
    expect(c.action).toBe('IN_WINDOW');
    const long = measuredAction(ctx(FULL, 5), stories.map((s) => ({ ...s, sec: s.sec + 30 })));
    expect([long.action, long.totalSec]).toEqual(['TIGHTEN', 2196.5]);
    expect(tightenToSec(long)).toBe(393);
  });
  it('refuses a check that tightens nothing', () => {
    expect(() => tightenToSec(estimateAction(ctx(FULL, 5), totalling(5, 1800)))).toThrow(/Only a TIGHTEN/);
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
