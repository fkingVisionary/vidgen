export type Privacy = 'public' | 'unlisted' | 'private';

/**
 * The privacy Gate 2 offers first: the channel's default (its profile's publishing section). When that cannot be
 * read (null) or is not given, Private: a video is made more visible on purpose, never by a fallback.
 */
export function initialPrivacy(channelDefault: Privacy | null | undefined): { privacy: Privacy; note: string | null } {
  if (channelDefault === 'public' || channelDefault === 'unlisted' || channelDefault === 'private') return { privacy: channelDefault, note: null };
  return { privacy: 'private', note: "The channel's default privacy could not be read, so Private is offered: choose another on purpose." };
}
