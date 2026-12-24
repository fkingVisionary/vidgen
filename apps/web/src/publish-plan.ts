import { EPISODE_FINAL_WORDS, thumbnailFailureDetails } from '@docengine/core';

export type Privacy = 'public' | 'unlisted' | 'private';

/**
 * The privacy Gate 2 offers first: the channel's default (its profile's publishing section). When that cannot be
 * read (null) or is not given, Private: a video is made more visible on purpose, never by a fallback.
 */
export function initialPrivacy(channelDefault: Privacy | null | undefined): { privacy: Privacy; note: string | null } {
  if (channelDefault === 'public' || channelDefault === 'unlisted' || channelDefault === 'private') return { privacy: channelDefault, note: null };
  return { privacy: 'private', note: "The channel's default privacy could not be read, so Private is offered: choose another on purpose." };
}

/**
 * KI-930: a film that is out without its thumbnail, in the words an episode's page says it (core's): one plain sentence
 * with what to do, and why it was not set for the folded "Details". A film's publication carries no sentence of its
 * own, only whether the thumbnail is on the video and, once it is out, the note of why it is not. Null while it is not
 * out, when the thumbnail is on, and when there is no note (no thumbnail was drawn: nothing failed).
 */
export function filmThumbnailWords(p: { status: string; thumbnailSet: boolean; error: string | null } | null | undefined): { sentence: string; note: string } | null {
  if (!p || p.status !== 'PUBLISHED' || p.thumbnailSet || !p.error?.trim()) return null;
  return { sentence: EPISODE_FINAL_WORDS.thumbnail.notSet, note: thumbnailFailureDetails(p.error) };
}
