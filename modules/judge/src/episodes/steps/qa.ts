import { EPISODE_LOOPS, type AutonomyLevel, type JudgeFix, type JudgeRisk } from '@docengine/core';
import type { Judgement, Prisma, Tx } from '@docengine/database';
import { ConflictError } from '@docengine/pipeline';
import { z } from 'zod';
import { STEP_ESTIMATES_USD, budgetCheck, spentUsd } from '../../budget.ts';
import { JudgeUnavailableError } from '../../judge.ts';
import { EPISODE_BUDGET_GRANTED, EpisodeBudgetGrantData, canCommit, frameCapUsd } from '../budget.ts';
import { lockEpisode, type Applied, type Decision, type DirectorCtx, type EpisodeSnapshot, type Handler, type HoldSpec } from '../director-ctx.ts';
import { FINAL_ARTIFACT_KIND, FINAL_GATE, TOO_LARGE_PREFIX, buildFinalDigest, finalArtifact, tooLargeSummary } from '../final-artifact.ts';
import { fixesFromJudge, fixesFromQa, planRoutes, recordJudgementRow, sendBackAllowed, startFix, type FixPlan, type QaBlocking } from '../fix-routes.ts';
import { applyFix, fixDecision, jobsOf, liveJob, loadFinish, manifestOf, newestCut, type CutState, type FinishState, type FixAction } from './assembling.ts';
import { cannotStartHold, resumedFor } from './common.ts';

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
 *     faults.
 *  3. Packaging (Q9): the frame's cap against its spend first (frameCapUsd: packaging has no check of its own; over
 *     it, a budget hold whose "go on" grants the frame what packaging needs); then Packager.packageEpisode, the lease
 *     renewed first (a 409 while another run pays for the cut: wait).
 *  4. The pre-check, part two: a package short of two titles or a thumbnail after the pays-off check (§10.4) sends
 *     PACKAGE back (rejected_by 'judge').
 *  5. The FINAL verdict: the digest (final-artifact.ts; too large: a FINAL judgement ESCALATE of the Director's own
 *     and a hold, KI-112), the judgement looked for under the lease, then Judge.judge(frame, EPISODE_FINAL) with the
 *     lease renewed right before. PASS → AWAITING_APPROVAL. SEND_BACK → the fix routes while the send-backs last,
 *     else Gate 2 with the faults. ESCALATE → Gate 2 with the Judge's words, except the Judge's own budget refusal
 *     (COST_OVERRUN): held, and judged again after a grant to the frame (KI-121).
 */

/** Packaging an episode: the package call, the pays-off check and its one repair call (USD). */
export const EPISODE_PACKAGING_ESTIMATE_USD = 0.75;

export type QaAction =
  | FixAction
  | { type: 'qa'; cutId: string }
  | { type: 'package'; cutId: string; grantUsd?: number }
  | { type: 'reject'; cutId: string; by: 'qa' | 'judge'; plan: FixPlan; precheck: { summary: string; fixes: JudgeFix[] } | null }
  | { type: 'judge'; cutId: string; again: boolean; grantUsd?: number }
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
  return {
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

const fixesOfPlan = (plan: FixPlan): JudgeFix[] =>
  plan.routes.flatMap((r) => (r.kind === 'PACKAGE' || r.kind === 'ASSEMBLY' ? [{ target: r.kind, instruction: r.instructions.join(' · ').slice(0, 1500) }] : r.segments.map((k) => ({ target: k, instruction: r.instructions.join(' · ').slice(0, 1500) })))).slice(0, 12);
const costOverrun = (risks: unknown) => Array.isArray(risks) && risks.some((r) => (r as JudgeRisk | null)?.flag === 'COST_OVERRUN');
const usd = (n: number) => `$${n.toFixed(2)}`;

export function decideQa(snap: EpisodeSnapshot, x: QaExtra): Decision<QaAction> {
  const fix = fixDecision(snap, x, 'QA');
  if (fix) return fix;
  const m = manifestOf(x);
  if ('missing' in m) return { kind: 'status', to: 'PRODUCING', reason: `The cut no longer stands for the episode: ${m.missing}. It goes back to production` };
  const cut = newestCut(x);
  if (!cut || cut.manifestHash !== m.hash || cut.status !== 'READY') return { kind: 'status', to: 'ASSEMBLING', reason: cut && cut.manifestHash === m.hash ? `Cut v${cut.version} is ${cut.status}: it is assembled first` : 'The segments changed since the newest cut: a new cut is assembled' };
  const j = x.judgement;
  if (j) return decideVerdict(snap, x, cut, j);

  // 1. QA.
  if (liveJob(x, 'EPISODE_QA', cut.id)) return { kind: 'wait', why: `QA reviews cut v${cut.version}` };
  const qaJobs = jobsOf(x, 'EPISODE_QA', cut.id);
  const runQa = (why: string): Decision<QaAction> => ({ kind: 'act', action: { type: 'qa', cutId: cut.id }, why });
  if (!x.report) {
    const last = qaJobs.at(-1);
    if (last?.status === 'FAILED' || last?.status === 'CANCELLED') {
      const hold: HoldSpec = { kind: 'job-failed', code: 'job-failed', key: `qa-failed:${last.id}`, message: `The QA of cut v${cut.version} failed (${(last.error ?? last.status).slice(0, 400)}): the cut is not judged without it`, choices: [{ action: 'CONTINUE', label: 'Run QA again' }] };
      return resumedFor(snap, hold.key) ? runQa('QA again, as the owner chose') : { kind: 'hold', hold };
    }
    if (last?.status === 'SUCCEEDED') return { kind: 'wait', why: `cut v${cut.version}'s QA finished without a report it can read` };
    return runQa(`QA of cut v${cut.version}`);
  }
  const blocking = x.report.blocking;
  const budgetFinding = blocking.find((b) => b.check === 'vision-review-budget');
  if (budgetFinding) {
    const hold: HoldSpec = { kind: 'budget', code: 'budget', key: `qa-budget:${cut.id}:${qaJobs.length}`, message: `QA could not make the vision review of cut v${cut.version} in full: ${budgetFinding.detail.slice(0, 500)}`, choices: [{ action: 'CONTINUE', label: 'Run QA again: the ceiling or the cap is raised' }] };
    return resumedFor(snap, hold.key) ? runQa('QA again after the budget hold') : { kind: 'hold', hold };
  }
  if (blocking.length && blocking.every((b) => b.target === 'QA')) {
    if (qaJobs.length <= EPISODE_LOOPS.qaReruns) return runQa(`the vision review of cut v${cut.version} is not complete: QA again (${qaJobs.length} of ${EPISODE_LOOPS.qaReruns} reruns)`);
    const hold: HoldSpec = { kind: 'qa', code: 'rounds-exhausted', key: `qa-reruns:${cut.id}:${qaJobs.length}`, message: `The vision review of cut v${cut.version} is still not complete after ${qaJobs.length} runs of QA: ${blocking[0]!.detail.slice(0, 400)}`, choices: [{ action: 'CONTINUE', label: 'Run QA once more' }], numbers: { runs: qaJobs.length, reruns: EPISODE_LOOPS.qaReruns } };
    return resumedFor(snap, hold.key) ? runQa('QA once more, as the owner chose') : { kind: 'hold', hold };
  }

  // 2. The pre-check: blocking QA findings.
  const allowed = sendBackAllowed(x.cuts);
  const faults = fixesFromQa(blocking);
  const qaPlan = faults.length ? planRoutes(faults, x.segments) : null;
  if (qaPlan?.routes.length && allowed) {
    const fixes = fixesOfPlan(qaPlan);
    return { kind: 'act', action: { type: 'reject', cutId: cut.id, by: 'qa', plan: qaPlan, precheck: { summary: `QA found ${faults.length} blocking fault(s) in cut v${cut.version}: ${faults.map((f) => `${f.target} ${f.instruction}`).join('; ')}`.slice(0, 1800), fixes } }, why: `QA's blocking findings send cut v${cut.version} back` };
  }

  // 3. Packaging.
  if (!x.package) {
    if (!x.packager) return { kind: 'wait', why: 'the cut is packaged before FINAL, and no Packager is wired to the Director' };
    const check = budgetCheck(x.frame.spentUsd, EPISODE_PACKAGING_ESTIMATE_USD, x.frame.capUsd, 'Packaging the episode', "the frame's reserve and its grants");
    if (check.ok) return { kind: 'act', action: { type: 'package', cutId: cut.id }, why: `package cut v${cut.version}` };
    const need = Math.ceil((x.frame.spentUsd + EPISODE_PACKAGING_ESTIMATE_USD - x.frame.capUsd) * 100) / 100;
    const hold: HoldSpec = { kind: 'budget', code: 'budget', key: `package-budget:${cut.id}`, message: `${check.reason}: cut v${cut.version} is not packaged`, choices: [{ action: 'CONTINUE', label: `Grant the frame ${usd(need)} and package it` }], numbers: { spentUsd: x.frame.spentUsd, capUsd: x.frame.capUsd, estimateUsd: EPISODE_PACKAGING_ESTIMATE_USD } };
    return resumedFor(snap, hold.key) ? { kind: 'act', action: { type: 'package', cutId: cut.id, grantUsd: need }, why: `grant the frame ${usd(need)} and package cut v${cut.version}` } : { kind: 'hold', hold };
  }

  // 4. The pre-check: the package's shortfall after the pays-off check.
  if (x.package.shortfall && allowed) {
    const plan = planRoutes([{ target: 'PACKAGE', kind: null, instruction: x.package.shortfall }], x.segments);
    return { kind: 'act', action: { type: 'reject', cutId: cut.id, by: 'judge', plan, precheck: { summary: `The package of cut v${cut.version} falls short of FINAL: ${x.package.shortfall}`.slice(0, 1800), fixes: fixesOfPlan(plan) } }, why: `cut v${cut.version}'s package falls short: send PACKAGE back` };
  }
  if (faults.length || x.package.shortfall) {
    const listed = [...faults.map((f) => `${f.target}: ${f.instruction}`), ...(x.package.shortfall ? [`PACKAGE: ${x.package.shortfall}`] : [])];
    const summary = `Cut v${cut.version} goes to Gate 2 with its faults (the send-backs are used up): ${listed.join('; ')}`.slice(0, 1800);
    return { kind: 'act', action: { type: 'gate2', cutId: cut.id, reason: summary, judgementId: null, faults: { summary, fixes: listed.slice(0, 12).map((l) => ({ target: l.split(':')[0]!, instruction: l.slice(0, 1500) })) } }, why: 'Gate 2 with the faults' };
  }

  // 5. The FINAL verdict.
  if (!x.judge) return { kind: 'wait', why: 'the FINAL verdict needs the Judge, and none is wired to the Director' };
  return { kind: 'act', action: { type: 'judge', cutId: cut.id, again: false }, why: `the FINAL verdict on cut v${cut.version}` };
}

function decideVerdict(snap: EpisodeSnapshot, x: QaExtra, cut: CutState, j: NonNullable<QaExtra['judgement']>): Decision<QaAction> {
  const scored = j.score !== null ? ` (${j.score.toFixed(1)}/10)` : '';
  const gate2 = (reason: string): Decision<QaAction> => ({ kind: 'act', action: { type: 'gate2', cutId: cut.id, reason: reason.slice(0, 1800), judgementId: j.id, faults: null }, why: 'Gate 2' });
  if (j.verdict === 'PASS') return gate2(`The Judge passed cut v${cut.version}${scored}: ${j.summary}`);
  if (j.verdict === 'SEND_BACK') {
    const { items, unroutable } = fixesFromJudge((Array.isArray(j.fixes) ? j.fixes : []) as JudgeFix[]);
    const plan = planRoutes(items, x.segments, { unroutable });
    if (plan.routes.length && sendBackAllowed(x.cuts)) return { kind: 'act', action: { type: 'reject', cutId: cut.id, by: 'judge', plan, precheck: null }, why: `the Judge sent cut v${cut.version} back` };
    return gate2(`The Judge would send cut v${cut.version} back${scored}, but ${plan.routes.length ? 'the send-backs are used up' : 'its fixes name nothing the Director can route'}: ${j.summary}`);
  }
  // ESCALATE.
  if (j.precheck && j.summary.startsWith(TOO_LARGE_PREFIX)) {
    const hold: HoldSpec = { kind: 'final', code: 'judge-escalated', key: `final-digest:${cut.id}`, message: j.summary, choices: [{ action: 'CONTINUE', label: "Take it to Gate 2: I'll watch it myself" }] };
    return resumedFor(snap, hold.key) ? gate2(`Cut v${cut.version} goes to Gate 2 unjudged: ${j.summary}`) : { kind: 'hold', hold };
  }
  if (costOverrun(j.risks)) {
    const key = `final-budget:${j.id}`;
    if (x.frameGrantAt && x.frameGrantAt > j.createdAt) return { kind: 'act', action: { type: 'judge', cutId: cut.id, again: true }, why: `the frame was granted more since the Judge was refused for its budget: judge cut v${cut.version} again (KI-121)` };
    if (resumedFor(snap, key)) return { kind: 'act', action: { type: 'judge', cutId: cut.id, again: true, grantUsd: STEP_ESTIMATES_USD.JUDGE }, why: `grant the frame the Judge's call and judge cut v${cut.version} again (KI-121)` };
    return { kind: 'hold', hold: { kind: 'budget', code: 'budget', key, message: `The Judge's FINAL call on cut v${cut.version} does not fit the frame's budget: ${j.summary}`.slice(0, 900), choices: [{ action: 'CONTINUE', label: `Grant the frame ${usd(STEP_ESTIMATES_USD.JUDGE)} and judge it again` }], numbers: { capUsd: x.frame.capUsd, spentUsd: x.frame.spentUsd } } };
  }
  return gate2(`The Judge escalated cut v${cut.version} to you${scored}: ${j.summary}`);
}

/** Grants the frame `usd` (a GRANT commitment, checked under the episode's lock): a budget hold when the episode cannot afford it. */
async function grantFrame(ctx: DirectorCtx, snap: EpisodeSnapshot, usdAmount: number, why: string, key: string): Promise<HoldSpec | null> {
  return ctx.db.$transaction(async (tx: Tx) => {
    await lockEpisode(tx, ctx.episodeId);
    const check = await canCommit(tx, ctx.episodeId, usdAmount);
    if (!check.ok) return { kind: 'budget', code: 'budget', key: `${key}:episode`, message: `${why}, but the episode cannot afford it: ${check.reason}`, choices: [{ action: 'CONTINUE', label: 'Go on: the episode can afford it now' }], numbers: { requestedUsd: usdAmount, committedUsd: check.committedUsd, capUsd: check.capUsd } } satisfies HoldSpec;
    const data = EpisodeBudgetGrantData.parse({ projectId: snap.episode.frameProjectId, usd: usdAmount, reason: why });
    await tx.projectEvent.create({ data: { projectId: snap.episode.frameProjectId, type: EPISODE_BUDGET_GRANTED, message: `The Director granted the frame ${usd(usdAmount)}: ${why}`.slice(0, 2000), data: data as Prisma.InputJsonValue } });
    return null;
  });
}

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
      const ensured = await ctx.ensureJob({ projectId: frame, type: 'EPISODE_QA', input: { episodeId: ctx.episodeId, cutId: cut.id }, key: { cutId: cut.id } });
      if ('refused' in ensured) return { hold: cannotStartHold(ensured.refused, "the episode's QA") };
      return ensured.created ? 'did' : { wait: `QA reviews cut v${cut.version}` };
    }
    case 'package': {
      if (action.grantUsd) {
        const hold = await grantFrame(ctx, snap, action.grantUsd, `packaging cut v${cut.version}, as the owner chose`, `package-budget:${cut.id}`);
        if (hold) return { hold };
      }
      if (!(await ctx.renewLease())) return { wait: 'the lease was lost before packaging' };
      try {
        await ctx.deps.packager!.packageEpisode(ctx.episodeId, cut.id);
      } catch (err) {
        if (err instanceof ConflictError && /being packaged by another run/.test(err.message)) return { wait: err.message };
        throw err;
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
      if (!judge) return { wait: 'the FINAL verdict needs the Judge, and none is wired to the Director' };
      if (!action.again && (await ctx.judgementFor(frame, FINAL_GATE, cut.id))) return { wait: `cut v${cut.version} is judged already` };
      if (action.grantUsd) {
        const hold = await grantFrame(ctx, snap, action.grantUsd, `the Judge's FINAL call on cut v${cut.version} (KI-121), as the owner chose`, `final-budget:${cut.id}`);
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
      if (!(await ctx.renewLease())) return { wait: 'the lease was lost before the FINAL verdict' };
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
        return r ? 'did' : { wait: 'nothing is under review at FINAL' };
      } catch (err) {
        if (!(err instanceof JudgeUnavailableError)) throw err;
        return { hold: { kind: 'final', code: 'judge-unavailable', key: `final-judge:${cut.id}`, message: `${err.message.slice(0, 600)}: cut v${cut.version} is not judged`, choices: [{ action: 'CONTINUE', label: 'Ask the Judge again' }] } };
      }
    }
  }
}

export const qa: Handler<QaAction, QaExtra> = { load: loadQa, decide: decideQa, apply: applyQa };
