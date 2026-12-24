import { EPISODE_LOOPS, type AutonomyLevel, type JudgeFix, type JudgeRisk } from '@docengine/core';
import type { Judgement, Prisma, Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import { z } from 'zod';
import { STEP_ESTIMATES_USD, budgetCheck, spentUsd } from '../../budget.ts';
import { JudgeUnavailableError } from '../../judge.ts';
import { EPISODE_PACKAGING_LEASE_MS } from '../../packaging.ts';
import { EPISODE_BUDGET_GRANTED, frameCapUsd } from '../budget.ts';
import { lockEpisode, type Applied, type Decision, type DirectorCtx, type EpisodeSnapshot, type HoldSpec } from '../director-ctx.ts';
import { FINAL_ARTIFACT_KIND, FINAL_GATE, TOO_LARGE_PREFIX, buildFinalDigest, finalArtifact, tooLargeSummary } from '../final-artifact.ts';
import { EPISODE_PACKAGING_ESTIMATE_USD, RENDER_AGAIN_IS_YOURS, centsUp, fixesFromJudge, fixesFromQa, grantFor, planRoutes, recordJudgementRow, rendersAgain, sendBackAllowed, startFix, unmendableQa, type FixPlan, type QaBlocking } from '../fix-routes.ts';
import { applyFix, fixDecision, grantAnswer, jobsOf, liveJob, loadFinish, manifestOf, newestCut, type CutState, type FinishState, type FixAction } from './assembling.ts';
import { cannotStartHold, resumedFor } from './common.ts';
import { watched } from './waiting.ts';

/**
 * QA (docs/design/ANTHOLOGY_EPISODES.md §9, §10): the newest cut's QA, its package and its FINAL verdict, in that
 * order (§9.4), each looked for before it is asked for.
 *
 *  1. EPISODE_QA on the READY cut (one job a cut; a job that fails holds the episode, job-failed). The rerun rule: a
 *     report whose every blocking finding targets QA (the vision review is not complete) runs QA again, at most
 *     EPISODE_LOOPS.qaReruns times, then holds (qa, rounds-exhausted). `vision-review-budget` holds the episode
 *     (budget): running QA again as it is changes nothing.
 *  2. The FINAL pre-check, part one: blocking QA findings send the cut back by their targets (a pre-check SEND_BACK
 *     judgement of the Director's own, the cut REJECTED rejected_by 'qa', the fix started: fix-routes.ts) while the
 *     send-backs last (EPISODE_LOOPS.finalSendBacks); after them the cut is packaged and goes to Gate 2 with its
 *     faults. Faults whose fix renders a picture again (a story's, or the presenter's parts: rendersAgain) are never
 *     sent back by the Director: the cut is packaged and goes to Gate 2 with them, a re-render being the owner's to ask
 *     for (SW-049); the owner's rejection there routes them. A finding on the cut as a whole that a re-encode does not mend (runtime, coverage, captions, duration,
 *     the master's loudness: unmendableQa) is never sent back: the cut is packaged and goes to Gate 2 with it named,
 *     spending no send-back.
 *  3. Packaging (Q9): the frame's cap against its spend first (frameCapUsd: packaging has no check of its own; over
 *     it, a budget hold whose "go on" grants the frame what packaging needs); then Packager.packageEpisode, the lease
 *     renewed first (a 409 while another run pays for the cut: wait).
 *  4. The pre-check, part two: a package short of two titles or a thumbnail after the pays-off check (§10.4) sends
 *     PACKAGE back (rejected_by 'judge').
 *  5. The FINAL verdict: the digest (final-artifact.ts; too large: a FINAL judgement ESCALATE of the Director's own
 *     and a hold, KI-112), the judgement looked for under the lease, then Judge.judge(frame, EPISODE_FINAL) with the
 *     lease renewed right before. PASS → AWAITING_APPROVAL. SEND_BACK → the fix routes while the send-backs last
 *     and no route renders a picture again (SW-049), else Gate 2 with the faults. ESCALATE → Gate 2 with the Judge's words, except the Judge's own budget refusal
 *     (COST_OVERRUN): held, and judged again after a grant to the frame (KI-121).
 */

export { EPISODE_PACKAGING_ESTIMATE_USD };
/** Packaging runs of one cut that may fail (each may have paid its call) before the owner is told; each "go on" allows one more. */
export const MAX_PACKAGE_TRIES = 3;
/**
 * What one QA's vision review may cost (USD): @docengine/episode-media's DEFAULT_MAX_REVIEW_COST_USD (no deployment
 * sets another; the judge package does not depend on episode-media, and assembly.int.test.ts checks the two agree).
 */
export const QA_REVIEW_CEILING_USD = 1;
/** The ProjectEvent (on the frame project) of a packaging run the Director asked for that failed, or that the Packager refused (409). */
export const EPISODE_PACKAGING_FAILED = 'EPISODE_PACKAGING_FAILED';
export const EpisodePackagingFailedData = z.looseObject({ episodeId: z.string(), cutId: z.string(), cutVersion: z.number().int(), error: z.string(), refused: z.boolean() });

export type QaAction =
  | FixAction
  | { type: 'qa'; cutId: string; grantUsd?: number; holdKey?: string }
  | { type: 'package'; cutId: string; grantUsd?: number; holdKey?: string }
  | { type: 'reject'; cutId: string; by: 'qa' | 'judge'; plan: FixPlan; precheck: { summary: string; fixes: JudgeFix[] } | null }
  | { type: 'judge'; cutId: string; again: boolean; grantUsd?: number; holdKey?: string }
  | { type: 'gate2'; cutId: string; reason: string; judgementId: string | null; faults: { summary: string; fixes: JudgeFix[] } | null };

export interface QaReportState {
  id: string;
  blocking: QaBlocking[];
  reviewDone: boolean;
}

export interface QaExtra extends FinishState {
  report: QaReportState | null;
  judgement: Pick<Judgement, 'id' | 'verdict' | 'summary' | 'score' | 'precheck' | 'fixes' | 'risks' | 'createdAt'> | null;
  /** The newest cut's package (null: none yet). */
  package: { shortfall: string | null } | null;
  /** Whether the Director can package and judge (its Packager and Judge are wired). */
  packager: boolean;
  judge: boolean;
  frame: { capUsd: number; spentUsd: number };
  /** The newest grant to the frame (KI-121: a FINAL refused for its budget is judged again after one). */
  frameGrantAt: Date | null;
  /** The newest cut's packaging runs that failed (each may have paid), the last one's error, and since when the Packager refuses (409; null: it does not). */
  packaging: { failures: number; lastError: string | null; refusedSince: Date | null };
}

const QaItem = z.looseObject({ check: z.string(), target: z.string(), segmentKey: z.string().nullish(), detail: z.string().optional(), message: z.string().optional() });
const QaDoc = z.looseObject({ blockingErrors: z.array(QaItem), review: z.looseObject({ status: z.string() }).optional() });

export async function loadQa(ctx: DirectorCtx, snap: EpisodeSnapshot): Promise<QaExtra> {
  const s = await loadFinish(ctx.db, snap);
  const cut = newestCut(s);
  const frame = snap.episode.frameProjectId;
  const row = cut ? await ctx.db.qaReport.findUnique({ where: { episodeCutId_qaVersion: { episodeCutId: cut.id, qaVersion: 'episode-qa.1' } }, select: { id: true, findings: true } }) : null;
  const doc = row ? QaDoc.safeParse(row.findings) : null;
  const report: QaReportState | null = row
    ? { id: row.id, blocking: (doc?.success ? doc.data.blockingErrors : []).map((b) => ({ check: b.check, target: b.target, segmentKey: b.segmentKey ?? null, detail: b.detail ?? b.message ?? '' })), reviewDone: doc?.success ? doc.data.review?.status === 'done' : false }
    : null;
  const judgement = cut ? await ctx.judgementFor(frame, FINAL_GATE, cut.id) : null;
  const pkg = cut && ctx.deps.packager ? await ctx.deps.packager.forEpisodeCut(cut.id) : null;
  const grant = await ctx.db.projectEvent.findFirst({ where: { projectId: frame, type: EPISODE_BUDGET_GRANTED, data: { path: ['projectId'], equals: frame } }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
  const tries = cut ? (await ctx.db.projectEvent.findMany({ where: { projectId: frame, type: EPISODE_PACKAGING_FAILED, data: { path: ['cutId'], equals: cut.id } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { data: true, createdAt: true } })).map((e) => ({ ...EpisodePackagingFailedData.parse(e.data), at: e.createdAt })) : [];
  const failed = tries.filter((t) => !t.refused);
  const last = tries.at(-1);
  return {
    packaging: { failures: failed.length, lastError: failed.at(-1)?.error ?? null, refusedSince: last?.refused ? last.at : null },
    ...s,
    report,
    judgement,
    package: pkg ? { shortfall: pkg.shortfall } : null,
    packager: !!ctx.deps.packager,
    judge: !!ctx.deps.judge,
    frame: { capUsd: await frameCapUsd(ctx.db, ctx.episodeId), spentUsd: await spentUsd(ctx.db, frame) },
    frameGrantAt: grant?.createdAt ?? null,
  };
}

/** A cut's state in the owner's words. */
const CUT_WORDS: Readonly<Record<CutState['status'], string>> = { ASSEMBLING: 'still being assembled', READY: 'ready', REJECTED: 'sent back', APPROVED: 'approved', FAILED: 'failed' };

const fixesOfPlan = (plan: FixPlan): JudgeFix[] =>
  plan.routes.flatMap((r) => (r.kind === 'PACKAGE' || r.kind === 'ASSEMBLY' ? [{ target: r.kind, instruction: r.instructions.join(' · ').slice(0, 1500) }] : r.segments.map((k) => ({ target: k, instruction: r.instructions.join(' · ').slice(0, 1500) })))).slice(0, 12);
const costOverrun = (risks: unknown) => Array.isArray(risks) && risks.some((r) => (r as JudgeRisk | null)?.flag === 'COST_OVERRUN');
const usd = (n: number) => `$${n.toFixed(2)}`;

/** KI-937: what one more run of QA may cost at most (its vision review, its only paid call), as its choice says it. */
const QA_AGAIN_PRICE = ` (up to ${usd(QA_REVIEW_CEILING_USD)})`;

/**
 * KI-937 (H3): the choice beside "run QA again" on a hold about the vision review, which a run of QA may never clear
 * (the review has no price, or does not fit its own ceiling; its provider keeps failing): the cut goes on to its
 * packaging, the Judge and Gate 2 without the review, and its owner watches all of it.
 */
const WITHOUT_REVIEW = { action: 'PROCEED', label: 'Go to approval without it: I will watch the whole video myself' } as const;
const REVIEW_HOLDS = ['qa-budget:', 'qa-reruns:'] as const;

/** The owner's "go to approval without it" to a hold about this cut's vision review (null: not chosen). */
export function reviewWaived(snap: Pick<EpisodeSnapshot, 'resumes'>, cutId: string) {
  return snap.resumes.filter((r) => r.action === 'PROCEED' && !!r.escalationKey && REVIEW_HOLDS.some((p) => r.escalationKey!.startsWith(`${p}${cutId}:`))).at(-1) ?? null;
}

/** What a cut that goes to Gate 2 without its vision review says of it (its status change keeps it). */
const UNREVIEWED = 'QA did not finish its look at the pictures: the whole video is to be watched before it is approved';

export function decideQa(snap: EpisodeSnapshot, x: QaExtra): Decision<QaAction> {
  const fix = fixDecision(snap, x, 'QA');
  if (fix) return fix;
  const m = manifestOf(x);
  if ('missing' in m) return { kind: 'status', to: 'PRODUCING', reason: `The cut no longer stands for the episode: ${m.missing}. It goes back to production` };
  const cut = newestCut(x);
  if (!cut || cut.manifestHash !== m.hash || cut.status !== 'READY') return { kind: 'status', to: 'ASSEMBLING', reason: cut && cut.manifestHash === m.hash ? `Cut v${cut.version} is ${CUT_WORDS[cut.status]}: it is assembled first` : 'The segments changed since the newest cut: a new cut is assembled' };
  const j = x.judgement;
  if (j) return decideVerdict(snap, x, cut, j);

  // 1. QA.
  if (liveJob(x, 'EPISODE_QA', cut.id)) return { kind: 'wait', why: `QA reviews cut v${cut.version}` };
  const qaJobs = jobsOf(x, 'EPISODE_QA', cut.id);
  const runQa = (why: string): Decision<QaAction> => ({ kind: 'act', action: { type: 'qa', cutId: cut.id }, why });
  if (!x.report) {
    const last = qaJobs.at(-1);
    // KI-937 (M2): a QA job that finished with no report the Director can read is a failed check, like one that failed:
    // the owner is asked, never a wait that nothing ends.
    if (last?.status === 'FAILED' || last?.status === 'CANCELLED' || last?.status === 'SUCCEEDED') {
      const how = last.status === 'SUCCEEDED' ? 'finished without a report that can be read' : last.error ? `failed (${last.error.slice(0, 400)})` : last.status === 'CANCELLED' ? 'was stopped' : 'failed without saying why';
      const hold: HoldSpec = { kind: 'job-failed', code: 'job-failed', key: `qa-failed:${last.id}`, message: `The QA of cut v${cut.version} ${how}: the cut is not judged without it`, choices: [{ action: 'CONTINUE', label: `Run QA again${QA_AGAIN_PRICE}` }] };
      return resumedFor(snap, hold.key) ? runQa('QA again, as the owner chose') : { kind: 'hold', hold };
    }
    return runQa(`QA of cut v${cut.version}`);
  }
  const blocking = x.report.blocking;
  const budgetFinding = blocking.find((b) => b.check === 'vision-review-budget');
  // KI-937 (H3): the owner chose to go on without the vision review: the holds about it are not set again for this cut.
  const waived = !!reviewWaived(snap, cut.id);
  if (budgetFinding && !waived) {
    // The review is held to its own ceiling and to the frame's cap: a grant to the frame makes room when the frame's cap
    // is what binds (one answer, one grant); otherwise the ceiling or the model's price has to change first.
    const key = `qa-budget:${cut.id}:${qaJobs.length}`;
    const need = centsUp(x.frame.spentUsd + QA_REVIEW_CEILING_USD - x.frame.capUsd);
    const detail = `QA could not make the vision review of cut v${cut.version} in full: ${budgetFinding.detail.slice(0, 500)}`;
    if (need > 0) {
      const hold: HoldSpec = { kind: 'budget', code: 'budget', key, message: detail, choices: [{ action: 'CONTINUE', label: `Grant the frame ${usd(need)} and run QA again` }, WITHOUT_REVIEW], numbers: { spentUsd: x.frame.spentUsd, capUsd: x.frame.capUsd, reviewCeilingUsd: QA_REVIEW_CEILING_USD, grantUsd: need } };
      return grantAnswer(snap, x, key) ? { kind: 'act', action: { type: 'qa', cutId: cut.id, grantUsd: need, holdKey: key }, why: `grant the frame ${usd(need)} and run QA of cut v${cut.version} again` } : { kind: 'hold', hold };
    }
    const hold: HoldSpec = {
      kind: 'budget',
      code: 'budget',
      key,
      message: `${detail}. The frame can afford the review (${usd(x.frame.spentUsd)} spent of its ${usd(x.frame.capUsd)}), so a grant changes nothing: the review's own ceiling (${usd(QA_REVIEW_CEILING_USD)} a QA run) or the QA model's price has to change first`,
      choices: [{ action: 'CONTINUE', label: `Run QA again: the review's ceiling or the model's price was changed${QA_AGAIN_PRICE}` }, WITHOUT_REVIEW],
      numbers: { spentUsd: x.frame.spentUsd, capUsd: x.frame.capUsd, reviewCeilingUsd: QA_REVIEW_CEILING_USD },
    };
    return resumedFor(snap, key, 'CONTINUE') ? runQa('QA again after the budget hold') : { kind: 'hold', hold };
  }
  if (!waived && blocking.length && blocking.every((b) => b.target === 'QA')) {
    if (qaJobs.length <= EPISODE_LOOPS.qaReruns) return runQa(`the vision review of cut v${cut.version} is not complete: QA again (${qaJobs.length} of ${EPISODE_LOOPS.qaReruns} reruns)`);
    const hold: HoldSpec = { kind: 'qa', code: 'rounds-exhausted', key: `qa-reruns:${cut.id}:${qaJobs.length}`, message: `The vision review of cut v${cut.version} is still not complete after ${qaJobs.length} runs of QA: ${blocking[0]!.detail.slice(0, 400)}`, choices: [{ action: 'CONTINUE', label: `Run QA once more${QA_AGAIN_PRICE}` }, WITHOUT_REVIEW], numbers: { runs: qaJobs.length, reruns: EPISODE_LOOPS.qaReruns } };
    return resumedFor(snap, hold.key, 'CONTINUE') ? runQa('QA once more, as the owner chose') : { kind: 'hold', hold };
  }

  // 2. The pre-check: blocking QA findings.
  const allowed = sendBackAllowed(x.cuts);
  const faults = fixesFromQa(blocking);
  const unmendable = unmendableQa(blocking);
  const qaPlan = faults.length ? planRoutes(faults, x.segments) : null;
  // A fault that needs a picture rendered again is the owner's (SW-049): the cut goes on to Gate 2 with it.
  const yours = !!qaPlan && rendersAgain(qaPlan);
  if (qaPlan?.routes.length && allowed && !yours) {
    const fixes = fixesOfPlan(qaPlan);
    return { kind: 'act', action: { type: 'reject', cutId: cut.id, by: 'qa', plan: qaPlan, precheck: { summary: `QA found ${faults.length} blocking fault(s) in cut v${cut.version}: ${faults.map((f) => `${f.target} ${f.instruction}`).join('; ')}`.slice(0, 1800), fixes } }, why: `QA's blocking findings send cut v${cut.version} back` };
  }

  // 3. Packaging: at most MAX_PACKAGE_TRIES runs that fail (each "go on" one more), within the frame's cap.
  if (!x.package) {
    if (!x.packager) return { kind: 'wait', why: 'the cut is packaged before the final review, and no Packager is wired to the Director' };
    const { failures, lastError } = x.packaging;
    if (failures >= MAX_PACKAGE_TRIES) {
      const key = `package-failed:${cut.id}:${failures}`;
      const hold: HoldSpec = { kind: 'job-failed', code: 'job-failed', key, message: `Cut v${cut.version} could not be packaged: ${failures} tries failed, and each may have paid for its call to the Packager. The last: ${(lastError ?? 'it stopped without saying why').slice(0, 500)}`, choices: [{ action: 'CONTINUE', label: `Package it once more (about ${usd(EPISODE_PACKAGING_ESTIMATE_USD)})` }], numbers: { tries: failures } };
      if (!resumedFor(snap, key)) return { kind: 'hold', hold };
    }
    const check = budgetCheck(x.frame.spentUsd, EPISODE_PACKAGING_ESTIMATE_USD, x.frame.capUsd, 'Packaging the episode', "the frame's reserve and its grants");
    if (check.ok) return { kind: 'act', action: { type: 'package', cutId: cut.id }, why: `package cut v${cut.version}` };
    const key = `package-budget:${cut.id}`;
    const need = centsUp(x.frame.spentUsd + EPISODE_PACKAGING_ESTIMATE_USD - x.frame.capUsd);
    const hold: HoldSpec = { kind: 'budget', code: 'budget', key, message: `${check.reason}: cut v${cut.version} is not packaged`, choices: [{ action: 'CONTINUE', label: `Grant the frame ${usd(need)} and package it` }], numbers: { spentUsd: x.frame.spentUsd, capUsd: x.frame.capUsd, estimateUsd: EPISODE_PACKAGING_ESTIMATE_USD } };
    return grantAnswer(snap, x, key) ? { kind: 'act', action: { type: 'package', cutId: cut.id, grantUsd: need, holdKey: key }, why: `grant the frame ${usd(need)} and package cut v${cut.version}` } : { kind: 'hold', hold };
  }

  // 4. The pre-check: the package's shortfall after the pays-off check.
  if (x.package.shortfall && allowed) {
    const plan = planRoutes([{ target: 'PACKAGE', kind: null, instruction: x.package.shortfall }], x.segments);
    return { kind: 'act', action: { type: 'reject', cutId: cut.id, by: 'judge', plan, precheck: { summary: `The package of cut v${cut.version} falls short of the final review: ${x.package.shortfall}`.slice(0, 1800), fixes: fixesOfPlan(plan) } }, why: `cut v${cut.version}'s package falls short: send PACKAGE back` };
  }
  if (faults.length || unmendable.length || x.package.shortfall) {
    const listed = [...faults.map((f) => `${f.target}: ${f.instruction}`), ...unmendable.map((b) => `${b.target}: ${b.check}: ${b.detail}`), ...(x.package.shortfall ? [`PACKAGE: ${x.package.shortfall}`] : [])];
    const why = yours ? `its faults: ${RENDER_AGAIN_IS_YOURS}` : faults.length || x.package.shortfall ? 'its faults (the send-backs are used up)' : 'faults no fix of the Director\'s mends (a new cut of the same segments would have them too)';
    const summary = `Cut v${cut.version} goes to Gate 2 with ${why}${waived ? ` (${UNREVIEWED})` : ''}: ${listed.join('; ')}`.slice(0, 1800);
    return { kind: 'act', action: { type: 'gate2', cutId: cut.id, reason: summary, judgementId: null, faults: { summary, fixes: listed.slice(0, 12).map((l) => ({ target: l.split(':')[0]!, instruction: l.slice(0, 1500) })) } }, why: 'Gate 2 with the faults' };
  }

  // 5. The FINAL verdict.
  if (!x.judge) return { kind: 'wait', why: 'the final review needs the Judge, and none is wired to the Director' };
  // KI-937 (M1): the Judge could not answer and the owner chose to watch the cut themselves: it goes to Gate 2
  // unjudged, and its judgement row says so (Gate 2 reads one of every cut).
  if (resumedFor(snap, judgeUnavailableKey(cut.id), 'PROCEED')) {
    const summary = `The Judge could not answer for cut v${cut.version}, so it was not judged: you chose to watch it yourself${waived ? `. ${UNREVIEWED}` : ''}`;
    return { kind: 'act', action: { type: 'gate2', cutId: cut.id, reason: summary, judgementId: null, faults: { summary, fixes: [] } }, why: 'Gate 2 unjudged, as the owner chose' };
  }
  return { kind: 'act', action: { type: 'judge', cutId: cut.id, again: false }, why: `the final review of cut v${cut.version}` };
}

const judgeUnavailableKey = (cutId: string) => `final-judge:${cutId}`;

/**
 * What the Judge's refused final review was reckoned to cost, from its refusal's own words ("… (about $0.25) would
 * take …": budgetCheck), else the Judge's usual call.
 */
function judgeCostSaid(summary: string): number {
  const n = Number(/\(about \$(\d+(?:\.\d+)?)\)/.exec(summary)?.[1]);
  return Number.isFinite(n) && n > 0 ? n : STEP_ESTIMATES_USD.JUDGE;
}

function decideVerdict(snap: EpisodeSnapshot, x: QaExtra, cut: CutState, j: NonNullable<QaExtra['judgement']>): Decision<QaAction> {
  const scored = j.score !== null ? ` (${j.score.toFixed(1)}/10)` : '';
  // KI-937 (H3): a cut whose vision review its owner went on without says so where its move to Gate 2 is kept.
  const unreviewed = reviewWaived(snap, cut.id) && !j.summary.includes(UNREVIEWED) ? `. ${UNREVIEWED}` : '';
  const gate2 = (reason: string): Decision<QaAction> => ({
    kind: 'act',
    action: { type: 'gate2', cutId: cut.id, reason: unreviewed ? `${reason.slice(0, 1800 - unreviewed.length).replace(/[.\s]+$/, '')}${unreviewed}` : reason.slice(0, 1800), judgementId: j.id, faults: null },
    why: 'Gate 2',
  });
  if (j.verdict === 'PASS') return gate2(`The Judge passed cut v${cut.version}${scored}: ${j.summary}`);
  if (j.verdict === 'SEND_BACK') {
    const { items, unroutable } = fixesFromJudge((Array.isArray(j.fixes) ? j.fixes : []) as JudgeFix[]);
    const plan = planRoutes(items, x.segments, { unroutable });
    const yours = rendersAgain(plan);
    if (plan.routes.length && sendBackAllowed(x.cuts) && !yours) return { kind: 'act', action: { type: 'reject', cutId: cut.id, by: 'judge', plan, precheck: null }, why: `the Judge sent cut v${cut.version} back` };
    return gate2(`The Judge would send cut v${cut.version} back${scored}, but ${yours ? RENDER_AGAIN_IS_YOURS : plan.routes.length ? 'the send-backs are used up' : 'its fixes name nothing the Director can route'}: ${j.summary}`);
  }
  // ESCALATE.
  if (j.precheck && j.summary.startsWith(TOO_LARGE_PREFIX)) {
    const hold: HoldSpec = { kind: 'final', code: 'judge-escalated', key: `final-digest:${cut.id}`, message: j.summary, choices: [{ action: 'CONTINUE', label: "Take it to Gate 2: I'll watch it myself" }] };
    return resumedFor(snap, hold.key) ? gate2(`Cut v${cut.version} goes to Gate 2 unjudged: ${j.summary}`) : { kind: 'hold', hold };
  }
  if (costOverrun(j.risks)) {
    const key = `final-budget:${j.id}`;
    if (x.frameGrantAt && x.frameGrantAt > j.createdAt) return { kind: 'act', action: { type: 'judge', cutId: cut.id, again: true }, why: `the frame was granted more since the Judge was refused for its budget: judge cut v${cut.version} again (KI-121)` };
    // KI-937: the grant is what the review is short of, as its refusal priced it (the frame's spend and that price,
    // less its cap), to the cent; the Judge's usual call where that cannot be worked out. The choice names it, and the
    // owner's "go on" grants exactly that.
    const short = centsUp(x.frame.spentUsd + judgeCostSaid(j.summary) - x.frame.capUsd);
    const need = short > 0 ? short : STEP_ESTIMATES_USD.JUDGE;
    if (grantAnswer(snap, x, key)) return { kind: 'act', action: { type: 'judge', cutId: cut.id, again: true, grantUsd: need, holdKey: key }, why: `grant the frame ${usd(need)} for the Judge's call and judge cut v${cut.version} again (KI-121)` };
    return { kind: 'hold', hold: { kind: 'budget', code: 'budget', key, message: `The Judge's final review of cut v${cut.version} does not fit the frame's budget: ${j.summary}`.slice(0, 900), choices: [{ action: 'CONTINUE', label: `Grant the frame ${usd(need)} and judge it again` }], numbers: { capUsd: x.frame.capUsd, spentUsd: x.frame.spentUsd, grantUsd: need } } };
  }
  return gate2(`The Judge escalated cut v${cut.version} to you${scored}: ${j.summary}`);
}

/** Grants the frame `usd` as the owner's answer to the hold `holdKey` (one answer, one grant): a budget hold when the episode cannot afford it. */
const grantFrame = (ctx: DirectorCtx, snap: EpisodeSnapshot, usdAmount: number, what: string, holdKey: string): Promise<HoldSpec | null> =>
  grantFor(ctx, { projectId: snap.episode.frameProjectId, usd: usdAmount, to: 'the frame', what, holdKey, lockEpisode });

async function finalBase(ctx: DirectorCtx, snap: EpisodeSnapshot, cut: { id: string; version: number }) {
  const rubric = await ctx.deps.judge!.rubric(snap.episode.frameProjectId, FINAL_GATE);
  const channel = await ctx.db.channel.findUnique({ where: { id: snap.episode.channelId }, select: { status: true, autonomyLevel: true } });
  const level: AutonomyLevel = channel?.status === 'ACTIVE' ? channel.autonomyLevel : 'L0';
  const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;
  return {
    level,
    row: (verdict: 'SEND_BACK' | 'ESCALATE', summary: string, fixes: JudgeFix[]) => ({
      projectId: snap.episode.frameProjectId,
      gate: FINAL_GATE,
      artifactKind: FINAL_ARTIFACT_KIND,
      artifactId: cut.id,
      artifactVersion: cut.version,
      rubricVersion: rubric.version,
      rubric: json(rubric),
      autonomyLevel: level,
      advisory: false,
      verdict,
      summary: summary.slice(0, 1800),
      score: null,
      scores: [],
      fixes: json(fixes),
      risks: [],
      precheck: true,
      model: null,
      costUsd: null,
      providerCallId: null,
    }),
  };
}

export async function applyQa(ctx: DirectorCtx, snap: EpisodeSnapshot, action: QaAction, x: QaExtra): Promise<Applied> {
  if (action.type === 'start-fix' || action.type === 'request-fix') return applyFix(ctx, snap, x, action);
  const cut = newestCut(x);
  if (!cut || cut.id !== action.cutId) return { wait: 'the cut moved on' };
  const frame = snap.episode.frameProjectId;
  switch (action.type) {
    case 'qa': {
      if (action.grantUsd && action.holdKey) {
        const hold = await grantFrame(ctx, snap, action.grantUsd, `the vision review of cut v${cut.version}'s QA`, action.holdKey);
        if (hold) return { hold };
      }
      const ensured = await ctx.ensureJob({ projectId: frame, type: 'EPISODE_QA', input: { episodeId: ctx.episodeId, cutId: cut.id }, key: { cutId: cut.id } });
      if ('refused' in ensured) return { hold: cannotStartHold(ensured.refused, "the episode's QA") };
      return ensured.created ? 'did' : { wait: `QA reviews cut v${cut.version}` };
    }
    case 'package': {
      if (action.grantUsd && action.holdKey) {
        const hold = await grantFrame(ctx, snap, action.grantUsd, `packaging cut v${cut.version}`, action.holdKey);
        if (hold) return { hold };
      }
      if (!(await ctx.renewLease())) return { wait: 'the lease was lost before packaging' };
      const record = (error: string, refused: boolean) =>
        ctx.db.projectEvent.create({
          data: {
            projectId: frame,
            type: EPISODE_PACKAGING_FAILED,
            message: `${refused ? 'The Packager refused to package' : 'Packaging failed for'} cut v${cut.version}: ${error}`.slice(0, 2000),
            data: EpisodePackagingFailedData.parse({ episodeId: ctx.episodeId, cutId: cut.id, cutVersion: cut.version, error: error.slice(0, 1000), refused }) as Prisma.InputJsonValue,
          },
        });
      try {
        await ctx.deps.packager!.packageEpisode(ctx.episodeId, cut.id);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof ConflictError && /being packaged by another run/.test(message)) {
          // Another run pays for the cut: wait for it, within one packaging lease (the Packager's own bound); a refusal
          // that lasts longer counts as a failed try.
          const since = x.packaging.refusedSince;
          if (!since) await record(message, true);
          else if (Date.now() - since.getTime() > EPISODE_PACKAGING_LEASE_MS) {
            await record(`the Packager kept refusing for longer than its lease (${EPISODE_PACKAGING_LEASE_MS / 60_000} min): ${message}`, false);
            return { wait: `cut v${cut.version} could not be packaged: the Packager kept refusing for longer than its lease` };
          }
          return { wait: message };
        }
        ctx.logger.warn({ episodeId: ctx.episodeId, cutId: cut.id, err: message }, 'packaging the cut failed');
        await record(message, false);
        return { wait: `cut v${cut.version} could not be packaged (try ${x.packaging.failures + 1} of ${MAX_PACKAGE_TRIES}): ${message}` };
      }
      return 'did';
    }
    case 'reject': {
      if (action.precheck && !ctx.deps.judge) return { wait: "the pre-check's judgement needs the Judge's rubric, and no Judge is wired to the Director" };
      const base = action.precheck ? await finalBase(ctx, snap, cut) : null;
      const judgement = base && action.precheck ? { ...base.row('SEND_BACK', action.precheck.summary, action.precheck.fixes), label: `the episode, cut v${cut.version}` } : undefined;
      return startFix(ctx, { cutId: cut.id, plan: action.plan, source: action.by, by: action.by, reject: { by: action.by, ...(judgement ? { judgement } : {}) }, lockEpisode });
    }
    case 'gate2': {
      if (action.faults && !ctx.deps.judge) return { wait: "the faults' judgement needs the Judge's rubric, and no Judge is wired to the Director" };
      const base = action.faults ? await finalBase(ctx, snap, cut) : null;
      const moved = await ctx.db.$transaction(async (tx: Tx) => {
        await tx.$queryRaw`SELECT id FROM episode_cuts WHERE id = ${cut.id}::uuid FOR UPDATE`;
        const e = await lockEpisode(tx, ctx.episodeId);
        const row = await tx.episodeCut.findUnique({ where: { id: cut.id }, select: { status: true } });
        if (!e || e.status !== 'QA' || row?.status !== 'READY') return false;
        const judgementId = base && action.faults ? await recordJudgementRow(tx, base.row('ESCALATE', action.faults.summary, action.faults.fixes), `the episode, cut v${cut.version}`) : action.judgementId;
        if (judgementId) await tx.episodeCut.update({ where: { id: cut.id }, data: { finalJudgementId: judgementId } });
        return ctx.setStatus('QA', 'AWAITING_APPROVAL', `${action.reason}. It waits for your decision at Gate 2`.slice(0, 2000), tx);
      });
      return moved ? 'did' : { wait: 'the episode or its cut moved on' };
    }
    case 'judge': {
      const judge = ctx.deps.judge;
      if (!judge) return { wait: 'the final review needs the Judge, and none is wired to the Director' };
      if (!action.again && (await ctx.judgementFor(frame, FINAL_GATE, cut.id))) return { wait: `cut v${cut.version} is judged already` };
      if (action.grantUsd && action.holdKey) {
        const hold = await grantFrame(ctx, snap, action.grantUsd, `the Judge's final review of cut v${cut.version} (KI-121)`, action.holdKey);
        if (hold) return { hold };
      }
      const d = await buildFinalDigest(ctx.db, cut.id);
      if (d.tooLarge) {
        const base = await finalBase(ctx, snap, cut);
        await ctx.db.$transaction(async (tx: Tx) => {
          await tx.$queryRaw`SELECT id FROM episode_cuts WHERE id = ${cut.id}::uuid FOR UPDATE`;
          await lockEpisode(tx, ctx.episodeId);
          if (await tx.judgement.findFirst({ where: { projectId: frame, gate: FINAL_GATE, artifactId: cut.id }, select: { id: true } })) return;
          const id = await recordJudgementRow(tx, base.row('ESCALATE', tooLargeSummary(d.chars), []), `the episode, cut v${cut.version}`);
          await tx.episodeCut.update({ where: { id: cut.id }, data: { finalJudgementId: id } });
        });
        return 'did';
      }
      if (!(await ctx.renewLease())) return { wait: 'the lease was lost before the final review' };
      const cap = await frameCapUsd(ctx.db, ctx.episodeId);
      const channel = await ctx.db.channel.findUnique({ where: { id: snap.episode.channelId }, select: { status: true, autonomyLevel: true } });
      try {
        const r = await judge.judge(frame, FINAL_GATE, {
          level: channel?.status === 'ACTIVE' ? channel.autonomyLevel : 'L0',
          advisory: false,
          capUsd: ctx.deps.videoCeilingUsd ?? 15,
          artifact: finalArtifact(cut, d.digest),
          projectCap: { usd: cap, name: "the episode's reserve for its frame, with its grants" },
        });
        return r ? 'did' : { wait: 'nothing is under the final review' };
      } catch (err) {
        if (!(err instanceof JudgeUnavailableError)) throw err;
        // KI-937 (M1): asking again is paid (the Judge's call), and the owner may watch the cut themselves instead.
        return {
          hold: {
            kind: 'final',
            code: 'judge-unavailable',
            key: judgeUnavailableKey(cut.id),
            message: `${err.message.slice(0, 600)}: cut v${cut.version} is not judged`,
            choices: [{ action: 'CONTINUE', label: `Ask the Judge again (about ${usd(STEP_ESTIMATES_USD.JUDGE)})` }, { action: 'PROCEED', label: "Take it to Gate 2: I'll watch it myself" }],
          },
        };
      }
    }
  }
}

/** Its waits kept for the dashboard and watched for a stall (waiting.ts): a live QA job is progress. */
export const qa = watched<QaAction, QaExtra>({ load: loadQa, decide: decideQa, apply: applyQa });
