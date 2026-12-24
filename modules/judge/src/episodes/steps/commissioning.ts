import { PILOT_MIN_STORIES, ownerNoteLine, type EpisodeHoldChoice, type EpisodePitchJobInput, type EpisodeStatus } from '@docengine/core';
import type { Job, Prisma } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import { spentUsd } from '../../budget.ts';
import { canCommit, commitmentUsd, grantsFor, type CommitCheck } from '../budget.ts';
import { DIRECTOR_ACTOR, lockEpisode, startRefusal, type Applied, type CandidateSnap, type Decision, type DirectorCtx, type EpisodeSnapshot, type Handler, type HoldSpec, type MemberSnap } from '../director-ctx.ts';
import { applyReconciles, pendingReconciles, researchFailureOf, type MemberReconcile } from '../ledger.ts';
import { acceptedCommissions, loopAllowance, nextByRank, pickReplacement } from '../replacements.ts';
import { CONTINUE, cannotStartHold, channelRefusal, resumedFor, unreadableBudgetHold } from './common.ts';
import { firstStoryPending, firstStoryReplacement, storiesTargetNow } from './first-story.ts';

/**
 * COMMISSIONING (docs/design/ANTHOLOGY_EPISODES.md §3.2, §3.7, §6.1). The Director commissions the episode's first
 * stories by their stored rank (the owner's "first" at Gate 1 come first), one story project each, created with its
 * research queued in one transaction under canCommit. The Autopilot researches and judges each story (COMMISSION);
 * the Director reconciles what the facts say into the ledger and the candidates (ledger.ts), replaces a story that is
 * out (the spread rule, then a reserve, then one repitch), and holds the episode for its owner when a bound is reached
 * or nothing can start. When as many stories are accepted as the episode tells, and none is still in research, the
 * episode is SCRIPTING.
 *
 * One decision per look, in this order: reconcile the facts; a research job that failed for another reason than its
 * evidence (retried after the owner's "go on", else held); a commission the Judge did not decide (held for the owner,
 * who decides the story on its project or replaces it; a person's approval of its research there accepts it and
 * clears the hold: answeredByFacts); research that should be running and is not (ensured); an open slot (commission,
 * re-activate or repitch, else the owner); all filled (wait for research in flight, then SCRIPTING).
 */

/** The ProjectEvent on the frame project when the Director commissions a story or re-activates a reserve. */
export const EPISODE_STORY_COMMISSIONED = 'EPISODE_STORY_COMMISSIONED';

/** How many stories a repitch asks for. */
export const REPITCH_WANT = 4;

/** The key of the hold a commission the Judge did not decide sets: `commission-escalated:<judgementId>`. */
export const COMMISSION_ESCALATED = 'commission-escalated:';

export type ReconcileAction = { kind: 'RECONCILE'; reconciles: MemberReconcile[] };

export type CommissionAction =
  | ReconcileAction
  | { kind: 'RETRY_RESEARCH'; projectId: string; jobId: string }
  | { kind: 'ENSURE_RESEARCH'; projectId: string }
  | { kind: 'COMMISSION'; candidateId: string; candidateKey: string; replacement: boolean; spread: boolean | null }
  | { kind: 'REACTIVATE'; candidateId: string; candidateKey: string; projectId: string }
  | { kind: 'REPITCH'; want: number };

// ── What the handlers share ──────────────────────────────────────────────────

/** The stories that fill the episode's slots: accepted, or commissioned and still in research, with a project that is not archived. */
export function liveStories(snap: Pick<EpisodeSnapshot, 'candidates' | 'members'>): CandidateSnap[] {
  return snap.candidates.filter((c) => (c.status === 'ACCEPTED' || c.status === 'RESEARCHING') && c.projectId !== null && !snap.members.find((m) => m.projectId === c.projectId)?.archived);
}

/** The reconcile of the episode's facts, when it has anything to write. */
export function decideReconcile(snap: EpisodeSnapshot): Decision<ReconcileAction> | null {
  const reconciles = pendingReconciles(snap);
  if (!reconciles.length) return null;
  return { kind: 'act', action: { kind: 'RECONCILE', reconciles }, why: reconciles.map((r) => `${r.candidateId ? (snap.candidates.find((c) => c.id === r.candidateId)?.key ?? r.projectId) : r.projectId}: ${r.why}`).join('; ') };
}

/** Writes the reconciles (idempotent: a second run writes nothing). */
export async function applyReconcile(ctx: DirectorCtx, action: ReconcileAction): Promise<Applied> {
  const done = await ctx.db.$transaction((tx) => applyReconciles(tx, action.reconciles, ctx.now()));
  if (!done.rows && !done.candidates && !done.archived) return { wait: 'the facts were reconciled already' };
  ctx.logger.info({ episodeId: ctx.episodeId, ...done }, 'the Director reconciled the stories with their facts');
  return 'did';
}

/** The owner's choice to go on with the stories at hand, when there are enough of them for an episode. */
function proceedChoice(live: number): EpisodeHoldChoice[] {
  return live >= PILOT_MIN_STORIES ? [{ action: 'PROCEED', label: `Go on with the ${live} stories at hand` }] : [];
}

/**
 * The budget that covers a refused commitment (KI-910), in whole USD: what is committed and the commitment itself, and,
 * where more stories are still to start, as much again for each of them. The owner is told the figure to raise the
 * budget to, never only that it is short.
 */
export function budgetNeeded(check: Pick<CommitCheck, 'requestedUsd' | 'committedUsd'>, toStart = 1): { oneUsd: number; allUsd: number; toStart: number } {
  const n = Math.max(1, Math.floor(toStart));
  const whole = (usd: number) => Math.ceil(Math.round(usd * 100) / 100);
  return { oneUsd: whole(check.committedUsd + check.requestedUsd), allUsd: whole(check.committedUsd + check.requestedUsd * n), toStart: n };
}

/**
 * "A budget of 70 USD covers it, and 102 USD covers the 3 stories still to start": the owner's sentences read it
 * (packages/core episode-hold.ts for a hold, apps/api episode-words.ts for a wait, whose clauses are split at "; ").
 */
const budgetNeededWords = (need: ReturnType<typeof budgetNeeded>) => `A budget of ${need.oneUsd} USD covers it${need.toStart > 1 ? `, and ${need.allUsd} USD covers the ${need.toStart} stories still to start` : ''}`;

/**
 * A commitment canCommit refused: the episode's budget hold (COST_OVERRUN), with its numbers and the budget that would
 * cover it (`toStart`: the stories still to start, this one counted).
 */
export function budgetHold(check: Pick<CommitCheck, 'reason' | 'requestedUsd' | 'committedUsd' | 'capUsd' | 'headroomUsd'>, what: string, key: string, live: number, toStart = 1): HoldSpec {
  const need = budgetNeeded(check, toStart);
  return {
    kind: 'budget',
    code: 'budget',
    key: `budget:${key}`,
    message: `The episode's budget does not cover ${what}: ${check.reason ?? 'its cap is reached'}. ${budgetNeededWords(need)}`,
    choices: [{ action: 'CONTINUE', label: 'Go on: the episode cap is raised' }, ...proceedChoice(live)],
    numbers: { requestedUsd: check.requestedUsd, committedUsd: check.committedUsd, capUsd: check.capUsd, headroomUsd: check.headroomUsd, raiseToUsd: need.oneUsd, ...(need.toStart > 1 ? { storiesToStart: need.toStart, raiseToAllUsd: need.allUsd } : {}) },
  };
}

/** Stories still in research: what they decide may release budget (a rejected story's unspent cap is released). */
const inResearch = (snap: Pick<EpisodeSnapshot, 'candidates'>) => snap.candidates.filter((c) => c.status === 'RESEARCHING' && c.projectId !== null).length;

/**
 * A commitment the budget does not cover: wait while stories are still in research (a rejection releases its
 * story's unspent cap, and the next look commissions then), else hold the episode for its owner (kind budget).
 */
function budgetShort(snap: EpisodeSnapshot, check: Parameters<typeof budgetHold>[0], what: string, key: string, live: number): { wait: string } | { hold: HoldSpec } {
  const researching = inResearch(snap);
  // KI-910: the stories still to start (this one counted), so the owner reads the budget that covers them all.
  const toStart = Math.max(1, snap.episode.storiesTarget - live);
  // The wait says the figure too: the owner who raises the budget meanwhile starts the story without a hold.
  if (researching) return { wait: `the budget does not cover ${what} yet (${budgetNeededWords(budgetNeeded(check, toStart)).replace(/^A budget/, 'a budget')}): ${researching} ${researching === 1 ? 'story is' : 'stories are'} still in research` };
  return { hold: budgetHold(check, what, key, live, toStart) };
}

// ── The decision ─────────────────────────────────────────────────────────────

/** A story whose research failed after its retries for a reason that is not its evidence (an outage, a bug): the owner's. */
function failedResearch(m: MemberSnap): { jobId: string; error: string } | null {
  const job = m.lastResearchJob;
  if (m.archived || m.status !== 'FAILED' || m.failedFromStatus !== 'RESEARCHING' || job?.status !== 'FAILED' || researchFailureOf(m)) return null;
  return { jobId: job.id, error: job.error ?? 'unknown error' };
}

/**
 * A story in research with no research running (a stop between its creation or a further round and its job, or a job
 * cancelled). Not while its Autopilot holds the project: a further research round is sent back and then queued by it.
 */
function researchNotRunning(m: MemberSnap): boolean {
  if (m.archived || m.activeJobs.length || m.autopilotBusy) return false;
  if (m.status === 'IDEA') return true;
  return m.status === 'RESEARCHING' && m.lastResearchJob?.status !== 'FAILED' && m.lastResearchJob?.status !== 'RUNNING' && m.lastResearchJob?.status !== 'QUEUED';
}

export function decideCommissioning(snap: EpisodeSnapshot): Decision<CommissionAction> {
  const reconcile = decideReconcile(snap);
  if (reconcile) return reconcile;
  const researching = snap.candidates.filter((c) => c.status === 'RESEARCHING' && c.projectId);
  const memberOf = (c: CandidateSnap) => snap.members.find((m) => m.projectId === c.projectId) ?? null;

  for (const c of researching) {
    const m = memberOf(c);
    const failed = m && failedResearch(m);
    if (!m || !failed) continue;
    const key = `research-failed:${failed.jobId}`;
    if (resumedFor(snap, key, 'CONTINUE')) return { kind: 'act', action: { kind: 'RETRY_RESEARCH', projectId: m.projectId, jobId: failed.jobId }, why: `${c.key}'s research failed and the owner chose to go on: retry it` };
    return {
      kind: 'hold',
      hold: {
        kind: 'job-failed',
        code: 'job-failed',
        key,
        message: `The research of ${c.key} "${c.title}" failed after its retries: ${failed.error.slice(0, 400)}`,
        choices: [{ ...CONTINUE, label: 'Retry its research' }, { action: 'REPLACE', label: `Replace ${c.key}`, candidateKey: c.key }],
      },
    };
  }

  for (const c of researching) {
    const hold = undecidedHold(c, memberOf(c), snap);
    if (hold) return { kind: 'hold', hold };
  }

  for (const c of researching) {
    const m = memberOf(c);
    if (m && researchNotRunning(m)) return { kind: 'act', action: { kind: 'ENSURE_RESEARCH', projectId: m.projectId }, why: `${c.key} is commissioned and its research is not running` };
  }

  const live = liveStories(snap);
  // Made one story first (PILOT-SAFE-1): the episode tells one story until the owner has watched it.
  const target = storiesTargetNow(snap);
  if (live.length < target) return decideOpenSlot(snap, live.length);
  if (researching.length) return { kind: 'wait', why: `${researching.length} ${researching.length === 1 ? 'story is' : 'stories are'} still in research` };
  return { kind: 'status', to: 'SCRIPTING', reason: firstStoryPending(snap.episode) ? `The first story is accepted: it is made first, and the other ${snap.episode.storiesTarget - 1} wait until the owner has watched it` : `${live.length} stories are accepted: the episode tells ${target}` };
}

/**
 * A story waiting at its research gate because the Judge did not decide its commission (the Autopilot escalated it):
 * the episode is held for the owner (§3.2), who decides the story on its project (approving its research accepts it)
 * or replaces it. Not once the owner went on (CONTINUE: they decide it on the story), nor once a person approved it.
 */
function undecidedHold(c: CandidateSnap, m: MemberSnap | null, snap: EpisodeSnapshot): HoldSpec | null {
  const u = m?.undecidedCommission;
  if (!m || !u || u.approvedBy || m.archived || m.status !== 'RESEARCH_REVIEW' || m.activeJobs.length) return null;
  const key = `${COMMISSION_ESCALATED}${u.judgementId}`;
  if (resumedFor(snap, key)) return null;
  const why = u.record?.reason ? `: ${u.record.reason.slice(0, 400)}` : '';
  return {
    kind: 'research',
    code: 'judge-escalated',
    key,
    message: `The Judge did not decide the commission of ${c.key} "${c.title}"${why}. Approve its research on the story's project to keep it, or replace it`,
    choices: [
      { action: 'CONTINUE', label: `Go on: I decide ${c.key} on its project` },
      { action: 'REPLACE', label: `Replace ${c.key}`, candidateKey: c.key },
    ],
  };
}

/**
 * The hold the episode is under, when the facts have answered it since (null: they have not): a commission the Judge
 * did not decide whose research a person has approved on the story's project. The Director clears such a hold itself
 * (DirectorCtx.clearAnsweredHold) and the reconcile then accepts the story, decided by that person.
 */
export function answeredByFacts(snap: EpisodeSnapshot): { escalationId: string; heldAt: Date; why: string } | null {
  const { holdReason, heldAt } = snap.episode;
  if (!holdReason || !heldAt) return null;
  const escalation = snap.escalations.filter((e) => e.createdAt.getTime() === heldAt.getTime()).at(-1);
  if (!escalation?.key.startsWith(COMMISSION_ESCALATED)) return null;
  const judgementId = escalation.key.slice(COMMISSION_ESCALATED.length);
  const m = snap.members.find((x) => x.undecidedCommission?.judgementId === judgementId);
  const by = m?.undecidedCommission?.approvedBy;
  if (!m || !by) return null;
  return { escalationId: escalation.id, heldAt, why: `${by} approved the research of ${m.candidateKey ?? m.title} on its project: the story is in` };
}

/** An open slot: the next first story, a replacement, a reserve, a repitch, or the owner. */
function decideOpenSlot(snap: EpisodeSnapshot, live: number): Decision<CommissionAction> {
  const commissioned = snap.candidates.filter((c) => c.projectId !== null).length;
  // Made one story first (PILOT-SAFE-1): its slots open in two goes (one, then the rest), each filled once by a first commission.
  const replacement = snap.episode.oneStoryFirst ? firstStoryReplacement(snap) : commissioned >= snap.episode.storiesTarget;
  const allowance = loopAllowance(snap.resumes);
  const canReplace = snap.episode.replacementsUsed < allowance.replacements;
  const pick = !replacement ? (() => {
    const next = nextByRank(snap.candidates);
    return next ? { kind: 'COMMISSION' as const, candidate: next, spread: null } : null;
  })() : canReplace ? pickReplacement(snap.candidates, acceptedCommissions(snap), snap.now) : null;

  if (pick) {
    if ('unreadable' in snap.budget) return { kind: 'hold', hold: unreadableBudgetHold(snap.budget.unreadable) };
    const refused = channelRefusal(snap);
    if (refused) return { kind: 'hold', hold: cannotStartHold(refused, `${pick.candidate.key} "${pick.candidate.title}"`) };
    if (pick.kind === 'REACTIVATE') return { kind: 'act', action: { kind: 'REACTIVATE', candidateId: pick.candidate.id, candidateKey: pick.candidate.key, projectId: pick.candidate.projectId! }, why: `re-activate ${pick.candidate.key} from reserve` };
    const x = commitmentUsd({ kind: 'COMMISSION', storyCapUsd: snap.episode.storyCapUsd });
    if (snap.budget.headroomUsd < x) {
      const check = { reason: `committing ${x} USD would take the episode over its cap (${snap.budget.committedUsd} of ${snap.budget.capUsd} USD committed)`, requestedUsd: x, committedUsd: snap.budget.committedUsd, capUsd: snap.budget.capUsd, headroomUsd: snap.budget.headroomUsd };
      const short = budgetShort(snap, check, `${pick.candidate.key} "${pick.candidate.title}"`, `commission:${pick.candidate.key}`, live);
      return 'wait' in short ? { kind: 'wait', why: short.wait } : { kind: 'hold', hold: short.hold };
    }
    const spread = 'spread' in pick ? pick.spread : null;
    return { kind: 'act', action: { kind: 'COMMISSION', candidateId: pick.candidate.id, candidateKey: pick.candidate.key, replacement, spread }, why: `${replacement ? 'replace with' : 'commission'} ${pick.candidate.key} (rank ${pick.candidate.rank})` };
  }

  // Nothing left to pick: a repitch brings more, once the one running is in.
  const topUp = snap.pitchJobs.filter((j) => j.mode === 'TOP_UP');
  if (topUp.some((j) => j.status === 'QUEUED' || j.status === 'RUNNING')) return { kind: 'wait', why: 'the repitch is running' };
  const lastTopUp = topUp.at(-1);
  // A failed repitch used its allowance when it was queued: "Pitch again" is a REPITCH, which widens it (loopAllowance).
  if (lastTopUp?.status === 'FAILED' && !resumedFor(snap, `pitch-failed:${lastTopUp.id}`)) {
    return { kind: 'hold', hold: { kind: 'pitch', code: 'job-failed', key: `pitch-failed:${lastTopUp.id}`, message: `The episode's repitch failed after its retries: ${(lastTopUp.error ?? 'unknown error').slice(0, 400)}`, choices: [{ action: 'REPITCH', label: 'Pitch again' }, ...proceedChoice(live)] } };
  }
  if (canReplace && snap.episode.repitchesUsed < allowance.repitches) {
    const refused = channelRefusal(snap);
    if (refused) return { kind: 'hold', hold: cannotStartHold(refused, "the episode's repitch") };
    return { kind: 'act', action: { kind: 'REPITCH', want: REPITCH_WANT }, why: 'no pitched story is left to commission: pitch more for the theme' };
  }
  const why = !canReplace ? `its ${allowance.replacements} replacements are used` : `its ${allowance.repitches} ${allowance.repitches === 1 ? 'repitch is' : 'repitches are'} used and no pitched story is left`;
  // REPITCH widens both bounds: stories already pitched are commissioned first (§3.7), then a repitch. Say so.
  const pitchedLeft = snap.candidates.filter((c) => c.status === 'PITCHED' && c.projectId === null).length;
  return {
    kind: 'hold',
    hold: {
      kind: 'research',
      code: 'rounds-exhausted',
      key: `exhausted:${snap.episode.replacementsUsed}:${snap.episode.repitchesUsed}:${live}`,
      message: `The episode has ${live} of the ${snap.episode.storiesTarget} stories it tells, and ${why}`,
      choices: [{ action: 'REPITCH', label: pitchedLeft ? `More replacements: the ${pitchedLeft} pitched ${pitchedLeft === 1 ? 'story' : 'stories'} left first, then pitch more` : 'Pitch more stories' }, ...proceedChoice(live)],
      numbers: { live, target: snap.episode.storiesTarget, replacementsUsed: snap.episode.replacementsUsed, replacements: allowance.replacements, repitchesUsed: snap.episode.repitchesUsed, repitches: allowance.repitches },
    },
  };
}

// ── Applying it ──────────────────────────────────────────────────────────────

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

/** The research brief a commissioned story starts with (§6.1): its angle, its evidence notes and its rights cautions. */
function researchBrief(c: { angle: string; evidenceNotes: string; risks: unknown }): string[] {
  const risks = Array.isArray(c.risks) ? c.risks.filter((r): r is { kind: string; detail: string } => !!r && typeof r === 'object' && typeof (r as { detail?: unknown }).detail === 'string') : [];
  return [`Angle: ${c.angle}`, `Evidence: ${c.evidenceNotes}`, ...risks.map((r) => `Caution (${String(r.kind).toLowerCase().replace(/_/g, ' ')}): ${r.detail}`)];
}

/** Whether the episode is still as the decision saw it (its status, no hold): the precondition every apply re-checks under the locks. */
function unchanged(e: { status: EpisodeStatus; holdReason: string | null } | null, snap: EpisodeSnapshot): e is { status: EpisodeStatus; holdReason: string | null } {
  return !!e && e.status === snap.episode.status && e.holdReason === null;
}

/** The owner's notes at the stops of an episode made one story first (its episode notes, not dismissed), as brief lines. */
export async function episodeOwnerNotes(tx: Prisma.TransactionClient, episodeId: string): Promise<string[]> {
  const notes = await tx.reviewNote.findMany({ where: { targetKind: 'episode', targetRef: episodeId, status: { not: 'DISMISSED' } }, orderBy: { createdAt: 'asc' }, select: { text: true } });
  return notes.map((n) => ownerNoteLine(n.text)).slice(0, 12);
}

async function applyCommission(ctx: DirectorCtx, snap: EpisodeSnapshot, a: Extract<CommissionAction, { kind: 'COMMISSION' }>): Promise<Applied> {
  const live = liveStories(snap).length;
  const done = await ctx.db.$transaction(async (tx): Promise<Applied | { job: Job; projectId: string }> => {
    const e = await lockEpisode(tx, snap.episode.id);
    if (!e || !unchanged(e, snap)) return { wait: 'the episode changed meanwhile' };
    if (a.replacement && e.replacementsUsed !== snap.episode.replacementsUsed) return { wait: 'a replacement was made meanwhile' };
    const c = await tx.episodeCandidate.findUnique({ where: { id: a.candidateId } });
    if (!c || c.status !== 'PITCHED' || c.projectId) return { wait: `${a.candidateKey} was decided meanwhile` };
    const refused = await startRefusal(tx, e.frameProjectId);
    if (refused) return { hold: cannotStartHold(refused, `${c.candidateKey} "${c.title}"`) };
    const x = commitmentUsd({ kind: 'COMMISSION', storyCapUsd: Number(e.storyCapUsd) });
    const check = await canCommit(tx, e.id, x);
    if (!check.ok) return budgetShort(snap, check, `${c.candidateKey} "${c.title}"`, `commission:${c.candidateKey}`, live);
    // Made one story first (PILOT-SAFE-1): what the owner said about story 1 at its stops goes into this story's briefs.
    const ownerNotes = e.oneStoryFirst ? await episodeOwnerNotes(tx, e.id) : [];
    const project = await ctx.projects.createProject(
      { title: c.title.slice(0, 200), topic: c.premise.slice(0, 500), description: c.hook.slice(0, 5000) },
      DIRECTOR_ACTOR,
      {
        kind: 'EPISODE_STORY',
        episodeId: e.id,
        channelId: e.channelId,
        channelGuideId: e.channelGuideId,
        format: e.format,
        metadata: { researchBrief: researchBrief(c), episode: { episodeId: e.id, candidateKey: c.candidateKey }, ...(ownerNotes.length ? { ownerNotes } : {}) },
      },
      tx,
    );
    await tx.episodeCandidate.update({ where: { id: c.id }, data: { projectId: project.id, status: 'RESEARCHING' } });
    if (a.replacement) await tx.episode.update({ where: { id: e.id }, data: { replacementsUsed: { increment: 1 } } });
    const job = await ctx.projects.enqueueJob(project.id, { type: 'RESEARCH', input: {} }, DIRECTOR_ACTOR, tx);
    await tx.projectEvent.create({
      data: {
        projectId: e.frameProjectId,
        type: EPISODE_STORY_COMMISSIONED,
        message: `${a.replacement ? 'Replacement story' : 'Story'} ${c.candidateKey} "${c.title}" commissioned for research (up to ${x} USD)`.slice(0, 2000),
        data: json({ episodeId: e.id, candidateKey: c.candidateKey, candidateId: c.id, projectId: project.id, kind: 'COMMISSION', replacement: a.replacement, spread: a.spread, commitmentUsd: x, committedUsd: check.committedUsd }),
      },
    });
    return { job, projectId: project.id };
  });
  if (typeof done === 'string' || 'wait' in done || 'hold' in done) return done;
  await ctx.projects.jobQueued(done.job);
  ctx.logger.info({ episodeId: snap.episode.id, candidateKey: a.candidateKey, projectId: done.projectId, replacement: a.replacement }, 'the Director commissioned a story');
  return 'did';
}

async function applyReactivate(ctx: DirectorCtx, snap: EpisodeSnapshot, a: Extract<CommissionAction, { kind: 'REACTIVATE' }>): Promise<Applied> {
  const live = liveStories(snap).length;
  const done = await ctx.db.$transaction(async (tx): Promise<Applied> => {
    const e = await lockEpisode(tx, snap.episode.id);
    if (!e || !unchanged(e, snap)) return { wait: 'the episode changed meanwhile' };
    if (e.replacementsUsed !== snap.episode.replacementsUsed) return { wait: 'a replacement was made meanwhile' };
    const c = await tx.episodeCandidate.findUnique({ where: { id: a.candidateId } });
    if (!c || c.status !== 'RESERVE' || c.projectId !== a.projectId) return { wait: `${a.candidateKey} was decided meanwhile` };
    const channel = channelRefusal(snap);
    if (channel) return { hold: cannotStartHold(channel, `${c.candidateKey} "${c.title}"`) };
    const grants = (await grantsFor(tx, e.id)).get(a.projectId)?.usd ?? 0;
    const x = commitmentUsd({ kind: 'REACTIVATE', storyCapUsd: Number(e.storyCapUsd), spentUsd: await spentUsd(tx, a.projectId), grantsUsd: grants });
    const check = await canCommit(tx, e.id, x);
    if (!check.ok) return budgetShort(snap, check, `re-activating ${c.candidateKey} "${c.title}"`, `reactivate:${c.candidateKey}`, live);
    await tx.project.update({ where: { id: a.projectId }, data: { archivedAt: null } });
    await tx.episodeCandidate.update({ where: { id: c.id }, data: { status: 'ACCEPTED' } });
    await tx.episode.update({ where: { id: e.id }, data: { replacementsUsed: { increment: 1 } } });
    await tx.projectEvent.create({
      data: {
        projectId: e.frameProjectId,
        type: EPISODE_STORY_COMMISSIONED,
        message: `Story ${c.candidateKey} "${c.title}" re-activated from reserve (up to ${x} USD more)`.slice(0, 2000),
        data: json({ episodeId: e.id, candidateKey: c.candidateKey, candidateId: c.id, projectId: a.projectId, kind: 'REACTIVATE', replacement: true, spread: null, commitmentUsd: x, committedUsd: check.committedUsd }),
      },
    });
    return 'did';
  });
  if (done === 'did') ctx.logger.info({ episodeId: snap.episode.id, candidateKey: a.candidateKey, projectId: a.projectId }, 'the Director re-activated a story from reserve');
  return done;
}

async function applyRepitch(ctx: DirectorCtx, snap: EpisodeSnapshot, a: Extract<CommissionAction, { kind: 'REPITCH' }>): Promise<Applied> {
  const done = await ctx.db.$transaction(async (tx): Promise<Applied | { job: Pick<Job, 'id'> & Partial<Job>; created: boolean }> => {
    const e = await lockEpisode(tx, snap.episode.id);
    if (!e || !unchanged(e, snap)) return { wait: 'the episode changed meanwhile' };
    if (e.repitchesUsed !== snap.episode.repitchesUsed) return { wait: 'a repitch was made meanwhile' };
    const input: EpisodePitchJobInput = { episodeId: e.id, mode: 'TOP_UP', want: a.want };
    const ensured = await ctx.ensureJob({ projectId: e.frameProjectId, type: 'EPISODE_PITCH', input, key: { episodeId: e.id, mode: 'TOP_UP' } }, tx);
    if ('refused' in ensured) return { hold: cannotStartHold(ensured.refused, "the episode's repitch") };
    if (!ensured.created) return { wait: 'the repitch is queued' };
    await tx.episode.update({ where: { id: e.id }, data: { repitchesUsed: { increment: 1 } } });
    return ensured;
  });
  if (typeof done === 'string' || 'wait' in done || 'hold' in done) return done;
  await ctx.projects.jobQueued(done.job as Job);
  ctx.logger.info({ episodeId: snap.episode.id, jobId: done.job.id, want: a.want }, 'the Director asked for more stories (a repitch)');
  return 'did';
}

async function applyRetryResearch(ctx: DirectorCtx, a: Extract<CommissionAction, { kind: 'RETRY_RESEARCH' }>): Promise<Applied> {
  const refused = await startRefusal(ctx.db, a.projectId);
  if (refused) return { hold: cannotStartHold(refused, 'the story\'s research') };
  try {
    await ctx.projects.retryJob(a.jobId, DIRECTOR_ACTOR);
  } catch (err) {
    if (err instanceof ConflictError) return { wait: `the research cannot be retried: ${err.message}` };
    throw err;
  }
  return 'did';
}

async function applyEnsureResearch(ctx: DirectorCtx, a: Extract<CommissionAction, { kind: 'ENSURE_RESEARCH' }>): Promise<Applied> {
  const ensured = await ctx.ensureJob({ projectId: a.projectId, type: 'RESEARCH', input: {} });
  if ('refused' in ensured) return { hold: cannotStartHold(ensured.refused, "the story's research") };
  return ensured.created ? 'did' : { wait: 'its research is queued' };
}

export async function applyCommissioning(ctx: DirectorCtx, snap: EpisodeSnapshot, action: CommissionAction): Promise<Applied> {
  switch (action.kind) {
    case 'RECONCILE':
      return applyReconcile(ctx, action);
    case 'RETRY_RESEARCH':
      return applyRetryResearch(ctx, action);
    case 'ENSURE_RESEARCH':
      return applyEnsureResearch(ctx, action);
    case 'COMMISSION':
      return applyCommission(ctx, snap, action);
    case 'REACTIVATE':
      return applyReactivate(ctx, snap, action);
    case 'REPITCH':
      return applyRepitch(ctx, snap, action);
  }
}

export const commissioning: Handler<CommissionAction> = { decide: decideCommissioning, apply: applyCommissioning };
