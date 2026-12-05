import { EPISODE_STORY_REOPENED, EpisodeStoryReopenedData, microsToUsd, usdToMicros, type EpisodeSegmentStatus } from '@docengine/core';
import type { Database, Prisma, Tx } from '@docengine/database';
import { ConflictError, NotFoundError } from '@docengine/pipeline';
import { z } from 'zod';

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
 * What a commitment adds (commitmentUsd): the `x` the Director asks canCommit for before it makes the commitment.
 *
 *   | Commitment                                                       | kind       | x                                                       |
 *   |------------------------------------------------------------------|------------|---------------------------------------------------------|
 *   | Commissioning a candidate (a slot, a replacement, a standby, …)  | COMMISSION | story_cap_usd                                           |
 *   | Re-activating a reserve (§3.7)                                   | REACTIVATE | max(0, story_cap_usd + grants(p) − spent(p))            |
 *   | A fix grant to an open member (the frame, a story in production) | GRANT      | the route's estimate                                    |
 *   | A fix grant to a finished story, which re-opens it (§9.5)        | REOPEN     | max(0, story_cap_usd + grants(p) + estimate − spent(p)) |
 *
 * A fix grant to a finished story. A story fix after FINAL goes to a story whose segment is RENDERED: its unspent cap
 * was released when it finished. The fix opens the story again, and the Autopilot then lets it spend up to its whole
 * cap and grants (§6.4), not only the route's estimate, so the committed cost rises by the story's unspent cap as
 * well as the estimate. That sum is the REOPEN amount (grants(p) is what the story holds before this grant), and it
 * is what the Director asks canCommit for. The grant it records is still the route's estimate.
 *
 * The Director writes the EPISODE_BUDGET_GRANTED event and takes the story's STORY segment out of RENDERED in ONE
 * transaction, after canCommit approved the REOPEN amount. Whether a story is finished is read from its segment
 * alone; no stored row says "a fix is in progress". A grant left on a story whose segment is still RENDERED would add
 * nothing to the committed cost while the Autopilot let the story spend it, so the two writes are never apart. While
 * the fix runs the story is open, and a further grant to it is a plain GRANT. When the fix's render is in the order
 * its segment is RENDERED again and what the fix did not spend is released; a later fix is another REOPEN, priced
 * with every grant the story holds by then. grantCommitment picks the kind from the budget as it stands.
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

/**
 * An EPISODE_BUDGET_GRANTED event's data: which member project the grant raises, by how much (more than nothing) and
 * why. The Director parses its grant with this before it writes the event: events are append-only, and one grant on
 * the frame project that does not read as this makes every budget read of the episode fail (see grantsFor). A route
 * that costs nothing needs no grant, and none is written for it.
 */
export const EpisodeBudgetGrantData = z.looseObject({ projectId: z.uuid(), usd: z.number().positive().finite(), reason: z.string() });
export type EpisodeBudgetGrantData = z.infer<typeof EpisodeBudgetGrantData>;

/**
 * A grant on the episode's frame project that does not read as EpisodeBudgetGrantData: every budget read of the
 * episode (grantsFor, episodeBudget, committedUsd, canCommit, frameCapUsd, the cost report) fails with it until the
 * event is repaired by hand, because a budget never guesses. The Director holds the episode (kind config) on it; the
 * Autopilot refuses a member's paid step (code config). Its message is as it always was: "The budget grant <eventId>
 * on frame project <id> does not read as {projectId, usd, reason}: <the fields at fault>".
 */
export class EpisodeBudgetUnreadableError extends Error {
  override readonly name = 'EpisodeBudgetUnreadableError';
  constructor(
    readonly eventId: string,
    readonly frameProjectId: string,
    problems: string,
  ) {
    super(`The budget grant ${eventId} on frame project ${frameProjectId} does not read as {projectId, usd, reason}: ${problems}`);
  }
}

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

/** A commitment the Director makes (the table above; §11.2). */
export type Commitment =
  /** Commissioning a candidate: initial slots, replacements, a standby, a story added for runtime. */
  | { kind: 'COMMISSION'; storyCapUsd: number }
  /** Re-activating a reserve (§3.7): what it may still spend once open again. */
  | { kind: 'REACTIVATE'; storyCapUsd: number; spentUsd: number; grantsUsd?: number }
  /** A fix grant (§9.5) to a member that is open (the frame, a story in production): the route's estimate. */
  | { kind: 'GRANT'; estimateUsd: number }
  /**
   * A fix grant (§9.5) to a finished story, which opens it again: what the story may spend once open, its unspent
   * cap included. `grantsUsd` is what the story holds before this grant (0 when it holds none); it is required,
   * because a REOPEN priced without the story's earlier grants under-counts by their sum. The grant event and the
   * story's segment leaving RENDERED are one transaction (see the head of this file).
   */
  | { kind: 'REOPEN'; storyCapUsd: number; spentUsd: number; grantsUsd: number; estimateUsd: number };

/**
 * The amount a commitment adds to the committed cost (USD): the `x` to ask canCommit for. Every amount it is given
 * must be a non-negative number, or it is a RangeError that names the field: a REOPEN without its `grantsUsd` is
 * "grantsUsd must be a non-negative amount, not undefined".
 */
export function commitmentUsd(c: Commitment): number {
  switch (c.kind) {
    case 'COMMISSION':
      return nonNegative(c.storyCapUsd, 'storyCapUsd');
    case 'REACTIVATE':
      return microsToUsd(Math.max(0, usdToMicros(nonNegative(c.storyCapUsd, 'storyCapUsd')) + usdToMicros(nonNegative(c.grantsUsd ?? 0, 'grantsUsd')) - usdToMicros(nonNegative(c.spentUsd, 'spentUsd'))));
    case 'GRANT':
      return nonNegative(c.estimateUsd, 'estimateUsd');
    case 'REOPEN':
      return microsToUsd(
        Math.max(0, usdToMicros(nonNegative(c.storyCapUsd, 'storyCapUsd')) + usdToMicros(nonNegative(c.grantsUsd, 'grantsUsd')) + usdToMicros(nonNegative(c.estimateUsd, 'estimateUsd')) - usdToMicros(nonNegative(c.spentUsd, 'spentUsd'))),
      );
  }
}

/**
 * The commitment a fix grant of `estimateUsd` to a member project is (§9.5), from the budget as it stands: a GRANT
 * to an open member, a REOPEN to a finished story. Two cases are errors, because no grant can be made there:
 *   - "Project <id> is not a member of this episode's budget" (not its frame, nor one of its story projects);
 *   - "Project <id> is archived: a grant goes to a member that can spend it, so a reserve is re-activated first
 *     (REACTIVATE)".
 */
export function grantCommitment(budget: Pick<EpisodeBudget, 'storyCapUsd' | 'members'>, projectId: string, estimateUsd: number): Commitment {
  const member = budget.members.find((m) => m.projectId === projectId);
  if (!member) throw new Error(`Project ${projectId} is not a member of this episode's budget`);
  if (member.archived) throw new Error(`Project ${projectId} is archived: a grant goes to a member that can spend it, so a reserve is re-activated first (REACTIVATE)`);
  if (member.finished) return { kind: 'REOPEN', storyCapUsd: budget.storyCapUsd, spentUsd: member.spentUsd, grantsUsd: member.grantsUsd, estimateUsd };
  return { kind: 'GRANT', estimateUsd };
}

/** Whether a member still holds headroom: not archived, and not a finished story (its STORY segment RENDERED). */
export function isOpen(project: { role: 'FRAME' | 'STORY'; archivedAt: Date | null; segmentStatus: EpisodeSegmentStatus | null }): boolean {
  if (project.archivedAt) return false;
  return !(project.role === 'STORY' && project.segmentStatus === 'RENDERED');
}

/**
 * The EPISODE_BUDGET_GRANTED events on the episode's frame project, by the project each raises. A grant whose data
 * does not read as {projectId, usd, reason} (EpisodeBudgetGrantData; a `usd` of 0 does not) is an error, because a
 * budget never guesses: "The budget grant <eventId> on frame project <id> does not read as {projectId, usd, reason}:
 * <the fields at fault>". episodeBudget, committedUsd, canCommit and the cost report (episodeCostReport,
 * freezeCostReport) read the grants through this and fail with the same error, until the event is repaired by hand.
 */
export async function grantsFor(db: Db, episodeId: string): Promise<Map<string, ProjectGrants>> {
  const episode = await db.episode.findUnique({ where: { id: episodeId }, select: { frameProjectId: true } });
  if (!episode) throw new NotFoundError('Episode', episodeId);
  return grantsOnFrame(db, episode.frameProjectId);
}

/** The episode's members, their caps and headroom, and its committed cost. `episodeId` in the answer is the row's own id. */
export async function episodeBudget(db: Db, episodeId: string): Promise<EpisodeBudget> {
  const episode = await db.episode.findUnique({ where: { id: episodeId }, select: { id: true, frameProjectId: true, storyCapUsd: true, episodeCapUsd: true, orderVersion: true } });
  if (!episode) throw new NotFoundError('Episode', episodeId);
  // One query at a time: `db` may be an interactive transaction.
  const projects = await db.project.findMany({ where: { OR: [{ id: episode.frameProjectId }, { episodeId: episode.id, kind: 'EPISODE_STORY' }] }, select: { id: true, archivedAt: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
  const segments = await db.episodeSegment.findMany({ where: { episodeId: episode.id, orderVersion: episode.orderVersion, role: 'STORY', storyProjectId: { not: null } }, select: { storyProjectId: true, status: true } });
  const grants = await grantsOnFrame(db, episode.frameProjectId);
  const spent = await spentByProject(db, projects.map((p) => p.id));
  const segmentOf = new Map(segments.map((s) => [s.storyProjectId!, s.status]));
  const storyCapMicros = usdToMicros(Number(episode.storyCapUsd));
  const members: BudgetMember[] = [];
  for (const p of projects) {
    const role = p.id === episode.frameProjectId ? 'FRAME' : 'STORY';
    const segmentStatus = role === 'STORY' ? (segmentOf.get(p.id) ?? null) : null;
    const spentMicros = spent.get(p.id) ?? 0;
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
    episodeId: episode.id,
    episodeCapUsd,
    storyCapUsd: microsToUsd(storyCapMicros),
    members,
    spentUsd: sum((m) => m.spentUsd),
    grantsUsd: sum((m) => m.grantsUsd),
    committedUsd,
    headroomUsd: microsToUsd(Math.max(0, usdToMicros(episodeCapUsd) - usdToMicros(committedUsd))),
  };
}

/**
 * What each project has spent (micro-USD), in one query: spentUsd's sum (budget.ts) for every project at once, each
 * rounded as spentUsd rounds it. A project with no provider call is not in the map (0).
 */
async function spentByProject(db: Db, projectIds: string[]): Promise<Map<string, number>> {
  if (!projectIds.length) return new Map();
  const rows = await db.$queryRaw<{ project_id: string; total: string | null }[]>`
    SELECT project_id::text AS project_id, SUM(COALESCE(actual_cost_usd, estimated_cost_usd, 0))::text AS total
      FROM provider_calls WHERE project_id = ANY(${projectIds}::uuid[]) GROUP BY project_id`;
  return new Map(rows.map((r) => [r.project_id, r.total ? usdToMicros(microsToUsd(usdToMicros(Number(r.total)))) : 0]));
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

/**
 * The frame project's whole cap (USD, design §11.1): FRAME_RESERVE_USD plus every grant to the frame. The episode
 * media stages (frame render, QA) are given it as their `frameCapUsd`, and the Director checks it before it packages a
 * cut (packaging has no budget check of its own). An unreadable grant is EpisodeBudgetUnreadableError.
 */
export async function frameCapUsd(db: Db, episodeId: string): Promise<number> {
  const episode = await db.episode.findUnique({ where: { id: episodeId }, select: { frameProjectId: true } });
  if (!episode) throw new NotFoundError('Episode', episodeId);
  const grants = await grantsOnFrame(db, episode.frameProjectId);
  return microsToUsd(usdToMicros(FRAME_RESERVE_USD) + usdToMicros(grants.get(episode.frameProjectId)?.usd ?? 0));
}

/** What reopenStory writes: the grant (when the route costs something) and the reopening, both on the frame project. */
export interface StoryReopening {
  episodeId: string;
  /** The finished story project to reopen. */
  projectId: string;
  /** The route's estimate (USD): granted to the story when more than 0. The caller asked canCommit for the REOPEN amount first. */
  grantUsd: number;
  reason: string;
  by: string;
}

/**
 * Reopens a finished story for a fix (§9.5), in the caller's transaction. The caller holds the episode's row lock
 * (lockEpisode) in that transaction and has asked canCommit for the REOPEN commitment (commitmentUsd) under it, and
 * been told yes: this function checks neither. Its STORY segment in the current order leaves RENDERED (PLANNED again), the grant is written
 * (EPISODE_BUDGET_GRANTED, when `grantUsd` > 0) and EPISODE_STORY_REOPENED records who and why. The segment's status
 * is the one signal that the story is open again: the budget counts its headroom from it (isOpen), and the Autopilot
 * holds a story whose segment is RENDERED whatever events exist, so nothing written later can re-hold a story in
 * mid-fix, and no timestamp is compared. A story whose segment is not RENDERED is not finished: a 409.
 */
export async function reopenStory(tx: Tx, r: StoryReopening): Promise<void> {
  const episode = await tx.episode.findUnique({ where: { id: r.episodeId }, select: { frameProjectId: true, orderVersion: true } });
  if (!episode) throw new NotFoundError('Episode', r.episodeId);
  const moved = await tx.episodeSegment.updateMany({ where: { episodeId: r.episodeId, orderVersion: episode.orderVersion, role: 'STORY', storyProjectId: r.projectId, status: 'RENDERED' }, data: { status: 'PLANNED' } });
  if (moved.count === 0) throw new ConflictError(`Story project ${r.projectId} is not finished in episode ${r.episodeId}'s running order v${episode.orderVersion} (its STORY segment is not RENDERED): it is open already, and a fix to it is a plain grant`);
  if (r.grantUsd > 0) {
    const data = EpisodeBudgetGrantData.parse({ projectId: r.projectId, usd: r.grantUsd, reason: r.reason });
    await tx.projectEvent.create({ data: { projectId: episode.frameProjectId, type: EPISODE_BUDGET_GRANTED, message: `The Director granted the story $${r.grantUsd.toFixed(2)} to reopen it: ${r.reason}`.slice(0, 2000), data: data as Prisma.InputJsonValue } });
  }
  const reopened = EpisodeStoryReopenedData.parse({ projectId: r.projectId, by: r.by, reason: r.reason });
  await tx.projectEvent.create({ data: { projectId: episode.frameProjectId, type: EPISODE_STORY_REOPENED, message: `${r.by} reopened the story for a fix: ${r.reason}`.slice(0, 2000), data: reopened as Prisma.InputJsonValue } });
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
    if (!parsed.success) throw new EpisodeBudgetUnreadableError(e.id, frameProjectId, parsed.error.issues.map((i) => `${i.path.join('.') || '(data)'} ${i.message}`).join('; '));
    const { projectId, usd: amount, reason } = parsed.data;
    const entry = byProject.get(projectId) ?? { micros: 0, grants: [] };
    entry.micros += usdToMicros(amount);
    entry.grants.push({ eventId: e.id, projectId, usd: amount, reason, at: e.createdAt });
    byProject.set(projectId, entry);
  }
  return new Map([...byProject].map(([projectId, g]) => [projectId, { projectId, usd: microsToUsd(g.micros), grants: g.grants }]));
}
