import { holdReasonOf } from '@docengine/core';
import { describe, expect, it } from 'vitest';
import { snapshotOf } from '../../../../../test/fixtures/episode-director.ts';
import type { EpisodeSnapshot } from '../director-ctx.ts';
import { askCounted, askHeldKey, askOpen, decidePitched, decidePitching, type OwnerAsk } from './pitching.ts';

/**
 * The PITCHED step's part in the owner's "Suggest more" (PITCH-1), pure: one TOP_UP job for the newest ask, waited on,
 * and the pitch's own hold the ask set aside set again once its job has ended; and the first pitch asking for the
 * owner's count. No database.
 */

const at = new Date('2026-12-04T11:00:00.000Z');
const ASK = '00000000-0000-7000-8000-0000000000a1';
const ask = (o: Partial<OwnerAsk> = {}): OwnerAsk => ({ id: ASK, count: 3, requested: 3, note: 'More from Asia', held: null, restored: false, by: 'owner', at, job: null, ...o });
const job = (status: NonNullable<OwnerAsk['job']>['status']): OwnerAsk['job'] => ({ id: 'job-ask', status, error: status === 'FAILED' ? 'overloaded' : null, added: status === 'SUCCEEDED' ? 3 : null, outcome: status === 'SUCCEEDED' ? 'TOPPED_UP' : null });
const pitched = (over: Partial<Omit<EpisodeSnapshot, 'episode'>> & { episode?: Partial<EpisodeSnapshot['episode']> } = {}) => snapshotOf({ ...over, episode: { status: 'PITCHED', ...over.episode } });
const WEAK = 'pitch: not enough distinct candidates';

describe("the owner's ask for more stories at PITCHED", () => {
  it('without an ask: Gate 1, as before', () => {
    expect(decidePitched(pitched())).toEqual({ kind: 'wait', why: 'Gate 1: the owner decides the theme' });
    expect(decidePitched(pitched(), [])).toEqual({ kind: 'wait', why: 'Gate 1: the owner decides the theme' });
  });

  it('ensures one TOP_UP job for the newest ask (with its count and note), then waits for it', () => {
    expect(decidePitched(pitched(), [ask()])).toEqual({ kind: 'act', action: { kind: 'ENSURE_TOP_UP', ask: ASK, want: 3, note: 'More from Asia' }, why: 'owner asked for 3 more stories' });
    expect(decidePitching(pitched(), [ask({ count: 1, note: null })])).toMatchObject({ kind: 'act', action: { kind: 'ENSURE_TOP_UP', want: 1, note: null } });
    expect(decidePitched(pitched(), [ask({ job: job('QUEUED') })])).toEqual({ kind: 'wait', why: 'finding the 3 more stories the owner asked for' });
    expect(decidePitched(pitched(), [ask({ job: job('RUNNING') })])).toMatchObject({ kind: 'wait' });
    // Answered (or failed): Gate 1 again.
    for (const status of ['SUCCEEDED', 'FAILED', 'CANCELLED'] as const) expect(decidePitched(pitched(), [ask({ job: job(status) })])).toEqual({ kind: 'wait', why: 'Gate 1: the owner decides the theme' });
  });

  it('a channel that is not active holds the episode instead of starting the job', () => {
    const d = decidePitched(pitched({ episode: { channel: { name: 'Say What?', status: 'PAUSED' } } }), [ask()]);
    expect(d).toMatchObject({ kind: 'hold', hold: { kind: 'config', code: 'cannot-start', message: 'The Director cannot start the 3 more stories the owner asked for: Say What? is paused: nothing new starts in it until it is active again' } });
  });

  it("sets the pitch's own hold again once the ask's job has ended, as it was (no choice: Gate 1 decides it), once", () => {
    const set = ask({ held: WEAK, job: job('SUCCEEDED') });
    expect(decidePitched(pitched(), [set])).toEqual({ kind: 'hold', hold: { kind: 'pitch', code: 'weak-pitch', key: askHeldKey(ASK), message: 'not enough distinct candidates', choices: [] } });
    expect(holdReasonOf('pitch', 'not enough distinct candidates')).toBe(WEAK);
    expect(decidePitched(pitched(), [{ ...set, job: job('FAILED') }])).toMatchObject({ kind: 'hold', hold: { key: askHeldKey(ASK) } });
    // Not while its job runs; never twice.
    expect(decidePitched(pitched(), [{ ...set, job: job('RUNNING') }])).toMatchObject({ kind: 'wait' });
    expect(decidePitched(pitched(), [{ ...set, restored: true }])).toEqual({ kind: 'wait', why: 'Gate 1: the owner decides the theme' });
    expect(decidePitched(pitched({ escalations: [{ id: 'e1', key: askHeldKey(ASK), kind: 'pitch', code: 'weak-pitch', createdAt: at }] }), [set])).toMatchObject({ kind: 'wait' });
    // Only the newest ask is answered (an older one ended, its hold carried by the newer: EpisodeService.suggestMore).
    expect(decidePitched(pitched(), [{ ...set, id: 'old' }, ask({ job: job('SUCCEEDED') })])).toEqual({ kind: 'wait', why: 'Gate 1: the owner decides the theme' });
  });

  it('an ask is open until its job ends, and counted unless its job failed or was cancelled', () => {
    expect([null, job('QUEUED'), job('RUNNING'), job('SUCCEEDED'), job('FAILED'), job('CANCELLED')].map((j) => [askOpen({ job: j }), askCounted({ job: j })])).toEqual([
      [true, true],
      [true, true],
      [true, true],
      [false, true],
      [false, false],
      [false, false],
    ]);
  });
});

describe("the first pitch asks for the owner's count", () => {
  const pitching = (settings: Partial<NonNullable<EpisodeSnapshot['episode']['settings']>> = {}) => {
    const base = snapshotOf();
    return snapshotOf({ pitchJobs: [], candidates: [], episode: { status: 'PITCHING', settings: { ...base.episode.settings!, ...settings } } });
  };
  it('suggest given: that many; absent: three more than the episode tells, 6 to 8, as before', () => {
    expect(decidePitching(pitching())).toMatchObject({ kind: 'act', action: { kind: 'ENSURE_PITCH', want: 8 } });
    expect(decidePitching(pitching({ suggest: 10 }))).toEqual({ kind: 'act', action: { kind: 'ENSURE_PITCH', want: 10 }, why: 'the episode is being pitched: start its pitch' });
    expect(decidePitching(pitching({ suggest: 5 }))).toMatchObject({ action: { want: 5 } });
  });
});
