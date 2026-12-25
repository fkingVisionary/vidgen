import { configScriptStyle, resolveChannelConfig, sizingMinutes } from '@docengine/channel';
import type { FictionDevicePolicy, MinuteRange, ScriptStyleProfile } from '@docengine/core';
import type { Database, Tx } from '@docengine/database';

export { configScriptStyle, sizingMinutes };

/**
 * The script style of a project's channel, read by every writing stage: the
 * style of the guide version the project is pinned to (a project put in its
 * channel before pinning: the channel's newest version). A project in no
 * channel, or a channel without a guide, is written as a DOCUMENTARY (the
 * pipeline as it was). A guide that cannot be read is an error, never a
 * documentary by default.
 */
export async function projectScriptStyle(db: Database | Tx, projectId: string): Promise<ScriptStyleProfile> {
  return configScriptStyle(await resolveChannelConfig(db, projectId));
}

/**
 * What the story stages read from a project's channel: its script style, the kind of film it makes (narrative.framing),
 * whether it may use fiction devices, and the production's minutes.
 */
export interface StoryChannel {
  style: ScriptStyleProfile;
  framing: string;
  /** Its narrative.fictionDevices: where they are 'forbidden' the story is planned, as it is written, without them (KI-972). */
  fictionDevices: FictionDevicePolicy;
  /** The production's minutes by its format (a project's own longer target sizes it up: sizingMinutes). */
  minutes: MinuteRange;
}

export async function projectStoryChannel(db: Database | Tx, projectId: string): Promise<StoryChannel> {
  const config = await resolveChannelConfig(db, projectId);
  return { style: configScriptStyle(config), framing: config.profile.narrative.framing, fictionDevices: config.profile.narrative.fictionDevices, minutes: config.minutes };
}
