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
 * date list) is here too, because no fix can reach it. A check that did not run is said as that.
 */
export function openRemarks(d: Pick<DossierView, 'qualityReport' | 'claims'>): LeftToYou[] {
  const open = (d.qualityReport?.coherenceIssues ?? []).filter((i) => !i.resolution.startsWith('Applied'));
  const critical = open.filter((i) => i.severity === 'CRITICAL');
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
/** That it ended for all of them, with no name: "All three were found guilty", "The charges were dropped". */
const TOGETHER = new RegExp(
  '\\b(?:(?:all|both|each)(?: (?:of )?(?:the|them))?|they|the)' +
    '(?: (?:two|three|four|five|six|seven|eight|nine|ten|\\d+))?' +
    '(?: (?:men|women|people|brothers|sisters|thieves|robbers|gang|defendants|accused|suspects))?' +
    '(?= (?:was|were|are|is|got|received|had|(?:charges?|case)(?! (?:against|of|for)\\b))\\b)' +
    `[^.;]{0,80}?(?:${CASE_ENDED})`,
  'i',
);
/** That it ended for everyone in the story. */
const NOBODY = /\b(?:no one|nobody) (?:was|has|had) (?:ever )?(?:been )?(?:charged|tried|convicted|caught)\b/i;

/** What a person's facts call them by: each word of the name that no other key person has. */
function calledBy(name: string, others: readonly string[]): string[] {
  const words = (n: string) => (n.match(/[\p{L}'’-]{3,}/gu) ?? []).filter((w) => !TITLES.has(w.toLowerCase()));
  const shared = new Set(others.flatMap(words));
  const own = words(name).filter((w) => !shared.has(w));
  return own.length ? own : words(name).length ? [name] : [];
}

/** Whether a fact tells the ending for all of them together: no person's name stands between "all three" and it. */
function endedTogether(fact: string, namedIn: (text: string) => number): boolean {
  const said = TOGETHER.exec(fact);
  // One that names two or more is about those: "Harris and Lee were tried, and both were convicted".
  return !!said && namedIn(said[0]) === 0 && namedIn(fact) < 2;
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
 * An ending told of all of them together stands for each (endedTogether).
 */
export function unfinishedCases(d: Pick<DossierView, 'content' | 'claims'>): string[] {
  const facts = d.claims.filter((c) => c.verdict !== 'MYTH');
  if (facts.some((c) => NOBODY.test(c.statement))) return [];
  const figures = d.content.keyFigures ?? [];
  const plain = (name: string) => name.replace(/\(.*?\)|["“”].*?["“”]/g, ' ').replace(/\s+/g, ' ').trim();
  const people = figures.map((k) => plain(k.name));
  const called = people.map((name, i) => whoIs(name, people.filter((_, x) => x !== i)));
  const namedIn = (text: string) => called.filter((who) => who && new RegExp(who, 'u').test(text)).length;
  if (facts.some((c) => endedTogether(c.statement, namedIn))) return [];
  return people.filter((_, i) => {
    const who = called[i];
    if (!who) return false;
    const surname = `(?: \\p{Lu}${LETTER}*){0,2}`;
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
    if (!facts.some((c) => accused.test(c.statement))) return false;
    // The person's own facts are theirs also where a sentence says "he" and no name.
    const theirs = figures[i]!.claimKeys;
    const about = facts.filter((c) => theirs.includes(c.key) || new RegExp(who, 'u').test(c.statement));
    return !about.some((c) => ENDED.test(c.statement));
  });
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
