import { describe, expect, it } from 'vitest';
import type { Decision, EpisodeSnapshot, ResumeSnap } from '../director-ctx.ts';
import { decideWatched, STALL_LOOKS, STALL_MIN_MS, waitFingerprint, type WaitingFact } from './waiting.ts';

/** The fields of a snapshot the watch reads: an episode at ORDERING whose story K1 waits (KI-286's refused revision, say). */
function snapAt(now: Date, o: { jobs?: string[]; status?: string; resumes?: ResumeSnap[] } = {}): EpisodeSnapshot {
  return {
    now,
    episode: { status: 'ORDERING', orderVersion: 2 },
    frame: { status: 'IDEA', archived: false, activeJobs: [] },
    members: [{ projectId: 'p1', candidateKey: 'K1', title: 'K1', status: o.status ?? 'SCRIPT_APPROVED', phaseSeq: 3, archived: false, activeJobs: o.jobs ?? [], autopilotBusy: false, segmentStatus: 'PLANNED', script: { version: 1, estimatedSec: 300 } }],
    candidates: [{ key: 'K1', status: 'ACCEPTED' }],
    resumes: o.resumes ?? [],
  } as unknown as EpisodeSnapshot;
}

const WHY = "K1's script is being tightened for the runtime";
const waits = (): Decision<never> => ({ kind: 'wait', why: WHY });
const at = (min: number) => new Date(Date.UTC(2026, 11, 5, 10, min));
const fact = (snap: EpisodeSnapshot, o: Partial<WaitingFact>): WaitingFact => ({ status: 'ORDERING', why: WHY, fingerprint: waitFingerprint(snap, WHY), looks: 1, idle: true, since: at(0), at: at(0), ...o });

describe('a step\'s waits, kept and watched (stalls)', () => {
  it('passes any decision but a wait through', () => {
    const act: Decision<{ kind: 'X' }> = { kind: 'act', action: { kind: 'X' }, why: 'x' };
    expect(decideWatched(() => act, snapAt(at(0)), { inner: undefined, last: null })).toBe(act);
  });

  it('keeps the sentence once while something is in progress, and counts nothing', () => {
    const busy = snapAt(at(0), { jobs: ['SCRIPT'] });
    expect(decideWatched(waits, busy, { inner: undefined, last: null })).toMatchObject({ kind: 'act', action: { kind: 'WAITING', why: WHY, looks: 0, idle: false } });
    // Kept already, nothing changed: a plain wait (no event).
    expect(decideWatched(waits, busy, { inner: undefined, last: fact(busy, { looks: 0, idle: false }) })).toEqual({ kind: 'wait', why: WHY });
  });

  it(`counts the looks with nothing in progress, and holds (stalled) after ${STALL_LOOKS} looks and ${STALL_MIN_MS / 60_000} min`, () => {
    const s0 = snapAt(at(0));
    expect(decideWatched(waits, s0, { inner: undefined, last: null })).toMatchObject({ kind: 'act', action: { kind: 'WAITING', looks: 1, idle: true, since: at(0).toISOString() } });
    const s1 = snapAt(at(1));
    expect(decideWatched(waits, s1, { inner: undefined, last: fact(s1, { looks: 3 }) })).toMatchObject({ kind: 'act', action: { kind: 'WAITING', looks: 4, since: at(0).toISOString() } });
    // Enough looks, not long enough: nothing more is kept.
    expect(decideWatched(waits, s1, { inner: undefined, last: fact(s1, { looks: STALL_LOOKS }) })).toEqual({ kind: 'wait', why: WHY });
    // Enough of both: the owner is told what the step waits for.
    const s5 = snapAt(at(5));
    const d = decideWatched(waits, s5, { inner: undefined, last: fact(s5, { looks: STALL_LOOKS }) });
    expect(d).toMatchObject({ kind: 'hold', hold: { kind: 'job-failed', code: 'stalled', numbers: { looks: STALL_LOOKS + 1, minutes: 5 } } });
    expect((d as { hold: { message: string } }).hold.message).toBe(`The episode has waited 5 min in ORDERING (${STALL_LOOKS + 1} looks) with nothing running and nothing changed: ${WHY}. Look at what it waits for (a hold or a stopped job on that project), then go on`);
  });

  it('starts the count again when the facts change, and after the owner goes on from a stalled hold', () => {
    const before = snapAt(at(5));
    const moved = snapAt(at(5), { status: 'SCRIPT_DRAFT' });
    expect(decideWatched(waits, moved, { inner: undefined, last: fact(before, { looks: STALL_LOOKS }) })).toMatchObject({ kind: 'act', action: { kind: 'WAITING', looks: 1, since: at(5).toISOString() } });
    const resumed = snapAt(at(6), { resumes: [{ id: 'r', action: 'CONTINUE', escalationKey: 'director-stalled:x', candidateKey: null, kind: 'job-failed', code: 'stalled', createdAt: at(5) } as ResumeSnap] });
    expect(decideWatched(waits, resumed, { inner: undefined, last: fact(resumed, { looks: STALL_LOOKS, at: at(4) }) })).toMatchObject({ kind: 'act', action: { kind: 'WAITING', looks: 1, since: at(6).toISOString() } });
  });
});
