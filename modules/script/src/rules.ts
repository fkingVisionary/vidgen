import { HEDGE_PATTERN, PRESENT_HEDGE_PATTERN, SCRIPT_TIMING, scriptTiming, type ClaimVerdict, type RuntimeTarget, type ScriptBlockClass, type ScriptIssue } from '@docengine/core';
import {
  INTERACTION_VERBS,
  MENTAL_VERBS,
  SECOND_PERSON,
  extractFigures,
  nameTokens,
  peopleMentioned,
  quoteFoundIn,
  quotedPassages,
  sentences,
  subjectVerbObject,
  unknownProperNouns,
  wordTokens,
} from '@docengine/story/shared';
import { stockPhrases } from '@docengine/writing';
import { openCritical, spokenText } from './carry.ts';
import { editorialFindings } from './editorial.ts';
import { blockFigures, figuresResting } from './figures.ts';
import { doubtTold, evidenceInvariants } from './evidence.ts';
import { craftFindings, humanIn, inEscalation, partOfRefrain, protectedBlocks, renderTrimPlan, trimPlan, type Refrain, type TrimPlan } from './craft.ts';
import { allBlocks, fictionalMentions, sectionDurationSec, spokenDevices, type DraftBlock, type DraftSection, type ScriptDraft } from './draft.ts';
import { DISPUTED_PATTERN, MYTH_PATTERN, UNVERIFIED_PATTERN, eitherApostrophe, stem } from './wording.ts';
import { beatClasses, realCast, type ScriptScope } from './scope.ts';

/**
 * The script rules: deterministic checks of a script version against its
 * approved architecture and evidence. Blocking findings stop approval (the
 * gate); warnings are for the editor. They run after every model step, after
 * every human edit, and on the final version.
 *
 * Heuristics are stated as such: wording patterns (hedges, myth framing),
 * subject–verb patterns (fiction acting, real people thinking) and the
 * spoken-language measures detect the common cases, not every case — the
 * reviewers and the editor cover the rest.
 */

export const SCRIPT_FINDING_KINDS = [
  // Evidence boundary
  'CLAIM_OUTSIDE_ARCHITECTURE', // a claim the approved architecture does not cite
  'NOT_IN_ARCHITECTURE', // narration (not framing) that realises no beat of the architecture
  'BLOCK_WITHOUT_EVIDENCE', // documented, uncertain or reconstructed narration that cites no claim
  'UNSUPPORTED_FIGURE', // a figure or year in no claim of the architecture
  'PERSON_OUTSIDE_ARCHITECTURE', // a dossier person the architecture does not cite
  'PERSON_WITHOUT_EVIDENCE', // documented or uncertain narration naming a real person none of its claims mentions
  'ASSERTION_UNCITED', // a sentence about a real person that says what an uncited claim about them says
  'CLAIM_LINK_LOST', // a sentence kept from the version before that no longer cites the claim behind it
  'UNKNOWN_NAME', // a name the evidence and the cast do not know
  // Information classes
  'CLASS_MISMATCH', // the block's class does not match the beats it realises
  'DOCUMENTED_NOT_ESTABLISHED', // stated as documented fact, resting on claims that are not ESTABLISHED
  'FRAMING_WITH_FACTS', // a framing line carrying claims or figures
  'FICTION_NOT_ALLOWED', // fiction where the architecture planned none
  // Uncertainty wording
  'MYTH_AS_FACT', // a MYTH claim told as fact, or outside uncertain narration
  'DISPUTED_AS_FACT', // a DISPUTED claim without words saying it is disputed
  'UNVERIFIED_AS_FACT', // an UNVERIFIED claim without words saying it is unconfirmed
  'PROBABLE_UNHEDGED', // a PROBABLE claim without a hedge
  'UNCERTAINTY_UPGRADED', // probability wording for a myth, an unverified or disputed claim, a reconstruction or framing
  // Fiction boundary
  'FICTION_IN_DOCUMENTED', // a fictional device in narration presented as documented fact
  'FICTION_REAL_INTERACTION', // a fictional character speaking to, touching or trading with a real person
  'FICTION_DOCUMENTED_ACT', // a fictional character performing a documented or dated act
  'FICTION_WITH_FACTS', // fiction carrying figures or dates
  'FICTION_INVENTED_LINE', // an invented line, where the channel forbids fiction devices
  'INVENTED_INTERIORITY', // an invented thought or motive, where the channel forbids fiction devices
  // Speech and quotations
  'UNDECLARED_SPEAKER', // a speaker who is not in the architecture's cast
  'REAL_PERSON_INVENTED_SPEECH', // words given to a real person that are not a recorded quotation
  'FICTIONAL_RECORDED_QUOTE', // a fictional character given a recorded quotation
  'UNVERIFIED_RECORDED_QUOTE', // a recorded quote that is not a verified quotation of its claims
  'FABRICATED_QUOTE', // words in quotation marks that are not a verified quotation
  // Structure
  'SEQUENCE_MISSING', // an architecture sequence with no narration
  'CENTRAL_QUESTION_NOT_POSED', // no block poses the central question
  'CENTRAL_QUESTION_ABANDONED', // the central question is not answered at the end
  'RUNTIME_OFF', // far from the target runtime
  'OPEN_CRITICAL_FACT_ISSUE', // a critical fact issue on a block nobody has fixed
  'FACT_RECHECK_REQUIRED', // a block whose narration changed after a critical fact issue: it must be fact-checked again
  // Semantic layers (Writing Engine 2)
  'DIRECTION_IN_NARRATION', // a production direction, label, tag or claim key inside the narration text
  // An anthology episode's story (kind EPISODE_STORY): it stands on its own
  'EPISODE_REFERENCE', // narration that refers to the episode, another story, the presenter or the channel
  // Warnings: the editor decides
  'BEAT_FROM_OTHER_SEQUENCE', // a block tells a beat of another sequence
  'QUESTION_POSED_LATE', // the central question is posed after the first third
  'CONSECUTIVE_FACTS', // a run of documented blocks with nobody in them
  'EXPOSITION_HEAVY', // a section dominated by exposition
  'LOW_HUMAN_PRESENCE', // too little narration with people in it
  'RECONSTRUCTION_BUDGET', // reconstruction + fiction over 40% of the words, or fiction over 25%
  'REAL_INTERIORITY', // a real person seems to be given thoughts or feelings
  'LONG_SENTENCES', // sentences too long to say in a breath
  'LONG_BLOCK', // a block too long for one beat of narration
  'LONG_UNBROKEN_NARRATION', // over 75 seconds without a pause or a scene change
  'REPETITIVE_OPENINGS', // many sentences opening the same way
  'REPEATED_PHRASES', // the same phrase again and again
  'AI_PHRASES', // stock phrases that sound machine-written
  'RHETORICAL_QUESTIONS', // too many questions, or questions in a row
  'FORMULAIC_TRANSITIONS', // sections opening with the same connector
  'UNSPOKEN_SYMBOLS', // symbols, abbreviations or ranges a narrator cannot read as written
  'PAUSE_OVERUSE', // pauses on most blocks, or too many long ones
  'EMPHASIS_OVERUSE', // emphasis on most blocks, or many stresses in one
  'RUNTIME_NEAR', // outside the target range, within tolerance
  'RUNTIME_BALANCE', // a section far from its planned length
  'PRONUNCIATION_REVIEW', // pronunciation notes still to be confirmed
  'NAME_WITHOUT_PRONUNCIATION', // a name in the script without a pronunciation note
  'VISUAL_WITHOUT_EVIDENCE', // a historical detail to show, without its claims
  'NUMBER_IN_WORDS_UNSTATED', // a number said in words, with no scale word, that no claim states ("eleven years later")
  'FIGURE_FROM_WEAK_CLAIM', // a year, a day or a number in words that only an uncited, not ESTABLISHED claim states
  'FIGURE_OF_OTHER_FACT', // a year or a sum said of a cited claim's event, for which that claim gives another
  'FEELING_UNRECORDED', // a named person given a feeling no cited claim records, where the channel invents none
  'ASSERTION_MAYBE_UNCITED', // a sentence about a real person that shares one ordinary word with an uncited claim
  // Script quality rules (craft.ts): warnings
  'RETOLD_CONTENT', // a block that says again what an earlier block said
  'RECAP_SECTION', // a section that spends a large share of its time retelling earlier sections
  'CLAIM_RETOLD', // the same claim explained in three or more sections
  'REFRAIN_LOST', // a refrain or callback of the version refined, gone
  'PASSENGER_FACT', // a fact along for the ride
  'SOURCE_CHATTER', // authorities named once, only to be cited
  'ATTRIBUTION_LOAD', // a story that names its sources, or says one word of doubt, too often or too early (KI-999)
  'SOURCE_UNINTRODUCED', // a source named before the viewer is told who that is (KI-999)
  'NAME_LOAD', // several new names in one block
  'SECTION_OVER_BUDGET', // over the maximum: a section far over its planned share
  'ENDING_DRAG', // an ending much longer than a typical section and its plan
  'WRITTEN_SYNTAX', // colons, semicolons, parentheses, written-register words
  'LIST_SENTENCE', // four or more items in one sentence
  'NUMBER_DENSE', // three or more numbers in one sentence
  'MONOTONOUS_RHYTHM', // a section of sentences of nearly the same length
  'NOUN_HEAVY', // essay prose: abstract nouns instead of people and verbs
  'META_NARRATION', // the narrator talking about the film
  'DEVICE_RELABELLED', // a fictional device labelled as invented again and again
  'DEVICE_LABEL_STACKED', // a fictional device labelled several ways at once
  'DEVICE_UNINTRODUCED', // a fictional device first seen without being introduced as one
  'PERSON_UNINTRODUCED', // a real person named without saying who they are
  'PERSON_WITHOUT_EVIDENCE_SCENE', // a reconstructed scene naming a real person none of its claims mentions
  'UNCITED_CLAIM_MATCH', // a sentence that says what an uncited claim says
  'RUNTIME_PLAN', // over the maximum: where to cut first
  // Writing Engine 2 (editorial.ts): warnings
  'AI_PATTERN', // machine-writing habits in a block (fake dramatic beats, formulas, fragment runs, trailer language…)
  'VISUAL_IN_NARRATION', // narration describing what the picture shows
  'MONEY_WITHOUT_CONTEXT', // a sum of money said without the context the evidence offers
  // The narration pass's own invariants (never found by checkScript: they reject a narration change)
  'NARRATION_FIGURE_CHANGED', // a number of the block lost or changed
  'NARRATION_NAME_CHANGED', // a name respelt or replaced
  'NARRATION_KEPT_LINE_LOST', // a line kept on purpose, gone
  'NARRATION_QUOTE_TOUCHED', // a quotation or a speaker's line changed
  'NARRATION_HEDGE_DROPPED', // a hedge of the original gone
  'NARRATION_PATTERN_ADDED', // more machine-writing patterns than before
  'NARRATION_MONEY_UNSOURCED', // money context that is not from the evidence
  'NARRATION_LENGTH_DRIFT', // a block rewritten far beyond a polish
] as const;
export type ScriptFindingKind = (typeof SCRIPT_FINDING_KINDS)[number];

export const SCRIPT_WARNINGS: readonly ScriptFindingKind[] = SCRIPT_FINDING_KINDS.slice(SCRIPT_FINDING_KINDS.indexOf('BEAT_FROM_OTHER_SEQUENCE'));
export const SCRIPT_BLOCKING: readonly ScriptFindingKind[] = SCRIPT_FINDING_KINDS.filter((k) => !SCRIPT_WARNINGS.includes(k));

export interface ScriptFinding {
  kind: ScriptFindingKind;
  /** Block key ("3.4"), section ("S3"), or null for the script. */
  ref: string | null;
  detail: string;
  /**
   * KI-997: what the finding is about (claims, names, figures), apart from the words that quote the block. A reviewer's
   * change is judged by it: the same fault in a sentence that was put better is not a new one (review.ts). Left out:
   * the detail says it. Empty: the block as a whole.
   */
  about?: readonly string[];
}

export const isBlocking = (f: ScriptFinding) => SCRIPT_BLOCKING.includes(f.kind);
const clock = (s: number) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;
export const blockingCount = (fs: readonly ScriptFinding[]) => fs.filter(isBlocking).length;

// ── Wording patterns (heuristics) ────────────────────────────────────────────

export { DISPUTED_PATTERN, MYTH_PATTERN, UNVERIFIED_PATTERN };
/** Thoughts and feelings in either tense: where fiction devices are forbidden, none may be invented. */
const INNER_VERBS = new Set([...MENTAL_VERBS, ...'thought believed wondered feared hoped felt realised realized regretted worried dreamed dreamt imagined panicked despaired suspected'.split(' ')]);
/** Kinds of source a sentence can name as the one that keeps a thought on the record. */
const SOURCES = 'records?|letters?|diary|diaries|journals?|memoirs?|accounts?|testimony|archives?|documents?|sources?|chronicles?|registers?|ledgers?|petitions?|minutes|evidence';
/**
 * Words that put a thought on the record, in the sentence that gives it: the person's own words as the sources keep
 * them ("wrote", "told", "in a letter"), a source as the subject ("the records show", "a letter from that winter
 * shows", "the records say"), or "according to".
 */
const ON_RECORD = new RegExp(
  "\\b(?:wrote|write|writes|said|say|says|told|recalled|admitted|testified|confessed|complained|according to|in (?:a|an|one|his|her|their|that|this|the) (?:own )?(?:words|letters?|diary|diaries|memoirs?|journals?))\\b" +
    `|\\b(?:${SOURCES})\\b(?:\\s+[\\p{L}\\p{N}'’-]+){0,4}?\\s+(?:show|shows|showed|shown|say|says|said|reveal|reveals|revealed|suggest|suggests|suggested|record|records|recorded|describe|describes|described|tell|tells|confirm|confirms|confirmed|mention|mentions|mentioned|state|states|stated|report|reports|reported)\\b`,
  'iu',
);
/** Words a narrator uses to admit not knowing what someone thought. */
const UNKNOWABLE = eitherApostrophe(
  /\b(we (?:can't|cannot|don't|do not) know|no (?:record|source|letter|diary) (?:tells|says|records|shows)|perhaps|may have|might have|must have|probably|likely)\b/i,
);
/**
 * Where the channel invents nothing, more ways of saying the motive is not known: that nobody knows it, that
 * historians disagree about it, that the sources do not say it.
 */
const NOT_KNOWN = new RegExp(
  `${UNKNOWABLE.source}|\\bwe (?:can['’]t|don['’]t) know\\b|\\b(?:nobody|no one|no-one) (?:knows|knew|can know|can say)\\b` +
    "|\\b(?:disagree|disagrees|disagreed|debate|debates|debated|argue|argues|argued|differ|differs|differed|dispute|disputes|disputed)(?: (?:about|over|on|as to))? (?:why|whether|what|how)\\b" +
    "|\\b(?:don['’]t|do not|doesn['’]t|does not|didn['’]t|did not|never) (?:say|says|tell|record|explain|show|reveal) (?:why|what|whether|how)\\b" +
    '|\\b(?:is|are|was|were|remains?|remained) (?:not known|unknown|unclear|a mystery)\\b',
  'i',
);
/** A body's state, not a thought: "felt ill", "feels the cold". */
const BODILY = new Set('ill sick unwell cold hot warm tired weak faint feverish dizzy hungry thirsty exhausted numb nauseous sore'.split(' '));
const FEELING = new Set(['felt', 'feels', 'feel']);
/** A pronoun that stands for a person the block has already named. */
const PERSON_PRONOUNS = new Set(['he', 'she']);

/** A thought, feeling or motive a sentence gives a person: who (the word that names them) and the thought's word. */
interface Thought {
  sentence: string;
  who: string;
  verb: string;
  /** The word after it ("suspected nothing", "felt cheated"). */
  next: string | undefined;
}

/**
 * Does the sentence itself hedge what it says, admit not knowing it, or put it on the record? The hedges KI-997 added
 * ("maybe", "it seemed", "newspapers reported") are everyday words: they count in the `clause` that says it alone.
 */
const vouchedFor = (s: string, clause = s) =>
  PRESENT_HEDGE_PATTERN.test(s) || HEDGE_PATTERN.test(clause) || NOT_KNOWN.test(s) || ON_RECORD.test(s);
/** Where a new clause begins: "Maybe he was tired, but Vinter feared prison."; not "it seemed that … and that …". */
const NEW_CLAUSE = /;|,\s+(?=(?:so|yet)\s)|\s(?=(?:and|but)\s(?!that\b))/i;
/** The clause of a sentence that has its word number `at` (as wordTokens counts them). */
function clauseAt(sentence: string, at: number): string {
  let words = 0;
  return sentence.split(NEW_CLAUSE).find((clause) => at < (words += wordTokens(clause).length)) ?? sentence;
}

/**
 * The thoughts, feelings and motives a text gives one of `subjects` (or "he"/"she", once one of them is named in the
 * block: the one named last), in sentences that neither hedge them, admit not knowing them, nor put them on the
 * record, sentence by sentence. Each sentence answers for itself: a letter quoted in one sentence does not put on the
 * record what the next one invents.
 */
function thoughtsGiven(text: string, subjects: readonly string[]): Thought[][] {
  const out: Thought[][] = [];
  if (subjects.length === 0) return out;
  let named: string | null = null;
  for (const s of sentences(text)) {
    const words = wordTokens(s);
    const given: Thought[] = [];
    for (let i = 0; i < words.length - 1; i++) {
      const w = words[i]!;
      if (subjects.includes(w)) named = w;
      const who: string | null = subjects.includes(w) || PERSON_PRONOUNS.has(w) ? named : null;
      if (!who || !INNER_VERBS.has(words[i + 1]!)) continue;
      const next = words[i + 2] === 'the' ? words[i + 3] : words[i + 2];
      if (FEELING.has(words[i + 1]!) && next !== undefined && BODILY.has(next)) continue;
      if (!vouchedFor(s, clauseAt(s, i))) given.push({ sentence: s, who, verb: words[i + 1]!, next });
    }
    if (named && subjects.includes(words.at(-1) ?? '')) named = words.at(-1)!;
    if (given.length) out.push(given);
  }
  return out;
}

/** The first sentence that invents a thought, feeling or motive (thoughtsGiven), or null. */
export function inventedInteriority(text: string, subjects: readonly string[]): string | null {
  return inventedInteriorities(text, subjects)[0] ?? null;
}

/** Every such sentence, in order (the episode's frame counts them). */
export function inventedInteriorities(text: string, subjects: readonly string[]): string[] {
  return thoughtsGiven(text, subjects).map((given) => given[0]!.sentence);
}

/** KI-997: the words evidence uses for one thought: "Poisson was suspicious" records that he suspected something. */
const THOUGHTS = [
  'suspect suspects suspected suspicious suspicion suspicions',
  'believe believes believed belief convinced',
  'fear fears feared afraid',
  'hope hopes hoped hopeful',
  'worry worries worried',
  'regret regrets regretted',
  'think thinks thought',
  'wonder wonders wondered',
  'realise realises realised realize realizes realized',
  'dream dreams dreamed dreamt',
  'imagine imagines imagined',
  'panic panics panicked',
  'despair despairs despaired',
  'feel feels felt',
].map((x) => x.split(' '));
const thoughtOf = (verb: string) => THOUGHTS.find((x) => x.includes(verb)) ?? [verb];
/** Said after "was" these are the person's own state; "was suspected" is somebody else's thought about them. */
const OWN_STATE = new Set(['suspicious', 'convinced', 'afraid', 'worried', 'hopeful']);
const BE = new Set(['is', 'are', 'was', 'were', 'be', 'been', 'being']);
const BECAME = new Set([...BE, 'became', 'become', 'grew']);
/** As words are cut for these rules: "didn't" is "didn" and "t". */
const DENIED = new Set('not never no nothing nobody none hardly without neither didn wasn weren couldn'.split(' '));
/** What follows a thought word that is said about the person: "suspected of the theft", "believed to have fled". */
const ABOUT_THEM = new Set(['of', 'by', 'to']);

/** A sentence in words, its commas and other marks kept as "," or ";": they part who thinks from who is only named. */
const clauseWords = (s: string): string[] =>
  s.split(/([,;:()–—])(?!\d)/).flatMap((x, i) => (i % 2 ? [x === ',' ? ',' : ';'] : wordTokens(x)));
const setOf = (list: string): ReadonlySet<string> => new Set(list.split(' '));
/** What may stand between a person and their own thought: "Poisson then at last believed", "began to suspect". */
const BEFORE_THOUGHT = setOf(
  'is was were been had has did didn could couldn t became become grew began begun came started to himself herself ' +
    'then both at last soon now later first once again also too always only still even already long often no not ' +
    'never longer hardly',
);
/** When and how somebody thinks it. Of the others in "-ly", many leave it open: "allegedly", "nearly", "falsely". */
const ADVERBS = setOf(
  'really truly deeply firmly strongly greatly fully genuinely sincerely honestly openly secretly privately quietly ' +
    'certainly clearly quickly slowly finally suddenly eventually gradually immediately instantly initially ' +
    'originally briefly constantly increasingly actually',
);
const mayStandBefore = (w: string) => BEFORE_THOUGHT.has(w) || ADVERBS.has(w);
/** Who hears a person tell their own story, as reports of a trial put it. None of them is the "he" that follows. */
const HEARERS =
  'court|police|judges?|jury|tribunal|detectives|investigators|officers|prosecutors|reporters|journalists';
/**
 * A person's own word of themself, before "(that) he": "admitted", "confessed to the police", "told a Paris court".
 * What one tells another by name stays open ("Lund told Vinter he feared prison").
 */
const OF_ONESELF = new RegExp(
  '(?:^| )(?:(?:said|wrote|admitted|confessed|recalled|testified)' +
    '(?: (?:in|at|to|under|during)(?: (?:the|a|an|his|her))?(?: (?!(?:the|a|an)\\b)\\w+){1,2})?' +
    `|told(?: (?:the|a|an))?(?: (?!(?:the|a|an|and|or)\\b)\\w+){0,2} (?:${HEARERS})(?: (?:in|on|at)(?: \\w+){1,2})?)$`,
);
/** Thoughts as nouns, which take "'s": "Vinter's fear of prison". */
const THOUGHT_NOUNS = setOf('fear fears belief suspicion suspicions hope hopes regret regrets worry worries despair');
const DETERMINERS = setOf('a an the his her their its one that this');
const PREPOSITIONS = setOf(
  'of for from with without to by against about near beside behind between before after in on at as like over into ' +
    'under until since during through',
);
const RELATIVE = setOf('who whom whose which');
const CONJUNCTIONS = setOf('but so because when while although though where yet');
/** What stands after them is asked, supposed or denied, not told: "nobody knows if", "neither Lund nor". */
const LEFT_OPEN = setOf('if unless whether');
const DENIES = setOf('not no nor neither nobody none nothing never hardly except');
/** Others' words and thoughts in any tense: "critics doubt", "the detectives believed". */
const OTHERS_SAY = new RegExp(
  '^(?:said|thought|told|wrote|swore|knows?|(?:say|think|claim|believe|doubt|suspect|assume|suppose|allege|argue|' +
    'insist|maintain|contend|deny|denie|dispute|question|wonder|report|swear|fear|hope|imagine|guess|reckon|agree|' +
    'accept|suggest|imply|implie|hint|warn|remember|recall|mention|write|tell|speculate|conclude|rumou?r)(?:s|e?d)?)$',
);
/** Those a whole clause follows without "that": "thought Lund lied", "claimed Lund lied". */
const THINKS = /^(?:thought|swore|(?:think|believe|assume|suppose|imagine|guess|reckon)(?:s|e?d)?)$/;
const CLAIMS = /^(?:said|(?:say|claim|allege|argue|insist|maintain|contend|conclude)(?:s|e?d)?)$/;
const leavesOpen = (words: readonly string[]): boolean =>
  words.some(
    (w, i) =>
      LEFT_OPEN.has(w) ||
      OTHERS_SAY.test(w) ||
      // "Not long after the sale Poisson suspected a trick" denies nothing.
      (DENIES.has(w) && !(w === 'not' && words[i + 1] === 'long')),
  );
/** Verb forms the ending does not show. */
const VERB_FORMS = setOf(
  'told met saw sent paid gave took found knew thought said made let left caught held sought brought led got wrote ' +
    'heard kept won shot hit beat struck bought sold hid fought spoke came went ' +
    'began became grew ran fell rose drove lost stood sat threw broke chose fled spent slept woke swore spread put ' +
    'cut is are was were be has have had do does did can could would should must',
);
const NOT_VERBS = setOf('evening morning building wedding spring king meeting hearing red bed hundred');
const verbal = (w: string) =>
  !NOT_VERBS.has(w) && (/(?:ed|ing)$/.test(w) || INTERACTION_VERBS.has(w) || VERB_FORMS.has(w));
const governs = (w: string) => verbal(w) || PREPOSITIONS.has(w) || RELATIVE.has(w);

const isMark = (w: string | undefined): boolean => w === ',' || w === ';';
const sinceMark = (words: readonly string[]) => words.slice(words.findLastIndex(isMark) + 1);
/** "Detectives believed that", "That Vinter feared prison was a lie"; not "that night", "after that". */
function opensThat(words: readonly string[], at: number): boolean {
  if (words[at] !== 'that') return false;
  const next = words[at + 1];
  if (at === 0 || isMark(words[at - 1])) return next === undefined || DETERMINERS.has(next);
  return !PREPOSITIONS.has(words[at - 1]!);
}
/** After "a day or", "an hour or": no second person. */
const OR_SO = setOf('so two three four five six more');

/**
 * Is a name the subject of what follows it, by the words before it? It is where they are nothing, a title ("the scrap
 * dealer") or a phrase that opens the clause ("in the end"). It is not where one of them takes the name ("detectives
 * who questioned Vinter suspected", "the wife of Vinter feared"), nor inside what others said or thought of the person,
 * nor after a word that leaves it open or denies it ("nobody knows if Vinter feared", "neither Lund nor Vinter").
 * `answers`: the thought is "believed him", which answers what somebody said.
 */
function isSubject(before: readonly string[], answers: boolean): boolean {
  /** "Detectives believed that Lund lied and Vinter feared": what they believed goes on, for no comma ends it. */
  const goesOn = (words: readonly string[]) =>
    sinceMark(words).some((x, i, all) => THINKS.test(x) || (!answers && (CLAIMS.test(x) || opensThat(all, i))));
  let from = before.length;
  for (; from > 0; from--) {
    const w = before[from - 1]!;
    if (isMark(w)) break;
    if (LEFT_OPEN.has(w)) return false;
    const rest = before.slice(0, from - 1);
    if (CONJUNCTIONS.has(w)) {
      // "Everyone but Vinter suspected the guard."
      if (w === 'but' && sinceMark(rest).length > 0 && !sinceMark(rest).some(verbal)) return false;
      if (goesOn(rest)) return false;
      break;
    }
    // "Letters show that"; not "failed to show that".
    if (opensThat(before, from - 1))
      return /^(?:show|record|fact$)/.test(rest.at(-1) ?? '') && !rest.some((x) => x === 'to' || DENIES.has(x));
    if (w === 'or' && !OR_SO.has(before[from] ?? '')) return false;
    if (w !== 'and') continue;
    if (rest.at(-1) === ',') break;
    // "Lustig hinted at a bribe and Poisson believed": a new clause. "Who questioned Lund and Vinter": one more object.
    const first = rest.slice(rest.lastIndexOf(';') + 1);
    if (first.some(verbal) && !first.some((x) => RELATIVE.has(x) || (verbal(x) && x.endsWith('ing')))) {
      if (goesOn(rest) || !sinceMark(rest).some(verbal)) return false;
      break;
    }
    return isTitle(first);
  }
  return isTitle(before.slice(from));
}

/** "The prime suspect Vinter" is a title; "the police suspect Vinter feared" is none. */
const THE_SUSPECT = /\b(?:the|a|his|her|their)(?: (?:main|chief|prime|leading|only|first|second|other))? suspect\b/g;
function isTitle(before: readonly string[]): boolean {
  const lead = before.join(' ').replace(THE_SUSPECT, ' ').split(' ').filter(Boolean);
  // "Before Poisson suspected a trick", "with Vinter suspected": neither says that he did.
  if (['before', 'until', 'with'].includes(lead.at(-1) ?? '')) return false;
  const adverbs = Math.max(0, lead.findIndex((w) => !mayStandBefore(w) || governs(w)));
  const said = lead.slice(PREPOSITIONS.has(lead[adverbs] ?? '') ? adverbs + 1 : adverbs);
  // "The retired dealer Poisson" and "the alleged thief Vinter" are titles too.
  const described = said.length > 2 && /^(?:an?|the|his|her|their)$/.test(said[0]!) && /(?:ed|ing)$/.test(said[1]!);
  const title = described ? [said[0]!, ...said.slice(2)] : said;
  return !title.some(governs) && !leavesOpen([...lead.slice(0, adverbs), ...title]);
}

/**
 * Is a name what ", who …" is said of? Not in "the wife of Vinter, who", "Lund and Vinter, who", nor in "it was Lund,
 * not the electrician Vinter, who".
 */
const isMeant = (before: readonly string[]): boolean =>
  ![before.at(-1), sinceMark(before)[0]].some((w) => w === 'not' || w === 'nor' || w === 'except') &&
  !before.slice(before.findLastIndex(verbal) + 1).some((w) => ['of', 'with', 'near', 'and', 'or'].includes(w));

/** What opens a phrase or a clause of its own: a verb at its end says nothing of the rest of the sentence. */
const OPENS_CLAUSE = setOf(
  'and but when while though although because after once before until since on in despite for with from by to',
);
/** What opens a clause that leads to another: "when Vinter panicked, the guards fled". */
const LEADS_ON = setOf('when as because while since although though after once');
/** "…, or so Lund said", "…, or at least the police said"; not "prison, or worse". */
const OR_SO_SAID = setOf('so at rather not');
const A_LABEL = /^(?:rumou?r|theory|gossip|claim|story|version|allegation|suspicion|verdict)s?$/;
const A_HEARER = new RegExp(`^(?:${HEARERS})$`);
/** At the end of a part of the sentence, like the verbs of OTHERS_SAY: "the court ruled", "one theory:". */
const TELLS_IT = setOf(
  'heard found ruled decided stated testified noted went theory gossip story version motive reason defence defense ' +
    'case verdict explanation suspicion allegation charge accusation headline idea',
);
/**
 * Does the sentence put the thought in somebody else's mouth, or make it a condition, in a part of its own between
 * marks? "Vinter feared prison, the police said", "If the guard is right, Vinter feared prison", "One theory: Vinter
 * feared prison".
 */
function saidByOthers(said: readonly string[], at: number): boolean {
  const parts: string[][] = [[]];
  let here = 0;
  said.forEach((w, i) => {
    if (isMark(w)) parts.push([]);
    else parts.at(-1)!.push(w);
    if (i === at) here = parts.length - 1;
  });
  /** Somebody is named or meant before the verb: not "then told the police", which goes on with the same person. */
  const bySomebody = (words: readonly string[]) => words.some((w) => !mayStandBefore(w));
  return parts.some((words, n) => {
    const first = words[0] ?? '';
    const last = words.at(-1) ?? '';
    if (n === here) return false;
    if (LEFT_OPEN.has(first) || LEFT_OPEN.has(last) || (first === 'or' && OR_SO_SAID.has(words[1] ?? ''))) return true;
    // "The others doubted, but Poisson believed him": two clauses, side by side.
    if (n < here && ['and', 'but', 'so', 'yet'].includes(parts[n + 1]![0] ?? '')) return false;
    // "To the detectives, Vinter feared prison."
    if (n < here && /^to(?: the| a)?(?! (?:end|last)$) \w+$/.test(words.join(' '))) return true;
    if (OPENS_CLAUSE.has(first)) return false;
    // "Rumour: Vinter feared prison", "somebody told Lund: Vinter feared prison".
    if (n < here && (words.includes('told') || (words.length === 1 && A_LABEL.test(first)))) return true;
    // "Vinter feared prison, said Lund."
    if (/^(?:said|says|claimed|claims)$/.test(first) && words.length > 1 && !DENIES.has(words[1]!)) return true;
    if (A_HEARER.test(last) && words.includes('told')) return bySomebody(words.slice(0, words.indexOf('told')));
    // "When Poisson suspected a trick, the others doubted": the clause the thought leads to.
    if (n === here + 1 && n === parts.length - 1 && LEADS_ON.has(parts[here]![0]!)) return false;
    const tells = OTHERS_SAY.test(last) || TELLS_IT.has(last) || opensThat(words, words.length - 1);
    return tells && bySomebody(words.slice(0, -1));
  });
}

/** The words between a person (`own`: what names them) and the thought at `at`, when the sentence makes it theirs. */
function thoughtOfTheirs(said: readonly string[], at: number, own: ReadonlySet<string>): string[] | null {
  let i = at - 1;
  const skip = () => {
    while (i >= 0 && mayStandBefore(said[i]!)) i--;
  };
  const possessive = said[i] === 's' && THOUGHT_NOUNS.has(said[at]!);
  if (possessive) i--;
  skip();
  // "Vinter admitted that he feared prison"; never "Lund told Vinter he feared prison".
  if (PERSON_PRONOUNS.has(said[i] ?? '')) {
    i -= said[i - 1] === 'that' ? 2 : 1;
    const word = OF_ONESELF.exec(said.slice(0, i + 1).join(' '));
    if (!word) return null;
    i -= word[0].trim().split(' ').length;
    skip();
  }
  const who = said[i] === 'who';
  if (who) i--;
  const addsWho = who && said[i] === ',' && own.has(said[i - 1] ?? '');
  /** Where the words that lead to the thought start: what stands between two commas after the name is none of them. */
  let from: number | null = null;
  if (addsWho) i--;
  else if (said[i] === ',') {
    // "Poisson, a scrap dealer, believed him"; never "police, who questioned Vinter, believed him", nor "Vinter, the
    // court ruled, feared prison".
    const open = said.lastIndexOf(',', i - 1);
    const aside = said[open + 1]!;
    // "Vinter, who had hidden them, panicked" is his too: whatever that clause ends in, it is about him.
    if (open < 0 || !(aside === 'who' || (DETERMINERS.has(aside) && !verbal(said[i - 1]!)))) return null;
    from = i + 1;
    i = open - 1;
  }
  if (!own.has(said[i] ?? '')) return null;
  let start = i;
  while (start > 0 && (own.has(said[start - 1]!) || said[start - 1]!.length === 1) && !/[,;]/.test(said[start - 1]!))
    start--;
  const before = said.slice(0, start);
  const answers = /^believ/.test(said[at]!) && ['him', 'her', 'it', 'them'].includes(said[at + 1] ?? '');
  // "Police questioned Vinter, who feared prison": his, though he is not the subject of the first half. "Nobody knows
  // if it was Vinter who feared prison" and "no sign of Vinter's fear" say nothing of the kind.
  if ((possessive || (who && !addsWho)) && leavesOpen(sinceMark(before))) return null;
  return possessive || (who ? isMeant(before) : isSubject(before, answers)) ? said.slice(from ?? i + 1, at) : null;
}

/** More words that leave what a text says open, and the places where a thing is only told: "in the film". */
const IN_DOUBT = new RegExp(
  '\\b(?:possibly|presumably|seemingly|purportedly|reputedly|ostensibly|conceivably|arguably|unlikely|' +
    '(?:rumou?r|word) ha[sd] it|(?<!believed )in (?:(?:a|an|the|one|his|her|their) )?(?:\\w+ ){0,2}' +
    '(?:film|movie|novel|play|opera|version|opinion|dreams?)|' +
    '(?:film|movie|novel|play|opera|series) (?:shows?|says?|has|had)|' +
    "in (?:his|her|their|the police|\\w+['’]s) (?:view|telling|eyes)|by (?:his|her|their|the police|\\w+['’]s) account|" +
    '(?:never|not|nobody|no one|nothing)(?: \\w+)? (?:prove[dns]?|show(?:s|ed|n)|confirm(?:s|ed)))\\b|\\?',
  'i',
);
const doubted = (s: string): boolean =>
  [HEDGE_PATTERN, NOT_KNOWN, DISPUTED_PATTERN, UNVERIFIED_PATTERN, MYTH_PATTERN, IN_DOUBT].some((p) => p.test(s));

/**
 * KI-997: is this thought in the evidence, as this person's own? In stories of fraud and panic the turn is what
 * somebody believed, and the rule refused it even where an ESTABLISHED claim of the block says so. One sentence of an
 * ESTABLISHED claim the block cites, or of a verified quotation of it, must give it to the same person, as the subject
 * of the thought: a claim that detectives suspected somebody after they questioned Vinter records nothing of Vinter's.
 * It must also say it itself: "nobody knows if Vinter feared prison", "neither Lund nor Vinter suspected the guard" and
 * "Vinter, the detectives believed, feared prison" hold every word of the thought and record none. The words are read
 * by their forms and by lists, and where those leave it open the thought stays an invention, as every other one does.
 * What the thought was about is not compared ("believed him", "believed the tower was cursed"): the fact checker reads
 * that.
 */
function thoughtRecorded(t: Thought, claimKeys: readonly string[], scope: ScriptScope): boolean {
  const people = realCast(scope).filter((c) => c.member.kind !== 'POV_PROXY');
  const mine = people.filter((c) => c.tokens.includes(t.who) || c.ranks?.includes(t.who));
  // Of two people who share a name, only the word the script used tells them apart.
  const own = new Set([
    t.who,
    ...mine
      .flatMap((c) => c.tokens)
      .filter((x) => mine.length === 1 && !people.some((p) => p !== mine[0] && p.tokens.includes(x))),
  ]);
  const thought = thoughtOf(t.verb);
  const denied = t.next !== undefined && DENIED.has(t.next);
  return claimKeys
    .filter((k) => scope.evidence.claim(k)?.verdict === 'ESTABLISHED')
    .flatMap((k) => [scope.evidence.claim(k)!.statement, ...scope.evidence.verifiedQuotes(k)])
    .filter((text) => !doubted(text))
    .flatMap(sentences)
    .map(clauseWords)
    .some((said) =>
      said.some((w, at) => {
        if (!thought.includes(w)) return false;
        // "Felt" says nothing by itself: what was felt must be in the evidence too.
        if (FEELING.has(t.verb) && (t.next === undefined || !said.slice(at + 1, at + 4).includes(t.next))) return false;
        const between = thoughtOfTheirs(said, at, own);
        if (!between || saidByOthers(said, at)) return false;
        const next = said[at + 1] ?? '';
        // "Lustig convinced him" is no belief of Lustig's; "Lustig was convinced" is.
        if (OWN_STATE.has(w) && w !== 'worried' && !between.some((x) => BECAME.has(x))) return false;
        // "Vinter was suspected", "was thought a fool", "was suspect number one": what others think of him.
        if (!OWN_STATE.has(w) && between.some((x) => BE.has(x))) return false;
        if (!OWN_STATE.has(w) && w.endsWith('ed') && ABOUT_THEM.has(next)) return false;
        return [...between, next].some((x) => DENIED.has(x)) === denied;
      }),
    );
}

/** Feelings in plain adjectives and verbs, which the thought verbs miss ("Poisson was heartbroken", "he loved it"). */
const FEELINGS = new Set('heartbroken furious humiliated delighted jealous ashamed terrified proud'.split(' '));
const LIKINGS = new Set('loved loves hated hates enjoyed enjoys'.split(' '));

/**
 * KI-997: the feelings a text gives a named person that no ESTABLISHED claim of the block has a word of, in sentences
 * that vouch for none of it. A word list, so it only warns: the fact checker, who reads the evidence, looks at them.
 */
function feelingsGiven(
  text: string,
  subjects: readonly string[],
  claimKeys: readonly string[],
  scope: ScriptScope,
): string[] {
  const firm = claimKeys.filter((k) => scope.evidence.claim(k)?.verdict === 'ESTABLISHED');
  const recorded = new Set(wordTokens(scope.evidence.textFor(firm)).map(stem));
  const out: string[] = [];
  let named = false;
  for (const s of sentences(text)) {
    const words = wordTokens(s);
    words.forEach((w, i) => {
      if (subjects.includes(w)) named = true;
      if (!subjects.includes(w) && !(named && PERSON_PRONOUNS.has(w))) return;
      const after = words.slice(i + 1, i + 5);
      const felt = LIKINGS.has(after[0] ?? '')
        ? after[0]
        : BE.has(after[0] ?? '')
          ? after.slice(1).find((x) => FEELINGS.has(x))
          : undefined;
      if (felt && !recorded.has(stem(felt)) && !vouchedFor(s)) out.push(felt);
    });
  }
  return [...new Set(out)];
}

/**
 * How each verdict that is not ESTABLISHED must be worded. The everyday words among them ("nobody can prove", "maybe")
 * count only where they speak of the claim (evidence.ts, doubtTold; KI-997), in a story as in the presenter's lines.
 */
export const WORDING: Partial<Record<ClaimVerdict, { pattern: RegExp; kind: ScriptFindingKind; what: string }>> = {
  PROBABLE: { pattern: HEDGE_PATTERN, kind: 'PROBABLE_UNHEDGED', what: 'is PROBABLE but the narration does not hedge it ("records suggest", "probably", "it appears")' },
  DISPUTED: { pattern: DISPUTED_PATTERN, kind: 'DISPUTED_AS_FACT', what: 'is DISPUTED but the narration does not say it is disputed' },
  UNVERIFIED: { pattern: UNVERIFIED_PATTERN, kind: 'UNVERIFIED_AS_FACT', what: 'is UNVERIFIED but the narration does not say it cannot be confirmed' },
  MYTH: { pattern: MYTH_PATTERN, kind: 'MYTH_AS_FACT', what: 'is a MYTH but the narration does not frame it as the popular story or legend' },
};
/** KI-997: who reads "nobody can prove" in a block and this finding beside it is told what is wrong with it. */
export const DOUBT_ELSEWHERE = " (the doubt in it does not seem to be about this: say it in the claim's words)";

/** Actions a fictional device may not perform in documented history (interaction verbs plus transactions and deeds). */
const ACTION_VERBS = new Set([
  ...INTERACTION_VERBS,
  ...'buys bought sells sold signs signed pays paid bids bid trades traded borrows borrowed lends lent invests invested wins won loses lost owns owned inherits inherited founds founded orders ordered writes wrote publishes published plants planted ships shipped sues sued testifies testified votes voted marries married'.split(' '),
]);

const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';
/** A year or a calendar date ("1637", "14 January", "January 14th"): a fictional act with one becomes a dated historical claim. */
const DATE_PATTERN = new RegExp(`\\b(?:1[0-9]{3}|20[0-9]{2})\\b|\\b(?:${MONTHS})\\s+\\d{1,2}(?:st|nd|rd|th)?\\b|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${MONTHS})\\b`, 'i');

const CONNECTORS = new Set(['but', 'so', 'meanwhile', 'now', 'then', 'and', 'yet', 'still', 'today', 'soon', 'later']);
const SYMBOLS = /[&%#@*_~\\/[\]{}<>|^=+]|\b(?:c|ca|fl|approx|etc|vs)\.(?=\s|$)|\b(?:e\.g|i\.e)\.|\d\s*[–-]\s*\d/i;
const STOPWORDS = new Set('the a an of to in and or but that this it is was were be been for on at by with as from into than then they he she his her its their our we you i not no so'.split(' '));

const PAUSE_RANK = { NONE: 0, MICRO: 1, SHORT: 2, MEDIUM: 3, LONG: 4 } as const;

/**
 * What a story of an anthology episode never says (docs/design/ANTHOLOGY_EPISODES.md §6.3): the episode's presenter
 * carries the episode, and the story is shown again in other contexts, so it never refers to the episode, another
 * story, the presenter's segments or the channel. A phrase list, stated as such: it finds the common cases.
 */
export const EPISODE_REFERENCE_PATTERN = /\b(welcome back|next (story|up)|this episode|previous story|subscribe|like and)\b/i;

/** The words of a narration that refer to the episode around a story ("welcome back", "next story", "subscribe"…), or null. */
export function episodeReference(text: string): string | null {
  return EPISODE_REFERENCE_PATTERN.exec(text)?.[0] ?? null;
}

// ── Block rules ──────────────────────────────────────────────────────────────

/** Classes a block may take, given the classes of the beats it realises. */
const COMPATIBLE: Record<Exclude<ScriptBlockClass, 'FRAMING'>, ReadonlySet<string>> = {
  DOCUMENTED: new Set(['DOCUMENTED']),
  UNCERTAIN: new Set(['DOCUMENTED', 'UNCERTAIN']),
  RECONSTRUCTION: new Set(['DOCUMENTED', 'RECONSTRUCTION', 'UNCERTAIN']),
  FICTION: new Set(['FICTION', 'RECONSTRUCTION']),
};

function blockFindings(b: DraftBlock, sectionSeq: number, scope: ScriptScope, out: ScriptFinding[]): void {
  const at = `Block ${b.key}`;
  const f = (kind: ScriptFindingKind, detail: string, about?: readonly string[]) =>
    out.push({ kind, ref: b.key, detail: `${at}: ${detail}`, ...(about ? { about } : {}) });
  const text = b.text;
  const words = new Set(wordTokens(text));
  const fictional = spokenDevices(scope);
  const real = realCast(scope);
  const povPresent = fictional.some((c) => c.member.kind === 'POV_PROXY');
  const fictionalTokens = fictional.flatMap((c) => c.tokens);
  // "The major feared for his men" is about Major Meredith: here a rank stands beside what the person does (KI-997).
  const realTokens = real.flatMap((c) => [...c.tokens, ...(c.ranks ?? [])]);
  const verdict = (k: string) => scope.evidence.claim(k)?.verdict;
  /** The channel uses no fiction devices: no invented lines, thoughts or motives. */
  const forbidden = scope.fictionDevices === 'forbidden';

  // Evidence boundary.
  const outside = b.claimKeys.filter((k) => !scope.claimSet.has(k));
  if (outside.length) f('CLAIM_OUTSIDE_ARCHITECTURE', `cites ${outside.join(', ')}, which the approved architecture does not cite`, outside);
  if (b.infoClass !== 'FRAMING' && b.beatIds.length === 0) f('NOT_IN_ARCHITECTURE', 'realises no beat of the architecture: narration tells the approved story, nothing else');
  const foreign = b.beatIds.filter((id) => scope.beats.get(id)?.sequence !== sectionSeq);
  if (foreign.length) out.push({ kind: 'BEAT_FROM_OTHER_SEQUENCE', ref: b.key, detail: `${at} tells ${foreign.join(', ')}, from another sequence` });
  if ((b.infoClass === 'DOCUMENTED' || b.infoClass === 'UNCERTAIN' || b.infoClass === 'RECONSTRUCTION') && b.claimKeys.length === 0) {
    f('BLOCK_WITHOUT_EVIDENCE', `${b.infoClass.toLowerCase()} narration that cites no claim`, []);
  }

  /**
   * KI-997: a claim may be cited only because the block says its figure (the code links it for that), and the finding
   * says so: whoever mends it can then change the figure, not only the class or the wording.
   */
  const forFigures = (keys: readonly string[]): string => {
    const said = keys.flatMap((k) =>
      figuresResting(text, b.claimKeys, k, scope).map((x) => `${x} is a figure of ${k}`),
    );
    return said.length ? ` (${said.join('; ')})` : '';
  };

  // Information classes.
  if (b.infoClass !== 'FRAMING') {
    const classes = beatClasses(scope, b.beatIds);
    const bad = [...classes].filter((c) => !COMPATIBLE[b.infoClass as Exclude<ScriptBlockClass, 'FRAMING'>].has(c));
    if (b.infoClass === 'FICTION' && !classes.has('FICTION')) {
      f('FICTION_NOT_ALLOWED', `is fiction, but the beats it tells (${b.beatIds.join(', ') || 'none'}) are not FICTION beats of the architecture`);
    } else if (bad.length) {
      f('CLASS_MISMATCH', `is ${b.infoClass} but tells ${b.beatIds.map((id) => `${id} (${scope.beats.get(id)?.beat.basis})`).join(', ')}; the narration must keep the beat's class`);
    }
  }
  if (b.infoClass === 'DOCUMENTED') {
    const weak = b.claimKeys.filter((k) => verdict(k) !== 'ESTABLISHED');
    const rests = weak.map((k) => `${k} (${verdict(k)})`).join(', ');
    if (weak.length)
      f(
        'DOCUMENTED_NOT_ESTABLISHED',
        `is stated as documented fact but rests on ${rests}: tell it as uncertain history${forFigures(weak)}`,
        weak,
      );
  }
  if (b.infoClass === 'FRAMING' && (b.claimKeys.length > 0 || extractFigures(text).length > 0)) f('FRAMING_WITH_FACTS', 'a framing line carries no facts: no claims, figures or dates');

  // Uncertainty wording, per claim that is not ESTABLISHED.
  const byKind = new Map<ScriptFindingKind, string[]>();
  for (const k of b.claimKeys) {
    const v = verdict(k);
    const rule = v ? WORDING[v] : undefined;
    if (!rule) continue;
    const mythOutside = v === 'MYTH' && b.infoClass !== 'UNCERTAIN';
    if (mythOutside || !doubtTold(text, k, b.claimKeys, scope.evidence))
      byKind.set(rule.kind, [...(byKind.get(rule.kind) ?? []), k]);
  }
  for (const [kind, keys] of byKind) {
    const rule = Object.values(WORDING).find((r) => r!.kind === kind)!;
    const myth = kind === 'MYTH_AS_FACT' && b.infoClass !== 'UNCERTAIN' ? ` (and myth belongs in uncertain narration, not ${b.infoClass})` : '';
    const elsewhere = !myth && rule.pattern.test(text) ? DOUBT_ELSEWHERE : '';
    f(kind, `${keys.join(', ')} ${rule.what}${elsewhere}${myth}${forFigures(keys)}`, keys);
  }

  // Figures, people, names.
  if (b.infoClass === 'FICTION') {
    const figures = extractFigures(text);
    if (figures.length)
      f('FICTION_WITH_FACTS', `fiction carries no facts, but it states ${figures.join(', ')}`, figures);
  } else if (b.infoClass !== 'FRAMING') {
    const fig = blockFigures(text, b.claimKeys, scope);
    if (fig.unsupported.length)
      f(
        'UNSUPPORTED_FIGURE',
        `${fig.unsupported.join(', ')} is in no claim of the approved architecture`,
        fig.unsupported,
      );
    // KI-925: a bare number in words is as often the writer's own arithmetic or a turn of phrase as a mistake: a warning.
    if (fig.unstated.length) out.push({ kind: 'NUMBER_IN_WORDS_UNSTATED', ref: b.key, detail: `${at} says ${fig.unstated.map((n) => `"${n}"`).join(', ')}, which no claim of the approved architecture states; check it against the evidence (the writer's own sum or conversion stands when it is right)` });
    if (fig.weak.length) {
      const from = fig.weak.map((w) => `${w.figure} stands only in ${w.claimKey} (${verdict(w.claimKey)})`).join(', ');
      out.push({
        kind: 'FIGURE_FROM_WEAK_CLAIM',
        ref: b.key,
        detail: `${at}: ${from}, which the block does not cite; check that it is right here`,
      });
    }
  }
  const outsiders = peopleMentioned([text], scope.outsiders);
  if (outsiders.length)
    f(
      'PERSON_OUTSIDE_ARCHITECTURE',
      `names ${outsiders.join(', ')}, whom the approved architecture does not include`,
      outsiders,
    );
  const unknown = unknownProperNouns(text, scope.known);
  if (unknown.length)
    f('UNKNOWN_NAME', `names ${unknown.join(', ')}, which the evidence and the cast do not know`, unknown);

  // Fiction boundary.
  const fictionHere = fictionalMentions(text, scope);
  if (b.infoClass === 'DOCUMENTED' && (fictionHere.length > 0 || (povPresent && SECOND_PERSON.test(text)))) {
    f('FICTION_IN_DOCUMENTED', `a fictional device (${fictionHere.map((id) => scope.cast.get(id)?.member.name ?? id).join(', ') || 'the viewer'}) in narration presented as documented fact`);
  }
  if (subjectVerbObject(text, fictionalTokens, INTERACTION_VERBS, realTokens) || subjectVerbObject(text, realTokens, INTERACTION_VERBS, fictionalTokens)) {
    f('FICTION_REAL_INTERACTION', 'a fictional character and a real person interact; fictional characters may only observe real people');
  }
  const actsInDocumented = [...beatClasses(scope, b.beatIds)].includes('DOCUMENTED') && subjectVerbObject(text, fictionalTokens.filter((t) => t !== 'your'), ACTION_VERBS);
  const datedAct = sentences(text).some((s) => subjectVerbObject(s, fictionalTokens.filter((t) => t !== 'your'), ACTION_VERBS) && DATE_PATTERN.test(s));
  if (actsInDocumented || datedAct) {
    f('FICTION_DOCUMENTED_ACT', `a fictional character performs ${datedAct ? 'a dated act' : 'an act in documented history'}; fiction may observe history, never make it`);
  }

  // Speech and quotations.
  const verifiedIn = (q: string) => b.claimKeys.some((k) => scope.evidence.verifiedQuotes(k).some((v) => quoteFoundIn(q, v)));
  if (b.speakerId) {
    const sp = scope.cast.get(b.speakerId);
    if (!sp) f('UNDECLARED_SPEAKER', `the speaker ${b.speakerId} is not in the architecture's cast`);
    else if (!sp.fictional && b.speechKind !== 'RECORDED_QUOTE') f('REAL_PERSON_INVENTED_SPEECH', `${sp.member.name} is a real person: only a recorded quotation may be put in their mouth`);
    else if (sp.fictional && b.speechKind === 'RECORDED_QUOTE') f('FICTIONAL_RECORDED_QUOTE', `${sp.member.name} is a fictional device and cannot have a recorded quotation`);
    if (sp && !sp.fictional && b.speechKind === 'RECORDED_QUOTE') {
      const quoted = quotedPassages(text, 2);
      const spoken = quoted.length ? quoted : [text];
      if (!spoken.every(verifiedIn)) f('UNVERIFIED_RECORDED_QUOTE', `the words given to ${sp.member.name} are not a verified quotation of ${b.claimKeys.join(', ') || 'any cited claim'}`);
    }
    if (sp?.fictional && b.speechKind === 'INVENTED' && b.infoClass !== 'FICTION') f('CLASS_MISMATCH', `an invented line of ${sp.member.name} is FICTION, not ${b.infoClass}`);
    if (sp?.fictional && forbidden) f('FICTION_INVENTED_LINE', `${sp.member.name} is given a line, but the channel uses no fiction devices: nobody speaks words the sources do not record`);
  } else {
    const namesReal = realTokens.some((t) => words.has(t));
    for (const q of quotedPassages(text)) {
      if (verifiedIn(q)) continue;
      if (b.infoClass === 'FICTION' && !namesReal) {
        // An invented line of a fictional device, labelled as fiction: allowed only where the channel allows fiction devices.
        if (forbidden) f('FICTION_INVENTED_LINE', `"${q}" is an invented line, but the channel uses no fiction devices: no invented dialogue`);
        continue;
      }
      f('FABRICATED_QUOTE', `"${q}" is in quotation marks but is not a verified quotation of the block's claims`);
    }
  }

  // Thoughts and motives: a warning, or (fiction devices forbidden) blocking, for real people and devices alike.
  const realSubjects = realTokens.filter((t) => t !== 'you' && t !== 'your');
  if (forbidden) {
    const subjects = [...realSubjects, ...fictionalTokens.filter((t) => t !== 'you' && t !== 'your')];
    const invented = thoughtsGiven(text, subjects).flat().filter((t) => !thoughtRecorded(t, b.claimKeys, scope));
    if (invented.length) {
      const about = [...new Set(invented.map((t) => `${t.who}:${thoughtOf(t.verb)[0]}`))];
      f(
        'INVENTED_INTERIORITY',
        `"${invented[0]!.sentence}" gives someone a thought, feeling or motive no source records, and the channel invents none: say what the record shows, or that nobody knows`,
        about,
      );
    }
    const felt = feelingsGiven(text, subjects, b.claimKeys, scope);
    if (felt.length) {
      const what = `may give a person a feeling no cited claim records (${felt.join(', ')})`;
      const detail = `${at} ${what}; check it against the evidence, or say what the record shows`;
      out.push({ kind: 'FEELING_UNRECORDED', ref: b.key, detail });
    }
  } else if (subjectVerbObject(text, realSubjects, MENTAL_VERBS) && !HEDGE_PATTERN.test(text) && !UNKNOWABLE.test(text)) {
    out.push({ kind: 'REAL_INTERIORITY', ref: b.key, detail: `${at} may give a real person thoughts or feelings no source records; frame them ("we can't know what he thought")` });
  }

  // A story of an anthology episode stands on its own: no word of the episode around it (blocking).
  if (scope.episodeStory) {
    const reference = episodeReference(text);
    if (reference) f('EPISODE_REFERENCE', `"${reference}" speaks of the episode, another story, the presenter or the channel; a story of an anthology stands on its own and is shown again elsewhere: say it without the reference, or cut it`);
  }

  // Warnings.
  const bare = b.visual.mustShow.filter((m) => m.claimKeys.length === 0);
  if (bare.length) out.push({ kind: 'VISUAL_WITHOUT_EVIDENCE', ref: b.key, detail: `${at}: must show ${bare.map((m) => `"${m.detail}"`).join(', ')} without the claims that ground it` });
  if (b.wordCount > 90) out.push({ kind: 'LONG_BLOCK', ref: b.key, detail: `${at} runs ${b.wordCount} words; split it so each block carries one beat` });
  const symbol = SYMBOLS.exec(text);
  if (symbol) out.push({ kind: 'UNSPOKEN_SYMBOLS', ref: b.key, detail: `${at} has "${symbol[0]}", which a narrator cannot read as written; write it as it is spoken` });
}

// ── Script rules ─────────────────────────────────────────────────────────────

export interface CheckOptions {
  target: RuntimeTarget;
  /** The fact issues this version answers for (`factIssuesOf`: its own and those it carries); open CRITICAL ones block approval until fixed. */
  factIssues?: readonly ScriptIssue[];
  /** The version this one refines: its refrains and callbacks must survive. */
  previous?: ScriptDraft | null;
  /** Lines kept on purpose (a refinement's kept lines): never cut candidates. */
  kept?: readonly string[];
}

/** All findings for a script version, in script order. */
/** Every finding of a draft, without the warnings the channel's script style relaxes (a blocking kind is never relaxed). */
export function checkScript(draft: ScriptDraft, scope: ScriptScope, opts: CheckOptions): ScriptFinding[] {
  const relaxed = new Set(scope.style?.relaxedFindings ?? []);
  const all = allFindings(draft, scope, opts);
  return relaxed.size ? all.filter((f) => !relaxed.has(f.kind) || isBlocking(f)) : all;
}

function allFindings(draft: ScriptDraft, scope: ScriptScope, opts: CheckOptions): ScriptFinding[] {
  const out: ScriptFinding[] = [];
  const blocks = allBlocks(draft);

  // Every sequence told.
  for (const s of scope.architecture.sequences) {
    const sec = draft.sections.find((x) => x.sequence === s.number);
    if (!sec || sec.blocks.length === 0) out.push({ kind: 'SEQUENCE_MISSING', ref: `S${s.number}`, detail: `Sequence ${s.number} "${s.title}" has no narration` });
  }
  for (const sec of draft.sections) for (const b of sec.blocks) blockFindings(b, sec.sequence, scope, out);

  // The central question: posed early, answered at the end.
  const timing = scriptTiming(blocks, opts.target);
  const posed = blocks.find((b) => b.centralQuestion === 'POSED');
  const answered = blocks.find((b) => b.centralQuestion === 'ANSWERED');
  if (!posed) out.push({ kind: 'CENTRAL_QUESTION_NOT_POSED', ref: null, detail: `No block poses the central question ("${scope.architecture.centralQuestion}")` });
  else {
    const before = blocks.slice(0, blocks.indexOf(posed)).reduce((n, b) => n + b.estimatedDurationSec, 0);
    if (timing.totalSec > 0 && before / timing.totalSec > 1 / 3) out.push({ kind: 'QUESTION_POSED_LATE', ref: posed.key, detail: `The central question is posed only at ${Math.round((before / timing.totalSec) * 100)}% of the runtime (block ${posed.key})` });
  }
  const lastTwo = draft.sections.slice(-2).flatMap((s) => s.blocks);
  if (!answered || !lastTwo.includes(answered)) {
    out.push({ kind: 'CENTRAL_QUESTION_ABANDONED', ref: answered?.key ?? null, detail: answered ? `The central question is answered in block ${answered.key}, not at the end of the film` : 'No block answers the central question' });
  }

  // Runtime.
  const runtime = `script ${clock(timing.totalSec)} against a target of ${clock(timing.targetSec)} (${clock(timing.minSec)}–${clock(timing.maxSec)})`;
  if (timing.fit === 'OFF') out.push({ kind: 'RUNTIME_OFF', ref: null, detail: `Runtime far from the target: ${runtime}` });
  else if (timing.fit === 'NEAR') out.push({ kind: 'RUNTIME_NEAR', ref: null, detail: `Runtime outside the target range: ${runtime}` });
  for (const s of draft.sections) {
    const planned = s.plan?.targetSec || s.targetDurationSec || 0;
    const actual = sectionDurationSec(s);
    if (planned > 0 && actual > 0 && (actual < planned * 0.5 || actual > planned * 1.6)) {
      out.push({ kind: 'RUNTIME_BALANCE', ref: `S${s.sequence}`, detail: `Section ${s.sequence} runs ${clock(actual)} against ${clock(planned)} planned` });
    }
  }

  // Fact checker's critical issues on a block (this version's own, and those it carries from the version before it).
  out.push(...factIssueFindings(blocks, opts.factIssues ?? []));

  // The script quality rules, then (over the maximum) where to cut.
  const craft = craftFindings(draft, scope, timing, { previous: opts.previous });
  storyShape(draft, scope, out);
  spokenLanguage(draft, timing.totalSec, craft.refrains, out);
  performance(draft, out);
  pronunciation(draft, scope, out);
  out.push(...craft.findings);
  out.push(...evidenceInvariants(draft, scope, opts.previous ?? null));
  editorialFindings(draft, scope, out);
  const plan = trimPlan(draft, timing, out, protectedBlocks(draft, scope, craft.refrains, opts.kept), scope);
  if (plan) out.push({ kind: 'RUNTIME_PLAN', ref: null, detail: `Over the ${clock(plan.maxSec)} maximum by ${clock(plan.overMaxSec)}: cut or compress first ${plan.candidates.slice(0, 8).map((c) => `${c.ref} (${c.reasons.join(', ')})`).join('; ') || '(no obvious candidate)'}` });
  return out;
}

/**
 * The fact checker's open critical issues on a version's blocks (its own and those it carries: `factIssuesOf`). Only a
 * change to the block's narration can settle one (a delivery or a visual edit leaves the faulty words as they were),
 * and the changed narration must be fact-checked again (FACT_RECHECK_REQUIRED). An issue recorded before the checked
 * text was kept cannot tell what changed: an edited block then needs the fact check again too. An issue on a ref that
 * names no block of the version (a section, a key the checker got wrong) cannot be settled by an edit: it blocks until
 * a new version's fact check (all fail closed). OPEN_CRITICAL_FACT_ISSUE: the words are still spoken, or no block.
 */
export function factIssueFindings(blocks: readonly Pick<DraftBlock, 'key' | 'text' | 'editedAt'>[], issues: readonly ScriptIssue[]): ScriptFinding[] {
  const out: ScriptFinding[] = [];
  for (const i of issues) {
    if (!openCritical(i)) continue;
    const found = `the fact checker found "${i.note}"${i.carriedFrom ? ` in v${i.carriedFrom}` : ''}`;
    const b = blocks.find((x) => x.key === i.ref);
    if (!b) {
      out.push({ kind: 'OPEN_CRITICAL_FACT_ISSUE', ref: i.ref, detail: `${i.ref}: ${found}, on no block of this version, so no edit can settle it: make a new version (a fact check, or a rewrite) once it is dealt with` });
      continue;
    }
    const rewritten = i.checkedText !== undefined ? spokenText(b.text) !== spokenText(i.checkedText) : b.editedAt !== null;
    if (!rewritten) out.push({ kind: 'OPEN_CRITICAL_FACT_ISSUE', ref: b.key, detail: `Block ${b.key}: ${found} and it is not fixed; change the block's narration or rewrite its section` });
    else out.push({ kind: 'FACT_RECHECK_REQUIRED', ref: b.key, detail: `Block ${b.key}: its narration changed after ${found}; run a fact check of this version before approval` });
  }
  return out;
}

/** Where to cut, and what never to cut, for a version over its maximum (null when it fits). */
export function cutPlan(draft: ScriptDraft, scope: ScriptScope, opts: CheckOptions): { plan: TrimPlan | null; text: string | null; refrains: Refrain[] } {
  const timing = scriptTiming(allBlocks(draft), opts.target);
  const craft = craftFindings(draft, scope, timing, { previous: opts.previous });
  const plan = trimPlan(draft, timing, [...checkScript(draft, scope, opts)], protectedBlocks(draft, scope, craft.refrains, opts.kept), scope);
  return { plan, text: plan ? renderTrimPlan(plan) : null, refrains: craft.refrains };
}

/** The kinds the script quality rules report (craft.ts): one blocking, the rest warnings. */
export const CRAFT_KINDS: readonly ScriptFindingKind[] = ['PERSON_WITHOUT_EVIDENCE', 'ASSERTION_UNCITED', 'CLAIM_LINK_LOST', 'UNCERTAINTY_UPGRADED', ...SCRIPT_FINDING_KINDS.slice(SCRIPT_FINDING_KINDS.indexOf('RETOLD_CONTENT'))];

export interface RuleDigest {
  words: number;
  runtime: string;
  /** How far over the acceptable maximum it runs (null within it). */
  overMax: string | null;
  /** The quality rules' findings by kind: how many, and where. */
  counts: Partial<Record<ScriptFindingKind, number>>;
  where: Partial<Record<ScriptFindingKind, string>>;
  /** The findings themselves (the first 80). */
  details: string[];
  /** Deliberate repetition the rules recognised, and leave alone. */
  repetition: string[];
  /** Over the maximum: the blocks to cut or compress first, ranked. */
  cutFirst: string[];
}

/**
 * A version as the script quality rules see it, compactly — for the job log,
 * so a run shows what the rules find in the version it starts from, the
 * versions it replaces and the one it makes.
 */
export function ruleDigest(draft: ScriptDraft, scope: ScriptScope, opts: CheckOptions): RuleDigest {
  const timing = scriptTiming(allBlocks(draft), opts.target);
  const found = checkScript(draft, scope, opts).filter((f) => CRAFT_KINDS.includes(f.kind) && f.kind !== 'RUNTIME_PLAN');
  const { plan, refrains } = cutPlan(draft, scope, opts);
  const counts: Partial<Record<ScriptFindingKind, number>> = {};
  const where: Partial<Record<ScriptFindingKind, string[]>> = {};
  for (const f of found) {
    counts[f.kind] = (counts[f.kind] ?? 0) + 1;
    (where[f.kind] ??= []).push(f.ref ?? 'script');
  }
  return {
    words: timing.words,
    runtime: clock(timing.totalSec),
    overMax: timing.totalSec > timing.maxSec ? clock(timing.totalSec - timing.maxSec) : null,
    counts,
    where: Object.fromEntries(Object.entries(where).map(([k, refs]) => [k, refs.join(', ')])),
    details: found.slice(0, 80).map((f) => f.detail),
    repetition: refrains.map((r) => (r.kind === 'ESCALATION' ? `escalation in ${r.refs.join(', ')}` : `${r.kind.toLowerCase()} "${r.phrase}" (${r.refs.join(', ')})`)),
    cutFirst: plan?.candidates.map((c) => `${c.ref} (${c.sec.toFixed(1)} s): ${c.reasons.join('; ')}`) ?? [],
  };
}

function storyShape(draft: ScriptDraft, scope: ScriptScope, out: ScriptFinding[]): void {
  const blocks = allBlocks(draft);
  // Runs of documented facts with nobody in them.
  let run: DraftBlock[] = [];
  const flush = () => {
    if (run.length >= 4) out.push({ kind: 'CONSECUTIVE_FACTS', ref: run[0]!.key, detail: `${run.length} documented blocks in a row with nobody in them (${run[0]!.key}–${run.at(-1)!.key}): let a person carry the facts` });
    run = [];
  };
  for (const s of draft.sections) {
    for (const b of s.blocks) {
      if (b.infoClass === 'DOCUMENTED' && !humanIn(b, scope)) run.push(b);
      else flush();
    }
    flush();
  }
  for (const s of draft.sections) {
    const words = s.blocks.reduce((n, b) => n + b.wordCount, 0);
    const exposition = s.blocks.filter((b) => b.infoClass === 'DOCUMENTED' && !humanIn(b, scope)).reduce((n, b) => n + b.wordCount, 0);
    if (words >= 60 && exposition / words > 0.7) out.push({ kind: 'EXPOSITION_HEAVY', ref: `S${s.sequence}`, detail: `Section ${s.sequence} is ${Math.round((exposition / words) * 100)}% exposition with nobody in it` });
  }
  const narrated = blocks.filter((b) => b.infoClass !== 'FRAMING');
  const human = narrated.filter((b) => humanIn(b, scope)).length;
  if (narrated.length >= 6 && human / narrated.length < 0.4) out.push({ kind: 'LOW_HUMAN_PRESENCE', ref: null, detail: `Only ${Math.round((human / narrated.length) * 100)}% of the narration has a person in it` });
  const total = blocks.reduce((n, b) => n + b.wordCount, 0);
  const creative = blocks.filter((b) => b.infoClass === 'RECONSTRUCTION' || b.infoClass === 'FICTION').reduce((n, b) => n + b.wordCount, 0);
  const fiction = blocks.filter((b) => b.infoClass === 'FICTION').reduce((n, b) => n + b.wordCount, 0);
  if (total > 0 && (creative / total > 0.4 || fiction / total > 0.25)) {
    out.push({ kind: 'RECONSTRUCTION_BUDGET', ref: null, detail: `Reconstruction and fiction are ${Math.round((creative / total) * 100)}% of the words (fiction ${Math.round((fiction / total) * 100)}%); the budget is 40% (fiction 25%)` });
  }
}

function spokenLanguage(draft: ScriptDraft, totalSec: number, refrains: readonly Refrain[], out: ScriptFinding[]): void {
  const narration = allBlocks(draft).filter((b) => !b.speakerId);
  const all = narration.flatMap((b) => sentences(b.text).map((s) => ({ s, key: b.key })));
  // Openings counted without escalation runs ("Not one. Not ten.") — they repeat on purpose.
  const counted = narration.filter((b) => !inEscalation(b, refrains)).flatMap((b) => sentences(b.text).map((s) => ({ s, key: b.key })));
  const lengths = all.map((x) => wordTokens(x.s).length);
  const long = all.filter((_, i) => lengths[i]! > 32);
  const avg = lengths.length ? lengths.reduce((a, b) => a + b, 0) / lengths.length : 0;
  if (long.length >= 3 || avg > 20) {
    out.push({ kind: 'LONG_SENTENCES', ref: long[0]?.key ?? null, detail: `${long.length} sentences over 32 words${long.length ? ` (first in ${long[0]!.key})` : ''}; average ${avg.toFixed(1)} words` });
  }
  // Openings.
  const firsts = counted.map((x) => wordTokens(x.s)[0] ?? '').filter(Boolean);
  const counts = new Map<string, number>();
  for (const w of firsts) counts.set(w, (counts.get(w) ?? 0) + 1);
  const [topWord, topCount] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
  const pairs = new Map<string, number>();
  for (const x of counted) {
    const p = wordTokens(x.s).slice(0, 2).join(' ');
    if (p.includes(' ')) pairs.set(p, (pairs.get(p) ?? 0) + 1);
  }
  const repeatedPairs = [...pairs.entries()].filter(([, n]) => n >= 4);
  if ((topCount >= 6 && topCount / Math.max(firsts.length, 1) > 0.2) || repeatedPairs.length) {
    out.push({ kind: 'REPETITIVE_OPENINGS', ref: null, detail: [topCount >= 6 && topCount / firsts.length > 0.2 ? `${topCount} of ${firsts.length} sentences open with "${topWord}"` : '', ...repeatedPairs.map(([p, n]) => `"${p}…" opens ${n} sentences`)].filter(Boolean).join('; ') });
  }
  // Repeated phrases (four words, not all function words).
  const grams = new Map<string, number>();
  for (const b of narration) {
    const w = wordTokens(b.text);
    for (let i = 0; i + 4 <= w.length; i++) {
      const g = w.slice(i, i + 4);
      if (g.every((x) => STOPWORDS.has(x))) continue;
      const k = g.join(' ');
      grams.set(k, (grams.get(k) ?? 0) + 1);
    }
  }
  // A refrain or callback repeats on purpose: not a repeated phrase.
  const repeated = [...grams.entries()].filter(([g, n]) => n >= 3 && !partOfRefrain(g, refrains)).sort((a, b) => b[1] - a[1]);
  if (repeated.length) out.push({ kind: 'REPEATED_PHRASES', ref: null, detail: repeated.slice(0, 3).map(([g, n]) => `"${g}" ×${n}`).join(', ') });
  // Stock phrases, in the narrator's own words (the writing engine's lexicon, shared with the prompts): not in a name or a quotation.
  const stock = narration.flatMap((b) => stockPhrases(b.text).map((p) => `"${p}" (${b.key})`));
  if (stock.length) out.push({ kind: 'AI_PHRASES', ref: null, detail: `Stock phrases: ${stock.slice(0, 6).join(', ')}${stock.length > 6 ? ` (+${stock.length - 6} more)` : ''}` });
  // Questions.
  const questions = all.filter((x) => x.s.trim().endsWith('?'));
  let streak = 0;
  let maxStreak = 0;
  for (const x of all) {
    streak = x.s.trim().endsWith('?') ? streak + 1 : 0;
    maxStreak = Math.max(maxStreak, streak);
  }
  const minutes = Math.max(totalSec / 60, 1);
  if (questions.length / minutes > 1.5 || maxStreak >= 3) {
    out.push({ kind: 'RHETORICAL_QUESTIONS', ref: questions[0]?.key ?? null, detail: `${questions.length} questions in ${minutes.toFixed(1)} minutes${maxStreak >= 3 ? `, ${maxStreak} in a row` : ''}` });
  }
  // Section openings.
  const opens = draft.sections.slice(1).map((s) => wordTokens(s.blocks[0]?.text ?? '')[0] ?? '').filter((w) => CONNECTORS.has(w));
  const openCounts = new Map<string, number>();
  for (const w of opens) openCounts.set(w, (openCounts.get(w) ?? 0) + 1);
  const formulaic = [...openCounts.entries()].filter(([, n]) => n >= 3);
  if (formulaic.length) out.push({ kind: 'FORMULAIC_TRANSITIONS', ref: null, detail: formulaic.map(([w, n]) => `${n} sections open with "${w}"`).join('; ') });
}

function performance(draft: ScriptDraft, out: ScriptFinding[]): void {
  const blocks = allBlocks(draft);
  if (blocks.length === 0) return;
  const paused = blocks.filter((b) => PAUSE_RANK[b.delivery.pauseAfter.length] >= 2 || PAUSE_RANK[b.delivery.pauseBefore.length] >= 2).length;
  const long = blocks.filter((b) => b.delivery.pauseAfter.length === 'LONG' || b.delivery.pauseBefore.length === 'LONG').length;
  if (paused / blocks.length > 0.5 || long > Math.max(4, draft.sections.length)) {
    out.push({ kind: 'PAUSE_OVERUSE', ref: null, detail: `Pauses on ${paused} of ${blocks.length} blocks (${long} long): pause for reveals, numbers and turns, not after every block` });
  }
  const emphasised = blocks.filter((b) => b.delivery.emphasis.length > 0).length;
  const heavy = blocks.filter((b) => b.delivery.emphasis.length > 3);
  if (emphasised / blocks.length > 0.5 || heavy.length) {
    out.push({ kind: 'EMPHASIS_OVERUSE', ref: heavy[0]?.key ?? null, detail: `Emphasis on ${emphasised} of ${blocks.length} blocks${heavy.length ? `; ${heavy.map((b) => b.key).join(', ')} stress more than three words` : ''}` });
  }
  // Long stretches without a pause or a new section.
  for (const s of draft.sections) {
    let acc = 0;
    let start: DraftBlock | null = null;
    for (const b of s.blocks) {
      if (PAUSE_RANK[b.delivery.pauseBefore.length] >= 2) {
        acc = 0;
        start = null;
      }
      start ??= b;
      acc += b.estimatedDurationSec;
      if (acc > 75) {
        out.push({ kind: 'LONG_UNBROKEN_NARRATION', ref: start.key, detail: `${Math.round(acc)} seconds without a pause from ${start.key} to ${b.key}` });
        acc = 0;
        start = null;
        continue;
      }
      if (PAUSE_RANK[b.delivery.pauseAfter.length] >= 2) {
        acc = 0;
        start = null;
      }
    }
  }
}

function pronunciation(draft: ScriptDraft, scope: ScriptScope, out: ScriptFinding[]): void {
  const pending = draft.pronunciations.filter((p) => p.needsReview);
  if (pending.length) out.push({ kind: 'PRONUNCIATION_REVIEW', ref: null, detail: `${pending.length} pronunciation note(s) to confirm: ${pending.map((p) => p.term).slice(0, 8).join(', ')}${pending.length > 8 ? '…' : ''}` });
  const spoken = new Set(wordTokens(allBlocks(draft).map((b) => b.text).join('\n')));
  const noted = new Set(draft.pronunciations.flatMap((p) => wordTokens(p.term)));
  const names = [...scope.cast.values()]
    .filter((c) => c.member.kind === 'REAL_PERSON' || c.member.kind === 'FICTIONAL_COMPOSITE')
    .filter((c) => c.tokens.some((t) => spoken.has(t)))
    .filter((c) => !nameTokens(c.member.name).some((t) => noted.has(t)))
    .map((c) => c.member.name);
  if (names.length) out.push({ kind: 'NAME_WITHOUT_PRONUNCIATION', ref: null, detail: `No pronunciation note for ${names.join(', ')}` });
}

export const sectionOf = (draft: ScriptDraft, key: string): DraftSection | undefined => draft.sections.find((s) => s.blocks.some((b) => b.key === key));
export const timingOf = (draft: ScriptDraft, target: RuntimeTarget) => scriptTiming(allBlocks(draft), target);
export { SCRIPT_TIMING };
