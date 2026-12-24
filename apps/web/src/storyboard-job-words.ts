import { plainError, type JobView } from '@docengine/core';

/**
 * What the Storyboard page says of its planning job, in sentences read on a phone (NS-11 and the queued sentence):
 * a job that waits is not said to be running, a failure is said in words (never the error's code name or the
 * provider's raw text) with what Retry would do and cost, and what follows an approval is what really follows it.
 * Pure: the page's own data in, the words out.
 */

type Job = Pick<JobView, 'type' | 'status' | 'attempts' | 'error'>;

/** A job that has been sent and has not started: one worker makes every story's jobs, one at a time. */
export const WAITING = "Waiting for the job before it to finish; this can take hours while another story's video is being made. It starts by itself.";
/** A job that waits after a try that did not finish (it failed at a step that is tried again, or its worker was restarted). */
export const WAITING_AGAIN = "A first try did not finish. It starts again by itself; this can take hours while another story's video is being made.";

const waiting = (job: Pick<Job, 'attempts'>) => (job.attempts > 0 ? WAITING_AGAIN : WAITING);
const preview = (job: Pick<Job, 'type'>) => (job.type === 'STORYBOARD_PREVIEW' ? ' (a preview)' : '');

/**
 * The page's banner for the storyboard job that is not finished. `running`: it has started, so the latest progress
 * line is its own (before that, the project's latest progress is an earlier job's).
 */
export function activeJobWords(job: Pick<Job, 'type' | 'status' | 'attempts'>): { text: string; running: boolean } {
  if (job.status === 'RUNNING') return { text: `Planning the storyboard${preview(job)} — the visual beats, then each section's shots, then the checks… this page updates when the version is saved.`, running: true };
  return { text: `The storyboard${preview(job)} is not being planned yet. ${waiting(job)}`, running: false };
}

/**
 * What is said under a button that has just sent a planning job, from the job as the page's data has it (null: the
 * page has not read it yet). How long it usually takes is said only of a job that has started.
 */
export function sentJobWords(job: Pick<Job, 'status' | 'attempts'> | null): string {
  if (!job) return 'Sent: the page updates when the new version is saved.';
  if (job.status === 'RUNNING') return 'Planning now: the page updates when the new version is saved (usually 10–20 minutes).';
  return waiting(job);
}

/** A failed or cancelled planning job in words: what happened, the reason when it adds something, and what Retry does. */
export interface FailureWords {
  lead: string;
  /** The job's own reason, without the error's code name or a provider's raw body. Null when the lead says it all. */
  detail: string | null;
  retry: string;
}

const KEPT = 'Retry carries on from the answers already received: they are not paid again.';

export function failureWords(job: Pick<Job, 'type' | 'status' | 'error'>): FailureWords {
  const what = job.type === 'STORYBOARD_PREVIEW' ? 'The storyboard preview' : 'The storyboard plan';
  const error = job.error ?? '';
  const reason = plainError(error, 400);
  if (job.status === 'CANCELLED') return { lead: `${what} was cancelled.`, detail: reason, retry: KEPT };
  // A part too long to plan even in two halves: the job's own sentence says which part and what to do.
  if (/is too long to plan in one go: the answer was cut off/.test(error)) {
    return { lead: `${what} stopped: one part was too long to plan.`, detail: reason, retry: 'Retry would stop at the same place; it costs nothing. Do what the sentence above says instead.' };
  }
  // A job that failed before a cut-off answer was asked again in halves: only the provider's raw words were kept.
  if (/output truncated at max_tokens/.test(error)) {
    return { lead: `${what} stopped: an answer was too long and was cut off.`, detail: null, retry: 'Retry asks for that part again, then in two halves if it is cut off again. That costs money; the answers already received are kept and not paid again.' };
  }
  const ceiling = /estimated spend \$(\d+(?:\.\d+)?) exceeds the per-job ceiling of \$(\d+(?:\.\d+)?)/.exec(error);
  if (ceiling) {
    return { lead: `${what} stopped at its spending limit: about $${ceiling[1]} spent, and the limit for one plan is $${ceiling[2]}.`, detail: null, retry: 'Retry carries on from the answers already received, which are not paid again, and may spend up to the same limit once more.' };
  }
  // The approved script is no longer the one narrated: found when the job starts, or when it saves.
  if (/is no longer the approved script|but the approved script is v\d+/.test(error)) {
    return {
      lead: `${what} stopped: the script changed after it was asked for, so nothing was saved.`,
      detail: null,
      retry: 'Retry would stop the same way. A storyboard is planned on the narration of the approved script: make that narration first if it is not made yet, then plan the storyboard again.',
    };
  }
  return { lead: `${what} stopped.`, detail: reason, retry: KEPT };
}

/** What the line of inputs ends with: this step plans, and makes nothing. */
export const PLAN_ONLY = 'A plan only: no picture or video is made at this step';

/** What comes after the film's storyboard is approved, and that it costs money: said where the owner approves. */
export const APPROVE_WHOLE =
  'Approving starts nothing by itself. The next step is the animated video, which costs money: you start it on this story’s Animation page, where you see the price before you confirm (unless this channel’s Autopilot is set to start it for you). ' +
  'Request changes keeps it in review for edits; Reject sends the story back to planning — a paid re-plan.';

/** The same, once it is approved: the two halves of the sentence around the link to the Animation page. */
export const APPROVED_NEXT = { before: 'The film’s storyboard is approved. The animated video is made from it on the ', link: 'Animation page', after: ': it costs money, and you see the price there before you confirm (unless this channel’s Autopilot is set to start it for you).' } as const;
