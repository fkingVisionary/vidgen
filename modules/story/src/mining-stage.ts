import { scriptStyleProfile, withScriptStyle, type FictionDevicePolicy, type ScriptStyleProfile } from '@docengine/core';
import { projectStoryChannel, sizingMinutes } from './style.ts';
import {
  CURRENT_STORY_ENGINE,
  HumanStakes,
  MythThread,
  PovChoice,
  QualityReport,
  StoryCharacter,
  StoryDesign,
  StoryJobInput,
  StoryPackContent,
  StoryScoresV2,
  historicalConfidenceOf,
  historicalStatusOf,
  runtimeTarget,
  type RuntimeTarget,
} from '@docengine/core';
import { Prisma } from '@docengine/database';
import { NonRetryableError, type StageContext, type StageHandler } from '@docengine/pipeline';
import { z } from 'zod';
import { StepCheckpoint } from './checkpoint.ts';
import { DEFAULT_STORY_CONFIG, isShortFilm, scaleStoryConfig, type StoryConfig } from './config.ts';
import { EvidenceBase } from './evidence.ts';
import {
  applyAssessments,
  byRank,
  legacyStoryFields,
  NOT_SCORED,
  normalizeMined,
  normalizeSelection,
  scoresFrom,
  type DraftCandidate,
  type KnownCandidate,
  type PackCandidate,
  type RemovedCandidate,
  type ScoredCandidate,
} from './mining.ts';
import {
  DEFAULT_STORY_FRAMING,
  PARTS_OF_ONE_STORY,
  approvedLines,
  criticSystemPrompt,
  miningSystemPrompt,
  miningUserPrompt,
  selectionSystemPrompt,
  storyPromptVersion,
  withStoryFictionPolicy,
} from './prompts.ts';
import { computeMiningReport } from './quality.ts';
import { CriticOutput, MiningOutput, SelectionOutput } from './schemas.ts';
import { CostCeiling, countBy, renderCandidateForCritic } from './util.ts';

/**
 * STORY_MINING stage (Story Engine 2.0). Mines the project's approved
 * research dossier for human stories (not facts), checks every one against
 * the evidence, has a critic score its STORY VALUE and HISTORICAL VALUE
 * separately (with a reason per dimension), ranks them by STORY APPEAL and
 * proposes a selection, a central question, a narrative mode and a POV.
 *
 *   [score carried engine-1 units] → mine → evidence rules → critic
 *        → [top-up] → rank → proposed selection → mining gate → story pack vN
 *
 * Candidates the editor approved or flagged in the previous pass are carried
 * into the new pack; rejected ones are not proposed again. Nothing is
 * approved automatically: the editor curates the pack in STORY_SELECTION.
 */
export function createStoryMiningStage(overrides: Partial<StoryConfig> = {}): StageHandler {
  const cfg: StoryConfig = { ...DEFAULT_STORY_CONFIG, ...overrides };
  return { type: 'STORY_MINING', mock: false, run: (ctx) => new MiningRun(ctx, cfg).run() };
}

const STEPS = ['carriedScore', 'mine', 'score', 'rescore', 'topUp', 'topUpScore', 'topUpRescore', 'select'] as const;
type Step = (typeof STEPS)[number];

interface Stats {
  promptVersion: string;
  dossierVersion: number;
  models: string[];
  proposed: number;
  removedByRules: number;
  removedByCritic: number;
  carriedOver: number;
  topUp: boolean;
  candidates: number;
  selected: number;
  resumedSteps: string[];
  /** The pack and selection sizes it was mined with (scaled to the production's minutes; read back by every check of its selection). */
  limits: StoryConfig['limits'];
  /** The production's minutes the limits were scaled for. */
  minutes: { min: number; max: number };
  durationMs?: number;
}

/** The previous pack on the same dossier: what the editor decided there. */
interface Prior {
  version: number;
  carried: PackCandidate[];
  /** Carried from an engine-1 pack: scored again by the engine-2 critic before ranking. */
  legacy: PackCandidate[];
  rejected: { key: string; title: string; hook: string; editorNotes: string | null; claimKeys: string[] }[];
}

class MiningRun {
  /** Its saved progress, kept under its channel's prompt version (set in run). */
  private steps: StepCheckpoint<Step>;
  private readonly ceiling: CostCeiling;
  private stats!: Stats;

  /** The configuration, scaled to the production's minutes when the run starts. */
  private cfg: StoryConfig;

  constructor(
    private readonly ctx: StageContext,
    base: StoryConfig,
  ) {
    this.cfg = base;
    this.steps = new StepCheckpoint(ctx, STEPS);
    this.ceiling = new CostCeiling(ctx, base.maxCostUsd.mining, 'Story mining');
  }

  /** The channel's script style (loaded first in run): its block goes into the system prompts. */
  private style: ScriptStyleProfile = scriptStyleProfile(null);
  /** The kind of film the channel makes (its profile's narrative framing). */
  private framing = DEFAULT_STORY_FRAMING;
  /** Its profile's narrative.fictionDevices: where they are forbidden its prompts, and its prompt version, say so. */
  private fictionDevices: FictionDevicePolicy = 'allowed';
  private minutes = { min: 0, max: 0 };
  /** A short film: its candidates are the parts of one story (isShortFilm). */
  private oneStory = false;

  async run(): Promise<Record<string, unknown>> {
    const channel = await projectStoryChannel(this.ctx.db, this.ctx.project.id);
    this.style = channel.style;
    this.framing = channel.framing;
    this.fictionDevices = channel.fictionDevices;
    this.steps = new StepCheckpoint(this.ctx, STEPS, storyPromptVersion(channel.fictionDevices));
    // Sized for the production's minutes: its format's, or the project's own longer target.
    const minutes = sizingMinutes(channel.minutes, this.ctx.project);
    this.minutes = { ...minutes };
    this.cfg = scaleStoryConfig(this.cfg, minutes);
    this.oneStory = isShortFilm(minutes);
    const started = Date.now();
    const { ctx, cfg } = this;
    const parsedInput = StoryJobInput.safeParse(ctx.job.input ?? {});
    if (!parsedInput.success) throw new NonRetryableError(`Invalid STORY_MINING input: ${parsedInput.error.message}`);
    const editorNotes = parsedInput.data.notes || null;
    if (!(await this.steps.load())) ctx.logger.warn({ jobId: ctx.job.id }, 'saved story-mining progress is from another version; starting over');

    const dossier = await ctx.db.researchDossier.findFirst({ where: { projectId: ctx.project.id, status: 'APPROVED' }, orderBy: { version: 'desc' } });
    if (!dossier) throw new NonRetryableError('Story mining needs an approved research dossier, and this project has none.');
    const evidence = await EvidenceBase.load(ctx.db, dossier.id);
    const target = runtimeTarget(ctx.project);
    const prior = await this.loadPrior(dossier.id, evidence);
    this.stats = {
      promptVersion: storyPromptVersion(this.fictionDevices),
      dossierVersion: dossier.version,
      models: [],
      proposed: 0,
      removedByRules: 0,
      removedByCritic: 0,
      carriedOver: prior?.carried.length ?? 0,
      topUp: false,
      candidates: 0,
      selected: 0,
      resumedSteps: [],
      limits: structuredClone(cfg.limits),
      minutes: this.minutes,
    };
    await ctx.progress(
      `Story mining on research dossier v${dossier.version}: ${evidence.claims.size} claims` +
        (prior ? `; ${prior.carried.length} candidates carried over from pack v${prior.version}, ${prior.rejected.length} rejected there are excluded` : '') +
        (editorNotes ? '; following the editor\'s brief' : ''),
      { dossierId: dossier.id, editorNotes },
    );

    const carried = [...(prior?.carried ?? []), ...(await this.scoreLegacy(prior?.legacy ?? [], evidence))];
    const known: KnownCandidate[] = carried.map((c) => ({ label: `${c.title} (carried over)`, title: c.title, claimKeys: c.claimKeys }));
    const rejected: KnownCandidate[] = (prior?.rejected ?? []).map((r) => ({ label: r.title, title: r.title, claimKeys: r.claimKeys }));
    const removed: RemovedCandidate[] = [];
    const notes: string[] = [];

    // 1. Mine.
    const count = Math.max(Math.min(12, cfg.mineCount), cfg.mineCount - carried.length);
    const mined = await this.steps.step('mine', MiningOutput, () => this.mine(evidence, target, count, editorNotes, carried, prior, []));
    this.stats.proposed += mined.candidates.length;
    const first = normalizeMined(mined.candidates, evidence, { firstRef: 1, known, rejected });
    notes.push(...first.notes);
    removed.push(...first.removed);
    this.stats.removedByRules += first.removed.length;
    await ctx.progress(`Mining: ${mined.candidates.length} candidates proposed; ${first.removed.length} removed by the evidence rules`, {
      removed: first.removed.map((r) => `${r.title}: ${r.reason}`),
    });
    await this.ceiling.check();

    // 2. Critic: support check and appeal scores.
    const scored = await this.assess(first.kept, evidence, 'score', 'rescore', removed);
    await this.ceiling.check();

    // 3. Top up when the rules and the critic left too few.
    const min = cfg.limits.candidates.min;
    if (scored.length + carried.length < min) {
      this.stats.topUp = true;
      const shortfall = min - scored.length - carried.length;
      const keepForPrompt = [...carried, ...scored];
      const more = await this.steps.step('topUp', MiningOutput, () => this.mine(evidence, target, shortfall + cfg.topUpExtra, editorNotes, keepForPrompt, prior, removed));
      this.stats.proposed += more.candidates.length;
      const second = normalizeMined(more.candidates, evidence, {
        firstRef: mined.candidates.length + 1,
        known: [...known, ...scored.map((s) => ({ label: s.title, title: s.title, claimKeys: s.claimKeys }))],
        rejected,
      });
      notes.push(...second.notes);
      removed.push(...second.removed);
      this.stats.removedByRules += second.removed.length;
      await ctx.progress(`Top-up mining: ${more.candidates.length} more proposed; ${second.removed.length} removed by the evidence rules`, {
        removed: second.removed.map((r) => `${r.title}: ${r.reason}`),
      });
      scored.push(...(await this.assess(second.kept, evidence, 'topUpScore', 'topUpRescore', removed)));
      await this.ceiling.check();
    } else {
      for (const s of ['topUp', 'topUpScore', 'topUpRescore'] as const) await this.steps.skip(s);
    }

    // 4. Rank everything together; carried candidates keep the editor's decisions.
    let pool: PackCandidate[] = [...carried, ...scored.map(toPackCandidate)].sort(byRank);
    const max = cfg.limits.candidates.max;
    if (pool.length > max) {
      // Carried candidates are the editor's: only newly mined ones are cut, lowest ranked first.
      const keep = new Set([...pool.filter((c) => c.carriedFrom), ...pool.filter((c) => !c.carriedFrom).slice(0, Math.max(0, max - carried.length))]);
      for (const c of pool.filter((x) => !keep.has(x))) removed.push({ title: c.title, storyType: c.storyType, reason: `beyond the pack limit of ${max} (lowest ranked)`, claimKeys: c.claimKeys });
      pool = pool.filter((c) => keep.has(c));
    }
    pool.forEach((c, i) => {
      c.rank = i + 1;
      c.key = `S${String(i + 1).padStart(2, '0')}`;
    });

    // 5. Propose a selection for the documentary (the editor decides).
    let proposal: SelectionOutput = { selected: [], workingPremise: '', rationale: '', alternates: [], centralQuestion: '', narrativeMode: 'CAUSE_AND_EFFECT', povStrategy: { type: 'NARRATOR', description: '' } };
    if (pool.length > 0) proposal = await this.steps.step('select', SelectionOutput, () => this.select(pool, target, editorNotes));
    else await this.steps.skip('select');
    const selection = normalizeSelection(proposal, pool, cfg.limits.selection);
    for (const c of pool) {
      c.aiSelected = selection.keys.includes(c.key);
      c.aiSelectionReason = selection.reasons.get(c.key) ?? null;
    }

    // 6. Gate and save.
    const report = computeMiningReport({ candidates: pool, evidence, selectionKeys: selection.keys, removed, normalizations: [...notes, ...selection.notes], unreadChoices: selection.unread, limits: cfg.limits });
    this.stats.candidates = pool.length;
    this.stats.selected = selection.keys.length;
    this.stats.resumedSteps = [...this.steps.reused];
    this.stats.durationMs = Date.now() - started;
    const content: StoryPackContent = {
      selection: {
        candidateKeys: selection.keys,
        workingPremise: selection.workingPremise,
        rationale: selection.rationale,
        alternates: selection.alternates,
        centralQuestion: selection.centralQuestion,
        narrativeMode: pool.length > 0 ? selection.narrativeMode : null,
        povStrategy: pool.length > 0 ? selection.povStrategy : null,
      },
      removed: removed.map((r) => ({ title: r.title, storyType: r.storyType, reason: r.reason, claimKeys: r.claimKeys })),
      carriedOver: pool.filter((c) => c.carriedFrom).map((c) => ({ fromPackVersion: c.carriedFrom!.packVersion, fromKey: c.carriedFrom!.key, key: c.key })),
      editorNotes,
    };
    const pack = await this.persist(dossier.id, evidence, pool, content, report, editorNotes);
    if (report.passed) await this.steps.clear(); // a failed gate keeps it: a retry re-evaluates without paying again

    const failed = report.checks.filter((c) => c.status === 'FAIL').map((c) => `${c.label} (${c.detail})`);
    await ctx.progress(`Story pack v${pack.version} saved: ${pool.length} candidates, ${selection.keys.length} proposed for the documentary — quality gate ${report.passed ? 'PASSED' : 'FAILED'}`, {
      packId: pack.id,
      ranked: pool.map(
        (c) =>
          `${c.key} ${c.title} [${c.narrativeMode}, appeal ${c.rankScore} = story ${c.storyValue} × history ${c.historicalValue}; ${c.historicalStatus} ${c.historicalConfidence}/10${c.storyDesign.humanStory ? '' : '; no human story'}]`,
      ),
      selection: selection.keys,
      workingPremise: selection.workingPremise,
      centralQuestion: selection.centralQuestion,
      narrativeMode: selection.narrativeMode,
      povStrategy: selection.povStrategy,
      failedChecks: failed,
    });
    if (!report.passed) {
      throw new NonRetryableError(`Story mining quality gate failed: ${failed.join('; ')}. Pack v${pack.version} saved as DRAFT for inspection.`);
    }
    return {
      packId: pack.id,
      version: pack.version,
      qualityPassed: report.passed,
      candidates: pool.length,
      selected: selection.keys.length,
      removed: removed.length,
      historicalStatus: countBy(pool, (c) => c.historicalStatus),
      storyTypes: countBy(pool, (c) => c.storyType),
      stats: this.stats,
    };
  }

  // ── Steps ──────────────────────────────────────────────────────────────────

  private async mine(
    evidence: EvidenceBase,
    target: RuntimeTarget,
    count: number,
    editorNotes: string | null,
    keep: readonly { key?: string; title: string; hook: string }[],
    prior: Prior | null,
    removed: readonly RemovedCandidate[],
  ): Promise<MiningOutput> {
    const { ctx, cfg } = this;
    const r = await ctx.callProvider(
      'ai',
      'generateObject',
      () =>
        ctx.providers.ai.generateObject({
          task: 'story.mine',
          schema: MiningOutput,
          schemaName: 'StoryCandidates',
          system: withStoryFictionPolicy(withScriptStyle(miningSystemPrompt(this.framing), this.style, 'story'), this.fictionDevices),
          messages: [
            {
              role: 'user',
              content: miningUserPrompt({
                title: ctx.project.title,
                topic: ctx.project.topic,
                target,
                count,
                editorNotes,
                oneStory: this.oneStory,
                approved: approvedLines(ctx.project),
                keep: keep.map((k, i) => ({ label: k.key || `K${i + 1}`, title: k.title, hook: k.hook })),
                rejected: prior?.rejected ?? [],
                removed: removed.map((r) => ({ title: r.title, reason: r.reason })),
                dossierVersion: evidence.dossierVersion,
                claims: evidence.renderClaims(),
                sections: evidence.renderSections(),
                sources: evidence.renderSources(),
              }),
            },
          ],
          effort: cfg.effort.mine,
          maxTokens: cfg.maxTokens.mine,
          signal: ctx.signal,
        }),
      { request: { task: 'story.mine', count, claims: evidence.claims.size }, summarize: (x) => ({ candidates: x.object.candidates.length }) },
    );
    this.noteModel(r.meta.model);
    return r.object;
  }

  /** Critic pass: scores and support verdicts; candidates it skipped get one more pass. */
  private async assess(drafts: DraftCandidate[], evidence: EvidenceBase, step: Step, retryStep: Step, removed: RemovedCandidate[]): Promise<ScoredCandidate[]> {
    if (drafts.length === 0) {
      await this.steps.skip(step);
      await this.steps.skip(retryStep);
      return [];
    }
    const first = await this.steps.step(step, CriticOutput, () => this.critic(drafts, evidence));
    let result = applyAssessments(drafts, first.assessments);
    if (result.unassessed.length > 0) {
      const second = await this.steps.step(retryStep, CriticOutput, () => this.critic(result.unassessed, evidence));
      const again = applyAssessments(result.unassessed, second.assessments);
      for (const d of again.unassessed) removed.push({ title: d.title, storyType: d.storyType, reason: 'the critic did not assess it', claimKeys: d.claimKeys });
      result = { scored: [...result.scored, ...again.scored], removed: [...result.removed, ...again.removed], unassessed: again.unassessed };
    } else {
      await this.steps.skip(retryStep);
    }
    removed.push(...result.removed);
    this.stats.removedByCritic += result.removed.length;
    const caveats = result.scored.filter((s) => s.support === 'NEEDS_CAVEAT').length;
    await this.ctx.progress(`Critic: ${result.scored.length} candidates scored (${caveats} need a caveat); ${result.removed.length} removed as unsupported`, {
      removed: result.removed.map((r) => `${r.title}: ${r.reason}`),
    });
    return result.scored;
  }

  private async critic(drafts: readonly DraftCandidate[], evidence: EvidenceBase): Promise<CriticOutput> {
    const { ctx, cfg } = this;
    const r = await ctx.callProvider(
      'ai',
      'generateObject',
      () =>
        ctx.providers.ai.generateObject({
          task: 'story.critic',
          schema: CriticOutput,
          schemaName: 'StoryAssessments',
          system: withScriptStyle(criticSystemPrompt(this.framing), this.style, 'story'),
          messages: [
            {
              role: 'user',
              content: `Documentary: ${ctx.project.title} — ${ctx.project.topic}\n${approvedLines(ctx.project).map((l) => `${l}\n`).join('')}\nAssess each of these ${drafts.length} story candidates. Each is followed by the evidence of the claims it cites.\n\n${drafts.map((d) => renderCandidateForCritic(d, evidence)).join('\n\n')}`,
            },
          ],
          effort: cfg.effort.critic,
          maxTokens: cfg.maxTokens.critic,
          signal: ctx.signal,
        }),
      { request: { task: 'story.critic', candidates: drafts.length }, summarize: (x) => ({ assessments: x.object.assessments.length }) },
    );
    this.noteModel(r.meta.model);
    return r.object;
  }

  private async select(pool: readonly PackCandidate[], target: RuntimeTarget, editorNotes: string | null): Promise<SelectionOutput> {
    const { ctx, cfg } = this;
    const lines = pool.map((c) => {
      const editor = c.status !== 'PROPOSED' || c.priority !== 'NORMAL' ? ` [editor: ${c.status}${c.priority !== 'NORMAL' ? `, ${c.priority} priority` : ''}${c.editorNotes ? ` — ${c.editorNotes}` : ''}]` : '';
      const people = c.characters.map((ch) => ch.name).join(', ');
      const stakes = c.storyDesign.humanStory ? `${c.humanStakes.protagonist} — could gain: ${c.humanStakes.couldGain || '—'}; could lose: ${c.humanStakes.couldLose || '—'}` : 'no human story found';
      return `${c.key} · rank ${c.rank} · appeal ${c.rankScore} (story ${c.storyValue}, history ${c.historicalValue}) · ${c.historicalStatus} ${c.historicalConfidence}/10 · ${c.storyType} · ${c.narrativeMode}${editor}\n   ${c.title} — ${c.hook}\n   ${c.timePeriod}; ${people}\n   human stakes: ${stakes}\n   viewer question: ${c.viewerQuestion}`;
    });
    const r = await ctx.callProvider(
      'ai',
      'generateObject',
      () =>
        ctx.providers.ai.generateObject({
          task: 'story.select',
          schema: SelectionOutput,
          schemaName: 'StorySelection',
          system: withStoryFictionPolicy(withScriptStyle(selectionSystemPrompt(target, this.cfg.limits.selection), this.style, 'story'), this.fictionDevices),
          messages: [
            {
              role: 'user',
              content: [
                `Documentary: ${ctx.project.title} — ${ctx.project.topic}`,
                ...approvedLines(ctx.project),
                ...(editorNotes ? ['', `The editor's brief: ${editorNotes}`] : []),
                '',
                ...(this.oneStory ? [PARTS_OF_ONE_STORY, ''] : []),
                'Ranked story candidates:',
                ...lines,
              ].join('\n'),
            },
          ],
          effort: cfg.effort.select,
          maxTokens: cfg.maxTokens.select,
          signal: ctx.signal,
        }),
      { request: { task: 'story.select', candidates: pool.length }, summarize: (x) => ({ selected: x.object.selected.length }) },
    );
    this.noteModel(r.meta.model);
    return r.object;
  }

  // ── Previous pass ──────────────────────────────────────────────────────────

  private async loadPrior(dossierId: string, evidence: EvidenceBase): Promise<Prior | null> {
    const pack = await this.ctx.db.storyPack.findFirst({
      where: { projectId: this.ctx.project.id, dossierId, status: { not: 'DRAFT' } },
      orderBy: { version: 'desc' },
      include: { candidates: { orderBy: { rank: 'asc' }, include: { claims: { include: { claim: { select: { claimKey: true } } } } } } },
    });
    if (!pack) return null;
    const carried: PackCandidate[] = [];
    const legacy: PackCandidate[] = [];
    const rejected: Prior['rejected'] = [];
    for (const c of pack.candidates) {
      const claimKeys = [...evidence.claims.keys()].filter((k) => c.claims.some((x) => x.claim.claimKey === k));
      if (c.status === 'REJECTED') {
        rejected.push({ key: c.candidateKey, title: c.title, hook: c.hook, editorNotes: c.editorNotes, claimKeys });
        continue;
      }
      if (c.status !== 'APPROVED' && c.status !== 'FLAGGED') continue;
      const characters = z.array(StoryCharacter).safeParse(c.characters);
      const myth = c.mythThread === null ? { success: true as const, data: null } : MythThread.safeParse(c.mythThread);
      if (!characters.success || !myth.success || claimKeys.length === 0) {
        this.ctx.logger.warn({ candidateId: c.id }, 'carried-over candidate has invalid stored data; not carried');
        continue;
      }
      const confidence = historicalConfidenceOf(evidence.storyClaims(claimKeys));
      const historicalStatus = historicalStatusOf(claimKeys.map((k) => evidence.claim(k)!.verdict));
      // Engine-2 data when the candidate has it; otherwise derived from what it already says, and scored again.
      const scores = StoryScoresV2.safeParse(c.scores);
      const humanStakes = HumanStakes.safeParse(c.humanStakes);
      const storyDesign = StoryDesign.safeParse(c.storyDesign);
      const pov = PovChoice.safeParse(c.povStrategy);
      const isV2 = scores.success && humanStakes.success && storyDesign.success && pov.success && c.narrativeMode !== null;
      const base = { storyType: c.storyType, characters: characters.data, hook: c.hook, setting: c.setting, stakes: c.stakes, conflict: c.conflict, turningPoint: c.turningPoint, viewerQuestion: c.viewerQuestion };
      const story2 = isV2
        ? {
            humanStakes: humanStakes.data,
            storyDesign: storyDesign.data,
            narrativeMode: c.narrativeMode!,
            povStrategy: pov.data,
            centralQuestion: c.centralQuestion ?? c.viewerQuestion,
            reconstructionLevel: c.reconstructionLevel ?? 'LOW',
          }
        : legacyStoryFields(base);
      // Recomputed on this pass's evidence: history moves with the evidence quality.
      const v2Scores = isV2 ? rescore(scores.data, confidence, myth.data, historicalStatus) : null;
      (isV2 ? carried : legacy).push({
        title: c.title,
        hook: c.hook,
        storyType: c.storyType,
        characters: characters.data,
        setting: c.setting,
        timePeriod: c.timePeriod,
        desire: c.desire,
        conflict: c.conflict,
        stakes: c.stakes,
        escalation: c.escalation,
        turningPoint: c.turningPoint,
        payoff: c.payoff,
        whyInteresting: c.whyInteresting,
        viewerQuestion: c.viewerQuestion,
        mythThread: myth.data,
        ...story2,
        claimKeys,
        notes: c.notes ? [c.notes] : [],
        historicalStatus,
        historicalConfidence: confidence,
        sourceIds: evidence.sourcesFor(claimKeys),
        // Placeholder for engine-1 candidates until scoreLegacy replaces it.
        scores: v2Scores ?? EMPTY_SCORES,
        rankScore: v2Scores?.appeal ?? 0,
        storyValue: v2Scores?.storyValue ?? 0,
        historicalValue: v2Scores?.historicalValue ?? 0,
        key: c.candidateKey,
        rank: c.rank,
        status: c.status,
        priority: c.priority,
        editorNotes: c.editorNotes,
        aiSelected: false,
        aiSelectionReason: null,
        carriedFrom: { packVersion: pack.version, key: c.candidateKey },
      });
    }
    return { version: pack.version, carried, legacy, rejected };
  }

  /**
   * Candidates the editor approved or flagged in an engine-1 pack are scored
   * by the engine-2 critic before they join the ranking. They stay in the pack
   * whatever the critic says (the editor chose them); its concerns become notes.
   */
  private async scoreLegacy(legacy: readonly PackCandidate[], evidence: EvidenceBase): Promise<PackCandidate[]> {
    if (legacy.length === 0) {
      await this.steps.skip('carriedScore');
      return [];
    }
    const drafts: DraftCandidate[] = legacy.map((c, i) => ({ ...c, ref: `K${String(i + 1).padStart(2, '0')}` }));
    const out = await this.steps.step('carriedScore', CriticOutput, () => this.critic(drafts, evidence));
    const byRef = new Map(out.assessments.map((a) => [a.candidateId.trim(), a]));
    return legacy.map((c, i) => {
      const a = byRef.get(drafts[i]!.ref);
      if (!a) return { ...c, scores: { ...EMPTY_SCORES, rationale: NOT_SCORED }, notes: [...c.notes, 'Carried from an engine-1 pack; the critic did not score it (its scores are zero, not assessed).'] };
      const scores = scoresFrom(a, c);
      const concern = a.support === 'SUPPORTED' ? [] : [`Critic (${a.support}): ${(a.caveat ?? '').trim() || a.problems.join('; ') || a.rationale}`];
      return { ...c, scores, rankScore: scores.appeal, storyValue: scores.storyValue, historicalValue: scores.historicalValue, notes: [...c.notes, ...concern] };
    });
  }

  // ── Persist ────────────────────────────────────────────────────────────────

  private async persist(dossierId: string, evidence: EvidenceBase, pool: readonly PackCandidate[], content: StoryPackContent, report: QualityReport, editorNotes: string | null) {
    const { db, project, job } = this.ctx;
    const contentJson = StoryPackContent.parse(content);
    const reportJson = QualityReport.parse(report);
    return db.$transaction(
      async (tx) => {
        const last = await tx.storyPack.findFirst({ where: { projectId: project.id }, orderBy: { version: 'desc' }, select: { version: true } });
        // A new pack replaces the pack and any architecture still open for review.
        await tx.storyPack.updateMany({ where: { projectId: project.id, status: { in: ['DRAFT', 'IN_REVIEW'] } }, data: { status: 'SUPERSEDED' } });
        await tx.storyArchitecture.updateMany({ where: { projectId: project.id, status: { in: ['DRAFT', 'IN_REVIEW'] } }, data: { status: 'SUPERSEDED' } });
        const pack = await tx.storyPack.create({
          data: {
            projectId: project.id,
            dossierId,
            version: (last?.version ?? 0) + 1,
            engineVersion: CURRENT_STORY_ENGINE,
            status: report.passed ? 'IN_REVIEW' : 'DRAFT',
            content: contentJson as unknown as Prisma.InputJsonValue,
            qualityReport: reportJson as unknown as Prisma.InputJsonValue,
            qualityPassed: report.passed,
            stats: this.stats as unknown as Prisma.InputJsonValue,
            notes: editorNotes,
            jobId: job.id,
          },
        });
        const rows = await tx.storyCandidate.createManyAndReturn({
          data: pool.map((c) => ({
            packId: pack.id,
            projectId: project.id,
            dossierId,
            candidateKey: c.key,
            title: c.title,
            hook: c.hook,
            storyType: c.storyType,
            characters: c.characters as unknown as Prisma.InputJsonValue,
            setting: c.setting,
            timePeriod: c.timePeriod,
            desire: c.desire,
            conflict: c.conflict,
            stakes: c.stakes,
            escalation: c.escalation,
            turningPoint: c.turningPoint,
            payoff: c.payoff,
            whyInteresting: c.whyInteresting,
            viewerQuestion: c.viewerQuestion,
            mythThread: c.mythThread ? (c.mythThread as unknown as Prisma.InputJsonValue) : Prisma.DbNull,
            scores: c.scores as unknown as Prisma.InputJsonValue,
            storyValue: c.storyValue,
            historicalValue: c.historicalValue,
            narrativeMode: c.narrativeMode,
            centralQuestion: c.centralQuestion || null,
            povStrategy: c.povStrategy as unknown as Prisma.InputJsonValue,
            humanStakes: c.humanStakes as unknown as Prisma.InputJsonValue,
            storyDesign: c.storyDesign as unknown as Prisma.InputJsonValue,
            reconstructionLevel: c.reconstructionLevel,
            historicalStatus: c.historicalStatus,
            historicalConfidence: c.historicalConfidence,
            rankScore: c.rankScore,
            rank: c.rank,
            notes: c.notes.join('\n') || null,
            aiSelected: c.aiSelected,
            aiSelectionReason: c.aiSelectionReason,
            status: c.status,
            // The proposal is a starting point the editor changes freely.
            selected: c.aiSelected,
            priority: c.priority,
            editorNotes: c.editorNotes,
          })),
          select: { id: true, candidateKey: true },
        });
        const idByKey = new Map(rows.map((r) => [r.candidateKey, r.id]));
        await tx.storyCandidateClaim.createMany({
          data: pool.flatMap((c) => c.claimKeys.map((k) => ({ candidateId: idByKey.get(c.key)!, claimId: evidence.claim(k)!.id }))),
        });
        return pack;
      },
      { timeout: 60_000 },
    );
  }

  private noteModel(model: string | undefined) {
    if (model && !this.stats.models.includes(model)) this.stats.models.push(model);
  }
}

/** A placeholder until an engine-1 candidate is scored (never persisted: scoreLegacy replaces it). */
const EMPTY_SCORES: StoryScoresV2 = {
  version: 2,
  story: { humanStakes: 0, conflict: 0, mystery: 0, escalation: 0, characterPotential: 0, visualPotential: 0, emotionalPotential: 0, revealPotential: 0, mythInvestigation: 0 },
  mythApplicable: false,
  history: { evidenceQuality: 0, significance: 0, relevance: 0, uniqueness: 0 },
  storyValue: 0,
  historicalValue: 0,
  appeal: 0,
  reasons: [],
  rationale: '',
};

/** Engine-2 scores of a carried candidate, recomputed on this pass's evidence (the critic's numbers are kept). */
function rescore(s: StoryScoresV2, confidence: number, myth: unknown, historicalStatus: PackCandidate['historicalStatus']): StoryScoresV2 {
  const assessment = {
    ...s.story,
    significance: s.history.significance,
    relevance: s.history.relevance,
    uniqueness: s.history.uniqueness,
    reasons: s.reasons,
    rationale: s.rationale,
  };
  return scoresFrom(assessment as Parameters<typeof scoresFrom>[0], { historicalConfidence: confidence, mythThread: myth, historicalStatus });
}

function toPackCandidate(s: ScoredCandidate): PackCandidate {
  const { ref: _ref, support: _support, ...rest } = s;
  return { ...rest, key: '', rank: 0, status: 'PROPOSED', priority: 'NORMAL', editorNotes: null, aiSelected: false, aiSelectionReason: null, carriedFrom: null };
}
