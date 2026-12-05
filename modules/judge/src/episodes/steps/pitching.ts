import { holdSentenceOf, type EpisodeHoldChoice, type EpisodePitchJobInput } from '@docengine/core';
import type { Applied, DirectorCtx, EpisodeSnapshot, Handler, Decision, HoldSpec } from '../director-ctx.ts';
import { missingSentence, pinnedKeys, shortLine, unanswered, type NamedState, type NamedStory } from '../named.ts';
import { CONTINUE, cannotStartHold, channelRefusal, resumedFor } from './common.ts';

/**
 * PITCHING and PITCHED (docs/design/ANTHOLOGY_EPISODES.md §1.3, §3.1). The Director is the only one that queues an
 * episode's EPISODE_PITCH job: for an episode being pitched it ensures the INITIAL pitch (one QUEUED or RUNNING at a
 * time, whatever the frame's phase run). The job writes the theme and the stories and makes the episode PITCHED in
 * its own transaction. A pitch job that failed after its retries holds the episode (kind pitch, code job-failed), and
 * so does one that succeeded without pitching it (code stuck); the owner's "go on" pitches again. At PITCHED the
 * owner decides Gate 1; the Director's ledger rows for the guard's drops are written by its every look (ledger.ts
 * pendingGuardRows), whatever the status.
 *
 * At PITCHED, a story the owner named that the pitch could not confirm (named.ts) is asked about before Gate 1: the
 * Director holds the episode (kind pitch, code named-missing), one sentence per story, with the owner's choices for
 * each: KEEP_LOOKING (once: the Director then ensures that story's NAMED pitch job and waits for it), DROP, and SWAP
 * when the pitch has a spare. Once each is answered, the pitch's own hold (a weak pitch, a repeated theme), which the
 * pitch job left for this, is set (code weak-pitch, no choice: Gate 1 decides it).
 */

/** How many stories the INITIAL pitch asks for: three more than the episode tells, 6 to 8 (the pitch's own bounds). */
export const initialPitchWant = (storiesTarget: number) => Math.min(8, Math.max(6, storiesTarget + 3));

export type PitchAction = { kind: 'ENSURE_PITCH'; want: number } | { kind: 'ENSURE_NAMED'; named: number };

/** The pitched candidates that are spares: not pinned, and ranked after the stories the episode tells. */
export function sparesOf(snap: Pick<EpisodeSnapshot, 'candidates' | 'episode'>, pinned: readonly string[]): EpisodeSnapshot['candidates'] {
  const rest = snap.candidates.filter((c) => c.status === 'PITCHED' && !pinned.includes(c.key));
  return rest.slice(Math.max(0, snap.episode.storiesTarget - pinned.length));
}

/**
 * The hold for the stories the owner named that the pitch could not confirm (`open`: MISSING, or LOOKING after the
 * one more look ended without an answer): one sentence each, and its choices.
 */
export function namedHold(snap: EpisodeSnapshot, state: NamedState, open: readonly NamedStory[]): HoldSpec {
  const looks = snap.pitchJobs.filter((j) => j.mode === 'NAMED');
  const pinned = pinnedKeys(state.stories);
  const spare = sparesOf(snap, pinned)[0] ?? null;
  const sentences: string[] = [];
  const choices: EpisodeHoldChoice[] = [];
  let ended = 0;
  for (const s of open) {
    let why = s.why;
    if (s.status === 'LOOKING') {
      // The one more look ended and left it being looked for (it failed, or it found nothing to write): no more looks.
      const job = looks.filter((j) => j.named === s.named).at(-1);
      ended++;
      why = job?.status === 'FAILED' ? `the second look failed (${(job.error ?? 'unknown error').slice(0, 200)})` : `the second look found nothing it could use${job?.result?.reason ? ` (${job.result.reason})` : ''}`;
    }
    sentences.push(missingSentence({ line: s.line, why }));
    const short = shortLine(s.line);
    if (s.status === 'MISSING' && !s.lookedAgain) choices.push({ action: 'KEEP_LOOKING', named: s.named, label: `Keep looking for "${short}" (one more pitch call)` });
    choices.push({ action: 'DROP', named: s.named, label: `Drop "${short}": its place goes to the next story` });
    if (spare) choices.push({ action: 'SWAP', named: s.named, candidateKey: spare.key, label: `Swap in ${spare.key} "${shortLine(spare.title)}" for "${short}"` });
  }
  const pending = snap.pitchJobs.filter((j) => j.mode === 'INITIAL' && j.status === 'SUCCEEDED').at(-1)?.result?.pendingHold ?? null;
  const tail = `Gate 1 waits until ${open.length === 1 ? 'it is' : 'each is'} answered${pending ? `; the pitch is also held at Gate 1: ${holdSentenceOf(pending)}` : ''}.`;
  return {
    kind: 'pitch',
    code: 'named-missing',
    key: `named-missing:${state.eventId}:${ended}`,
    message: `${sentences.join(' ')} ${tail}`,
    choices,
    numbers: { named: state.stories.length, pinned: pinned.length, missing: open.length, spares: sparesOf(snap, pinned).length },
  };
}

/**
 * PITCHED: the stories the owner named that could not be pitched are asked about first (a NAMED job ensured for one
 * the owner asked to keep looking for, and waited on); then the pitch's own hold, if it left one for this; then Gate 1.
 */
export function decidePitched(snap: EpisodeSnapshot): Decision<PitchAction> {
  const state = snap.named;
  const open = state ? unanswered(state.stories) : [];
  if (state && open.length) {
    const looks = snap.pitchJobs.filter((j) => j.mode === 'NAMED');
    for (const s of open.filter((x) => x.status === 'LOOKING')) {
      const job = looks.filter((j) => j.named === s.named).at(-1);
      const what = `the second look for "${shortLine(s.line)}"`;
      if (!job) {
        const refused = channelRefusal(snap);
        if (refused) return { kind: 'hold', hold: cannotStartHold(refused, what) };
        return { kind: 'act', action: { kind: 'ENSURE_NAMED', named: s.named }, why: `the owner asked to keep looking for "${shortLine(s.line)}"` };
      }
      if (job.status === 'QUEUED' || job.status === 'RUNNING') return { kind: 'wait', why: `${what} is running` };
    }
    return { kind: 'hold', hold: namedHold(snap, state, open) };
  }
  const initial = snap.pitchJobs.filter((j) => j.mode === 'INITIAL' && j.status === 'SUCCEEDED').at(-1);
  const pending = initial?.result?.pendingHold ?? null;
  if (initial && pending && !snap.escalations.some((x) => x.key === `pitch-held:${initial.id}`)) {
    return { kind: 'hold', hold: { kind: 'pitch', code: 'weak-pitch', key: `pitch-held:${initial.id}`, message: holdSentenceOf(pending), choices: [] } };
  }
  return { kind: 'wait', why: 'Gate 1: the owner decides the theme' };
}

export function decidePitching(snap: EpisodeSnapshot): Decision<PitchAction> {
  if (snap.episode.status === 'PITCHED') return decidePitched(snap);
  const initial = snap.pitchJobs.filter((j) => j.mode === 'INITIAL');
  if (initial.some((j) => j.status === 'QUEUED' || j.status === 'RUNNING')) return { kind: 'wait', why: 'the pitch job is running' };
  const last = initial.at(-1);
  // The job makes the episode PITCHED before it succeeds, so a pitch job that succeeded on an episode still PITCHING
  // pitched nothing (a MOCK stage, or a pitch that skipped it): waiting would wait for ever. The escalation re-reads
  // the status under the episode's lock, so a pitch committed since the snapshot is never taken for this.
  if (last?.status === 'SUCCEEDED' && !resumedFor(snap, `pitch-empty:${last.id}`)) {
    return {
      kind: 'hold',
      hold: {
        kind: 'pitch',
        code: 'stuck',
        key: `pitch-empty:${last.id}`,
        message: "The episode's pitch job finished without pitching it (a MOCK stage, or the pitch skipped the episode)",
        choices: [{ ...CONTINUE, label: 'Pitch again' }],
      },
    };
  }
  if (last?.status === 'FAILED' && !resumedFor(snap, `pitch-failed:${last.id}`)) {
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
  if (action.kind === 'ENSURE_NAMED') {
    const line = snap.named?.stories.find((s) => s.named === action.named)?.line ?? `story ${action.named}`;
    const what = `the second look for "${shortLine(line)}"`;
    const named: EpisodePitchJobInput = { episodeId: snap.episode.id, mode: 'NAMED', want: 1, named: action.named };
    const ensured = await ctx.ensureJob({ projectId: snap.episode.frameProjectId, type: 'EPISODE_PITCH', input: named, key: { episodeId: snap.episode.id, mode: 'NAMED', named: action.named } });
    if ('refused' in ensured) return { hold: cannotStartHold(ensured.refused, what) };
    if (ensured.created) ctx.logger.info({ episodeId: snap.episode.id, jobId: ensured.job.id, named: action.named }, `the Director started ${what}`);
    return ensured.created ? 'did' : { wait: `${what} is queued` };
  }
  const input: EpisodePitchJobInput = { episodeId: snap.episode.id, mode: 'INITIAL', want: action.want };
  const ensured = await ctx.ensureJob({ projectId: snap.episode.frameProjectId, type: 'EPISODE_PITCH', input, key: { episodeId: snap.episode.id, mode: 'INITIAL' } });
  if ('refused' in ensured) return { hold: cannotStartHold(ensured.refused, "the episode's pitch") };
  if (ensured.created) ctx.logger.info({ episodeId: snap.episode.id, jobId: ensured.job.id, want: action.want }, "the Director started the episode's pitch");
  return ensured.created ? 'did' : { wait: 'the pitch job is queued' };
}

export const pitching: Handler<PitchAction> = { decide: decidePitching, apply: applyPitching };
