import { createHash } from 'node:crypto';
import { EpisodeCutManifest, type EpisodeCutStatus, type EpisodeSegmentRole, type EpisodeSegmentStatus, type EpisodeStatus, type JobStatus, type JobType } from '@docengine/core';
import type { Database, Job, Tx } from '@docengine/database';
import { EPISODE_BUDGET_GRANTED } from '../budget.ts';
import { lockEpisode, type Applied, type Decision, type DirectorCtx, type EpisodeSnapshot, type Handler, type HoldSpec, type ResumeSnap } from '../director-ctx.ts';
import { EPISODE_FIX_ROUTED, GATE2_REJECTED, Gate2RejectedData, MAKES_AGAIN, ROUTE_WORDS, fixesFromOwner, nextRoute, planRoutes, requestRoute, routedFix, startFix, type FixSource, type RoutedFix } from '../fix-routes.ts';
import { cannotStartHold, resumedFor } from './common.ts';

/**
 * ASSEMBLING (docs/design/ANTHOLOGY_EPISODES.md §8): the cut of the episode as its segments stand. The manifest is the
 * running order's segments in playback order (each RENDERED, with its asset and input hash), and the re-encodes a fix
 * asked for (ASSEMBLY); its hash (cutManifestHash, §8.6) keys the cut. The episode's newest cut with that hash is
 * used while it is READY (→ QA) or ASSEMBLING (its job runs; a cut ASSEMBLING with no live job gets a new job that
 * names it, KI-134, at most MAX_ASSEMBLE_JOBS); a FAILED one holds the episode (job-failed) and is never assembled
 * again by itself. Otherwise cut v(N+1) is made with its EPISODE_ASSEMBLE job in one transaction. A segment that is not
 * RENDERED sends the episode back to PRODUCING. The shared loader (loadFinish) and the fix step (fixDecision) serve QA,
 * AWAITING_APPROVAL and APPROVED too.
 */

/** The assembler version the manifest hash is made with: @docengine/episode-media's EPISODE_ASSEMBLER_VERSION. */
export const ASSEMBLER_VERSION = 'episode-assemble.1';
/** Assembly jobs one cut is given before the owner is told (its first and two takeovers, KI-134). */
export const MAX_ASSEMBLE_JOBS = 3;

/**
 * A cut's manifest hash: sha256 of the assembler version, each segment's key, asset and input hash in playback order,
 * and the segments re-encoded (sorted, when any). The same value as @docengine/episode-media's cutManifestHash (the
 * judge package does not depend on episode-media; assembly.int.test.ts checks the two agree).
 */
export function manifestHashOf(m: { assemblerVersion: string; segments: readonly { key: string; assetId: string; inputHash: string }[]; reencode?: readonly string[] }): string {
  const value = { assemblerVersion: m.assemblerVersion, ...(m.reencode?.length ? { reencode: [...new Set(m.reencode)].sort() } : {}), segments: m.segments.map((s) => [s.key, s.assetId, s.inputHash]) };
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// ── The shared state ─────────────────────────────────────────────────────────

export interface SegmentState {
  key: string;
  role: EpisodeSegmentRole;
  position: number;
  status: EpisodeSegmentStatus;
  assetId: string | null;
  inputHash: string | null;
  storyProjectId: string | null;
}

export interface CutState {
  id: string;
  version: number;
  orderVersion: number;
  status: EpisodeCutStatus;
  manifestHash: string;
  manifestSegments: { key: string; assetId: string; inputHash: string }[];
  reencode: string[];
  assembleJobId: string | null;
  qaReportId: string | null;
  finalJudgementId: string | null;
  rejectedBy: string | null;
  /** Who sent it back, by the events (CountedCut): the owner at Gate 2, or the Director for QA or the Judge. */
  rejectedSource: FixSource | null;
  rejectionReason: string | null;
  rejectionTarget: string[];
  durationMs: number | null;
}

export interface FrameJobState {
  id: string;
  type: JobType;
  status: JobStatus;
  error: string | null;
  cutId: string | null;
  createdAt: Date;
}

/** What the steps after production decide on, beyond the snapshot. */
export interface FinishState {
  /** The running order in force, by position. */
  segments: SegmentState[];
  /** The episode's cuts, oldest first. */
  cuts: CutState[];
  /** The frame project's EPISODE_ASSEMBLE, EPISODE_QA and EPISODE_FRAME_RENDER jobs, oldest first. */
  jobs: FrameJobState[];
  /** The newest cut's started fix, when it is REJECTED (null: none started, or it is not rejected). */
  fix: RoutedFix | null;
  /** The owner's rejection of the newest cut at Gate 2 (null: none). */
  gate2: Gate2RejectedData | null;
  /** The grants booked on the frame project, oldest first: each with the hold whose answer it was (null: no hold's). */
  grants: GrantSeen[];
}

/** A grant as the Director reads it back: to whom, how much, when, and the hold it answered (a budget hold's "go on"). */
export interface GrantSeen {
  projectId: string;
  usd: number;
  holdKey: string | null;
  createdAt: Date;
}

/**
 * The owner's answer to a budget hold whose "go on" grants (key `key`), while it is not spent: one answer, one grant.
 * Null: the hold was never answered, or a grant was booked for it since the newest answer (the next shortfall asks again).
 */
export function grantAnswer(snap: Pick<EpisodeSnapshot, 'resumes'>, s: Pick<FinishState, 'grants'>, key: string): ResumeSnap | null {
  const answer = resumedFor(snap, key);
  if (!answer) return null;
  return s.grants.some((g) => g.holdKey === key && g.createdAt >= answer.createdAt) ? null : answer;
}

const ACTIVE: JobStatus[] = ['QUEUED', 'RUNNING'];

export async function loadFinish(db: Database, snap: EpisodeSnapshot): Promise<FinishState> {
  const { id: episodeId, orderVersion, frameProjectId } = snap.episode;
  const segments = await db.episodeSegment.findMany({ where: { episodeId, orderVersion }, orderBy: { position: 'asc' }, select: { segmentKey: true, role: true, position: true, status: true, assetId: true, inputHash: true, storyProjectId: true } });
  const rows = await db.episodeCut.findMany({ where: { episodeId }, orderBy: { version: 'asc' } });
  // Who sent each rejected cut back, by the events: Gate 2's rejection is the owner's, else the fix's source.
  const sent = await db.projectEvent.findMany({ where: { projectId: frameProjectId, type: { in: [GATE2_REJECTED, EPISODE_FIX_ROUTED] } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { type: true, data: true } });
  const sourceOf = new Map<string, FixSource>();
  for (const e of sent) {
    const d = (e.data ?? {}) as { cutId?: unknown; source?: unknown };
    if (typeof d.cutId !== 'string' || sourceOf.get(d.cutId) === 'owner') continue;
    if (e.type === GATE2_REJECTED) sourceOf.set(d.cutId, 'owner');
    else if (d.source === 'owner' || d.source === 'qa' || d.source === 'judge') sourceOf.set(d.cutId, d.source);
  }
  const jobs = await db.job.findMany({ where: { projectId: frameProjectId, type: { in: ['EPISODE_ASSEMBLE', 'EPISODE_QA', 'EPISODE_FRAME_RENDER'] } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, type: true, status: true, error: true, input: true, createdAt: true } });
  const cuts: CutState[] = rows.map((c) => {
    const m = EpisodeCutManifest.safeParse(c.manifest);
    return {
      id: c.id,
      version: c.version,
      orderVersion: c.orderVersion,
      status: c.status,
      manifestHash: c.manifestHash,
      manifestSegments: m.success ? m.data.segments.map((s) => ({ key: s.key, assetId: s.assetId, inputHash: s.inputHash })) : [],
      reencode: m.success ? (m.data.reencode ?? []) : [],
      assembleJobId: c.assembleJobId,
      qaReportId: c.qaReportId,
      finalJudgementId: c.finalJudgementId,
      rejectedBy: c.rejectedBy,
      rejectedSource: c.status === 'REJECTED' ? (sourceOf.get(c.id) ?? null) : null,
      rejectionReason: c.rejectionReason,
      rejectionTarget: c.rejectionTarget,
      durationMs: c.durationMs,
    };
  });
  const newest = cuts.at(-1);
  const fix = newest?.status === 'REJECTED' ? await routedFix(db, frameProjectId, newest.id) : null;
  let gate2: Gate2RejectedData | null = null;
  if (newest?.status === 'REJECTED') {
    const ev = await db.projectEvent.findFirst({ where: { projectId: frameProjectId, type: GATE2_REJECTED, data: { path: ['cutId'], equals: newest.id } }, orderBy: { createdAt: 'desc' }, select: { data: true } });
    gate2 = Gate2RejectedData.safeParse(ev?.data).data ?? null;
  }
  const granted = await db.projectEvent.findMany({ where: { projectId: frameProjectId, type: EPISODE_BUDGET_GRANTED }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { data: true, createdAt: true } });
  return {
    grants: granted.map((g) => {
      const d = (g.data ?? {}) as { projectId?: unknown; usd?: unknown; holdKey?: unknown };
      return { projectId: typeof d.projectId === 'string' ? d.projectId : '', usd: typeof d.usd === 'number' ? d.usd : 0, holdKey: typeof d.holdKey === 'string' ? d.holdKey : null, createdAt: g.createdAt };
    }),
    segments: segments.map((s) => ({ key: s.segmentKey, role: s.role, position: s.position, status: s.status, assetId: s.assetId, inputHash: s.inputHash, storyProjectId: s.storyProjectId })),
    cuts,
    jobs: jobs.map((j) => ({ id: j.id, type: j.type, status: j.status, error: j.error, cutId: typeof (j.input as { cutId?: unknown } | null)?.cutId === 'string' ? (j.input as { cutId: string }).cutId : null, createdAt: j.createdAt })),
    fix,
    gate2,
  };
}

export const newestCut = (s: Pick<FinishState, 'cuts'>): CutState | null => s.cuts.at(-1) ?? null;
export const jobsOf = (s: Pick<FinishState, 'jobs'>, type: JobType, cutId?: string) => s.jobs.filter((j) => j.type === type && (cutId === undefined || j.cutId === cutId));
export const liveJob = (s: Pick<FinishState, 'jobs'>, type: JobType, cutId?: string) => jobsOf(s, type, cutId).find((j) => ACTIVE.includes(j.status)) ?? null;

export interface Manifest {
  segments: { key: string; role: EpisodeSegmentRole; assetId: string; inputHash: string }[];
  reencode: string[];
  hash: string;
}

/** A segment's state in the owner's words (a reason the dashboard shows). */
const SEGMENT_WORDS: Readonly<Record<EpisodeSegmentStatus, string>> = { PLANNED: 'not made yet', RENDERED: 'made without its file', FAILED: 'failed', SUPERSEDED: 'replaced' };

/**
 * The manifest of the segments as they stand (null with why: a segment is not RENDERED or has no asset). The re-encodes
 * are carried from the cut that made them, the newest: its own (made by an earlier fix, or carried into it), and, while
 * it is REJECTED, those its fix asks for (an ASSEMBLY route; one that names no segment re-encodes them all), each for
 * a segment that is still the same (asset and hash) as in that cut. So the cut a fix made keeps its hash once it
 * exists (v2 READY with INTRO re-encoded stands for the segments as they are), and a segment made again since is not
 * re-encoded (its new file is normalised as any other).
 */
export function manifestOf(s: Pick<FinishState, 'segments' | 'cuts' | 'fix'>): Manifest | { missing: string } {
  if (!s.segments.length) return { missing: 'the running order has no segment' };
  const notDone = s.segments.find((x) => x.status !== 'RENDERED' || !x.assetId || !x.inputHash);
  if (notDone) return { missing: `segment ${notDone.key} is ${SEGMENT_WORDS[notDone.status]}` };
  const segments = s.segments.map((x) => ({ key: x.key, role: x.role, assetId: x.assetId!, inputHash: x.inputHash! }));
  const newest = s.cuts.at(-1) ?? null;
  const reencode = new Set<string>();
  if (newest) {
    for (const k of newest.reencode) reencode.add(k);
    if (newest.status === 'REJECTED') {
      const asked = (s.fix && s.fix.data.cutId === newest.id ? s.fix.data.routes : []).filter((r) => r.kind === 'ASSEMBLY');
      for (const r of asked) for (const k of r.segments.length ? r.segments : segments.map((x) => x.key)) reencode.add(k);
    }
    for (const k of [...reencode]) {
      const before = newest.manifestSegments.find((x) => x.key === k);
      const now = segments.find((x) => x.key === k);
      if (!now || (before && (before.assetId !== now.assetId || before.inputHash !== now.inputHash))) reencode.delete(k);
    }
  }
  const sorted = [...reencode].sort();
  return { segments, reencode: sorted, hash: manifestHashOf({ assemblerVersion: ASSEMBLER_VERSION, segments, reencode: sorted }) };
}

// ── A cut sent back: its fix (shared by QA, AWAITING_APPROVAL and APPROVED) ──

export type FixAction = { type: 'start-fix'; cutId: string } | { type: 'request-fix'; cutId: string; route: number };

const who = (fix: RoutedFix) => (fix.data.source === 'owner' ? fix.data.by : fix.data.source === 'qa' ? 'QA' : 'the Judge');

/**
 * The newest cut is REJECTED: its fix is started (the owner's rejection: the Director commits the routes), each route
 * asked for (nextRoute: the frame's picture fix once the stories are made again; a request that failed is asked for
 * again once, then the owner is told), then the episode goes back to production (a route that makes a segment again)
 * or to assembly (ASSEMBLY, PACKAGE, or the frame's picture fix, whose render assembly waits for). Null: the newest cut
 * is not rejected, or (in ASSEMBLING) its fix is asked for as far as it can be and the next cut can be made.
 */
export function fixDecision(snap: EpisodeSnapshot, s: FinishState, here: EpisodeStatus): Decision<FixAction> | null {
  const cut = newestCut(s);
  if (!cut || cut.status !== 'REJECTED') return null;
  if (!s.fix) return { kind: 'act', action: { type: 'start-fix', cutId: cut.id }, why: `cut v${cut.version} was sent back: start its fix` };
  const next = nextRoute(s.fix, s.segments);
  if (next) {
    const route = s.fix.data.routes[next.index]!;
    const failed = s.fix.failed[next.index]!;
    const what = `${route.segments.length && route.kind !== 'ASSEMBLY' ? `${route.segments.join(', ')}: ` : ''}${ROUTE_WORDS[route.kind]}`;
    if (next.held) {
      const hold: HoldSpec = {
        kind: 'job-failed',
        code: 'job-failed',
        key: `fix-failed:${cut.id}:${next.index}:${failed.count}`,
        message: `Cut v${cut.version}'s fix could not be made (${what}): it failed ${failed.count} times${failed.lastError ? `, the last: ${failed.lastError.slice(0, 400)}` : ''}`,
        choices: [{ action: 'CONTINUE', label: 'Try it once more' }],
        numbers: { failures: failed.count },
      };
      if (!resumedFor(snap, hold.key)) return { kind: 'hold', hold };
    }
    return { kind: 'act', action: { type: 'request-fix', cutId: cut.id, route: next.index }, why: `cut v${cut.version}'s fix: ${what}${failed.count ? ` (asked again after ${failed.count} failure${failed.count > 1 ? 's' : ''})` : ''}` };
  }
  const makesAgain = s.fix.data.routes.some((r) => MAKES_AGAIN.has(r.kind));
  const to: EpisodeStatus = makesAgain ? 'PRODUCING' : 'ASSEMBLING';
  if (here === 'ASSEMBLING' || here === to) return null;
  const words = s.fix.data.routes.map((r) => `${r.segments.length && r.kind !== 'ASSEMBLY' ? `${r.segments.join(', ')} ` : ''}${ROUTE_WORDS[r.kind]}`).join('; ');
  return { kind: 'status', to, reason: `Cut v${cut.version} was sent back by ${who(s.fix)}: ${words}. The episode goes back to ${makesAgain ? 'production' : 'assembly'} for a new cut` };
}

export async function applyFix(ctx: DirectorCtx, snap: EpisodeSnapshot, s: FinishState, action: FixAction): Promise<Applied> {
  const cut = newestCut(s);
  if (!cut || cut.id !== action.cutId) return { wait: 'the cut moved on' };
  if (action.type === 'request-fix') return s.fix ? requestRoute(ctx, snap, s.fix, action.route, lockEpisode) : { wait: 'its fix is not started' };
  // A rejection without a started fix: the owner's at Gate 2 (GATE2_REJECTED), else what the cut records.
  const items = s.gate2 ? fixesFromOwner({ target: s.gate2.target, kind: s.gate2.kind, reason: s.gate2.reason }) : fixesFromOwner({ target: cut.rejectionTarget, reason: cut.rejectionReason ?? 'Sent back' });
  const plan = planRoutes(items, s.segments);
  if (!plan.routes.length) {
    const hold: HoldSpec = { kind: 'final', code: 'cannot-send-back', key: `fix-unroutable:${cut.id}`, message: `Cut v${cut.version} was rejected, but nothing it targets (${cut.rejectionTarget.join(', ') || 'nothing'}) is in the running order: there is no fix to make`, choices: [{ action: 'CONTINUE', label: 'Go on: I have dealt with it' }] };
    return resumedFor(snap, hold.key) ? { wait: 'the owner dealt with the rejection' } : { hold };
  }
  // The Director's own rejections start their fix in the same transaction: a rejected cut without one is the owner's.
  return startFix(ctx, { cutId: cut.id, plan, source: 'owner', by: s.gate2?.by ?? cut.rejectedBy ?? 'owner', lockEpisode });
}

// ── What PRODUCING owes a sent-back cut (A5b2's PRODUCING calls these first, every look) ──

/** A fix's segment with nothing in progress for this many looks is the owner's (a look a sweep, 60 s apart: 30 minutes). */
export const FIX_STALL_LOOKS = 30;
export const FIX_STALL_MS = FIX_STALL_LOOKS * 60_000;

/** A segment of the newest cut's fix that is not made again yet: whether anything runs for it, and when anything last moved. */
export interface FixProgress {
  key: string;
  live: boolean;
  lastAt: Date;
}

export interface ProducingFix extends FinishState {
  progress: FixProgress[];
}

/**
 * The fix's segments not RENDERED, each with what runs on its project (the story's, or the frame's for a connective
 * part): a live job or render, and the newest change to the project, its jobs, its renders or the segment.
 */
async function fixProgress(db: Database, snap: EpisodeSnapshot, s: FinishState): Promise<FixProgress[]> {
  if (!s.fix) return [];
  const keys = new Set(s.fix.data.routes.flatMap((r) => (r.kind === 'ASSEMBLY' || r.kind === 'PACKAGE' ? [] : r.segments)));
  const out: FixProgress[] = [];
  for (const seg of s.segments) {
    if (!keys.has(seg.key) || seg.status === 'RENDERED') continue;
    const projectId = seg.storyProjectId ?? snap.episode.frameProjectId;
    const [liveJob, liveRender, job, render, project, row] = await Promise.all([
      db.job.findFirst({ where: { projectId, status: { in: ACTIVE } }, select: { id: true } }),
      db.animationRender.findFirst({ where: { projectId, status: { in: ['QUEUED', 'RUNNING'] } }, select: { id: true } }),
      db.job.findFirst({ where: { projectId }, orderBy: { updatedAt: 'desc' }, select: { updatedAt: true } }),
      db.animationRender.findFirst({ where: { projectId }, orderBy: { updatedAt: 'desc' }, select: { updatedAt: true } }),
      db.project.findUnique({ where: { id: projectId }, select: { updatedAt: true } }),
      db.episodeSegment.findFirst({ where: { episodeId: snap.episode.id, orderVersion: snap.episode.orderVersion, segmentKey: seg.key }, select: { updatedAt: true } }),
    ]);
    const times = [s.fix.at, job?.updatedAt, render?.updatedAt, project?.updatedAt, row?.updatedAt].filter((t): t is Date => !!t).map((t) => t.getTime());
    out.push({ key: seg.key, live: !!liveJob || !!liveRender, lastAt: new Date(Math.max(...times)) });
  }
  return out;
}

/** loadFinish, with the progress of the fix's segments (PRODUCING's load on a sent-back cut). */
export async function loadProducingFix(db: Database, snap: EpisodeSnapshot): Promise<ProducingFix> {
  const s = await loadFinish(db, snap);
  return { ...s, progress: await fixProgress(db, snap, s) };
}

/**
 * A fix's segment that is not made again and has had nothing in progress for FIX_STALL_MS (no job or render on its
 * project, nothing changed there, since the fix started or the owner's last answer): the owner is told, rather than
 * the episode waiting in production unseen.
 */
export function fixStallHold(snap: EpisodeSnapshot, s: ProducingFix): HoldSpec | null {
  const cut = newestCut(s);
  if (!cut || cut.status !== 'REJECTED' || !s.fix) return null;
  for (const p of s.progress) {
    if (p.live) continue;
    const key = `fix-stall:${cut.id}:${p.key}`;
    const since = Math.max(p.lastAt.getTime(), s.fix.at.getTime(), resumedFor(snap, key)?.createdAt.getTime() ?? 0);
    const minutes = Math.floor((snap.now.getTime() - since) / 60_000);
    if (snap.now.getTime() - since < FIX_STALL_MS) continue;
    return {
      kind: 'job-failed',
      code: 'stuck',
      key,
      message: `${p.key}, sent back with cut v${cut.version}, is not being made again: nothing has run or changed for it for ${minutes} minutes. It may be waiting for you on its project; once it is moving again, go on`,
      choices: [{ action: 'CONTINUE', label: 'Go on: it is moving again' }],
      numbers: { minutes },
    };
  }
  return null;
}

/**
 * What PRODUCING decides first on a sent-back cut: the fix's routes still to ask for (fixDecision: the frame's
 * picture fix once the stories are made again; a failed request asked again once, then held), then a stall. Null:
 * production goes on as its own. Its actions are applied with applyFix.
 */
export function producingFixDecision(snap: EpisodeSnapshot, s: ProducingFix): Decision<FixAction> | null {
  const fix = fixDecision(snap, s, 'PRODUCING');
  if (fix) return fix;
  const stall = fixStallHold(snap, s);
  return stall ? { kind: 'hold', hold: stall } : null;
}

// ── ASSEMBLING ───────────────────────────────────────────────────────────────

export type AssembleAction = FixAction | { type: 'cut'; after: number; manifest: Manifest } | { type: 'job'; cutId: string };

/** A cut that could not be assembled (FAILED, or given MAX_ASSEMBLE_JOBS jobs that did not finish it): the owner's. */
export function cutFailedHold(cut: Pick<CutState, 'id' | 'version'>, why: string): HoldSpec {
  return { kind: 'job-failed', code: 'job-failed', key: `cut-failed:${cut.id}`, message: `Cut v${cut.version} of the episode could not be assembled (${why.slice(0, 400)}): a failed cut is never assembled again by itself`, choices: [{ action: 'CONTINUE', label: 'Assemble the episode again (a new cut)' }] };
}

export function decideAssembling(snap: EpisodeSnapshot, s: FinishState): Decision<AssembleAction> {
  const fix = fixDecision(snap, s, 'ASSEMBLING');
  if (fix) return fix;
  if (liveJob(s, 'EPISODE_FRAME_RENDER')) return { kind: 'wait', why: "the presenter's parts are being rendered: the cut is made once they are" };
  const cut = newestCut(s);
  // Never a new cut while an assembly runs: its cut is waited for (the frame project runs one EPISODE_ASSEMBLE at a time).
  const assembling = liveJob(s, 'EPISODE_ASSEMBLE');
  if (assembling) {
    const of = s.cuts.find((c) => c.id === assembling.cutId);
    return { kind: 'wait', why: of ? `cut v${of.version} is being assembled` : 'an assembly of the episode runs: the next cut is made once it ends' };
  }
  const m = manifestOf(s);
  if ('missing' in m) return { kind: 'status', to: 'PRODUCING', reason: `The episode cannot be assembled yet: ${m.missing}. It goes back to production until every segment is rendered` };
  const after = cut?.version ?? 0;
  const make = (why: string): Decision<AssembleAction> => ({ kind: 'act', action: { type: 'cut', after, manifest: m }, why });
  if (!cut || cut.manifestHash !== m.hash) return make(`cut v${after + 1} of the segments as they stand`);
  if (cut.status === 'READY') return { kind: 'status', to: 'QA', reason: `Cut v${cut.version} is assembled${cut.durationMs ? ` (${Math.round(cut.durationMs / 60000)} min)` : ''}: QA reviews it` };
  if (cut.status === 'ASSEMBLING') {
    const jobs = jobsOf(s, 'EPISODE_ASSEMBLE', cut.id);
    if (jobs.length >= MAX_ASSEMBLE_JOBS) {
      const hold = cutFailedHold(cut, `${jobs.length} assembly jobs did not finish it${jobs.at(-1)?.error ? `; the last: ${jobs.at(-1)!.error}` : ': the last one stopped without saying why'}`);
      return resumedFor(snap, hold.key) ? make(`a new cut after cut v${cut.version}, as the owner chose`) : { kind: 'hold', hold };
    }
    return { kind: 'act', action: { type: 'job', cutId: cut.id }, why: `cut v${cut.version} has no assembly running: a new job takes it over (KI-134)` };
  }
  if (cut.status === 'FAILED') {
    const hold = cutFailedHold(cut, jobsOf(s, 'EPISODE_ASSEMBLE', cut.id).at(-1)?.error ?? 'its assembly failed');
    return resumedFor(snap, hold.key) ? make(`a new cut after failed cut v${cut.version}, as the owner chose`) : { kind: 'hold', hold };
  }
  // REJECTED (its fix asked for) or APPROVED: the same segments make a new cut (its master is reused, nothing encoded).
  return make(`cut v${after + 1}: cut v${cut.version} is ${cut.status.toLowerCase()}`);
}

class Refused extends Error {}

export async function applyAssembling(ctx: DirectorCtx, snap: EpisodeSnapshot, action: AssembleAction, s: FinishState): Promise<Applied> {
  if (action.type === 'start-fix' || action.type === 'request-fix') return applyFix(ctx, snap, s, action);
  const frameProjectId = snap.episode.frameProjectId;
  if (action.type === 'job') {
    const ensured = await ctx.ensureJob({ projectId: frameProjectId, type: 'EPISODE_ASSEMBLE', input: { episodeId: ctx.episodeId, cutId: action.cutId }, key: { cutId: action.cutId } });
    if ('refused' in ensured) return { hold: cannotStartHold(ensured.refused, "the episode's assembly") };
    return ensured.created ? 'did' : { wait: 'its assembly job runs' };
  }
  let queued: Job | null = null;
  try {
    const made = await ctx.db.$transaction(async (tx: Tx) => {
      const e = await lockEpisode(tx, ctx.episodeId);
      if (!e || e.status !== 'ASSEMBLING' || e.orderVersion !== snap.episode.orderVersion || e.holdReason !== null) return null;
      const newest = await tx.episodeCut.findFirst({ where: { episodeId: ctx.episodeId }, orderBy: { version: 'desc' }, select: { version: true } });
      if ((newest?.version ?? 0) !== action.after) return null;
      const { segments, reencode, hash } = action.manifest;
      const cut = await tx.episodeCut.create({
        data: { episodeId: ctx.episodeId, version: action.after + 1, orderVersion: snap.episode.orderVersion, status: 'ASSEMBLING', manifest: { assemblerVersion: ASSEMBLER_VERSION, segments, ...(reencode.length ? { reencode } : {}) }, manifestHash: hash },
      });
      const ensured = await ctx.ensureJob({ projectId: frameProjectId, type: 'EPISODE_ASSEMBLE', input: { episodeId: ctx.episodeId, cutId: cut.id }, key: { cutId: cut.id } }, tx);
      if ('refused' in ensured) throw new Refused(ensured.refused);
      if (ensured.created) queued = ensured.job as Job;
      return cut;
    });
    if (!made) return { wait: 'the episode moved on before its cut was made' };
    ctx.logger.info({ episodeId: ctx.episodeId, cutId: made.id, version: made.version, reencode: action.manifest.reencode }, 'the Director made a cut of the episode');
  } catch (err) {
    if (err instanceof Refused) return { hold: cannotStartHold(err.message, "the episode's assembly") };
    throw err;
  }
  if (queued) await ctx.projects.jobQueued(queued);
  return 'did';
}

export const assembling: Handler<AssembleAction, FinishState> = {
  load: (ctx, snap) => loadFinish(ctx.db, snap),
  decide: decideAssembling,
  apply: (ctx, snap, action, extra) => applyAssembling(ctx, snap, action, extra),
};
