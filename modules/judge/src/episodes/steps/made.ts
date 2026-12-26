import { missingDrawings, missingSentence, statusIndex, watchedScenes, type ProjectStatus, type WatchedScene } from '@docengine/core';
import { APPROVED_WHOLE_BOARD, WHOLE_BOARD, type Database, type Prisma } from '@docengine/database';
import { EVENT } from '@docengine/pipeline';
import type { AutopilotEscalationSnap, CandidateSnap, EpisodeSnapshot } from '../director-ctx.ts';

/**
 * What counts as a story already made, and what stands of it (KI-968). A finished story has cost its owner real money
 * and hours, and no page brings one back into its episode once it is out. So the Judge's "drop S1" on the running order
 * and a hold's "replace" ask here first, and leave a story already made where it is. The runtime check reads its own,
 * later line (runtime-actions.ts notCut: storyboarded or rendered): it drops or cuts no story past it, and may still
 * shorten one that is only narrated.
 *
 * Read by the snapshot itself (director-ctx.ts), so this file takes only types from it.
 */

/** Where a story's narration is finished (its audio is paid for): this status or a later one. */
const MADE_FROM = statusIndex('VOICE_COMPLETE');

/** Where a story's project stands with a render of its approved storyboard: that status or a later one. */
const RENDERED_AT = statusIndex('STORYBOARD_APPROVED');

/**
 * Whether a story stands where its render is made and decided. A story whose storyboard is planned or reviewed again
 * stands earlier: its finished render is not the one to decide until that is over.
 */
export const atItsRender = (status: ProjectStatus): boolean =>
  status !== 'FAILED' && statusIndex(status) >= RENDERED_AT;

/** What a story shows of its own making: its status, its segment, and whether anything finished was ever made of it. */
export interface MadeFacts {
  status: ProjectStatus;
  failedFromStatus: ProjectStatus | null;
  /** Its STORY segment is RENDERED in the running order. */
  rendered: boolean;
  /** It has a finished narration or a finished render (finishedWork), wherever its project stands now. */
  work: boolean;
}

/**
 * Whether a story is made: its narration is finished, or anything after it. The status counts because a story's segment
 * is marked only in PRODUCING: story 1, made first (SW-040), has none while the running order is written and judged. The
 * finished work counts because a story being made again (rewound, narrated again) stands earlier than what it has.
 */
export function madeFrom(f: MadeFacts): boolean {
  const at = f.status === 'FAILED' ? f.failedFromStatus : f.status;
  return f.rendered || f.work || (at !== null && statusIndex(at) >= MADE_FROM);
}

/** Whether a candidate's story is made already, on the snapshot (false: it has no story in the episode). */
export function alreadyMade(snap: Pick<EpisodeSnapshot, 'members'>, c: Pick<CandidateSnap, 'projectId'>): boolean {
  const m = snap.members.find((x) => !x.archived && x.projectId === c.projectId);
  if (!m) return false;
  return madeFrom({ status: m.status, failedFromStatus: m.failedFromStatus, rendered: m.segmentStatus === 'RENDERED', work: !!m.made });
}

/** The projects of `ids` with a finished narration (whole and approved) or a finished render of the whole story. */
export async function finishedWork(db: Database | Prisma.TransactionClient, ids: readonly string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const projectId = { in: [...ids] };
  const voiced = await db.voiceAssembly.findMany({
    where: { projectId, status: 'APPROVED', complete: true },
    select: { projectId: true },
    distinct: ['projectId'],
  });
  const rendered = await db.animationRender.findMany({
    where: { projectId, status: 'SUCCEEDED', assetId: { not: null }, storyboard: WHOLE_BOARD },
    select: { projectId: true },
    distinct: ['projectId'],
  });
  return new Set([...voiced, ...rendered].map((x) => x.projectId));
}

/**
 * Whether a story is made, read now: what a transaction that would take a story out asks again before it writes, so a
 * story finished since the decision (or since the owner's page was drawn) is never taken out.
 */
export async function madeNow(tx: Database | Prisma.TransactionClient, projectId: string): Promise<boolean> {
  const p = await tx.project.findUnique({ where: { id: projectId }, select: { status: true, failedFromStatus: true } });
  if (!p) return false;
  const rendered = (await tx.episodeSegment.count({ where: { storyProjectId: projectId, status: 'RENDERED' } })) > 0;
  const work = (await finishedWork(tx, [projectId])).has(projectId);
  return madeFrom({ status: p.status, failedFromStatus: p.failedFromStatus, rendered, work });
}

/** An AUTOPILOT_ACTION event's data has `key` equal to `value`. */
const says = (key: string, value: string | boolean) => ({ data: { path: [key], equals: value } });

/** The Judge's advice on a finished render (renderAdvice). */
export interface RenderAdvice {
  eventId: string;
  judgementId: string;
  verdict: string;
  summary: string;
}

/**
 * The Judge's advice on a finished render that nobody decided (L0-EP): the newest AUTOPILOT_ACTION ADVISED at the
 * ANIMATION gate on the project whose judgement is about this render (null: none). Recorded only where the Judge does
 * not decide (the channel at L0, or the autopilot off), so the render is its owner's to keep. `action` ESCALATED reads
 * the Autopilot's own escalation of the render instead (keepableEvent).
 */
export async function renderAdvice(ctx: { db: Database }, projectId: string, renderId: string, action: 'ADVISED' | 'ESCALATED' = 'ADVISED'): Promise<RenderAdvice | null> {
  const advised = await ctx.db.projectEvent.findMany({
    where: { projectId, type: EVENT.AUTOPILOT_ACTION, AND: [says('action', action), says('gate', 'ANIMATION')] },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, data: true },
    take: 20,
  });
  for (const ev of advised) {
    const judgementId = (ev.data as { judgementId?: unknown } | null)?.judgementId;
    if (typeof judgementId !== 'string') continue;
    const j = await ctx.db.judgement.findFirst({
      where: { id: judgementId, projectId, gate: 'ANIMATION', artifactId: renderId },
      select: { id: true, verdict: true, summary: true },
    });
    if (j) return { eventId: ev.id, judgementId: j.id, verdict: j.verdict, summary: j.summary };
  }
  return null;
}

/**
 * The Autopilot's event the owner can keep a story's newest finished render from (null: none), which their hold is
 * keyed by: its escalation of that render when one stands, else the Judge's advice on it, else (KI-984) its escalation
 * of that render when what stands is that a later render failed. None once the Judge passed
 * the render and its Autopilot gave it to the episode, nor for a render nobody looked at.
 *
 * It is the one reading of it: the snapshot carries it (MemberSnap.keepable), a hold is set only on it and cleared only
 * once it is another. So whatever is written after it (the storyboard's gate opened and closed again, a later render
 * that failed) neither hides the render nor sets and clears its hold in turn, and an earlier render never comes back.
 */
export async function keepableEvent(
  db: Database,
  projectId: string,
  escalated: Pick<AutopilotEscalationSnap, 'eventId' | 'code' | 'gate' | 'judgementId'> | null,
): Promise<string | null> {
  const render = await db.animationRender.findFirst({
    where: { projectId, status: 'SUCCEEDED', assetId: { not: null }, storyboard: APPROVED_WHOLE_BOARD },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true },
  });
  if (!render) return null;
  const about = (ids: string[]) =>
    db.judgement.count({ where: { id: { in: ids }, projectId, gate: 'ANIMATION', artifactId: render.id } });
  const stood = escalated?.gate === 'ANIMATION' ? escalated.judgementId : null;
  if (escalated && stood && (await about([stood]))) return escalated.eventId;
  const given = await db.projectEvent.findMany({
    where: { projectId, type: EVENT.AUTOPILOT_ACTION, AND: [says('action', 'APPROVED'), says('segment', true)] },
    select: { data: true },
  });
  const passed = given
    .map((e) => (e.data as { judgementId?: unknown } | null)?.judgementId)
    .filter((id): id is string => typeof id === 'string');
  if (passed.length && (await about(passed))) return null;
  const advice = await renderAdvice({ db }, projectId, render.id);
  if (advice || escalated?.code !== 'render-failed') return advice?.eventId ?? null;
  return (await renderAdvice({ db }, projectId, render.id, 'ESCALATED'))?.eventId ?? null;
}

/** Whether a render ended without a video: it failed, or the job making it failed or was cancelled before it began. */
export const endedWithout = (r: { status: string; job: { status: string } | null }): boolean =>
  r.status === 'FAILED' || (r.status !== 'SUCCEEDED' && (r.job?.status === 'FAILED' || r.job?.status === 'CANCELLED'));

/**
 * KI-984: what a hold on a story's finished render needs beside the render itself: when the story was last asked to be
 * rendered and whether that came to nothing, and the drawings the finished one was made without, as the owner reads
 * them (PHONE-5; null: none). Its two lists are picked out of the report by the database: the report is a film's.
 */
export async function renderFacts(db: Database, projectId: string): Promise<{ last: { at: Date; failed: boolean } | null; missing: string | null }> {
  const last = await db.animationRender.findFirst({
    // KI-927: of the whole story's storyboard: a preview's render is not the one the owner asked for.
    where: { projectId, storyboard: WHOLE_BOARD },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { createdAt: true, status: true, job: { select: { status: true } } },
  });
  const done = await db.animationRender.findFirst({
    where: { projectId, status: 'SUCCEEDED', assetId: { not: null }, storyboard: APPROVED_WHOLE_BOARD },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true },
  });
  return { last: last && { at: last.createdAt, failed: endedWithout(last) }, missing: done ? await missingOf(db, done.id) : null };
}

/** The scenes of a finished render, by which its owner's "at 3:12" is told to the render again (KI-984, PAGES-4). */
export async function scenesOf(db: Database, renderId: string): Promise<WatchedScene[]> {
  const [row] = await db.$queryRaw<{ list: unknown }[]>`
    SELECT report->'scenes'->'list' AS list FROM animation_renders WHERE id = ${renderId}::uuid`;
  return watchedScenes(row?.list);
}

/** The drawings a finished render was made without, in a sentence (null: none, or its report does not say). */
async function missingOf(db: Database, renderId: string): Promise<string | null> {
  const [row] = await db.$queryRaw<{ missingCast: unknown; checks: unknown; castPlan: unknown }[]>`
    SELECT report->'missingCast' AS "missingCast", report->'checks' AS checks, jsonb_build_object('characters', report->'castPlan'->'characters') AS "castPlan"
      FROM animation_renders WHERE id = ${renderId}::uuid`;
  const missing = missingDrawings(row);
  return missing && missingSentence(missing);
}
