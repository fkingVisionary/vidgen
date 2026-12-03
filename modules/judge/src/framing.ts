import { HISTORY_ECONOMICS_PROFILE, type ChannelProfile } from '@docengine/core';

/**
 * The channel as its profile frames it for the studio's prompts (the Ideas
 * agent, the Packager): what it is, its tagline and promise, its audience,
 * subjects and personality, one line each. Only what the profile states
 * beyond the read defaults: for History & Economics (and every project
 * without a channel) there is nothing, so its prompts stay word for word
 * what they were before profiles.
 */
export function channelFraming(profile: Pick<ChannelProfile, 'identity' | 'editorial'>): string[] {
  const id = profile.identity;
  const extras = [
    id.tagline ? `- Tagline: ${id.tagline}` : null,
    id.promise ? `- Its promise (every video keeps it): ${id.promise}` : null,
    id.audience ? `- Audience: ${id.audience}` : null,
    profile.editorial.subjects.length ? `- Subjects: ${profile.editorial.subjects.join('; ')}` : null,
    id.personality.length ? `- Personality: ${id.personality.join(', ')}` : null,
  ].filter((x): x is string => x !== null);
  if (id.descriptor === HISTORY_ECONOMICS_PROFILE.identity.descriptor && !extras.length) return [];
  return [`- What it is: ${id.descriptor}`, ...extras];
}

/** The framing as a prompt block ("THE CHANNEL" and its lines), or '' when the profile frames nothing. */
export function channelFramingBlock(profile: Pick<ChannelProfile, 'identity' | 'editorial'>): string {
  const lines = channelFraming(profile);
  return lines.length ? `THE CHANNEL\n${lines.join('\n')}` : '';
}
