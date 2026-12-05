import { createHash } from 'node:crypto';
import type { Prisma } from '@docengine/database';
import type { Applied, Decision, DirectorCtx, EpisodeSnapshot, Handler, HoldSpec } from '../director-ctx.ts';

/**
 * The Director's waits, kept and watched (A5b2 fix round, SHOULD-FIX 4). A step that waits (ORDERING, NARRATING,
 * PRODUCING; since the A5b3 integration ASSEMBLING and QA too) has its wait sentence kept as an
 * EPISODE_DIRECTOR_WAITING event on the frame project, so the dashboard reads what the episode waits for; and a wait
 * with nothing in progress is counted, look by look, until the owner is told:
 *
 * - in progress: a job QUEUED or RUNNING on the frame or a live story, or a story's Autopilot acting on it. The
 *   sentence is kept when it changes (a new event); nothing is counted;
 * - nothing in progress: each look with the same sentence and the same facts (the fingerprint: the episode's status
 *   and order, its stories' and the frame's statuses, phases, jobs and segments, the owner's answers) counts one look
 *   (a new event, `looks` + 1). A change of either starts the count again;
 * - after STALL_LOOKS looks, and at least STALL_MIN_MS since the first of them (a burst of nudges is not a stall; with
 *   the sweep every minute that is 5 looks over 4 minutes or more), the episode is held (`job-failed`/`stalled`) with
 *   the sentence of what it waits for. The owner's CONTINUE starts a new count.
 *
 * It is the one stall watch of the Director's steps: a cut's fix that production never takes up is held by it too
 * (PRODUCING's wait). AWAITING_APPROVAL, APPROVED and PUBLISHED are not watched: they wait for the owner at Gate 2 or
 * for the Publisher (an upload, a publish date days ahead), for as long as that takes.
 *
 * How the dashboard reads it: the newest EPISODE_DIRECTOR_WAITING event on the episode's frame project whose
 * `data.episodeId` is the episode. Its `data.why` is what the episode waits for while the episode is not held and its
 * status equals `data.status`; `data.looks`, `data.since` and `data.idle` say how long nothing has moved (`idle`
 * false: something is in progress).
 */

export const EPISODE_DIRECTOR_WAITING = 'EPISODE_DIRECTOR_WAITING';
/** Looks with nothing in progress and nothing changed before the episode is held (`stalled`). */
export const STALL_LOOKS = 5;
/** And at least this long since the first of them. */
export const STALL_MIN_MS = 4 * 60_000;

/** The newest kept wait of the episode. */
export interface WaitingFact {
  status: string;
  why: string;
  fingerprint: string;
  looks: number;
  idle: boolean;
  since: Date;
  at: Date;
}

export interface Watched<X> {
  inner: X;
  last: WaitingFact | null;
}

/** Keep the wait sentence (and count the look). */
export interface WaitingStep {
  kind: 'WAITING';
  why: string;
  fingerprint: string;
  looks: number;
  idle: boolean;
  since: string;
}

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const minutes = (ms: number) => `${Math.max(1, Math.round(ms / 60_000))} min`;

/** What is in progress now (null: nothing): a live job on the frame or a live story, or a story's Autopilot acting. */
export function inProgress(snap: Pick<EpisodeSnapshot, 'frame' | 'members'>): string | null {
  if (!snap.frame.archived && snap.frame.activeJobs.length) return `the frame's ${snap.frame.activeJobs.join(', ')} job`;
  const m = snap.members.find((x) => !x.archived && (x.activeJobs.length || x.autopilotBusy));
  return m ? `${m.candidateKey ?? m.title}'s ${m.activeJobs.length ? `${m.activeJobs.join(', ')} job` : 'Autopilot'}` : null;
}

/** The facts a wait is about, hashed: any change of them (or of the sentence) is progress. */
export function waitFingerprint(snap: EpisodeSnapshot, why: string): string {
  const parts = [
    snap.episode.status,
    String(snap.episode.orderVersion),
    why,
    `frame:${snap.frame.status}:${snap.frame.archived}:${snap.frame.activeJobs.join(',')}`,
    ...snap.members.map((m) => `${m.projectId}:${m.status}:${m.phaseSeq}:${m.archived}:${m.activeJobs.join(',')}:${m.segmentStatus ?? ''}:${m.script?.version ?? ''}`),
    ...snap.candidates.map((c) => `${c.key}:${c.status}`),
    `resumes:${snap.resumes.length}`,
  ];
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
}

/** The owner's hold for a stalled step: what it waits for, how long nothing has moved. */
export function stalledHold(snap: EpisodeSnapshot, why: string, looks: number, since: Date, fingerprint: string): HoldSpec {
  const status = snap.episode.status;
  const waited = snap.now.getTime() - since.getTime();
  return {
    kind: 'job-failed',
    code: 'stalled',
    key: `director-stalled:${status}:${fingerprint}`,
    message: `The episode has waited ${minutes(waited)} in ${status} (${looks} looks) with nothing running and nothing changed: ${why.slice(0, 600)}. Look at what it waits for (a hold or a stopped job on that project), then go on`,
    choices: [{ action: 'CONTINUE', label: 'Go on: look again' }],
    numbers: { looks, minutes: Math.round(waited / 60_000) },
  };
}

function waitingOf(row: { data: unknown; createdAt: Date } | null): WaitingFact | null {
  const d = row?.data as Record<string, unknown> | null | undefined;
  if (!row || !d || typeof d.why !== 'string' || typeof d.fingerprint !== 'string' || typeof d.status !== 'string') return null;
  const since = new Date(typeof d.since === 'string' ? d.since : row.createdAt);
  return { status: d.status, why: d.why, fingerprint: d.fingerprint, looks: Number.isInteger(d.looks) ? Number(d.looks) : 0, idle: d.idle === true, since: Number.isNaN(since.getTime()) ? row.createdAt : since, at: row.createdAt };
}

/**
 * The decision with the wait kept and watched: a wait becomes WAITING (kept, counted) when there is something to
 * keep, or the `stalled` hold; anything else is the step's own decision.
 */
export function decideWatched<A, X>(decide: Handler<A, X>['decide'], snap: EpisodeSnapshot, x: Watched<X>): Decision<A | WaitingStep> {
  const d = decide(snap, x.inner);
  if (d.kind !== 'wait') return d;
  const fingerprint = waitFingerprint(snap, d.why);
  // The owner's CONTINUE on a stalled hold starts the count again.
  const reset = snap.resumes.filter((r) => r.code === 'stalled').at(-1)?.createdAt ?? null;
  const last = x.last && x.last.status === snap.episode.status && (!reset || x.last.at.getTime() > reset.getTime()) ? x.last : null;
  const same = !!last && last.fingerprint === fingerprint;
  const now = snap.now;
  if (inProgress(snap)) {
    if (same && !last!.idle) return d;
    return { kind: 'act', action: { kind: 'WAITING', why: d.why, fingerprint, looks: 0, idle: false, since: now.toISOString() }, why: d.why };
  }
  const counting = same && last!.idle;
  const looks = counting ? last!.looks + 1 : 1;
  const since = counting ? last!.since : now;
  if (looks >= STALL_LOOKS && now.getTime() - since.getTime() >= STALL_MIN_MS) return { kind: 'hold', hold: stalledHold(snap, d.why, looks, since, fingerprint) };
  // Enough looks already, not long enough yet: nothing more to keep until the time has passed.
  if (counting && last!.looks >= STALL_LOOKS) return d;
  return { kind: 'act', action: { kind: 'WAITING', why: d.why, fingerprint, looks, idle: true, since: since.toISOString() }, why: d.why };
}

/** Keeps the wait sentence (EPISODE_DIRECTOR_WAITING) and waits. */
export async function applyWaiting(ctx: DirectorCtx, snap: EpisodeSnapshot, a: WaitingStep): Promise<Applied> {
  const e = snap.episode;
  await ctx.db.projectEvent.create({
    data: {
      projectId: e.frameProjectId,
      type: EPISODE_DIRECTOR_WAITING,
      message: `${e.status}: ${a.why}${a.idle ? ` (nothing in progress, look ${a.looks} of ${STALL_LOOKS})` : ''}`.slice(0, 2000),
      data: json({ episodeId: e.id, status: e.status, orderVersion: e.orderVersion, why: a.why.slice(0, 1000), fingerprint: a.fingerprint, looks: a.looks, idle: a.idle, since: a.since, stallLooks: STALL_LOOKS, stallMinMs: STALL_MIN_MS }),
    },
  });
  return { wait: a.why };
}

/** The newest kept wait of the episode (null: none). */
export async function loadWaiting(ctx: DirectorCtx, snap: EpisodeSnapshot): Promise<WaitingFact | null> {
  const row = await ctx.db.projectEvent.findFirst({
    where: { projectId: snap.episode.frameProjectId, type: EPISODE_DIRECTOR_WAITING, data: { path: ['episodeId'], equals: snap.episode.id } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { data: true, createdAt: true },
  });
  return waitingOf(row);
}

/**
 * A step's handler with its waits kept and watched (above). Its actions are told from WAITING by their `kind` (A5b2's
 * steps) or have none (A5b3's, keyed by `type`).
 */
export function watched<A extends object, X>(h: Handler<A, X>): Handler<A | WaitingStep, Watched<X>> {
  return {
    load: async (ctx, snap) => ({ inner: (h.load ? await h.load(ctx, snap) : undefined) as X, last: await loadWaiting(ctx, snap) }),
    decide: (snap, x) => decideWatched(h.decide, snap, x),
    apply: async (ctx, snap, action, x) => {
      const named = action as { kind?: unknown; type?: unknown };
      if (named.kind === 'WAITING') return applyWaiting(ctx, snap, action as WaitingStep);
      if (!h.apply) throw new Error(`The handler decided ${String(named.kind ?? named.type)} and has no apply`);
      return h.apply(ctx, snap, action as A, x.inner);
    },
  };
}
