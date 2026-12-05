import { NonRetryableError, type StageContext } from '@docengine/pipeline';
import { getEffectiveGuide } from '../channel/service.ts';
import { castIndex, type RenderSource } from '../stage/inputs.ts';
import { storyCast } from '../stage/plan.ts';
import { visualPolicy } from '../visual-policy.ts';
import { SAMPLE_FIXTURES, type SampleJobInput } from './contract.ts';
import { linesOf, sampleRenderInputs } from './inputs.ts';
import { narrateSample, sampleVoice } from './narration.ts';

/**
 * A sample in the ANIMATION_RENDER job (job.ts asks for it in place of a
 * storyboard version): the channel's newest guide, the fixture narrated now
 * with the channel's voice under the render's cap, the fixture timed on that
 * narration, the channel's cast library index. Everything after this is the
 * render every story goes through.
 */
export async function sampleSource(ctx: StageContext, input: SampleJobInput, fits: (usd: number | null) => Promise<boolean>): Promise<RenderSource> {
  const fixture = SAMPLE_FIXTURES[input.sample.fixture];
  if (ctx.project.channelId !== input.sample.channelId) throw new NonRetryableError("This sample's project is not the channel's sample project");
  // The channel's newest guide version, read now (the sample project is pinned to none: it always shows the channel as it is).
  const guide = await getEffectiveGuide(ctx.db, input.sample.channelId).catch((err: unknown) => {
    throw new NonRetryableError(err instanceof Error ? err.message : String(err));
  });
  const voice = await sampleVoice(ctx.db, ctx.providers.voice, ctx.project.id).catch((err: unknown) => {
    throw new NonRetryableError(err instanceof Error ? err.message : String(err));
  });
  await ctx.progress(`A sample of ${guide.channelSlug} (guide v${guide.version}): "${fixture.title.text}", narrated with ${voice.label}${voice.mock ? ' (MOCK voice: placeholder audio)' : ''}; cap $${input.maxCostUsd}`, {
    sampleId: input.renderId,
    fixture: input.sample.fixture,
    guideVersion: guide.version,
    voice: voice.label,
  });
  const narration = await narrateSample(ctx, { sampleId: input.renderId, lines: linesOf(fixture), voice, fits });
  await ctx.progress(`Narration ${narration.reused ? 'kept from an earlier attempt' : 'made'}: ${(narration.durationMs / 1000).toFixed(1)} s in ${narration.takes} take(s), ${narration.characters} characters`, {
    step: 'voice',
    durationMs: narration.durationMs,
    takes: narration.takes,
    characters: narration.characters,
    reused: narration.reused,
  });
  const cast = storyCast(await castIndex(ctx.db, guide.channelId), visualPolicy(guide.content.profile));
  const inputs = sampleRenderInputs({ fixture, lines: narration.lines, guide, cast, characters: narration.timedCharacters });
  return {
    inputs,
    what: 'the sample',
    narration: async () => ({ bytes: await ctx.providers.storage.get(narration.storageKey), mimeType: narration.mimeType, mock: narration.mock }),
    metadata: { sampleId: input.renderId, sample: { channelId: input.sample.channelId, fixture: input.sample.fixture }, guideVersion: guide.version, narrationAssetId: narration.assetId, voice: narration.voice },
  };
}

/**
 * A sample's job context: every provider call it records (the voice, the art director, the choreographer, the cast's
 * pictures and checks, the look judge) is labelled in the ledger with the sample's id (request.sample), as the look
 * bench labels its calls. Any other job's context is returned as it is.
 */
export function labelSample(ctx: StageContext, sampleId: string | null): StageContext {
  if (!sampleId) return ctx;
  return {
    ...ctx,
    callProvider: (slot, operation, fn, opts = {}) => {
      const r = opts.request;
      const request = r !== null && typeof r === 'object' && !Array.isArray(r) ? { ...r, sample: sampleId } : { sample: sampleId, ...(r === undefined ? {} : { request: r }) };
      return ctx.callProvider(slot, operation, fn, { ...opts, request });
    },
  };
}
