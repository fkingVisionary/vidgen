import {
  JUDGE_GATE_LABELS,
  STAGE_LABELS,
  STATUS_DEFINITIONS,
  TransitionError,
  packSelectionLimits,
  selectionProblem,
  type ApprovalGate,
  type AutonomyLevel,
  type AutopilotAction,
  type AutopilotStateView,
  type JudgeFix,
  type JudgeGate,
  type ProjectStatus,
} from '@docengine/core';
import type { AnimationService } from '@docengine/animation';
import type { Channel, Database, Judgement, Prisma, Project } from '@docengine/database';
import { DomainError, EVENT, silentLogger, type Logger, type ProjectService } from '@docengine/pipeline';
import type { StoryboardService } from '@docengine/storyboard';
import { familyCurrent, type VoiceService } from '@docengine/voice';
import { loadGateArtifact, type GateArtifact } from './artifacts.ts';
import { ChannelConfigError, resolveChannelConfig } from '@docengine/channel';
import { ANIMATION_CAP_NAMES, SEND_BACK_LIMITS, VIDEO_CAP_NAMES, budgetCheck, factCheckEstimateUsd, packagingEstimateUsd, projectCaps, renderMaxCostUsd, sendBackAllowed, spentUsd, stepEstimateUsd, type JobStep, type PaidStep, type ProjectCaps } from './budget.ts';
import { JudgeUnavailableError, type Judge } from './judge.ts';
import type { GateFacts } from './verdict.ts';

/**
 * The L1 autopilot (STUDIO_PLAN §3–§4). For a project whose channel is at
 * L1, each time the project settles (a job finished, a person decided, a
 * nudge) it looks at where the project stands and does the one thing a
 * person would do next:
 *
 * - at a stage gate other than the two human ones, it has the Judge score
 *   the artifact under review and acts on the verdict: PASS → the gate's
 *   approval, recorded as "judge" with the judgement's summary as notes;
 *   SEND_BACK → the stage's own revision path with the fixes as the brief
 *   (a script that lacks only the fact checker's verdict: a fact check of
 *   it as it stands), at most SEND_BACK_LIMITS per gate per cycle, then it
 *   escalates;
 *   ESCALATE → nothing, the Judge's reasons on the activity log for the
 *   person;
 * - after an approval, it starts the next stage: story mining, the script,
 *   the whole-script narration with the channel's voice profile (takes that
 *   pass voice QA approved, failing chunks regenerated once), the full
 *   storyboard and the animated render (within the per-video budget);
 * - it never decides Gate 1 (the research dossier, until the Ideas agent
 *   exists) or Gate 2 (the finished render; no publishing exists yet).
 *
 * Before every paid step it checks spent-so-far (the ledger) + the step's
 * estimate against the per-video cap (the channel's when its profile sets
 * one, never above STUDIO_MAX_VIDEO_COST_USD), and escalates instead; a
 * render is given at most the per-render cap (likewise bounded by
 * ANIMATION_MAX_COST_USD). With the kill
 * switch off (AUTOPILOT_ENABLED=false) the Judge only advises: judgements
 * are recorded and shown (every finished render's included), nothing is
 * approved, sent back or started. Every
 * action is one log line and one AUTOPILOT_ACTION event.
 */

export const JUDGE_ACTOR = 'judge';
export const AUTOPILOT_ACTOR = 'autopilot';

export interface AutopilotConfig {
  /** AUTOPILOT_ENABLED: false, the Judge only advises. */
  enabled: boolean;
  /** STUDIO_MAX_VIDEO_COST_USD: the platform's ceiling per video (a channel's profile may set a lower cap). */
  capUsd: number;
  /** ANIMATION_MAX_COST_USD: the platform's ceiling per render (a channel's profile may set a lower cap). */
  animationCeilingUsd: number;
}

export interface AutopilotDeps {
  db: Database;
  projects: ProjectService;
  judge: Judge;
  voice: VoiceService;
  storyboards: StoryboardService;
  animation: AnimationService;
  /** Packages a render the Judge passed (titles, description, thumbnail) before the person sees it. */
  packager?: { package(projectId: string): Promise<unknown> };
  config: AutopilotConfig;
  logger?: Logger;
}

/** The gate each status is decided at (the research dossier is Gate 1: a person's at L1). */
export const GATE_OF_STATUS: Readonly<Partial<Record<ProjectStatus, JudgeGate>>> = {
  RESEARCH_REVIEW: 'RESEARCH',
  STORY_SELECTION: 'STORY_SELECTION',
  STORY_REVIEW: 'STORY',
  SCRIPT_REVIEW: 'SCRIPT',
  VOICE_REVIEW: 'VOICE',
  STORYBOARD_REVIEW: 'STORYBOARD',
};

/** Gates a person decides at L1. */
export const HUMAN_GATES: readonly JudgeGate[] = ['RESEARCH'];

/** The behaviour a level gets: L2 and L3 are not built and run as L1. */
export const effectiveLevel = (level: AutonomyLevel): 'L0' | 'L1' => (level === 'L0' ? 'L0' : 'L1');

/**
 * The approval whose time starts a gate's send-back cycle (the selection's: the story's; a commission's: the story's
 * research). The autopilot never judges the episode's own gates (EPISODE, EPISODE_FINAL: the Director counts their
 * send-backs): theirs are the frame project's script and final approvals, never read.
 */
const CYCLE_GATE: Readonly<Record<JudgeGate, ApprovalGate>> = { RESEARCH: 'RESEARCH', STORY_SELECTION: 'STORY', STORY: 'STORY', SCRIPT: 'SCRIPT', VOICE: 'VOICE', STORYBOARD: 'STORYBOARD', ANIMATION: 'STORYBOARD', COMMISSION: 'RESEARCH', EPISODE: 'SCRIPT', EPISODE_FINAL: 'FINAL_VIDEO' };

/** The step a send-back pays for (none yet for the episode's gates: the autopilot has no revision path for them). */
const REVISION_STEP: Readonly<Record<JudgeGate, JobStep | null>> = { RESEARCH: null, STORY_SELECTION: 'STORY_MINING', STORY: 'STORY_ARCHITECTURE', SCRIPT: 'SCRIPT', VOICE: 'VOICE', STORYBOARD: 'VISUAL_PLAN', ANIMATION: 'ANIMATION_RENDER', COMMISSION: null, EPISODE: null, EPISODE_FINAL: null };

const ACTED: readonly AutopilotAction[] = ['APPROVED', 'SENT_BACK', 'ESCALATED'];

/** The trigger a finished render's job settles with. */
const RENDER_FINISHED = 'ANIMATION_RENDER succeeded';

/**
 * The activity line written each time the autopilot asks the Judge for its advice on a finished render (written
 * before the call: the claim that keeps two processes from asking at once), and again when the Judge could not answer.
 */
export const RENDER_ADVICE_EVENT = 'JUDGE_RENDER_ADVICE';
/** At most this many tries for the Judge's advice on one render… */
export const RENDER_ADVICE_TRIES = 2;
/** …and never two within this long (a Judge that cannot answer is not paid for again on every nudge). */
export const RENDER_ADVICE_RETRY_MS = 3_600_000;

/** The fixes as a revision brief ("1. … (section 3)"), at least a sentence and at most `max` characters. */
export function briefOf(fixes: readonly JudgeFix[], summary: string, max = 5000): string {
  const lines = fixes.map((f, i) => `${i + 1}. ${f.instruction}${f.target ? ` (${f.target})` : ''}`);
  const brief = lines.length ? `The Judge sent this back. Fix:\n${lines.join('\n')}` : `The Judge sent this back: ${summary}`;
  return brief.slice(0, max);
}

/** The checks a fact check of a script version as it stands can settle: the fact checker's answer, and its critical issues on narration changed since. */
const FACT_CHECK_SETTLES: readonly string[] = ['fact_checked', 'fact_check', 'episode.fact-checked'];

/** How a script sent back is revised (the autopilot's activity records which). */
export type ScriptRevisionPath = 'FACT_CHECK' | 'REVISION';

/**
 * How the autopilot sends a script back: a fact check of the version as it stands (the fact checker's call alone)
 * when all it fails is the fact checker's — it did not answer (fact_checked), or the narration changed after its
 * critical issues and waits to be checked again (fact_check, every open issue FACT_RECHECK_REQUIRED); a revision
 * (reviseScript) for anything else: the Judge's own fixes on a version that passed its checks, a rejected section,
 * any other failing check, a critical issue whose words are still spoken, or a record that cannot tell.
 */
export function scriptRevisionPath(facts: GateFacts): ScriptRevisionPath {
  const failing = facts.failedChecks ?? [];
  if (facts.qualityPassed !== false || !failing.length || (facts.rejectedSections ?? []).length) return 'REVISION';
  if (failing.some((c) => c.id === undefined || !FACT_CHECK_SETTLES.includes(c.id))) return 'REVISION';
  const findings = facts.factFindings;
  if (findings === undefined || findings.some((kind) => kind !== 'FACT_RECHECK_REQUIRED')) return 'REVISION';
  if (failing.some((c) => c.id === 'fact_check') && !findings.length) return 'REVISION';
  return 'FACT_CHECK';
}

/** Section numbers a script fix names ("3", "section 3", "§3"). */
export function sectionsOf(fixes: readonly JudgeFix[]): number[] {
  const out = fixes.flatMap((f) => (f.target ? [...f.target.matchAll(/(?:^|section\s*|§\s*)(\d{1,2})(?![\d.])/gi)].map((m) => Number(m[1])) : []));
  return [...new Set(out)].filter((n) => n >= 1).sort((a, b) => a - b);
}

/** Chunk numbers a narration fix names ("#5", "chunk 5"). */
export function chunksOf(fixes: readonly JudgeFix[]): number[] {
  const out = fixes.flatMap((f) => (f.target ? [...f.target.matchAll(/(?:#|chunk\s*)(\d{1,4})/gi)].map((m) => Number(m[1])) : []));
  return [...new Set(out)].filter((n) => n >= 1).sort((a, b) => a - b);
}

/** Beat keys a storyboard fix names (a beat key, or a shot key resolved to its beat). */
export function beatsOf(fixes: readonly JudgeFix[], beatOfShot: Readonly<Record<string, string>>, beats: readonly string[]): string[] {
  const out = fixes.flatMap((f) => (f.target ? [...f.target.matchAll(/\b(VB\d{2,4}|SH\d{2,4})\b/g)].map((m) => (m[1]!.startsWith('SH') ? beatOfShot[m[1]!] : m[1])) : []));
  return [...new Set(out.filter((k): k is string => !!k && beats.includes(k)))];
}

class BudgetRefused extends Error {}

interface Ctx {
  project: Project;
  channel: Channel | null;
  level: AutonomyLevel;
}

const usd = (n: number) => `$${n.toFixed(2)}`;

/** Why nothing paid starts on a project whose channel configuration cannot be read (a clause: "…, but <reason>"). */
const unreadableConfig = (problem: string) => `the channel's configuration cannot be read (${problem}): nothing paid starts until the project's channel guide is fixed`;
const sentence = (clause: string) => clause.charAt(0).toUpperCase() + clause.slice(1);
const short = (s: string, n = 300) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export class Autopilot {
  private readonly logger: Logger;
  private readonly running = new Map<string, Promise<void>>();
  private readonly again = new Set<string>();

  constructor(private readonly deps: AutopilotDeps) {
    this.logger = (deps.logger ?? silentLogger).child({ component: 'autopilot' });
  }

  get enabled(): boolean {
    return this.deps.config.enabled;
  }

  /**
   * Look at the project and act (never throws). One run per project at a
   * time: a nudge while it runs makes it look once more when it is done.
   */
  advance(projectId: string, trigger = 'nudge'): Promise<void> {
    const current = this.running.get(projectId);
    if (current) {
      this.again.add(projectId);
      return current;
    }
    const run = (async () => {
      try {
        do {
          this.again.delete(projectId);
          await this.run(projectId, trigger);
        } while (this.again.has(projectId));
      } catch (err) {
        this.logger.error({ projectId, trigger, err: err instanceof Error ? err.message : String(err) }, 'autopilot failed');
      } finally {
        this.running.delete(projectId);
      }
    })();
    this.running.set(projectId, run);
    return run;
  }

  /** Resolves once no project is being advanced (tests, shutdown). */
  async settled(): Promise<void> {
    while (this.running.size) await Promise.allSettled([...this.running.values()]);
  }

  private async run(projectId: string, trigger: string): Promise<void> {
    // Each step that moves the project without queueing a job (an approval) is followed by the next one.
    for (let i = 0; i < 8; i++) {
      const ctx = await this.context(projectId);
      if (!ctx) return;
      // Every finished render is judged, whatever the level: at L0, and at L1 with the kill switch off, as advice the
      // person sees beside the video (at L1 with the autopilot on, the ANIMATION gate below judges it and acts).
      const l0 = effectiveLevel(ctx.level) === 'L0';
      if ((l0 || !this.enabled) && i === 0 && trigger.startsWith(RENDER_FINISHED)) await this.adviseOnRender(ctx);
      if (l0) return;
      if (!(await this.step(ctx, trigger))) return;
    }
  }

  private async context(projectId: string): Promise<Ctx | null> {
    const project = await this.deps.db.project.findUnique({ where: { id: projectId }, include: { channel: true } });
    if (!project) return null;
    const { channel, ...rest } = project;
    return { project: rest, channel, level: channel?.autonomyLevel ?? 'L0' };
  }

  /** One step; true when the project moved and nothing was queued (look again). */
  private async step(ctx: Ctx, trigger: string): Promise<boolean> {
    const { db } = this.deps;
    const { project } = ctx;
    const active = await db.job.findFirst({ where: { projectId: project.id, status: { in: ['QUEUED', 'RUNNING'] } }, select: { id: true } });
    if (active) return false;
    if (project.status === 'FAILED') {
      const job = await db.job.findFirst({ where: { projectId: project.id, status: 'FAILED' }, orderBy: { completedAt: 'desc' }, select: { id: true, type: true, error: true } });
      await this.escalate(ctx, null, `${job?.type ?? 'A job'} failed in ${project.failedFromStatus ?? 'a phase'}: ${short(job?.error ?? 'unknown error')}. Retry it or rewind the project.`, `failed:${job?.id ?? project.phaseSeq}`);
      return false;
    }
    const gate = GATE_OF_STATUS[project.status];
    // The research dossier is the person's gate unless they already approved the idea it came from (Gate 1 is
    // then the idea, and the Judge decides the research like every gate after it).
    if (gate && HUMAN_GATES.includes(gate) && !(gate === 'RESEARCH' && (await this.fromApprovedIdea(project.id)))) return false;
    if (gate) return this.atGate(ctx, gate);
    if (!this.enabled) {
      // The kill switch stops every action, never the Judge: a finished render not judged yet is judged as advice.
      if (project.status === 'STORYBOARD_APPROVED' && !trigger.startsWith(RENDER_FINISHED)) await this.adviseOnRender(ctx);
      return false;
    }
    try {
      switch (project.status) {
        case 'RESEARCH_COMPLETE':
          return await this.start(ctx, 'STORY_MINING', await stepEstimateUsd(db, project.id, 'STORY_MINING'), async () => {
            await this.deps.projects.enqueueJob(project.id, { type: 'STORY_MINING', input: {} }, AUTOPILOT_ACTOR);
            return 'Autopilot started story mining on the approved research dossier';
          });
        case 'STORY_APPROVED':
          return await this.start(ctx, 'SCRIPT', await stepEstimateUsd(db, project.id, 'SCRIPT'), async () => {
            await this.deps.projects.generateScript(project.id, {}, AUTOPILOT_ACTOR);
            return 'Autopilot started the script from the approved story architecture';
          });
        case 'SCRIPT_APPROVED':
          return await this.startNarration(ctx);
        case 'VOICE_COMPLETE':
          return await this.startStoryboard(ctx);
        case 'STORYBOARD_APPROVED':
          return await this.startRender(ctx);
        default:
          return false;
      }
    } catch (err) {
      if (err instanceof BudgetRefused) return false;
      if (err instanceof DomainError || err instanceof TransitionError) {
        await this.escalate(ctx, null, `The autopilot could not start the next step in ${project.status}: ${err.message}`, `start:${project.status}:${err.message.slice(0, 80)}`);
        return false;
      }
      throw err;
    }
  }

  // ── Gates ─────────────────────────────────────────────────────────────────

  private async atGate(ctx: Ctx, gate: JudgeGate): Promise<boolean> {
    const { db, judge } = this.deps;
    const { project } = ctx;
    if (gate === 'VOICE' && this.enabled && !(await this.approvePassingTakes(ctx))) return false;
    const artifact = await loadGateArtifact(this.deps, project.id, gate);
    if (!artifact) {
      await this.escalate(ctx, gate, `Nothing is under review at the gate for ${JUDGE_GATE_LABELS[gate]} (${project.status}): it is yours to look at`, `none:${gate}:${project.phaseSeq}`);
      return false;
    }
    const existing = await db.judgement.findFirst({ where: { projectId: project.id, gate, artifactId: artifact.id }, orderBy: { createdAt: 'desc' } });
    if (existing) {
      const acted = await this.actionOn(project.id, existing.id);
      if (acted) {
        if (acted !== 'ESCALATED') await this.escalate(ctx, gate, `${artifact.label} was ${acted === 'APPROVED' ? 'approved by the Judge' : 'sent back'} and is still under review: nothing new came of it, so it is yours now`, `stuck:${existing.id}`);
        return false;
      }
      if (!this.enabled) return false;
    }
    let j: Judgement;
    if (existing) j = existing;
    else {
      try {
        const r = await judge.judge(project.id, gate, { level: ctx.level, advisory: !this.enabled, capUsd: this.deps.config.capUsd, artifact });
        if (!r) return false;
        j = r.judgement;
      } catch (err) {
        if (!(err instanceof JudgeUnavailableError)) throw err;
        await this.escalate(ctx, gate, `${err.message}. Ask again from the Judge panel, or decide it yourself`, `unavailable:${artifact.id}`);
        return false;
      }
    }
    if (!this.enabled) {
      await this.record(ctx, 'ADVISED', gate, j.id, `Judge advised ${j.verdict} on ${artifact.label}; the autopilot is off (AUTOPILOT_ENABLED=false), so the decision is yours: ${short(j.summary)}`);
      return false;
    }
    return this.act(ctx, gate, artifact, j);
  }

  private async act(ctx: Ctx, gate: JudgeGate, artifact: GateArtifact, j: Judgement): Promise<boolean> {
    const { project } = ctx;
    const fixes = (j.fixes ?? []) as unknown as JudgeFix[];
    if (j.verdict === 'ESCALATE') {
      await this.record(ctx, 'ESCALATED', gate, j.id, `Judge escalated ${artifact.label} to you: ${short(j.summary, 600)}`);
      return false;
    }
    if (j.verdict === 'PASS') {
      try {
        const moved = await this.pass(ctx, gate, artifact, j);
        await this.record(ctx, 'APPROVED', gate, j.id, `Judge approved ${artifact.label}${j.score !== null ? ` (${j.score.toFixed(1)}/10)` : ''}: ${short(j.summary, 600)}`);
        return moved;
      } catch (err) {
        if (err instanceof BudgetRefused) {
          await this.record(ctx, 'ESCALATED', gate, j.id, `Judge passed ${artifact.label}, but ${err.message}`);
          return false;
        }
        if (!(err instanceof DomainError || err instanceof TransitionError)) throw err;
        await this.record(ctx, 'ESCALATED', gate, j.id, `Judge passed ${artifact.label}, but it could not be approved: ${short(err.message, 600)}`);
        return false;
      }
    }
    const used = await this.sendBacks(project.id, gate);
    const limit = SEND_BACK_LIMITS[gate];
    if (!sendBackAllowed(gate, used)) {
      await this.record(ctx, 'ESCALATED', gate, j.id, `Judge would send ${artifact.label} back again, but it has been sent back ${used} time(s) already (the limit is ${limit}): it is yours now — ${short(j.summary, 500)}`);
      return false;
    }
    try {
      const how = await this.sendBack(ctx, gate, artifact, j, fixes);
      await this.record(ctx, 'SENT_BACK', gate, j.id, `Judge sent ${artifact.label} back (${used + 1} of ${limit})${how ? ` for ${how.what}` : ''}: ${short(fixes.map((f) => f.instruction).join(' · ') || j.summary, 600)}`, { fixes: fixes.length, ...(how ? { revision: how.path } : {}) });
      return false;
    } catch (err) {
      const message = err instanceof BudgetRefused ? err.message : err instanceof DomainError || err instanceof TransitionError ? `it could not be sent back: ${err.message}` : null;
      if (message === null) throw err;
      await this.record(ctx, 'ESCALATED', gate, j.id, `Judge sent ${artifact.label} back, but ${short(message, 600)}`);
      return false;
    }
  }

  /** The gate's approval as the Judge (true), or the next phase started from the selection (false: a job is queued). */
  private async pass(ctx: Ctx, gate: JudgeGate, artifact: GateArtifact, j: Judgement): Promise<boolean> {
    const { projects, db } = this.deps;
    const { project } = ctx;
    if (gate === 'STORY_SELECTION') {
      // Counted again (a person may have changed the selection since it was judged), against the limits the pack was mined with.
      const pack = await db.storyPack.findUnique({ where: { id: artifact.id }, select: { stats: true } });
      const count = await db.storyCandidate.count({ where: { packId: artifact.id, selected: true, status: { not: 'REJECTED' } } });
      const problem = selectionProblem(count, packSelectionLimits(pack?.stats));
      if (problem) throw new DomainError(problem, 409, 'CONFLICT');
      await this.budget(ctx, 'STORY_ARCHITECTURE', await stepEstimateUsd(db, project.id, 'STORY_ARCHITECTURE'), 'the story architecture');
      await projects.enqueueJob(project.id, { type: 'STORY_ARCHITECTURE', input: {} }, AUTOPILOT_ACTOR);
      return false;
    }
    await projects.recordApproval(project.id, { gate: gate as ApprovalGate, decision: 'APPROVED', notes: `Judge (${j.rubricVersion}${j.score !== null ? `, ${j.score.toFixed(1)}/10` : ''}): ${j.summary}`.slice(0, 5000), artifactId: artifact.id }, JUDGE_ACTOR);
    return true;
  }

  /** The stage's own revision path, with the fixes as its brief (a script's: which path it took, and what was asked for). */
  private async sendBack(ctx: Ctx, gate: JudgeGate, artifact: GateArtifact, j: Judgement, fixes: readonly JudgeFix[]): Promise<{ path: ScriptRevisionPath; what: string } | null> {
    const { projects, db, voice, storyboards } = this.deps;
    const { project } = ctx;
    const step = REVISION_STEP[gate];
    if (!step) throw new DomainError(`${JUDGE_GATE_LABELS[gate]} has no revision path for the autopilot`, 409, 'CONFLICT');
    const brief = briefOf(fixes, j.summary);
    const version = artifact.version ?? 1;
    switch (gate) {
      case 'STORY_SELECTION':
        await this.budget(ctx, step, await stepEstimateUsd(db, project.id, step), 'another story-mining pass');
        await projects.restartPhase(project.id, 'STORY_MINING', { notes: brief }, AUTOPILOT_ACTOR, `The Judge sent the story selection back: ${short(brief, 200)}`);
        return null;
      case 'STORY':
        await this.budget(ctx, step, await stepEstimateUsd(db, project.id, step), 'the architecture revision');
        await projects.reviseArchitecture(project.id, { baseVersion: version, brief, aspects: [] }, AUTOPILOT_ACTOR);
        return null;
      case 'SCRIPT': {
        // All it lacks is the fact checker's verdict on it as it stands: that check alone, priced as one.
        if (scriptRevisionPath(artifact.facts) === 'FACT_CHECK') {
          await this.budget(ctx, 'FACT_CHECK', await factCheckEstimateUsd(db, project.id), 'a fact check of the script');
          await projects.factCheckScript(project.id, { baseVersion: version }, AUTOPILOT_ACTOR);
          return { path: 'FACT_CHECK', what: `a fact check of v${version} as it stands` };
        }
        const known = (await db.scene.findMany({ where: { scriptId: artifact.id, sequenceNumber: { not: null } }, select: { sequenceNumber: true } })).map((s) => s.sequenceNumber!);
        const sections = sectionsOf(fixes).filter((n) => known.includes(n));
        await this.budget(ctx, step, await stepEstimateUsd(db, project.id, step), 'the script revision');
        await projects.reviseScript(project.id, { baseVersion: version, sections, brief }, AUTOPILOT_ACTOR);
        return { path: 'REVISION', what: sections.length ? `a rewrite of section${sections.length > 1 ? 's' : ''} ${sections.join(', ')}` : 'a revision of the whole script' };
      }
      case 'VOICE': {
        const numbers = chunksOf(fixes);
        const chunks = await db.voiceChunk.findMany({ where: { runId: artifact.runId!, chunkIndex: { in: numbers.map((n) => n - 1) } }, select: { id: true } });
        if (!chunks.length) throw new DomainError('the Judge named no chunk to take again', 409, 'CONFLICT');
        await this.budget(ctx, step, await this.takesEstimateUsd(artifact.runId!, chunks.length), `new takes of ${chunks.length} chunk(s)`);
        await voice.regenerate(artifact.runId!, { chunkIds: chunks.map((c) => c.id), confirm: true, note: brief.slice(0, 1000) }, AUTOPILOT_ACTOR);
        await this.record(ctx, 'REGENERATED', gate, j.id, `Autopilot asked for new takes of chunk(s) ${numbers.join(', ')} of ${artifact.label}`);
        return null;
      }
      case 'STORYBOARD': {
        const named = beatsOf(fixes, artifact.facts.beatOfShot ?? {}, artifact.beatKeys ?? []);
        const beatKeys = (named.length ? named : (artifact.beatKeys ?? [])).slice(0, 40);
        if (!beatKeys.length) throw new DomainError('the storyboard has no beat to re-plan', 409, 'CONFLICT');
        await this.budget(ctx, step, await stepEstimateUsd(db, project.id, step), 'the storyboard re-plan');
        await storyboards.regenerateBeats(artifact.id, { beatKeys, instructions: brief.slice(0, 2000), expectedVersion: version, confirm: true }, AUTOPILOT_ACTOR);
        return null;
      }
      default:
        throw new DomainError(`${JUDGE_GATE_LABELS[gate]} is a person's gate`, 409, 'CONFLICT');
    }
  }

  // ── Starting the next stage ───────────────────────────────────────────────

  private async start(ctx: Ctx, step: JobStep, estimateUsd: number | null, go: () => Promise<string>): Promise<false> {
    await this.budget(ctx, step, estimateUsd, STAGE_NAMES[step]);
    const message = await go();
    await this.record(ctx, 'STARTED', null, null, `${message} (about ${usd(estimateUsd ?? 0)})`, { step });
    return false;
  }

  /** The whole-script narration with the channel's voice profile (the project's production profile when the channel has none). */
  private async startNarration(ctx: Ctx): Promise<false> {
    const { db, voice } = this.deps;
    const { project, channel } = ctx;
    const profile = channel?.voiceProfileFamilyId ? await familyCurrent(db, channel.voiceProfileFamilyId) : null;
    const request = { scope: { kind: 'FULL' as const }, ...(profile ? { profileId: profile.id } : {}) };
    const plan = await voice.plan(project.id, request, AUTOPILOT_ACTOR);
    if (plan.blocked) {
      await this.escalate(ctx, 'VOICE', `The whole-script narration cannot start: ${plan.blocked}`, `voice-blocked:${plan.blocked.slice(0, 120)}`);
      return false;
    }
    return this.start(ctx, 'VOICE', plan.estimate.estimatedCostUsd, async () => {
      const { run } = await voice.createRun(project.id, { ...request, selectionRevision: plan.configuration.selectionRevision, confirm: true }, AUTOPILOT_ACTOR);
      return `Autopilot started the whole-script narration (voice run ${run}, ${plan.profile.name} v${plan.profile.version}${profile ? ', the channel\'s voice profile' : ''}, ${plan.estimate.characters} characters)`;
    });
  }

  /** The storyboard of the whole film, on the narration the VOICE gate approved. */
  private async startStoryboard(ctx: Ctx): Promise<false> {
    const { db, storyboards } = this.deps;
    const { project } = ctx;
    const gate = await db.approval.findFirst({ where: { projectId: project.id, gate: 'VOICE', decision: 'APPROVED' }, orderBy: { createdAt: 'desc' }, select: { voiceAssembly: { select: { id: true, runId: true } } } });
    if (!gate?.voiceAssembly) {
      await this.escalate(ctx, 'STORYBOARD', 'No narration is approved at the VOICE gate: the storyboard is planned on it', `no-narration:${project.phaseSeq}`);
      return false;
    }
    const production = await storyboards.production(project.id);
    return this.start(ctx, 'VISUAL_PLAN', await stepEstimateUsd(db, project.id, 'VISUAL_PLAN'), async () => {
      await storyboards.generate(project.id, { narration: { runId: gate.voiceAssembly!.runId, assemblyId: gate.voiceAssembly!.id }, selectionRevision: production.revision, confirm: true }, AUTOPILOT_ACTOR);
      return 'Autopilot started the storyboard of the whole film on the approved narration';
    });
  }

  /** The animated render of the approved storyboard (once: a finished render is Gate 2, a person's). */
  private async startRender(ctx: Ctx): Promise<false> {
    const { db, animation } = this.deps;
    const { project } = ctx;
    const approved = await db.storyboard.findFirst({ where: { projectId: project.id, scope: 'FULL', status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true, version: true } });
    if (!approved) return false;
    const renders = await db.animationRender.findMany({ where: { storyboardId: approved.id }, orderBy: { createdAt: 'desc' }, include: { job: { select: { status: true, error: true } } } });
    if (renders.length) {
      const last = renders[0]!;
      const failed = last.status === 'FAILED' || last.job?.status === 'FAILED' || last.job?.status === 'CANCELLED';
      if (failed) await this.escalate(ctx, null, `The animated render of storyboard v${approved.version} failed: ${short(last.error ?? last.job?.error ?? 'see the Animation page')}. Render it again from the Animation page.`, `render-failed:${last.id}`);
      if (last.status === 'SUCCEEDED') return this.judgeRender(ctx, approved, renders.length);
      return false;
    }
    const estimate = await animation.estimate(project.id, approved.id, approved.version);
    if (estimate.blocked) {
      await this.escalate(ctx, null, `The animated render cannot start: ${estimate.blocked}`, `render-blocked:${approved.id}:${estimate.blocked.slice(0, 80)}`);
      return false;
    }
    const check = await this.budget(ctx, 'ANIMATION_RENDER', estimate.totalUsd, 'the animated render');
    const ceiling = await this.renderCeiling(ctx, estimate.totalUsd, 'the animated render');
    const maxCostUsd = renderMaxCostUsd(Math.min(ceiling.usd, check.remainingUsd), estimate.totalUsd ?? 0);
    return this.start(ctx, 'ANIMATION_RENDER', estimate.totalUsd, async () => {
      await animation.render(project.id, { storyboardId: approved.id, version: approved.version, confirm: true, maxCostUsd }, AUTOPILOT_ACTOR);
      return `Autopilot requested the animated render of storyboard v${approved.version} (ceiling ${usd(maxCostUsd)}${ceiling.source === 'channel' ? ", the channel's cap per render" : ''})`;
    });
  }

  /** Whether the project was started from an idea the person approved at Gate 1. */
  private async fromApprovedIdea(projectId: string): Promise<boolean> {
    return !!(await this.deps.db.channelIdea.findFirst({ where: { projectId, status: 'STARTED' }, select: { id: true } }));
  }

  /**
   * L0, or the kill switch off: the Judge's advice on the newest finished render, once. Never on a render Gate 2 has
   * decided (approved for publishing, or the project past it); at most RENDER_ADVICE_TRIES tries per render, an hour
   * apart, each claimed in the database before the call (claimAdvice), so a Judge that cannot answer is recorded and
   * not asked again on every nudge, and two processes never ask at once.
   */
  private async adviseOnRender(ctx: Ctx): Promise<void> {
    const { db, judge, config } = this.deps;
    const { project } = ctx;
    const artifact = await loadGateArtifact(this.deps, project.id, 'ANIMATION');
    if (!artifact) return;
    if (await db.judgement.findFirst({ where: { projectId: project.id, gate: 'ANIMATION', artifactId: artifact.id }, select: { id: true } })) return;
    if (await this.gate2Decided(project, artifact.id)) return;
    const attempt = await this.claimAdvice(project.id, artifact);
    if (attempt === null) return;
    try {
      const r = await judge.judge(project.id, 'ANIMATION', { level: ctx.level, advisory: true, capUsd: config.capUsd, artifact });
      if (r) await this.record(ctx, 'ADVISED', 'ANIMATION', r.judgement.id, `Judge on ${artifact.label}: ${r.judgement.verdict} — ${short(r.judgement.summary, 600)}`);
    } catch (err) {
      if (!(err instanceof JudgeUnavailableError)) throw err;
      const next = attempt < RENDER_ADVICE_TRIES ? 'it is asked again in an hour at the earliest' : 'it is not asked again on its own: ask it about the render from the Animation page';
      await db.projectEvent.create({ data: { projectId: project.id, type: RENDER_ADVICE_EVENT, message: `The Judge could not advise on ${artifact.label} (try ${attempt} of ${RENDER_ADVICE_TRIES}): ${short(err.message)}; ${next}`.slice(0, 2000), data: { renderId: artifact.id, attempt, outcome: 'FAILED' } } });
      this.logger.warn({ projectId: project.id, renderId: artifact.id, attempt, err: err.message }, 'the Judge could not advise on the render');
    }
  }

  /** Whether Gate 2 has decided the render: approved for publishing (a publication that has not failed), or the project is past it. */
  private async gate2Decided(project: Project, renderId: string): Promise<boolean> {
    if (project.status === 'APPROVED' || project.status === 'PUBLISHED') return true;
    return !!(await this.deps.db.publication.findFirst({ where: { renderId, status: { not: 'FAILED' } }, select: { id: true } }));
  }

  /**
   * Claims the next try for the Judge's advice on a render: its number, or null when it is judged already, was tried
   * RENDER_ADVICE_TRIES times, was tried within RENDER_ADVICE_RETRY_MS, or another process is claiming it right now.
   * The claim is an activity line written under a transaction-scoped advisory lock on the render, so it holds across
   * processes without keeping a connection open during the Judge's call.
   */
  private async claimAdvice(projectId: string, artifact: GateArtifact): Promise<number | null> {
    return this.deps.db.$transaction(async (tx) => {
      const [lock] = await tx.$queryRaw<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${`judge-render-advice:${artifact.id}`}, 0)) AS locked`;
      if (!lock?.locked) return null;
      if (await tx.judgement.findFirst({ where: { projectId, gate: 'ANIMATION', artifactId: artifact.id }, select: { id: true } })) return null;
      const tries = await tx.projectEvent.findMany({
        where: { projectId, type: RENDER_ADVICE_EVENT, AND: [{ data: { path: ['renderId'], equals: artifact.id } }, { data: { path: ['outcome'], equals: 'ASKED' } }] },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true },
      });
      if (tries.length >= RENDER_ADVICE_TRIES) return null;
      if (tries[0] && Date.now() - tries[0].createdAt.getTime() < RENDER_ADVICE_RETRY_MS) return null;
      const attempt = tries.length + 1;
      await tx.projectEvent.create({ data: { projectId, type: RENDER_ADVICE_EVENT, message: `The autopilot asked the Judge for its advice on ${artifact.label} (try ${attempt} of ${RENDER_ADVICE_TRIES})`, data: { renderId: artifact.id, attempt, outcome: 'ASKED' } } });
      return attempt;
    });
  }

  /**
   * The ANIMATION gate: the finished render is judged before it reaches the
   * person (Gate 2 stays theirs). A measured fault sends it back: rendered
   * again with the Judge's fixes per shot (at most SEND_BACK_LIMITS.ANIMATION
   * times), then escalated with the faults listed. A pass is reported as ready
   * for the person, never approved on their behalf.
   */
  private async judgeRender(ctx: Ctx, approved: { id: string; version: number }, rendered: number): Promise<false> {
    const { db, judge, animation, config } = this.deps;
    const { project } = ctx;
    const artifact = await loadGateArtifact(this.deps, project.id, 'ANIMATION');
    if (!artifact) return false;
    const existing = await db.judgement.findFirst({ where: { projectId: project.id, gate: 'ANIMATION', artifactId: artifact.id }, orderBy: { createdAt: 'desc' } });
    if (existing && (await this.actionOn(project.id, existing.id))) return false;
    let j: Judgement;
    if (existing) j = existing;
    else {
      try {
        const r = await judge.judge(project.id, 'ANIMATION', { level: ctx.level, advisory: !this.enabled, capUsd: config.capUsd, artifact });
        if (!r) return false;
        j = r.judgement;
      } catch (err) {
        if (!(err instanceof JudgeUnavailableError)) throw err;
        await this.escalate(ctx, 'ANIMATION', `${err.message}. Watch the render yourself`, `unavailable:${artifact.id}`);
        return false;
      }
    }
    if (!this.enabled) {
      await this.record(ctx, 'ADVISED', 'ANIMATION', j.id, `Judge advised ${j.verdict} on ${artifact.label}; the autopilot is off, so it is yours: ${short(j.summary)}`);
      return false;
    }
    if (j.verdict === 'PASS') {
      // Packaged before it reaches the person (title options, description with chapters, thumbnail), within the budget.
      let packaged = '';
      if (this.deps.packager) {
        try {
          await this.budget(ctx, 'PACKAGE', packagingEstimateUsd((await resolveChannelConfig(db, project.id)).profile.publishing), 'packaging');
          await this.deps.packager.package(project.id);
          packaged = ', packaged (titles, description, thumbnail)';
        } catch (err) {
          if (err instanceof BudgetRefused) packaged = `; not packaged: ${err.message}; package it from the Inbox if you choose to spend it`;
          else packaged = `; packaging failed (${short(err instanceof Error ? err.message : String(err), 200)}): package it from the Inbox`;
        }
      }
      await this.record(ctx, 'APPROVED', 'ANIMATION', j.id, `Judge passed ${artifact.label}${j.score !== null ? ` (${j.score.toFixed(1)}/10)` : ''}${packaged}: it is ready for you to watch (Gate 2) — ${short(j.summary, 500)}`);
      return false;
    }
    if (j.verdict === 'ESCALATE') {
      await this.record(ctx, 'ESCALATED', 'ANIMATION', j.id, `Judge escalated ${artifact.label} to you: ${short(j.summary, 600)}`);
      return false;
    }
    const used = rendered - 1;
    const fixes = (j.fixes ?? []) as unknown as JudgeFix[];
    if (!sendBackAllowed('ANIMATION', used)) {
      await this.record(ctx, 'ESCALATED', 'ANIMATION', j.id, `Judge would send ${artifact.label} back again, but it has been rendered ${rendered} time(s) (the limit is ${SEND_BACK_LIMITS.ANIMATION + 1}): it is yours now — ${short(fixes.map((f) => f.instruction).join(' · ') || j.summary, 600)}`);
      return false;
    }
    const byShot: Record<string, string[]> = {};
    for (const f of fixes) (byShot[f.target ?? '*'] ??= []).push(f.instruction.slice(0, 500));
    for (const k of Object.keys(byShot)) byShot[k] = byShot[k]!.slice(0, 8);
    const estimate = await animation.estimate(project.id, approved.id, approved.version);
    if (estimate.blocked) {
      await this.record(ctx, 'ESCALATED', 'ANIMATION', j.id, `Judge sent ${artifact.label} back, but a new render cannot start: ${estimate.blocked}`);
      return false;
    }
    let maxCostUsd: number;
    try {
      const check = await this.budget(ctx, 'ANIMATION_RENDER', estimate.totalUsd, 'the render again');
      const ceiling = await this.renderCeiling(ctx, estimate.totalUsd, 'the render again');
      maxCostUsd = renderMaxCostUsd(Math.min(ceiling.usd, check.remainingUsd), estimate.totalUsd ?? 0);
    } catch (err) {
      if (err instanceof BudgetRefused) return false;
      throw err;
    }
    await animation.render(project.id, { storyboardId: approved.id, version: approved.version, confirm: true, maxCostUsd }, AUTOPILOT_ACTOR, { fixes: byShot });
    await this.record(ctx, 'SENT_BACK', 'ANIMATION', j.id, `Judge sent ${artifact.label} back (${used + 1} of ${SEND_BACK_LIMITS.ANIMATION}) and the autopilot rendered it again with the fixes: ${short(fixes.map((f) => f.instruction).join(' · ') || j.summary, 600)}`, { fixes: fixes.length });
    return false;
  }

  /** VOICE_REVIEW: every current take that passes voice QA approved as the Judge (false: nothing to approve, it was escalated). */
  private async approvePassingTakes(ctx: Ctx): Promise<boolean> {
    const { voice } = this.deps;
    const { project } = ctx;
    const run = await this.fullRun(project.id);
    if (!run) {
      await this.escalate(ctx, 'VOICE', 'There is no whole-script narration of the approved script to approve: narrate the whole script', `no-full-run:${project.phaseSeq}`);
      return false;
    }
    const r = await voice.approveAll(run.id, JUDGE_ACTOR);
    if (r.approved) await this.record(ctx, 'APPROVED', 'VOICE', null, `Judge approved ${r.approved} take(s) of voice run ${run.number} that pass voice QA${r.skipped ? `; ${r.skipped} fail it` : ''}`, { runId: run.id, takes: r.approved });
    return true;
  }

  private async fullRun(projectId: string) {
    const approved = await this.deps.db.script.findFirst({ where: { projectId, status: 'APPROVED' }, orderBy: { version: 'desc' }, select: { id: true } });
    if (!approved) return null;
    return this.deps.db.voiceRun.findFirst({ where: { projectId, scriptId: approved.id, kind: 'FULL' }, orderBy: { number: 'desc' }, select: { id: true, number: true } });
  }

  /** New takes of `n` chunks: the run's recorded spend per take so far × n (nothing recorded: nothing). */
  private async takesEstimateUsd(runId: string, n: number): Promise<number> {
    const takes = await this.deps.db.voiceGeneration.count({ where: { runId } });
    const rows = await this.deps.db.$queryRaw<{ total: string | null }[]>`
      SELECT SUM(COALESCE(pc.actual_cost_usd, pc.estimated_cost_usd, 0))::text AS total
        FROM voice_generations g JOIN provider_calls pc ON pc.id = g.provider_call_id WHERE g.run_id = ${runId}::uuid`;
    const spent = rows[0]?.total ? Number(rows[0].total) : 0;
    return takes ? (spent / takes) * n : 0;
  }

  // ── Budget, bounds and the activity log ───────────────────────────────────

  /**
   * The project's caps: its channel's within the platform's. A channel configuration that cannot be read is its own
   * escalation (not a cost overrun) and BudgetRefused: nothing paid starts on a budget nobody can read.
   */
  private async caps(ctx: Ctx): Promise<ProjectCaps> {
    const { db, config } = this.deps;
    try {
      return await projectCaps(db, ctx.project.id, { videoUsd: config.capUsd, animationUsd: config.animationCeilingUsd });
    } catch (err) {
      if (!(err instanceof ChannelConfigError)) throw err;
      const reason = unreadableConfig(err.message);
      await this.escalate(ctx, null, sentence(reason), `config:${ctx.project.status}:${ctx.project.phaseSeq}`);
      throw new BudgetRefused(reason);
    }
  }

  /** Spent so far + the step's estimate within the per-video cap, or an escalation (COST_OVERRUN) and BudgetRefused. */
  private async budget(ctx: Ctx, step: PaidStep, estimateUsd: number | null, what: string) {
    const caps = await this.caps(ctx);
    const check = budgetCheck(await spentUsd(this.deps.db, ctx.project.id), estimateUsd, caps.videoUsd, what, VIDEO_CAP_NAMES[caps.video]);
    if (check.ok) return check;
    await this.escalate(ctx, null, `Cost overrun: ${check.reason}`, `budget:${ctx.project.status}:${step}:${ctx.project.phaseSeq}`);
    throw new BudgetRefused(check.reason);
  }

  /** The most a render may be given (the per-render cap that applied), or an escalation and BudgetRefused when its estimate is above it. */
  private async renderCeiling(ctx: Ctx, estimateUsd: number | null, what: string): Promise<{ usd: number; source: ProjectCaps['animation'] }> {
    const caps = await this.caps(ctx);
    if (estimateUsd !== null && estimateUsd > caps.animationUsd) {
      const reason = `${what} (about ${usd(estimateUsd)}) is above the cap per render of ${usd(caps.animationUsd)} (${ANIMATION_CAP_NAMES[caps.animation]})`;
      await this.escalate(ctx, null, `Cost overrun: ${reason}`, `render-cap:${ctx.project.status}:${ctx.project.phaseSeq}:${caps.animationUsd}`);
      throw new BudgetRefused(reason);
    }
    return { usd: caps.animationUsd, source: caps.animation };
  }

  /** Send-backs of this gate since its last approval (the selection's: since the story's). */
  private async sendBacks(projectId: string, gate: JudgeGate): Promise<number> {
    const last = await this.deps.db.approval.findFirst({ where: { projectId, gate: CYCLE_GATE[gate], decision: 'APPROVED' }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
    return this.deps.db.projectEvent.count({
      where: {
        projectId,
        type: EVENT.AUTOPILOT_ACTION,
        ...(last ? { createdAt: { gt: last.createdAt } } : {}),
        AND: [{ data: { path: ['action'], equals: 'SENT_BACK' } }, { data: { path: ['gate'], equals: gate } }],
      },
    });
  }

  /** What the autopilot did with a judgement (approved, sent back, escalated), if anything. */
  private async actionOn(projectId: string, judgementId: string): Promise<AutopilotAction | null> {
    const events = await this.deps.db.projectEvent.findMany({ where: { projectId, type: EVENT.AUTOPILOT_ACTION, data: { path: ['judgementId'], equals: judgementId } }, orderBy: { createdAt: 'desc' }, select: { data: true } });
    for (const e of events) {
      const action = (e.data as { action?: AutopilotAction }).action;
      if (action && ACTED.includes(action)) return action;
    }
    return null;
  }

  /** An escalation that names no judgement, written once for the same situation (`key`). */
  private async escalate(ctx: Ctx, gate: JudgeGate | null, message: string, key: string): Promise<void> {
    const last = await this.deps.db.projectEvent.findFirst({ where: { projectId: ctx.project.id, type: EVENT.AUTOPILOT_ACTION }, orderBy: { createdAt: 'desc' }, select: { data: true } });
    if ((last?.data as { key?: string } | null)?.key === key) return;
    await this.record(ctx, 'ESCALATED', gate, null, message, { key });
  }

  /** One log line and one AUTOPILOT_ACTION event. */
  private async record(ctx: Ctx, action: AutopilotAction, gate: JudgeGate | null, judgementId: string | null, message: string, extra: Record<string, unknown> = {}): Promise<void> {
    const { project } = ctx;
    await this.deps.db.projectEvent.create({
      data: { projectId: project.id, type: EVENT.AUTOPILOT_ACTION, message: message.slice(0, 2000), data: { action, gate, judgementId, status: project.status, level: ctx.level, ...extra } as Prisma.InputJsonValue },
    });
    this.logger.info({ projectId: project.id, project: project.slug, action, gate, judgementId, status: project.status, ...extra }, message);
  }

  // ── State ─────────────────────────────────────────────────────────────────

  /** Where the autopilot stands on a project (the project page's next step). */
  async state(projectId: string): Promise<AutopilotStateView> {
    const { db, config } = this.deps;
    const ctx = await this.context(projectId);
    // The cap shown is the one that applies (the channel's when lower); one that cannot be read shows why, and no cap.
    const caps = await projectCaps(db, projectId, { videoUsd: config.capUsd, animationUsd: config.animationCeilingUsd }).catch((err: unknown) => {
      if (err instanceof ChannelConfigError) return err;
      throw err;
    });
    const spent = await spentUsd(db, projectId);
    const budget: AutopilotStateView['budget'] = caps instanceof ChannelConfigError ? { spentUsd: spent, capUsd: null, capError: sentence(unreadableConfig(caps.message)) } : { spentUsd: spent, capUsd: caps.videoUsd, capSource: caps.video };
    const base = { level: ctx?.level ?? 'L0', enabled: this.enabled, budget } as const;
    if (!ctx || effectiveLevel(ctx.level) === 'L0') return { ...base, state: 'OFF', stage: null, reason: null };
    const { project } = ctx;
    const gate = GATE_OF_STATUS[project.status];
    const stageOf = (s: ProjectStatus) => {
      const stage = STATUS_DEFINITIONS[s].stage;
      return stage ? STAGE_LABELS[stage].toLowerCase() : null;
    };
    const waiting = (stage: string | null, reason: string): AutopilotStateView => ({ ...base, state: 'WAITING', stage, reason });
    if (project.status === 'FAILED') return waiting(project.failedFromStatus ? stageOf(project.failedFromStatus) : null, 'A job failed: retry it or rewind the project.');
    if (gate && HUMAN_GATES.includes(gate)) return waiting(`Gate 1: ${JUDGE_GATE_LABELS[gate]}`, 'At L1 you approve the idea: the research dossier. The autopilot takes it from there.');
    const active = await db.job.findFirst({ where: { projectId, status: { in: ['QUEUED', 'RUNNING'] } }, orderBy: { createdAt: 'desc' }, select: { type: true } });
    if (active) return { ...base, state: 'WORKING', stage: active.type === 'ANIMATION_RENDER' ? 'animation' : stageOf(project.status), reason: null };
    if (project.status === 'STORYBOARD_APPROVED') {
      const done = await db.animationRender.findFirst({ where: { projectId, status: 'SUCCEEDED' }, select: { id: true } });
      if (done) return waiting('Gate 2: the finished video', 'Watch the animated video and approve it: Gate 2 is yours (publishing comes later).');
    }
    const last = await db.projectEvent.findFirst({ where: { projectId, type: EVENT.AUTOPILOT_ACTION, createdAt: { gte: project.statusChangedAt } }, orderBy: { createdAt: 'desc' }, select: { message: true, data: true } });
    const lastAction = (last?.data as { action?: AutopilotAction } | null)?.action;
    if (lastAction === 'ESCALATED' || (!this.enabled && gate)) {
      const stage = gate ? JUDGE_GATE_LABELS[gate] : stageOf(project.status);
      return waiting(stage, lastAction === 'ESCALATED' ? last!.message : 'The autopilot is off (AUTOPILOT_ENABLED=false): the Judge only advises; decide the gate yourself.');
    }
    if (!this.enabled) return waiting(stageOf(project.status), 'The autopilot is off (AUTOPILOT_ENABLED=false): start the next step yourself.');
    return { ...base, state: 'WORKING', stage: gate ? JUDGE_GATE_LABELS[gate] : stageOf(project.status), reason: null };
  }
}

const STAGE_NAMES: Readonly<Record<JobStep, string>> = {
  STORY_MINING: 'story mining',
  STORY_ARCHITECTURE: 'the story architecture',
  SCRIPT: 'the script',
  VOICE: 'the whole-script narration',
  VISUAL_PLAN: 'the storyboard',
  ANIMATION_RENDER: 'the animated render',
};
