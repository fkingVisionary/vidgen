export { createVoiceStage, DEFAULT_VOICE_CONFIG, VoiceJobInput, type VoiceStageConfig } from './stage.ts';
export { ACCOUNT_BLOCK, FREE_PLAN_BLOCK, VoiceService, liveRunQa, type VoiceServiceConfig, type VoiceServiceDeps } from './service.ts';
export { voiceGate } from './gate.ts';
export * from './views.ts';
export {
  createProfileFamilyIn,
  familyCurrent,
  libraryDefault,
  profileViews,
  resolveProduction,
  HOUSE_PROFILE,
  OUTPUT_FORMAT,
  ProfileError,
  type Production,
  type ProfileRow,
} from './profiles.ts';
export {
  checkOverrides,
  configDifferences,
  contextText,
  describeOverrides,
  effectiveConfig,
  mergeOverrides,
  newRunConfig,
  newTakeConfig,
  profileLabel,
  profileRef,
  runConfig,
  takeConfig,
  takeSource,
  versionConfig,
  versionFields,
  voiceIdentityDiffers,
  type ConfigLayer,
  type ConfigProvider,
} from './config.ts';
export { costText, sumReported, takeCost, LEDGER, type LedgerRow, type TakeCost } from './cost.ts';
export { configurationFindings } from './qa.ts';
export { planChunks, performanceShift, CHUNK_COSTS, type PlannedChunk, type ChunkSection, type ChunkBlock } from './chunking.ts';
export { toSpoken, numberToWords, yearToWords } from './spoken.ts';
export { assemble, whatIsSaidAt, parseClock, formatClock } from './assembly.ts';
export { approvedScript, loadScriptForVoice } from './script.ts';
export { sentenceSpans, wordSpans, type TextSpan } from './text.ts';
export { narrationFingerprint, narrationSpine, spineCharacters, spineOf, SpineError, type SpineRows } from './spine.ts';
// The voice stage's take functions, shared with a channel's sample (the animation module narrates it with them).
export { prepareTake, type PrepareTakeInput, type PreparedTake, type TakeBlock } from './prepare.ts';
export { alignTake } from './alignment.ts';
export { proposeEntries, rulesFor } from './pronunciation.ts';
export { headSentences, seedFor, tailSentences } from './runs.ts';
export { isEmptyOverride } from './config.ts';
