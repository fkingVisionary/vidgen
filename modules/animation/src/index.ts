/**
 * Animation Engine — the library layer (Revision 1): channels with
 * versioned style guides and review notes that become rules (R5), the
 * per-channel cast library generated once and reused (R2), the licensed
 * music library with tone tags and the cue planner that scores a video
 * rather than covering it (R4). No render job here: that comes later and
 * reads this library.
 */
export { libraryAssetKey, storeLibraryAsset, type StoreLibraryAsset } from './assets.ts';
export { libraryCaller, type CallProvider } from './ledger.ts';
export { GuideRuleConflictError, guideContent, ruleIdFor, tonesAllowed, trackEligible, withRule } from './channel/guide.ts';
export {
  addGuideRule,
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
} from './channel/service.ts';
export { seedAnimationLibrary } from './channel/seed.ts';
export { CastPromptError, castSeed, characterPrompt, defaultLikenessRule, isCorePose, nameWordsIn, poseDescription, posePrompt, propPrompt, setPrompt, type CastPrompt } from './cast/prompts.ts';
export { CastLibrary, cropToFrame, type CastLibraryDeps, type Ensured } from './cast/service.ts';
export { AudioMeasureError, measureAudio, parseLoudnorm, type AudioMeasurement } from './music/measure.ts';
export { MAX_TRACK_BYTES, TrackImportError, eligibleTracks, importTrack, tagTrack, type MusicLibraryDeps, type TrackSource } from './music/library.ts';
export { EMPORIUM_ARTIST, EMPORIUM_LICENCE, EMPORIUM_PAGE, EMPORIUM_TRACKS, emporiumAttribution, emporiumImport, listedMs, type EmporiumAlbum, type EmporiumTrack } from './music/emporium.ts';
export { planMusicCues, purposeFromBeat, resolvePurposes, sceneTones, type CuePlan, type CuePlanOptions, type CueScene, type CueTrack, type CueWord } from './music/cues.ts';
