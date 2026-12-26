/**
 * What a new person, thing, place or pose is drawn from, without the words that would put writing into the picture
 * (KI-978, SW-200). A picture model letters what it is told to letter, so the plan's descriptions were searched for
 * words such as "letter", "badge", "number" or "text", and whatever held one was thrown out: the whole thing or place,
 * or a person's whole garment. But the art director is told to ask for no text, so a careful answer says "a white and
 * blue police helicopter, no lettering", and lost the helicopter for it. Here only the wording goes:
 *
 *  - wording that only denies writing ("no lettering", "without badges or numbers", "and no text"), with the places it
 *    names ("on the tail, doors or belly"): the drawing's own prompt already asks for none;
 *  - wording that dictates writing, from its connecting word on (words in quotes, a clock time, "reading WANTED",
 *    "marked SR 45", "with rows of numbers", "with gold lettering across the window").
 *
 * A plain thing is never cut for its name: a letter, an envelope, a label, a badge, a newspaper can be drawn blank.
 * What a person does stays as far as its words tell it apart: "writing on a notepad", "dials a number" and "reading
 * Aftonbladet" are poses (`of`: 'person').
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
/** Where a clause, or a part of one that says where the writing is, ends. */
const CLAUSE_END = '\\s*(?:$|[,;.()\\u0001])';
/** Where a phrase that says what the writing is on ("on the left sleeve") ends. */
const STOP =
  `(?:${JOIN}|(?:an?|the|above|across|against|along|among|around|behind|below|beside|between|inside|into|near|next` +
  '|onto|outside|over|through|under|that|which|who|where|is|are)\\b)';
/** How a thing is worn, stands or is filled ("worn open", "parked outside a bank"): it says nothing of its writing. */
const ARRANGED =
  '(?:full\\s+of\\b|(?:showing|displaying|facing|holding|carrying|covering)\\b' +
  '|left\\s+(?:on|in|at|by|open|outside|behind)\\b' +
  '|(?:(?:half|wide)\\s+)?open\\s+(?:at|on|over|to)\\b|(?:worn|parked|hanging|hung|pinned|nailed|screwed' +
  '|taped|glued|stuck|tied|strapped|slung|draped|tucked|leading|standing|lying|leaning|resting|sitting|propped|placed' +
  '|stacked|piled|held|driving|waiting|covered|filled|wrapped|surrounded|pulled|pushed|turned|rolled|thrown|moored' +
  '|mounted|bolted|buttoned|zipped|tilted|lined)' +
  `(?=${CLAUSE_END}|\\s+(?:${STOP}|(?:open|loose|loosely|backwards?|sideways|low|high|half|up|down|back|past|away` +
  '|there|nearby|upside|crooked)\\b)))';
const OWN = '(?:the|its|his|her|their|each|both|one|either|any)';
const WORD = "[\\w'’-]+";
/** "it", "the chest", "the front of his jacket", "any of the screens". */
const SPOT =
  '(?:(?:it|them|anything(?:\\s+(?:he|she|it|they)\\s+\\w+)?)\\b' +
  `|(?:(?:any|all|each|both|one|either)\\s+(?:of\\s+)?)?${OWN}\\s+(?!${STOP})${WORD}` +
  `(?:\\s+(?!${STOP}|${ARRANGED})${WORD}){0,2}(?:\\s+of\\s+(?:(?:it|them)\\b|${OWN}\\s+${WORD}))?)`;
/** Parts of clothes and of vehicles: "on the front and back" names two of them, never a second thing. */
const PART =
  '(?:front|back|rear|sides?|chest|breast|sleeves?|cuffs?|collar|shoulders?|arms?|legs?|pockets?|peak|brim|visor' +
  '|crown|tail|belly|nose|wings?|roof|hood|bonnet|bumpers?|doors?|lid|top|bottom|base|spine|cover|edges?|corners?)';
/** What may follow the last of them: "the sleeves rolled up" is how the sleeves are, not where the writing is. */
const PART_END = `(?=${CLAUSE_END}|\\s+(?:and|or|nor|with|over|under|worn)\\b)`;
const AND_PART =
  `(?:(?:\\s*,\\s*(?:${OWN}\\s+)?${PART})*(?:(?:\\s*,)?\\s+(?:and|or|nor)\\s+|\\s*/\\s*)(?:(?:on|across|over)\\s+)?` +
  `(?:${OWN}\\s+)?${PART}${PART_END})`;

/** What writing is put on a thing with: "painted across the door", "scribbled in red". */
const WRITES = '(?:(?:hand-?)?written|scribbled|scrawled|typed|lettered|chalked|spelled\\s+out|spelt\\s+out)';
const PUT =
  `(?:${WRITES}|painted|printed|stitched|sewn|embroidered|stamped|engraved|carved|scratched|sprayed|stencill?ed` +
  '|marked|inked|drawn|tattooed)';
/** What it is written or sewn in: "in red letters", "in white thread", "in pink icing". */
const WRITTEN_IN =
  '(?:letters|lettering|capitals|type|print|ink|writing|chalk|pencil|crayon|marker|paint|charcoal|icing|thread' +
  '|stitching)\\b';
const COLOUR =
  '(?:(?:dark|light|pale|bright|deep)\\s+)?(?:red|black|white|blue|green|yellow|orange|gold(?:en)?|silver|brass' +
  '|gr[ea]y|brown|pink|purple|navy|cream)';
/** Words that describe writing itself ("neat gold writing"), and never whoever writes. */
const DESCRIBES =
  `(?:${COLOUR}|big|small|large|huge|tiny|bold|thick|thin|tall|old|neat|messy|fine|curly|curved|fancy|ornate` +
  '|elegant|faded|faint|bright|dark|light|pale|glowing|neon|foreign|strange|printed|painted|raised|some|more)';

/** "A yellow vest marked POLICE over a dark blue uniform": what a thing is worn over is no place on it. */
const GARMENT =
  '(?:uniforms?|(?:t-)?shirts?|blouses?|jumpers?|sweaters?|jackets?|coats?|suits?|dress(?:es)?|overalls|jumpsuits?' +
  '|clothes|clothing|trousers|jeans|skirts?)';

const DENY = '(?:with\\s+no|without|free\\s+(?:of|from)|and\\s+no|no)';
/** Up to three describing words before what is denied ("no visible lettering", "without his usual badge"). */
const DESCRIBED = `(?:(?!${JOIN})[\\w'’-]+\\s+){0,3}?`;
const PLAINLY =
  '(?:(?:any|an?|visible|readable|legible|printed|written|painted|other|real|brand|single|the|its|his|her|their)' +
  '\\s+){0,2}';
const SEPARATOR = '(?:\\s*,\\s*(?:(?:or|and|nor)\\s+)?|\\s+(?:or|and|nor)\\s+|\\s*/\\s*)';
/** How surely there is none: "at all", "anywhere", "in the picture", "or the like". */
const SURELY = new RegExp(
  '^(?:\\s+(?:at\\s+all|anywhere(?:\\s+else)?|whatsoever|visible|shown|of\\s+any\\s+(?:kind|sort)' +
    `|(?:showing|to\\s+see)(?=${CLAUSE_END})` +
    `|to\\s+be\\s+(?:seen|read)|${PUT}(?=${CLAUSE_END})` +
    '|(?:in|above|around|behind|below|beside|between|inside|near|under)\\s+(?:it|them)' +
    '|in\\s+(?:any\\s+language|(?:the\\s+)?(?:picture|image|frame|scene|shot|view|sight|background)))' +
    '|(?:\\s*,)?\\s+or\\s+(?:the\\s+like|similar|such' +
    '|anything(?:\\s+(?:like\\s+(?:it|that)|similar|else|written))?))\\b',
  'i',
);
/** Nobody has writing on "people": in "no text on the walls or people" they are denied themselves. */
const PEOPLE =
  `(?:(?:${OWN}|other|real)\\s+)*(?:people|persons?|humans?|onlookers|bystanders|passers-?by|crowds?|anyone` +
  "|anybody)\\b(?!['’])";
/** A look of its own makes it a thing that is there: "a letter with no writing on blue paper" is on blue paper. */
const LOOK = `(?:${COLOUR}|plain|blank)\\b`;
const PLACE_NOUN = `(?!${STOP}|${OWN}\\b)${WORD}`;
const OR = '(?:(?:\\s*,)?\\s+(?:or|nor)\\s+|\\s*/\\s*)';
/**
 * "On the tail", "on screens", "on tie or lapel", "engraved on it": where the first of a list of places stands. "Above
 * the door" is one too: "a counter with no signs above the door" was left a counter above the door.
 */
const ON_PLACE = new RegExp(
  `^\\s+(?:above|over(?!\\s+(?:${WORD}\\s+){0,4}${GARMENT}\\b))\\s+${SPOT}` +
    `|^\\s+(?:(?:${PUT}\\s+)?(?:on|across)|${PUT}\\s+(?:in|into|over|along|around|above))\\s+` +
    '(?:(?:or|and)\\s+(?:around|above|below|near|in|inside|under|behind)\\s+)?' +
    `(?:${SPOT}|(?:${PART}|clothing|paper|screen)${PART_END}` +
    `|(?!${LOOK}|${STOP}|${PEOPLE})${WORD}(?=${CLAUSE_END}|${OR})` +
    `|(?!${LOOK}|${STOP}|${PEOPLE})(?:(?!${STOP}|${ARRANGED})${WORD}\\s+){0,2}` +
    `(?!${STOP}|${ARRANGED})[\\w-]*s\\b(?!['’]))`,
  'i',
);
/** A place between commas, only where the list ends in "or": "no badge on the cap, black boots" is no list. */
const LISTED =
  `(?!${PEOPLE}|${LOOK})(?:(?:on|across)\\s+)?(?:${OWN}\\s+)?${PLACE_NOUN}` +
  `(?:\\s+(?!${STOP}|${ARRANGED}|\\w+(?:ed|ing)\\b)${WORD})?`;
/** After "or" stands one more place, however it is said: "or belly", "or on the cap", "or a name on the back". */
const OR_PLACE = new RegExp(
  `^(?:(?:\\s*,\\s*${LISTED}){0,4}${OR}(?!${PEOPLE})` +
    '(?:(?:on|across|in|above|over|below|under|behind|around|inside)\\s+)?' +
    `(?:(?:an?|${OWN})\\s+(?:of\\s+the\\s+)?)?${PLACE_NOUN}(?:\\s+(?!${STOP}|${ARRANGED})${WORD}){0,2}` +
    `(?:\\s+of\\s+(?:${OWN}\\s+)?${WORD})?` +
    `|(?:\\s*,\\s*${LISTED}){1,4}(?=${OR}${PEOPLE}))`,
  'i',
);
/** After "and" may stand a thing that is there ("and black boots"): only parts, and what is said to be "on" too. */
const AND_PLACE = new RegExp(`^(?:${AND_PART}|(?:\\s*,)?\\s+and\\s+(?:on|across)\\s+${SPOT}${PART_END})`, 'i');
/** One bare word in a clause that only denies is a place as well: "no text on the screens and papers". */
const AND_BARE = new RegExp(`^\\s+and\\s+(?!${PEOPLE})${PLACE_NOUN}(?=${CLAUSE_END})`, 'i');

/** The words before the last place of a list: "on", ", doors or", "and on", "painted along". */
const LISTED_BY = new RegExp(
  '^(?:.*(?:\\b(?:or|nor|and)\\b|/))?\\s*' +
    `(?:${PUT}\\s+(?:in|into|over|along|around|above|on|across)\\b|(?:on|across|above|over)\\b)?\\s*`,
  'i',
);

/**
 * How much of what stands after a denial only says where there is none, the whole list of it ("on the tail, doors or
 * belly"). Only its first place was read, and the rest became something denied: "no text on the screens or papers" was
 * "no papers", and "no badges on the chest or sleeves" a uniform with no sleeves. `only`: its clause does nothing but
 * deny. `place`: the last one of its list; `from`: where the first one's own words begin.
 */
function nowhere(rest: string, only: boolean): { length: number; place: string; from: number } {
  let length = 0;
  let place = '';
  let from = 0;
  for (;;) {
    const left = rest.slice(length);
    const on = ON_PLACE.exec(left);
    const more = place ? (OR_PLACE.exec(left) ?? AND_PLACE.exec(left) ?? (only ? AND_BARE.exec(left) : null)) : null;
    const m = SURELY.exec(left) ?? on ?? more;
    if (!m) return { length, place, from };
    length += m[0].length;
    if (m !== on && m !== more) continue;
    const first = !place;
    place = m[0].replace(LISTED_BY, '');
    if (first) from = length - place.length;
  }
}

const ALSO_DENIED = `(?:${SEPARATOR}(?:(?:no|without)\\s+)?${PLAINLY}${DENIED}${NOT_OF})*`;
const DENIAL = new RegExp(`\\b(${DENY})\\s+${DESCRIBED}${DENIED}${NOT_OF}${ALSO_DENIED}`, 'gi');
/** "no people or text": the people are denied with the writing, and stay denied without it. */
const DENIED_WITH = new RegExp(
  `(\\b(?:no|without)\\s+(?!${JOIN})[\\w-]+(?:\\s*,\\s*(?!${JOIN})[\\w-]+){0,3})` +
    `((?:${SEPARATOR}${PLAINLY}${DENIED}${NOT_OF})+)`,
  'gi',
);
/**
 * The comma before the last thing denied with the writing. "No tie, jacket or badge" was left "no tie, jacket", which
 * asks for the jacket: it is "no tie or jacket" once the badge is cut. Only where the list goes on to an "or": in "no
 * hat, glasses, a badge on the lapel" the glasses are there, as the badge was.
 */
const LAST_OF_LIST = /\s*,\s*(?=[\w-]+$)/;
const ENDS_IN_OR = /(?:^|\s|,)(?:or|nor)\s|\//i;
const DENIES_WRITING = new RegExp(`^(?:no|without)\\s+${DENIED}`, 'i');
const NOTHING_WRITTEN = /\b(?:with\s+|and\s+)?nothing\s+(?:is\s+)?(?:written|printed)\b/gi;

/** The connecting words of dictated writing: what follows them is written on the thing before them. */
const SAYS =
  '(?:(?:that|which)\\s+(?:reads?|says?|spells?)|reading|reads|saying|says|spelling|marked|labelled|labeled|titled' +
  '|entitled|stamped|printed|emblazoned|inscribed|engraved|embroidered|lettered|numbered)';
const HAS =
  '(?:(?:(?:marked|printed|painted|stamped|covered|filled|embroidered|engraved|decorated)\\s+(?:with|in)|full\\s+of' +
  '|with|bearing|showing|displaying|carrying|featuring|having|and|of)\\s+)';
/** "A sign reading HELP over his head" is how somebody holds it. */
const OVER_HIM = '(?:over|above)\\s+(?:his|her|their|its)\\s+(?:heads?|shoulders?|face|eyes|mouth|knees?|lap)\\b';
/** Where the writing is, and what it is written in ("on the chest", "painted across the window", "in red letters"). */
const PLACED =
  `(?:\\s+(?:(?:${PUT}\\s+)?(?:(?!over\\s+${OWN}\\s+(?:(?!${STOP})${WORD}\\s+){0,3}${GARMENT}\\b|${OVER_HIM})` +
  `(?:on|across|over|along|around|above|down)\\s+${SPOT}${AND_PART}?|by\\s+hand\\b` +
  '|on\\s+top\\b(?!\\s+of)' +
  '|in\\s+(?:each|every|all)\\s+(?:\\w+\\s+)?corners?\\b' +
  `|in\\s+(?:(?!${JOIN})[\\w-]+\\s+){0,3}${WRITTEN_IN}` +
  // "In blue" goes with the words it colours: "a white van with the words POLICE in blue" was left a van in blue.
  `|in\\s+${COLOUR}(?:\\s+and\\s+${COLOUR})?` +
  `(?=${CLAUSE_END}|\\s+(?:(?:on|across|along|over|with|and|at)\\b|${ARRANGED})))` +
  `|${PUT}(?=${CLAUSE_END}|\\s+(?:on|across|over|in|and|with|at)\\b)` +
  `|(?:pinned|taped|clipped|attached|stuck|glued|tied|sewn|fixed)\\s+(?:to|on|onto)\\s+${SPOT}` +
  '|from\\s+(?:\\d+|zero|one)\\s+to\\s+\\w+))';
const ON_IT = `${PLACED}*`;
/** Where a thing that says something stands or hangs: "a poster reading WANTED on the wall" stays on the wall. */
const STANDS_ON =
  `(?:on|across|along|around|above|down)\\s+${OWN}\\s+(?:(?!${STOP})${WORD}\\s+){0,2}` +
  '(?:walls?|streets?|roads?|roadside|floors?|ground|pavement|tables?|desks?|counters?|shel(?:f|ves)|trays?|laps?' +
  '|knees?|heads?|bench(?:es)?|beds?|grass|square|beach|runway|quay|pier|bridge|trolley|corner(?!\\s+of))\\b';
const SAID_ON_IT = `(?:(?!\\s+${STANDS_ON})${PLACED})*`;
/** Things that carry a word: "a crate marked fragile" dictates one, "a man reading a book" does not. */
const CARRIER =
  '(?:posters?|signs?|\\w*cards?|labels?|badges?|banners?|placards?|\\w*boards?|plates?|plaques?|tags?|notes?' +
  '|notices?|letters?|envelopes?|pages?|\\w*papers?|magazines?|\\w*books?|folders?|files?|documents?|screens?' +
  '|monitors?|stickers?|sash(?:es)?|caps?|hats?|helmets?|(?:t-)?shirts?|jackets?|vests?|jumpsuits?|doors?|windows?' +
  '|vans?|cars?|trucks?|lorry|lorries|bus(?:es)?|crates?|\\w*box(?:es)?|cases?|bags?|sacks?|bottles?|tins?|jars?' +
  '|clocks?|\\w*watch(?:es)?|radios?|buttons?|stamps?|tickets?|coins?|maps?|calendars?|headlines?|pennants?|flags?' +
  '|aprons?|sweaters?|sweatshirts?|hoodies?|mugs?|armbands?|ribbons?)';
/** What is said, in capitals or figures: "WANTED", "SR 45", "Bank of Sweden". */
const NAMED = "[A-Z0-9][\\w&.'’/-]*";
const SAID = `(?:${NAMED}(?:\\s+(?:(?:of|the|and|to|&)\\s+)?${NAMED}){0,7})`;
/**
 * What ends a phrase said without quotes: the end of its clause, how the thing itself is worn or stands ("worn over a
 * white shirt"), or the picture's next thing ("… and a counter").
 */
const NEXT_THING =
  `(?=${CLAUSE_END}|\\s+(?:${ARRANGED}|(?:and|with|beside|behind|next\\s+to|in|on|under|above|near|at|over|outside` +
  '|inside|between|against|across|along|among|around)\\s+' +
  `(?:an?|the|his|her|its|their|two|three|four|some|several|many|plain|${COLOUR})\\b))`;
/** Never after an article ("a printed Paisley shawl") or a person ("a man reading The Times"). */
const NOT_SAID_BY =
  '(?<!\\b(?:an?|the|his|her|its|their|and|while|is|are|sits?|stands?|sitting|standing|man|woman|person|boy|girl))';
const DICTATES = new RegExp(`(?<=[\\w)])${NOT_SAID_BY}\\s+${SAYS}(?:\\s*:)?\\s+${SAID}${SAID_ON_IT}`, 'g');
/** A word all in capitals, or a figure: "POLICE", "SR", "45". */
const IN_CAPITALS = "[A-Z0-9]+(?:[&.'’/-][A-Z0-9]+)*(?![\\w'’-])";
/** Where the picture goes on after words in capitals; "CLOSED on Mondays" and "OPEN at 9" are still the words. */
const GOES_ON =
  '(?!(?:on|in|at|from)\\s+(?:(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)days?\\b|\\d))' +
  `(?:${ARRANGED}|(?:${STOP}|down|from|\\w+(?:ing|ed)\\b)(?<!\\b(?:or|nor|but|of|to|for|no|is|are|an?|the|where)))`;
/** Where it goes on after a name with capital letters: no sentence ("Welcome to the bank") goes on like this. */
const GOES_ON_FROM_NAME =
  `(?:${ARRANGED}|(?:with|without|over|under|outside|inside|between|beside|behind|near)\\s+(?!(?:and|or)\\b)\\w)`;
/**
 * A word in capitals, a figure or a name is all there is to read where the picture goes on after it: "a yellow vest
 * marked POLICE over a dark blue uniform" lost the uniform, and "a van marked POLICE parked outside a bank" the bank.
 * A sentence that only begins so ("BEWARE of the dog") is for DICTATES_ON.
 */
const DICTATES_CAPITALS = new RegExp(
  `(?<=[\\w),])${NOT_SAID_BY}\\s+${SAYS}(?:\\s*:)?\\s+` +
    `(?:${IN_CAPITALS}(?:\\s+(?:(?:of|the|and|to|&)\\s+)?${IN_CAPITALS}){0,7}${SAID_ON_IT}` +
    `(?=${CLAUSE_END}|\\s+${GOES_ON})` +
    `|${SAID}(?![\\w'’-])${SAID_ON_IT}(?!${PLACED})(?=\\s+${GOES_ON_FROM_NAME}))`,
  'g',
);
const DICTATES_ON = new RegExp(
  `(?<=\\b${CARRIER})\\s+${SAYS}(?:\\s*:)?\\s+(?!(?:with|by|in|on|off|out|for|from|up|down|and|as|to|at)\\b)` +
    `[^,;.()\\u0001]{1,120}?${NEXT_THING}${SAID_ON_IT}`,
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
  '|over|painted|printed|running|sewn|stitched|tattooed|that|under|which|with)\\b' +
  // How the thing itself is, never its writing: "with a name tag hanging from his neck" is no man who hangs, so only
  // what things hang on is read as where the thing hangs.
  '|\\s+(?:worn\\s+(?!away\\b|off\\b)|(?:parked|driving|waiting|standing|moored|leading)\\b' +
  '|hanging\\s+(?:on|from|against)\\s+(?:an?|the)\\s+(?:\\w+\\s+)?' +
  '(?:hooks?|walls?|doors?|pegs?|rails?|racks?|nails?)\\b' +
  '|(?:beside|behind|near|next\\s+to|between|against|outside|inside)\\s+(?:an?|two|three|some)\\b' +
  '|(?:pinned|taped|clipped|attached|stuck|glued|tied|fixed)\\s+(?:to|on|onto)\\b))';
const SAID_WORDS = '(?<=\\b(?:words?|text|wording|slogan|caption|headline|inscription))';
const NOT_ING = `(?:(?!${JOIN}|\\w+ing\\b)[\\w'’-]+\\s+)`;
/** "with rows of numbers", "and a name tag", "covered in writing", ", gold lettering on the glass". */
const WITH_WRITING = new RegExp(
  // "Red and black numbers": what is joined before the writing describes it too, and goes with it.
  `(^|[,;(]\\s*|\\.\\s+|\\b${HAS})((?:(?:${DESCRIBES}(?:\\s*,)?\\s+)+and\\s+)?${NOT_ING}{0,4}?` +
    `(?:(?:rows?|lines?|lots?|columns?|strings?|bits?)\\s+of\\s+${NOT_ING}{0,2})?)` +
    `(${WRITTEN})${NOT_OF}` +
    // "The word POLICE", "the text: pay up", "the words Grand opening" as far as the picture goes on.
    `(?:(?:\\s+${SAID}|${SAID_WORDS}\\s*:\\s*[^,;.()\\u0001]{1,120})?${NOT_A_PART}` +
    `|${SAID_WORDS}\\s+(?!${STOP}|${ARRANGED}|${PUT}\\b)[^,;.()\\u0001]{1,120}?${NEXT_THING})${ON_IT}`,
  'g',
);
const HOLDS = '(?:with|bearing|showing|displaying|carrying|featuring|having|and)\\s+';
/** "with FRAGILE written on it", "with the amount scribbled on a slip of paper". */
const WITH_WRITTEN = new RegExp(
  `(\\b${HOLDS})((?:(?!(?:and|or|but|with|without|in|on|at|by|as|while)\\b|${PUT}\\b)[\\w'’&-]+\\s+){1,6}?)` +
    `${WRITES}\\b${ON_IT}` +
    `(?=${CLAUSE_END}|\\s+(?:and|with|beside|behind|next|under|near|at)\\b|\\s+(?:on|across|over)\\s+an?\\b)`,
  'g',
);
/** A page keeps its place where only what is on it is written ("a letter written in blue ink"). */
const PAGE_WRITTEN = new RegExp(
  '(?<=\\b(?:letter|note|card|page|list|sheet|slip|paper|\\w*book|document|form|label|map|board|poster|sign|ledger))' +
    `(?=\\s+${WRITES}\\b)${PLACED}+`,
  'g',
);
/** Things and guns named in capitals: "a wall with CCTV on the corner" has nothing written on it. */
const NAMED_IN_CAPITALS = '(?:TVS?|CCTV|PC|USB|LED|VHS|CD|DVD|ID|UV|UFO|UZI|AK|MP|RPG|TNT|WC|ATM|BMW)\\b';
const CAPITALS = "[A-Z][A-Z0-9&.'’-]*[A-Z0-9]\\b";
/** "a jacket with SWAT on the back", "a box, FRAGILE across the lid". */
const WITH_CAPITALS = new RegExp(
  `([,;(]\\s*|\\b(?:${PUT}\\s+)?${HOLDS})(?:the\\s+)?(?!${NAMED_IN_CAPITALS})` +
    `${CAPITALS}(?:\\s+(?:(?:of|the|and|&)\\s+)?(?:${CAPITALS}|\\d+\\b)){0,5}` +
    `(?:${PLACED}+|(?=\\s+(?:(?:on|across|over)\\s+an?|worn)\\s))`,
  'g',
);
/**
 * "A banner with FREE THE FIVE", "the sign CLOSED on a door": what carries words has them on it wherever it is said to
 * be, as far as its clause or the picture's next thing.
 */
const CARRIES_CAPITALS = new RegExp(
  `(?<=\\b${CARRIER}\\s)((?:with|bearing|showing|displaying|featuring)\\s+)(?!${NAMED_IN_CAPITALS})` +
    `${CAPITALS}(?:\\s+(?:(?:of|the|and|&)\\s+)?(?:${CAPITALS}|\\d+\\b)){0,7}(?=${CLAUSE_END}|\\s+${GOES_ON})`,
  'g',
);
const SIGN_SAYS = new RegExp(
  '(?<=\\b(?:signs?|posters?|banners?|placards?|notices?|headlines?|labels?|plaques?|stickers?))()' +
    `\\s+(?!${NAMED_IN_CAPITALS})${CAPITALS}(?:\\s+(?:(?:of|the|and|&)\\s+)?(?:${CAPITALS}|\\d+\\b)){0,7}` +
    `(?=${CLAUSE_END}|\\s+${GOES_ON})`,
  'g',
);
const SUM = '(?:sums?|amounts?|figures?|prices?|totals?)';
const SUM_FIGURE =
  '\\s+(?:of\\s+)?[$£€]?\\d[\\d.,]*(?<![.,])' +
  '(?:\\s+(?:hundred|thousand|million|billion|per\\s?cent|dollars?|pounds?|crowns?|kronor|marks?|francs?|euros?))*';
/**
 * "A stack of banknotes with the figure 100, tied with string": all of it goes. Left "with the figure", the banknotes
 * had somebody beside them.
 */
const WITH_SUM = new RegExp(
  `(\\b(?:with|bearing|showing|displaying)\\s+)(?:(?:an?|the|its)\\s+)?${SUM}${SUM_FIGURE}${SAID_ON_IT}` +
    `(?=${CLAUSE_END}|\\s+and\\s)`,
  'gi',
);
/** "The sum 39 million", "an amount of $500": the figure goes, and the sum that somebody writes stays. */
const SUM_SAID = new RegExp(`(?<=\\b${SUM})${SUM_FIGURE}(?=${CLAUSE_END}|\\s+${STOP})`, 'gi');
/** Letters are post, unless they are said to be painted on something ("gold letters across the window"). */
const PAINTED_LETTERS = new RegExp(
  `(^|[,;(]\\s*|\\.\\s+|\\b(?:${HAS}|in\\s+))(${NOT_ING}{0,3}?)` +
    `(?:(?:block|capital|neon|raised|stencil(?:l?ed)?|painted|printed)\\s+letters\\b(?:\\s+${SAID})?` +
    `|letters\\s+${SAID}` +
    '|(?:bold|gold(?:en)?|brass|silver|large|big|huge|red|white|black|blue|yellow|green)\\s+letters' +
    '(?=\\s+(?:across|over|along|spelling|on\\s+it\\b|on\\s+(?:the|its|his|her|their)\\s+' +
    `(?!(?:table|desk|floor|counter|shelf|tray|ground|lap)\\b))))${ON_IT}`,
  'g',
);
/** "number 9", "no. 9", "#9" as a part of a thing that stays ("a red number 9 jersey", "a blue tram number 7"). */
const NUMBERED = new RegExp(`(?:\\bnumbers?\\s+|\\bno\\.\\s*|\\bnr\\.?\\s*|#)\\d+\\b${SAID_ON_IT}`, 'gi');
/** "Writes down the number 45", "holds up number 45": the figure goes, and what the person does keeps its number. */
const ITS_OBJECT = /\b(?:the|an?|his|her|its|their)\s+$/i;
const NOT_BEFORE_A_NOUN = new RegExp(`^(?:${CLAUSE_END}|\\s+${STOP})`, 'i');
/** "Writes the word HELP on a wall", "writes HELP on a wall": what it says goes, and what the person does stays. */
const WORD_SAID = new RegExp(
  '(?:(?<=\\b(?:the|an?|his|her|their)\\s+(?:words?|text|name|title|message|slogan|headline|caption|initials))' +
    `\\s+${SAID}|(?<=\\b(?:writ|scribbl|scrawl|typ|carv|paint|spray|chalk|spell)(?:es|s|ing)(?:\\s+out)?)` +
    `\\s+(?!A\\s)${IN_CAPITALS}(?:\\s+${IN_CAPITALS}){0,7})(?=${CLAUSE_END}|\\s+(?:${STOP}|${ARRANGED}))`,
  'g',
);
/** What a number is of, when it is no thing that is drawn: "prisoner number 45", "with room number 12". */
const NUMBER_OF =
  '(?:serial|phone|telephone|registration|licen[cs]e|identity|id|account|model|fleet|tail|bib|race|squad|player|team' +
  '|unit|badge|case|evidence|prisoner|inmate|room|cell|house|flight|street)';
const ONLY_WORDS = `(?:his|her|its|their|this|${STOP}|${DESCRIBES}|${PUT}|${NUMBER_OF}),?\\s+`;
const ONLY_NUMBER = new RegExp(`^(?:${ONLY_WORDS})*$`, 'i');
/** With an article, or as the first words, they are there themselves: "a prisoner number 45", "house number 4". */
const NUMBERED_THING = /\b(?:prisoner|inmate|room|cell|house|badge)\s+$/i;

/** Whether the words before "number 9" name a thing ("a football shirt number 9"), which stays when the number goes. */
function namesThing(joined: string, words: string, first: boolean): boolean {
  const has = /^[a-z]/i.test(joined) && !/^and\b/i.test(joined);
  const article = /^(?:an?|the|one|two|three|his|her|its|their)\s/i.test(words);
  if (!ONLY_NUMBER.test(words)) return !has || article;
  return !has && (article || first) && NUMBERED_THING.test(words);
}

const DOUBLE = '(?<!\\d)["“”][^"“”]{1,160}["“”]';
/** Single quotes, never an apostrophe: "the robbers' van", "the '70s", "rock 'n' roll". */
const SINGLE =
  "(?<=^|[\\s(\\u0001])['‘](?!\\d0s\\b|n['’]|til\\b|em\\b)[^'‘’\\s]" +
  "(?:[^'‘’]|['’](?=\\w)){0,160}['’](?=$|[\\s.,;:)])";
const QUOTED = `(?:${DOUBLE}|${SINGLE})`;
const QUOTES = `${QUOTED}(?:\\s*(?:,|and|or|&)?\\s*${QUOTED})*`;
/** Quoted words that describe the thing after them ('a "WANTED" poster'): the thing stays. */
const QUOTED_OF = new RegExp(
  `(?<!\\b${SAYS}\\s*:?\\s*)${QUOTES}(?=\\s+(?!(?:${STOP}|${ARRANGED}|(?:down|hanging|pinned|held|${PUT})\\b))[a-z])`,
  'g',
);
/** Quoted words with the words that put them there ("reading 'The review'", 'with the word "POLICE" on the back'). */
const DICTATES_QUOTED = new RegExp(
  `(?:\\s*\\b(?:${SAYS}(?:\\s*:)?\\s+|(?:called|nicknamed|dubbed|known\\s+as)\\s+|${HAS}))?` +
    '(?:\\b(?:the|an?|its|his|her|their)\\s+)?(?:(?:painted|printed|large|big|bold)\\s+)?' +
    '(?:(?:words?|text|title|name|message|letters|caption|headline|slogan|number|logo|initials|inscription|numerals)' +
    `(?:\\s*:)?\\s+)?(?:${SAYS}(?:\\s*:)?\\s+)?${QUOTES}${ON_IT}`,
  'gi',
);
/** Who gives somebody a name; anything else "by the …" is where he stands ("by the window", "by the quay"). */
const NAMERS =
  '(?:all|many|most|some|everyone|everybody|others|people|friends?|famil(?:y|ies)|relatives?|parents?|mother|father' +
  '|brothers?|sisters?|children|kids|wife|husband|gang|crew|team|press|papers?|newspapers?|media|tabloids?|police' +
  '|public|cops?|officers?|guards?|soldiers?|sailors?|neighbou?rs?|locals?|villagers?|colleagues?|workers?|prisoners?' +
  '|inmates?|enem(?:y|ies)|rivals?|critics?|reporters?|journalists?|fans?|(?:wo)?men|boys?|girls?' +
  '|(?:police|fisher|fire|gun|sea|country|towns)(?:wo)?men|\\w+(?:mates?|folk))';
/** 'A man called "Red" by his friends': who calls him so goes with the name. */
const CALLED = new RegExp(
  `\\s*\\b(?:called|nicknamed|dubbed|known\\s+as)\\s+${QUOTES}` +
    '\\s+(?:by|among)\\s+(?:(?:all|most|some)\\s+(?:of\\s+)?)?(?:(?:the|his|her|its|their)\\s+)?' +
    `(?:(?!${STOP})${WORD}\\s+){0,2}?${NAMERS}(?:\\s+and\\s+(?:${OWN}\\s+)?${NAMERS})?` +
    `(?=${CLAUSE_END}|\\s+(?:${STOP}|${ARRANGED}))`,
  'gi',
);
/** A name for someone or something, in quotes and small letters: 'the "boss" of the gang'. */
const NICKNAME = new RegExp(
  `(\\b(?:the|an?|his|her|their|so-called)\\s+)["“‘']([a-z][a-z -]{1,30})["”’']` +
    '(?=\\s*(?:$|[.,;)])|\\s+(?:of|who|that|which|with|without|in|on|at|by|near|under|over|from|is|and)\\b)',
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
const leftAtEnd = (words: string) =>
  new RegExp(
    `(?:[\\s,]+(?:with|and|or|nor|but|of|by|from|an?|the|its|his|her|their|in|on|at|showing|bearing|marked${words}` +
      '|carrying|displaying))+$',
    'i',
  );
/** "Leaning on a wall reading" stays: it is what the person does. */
const LEFT_AT_END: Record<WordsOf, RegExp> = { thing: leftAtEnd('|reading'), person: leftAtEnd('') };
const LEFT_AT_START = /^(?:(?:and|or|nor|but)\s+)+/i;
/** "two lines of writing on a wall" leaves the wall: the word that said where the writing was goes with it. */
const LEFT_PLACE = new RegExp(
  `^\\s*${CUT}\\s*(?:on|in|at|over|above|below|across|along|around|under|behind|beside)\\s+`,
  'i',
);

/**
 * Whose words they are: a thing's (a prop, a place, clothes), where writing is always something on it, or a person's
 * (who they are, how they stand), where writing and reading are also what they do.
 */
export type WordsOf = 'thing' | 'person';

export interface PlainWords {
  /** The words to draw from: empty where nothing drawable is left, the text as it was where nothing was cut. */
  text: string;
  /** What was cut, for the notes; empty: nothing. */
  cut: string[];
  /**
   * The first clause went with its writing, and others stay: a thing's own name is mostly there ("a newspaper with a
   * big headline, folded in half"), so the words no longer say what is drawn.
   */
  headless?: true;
}

const squeezed = (x: string) => x.replace(/\s+/g, ' ').trim();
/** Never over a comma: "papers with no text, and screens" is papers, and screens. */
const AND = /^\s+and\s+/i;
/** What writing stands on, and is a part of the thing that had it: a screen, a board, a card. */
const ON_A_PART = new RegExp(
  `^\\s+(?:on|across|over)\\s+(?=(?:(?:an?\\s+|(?=${LOOK}))(?:(?!${STOP})[\\w-]+\\s+){0,3}(?:\\w*screens?|monitors?` +
    '|\\w*boards?|background|backdrop|panels?|plates?|plaques?|banners?|labels?|signs?|bands?|stripes?|ribbons?' +
    '|patch|tags?|dial|face|cards?|pages?|\\w*papers?|sheets?|slips?|strips?)' +
    `|(?=${LOOK})(?:(?!${STOP})[\\w-]+\\s+){1,3}walls` +
    `|(?!${STOP}|${LOOK}|${OWN}\\b)[\\w-]+s)\\b)`,
  'i',
);

/**
 * The words that join what stands after a cut to what stood before it, and how much of `rest` they stand for: "with no
 * signs and a long counter" is "with a long counter", "with green text on a black screen" is "with a black screen".
 */
function rejoined(joined: string, rest: string, before = ''): { keep: string; skip: number } {
  const on = /^of\b/i.test(joined) ? null : ON_A_PART.exec(rest);
  const onIt = /^(?:bearing|showing|displaying|and)\b/i.exec(joined)?.[0] ?? 'with';
  if (on) return { keep: ` ${onIt} `, skip: on[0].length };
  const and = AND.exec(rest);
  const has = /^(?:with|bearing|showing|displaying|carrying|featuring|having)\b/i.test(joined);
  if (!and || !has) return { keep: '', skip: 0 };
  // "A panel with dials showing numbers and a joystick": the joystick is on the panel, never on the dials.
  const onAPart = /^(?:bearing|showing|displaying)\b/i.test(joined) && /\bwith\s[^,;.]*$/i.test(before);
  if (onAPart) return { keep: '', skip: 0 };
  const ownWord = /^(?:with|without)\b/i.test(rest.slice(and[0].length));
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

/** Something else is denied with it ("no text or people", "no signs, people or cars"), and stays denied. */
const ALSO =
  /^\s*,?\s+(?:or|nor)\s+(?:an?\s+)?|^\s*,\s*(?=[\w-]+(?:\s+[\w-]+)?(?:\s*,\s*[\w-]+)*\s*,?\s+(?:or|nor)\s)/i;
/** Once a place was said, only people are: every other "or …" is one more place (nowhere). */
const ALSO_PEOPLE = new RegExp(
  `^\\s*,?\\s+(?:or|nor)\\s+(?=${PEOPLE})|^\\s*,\\s*(?=${PEOPLE}(?:\\s*,\\s*[\\w-]+)*\\s*,?\\s+(?:or|nor)\\s)`,
  'i',
);
/** ", no signs above the door" leaves the door: the word that said where goes with a clause that only denies. */
const BY_A_THING = new RegExp(
  `^\\s+(?!over\\s+(?:${WORD}\\s+){0,4}${GARMENT}\\b)` +
    '(?:on|in|at|by|to|over|above|below|across|along|around|under|behind|beside|near|inside|between)\\s+(?=\\w)',
  'i',
);
/**
 * "No writing on the crates stacked by the wall", "no text on the wall behind the bench": where they stand is said, so
 * they are there, and stay.
 */
const THERE = new RegExp(
  `^\\s+(?:(?!(?:worn|buttoned|zipped|tucked|pulled|pushed|turned|rolled)\\b)${ARRANGED}` +
    '|(?:above|along|behind|beside|between|to)\\s+\\w)',
  'i',
);
const ON_ITSELF = new RegExp(`(?:^(?:it|them|anything)|\\b(?:${PART}|${GARMENT}|caps?|hats?|helmets?))$`, 'i');
/** "Without the word POLICE on it", "no letter H": the word itself goes too. */
const THE_WORD = new RegExp(`^\\s*:?\\s+(?:${IN_CAPITALS}(?:\\s+${IN_CAPITALS}){0,7}|${QUOTES})`);

/** The places of a list that are there themselves: "the crates or barrels" are, "the signs" would be writing. */
const placesOf = (list: string): string =>
  list
    .split(new RegExp(SEPARATOR))
    .filter((x) => !new RegExp(`^(?:${OWN}\\s+)?${DENIED}$`, 'i').test(x.trim()))
    .join(' and ');

function withoutDenials(text: string, cut: string[]): string {
  const first = replacedAll(text, NOTHING_WRITTEN, (m, rest) => {
    const { length } = nowhere(rest, false);
    cut.push(squeezed(m[0] + rest.slice(0, length)));
    return { put: '', skip: length };
  });
  // The first of a list may be writing itself ("no text, letters or labels"): that whole list goes, below.
  const second = replacedAll(first, DENIED_WITH, (m, rest) => {
    if (DENIES_WRITING.test(m[1]!)) return { put: m[0], skip: 0 };
    const { length } = nowhere(rest, true);
    cut.push(squeezed((m[2]! + rest.slice(0, length)).replace(/^[\s,]*(?:(?:or|and|nor)\s+)?/i, '')));
    return { put: ENDS_IN_OR.test(m[2]!) ? m[1]!.replace(LAST_OF_LIST, ' or ') : m[1]!, skip: length };
  });
  return replacedAll(second, DENIAL, (m, rest) => {
    const joined = m[1]!.toLowerCase().replace(/\s+/g, ' ');
    const word = THE_WORD.exec(rest)?.[0].length ?? 0;
    const { length: where, place, from } = nowhere(rest.slice(word), joined === 'no');
    const length = word + where;
    const after = rest.slice(length);
    cut.push(squeezed(m[0] + rest.slice(0, length)));
    const also = (place ? ALSO_PEOPLE : ALSO).exec(after);
    if (also) return { put: `${joined} `, skip: length + also[0].length };
    if (THERE.test(after) && place && !ON_ITSELF.test(place)) {
      const there = placesOf(rest.slice(word + from, length)) || place;
      const gone = rest.slice(0, there === place ? length - place.length : word + from);
      cut[cut.length - 1] = squeezed(`${m[0]}${gone}`).replace(/(?:[\s,]+(?:or|nor|and|on|across|above|over))+$/i, '');
      return { put: joined === 'no' ? there : ` with ${there}`, skip: length };
    }
    const alone = joined === 'no' && /(?:^|[,;.(])\s*$/.test(m.input.slice(0, m.index));
    if (alone) return { put: '', skip: length + (BY_A_THING.exec(after)?.[0].length ?? 0) };
    const { keep, skip } = joined === 'with no' ? rejoined('with', after) : { keep: '', skip: 0 };
    return { put: keep, skip: length + skip };
  });
}

/** The words that are writing on a thing, and also something a person does. */
const ACT = /(?:^|[\s,;.(-])(?:writing|writes|scribbles|scrawls|texts)\s*$/i;
/** The word before one of them that makes it writing on a thing: "gold writing", "the writing", "with writing". */
const ON_A_THING = new RegExp(
  `(?:^|[\\s,;.(])(?:${DESCRIBES}|an?|the|his|her|its|their|this|that|no|any|with|without|in|of|bearing|showing` +
    '|displaying|carrying|featuring|having)$',
  'i',
);
/** "Busy with writing" and "in the middle of writing" are what someone does all the same. */
const BUSY = new RegExp(
  '\\b(?:(?:busy|occupied|done|finished)\\s+with|(?:engaged|absorbed|deep|lost)\\s+in' +
    '|(?:act|middle|midst|habit|way|tired|sick)\\s+of)$',
  'i',
);

/**
 * Whether the text up to and with such a word says what a person does. "…and writing on a notepad" was cut as writing
 * on a thing, and the person was drawn standing on a notepad.
 */
function doesWrite(upTo: string): boolean {
  const before = upTo.replace(/[a-z]+\s*$/i, '').trimEnd();
  return ACT.test(upTo) && (BUSY.test(before) || !ON_A_THING.test(before));
}

/**
 * A verb among the words before writing's own name: "dials a", "one hand punches", "who loves", never "two lines of"
 * or "a big red". Every word of the act was cut with the number it is about, and "dials a number on an old phone" was
 * drawn as an old phone.
 */
const DOES = new RegExp(
  // A word that ends like "dials" and "writes", and not like "his", "bus" or "glass".
  '(?:^|\\s)(?!(?:rows|lines|pages|lots|columns|strings|bits|sports|sales)\\s)[a-z]+[a-hj-np-rtv-z]s(?=\\s)' +
    '|(?:^|\\s)(?:goes|does|who|he|she|they|read|write|type|dial|count|draw|paint|carve|enter|punch|check)(?=\\s)' +
    `|(?:^|\\s)(?!(?:of|all|both|half|only|just)\\s)${WORD}\\s+(?:an?|the|his|her|its|their)\\s`,
);
/** "Good with numbers", "clever with words": what someone is good at. */
const GOOD_WITH = /\b(?:good|bad|clever|quick|skilled|gifted|brilliant|careful|obsessed|busy|at\s+ease)\s+$/i;

/** "A runner who wears a number on his chest": it is on him all the same, and he stays. */
const WEARS = new RegExp(
  `^(.*?)(?:\\b(?:who|that)\\s+)?\\b(?:wears|has|bears|displays)\\s+(?:${ONLY_WORDS})*$`,
  'i',
);

/** Whether writing's own name, found with the words before it, is part of what a person does or is good at. */
function doesIt(m: RegExpExecArray, rest: string): boolean {
  const joined = m[1] ?? '';
  if (/^with\b/i.test(joined) && GOOD_WITH.test(m.input.slice(0, m.index))) return true;
  if (/^of\b/i.test(joined) && /^few\s+$/i.test(m[2]!)) return true;
  if (/^showing\b/i.test(joined) && /^\s+with\s+(?:\w+\s+){0,2}(?:fingers?|hands?)\b/i.test(rest)) return true;
  return DOES.test(m[2] ?? '');
}

/** Things a person is in, at or on while they read. */
const BY_A_PLACE = new RegExp(
  '\\b(?:in|inside|at|by|on|against|beside|near|behind|under|outside|through)\\s+' +
    '(?:(?:an?|the|his|her|their|its)\\s+)?(?:[\\w-]+\\s+){0,2}' +
    '(?:doors?|windows?|vans?|cars?|trucks?|lorry|bus|crates?|\\w*box(?:es)?|cases?|bags?|sacks?)$',
  'i',
);
const HAS_WORDS = new RegExp(`\\b${CARRIER}$`, 'i');
/** Things that only say something: nobody holds up a sign and reads from it. */
const ONLY_SAYS = new RegExp(
  '\\b(?:signs?|posters?|banners?|placards?|\\w*cards?|badges?|labels?|\\w*boards?|plaques?|tags?|stickers?' +
    '|pennants?|flags?)$',
  'i',
);
/** What someone reads ("reading a map", "reading it aloud"), never what a thing says ("reading the word yes"). */
const READ_BY_ONE = new RegExp(
  '^\\s*(?:an?|his|her|their|it|them|from|through|over|aloud|quietly|closely|intently' +
    '|the(?!\\s+(?:words?|text|name|title|numbers?|letters)\\b))\\b',
);

/** Whether "reading …" is what the person does ("on a wall reading Aftonbladet"), not what a thing says. */
function doesRead(before: string, read: string): boolean {
  const by = before.replace(/,\s*$/, '').trimEnd();
  const comma = before.includes(',', by.length);
  if (/^\s*(?::|[A-Z0-9][A-Z0-9])/.test(read)) return comma && !HAS_WORDS.test(by);
  if (comma || !HAS_WORDS.test(by) || BY_A_PLACE.test(by)) return true;
  // "In a cap reading a newspaper" and "holding a letter reading it aloud", but "in a cap reading Police".
  return !ONLY_SAYS.test(by) && READ_BY_ONE.test(read);
}

function withoutDictated(text: string, cut: string[], of: WordsOf): string {
  const gone = (all: string): string => {
    cut.push(squeezed(all.replace(/^[\s,;.(]+/, '')));
    return CUT;
  };
  const person = of === 'person';
  const said = (all: string, before: string): string => {
    const reading = /^\s*read(?:ing|s)\b/i.exec(all)?.[0];
    return person && reading && doesRead(before, all.slice(reading.length)) ? all : gone(all);
  };
  /** Quoted words someone reads or writes: they go, and what the person does stays. */
  const quoted = (all: string, before: string): string => {
    const does = person && (doesWrite(before) || (/^\s*read(?:ing|s)\b/i.test(all) && doesRead(before, '')));
    return does ? all.replace(new RegExp(QUOTED, 'g'), gone) : gone(all);
  };
  let out = text.replace(QUOTED_OF, (all) => {
    cut.push(squeezed(all));
    return '';
  });
  out = out.replace(CALLED, gone);
  out = out.replace(DICTATES_QUOTED, (all: string, at: number, whole: string) => quoted(all, whole.slice(0, at)));
  out = out.replace(TIME, gone);
  for (const re of [DICTATES_CAPITALS, DICTATES_ON, DICTATES])
    out = out.replace(re, (all: string, at: number, whole: string) => said(all, whole.slice(0, at)));
  out = out.replace(PAGE_WRITTEN, gone);
  for (const re of [
    WITH_WRITTEN,
    WITH_CAPITALS,
    CARRIES_CAPITALS,
    SIGN_SAYS,
    WITH_WRITING,
    PAINTED_LETTERS,
    WITH_SUM,
  ]) {
    out = replacedAll(out, re, (m, rest) => {
      const joined = m[1] ?? '';
      const kept = { put: m[0], skip: 0 };
      const worn = person && re === WITH_WRITING ? WEARS.exec(m[2]!) : null;
      if (worn) {
        gone(m[0].slice(joined.length + worn[1]!.length));
        return { put: `${joined}${worn[1]!}${CUT}`, skip: 0 };
      }
      if (person && (re === WITH_WRITING || re === PAINTED_LETTERS) && doesIt(m, rest)) return kept;
      if (person && re === WITH_WRITTEN && /^and\b/i.test(joined) && doesIt(m, rest)) return kept;
      if (re === WITH_WRITING) {
        const upTo = m.input.slice(0, m.index) + joined + m[2]! + m[3]!;
        if (person && !/\bof\s/.test(m[2]!) && doesWrite(upTo)) return kept;
        // The number alone goes, below: "a football shirt number 9" is a football shirt.
        const after = m[0].slice(joined.length + m[2]!.length + m[3]!.length);
        if (/^numbers?$/i.test(m[3]!) && /^\s+\d/.test(after) && namesThing(joined, m[2]!, m.index === 0)) return kept;
      }
      gone(m[0]);
      if (!/\w/.test(joined)) return { put: `${joined}${CUT}`, skip: 0 };
      const { keep, skip } = rejoined(joined, rest, m.input.slice(0, m.index));
      return { put: `${CUT}${keep}`, skip };
    });
  }
  if (person) out = out.replace(WORD_SAID, gone);
  out = out.replace(SUM_SAID, gone);
  return out.replace(NUMBERED, (all: string, at: number, whole: string) => {
    const before = whole.slice(0, at);
    const its = ITS_OBJECT.test(before);
    const does = person && (its || DOES.test(/[^,;.()]*$/.exec(before)![0]));
    if (!does || !NOT_BEFORE_A_NOUN.test(whole.slice(at + all.length))) return gone(all);
    return all.replace(/^\D+\d+/, (figure) => {
      cut.push(squeezed(figure));
      return its ? 'number' : 'a number';
    });
  });
}

/** A clause after its cuts: no word left hanging. A `whole` one lost nothing, and its last word stays ("lights on"). */
function tidyClause(clause: string, of: WordsOf, whole: boolean): string {
  let c = squeezed(clause.replace(LEFT_PLACE, '').replaceAll(CUT, ' '))
    .replace(/\(\s*\)/g, '')
    .replace(/\s+([:)])/g, '$1');
  for (let was = ''; was !== c; ) {
    was = c;
    if (!whole) c = c.replace(LEFT_AT_END[of], '');
    c = c.replace(LEFT_AT_START, '').replace(/^[\s:–—-]+|[\s:–—-]+$/g, '');
  }
  return c;
}

/**
 * Whether a tidied clause goes as well: its own thing is made to be written on, and was to be. Who "holds a card"
 * still holds it.
 */
const goesToo = (clause: string, left: string, of: WordsOf): boolean =>
  clause.includes(CUT) && WRITTEN_THING.test(left) && !(of === 'person' && DOES.test(left));

/** The clauses of a text, each as it stands. */
const clausesOf = (text: string): string[] =>
  text.split(/[,;]|(?<=[.!?])\s+/).map((c) => squeezed(c.replace(/[.!?]+\s*$/, '')));

/**
 * `text` with its clauses tidied; those that stand in `was` as well lost nothing, and keep their last word. `headless`:
 * the first of them that says anything went with its writing.
 */
function tidied(text: string, was: string, of: WordsOf): { text: string; headless: boolean } {
  const whole = new Set(clausesOf(was));
  let first = true;
  let headless = false;
  const clauseOf = (c: string): string => {
    const left = tidyClause(c, of, whole.has(squeezed(c)));
    const goes = goesToo(c, left, of);
    if (first && goes) headless = true;
    if (left) first = false;
    return goes ? '' : left;
  };
  const sentence = (x: string): string => {
    const end = /[.!?]+\s*$/.exec(x)?.[0] ?? '';
    const clauses = x.slice(0, x.length - end.length).split(',');
    const kept = clauses.map(clauseOf).filter(Boolean).join(', ');
    return kept && kept + end.trim();
  };
  const part = (x: string) => x.split(/(?<=[.!?])\s+/).map(sentence).filter(Boolean).join(' ');
  return { text: text.split(';').map(part).filter(Boolean).join('; '), headless };
}

/** How often a text is gone over at most: one cut can bring another together ("with a name tag and a number"). */
const PASSES = 4;

/**
 * A description without the wording that denies writing or dictates it (see the top of this file). After a dictated
 * wording is cut, a clause whose own thing is made to be written on goes with it ("a wall clock showing 04:43"). An
 * empty `text`: nothing drawable is left, and the caller says what is drawn instead. `of`: whose words they are.
 */
export function plainWords(text: string, of: WordsOf = 'thing'): PlainWords {
  const cut: string[] = [];
  let headless = false;
  let now = text.trim().replace(NICKNAME, '$1$2');
  for (let i = 0; i < PASSES; i++) {
    const before = cut.length;
    const next = withoutDictated(withoutDenials(now, cut), cut, of);
    if (cut.length === before) break;
    const left = tidied(next, now, of);
    headless ||= left.headless;
    now = left.text;
  }
  return { text: now, cut, ...(headless && now ? { headless } : {}) };
}
