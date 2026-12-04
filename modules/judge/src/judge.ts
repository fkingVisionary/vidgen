import { CommissionOutput, JudgeOutput, type AutonomyLevel, type ChannelFormat, type ChannelProfile, type JudgeGate, type JudgeRisk, type ProjectKind, type Rubric } from '@docengine/core';
import { libraryCaller } from '@docengine/animation';
import { ChannelConfigError, resolveChannelConfig, type ResolvedGuide } from '@docengine/channel';
import type { Database, Judgement, Prisma } from '@docengine/database';
import { ConflictError, EVENT, NotFoundError, assertProjectOpen, silentLogger, type Logger } from '@docengine/pipeline';
import type { ProviderSet } from '@docengine/providers';
import { commissioningSource, loadGateArtifact, type ArtifactDeps, type GateArtifact } from './artifacts.ts';
import { STEP_ESTIMATES_USD, VIDEO_CAP_NAMES, budgetCheck, capsFor, spentUsd } from './budget.ts';
import { commissionRecord, commissionRecordOf, shownMean, type CommissionRecord } from './commissioning.ts';
import { COMMISSION_PROMPT_VERSION, JUDGE_MAX_TOKENS, JUDGE_PROMPT_VERSION, commissionPrompt, commissionSystemPrompt, judgePrompt, judgeSystemPrompt, judgeTask } from './prompts.ts';
import { baseRubricFor, rubricFor, type RubricOptions, type StagePresence } from './rubrics.ts';
import { finalizeJudgement, precheck, type FinalVerdict } from './verdict.ts';

/**
 * The Judge: one gate's artifact version scored against the gate's rubric
 * (extended by the channel guide's rules). The deterministic pre-checks run
 * first: blocking QA findings send the work back (or escalate what no
 * revision fixes) without a model call. Otherwise one structured call
 * (generateObject, validated by zod) through the provider_calls ledger,
 * whose answer code turns into the recorded verdict. Every judgement is a
 * new row (append-only) and a line on the project's activity log. The
 * rubric follows the project's channel configuration (resolveChannelConfig):
 * its pinned guide version's rules and script style, and its format (a story
 * of an anthology is judged as a story, not as a single film). A channel
 * guide that cannot be read is a recorded ESCALATE naming why (the work is
 * never judged as if the channel had no guide); so is a channel that has no
 * guide version at all (createChannel always makes v1, so it is a broken
 * channel, not a choice). A project in no channel is judged with the base
 * rubric.
 */

export interface JudgeDeps extends ArtifactDeps {
  providers: Pick<ProviderSet, 'ai'>;
  /** The model the Judge's calls use (unset: the provider's default). */
  model?: string;
  logger?: Logger;
}

export interface JudgeOptions {
  /** The level the project's channel is at (recorded with the judgement). */
  level: AutonomyLevel;
  /** The judgement only advises: the kill switch is off, the channel is at L0, or a person asked. */
  advisory: boolean;
  /** The platform's per-video budget (STUDIO_MAX_VIDEO_COST_USD) the Judge's own call is checked against (USD): the channel's video cap applies when it is lower. */
  capUsd: number;
  /** The artifact under review, when the caller has just loaded it. */
  artifact?: GateArtifact;
  /**
   * The project's own cap per video when it is not its channel's (USD, and how a refusal names it): a member of an
   * anthology episode is held to its episode's cap for it plus the Director's grants (§11.2), and the Judge's call is
   * checked against that instead of the channel's video cap.
   */
  projectCap?: { usd: number; name: string };
}

export interface JudgementResult {
  judgement: Judgement;
  artifact: GateArtifact;
}

/** What every judgement row of a gate's artifact records, whatever decides it. */
type JudgementBase = Pick<Prisma.JudgementUncheckedCreateInput, 'projectId' | 'gate' | 'artifactKind' | 'artifactId' | 'artifactVersion' | 'rubricVersion' | 'rubric' | 'autonomyLevel' | 'advisory'>;

/** Thrown when the Judge's model could not answer (nothing is recorded: asking again may work). */
export class JudgeUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JudgeUnavailableError';
  }
}

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

/** The rubric options of a project's gate: its kind, and at COMMISSION the commissioning its artifact is decided on. */
function rubricOptions(kind: ProjectKind, artifact: GateArtifact | null): RubricOptions {
  const c = artifact?.facts.commission;
  return { kind, ...(c?.profile ? { commissioning: { profile: c.profile, guideVersion: c.guideVersion } } : {}) };
}

/**
 * A COMMISSION judgement's record (what code decided: the outcome, band, scores, hard failures, brief, rights screen),
 * as its JUDGEMENT_RECORDED event keeps it in the judgement's own transaction: the Director derives the candidate and
 * the ledger row from it, unless it is `advisory` (advice for a person, never acted on). Null: not a COMMISSION
 * judgement, or one recorded without a decision (a pre-check).
 */
export async function commissionRecordFor(db: Database, judgementId: string): Promise<CommissionRecord | null> {
  const judgement = await db.judgement.findUnique({ where: { id: judgementId }, select: { projectId: true, gate: true } });
  if (judgement?.gate !== 'COMMISSION') return null;
  // Its own project's events only (the project's index), the first recorded for it.
  const event = await db.projectEvent.findFirst({
    where: { projectId: judgement.projectId, type: EVENT.JUDGEMENT_RECORDED, data: { path: ['judgementId'], equals: judgementId } },
    orderBy: { createdAt: 'asc' },
    select: { data: true },
  });
  return event ? commissionRecordOf(event.data) : null;
}

export class Judge {
  private readonly logger: Logger;

  constructor(private readonly deps: JudgeDeps) {
    this.logger = deps.logger ?? silentLogger;
  }

  /**
   * The rubric a project's gate is judged with now (its channel's guide and format included; one that cannot be read is
   * an error). COMMISSION: the commissioning judge() decides on, the episode's snapshot (commissioningSource), which a
   * later edit of the guide's commissioning never changes.
   */
  async rubric(projectId: string, gate: JudgeGate): Promise<Rubric> {
    const channel = await this.channelGuide(projectId);
    if ('problem' in channel) throw new ConflictError(channel.problem);
    const project = await this.deps.db.project.findUnique({ where: { id: projectId }, select: { kind: true } });
    const opts: RubricOptions = { kind: project?.kind ?? 'FILM' };
    if (gate === 'COMMISSION') {
      const source = await commissioningSource(this.deps.db, projectId);
      if ('problem' in source) throw new ConflictError(`The commission cannot be decided: ${source.problem}`);
      opts.commissioning = source;
    }
    return rubricFor(gate, channel.guide, channel.format, channel.presence, opts);
  }

  /**
   * The project's channel guide (its pinned version; null: the project is in no channel), format and stage presence,
   * or why they cannot be read (unreadable, or the channel has no guide version).
   */
  private async channelGuide(projectId: string): Promise<{ guide: ResolvedGuide | null; format: ChannelFormat; production: ChannelProfile['production'] | null; presence: StagePresence } | { problem: string; format: ChannelFormat | null }> {
    try {
      const config = await resolveChannelConfig(this.deps.db, projectId);
      if (config.channel && !config.guide) return { problem: `Channel ${config.channel.slug} has no style guide`, format: config.format };
      return { guide: config.guide, format: config.format, production: config.channel ? config.profile.production : null, presence: config.channel ? config.profile.visual.presence : 'every-scene' };
    } catch (err) {
      if (err instanceof ChannelConfigError && err.httpStatus === 404) throw new NotFoundError('Project', projectId);
      if (err instanceof ChannelConfigError) return { problem: err.message, format: null };
      throw err;
    }
  }

  /** Judge the artifact under review at `gate` (null: nothing is under review there). */
  async judge(projectId: string, gate: JudgeGate, o: JudgeOptions): Promise<JudgementResult | null> {
    const { db } = this.deps;
    await assertProjectOpen(db, projectId, 'JUDGE'); // a paid call: not an archived film, nor one of a paused or archived channel
    const project = await db.project.findUnique({ where: { id: projectId }, include: { channel: { select: { slug: true, name: true } } } });
    if (!project) throw new NotFoundError('Project', projectId);
    const artifact = o.artifact ?? (await loadGateArtifact(this.deps, projectId, gate));
    if (!artifact) return null;
    const channel = await this.channelGuide(projectId);
    if ('problem' in channel) {
      // Judged without the channel's rules and style the verdict would mean nothing: a person fixes the guide.
      const rubric = baseRubricFor(gate, channel.format, 'every-scene', project.kind);
      const summary = `${artifact.label} cannot be judged: the channel's guide cannot be read (${channel.problem}). Fix the guide (or the project's channel), then judge it again.`;
      return { artifact, judgement: await this.record({ projectId, gate, artifactKind: artifact.kind, artifactId: artifact.id, artifactVersion: artifact.version, rubricVersion: rubric.version, rubric: json(rubric), autonomyLevel: o.level, advisory: o.advisory, verdict: 'ESCALATE', summary: summary.slice(0, 1800), score: null, scores: [], fixes: [], risks: [], precheck: true, model: null, costUsd: null, providerCallId: null }, artifact) };
    }
    const rubric = rubricFor(gate, channel.guide, channel.format, channel.presence, rubricOptions(project.kind, artifact));
    const base = { projectId, gate, artifactKind: artifact.kind, artifactId: artifact.id, artifactVersion: artifact.version, rubricVersion: rubric.version, rubric: json(rubric), autonomyLevel: o.level, advisory: o.advisory };

    const pre = precheck(artifact.facts);
    if (pre) return { artifact, judgement: await this.record({ ...base, verdict: pre.verdict, summary: pre.summary, score: null, scores: [], fixes: pre.fixes, risks: pre.risks, precheck: true, model: null, costUsd: null, providerCallId: null }, artifact) };

    const spent = await spentUsd(db, projectId);
    const caps = capsFor(channel.production, { videoUsd: o.capUsd, animationUsd: Number.POSITIVE_INFINITY });
    const cap = o.projectCap ?? { usd: caps.videoUsd, name: VIDEO_CAP_NAMES[caps.video] };
    const budget = budgetCheck(spent, STEP_ESTIMATES_USD.JUDGE, cap.usd, "The Judge's call", cap.name);
    if (!budget.ok) {
      const risk: JudgeRisk = { flag: 'COST_OVERRUN', severity: 'HIGH', detail: budget.reason.slice(0, 800) };
      return { artifact, judgement: await this.record({ ...base, verdict: 'ESCALATE', summary: budget.reason, score: null, scores: [], fixes: [], risks: [risk], precheck: true, model: null, costUsd: null, providerCallId: null }, artifact) };
    }

    const task = judgeTask(gate);
    let callId: string | null = null;
    const call = libraryCaller(db, this.deps.providers as ProviderSet, { projectId });
    if (gate === 'COMMISSION') return this.commission({ artifact, rubric, base, task, call, project });
    let answer: { object: JudgeOutput; meta: { model?: string } };
    try {
      answer = await call(
        'ai',
        'generateObject',
        () =>
          this.deps.providers.ai.generateObject({
            task,
            system: judgeSystemPrompt(),
            messages: [{ role: 'user', content: judgePrompt({ gate, label: artifact.label, project, channel: project.channel?.name ?? null, rubric, digest: artifact.digest }) }],
            schema: JudgeOutput,
            schemaName: 'JudgeOutput',
            maxTokens: JUDGE_MAX_TOKENS,
            effort: 'medium',
            ...(this.deps.model ? { model: this.deps.model } : {}),
          }),
        { request: { task, promptVersion: JUDGE_PROMPT_VERSION, rubric: rubric.version, artifact: { kind: artifact.kind, id: artifact.id, version: artifact.version } }, summarize: (r) => ({ verdict: r.object.verdict, fixes: r.object.fixes.length }), onRecorded: (id) => (callId = id) },
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn({ projectId, gate, err: message }, 'the Judge could not answer');
      throw new JudgeUnavailableError(`The Judge could not judge ${artifact.label}: ${message}`);
    }
    const final = finalizeJudgement(rubric, answer.object);
    return { artifact, judgement: await this.recordAnswer(base, final, answer.meta.model ?? null, callId, artifact) };
  }

  /**
   * The COMMISSION call: the Judge scores the story on the channel's commissioning criteria, flags the profile's hard
   * failures it sees, fills the rights screen and says whether more research could resolve it (CommissionOutput: no
   * verdict). Code decides (finalizeJudgement), and the decision is recorded with the judgement's event.
   */
  private async commission(o: {
    artifact: GateArtifact;
    rubric: Rubric;
    base: JudgementBase;
    task: string;
    call: ReturnType<typeof libraryCaller>;
    project: { title: string; topic: string; channel: { name: string } | null };
  }): Promise<JudgementResult> {
    const { artifact, rubric, task, project } = o;
    const facts = artifact.facts.commission;
    let callId: string | null = null;
    let answer: { object: CommissionOutput; meta: { model?: string } };
    try {
      answer = await o.call(
        'ai',
        'generateObject',
        () =>
          this.deps.providers.ai.generateObject({
            task,
            system: commissionSystemPrompt(),
            messages: [{ role: 'user', content: commissionPrompt({ label: artifact.label, project, channel: project.channel?.name ?? null, rubric, hardFailures: facts?.profile?.hardFailures ?? [], digest: artifact.digest }) }],
            schema: CommissionOutput,
            schemaName: 'CommissionOutput',
            maxTokens: JUDGE_MAX_TOKENS,
            effort: 'medium',
            ...(this.deps.model ? { model: this.deps.model } : {}),
          }),
        {
          request: { task, promptVersion: COMMISSION_PROMPT_VERSION, rubric: rubric.version, artifact: { kind: artifact.kind, id: artifact.id, version: artifact.version } },
          summarize: (r) => ({ scores: r.object.scores.length, hardFailures: r.object.hardFailures.map((h) => h.index), resolvable: r.object.resolvable, needsCounsel: r.object.rights.needsCounsel }),
          onRecorded: (id) => (callId = id),
        },
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn({ projectId: o.base.projectId, gate: 'COMMISSION', err: message }, 'the Judge could not answer');
      throw new JudgeUnavailableError(`The Judge could not judge ${artifact.label}: ${message}`);
    }
    const final = finalizeJudgement(rubric, answer.object, facts);
    const record = final.commission && facts ? commissionRecord(final.commission, answer.object, facts, o.base.advisory ?? false) : null;
    // The activity line shows the mean code decided on (two decimals; never a rejected 7.45 as "7.5").
    const mean = final.commission?.mean ?? null;
    const shown = mean !== null && facts?.profile ? shownMean(mean, [facts.profile.strongAt, facts.profile.reviewAt]) : undefined;
    return { artifact, judgement: await this.recordAnswer(o.base, final, answer.meta.model ?? null, callId, artifact, record ? { commission: record } : {}, shown) };
  }

  /** A judgement from the model's answer, with what its call cost (the ledger's). */
  private async recordAnswer(base: JudgementBase, final: FinalVerdict, model: string | null, callId: string | null, artifact: GateArtifact, extra: Record<string, unknown> = {}, shownScore?: string): Promise<Judgement> {
    const ledger = callId ? await this.deps.db.providerCall.findUnique({ where: { id: callId }, select: { actualCostUsd: true, estimatedCostUsd: true } }) : null;
    const cost = ledger ? (ledger.actualCostUsd ?? ledger.estimatedCostUsd) : null;
    return this.record(
      { ...base, verdict: final.verdict, summary: final.summary, score: final.score, scores: final.scores, fixes: final.fixes, risks: final.risks, precheck: false, model, costUsd: cost === null ? null : Number(cost), providerCallId: callId },
      artifact,
      extra,
      shownScore,
    );
  }

  /** A judgement and its JUDGEMENT_RECORDED event, in one transaction (`shownScore`: the score as the activity line shows it, else one decimal). */
  private async record(
    row: Omit<Prisma.JudgementUncheckedCreateInput, 'scores' | 'fixes' | 'risks' | 'costUsd'> & { scores: unknown[]; fixes: unknown[]; risks: unknown[]; costUsd: number | null },
    artifact: GateArtifact,
    extra: Record<string, unknown> = {},
    shownScore?: string,
  ): Promise<Judgement> {
    const { db } = this.deps;
    return db.$transaction(async (tx) => {
      const j = await tx.judgement.create({ data: { ...row, scores: json(row.scores), fixes: json(row.fixes), risks: json(row.risks), costUsd: row.costUsd } });
      const how = j.precheck ? ' (pre-checks, no model call)' : shownScore !== undefined ? ` (score ${shownScore}/10)` : j.score !== null ? ` (score ${j.score.toFixed(1)}/10)` : '';
      await tx.projectEvent.create({
        data: {
          projectId: j.projectId,
          type: EVENT.JUDGEMENT_RECORDED,
          message: `Judge on ${artifact.label}: ${j.verdict}${how}${j.advisory ? ' — advice only' : ''}: ${j.summary}`.slice(0, 2000),
          data: json({ judgementId: j.id, gate: j.gate, artifactId: j.artifactId, version: j.artifactVersion, verdict: j.verdict, score: j.score, advisory: j.advisory, costUsd: row.costUsd, ...extra }),
        },
      });
      this.logger.info({ projectId: j.projectId, gate: j.gate, artifact: artifact.label, verdict: j.verdict, score: j.score, precheck: j.precheck, advisory: j.advisory, costUsd: row.costUsd, fixes: row.fixes.length, risks: row.risks.length }, 'judgement recorded');
      return j;
    });
  }
}
