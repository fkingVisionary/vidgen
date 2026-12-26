import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { BrandRegistryError, channelBrandAssets, presenterMascotAssets, type BrandFileRef, type PresenterMascotAssets } from '@docengine/channel';
import {
  honestyLabelsOf,
  AnimationRenderJobInput,
  CastQaRecord,
  PRESENTER_HEAD_EXPRESSIONS,
  PRESENTER_MOUTH_KEYS,
  PRESENTER_POSE_FILES,
  RenderStageParams,
  lookTiersCount,
  lookTiersLine,
  presenterMascotFilesIn,
  roundUsd,
  type AnimationCheck,
  type AnimationPublicFile,
  type AnimationRenderReport,
  type CastPlanReport,
  type ChannelSfx,
  type ChannelStyleGuideContent,
  type CastQaReport,
  type CastReviewReport,
  type LookReviewReport,
  type LookSceneScore,
  type NarratorBox,
  type RenderNarrator,
  type RenderSpec,
  type StoryLookChoice,
} from '@docengine/core';
import type { AnimationRender, Prisma } from '@docengine/database';
import { EVENT, NonRetryableError, askInBatch, isRetryable, partSaved, type StageContext, type StageHandler } from '@docengine/pipeline';
import { ProviderError, buildAssetKey, stopsTheJob, storageUntil, type ObjectGenerationRequest, type ObjectGenerationResult, type ReasoningEffort, type SoundEffectResult, type StorageProvider } from '@docengine/providers';
import { releaseVision, type DepthReader, type GapColour, type GapQuestion, type GapVerdict } from '@docengine/providers/vision';
import { CHUNK_TARGET_MS, meterFrames, mixAudio, muxVideo, probeVideo, renderVideoInChunks, type ChunkedPlanEvent, type LoudnessEnvelope, type MixAudioResult, type MixEffects, type MusicCue as MixCue, type RenderVideoOptions, type RenderVideoResult } from '@docengine/render';
import { StepCheckpoint } from '@docengine/story/shared';
import { z } from 'zod';
import { MODERN_ANCHORS_SUFFIX, loadAnchors, storyAnchors, type LoadedAnchors } from '../cast/anchors.ts';
import { sitsOnASeat, tableDrawnWith } from '../cast/prompts.ts';
import { RECHECK_VERSION, checksFigures, faultClass, forVision } from '../cast/qa.ts';
import { CastBudgetError, CastLibrary, CastPresenterError, CastRejectedError, CastUnpricedError, keptAsOther, markedDefects, qaCallTokens, qaUsd, rejectionReasons, unjudgedWithoutReference, type Ensured, type RecheckResult } from '../cast/service.ts';
import { musicLevelsOf, planMusicCues } from '../music/cues.ts';
import { AUDIO_EXT, narrationArgs, runFfmpeg } from './audio.ts';
import {
  anchorIsStyleOnly,
  cartoonWithoutGuide,
  stagesCharts,
  stagesMaps,
  stagingRules,
  visualPolicy,
  withArticle,
} from '../visual-policy.ts';
import { eligibleTracks } from '../music/library.ts';
import { tracksHeardBefore } from './render-history.ts';
import { INFORMATION_CHECKS, effectCues, flairReport, sfxChecks, type SfxReport } from '../sfx/checks.ts';
import { flairOf, mixEffectsOf, spotsOverSpeech } from '../sfx/flair.ts';
import { saveStorySound, soundStaging, storySoundStaging, type SoundStaging } from '../sfx/preview.ts';
import { SOUND_EFFECT_OPERATION, ensureSounds } from '../sfx/library.ts';
import { planSounds } from '../sfx/plan.ts';
import { ChoreographyWithSoundOutput, ERA_RENDER_PROMPT_SUFFIX, SFX_PROMPT_VERSION, SceneWithSoundOutput, choreographySchema, sfxOf, type SceneSoundOutput } from '../sfx/prompt.ts';
import { CHOREOGRAPHY_SHOTS_PER_CALL, callGroups, loadRenderInputs, type RenderInputs as LoadedRenderInputs, type RenderSource } from './inputs.ts';
import { CHOREOGRAPHY_MAX_TOKENS, aiCallUsd, choreographyOutputTokens } from './estimate.ts';
import {
  artDirectionMaxTokens,
  ART_DIRECTION_PROMPT_VERSION,
  MEMBERS_PROMPT_SUFFIX,
  ART_DIRECTION_TASK,
  ArtDirectionOutput,
  CAST_REVIEW_TASK,
  CastReviewOutput,
  artDirectionPrompt,
  artDirectionSystemPrompt,
  castReviewPrompt,
  castReviewSystemPrompt,
  samePersonDrawn,
  CAST_PLAN_LIMITS_LINE,
  checkCastPlan,
  contactSheet,
  leftOutNote,
  reviewTiles,
  derivedCastPlan,
  periodAs, periodOf,
  planTold,
  unplayedOf,
  type ReviewProp,
  type SheetItem,
} from './direction.ts';
import { DEFAULT_LOOK_THRESHOLD, HEARD_LOOK_SUFFIX, LOOK_PROMPT_VERSION, LOOK_TASK, NARRATOR_MARK_SUFFIX, SPOKEN_LOOK_SUFFIX, askBatches, batches, castDefectNote, castDefectsOf, gradedLight, heardAndShown, lookImages, lookJudgeSchema, lookPrompt, lookPromptVersion, lookSystemPrompt, lookThresholdOf, sceneCast, scoreOf, type BatchAsked, type DefectOutcome, type LookCastDefect, type LookJudgeAnswer, type LookScene } from './look.ts';
import {
  FEW_ASKS,
  PictureFaults,
  SOUND_ASKS,
  ServiceWait,
  SilentCalls,
  answerAgain,
  isPassing,
  isSchemaMismatch,
  orStopped,
  storageFailed,
  type OutlastOptions,
  type PictureAsks,
  type ServiceClock,
} from './service-wait.ts';
import { stillFrames } from './stills.ts';
import { buildScenes, joinCut } from './build.ts';
import { ANCHOR_SET_PATH, bareScenes, spritesOf, withPoseBases } from './motion.ts';
import { cornerLumaOf, cornerOf, lookAwayNote, lookAwayScenes, narrate, narrationLateMs, narratorOf, storyIssues } from './narrator.ts';
import { fileScanChecks, scanStoryFile } from './file-scan.ts';
import { narratorFigure, poseDrawings, type NarratorFigure } from './figure.ts';
import type { LinesMemo } from './lines.ts';
import { LINES, edgeField, setPictureOf, type EdgeField, type SetPicture } from './tangents.ts';
import { NeverBlankError, lostItsSet, ownPlaceProgress, ownPlaceRestaging, plainMapNote, plainMapsProgress, showUnshowableMapsPlain, standsInNote, standsInProgress, unshowableShots, type RejectedSet, type UnshowableShot } from './never-blank.ts';
import { lostToCastNote, shotsOfPeople, withoutLostToCast } from './lost-cast.ts';
import { SURFACES_CLEAR_PROMPT_VERSION, SURFACES_MAX_TOKENS, SURFACES_PROMPT_VERSION, SURFACES_TASK, SurfacesOutput, ambientOf, cleanSurfaces, footOf, storedSurfaces, surfacesClearSystemPrompt, surfacesSystemPrompt, type Ambient, type SetSurfaces } from './surfaces.ts';
import { drawingGapsOf, readCastGaps, type DrawingReader, type GapsDrawing, type GapsRead } from './paper-gaps.ts';
import { GAP_READER_POOL, GAP_READER_SHARE, GAP_READER_TASK, GAP_READER_VERSION, GapReaderBudget, askGapReader, renderSpendOnTask, restOwedUsd } from './gap-reader.ts';
import { ownersAtTheirFloors } from './owners.ts';
import { personSexOf, planSpec, sexClaimOf, sexClaims, withSexChecked } from './sex.ts';
import { pieceSolids, piecesDrawn } from './pieces.ts';
import { eachInPool } from './pool.ts';
import { setPiecesOf, type SetPieces } from './set-pieces.ts';
import { FLYING_KINDS, flightReport, flightsKept, type Flight, type FlightsLost, type SetSky } from './flight.ts';
import { drawnFront, setSkyOf } from './set-sky.ts';
import { EXTRA_PEOPLE_MIN, MAX_PROP_HEIGHT, STAGED_CHARTS_SUFFIX, STAGED_MAPS_SUFFIX, addsPeople, chartMarkOf, choreographed, coherentGroups, extraPeopleOf, genericExtrasOf, groupsCheck, planScenes, posesTold, setNeedOfRow, stagedChart, stagedMap, type PlannedScene } from './plan.ts';
import { basePathOf, headPlaceOf, measurePoses, type FigureSize, type HeadShape, type PoseHead } from './pose-scale.ts';
import { continuityCheck, continuityFlags } from './continuity.ts';
import { inSolids, solidsCheck } from './in-solids.ts';
import { headsCheck, headsOnLines } from './heads.ts';
import { dangerCheck, dangersLeft } from './danger.ts';
import { drawingsOf, movingAs } from './walking.ts';
import { facesOf, headedRight, keepHeaded, type Faces } from './heading.ts';
import { AFTER_SETS_MAX, afterDepthOf, inAfterSets, outOfAfterSets, placeRootOf, placesAfter, stateCheck, withAfterPictures, type PlacesAfter } from './state.ts';
import { SEATED_POSE, type PlacesOf } from './places.ts';
import { inClearedSets, placesWith, setsCleared, setsStaged, setsUndrawn, setsUnpainted, stillPainted } from './set-vehicles.ts';
import { flatTopsOf, type FlatTops } from './prop-tops.ts';
import { FLOOR_Y } from './rules.ts';
import { MAX_LARGE_PROP_HEIGHT, SCALE_PROMPT_SUFFIX, drawnAsOf, largeKindOf, largePropNote, largeSprites } from './scale.ts';
import { sentencesOver } from './aboard.ts';
import { heardOver, type DrawnFill } from './closeups.ts';
import { SHOWN_RESTAGE_MAX, shownCheck, shownFixes, shownFlags, type ShownInput, type ShownKind, type ShownReport } from './shown.ts';
import { drawnFill } from './drawn-fill.ts';
import { thingsAbout } from './framed.ts';
import { KIND_LEFT_OUT_NOTE, KIND_STAND_IN_NOTE, kindsCheck, storyThings } from './kinds.ts';
import { CHOREOGRAPHY_PROMPT_VERSION, STAGING_PROMPT_VERSION, choreographyPrompt, choreographySystemPrompt, toldAsNew, type RestageWhy } from './prompts.ts';
import { askedAmong, askedNow, noteDrawn, ownersNote, type AskedDrawing } from '../cast/asked.ts';
import { KEEP_VERSION, asReused, drawingStands, itemsShown, keptFits, loadKeptCast, saveKeptCast, stagedKeys, stagedSubjects, storyCastBrief, storyCastOfPlan, storyCastOfRender, withStoryCast, type KeptCast, type StoryCast } from './keep.ts';
import { KEEP_STAGING_DEFAULT, KEPT_OLDER, KEPT_SHORT, KEPT_UNREADABLE, KeptTake, STAGE_KEEP_VERSION, artSetKey, emptyTake, flaggedWhy, keptBackOf, keptFirstOf, keptLine, keptOutput, keptSafe, keptWriteStop, lostKept, namedRenderOf, netFailureThrown, readKeptStaging, readKeptStagingOfRender, reasonCounts, saveKeptStaging, sentBack, settledByRound, settledFirst, settledOf, shortOf, keptShownOf, stagingTold, staleWhy, takeKept, takeOfNothing, usesOf, type KeepStagingMode, type KeptDirectorRead, type KeptShot, type KeptStaging, type StagingBasis } from './keep-staging.ts';
import { againFixes, brokenMore, castHelpOf, mapsKeptNote, mendable, placesGone, popFreeSchema, rulesBroken, stagingChecks, stagingFaults, stagedNow, stagingFixes, stagingProblems, surfacesFor, unknownCastOf, withCastFixes, withEarlierNotes, withEmptyPops, type StagingProblem } from './staging.ts';
import { ChoreographyOutput, SceneOutput, type NewPoseOutput } from './schemas.ts';
import { DIRECT_REVIEW_BAR, DIRECT_REVIEW_MAX_TOKENS, DIRECT_REVIEW_PROMPT_VERSION, DIRECT_REVIEW_TASK, DirectReviewOutput, DirectReviewSaved, dangersOf, directReviewCast, directReviewOutputTokens, directReviewPrompt, directReviewSteps, directReviewSystemPrompt, directReviewVersion, namesOf, redirectStep, reviewRuns, reviewStep, seenThere, toRedirect, withRedirected, type DirectReviewShot, type DirectScore, type SeenThere } from './direct-review.ts';
import { CAPTIONS_STAGING_SUFFIX } from './captions.ts';
import { NARRATION_FILE, assembleSpec, captionsBandOf, renderLookOf, renderVariantOf, type AssembledSpec, type SpecScene } from './spec.ts';
import { deleteChunks, storageChunkStore, sweepChunks } from './chunk-store.ts';
import { castKeysCheck, decideStoryKeys, heldDrawings, isNewStory, ownAnswer, ownCast, ownKey, ownNeed, ownPath, ownPlan, ownScene, ownsKey, redirectedIn, taggedRows } from './story-keys.ts';
import { NEW_STORY_SUFFIX, needOfPath, spritePath, type CastIndex, type CastNeed, type CastPlan, type CastPlanCharacter, type ShotInput, type StoryKeys, type SubjectInput } from './types.ts';
import { SampleJobInput, isSampleInput } from '../sample/contract.ts';
import { labelSample, sampleSource } from '../sample/render.ts';
import { runSoundPreview } from '../sample/sound-preview-run.ts';
import { isSoundPreviewInput } from '../sample/sound-preview.ts';

/** What the render reads of its inputs (a sample has no storyboard version). */
type RenderInputs = Omit<LoadedRenderInputs, 'storyboard'>;
/** A storyboard version's render, or a channel's sample (sample/): the same render of a different source. */
type RenderJobInput = AnimationRenderJobInput | SampleJobInput;
const isSample = (input: RenderJobInput): input is SampleJobInput => 'sample' in input;

/**
 * ANIMATION_RENDER (a side job; never moves the project): an approved
 * storyboard version → a finished cut-out cartoon MP4.
 *
 *   choreograph (one AI call per section, checkpointed) → plan (pure)
 *     → ensure cast (paid images through the ledger, under the ceiling)
 *     → sprites and sets into a temp public dir → render (Remotion; the
 *       silent MP4 checkpointed in storage) → narration from storage →
 *       music stems → mix with cues and words (checkpointed) → mux
 *     → ffprobe → automatic checks → MP4 stored (VIDEO_CLIP) → the
 *       animation_renders row (spec, report, asset).
 *
 * The ceiling is the request's maxCostUsd (≤ ANIMATION_MAX_COST_USD): before
 * each paid call, the render's recorded spend (all its jobs) plus that
 * call's estimate must stay under it; a call that would not is not made (a
 * section is then simply staged, an image's elements are left out) and the
 * report says so. The checks never block the stored video: they are the
 * report a person reads before watching.
 */

export interface AnimationRenderConfig {
  /** Production 1920×1080; tests render smaller. */
  width: number;
  height: number;
  effort: ReasoningEffort;
  maxTokens: number;
  /** The provider's default model when unset. */
  model?: string;
  /** The model calls run on when `model` is unset (the provider's default, AI_MODEL): what estimates are priced at. */
  priceModel?: string;
  /** The pinned assembly's narration as one audio file (the voice engine's assembled audio). */
  narrationAudio: (assemblyId: string) => Promise<{ bytes: Uint8Array; mimeType: string; mock: boolean }>;
  /** Remotion tabs at once (default: the CPU count). */
  concurrency?: number;
  browserExecutable?: string;
  titleMs?: number;
  /** ANIMATION_QA_MODEL: the cheap vision model of the asset QA, the contact-sheet review and the look judge (the provider's default when unset). */
  qaModel?: string;
  /**
   * ANIMATION_GAP_READER_MODEL: the vision model asked about the white the local tests leave in a drawing (KI-725,
   * SW-065, gap-reader.ts). Unset (the default): nobody is asked and no call is paid for.
   */
  gapReaderModel?: string;
  /** A scene whose lowest look score is under this is re-staged once where lookRestage is on, and counted under the pass mark either way (default 6 of 10; a channel's profile production.lookThreshold wins when set). */
  lookThreshold?: number;
  /**
   * ANIMATION_LOOK_RESTAGE (COST-3, KI-632): the scenes the look review scores under the pass mark are re-staged once,
   * their new pictures drawn, and judged again. Off (the default): the review's scores are the render's report, and only
   * the drawings it finds drawn wrong are drawn again. Story 1's fifth render re-staged all 107 scenes for no gain.
   */
  lookRestage?: boolean;
  /**
   * SHOWN-1 (KI-901), built and switched off: the shots the 'shown' check flags (a thing their words name or their
   * brief asks for is not in the picture) are staged again in the first re-staging round with its reasons, at most
   * SHOWN_RESTAGE_MAX of them for this alone. Off (the default; no setting turns it on yet): the check is a line of the
   * render's report and nothing is staged again for it. It is for after its flags have been judged on a real render.
   */
  shownRestage?: boolean;
  /**
   * ANIMATION_DIRECTOR_REVIEW (DIRECT-REVIEW, SW-133, KI-874): where the channel has staging rules, a director reads the
   * first staging of every scene (text only, before anything is drawn) and the scenes it scores under the bar are staged
   * again once with its notes. Off (the default): the first staging is the render's, as before.
   */
  directReview?: boolean;
  /**
   * SFX_REUSE_ACROSS_VIDEOS (SW-030, KNOWN_ISSUES KI-322): a sound effect one render generated is found by every later
   * video (the shared library). Off (the default): it is kept for, and found by, the render that made it only.
   */
  sfxReuseAcrossVideos?: boolean;
  /**
   * ANIMATION_KEEP_CAST_FROM (KEEP-1, KI-886): the finished render of a story whose people, places and things the story's
   * next render keeps, where the story has no kept cast yet (keep.ts). Unset (the default), or a render of another
   * story: the story's last finished render.
   */
  keepCastFrom?: string;
  /**
   * ANIMATION_KEY_GUARD (KEYGUARD-1, KI-895): 'on': each story keeps its own drawings (story-keys.ts). A new story files
   * every drawing under a key that ends in its own tag, and sees, uses, re-checks and repaints only the rows under it;
   * a story from before the tags keeps its plain keys. 'off', or unset here (the API sets 'on' unless the variable says
   * off): a drawing in the channel's library is found by its key alone, as before.
   */
  keyGuard?: 'on' | 'off';
  /**
   * ANIMATION_KEEP_STAGING (STAGEKEEP-1, KI-896): a story's staging kept between its renders (keep-staging.ts).
   * 'report' (the default): a finished render keeps what it settled on for each shot and the next says how many it
   * would take, while every shot is staged by the choreographer as before. 'on': those shots are taken with no model
   * call. 'off': nothing is kept, read or said (a job carried on keeps the take an earlier attempt of it saved). Never
   * on a sample or with a MOCK provider.
   */
  keepStaging?: KeepStagingMode;
  /**
   * ANIMATION_KEEP_STAGING_FROM (STAGEKEEP-1, KI-896): the finished render whose kept staging is taken on purpose,
   * whatever the story's last finished render is. Unset (the default): only the last finished render's. It names a
   * render of one story: a render of any other story reads its own kept staging, as with it unset.
   */
  keepStagingFrom?: string;
  /**
   * STAGEKEEP-1 (KI-896, F10): a kept scene the director scored under its bar in an earlier render is read by the
   * director again (and may be sent back). Off (the default, and set by no variable): its earlier read stands and is
   * said.
   */
  directKeptRedo?: boolean;
  /**
   * About this much video per chunk of the silent render (default CHUNK_TARGET_MS, 60 s; KI-23,
   * docs/design/RENDER_RESUME.md): a restart loses at most the chunk in hand. A video up to 1.5 of it is one chunk.
   */
  chunkMs?: number;
  /** The silent render of a chunk (default renderVideo). Tests wrap it. */
  renderChunk?: (spec: RenderSpec, opts: RenderVideoOptions) => Promise<RenderVideoResult>;
  /** The clock of the waits for a service that is not answering (KI-969; the real one unless a test gives its own). */
  serviceClock?: ServiceClock;
}

/** The render's row while its job waits for the next worker after a restart (a deploy): it carries on where it stopped. */
export const INTERRUPTED_NOTE = 'Interrupted by a restart: it carries on where it stopped';

/** The checkpoint step of a re-staging round's `i`th run (0-based): `name`, then `name.2`, `name.3`, … */
export const runStep = (name: string, i: number): string => (i ? `${name}.${i + 1}` : name);
/**
 * Every step a re-staging round named `name` may save for `shots` shots, one per run of the choreographer's size, for
 * the render's checkpoint (KI-875). A step missing from the checkpoint's order was dropped when the next step was
 * saved: a restart paid for its run again, and computed every step after it again.
 */
export const runSteps = (name: string, shots: number): string[] => Array.from({ length: Math.max(1, Math.ceil(shots / CHOREOGRAPHY_SHOTS_PER_CALL)) }, (_, i) => runStep(name, i));

export const DEFAULT_ANIMATION_RENDER_CONFIG: Omit<AnimationRenderConfig, 'narrationAudio'> = { width: 1920, height: 1080, effort: 'medium', maxTokens: CHOREOGRAPHY_MAX_TOKENS, lookThreshold: DEFAULT_LOOK_THRESHOLD, lookRestage: false, shownRestage: false, directReview: false };

export function createAnimationRenderStage(config: Partial<Omit<AnimationRenderConfig, 'narrationAudio'>> & Pick<AnimationRenderConfig, 'narrationAudio'>): StageHandler {
  const cfg: AnimationRenderConfig = { ...DEFAULT_ANIMATION_RENDER_CONFIG, ...config };
  // A sample's provider calls are labelled with its id in the ledger (sample/render.ts).
  // The Sample page's sound preview (SOUND-3) is a job of the same stage: it mixes the newest sample again with real sounds.
  return { type: 'ANIMATION_RENDER', mock: false, run: (ctx) => (isSoundPreviewInput(ctx.job.input) ? runSoundPreview(ctx, cfg) : new RenderRun(labelSample(ctx, sampleIdOf(ctx.job.input)), cfg).run()) };
}

const sampleIdOf = (input: unknown): string | null => (isSampleInput(input) ? String((input as { renderId?: unknown }).renderId ?? '') || null : null);

export { narrationArgs } from './audio.ts';
export { isSchemaMismatch } from './service-wait.ts';

const Called = z.object({ output: ChoreographyOutput.nullable(), model: z.string().nullable(), note: z.string().nullable() });
/** A choreographer's answer with nothing in it: what a run that has none of its own puts another run's scene in (forRound). */
const NO_ANSWER: ChoreographyOutput = { scenes: [], newCast: { characters: [], poses: [], props: [], sets: [] } };
/** A channel with sound effects saves each scene's sound with it (SW-030). */
const CalledWithSound = z.object({ output: ChoreographyWithSoundOutput.nullable(), model: z.string().nullable(), note: z.string().nullable() });
/** The map shots a render showed as the plain map (PILOT-FIX-5a), saved as the 'maps' step: a resumed render shows the same. */
const PlainMapsStep = z.object({ plain: z.array(z.object({ shotKey: z.string(), why: z.string() })) });
const sha = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex');

/** The provider a finished film's media asset is filed under. */
const FILM_PROVIDER = 'remotion';

/**
 * KI-907: of a project's stored videos, the finished film of this render with these bytes: a VIDEO_CLIP MP4 the render
 * job stored, whose metadata names the render and whose checksum is the file's in hand. Null where none is: another
 * render's film, other bytes (a spec that changed between attempts) or a row without the render's id is never taken.
 */
export function storedFilmOf<T extends { mimeType: string; provider: string | null; checksumSha256: string | null; metadata: unknown }>(assets: readonly T[], renderId: string, checksum: string): T | null {
  return assets.find((a) => a.mimeType === 'video/mp4' && a.provider === FILM_PROVIDER && a.checksumSha256 === checksum && (a.metadata as { renderId?: unknown } | null)?.renderId === renderId) ?? null;
}

/** Where the narrator's vector set sits in a render's public directory (spec.narrator.files name it there). */
export const NARRATOR_DIR = 'mascot';

/** The narrator's vector set as public-dir paths (presenterMascotFilesIn(NARRATOR_DIR)) with the registered file each is fetched from. */
export function mascotDownloads(mascot: PresenterMascotAssets, dir = NARRATOR_DIR): { path: string; ref: BrandFileRef }[] {
  const files = presenterMascotFilesIn(dir);
  return [
    { path: files.master, ref: mascot.master },
    ...PRESENTER_HEAD_EXPRESSIONS.map((e) => ({ path: files.heads[e], ref: mascot.heads[e] })),
    ...PRESENTER_POSE_FILES.map((p) => ({ path: files.poses[p], ref: mascot.poses[p] })),
    ...PRESENTER_MOUTH_KEYS.map((k) => ({ path: files.mouths[k], ref: mascot.mouths[k] })),
  ];
}

/**
 * Whether a paid call estimated at `usd` still fits under the render's
 * ceiling, given what it has spent. A call without a price (null) never
 * fits: its spend could not be bounded (a MOCK call is priced at $0).
 */
/**
 * A chunked render's progress over the whole video (KI-514): the frames of the parts it keeps (drawn by an earlier
 * attempt, or unchanged after a look re-stage) count as drawn, so a render resumed after a restart says where it is in
 * the whole video, not in what is left to draw (it said 40%, then 10% after a restart).
 */
export function wholeRenderProgress(keptFrames: number, p: { renderedFrames: number; totalFrames: number; progress: number }): { renderedFrames: number; totalFrames: number; progress: number } {
  const kept = Math.max(0, keptFrames);
  const total = kept + p.totalFrames;
  if (kept === 0 || total <= 0) return { renderedFrames: p.renderedFrames, totalFrames: p.totalFrames, progress: p.progress };
  return { renderedFrames: kept + p.renderedFrames, totalFrames: total, progress: (kept + p.progress * p.totalFrames) / total };
}

export const withinCeiling = (spentUsd: number, usd: number | null, maxUsd: number): boolean => usd !== null && spentUsd + usd <= maxUsd + 1e-9;

/**
 * What a render with sound effects holds back for them from its start (KI-617): the mix comes last, so a render whose
 * cast, staging and look review had spent toward the ceiling first had nothing left for them (story 1's second render
 * lost 32 sounds that way). US$1 or a tenth of the ceiling, whichever is less: a story's sounds cost about US$0.25
 * (US$0.002 a second), so it covers them several times over. Every other call is checked against the ceiling less
 * what is still held; a sound effect may spend it.
 */
export const SOUND_RESERVE_USD = 1;

/** What a render holds back for its sound effects (0 for a channel without them). */
export const soundReserveUsd = (maxCostUsd: number, sounds: boolean): number => (sounds ? Math.round(Math.min(SOUND_RESERVE_USD, maxCostUsd / 10) * 1e6) / 1e6 : 0);

/** What is still held back for the sound effects once `spentOnSoundsUsd` has gone on them. */
export const heldForSounds = (reserveUsd: number, spentOnSoundsUsd: number): number => Math.max(0, reserveUsd - spentOnSoundsUsd);

/**
 * What a render keeps from its judging for the fixes the judging asks for (FIX-WITHIN, KI-873): a judge (the look
 * review, the contact sheet's review, the gap reader) stops this far short of the ceiling, so the drawings it finds
 * drawn wrong can still be drawn again and the scenes it finds wanting staged again. Story 1's fifth render spent its
 * ceiling on a judged round and left 14 of its re-staging runs unanswered (KI-870); a render that judges more must
 * never judge away the money its fixes need. US$2 or a tenth of the ceiling, whichever is less: about twenty redraws
 * with their checks, or five re-staging calls. Fixes and the first staging and drawings may spend it.
 */
export const FIX_RESERVE_USD = 2;

/** What a render keeps from its judging for its fixes. */
export const fixReserveUsd = (maxCostUsd: number): number => Math.round(Math.min(FIX_RESERVE_USD, maxCostUsd / 10) * 1e6) / 1e6;

/** What a paid call is for, as the ceiling sees it: a sound effect, a judge's look, or anything else (making and fixing). */
export type SpendUse = 'sound' | 'judge' | 'other';

/**
 * Whether a call estimated at `usd` fits: under the ceiling less what is still held for the sound effects (a sound may
 * spend that), and for a judge less what is kept for the fixes too (FIX-WITHIN).
 */
export const roomFor = (o: { spentUsd: number; soundsSpentUsd: number; soundReserveUsd: number; fixReserveUsd: number; maxUsd: number; usd: number | null; use: SpendUse }): boolean =>
  withinCeiling(o.spentUsd + (o.use === 'sound' ? 0 : heldForSounds(o.soundReserveUsd, o.soundsSpentUsd)) + (o.use === 'judge' ? o.fixReserveUsd : 0), o.usd, o.maxUsd);

/**
 * How many of a round's calls, from the first, go in one batch (SW-044): all of them where they fit under the ceiling
 * at the batch's price, else as many as `fits` allows together, with what the render says of it. A round too dear to go
 * whole was once asked one by one instead, each call at twice the price, so that what the ceiling had left staged half
 * as many shots. A call without a price never fits (`usd` null): then none is sent.
 */
export async function shareInBatch(o: { estimates: readonly (number | null)[]; priceFactor: number; maxUsd: number; fits: (usd: number | null) => Promise<boolean> }): Promise<{ sent: number; note: string | null }> {
  const count = o.estimates.length;
  const usdOf = (n: number): number | null => {
    const total = o.estimates.slice(0, n).reduce<number | null>((sum, e) => (sum === null || e === null ? null : sum + e), 0);
    return total === null ? null : roundUsd(total * o.priceFactor);
  };
  if (!count || (await o.fits(usdOf(count)))) return { sent: count, note: null };
  // The more calls, the dearer: the largest number that fits is between one that does and one that does not.
  let sent = 0;
  for (let over = count; over - sent > 1; ) {
    const mid = Math.floor((sent + over) / 2);
    if (await o.fits(usdOf(mid))) sent = mid;
    else over = mid;
  }
  const usd = usdOf(count);
  if (usd === null) return { sent, note: `${count} choreographer call(s) not sent as one batch: they have no price; asked one by one` };
  const price = `at the batch price (≈ $${usd.toFixed(3)})`;
  const ceiling = `would pass the render's ceiling of $${o.maxUsd}`;
  return {
    sent,
    note: sent ? `${sent} of ${count} choreographer calls sent as one batch: ${price} all of them ${ceiling}; the others are asked one by one, as far as it allows` : `${count} choreographer call(s) not sent as one batch: ${price} they ${ceiling}; asked one by one`,
  };
}

class RenderRun {
  private steps!: StepCheckpoint<string>;
  /** This attempt (recorded on the chunks it renders: a chunk of another run was rendered before a restart). */
  private readonly runId = randomUUID();
  /** This attempt said where it resumed (a look re-stage after it says what it keeps instead). */
  private resumeSaid = false;
  private readonly stepsMs: Record<string, number> = {};
  private input!: RenderJobInput;
  private look: StoryLookChoice | null = null;
  /** What this render holds back for its sound effects (KI-617; 0 without them), set once its guide is read. */
  private soundReserve = 0;
  /** What is kept from the judging for the fixes it asks for (FIX-WITHIN). */
  private fixReserve = 0;
  /** The gap reader's calls of this render kept under their share of its ceiling (made with the first question). */
  private gapBudget: GapReaderBudget | null = null;
  /** The waits of this try for a service that is not answering (KI-969): one budget of time for all of them. */
  private readonly wait: ServiceWait;
  /** The file storage, whose transfers end when the job is stopped (KI-970). Every file of the render goes by it. */
  private readonly storage: StorageProvider;
  /** Which pictures' faults are their own, not the drawing service's (KI-969; made once the job's steps are read). */
  private faults!: PictureFaults;
  /** How often the picture being drawn is asked for before it is left (PictureFaults). */
  private pictureAsks: Readonly<PictureAsks> = FEW_ASKS;

  constructor(
    private readonly ctx: StageContext,
    private readonly cfg: AnimationRenderConfig,
  ) {
    this.storage = storageUntil(ctx.providers.storage, ctx.signal);
    this.wait = new ServiceWait({
      signal: ctx.signal,
      service: (provider) => serviceOf(provider, ctx.providers),
      say: (line, data) => ctx.progress(line, data),
      // Kept with the job, whatever becomes of this try: the next one counts it too.
      owed: async (usd) => void (await this.steps?.leave(UNSURE, usd, { done: false })),
      ...(cfg.serviceClock ? { clock: cfg.serviceClock } : {}),
    });
  }

  async run(): Promise<Record<string, unknown>> {
    const { ctx } = this;
    const parsed = (isSampleInput(ctx.job.input) ? SampleJobInput : AnimationRenderJobInput).safeParse(ctx.job.input ?? {});
    if (!parsed.success) throw new NonRetryableError(`The render job's input cannot be read: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
    this.input = parsed.data;
    // A sample has no animation_renders row: its job is its record (sample/service.ts reads it).
    if (isSample(this.input)) {
      return this.work().catch((err: unknown) => {
        throw asReported(err, ctx.providers, this.triesLeft());
      });
    }
    const row = await ctx.db.animationRender.findUnique({ where: { id: this.input.renderId } });
    if (!row || row.projectId !== ctx.project.id) throw new NonRetryableError(`Render ${this.input.renderId} is not this project's`);
    // A render already recorded as finished is never rendered, or paid for, again (KI-22): its job ran again because the
    // job's own success was not written after the render's was (its lock lost, or the server stopped between the two).
    // The job returns what the render recorded, and the render, its video and its spend are left as they are.
    if (row.status === 'SUCCEEDED' && row.assetId) return this.alreadyFinished(row);
    await ctx.db.animationRender.update({ where: { id: row.id }, data: { status: 'RUNNING', jobId: ctx.job.id, startedAt: new Date(), error: null } });
    try {
      return await this.work();
    } catch (caught) {
      // An account with no credit left or a refused key, at whichever call it was met, is reported as the stop that says
      // so, and a service that is not answering in plain words too.
      const err = asReported(caught, ctx.providers, this.triesLeft());
      // The row says how this try ended (rowAfterTry), and is written only while the job is still this try's
      // (writeRowAfterTry).
      const written = await writeRowAfterTry(ctx.db, ctx.job, row.id, rowAfterTry(err, { interrupted: ctx.signal.aborted, attempts: ctx.job.attempts, maxAttempts: ctx.job.maxAttempts }));
      if (!written) ctx.logger.warn({ renderId: row.id, attempt: ctx.job.attempts }, "this try no longer holds the render's job: the render's row is left as it is");
      // A render that failed keeps its chunks: Retry on its job runs this same render again and takes the parts already
      // made (only those of the same film: a part is stored under a digest of what it shows, chunk-store.ts). Chunks
      // nobody comes back for are cleared by the sweep after a week.
      throw err;
    }
  }

  /** The result of a render that is already recorded as finished (KI-22): its summary, from its stored report. */
  private async alreadyFinished(row: AnimationRender): Promise<Record<string, unknown>> {
    const { ctx } = this;
    let summary: { line: string; data: Record<string, unknown> } | null = null;
    try {
      summary = summaryOf(row.report as unknown as AnimationRenderReport, { renderId: row.id, version: row.storyboardVersion });
    } catch {
      summary = null;
    }
    const line = `Render ${row.id} is already finished (its video is stored); it is not rendered or paid for again`;
    ctx.logger.warn({ renderId: row.id, assetId: row.assetId }, line);
    await ctx.progress(line);
    return { ...(summary?.data ?? { renderId: row.id, checksPassed: row.checksPassed }), renderId: row.id, assetId: row.assetId, alreadyFinished: true };
  }

  private async timed<T>(step: string, fn: () => Promise<T>): Promise<T> {
    const t0 = Date.now();
    try {
      return await fn();
    } finally {
      this.stepsMs[step] = (this.stepsMs[step] ?? 0) + (Date.now() - t0);
    }
  }

  /** The render's recorded spend (every job of it), by provider kind. */
  private async spent(): Promise<{ total: number; ai: number; image: number; sfx: number }> {
    const rows = await this.ctx.db.$queryRaw<{ kind: string; operation: string; spent: string | null }[]>`
      SELECT pc.kind::text AS kind, pc.operation AS operation, SUM(COALESCE(pc.actual_cost_usd, pc.estimated_cost_usd))::text AS spent
      FROM provider_calls pc JOIN jobs j ON j.id = pc.job_id
      WHERE j.type = 'ANIMATION_RENDER' AND j.input->>'renderId' = ${this.input.renderId}
      GROUP BY pc.kind, pc.operation`;
    const sum = (keep: (r: (typeof rows)[number]) => boolean) => roundUsd(rows.filter(keep).reduce((n, r) => n + Number(r.spent ?? 0), 0));
    // The sound effects are the voice slot's soundEffect calls (a sample's narration is a voice call of the same job).
    return { total: sum(() => true), ai: sum((r) => r.kind === 'AI'), image: sum((r) => r.kind === 'IMAGE'), sfx: sum((r) => r.kind === 'VOICE' && r.operation === SOUND_EFFECT_OPERATION) };
  }

  /**
   * Whether a paid call estimated at `usd` still fits under the ceiling (a call without a price never does). A sound
   * effect may spend what is held back for the sounds (KI-617); every other call fits under the ceiling less what is
   * still held; a judge's call less what is kept for the fixes too (FIX-WITHIN).
   */
  private async fits(usd: number | null, use: SpendUse = 'other'): Promise<boolean> {
    this.ctx.signal.throwIfAborted();
    const { total, sfx } = await this.spent();
    // A call that got no answer at all may have been made and charged for; the ledger has it at nothing (KI-969).
    return roomFor({ spentUsd: roundUsd(total + this.wait.unsureUsd), soundsSpentUsd: sfx, soundReserveUsd: this.soundReserve, fixReserveUsd: this.fixReserve, maxUsd: this.input.maxCostUsd, usd, use });
  }

  /** Whether the job is tried again by itself when this try ends in a failure that passes. */
  private triesLeft(): boolean {
    return this.ctx.job.attempts < this.ctx.job.maxAttempts;
  }

  private async work(): Promise<Record<string, unknown>> {
    const { ctx, cfg, input } = this;
    const started = Date.now();
    // Chunks left by renders that never finished, older than the TTL, go first (never a reason to fail this render).
    await sweepChunks(ctx.db, this.storage)
      .then((r) => (r.deleted ? ctx.logger.info({ deleted: r.deleted, renders: r.renders }, 'old render chunks deleted') : undefined))
      .catch((err: unknown) => ctx.logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'old render chunks could not be swept'));
    const source = await this.timed('inputs', () => this.source());
    // The inputs, the staged shots and the plan change once at most after the cast: where a staged map is shown as its
    // plain map (PILOT-FIX-5a), everything after never blank sees that shot as the map template.
    let { inputs } = source;
    this.guideContent = inputs.guide.content;
    // Sound effects (SW-030): only a channel whose profile turns them on; every other render is what it was.
    const sfx = sfxOf(inputs.guide.content.profile);
    // Their share of the ceiling is held back from here on (KI-617): the mix comes last.
    this.soundReserve = soundReserveUsd(input.maxCostUsd, sfx !== null);
    this.fixReserve = fixReserveUsd(input.maxCostUsd);
    // The channel's narrator on screen (SW-024): his approved vector set is checked before anything is paid for.
    const narrator = narratorOf(inputs.guide.content.profile);
    const mascot = narrator ? await this.mascot(inputs.guide.channelId) : null;
    let staged = inputs.shots.filter(choreographed);
    this.sentNotes = sentBack(isSample(input) ? undefined : input.fixes, staged.map((s) => s.key)).byShot;
    const parts = callGroups(staged);
    // The people the choreographer may add in this render (SW-031), by its length (PILOT-FIX-6, KI-649): fixed here, so
    // a map shot later shown as its plain map does not change it.
    this.extraLimit = extraPeopleOf(staged.length);
    // The channel's staging rules (SW-031): people in every shot, no floating words, props grounded; checked before the
    // render, a shot that breaks one re-staged once (the 'precheck' calls). Every other render is what it was.
    const staging = stagingRules(inputs.guide.content.profile);
    // Every run of a re-staging round has its own step, as many as the story's shots can make (KI-875).
    const prechecks = staging ? runSteps('precheck', inputs.shots.length) : [];
    // And the second round's, for what the first left (JUDGE-1, KI-882).
    const prechecks2 = staging ? runSteps('precheck2', inputs.shots.length) : [];
    // A guide with an era policy (ERA-1): its prompts take the time and place from the story; every other render's version is what it was.
    const era = !!inputs.guide.content.profile.editorial.commissioning.era;
    // A guide whose honesty labels are spoken (SW-039): no legend or fiction tag, and the look judge is told so; every other render's version is what it was.
    const spoken = honestyLabelsOf(inputs.guide.content.profile) === 'spoken';
    const title = ctx.project.title;
    // NS-2: the look the owner chose for the story, as the render was asked for with it (a Retry carries the same input).
    this.look = isSample(input) ? null : (input.look ?? null);
    const period = periodAs(periodOf(inputs.subjects, ctx.project.topic ?? title), this.look);
    // A story of the channel's modern band is drawn with its modern figure and place, once it has them (MODERN-1, SW-043);
    // such a render's saved progress is its own (a render before them, with the period anchors, is not carried on).
    const picked = storyAnchors(inputs.guide.content, period, this.look);
    // The cut-out cartoon without a guide sizes its vehicles and large objects and has the look judge check scale
    // (PILOT-FIX-5a); where it also draws no words, its map shots are scenes in a painted map set. Their saved progress
    // is their own; every other render's version is what it was.
    const scaled = cartoonWithoutGuide(visualPolicy(inputs.guide.content.profile));
    // A channel that stages its maps saves which map shots it showed as the plain map (never blank), after the review.
    const maps = stagesMaps(inputs.guide.content);
    // Where the channel stages its charts and timelines (PILOT-FIX-6, KI-646) they are choreographed, cast and judged as
    // scenes: their saved progress is their own. The look judge is told the narrator's own question mark is his art
    // (PILOT-FIX-6): a render with him on screen judges with that line; its saved looks before it are not carried on.
    // Every other render's version is what it was.
    const charts = stagesCharts(inputs.guide.content);
    // Where the channel has staging rules and its look burns captions, the choreographer is told where they are and the
    // captions rule is checked before the render (KI-739): its saved progress is its own. Every other render's is as it was.
    const captioned = !!staging && !!captionsBandOf(inputs.guide.content);
    // DIRECT-REVIEW (SW-133): where it is on and the channel has staging rules, the director reads the first staging
    // before anything is drawn; its reads and the scenes it sends back are saved after the first staging. Such a
    // render's saved progress is its own; every other render's version is what it was.
    const reviewed = !!cfg.directReview && !!staging;
    // STAGEKEEP-1 (KI-896): a render that may keep a story's staging (a real one of a storyboard) has a step for what
    // it takes of it ('take', F5) and steps for the shots a kept scene has to be staged again for ('kept'). They are in
    // the order whatever the switch says, so a take an earlier attempt saved is carried on; a step never asked changes
    // nothing that is saved, and the version below is as it was.
    const keeps = !isSample(input) && !ctx.providers.ai.info.mock && !ctx.providers.image.info.mock;
    // Whose drawings this render's are, and whether the story is a new one, decided before anything it could tell is
    // asked or saved (KI-978): from what does not change while the story renders, so a Retry decides the same.
    const stored = await this.storyKeys(inputs, keeps);
    // A new story is told more (KI-982): its saved progress and its kept staging are under those words. Every other
    // render's version is what it was.
    const newStory = this.newStory ? [NEW_STORY_SUFFIX] : [];
    // Its look judge is told what is heard and what must be shown: never part of what its choreographer is told.
    const heard = toldAsNew(inputs.guide.content, this.newStory) ? [HEARD_LOOK_SUFFIX] : [];
    // The prompt versions that reach the choreographer, under the conditions of the version below (never the art
    // director's, the look judge's or the director's review's): part of what a kept scene was staged with.
    const toldVersions = [CHOREOGRAPHY_PROMPT_VERSION, ...(sfx ? [SFX_PROMPT_VERSION] : []), ...(staging ? [STAGING_PROMPT_VERSION] : []), ...(era ? [ERA_RENDER_PROMPT_SUFFIX] : []), ...(coherentGroups(visualPolicy(inputs.guide.content.profile)) ? [MEMBERS_PROMPT_SUFFIX] : []), ...(scaled ? [SCALE_PROMPT_SUFFIX] : []), ...(maps ? [STAGED_MAPS_SUFFIX] : []), ...(charts ? [STAGED_CHARTS_SUFFIX] : []), ...(captioned ? [CAPTIONS_STAGING_SUFFIX] : []), ...newStory];
    const stepOrder = ['direct', ...(keeps ? ['take'] : []), ...parts.map((p) => `choreograph.${p.key}`), ...(reviewed ? directReviewSteps(staged.length, CHOREOGRAPHY_SHOTS_PER_CALL) : []), ...(keeps ? runSteps('kept', staged.length) : []), 'review', ...(maps ? ['maps'] : []), ...runSteps('ownset', inputs.shots.length), ...prechecks, ...prechecks2, 'look.1', 'redraw.1', ...runSteps('restage', inputs.shots.length), 'look.2', 'redraw.2', 'render', 'mix'];
    this.steps = new StepCheckpoint(ctx, stepOrder, `${CHOREOGRAPHY_PROMPT_VERSION}+${ART_DIRECTION_PROMPT_VERSION}+${LOOK_PROMPT_VERSION}${sfx ? `+${SFX_PROMPT_VERSION}` : ''}${staging ? `+${STAGING_PROMPT_VERSION}` : ''}${era ? `+${ERA_RENDER_PROMPT_SUFFIX}` : ''}${spoken ? `+${SPOKEN_LOOK_SUFFIX}` : ''}${coherentGroups(visualPolicy(inputs.guide.content.profile)) ? `+${MEMBERS_PROMPT_SUFFIX}` : ''}${picked.modern ? `+${MODERN_ANCHORS_SUFFIX}` : ''}${scaled ? `+${SCALE_PROMPT_SUFFIX}` : ''}${maps ? `+${STAGED_MAPS_SUFFIX}` : ''}${charts ? `+${STAGED_CHARTS_SUFFIX}` : ''}${narrator ? `+${NARRATOR_MARK_SUFFIX}` : ''}${captioned ? `+${CAPTIONS_STAGING_SUFFIX}` : ''}${reviewed ? `+${DIRECT_REVIEW_PROMPT_VERSION}` : ''}${[...newStory, ...heard].map((x) => `+${x}`).join('')}`);
    if (!(await this.steps.load())) await ctx.progress('Saved progress from another version of the animation engine was ignored; starting again');
    this.faults = new PictureFaults(this.wait, this.steps.left(UNMADE, Unmade) ?? {}, ctx.job.attempts);
    this.wait.carry(this.steps.left(UNSURE, z.number().nonnegative()) ?? 0);
    this.anchors = await loadAnchors(ctx.db, this.storage, picked.anchors);
    if (picked.modern) await ctx.progress(`Modern anchors: a story of ${period} is drawn with the channel's modern figure and place${this.look ? ', as its owner chose' : ''}`, { step: 'direct' });
    else if (this.look) await ctx.progress(`A story of ${period} is drawn with the channel's usual figures and places, as its owner chose`, { step: 'direct' });
    const anchorNotes = [...this.anchors.problems, ...(this.anchors.character ? [] : ['the channel has no character style anchor: cast pictures are drawn from words only (set one on the style guide)'])];
    await ctx.progress(
      `Animated render of ${source.what}: ${inputs.shots.length} shot(s), ${staged.length} staged as cartoon scenes in ${parts.length} section(s); channel ${inputs.guide.channelSlug} guide v${inputs.guide.version}; anchors ${this.anchors.character ? 'set' : 'MISSING'}; ceiling $${input.maxCostUsd}${this.soundReserve ? ` (US$${this.soundReserve} of it held for the sound effects)` : ''}${this.fixReserve ? `; the judging stops US$${this.fixReserve} short of it, kept for the fixes it asks for` : ''}`,
      { renderId: input.renderId, shots: inputs.shots.length, staged: staged.length, sections: parts.length, guideVersion: inputs.guide.version },
    );

    // 1. The art director: the cast plan of this video (one AI call, checkpointed), or code's derivation.
    const directed = await this.timed('direct', () => this.direct(inputs, title, period, stored));
    // KEYGUARD-1 (KI-895): from here on the render sees the channel's library as the story sees it: its own rows only.
    // Every prompt, every check of a key, the twins and the places after a change are made from this index, so a key
    // of another story is never offered, found or staged. The switch off: the whole library, as before.
    if (this.keyGuard) inputs = { ...inputs, cast: ownCast(this.keyGuard.keys, inputs.cast) };
    // STAGEKEEP-1 (KI-896): what this render takes of the story's kept staging, decided once and saved (the 'take'
    // step).
    await this.takeStaging({ keeps, order: stepOrder, inputs, staged, directed, title, versions: toldVersions });
    // A set painted with a vehicle the story casts as its own prop is staged without it (KI-803, set-vehicles.ts): a
    // library set's twin, painted once and kept, or a new set described without the vehicle. The choreographer stages
    // with the plan as this story would stage it. On the cut-out cartoon without a guide, as every rule of where a
    // vehicle can be, and only where the channel's props stand on the ground: the story's own vehicle is then kept
    // standing in the place by the rules that keep an object where it was left.
    const briefed = scaled && staging?.grounded ? setsCleared(directed, inputs.cast) : null;
    // A place the story changes for good (its glass broken, its doors blown open) is staged as it is after from the
    // change on (KI-836, state.ts): another picture of the same place, painted from its picture before the change.
    // The choreographer is told so; its answers are taken back to the place's first picture, and the story's plan
    // makes them again once its sets are settled (settle, below). On the cut-out cartoon without a guide.
    const afterSkip = new Set<string>();
    const briefAfter = scaled ? placesAfter(briefed?.plan ?? directed, inputs.shots, inputs.words, inputs.cast) : null;
    const briefPlan = briefAfter?.plan ?? briefed?.plan ?? directed;
    this.keptPlaces(briefAfter?.after, briefed?.origins);

    // 2. Choreography: one call per section, with the planned cast only.
    let answers = await this.timed('choreograph', async () => {
      const out: (ChoreographyOutput | null)[] = [];
      // A render again after the Judge sent the last one back stages with its fixes (per shot, and "*" for every scene).
      const calls = parts.map((part) => {
        const notes = part.shots.map((s) => [s.key, this.firstNotes(inputs, s.key)] as const);
        const fixes = new Map(notes.filter(([, f]) => f.length));
        return { section: part.key, shots: part.shots, ...(fixes.size ? { fixes } : {}) };
      });
      // SW-044: the sections not staged yet go to the AI's batch service first, as one batch at its price; each
      // section below then takes its answer as its call, and one the batch did not answer is asked as before.
      // STAGEKEEP-1 (KI-896): with the staging kept, only the shots it has no settled answer for are asked ('on'); in
      // every other mode these are the calls as they were.
      const asked = this.keptCalls(calls, staged);
      // A shot of a new story sent back with a note is shown the scene the last render kept of it, where that is held
      // ('on' alone holds any); with none it is staged from its brief and the note (KI-982).
      const held = Object.entries(this.kept?.reserve ?? {}).map(([k, x]) => [k, x.scene as object] as const);
      this.showNow(inputs, held.map(([k]) => k), briefPlan, new Map(held));
      const batched = await this.stageInBatch(asked, inputs, title, briefPlan);
      for (const call of asked) out.push(await this.choreograph(call.section, call.shots, inputs, title, briefPlan, call.fixes, undefined, batched));
      // DIRECT-REVIEW (SW-133): the director reads the first staging; the scenes it sends back are staged again once.
      // The kept scenes join the answers as one more answer (and a shot sent back with a note the call gave no scene
      // keeps its earlier staging, F8): from here on a kept scene is planned, repaired and checked as any answer is.
      const first = this.keptAnswers(out, staged);
      const staging = reviewed ? await this.directReview(first, inputs, title, briefPlan, staged.length, this.keptReads()) : first;
      // Every answer with the story's own keys before a set, a twin or a person is looked up by one (KI-895): an answer
      // saved before a restart, one from the batch service or one of the director's round is read the same way.
      const final = this.keyGuard ? staging.map((o) => ownAnswer(this.keyGuard!.keys, o)) : staging;
      return briefAfter ? final.map((o) => outOfAfterSets(o, briefAfter.after)) : final;
    });
    // Such a set is the story's own vehicle's place only where a shot then stages the vehicle in it: one no shot does
    // goes back to how the art director had it, with nothing painted for it (setsStaged). This is the plan the render
    // is made with, and an answer that names a set by its other key is staged in the one the story uses.
    let settled = briefed ? setsStaged(directed, inputs.cast, briefed, answers) : null;
    let castPlan = settled?.cleared.plan ?? directed;
    let outputs = settled?.outputs ?? answers;
    // The story as its sets are settled: the plan, its vehicles and other large objects (PILOT-FIX-5a: on the floor at
    // their real size, behind the people), its places, and the keys an answer may name.
    const settle = (now: typeof settled) => {
      const base = now?.cleared.plan ?? directed;
      this.after = scaled ? placesAfter(base, inputs.shots, inputs.words, inputs.cast, afterSkip) : null;
      castPlan = this.after?.plan ?? base;
      outputs = this.after ? (now?.outputs ?? answers).map((o) => inAfterSets(o, this.after!)) : (now?.outputs ?? answers);
      this.twins = now?.keys ?? new Map();
      this.largeProps = largeSprites(castPlan);
      this.flatTops = this.newStory ? flatTopsOf(castPlan) : new Set();
      // Each large prop's drawing and the kind its words make it: what a shot's words name is held whole (FRAME-1, KI-837).
      this.largeKinds = new Map(castPlan.props.flatMap((p) => { const kind = p.large ? largeKindOf(p.name, p.description)?.kind : undefined; return kind ? [[spritePath.prop(p.key), kind] as const] : []; }));
      const places = placesWith(castPlan, now?.cleared ?? null, scaled ? inputs.cast : null);
      this.places = this.after?.after.size ? { ...places, ...(places.parked ? { parked: withAfterPictures(places.parked, this.after.after, spritePath.set) } : {}) } : places;
      this.setOrigins = new Map([...(now?.cleared.origins ?? [])].map(([twin, original]) => [spritePath.set(twin), spritePath.set(original)]));
      this.castPlan = castPlan;
      this.keptPlaces(this.after?.after, now?.cleared.origins);
    };
    settle(settled);
    // Said once the story is staged: what was planned before it may not be what the story is made with.
    for (const note of settled?.cleared.notes ?? []) await ctx.progress(`Sets: ${note}`, { step: 'choreograph' });
    for (const note of this.after?.notes ?? []) await ctx.progress(`Places: ${note}`, { step: 'choreograph' });

    // 3. Plan (pure), 4. the cast the scenes need (anchors as references, asset QA, regenerations).
    // Every section's answer is planned at once: one person asked for by two sections is added once, and the render's
    // extra people are counted across them (PILOT-FIX-6).
    let planCtx = { shots: inputs.shots, subjects: inputs.subjects, words: inputs.words, guide: inputs.guide.content, cast: inputs.cast, plan: castPlan, extras: { limit: this.extraLimit, added: this.keptExtras } };
    let plan = planScenes(planCtx, outputs);
    this.extras = plan.extras ?? [];
    // STAGEKEEP-1 (KI-896): the net (F13) and the reserve (F8). A taken shot whose kept scene today's plan could not
    // stage, or stages with less than it showed, is staged afresh alone; a shot sent back with a note whose new answer
    // could not be staged gets its earlier staging back. Then the story is planned once more with those answers first.
    // Each shot's settled answer is noted for the story's next render (F3). Nothing happens here with the switch off.
    const netted = await this.keptNet(plan.scenes, answers, inputs, title, briefPlan, staged, (o) => {
      const own = this.keyGuard ? ownAnswer(this.keyGuard.keys, o) : o;
      return briefAfter ? outOfAfterSets(own, briefAfter.after) : own;
    });
    if (netted) {
      answers = netted;
      settled = briefed ? setsStaged(directed, inputs.cast, briefed, answers) : null;
      settle(settled);
      planCtx = { ...planCtx, plan: castPlan };
      plan = planScenes(planCtx, outputs);
      this.extras = plan.extras ?? [];
    }
    this.settleFirst(answers, staged);
    const lib = await this.library(period, inputs.guide);
    // The story's own vehicles the sets are made without are drawn first (KI-803): a place made without its vehicle
    // whose own one cannot be had (it failed its checks after its tries, the budget, a refusal) would show none in any
    // of its shots. Such a set goes back to its picture with the vehicle in it before any set is painted, and the story
    // is planned again in it; the cast is then asked for whatever that plan needs.
    const ownVehicles = new Set([...(settled?.cleared.own.values() ?? [])].flat().map((key) => spritePath.prop(key)));
    const drawn = ownVehicles.size ? await this.timed('cast', () => this.ensureCast(lib, plan.scenes, undefined, ownVehicles)) : undefined;
    const undrawn = new Set(drawn?.missing.filter((m) => m.kind === 'prop').map((m) => m.key) ?? []);
    const unheld = settled && undrawn.size ? setsUndrawn(directed, inputs.cast, settled, undrawn) : null;
    if (unheld) {
      const before = new Set(settled!.cleared.notes);
      settled = unheld;
      settle(settled);
      planCtx = { ...planCtx, plan: castPlan, extras: { limit: this.extraLimit, added: this.keptExtras } };
      plan = planScenes(planCtx, outputs);
      this.extras = plan.extras ?? [];
      for (const note of unheld.cleared.notes.filter((n) => !before.has(n))) await ctx.progress(`Sets: ${note}`, { step: 'cast' });
    }
    const cast = await this.timed('cast', () => this.ensureCast(lib, plan.scenes, drawn));
    await this.timed('cast', () => this.checkUnanswered(lib, plan.scenes, cast));
    // A twin that could not be had (it failed its checks after its tries, the budget, a refusal) would leave every
    // shot of its place with no place at all, where the library has a good picture of it (KI-803): the set goes back
    // to that picture, the vehicle in it and the story's own left out of it as before this, the story is planned
    // again in it, and the cast is asked for whatever that plan needs.
    const twinsMissing = new Set(cast.missing.filter((m) => m.kind === 'set').map((m) => m.key));
    const back = settled && twinsMissing.size ? setsUnpainted(directed, inputs.cast, settled, twinsMissing) : null;
    if (back) {
      const before = new Set(settled!.cleared.notes);
      settled = back;
      settle(settled);
      planCtx = { ...planCtx, plan: castPlan, extras: { limit: this.extraLimit, added: this.keptExtras } };
      plan = planScenes(planCtx, outputs);
      this.extras = plan.extras ?? [];
      await this.timed('cast', () => this.ensureCast(lib, plan.scenes, cast));
      for (const note of back.cleared.notes.filter((n) => !before.has(n))) await ctx.progress(`Sets: ${note}`, { step: 'cast' });
    }
    // A picture of a place as the story left it that could not be had (it failed its checks after its tries, the
    // budget, a refusal, its picture before the change missing) leaves its shots in the place as it was (KI-836): the
    // story is planned again without it, and the cast asked for what that plan needs (a later change to the place is
    // then painted from the picture as it was). Bounded: each round leaves out at least one more of at most
    // AFTER_SETS_MAX pictures.
    for (let round = 0; this.after && round <= AFTER_SETS_MAX; round++) {
      const lost = cast.missing.filter((m) => m.kind === 'set' && this.after!.after.has(m.key) && !afterSkip.has(m.key)).map((m) => m.key);
      if (!lost.length) break;
      for (const key of lost) afterSkip.add(key);
      const before = new Set(this.after.notes);
      settle(settled);
      planCtx = { ...planCtx, plan: castPlan, extras: { limit: this.extraLimit, added: this.keptExtras } };
      plan = planScenes(planCtx, outputs);
      this.extras = plan.extras ?? [];
      await this.timed('cast', () => this.ensureCast(lib, plan.scenes, cast));
      for (const note of (this.after?.notes ?? []).filter((n) => !before.has(n))) await ctx.progress(`Places: ${note}`, { step: 'cast' });
    }
    await ctx.progress(`Cast: ${cast.created.length} new library item(s) generated, ${cast.missing.length} missing, ${cast.qa.filter((q) => q.status === 'REJECTED').length} rejected by the asset QA`, { step: 'cast', created: cast.created, missing: cast.missing });

    // 4b. The drawings the owner asked for again on the channel's page (KI-966), before the review sees the cast.
    const askable = await this.drawAsked(lib, cast);

    // 5. The contact-sheet review of the whole cast (one vision call; flagged items redrawn once).
    const seen = await this.timed('review', () => this.review(lib, cast, plan.scenes, period, inputs.subjects));
    const asked = await this.askedFor(lib, askable);
    const castReview: CastReviewReport = { ...seen, ...(asked.length ? { asked } : {}) };

    // 6. Never blank: a scene with no set at all or a MOCK placeholder in a render that paints for real stops the render
    // here, before anything is rendered, with every reason. Where the channel's anchors are style only, a shot whose own
    // set or insert-card object could not be had is staged again in a place the render has, else stands in a nearby
    // scene's set, and the render goes on (6a, KI-876). Elsewhere such a shot borrows a set, as it always did. Checked
    // on a first build, before the sets' surfaces are read: what a shot is shown in does not depend on where its
    // objects rest, and a render that stops pays for no surfaces call.
    const maxHold = inputs.guide.content.pacing.maxStaticHoldMs;
    let unshowable = this.unshowable(this.build(plan.scenes, cast.available, maxHold, inputs, cast.aspects), cast);
    // A painted map set never stops the render (PILOT-FIX-5a): where the channel stages its maps, a map shot whose map
    // set cannot be shown (its painting failed the asset QA, …) is shown as its plain map, the map template, re-planned
    // from the same answers; then never blank is asked again. Which shots are shown plain is saved (the 'maps' step), so
    // a resumed render shows the same ones whatever its cast has by then. Any other unshowable shot still stops it.
    const plainNotes: string[] = [];
    if (maps) {
      const r = await showUnshowableMapsPlain({
        ctx: planCtx,
        outputs,
        planned: plan,
        unshowable,
        decide: async (now) => (await this.steps.step('maps', PlainMapsStep, async () => ({ plain: now }))).plain,
        recheck: (scenes, shots) => this.unshowable(this.build(scenes, cast.available, maxHold, { ...inputs, shots: [...shots] }, cast.aspects), cast),
      });
      if (r.shots !== inputs.shots) {
        inputs = { ...inputs, shots: [...r.shots] };
        staged = inputs.shots.filter(choreographed);
      }
      plan = r.planned;
      this.extras = plan.extras ?? [];
      unshowable = r.unshowable;
      if (r.shown.length) {
        plainNotes.push(...r.shown.map((p) => `${p.shotKey}: ${plainMapNote(p)}`));
        await ctx.progress(plainMapsProgress(r.shown), { step: 'maps', plain: r.shown });
      }
    }
    // Only a shot that could not be shown in its own place is for the round below (KI-876): a blank card with no place
    // of its own lost (nothing anywhere to stand in) or a MOCK placeholder stops the render now.
    const mockRun = ctx.providers.image.info.mock;
    if (!mockRun && unshowable.some((u) => u.kind !== 'own-place')) throw new NonRetryableError(new NeverBlankError(unshowable).message);
    // Final scenes: sprites the job has, props settled on the sets' surfaces, then something moving at least every maxStaticHoldMs.
    await this.timed('surfaces', () => this.readSurfaces(lib, cast));
    // A picture made without a vehicle that shows one all the same (the painter put one in, or the library's picture
    // was never as its words say): the story's own is then left out of it, as where one is painted in (places.ts),
    // and the render says so (KI-803).
    const setNotes = stillPainted(settled?.cleared ?? null, (key) => (this.surfaces.get(spritePath.set(key))?.keepClear ?? []).map((k) => k.label));
    for (const note of setNotes) await ctx.progress(`Sets: ${note}`, { step: 'surfaces' });
    // The furniture at people's feet cut from each set's picture (KI-787), so they may stand behind it.
    await this.timed('pieces', () => this.readPieces(lib, cast));
    // The open sky of each set's picture, where the story has an aircraft (KI-802): what flies is staged in it.
    await this.timed('sky', () => this.readSkies(lib, cast));
    let built = this.build(plan.scenes, cast.available, maxHold, inputs, cast.aspects);
    const specHashOf = (spec: unknown) => sha(spec);

    // 6b. The channel's staging rules on the scenes as built (SW-031), before anything is rendered: a shot that breaks
    // one is sent back to the choreographer once with the reasons (the re-staging call, in runs, under the ceiling), and
    // what still breaks one after it fails the render's checks.
    const restagedBefore: string[] = [];

    // 6a. A shot that cannot be shown in its own place never stops the render (KI-876, SW-134): story 1's sixth render
    // stopped after its staging and 113 new drawings were paid for, on one set the asset QA rejected three times. Each
    // such shot is staged again once (the 'ownset' calls, under the ceiling), told what was lost and why, from the plan
    // without it: in a set of the plan that shows its place, or a new one (painted and checked as any). One the round
    // cannot place stands in the set of the nearest scene that has one, and the render says so. What still has nothing
    // to stand in (a blank card) stops it, with every reason.
    const ownNotes: string[] = [];
    // The plan every later re-staging is briefed from: without what could not be had, so no round stages a shot there
    // again, nor asks its picture again (the integration test's look round painted the refused quay a second time).
    let restagePlan = castPlan;
    const ownLost = mockRun ? [] : unshowable.filter((u) => u.kind === 'own-place');
    if (ownLost.length) {
      for (const u of ownLost) if (u.shotKey) this.keptAway.add(u.shotKey);
      await ctx.progress(ownPlaceProgress(ownLost), { step: 'ownset', shots: ownLost.map((u) => ({ shotKey: u.shotKey, lost: u.lost, why: u.why })) });
      const round = ownPlaceRestaging(ownLost, castPlan);
      restagePlan = round.plan;
      const restaged = await this.timed('restage', () => this.restage(round.fixes, inputs, title, round.plan, lib, cast, built, maxHold, 'ownset'));
      if (restaged) {
        built = restaged.built;
        restagedBefore.push(...restaged.shots);
      }
      const placed = restaged?.shots ?? [];
      if (placed.length) await ctx.progress(`Never blank: ${placed.length} of ${ownLost.length} shot(s) staged again in a place the render has: ${placed.join(', ')}`, { step: 'ownset', placed });
      const left = this.unshowable(built, cast);
      if (left.some((u) => !u.standsIn)) throw new NonRetryableError(new NeverBlankError(left.filter((u) => !u.standsIn)).message);
      const standing = left.map((shot) => ({ shot, set: RenderStageParams.safeParse(built.final.find((x) => x.id === shot.id)?.params).data?.set.background ?? null }));
      if (standing.length) {
        ownNotes.push(...standing.map(({ shot, set }) => `${shot.shotKey ?? shot.id}: ${standsInNote(shot, set)}`));
        await ctx.progress(standsInProgress(standing), { step: 'ownset', standing: standing.map(({ shot, set }) => ({ shotKey: shot.shotKey, set, why: shot.why })) });
      }
    }

    // What the scenes as first built break: the cast check says how many actors the first staging dropped (KI-649).
    let firstProblems: StagingProblem[] = [];
    if (staging) {
      const problems = this.stagingProblems(built, inputs, cast.missing, cast.aspects);
      firstProblems = problems;
      // Said and shown (SHOWN-1, KI-901): what the first staging does not show of what its words name and its briefs
      // ask, said before any round changes a shot. The report's 'shown' check is read on the scenes as rendered: this
      // is the figure it is held against. Information: it decides nothing, and a note that cannot be written is never
      // a reason to fail the render.
      if (built.shown?.flags.length) {
        try {
          await ctx.progress(shownFirstLine(built.shown), { step: 'precheck', shown: built.shown.flags.map((f) => ({ shotKey: f.shotKey, kind: f.kind })) });
        } catch (err) {
          ctx.signal.throwIfAborted();
          ctx.logger.warn({ err: err instanceof Error ? err.message : String(err) }, "the 'Said and shown' note could not be written: the render goes on");
        }
      }
      // A round keeps a shot's new staging only where it breaks no more of the rules than the staging it had (JUDGE-1,
      // KI-882): a shot is staged again from its brief, and an answer that mends one rule can break two.
      const noWorse = (before: readonly StagingProblem[]) => {
        const was = rulesBroken(before);
        return (next: Built) => brokenMore(was, this.stagingProblems(next, inputs, cast.missing, cast.aspects));
      };
      // A map holds nobody (MAP-2): the people rule is not staged again for a map shot; the narrator presents it (KI-891).
      const first = mendable(problems, built.maps);
      if (first.maps.length) await ctx.progress(`Staging rules: ${mapsKeptNote(first.maps)}`, { step: 'precheck', maps: first.maps });
      // SHOWN-1 (KI-901), built and switched off (cfg.shownRestage): the 'shown' check's reasons for this round, by
      // shot. Off, the default, there are none: the round is gathered and sent word for word as before the check.
      const shownAsk = cfg.shownRestage && built.shown ? shownReasons(built.shown, (key) => ownKey(this.keyGuard?.keys, key)) : null;
      if (first.restage.length || shownAsk?.lines.size) {
        const fixes = stagingFixes(first.restage);
        // The shots going back for what they do not show alone (KI-901): none while the fix is off.
        const shownAlone: string[] = [];
        if (shownAsk?.lines.size) {
          // A shot going back for a rule is told what it does not show too, and a few more go back for that alone. All
          // else of the round is as it is: a shot whose people cannot be drawn is dropped below, a new staging that
          // breaks more of the rules is not kept, and the second round reads the rules only.
          const { joined, told } = addShownReasons(fixes, shownAsk, inputs.shots.map((s) => s.key));
          shownAlone.push(...joined);
          await ctx.progress(`Said and shown: ${joined.length} shot(s) go back to be staged again for what they do not show alone${joined.length ? ` (${joined.join(', ')})` : ''}; ${told.length} going back for a rule are told it too`, { step: 'precheck', shown: { joined, told } });
        }
        // A shot left with nobody because its people could not be drawn is not re-staged: nobody can come back (KI-616).
        const split = withoutLostToCast([...fixes.keys()].map((shotKey) => ({ shotKey })), built, cast.missing);
        for (const l of split.lost) fixes.delete(l.item.shotKey);
        if (split.lost.length) await ctx.progress(`Staging rules: ${lostToCastNote(split.lost)}`, { step: 'precheck', lost: split.lost.map((l) => ({ shotKey: l.item.shotKey, people: l.people })) });
        if (fixes.size) {
          await ctx.progress(`Staging rules: ${fixes.size} shot(s) break one before the render (${[...first.restage.filter((p) => fixes.has(p.shotKey)).map((p) => `${p.shotKey} ${p.check}`), ...shownAlone.filter((k) => fixes.has(k)).map((k) => `${k} shown`)].join(', ')}): re-staged with the reasons`, { step: 'precheck', problems: first.restage });
          const restaged = await this.timed('restage', () => this.restage([...fixes].map(([shotKey, issues]) => ({ shotKey, issues })), inputs, title, restagePlan, lib, cast, built, maxHold, 'precheck', noWorse(problems)));
          if (restaged) {
            built = restaged.built;
            restagedBefore.push(...restaged.shots);
            if (restaged.shots.length < fixes.size) await ctx.progress(`Staging rules: ${fixes.size - restaged.shots.length} of ${fixes.size} shot(s) kept the staging they had: their re-staging could not be made or drawn (over the ceiling, the call failed, or its answer could not be staged or drawn), or broke more of the rules than it`, { step: 'precheck' });
          } else await ctx.progress('Staging rules: the re-staging could not be made (over the ceiling, the call failed, or its answers could not be staged or drawn, or broke more of the rules); the render goes on to a second round', { step: 'precheck' });
          // JUDGE-1 (KI-882): a second round before the video for what the first left. The owner, on story 1's seventh
          // render: "check fails after the render for empty scenes etc etc surely we can run a judge pass before and
          // after the render"; its 23 shots re-staged before the render left its people and captions checks failing.
          // What still breaks one is staged once more (the 'precheck2' calls, under the ceiling), told that the staging
          // it was given last time broke it; a shot keeps its new staging only where it breaks fewer of the rules or as
          // many.
          const left = this.stagingProblems(built, inputs, cast.missing, cast.aspects);
          const leftMendable = mendable(left, built.maps).restage;
          const again = againFixes(leftMendable, new Set(fixes.keys()));
          for (const l of withoutLostToCast([...again.keys()].map((shotKey) => ({ shotKey })), built, cast.missing).lost) again.delete(l.item.shotKey);
          if (again.size) {
            await ctx.progress(`Staging rules, second round: ${again.size} shot(s) still break one after the first re-staging (${leftMendable.filter((p) => again.has(p.shotKey)).map((p) => `${p.shotKey} ${p.check}`).join(', ')}): staged once more, told the staging they had broke it`, { step: 'precheck', problems: leftMendable });
            const second = await this.timed('restage', () => this.restage([...again].map(([shotKey, issues]) => ({ shotKey, issues })), inputs, title, restagePlan, lib, cast, built, maxHold, 'precheck2', noWorse(left)));
            if (second) {
              built = second.built;
              restagedBefore.push(...second.shots.filter((k) => !restagedBefore.includes(k)));
            }
            const still = new Set((second ? this.stagingProblems(built, inputs, cast.missing, cast.aspects) : left).map((p) => p.shotKey));
            await ctx.progress(`Staging rules, second round: ${second?.shots.length ?? 0} of ${again.size} shot(s) staged again; ${still.size ? `${still.size} shot(s) still break one: the render goes on and its checks say so` : 'none breaks one now'}`, { step: 'precheck', staged: second?.shots ?? [], left: [...still] });
          }
        }
      }
    }

    // 7. Files: sprites and sets, sourced images, the narration, the music.
    const dir = await mkdtemp(join(tmpdir(), 'docengine-animation-'));
    try {
      const pub = join(dir, 'public');
      const fetched = new Set<string>();
      // Every stored file the render reads from its public directory (the report's publicFiles, where he is on screen).
      const publicFiles = new Map<string, string>();
      // True where the line check's set pictures changed (a set drawn or drawn again): the scenes are built again.
      const fetchFiles = async (): Promise<boolean> => {
        // With each set's picture, the pieces cut from it (KI-787).
        const pieces = [...this.pieces.values()].flatMap((p) => [...(p.got?.files ?? [])]);
        const asks = this.gapReaderOn();
        const todo = [...cast.files, ...pieces].filter(([path, key]) => !fetched.has(`${path}\u0000${key}`));
        // The step's time is the clock's while any drawing is being read (several are, side by side, where a reader is asked).
        let reading = 0;
        let since = 0;
        const timed = async <T>(read: () => Promise<T>): Promise<T> => {
          if (reading++ === 0) since = Date.now();
          try {
            return await read();
          } finally {
            if (--reading === 0) this.stepsMs.gaps = (this.stepsMs.gaps ?? 0) + (Date.now() - since);
          }
        };
        const faces = await this.recordedFaces(todo.map(([path]) => path), cast);
        const place = async (path: string, key: string, got: GapsRead) => {
          if (got.bytes) {
            await mkdir(dirname(join(pub, path)), { recursive: true });
            await writeFile(join(pub, path), got.bytes);
          } else await this.download(got.key, join(pub, path));
          // A drawing on the move heads the way the stage walks it (KI-858): one drawn heading left is mirrored. So is
          // one whose check recorded its person facing left (KI-982): the stage turns each as if it faced right. Where
          // the report lists the render's files (he is on screen), the mirrored drawing is kept as the file it lists.
          let shown = got.key;
          if (movingAs(path) === 'walk' || faces.has(path)) {
            const drawn = new Uint8Array(await readFile(join(pub, path)));
            const turned = await headedRight(path, drawn, faces.get(path) ?? null);
            if (turned) await writeFile(join(pub, path), turned);
            if (turned && mascot) shown = await keepHeaded(this.storage, lib.channelId, turned);
            if (turned) this.headed.add(path);
            else this.headed.delete(path);
          }
          fetched.add(`${path}\u0000${key}`);
          publicFiles.set(path, shown);
        };
        // A person's or a prop's drawing is drawn with the white paper it encloses cleared (KI-725): every drawing read
        // once as the local tests leave it, then, where the render has a reader, the reader asked about what they left
        // white, the drawings likeliest to hold paper first: its share of the render's ceiling may not pay for every
        // question (SW-091, paper-gaps.ts). The first error (the job interrupted, a file that cannot be fetched) stops
        // the rest and is the fetch's.
        const drawings = new Map<string, GapsDrawing>();
        try {
          await readCastGaps({
            files: todo,
            read: (path, key, o) => timed(() => this.withoutPaperGaps(lib, path, key, o)),
            place,
            reader: asks ? { version: GAP_READER_VERSION, pool: GAP_READER_POOL } : null,
            drawings,
          });
        } finally {
          // The depth model's memory is let go of before anything else runs.
          if ([...drawings.values()].some((d) => d.ran)) await releaseVision();
        }
        const gaps = gapsTally([...drawings.values()], asks);
        const refused = this.gapBudget?.refused ?? null;
        if (gaps.read || gaps.stored || gaps.failed.length)
          await ctx.progress(`Paper gaps: ${paperGapsNote({ ...gaps, noRoom: refused ? refused.share + refused.ceiling + refused.unpriced : 0 })}`, { step: 'gaps', drawings: gaps.drawings, regions: gaps.regions, read: gaps.read, stored: gaps.stored, failed: gaps.failed, ...(gaps.reader ? { reader: { ...gaps.reader, notAsked: refused } } : {}) });
        // Each set's picture: people's heads are kept off its lines (KI-829), and the narrator, where he is on (KI-743).
        const sets = await this.readSetPictures(pub, cast);
        // Each prop's picture as drawn: a close-up is kept clear of what it draws, not its rectangle (KI-847).
        const fills = await this.readFills(pub, cast);
        return sets || fills;
      };
      await this.timed('files', async () => {
        await fetchFiles();
        if (this.lastResortSet) {
          await mkdir(dirname(join(pub, ANCHOR_SET_PATH)), { recursive: true });
          await writeFile(join(pub, ANCHOR_SET_PATH), this.lastResortSet.bytes);
        }
        for (const [path, a] of inputs.sourced) {
          await this.download(a.storageKey, join(pub, path));
          publicFiles.set(path, a.storageKey);
        }
        // The narrator's vector set into pub/mascot, as spec.narrator.files names it.
        for (const f of mascot ?? []) {
          await this.download(f.ref.storageKey, join(pub, f.path));
          publicFiles.set(f.path, f.ref.storageKey);
        }
      });

      // One head size and one head place per person whatever the pose (STAGE-1, KI-735): every character sprite the
      // render has, measured, and measured again whenever its drawings change (one drawn again after the look judge
      // saw a defect, or brought in by a re-staging, is another picture: its head another size, in another place).
      // A drawing of someone seated or low is never the one a person's drawings are sized against (KI-796).
      const lowDrawn = (sprite: string) => SEATED_POSE.test(/\/([^/]+)\.png$/.exec(sprite)?.[1] ?? '') || this.seated.has(sprite);
      let measuredOf = new Set<string>();
      /** How many character drawings are new or drawn again since they were last measured (0: none, nothing measured). */
      const measure = async (): Promise<number> => {
        const now = new Set([...publicFiles].filter(([path]) => basePathOf(path) !== null).map(([path, key]) => `${path}\u0000${key}`));
        const changed = [...now].filter((x) => !measuredOf.has(x)).length;
        if (!changed && now.size === measuredOf.size) return 0;
        measuredOf = now;
        const measured = await this.timed('poses', () => measurePoses(publicFiles.keys(), (path) => readFile(join(pub, path)).then((b) => new Uint8Array(b), () => null), { low: lowDrawn }));
        this.poseScale = measured.scales;
        this.poseHead = measured.heads;
        this.poseOff = measured.offModel;
        this.poseSizes = measured.sizes;
        this.poseReference = measured.references;
        this.poseShapes = measured.shapes;
        this.poseApart = measured.apart;
        return Math.max(1, changed);
      };
      /** What the measures say, for the progress line (`again`: how many drawings were measured again, after the first time). */
      const posesSaid = async (again = 0): Promise<void> => {
        const kept = posesMoved(built.assembled.spec.scenes);
        // A drawing off its person's model is shown only where no other drawing of theirs in its shot can stand in
        // (KI-796); a person most of whose drawings are built unlike their base drawing is sized against one of those.
        const named = (path: string) => /([^/]+\/[^/]+)\.png$/.exec(path)?.[1] ?? path;
        const off = this.poseOff.size ? `; ${this.poseOff.size} drawing(s) off their person's model (a head far too large or too small for the body), shown only where no other drawing of the person in the shot can stand in: ${[...this.poseOff].map(([path, by]) => `${named(path)} (${by}×)`).join(', ')}` : '';
        const rebased = this.poseReference.size ? `; ${this.poseReference.size} person(s) sized against one of their own drawings, their base drawing built unlike most of them: ${[...this.poseReference.values()].map(named).join(', ')}` : '';
        const headed = this.headed.size ? `; ${this.headed.size} drawing(s) made facing or heading left, mirrored to face right as the stage takes them: ${[...this.headed].map(named).join(', ')}` : '';
        if (!this.poseScale.size && !kept && !off && !rebased && !headed && !again) return;
        const first = again ? `Poses, measured again (${again} drawing(s) new or drawn again)` : 'Poses';
        await ctx.progress(`${first}: ${this.poseScale.size} pose(s) drawn at their own size, so each person keeps one head size; ${kept} change(s) of pose moved sideways, so the head stays in place${off}${rebased}${headed}`, { step: 'poses', scaled: this.poseScale.size, kept, offModel: this.poseOff.size, rebased: this.poseReference.size, headed: this.headed.size, ...(again ? { again } : {}) });
      };
      /**
       * The files fetched, the drawings measured again where they changed, and the scenes built again with them
       * (`always`; else only where a set's picture or a measure changed).
       */
      const refetch = async (always = true): Promise<void> => {
        const sets = await fetchFiles();
        const again = await measure();
        // A drawing painted again is read again for what flight needs of it (KI-802): a helicopter's front by its new
        // shape, a set's open sky in its new picture (only what changed is read).
        const flown = await this.readSkies(lib, cast);
        if (always || sets || again || flown) built = this.build(built.planned, cast.available, maxHold, inputs, cast.aspects);
        if (again) await posesSaid(again);
      };
      const measured = (await measure()) && (this.poseScale.size || this.poseHead.size || this.poseOff.size);
      // The tops of the story's furniture are read from its drawings once their files are here (KI-983): a bed's level
      // part, which its picture's shape does not say.
      const topsRead = [...this.flatTops].some((sprite) => this.propFills.get(sprite)?.fill);
      if (measured || topsRead) built = this.build(built.planned, cast.available, maxHold, inputs, cast.aspects);
      if (measured) await posesSaid();

      // The narration on the video's clock, fetched and metered once: his mouth, then the mix (it is reused there).
      if (narrator) {
        await this.timed('narration', () => this.placeNarration(built.assembled, dir, source.narration));
        // From here the set's lines are kept off him (KI-743): his drawing and the sets' pictures, read from the files.
        await this.timed('lines', () => this.readLines(pub, cast, narrator));
        built = await this.timed('lines', async () => this.build(built.planned, cast.available, maxHold, inputs, cast.aspects));
      }
      if (built.narrated) {
        const { report: p, plan: np, lines, rooms } = built.narrated;
        // The sets' lines kept off him (KI-743), where the check ran.
        const kept = lines ? `; the sets' lines kept off him: ${lines.scored} frame(s) scored, ${lines.cameras} shot(s)' cameras moved (over its limits ${lines.before} → ${lines.after}), ${lines.places} place(s) in his corner, kept at the ${lines.held} cut(s) he stands still at (KI-831)` : '';
        // His presenter beats' rooms kept clear through their places (KI-760).
        const roomed = rooms?.length ? `; the room for ${rooms.length} presenter beat(s) kept clear through the shots of its place` : '';
        await ctx.progress(
          `Narrator: on screen ${Math.round(p.coverage * 100)}% of the story (target ${Math.round(p.target * 100)}%, floor ${Math.round(p.min * 100)}%) in ${np.windows.length} window(s); ${np.taken.length} optional step-aside(s); ${p.overlaps} overlap(s)${kept}${roomed}`,
          { step: 'narrator', coverage: p.coverage, windows: np.windows.length, taken: np.taken, overlaps: p.overlaps, ...(lines ? { lines } : {}), ...(rooms?.length ? { rooms } : {}) },
        );
      }

      // 8. The look judge on stills of every scene, drawn from the spec before any video (FIX-AT-SOURCE, SW-049): what it
      // finds is fixed here, at the step that causes it. A drawing defect it sees in a person or a prop is checked and
      // drawn again; a scene under the bar is re-staged once; the scenes changed are looked at once more. The video is
      // then rendered once, and a finished render is never rendered again on its own.
      const threshold = lookThresholdOf(inputs.guide.content, cfg.lookThreshold);
      const look: LookReviewReport = { ran: false, threshold, rounds: 0, scenes: [], ok: true, notes: [] };
      const judged = await this.timed('look', () => this.judge('look.1', built, pub, inputs, dir));
      if (judged) {
        look.ran = true;
        look.rounds = 1;
        look.scenes = judged.scores;
        look.notes.push(...judged.notes);
        // KI-908: what each look asked and scored, for the scenes no round scored (look.unjudged, below).
        const looks: (typeof judged | null)[] = [judged];
        // The drawings first: a picture drawn again changes every scene that shows it, and what the re-staging works from.
        const drawn = await this.timed('cast', () => this.fixDrawings('redraw.1', judged.defects, lib, cast, built));
        look.notes.push(...drawn.notes);
        const touched = scenesShowing(built.assembled.spec.scenes, drawn.paths);
        if (drawn.paths.length) {
          // The new pictures on disk, whatever is looked at again: the video draws from them (and the line check reads
          // them), each person's drawings measured again.
          await refetch();
        }
        // The narrator in the way of a scene he is on screen in (an issue labelled "NARRATOR:", or one saying he covers
        // something in a scene that must be fixed, KI-889): code steps him aside for it (reason 'look'), with no
        // choreography call; his issues are no re-staging fix.
        const onScreen = shownIn(built);
        const away = narrator ? lookAwayScenes(judged.scores, onScreen) : [];
        for (const id of away) this.lookAway.add(id);
        const under = judged.scores
          .filter((x) => !x.ok && x.shotKey && staged.some((sh) => sh.key === x.shotKey))
          .map((x) => (narrator ? { ...x, issues: storyIssues(x.issues, x.score) } : x))
          .filter((x) => !narrator || x.issues.length > 0 || !away.includes(x.id));
        // A scene left with nobody because its people could not be drawn is not re-staged: nobody can come back (KI-616).
        const split = withoutLostToCast(under, built, cast.missing);
        if (split.lost.length) look.notes.push(lostToCastNote(split.lost));
        const failing = split.restage;
        // A shot whose answer lost a person to a key nobody has (KI-649) is re-staged with the cast check's reason too:
        // story 1's look judge saw only that "the judges are missing", and the re-staging, told only that, invented the
        // same keys again.
        const withCast = staging ? withCastFixes(failing, this.stagingProblems(built, inputs, cast.missing, cast.aspects)) : failing;
        // COST-3 (KI-632): re-staged only where ANIMATION_LOOK_RESTAGE is on. Story 1's fifth render re-staged all 107 of
        // its scenes, drew 77 pictures for them and judged them again for no gain (mean score 4.86 before, 4.80 after).
        const restaged = failing.length && cfg.lookRestage ? await this.timed('restage', () => this.restage(withCast, inputs, title, restagePlan, lib, cast, built, maxHold)) : null;
        if (failing.length && !cfg.lookRestage) look.notes.push(`${failing.length} scene(s) under ${threshold}: not re-staged (the look review's re-staging is off, KI-632)`);
        else if (failing.length && !restaged) look.notes.push(`${failing.length} scene(s) under ${threshold} kept the staging they had: the re-staging could not be made (over the ceiling, the call failed, or its answers could not be staged or drawn)`);
        else if (restaged && restaged.shots.length < failing.length) look.notes.push(`${failing.length - restaged.shots.length} of ${failing.length} scene(s) under ${threshold} kept the staging they had: their re-staging could not be made or drawn (over the ceiling, the call failed, or its answer could not be staged or drawn)`);
        if (restaged) built = restaged.built;
        else if (away.length) built = this.build(built.planned, cast.available, maxHold, inputs, cast.aspects);
        if (away.length) look.notes.push(...lookAwayNote(away, shownIn(built), 'look'));
        // Only the scenes the round staged anew (KI-870: a shot whose run went unanswered keeps the staging it had).
        const restagedIds = new Set(failing.filter((f) => restaged?.shots.includes(f.shotKey!)).map((f) => f.id));
        const redone = new Set([...restagedIds, ...away, ...touched]);
        if (redone.size) {
          // A set the re-staging drew is read for the line check, a pose it brought in is measured: its scenes are built
          // again with them.
          await refetch(false);
          const again = await this.timed('look', () => this.judge('look.2', built, pub, inputs, dir, redone));
          looks.push(again);
          look.rounds = 2;
          if (again) {
            look.notes.push(...again.notes);
            // What the second look still sees drawn wrong is drawn again before the video too; nothing is looked at a third time.
            const last = await this.timed('cast', () => this.fixDrawings('redraw.2', again.defects, lib, cast, built));
            look.notes.push(...last.notes);
            if (last.paths.length) {
              const after = scenesShowing(built.assembled.spec.scenes, last.paths);
              await refetch();
              if (after.length) look.notes.push(`${after.join(', ')}: drawn again after the second look, not looked at a third time`);
            }
            // What the second look still finds him in the way of, he steps aside for too (KI-889): code, no call, and
            // nothing looked at a third time. Story 1's ninth render's second look labelled him over the helicopter in
            // SH111 (scored 2) and the video kept him there.
            const away2 = narrator ? lookAwayScenes(again.scores, shownIn(built), this.lookAway) : [];
            if (away2.length) {
              for (const id of away2) this.lookAway.add(id);
              built = this.build(built.planned, cast.available, maxHold, inputs, cast.aspects);
              look.notes.push(...lookAwayNote(away2, shownIn(built), 'second look'));
            }
          }
          look.scenes = look.scenes.map((x) => {
            if (!redone.has(x.id)) return x;
            const wasRestaged = restagedIds.has(x.id);
            const next = again?.scores.find((y) => y.id === x.id);
            return next ? { ...next, restaged: wasRestaged } : { ...x, restaged: wasRestaged, issues: [...x.issues, 'not judged again (the second look call could not be made)'] };
          });
        }
        look.ok = look.scenes.every((x) => x.ok);
        // KI-908: the scenes asked that no round scored are named (80 of 107 once became notes and the check passed on
        // the 27 that were scored). They are flagged by the 'look' check; nothing is asked, staged or failed for them.
        look.unjudged = unjudgedScenes(looks);
      } else look.notes.push(ctx.providers.ai.info.mock ? 'not run: the AI provider is MOCK (no vision)' : 'not run: the look judge call could not be made (over the ceiling or it failed)');

      // 9. The silent render, once (checkpointed in storage).
      const silent = join(dir, 'silent.mp4');
      const render = await this.renderSilent('render', built.assembled.spec, specHashOf(built.assembled.spec), pub, silent);
      const { assembled, stills, reports, fallbacks } = built;
      const spec = assembled.spec;
      const specHash = specHashOf(spec);

      // 10. Narration on the output timeline, the music cue plan and its stems, the mix (checkpointed).
      const tracks = await eligibleTracks(ctx.db, inputs.guide);
      const cuePlan = planMusicCues({
        scenes: assembled.cueScenes,
        words: assembled.timelineWords,
        profile: inputs.guide.content.musicTone,
        tracks: tracks.map((t) => ({ id: t.id, tones: t.tones, energy: t.energy, durationMs: t.durationMs, enabled: t.enabled, claimStatus: t.claimStatus })),
        // NS-10: what the episode's stories before this one play, so that four stories do not share one tune.
        ...(isSample(input) ? {} : { heard: await tracksHeardBefore(ctx.db, input.renderId) }),
      });
      const used = tracks.filter((t) => cuePlan.cues.some((c) => c.trackId === t.id));
      // The guide's music levels (MUSIC-2: as heard where it says so; a guide before it mixes as it did).
      const musicLevels = musicLevelsOf(inputs.guide.content.musicTone);
      const narrationOnly = cuePlan.cues.length === 0;
      const mixedKey = buildAssetKey({ projectId: ctx.project.id, kind: 'VIDEO_CLIP', assetId: `${input.renderId}-mix`, ext: 'm4a' });
      const mixed = join(dir, 'mix.m4a');
      // Sound effects (SW-030): the ambience of each place and the spot effects of the choreographer's answers.
      const soundIn = sfx ? this.soundInputs(spec, assembled, inputs, sfx) : null;
      const soundPlan = soundIn ? planSounds(soundIn) : null;
      // A sample keeps what its sound was planned from, for the Sample page's sound preview (SOUND-3, sfx/preview.ts).
      const narrationAssetId = isSample(input) ? source.metadata.narrationAssetId : undefined;
      const soundKept: SoundStaging | null =
        soundIn && typeof narrationAssetId === 'string'
          ? soundStaging({ durationMs: spec.durationMs, offsetMs: assembled.offsetMs, narrationAssetId, scenes: soundIn.scenes, words: soundIn.words, answers: this.sounds, cueScenes: assembled.cueScenes })
          : null;
      const MixStep = z.object({ specHash: z.literal(specHash), storageKey: z.string(), levels: z.unknown().nullable(), loudness: z.object({ integratedLufs: z.number(), truePeakDb: z.number() }), sfx: z.unknown().optional() });
      let mixedNow = false;
      const mix = await this.timed('mix', () =>
        this.steps.step('mix', MixStep, async () => {
          mixedNow = true;
          await ctx.progress(narrationOnly ? 'Mixing: narration only (no eligible music for the channel)' : `Mixing: narration + ${cuePlan.cues.length} music cue(s) (${Math.round(cuePlan.coverage * 100)}% of the video)`, { step: 'mix', cues: cuePlan.cues.length });
          // Where the narrator's mouth was metered, the narration is already on the output timeline: it is reused.
          const placed = this.narration && this.narration.offsetMs === assembled.offsetMs && this.narration.durationMs === spec.durationMs ? this.narration.file : null;
          let narration = placed;
          if (!narration) {
            const audio = await source.narration();
            const src = join(dir, `narration-source.${AUDIO_EXT[audio.mimeType] ?? 'bin'}`);
            await writeFile(src, audio.bytes);
            narration = join(pub, NARRATION_FILE);
            await runFfmpeg(narrationArgs(src, narration, assembled.offsetMs, spec.durationMs), ctx.signal);
          }
          const cues: MixCue[] = [];
          for (const c of cuePlan.cues) {
            const track = used.find((t) => t.id === c.trackId)!;
            const asset = await ctx.db.mediaAsset.findUniqueOrThrow({ where: { id: track.assetId } });
            const file = join(dir, 'music', `${track.id}.${AUDIO_EXT[asset.mimeType] ?? 'bin'}`);
            await this.download(asset.storageKey, file);
            cues.push({ file, startMs: c.startMs, endMs: c.endMs, offsetMs: c.offsetMs, fadeInMs: c.fadeInMs, fadeOutMs: c.fadeOutMs, role: c.role, id: c.trackId });
          }
          if (!sfx || !soundPlan) {
            const r = await mixAudio({ narration, cues, words: assembled.timelineWords, out: mixed, durationMs: spec.durationMs, musicLevels, signal: ctx.signal });
            await this.storage.put(mixedKey, await readFile(mixed), { contentType: 'audio/mp4', metadata: { render: input.renderId } });
            return { specHash, storageKey: mixedKey, levels: r.music, loudness: { integratedLufs: r.loudness.integratedLufs, truePeakDb: r.loudness.truePeakDb } };
          }
          // The sounds (generated once for the render, or from the shared library), then the mix with them; a story
          // whose sounds cannot be had, or whose mix with them fails, is mixed without them and says so.
          const sounds = await this.sounds_(soundPlan, dir);
          await ctx.progress(`Sound effects: ${sounds.cues.length} in the mix (${sounds.ensured.generated} generated, ${sounds.ensured.reused} reused, ${sounds.ensured.missing.length} could not be had)`, { step: 'mix', sounds: sounds.cues.length });
          const effects: MixEffects = mixEffectsOf(sounds.cues, sfx);
          let r: MixAudioResult;
          let mixedWithout: string | null = null;
          try {
            r = await mixAudio({ narration, cues, words: assembled.timelineWords, out: mixed, durationMs: spec.durationMs, effects, musicLevels, signal: ctx.signal });
          } catch (err) {
            if (ctx.signal.aborted || !sounds.cues.length) throw err;
            mixedWithout = `the mix with them failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`;
            await ctx.progress(`Sound effects left out: ${mixedWithout}`, { step: 'mix' });
            r = await mixAudio({ narration, cues, words: assembled.timelineWords, out: mixed, durationMs: spec.durationMs, effects: { cues: [], rule: sfx }, musicLevels, signal: ctx.signal });
          }
          await this.storage.put(mixedKey, await readFile(mixed), { contentType: 'audio/mp4', metadata: { render: input.renderId } });
          const inMix = mixedWithout ? [] : sounds.placed;
          const report: Omit<SfxReport, 'costUsd'> = {
            rule: sfx,
            placed: inMix,
            beds: inMix.filter((p) => p.role === 'ambience').length,
            spots: inMix.filter((p) => p.role === 'spot').length,
            generated: sounds.ensured.generated,
            reused: sounds.ensured.reused,
            missing: sounds.ensured.missing,
            dropped: soundPlan.dropped,
            inherited: soundPlan.inherited.length,
            clear: soundPlan.clear,
            levels: r.effects ?? null,
            mixedWithout,
            notes: sounds.ensured.notes,
            // With flair: the kinds, the density, and any spot effect over the narrator's words (measured peak less its fade there).
            ...(flairOf(sfx)
              ? {
                  flair: flairReport(
                    inMix,
                    spec.durationMs,
                    spotsOverSpeech(mixedWithout ? [] : sounds.cues.map((c) => ({ ...c, id: c.id ?? '' })), (id) => r.effects?.effects.find((e) => e.id === id)?.peakRatioDb ?? null, assembled.timelineWords),
                  ),
                }
              : {}),
          };
          return { specHash, storageKey: mixedKey, levels: r.music, loudness: { integratedLufs: r.loudness.integratedLufs, truePeakDb: r.loudness.truePeakDb }, sfx: report };
        }),
      );
      if (!mixedNow) await this.download(mix.storageKey, mixed);

      // 11. Mux, probe, checks.
      const out = join(dir, 'render.mp4');
      await this.timed('mux', () => muxVideo(silent, mixed, out, ctx.signal));
      const probe = await this.timed('probe', () => probeVideo(out, { width: spec.width, height: spec.height, durationMs: spec.durationMs }, ctx.signal));
      // The finished file decoded once and held against its spec (FILECHECK-1, KI-897). It only reads: a scan that
      // cannot run or finish says so in the 'file-scan' check and changes nothing else of the render.
      const fileScan = await this.timed('file-scan', () => scanStoryFile(out, spec, ctx.signal));
      const levels = mix.levels as { ok?: boolean } | null;
      const sfxStep = sfx ? ((mix.sfx ?? null) as Omit<SfxReport, 'costUsd'> | null) : null;
      const stillOk = stills.every((x) => x.ok);
      const rejected = cast.qa.filter((q) => q.status === 'REJECTED');
      const bare = bareScenes(spec.scenes);
      // What still breaks one of the channel's staging rules after the re-staging (none without them): its checks, and the report's staging for the Judge.
      const stagingLeft = staging ? this.stagingProblems(built, inputs, cast.missing, cast.aspects) : [];
      // What the mix read beyond its rule (information only: the mixer's LevelInformation). None from a mix without
      // music, or from one saved before it was read.
      const mixInfo = (mix.levels as MixAudioResult['music'])?.information;
      const checks: AnimationCheck[] = [
        { name: 'probe', ok: probe.check?.ok ?? false, detail: probe.check?.ok ? `${probe.width}×${probe.height}, SAR ${probe.sar}, ${probe.durationSec.toFixed(2)} s, ${probe.videoCodec}/${probe.audioCodec}` : (probe.check?.problems.join('; ') ?? 'not checked') },
        { name: 'music-levels', ok: narrationOnly || levels?.ok === true, detail: narrationOnly ? 'narration only: no eligible track for the channel (flagged)' : levels?.ok ? 'every cue and the bus keep the level rule' : 'a cue or the bus breaks the level rule (see the levels report)' },
        { name: 'motion', ok: stillOk, detail: stillOk ? `no stage scene holds still longer than ${maxHold} ms` : `${stills.filter((x) => !x.ok).map((x) => `${x.id} (${x.longestStillMs} ms)`).join(', ')} hold still longer than ${maxHold} ms` },
        // With where the music sits under the voice, as the mix read it (information).
        { name: 'music', ok: !narrationOnly, detail: narrationOnly ? 'no music: narration only' : `${cuePlan.cues.length} cue(s), ${Math.round(cuePlan.coverage * 100)}% of the video${typeof mixInfo?.music === 'string' ? `; ${mixInfo.music}` : ''}` },
        // How even the narration's level is over its speech (information: nothing levels one take against the next).
        ...(typeof mixInfo?.narration?.said === 'string' ? [{ name: 'narration-level', ok: mixInfo.narration.ok === true, detail: mixInfo.narration.said }] : []),
        { name: 'sets', ok: bare.length === 0, detail: bare.length ? `${bare.length} stage scene(s) have no set (no set could be had and the channel has no set anchor): ${bare.join(', ')}` : 'every stage scene stands in a set' },
        { name: 'style-anchors', ok: !!this.anchors.character, detail: this.anchors.character ? `cast drawn from the channel's style anchor(s)${this.anchors.set ? ' (character and set)' : ' (character)'}` : anchorNotes.join('; ') },
        { name: 'cast-qa', ok: rejected.length === 0 && cast.missing.length === 0, detail: rejected.length || cast.missing.length ? `${rejected.length} item(s) rejected by the asset QA${rejected.length ? ` (${rejected.map((q) => `${q.kind}:${q.key}`).join(', ')})` : ''}, ${cast.missing.length} missing: their scenes avoid them` : `${cast.qa.length} new item(s) passed the asset QA` },
        // The look review; a scene it asked about and never scored fails it too (lookCheck, KI-908).
        lookCheck(look, ctx.providers.ai.info.mock),
        // The narrator on screen: at least the profile's floor, his corner meeting no face, pop or label.
        ...(built.narrated ? [built.narrated.check] : []),
        // Continuity at the cuts within one place (information: KI-740).
        ...(built.continuity ? [continuityCheck(built.continuity)] : []),
        // What a shot's words name or its brief asks for that is not in the picture (information: SHOWN-1, KI-901):
        // where the story has a cast plan. None for a sample, and none where the check could not be read.
        ...(built.shown ? [shownCheck(built.shown)] : []),
        // What flies (information: KI-802): none where the story asked for no flight.
        ...(built.flights?.check ? [built.flights.check] : []),
        // Who is left standing in a solid thing at their feet (information: KI-816): none where no set was read for them.
        ...(built.solids ? [solidsCheck(built.solids)] : []),
        // Whose head is left on the set's painted lines (information: KI-829): none where no set's picture was read.
        ...(built.heads ? [headsCheck(built.heads)] : []),
        // What became of a person staged twice in a scene (information: GROUP-1, KI-834): where people may be added.
        ...(addsPeople(inputs.guide.content) ? [groupsCheck(built.planned)] : []),
        // The props that were another thing of their kind (information: KIND-1, KI-838): where the story has things of its own.
        ...(storyThings(inputs.subjects).length || built.planned.some((x) => x.notes.some((n) => n.includes(KIND_STAND_IN_NOTE) || n.includes(KIND_LEFT_OUT_NOTE))) ? [kindsCheck(built.planned)] : []),
        // The places shown as the story left them (information: STATE-1, KI-836): where a lasting change was heard.
        ...(this.after?.changes.length ? [stateCheck(this.after)] : []),
        // Whose drawings the render's are (information: KEYGUARD-1, KI-895): where each story keeps its own. A later
        // render reads it.
        ...(this.keyGuard ? [castKeysCheck({ keys: this.keyGuard.keys, held: this.keyGuard.held, filed: cast.created.filter((x) => ownsKey(this.keyGuard!.keys, x.key.split('/')[0]!)).length, redirected: [...this.keyGuard.redirected, ...redirectedIn(built.planned)], others: this.keyGuard.others })] : []),
        // Who is left near or calm beside a danger as built (information: THREAT-1, KI-835): where one was on stage.
        // As built (DANGER-2, KI-850): with the dangers the places carried on, and the poses drawn as the base drawing.
        ...(built.dangers?.size ? [dangerCheck(dangersLeft(built.final, built.dangers, built.poseApart), [...built.dangers.values()].map((danger) => ({ danger })))] : built.planned.some((x) => x.danger) ? [dangerCheck(dangersLeft(built.final, new Map(built.planned.flatMap((x) => (x.danger ? [[x.id, x.danger] as const] : [])))), built.planned)] : []),
        // Sound effects (a channel with them only): their levels (counted) and what was placed (information).
        ...(sfxStep ? sfxChecks(sfxStep) : []),
        // The channel's staging rules (SW-031) on the scenes as rendered: what still breaks one fails the render.
        ...stagingChecks(staging, stagingLeft, restagedBefore, firstProblems, { captions: !!captionsBandOf(inputs.guide.content), presented: new Set(built.narrated?.modes?.presented ?? []) }),
        // The finished file itself (FILECHECK-1, KI-897): flash and blank frames (counted); its black, frozen and
        // silent stretches and the scan's own state (information).
        ...fileScanChecks(fileScan),
      ];

      // 12. The MP4 as a media asset, the row.
      const bytes = await readFile(out);
      const checksum = createHash('sha256').update(bytes).digest('hex');
      // KI-907: a restart between storing the film and recording the render stored it twice (a new id, the bytes and a
      // row on each attempt). The film an earlier attempt of this render stored, byte for byte, is used as it is.
      const already = await this.storedFilm(checksum, bytes.byteLength);
      const assetId = already?.id ?? randomUUID();
      const storageKey = already?.storageKey ?? buildAssetKey({ projectId: ctx.project.id, kind: 'VIDEO_CLIP', assetId, ext: 'mp4' });
      const mock = ctx.usedMockProvider() || ctx.providers.storage.info.mock || ctx.providers.image.info.mock || ctx.providers.ai.info.mock;
      if (already) await ctx.progress(`The finished video was stored by an earlier attempt of this render (asset ${assetId}): it is not stored again`, { step: 'store', assetId, reused: true });
      else {
        await this.timed('store', () => this.storage.put(storageKey, bytes, { contentType: 'video/mp4', metadata: { render: input.renderId } }));
        await ctx.db.mediaAsset.create({
          data: {
            id: assetId,
            projectId: ctx.project.id,
            languageVersionId: ctx.job.languageVersionId,
            kind: 'VIDEO_CLIP',
            storageKey,
            mimeType: 'video/mp4',
            sizeBytes: BigInt(bytes.byteLength),
            durationMs: Math.round(probe.durationSec * 1000),
            width: probe.width,
            height: probe.height,
            checksumSha256: checksum,
            provider: FILM_PROVIDER,
            isMock: mock,
            metadata: { renderId: input.renderId, ...source.metadata, attributions: used.map((t) => t.attribution).filter(Boolean) } as Prisma.InputJsonValue,
          },
        });
      }
      const costs = await this.spent();
      // STAGEKEEP-1 (KI-896, F6): the story's staging is kept before the render is recorded as finished, so the file
      // the next render reads is never older than the last finished render. Never a reason to fail or change this one.
      // KI-896: what counts against a shot's staging is what the render itself counts (stagingFaults): a map shot's
      // people rule and a presented scene's are not faults of the staging.
      const stagingKept = await this.keepStaging({ inputs, staged, final: spec.scenes, reports, left: stagingFaults(stagingLeft, { maps: built.maps, presented: new Set(built.narrated?.modes?.presented ?? []) }), look: look.scenes });
      // KI-982: what the story's sound was planned from is kept beside its render.
      if (soundIn) {
        const { scenes, words } = soundIn;
        const { offsetMs, cueScenes } = assembled;
        const heard = { durationMs: spec.durationMs, offsetMs, scenes, words, answers: this.sounds, cueScenes };
        await this.keepSound(heard, source, mock);
      }
      // KI-978: what became of the cast's words and of the poses the scenes stage, counted, so none is lost unsaid.
      const stagedNotes = [...plan.notes, ...this.restagedNotes];
      const poses = this.stagedCast ? posesTold(stagedNotes, built.planned) : null;
      const castTold = this.stagedCast ? [...planTold(castPlan.notes, stagedNotes), ...(poses ? [poses] : [])] : [];
      const report: AnimationRenderReport = {
        width: spec.width,
        height: spec.height,
        durationMs: spec.durationMs,
        scenes: {
          total: spec.scenes.length,
          byTemplate: countBy(spec.scenes.map((x) => x.template)),
          bySource: countBy(reports.map((r) => r.source)),
          list: reports,
        },
        fallbacks,
        newCast: cast.created,
        missingCast: cast.missing,
        music: {
          narrationOnly,
          coverage: cuePlan.coverage,
          cues: cuePlan.cues.map((c) => ({ trackId: c.trackId, title: used.find((t) => t.id === c.trackId)?.title ?? c.trackId, startMs: c.startMs, endMs: c.endMs, role: c.role, tone: c.tone, reason: c.reason })),
          attributions: [...new Set(used.map((t) => t.attribution).filter((a): a is string => !!a))],
          notes: [...cuePlan.notes, ...(narrationOnly ? ['no eligible track for the channel\'s tones: narration only'] : [])],
        },
        levels: mix.levels ?? null,
        loudness: mix.loudness,
        stillCheck: { maxStaticHoldMs: maxHold, ok: stillOk, scenes: stills },
        probe,
        fileScan,
        checks,
        checksPassed: checks.filter((c) => !INFORMATION_CHECKS.includes(c.name)).every((c) => c.ok),
        render: { frames: render.frames, framesPerSecond: render.framesPerSecond, renderMs: Math.round(render.renderMs), bundleMs: Math.round(render.bundleMs) },
        costs: { estimateUsd: input.estimateUsd, ceilingUsd: input.maxCostUsd, spentUsd: costs.total, aiUsd: costs.ai, imagesUsd: costs.image },
        stepsMs: { ...this.stepsMs, total: Date.now() - started },
        castPlan: planReport(castPlan, [...anchorNotes, ...plainNotes, ...ownNotes, ...setNotes, ...castTold]),
        chapters: chaptersOf(inputs.shots, reports, inputs.words.map((w) => ({ text: w.text, startMs: w.startMs + assembled.offsetMs }))),
        castQa: cast.qa,
        ...(cast.recheck ? { castRecheck: { ...cast.recheck, costUsd: Math.round(cast.recheck.costUsd * 1e6) / 1e6 } } : {}),
        castReview,
        look,
        ...(this.director ? { director: this.director } : {}),
        guide: { id: inputs.guide.guideId, version: inputs.guide.version },
        // A member segment says where its narration starts (the Director's segment row and the episode's captions read it).
        ...(renderVariantOf(ctx.project.kind) === 'EPISODE_MEMBER' ? { variant: 'EPISODE_MEMBER' as const, narrationOffsetMs: assembled.offsetMs } : {}),
        // The narrator: his measures, and every stored file the render read (an episode renders a member's clips again without him).
        ...(built.narrated ? { presenter: built.narrated.report, publicFiles: await this.publicFilesOf(publicFiles) } : {}),
        // The channel's staging rules (SW-031): each shot and rule still broken, which the Judge names to the owner (KI-353).
        ...(staging ? { staging: { problems: stagingLeft.map((p) => ({ check: p.check, sceneId: p.sceneId, shotKey: p.shotKey, reason: p.reason })) } } : {}),
        ...(stagingKept ? { stagingKept } : {}),
      };
      // Sound effects (SW-030): what was placed, the levels and what the sounds cost (generation; the voice slot's calls).
      const stored = sfxStep ? { ...report, sfx: { ...sfxStep, costUsd: costs.sfx } satisfies SfxReport } : report;
      await ctx.db.$transaction(async (tx) => {
        if (isSample(input)) {
          await tx.projectEvent.create({
            data: { projectId: ctx.project.id, jobId: ctx.job.id, type: EVENT.ANIMATION_RENDER_FINISHED, message: `The sample finished: ${(spec.durationMs / 1000).toFixed(1)} s, checks ${report.checksPassed ? 'passed' : 'flagged'}`, data: { renderId: input.renderId, sampleId: input.renderId, assetId, checksPassed: report.checksPassed } as Prisma.InputJsonValue },
          });
          return;
        }
        await tx.animationRender.update({
          where: { id: input.renderId },
          data: { status: 'SUCCEEDED', spec: spec as unknown as Prisma.InputJsonValue, report: JSON.parse(JSON.stringify(stored)) as Prisma.InputJsonValue, assetId, costUsd: costs.total, checksPassed: report.checksPassed, error: null, finishedAt: new Date() },
        });
        await tx.projectEvent.create({
          data: { projectId: ctx.project.id, jobId: ctx.job.id, type: EVENT.ANIMATION_RENDER_FINISHED, message: `Animated render of storyboard v${input.version} finished: ${(spec.durationMs / 1000).toFixed(1)} s, checks ${report.checksPassed ? 'passed' : 'flagged'}`, data: { renderId: input.renderId, assetId, checksPassed: report.checksPassed } as Prisma.InputJsonValue },
        });
      });
      await this.steps.clear();
      // The checkpoints and the chunks once the render is recorded (a restart before that still finds them).
      for (const key of [render.storageKey, mixedKey, ...this.silentKeys]) await this.storage.delete(key).catch(() => undefined);
      await deleteChunks(this.storage, input.renderId).catch(() => 0);
      const summary = summaryOf(report, input, source.what);
      ctx.logger.info(summary.data, summary.line);
      await ctx.progress(summary.line, summary.data);
      // A sample's job result is its record: the report and the spec's narrator and captions, as its page reads them.
      if (isSample(input))
        return {
          renderId: input.renderId,
          sampleId: input.renderId,
          assetId,
          ...summary.data,
          report: JSON.parse(JSON.stringify(stored)) as unknown,
          narrator: !!spec.narrator,
          captions: spec.captions ? { style: spec.captions.style, words: spec.captions.words.length, look: spec.captions.look ?? null } : null,
          ...(soundKept ? { sound: JSON.parse(JSON.stringify(soundKept)) as unknown } : {}),
        };
      return { renderId: input.renderId, assetId, ...summary.data };
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /**
   * KI-907: the finished film an earlier attempt of this render stored before a restart, or null: the same bytes (their
   * checksum), filed for this render, and still in storage at their size. Anything else, and a lookup that fails,
   * stores the film as before.
   */
  private async storedFilm(checksum: string, size: number): Promise<{ id: string; storageKey: string } | null> {
    const { ctx, input } = this;
    try {
      const rows = await ctx.db.mediaAsset.findMany({ where: { projectId: ctx.project.id, kind: 'VIDEO_CLIP', checksumSha256: checksum }, orderBy: { createdAt: 'asc' }, take: 20, select: { id: true, storageKey: true, mimeType: true, provider: true, checksumSha256: true, metadata: true } });
      const film = storedFilmOf(rows, input.renderId, checksum);
      return film && (await this.storage.head(film.storageKey))?.size === size ? { id: film.id, storageKey: film.storageKey } : null;
    } catch (err) {
      ctx.signal.throwIfAborted();
      ctx.logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'the videos stored for this render could not be looked up: the finished video is stored as before');
      return null;
    }
  }

  private anchors: LoadedAnchors = { character: null, set: null, problems: [] };
  /** The cast plan's vehicles and other large objects, by sprite (PILOT-FIX-5a: the cut-out cartoon without a guide; empty elsewhere). */
  private largeProps: ReadonlySet<string> = new Set();
  /** The plan's props with a flat top, by sprite (KI-983, prop-tops.ts): what a new story stages over one is on it. */
  private flatTops: ReadonlySet<string> = new Set();
  /** The poses drawn with a table, and which it is (CastState.tables): that table is no prop beside them. */
  private posed: ReadonlyMap<string, string> = new Map();
  /** Each large prop's drawing and its kind (largeKindOf): the camera holds whole the ones a shot's words name (FRAME-1, KI-837). */
  private largeKinds: ReadonlyMap<string, string> = new Map();
  /** The plan's rooms and vehicles (CUT-2). */
  private places: PlacesOf = { rooms: new Map(), vehicles: new Map() };
  /** The art director's cast plan (the cast check names the keys a shot may use from it), its sets as this story stages them (KI-803). */
  private castPlan: CastPlan | null = null;
  /**
   * A set key an answer may name → the key its scenes are staged under (KI-803): a library set with the story's own
   * vehicle painted in → its twin, or the twin of a set no shot staged the vehicle in → back to the set.
   */
  private twins: ReadonlyMap<string, string> = new Map();
  /** A twin's background path → its set's (KI-803): a scene in a twin is in that place, by its name. */
  private setOrigins: ReadonlyMap<string, string> = new Map();
  /** The places the story changes, staged as it left them (KI-836, state.ts): the after sets of the settled plan. */
  private after: PlacesAfter | null = null;
  /**
   * KEYGUARD-1 (KI-895): whose drawings this render's are (storyKeys() decides it, the same on a Retry and after a
   * restart), how many the story held when the render started, how many rows carry a story's tag where the story is
   * from before the tags (left alone), and the keys asked under another key and filed under the story's own (the
   * 'cast-keys' check counts them; none is the aim). Null: the switch is off, and a drawing is found by its key alone.
   */
  private keyGuard: { keys: StoryKeys; held: number; others: number; redirected: Set<string> } | null = null;
  /**
   * Whether this story files its drawings under its own tag (KI-978): never a sample, a story from before the tags
   * (story 1), nor any story while the switch is off. The prompts are given it, and tell a new story more (KI-982).
   */
  private newStory = false;
  /**
   * KI-982: the staging each shot of the round at hand has as the round begins (showNow), shown to the choreographer
   * with its notes. Fixed for the round: a call asked in the round's batch and the same one asked alone, or again
   * after a restart, are word for word the same.
   */
  private now: ReadonlyMap<string, SceneOutput> = new Map();
  /** KI-982: those of them whose place can no longer be used (placesGone). */
  private placeless: ReadonlySet<string> = new Set();
  /** Whether the channel's cast is planned by its staging rules (KI-978: checkCastPlan's `staged`). */
  private stagedCast = false;
  /** What planning a round of re-staged shots noted (KI-978): counted in the report with the story's own notes. */
  private readonly restagedNotes: string[] = [];
  /**
   * Where the choreographer may add people (SW-031): the most this render may add (extraPeopleOf its choreographed
   * shots, PILOT-FIX-6) and the people it has added so far, whichever staging added them. A section's call, the
   * precheck's re-staging and the look's each see the people added before them, by key, and never count one twice.
   */
  private extraLimit = EXTRA_PEOPLE_MIN;
  /** The director's review of the first staging (DIRECT-REVIEW), for the report; null where it did not run. */
  private director: NonNullable<AnimationRenderReport['director']> | null = null;
  private extras: CastPlanCharacter[] = [];
  /** Background path → where objects can rest in it (null: unknown, props rest on the floor). */
  private readonly surfaces = new Map<string, SetSurfaces | null>();
  /**
   * Background path → the picture its light and surfaces were read from (KI-788: a cast set's storage key): a set
   * painted again is read again.
   */
  private readonly readFrom = new Map<string, string>();
  /**
   * Set path → its pieces (KI-787, set-pieces.ts) and the picture they were cut from (its storage key); `got` null: none
   * (no solid thing worth one, or the cut could not be made).
   */
  private readonly pieces = new Map<string, { from: string; got: SetPieces | null }>();
  /**
   * Set path → its open sky (KI-802, set-sky.ts) and the picture it was measured from (its storage key); `sky` null: its
   * picture shows none. A set that is not here was not measured: nothing flies in it.
   */
  private readonly skies = new Map<string, { from: string; sky: SetSky | null }>();
  /**
   * Which way an aircraft's drawing faces (KI-802), by its sprite path, each with the picture it was read from (its
   * storage key): a helicopter's by its shape (flight.ts tailFront; `front` undefined: its shape does not say), and any
   * aircraft's as the cast review read it.
   */
  private readonly shapeFronts = new Map<string, { from: string; front: 'left' | 'right' | undefined }>();
  /**
   * What each prop's picture draws (CLOSE-2, KI-847, drawn-fill.ts), by its sprite path, with the stored file it was read
   * from; `fill` null: it could not be read (the prop is then in a close-up's way by its rectangle).
   */
  private readonly propFills = new Map<string, { from: string; fill: DrawnFill | null }>();
  private reviewFronts: ReadonlyMap<string, { from: string; front: 'left' | 'right' | 'none' }> = new Map();
  /** The cast's public-dir paths → storage keys (the render's, read live): whose pictures the pieces are of. */
  private castFiles: ReadonlyMap<string, string> = new Map();
  /** Background path → the light its sprites are graded with (null: none). */
  private readonly ambient = new Map<string, Ambient | null>();
  /** Background path → the colour of its picture's foot where it is plain (null: not plain), measured with its light (KI-783). */
  private readonly feet = new Map<string, string | null>();
  /** Pose sprite → its share of the actor's height (STAGE-1, pose-scale.ts), measured once the sprites are downloaded. */
  private poseScale = new Map<string, number>();
  /** Character sprite → where its head is across its picture (KI-735, pose-scale.ts), measured with the scales. */
  private poseHead = new Map<string, PoseHead>();
  /** Pose sprite drawn off its person's model → how many times too large its head is for its body (KI-796). */
  private poseOff = new Map<string, number>();
  /** Drawings made heading left on the move (KI-858) or recorded facing left (KI-982), mirrored as they are fetched. */
  private headed = new Set<string>();
  /** A person's base drawing → the drawing of theirs they are sized against instead, where most are built unlike the base (KI-796). */
  private poseReference = new Map<string, string>();
  /** Character sprite → its measures (pose-scale.ts): the check of each head's size through a change of pose reads them. */
  private poseSizes = new Map<string, FigureSize>();
  /** Character sprite → its head's outline (KI-829, pose-scale.ts), measured with the scales. */
  private poseShapes = new Map<string, HeadShape>();
  /** Pose sprite → how far its drawing departs from its person's base drawing (DANGER-2, KI-850, pose-scale.ts), measured with the scales. */
  private poseApart = new Map<string, number>();
  /**
   * Each set's picture (by path) and the stored file it was read from (a set drawn again is read again): people's
   * heads are kept off its lines (KI-829), and the narrator, where he is on (KI-743).
   */
  private readonly setPictures = { sets: new Map<string, SetPicture>(), from: new Map<string, string>() };
  /** Background path → its edges as the stage draws the whole set (KI-829), with the picture they were made from. */
  private readonly headFields = new Map<string, { picture: SetPicture; field: EdgeField }>();
  /** The cast's pose sprites drawn sitting on a seat (SYS-1g: the render's cast state's). */
  private seated: ReadonlySet<string> = new Set();
  /** With a narrator: background path → the mean luma of his corner in it (null: not measured), for his halo. */
  private readonly cornerLuma = new Map<string, number | null>();
  /**
   * The set's lines kept off the narrator (KI-743), from the build after the narration is placed: his drawing in pieces,
   * each set's picture (setPictures') and what each run of shots came to, so a later build works again only the runs
   * that changed.
   */
  private lines: { figure: NarratorFigure; sets: Map<string, SetPicture>; memo: LinesMemo } | null = null;
  /** With a narrator: the scenes the look judge found him in the way in (he steps aside for them, reason 'look'). */
  private readonly lookAway = new Set<string>();
  /** With a narrator: the narration placed on the output timeline (its file outside the public directory) and metered. */
  private narration: { offsetMs: number; durationMs: number; file: string; envelope: LoudnessEnvelope } | null = null;
  private narrationSource: string | null = null;
  /** How long after its timings' clock the narration is heard (an MP3's priming): the lively mouth is timed on the sound (SW-031). */
  private narrationLate = 0;

  /** What is rendered: an approved storyboard version and its pinned narration, or a channel's sample (narrated now, under the cap). */
  private async source(): Promise<RenderSource> {
    const { ctx, cfg, input } = this;
    if (isSample(input)) {
      const own = { ...ctx, providers: { ...ctx.providers, storage: this.storage } };
      return sampleSource(own, input, (usd) => this.fits(usd));
    }
    const inputs = await loadRenderInputs(ctx.db, { projectId: ctx.project.id, storyboardId: input.storyboardId, version: input.version }).catch((err: unknown) => {
      throw err instanceof Error && 'httpStatus' in err ? new NonRetryableError(err.message) : err;
    });
    if (inputs.storyboard.row.status !== 'APPROVED') throw new NonRetryableError(`Storyboard v${input.version} is ${inputs.storyboard.row.status}, not approved: only an approved version is rendered`);
    const assemblyId = inputs.storyboard.row.voiceAssemblyId;
    if (!assemblyId) throw new NonRetryableError(`Storyboard v${input.version}'s narration no longer exists`);
    return { inputs, what: `storyboard v${input.version}`, narration: () => orStopped(cfg.narrationAudio(assemblyId), ctx.signal), metadata: { storyboardId: input.storyboardId, storyboardVersion: input.version }, voiceAssemblyId: assemblyId };
  }

  /** The narrator's approved vector set from the channel's brand registry (as the episode's frame render reads it), as public-dir downloads. */
  private async mascot(channelId: string): Promise<{ path: string; ref: BrandFileRef }[]> {
    let assets: PresenterMascotAssets;
    try {
      assets = presenterMascotAssets(await channelBrandAssets(this.ctx.db, channelId));
    } catch (err) {
      if (err instanceof BrandRegistryError) throw new NonRetryableError(`The channel's profile puts its narrator on screen, but ${err.message.replace(/^The/, 'the')}`);
      throw err;
    }
    const files = mascotDownloads(assets);
    const awaiting = files.filter((f) => f.ref.awaitingApproval);
    if (awaiting.length) throw new NonRetryableError(`The narrator's files ${awaiting.map((f) => f.path).join(', ')} await the owner's approval: they are not used as approved art`);
    return files;
  }

  /** The narration on the output timeline of `assembled` (fetched once), metered for the narrator's mouth; the mix reuses the file. */
  private async placeNarration(assembled: AssembledSpec, dir: string, narration: RenderSource['narration']): Promise<void> {
    const { ctx } = this;
    const at = { offsetMs: assembled.offsetMs, durationMs: assembled.spec.durationMs };
    if (this.narration?.offsetMs === at.offsetMs && this.narration.durationMs === at.durationMs) return;
    if (!this.narrationSource) {
      const audio = await narration();
      this.narrationSource = join(dir, `narration-source.${AUDIO_EXT[audio.mimeType] ?? 'bin'}`);
      await writeFile(this.narrationSource, audio.bytes);
      this.narrationLate = narrationLateMs(audio.bytes, audio.mimeType);
    }
    const file = join(dir, 'narration-timeline.wav');
    await runFfmpeg(narrationArgs(this.narrationSource, file, at.offsetMs, at.durationMs), ctx.signal);
    this.narration = { ...at, file, envelope: await meterFrames(file, ctx.signal) };
  }

  /** The report's publicFiles: every stored file fetched into the public directory, the set anchor's included when it was used. */
  private async publicFilesOf(fetched: ReadonlyMap<string, string>): Promise<AnimationPublicFile[]> {
    const out = [...fetched].map(([path, storageKey]) => ({ path, storageKey }));
    if (this.lastResortSet) {
      const row = await this.ctx.db.mediaAsset.findUnique({ where: { id: this.lastResortSet.assetId }, select: { storageKey: true } });
      if (row) out.push({ path: ANCHOR_SET_PATH, storageKey: row.storageKey });
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  /**
   * The line check's inputs (KI-743) from the public directory: his drawing in pieces from the vector set as the
   * render reads it (once), and the sets' pictures. Staging polish, never the render's: a drawing that cannot be read
   * leaves the check off, said in the log.
   */
  private async readLines(pub: string, cast: CastState, narrator: NonNullable<ReturnType<typeof narratorOf>>): Promise<void> {
    if (!this.lines) {
      try {
        const files = presenterMascotFilesIn(NARRATOR_DIR);
        const text = new Map<string, string>();
        for (const path of [files.master, ...Object.values(files.poses)]) text.set(path, await readFile(join(pub, path), 'utf8'));
        const figure = await narratorFigure(
          poseDrawings((k) => text.get(k === 'master' ? files.master : files.poses[k])!),
          { height: narrator.height, scale: narrator.scale, bleed: narrator.bleed },
        );
        this.lines = { figure, sets: this.setPictures.sets, memo: new Map() };
      } catch (err) {
        this.ctx.signal.throwIfAborted();
        this.ctx.logger.warn({ err: err instanceof Error ? err.message : String(err) }, "the narrator's drawing could not be read: the set's lines are not kept off him");
        return;
      }
    }
    await this.readSetPictures(pub, cast);
  }

  /**
   * Each set's picture for the line checks, read again where its stored file changed; true where any did. A picture
   * that cannot be read leaves its scenes unchecked, and is not tried again until its stored file changes.
   */
  private async readSetPictures(pub: string, cast: CastState): Promise<boolean> {
    const read = this.setPictures;
    const sets: [string, string][] = [...cast.files].filter(([path]) => needOfPath(path)?.kind === 'set');
    if (this.lastResortSet) sets.push([ANCHOR_SET_PATH, this.lastResortSet.assetId]);
    let changed = false;
    for (const [path, key] of sets) {
      if (read.from.get(path) === key) continue;
      changed = true;
      try {
        read.sets.set(path, await setPictureOf(await readFile(join(pub, path))));
        read.from.set(path, key);
      } catch (err) {
        this.ctx.signal.throwIfAborted();
        read.sets.delete(path);
        read.from.set(path, key);
        this.ctx.logger.warn({ path, err: err instanceof Error ? err.message : String(err) }, "a set's picture could not be read: its lines are not kept off people's heads or the narrator");
      }
    }
    return changed;
  }

  /**
   * What each prop's picture draws (CLOSE-2, KI-847), read again where its stored file changed; true where any did. Only
   * for the look that stages close-ups (build); a picture that cannot be read leaves its prop in the way by its
   * rectangle, and is not tried again until its stored file changes.
   */
  private async readFills(pub: string, cast: CastState): Promise<boolean> {
    if (!this.guideContent || !cartoonWithoutGuide(visualPolicy(this.guideContent.profile))) return false;
    let changed = false;
    for (const [path, key] of cast.files) {
      if (needOfPath(path)?.kind !== 'prop' || this.propFills.get(path)?.from === key) continue;
      changed = true;
      try {
        this.propFills.set(path, { from: key, fill: await drawnFill(new Uint8Array(await readFile(join(pub, path)))) });
      } catch (err) {
        this.ctx.signal.throwIfAborted();
        this.propFills.set(path, { from: key, fill: null });
        this.ctx.logger.warn({ path, err: err instanceof Error ? err.message : String(err) }, "a prop's picture could not be read for what it draws: a close-up keeps clear of its whole rectangle");
      }
    }
    return changed;
  }

  /** A set's edges as the stage draws the whole set (KI-829), made once for each picture read; undefined where none was. */
  private headFieldOf(background: string): EdgeField | undefined {
    const picture = this.setPictures.sets.get(background);
    if (!picture) return undefined;
    const hit = this.headFields.get(background);
    if (hit?.picture === picture) return hit.field;
    const field = edgeField(picture, { zoom: 1, x: 0, y: 0 }, { x0: 0, y0: 0, x1: LINES.screen.width, y1: LINES.screen.height });
    this.headFields.set(background, { picture, field });
    return field;
  }

  /**
   * The surfaces of every set this render may show (and the set anchor): kept on the set row once read (a vision
   * call per set picture, ever: a set painted again is read again, KI-788), read for the anchor each render. A call
   * that cannot be made leaves the floor.
   */
  private async readSurfaces(lib: CastLibrary, cast: CastState): Promise<void> {
    const { ctx, cfg } = this;
    this.castFiles = cast.files;
    const paths = [...cast.files.keys()].filter((p) => needOfPath(p)?.kind === 'set');
    if (this.lastResortSet) paths.push(ANCHOR_SET_PATH);
    const narrator = this.guideContent ? narratorOf(this.guideContent.profile) : null;
    const silent = new SilentCalls();
    for (const path of paths) {
      // What is read is the picture the set has now (KI-788): one painted again since is measured and read again.
      const from = path === ANCHOR_SET_PATH ? `anchor:${this.lastResortSet!.assetId}` : cast.files.get(path)!;
      if (this.readFrom.has(path) && this.readFrom.get(path) !== from) {
        for (const m of [this.ambient, this.feet, this.cornerLuma, this.surfaces]) m.delete(path);
      }
      this.readFrom.set(path, from);
      // With a narrator, the light of his corner in the set too (his halo where it is near-black).
      const corner = narrator && !this.cornerLuma.has(path) ? cornerOf(narrator, cfg.width, cfg.height) : null;
      if (!this.ambient.has(path) || corner) {
        // The set's own light, measured from its picture (no model call): the cast is graded to it. With it, whether
        // its picture's foot is plain, so a floor drawn near the foot can be framed above the captions (KI-783).
        const lit = this.ambient.has(path);
        try {
          const bytes = path === ANCHOR_SET_PATH ? this.lastResortSet!.bytes : await this.storage.get(cast.files.get(path)!);
          if (!lit) {
            this.ambient.set(path, await ambientOf(bytes, cfg.width / cfg.height));
            this.feet.set(path, await footOf(bytes, cfg.width / cfg.height));
          }
          if (corner) this.cornerLuma.set(path, await cornerLumaOf(bytes, corner, cfg.width / cfg.height));
        } catch (err) {
          ctx.signal.throwIfAborted();
          if (storageFailed(err, this.storage)) throw err;
          ctx.logger.warn({ path, err: err instanceof Error ? err.message : String(err) }, 'set light could not be measured');
          if (!this.ambient.has(path)) this.ambient.set(path, null);
          if (!this.feet.has(path)) this.feet.set(path, null);
          if (corner) this.cornerLuma.set(path, null);
        }
      }
      if (this.surfaces.has(path)) continue;
      const key = path === ANCHOR_SET_PATH ? null : needOfPath(path)!.key;
      const row = key ? await ctx.db.castSet.findUnique({ where: { channelId_key: { channelId: lib.channelId, key } }, select: { id: true, surfaces: true } }) : null;
      // The cut-out cartoon also maps the large vehicles painted in a set, so people are not stood in front of them (STAGE-1b).
      const keepClear = !!this.guideContent && cartoonWithoutGuide(visualPolicy(this.guideContent.profile));
      const stored = storedSurfaces(row?.surfaces, keepClear, row ? from : undefined);
      if (stored) {
        this.surfaces.set(path, stored);
        continue;
      }
      if (ctx.providers.ai.info.mock) {
        this.surfaces.set(path, null);
        continue;
      }
      const system = (keepClear ? surfacesClearSystemPrompt : surfacesSystemPrompt)(this.guideContent ? visualPolicy(this.guideContent.profile) : undefined);
      // Nor is a service that is down asked about every set, where no room under the ceiling stops it (KI-969).
      if (silent.down || !(await this.fitsVision(1, system.length + 400))) {
        this.surfaces.set(path, null);
        continue;
      }
      try {
        const bytes = path === ANCHOR_SET_PATH ? this.lastResortSet!.bytes : await this.storage.get(cast.files.get(path)!);
        const image = await forVision(bytes, 1024);
        const read = () => ctx.callProvider(
          'ai',
          'generateObject',
          () =>
            ctx.providers.ai.generateObject({
              task: SURFACES_TASK,
              schema: SurfacesOutput,
              schemaName: 'SetSurfaces',
              system,
              messages: [{ role: 'user', content: 'Map the surfaces of this background.', images: [{ mimeType: 'image/png' as const, data: image, label: 'BACKGROUND' }] }],
              effort: 'low',
              maxTokens: SURFACES_MAX_TOKENS,
              ...(cfg.qaModel ? { model: cfg.qaModel } : {}),
              signal: ctx.signal,
            }),
          { request: { task: SURFACES_TASK, path, promptVersion: keepClear ? SURFACES_CLEAR_PROMPT_VERSION : SURFACES_PROMPT_VERSION }, summarize: (x) => ({ surfaces: x.object.surfaces.length, keepClear: x.object.keepClear?.length ?? null, stand: x.object.stand === undefined ? null : x.object.stand ? x.object.stand.person : 'none', floors: x.object.floors?.length ?? null, solids: x.object.solids?.length ?? null }) },
        );
        const r = await this.wait.outlast(read, this.visionAsk(1, system.length + 400));
        silent.note();
        // Asked for its vehicles, where its people stand and its other floors, a set whose answer names none has none (an
        // empty list, no stand: never "not asked").
        const clean = cleanSurfaces(keepClear ? { ...r.object, keepClear: r.object.keepClear ?? [], stand: r.object.stand ?? null, floors: r.object.floors ?? [], solids: r.object.solids ?? [] } : r.object);
        this.surfaces.set(path, clean);
        // Kept with the picture it was read from (KI-788).
        if (row) await ctx.db.castSet.update({ where: { id: row.id }, data: { surfaces: { ...clean, from } as unknown as Prisma.InputJsonValue } });
      } catch (err) {
        // Surfaces are an aid, never a reason to fail the render: unknown → props rest on the floor.
        ctx.signal.throwIfAborted();
        // An AI account with no credit left or a refused key is: every later answer would be missing too, so the render
        // stops on it.
        if (stopsTheJob(err, ctx.providers)) throw err;
        if (storageFailed(err, this.storage)) throw err;
        silent.note(err);
        ctx.logger.warn({ path, err: err instanceof Error ? err.message : String(err) }, 'set surfaces could not be read');
        this.surfaces.set(path, null);
      }
    }
  }

  /**
   * Each set's pieces (KI-787, set-pieces.ts) for the picture it has: read from the note of an earlier cut of it (no
   * model run), or cut now by the local vision models where its reading names a solid thing at its people's feet.
   * Staging polish, never the render's: a set that cannot be cut keeps its people clear of its solid things (KI-709),
   * said in the log. The models' memory is let go of before anything else runs.
   */
  private async readPieces(lib: CastLibrary, cast: CastState): Promise<void> {
    const { ctx, cfg } = this;
    this.castFiles = cast.files;
    // A MOCK picture is not the set's picture: nothing is cut from it.
    if (ctx.providers.image.info.mock) return;
    const cut: string[] = [];
    const stored: string[] = [];
    const failed: string[] = [];
    const notes: string[] = [];
    let pieces = 0;
    let tried = false;
    try {
      for (const [path, key] of cast.files) {
        const need = needOfPath(path);
        if (need?.kind !== 'set' || this.pieces.get(path)?.from === key) continue;
        // Cut by the reading of this picture only (KI-788).
        const surfaces = this.readFrom.get(path) === key ? (this.surfaces.get(path) ?? null) : null;
        if (!pieceSolids(surfaces).length) {
          this.pieces.set(path, { from: key, got: null });
          continue;
        }
        tried = true;
        try {
          const got = await setPiecesOf({ channelId: lib.channelId, set: need.key, pictureKey: key, picture: () => this.storage.get(key), surfaces, storage: this.storage, aspect: cfg.width / cfg.height });
          this.pieces.set(path, { from: key, got });
          pieces += got.pieces.length;
          (got.stored ? stored : cut).push(`${need.key} (${got.pieces.length})`);
          notes.push(...got.notes.map((n) => `${need.key}: ${n}`));
        } catch (err) {
          ctx.signal.throwIfAborted();
          if (storageFailed(err, this.storage)) throw err;
          ctx.logger.warn({ path, err: err instanceof Error ? err.message : String(err) }, "a set's pieces could not be cut: its people are kept clear of its solid things");
          this.pieces.set(path, { from: key, got: null });
          failed.push(need.key);
        }
      }
    } finally {
      if (tried) await releaseVision();
    }
    if (!cut.length && !stored.length && !failed.length) return;
    const parts = [cut.length ? `cut now from ${cut.join(', ')}` : null, stored.length ? `from earlier cuts of ${stored.join(', ')}` : null, failed.length ? `${failed.join(', ')} could not be cut (their people are kept clear of their furniture)` : null].filter(Boolean);
    await ctx.progress(`Set pieces: ${pieces} piece(s) of furniture at people's feet, drawn over whoever stands behind them: ${parts.join('; ')}`, { step: 'pieces', pieces, cut, stored, failed, notes });
  }

  /**
   * The picture a render draws for a cast file (KI-725, paper-gaps.ts): a person's or a prop's drawing with the white
   * paper it encloses cleared (between an arm and the body, inside a handle), read once per drawing by the local depth
   * model, its cleared copy kept in the channel's library; anything else, or a drawing that cannot be read, as it is.
   * With `asks`, what the depth model leaves white is asked about too (gap-reader.ts), once per drawing. `bytes` is
   * the picture where it was read now (no need to fetch it again).
   */
  private async withoutPaperGaps(lib: CastLibrary, path: string, key: string, o: { asks: boolean; depth: DepthReader }): Promise<GapsRead> {
    const { ctx } = this;
    const kind = needOfPath(path)?.kind;
    // A MOCK picture is not a drawing: nothing is read in it.
    if (ctx.providers.image.info.mock || (kind !== 'character' && kind !== 'pose' && kind !== 'prop')) return { key, bytes: null, gaps: null, failed: false, ran: false };
    try {
      const reader: DrawingReader | null = o.asks ? { version: GAP_READER_VERSION, ask: (question) => this.askGapReader(path, question) } : null;
      const got = await drawingGapsOf({ channelId: lib.channelId, drawingKey: key, drawing: () => this.storage.get(key), storage: this.storage, depth: o.depth, ...(reader ? { reader } : {}) });
      // Each verdict by its region, so a render's readings can be checked against the drawings afterwards.
      if (got.reader?.asked) ctx.logger.info({ path, drawing: key, asked: got.reader.asked, gaps: got.reader.gaps, unanswered: got.reader.unanswered, verdicts: got.reader.verdicts }, "a drawing's white read by the gap reader");
      return { key: got.key, bytes: got.bytes, gaps: got, failed: false, ran: got.read };
    } catch (err) {
      ctx.signal.throwIfAborted();
      if (stopsTheJob(err, ctx.providers)) throw err;
      if (storageFailed(err, this.storage)) throw err;
      ctx.logger.warn({ path, err: err instanceof Error ? err.message : String(err) }, "a drawing's paper gaps could not be read: it is drawn as it is");
      // A failed run may still have loaded the model: its memory is let go of with the others'.
      return { key, bytes: null, gaps: null, failed: true, ran: true };
    }
  }

  /** Whether this render asks a gap reader (KI-725, SW-065): it is given a model for it, and the model is not a MOCK (which sees nothing). */
  private gapReaderOn(): boolean {
    return !!this.cfg.gapReaderModel && !this.ctx.providers.ai.info.mock;
  }

  /**
   * Whether the gap reader's calls in flight (`usd`) fit beside the rest of the render: under the ceiling together with
   * what the render's estimate says the rest of it still needs. The reader is asked while the files are fetched; the
   * look review, its redraws and the re-staging come after, and what the estimate counts for the rest and the rest has
   * not spent yet is theirs (gap-reader.ts, restOwedUsd).
   */
  private async fitsBesideTheRest(usd: number): Promise<boolean> {
    const [{ total }, reader] = await Promise.all([this.spent(), renderSpendOnTask(this.ctx.db, this.input.renderId, GAP_READER_TASK)]);
    return this.fits(usd + restOwedUsd(this.input.estimateUsd, total, reader), 'judge');
  }

  /**
   * One question to the gap reader (gap-reader.ts): its verdicts by colour; null where it was not asked (no room under
   * its share of the render's ceiling, or under the ceiling) or did not answer. Polish, never a reason to fail the
   * render: what it gives no answer for is left as the local tests left it, and asked about by a later render.
   */
  private askGapReader(path: string, question: GapQuestion): Promise<Partial<Record<GapColour, GapVerdict>> | null> {
    const { ctx, cfg } = this;
    this.gapBudget ??= new GapReaderBudget({ shareUsd: GAP_READER_SHARE * this.input.maxCostUsd, spent: () => renderSpendOnTask(ctx.db, this.input.renderId, GAP_READER_TASK), fits: (usd) => this.fitsBesideTheRest(usd) });
    return askGapReader(ctx, { model: cfg.gapReaderModel!, budget: this.gapBudget }, path, question);
  }

  /**
   * The sets' surfaces as this render stages on them: as the channel grounds its props (SW-031), each set's with the
   * pieces cut from the picture it has (KI-787): its people may stand behind those (spacing.ts), drawn under them. In a
   * new story each has the tops of the story's own tables and other furniture beside its own (KI-983), a set whose
   * picture could not be read too: by their drawings' shapes, and, once their files are here, by what those draw.
   */
  private stagedSurfaces(rules: ReturnType<typeof stagingRules>, aspects?: ReadonlyMap<string, number>): Map<string, SetSurfaces | null> {
    const out = new Map(surfacesFor(this.surfaces, rules));
    for (const [path, s] of out) {
      const p = this.pieces.get(path);
      if (s && p?.got?.pieces.length && p.from === this.castFiles.get(path)) out.set(path, { ...s, pieces: p.got.pieces });
    }
    if (!this.flatTops.size) return out;
    const tops: FlatTops = {
      sprites: this.flatTops,
      ...(aspects ? { aspect: (path: string) => aspects.get(path) ?? null } : {}),
      fill: (sprite) => this.propFills.get(sprite)?.fill ?? undefined,
      posed: this.posed,
    };
    for (const [path, s] of out) out.set(path, { ...(s ?? { floorY: FLOOR_Y, surfaces: [] }), tops });
    return out;
  }

  /**
   * What flight reads from the cast's pictures (KI-802, set-sky.ts), where the story has an aircraft: each set's open
   * sky for the picture it has (from the note of an earlier measure, or measured now by the local depth model) and
   * which way each helicopter's drawing faces by its shape. Staging polish, never the render's: in a set whose sky
   * could not be measured nothing flies (its aircraft stands on the ground or is left out, as in a set that shows no
   * sky), said in the log. The model's memory is let go of before anything else runs.
   */
  private async readSkies(lib: CastLibrary, cast: CastState): Promise<boolean> {
    const { ctx } = this;
    this.castFiles = cast.files;
    const flyers = new Map([...this.places.vehicles].filter(([, kind]) => FLYING_KINDS.has(kind)));
    // Only the look that stages flight reads for it (build): another channel's render reads nothing.
    const stages = !!this.guideContent && cartoonWithoutGuide(visualPolicy(this.guideContent.profile));
    // A MOCK picture is not the cast's picture: nothing is read from it.
    if (!stages || !flyers.size || ctx.providers.image.info.mock) return false;
    const open: string[] = [];
    const none: string[] = [];
    const failed: string[] = [];
    let ran = false;
    let changed = false;
    try {
      for (const [path, key] of cast.files) {
        const need = needOfPath(path);
        if (need?.kind === 'prop' && flyers.get(path) === 'helicopter' && this.shapeFronts.get(path)?.from !== key) {
          changed = true;
          try {
            this.shapeFronts.set(path, { from: key, front: await drawnFront(await this.storage.get(key)) });
          } catch (err) {
            ctx.signal.throwIfAborted();
            if (storageFailed(err, this.storage)) throw err;
            ctx.logger.warn({ path, err: err instanceof Error ? err.message : String(err) }, "a helicopter's drawing could not be read for its front: it is flown as the cast review read it, or as drawn");
            this.shapeFronts.delete(path);
          }
        }
        if (need?.kind !== 'set' || this.skies.get(path)?.from === key) continue;
        changed = true;
        try {
          const got = await setSkyOf({
            channelId: lib.channelId,
            set: need.key,
            pictureKey: key,
            picture: () => {
              ran = true;
              return this.storage.get(key);
            },
            storage: this.storage,
          });
          this.skies.set(path, { from: key, sky: got.sky });
          if (got.sky) open.push(`${need.key} (the top ${Math.round(got.sky.bottom * 100)}%)`);
          else none.push(need.key);
        } catch (err) {
          ctx.signal.throwIfAborted();
          if (storageFailed(err, this.storage)) throw err;
          ctx.logger.warn({ path, err: err instanceof Error ? err.message : String(err) }, "a set's sky could not be measured: nothing flies in it");
          this.skies.delete(path);
          failed.push(need.key);
        }
      }
    } finally {
      if (ran) await releaseVision();
    }
    if (!open.length && !none.length && !failed.length) return changed;
    const sets = open.length + none.length + failed.length;
    await ctx.progress(
      `Open sky: ${open.length} of ${sets} set(s) show open sky an aircraft can fly in${open.length ? `: ${open.join(', ')}` : ''}${failed.length ? `; ${failed.join(', ')} could not be measured (nothing flies there)` : ''}`,
      { step: 'sky', open, none, failed },
    );
    return changed;
  }

  /**
   * What this render knows of flight (KI-802, flight.ts): its aircraft by kind (the plan's vehicles), each set's open
   * sky as measured from the picture it has now, and which way each aircraft's drawing faces (a helicopter's by its
   * shape; else, and where its shape does not say, as the cast review read the drawing it has now).
   */
  private flightOf(): Flight {
    const now = (path: string) => this.castFiles.get(path);
    return {
      kind: (sprite) => this.places.vehicles.get(sprite),
      sky: (background) => {
        const s = this.skies.get(background);
        return s && s.from === now(background) ? s.sky : undefined;
      },
      front: (sprite) => {
        const shape = this.shapeFronts.get(sprite);
        const review = this.reviewFronts.get(sprite);
        return (shape && shape.from === now(sprite) ? shape.front : undefined) ?? (review && review.from === now(sprite) ? review.front : undefined);
      },
    };
  }

  private readonly silentKeys: string[] = [];

  /** The scenes' final params (sprites the job has; motion every maxHold) assembled into the spec, with their report rows. */
  private build(planned: readonly PlannedScene[], available: ReadonlySet<string>, maxHold: number, inputs: RenderInputs, aspects?: ReadonlyMap<string, number>) {
    const { ctx, cfg } = this;
    // No bare stage: a scene without a set borrows the nearest scene's, else the channel's set anchor (where that is one
    // of the channel's own places: never where the anchors are style only).
    const anchorPath = this.lastResortSet ? ANCHOR_SET_PATH : null;
    const has = (path: string) => available.has(path) || (anchorPath !== null && path === anchorPath);
    // The channel's render style and caption preset, or no burned-in captions (the guide version the project is pinned to);
    // its motion says how the stage acts (a calm one gets slow camera moves where it holds still too long, never hops).
    const look = renderLookOf(inputs.guide.content);
    const motion = look.style.motion ?? 'cartoon';
    // Sprites the job has, the cast graded to its set, props settled, actors framed, something moving every maxHold.
    // The prop precheck sizes props only for the cut-out cartoon without a guide (the first channel's stagings are as they were):
    // a hand-held object under the hand-held cap, a vehicle or another large object under its own, on the floor (PILOT-FIX-5a).
    // The same look keeps vehicles where they can be and people where they stood in a place (CUT-2, places.ts).
    const sized = cartoonWithoutGuide(visualPolicy(inputs.guide.content.profile)) ? { maxPropHeight: MAX_PROP_HEIGHT, large: { sprites: this.largeProps, maxHeight: MAX_LARGE_PROP_HEIGHT }, places: this.places } : {};
    // Where it keeps people where they stood in a place, who sits on a seat there sits in one drawing all through their
    // visit (SYS-1g).
    const seats = this.seated;
    const seated = sized.places && seats.size ? (sprite: string) => seats.has(sprite) : undefined;
    // With the channel's narrator on screen, each stage scene is also staged with his corner clear (narrator.ts).
    const narrator = narratorOf(inputs.guide.content.profile);
    const spriteAspect = aspects ? (path: string) => aspects.get(path) ?? null : undefined;
    // Props rest on every surface a set was read for, or (SW-031: props grounded) only on its floor and table tops; its
    // people may stand behind the pieces cut from it (KI-787).
    const surfaces = this.stagedSurfaces(stagingRules(inputs.guide.content.profile), aspects);
    const poseScale = this.poseScale.size ? (path: string) => this.poseScale.get(path) : undefined;
    const poseHead = this.poseHead.size ? (path: string) => this.poseHead.get(path) : undefined;
    // A pose drawn as its person's base drawing reads calm beside a danger, whatever its name (DANGER-2, KI-850).
    const poseApart = this.poseApart.size ? (path: string) => this.poseApart.get(path) : undefined;
    // Every drawing measured against its person's base drawing, by person (DANGER-2, KI-850).
    const drawings = this.poseApart.size ? drawingsOf(this.poseApart.keys()) : undefined;
    const offModel = this.poseOff.size ? (path: string) => this.poseOff.has(path) : undefined;
    const poseReference = this.poseReference.size ? (path: string) => this.poseReference.get(basePathOf(path) ?? '') : undefined;
    // Where the channel's look burns captions, no prop is left under their band (KI-739).
    const captions = captionsBandOf(inputs.guide.content);
    // The same look stages what flies in the sky of the sets that show one (KI-802, flight.ts).
    const flight = sized.places ? this.flightOf() : null;
    // The same look keeps people's heads off the set's painted lines (KI-829): each set's edges, each drawing's head.
    const shapes = this.poseShapes;
    const heads = sized.places && shapes.size ? { field: (background: string) => this.headFieldOf(background), shape: (sprite: string) => shapes.get(sprite) } : undefined;
    // The same look holds whole each large thing a shot's words name (FRAME-1, KI-837): the scenes' things, by their words.
    const about = sized.places ? thingsAbout(planned, inputs.words, this.largeKinds) : null;
    // A close-up of a small thing a shot names (CLOSE-1, KI-846): the words heard over each scene, the close-up drawn in
    // the channel's accent and paper colours.
    const heard = sized.places ? heardOver(planned, inputs.words) : null;
    // A prop is in a close-up's way by what its picture draws (CLOSE-2, KI-847).
    const fills = this.propFills;
    const fill = [...fills.values()].some((f) => f.fill) ? (sprite: string) => fills.get(sprite)?.fill ?? undefined : undefined;
    // A thing the words put inside a vehicle is shown there, not set down beside it (INSIDE-1, KI-848): the sentences.
    const sentences = sized.places ? sentencesOver(planned, inputs.words) : null;
    const closeUps = heard?.size ? { heard, look: { ring: look.style.palette.accent, fill: look.style.palette.paper }, ...(fill ? { fill } : {}), ...(sentences?.size ? { sentences } : {}) } : null;
    // One moment of the story under one light across places (KI-778): the clock times the sentences name.
    const args: Parameters<typeof buildScenes>[0] = { planned, has, anchorPath, ambient: this.ambient, feet: this.feet, surfaces, maxHold, motion, ...sized, ...(poseScale ? { poseScale } : {}), ...(poseHead ? { poseHead } : {}), ...(poseApart ? { poseApart } : {}), ...(drawings?.size ? { drawings } : {}), ...(offModel ? { offModel } : {}), ...(poseReference ? { poseReference } : {}), ...(seated ? { seated } : {}), ...(stagingRules(inputs.guide.content.profile)?.grounded ? { grounded: true } : {}), ...(stagingRules(inputs.guide.content.profile)?.people ? { people: true } : {}), ...(spriteAspect ? { spriteAspect } : {}), ...(narrator ? { narrator: { height: narrator.height, scale: narrator.scale, bleed: narrator.bleed, aspect: cfg.width / cfg.height } } : {}), ...(captions ? { captions } : {}), ...(flight ? { flight } : {}), ...(heads ? { heads } : {}), ...(about?.size ? { about } : {}), ...(closeUps ? { closeUps } : {}), ...(sentences?.size ? { sentences } : {}) };
    const built = buildScenes(args);
    const { stills, reports, fallbacks } = built;
    // What a build lost of the flights it was asked for (KI-802), by the presenter rooms it was built with: the scenes
    // may be built again for the narrator, and he says which rooms' build he kept.
    const roomsKey = (ids: Iterable<string>) => [...ids].sort().join('|');
    const lostBy = new Map<string, FlightsLost>([[roomsKey([]), built.flights]]);
    const assemble = (scenes: readonly SpecScene[], n?: RenderNarrator) =>
      assembleSpec({
        scenes,
        shots: inputs.shots,
        words: inputs.words,
        title: { text: ctx.project.title, subtitle: ctx.project.workingTitle ?? ctx.project.topic },
        width: cfg.width,
        height: cfg.height,
        titleMs: cfg.titleMs,
        ...look,
        // An anthology episode's story is a member segment (§6.5): no title card, no burned-in captions.
        variant: renderVariantOf(ctx.project.kind),
        ...(n ? { narrator: n } : {}),
      });
    // His windows, step-asides, reactions and mouth planned over the assembled scenes, and the spec again with spec.narrator.
    const narrated = narrator
      ? narrate({
          final: built.final,
          stills,
          reports,
          corners: built.corners ?? new Map(),
          ...(built.asides ? { asides: built.asides } : {}),
          assemble,
          shots: inputs.shots,
          narrator,
          files: presenterMascotFilesIn(NARRATOR_DIR),
          look: this.lookAway,
          ...(built.maps ? { maps: built.maps } : {}),
          lumas: this.cornerLuma,
          emotions: inputs.emotions ?? [],
          words: inputs.words,
          ...(inputs.characters ? { characters: inputs.characters } : {}),
          narrationLateMs: this.narrationLate,
          envelope: this.narration?.envelope ?? null,
          maxHold,
          motion,
          surfaces,
          ...(this.largeProps.size ? { large: this.largeProps } : {}),
          captionLook: look.captionLook ?? null,
          ...(spriteAspect ? { aspect: spriteAspect } : {}),
          ...(this.lines ? { lines: { figure: this.lines.figure, sets: this.lines.sets, memo: this.lines.memo } } : {}),
          // Where a place keeps its people and its camera across a cut (CUT-2), a presenter beat's room is kept clear
          // through its visit to the place, the scenes built again (KI-760).
          ...(sized.places
            ? {
                rebuild: (rooms: ReadonlyMap<string, NarratorBox>) => {
                  const again = buildScenes({ ...args, rooms });
                  lostBy.set(roomsKey(rooms.keys()), again.flights);
                  return again;
                },
              }
            : {}),
          // And a cut the camera eased for a presenter beat left a small change of framing at is joined again (KI-800).
          ...(sized.places ? { join: joinCut } : {}),
        })
      : null;
    // Each set's pieces (KI-787) drawn over the people and things standing behind them, where the scenes have put them
    // (after his corner is cleared: what is cut from the set never moves); the spec assembled again where any is.
    // First, the last guard of what flies once more, on the cameras as his presenter beats left them (KI-802): no beat
    // may cut a flight off (presenterRoom), so in a sound build this changes nothing.
    const staged = narrated ? narrated.final : built.final;
    const kept = flight ? flightsKept(staged, { aspect: spriteAspect }) : null;
    for (const [id, ns] of kept?.notes ?? []) reports.find((r) => r.id === id)?.notes.push(...ns);
    // A set's raised floor that is someone's (the judge's bench, KI-841): its owners stand on it behind its front, every
    // shot of the place alike (where the places keep their people; owners.ts).
    const names = new Map((this.castPlan?.characters ?? []).map((c) => [c.key, c.name] as const));
    const owned = sized.places ? ownersAtTheirFloors(kept ? kept.scenes : staged, surfaces, names, { ...(spriteAspect ? { aspect: spriteAspect } : {}), ...(shapes.size ? { shape: (sprite: string) => shapes.get(sprite) } : {}) }) : null;
    for (const [id, ns] of owned?.notes ?? []) reports.find((r) => r.id === id)?.notes.push(...ns);
    const pieced = piecesDrawn(owned ? owned.scenes : kept ? kept.scenes : staged, surfaces, spriteAspect);
    for (const [id, ns] of pieced.notes) reports.find((r) => r.id === id)?.notes.push(...ns);
    const final = pieced.scenes;
    const assembled = !pieced.changed && !kept?.changed && !owned?.changed ? (narrated ? narrated.assembled : assemble(final)) : assemble(final, narrated?.assembled.spec.narrator);
    for (const r of reports) {
      const sc = assembled.spec.scenes.find((y) => y.id === r.id)!;
      r.startMs = sc.startMs;
      r.endMs = sc.endMs;
    }
    if (assembled.spec.scenes[0]!.id === 'title') reports.unshift({ id: 'title', shotKey: null, template: 'motion', source: 'title', startMs: 0, endMs: assembled.spec.scenes[0]!.endMs, notes: [] });
    // What is left of continuity at the cuts within one place, on the scenes as rendered (KI-740): each fault on its
    // scene's row and in the 'continuity' check, which is information only.
    const continuity = sized.places
      ? continuityFlags(assembled.spec.scenes, poseHead ? headPlaceOf(poseHead) : undefined, seated, { ...(this.poseSizes.size ? { headSize: (sprite: string) => this.poseSizes.get(sprite)?.disc } : {}), ...(this.largeProps.size ? { large: (sprite: string) => this.largeProps.has(sprite) } : {}), aspect: spriteAspect, ...(about?.size ? { about } : {}), ...(heard?.size ? { heard, motion } : {}), ...(sentences?.size && sized.places ? { aboard: { sentences, vehicles: sized.places.vehicles } } : {}), glides: true })
      : null;
    for (const c of continuity ?? []) reports.find((r) => r.id === c.scene)?.notes.push(`continuity: ${c.detail}`);
    // Said and shown (SHOWN-1, KI-901): what a shot's words name or its brief asks for that is not in the picture, in
    // the 'shown' check, which is information only, with a note on each such scene. Read for a story's render where
    // the look stages its scenes in places, never for a channel's sample: a sample is staged from a cast plan like any
    // render, so it is left out by name (no check, which is not a pass: its page counts a flagged check against it).
    // The words are on the narration clock, so each scene's time is its planned one: a title scene put first moves
    // every built scene. A throw in it never fails a render.
    const shown =
      sized.places && this.castPlan && !isSample(this.input)
        ? shownOf(
            () => ({ scenes: assembled.spec.scenes, clock: planned, words: inputs.words, shots: inputs.shots, subjects: inputs.subjects, plan: this.castPlan!, links: this.answeredLinks(planned), wordless: stagingRules(inputs.guide.content.profile)?.pops === false, aspect: spriteAspect }),
            (err) => this.shownUnread(err),
          )
        : null;
    for (const f of shown?.flags ?? []) reports.find((r) => r.id === f.scene)?.notes.push(`shown: ${f.detail}`);
    // The story's flights as rendered (KI-802): what is in the air, and what was asked to fly where it cannot, in the
    // 'flight' check, which is information only.
    const lost: FlightsLost = lostBy.get(roomsKey(narrated?.rooms ?? [])) ?? built.flights;
    const flights = flight ? flightReport(assembled.spec.scenes, flight, lost, { aspect: spriteAspect }) : null;
    // Who is left standing in a solid thing at their feet, on the scenes as rendered (KI-816): each on their scene's row
    // and in the 'solids' check, which is information only. None where no set was read for its solid things.
    const solids = inSolids(assembled.spec.scenes, surfaces, spriteAspect ?? (() => undefined));
    for (const x of solids ?? []) reports.find((r) => r.id === x.scene)?.notes.push(`in a solid thing: ${x.who} stands in ${x.solid} (${Math.round(x.share * 100)}% of their width over it, KI-816)`);
    // Whose head is left on the set's painted lines, on the scenes as rendered (KI-829): each on their scene's row and in
    // the 'heads' check, which is information only. None where no set's picture was read.
    const headsLeft = heads ? headsOnLines(assembled.spec.scenes, heads.field, heads.shape, spriteAspect) : null;
    for (const x of headsLeft ?? []) reports.find((r) => r.id === x.scene)?.notes.push(`on the set's lines: ${x.who}'s head (${Math.round(x.contact * 100)}% of the band round it on them, KI-829)`);
    return { planned: [...planned], final, assembled, stills, reports, fallbacks, narrated, caught: built.caught, continuity, shown, flights, solids, heads: headsLeft, dangers: built.dangers ?? null, poseApart, maps: built.maps ?? null };
  }

  /**
   * The set anchor as a scene's last-resort set: only where it is one of the channel's own places (History &
   * Economics). Where the anchors are style only it is another story's place and never stands in for a set.
   */
  private get lastResortSet(): LoadedAnchors['set'] {
    return this.guideContent && anchorIsStyleOnly(visualPolicy(this.guideContent.profile)) ? null : this.anchors.set;
  }

  /** The channel's places change with each story (its anchors are style only): a shot is shown in its own place or not at all. */
  private get ownPlaceOnly(): boolean {
    return !!this.guideContent && anchorIsStyleOnly(visualPolicy(this.guideContent.profile));
  }

  /** Never blank: the shots this build cannot show (see never-blank.ts). */
  private unshowable(built: Pick<ReturnType<RenderRun['build']>, 'planned' | 'final' | 'reports'>, cast: CastState): UnshowableShot[] {
    return unshowableShots({
      planned: built.planned,
      built: { final: built.final, reports: built.reports.filter((r) => r.id !== 'title') },
      ownPlaceOnly: this.ownPlaceOnly,
      rejectedSets: cast.rejectedSets,
      missing: new Map(cast.missing.map((m) => [`${m.kind}:${m.key}`, m.reason])),
      mockPictures: cast.mockPictures,
    });
  }

  /** A silent render of a spec, checkpointed in storage as `step`. */
  private async renderSilent(step: 'render', spec: RenderSpecOf, specHash: string, pub: string, silent: string) {
    const { ctx, cfg, input } = this;
    const silentKey = buildAssetKey({ projectId: ctx.project.id, kind: 'VIDEO_CLIP', assetId: `${input.renderId}-silent`, ext: 'mp4' });
    this.silentKeys.push(silentKey);
    const RenderStep = z.object({ specHash: z.literal(specHash), storageKey: z.string(), frames: z.number(), framesPerSecond: z.number(), renderMs: z.number(), bundleMs: z.number() });
    let rendered = false;
    const render = await this.timed(step, () =>
      this.steps.step(step, RenderStep, async () => {
        rendered = true;
        await ctx.progress(`Rendering ${spec.scenes.length} scenes, ${(spec.durationMs / 1000).toFixed(1)} s at ${spec.width}×${spec.height}`, { step });
        let reported = 0;
        // KI-514: the frames of the parts kept (an earlier attempt's, or unchanged after a re-stage) count as drawn.
        let keptFrames = 0;
        // In chunks (KI-23): the ones an earlier attempt stored whole are kept, the rest rendered and stored one by one.
        const r = await renderVideoInChunks(spec, {
          outFile: silent,
          publicDir: pub,
          signal: ctx.signal,
          store: storageChunkStore(this.storage, input.renderId),
          run: this.runId,
          workDir: join(dirname(silent), `chunks-${step}`),
          targetMs: cfg.chunkMs ?? CHUNK_TARGET_MS,
          ...(cfg.renderChunk ? { render: cfg.renderChunk } : {}),
          onPlan: (e) => {
            keptFrames = e.chunks.filter((c) => c.reused).reduce((n, c) => n + c.frames, 0);
            return this.chunksPlanned(step, e);
          },
          ...(cfg.concurrency ? { concurrency: cfg.concurrency } : {}),
          ...(cfg.browserExecutable ? { browserExecutable: cfg.browserExecutable } : {}),
          onProgress: (q) => {
            const p = wholeRenderProgress(keptFrames, q);
            const tenth = Math.floor(p.progress * 10);
            if (tenth > reported && tenth < 10) {
              reported = tenth;
              void ctx.progress(`Rendering: ${tenth * 10}% (${p.renderedFrames}/${p.totalFrames} frames)`, { step, progress: p.progress }).catch(() => undefined);
            }
          },
        });
        await this.storage.put(silentKey, await readFile(silent), { contentType: 'video/mp4', metadata: { render: input.renderId } });
        return { specHash, storageKey: silentKey, frames: r.frames, framesPerSecond: r.framesPerSecond, renderMs: r.renderMs, bundleMs: r.bundleMs };
      }),
    );
    if (!rendered) {
      await ctx.progress('Rendering: the silent video of an earlier attempt is reused', { step, reused: true });
      await this.download(render.storageKey, silent);
    }
    return render;
  }

  /**
   * What the chunked render keeps, said before it draws: after a restart, the scene it resumes at (the episode's
   * progress reads the event); after a look re-stage, the parts it keeps. Nothing for a video of one chunk.
   */
  private async chunksPlanned(step: 'render', e: ChunkedPlanEvent): Promise<void> {
    const { ctx, input } = this;
    if (e.chunks.length < 2) return;
    const kept = e.chunks.filter((c) => c.reused).length;
    const data = { step, chunks: e.chunks.length, kept, fromEarlierRun: e.fromEarlierRun, scene: e.next ? e.next.firstScene + 1 : null, scenes: e.scenes };
    if (e.fromEarlierRun > 0 && e.next && !this.resumeSaid) {
      this.resumeSaid = true;
      const line = `Rendering: resumed at scene ${e.next.firstScene + 1} of ${e.scenes} after a restart (${kept} of ${e.chunks.length} parts were already drawn)`;
      await ctx.progress(line, data);
      await ctx.db.projectEvent.create({ data: { projectId: ctx.project.id, jobId: ctx.job.id, type: EVENT.ANIMATION_RENDER_RESUMED, message: line, data: { renderId: input.renderId, scene: e.next.firstScene + 1, scenes: e.scenes, kept, chunks: e.chunks.length } as Prisma.InputJsonValue } });
    } else if (!e.next) await ctx.progress(`Rendering: every part was already drawn${e.fromEarlierRun > 0 ? ' before the restart' : ''}; joining them`, data);
    else if (kept > 0) await ctx.progress(`Rendering again: ${kept} of ${e.chunks.length} parts are unchanged and kept; drawing from scene ${e.next.firstScene + 1} of ${e.scenes}`, data);
    else await ctx.progress(`Rendering in ${e.chunks.length} parts of about ${Math.round((this.cfg.chunkMs ?? CHUNK_TARGET_MS) / 1000)} s each: a restart carries on from the part in hand`, data);
  }

  private async download(storageKey: string, file: string): Promise<void> {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, await this.storage.get(storageKey));
  }

  /** The vision model's call estimate under the ceiling (a judge's: short of what is kept for the fixes); false: not made. */
  private async fitsVision(images: number, promptChars: number, use: SpendUse = 'other'): Promise<boolean> {
    if (this.ctx.providers.ai.info.mock) return true;
    return this.fits(this.visionUsd(images, promptChars), use);
  }

  private visionUsd(images: number, promptChars: number): number | null {
    return qaUsd(this.ctx.providers.ai.info, this.cfg.qaModel, qaCallTokens(images, promptChars));
  }

  /** What the wait for the AI service is told of a vision call (KI-969): its estimate, and the ceiling asked again. */
  private visionAsk(images: number, promptChars: number, use: SpendUse = 'other'): AiAsk {
    return {
      ...this.aiAsk(this.visionUsd(images, promptChars), use),
      fits: () => this.fitsVision(images, promptChars, use),
    };
  }

  /** What that wait is told of any other call of the AI service, estimated at `usd`. */
  private aiAsk(usd: number | null, use: SpendUse = 'other'): AiAsk {
    return { by: this.ctx.providers.ai.info.name, usd, fits: () => this.fits(usd, use) };
  }

  /**
   * One structured answer of a step that saves what it is given (the director's review, the cast review): waited for
   * while the service is not answering, and asked for once more with its errors when it does not match its schema, the
   * ceiling asked first (KI-969). Either failure was saved as the step's answer ("not read", "the review call failed")
   * and stood for good. Throws the last failure.
   */
  private async askTwice<T>(
    ask: (correction: string | null, attempt: 1 | 2) => Promise<T>,
    o: AiAsk,
  ): Promise<T> {
    try {
      return await this.wait.outlast(() => ask(null, 1), o);
    } catch (err) {
      this.ctx.signal.throwIfAborted();
      if (stopsTheJob(err, this.ctx.providers)) throw err;
      if (!(err instanceof ProviderError) || !err.retryable || !isSchemaMismatch(err) || !(await o.fits())) throw err;
      return this.wait.outlast(() => ask(answerAgain(err.message), 2), o);
    }
  }

  // ── The art director ─────────────────────────────────────────────────────

  /**
   * KEYGUARD-1 (KI-895): each story keeps its own drawings. Whose keys this story's are is decided here, before
   * anything is looked up, from what does not change while it renders (its kept plan, what its finished renders
   * recorded): the same on a Retry and after a restart. A new story sees only the rows under its own tag and files
   * everything under it; a story from before the tags sees every row that carries no tag, as it always did. Gives the
   * cast the story keeps (`keeps`: whether this render may keep one), read once here for direct().
   */
  private async storyKeys(inputs: RenderInputs, keeps: boolean): Promise<KeptCast | null> {
    const { ctx, cfg, input } = this;
    const guards = cfg.keyGuard === 'on';
    const sample = isSample(input);
    const stored = keeps || (guards && !sample) ? await loadKeptCast(this.storage, ctx.project.id) : null;
    const records = inputs.story?.records ?? [];
    const keys = guards ? decideStoryKeys({ projectId: ctx.project.id, sample, kept: stored, records }) : undefined;
    const held = heldDrawings(ownCast(keys, inputs.cast));
    this.keyGuard = keys ? { keys, held, others: taggedRows(inputs.cast), redirected: new Set() } : null;
    this.newStory = isNewStory(keys);
    return stored;
  }

  /**
   * The cast plan: the art director's call (checkpointed) checked by code, or derived from the continuity specs.
   * `stored`: the cast the story keeps, as storyKeys() read it.
   */
  private async direct(inputs: RenderInputs, title: string, period: string, stored: KeptCast | null): Promise<CastPlan> {
    const { ctx, cfg } = this;
    // KEEP-1 (KI-886): a story keeps its cast from one render to the next (keep.ts). The owner, after story 1's eighth
    // render: "the cast and crew should not have to be re made between renders". A sample, and a render whose model or
    // pictures are MOCK, neither keeps one nor takes one.
    const input = this.input;
    const keeps = !isSample(input) && !ctx.providers.ai.info.mock && !ctx.providers.image.info.mock;
    const staged = stagedKeys(inputs.shots);
    const keys = this.keyGuard?.keys;
    const cast = ownCast(keys, inputs.cast);
    this.stagedCast = stagingRules(inputs.guide.content.profile) !== null;
    if (keys?.guarded) await ctx.progress(`Cast keys: this story keeps its own drawings (tag ${keys.tag}): ${heldDrawings(cast)} held under it`, { step: 'direct', tag: keys.tag });
    const kept = keeps ? stored : null;
    // The kept plan with the story's own keys (it has them; one kept while the switch was off is read the same way).
    const keptPlan = kept ? ownPlan(keys, kept.plan as unknown as CastPlan) : null;
    if (kept && keptPlan && keptFits(kept, inputs.shots)) {
      const plan = asReused(keptPlan, cast);
      const drawn = [...plan.characters, ...plan.props, ...plan.sets].filter((x) => x.reuse).length;
      const note = `the story's cast is kept from its render ${kept.renderId} (no model call): ${plan.characters.length} people, ${plan.sets.length} places and ${plan.props.length} things, ${drawn} of them already drawn`;
      await ctx.progress(`Art direction: ${note}`, { step: 'direct', kept: kept.renderId });
      return { ...plan, notes: [note, ...plan.notes.filter((n) => !/^the story's cast is kept from its render /.test(n))] };
    }
    const story = kept && keptPlan ? storyCastOfPlan(keptPlan, `the cast kept for this story from its render ${kept.renderId}`) : keeps && !isSample(input) ? await this.lastRenderCast(input.renderId, cast) : null;
    if (story) await ctx.progress(`Art direction: the story's cast so far (${story.from}: ${story.characters.length} people, ${story.sets.length} places, ${story.props.length} things) is kept; new ones only for what none of them is`, { step: 'direct', story: story.from });
    const anchored = { character: !!this.anchors.character, set: !!this.anchors.set };
    const system = artDirectionSystemPrompt(inputs.guide.content, anchored, this.newStory);
    const content = artDirectionPrompt({ title, period, shots: inputs.shots, words: inputs.words, subjects: inputs.subjects, cast, people: !!stagingRules(inputs.guide.content.profile)?.people, newStory: this.newStory, ...(story ? { story: storyCastBrief(story) } : {}) });
    const Saved = z.object({ output: ArtDirectionOutput.nullable(), note: z.string().nullable() });
    const saved = await this.steps.step('direct', Saved, async () => {
      if (ctx.providers.ai.info.mock) return { output: null, note: 'the AI provider is MOCK: the cast plan is derived from the continuity specs' };
      const estimate = aiCallUsd(ctx.providers.ai.info.name, ctx.providers.ai.info.rates, system.length + content.length + 2 * 6400, artDirectionMaxTokens(inputs.shots.length), cfg.model ?? cfg.priceModel);
      const anchors = async () => [
        ...(this.anchors.character ? [{ mimeType: 'image/png' as const, data: await forVision(this.anchors.character.bytes), label: 'CHARACTER STYLE ANCHOR' }] : []),
        ...(this.anchors.set ? [{ mimeType: 'image/png' as const, data: await forVision(this.anchors.set.bytes, 768), label: 'SET STYLE ANCHOR' }] : []),
      ];
      let images: Awaited<ReturnType<typeof anchors>> | null = null;
      // KI-905: an answer that does not match its schema is asked for again once, told its errors and the lists' limits
      // (artDirectorAsks), each ask after the budget check. What comes back is saved: a job carried on never asks again.
      return artDirectorAsks<ArtDirectionOutput>({
        providers: ctx.providers,
        content,
        fits: () => this.fits(estimate),
        refused: estimate === null ? 'the art director call has no price (the AI provider lists none for its model): the cast plan is derived' : `the art director call (≈ $${estimate.toFixed(3)}) would pass the ceiling: the cast plan is derived`,
        call: async (said, attempt) => {
          await ctx.progress(attempt > 1 ? 'Art direction: the first answer did not match its schema; asked once more with its errors (a model call)' : 'Art direction: designing the cast of this video (a model call)', { step: 'direct' });
          const shown = (images ??= await anchors());
          const ask = () => ctx.callProvider(
            'ai',
            'generateObject',
            () =>
              ctx.providers.ai.generateObject({
                task: ART_DIRECTION_TASK,
                schema: ArtDirectionOutput,
                schemaName: 'ArtDirection',
                system,
                messages: [{ role: 'user', content: said, ...(shown.length ? { images: shown } : {}) }],
                effort: cfg.effort,
                maxTokens: artDirectionMaxTokens(inputs.shots.length),
                ...(cfg.model ? { model: cfg.model } : {}),
                signal: ctx.signal,
              }),
            { request: { task: ART_DIRECTION_TASK, promptVersion: ART_DIRECTION_PROMPT_VERSION, images: shown.length, ...(attempt > 1 ? { attempt } : {}) }, summarize: (x) => ({ characters: x.object.characters.length, props: x.object.props.length, sets: x.object.sets.length, unseen: x.object.unseen.length }) },
          );
          // A service that is only not answering is waited for (KI-969).
          return (await this.wait.outlast(ask, this.aiAsk(estimate))).object;
        },
      });
    });
    if (saved.note) await ctx.progress(saved.note, { step: 'direct' });
    const ctxPlan = castPlanContext(inputs, cast);
    let plan = saved.output ? checkCastPlan(saved.output, ctxPlan) : derivedCastPlan({ ...ctxPlan, period });
    if (saved.note) plan.notes.unshift(saved.note);
    // The answer held to the story's cast (KEEP-1): the same people for the same subjects, the same places for the same shots.
    if (story) {
      // KI-896: a render that takes the story's kept staging ('on') keeps the story's period and its things' sizes too
      // (`hold`): the art director words both anew on every ask, and the choreographer is told both. Only then: with
      // the switch off or on 'report' the plan is the one the render was always made with.
      const held = withStoryCast(plan, story, { cast, shots: inputs.shots, hold: cfg.keepStaging === 'on' });
      // Whatever the story's cast so far was filed under, the plan leaves here with the story's own keys (KI-895).
      plan = keys ? ownPlan(keys, held.plan) : held.plan;
      for (const n of held.notes) await ctx.progress(`Art direction: ${n}`, { step: 'direct' });
    }
    // What the plan has to tell whoever watches the render, on one line (KI-978). Said by the render that made it, from
    // the plan as it leaves here, held to the story's cast: nobody it names is played after all.
    if (this.stagedCast) {
      const nobody = unplayedOf(plan, ctxPlan);
      const unplayed = nobody.length ? [`nobody plays ${nobody.join(', ')}`] : [];
      plan = { ...plan, tell: [...unplayed, ...planTold(plan.notes)] };
    }
    if (plan.tell?.length) await ctx.progress(`Art direction: ${plan.tell.join('; ')}`, { step: 'direct' });
    delete plan.tell;
    // Kept for the story's next render as soon as it is settled (a render that fails later still drew its cast). A plan
    // code derived (the call failed or was over the ceiling) is not kept: the next render asks the art director again.
    if (keeps && plan.source === 'ai' && !isSample(input)) {
      // The plan is marked with the story's tag where its keys are the story's own (KI-895): its next render reads the
      // mark and keeps filing under the tag. A render made with the switch off carries the mark on, never drops it.
      const guard = keys ? (keys.guarded ? keys.tag : undefined) : kept?.guard;
      const keep: KeptCast = { version: KEEP_VERSION, projectId: ctx.project.id, renderId: input.renderId, storyboardVersion: input.version, shots: staged, subjects: stagedSubjects(inputs.shots), plan: plan as unknown as KeptCast['plan'], savedAt: new Date().toISOString(), ...(guard ? { guard } : {}) };
      await saveKeptCast(this.storage, keep).catch((err: unknown) => ctx.logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'the story\'s cast could not be kept for its next render'));
    }
    return plan;
  }

  /**
   * The story's cast as an earlier render of it was made with it (KEEP-1), for a story with no kept cast yet: the render
   * ANIMATION_KEEP_CAST_FROM names where it is one of this story's finished renders, else the last one that finished.
   */
  private async lastRenderCast(renderId: string, cast: CastIndex): Promise<StoryCast | null> {
    const { ctx, cfg } = this;
    const rows = await ctx.db.animationRender.findMany({ where: { projectId: ctx.project.id, status: 'SUCCEEDED', id: { not: renderId } }, orderBy: { finishedAt: 'desc' }, take: 20, select: { id: true } });
    const named = cfg.keepCastFrom ? rows.find((r) => r.id === cfg.keepCastFrom) : undefined;
    for (const { id } of named ? [named] : rows.slice(0, 3)) {
      const row = await ctx.db.animationRender.findUnique({ where: { id }, select: { id: true, report: true, spec: true } });
      const story = row ? storyCastOfRender(row, cast) : null;
      if (story && (story.characters.length || story.sets.length)) return story;
    }
    return null;
  }

  // ── The director's review (DIRECT-REVIEW, SW-133, KI-874) ───────────────────────────────────────────────────

  /**
   * The director reads the first staging of the story's scenes in runs of neighbours (text only: nothing is drawn yet)
   * and scores each; the scenes under the bar, the lowest first and at most a share of the staged ones, are staged again
   * once with its notes. Returns the answers with the scenes the re-staging answered in place of their first staging; a
   * scene it did not answer keeps the one it had. The reads are a judge's spend (they stop short of what is kept for the
   * fixes, FIX-WITHIN); the re-staging is a fix's. Through the batch service at its price where there is one.
   */
  private async directReview(answers: (ChoreographyOutput | null)[], inputs: RenderInputs, title: string, plan: CastPlan, staged: number, kept: ReadonlyMap<string, KeptDirectorRead> = new Map()): Promise<(ChoreographyOutput | null)[]> {
    const { ctx, cfg } = this;
    const info = ctx.providers.ai.info;
    if (info.mock) return answers;
    // Each scene as the plan will take it: the first answer that stages the shot.
    const shotKeys = new Set(inputs.shots.map((s) => s.key));
    const scenes = new Map<string, SceneOutput>();
    for (const o of answers) for (const sc of o?.scenes ?? []) if (shotKeys.has(sc.shotKey) && !scenes.has(sc.shotKey)) scenes.set(sc.shotKey, sc);
    // STAGEKEEP-1 (KI-896, F10): a kept scene comes with the director's read of it: it is not read again, its score is
    // reported as kept, and one under the bar is said (never sent back here: directKeptRedo is off).
    const keptScores = [...kept].map(([shotKey, r]) => ({ shotKey, score: r.score, issues: [...r.issues], kept: true }));
    const keptUnder = keptScores.filter((s) => s.score < DIRECT_REVIEW_BAR);
    const keptNotes = keptUnder.length ? [`${keptUnder.map((s) => `${s.shotKey} (${s.score})`).join(', ')}: kept scene(s) the director scored under ${DIRECT_REVIEW_BAR} in an earlier render; not staged again`] : [];
    const items: DirectReviewShot[] = inputs.shots
      .filter((s) => scenes.has(s.key) && !kept.has(s.key))
      .map((shot) => ({
        shot,
        brief: briefOf(shot),
        scene: scenes.get(shot.key)!,
        asked: this.sentNotes.get(shot.key) ?? [],
      }));
    if (!items.length) {
      if (kept.size) this.director = { bar: DIRECT_REVIEW_BAR, scores: keptScores, sentBack: [], restaged: [], notes: keptNotes };
      return answers;
    }
    const names = namesOf(plan, answers);
    // A new story's read is told what the story has and who is never shown, what it was sent back for, and more of each
    // scene (KI-982).
    const newStory = this.newStory;
    const system = directReviewSystemPrompt(newStory);
    const told = newStory
      ? {
          newStory,
          cast: directReviewCast(plan, answers),
          dangers: dangersOf(plan, answers),
          seen: this.seenBefore(inputs, scenes, plan),
        }
      : {};
    const reads = reviewRuns(items).map((run, i) => {
      const content = directReviewPrompt({ title, shots: run, words: inputs.words, names, total: items.length, ...told });
      const request: ObjectGenerationRequest<DirectReviewOutput> = {
        task: DIRECT_REVIEW_TASK,
        schema: DirectReviewOutput,
        schemaName: 'DirectorReview',
        system,
        // The same system prompt for every read of a render, sent one after another: the provider caches it.
        cacheSystemPrompt: true,
        messages: [{ role: 'user', content }],
        effort: 'low',
        maxTokens: DIRECT_REVIEW_MAX_TOKENS,
        ...(cfg.model ? { model: cfg.model } : {}),
        signal: ctx.signal,
      };
      return {
        step: reviewStep(i),
        keys: run.map((r) => r.shot.key),
        content,
        request,
        estimate: aiCallUsd(info.name, info.rates, system.length + content.length, directReviewOutputTokens(run.length), cfg.model ?? cfg.priceModel),
        ledger: { task: DIRECT_REVIEW_TASK, shots: run.map((r) => r.shot.key), promptVersion: directReviewVersion(newStory) },
      };
    });
    const summarize = (x: ObjectGenerationResult<DirectReviewOutput>) => ({ scenes: x.object.scenes.length, under: x.object.scenes.filter((y) => y.score < DIRECT_REVIEW_BAR).map((y) => y.shotKey) });
    // SW-044: the reads not saved yet go to the batch service first, when all of them fit at its price.
    let batched = new Map<string, ObjectGenerationResult<DirectReviewOutput>>();
    const service = ctx.providers.ai.batch;
    if (service) {
      const pending = new Set(this.steps.toCompute(reads.map((r) => ({ step: r.step, schema: DirectReviewSaved }))));
      const todo = reads.filter((r) => pending.has(r.step));
      const total = todo.reduce<number | null>((sum, r) => (sum === null || r.estimate === null ? null : sum + r.estimate), 0);
      const usd = total === null ? null : roundUsd(total * service.priceFactor);
      if (todo.length && (await this.fits(usd, 'judge'))) batched = await askInBatch(ctx, todo.map((r) => ({ key: r.step, request: r.request, ledger: r.ledger, summarize })));
    }
    const scores: DirectScore[] = [];
    const notes: string[] = [];
    for (const r of reads) {
      const saved = await this.steps.step(r.step, DirectReviewSaved, async () => {
        const answer = batched.get(r.step);
        if (answer) return { scores: answer.object.scenes, note: null };
        if (!(await this.fits(r.estimate, 'judge'))) return { scores: [], note: `${r.keys.join(', ')}: not read by the director (${r.estimate === null ? 'the call has no price' : `the call, ≈ $${r.estimate.toFixed(3)}, would pass the render's ceiling less what it keeps for its fixes`})` };
        await ctx.progress(`Director's review: reading ${r.keys.length} scene(s) (a model call)`, { step: r.step });
        try {
          const read = (correction: string | null, attempt: 1 | 2) => {
            const said = [{ role: 'user' as const, content: `${r.content}\n\n${correction}` }];
            const request = correction ? { ...r.request, messages: said } : r.request;
            const ledger = attempt > 1 ? { ...r.ledger, attempt } : r.ledger;
            return ctx.callProvider('ai', 'generateObject', () => ctx.providers.ai.generateObject(request), { request: ledger, summarize });
          };
          const x = await this.askTwice(read, this.aiAsk(r.estimate, 'judge'));
          return { scores: x.object.scenes, note: null };
        } catch (err) {
          // A stop of the job (a deploy), an AI account with no credit left or a refused key, or a service still not
          // answering after all the waiting (KI-969) is not a read the director did not make: thrown, nothing is saved.
          ctx.signal.throwIfAborted();
          if (stopsTheJob(err, ctx.providers)) throw err;
          if (!(err instanceof ProviderError) || isPassing(err)) throw err;
          return { scores: [], note: `${r.keys.join(', ')}: not read by the director (${err.message.slice(0, 300)})` };
        }
      });
      // Each scene of the run once, by its key; a key it was not asked about is not taken.
      const asked = new Set(r.keys);
      for (const sc of saved.scores) if (asked.delete(sc.shotKey)) scores.push(sc);
      if (saved.note) notes.push(saved.note);
    }
    const sent = toRedirect(scores, inputs.shots.map((s) => s.key), staged);
    const under = scores.filter((s) => s.score < DIRECT_REVIEW_BAR).length;
    const report = (restaged: readonly string[]) => {
      this.director = { bar: DIRECT_REVIEW_BAR, scores: [...scores.map((s) => ({ shotKey: s.shotKey, score: s.score, issues: [...s.issues] })), ...keptScores], sentBack: sent.map((s) => s.shotKey), restaged: [...restaged], notes: keptNotes.length ? [...notes, ...keptNotes] : notes };
    };
    for (const note of notes) await ctx.progress(note, { step: 'direct.review' });
    await ctx.progress(
      `Director's review: ${scores.length} of ${items.length} scene(s) read, ${under} under ${DIRECT_REVIEW_BAR} of 10${sent.length ? `; ${sent.length} sent back to the choreographer with its notes${sent.length < under ? ` (the lowest ${sent.length}: at most that share of the staged scenes)` : ''}` : ''}`,
      { step: 'direct.review', read: scores.length, under, sentBack: sent.map((s) => s.shotKey) },
    );
    report([]);
    if (!sent.length) return answers;
    // The scenes sent back, in runs of the choreographer's size, each with the director's notes as its fixes; a new
    // story's with what the story was sent back for too, which his change must not undo (KI-982).
    const fixes = this.withEarlier(inputs, new Map(sent.map((s) => [s.shotKey, s.issues] as const)));
    const shots = inputs.shots.filter((s) => fixes.has(s.key));
    // KI-907 (review): a saved run's answer is read for every scene sent back, whichever run it now falls in.
    const round = restageRound<SceneOutput>(shots.map((s) => s.key));
    const runs: { section: string; shots: typeof shots; fixes: typeof fixes; step: string }[] = [];
    for (let i = 0; i < shots.length; i += CHOREOGRAPHY_SHOTS_PER_CALL) {
      const step = redirectStep(i / CHOREOGRAPHY_SHOTS_PER_CALL);
      runs.push({ section: step, shots: shots.slice(i, i + CHOREOGRAPHY_SHOTS_PER_CALL), fixes, step });
    }
    // A scene the re-staging does not answer keeps the staging it had, with its pops and its sound (as KI-870).
    const priorAnswered = new Map(this.answered);
    const priorSounds = new Map(this.sounds);
    this.showNow(inputs, [...fixes.keys()], plan, priorAnswered);
    // The round's runs (redirectStep names them as runStep('redirect', i) does), saved, asked or left unasked.
    const redirected = (await this.roundAnswers('redirect', runs, round, inputs, title, plan)).filter((o): o is ChoreographyOutput => !!o);
    const merged = withRedirected(answers, redirected, new Set(fixes.keys()));
    const replaced = new Set(merged.replaced);
    for (const key of new Set([...shots.map((s) => s.key), ...redirected.flatMap((o) => o.scenes.map((sc) => sc.shotKey))])) {
      if (replaced.has(key)) continue;
      const a = priorAnswered.get(key);
      if (a) this.answered.set(key, a);
      else this.answered.delete(key);
      const snd = priorSounds.get(key);
      if (snd) this.sounds.set(key, snd);
      else this.sounds.delete(key);
    }
    const restaged = shots.map((s) => s.key).filter((k) => replaced.has(k));
    report(restaged);
    await ctx.progress(`Director's fixes: ${restaged.length} of ${sent.length} scene(s) staged again with the director's notes${restaged.length < sent.length ? `; the other ${sent.length - restaged.length} keep their first staging (the re-staging gave none for them)` : ''}`, { step: 'redirect', restaged });
    return merged.answers;
  }

  /**
   * One choreographer call as it is asked: its step, request (a second attempt's carries the correction), ledger
   * summary and estimated USD at the normal price. The same for a direct call and a batch (a resumed job finds its
   * batch by the request).
   */
  private choreographyCall(section: string, shots: RenderInputs['shots'], inputs: RenderInputs, title: string, plan: CastPlan, fixes?: ReadonlyMap<string, readonly string[]>, step?: string) {
    const { ctx, cfg } = this;
    const system = choreographySystemPrompt(inputs.guide.content, this.newStory);
    // A re-staging is told the people the render added before it (PILOT-FIX-6): in the cast list by key, and how many
    // more it may add. A section's first call is asked as it was (the sections are asked together, as one batch).
    const extras = (step || this.keptExtras.length) && addsPeople(inputs.guide.content) ? { added: this.extras, left: Math.max(0, this.extraLimit - genericExtrasOf(this.extras).length), limit: this.extraLimit } : null;
    const content = choreographyPrompt({ title, section, shots, words: inputs.words, subjects: inputs.subjects, cast: inputs.cast, guide: inputs.guide.content, plan, ...(fixes ? { fixes } : {}), ...(extras ? { extras } : {}), ...(this.newStory ? { newStory: true, again: { why: restageWhy(step), now: this.now, placeless: this.placeless } } : {}) });
    // A channel with sound effects asks for each scene's sound too (SW-030); every other channel's call is what it was.
    const { sound, savedAs } = this.savedCall(inputs);
    // A channel whose pops are off is asked for none: its answer schema has no pops field (SW-031).
    const popFree = popFreeSchema(inputs.guide.content);
    const schema = (popFree ?? choreographySchema(inputs.guide.content)) as typeof ChoreographyOutput;
    // KI-907: a re-staging run is saved under its round and run number alone, and a job carried on after a restart may
    // ask its round for other shots. The answer an earlier attempt saved stands all the same, whatever shots it is of:
    // it was paid for, and asking again would drop every step saved after it (the look reviews, the redraws, the
    // render), all paid for again. Its round reads it for the shots it stages now (forRound): a scene of any other
    // shot is left out, and a shot it has no scene for keeps the staging it has.
    return {
      stepName: step ?? `choreograph.${section}`,
      sound,
      popFree,
      savedAs,
      estimate: ctx.providers.ai.info.mock ? 0 : aiCallUsd(ctx.providers.ai.info.name, ctx.providers.ai.info.rates, system.length + content.length, choreographyOutputTokens(shots.length, sound), cfg.model ?? cfg.priceModel),
      request: (correction: string | null): ObjectGenerationRequest<ChoreographyOutput> => ({
        task: 'animation.choreograph',
        schema,
        schemaName: 'AnimationChoreography',
        system,
        // The same system prompt for every section, re-staging and re-ask of a render (it depends on the guide
        // only), sent one after another: the provider caches it (COST-1; headers only, the words are unchanged).
        cacheSystemPrompt: true,
        messages: [{ role: 'user', content: correction ? `${content}\n\n${correction}` : content }],
        effort: cfg.effort,
        maxTokens: cfg.maxTokens,
        ...(cfg.model ? { model: cfg.model } : {}),
        signal: ctx.signal,
      }),
      ledger: (attempt: number) => ({ task: 'animation.choreograph', section, shots: shots.map((x) => x.key), promptVersion: CHOREOGRAPHY_PROMPT_VERSION, restage: !!step, attempt }),
    };
  }

  /**
   * KI-982: the notes each staged shot was sent back with for this render (the Judge's, the owner's), as the kept
   * staging reads them (sentBack): a note for every scene that names shots is for those shots alone. The owner's words
   * always come as one for every scene, so "in SH002 the judge must stand by the window" was said to a new story's
   * SH001 too: in each of its rounds, and to the director of every scene. Read once, of the shots the render stages at
   * first: a map shown plain later on is no longer staged, and a note that names it alone would read as naming none.
   */
  private sentNotes: ReadonlyMap<string, readonly string[]> = new Map();

  /**
   * The notes a shot is first staged with: a new story's as every later round reads them (sentNotes); any other story's
   * as they always were, its own and all of those for every scene, so what it is asked stays the same word for word.
   */
  private firstNotes(inputs: RenderInputs, shotKey: string): readonly string[] {
    if (toldAsNew(inputs.guide.content, this.newStory)) return this.sentNotes.get(shotKey) ?? [];
    const judged = (isSample(this.input) ? undefined : this.input.fixes) ?? {};
    return [...(judged[shotKey] ?? []), ...(judged['*'] ?? [])].slice(0, 8);
  }

  /** KI-982: the notes the director sent a shot back with in this render, if he did. */
  private directedNotes(shotKey: string): readonly string[] {
    if (!this.director?.sentBack.includes(shotKey)) return [];
    return this.director.scores.find((s) => s.shotKey === shotKey)?.issues ?? [];
  }

  /**
   * KI-982: a round's fixes as a new story's shots are told them, with the notes each was staged by before it: those it
   * was sent back with, and the director's; any other story's as they are.
   */
  private withEarlier(
    inputs: RenderInputs,
    reasons: ReadonlyMap<string, readonly string[]>,
  ): ReadonlyMap<string, readonly string[]> {
    if (!toldAsNew(inputs.guide.content, this.newStory)) return reasons;
    const earlier = (key: string) => [...(this.sentNotes.get(key) ?? []), ...this.directedNotes(key)];
    return withEarlierNotes(reasons, new Map([...reasons.keys()].map((key) => [key, earlier(key)] as const)));
  }

  /** KI-982: what a new story's round that begins now shows of its shots (stagedNow); any other story's, nothing. */
  private showNow(
    inputs: RenderInputs,
    shots: readonly string[],
    plan: CastPlan,
    answered: ReadonlyMap<string, object>,
    planned?: readonly PlannedScene[],
  ): void {
    if (!toldAsNew(inputs.guide.content, this.newStory)) return;
    const sets = new Set(plan.sets.map((x) => x.key));
    // Whole answered scenes, whatever the staging checks read of them.
    const keys = this.keyGuard?.keys;
    const own = new Map([...answered].map(([k, scene]) => [k, ownScene(keys, scene as SceneOutput)] as const));
    this.now = stagedNow({ shots, answered: own, sets, ...(planned ? { planned } : {}) });
    this.placeless = placesGone(own, this.now);
  }

  /** How a choreographer call's answer is saved, and whether each scene's sound is saved with it (SW-030). */
  private savedCall(inputs: RenderInputs) {
    const sound = sfxOf(inputs.guide.content.profile) !== null;
    return { sound, savedAs: sound ? (CalledWithSound as unknown as typeof Called) : Called };
  }

  /**
   * SW-044: the choreographer calls of one round (the first staging of the sections, or a re-staging's runs) that no
   * earlier attempt saved, asked as one batch at the batch service's price; their answers by step. Where the whole
   * round, at that price, would pass the ceiling, as many of its calls as fit are sent (shareInBatch); the others, and
   * all of them without a batch service, go one by one.
   */
  private async stageInBatch(calls: readonly { section: string; shots: RenderInputs['shots']; fixes?: ReadonlyMap<string, readonly string[]>; step?: string }[], inputs: RenderInputs, title: string, plan: CastPlan): Promise<Map<string, ObjectGenerationResult<ChoreographyOutput>>> {
    const { ctx } = this;
    const service = ctx.providers.ai.batch;
    if (!service || !calls.length) return new Map();
    const made = calls.map((c) => this.choreographyCall(c.section, c.shots, inputs, title, plan, c.fixes, c.step));
    const pending = new Set(this.steps.toCompute(made.map((m) => ({ step: m.stepName, schema: m.savedAs }))));
    const todo = made.filter((m) => pending.has(m.stepName));
    if (!todo.length) return new Map();
    const { sent, note } = await shareInBatch({ estimates: todo.map((m) => m.estimate), priceFactor: service.priceFactor, maxUsd: this.input.maxCostUsd, fits: (usd) => this.fits(usd) });
    if (note) await ctx.progress(note, { steps: todo.slice(sent).map((m) => m.stepName) });
    if (!sent) return new Map();
    return askInBatch(
      ctx,
      todo.slice(0, sent).map((m) => ({ key: m.stepName, request: m.request(null), ledger: m.ledger(1), summarize: choreographySummary })),
    );
  }

  /**
   * One section's choreography: a model call (checkpointed), or null when it cannot be made (over the ceiling, refused).
   * With an answer from the batch service for its step (`batched`), that answer is the call, paid for already.
   */
  private async choreograph(section: string, shots: RenderInputs['shots'], inputs: RenderInputs, title: string, plan: CastPlan, fixes?: ReadonlyMap<string, readonly string[]>, step?: string, batched?: ReadonlyMap<string, ObjectGenerationResult<ChoreographyOutput>>, round?: RestageRound<SceneOutput>): Promise<ChoreographyOutput | null> {
    const { ctx } = this;
    const call = this.choreographyCall(section, shots, inputs, title, plan, fixes, step);
    const { stepName, sound, popFree, estimate } = call;
    let called = false;
    const saved = await this.steps.step(stepName, call.savedAs, async () => {
      called = true;
      const answer = batched?.get(stepName);
      if (answer) {
        await ctx.progress(`${step ? 'Re-staging' : 'Choreographing'} section ${section}: ${shots.length} shot(s) (answered by the batch service)`, { step: stepName, batch: true });
        return { output: popFree ? withEmptyPops(answer.object) : answer.object, model: answer.meta.model ?? null, note: null };
      }
      if (!(await this.fits(estimate))) {
        return { output: null, model: null, note: estimate === null ? `section ${section}: the choreographer call has no price (the AI provider lists none for its model): simply staged` : `section ${section}: the choreographer call (≈ $${estimate.toFixed(3)}) would pass the render's ceiling of $${this.input.maxCostUsd}: simply staged` };
      }
      await ctx.progress(`${step ? 'Re-staging' : 'Choreographing'} section ${section}: ${shots.length} shot(s) (a model call)`, { step: stepName });
      // An answer that does not match the schema is asked for again once with the validation errors; a second
      // mismatch stages the section simply. It never fails the render (one malformed field killed a whole video).
      let correction: string | null = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          const request = call.request(correction);
          const ask = () => ctx.callProvider('ai', 'generateObject', () => ctx.providers.ai.generateObject(request), { request: call.ledger(attempt), summarize: choreographySummary });
          // A service that is only not answering is waited for (KI-969): its last failure is thrown below, never saved.
          const r = await this.wait.outlast(ask, this.aiAsk(estimate));
          // An answer without pops is kept as every answer is read: each scene with an empty pops list.
          return { output: popFree ? withEmptyPops(r.object) : r.object, model: r.meta.model ?? null, note: attempt > 1 ? `section ${section}: the first answer did not match the schema; the second did` : null };
        } catch (err) {
          // A call the job's stop (a deploy) cut short is not a failed call: thrown, so the section is not saved as simply
          // staged and the job's next run asks again. Nor is an AI account with no credit left or a refused key: the
          // render stops on it.
          ctx.signal.throwIfAborted();
          if (stopsTheJob(err, ctx.providers)) throw err;
          if (err instanceof ProviderError && isSchemaMismatch(err)) {
            if (attempt === 1) {
              correction = schemaCorrection(err.message);
              continue;
            }
            return { output: null, model: null, note: `section ${section}: the choreographer's answer did not match the schema twice (${err.message.slice(0, 300)}): simply staged` };
          }
          if (err instanceof ProviderError && !err.retryable) return { output: null, model: null, note: `section ${section}: the choreographer call failed (${err.message}): simply staged` };
          throw err;
        }
      }
      return { output: null, model: null, note: `section ${section}: no answer: simply staged` };
    });
    if (!called) await ctx.progress(`Choreographing section ${section}: the saved answer of an earlier attempt is reused (no model call)`, { step: stepName, reused: true });
    if (saved.note) await ctx.progress(saved.note, { step: stepName });
    // KI-907: a re-staging run's answer (one an earlier attempt saved under the same run number too) is read for the
    // shots its round stages again (forRound; this run's alone when no round is given): a scene of any other shot
    // replaced that shot's answer and its sound.
    const keys = shots.map((x) => x.key);
    const output = step ? forRound(round ?? restageRound<SceneOutput>(keys), keys, saved.output, NO_ANSWER) : saved.output;
    this.taken(output, sound);
    return output;
  }

  /** An answer's scenes, taken: each for the staging checks, and its sound where the channel has sound effects. */
  private taken(output: ChoreographyOutput | null, sound: boolean): void {
    // Each answered scene, for the staging checks (the newest answer for a shot wins).
    for (const scene of output?.scenes ?? []) this.answered.set(scene.shotKey, scene);
    // Each scene's sound (the newest answer for a shot wins: a re-staging's replaces the first).
    if (sound) for (const scene of output?.scenes ?? []) {
      const answer = (scene as { sound?: SceneSoundOutput }).sound;
      if (answer) this.sounds.set(scene.shotKey, answer);
      else this.sounds.delete(scene.shotKey);
    }
  }

  /**
   * A re-staging round's answers: one for each of its runs, in order, then what an earlier attempt saved under run
   * numbers the round no longer has (pastRuns). `name`: the round's ('redirect', 'kept', 'precheck', …), whose runs are
   * saved as runStep(name, i).
   *
   * A run an earlier attempt saved is read, never asked again, whatever shots the round has now. Of the runs that are
   * not saved, a job carried on asks only those roundAsks allows: never one whose save would drop a step saved after
   * it, nor one whose shots all have a scene an earlier attempt saved. A run not asked saves nothing: its shots take
   * the scenes the saved runs hold for them, and a shot with none keeps the staging it has (the staging checks still
   * read it). A job that carries nothing on (a first render) asks every run, as it always did.
   */
  private async roundAnswers(name: RestageRoundName, runs: readonly { section: string; shots: RenderInputs['shots']; fixes?: ReadonlyMap<string, readonly string[]>; step: string }[], round: RestageRound<SceneOutput>, inputs: RenderInputs, title: string, plan: CastPlan): Promise<(ChoreographyOutput | null)[]> {
    const { sound, savedAs } = this.savedCall(inputs);
    const asks = await roundAsks(this.steps, savedAs, runs.map((r) => ({ step: r.step, shots: r.shots.map((s) => s.key) })), { round: runSteps(name, inputs.shots.length), later: stepsAfterRound(name, inputs.shots.length) });
    // SW-044: the runs asked now as one batch first (the same as the first staging's sections).
    const batched = await this.stageInBatch(runs.filter((r) => asks.get(r.step) === 'ask'), inputs, title, plan);
    const out: (ChoreographyOutput | null)[] = [];
    for (const run of runs) {
      const how = asks.get(run.step);
      if (how !== 'later' && how !== 'held') {
        out.push(await this.choreograph(run.section, run.shots, inputs, title, plan, run.fixes, run.step, batched, round));
        continue;
      }
      // Not asked: read as a run with no answer of its own, which takes the scenes the saved runs gave for its shots.
      const output = forRound(round, run.shots.map((s) => s.key), null, NO_ANSWER);
      const why = how === 'later' ? 'an earlier attempt of this render went on past this round, and asking now would throw away the steps it saved after it' : 'an earlier attempt saved a scene for each of them';
      await this.ctx.progress(`Re-staging section ${run.section}: ${run.shots.length} shot(s) not asked (${why}; no model call)`, { step: run.step, asked: false, why: how });
      this.taken(output, sound);
      out.push(output);
    }
    out.push(...(await this.pastRuns((i) => runStep(name, i), runs.length, round, inputs)));
    return out;
  }

  /**
   * KI-907 (review): the scenes an earlier attempt saved under run numbers this round no longer has (savedPastRuns),
   * for the shots the round stages again that have no scene yet. Read after the round's own runs; never asked for.
   * `name`: the round's step for a run number.
   */
  private async pastRuns(name: (i: number) => string, from: number, round: RestageRound<SceneOutput>, inputs: RenderInputs): Promise<ChoreographyOutput[]> {
    const { sound, savedAs } = this.savedCall(inputs);
    const names = Array.from({ length: Math.max(0, Math.ceil(inputs.shots.length / CHOREOGRAPHY_SHOTS_PER_CALL) - from) }, (_, i) => name(from + i));
    const out: ChoreographyOutput[] = [];
    for (const { step, value } of await savedPastRuns(this.steps, names, savedAs)) {
      const output = forRound(round, [], value.output, NO_ANSWER);
      if (!output?.scenes.length) continue;
      await this.ctx.progress(`Choreographing section ${step}: the saved answer of an earlier attempt is reused (no model call)`, { step, reused: true });
      this.taken(output, sound);
      out.push(output);
    }
    return out;
  }

  // ── STAGEKEEP-1 (KI-896): a story's staging kept between its renders (keep-staging.ts) ─────────────────────────────

  /**
   * What this render takes of the story's kept staging; null: nothing is kept, read or said (off, a sample, a MOCK
   * provider).
   */
  private kept: KeptTake | null = null;
  /**
   * The people the choreographer added in the render the taken scenes are of: carried into this render's plans ('on').
   */
  private keptExtras: CastPlanCharacter[] = [];
  /** KI-896: the taken scenes as one answer, read before the first staging's calls are made (keptCalls). */
  private keptFirst: ChoreographyOutput | null = null;
  /**
   * Each staged shot's settled answer (F3): what the first staging, the net or an accepted re-staging round gave it.
   */
  private readonly settled = new Map<string, { scene: SceneOutput; poses: NewPoseOutput[]; from: string; round: string; director: KeptDirectorRead | null }>();
  /**
   * What the write at the end needs of the start: the art director's plan, the basis, each shot's key, the taken file's
   * extras.
   */
  private keptWrite: { directed: CastPlan; basis: StagingBasis; ids: Map<string, string>; fileExtras: CastPlanCharacter[] } | null = null;
  /**
   * Every map the render made from a place as the story left it, and from a twin, back to the art director's set (F4).
   */
  private readonly keptAfters: ReadonlyMap<string, { of: string }>[] = [];
  private readonly keptOrigins: ReadonlyMap<string, string>[] = [];
  /**
   * What happened to single shots on the way, for the report; the shots the net staged afresh; those whose reserve was
   * put back.
   */
  private readonly keptNotes: string[] = [];
  private readonly keptNetted = new Set<string>();
  private readonly keptBack = new Set<string>();
  /** KI-896: the shots whose reserve the net put back, after the director read the answer it replaces (settledFirst). */
  private readonly keptNetBack = new Set<string>();
  /** KI-896: the taken shots the net found short and could not stage afresh: not kept for the next render (shortOf). */
  private readonly keptShort = new Set<string>();
  /**
   * The shots staged again for want of their own place or thing (KI-876). Every later round is briefed from the plan
   * without what could not be had, so whatever round such a shot ends on, its scene is kept as the 'ownset' round's:
   * a later render does not take it (takeKept), and stages the shot afresh.
   */
  private readonly keptAway = new Set<string>();

  /** A map of places the render made, noted for the write (F4). Pure bookkeeping, in every mode. */
  private keptPlaces(after?: ReadonlyMap<string, { of: string }> | null, origins?: ReadonlyMap<string, string> | null): void {
    if (after?.size) this.keptAfters.push(new Map(after));
    if (origins?.size) this.keptOrigins.push(new Map(origins));
  }

  /**
   * KI-982: who of each scene an earlier one showed in its place (seenThere), a person by the story's own key and a
   * place by its first picture: one without its vehicle, or as the story left it, is another picture of the same place.
   */
  private seenBefore(
    inputs: RenderInputs,
    scenes: ReadonlyMap<string, SceneOutput>,
    plan: CastPlan,
  ): ReadonlyMap<string, ReadonlyMap<string, SeenThere>> {
    const keys = this.keyGuard?.keys;
    const inOrder = inputs.shots.flatMap((s) => (scenes.has(s.key) ? [ownScene(keys, scenes.get(s.key)!)] : []));
    const [afters, origins] = [this.keptAfters, this.keptOrigins];
    const sets = new Set([...plan.sets.map((s) => s.key), ...origins.flatMap((o) => [...o.values()])]);
    return seenThere(inOrder, (set) => artSetKey(set, { afters, origins, sets, shown: null }) ?? set);
  }

  /**
   * A kept scene as an answered one: for the staging checks and, with sound effects, its sound (as choreograph does).
   */
  private registerKept(scene: SceneOutput): void {
    this.answered.set(scene.shotKey, scene);
    const sound = (scene as { sound?: SceneSoundOutput }).sound;
    if (sound) this.sounds.set(scene.shotKey, sound);
  }

  /**
   * Decides what the render takes of the story's kept staging, once: the 'take' step (F5). The file, the switch, the
   * basis and the story's last finished render (F6) are read only when the take is computed; a Retry or a restart
   * carries on with the saved take. A job that saved a later step before this step existed takes nothing and is not
   * asked it (one that had saved none is asked it, and loses nothing). With 'report' the take is counted and said and
   * nothing is taken. Any failure here takes nothing: the render goes on.
   */
  private async takeStaging(a: { keeps: boolean; order: readonly string[]; inputs: RenderInputs; staged: readonly ShotInput[]; directed: CastPlan; title: string; versions: readonly string[] }): Promise<void> {
    const { ctx, cfg, input } = this;
    if (!a.keeps || isSample(input)) return;
    const saved = this.steps.has('take');
    const setting = cfg.keepStaging ?? KEEP_STAGING_DEFAULT;
    // The switch off: nothing is read, written or said (a take an earlier attempt of this job saved is carried on).
    if (!saved && setting === 'off') return;
    const mode = setting === 'on' ? 'on' : 'report';
    const of = a.staged.length;
    try {
      // Decision 3: what every call is told apart from its shots, and what it is told of each shot, by their content
      // (stagingTold: one function, so what its tests hold against the prompt is what this render keys by).
      const { basis, ids, sound, popsOff } = stagingTold({ guide: a.inputs.guide.content, title: a.title, plan: a.directed, shots: a.staged, words: a.inputs.words, subjects: a.inputs.subjects, versions: a.versions, provider: ctx.providers.ai.info.name, model: cfg.model ?? cfg.priceModel ?? '', effort: cfg.effort, maxTokens: cfg.maxTokens, newStory: this.newStory });
      this.keptWrite = { directed: a.directed, basis, ids, fileExtras: [] };
      const later = a.order.slice(a.order.indexOf('take') + 1);
      if (!saved && later.some((s) => this.steps.has(s))) {
        // F5: asking the new step of a job that saved later steps before it existed would drop every one of them.
        this.kept = emptyTake(mode, of, 'this job began before the staging was kept: all staged as before');
      } else {
        this.kept = await this.steps.step('take', KeptTake, async () => {
          let file: KeptStaging | null = null;
          let stale: string | null = null;
          try {
            // KI-896: the setting is one for every story and names a render of one of them. Only that story's renders
            // read the named render's copy; a render of any other story reads its own kept staging, as with no render
            // named (it was told the named render has no kept staging of this story, and staged every shot).
            // Only a render that finished is taken from: its copy is written just before it is recorded as finished.
            const namedRow = cfg.keepStagingFrom ? await ctx.db.animationRender.findUnique({ where: { id: cfg.keepStagingFrom }, select: { projectId: true, status: true } }) : null;
            const named = namedRenderOf(cfg.keepStagingFrom, namedRow?.projectId ?? null, ctx.project.id, namedRow?.status === 'SUCCEEDED');
            if (cfg.keepStagingFrom && namedRow?.projectId === ctx.project.id && !named) ctx.logger.warn({ renderId: input.renderId, from: cfg.keepStagingFrom, status: namedRow.status }, "the named render did not finish: the story's own kept staging is read");
            if (named) {
              // Taken on purpose (ANIMATION_KEEP_STAGING_FROM): the named render's own copy, whatever the last render
              // is.
              // A copy that is there and cannot be used is said as that, as the story's own file is below.
              const read = await readKeptStagingOfRender(this.storage, ctx.project.id, named);
              file = read.file;
              if (read.problem) {
                // KI-896: a copy kept by an older version of the kept staging is said as that: nothing failed.
                ctx.logger[read.older ? 'info' : 'warn']({ renderId: input.renderId, from: named, problem: read.problem }, read.older ? "the named render's kept staging is of an older format: every shot is staged" : "the named render's kept staging could not be read: every shot is staged");
                stale = read.older ? KEPT_OLDER : KEPT_UNREADABLE;
              } else if (!file) stale = `render ${named} has no kept staging of this story: all staged`;
            } else {
              // A file that is there and cannot be used (the storage failed, it is cut off, it is another format) is
              // said as that and logged, never as a story with nothing kept yet.
              const read = await readKeptStaging(this.storage, ctx.project.id);
              file = read.file;
              if (read.problem) {
                // KI-896: a file kept by an older version of the kept staging is said as that: nothing failed, and
                // this render's own file replaces it.
                ctx.logger[read.older ? 'info' : 'warn']({ renderId: input.renderId, problem: read.problem }, read.older ? "the story's kept staging is of an older format: every shot is staged" : "the story's kept staging could not be read: every shot is staged");
                stale = read.older ? KEPT_OLDER : KEPT_UNREADABLE;
              }
              if (file) {
                // F6: only the staging of the story's last finished render is taken (a file a failed write left behind,
                // or one a later render never replaced, is not what the owner last saw).
                const last = await ctx.db.animationRender.findFirst({ where: { projectId: ctx.project.id, status: 'SUCCEEDED', id: { not: input.renderId } }, orderBy: { finishedAt: 'desc' }, select: { id: true } });
                stale = staleWhy(file, last?.id ?? null);
              }
            }
          } catch (err) {
            // This take is saved, and stands for every try of the job. Neither a stop of the job nor, where the scenes
            // are taken, a storage that does not answer is a file that cannot be used: the story's kept scenes would be
            // staged, and paid for, again (KI-970).
            ctx.signal.throwIfAborted();
            if (mode === 'on' && storageFailed(err, this.storage)) throw err;
            ctx.logger.warn({ err: err instanceof Error ? err.message : String(err) }, "the story's kept staging could not be read: every shot is staged");
            file = null;
            stale = KEPT_UNREADABLE;
          }
          return takeKept({
            mode,
            fresh: input.freshStaging === true,
            file,
            stale,
            basis,
            shots: a.staged.map((s) => ({ key: s.key, id: ids.get(s.key)! })),
            sent: sentBack(input.fixes, a.staged.map((s) => s.key)),
            plan: a.directed,
            cast: a.inputs.cast,
            // F1: the scene of a saved answer for this guide (with its sound where the channel has sound effects).
            scene: (sound ? SceneWithSoundOutput : SceneOutput) as unknown as z.ZodType<SceneOutput>,
            popsOff,
            keys: this.keyGuard?.keys ?? null,
          });
        });
      }
      if (this.kept.mode === 'on') {
        // KI-896: a fault in applying what was taken lets go of all of it (dropKept): every shot is then staged.
        try {
          const taken = this.kept;
          this.keptExtras = taken.extras as unknown as CastPlanCharacter[];
          this.keptWrite.fileExtras = this.keptExtras;
          this.extras = [...this.keptExtras];
          for (const record of Object.values(taken.taken)) this.registerKept(record.scene as SceneOutput);
        } catch (err) {
          this.dropKept(err);
        }
      }
      const take = this.kept;
      const line = keptLine(take);
      ctx.logger.info({ renderId: input.renderId, mode: take.mode, kept: take.wouldKeep, of: take.of, from: take.from, why: take.why }, line);
      await ctx.progress(line, { step: 'take', mode: take.mode, kept: take.wouldKeep, of: take.of, from: take.from });
    } catch (err) {
      ctx.signal.throwIfAborted();
      if (mode === 'on' && storageFailed(err, this.storage)) throw err;
      ctx.logger.warn({ err: err instanceof Error ? err.message : String(err) }, "the story's kept staging could not be taken: every shot is staged");
      // A take that was decided stands (only saying it failed); with none, nothing is taken.
      this.kept ??= emptyTake(mode, of, 'the kept staging could not be taken: all staged');
    }
  }

  /**
   * The first staging's calls with the staging kept ('on'): each section's shots that are not taken, a section with
   * none left out, and a Judge's notes as they are read now (F7: a note for every scene that names shots is for those
   * shots). In every other mode: the calls as given.
   */
  private keptCalls<T extends { section: string; shots: RenderInputs['shots']; fixes?: ReadonlyMap<string, readonly string[]> }>(calls: T[], staged: readonly ShotInput[]): T[] {
    if (isSample(this.input)) return calls;
    const fixes = this.input.fixes;
    // Where nothing is taken and nothing is in reserve the calls are the ones given, untouched (keptCallsOf).
    // KI-896: everything the first staging reads of the take is read here, before a call is made (keptFirstOf). A
    // fault in it lets go of the take while every shot can still be asked: the calls are then the ones given.
    const first = keptSafe(() => keptFirstOf(calls, this.kept, fixes, staged.map((s) => s.key)), { asked: calls, taken: null }, (err) => this.dropKept(err));
    this.keptFirst = first.taken;
    return first.asked;
  }

  /**
   * KI-896: a fault in reading or applying the kept staging is never a reason to fail or change a render. What was
   * taken is let go of before any call is made (the take is one of nothing, takeOfNothing): no shot is left out of a
   * call, the people the kept scenes came with are forgotten, and the kept scenes are no answered ones. Every shot is
   * then staged as with nothing kept. Logged, and the report's take says why.
   */
  private dropKept(err: unknown): void {
    const take = this.kept;
    if (take) {
      for (const key of [...Object.keys(take.taken), ...this.keptBack]) {
        this.answered.delete(key);
        this.sounds.delete(key);
      }
      this.kept = takeOfNothing(take);
    }
    this.keptBack.clear();
    this.keptNetBack.clear();
    this.keptShort.clear();
    this.keptFirst = null;
    this.keptExtras = [];
    this.extras = [];
    if (this.keptWrite) this.keptWrite.fileExtras = [];
    this.ctx.logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'the kept staging could not be applied: every shot is staged as if nothing was kept');
  }

  /**
   * The first staging's answers with the kept scenes ('on'): the taken scenes as one answer before them, and after them
   * the earlier staging of each shot sent back with a note that the call gave no scene (F8). Every other mode: as
   * given.
   */
  private keptAnswers(out: (ChoreographyOutput | null)[], staged: readonly ShotInput[]): (ChoreographyOutput | null)[] {
    const take = this.kept;
    if (take?.mode !== 'on') return out;
    // KI-896: the taken scenes were read before the calls (keptCalls). A fault in putting a reserve back puts none
    // back: those shots stay as their call left them, as with nothing kept.
    const reserve = keptSafe(
      () => {
        const answered = new Set(out.flatMap((o) => o?.scenes.map((sc) => sc.shotKey) ?? []));
        return this.putBack(staged.map((s) => s.key).filter((k) => take.reserve[k] && !answered.has(k)));
      },
      null,
      (err) => this.ctx.logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'the earlier staging of the shots sent back with a note could not be put back: they stay as their call left them'),
    );
    return [...(this.keptFirst ? [this.keptFirst] : []), ...out, ...(reserve ? [reserve] : [])];
  }

  /**
   * F8: the earlier staging of shots whose note could not be staged, as one answer; said once per shot. KI-896: the
   * records are read whole first (keptBackOf throws with nothing noted), so no shot is noted as put back without its
   * scene; its callers catch the fault (keptAnswers, the net).
   */
  private putBack(shots: readonly string[]): ChoreographyOutput | null {
    const take = this.kept;
    const { back, answer } = keptBackOf(take, shots.filter((k) => !this.keptBack.has(k)));
    for (const k of back) {
      this.keptBack.add(k);
      this.keptNotes.push(`${k}: the note could not be staged; its earlier staging kept`);
      this.registerKept(take!.reserve[k]!.scene as SceneOutput);
    }
    return answer;
  }

  /**
   * The director's reads the kept scenes came with (F10), by shot: such a scene is not read again. One read with
   * another version of the review is no read (the scene is read now, as a new one is); with directKeptRedo, a kept
   * scene under the bar is read again too. KI-896: a fault in reading them gives none (the director reads every scene,
   * as with nothing kept), never a failed render.
   */
  private keptReads(): Map<string, KeptDirectorRead> {
    return keptSafe(
      () => {
        const out = new Map<string, KeptDirectorRead>();
        const take = this.kept;
        if (take?.mode !== 'on') return out;
        const records = [...Object.entries(take.taken), ...[...this.keptBack].flatMap((k) => (take.reserve[k] ? [[k, take.reserve[k]] as const] : []))];
        for (const [key, record] of records) {
          const read = record.director;
          if (read?.version !== directReviewVersion(this.newStory)) continue;
          if (this.cfg.directKeptRedo && read.score < DIRECT_REVIEW_BAR) continue;
          out.set(key, read);
        }
        return out;
      },
      new Map<string, KeptDirectorRead>(),
      (err) => this.ctx.logger.warn({ err: err instanceof Error ? err.message : String(err) }, "the director's reads of the kept scenes could not be read: every scene is read as if nothing was kept"),
    );
  }

  /**
   * The net and the reserve, after the first plan ('on'; null in every other mode, and where neither has anything to
   * do). F13: a taken shot whose kept scene the plan could not stage, or stages with less than the scene showed when it
   * was kept, is staged afresh by the choreographer, alone (the 'kept' steps: a model call for those shots only). F8: a
   * shot sent back with a note whose new answer the plan could not stage gets its earlier staging back. The answers
   * come back with these first, so the plan takes them for their shots.
   */
  private async keptNet(planned: readonly PlannedScene[], answers: (ChoreographyOutput | null)[], inputs: RenderInputs, title: string, plan: CastPlan, staged: readonly ShotInput[], mapped: (o: ChoreographyOutput | null) => ChoreographyOutput | null): Promise<(ChoreographyOutput | null)[] | null> {
    const take = this.kept;
    if (take?.mode !== 'on') return null;
    const front: (ChoreographyOutput | null)[] = [];
    // KI-896: true while the net's model calls are being made (netFailureThrown, in the catch below).
    let calling = false;
    // KI-896: the taken shots found short, whatever becomes of the calls for them (shortOf, after the catch).
    let lostKeys: string[] = [];
    try {
      const byShot = new Map(planned.map((p) => [p.shotKey ?? p.id, p] as const));
      const backBefore = new Set(this.keptBack);
      const reserve = this.putBack(staged.map((s) => s.key).filter((k) => take.reserve[k] && byShot.get(k)?.source === 'fallback'));
      for (const k of this.keptBack) if (!backBefore.has(k)) this.keptNetBack.add(k);
      if (reserve) front.push(reserve);
      // A kept scene the director read and sent back this render is no longer the kept one.
      const redirected = new Set(this.director?.restaged ?? []);
      const lost = staged.flatMap((s) => {
        const record = take.taken[s.key];
        const why = record && !redirected.has(s.key) ? lostKept(record.shown, byShot.get(s.key)) : null;
        return why ? [{ shot: s, why }] : [];
      });
      lostKeys = lost.map((l) => l.shot.key);
      if (lost.length) {
        const shots = lost.map((l) => l.shot);
        // KI-907 (review): a saved run's answer is read for every shot staged afresh, whichever run it now falls in.
        const round = restageRound<SceneOutput>(shots.map((s) => s.key));
        const runs: { section: string; shots: typeof shots; step: string }[] = [];
        for (let i = 0; i < shots.length; i += CHOREOGRAPHY_SHOTS_PER_CALL) {
          const step = runStep('kept', i / CHOREOGRAPHY_SHOTS_PER_CALL);
          runs.push({ section: step, shots: shots.slice(i, i + CHOREOGRAPHY_SHOTS_PER_CALL), step });
        }
        calling = true;
        const wanted = new Set(shots.map((s) => s.key));
        const netted = (output: ChoreographyOutput | null) => {
          for (const scene of output?.scenes ?? []) if (wanted.has(scene.shotKey)) this.keptNetted.add(scene.shotKey);
          if (output) front.push(output);
        };
        for (const output of await this.roundAnswers('kept', runs, round, inputs, title, plan)) netted(output);
        calling = false;
        for (const l of lost) this.keptNotes.push(`${l.shot.key}: ${l.why}; ${this.keptNetted.has(l.shot.key) ? 'staged afresh' : 'the choreographer gave no new scene for it'}`);
        await this.ctx.progress(`Kept staging: ${lost.length} taken shot(s) lost what their kept scene gave and were staged afresh (${this.keptNetted.size} answered)`, { step: 'kept', shots: lost.map((l) => l.shot.key) });
      }
    } catch (err) {
      this.ctx.signal.throwIfAborted();
      // An AI account with no credit left or a refused key stops the render, here as at every other model call.
      if (stopsTheJob(err, this.ctx.providers)) throw err;
      // KI-896: a failure of the net's model calls that a retry may fix is thrown on while the job has an attempt left,
      // as every other choreographer call's is: the job runs again from its saved steps and the net is asked again. It
      // was caught here with every other failure, and one provider timeout left a taken shot found short as it was.
      if (netFailureThrown({ calling, retryable: isRetryable(err), attempts: this.ctx.job.attempts, maxAttempts: this.ctx.job.maxAttempts })) throw err;
      // Never a reason to fail a render: the kept scenes stand as they were planned, and the coded checks still read
      // them.
      this.ctx.logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'the kept scenes could not be staged afresh: the render goes on with them as planned');
    }
    for (const k of shortOf(lostKeys, this.keptNetted)) this.keptShort.add(k);
    return front.length ? [...front.map(mapped), ...answers] : null;
  }

  /**
   * F3: each staged shot's settled answer after the first staging (and the net): whose it is, and the director's read
   * of it.
   */
  private settleFirst(answers: readonly (ChoreographyOutput | null)[], staged: readonly ShotInput[]): void {
    const take = this.kept;
    if (!take) return;
    try {
      const renderId = this.input.renderId;
      const redirected = new Set(this.director?.restaged ?? []);
      const sentBackNow = new Set(this.director?.sentBack ?? []);
      const reads = new Map((this.director?.scores ?? []).filter((s) => !(s as { kept?: boolean }).kept).map((s) => [s.shotKey, s] as const));
      for (const [key, s] of settledOf(answers, staged.map((x) => x.key))) {
        const read = reads.get(key);
        const mine: KeptDirectorRead | null = read ? { version: directReviewVersion(this.newStory), score: read.score, issues: [...read.issues], sentBack: sentBackNow.has(key) } : null;
        const record = take.mode === 'on' ? (take.taken[key] ?? (this.keptBack.has(key) ? take.reserve[key] : undefined)) : undefined;
        // Whose the answer is and the read it is kept with (settledFirst). KI-896: a scene the director sent back and
        // the choreographer staged again is kept with no read; it was kept with the read of the scene it replaced.
        this.settled.set(key, { ...s, ...settledFirst({ renderId, redirected: redirected.has(key), netted: this.keptNetted.has(key), record, mine, netBack: this.keptNetBack.has(key) }) });
      }
    } catch (err) {
      // Bookkeeping for the story's next render: never a reason to fail this one.
      this.ctx.logger.warn({ err: err instanceof Error ? err.message : String(err) }, "the first staging's answers could not be noted for the story's next render");
    }
  }

  /**
   * F3: the shots a re-staging round was accepted for are settled on that round's own answers. A kept scene a round
   * staged again (it broke a coded rule, or a judge sent it back) is no longer the kept one, and the report says so.
   */
  private settleRound(accepted: readonly string[], outputs: readonly ChoreographyOutput[], round: string): void {
    if (!this.kept || !accepted.length) return;
    try {
      const renderId = this.input.renderId;
      for (const [key, s] of settledOf(outputs, accepted)) {
        const was = this.settled.get(key);
        if (this.kept.mode === 'on' && was && was.from !== renderId) this.keptNotes.push(`${key}: its kept scene was staged again by the choreographer in the "${round}" round`);
        // KI-896: the round's scene is a new one: the director's read of the scene it replaced is not kept with it
        // (settledByRound; it was).
        this.settled.set(key, { ...s, ...settledByRound({ renderId, round, away: this.keptAway.has(key) }) });
      }
    } catch (err) {
      // Bookkeeping for the story's next render: never a reason to fail this one.
      this.ctx.logger.warn({ err: err instanceof Error ? err.message : String(err) }, "a re-staging round's answers could not be noted for the story's next render");
    }
  }

  /**
   * Keeps the story's staging for its next render, and says what this render took (the report's `stagingKept`). A shot
   * is written with its settled answer where the render ended on that answer's own staging, its place leads back to the
   * art director's plan (F4), everything it names is in the plan (F2) and its scene plans on its own. Every other shot
   * is listed with its reason (F14). Undefined: nothing is kept (off, a sample, a MOCK provider). Never throws, but
   * on a cancelled render.
   *
   * KI-896: a shot the render itself flagged is not kept (`left`: it still breaks a staging rule; `look`: the look
   * check scored its scene broken; flaggedWhy). And where the take does not hold today's basis and shot keys (a job
   * carried on whose choreographer was told something else when its answers were given, or one that noted neither),
   * no shot is kept and no file is written: the story's kept staging is left as it was (keptWriteStop).
   */
  private async keepStaging(a: { inputs: RenderInputs; staged: readonly ShotInput[]; final: readonly { id: string; template: string; params: unknown }[]; reports: readonly { id: string; shotKey: string | null; source: string }[]; left: readonly StagingProblem[]; look: readonly LookSceneScore[] }): Promise<AnimationRenderReport['stagingKept'] | undefined> {
    const { ctx, input } = this;
    const take = this.kept;
    const w = this.keptWrite;
    if (!take || !w || isSample(input)) return undefined;
    const notWritten: { shotKey: string; why: string }[] = [];
    let written = 0;
    let saved = false;
    try {
      const stop = keptWriteStop(take, w);
      const extras = [...this.extras, ...w.fileExtras.filter((e) => !this.extras.some((x) => x.key === e.key))];
      const sets = new Set(w.directed.sets.map((s) => s.key));
      const reportOf = new Map(a.reports.flatMap((r) => (r.shotKey ? [[r.shotKey, r] as const] : [])));
      const finalOf = new Map(a.final.map((s) => [s.id, s] as const));
      const records = new Map<string, KeptShot>();
      for (const shot of a.staged) {
        const s = this.settled.get(shot.key);
        const report = reportOf.get(shot.key);
        const id = w.ids.get(shot.key);
        const skip = (why: string) => notWritten.push({ shotKey: shot.key, why });
        if (stop) { skip(stop); continue; }
        if (!s || !id) { skip('the choreographer gave it no scene'); continue; }
        if (report?.source !== 'choreography') { skip(report ? `it ended ${report.source === 'fallback' ? 'simply staged' : `as "${report.source}"`}, not on its own staging` : 'it has no scene in the video'); continue; }
        if (this.keptShort.has(shot.key)) { skip(KEPT_SHORT); continue; }
        const flagged = flaggedWhy({ key: shot.key, scene: report.id }, a);
        if (flagged) { skip(flagged); continue; }
        const built = finalOf.get(report.id);
        const background = built?.template === 'stage' ? ((built.params as { set?: { background?: string | null } }).set?.background ?? null) : null;
        const need = background ? needOfPath(background) : null;
        const set = artSetKey(s.scene.set, { afters: this.keptAfters, origins: this.keptOrigins, sets, shown: need?.kind === 'set' ? need.key : null });
        if (set === undefined) { skip("its place does not lead back to the art director's plan"); continue; }
        const scene: SceneOutput = { ...s.scene, set };
        const uses = usesOf(scene, w.directed, extras, a.inputs.cast);
        if ('why' in uses) { skip(uses.why); continue; }
        records.set(shot.key, { key: id, scene, uses: uses.uses, poses: s.poses, shown: keptShownOf(built), from: s.from, round: s.round, director: s.director, left: [...new Set(a.left.filter((p) => p.shotKey === shot.key).map((p) => String(p.check)))] });
      }
      // Each kept scene planned on its own, as the next render will plan it: one that does not plan is not kept, and
      // what the net compares (F13) is never more than such a plan shows (the cast a render could not draw is left out
      // of a built scene, and a rule may add to one).
      try {
        const alone = keptOutput([...records.values()]);
        const own = this.after ? inAfterSets(inClearedSets(alone, this.twins), this.after) : inClearedSets(alone, this.twins);
        const dry = planScenes({ shots: a.inputs.shots, subjects: a.inputs.subjects, words: a.inputs.words, guide: a.inputs.guide.content, cast: a.inputs.cast, plan: this.castPlan, extras: { limit: this.extraLimit, added: extras } }, [own]);
        const byShot = new Map(dry.scenes.map((p) => [p.shotKey ?? p.id, p] as const));
        for (const [key, record] of [...records]) {
          const p = byShot.get(key);
          if (!p || p.source === 'fallback') {
            records.delete(key);
            notWritten.push({ shotKey: key, why: 'its scene does not plan on its own' });
            continue;
          }
          const now = keptShownOf(p);
          records.set(key, { ...record, shown: { people: Math.min(record.shown.people, now.people), props: Math.min(record.shown.props, now.props), set: record.shown.set && now.set } });
        }
      } catch (err) {
        ctx.logger.warn({ err: err instanceof Error ? err.message : String(err) }, 'the kept scenes could not be planned on their own: kept as they were shown');
      }
      const named = new Set([...records.values()].flatMap((r) => r.uses.extras));
      const file: KeptStaging = {
        version: STAGE_KEEP_VERSION,
        projectId: ctx.project.id,
        renderId: input.renderId,
        storyboardVersion: input.version,
        guide: { id: a.inputs.guide.guideId, version: a.inputs.guide.version },
        basis: w.basis,
        extras: extras.filter((e) => named.has(e.key)) as unknown as KeptStaging['extras'],
        shots: Object.fromEntries(records),
        savedAt: new Date().toISOString(),
      };
      written = records.size;
      // KI-896: where the write is stopped no file is written, neither the render's copy nor the story's.
      saved = stop ? false : await saveKeptStaging(this.storage, file);
      // In 'report' the next render stages every shot whatever is kept: the line says what the file is for.
      const reportOnly = take.mode === 'report';
      const unsaved = stop ? "; no file is written, and the story's kept staging is left as it was" : reportOnly ? '; the file could not be stored, so the next render has nothing to count against' : '; the file could not be stored, so the next render stages every shot';
      const line = `Kept staging${reportOnly ? ' (report only)' : ''}: ${written} of ${a.staged.length} shot(s) kept for the story's next render${reportOnly ? ' to count against; it stages every shot all the same' : ''}${notWritten.length ? ` (not kept: ${reasonCounts(notWritten)})` : ''}${saved ? '' : unsaved}`;
      ctx.logger[saved ? 'info' : 'warn']({ renderId: input.renderId, written, notWritten: notWritten.length, saved }, line);
      // Said under a late step: the dashboard places a running render by its newest note's step (core's
      // renderFraction), and 'take' is in its staging range.
      await ctx.progress(line, { step: 'store', written, saved });
    } catch (err) {
      // A cancelled render stops as it always does; anything else here is never a reason to fail one.
      ctx.signal.throwIfAborted();
      ctx.logger.warn({ err: err instanceof Error ? err.message : String(err) }, "the story's staging could not be kept for its next render");
    }
    // The shots that ended on a kept answer: taken (or put back) and staged again by no round of this render.
    const kept = take.mode === 'on' ? [...Object.keys(take.taken), ...this.keptBack].filter((k) => { const s = this.settled.get(k); return !!s && s.from !== input.renderId; }).length : undefined;
    return { mode: take.mode, of: take.of, ...(kept === undefined ? { wouldKeep: take.wouldKeep } : { kept }), from: take.from, why: take.why, fresh: take.fresh, notes: this.keptNotes, written, notWritten, saved };
  }

  /** With sound effects: each answered scene's sound, by shot. */
  private readonly sounds = new Map<string, SceneSoundOutput>();
  /** Each answered scene by shot (the newest answer wins), for the staging checks; its actors for 'shown' (KI-901). */
  private readonly answered = new Map<string, { pops?: readonly { text: string }[]; actors?: readonly { character: string; subjectKey?: string | null }[] }>();
  /** The answer each planned scene was staged by, held from the first time it is built (KI-901: answeredLinks). */
  private readonly stagedBy = new WeakMap<object, AnsweredActors | null>();
  /** The 'shown' check could not be read in this render: said once, and every build reads it (KI-901). */
  private shownFailed = false;

  /** Who plays whom in these scenes as the choreographer answered them, for the 'shown' check's people (KI-901). */
  private answeredLinks(planned: readonly PlannedScene[]): Map<string, Map<string, Set<string>>> {
    return answeredLinks(planned, this.answered, this.stagedBy);
  }

  /** The 'shown' check threw (KI-901): it is information, so the render goes on without it and says so once. */
  private shownUnread(err: unknown): void {
    if (this.shownFailed) return;
    this.shownFailed = true;
    this.ctx.logger.warn({ err: err instanceof Error ? err.message : String(err) }, "the 'shown' check could not be read: the render goes on without it (KI-901)");
  }

  /**
   * The channel's staging rules (SW-031) on a build's scenes: what breaks one, per shot (none without the rules). The
   * cast check (KI-649) reads the actors each planned scene's answer lost for a key nobody has, and names the keys a shot
   * may use instead (never a person the render could not draw: `missing`) and the extra people the render has left.
   */
  private stagingProblems(built: Pick<Built, 'final' | 'caught' | 'planned' | 'flights'>, inputs: RenderInputs, missing: CastState['missing'], aspects?: ReadonlyMap<string, number>): StagingProblem[] {
    const rules = stagingRules(inputs.guide.content.profile);
    if (!rules) return [];
    const cast = castHelpOf({ shots: inputs.shots, plan: this.castPlan, extras: { limit: this.extraLimit, added: this.extras }, missing, guide: inputs.guide.content });
    // The captions rule (KI-739) where the channel's look burns captions, the drawings measured by their own shapes.
    const band = captionsBandOf(inputs.guide.content);
    const aspect = aspects ? (path: string) => aspects.get(path) ?? null : undefined;
    return stagingProblems({ rules, scenes: built.final, shots: inputs.shots, answered: this.answered, caught: built.caught, surfaces: this.stagedSurfaces(rules, aspects), ...(this.largeProps.size ? { large: { sprites: this.largeProps, maxHeight: MAX_LARGE_PROP_HEIGHT } } : {}), unknown: unknownCastOf(built.planned), cast, band, ...(aspect ? { aspect } : {}), flights: built.flights?.tallies });
  }

  /**
   * KI-982: the way each of these poses was recorded facing by its drawing's check (facesOf), by path; a pose whose
   * record does not say, and any other picture, is not in it.
   */
  private async recordedFaces(
    paths: readonly string[],
    cast: Pick<CastState, 'characters'>,
  ): Promise<Map<string, Faces>> {
    const asked = new Map<string, string>();
    for (const path of paths) {
      const need = needOfPath(path);
      if (need?.kind !== 'pose') continue;
      const [character, pose] = need.key.split('/') as [string, string];
      const id = cast.characters.get(character);
      if (id) asked.set(`${id}/${pose}`, path);
    }
    if (!asked.size) return new Map();
    const ids = [...new Set([...asked.keys()].map((k) => k.split('/')[0]!))];
    const rows = await this.ctx.db.castPose.findMany({
      where: { characterId: { in: ids } },
      select: { characterId: true, poseKey: true, qa: true },
    });
    return new Map(rows.flatMap((row) => {
      const path = asked.get(`${row.characterId}/${row.poseKey}`);
      const faces = facesOf(row.qa);
      return path && faces ? [[path, faces] as const] : [];
    }));
  }

  /**
   * KI-982 (SOUND-1): keeps what a story's sound was planned from beside its render (StorySoundStaging), so that a
   * finished story can later be given other sounds without its pictures being made again. Only written here. A write
   * that fails is said and logged: the render is as finished without it.
   */
  private async keepSound(
    planned: Omit<Parameters<typeof soundStaging>[0], 'narrationAssetId'>,
    source: RenderSource,
    mock: boolean,
  ): Promise<void> {
    const { ctx, input } = this;
    if (isSample(input) || !source.voiceAssemblyId) return;
    const { renderId, storyboardId, version } = input;
    const { voiceAssemblyId } = source;
    const of = { projectId: ctx.project.id, renderId, storyboardId, storyboardVersion: version, voiceAssemblyId };
    try {
      const kept = storySoundStaging({ ...planned, ...of, mock, savedAt: new Date().toISOString() });
      const key = await saveStorySound(this.storage, kept);
      ctx.logger.info({ renderId, key }, "what the story's sound was planned from is kept beside the render");
    } catch (err) {
      ctx.signal.throwIfAborted();
      const why = err instanceof Error ? err.message : String(err);
      ctx.logger.warn({ renderId, err: why }, "what the story's sound was planned from could not be kept");
      const note = "The record of this story's sound could not be stored; the video is not changed by it";
      await ctx.progress(note, { step: 'store' });
    }
  }

  /**
   * What the sound plan reads (SW-030, SOUND-3): each scene on the output timeline with its place, its beat's purpose
   * and what it shows (the shot's description, objects and people's actions, the staged set and props), each word with
   * its written text, the choreographer's sound answers.
   */
  private soundInputs(spec: RenderSpecOf, assembled: Built['assembled'], inputs: Pick<RenderInputs, 'shots' | 'words'>, sfx: ChannelSfx): Parameters<typeof planSounds>[0] {
    const cue = new Map(assembled.cueScenes.map((c) => [c.id, c]));
    const shots = new Map(inputs.shots.map((s) => [s.key, s]));
    const named = (path: string | null | undefined) => (path ? (path.split(/[/\\]/).at(-1) ?? '').replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ') : '');
    return {
      scenes: spec.scenes.map((x) => {
        const shot = x.shotKey ? shots.get(x.shotKey) : undefined;
        // A twin is named as the place it is a picture of: its own key says "no helicopter", and names one (KI-803).
        const staged = x.template === 'stage' ? [named(this.setOrigins.get(x.params.set.background ?? '') ?? x.params.set.background), ...x.params.props.filter((p) => !p.piece).map((p) => named(p.sprite))] : [];
        const shown = shot ? [shot.spec.description, shot.spec.environment.description, ...shot.spec.objects.map((o) => o.name), ...shot.subjects.map((s) => s.detail.action)] : [];
        return {
          id: x.id,
          shotKey: x.shotKey ?? null,
          startMs: x.startMs,
          endMs: x.endMs,
          sectionKey: cue.get(x.id)?.sectionKey ?? null,
          place: x.template === 'stage' ? (x.params.set.background ?? null) : null,
          action: [...shown, ...staged].filter(Boolean).join('. '),
          purpose: cue.get(x.id)?.purpose ?? null,
          beat: shot?.beatKey ?? null,
        };
      }),
      words: inputs.words.map((w) => ({ id: w.id, startMs: w.startMs + assembled.offsetMs, endMs: w.endMs + assembled.offsetMs, text: w.written ?? w.text })),
      answers: this.sounds,
      sfx,
      durationMs: spec.durationMs,
    };
  }

  /** The planned sounds (the render's own, or the shared library's: SFX_REUSE_ACROSS_VIDEOS), generated under the ceiling, into the work directory as the mixer's effects. */
  private async sounds_(plan: ReturnType<typeof planSounds>, dir: string) {
    const { ctx } = this;
    const ensured = await ensureSounds(
      {
        db: ctx.db,
        scope: { acrossVideos: this.cfg.sfxReuseAcrossVideos ?? false, projectId: ctx.project.id, renderId: this.input.renderId },
        storage: this.storage,
        voice: ctx.providers.voice,
        // Waited for while the voice service is not answering (KI-969), as the render's drawings and checks are.
        call: (fn, request, usd) => {
          const summarize = (x: SoundEffectResult) => ({ durationMs: x.durationMs, mimeType: x.mimeType });
          const ask = () => ctx.callProvider('voice', SOUND_EFFECT_OPERATION, fn, { request, summarize });
          const fits = () => this.fits(usd, 'sound');
          const { name } = ctx.providers.voice.info;
          return this.wait.outlast(ask, { usd, sound: { by: name, asks: SOUND_ASKS }, fits });
        },
        fits: (usd) => this.fits(usd, 'sound'),
        signal: ctx.signal,
        waits: { triesLeft: this.triesLeft(), storing: (store) => this.wait.outlast(store) },
      },
      plan.sounds,
    );
    const files = new Map<string, string>();
    for (const f of ensured.files.values()) {
      const file = join(dir, 'sfx', `${f.assetId}.${AUDIO_EXT[f.mimeType] ?? 'bin'}`);
      try {
        await this.download(f.storageKey, file);
        files.set(f.key, file);
      } catch (err) {
        ctx.signal.throwIfAborted();
        // The sound was made, and paid for: the next try mixes it in (KI-970).
        if (storageFailed(err, this.storage)) throw err;
        ensured.files.delete(f.key);
        ensured.missing.push({ key: f.key, why: `its file could not be read from storage: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}` });
      }
    }
    return { ensured, ...effectCues(plan, ensured, (key) => files.get(key)!) };
  }

  // ── The cast ─────────────────────────────────────────────────────────────

  /** The channel's cast library, drawing with the guide version the render reads (the project's pinned version). */
  private async library(period: string, guide: RenderInputs['guide']): Promise<CastLibrary> {
    const { ctx, cfg } = this;
    // NS-3: when this render was asked for. A Retry runs on under the same render, so what the render itself rejected
    // is not tried again by its Retry.
    const asked = isSample(this.input) ? null : await ctx.db.animationRender.findUnique({ where: { id: this.input.renderId }, select: { createdAt: true } });
    return CastLibrary.forChannel(
      {
        db: ctx.db,
        // The same storage object the anchors were read by: they are kept by it, and not read twice (anchors.ts).
        providers: { ...ctx.providers, storage: this.storage },
        callProvider: ctx.callProvider.bind(ctx),
        projectId: ctx.project.id,
        budget: (_slot, usd) => this.fits(usd),
        period,
        look: this.look,
        ...(asked ? { rejectedBefore: asked.createdAt } : {}),
        renderId: this.input.renderId,
        signal: ctx.signal,
        outlast: (call, { usd, picture }) => {
          const { ai, image } = ctx.providers;
          const asks = this.pictureAsks;
          if (picture) return this.wait.outlast(call, { usd, picture: { by: image.info.name, asks } });
          // What has a price and paints nothing is a check, the AI's; the rest read and store files.
          return this.wait.outlast(call, usd === null ? {} : { usd, by: ai.info.name });
        },
        guide,
        ...(cfg.qaModel ? { qaModel: cfg.qaModel } : {}),
      },
      guide.channelId,
    );
  }

  /**
   * Every library item the scenes may use: the APPROVED one, else generated
   * (anchors as references, the asset QA, regenerations) under the ceiling.
   * A REJECTED item, one over the ceiling or one the provider refused is
   * missing: its scenes drop it or use their simple staging. A service that is
   * only not answering loses nobody (KI-969): it is waited for, and where it is
   * still down after that its failure is thrown for the job's own retry, the
   * pictures made so far kept in the library. One picture it does not make
   * while it makes others is missing as one it refused (PictureFaults). Returns
   * the public-dir paths it has, which storage objects to put there, and the QA.
   */
  private async ensureCast(lib: CastLibrary, scenes: readonly PlannedScene[], known?: CastState, only?: Pick<ReadonlySet<string>, 'has'>): Promise<CastState> {
    const { ctx } = this;
    const state: CastState = known ?? { created: [], missing: [], qa: [], files: new Map(), available: new Set(), specs: new Map(), characters: new Map(), rejectedSets: new Map(), mockPictures: new Set(), aspects: new Map(), shots: new Map(), rechecked: new Set(), seated: new Set(), tables: new Map(), unanswered: new Set() };
    this.seated = state.seated;
    this.posed = state.tables;
    // KEYGUARD-1 (KI-895), the last stop: a picture is looked up, drawn, re-checked and repainted under the story's own
    // key and no other. Every place that makes a key makes it the story's own, so nothing is moved here; a key that got
    // here another way is filed under the story's own (never under the key as asked, which may be another story's
    // row), said in the progress lines and counted by the 'cast-keys' check. The switch off: the key as asked.
    const keys = this.keyGuard?.keys;
    const needs = new Map<string, CastNeed>();
    for (const x of scenes) for (const n of [...x.needs, ...(x.fallback?.needs ?? [])].map((n) => ownNeed(keys, n))) needs.set(`${n.kind}:${n.key}`, n);
    for (const key of redirectedIn(scenes)) this.keyGuard?.redirected.add(key);
    // The shots each person is in, these scenes' added to those an earlier staging of the render planned (a re-staging
    // plans only the shots it stages again): a person in many gets one attempt more at the asset QA (PILOT-FIX-5b).
    for (const [who, shots] of shotsOfPeople(scenes)) state.shots.set(who, new Set([...(state.shots.get(who) ?? []), ...shots]));
    const realImages = !ctx.providers.image.info.mock;
    const put = async (path: string, need: Pick<CastNeed, 'kind' | 'key'>, assetId: string) => {
      const asset = await ctx.db.mediaAsset.findUniqueOrThrow({ where: { id: assetId }, select: { storageKey: true, isMock: true, width: true, height: true } });
      state.files.set(path, asset.storageKey);
      // KI-906: an item an earlier pass of this render could not have is here now, so it is no longer missing.
      hadAfterAll(state.missing, need.kind, need.key);
      noteAspect(state.aspects, path, asset);
      // A placeholder an earlier mock run left in the library must never be shown by a run that paints for real.
      if (realImages && asset.isMock) state.mockPictures.add(path);
      else state.mockPictures.delete(path);
    };
    const cost = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    // A drawing kept in the library is work done (KI-970, giveTryBack): the next try does not pay for it again.
    const made = (kind: CastNeed['kind'], key: string, usd: unknown) => {
      state.created.push({ kind, key, costUsd: cost(usd) });
      partSaved();
    };
    const miss = (kind: CastNeed['kind'], key: string, reason: string) => {
      if (!state.missing.some((m) => m.kind === kind && m.key === key)) state.missing.push({ kind, key, reason });
    };
    const attempt = async <T extends { status: string; qa?: unknown; costUsd?: unknown }>(path: string, kind: CastNeed['kind'], key: string, fn: () => Promise<Ensured<T>>): Promise<T | null> => {
      try {
        // The library waits for its painter, its checks and its stores itself; what comes out here is waited for as a
        // whole (KI-969): the reading of a picture it draws from, before anything was painted.
        const r = await this.wait.outlast(fn);
        if (r.created) made(kind, key, r.item.costUsd);
        if (r.qa) state.qa.push(castQaOf(kind, key, r.qa, 8));
        if (r.item.status === 'REJECTED') {
          miss(kind, key, 'failed the asset QA after its regenerations');
          if (kind === 'set') state.rejectedSets.set(key, { attempts: r.qa?.attempts.length ?? 0, reasons: rejectionReasons(r.qa ?? r.item.qa) });
          return null;
        }
        if (kind === 'set') state.rejectedSets.delete(key);
        // KI-969: its check was asked for and got no usable answer. The service still not answering after all the
        // waiting ends this try of the render: the picture is kept, and the next try makes the check it owes before
        // anything is painted. An answer that never matched its schema leaves it to one more check (checkUnanswered).
        if (isPassing(r.noAnswer)) throw r.noAnswer;
        if (r.noAnswer) state.unanswered.add(path);
        else state.unanswered.delete(path);
        // Where a shot must be shown in its own place, a set that was not checked (DRAFT: the check was not made, failed,
        // or did not say whether the picture shows the right place) is not used as passed; the next render checks it.
        if (kind === 'set' && this.ownPlaceOnly && r.item.status !== 'APPROVED') {
          miss(kind, key, 'its picture was not checked by the asset QA (the check was not made, or did not say whether it shows the right place)');
          return null;
        }
        // Nor is a person painted without the style reference, whom only that check compares with the style (KI-969).
        if (unjudgedWithoutReference(r.item)) {
          miss(kind, key, 'its picture was not checked by the asset QA (the check gave no usable answer)');
          return null;
        }
        return r.item;
      } catch (err) {
        // A drawing the job's stop (a deploy) cut short is not one the provider refused: the next run draws it.
        ctx.signal.throwIfAborted();
        // Nor is one a refusing account, or a service still not answering after all the waiting, kept from being made:
        // the render stops on the first and is tried again after the second (KI-969).
        if (stopsTheJob(err, ctx.providers)) throw accountStopOf(err, ctx.providers);
        if (storageFailed(err, this.storage)) throw err;
        if (isPassing(err)) {
          if (!(await goesOn(path, kind, key, err, notMade(err)))) throw err;
          return null;
        }
        if (kind === 'set' && err instanceof CastRejectedError) state.rejectedSets.set(key, { attempts: 0, reasons: err.reasons });
        if (err instanceof CastRejectedError || err instanceof CastBudgetError || err instanceof CastPresenterError || err instanceof CastUnpricedError) {
          miss(kind, key, err instanceof CastBudgetError ? `over the render's ceiling of $${this.input.maxCostUsd}` : err.message);
          return null;
        }
        if (err instanceof ProviderError) {
          miss(kind, key, err.message);
          return null;
        }
        if (err instanceof Error && (err.name === 'CastPromptError' || err.name === 'ConflictError' || err.name === 'ZodError')) {
          miss(kind, key, err.message.slice(0, 300));
          return null;
        }
        throw err;
      }
    };
    // Every library sprite any scene (or its simple staging) may show.
    const paths = new Set<string>();
    for (const x of scenes) {
      if (x.template !== 'stage') continue;
      for (const p of [x.params, x.fallback?.params]) {
        const parsed = p ? RenderStageParams.safeParse(p) : null;
        if (parsed?.success) for (const path of spritesOf(parsed.data)) paths.add(path);
      }
    }
    // People in every shot (SW-031): a character whose poses a scene shows is made even where no scene shows its base.
    const sought = stagingRules(this.guideContent?.profile)?.people ? withPoseBases(paths) : paths;
    // `only`: the pictures fixDrawings took out to draw again, and nothing else these scenes still lack.
    // Never one the service would not make on an earlier pass, though it made others (PictureFaults): it stays missing.
    const wanted = [...sought].map((path) => ({ path, need: needOfPath(ownPath(keys, path)) })).filter((x): x is { path: string; need: NonNullable<ReturnType<typeof needOfPath>> } => x.need !== null && !state.files.has(x.path) && !this.faults.without.has(x.path) && (!only || only.has(x.path)));
    for (const x of wanted) {
      const asked = needOfPath(x.path)?.key.split('/')[0];
      const own = x.need.key.split('/')[0]!;
      if (!this.keyGuard || !asked || asked === own || this.keyGuard.redirected.has(asked)) continue;
      this.keyGuard.redirected.add(asked);
      await ctx.progress(`Cast keys: "${asked}" is not one of this story's own keys: its picture is filed under "${own}" (KI-895)`, { step: 'cast', asked, own });
    }
    const order: Record<string, number> = { set: 0, character: 1, pose: 2, prop: 3 };
    // A place as the story left it after the picture it is painted from (KI-836).
    const depth = (x: (typeof wanted)[number]) => (x.need.kind === 'set' && this.after ? afterDepthOf(x.need.key, this.after.after) : 0);
    wanted.sort((a, b) => order[a.need.kind]! - order[b.need.kind]! || depth(a) - depth(b) || a.path.localeCompare(b.path));
    const approved = <T extends { status: string }>(row: T | null) => (row && row.status === 'APPROVED' ? row : null);
    // KI-969: whether the render goes on after a picture its service did not make: it is asked for again after the
    // rest, with what is drawn from it (a person's poses, a place after its change), or is missing for `why`. False:
    // the service is down, and this try of the render ends.
    const later = new Map<string, number>();
    this.faults.begin();
    const goesOn = async (
      path: string,
      kind: CastNeed['kind'],
      key: string,
      err: unknown,
      why: string,
    ): Promise<boolean> => {
      if (!(err instanceof ProviderError) || err.provider !== ctx.providers.image.info.name) return false;
      const next = this.faults.failed(path, err);
      if (next !== 'again') await this.steps.leave(UNMADE, this.faults.unmade, { done: false });
      if (next === 'without') miss(kind, key, why);
      if (next === 'again') {
        const places = this.after?.after ?? new Map<string, never>();
        const changed = (set: string) =>
          placeRootOf(set, places) === placeRootOf(key, places) &&
          afterDepthOf(set, places) > afterDepthOf(key, places);
        const needsIt = (n: Pick<CastNeed, 'kind' | 'key'>) =>
          (kind === 'character' && n.kind === 'pose' && n.key.startsWith(`${key}/`)) ||
          (kind === 'set' && n.kind === 'set' && changed(n.key));
        const again = new Set(wanted.filter((x) => x.path === path || needsIt(x.need)));
        for (const x of again) later.set(x.path, wanted.length);
        wanted.push(...again);
      }
      return next !== 'ends';
    };
    // FIX-AT-SOURCE (SW-049): every approved person these scenes may show is checked again under the current re-check
    // before any scene uses it; what fails is marked, and drawn again just below.
    await this.recheckPeople(lib, wanted, state);
    // An approved picture marked with a drawing defect (the re-check found it in the drawing) is drawn again through the
    // library now, told the defect. A person's picture that failed a check is never used: when no redraw passes (the
    // library leaves it REJECTED) or none can be made (the ceiling, a refusal), the person is missing from this
    // render; a service still not answering after all the waiting ends this try of the render instead (KI-969). A prop
    // (never re-checked: its marks are the look judge's) is used as it is when its redraw fails, or gets no answer for
    // some minutes.
    // An approved picture drawn with another image model than the channel's now is drawn again too (MODEL-2, SW-050):
    // one whose redraw fails or cannot be made is used as it is (nobody is lost to a change of model).
    // `stale`: a place as the story left it, whose place was drawn again since. It is waited for as a person is while
    // the job has a try left (KI-969).
    const redrawn = async <T extends { status: string; qa: unknown; costUsd?: unknown }>(path: string, kind: CastNeed['kind'], key: string, row: T, fn: () => Promise<Ensured<T>>, owed = false, stale = false): Promise<T | null> => {
      const marks = markedDefects(row.qa);
      if (!marks.length && !owed) return row;
      const person = kind === 'character' || kind === 'pose';
      const failed = stale
        ? 'its place was drawn again since'
        : `its picture failed a check (${marks.slice(0, 2).join('; ')})`;
      // Painted, and its check not made because the service is still down after all the waiting: every redraw after it
      // would be paid for and thrown away the same way, so this try of the render ends (KI-969).
      let unmade = false;
      try {
        const r = await this.wait.outlast(fn);
        if (r.created) made(kind, key, r.item.costUsd);
        if (r.qa) state.qa.push(castQaOf(kind, key, r.qa, 8));
        if (isPassing(r.noAnswer)) {
          unmade = true;
          throw r.noAnswer;
        }
        if (r.item.status === 'APPROVED' || !person) return r.item.status === 'APPROVED' ? r.item : row;
        if (r.item.status === 'REJECTED') {
          miss(kind, key, `${failed} and no redraw passed the asset QA`);
          return null;
        }
        // Drawn again for a defect, and its new picture not looked at: the check that never gave a usable answer is
        // made once more after the rest, as any other's (checkUnanswered).
        if (r.noAnswer) state.unanswered.add(path);
        if (unjudgedWithoutReference(r.item)) {
          const unread = 'its new picture was not checked by the asset QA (the check gave no usable answer)';
          miss(kind, key, `${failed} and ${unread}`);
          return null;
        }
        return r.item;
      } catch (err) {
        ctx.signal.throwIfAborted();
        if (stopsTheJob(err, ctx.providers)) throw accountStopOf(err, ctx.providers);
        // The new drawing may be made and paid for, and only not stored or read: no reason to show the old one
        // (KI-970).
        if (storageFailed(err, this.storage)) throw err;
        // A person with no picture to go on with is not lost to a service that is down (KI-969), nor is a place shown
        // as two rooms, before its change and after it; any other keeps the one it has, its redraw still owed. So does
        // that place where the service makes every picture but its new one.
        if (isPassing(err) && (unmade || (stale && this.triesLeft()) || (person && marks.length))) {
          const why = `${failed} and it could not be drawn again (${notMade(err)})`;
          if (!(await goesOn(path, kind, key, err, why))) throw err;
          return stale && this.faults.without.has(path) ? row : null;
        }
        if (err instanceof CastRejectedError || err instanceof CastBudgetError || err instanceof CastPresenterError || err instanceof CastUnpricedError || err instanceof ProviderError) {
          if (!person || !marks.length) return row;
          miss(kind, key, `${failed} and it could not be drawn again (${err.message.slice(0, 200)})`);
          return null;
        }
        throw err;
      }
    };
    let done = 0;
    // `wanted` grows by the pictures asked for again after the rest (goesOn); until then what is drawn from one waits.
    for (const { path, need } of wanted) {
      done += 1;
      if (done <= (later.get(path) ?? 0)) continue;
      this.pictureAsks = this.faults.asks(path);
      if (castProgressDue(done, wanted.length)) await ctx.progress(castProgressLine(done, wanted.length, state.created.length, `${need.kind} ${need.key}`), { step: 'cast', done, of: wanted.length, created: state.created.length });
      // A person of the library drawn again whose check is still owed is asked for in the words it was drawn from.
      const owedCheck = state.unanswered.has(path) ? await this.specFromRow(lib, need.kind, need.key) : null;
      const requested = needs.get(`${need.kind}:${need.key}`) ?? owedCheck ?? undefined;
      if (need.kind === 'set') {
        const found = approved(await ctx.db.castSet.findUnique({ where: { channelId_key: { channelId: lib.channelId, key: need.key } } }));
        // A place as the story left it is painted again from its picture before the change (KI-836), as it was made;
        // and it is painted again where that picture is a new one (KI-969).
        const afterOf = this.after?.after.get(need.key);
        const stale = !!found && !!afterOf && (await lib.owesPlace(found, afterOf.of));
        const again = found && (stale || (await lib.owesModel(found))) ? (requested?.kind === 'set' ? requested : await this.specFromRow(lib, 'set', need.key)) : null;
        const row = found && again?.kind === 'set' ? await redrawn(path, 'set', need.key, found, () => lib.ensureSet(afterOf && !again.spec.after ? { ...again.spec, after: afterOf } : again.spec), true, stale) : found;
        // Where the anchors are style only, a set an earlier render left rejected is painted again, told why (bounded); still
        // rejected, its shot fails (never blank). On any other channel ensureSetAgain is ensureSet: the scene borrows a set.
        // KI-906: never one the asset QA rejected earlier in this render: every later pass over the cast gave it one
        // more bounded round (up to three pictures and their checks, on up to six passes). It stays missing, as said.
        const item = row ?? (!stale && requested?.kind === 'set' && setAskedAgain(state.rejectedSets, need.key) ? await attempt(path, 'set', need.key, () => lib.ensureSetAgain(requested.spec)) : null);
        if (!row && !stale && requested?.kind !== 'set') miss('set', need.key, 'not an approved library item and not requested');
        if (requested?.kind === 'set') state.specs.set(`set:${need.key}`, requested);
        if (item) await put(path, need, item.imageAssetId);
      } else if (need.kind === 'character') {
        const found = approved(await ctx.db.castCharacter.findUnique({ where: { channelId_key: { channelId: lib.channelId, key: need.key } } }));
        const marked = !!found && markedDefects(found.qa).length > 0;
        const owed = !!found && !marked && (await lib.owesModel(found));
        // A reused person whose drawing the re-check saw as the wrong sex (SEX-1, KI-842) is drawn again from the plan's
        // words, which say who they are; any other marked or owed picture from the words it was drawn from.
        const planned = this.castPlan?.characters.find((c) => c.key === need.key);
        const want = planned ? personSexOf(planned) : null;
        const forSex = !!found && !!want && markedDefects(found.qa).includes(sexClaimOf(want)) && requested?.kind !== 'character';
        const fromRow = marked || owed ? (requested?.kind === 'character' ? requested : await this.specFromRow(lib, 'character', need.key)) : null;
        const again = fromRow?.kind === 'character' && forSex && planned ? { ...fromRow, spec: planSpec(planned, fromRow.spec, this.stagedCast) } : fromRow;
        // A redraw for the sex alone that fails keeps the picture it had (keeps): the person is never lost to this check.
        const keeps = forSex && want ? { keeps: [sexClaimOf(want)] } : {};
        const row = found && again?.kind === 'character' ? await redrawn(path, 'character', need.key, found, () => lib.ensureCharacter(again.spec, { shots: state.shots.get(need.key)?.size ?? 0, ...keeps }), owed) : found;
        // Drawn again for its sex (or, where no redraw passed, kept as it was): checked for it, never asked again (one
        // redraw, not one a render).
        if (forSex && want && found && row && row !== found && row.status === 'APPROVED') await this.sexChecked(lib, need.key, want, row.baseAssetId === found.baseAssetId ? 'kept' : 'redrawn');
        // A person whose picture failed a check and whose redraw did not pass is left out (redrawn said why): never painted twice.
        const item = row ?? (!marked && requested?.kind === 'character' ? await attempt(path, 'character', need.key, () => lib.ensureCharacter(requested.spec, { shots: state.shots.get(need.key)?.size ?? 0 })) : null);
        if (!row && !marked && requested?.kind !== 'character') miss('character', need.key, 'not an approved library item and not requested');
        if (requested?.kind === 'character') state.specs.set(`character:${need.key}`, requested);
        if (item) {
          state.characters.set(need.key, item.id);
          await put(path, need, item.baseAssetId);
        }
      } else if (need.kind === 'pose') {
        const [character, pose] = need.key.split('/') as [string, string];
        const characterId = state.characters.get(character);
        if (!characterId) continue;
        const description = requested?.kind === 'pose' && requested.description ? { description: requested.description } : {};
        const item = await attempt(path, 'pose', need.key, () => lib.ensurePose(characterId, pose, description));
        if (item) {
          await put(path, need, item.spriteAssetId);
          // Drawn sitting on a seat (its words say so): the stage keeps its person seated in it through a visit (SYS-1g).
          if (sitsOnASeat(item.description)) state.seated.add(path);
          else state.seated.delete(path);
          const table = tableDrawnWith(item.description);
          if (table) state.tables.set(path, table);
          else state.tables.delete(path);
        }
      } else {
        const found = approved(await ctx.db.castProp.findUnique({ where: { channelId_key: { channelId: lib.channelId, key: need.key } } }));
        const owed = !!found && !markedDefects(found.qa).length && (await lib.owesModel(found));
        const again = found && (markedDefects(found.qa).length || owed) ? (requested?.kind === 'prop' ? requested : await this.specFromRow(lib, 'prop', need.key)) : null;
        const row = found && again?.kind === 'prop' ? await redrawn(path, 'prop', need.key, found, () => lib.ensureProp(again.spec), owed) : found;
        const item = row ?? (requested?.kind === 'prop' ? await attempt(path, 'prop', need.key, () => lib.ensureProp(requested.spec)) : null);
        if (!row && requested?.kind !== 'prop') miss('prop', need.key, 'not an approved library item and not requested');
        if (requested?.kind === 'prop') state.specs.set(`prop:${need.key}`, requested);
        if (item) await put(path, need, item.spriteAssetId);
      }
    }
    this.pictureAsks = FEW_ASKS;
    state.available = new Set(state.files.keys());
    // A "missing" entry of an item a later pass had after all is dropped where the item is stored (put, KI-906).
    return state;
  }

  /**
   * KI-969: the items whose check gave no usable answer are asked for once more when the rest of the cast has been
   * drawn, before a place counts as lost and before the cast review: the picture is there, so only its check is made.
   * A person's poses are asked for with them: drawn again for what that check says, they are drawn with new poses.
   */
  private async checkUnanswered(lib: CastLibrary, scenes: readonly PlannedScene[], cast: CastState): Promise<void> {
    if (!cast.unanswered.size) return;
    const unanswered = new Set(cast.unanswered);
    const again = (path: string): boolean => {
      const need = needOfPath(path);
      if (unanswered.has(path) || need?.kind !== 'pose') return unanswered.has(path);
      const lost = cast.missing.some((m) => m.kind === 'pose' && m.key === need.key);
      return !lost && unanswered.has(spritePath.base(need.key.split('/')[0]!));
    };
    const line = `Drawing the cast: the check of ${unanswered.size} picture(s) gave no usable answer; made once more`;
    await this.ctx.progress(line, { step: 'cast', unanswered: [...unanswered] });
    for (const path of [...cast.files.keys()]) if (again(path)) cast.files.delete(path);
    await this.ensureCast(lib, scenes, cast, { has: again });
    // Once more, never a third time.
    cast.unanswered.clear();
  }

  // ── The contact-sheet review ─────────────────────────────────────────────

  private async review(
    lib: CastLibrary,
    cast: CastState,
    scenes: readonly PlannedScene[],
    period: string,
    subjects: readonly SubjectInput[],
  ): Promise<CastReviewReport> {
    const { ctx, cfg } = this;
    const empty = (note: string): CastReviewReport => ({ ran: false, sheetAssetId: null, consistent: null, distinguishable: null, periodAppropriate: null, flagged: [], notes: [note] });
    const Saved = z.object({ report: z.unknown(), fronts: z.array(z.object({ path: z.string(), key: z.string(), front: z.enum(['left', 'right', 'none']) })).optional() });
    // An aircraft with a front (KI-802): the review says which way its drawing faces.
    const faces = (path: string) => FLYING_KINDS.get(this.places.vehicles.get(path) ?? '')?.faces === true;
    const saved = await this.steps.step('review', Saved, async () => {
      if (ctx.providers.ai.info.mock) return { report: empty('not run: the AI provider is MOCK (no vision)') };
      // The items the video shows (sets and sprites), one tile each. On the cut-out cartoon without a guide its props are
      // on a PROPS SHEET of their own, each checked against its name (PILOT-FIX-5a): on the one sheet of at most 30 tiles
      // they came after every set and character, and none was ever seen.
      const propsApart = cartoonWithoutGuide(visualPolicy(this.guideContent!.profile));
      const drawn = [...cast.files].flatMap(([path, key]) => {
        const need = needOfPath(path);
        return need ? [{ kind: need.kind, key: need.key, path, file: key }] : [];
      });
      const stands = await this.standing(drawn);
      const tiles = reviewTiles(drawn, { propsApart, scenesOf: (who) => cast.shots.get(who)?.size ?? 0, stands: (t) => stands.has(t.path) });
      const read = async (of: readonly (typeof drawn)[number][]): Promise<(SheetItem & { path: string })[]> => {
        const out: (SheetItem & { path: string })[] = [];
        for (const { file, ...t } of of) out.push({ ...t, bytes: await this.storage.get(file) });
        return out;
      };
      const items = await read(tiles.items);
      const props = await read(tiles.props);
      if (!items.length && !props.length) return { report: empty('nothing to review: the video uses no cast pictures') };
      const named: ReviewProp[] = [];
      for (const p of props) {
        const spec = cast.specs.get(`prop:${p.key}`) ?? (await this.specFromRow(lib, 'prop', p.key));
        const s = spec?.kind === 'prop' ? spec.spec : null;
        const asked = noteDrawn(await this.propRecord(lib, p.key));
        named.push({ ...propReviewed(p.key, s, asked), ...(faces(p.path) ? { flies: true } : {}) });
      }
      // The drawings the review sees (their storage keys): what it says of one holds for that drawing only.
      const seenAs = new Map(props.map((p) => [p.path, cast.files.get(p.path)]));
      const sheet = items.length ? await contactSheet(items) : null;
      const propsSheet = props.length ? await contactSheet(props, items.length + 1) : null;
      const anchor = this.anchors.character;
      const system = castReviewSystemPrompt(this.guideContent!);
      const onePerson = this.newStory ? samePersonDrawn(this.castPlan?.characters ?? [], subjects) : [];
      const content = castReviewPrompt({
        period,
        items,
        anchored: !!anchor,
        ...(named.length ? { props: named } : {}),
        ...(onePerson.length ? { onePerson } : {}),
      });
      const pictures = (anchor ? 1 : 0) + (sheet ? 1 : 0) + (propsSheet ? 1 : 0);
      const chars = system.length + content.length + 4000;
      if (!(await this.fitsVision(pictures, chars, 'judge'))) return { report: empty("not run: the review call would pass the render's ceiling less what it keeps for its fixes") };
      const keep = async (png: Uint8Array, role: string, of: readonly SheetItem[]): Promise<string> => {
        const id = randomUUID();
        const storageKey = buildAssetKey({ projectId: ctx.project.id, kind: 'IMAGE', assetId: id, ext: 'png' });
        await this.storage.put(storageKey, png, { contentType: 'image/png', metadata: { render: this.input.renderId, role } });
        await ctx.db.mediaAsset.create({ data: { id, projectId: ctx.project.id, languageVersionId: ctx.job.languageVersionId, kind: 'IMAGE', storageKey, mimeType: 'image/png', sizeBytes: BigInt(png.byteLength), checksumSha256: createHash('sha256').update(png).digest('hex'), provider: 'contact-sheet', isMock: false, metadata: { renderId: this.input.renderId, role, items: of.map((i) => `${i.kind}:${i.key}`) } as Prisma.InputJsonValue } });
        return id;
      };
      const contactAsset = sheet ? await keep(sheet, 'cast-contact-sheet', items) : null;
      const propsAsset = propsSheet ? await keep(propsSheet, 'cast-props-sheet', props) : null;
      // The report's sheet is the contact sheet (the props sheet where there is none); a props sheet beside it is named in its notes.
      const sheetAsset = contactAsset ?? propsAsset;
      const unseen = leftOutNote(tiles.leftOut);
      const sheetNotes = [...(contactAsset && propsAsset ? [`the props were reviewed against their names on a sheet of their own (media asset ${propsAsset})`] : []), ...(unseen ? [unseen] : [])];
      let out: CastReviewOutput;
      try {
        const ask = (correction: string | null, attempt: 1 | 2) => ctx.callProvider(
          'ai',
          'generateObject',
          () =>
            ctx.providers.ai.generateObject({
              task: CAST_REVIEW_TASK,
              schema: CastReviewOutput,
              schemaName: 'CastReview',
              system,
              messages: [
                {
                  role: 'user',
                  content: correction ? `${content}\n\n${correction}` : content,
                  images: [
                    ...(anchor ? [{ mimeType: 'image/png' as const, data: anchor.bytes, label: 'STYLE ANCHOR' }] : []),
                    ...(sheet ? [{ mimeType: 'image/png' as const, data: sheet, label: 'CONTACT SHEET' }] : []),
                    ...(propsSheet ? [{ mimeType: 'image/png' as const, data: propsSheet, label: 'PROPS SHEET' }] : []),
                  ],
                },
              ],
              effort: 'low',
              maxTokens: 6000,
              ...(cfg.qaModel ? { model: cfg.qaModel } : {}),
              signal: ctx.signal,
            }),
          { request: { task: CAST_REVIEW_TASK, items: items.length + props.length, ...(attempt > 1 ? { attempt } : {}) }, summarize: (x) => x.object },
        );
        out = (await this.askTwice(ask, this.visionAsk(pictures, chars, 'judge'))).object;
      } catch (err) {
        // A stop of the job (a deploy), an AI account with no credit left or a refused key, or a service still not
        // answering after all the waiting (KI-969) is not a review that failed.
        ctx.signal.throwIfAborted();
        if (stopsTheJob(err, ctx.providers)) throw err;
        if (err instanceof ProviderError && !isPassing(err)) return { report: { ...empty(`the review call failed (${err.message})`), sheetAssetId: sheetAsset } };
        throw err;
      }
      // Flagged items redrawn once with the review's note (then re-checked by the asset QA). The props sheet's numbers go
      // on from the contact sheet's last.
      const sheeted = [...items, ...props];
      const flagged: CastReviewReport['flagged'] = [];
      for (const f of out.flagged) {
        const it = sheeted[f.item - 1];
        if (!it || flagged.some((x) => x.key === it.key && x.kind === it.kind)) continue;
        if (stands.has(it.path)) {
          flagged.push({ kind: it.kind, key: it.key, issue: f.issue, regenerated: false, fixed: false, kept: true });
          continue;
        }
        const fixed = await this.redraw(lib, cast, it.kind, it.key, f.issue);
        flagged.push({ kind: it.kind, key: it.key, issue: f.issue, regenerated: fixed !== null, fixed: fixed === true });
      }
      const left = flagged.filter((f) => f.kept);
      if (left.length) await ctx.progress(`Cast review: ${left.length} flagged drawing(s) left as they are, because a finished video of this story shows them: ${left.map((f) => `${f.kind} ${f.key} (${f.issue})`).join('; ')}`, { step: 'review', kept: left.map((f) => `${f.kind}:${f.key}`) });
      const report: CastReviewReport = { ran: true, sheetAssetId: sheetAsset, consistent: out.consistent, distinguishable: out.distinguishable, periodAppropriate: out.periodAppropriate, flagged, notes: [...out.notes, ...sheetNotes], ...(tiles.leftOut.length ? { leftOut: tiles.leftOut.length } : {}) };
      const fronts = (out.fronts ?? []).flatMap((f) => {
        const it = sheeted[f.item - 1];
        const key = it ? seenAs.get(it.path) : undefined;
        return it && key && faces(it.path) ? [{ path: it.path, key, front: f.front }] : [];
      });
      return { report, ...(fronts.length ? { fronts } : {}) };
    });
    void scenes;
    this.reviewFronts = new Map((saved.fronts ?? []).map((f) => [f.path, { from: f.key, front: f.front }]));
    const report = saved.report as CastReviewReport;
    // On a resumed job the redraws already happened: the files map is refreshed from the library.
    if (report.flagged.some((f) => f.fixed)) await this.refreshFiles(lib, cast);
    return report;
  }

  /**
   * KI-966: each drawing of this render that its owner asked for again is drawn once more, as the review's own redraws
   * are: one that fails its check leaves the drawing as it was. The library tells it the note and writes what came of it
   * with the picture (cast/asked.ts), so one drawn already in this render for another reason (the channel's new image
   * model, a failed check) is not drawn twice. One that could not be tried (the ceiling, the image provider) stays asked
   * for; where the drawing service is only not answering, the job's next try draws it, while it has one (KI-969: the
   * whole video was made with the old drawing). Nothing is saved as a step: the request is on the drawing until it has
   * been tried, so a render that stopped goes on with those still owed. The drawings looked at are returned, for what
   * the report says of them (askedFor). A sample takes up no request: its price has none (sampleRenderInputs), and the
   * next video draws them.
   */
  private async drawAsked(lib: CastLibrary, cast: CastState): Promise<AskedDrawing[]> {
    const { ctx } = this;
    if (isSample(this.input)) return [];
    const drawn = [...cast.files.keys()].flatMap((p) => needOfPath(p) ?? []);
    const { owed } = await askedAmong(ctx.db, lib.channelId, drawn, this.input.renderId);
    if (!owed.length) return drawn;
    // A place before the picture of it as the story left it, which is painted from it.
    const depth = (d: AskedDrawing) => (d.kind === 'set' && this.after ? afterDepthOf(d.key, this.after.after) : 0);
    const waiting: string[] = [];
    for (const d of [...owed].sort((a, b) => depth(a) - depth(b))) {
      if (!(await askedNow(ctx.db, lib.channelId, d))) continue; // Drawn again with its person, or its place, just now.
      await this.redraw(lib, cast, d.kind, d.key, null, true);
      if (await askedNow(ctx.db, lib.channelId, d)) waiting.push(d.key);
    }
    const { done } = await askedAmong(ctx.db, lib.channelId, drawn, this.input.renderId);
    if (done.some((x) => x.drawn)) await this.refreshFiles(lib, cast);
    const said = [
      ...(done.length ? [done.map((x) => `${x.key} ${x.drawn ? 'drawn again' : x.refused ? 'kept (the image provider refused the note)' : 'kept (the new one failed its check)'}`).join(', ')] : []),
      ...(waiting.length ? [`not tried, still asked for: ${waiting.join(', ')}`] : []),
    ];
    await ctx.progress(`Drawings asked for again: ${said.join('; ')}`, { step: 'cast', asked: done.length, waiting: waiting.length });
    return drawn;
  }

  /** What came of the requests this render saw to, read after the cast review, which may have drawn one of them again. */
  private async askedFor(lib: CastLibrary, drawn: readonly AskedDrawing[]): Promise<NonNullable<CastReviewReport['asked']>> {
    const { done } = await askedAmong(this.ctx.db, lib.channelId, drawn, this.input.renderId);
    return done.map(({ kind, key, note, drawn, refused }) => ({ kind, key, note, drawn, ...(refused ? { refused } : {}) }));
  }

  /**
   * The drawings of this render that stand (KI-965, drawingStands): the public-dir paths of those that one of the story's
   * last finished videos shows as they are. The specs are read one at a time: each names every picture of its scenes.
   */
  private async standing(drawn: readonly { kind: SheetItem['kind']; key: string; path: string; file: string }[]): Promise<Set<string>> {
    const { ctx } = this;
    const rows = await ctx.db.animationRender.findMany({ where: { projectId: ctx.project.id, status: 'SUCCEEDED', id: { not: this.input.renderId } }, orderBy: { finishedAt: 'desc' }, take: 3, select: { id: true } });
    if (!rows.length || !drawn.length) return new Set();
    const finished: { finishedAt: Date | null; shown: Set<string>; report: unknown }[] = [];
    for (const { id } of rows) {
      const r = await ctx.db.animationRender.findUnique({ where: { id }, select: { finishedAt: true, spec: true, report: true } });
      if (r) finished.push({ finishedAt: r.finishedAt, shown: itemsShown(r.spec), report: r.report });
    }
    const made = new Map((await ctx.db.mediaAsset.findMany({ where: { storageKey: { in: drawn.map((d) => d.file) } }, select: { storageKey: true, createdAt: true } })).map((a) => [a.storageKey, a.createdAt]));
    return new Set(drawn.filter((d) => drawingStands({ kind: d.kind, key: d.key, madeAt: made.get(d.file) ?? null }, finished)).map((d) => d.path));
  }

  /**
   * One forced redraw of an item, told the review's `issue` (null: only what its owner says of it, which the library tells
   * every picture): true fixed (passed QA), false kept as it was, null not attempted. `asked`: its owner asked for it,
   * or its place was drawn again just now, so while the job has a try left the new drawing is worth ending this one for
   * (KI-969).
   */
  private async redraw(lib: CastLibrary, cast: CastState, kind: SheetItem['kind'], key: string, issue: string | null, asked = false): Promise<boolean | null> {
    const { ctx } = this;
    const notes = issue === null ? [] : [issue];
    // KI-969: a service still down after all the waiting ends this try of the render where going on would lose
    // something: the new drawing is in the library, and what was drawn from the old one is still owed from it; or a
    // drawing was painted and paid for and its check could not be made, as that of every redraw after it could not.
    let ends = asked && this.triesLeft();
    // Such a drawing is waited for with all the time there is; any other only for a while, the one it has being good.
    // One that came each time and could not be used ends no try: it would be paid for again in each (ServiceWait.left).
    const before = this.pictureAsks;
    const whole = { ...FEW_ASKS, unanswered: Infinity };
    if (ends) this.pictureAsks = whole;
    const ending = (err: unknown): boolean => isPassing(err) && !this.wait.left(err);
    const checkedBy = (r: Ensured<unknown>) => {
      if (!isPassing(r.noAnswer)) return;
      ends = true;
      throw r.noAnswer;
    };
    // Whether the new drawing took the old one's place in the library: work done, as every drawing kept there is
    // (KI-970, giveTryBack). One thrown away because its check gave no answer is not: `created` is false for it.
    const kept = (r: Ensured<{ status: string }>): boolean => {
      const stands = r.created && r.item.status === 'APPROVED';
      if (stands) partSaved();
      return stands;
    };
    try {
      if (kind === 'pose') {
        const [character, pose] = key.split('/') as [string, string];
        const characterId = cast.characters.get(character);
        if (!characterId) return null;
        const r = await lib.ensurePose(characterId, pose, { force: true, notes });
        if (r.qa) cast.qa.push(castQaOf(kind, key, r.qa));
        checkedBy(r);
        if (r.noAnswer) return null;
        return kept(r);
      }
      const spec = cast.specs.get(`${kind}:${key}`) ?? (await this.specFromRow(lib, kind, key));
      if (!spec) return null;
      // A large prop on the cut-out cartoon without a guide is also told what it is (PILOT-FIX-5a): its picture is painted
      // from its description alone, which may name only a make or a model (a "Bell 206 JetRanger" came out a car).
      const large = spec.kind === 'prop' && cartoonWithoutGuide(visualPolicy(this.guideContent!.profile));
      // The library tells every redraw what its owner said of it (KI-966): none of our words beside theirs (KI-980).
      const theirs = large ? ownersNote(await this.propRecord(lib, key)) : null;
      const told = large ? largePropNote(spec.spec.name, spec.spec.description, theirs) : null;
      // A place as the story left it is painted from its picture before the change (KI-836), as it was made.
      const afterOf = this.after?.after.get(key);
      const painted = kind === 'set' ? [...(this.after?.after ?? [])].filter(([, { of }]) => of === key) : [];
      for (const [after] of painted) await lib.notePlace(after, key);
      const r = spec.kind === 'character' ? await lib.ensureCharacter(spec.spec, { force: true, notes }) : spec.kind === 'prop' ? await lib.ensureProp(spec.spec, { force: true, notes: told ? [...notes, told] : notes }) : spec.kind === 'set' ? await lib.ensureSet(afterOf && !spec.spec.after ? { ...spec.spec, after: afterOf } : spec.spec, { force: true, notes }) : null;
      if (!r) return null;
      if (r.qa) cast.qa.push(castQaOf(kind, key, r.qa));
      checkedBy(r);
      if (r.noAnswer) return null;
      if (kept(r)) {
        ends = true;
        this.pictureAsks = whole;
        if (kind === 'character') {
          // Its poses were retired with the old base: drawn again from the new one.
          for (const path of [...cast.files.keys()]) {
            const n = needOfPath(path);
            if (n?.kind !== 'pose' || !n.key.startsWith(`${key}/`)) continue;
            const pose = await lib.ensurePose(r.item.id, n.key.split('/')[1]!).catch((err: unknown) => {
              ctx.signal.throwIfAborted();
              if (stopsTheJob(err, ctx.providers) || ending(err)) throw err;
              if (storageFailed(err, this.storage)) throw err;
              return null;
            });
            if (pose) checkedBy(pose);
            if (pose?.created) partSaved();
            const shown = !!pose && pose.item.status !== 'REJECTED' && !unjudgedWithoutReference(pose.item);
            if (!shown) cast.files.delete(path);
          }
        }
        if (kind === 'set') {
          // The picture of the place as the story left it was painted from the old one: painted again from this one, or
          // the change would show another room. One that fails its check stays as it was. One the drawing service does
          // not answer for is owed to the next try, or render, that shows it (CastLibrary.owesPlace, KI-969).
          for (const [after] of painted) {
            if (cast.files.has(spritePath.set(after))) await this.redraw(lib, cast, 'set', after, null, true);
          }
        }
        return true;
      }
      return false;
    } catch (err) {
      ctx.signal.throwIfAborted();
      if (stopsTheJob(err, ctx.providers)) throw accountStopOf(err, ctx.providers);
      if (storageFailed(err, this.storage)) throw err;
      // A drawing no new one could be made for stays as it was; what is worse than that ends the try (`ends`).
      if (ends && ending(err)) throw err;
      if (err instanceof CastBudgetError || err instanceof CastRejectedError || err instanceof CastPresenterError || err instanceof CastUnpricedError || err instanceof ProviderError) return null;
      throw err;
    } finally {
      this.pictureAsks = before;
    }
  }

  /** A prop's own record in the library, where what its owner said of it is (KI-966). */
  private async propRecord(lib: CastLibrary, key: string): Promise<unknown> {
    const where = { channelId_key: { channelId: lib.channelId, key } };
    return (await this.ctx.db.castProp.findUnique({ where, select: { qa: true } }))?.qa ?? null;
  }

  private async specFromRow(lib: CastLibrary, kind: SheetItem['kind'], key: string): Promise<CastNeed | null> {
    const db = this.ctx.db;
    const where = { channelId_key: { channelId: lib.channelId, key } };
    if (kind === 'character') {
      const c = await db.castCharacter.findUnique({ where });
      if (!c) return null;
      return { kind: 'character', key, spec: { key, name: c.name, description: c.description, role: c.role, basis: c.basis, costume: c.costume ?? (this.guideContent && !visualPolicy(this.guideContent.profile).periodCostume ? 'plain everyday clothes of their time and place' : 'plain period clothes'), features: c.features ?? 'an ordinary face', ...(c.genericFigure ? { genericFigure: c.genericFigure } : {}) } };
    }
    if (kind === 'prop') {
      const p = await db.castProp.findUnique({ where });
      return p ? { kind: 'prop', key, spec: { key, name: p.name, description: p.description } } : null;
    }
    if (kind === 'set') {
      const x = await db.castSet.findUnique({ where });
      return x ? setNeedOfRow(x, this.castPlan) : null;
    }
    return null;
  }

  /** A person's drawing kept as checked for a sex (SEX-1, KI-842): `seen` by the re-check, `redrawn` for it, or `kept` (no redraw passed). */
  private async sexChecked(lib: CastLibrary, key: string, sex: 'man' | 'woman', by: 'seen' | 'redrawn' | 'kept'): Promise<void> {
    const db = this.ctx.db;
    const row = await db.castCharacter.findUnique({ where: { channelId_key: { channelId: lib.channelId, key } }, select: { id: true, qa: true } });
    if (row) await db.castCharacter.update({ where: { id: row.id }, data: { qa: withSexChecked(row.qa, sex, by, new Date().toISOString()) as Prisma.InputJsonValue } });
  }

  /**
   * FIX-AT-SOURCE (SW-049): the approved people of `wanted` checked again under the current re-check (CastLibrary.recheck)
   * before any scene uses them: the base drawings first, then the poses of every base that passed (a base that failed
   * is drawn again, and its poses with it). Where the channel's figures get no figure checks, nothing.
   */
  private async recheckPeople(lib: CastLibrary, wanted: readonly { need: { kind: CastNeed['kind']; key: string } }[], state: CastState): Promise<void> {
    if (!this.guideContent || !checksFigures(this.guideContent, 'character')) return;
    // What this render checked already (here, or told what the look judge saw: fixDrawings) is not checked again.
    const fresh = (kind: 'character' | 'pose') => [...new Set(wanted.filter((w) => w.need.kind === kind && !state.rechecked.has(`${kind}:${w.need.key}`)).map((w) => w.need.key))];
    const bases = fresh('character');
    const poses = fresh('pose');
    if (!bases.length && !poses.length) return;
    // Each reused person's base drawing is also asked whether it shows the man or the woman the plan's words make them
    // (SEX-1, KI-842), once for each drawing: what was never checked for it.
    const plan = this.castPlan?.characters ?? [];
    const rows = bases.length && plan.length ? await this.ctx.db.castCharacter.findMany({ where: { channelId: lib.channelId, key: { in: bases }, status: 'APPROVED' }, select: { key: true, name: true, description: true, costume: true, features: true, genericFigure: true, qa: true } }) : [];
    const wants = sexClaims(plan, rows);
    const claims = new Map([...wants].map(([key, sex]) => [key, [sexClaimOf(sex)]] as const));
    const first = await lib.recheck(bases.map((key) => ({ kind: 'character' as const, key })), claims.size ? { claims } : {});
    tallyRecheck(state, first, wants);
    // The claim did not hold: the drawing is kept as checked for that sex. One it held for is marked, drawn again below.
    for (const o of first.outcomes) {
      const sex = wants.get(o.key);
      if (sex && o.status === 'passed') await this.sexChecked(lib, o.key, sex, 'seen');
    }
    const redrawnBases = new Set(first.outcomes.filter((o) => o.status === 'failed').map((o) => o.key));
    tallyRecheck(state, await lib.recheck(poses.filter((k) => !redrawnBases.has(k.split('/')[0]!)).map((key) => ({ kind: 'pose' as const, key }))));
  }

  /**
   * FIX-AT-SOURCE (SW-049): the drawing defects the look judge saw on screen, drawn again in this render, before its
   * video. A person's picture (a character or a pose) is first checked on its own, told what was seen
   * (CastLibrary.recheck with claims): a defect the drawing does not have was how the scene was staged, and nothing is
   * drawn; one it has (or one the check could not look at) is marked. Where the service gave no answer, even after all
   * the waiting, nobody is: this try of the render ends and the next asks it again, and the last goes on with the
   * drawings it has (KI-969). A prop is marked as seen. Everything marked is then drawn again through the library: its
   * pictures taken out of the render's files (a base takes its poses with it) and asked for again (ensureCast), so the
   * files point at the new pictures. Returns the public-dir paths taken out (the scenes that show them are looked at
   * again) and a note for each defect.
   */
  private async fixDrawings(step: 'redraw.1' | 'redraw.2', defects: readonly LookCastDefect[], lib: CastLibrary, cast: CastState, built: Built): Promise<{ paths: string[]; notes: string[] }> {
    if (!defects.length) return { paths: [], notes: [] };
    const Saved = z.object({ paths: z.array(z.string()), notes: z.array(z.string()) });
    return this.steps.step(step, Saved, async () => {
      const id = (d: { kind: string; key: string }) => `${d.kind}:${d.key}`;
      const people = defects.filter((d): d is LookCastDefect & { kind: 'character' | 'pose' } => d.kind !== 'prop');
      const claims = new Map<string, string[]>();
      for (const d of people) claims.set(d.key, [...new Set([...(claims.get(d.key) ?? []), d.defect])]);
      const items = [...new Map(people.map((d) => [id(d), { kind: d.kind, key: d.key }])).values()];
      const checked: RecheckResult = items.length ? await lib.recheck(items, { claims }) : { outcomes: [], costUsd: 0 };
      tallyRecheck(cast, checked);
      // KI-969: an outage is no defect seen. Marked for one, a person was drawn again, the new picture could not be
      // checked either and took the approved one's place unchecked, and every pose was drawn and paid for again.
      if (checked.noAnswer && this.triesLeft()) throw checked.noAnswer;
      const outcome = new Map<string, DefectOutcome>();
      const marked = new Set<string>();
      for (const o of checked.outcomes) {
        if (o.status === 'failed') marked.add(id(o));
        else if (o.status === 'passed') outcome.set(id(o), 'notInDrawing');
        else if (o.status === 'unchecked' && checked.noAnswer) outcome.set(id(o), 'notChecked');
      }
      // A prop, and a person the check could not look at (the ceiling, a refused call, answers that never matched their
      // schema, a channel without figure checks): marked as seen.
      for (const d of defects) {
        if (marked.has(id(d)) || outcome.has(id(d))) continue;
        if (await lib.markDefect(d, defects.filter((x) => id(x) === id(d)).map((x) => x.defect))) marked.add(id(d));
        else outcome.set(id(d), 'notLibrary');
      }
      const out = new Set<string>();
      const before = new Map<string, string>();
      for (const [path, key] of cast.files) {
        const n = needOfPath(path);
        if (!n || n.kind === 'set') continue;
        const base = n.kind === 'pose' ? n.key.split('/')[0]! : null;
        if (marked.has(id(n)) || (base !== null && marked.has(`character:${base}`))) {
          out.add(path);
          before.set(path, key);
        }
      }
      for (const m of marked) if (m.startsWith('character:')) cast.characters.delete(m.slice('character:'.length));
      for (const path of out) cast.files.delete(path);
      if (out.size) await this.ensureCast(lib, built.planned, cast, out);
      await this.checkUnanswered(lib, built.planned, cast);
      const pathOf = (d: LookCastDefect) => (d.kind === 'prop' ? spritePath.prop(d.key) : d.kind === 'character' ? spritePath.base(d.key) : spritePath.pose(...(d.key.split('/') as [string, string])));
      for (const d of defects) {
        if (outcome.has(id(d)) || !marked.has(id(d))) continue;
        const path = pathOf(d);
        const now = cast.files.get(path);
        outcome.set(id(d), now && now !== before.get(path) ? 'redrawn' : d.kind === 'prop' && now ? 'keptProp' : 'leftOut');
      }
      return { paths: [...out], notes: defects.map((d) => castDefectNote(d, outcome.get(id(d)) ?? 'leftOut')) };
    });
  }

  /** The files map pointed at the library's current (approved) assets. */
  private async refreshFiles(lib: CastLibrary, cast: CastState): Promise<void> {
    const db = this.ctx.db;
    const real = !this.ctx.providers.image.info.mock;
    let path = '';
    const keyOf = async (id: string) => {
      const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id }, select: { storageKey: true, isMock: true, width: true, height: true } });
      noteAspect(cast.aspects, path, asset);
      // A redraw by a real provider replaces a placeholder an earlier mock run left (never blank).
      if (real && asset.isMock) cast.mockPictures.add(path);
      else cast.mockPictures.delete(path);
      return asset.storageKey;
    };
    for (path of [...cast.files.keys()]) {
      const n = needOfPath(path);
      if (!n) continue;
      const where = { channelId_key: { channelId: lib.channelId, key: n.kind === 'pose' ? n.key.split('/')[0]! : n.key } };
      if (n.kind === 'set') {
        const x = await db.castSet.findUnique({ where });
        if (x?.status === 'APPROVED') cast.files.set(path, await keyOf(x.imageAssetId));
      } else if (n.kind === 'character') {
        const x = await db.castCharacter.findUnique({ where });
        if (x?.status === 'APPROVED') cast.files.set(path, await keyOf(x.baseAssetId));
      } else if (n.kind === 'prop') {
        const x = await db.castProp.findUnique({ where });
        if (x?.status === 'APPROVED') cast.files.set(path, await keyOf(x.spriteAssetId));
      } else {
        const c = await db.castCharacter.findUnique({ where });
        const x = c ? await db.castPose.findUnique({ where: { characterId_poseKey: { characterId: c.id, poseKey: n.key.split('/')[1]! } } }) : null;
        if (x?.status === 'APPROVED') cast.files.set(path, await keyOf(x.spriteAssetId));
        else cast.files.delete(path);
      }
    }
    cast.available = new Set(cast.files.keys());
  }

  private guideContent: RenderInputs['guide']['content'] | null = null;

  // ── The look judge ───────────────────────────────────────────────────────

  /**
   * Scores of the stage and mapped scenes (only `only`, when given) from stills drawn from the spec before any video
   * (stillFrames, FIX-AT-SOURCE); null when the judge could not run. A drawing defect the judge sees in a cast picture on
   * screen (never History & Economics' judge, which is asked what it always was) is returned, for fixDrawings to check
   * and draw again before the video is rendered.
   */
  private async judge(step: 'look.1' | 'look.2', built: Built, pub: string, inputs: RenderInputs, dir: string, only?: ReadonlySet<string>): Promise<{ scores: LookSceneScore[]; notes: string[]; defects: LookCastDefect[]; asked: LookAsked[] } | null> {
    const { ctx, cfg } = this;
    const threshold = lookThresholdOf(inputs.guide.content, cfg.lookThreshold);
    const Saved = z.object({ scores: z.array(z.unknown()), notes: z.array(z.string()), defects: z.array(z.unknown()), ran: z.boolean() });
    // KI-908: the scenes this look asks the judge about, whatever comes back: one whose batch could not be judged (the
    // ceiling, the provider) or that the judge gave no score only became a note, and the review read as complete.
    const asking = built.assembled.spec.scenes.filter((x) => x.id !== 'title' && (!only || only.has(x.id)));
    const saved = await this.steps.step(step, Saved, async () => {
      if (ctx.providers.ai.info.mock) return { scores: [], notes: [], defects: [], ran: false };
      const shots = new Map(inputs.shots.map((x) => [x.key, x]));
      const scenes: LookScene[] = asking.map((x) => ({ id: x.id, shotKey: x.shotKey ?? null, startMs: x.startMs, endMs: x.endMs, ...this.judgedOn(x.shotKey ? shots.get(x.shotKey) : undefined, inputs), light: gradedLight(x, x.shotKey ? shots.get(x.shotKey) : undefined), cast: sceneCast(inputs.guide.content, x) }));
      if (!scenes.length) return { scores: [], notes: [], defects: [], ran: false };
      const frames = await stillFrames(built.assembled.spec, scenes, join(dir, `frames-${step}`), { publicDir: pub, ...(cfg.browserExecutable ? { browserExecutable: cfg.browserExecutable } : {}), signal: ctx.signal });
      const anchor = this.anchors.character ? await forVision(this.anchors.character.bytes) : null;
      const system = lookSystemPrompt(inputs.guide.content, !!anchor, this.newStory);
      const promptVersion = lookPromptVersion(inputs.guide.content, this.newStory);
      const scores: LookSceneScore[] = [];
      const notes: string[] = [];
      const defects: LookCastDefect[] = [];
      const ids = (batch: readonly LookScene[]) => batch.map((b) => b.id).join(', ');
      // What the job's try before this one left when the service went down: the answers it had, by what was asked. The
      // same question about the same pictures is not asked, or paid for, again.
      const part = `${step}.part`;
      const answers = this.steps.left(part, z.record(z.string(), lookJudgeSchema(inputs.guide.content))) ?? {};
      const list = batches(scenes).map((batch) => {
        const content = lookPrompt(batch, this.castPlan?.unseen ?? []);
        const images = lookImages(batch, frames, anchor);
        const pictures = images.map((x) => createHash('sha256').update(x.data).digest('hex'));
        return { batch, content, images, id: sha([system, content, pictures]) };
      });
      // KI-969: a batch the service did not answer for is waited for, and one that failed is asked about once more
      // after the rest: its scenes were left unjudged for good.
      const ask = async (
        { batch, content, images }: (typeof list)[number],
        before: ProviderError | null,
      ): Promise<BatchAsked<{ scenes: LookJudgeAnswer[] }>> => {
        const said = before && isSchemaMismatch(before) ? `${content}\n\n${answerAgain(before.message)}` : content;
        const chars = system.length + said.length;
        if (!(await this.fitsVision(images.length, chars, 'judge'))) {
          return { notAsked: `${ids(batch)}: not judged (the call would pass the render's ceiling less what it keeps for its fixes)` };
        }
        const call = () =>
          ctx.callProvider(
            'ai',
            'generateObject',
            () =>
              ctx.providers.ai.generateObject({
                task: LOOK_TASK,
                schema: lookJudgeSchema(inputs.guide.content),
                schemaName: 'LookJudge',
                system,
                cacheSystemPrompt: true,
                messages: [{ role: 'user', content: said, images }],
                effort: 'low',
                maxTokens: 6000,
                ...(cfg.qaModel ? { model: cfg.qaModel } : {}),
                signal: ctx.signal,
              }),
            { request: { task: LOOK_TASK, scenes: batch.map((b) => b.id), images: images.length, promptVersion, ...(before ? { attempt: 2 } : {}) }, summarize: (x) => x.object },
          );
        try {
          return { answer: (await this.wait.outlast(call, this.visionAsk(images.length, chars, 'judge'))).object };
        } catch (err) {
          // A stop of the job (a deploy), or an AI account with no credit left or a refused key, is not a scene the judge
          // could not score.
          ctx.signal.throwIfAborted();
          if (stopsTheJob(err, ctx.providers)) throw err;
          if (!(err instanceof ProviderError)) throw err;
          return { failed: err };
        }
      };
      const { got, down } = await askBatches(list, ask, (x) => answers[x.id]);
      // Never thrown for a batch that failed by itself: its scenes are said as not judged. Where the service is down,
      // the job's next try asks about the batches it did not judge, and only those; its last goes on without them.
      if (down && this.triesLeft()) {
        const judged = list.flatMap(({ id }, i) => ('answer' in got[i]! ? [[id, got[i].answer] as const] : []));
        if (judged.length) await this.steps.leave(part, Object.fromEntries(judged));
        throw down;
      }
      for (const [i, { batch }] of list.entries()) {
        const g = got[i]!;
        if (!('answer' in g)) {
          notes.push('notAsked' in g ? g.notAsked : `${ids(batch)}: not judged (${g.failed.message})`);
          continue;
        }
        for (const sc of batch) {
          const answer = g.answer.scenes.find((a) => a.id === sc.id);
          const score = scoreOf(sc, answer, threshold);
          if (score) scores.push(score);
          else notes.push(`${sc.id}: the judge gave no score`);
          // A drawing defect of a cast picture is nothing a re-staging fixes: it is checked and drawn again (fixDrawings).
          const seen = castDefectsOf(sc, answer);
          notes.push(...seen.notes);
          defects.push(...seen.defects);
        }
      }
      return { scores, notes, defects, ran: scores.length > 0 };
    });
    if (!saved.ran) return null;
    const asked: LookAsked[] = asking.map((x) => ({ id: x.id, shotKey: x.shotKey ?? null }));
    const left = unjudgedScenes([{ asked, scores: saved.scores as LookSceneScore[] }]).length;
    await ctx.progress(`Look review${step === 'look.2' ? ' (after re-staging)' : ''}: ${saved.scores.length} scene(s) scored: ${lookTiersCount(saved.scores as LookSceneScore[], threshold)}${left ? `; ${left} of the ${asked.length} scene(s) asked were not judged` : ''}`, { step, scores: saved.scores, ...(left ? { unjudged: left } : {}) });
    return { scores: saved.scores as LookSceneScore[], notes: saved.notes, defects: saved.defects as LookCastDefect[], asked };
  }

  /** What the look judge is told a scene should show: its brief; a new story's, with what must be shown apart (KI-982). */
  private judgedOn(shot: ShotInput | undefined, inputs: RenderInputs): Pick<LookScene, 'brief' | 'must' | 'heard'> {
    const apart = heardAndShown(inputs.guide.content, shot, inputs.words, this.newStory);
    return { brief: briefOf(shot, !apart.must), ...apart };
  }

  /** One re-staging round for the scenes under the bar: a choreography call with their issues as fixes, their cast, the spec again. */
  private async restage(failing: readonly (Pick<LookSceneScore, 'shotKey' | 'issues'> & { score?: number })[], inputs: RenderInputs, title: string, plan: CastPlan, lib: CastLibrary, cast: CastState, built: Built, maxHold: number, step: 'restage' | 'precheck' | 'precheck2' | 'ownset' = 'restage', worse?: (next: Built) => ReadonlySet<string>): Promise<{ built: Built; shots: string[] } | null> {
    const shots = inputs.shots.filter((x) => failing.some((f) => f.shotKey === x.key));
    if (!shots.length) return null;
    const reasons = new Map(failing.map((f) => [f.shotKey!, f.issues.length ? [...f.issues] : [`scored ${f.score ?? '?'}/10: stage it more clearly`]]));
    // A new story's shot keeps the notes it was staged by before (KI-982).
    const fixes = this.withEarlier(inputs, reasons);
    // In runs of at most CHOREOGRAPHY_SHOTS_PER_CALL shots (one call for all of them was cut off at the output budget).
    // KI-907 (review): a saved run's answer is read for every shot of the round, whichever run it now falls in.
    const round = restageRound<SceneOutput>(shots.map((x) => x.key));
    const runs: { section: string; shots: typeof shots; fixes: typeof fixes; step: string }[] = [];
    for (let i = 0; i < shots.length; i += CHOREOGRAPHY_SHOTS_PER_CALL) {
      const name = runStep(step, i / CHOREOGRAPHY_SHOTS_PER_CALL);
      runs.push({ section: name, shots: shots.slice(i, i + CHOREOGRAPHY_SHOTS_PER_CALL), fixes, step: name });
    }
    // The answers as they stood before the round: a shot that keeps the staging it had keeps its answer's pops (for the
    // staging checks) and its sound with it (KI-870), not the answer it was not staged by.
    const priorAnswered = new Map(this.answered);
    const priorSounds = new Map(this.sounds);
    this.showNow(inputs, shots.map((x) => x.key), plan, priorAnswered, built.planned);
    const restore = (kept: readonly string[]) => {
      for (const sh of shots) {
        if (kept.includes(sh.key)) continue;
        const a = priorAnswered.get(sh.key);
        if (a) this.answered.set(sh.key, a);
        else this.answered.delete(sh.key);
        const snd = priorSounds.get(sh.key);
        if (snd) this.sounds.set(sh.key, snd);
        else this.sounds.delete(sh.key);
      }
    };
    // The round's runs: those an earlier attempt saved are read, the others asked where a job carried on may ask them.
    const answers = await this.roundAnswers(step, runs, round, inputs, title, plan);
    const outputs: ChoreographyOutput[] = [];
    for (const answer of answers) {
      // As the first staging's answers (KI-895): the story's own keys before a place's other picture (without its
      // vehicle, as the story left it) is looked up by one, so a round that names a place by its plain key is staged in
      // the same picture of it as a round that names the story's own.
      const output = this.keyGuard ? ownAnswer(this.keyGuard.keys, answer) : answer;
      if (output) outputs.push(this.after ? inAfterSets(inClearedSets(output, this.twins), this.after) : inClearedSets(output, this.twins));
    }
    if (!outputs.length) return null;
    // The people the render added before (PILOT-FIX-6) are known by key and never counted again; whoever this round
    // adds is counted against what is left.
    const replan = planScenes({ shots, subjects: inputs.subjects, words: inputs.words, guide: inputs.guide.content, cast: inputs.cast, plan, extras: { limit: this.extraLimit, added: this.extras } }, outputs);
    this.extras = replan.extras ?? this.extras;
    this.restagedNotes.push(...replan.notes);
    // Only a shot the round gave a usable answer is staged again (KI-870). One whose run went unanswered (its call would
    // pass the ceiling, or failed) or whose answer could not be staged keeps the staging it had: never the simple staging
    // the plan gives a shot without an answer, nor the pictures that one would buy. Story 1's fifth render left 14 of
    // its 22 runs unanswered at the ceiling: 67 scenes were shown simply staged, and the 76 drawings asked for them
    // could not be had.
    const answered = replan.scenes.filter((y) => y.source !== 'fallback');
    if (!answered.length) {
      restore([]);
      return null;
    }
    await this.ensureCast(lib, answered, cast);
    await this.readSurfaces(lib, cast);
    await this.readPieces(lib, cast);
    await this.readSkies(lib, cast);
    let scenes = built.planned.map((x) => answered.find((y) => y.id === x.id) ?? x);
    let next = this.build(scenes, cast.available, maxHold, inputs, cast.aspects);
    // A re-staged scene whose new drawings could not be had (shown simply staged for want of them) keeps the staging it
    // had too (KI-870); and, never blank, so does one that could not be shown at all (its new set failed the QA).
    const ids = new Set(answered.map((y) => y.id));
    const bad = new Set(next.reports.filter((r) => ids.has(r.id) && r.source === 'fallback').map((r) => r.id));
    if (!this.ctx.providers.image.info.mock) for (const u of this.unshowable(next, cast)) bad.add(u.id);
    // So does one moved from a set it asked for onto a plain colour (its answer named a set the render does not have):
    // it would stand in a nearby scene's set, unseen by the check above (KI-876).
    for (const y of answered) if (lostItsSet(built.planned.find((x) => x.id === y.id), y)) bad.add(y.id);
    // And, where the round asks (JUDGE-1, KI-882), one whose new staging breaks more of the channel's rules than it did.
    if (worse) for (const id of worse(next)) if (ids.has(id)) bad.add(id);
    if (bad.size) {
      scenes = scenes.map((x) => (bad.has(x.id) ? (built.planned.find((y) => y.id === x.id) ?? x) : x));
      next = this.build(scenes, cast.available, maxHold, inputs, cast.aspects);
    }
    const kept = answered.filter((y) => !bad.has(y.id)).map((y) => y.shotKey ?? y.id);
    restore(kept);
    // STAGEKEEP-1 (KI-896, F3): the shots this round was accepted for are settled on its answers.
    this.settleRound(kept, outputs, step);
    return kept.length ? { built: next, shots: kept } : null;
  }
}

/** The ledger's summary of a choreographer answer. */
const choreographySummary = (x: ObjectGenerationResult<ChoreographyOutput>) => ({ scenes: x.object.scenes.length, newCast: Object.values(x.object.newCast).reduce((n, l) => n + l.length, 0) });

/** A failure in its provider's own words, without the tag in front ("[runware] "): the owner reads them (KI-969). */
const ownWords = (message: string): string => message.replace(/^\[[a-z][\w-]*\] /, '');

/**
 * The render stopped because the image provider has no credit left (KI-893): every picture after it would fail too, so
 * it stops rather than going on without them (render 8 of story 1 went on without 19), and says how to carry on. Its
 * saved steps are kept: Retry on the job carries on from where it stopped, the pictures already drawn kept. The
 * sentence names no button and no place: the render's page says once where Retry is (on the render's failed job).
 */
export const creditStop = (err: ProviderError) =>
  new NonRetryableError(
    `The image provider has no credit left, so this render stopped. Everything it has made so far is kept. Add credit to the image provider's account, then retry it: it goes on from where it stopped. The provider said: ${ownWords(err.message).slice(0, 300)}`,
  );

/**
 * What a render that stopped because the AI account has no credit left, or is at a spending limit, says to its owner
 * (the AI provider reports both as the one stop). It names no button and no place, as the image provider's above.
 */
export const AI_CREDIT_STOP =
  'The AI account is out of credit or has reached its spending limit, so this render stopped. Everything it has made so far is kept. Add credit or raise the limit in the AI account, then retry it: it goes on from where it stopped.';

/**
 * The same stop for the AI account: every answer after it would be missing too, and a render that went on would be
 * staged, reviewed and judged by nothing, with that saved as its steps' answers. It stops instead and saves nothing for
 * the step in hand, so Retry asks again. The provider's own words stay with the failure it is made from (its cause).
 */
export const aiCreditStop = (err: ProviderError) => new NonRetryableError(AI_CREDIT_STOP, { cause: err });

/**
 * The stop for the account that is empty: the AI's where the failure is the AI provider's, the image provider's
 * otherwise (a drawing's catch sees both: its picture is the image provider's, its check the AI's).
 */
export const creditStopOf = (err: ProviderError, providers: { ai: { info: { name: string } }; image: { info: { name: string } } }) =>
  err.provider === providers.ai.info.name && err.provider !== providers.image.info.name ? aiCreditStop(err) : creditStop(err);

/** The providers a render calls, by what each is there for. */
type RenderProviders = Parameters<typeof stopsTheJob>[1] & {
  ai: { info: { name: string } };
  image: { info: { name: string } };
  storage?: { info: { name: string } };
  voice?: { info: { name: string } };
};

/** What the provider with this name is called to the owner (a name two share is the drawings', as for creditStopOf). */
export const serviceOf = (provider: string, p: RenderProviders): string =>
  provider === p.image.info.name
    ? 'drawing service'
    : provider === p.ai.info.name
      ? 'AI service'
      : provider === p.storage?.info.name
        ? 'file storage'
        : provider === p.voice?.info.name
          ? 'voice service'
          : `${provider} service`;

/**
 * KI-969: the stop for a service that refuses this system itself: a key it does not take or that may not do this, or a
 * model it does not have. Every call after it would be refused the same way (a bad key counted each drawing of a story
 * as missing, one by one), so the render stops at the first and says which service it was and what to do. The
 * provider's own words stay with the failure it is made from (its cause).
 */
export const refusedStop = (err: ProviderError, service: string) =>
  new NonRetryableError(
    `The ${service} ${
      err.status === 404
        ? 'does not have the model this render asks for (HTTP 404)'
        : `refused this system's key (HTTP ${err.status})`
    }, so this render stopped. Everything it has made so far is kept. ${
      err.status === 404 ? 'Set a model that service has' : 'Check the key and what its account may use'
    }, then retry it: it goes on from where it stopped.`,
    { cause: err },
  );

/** The stop for an account that refuses every call (stopsTheJob): out of credit, or the service refusing the system. */
export const accountStopOf = (err: ProviderError, providers: RenderProviders) =>
  err.status === 402 ? creditStopOf(err, providers) : refusedStop(err, serviceOf(err.provider, providers));

/**
 * KI-969: a service that did not answer (each call that waits for it has waited by now), in plain words and still to be
 * tried again: the job's next try goes on from the drawings made and the steps saved. Its status stays with it, which
 * the pause before that try goes by. After the job's last try nothing goes on by itself (`triesLeft` false): it says to
 * retry the render, as the stops above do. A picture that came with its price but could not be used (its usage is on
 * the failure) is no silence, and is not called one.
 */
export const notAnswering = (err: ProviderError, service: string, triesLeft: boolean) =>
  new ProviderError(
    err.provider,
    `The ${service} ${err.meta ? 'makes pictures that cannot be used' : 'is not answering'}, so ` +
      (triesLeft
        ? 'this try of the render ended. Everything it has made so far is kept, and the next try goes on from there. '
        : 'this render stopped. Everything it has made so far is kept. Retry it when the service works again: it ' +
          'goes on from where it stopped. ') +
      `The service said: ${ownWords(err.message).slice(0, 300)}`,
    true,
    {
      cause: err,
      ...(err.status !== undefined ? { status: err.status } : {}),
      ...(err.attempts !== undefined ? { attempts: err.attempts } : {}),
    },
  );

/**
 * A failure as its render reports it: an account that refuses every call (thrown on, as it came, by every model call of
 * the render) as the stop that says so, a service that is not answering as that (`triesLeft`: whether the job tries
 * again by itself); any other failure as it is.
 */
export const asReported = (err: unknown, providers: RenderProviders, triesLeft: boolean): unknown => {
  if (!(err instanceof ProviderError)) return err;
  const service = serviceOf(err.provider, providers);
  if (stopsTheJob(err, providers)) return accountStopOf(err, providers);
  return isPassing(err) ? notAnswering(err, service, triesLeft) : err;
};

/** Why an item is missing whose picture the drawing service did not make, though it is not down (PictureFaults). */
const notMade = (err: unknown): string => {
  const said = err instanceof Error ? ownWords(err.message).slice(0, 300) : String(err);
  return `the drawing service did not make its picture, asked for it several times (${said})`;
};

/** What the wait for the AI service is told of one call. */
type AiAsk = Required<Omit<OutlastOptions, 'picture' | 'sound'>>;

/** The name under which a job keeps, for its next try, the pictures this one could not have (PictureFaults, KI-969). */
const UNMADE = 'cast.unmade';
const Unmade = z.record(z.string(), z.number());
/** … and what the calls that got no answer may have cost (ServiceWait.unsureUsd): the ledger has them at nothing. */
const UNSURE = 'spend.unsure';

/**
 * How a try of a render that failed leaves the render's row: failed for good, saying what the failure says; or waiting
 * for the next try. A shutdown (a deploy) aborts the job: the runner hands it back without using an attempt, so it is
 * never the last one; the next worker resumes it from its stored chunks (KI-23).
 */
export function rowAfterTry(err: unknown, at: { interrupted: boolean; attempts: number; maxAttempts: number }): { status: 'FAILED'; error: string; finishedAt: Date } | { status: 'QUEUED'; error: string } {
  const final = !at.interrupted && (!isRetryable(err) || at.attempts >= at.maxAttempts);
  const message = err instanceof Error ? ownWords(err.message) : String(err);
  return final ? { status: 'FAILED', error: message, finishedAt: new Date() } : { status: 'QUEUED', error: at.interrupted ? INTERRUPTED_NOTE : `Retrying: ${message}` };
}

/**
 * Writes that on the render's row, only while the job is still this try's: running, at the same attempt, held by the
 * same worker (what the runner asks of its own writes). A try that lost its job and is still alive (its worker stopped
 * answering for a while, and the runner failed the job for good or gave it to another try) wrote over what had been
 * said of the render since: one failed for good went back to queued, "Interrupted by a restart". Returns whether the
 * row was written.
 */
export async function writeRowAfterTry(db: Pick<StageContext['db'], 'animationRender'>, job: Pick<StageContext['job'], 'id' | 'attempts' | 'lockedBy'>, renderId: string, data: ReturnType<typeof rowAfterTry>): Promise<boolean> {
  const written = await db.animationRender.updateMany({ where: { id: renderId, job: { id: job.id, status: 'RUNNING', attempts: job.attempts, lockedBy: job.lockedBy } }, data });
  return written.count > 0;
}

/** A scene the look judge was asked about (KI-908). */
export type LookAsked = { id: string; shotKey: string | null };

/**
 * KI-908: the scenes asked of the look judge that got no score in any round: each round's asked scenes (null: a round
 * that scored nothing) less every scene any round scored, in the order they were asked. A batch whose call would pass
 * the ceiling or failed, and a scene the judge gave no score, only became a note: when 80 of a story's 107 scenes could
 * not be judged, the review read as complete and its check passed on the 27 that were.
 */
export function unjudgedScenes(rounds: readonly ({ asked: readonly LookAsked[]; scores: readonly { id: string }[] } | null)[]): LookAsked[] {
  const scored = new Set(rounds.flatMap((r) => r?.scores.map((x) => x.id) ?? []));
  const out = new Map<string, LookAsked>();
  for (const r of rounds) for (const a of r?.asked ?? []) if (!scored.has(a.id) && !out.has(a.id)) out.set(a.id, { id: a.id, shotKey: a.shotKey });
  return [...out.values()];
}

/** How many of the scenes the look review did not judge are named in its check's detail (the rest are counted). */
export const UNJUDGED_NAMED = 8;

/**
 * The render's 'look' check. Under the bar in tiers (KI-900): the scenes the judge calls broken by name, the ones only
 * short of the bar counted. KI-908: where the review ran and left scenes unjudged, the check is not ok and says how
 * many and which (it only flags: the render is neither failed nor staged again for it). `mock`: the AI provider is
 * MOCK, where a review that did not run is as expected.
 */
export function lookCheck(look: LookReviewReport, mock: boolean): AnimationCheck {
  if (!look.ran) return { name: 'look', ok: mock, detail: look.notes.join('; ') };
  const detail = look.ok ? `every judged scene scores ${look.threshold}+ of 10` : lookTiersLine(look.scenes, look.threshold);
  const left = look.unjudged ?? [];
  if (!left.length) return { name: 'look', ok: look.ok, detail };
  const named = left.slice(0, UNJUDGED_NAMED).map((x) => x.shotKey ?? x.id).join(', ');
  return { name: 'look', ok: false, detail: `${detail}; ${left.length} scene(s) were not judged: ${named}${left.length > UNJUDGED_NAMED ? ` and ${left.length - UNJUDGED_NAMED} more` : ''}` };
}

/** The changes of pose moved sideways to keep a head in place (KI-735), over a spec's stage scenes. */
function posesMoved(scenes: readonly Pick<SpecScene, 'template' | 'params'>[]): number {
  let n = 0;
  for (const s of scenes) if (s.template === 'stage') for (const a of (s.params as Pick<RenderStageParams, 'actors'>).actors) n += a.poses.filter((p) => p.dx).length;
  return n;
}

/** The note a second attempt carries: the validation errors of the first answer. */
export function schemaCorrection(message: string): string {
  return `YOUR PREVIOUS ANSWER WAS REJECTED by validation: ${message.slice(0, 1500)}. Return the same staging with every field exactly as the schema defines it (a word reference is a plain string id such as "w12", never an object).`;
}

/**
 * The note the art director's second ask carries (review): the first answer's errors, what to send back, and the
 * lists' limits. It was the choreographer's note, which asks for "the same staging" and explains a word reference: a
 * cast plan has neither.
 */
export function castPlanCorrection(message: string): string {
  return `YOUR PREVIOUS ANSWER WAS REJECTED by validation: ${message.slice(0, 1500)}. Return the same cast plan with that problem put right and nothing else changed, as one JSON object of the same shape, with every field exactly as the schema defines it.\n${CAST_PLAN_LIMITS_LINE}`;
}

/**
 * KI-905: the art director's answer, asked at most twice. One that does not match its schema (a list over its limit, a
 * field left out, not JSON at all) threw the whole designed cast away for a plan derived by code: a set painted for
 * every shot's place and no designed people. It is asked for again once with its errors, after the same budget check
 * as the first ask. Only a second mismatch, an ask the ceiling refuses or a call the provider fails for good leaves
 * `output` null with the reason (the plan is then derived); any other failure is thrown, for the job's own retry.
 */
export async function askArtDirector<T>(o: {
  /** Whether one more ask fits under the render's ceiling: asked before each of the two. */
  fits: () => Promise<boolean>;
  /** One ask: `correction` is null for the first, and for the second the note of what the first answer broke. */
  ask: (correction: string | null) => Promise<T>;
  /** Why the plan is derived when the first ask does not fit. */
  refused: string;
  /** The note a second ask carries, from the first answer's error. */
  correct: (message: string) => string;
  /** Who the AI provider is: its answer that it does not have the model stops the render (KI-969). */
  providers?: RenderProviders;
}): Promise<{ output: T | null; note: string | null }> {
  let correction: string | null = null;
  let first = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (!(await o.fits())) return { output: null, note: attempt === 1 ? o.refused : `the art director's answer did not match its schema (${first}) and asking again would pass the ceiling: the cast plan is derived` };
    try {
      return { output: await o.ask(correction), note: null };
    } catch (err) {
      // An AI account with no credit left or a refused key is not a plan to derive: thrown, the render stops on it and
      // nothing is saved.
      if (stopsTheJob(err, o.providers)) throw err;
      if (!(err instanceof ProviderError)) throw err;
      if (isSchemaMismatch(err)) {
        if (attempt === 1) {
          first = err.message.slice(0, 300);
          correction = o.correct(err.message);
          continue;
        }
        return { output: null, note: `the art director's answer did not match its schema twice (${err.message.slice(0, 300)}): the cast plan is derived` };
      }
      if (!err.retryable) return { output: null, note: `the art director call failed (${err.message.slice(0, 300)}): the cast plan is derived` };
      throw err;
    }
  }
  return { output: null, note: 'the art director gave no answer: the cast plan is derived' };
}

/**
 * The art director's asks as the render makes them (KI-905), all but the call itself: the ceiling is asked before each
 * ask, the first ask is the prompt as it is, and the second is the same prompt followed by what the first answer broke
 * (castPlanCorrection). `call` makes one call with those words and is told which ask it is, for the ledger.
 */
export const artDirectorAsks = <T>(o: {
  /** The first ask's words: the art direction prompt. */
  content: string;
  fits: () => Promise<boolean>;
  refused: string;
  call: (content: string, attempt: 1 | 2) => Promise<T>;
  providers?: RenderProviders;
}): Promise<{ output: T | null; note: string | null }> =>
  askArtDirector<T>({
    fits: o.fits,
    refused: o.refused,
    correct: castPlanCorrection,
    ...(o.providers ? { providers: o.providers } : {}),
    ask: (correction) => (correction === null ? o.call(o.content, 1) : o.call(`${o.content}\n\n${correction}`, 2)),
  });

/** A re-staging round of a render, by the name its runs are saved under (runStep). */
export type RestageRoundName = 'redirect' | 'kept' | 'ownset' | 'precheck' | 'precheck2' | 'restage';

/**
 * The steps a render saves after its first staging, in the order of its checkpoint (the `stepOrder` of RenderRun's
 * work, from the director's fixes on): a re-staging round by its name (each of its runs is a step of its own), any
 * other step as it is named. Kept in step with that order: job-audit.test.ts reads the two against each other.
 */
export const STEPS_AFTER_STAGING = ['redirect', 'kept', 'review', 'maps', 'ownset', 'precheck', 'precheck2', 'look.1', 'redraw.1', 'restage', 'look.2', 'redraw.2', 'render', 'mix'] as const;

/** KI-982: why each round's shots are staged again, as the choreographer of a new story is told it. */
const ROUND_WHY: Record<RestageRoundName, RestageWhy> = {
  redirect: 'director',
  // A kept scene's shots are staged afresh, with no notes: it is never said.
  kept: 'sent-back',
  ownset: 'not-drawn',
  precheck: 'rule',
  precheck2: 'rule-again',
  restage: 'look',
};
/** By the step a call is saved under (runStep); a section's first staging is of shots a video was sent back with. */
export const restageWhy = (step?: string): RestageWhy =>
  ROUND_WHY[step?.split('.')[0] as RestageRoundName] ?? 'sent-back';

const RESTAGE_ROUNDS: ReadonlySet<string> = new Set<RestageRoundName>(['redirect', 'kept', 'ownset', 'precheck', 'precheck2', 'restage']);

/**
 * Every step a render of `shots` shots may save after the re-staging round `name`: what the save of one of the round's
 * runs drops from the checkpoint (a saved step keeps only the steps before it).
 */
export const stepsAfterRound = (name: RestageRoundName, shots: number): string[] =>
  STEPS_AFTER_STAGING.slice(STEPS_AFTER_STAGING.indexOf(name) + 1).flatMap((s) => (RESTAGE_ROUNDS.has(s) ? runSteps(s, shots) : [s]));

/** A job's saved steps as its rounds read them (StepCheckpoint). */
interface SavedSteps {
  toCompute(steps: readonly { step: string; schema: z.ZodType<unknown> }[]): string[];
  has(step: string): boolean;
  step<V>(step: string, schema: z.ZodType<V>, compute: () => Promise<V>): Promise<V>;
}

/**
 * What the art director's answer is checked against, and the plan code derives is made from: the story's shots, their
 * people and its words, against the library's drawings (`cast`). The words are the narration (KI-981): a thing of a
 * shot's own list that only the narrator names is added to a new story's plan (thingsShown). The rule was there and
 * nobody gave it the words: such a thing was never added, and its shot is staged without what the viewer hears of.
 */
export const castPlanContext = (
  inputs: Pick<RenderInputs, 'shots' | 'subjects' | 'words'> & {
    guide: { content: Pick<ChannelStyleGuideContent, 'profile'> };
  },
  cast: CastIndex,
): Parameters<typeof checkCastPlan>[1] => {
  const { shots, subjects, words, guide } = inputs;
  const rules = stagingRules(guide.content.profile);
  const visual = visualPolicy(guide.content.profile);
  return { shots, subjects, words, cast, visual, people: !!rules?.people, staged: rules !== null };
};

/** What a re-staging round does with one of its runs: reads its saved answer, asks it, or leaves it unasked. */
export type RunAsk = 'saved' | 'ask' | 'later' | 'held';

/**
 * Which runs of a re-staging round a job asks (review), by step. 'saved': an earlier attempt's answer is read. 'ask':
 * a model call. 'later' and 'held': not asked, and nothing is saved for it.
 *
 * A round's shots are worked out afresh by each attempt (what breaks a rule depends on the pictures the cast has by
 * then) and cut into runs in order. A job carried on can so find its round one run longer than the attempt before it
 * saved, or with other shots in its runs. A run that was not saved was asked whatever came after it, and its save
 * dropped every step saved after it (the look reviews, the redraws, the render): all of them paid for again, often for
 * a shot whose scene was held already under another run's step. So a run that is not saved is asked only where
 * nothing paid for is lost by it:
 * - never while a step after it is saved ('later'): an earlier attempt went on past this round, and what it saved
 *   after it stands;
 * - never when each of its shots has a scene in what the round's saved steps hold ('held').
 * A run with a shot no saved step has a scene for, and nothing saved after it, is asked: the ordinary first pass, and
 * a round the attempt before did not get to the end of. A job that carries nothing on asks every run.
 *
 * Read only: nothing is computed, saved or dropped. `order.round`: every step the round may save, in order;
 * `order.later`: every step of the render after them.
 */
export async function roundAsks<V extends { output: { scenes: readonly { shotKey: string }[] } | null }>(
  saved: SavedSteps,
  schema: z.ZodType<V>,
  runs: readonly { step: string; shots: readonly string[] }[],
  order: { round: readonly string[]; later: readonly string[] },
): Promise<Map<string, RunAsk>> {
  const open = new Set(runs.filter((r) => saved.toCompute([{ step: r.step, schema }]).length > 0).map((r) => r.step));
  // The shots the round's saved steps hold a scene for (its runs' and those past them): read only where a run is open.
  const held = new Set(open.size ? (await savedPastRuns(saved, order.round, schema)).flatMap((x) => x.value.output?.scenes.map((sc) => sc.shotKey) ?? []) : []);
  const out = new Map<string, RunAsk>();
  for (const run of runs) {
    if (!open.has(run.step)) {
      out.set(run.step, 'saved');
      continue;
    }
    const after = [...order.round.slice(order.round.indexOf(run.step) + 1), ...order.later];
    out.set(run.step, after.some((s) => saved.has(s)) ? 'later' : run.shots.every((k) => held.has(k)) ? 'held' : 'ask');
  }
  return out;
}

/**
 * A re-staging round while its runs' answers are read, one run after another (KI-907, review): which of its shots have
 * a scene by now, and the scenes kept back for a shot whose own run is still to be read.
 */
export interface RestageRound<S extends { shotKey: string } = { shotKey: string }> {
  /** Every shot the round stages again, whichever of its runs asks for it. */
  readonly shots: readonly string[];
  /** The shots whose own run has been read. */
  readonly read: Set<string>;
  /** The shots a scene has been taken for. */
  readonly staged: Set<string>;
  /** A scene another run gave for a shot whose own run is still to be read: taken if that run gives none. */
  readonly held: Map<string, S>;
}

/** A re-staging round of these shots, none of its runs read yet. */
export const restageRound = <S extends { shotKey: string } = { shotKey: string }>(shots: readonly string[]): RestageRound<S> => ({ shots, read: new Set(), staged: new Set(), held: new Map() });

/**
 * KI-907 (review): a re-staging run's answer as its round reads it. A scene is kept for every shot the round stages
 * again, whichever run that shot now falls in. Read for its own run's shots alone, a saved answer lost the scene of
 * each shot a restart had moved to another run, and that shot kept the staging the round was there to put right. A
 * scene of a shot outside the round is still left out (it replaced that shot's answer and its sound). Each shot gets
 * one scene: its own run's where that run gives one, so a round whose shots did not move is read exactly as it was;
 * else the first another run gave. `blank`: an answer with nothing in it, for a run that has none of its own and
 * takes a scene another run gave. The answer itself where every scene of it is taken.
 */
export function forRound<S extends { shotKey: string }, T extends { scenes: readonly S[] }>(round: RestageRound<S>, run: readonly string[], output: T | null, blank: T): T | null {
  const own = new Set(run);
  const scenes: S[] = [];
  for (const sc of output?.scenes ?? []) {
    const key = sc.shotKey;
    if (own.has(key)) {
      scenes.push(sc);
      round.staged.add(key);
    } else if (!round.shots.includes(key) || round.staged.has(key)) {
      continue;
    } else if (round.read.has(key)) {
      // Its own run was read and gave it nothing: this scene is the shot's.
      scenes.push(sc);
      round.staged.add(key);
    } else if (!round.held.has(key)) {
      round.held.set(key, sc);
    }
  }
  for (const key of run) {
    const kept = round.held.get(key);
    if (kept && !round.staged.has(key)) {
      scenes.push(kept);
      round.staged.add(key);
    }
    round.held.delete(key);
    round.read.add(key);
  }
  if (!output) return scenes.length ? { ...blank, scenes } : null;
  return scenes.length === output.scenes.length && scenes.every((sc, i) => sc === output.scenes[i]) ? output : { ...output, scenes };
}

/**
 * KI-907 (review): what an earlier attempt saved under run numbers its round no longer has. A round that stages fewer
 * shots again than it did before a restart has fewer runs, and a shot of its last runs then sits in an earlier one,
 * whose saved answer has nothing for it: its scene is in a step the round would never read. Each of `steps` that is
 * saved and would be reused as it stands is read. None is ever asked for, and nothing is saved or dropped: a step
 * that is not saved, no longer reads as `schema`, or follows a step worked out afresh is passed over.
 */
export async function savedPastRuns<T>(
  saved: Pick<SavedSteps, 'toCompute' | 'step'>,
  steps: readonly string[],
  schema: z.ZodType<T>,
): Promise<{ step: string; value: T }[]> {
  const out: { step: string; value: T }[] = [];
  for (const step of steps) {
    // Asked of one step at a time, right before it is read: only a step that would be reused now is read.
    if (saved.toCompute([{ step, schema }]).length) continue;
    out.push({ step, value: await saved.step(step, schema, () => Promise.reject(new Error(`${step}: a saved answer was to be read, never asked for`))) });
  }
  return out;
}

/** Where each section starts on the output timeline (its first scene), with the first words heard from there. */
export function chaptersOf(shots: readonly { key: string; sectionKey: string }[], reports: readonly { shotKey: string | null; startMs: number }[], words: readonly { text: string; startMs: number }[]): { sectionKey: string; startMs: number; firstWords: string }[] {
  const out: { sectionKey: string; startMs: number; firstWords: string }[] = [];
  for (const s of shots) {
    if (out.some((c) => c.sectionKey === s.sectionKey)) continue;
    const r = reports.find((x) => x.shotKey === s.key);
    if (!r) continue;
    const firstWords = words.filter((w) => w.startMs >= r.startMs).slice(0, 25).map((w) => w.text).join(' ');
    out.push({ sectionKey: s.sectionKey, startMs: Math.round(r.startMs), firstWords });
  }
  // YouTube's first chapter starts at 0:00.
  if (out[0]) out[0].startMs = 0;
  return out.sort((a, b) => a.startMs - b.startMs);
}

/** One fetch of the cast's files, as their paper gaps were read (KI-725). */
interface GapsTally {
  /** Drawings with paper cleared, and the regions cleared in them. */
  drawings: number;
  regions: number;
  /** Drawings read now, and from the notes of earlier readings. */
  read: number;
  stored: number;
  /** Paths whose drawing could not be read (drawn as they are). */
  failed: string[];
  /** Whether the depth model may have been loaded (its memory is let go of after the fetch). */
  ran: boolean;
  /**
   * The gap reader's part in the drawings read now (null: none was asked): the regions it was asked about, those it
   * called paper (cleared, counted in `regions` too) and those it gave no answer for (asked about by a later render).
   */
  reader: { asked: number; gaps: number; unanswered: number } | null;
}

/** A fetch's paper gaps, each drawing counted once, as it was last read. */
function gapsTally(drawings: readonly GapsDrawing[], asks: boolean): GapsTally {
  const t: GapsTally = { drawings: 0, regions: 0, read: 0, stored: 0, failed: [], ran: false, reader: asks ? { asked: 0, gaps: 0, unanswered: 0 } : null };
  for (const d of drawings) {
    if (d.ran) t.ran = true;
    if (d.got.failed) t.failed.push(...d.paths);
    const g = d.got.gaps;
    if (!g) continue;
    if (g.stored) t.stored++;
    else t.read++;
    if (g.cleared) {
      t.drawings++;
      t.regions += g.cleared;
    }
    if (g.reader && t.reader) {
      t.reader.asked += g.reader.asked;
      t.reader.gaps += g.reader.gaps;
      t.reader.unanswered += g.reader.unanswered;
    }
  }
  return t;
}

/** The progress line's words for a fetch's paper gaps (KI-725). */
export function paperGapsNote(g: Pick<GapsTally, 'drawings' | 'regions' | 'read' | 'stored' | 'failed'> & Partial<Pick<GapsTally, 'reader'>> & { noRoom?: number }): string {
  const what = g.drawings ? `white paper cleared inside ${g.drawings} drawing(s) (${g.regions} region(s): between an arm and the body, inside a handle and the like)` : 'no white paper cleared inside a drawing';
  const how = [g.read ? `${g.read} read now` : null, g.stored ? `${g.stored} from earlier readings` : null].filter(Boolean).join(', ');
  const failed = g.failed.length ? `; ${g.failed.length} could not be read and are drawn as they are` : '';
  const r = g.reader;
  // Questions not put for want of room under the render's limit (its regions are among the unanswered).
  const noRoom = g.noRoom ? ` (${g.noRoom} question(s) were not put: no room left for them under this render's limit)` : '';
  const reader = r?.asked ? `; the gap reader was asked about ${r.asked} region(s) the local tests left white and called ${r.gaps} paper${r.unanswered ? `, ${r.unanswered} went unanswered${noRoom} and will be asked about by a later render` : ''}` : '';
  return `${what}${how ? ` (${how})` : ''}${failed}${reader}`;
}

type Built = ReturnType<RenderRun['build']>;
type RenderSpecOf = Built['assembled']['spec'];

interface CastState {
  created: AnimationRenderReport['newCast'];
  missing: AnimationRenderReport['missingCast'];
  qa: CastQaReport[];
  /** Public-dir path → storage key. */
  files: Map<string, string>;
  available: Set<string>;
  /** The requested specs by "kind:key" (the review's redraws). */
  specs: Map<string, CastNeed>;
  /** Character key → row id. */
  characters: Map<string, string>;
  /** Never blank: the sets the asset QA rejected (set key → how often it was painted and why it failed). */
  rejectedSets: Map<string, RejectedSet>;
  /** Never blank: public-dir paths of MOCK placeholder pictures, in a run whose image provider is real. */
  mockPictures: Set<string>;
  /** Public-dir path → the picture's width against its height (what the framing of the actors reckons a pose's width from). */
  aspects: Map<string, number>;
  /** Character key → the shots that ask for it (its base or a pose), in every staging this render planned (shotsOfPeople). */
  shots: Map<string, Set<string>>;
  /** FIX-AT-SOURCE (SW-049): the approved people checked again before use (recheckPeople); absent: none to check. */
  recheck?: NonNullable<AnimationRenderReport['castRecheck']>;
  /** Public-dir paths of the poses drawn sitting on a seat (sitsOnASeat of their words, SYS-1g). */
  seated: Set<string>;
  /** Public-dir path → the table, desk or counter a pose is drawn with (tableDrawnWith of its words, KI-983). */
  tables: Map<string, string>;
  /** The people ("kind:key") this render checked again already: never checked twice in one render. */
  rechecked: Set<string>;
  /** KI-969: public-dir paths of the items whose check was asked for and gave no usable answer. */
  unanswered: Set<string>;
}

/**
 * KI-906: whether a set with no approved picture is asked of the library on this pass over the cast: never one the
 * asset QA rejected earlier in this render (`rejected`, CastState.rejectedSets). The cast is asked for again on every
 * later pass (a set gone back to its picture, a place after a change, a re-staging round), and the library gives a
 * rejected set one more bounded round each time it is asked: the same picture was painted and checked on each pass.
 */
export const setAskedAgain = (rejected: ReadonlyMap<string, unknown>, key: string): boolean => !rejected.has(key);

/**
 * KI-906: an item stored now is taken off the render's missing cast (in place: the same kind and key). The list only
 * grew, so an item a first pass could not have (the provider failing, not asked for yet) and a later pass drew was
 * still reported missing, counted by the 'cast-qa' check and told to the Judge.
 */
export function hadAfterAll(missing: { kind: string; key: string }[], kind: string, key: string): void {
  for (let i = missing.length - 1; i >= 0; i--) if (missing[i]!.kind === kind && missing[i]!.key === key) missing.splice(i, 1);
}

/**
 * A re-check's outcomes added to the render's tally (castRecheck), each item remembered as checked. `sexes`: the people
 * asked whether their drawing shows the plan's man or woman (SEX-1, KI-842), counted (sex: asked, and those it did not).
 */
function tallyRecheck(state: CastState, r: RecheckResult, sexes?: ReadonlyMap<string, 'man' | 'woman'>): void {
  if (!r.outcomes.length) return;
  const report = (state.recheck ??= { version: RECHECK_VERSION, checked: 0, failed: [], unchecked: 0, costUsd: 0 });
  report.costUsd = Math.round((report.costUsd + r.costUsd) * 1e6) / 1e6;
  for (const o of r.outcomes) {
    if (o.status === 'skipped') continue;
    state.rechecked.add(`${o.kind}:${o.key}`);
    if (o.status === 'passed' || o.status === 'failed') report.checked++;
    if (o.status === 'unchecked') report.unchecked++;
    if (o.status === 'failed') report.failed.push({ kind: o.kind, key: o.key, reasons: o.reasons.slice(0, 6) });
    const sex = o.kind === 'character' ? sexes?.get(o.key) : undefined;
    if (sex && (o.status === 'passed' || o.status === 'failed')) {
      const tally = (report.sex ??= { asked: 0, wrong: [] });
      tally.asked++;
      if (o.status === 'failed' && o.reasons.some((x) => x.endsWith(sexClaimOf(sex)))) tally.wrong.push(o.key);
    }
  }
}

/** The scenes the narrator is on screen in, as the build planned him. */
function shownIn(built: { narrated?: { plan: { windows: readonly { scenes: readonly string[] }[] } } | null }): Set<string> {
  return new Set(built.narrated ? built.narrated.plan.windows.flatMap((w) => w.scenes) : []);
}

/** The scenes of a spec that show any of these public-dir pictures. */
function scenesShowing(scenes: readonly { id: string; template: string; params: unknown }[], paths: readonly string[]): string[] {
  if (!paths.length) return [];
  const set = new Set(paths);
  return scenes
    .filter((x) => {
      if (x.template !== 'stage') return false;
      const parsed = RenderStageParams.safeParse(x.params);
      return parsed.success && spritesOf(parsed.data).some((path) => set.has(path));
    })
    .map((x) => x.id);
}

/**
 * A prop as the cast review is told of it on its PROPS SHEET: the thing its name says. One drawn again with its owner's
 * note (`asked`, noteDrawn) is the thing they asked for (KI-980): by its name alone, the sledgehammer they asked for in
 * place of a crowbar is a thing drawn wrong, and the review, later in the same render, would have it drawn back.
 */
export function propReviewed(
  key: string,
  spec: { name: string; description: string } | null,
  asked: string | null,
): ReviewProp {
  const { name, description } = spec ?? { name: key, description: '' };
  const drawnAs = spec ? drawnAsOf(name, description) : null;
  if (!asked) return { key, name, description, drawnAs };
  const as = drawnAs ? ` (${withArticle(drawnAs)})` : '';
  const was = `${name}${as}${description ? `: ${description.slice(0, 140)}` : ''}`;
  const note = asked.trim().replace(/\s+/g, ' ');
  const said = `Drawn again for its owner, who said "${note}": where that asks for another thing, it is that thing`;
  return { key, name: `${was}. ${said}`, description: '', drawnAs: null };
}

/** A painted item's QA as the render report shows it: its reasons once each (the first `max`), and whether an attempt was painted without the style reference. */
function castQaOf(kind: CastQaReport['kind'], key: string, qa: CastQaRecord, max?: number): CastQaReport {
  const reasons = [...new Set(qa.attempts.flatMap((a) => a.reasons))];
  return { kind, key, status: qa.status, attempts: qa.attempts.length, reasons: max === undefined ? reasons : reasons.slice(0, max), ...(qa.attempts.some((a) => a.withoutStyleReference) ? { withoutStyleReference: true } : {}), ...(keptAsOther(qa) ? { wrongThing: true } : {}) };
}

/** Records a library picture's shape (its stored size: a sprite's is its figure's own box). */
function noteAspect(aspects: Map<string, number>, path: string, asset: { width: number | null; height: number | null }): void {
  if (asset.width && asset.height) aspects.set(path, asset.width / asset.height);
  else aspects.delete(path);
}

/**
 * A shot's brief for the look judge: what it shows and must show (a staged map: that it is played in its painted map
 * set, PILOT-FIX-5a; a staged chart or timeline: that its people act it out in a place of the story, PILOT-FIX-6).
 */
export function briefOf(shot: ShotInput | undefined, withMustShows = true): string {
  if (!shot) return 'the title card';
  return [
    shot.spec.description,
    withMustShows && shot.spec.mustShow.length ? `must show: ${shot.spec.mustShow.map((m) => m.detail).join('; ')}` : null,
    shot.spec.uncertaintyDevice !== 'NONE' ? `device: ${shot.spec.uncertaintyDevice}` : null,
    stagedMap(shot) ? 'a map shot: staged in a painted cartoon map set with no words on it, the places told by the narration and shown by the people' : null,
    stagedChart(shot) ? `a ${chartMarkOf(shot).toLowerCase()} shot: staged as a scene in a place of the story, its people acting out what it shows, with no chart and no words on it (the narration says the figures and the dates)` : null,
  ]
    .filter(Boolean)
    .join(' | ');
}

function planReport(plan: CastPlan, notes: readonly string[]): CastPlanReport {
  return {
    source: plan.source,
    period: plan.period,
    characters: plan.characters.map((c) => ({ key: c.key, name: c.name, reuse: c.reuse, basis: c.basis, subjectKey: c.subjectKey, ...(c.alsoPlays?.length ? { alsoPlays: c.alsoPlays } : {}), costume: c.costume, features: c.features, description: c.description })),
    props: plan.props.map((p) => ({ key: p.key, reuse: p.reuse, description: p.description })),
    sets: plan.sets.map((x) => ({ key: x.key, reuse: x.reuse, description: x.description, tint: null })),
    notes: [...plan.notes, ...notes],
  };
}

function countBy(items: readonly string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const i of items) out[i] = (out[i] ?? 0) + 1;
  return out;
}

/**
 * Whether the cast step reports the picture it is on (KI-684): story 1's render 4 drew for 2 h 42 min under its last
 * choreography line and was taken for stuck. The first picture, every CAST_PROGRESS_EVERY-th and the last are reported:
 * a line every few minutes while it draws (a new picture with its checks takes about 30 s), never one an item.
 */
export const CAST_PROGRESS_EVERY = 10;
export const castProgressDue = (done: number, of: number): boolean => done === 1 || done === of || done % CAST_PROGRESS_EVERY === 0;
/** What the 'shown' check reads of an answered scene: who of the cast plays whom in it (KI-901). */
export interface AnsweredActors {
  actors?: readonly { character: string; subjectKey?: string | null }[];
}

/**
 * SHOWN-1 (KI-901): who plays whom as the choreographer answered it, for the 'shown' check's people: shot key, then
 * character key, then the subjects that character was staged as in that shot (an actor who plays nobody the story
 * lists links nobody). A scene's answer is the one it was staged by, held in `stagedBy` from the first time the scene
 * is built, not its shot's newest: a re-staging round writes its new answers before it builds, and gives the shots that
 * keep the staging they had their old answers back only after, so a build in between would read a kept scene's people
 * from an answer that never staged it.
 */
export function answeredLinks(planned: readonly { shotKey: string | null }[], answered: ReadonlyMap<string, AnsweredActors>, stagedBy: WeakMap<object, AnsweredActors | null>): Map<string, Map<string, Set<string>>> {
  const links = new Map<string, Map<string, Set<string>>>();
  for (const x of planned) {
    if (!x.shotKey) continue;
    if (!stagedBy.has(x)) stagedBy.set(x, answered.get(x.shotKey) ?? null);
    for (const a of stagedBy.get(x)?.actors ?? []) {
      if (!a.subjectKey) continue;
      const shot = links.get(x.shotKey) ?? new Map<string, Set<string>>();
      links.set(x.shotKey, shot);
      shot.set(a.character, (shot.get(a.character) ?? new Set<string>()).add(a.subjectKey));
    }
  }
  return links;
}

/**
 * SHOWN-1 (KI-901): the 'shown' check as the render reads it. It is information, read on every build, and nothing in it
 * may fail a render: a throw in the check, or in putting together what it reads, gives no check (null, as for a story
 * with no cast plan) and tells the caller.
 */
export function shownOf(input: () => ShownInput, failed: (err: unknown) => void): ShownReport | null {
  try {
    return shownFlags(input());
  } catch (err) {
    failed(err);
    return null;
  }
}

const SHOWN_KINDS: readonly ShownKind[] = ['ABSENT', 'OFF-WORD', 'PERSON', 'WORDS'];

/** The first staging's 'shown' line (KI-901): how many shots it flags, and how many of them for each kind of flag. */
export function shownFirstLine(report: ShownReport): string {
  const shotsOf = (kind?: ShownKind) => new Set(report.flags.filter((f) => !kind || f.kind === kind).map((f) => f.shotKey)).size;
  const kinds = SHOWN_KINDS.flatMap((k) => (shotsOf(k) ? [`${shotsOf(k)} ${k}`] : []));
  return `Said and shown: ${shotsOf()} shot(s) as first staged do not show what their words name or their brief asks: ${kinds.join(', ')} (information)`;
}

/** SHOWN-1 (KI-901), built and switched off: what the 'shown' check asks a re-staging round for. */
export interface ShownAsk {
  /** Each shot's reasons, as its choreographer is told them. */
  lines: Map<string, string[]>;
  /** How many of a shot's flags a staging can mend (its reasons speak for them): the shots with most go first. */
  flags: Map<string, number>;
}

/**
 * SHOWN-1 (KI-901), built and switched off: the 'shown' check's reasons for a re-staging, by shot. They are shownFixes'
 * own (none for a person nobody plays, none for a shot left empty: no staging mends those). A reason that asks for a
 * prop names it by the key the check reads it under, which is the plain one; the choreographer of a story with its own
 * keys (KEYGUARD-1, KI-895) is given the story's own key and must answer with it, so `own` writes that one.
 */
export function shownReasons(report: ShownReport, own: (key: string) => string): ShownAsk {
  const lines = new Map<string, string[]>();
  for (const [shotKey, reasons] of shownFixes(report)) lines.set(shotKey, reasons.map((line) => line.replace(/: put prop (\S+) on stage /, (_all, key: string) => `: put prop ${own(key)} on stage `)));
  const flags = new Map<string, number>();
  for (const f of report.flags) if (!f.empty && f.kind !== 'PERSON') flags.set(f.shotKey, (flags.get(f.shotKey) ?? 0) + 1);
  return { lines, flags };
}

/**
 * SHOWN-1 (KI-901), built and switched off: the 'shown' reasons joined to a first re-staging round's fixes (changed in
 * place). A shot already going back for a rule is told what it does not show as well, after its rules. Of the shots
 * that would go back for this alone at most SHOWN_RESTAGE_MAX do (the check is new, and not every flag of it is a
 * fault): those with most to mend first and, of equals, the earliest in the story (`order`: the shots' keys in story
 * order).
 */
export function addShownReasons(fixes: Map<string, string[]>, ask: ShownAsk, order: readonly string[]): { joined: string[]; told: string[] } {
  const at = new Map(order.map((key, i) => [key, i]));
  const place = (key: string) => at.get(key) ?? order.length;
  const told = [...ask.lines.keys()].filter((key) => fixes.has(key));
  for (const key of told) fixes.set(key, [...fixes.get(key)!, ...ask.lines.get(key)!]);
  const joined = [...ask.lines.keys()]
    .filter((key) => !fixes.has(key))
    .sort((a, b) => (ask.flags.get(b) ?? 0) - (ask.flags.get(a) ?? 0) || place(a) - place(b))
    .slice(0, SHOWN_RESTAGE_MAX);
  for (const key of joined) fixes.set(key, [...ask.lines.get(key)!]);
  return { joined, told };
}

/** The cast step's progress line: how far through the pictures these scenes need, and how many it has drawn new. */
export function castProgressLine(done: number, of: number, created: number, item: string): string {
  return `Drawing the cast: picture ${done} of ${of} (${item}); ${created} drawn new so far, the rest already in the library`;
}

/** The one-line "animation render summary" (logged and recorded as progress). */
export function summaryOf(r: AnimationRenderReport, input: Pick<AnimationRenderJobInput, 'renderId'> & Partial<Pick<AnimationRenderJobInput, 'version'>>, what = `storyboard v${input.version}`): { line: string; data: Record<string, unknown> } {
  // Information checks (no music, sounds that could not be had) never count as flagged, as in checksPassed (KI-380).
  const failed = r.checks.filter((c) => !c.ok && !INFORMATION_CHECKS.includes(c.name)).map((c) => c.name);
  const drawn = redrawsOf(r.castQa ?? []);
  const line = `animation render summary: ${what} → ${(r.durationMs / 1000).toFixed(1)} s ${r.width}×${r.height}; ${r.scenes.total} scenes (${Object.entries(r.scenes.byTemplate).map(([k, v]) => `${v} ${k}`).join(', ')}); ${r.fallbacks.length} fallback(s); ${r.newCast.length} new cast item(s)${r.missingCast.length ? `, ${r.missingCast.length} missing` : ''}${drawn.line}; music ${r.music.narrationOnly ? 'none (narration only)' : `${r.music.cues.length} cue(s), ${Math.round(r.music.coverage * 100)}%`}; render ${r.render?.framesPerSecond ?? '?'} fps; $${r.costs.spentUsd.toFixed(4)} of $${r.costs.ceilingUsd}; checks ${failed.length ? `flagged: ${failed.join(', ')}` : 'passed'}`;
  return {
    line,
    data: {
      renderId: input.renderId,
      durationMs: r.durationMs,
      scenes: r.scenes.total,
      byTemplate: r.scenes.byTemplate,
      fallbacks: r.fallbacks.length,
      newCast: r.newCast.length,
      missingCast: r.missingCast.length,
      musicCues: r.music.cues.length,
      narrationOnly: r.music.narrationOnly,
      fps: r.render?.framesPerSecond ?? null,
      spentUsd: r.costs.spentUsd,
      checksPassed: r.checksPassed,
      failedChecks: failed,
      ...drawn.data,
    },
  };
}

/**
 * What the render's checked pictures cost in attempts, and what they were drawn again for (COST-3): render 4 made 1.65
 * paid attempts per picture it kept, and nothing on the record said which fault drove the redraws. Each picture counts
 * once per kind of fault (faultClass) among its failed attempts' reasons; a picture that passed first time has none.
 * A thing kept though it may be another one is named (KI-980): "wrong thing 1" alone is also said of one put right.
 */
function redrawsOf(qa: readonly CastQaReport[]): { line: string; data: Record<string, unknown> } {
  if (!qa.length) return { line: '', data: {} };
  const attempts = qa.reduce((n, q) => n + q.attempts, 0);
  const redrawnFor = countBy(qa.flatMap((q) => [...new Set(q.reasons.map(faultClass))]));
  const causes = Object.entries(redrawnFor).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const line = `; ${attempts} drawing attempt(s) for ${qa.length} checked picture(s)${causes.length ? ` (redrawn for: ${causes.map(([k, v]) => `${k} ${v}`).join(', ')})` : ''}`;
  // The last picture kept of each: one drawn again in the same render and put right is not named, one whose new picture
  // failed is.
  const last = new Map(qa.filter((q) => q.status !== 'REJECTED').map((q) => [`${q.kind}:${q.key}`, q]));
  const other = [...last.values()].filter((q) => q.wrongThing).map((q) => q.key);
  return {
    line: other.length ? `${line}; kept though it may be another thing: ${other.join(', ')}` : line,
    data: { checkedPictures: qa.length, drawingAttempts: attempts, redrawnFor, ...(other.length ? { keptAsOther: other } : {}) },
  };
}
