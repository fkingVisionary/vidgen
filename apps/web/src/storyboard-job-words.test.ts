import { describe, expect, it } from 'vitest';
import { APPROVED_NEXT, APPROVE_WHOLE, PLAN_ONLY, WAITING, activeJobWords, failureWords, sentJobWords } from './storyboard-job-words.ts';

/**
 * The Storyboard page's sentences about its planning job: a job that only waits is said to wait (for hours, behind
 * another story's video), a failure is said in words with what Retry does and costs, and what follows an approval is
 * the paid animated video, started on the Animation page.
 */

/** What a sentence the owner reads never carries. */
const CODE = /Error:|\[anthropic\]|max_tokens|truncated|per-job|ceiling|VISUAL_PLAN|STORYBOARD_PREVIEW|QUEUED|RUNNING|milestone|\bgate\b|revision \d/;

describe('a storyboard job that has not finished', () => {
  it('is said to wait while it is queued, and to take minutes only once it runs', () => {
    expect(sentJobWords({ status: 'QUEUED', attempts: 0 })).toBe("Waiting for the job before it to finish; this can take hours while another story's video is being made. It starts by itself.");
    expect(sentJobWords({ status: 'QUEUED', attempts: 0 })).not.toMatch(/minutes/);
    expect(sentJobWords({ status: 'RUNNING', attempts: 1 })).toBe('Planning now: the page updates when the new version is saved (usually 10–20 minutes).');
    // Before the page has read the job: no claim about either.
    expect(sentJobWords(null)).toBe('Sent: the page updates when the new version is saved.');
    // Queued again after a try that did not finish: not "the job before it".
    expect(sentJobWords({ status: 'QUEUED', attempts: 1 })).toBe("A first try did not finish. It starts again by itself; this can take hours while another story's video is being made.");
  });

  it('is not said to be planning in the page\'s banner until it has started', () => {
    expect(activeJobWords({ type: 'VISUAL_PLAN', status: 'QUEUED', attempts: 0 })).toEqual({ text: `The storyboard is not being planned yet. ${WAITING}`, running: false });
    expect(activeJobWords({ type: 'STORYBOARD_PREVIEW', status: 'QUEUED', attempts: 0 }).text).toBe(`The storyboard (a preview) is not being planned yet. ${WAITING}`);
    expect(activeJobWords({ type: 'VISUAL_PLAN', status: 'RUNNING', attempts: 1 })).toEqual({ text: "Planning the storyboard — the visual beats, then each section's shots, then the checks… this page updates when the version is saved.", running: true });
    expect(activeJobWords({ type: 'STORYBOARD_PREVIEW', status: 'RUNNING', attempts: 1 }).text).toMatch(/^Planning the storyboard \(a preview\) — /);
  });
});

describe('a storyboard job that failed', () => {
  const failed = (error: string | null, type: 'VISUAL_PLAN' | 'STORYBOARD_PREVIEW' = 'VISUAL_PLAN') => failureWords({ type, status: 'FAILED', error });

  it('says a part too long to plan in the job\'s own sentence, and that Retry would not help or cost', () => {
    const sentence = 'Section 3 of the script is too long to plan in one go: the answer was cut off, and again when the section was asked in two halves. Shorten that section, then plan the storyboard again.';
    expect(failed(`NonRetryableError: ${sentence}`)).toEqual({ lead: 'The storyboard plan stopped: one part was too long to plan.', detail: sentence, retry: 'Retry would stop at the same place; it costs nothing. Do what the sentence above says instead.' });
  });

  it('says a cut-off answer of an older job in words, never the provider\'s raw text, and what Retry costs', () => {
    const words = failed('ProviderError: [anthropic] storyboard.shots: output truncated at max_tokens=64000');
    expect(words).toEqual({ lead: 'The storyboard plan stopped: an answer was too long and was cut off.', detail: null, retry: 'Retry asks for that part again, then in two halves if it is cut off again. That costs money; the answers already received are kept and not paid again.' });
  });

  it('says the spending limit with its two amounts', () => {
    const words = failed('CostCeilingError: Storyboard planning stopped: estimated spend $5.20 exceeds the per-job ceiling of $5', 'STORYBOARD_PREVIEW');
    expect(words).toEqual({ lead: 'The storyboard preview stopped at its spending limit: about $5.20 spent, and the limit for one plan is $5.', detail: null, retry: 'Retry carries on from the answers already received, which are not paid again, and may spend up to the same limit once more.' });
  });

  it('says the script changed meanwhile, and that Retry would stop the same way', () => {
    const words = { lead: 'The storyboard plan stopped: the script changed after it was asked for, so nothing was saved.', detail: null, retry: 'Retry would stop the same way. A storyboard is planned on the narration of the approved script: make that narration first if it is not made yet, then plan the storyboard again.' };
    // Found when the plan is saved, and when a job starts on a narration of an older script.
    expect(failed('NonRetryableError: Not saved: script v3 is no longer the approved script')).toEqual(words);
    expect(failed('InputError: The narration was made from script v3, but the approved script is v4: narrate the approved script first')).toEqual(words);
  });

  it('gives any other reason without the error\'s code name or a provider\'s raw body', () => {
    expect(failed('CostCeilingError: Storyboard planning stopped: estimated spend $12.00 exceeds the per-job ceiling of $7.5.').lead).toBe('The storyboard plan stopped at its spending limit: about $12.00 spent, and the limit for one plan is $7.5.');
    expect(failed('NonRetryableError: Storyboard v2 has no beat VB09')).toEqual({ lead: 'The storyboard plan stopped.', detail: 'Storyboard v2 has no beat VB09', retry: 'Retry carries on from the answers already received: they are not paid again.' });
    expect(failed('ProviderError: [anthropic] overloaded ({"type":"overloaded_error"})').detail).toBe('Overloaded');
    expect(failed(null)).toEqual({ lead: 'The storyboard plan stopped.', detail: null, retry: 'Retry carries on from the answers already received: they are not paid again.' });
    expect(failureWords({ type: 'VISUAL_PLAN', status: 'CANCELLED', error: null }).lead).toBe('The storyboard plan was cancelled.');
  });

  it('never shows a code name in what it says', () => {
    for (const error of ['ProviderError: [anthropic] storyboard.shots: output truncated at max_tokens=64000', 'CostCeilingError: Storyboard planning stopped: estimated spend $5.20 exceeds the per-job ceiling of $5', 'NonRetryableError: Not saved: script v3 is no longer the approved script', 'NonRetryableError: Section 3 of the script is too long to plan in one go: the answer was cut off, and the section cannot be asked in smaller parts. Shorten that section, then plan the storyboard again.']) {
      const words = failed(error);
      expect(`${words.lead} ${words.detail ?? ''} ${words.retry}`).not.toMatch(CODE);
    }
  });
});

describe('what the page says of the step itself', () => {
  it('says the plan makes nothing, and that the paid animated video follows an approval on the Animation page', () => {
    expect(PLAN_ONLY).toBe('A plan only: no picture or video is made at this step');
    expect(APPROVE_WHOLE).toBe(
      'Approving starts nothing by itself. The next step is the animated video, which costs money: you start it on this story’s Animation page, where you see the price before you confirm (unless this channel’s Autopilot is set to start it for you). Request changes keeps it in review for edits; Reject sends the story back to planning — a paid re-plan.',
    );
    expect(`${APPROVED_NEXT.before}${APPROVED_NEXT.link}${APPROVED_NEXT.after}`).toBe('The film’s storyboard is approved. The animated video is made from it on the Animation page: it costs money, and you see the price there before you confirm (unless this channel’s Autopilot is set to start it for you).');
    for (const sentence of [PLAN_ONLY, APPROVE_WHOLE, APPROVED_NEXT.before, APPROVED_NEXT.after]) expect(sentence).not.toMatch(CODE);
    expect(`${APPROVE_WHOLE} ${APPROVED_NEXT.before}`).not.toMatch(/[Vv]isual generation/);
  });
});
