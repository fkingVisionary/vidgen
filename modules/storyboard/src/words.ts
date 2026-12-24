import { STATUS_LABELS, STORYBOARD_FINDING_LABELS, type ProjectStatus, type StoryboardQaFinding } from '@docengine/core';

/**
 * Sentences of the storyboard that its owner reads on a phone (NS-11): why a request is refused, why a button is off.
 * They say a shot as "shot 12", a finding by what it is, a status by the name the pages give it, and a job by what it
 * does; never a key, a finding's code, a job type or a status code. Pure: the same facts, the same sentence.
 */

/**
 * A key or a code inside a sentence, in words: "SH012" → "shot 12", "VB03" (or "beat VB03") → "beat 3",
 * "COMPETING_VERSIONS" → "competing versions".
 */
export const plainKeys = (text: string): string =>
  text
    .replace(/\b(?:shot )?SH0*(\d+)\b/g, 'shot $1')
    .replace(/\b(?:beat )?VB0*(\d+)\b/g, 'beat $1')
    .replace(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g, (code) => code.toLowerCase().replace(/_/g, ' '));

/**
 * A finding as a refusal says it: where it is, what it is (its label, not its code), then what the check found. The
 * check's own detail starts with the key it is about ("SH012: …", "SH012 declares …"): that is said once, as "shot 12".
 */
export function findingWords(f: Pick<StoryboardQaFinding, 'kind' | 'ref' | 'detail'>): string {
  const label = STORYBOARD_FINDING_LABELS[f.kind] ?? plainKeys(f.kind);
  const detail = f.ref && f.detail.startsWith(f.ref) ? f.detail.slice(f.ref.length).replace(/^[\s:]+/, '') : f.detail;
  return `${f.ref ? `${plainKeys(f.ref)}, ` : ''}${label.charAt(0).toLowerCase()}${label.slice(1)}: ${plainKeys(detail)}`;
}

/** The blocking findings of a version in one clause: how many, and the first five in words. */
export function blockingWords(blocking: readonly Pick<StoryboardQaFinding, 'kind' | 'ref' | 'detail'>[]): string {
  return `${blocking.length} blocking finding${blocking.length === 1 ? '' : 's'}: ${blocking.slice(0, 5).map(findingWords).join('; ')}${blocking.length > 5 ? '; …' : ''}`;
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
