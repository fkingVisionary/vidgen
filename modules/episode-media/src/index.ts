/**
 * An anthology episode's media (docs/design/ANTHOLOGY_EPISODES.md §7–§9): the
 * connective segments, the assembled master and its QA. The three stages run
 * on the episode's frame project; apps/api registers them (behind
 * EPISODES_ENABLED) and the Director queues their jobs.
 */
export { createEpisodeFrameRenderStage, DEFAULT_FRAME_CAP_USD, DEFAULT_MAX_SET_COST_USD, FrameSegmentAssetMeta, STING_LOGO_ROLES, type EpisodeFrameRenderDeps, type SegmentWord } from './frame-render.ts';
export { FRAME_FIX_DIRECTIVES, FRAME_RENDER_VERSION, PRESENTER_SET_NAMES, UNNARRATED_FRAME_RENDER_VERSION, frameRenderVersionOf, parseFrameFixes, type FrameOverrides, type PresenterSetName } from './presenter-spec.ts';
export { selectColdOpenClips, SPOILER_SHARE, type ColdOpenSelection } from './cold-open.ts';
export {
  TITLE_FLASH_BOUNDARY,
  TITLE_FLASH_MAX_PEOPLE,
  TITLE_FLASH_MAX_PROPS,
  TITLE_FLASH_SOUNDS,
  TITLE_FLASH_THEME_KEYS,
  TITLE_FLASH_THEMES,
  TITLE_FLASH_TIMING,
  buildTitleFlashSpec,
  chooseFlashCast,
  chooseTitleFlashTheme,
  titleFlashMs,
  titleFlashSounds,
  type FlashCastChoice,
  type FlashCharacter,
  type FlashProp,
  type FlashSound,
  type FlashWord,
  type TitleFlashInput,
  type TitleFlashSpec,
  type TitleFlashThemeChoice,
  type TitleFlashThemeKey,
} from './title-flash.ts';
export { FLASH_PUBLIC, libraryCastOf, openingStyleOf, storyCastOf, type FlashCastGroup, type FlashFile } from './frame-render-flash.ts';
export { TITLE_PREVIEW_CAP_USD, TITLE_PREVIEW_MAX_CHARS, TitlePreviewJobInput, TitlePreviewRequest, isTitlePreviewInput, titlePreviewLines, titlePreviewSoundsUsd } from './frame-render-preview.ts';
export { ASSEMBLE_STEPS, CutAssemblyRecord, createEpisodeAssembleStage, cutJobPrefix, cutManifestHash, EPISODE_ASSEMBLER_VERSION, type AssembleStep, type EpisodeAssembleDeps } from './assemble.ts';
// CAPS-1 (SW-041): the episode's burned-in captions, and one story previewed with them.
export { CutCaptionBurn, burnKeyOf, captionBurnKey, captionBurnOf, type EpisodeCaptionBurn } from './caption-burn.ts';
export {
  CutMaster,
  CutWatch,
  MASTER_MAX_BYTES,
  MASTER_SCALE,
  UHD_MASTER_CRF,
  UHD_MAX_KBPS,
  UHD_MIN_KBPS,
  WATCH_CRF,
  WATCH_MAX_KBPS,
  cutMasterOf,
  cutWatchOf,
  masterUpscaled,
  masterFor,
  masterMaxrateKbps,
  masterResolutionFor,
  masterResolutionRecorded,
  masterSizeOf,
  masterStreamOf,
  sameMasterSize,
  type EpisodeMaster,
} from './master.ts';
export {
  findStoryCaptionPreview,
  previewStoryCaptions,
  storyCaptionPreviewAsset,
  storyCaptionPreviews,
  storyPreviewAssetId,
  storyPreviewKey,
  type StoryCaptionPreview,
  type StoryCaptionPreviewAsset,
  type StoryPreviews,
  type StoryPreviewSource,
} from './story-preview.ts';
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
