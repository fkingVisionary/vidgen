import { statusIndex, type EpisodeStatus, type ProjectStatus, type RuntimeAction, type RuntimeCheck } from '@docengine/core';
import type { Job, Prisma, Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import { budgetCheck, stepEstimateUsd } from '../../budget.ts';
import { canCommit, commitmentUsd, episodeBudget } from '../budget.ts';
import { DIRECTOR_ACTOR, lockEpisode, startRefusal, type Applied, type CandidateSnap, type DirectorCtx, type EpisodeSnapshot, type HoldSpec } from '../director-ctx.ts';
import { candidatesByKey, memberOf, narratedOrLater, openMembers, promoteStandby, recordRuntimeCheck, releaseStory, standbyOf, writeOrderVersion, type ProductionView } from '../production-facts.ts';
import { centsUp, grantFor, grantedSince } from '../fix-routes.ts';
import { nextByRank } from '../replacements.ts';
import { proposeRunningOrder, type OrderStory } from '../running-order.ts';
import { tightenToSec } from '../runtime.ts';
import { budgetHold, EPISODE_STORY_COMMISSIONED, episodeOwnerNotes, liveStories } from './commissioning.ts';
import { cannotStartHold, ownerAnswer } from './common.ts';

/**
 * Carrying out a runtime check (docs/design/ANTHOLOGY_EPISODES.md §5.2, §5.6): what ORDERING (the ESTIMATE check) and
 * NARRATING (the MEASURED check) share. The check is recorded (EPISODE_RUNTIME_CHECKED, once by its key) in the
 * transaction that carries out its action, so a replay finds it done: a standby commissioned (or skipped and recorded:
 * Q2), the standby promoted, a story added (under canCommit: a story that does not fit holds the episode, `budget`),
 * the weakest story dropped. A tighten is recorded first and its revision asked for after the commit (the revision is
 * the project's own transaction); the step that decided it re-asks while the story's script, and the measure the
 * check was keyed on, are unchanged. A story storyboarded or rendered, or tightened once in the order version, is never
 * cut (notCut): the check tightens another or escalates.
 */

export type RuntimeActionStep = { kind: 'RUNTIME'; key: string; check: RuntimeCheck; wanted?: RuntimeAction };

/** A tighten the Director asks for: a story's script cut to `sec` (§5.2), its narration rewound first when it has one. */
export type TightenStep = { kind: 'TIGHTEN'; key: string; candidateKey: string; projectId: string; baseVersion: number; sec: number; floorSec: number; rewind: boolean };

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
const minutes = (s: number) => `${(s / 60).toFixed(1)} min`;

/**
 * Where a story's tighten starts from: its approved script, or its narration (rewound to its approved script first,
 * and narrated again after the revision, under the story's own cap). Never a story storyboarded or later: its render
 * stands for its narration (notCut).
 */
export const TIGHTEN_FROM: readonly ProjectStatus[] = ['SCRIPT_APPROVED', 'VOICE_GENERATING', 'VOICE_REVIEW', 'VOICE_COMPLETE'];

/**
 * Why a story's script is not cut for the runtime (null: it may be; a runtime check gives it as RuntimeStory.fixed):
 *   - it is storyboarded or rendered (past VOICE_COMPLETE, or its segment in the order in force RENDERED): a render
 *     stands for its narration, so cutting the script would throw the render away, and a finished story's spend is
 *     no longer what the episode committed;
 *   - it was chosen for a TIGHTEN once in this order version already (landed or refused): at most one tighten per story
 *     per order version, so a revision refused, or a narration that came back long again, never loops (KI-286).
 */
export function notCut(snap: EpisodeSnapshot, view: Pick<ProductionView, 'checks'>, c: CandidateSnap): string | null {
  const m = memberOf(snap, c);
  if (!m) return null;
  const at = m.status === 'FAILED' ? m.failedFromStatus : m.status;
  if (m.segmentStatus === 'RENDERED' || (at !== null && statusIndex(at) > statusIndex('VOICE_COMPLETE'))) return 'storyboarded or rendered already';
  const v = snap.episode.orderVersion;
  if (view.checks.some((r) => r.check.orderVersion === v && r.check.action === 'TIGHTEN' && r.check.target === c.key && !r.wanted)) return `chosen for a cut once in running order v${v} already`;
  return null;
}

/** What an over-the-window hold adds when stories could not be cut ('': every story could). */
export function notCutClause(snap: EpisodeSnapshot, view: Pick<ProductionView, 'checks'>, live: readonly CandidateSnap[]): string {
  const why = new Map<string, string[]>();
  for (const c of live) {
    const w = notCut(snap, view, c);
    if (w) why.set(w, [...(why.get(w) ?? []), c.key]);
  }
  return [...why]
    .map(([w, keys]) => (w.startsWith('chosen') ? `${keys.join(', ')} ${keys.length === 1 ? 'was' : 'were'} ${w}` : `${keys.join(', ')} ${keys.length === 1 ? 'is' : 'are'} ${w}, so ${keys.length === 1 ? 'its script is' : 'their scripts are'} not cut`))
    .join('; ');
}

/** Whether the episode is still as the decision saw it (its status, its order, no hold). */
function unchanged(e: { status: EpisodeStatus; holdReason: string | null; orderVersion: number } | null, snap: EpisodeSnapshot): boolean {
  return !!e && e.status === snap.episode.status && e.holdReason === null && e.orderVersion === snap.episode.orderVersion;
}

/** The scripts service is not wired: nothing can be written or tightened (a deployment wires it). */
export function scriptsMissingHold(what: string): HoldSpec {
  return { kind: 'config', code: 'config', key: 'director-scripts-missing', message: `The Director cannot ${what}: it has no script service wired. Restart the service with the episode wiring`, choices: [{ action: 'CONTINUE', label: 'Go on: it is wired now' }] };
}

/** The research brief a story commissioned as a standby starts with (as commissioning's). */
function researchBrief(c: { angle: string; evidenceNotes: string; risks: unknown }): string[] {
  const risks = Array.isArray(c.risks) ? c.risks.filter((r): r is { kind: string; detail: string } => !!r && typeof r === 'object' && typeof (r as { detail?: unknown }).detail === 'string') : [];
  return [`Angle: ${c.angle}`, `Evidence: ${c.evidenceNotes}`, ...risks.map((r) => `Caution (${String(r.kind).toLowerCase().replace(/_/g, ' ')}): ${r.detail}`)];
}

/** The hold a story the runtime needs, and the budget does not cover, sets (Q2): the owner raises the cap or goes on without it. */
export function addStoryHold(check: Parameters<typeof budgetHold>[0], key: string, live: number): HoldSpec {
  return budgetHold(check, 'one story more, which the runtime needs', `runtime-add:${key}`, live);
}

/**
 * Commissions the standby (§5.2) in the caller's transaction: the next pitched story by rank, its project and its
 * research, its candidate STANDBY, under canCommit. Returns the job (told to the queue after the commit), or why
 * none was commissioned: `budget` (Q2: skipped and recorded, no escalation) or `none` (no pitched story is left).
 */
async function commissionStandby(ctx: DirectorCtx, tx: Tx, snap: EpisodeSnapshot, e: { id: string; frameProjectId: string; channelId: string; channelGuideId: string; format: string; storyCapUsd: Prisma.Decimal }): Promise<{ job: Job; candidateKey: string } | 'budget' | 'none'> {
  const next = nextByRank(snap.candidates);
  if (!next) return 'none';
  const c = await tx.episodeCandidate.findUnique({ where: { id: next.id } });
  if (!c || c.status !== 'PITCHED' || c.projectId) return 'none';
  const x = commitmentUsd({ kind: 'COMMISSION', storyCapUsd: Number(e.storyCapUsd) });
  const check = await canCommit(tx, e.id, x);
  if (!check.ok) return 'budget';
  // "Make one story first" (PILOT-SAFE-1): the owner's notes on story 1 go into the standby's briefs too.
  const ownerNotes = snap.episode.oneStoryFirst ? await episodeOwnerNotes(tx, e.id) : [];
  const project = await ctx.projects.createProject(
    { title: c.title.slice(0, 200), topic: c.premise.slice(0, 500), description: c.hook.slice(0, 5000) },
    DIRECTOR_ACTOR,
    { kind: 'EPISODE_STORY', episodeId: e.id, channelId: e.channelId, channelGuideId: e.channelGuideId, format: e.format, metadata: { researchBrief: researchBrief(c), episode: { episodeId: e.id, candidateKey: c.candidateKey, standby: true }, ...(ownerNotes.length ? { ownerNotes } : {}) } },
    tx,
  );
  await tx.episodeCandidate.update({ where: { id: c.id }, data: { projectId: project.id, status: 'STANDBY' } });
  const job = await ctx.projects.enqueueJob(project.id, { type: 'RESEARCH', input: {} }, DIRECTOR_ACTOR, tx);
  await tx.projectEvent.create({
    data: {
      projectId: e.frameProjectId,
      type: EPISODE_STORY_COMMISSIONED,
      message: `Standby story ${c.candidateKey} "${c.title}" commissioned for research (up to ${x} USD): the estimated runtime is near the floor`.slice(0, 2000),
      data: json({ episodeId: e.id, candidateKey: c.candidateKey, candidateId: c.id, projectId: project.id, kind: 'STANDBY', replacement: false, spread: null, commitmentUsd: x, committedUsd: check.committedUsd }),
    },
  });
  return { job, candidateKey: c.candidateKey };
}

/** The weakest story's candidate, by key (null: not in the episode). */
const candidateOf = (snap: EpisodeSnapshot, key: string | null): CandidateSnap | null => (key ? (snap.candidates.find((c) => c.key === key) ?? null) : null);

/**
 * Records a runtime check and carries out its action (one transaction; a tighten's revision is asked for after it).
 * `stories` are the order's stories in playback order (a DROP at the measured check writes the next order version
 * from them without the dropped one, by code: no Judge, §5.6). Status changes it makes nudge the members.
 */
export async function applyRuntime(ctx: DirectorCtx, snap: EpisodeSnapshot, view: ProductionView, a: RuntimeActionStep, stories: readonly OrderStory[]): Promise<Applied> {
  const { check } = a;
  const status = snap.episode.status;
  const format = snap.episode.settings?.format;
  const live = liveStories(snap).length;
  const done = await ctx.db.$transaction(async (tx): Promise<Applied | { job: Job | null; moved: EpisodeStatus | null }> => {
    const e = await lockEpisode(tx, snap.episode.id);
    if (!e || !unchanged(e, snap)) return { wait: 'the episode changed meanwhile' };
    const at = { id: e.id, frameProjectId: e.frameProjectId };
    if (a.wanted) {
      // The owner chose to go on without the action the check wanted (a story the budget does not cover).
      return (await recordRuntimeCheck(tx, at, a.key, check, { wanted: a.wanted, note: 'the owner chose to go on without it' })) ? 'did' : { wait: 'the check is recorded already' };
    }
    switch (check.action) {
      case 'IN_WINDOW':
      case 'ESCALATE':
        return (await recordRuntimeCheck(tx, at, a.key, check)) ? 'did' : { wait: 'the check is recorded already' };
      case 'STANDBY': {
        const standby = await commissionStandby(ctx, tx, snap, e);
        const recorded = await recordRuntimeCheck(tx, at, a.key, check, typeof standby === 'string' ? { standby } : { note: `standby ${standby.candidateKey} commissioned` });
        if (!recorded) throw new ConflictError('The runtime check was recorded meanwhile');
        return typeof standby === 'string' ? 'did' : { job: standby.job, moved: null };
      }
      case 'PROMOTE_STANDBY': {
        const standby = standbyOf(snap);
        if (!standby || standby.key !== check.target || !(await promoteStandby(tx, snap, standby))) return { wait: 'the standby changed meanwhile' };
        await tx.episode.update({ where: { id: e.id }, data: { storiesTarget: { increment: 1 } } });
        await recordRuntimeCheck(tx, at, a.key, check, { note: `standby ${standby.key} promoted into the episode` });
        if (status === 'NARRATING') {
          await ctx.setStatus('NARRATING', 'ORDERING', `The measured runtime is ${minutes(check.totalSec)}, under the ${minutes(check.window.minSec)} floor: standby ${standby.key} joins the episode, and the running order is written and judged again`, tx);
          return { job: null, moved: 'ORDERING' };
        }
        return 'did';
      }
      case 'ADD_STORY': {
        const x = commitmentUsd({ kind: 'COMMISSION', storyCapUsd: Number(e.storyCapUsd) });
        const budget = await canCommit(tx, e.id, x);
        if (!budget.ok) return { hold: addStoryHold(budget, a.key, live) };
        await tx.episode.update({ where: { id: e.id }, data: { storiesTarget: { increment: 1 } } });
        await recordRuntimeCheck(tx, at, a.key, check, { note: `the episode tells ${e.storiesTarget + 1} stories now` });
        // ORDERING with every story at its approved script: back to COMMISSIONING (and SCRIPTING) as the design says.
        // After narration (NARRATING, or ORDERING come back from it) the stories are past SCRIPTING's step, so the
        // story is commissioned from ORDERING instead (it commissions while a slot is open: KI-281).
        const narrated = liveStories(snap).some((c) => { const m = memberOf(snap, c); return !!m && narratedOrLater(m); });
        const to: EpisodeStatus = status === 'ORDERING' && !narrated ? 'COMMISSIONING' : 'ORDERING';
        if (to !== status) {
          await ctx.setStatus(status, to, `The ${check.stage === 'ESTIMATE' ? 'estimated' : 'measured'} runtime is ${minutes(check.totalSec)}, under the ${minutes(check.window.minSec)} floor: one story more is commissioned (the episode tells ${e.storiesTarget + 1})`, tx);
          return { job: null, moved: to };
        }
        return 'did';
      }
      case 'DROP': {
        const c = candidateOf(snap, check.target);
        if (!c || !format) return { wait: 'the story to drop is not in the episode' };
        const why = `The ${check.stage === 'ESTIMATE' ? 'estimated' : 'measured'} runtime is ${minutes(check.totalSec)}, over the ${minutes(check.window.maxSec)} ceiling: the weakest story by commission score is dropped`;
        if (!(await releaseStory(tx, snap, at, c, { from: c.status, to: 'RESERVE', why, orderVersion: e.orderVersion, ledger: true }))) return { wait: `${c.key} changed meanwhile` };
        await tx.episode.update({ where: { id: e.id }, data: { storiesTarget: { decrement: 1 } } });
        await recordRuntimeCheck(tx, at, a.key, check, { note: `${c.key} dropped to reserve` });
        if (status === 'NARRATING') {
          // §5.6: a new order version by code (the order rules re-applied, no Judge), then PRODUCING.
          const rest = stories.filter((s) => s.candidateKey !== c.key);
          const next = proposeRunningOrder(rest, format, { orderVersion: e.orderVersion + 1 });
          if (!(await writeOrderVersion(tx, at, e.orderVersion, next.order, { reason: `${c.key} dropped for the measured runtime (the order rules re-applied by code)`, search: next.search, forbiddenPairs: [], candidates: candidatesByKey(snap) }))) throw new ConflictError('The running order moved meanwhile');
          await ctx.setStatus('NARRATING', 'PRODUCING', `${why}: running order v${e.orderVersion + 1} tells the other ${rest.length}, and the stories are produced now`, tx);
          return { job: null, moved: 'PRODUCING' };
        }
        return 'did';
      }
      case 'TIGHTEN': {
        const c = candidateOf(snap, check.target);
        const fact = check.target ? view.stories.get(check.target) : undefined;
        if (!c || !fact?.script || !format) return { wait: 'the story to tighten has no approved script' };
        const t = tightenToSec(check, format);
        if (t.floorHit) return { wait: 'the story cannot be cut that far' };
        const recorded = await recordRuntimeCheck(tx, at, a.key, check, { tighten: { projectId: fact.projectId, scriptId: fact.script.id, scriptVersion: fact.script.version, sec: t.sec } });
        return recorded ? 'did' : { wait: 'the check is recorded already' };
      }
      default:
        return { wait: `nothing to do for ${check.action}` };
    }
  });
  if (typeof done === 'string' || 'wait' in done || 'hold' in done) {
    if (done === 'did') ctx.logger.info({ episodeId: snap.episode.id, key: a.key, stage: check.stage, action: a.wanted ? `ESCALATE (wanted ${a.wanted})` : check.action, target: check.target }, 'the Director recorded a runtime check');
    return done;
  }
  if (done.job) await ctx.projects.jobQueued(done.job);
  if (done.moved) ctx.nudgeMembers(openMembers(snap), `the episode is ${done.moved.toLowerCase()}`);
  ctx.logger.info({ episodeId: snap.episode.id, key: a.key, stage: check.stage, action: check.action, target: check.target, moved: done.moved }, 'the Director carried out a runtime check');
  return 'did';
}

/**
 * A TIGHTEN the story's own cap does not cover (its spend and the estimate against its cap per story, with its grants).
 * Its choice names what the story is short of, to the cent (`grantUsd`): the owner's "go on" grants the story exactly
 * that (tightenGrantOwed). For a story that is an open member of the episode's budget alone (tightenShort).
 */
export function tightenBudgetHold(a: Pick<TightenStep, 'key' | 'candidateKey' | 'sec'>, b: { spentUsd: number; estimateUsd: number; capUsd: number; reason: string }): HoldSpec {
  const need = centsUp(b.spentUsd + b.estimateUsd - b.capUsd);
  return {
    kind: 'budget',
    code: 'budget',
    key: `story-grant:tighten:${a.key}:${a.candidateKey}:${b.capUsd}`,
    message: `${a.candidateKey}'s script is to be cut to ${a.sec} s for the runtime, and the story's budget does not cover it: ${b.reason}. Grant the story more to cut it`,
    choices: [{ action: 'CONTINUE', label: `Grant the story $${need.toFixed(2)} and cut it` }],
    numbers: { spentUsd: b.spentUsd, estimateUsd: b.estimateUsd, capUsd: b.capUsd, grantUsd: need },
  };
}

/**
 * KI-937: why a TIGHTEN its story's cap does not cover is refused where the story is not an open member of the
 * episode's budget (finished, set aside, or not in it). Nothing can be granted to such a story, so no hold offers a
 * "go on" for it: that hold came straight back at every tap.
 */
export const TIGHTEN_NOT_OPEN = "the story's budget does not cover it, and nothing can be granted to a story the episode is no longer making (it is finished or set aside)";

/**
 * A TIGHTEN its story's cap does not cover: the hold whose choice grants what it is short of (an open member of the
 * episode's budget), or the refusal (TIGHTEN_NOT_OPEN: a refusal as any tighten that cannot be made, counted towards
 * stuckHold).
 */
export function tightenShort(a: Pick<TightenStep, 'key' | 'candidateKey' | 'sec'>, b: { spentUsd: number; estimateUsd: number; capUsd: number; reason: string }, open: boolean): { hold: HoldSpec } | { refused: string } {
  return open ? { hold: tightenBudgetHold(a, b) } : { refused: TIGHTEN_NOT_OPEN };
}

/**
 * The owner's "go on" to a tighten budget hold whose choice names its amount: that amount, and when it was answered
 * (the caller grants it once: grantedSince). Null: not answered, or the hold names no amount.
 */
export function tightenGrantOwed(snap: Pick<EpisodeSnapshot, 'resumes'>, hold: HoldSpec): { grantUsd: number; answeredAt: Date } | null {
  const grantUsd = hold.numbers?.grantUsd ?? 0;
  const answer = grantUsd > 0 ? ownerAnswer(snap, hold.key, 'CONTINUE') : null;
  return answer ? { grantUsd, answeredAt: answer.createdAt } : null;
}

/**
 * Asks for a TIGHTEN's revision: the story's narration rewound to its approved script first when it has one, then "cut
 * to N s". Before anything moves: the story can start (startRefusal); its revision would be taken (the checks
 * reviseScript makes: an approved Story Engine 2.0 architecture, which the script tells); and the story's own cap
 * covers the revision and, when its narration is rewound, that narration made again (the SCRIPT and VOICE estimates,
 * as the Autopilot checks a member's step; `budget` when it does not). That hold's choice names what the story is short
 * of, to the cent, and the owner's "go on" grants the story exactly that for this cut (one answer, one grant, as QA's
 * budget holds; nothing else raises a story's cap from this hold, so a hold that only waited for it came straight back
 * at every "go on"). A refusal before the rewind throws no narration away. A refusal (here, or the project's own after
 * the rewind) is `refused:`, which the Director counts: the same refusal on DIRECTOR_STUCK_AFTER sweeps in a row holds
 * the episode (stuckHold).
 */
export async function applyTighten(ctx: DirectorCtx, snap: EpisodeSnapshot, a: TightenStep): Promise<Applied> {
  const scripts = ctx.deps.scripts;
  if (!scripts) return { hold: scriptsMissingHold(`tighten ${a.candidateKey}'s script`) };
  const refused = await startRefusal(ctx.db, a.projectId);
  if (refused) return { hold: cannotStartHold(refused, `the tightening of ${a.candidateKey}'s script`) };
  const m = snap.members.find((x) => x.projectId === a.projectId);
  const rewind = a.rewind && !!m && m.status !== 'SCRIPT_APPROVED';
  const cannot = (why: string): Applied => ({ wait: `refused: ${a.candidateKey}'s script cannot be tightened for the runtime: ${why}` });
  const approved = await ctx.db.storyArchitecture.findFirst({ where: { projectId: a.projectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true, version: true, engineVersion: true } });
  const base = await ctx.db.script.findUnique({ where: { projectId_version: { projectId: a.projectId, version: a.baseVersion } }, select: { storyId: true } });
  if (!approved) return cannot('it has no approved story architecture');
  if (approved.engineVersion !== 2) return cannot(`its architecture v${approved.version} was built by story engine 1, and a revision needs a Story Engine 2.0 one`);
  if (!base || base.storyId !== approved.id) return cannot(`its script v${a.baseVersion} tells an architecture that is no longer the approved one`);
  const member = (await episodeBudget(ctx.db, snap.episode.id)).members.find((x) => x.projectId === a.projectId);
  const capUsd = member?.capUsd ?? 0;
  const estimateUsd = (await stepEstimateUsd(ctx.db, a.projectId, 'SCRIPT')) + (rewind ? await stepEstimateUsd(ctx.db, a.projectId, 'VOICE') : 0);
  const budget = budgetCheck(member?.spentUsd ?? 0, estimateUsd, capUsd, `Cutting ${a.candidateKey}'s script${rewind ? ' and narrating it again' : ''}`, "the episode's cap per story");
  if (!budget.ok) {
    const stop = tightenShort(a, { spentUsd: budget.spentUsd, estimateUsd, capUsd, reason: budget.reason }, !!member?.open);
    if ('refused' in stop) return cannot(stop.refused);
    const { hold } = stop;
    // The owner's "go on" to this hold, with no grant booked for it since: the amount its choice named is granted (the
    // episode's cap checked under its lock), and the cut goes on. The grant raises the story's cap, and so the key.
    const owed = tightenGrantOwed(snap, hold);
    if (!owed || (await grantedSince(ctx.db, snap.episode.frameProjectId, hold.key, owed.answeredAt))) return { hold };
    const what = `cutting its script to ${a.sec} s for the runtime${rewind ? ' and narrating it again' : ''}`;
    const short = await grantFor(ctx, { projectId: a.projectId, usd: owed.grantUsd, to: a.candidateKey, what, holdKey: hold.key, lockEpisode });
    if (short) return { hold: short };
  }
  const brief = `Cut this script to ${a.sec} seconds or less: the episode runs over its runtime window. Keep the hook, the payoff and every key claim; cut repetition and the least needed detail first. Do not go below ${a.floorSec} seconds.`;
  try {
    if (rewind) await scripts.rewind(a.projectId, { to: 'SCRIPT_APPROVED', reason: `The episode's Director tightens the script to ${a.sec} s for the runtime: its narration is made again after` }, DIRECTOR_ACTOR);
    await scripts.reviseScript(a.projectId, { baseVersion: a.baseVersion, brief }, DIRECTOR_ACTOR);
  } catch (err) {
    if (err instanceof ConflictError) return cannot(err.message);
    throw err;
  }
  ctx.logger.info({ episodeId: snap.episode.id, candidateKey: a.candidateKey, projectId: a.projectId, sec: a.sec, estimateUsd }, "the Director asked for a story's script to be tightened");
  return 'did';
}

/**
 * The TIGHTEN a recorded check asked for and that has not happened yet (null: none): the check's story still has the
 * script the check cut (same id), is not being revised (no job running, not in its script phase), is not rendered (its
 * segment in the order in force is not RENDERED), and is at a status a revision starts from (`from`: TIGHTEN_FROM; or
 * SCRIPT_APPROVED alone, where a story rewound for its tighten has its revision asked again).
 */
export function pendingTighten(snap: EpisodeSnapshot, view: ProductionView, keys: readonly string[], from: readonly string[], format: NonNullable<EpisodeSnapshot['episode']['settings']>['format']): TightenStep | null {
  for (const key of keys) {
    const r = view.checks.filter((c) => c.key === key).at(-1);
    if (!r || r.check.action !== 'TIGHTEN' || !r.tighten || r.wanted) continue;
    const c = candidateOf(snap, r.check.target);
    const m = c ? memberOf(snap, c) : null;
    const fact = c ? view.stories.get(c.key) : undefined;
    if (!c || !m || m.archived || fact?.script?.id !== r.tighten.scriptId) continue;
    if (m.activeJobs.length || m.segmentStatus === 'RENDERED' || !from.includes(m.status)) continue;
    const t = tightenToSec(r.check, format);
    return { kind: 'TIGHTEN', key, candidateKey: c.key, projectId: m.projectId, baseVersion: r.tighten.scriptVersion, sec: r.tighten.sec, floorSec: t.floorSec, rewind: m.status !== 'SCRIPT_APPROVED' };
  }
  return null;
}
