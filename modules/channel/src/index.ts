/**
 * Channel configuration (Stage 2A): the resolver every stage reads a
 * production's channel, guide version, profile and format through; pinning a
 * project to its channel's guide version when it is bound; adopting a newer
 * version only when a person asks. Depends on core and the database only, so
 * every stage module can use it.
 */
export { ChannelConfigError } from './errors.ts';
export { guideContent, type GuideRow } from './guide.ts';
export { CHANNEL_GUIDE_EVENTS, adoptLatestGuide, channelConfigById, configScriptStyle, pinProjectGuide, projectGuideStatus, resolveChannelConfig, sizingMinutes, type AdoptedGuide, type ChannelConfig, type ResolvedChannel, type ResolvedGuide } from './resolve.ts';
