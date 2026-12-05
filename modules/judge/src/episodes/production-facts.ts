import { DECISION_KEYS, EPISODE_STORY_REOPENED, RUNTIME_ACTIONS, RUNTIME_CHECK_STAGES, RuntimeCheck, statusIndex, type AutonomyLevel, type EpisodeSegmentRole, type EpisodeSegmentStatus, type RunningOrder, type RuntimeAction, type RuntimeCheckStage } from '@docengine/core';
import type { Database, Prisma, Tx } from '@docengine/database';
import { DIRECTOR_ACTOR, type CandidateSnap, type EpisodeSnapshot, type MemberSnap } from './director-ctx.ts';
import { writeLedger } from './ledger.ts';
import type { OrderStory } from './running-order.ts';

/**
 * What the Director's production steps (ORDERING, NARRATING, PRODUCING: A5b2) read beyond the shared snapshot, and the
 * writes they share: a running order version (written whole, the one before it superseded, in one transaction), a
 * runtime check recorded once by its key, a story released from the episode, a standby promoted. Every event here is
 * written on the episode's frame project, as the Director's other events are.
 *
 * Events (their data carries `episodeId`):
 * - EPISODE_ORDER_PROPOSED: a running order version written: {orderVersion, reason, estimateSec, penalty,
 *   orderProblems, forbiddenPairs, search, carried (story segments carried over RENDERED)}.
 * - EPISODE_ORDER_SENT_BACK: a send-back of the order, by code (§5.4) or by the Judge (§5.5): {orderVersion (the
 *   order sent back), by, judgementId, forbiddenPairs, proposal, dropped, reason}. They are the rounds counted against
 *   EPISODE_LOOPS.episodeSendBacks.
 * - EPISODE_ORDER_OVERRIDDEN: the owner went on with an order the Judge did not pass (§5.5): {orderVersion, by,
 *   judgementId, resumeId}.
 * - EPISODE_RUNTIME_CHECKED: a runtime check (§5.2, §5.6), keyed by runtimeCheckKey: the RuntimeCheck's fields plus
 *   {key, standby ('budget' | 'none': a standby the check asked for and could not commission, Q2), wanted (the
 *   action the check computed when the owner chose to go on without it), tighten ({projectId, scriptId,
 *   scriptVersion, sec}: what a TIGHTEN cut)}.
 * - EPISODE_STORY_RELEASED: a story taken out of the episode by the Director (a standby released, a story dropped
 *   for the runtime or by the Judge): {candidateKey, candidateId, projectId, to, why}.
 * - EPISODE_SEGMENT_RENDERED: a story's segment marked RENDERED from its passed render (PRODUCING, §6.5):
 *   {orderVersion, segmentKey, candidateKey, projectId, renderId, assetId, judgementId, durationMs, narrationOffsetMs}.
 */

export const EPISODE_ORDER_PROPOSED = 'EPISODE_ORDER_PROPOSED';
export const EPISODE_ORDER_SENT_BACK = 'EPISODE_ORDER_SENT_BACK';
export const EPISODE_ORDER_OVERRIDDEN = 'EPISODE_ORDER_OVERRIDDEN';
export const EPISODE_RUNTIME_CHECKED = 'EPISODE_RUNTIME_CHECKED';
export const EPISODE_STORY_RELEASED = 'EPISODE_STORY_RELEASED';
export const EPISODE_SEGMENT_RENDERED = 'EPISODE_SEGMENT_RENDERED';

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const cut = (s: string, n = 2000) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// ── What is read ─────────────────────────────────────────────────────────────

/** One segment of a running order version. */
export interface SegmentFact {
  id: string;
  orderVersion: number;
  position: number;
  role: EpisodeSegmentRole;
  segmentKey: string;
  candidateId: string | null;
  storyProjectId: string | null;
  status: EpisodeSegmentStatus;
  assetId: string | null;
  animationRenderId: string | null;
  inputHash: string | null;
  durationMs: number | null;
  narrationOffsetMs: number | null;
}

/** A runtime check as it was recorded. */
export interface RecordedCheck {
  id: string;
  key: string;
  check: RuntimeCheck;
  standby: 'budget' | 'none' | null;
  wanted: RuntimeAction | null;
  tighten: { projectId: string; scriptId: string; scriptVersion: number; sec: number } | null;
  createdAt: Date;
}

/** A send-back of the order (a round). */
export interface SentBackFact {
  orderVersion: number;
  by: 'code' | 'judge';
  judgementId: string | null;
  forbiddenPairs: [string, string][];
  /** The order the Judge sent back, as orderIdentity gives it (null: by code, or recorded before it was kept). */
  judged: string[] | null;
  createdAt: Date;
}

/** A story (a member with a candidate) as the production steps read it. */
export interface StoryFact {
  candidateKey: string;
  candidateId: string;
  projectId: string;
  tone: string;
  preferredHits: number;
  /** The newest approved script (null: none). */
  script: { id: string; version: number; estimatedSec: number | null } | null;
  /** The newest APPROVED, complete narration of that script (null: none). */
  voice: { id: string; totalDurationMs: number } | null;
}

export interface ProductionView {
  level: AutonomyLevel;
  /** The segments of the order in force (episodes.order_version), by position. */
  segments: SegmentFact[];
  /** Every runtime check of the episode, oldest first. */
  checks: RecordedCheck[];
  /** Every send-back of its order, oldest first. */
  sentBacks: SentBackFact[];
  /** Every member with a candidate, by candidate key. */
  stories: Map<string, StoryFact>;
}

const STAGES = new Set<string>(RUNTIME_CHECK_STAGES);
const ACTIONS = new Set<string>(RUNTIME_ACTIONS);

/** A recorded EPISODE_RUNTIME_CHECKED event's data as a RecordedCheck (null: it does not read as one). */
export function readRecordedCheck(ev: { id: string; data: unknown; createdAt: Date }): RecordedCheck | null {
  const d = ev.data as Record<string, unknown> | null;
  if (!d || typeof d.key !== 'string' || !STAGES.has(String(d.stage)) || !ACTIONS.has(String(d.action))) return null;
  const check = RuntimeCheck.safeParse({ stage: d.stage, orderVersion: d.orderVersion, window: d.window, totalSec: d.totalSec, stories: d.stories, frameSec: d.frameSec, action: d.action, target: d.target ?? null });
  if (!check.success) return null;
  const t = d.tighten as RecordedCheck['tighten'] | undefined;
  return {
    id: ev.id,
    key: d.key,
    check: check.data,
    standby: d.standby === 'budget' || d.standby === 'none' ? d.standby : null,
    wanted: ACTIONS.has(String(d.wanted)) ? (d.wanted as RuntimeAction) : null,
    tighten: t && typeof t.projectId === 'string' && typeof t.scriptId === 'string' ? t : null,
    createdAt: ev.createdAt,
  };
}

const pairsOf = (v: unknown): [string, string][] => (Array.isArray(v) ? v.filter((p): p is [string, string] => Array.isArray(p) && p.length === 2 && typeof p[0] === 'string' && typeof p[1] === 'string') : []);

/** What the production steps read of the episode beyond its snapshot. One query at a time. */
export async function loadProductionView(db: Database, snap: EpisodeSnapshot): Promise<ProductionView> {
  const e = snap.episode;
  const channel = await db.channel.findUnique({ where: { id: e.channelId }, select: { autonomyLevel: true } });
  const segments = e.orderVersion > 0 ? await db.episodeSegment.findMany({ where: { episodeId: e.id, orderVersion: e.orderVersion }, orderBy: { position: 'asc' } }) : [];
  const events = await db.projectEvent.findMany({ where: { projectId: e.frameProjectId, type: { in: [EPISODE_RUNTIME_CHECKED, EPISODE_ORDER_SENT_BACK] } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true, type: true, data: true, createdAt: true } });
  const candidates = await db.episodeCandidate.findMany({ where: { episodeId: e.id, projectId: { not: null } }, select: { id: true, candidateKey: true, projectId: true, tone: true, probe: true } });
  const ids = candidates.map((c) => c.projectId!);
  const scripts = ids.length ? await db.script.findMany({ where: { projectId: { in: ids }, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true, projectId: true, version: true, estimatedDurationSec: true } }) : [];
  const newestScript = new Map<string, (typeof scripts)[number]>();
  for (const s of scripts) if (!newestScript.has(s.projectId)) newestScript.set(s.projectId, s);
  const scriptIds = [...newestScript.values()].map((s) => s.id);
  const assemblies = scriptIds.length ? await db.voiceAssembly.findMany({ where: { scriptId: { in: scriptIds }, status: 'APPROVED', complete: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, scriptId: true, totalDurationMs: true } }) : [];
  const stories = new Map<string, StoryFact>();
  for (const c of candidates) {
    const script = newestScript.get(c.projectId!) ?? null;
    const voice = script ? (assemblies.find((a) => a.scriptId === script.id) ?? null) : null;
    const hits = Number((c.probe as { preferredHits?: unknown } | null)?.preferredHits);
    stories.set(c.candidateKey, {
      candidateKey: c.candidateKey,
      candidateId: c.id,
      projectId: c.projectId!,
      tone: c.tone,
      preferredHits: Number.isFinite(hits) && hits > 0 ? Math.floor(hits) : 0,
      script: script ? { id: script.id, version: script.version, estimatedSec: script.estimatedDurationSec } : null,
      voice: voice ? { id: voice.id, totalDurationMs: voice.totalDurationMs } : null,
    });
  }
  return {
    level: channel?.autonomyLevel ?? 'L1',
    segments: segments.map((s) => ({ id: s.id, orderVersion: s.orderVersion, position: s.position, role: s.role, segmentKey: s.segmentKey, candidateId: s.candidateId, storyProjectId: s.storyProjectId, status: s.status, assetId: s.assetId, animationRenderId: s.animationRenderId, inputHash: s.inputHash, durationMs: s.durationMs, narrationOffsetMs: s.narrationOffsetMs })),
    checks: events.flatMap((ev) => {
      if (ev.type !== EPISODE_RUNTIME_CHECKED) return [];
      const r = readRecordedCheck(ev);
      return r ? [r] : [];
    }),
    sentBacks: events.flatMap((ev) => {
      if (ev.type !== EPISODE_ORDER_SENT_BACK) return [];
      const d = ev.data as Record<string, unknown> | null;
      const v = Number(d?.orderVersion);
      if (!d || !Number.isInteger(v)) return [];
      const judged = Array.isArray(d.judgedOrder) && d.judgedOrder.every((k) => typeof k === 'string') ? (d.judgedOrder as string[]) : null;
      return [{ orderVersion: v, by: d.by === 'judge' ? ('judge' as const) : ('code' as const), judgementId: typeof d.judgementId === 'string' ? d.judgementId : null, forbiddenPairs: pairsOf(d.forbiddenPairs), judged, createdAt: ev.createdAt }];
    }),
    stories,
  };
}

// ── Pure readings ────────────────────────────────────────────────────────────

/** The member of a candidate (null: it has no project). */
export const memberOf = (snap: Pick<EpisodeSnapshot, 'members'>, c: Pick<CandidateSnap, 'projectId'>): MemberSnap | null => snap.members.find((m) => m.projectId === c.projectId) ?? null;

/** The episode's standby (§5.2): a STANDBY candidate whose project is not archived (null: none). */
export function standbyOf(snap: Pick<EpisodeSnapshot, 'candidates' | 'members'>): CandidateSnap | null {
  return snap.candidates.find((c) => c.status === 'STANDBY' && c.projectId !== null && !memberOf(snap, c)?.archived) ?? null;
}

/** The COMMISSION `curiosity` score of the member's newest decisive commission (0: none). */
export function curiosityOf(m: MemberSnap | null): number {
  const c = m?.commissions.filter((x) => !x.record.rerun).at(-1) ?? m?.commissions.at(-1);
  const v = c?.record.scores?.curiosity;
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/** A live story as the running order reads it (null: it has no approved script, or its facts are missing). */
export function orderStoryOf(snap: EpisodeSnapshot, view: Pick<ProductionView, 'stories'>, c: CandidateSnap): OrderStory | null {
  const fact = view.stories.get(c.key);
  const m = memberOf(snap, c);
  const sec = fact?.script?.estimatedSec ?? m?.script?.estimatedSec ?? null;
  if (!fact || !m || sec === null) return null;
  return { candidateKey: c.key, curiosity: curiosityOf(m), preferredHits: fact.preferredHits, commissionScore: c.commissionScore ?? 0, subject: c.subject, era: c.era, region: c.region, tone: fact.tone, estimatedSec: sec };
}

/** The candidate keys of the order in force's STORY segments, in playback order. */
export function orderKeys(snap: Pick<EpisodeSnapshot, 'candidates'>, view: Pick<ProductionView, 'segments'>): string[] {
  return view.segments.filter((s) => s.role === 'STORY').map((s) => snap.candidates.find((c) => c.id === s.candidateId)?.key ?? '?');
}

/**
 * What makes two running orders the same order for the Judge (KI-280): the stories in playback order, each with the
 * approved script it is told from (`K2@<script id>`). An order version is a new artifact, but an order with the same
 * identity as one the Judge sent back is the same order: it is never written again, nor shown to the Judge again.
 */
export function orderIdentity(keys: readonly string[], view: Pick<ProductionView, 'stories'>): string[] {
  return keys.map((k) => `${k}@${view.stories.get(k)?.script?.id ?? '?'}`);
}

/** The orders the Judge sent back (orderIdentity, joined), for a lookup. */
export function ordersSentBack(view: Pick<ProductionView, 'sentBacks'>): Set<string> {
  return new Set(view.sentBacks.flatMap((s) => (s.by === 'judge' && s.judged ? [s.judged.join('>')] : [])));
}

/** Whether the order in force tells exactly these stories. */
export function orderTells(snap: Pick<EpisodeSnapshot, 'candidates'>, view: Pick<ProductionView, 'segments'>, keys: readonly string[]): boolean {
  const told = orderKeys(snap, view);
  return told.length === keys.length && keys.every((k) => told.includes(k));
}

/** Every pair to keep apart that a send-back recorded (the running order ignores pairs naming a story not given). */
export function forbiddenPairsOf(view: Pick<ProductionView, 'sentBacks'>): [string, string][] {
  const seen = new Set<string>();
  const out: [string, string][] = [];
  for (const s of view.sentBacks) {
    for (const [a, b] of s.forbiddenPairs) {
      const k = [a, b].sort().join('|');
      if (!seen.has(k)) {
        seen.add(k);
        out.push([a, b]);
      }
    }
  }
  return out;
}

/** The recorded check with `key` (the newest; null: none). */
export const recordedCheck = (view: Pick<ProductionView, 'checks'>, key: string): RecordedCheck | null => view.checks.filter((c) => c.key === key).at(-1) ?? null;

/** Whether a project is at its approved script or later in its own pipeline (and not failed). */
export const scripted = (m: Pick<MemberSnap, 'status'>) => m.status !== 'FAILED' && statusIndex(m.status) >= statusIndex('SCRIPT_APPROVED');
/** Whether a project's narration is done or later (and not failed): narrated, or further on. */
export const narratedOrLater = (m: Pick<MemberSnap, 'status'>) => m.status !== 'FAILED' && statusIndex(m.status) >= statusIndex('VOICE_COMPLETE');

// ── Writes ───────────────────────────────────────────────────────────────────

/**
 * Writes running order v`order.orderVersion` (= `from` + 1) and supersedes v`from`, in the caller's transaction (it
 * holds lockEpisode): the segments, each STORY segment carried over RENDERED (its render, asset, hash, length and
 * narration offset) when the order before it had the same story's segment RENDERED (rule (b): a story the new order
 * leaves unchanged is not opened again), the episode's order_version bumped only if it is still `from`, and
 * EPISODE_ORDER_PROPOSED. False: the order moved meanwhile (nothing is written).
 */
export async function writeOrderVersion(
  tx: Tx,
  e: { id: string; frameProjectId: string },
  from: number,
  order: RunningOrder,
  meta: { reason: string; search: string | null; forbiddenPairs: readonly (readonly [string, string])[]; candidates: Readonly<Record<string, { id: string; projectId: string }>> },
): Promise<boolean> {
  if (order.orderVersion !== from + 1) throw new Error(`Running order v${order.orderVersion} does not follow v${from}`);
  const bumped = await tx.episode.updateMany({ where: { id: e.id, orderVersion: from }, data: { orderVersion: order.orderVersion } });
  if (bumped.count !== 1) return false;
  const before = from > 0 ? await tx.episodeSegment.findMany({ where: { episodeId: e.id, orderVersion: from, role: 'STORY' } }) : [];
  const carried: string[] = [];
  for (const s of order.segments) {
    const c = s.candidateKey ? meta.candidates[s.candidateKey] : null;
    if (s.candidateKey && !c) throw new Error(`Running order v${order.orderVersion} names ${s.candidateKey}, which has no story project`);
    const prior = c ? before.find((b) => b.storyProjectId === c.projectId && b.status === 'RENDERED' && b.assetId && b.animationRenderId) : undefined;
    if (prior) carried.push(s.segmentKey);
    await tx.episodeSegment.create({
      data: {
        episodeId: e.id,
        orderVersion: order.orderVersion,
        position: s.position,
        role: s.role,
        segmentKey: s.segmentKey,
        storyProjectId: c?.projectId ?? null,
        candidateId: c?.id ?? null,
        plannedSec: json(s.plannedSec),
        ...(prior ? { animationRenderId: prior.animationRenderId, assetId: prior.assetId, inputHash: prior.inputHash, durationMs: prior.durationMs, narrationOffsetMs: prior.narrationOffsetMs, status: 'RENDERED' as const } : {}),
      },
    });
  }
  if (from > 0) await tx.episodeSegment.updateMany({ where: { episodeId: e.id, orderVersion: from, status: { not: 'SUPERSEDED' } }, data: { status: 'SUPERSEDED' } });
  const keys = order.segments.filter((s) => s.candidateKey).map((s) => `${s.segmentKey} ${s.candidateKey}`);
  await tx.projectEvent.create({
    data: {
      projectId: e.frameProjectId,
      type: EPISODE_ORDER_PROPOSED,
      message: cut(`Running order v${order.orderVersion} written (${keys.join(', ')}; estimated ${order.estimateSec} s, penalty ${order.penalty})${from > 0 ? `, v${from} superseded` : ''}: ${meta.reason}${carried.length ? `. Already rendered, carried over: ${carried.join(', ')}` : ''}`),
      data: json({ episodeId: e.id, orderVersion: order.orderVersion, reason: meta.reason, estimateSec: order.estimateSec, penalty: order.penalty, orderProblems: order.orderProblems, forbiddenPairs: meta.forbiddenPairs, search: meta.search, carried, segments: order.segments.map((s) => ({ key: s.segmentKey, candidateKey: s.candidateKey })) }),
    },
  });
  return true;
}

/** The stories' candidate ids and projects by key, for writeOrderVersion. */
export function candidatesByKey(snap: Pick<EpisodeSnapshot, 'candidates'>): Record<string, { id: string; projectId: string }> {
  return Object.fromEntries(snap.candidates.filter((c) => c.projectId).map((c) => [c.key, { id: c.id, projectId: c.projectId! }]));
}

/** Records a runtime check once (false: its key is recorded already), in the caller's transaction. */
export async function recordRuntimeCheck(
  tx: Tx,
  e: { id: string; frameProjectId: string },
  key: string,
  check: RuntimeCheck,
  extra: { standby?: 'budget' | 'none'; wanted?: RuntimeAction; tighten?: RecordedCheck['tighten']; note?: string } = {},
): Promise<boolean> {
  const exists = await tx.projectEvent.findFirst({ where: { projectId: e.frameProjectId, type: EPISODE_RUNTIME_CHECKED, data: { path: ['key'], equals: key } }, select: { id: true } });
  if (exists) return false;
  const minutes = (s: number) => `${(s / 60).toFixed(1)} min`;
  const what = extra.wanted ? `${extra.wanted} wanted, ${check.action} by the owner's choice` : check.action;
  await tx.projectEvent.create({
    data: {
      projectId: e.frameProjectId,
      type: EPISODE_RUNTIME_CHECKED,
      message: cut(`Runtime check (${check.stage.toLowerCase()}, order v${check.orderVersion}): ${minutes(check.totalSec)} against ${minutes(check.window.minSec)}–${minutes(check.window.maxSec)}: ${what}${check.target ? ` (${check.target})` : ''}${extra.standby === 'budget' ? '; no standby: the budget does not cover one' : extra.standby === 'none' ? '; no standby: no pitched story is left' : ''}${extra.note ? `. ${extra.note}` : ''}`),
      data: json({ episodeId: e.id, key, ...check, ...(extra.standby ? { standby: extra.standby } : {}), ...(extra.wanted ? { wanted: extra.wanted } : {}), ...(extra.tighten ? { tighten: extra.tighten } : {}) }),
    },
  });
  return true;
}

/**
 * Takes a story out of the episode, in the caller's transaction: its candidate moved from `from` to `to` (only if it
 * is still `from`), its project archived, a ledger row EPISODE / RESERVE (or REJECTED) under
 * `order:<episodeId>:<orderVersion>:<candidateKey>` when `ledger` is given, and EPISODE_STORY_RELEASED. False: the
 * candidate moved meanwhile.
 */
export async function releaseStory(
  tx: Tx,
  snap: EpisodeSnapshot,
  e: { id: string; frameProjectId: string },
  c: Pick<CandidateSnap, 'id' | 'key' | 'storyKey' | 'projectId' | 'commissionScore' | 'band'>,
  o: { from: CandidateSnap['status']; to: 'RESERVE' | 'REJECTED'; why: string; orderVersion: number; ledger: boolean; judgementId?: string | null; decidedBy?: string },
): Promise<boolean> {
  const moved = await tx.episodeCandidate.updateMany({ where: { id: c.id, status: o.from }, data: { status: o.to } });
  if (moved.count !== 1) return false;
  if (c.projectId) await tx.project.updateMany({ where: { id: c.projectId, archivedAt: null }, data: { archivedAt: snap.now } });
  if (o.ledger) {
    await writeLedger(tx, [
      {
        decisionKey: DECISION_KEYS.order(e.id, o.orderVersion, c.key),
        channelId: snap.episode.channelId,
        episodeId: e.id,
        candidateId: c.id,
        projectId: c.projectId,
        storyKey: c.storyKey,
        stage: 'EPISODE',
        outcome: o.to,
        score: c.commissionScore,
        band: c.band,
        reason: cut(o.why),
        resolvable: true,
        guideVersion: snap.episode.guideVersion,
        judgementId: o.judgementId ?? null,
        decidedBy: o.decidedBy ?? DIRECTOR_ACTOR,
      },
    ]);
  }
  await tx.projectEvent.create({
    data: {
      projectId: e.frameProjectId,
      type: EPISODE_STORY_RELEASED,
      message: cut(`Story ${c.key} taken out of the episode (${o.to.toLowerCase()}): ${o.why}`),
      data: json({ episodeId: e.id, candidateKey: c.key, candidateId: c.id, projectId: c.projectId, to: o.to, why: o.why, orderVersion: o.orderVersion }),
    },
  });
  return true;
}

/**
 * Promotes the standby into a slot (§5.2, §5.6), in the caller's transaction: ACCEPTED when its newest decisive
 * commission accepted it and its research approval is recorded, else back in research (RESEARCHING: the reconcile
 * decides it from its commission, as any story's). False: it is no longer the standby.
 */
export async function promoteStandby(tx: Tx, snap: EpisodeSnapshot, standby: CandidateSnap): Promise<boolean> {
  const m = memberOf(snap, standby);
  const newest = m?.commissions.filter((c) => !c.record.rerun && c.record.outcome !== null).at(-1);
  const accepted = newest?.record.outcome === 'ACCEPTED' && newest.researchApproved;
  const moved = await tx.episodeCandidate.updateMany({ where: { id: standby.id, status: 'STANDBY' }, data: { status: accepted ? 'ACCEPTED' : 'RESEARCHING' } });
  return moved.count === 1;
}

/** The episode's open members (the frame and every story not archived), as the Director nudges them after a status change. */
export function openMembers(snap: EpisodeSnapshot): string[] {
  return [...(snap.frame.archived ? [] : [snap.episode.frameProjectId]), ...snap.members.filter((m) => !m.archived).map((m) => m.projectId)];
}

/** The newest EPISODE_STORY_REOPENED of each story project of the episode (rule (a)). */
export async function reopenings(db: Database, frameProjectId: string): Promise<Map<string, Date>> {
  const rows = await db.projectEvent.findMany({ where: { projectId: frameProjectId, type: EPISODE_STORY_REOPENED }, orderBy: { createdAt: 'asc' }, select: { data: true, createdAt: true } });
  const out = new Map<string, Date>();
  for (const r of rows) {
    const id = (r.data as { projectId?: unknown } | null)?.projectId;
    if (typeof id === 'string') out.set(id, r.createdAt);
  }
  return out;
}

/** The stage label of a check, for sentences. */
export const stageWord = (stage: RuntimeCheckStage) => (stage === 'ESTIMATE' ? 'estimated' : stage === 'MEASURED' ? 'measured' : 'measured with the frame');
