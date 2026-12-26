import { avoidWords } from './anachronism.ts';
import { JOINING_WORDS } from './rules.ts';

/**
 * Whether someone's own words about a beat want a thing or a place gone from it (KI-977). Any word of the place was
 * taken for that, so "Show three hostages in the lobby, not two" left the shot with no place at all, and "Move this to
 * the vault" put the bank lobby back under the vault's words. What is read is the word that takes it away, right
 * before its name (or "should go" right after it), never the name alone.
 */

/** A clause: what one part of a sentence takes away is not taken from the next ("in the lobby, not two"). */
const CLAUSE = /[.;:,!?()\n—–]+|\s(?:but|and\s+then)\s/i;
const WORDS = /[\p{L}\p{N}'’-]+/gu;
const HOLDER = '(?:(?:the|an?|any|this|that|his|her|their|its|our|some|more)\\s+)?';
/**
 * Up to two words that describe the thing ("the old bank lobby"): never one that leads to something else, and never
 * what is not done to it ("do not change this quay" keeps the quay).
 */
const DESCRIBED =
  '(?:(?!(?:in|on|at|by|to|from|of|for|with|near|behind|under|over|and|or|the|an?|is|are|be|this|that|his|her|their' +
  '|its|leave|change|touch|move|alter|lose|remove|drop|cut|replace|swap)\\b)' +
  "[\\w'’-]+\\s+){0,2}";
const AT = '(?:(?:in|on|at|inside|near|by|to)\\s+)?';
const SHOWN =
  '(?:(?:show|use|see|need|want|set|stage|place|play|keep|be|have|stay|stand|happen)(?:\\s+(?:it|this|them))?\\s+)?';
const NOT = "(?:not|never|cannot|\\w+n['’]t)";
/** "I can't see the lobby" asks for more of it. */
const NOT_THERE = new RegExp(
  `\\b(?!can(?:no|['’])t\\s+see\\b)(?:${NOT}|no\\s+longer)\\s+${SHOWN}${AT}${HOLDER}${DESCRIBED}$`,
  'i',
);
/** "Out of the lobby", "instead of the lobby"; "do not take him out of the lobby" leaves him in it. */
const AWAY_FROM = new RegExp(
  `(?<!\\b${NOT}\\s.*)\\b(?:away\\s+from|out\\s+of|instead\\s+of|rather\\s+than|anywhere\\s+but)\\s+` +
    `${AT}${HOLDER}${DESCRIBED}$`,
  'i',
);
/** "Do not drop the quay" asks for the opposite of "drop the quay". */
const UNLESS_NOT = `(?<!\\b${NOT}\\s+)`;
/** What takes a thing away by its own name. */
const NONE_OF = new RegExp(
  `\\b(?:no|without|${UNLESS_NOT}(?:remove|drop|lose|cut|leave\\s+out|get\\s+rid\\s+of|replace|swap|exchange))` +
    `\\s+${HOLDER}${DESCRIBED}$`,
  'i',
);
/** "Change the quay to the office", never "to look darker": what it becomes is named like a thing. */
const CHANGES = new RegExp(`${UNLESS_NOT}\\b(?:change|switch)\\s+${HOLDER}${DESCRIBED}$`, 'i');
const INTO = /^\s+(?:to|into|for)\s+(?=(?:(?:the|an?|this|that|his|her|their|its|our)\s|CS\d))/i;
/** "The quay should go": said of the thing its clause begins with, never of a man on it. */
const BEGINS = new RegExp(`^\\s*${HOLDER}${DESCRIBED}$`, 'i');
const SHOULD_GO =
  /^\s+(?:should|must|can|has\s+to|needs?\s+to)\s+(?:go(?=\s*$|\s+(?:away|now|please)\b)|be\s+(?:gone|removed|cut)\b)/i;

/** What may stand after a thing's name and is no other thing: "not in the lobby this time", "not on the quay now". */
const NO_THING = new RegExp(
  '^(?:the|this|that|these|those|his|her|their|its|our|any|all|both|he|she|they|you|and|nor|now|then|than|today|again' +
    '|yet|still|instead|please|either|too|also|just|only|ever|once|anymore|here|there|because|since|when|while|where' +
    '|who|which|until|before|after|during|with|without|for|from|though|are|was|were|has|have|had|should|must|can' +
    '|could|would|will|looks?|needs?)$',
  'i',
);

/** "Cut the lobby shot shorter": the shot is another thing too. */
const A_SHOT = /^(?:shots?|scenes?|pictures?|images?)$/i;

const contentWords = (text: string): string[] => avoidWords(text).filter((w) => !JOINING_WORDS.has(w));

/** Whether `asked` takes away anything that `what` (a place's name, or its description) is told in. */
export function takesAway(asked: string, what: string): boolean {
  const words = new Set(contentWords(what));
  if (!words.size) return false;
  const names = (word: string) => contentWords(word).some((w) => words.has(w));
  return asked.split(CLAUSE).some((clause) => {
    const said = [...clause.matchAll(WORDS)];
    return said.some((m, i) => {
      if (!names(m[0])) return false;
      const next = said[i + 1]?.[0] ?? '';
      // "No bank sign", "don't show the quay workers yet": the other thing goes, and the place stays.
      const noun = A_SHOT.test(next) || (contentWords(next).length > 0 && !NO_THING.test(next));
      if ((noun || /['’]s?$/.test(m[0])) && !names(next)) return false;
      const before = clause.slice(0, m.index);
      const after = clause.slice(m.index + m[0].length);
      if ([NOT_THERE, AWAY_FROM, NONE_OF].some((re) => re.test(before))) return true;
      if (BEGINS.test(before) && SHOULD_GO.test(after)) return true;
      const into = CHANGES.test(before) ? INTO.exec(after) : null;
      return into !== null && anotherPlace(after.slice(into[0].length), words);
    });
  });
}

const THE_SHOT =
  '(?:this|it|(?:the|this)\\s+(?:shot|scene|action|beat|moment|whole\\s+(?:thing|scene))|everything|everyone)';
const OUT = '(?:outside|elsewhere|somewhere|outdoors|indoors)';
const MOVES = new RegExp(
  `${UNLESS_NOT}\\b(?:(?:move|shift|relocate|transfer)\\s+${THE_SHOT}(?:\\s+(?:back|over))?` +
    `(?:\\s+(?:out\\s+of|(?:away\\s+)?from)(?:\\s+[\\w'’-]+){1,4}?)?\\s+(?:to|into|${OUT})` +
    `|(?:set|stage)\\s+${THE_SHOT}\\s+(?:in|at|on|inside|${OUT})` +
    // "Play it on his face", "on the gun": what is looked at, and no place.
    `|play\\s+${THE_SHOT}\\s+(?:in|at|inside|${OUT}))\\b`,
  'i',
);
const OUTSIDE = new RegExp(`\\b${OUT}$`, 'i');
/**
 * What the words after "set it in", "move it to" may name that is no other place, by the last of them: when, in what
 * weather or light, how, how it is framed, or where in the picture. "Set the scene at night" and "Move it into
 * close-up" left the shot with no place.
 */
const NO_PLACE = new RegExp(
  "^(?:\\d[\\w'’-]*|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|same|him|her|them|me|us" +
    "|[\\w-]*(?:time|day|night|noon|light|motion)s?|morning|evening|dawn|dusk|sunrise|sunset|o['’]clock" +
    '|spring|summer|autumn|fall|winter|christmas|easter|january|february|march|april|may|june|july|august|september' +
    '|october|november|december|(?:twen|thir|for|fif|six|seven|eigh|nine)ties|early|late|past|present|future|war' +
    '|(?:moment|minute|second|hour|week|month|season|year|decade|age|era)s?|centur(?:y|ies)' +
    '|rain|snow|fog|mist|wind|sun|sunshine|cold|heat|weather|[\\w-]*storm' +
    '|[\\w-]*dark(?:ness)?|shadows?|silhouettes?|glow|colou?rs?|black|white|sepia|fire|flames' +
    '|slow-?mo|(?:half|full|double|normal)|[\\w-]*speed|pace|tempo|rhythm|reverse|silence|quiet|detail|style|tone' +
    '|mood|way|manner|order|parallel|unison|rows?|circles?|lines?|words?|sentences?|parts?|steps?' +
    '|close-?ups?|up|[\\w-]*shots?|wide|tight|medium|angles?|views?|perspective|level|height|distance|profile' +
    '|focus|frames?|framing|pictures?|images?|takes?|cuts?|zoom|scenes?|beats?|story|film|video' +
    '|faces?|eyes?|hands?|fingers?|mouth|head|feet|reactions?|expressions?|smile|gaze' +
    '|left|right|front|back|sides?|cent(?:er|re)|middle|foreground|background|edges?|corners?|top|bottom|start|end' +
    '|beginning)$',
  'i',
);
/** Parts of the place it is in: "move it to the counter", but "the door of the vault" is at the vault. */
const IN_THE_ROOM = /^(?:counter|windows?|doors?|doorway|desk|table|stairs|wall|floor|bench|chair|bed)$/i;
/** Where a phrase that names a thing or a place ends. */
const ENDS = new RegExp(
  '^(?:of|in|on|at|by|to|from|for|with|without|near|behind|under|over|above|below|beside|between|inside|through' +
    '|across|against|along|around|before|after|during|until|while|when|where|who|which|as|and|or|so|because|since' +
    '|not|the|an?|this|that|these|those|his|her|their|its|our|my|is|are|was|he|she|they|it|you|we)$',
  'i',
);
const OPENS = /^(?:the|an?|this|that|these|those|his|her|their|its|our|my)$/i;
const ADDED = /^(?:instead|please|now|again|too|also|maybe|perhaps|rather|already|more|slightly|entirely|completely)$/i;

/** The word a phrase is about ("the old bank vault at night": "vault"), and the word that ends the phrase. */
function headOf(phrase: string): { head: string; then: string } {
  const words: string[] = [];
  let then = '';
  for (const [w] of phrase.matchAll(WORDS)) {
    if (!words.length && OPENS.test(w)) continue;
    if (ENDS.test(w)) {
      then = w;
      break;
    }
    words.push(w);
  }
  while (ADDED.test(words.at(-1) ?? '')) words.pop();
  // "Paris 1973" is Paris, and "late 1973" is late.
  while (words.length > 1 && /^\d/.test(words.at(-1)!)) words.pop();
  return { head: words.includes('same') ? 'same' : (words.at(-1) ?? ''), then };
}

/** Whether `phrase` names a place, and another one than `words` tell. */
function anotherPlace(phrase: string, words: ReadonlySet<string>): boolean {
  const { head, then } = headOf(phrase);
  if (!head || NO_PLACE.test(head) || (IN_THE_ROOM.test(head) && !/^(?:of|in)$/i.test(then))) return false;
  return !contentWords(phrase).some((w) => words.has(w));
}

/** Whether `asked` takes the shot to another place than `place`: "Move this to the vault", never "to the lobby". */
export function movesElsewhere(asked: string, place: string): boolean {
  const words = new Set(contentWords(place));
  return asked.split(CLAUSE).some((clause) => {
    const m = MOVES.exec(clause);
    if (!m) return false;
    const to = clause.slice(m.index + m[0].length);
    return anotherPlace(to, words) || (OUTSIDE.test(m[0]) && !headOf(to).head);
  });
}
