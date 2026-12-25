import type { DossierSummaryView, IdeaRisk } from '@docengine/core';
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
