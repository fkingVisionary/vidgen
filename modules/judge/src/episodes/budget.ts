import { microsToUsd, usdToMicros, type EpisodeSegmentStatus } from '@docengine/core';
import type { Database, Tx } from '@docengine/database';
import { NotFoundError } from '@docengine/pipeline';
import { z } from 'zod';
import { spentUsd } from '../budget.ts';

/**
 * The episode's committed cost (docs/design/ANTHOLOGY_EPISODES.md §11.2): what its member projects have spent, plus
 * what the open ones may still spend up to their caps. The Director checks every commitment (a commission, a
 * re-activation, a fix grant) against the episode cap with canCommit before it makes it, under its lease:
 *
 *   spent(p)    = spentUsd(db, p)                          the provider calls of project p
 *   grants(p)   = Σ EPISODE_BUDGET_GRANTED.usd for p       events on the frame project
 *   cap(story)  = episodes.story_cap_usd + grants(story)
 *   cap(frame)  = FRAME_RESERVE_USD + grants(frame)
 *   open(p)     = p is not archived, and is not a finished story (its STORY segment in the current order is RENDERED)
 *   committed   = Σ_members spent(p) + Σ_open max(0, cap(p) − spent(p))
 *   canCommit(x)= committed + x ≤ episodes.episode_cap_usd
 *
 * The members are the frame project and every story project of the episode, archived or not: an archived project's
 * spend is real, but it adds no headroom. Read-only and without locks: each project can spend no more than its own
 * cap (the Autopilot's per-step check), caps grow only through the Director's commitments, and one Director advances
 * an episode at a time (§11.2). Amounts are summed in micro-dollars, as the ledger stores them.
 */

type Db = Database | Tx;

/** The frame project's own cap (USD): the frame's script, narration, render and the episode's packaging. */
export const FRAME_RESERVE_USD = 6;

/** The ProjectEvent type of a budget grant, written on the frame project (§9.5, §11.2). */
export const EPISODE_BUDGET_GRANTED = 'EPISODE_BUDGET_GRANTED';

/** An EPISODE_BUDGET_GRANTED event's data: which member project the grant raises, by how much and why. */
export const EpisodeBudgetGrantData = z.looseObject({ projectId: z.uuid(), usd: z.number().positive().finite(), reason: z.string() });
export type EpisodeBudgetGrantData = z.infer<typeof EpisodeBudgetGrantData>;

/** One grant, as recorded. */
export interface BudgetGrant {
  eventId: string;
  projectId: string;
  usd: number;
  reason: string;
  at: Date;
}

/** A member project's grants: their sum and each one, oldest first. */
export interface ProjectGrants {
  projectId: string;
  usd: number;
  grants: BudgetGrant[];
}

/** One member of the episode's budget. */
export interface BudgetMember {
  projectId: string;
  role: 'FRAME' | 'STORY';
  archived: boolean;
  /** A story whose STORY segment in the current order version is RENDERED. */
  finished: boolean;
  open: boolean;
  spentUsd: number;
  grantsUsd: number;
  capUsd: number;
  /** max(0, cap − spent) when open, else 0. */
  headroomUsd: number;
}

/** The episode's committed cost and what makes it up. */
export interface EpisodeBudget {
  episodeId: string;
  episodeCapUsd: number;
  storyCapUsd: number;
  members: BudgetMember[];
  spentUsd: number;
  grantsUsd: number;
  committedUsd: number;
  /** max(0, episode cap − committed). */
  headroomUsd: number;
}

/** canCommit's answer: a refusal carries the numbers the COST_OVERRUN escalation shows. */
export interface CommitCheck {
  ok: boolean;
  requestedUsd: number;
  committedUsd: number;
  capUsd: number;
  headroomUsd: number;
  /** Why not (null when ok). */
  reason: string | null;
}

/** A commitment the Director makes (§11.2's table). */
export type Commitment =
  /** Commissioning a candidate: initial slots, replacements, a standby, a sixth story. */
  | { kind: 'COMMISSION'; storyCapUsd: number }
  /** Re-activating a reserve (§3.7): what it may still spend once open again. */
  | { kind: 'REACTIVATE'; storyCapUsd: number; spentUsd: number; grantsUsd?: number }
  /** A fix grant (§9.5): the route's estimate. */
  | { kind: 'GRANT'; estimateUsd: number };

/** The amount a commitment adds to the committed cost (USD). */
export function commitmentUsd(c: Commitment): number {
  switch (c.kind) {
    case 'COMMISSION':
      return nonNegative(c.storyCapUsd, 'storyCapUsd');
    case 'REACTIVATE':
      return microsToUsd(Math.max(0, usdToMicros(nonNegative(c.storyCapUsd, 'storyCapUsd')) + usdToMicros(nonNegative(c.grantsUsd ?? 0, 'grantsUsd')) - usdToMicros(nonNegative(c.spentUsd, 'spentUsd'))));
    case 'GRANT':
      return nonNegative(c.estimateUsd, 'estimateUsd');
  }
}

/** Whether a member still holds headroom: not archived, and not a finished story. */
export function isOpen(project: { role: 'FRAME' | 'STORY'; archivedAt: Date | null; segmentStatus: EpisodeSegmentStatus | null }): boolean {
  if (project.archivedAt) return false;
  return !(project.role === 'STORY' && project.segmentStatus === 'RENDERED');
}

/**
 * The EPISODE_BUDGET_GRANTED events on the episode's frame project, by the project each raises. A grant whose data
 * does not read as {projectId, usd, reason} is an error: a budget never guesses.
 */
export async function grantsFor(db: Db, episodeId: string): Promise<Map<string, ProjectGrants>> {
  const episode = await db.episode.findUnique({ where: { id: episodeId }, select: { frameProjectId: true } });
  if (!episode) throw new NotFoundError('Episode', episodeId);
  return grantsOnFrame(db, episode.frameProjectId);
}

/** The episode's members, their caps and headroom, and its committed cost. */
export async function episodeBudget(db: Db, episodeId: string): Promise<EpisodeBudget> {
  const episode = await db.episode.findUnique({ where: { id: episodeId }, select: { frameProjectId: true, storyCapUsd: true, episodeCapUsd: true, orderVersion: true } });
  if (!episode) throw new NotFoundError('Episode', episodeId);
  // One query at a time: `db` may be an interactive transaction.
  const projects = await db.project.findMany({ where: { OR: [{ id: episode.frameProjectId }, { episodeId, kind: 'EPISODE_STORY' }] }, select: { id: true, archivedAt: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  const segments = await db.episodeSegment.findMany({ where: { episodeId, orderVersion: episode.orderVersion, role: 'STORY', storyProjectId: { not: null } }, select: { storyProjectId: true, status: true } });
  const grants = await grantsOnFrame(db, episode.frameProjectId);
  const segmentOf = new Map(segments.map((s) => [s.storyProjectId!, s.status]));
  const storyCapMicros = usdToMicros(Number(episode.storyCapUsd));
  const members: BudgetMember[] = [];
  for (const p of projects) {
    const role = p.id === episode.frameProjectId ? 'FRAME' : 'STORY';
    const segmentStatus = role === 'STORY' ? (segmentOf.get(p.id) ?? null) : null;
    const spentMicros = usdToMicros(await spentUsd(db, p.id));
    const grantsMicros = usdToMicros(grants.get(p.id)?.usd ?? 0);
    const capMicros = (role === 'FRAME' ? usdToMicros(FRAME_RESERVE_USD) : storyCapMicros) + grantsMicros;
    const open = isOpen({ role, archivedAt: p.archivedAt, segmentStatus });
    members.push({
      projectId: p.id,
      role,
      archived: p.archivedAt !== null,
      finished: role === 'STORY' && segmentStatus === 'RENDERED',
      open,
      spentUsd: microsToUsd(spentMicros),
      grantsUsd: microsToUsd(grantsMicros),
      capUsd: microsToUsd(capMicros),
      headroomUsd: microsToUsd(open ? Math.max(0, capMicros - spentMicros) : 0),
    });
  }
  members.sort((a, b) => (a.role === b.role ? 0 : a.role === 'FRAME' ? -1 : 1));
  const sum = (f: (m: BudgetMember) => number) => microsToUsd(members.reduce((n, m) => n + usdToMicros(f(m)), 0));
  const committedUsd = microsToUsd(members.reduce((n, m) => n + usdToMicros(m.spentUsd) + usdToMicros(m.headroomUsd), 0));
  const episodeCapUsd = microsToUsd(usdToMicros(Number(episode.episodeCapUsd)));
  return {
    episodeId,
    episodeCapUsd,
    storyCapUsd: microsToUsd(storyCapMicros),
    members,
    spentUsd: sum((m) => m.spentUsd),
    grantsUsd: sum((m) => m.grantsUsd),
    committedUsd,
    headroomUsd: microsToUsd(Math.max(0, usdToMicros(episodeCapUsd) - usdToMicros(committedUsd))),
  };
}

/** Σ over members of spent, plus Σ over open members of max(0, cap − spent) (USD). */
export async function committedUsd(db: Db, episodeId: string): Promise<number> {
  return (await episodeBudget(db, episodeId)).committedUsd;
}

/**
 * Whether the episode can take on a commitment of `x` USD: committed + x ≤ the episode cap. A refusal carries the
 * numbers; the Director escalates it as COST_OVERRUN.
 */
export async function canCommit(db: Db, episodeId: string, x: number): Promise<CommitCheck> {
  nonNegative(x, 'the commitment');
  const budget = await episodeBudget(db, episodeId);
  const requested = usdToMicros(x);
  const ok = usdToMicros(budget.committedUsd) + requested <= usdToMicros(budget.episodeCapUsd);
  return {
    ok,
    requestedUsd: microsToUsd(requested),
    committedUsd: budget.committedUsd,
    capUsd: budget.episodeCapUsd,
    headroomUsd: budget.headroomUsd,
    reason: ok ? null : `Committing ${usd(x)} would bring the episode to ${usd(microsToUsd(usdToMicros(budget.committedUsd) + requested))}, over its ${usd(budget.episodeCapUsd)} cap: ${usd(budget.committedUsd)} is already committed, ${usd(budget.headroomUsd)} is left`,
  };
}

// ── Internals ────────────────────────────────────────────────────────────────

const usd = (n: number) => `$${n.toFixed(2)}`;

function nonNegative(n: number, what: string): number {
  if (!Number.isFinite(n) || n < 0) throw new RangeError(`${what} must be a non-negative amount, not ${n}`);
  return n;
}

async function grantsOnFrame(db: Db, frameProjectId: string): Promise<Map<string, ProjectGrants>> {
  const events = await db.projectEvent.findMany({ where: { projectId: frameProjectId, type: EPISODE_BUDGET_GRANTED }, select: { id: true, data: true, createdAt: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  const byProject = new Map<string, { micros: number; grants: BudgetGrant[] }>();
  for (const e of events) {
    const parsed = EpisodeBudgetGrantData.safeParse(e.data);
    if (!parsed.success) throw new Error(`The budget grant ${e.id} on frame project ${frameProjectId} does not read as {projectId, usd, reason}: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(data)'} ${i.message}`).join('; ')}`);
    const { projectId, usd: amount, reason } = parsed.data;
    const entry = byProject.get(projectId) ?? { micros: 0, grants: [] };
    entry.micros += usdToMicros(amount);
    entry.grants.push({ eventId: e.id, projectId, usd: amount, reason, at: e.createdAt });
    byProject.set(projectId, entry);
  }
  return new Map([...byProject].map(([projectId, g]) => [projectId, { projectId, usd: microsToUsd(g.micros), grants: g.grants }]));
}
