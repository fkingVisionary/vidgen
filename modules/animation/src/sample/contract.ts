import { z } from 'zod';
import { HISTORY_ECONOMICS_FIXTURE, SAY_WHAT_FIXTURE, type BenchFixture } from '../bench/fixtures.ts';
import type { EffectiveGuide } from '../channel/service.ts';
import { anchorIsStyleOnly, visualPolicy } from '../visual-policy.ts';

/**
 * A channel's sample: about 30 seconds of what the channel's videos look and
 * sound like, made by the production render (the ANIMATION_RENDER job, the
 * same RenderRun every story is rendered by) from a fixed short story: a look
 * bench fixture with its own narration lines. The narration is made in the
 * job with the channel's own voice, exactly as a voice run narrates a script
 * (sample/narration.ts), and the story is then rendered as a storyboard's is:
 * the channel's newest guide, its art director, choreographer, cast library,
 * look judge, narrator on screen, captions, music cues and mix.
 *
 * A sample is a job of the channel's sample project (an archived film, so it
 * is on no board and nothing moves it), told apart by its input's `sample`;
 * it has no storyboard, no voice run and no animation_renders row. Its cap is
 * the render's ceiling (default $3, never above ANIMATION_MAX_COST_USD) and
 * counts every paid call of the job, the voice's included. One at a time, and
 * never while a render of any kind is queued or running.
 */

/** What a sample may spend when the request does not say (USD). */
export const SAMPLE_DEFAULT_CAP_USD = 3;

/** The stories a sample is made of: a look bench fixture with narration lines. */
export const SAMPLE_FIXTURES = {
  'dancing-plague': SAY_WHAT_FIXTURE,
  'tulip-mania': HISTORY_ECONOMICS_FIXTURE,
} as const satisfies Record<string, BenchFixture>;
export type SampleFixtureKey = keyof typeof SAMPLE_FIXTURES;
const FIXTURE_KEYS = Object.keys(SAMPLE_FIXTURES) as [SampleFixtureKey, ...SampleFixtureKey[]];

/**
 * The story a channel's sample tells: the Dancing Plague where the channel's
 * places change with each story (its style anchors are style only: Say
 * What?), Tulip Mania where its anchors are its own places (History &
 * Economics' Haarlem).
 */
export function sampleFixtureOf(guide: Pick<EffectiveGuide, 'content'>): SampleFixtureKey {
  return anchorIsStyleOnly(visualPolicy(guide.content.profile)) ? 'dancing-plague' : 'tulip-mania';
}

/** The ANIMATION_RENDER job's input for a sample (a storyboard's render has storyboardId and version instead of `sample`). */
export const SampleJobInput = z.object({
  /** The sample's id: what its spend (every job of it), its files and its ledger rows are keyed by. */
  renderId: z.uuid(),
  sample: z.object({ channelId: z.uuid(), fixture: z.enum(FIXTURE_KEYS) }),
  maxCostUsd: z.number().positive(),
  /** The estimate shown when it was started (USD; null: unpriced). */
  estimateUsd: z.number().min(0).nullable(),
  requestedBy: z.string().min(1).max(200),
});
export type SampleJobInput = z.infer<typeof SampleJobInput>;

/** Whether a job's input is a sample's (it names one), whatever else it holds. */
export const isSampleInput = (input: unknown): boolean => !!input && typeof input === 'object' && !Array.isArray(input) && 'sample' in input;
