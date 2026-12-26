import { CAST_SET_PAINT_SIZE, CAST_SPRITE_SIZE, roundUsd, type Rate } from '@docengine/core';
import type { ImageProvider, ProviderSet } from '@docengine/providers';
import { checksFigures } from '../cast/qa.ts';
import { imageModelOf, qaCallTokens, qaUsd } from '../cast/service.ts';
import { artDirectionMaxTokens, artDirectionPrompt, artDirectionSystemPrompt } from './direction.ts';
import { LOOK_BATCH_SCENES } from './look.ts';
import { SECOND_MEMBERS_MAX, SECOND_MEMBER_POSES, addsPeople, choreographed, extraPeopleOf, groupSubject, simpleStaging } from './plan.ts';
import { RESTAGED_CHARS_PER_SHOT, choreographyPrompt, choreographySystemPrompt } from './prompts.ts';
import { AMBIENCE_LOOP_SECONDS, SPOT_SECONDS, sfxOf } from '../sfx/prompt.ts';
import { FLAIR_KINDS, FLAIR_LENGTH, flairOf } from '../sfx/flair.ts';
import { CHOREOGRAPHY_SHOTS_PER_CALL, callGroups, type RenderInputs } from './inputs.ts';
import { cartoonWithoutGuide, stagingRules, visualPolicy } from '../visual-policy.ts';
import { kindDrawingsAtMost } from './kinds.ts';
import { directReviewCalls } from './direct-review.ts';
import { afterSetsHeard } from './state.ts';
import { decideStoryKeys, isNewStory, ownCast } from './story-keys.ts';
import type { CastNeed } from './types.ts';

/**
 * The server's estimate of a render, shown before it is confirmed:
 * choreographer calls (one per section with cartoon shots; the prompt's
 * size as input tokens, the output budget as output tokens, at the AI
 * provider's dearest listed model) + the library images it is expected to
 * generate (the simple staging's missing items, plus one pose per new
 * character: the choreographer usually asks for one, and where every shot
 * shows people the most people the choreographer may add: extraNeeds) × the
 * image price.
 */

/** The output tokens one choreographer call is budgeted (and estimated) at. */
export const CHOREOGRAPHY_MAX_TOKENS = 24_000;

/**
 * The output tokens a choreographer call is ESTIMATED at, per shot it stages
 * (thinking included; the budget above is only the cap). Estimating every call
 * at the cap made the estimate several times what renders spend.
 */
export const CHOREOGRAPHY_TOKENS_PER_SHOT = 2_400;
/** The output tokens a scene's sound adds to the choreographer's answer (a channel with sound effects only). */
export const SFX_TOKENS_PER_SHOT = 150;
export const choreographyOutputTokens = (shots: number, sound = false) => Math.min(CHOREOGRAPHY_MAX_TOKENS, Math.max(4_000, shots * (CHOREOGRAPHY_TOKENS_PER_SHOT + (sound ? SFX_TOKENS_PER_SHOT : 0))));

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
  /** A channel with sound effects only: the most its sounds can cost (nothing reused yet), in totalUsd too. */
  sfxUsd?: number;
}

/** Ambience beds a story's sound estimate allows a minute (a place change every 30 s). */
export const SFX_BEDS_PER_MINUTE = 2;

/**
 * The most a story's sound effects can cost before any is reused: two beds
 * and the channel's spot effects a minute, every spot long (0 for a provider
 * that prices none: it makes none). With SOUND-3's levels (sfx/flair.ts):
 * the same, plus the whoosh and the impact once (two short sounds a render).
 */
export function sfxUpperUsd(inputs: Pick<RenderInputs, 'shots' | 'guide'>, voice?: { soundEffectUsd?: (seconds: number) => number | null }): number {
  const sfx = sfxOf(inputs.guide.content.profile);
  if (!sfx || !inputs.shots.length || !voice?.soundEffectUsd) return 0;
  const ms = Math.max(...inputs.shots.map((s) => s.endMs)) - Math.min(...inputs.shots.map((s) => s.startMs));
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  // With SOUND-3's levels the whoosh and the impact are two short sounds a render, reused for each.
  const flair = flairOf(sfx);
  const seconds = minutes * (SFX_BEDS_PER_MINUTE * AMBIENCE_LOOP_SECONDS + sfx.spot.maxPerMinute * SPOT_SECONDS.long) + (flair && sfx.spot.maxPerMinute > 0 ? FLAIR_KINDS.length * SPOT_SECONDS[FLAIR_LENGTH.whoosh] : 0);
  return roundUsd(voice.soundEffectUsd(seconds) ?? 0);
}

/**
 * KEYGUARD-1 (KI-895): the inputs as the story's render will see them, so the estimate counts what the render will draw.
 * A story that keeps its own drawings sees only the rows under its tag: a new story's people, places and things count
 * as new pictures, whatever the channel's library holds under their plain keys. Decided as the render decides it
 * (decideStoryKeys) from what the inputs carry of the story; `kept`: the story's kept cast plan where the caller read
 * it (null: none). Inputs that carry no story (a sample, a test's), a library already scoped, or `keyGuard` 'off': as
 * they are.
 */
export function storyInputs<T extends Pick<RenderInputs, 'cast'> & { story?: RenderInputs['story'] }>(inputs: T, opts: { keyGuard?: 'on' | 'off'; kept?: { guard?: string | undefined } | null } = {}): T {
  if (!inputs.story || opts.keyGuard === 'off' || inputs.cast.keys) return inputs;
  const keys = decideStoryKeys({ projectId: inputs.story.projectId, sample: false, kept: opts.kept ?? null, records: inputs.story.records });
  return { ...inputs, cast: ownCast(keys, inputs.cast) };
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
 * The people the choreographer may add where every shot shows people (SW-031), as the estimate counts them
 * (PILOT-FIX-6, KI-649): the render's most (extraPeopleOf its choreographed shots, up to six on a long story), each a
 * new generic person and one pose, as any new character is counted, with their asset QA. A render that adds fewer
 * spends less. None where nobody may be added: every other channel's estimate is what it was.
 */
export function extraNeeds(inputs: Pick<RenderInputs, 'shots'> & { guide?: Pick<RenderInputs['guide'], 'content'> }): CastNeed[] {
  if (!inputs.guide || !addsPeople(inputs.guide.content)) return [];
  return Array.from({ length: extraPeopleOf(inputs.shots.filter(choreographed).length) }, (_, i): CastNeed[] => {
    const key = `extra-person-${i + 1}`;
    return [
      { kind: 'character', key, spec: { key, name: `Extra person ${i + 1}`, description: 'a generic person a shot needs', role: 'an onlooker', basis: 'GENERIC', costume: 'plain clothes', features: 'a plain face' } },
      { kind: 'pose', key: `${key}/talk`, character: key, pose: 'talk', description: null },
    ];
  }).flat();
}

/**
 * The second members a render may draw for a group a shot needs two of (GROUP-1, KI-834), as the estimate counts them:
 * one for each group subject its choreographed shots show, at most SECOND_MEMBERS_MAX, each a new person and
 * SECOND_MEMBER_POSES poses. A render that draws fewer spends less. None where nobody may be added, or no shot shows a
 * group: every other render's estimate is what it was.
 */
export function secondMemberNeeds(inputs: Pick<RenderInputs, 'shots' | 'subjects'> & { guide?: Pick<RenderInputs['guide'], 'content'> }): CastNeed[] {
  if (!inputs.guide || !addsPeople(inputs.guide.content)) return [];
  const subjects = new Map(inputs.subjects.map((s) => [s.key, s]));
  const groups = new Set(inputs.shots.filter(choreographed).flatMap((s) => s.subjects.map((x) => x.subjectKey).filter((k) => groupSubject(subjects.get(k)))));
  return Array.from({ length: Math.min(SECOND_MEMBERS_MAX, groups.size) }, (_, i): CastNeed[] => {
    const key = `second-member-${i + 1}`;
    return [
      { kind: 'character', key, spec: { key, name: `Second member ${i + 1}`, description: 'a second person of a group a shot needs two of', role: 'a member of a group', basis: 'GENERIC', costume: 'the clothes of the group', features: 'another build and face' } },
      ...Array.from({ length: SECOND_MEMBER_POSES }, (_, k): CastNeed => ({ kind: 'pose', key: `${key}/pose-${k + 1}`, character: key, pose: `pose-${k + 1}`, description: null })),
    ];
  }).flat();
}

/**
 * The estimate allows one more pose to draw for this many choreographed shots (KI-978). Story 1's fourth render lost 35
 * stagings of a pose in its 107 shots for want of a drawing, and a pose staged in several shots is drawn once.
 */
export const SHOTS_A_STAGED_POSE = 4;

/**
 * The poses the scenes will stage without having asked for them (askForStagedPoses, KI-978), as the estimate counts
 * them: one in SHOTS_A_STAGED_POSE choreographed shots, each a picture with its asset QA. None where the channel has no
 * staging rules: such a pose is dropped there, and the estimate is what it was.
 */
export function stagedPoseNeeds(
  inputs: Pick<RenderInputs, 'shots'> & { guide?: Pick<RenderInputs['guide'], 'content'> },
): CastNeed[] {
  if (!stagingRules(inputs.guide?.content.profile)) return [];
  const length = Math.ceil(inputs.shots.filter(choreographed).length / SHOTS_A_STAGED_POSE);
  const character = 'staged-pose';
  return Array.from({ length }, (_, i) => `pose-${i + 1}`).map((pose): CastNeed => {
    return { kind: 'pose', key: `${character}/${pose}`, character, pose, description: null };
  });
}

/**
 * The pictures of places as the story left them a render may paint (STATE-1, KI-836), as the estimate counts them:
 * afterSetsHeard over its choreographed shots, each a set painted from its place's picture, with its asset QA. None
 * where the channel's look stages no such pictures: every other channel's estimate is what it was.
 */
export function afterSetNeeds(inputs: Pick<RenderInputs, 'shots' | 'words'> & { guide?: Pick<RenderInputs['guide'], 'content'> }): CastNeed[] {
  if (!inputs.guide || !cartoonWithoutGuide(visualPolicy(inputs.guide.content.profile))) return [];
  return Array.from({ length: afterSetsHeard(inputs.shots.filter(choreographed), inputs.words) }, (_, i): CastNeed => {
    const key = `after-set-${i + 1}`;
    return { kind: 'set', key, spec: { key, name: `A place as the story left it ${i + 1}`, description: 'a place as the story left it' } };
  });
}

/**
 * The drawings of the story's own things a render's plan may add (KIND-1, KI-838), as the estimate counts them: for
 * each large kind of which its storyboard has several things, all but one, at most KIND_DRAWINGS_MAX, each a new prop
 * with its asset QA. A render that adds fewer spends less; one whose storyboard has none is estimated as before.
 */
export function kindDrawingNeeds(inputs: Pick<RenderInputs, 'subjects'>): CastNeed[] {
  return Array.from({ length: kindDrawingsAtMost(inputs.subjects) }, (_, i): CastNeed => {
    const key = `own-thing-${i + 1}`;
    return { kind: 'prop', key, spec: { key, name: `One of the story's own things ${i + 1}`, description: 'a drawing of one of the story\'s own things' } };
  });
}

/**
 * The drawings the owner asked for again (KI-966), as the estimate counts them: each one more picture with its asset QA.
 * The library's own that the story does not use are counted too (which of them it uses is settled by the render): none
 * where the library keeps each story's drawings apart. None asked for: the estimate is what it was.
 */
export function askedNeeds(inputs: Pick<RenderInputs, 'cast'>): CastNeed[] {
  return (inputs.cast.asked ?? []).map(({ kind, key }): CastNeed => {
    if (kind === 'pose') return { kind, key, character: key.split('/')[0]!, pose: key.split('/')[1] ?? 'talk', description: null };
    if (kind === 'character') return { kind, key, spec: { key, name: key, description: 'a drawing asked for again', role: 'a person of the story', basis: 'GENERIC', costume: 'as drawn', features: 'as drawn' } };
    return { kind, key, spec: { key, name: key, description: 'a drawing asked for again' } };
  });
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

/** The most references a person's picture is painted with: a pose's base drawing and the style anchor (`CastLibrary`). */
export const SPRITE_REFERENCES = 2;
/** The most references a place's picture is painted with: its style anchor or the place it is drawn from. */
export const SET_REFERENCES = 1;

/**
 * Revision 2 adds, all priced the same way: the art director's call, one
 * vision QA call per expected new picture (regenerations are paid from the
 * ceiling's headroom), the contact-sheet review, the look judge's batches
 * (two rounds at most) and one re-staging choreography call. With the AI's
 * batch service (SW-044) the choreographer's calls, first staging and
 * re-staging, are priced at the batch price: they are sent as batches. With the director's review on (DIRECT-REVIEW,
 * SW-133) its reads and the most re-staging it may ask for are counted too, at the batch price where there is one.
 */
export function estimateRender(given: Omit<RenderInputs, 'storyboard'>, providers: Pick<ProviderSet, 'ai' | 'image'> & Partial<Pick<ProviderSet, 'voice'>>, title: string, opts: { qaModel?: string; model?: string; directReview?: boolean; keyGuard?: 'on' | 'off'; kept?: { guard?: string | undefined } | null } = {}): RenderEstimate {
  const inputs = storyInputs(given, opts);
  const staged = inputs.shots.filter(choreographed);
  const sound = sfxOf(inputs.guide.content.profile) !== null;
  // STAGEKEEP-1 (KI-896, F11): the estimate is not changed here: it prices a call for every section, though a render
  // that takes kept scenes ('on') asks fewer. A kept story's estimate would count only the shots not taken.
  const calls = callGroups(staged);
  // A new story's calls are worded with more (KI-982), and priced as they are worded.
  const newStory = isNewStory(inputs.cast.keys);
  const system = choreographySystemPrompt(inputs.guide.content, newStory).length;
  const mock = providers.ai.info.mock;
  const batchFactor = providers.ai.batch?.priceFactor ?? 1;
  let aiUsd: number | null = 0;
  const add = (usd: number | null) => (aiUsd = usd === null || aiUsd === null ? null : aiUsd + usd);
  // The dearest call that stages shots again: a call of as many, a new story's with what it adds (KI-982).
  let dearestRestaging = 0;
  for (const s of calls) {
    const chars = system + choreographyPrompt({ title, section: s.key, shots: s.shots, words: inputs.words, subjects: inputs.subjects, cast: inputs.cast, guide: inputs.guide.content, newStory }).length;
    const priced = (length: number): number | null => {
      const { name, rates } = providers.ai.info;
      const out = choreographyOutputTokens(s.shots.length, sound);
      const listed = mock ? 0 : aiCallUsd(name, rates, length, out, opts.model);
      return listed === null ? null : roundUsd(listed * batchFactor);
    };
    const again = newStory ? s.shots.length * RESTAGED_CHARS_PER_SHOT : 0;
    dearestRestaging = Math.max(dearestRestaging, priced(chars + again) ?? 0);
    add(priced(chars));
  }
  // The people the choreographer may add (PILOT-FIX-6), the second members of a group (GROUP-1), the poses staged but
  // not asked for (KI-978) and the places as the story left them (STATE-1) are pictures like the others: their images
  // and QA are counted.
  const needs = [...expectedNeeds(inputs), ...extraNeeds(inputs), ...secondMemberNeeds(inputs), ...stagedPoseNeeds(inputs), ...afterSetNeeds(inputs), ...kindDrawingNeeds(inputs), ...askedNeeds(inputs)];
  const period = title;
  const direction = artDirectionSystemPrompt(inputs.guide.content, { character: true, set: true }).length + artDirectionPrompt({ title, period, shots: inputs.shots, words: inputs.words, subjects: inputs.subjects, cast: inputs.cast, people: !!stagingRules(inputs.guide.content.profile)?.people }).length;
  add(mock ? 0 : aiCallUsd(providers.ai.info.name, providers.ai.info.rates, direction + 2 * 6400, artDirectionMaxTokens(inputs.shots.length), opts.model));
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
  add(dearestRestaging);
  // The director's reads, and its re-staging priced as the dearest call that stages again (a call of as many scenes).
  const director = opts.directReview && !mock ? directReviewCalls(staged.length, CHOREOGRAPHY_SHOTS_PER_CALL, newStory) : { reads: [], sentBackCalls: 0 };
  for (const r of director.reads) {
    const listed = aiCallUsd(providers.ai.info.name, providers.ai.info.rates, r.chars, r.outputTokens, opts.model);
    add(listed === null ? null : roundUsd(listed * batchFactor));
  }
  add(dearestRestaging * director.sentBackCalls);
  const sets = needs.filter((n) => n.kind === 'set').length;
  const sprites = needs.length - sets;
  // Priced at the channel's image model when its profile names one (else the provider's default). A model without a
  // price leaves the render unpriced whatever the expected image count: the choreographer may still ask for pictures,
  // and a picture without a price could not be kept under the ceiling.
  // Each priced with the most references its picture is painted with (KI-679): a model that charges for them (Seedream)
  // costs more than its size price alone.
  const model = imageModelOf(inputs.guide);
  const sprite = providers.image.estimateCostUsd({ ...CAST_SPRITE_SIZE, ...(model ? { model } : {}), references: SPRITE_REFERENCES }).usd;
  const set = providers.image.estimateCostUsd({ ...CAST_SET_PAINT_SIZE, ...(model ? { model } : {}), references: SET_REFERENCES }).usd;
  const imagesUsd = sprite === null || set === null ? null : roundUsd(sprite * sprites + set * sets);
  // A channel with sound effects: their most, in the total (every other channel's estimate is what it was).
  const sfxUsd = sound ? sfxUpperUsd(inputs, providers.voice) : 0;
  return {
    stageShots: staged.length,
    mappedShots: inputs.shots.length - staged.length,
    sections: calls.length,
    aiCalls: calls.length + 1 + needs.length + 1 + 2 * Math.ceil(inputs.shots.length / LOOK_BATCH_SCENES) + (calls.length ? 1 : 0) + director.reads.length + director.sentBackCalls,
    aiUsd: aiUsd === null ? null : roundUsd(aiUsd),
    newImages: needs.length,
    newSets: sets,
    imageUsdEach: sprite,
    imagesUsd,
    totalUsd: aiUsd === null || imagesUsd === null ? null : roundUsd(aiUsd + imagesUsd + sfxUsd),
    ...(sound ? { sfxUsd } : {}),
  };
}
