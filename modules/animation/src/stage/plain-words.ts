/**
 * What a new person, thing, place or pose is drawn from, without the words that would put writing into the picture
 * (KI-978, SW-200). A picture model letters what it is told to letter, so the plan's descriptions were searched for
 * words such as "letter", "badge", "number" or "text", and whatever held one was thrown out: the whole thing or place,
 * or a person's whole garment. But the art director is told to ask for no text, so a careful answer says "a white and
 * blue police helicopter, no lettering", and lost the helicopter for it. Here only the wording goes:
 *
 *  - wording that only denies writing ("no lettering", "without badges or numbers", "and no text"): the drawing's own
 *    prompt already asks for none;
 *  - wording that dictates writing, from its connecting word on (words in quotes, a clock time, "reading WANTED",
 *    "marked SR 45", "with rows of numbers", "with gold lettering across the window").
 *
 * A plain thing is never cut for its name: a letter, an envelope, a label, a badge, a newspaper can be drawn blank.
 * Only on a channel with staging rules; every other channel's words are checked as they always were (plan.ts).
 */

/** Marks a place where dictated writing was cut, until its clause has been looked at (WRITTEN_THING). */
const CUT = '\u0001';

/** What is written on a thing, never a thing of its own; "a writing desk" and "a number plate" are things. */
const WRITTEN =
  '(?:texts?(?!\\s+messages?\\b)|lettering|writings?(?!\\s+(?:desks?|tables?|pads?|cases?|sets?|in|at|to|with)\\b)' +
  '|handwriting|words?|wording|numbers?(?!\\s+(?:plates?|one|two|three|four|five)\\b)|numerals?|digits?|inscriptions?' +
  '|headlines?|captions?|slogans?|logos?|initials|name ?tags?|brand names?|scribbles?)\\b';
/** What "no …" and "without …" deny when they deny writing: there a letter, a badge or a sign is writing. */
const DENIED =
  `(?:${WRITTEN}|(?:letters?|labels?|signs?|signage|badges?|marks?|markings?|insignia|emblems?|branding` +
  '|name ?plates?|prints?|symbols?)\\b)(?:\\s+(?:patch(?:es)?|stickers?|tags?|marks?)\\b)?';
/** "no signs of life", "no marks of violence" and "a large number of people" say nothing of writing. */
const NOT_OF = '(?!\\s+of\\b(?!\\s+any\\b))';
/** Words that join two parts of a phrase: never read as describing the noun after them. */
const JOIN = '(?:and|or|nor|but|with|without|of|from|in|on|at|by|to|for|as|while|no)\\b';
/** Where a phrase that says what the writing is on ("on the left sleeve") ends. */
const STOP = `(?:${JOIN}|(?:an?|the|above|across|along|around|behind|below|beside|near|next|over|under)\\b)`;
const OWN = '(?:the|its|his|her|their|each|both|one|either|any)';
/** "it", "the chest", "the front of his jacket". */
const SPOT =
  `(?:(?:it|them|anything)\\b|${OWN}(?:\\s+(?!${STOP})[\\w-]+){1,3}` +
  `(?:\\s+of\\s+(?:(?:it|them)\\b|${OWN}\\s+[\\w-]+))?)`;

const DENY = '(?:with\\s+no|without|free\\s+(?:of|from)|and\\s+no|no)';
/** Up to three describing words before what is denied ("no visible lettering", "without his usual badge"). */
const DESCRIBED = `(?:(?!${JOIN})[\\w'’-]+\\s+){0,3}?`;
const PLAINLY =
  '(?:(?:any|an?|visible|readable|legible|printed|written|painted|other|real|brand|single|the|its|his|her|their)' +
  '\\s+){0,2}';
const SEPARATOR = '(?:\\s*,\\s*(?:(?:or|and|nor)\\s+)?|\\s+(?:or|and|nor)\\s+|\\s*/\\s*)';
/** Where, or how surely, there is none: "on it", "on the walls", "anywhere", "of any kind". */
const NOWHERE = `(?:\\s+(?:at\\s+all|anywhere|whatsoever|visible|shown|of\\s+any\\s+kind|(?:on|across)\\s+${SPOT}))*`;
const ALSO_DENIED = `(?:${SEPARATOR}(?:(?:no|without)\\s+)?${PLAINLY}${DENIED}${NOT_OF})*`;
const DENIAL = new RegExp(`\\b(${DENY})\\s+${DESCRIBED}${DENIED}${NOT_OF}${ALSO_DENIED}${NOWHERE}`, 'gi');
/** "no people or text": the people are denied with the writing, and stay denied without it. */
const DENIED_WITH = new RegExp(
  `(\\b(?:no|without)\\s+(?!${JOIN})[\\w-]+(?:\\s*,\\s*(?!${JOIN})[\\w-]+){0,3})` +
    `((?:${SEPARATOR}${PLAINLY}${DENIED}${NOT_OF})+${NOWHERE})`,
  'gi',
);
const DENIES_WRITING = new RegExp(`^(?:no|without)\\s+${DENIED}`, 'i');
const NOTHING_WRITTEN = new RegExp(
  `\\b(?:with\\s+|and\\s+)?nothing\\s+(?:is\\s+)?(?:written|printed)\\b${NOWHERE}`,
  'gi',
);

/** The connecting words of dictated writing: what follows them is written on the thing before them. */
const SAYS =
  '(?:(?:that|which)\\s+(?:reads?|says?|spells?)|reading|reads|saying|says|spelling|marked|labelled|labeled|titled' +
  '|entitled|stamped|printed|emblazoned|inscribed|engraved|embroidered|lettered|numbered)';
const HAS =
  '(?:(?:(?:marked|printed|painted|stamped|covered|filled|embroidered|engraved|decorated)\\s+(?:with|in)|full\\s+of' +
  '|with|bearing|showing|displaying|carrying|featuring|having|and|of)\\s+)';
/** Where the writing is, and what it is written in ("on the chest", "painted across the window", "in red letters"). */
const ON_IT =
  '(?:\\s+(?:(?:(?:written|painted|printed|stitched|sewn|embroidered)\\s+)?' +
  `(?:on|across|over|along|around|above|down)\\s+${SPOT}` +
  `|in\\s+(?:(?!${JOIN})[\\w-]+\\s+){0,3}(?:letters|lettering|capitals|type|print|ink|writing)\\b))*`;
/** Things that carry a word: "a crate marked fragile" dictates one, "a man reading a book" does not. */
const CARRIER =
  '(?:posters?|signs?|\\w*cards?|labels?|badges?|banners?|placards?|\\w*boards?|plates?|plaques?|tags?|notes?' +
  '|notices?|letters?|envelopes?|pages?|\\w*papers?|magazines?|\\w*books?|folders?|files?|documents?|screens?' +
  '|monitors?|stickers?|sash(?:es)?|caps?|hats?|helmets?|(?:t-)?shirts?|jackets?|vests?|jumpsuits?|doors?|windows?' +
  '|vans?|cars?|trucks?|lorry|lorries|bus(?:es)?|crates?|\\w*box(?:es)?|cases?|bags?|sacks?|bottles?|tins?|jars?' +
  '|clocks?|\\w*watch(?:es)?|radios?|buttons?|stamps?|tickets?|coins?|maps?|calendars?|headlines?)';
/** What is said, in capitals or figures: "WANTED", "SR 45", "Bank of Sweden". */
const NAMED = "[A-Z0-9][\\w&.'’/-]*";
const SAID = `(?:${NAMED}(?:\\s+(?:(?:of|the|and|&)\\s+)?${NAMED}){0,7})`;
/** What ends a phrase said without quotes: the end of its clause, or the picture's next thing ("… and a counter"). */
const NEXT_THING =
  '(?=\\s*(?:$|[,;.()\\u0001])|\\s+(?:and|with|beside|behind|next\\s+to|in|on|under|above|near|at)\\s+' +
  '(?:an?|the|his|her|its|their|two|three|four|some|several)\\b)';
/** Never after an article ("a printed Paisley shawl") or a person ("a man reading The Times"). */
const NOT_SAID_BY =
  '(?<!\\b(?:an?|the|his|her|its|their|and|while|is|are|sits?|stands?|sitting|standing|man|woman|person|boy|girl))';
const DICTATES = new RegExp(`(?<=[\\w)])${NOT_SAID_BY}\\s+${SAYS}\\s+${SAID}${ON_IT}`, 'g');
const DICTATES_ON = new RegExp(
  `(?<=\\b${CARRIER})\\s+${SAYS}\\s+(?!(?:with|by|in|on|off|out|for|from|up|down|and|as|to|at)\\b)` +
    `[^,;.()\\u0001]{1,120}?${NEXT_THING}${ON_IT}`,
  'gi',
);
const AM_PM = '(?:am|pm|a\\.m\\.|p\\.m\\.)';
/** A clock time, with the word that shows it ("showing 04:43", "at 9 am"). */
const TIME = new RegExp(
  '(?:\\s*\\b(?:(?:that|which)\\s+(?:shows|reads)|showing|shows|reading|reads|(?:set|stopped|stuck)\\s+(?:to|at)' +
    '|pointing\\s+to|striking|marking|at)\\s+(?:exactly\\s+|about\\s+|the\\s+time\\s+)?)?' +
    `\\b(?:\\d{1,2}:\\d{2}(?:\\s*${AM_PM})?|\\d{1,2}(?:\\.\\d{2})?\\s*(?:${AM_PM}|o['’]clock))(?![\\w:])`,
  'gi',
);
/** What may stand after writing's own name; before another noun it only describes that one ("a word processor"). */
const NOT_A_PART =
  '(?=\\s*(?:$|[,;.:()\\u0001])|\\s+(?:above|across|along|and|around|at|below|by|covering|down|for|from|in|of|on|or' +
  '|over|painted|printed|running|stitched|that|under|which|with)\\b)';
const NOT_ING = `(?:(?!${JOIN}|\\w+ing\\b)[\\w'’-]+\\s+)`;
/** "with rows of numbers", "and a name tag", "covered in writing", ", gold lettering on the glass". */
const WITH_WRITING = new RegExp(
  `(^|[,;(]\\s*|\\.\\s+|\\b${HAS})${NOT_ING}{0,4}?` +
    `(?:(?:rows?|lines?|pages?|lots?|columns?|strings?|bits?)\\s+of\\s+${NOT_ING}{0,2})?` +
    `${WRITTEN}${NOT_OF}(?:\\s+${SAID})?${NOT_A_PART}${ON_IT}`,
  'g',
);
/** Letters are post, unless they are said to be painted on something ("gold letters across the window"). */
const PAINTED_LETTERS = new RegExp(
  `(^|[,;(]\\s*|\\.\\s+|\\b(?:${HAS}|in\\s+))${NOT_ING}{0,3}?` +
    `(?:(?:block|capital|neon|raised|stencil(?:l?ed)?|painted|printed)\\s+letters\\b(?:\\s+${SAID})?` +
    `|letters\\s+${SAID}` +
    '|(?:bold|gold(?:en)?|brass|silver|large|big|huge|red|white|black|blue|yellow|green)\\s+letters' +
    '(?=\\s+(?:across|over|along|spelling|on\\s+(?:the|its|his|her|their)\\s+' +
    `(?!(?:table|desk|floor|counter|shelf|tray|ground|lap)\\b))))${ON_IT}`,
  'g',
);
/** "number 9", "no. 9", "#9" as a part of a thing that stays ("a red number 9 jersey"). */
const NUMBERED = /(?:\bnumbers?\s+|\bno\.\s*|\bnr\.?\s*|#)\d+\b/gi;

const DOUBLE = '(?<!\\d)["“”][^"“”]{1,160}["“”]';
/** Single quotes, never an apostrophe: "the robbers' van", "the '70s", "rock 'n' roll". */
const SINGLE =
  "(?<=^|[\\s(\\u0001])['‘](?!\\d0s\\b|n['’]|til\\b|em\\b)[^'‘’\\s]" +
  "(?:[^'‘’]|['’](?=\\w)){0,160}['’](?=$|[\\s.,;:)])";
const QUOTED = `(?:${DOUBLE}|${SINGLE})`;
const QUOTES = `${QUOTED}(?:\\s*(?:,|and|or|&)?\\s*${QUOTED})*`;
/** Quoted words that describe the thing after them ('a "WANTED" poster'): the thing stays. */
const QUOTED_OF = new RegExp(
  `${QUOTES}(?=\\s+(?!(?:${STOP}|(?:down|hanging|pinned|held|painted|printed|written|stitched)\\b))[a-z])`,
  'g',
);
/** Quoted words with the words that put them there ("reading 'The review'", 'with the word "POLICE" on the back'). */
const DICTATES_QUOTED = new RegExp(
  `(?:\\s*\\b(?:${SAYS}\\s+|${HAS}))?(?:(?:the|an?|its|his|her|their)\\s+)?` +
    '(?:(?:painted|printed|large|big|bold)\\s+)?' +
    '(?:(?:words?|text|title|name|message|letters|caption|headline|slogan|number|logo|initials|inscription|numerals)' +
    `\\s+)?(?:${SAYS}\\s+)?${QUOTES}${ON_IT}`,
  'gi',
);
/** A name for someone or something, in quotes and small letters: 'the "boss" of the gang'. */
const NICKNAME = new RegExp(
  `(\\b(?:the|an?|his|her|their|so-called)\\s+)["“‘']([a-z][a-z -]{1,30})["”’']` +
    '(?=\\s*(?:$|[.,;)])|\\s+(?:of|who|with|in|on|at|and)\\b)',
  'g',
);

/** Things made to be written on, and nothing else: without its time, "a wall clock" is still painted with figures. */
const WRITTEN_THING = new RegExp(
  '^(?:(?:an?|the|one|two|three|some|his|her|its|their)\\s+)?' +
    "(?:(?!\\w+ing\\b|and\\b|with\\b|of\\b|on\\b|in\\b|at\\b)[\\w'’-]+\\s+){0,5}?" +
    "\\w*(?:clocks?|watch(?:es)?|newspapers?|cards?|placards?)(?:\\s+(?:on|in|at|around)(?:\\s+[\\w'’-]+){1,3})?$",
  'i',
);
/** What a cut leaves hanging: the words that joined it to the rest of its clause. */
const LEFT_AT_END = new RegExp(
  '(?:[\\s,]+(?:with|and|or|nor|but|of|by|from|an?|the|its|his|her|their|in|on|at|reading|showing|bearing|marked' +
    '|carrying|displaying))+$',
  'i',
);
const LEFT_AT_START = /^(?:(?:and|or|nor|but)\s+)+/i;
/** "two lines of writing on a wall" leaves the wall: the word that said where the writing was goes with it. */
const LEFT_PLACE = new RegExp(
  `^\\s*${CUT}\\s*(?:on|in|at|over|above|below|across|along|around|under|behind|beside)\\s+`,
  'i',
);

export interface PlainWords {
  /** The words to draw from: empty where nothing drawable is left, the text as it was where nothing was cut. */
  text: string;
  /** What was cut, for the notes; empty: nothing. */
  cut: string[];
}

const squeezed = (x: string) => x.replace(/\s+/g, ' ').trim();
const AND = /^\s*,?\s*\band\s+/i;

/**
 * The words that join what stands after a cut to what stood before it, and how much of `rest` they stand for: "with no
 * signs and a long counter" is "with a long counter".
 */
function rejoined(joined: string, rest: string): { keep: string; skip: number } {
  const and = AND.exec(rest);
  const has = /^(?:with|bearing|showing|displaying|carrying|featuring|having)\b/i.test(joined);
  if (!and || !has) return { keep: '', skip: 0 };
  const ownWord = /^(?:no|with|without)\b/i.test(rest.slice(and[0].length));
  return { keep: ownWord ? ' ' : ` ${joined.split(/\s+/)[0]!} `, skip: and[0].length };
}

/** `text` without every match of `re`; `on` says what is put in a match's place and how much after it goes too. */
function replacedAll(
  text: string,
  re: RegExp,
  on: (m: RegExpExecArray, rest: string) => { put: string; skip: number },
): string {
  let built = '';
  let from = 0;
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const end = m.index + m[0].length;
    const { put, skip } = on(m, text.slice(end));
    built += text.slice(from, m.index) + put;
    from = end + skip;
    re.lastIndex = from;
  }
  return built + text.slice(from);
}

function withoutDenials(text: string, cut: string[]): string {
  const first = text.replace(NOTHING_WRITTEN, (all) => {
    cut.push(squeezed(all));
    return '';
  });
  // The first of a list may be writing itself ("no text, letters or labels"): that whole list goes, below.
  const second = first.replace(DENIED_WITH, (all: string, kept: string, gone: string) => {
    if (DENIES_WRITING.test(kept)) return all;
    cut.push(squeezed(gone.replace(/^[\s,]*(?:(?:or|and|nor)\s+)?/i, '')));
    return kept;
  });
  return replacedAll(second, DENIAL, (m, rest) => {
    cut.push(squeezed(m[0]));
    const joined = m[1]!.toLowerCase().replace(/\s+/g, ' ');
    // Something else is denied with it ("no text or people", "no signs, people or cars"), and stays denied.
    const also =
      /^\s*,?\s*\b(?:or|nor)\s+/i.exec(rest) ??
      /^\s*,\s*(?=[\w-]+(?:\s+[\w-]+)?(?:\s*,\s*[\w-]+)*\s*,?\s+(?:or|nor)\s)/i.exec(rest);
    if (also) return { put: `${joined} `, skip: also[0].length };
    const { keep, skip } = joined === 'with no' ? rejoined('with', rest) : { keep: '', skip: 0 };
    return { put: keep, skip };
  });
}

function withoutDictated(text: string, cut: string[]): string {
  const gone = (all: string): string => {
    cut.push(squeezed(all.replace(/^[\s,;.(]+/, '')));
    return CUT;
  };
  let out = text.replace(QUOTED_OF, (all) => {
    cut.push(squeezed(all));
    return '';
  });
  for (const re of [DICTATES_QUOTED, TIME, DICTATES_ON, DICTATES]) out = out.replace(re, gone);
  for (const re of [WITH_WRITING, PAINTED_LETTERS]) {
    out = replacedAll(out, re, (m, rest) => {
      const joined = m[1] ?? '';
      gone(m[0]);
      if (!/\w/.test(joined)) return { put: `${joined}${CUT}`, skip: 0 };
      const { keep, skip } = rejoined(joined, rest);
      return { put: `${CUT}${keep}`, skip };
    });
  }
  return out.replace(NUMBERED, gone);
}

/** A clause after its cuts: no word left hanging; empty where its own thing is made to be written on, and was to be. */
function tidyClause(clause: string): string {
  let c = squeezed(clause.replace(LEFT_PLACE, '').replaceAll(CUT, ' '))
    .replace(/\(\s*\)/g, '')
    .replace(/\s+([:)])/g, '$1');
  for (let was = ''; was !== c; ) {
    was = c;
    c = c.replace(LEFT_AT_END, '').replace(LEFT_AT_START, '').replace(/^[\s:–—-]+|[\s:–—-]+$/g, '');
  }
  return clause.includes(CUT) && WRITTEN_THING.test(c) ? '' : c;
}

function tidied(text: string): string {
  const sentence = (x: string): string => {
    const end = /[.!?]+\s*$/.exec(x)?.[0] ?? '';
    const kept = x.slice(0, x.length - end.length).split(',').map(tidyClause).filter(Boolean).join(', ');
    return kept && kept + end.trim();
  };
  const part = (x: string) => x.split(/(?<=[.!?])\s+/).map(sentence).filter(Boolean).join(' ');
  return text.split(';').map(part).filter(Boolean).join('; ');
}

/** How often a text is gone over at most: one cut can bring another together ("with a name tag and a number"). */
const PASSES = 4;

/**
 * A description without the wording that denies writing or dictates it (see the top of this file). After a dictated
 * wording is cut, a clause whose own thing is made to be written on goes with it ("a wall clock showing 04:43"). An
 * empty `text`: nothing drawable is left, and the caller says what is drawn instead.
 */
export function plainWords(text: string): PlainWords {
  const cut: string[] = [];
  let now = text.trim().replace(NICKNAME, '$1$2');
  for (let i = 0; i < PASSES; i++) {
    const before = cut.length;
    const next = withoutDictated(withoutDenials(now, cut), cut);
    if (cut.length === before) break;
    now = tidied(next);
  }
  return { text: now, cut };
}
