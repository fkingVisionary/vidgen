import { describe, expect, it } from 'vitest';
import { memberSnap, snapshotOf } from '../../../../../test/fixtures/episode-director.ts';
import type { MemberSnap } from '../director-ctx.ts';
import { offerAgain } from './common.ts';
import { alreadyMade, atItsRender, madeFrom, type MadeFacts } from './made.ts';
import { STALL_MIN_MS } from './waiting.ts';

/** KI-968: which stories are already made, and when a finished render nobody kept is offered to its owner again. */

describe('alreadyMade', () => {
  const none: MadeFacts = { status: 'SCRIPT_APPROVED', failedFromStatus: null, rendered: false, work: false };

  it.each<[string, Partial<MadeFacts>, boolean]>([
    ['a script only', {}, false],
    ['its narration being recorded', { status: 'VOICE_GENERATING' }, false],
    ['its narration waiting for approval', { status: 'VOICE_REVIEW' }, false],
    ['its narration finished', { status: 'VOICE_COMPLETE' }, true],
    ['its storyboard being planned', { status: 'VISUAL_PLANNING' }, true],
    ['its storyboard approved', { status: 'STORYBOARD_APPROVED' }, true],
    ['failed while its script was written', { status: 'FAILED', failedFromStatus: 'SCRIPT_DRAFT' }, false],
    ['failed while its storyboard was planned', { status: 'FAILED', failedFromStatus: 'VISUAL_PLANNING' }, true],
    ['failed, from nobody knows where', { status: 'FAILED', failedFromStatus: null }, false],
    ['rendered into the episode, wherever its project stands', { rendered: true }, true],
    ['a finished narration or render, made again from its script', { work: true }, true],
  ])('%s: %#', (_name, f, made) => {
    expect(madeFrom({ ...none, ...f })).toBe(made);
  });

  it('reads the snapshot: the story of the candidate, never one that is out of the episode or was never commissioned', () => {
    const snap = (m: Partial<MemberSnap>) => ({ ...snapshotOf(), members: [memberSnap(1, { status: 'SCRIPT_APPROVED', activeJobs: [], ...m })] });
    expect(alreadyMade(snap({}), { projectId: 'proj-1' })).toBe(false);
    expect(alreadyMade(snap({ status: 'VOICE_COMPLETE' }), { projectId: 'proj-1' })).toBe(true);
    expect(alreadyMade(snap({ segmentStatus: 'RENDERED' }), { projectId: 'proj-1' })).toBe(true);
    expect(alreadyMade(snap({ made: true }), { projectId: 'proj-1' })).toBe(true);
    expect(alreadyMade(snap({ made: true, archived: true }), { projectId: 'proj-1' })).toBe(false);
    expect(alreadyMade(snap({ made: true }), { projectId: 'proj-2' })).toBe(false);
    expect(alreadyMade(snap({ made: true }), { projectId: null })).toBe(false);
  });
});

describe('offerAgain: a finished render stays its owner\'s to keep', () => {
  const now = new Date('2026-12-04T12:00:00.000Z');
  const answer = (action: 'ACCEPT' | 'CONTINUE' | 'CHANGE', minutes: number, by: string | null = 'admin') => ({ action, by, createdAt: new Date(now.getTime() - minutes * 60_000) });
  const at = { now, running: false, atRender: true };
  const STALL_MIN = STALL_MIN_MS / 60_000;

  it.each([
    ['no answer yet', null, at, true],
    ['the Director cleared its hold itself (the story moved on), and it stands again', answer('CONTINUE', 0, 'director'), at, true],
    ['the owner said they would re-plan it, a moment ago', answer('CONTINUE', 1), at, false],
    ['the same, just before the wait is over', answer('CONTINUE', STALL_MIN - 0.1), at, false],
    ['the same, and nothing came of it', answer('CONTINUE', STALL_MIN), at, true],
    ['the same, answered before the actor was recorded', answer('CONTINUE', 60, null), at, true],
    ['the owner kept it', answer('ACCEPT', 60), at, false],
    ['a fix was asked for (KI-984), and its render is on its way, however long it takes', answer('CHANGE', 600), at, false],
    ['the fix came to nothing, a moment after it was asked for', answer('CHANGE', 1), { ...at, unmade: true }, true],
    ['the same, while the failed render is tried again', answer('CHANGE', 1), { ...at, unmade: true, running: true }, false],
    ['a newer render (or a new plan) runs', answer('CONTINUE', 60), { ...at, running: true }, false],
    ['the same with no answer', null, { ...at, running: true }, false],
    ['its storyboard is planned or reviewed again', answer('CONTINUE', 60), { ...at, atRender: false }, false],
    ['the same, after the Director\'s own answer', answer('CONTINUE', 60, 'director'), { ...at, atRender: false }, false],
  ])('%s', (_name, a, f, offered) => {
    expect(offerAgain(a, f)).toBe(offered);
  });

  it('a story stands at its render from its approved storyboard on, and not while it is planned or reviewed again', () => {
    expect(atItsRender('STORYBOARD_APPROVED')).toBe(true);
    for (const s of ['VOICE_COMPLETE', 'VISUAL_PLANNING', 'STORYBOARD_REVIEW', 'FAILED'] as const) expect(atItsRender(s), s).toBe(false);
  });
});
