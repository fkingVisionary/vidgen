import { ChannelProfile, HISTORY_ECONOMICS_PROFILE, type AnimationEstimateView } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { ANIMATION_CAP_NAMES, PAY_OFF_CHECK_ESTIMATE_USD, STEP_ESTIMATES_USD, VIDEO_CAP_NAMES, budgetCheck, capsFor, packagingEstimateUsd, renderMaxCostUsd, withRenderCap } from './budget.ts';

/**
 * Per-channel caps (Stage 2B): a channel's profile may set a lower cap per
 * video and per render; the environment's values stay the platform's
 * ceilings above them. A channel that sets none (History & Economics, every
 * project without a channel) is held to the platform's, as before.
 */

const PLATFORM = { videoUsd: 15, animationUsd: 3 };

describe('capsFor', () => {
  it('gives the platform caps when the channel sets none (the default profile, or no channel)', () => {
    expect(capsFor(HISTORY_ECONOMICS_PROFILE.production, PLATFORM)).toEqual({ videoUsd: 15, video: 'platform', animationUsd: 3, animation: 'platform' });
    expect(capsFor(null, PLATFORM)).toEqual({ videoUsd: 15, video: 'platform', animationUsd: 3, animation: 'platform' });
  });

  it("applies the channel's lower caps and says so", () => {
    const production = ChannelProfile.parse({ production: { videoCapUsd: 6, animationCapUsd: 1.5 } }).production;
    expect(capsFor(production, PLATFORM)).toEqual({ videoUsd: 6, video: 'channel', animationUsd: 1.5, animation: 'channel' });
  });

  it("never lets a channel's cap rise above the platform's ceiling", () => {
    const production = ChannelProfile.parse({ production: { videoCapUsd: 40, animationCapUsd: 10 } }).production;
    expect(capsFor(production, PLATFORM)).toEqual({ videoUsd: 15, video: 'platform', animationUsd: 3, animation: 'platform' });
    // One cap set, the other not: each is bounded on its own.
    expect(capsFor({ videoCapUsd: 4, animationCapUsd: null }, PLATFORM)).toEqual({ videoUsd: 4, video: 'channel', animationUsd: 3, animation: 'platform' });
    // A channel cap equal to the ceiling is the channel's (it set it).
    expect(capsFor({ videoCapUsd: 15, animationCapUsd: 3 }, PLATFORM)).toMatchObject({ video: 'channel', animation: 'channel' });
  });
});

describe('budgetCheck names the cap that applied', () => {
  it('names the platform cap by default, word for word as before', () => {
    const over = budgetCheck(13.5, 2, 15, 'the script');
    expect(over.ok).toBe(false);
    expect(!over.ok && over.reason).toBe('the script (about $2.00) would take this video to $15.50, over its budget of $15.00 (STUDIO_MAX_VIDEO_COST_USD; $13.50 spent so far)');
  });

  it("names the channel's cap when it applied", () => {
    const over = budgetCheck(5, 2, 6, 'the script', VIDEO_CAP_NAMES.channel);
    expect(!over.ok && over.reason).toBe("the script (about $2.00) would take this video to $7.00, over its budget of $6.00 (the channel's video cap; $5.00 spent so far)");
    expect(ANIMATION_CAP_NAMES).toEqual({ channel: "the channel's cap per render", platform: 'ANIMATION_MAX_COST_USD' });
  });
});

describe('withRenderCap', () => {
  const estimate = { totalUsd: 0.8, ceilingUsd: 3, blocked: null } as AnimationEstimateView;
  it('leaves the estimate as it is under the platform ceiling', () => {
    expect(withRenderCap(estimate, { animationUsd: 3, animation: 'platform' })).toBe(estimate);
  });
  it("offers the channel's lower cap as the ceiling and blocks an estimate above it", () => {
    expect(withRenderCap(estimate, { animationUsd: 1, animation: 'channel' })).toMatchObject({ ceilingUsd: 1, blocked: null });
    expect(withRenderCap(estimate, { animationUsd: 0.5, animation: 'channel' })).toMatchObject({ ceilingUsd: 0.5, blocked: "This render is estimated at $0.80, more than the most one render may cost on this channel ($0.50): shorten the storyboard, or raise the channel's limit for one render" });
    // A reason the stage already gave is kept, first.
    expect(withRenderCap({ ...estimate, blocked: 'Storyboard v1 is draft' }, { animationUsd: 0.5, animation: 'channel' }).blocked).toBe("Storyboard v1 is draft; This render is estimated at $0.80, more than the most one render may cost on this channel ($0.50): shorten the storyboard, or raise the channel's limit for one render");
  });
});

describe('renderMaxCostUsd', () => {
  it('gives a render what it may spend in whole cents, rounded down: a fractional cap is never passed', () => {
    expect(renderMaxCostUsd(0.555, 0.4)).toBe(0.55);
    expect(renderMaxCostUsd(0.559999, 0.4)).toBe(0.55);
    expect(renderMaxCostUsd(3, 0.8)).toBe(3);
    // Binary fractions: 0.29 × 100 is 28.999…, still 29 cents.
    expect(renderMaxCostUsd(0.29, 0.1)).toBe(0.29);
    expect(renderMaxCostUsd(1.15, 0.1)).toBe(1.15);
  });

  it('never gives less than the estimate (which fits: it was checked), nor rounds a little allowance up to a cent', () => {
    expect(renderMaxCostUsd(0.555, 0.553)).toBe(0.553);
    expect(renderMaxCostUsd(0.555, 0.555)).toBe(0.555);
    expect(renderMaxCostUsd(0.004, 0)).toBe(0);
    expect(renderMaxCostUsd(0.004, 0.003)).toBe(0.003);
  });
});

describe('packagingEstimateUsd', () => {
  it('counts the packaging call, and the pays-off check as a second call for a channel with honest titles', () => {
    expect(packagingEstimateUsd(HISTORY_ECONOMICS_PROFILE.publishing)).toBe(STEP_ESTIMATES_USD.PACKAGE);
    expect(packagingEstimateUsd({ honestTitles: false })).toBe(STEP_ESTIMATES_USD.PACKAGE);
    expect(packagingEstimateUsd({ honestTitles: true })).toBe(STEP_ESTIMATES_USD.PACKAGE + PAY_OFF_CHECK_ESTIMATE_USD);
    expect(budgetCheck(0.6, packagingEstimateUsd({ honestTitles: false }), 1, 'packaging').ok).toBe(true);
    expect(budgetCheck(0.6, packagingEstimateUsd({ honestTitles: true }), 1, 'packaging').ok).toBe(false);
  });
});
