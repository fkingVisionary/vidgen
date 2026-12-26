import type { DossierSummaryView, DossierView, IdeaRisk } from '@docengine/core';
import { plainReason } from './animation-plan.ts';

/**
 * What the pages that decide on research say above and on their approve buttons (KI-971): what to look at with care,
 * what "Reject" will do and cost, and which version a decision is about.
 */

const RISK_WORDS: Record<IdeaRisk['kind'], string> = {
  SENSITIVE_TOPIC: 'A sensitive subject',
  THIN_SOURCES: 'Few good sources',
  REAL_PEOPLE: 'Real people are named',
  CONTESTED_HISTORY: 'People disagree about what happened',
  OVERDONE: 'Often told before',
};

/** The pitch's warnings about a story, each in plain words with what the pitch said of it. */
export const riskLines = (risks: readonly IdeaRisk[] | undefined): { label: string; detail: string }[] =>
  (risks ?? []).map((r) => ({ label: RISK_WORDS[r.kind], detail: r.detail }));

/**
 * What a story's research costs, in US$ (KI-502): from about 1.50, where the pages it has read before are not paid for
 * again, to about 5. A film reads more: where this version cost more than that, its own cost is the top, and where the
 * page does not know what it cost, the words say that a film's is more.
 */
const RESEARCH_USD = { from: 1.5, to: 5 } as const;

/**
 * The question before research is rejected: that it is done again, whether it knows what was missing, and its price.
 * Until KI-971 one tap bought the same research again, and the notes went unread. `noted`: the notes box is not empty
 * now. The newest three notes people wrote on this research go to it, whichever button they were sent with
 * (reviewerNotes, modules/research/src/prompts.ts); the page does not know whether there are any, so the words say "if
 * you wrote any". `lastUsd`: 0 where it is not known.
 */
export function rejectResearchAsk(o: { noted: boolean; practice: boolean; lastUsd: number }): string {
  const heard = o.noted
    ? 'It will look for what your notes ask.'
    : 'The notes box is empty. It will look for the same things again, with your last three notes on this research, ' +
      'if you wrote any.';
  const to = Math.max(RESEARCH_USD.to, Math.ceil(o.lastUsd));
  const price = o.practice
    ? 'This is a practice run, so it costs nothing.'
    : `It costs about $${RESEARCH_USD.from.toFixed(2)} to $${to}${o.lastUsd > 0 ? '' : ' for a short story, more for a long film'}.`;
  return `Reject this and do the research again? ${heard} ${price}`;
}

/**
 * The version of the research a decision is about, sent with it: where another version has come up for review since,
 * the server refuses the decision instead of taking it for the new one. None where the version shown is not waiting for
 * a decision: a film taken back to this gate has its newest version decided on already, and the server, which has none
 * under review then, would refuse the id every time.
 */
export const decidedVersion = (d: Pick<DossierSummaryView, 'id' | 'status'> | null): string | undefined =>
  d?.status === 'IN_REVIEW' ? d.id : undefined;

/** Why a decision was not taken, in plain words: the server names the versions of the research by their ids. */
export const decisionRefused = (message: string): string =>
  /^RESEARCH: the version you looked at \(/.test(message)
    ? 'Nothing was decided: the version you looked at is no longer the one waiting for a decision. ' +
      'Look at the research again, then decide.'
    : plainReason(message);

/** A question the research leaves to the person who decides on it, and the facts it is about (as many as help). */
export interface LeftToYou {
  text: string;
  about: string[];
}

/** The most facts named under one question. */
const FACTS_NAMED = 3;

/**
 * KI-995: what the automatic check of the facts could not settle, critical first: the owner reads it before Approve,
 * not on the last tab. A remark about a claim that is not critical is on its tab; one about no claim (the summary, a
 * date list) is here too, because no fix can reach it. A critical one that only marked its claims to be checked is
 * open at every level: no later step makes that check. A check that did not run is said as that.
 */
export function openRemarks(d: Pick<DossierView, 'qualityReport' | 'claims'>): LeftToYou[] {
  const issues = d.qualityReport?.coherenceIssues ?? [];
  const open = issues.filter((i) => !i.resolution.startsWith('Applied'));
  const critical = issues.filter(
    (i) => i.severity === 'CRITICAL' && /^(?!Applied)|^Applied: flagged for verification/.test(i.resolution),
  );
  const loose = open.filter((i) => i.severity === 'MAJOR' && i.claimKeys.length === 0);
  return [...critical, ...loose].map((i) => ({
    text: i.description.startsWith('Automated coherence review unavailable')
      ? 'The automatic check that compares these facts with each other did not run. Read them with more care.'
      : i.description,
    about: d.claims
      .filter((c) => i.claimKeys.includes(c.key))
      .slice(0, FACTS_NAMED)
      .map((c) => `${c.key}: ${c.statement}`),
  }));
}

/** Words of a name that say nothing of who it is: other people's names have them too. */
const TITLES = new Set(
  ('the and von van der den sir lord lady king queen prince princess captain colonel general judge doctor inspector ' +
    'detective officer police mister mrs miss mayor').split(' '),
);
const LETTER = "[\\p{L}\\p{N}'’-]";
/** What was done to a person who was only suspected. "tried to" is something they did themselves. */
const ACCUSED =
  '(?:suspected|accused|arrested|charged(?! (?:[$£€]|\\d|for\\b))|indicted|prosecuted|tried(?! to\\b)|on trial|' +
  '(?:an?|the) (?:\\w+ )?suspect)';
/** Which of these words say that the police or a court had them: the others say only what somebody thought. */
const TAKEN_UP = /\b(?:arrest|charged|indict|prosecut|tried\b|trial\b|case against)/i;
/** The sentence itself, where no fact says "sentenced": "got eight years in prison", "transported for life". */
const SENTENCE = [
  '(?:years?|months?)[’\']? (?:(?:in|of|at) )?(?:prison|jail|gaol|hard labou?r|penal servitude|transportation)',
  '(?:prison|jail|servitude|transportation) for life|life in (?:prison|jail)|behind bars',
  '(?:sent|went) to (?:prison|jail|gaol)|(?:prison|jail) term|(?:prison|jail|life|death|suspended|year|month) sentence',
  'transported (?:for (?:life|[\\w -]{1,20}years)|to (?:(?:the|a|penal|western) )*(?:colon|australia|new south wales))',
].join('|');
/** Not one that was only to be feared: "he faces up to ten years in prison". */
const ONLY_FACED = '(?<!\\b(?:fac(?:es?|ed|ing)|could|may|might|risk(?:s|ed)?|asked for) (?:[\\w-]+ ){0,6})';
/** How a case ended, or that it never came to one: said of one person or of all of them together. */
const CASE_ENDED = [
  'acquitt|exonerat|convict|(?<!not )guilty|sentenced|pardon|overturn|quash|jailed|imprison|(?:un|never )solved',
  'found not guilty|not guilty verdict|(?:was|were|been) (?:executed|hanged)',
  '(?:charges?|case) (?:[\\w]+ ){0,4}(?:dropped|dismissed|collapsed)|dropped (?:the |all )?(?:charges?|case)',
  `${ONLY_FACED}(?:${SENTENCE})`,
  '(?:on|his|her|their|of) appeal|appeal court|statute of limitations|no charges',
  '(?:never|not) (?:charged|tried|prosecuted)',
].join('|');
/** The same for one person, with what is an ending only where it is said of them by name. */
const ENDED = new RegExp(
  `${CASE_ENDED}|apolog|died (?:before|awaiting|in (?:custody|prison|jail))|` +
    '(?:was|were|been) (?:cleared|released|freed|discharged)|cleared (?:of|him|her|them)',
  'i',
);
/** A sentence with no word of prison, where a fact gives it to a person by name: "got eight years". */
const YEARS = '(?:\\d+|[a-z]+(?:-[a-z]+)?) years?(?= (?:for|and)\\b|[.,;]|$)';
const COUNTS: Record<string, number> = {
  two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
};
/**
 * That it ended for all of them, with no name: "All three were found guilty", "The charges were dropped". It holds
 * who that is: "both", a number, or the charges or the case.
 */
const TOGETHER = new RegExp(
  '\\b(?:(?:all|(both)|each)(?: (?:of )?(?:the|them))?|they|the)' +
    `(?: (${Object.keys(COUNTS).join('|')}|\\d+))?` +
    '(?: (?:men|women|people|brothers|sisters|thieves|robbers|gang|defendants|accused|suspects))?' +
    '(?= (?:was|were|are|is|got|received|had|(charges?|case)(?! (?:against|of|for)\\b))\\b)' +
    `[^.;]{0,80}?(?:${CASE_ENDED})`,
  'i',
);
/** No ending of this case: a conviction for another crime, or, told of all of them, that they had none for one. */
const OTHER_CASE = /\bconvicted (?:of|for) (?:\w+ )?(?:other|another|earlier|previous)\b/gi;
const NOT_CONVICTED_OF = /\b(?:never|not) (?:\w+ )?convicted (?:of|for)\b/gi;
/** That it ended for everyone in the story. */
const NOBODY = /\b(?:no one|nobody) (?:was|has|had) (?:ever )?(?:been )?(?:charged|tried|convicted|caught)\b/i;

/** What a person's facts call them by: each word of the name that no other key person has. */
function calledBy(name: string, others: readonly string[]): string[] {
  const words = (n: string) => (n.match(/[\p{L}'’-]{3,}/gu) ?? []).filter((w) => !TITLES.has(w.toLowerCase()));
  const shared = new Set(others.flatMap(words));
  const own = words(name).filter((w) => !shared.has(w));
  return own.length ? own : words(name).length ? [name] : [];
}

/** Whom an ending told with no names is about: so many of them, everybody, or "they", which does not say how many. */
type Together = number | 'everybody' | 'they';

/** Whom a fact tells the ending of together (null: of nobody): no person's name stands between "all three" and it. */
function endedTogether(fact: string, namedIn: (text: string) => number): Together | null {
  const said = TOGETHER.exec(fact.replace(OTHER_CASE, ' ').replace(NOT_CONVICTED_OF, ' '));
  // One that names two or more is about those: "Harris and Lee were tried, and both were convicted".
  if (!said || namedIn(said[0]) > 0 || namedIn(fact) > 1) return null;
  const [, both, number, charges] = said;
  if (charges) return 'everybody';
  if (both) return 2;
  return number ? (COUNTS[number.toLowerCase()] ?? Number(number)) : 'they';
}

/** Finds a person in a fact by what the facts call them; null: the name has no word to find them by. */
function whoIs(name: string, others: readonly string[]): string | null {
  const names = calledBy(name, others).map((w) => w.replace(/[$()*+.?[\\\]^{|}]/g, '\\$&'));
  return names.length ? `(?<!${LETTER})(?:${names.join('|')})(?!${LETTER})` : null;
}

/**
 * KI-995: the people the research shows as suspected, accused, arrested or tried, with no fact that says how it ended
 * for them. A video that leaves a real person there may leave a cleared one under suspicion. A note for the person who
 * decides, read off the words: it may ask about a person whose ending is told in other words, and it blocks nothing.
 * An ending told of all of them together stands for as many as it can be about (sharesEnding).
 */
export function unfinishedCases(d: Pick<DossierView, 'content' | 'claims'>): string[] {
  const facts = d.claims.filter((c) => c.verdict !== 'MYTH');
  if (facts.some((c) => NOBODY.test(c.statement))) return [];
  const figures = d.content.keyFigures ?? [];
  const plain = (name: string) => name.replace(/\(.*?\)|["“”].*?["“”]/g, ' ').replace(/\s+/g, ' ').trim();
  const people = figures.map((k) => plain(k.name));
  const called = people.map((name, i) => whoIs(name, people.filter((_, x) => x !== i)));
  const namedIn = (text: string) => called.filter((who) => who && new RegExp(who, 'u').test(text)).length;
  const surname = `(?: \\p{Lu}${LETTER}*){0,2}`;
  // The words that show each of them as a suspect, or as arrested or tried (none: no fact does).
  const shown = called.map((who) => {
    if (!who) return [];
    const between = `(?:, [^,.;]{1,60},| and \\p{Lu}${LETTER}*${surname})?`;
    const gap = `(?:(?!(?:by|that|after|when|and|with|for|in|on|at|to|as)\\b)${LETTER}+ ){0,3}`;
    const accused = new RegExp(
      [
        `${who}${surname}${between} (?:was|were|is|had been|has been) (?:\\w+ ){0,2}?${ACCUSED}`,
        `${who}${surname} (?:went on|stood|faced) trial`,
        `(?:suspected|accused|arrested|indicted|prosecuted|tried) ${gap}${who}`,
        `charged ${gap}${who}${surname} (?:with|over)\\b`,
        `(?:(?:arrest|trial|prosecution|indictment) of|case against|suspects?,?) ${gap}${who}`,
      ].join('|'),
      'u',
    );
    return facts.flatMap((c) => accused.exec(c.statement)?.[0] ?? []);
  });
  const joint = facts.flatMap((c) => {
    const of = endedTogether(c.statement, namedIn);
    return of ? [{ key: c.key, of }] : [];
  });
  const settled = sharesEnding(shown, joint, (i, key) => figures[i]!.claimKeys.includes(key));
  return people.filter((_, i) => {
    const who = called[i];
    if (!who || !shown[i]!.length || settled(i)) return false;
    // The person's own facts are theirs also where a sentence says "he" and no name.
    const theirs = figures[i]!.claimKeys;
    const about = facts.filter((c) => theirs.includes(c.key) || new RegExp(who, 'u').test(c.statement));
    const got = `(?:got|received|was given) ${YEARS}`;
    const years = new RegExp(`${who}${surname} ${got}|gave ${who}${surname} ${YEARS}`, 'u');
    return !about.some((c) => ENDED.test(c.statement.replace(OTHER_CASE, ' ')) || years.test(c.statement));
  });
}

/**
 * KI-995: which people an ending told of them together settles. It used to stand for everybody in the story, also for a
 * suspect who was not one of "all three". `shown`: the words that show each person as a suspect, or as arrested or
 * tried. `joint`: the facts that tell such an ending. `isOf`: whether the research gives a fact to a person.
 */
function sharesEnding(
  shown: readonly string[][],
  joint: readonly { key: string; of: Together }[],
  isOf: (person: number, key: string) => boolean,
): (person: number) => boolean {
  if (!joint.length) return () => false;
  if (joint.some((x) => x.of === 'everybody')) return () => true;
  // "They" are as many as another of these facts counts: "All three were convicted", "They were sentenced in May".
  const counted = joint.flatMap((x) => (typeof x.of === 'number' ? [x.of] : []));
  const count = counted.length ? Math.max(...counted) : null;
  // Where the research gives such a fact to as many people as it is about, it is their own fact and nobody else's.
  const theirs = shown.filter((_, i) => joint.some((x) => isOf(i, x.key))).length;
  if (theirs >= (count ?? 2)) return () => false;
  const suspects = shown.filter((words) => words.length).length;
  const takenUp = shown.map((words) => words.some((w) => TAKEN_UP.test(w)));
  const taken = takenUp.filter(Boolean).length;
  if (count !== null && shown.length <= count) return () => true;
  // Nobody was arrested or tried in these facts: it is about the suspects, if they are as many.
  if (!taken) return () => (count === null ? suspects > 1 : suspects === count);
  // Otherwise about those who were, if it can be about all of them. Nobody can tell whether a person who was only
  // suspected is one of them, also where the number would fit: an arrest told in other words is not seen here.
  return (person) => takenUp[person]! && taken <= (count ?? taken);
}

/** Everything the research leaves to the person who decides on it, for above the approve buttons (none: nothing). */
export const leftToYou = (d: Pick<DossierView, 'qualityReport' | 'claims' | 'content'>): LeftToYou[] => [
  ...openRemarks(d),
  ...unfinishedCases(d).map((name) => ({
    // Read off the words of the facts (unfinishedCases), so it says no more than that.
    text: `No fact was found that says how the case against ${name} ended. It may be told in other words.`,
    about: [],
  })),
];
