/**
 * Animation Engine — the library layer (Revision 1): channels with
 * versioned style guides and review notes that become rules (R5), the
 * per-channel cast library generated once and reused (R2), the licensed
 * music library with tone tags and the cue planner that scores a video
 * rather than covering it (R4). On it, the ANIMATION_RENDER job (Phase 1):
 * an approved storyboard version choreographed (one AI call per section),
 * staged, rendered, scored, mixed, checked and stored as an MP4.
 */
export { libraryAssetKey, storeLibraryAsset, type StoreLibraryAsset } from './assets.ts';
export { libraryCaller, type CallProvider } from './ledger.ts';
export { askRedraw, askedOf, triedOf } from './cast/asked.ts';
export { GuideRuleConflictError, guideContent, ruleIdFor, tonesAllowed, trackEligible, withRule } from './channel/guide.ts';
export {
  addGuideRule,
  checkProfileReferences,
  profileReferenceProblems,
  setChannelEra,
  setModernAnchors,
  type ModernAnchorsSet,
  setChannelProfile,
  setScriptStyle,
  addReviewNote,
  convertNoteToRule,
  createChannel,
  dismissReviewNote,
  findChannel,
  getEffectiveGuide,
  listReviewNotes,
  projectGuide,
  setProjectChannel,
  type EffectiveGuide,
  type ProfileReferenceProblems,
  type ProfileSet,
} from './channel/service.ts';
export {
  CHANNEL_LIST_INCLUDE,
  archiveBlockers,
  archiveCancels,
  assertAutonomyAllowed,
  channelListFilter,
  loadChannelView,
  setChannelStatus,
  toChannelListItem,
  type ChannelListFilter,
  type ChannelStatusSet,
} from './channel/lifecycle.ts';
export { MODERN_CANDIDATE_ROLE, MODERN_DRAW_MAX_COST_USD, MODERN_FIGURES, MODERN_PERIOD, MODERN_PLACES, drawModernCandidates, isModernCandidate, modernAnchorsView, pickModernAnchors, type DrawModernOptions, type ModernAnchorsPicked } from './channel/modern-anchors.ts';
export { seedAnimationLibrary } from './channel/seed.ts';
export { SAY_WHAT_SEED_ACTOR, SAY_WHAT_VISUAL_PRESET, brandRoot, seedSayWhat, type SayWhatSeeded, type SayWhatSeedResult, type SayWhatSkipped, type SeedSayWhatOptions } from './channel/say-what-seed.ts';
export { CastPromptError, castSeed, characterPrompt, defaultLikenessRule, isCorePose, nameWordsIn, poseDescription, posePrompt, propPrompt, setPrompt, type CastPrompt } from './cast/prompts.ts';
export { CastLibrary, cropToFrame, type CastLibraryDeps, type Ensured, type TrialDrawing, type TrialItem } from './cast/service.ts';
export { CAST_IMPORT_SELECT, PAINTED_ROW_FREES_KEY, PRESENTER_CAST_ROLE, VECTOR_MASTER_IMPORT, importPresenterMaster, isImportedVectorMaster, type CastImportProbe, type PresenterImport } from './cast/import.ts';
export { AudioMeasureError, measureAudio, parseLoudnorm, type AudioMeasurement } from './music/measure.ts';
export { DownloadRefusedError, MAX_TRACK_BYTES, REFUSED_STATUSES, TrackImportError, eligibleTracks, importTrack, tagTrack, type MusicLibraryDeps, type TrackSource } from './music/library.ts';
export { EMPORIUM_ALBUM_NAMES, EMPORIUM_ARTIST, EMPORIUM_LICENCE, EMPORIUM_PAGE, EMPORIUM_TRACKS, EMPORIUM_WAV_BYTES_PER_SECOND, emporiumAttribution, emporiumBytes, emporiumFileName, emporiumImport, listedMs, type EmporiumAlbum, type EmporiumTrack } from './music/emporium.ts';
export { musicLevelsOf, planMusicCues, purposeFromBeat, resolvePurposes, sceneTones, type CuePlan, type CuePlanOptions, type CueScene, type CueTrack, type CueWord } from './music/cues.ts';
// The ANIMATION_RENDER job (Phase 1): choreographer, scene planning, render-spec assembly, render, mix and checks.
export { ActorOutput, CameraOutput, ChoreographyOutput, NewCharacterOutput, NewItemOutput, NewPoseOutput, PopOutput, PropOutput, SceneOutput, ShapeOutput } from './stage/schemas.ts';
export { needOfPath, spritePath, type CastIndex, type CastNeed, type PlanContext, type ShotInput, type StageWord, type SubjectInput } from './stage/types.ts';
export {
  DOCUMENT_PROP,
  ILLUSTRATION_LABEL,
  basisOfSubject,
  castKeyOf,
  characterNeedOf,
  checkNewCast,
  choreographed,
  figureValue,
  genericFigureOf,
  mappedScene,
  planScenes,
  routeOf,
  setNeedOf,
  simpleStaging,
  stageFromChoreography,
  wordsOver,
  type PlannedScene,
  type SceneRoute,
} from './stage/plan.ts';
export { ensureMotion, finalizeStage, spritesOf, withoutMissing, type MotionFix } from './stage/motion.ts';
export { CHOREOGRAPHY_PROMPT_VERSION, castBrief, choreographyPrompt, choreographySystemPrompt, shotBrief } from './stage/prompts.ts';
export { NARRATION_FILE, TITLE_CARD_MS, TRANSITION_MS, assembleSpec, renderLookOf, tileShots, type AssembledSpec, type SpecScene } from './stage/spec.ts';
export { castIndex, loadRenderInputs, sections, type RenderInputs } from './stage/inputs.ts';
export { CHOREOGRAPHY_MAX_TOKENS, aiCallUsd, estimateRender, expectedNeeds, type RenderEstimate } from './stage/estimate.ts';
export { DEFAULT_ANIMATION_RENDER_CONFIG, INTERRUPTED_NOTE, NARRATOR_DIR, createAnimationRenderStage, mascotDownloads, narrationArgs, summaryOf, type AnimationRenderConfig } from './stage/job.ts';
export { CHUNK_PREFIX, CHUNK_TTL_MS, chunkKey, deleteChunks, storageChunkStore, sweepChunks } from './stage/chunk-store.ts';
// The render's checks that only inform (never counted in checksPassed, never a failed check to the Judge: KI-320).
export { INFORMATION_CHECKS } from './sfx/checks.ts';
// The sound effects library, for the episode's title flash (SW-033): its whooshes, impacts and sting.
export { ensureSounds, type EnsuredSounds, type SoundFile, type SoundLibraryDeps, type SoundScope } from './sfx/library.ts';
// How long such a sound is waited for, and whether a failure is the file storage's own (KI-969, KI-970).
export { SOUND_ASKS, ServiceWait, storageFailed } from './stage/service-wait.ts';
export { SFX_CACHE_VERSION, sfxCacheKey, type PlannedSound } from './sfx/plan.ts';
// The narrator (a profile with visual.narrator): his windows, step-asides, reactions and mouth, and the corner kept clear.
export {
  NARRATOR_ISSUE,
  clearNarratorZone,
  clearOfCornerX,
  cornerOf,
  mouthOffFrames,
  narrate,
  narratorIssueScenes,
  narratorMouth,
  narratorOf,
  narrationLateMs,
  planNarrator,
  presenterCheck,
  presenterReport,
  type ClearedCorner,
  type NarrateInput,
  type Narrated,
  type NarratorPlan,
  type NarratorPlanInput,
  type NarratorScene,
  type NarrationCharacters,
  type PlannedWindow,
} from './stage/narrator.ts';
// A story's own keys, its people on the move, and its drawings cleared of the paper they enclose.
export { storyTag, tagOf } from './stage/story-keys.ts';
export { movingAs, walkFor } from './stage/walking.ts';
export { headedRight } from './stage/heading.ts';
export { drawingGapsOf } from './stage/paper-gaps.ts';
export { AnimationService, toRenderView, type AnimationServiceDeps } from './stage/service.ts';
// The look bench: one channel's look on a fixed fixture, on its own bench channel, under one cap per run.
export { BENCH_CHANNEL, LOOK_BENCH_PROFILES, LookBenchCapError, SAY_WHAT_BENCH_CHANNEL, lookBenchCapRefusal, lookBenchJudgeEstimate, runLookBench, type BenchAnchor, type LookBenchOptions, type LookBenchProfile, type LookBenchProgress, type LookBenchResult } from './bench/look.ts';
export { MODEL_TRIAL_MODELS, SAY_WHAT_MODEL_TRIAL, modelSlug, runModelTrial, trialPicturesPerModel, type ModelTrialCell, type ModelTrialFixture, type ModelTrialOptions, type ModelTrialProgress, type ModelTrialResult } from './bench/models.ts';
// A channel's sample: about 30 seconds of the channel's output, made by the ANIMATION_RENDER job from a fixed story narrated in the job.
export { SAMPLE_DEFAULT_CAP_USD, SAMPLE_FIXTURES, SampleJobInput, isSampleInput, sampleFixtureOf, type SampleFixtureKey } from './sample/contract.ts';
export { SAMPLE_BLOCKING_JOBS, SampleService, StartSampleBody, busyReason, overCap, ownerFailure, sampleCap, type SampleEstimate, type SampleResult, type SampleRunView, type SampleRefusal, type SampleServiceDeps, type SampleStatus, type SampleView } from './sample/service.ts';
export { narrateSample, narrationEstimate, sampleTakes, sampleVoice, voiceUsd, type SampleLine, type SampleNarration, type SampleVoice } from './sample/narration.ts';
export { SAMPLE_LEAD_MS, SAMPLE_TAIL_MS, linesOf, nominalLines, sampleRenderInputs } from './sample/inputs.ts';
// The Sample page's sound preview (SOUND-3): the newest sample mixed again with real sound effects, its cue list under the player.
export { SOUND_PREVIEW_CAP_USD, SoundPreviewJobInput, SoundPreviewService, StartSoundPreviewBody, isSoundPreviewInput, previewEstimateUsd, previewPlan, type SoundPreviewCue, type SoundPreviewRefusal, type SoundPreviewResult, type SoundPreviewRunView, type SoundPreviewServiceDeps, type SoundPreviewStatus, type SoundPreviewView } from './sample/sound-preview.ts';
export { SoundStaging, soundStaging } from './sfx/preview.ts';
