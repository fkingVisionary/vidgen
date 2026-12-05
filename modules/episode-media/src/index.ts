/**
 * An anthology episode's media (docs/design/ANTHOLOGY_EPISODES.md §7–§9): the
 * connective segments, the assembled master and its QA. The three stages run
 * on the episode's frame project; apps/api registers them (behind
 * EPISODES_ENABLED) and the Director queues their jobs.
 */
export { createEpisodeFrameRenderStage, DEFAULT_FRAME_CAP_USD, DEFAULT_MAX_SET_COST_USD, FrameSegmentAssetMeta, STING_LOGO_ROLES, type EpisodeFrameRenderDeps, type SegmentWord } from './frame-render.ts';
export { FRAME_FIX_DIRECTIVES, FRAME_RENDER_VERSION, PRESENTER_SET_NAMES, UNNARRATED_FRAME_RENDER_VERSION, frameRenderVersionOf, parseFrameFixes, type FrameOverrides, type PresenterSetName } from './presenter-spec.ts';
export { selectColdOpenClips, SPOILER_SHARE, type ColdOpenSelection } from './cold-open.ts';
export { ASSEMBLE_STEPS, CutAssemblyRecord, createEpisodeAssembleStage, cutJobPrefix, cutManifestHash, EPISODE_ASSEMBLER_VERSION, type AssembleStep, type EpisodeAssembleDeps } from './assemble.ts';
export {
  AV_TOLERANCE_MS,
  CAPTION_WORDS_TOLERANCE,
  createEpisodeQaStage,
  EPISODE_QA_VERSION,
  PART_LENGTH_MARGIN,
  QA_AREA_CATEGORY,
  QA_AREAS,
  QA_SCORE_USE,
  STORY_LENGTH_FACTORS,
  presenterCoverage,
  type EpisodeQaCheck,
  type EpisodeQaDeps,
  type EpisodeQaFinding,
  type PresenterCoverage,
  type PresenterTime,
  type QaArea,
} from './qa.ts';
export { BRAND_BLOCKING_KINDS, DEFAULT_MAX_REVIEW_COST_USD, EPISODE_QA_NARRATOR_PROMPT_VERSION, EPISODE_QA_PROMPT_VERSION, EPISODE_QA_TASK, NARRATOR_BRAND_RULE, MAX_REVIEW_FRAMES, MAX_REVIEW_SHEETS, VISION_FINDING_KINDS, VisionReviewOutput, type VisionFindingKind } from './vision-review.ts';
