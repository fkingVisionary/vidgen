import type { IdeaRisk } from '@docengine/core';

/**
 * What the research page says above and on its approve buttons (KI-971): what to look at with care, and what "Reject"
 * will do and cost.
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
 * now; the notes of an earlier rejection go to the research too, and the page does not know whether there are any, so
 * the words say "if you gave any". `lastUsd`: 0 where it is not known.
 */
export function rejectResearchAsk(o: { noted: boolean; practice: boolean; lastUsd: number }): string {
  const heard = o.noted
    ? 'It will look for what your notes ask.'
    : 'You wrote no new notes. It will look for the same things again, with your earlier notes if you gave any.';
  const to = Math.max(RESEARCH_USD.to, Math.ceil(o.lastUsd));
  const price = o.practice
    ? 'This is a practice run, so it costs nothing.'
    : `It costs about $${RESEARCH_USD.from.toFixed(2)} to $${to}${o.lastUsd > 0 ? '' : ' for a short story, more for a long film'}.`;
  return `Reject this and do the research again? ${heard} ${price}`;
}
