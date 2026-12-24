import { sayWhatGuide } from '@docengine/channel';
import { ChannelStyleGuideContent, NewChannelGuideContent } from '@docengine/core';
import { ALL_MOCK, ANTHROPIC_RATES, ELEVENLABS_PRICES_PER_1K, RunwareImageProvider, createProviders } from '@docengine/providers';
import { describe, expect, it } from 'vitest';
import type { EffectiveGuide } from '../channel/service.ts';
import { estimateRender, secondMemberNeeds } from '../stage/estimate.ts';
import { SAMPLE_DEFAULT_CAP_USD, SAMPLE_FIXTURES, type SampleFixtureKey } from './contract.ts';
import { nominalLines, sampleRenderInputs } from './inputs.ts';

/**
 * A new channel's first sample against its own default limit (KI-903).
 *
 * The sample is refused before the tap when its estimate is over the limit, so the estimate of every fixture, on a
 * channel with nothing drawn yet, has to fit under the default at the prices a deployment pays: the staging on the
 * default model, the picture checks on a small vision model (ANIMATION_QA_MODEL), the drawings on the channel's image
 * model, the voice at its dearest listed price. The figures here are list prices read from the providers' own tables.
 */
const sayWhat = ChannelStyleGuideContent.parse(NewChannelGuideContent.parse(sayWhatGuide()));
const guide = { channelId: 'c', channelSlug: 'say-what', guideId: 'g', version: 1, content: sayWhat } as unknown as EffectiveGuide;
const STAGING_MODEL = 'claude-opus-5-5';
const VISION_MODEL = 'claude-haiku-5-5';

const mock = createProviders(ALL_MOCK);
const ai = { ...mock.ai, info: { ...mock.ai.info, name: 'anthropic', mock: false, rates: ANTHROPIC_RATES }, batch: { priceFactor: 0.5 } };
const image = new RunwareImageProvider({ apiKey: 'not-a-key' });
const inputsOf = (key: SampleFixtureKey) => {
  const fixture = SAMPLE_FIXTURES[key];
  return { fixture, inputs: sampleRenderInputs({ fixture, lines: nominalLines(fixture), guide, cast: { characters: [], props: [], sets: [] } }) };
};
/** The narration at the dearest listed voice price (the sample's own estimate adds the channel's voice at its model's). */
const voiceUsd = (key: SampleFixtureKey) => {
  const characters = (SAMPLE_FIXTURES[key].narration ?? []).reduce((n, l) => n + l.text.length, 0);
  return (characters / 1000) * Math.max(...Object.values(ELEVENLABS_PRICES_PER_1K));
};
const keys = Object.keys(SAMPLE_FIXTURES) as SampleFixtureKey[];

describe("a new channel's first sample against its default limit (KI-903)", () => {
  it.each(keys)('%s: the estimate fits under the default limit with the picture checks on a small vision model', (key) => {
    const { fixture, inputs } = inputsOf(key);
    const e = estimateRender(inputs, { ai, image, voice: mock.voice } as never, fixture.title.text, { model: STAGING_MODEL, qaModel: VISION_MODEL, directReview: true });
    expect(e.totalUsd).not.toBeNull();
    const total = e.totalUsd! + voiceUsd(key);
    expect(total).toBeLessThanOrEqual(SAMPLE_DEFAULT_CAP_USD);
    // Room is left for the sounds and for a redraw or two: the estimate is not at the limit's edge.
    expect(total).toBeLessThanOrEqual(SAMPLE_DEFAULT_CAP_USD * 0.9);
  });

  it.each(keys)("%s: with no vision model named, every picture check is priced at the staging model's price and the estimate is over the limit", (key) => {
    const { fixture, inputs } = inputsOf(key);
    const e = estimateRender(inputs, { ai, image, voice: mock.voice } as never, fixture.title.text, { model: STAGING_MODEL, directReview: true });
    // What a deployment without ANIMATION_QA_MODEL meets: the sample is refused at its default limit until one is set.
    expect(e.totalUsd!).toBeGreaterThan(SAMPLE_DEFAULT_CAP_USD);
  });

  it("the director's read is part of the estimate when it is on", () => {
    const { fixture, inputs } = inputsOf('dancing-plague');
    const opts = { model: STAGING_MODEL, qaModel: VISION_MODEL };
    const off = estimateRender(inputs, { ai, image, voice: mock.voice } as never, fixture.title.text, opts);
    const on = estimateRender(inputs, { ai, image, voice: mock.voice } as never, fixture.title.text, { ...opts, directReview: true });
    expect(on.aiCalls).toBeGreaterThan(off.aiCalls);
    expect(on.totalUsd!).toBeGreaterThan(off.totalUsd!);
  });

  it('counts a crowd at its most: one more person and their poses for each group the sample shows', () => {
    // The largest single part of a short sample's estimate: kept in view so a change to it is a decision, not a drift.
    const { inputs } = inputsOf('dancing-plague');
    const second = secondMemberNeeds(inputs);
    expect(second.filter((n) => n.kind === 'character')).toHaveLength(2);
    expect(second.length).toBe(18);
  });
});
