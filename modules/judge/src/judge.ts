import { JudgeOutput, type AutonomyLevel, type ChannelFormat, type ChannelProfile, type JudgeGate, type JudgeRisk, type Rubric } from '@docengine/core';
import { libraryCaller } from '@docengine/animation';
import { ChannelConfigError, resolveChannelConfig, type ResolvedGuide } from '@docengine/channel';
import type { Database, Judgement, Prisma } from '@docengine/database';
import { ConflictError, EVENT, NotFoundError, silentLogger, type Logger } from '@docengine/pipeline';
import type { ProviderSet } from '@docengine/providers';
import { loadGateArtifact, type ArtifactDeps, type GateArtifact } from './artifacts.ts';
import { STEP_ESTIMATES_USD, VIDEO_CAP_NAMES, budgetCheck, capsFor, spentUsd } from './budget.ts';
import { JUDGE_MAX_TOKENS, JUDGE_PROMPT_VERSION, judgePrompt, judgeSystemPrompt, judgeTask } from './prompts.ts';
import { baseRubricFor, rubricFor, type StagePresence } from './rubrics.ts';
import { finalizeJudgement, precheck } from './verdict.ts';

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
}

export interface JudgementResult {
  judgement: Judgement;
  artifact: GateArtifact;
}

/** Thrown when the Judge's model could not answer (nothing is recorded: asking again may work). */
export class JudgeUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JudgeUnavailableError';
  }
}

const json = (v: unknown) => JSON.parse(JSON.stringify(v)) as Prisma.InputJsonValue;

export class Judge {
  private readonly logger: Logger;

  constructor(private readonly deps: JudgeDeps) {
    this.logger = deps.logger ?? silentLogger;
  }

  /** The rubric a project's gate is judged with now (its channel's guide and format included; one that cannot be read is an error). */
  async rubric(projectId: string, gate: JudgeGate): Promise<Rubric> {
    const channel = await this.channelGuide(projectId);
    if ('problem' in channel) throw new ConflictError(channel.problem);
    return rubricFor(gate, channel.guide, channel.format, channel.presence);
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
    const project = await db.project.findUnique({ where: { id: projectId }, include: { channel: { select: { slug: true, name: true } } } });
    if (!project) throw new NotFoundError('Project', projectId);
    const artifact = o.artifact ?? (await loadGateArtifact(this.deps, projectId, gate));
    if (!artifact) return null;
    const channel = await this.channelGuide(projectId);
    if ('problem' in channel) {
      // Judged without the channel's rules and style the verdict would mean nothing: a person fixes the guide.
      const rubric = baseRubricFor(gate, channel.format);
      const summary = `${artifact.label} cannot be judged: the channel's guide cannot be read (${channel.problem}). Fix the guide (or the project's channel), then judge it again.`;
      return { artifact, judgement: await this.record({ projectId, gate, artifactKind: artifact.kind, artifactId: artifact.id, artifactVersion: artifact.version, rubricVersion: rubric.version, rubric: json(rubric), autonomyLevel: o.level, advisory: o.advisory, verdict: 'ESCALATE', summary: summary.slice(0, 1800), score: null, scores: [], fixes: [], risks: [], precheck: true, model: null, costUsd: null, providerCallId: null }, artifact) };
    }
    const rubric = rubricFor(gate, channel.guide, channel.format, channel.presence);
    const base = { projectId, gate, artifactKind: artifact.kind, artifactId: artifact.id, artifactVersion: artifact.version, rubricVersion: rubric.version, rubric: json(rubric), autonomyLevel: o.level, advisory: o.advisory };

    const pre = precheck(artifact.facts);
    if (pre) return { artifact, judgement: await this.record({ ...base, verdict: pre.verdict, summary: pre.summary, score: null, scores: [], fixes: pre.fixes, risks: pre.risks, precheck: true, model: null, costUsd: null, providerCallId: null }, artifact) };

    const spent = await spentUsd(db, projectId);
    const caps = capsFor(channel.production, { videoUsd: o.capUsd, animationUsd: Number.POSITIVE_INFINITY });
    const budget = budgetCheck(spent, STEP_ESTIMATES_USD.JUDGE, caps.videoUsd, "The Judge's call", VIDEO_CAP_NAMES[caps.video]);
    if (!budget.ok) {
      const risk: JudgeRisk = { flag: 'COST_OVERRUN', severity: 'HIGH', detail: budget.reason.slice(0, 800) };
      return { artifact, judgement: await this.record({ ...base, verdict: 'ESCALATE', summary: budget.reason, score: null, scores: [], fixes: [], risks: [risk], precheck: true, model: null, costUsd: null, providerCallId: null }, artifact) };
    }

    const task = judgeTask(gate);
    let callId: string | null = null;
    const call = libraryCaller(db, this.deps.providers as ProviderSet, { projectId });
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
    const ledger = callId ? await db.providerCall.findUnique({ where: { id: callId }, select: { actualCostUsd: true, estimatedCostUsd: true } }) : null;
    const cost = ledger ? (ledger.actualCostUsd ?? ledger.estimatedCostUsd) : null;
    return {
      artifact,
      judgement: await this.record(
        { ...base, verdict: final.verdict, summary: final.summary, score: final.score, scores: final.scores, fixes: final.fixes, risks: final.risks, precheck: false, model: answer.meta.model ?? null, costUsd: cost === null ? null : Number(cost), providerCallId: callId },
        artifact,
      ),
    };
  }

  private async record(
    row: Omit<Prisma.JudgementUncheckedCreateInput, 'scores' | 'fixes' | 'risks' | 'costUsd'> & { scores: unknown[]; fixes: unknown[]; risks: unknown[]; costUsd: number | null },
    artifact: GateArtifact,
  ): Promise<Judgement> {
    const { db } = this.deps;
    return db.$transaction(async (tx) => {
      const j = await tx.judgement.create({ data: { ...row, scores: json(row.scores), fixes: json(row.fixes), risks: json(row.risks), costUsd: row.costUsd } });
      const how = j.precheck ? ' (pre-checks, no model call)' : j.score !== null ? ` (score ${j.score.toFixed(1)}/10)` : '';
      await tx.projectEvent.create({
        data: {
          projectId: j.projectId,
          type: EVENT.JUDGEMENT_RECORDED,
          message: `Judge on ${artifact.label}: ${j.verdict}${how}${j.advisory ? ' — advice only' : ''}: ${j.summary}`.slice(0, 2000),
          data: json({ judgementId: j.id, gate: j.gate, artifactId: j.artifactId, version: j.artifactVersion, verdict: j.verdict, score: j.score, advisory: j.advisory, costUsd: row.costUsd }),
        },
      });
      this.logger.info({ projectId: j.projectId, gate: j.gate, artifact: artifact.label, verdict: j.verdict, score: j.score, precheck: j.precheck, advisory: j.advisory, costUsd: row.costUsd, fixes: row.fixes.length, risks: row.risks.length }, 'judgement recorded');
      return j;
    });
  }
}
