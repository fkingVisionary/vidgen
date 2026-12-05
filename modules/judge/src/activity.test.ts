import { describe, expect, it } from 'vitest';
import { activityDetail, activityWhat, activityWho, cursorOf, parseCursor, parseKinds, unknownKinds } from './activity.ts';

const row = (source: string, data: Record<string, unknown> = {}, message: string | null = null, job_type: string | null = null) => ({ source, data, message, job_type });

describe('the activity feed, line by line', () => {
  it('reads and writes the page cursor, and refuses anything else', () => {
    const line = { at: '2026-12-04T10:00:00.123Z', id: 'event:0193b3c0-0000-7000-8000-000000000001' };
    expect(parseCursor(cursorOf(line))).toEqual({ at: new Date(line.at), id: line.id });
    for (const bad of ['', 'nonsense', '2026-12-04|event:1', 'not a date|event:0193b3c0-0000-7000-8000-000000000001', "2026-12-04T10:00:00Z|event:x' OR 1=1"]) expect(parseCursor(bad)).toBeNull();
  });

  it('reads the kinds asked for, drops unknown ones, and falls back to the default (no finished jobs)', () => {
    expect(parseKinds('judgement, AUTOPILOT,nope,AUTOPILOT')).toEqual(['JUDGEMENT', 'AUTOPILOT']);
    expect(parseKinds(undefined)).not.toContain('JOB_DONE');
    expect(parseKinds('')).toEqual(parseKinds(null));
    // The route answers 400 for a kind it does not know.
    expect(unknownKinds('judgement, NOPE,,AUTOPILOT, x')).toEqual(['NOPE', 'x']);
    expect(unknownKinds(undefined)).toEqual([]);
  });

  it('says what happened from the recorded row, in core words', () => {
    expect(activityWhat(row('STATUS_CHANGED', { from: 'VOICE_REVIEW', to: 'VOICE_COMPLETE' }))).toBe('Moved from Voice review to Voice complete');
    expect(activityWhat(row('APPROVAL_RECORDED', { notes: 'Lovely pace' }, 'VOICE: APPROVED'))).toBe('Approved: Narration (voice): Lovely pace');
    expect(activityWhat(row('APPROVAL_RECORDED', {}, 'something else'))).toBe('something else');
    // A failure's line is the owner's words; its reason goes under it (activityDetail).
    expect(activityWhat(row('JOB_FAILED', { error: 'Timed out\n at x' }, 'SCRIPT failed', 'SCRIPT'))).toBe('Script failed');
    expect(activityWhat(row('JOB_SUCCEEDED', {}, 'VOICE succeeded', 'VOICE'))).toBe('Voice / narration finished');
    expect(activityWhat(row('AUTOPILOT_ACTION', {}, 'Approved the script (Judge passed it)\nmore'))).toBe('Approved the script (Judge passed it)');
    // The Judge's line says its verdict in words (the recorded message has its code), then its summary.
    expect(activityWhat({ ...row('JUDGEMENT_RECORDED', { gate: 'SCRIPT', verdict: 'ESCALATE', score: 5, advisory: false }, 'Judge on the script: ESCALATE (score 5.0/10): Act two.'), judgement_summary: 'Act two contradicts the research.' })).toBe('Judged the script: passed to you (5/10): Act two contradicts the research.');
    expect(activityWhat(row('JUDGEMENT_RECORDED', { gate: 'NOPE', verdict: 'PASS' }, 'Judge on something: PASS\nmore'))).toBe('Judge on something: PASS');
    expect(activityWhat(row('PROJECT_ARCHIVED', { reason: 'a duplicate' }))).toBe('Archived the film: a duplicate');
    expect(activityWhat(row('PUBLICATION_FAILED', { error: 'quota\nstack' }))).toBe('The upload failed');
    expect(activityWhat(row('IDEA_BATCH', { status: 'FAILED', error: 'rate limited' }))).toBe('The ideas batch failed');
    expect(activityWhat(row('IDEA_BATCH', { status: 'RUNNING', requested: 5 }))).toBe('Asked for 5 ideas');
    expect(activityWhat(row('IDEA_BATCH', { status: 'SUCCEEDED', pitched: 4, rejected: 1, duplicates: 0 }))).toBe('Pitched 4 ideas (1 rejected by the channel guide, 0 repeats)');
    expect(activityWhat(row('IDEA_DECIDED', { status: 'STARTED', title: 'The Emu War' }))).toBe('Approved the idea "The Emu War"');
    expect(activityWhat(row('CHANNEL_STATUS', { to: 'ACTIVE', reason: null }))).toBe('Resumed the channel');
  });

  it("puts a failure's reason under its line, in one plain sentence without the provider's raw body", () => {
    expect(activityDetail(row('JOB_FAILED', { error: 'timed out after 60 s\n at x' }, 'SCRIPT failed after 1 attempt(s): timed out'))).toBe('Timed out after 60 s');
    expect(activityDetail(row('JOB_FAILED', {}, 'RESEARCH failed after 3 attempt(s): the provider answered 503'))).toBe('The provider answered 503');
    expect(activityDetail(row('PUBLICATION_FAILED', { error: 'the sign-in no longer works ({"error":"invalid_grant"}): reconnect the channel' }))).toBe('The sign-in no longer works: reconnect the channel');
    expect(activityDetail(row('IDEA_BATCH', { status: 'FAILED', error: 'Request failed {"code":429}' }))).toBe('Request failed');
    expect(activityDetail(row('IDEA_BATCH', { status: 'SUCCEEDED' }))).toBeNull();
    expect(activityDetail(row('STATUS_CHANGED', { from: 'A', to: 'B' }))).toBeNull();
  });

  it('says who did it', () => {
    expect(activityWho({ source: 'AUTOPILOT_ACTION', actor: null })).toBe('AUTOPILOT');
    expect(activityWho({ source: 'JUDGEMENT_RECORDED', actor: null })).toBe('JUDGE');
    expect(activityWho({ source: 'JOB_FAILED', actor: 'dashboard' })).toBe('SYSTEM');
    expect(activityWho({ source: 'STATUS_CHANGED', actor: 'autopilot' })).toBe('AUTOPILOT');
    expect(activityWho({ source: 'APPROVAL_RECORDED', actor: 'judge' })).toBe('JUDGE');
    expect(activityWho({ source: 'IDEA_BATCH', actor: 'scheduler' })).toBe('SCHEDULER');
    expect(activityWho({ source: 'PUBLICATION_APPROVED', actor: 'owner@example' })).toBe('OWNER');
  });
});
