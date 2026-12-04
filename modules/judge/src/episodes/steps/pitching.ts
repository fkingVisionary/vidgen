import type { EpisodePitchJobInput } from '@docengine/core';
import type { Applied, DirectorCtx, EpisodeSnapshot, Handler, Decision } from '../director-ctx.ts';
import { CONTINUE, cannotStartHold, channelRefusal, resumedSince } from './common.ts';

/**
 * PITCHING and PITCHED (docs/design/ANTHOLOGY_EPISODES.md §1.3, §3.1). The Director is the only one that queues an
 * episode's EPISODE_PITCH job: for an episode being pitched it ensures the INITIAL pitch (one QUEUED or RUNNING at a
 * time, whatever the frame's phase run). The job writes the theme and the stories and makes the episode PITCHED in
 * its own transaction. A pitch job that failed after its retries holds the episode (kind pitch, code job-failed), and
 * so does one that succeeded without pitching it (code no-pitch); the owner's "go on" pitches again. At PITCHED the
 * owner decides Gate 1; the Director's ledger rows for the guard's drops are written by its every look (ledger.ts
 * pendingGuardRows), whatever the status.
 */

/** How many stories the INITIAL pitch asks for: three more than the episode tells, 6 to 8 (the pitch's own bounds). */
export const initialPitchWant = (storiesTarget: number) => Math.min(8, Math.max(6, storiesTarget + 3));

export type PitchAction = { kind: 'ENSURE_PITCH'; want: number };

export function decidePitching(snap: EpisodeSnapshot): Decision<PitchAction> {
  if (snap.episode.status === 'PITCHED') return { kind: 'wait', why: 'Gate 1: the owner decides the theme' };
  const initial = snap.pitchJobs.filter((j) => j.mode === 'INITIAL');
  if (initial.some((j) => j.status === 'QUEUED' || j.status === 'RUNNING')) return { kind: 'wait', why: 'the pitch job is running' };
  const last = initial.at(-1);
  // The job makes the episode PITCHED before it succeeds, so a pitch job that succeeded on an episode still PITCHING
  // pitched nothing (a MOCK stage, or a pitch that skipped it): waiting would wait for ever. The escalation re-reads
  // the status under the episode's lock, so a pitch committed since the snapshot is never taken for this.
  if (last?.status === 'SUCCEEDED' && !resumedSince(snap, last.completedAt ?? last.createdAt)) {
    return {
      kind: 'hold',
      hold: {
        kind: 'pitch',
        code: 'no-pitch',
        key: `pitch-empty:${last.id}`,
        message: "The episode's pitch job finished without pitching it (a MOCK stage, or the pitch skipped the episode)",
        choices: [{ ...CONTINUE, label: 'Pitch again' }],
      },
    };
  }
  if (last?.status === 'FAILED' && !resumedSince(snap, last.completedAt ?? last.createdAt)) {
    return {
      kind: 'hold',
      hold: {
        kind: 'pitch',
        code: 'job-failed',
        key: `pitch-failed:${last.id}`,
        message: `The episode's pitch failed after its retries: ${(last.error ?? 'unknown error').slice(0, 400)}`,
        choices: [{ ...CONTINUE, label: 'Pitch again' }],
      },
    };
  }
  const refused = channelRefusal(snap);
  if (refused) return { kind: 'hold', hold: cannotStartHold(refused, "the episode's pitch") };
  return { kind: 'act', action: { kind: 'ENSURE_PITCH', want: initialPitchWant(snap.episode.storiesTarget) }, why: last ? `the last pitch job ${last.status === 'SUCCEEDED' ? 'pitched nothing' : `is ${last.status.toLowerCase()}`}: pitch again` : 'the episode is being pitched: start its pitch' };
}

export async function applyPitching(ctx: DirectorCtx, snap: EpisodeSnapshot, action: PitchAction): Promise<Applied> {
  const input: EpisodePitchJobInput = { episodeId: snap.episode.id, mode: 'INITIAL', want: action.want };
  const ensured = await ctx.ensureJob({ projectId: snap.episode.frameProjectId, type: 'EPISODE_PITCH', input, key: { episodeId: snap.episode.id, mode: 'INITIAL' } });
  if ('refused' in ensured) return { hold: cannotStartHold(ensured.refused, "the episode's pitch") };
  if (ensured.created) ctx.logger.info({ episodeId: snap.episode.id, jobId: ensured.job.id, want: action.want }, "the Director started the episode's pitch");
  return ensured.created ? 'did' : { wait: 'the pitch job is queued' };
}

export const pitching: Handler<PitchAction> = { decide: decidePitching, apply: applyPitching };
