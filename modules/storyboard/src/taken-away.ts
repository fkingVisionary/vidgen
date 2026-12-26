import { avoidWords } from './anachronism.ts';
import { JOINING_WORDS } from './rules.ts';

/**
 * Whether someone's own words about a beat want a thing or a place gone from it (KI-977). Any word of the place was
 * taken for that, so "Show three hostages in the lobby, not two" left the shot with no place at all, and "Move this to
 * the vault" put the bank lobby back under the vault's words. What is read is the word that takes it away, right
 * before its name, never the name alone.
 */

/** A clause: what one part of a sentence takes away is not taken from the next ("in the lobby, not two"). */
const CLAUSE = /[.;:,!?()\n—–]+|\s(?:but|and\s+then)\s/i;
const HOLDER = '(?:(?:the|an?|any|this|that|his|her|their|its|our|some|more)\\s+)?';
/** Up to two words that describe the thing ("the old bank lobby"), and never lead to something else. */
const DESCRIBED =
  '(?:(?!(?:in|on|at|by|to|from|of|for|with|near|behind|under|over|and|or|the|an?|is|are|be)\\b)[\\w-]+\\s+){0,2}';
const AT = '(?:(?:in|on|at|inside|near|by|to)\\s+)?';
const SHOWN =
  '(?:(?:show|use|see|need|want|set|stage|place|play|keep|be|have|stay|stand|happen)(?:\\s+(?:it|this|them))?\\s+)?';
const NOT_THERE = new RegExp(
  `\\b(?:(?:not|never|\\w+n['’]t|cannot|no\\s+longer)\\s+${SHOWN}` +
    `|(?:away\\s+from|out\\s+of|instead\\s+of|rather\\s+than|anywhere\\s+but)\\s+)${AT}${HOLDER}${DESCRIBED}$`,
  'i',
);
/** What takes a thing away by its own name: "no bank sign" takes the sign, and leaves the bank. */
const NONE_OF = new RegExp(
  `\\b(?:no|without|remove|drop|lose|cut|leave\\s+out|get\\s+rid\\s+of)\\s+${HOLDER}${DESCRIBED}$`,
  'i',
);

const contentWords = (text: string): string[] => avoidWords(text).filter((w) => !JOINING_WORDS.has(w));

/** Whether `asked` takes away anything that `what` (a place's name, or its description) is told in. */
export function takesAway(asked: string, what: string): boolean {
  const words = new Set(contentWords(what));
  if (!words.size) return false;
  const names = (word: string | undefined) => contentWords(word ?? '').some((w) => words.has(w));
  return asked.split(CLAUSE).some((clause) => {
    const said = [...clause.matchAll(/[\p{L}\p{N}'’-]+/gu)];
    return said.some((m, i) => {
      if (!names(m[0])) return false;
      const before = clause.slice(0, m.index);
      const next = said[i + 1]?.[0];
      const ofAnother = contentWords(next ?? '').length > 0 && !names(next);
      return NOT_THERE.test(before) || (NONE_OF.test(before) && !ofAnother);
    });
  });
}

const THE_SHOT = '(?:this|it|the\\s+(?:shot|scene|action|beat|moment|whole\\s+thing)|everything|everyone)';
/** Where in the picture, which is no other place ("move it to the left"). */
const IN_THE_PICTURE =
  '(?:left|right|front|back|side|cent(?:er|re)|middle|foreground|background|edge|top|bottom|start|end|beginning)';
const MOVES = new RegExp(
  `\\b(?:(?:move|shift|relocate|transfer)\\s+${THE_SHOT}\\s+(?:to|into|outside|elsewhere|somewhere|outdoors|indoors)` +
    `|(?:set|stage|play)\\s+${THE_SHOT}\\s+(?:in|at|on|inside|outside|elsewhere|somewhere|outdoors|indoors))\\b` +
    `(?!\\s+(?:the\\s+)?(?:\\w+\\s+)?${IN_THE_PICTURE}\\b)`,
  'i',
);

/** Whether `asked` takes the shot to another place than `place`: "Move this to the vault", never "to the lobby". */
export function movesElsewhere(asked: string, place: string): boolean {
  const words = new Set(contentWords(place));
  return asked.split(CLAUSE).some((clause) => {
    const m = MOVES.exec(clause);
    return m !== null && !contentWords(clause.slice(m.index + m[0].length)).some((w) => words.has(w));
  });
}
