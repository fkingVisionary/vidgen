/**
 * KI-971: text holds a character outside the basic plane (an emoji, a rare letter) as two halves, a surrogate pair. A
 * plain `slice` can cut between them, and half a character on its own is no text: a service that is sent one can refuse
 * the whole request, and a JSON column of the database refuses to store it.
 */

/** Half of a pair on its own. With the `u` flag a whole pair is read as its one character, so it never matches. */
const HALF = /\p{Cs}/gu;

/** The text with every half character on its own replaced by U+FFFD ("�"); text without one is returned as it is. */
export const wellFormed = (text: string): string => text.replace(HALF, '\ufffd');

/** The first `max` UTF-16 units of a text, without the half character a cut through a pair would leave at its end. */
export function cutText(text: string, max: number): string {
  const cut = text.slice(0, max);
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut;
}
