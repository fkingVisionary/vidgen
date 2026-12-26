/**
 * KI-990: why connecting a channel to YouTube did not work, in the owner's words. The server sends the browser back to
 * the channel list with the reason in the address (?connectError=…), and nobody read it: the owner landed on the list as
 * if nothing had happened. What is shown is always one of the sentences below, never the text of the address: that is
 * Google's or a program's wording, and anyone can write an address.
 */

export interface ConnectErrorWords {
  words: string;
  /** Whether trying again can work as things are. */
  again: boolean;
}

const RULES: readonly (ConnectErrorWords & { match: RegExp })[] = [
  { match: /without permission to upload/i, words: 'YouTube was connected without permission to upload. Connect again and tick every box Google shows.', again: true },
  {
    match: /without permission to see your channel/i,
    words: 'YouTube was connected without permission to see your channel. Connect again and tick every box Google shows.',
    again: true,
  },
  { match: /connected without a permission/i, words: 'YouTube was connected without a permission this studio needs. Connect again and tick every box Google shows.', again: true },
  { match: /^access_denied$|sign-in was cancelled/i, words: 'The sign-in to YouTube was stopped before it was finished, so nothing was connected.', again: true },
  {
    match: /no refresh token/i,
    words: 'Google did not give this studio lasting access. Open your Google Account, remove this studio under third-party access, then connect again.',
    again: true,
  },
  {
    match: /account has no channel|youtubeSignupRequired/i,
    words: 'The Google account you chose has no YouTube channel. Try again and choose the account the channel belongs to.',
    again: true,
  },
  { match: /sign-in took too long/i, words: 'The sign-in took longer than fifteen minutes, so it was not accepted. Start it again.', again: true },
  { match: /valid state|state does not match|sign-in no longer works/i, words: 'The sign-in could not be confirmed. Start it again from here.', again: true },
  { match: /is archived\b/i, words: 'The channel is archived. Bring it back first, then connect it to YouTube.', again: false },
  { match: /publishing is not set up/i, words: 'Publishing is not set up on this server yet, so no channel can be connected.', again: false },
  { match: /API quota|upload limit/i, words: 'YouTube asked us to wait before connecting. Try again in a few hours.', again: true },
  { match: /could not be reached|the platform answered \d/i, words: 'YouTube did not answer, so nothing was connected. Try again in a few minutes.', again: true },
];

const OTHER: ConnectErrorWords = { words: 'Connecting to YouTube did not work, and nothing was changed. Try again.', again: true };

/** What the owner reads for a connectError of the address; null when there is none. */
export function connectErrorWords(raw: string | null): ConnectErrorWords | null {
  if (raw === null) return null;
  const { words, again } = RULES.find((r) => r.match.test(raw)) ?? OTHER;
  return { words, again };
}

/** The channels a failed Connect can be tried again for. The address does not say which one it was; an archived one connects no account. */
export const connectAgain = <T extends { slug: string; name: string; status: string }>(channels: readonly T[]): { href: string; label: string }[] => {
  const open = channels.filter((c) => c.status !== 'ARCHIVED');
  return open.map((c) => ({ href: `/api/channels/${encodeURIComponent(c.slug)}/youtube/connect`, label: open.length === 1 ? 'Try again' : `Try again for ${c.name}` }));
};
