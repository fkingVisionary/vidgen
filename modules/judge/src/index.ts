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
// Anthology episodes (docs/design/ANTHOLOGY_EPISODES.md): the themed pitch, the resurfacing guard, Gate 1 (work package A4).
export { ANTHOLOGY_IDEA_REFUSAL } from './ideas.ts';
export {
  CLOSED_EPISODE_STATUSES,
  GUARD_LEDGER_RULES,
  GUARD_RULES,
  LIVE_CANDIDATE_STATUSES,
  STORY_KEY_MAX,
  THEME_DENIAL_DAYS,
  confirmNewEvidence,
  foundCitation,
  isStrike,
  loadGuardSnapshot,
  newEvidenceIn,
  resurfacingGuard,
  storyKeyOf,
  themeGuard,
  themeKeyOf,
  type EvidenceCheck,
  type GuardAdmission,
  type GuardCandidate,
  type GuardDrop,
  type GuardRule,
  type GuardSnapshot,
  type GuardVerdict,
  type LedgerEntry,
  type NewEvidence,
  type PriorStory,
  type ThemeEntry,
  type ThemeProblem,
} from './episodes/guard.ts';
export {
  EPISODE_PITCH_PROMPT_VERSION,
  EPISODE_PITCH_TASK,
  EpisodePitchResult,
  PITCH_VARIETY,
  PitchGuardDrop,
  THEME_REPEAT_HOLD,
  TOP_UP_STATUSES,
  WEAK_PITCH_HOLD,
  checkVariety,
  createEpisodePitchStage,
  pitchPrompt,
  pitchSystemPrompt,
  rankStories,
  type EpisodePitchStageDeps,
  type PitchPromptInput,
} from './episodes/pitch.ts';
export {
  EPISODE_EVENTS,
  EpisodeService,
  PITCH_HOLD_PREFIX,
  SET_EPISODE_BUDGET,
  frameSlug,
  uuidv7,
  type EnsurePitchedResult,
  type EpisodeServiceDeps,
  type PitchRefusalCode,
  type PitchedEpisode,
  type ThemeDecision,
} from './episodes/service.ts';
