/**
 * Whether a spot effect means something in its shot (SOUND-3): its `cue`, the words it illustrates or the action on
 * screen, must be in that shot's words or its staged action, and its description must name a thing, not a generic
 * accent ("a whoosh", "a soft impact": code places the few of those that belong). Pure and deterministic.
 *
 * Matching is by content words: a cue's words of three letters or more, less the small words, reduced to a rough
 * stem ("coins" → "coin", "scurrying" → "scurry"); the cue fits where at least half of them (at least one) are among
 * the shot's words, or among its words and its staged action together.
 */

const SMALL = new Set(
  'the and with that this then than they them their there these those from into onto upon over under about after before while when where which what who whom whose its his her hers our ours your yours for not but nor yet are was were has had have been being does did doing can could would should will shall may might must just only very also too some any each every all both one two few more most much many such out off down here now ever never still again once'.split(
    ' ',
  ),
);

/** Words that name no thing: a generic accent, or how it sounds. A description of these alone is generic. */
const GENERIC = new Set(
  'whoosh whooshes swoosh swooshes swish woosh pop pops popping boing ding dings impact impacts thud thuds thump thumps hit hits sting stinger riser swell boom booms bang bangs click clicks sound sounds effect effects noise noises accent cartoon comic soft softly quick quickly small light short long loud little big gentle subtle sharp low deep dramatic single quiet faint distant brief heavy tiny huge'.split(
    ' ',
  ),
);

/** Text as the matcher reads it: lower case, letters, digits and spaces only. */
export const plainText = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’']/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** A rough stem: plural, past and -ing endings off ("coins" → "coin", "scratching" → "scratch", "paid" stays). */
export const stem = (w: string): string => {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3).replace(/(.)\1$/, '$1');
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2).replace(/(.)\1$/, '$1');
  if (w.length > 4 && /(ches|shes|xes|ses)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
};

const GENERIC_STEMS: ReadonlySet<string> = new Set([...GENERIC].map(stem));

/** The content words of a text, stemmed. */
export const contentWords = (text: string): string[] =>
  plainText(text)
    .split(' ')
    .filter((w) => w.length >= 3 && !SMALL.has(w))
    .map(stem);

/** Where a cue is found: in the shot's words, in its staged action, or nowhere (null). */
export function cueFits(cue: string, words: string, action: string): 'words' | 'action' | null {
  const c = [...new Set(contentWords(cue))];
  if (!c.length) return null;
  const said = new Set(contentWords(words));
  const shown = new Set(contentWords(action));
  const need = Math.ceil(c.length / 2);
  if (c.filter((x) => said.has(x)).length >= need) return 'words';
  if (c.filter((x) => said.has(x) || shown.has(x)).length >= need) return 'action';
  return null;
}

/** A description that names no thing ("a soft whoosh", "a small cartoon impact"): the choreographer's are left out. */
export const isGeneric = (what: string): boolean => contentWords(what).every((w) => GENERIC_STEMS.has(w));

/** Why a spot effect of the choreographer's does not mean something in its shot, or null when it does. */
export function meaningless(e: { what: string; cue?: string | null }, shot: { words: string; action: string }): string | null {
  if (isGeneric(e.what)) return `generic ("${e.what.trim()}" names no thing in the shot)`;
  const cue = e.cue?.trim();
  if (!cue) return 'no cue: it does not say which words or action it illustrates';
  if (!cueFits(cue, shot.words, shot.action)) return `its cue "${cue}" is not in its shot's words or what the shot shows`;
  return null;
}
