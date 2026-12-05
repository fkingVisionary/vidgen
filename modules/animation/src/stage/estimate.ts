import { CAST_SET_PAINT_SIZE, CAST_SPRITE_SIZE, roundUsd, type Rate } from '@docengine/core';
import type { ImageProvider, ProviderSet } from '@docengine/providers';
import { checksFigures } from '../cast/qa.ts';
import { imageModelOf, qaCallTokens, qaUsd } from '../cast/service.ts';
import { ART_DIRECTION_MAX_TOKENS, artDirectionPrompt, artDirectionSystemPrompt } from './direction.ts';
import { LOOK_BATCH_SCENES } from './look.ts';
import { choreographed, simpleStaging } from './plan.ts';
import { choreographyPrompt, choreographySystemPrompt } from './prompts.ts';
import { callGroups, type RenderInputs } from './inputs.ts';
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

/**
 * The output tokens a choreographer call is ESTIMATED at, per shot it stages
 * (thinking included; the budget above is only the cap). Estimating every call
 * at the cap made the estimate several times what renders spend.
 */
export const CHOREOGRAPHY_TOKENS_PER_SHOT = 2_400;
export const choreographyOutputTokens = (shots: number) => Math.min(CHOREOGRAPHY_MAX_TOKENS, Math.max(4_000, shots * CHOREOGRAPHY_TOKENS_PER_SHOT));

/** One AI call's estimated USD: input from its prompt's length, output at the budget, at the dearest model the provider lists (null: no price). */
export function aiCallUsd(provider: string, rates: readonly Rate[], promptChars: number, outputTokens = CHOREOGRAPHY_MAX_TOKENS, model?: string): number | null {
  const own = rates.filter((r) => r.provider === provider);
  // The model the call runs on when it is listed (pricing every call at the dearest listed model made the estimate
  // about three times the spend and refused long videos); else the dearest, to stay on the safe side.
  const dearest = (unit: Rate['unit']) => (model ? own.find((r) => r.model === model && r.unit === unit) : undefined) ?? own.filter((r) => r.unit === unit).sort((a, b) => b.usdPerUnit - a.usdPerUnit)[0];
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

/** The library images a render is expected to need (deduplicated, missing from the library), under the guide's visual policy when given. */
export function expectedNeeds(inputs: Pick<RenderInputs, 'shots' | 'subjects' | 'words' | 'cast'> & { guide?: Pick<RenderInputs['guide'], 'content'> }): CastNeed[] {
  const needs = new Map<string, CastNeed>();
  const ctx = { subjects: inputs.subjects, words: inputs.words, cast: inputs.cast, guide: inputs.guide?.content ?? null };
  for (const shot of inputs.shots.filter(choreographed)) {
    for (const n of simpleStaging(shot, ctx).needs) needs.set(`${n.kind}:${n.key}`, n);
  }
  for (const n of [...needs.values()]) if (n.kind === 'character') needs.set(`pose:${n.key}/talk`, { kind: 'pose', key: `${n.key}/talk`, character: n.key, pose: 'talk', description: null });
  return [...needs.values()];
}

/**
 * Why the image model a guide version's cast is drawn with cannot be priced
 * by the image provider (null: it can; a MOCK provider prices everything at
 * $0). The channel's model (its profile's production.imageModel), else the
 * provider's default, is named.
 */
export function unpricedImageModel(guide: Pick<RenderInputs['guide'], 'content'>, image: Pick<ImageProvider, 'info' | 'defaults' | 'estimateCostUsd'>): string | null {
  if (image.info.mock) return null;
  const own = imageModelOf(guide);
  const model = own ?? image.defaults.model;
  const unpriced = [CAST_SPRITE_SIZE, CAST_SET_PAINT_SIZE].some((size) => image.estimateCostUsd({ ...size, model }).usd === null);
  if (!unpriced) return null;
  const priced = [...new Set(image.info.rates.filter((r) => r.unit === 'IMAGES' && r.model).map((r) => r.model!))];
  const whose = own ? `the channel's image model "${model}" (its profile's production.imageModel)` : `the image provider's default model "${model}"`;
  return `The render cannot be priced: ${whose} has no price with the ${image.info.name} image provider${priced.length ? ` (priced: ${priced.join(', ')})` : ''}, and a render whose picture spend cannot be bounded is not started`;
}

/**
 * Revision 2 adds, all priced the same way: the art director's call, one
 * vision QA call per expected new picture (regenerations are paid from the
 * ceiling's headroom), the contact-sheet review, the look judge's batches
 * (two rounds at most) and one re-staging choreography call.
 */
export function estimateRender(inputs: Omit<RenderInputs, 'storyboard'>, providers: Pick<ProviderSet, 'ai' | 'image'>, title: string, opts: { qaModel?: string; model?: string } = {}): RenderEstimate {
  const staged = inputs.shots.filter(choreographed);
  const calls = callGroups(staged);
  const system = choreographySystemPrompt(inputs.guide.content).length;
  const mock = providers.ai.info.mock;
  let aiUsd: number | null = 0;
  const add = (usd: number | null) => (aiUsd = usd === null || aiUsd === null ? null : aiUsd + usd);
  let dearestChoreography = 0;
  for (const s of calls) {
    const chars = system + choreographyPrompt({ title, section: s.key, shots: s.shots, words: inputs.words, subjects: inputs.subjects, cast: inputs.cast, guide: inputs.guide.content }).length;
    const usd = mock ? 0 : aiCallUsd(providers.ai.info.name, providers.ai.info.rates, chars, choreographyOutputTokens(s.shots.length), opts.model);
    dearestChoreography = Math.max(dearestChoreography, usd ?? 0);
    add(usd);
  }
  const needs = expectedNeeds(inputs);
  const period = title;
  const direction = artDirectionSystemPrompt(inputs.guide.content, { character: true, set: true }).length + artDirectionPrompt({ title, period, shots: inputs.shots, words: inputs.words, subjects: inputs.subjects, cast: inputs.cast }).length;
  add(mock ? 0 : aiCallUsd(providers.ai.info.name, providers.ai.info.rates, direction + 2 * 6400, ART_DIRECTION_MAX_TOKENS, opts.model));
  const qa = qaUsd(providers.ai.info, opts.qaModel, qaCallTokens(3, 6000));
  // Where a figure's QA is also shown its face enlarged and asked for its build and drawing defects (the anchors are
  // style only), its call carries one more image and a longer prompt. History & Economics has none: priced as it was.
  const figures = needs.filter((n) => checksFigures(inputs.guide.content, n.kind)).length;
  const qaFigure = figures ? qaUsd(providers.ai.info, opts.qaModel, qaCallTokens(4, 9000)) : 0;
  add(qa === null || qaFigure === null ? null : figures ? qa * (needs.length - figures) + qaFigure * figures : qa * needs.length);
  add(qaUsd(providers.ai.info, opts.qaModel, qaCallTokens(2, 6000)));
  const lookBatches = Math.ceil(inputs.shots.length / LOOK_BATCH_SCENES);
  const look = qaUsd(providers.ai.info, opts.qaModel, qaCallTokens(1 + 2 * LOOK_BATCH_SCENES, 4000));
  add(look === null ? null : look * lookBatches * 2);
  add(dearestChoreography);
  const sets = needs.filter((n) => n.kind === 'set').length;
  const sprites = needs.length - sets;
  // Priced at the channel's image model when its profile names one (else the provider's default). A model without a
  // price leaves the render unpriced whatever the expected image count: the choreographer may still ask for pictures,
  // and a picture without a price could not be kept under the ceiling.
  const model = imageModelOf(inputs.guide);
  const sprite = providers.image.estimateCostUsd({ ...CAST_SPRITE_SIZE, ...(model ? { model } : {}) }).usd;
  const set = providers.image.estimateCostUsd({ ...CAST_SET_PAINT_SIZE, ...(model ? { model } : {}) }).usd;
  const imagesUsd = sprite === null || set === null ? null : roundUsd(sprite * sprites + set * sets);
  return {
    stageShots: staged.length,
    mappedShots: inputs.shots.length - staged.length,
    sections: calls.length,
    aiCalls: calls.length + 1 + needs.length + 1 + 2 * Math.ceil(inputs.shots.length / LOOK_BATCH_SCENES) + (calls.length ? 1 : 0),
    aiUsd: aiUsd === null ? null : roundUsd(aiUsd),
    newImages: needs.length,
    newSets: sets,
    imageUsdEach: sprite,
    imagesUsd,
    totalUsd: aiUsd === null || imagesUsd === null ? null : roundUsd(aiUsd + imagesUsd),
  };
}
