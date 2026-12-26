import {
  STATUS_LABELS,
  findingWords,
  plainKeys,
  putRightFirst,
  type ProjectStatus,
  type StoryboardQaFinding,
} from '@docengine/core';

/**
 * Sentences of the storyboard that its owner reads on a phone (NS-11): why a request is refused, why a button is off.
 * They say a shot as "shot 12", a finding by what it is, a status by the name the pages give it, and a job by what it
 * does; never a key, a finding's code, a job type or a status code. Pure: the same facts, the same sentence.
 */

/** One copy with the web app, which says the same findings on the Storyboard page (KI-993). */
export { findingWords, plainKeys };

/** The blocking findings of a version in one clause: counted as the page does (KI-993), the first five in words. */
export function blockingWords(blocking: readonly Pick<StoryboardQaFinding, 'kind' | 'ref' | 'detail'>[]): string {
  const first = blocking.slice(0, 5).map(findingWords).join('; ');
  return `${putRightFirst(blocking.length)}: ${first}${blocking.length > 5 ? '; …' : ''}`;
}

/** A project status by the name the pages give it ("Storyboard review"). */
export const statusName = (status: string): string => STATUS_LABELS[status as ProjectStatus] ?? status.toLowerCase().replace(/_/g, ' ');

/** When a storyboard of the whole script is approved or sent back, and where its story is now instead. */
export const decidedInReview = (status: string): string => `it is approved or sent back while the story is at "${STATUS_LABELS.STORYBOARD_REVIEW}" (the story is now at "${statusName(status)}")`;

/** A storyboard job that is waiting or at work, as a page says why a button is off: what is planned, and whether it has started. */
export const planningNow = (job: { type: string; status: string }): string =>
  `${job.type === 'STORYBOARD_PREVIEW' ? 'A storyboard preview' : 'The storyboard'} is ${job.status === 'RUNNING' ? 'being planned' : 'waiting to be planned'}`;

/**
 * A narration that cannot time the script it is pinned to (its words or its times are not that script's): what is
 * wrong and what to do, then the check's own detail last, where a card that shows only the start of a failure cuts it.
 */
export function narrationMismatch(o: { run: number; assemblyVersion: number; scriptVersion: number; detail: string }): string {
  const detail = o.detail.replace(/^The narration cannot time this script: /, '');
  return `The narration (voice run ${o.run}, assembly v${o.assemblyVersion}) does not match script v${o.scriptVersion}, so the storyboard cannot be timed on it. Make the narration again from this script on the Voice page. Detail: ${detail}`;
}
