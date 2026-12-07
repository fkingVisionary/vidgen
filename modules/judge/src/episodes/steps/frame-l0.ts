import { frameHoldHref, frameHoldStepOf, type FrameHoldCode, type FrameHoldStep, type JobStatus, type JobType } from '@docengine/core';
import type { EpisodeSnapshot, HoldSpec } from '../director-ctx.ts';
import type { FrameFacts } from './producing.ts';

/**
 * L0-FRAME (KI-640). At L0 nothing moves the presenter's lines (the episode's frame) on but the owner: the frame's
 * Autopilot does nothing at L0, so nobody has the Judge read its script, approves it, voices it or approves its
 * narration. PRODUCING's frame lane (decideFrame) waited in silence there ("with the Judge", "its narration is under
 * way"). At L0 it holds the episode instead (kind `frame`, no choice), for the step the frame waits for, which the owner
 * does on the frame's own page (frameHoldHref):
 *
 * - `frame-script`: the frame's script for the running order in force is under review (SCRIPT_REVIEW, its first
 *   version or a revision): read and approve it, once what its checks found is fixed when they found something;
 * - `frame-voice`: its approved script waits to be voiced in full (SCRIPT_APPROVED; or VOICE_GENERATING or VOICE_REVIEW
 *   with nothing running and no whole narration of it): have it voiced, then approve the narration;
 * - `frame-voice-review`: its whole narration is recorded and waits for approval (VOICE_REVIEW).
 *
 * Its key names the frame, what the step is about (the script under review, the approved script, the narration) and
 * where the frame stood (its phase run and status). Once the frame moved on from there (a step started or done on its
 * page: a SCRIPT or VOICE job running, its status changed, a new run of its step; or it failed, or was archived), the
 * Director clears the hold itself (frameStepAnswered, as it clears L0-EP's stops), and the lane decides again: the next
 * step's hold, or none, never one for a step already done. At L1 and above nothing changes: the frame's Autopilot
 * moves it on, and the lane waits for it as before.
 */

/** The hold's code of each step. */
const CODE_OF: Record<FrameHoldStep, FrameHoldCode> = { SCRIPT: 'frame-script', VOICE: 'frame-voice', VOICE_REVIEW: 'frame-voice-review' };
/** The frame's steps that run as jobs: while one is queued or running, the frame does not wait for the owner. */
const STEP_JOBS: readonly JobType[] = ['SCRIPT', 'VOICE'];
const ACTIVE: readonly JobStatus[] = ['QUEUED', 'RUNNING'];

/** The approved script's narration, at L0, as the VOICE gate would read it (loadFrameFacts). */
export type FrameNarration = { state: 'RECORDED'; assemblyId: string } | { state: 'PART' } | { state: 'NONE' };

/** What a frame hold's key says. */
export interface FrameStepOf {
  step: FrameHoldStep;
  frameProjectId: string;
  /** The script under review (SCRIPT), the approved script (VOICE), the narration (VOICE_REVIEW). */
  id: string;
  /** The frame's phase run and status when the hold was set. */
  phaseSeq: number;
  status: string;
}

/** A frame hold's key: `<code>:<frame project>:<script or narration>:<phase run>:<status>`. */
export const frameStepKey = (step: FrameHoldStep, frameProjectId: string, id: string, frame: Pick<EpisodeSnapshot['frame'], 'status' | 'phaseSeq'>): string =>
  `${CODE_OF[step]}:${frameProjectId}:${id}:${frame.phaseSeq ?? 0}:${frame.status}`;

/** What a frame hold's key is about (null: another key). */
export function frameStepOfKey(key: string): FrameStepOf | null {
  const [code, frameProjectId, id, seq, status, ...rest] = key.split(':');
  const step = frameHoldStepOf(code);
  const phaseSeq = Number(seq);
  if (!step || !frameProjectId || !id || !status || rest.length || seq === '' || !Number.isInteger(phaseSeq)) return null;
  return { step, frameProjectId, id, phaseSeq, status };
}

/**
 * Why the frame is no longer where a frame hold found it waiting for the owner, as a clause (null: it still is): it is
 * archived or failed, a step runs on it (its script written or revised, its lines voiced), its status changed, or a
 * new run of its step started (its phase run moved on: sent back and made again between two looks).
 */
export function frameStepMovedOn(frame: Pick<EpisodeSnapshot['frame'], 'status' | 'archived' | 'activeJobs' | 'phaseSeq'>, of: Pick<FrameStepOf, 'phaseSeq' | 'status'>): string | null {
  if (frame.archived) return 'it is archived';
  if (frame.status === 'FAILED') return 'a step on it failed';
  const running = [...new Set(frame.activeJobs.filter((t) => STEP_JOBS.includes(t)))];
  if (running.length) return `${running.join(', ')} running on it`;
  if (frame.status !== of.status) return `it is at ${frame.status} now`;
  if ((frame.phaseSeq ?? 0) !== of.phaseSeq) return 'a new run of its step started';
  return null;
}

const STEP_WORDS: Record<FrameHoldStep, string> = {
  SCRIPT: "its script waited for the owner's approval",
  VOICE: 'its lines waited to be voiced',
  VOICE_REVIEW: "its narration waited for the owner's approval",
};

/**
 * A frame hold, when the facts answered it since (null: they have not, or the hold is not one): the frame moved on
 * (frameStepMovedOn). The Director clears it itself (DirectorCtx.clearAnsweredHold), and PRODUCING decides again.
 */
export function frameStepAnswered(snap: Pick<EpisodeSnapshot, 'frame' | 'escalations' | 'episode'>): { escalationId: string; heldAt: Date; why: string } | null {
  const { holdReason, heldAt } = snap.episode;
  if (!holdReason || !heldAt) return null;
  const escalation = snap.escalations.filter((e) => e.createdAt.getTime() === heldAt.getTime()).at(-1);
  const of = escalation ? frameStepOfKey(escalation.key) : null;
  if (!escalation || !of) return null;
  const moved = of.frameProjectId === snap.episode.frameProjectId ? frameStepMovedOn(snap.frame, of) : "it is not this episode's frame";
  return moved ? { escalationId: escalation.id, heldAt, why: `the presenter's lines moved on since ${STEP_WORDS[of.step]} (${moved})` } : null;
}

/**
 * At L0, the owner's step the frame lane waits for, as a hold (null: not at L0; or a step runs on the frame; or the
 * frame is somewhere these holds do not cover, and the lane waits as before). `script`: the approved frame script of
 * the running order in force (null: none yet: only its first script, under review, can wait for the owner).
 */
export function frameOwnerHold(
  snap: Pick<EpisodeSnapshot, 'episode' | 'frame'>,
  f: Pick<FrameFacts, 'level' | 'review' | 'narration' | 'jobs'>,
  script: { id: string; version: number } | null,
): HoldSpec | null {
  if (f.level !== 'L0') return null;
  const frame = snap.frame;
  if (frame.archived || frame.status === 'FAILED') return null;
  if (frame.activeJobs.some((t) => STEP_JOBS.includes(t)) || f.jobs.some((j) => STEP_JOBS.includes(j.type) && ACTIVE.includes(j.status))) return null;
  const v = snap.episode.orderVersion;
  const frameProjectId = snap.episode.frameProjectId;
  const hold = (step: FrameHoldStep, id: string, version: number, message: string): HoldSpec => ({
    kind: 'frame',
    code: CODE_OF[step],
    key: frameStepKey(step, frameProjectId, id, frame),
    message,
    choices: [],
    numbers: { orderVersion: v, scriptVersion: version },
  });
  if (frame.status === 'SCRIPT_REVIEW') {
    const r = f.review;
    if (!r) return null;
    return hold(
      'SCRIPT',
      r.id,
      r.version,
      `The frame's script v${r.version} for running order v${v} is written and waits for the owner's approval (at L0 nothing judges or approves it on its own): read the presenter's lines on ${frameHoldHref('SCRIPT', frameProjectId)} and approve them${r.qualityPassed ? '' : ', once what its checks found is fixed'}; the episode goes on by itself once they are approved`,
    );
  }
  if (!script) return null;
  const narration = f.narration ?? { state: 'NONE' };
  if (frame.status === 'VOICE_REVIEW' && narration.state === 'RECORDED') {
    return hold(
      'VOICE_REVIEW',
      narration.assemblyId,
      script.version,
      `The frame's narration of its script v${script.version} for running order v${v} is recorded and waits for the owner's approval (at L0 nothing approves it on its own): listen to it on ${frameHoldHref('VOICE_REVIEW', frameProjectId)} and approve it; the episode goes on by itself once it is approved`,
    );
  }
  if (frame.status === 'SCRIPT_APPROVED' || frame.status === 'VOICE_GENERATING' || frame.status === 'VOICE_REVIEW') {
    return hold(
      'VOICE',
      script.id,
      script.version,
      `The frame's script v${script.version} for running order v${v} is approved and waits to be voiced (at L0 nothing voices it on its own): have the presenter's lines voiced on ${frameHoldHref('VOICE', frameProjectId)}${narration.state === 'PART' ? ' (only part of them is voiced so far)' : ''}, then approve their narration; the episode goes on by itself once it is approved`,
    );
  }
  return null;
}
