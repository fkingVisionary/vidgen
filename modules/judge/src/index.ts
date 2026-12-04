/**
 * Studio core (STUDIO_PLAN §2–§4, "L1 Two gates"): the Judge — per-gate
 * rubrics as data, extended by the channel guide's rules; deterministic
 * pre-checks; one structured AI call per judgement through the ledger;
 * append-only judgements — and the autopilot that acts on its verdicts for
 * a channel at L1, within the per-video budget, behind a kill switch.
 */
export { BASE_RUBRICS, rubricFor, stagePresenceRubrics, type StagePresence } from './rubrics.ts';
export { finalizeJudgement, precheck, weightedScore, type FinalVerdict, type GateFacts, type PrecheckResult } from './verdict.ts';
export {
  ANIMATION_CAP_NAMES,
  DEFAULT_VIDEO_CAP_USD,
  PAY_OFF_CHECK_ESTIMATE_USD,
  SEND_BACK_LIMITS,
  STEP_ESTIMATES_USD,
  VIDEO_CAP_NAMES,
  budgetCheck,
  capsFor,
  factCheckEstimateUsd,
  lastFactCheckSpendUsd,
  lastJobSpendUsd,
  packagingBudget,
  packagingEstimateUsd,
  projectCaps,
  sendBackAllowed,
  spentUsd,
  stepEstimateUsd,
  withRenderCap,
  type BudgetCheck,
  type CapSource,
  type JobStep,
  type PaidStep,
  type PlatformCaps,
  type ProjectCaps,
} from './budget.ts';
export { DIGEST_MAX_CHARS, excerpt, loadGateArtifact, renderArtifact, type ArtifactDeps, type GateArtifact } from './artifacts.ts';
export { JUDGE_MAX_TOKENS, JUDGE_PROMPT_VERSION, judgePrompt, judgeSystemPrompt, judgeTask } from './prompts.ts';
export { Judge, JudgeUnavailableError, type JudgeDeps, type JudgeOptions, type JudgementResult } from './judge.ts';
export {
  AUTOPILOT_ACTOR,
  Autopilot,
  GATE_OF_STATUS,
  HUMAN_GATES,
  JUDGE_ACTOR,
  RENDER_ADVICE_EVENT,
  RENDER_ADVICE_RETRY_MS,
  RENDER_ADVICE_TRIES,
  beatsOf,
  briefOf,
  chunksOf,
  effectiveLevel,
  scriptRevisionPath,
  sectionsOf,
  type AutopilotConfig,
  type AutopilotDeps,
  type ScriptRevisionPath,
} from './autopilot.ts';
export { loadJudgePanel, toActionView, toJudgementView } from './views.ts';
export { IDEAS_PROMPT_VERSION, IDEAS_TASK, IdeasOutput, IdeasService, ideaWords, ideasPrompt, ideasSystemPrompt, repeats, toBatchView, toIdeaView, type IdeasDeps } from './ideas.ts';
export { IdeasScheduler, type IdeasSchedulerConfig } from './scheduler.ts';
export {
  LAYOUT_WORDS,
  MASCOT_ROLES,
  MAX_THUMBNAIL_VARIANTS,
  PACKAGE_CHECK_PROMPT_VERSION,
  PACKAGE_CHECK_TASK,
  PACKAGE_PROMPT_VERSION,
  PACKAGE_TASK,
  PackageOutput,
  Packager,
  PayOffOutput,
  THUMBNAIL_REF,
  composeDescription,
  composeMascotReaction,
  composeSubjectDominant,
  composeThumbnail,
  composeThumbnailLayout,
  defaultTitleOf,
  defaultVariantOf,
  mascotAsset,
  packagePrompt,
  packageSystemPrompt,
  payOffCheckOf,
  payOffPrompt,
  payOffSystemPrompt,
  stackedLines,
  thumbLines,
  thumbnailLayoutsFor,
  titleRef,
  toPackageView,
  youtubeChapters,
  type PackagerDeps,
  type PayOffPromptInput,
  type ScriptClaim,
  type ThumbnailInput,
} from './packaging.ts';
export { PublishError, YOUTUBE_SCOPES, YouTubeClient, classify, readState, seal, signState, tokenKey, unseal, type YouTubeConfig } from './youtube.ts';
export { ApprovePublishInput, Publisher, toPublicationView, type ConnectionView, type PublicationView, type PublisherDeps } from './publisher.ts';
// B6: an anthology episode's packaging and publishing (ANTHOLOGY_EPISODES §10): Packager.packageEpisode and
// Publisher.approveEpisode, with the pays-off check, the episode thumbnails, the chapters, the proposed date and the
// streamed upload.
export {
  EPISODE_MIN_TITLES,
  EPISODE_PACKAGE_PROMPT_VERSION,
  EPISODE_PACKAGE_TASK,
  EPISODE_PACKAGING_LEASE_MS,
  EPISODE_TITLE_OPTIONS,
  EpisodePackageOutput,
  PAYS_OFF_VERDICTS,
  SCHEDULE_RULE,
  STICKER_HALO,
  composeEpisodeDescription,
  composeEpisodeThumbnail,
  episodeChapters,
  episodeNames,
  episodePackageOptions,
  episodePackagePrompt,
  episodePackageShortfall,
  episodePackageSystemPrompt,
  episodeVocabulary,
  figuresIn,
  keyArtMoment,
  lastChannelPublishAt,
  loadEpisodeEvidence,
  meanLuma,
  payoffCheck,
  proposeSchedule,
  type CheckedEpisodeOption,
  type EpisodeClaim,
  type EpisodeEvidence,
  type EpisodeMaterial,
  type EpisodeOption,
  type EpisodePackagePromptInput,
  type EpisodePackageView,
  type EpisodeStoryMaterial,
  type EpisodeThumbnail,
  type EpisodeThumbnailInput,
  type ScheduleProposal,
  type StoredEpisodeOption,
} from './packaging.ts';
export type { PublishErrorKind, UploadDetails, UploadFile, UploadRequest } from './youtube.ts';
// B6: what Gate 2 approved for an episode's publication (the upload sends exactly that), and the bound after which an
// upload with no sign of life counts as interrupted.
export { ApprovedEpisodePublication, CHECK_FOR_A_COPY, EPISODE_PUBLICATION_APPROVED, UPLOAD_STALE_MS, approvedEpisodePublication } from './publisher.ts';
