import { STORY_LIMITS, STORY_REFERENCE_MINUTES, storyLimitsFor, type MinuteRange, type StoryLimits } from '@docengine/core';
import type { ReasoningEffort } from '@docengine/providers';

/**
 * Story stage settings. Every limit is explicit so cost and depth are
 * predictable.
 */
export interface StoryConfig {
  /** Candidates asked for in the first mining call (removals by the rules leave headroom above the minimum). */
  mineCount: number;
  /** Asked for on top of the shortfall when a second mining call is needed. */
  topUpExtra: number;
  limits: StoryLimits;
  /** Abort a job if its recorded provider cost exceeds this (USD, estimated). */
  maxCostUsd: { mining: number; architecture: number; angles: number };
  /** `review` covers both architecture reviewers (story editor and fact checker). */
  effort: { mine: ReasoningEffort; critic: ReasoningEffort; select: ReasoningEffort; architect: ReasoningEffort; review: ReasoningEffort; opportunities: ReasoningEffort; angles: ReasoningEffort };
  maxTokens: { mine: number; critic: number; select: number; architect: number; review: number; opportunities: number; angles: number };
}

export const DEFAULT_STORY_CONFIG: StoryConfig = {
  mineCount: 24,
  topUpExtra: 4,
  limits: STORY_LIMITS,
  maxCostUsd: { mining: 15, architecture: 10, angles: 5 },
  effort: { mine: 'high', critic: 'high', select: 'high', architect: 'high', review: 'high', opportunities: 'high', angles: 'high' },
  maxTokens: { mine: 64_000, critic: 32_000, select: 16_000, architect: 64_000, review: 64_000, opportunities: 32_000, angles: 32_000 },
};

/**
 * A film of these minutes is short: one story joined from a few of its parts, not a documentary chosen from many. It is
 * the film storyLimitsFor scales for.
 */
export const isShortFilm = (minutes: { max: number }): boolean => minutes.max < STORY_REFERENCE_MINUTES;

/**
 * The story configuration for a production of these minutes (its format's: a single film's total, one story of an
 * anthology): `base` in full for a production of 15 minutes or more, else its pack and selection sizes scaled
 * (storyLimitsFor) and as many candidates mined as the smaller pack needs (its minimum and some headroom). Costs,
 * efforts and token limits are kept. A short film's pack fails only without one part more than its film needs (KI-996):
 * four good parts of a simple true story are a story, and asking again costs a second search and brings padding.
 */
export function scaleStoryConfig(base: StoryConfig, minutes: MinuteRange): StoryConfig {
  const limits = storyLimitsFor(minutes, base.limits);
  if (limits === base.limits) return base;
  limits.candidates.fail = Math.min(limits.candidates.fail, limits.selection.min + 1);
  const factor = Math.min(1, minutes.max / STORY_REFERENCE_MINUTES);
  return { ...base, limits, mineCount: Math.min(base.mineCount, Math.max(limits.candidates.min + base.topUpExtra, Math.round(base.mineCount * factor))) };
}
