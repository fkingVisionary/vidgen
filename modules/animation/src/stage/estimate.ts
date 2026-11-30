import { CAST_SET_PAINT_SIZE, CAST_SPRITE_SIZE, roundUsd, type Rate } from '@docengine/core';
import type { ProviderSet } from '@docengine/providers';
import { choreographed, simpleStaging } from './plan.ts';
import { choreographyPrompt, choreographySystemPrompt } from './prompts.ts';
import { sections, type RenderInputs } from './inputs.ts';
import type { CastNeed } from './types.ts';

/**
 * The server's estimate of a render, shown before it is confirmed:
 * choreographer calls (one per section with cartoon shots; the prompt's
 * size as input tokens, the output budget as output tokens, at the AI
 * provider's dearest listed model) + the library images it is expected to
 * generate (the simple staging's missing items, plus one pose per new
 * character: the choreographer usually asks for one) × the image price.
 */

/** The output tokens one choreographer call is budgeted (and estimated) at. */
export const CHOREOGRAPHY_MAX_TOKENS = 24_000;

/** One AI call's estimated USD: input from its prompt's length, output at the budget, at the dearest model the provider lists (null: no price). */
export function aiCallUsd(provider: string, rates: readonly Rate[], promptChars: number, outputTokens = CHOREOGRAPHY_MAX_TOKENS): number | null {
  const own = rates.filter((r) => r.provider === provider);
  const dearest = (unit: Rate['unit']) => own.filter((r) => r.unit === unit).sort((a, b) => b.usdPerUnit - a.usdPerUnit)[0];
  const input = dearest('INPUT_TOKENS');
  const output = dearest('OUTPUT_TOKENS');
  if (!input || !output) return null;
  return roundUsd(Math.ceil(promptChars / 4) * input.usdPerUnit + outputTokens * output.usdPerUnit);
}

export interface RenderEstimate {
  stageShots: number;
  mappedShots: number;
  sections: number;
  aiCalls: number;
  aiUsd: number | null;
  newImages: number;
  newSets: number;
  imageUsdEach: number | null;
  imagesUsd: number | null;
  totalUsd: number | null;
}

/** The library images a render is expected to need (deduplicated, missing from the library). */
export function expectedNeeds(inputs: Pick<RenderInputs, 'shots' | 'subjects' | 'words' | 'cast'>): CastNeed[] {
  const needs = new Map<string, CastNeed>();
  for (const shot of inputs.shots.filter(choreographed)) {
    for (const n of simpleStaging(shot, inputs).needs) needs.set(`${n.kind}:${n.key}`, n);
  }
  for (const n of [...needs.values()]) if (n.kind === 'character') needs.set(`pose:${n.key}/talk`, { kind: 'pose', key: `${n.key}/talk`, character: n.key, pose: 'talk', description: null });
  return [...needs.values()];
}

export function estimateRender(inputs: RenderInputs, providers: Pick<ProviderSet, 'ai' | 'image'>, title: string): RenderEstimate {
  const staged = inputs.shots.filter(choreographed);
  const calls = sections(staged);
  const system = choreographySystemPrompt(inputs.guide.content).length;
  let aiUsd: number | null = 0;
  for (const s of calls) {
    const chars = system + choreographyPrompt({ title, section: s.key, shots: s.shots, words: inputs.words, subjects: inputs.subjects, cast: inputs.cast, guide: inputs.guide.content }).length;
    const usd = providers.ai.info.mock ? 0 : aiCallUsd(providers.ai.info.name, providers.ai.info.rates, chars);
    aiUsd = usd === null || aiUsd === null ? null : aiUsd + usd;
  }
  const needs = expectedNeeds(inputs);
  const sets = needs.filter((n) => n.kind === 'set').length;
  const sprites = needs.length - sets;
  const sprite = providers.image.estimateCostUsd(CAST_SPRITE_SIZE).usd;
  const set = providers.image.estimateCostUsd(CAST_SET_PAINT_SIZE).usd;
  const imagesUsd = sprite === null || set === null ? (needs.length ? null : 0) : roundUsd(sprite * sprites + set * sets);
  return {
    stageShots: staged.length,
    mappedShots: inputs.shots.length - staged.length,
    sections: calls.length,
    aiCalls: calls.length,
    aiUsd: aiUsd === null ? null : roundUsd(aiUsd),
    newImages: needs.length,
    newSets: sets,
    imageUsdEach: sprite,
    imagesUsd,
    totalUsd: aiUsd === null || imagesUsd === null ? null : roundUsd(aiUsd + imagesUsd),
  };
}
