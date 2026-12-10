/**
 * Channel configuration (Stage 2A): the resolver every stage reads a
 * production's channel, guide version, profile and format through; pinning a
 * project to its channel's guide version when it is bound; adopting a newer
 * version only when a person asks. Depends on core and the database only, so
 * every stage module can use it. Also (Stage 3): the brand asset registry's
 * reader (a channel's registered brand files by role) and the canonical
 * Say What? configuration its seed writes; and the brand board's read-only
 * view of that registry (brand-view.ts).
 */
export { ChannelConfigError } from './errors.ts';
export { guideContent, type GuideRow } from './guide.ts';
export { CHANNEL_GUIDE_EVENTS, adoptLatestGuide, anthologyFilmRefusal, channelConfigById, configScriptStyle, pinProjectGuide, projectGuideStatus, resolveChannelConfig, sizingMinutes, type AdoptedGuide, type ChannelConfig, type PinOptions, type ResolvedChannel, type ResolvedGuide } from './resolve.ts';
export { BRAND_REGISTRY, BrandRegistryError, brandAssetKey, brandRole, channelBrandAssets, isBrandRegistryAsset, presenterMascotAssets, type BrandAssetMetadata, type BrandFileRef, type PresenterMascotAssets, type RegisteredBrandAsset } from './brand.ts';
export { brandView, channelBrandRecords, channelBrandView, type BrandAssetRow, type BrandRecord, type BrandViewInput, type ServedAs } from './brand-view.ts';
export { approveAllCostumes, costumeLibrary, costumesAwaiting, costumeWords, decideCostume, findCostume, generatedCostumeKey, registerGeneratedCostume, type CostumeDecision, type CostumeEntry, type GeneratedCostume } from './costume-library.ts';
export {
  SAY_WHAT_BRAND_FILES,
  SAY_WHAT_APPROVED_COSTUMES,
  SAY_WHAT_COSTUME_FILES,
  SAY_WHAT_COSTUMES_APPROVAL,
  SAY_WHAT_THUMBNAILS_DECISION,
  SAY_WHAT_THUMBNAIL_LAYOUTS,
  SAY_WHAT_THUMBNAIL_LAYOUTS_V1,
  SAY_WHAT_BRAND_SET,
  SAY_WHAT_CAPTION_LOOK,
  SAY_WHAT_CAPTIONS_DECISION,
  sayWhatCaptionLook,
  SAY_WHAT_CHANNEL,
  SAY_WHAT_DELIVERY,
  SAY_WHAT_EPISODE_CAP_USD,
  SAY_WHAT_ERA,
  SAY_WHAT_ERA_DECISION,
  SAY_WHAT_HONESTY_LABELS,
  SAY_WHAT_LABELS_DECISION,
  SAY_WHAT_PERIOD_COSTUME,
  sayWhatEra,
  SAY_WHAT_FIRST_LOOK,
  SAY_WHAT_LOOK,
  SAY_WHAT_LOOK_DECISION,
  SAY_WHAT_MASCOT_VIEWS,
  SAY_WHAT_MOUTHS_APPROVAL,
  SAY_WHAT_MUSIC,
  SAY_WHAT_MUSIC_DECISION,
  SAY_WHAT_MODEL_DECISION,
  SAY_WHAT_FINISH_DECISION,
  SAY_WHAT_NARRATOR,
  SAY_WHAT_NARRATOR_DECISION,
  SAY_WHAT_NARRATOR_FRAMING,
  SAY_WHAT_NARRATOR_LIVING,
  SAY_WHAT_NARRATOR_MODES,
  SAY_WHAT_NARRATOR_MODES_DECISION,
  SAY_WHAT_NARRATOR_MOTION,
  SAY_WHAT_NARRATOR_MOUTH,
  SAY_WHAT_OPENING,
  SAY_WHAT_OPENING_DECISION,
  SAY_WHAT_PACING,
  SAY_WHAT_PRESENTER,
  SAY_WHAT_PRESENTER_LOOK,
  SAY_WHAT_PROFILE,
  SAY_WHAT_REACTION_POSE,
  SAY_WHAT_SFX,
  SAY_WHAT_SCENES_DECISION,
  SAY_WHAT_SFX_DECISION,
  SAY_WHAT_STAGING,
  SAY_WHAT_STYLE_PACK,
  SAY_WHAT_VIDEO_CAP_USD,
  SAY_WHAT_VISUAL_PRESET,
  SAY_WHAT_VOICE,
  sayWhatBrandFile,
  sayWhatGuide,
  sayWhatMusic,
  sayWhatNarratorModes,
  sayWhatProfile,
  sayWhatSfx,
  withSayWhatOpening,
  type BrandApproval,
  type BrandFile,
  type SayWhatIds,
} from './channels/say-what.ts';
