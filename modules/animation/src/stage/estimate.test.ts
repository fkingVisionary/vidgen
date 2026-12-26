import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent, roundUsd } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { SAY_WHAT_FIXTURE } from '../bench/fixtures.ts';
import { sfxOf } from '../sfx/prompt.ts';
import { directReviewCalls } from './direct-review.ts';
import { aiCallUsd, choreographyOutputTokens, estimateRender, storyInputs } from './estimate.ts';
import { CHOREOGRAPHY_SHOTS_PER_CALL, callGroups, type RenderInputs } from './inputs.ts';
import { choreographed } from './plan.ts';
import { RESTAGED_CHARS_PER_SHOT, choreographyPrompt, choreographySystemPrompt } from './prompts.ts';

/**
 * KI-982: the price shown before a render counts what a new story's calls say. A shot staged again is told why and is
 * shown the staging it has, which a first staging call does not hold; every other story's price is what it was.
 */
const GUIDE = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const RATES = [
  { provider: 'fake-ai', unit: 'INPUT_TOKENS' as const, usdPerUnit: 1e-6 },
  { provider: 'fake-ai', unit: 'OUTPUT_TOKENS' as const, usdPerUnit: 5e-6 },
];
const providers = {
  ai: { info: { kind: 'AI', name: 'fake-ai', mock: false, rates: RATES } },
  image: {
    info: { kind: 'IMAGE', name: 'priced-image', mock: false, rates: [] },
    defaults: { model: 'priced-model' },
    estimateCostUsd: () => ({ usd: 0.003, source: 'test price' }),
  },
} as unknown as Parameters<typeof estimateRender>[1];

const inputs = (records: ('legacy' | 'guarded' | null)[]) => ({
  shots: SAY_WHAT_FIXTURE.shots,
  subjects: SAY_WHAT_FIXTURE.subjects,
  words: SAY_WHAT_FIXTURE.words,
  cast: { characters: [], props: [], sets: [] },
  guide: { channelId: 'channel', channelSlug: 'say-what', guideId: 'guide', version: 1, content: GUIDE },
  sourced: new Map(),
  emotions: [],
  notes: [],
  story: { projectId: 'b2e1d4c3-9999-4888-8777-666655554444', records },
}) as unknown as RenderInputs;

describe("the price of a new story's calls (KI-982)", () => {
  /** What the director's review adds to a story's estimate, and what it should: his reads, and each call sent back. */
  const added = (given: RenderInputs, newStory: boolean, again: number) => {
    const price = (on: boolean) => estimateRender(given, providers, 'T', on ? { directReview: true } : {}).aiUsd!;
    const own = storyInputs(given);
    const staged = own.shots.filter(choreographed);
    const calls = directReviewCalls(staged.length, CHOREOGRAPHY_SHOTS_PER_CALL, newStory);
    const usd = (chars: number, out: number) => roundUsd(aiCallUsd('fake-ai', RATES, chars, out)!);
    const system = choreographySystemPrompt(GUIDE, newStory).length;
    const { words, subjects, cast } = own;
    const restage = Math.max(...callGroups(staged).map((g) => {
      const ask = choreographyPrompt({
        title: 'T',
        section: g.key,
        shots: g.shots,
        words,
        subjects,
        cast,
        guide: GUIDE,
        newStory,
      });
      const out = choreographyOutputTokens(g.shots.length, sfxOf(GUIDE.profile) !== null);
      return usd(system + ask.length + again * g.shots.length, out);
    }));
    const reads = calls.reads.reduce((sum, r) => sum + usd(r.chars, r.outputTokens), 0);
    expect(calls.sentBackCalls).toBeGreaterThan(0);
    return [price(true) - price(false), reads + restage * calls.sentBackCalls] as const;
  };

  it('a call that stages its shots again is priced with what it says of each besides', () => {
    const [got, want] = added(inputs([]), true, RESTAGED_CHARS_PER_SHOT);
    expect(got).toBeCloseTo(want, 6);
  });

  it("story 1's is priced as it was: as the dearest first staging", () => {
    const [got, want] = added(inputs(['legacy']), false, 0);
    expect(got).toBeCloseTo(want, 6);
  });
});
